import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  Calendar,
  CheckCircle2,
  CreditCard,
  Download,
  FileCheck2,
  FileText,
  Gauge,
  Info,
  Lock,
  Mail,
  MessageSquare,
  Pencil,
  Receipt,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import { syncLoanApplicationToFirestore, syncRepaymentToFirestore } from '../lib/firebase';
import {
  ChannelDispatchResult,
  CreditScoreRecord,
  DetailedUserProfile,
  LoanRecord,
  NotificationProviderStatus,
  NotificationRecord,
  PaymentMandateRecord,
  PaymentReceiptRecord,
  PaymentTransactionRecord,
  RepaymentFrequency,
  RepaymentRecord,
  RepaymentScheduleRecord,
  StoredDocumentRecord,
} from '../types';
import { PhoneEmailVerificationCard } from '../components/PhoneEmailVerificationCard';
import { StatusCards } from '../components/StatusCards';
import { formatINR, LoanStatusLabel, RiskCategoryLabel } from '../components/StatusText';

export function BorrowerDashboardPage() {
  const { user, token, navigate, apiFetch, refreshUser, notify } = useAuth();
  const [loans, setLoans] = useState<LoanRecord[]>([]);
  const [repayments, setRepayments] = useState<RepaymentRecord[]>([]);
  const [schedules, setSchedules] = useState<RepaymentScheduleRecord[]>([]);
  const [receipts, setReceipts] = useState<PaymentReceiptRecord[]>([]);
  const [providerStatus, setProviderStatus] = useState<NotificationProviderStatus | null>(null);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [documents, setDocuments] = useState<StoredDocumentRecord[]>([]);
  const [creditScore, setCreditScore] = useState<CreditScoreRecord | null>(null);
  const [bureauConfigured, setBureauConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Pay Now modal state
  const [payModalLoan, setPayModalLoan] = useState<LoanRecord | null>(null);
  const [payModalSchedule, setPayModalSchedule] = useState<RepaymentScheduleRecord | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Simulated UPI / FinTrust Wallet');
  const [simulatePayFailure, setSimulatePayFailure] = useState(false);
  const [submittingPay, setSubmittingPay] = useState(false);
  const [payResult, setPayResult] = useState<{
    status: 'SUCCESS' | 'FAILED';
    message: string;
    receipt?: PaymentReceiptRecord | null;
    deliveries?: ChannelDispatchResult[];
    repaymentId?: string;
  } | null>(null);
  const [sendingReceiptId, setSendingReceiptId] = useState<string | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<{ url: string; name: string } | null>(null);

  // Pending loan edit state
  const [editingLoan, setEditingLoan] = useState<LoanRecord | null>(null);
  const [editPurpose, setEditPurpose] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [editTenure, setEditTenure] = useState('12');
  const [editDebt, setEditDebt] = useState('0');
  const [savingEdit, setSavingEdit] = useState(false);

  const loadDashboard = useCallback(
    async (silent = true) => {
      if (!silent) setRefreshing(true);
      try {
        const [loanRes, repRes, profRes, scoreRes] = await Promise.all([
          apiFetch<{ loans: LoanRecord[] }>('/api/loans'),
          apiFetch<{ repayments: RepaymentRecord[] }>('/api/repayments'),
          apiFetch<{
            notifications: NotificationRecord[];
            documents: StoredDocumentRecord[];
            repaymentSchedules?: RepaymentScheduleRecord[];
            paymentReceipts?: PaymentReceiptRecord[];
            providerStatus?: NotificationProviderStatus;
          }>('/api/profile'),
          apiFetch<{ creditScore: CreditScoreRecord; integrationStatus?: { bureauConfigured: boolean } }>('/api/credit-score').catch(() => null),
        ]);
        setLoans(loanRes.loans);
        setRepayments(repRes.repayments);
        setNotifications(profRes.notifications || []);
        setDocuments(profRes.documents || []);
        setSchedules(profRes.repaymentSchedules || []);
        setReceipts(profRes.paymentReceipts || []);
        if (profRes.providerStatus) setProviderStatus(profRes.providerStatus);
        if (scoreRes?.creditScore) {
          setCreditScore(scoreRes.creditScore);
          setBureauConfigured(Boolean(scoreRes.integrationStatus?.bureauConfigured ?? scoreRes.creditScore.bureauIntegrated));
        }
        if (!silent) {
          await refreshUser();
        }
      } catch (err: any) {
        if (!silent) {
          notify('error', err.message || 'Failed to load borrower dashboard.');
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [apiFetch, notify, refreshUser]
  );

  useEffect(() => {
    void loadDashboard(false);
    const intervalId = window.setInterval(() => {
      void loadDashboard(true);
    }, 8000);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadDashboard(true);
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [loadDashboard]);

  function startEditingLoan(loan: LoanRecord) {
    setEditingLoan(loan);
    setEditPurpose(loan.purpose);
    setEditAmount(String(loan.requestedAmount));
    setEditTenure(String(loan.loanTenureMonths));
    setEditDebt(String(loan.existingMonthlyDebt));
  }

  async function handleSaveLoanEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingLoan) return;
    setSavingEdit(true);
    try {
      const res = await apiFetch<{ loan: LoanRecord }>(`/api/loans/${editingLoan.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          purpose: editPurpose.trim(),
          requestedAmount: Number(editAmount),
          loanTenureMonths: Number(editTenure),
          existingMonthlyDebt: Number(editDebt),
        }),
      });
      setEditingLoan(null);
      await loadDashboard(true);
      notify(
        'success',
        `Updated Pending loan ${res.loan.id}. Re-scored AI risk: ${res.loan.riskCategory} and synced to lender queue.`
      );
    } catch (err: any) {
      notify('error', err.message || 'Failed to update loan application.');
    } finally {
      setSavingEdit(false);
    }
  }

  async function markNotificationRead(id: string) {
    try {
      await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: 1 } : n)));
    } catch {
      // ignore
    }
  }

  async function downloadAgreement(cid: string, loanId: string) {
    try {
      const res = await fetch(`/api/ipfs/retrieve/${cid}`, {
        headers: { Authorization: `Bearer ${token}` },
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
      notify('success', `Downloaded agreement ${loanId}-agreement.pdf from IPFS.`);
    } catch (err: any) {
      notify('error', err.message);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (receiptPreview) setReceiptPreview(null);
      else if (payModalLoan) setPayModalLoan(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [receiptPreview, payModalLoan]);

  useEffect(() => {
    return () => {
      if (receiptPreview?.url) URL.revokeObjectURL(receiptPreview.url);
    };
  }, [receiptPreview]);

  function openPayNowModal(loan: LoanRecord, schedule?: RepaymentScheduleRecord | null) {
    const nextSch =
      schedule ||
      schedules.find((s) => s.loan_id === loan.id && s.status !== 'Paid' && s.status !== 'Cancelled') ||
      null;
    const defaultAmt = nextSch
      ? Math.min(Math.round(nextSch.amount), Math.round(loan.outstandingBalance))
      : Math.min(Math.round(loan.riskPrediction?.proposedEmi || 5000), Math.round(loan.outstandingBalance));
    setPayModalLoan(loan);
    setPayModalSchedule(nextSch);
    setPayAmount(String(Math.max(1, defaultAmt)));
    setPayMethod('Simulated UPI / FinTrust Wallet');
    setSimulatePayFailure(false);
    setPayResult(null);
  }

  async function handleConfirmPayNow(e: React.FormEvent) {
    e.preventDefault();
    if (!payModalLoan || !user) return;
    const amountNum = Math.round(Number(payAmount));
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      notify('error', 'Please enter a valid positive repayment amount.');
      return;
    }
    setSubmittingPay(true);
    try {
      const res = await apiFetch<{
        loan: LoanRecord;
        repayment: RepaymentRecord;
        receipt?: PaymentReceiptRecord;
        deliveries?: ChannelDispatchResult[];
      }>(`/api/loans/${encodeURIComponent(payModalLoan.id)}/repay`, {
        method: 'POST',
        body: JSON.stringify({
          amount: amountNum,
          paymentMethod: payMethod,
          scheduleId: payModalSchedule?.id || null,
          idempotencyKey: `borrower-${payModalLoan.id}-${Date.now()}`,
          simulateFailure: simulatePayFailure,
        }),
      });

      void syncRepaymentToFirestore({
        id: res.repayment.id,
        loanId: payModalLoan.id,
        borrowerId: user.id,
        amount: res.repayment.amount,
        remainingBalance: res.repayment.remaining_balance,
        contractTxHash: res.repayment.contract_tx_hash,
        createdAt: res.repayment.created_at,
      });

      setPayModalLoan(res.loan);
      setPayResult({
        status: 'SUCCESS',
        message: `Payment of ${formatINR(amountNum)} succeeded! Remaining balance: ${formatINR(res.loan.outstandingBalance)}.`,
        receipt: res.receipt || null,
        deliveries: res.deliveries || [],
        repaymentId: res.repayment.id,
      });
      notify('success', `Payment confirmed (${res.receipt?.receipt_number || res.repayment.id}).`);
      await loadDashboard(true);
    } catch (err: any) {
      setPayResult({
        status: 'FAILED',
        message: err.message || 'Payment failed or was reverted by smart contract.',
        receipt: null,
      });
      notify('error', err.message || 'Payment failed.');
      await loadDashboard(true);
    } finally {
      setSubmittingPay(false);
    }
  }

  async function viewReceiptPdf(receiptKey: string, filename: string) {
    try {
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`/api/receipts/${encodeURIComponent(receiptKey)}/pdf`, {
        headers,
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Unable to load receipt PDF.');
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      setReceiptPreview({ url: objUrl, name: filename });
    } catch (err: any) {
      notify('error', err.message || 'Failed to preview receipt PDF.');
    }
  }

  async function downloadReceiptPdf(receiptKey: string, filename: string) {
    try {
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`/api/receipts/${encodeURIComponent(receiptKey)}/pdf?download=1`, {
        headers,
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Unable to download receipt PDF.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (err: any) {
      notify('error', err.message || 'Failed to download receipt PDF.');
    }
  }

  async function sendReceiptToChannel(receiptKey: string, channel: 'email') {
    setSendingReceiptId(`${receiptKey}-${channel}`);
    try {
      const res = await apiFetch<{ deliveries: ChannelDispatchResult[] }>(
        `/api/receipts/${encodeURIComponent(receiptKey)}/send`,
        {
          method: 'POST',
          body: JSON.stringify({ channel }),
        }
      );
      const entry = res.deliveries[0];
      if (entry?.status === 'SENT') {
        notify('success', `Receipt sent via ${entry.channel} to ${entry.recipient}.`);
      } else {
        notify('info', `${entry?.channel || channel.toUpperCase()} status: ${entry?.status} — ${entry?.errorMessage || ''}`);
      }
    } catch (err: any) {
      notify('error', err.message || `Failed to send receipt via ${channel.toUpperCase()}.`);
    } finally {
      setSendingReceiptId(null);
    }
  }

  const primaryLoan = loans[0] || null;
  const activeDisbursedLoan = loans.find((l) => l.status === 'Disbursed' && l.outstandingBalance > 0) || null;
  const nextOpenSchedule =
    schedules.find((s) => s.status !== 'Paid' && s.status !== 'Cancelled') || null;
  const totalLoanAmount = loans.reduce((sum, l) => sum + l.requestedAmount, 0);
  const totalOutstanding = loans
    .filter((l) => l.status === 'Disbursed' || l.status === 'Approved')
    .reduce((sum, l) => sum + l.outstandingBalance, 0);
  const upcomingEmi =
    nextOpenSchedule?.amount ||
    activeDisbursedLoan?.riskPrediction?.proposedEmi ||
    primaryLoan?.riskPrediction?.proposedEmi ||
    0;

  const chartData = loans.map((l) => ({
    loanId: l.id,
    Principal: l.requestedAmount,
    Repaid: l.totalRepaid,
    Outstanding: l.outstandingBalance,
  }));

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-900">
            Welcome, {user?.fullName}
          </h2>
          <p className="text-sm text-slate-500 mt-0.5 font-mono">
            DID: {user?.did}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadDashboard(false)}
            className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Syncing...' : 'Refresh'}</span>
          </button>
          {user?.profileStatus !== 'COMPLETED' && (
            <button
              type="button"
              onClick={() => navigate('profile-wizard')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <UserCheck className="w-4 h-4" />
              <span>Complete Your Profile</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('loan-apply')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors whitespace-nowrap"
          >
            <FileText className="w-4 h-4" />
            <span>Apply for Loan</span>
          </button>
          {loans.some((l) => l.status === 'Disbursed') && (
            <button
              type="button"
              onClick={() => navigate('repay')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0A1628] hover:bg-slate-800 text-white text-sm font-semibold transition-colors whitespace-nowrap"
            >
              <CreditCard className="w-4 h-4" />
              <span>Make Repayment</span>
            </button>
          )}
        </div>
      </div>

      {/* 4 Required Onboarding & Verification Status Cards */}
      {user && <StatusCards user={user} onNavigate={(r) => navigate(r)} />}

      {/* Financial KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Total Loan Amount</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-2 tabular-nums">
            {formatINR(totalLoanAmount)}
          </p>
          <p className="text-xs text-slate-400 mt-1">{loans.length} application(s)</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Application Status</p>
          <div className="mt-3">
            {primaryLoan ? (
              <LoanStatusLabel status={primaryLoan.status} />
            ) : (
              <span className="text-sm font-medium text-slate-500">No Applications</span>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-2 font-mono">
            {primaryLoan ? primaryLoan.id : 'Ready after verification'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">AI Risk Category</p>
          <div className="mt-3">
            {primaryLoan ? (
              <RiskCategoryLabel risk={primaryLoan.riskCategory} />
            ) : (
              <span className="text-sm font-medium text-slate-500">Not Scored</span>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-2">Random Forest v1</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Outstanding Balance</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-2 tabular-nums">
            {formatINR(totalOutstanding)}
          </p>
          <p className="text-xs text-slate-400 mt-1">Smart contract tracked</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Upcoming Repayment</p>
          <p className="font-mono text-2xl font-semibold text-blue-600 mt-2 tabular-nums">
            {formatINR(upcomingEmi)}
          </p>
          <p className="text-xs text-slate-400 mt-1">
            {nextOpenSchedule
              ? `Due ${nextOpenSchedule.due_date} (Reminder ${nextOpenSchedule.reminder_date})`
              : 'Estimated monthly EMI'}
          </p>
        </div>
      </div>

      {/* Automated FinChain Credit Score (FCCS) Summary Widget */}
      {creditScore && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-xl bg-[#0A1628] text-teal-300 flex items-center justify-center shrink-0">
                <Gauge className="w-5 h-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-base font-bold text-slate-900">
                    FinChain Credit Score (FCCS)
                  </h3>
                  <span className="px-2 py-0.5 rounded border border-teal-200 bg-teal-50 text-teal-800 text-[11px] font-semibold">
                    {creditScore.scoreCategory}
                  </span>
                  <span className="px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-600 text-[11px] font-medium">
                    {bureauConfigured ? 'Bureau Connected' : 'Simulated Engine · Not Official CIBIL'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Automatically computed from verified KYC, repayment timeliness, utilization, and loan completion records (read-only).
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => navigate('borrower-credit-score')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0A1628] hover:bg-blue-700 text-white text-xs font-semibold transition-colors"
              >
                <span>Score History &amp; Breakdown</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => navigate('borrower-credit-score')}
                className="px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
              >
                Raise Dispute
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-2 border-t border-slate-100 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500">Current FCCS</div>
              <div className="font-mono text-xl font-bold text-[#0A1628] mt-1 tabular-nums">
                {creditScore.score}{' '}
                <span
                  className={`text-xs font-semibold ${
                    creditScore.scoreDelta >= 0 ? 'text-teal-700' : 'text-red-600'
                  }`}
                >
                  ({creditScore.scoreDelta >= 0 ? `+${creditScore.scoreDelta}` : creditScore.scoreDelta})
                </span>
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500">On-Time Payments</div>
              <div className="font-mono text-xl font-bold text-teal-700 mt-1 tabular-nums">
                {creditScore.onTimeRate.toFixed(0)}%
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500">Completed Loans</div>
              <div className="font-mono text-xl font-bold text-slate-900 mt-1 tabular-nums">
                {creditScore.completedLoans}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500">Active Loans</div>
              <div className="font-mono text-xl font-bold text-blue-700 mt-1 tabular-nums">
                {creditScore.activeLoans}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500">Next Upcoming EMI</div>
              <div className="font-mono text-base font-bold text-purple-700 mt-1.5 tabular-nums">
                {formatINR(creditScore.upcomingEmiAmount)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500">Overdue Items</div>
              <div
                className={`font-mono text-xl font-bold mt-1 tabular-nums ${
                  creditScore.overdueCount > 0 ? 'text-red-600' : 'text-emerald-700'
                }`}
              >
                {creditScore.overdueCount}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Active Loan Repayment Summary + Visible Pay Now Section */}
      {activeDisbursedLoan && (
        <div className="bg-white border border-blue-200 rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                {activeDisbursedLoan.id}
              </span>
              <h3 className="font-display text-base font-bold text-slate-900">
                Active Loan Repayment Summary
              </h3>
              {nextOpenSchedule?.status === 'Overdue' && (
                <span className="px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-xs font-semibold">
                  Overdue
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 text-xs pt-1">
              <div>
                <div className="text-slate-500">Approved Amount</div>
                <div className="font-mono font-bold text-slate-900 mt-0.5">
                  {formatINR(activeDisbursedLoan.requestedAmount)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Scheduled Repayment</div>
                <div className="font-mono font-bold text-blue-700 mt-0.5">
                  {formatINR(nextOpenSchedule?.amount || upcomingEmi)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Next Due Date</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">
                  {nextOpenSchedule?.due_date || 'Pending Schedule'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Total Amount Paid</div>
                <div className="font-mono font-bold text-emerald-700 mt-0.5">
                  {formatINR(activeDisbursedLoan.totalRepaid)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Remaining Balance</div>
                <div className="font-mono font-bold text-slate-900 mt-0.5">
                  {formatINR(activeDisbursedLoan.outstandingBalance)}
                </div>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => openPayNowModal(activeDisbursedLoan, nextOpenSchedule)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors shadow-sm"
            >
              <CreditCard className="w-4 h-4" />
              <span>Pay Now</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('repay')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
            >
              <span>Schedule &amp; History</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Notifications Inbox */}
      {notifications.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
              <Bell className="w-4 h-4 text-blue-600" />
              <span>Account Notifications</span>
            </h3>
            <span className="text-xs font-mono text-slate-500">
              {notifications.filter((n) => !n.read).length} unread
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {notifications.slice(0, 8).map((n) => (
              <div key={n.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`font-semibold ${n.read ? 'text-slate-600' : 'text-slate-900'}`}>
                      {n.title}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                        n.read
                          ? 'bg-slate-100 text-slate-600 border-slate-200'
                          : 'bg-blue-50 text-blue-700 border-blue-200'
                      }`}
                    >
                      {n.read ? 'Read' : 'Unread'}
                    </span>
                    {n.repayment_amount != null && (
                      <span className="font-mono text-[11px] text-emerald-700 font-semibold">
                        Amount: {formatINR(n.repayment_amount)}
                      </span>
                    )}
                    {n.due_date && (
                      <span className="font-mono text-[11px] text-slate-600">Due: {n.due_date}</span>
                    )}
                  </div>
                  <p className="text-slate-500">{n.message}</p>
                  <p className="text-[11px] font-mono text-slate-400">
                    Notification Date: {n.notification_date || n.created_at.slice(0, 10)}
                    {n.channel_summary ? ` · ${n.channel_summary}` : ''}
                  </p>
                </div>
                {!n.read && (
                  <button
                    type="button"
                    onClick={() => markNotificationRead(n.id)}
                    className="text-blue-600 font-semibold hover:underline whitespace-nowrap self-start sm:self-auto"
                  >
                    Mark Read
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {loans.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <h3 className="font-display text-lg font-bold text-slate-900">No Loan Applications Yet</h3>
          <p className="text-sm text-slate-600 max-w-md mx-auto mt-2">
            Complete your 4-step profile, Digital KYC verification, and required document checklist to apply for a
            smart loan.
          </p>
          <button
            type="button"
            onClick={() => navigate('loan-apply')}
            className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
          >
            <span>Open Loan Application</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <div className="grid lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-display text-base font-bold text-slate-900">Your Loan Applications</h3>
              <button
                type="button"
                onClick={() => navigate('ai-risk', primaryLoan?.id)}
                className="text-xs font-semibold text-blue-600 hover:text-blue-700 whitespace-nowrap"
              >
                Inspect AI Assessment
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="pb-3 font-medium">Loan ID</th>
                    <th className="pb-3 font-medium text-right">Principal</th>
                    <th className="pb-3 font-medium text-right">Balance</th>
                    <th className="pb-3 font-medium pl-4">AI Risk</th>
                    <th className="pb-3 font-medium">Status</th>
                    <th className="pb-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loans.map((loan) => (
                    <tr key={loan.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 font-mono text-xs font-medium text-slate-900">
                        <div>{loan.id}</div>
                        <div className="text-[11px] font-sans text-slate-500 truncate max-w-[160px]">
                          {loan.purpose}
                        </div>
                        {loan.decisionReason && (
                          <div className="text-[10px] font-sans text-blue-700 truncate max-w-[175px]" title={loan.decisionReason}>
                            Note: {loan.decisionReason}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(loan.requestedAmount)}
                      </td>
                      <td className="py-3.5 text-right font-mono tabular-nums text-slate-700">
                        {formatINR(loan.outstandingBalance)}
                      </td>
                      <td className="py-3.5 pl-4">
                        <RiskCategoryLabel risk={loan.riskCategory} />
                      </td>
                      <td className="py-3.5">
                        <LoanStatusLabel status={loan.status} />
                      </td>
                      <td className="py-3.5 text-right space-x-2 whitespace-nowrap">
                        {loan.status === 'Disbursed' && loan.outstandingBalance > 0 && (
                          <button
                            type="button"
                            onClick={() => openPayNowModal(loan)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                          >
                            <CreditCard className="w-3 h-3" />
                            <span>Pay Now</span>
                          </button>
                        )}
                        {loan.status === 'Pending' && (
                          <button
                            type="button"
                            onClick={() => startEditingLoan(loan)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-blue-700"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>Edit</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => navigate('ai-risk', loan.id)}
                          className="text-xs font-medium text-blue-600 hover:underline"
                        >
                          AI Report
                        </button>
                        {loan.ipfsCid && (
                          <button
                            type="button"
                            onClick={() => downloadAgreement(loan.ipfsCid!, loan.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>PDF</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {editingLoan && (
              <form onSubmit={handleSaveLoanEdit} className="mt-5 p-4 rounded-xl border border-blue-200 bg-blue-50/40 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-900">
                    Modify Pending Application ({editingLoan.id}) — Re-scores AI Risk &amp; Syncs to Lender
                  </h4>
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
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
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
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Tenure (Months)</label>
                    <select
                      value={editTenure}
                      onChange={(e) => setEditTenure(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                    >
                      <option value="6">6m</option>
                      <option value="12">12m</option>
                      <option value="18">18m</option>
                      <option value="24">24m</option>
                      <option value="36">36m</option>
                      <option value="48">48m</option>
                    </select>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-slate-600">Existing Monthly Debt (₹):</span>
                    <input
                      type="number"
                      min={0}
                      required
                      value={editDebt}
                      onChange={(e) => setEditDebt(e.target.value)}
                      className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono bg-white"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold"
                  >
                    {savingEdit ? 'Updating...' : 'Save Changes & Update Lender Queue'}
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
            <h3 className="font-display text-base font-bold text-slate-900 mb-1">
              Repayment & Balance Breakdown
            </h3>
            <p className="text-xs text-slate-500 mb-4">Principal, cumulative repayments, and outstanding balance</p>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="loanId" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip formatter={(val: any) => formatINR(Number(val))} />
                  <Bar dataKey="Repaid" fill="#16a34a" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Outstanding" fill="#2563eb" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* Verification Documents Status & Rejection Reasons (Synced with Lender Review) */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-blue-600" />
              <span>Document Verification &amp; Review Status ({documents.length})</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Live AI OCR classification and lender underwriting review outcomes for your uploaded files.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('loan-apply')}
            className="text-xs font-semibold text-blue-600 hover:text-blue-700 self-start sm:self-auto"
          >
            Manage Loan Documents →
          </button>
        </div>

        {documents.length === 0 ? (
          <p className="text-xs text-slate-500">
            No identity or income verification documents uploaded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="pb-2.5 pr-3 font-medium">Required Type</th>
                  <th className="pb-2.5 pr-3 font-medium">File Name</th>
                  <th className="pb-2.5 pr-3 font-medium">Detected Type</th>
                  <th className="pb-2.5 pr-3 font-medium">Confidence</th>
                  <th className="pb-2.5 pr-3 font-medium">Status</th>
                  <th className="pb-2.5 pr-3 font-medium">Rejection Reason</th>
                  <th className="pb-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {documents.map((doc) => (
                  <tr key={doc.id} className={doc.status === 'Rejected' ? 'bg-red-50/40' : ''}>
                    <td className="py-3 pr-3 font-semibold text-slate-900">
                      {doc.required_category || doc.doc_type}
                    </td>
                    <td className="py-3 pr-3 font-mono text-slate-700 max-w-[140px] truncate">{doc.file_name}</td>
                    <td className="py-3 pr-3 text-slate-700">{doc.detected_category || '—'}</td>
                    <td className="py-3 pr-3 font-mono text-slate-700">
                      {typeof doc.ai_confidence === 'number' ? `${Math.round(doc.ai_confidence * 100)}%` : '—'}
                    </td>
                    <td
                      className={`py-3 pr-3 font-semibold whitespace-nowrap ${
                        doc.status === 'Verified'
                          ? 'text-emerald-700'
                          : doc.status === 'Rejected'
                            ? 'text-red-700'
                            : 'text-blue-700'
                      }`}
                    >
                      {doc.status}
                    </td>
                    <td className="py-3 pr-3 text-red-700 max-w-[240px]">{doc.rejection_reason || '—'}</td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        onClick={() => navigate(doc.category === 'kyc' ? 'identity-kyc' : 'loan-apply')}
                        className="text-blue-600 hover:underline font-semibold whitespace-nowrap"
                      >
                        {doc.status === 'Rejected' ? 'Re-upload' : 'Inspect'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Recent Repayment Transactions */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-display text-base font-bold text-slate-900">Recent Repayment Transactions &amp; Receipts</h3>
          <button
            type="button"
            onClick={() => navigate('repay')}
            className="text-xs font-semibold text-blue-600 hover:text-blue-700"
          >
            Go to Repayment Portal
          </button>
        </div>

        {repayments.length === 0 ? (
          <p className="text-sm text-slate-500 py-4">
            No repayments recorded yet. Once your loan is disbursed by a lender, repayments appear here with on-chain
            hashes.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="pb-3 font-medium">Repayment / Receipt</th>
                  <th className="pb-3 font-medium">Loan ID</th>
                  <th className="pb-3 font-medium text-right">Amount Paid</th>
                  <th className="pb-3 font-medium text-right">Remaining Balance</th>
                  <th className="pb-3 font-medium pl-4">Method / Status</th>
                  <th className="pb-3 font-medium">Timestamp</th>
                  <th className="pb-3 font-medium text-right">Bill / Receipt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {repayments.map((rep) => {
                  const rcpt =
                    receipts.find((rc) => rc.id === rep.receipt_id || rc.repayment_id === rep.id) || null;
                  const receiptKey = rep.receipt_id || rcpt?.id;
                  const receiptNumber = rep.receipt_number || rcpt?.receipt_number;
                  const isSuccess = (rep.status || 'SUCCESS') === 'SUCCESS';
                  return (
                    <tr key={rep.id}>
                      <td className="py-3 font-mono text-xs font-medium text-slate-900">
                        <div>{rep.id}</div>
                        {receiptNumber && <div className="text-[11px] text-blue-600">{receiptNumber}</div>}
                      </td>
                      <td className="py-3 font-mono text-xs text-slate-600">{rep.loan_id}</td>
                      <td
                        className={`py-3 text-right font-mono tabular-nums font-semibold ${
                          isSuccess ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {formatINR(rep.amount)}
                      </td>
                      <td className="py-3 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(rep.remaining_balance)}
                      </td>
                      <td className="py-3 pl-4 text-xs">
                        <div className="text-slate-700">{rep.payment_method || 'Simulated'}</div>
                        <span
                          className={`inline-block mt-0.5 px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                            isSuccess
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-red-50 text-red-700 border-red-200'
                          }`}
                        >
                          {rep.status || 'SUCCESS'}
                        </span>
                      </td>
                      <td className="py-3 text-xs text-slate-500 font-mono">
                        {new Date(rep.created_at).toLocaleString()}
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        {isSuccess && receiptKey ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void viewReceiptPdf(receiptKey, `${receiptNumber || rep.id}.pdf`)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold text-slate-700"
                            >
                              <Receipt className="w-3 h-3 text-blue-600" />
                              <span>View</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void downloadReceiptPdf(receiptKey, `${receiptNumber || rep.id}.pdf`)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold text-slate-700"
                            >
                              <Download className="w-3 h-3" />
                              <span>PDF</span>
                            </button>
                            <button
                              type="button"
                              disabled={sendingReceiptId === `${receiptKey}-email`}
                              onClick={() => void sendReceiptToChannel(receiptKey, 'email')}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 text-[11px] font-semibold"
                            >
                              <Mail className="w-3 h-3" />
                              <span>Email</span>
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">No receipt</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* PAY NOW MODAL */}
      {payModalLoan && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Pay loan ${payModalLoan.id}`}
          onClick={() => setPayModalLoan(null)}
        >
          <div
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-[#0A1628] text-white flex items-center justify-between">
              <div>
                <div className="font-mono text-xs text-blue-300">{payModalLoan.id} · Simulated Repayment</div>
                <h3 className="font-display text-lg font-bold">Pay Loan Installment</h3>
              </div>
              <button
                type="button"
                aria-label="Close Pay Now modal"
                onClick={() => setPayModalLoan(null)}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                <div>
                  <span className="text-slate-500">Approved Loan Amount</span>
                  <div className="font-mono font-bold text-slate-900 mt-0.5">{formatINR(payModalLoan.requestedAmount)}</div>
                </div>
                <div>
                  <span className="text-slate-500">Scheduled Amount</span>
                  <div className="font-mono font-bold text-blue-700 mt-0.5">
                    {formatINR(payModalSchedule?.amount || payModalLoan.riskPrediction?.proposedEmi || 0)}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Next Due Date</span>
                  <div className="font-mono font-semibold text-slate-900 mt-0.5">
                    {payModalSchedule?.due_date || 'Flexible Repayment'}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Total Paid / Remaining</span>
                  <div className="font-mono font-semibold text-slate-900 mt-0.5">
                    {formatINR(payModalLoan.totalRepaid)} /{' '}
                    <strong className="text-blue-700">{formatINR(payModalLoan.outstandingBalance)}</strong>
                  </div>
                </div>
              </div>

              {payResult ? (
                <div
                  className={`p-4 rounded-xl border space-y-3 ${
                    payResult.status === 'SUCCESS'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  <div className="font-bold text-sm flex items-center gap-2">
                    {payResult.status === 'SUCCESS' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-red-700" />
                    )}
                    <span>{payResult.status === 'SUCCESS' ? 'Payment Successful' : 'Payment Failed'}</span>
                  </div>
                  <p className="text-xs">{payResult.message}</p>
                  {payResult.receipt && (
                    <div className="pt-2 border-t border-emerald-200/80 space-y-2">
                      <div className="font-mono text-[11px]">
                        Receipt No: <strong>{payResult.receipt.receipt_number}</strong> · Tx: {payResult.repaymentId}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void viewReceiptPdf(payResult.receipt!.id, `${payResult.receipt!.receipt_number}.pdf`)
                          }
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-900 font-semibold hover:bg-emerald-100"
                        >
                          <Receipt className="w-3.5 h-3.5" />
                          <span>View Receipt</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void downloadReceiptPdf(payResult.receipt!.id, `${payResult.receipt!.receipt_number}.pdf`)
                          }
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0A1628] text-white font-semibold hover:bg-slate-800"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download PDF</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void sendReceiptToChannel(payResult.receipt!.id, 'email')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          <span>Send Email</span>
                        </button>
                      </div>
                      {providerStatus && !providerStatus.emailConfigured && (
                        <p className="text-[11px] text-slate-600">
                          Note: Gmail SMTP ({providerStatus.emailConfigured ? 'Active' : 'Env not set'}). In-app receipt is saved and downloadable.
                        </p>
                      )}
                    </div>
                  )}
                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      onClick={() => setPayModalLoan(null)}
                      className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold"
                    >
                      Done
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleConfirmPayNow} className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="font-semibold text-slate-700">Repayment Amount (₹)</label>
                      <div className="flex items-center gap-2">
                        {payModalSchedule && (
                          <button
                            type="button"
                            onClick={() =>
                              setPayAmount(
                                String(Math.min(Math.round(payModalSchedule.amount), Math.round(payModalLoan.outstandingBalance)))
                              )
                            }
                            className="text-[11px] font-semibold text-blue-600 hover:underline"
                          >
                            Scheduled ({formatINR(payModalSchedule.amount)})
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setPayAmount(String(Math.round(payModalLoan.outstandingBalance)))}
                          className="text-[11px] font-semibold text-blue-600 hover:underline"
                        >
                          Full Balance
                        </button>
                      </div>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, Math.round(payModalLoan.outstandingBalance))}
                      required
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-sm"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Payment Method (Simulated)</label>
                    <select
                      value={payMethod}
                      onChange={(e) => setPayMethod(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs"
                    >
                      <option value="Simulated UPI / FinTrust Wallet">Simulated UPI / FinTrust Wallet</option>
                      <option value="Simulated NetBanking">Simulated NetBanking</option>
                      <option value="Simulated Debit Card">Simulated Debit Card</option>
                      <option value="Simulated Bank NEFT">Simulated Bank NEFT</option>
                    </select>
                  </div>

                  <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={simulatePayFailure}
                      onChange={(e) => setSimulatePayFailure(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>Simulate declined payment gateway (verifies no balance deduction &amp; no receipt issued)</span>
                  </label>

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setPayModalLoan(null)}
                      className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 font-semibold"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submittingPay || payModalLoan.outstandingBalance <= 0}
                      className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold disabled:opacity-60"
                    >
                      {submittingPay ? 'Processing Payment...' : 'Confirm Payment'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* RECEIPT PDF PREVIEW MODAL */}
      {receiptPreview && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setReceiptPreview(null)}
        >
          <div
            className="bg-white rounded-xl max-w-4xl w-full h-[85vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3 bg-[#0A1628] text-white flex items-center justify-between">
              <span className="text-sm font-semibold truncate">{receiptPreview.name}</span>
              <button
                type="button"
                aria-label="Close receipt preview"
                onClick={() => setReceiptPreview(null)}
                className="p-1 rounded hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 bg-slate-100 p-2">
              <iframe src={receiptPreview.url} title={receiptPreview.name} className="w-full h-full rounded bg-white" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function LoanApplicationPage() {
  const { user, apiFetch, refreshUser, navigate, notify, t } = useAuth();
  const [loading, setLoading] = useState(true);
  const [purpose, setPurpose] = useState('');
  const [monthlyIncome, setMonthlyIncome] = useState('');
  const [requestedAmount, setRequestedAmount] = useState('');
  const [existingMonthlyDebt, setExistingMonthlyDebt] = useState('0');
  const [repaymentFrequency, setRepaymentFrequency] = useState<RepaymentFrequency>('Monthly');
  const [creditScore, setCreditScore] = useState<CreditScoreRecord | null>(null);
  const [loanTenureMonths, setLoanTenureMonths] = useState('12');
  const [employmentStability, setEmploymentStability] = useState('3');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const [profRes, scoreRes] = await Promise.all([
          apiFetch<{ profile: DetailedUserProfile | null }>('/api/profile'),
          apiFetch<{ creditScore: CreditScoreRecord }>('/api/credit-score').catch(() => null),
        ]);
        if (!active) return;
        if (scoreRes?.creditScore) {
          setCreditScore(scoreRes.creditScore);
        }
        const p = profRes.profile;
        if (p) {
          setPurpose(p.loanPurpose || '');
          setMonthlyIncome(p.monthlyIncome ? String(p.monthlyIncome) : '');
          setRequestedAmount(p.preferredLoanAmount ? String(p.preferredLoanAmount) : '');
          setExistingMonthlyDebt(p.existingMonthlyEmi !== undefined ? String(p.existingMonthlyEmi) : '0');
          setEmploymentStability(
            p.employmentType === 'Salaried'
              ? p.workExperienceYears >= 2
                ? '3'
                : '2'
              : p.employmentType === 'Student'
                ? '1'
                : '1'
          );
        }
      } catch (err: any) {
        if (active) notify('error', err.message || 'Failed to load profile.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, []);

  const incomeNum = Math.max(1, Number(monthlyIncome) || 1);
  const reqNum = Math.max(0, Number(requestedAmount) || 0);
  const debtNum = Math.max(0, Number(existingMonthlyDebt) || 0);
  const tenureNum = Math.max(1, Number(loanTenureMonths) || 12);
  const estEmi = Math.round(reqNum / tenureNum);
  const estDti = (((debtNum + estEmi) / incomeNum) * 100).toFixed(1);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!termsAccepted) {
      setError('Please accept the FinTrust Smart Loan Terms & Conditions.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ loan: LoanRecord }>('/api/loans/apply', {
        method: 'POST',
        body: JSON.stringify({
          purpose,
          monthlyIncome: Number(monthlyIncome),
          requestedAmount: Number(requestedAmount),
          existingMonthlyDebt: Number(existingMonthlyDebt),
          loanTenureMonths: Number(loanTenureMonths),
          repaymentFrequency,
          employmentStability: Number(employmentStability),
          termsAccepted: true,
        }),
      });

      void syncLoanApplicationToFirestore({
        id: res.loan.id,
        borrowerId: res.loan.borrowerId,
        borrowerName: res.loan.borrowerName,
        purpose: res.loan.purpose,
        requestedAmount: res.loan.requestedAmount,
        outstandingBalance: res.loan.outstandingBalance,
        status: res.loan.status,
        riskCategory: res.loan.riskCategory,
        ipfsCid: res.loan.ipfsCid,
        createdAt: res.loan.createdAt,
        updatedAt: res.loan.updatedAt,
      });

      notify(
        'success',
        `Loan ${res.loan.id} submitted! AI scored: ${res.loan.riskCategory} and anchored on Blockchain Ledger.`
      );
      navigate('ai-risk', res.loan.id);
    } catch (err: any) {
      setError(err.message || 'Application submission failed.');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  const isEmailOk = Boolean(user?.emailVerified);
  const isAccountActive = (user?.accountStatus || 'ACTIVE') === 'ACTIVE';
  const isProfileOk = user?.profileStatus === 'COMPLETED';
  const isKycOk = user?.identityStatus === 'Verified';
  const canProceedToLoan = isEmailOk && isAccountActive && isProfileOk && isKycOk;

  if (!canProceedToLoan) {
    const checks = [
      {
        key: 'email',
        label: t('gate.emailCheck'),
        ok: isEmailOk,
        detail: isEmailOk ? user?.email : 'Verify your registered email address via 6-digit OTP.',
        actionLabel: !isEmailOk ? t('gate.completeAction') : undefined,
        onAction: () => navigate('profile'),
      },
      {
        key: 'account',
        label: t('gate.accountCheck'),
        ok: isAccountActive,
        detail: isAccountActive ? 'ACTIVE' : `Account status: ${user?.accountStatus || 'RESTRICTED'}`,
      },
      {
        key: 'profile',
        label: t('gate.profileCheck'),
        ok: isProfileOk,
        detail: isProfileOk ? 'COMPLETED' : 'Complete your 4-step borrower personal & financial profile.',
        actionLabel: !isProfileOk ? t('gate.completeAction') : undefined,
        onAction: () => navigate('profile-wizard'),
      },
      {
        key: 'kyc',
        label: t('gate.kycCheck'),
        ok: isKycOk,
        detail: isKycOk ? 'Verified' : `Digital KYC status: ${user?.identityStatus || 'Not Started'}`,
        actionLabel: !isKycOk ? t('gate.completeAction') : undefined,
        onAction: () => navigate('identity-kyc'),
      },
    ];

    return (
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="bg-white border border-amber-200 rounded-xl p-6 sm:p-8 space-y-5">
          <div className="flex items-start gap-3">
            <Lock className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">{t('gate.title')}</h2>
              <p className="text-sm text-slate-600 mt-1">{t('gate.subtitle')}</p>
            </div>
          </div>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
            {checks.map((item) => (
              <div key={item.key} className="p-4 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  {item.ok ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{item.label}</div>
                    <div className="text-xs text-slate-500 mt-0.5">{item.detail}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2.5 pl-8 sm:pl-0 shrink-0">
                  <span
                    className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                      item.ok
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'bg-amber-50 border-amber-200 text-amber-800'
                    }`}
                  >
                    {item.ok ? t('common.verified') : t('common.notVerified')}
                  </span>
                  {!item.ok && item.onAction && item.actionLabel && (
                    <button
                      type="button"
                      onClick={item.onAction}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap"
                    >
                      <span>{item.actionLabel}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {!isEmailOk && (
          <PhoneEmailVerificationCard mode="missingOnly" onVerified={() => void refreshUser()} />
        )}
      </div>
    );
  }

  return (
    <div className="max-w-5xl space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h2 className="font-display text-xl font-bold text-slate-900">Smart Loan Application</h2>
        <p className="text-sm text-slate-500 mt-1">
          Profile and Demo KYC verified. Review your loan details below and submit your application.
        </p>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Loan Financial Parameters Form */}
      <form onSubmit={handleSubmit} className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div>
            <label htmlFor="loan-purpose" className="block text-sm font-medium text-slate-700 mb-1">
              Loan Purpose *
            </label>
            <input
              id="loan-purpose"
              type="text"
              required
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="e.g., Higher Education Tuition / Working Capital"
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="monthly-income" className="block text-sm font-medium text-slate-700 mb-1">
                Monthly Income (₹) *
              </label>
              <input
                id="monthly-income"
                type="number"
                min={1000}
                required
                value={monthlyIncome}
                onChange={(e) => setMonthlyIncome(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="requested-amount" className="block text-sm font-medium text-slate-700 mb-1">
                Requested Loan Amount (₹) *
              </label>
              <input
                id="requested-amount"
                type="number"
                min={1000}
                max={5000000}
                required
                value={requestedAmount}
                onChange={(e) => setRequestedAmount(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="existing-debt" className="block text-sm font-medium text-slate-700 mb-1">
                Existing Monthly Debt (₹) *
              </label>
              <input
                id="existing-debt"
                type="number"
                min={0}
                required
                value={existingMonthlyDebt}
                onChange={(e) => setExistingMonthlyDebt(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="p-3.5 rounded-lg border border-teal-200 bg-teal-50/60">
              <div className="flex items-center justify-between text-xs font-semibold text-teal-900">
                <span>Verified FinChain Credit Score (Read-Only)</span>
                <span className="font-mono text-sm font-bold tabular-nums">
                  {creditScore ? `${creditScore.score} / 900` : 'Computing...'}
                </span>
              </div>
              <p className="text-[11px] text-teal-800 mt-1">
                {creditScore
                  ? `${creditScore.scoreCategory} (${creditScore.onTimeRate.toFixed(0)}% on-time) — calculated strictly on backend.`
                  : 'Derived automatically from verified KYC and repayment records.'}
              </p>
            </div>

            <div>
              <label htmlFor="loan-tenure" className="block text-sm font-medium text-slate-700 mb-1">
                Loan Tenure (Months) *
              </label>
              <select
                id="loan-tenure"
                value={loanTenureMonths}
                onChange={(e) => setLoanTenureMonths(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="6">6 Months</option>
                <option value="12">12 Months</option>
                <option value="18">18 Months</option>
                <option value="24">24 Months</option>
                <option value="36">36 Months</option>
                <option value="48">48 Months</option>
              </select>
            </div>

            <div>
              <label htmlFor="repay-frequency" className="block text-sm font-medium text-slate-700 mb-1">
                Preferred Repayment Frequency *
              </label>
              <select
                id="repay-frequency"
                value={repaymentFrequency}
                onChange={(e) => setRepaymentFrequency(e.target.value as RepaymentFrequency)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="Monthly">Monthly EMI</option>
                <option value="Bi-Weekly">Bi-Weekly Installments</option>
                <option value="Quarterly">Quarterly Installments</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="emp-stability" className="block text-sm font-medium text-slate-700 mb-1">
                Employment / Income Stability *
              </label>
              <select
                id="emp-stability"
                value={employmentStability}
                onChange={(e) => setEmploymentStability(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="3">Salaried (2+ Years Continuous)</option>
                <option value="2">Salaried (&lt; 2 Years)</option>
                <option value="1">Self-Employed / Contract / Student</option>
                <option value="0">Variable / Freelance Income</option>
              </select>
            </div>
          </div>

          <label className="flex items-start gap-3 p-4 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
            <input
              type="checkbox"
              checked={termsAccepted}
              onChange={(e) => setTermsAccepted(e.target.checked)}
              className="mt-0.5 w-4 h-4 text-blue-600 rounded border-slate-300"
            />
            <span className="text-xs text-slate-700 leading-relaxed">
              I accept the FinTrust Smart Loan Terms &amp; Conditions and consent to Random Forest credit risk scoring,
              Solidity smart contract registration, and immutable ledger recording.
            </span>
          </label>

          <div className="pt-1">
            <button
              type="submit"
              disabled={submitting || !termsAccepted}
              className="w-full sm:w-auto px-6 py-3 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold transition-colors"
            >
              {submitting
                ? 'Running ML Model & Sealing Ledger...'
                : 'Submit Application & Run AI Credit Risk'}
            </button>
          </div>
        </div>

        <div className="lg:col-span-4 bg-[#0A1628] text-white rounded-xl p-6 flex flex-col justify-between">
          <div>
            <h3 className="font-display text-base font-bold">Pre-Submission Readiness</h3>
            <p className="text-xs text-slate-400 mt-1">
              Calculated from your verified profile and financial parameters.
            </p>

            <div className="mt-6 space-y-4">
              <div className="pb-3 border-b border-slate-800 flex justify-between text-sm">
                <span className="text-slate-400">Profile &amp; Demo KYC</span>
                <span className="font-mono text-emerald-400 text-xs">Verified</span>
              </div>
              <div className="pb-3 border-b border-slate-800 flex justify-between items-center text-sm">
                <span className="text-slate-400">Uploaded Signature</span>
                {user?.signatureStatus === 'Not Uploaded' || !user?.signatureStatus ? (
                  <button
                    type="button"
                    onClick={() => navigate('identity-kyc')}
                    className="font-mono text-xs text-amber-400 hover:underline"
                  >
                    Not Uploaded (Upload →)
                  </button>
                ) : (
                  <span className="font-mono text-xs text-emerald-400">{user.signatureStatus}</span>
                )}
              </div>
              <div className="pb-3 border-b border-slate-800 flex justify-between text-sm">
                <span className="text-slate-400">Estimated Monthly EMI</span>
                <span className="font-mono font-semibold tabular-nums">{formatINR(estEmi)}</span>
              </div>
              <div className="pb-3 border-b border-slate-800 flex justify-between text-sm">
                <span className="text-slate-400">Projected DTI (with EMI)</span>
                <span className="font-mono font-semibold tabular-nums">{estDti}%</span>
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-400 leading-relaxed mt-6">
            Sensitive demographic attributes and real government identifiers are strictly excluded from the ML risk model.
          </p>
        </div>
      </form>
    </div>
  );
}

export function LoanRepaymentPage() {
  const { user, token, apiFetch, notify, navigate, refreshUser, t, tStatus } = useAuth();
  const [loans, setLoans] = useState<LoanRecord[]>([]);
  const [repayments, setRepayments] = useState<RepaymentRecord[]>([]);
  const [schedules, setSchedules] = useState<RepaymentScheduleRecord[]>([]);
  const [receipts, setReceipts] = useState<PaymentReceiptRecord[]>([]);
  const [transactions, setTransactions] = useState<PaymentTransactionRecord[]>([]);
  const [mandates, setMandates] = useState<PaymentMandateRecord[]>([]);
  const [creditScore, setCreditScore] = useState<CreditScoreRecord | null>(null);
  const [providerStatus, setProviderStatus] = useState<NotificationProviderStatus | null>(null);
  const [selectedLoanId, setSelectedLoanId] = useState<string>('');
  const [selectedScheduleId, setSelectedScheduleId] = useState<string>('');
  const [amount, setAmount] = useState('5000');
  const [paymentMethod, setPaymentMethod] = useState('Simulated UPI / FinTrust Gateway');
  const [transactionConfirmed, setTransactionConfirmed] = useState(false);
  const [pendingTx, setPendingTx] = useState<PaymentTransactionRecord | null>(null);
  const [scoreDeltaMessage, setScoreDeltaMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [latestReceipt, setLatestReceipt] = useState<PaymentReceiptRecord | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<{ url: string; name: string } | null>(null);
  const [sendingKey, setSendingKey] = useState<string | null>(null);

  // Auto-Pay Mandate authorization state
  const [mandateChannel, setMandateChannel] = useState('Simulated UPI AutoPay');
  const [mandateAccountMask, setMandateAccountMask] = useState('•••• 4821');
  const [mandateConsent, setMandateConsent] = useState(false);
  const [mandateBusy, setMandateBusy] = useState(false);

  async function refresh() {
    const [loanRes, repRes, schRes, rcptRes, txRes, mandateRes, scoreRes] = await Promise.all([
      apiFetch<{ loans: LoanRecord[] }>('/api/loans'),
      apiFetch<{ repayments: RepaymentRecord[] }>('/api/repayments'),
      apiFetch<{ schedules: RepaymentScheduleRecord[]; providerStatus?: NotificationProviderStatus }>(
        '/api/repayment-schedules'
      ),
      apiFetch<{ receipts: PaymentReceiptRecord[] }>('/api/receipts'),
      apiFetch<{ transactions: PaymentTransactionRecord[] }>('/api/payments/transactions').catch(() => ({
        transactions: [],
      })),
      apiFetch<{ mandates: PaymentMandateRecord[] }>('/api/mandates').catch(() => ({ mandates: [] })),
      apiFetch<{ creditScore: CreditScoreRecord }>('/api/credit-score').catch(() => null),
    ]);
    setLoans(loanRes.loans);
    setRepayments(repRes.repayments);
    setSchedules(schRes.schedules || []);
    setReceipts(rcptRes.receipts || []);
    setTransactions(txRes.transactions || []);
    setMandates(mandateRes.mandates || []);
    if (scoreRes?.creditScore) setCreditScore(scoreRes.creditScore);
    if (schRes.providerStatus) setProviderStatus(schRes.providerStatus);
    const active = loanRes.loans.find((l) => l.status === 'Disbursed') || loanRes.loans[0];
    if (active && !selectedLoanId) {
      setSelectedLoanId(active.id);
      const nextSch = (schRes.schedules || []).find(
        (s) => s.loan_id === active.id && s.status !== 'Paid' && s.status !== 'Cancelled'
      );
      if (nextSch) {
        setSelectedScheduleId(nextSch.id);
        setAmount(String(Math.min(Math.round(nextSch.amount), Math.round(active.outstandingBalance))));
      } else if (active.outstandingBalance > 0) {
        setAmount(String(Math.round(active.riskPrediction?.proposedEmi || Math.min(5000, active.outstandingBalance))));
      }
    }
  }

  useEffect(() => {
    refresh()
      .catch((err: any) => notify('error', err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && receiptPreview) setReceiptPreview(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [receiptPreview]);

  useEffect(() => {
    return () => {
      if (receiptPreview?.url) URL.revokeObjectURL(receiptPreview.url);
    };
  }, [receiptPreview]);

  const selectedLoan = loans.find((l) => l.id === selectedLoanId) || null;
  const loanSchedules = schedules.filter((s) => s.loan_id === selectedLoanId);
  const nextSchedule = loanSchedules.find((s) => s.status !== 'Paid' && s.status !== 'Cancelled') || null;
  const loanMandates = mandates.filter((m) => m.loanId === selectedLoanId);

  async function viewReceiptPdf(receiptKey: string, filename: string) {
    try {
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`/api/receipts/${encodeURIComponent(receiptKey)}/pdf`, {
        headers,
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Unable to load receipt PDF.');
      const blob = await res.blob();
      setReceiptPreview({ url: URL.createObjectURL(blob), name: filename });
    } catch (err: any) {
      notify('error', err.message);
    }
  }

  async function downloadReceiptPdf(receiptKey: string, filename: string) {
    try {
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`/api/receipts/${encodeURIComponent(receiptKey)}/pdf?download=1`, {
        headers,
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Unable to download receipt PDF.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (err: any) {
      notify('error', err.message);
    }
  }

  async function sendReceiptChannel(receiptKey: string, channel: 'email') {
    setSendingKey(`${receiptKey}-${channel}`);
    try {
      const res = await apiFetch<{ deliveries: ChannelDispatchResult[] }>(
        `/api/receipts/${encodeURIComponent(receiptKey)}/send`,
        {
          method: 'POST',
          body: JSON.stringify({ channel }),
        }
      );
      const entry = res.deliveries[0];
      if (entry?.status === 'SENT') {
        notify('success', `Receipt sent via ${entry.channel} to ${entry.recipient}.`);
      } else {
        notify('info', `${entry?.channel || channel.toUpperCase()} status: ${entry?.status} — ${entry?.errorMessage || ''}`);
      }
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setSendingKey(null);
    }
  }

  // Step 1: Initiate Payment Transaction (idempotent, requires explicit pre-confirmation)
  async function handleInitiatePayment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedLoan || !user) return;
    if (!transactionConfirmed) {
      notify('error', t('pay.confirmCheckbox'));
      return;
    }
    setSubmitting(true);
    setScoreDeltaMessage(null);
    try {
      const initRes = await apiFetch<{
        duplicate: boolean;
        transaction: PaymentTransactionRecord;
        gatewayConfigured: boolean;
      }>('/api/payments/initiate', {
        method: 'POST',
        body: JSON.stringify({
          loanId: selectedLoan.id,
          scheduleId: selectedScheduleId || nextSchedule?.id || null,
          amount: Number(amount),
          paymentMethod,
          transactionConfirmed: true,
          idempotencyKey: `web-${selectedLoan.id}-${selectedScheduleId || 'custom'}-${Number(amount)}-${Date.now()}`,
        }),
      });
      setPendingTx(initRes.transaction);
      setTransactionConfirmed(false);
      notify(
        'info',
        `Payment checkout initiated (${initRes.transaction.transactionRef}). Confirm gateway webhook authorization below.`
      );
      await refresh();
    } catch (err: any) {
      notify('error', err.message || 'Unable to initiate payment checkout.');
    } finally {
      setSubmitting(false);
    }
  }

  // Step 2: Settle Payment via Verified Backend Webhook (Simulation Mode or Gateway)
  async function handleConfirmWebhook(outcome: 'SUCCEEDED' | 'FAILED') {
    if (!pendingTx || !selectedLoan || !user) return;
    setSubmitting(true);
    try {
      const settled = await apiFetch<{
        transaction: PaymentTransactionRecord;
        repayment: RepaymentRecord | null;
        receipt: PaymentReceiptRecord | null;
        creditScore: CreditScoreRecord;
        simulatedNotice?: string;
      }>('/api/payments/simulate-webhook', {
        method: 'POST',
        body: JSON.stringify({
          transactionRef: pendingTx.transactionRef,
          outcome,
          failureReason: outcome === 'FAILED' ? 'Simulated bank authorization declined.' : '',
        }),
      });

      setPendingTx(null);
      if (settled.creditScore) {
        const delta = settled.creditScore.scoreDelta;
        setScoreDeltaMessage(
          `FinChain Credit Score updated automatically: ${settled.creditScore.previousScore} → ${settled.creditScore.score} (${
            delta >= 0 ? `+${delta}` : delta
          } pts) — ${settled.creditScore.lastReason}`
        );
      }

      if (outcome === 'FAILED') {
        notify('error', 'Simulated payment gateway returned FAILED. Loan balance unchanged and FCCS recalculated.');
      } else {
        if (settled.repayment) {
          void syncRepaymentToFirestore({
            id: settled.repayment.id,
            loanId: selectedLoan.id,
            borrowerId: user.id,
            amount: settled.repayment.amount,
            remainingBalance: settled.repayment.remaining_balance,
            contractTxHash: settled.repayment.contract_tx_hash,
            createdAt: settled.repayment.created_at,
          });
        }
        setLatestReceipt(settled.receipt || null);
        notify(
          'success',
          `Verified webhook confirmed payment of ${formatINR(pendingTx.amount)} (${settled.receipt?.receipt_number || settled.transaction.transactionRef}).`
        );
      }
      await refresh();
    } catch (err: any) {
      notify('error', err.message || 'Webhook settlement failed.');
      await refresh().catch(() => undefined);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAuthorizeMandate(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedLoan) return;
    if (!mandateConsent) {
      notify('error', 'You must check explicit authorization consent before activating recurring auto-payments.');
      return;
    }
    setMandateBusy(true);
    try {
      await apiFetch('/api/mandates', {
        method: 'POST',
        body: JSON.stringify({
          loanId: selectedLoan.id,
          paymentChannel: `${mandateChannel} (${mandateAccountMask})`,
          maxDebitAmount: Math.max(
            Number(nextSchedule?.amount || selectedLoan.riskPrediction?.proposedEmi || 5000) * 1.5,
            10000
          ),
          frequency: selectedLoan.repaymentFrequency || 'Monthly',
          consentConfirmed: true,
        }),
      });
      notify('success', `Recurring Auto-Pay mandate authorized for ${selectedLoan.id}.`);
      setMandateConsent(false);
      await refresh();
    } catch (err: any) {
      notify('error', err.message || 'Failed to authorize mandate.');
    } finally {
      setMandateBusy(false);
    }
  }

  async function handleUpdateMandate(mandateId: string, status: 'ACTIVE' | 'PAUSED' | 'REVOKED') {
    setMandateBusy(true);
    try {
      await apiFetch(`/api/mandates/${encodeURIComponent(mandateId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      notify('success', `Mandate ${mandateId} set to ${status}.`);
      await refresh();
    } catch (err: any) {
      notify('error', err.message || 'Failed to update mandate status.');
    } finally {
      setMandateBusy(false);
    }
  }

  async function handleExecuteMandateDue(mandateId: string) {
    setMandateBusy(true);
    try {
      const res = await apiFetch<{ creditScore?: CreditScoreRecord }>(
        `/api/mandates/${encodeURIComponent(mandateId)}/execute-due`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      if (res.creditScore) {
        setScoreDeltaMessage(
          `Auto-Pay settled installment. FCCS updated: ${res.creditScore.previousScore} → ${res.creditScore.score} (${
            res.creditScore.scoreDelta >= 0 ? `+${res.creditScore.scoreDelta}` : res.creditScore.scoreDelta
          } pts).`
        );
      }
      notify('success', 'Authorized Auto-Pay debit executed & verified via backend webhook.');
      await refresh();
    } catch (err: any) {
      notify('error', err.message || 'Auto-Pay debit could not be executed.');
    } finally {
      setMandateBusy(false);
    }
  }

  if (loading) {
    return <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  const repayableLoans = loans.filter((l) => l.status === 'Disbursed' || l.status === 'Repaid');

  return (
    <div className="space-y-6">
      {/* Simulation Mode & Read-Only Transparency Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <Info className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <div className="font-display text-sm font-bold text-slate-900">
              Verified Payment Gateway &amp; Repayment Tracking (Simulation Mode Active)
            </div>
            <p className="text-slate-600 leading-relaxed">
              Repayment schedules, installment statuses (Upcoming, Due, Paid, Overdue, Failed), and loan balances are strictly read-only and updated solely via signed backend webhook verification. No real bank money is transferred in simulation mode.
            </p>
          </div>
        </div>
        {creditScore && (
          <button
            type="button"
            onClick={() => navigate('borrower-credit-score')}
            className="px-4 py-2 rounded-lg bg-[#0A1628] text-white text-xs font-semibold whitespace-nowrap shrink-0"
          >
            FCCS: <span className="font-mono text-teal-300">{creditScore.score}</span> ({creditScore.scoreCategory})
          </button>
        )}
      </div>

      {scoreDeltaMessage && (
        <div className="p-4 rounded-xl bg-teal-50 border border-teal-200 text-xs text-teal-950 flex items-center gap-2.5">
          <Gauge className="w-4 h-4 text-teal-700 shrink-0" />
          <span className="font-semibold">{scoreDeltaMessage}</span>
        </div>
      )}

      {repayableLoans.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <h3 className="font-display text-lg font-bold text-slate-900">No Disbursed Loans Active</h3>
          <p className="text-sm text-slate-600 mt-2 max-w-md mx-auto">
            Repayments become available once a lender approves and executes smart-contract disbursement for your loan.
          </p>
          <button
            type="button"
            onClick={() => navigate('borrower-dashboard')}
            className="mt-5 px-4 py-2 rounded-lg bg-[#0A1628] text-white text-sm font-medium"
          >
            Back to Borrower Overview
          </button>
        </div>
      ) : (
        <div className="grid lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-6">
            {/* Loan Overview & Authorized Payment Checkout */}
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900">Authorized Loan Repayment</h2>
                <p className="text-xs text-slate-500 mt-1">
                  Initiates an idempotent Payment Transaction and settles via HMAC-verified backend webhook before recording on-chain &amp; recalculating FCCS.
                </p>
              </div>

              <div>
                <label htmlFor="repay-loan-select" className="block text-sm font-medium text-slate-700 mb-1">
                  Select Loan Facility
                </label>
                <select
                  id="repay-loan-select"
                  value={selectedLoanId}
                  onChange={(e) => {
                    const lid = e.target.value;
                    setSelectedLoanId(lid);
                    setPendingTx(null);
                    const ns = schedules.find(
                      (s) => s.loan_id === lid && s.status !== 'Paid' && s.status !== 'Cancelled'
                    );
                    setSelectedScheduleId(ns?.id || '');
                    if (ns) setAmount(String(Math.round(ns.amount)));
                  }}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm bg-white"
                >
                  {repayableLoans.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.id} — {formatINR(l.outstandingBalance)} remaining ({l.status})
                    </option>
                  ))}
                </select>
              </div>

              {selectedLoan && (
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Loan ID &amp; Status</span>
                    <span className="font-mono font-bold text-slate-900">
                      {selectedLoan.id} · {selectedLoan.status}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Total Loan Amount</span>
                    <span className="font-mono tabular-nums font-medium">
                      {formatINR(selectedLoan.approvedAmount || selectedLoan.requestedAmount)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Interest Rate &amp; Frequency</span>
                    <span className="font-mono font-medium">
                      {(selectedLoan.interestRate ?? 12).toFixed(2)}% APR · {selectedLoan.repaymentFrequency || 'Monthly'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Scheduled EMI Amount</span>
                    <span className="font-mono tabular-nums font-semibold text-blue-700">
                      {formatINR(nextSchedule?.amount || selectedLoan.riskPrediction?.proposedEmi || 0)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Next Due Date</span>
                    <span className="font-mono text-slate-800">
                      {nextSchedule ? `${nextSchedule.due_date} (${nextSchedule.status})` : 'All installments settled'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Amount Paid to Date</span>
                    <span className="font-mono tabular-nums text-emerald-700 font-semibold">
                      {formatINR(selectedLoan.totalRepaid)}
                    </span>
                  </div>
                  <div className="flex justify-between pt-2 border-t border-slate-200">
                    <span className="font-semibold text-slate-900">Remaining Balance</span>
                    <span className="font-mono tabular-nums font-bold text-blue-700">
                      {formatINR(selectedLoan.outstandingBalance)}
                    </span>
                  </div>
                </div>
              )}

              {pendingTx ? (
                <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/70 space-y-3 text-xs">
                  <div className="font-bold text-slate-900">
                    Gateway Checkout Ready: <span className="font-mono text-blue-700">{pendingTx.transactionRef}</span>
                  </div>
                  <p className="text-slate-700">
                    Amount: <strong className="font-mono">{formatINR(pendingTx.amount)}</strong> via{' '}
                    <strong>{pendingTx.paymentMethod}</strong> ({pendingTx.gatewayMode}). Authorize simulated webhook callback:
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleConfirmWebhook('SUCCEEDED')}
                      className="flex-1 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                    >
                      {submitting ? 'Settling...' : 'Authorize & Confirm Payment'}
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleConfirmWebhook('FAILED')}
                      className="px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold"
                    >
                      Simulate Failure
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setPendingTx(null)}
                      className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold"
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleInitiatePayment} className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label htmlFor="repay-amount" className="text-sm font-medium text-slate-700">
                        Repayment Amount (₹)
                      </label>
                      {nextSchedule && (
                        <button
                          type="button"
                          onClick={() => setAmount(String(Math.round(nextSchedule.amount)))}
                          className="text-xs font-semibold text-blue-600 hover:underline"
                        >
                          Use EMI {formatINR(nextSchedule.amount)}
                        </button>
                      )}
                    </div>
                    <input
                      id="repay-amount"
                      type="number"
                      min={1}
                      required
                      value={amount}
                      onChange={(e) => {
                        setAmount(e.target.value);
                        setTransactionConfirmed(false);
                      }}
                      className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Authorized Payment Rail (Simulation Mode)
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => {
                        setPaymentMethod(e.target.value);
                        setTransactionConfirmed(false);
                      }}
                      className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm bg-white"
                    >
                      <option value="Simulated UPI / FinTrust Gateway">Simulated UPI / FinTrust Gateway</option>
                      <option value="Simulated NetBanking (NEFT/IMPS)">Simulated NetBanking (NEFT/IMPS)</option>
                      <option value="Simulated Debit Card">Simulated Debit Card</option>
                    </select>
                  </div>

                  {/* Pre-Confirmation Summary Box */}
                  {selectedLoan && (
                    <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50 space-y-2 text-xs">
                      <div className="font-semibold text-slate-900">{t('pay.confirmSummaryTitle')}</div>
                      <div className="space-y-1 text-slate-600">
                        <div className="flex justify-between">
                          <span>Recipient</span>
                          <span className="font-semibold text-slate-900">FinTrust Institutional Escrow</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Loan ID / Status</span>
                          <span className="font-mono text-slate-900">
                            {selectedLoan.id} ({tStatus(selectedLoan.status)})
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>Transfer Amount</span>
                          <span className="font-mono font-bold text-blue-700 tabular-nums">
                            {formatINR(Number(amount) || 0)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>Mode</span>
                          <span className="font-semibold text-amber-700">{t('pay.simulationLabel')}</span>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-500 pt-1.5 border-t border-slate-200 leading-relaxed">
                        {t('pay.confirmOwnershipNote')}
                      </p>
                      <label className="flex items-start gap-2 pt-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={transactionConfirmed}
                          onChange={(e) => setTransactionConfirmed(e.target.checked)}
                          className="mt-0.5 rounded border-slate-300"
                        />
                        <span className="text-[11px] font-medium text-slate-800">{t('pay.confirmCheckbox')}</span>
                      </label>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting || !selectedLoan || selectedLoan.status === 'Repaid' || !transactionConfirmed}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold transition-colors"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {selectedLoan?.status === 'Repaid'
                        ? 'Loan Fully Repaid'
                        : submitting
                          ? 'Initiating Checkout...'
                          : 'Proceed to Authorized Checkout'}
                    </span>
                  </button>
                </form>
              )}

              {latestReceipt && (
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2 text-xs">
                  <div className="font-bold text-emerald-900">
                    Official Bill Generated: {latestReceipt.receipt_number}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void viewReceiptPdf(latestReceipt.id, `${latestReceipt.receipt_number}.pdf`)}
                      className="px-2.5 py-1 rounded bg-white border border-emerald-300 font-semibold text-emerald-900"
                    >
                      View Receipt
                    </button>
                    <button
                      type="button"
                      onClick={() => void downloadReceiptPdf(latestReceipt.id, `${latestReceipt.receipt_number}.pdf`)}
                      className="px-2.5 py-1 rounded bg-[#0A1628] text-white font-semibold"
                    >
                      Download PDF
                    </button>
                    <button
                      type="button"
                      disabled={sendingKey === `${latestReceipt.id}-email`}
                      onClick={() => void sendReceiptChannel(latestReceipt.id, 'email')}
                      className="px-2.5 py-1 rounded bg-blue-600 text-white font-semibold"
                    >
                      Send Email
                    </button>
                  </div>
                  {providerStatus && (
                    <div className="text-[11px] text-slate-600">
                      Email: {providerStatus.emailConfigured ? providerStatus.emailProvider : 'Not Configured'}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Recurring Auto-Pay Mandate Authorization */}
            {selectedLoan && selectedLoan.status === 'Disbursed' && (
              <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                <div>
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Authorized Recurring Payment Mandate
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Explicit borrower authorization is required before automated installment debits can run.
                  </p>
                </div>

                {loanMandates.length > 0 && (
                  <div className="space-y-2">
                    {loanMandates.map((m) => (
                      <div key={m.id} className="p-3 rounded-lg border border-slate-200 bg-slate-50 text-xs space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-bold text-slate-900">
                            {m.id} · {m.paymentChannel}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                              m.status === 'ACTIVE'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : m.status === 'PAUSED'
                                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                                  : 'bg-slate-100 text-slate-600 border-slate-200'
                            }`}
                          >
                            {m.status}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600">
                          Ref {m.authorizationRef} · Max {formatINR(m.maxDebitAmount)} ({m.frequency}) · Authorized{' '}
                          {(m.consentTimestamp || m.createdAt).slice(0, 10)}
                        </div>
                        {m.status !== 'REVOKED' && m.status !== 'COMPLETED' && (
                          <div className="flex flex-wrap gap-2 pt-1">
                            {m.status === 'ACTIVE' && (
                              <button
                                type="button"
                                disabled={mandateBusy}
                                onClick={() => void handleExecuteMandateDue(m.id)}
                                className="px-2.5 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-semibold"
                              >
                                Run Due Debit (Simulated)
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={mandateBusy}
                              onClick={() =>
                                void handleUpdateMandate(m.id, m.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE')
                              }
                              className="px-2.5 py-1 rounded border border-slate-300 bg-white text-[11px] font-semibold"
                            >
                              {m.status === 'ACTIVE' ? 'Pause' : 'Resume'}
                            </button>
                            <button
                              type="button"
                              disabled={mandateBusy}
                              onClick={() => void handleUpdateMandate(m.id, 'REVOKED')}
                              className="px-2.5 py-1 rounded border border-red-200 bg-red-50 text-red-700 text-[11px] font-semibold"
                            >
                              Revoke
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {!loanMandates.some((m) => m.status === 'ACTIVE') && (
                  <form onSubmit={handleAuthorizeMandate} className="space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Mandate Channel</label>
                        <select
                          value={mandateChannel}
                          onChange={(e) => setMandateChannel(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                        >
                          <option value="Simulated UPI AutoPay">Simulated UPI AutoPay</option>
                          <option value="Simulated Bank eNACH">Simulated Bank eNACH</option>
                        </select>
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Account / VPA Mask</label>
                        <input
                          type="text"
                          value={mandateAccountMask}
                          onChange={(e) => setMandateAccountMask(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                        />
                      </div>
                    </div>
                    <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={mandateConsent}
                        onChange={(e) => setMandateConsent(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300"
                      />
                      <span className="text-[11px] text-slate-700 leading-relaxed">
                        I explicitly authorize FinTrust to debit scheduled {selectedLoan.repaymentFrequency || 'Monthly'} installments via {mandateChannel} (Simulation Mode — no live bank transfer occurs).
                      </span>
                    </label>
                    <button
                      type="submit"
                      disabled={mandateBusy || !mandateConsent}
                      className="w-full px-4 py-2 rounded-lg bg-[#0A1628] hover:bg-blue-700 disabled:opacity-50 text-white font-semibold"
                    >
                      {mandateBusy ? 'Authorizing...' : 'Authorize Auto-Pay Mandate'}
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 space-y-6">
            {/* Complete Amortization Schedule Card */}
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-blue-600" />
                  <span>Complete Amortization Repayment Schedule (Read-Only Statuses)</span>
                </h3>
                <span className="font-mono text-xs text-slate-500">{loanSchedules.length} installment(s)</span>
              </div>
              {loanSchedules.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Schedule is automatically generated when the lender approves the loan.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="pb-2 font-medium">#</th>
                        <th className="pb-2 font-medium">EMI Amount</th>
                        <th className="pb-2 font-medium">Principal / Int.</th>
                        <th className="pb-2 font-medium">Due Date</th>
                        <th className="pb-2 font-medium">Bal After</th>
                        <th className="pb-2 font-medium">Status</th>
                        <th className="pb-2 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {loanSchedules.map((s) => (
                        <tr key={s.id} className={selectedScheduleId === s.id ? 'bg-blue-50/40' : ''}>
                          <td className="py-2.5 font-mono font-semibold">#{s.installment_number}</td>
                          <td className="py-2.5 font-mono font-semibold tabular-nums">{formatINR(s.amount)}</td>
                          <td className="py-2.5 font-mono text-[11px] text-slate-500 tabular-nums">
                            {s.principal_component
                              ? `${formatINR(s.principal_component)} / ${formatINR(s.interest_component || 0)}`
                              : '—'}
                          </td>
                          <td className="py-2.5 font-mono">{s.due_date}</td>
                          <td className="py-2.5 font-mono text-slate-600 tabular-nums">
                            {s.remaining_balance_after !== undefined ? formatINR(s.remaining_balance_after) : '—'}
                          </td>
                          <td className="py-2.5">
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                                s.status === 'Paid'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : s.status === 'Overdue' || s.status === 'Failed'
                                    ? 'bg-red-50 text-red-700 border-red-200'
                                    : s.status === 'Due'
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-blue-50 text-blue-700 border-blue-200'
                              }`}
                            >
                              {s.status}
                            </span>
                          </td>
                          <td className="py-2.5 text-right">
                            {s.status !== 'Paid' && s.status !== 'Cancelled' ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedScheduleId(s.id);
                                  setAmount(String(Math.round(s.amount)));
                                  setPendingTx(null);
                                }}
                                className="px-2.5 py-1 rounded bg-blue-600 text-white text-[11px] font-semibold hover:bg-blue-700"
                              >
                                Select EMI
                              </button>
                            ) : (
                              <span className="font-mono text-[11px] text-emerald-700">
                                {s.paid_at ? s.paid_at.slice(0, 10) : 'Settled'}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Verified Gateway Transactions */}
            {transactions.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
                <h3 className="font-display text-base font-bold text-slate-900">
                  Payment Gateway &amp; Webhook Transactions
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="pb-2 font-medium">Transaction Ref</th>
                        <th className="pb-2 font-medium">Amount</th>
                        <th className="pb-2 font-medium">Gateway Mode</th>
                        <th className="pb-2 font-medium">Webhook</th>
                        <th className="pb-2 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {transactions.slice(0, 8).map((tx) => (
                        <tr key={tx.id}>
                          <td className="py-2.5 font-mono font-semibold text-slate-900">
                            <div>{tx.transactionRef}</div>
                            <div className="text-[10px] text-slate-400">{tx.loanId}</div>
                          </td>
                          <td className="py-2.5 font-mono font-semibold tabular-nums">{formatINR(tx.amount)}</td>
                          <td className="py-2.5 text-slate-600">{tx.gatewayMode}</td>
                          <td className="py-2.5 font-mono text-[11px]">
                            {tx.webhookVerified ? (
                              <span className="text-emerald-700 font-semibold">HMAC Verified</span>
                            ) : (
                              <span className="text-slate-400">Pending</span>
                            )}
                          </td>
                          <td className="py-2.5">
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                                tx.status === 'VERIFIED_PAID'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : tx.status === 'FAILED' || tx.status === 'REVERSED'
                                    ? 'bg-red-50 text-red-700 border-red-200'
                                    : tx.status === 'REFUNDED'
                                      ? 'bg-purple-50 text-purple-700 border-purple-200'
                                      : 'bg-amber-50 text-amber-800 border-amber-200'
                              }`}
                            >
                              {tx.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Verified Repayment History & PDF Bills */}
            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <h3 className="font-display text-base font-bold text-slate-900 mb-4">
                Verified Repayment History &amp; Official PDF Receipts
              </h3>
              {repayments.length === 0 ? (
                <p className="text-sm text-slate-500">No repayments recorded yet for this account.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs text-slate-500">
                        <th className="pb-3 font-medium">Loan / Receipt</th>
                        <th className="pb-3 font-medium text-right">Paid</th>
                        <th className="pb-3 font-medium text-right">New Balance</th>
                        <th className="pb-3 font-medium pl-4">Method / Status</th>
                        <th className="pb-3 font-medium text-right">Bill Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {repayments.map((r) => {
                        const rcpt = receipts.find((rc) => rc.id === r.receipt_id || rc.repayment_id === r.id) || null;
                        const receiptKey = r.receipt_id || rcpt?.id;
                        const receiptNum = r.receipt_number || rcpt?.receipt_number;
                        const isSuccess = (r.status || 'SUCCESS') === 'SUCCESS';
                        return (
                          <tr key={r.id}>
                            <td className="py-3 font-mono text-xs text-slate-900">
                              <div>{r.loan_id}</div>
                              <div className="text-[11px] text-blue-600">{receiptNum || r.id}</div>
                            </td>
                            <td
                              className={`py-3 text-right font-mono tabular-nums font-semibold ${
                                isSuccess ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {formatINR(r.amount)}
                            </td>
                            <td className="py-3 text-right font-mono tabular-nums text-slate-900">
                              {formatINR(r.remaining_balance)}
                            </td>
                            <td className="py-3 pl-4 text-xs">
                              <div className="text-slate-700">{r.payment_method || 'Simulated'}</div>
                              <span className="font-mono text-[10px] text-slate-500">{r.status || 'SUCCESS'}</span>
                            </td>
                            <td className="py-3 text-right whitespace-nowrap">
                              {isSuccess && receiptKey ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void viewReceiptPdf(receiptKey, `${receiptNum || r.id}.pdf`)}
                                    className="px-2 py-1 rounded border border-slate-200 text-[11px] font-semibold hover:bg-slate-50"
                                  >
                                    View
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void downloadReceiptPdf(receiptKey, `${receiptNum || r.id}.pdf`)}
                                    className="px-2 py-1 rounded border border-slate-200 text-[11px] font-semibold hover:bg-slate-50"
                                  >
                                    PDF
                                  </button>
                                  <button
                                    type="button"
                                    disabled={sendingKey === `${receiptKey}-email`}
                                    onClick={() => void sendReceiptChannel(receiptKey, 'email')}
                                    className="px-2 py-1 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-semibold"
                                  >
                                    Email
                                  </button>
                                </div>
                              ) : (
                                <span className="text-xs text-slate-400">No bill</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {receiptPreview && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setReceiptPreview(null)}
        >
          <div
            className="bg-white rounded-xl max-w-4xl w-full h-[85vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3 bg-[#0A1628] text-white flex items-center justify-between">
              <span className="text-sm font-semibold truncate">{receiptPreview.name}</span>
              <button
                type="button"
                aria-label="Close receipt preview"
                onClick={() => setReceiptPreview(null)}
                className="p-1 rounded hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 bg-slate-100 p-2">
              <iframe src={receiptPreview.url} title={receiptPreview.name} className="w-full h-full rounded bg-white" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
