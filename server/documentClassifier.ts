import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';
import { createWorker, Worker } from 'tesseract.js';
import { documentClassifierModel } from './mlEngine.ts';

const require = createRequire(import.meta.url);
const engLangData = require('@tesseract.js-data/eng') as {
  code: string;
  gzip: boolean;
  langPath: string;
};

const execFileAsync = promisify(execFile);

export const DOCUMENT_CATEGORIES = [
  'Aadhaar Demo Document',
  'PAN Demo Document',
  'Address Proof',
  'Income Proof',
  'Bank Statement',
  'Employment Proof',
  'Student ID',
  'Admission or Fee Document',
  'Screenshot / Unrelated Content',
  'Blank or Unreadable Document',
  'Other / Uncertain Document',
] as const;

export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

export type ClassificationResultCode =
  | 'VERIFIED'
  | 'WRONG DOCUMENT'
  | 'UNRELATED DOCUMENT'
  | 'UNREADABLE DOCUMENT'
  | 'MANUAL REVIEW REQUIRED';

export interface DocumentClassificationOutcome {
  classificationResult: ClassificationResultCode;
  status: 'Verified' | 'Rejected' | 'Under Review';
  requiredCategory: string;
  detectedCategory: DocumentCategory;
  aiConfidence: number;
  ocrStatus: string;
  ocrTextPreview: string;
  rejectionReason: string;
  analysisSummary: string;
}

// Serialized local Tesseract OCR queue using offline @tesseract.js-data/eng traineddata
let ocrWorkerPromise: Promise<Worker> | null = null;
let ocrQueue: Promise<any> = Promise.resolve();

async function getOcrWorker(): Promise<Worker> {
  if (!ocrWorkerPromise) {
    const cacheDir = path.join(os.tmpdir(), 'fintrust-tess-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    ocrWorkerPromise = createWorker('eng', 1, {
      langPath: engLangData.langPath,
      cachePath: cacheDir,
    }).catch((err) => {
      ocrWorkerPromise = null;
      throw err;
    });
  }
  return ocrWorkerPromise;
}

async function runLocalTesseractOcr(imageBuffer: Buffer): Promise<{ text: string; confidence: number }> {
  const run = async () => {
    const worker = await getOcrWorker();
    const res = await worker.recognize(imageBuffer);
    return {
      text: String(res.data?.text || '').replace(/\s+/g, ' ').trim(),
      confidence: Number(res.data?.confidence || 0),
    };
  };
  const task = ocrQueue.then(run, run);
  ocrQueue = task.catch(() => undefined);
  return task;
}

function parsePngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24) return null;
  if (buffer[0] !== 0x89 || buffer[1] !== 0x50 || buffer[2] !== 0x4e || buffer[3] !== 0x47) return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return { width, height };
}

function isBlankSolidPng(buffer: Buffer): boolean {
  try {
    const idatChunks: Buffer[] = [];
    let offset = 8;
    while (offset + 8 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
      if (offset + 12 + length > buffer.length) break;
      if (type === 'IDAT') {
        idatChunks.push(buffer.subarray(offset + 8, offset + 8 + length));
      }
      offset += 12 + length;
      if (type === 'IEND') break;
    }
    if (idatChunks.length === 0) return true;
    const raw = zlib.inflateSync(Buffer.concat(idatChunks), { maxOutputLength: 2 * 1024 * 1024 });
    if (raw.length < 16) return true;
    const distinct = new Set<number>();
    const step = Math.max(1, Math.floor(raw.length / 4000));
    for (let i = 1; i < raw.length; i += step) {
      distinct.add(raw[i]);
      if (distinct.size > 4) return false;
    }
    return distinct.size <= 3;
  } catch {
    return false;
  }
}

function parseJpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2;
      continue;
    }
    if (offset + 4 >= buffer.length) break;
    const len = buffer.readUInt16BE(offset + 2);
    if (marker >= 0xc0 && marker <= 0xc3 && offset + 9 < buffer.length) {
      const height = buffer.readUInt16BE(offset + 5);
      const width = buffer.readUInt16BE(offset + 7);
      return { width, height };
    }
    if (len < 2) break;
    offset += 2 + len;
  }
  return null;
}

async function extractPdfTextSignals(buffer: Buffer): Promise<{
  readable: boolean;
  pageCount: number;
  extractedText: string;
  hasVisualOperators: boolean;
  error?: string;
}> {
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      verbosity: 0,
    });
    const pdfDoc = await loadingTask.promise;
    const pageCount = pdfDoc.numPages;
    if (!pageCount || pageCount < 1) {
      return {
        readable: false,
        pageCount: 0,
        extractedText: '',
        hasVisualOperators: false,
        error: 'PDF contains zero pages.',
      };
    }

    const maxPages = Math.min(pageCount, 4);
    const chunks: string[] = [];
    let hasVisualOperators = false;
    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        .map((item: any) => (typeof item?.str === 'string' ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (pageText) chunks.push(pageText);
      const opList = await page.getOperatorList().catch(() => null);
      if (opList && Array.isArray(opList.fnArray) && opList.fnArray.length > 4) {
        hasVisualOperators = true;
      }
    }

    const extractedText = chunks.join('\n').trim();
    return { readable: true, pageCount, extractedText, hasVisualOperators };
  } catch (err: any) {
    return {
      readable: false,
      pageCount: 0,
      extractedText: '',
      hasVisualOperators: false,
      error: err?.message || 'Unable to parse PDF structure.',
    };
  }
}

async function rasterizeScannedPdfAndOcr(buffer: Buffer): Promise<{ text: string; confidence: number }> {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fintrust-pdf-ocr-'));
  const pdfPath = path.join(workDir, `${crypto.randomUUID()}.pdf`);
  const outPattern = path.join(workDir, 'page-%d.png');

  try {
    fs.writeFileSync(pdfPath, buffer);
    await execFileAsync(
      'gs',
      [
        '-dSAFER',
        '-dBATCH',
        '-dNOPAUSE',
        '-sDEVICE=png16m',
        '-r180',
        '-dFirstPage=1',
        '-dLastPage=2',
        `-sOutputFile=${outPattern}`,
        pdfPath,
      ],
      { timeout: 15000 }
    );

    const pngFiles = fs
      .readdirSync(workDir)
      .filter((f) => f.startsWith('page-') && f.endsWith('.png'))
      .sort();

    if (pngFiles.length === 0) {
      throw new Error('No rasterized pages produced from scanned PDF.');
    }

    const texts: string[] = [];
    const confs: number[] = [];
    for (const file of pngFiles) {
      const pageBuf = fs.readFileSync(path.join(workDir, file));
      const preprocessed = await sharp(pageBuf).grayscale().normalize().sharpen().png().toBuffer();
      const ocr = await runLocalTesseractOcr(preprocessed);
      if (ocr.text) {
        texts.push(ocr.text);
        confs.push(ocr.confidence);
      }
    }

    const avgConf =
      confs.length > 0 ? confs.reduce((sum, v) => sum + v, 0) / confs.length : 0;
    return { text: texts.join('\n').trim(), confidence: avgConf };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

export function getClassificationThreshold(): number {
  const raw = Number(process.env.DOC_CLASSIFICATION_THRESHOLD || 0.72);
  if (!Number.isFinite(raw)) return 0.72;
  return Math.min(0.95, Math.max(0.5, raw));
}

function doesCategoryMatch(requiredCategory: string, detectedCategory: DocumentCategory): boolean {
  if (requiredCategory === detectedCategory) return true;
  if (requiredCategory === 'KYC Identity Demo Document') {
    return (
      detectedCategory === 'Aadhaar Demo Document' ||
      detectedCategory === 'PAN Demo Document' ||
      detectedCategory === 'Address Proof'
    );
  }
  return false;
}

export async function classifyUploadedDocument(params: {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  requiredCategory: string;
  docKey: string;
}): Promise<DocumentClassificationOutcome> {
  const normalizedMime = params.mimeType === 'image/jpg' ? 'image/jpeg' : params.mimeType;
  let ocrStatus = 'Pending';
  let extractedText = '';
  let ocrMeanConfidence: number | undefined;
  let isImage = false;
  let imageStats: { width: number; height: number; meanStdDev: number } | undefined;

  try {
    if (normalizedMime === 'application/pdf') {
      const pdfSig = await extractPdfTextSignals(params.buffer);
      if (!pdfSig.readable) {
        return {
          classificationResult: 'UNREADABLE DOCUMENT',
          status: 'Rejected',
          requiredCategory: params.requiredCategory,
          detectedCategory: 'Blank or Unreadable Document',
          aiConfidence: 0.96,
          ocrStatus: 'PDF Parse Failed',
          ocrTextPreview: '',
          rejectionReason: pdfSig.error || 'PDF document is corrupt or unreadable.',
          analysisSummary: 'PDF decoding failed.',
        };
      }

      if (pdfSig.extractedText.length === 0 && !pdfSig.hasVisualOperators) {
        return {
          classificationResult: 'UNREADABLE DOCUMENT',
          status: 'Rejected',
          requiredCategory: params.requiredCategory,
          detectedCategory: 'Blank or Unreadable Document',
          aiConfidence: 0.97,
          ocrStatus: 'Blank PDF Detected',
          ocrTextPreview: '',
          rejectionReason:
            'Uploaded PDF appears completely blank with no extractable text or visual document graphics.',
          analysisSummary: 'Blank PDF rejected prior to OCR.',
        };
      }

      if (pdfSig.extractedText.length >= 25) {
        extractedText = pdfSig.extractedText;
        ocrStatus = 'Local PDF.js Text + ML Verified';
      } else {
        // Scanned / image-based PDF -> Ghostscript rasterize + Tesseract OCR
        const scannedOcr = await rasterizeScannedPdfAndOcr(params.buffer);
        extractedText = scannedOcr.text;
        ocrMeanConfidence = scannedOcr.confidence;
        ocrStatus = `Local Tesseract PDF OCR (${Math.round(scannedOcr.confidence)}% char conf)`;
      }
    } else {
      isImage = true;
      const dims =
        normalizedMime === 'image/png' ? parsePngDimensions(params.buffer) : parseJpegDimensions(params.buffer);

      if (dims && (dims.width < 40 || dims.height < 40)) {
        return {
          classificationResult: 'UNREADABLE DOCUMENT',
          status: 'Rejected',
          requiredCategory: params.requiredCategory,
          detectedCategory: 'Blank or Unreadable Document',
          aiConfidence: 0.97,
          ocrStatus: 'Image Too Small',
          ocrTextPreview: '',
          rejectionReason: `Image resolution (${dims.width}x${dims.height}px) is too low or blank to verify document fields.`,
          analysisSummary: 'Image rejected prior to OCR due to insufficient dimensions.',
        };
      }

      if (normalizedMime === 'image/png' && isBlankSolidPng(params.buffer)) {
        return {
          classificationResult: 'UNREADABLE DOCUMENT',
          status: 'Rejected',
          requiredCategory: params.requiredCategory,
          detectedCategory: 'Blank or Unreadable Document',
          aiConfidence: 0.98,
          ocrStatus: 'Blank Image Detected',
          ocrTextPreview: '',
          rejectionReason:
            'Uploaded PNG image is blank or uniform solid color with no readable document content.',
          analysisSummary: 'Uniform solid PNG rejected prior to OCR.',
        };
      }

      const img = sharp(params.buffer);
      const meta = await img.metadata();
      const stats = await img.stats();
      const width = meta.width || dims?.width || 0;
      const height = meta.height || dims?.height || 0;
      const meanStdDev =
        stats.channels && stats.channels.length > 0
          ? stats.channels.reduce((acc, ch) => acc + ch.stdev, 0) / stats.channels.length
          : 0;

      imageStats = { width, height, meanStdDev };

      if (width < 40 || height < 40 || meanStdDev < 2.2) {
        return {
          classificationResult: 'UNREADABLE DOCUMENT',
          status: 'Rejected',
          requiredCategory: params.requiredCategory,
          detectedCategory: 'Blank or Unreadable Document',
          aiConfidence: 0.97,
          ocrStatus: 'Blank or Low-Variance Image',
          ocrTextPreview: '',
          rejectionReason:
            'Uploaded image has near-zero visual contrast or blank surface and contains no readable text.',
          analysisSummary: `Sharp variance check (${meanStdDev.toFixed(2)}) detected blank image.`,
        };
      }

      // Preprocess for clean Tesseract OCR (upscale small documents, grayscale, normalize, sharpen)
      let pipeline = sharp(params.buffer);
      if (width > 0 && width < 900) {
        pipeline = pipeline.resize({ width: Math.min(1800, width * 2), kernel: sharp.kernel.lanczos3 });
      }
      const preprocessedPng = await pipeline.grayscale().normalize().sharpen().png().toBuffer();

      const imgOcr = await runLocalTesseractOcr(preprocessedPng);
      extractedText = imgOcr.text;
      ocrMeanConfidence = imgOcr.confidence;
      ocrStatus = `Local Tesseract OCR (${Math.round(imgOcr.confidence)}% word conf)`;
    }

    // Run local ML + structural classifier on extracted text content ONLY (filename is intentionally ignored)
    const prediction = documentClassifierModel.classifyText({
      extractedText,
      ocrMeanConfidence,
      isImage,
      imageStats,
    });

    const threshold = getClassificationThreshold();
    const finalOcrPreview = extractedText.slice(0, 400);
    const detectedCategory = prediction.predictedCategory as DocumentCategory;

    if (!prediction.isReadable || detectedCategory === 'Blank or Unreadable Document') {
      return {
        classificationResult: 'UNREADABLE DOCUMENT',
        status: 'Rejected',
        requiredCategory: params.requiredCategory,
        detectedCategory: 'Blank or Unreadable Document',
        aiConfidence: prediction.confidence,
        ocrStatus,
        ocrTextPreview: finalOcrPreview,
        rejectionReason:
          prediction.reason || 'Document appears blank, corrupted, heavily blurred, or lacks readable text.',
        analysisSummary: prediction.reason,
      };
    }

    if (prediction.isScreenshotOrUnrelated || detectedCategory === 'Screenshot / Unrelated Content') {
      return {
        classificationResult: 'UNRELATED DOCUMENT',
        status: 'Rejected',
        requiredCategory: params.requiredCategory,
        detectedCategory: 'Screenshot / Unrelated Content',
        aiConfidence: prediction.confidence,
        ocrStatus,
        ocrTextPreview: finalOcrPreview,
        rejectionReason:
          prediction.reason ||
          'Uploaded file was detected as an unrelated screenshot or non-document image rather than a valid verification document.',
        analysisSummary: prediction.reason,
      };
    }

    if (
      detectedCategory === 'Other / Uncertain Document' ||
      prediction.confidence < threshold ||
      (prediction.margin < 0.08 && !doesCategoryMatch(params.requiredCategory, detectedCategory))
    ) {
      return {
        classificationResult: 'MANUAL REVIEW REQUIRED',
        status: 'Under Review',
        requiredCategory: params.requiredCategory,
        detectedCategory,
        aiConfidence: prediction.confidence,
        ocrStatus,
        ocrTextPreview: finalOcrPreview,
        rejectionReason: `Insufficient automated confidence (${Math.round(
          prediction.confidence * 100
        )}% vs ${Math.round(threshold * 100)}% required). ${prediction.reason} Saved for lender manual review.`,
        analysisSummary: prediction.reason,
      };
    }

    if (!doesCategoryMatch(params.requiredCategory, detectedCategory)) {
      return {
        classificationResult: 'WRONG DOCUMENT',
        status: 'Rejected',
        requiredCategory: params.requiredCategory,
        detectedCategory,
        aiConfidence: prediction.confidence,
        ocrStatus,
        ocrTextPreview: finalOcrPreview,
        rejectionReason: `Wrong document type: required "${params.requiredCategory}", but content was classified as "${detectedCategory}" (${Math.round(
          prediction.confidence * 100
        )}% confidence). ${prediction.reason}`,
        analysisSummary: prediction.reason,
      };
    }

    return {
      classificationResult: 'VERIFIED',
      status: 'Verified',
      requiredCategory: params.requiredCategory,
      detectedCategory,
      aiConfidence: prediction.confidence,
      ocrStatus,
      ocrTextPreview: finalOcrPreview,
      rejectionReason: '',
      analysisSummary: prediction.reason,
    };
  } catch (err: any) {
    // Do NOT delete the uploaded file or mark it verified when an OCR/classification service error occurs
    const detail = err?.message || 'Unknown local OCR error';
    return {
      classificationResult: 'MANUAL REVIEW REQUIRED',
      status: 'Under Review',
      requiredCategory: params.requiredCategory,
      detectedCategory: 'Other / Uncertain Document',
      aiConfidence: 0,
      ocrStatus: `${ocrStatus} (Local OCR Error)`,
      ocrTextPreview: extractedText.slice(0, 400),
      rejectionReason: `Local OCR verification encountered an error (${detail}). Document preserved and sent for lender manual review.`,
      analysisSummary: `Local OCR/ML pipeline error: ${detail}`,
    };
  }
}
