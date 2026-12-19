import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { db, USER_SIGNATURES_DIR } from './db.ts';

const execFileAsync = promisify(execFile);

export type SignatureVerificationStatus =
  | 'Verified'
  | 'Not Verified'
  | 'Unable to Verify'
  | 'Not Checked';

export interface SignatureComparisonResult {
  status: Exclude<SignatureVerificationStatus, 'Not Checked'>;
  matchScore: number | null; // 0..100 integer percentage, or null if unable to extract/compare
  message: string;
  registeredSignatureId: string | null;
  extractedCropPath: string;
  verifiedAt: string;
  metrics?: {
    maskSimilarity: number;
    projectionSimilarity: number;
    gradientSimilarity: number;
    zoningSimilarity: number;
    aspectSimilarity: number;
    extractedInkRatio: number;
    registeredInkRatio: number;
  };
}

interface RawGrayImage {
  data: Uint8Array;
  width: number;
  height: number;
}

interface NormalizedSignature {
  mask: Uint8Array; // 1 = ink, 0 = background (CANON_W x CANON_H)
  dilated: Uint8Array; // dilated mask for shift tolerance
  gray: Float32Array; // inverted ink intensity [0..1]
  inkRatio: number;
  rawWidth: number;
  rawHeight: number;
  aspectRatio: number;
}

const CANON_W = 160;
const CANON_H = 80;

function computeAdaptiveThreshold(gray: Uint8Array): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i += 1) {
    hist[gray[i]] += 1;
  }
  const total = gray.length || 1;
  // Estimate background luminance using 85th percentile (paper is bright)
  let cumulative = 0;
  let bgLevel = 240;
  for (let v = 0; v < 256; v += 1) {
    cumulative += hist[v];
    if (cumulative >= total * 0.85) {
      bgLevel = v;
      break;
    }
  }
  // Otsu threshold
  let sumAll = 0;
  for (let t = 0; t < 256; t += 1) sumAll += t * hist[t];
  let sumBg = 0;
  let wBg = 0;
  let maxVar = -1;
  let otsu = 180;
  for (let t = 0; t < 256; t += 1) {
    wBg += hist[t];
    if (wBg === 0) continue;
    const wFg = total - wBg;
    if (wFg === 0) break;
    sumBg += t * hist[t];
    const mBg = sumBg / wBg;
    const mFg = (sumAll - sumBg) / wFg;
    const between = wBg * wFg * (mBg - mFg) * (mBg - mFg);
    if (between > maxVar) {
      maxVar = between;
      otsu = t;
    }
  }
  // Guard against blank/white paper where Otsu drifts near 240, while preserving thin anti-aliased strokes
  const maxAllowed = Math.max(40, bgLevel - 18);
  const floorVal = bgLevel >= 235 ? 185 : 35;
  return Math.max(floorVal, Math.min(otsu, maxAllowed, 228));
}

function buildInkMask(img: RawGrayImage, threshold: number): Uint8Array {
  const mask = new Uint8Array(img.width * img.height);
  for (let i = 0; i < img.data.length; i += 1) {
    mask[i] = img.data[i] < threshold ? 1 : 0;
  }
  return mask;
}

/**
 * Removes long horizontal ruling lines and vertical borders (common on signature boxes)
 * so line strokes don't masquerade as handwriting or distort similarity metrics.
 */
function suppressRulingLines(mask: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(mask);
  const minHorizRun = Math.max(40, Math.floor(width * 0.42));
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    let runStart = -1;
    for (let x = 0; x <= width; x += 1) {
      const val = x < width ? mask[rowOff + x] : 0;
      if (val === 1 && runStart === -1) {
        runStart = x;
      } else if (val === 0 && runStart !== -1) {
        const len = x - runStart;
        if (len >= minHorizRun) {
          for (let rx = runStart; rx < x; rx += 1) out[rowOff + rx] = 0;
        }
        runStart = -1;
      }
    }
  }
  const minVertRun = Math.max(36, Math.floor(height * 0.55));
  for (let x = 0; x < width; x += 1) {
    let runStart = -1;
    for (let y = 0; y <= height; y += 1) {
      const val = y < height ? mask[y * width + x] : 0;
      if (val === 1 && runStart === -1) {
        runStart = y;
      } else if (val === 0 && runStart !== -1) {
        const len = y - runStart;
        if (len >= minVertRun) {
          for (let ry = runStart; ry < y; ry += 1) out[ry * width + x] = 0;
        }
        runStart = -1;
      }
    }
  }
  return out;
}

function findInkBoundingBox(
  mask: Uint8Array,
  width: number,
  height: number
): { x: number; y: number; w: number; h: number; inkCount: number } | null {
  const rowCounts = new Uint32Array(height);
  const colCounts = new Uint32Array(width);
  let totalInk = 0;
  for (let y = 0; y < height; y += 1) {
    const off = y * width;
    for (let x = 0; x < width; x += 1) {
      if (mask[off + x]) {
        rowCounts[y] += 1;
        colCounts[x] += 1;
        totalInk += 1;
      }
    }
  }
  if (totalInk < 25) return null;

  // Ignore sparse single-pixel dust specks
  const minRow = 1;
  const minCol = 1;
  let y0 = 0;
  let y1 = height - 1;
  let x0 = 0;
  let x1 = width - 1;

  while (y0 < y1 && rowCounts[y0] < minRow) y0 += 1;
  while (y1 > y0 && rowCounts[y1] < minRow) y1 -= 1;
  while (x0 < x1 && colCounts[x0] < minCol) x0 += 1;
  while (x1 > x0 && colCounts[x1] < minCol) x1 -= 1;

  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  if (w < 12 || h < 8) return null;

  const padX = Math.max(4, Math.round(w * 0.04));
  const padY = Math.max(4, Math.round(h * 0.06));
  const bx = Math.max(0, x0 - padX);
  const by = Math.max(0, y0 - padY);
  const bw = Math.min(width - bx, w + padX * 2);
  const bh = Math.min(height - by, h + padY * 2);
  return { x: bx, y: by, w: bw, h: bh, inkCount: totalInk };
}

function measureStrokeVariance(mask: Uint8Array, width: number, height: number): number {
  let transitions = 0;
  let activeRows = 0;
  for (let y = 0; y < height; y += 2) {
    const off = y * width;
    let rowTrans = 0;
    for (let x = 1; x < width; x += 1) {
      if (mask[off + x] !== mask[off + x - 1]) rowTrans += 1;
    }
    if (rowTrans > 0) {
      activeRows += 1;
      transitions += rowTrans;
    }
  }
  return activeRows > 0 ? transitions / activeRows : 0;
}

async function normalizeSignatureBuffer(pngOrJpgBuffer: Buffer): Promise<NormalizedSignature | null> {
  // Flatten transparency onto white paper so PNG transparent signatures keep crisp dark ink
  const basePipeline = sharp(pngOrJpgBuffer).flatten({ background: '#ffffff' }).grayscale();
  const meta = await basePipeline.metadata();
  const srcW = meta.width || 0;
  const srcH = meta.height || 0;
  if (srcW < 16 || srcH < 10) return null;

  const maxSide = 600;
  const resized = await sharp(pngOrJpgBuffer)
    .flatten({ background: '#ffffff' })
    .grayscale()
    .resize({ width: srcW > maxSide ? maxSide : undefined, height: srcH > maxSide ? maxSide : undefined, fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const img: RawGrayImage = {
    data: new Uint8Array(resized.data),
    width: resized.info.width,
    height: resized.info.height,
  };

  const stats = await sharp(pngOrJpgBuffer).flatten({ background: '#ffffff' }).grayscale().stats();
  const stdev = stats.channels?.[0]?.stdev ?? 0;
  if (stdev < 2.5) return null;

  const threshold = computeAdaptiveThreshold(img.data);
  const cleanMask = suppressRulingLines(buildInkMask(img, threshold), img.width, img.height);
  const bbox = findInkBoundingBox(cleanMask, img.width, img.height);
  if (!bbox) return null;

  const inkDensityRaw = bbox.inkCount / Math.max(1, bbox.w * bbox.h);
  // Reject blank or completely solid dark blocks
  if (inkDensityRaw < 0.006 || inkDensityRaw > 0.72) return null;

  // Normalize foreground ink darkness against white paper so thin/light pen strokes compare consistently
  let minGray = 255;
  let maxGray = 0;
  for (let i = 0; i < img.data.length; i += 1) {
    if (img.data[i] < minGray) minGray = img.data[i];
    if (img.data[i] > maxGray) maxGray = img.data[i];
  }
  const range = Math.max(1, maxGray - minGray);

  // Crop grayscale region around the detected ink bounding box and normalize to strictly 1-channel CANON_W x CANON_H
  const croppedGray = await sharp(Buffer.from(img.data), {
    raw: { width: img.width, height: img.height, channels: 1 },
  })
    .extract({ left: bbox.x, top: bbox.y, width: bbox.w, height: bbox.h })
    .resize(CANON_W, CANON_H, {
      fit: 'contain',
      background: { r: maxGray, g: maxGray, b: maxGray },
      kernel: sharp.kernel.lanczos3,
    })
    .grayscale()
    .toColourspace('b-w')
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Guard against multi-channel expansion: always sample luminance stride cleanly
  const cStride = Math.max(1, croppedGray.info.channels || 1);
  const cData = new Uint8Array(CANON_W * CANON_H);
  for (let i = 0; i < cData.length; i += 1) {
    cData[i] = croppedGray.data[i * cStride];
  }
  // Stretch contrast so thin anti-aliased strokes remain strong after resizing
  const stretched = new Uint8Array(cData.length);
  for (let i = 0; i < cData.length; i += 1) {
    stretched[i] = Math.max(0, Math.min(255, Math.round(((cData[i] - minGray) / range) * 255)));
  }

  // Re-estimate ink threshold on the contrast-stretched canonical crop
  const cThresh = Math.min(218, Math.max(150, computeAdaptiveThreshold(stretched)));
  const mask = new Uint8Array(CANON_W * CANON_H);
  const gray = new Float32Array(CANON_W * CANON_H);
  let inkSum = 0;
  for (let i = 0; i < mask.length; i += 1) {
    const v = stretched[i];
    if (v < cThresh) {
      mask[i] = 1;
      inkSum += 1;
    }
    gray[i] = Math.max(0, Math.min(1, (255 - v) / 255));
  }

  // Dilate binary mask by radius 2 for shift/stroke-width tolerance
  const dilated = new Uint8Array(CANON_W * CANON_H);
  const r = 2;
  for (let y = 0; y < CANON_H; y += 1) {
    for (let x = 0; x < CANON_W; x += 1) {
      let hit = 0;
      for (let dy = -r; dy <= r && !hit; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= CANON_H) continue;
        const off = ny * CANON_W;
        for (let dx = -r; dx <= r; dx += 1) {
          const nx = x + dx;
          if (nx < 0 || nx >= CANON_W) continue;
          if (mask[off + nx]) {
            hit = 1;
            break;
          }
        }
      }
      dilated[y * CANON_W + x] = hit;
    }
  }

  // Use a slightly tighter crop check: reject degenerate blank masks
  if (inkSum < 18) return null;

  return {
    mask,
    dilated,
    gray,
    inkRatio: inkSum / (CANON_W * CANON_H),
    rawWidth: bbox.w,
    rawHeight: bbox.h,
    aspectRatio: bbox.w / Math.max(1, bbox.h),
  };
}

function cosineSimilarity(a: number[] | Float32Array, b: number[] | Float32Array): number {
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / Math.sqrt(magA * magB);
}

function computeProjectionVector(mask: Uint8Array): number[] {
  const horiz = new Array<number>(CANON_H).fill(0);
  const vert = new Array<number>(CANON_W).fill(0);
  for (let y = 0; y < CANON_H; y += 1) {
    const off = y * CANON_W;
    for (let x = 0; x < CANON_W; x += 1) {
      const v = mask[off + x];
      horiz[y] += v;
      vert[x] += v;
    }
  }
  // Pool into 40+40 compact bins for tolerance to minor vertical/horizontal jitter
  const pooled: number[] = [];
  for (let i = 0; i < CANON_H; i += 2) pooled.push(horiz[i] + horiz[i + 1]);
  for (let i = 0; i < CANON_W; i += 4) {
    pooled.push(vert[i] + vert[i + 1] + vert[i + 2] + vert[i + 3]);
  }
  return pooled;
}

function computeZoningVector(mask: Uint8Array, gridX = 8, gridY = 4): number[] {
  const cellW = CANON_W / gridX;
  const cellH = CANON_H / gridY;
  const vec = new Array<number>(gridX * gridY).fill(0);
  for (let y = 0; y < CANON_H; y += 1) {
    const gy = Math.min(gridY - 1, Math.floor(y / cellH));
    const off = y * CANON_W;
    for (let x = 0; x < CANON_W; x += 1) {
      const gx = Math.min(gridX - 1, Math.floor(x / cellW));
      vec[gy * gridX + gx] += mask[off + x];
    }
  }
  return vec;
}

function computeHogVector(gray: Float32Array): number[] {
  const bins = 8;
  const cellsX = 4;
  const cellsY = 2;
  const vec = new Array<number>(cellsX * cellsY * bins).fill(0);
  const cellW = CANON_W / cellsX;
  const cellH = CANON_H / cellsY;

  for (let y = 1; y < CANON_H - 1; y += 1) {
    for (let x = 1; x < CANON_W - 1; x += 1) {
      const gx =
        -gray[(y - 1) * CANON_W + (x - 1)] +
        gray[(y - 1) * CANON_W + (x + 1)] -
        2 * gray[y * CANON_W + (x - 1)] +
        2 * gray[y * CANON_W + (x + 1)] -
        gray[(y + 1) * CANON_W + (x - 1)] +
        gray[(y + 1) * CANON_W + (x + 1)];
      const gy =
        -gray[(y - 1) * CANON_W + (x - 1)] -
        2 * gray[(y - 1) * CANON_W + x] -
        gray[(y - 1) * CANON_W + (x + 1)] +
        gray[(y + 1) * CANON_W + (x - 1)] +
        2 * gray[(y + 1) * CANON_W + x] +
        gray[(y + 1) * CANON_W + (x + 1)];

      const mag = Math.hypot(gx, gy);
      if (mag < 0.05) continue;
      // Unsigned orientation [0, pi)
      let angle = Math.atan2(gy, gx);
      if (angle < 0) angle += Math.PI;
      const bin = Math.min(bins - 1, Math.floor((angle / Math.PI) * bins));
      const cx = Math.min(cellsX - 1, Math.floor(x / cellW));
      const cy = Math.min(cellsY - 1, Math.floor(y / cellH));
      vec[(cy * cellsX + cx) * bins + bin] += mag;
    }
  }
  return vec;
}

function compareNormalizedSignatures(
  reg: NormalizedSignature,
  ext: NormalizedSignature
): { score: number; metrics: NonNullable<SignatureComparisonResult['metrics']> } {
  // 1. Shift-tolerant asymmetric overlap (recall of each mask inside the other's dilated mask)
  let regHits = 0;
  let regTotal = 0;
  let extHits = 0;
  let extTotal = 0;
  for (let i = 0; i < reg.mask.length; i += 1) {
    if (reg.mask[i]) {
      regTotal += 1;
      if (ext.dilated[i]) regHits += 1;
    }
    if (ext.mask[i]) {
      extTotal += 1;
      if (reg.dilated[i]) extHits += 1;
    }
  }
  const recallReg = regTotal > 0 ? regHits / regTotal : 0;
  const recallExt = extTotal > 0 ? extHits / extTotal : 0;
  const maskSimilarity =
    recallReg + recallExt > 0 ? (2 * recallReg * recallExt) / (recallReg + recallExt) : 0;

  // 2. Projection profiles (horizontal + vertical)
  const projectionSimilarity = cosineSimilarity(
    computeProjectionVector(reg.mask),
    computeProjectionVector(ext.mask)
  );

  // 3. Directional stroke gradient histogram (HOG)
  const gradientSimilarity = cosineSimilarity(computeHogVector(reg.gray), computeHogVector(ext.gray));

  // 4. 8x4 zoning ink density
  const zoningSimilarity = cosineSimilarity(computeZoningVector(reg.mask), computeZoningVector(ext.mask));

  // 5. Aspect ratio similarity
  const ratioMin = Math.min(reg.aspectRatio, ext.aspectRatio);
  const ratioMax = Math.max(reg.aspectRatio, ext.aspectRatio);
  const aspectSimilarity = ratioMax > 0 ? ratioMin / ratioMax : 0;

  // Weighted composite score
  const score =
    maskSimilarity * 0.34 +
    zoningSimilarity * 0.24 +
    gradientSimilarity * 0.2 +
    projectionSimilarity * 0.14 +
    aspectSimilarity * 0.08;

  return {
    score: Math.max(0, Math.min(1, score)),
    metrics: {
      maskSimilarity: Number((maskSimilarity * 100).toFixed(1)),
      projectionSimilarity: Number((projectionSimilarity * 100).toFixed(1)),
      gradientSimilarity: Number((gradientSimilarity * 100).toFixed(1)),
      zoningSimilarity: Number((zoningSimilarity * 100).toFixed(1)),
      aspectSimilarity: Number((aspectSimilarity * 100).toFixed(1)),
      extractedInkRatio: Number((ext.inkRatio * 100).toFixed(2)),
      registeredInkRatio: Number((reg.inkRatio * 100).toFixed(2)),
    },
  };
}

async function rasterizePdfPages(pdfBuffer: Buffer): Promise<Buffer[]> {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fintrust-sig-pdf-'));
  const pdfPath = path.join(workDir, `${crypto.randomUUID()}.pdf`);
  const outPattern = path.join(workDir, 'page-%d.png');

  try {
    fs.writeFileSync(pdfPath, pdfBuffer);
    await execFileAsync(
      'gs',
      [
        '-dSAFER',
        '-dBATCH',
        '-dNOPAUSE',
        '-sDEVICE=png16m',
        '-r160',
        '-dFirstPage=1',
        '-dLastPage=4',
        `-sOutputFile=${outPattern}`,
        pdfPath,
      ],
      { timeout: 15000 }
    );
    const files = fs
      .readdirSync(workDir)
      .filter((f) => f.startsWith('page-') && f.endsWith('.png'))
      .sort((a, b) => {
        const na = Number(a.match(/\d+/)?.[0] || 0);
        const nb = Number(b.match(/\d+/)?.[0] || 0);
        return nb - na; // check last page first (signatures usually appear on the last page)
      });
    return files.map((f) => fs.readFileSync(path.join(workDir, f)));
  } catch {
    return [];
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

interface CandidateCrop {
  buffer: Buffer;
  normalized: NormalizedSignature;
  quality: number;
  label: string;
}

async function extractCandidateSignaturesFromPage(
  pageBuffer: Buffer,
  isStandaloneImage: boolean
): Promise<{ candidates: CandidateCrop[]; clarityIssue?: string }> {
  const flattened = sharp(pageBuffer).flatten({ background: '#ffffff' });
  const meta = await flattened.metadata();
  const fullW = meta.width || 0;
  const fullH = meta.height || 0;
  if (fullW < 40 || fullH < 24) {
    return { candidates: [], clarityIssue: 'Document image resolution is too low to detect a signature.' };
  }

  const pageGrayStats = await sharp(pageBuffer).flatten({ background: '#ffffff' }).grayscale().stats();
  if ((pageGrayStats.channels?.[0]?.stdev ?? 0) < 2.2) {
    return { candidates: [], clarityIssue: 'Uploaded document appears blank with no detectable signature ink.' };
  }

  const regions: Array<{ left: number; top: number; width: number; height: number; label: string }> = [];
  // If the uploaded image already looks like a signature strip/crop, check full image first
  if (isStandaloneImage && fullW / Math.max(1, fullH) >= 1.45 && fullH <= 700) {
    regions.push({ left: 0, top: 0, width: fullW, height: fullH, label: 'full-strip' });
  }

  // Standard signature zones on document pages (bottom-left, bottom-right, bottom-center, full bottom)
  const bottomTop = Math.floor(fullH * 0.6);
  const bottomH = fullH - bottomTop;
  const midTop = Math.floor(fullH * 0.45);
  const midH = Math.floor(fullH * 0.35);

  regions.push(
    { left: 0, top: bottomTop, width: Math.floor(fullW * 0.52), height: bottomH, label: 'bottom-left' },
    { left: Math.floor(fullW * 0.48), top: bottomTop, width: fullW - Math.floor(fullW * 0.48), height: bottomH, label: 'bottom-right' },
    { left: Math.floor(fullW * 0.18), top: bottomTop, width: Math.floor(fullW * 0.64), height: bottomH, label: 'bottom-center' },
    { left: 0, top: bottomTop, width: fullW, height: bottomH, label: 'bottom-band' },
    { left: Math.floor(fullW * 0.05), top: midTop, width: Math.floor(fullW * 0.9), height: midH, label: 'lower-mid' }
  );
  if (isStandaloneImage) {
    regions.push({ left: 0, top: 0, width: fullW, height: fullH, label: 'full-image' });
  }

  const candidates: CandidateCrop[] = [];
  for (const r of regions) {
    if (r.width < 32 || r.height < 20) continue;
    try {
      const cropBuf = await sharp(pageBuffer)
        .flatten({ background: '#ffffff' })
        .extract({ left: r.left, top: r.top, width: r.width, height: r.height })
        .png()
        .toBuffer();

      const grayRaw = await sharp(cropBuf)
        .grayscale()
        .resize({ width: r.width > 500 ? 500 : undefined, fit: 'inside' })
        .raw()
        .toBuffer({ resolveWithObject: true });

      const gData = new Uint8Array(grayRaw.data);
      const thresh = computeAdaptiveThreshold(gData);
      const cleanMask = suppressRulingLines(buildInkMask({ data: gData, width: grayRaw.info.width, height: grayRaw.info.height }, thresh), grayRaw.info.width, grayRaw.info.height);
      const bbox = findInkBoundingBox(cleanMask, grayRaw.info.width, grayRaw.info.height);
      if (!bbox) continue;

      const strokeVar = measureStrokeVariance(cleanMask, grayRaw.info.width, grayRaw.info.height);
      const normalized = await normalizeSignatureBuffer(cropBuf);
      if (!normalized) continue;

      // Reject tiny specks or overly solid dark boxes (photos/stamps)
      if (normalized.inkRatio < 0.008 || normalized.inkRatio > 0.58) continue;
      if (strokeVar < 1.2) continue;

      // Extract clean PNG tightly around the detected signature bbox in original crop coords
      const scaleX = r.width / grayRaw.info.width;
      const scaleY = r.height / grayRaw.info.height;
      const tx = Math.max(0, Math.floor(bbox.x * scaleX));
      const ty = Math.max(0, Math.floor(bbox.y * scaleY));
      const tw = Math.min(r.width - tx, Math.max(20, Math.ceil(bbox.w * scaleX)));
      const th = Math.min(r.height - ty, Math.max(12, Math.ceil(bbox.h * scaleY)));

      const tightCropPng = await sharp(cropBuf)
        .extract({ left: tx, top: ty, width: tw, height: th })
        .resize({ width: Math.min(480, Math.max(180, tw)), fit: 'inside' })
        .png()
        .toBuffer();

      const aspectBonus = normalized.aspectRatio >= 1.2 && normalized.aspectRatio <= 6.5 ? 1.2 : 0.8;
      const quality = Math.min(100, normalized.inkRatio * 200 * aspectBonus + Math.min(20, strokeVar));
      candidates.push({ buffer: tightCropPng, normalized, quality, label: r.label });
    } catch {
      // Ignore individual crop failures
    }
  }

  return { candidates };
}

/**
 * Extracts a candidate signature from an uploaded document (PDF, PNG, or JPG)
 * and compares it strictly against the authenticated user's registered signature.
 */
export async function verifyDocumentSignatureForUser(params: {
  userId: string;
  docId: string;
  documentBuffer: Buffer;
  mimeType: string;
}): Promise<SignatureComparisonResult> {
  const verifiedAt = new Date().toISOString();

  // Always load the registered signature strictly belonging to this userId
  const regRow = db
    .prepare('SELECT id, render_image_path, sha256_hex, status FROM user_signatures WHERE user_id = ?')
    .get(params.userId) as
    | { id: string; render_image_path: string; sha256_hex: string; status: string }
    | undefined;

  if (!regRow || !regRow.render_image_path) {
    return {
      status: 'Unable to Verify',
      matchScore: null,
      message:
        'Unable to Verify: No registered signature found for your account. Upload your signature under Digital Signature first.',
      registeredSignatureId: null,
      extractedCropPath: '',
      verifiedAt,
    };
  }

  const resolvedRegPath = path.resolve(regRow.render_image_path);
  if (!resolvedRegPath.startsWith(USER_SIGNATURES_DIR + path.sep) || !fs.existsSync(resolvedRegPath)) {
    return {
      status: 'Unable to Verify',
      matchScore: null,
      message:
        'Unable to Verify: Your registered signature image could not be read from storage. Please re-upload your signature.',
      registeredSignatureId: regRow.id,
      extractedCropPath: '',
      verifiedAt,
    };
  }

  const regBytes = fs.readFileSync(resolvedRegPath);
  const regNormalized = await normalizeSignatureBuffer(regBytes);
  if (!regNormalized) {
    return {
      status: 'Unable to Verify',
      matchScore: null,
      message:
        'Unable to Verify: Your registered signature image is too faint or unclear for automated matching. Please upload a clearer signature image.',
      registeredSignatureId: regRow.id,
      extractedCropPath: '',
      verifiedAt,
    };
  }

  // Exact byte/SHA-256 identity shortcut (e.g., user uploaded the exact registered signature image)
  const docSha = crypto.createHash('sha256').update(params.documentBuffer).digest('hex');
  if (docSha === regRow.sha256_hex) {
    const safeDocId = params.docId.replace(/[^a-zA-Z0-9_-]/g, '');
    const cropPath = path.resolve(USER_SIGNATURES_DIR, `extracted-${safeDocId}.png`);
    if (cropPath.startsWith(USER_SIGNATURES_DIR + path.sep)) {
      const normalizedOut = await sharp(params.documentBuffer).flatten({ background: '#ffffff' }).png().toBuffer();
      fs.writeFileSync(cropPath, normalizedOut);
    }
    return {
      status: 'Verified',
      matchScore: 100,
      message: 'Verified: Signatures match.',
      registeredSignatureId: regRow.id,
      extractedCropPath: cropPath,
      verifiedAt,
      metrics: {
        maskSimilarity: 100,
        projectionSimilarity: 100,
        gradientSimilarity: 100,
        zoningSimilarity: 100,
        aspectSimilarity: 100,
        extractedInkRatio: Number((regNormalized.inkRatio * 100).toFixed(2)),
        registeredInkRatio: Number((regNormalized.inkRatio * 100).toFixed(2)),
      },
    };
  }

  const mime = params.mimeType.toLowerCase();
  const pageBuffers: Buffer[] =
    mime === 'application/pdf' ? await rasterizePdfPages(params.documentBuffer) : [params.documentBuffer];

  if (pageBuffers.length === 0) {
    return {
      status: 'Unable to Verify',
      matchScore: null,
      message:
        'Unable to Verify: Could not render pages from the uploaded PDF to inspect for a signature.',
      registeredSignatureId: regRow.id,
      extractedCropPath: '',
      verifiedAt,
    };
  }

  // Evaluate candidate signature crops across pages and choose the best-matching valid crop
  let bestCandidate: CandidateCrop | null = null;
  let bestComparison: ReturnType<typeof compareNormalizedSignatures> | null = null;
  let firstClarityIssue = '';

  for (const pageBuf of pageBuffers) {
    const { candidates, clarityIssue } = await extractCandidateSignaturesFromPage(
      pageBuf,
      mime !== 'application/pdf'
    );
    if (clarityIssue && !firstClarityIssue) firstClarityIssue = clarityIssue;

    for (const c of candidates) {
      const cmp = compareNormalizedSignatures(regNormalized, c.normalized);
      if (!bestComparison || cmp.score > bestComparison.score) {
        bestComparison = cmp;
        bestCandidate = c;
      }
    }
  }

  if (!bestCandidate || !bestComparison) {
    return {
      status: 'Unable to Verify',
      matchScore: null,
      message:
        firstClarityIssue ||
        'Unable to Verify: No detectable signature was found in the uploaded document. Ensure the document contains a clear, visible handwritten signature.',
      registeredSignatureId: regRow.id,
      extractedCropPath: '',
      verifiedAt,
    };
  }

  // Save extracted signature crop for visual side-by-side inspection
  const safeDocId = params.docId.replace(/[^a-zA-Z0-9_-]/g, '');
  const cropPath = path.resolve(USER_SIGNATURES_DIR, `extracted-${safeDocId}.png`);
  let savedCropPath = '';
  if (cropPath.startsWith(USER_SIGNATURES_DIR + path.sep)) {
    fs.writeFileSync(cropPath, bestCandidate.buffer);
    savedCropPath = cropPath;
  }

  const pct = Math.round(bestComparison.score * 100);
  const MATCH_THRESHOLD = 0.72;

  if (bestComparison.score >= MATCH_THRESHOLD) {
    return {
      status: 'Verified',
      matchScore: pct,
      message: `Verified: Signatures match. (${pct}% visual similarity with your registered signature.)`,
      registeredSignatureId: regRow.id,
      extractedCropPath: savedCropPath,
      verifiedAt,
      metrics: bestComparison.metrics,
    };
  }

  // Only mark Unable to Verify if extracted crop is genuinely too faint/sparse to judge reliably
  if (bestCandidate.normalized.inkRatio < 0.012 && bestComparison.score >= 0.35) {
    return {
      status: 'Unable to Verify',
      matchScore: pct,
      message: `Unable to Verify: Signature is unclear or too faint to confirm (${pct}% similarity). Upload a sharper scan.`,
      registeredSignatureId: regRow.id,
      extractedCropPath: savedCropPath,
      verifiedAt,
      metrics: bestComparison.metrics,
    };
  }

  return {
    status: 'Not Verified',
    matchScore: pct,
    message: `Not Verified: Signatures do not match. (${pct}% similarity with your registered signature.)`,
    registeredSignatureId: regRow.id,
    extractedCropPath: savedCropPath,
    verifiedAt,
    metrics: bestComparison.metrics,
  };
}
