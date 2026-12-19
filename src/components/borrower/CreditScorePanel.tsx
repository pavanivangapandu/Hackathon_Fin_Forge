import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  FileWarning,
  Gauge,
  History,
  Info,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../../context/AuthContext';
import {
  CreditDisputeRecord,
  CreditScoreHistoryEntry,
  CreditScoreRecord,
  RepaymentRecord,
  RepaymentScheduleRecord,
} from '../../types';
import { formatINR } from '../StatusText';

interface CreditScoreApiResponse {
  creditScore: CreditScoreRecord;
  history: CreditScoreHistoryEntry[];
  disputes: CreditDisputeRecord[];
  repayments?: RepaymentRecord[];
  schedules?: RepaymentScheduleRecord[];
  integrationStatus?: {
    bureauConfigured: boolean;
    paymentGatewayConfigured: boolean;
    gatewayProvider: string;
    blockchainMode: string;
    geminiConfigured: boolean;
  };
}

function categoryStyle(category: string): { text: string; bg: string; border: string; stroke: string } {
  switch (category) {
    case 'Excellent':
    case 'Very Good':
      return {
        text: 'text-emerald-800',
        bg: 'bg-emerald-50',
        border: 'border-emerald-200',
        stroke: '#0D9488',
      };
    case 'Good':
      return {
        text: 'text-blue-800',
        bg: 'bg-blue-50',
        border: 'border-blue-200',
        stroke: '#2563EB',
      };
    case 'Fair':
      return {
        text: 'text-amber-800',
        bg: 'bg-amber-50',
        border: 'border-amber-200',
        stroke: '#D97706',
      };
    default:
      return {
        text: 'text-red-800',
        bg: 'bg-red-50',
        border: 'border-red-200',
        stroke: '#DC2626',
      };
  }
}

export function CreditScorePanel() {
  const { apiFetch, notify } = useAuth();
  const [data, setData] = useState<CreditScoreApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);

  // Raise Dispute Form
  const [disputeType, setDisputeType] = useState('Credit Score Factor');
  const [disputeLoanId, setDisputeLoanId] = useState('');
  const [disputeDescription, setDisputeDescription] = useState('');
  const [disputeBusy, setDisputeBusy] = useState(false);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const res = await apiFetch<CreditScoreApiResponse>('/api/credit-score');
        setData(res);
      } catch (err: any) {
        if (!silent) notify('error', err.message || 'Unable to load FinChain Credit Score.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [apiFetch, notify]
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const borrowerLoanIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of data?.schedules || []) {
      if (s.loan_id) ids.add(s.loan_id);
    }
    for (const r of data?.repayments || []) {
      if (r.loan_id) ids.add(r.loan_id);
    }
    for (const h of data?.history || []) {
      if (h.loanId) ids.add(h.loanId);
    }
    return Array.from(ids);
  }, [data?.schedules, data?.repayments, data?.history]);

  async function handleGrantConsent() {
    setConsentBusy(true);
    try {
      const res = await apiFetch<{ creditScore: CreditScoreRecord }>('/api/credit-score/consent', {
        method: 'POST',
        body: JSON.stringify({ consentAccepted: true }),
      });
      setData((prev) => (prev ? { ...prev, creditScore: res.creditScore } : prev));
      notify(
        'success',
        'Explicit consent recorded for automated FinChain Credit Score (FCCS) & authorized bureau integration.'
      );
      await load(true);
    } catch (err: any) {
      notify('error', err.message || 'Failed to update credit scoring consent.');
    } finally {
      setConsentBusy(false);
    }
  }

  async function handleSubmitDispute(e: React.FormEvent) {
    e.preventDefault();
    if (disputeDescription.trim().length < 10) {
      notify('error', 'Please enter a clear dispute explanation (at least 10 characters).');
      return;
    }
    setDisputeBusy(true);
    try {
      await apiFetch('/api/credit-score/disputes', {
        method: 'POST',
        body: JSON.stringify({
          disputeType,
          loanId: disputeLoanId || undefined,
          description: disputeDescription.trim(),
        }),
      });
      notify('success', 'Dispute submitted to lender & compliance desk for review.');
      setDisputeDescription('');
      setDisputeLoanId('');
      await load(true);
    } catch (err: any) {
      notify('error', err.message || 'Failed to submit dispute.');
    } finally {
      setDisputeBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-44 bg-white border border-slate-200 rounded-xl animate-pulse" />
        <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  const cs = data?.creditScore;
  const history = data?.history || [];
  const disputes = data?.disputes || [];
  const bureauConfigured = Boolean(data?.integrationStatus?.bureauConfigured ?? cs?.bureauIntegrated);

  if (!cs) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-600">
        Unable to retrieve FinChain Credit Score (FCCS) record.
      </div>
    );
  }

  const style = categoryStyle(cs.scoreCategory);
  const clampedScore = Math.max(300, Math.min(900, cs.score));
  const pct = (clampedScore - 300) / 600;
  const arcRadius = 72;
  const arcCircumference = Math.PI * arcRadius;
  const dashOffset = arcCircumference * (1 - pct);

  const chartSeries = [...history]
    .reverse()
    .map((h) => ({
      date: new Date(h.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
      score: h.newScore,
      event: h.triggerEvent,
    }));

  if (chartSeries.length === 0) {
    chartSeries.push({
      date: 'Current',
      score: cs.score,
      event: 'INITIAL_SCORE',
    });
  }

  const factors = cs.breakdown?.factors || [];

  return (
    <div className="space-y-6">
      {/* Header & Refresh */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Gauge className="w-5 h-5 text-teal-600" />
            <h2 className="font-display text-xl font-bold text-slate-900">
              FinChain Credit Score (FCCS)
            </h2>
            <span className="px-2.5 py-0.5 rounded border border-teal-200 bg-teal-50 text-teal-800 text-[11px] font-semibold">
              {bureauConfigured ? 'Bureau Connected' : 'Simulated Engine'}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Automated 300–900 creditworthiness score computed exclusively by verified backend loan, KYC, and payment ledger events.
          </p>
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => void load(false)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Refreshing...' : 'Refresh Verified Score'}</span>
        </button>
      </div>

      {/* Transparency & Read-Only Notice */}
      <div className="grid lg:grid-cols-2 gap-4">
        <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/70 flex items-start gap-3 text-xs text-amber-950">
          <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Simulated Score Disclosure (Not Official CIBIL)</div>
            <p className="mt-0.5 leading-relaxed text-amber-900">
              {bureauConfigured
                ? 'Authorized credit bureau integration is enabled with explicit user consent alongside FinChain verified ledger metrics.'
                : 'FinChain Credit Score (FCCS) is a prototype automated score calculated strictly from verified FinTrust records. No external credit bureau API key is configured, so this score is clearly labeled as simulated and is not an official CIBIL score.'}
            </p>
          </div>
        </div>

        <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 flex items-start justify-between gap-4 text-xs">
          <div className="flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-slate-900">Backend-Controlled &amp; Read-Only</div>
              <p className="mt-0.5 text-slate-600 leading-relaxed">
                Credit score, repayment history, and schedule statuses cannot be manually edited. Consent status:{' '}
                <strong className={cs.consentGranted ? 'text-emerald-700' : 'text-amber-700'}>
                  {cs.consentGranted
                    ? `Authorized (${cs.consentTimestamp ? cs.consentTimestamp.slice(0, 10) : 'Active'})`
                    : 'Pending Explicit Consent'}
                </strong>
              </p>
            </div>
          </div>
          {!cs.consentGranted ? (
            <button
              type="button"
              disabled={consentBusy}
              onClick={() => void handleGrantConsent()}
              className="px-3 py-1.5 rounded-lg bg-[#0A1628] hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
            >
              {consentBusy ? 'Authorizing...' : 'Grant Consent'}
            </button>
          ) : (
            <span className="px-2.5 py-1 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-[11px] font-semibold whitespace-nowrap shrink-0">
              Consent Active
            </span>
          )}
        </div>
      </div>

      {/* Overdue Alert Banner */}
      {cs.overdueCount > 0 && (
        <div className="p-4 rounded-xl border border-red-200 bg-red-50 flex items-center justify-between gap-4 text-xs text-red-900">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
            <div>
              <div className="font-bold">
                {cs.overdueCount} Overdue Payment{cs.overdueCount > 1 ? 's' : ''} Detected (
                {formatINR(cs.overdueAmount)})
              </div>
              <p className="text-red-800 mt-0.5">
                Overdue installments reduce your FinChain Credit Score automatically until settled through a verified payment confirmation.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Score Hero Gauge + Key Metrics */}
      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-[#0A1628] text-white rounded-xl p-6 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-[11px] font-mono uppercase tracking-wider text-teal-300">
                FinChain Credit Score
              </span>
              <h3 className="font-display text-lg font-bold mt-0.5">FCCS Verified Rating</h3>
            </div>
            <span className={`px-2.5 py-1 rounded border text-xs font-semibold ${style.bg} ${style.text} ${style.border}`}>
              {cs.scoreCategory}
            </span>
          </div>

          <div className="my-5 flex flex-col items-center">
            <svg viewBox="0 0 180 105" className="w-56 h-32 overflow-visible" aria-label={`FCCS score ${cs.score}`}>
              <path
                d="M 18 90 A 72 72 0 0 1 162 90"
                fill="none"
                stroke="#1E293B"
                strokeWidth="14"
                strokeLinecap="round"
              />
              <path
                d="M 18 90 A 72 72 0 0 1 162 90"
                fill="none"
                stroke={style.stroke}
                strokeWidth="14"
                strokeLinecap="round"
                strokeDasharray={arcCircumference}
                strokeDashoffset={dashOffset}
              />
              <text
                x="90"
                y="74"
                textAnchor="middle"
                fill="#FFFFFF"
                fontSize="30"
                fontWeight="700"
                fontFamily="monospace"
              >
                {cs.score}
              </text>
              <text x="90" y="92" textAnchor="middle" fill="#94A3B8" fontSize="10" fontFamily="monospace">
                Range 300 – 900
              </text>
            </svg>

            <div className="flex items-center gap-2 text-xs mt-1">
              {cs.scoreDelta >= 0 ? (
                <span className="inline-flex items-center gap-1 font-mono font-semibold text-teal-300 tabular-nums">
                  <ArrowUpRight className="w-3.5 h-3.5" />+{cs.scoreDelta} pts vs previous ({cs.previousScore})
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 font-mono font-semibold text-rose-300 tabular-nums">
                  <ArrowDownRight className="w-3.5 h-3.5" />
                  {cs.scoreDelta} pts vs previous ({cs.previousScore})
                </span>
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-800 text-xs space-y-1 text-slate-300">
            <div className="flex justify-between">
              <span className="text-slate-400">Latest Change Reason</span>
              <span className="font-mono text-[11px] text-slate-200">{cs.dataSource}</span>
            </div>
            <p className="text-slate-300 leading-relaxed">{cs.lastReason}</p>
          </div>
        </div>

        {/* Verified Credit Telemetry Grid */}
        <div className="lg:col-span-7 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">On-Time Payment %</div>
            <div className="font-mono text-2xl font-bold text-teal-700 mt-2 tabular-nums">
              {cs.onTimeRate.toFixed(1)}%
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              {cs.onTimePayments} on-time · {cs.latePayments} late · {cs.missedPayments} missed
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Total Loans Completed</div>
            <div className="font-mono text-2xl font-bold text-slate-900 mt-2 tabular-nums">
              {cs.completedLoans}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">Fully settled facilities</div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Active Loans</div>
            <div className="font-mono text-2xl font-bold text-blue-700 mt-2 tabular-nums">
              {cs.activeLoans}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">Approved / Disbursed</div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Outstanding Loan Amount</div>
            <div className="font-mono text-2xl font-bold text-slate-900 mt-2 tabular-nums">
              {formatINR(cs.outstandingAmount)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">Verified unpaid principal</div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Upcoming EMI</div>
            <div className="font-mono text-2xl font-bold text-purple-700 mt-2 tabular-nums">
              {formatINR(cs.upcomingEmiAmount)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1 font-mono">
              {cs.upcomingDueDate ? `Due ${cs.upcomingDueDate}` : 'No pending installment'}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Overdue Payments</div>
            <div
              className={`font-mono text-2xl font-bold mt-2 tabular-nums ${
                cs.overdueCount > 0 ? 'text-red-600' : 'text-emerald-700'
              }`}
            >
              {cs.overdueCount}
            </div>
            <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
              {cs.overdueCount > 0 ? `${formatINR(cs.overdueAmount)} past due` : 'Zero overdue items'}
            </div>
          </div>

          <div className="sm:col-span-2 lg:col-span-3 bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900">
                  FinChain Credit Score History Graph
                </h3>
                <p className="text-xs text-slate-500">
                  Every verified repayment, disbursement, overdue check, or settlement updates your historical trajectory.
                </p>
              </div>
              <span className="font-mono text-xs text-slate-500 tabular-nums">{history.length} events</span>
            </div>
            <div className="h-52 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartSeries}>
                  <defs>
                    <linearGradient id="fccsGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0D9488" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#0D9488" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis domain={[300, 900]} tick={{ fontSize: 11, fill: '#64748B' }} />
                  <Tooltip
                    formatter={(val: any) => [`${val} FCCS`, 'Score']}
                    labelFormatter={(label) => `Date: ${label}`}
                  />
                  <Area
                    type="monotone"
                    dataKey="score"
                    stroke="#0D9488"
                    strokeWidth={2.5}
                    fill="url(#fccsGradient)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      </div>

      {/* Detailed Score Breakdown */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-bold text-slate-900">
              Detailed FCCS Score Breakdown
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {cs.breakdown?.summary ||
                'Transparent weighted scoring across verified behavioral and financial factors (scaled 300–900).'}
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500">
            Last recalculated {new Date(cs.calculatedAt).toLocaleString()}
          </span>
        </div>

        <div className="grid md:grid-cols-2 lg:grid-cols-5 gap-4">
          {factors.map((factor) => {
            const ratio = Math.min(100, Math.max(0, Math.round((factor.points / Math.max(1, factor.maxPoints)) * 100)));
            return (
              <div key={factor.key} className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 leading-snug">{factor.label}</span>
                  <span className="font-mono text-[11px] font-semibold text-purple-700 shrink-0">
                    {factor.weightPercent}%
                  </span>
                </div>
                <div className="flex items-baseline justify-between font-mono text-xs">
                  <span className="font-bold text-slate-900 tabular-nums">
                    {factor.points >= 0 ? `+${factor.points}` : factor.points} / {factor.maxPoints} pts
                  </span>
                  <span
                    className={`font-semibold tabular-nums ${
                      factor.status === 'negative'
                        ? 'text-red-700'
                        : factor.status === 'positive'
                          ? 'text-teal-700'
                          : 'text-slate-600'
                    }`}
                  >
                    {ratio}%
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      factor.status === 'negative' ? 'bg-red-600' : 'bg-teal-600'
                    }`}
                    style={{ width: `${ratio}%` }}
                  />
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">{factor.detail}</p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Score History Ledger + Raise Dispute */}
      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-blue-600" />
            <h3 className="font-display text-base font-bold text-slate-900">
              Credit Score Change Audit Log
            </h3>
          </div>
          {history.length === 0 ? (
            <p className="text-xs text-slate-500">No historical score transitions recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="pb-2.5 pr-3 font-medium">Event</th>
                    <th className="pb-2.5 pr-3 font-medium">Score Change</th>
                    <th className="pb-2.5 pr-3 font-medium">Delta</th>
                    <th className="pb-2.5 pr-3 font-medium">Verified Reason</th>
                    <th className="pb-2.5 font-medium">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {history.map((h) => (
                    <tr key={h.id}>
                      <td className="py-2.5 pr-3 font-mono text-[11px] font-semibold text-slate-800">
                        {h.triggerEvent}
                      </td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap">
                        {h.previousScore} → <strong className="text-slate-900">{h.newScore}</strong>
                      </td>
                      <td
                        className={`py-2.5 pr-3 font-mono font-bold tabular-nums ${
                          h.delta > 0 ? 'text-emerald-700' : h.delta < 0 ? 'text-red-600' : 'text-slate-500'
                        }`}
                      >
                        {h.delta > 0 ? `+${h.delta}` : h.delta}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-600 max-w-[240px]">{h.reason}</td>
                      <td className="py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {new Date(h.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Raise a Dispute Panel */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div>
            <div className="flex items-center gap-2">
              <FileWarning className="w-4 h-4 text-purple-600" />
              <h3 className="font-display text-base font-bold text-slate-900">
                Raise a Credit or Repayment Dispute
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              You cannot edit scores or payment records directly. Submit a formal dispute for lender &amp; compliance review.
            </p>
          </div>

          <form onSubmit={handleSubmitDispute} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Dispute Category</label>
                <select
                  value={disputeType}
                  onChange={(e) => setDisputeType(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="Credit Score Factor">Credit Score Factor</option>
                  <option value="Payment Transaction">Payment Transaction</option>
                  <option value="Repayment Schedule">Repayment Schedule</option>
                  <option value="Other Verified Record">Other Verified Record</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Related Loan (Optional)</label>
                <select
                  value={disputeLoanId}
                  onChange={(e) => setDisputeLoanId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono"
                >
                  <option value="">General Account / Score</option>
                  {borrowerLoanIds.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">Dispute Details *</label>
              <textarea
                rows={3}
                required
                minLength={10}
                value={disputeDescription}
                onChange={(e) => setDisputeDescription(e.target.value)}
                placeholder="Describe the discrepancy in your repayment record, transaction, or FCCS calculation (min 10 chars)..."
                className="w-full p-3 rounded-lg border border-slate-300"
              />
            </div>

            <button
              type="submit"
              disabled={disputeBusy}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#0A1628] hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{disputeBusy ? 'Submitting Dispute...' : 'Submit Official Dispute'}</span>
            </button>
          </form>

          {disputes.length > 0 && (
            <div className="pt-4 border-t border-slate-200 space-y-2.5">
              <div className="text-xs font-bold text-slate-900">Your Submitted Disputes ({disputes.length})</div>
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {disputes.map((d) => (
                  <div key={d.id} className="p-3 rounded-lg border border-slate-200 bg-slate-50 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-bold text-slate-900">
                        {d.id} · {d.disputeType}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                          d.status === 'RESOLVED'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : d.status === 'REJECTED'
                              ? 'bg-red-50 text-red-800 border-red-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        {d.status}
                      </span>
                    </div>
                    {d.loanId && (
                      <div className="font-mono text-[11px] text-slate-500">Loan: {d.loanId}</div>
                    )}
                    <p className="text-slate-700">{d.description}</p>
                    {d.resolutionNote && (
                      <p className="text-[11px] text-teal-800 bg-teal-50 border border-teal-200 rounded p-2 mt-1">
                        <CheckCircle2 className="w-3 h-3 inline mr-1" />
                        Resolution: {d.resolutionNote}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
