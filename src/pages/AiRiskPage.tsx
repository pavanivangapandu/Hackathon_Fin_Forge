import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BrainCircuit,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Database,
  Download,
  Info,
  Play,
  Search,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import {
  CreditPredictionResult,
  CreditRiskAssessmentRecord,
  CreditScoreRecord,
  DatasetRecord,
  DatasetResponse,
  LoanRecord,
  ModelEvaluationReport,
  RiskAdvisoryNotificationRecord,
  RiskCategory,
} from '../types';
import { formatINR, LoanStatusLabel, RiskCategoryLabel } from '../components/StatusText';

export function AiRiskAssessmentPage() {
  const { apiFetch, selectedLoanId, notify, language, t, tRisk, tStatus } = useAuth();
  const [loans, setLoans] = useState<LoanRecord[]>([]);
  const [activeLoanId, setActiveLoanId] = useState<string>('');
  const [report, setReport] = useState<ModelEvaluationReport | null>(null);
  const [creditScore, setCreditScore] = useState<CreditScoreRecord | null>(null);
  const [advisories, setAdvisories] = useState<RiskAdvisoryNotificationRecord[]>([]);
  const [assessments, setAssessments] = useState<CreditRiskAssessmentRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [simPrediction, setSimPrediction] = useState<CreditPredictionResult | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [loadedDatasetId, setLoadedDatasetId] = useState<string | null>(null);

  // Dataset table & filter state
  const [datasetData, setDatasetData] = useState<DatasetResponse | null>(null);
  const [datasetLoading, setDatasetLoading] = useState(false);
  const [datasetSplit, setDatasetSplit] = useState<'all' | 'test' | 'train'>('test');
  const [datasetRisk, setDatasetRisk] = useState<'all' | RiskCategory>('all');
  const [datasetMatch, setDatasetMatch] = useState<'all' | 'matched' | 'mismatched'>('all');
  const [datasetSearch, setDatasetSearch] = useState('');
  const [datasetPage, setDatasetPage] = useState(1);
  const [datasetPageSize, setDatasetPageSize] = useState(15);
  const [downloadingFormat, setDownloadingFormat] = useState<'csv' | 'json' | null>(null);

  // Interactive what-if inputs
  const [simIncome, setSimIncome] = useState('65000');
  const [simAmount, setSimAmount] = useState('30000');
  const [simDebt, setSimDebt] = useState('5000');
  const [simHistory, setSimHistory] = useState('88');
  const [simTenure, setSimTenure] = useState('12');
  const [simStability, setSimStability] = useState('3');
  const simulatorRef = React.useRef<HTMLFormElement | null>(null);

  const loadData = useCallback(async () => {
    const [loansRes, reportRes, advRes, scoreRes] = await Promise.all([
      apiFetch<{ loans: LoanRecord[] }>('/api/loans'),
      apiFetch<ModelEvaluationReport>('/api/ml/report'),
      apiFetch<{
        advisories: RiskAdvisoryNotificationRecord[];
        assessments: CreditRiskAssessmentRecord[];
        unreadCount: number;
      }>('/api/risk-advisories').catch(() => ({ advisories: [], assessments: [], unreadCount: 0 })),
      apiFetch<{ creditScore: CreditScoreRecord }>('/api/credit-score').catch(() => null),
    ]);

    setLoans(loansRes.loans);
    setReport(reportRes);
    setAdvisories(advRes.advisories || []);
    setAssessments(advRes.assessments || []);
    setUnreadCount(advRes.unreadCount || 0);
    if (scoreRes?.creditScore) {
      setCreditScore(scoreRes.creditScore);
    }

    const urlLoanParam =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('loanId') : null;
    const preferred =
      (urlLoanParam && loansRes.loans.find((l) => l.id === urlLoanParam)) ||
      (selectedLoanId && loansRes.loans.find((l) => l.id === selectedLoanId)) ||
      loansRes.loans[0];
    if (preferred) {
      setActiveLoanId(preferred.id);
    }
  }, [apiFetch, selectedLoanId]);

  useEffect(() => {
    loadData().catch((err: any) => notify('error', err.message || 'Failed to load AI assessment.'));
  }, [loadData, notify]);

  const loadDataset = useCallback(async () => {
    setDatasetLoading(true);
    try {
      const qs = new URLSearchParams({
        split: datasetSplit,
        risk: datasetRisk,
        match: datasetMatch,
        search: datasetSearch.trim(),
        page: String(datasetPage),
        pageSize: String(datasetPageSize),
      });
      const res = await fetch(`/api/ml/dataset?${qs.toString()}`);
      if (!res.ok) {
        throw new Error('Failed to load model dataset.');
      }
      const json = (await res.json()) as DatasetResponse;
      setDatasetData(json);
    } catch (err: any) {
      notify('error', err?.message || 'Unable to load dataset records.');
    } finally {
      setDatasetLoading(false);
    }
  }, [datasetSplit, datasetRisk, datasetMatch, datasetSearch, datasetPage, datasetPageSize, notify]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadDataset();
    }, datasetSearch ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [loadDataset, datasetSearch]);

  async function handleDownloadDataset(format: 'csv' | 'json', scope: 'full' | 'filtered') {
    setDownloadingFormat(format);
    try {
      const qs = new URLSearchParams({
        format,
        split: scope === 'full' ? 'all' : datasetSplit,
        risk: scope === 'full' ? 'all' : datasetRisk,
        match: scope === 'full' ? 'all' : datasetMatch,
        search: scope === 'full' ? '' : datasetSearch.trim(),
      });
      const res = await fetch(`/api/ml/dataset/download?${qs.toString()}`);
      if (!res.ok) {
        throw new Error('Dataset download failed.');
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      const label = scope === 'full' ? 'full' : datasetSplit;
      a.href = url;
      a.download = `fintrust-credit-risk-dataset-${label}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      notify(
        'success',
        `Downloaded ${scope === 'full' ? 'full 1,200-record' : 'filtered'} dataset as ${format.toUpperCase()}.`
      );
    } catch (err: any) {
      notify('error', err?.message || 'Unable to download dataset.');
    } finally {
      setDownloadingFormat(null);
    }
  }

  async function loadRecordInSimulator(rec: DatasetRecord) {
    setSimIncome(String(rec.monthlyIncome));
    setSimAmount(String(rec.requestedAmount));
    setSimDebt(String(rec.existingMonthlyDebt));
    setSimHistory(String(rec.repaymentHistoryScore));
    setSimTenure(String(rec.loanTenureMonths));
    setSimStability(String(rec.employmentStability));
    setLoadedDatasetId(rec.recordId);
    setSimLoading(true);
    try {
      const res = await apiFetch<{ prediction: CreditPredictionResult }>('/api/ml/predict', {
        method: 'POST',
        body: JSON.stringify({
          monthlyIncome: rec.monthlyIncome,
          requestedAmount: rec.requestedAmount,
          existingMonthlyDebt: rec.existingMonthlyDebt,
          repaymentHistoryScore: rec.repaymentHistoryScore,
          loanTenureMonths: rec.loanTenureMonths,
          employmentStability: rec.employmentStability,
        }),
      });
      setSimPrediction(res.prediction);
      simulatorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      notify(
        'success',
        `${rec.recordId} verified live: ${tRisk(res.prediction.riskCategory)} (${res.prediction.modelConfidence}% confidence).`
      );
    } catch (err: any) {
      notify('error', err?.message || 'Failed to verify dataset row.');
    } finally {
      setSimLoading(false);
    }
  }

  async function markAdvisoryRead(notifId: string | null) {
    if (!notifId) return;
    try {
      await apiFetch(`/api/notifications/${encodeURIComponent(notifId)}/read`, { method: 'PATCH' });
      await loadData();
    } catch (err: any) {
      notify('error', err.message || 'Unable to mark advisory read.');
    }
  }

  async function markAllAdvisoriesRead() {
    try {
      await apiFetch('/api/notifications/read-all', { method: 'PATCH' });
      await loadData();
      notify('success', 'All advisories marked as read.');
    } catch (err: any) {
      notify('error', err.message || 'Unable to mark advisories read.');
    }
  }

  const selectedLoan = loans.find((l) => l.id === activeLoanId) || null;
  const activeAssessment =
    assessments.find((a) => a.loanId === activeLoanId) || null;
  const displayedPrediction = simPrediction || selectedLoan?.riskPrediction || null;

  async function runSimulator(e: React.FormEvent) {
    e.preventDefault();
    setSimLoading(true);
    try {
      const res = await apiFetch<{ prediction: CreditPredictionResult }>('/api/ml/predict', {
        method: 'POST',
        body: JSON.stringify({
          monthlyIncome: Number(simIncome),
          requestedAmount: Number(simAmount),
          existingMonthlyDebt: Number(simDebt),
          repaymentHistoryScore: Number(simHistory),
          loanTenureMonths: Number(simTenure),
          employmentStability: Number(simStability),
        }),
      });
      setSimPrediction(res.prediction);
      setLoadedDatasetId(null);
      notify('info', `Simulated prediction: ${tRisk(res.prediction.riskCategory)}`);
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setSimLoading(false);
    }
  }

  const probData = displayedPrediction
    ? [
        { name: tRisk('Low Risk'), value: Math.round(displayedPrediction.probabilities.low * 100), color: '#16a34a' },
        { name: tRisk('Medium Risk'), value: Math.round(displayedPrediction.probabilities.medium * 100), color: '#d97706' },
        { name: tRisk('High Risk'), value: Math.round(displayedPrediction.probabilities.high * 100), color: '#dc2626' },
      ]
    : [];

  const confidencePct = displayedPrediction
    ? Math.round(
        (displayedPrediction.modelConfidence ??
          Math.max(
            displayedPrediction.probabilities.low,
            displayedPrediction.probabilities.medium,
            displayedPrediction.probabilities.high
          )) * 100
      )
    : activeAssessment
      ? Math.round(activeAssessment.modelConfidence * 100)
      : 0;

  const localizedExplanationText =
    displayedPrediction?.localizedExplanations?.[language] ||
    activeAssessment?.explanationI18n?.[language] ||
    displayedPrediction?.explanation ||
    activeAssessment?.explanation ||
    '';

  const positiveDrivers =
    displayedPrediction?.positiveDrivers ||
    activeAssessment?.positiveDrivers ||
    displayedPrediction?.featureImpacts.filter((f) => f.impactDirection === 'positive').map((f) => `${f.label}: ${f.note}`) ||
    [];

  const riskDrivers =
    displayedPrediction?.riskDrivers ||
    activeAssessment?.riskDrivers ||
    displayedPrediction?.featureImpacts.filter((f) => f.impactDirection === 'negative').map((f) => `${f.label}: ${f.note}`) ||
    [];

  // Tailored practical recommendations derived from real numeric drivers
  const recommendations: string[] = [];
  if (displayedPrediction) {
    if (displayedPrediction.debtToIncomeRatio > 0.35) {
      recommendations.push(
        `Lower projected Debt-to-Income from ${(displayedPrediction.debtToIncomeRatio * 100).toFixed(1)}% toward 35% by extending tenure or reducing requested principal.`
      );
    }
    if (displayedPrediction.riskCategory === 'High Risk') {
      recommendations.push(
        'Maintain uninterrupted on-time EMI payments on active facilities to raise your FinChain Credit Score (FCCS) and repayment consistency.'
      );
    }
    if (creditScore && creditScore.score < 680) {
      recommendations.push(
        `Current FinChain Credit Score (FCCS) is ${creditScore.score}. Reducing existing monthly obligations will lift future underwriting confidence.`
      );
    }
    if (recommendations.length === 0) {
      recommendations.push(
        'Your debt-to-income and repayment consistency metrics support healthy eligibility. Continue timely repayments via authorized schedules.'
      );
    }
  }

  return (
    <div className="space-y-8">
      {/* Header & Loan Selector */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">{t('ai.pageTitle')}</h2>
          <p className="text-sm text-slate-500 mt-1">{t('ai.pageSubtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {loans.length > 0 && (
            <select
              aria-label="Select loan application"
              value={activeLoanId}
              onChange={(e) => {
                setActiveLoanId(e.target.value);
                setSimPrediction(null);
              }}
              className="px-3.5 py-2 rounded-lg border border-slate-300 text-sm bg-white font-mono"
            >
              {loans.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.id} · {l.borrowerName} ({formatINR(l.requestedAmount)})
                </option>
              ))}
            </select>
          )}
          {simPrediction && (
            <button
              type="button"
              onClick={() => {
                setSimPrediction(null);
                setLoadedDatasetId(null);
              }}
              className="px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 whitespace-nowrap"
            >
              Reset to Saved Loan
            </button>
          )}
        </div>
      </div>

      {/* High-Risk Advisory Notification Inbox */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Bell className="w-4 h-4 text-red-600" />
            <h3 className="font-display text-base font-bold text-slate-900">{t('ai.advisoryInbox')}</h3>
            {unreadCount > 0 && (
              <span className="px-2 py-0.5 rounded-md border border-red-200 bg-red-50 text-red-700 font-mono text-[11px] font-bold tabular-nums">
                {unreadCount} {t('ai.unreadAdvisories')}
              </span>
            )}
          </div>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={() => void markAllAdvisoriesRead()}
              className="px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700"
            >
              {t('common.markAllRead')}
            </button>
          )}
        </div>

        {advisories.length === 0 ? (
          <p className="text-xs text-slate-500">{t('ai.noAdvisories')}</p>
        ) : (
          <div className="space-y-3">
            {advisories.map((adv) => (
              <div
                key={adv.id}
                className={`p-4 rounded-xl border text-xs space-y-2 ${
                  adv.read
                    ? 'bg-slate-50 border-slate-200 text-slate-700'
                    : 'bg-red-50/70 border-red-200 text-slate-900'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-red-700">{adv.loanId}</span>
                    <span className="px-2 py-0.5 rounded-md border border-red-200 bg-white text-red-700 font-semibold text-[11px]">
                      {tRisk(adv.riskCategory)}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      Lang: {adv.languageCode.toUpperCase()} · Email: {adv.emailStatus} · SMS: {adv.smsStatus}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500">{adv.createdAt.slice(0, 10)}</span>
                </div>
                <div className="font-semibold text-sm text-slate-900">{adv.subject}</div>
                <p className="leading-relaxed text-slate-700">{adv.messageBody}</p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveLoanId(adv.loanId);
                      setSimPrediction(null);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#0A1628] hover:bg-slate-800 text-white font-semibold"
                  >
                    {t('common.readMore')}
                  </button>
                  {!adv.read && adv.inAppNotificationId && (
                    <button
                      type="button"
                      onClick={() => void markAdvisoryRead(adv.inAppNotificationId)}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 font-semibold text-slate-700"
                    >
                      {t('common.markRead')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Prototype & High-Risk Advisory Notices */}
      <div className="space-y-3">
        {displayedPrediction?.riskCategory === 'High Risk' && (
          <div className="p-4 rounded-xl border border-red-200 bg-red-50/70 text-xs text-red-900 flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <span>{t('ai.advisoryDisclaimer')}</span>
          </div>
        )}
        <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-600 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
          <span>{t('ai.syntheticNotice')}</span>
        </div>
      </div>

      {displayedPrediction ? (
        <div className="grid lg:grid-cols-12 gap-6">
          {/* Prediction Result + Explanation + Positive/Risk Drivers */}
          <div className="lg:col-span-7 space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pb-4 border-b border-slate-200">
                <div>
                  <p className="text-[11px] text-slate-500">{t('ai.riskCategory')}</p>
                  <div className="mt-1">
                    <RiskCategoryLabel risk={displayedPrediction.riskCategory} />
                  </div>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">{t('ai.modelConfidence')}</p>
                  <p className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5">{confidencePct}%</p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">{t('ai.fccsScore')}</p>
                  <p className="font-mono text-lg font-bold text-blue-700 tabular-nums mt-0.5">
                    {creditScore ? creditScore.score : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">{t('ai.estimatedEmi')}</p>
                  <p className="font-mono text-base font-bold text-slate-900 tabular-nums mt-0.5">
                    {formatINR(displayedPrediction.proposedEmi)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">{t('ai.projectedDti')}</p>
                  <p className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                    {(displayedPrediction.debtToIncomeRatio * 100).toFixed(1)}%
                  </p>
                </div>
              </div>

              {displayedPrediction.treeVotes && (
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200 flex items-center justify-between">
                    <span className="text-emerald-800 font-medium">{tRisk('Low Risk')}</span>
                    <span className="font-mono font-bold text-emerald-900 tabular-nums">
                      {displayedPrediction.treeVotes.low}/15
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200 flex items-center justify-between">
                    <span className="text-amber-800 font-medium">{tRisk('Medium Risk')}</span>
                    <span className="font-mono font-bold text-amber-900 tabular-nums">
                      {displayedPrediction.treeVotes.medium}/15
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-red-50/70 border border-red-200 flex items-center justify-between">
                    <span className="text-red-800 font-medium">{tRisk('High Risk')}</span>
                    <span className="font-mono font-bold text-red-900 tabular-nums">
                      {displayedPrediction.treeVotes.high}/15
                    </span>
                  </div>
                </div>
              )}

              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-1.5">Why This Risk Category Was Assigned</h3>
                <p className="text-sm text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-lg p-4">
                  {localizedExplanationText}
                </p>
              </div>

              {/* Positive vs Risk-Elevating Indicators */}
              <div className="grid sm:grid-cols-2 gap-4">
                <div className="p-4 rounded-lg border border-emerald-200 bg-emerald-50/50 space-y-2">
                  <h4 className="text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                    <span>{t('ai.positiveDrivers')}</span>
                  </h4>
                  {positiveDrivers.length === 0 ? (
                    <p className="text-xs text-slate-500">No strong positive indicators identified in this profile.</p>
                  ) : (
                    <ul className="space-y-1.5 text-xs text-emerald-950 list-disc list-inside">
                      {positiveDrivers.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="p-4 rounded-lg border border-red-200 bg-red-50/50 space-y-2">
                  <h4 className="text-xs font-bold text-red-900 flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5 text-red-700" />
                    <span>{t('ai.riskDrivers')}</span>
                  </h4>
                  {riskDrivers.length === 0 ? (
                    <p className="text-xs text-slate-500">No major risk-elevating factors detected.</p>
                  ) : (
                    <ul className="space-y-1.5 text-xs text-red-950 list-disc list-inside">
                      {riskDrivers.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Personalized Action Plan */}
              <div className="p-4 rounded-lg border border-blue-200 bg-blue-50/50 space-y-2">
                <h4 className="text-xs font-bold text-blue-950 flex items-center gap-1.5">
                  <Compass className="w-3.5 h-3.5 text-blue-700" />
                  <span>{t('ai.recommendations')}</span>
                </h4>
                <ul className="space-y-1.5 text-xs text-slate-800 list-disc list-inside">
                  {recommendations.map((rec, i) => (
                    <li key={i}>{rec}</li>
                  ))}
                </ul>
              </div>

              {/* Factor-by-Factor Breakdown */}
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-3">Factor-by-Factor Impact Breakdown</h3>
                <div className="space-y-2.5">
                  {displayedPrediction.featureImpacts.map((f) => (
                    <div
                      key={f.feature}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-lg border border-slate-200 bg-white"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          {f.impactDirection === 'positive' ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          ) : f.impactDirection === 'neutral' ? (
                            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                          ) : (
                            <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
                          )}
                          <span className="text-sm font-semibold text-slate-900">{f.label}</span>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5 pl-6">{f.note}</p>
                      </div>
                      <div className="pl-6 sm:pl-0 text-left sm:text-right shrink-0">
                        <div className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                          {f.valueDisplay}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">
                          Model Weight {(f.importanceWeight * 100).toFixed(1)}%
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Probability Chart + Live Simulator */}
          <div className="lg:col-span-5 space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <h3 className="font-display text-base font-bold text-slate-900 mb-1">
                Ensemble Vote Distribution (%)
              </h3>
              <p className="text-xs text-slate-500 mb-4">
                {displayedPrediction.treesVoted} Random Forest decision trees voting across risk classes
              </p>
              <div className="h-52">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={probData} layout="vertical">
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis type="number" domain={[0, 100]} tick={{ fontSize: 11 }} />
                    <YAxis type="category" dataKey="name" width={104} tick={{ fontSize: 12 }} />
                    <Tooltip formatter={(v: any) => `${v}%`} />
                    <Bar dataKey="value" radius={[0, 4, 4, 0]}>
                      {probData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <form ref={simulatorRef} onSubmit={runSimulator} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-blue-600" />
                  <h3 className="font-display text-base font-bold text-slate-900">Test Model Live (What-If)</h3>
                </div>
                {loadedDatasetId && (
                  <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-700 font-mono text-[11px] font-semibold">
                    {loadedDatasetId}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">Monthly Income (₹)</span>
                  <input
                    type="number"
                    value={simIncome}
                    onChange={(e) => setSimIncome(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">Loan Amount (₹)</span>
                  <input
                    type="number"
                    value={simAmount}
                    onChange={(e) => setSimAmount(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">Existing Debt (₹)</span>
                  <input
                    type="number"
                    value={simDebt}
                    onChange={(e) => setSimDebt(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">Repayment Score (0-100)</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={simHistory}
                    onChange={(e) => setSimHistory(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">Tenure (Months)</span>
                  <input
                    type="number"
                    min={3}
                    max={60}
                    value={simTenure}
                    onChange={(e) => setSimTenure(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">Stability (0-3)</span>
                  <input
                    type="number"
                    min={0}
                    max={3}
                    value={simStability}
                    onChange={(e) => setSimStability(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={simLoading}
                className="w-full py-2.5 rounded-lg bg-[#0A1628] hover:bg-slate-800 text-white text-xs font-semibold transition-colors"
              >
                {simLoading ? 'Scoring...' : 'Run Random Forest Classifier'}
              </button>
            </form>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-600">
          Submit a loan application or use the What-If simulator below to inspect live ML credit risk predictions.
        </div>
      )}

      {/* Previous Risk Assessments & Loan Application Status History */}
      {loans.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h3 className="font-display text-base font-bold text-slate-900">{t('ai.previousHistory')}</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="pb-2.5 font-medium">Loan ID</th>
                  <th className="pb-2.5 font-medium">Amount</th>
                  <th className="pb-2.5 font-medium">Risk Classification</th>
                  <th className="pb-2.5 font-medium">Confidence / DTI</th>
                  <th className="pb-2.5 font-medium">Status</th>
                  <th className="pb-2.5 font-medium text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loans.map((l) => {
                  const rec = assessments.find((a) => a.loanId === l.id);
                  const conf = rec
                    ? Math.round(rec.modelConfidence * 100)
                    : Math.round(
                        (l.riskPrediction.modelConfidence ??
                          Math.max(
                            l.riskPrediction.probabilities.low,
                            l.riskPrediction.probabilities.medium,
                            l.riskPrediction.probabilities.high
                          )) * 100
                      );
                  return (
                    <tr
                      key={l.id}
                      onClick={() => {
                        setActiveLoanId(l.id);
                        setSimPrediction(null);
                      }}
                      className={`cursor-pointer hover:bg-slate-50 ${l.id === activeLoanId ? 'bg-blue-50/40' : ''}`}
                    >
                      <td className="py-2.5 font-mono font-semibold text-slate-900">{l.id}</td>
                      <td className="py-2.5 font-mono tabular-nums">{formatINR(l.requestedAmount)}</td>
                      <td className="py-2.5">
                        <RiskCategoryLabel risk={l.riskCategory} />
                      </td>
                      <td className="py-2.5 font-mono tabular-nums text-slate-600">
                        {conf}% · {(l.riskPrediction.debtToIncomeRatio * 100).toFixed(1)}% DTI
                      </td>
                      <td className="py-2.5">
                        <LoanStatusLabel status={l.status} />
                        <span className="sr-only">{tStatus(l.status)}</span>
                      </td>
                      <td className="py-2.5 text-right font-mono text-slate-500">{l.createdAt.slice(0, 10)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Model Evaluation Report & Confusion Matrix */}
      {report && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div className="flex items-center gap-3">
              <BrainCircuit className="w-5 h-5 text-blue-600" />
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Model Evaluation &amp; Validation Report
                </h3>
                <p className="text-xs text-slate-500">
                  {report.modelType} · {report.trainSize} Train / {report.testSize} Held-Out Test Samples
                </p>
              </div>
            </div>
            <div className="text-left md:text-right">
              <span className="text-xs text-slate-500">Test Set Accuracy</span>
              <div className="font-mono text-2xl font-bold text-emerald-700 tabular-nums">
                {(report.accuracy * 100).toFixed(1)}%
              </div>
            </div>
          </div>

          <div className="grid lg:grid-cols-12 gap-6">
            {/* 3x3 Confusion Matrix */}
            <div className="lg:col-span-6">
              <h4 className="text-sm font-semibold text-slate-900 mb-3">
                3×3 Confusion Matrix (Actual Rows vs Predicted Columns)
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-xs border border-slate-200 rounded-lg overflow-hidden">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="p-2.5 text-left border-b border-slate-200">Actual \ Predicted</th>
                      {report.classes.map((c) => (
                        <th key={c} className="p-2.5 text-center border-b border-slate-200">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.confusionMatrix.map((row, rIdx) => (
                      <tr key={report.classes[rIdx]} className="border-b border-slate-100 last:border-b-0">
                        <td className="p-2.5 font-semibold text-slate-800 bg-slate-50/50">
                          {report.classes[rIdx]}
                        </td>
                        {row.map((val, cIdx) => (
                          <td
                            key={cIdx}
                            className={`p-2.5 text-center font-mono tabular-nums font-semibold ${
                              rIdx === cIdx ? 'bg-blue-50 text-blue-800' : 'text-slate-600'
                            }`}
                          >
                            {val}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 text-left font-medium">Class</th>
                      <th className="py-2 text-right font-medium">Precision</th>
                      <th className="py-2 text-right font-medium">Recall</th>
                      <th className="py-2 text-right font-medium">F1-Score</th>
                      <th className="py-2 text-right font-medium">Support</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.classMetrics.map((m) => (
                      <tr key={m.riskClass}>
                        <td className="py-2 font-medium text-slate-800">{m.riskClass}</td>
                        <td className="py-2 text-right font-mono tabular-nums">{(m.precision * 100).toFixed(1)}%</td>
                        <td className="py-2 text-right font-mono tabular-nums">{(m.recall * 100).toFixed(1)}%</td>
                        <td className="py-2 text-right font-mono tabular-nums">{(m.f1Score * 100).toFixed(1)}%</td>
                        <td className="py-2 text-right font-mono tabular-nums">{m.support}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Global Feature Importances & Fairness */}
            <div className="lg:col-span-6 space-y-5">
              <div>
                <h4 className="text-sm font-semibold text-slate-900 mb-3">Global Gini Feature Importances</h4>
                <div className="h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={report.featureImportances.map((f) => ({
                        name: f.label,
                        pct: Number((f.importance * 100).toFixed(1)),
                      }))}
                      layout="vertical"
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis type="number" tick={{ fontSize: 11 }} />
                      <YAxis type="category" dataKey="name" width={165} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(v: any) => `${v}%`} />
                      <Bar dataKey="pct" fill="#2563eb" radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                <h4 className="text-xs font-semibold text-slate-900">
                  Fairness Safeguard — Excluded Sensitive Attributes
                </h4>
                <p className="text-xs text-slate-600 mt-1">
                  {report.sensitiveAttributesExcluded.join(' · ')}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Training & Test Dataset Matched With Model Predictions */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex items-start gap-3">
            <Database className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="font-display text-lg font-bold text-slate-900">
                Training &amp; Prediction Dataset
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Exact 1,200-record dataset used to train and evaluate the 15-tree Random Forest classifier. Each row displays the model&apos;s actual prediction, confidence, and tree votes matching the confusion matrix above.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={downloadingFormat !== null}
              onClick={() => void handleDownloadDataset('csv', 'full')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0A1628] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloadingFormat === 'csv' ? 'Preparing...' : 'Download Full CSV (1,200)'}</span>
            </button>
            <button
              type="button"
              disabled={downloadingFormat !== null}
              onClick={() => void handleDownloadDataset('json', 'full')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 text-xs font-semibold whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloadingFormat === 'json' ? 'Preparing...' : 'JSON'}</span>
            </button>
            {(datasetSplit !== 'all' || datasetRisk !== 'all' || datasetMatch !== 'all' || datasetSearch.trim()) &&
              datasetData &&
              datasetData.filteredCount < datasetData.totalRecords && (
                <button
                  type="button"
                  disabled={downloadingFormat !== null}
                  onClick={() => void handleDownloadDataset('csv', 'filtered')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 text-blue-800 text-xs font-semibold whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Filtered CSV ({datasetData.filteredCount})</span>
                </button>
              )}
          </div>
        </div>

        {/* Summary Metrics Strip */}
        {datasetData && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">Total Dataset Records</div>
              <div className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                {datasetData.totalRecords.toLocaleString('en-IN')}
              </div>
              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                {datasetData.trainCount} Train · {datasetData.testCount} Test
              </div>
            </div>
            <div className="p-3 rounded-lg bg-emerald-50/70 border border-emerald-200">
              <div className="text-[11px] text-emerald-800">Test Set Prediction Match</div>
              <div className="font-mono text-lg font-bold text-emerald-900 tabular-nums mt-0.5">
                {(datasetData.testAccuracy * 100).toFixed(1)}%
              </div>
              <div className="text-[11px] font-mono text-emerald-800 mt-0.5">
                {datasetData.testMatchCount} / {datasetData.testCount} exact matches
              </div>
            </div>
            <div className="p-3 rounded-lg bg-blue-50/60 border border-blue-200">
              <div className="text-[11px] text-blue-800">Full Dataset Match</div>
              <div className="font-mono text-lg font-bold text-blue-900 tabular-nums mt-0.5">
                {(datasetData.overallAccuracy * 100).toFixed(1)}%
              </div>
              <div className="text-[11px] font-mono text-blue-800 mt-0.5">
                {datasetData.overallMatchCount} / {datasetData.totalRecords} matched
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">Predicted Class Distribution</div>
              <div className="mt-1 space-y-0.5 font-mono text-[11px] tabular-nums text-slate-700">
                <div>Low: {datasetData.classCounts.predicted.low} · Med: {datasetData.classCounts.predicted.medium} · High: {datasetData.classCounts.predicted.high}</div>
                <div className="text-slate-500">
                  Actual: {datasetData.classCounts.actual.low} / {datasetData.classCounts.actual.medium} / {datasetData.classCounts.actual.high}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Filters */}
        <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div className="relative lg:col-span-2">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={datasetSearch}
              onChange={(e) => {
                setDatasetSearch(e.target.value);
                setDatasetPage(1);
              }}
              placeholder="Search Record ID (e.g. FT-DS-0961), income, amount..."
              className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-300 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <select
            aria-label="Filter dataset split"
            value={datasetSplit}
            onChange={(e) => {
              setDatasetSplit(e.target.value as 'all' | 'test' | 'train');
              setDatasetPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs"
          >
            <option value="test">Test Set Only (240)</option>
            <option value="train">Train Set Only (960)</option>
            <option value="all">All Records (1,200)</option>
          </select>
          <select
            aria-label="Filter risk category"
            value={datasetRisk}
            onChange={(e) => {
              setDatasetRisk(e.target.value as 'all' | RiskCategory);
              setDatasetPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs"
          >
            <option value="all">All Risk Classes</option>
            <option value="Low Risk">Low Risk</option>
            <option value="Medium Risk">Medium Risk</option>
            <option value="High Risk">High Risk</option>
          </select>
          <select
            aria-label="Filter prediction match"
            value={datasetMatch}
            onChange={(e) => {
              setDatasetMatch(e.target.value as 'all' | 'matched' | 'mismatched');
              setDatasetPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs"
          >
            <option value="all">All Predictions</option>
            <option value="matched">Exact Matches Only</option>
            <option value="mismatched">Mismatches Only</option>
          </select>
        </div>

        {/* Data Table */}
        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Record ID</th>
                <th className="py-2.5 px-2 font-medium text-right whitespace-nowrap">Income</th>
                <th className="py-2.5 px-2 font-medium text-right whitespace-nowrap">Loan / Tenure</th>
                <th className="py-2.5 px-2 font-medium text-right whitespace-nowrap">Debt</th>
                <th className="py-2.5 px-2 font-medium text-right whitespace-nowrap">Repay Score</th>
                <th className="py-2.5 px-2 font-medium whitespace-nowrap">Stability</th>
                <th className="py-2.5 px-2 font-medium text-right whitespace-nowrap">DTI</th>
                <th className="py-2.5 px-2 font-medium whitespace-nowrap">Actual</th>
                <th className="py-2.5 px-2 font-medium whitespace-nowrap">Predicted (Conf.)</th>
                <th className="py-2.5 px-2 font-medium text-center whitespace-nowrap">Votes L/M/H</th>
                <th className="py-2.5 px-2 font-medium text-center whitespace-nowrap">Match</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Verify</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {datasetLoading && !datasetData ? (
                <tr>
                  <td colSpan={12} className="py-8 text-center text-slate-500">
                    Loading training and prediction dataset...
                  </td>
                </tr>
              ) : datasetData && datasetData.records.length === 0 ? (
                <tr>
                  <td colSpan={12} className="py-8 text-center text-slate-500">
                    No dataset records match the current filters.
                  </td>
                </tr>
              ) : (
                datasetData?.records.map((rec) => (
                  <tr
                    key={rec.recordId}
                    className={`hover:bg-slate-50 ${
                      loadedDatasetId === rec.recordId ? 'bg-blue-50/50' : ''
                    }`}
                  >
                    <td className="py-2 px-3 whitespace-nowrap">
                      <div className="font-mono font-semibold text-slate-900">{rec.recordId}</div>
                      <div className="text-[10px] uppercase tracking-wide text-slate-400">
                        {rec.split}
                      </div>
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      {formatINR(rec.monthlyIncome)}
                    </td>
                    <td className="py-2 px-2 text-right whitespace-nowrap">
                      <div className="font-mono tabular-nums text-slate-800">
                        {formatINR(rec.requestedAmount)}
                      </div>
                      <div className="text-[10px] font-mono text-slate-400">
                        {rec.loanTenureMonths} mo
                      </div>
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {formatINR(rec.existingMonthlyDebt)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {rec.repaymentHistoryScore}/100
                    </td>
                    <td className="py-2 px-2 text-slate-600 whitespace-nowrap max-w-[130px] truncate" title={rec.employmentStabilityLabel}>
                      {rec.employmentStabilityLabel}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      {(rec.debtToIncomeRatio * 100).toFixed(1)}%
                    </td>
                    <td className="py-2 px-2 whitespace-nowrap">
                      <RiskCategoryLabel risk={rec.actualRisk} />
                    </td>
                    <td className="py-2 px-2 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <RiskCategoryLabel risk={rec.predictedRisk} />
                        <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                          {rec.modelConfidence}%
                        </span>
                      </div>
                    </td>
                    <td className="py-2 px-2 text-center font-mono text-[11px] tabular-nums text-slate-600 whitespace-nowrap">
                      {rec.treeVotes.low}/{rec.treeVotes.medium}/{rec.treeVotes.high}
                    </td>
                    <td className="py-2 px-2 text-center whitespace-nowrap">
                      {rec.predictionMatch ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Yes</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>Diff</span>
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void loadRecordInSimulator(rec)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-semibold text-slate-700"
                        title="Run this row live in the What-If simulator"
                      >
                        <Play className="w-3 h-3 text-blue-600" />
                        <span>Test</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {datasetData && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
            <div className="flex items-center gap-3">
              <span>
                Showing{' '}
                <strong className="font-mono text-slate-900">
                  {datasetData.filteredCount === 0
                    ? 0
                    : (datasetData.page - 1) * datasetData.pageSize + 1}
                  –
                  {Math.min(
                    datasetData.page * datasetData.pageSize,
                    datasetData.filteredCount
                  )}
                </strong>{' '}
                of <strong className="font-mono text-slate-900">{datasetData.filteredCount}</strong> records
              </span>
              <select
                aria-label="Rows per page"
                value={datasetPageSize}
                onChange={(e) => {
                  setDatasetPageSize(Number(e.target.value));
                  setDatasetPage(1);
                }}
                className="px-2 py-1 rounded border border-slate-300 bg-white font-mono text-[11px]"
              >
                <option value={15}>15 / page</option>
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
              </select>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={datasetData.page <= 1 || datasetLoading}
                onClick={() => setDatasetPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 font-semibold text-slate-700"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <span className="font-mono tabular-nums px-2">
                Page {datasetData.page} / {datasetData.totalPages}
              </span>
              <button
                type="button"
                disabled={datasetData.page >= datasetData.totalPages || datasetLoading}
                onClick={() => setDatasetPage((p) => Math.min(datasetData.totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 font-semibold text-slate-700"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
