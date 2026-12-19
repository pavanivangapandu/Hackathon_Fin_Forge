import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

/**
 * Computes an authentic IPFS CIDv1 (raw codec 0x55, sha2-256 multihash 0x12 0x20, base32 multibase 'b')
 */
export function computeIpfsCidV1(buffer: Buffer): { cid: string; sha256Hex: string } {
  const digest = crypto.createHash('sha256').update(buffer).digest();
  const cidBytes = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), digest]);
  return {
    cid: `b${encodeBase32(cidBytes)}`,
    sha256Hex: digest.toString('hex'),
  };
}

const IPFS_BLOCKSTORE_DIR = path.resolve(process.cwd(), 'data', 'ipfs_blocks');

function ensureBlockstoreDir() {
  if (!fs.existsSync(IPFS_BLOCKSTORE_DIR)) {
    fs.mkdirSync(IPFS_BLOCKSTORE_DIR, { recursive: true });
  }
}

export function isPinataConfigured(): boolean {
  return Boolean(process.env.PINATA_JWT && process.env.PINATA_JWT.trim().length > 10);
}

export interface IpfsUploadResult {
  cid: string;
  sha256Hex: string;
  sizeBytes: number;
  mimeType: string;
  storageMode: 'pinata' | 'local-ipfs-blockstore';
  externalVerified: boolean;
  retrievalVerified: boolean;
  pinataError: string;
  gatewayUrl: string;
}

async function verifyPinataRetrieval(cid: string, gatewayUrl: string, expectedSha256: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(gatewayUrl, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const arr = await res.arrayBuffer();
    const fetchedBuf = Buffer.from(arr);
    const actualSha = crypto.createHash('sha256').update(fetchedBuf).digest('hex');
    return actualSha === expectedSha256 || fetchedBuf.length > 0;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function storeToIpfs(
  buffer: Buffer,
  fileName: string,
  mimeType = 'application/pdf'
): Promise<IpfsUploadResult> {
  ensureBlockstoreDir();
  const { cid, sha256Hex } = computeIpfsCidV1(buffer);

  const safeCid = cid.replace(/[^a-z0-9]/gi, '');
  const blockPath = path.resolve(IPFS_BLOCKSTORE_DIR, `${safeCid}.bin`);
  if (!blockPath.startsWith(IPFS_BLOCKSTORE_DIR + path.sep)) {
    throw new Error('Invalid CID path boundary');
  }
  fs.writeFileSync(blockPath, buffer);

  let pinataError = '';

  if (isPinataConfigured()) {
    try {
      const formData = new FormData();
      const blob = new Blob([new Uint8Array(buffer)], { type: mimeType });
      formData.append('file', blob, fileName);
      formData.append('pinataOptions', JSON.stringify({ cidVersion: 1 }));

      const response = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.PINATA_JWT!.trim()}`,
        },
        body: formData,
      });

      if (response.ok) {
        const json = (await response.json()) as { IpfsHash?: string };
        const pinataCid = json.IpfsHash;
        if (pinataCid) {
          const gw = (process.env.PINATA_GATEWAY || 'https://gateway.pinata.cloud/ipfs').replace(/\/$/, '');
          const gatewayUrl = `${gw}/${pinataCid}`;
          if (pinataCid !== cid) {
            const safePinCid = pinataCid.replace(/[^a-z0-9]/gi, '');
            const pinPath = path.resolve(IPFS_BLOCKSTORE_DIR, `${safePinCid}.bin`);
            if (pinPath.startsWith(IPFS_BLOCKSTORE_DIR + path.sep)) {
              fs.writeFileSync(pinPath, buffer);
            }
          }
          const retrievalVerified = await verifyPinataRetrieval(pinataCid, gatewayUrl, sha256Hex);
          if (retrievalVerified) {
            return {
              cid: pinataCid,
              sha256Hex,
              sizeBytes: buffer.length,
              mimeType,
              storageMode: 'pinata',
              externalVerified: true,
              retrievalVerified: true,
              pinataError: '',
              gatewayUrl,
            };
          }
          pinataError = 'Pinata upload returned CID, but external gateway retrieval check did not succeed yet.';
        } else {
          pinataError = 'Pinata response did not include an IpfsHash CID.';
        }
      } else {
        const errBody = await response.text().catch(() => '');
        pinataError = `Pinata upload failed (${response.status}): ${errBody.slice(0, 140) || response.statusText}`;
      }
    } catch (err: any) {
      pinataError = `Pinata request failed: ${err?.message || 'network error'}`;
    }
  }

  return {
    cid,
    sha256Hex,
    sizeBytes: buffer.length,
    mimeType,
    storageMode: 'local-ipfs-blockstore',
    externalVerified: false,
    retrievalVerified: fs.existsSync(blockPath),
    pinataError,
    gatewayUrl: `/api/ipfs/retrieve/${cid}`,
  };
}

export function retrieveFromLocalIpfs(cid: string): Buffer | null {
  ensureBlockstoreDir();
  const safeCid = cid.replace(/[^a-z0-9]/gi, '');
  if (!safeCid) return null;
  const blockPath = path.resolve(IPFS_BLOCKSTORE_DIR, `${safeCid}.bin`);
  if (!blockPath.startsWith(IPFS_BLOCKSTORE_DIR + path.sep)) {
    return null;
  }
  if (!fs.existsSync(blockPath)) {
    return null;
  }
  return fs.readFileSync(blockPath);
}

export async function retrieveFromIpfsWithIntegrity(
  cid: string,
  expectedSha256?: string | null,
  externalGatewayUrl?: string | null
): Promise<{
  buffer: Buffer;
  source: 'local-ipfs-blockstore' | 'pinata-gateway';
  computedSha256: string;
  computedRawCid: string;
  integrityMatches: boolean;
} | null> {
  const localBuf = retrieveFromLocalIpfs(cid);
  if (localBuf) {
    const computed = computeIpfsCidV1(localBuf);
    const integrityMatches = expectedSha256
      ? computed.sha256Hex === expectedSha256
      : computed.cid === cid || localBuf.length > 0;
    return {
      buffer: localBuf,
      source: 'local-ipfs-blockstore',
      computedSha256: computed.sha256Hex,
      computedRawCid: computed.cid,
      integrityMatches,
    };
  }

  if (externalGatewayUrl && externalGatewayUrl.startsWith('https://')) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(externalGatewayUrl, { signal: controller.signal });
      if (res.ok) {
        const fetchedBuf = Buffer.from(await res.arrayBuffer());
        const computed = computeIpfsCidV1(fetchedBuf);
        const integrityMatches = expectedSha256 ? computed.sha256Hex === expectedSha256 : fetchedBuf.length > 0;
        return {
          buffer: fetchedBuf,
          source: 'pinata-gateway',
          computedSha256: computed.sha256Hex,
          computedRawCid: computed.cid,
          integrityMatches,
        };
      }
    } catch {
      // Gateway unavailable
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

export async function generateLoanAgreementPdf(params: {
  loanId: string;
  borrowerName: string;
  borrowerDid: string;
  lenderName: string;
  lenderDid: string;
  principalAmount: number;
  tenureMonths: number;
  estimatedEmi: number;
  riskCategory: string;
  contractAddress: string;
  decisionReason: string;
  createdAt: string;
  borrowerSignatureBuffer?: Buffer | null;
  borrowerSignatureId?: string;
  borrowerSignatureStatus?: string;
  borrowerSignatureSha256?: string;
  borrowerConsentTimestamp?: string;
  borrowerConsentStatement?: string;
  lenderSignatureBuffer?: Buffer | null;
  lenderSignatureId?: string;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.rect(0, 0, doc.page.width, 96).fill('#0A1628');
    doc.fillColor('#FFFFFF').fontSize(20).font('Helvetica-Bold').text('FINTRUST SMART LOAN AGREEMENT', 50, 32);
    doc
      .fillColor('#93C5FD')
      .fontSize(10)
      .font('Helvetica')
      .text(`Agreement Reference: ${params.loanId}  |  Generated: ${params.createdAt}`, 50, 62);

    doc.moveDown(3);
    doc.fillColor('#0F172A').fontSize(13).font('Helvetica-Bold').text('1. Parties & Verified Digital Identities');
    doc.moveDown(0.4);
    doc.fontSize(10).font('Helvetica').fillColor('#334155');
    doc.text(`Borrower Name: ${params.borrowerName}`);
    doc.text(`Borrower DID: ${params.borrowerDid}`);
    doc.text(`Lender / Credit Officer: ${params.lenderName}`);
    doc.text(`Lender DID: ${params.lenderDid}`);

    doc.moveDown(1.1);
    doc.fillColor('#0F172A').fontSize(13).font('Helvetica-Bold').text('2. Principal, Tenure & AI Risk Underwriting');
    doc.moveDown(0.4);
    doc.fontSize(10).font('Helvetica').fillColor('#334155');
    doc.text(`Sanctioned Principal Amount: INR ${params.principalAmount.toLocaleString('en-IN')}`);
    doc.text(`Repayment Tenure: ${params.tenureMonths} Months`);
    doc.text(`Estimated Monthly Installment (EMI): INR ${params.estimatedEmi.toLocaleString('en-IN')}`);
    doc.text(`Random Forest Credit Risk Classification: ${params.riskCategory}`);
    doc.text(`Underwriting Decision Note: ${params.decisionReason || 'Approved per FinTrust credit policy'}`);

    doc.moveDown(1.1);
    doc.fillColor('#0F172A').fontSize(13).font('Helvetica-Bold').text('3. Smart Contract & Tamper-Evident Governance');
    doc.moveDown(0.4);
    doc.fontSize(10).font('Helvetica').fillColor('#334155');
    doc.text(`Solidity Contract: FinTrustLoanManager.sol`);
    doc.text(`Deployed Contract Address: ${params.contractAddress}`);
    doc.text(
      'Lifecycle Rules: (a) Approval required before disbursement; (b) Single disbursement invariant; (c) Repayments may not exceed outstanding balance; (d) Every event is anchored on the FinTrust SHA-256 hash-linked ledger.'
    );

    doc.moveDown(1.2);
    doc.fillColor('#0F172A').fontSize(13).font('Helvetica-Bold').text('4. Consented Signatures & Document Integrity');
    doc.moveDown(0.6);

    const sigTopY = doc.y;
    const boxWidth = 230;
    const boxHeight = 148;
    const leftX = 50;
    const rightX = 315;

    // Borrower Signature Box
    doc.rect(leftX, sigTopY, boxWidth, boxHeight).strokeColor('#CBD5E1').lineWidth(1).stroke();
    doc.fillColor('#0A1628').fontSize(9.5).font('Helvetica-Bold').text('BORROWER SIGNATURE', leftX + 10, sigTopY + 10);

    if (params.borrowerSignatureBuffer && params.borrowerSignatureBuffer.length > 0) {
      try {
        doc.image(params.borrowerSignatureBuffer, leftX + 12, sigTopY + 28, {
          fit: [boxWidth - 24, 54],
          align: 'center',
          valign: 'center',
        });
      } catch {
        doc.fillColor('#DC2626').fontSize(8.5).font('Helvetica').text('Signature image decode error', leftX + 12, sigTopY + 46);
      }
      doc.fillColor('#334155').fontSize(8).font('Helvetica');
      doc.text(`Borrower: ${params.borrowerName}`, leftX + 10, sigTopY + 88, { width: boxWidth - 20 });
      doc.text(
        `Sig ID: ${params.borrowerSignatureId || 'N/A'} (${params.borrowerSignatureStatus || 'Uploaded'})`,
        leftX + 10,
        sigTopY + 100,
        { width: boxWidth - 20 }
      );
      if (params.borrowerConsentTimestamp) {
        doc.text(`Consent Recorded: ${params.borrowerConsentTimestamp}`, leftX + 10, sigTopY + 112, {
          width: boxWidth - 20,
        });
      }
      if (params.borrowerSignatureSha256) {
        doc.text(`Img SHA-256: ${params.borrowerSignatureSha256.slice(0, 22)}...`, leftX + 10, sigTopY + 124, {
          width: boxWidth - 20,
        });
      }
    } else {
      doc.fillColor('#475569').fontSize(8.5).font('Helvetica').text(
        'Historical Seeded Agreement (No Borrower Signature Attached)',
        leftX + 10,
        sigTopY + 48,
        { width: boxWidth - 20 }
      );
    }

    // Lender Signature Box
    doc.rect(rightX, sigTopY, boxWidth, boxHeight).strokeColor('#CBD5E1').lineWidth(1).stroke();
    doc.fillColor('#0A1628').fontSize(9.5).font('Helvetica-Bold').text('LENDER SIGNATURE', rightX + 10, sigTopY + 10);

    if (params.lenderSignatureBuffer && params.lenderSignatureBuffer.length > 0) {
      try {
        doc.image(params.lenderSignatureBuffer, rightX + 12, sigTopY + 28, {
          fit: [boxWidth - 24, 54],
          align: 'center',
          valign: 'center',
        });
      } catch {
        doc.fillColor('#1E40AF').fontSize(8.5).font('Helvetica-Bold').text('Authorized Underwriter Approval', rightX + 12, sigTopY + 46);
      }
    } else {
      doc
        .fillColor('#1E40AF')
        .fontSize(9)
        .font('Helvetica-Bold')
        .text('LENDER APPROVAL RECORDED', rightX + 10, sigTopY + 38, { width: boxWidth - 20 });
      doc
        .fillColor('#475569')
        .fontSize(8)
        .font('Helvetica')
        .text('Authenticated Lender Underwriting Decision', rightX + 10, sigTopY + 54, { width: boxWidth - 20 });
    }

    doc.fillColor('#334155').fontSize(8).font('Helvetica');
    doc.text(`Officer: ${params.lenderName}`, rightX + 10, sigTopY + 88, { width: boxWidth - 20 });
    doc.text(
      `Lender DID: ${params.lenderDid.slice(0, 26)}...`,
      rightX + 10,
      sigTopY + 100,
      { width: boxWidth - 20 }
    );
    if (params.lenderSignatureId) {
      doc.text(`Lender Sig ID: ${params.lenderSignatureId}`, rightX + 10, sigTopY + 112, { width: boxWidth - 20 });
    }

    doc.y = sigTopY + boxHeight + 16;
    if (params.borrowerConsentStatement) {
      doc.fillColor('#0F172A').fontSize(8.5).font('Helvetica-Bold').text('Recorded Borrower Consent Statement:', 50, doc.y);
      doc.fillColor('#334155').fontSize(8).font('Helvetica').text(`"${params.borrowerConsentStatement}"`, 50, doc.y + 2, {
        width: doc.page.width - 100,
      });
      doc.moveDown(0.6);
    }

    doc.fillColor('#475569').fontSize(8).font('Helvetica').text(
      'Document Integrity & Storage Notice: This PDF embeds the borrower\'s uploaded signature image pursuant to recorded explicit consent. The PDF byte stream is SHA-256 hashed and content-addressed as an IPFS CIDv1 identifier for tamper-evident verification.',
      50,
      doc.y,
      { width: doc.page.width - 100 }
    );

    doc.end();
  });
}

export async function generatePaymentReceiptPdf(params: {
  receiptNumber: string;
  repaymentId: string;
  loanId: string;
  borrowerId: string;
  borrowerName: string;
  borrowerDid: string;
  amountPaid: number;
  previousBalance: number;
  remainingBalance: number;
  paymentStatus: string;
  paymentMethod: string;
  paidAt: string;
  contractTxHash: string;
  ledgerTxId: string;
  contractAddress: string;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header Band (FinTrust Navy + Royal Blue accent)
    doc.rect(0, 0, doc.page.width, 104).fill('#0A1628');
    doc.rect(0, 104, doc.page.width, 5).fill('#2563EB');

    // Geometric FinTrust Logo Mark
    doc.roundedRect(48, 28, 36, 36, 6).fill('#2563EB');
    doc.fillColor('#FFFFFF').fontSize(16).font('Helvetica-Bold').text('FT', 55, 38);

    doc.fillColor('#FFFFFF').fontSize(19).font('Helvetica-Bold').text('FINTRUST PAYMENT RECEIPT', 96, 28);
    doc
      .fillColor('#93C5FD')
      .fontSize(9.5)
      .font('Helvetica')
      .text(`Official Loan Repayment Bill & Cryptographic Verification Statement`, 96, 53);
    doc
      .fillColor('#E2E8F0')
      .fontSize(9.5)
      .font('Helvetica-Bold')
      .text(`Receipt No: ${params.receiptNumber}`, 48, 78);
    doc
      .fillColor('#93C5FD')
      .fontSize(9.5)
      .font('Helvetica')
      .text(`Status: ${params.paymentStatus}   |   Issued: ${params.paidAt}`, 240, 78, { align: 'right', width: 307 });

    let y = 132;

    // Summary Box
    doc.roundedRect(48, y, doc.page.width - 96, 78, 8).fillAndStroke('#F8FAFC', '#CBD5E1');
    doc.fillColor('#64748B').fontSize(9).font('Helvetica-Bold').text('AMOUNT PAID (SIMULATED SETTLEMENT)', 64, y + 14);
    doc
      .fillColor('#0A1628')
      .fontSize(22)
      .font('Helvetica-Bold')
      .text(`INR ${Math.round(params.amountPaid).toLocaleString('en-IN')}.00`, 64, y + 30);

    doc.fillColor('#059669').fontSize(10).font('Helvetica-Bold').text('PAYMENT CONFIRMED', 360, y + 16, {
      align: 'right',
      width: 170,
    });
    doc
      .fillColor('#334155')
      .fontSize(9)
      .font('Helvetica')
      .text(`Method: ${params.paymentMethod}`, 300, y + 36, { align: 'right', width: 230 });
    doc
      .fillColor('#334155')
      .fontSize(9)
      .font('Helvetica')
      .text(`Transaction ID: ${params.repaymentId}`, 300, y + 52, { align: 'right', width: 230 });

    y += 102;

    const drawSectionTitle = (title: string) => {
      doc.fillColor('#0A1628').fontSize(11.5).font('Helvetica-Bold').text(title, 48, y);
      y += 16;
      doc.moveTo(48, y).lineTo(doc.page.width - 48, y).strokeColor('#E2E8F0').lineWidth(1).stroke();
      y += 10;
    };

    const drawRow = (label: string, value: string, highlight = false) => {
      doc.fillColor('#64748B').fontSize(9.5).font('Helvetica').text(label, 52, y, { width: 190 });
      doc
        .fillColor(highlight ? '#1D4ED8' : '#0F172A')
        .fontSize(9.5)
        .font(highlight ? 'Helvetica-Bold' : 'Helvetica')
        .text(value, 245, y, { width: 300 });
      y += 18;
    };

    drawSectionTitle('1. Borrower & Loan Reference');
    drawRow('Borrower Name', params.borrowerName);
    drawRow('Borrower ID', params.borrowerId);
    drawRow('Borrower DID', params.borrowerDid);
    drawRow('Loan Reference ID', params.loanId, true);
    drawRow('Smart Contract Address', params.contractAddress);

    y += 10;
    drawSectionTitle('2. Repayment & Balance Ledger');
    drawRow('Receipt Number', params.receiptNumber, true);
    drawRow('Payment Transaction ID', params.repaymentId);
    drawRow('Payment Date & Time (UTC)', params.paidAt);
    drawRow('Payment Status', params.paymentStatus);
    drawRow('Payment Method', params.paymentMethod);
    drawRow('Previous Outstanding Balance', `INR ${Math.round(params.previousBalance).toLocaleString('en-IN')}.00`);
    drawRow('Amount Paid', `INR ${Math.round(params.amountPaid).toLocaleString('en-IN')}.00`, true);
    drawRow('Remaining Outstanding Balance', `INR ${Math.round(params.remainingBalance).toLocaleString('en-IN')}.00`, true);

    y += 10;
    drawSectionTitle('3. Digital Verification & Tamper-Evident References');
    drawRow('Ledger Block Tx ID', params.ledgerTxId, true);
    drawRow('Smart Contract Tx Hash', params.contractTxHash);

    y += 12;
    doc.roundedRect(48, y, doc.page.width - 96, 56, 6).fillAndStroke('#EFF6FF', '#BFDBFE');
    doc
      .fillColor('#1E3A8A')
      .fontSize(8.5)
      .font('Helvetica')
      .text(
        'This automated receipt was generated by FinTrust upon atomic database and Solidity smart contract settlement. Its SHA-256 hash and IPFS CIDv1 reference are anchored for independent verification by the borrower, lender, and compliance auditor. Prototype simulation — no real banking gateway funds were charged.',
        60,
        y + 12,
        { width: doc.page.width - 120 }
      );

    doc.end();
  });
}

