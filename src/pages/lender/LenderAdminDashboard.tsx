import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bell,
  Calendar,
  Download,
  ExternalLink,
  Eye,
  Gauge,
  Mail,
  MessageSquare,
  Receipt,
  RotateCcw,
  ScanSearch,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { LenderAdminLayout } from '../../components/lender/LenderAdminLayout';
import { useAuth } from '../../context/AuthContext';
import {
  AuditLogRecord,
  ChainVerificationResult,
  ChannelDispatchResult,
  ContractExecutionReceipt,
  CreditAssessmentRecord,
  CreditDisputeRecord,
  CreditRiskAssessmentRecord,
  CreditScoreHistoryEntry,
  CreditScoreRecord,
  DetailedUserProfile,
  IdentityVerificationRecord,
  IpfsDocumentRecord,
  LedgerBlock,
  LoanRecord,
  ModelEvaluationReport,
  NotificationDeliveryLogRecord,
  NotificationProviderStatus,
  NotificationRecord,
  PaymentMandateRecord,
  PaymentReceiptRecord,
  PaymentTransactionRecord,
  RepaymentFrequency,
  RepaymentRecord,
  RepaymentScheduleRecord,
  RiskAdvisoryNotificationRecord,
  SignatureAuditEvent,
  SignatureRecord,
  StoredDocumentRecord,
  UserProfile,
} from '../../types';

interface BorrowerDirectoryEntry extends UserProfile {
  profile: DetailedUserProfile | null;
  identity: IdentityVerificationRecord | null;
  signature: SignatureRecord | null;
  creditScore?: CreditScoreRecord;
  loanCount: number;
  activeLoanCount: number;
  documentCount: number;
  verifiedDocCount: number;
  loans: LoanRecord[];
}

interface EnrichedDocumentRecord extends StoredDocumentRecord {
  borrowerName: string;
  borrowerEmail: string;
  borrowerDid: string;
}

interface EnrichedSignatureRecord extends SignatureRecord {
  borrowerName: string;
  borrowerEmail: string;
  borrowerDid: string;
  associatedLoans: Array<{
    id: string;
    status: string;
    requestedAmount: number;
    ipfsCid: string | null;
  }>;
}

interface LenderOverviewResponse {
  stats: {
    totalBorrowers: number;
    totalApplications: number;
    pendingApplications: number;
    approvedApplications: number;
    rejectedApplications: number;
    totalRequestedAmount: number;
    totalApprovedAmount: number;
    totalDisbursedAmount: number;
    totalRepaidAmount: number;
    highRiskApplications: number;
    activeLoans: number;
    completedLoans: number;
    pendingRepayments: number;
    upcomingRepayments: number;
    overdueRepayments: number;
    upcomingRepaymentAmount: number;
    overdueRepaymentAmount: number;
    totalOutstandingBalance: number;
    openDisputes?: number;
    activeMandates?: number;
  };
  loans: LoanRecord[];
  borrowers: BorrowerDirectoryEntry[];
  documents: EnrichedDocumentRecord[];
  signatures: EnrichedSignatureRecord[];
  signatureAuditEvents: SignatureAuditEvent[];
  repayments: RepaymentRecord[];
  repaymentSchedules?: RepaymentScheduleRecord[];
  paymentTransactions?: PaymentTransactionRecord[];
  paymentMandates?: PaymentMandateRecord[];
  creditDisputes?: CreditDisputeRecord[];
  auditLogs?: AuditLogRecord[];
  paymentReceipts?: PaymentReceiptRecord[];
  notificationDeliveryLogs?: NotificationDeliveryLogRecord[];
  providerStatus?: NotificationProviderStatus;
  failedRepayments: ContractExecutionReceipt[];
  ipfsDocuments: IpfsDocumentRecord[];
  contractExecutions: ContractExecutionReceipt[];
  contractArtifact: {
    contractName: string;
    contractAddress: string;
    compilerVersion: string;
    soliditySource: string;
    abi: any[];
  };
  ledgerBlocks: LedgerBlock[];
  verification: ChainVerificationResult;
  notifications: NotificationRecord[];
  mlReport: ModelEvaluationReport;
}

function formatInr(val: number): string {
  return `₹${Math.round(Number(val || 0)).toLocaleString('en-IN')}`;
}

function computeReminderPreview(dueDateIso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDateIso)) return '';
  const dt = new Date(`${dueDateIso}T00:00:00.000Z`);
  if (Number.isNaN(dt.getTime())) return '';
  dt.setUTCDate(dt.getUTCDate() - 3);
  return dt.toISOString().slice(0, 10);
}

function defaultFutureIso(daysAhead: number): string {
  const dt = new Date();
  dt.setUTCDate(dt.getUTCDate() + daysAhead);
  return dt.toISOString().slice(0, 10);
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'Approved':
    case 'Verified':
    case 'SUCCESS':
    case 'VERIFIED_PAID':
    case 'Paid':
    case 'SENT':
    case 'DELIVERED_IN_APP':
    case 'Repaid':
    case 'COMPLETED':
    case 'ACTIVE':
    case 'RESOLVED':
    case 'RECOMMEND_APPROVE':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'Rejected':
    case 'REJECTED':
    case 'REVERTED':
    case 'REVERSED':
    case 'FAILED':
    case 'Failed':
    case 'Overdue':
    case 'High Risk':
    case 'HIGH_CAUTION':
    case 'REVOKED':
      return 'bg-red-50 text-red-800 border-red-200';
    case 'REFUNDED':
    case 'APPROVE_WITH_CONDITIONS':
      return 'bg-purple-50 text-purple-800 border-purple-200';
    case 'Disbursed':
    case 'Uploaded':
    case 'Upcoming':
      return 'bg-blue-50 text-blue-800 border-blue-200';
    case 'Pending':
    case 'Due':
    case 'INITIATED':
    case 'OPEN':
    case 'UNDER_REVIEW':
    case 'Under Review':
    case 'MANUAL_REVIEW':
    case 'PAUSED':
    case 'NOT_CONFIGURED':
    case 'Medium Risk':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

function AuthenticatedSignaturePreview({
  userId,
  token,
  version,
  alt,
}: {
  userId: string;
  token: string | null;
  version?: string;
  alt: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);
    (async () => {
      try {
        const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
        const res = await fetch(
          `/api/signatures/file/${encodeURIComponent(userId)}?v=${encodeURIComponent(version || '')}`,
          { headers, credentials: 'include' }
        );
        if (!res.ok) throw new Error('Unable to load signature');
        const blob = await res.blob();
        objectUrl = URL.createObjectURL(blob);
        if (active) setSrc(objectUrl);
      } catch {
        if (active) setFailed(true);
      }
    })();
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [userId, token, version]);

  if (failed) {
    return (
      <div className="h-24 flex items-center justify-center text-xs text-red-600 bg-red-50 rounded border border-red-200">
        Signature file unavailable
      </div>
    );
  }
  if (!src) {
    return (
      <div className="h-24 flex items-center justify-center text-xs text-slate-400 bg-slate-50 rounded border border-slate-200">
        Loading signature...
      </div>
    );
  }
  return (
    <div className="h-24 bg-white rounded border border-slate-200 flex items-center justify-center p-2 overflow-hidden">
      <img src={src} alt={alt} className="max-h-full max-w-full object-contain" />
    </div>
  );
}

export function LenderAdminDashboard() {
  const { user, token, lenderSection: section, setLenderSection: setSection, apiFetch, notify, t } = useAuth();
  const [data, setData] = useState<LenderOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Loan filters & detail modal
  const [loanSearch, setLoanSearch] = useState('');
  const [riskFilter, setRiskFilter] = useState<'ALL' | 'Low Risk' | 'Medium Risk' | 'High Risk'>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedLoan, setSelectedLoan] = useState<LoanRecord | null>(null);
  const [selectedLoanDetails, setSelectedLoanDetails] = useState<any>(null);
  const [loanAssessment, setLoanAssessment] = useState<{
    assessment: CreditAssessmentRecord;
    creditScore: CreditScoreRecord;
    scoreHistory: CreditScoreHistoryEntry[];
    borrowerLoans: LoanRecord[];
    verifiedRepayments: RepaymentRecord[];
    schedules: RepaymentScheduleRecord[];
    creditRiskAssessment?: CreditRiskAssessmentRecord | null;
    advisoryNotification?: RiskAdvisoryNotificationRecord | null;
  } | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [approvalRate, setApprovalRate] = useState('12');
  const [approvalFreq, setApprovalFreq] = useState<RepaymentFrequency>('Monthly');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Borrower inspector
  const [selectedBorrower, setSelectedBorrower] = useState<BorrowerDirectoryEntry | null>(null);

  // Document review state
  const [docSearch, setDocSearch] = useState('');
  const [docStatusFilter, setDocStatusFilter] = useState<string>('ALL');
  const [rejectReasonByDoc, setRejectReasonByDoc] = useState<Record<string, string>>({});
  const [previewBlob, setPreviewBlob] = useState<{ url: string; mime: string; name: string } | null>(null);

  // Repayment & schedules state
  const [scheduleTab, setScheduleTab] = useState<'all-borrowers' | 'upcoming' | 'overdue' | 'pending' | 'completed'>(
    'all-borrowers'
  );
  const [scheduleLoanId, setScheduleLoanId] = useState('');
  const [scheduleAmount, setScheduleAmount] = useState('');
  const [scheduleDueDate, setScheduleDueDate] = useState(defaultFutureIso(10));
  const [scheduleFrequency, setScheduleFrequency] = useState<'Monthly' | 'Bi-Weekly' | 'Quarterly' | 'One-Time'>(
    'Monthly'
  );
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(null);
  const [editDueDate, setEditDueDate] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [disputeNoteById, setDisputeNoteById] = useState<Record<string, string>>({});
  const [txActionModal, setTxActionModal] = useState<{
    tx: PaymentTransactionRecord;
    mode: 'refund' | 'reverse';
  } | null>(null);
  const [txActionReason, setTxActionReason] = useState('');

  // Smart contract & blockchain state
  const [suiteResults, setSuiteResults] = useState<ContractExecutionReceipt[]>([]);
  const [showSolidity, setShowSolidity] = useState(false);

  const selectedLoanIdRef = useRef<string | null>(null);
  const selectedBorrowerIdRef = useRef<string | null>(null);

  const closeLoanInspector = useCallback(() => {
    selectedLoanIdRef.current = null;
    setSelectedLoan(null);
    setSelectedLoanDetails(null);
    setLoanAssessment(null);
    setDecisionReason('');
  }, []);

  const closeBorrowerInspector = useCallback(() => {
    selectedBorrowerIdRef.current = null;
    setSelectedBorrower(null);
  }, []);

  const loadOverview = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const res = await apiFetch<LenderOverviewResponse>('/api/lender/overview');
        setData(res);
        const activeLoanId = selectedLoanIdRef.current;
        if (activeLoanId) {
          const freshLoan = res.loans.find((l) => l.id === activeLoanId);
          if (freshLoan) setSelectedLoan(freshLoan);
        }
        const activeBorrowerId = selectedBorrowerIdRef.current;
        if (activeBorrowerId) {
          const freshB = res.borrowers.find((b) => b.id === activeBorrowerId);
          if (freshB) setSelectedBorrower(freshB);
        }
      } catch (err: any) {
        if (!silent) notify('error', err.message || 'Failed to load Lender/Admin data.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [apiFetch, notify]
  );

  useEffect(() => {
    void loadOverview(false);
    const interval = window.setInterval(() => void loadOverview(true), 8000);
    const onFocus = () => void loadOverview(true);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadOverview]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (previewBlob) setPreviewBlob(null);
      else if (selectedLoanIdRef.current) closeLoanInspector();
      else if (selectedBorrowerIdRef.current) closeBorrowerInspector();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewBlob, closeLoanInspector, closeBorrowerInspector]);

  useEffect(() => {
    return () => {
      if (previewBlob?.url) URL.revokeObjectURL(previewBlob.url);
    };
  }, [previewBlob]);

  async function openLoanInspector(loan: LoanRecord) {
    selectedLoanIdRef.current = loan.id;
    setSelectedLoan(loan);
    setDecisionReason(loan.decisionReason || '');
    setApprovalRate(String(loan.interestRate || 12));
    setApprovalFreq((loan.repaymentFrequency as RepaymentFrequency) || 'Monthly');
    setSelectedLoanDetails(null);
    setLoanAssessment(null);
    try {
      const [detail, assess] = await Promise.all([
        apiFetch(`/api/loans/${encodeURIComponent(loan.id)}`),
        apiFetch<{
          assessment: CreditAssessmentRecord;
          creditScore: CreditScoreRecord;
          scoreHistory: CreditScoreHistoryEntry[];
          borrowerLoans: LoanRecord[];
          verifiedRepayments: RepaymentRecord[];
          schedules: RepaymentScheduleRecord[];
          creditRiskAssessment?: CreditRiskAssessmentRecord | null;
          advisoryNotification?: RiskAdvisoryNotificationRecord | null;
        }>(`/api/lender/credit-assessment/${encodeURIComponent(loan.id)}`).catch(() => null),
      ]);
      if (selectedLoanIdRef.current === loan.id) {
        setSelectedLoanDetails(detail);
        if (assess) {
          setLoanAssessment(assess);
          if (loan.status === 'Pending' && assess.assessment?.suggestedInterestRate) {
            setApprovalRate(String(assess.assessment.suggestedInterestRate));
          }
        }
      }
    } catch (err: any) {
      if (selectedLoanIdRef.current === loan.id) notify('error', err.message || 'Failed to load loan details.');
    }
  }

  async function handleLoanDecision(loanId: string, decision: 'Approved' | 'Rejected') {
    if (decisionReason.trim().length < 4) {
      notify('error', 'Please enter a mandatory underwriting decision reason (minimum 4 characters).');
      return;
    }
    setBusyAction(`decision-${loanId}`);
    try {
      await apiFetch(`/api/loans/${encodeURIComponent(loanId)}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          reason: decisionReason.trim(),
          interestRate: Number(approvalRate) || 12,
          repaymentFrequency: approvalFreq,
        }),
      });
      notify(
        'success',
        decision === 'Approved'
          ? `Loan ${loanId} approved at ${Number(approvalRate) || 12}% (${approvalFreq}) with automated amortization schedule generated.`
          : `Loan ${loanId} marked Rejected and borrower notified.`
      );
      setDecisionReason('');
      await loadOverview(false);
      if (selectedLoan?.id === loanId) {
        const detail = await apiFetch(`/api/loans/${encodeURIComponent(loanId)}`);
        setSelectedLoanDetails(detail);
      }
    } catch (err: any) {
      notify('error', err.message || 'Decision failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDisburse(loanId: string) {
    setBusyAction(`disburse-${loanId}`);
    try {
      await apiFetch(`/api/loans/${encodeURIComponent(loanId)}/disburse`, { method: 'POST' });
      notify('success', `Loan ${loanId} disbursed via FinTrustLoanManager.sol.`);
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Disbursement failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleGenerateAgreement(loanId: string) {
    setBusyAction(`pdf-${loanId}`);
    try {
      const res = await apiFetch(`/api/ipfs/generate-agreement`, {
        method: 'POST',
        body: JSON.stringify({ loanId }),
      });
      notify('success', `Signed PDF anchored to IPFS (${String(res.document?.cid || '').slice(0, 14)}...).`);
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Agreement generation failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRunOcr(docId: string) {
    setBusyAction(`ocr-${docId}`);
    try {
      const res = await apiFetch<{ document: StoredDocumentRecord }>(`/api/documents/${encodeURIComponent(docId)}/run-ocr`, {
        method: 'POST',
      });
      notify(
        'success',
        `OCR complete: detected ${res.document.detected_category} (${Math.round((res.document.ai_confidence || 0) * 100)}%).`
      );
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'OCR classification failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDocumentReview(docId: string, status: 'Verified' | 'Under Review' | 'Rejected') {
    const reason = (rejectReasonByDoc[docId] || '').trim();
    if (status === 'Rejected' && reason.length < 4) {
      notify('error', 'Enter a rejection reason before marking a document Rejected.');
      return;
    }
    setBusyAction(`doc-${docId}`);
    try {
      await apiFetch(`/api/documents/${encodeURIComponent(docId)}/review`, {
        method: 'POST',
        body: JSON.stringify({ status, reason }),
      });
      notify('success', `Document ${docId} updated to ${status}.`);
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Document review update failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSignatureVerify(userId: string, nextStatus: 'Verified' | 'Uploaded') {
    setBusyAction(`sig-${userId}`);
    try {
      await apiFetch(`/api/signatures/${encodeURIComponent(userId)}/admin-verify`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus }),
      });
      notify('success', `Borrower signature status updated to ${nextStatus}.`);
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Signature verification update failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExecuteMandateDue(mandateId: string) {
    setBusyAction(`mandate-${mandateId}`);
    try {
      const res = await apiFetch<{ transaction?: PaymentTransactionRecord; creditScore?: CreditScoreRecord }>(
        `/api/mandates/${encodeURIComponent(mandateId)}/execute-due`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      notify(
        'success',
        `Authorized Auto-Pay debit settled (${res.transaction?.transactionRef || mandateId}). Borrower FCCS recalculated automatically.`
      );
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Auto-Pay mandate debit failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleResolveDispute(disputeId: string, status: 'UNDER_REVIEW' | 'RESOLVED' | 'REJECTED') {
    const note = (disputeNoteById[disputeId] || '').trim();
    if (note.length < 4) {
      notify('error', 'Enter a resolution note (at least 4 characters) before updating this dispute.');
      return;
    }
    setBusyAction(`dispute-${disputeId}`);
    try {
      await apiFetch(`/api/credit-score/disputes/${encodeURIComponent(disputeId)}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ status, resolutionNote: note }),
      });
      notify('success', `Dispute ${disputeId} marked ${status}.`);
      setDisputeNoteById((prev) => ({ ...prev, [disputeId]: '' }));
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Failed to update dispute.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleTxRefundOrReverse(e: React.FormEvent) {
    e.preventDefault();
    if (!txActionModal) return;
    if (txActionReason.trim().length < 4) {
      notify('error', 'Please enter a valid refund/reversal reason (minimum 4 characters).');
      return;
    }
    setBusyAction(`tx-${txActionModal.tx.id}`);
    try {
      const endpoint =
        txActionModal.mode === 'refund'
          ? `/api/payments/${encodeURIComponent(txActionModal.tx.id)}/refund`
          : `/api/payments/${encodeURIComponent(txActionModal.tx.id)}/reverse`;
      await apiFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify({ reason: txActionReason.trim() }),
      });
      notify(
        'success',
        `Transaction ${txActionModal.tx.transactionRef} ${txActionModal.mode === 'refund' ? 'refunded' : 'reversed'}. Loan balance & FCCS updated automatically.`
      );
      setTxActionModal(null);
      setTxActionReason('');
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Refund / reversal failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    const targetLoan = scheduleLoanId || activeDisbursedLoans[0]?.id || '';
    const amountNum = Number(scheduleAmount);
    if (!targetLoan || !Number.isFinite(amountNum) || amountNum <= 0 || !scheduleDueDate) {
      notify('error', 'Select an active loan, positive repayment amount, and calendar due date.');
      return;
    }
    setBusyAction('create-schedule');
    try {
      await apiFetch('/api/repayment-schedules', {
        method: 'POST',
        body: JSON.stringify({
          loanId: targetLoan,
          amount: amountNum,
          dueDate: scheduleDueDate,
          frequency: scheduleFrequency,
        }),
      });
      notify(
        'success',
        `Schedule created for ${targetLoan} due ${scheduleDueDate} (3-day reminder: ${computeReminderPreview(scheduleDueDate)}).`
      );
      setScheduleAmount('');
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Failed to schedule repayment.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSaveScheduleEdit(scheduleId: string) {
    const amountNum = Number(editAmount);
    if (!Number.isFinite(amountNum) || amountNum <= 0 || !editDueDate) {
      notify('error', 'Enter a valid amount and calendar due date.');
      return;
    }
    setBusyAction(`edit-sch-${scheduleId}`);
    try {
      await apiFetch(`/api/repayment-schedules/${encodeURIComponent(scheduleId)}`, {
        method: 'PUT',
        body: JSON.stringify({ amount: amountNum, dueDate: editDueDate }),
      });
      notify('success', `Schedule updated. New due date: ${editDueDate} · Reminder: ${computeReminderPreview(editDueDate)}.`);
      setEditingScheduleId(null);
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Failed to update schedule.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVerifyRepayment(repaymentId: string) {
    setBusyAction(`verify-rep-${repaymentId}`);
    try {
      await apiFetch(`/api/repayments/${encodeURIComponent(repaymentId)}/verify`, { method: 'POST' });
      notify('success', `Repayment ${repaymentId} verified by Lender/Admin.`);
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Repayment verification failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRunDueReminders() {
    setBusyAction('process-due');
    try {
      const res = await apiFetch<{
        checkedSchedules: number;
        remindersTriggered: number;
        overdueTriggered: number;
      }>('/api/notifications/process-due', { method: 'POST', body: JSON.stringify({}) });
      notify(
        'success',
        `Checked ${res.checkedSchedules} unpaid schedules: ${res.remindersTriggered} 3-day reminders, ${res.overdueTriggered} overdue alerts triggered.`
      );
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Reminder sweep failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSendReceiptChannel(receiptId: string, channel: 'email') {
    setBusyAction(`send-rcpt-${receiptId}-${channel}`);
    try {
      const res = await apiFetch<{ deliveries: ChannelDispatchResult[] }>(`/api/receipts/${encodeURIComponent(receiptId)}/send`, {
        method: 'POST',
        body: JSON.stringify({ channel }),
      });
      const summary = res.deliveries
        .map((d) => `${d.channel}: ${d.status}${d.errorMessage ? ` (${d.errorMessage})` : ''}`)
        .join(' | ');
      notify(res.deliveries.some((d) => d.status === 'SENT') ? 'success' : 'info', summary);
      await loadOverview(true);
    } catch (err: any) {
      notify('error', err.message || 'Receipt dispatch failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function downloadProtectedFile(url: string, filename: string) {
    try {
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(url, { headers, credentials: 'include' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Download failed.');
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
    } catch (err: any) {
      notify('error', err.message || 'Download failed.');
    }
  }

  async function openDocumentBlob(url: string, name: string) {
    try {
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(url, { headers, credentials: 'include' });
      if (!res.ok) throw new Error('Failed to load file.');
      const blob = await res.blob();
      setPreviewBlob({ url: URL.createObjectURL(blob), mime: blob.type, name });
    } catch (err: any) {
      notify('error', err.message || 'Preview failed.');
    }
  }

  async function handleMarkNotificationRead(id: string) {
    try {
      await apiFetch(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH' });
      await loadOverview(true);
    } catch {
      // ignore
    }
  }

  async function handleRunContractSuite() {
    setBusyAction('suite');
    try {
      const res = await apiFetch<{ receipts: ContractExecutionReceipt[] }>('/api/smart-contract/verify-suite', {
        method: 'POST',
      });
      setSuiteResults(res.receipts);
      notify('success', `Executed ${res.receipts.length} smart contract invariant tests.`);
      await loadOverview(true);
    } catch (err: any) {
      notify('error', err.message || 'Suite execution failed.');
    } finally {
      setBusyAction(null);
    }
  }

  const effectiveLoanStatusFilter = useMemo(() => {
    if (section === 'pending-loans') return 'Pending';
    if (section === 'approved-loans') return 'APPROVED_GROUP';
    if (section === 'rejected-loans') return 'Rejected';
    return statusFilter;
  }, [section, statusFilter]);

  const combinedLoanSearch = (loanSearch || searchQuery).trim().toLowerCase();

  const filteredLoans = useMemo(() => {
    const all = data?.loans || [];
    return all.filter((l) => {
      if (effectiveLoanStatusFilter === 'APPROVED_GROUP') {
        if (!['Approved', 'Disbursed', 'Repaid'].includes(l.status)) return false;
      } else if (effectiveLoanStatusFilter !== 'ALL' && l.status !== effectiveLoanStatusFilter) {
        return false;
      }
      if (riskFilter !== 'ALL' && l.riskCategory !== riskFilter) return false;
      if (dateFrom && l.createdAt.slice(0, 10) < dateFrom) return false;
      if (dateTo && l.createdAt.slice(0, 10) > dateTo) return false;
      if (combinedLoanSearch) {
        return (
          l.id.toLowerCase().includes(combinedLoanSearch) ||
          l.borrowerName.toLowerCase().includes(combinedLoanSearch) ||
          l.purpose.toLowerCase().includes(combinedLoanSearch) ||
          l.borrowerDid.toLowerCase().includes(combinedLoanSearch)
        );
      }
      return true;
    });
  }, [data?.loans, effectiveLoanStatusFilter, riskFilter, dateFrom, dateTo, combinedLoanSearch]);

  const filteredBorrowers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (data?.borrowers || []).filter((b) => {
      if (!q) return true;
      return b.fullName.toLowerCase().includes(q) || b.email.toLowerCase().includes(q) || b.did.toLowerCase().includes(q);
    });
  }, [data?.borrowers, searchQuery]);

  const filteredDocuments = useMemo(() => {
    const q = (docSearch || searchQuery).trim().toLowerCase();
    return (data?.documents || []).filter((d) => {
      if (docStatusFilter !== 'ALL' && d.status !== docStatusFilter) return false;
      if (q) {
        return (
          d.file_name.toLowerCase().includes(q) ||
          d.borrowerName.toLowerCase().includes(q) ||
          d.doc_type.toLowerCase().includes(q) ||
          String(d.loan_id || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data?.documents, docSearch, searchQuery, docStatusFilter]);

  const filteredBlocks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (data?.ledgerBlocks || []).filter((b) => {
      if (!q) return true;
      return (
        b.txId.toLowerCase().includes(q) ||
        b.loanId.toLowerCase().includes(q) ||
        b.eventType.toLowerCase().includes(q) ||
        b.currentHash.toLowerCase().includes(q)
      );
    });
  }, [data?.ledgerBlocks, searchQuery]);

  const riskChartData = useMemo(() => {
    const loans = data?.loans || [];
    return [
      { name: 'Low Risk', count: loans.filter((l) => l.riskCategory === 'Low Risk').length, fill: '#059669' },
      { name: 'Medium Risk', count: loans.filter((l) => l.riskCategory === 'Medium Risk').length, fill: '#D97706' },
      { name: 'High Risk', count: loans.filter((l) => l.riskCategory === 'High Risk').length, fill: '#DC2626' },
    ];
  }, [data?.loans]);

  const statusChartData = useMemo(() => {
    const loans = data?.loans || [];
    return ['Pending', 'Approved', 'Disbursed', 'Repaid', 'Rejected'].map((st) => ({
      status: st,
      count: loans.filter((l) => l.status === st).length,
      amount: Math.round(loans.filter((l) => l.status === st).reduce((s, l) => s + l.requestedAmount, 0)),
    }));
  }, [data?.loans]);

  const stats = data?.stats;
  const unreadNotifications = (data?.notifications || []).filter((n) => !n.read).length;
  const activeDisbursedLoans = useMemo(
    () => (data?.loans || []).filter((l) => l.status === 'Disbursed' && l.outstandingBalance > 0),
    [data?.loans]
  );
  const receiptByRepaymentId = useMemo(() => {
    const map = new Map<string, PaymentReceiptRecord>();
    for (const r of data?.paymentReceipts || []) {
      map.set(r.repayment_id, r);
    }
    return map;
  }, [data?.paymentReceipts]);

  function renderLoanTable(loansList: LoanRecord[], title: string, subtitle: string) {
    return (
      <div className="space-y-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-bold text-[#0A1628]">{title}</h2>
            <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={loanSearch}
                onChange={(e) => setLoanSearch(e.target.value)}
                placeholder="Search borrower or loan ID"
                className="w-full pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-[#2563EB]"
              />
            </div>
            {section === 'all-loans' && (
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white"
              >
                <option value="ALL">All Statuses</option>
                <option value="Pending">Pending</option>
                <option value="Approved">Approved</option>
                <option value="Disbursed">Disbursed</option>
                <option value="Repaid">Repaid</option>
                <option value="Rejected">Rejected</option>
              </select>
            )}
            <select
              value={riskFilter}
              onChange={(e) => setRiskFilter(e.target.value as any)}
              className="px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white"
            >
              <option value="ALL">All Risk Levels</option>
              <option value="Low Risk">Low Risk</option>
              <option value="Medium Risk">Medium Risk</option>
              <option value="High Risk">High Risk</option>
            </select>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              aria-label="Filter from date"
              className="px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              aria-label="Filter to date"
              className="px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white"
            />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4">Loan ID</th>
                  <th className="py-3 px-4">Borrower</th>
                  <th className="py-3 px-4">Purpose</th>
                  <th className="py-3 px-4">Requested</th>
                  <th className="py-3 px-4">Outstanding</th>
                  <th className="py-3 px-4">AI Risk</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Applied</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {loansList.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500">
                      No loan applications match the current filters.
                    </td>
                  </tr>
                ) : (
                  loansList.map((loan) => (
                    <tr key={loan.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-4 font-mono font-semibold text-[#0A1628]">{loan.id}</td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{loan.borrowerName}</div>
                        <div className="text-[11px] font-mono text-slate-500 truncate max-w-[180px]">{loan.borrowerDid}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 max-w-[180px] truncate">{loan.purpose}</td>
                      <td className="py-3 px-4 font-mono font-semibold tabular-nums">{formatInr(loan.requestedAmount)}</td>
                      <td className="py-3 px-4 font-mono tabular-nums">{formatInr(loan.outstandingBalance)}</td>
                      <td className="py-3 px-4">
                        <span className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(loan.riskCategory)}`}>
                          {loan.riskCategory}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <span className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(loan.status)}`}>
                          {loan.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-500">{loan.createdAt.slice(0, 10)}</td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => void openLoanInspector(loan)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0A1628] hover:bg-[#2563EB] text-white text-[11px] font-semibold transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Inspect &amp; Act</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  return (
    <LenderAdminLayout
      activeSection={section}
      onSelectSection={setSection}
      pendingCount={stats?.pendingApplications || 0}
      unreadNotifications={unreadNotifications}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      onRefresh={() => void loadOverview(false)}
      refreshing={refreshing}
      chainValid={data?.verification.valid ?? true}
    >
      {loading && !data ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-sm text-slate-500">
          Loading institutional credit database...
        </div>
      ) : (
        <div className="space-y-6">
          {/* OVERVIEW */}
          {section === 'overview' && stats && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                {[
                  { label: 'Total Borrowers', value: String(stats.totalBorrowers), sub: 'Registered borrowers' },
                  { label: 'Total Loan Applications', value: String(stats.totalApplications), sub: `${stats.pendingApplications} pending · ${stats.approvedApplications} approved · ${stats.rejectedApplications} rejected` },
                  { label: 'Total Requested Amount', value: formatInr(stats.totalRequestedAmount), sub: 'Gross loan demand' },
                  { label: 'Total Disbursed Amount', value: formatInr(stats.totalDisbursedAmount), sub: `Repaid: ${formatInr(stats.totalRepaidAmount)}` },
                  { label: 'Active Loans', value: String(stats.activeLoans), sub: `${stats.completedLoans} completed loans` },
                  { label: 'Upcoming Repayments', value: String(stats.upcomingRepayments), sub: formatInr(stats.upcomingRepaymentAmount) },
                  { label: 'Overdue Repayments', value: String(stats.overdueRepayments), sub: formatInr(stats.overdueRepaymentAmount) },
                  { label: 'Outstanding Balance', value: formatInr(stats.totalOutstandingBalance), sub: `${stats.highRiskApplications} High-Risk applications` },
                ].map((kpi) => (
                  <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{kpi.label}</div>
                    <div className="font-mono text-2xl font-bold text-[#0A1628] mt-1.5 tabular-nums">{kpi.value}</div>
                    <div className="text-[11px] text-slate-500 mt-1 truncate">{kpi.sub}</div>
                  </div>
                ))}
              </div>

              <div className="grid lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 min-w-0">
                  <div className="mb-4">
                    <h2 className="font-display text-base font-bold text-[#0A1628]">Portfolio Status Distribution</h2>
                    <p className="text-xs text-slate-500">Database loan counts by lifecycle stage</p>
                  </div>
                  <div className="h-64 min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={statusChartData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis dataKey="status" tick={{ fontSize: 11, fill: '#475569' }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                        <Tooltip />
                        <Bar dataKey="count" name="Loans" fill="#2563EB" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 min-w-0">
                  <div className="mb-4">
                    <h2 className="font-display text-base font-bold text-[#0A1628]">AI Credit Risk Breakdown</h2>
                    <p className="text-xs text-slate-500">Random Forest scoring across submitted loans</p>
                  </div>
                  <div className="h-64 min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={riskChartData} dataKey="count" nameKey="name" cx="50%" cy="50%" innerRadius={52} outerRadius={82} paddingAngle={3}>
                          {riskChartData.map((entry) => (
                            <Cell key={entry.name} fill={entry.fill} />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 text-center text-xs">
                    {riskChartData.map((r) => (
                      <div key={r.name}>
                        <div className="text-[11px] text-slate-500">{r.name}</div>
                        <div className="font-mono font-bold text-slate-900 tabular-nums">{r.count}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="font-display text-base font-bold text-[#0A1628]">Pending Underwriting &amp; Disbursement Queue</h2>
                    <p className="text-xs text-slate-500">Applications requiring immediate lender review or smart-contract disbursement</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSection('all-loans')}
                    className="text-xs font-semibold text-[#2563EB] hover:underline"
                  >
                    View All Applications
                  </button>
                </div>
                <div className="divide-y divide-slate-100">
                  {(data?.loans || []).filter((l) => l.status === 'Pending' || l.status === 'Approved').length === 0 ? (
                    <div className="py-6 text-xs text-slate-500 text-center">No pending underwriting or disbursement items right now.</div>
                  ) : (
                    (data?.loans || [])
                      .filter((l) => l.status === 'Pending' || l.status === 'Approved')
                      .map((loan) => (
                        <div key={loan.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-bold text-[#0A1628]">{loan.id}</span>
                              <span className="text-xs font-semibold text-slate-900">{loan.borrowerName}</span>
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(loan.riskCategory)}`}>
                                {loan.riskCategory}
                              </span>
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(loan.status)}`}>
                                {loan.status}
                              </span>
                            </div>
                            <div className="text-xs text-slate-500 mt-0.5">
                              {loan.purpose} · Requested {formatInr(loan.requestedAmount)} · {loan.loanTenureMonths} months
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void openLoanInspector(loan)}
                            className="px-3 py-1.5 rounded-lg bg-[#0A1628] hover:bg-[#2563EB] text-white text-xs font-semibold self-start sm:self-auto"
                          >
                            Review Application
                          </button>
                        </div>
                      ))
                  )}
                </div>
              </div>
            </>
          )}

          {/* LOAN TABLES */}
          {section === 'all-loans' &&
            renderLoanTable(filteredLoans, 'All Loan Applications', 'Search by borrower name or loan ID, filter by status, risk tier, or date range')}
          {section === 'pending-loans' &&
            renderLoanTable(filteredLoans, 'Pending Applications', 'Applications awaiting lender underwriting decision with mandatory reason')}
          {section === 'approved-loans' &&
            renderLoanTable(filteredLoans, 'Approved, Disbursed & Repaid Loans', 'Approved credit facilities across active servicing and completed states')}
          {section === 'rejected-loans' &&
            renderLoanTable(filteredLoans, 'Rejected Loans', 'Declined applications with recorded underwriting reasons')}

          {/* BORROWER MANAGEMENT */}
          {section === 'borrowers' && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h2 className="font-display text-lg font-bold text-[#0A1628]">Borrower Management</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Inspect registered borrowers, profile completion, Digital KYC verification, documents, signatures, and loan history.
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Borrower</th>
                        <th className="py-3 px-4">FCCS Score</th>
                        <th className="py-3 px-4">Profile</th>
                        <th className="py-3 px-4">Identity / KYC</th>
                        <th className="py-3 px-4">Documents</th>
                        <th className="py-3 px-4">Signature</th>
                        <th className="py-3 px-4">Loans</th>
                        <th className="py-3 px-4 text-right">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredBorrowers.map((b) => (
                        <tr key={b.id} className="hover:bg-slate-50">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{b.fullName}</div>
                            <div className="text-[11px] text-slate-500">{b.email}</div>
                            <div className="text-[10px] font-mono text-slate-400 truncate max-w-[200px]">{b.did}</div>
                          </td>
                          <td className="py-3 px-4">
                            {b.creditScore ? (
                              <div>
                                <span className="font-mono font-bold text-[#0A1628] tabular-nums">{b.creditScore.score}</span>
                                <span className="block text-[10px] text-teal-700 font-semibold">{b.creditScore.scoreCategory}</span>
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(b.profileStatus === 'COMPLETED' ? 'Verified' : 'Pending')}`}>
                              {b.profileStatus}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(b.identityStatus)}`}>
                              {b.identityStatus}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums">
                            {b.verifiedDocCount}/{b.documentCount} verified
                          </td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(b.signatureStatus)}`}>
                              {b.signatureStatus}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums">
                            {b.loanCount} total ({b.activeLoanCount} active)
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                selectedBorrowerIdRef.current = b.id;
                                setSelectedBorrower(b);
                              }}
                              className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-[#0A1628] hover:text-white text-xs font-semibold transition-colors"
                            >
                              View Profile
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* AI RISK ASSESSMENT */}
          {section === 'ai-risk' && data?.mlReport && (
            <div className="space-y-6">
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">Classifier Model</div>
                  <div className="font-display text-base font-bold text-[#0A1628] mt-1">{data.mlReport.modelType}</div>
                  <div className="text-xs text-slate-500 mt-1">{data.mlReport.numTrees} trees · max depth {data.mlReport.maxDepth}</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">Holdout Accuracy</div>
                  <div className="font-mono text-2xl font-bold text-[#2563EB] mt-1 tabular-nums">
                    {(data.mlReport.accuracy * 100).toFixed(1)}%
                  </div>
                  <div className="text-xs text-slate-500 mt-1">{data.mlReport.trainSize} train / {data.mlReport.testSize} test</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">Scored Applications</div>
                  <div className="font-mono text-2xl font-bold text-[#0A1628] mt-1 tabular-nums">{data.loans.length}</div>
                  <div className="text-xs text-slate-500 mt-1">{stats?.highRiskApplications || 0} High Risk flagged</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">Fairness Guardrail</div>
                  <div className="font-display text-sm font-bold text-emerald-700 mt-1">PII &amp; Demographics Excluded</div>
                  <div className="text-[11px] text-slate-500 mt-1 truncate">{data.mlReport.sensitiveAttributesExcluded.join(', ')}</div>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-[#0A1628]">Live Credit Risk Predictions &amp; Explanations</h2>
                  <p className="text-xs text-slate-500">Random Forest scoring and DTI feature attribution for submitted loans</p>
                </div>
                {data.loans.length === 0 ? (
                  <div className="text-xs text-slate-500 py-4">No loan applications scored yet.</div>
                ) : (
                  <div className="space-y-4">
                    {data.loans.map((loan) => (
                      <div key={loan.id} className="border border-slate-200 rounded-xl p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <span className="font-mono text-xs font-bold text-[#0A1628]">{loan.id}</span>
                            <span className="text-sm font-semibold text-slate-900">{loan.borrowerName}</span>
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(loan.riskCategory)}`}>
                              {loan.riskCategory}
                            </span>
                          </div>
                          <div className="text-xs font-mono text-slate-600 tabular-nums">
                            DTI: {(loan.riskPrediction.debtToIncomeRatio * 100).toFixed(1)}% · EMI: {formatInr(loan.riskPrediction.proposedEmi)}
                          </div>
                        </div>
                        <p className="text-xs text-slate-700 leading-relaxed">{loan.riskPrediction.explanation}</p>
                        <div className="grid sm:grid-cols-3 gap-2.5">
                          {loan.riskPrediction.featureImpacts.slice(0, 6).map((f) => (
                            <div key={f.feature} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                              <div className="flex items-center justify-between font-semibold text-slate-800">
                                <span>{f.label}</span>
                                <span className="font-mono text-[11px] text-[#2563EB]">{f.valueDisplay}</span>
                              </div>
                              <div className="text-[11px] text-slate-500 mt-1">{f.note}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* DOCUMENT VERIFICATION */}
          {section === 'documents' && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#0A1628]">Document Verification &amp; AI OCR</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Review uploaded KYC &amp; loan documents, re-run OCR &amp; AI document classification, detect mismatches, and authorize status updates.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <input
                    type="text"
                    value={docSearch}
                    onChange={(e) => setDocSearch(e.target.value)}
                    placeholder="Search borrower, file, loan..."
                    className="px-3 py-2 text-xs rounded-lg border border-slate-200"
                  />
                  <select
                    value={docStatusFilter}
                    onChange={(e) => setDocStatusFilter(e.target.value)}
                    className="px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="Verified">Verified</option>
                    <option value="Under Review">Under Review</option>
                    <option value="Uploaded">Uploaded</option>
                    <option value="Rejected">Rejected</option>
                  </select>
                </div>
              </div>

              <div className="space-y-4">
                {filteredDocuments.length === 0 ? (
                  <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
                    No uploaded borrower documents match the current filters.
                  </div>
                ) : (
                  filteredDocuments.map((doc) => (
                    <div key={doc.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-bold text-[#0A1628]">{doc.id}</span>
                            <span className="text-sm font-semibold text-slate-900">{doc.file_name}</span>
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(doc.status)}`}>
                              {doc.classification_result || doc.status} ({doc.status})
                            </span>
                            {doc.loan_id && (
                              <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-[11px] text-slate-700">
                                {doc.loan_id}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-600 mt-1">
                            Borrower: <span className="font-semibold">{doc.borrowerName}</span> ({doc.borrowerEmail}) · Uploaded{' '}
                            {doc.uploaded_at.slice(0, 19).replace('T', ' ')}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyAction === `ocr-${doc.id}`}
                            onClick={() => void handleRunOcr(doc.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-[#1D4ED8]"
                          >
                            <ScanSearch className="w-3.5 h-3.5" />
                            <span>{busyAction === `ocr-${doc.id}` ? 'Running OCR...' : 'Run OCR & Classify'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void openDocumentBlob(`/api/documents/file/${doc.id}`, doc.file_name)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700"
                          >
                            <Eye className="w-3.5 h-3.5 text-[#2563EB]" />
                            <span>Preview File</span>
                          </button>
                        </div>
                      </div>

                      <div className="grid sm:grid-cols-4 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3">
                        <div>
                          <div className="text-[11px] text-slate-500">Required Category</div>
                          <div className="font-semibold text-slate-900 mt-0.5">{doc.required_category || doc.doc_type}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500">AI Detected Category</div>
                          <div className="font-semibold text-[#2563EB] mt-0.5">{doc.detected_category || 'Pending'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500">AI Confidence / OCR</div>
                          <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                            {Math.round((doc.ai_confidence || 0) * 100)}% · {doc.ocr_status || 'N/A'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500">SHA-256 Digest</div>
                          <div className="font-mono text-[11px] text-slate-700 mt-0.5 truncate">{doc.sha256_hex}</div>
                        </div>
                      </div>

                      {doc.ocr_text_preview && (
                        <div className="p-3 rounded-lg bg-slate-900 text-slate-200 font-mono text-[11px] leading-relaxed max-h-28 overflow-y-auto">
                          {doc.ocr_text_preview}
                        </div>
                      )}

                      {doc.analysis_summary && (
                        <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
                          <strong>ML Classification Explanation:</strong> {doc.analysis_summary}
                        </div>
                      )}

                      {doc.rejection_reason && (
                        <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                          <strong>Rejection / Flag Reason:</strong> {doc.rejection_reason}
                        </div>
                      )}

                      <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <input
                          type="text"
                          value={rejectReasonByDoc[doc.id] || ''}
                          onChange={(e) => setRejectReasonByDoc((prev) => ({ ...prev, [doc.id]: e.target.value }))}
                          placeholder="Review note (mandatory when marking Rejected)"
                          className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-slate-200"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busyAction === `doc-${doc.id}`}
                            onClick={() => void handleDocumentReview(doc.id, 'Verified')}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                          >
                            Mark Verified
                          </button>
                          <button
                            type="button"
                            disabled={busyAction === `doc-${doc.id}`}
                            onClick={() => void handleDocumentReview(doc.id, 'Under Review')}
                            className="px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold"
                          >
                            Under Review
                          </button>
                          <button
                            type="button"
                            disabled={busyAction === `doc-${doc.id}`}
                            onClick={() => void handleDocumentReview(doc.id, 'Rejected')}
                            className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* DIGITAL SIGNATURE VERIFICATION */}
          {section === 'signatures' && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h2 className="font-display text-lg font-bold text-[#0A1628]">Digital Signature Verification</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Inspect uploaded borrower handwritten signatures, SHA-256 integrity seals, consent timestamps, and associated loans.
                </p>
              </div>
              {(data?.signatures || []).length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
                  No borrower signatures uploaded yet.
                </div>
              ) : (
                <div className="grid md:grid-cols-2 gap-5">
                  {(data?.signatures || []).map((sig) => (
                    <div key={sig.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="text-sm font-bold text-[#0A1628]">{sig.borrowerName}</div>
                          <div className="text-xs text-slate-500">{sig.borrowerEmail}</div>
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">{sig.id} · {sig.fileName}</div>
                        </div>
                        <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(sig.status)}`}>
                          {sig.status}
                        </span>
                      </div>

                      <AuthenticatedSignaturePreview
                        userId={sig.userId}
                        token={token}
                        version={sig.uploadedAt}
                        alt={`Signature of ${sig.borrowerName}`}
                      />

                      <div className="space-y-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3">
                        <div>
                          <span className="text-slate-500">Image SHA-256: </span>
                          <span className="font-mono text-[11px] text-slate-800 break-all">{sig.sha256Hex}</span>
                        </div>
                        <div>
                          <span className="text-slate-500">Consent Confirmed: </span>
                          <span className="font-semibold text-slate-900">
                            {sig.consentConfirmed ? `Yes (${sig.consentTimestamp.slice(0, 19).replace('T', ' ')})` : 'Pending'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500">Associated Loans: </span>
                          <span className="font-mono text-[11px] text-[#2563EB]">
                            {sig.associatedLoans.length === 0
                              ? 'None yet'
                              : sig.associatedLoans.map((l) => `${l.id} (${l.status})`).join(', ')}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busyAction === `sig-${sig.userId}`}
                          onClick={() => void handleSignatureVerify(sig.userId, 'Verified')}
                          className="px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold"
                        >
                          Verify Signature
                        </button>
                        {sig.status === 'Verified' && (
                          <button
                            type="button"
                            disabled={busyAction === `sig-${sig.userId}`}
                            onClick={() => void handleSignatureVerify(sig.userId, 'Uploaded')}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold"
                          >
                            Reopen Review
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* IDENTITY VERIFICATION */}
          {section === 'identity' && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="p-5 border-b border-slate-200">
                <h2 className="font-display text-lg font-bold text-[#0A1628]">Identity Verification Registry</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Borrower DIDs, W3C Verifiable Credentials, Demo KYC match status, and biometric passkey state.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-3 px-4">Borrower</th>
                      <th className="py-3 px-4">DID</th>
                      <th className="py-3 px-4">Demo Aadhaar / PAN</th>
                      <th className="py-3 px-4">Name Match</th>
                      <th className="py-3 px-4">KYC Status</th>
                      <th className="py-3 px-4">Biometric MFA</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {filteredBorrowers.map((b) => (
                      <tr key={b.id}>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{b.fullName}</div>
                          <div className="text-[11px] text-slate-500">{b.email}</div>
                        </td>
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-700">{b.did}</td>
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-700">
                          {b.identity?.demoAadhaarRef || 'Not Submitted'} · {b.identity?.demoPanRef || '—'}
                        </td>
                        <td className="py-3 px-4">{b.identity?.nameMatchStatus || 'Pending'}</td>
                        <td className="py-3 px-4">
                          <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(b.identityStatus)}`}>
                            {b.identityStatus}
                          </span>
                        </td>
                        <td className="py-3 px-4">{b.biometricStatus}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* LOAN AGREEMENT MANAGEMENT */}
          {section === 'agreements' && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h2 className="font-display text-lg font-bold text-[#0A1628]">Loan Agreement Management</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Generate official signed PDF agreements embedding the borrower&apos;s uploaded signature and anchor to IPFS CIDv1.
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h3 className="font-display text-sm font-bold text-[#0A1628]">Approved / Disbursed Loan Agreements</h3>
                <div className="divide-y divide-slate-100">
                  {(data?.loans || [])
                    .filter((l) => ['Approved', 'Disbursed', 'Repaid'].includes(l.status))
                    .map((loan) => (
                      <div key={loan.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div>
                          <span className="font-mono font-bold text-[#0A1628]">{loan.id}</span> ·{' '}
                          <span className="font-semibold">{loan.borrowerName}</span> · {formatInr(loan.requestedAmount)} ·{' '}
                          <span className="font-mono text-slate-500">
                            {loan.ipfsCid ? `CID: ${loan.ipfsCid.slice(0, 18)}...` : 'No PDF anchored yet'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyAction === `pdf-${loan.id}`}
                            onClick={() => void handleGenerateAgreement(loan.id)}
                            className="px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white font-semibold"
                          >
                            {busyAction === `pdf-${loan.id}` ? 'Generating...' : 'Generate Signed PDF'}
                          </button>
                          {loan.ipfsCid && (
                            <button
                              type="button"
                              onClick={() => void openDocumentBlob(`/api/ipfs/retrieve/${encodeURIComponent(loan.ipfsCid!)}`, `${loan.id}-agreement.pdf`)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 font-semibold"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>View PDF</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Doc ID</th>
                        <th className="py-3 px-4">Loan ID</th>
                        <th className="py-3 px-4">File Name</th>
                        <th className="py-3 px-4">IPFS CID</th>
                        <th className="py-3 px-4">SHA-256</th>
                        <th className="py-3 px-4 text-right">Retrieve</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {(data?.ipfsDocuments || []).map((doc) => (
                        <tr key={doc.id}>
                          <td className="py-3 px-4 font-mono font-semibold">{doc.id}</td>
                          <td className="py-3 px-4 font-mono">{doc.loan_id}</td>
                          <td className="py-3 px-4">{doc.file_name}</td>
                          <td className="py-3 px-4 font-mono text-[11px] text-[#2563EB] max-w-[180px] truncate">{doc.cid}</td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-600 max-w-[160px] truncate">{doc.sha256_hex}</td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => void openDocumentBlob(`/api/ipfs/retrieve/${encodeURIComponent(doc.cid)}`, doc.file_name)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 font-semibold"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>Open</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* LOAN DISBURSEMENT */}
          {section === 'disbursements' && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h2 className="font-display text-lg font-bold text-[#0A1628]">Loan Disbursement</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Execute simulated Solidity disbursements on approved loans, record transaction hashes, and notify borrowers.
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Loan ID</th>
                        <th className="py-3 px-4">Borrower</th>
                        <th className="py-3 px-4">Wallet Address</th>
                        <th className="py-3 px-4">Principal</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Tx Hash</th>
                        <th className="py-3 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {(data?.loans || [])
                        .filter((l) => ['Approved', 'Disbursed', 'Repaid'].includes(l.status))
                        .map((loan) => (
                          <tr key={loan.id}>
                            <td className="py-3 px-4 font-mono font-semibold">{loan.id}</td>
                            <td className="py-3 px-4 font-semibold">{loan.borrowerName}</td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-600">{loan.borrowerWallet}</td>
                            <td className="py-3 px-4 font-mono font-bold tabular-nums">{formatInr(loan.requestedAmount)}</td>
                            <td className="py-3 px-4">
                              <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(loan.status)}`}>
                                {loan.status}
                              </span>
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-500 max-w-[140px] truncate">
                              {(() => {
                                const tx = data?.contractExecutions?.find(
                                  (c) =>
                                    (c.loan_id || c.loanId) === loan.id &&
                                    (c.method_name || c.methodName) === 'disburseLoan' &&
                                    c.status === 'SUCCESS'
                                );
                                return tx ? tx.tx_hash || tx.txHash : 'Awaiting disbursement';
                              })()}
                            </td>
                            <td className="py-3 px-4 text-right">
                              {loan.status === 'Approved' ? (
                                <button
                                  type="button"
                                  disabled={busyAction === `disburse-${loan.id}`}
                                  onClick={() => void handleDisburse(loan.id)}
                                  className="px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold"
                                >
                                  {busyAction === `disburse-${loan.id}` ? 'Disbursing...' : 'Disburse via Contract'}
                                </button>
                              ) : (
                                <span className="text-[11px] font-mono text-emerald-700">Disbursed on Chain</span>
                              )}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* REPAYMENT MANAGEMENT (SCHEDULES & REMINDERS) */}
          {section === 'repayments' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#0A1628]">Repayment Management &amp; Schedules</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Create installment schedules with a calendar date picker, monitor upcoming &amp; overdue repayments, and trigger 3-day advance notifications.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction === 'process-due'}
                    onClick={() => void handleRunDueReminders()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0A1628] hover:bg-[#2563EB] text-white text-xs font-semibold"
                  >
                    <Bell className="w-3.5 h-3.5" />
                    <span>{busyAction === 'process-due' ? 'Checking...' : 'Run 3-Day Reminder Check'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSection('transactions')}
                    className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-[#2563EB]"
                  >
                    Payment Transactions &rarr;
                  </button>
                </div>
              </div>

              <form onSubmit={handleCreateSchedule} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-display text-sm font-bold text-[#0A1628] flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-[#2563EB]" />
                    <span>Schedule Repayment Date &amp; Auto 3-Day Reminder</span>
                  </h3>
                  {scheduleDueDate && (
                    <div className="px-3 py-1 rounded-lg bg-blue-50 border border-blue-200 text-xs text-[#1D4ED8] font-medium">
                      Auto Reminder Date: <strong className="font-mono">{computeReminderPreview(scheduleDueDate)}</strong>
                    </div>
                  )}
                </div>

                <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Active Disbursed Loan</label>
                    <select
                      value={scheduleLoanId || activeDisbursedLoans[0]?.id || ''}
                      onChange={(e) => setScheduleLoanId(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white"
                    >
                      {activeDisbursedLoans.length === 0 ? (
                        <option value="">No active disbursed loans</option>
                      ) : (
                        activeDisbursedLoans.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.id} · {l.borrowerName} ({formatInr(l.outstandingBalance)} bal)
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Installment Amount (INR)</label>
                    <input
                      type="number"
                      min={1}
                      value={scheduleAmount}
                      onChange={(e) => setScheduleAmount(e.target.value)}
                      placeholder="e.g. 5000"
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Due Date</label>
                    <input
                      type="date"
                      value={scheduleDueDate}
                      onChange={(e) => setScheduleDueDate(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Frequency</label>
                    <select
                      value={scheduleFrequency}
                      onChange={(e) => setScheduleFrequency(e.target.value as any)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white"
                    >
                      <option value="Monthly">Monthly</option>
                      <option value="Bi-Weekly">Bi-Weekly</option>
                      <option value="Quarterly">Quarterly</option>
                      <option value="One-Time">One-Time</option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={busyAction === 'create-schedule' || activeDisbursedLoans.length === 0}
                    className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-60"
                  >
                    {busyAction === 'create-schedule' ? 'Saving...' : 'Create Schedule'}
                  </button>
                </div>
              </form>

              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: 'all-borrowers', label: 'All Borrowers' },
                    { id: 'upcoming', label: 'Upcoming' },
                    { id: 'overdue', label: 'Overdue' },
                    { id: 'pending', label: 'Pending' },
                    { id: 'completed', label: 'Completed' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setScheduleTab(t.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                      scheduleTab === t.id
                        ? 'bg-[#0A1628] text-white border-[#0A1628]'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {scheduleTab === 'all-borrowers' ? (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          <th className="py-3 px-4">Loan / Borrower</th>
                          <th className="py-3 px-4">Principal</th>
                          <th className="py-3 px-4">Total Paid</th>
                          <th className="py-3 px-4">Outstanding</th>
                          <th className="py-3 px-4">Next Due / 3-Day Reminder</th>
                          <th className="py-3 px-4">Status</th>
                          <th className="py-3 px-4 text-right">Auto-Pay / Settlement Mode</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {(data?.loans || [])
                          .filter((l) => ['Disbursed', 'Repaid', 'Approved'].includes(l.status))
                          .map((loan) => {
                            const nextSch = (data?.repaymentSchedules || []).find(
                              (s) => s.loan_id === loan.id && s.status !== 'Paid' && s.status !== 'Cancelled'
                            );
                            const activeMandate = (data?.paymentMandates || []).find(
                              (m) => m.loanId === loan.id && m.status === 'ACTIVE'
                            );
                            return (
                              <tr key={loan.id}>
                                <td className="py-3 px-4">
                                  <div className="font-mono font-bold text-[#0A1628]">{loan.id}</div>
                                  <div className="font-semibold text-slate-800">{loan.borrowerName}</div>
                                </td>
                                <td className="py-3 px-4 font-mono tabular-nums">{formatInr(loan.requestedAmount)}</td>
                                <td className="py-3 px-4 font-mono text-emerald-700 font-semibold tabular-nums">{formatInr(loan.totalRepaid)}</td>
                                <td className="py-3 px-4 font-mono font-bold tabular-nums">{formatInr(loan.outstandingBalance)}</td>
                                <td className="py-3 px-4">
                                  {nextSch ? (
                                    <div>
                                      <div className="font-mono font-semibold">{formatInr(nextSch.amount)} due {nextSch.due_date}</div>
                                      <div className="text-[11px] font-mono text-[#2563EB]">Reminder: {nextSch.reminder_date}</div>
                                    </div>
                                  ) : (
                                    <span className="text-slate-400">No open installment</span>
                                  )}
                                </td>
                                <td className="py-3 px-4">
                                  <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(nextSch?.status === 'Overdue' ? 'Overdue' : loan.status)}`}>
                                    {nextSch?.status === 'Overdue' ? 'Overdue' : loan.status}
                                  </span>
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {loan.status === 'Disbursed' && loan.outstandingBalance > 0 ? (
                                    activeMandate && nextSch ? (
                                      <button
                                        type="button"
                                        disabled={busyAction === `mandate-${activeMandate.id}`}
                                        onClick={() => void handleExecuteMandateDue(activeMandate.id)}
                                        className="px-2.5 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-semibold"
                                      >
                                        {busyAction === `mandate-${activeMandate.id}` ? 'Debiting...' : 'Execute Authorized Auto-Pay'}
                                      </button>
                                    ) : (
                                      <span className="text-[11px] text-slate-500">
                                        Webhook-only settlement
                                      </span>
                                    )
                                  ) : (
                                    <span className="text-[11px] text-slate-400 font-mono">Settled / Ready</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          <th className="py-3 px-4">Schedule / Loan</th>
                          <th className="py-3 px-4">Borrower</th>
                          <th className="py-3 px-4">Amount</th>
                          <th className="py-3 px-4">Due Date</th>
                          <th className="py-3 px-4">3-Day Reminder</th>
                          <th className="py-3 px-4">Status (Webhook-Controlled)</th>
                          <th className="py-3 px-4 text-right">Schedule Date</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {(data?.repaymentSchedules || [])
                          .filter((s) => {
                            if (scheduleTab === 'upcoming') return s.status === 'Upcoming';
                            if (scheduleTab === 'overdue') return s.status === 'Overdue';
                            if (scheduleTab === 'pending') return ['Upcoming', 'Due', 'Pending', 'Overdue', 'Failed'].includes(s.status);
                            return s.status === 'Paid';
                          })
                          .map((s) => {
                            const isEditing = editingScheduleId === s.id;
                            return (
                              <tr key={s.id}>
                                <td className="py-3 px-4">
                                  <div className="font-mono font-bold text-[#0A1628]">{s.id}</div>
                                  <div className="font-mono text-[11px] text-slate-500">{s.loan_id} · #{s.installment_number}</div>
                                </td>
                                <td className="py-3 px-4">
                                  <div className="font-semibold">{s.borrower_name}</div>
                                  <div className="text-[11px] text-slate-500">{s.borrower_email}</div>
                                </td>
                                <td className="py-3 px-4 font-mono font-bold tabular-nums">
                                  {isEditing ? (
                                    <input
                                      type="number"
                                      min={1}
                                      value={editAmount}
                                      onChange={(e) => setEditAmount(e.target.value)}
                                      className="w-24 px-2 py-1 rounded border border-slate-300 font-mono text-xs"
                                    />
                                  ) : (
                                    formatInr(s.amount)
                                  )}
                                </td>
                                <td className="py-3 px-4 font-mono">
                                  {isEditing ? (
                                    <input
                                      type="date"
                                      value={editDueDate}
                                      onChange={(e) => setEditDueDate(e.target.value)}
                                      className="px-2 py-1 rounded border border-slate-300 font-mono text-xs"
                                    />
                                  ) : (
                                    s.due_date
                                  )}
                                </td>
                                <td className="py-3 px-4 font-mono text-[11px] text-[#2563EB]">
                                  {isEditing ? computeReminderPreview(editDueDate) : s.reminder_date}
                                </td>
                                <td className="py-3 px-4">
                                  <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(s.status)}`}>
                                    {s.status}
                                  </span>
                                </td>
                                <td className="py-3 px-4 text-right">
                                  {s.status !== 'Paid' && s.status !== 'Cancelled' ? (
                                    <div className="inline-flex items-center gap-1.5">
                                      {isEditing ? (
                                        <>
                                          <button
                                            type="button"
                                            disabled={busyAction === `edit-sch-${s.id}`}
                                            onClick={() => void handleSaveScheduleEdit(s.id)}
                                            className="px-2.5 py-1 rounded bg-emerald-600 text-white text-[11px] font-semibold"
                                          >
                                            Save
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setEditingScheduleId(null)}
                                            className="px-2.5 py-1 rounded border border-slate-200 text-[11px] font-semibold"
                                          >
                                            Cancel
                                          </button>
                                        </>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setEditingScheduleId(s.id);
                                            setEditDueDate(s.due_date);
                                            setEditAmount(String(s.amount));
                                          }}
                                          className="px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold"
                                        >
                                          Edit Due Date
                                        </button>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-[11px] text-emerald-700 font-mono">Paid {s.paid_at?.slice(0, 10) || ''}</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Authorized Auto-Pay Mandates */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-bold text-[#0A1628]">
                      Authorized Recurring Payment Mandates ({(data?.paymentMandates || []).length})
                    </h3>
                    <p className="text-xs text-slate-500">
                      Only borrower-consented active mandates can execute automated installment debits through the backend webhook pipeline.
                    </p>
                  </div>
                </div>
                {(data?.paymentMandates || []).length === 0 ? (
                  <p className="text-xs text-slate-500">No recurring payment mandates authorized by borrowers yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="pb-2 pr-3 font-medium">Mandate / Ref</th>
                          <th className="pb-2 pr-3 font-medium">Borrower / Loan</th>
                          <th className="pb-2 pr-3 font-medium">Channel &amp; Cap</th>
                          <th className="pb-2 pr-3 font-medium">Next Debit</th>
                          <th className="pb-2 pr-3 font-medium">Status</th>
                          <th className="pb-2 font-medium text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(data?.paymentMandates || []).map((m) => (
                          <tr key={m.id}>
                            <td className="py-2.5 pr-3 font-mono">
                              <div className="font-bold text-[#0A1628]">{m.id}</div>
                              <div className="text-[10px] text-slate-500">{m.authorizationRef}</div>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="font-semibold text-slate-900">{m.borrowerName || m.borrowerId}</div>
                              <div className="font-mono text-[11px] text-slate-500">{m.loanId} · {m.frequency}</div>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div>{m.paymentChannel}</div>
                              <div className="font-mono text-[11px] text-slate-600">Max {formatInr(m.maxDebitAmount)}</div>
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-slate-700">{m.nextDebitDate}</td>
                            <td className="py-2.5 pr-3">
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(m.status)}`}>
                                {m.status}
                              </span>
                            </td>
                            <td className="py-2.5 text-right">
                              {m.status === 'ACTIVE' ? (
                                <button
                                  type="button"
                                  disabled={busyAction === `mandate-${m.id}`}
                                  onClick={() => void handleExecuteMandateDue(m.id)}
                                  className="px-2.5 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-semibold"
                                >
                                  {busyAction === `mandate-${m.id}` ? 'Running...' : 'Execute Due Debit'}
                                </button>
                              ) : (
                                <span className="text-[11px] text-slate-400">—</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Borrower Credit & Repayment Disputes */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-purple-700" />
                  <h3 className="font-display text-sm font-bold text-[#0A1628]">
                    Borrower Credit &amp; Repayment Disputes ({(data?.creditDisputes || []).length})
                  </h3>
                </div>
                {(data?.creditDisputes || []).length === 0 ? (
                  <p className="text-xs text-slate-500">No borrower disputes raised yet.</p>
                ) : (
                  <div className="space-y-3">
                    {(data?.creditDisputes || []).map((d) => (
                      <div key={d.id} className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-[#0A1628]">{d.id}</span>
                            <span className="font-semibold text-slate-900">{d.borrowerName || d.borrowerId}</span>
                            <span className="font-mono text-[11px] text-slate-500">
                              {d.disputeType}{d.loanId ? ` · ${d.loanId}` : ''}
                            </span>
                          </div>
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(d.status)}`}>
                            {d.status}
                          </span>
                        </div>
                        <p className="text-slate-700">{d.description}</p>
                        {d.resolutionNote && (
                          <div className="p-2 rounded bg-white border border-slate-200 text-slate-700">
                            <strong>Recorded Note:</strong> {d.resolutionNote}
                          </div>
                        )}
                        {(d.status === 'OPEN' || d.status === 'UNDER_REVIEW') && (
                          <div className="flex flex-col sm:flex-row gap-2 pt-1">
                            <input
                              type="text"
                              value={disputeNoteById[d.id] || ''}
                              onChange={(e) => setDisputeNoteById((prev) => ({ ...prev, [d.id]: e.target.value }))}
                              placeholder="Mandatory review / resolution note..."
                              className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                            />
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={busyAction === `dispute-${d.id}`}
                                onClick={() => void handleResolveDispute(d.id, 'UNDER_REVIEW')}
                                className="px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 font-semibold"
                              >
                                Under Review
                              </button>
                              <button
                                type="button"
                                disabled={busyAction === `dispute-${d.id}`}
                                onClick={() => void handleResolveDispute(d.id, 'RESOLVED')}
                                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                              >
                                Resolve
                              </button>
                              <button
                                type="button"
                                disabled={busyAction === `dispute-${d.id}`}
                                onClick={() => void handleResolveDispute(d.id, 'REJECTED')}
                                className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold"
                              >
                                Reject
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* PAYMENT TRANSACTIONS */}
          {section === 'transactions' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#0A1628]">Payment Gateway Transactions, Refunds &amp; PDF Receipts</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Inspect HMAC-verified payment gateway callbacks, process verified refunds or reversals, and dispatch official PDF receipts.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSection('repayments')}
                  className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-[#2563EB]"
                >
                  Open Schedule Manager &rarr;
                </button>
              </div>

              {/* Gateway Payment Transactions with Refund / Reversal */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="font-display text-sm font-bold text-[#0A1628]">
                    Gateway &amp; Webhook Transactions ({(data?.paymentTransactions || []).length})
                  </h3>
                  <span className="text-[11px] text-slate-500">
                    Refunds &amp; reversals automatically restore balance and recalculate FCCS
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Transaction Ref</th>
                        <th className="py-3 px-4">Borrower / Loan</th>
                        <th className="py-3 px-4">Amount</th>
                        <th className="py-3 px-4">Gateway / Mode</th>
                        <th className="py-3 px-4">HMAC Webhook</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4 text-right">Refund / Reverse</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {(data?.paymentTransactions || []).length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-6 text-center text-slate-500">
                            No payment gateway transactions initiated yet.
                          </td>
                        </tr>
                      ) : (
                        (data?.paymentTransactions || []).map((tx) => (
                          <tr key={tx.id}>
                            <td className="py-3 px-4 font-mono">
                              <div className="font-bold text-[#0A1628]">{tx.transactionRef}</div>
                              <div className="text-[10px] text-slate-400">{tx.initiatedAt.slice(0, 19).replace('T', ' ')}</div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-semibold text-slate-900">{tx.borrowerName || tx.borrowerId}</div>
                              <div className="font-mono text-[11px] text-slate-500">{tx.loanId}</div>
                            </td>
                            <td className="py-3 px-4 font-mono font-bold tabular-nums">{formatInr(tx.amount)}</td>
                            <td className="py-3 px-4">
                              <div className="text-slate-700">{tx.paymentMethod}</div>
                              <div className="font-mono text-[10px] text-slate-500">{tx.gatewayProvider} · {tx.gatewayMode}</div>
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px]">
                              {tx.webhookVerified ? (
                                <span className="text-emerald-700 font-semibold">HMAC Verified</span>
                              ) : (
                                <span className="text-slate-400">Pending</span>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(tx.status)}`}>
                                {tx.status}
                              </span>
                              {(tx.failureReason || tx.refundReason) && (
                                <div className="text-[10px] text-slate-500 max-w-[180px] truncate mt-0.5">
                                  {tx.refundReason || tx.failureReason}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              {tx.status === 'VERIFIED_PAID' ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setTxActionModal({ tx, mode: 'refund' });
                                      setTxActionReason('');
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-purple-200 bg-purple-50 hover:bg-purple-100 text-purple-800 text-[11px] font-semibold"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    <span>Refund</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setTxActionModal({ tx, mode: 'reverse' });
                                      setTxActionReason('');
                                    }}
                                    className="px-2.5 py-1 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-[11px] font-semibold"
                                  >
                                    Reverse
                                  </button>
                                </div>
                              ) : (
                                <span className="text-[11px] text-slate-400">—</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200">
                  <h3 className="font-display text-sm font-bold text-[#0A1628]">
                    Append-Only Repayment Ledger &amp; PDF Receipts ({(data?.repayments || []).length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Tx / Receipt</th>
                        <th className="py-3 px-4">Borrower / Loan</th>
                        <th className="py-3 px-4">Paid / Balance</th>
                        <th className="py-3 px-4">Method &amp; Status</th>
                        <th className="py-3 px-4">Verification</th>
                        <th className="py-3 px-4 text-right">Receipt &amp; Dispatch</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {(data?.repayments || []).length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-slate-500">No repayment transactions recorded yet.</td>
                        </tr>
                      ) : (
                        (data?.repayments || []).map((r) => {
                          const rcpt = r.receipt_id ? receiptByRepaymentId.get(r.receipt_id) : receiptByRepaymentId.get(r.id);
                          const receiptKey = r.receipt_id || rcpt?.id;
                          const receiptNum = r.receipt_number || rcpt?.receipt_number;
                          const isSuccess = (r.status || 'SUCCESS') === 'SUCCESS';
                          return (
                            <tr key={r.id}>
                              <td className="py-3 px-4 font-mono">
                                <div className="font-bold text-[#0A1628]">{r.id}</div>
                                <div className="text-[11px] text-[#2563EB]">{receiptNum || 'No receipt'}</div>
                                <div className="text-[10px] text-slate-400">{r.created_at.slice(0, 19).replace('T', ' ')}</div>
                              </td>
                              <td className="py-3 px-4">
                                <div className="font-semibold text-slate-900">{r.borrower_name || r.borrower_id}</div>
                                <div className="font-mono text-[11px] text-slate-500">{r.loan_id}</div>
                              </td>
                              <td className="py-3 px-4 font-mono tabular-nums">
                                <div className={isSuccess ? 'text-emerald-700 font-bold' : 'text-red-700 font-bold'}>{formatInr(r.amount)}</div>
                                <div className="text-[11px] text-slate-500">Bal: {formatInr(r.remaining_balance)}</div>
                              </td>
                              <td className="py-3 px-4">
                                <div className="text-[11px] text-slate-700">{r.payment_method || 'Simulated'}</div>
                                <span className={`inline-block mt-1 px-2 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(r.status || 'SUCCESS')}`}>
                                  {r.status || 'SUCCESS'}
                                </span>
                              </td>
                              <td className="py-3 px-4">
                                {r.verified_by ? (
                                  <span className="px-2 py-0.5 rounded border text-[10px] font-semibold bg-emerald-50 text-emerald-800 border-emerald-200">
                                    Verified
                                  </span>
                                ) : isSuccess ? (
                                  <button
                                    type="button"
                                    disabled={busyAction === `verify-rep-${r.id}`}
                                    onClick={() => void handleVerifyRepayment(r.id)}
                                    className="px-2.5 py-1 rounded bg-[#0A1628] hover:bg-[#2563EB] text-white text-[11px] font-semibold"
                                  >
                                    Verify Payment
                                  </button>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right">
                                {isSuccess && receiptKey ? (
                                  <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => void openDocumentBlob(`/api/receipts/${encodeURIComponent(receiptKey)}/pdf`, `${receiptNum || r.id}.pdf`)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold"
                                    >
                                      <Receipt className="w-3 h-3 text-[#2563EB]" />
                                      <span>View</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void downloadProtectedFile(`/api/receipts/${encodeURIComponent(receiptKey)}/pdf?download=1`, `${receiptNum || r.id}.pdf`)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold"
                                    >
                                      <Download className="w-3 h-3" />
                                      <span>PDF</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleSendReceiptChannel(receiptKey, 'email')}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-blue-200 bg-blue-50 text-[#1D4ED8] text-[11px] font-semibold"
                                    >
                                      <Mail className="w-3 h-3" />
                                      <span>Email</span>
                                    </button>
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-slate-400">No bill issued</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* NOTIFICATION MANAGEMENT */}
          {section === 'notifications' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#0A1628]">Notification Management &amp; Delivery Logs</h2>
                    <p className="text-xs text-slate-500">
                      Monitor automated 3-day repayment reminders, Gmail SMTP email gateway configuration, and borrower notification delivery logs.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busyAction === 'process-due'}
                    onClick={() => void handleRunDueReminders()}
                    className="px-3.5 py-2 rounded-lg bg-[#0A1628] hover:bg-[#2563EB] text-white text-xs font-semibold"
                  >
                    {busyAction === 'process-due' ? 'Running...' : 'Run 3-Day Reminder Sweep'}
                  </button>
                </div>

                {data?.providerStatus && (
                  <div className="grid grid-cols-1 gap-3 text-xs">
                    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                      <div className="flex items-center gap-2 font-semibold text-[#0A1628]">
                        <Mail className="w-4 h-4 text-[#2563EB]" />
                        <span>Email Gateway (Gmail SMTP):</span>
                        <span className={`px-1.5 py-0.5 rounded border text-[10px] ${statusBadgeClass(data.providerStatus.emailConfigured ? 'SENT' : 'NOT_CONFIGURED')}`}>
                          {data.providerStatus.emailConfigured ? data.providerStatus.emailProvider.toUpperCase() : 'Not Configured'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 mt-1">{data.providerStatus.emailStatusMessage}</p>
                    </div>
                  </div>
                )}

                <div className="divide-y divide-slate-100">
                  {(data?.notifications || []).length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-500">No operator notifications recorded.</div>
                  ) : (
                    (data?.notifications || []).map((n) => (
                      <div key={n.id} className="py-3 flex items-start justify-between gap-4 text-xs">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-[#0A1628]">{n.title}</span>
                            <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${n.read ? 'bg-slate-100 text-slate-600 border-slate-200' : 'bg-blue-50 text-[#1D4ED8] border-blue-200'}`}>
                              {n.read ? 'Read' : 'Unread'}
                            </span>
                          </div>
                          <div className="text-slate-600 mt-0.5">{n.message}</div>
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                            {n.created_at.slice(0, 19).replace('T', ' ')}
                            {n.channel_summary ? ` · ${n.channel_summary}` : ''}
                          </div>
                        </div>
                        {!n.read && (
                          <button
                            type="button"
                            onClick={() => void handleMarkNotificationRead(n.id)}
                            className="px-2.5 py-1 rounded border border-slate-200 text-[11px] font-semibold hover:bg-slate-50 shrink-0"
                          >
                            Mark Read
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200">
                  <h3 className="font-display text-sm font-bold text-[#0A1628]">Multi-Channel Delivery Audit Logs</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Trigger</th>
                        <th className="py-3 px-4">Channel</th>
                        <th className="py-3 px-4">Recipient</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Detail</th>
                        <th className="py-3 px-4">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {(data?.notificationDeliveryLogs || []).length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-slate-500">No delivery logs recorded yet.</td>
                        </tr>
                      ) : (
                        (data?.notificationDeliveryLogs || []).map((log) => (
                          <tr key={log.id}>
                            <td className="py-3 px-4 font-mono font-semibold text-[#0A1628]">{log.trigger_type}</td>
                            <td className="py-3 px-4 font-mono">{log.channel}</td>
                            <td className="py-3 px-4 text-[11px] text-slate-700">{log.recipient || '—'}</td>
                            <td className="py-3 px-4">
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(log.status)}`}>
                                {log.status}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-[11px] text-slate-600 max-w-[300px] truncate">{log.error_message || log.payload_summary}</td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-500">{log.created_at.slice(0, 19).replace('T', ' ')}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* BLOCKCHAIN EXPLORER */}
          {section === 'blockchain' && data && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#0A1628]">Blockchain Explorer</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Chain Integrity:{' '}
                    <strong className={data.verification.valid ? 'text-emerald-700' : 'text-red-700'}>
                      {data.verification.valid ? 'VERIFIED INTACT' : 'MISMATCH DETECTED'}
                    </strong>{' '}
                    · {data.verification.checkedBlocks} blocks · Head {data.verification.headHash.slice(0, 18)}...
                  </p>
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Block #</th>
                        <th className="py-3 px-4">Tx ID</th>
                        <th className="py-3 px-4">Loan ID</th>
                        <th className="py-3 px-4">Event</th>
                        <th className="py-3 px-4">Current Hash</th>
                        <th className="py-3 px-4">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs font-mono">
                      {filteredBlocks.map((b) => (
                        <tr key={b.txId}>
                          <td className="py-3 px-4 font-bold">#{b.blockIndex}</td>
                          <td className="py-3 px-4 text-[#2563EB]">{b.txId}</td>
                          <td className="py-3 px-4">{b.loanId}</td>
                          <td className="py-3 px-4 font-sans font-semibold text-slate-800">{b.eventType}</td>
                          <td className="py-3 px-4 text-[11px] text-slate-600 max-w-[200px] truncate">{b.currentHash}</td>
                          <td className="py-3 px-4 text-[11px] text-slate-500">{b.timestamp.slice(0, 19).replace('T', ' ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* SMART CONTRACT ACTIVITY */}
          {section === 'smart-contract' && data && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#0A1628]">{data.contractArtifact.contractName}.sol Activity</h2>
                  <p className="text-xs font-mono text-slate-500 mt-0.5">
                    Address: {data.contractArtifact.contractAddress} · Solidity {data.contractArtifact.compilerVersion}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSolidity((v) => !v)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold hover:bg-slate-50"
                  >
                    {showSolidity ? 'Hide Solidity Source' : 'View Solidity Source'}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === 'suite'}
                    onClick={() => void handleRunContractSuite()}
                    className="px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold"
                  >
                    {busyAction === 'suite' ? 'Running 6-Rule Suite...' : 'Run Invariant Verification Suite'}
                  </button>
                </div>
              </div>

              {showSolidity && (
                <pre className="p-4 rounded-xl bg-[#0A1628] text-blue-100 text-[11px] font-mono overflow-x-auto max-h-80 border border-slate-800">
                  {data.contractArtifact.soliditySource}
                </pre>
              )}

              {suiteResults.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                  <h3 className="font-display text-sm font-bold text-[#0A1628]">Latest Invariant Suite Results</h3>
                  <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                    {suiteResults.map((r, i) => (
                      <div key={i} className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                        <div className="flex items-center justify-between font-mono font-semibold">
                          <span>{r.methodName}()</span>
                          <span className={r.status === 'SUCCESS' ? 'text-emerald-700' : 'text-red-700'}>{r.status}</span>
                        </div>
                        <div className="text-[11px] text-slate-600 mt-1">{r.revertReason || `Confirmed in block #${r.blockNumber}`}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Method</th>
                        <th className="py-3 px-4">Loan ID</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Tx Hash</th>
                        <th className="py-3 px-4">Gas</th>
                        <th className="py-3 px-4">Result / Revert</th>
                        <th className="py-3 px-4">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {data.contractExecutions.map((c, idx) => (
                        <tr key={c.id || idx}>
                          <td className="py-3 px-4 font-mono font-semibold">{c.method_name || c.methodName}()</td>
                          <td className="py-3 px-4 font-mono">{c.loan_id || c.loanId}</td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(c.status)}`}>
                              {c.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] max-w-[160px] truncate">{c.tx_hash || c.txHash}</td>
                          <td className="py-3 px-4 font-mono tabular-nums">{c.gas_used || c.gasUsed}</td>
                          <td className="py-3 px-4 text-slate-600">{c.revert_reason || c.revertReason || 'Executed cleanly'}</td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-500">{String(c.timestamp).slice(0, 19).replace('T', ' ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* REPORTS & ANALYTICS */}
          {section === 'reports' && stats && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <BarChart3 className="w-5 h-5 text-[#2563EB] shrink-0 mt-0.5" />
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#0A1628]">Reports &amp; Portfolio Analytics</h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Real-time SQLite disbursement volumes, repayment recovery metrics, AI risk splits, and CSV/JSON exports.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void downloadProtectedFile('/api/lender/reports/export?format=csv', 'fintrust-lender-portfolio.csv')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-800"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export Portfolio CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void downloadProtectedFile('/api/lender/reports/export?format=json', 'fintrust-lender-portfolio.json')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0A1628] hover:bg-[#2563EB] text-white text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export JSON Report</span>
                  </button>
                </div>
              </div>

              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-xs text-slate-500">Approval Rate</div>
                  <div className="font-mono text-2xl font-bold text-[#0A1628] mt-1 tabular-nums">
                    {stats.totalApplications > 0
                      ? `${Math.round((stats.approvedApplications / stats.totalApplications) * 100)}%`
                      : '0%'}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-xs text-slate-500">Disbursed Capital</div>
                  <div className="font-mono text-2xl font-bold text-[#2563EB] mt-1 tabular-nums">{formatInr(stats.totalDisbursedAmount)}</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-xs text-slate-500">Collected Repayments</div>
                  <div className="font-mono text-2xl font-bold text-emerald-700 mt-1 tabular-nums">{formatInr(stats.totalRepaidAmount)}</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-xs text-slate-500">Collection Recovery</div>
                  <div className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                    {stats.totalDisbursedAmount > 0
                      ? `${Math.round((stats.totalRepaidAmount / stats.totalDisbursedAmount) * 100)}%`
                      : '0%'}
                  </div>
                </div>
              </div>

              <div className="grid lg:grid-cols-2 gap-6">
                <div className="bg-white border border-slate-200 rounded-xl p-5 min-w-0">
                  <h3 className="font-display text-sm font-bold text-[#0A1628] mb-3">Loan Volume by Status (INR)</h3>
                  <div className="h-64 min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={statusChartData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis dataKey="status" tick={{ fontSize: 11 }} />
                        <YAxis tick={{ fontSize: 11 }} />
                        <Tooltip formatter={(val: any) => formatInr(Number(val))} />
                        <Bar dataKey="amount" name="Principal INR" fill="#0A1628" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-5 min-w-0">
                  <h3 className="font-display text-sm font-bold text-[#0A1628] mb-3">AI Credit Risk Tier Allocation</h3>
                  <div className="h-64 min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={riskChartData} dataKey="count" nameKey="name" cx="50%" cy="50%" innerRadius={50} outerRadius={80} paddingAngle={3}>
                          {riskChartData.map((entry) => (
                            <Cell key={entry.name} fill={entry.fill} />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* SETTINGS */}
          {section === 'settings' && (
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 max-w-2xl">
              <h2 className="font-display text-lg font-bold text-[#0A1628]">Lender / Admin Desk Settings</h2>
              <div className="grid sm:grid-cols-2 gap-4 text-xs">
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Authenticated Operator</div>
                  <div className="font-semibold text-slate-900 mt-1">{user?.fullName}</div>
                </div>
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Email</div>
                  <div className="font-semibold text-slate-900 mt-1">{user?.email}</div>
                </div>
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 sm:col-span-2">
                  <div className="text-slate-500">Decentralized Identifier (DID)</div>
                  <div className="font-mono text-slate-900 mt-1 break-all">{user?.did}</div>
                </div>
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 sm:col-span-2">
                  <div className="text-slate-500">Signing Wallet Address</div>
                  <div className="font-mono text-slate-900 mt-1 break-all">{user?.walletAddress}</div>
                </div>
              </div>
              <p className="text-xs text-slate-500">
                Role permissions are enforced via HTTP-only signed session cookies validated against SQLite user records on every request.
              </p>
            </div>
          )}
        </div>
      )}

      {/* LOAN INSPECTION & DECISION MODAL */}
      {selectedLoan && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={closeLoanInspector}
        >
          <div
            className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-[#0A1628] text-white flex items-center justify-between">
              <div>
                <div className="font-mono text-xs text-blue-300">{selectedLoan.id}</div>
                <h3 className="font-display text-lg font-bold">{selectedLoan.borrowerName} · {selectedLoan.purpose}</h3>
              </div>
              <button
                type="button"
                aria-label="Close loan details"
                onClick={closeLoanInspector}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
              <div className="grid sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Requested Amount</div>
                  <div className="font-mono text-base font-bold text-[#0A1628] mt-1 tabular-nums">{formatInr(selectedLoan.requestedAmount)}</div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Monthly Income / Debt</div>
                  <div className="font-mono font-bold text-slate-900 mt-1 tabular-nums">
                    {formatInr(selectedLoan.monthlyIncome)} / {formatInr(selectedLoan.existingMonthlyDebt)}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">AI Credit Risk</div>
                  <div className="mt-1">
                    <span className={`px-2 py-0.5 rounded border font-semibold ${statusBadgeClass(selectedLoan.riskCategory)}`}>
                      {selectedLoan.riskCategory}
                    </span>
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Current Status</div>
                  <div className="mt-1">
                    <span className={`px-2 py-0.5 rounded border font-semibold ${statusBadgeClass(selectedLoan.status)}`}>
                      {selectedLoan.status}
                    </span>
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-display font-bold text-sm text-[#0A1628]">AI Underwriting Explanation</div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-600">
                    <span>
                      Confidence:{' '}
                      <strong>
                        {Math.round(
                          (loanAssessment?.creditRiskAssessment?.modelConfidence ??
                            selectedLoan.riskPrediction.modelConfidence ??
                            Math.max(
                              selectedLoan.riskPrediction.probabilities.low,
                              selectedLoan.riskPrediction.probabilities.medium,
                              selectedLoan.riskPrediction.probabilities.high
                            )) * 100
                        )}
                        %
                      </strong>
                    </span>
                    <span>·</span>
                    <span>
                      Trees (L/M/H):{' '}
                      {selectedLoan.riskPrediction.treeVotes
                        ? `${selectedLoan.riskPrediction.treeVotes.low}/${selectedLoan.riskPrediction.treeVotes.medium}/${selectedLoan.riskPrediction.treeVotes.high}`
                        : `${selectedLoan.riskPrediction.treesVoted}`}
                    </span>
                  </div>
                </div>
                <p className="text-slate-700 leading-relaxed">{selectedLoan.riskPrediction.explanation}</p>
                <div className="grid sm:grid-cols-3 gap-2 pt-1">
                  {selectedLoan.riskPrediction.featureImpacts.slice(0, 3).map((f) => (
                    <div key={f.feature} className="p-2 bg-white rounded border border-slate-200">
                      <div className="font-semibold">{f.label}: {f.valueDisplay}</div>
                      <div className="text-[11px] text-slate-500">{f.note}</div>
                    </div>
                  ))}
                </div>
                {loanAssessment?.advisoryNotification && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">{t('lender.advisoryDelivered')}</span>
                    <span className="font-mono text-[11px]">
                      Lang: {String(loanAssessment.advisoryNotification.languageCode || (loanAssessment.advisoryNotification as any).language_code || 'en').toUpperCase()} · Email:{' '}
                      {loanAssessment.advisoryNotification.emailStatus || (loanAssessment.advisoryNotification as any).email_status}
                    </span>
                  </div>
                )}
              </div>

              {selectedLoanDetails && (
                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="p-4 rounded-xl border border-slate-200 space-y-2">
                    <div className="font-display font-bold text-sm text-[#0A1628]">
                      Uploaded Verification Documents ({(selectedLoanDetails.verificationDocuments || []).length})
                    </div>
                    {(selectedLoanDetails.verificationDocuments || []).map((d: StoredDocumentRecord) => (
                      <div key={d.id} className="flex items-center justify-between py-1 border-b border-slate-100 last:border-0">
                        <span className="truncate max-w-[200px]">{d.doc_type}</span>
                        <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(d.status)}`}>
                          {d.status}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="p-4 rounded-xl border border-slate-200 space-y-2">
                    <div className="font-display font-bold text-sm text-[#0A1628]">Borrower Signature</div>
                    {selectedLoanDetails.borrowerSignature ? (
                      <>
                        <AuthenticatedSignaturePreview
                          userId={selectedLoan.borrowerId}
                          token={token}
                          version={selectedLoanDetails.borrowerSignature.uploadedAt}
                          alt="Borrower signature"
                        />
                        <div className="text-[11px] text-slate-600">
                          Status: <strong>{selectedLoanDetails.borrowerSignature.status}</strong>
                        </div>
                      </>
                    ) : (
                      <div className="text-amber-700 bg-amber-50 border border-amber-200 rounded p-3">No borrower signature uploaded yet.</div>
                    )}
                  </div>
                </div>
              )}

              {/* Credit Assessment & Verified Repayment History Panel */}
              {loanAssessment ? (
                <div className="p-4 rounded-xl border border-teal-200 bg-teal-50/40 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Gauge className="w-4 h-4 text-teal-700" />
                      <span className="font-display font-bold text-sm text-[#0A1628]">
                        Borrower Credit Assessment — FinChain Credit Score (FCCS)
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(loanAssessment.assessment.eligibilityRecommendation)}`}>
                        {loanAssessment.assessment.eligibilityRecommendation.replace(/_/g, ' ')}
                      </span>
                      <span className="px-2 py-0.5 rounded border border-slate-200 bg-white font-mono text-[11px] text-slate-700">
                        Suggested APR: {loanAssessment.assessment.suggestedInterestRate}%
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <div className="text-[11px] text-slate-500">FCCS Score</div>
                      <div className="font-mono text-base font-bold text-[#0A1628] tabular-nums">
                        {loanAssessment.assessment.fccsScore}{' '}
                        <span className="text-[10px] font-sans text-teal-700">({loanAssessment.assessment.fccsCategory})</span>
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <div className="text-[11px] text-slate-500">On-Time Rate</div>
                      <div className="font-mono text-base font-bold text-teal-700 tabular-nums">
                        {loanAssessment.assessment.onTimeRate.toFixed(0)}%
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <div className="text-[11px] text-slate-500">Completed Loans</div>
                      <div className="font-mono text-base font-bold text-slate-900 tabular-nums">
                        {loanAssessment.assessment.completedLoans}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <div className="text-[11px] text-slate-500">Active Loans</div>
                      <div className="font-mono text-base font-bold text-blue-700 tabular-nums">
                        {loanAssessment.assessment.activeLoans}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <div className="text-[11px] text-slate-500">Outstanding Bal.</div>
                      <div className="font-mono text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                        {formatInr(loanAssessment.assessment.outstandingBalance)}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                      <div className="text-[11px] text-slate-500">Late / Missed</div>
                      <div
                        className={`font-mono text-base font-bold tabular-nums ${
                          loanAssessment.assessment.lateOrMissedCount > 0 ? 'text-red-600' : 'text-emerald-700'
                        }`}
                      >
                        {loanAssessment.assessment.lateOrMissedCount}
                      </div>
                    </div>
                  </div>

                  <div className="p-3 rounded-lg bg-white border border-slate-200 space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600">
                      <span>AI Credit Risk &amp; Eligibility Assessment ({loanAssessment.assessment.summarySource})</span>
                      <span className="text-slate-400 font-normal">Simulated FCCS — Decision Support Only</span>
                    </div>
                    <p className="text-xs text-slate-700 leading-relaxed">{loanAssessment.assessment.aiSummary}</p>
                  </div>

                  {loanAssessment.verifiedRepayments.length > 0 && (
                    <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1.5">
                      <div className="text-[11px] font-bold text-slate-800">
                        Verified Repayment History ({loanAssessment.verifiedRepayments.length})
                      </div>
                      <div className="divide-y divide-slate-100 max-h-32 overflow-y-auto">
                        {loanAssessment.verifiedRepayments.slice(0, 5).map((r) => (
                          <div key={r.id} className="py-1 flex items-center justify-between text-[11px]">
                            <span className="font-mono text-slate-700">
                              {r.loan_id} · {r.created_at.slice(0, 10)} ({r.payment_method || 'Gateway'})
                            </span>
                            <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                              {formatInr(r.amount)} · {r.status || 'SUCCESS'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 text-slate-500">
                  Loading borrower FCCS credit assessment &amp; repayment history...
                </div>
              )}

              {selectedLoan.status === 'Pending' && (
                <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/60 space-y-3">
                  <div className="p-2.5 rounded-lg bg-white border border-blue-200 text-xs text-slate-700 font-medium">
                    {t('lender.humanDecisionNote')}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-display font-bold text-sm text-[#0A1628]">
                      Lender Underwriting Decision (Final Authority Retained by Lender)
                    </label>
                    <span className="text-[11px] text-slate-600">
                      Approving automatically generates the borrower&apos;s amortization repayment schedule
                    </span>
                  </div>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Approved Interest Rate (% APR)
                      </label>
                      <input
                        type="number"
                        step="0.25"
                        min={4}
                        max={36}
                        value={approvalRate}
                        onChange={(e) => setApprovalRate(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Repayment Schedule Frequency
                      </label>
                      <select
                        value={approvalFreq}
                        onChange={(e) => setApprovalFreq(e.target.value as RepaymentFrequency)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs"
                      >
                        <option value="Monthly">Monthly EMI</option>
                        <option value="Bi-Weekly">Bi-Weekly Installments</option>
                        <option value="Quarterly">Quarterly Installments</option>
                      </select>
                    </div>
                  </div>
                  <textarea
                    rows={2}
                    value={decisionReason}
                    onChange={(e) => setDecisionReason(e.target.value)}
                    placeholder="State clear underwriting rationale (required for both approval and rejection)..."
                    className="w-full p-2.5 rounded-lg border border-slate-300 bg-white text-xs"
                  />
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={busyAction === `decision-${selectedLoan.id}`}
                      onClick={() => void handleLoanDecision(selectedLoan.id, 'Approved')}
                      className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                    >
                      Approve Loan &amp; Generate Schedule
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === `decision-${selectedLoan.id}`}
                      onClick={() => void handleLoanDecision(selectedLoan.id, 'Rejected')}
                      className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold"
                    >
                      Reject Application
                    </button>
                  </div>
                </div>
              )}

              {selectedLoan.status === 'Approved' && (
                <div className="flex flex-wrap items-center gap-3 p-4 rounded-xl border border-slate-200 bg-slate-50">
                  <button
                    type="button"
                    disabled={busyAction === `disburse-${selectedLoan.id}`}
                    onClick={() => void handleDisburse(selectedLoan.id)}
                    className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white font-semibold"
                  >
                    Disburse via Smart Contract
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === `pdf-${selectedLoan.id}`}
                    onClick={() => void handleGenerateAgreement(selectedLoan.id)}
                    className="px-4 py-2 rounded-lg bg-[#0A1628] hover:bg-slate-800 text-white font-semibold"
                  >
                    Generate Signed PDF Agreement (IPFS)
                  </button>
                </div>
              )}

              {selectedLoan.status === 'Disbursed' && (
                <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-slate-200 bg-slate-50">
                  <div className="font-mono text-xs text-slate-700">
                    Paid: <strong>{formatInr(selectedLoan.totalRepaid)}</strong> · Remaining:{' '}
                    <strong className="text-[#0A1628]">{formatInr(selectedLoan.outstandingBalance)}</strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      closeLoanInspector();
                      setSection('repayments');
                    }}
                    className="px-3.5 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white font-semibold"
                  >
                    Manage Repayments &amp; Schedules
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* BORROWER PROFILE INSPECTOR MODAL */}
      {selectedBorrower && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={closeBorrowerInspector}
        >
          <div
            className="bg-white border border-slate-200 rounded-xl max-w-3xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-[#0A1628] text-white flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg font-bold">{selectedBorrower.fullName}</h3>
                <div className="text-xs text-blue-300 font-mono">{selectedBorrower.did}</div>
              </div>
              <button type="button" onClick={closeBorrowerInspector} className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
              <div className="grid sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Employment &amp; Monthly Income</div>
                  <div className="font-semibold text-slate-900 mt-1">
                    {selectedBorrower.profile
                      ? `${selectedBorrower.profile.occupation} (${selectedBorrower.profile.employmentType}) · ${formatInr(
                          selectedBorrower.profile.monthlyIncome
                        )}/mo`
                      : 'Profile not completed yet'}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Identity &amp; KYC</div>
                  <div className="font-semibold text-slate-900 mt-1">
                    {selectedBorrower.identityStatus} · {selectedBorrower.identity?.demoAadhaarRef || 'No Demo ID'}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-teal-50/60 border border-teal-200">
                  <div className="text-teal-900">FinChain Credit Score (FCCS)</div>
                  <div className="font-mono font-bold text-slate-900 mt-1">
                    {selectedBorrower.creditScore
                      ? `${selectedBorrower.creditScore.score} (${selectedBorrower.creditScore.scoreCategory}) · ${selectedBorrower.creditScore.onTimeRate.toFixed(0)}% on-time`
                      : 'Not computed yet'}
                  </div>
                </div>
              </div>
              {selectedBorrower.signature && (
                <div className="p-3 rounded-lg border border-slate-200 space-y-2">
                  <div className="font-semibold text-slate-800">Uploaded Signature ({selectedBorrower.signature.status})</div>
                  <AuthenticatedSignaturePreview
                    userId={selectedBorrower.id}
                    token={token}
                    version={selectedBorrower.signature.uploadedAt}
                    alt="Borrower Signature"
                  />
                </div>
              )}
              <div>
                <div className="font-display font-bold text-sm text-[#0A1628] mb-2">Loan History ({selectedBorrower.loans.length})</div>
                {selectedBorrower.loans.length === 0 ? (
                  <div className="text-slate-500">No loan applications submitted yet.</div>
                ) : (
                  <div className="space-y-2">
                    {selectedBorrower.loans.map((l) => (
                      <div key={l.id} className="p-3 rounded-lg border border-slate-200 flex items-center justify-between">
                        <div>
                          <span className="font-mono font-bold">{l.id}</span> · {l.purpose} · {formatInr(l.requestedAmount)}
                        </div>
                        <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeClass(l.status)}`}>
                          {l.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* REFUND / REVERSAL REASON MODAL */}
      {txActionModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setTxActionModal(null)}
        >
          <form
            onSubmit={handleTxRefundOrReverse}
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 shadow-2xl text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#0A1628]">
                {txActionModal.mode === 'refund' ? 'Refund Verified Payment' : 'Reverse Payment Transaction'}
              </h3>
              <button type="button" onClick={() => setTxActionModal(null)} className="p-1 rounded hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-600 leading-relaxed">
              Transaction <strong className="font-mono text-[#0A1628]">{txActionModal.tx.transactionRef}</strong> (
              <strong className="font-mono">{formatInr(txActionModal.tx.amount)}</strong>) for{' '}
              <strong className="font-mono">{txActionModal.tx.loanId}</strong> will be marked{' '}
              <strong>{txActionModal.mode === 'refund' ? 'REFUNDED' : 'REVERSED'}</strong>, restoring the borrower&apos;s
              outstanding loan balance and recalculating their FinChain Credit Score (FCCS).
            </p>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Mandatory Audit Reason *
              </label>
              <textarea
                rows={3}
                required
                minLength={4}
                value={txActionReason}
                onChange={(e) => setTxActionReason(e.target.value)}
                placeholder="e.g. Duplicate bank debit / settlement chargeback dispute..."
                className="w-full p-2.5 rounded-lg border border-slate-300"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTxActionModal(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === `tx-${txActionModal.tx.id}`}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-semibold"
              >
                {busyAction === `tx-${txActionModal.tx.id}`
                  ? 'Processing...'
                  : txActionModal.mode === 'refund'
                    ? 'Confirm Refund'
                    : 'Confirm Reversal'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* DOCUMENT / PDF PREVIEW MODAL */}
      {previewBlob && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4" onClick={() => setPreviewBlob(null)}>
          <div className="bg-white rounded-xl max-w-4xl w-full h-[85vh] flex flex-col overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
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
    </LenderAdminLayout>
  );
}
