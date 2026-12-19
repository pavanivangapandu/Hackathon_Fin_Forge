import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  CreditCard,
  Download,
  ExternalLink,
  FileCheck2,
  Fingerprint,
  KeyRound,
  Mail,
  MessageSquare,
  Pencil,
  Receipt,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { BorrowerLayout } from '../../components/borrower/BorrowerLayout';
import { SignatureSection } from '../../components/SignatureSection';
import { formatINR, LoanStatusLabel, RiskCategoryLabel } from '../../components/StatusText';
import {
  checkWebAuthnSupport,
  mapWebAuthnError,
  prepareAuthenticationRequestOptions,
  prepareRegistrationCreationOptions,
  serializeAuthenticationCredential,
  serializeRegistrationCredential,
} from '../../lib/webauthn';
import {
  BiometricAuditEvent,
  ChannelDispatchResult,
  DetailedUserProfile,
  IdentityVerificationRecord,
  LoanRecord,
  NotificationProviderStatus,
  NotificationRecord,
  PaymentReceiptRecord,
  RepaymentRecord,
  RepaymentScheduleRecord,
  StoredDocumentRecord,
  WebAuthnCredentialRecord,
} from '../../types';
import { WelcomeOnboardingPage } from '../WelcomeOnboardingPage';
import { ProfileWizardPage } from '../ProfileWizardPage';
import { IdentityVerificationPage } from '../IdentityVerificationPage';
import { BorrowerDashboardPage, LoanApplicationPage, LoanRepaymentPage } from '../BorrowerPages';
import { CreditScorePanel } from '../../components/borrower/CreditScorePanel';
import { AiRiskAssessmentPage } from '../AiRiskPage';
import { BlockchainExplorerPage } from '../TrustInfraPages';
import { ProfileSettingsPage } from '../AdminAndProfilePages';

function BorrowerApplicationsView() {
  const { token, apiFetch, navigate, notify } = useAuth();
  const [loans, setLoans] = useState<LoanRecord[]>([]);
  const [schedules, setSchedules] = useState<RepaymentScheduleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingLoan, setEditingLoan] = useState<LoanRecord | null>(null);
  const [editPurpose, setEditPurpose] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [editTenure, setEditTenure] = useState('12');
  const [editDebt, setEditDebt] = useState('0');
  const [savingEdit, setSavingEdit] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [loanRes, schRes] = await Promise.all([
        apiFetch<{ loans: LoanRecord[] }>('/api/loans'),
        apiFetch<{ schedules: RepaymentScheduleRecord[] }>('/api/repayment-schedules'),
      ]);
      setLoans(loanRes.loans || []);
      setSchedules(schRes.schedules || []);
    } catch (err: any) {
      notify('error', err.message || 'Failed to load loan applications.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  async function downloadAgreement(cid: string, loanId: string) {
    try {
      const res = await fetch(`/api/ipfs/retrieve/${encodeURIComponent(cid)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Unable to retrieve agreement PDF from IPFS.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${loanId}-agreement.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      notify('error', err.message || 'Failed to download PDF.');
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingLoan) return;
    setSavingEdit(true);
    try {
      await apiFetch(`/api/loans/${encodeURIComponent(editingLoan.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          purpose: editPurpose.trim(),
          requestedAmount: Number(editAmount),
          loanTenureMonths: Number(editTenure),
          existingMonthlyDebt: Number(editDebt),
        }),
      });
      setEditingLoan(null);
      notify('success', `Loan ${editingLoan.id} updated and re-scored.`);
      await load();
    } catch (err: any) {
      notify('error', err.message || 'Failed to update loan.');
    } finally {
      setSavingEdit(false);
    }
  }

  if (loading) {
    return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  const totalRequested = loans.reduce((s, l) => s + l.requestedAmount, 0);
  const totalOutstanding = loans
    .filter((l) => l.status === 'Disbursed' || l.status === 'Approved')
    .reduce((s, l) => s + l.outstandingBalance, 0);

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">My Loan Applications &amp; Decisions</h2>
          <p className="text-xs text-slate-500 mt-1">
            Track submission status, AI credit risk scores, lender approval/rejection reasons, and approved facility balances.
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('loan-apply')}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
          >
            Apply for Loan
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Applications Submitted</p>
          <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">{loans.length}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Total Requested</p>
          <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">{formatINR(totalRequested)}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Approved / Active</p>
          <p className="font-mono text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
            {loans.filter((l) => ['Approved', 'Disbursed', 'Repaid'].includes(l.status)).length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Outstanding Balance</p>
          <p className="font-mono text-2xl font-bold text-blue-700 mt-1 tabular-nums">{formatINR(totalOutstanding)}</p>
        </div>
      </div>

      {loans.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
          <h3 className="font-display text-base font-bold text-slate-900">No Loan Applications Yet</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Once your profile and Digital KYC are complete, submit a loan application to receive an AI credit risk score and lender decision.
          </p>
          <button
            type="button"
            onClick={() => navigate('loan-apply')}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
          >
            Start Loan Application
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {loans.map((loan) => {
            const nextSch = schedules.find((s) => s.loan_id === loan.id && s.status !== 'Paid');
            return (
              <div key={loan.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-[#0A1628]">{loan.id}</span>
                      <LoanStatusLabel status={loan.status} />
                      <RiskCategoryLabel risk={loan.riskCategory} />
                    </div>
                    <h3 className="font-display text-base font-bold text-slate-900 mt-1.5">{loan.purpose}</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Submitted {new Date(loan.createdAt).toLocaleDateString()} · Tenure {loan.loanTenureMonths} months
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {loan.status === 'Pending' && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLoan(loan);
                          setEditPurpose(loan.purpose);
                          setEditAmount(String(loan.requestedAmount));
                          setEditTenure(String(loan.loanTenureMonths));
                          setEditDebt(String(loan.existingMonthlyDebt));
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit Pending</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => navigate('ai-risk', loan.id)}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-blue-700"
                    >
                      View AI Credit Risk
                    </button>
                    {loan.ipfsCid && (
                      <button
                        type="button"
                        onClick={() => void downloadAgreement(loan.ipfsCid!, loan.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Agreement PDF</span>
                      </button>
                    )}
                    {loan.status === 'Disbursed' && loan.outstandingBalance > 0 && (
                      <button
                        type="button"
                        onClick={() => navigate('repay', loan.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        <span>Pay Now</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                  <div>
                    <span className="text-slate-500">Requested / Approved</span>
                    <div className="font-mono font-bold text-slate-900 mt-0.5 tabular-nums">
                      {formatINR(loan.requestedAmount)}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500">Total Repaid</span>
                    <div className="font-mono font-bold text-emerald-700 mt-0.5 tabular-nums">
                      {formatINR(loan.totalRepaid)}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500">Outstanding Balance</span>
                    <div className="font-mono font-bold text-blue-700 mt-0.5 tabular-nums">
                      {formatINR(loan.outstandingBalance)}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500">Next Due Date</span>
                    <div className="font-mono font-semibold text-slate-900 mt-0.5">
                      {nextSch ? `${nextSch.due_date} (${formatINR(nextSch.amount)})` : loan.status === 'Disbursed' ? 'Flexible / Pending Schedule' : '—'}
                    </div>
                  </div>
                </div>

                {loan.decisionReason && (
                  <div
                    className={`p-3 rounded-lg border text-xs ${
                      loan.status === 'Rejected'
                        ? 'bg-red-50 border-red-200 text-red-900'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    }`}
                  >
                    <strong>Lender Decision Rationale:</strong> {loan.decisionReason}
                    {loan.updatedAt && (
                      <span className="font-mono text-[11px] opacity-80 ml-2">
                        ({new Date(loan.updatedAt).toLocaleString()})
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {editingLoan && (
        <form onSubmit={handleSaveEdit} className="bg-white border border-blue-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-bold text-slate-900">
              Update Pending Application ({editingLoan.id})
            </h3>
            <button
              type="button"
              onClick={() => setEditingLoan(null)}
              className="text-xs text-slate-500 hover:text-slate-800"
            >
              Cancel
            </button>
          </div>
          <div className="grid sm:grid-cols-4 gap-3 text-xs">
            <div className="sm:col-span-2">
              <label className="block text-slate-600 mb-1">Purpose</label>
              <input
                type="text"
                required
                value={editPurpose}
                onChange={(e) => setEditPurpose(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Amount (₹)</label>
              <input
                type="number"
                min={1000}
                max={5000000}
                required
                value={editAmount}
                onChange={(e) => setEditAmount(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Tenure</label>
              <select
                value={editTenure}
                onChange={(e) => setEditTenure(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
              >
                <option value="6">6 Months</option>
                <option value="12">12 Months</option>
                <option value="18">18 Months</option>
                <option value="24">24 Months</option>
                <option value="36">36 Months</option>
                <option value="48">48 Months</option>
              </select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-600">Existing Monthly Debt (₹):</span>
              <input
                type="number"
                min={0}
                required
                value={editDebt}
                onChange={(e) => setEditDebt(e.target.value)}
                className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={savingEdit}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold"
            >
              {savingEdit ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function BorrowerDocumentsView() {
  const { token, apiFetch, notify, navigate, refreshUser } = useAuth();
  const [documents, setDocuments] = useState<StoredDocumentRecord[]>([]);
  const [loans, setLoans] = useState<LoanRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploadingDocId, setUploadingDocId] = useState<string | null>(null);
  const [verifyingDocSigId, setVerifyingDocSigId] = useState<string | null>(null);
  const [previewBlob, setPreviewBlob] = useState<{ url: string; mime: string; name: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [profRes, loanRes] = await Promise.all([
        apiFetch<{ documents: StoredDocumentRecord[] }>('/api/profile'),
        apiFetch<{ loans: LoanRecord[] }>('/api/loans'),
      ]);
      setDocuments(profRes.documents || []);
      setLoans(loanRes.loans || []);
    } catch (err: any) {
      notify('error', err.message || 'Failed to load documents.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return () => {
      if (previewBlob?.url) URL.revokeObjectURL(previewBlob.url);
    };
  }, [previewBlob]);

  async function openPreview(url: string, name: string) {
    try {
      const res = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Unable to load document preview.');
      const blob = await res.blob();
      setPreviewBlob({ url: URL.createObjectURL(blob), mime: blob.type, name });
    } catch (err: any) {
      notify('error', err.message || 'Failed to open document.');
    }
  }

  async function handleReplaceDoc(doc: StoredDocumentRecord, e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingDocId(doc.id);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read file.'));
        reader.readAsDataURL(file);
      });
      const response = await fetch('/api/documents/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          category: doc.category || 'loan',
          docKey: doc.doc_key,
          docType: doc.doc_type,
          requiredCategory: doc.required_category || doc.doc_type,
          fileName: file.name,
          mimeType: file.type.toLowerCase(),
          base64Data,
        }),
      });
      const res = await response.json().catch(() => ({}));
      if (response.status === 422 || res.accepted === false) {
        notify('error', res.error || res.document?.rejection_reason || 'Document rejected by AI OCR check.');
      } else if (!response.ok) {
        throw new Error(res.error || 'Upload failed.');
      } else {
        notify('success', `Uploaded ${file.name} (${res.document?.status || 'Uploaded'}).`);
      }
      await refreshUser();
      await load();
    } catch (err: any) {
      notify('error', err.message || 'Document upload failed.');
    } finally {
      setUploadingDocId(null);
      e.target.value = '';
    }
  }

  async function handleVerifyDocSignature(docId: string) {
    setVerifyingDocSigId(docId);
    try {
      const res = await apiFetch<{
        document: StoredDocumentRecord;
        signatureVerification: { status: string; message: string };
      }>(`/api/documents/${encodeURIComponent(docId)}/verify-signature`, { method: 'POST' });
      const sv = res.signatureVerification;
      notify(sv.status === 'Verified' ? 'success' : sv.status === 'Not Verified' ? 'error' : 'info', sv.message);
      await load();
    } catch (err: any) {
      notify('error', err.message || 'Signature verification failed.');
    } finally {
      setVerifyingDocSigId(null);
    }
  }

  if (loading) {
    return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  const agreements = loans.filter((l) => Boolean(l.ipfsCid));

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">My Loan &amp; Identity Documents</h2>
          <p className="text-xs text-slate-500 mt-1">
            Review AI OCR classification, verification outcomes, rejection notes, and signed IPFS loan agreements.
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('loan-apply')}
          className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shrink-0"
        >
          Manage Loan Checklist
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
            <FileCheck2 className="w-4 h-4 text-blue-600" />
            <span>Uploaded KYC &amp; Income Documents ({documents.length})</span>
          </h3>
        </div>
        {documents.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No documents uploaded yet. Upload your KYC document or Loan Application checklist documents.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-3 px-4 font-semibold">Required Category</th>
                  <th className="py-3 px-4 font-semibold">File Name</th>
                  <th className="py-3 px-4 font-semibold">AI Detected</th>
                  <th className="py-3 px-4 font-semibold">Confidence / OCR</th>
                  <th className="py-3 px-4 font-semibold">Verification Status</th>
                  <th className="py-3 px-4 font-semibold">Signature Match</th>
                  <th className="py-3 px-4 font-semibold">Explanation / Review Reason</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {documents.map((d) => (
                  <tr key={d.id} className={d.status === 'Rejected' ? 'bg-red-50/40' : ''}>
                    <td className="py-3 px-4 font-semibold text-slate-900">{d.required_category || d.doc_type}</td>
                    <td className="py-3 px-4 font-mono text-slate-700">{d.file_name}</td>
                    <td className="py-3 px-4 text-slate-700">{d.detected_category || '—'}</td>
                    <td className="py-3 px-4 font-mono text-slate-600 tabular-nums">
                      {typeof d.ai_confidence === 'number' ? `${Math.round(d.ai_confidence * 100)}%` : '—'} ·{' '}
                      {d.ocr_status || 'N/A'}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
                          d.status === 'Verified'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : d.status === 'Rejected'
                              ? 'bg-red-50 text-red-700 border-red-200'
                              : 'bg-blue-50 text-blue-700 border-blue-200'
                        }`}
                      >
                        {d.classification_result || d.status}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      {d.signature_verification_status ? (
                        <div className="space-y-0.5">
                          <span
                            className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${
                              d.signature_verification_status === 'Verified'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : d.signature_verification_status === 'Not Verified'
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {d.signature_verification_status}
                          </span>
                          {typeof d.signature_match_score === 'number' && (
                            <div className="font-mono text-[10px] text-slate-500">
                              {Math.round(d.signature_match_score)}% match
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">Not checked</span>
                      )}
                    </td>
                    <td className="py-3 px-4 max-w-[240px]">
                      {d.rejection_reason ? (
                        <span className="text-red-700">{d.rejection_reason}</span>
                      ) : (
                        <span className="text-slate-600">{d.analysis_summary || '—'}</span>
                      )}
                      {d.signature_verification_message && (
                        <div className="text-[10px] text-slate-500 mt-1">{d.signature_verification_message}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        disabled={verifyingDocSigId === d.id}
                        onClick={() => void handleVerifyDocSignature(d.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 font-semibold text-slate-700"
                      >
                        <ScanSearch className="w-3 h-3" />
                        <span>{verifyingDocSigId === d.id ? 'Checking...' : 'Verify Sig'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void openPreview(`/api/documents/file/${d.id}`, d.file_name)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 font-semibold text-blue-700"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>View</span>
                      </button>
                      <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0A1628] hover:bg-blue-700 text-white font-semibold cursor-pointer">
                        <Upload className="w-3 h-3" />
                        <span>{uploadingDocId === d.id ? 'Uploading...' : d.status === 'Rejected' ? 'Re-upload' : 'Replace'}</span>
                        <input
                          type="file"
                          accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                          disabled={uploadingDocId === d.id}
                          onChange={(e) => void handleReplaceDoc(d, e)}
                          className="hidden"
                        />
                      </label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {agreements.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="font-display text-sm font-bold text-slate-900">
            Signed IPFS Loan Agreements ({agreements.length})
          </h3>
          <div className="divide-y divide-slate-100 text-xs">
            {agreements.map((l) => (
              <div key={l.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="font-mono font-bold text-[#0A1628]">{l.id}</span> · {l.purpose} ·{' '}
                  <span className="font-mono text-slate-500">CID: {l.ipfsCid}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void openPreview(`/api/ipfs/retrieve/${encodeURIComponent(l.ipfsCid!)}`, `${l.id}-agreement.pdf`)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 font-semibold text-blue-700"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>View Signed PDF</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {previewBlob && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4"
          onClick={() => setPreviewBlob(null)}
        >
          <div
            className="bg-white rounded-xl max-w-4xl w-full h-[85vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3 bg-[#0A1628] text-white flex items-center justify-between">
              <span className="text-sm font-semibold truncate">{previewBlob.name}</span>
              <button type="button" onClick={() => setPreviewBlob(null)} className="p-1 rounded hover:bg-slate-800">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 bg-slate-100 p-2 overflow-auto flex items-center justify-center">
              {previewBlob.mime.startsWith('image/') ? (
                <img src={previewBlob.url} alt={previewBlob.name} className="max-h-full max-w-full object-contain" />
              ) : (
                <iframe src={previewBlob.url} title={previewBlob.name} className="w-full h-full rounded bg-white" />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function BorrowerSignatureView() {
  const { user, refreshUser } = useAuth();
  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">My Digital Signature</h2>
          <p className="text-xs text-slate-500 mt-1">
            Upload your PNG/JPG handwritten signature and confirm consent so it can be embedded into your loan PDF agreements.
          </p>
        </div>
        <span
          className={`px-3 py-1 rounded-md border text-xs font-semibold ${
            user?.signatureStatus === 'Verified'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : 'bg-blue-50 text-blue-700 border-blue-200'
          }`}
        >
          Status: {user?.signatureStatus || 'Not Uploaded'}
        </span>
      </div>
      <SignatureSection onStatusChanged={() => void refreshUser()} />
    </div>
  );
}

function BorrowerBiometricsView() {
  const { user, apiFetch, refreshUser, notify } = useAuth();
  const [identity, setIdentity] = useState<IdentityVerificationRecord | null>(null);
  const [passkeys, setPasskeys] = useState<WebAuthnCredentialRecord[]>([]);
  const [auditEvents, setAuditEvents] = useState<BiometricAuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [webAuthnSupported, setWebAuthnSupported] = useState<boolean | null>(null);
  const [platformCapable, setPlatformCapable] = useState<boolean | null>(null);
  const [capabilityHint, setCapabilityHint] = useState('Checking device authenticator capability...');
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricConsent, setBiometricConsent] = useState(false);
  const [deviceLabel, setDeviceLabel] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [backupPin, setBackupPin] = useState('');
  const [verifyPinInput, setVerifyPinInput] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{
        identity: IdentityVerificationRecord | null;
        passkeys: WebAuthnCredentialRecord[];
        biometricAuditEvents: BiometricAuditEvent[];
      }>('/api/kyc');
      setIdentity(res.identity);
      setPasskeys(res.passkeys || []);
      setAuditEvents(res.biometricAuditEvents || []);
    } catch (err: any) {
      notify('error', err.message || 'Failed to load biometric security details.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, notify]);

  useEffect(() => {
    void load();
    (async () => {
      const support = await checkWebAuthnSupport();
      setWebAuthnSupported(support.supported);
      setPlatformCapable(support.platformAvailable);
      setCapabilityHint(support.reason);
    })();
  }, [load]);

  async function handleEnrollPasskey() {
    if (!biometricConsent) {
      notify('error', 'Confirm biometric passkey consent first.');
      return;
    }
    const support = await checkWebAuthnSupport();
    if (!support.supported) {
      setNotice({ type: 'error', text: support.reason });
      notify('error', support.reason);
      return;
    }
    setBiometricBusy(true);
    setNotice(null);
    try {
      const optRes = await apiFetch<{ options: any; challengeId: string }>('/api/webauthn/register/options', {
        method: 'POST',
      });
      const credential = (await navigator.credentials.create({
        publicKey: prepareRegistrationCreationOptions(optRes.options),
      })) as PublicKeyCredential | null;
      if (!credential) throw new Error('Passkey registration was cancelled.');
      const res = await apiFetch<{ verified: boolean; verificationMode?: string }>('/api/webauthn/register/verify', {
        method: 'POST',
        body: JSON.stringify({
          challengeId: optRes.challengeId,
          consentAccepted: true,
          deviceLabel: deviceLabel.trim() || undefined,
          response: serializeRegistrationCredential(credential),
        }),
      });
      if (!res?.verified) throw new Error('Backend verification failed.');
      setDeviceLabel('');
      await refreshUser();
      await load();
      const msg = `FIDO2 Passkey registered and verified (${res.verificationMode || 'WebAuthn'}).`;
      setNotice({ type: 'success', text: msg });
      notify('success', msg);
    } catch (err: any) {
      const mapped = mapWebAuthnError(err);
      setNotice({ type: 'error', text: mapped.message });
      notify('error', mapped.message);
    } finally {
      setBiometricBusy(false);
    }
  }

  async function handleVerifyPasskey() {
    const support = await checkWebAuthnSupport();
    if (!support.supported) {
      setNotice({ type: 'error', text: support.reason });
      notify('error', support.reason);
      return;
    }
    setBiometricBusy(true);
    setNotice(null);
    try {
      const optRes = await apiFetch<{ options: any; challengeId: string }>('/api/webauthn/auth/options', {
        method: 'POST',
      });
      const assertion = (await navigator.credentials.get({
        publicKey: prepareAuthenticationRequestOptions(optRes.options),
      })) as PublicKeyCredential | null;
      if (!assertion) throw new Error('Verification prompt cancelled.');
      const res = await apiFetch<{ verified: boolean; verifiedAt: string }>('/api/webauthn/auth/verify', {
        method: 'POST',
        body: JSON.stringify({
          challengeId: optRes.challengeId,
          response: serializeAuthenticationCredential(assertion),
        }),
      });
      if (!res?.verified) throw new Error('Signature verification failed.');
      await load();
      const msg = `Passkey verified at ${new Date(res.verifiedAt).toLocaleTimeString()}.`;
      setNotice({ type: 'success', text: msg });
      notify('success', msg);
    } catch (err: any) {
      const mapped = mapWebAuthnError(err);
      setNotice({ type: 'error', text: mapped.message });
      notify('error', mapped.message);
    } finally {
      setBiometricBusy(false);
    }
  }

  async function handleRevoke(credentialId: string) {
    setBiometricBusy(true);
    try {
      await apiFetch(`/api/webauthn/credentials/${encodeURIComponent(credentialId)}`, { method: 'DELETE' });
      await refreshUser();
      await load();
      notify('info', 'Passkey revoked.');
    } catch (err: any) {
      notify('error', err.message || 'Revoke failed.');
    } finally {
      setBiometricBusy(false);
    }
  }

  async function handleSavePin(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(backupPin.trim())) {
      notify('error', 'Enter a 6-digit numeric PIN.');
      return;
    }
    setBiometricBusy(true);
    try {
      await apiFetch('/api/kyc/biometric', {
        method: 'POST',
        body: JSON.stringify({ method: 'alternative-pin', passcode: backupPin.trim() }),
      });
      setBackupPin('');
      await refreshUser();
      await load();
      notify('success', '6-digit backup MFA PIN configured.');
    } catch (err: any) {
      notify('error', err.message || 'Failed to configure PIN.');
    } finally {
      setBiometricBusy(false);
    }
  }

  async function handleVerifyPin(e: React.FormEvent) {
    e.preventDefault();
    setBiometricBusy(true);
    try {
      await apiFetch('/api/kyc/biometric/verify-pin', {
        method: 'POST',
        body: JSON.stringify({ passcode: verifyPinInput.trim() }),
      });
      setVerifyPinInput('');
      await load();
      notify('success', 'Backup 6-digit MFA PIN verified.');
    } catch (err: any) {
      notify('error', err.message || 'Invalid backup PIN.');
    } finally {
      setBiometricBusy(false);
    }
  }

  if (loading) {
    return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  const activePasskeys = passkeys.filter((p) => !p.revoked);

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Fingerprint className="w-6 h-6 text-blue-600 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">Biometric &amp; Passkey Authentication</h2>
              <p className="text-xs text-slate-500 mt-1">
                Enroll a FIDO2 / WebAuthn device passkey or configure a salted 6-digit backup MFA PIN. Only cryptographic public keys are stored.
              </p>
            </div>
          </div>
          <span className="px-3 py-1 rounded-md border border-slate-200 bg-slate-50 font-mono text-xs font-semibold text-slate-800">
            Status: {user?.biometricStatus}
          </span>
        </div>

        <div className="grid sm:grid-cols-2 gap-4 text-xs">
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-slate-500">Device Capability</span>
            <p className={`font-semibold mt-1 ${platformCapable ? 'text-emerald-700' : 'text-slate-800'}`}>
              {capabilityHint}
            </p>
          </div>
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-slate-500">Active Enrolled Authenticators</span>
            <p className="font-mono font-semibold text-slate-900 mt-1">
              {activePasskeys.length > 0
                ? `${activePasskeys.length} active FIDO2 passkey(s)`
                : identity?.biometricDeviceStatus || 'None enrolled yet'}
            </p>
          </div>
        </div>

        <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3 text-xs">
          <div className="grid sm:grid-cols-2 gap-3 items-center">
            <input
              type="text"
              value={deviceLabel}
              onChange={(e) => setDeviceLabel(e.target.value)}
              placeholder="Device Label (e.g. Touch ID Laptop)"
              className="px-3 py-2 rounded-lg border border-slate-300 bg-white"
            />
            <label className="flex items-start gap-2 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={biometricConsent}
                onChange={(e) => setBiometricConsent(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-blue-600"
              />
              <span>I consent to register a FIDO2 public-key passkey for biometric login &amp; KYC.</span>
            </label>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={biometricBusy}
              onClick={() => void handleEnrollPasskey()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold"
            >
              <Fingerprint className="w-4 h-4" />
              <span>{biometricBusy ? 'Awaiting Authenticator...' : 'Register Device Passkey'}</span>
            </button>
            {activePasskeys.length > 0 && (
              <button
                type="button"
                disabled={biometricBusy}
                onClick={() => void handleVerifyPasskey()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0A1628] hover:bg-slate-800 text-white font-semibold"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Verify with Passkey</span>
              </button>
            )}
          </div>
        </div>

        {notice && (
          <div
            className={`p-3.5 rounded-lg border text-xs ${
              notice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            {notice.text}
          </div>
        )}

        <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-3 text-xs">
          <div className="font-semibold text-slate-900 flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-blue-600" />
            <span>6-Digit Backup MFA Passcode (Fallback for Embedded Iframes)</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <form onSubmit={handleSavePin} className="flex items-center gap-2">
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={backupPin}
                onChange={(e) => setBackupPin(e.target.value.replace(/\D/g, ''))}
                placeholder="New 6-digit PIN"
                className="px-3 py-2 rounded-lg border border-slate-300 font-mono w-36"
              />
              <button
                type="submit"
                disabled={biometricBusy}
                className="px-3.5 py-2 rounded-lg bg-blue-600 text-white font-semibold"
              >
                Save Backup PIN
              </button>
            </form>

            {identity?.alternativePinVerified && (
              <form onSubmit={handleVerifyPin} className="flex items-center gap-2">
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={verifyPinInput}
                  onChange={(e) => setVerifyPinInput(e.target.value.replace(/\D/g, ''))}
                  placeholder="Test PIN"
                  className="px-3 py-2 rounded-lg border border-slate-300 font-mono w-28"
                />
                <button
                  type="submit"
                  disabled={biometricBusy}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 font-semibold"
                >
                  Verify PIN
                </button>
              </form>
            )}
          </div>
        </div>

        {passkeys.length > 0 && (
          <div className="overflow-x-auto pt-2">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="pb-2">Device Label</th>
                  <th className="pb-2">RP ID</th>
                  <th className="pb-2">Counter</th>
                  <th className="pb-2">Status</th>
                  <th className="pb-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {passkeys.map((pk) => (
                  <tr key={pk.id}>
                    <td className="py-2.5 font-semibold text-slate-900">{pk.deviceLabel}</td>
                    <td className="py-2.5 font-mono text-slate-600">{pk.rpId}</td>
                    <td className="py-2.5 font-mono">{pk.counter}</td>
                    <td className={`py-2.5 font-semibold ${pk.revoked ? 'text-red-600' : 'text-emerald-700'}`}>
                      {pk.revoked ? 'Revoked' : 'Active'}
                    </td>
                    <td className="py-2.5 text-right">
                      {!pk.revoked && (
                        <button
                          type="button"
                          onClick={() => void handleRevoke(pk.id)}
                          className="inline-flex items-center gap-1 text-red-600 hover:underline font-semibold"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Revoke</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {auditEvents.length > 0 && (
          <div className="pt-3 border-t border-slate-200 space-y-1.5 text-xs">
            <h3 className="font-semibold text-slate-900">Recent Biometric Audit Events</h3>
            <div className="space-y-1 max-h-40 overflow-y-auto">
              {auditEvents.map((ev) => (
                <div key={ev.id} className="flex justify-between gap-3 py-1 border-b border-slate-100 last:border-b-0 text-[11px]">
                  <span>
                    <strong className="font-mono text-blue-700">{ev.event_type}</strong>: {ev.details}
                  </span>
                  <span className="font-mono text-slate-400 shrink-0">{new Date(ev.timestamp).toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function BorrowerPaymentHistoryView() {
  const { apiFetch, navigate, notify } = useAuth();
  const [repayments, setRepayments] = useState<RepaymentRecord[]>([]);
  const [loans, setLoans] = useState<LoanRecord[]>([]);
  const [schedules, setSchedules] = useState<RepaymentScheduleRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      apiFetch<{ repayments: RepaymentRecord[] }>('/api/repayments'),
      apiFetch<{ loans: LoanRecord[] }>('/api/loans'),
      apiFetch<{ schedules: RepaymentScheduleRecord[] }>('/api/repayment-schedules'),
    ])
      .then(([rRes, lRes, sRes]) => {
        setRepayments(rRes.repayments || []);
        setLoans(lRes.loans || []);
        setSchedules(sRes.schedules || []);
      })
      .catch((err: any) => notify('error', err.message || 'Failed to load payment history.'))
      .finally(() => setLoading(false));
  }, [apiFetch, notify]);

  if (loading) {
    return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  const totalPaid = repayments.filter((r) => (r.status || 'SUCCESS') === 'SUCCESS').reduce((s, r) => s + r.amount, 0);
  const outstanding = loans.filter((l) => l.status === 'Disbursed').reduce((s, l) => s + l.outstandingBalance, 0);

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Payment History &amp; Repayment Schedules</h2>
          <p className="text-xs text-slate-500 mt-1">
            All committed smart-contract repayments, remaining loan balances, and upcoming installment due dates.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('borrower-credit-score')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
          >
            <span>Credit Score &amp; Disputes</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('repay')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
          >
            <CreditCard className="w-3.5 h-3.5" />
            <span>Pay Now</span>
          </button>
        </div>
      </div>

      <div className="grid sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Total Paid to Date</p>
          <p className="font-mono text-2xl font-bold text-emerald-700 mt-1 tabular-nums">{formatINR(totalPaid)}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Remaining Outstanding</p>
          <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">{formatINR(outstanding)}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Upcoming / Open Schedules</p>
          <p className="font-mono text-2xl font-bold text-blue-700 mt-1 tabular-nums">
            {schedules.filter((s) => s.status !== 'Paid' && s.status !== 'Cancelled').length}
          </p>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="font-display text-sm font-bold text-slate-900">Repayment Transactions ({repayments.length})</h3>
        </div>
        {repayments.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">No repayment transactions recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-3 px-4 font-semibold">Repayment ID / Receipt</th>
                  <th className="py-3 px-4 font-semibold">Loan ID</th>
                  <th className="py-3 px-4 font-semibold text-right">Amount Paid</th>
                  <th className="py-3 px-4 font-semibold text-right">Remaining Balance</th>
                  <th className="py-3 px-4 font-semibold">Method &amp; Status</th>
                  <th className="py-3 px-4 font-semibold">Contract Tx Hash</th>
                  <th className="py-3 px-4 font-semibold">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {repayments.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{r.id}</div>
                      {r.receipt_number && <div className="text-[11px] text-blue-600">{r.receipt_number}</div>}
                    </td>
                    <td className="py-3 px-4">{r.loan_id}</td>
                    <td
                      className={`py-3 px-4 text-right font-semibold tabular-nums ${
                        (r.status || 'SUCCESS') === 'SUCCESS' ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {formatINR(r.amount)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums">{formatINR(r.remaining_balance)}</td>
                    <td className="py-3 px-4 font-sans">
                      <div>{r.payment_method || 'Simulated'}</div>
                      <span className="font-mono text-[10px] text-slate-500">{r.status || 'SUCCESS'}</span>
                    </td>
                    <td className="py-3 px-4 text-[11px] text-slate-500 max-w-[160px] truncate">
                      {r.contract_tx_hash}
                    </td>
                    <td className="py-3 px-4 text-[11px] text-slate-500">
                      {new Date(r.created_at).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function BorrowerReceiptsView() {
  const { token, apiFetch, notify } = useAuth();
  const [receipts, setReceipts] = useState<PaymentReceiptRecord[]>([]);
  const [providerStatus, setProviderStatus] = useState<NotificationProviderStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [previewPdf, setPreviewPdf] = useState<{ url: string; name: string } | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<{ receipts: PaymentReceiptRecord[] }>('/api/receipts'),
      apiFetch<{ providerStatus?: NotificationProviderStatus }>('/api/profile'),
    ])
      .then(([rcptRes, profRes]) => {
        setReceipts(rcptRes.receipts || []);
        if (profRes.providerStatus) setProviderStatus(profRes.providerStatus);
      })
      .catch((err: any) => notify('error', err.message || 'Failed to load payment receipts.'))
      .finally(() => setLoading(false));
  }, [apiFetch, notify]);

  useEffect(() => {
    return () => {
      if (previewPdf?.url) URL.revokeObjectURL(previewPdf.url);
    };
  }, [previewPdf]);

  async function openPdf(id: string, filename: string, download = false) {
    try {
      const urlPath = `/api/receipts/${encodeURIComponent(id)}/pdf${download ? '?download=1' : ''}`;
      const res = await fetch(urlPath, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Unable to retrieve receipt PDF.');
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      if (download) {
        const a = document.createElement('a');
        a.href = objUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
      } else {
        setPreviewPdf({ url: objUrl, name: filename });
      }
    } catch (err: any) {
      notify('error', err.message || 'Failed to retrieve receipt.');
    }
  }

  async function sendChannel(id: string, channel: 'email') {
    setSendingKey(`${id}-${channel}`);
    try {
      const res = await apiFetch<{ deliveries: ChannelDispatchResult[] }>(`/api/receipts/${encodeURIComponent(id)}/send`, {
        method: 'POST',
        body: JSON.stringify({ channel }),
      });
      const entry = res.deliveries[0];
      notify(entry?.status === 'SENT' ? 'success' : 'info', `${entry?.channel}: ${entry?.status} — ${entry?.errorMessage || ''}`);
    } catch (err: any) {
      notify('error', err.message || 'Failed to send receipt.');
    } finally {
      setSendingKey(null);
    }
  }

  if (loading) {
    return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Official Payment Receipts</h2>
          <p className="text-xs text-slate-500 mt-1">
            Download cryptographic PDF payment bills or dispatch copies via Email.
          </p>
        </div>
        {providerStatus && (
          <div className="flex flex-wrap gap-2 text-[11px] font-mono">
            <span className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 text-slate-700">
              Email: {providerStatus.emailConfigured ? providerStatus.emailProvider : 'Not Configured'}
            </span>
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {receipts.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            No payment receipts generated yet. Make a repayment from Loan Repayment to generate your official PDF receipt.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-3 px-4 font-semibold">Receipt Number</th>
                  <th className="py-3 px-4 font-semibold">Loan ID</th>
                  <th className="py-3 px-4 font-semibold text-right">Amount Paid</th>
                  <th className="py-3 px-4 font-semibold text-right">Remaining Balance</th>
                  <th className="py-3 px-4 font-semibold">Payment Method</th>
                  <th className="py-3 px-4 font-semibold">Generated At</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {receipts.map((rc) => (
                  <tr key={rc.id}>
                    <td className="py-3 px-4 font-mono font-bold text-blue-700">{rc.receipt_number}</td>
                    <td className="py-3 px-4 font-mono text-slate-800">{rc.loan_id}</td>
                    <td className="py-3 px-4 text-right font-mono font-semibold text-emerald-700 tabular-nums">
                      {formatINR(rc.amount_paid)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(rc.remaining_balance)}</td>
                    <td className="py-3 px-4 text-slate-700">{rc.payment_method}</td>
                    <td className="py-3 px-4 font-mono text-slate-500">{new Date(rc.generated_at).toLocaleString()}</td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void openPdf(rc.id, `${rc.receipt_number}.pdf`, false)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 font-semibold"
                        >
                          <Receipt className="w-3 h-3 text-blue-600" />
                          <span>View</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void openPdf(rc.id, `${rc.receipt_number}.pdf`, true)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 font-semibold"
                        >
                          <Download className="w-3 h-3" />
                          <span>PDF</span>
                        </button>
                        <button
                          type="button"
                          disabled={sendingKey === `${rc.id}-email`}
                          onClick={() => void sendChannel(rc.id, 'email')}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-blue-200 bg-blue-50 text-blue-700 font-semibold"
                        >
                          <Mail className="w-3 h-3" />
                          <span>Email</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {previewPdf && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4"
          onClick={() => setPreviewPdf(null)}
        >
          <div
            className="bg-white rounded-xl max-w-4xl w-full h-[85vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3 bg-[#0A1628] text-white flex items-center justify-between">
              <span className="text-sm font-semibold truncate">{previewPdf.name}</span>
              <button type="button" onClick={() => setPreviewPdf(null)} className="p-1 rounded hover:bg-slate-800">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 bg-slate-100 p-2">
              <iframe src={previewPdf.url} title={previewPdf.name} className="w-full h-full rounded bg-white" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function BorrowerNotificationsView() {
  const { apiFetch, notify } = useAuth();
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ notifications: NotificationRecord[] }>('/api/notifications');
      setNotifications(res.notifications || []);
    } catch (err: any) {
      notify('error', err.message || 'Failed to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  async function markRead(id: string) {
    try {
      await apiFetch(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH' });
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: 1 } : n)));
    } catch {
      // ignore
    }
  }

  async function markAllRead() {
    const unread = notifications.filter((n) => !n.read);
    await Promise.all(unread.map((n) => apiFetch(`/api/notifications/${encodeURIComponent(n.id)}/read`, { method: 'PATCH' }).catch(() => undefined)));
    setNotifications((prev) => prev.map((n) => ({ ...n, read: 1 })));
    notify('success', 'All notifications marked read.');
  }

  if (loading) {
    return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <Bell className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-xl font-bold text-slate-900">Notifications &amp; 3-Day Due Reminders</h2>
            <p className="text-xs text-slate-500 mt-1">
              Underwriting decisions, smart-contract disbursements, payment confirmations, and 3-day advance EMI alerts.
            </p>
          </div>
        </div>
        {unreadCount > 0 && (
          <button
            type="button"
            onClick={() => void markAllRead()}
            className="px-3.5 py-2 rounded-lg bg-[#0A1628] hover:bg-blue-700 text-white text-xs font-semibold"
          >
            Mark All Read ({unreadCount})
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
        {notifications.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">No notifications recorded yet.</div>
        ) : (
          notifications.map((n) => (
            <div key={n.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-sm font-bold text-slate-900">{n.title}</span>
                  <span
                    className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                      n.read ? 'bg-slate-100 text-slate-600 border-slate-200' : 'bg-blue-50 text-blue-700 border-blue-200'
                    }`}
                  >
                    {n.read ? 'Read' : 'Unread'}
                  </span>
                  {n.repayment_amount != null && (
                    <span className="font-mono text-emerald-700 font-semibold">Amount: {formatINR(n.repayment_amount)}</span>
                  )}
                  {n.due_date && <span className="font-mono text-slate-600">Due Date: {n.due_date}</span>}
                </div>
                <p className="text-slate-600 leading-relaxed">{n.message}</p>
                <p className="font-mono text-[11px] text-slate-400">
                  {new Date(n.created_at).toLocaleString()}
                  {n.channel_summary ? ` · ${n.channel_summary}` : ''}
                </p>
              </div>
              {!n.read && (
                <button
                  type="button"
                  onClick={() => void markRead(n.id)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 font-semibold text-blue-700 shrink-0 self-start sm:self-auto"
                >
                  Mark Read
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function BorrowerDashboard() {
  const { user, activeRoute } = useAuth();

  if (!user || user.role !== 'borrower') return null;

  let page: React.ReactNode;
  switch (activeRoute) {
    case 'welcome-onboarding':
      page = <WelcomeOnboardingPage />;
      break;
    case 'borrower-credit-score':
      page = <CreditScorePanel />;
      break;
    case 'profile-wizard':
      page = <ProfileWizardPage />;
      break;
    case 'identity-kyc':
      page = <IdentityVerificationPage />;
      break;
    case 'loan-apply':
      page = <LoanApplicationPage />;
      break;
    case 'borrower-applications':
      page = <BorrowerApplicationsView />;
      break;
    case 'ai-risk':
      page = <AiRiskAssessmentPage />;
      break;
    case 'borrower-documents':
      page = <BorrowerDocumentsView />;
      break;
    case 'borrower-signature':
      page = <BorrowerSignatureView />;
      break;
    case 'borrower-biometrics':
      page = <BorrowerBiometricsView />;
      break;
    case 'repay':
      page = <LoanRepaymentPage />;
      break;
    case 'borrower-payment-history':
      page = <BorrowerPaymentHistoryView />;
      break;
    case 'borrower-receipts':
      page = <BorrowerReceiptsView />;
      break;
    case 'borrower-notifications':
      page = <BorrowerNotificationsView />;
      break;
    case 'blockchain':
      page = <BlockchainExplorerPage />;
      break;
    case 'profile':
      page = <ProfileSettingsPage />;
      break;
    case 'borrower-dashboard':
    default:
      page = user.profileStatus === 'INCOMPLETE' ? <WelcomeOnboardingPage /> : <BorrowerDashboardPage />;
      break;
  }

  return <BorrowerLayout>{page}</BorrowerLayout>;
}
