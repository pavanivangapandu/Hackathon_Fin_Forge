import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertTriangle,
  CheckCircle2,
  Crop,
  FileSignature,
  History,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { syncUserSignatureToFirestore } from '../lib/firebase';
import { useAuthImageUrl } from '../lib/webauthn';
import { SignatureAuditEvent, SignatureRecord, StoredDocumentRecord } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface SignatureSectionProps {
  compact?: boolean;
  onStatusChanged?: (signature: SignatureRecord | null) => void;
}

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function SignatureSection({ compact = false, onStatusChanged }: SignatureSectionProps) {
  const { user, token, apiFetch, refreshUser, notify } = useAuth();
  const [signature, setSignature] = useState<SignatureRecord | null>(null);
  const [auditEvents, setAuditEvents] = useState<SignatureAuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [consentChecked, setConsentChecked] = useState(false);

  // PDF Interactive Crop Extraction state
  const [pendingPdf, setPendingPdf] = useState<{ fileName: string; base64Data: string } | null>(null);
  const [pdfPageDimensions, setPdfPageDimensions] = useState<{ width: number; height: number } | null>(null);
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [draggingStart, setDraggingStart] = useState<{ x: number; y: number } | null>(null);
  const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Document Signature Verification state
  const [userDocs, setUserDocs] = useState<StoredDocumentRecord[]>([]);
  const [selectedDocId, setSelectedDocId] = useState('');
  const [verifyingDocSig, setVerifyingDocSig] = useState(false);
  const [docSigResult, setDocSigResult] = useState<{
    docId: string;
    fileName: string;
    status: string;
    matchScore: number | null;
    message: string;
    hasCrop: boolean;
    verifiedAt: string;
  } | null>(null);

  const previewImgUrl = useAuthImageUrl(signature?.previewUrl, token);
  const extractedCropUrl = useAuthImageUrl(
    docSigResult?.hasCrop
      ? `/api/documents/${encodeURIComponent(docSigResult.docId)}/signature-crop?v=${encodeURIComponent(docSigResult.verifiedAt)}`
      : null,
    token
  );

  async function loadSignature() {
    try {
      const [sigRes, docsRes] = await Promise.all([
        apiFetch<{ signature: SignatureRecord | null; auditEvents: SignatureAuditEvent[] }>('/api/signatures/me'),
        apiFetch<{ allDocuments?: StoredDocumentRecord[] }>('/api/documents/requirements').catch(() => ({ allDocuments: [] })),
      ]);
      setSignature(sigRes.signature);
      setAuditEvents(sigRes.auditEvents || []);
      const docs = docsRes.allDocuments || [];
      setUserDocs(docs);
      if (docs.length > 0) {
        setSelectedDocId((prev) => (prev && docs.some((d) => d.id === prev) ? prev : docs[0].id));
      }
      onStatusChanged?.(sigRes.signature);
    } catch {
      // Ignore initial load failure
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSignature();
  }, []);

  async function handleVerifySelectedDocSignature() {
    if (!selectedDocId) return;
    setVerifyingDocSig(true);
    try {
      const res = await apiFetch<{
        document: StoredDocumentRecord;
        signatureVerification: {
          status: string;
          matchScore: number | null;
          message: string;
          extractedCropPath: string;
          verifiedAt: string;
        };
      }>(`/api/documents/${encodeURIComponent(selectedDocId)}/verify-signature`, { method: 'POST' });
      const sv = res.signatureVerification;
      setDocSigResult({
        docId: res.document.id,
        fileName: res.document.file_name,
        status: sv.status,
        matchScore: sv.matchScore,
        message: sv.message,
        hasCrop: Boolean(sv.extractedCropPath),
        verifiedAt: sv.verifiedAt,
      });
      await loadSignature();
      notify(
        sv.status === 'Verified' ? 'success' : sv.status === 'Not Verified' ? 'error' : 'info',
        sv.message
      );
    } catch (err: any) {
      notify('error', err.message || 'Document signature verification failed.');
    } finally {
      setVerifyingDocSig(false);
    }
  }

  async function renderPdfPageToCanvas(base64Data: string) {
    const clean = base64Data.replace(/^data:[^;]+;base64,/, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    const loadingTask = pdfjsLib.getDocument({ data: bytes });
    const pdf = await loadingTask.promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 1.35 });

    setPdfPageDimensions({ width: viewport.width, height: viewport.height });
    setTimeout(async () => {
      const canvas = pdfCanvasRef.current;
      if (!canvas) return;
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      // Default selection box to bottom-left/center signature zone
      setCropRect({
        x: Math.round(viewport.width * 0.1),
        y: Math.round(viewport.height * 0.55),
        w: Math.round(viewport.width * 0.45),
        h: Math.round(viewport.height * 0.22),
      });
    }, 30);
  }

  async function uploadToServer(params: {
    fileName: string;
    mimeType: string;
    base64Data: string;
    renderedPngBase64?: string;
  }) {
    setUploading(true);
    try {
      const res = await apiFetch<{
        signature: SignatureRecord;
        auditEvents: SignatureAuditEvent[];
      }>('/api/signatures/upload', {
        method: 'POST',
        body: JSON.stringify(params),
      });
      setSignature(res.signature);
      setAuditEvents(res.auditEvents || []);
      setPendingPdf(null);
      setCropRect(null);
      setConsentChecked(false);
      await refreshUser();
      onStatusChanged?.(res.signature);

      if (user) {
        void syncUserSignatureToFirestore({
          id: res.signature.id,
          uid: user.id,
          fileName: res.signature.fileName,
          mimeType: res.signature.mimeType,
          sha256Hex: res.signature.sha256Hex,
          status: res.signature.status,
          consentConfirmed: res.signature.consentConfirmed,
          signatureDigestHex: res.signature.signatureDigestHex,
          uploadedAt: res.signature.uploadedAt,
          verifiedAt: res.signature.verifiedAt,
        });
      }

      notify(
        'success',
        'Signature image saved (Status: Uploaded). Confirm explicit signer consent below to verify image integrity.'
      );
    } catch (err: any) {
      notify('error', err.message || 'Signature upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const mime = file.type.toLowerCase();
    if (!['image/png', 'image/jpeg', 'image/jpg', 'application/pdf'].includes(mime)) {
      notify('error', 'Signature must be a PNG, JPG, JPEG, or PDF file.');
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      notify('error', 'Signature file must be 4 MB or less.');
      return;
    }

    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read signature file.'));
        reader.readAsDataURL(file);
      });

      if (mime === 'application/pdf') {
        setPendingPdf({ fileName: file.name, base64Data });
        await renderPdfPageToCanvas(base64Data);
      } else {
        await uploadToServer({ fileName: file.name, mimeType: mime, base64Data });
      }
    } catch (err: any) {
      notify('error', err.message || 'Unable to process signature file.');
    } finally {
      e.target.value = '';
    }
  }

  function extractCanvasRegionToPng(useFullPage: boolean): string | null {
    const src = pdfCanvasRef.current;
    if (!src) return null;

    const region =
      !useFullPage && cropRect && cropRect.w >= 20 && cropRect.h >= 20
        ? cropRect
        : { x: 0, y: 0, w: src.width, h: src.height };

    const out = document.createElement('canvas');
    out.width = Math.max(40, Math.round(region.w));
    out.height = Math.max(20, Math.round(region.h));
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(
      src,
      Math.round(region.x),
      Math.round(region.y),
      Math.round(region.w),
      Math.round(region.h),
      0,
      0,
      out.width,
      out.height
    );
    return out.toDataURL('image/png');
  }

  async function handleConfirmPdfExtract(useFullPage: boolean) {
    if (!pendingPdf) return;
    const pngBase64 = extractCanvasRegionToPng(useFullPage);
    if (!pngBase64) {
      notify('error', 'Failed to extract signature image from PDF preview.');
      return;
    }
    await uploadToServer({
      fileName: pendingPdf.fileName,
      mimeType: 'application/pdf',
      base64Data: pendingPdf.base64Data,
      renderedPngBase64: pngBase64,
    });
  }

  async function handleVerifySignature() {
    if (!consentChecked) {
      notify('error', 'Check the explicit signer consent box first to record your signature authorization.');
      return;
    }
    setVerifying(true);
    try {
      const res = await apiFetch<{
        signature: SignatureRecord;
        auditEvents: SignatureAuditEvent[];
      }>('/api/signatures/verify', {
        method: 'POST',
        body: JSON.stringify({
          consentConfirmed: true,
          statement: `I (${user?.fullName}) authorize this signature for binding FinTrust loan confirmation documents.`,
        }),
      });
      setSignature(res.signature);
      setAuditEvents(res.auditEvents || []);
      await refreshUser();
      onStatusChanged?.(res.signature);

      if (user) {
        void syncUserSignatureToFirestore({
          id: res.signature.id,
          uid: user.id,
          fileName: res.signature.fileName,
          mimeType: res.signature.mimeType,
          sha256Hex: res.signature.sha256Hex,
          status: res.signature.status,
          consentConfirmed: res.signature.consentConfirmed,
          signatureDigestHex: res.signature.signatureDigestHex,
          uploadedAt: res.signature.uploadedAt,
          verifiedAt: res.signature.verifiedAt,
        });
      }

      notify('success', 'Signer consent and SHA-256 signature image integrity seal recorded on the ledger.');
    } catch (err: any) {
      notify('error', err.message || 'Signature verification failed.');
    } finally {
      setVerifying(false);
    }
  }

  function handleCanvasMouseDown(e: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = pdfCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = (e.clientX - rect.left) * scaleX;
    const y = (e.clientY - rect.top) * scaleY;
    setDraggingStart({ x, y });
    setCropRect({ x, y, w: 0, h: 0 });
  }

  function handleCanvasMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!draggingStart || !pdfCanvasRef.current) return;
    const canvas = pdfCanvasRef.current;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const curX = Math.max(0, Math.min(canvas.width, (e.clientX - rect.left) * scaleX));
    const curY = Math.max(0, Math.min(canvas.height, (e.clientY - rect.top) * scaleY));
    setCropRect({
      x: Math.min(draggingStart.x, curX),
      y: Math.min(draggingStart.y, curY),
      w: Math.abs(curX - draggingStart.x),
      h: Math.abs(curY - draggingStart.y),
    });
  }

  function handleCanvasMouseUp() {
    setDraggingStart(null);
  }

  const sigStatus = signature?.status || user?.signatureStatus || 'Not Uploaded';

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <FileSignature className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
          <div>
            <h3 className="font-display text-base font-bold text-slate-900">
              Handwritten / Digital Signature (PNG, JPG, PDF)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Required before generating approved loan confirmation PDFs. FinTrust embeds your actual uploaded signature
              image and records explicit consent plus SHA-256 integrity hashes—never a blank or generated signature.
            </p>
          </div>
        </div>
        <span
          className={`text-xs font-mono font-bold whitespace-nowrap ${
            sigStatus === 'Verified'
              ? 'text-emerald-700'
              : sigStatus === 'Uploaded'
                ? 'text-blue-700'
                : 'text-amber-700'
          }`}
        >
          Status: {sigStatus}
        </span>
      </div>

      {/* PDF Cropper UI */}
      {pendingPdf && (
        <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/40 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Crop className="w-4 h-4 text-blue-600" />
                <span>Extract Signature Area from PDF: {pendingPdf.fileName}</span>
              </h4>
              <p className="text-[11px] text-slate-600 mt-0.5">
                Drag a rectangle over your signature on Page 1, or adjust the pre-selected box and confirm extraction.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={uploading}
                onClick={() => handleConfirmPdfExtract(false)}
                className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
              >
                {uploading ? 'Saving...' : 'Save Selected Crop'}
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() => handleConfirmPdfExtract(true)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
              >
                Use Full Page
              </button>
              <button
                type="button"
                onClick={() => setPendingPdf(null)}
                className="px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-800"
              >
                Cancel
              </button>
            </div>
          </div>

          <div className="relative inline-block max-w-full overflow-auto border border-slate-300 rounded-lg bg-white">
            <canvas
              ref={pdfCanvasRef}
              onMouseDown={handleCanvasMouseDown}
              onMouseMove={handleCanvasMouseMove}
              onMouseUp={handleCanvasMouseUp}
              className="block max-w-full cursor-crosshair select-none"
            />
            {cropRect && pdfPageDimensions && cropRect.w > 4 && cropRect.h > 4 && (
              <div
                style={{
                  left: `${(cropRect.x / pdfPageDimensions.width) * 100}%`,
                  top: `${(cropRect.y / pdfPageDimensions.height) * 100}%`,
                  width: `${(cropRect.w / pdfPageDimensions.width) * 100}%`,
                  height: `${(cropRect.h / pdfPageDimensions.height) * 100}%`,
                }}
                className="absolute border-2 border-blue-600 bg-blue-500/15 pointer-events-none"
              />
            )}
          </div>
        </div>
      )}

      {/* Upload / Preview Row */}
      <div className="grid sm:grid-cols-12 gap-4 items-center">
        <div className="sm:col-span-5 p-3 rounded-xl border border-slate-200 bg-slate-50 min-h-[104px] flex flex-col items-center justify-center">
          {loading ? (
            <span className="text-xs text-slate-400">Loading signature...</span>
          ) : previewImgUrl ? (
            <img
              src={previewImgUrl}
              alt="Uploaded borrower signature"
              className="max-h-20 max-w-full object-contain bg-white p-1.5 rounded border border-slate-200"
            />
          ) : (
            <span className="text-xs text-slate-500 text-center">No signature image uploaded yet</span>
          )}
        </div>

        <div className="sm:col-span-7 space-y-3 text-xs">
          {signature ? (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1 font-mono text-[11px]">
              <div>
                <span className="text-slate-500">Signature ID:</span>{' '}
                <span className="font-semibold text-slate-900">{signature.id}</span> · {signature.fileName}
              </div>
              <div>
                <span className="text-slate-500">Uploaded:</span>{' '}
                {new Date(signature.uploadedAt).toLocaleString()}
              </div>
              <div className="truncate">
                <span className="text-slate-500">Image SHA-256:</span> {signature.sha256Hex}
              </div>
              {(signature.integritySealHex || signature.signatureDigestHex) && (
                <div className="truncate text-emerald-700">
                  <span className="text-slate-500">Consent Integrity Seal:</span>{' '}
                  {signature.integritySealHex || signature.signatureDigestHex}
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-600 leading-relaxed">
              Upload a clean scan or PNG/JPG/PDF of your handwritten signature. Uploading an image sets status to{' '}
              <strong>Uploaded</strong>; explicit consent verification sets status to <strong>Verified</strong>.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0A1628] hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">
              {signature ? <RefreshCw className="w-3.5 h-3.5" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{uploading ? 'Processing...' : signature ? 'Replace Signature' : 'Upload Signature'}</span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf"
                onChange={handleFileSelect}
                disabled={uploading}
                className="hidden"
              />
            </label>
          </div>
        </div>
      </div>

      {/* Explicit Signer Consent & SHA-256 Image Integrity */}
      {signature && signature.status !== 'Verified' && (
        <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/50 space-y-3">
          <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              className="mt-0.5 w-4 h-4 text-blue-600 rounded border-slate-300"
            />
            <span>
              <strong>Explicit Signer Consent:</strong> Uploading an image alone does not verify signer intent. I confirm
              that this uploaded signature image belongs to me ({user?.did}) and I explicitly consent to embedding it and
              its SHA-256 integrity hash into approved FinTrust loan confirmation PDFs.
            </span>
          </label>
          <button
            type="button"
            disabled={verifying || !consentChecked}
            onClick={handleVerifySignature}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{verifying ? 'Recording Consent & Integrity Seal...' : 'Confirm Signer Consent & Integrity Seal'}</span>
          </button>
        </div>
      )}

      {signature && signature.status === 'Verified' && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>
            Signature consent confirmed and SHA-256 image integrity verified on{' '}
            {new Date(signature.verifiedAt).toLocaleString()}.
          </span>
        </div>
      )}

      {/* Verify Signature on Uploaded Document */}
      {!compact && (
        <div className="pt-4 border-t border-slate-200 space-y-3">
          <div>
            <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <ScanSearch className="w-4 h-4 text-blue-600" />
              <span>Verify Signature on an Uploaded Document</span>
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Extracts the signature present inside your uploaded document and compares it strictly against your registered account signature.
            </p>
          </div>

          {userDocs.length === 0 ? (
            <p className="text-xs text-slate-500">Upload a KYC or loan document first to compare its signature.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={selectedDocId}
                onChange={(e) => setSelectedDocId(e.target.value)}
                className="flex-1 min-w-[220px] px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs"
              >
                {userDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.doc_type} — {d.file_name}
                    {d.signature_verification_status ? ` (${d.signature_verification_status})` : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={verifyingDocSig || !selectedDocId}
                onClick={() => void handleVerifySelectedDocSignature()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
              >
                <ScanSearch className="w-3.5 h-3.5" />
                <span>{verifyingDocSig ? 'Comparing...' : 'Verify Signature'}</span>
              </button>
            </div>
          )}

          {docSigResult && (
            <div
              className={`p-4 rounded-xl border space-y-3 text-xs ${
                docSigResult.status === 'Verified'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : docSigResult.status === 'Not Verified'
                    ? 'bg-red-50 border-red-200 text-red-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold">
                  {docSigResult.status === 'Verified' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  ) : docSigResult.status === 'Not Verified' ? (
                    <XCircle className="w-4 h-4 text-red-700 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  )}
                  <span>
                    {docSigResult.status === 'Verified'
                      ? 'Verified: Signatures match.'
                      : docSigResult.status === 'Not Verified'
                        ? 'Not Verified: Signatures do not match.'
                        : 'Unable to Verify: Signature is unclear or cannot be detected.'}
                  </span>
                </div>
                {typeof docSigResult.matchScore === 'number' && (
                  <span className="font-mono font-bold">
                    Match Score: {Math.round(docSigResult.matchScore)}%
                  </span>
                )}
              </div>
              <p className="text-[11px] leading-relaxed">{docSigResult.message}</p>

              {(previewImgUrl || extractedCropUrl) && (
                <div className="grid sm:grid-cols-2 gap-3 pt-2 border-t border-black/10">
                  <div className="bg-white border border-slate-200 rounded-lg p-2.5 text-center space-y-1">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      Registered Account Signature
                    </div>
                    {previewImgUrl ? (
                      <img src={previewImgUrl} alt="Registered signature" className="max-h-16 mx-auto object-contain" />
                    ) : (
                      <div className="text-[11px] text-slate-400 py-4">Not available</div>
                    )}
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-2.5 text-center space-y-1">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      Extracted Document Signature ({docSigResult.fileName})
                    </div>
                    {extractedCropUrl ? (
                      <img src={extractedCropUrl} alt="Extracted document signature" className="max-h-16 mx-auto object-contain" />
                    ) : (
                      <div className="text-[11px] text-slate-400 py-4">No detectable signature crop</div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Signature Audit History */}
      {!compact && auditEvents.length > 0 && (
        <div className="pt-3 border-t border-slate-200 space-y-2">
          <h4 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-slate-500" />
            <span>Signature Audit History</span>
          </h4>
          <div className="space-y-1.5 max-h-40 overflow-y-auto">
            {auditEvents.map((ev) => (
              <div key={ev.id} className="text-[11px] flex items-start justify-between gap-3 py-1 border-b border-slate-100 last:border-b-0">
                <div>
                  <span className="font-mono font-semibold text-blue-700">{ev.action}</span>{' '}
                  <span className="text-slate-600">{ev.details}</span>
                </div>
                <span className="font-mono text-slate-400 whitespace-nowrap shrink-0">
                  {new Date(ev.timestamp).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
