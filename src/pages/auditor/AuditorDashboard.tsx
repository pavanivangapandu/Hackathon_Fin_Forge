import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  Lock,
  Search,
  ShieldCheck,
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
import { AuditorLayout } from '../../components/auditor/AuditorLayout';
import { useAuth } from '../../context/AuthContext';
import {
  ChainVerificationResult,
  ContractExecutionReceipt,
  IdentityVerificationRecord,
  IpfsDocumentRecord,
  LedgerBlock,
  LoanRecord,
  NotificationDeliveryLogRecord,
  NotificationProviderStatus,
  PaymentReceiptRecord,
  PaymentTransactionRecord,
  RepaymentRecord,
  RepaymentScheduleRecord,
  SignatureRecord,
  StoredDocumentRecord,
  UserProfile,
} from '../../types';

interface AuditEventRow {
  id: string;
  actor_id: string;
  actor_did: string;
  event_type: string;
  loan_id: string | null;
  target_id: string | null;
  status: string;
  details_json: string;
  timestamp: string;
}

interface SystemActivityLogRow {
  id: string;
  category: string;
  eventType: string;
  actor: string;
  targetId: string;
  status: string;
  summary: string;
  timestamp: string;
}

interface IdentityAuditEntry extends UserProfile {
  credentialVerification: {
    valid: boolean;
    recoveredAddress?: string;
    expectedAddress?: string;
  };
  kyc: IdentityVerificationRecord | null;
  signature: SignatureRecord | null;
}

interface AuditorOverviewResponse {
  stats: {
    totalBlockchainRecords: number;
    verifiedRecords: number;
    failedVerificationRecords: number;
    tamperedRecordsDetected: number;
    sandboxDetectionsLogged: number;
    totalLoanTransactions: number;
    smartContractExecutions: number;
    successfulTransactions: number;
    failedTransactions: number;
    documentsVerified: number;
    pendingAuditActivities: number;
  };
  ledgerBlocks: LedgerBlock[];
  verification: ChainVerificationResult;
  loans: LoanRecord[];
  repayments: RepaymentRecord[];
  repaymentSchedules?: RepaymentScheduleRecord[];
  paymentTransactions?: PaymentTransactionRecord[];
  creditScoreHistory?: Array<{
    id: string;
    user_id: string;
    loan_id: string | null;
    previous_score: number;
    new_score: number;
    delta: number;
    score_category: string;
    trigger_event: string;
    reason: string;
    created_at: string;
  }>;
  paymentReceipts?: PaymentReceiptRecord[];
  notificationDeliveryLogs?: NotificationDeliveryLogRecord[];
  providerStatus?: NotificationProviderStatus;
  contractExecutions: ContractExecutionReceipt[];
  contractArtifact: {
    contractName: string;
    contractAddress: string;
    compilerVersion: string;
    soliditySource: string;
  };
  ipfsDocuments: IpfsDocumentRecord[];
  uploadedDocuments: StoredDocumentRecord[];
  identityAudit: IdentityAuditEntry[];
  auditEvents: AuditEventRow[];
  systemActivityLogs: SystemActivityLogRow[];
}

interface LoanTimelineResponse {
  loan: LoanRecord;
  completedStages: number;
  totalStages: number;
  stages: Array<{
    stageNumber: number;
    key: string;
    title: string;
    occurred: boolean;
    status: string;
    timestamp: string | null;
    actorDid: string | null;
    txId: string | null;
    details: string;
  }>;
}

function formatInr(val: number): string {
  return `₹${Math.round(Number(val || 0)).toLocaleString('en-IN')}`;
}

function badgeClass(status: string): string {
  switch (status) {
    case 'VERIFIED':
    case 'VERIFIED_PAID':
    case 'VALID':
    case 'COMPLETED':
    case 'SUCCESS':
    case 'MATCHED':
    case 'Verified':
    case 'Repaid':
    case 'Approved':
    case 'Paid':
    case 'SENT':
    case 'DELIVERED_IN_APP':
    case 'ACTIVE':
    case 'RESOLVED':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'FAILED':
    case 'Failed':
    case 'INVALID':
    case 'REVERTED':
    case 'REVERSED':
    case 'TAMPER_DETECTED':
    case 'REJECTED':
    case 'Rejected':
    case 'Overdue':
    case 'MISMATCH':
    case 'REVOKED':
      return 'bg-red-50 text-red-800 border-red-200';
    case 'REFUNDED':
      return 'bg-purple-50 text-purple-800 border-purple-200';
    case 'Disbursed':
    case 'GENERATED':
    case 'Upcoming':
      return 'bg-blue-50 text-blue-800 border-blue-200';
    case 'PENDING':
    case 'Pending':
    case 'Due':
    case 'INITIATED':
    case 'OPEN':
    case 'UNDER_REVIEW':
    case 'Under Review':
    case 'NOT_CONFIGURED':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

export function AuditorDashboard() {
  const { user, token, apiFetch, notify, auditorSection, setAuditorSection } = useAuth();
  const section = auditorSection;
  const setSection = setAuditorSection;

  const [data, setData] = useState<AuditorOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Explorer & Hash inspection
  const [blockSearch, setBlockSearch] = useState('');
  const [inspectedBlock, setInspectedBlock] = useState<LedgerBlock | null>(null);

  // Timeline
  const [timelineLoanId, setTimelineLoanId] = useState('');
  const [timelineData, setTimelineData] = useState<LoanTimelineResponse | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(false);

  // Tamper sandbox
  const [sandboxTxId, setSandboxTxId] = useState('');
  const [sandboxValue, setSandboxValue] = useState('TAMPERED_DISBURSEMENT_999999');
  const [sandboxResult, setSandboxResult] = useState<any>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Smart contract filter
  const [contractFilter, setContractFilter] = useState<'ALL' | 'SUCCESS' | 'REVERTED'>('ALL');
  const [contractSearch, setContractSearch] = useState('');

  // Document & receipt verification results
  const [docVerifyResults, setDocVerifyResults] = useState<Record<string, any>>({});
  const [receiptVerifyResults, setReceiptVerifyResults] = useState<Record<string, any>>({});
  const [previewBlob, setPreviewBlob] = useState<{ url: string; mime: string; name: string } | null>(null);

  // Audit reports
  const [reportScopeLoanId, setReportScopeLoanId] = useState('ALL');
  const [reportPreview, setReportPreview] = useState<any>(null);

  // System activity log filter
  const [logCategoryFilter, setLogCategoryFilter] = useState('ALL');

  const loadOverview = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const res = await apiFetch<AuditorOverviewResponse>('/api/auditor/overview');
        setData(res);
        if (!timelineLoanId && res.loans.length > 0) {
          setTimelineLoanId(res.loans[0].id);
        }
        if (!sandboxTxId && res.ledgerBlocks.length > 0) {
          setSandboxTxId(res.ledgerBlocks[0].txId);
        }
      } catch (err: any) {
        if (!silent) notify('error', err.message || 'Failed to load auditor telemetry.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [apiFetch, notify, timelineLoanId, sandboxTxId]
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
    return () => {
      if (previewBlob?.url) URL.revokeObjectURL(previewBlob.url);
    };
  }, [previewBlob]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (previewBlob) setPreviewBlob(null);
        else if (inspectedBlock) setInspectedBlock(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewBlob, inspectedBlock]);

  const loadLoanTimeline = useCallback(
    async (loanId: string) => {
      if (!loanId) return;
      setTimelineLoading(true);
      try {
        const res = await apiFetch<LoanTimelineResponse>(`/api/auditor/loan-timeline/${encodeURIComponent(loanId)}`);
        setTimelineData(res);
      } catch (err: any) {
        notify('error', err.message || 'Unable to load loan timeline.');
      } finally {
        setTimelineLoading(false);
      }
    },
    [apiFetch, notify]
  );

  useEffect(() => {
    if (section === 'loan-timeline' && timelineLoanId) {
      void loadLoanTimeline(timelineLoanId);
    }
  }, [section, timelineLoanId, loadLoanTimeline]);

  async function handleRunVerifyLedger() {
    setBusyAction('verify-ledger');
    try {
      const res = await apiFetch<{ verification: ChainVerificationResult }>('/api/auditor/verify-ledger', {
        method: 'POST',
      });
      notify(
        res.verification.valid ? 'success' : 'error',
        res.verification.valid
          ? `All ${res.verification.checkedBlocks} blocks verified intact (hash, link, and ECDSA signature).`
          : `Verification detected ${res.verification.mismatches.length} integrity mismatch(es).`
      );
      await loadOverview(false);
    } catch (err: any) {
      notify('error', err.message || 'Chain verification failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRunTamperSandbox() {
    setBusyAction('tamper-sandbox');
    try {
      const res = await apiFetch('/api/auditor/tamper-sandbox', {
        method: 'POST',
        body: JSON.stringify({
          txId: sandboxTxId || undefined,
          tamperedValue: sandboxValue.trim() || 'ALTERED_SANDBOX_AMOUNT_999999',
        }),
      });
      setSandboxResult(res);
      notify(
        'info',
        `Non-destructive tamper test detected ${res.sandboxVerification.mismatches.length} mismatch(es) on cloned record. Production chain intact.`
      );
      await loadOverview(true);
    } catch (err: any) {
      notify('error', err.message || 'Tamper sandbox execution failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVerifyDocument(docId: string) {
    setBusyAction(`verify-doc-${docId}`);
    try {
      const res = await apiFetch(`/api/auditor/verify-document/${encodeURIComponent(docId)}`, {
        method: 'POST',
      });
      setDocVerifyResults((prev) => ({ ...prev, [docId]: res }));
      notify(
        res.verified ? 'success' : 'error',
        res.verified
          ? `${res.fileName}: SHA-256 & CID integrity verified.`
          : `${res.fileName}: Integrity mismatch detected!`
      );
      await loadOverview(true);
    } catch (err: any) {
      notify('error', err.message || 'Document verification failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVerifyReceipt(receiptId: string) {
    setBusyAction(`verify-receipt-${receiptId}`);
    try {
      const res = await apiFetch(`/api/auditor/verify-receipt/${encodeURIComponent(receiptId)}`, {
        method: 'POST',
      });
      setReceiptVerifyResults((prev) => ({ ...prev, [receiptId]: res }));
      notify(
        res.verified ? 'success' : 'error',
        res.verified
          ? `${res.receiptNumber}: Payment receipt PDF SHA-256 & CID verified.`
          : `${res.receiptNumber}: Receipt integrity mismatch or missing PDF!`
      );
      await loadOverview(true);
    } catch (err: any) {
      notify('error', err.message || 'Receipt verification failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handlePreviewDocument(url: string, name: string) {
    try {
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(url, { headers, credentials: 'include' });
      if (!res.ok) throw new Error('Unable to retrieve document file.');
      const blob = await res.blob();
      setPreviewBlob({ url: URL.createObjectURL(blob), mime: blob.type, name });
    } catch (err: any) {
      notify('error', err.message || 'Preview failed.');
    }
  }

  async function handlePreviewAuditReport() {
    setBusyAction('preview-report');
    try {
      const res = await apiFetch(
        `/api/auditor/report/${encodeURIComponent(reportScopeLoanId || 'ALL')}?format=json&download=0`
      );
      setReportPreview(res);
      notify('success', `Generated audit preview for ${reportScopeLoanId}.`);
      await loadOverview(true);
    } catch (err: any) {
      notify('error', err.message || 'Failed to generate audit preview.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDownloadReport(format: 'json' | 'pdf') {
    setBusyAction(`download-${format}`);
    try {
      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
      const scope = encodeURIComponent(reportScopeLoanId || 'ALL');
      const res = await fetch(`/api/auditor/report/${scope}?format=${format}&download=1`, {
        headers,
        credentials: 'include',
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Download failed.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fintrust-audit-${reportScopeLoanId || 'ALL'}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify('success', `Downloaded ${format.toUpperCase()} audit report.`);
      await loadOverview(true);
    } catch (err: any) {
      notify('error', err.message || 'Report download failed.');
    } finally {
      setBusyAction(null);
    }
  }

  const blockStatusMap = useMemo(() => {
    const map = new Map<string, NonNullable<ChainVerificationResult['blockStatuses']>[number]>();
    for (const s of data?.verification.blockStatuses || []) {
      map.set(s.txId, s);
    }
    return map;
  }, [data?.verification.blockStatuses]);

  const effectiveSearch = (blockSearch || searchQuery).trim().toLowerCase();
  const globalQ = searchQuery.trim().toLowerCase();

  const filteredBlocks = useMemo(() => {
    return (data?.ledgerBlocks || []).filter((b) => {
      if (!effectiveSearch) return true;
      return (
        b.txId.toLowerCase().includes(effectiveSearch) ||
        b.loanId.toLowerCase().includes(effectiveSearch) ||
        b.eventType.toLowerCase().includes(effectiveSearch) ||
        b.currentHash.toLowerCase().includes(effectiveSearch) ||
        b.actorDid.toLowerCase().includes(effectiveSearch)
      );
    });
  }, [data?.ledgerBlocks, effectiveSearch]);

  const filteredLoans = useMemo(() => {
    return (data?.loans || []).filter((l) => {
      if (!globalQ) return true;
      return (
        l.id.toLowerCase().includes(globalQ) ||
        l.borrowerName.toLowerCase().includes(globalQ) ||
        l.borrowerDid.toLowerCase().includes(globalQ) ||
        (l.ipfsCid || '').toLowerCase().includes(globalQ) ||
        l.status.toLowerCase().includes(globalQ)
      );
    });
  }, [data?.loans, globalQ]);

  const filteredContracts = useMemo(() => {
    const q = (contractSearch || searchQuery).trim().toLowerCase();
    return (data?.contractExecutions || []).filter((c) => {
      if (contractFilter !== 'ALL' && c.status !== contractFilter) return false;
      if (q) {
        const loan = String(c.loan_id || c.loanId || '').toLowerCase();
        const method = String(c.method_name || c.methodName || '').toLowerCase();
        const hash = String(c.tx_hash || c.txHash || '').toLowerCase();
        if (!loan.includes(q) && !method.includes(q) && !hash.includes(q)) return false;
      }
      return true;
    });
  }, [data?.contractExecutions, contractFilter, contractSearch, searchQuery]);

  const eventChartData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of data?.ledgerBlocks || []) {
      counts.set(b.eventType, (counts.get(b.eventType) || 0) + 1);
    }
    return Array.from(counts.entries()).map(([event, count]) => ({ event, count }));
  }, [data?.ledgerBlocks]);

  const contractPieData = useMemo(() => {
    const s = data?.stats;
    return [
      { name: 'SUCCESS', value: s?.successfulTransactions || 0, fill: '#059669' },
      { name: 'REVERTED', value: s?.failedTransactions || 0, fill: '#DC2626' },
    ];
  }, [data?.stats]);

  const stats = data?.stats;

  return (
    <AuditorLayout
      activeSection={section}
      onSelectSection={setSection}
      tamperedCount={stats?.tamperedRecordsDetected ?? 0}
      chainValid={data?.verification.valid ?? true}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      onRefresh={() => void loadOverview(false)}
      refreshing={refreshing}
    >
      {loading && !data ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-sm text-slate-500">
          Loading cryptographic ledger &amp; audit telemetry...
        </div>
      ) : (
        <div className="space-y-6">
          {/* Read-only Compliance Banner */}
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-slate-700">
              <Lock className="w-3.5 h-3.5 text-cyan-700 shrink-0" />
              <span>
                Signed in as <strong className="text-slate-900">{user?.fullName}</strong> (Auditor). Strict{' '}
                <strong className="text-cyan-800">read-only cryptographic verification</strong> mode active — approvals,
                rejections, disbursements, repayments, and record edits are disabled across UI &amp; API.
              </span>
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              Validator: {data?.verification.validatorAddress}
            </span>
          </div>

          {/* 1. AUDITOR OVERVIEW */}
          {section === 'overview' && stats && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
                {[
                  { label: 'Total Blockchain Records', value: stats.totalBlockchainRecords, sub: 'Sealed blocks' },
                  { label: 'Verified Records', value: stats.verifiedRecords, sub: 'Hash + ECDSA valid' },
                  { label: 'Failed Verification Records', value: stats.failedVerificationRecords, sub: 'Production anomalies' },
                  {
                    label: 'Tampered Records Detected',
                    value: stats.tamperedRecordsDetected,
                    sub: `${stats.sandboxDetectionsLogged} sandbox tests`,
                  },
                  { label: 'Total Loan Transactions', value: stats.totalLoanTransactions, sub: 'Loans + disbursements + repays' },
                  { label: 'Smart Contract Executions', value: stats.smartContractExecutions, sub: 'Solidity EVM receipts' },
                  { label: 'Successful Transactions', value: stats.successfulTransactions, sub: 'Confirmed calls' },
                  { label: 'Failed Transactions', value: stats.failedTransactions, sub: 'Reverted invariants' },
                  { label: 'Documents Verified', value: stats.documentsVerified, sub: 'IPFS + KYC/Loan docs' },
                  { label: 'Pending Audit Activities', value: stats.pendingAuditActivities, sub: 'Open loans/docs' },
                ].map((kpi) => (
                  <div key={kpi.label} className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      {kpi.label}
                    </div>
                    <div className="font-mono text-2xl font-bold text-[#071326] mt-1.5 tabular-nums">
                      {kpi.value}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1 truncate">{kpi.sub}</div>
                  </div>
                ))}
              </div>

              <div className="grid lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 min-w-0">
                  <h2 className="font-display text-base font-bold text-[#071326]">
                    Ledger Block Distribution by Event Type
                  </h2>
                  <p className="text-xs text-slate-500 mb-4">
                    Real counts of sealed hash-chain events across identity, underwriting, contract, and IPFS layers
                  </p>
                  <div className="h-64 min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={eventChartData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis dataKey="event" tick={{ fontSize: 10, fill: '#475569' }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                        <Tooltip />
                        <Bar dataKey="count" name="Blocks" fill="#0891B2" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 min-w-0">
                  <h2 className="font-display text-base font-bold text-[#071326]">
                    Smart Contract Execution Outcomes
                  </h2>
                  <p className="text-xs text-slate-500 mb-4">
                    Ratio of SUCCESS executions vs REVERTED invariant guards
                  </p>
                  <div className="h-56 min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={contractPieData}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius={48}
                          outerRadius={76}
                          paddingAngle={3}
                        >
                          {contractPieData.map((e) => (
                            <Cell key={e.name} fill={e.fill} />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100 text-center text-xs font-mono">
                    <div>
                      <span className="text-slate-500 font-sans">SUCCESS: </span>
                      <strong className="text-emerald-700">{stats.successfulTransactions}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500 font-sans">REVERTED: </span>
                      <strong className="text-red-700">{stats.failedTransactions}</strong>
                    </div>
                  </div>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="text-xs">
                  <div className="font-display font-bold text-sm text-[#071326]">
                    Quick Cryptographic Actions (Non-Destructive)
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Validator Signer: <span className="font-mono text-slate-700">{data?.verification.validatorAddress}</span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={busyAction === 'verify-ledger'}
                    onClick={() => void handleRunVerifyLedger()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-700 hover:bg-cyan-800 text-white text-xs font-semibold"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Run Live Chain Verification</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSection('tamper-detection')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-800"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                    <span>Open Tamper Sandbox</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSection('audit-reports')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#06101E] hover:bg-slate-800 text-white text-xs font-semibold"
                  >
                    <FileCheck2 className="w-3.5 h-3.5" />
                    <span>Export Audit Report</span>
                  </button>
                </div>
              </div>
            </>
          )}

          {/* 2. BLOCKCHAIN EXPLORER */}
          {section === 'blockchain-explorer' && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#071326]">Blockchain Explorer</h2>
                  <p className="text-xs text-slate-500">
                    Click any block to inspect its SHA-256 preimage, payload JSON, previous hash link, and ECDSA validator signature.
                  </p>
                </div>
                <div className="relative w-full sm:w-72">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={blockSearch}
                    onChange={(e) => setBlockSearch(e.target.value)}
                    placeholder="Filter Tx ID, Loan ID, Event, Hash..."
                    className="w-full pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-200"
                  />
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
                        <th className="py-3 px-4">Event Type</th>
                        <th className="py-3 px-4">Prev Hash</th>
                        <th className="py-3 px-4">Current Hash</th>
                        <th className="py-3 px-4">ECDSA Sig</th>
                        <th className="py-3 px-4">Verification</th>
                        <th className="py-3 px-4 text-right">Inspect</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredBlocks.map((b) => {
                        const status = blockStatusMap.get(b.txId);
                        return (
                          <tr key={b.txId} className="hover:bg-slate-50">
                            <td className="py-3 px-4 font-mono font-bold">#{b.blockIndex}</td>
                            <td className="py-3 px-4 font-mono text-cyan-700 font-semibold">{b.txId}</td>
                            <td className="py-3 px-4 font-mono">{b.loanId}</td>
                            <td className="py-3 px-4 font-semibold text-slate-800">{b.eventType}</td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-500 max-w-[110px] truncate">
                              {b.previousHash}
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-700 max-w-[110px] truncate">
                              {b.currentHash}
                            </td>
                            <td className="py-3 px-4">
                              <span
                                className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(
                                  status?.signatureValid ? 'VALID' : 'INVALID'
                                )}`}
                              >
                                {status?.signatureValid ? 'VALID' : 'INVALID'}
                              </span>
                            </td>
                            <td className="py-3 px-4">
                              <span
                                className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(
                                  status?.verified ? 'VERIFIED' : 'FAILED'
                                )}`}
                              >
                                {status?.verified ? 'VERIFIED' : 'FAILED'}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-right">
                              <button
                                type="button"
                                onClick={() => setInspectedBlock(b)}
                                className="px-2.5 py-1 rounded bg-[#06101E] hover:bg-cyan-700 text-white text-[11px] font-semibold"
                              >
                                Inspect
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 3. ALL LOAN TRANSACTIONS */}
          {section === 'loan-transactions' && data && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h2 className="font-display text-lg font-bold text-[#071326]">All Loan Transactions (Read-Only)</h2>
                <p className="text-xs text-slate-500">
                  Cross-reference every loan application, principal, repayment progress, and anchored IPFS CID.
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Loan ID</th>
                        <th className="py-3 px-4">Borrower</th>
                        <th className="py-3 px-4">Requested</th>
                        <th className="py-3 px-4">Repaid</th>
                        <th className="py-3 px-4">Outstanding</th>
                        <th className="py-3 px-4">AI Risk</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4 text-right">Timeline</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredLoans.map((l) => (
                        <tr key={l.id}>
                          <td className="py-3 px-4 font-mono font-bold text-[#071326]">{l.id}</td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{l.borrowerName}</div>
                            <div className="text-[11px] font-mono text-slate-500">{l.borrowerDid}</div>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums">{formatInr(l.requestedAmount)}</td>
                          <td className="py-3 px-4 font-mono text-emerald-700 tabular-nums">{formatInr(l.totalRepaid)}</td>
                          <td className="py-3 px-4 font-mono tabular-nums">{formatInr(l.outstandingBalance)}</td>
                          <td className="py-3 px-4">{l.riskCategory}</td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${badgeClass(l.status)}`}>
                              {l.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setTimelineLoanId(l.id);
                                setSection('loan-timeline');
                              }}
                              className="px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 font-semibold text-cyan-700"
                            >
                              Trace 9 Stages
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

          {/* 4. 9-STAGE LOAN TIMELINE */}
          {section === 'loan-timeline' && data && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#071326]">
                    Chronological 9-Stage Loan Lifecycle Audit
                  </h2>
                  <p className="text-xs text-slate-500">
                    Displays only stages actually committed to SQLite &amp; blockchain; future or skipped stages remain uncompleted.
                  </p>
                </div>
                <select
                  value={timelineLoanId}
                  onChange={(e) => setTimelineLoanId(e.target.value)}
                  className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 bg-white"
                >
                  {data.loans.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.id} · {l.borrowerName} ({l.status})
                    </option>
                  ))}
                </select>
              </div>

              {timelineLoading ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
                  Reconstructing chronological timeline...
                </div>
              ) : timelineData ? (
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
                    <div>
                      <div className="font-mono text-xs text-cyan-700 font-bold">{timelineData.loan.id}</div>
                      <div className="font-display text-base font-bold text-[#071326]">
                        {timelineData.loan.borrowerName} · {timelineData.loan.purpose}
                      </div>
                    </div>
                    <div className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                      Occurred Stages: {timelineData.completedStages} / {timelineData.totalStages}
                    </div>
                  </div>

                  <div className="space-y-3">
                    {timelineData.stages.map((st) => (
                      <div
                        key={st.key}
                        className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          st.occurred
                            ? 'bg-white border-slate-200'
                            : 'bg-slate-50/80 border-dashed border-slate-200 opacity-80'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <div
                            className={`w-7 h-7 rounded-lg flex items-center justify-center font-mono text-xs font-bold shrink-0 ${
                              st.status === 'COMPLETED'
                                ? 'bg-emerald-600 text-white'
                                : st.status === 'REJECTED'
                                  ? 'bg-red-600 text-white'
                                  : 'bg-slate-200 text-slate-600'
                            }`}
                          >
                            {st.stageNumber}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-display font-bold text-sm text-[#071326]">{st.title}</span>
                              <span
                                className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(
                                  st.status
                                )}`}
                              >
                                {st.status}
                              </span>
                            </div>
                            <p className="text-xs text-slate-600 mt-0.5">{st.details}</p>
                            {st.txId && (
                              <div className="text-[11px] font-mono text-cyan-700 mt-1">Ref Tx: {st.txId}</div>
                            )}
                          </div>
                        </div>
                        <div className="text-right font-mono text-[11px] text-slate-500 shrink-0">
                          {st.timestamp ? st.timestamp.slice(0, 19).replace('T', ' ') : 'Not Occurred'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {/* 5. TRANSACTION VERIFICATION */}
          {section === 'transaction-verification' && data && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#071326]">
                    Live Cryptographic Transaction Verification
                  </h2>
                  <p className="text-xs text-slate-500">
                    Recomputes SHA-256 block hashes, previousHash links, and ECDSA validator signatures across all blocks.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyAction === 'verify-ledger'}
                  onClick={() => void handleRunVerifyLedger()}
                  className="px-4 py-2 rounded-lg bg-cyan-700 hover:bg-cyan-800 text-white text-xs font-semibold"
                >
                  {busyAction === 'verify-ledger' ? 'Verifying...' : 'Verify Full Ledger Now'}
                </button>
              </div>

              <div className="grid sm:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">Overall Chain Status</div>
                  <div
                    className={`font-display text-lg font-bold mt-1 ${
                      data.verification.valid ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {data.verification.valid ? 'INTACT (0 Mismatches)' : 'INTEGRITY ALERT'}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">Verified / Failed</div>
                  <div className="font-mono text-lg font-bold text-[#071326] mt-1 tabular-nums">
                    {data.verification.verifiedCount ?? data.verification.checkedBlocks} /{' '}
                    {data.verification.failedCount ?? 0}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">Validator Signer Address</div>
                  <div className="font-mono text-xs text-slate-800 mt-1 break-all">
                    {data.verification.validatorAddress}
                  </div>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Block #</th>
                        <th className="py-3 px-4">Tx ID</th>
                        <th className="py-3 px-4">Event</th>
                        <th className="py-3 px-4">SHA-256 Match</th>
                        <th className="py-3 px-4">Prev-Hash Link</th>
                        <th className="py-3 px-4">ECDSA Signature</th>
                        <th className="py-3 px-4">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs font-mono">
                      {(data.verification.blockStatuses || [])
                        .filter(
                          (bs) =>
                            !globalQ ||
                            bs.txId.toLowerCase().includes(globalQ) ||
                            bs.loanId.toLowerCase().includes(globalQ) ||
                            bs.eventType.toLowerCase().includes(globalQ)
                        )
                        .map((bs) => (
                          <tr key={bs.txId}>
                            <td className="py-3 px-4 font-bold">#{bs.blockIndex}</td>
                            <td className="py-3 px-4 text-cyan-700">{bs.txId}</td>
                            <td className="py-3 px-4 font-sans font-semibold text-slate-800">{bs.eventType}</td>
                            <td className="py-3 px-4">{bs.hashValid ? 'PASS' : 'FAIL'}</td>
                            <td className="py-3 px-4">{bs.linkValid ? 'PASS' : 'FAIL'}</td>
                            <td className="py-3 px-4">{bs.signatureValid ? 'PASS' : 'FAIL'}</td>
                            <td className="py-3 px-4">
                              <span
                                className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(
                                  bs.verified ? 'VERIFIED' : 'FAILED'
                                )}`}
                              >
                                {bs.verified ? 'VERIFIED' : 'FAILED'}
                              </span>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 6. HASH VERIFICATION */}
          {section === 'hash-verification' && data && (
            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#071326]">SHA-256 Preimage &amp; Hash Verification</h2>
                  <p className="text-xs text-slate-500">
                    Exact canonical pipe-delimited hashes and validator ECDSA verification per sealed ledger entry.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyAction === 'verify-ledger'}
                  onClick={() => void handleRunVerifyLedger()}
                  className="px-3.5 py-2 rounded-lg bg-cyan-700 hover:bg-cyan-800 text-white text-xs font-semibold"
                >
                  Re-Verify All Hashes
                </button>
              </div>
              <div className="space-y-3">
                {(data.verification.blockStatuses || [])
                  .filter(
                    (bs) =>
                      !globalQ ||
                      bs.txId.toLowerCase().includes(globalQ) ||
                      bs.storedHash.toLowerCase().includes(globalQ) ||
                      bs.eventType.toLowerCase().includes(globalQ)
                  )
                  .map((bs) => (
                    <div key={bs.txId} className="bg-white border border-slate-200 rounded-xl p-4 font-mono text-xs space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-[#071326]">
                          Block #{bs.blockIndex} · {bs.txId} · {bs.eventType}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded border text-[10px] font-sans font-semibold ${badgeClass(
                            bs.verified ? 'VERIFIED' : 'FAILED'
                          )}`}
                        >
                          {bs.verified ? 'HASH + LINK + SIG MATCHED' : 'MISMATCH'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600 break-all">Stored Hash: {bs.storedHash}</div>
                      <div className="text-[11px] text-emerald-700 break-all">Recalculated: {bs.recalculatedHash}</div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* 7. TAMPER DETECTION */}
          {section === 'tamper-detection' && data && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
                <h2 className="font-display text-lg font-bold text-[#071326]">
                  Controlled Tamper Detection Sandbox (Non-Destructive)
                </h2>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Demonstrates hash-chain tamper detection on an isolated in-memory clone of the selected record.
                  Production database blocks in <span className="font-mono">ledger_blocks</span> remain strictly untouched and read-only.
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="grid md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Target Ledger Record (Cloned for Sandbox Test)
                    </label>
                    <select
                      value={sandboxTxId}
                      onChange={(e) => setSandboxTxId(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 bg-white"
                    >
                      {data.ledgerBlocks.map((b) => (
                        <option key={b.txId} value={b.txId}>
                          #{b.blockIndex} · {b.txId} · {b.loanId} ({b.eventType})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Simulated Payload Mutation Value
                    </label>
                    <input
                      type="text"
                      value={sandboxValue}
                      onChange={(e) => setSandboxValue(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyAction === 'tamper-sandbox'}
                  onClick={() => void handleRunTamperSandbox()}
                  className="px-4 py-2 rounded-lg bg-[#06101E] hover:bg-cyan-700 text-white text-xs font-semibold transition-colors disabled:opacity-60"
                >
                  {busyAction === 'tamper-sandbox'
                    ? 'Running Sandbox Comparison...'
                    : 'Run Controlled Tamper Detection Test'}
                </button>
              </div>

              {sandboxResult && (
                <div className="bg-white border border-red-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-bold text-red-700 uppercase tracking-wide">
                        Tamper Simulation Mismatch Detected on Cloned Record
                      </div>
                      <div className="font-mono text-xs text-slate-700 mt-0.5">
                        Target Block #{sandboxResult.targetBlockIndex} ({sandboxResult.targetTxId})
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">
                      Production Ledger Intact: {sandboxResult.productionIntact ? 'YES' : 'NO'}
                    </span>
                  </div>

                  {sandboxResult.sandboxVerification.mismatches.map((m: any, idx: number) => (
                    <div key={idx} className="p-4 rounded-lg bg-slate-50 border border-slate-200 font-mono text-xs space-y-1.5">
                      <div>
                        <span className="text-slate-500">Issue: </span>
                        <strong className="text-red-700">{m.issue}</strong> ({m.eventType})
                      </div>
                      <div className="break-all">
                        <span className="text-slate-500">Expected (Stored) Hash: </span>
                        <span className="text-emerald-700">{m.storedHash}</span>
                      </div>
                      <div className="break-all">
                        <span className="text-slate-500">Recalculated Hash: </span>
                        <span className="text-red-700">{m.recalculatedHash}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200">
                  <h3 className="font-display text-sm font-bold text-[#071326]">Logged Audit &amp; Tamper Sandbox Findings</h3>
                </div>
                <div className="divide-y divide-slate-100 text-xs">
                  {data.auditEvents.length === 0 ? (
                    <div className="p-6 text-center text-slate-500">No tamper sandbox runs logged yet.</div>
                  ) : (
                    data.auditEvents.map((e) => (
                      <div key={e.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <span className="font-mono font-bold text-[#071326]">{e.event_type}</span> ·{' '}
                          <span className="font-mono text-slate-600">{e.target_id || e.loan_id || 'CHAIN'}</span>
                          <div className="font-mono text-[11px] text-slate-500 mt-0.5">{e.details_json}</div>
                        </div>
                        <div className="text-right">
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(e.status)}`}>
                            {e.status}
                          </span>
                          <div className="font-mono text-[10px] text-slate-400 mt-1">
                            {e.timestamp.slice(0, 19).replace('T', ' ')}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 8. SMART CONTRACT LOGS */}
          {section === 'smart-contract-logs' && data && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#071326]">
                    Smart Contract Execution Logs ({data.contractArtifact.contractName}.sol)
                  </h2>
                  <p className="text-xs font-mono text-slate-500 mt-0.5">
                    Contract: {data.contractArtifact.contractAddress} · Inspect SUCCESS and REVERTED transactions
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={contractSearch}
                    onChange={(e) => setContractSearch(e.target.value)}
                    placeholder="Filter Loan ID, method, tx..."
                    className="px-3 py-1.5 text-xs rounded-lg border border-slate-200"
                  />
                  {(['ALL', 'SUCCESS', 'REVERTED'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setContractFilter(f)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                        contractFilter === f
                          ? 'bg-[#06101E] text-white border-[#06101E]'
                          : 'bg-white text-slate-700 border-slate-200'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Contract / Method</th>
                        <th className="py-3 px-4">Loan ID</th>
                        <th className="py-3 px-4">Tx Hash</th>
                        <th className="py-3 px-4">Calldata</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Result / Revert Reason</th>
                        <th className="py-3 px-4">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredContracts.map((c, idx) => (
                        <tr key={c.id || idx}>
                          <td className="py-3 px-4 font-mono font-semibold">{c.method_name || c.methodName}()</td>
                          <td className="py-3 px-4 font-mono">{c.loan_id || c.loanId}</td>
                          <td className="py-3 px-4 font-mono text-[11px] max-w-[140px] truncate">{c.tx_hash || c.txHash}</td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-500 max-w-[140px] truncate">
                            {c.calldata_hex || c.calldataHex}
                          </td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(c.status)}`}>
                              {c.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-slate-700">
                            {c.revert_reason || c.revertReason ? (
                              <span className="text-red-700 font-medium">{c.revert_reason || c.revertReason}</span>
                            ) : (
                              `Confirmed in Block #${c.block_number || c.blockNumber}`
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-500">
                            {String(c.timestamp).slice(0, 19).replace('T', ' ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 9. DISBURSEMENT AUDIT */}
          {section === 'disbursement-audit' && data && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="p-5 border-b border-slate-200">
                <h2 className="font-display text-lg font-bold text-[#071326]">Disbursement Audit</h2>
                <p className="text-xs text-slate-500">
                  All Solidity disburseLoan() executions including single-disbursement and approval-first guard outcomes.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-3 px-4">Loan ID</th>
                      <th className="py-3 px-4">Caller Wallet</th>
                      <th className="py-3 px-4">Tx Hash</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Outcome / Revert</th>
                      <th className="py-3 px-4">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {data.contractExecutions
                      .filter((c) => (c.method_name || c.methodName) === 'disburseLoan')
                      .filter(
                        (c) =>
                          !globalQ ||
                          String(c.loan_id || c.loanId || '').toLowerCase().includes(globalQ) ||
                          String(c.tx_hash || c.txHash || '').toLowerCase().includes(globalQ)
                      )
                      .map((c, idx) => (
                        <tr key={c.id || idx}>
                          <td className="py-3 px-4 font-mono font-semibold">{c.loan_id || c.loanId}</td>
                          <td className="py-3 px-4 font-mono text-[11px]">{c.caller_address || c.callerAddress}</td>
                          <td className="py-3 px-4 font-mono text-[11px] max-w-[160px] truncate">{c.tx_hash || c.txHash}</td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(c.status)}`}>
                              {c.status}
                            </span>
                          </td>
                          <td className="py-3 px-4">{c.revert_reason || c.revertReason || 'Disbursed cleanly'}</td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-500">
                            {String(c.timestamp).slice(0, 19).replace('T', ' ')}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 10. REPAYMENT AUDIT */}
          {section === 'repayment-audit' && data && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#071326]">
                      Repayment Ledger &amp; Verification Audit (Read-Only)
                    </h2>
                    <p className="text-xs text-slate-500">
                      All committed and failed repayment transactions, lender verification stamps, and smart contract hashes.
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 font-mono text-[11px] text-slate-600">
                    {data.repayments.length} transaction(s)
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Repayment ID</th>
                        <th className="py-3 px-4">Loan / Borrower</th>
                        <th className="py-3 px-4">Method</th>
                        <th className="py-3 px-4">Amount</th>
                        <th className="py-3 px-4">Remaining Balance</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Receipt</th>
                        <th className="py-3 px-4">Ledger Tx</th>
                        <th className="py-3 px-4">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs font-mono">
                      {data.repayments.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="py-8 px-4 text-center font-sans text-slate-500">
                            No repayment transactions recorded yet.
                          </td>
                        </tr>
                      ) : (
                        data.repayments.map((r) => (
                          <tr key={r.id}>
                            <td className="py-3 px-4 font-semibold">{r.id}</td>
                            <td className="py-3 px-4 font-sans">
                              <div className="font-mono font-semibold text-[#071326]">{r.loan_id}</div>
                              <div className="text-[11px] text-slate-500">{r.borrower_name || r.borrower_id}</div>
                            </td>
                            <td className="py-3 px-4 font-sans">{r.payment_method || 'Simulated UPI'}</td>
                            <td className="py-3 px-4 text-emerald-700 tabular-nums">{formatInr(r.amount)}</td>
                            <td className="py-3 px-4 tabular-nums">{formatInr(r.remaining_balance)}</td>
                            <td className="py-3 px-4">
                              <div className="flex flex-col gap-1 items-start">
                                <span
                                  className={`px-2 py-0.5 rounded border text-[10px] font-sans font-semibold ${badgeClass(
                                    r.status || 'SUCCESS'
                                  )}`}
                                >
                                  {r.status || 'SUCCESS'}
                                </span>
                                {r.verified_at && (
                                  <span className="text-[10px] font-sans text-emerald-700">Lender Verified</span>
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-4 text-[11px]">{r.receipt_number || 'None'}</td>
                            <td className="py-3 px-4 text-cyan-700">{r.ledger_tx_id}</td>
                            <td className="py-3 px-4 text-slate-500">{r.created_at.slice(0, 19).replace('T', ' ')}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Repayment Schedules Audit */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-bold text-[#071326]">
                      Repayment Schedules &amp; 3-Day Reminder Audit
                    </h3>
                    <p className="text-xs text-slate-500">
                      Verifies due dates, automatic 3-day prior reminder dates, and settlement status.
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 font-mono text-[11px] text-slate-600">
                    {(data.repaymentSchedules || []).length} schedule(s)
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Schedule ID</th>
                        <th className="py-3 px-4">Loan / Borrower</th>
                        <th className="py-3 px-4">Installment</th>
                        <th className="py-3 px-4">Amount</th>
                        <th className="py-3 px-4">Due Date</th>
                        <th className="py-3 px-4">3-Day Reminder Date</th>
                        <th className="py-3 px-4">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {(data.repaymentSchedules || []).length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-6 px-4 text-center text-slate-500">
                            No repayment schedules found.
                          </td>
                        </tr>
                      ) : (
                        (data.repaymentSchedules || []).map((s) => (
                          <tr key={s.id}>
                            <td className="py-3 px-4 font-mono font-semibold text-[#071326]">{s.id}</td>
                            <td className="py-3 px-4">
                              <div className="font-mono font-semibold">{s.loan_id}</div>
                              <div className="text-[11px] text-slate-500">{s.borrower_name || s.borrower_id}</div>
                            </td>
                            <td className="py-3 px-4 font-mono">
                              #{s.installment_number} · {s.frequency}
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums">{formatInr(s.amount)}</td>
                            <td className="py-3 px-4 font-mono">{s.due_date}</td>
                            <td className="py-3 px-4 font-mono text-cyan-700">{s.reminder_date}</td>
                            <td className="py-3 px-4">
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(s.status)}`}>
                                {s.status}
                              </span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Payment Receipts Integrity Audit */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-bold text-[#071326]">
                      Generated PDF Payment Receipts &amp; Hash Integrity Audit
                    </h3>
                    <p className="text-xs text-slate-500">
                      Recompute live SHA-256 &amp; IPFS CIDv1 digests on generated PDF bills or inspect receipts read-only.
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 font-mono text-[11px] text-slate-600">
                    {(data.paymentReceipts || []).length} receipt(s)
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Receipt #</th>
                        <th className="py-3 px-4">Loan / Borrower</th>
                        <th className="py-3 px-4">Amount Paid</th>
                        <th className="py-3 px-4">SHA-256 / CID</th>
                        <th className="py-3 px-4">Live Check</th>
                        <th className="py-3 px-4 text-right">Audit Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {(data.paymentReceipts || []).length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 px-4 text-center text-slate-500">
                            No PDF payment receipts generated yet.
                          </td>
                        </tr>
                      ) : (
                        (data.paymentReceipts || []).map((rcpt) => {
                          const vr = receiptVerifyResults[rcpt.id];
                          return (
                            <tr key={rcpt.id}>
                              <td className="py-3 px-4 font-mono font-bold text-[#071326]">
                                <div>{rcpt.receipt_number}</div>
                                <div className="text-[10px] font-normal text-slate-500">
                                  {rcpt.generated_at.slice(0, 19).replace('T', ' ')}
                                </div>
                              </td>
                              <td className="py-3 px-4">
                                <div className="font-mono font-semibold">{rcpt.loan_id}</div>
                                <div className="text-[11px] text-slate-500">{rcpt.borrower_name}</div>
                              </td>
                              <td className="py-3 px-4 font-mono text-emerald-700 tabular-nums">
                                {formatInr(rcpt.amount_paid)}
                              </td>
                              <td className="py-3 px-4 font-mono text-[11px] text-slate-600 max-w-[200px]">
                                <div className="truncate">SHA: {rcpt.sha256_hex}</div>
                                <div className="truncate text-cyan-700">CID: {rcpt.ipfs_cid || 'Pending'}</div>
                              </td>
                              <td className="py-3 px-4">
                                {vr ? (
                                  <span
                                    className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(
                                      vr.verified ? 'VERIFIED' : 'MISMATCH'
                                    )}`}
                                  >
                                    {vr.verified ? 'PDF + CID MATCHED' : 'MISMATCH'}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Not run</span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                                <button
                                  type="button"
                                  disabled={busyAction === `verify-receipt-${rcpt.id}`}
                                  onClick={() => void handleVerifyReceipt(rcpt.id)}
                                  className="px-2.5 py-1 rounded bg-cyan-700 hover:bg-cyan-800 text-white text-[11px] font-semibold disabled:opacity-60"
                                >
                                  {busyAction === `verify-receipt-${rcpt.id}` ? 'Checking...' : 'Verify Integrity'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handlePreviewDocument(
                                      `/api/receipts/${encodeURIComponent(rcpt.id)}/pdf`,
                                      `${rcpt.receipt_number}.pdf`
                                    )
                                  }
                                  className="px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold"
                                >
                                  View PDF
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Gateway Webhooks, Refunds & Reversals Audit (Read-Only) */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-bold text-[#071326]">
                      Payment Gateway, Webhook Verification, Refunds &amp; Reversals
                    </h3>
                    <p className="text-xs text-slate-500">
                      Read-only audit of HMAC-verified payment confirmations, idempotent transactions, failed attempts, refunds, and reversals.
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 font-mono text-[11px] text-slate-600">
                    {(data.paymentTransactions || []).length} tx(s)
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Transaction Ref</th>
                        <th className="py-3 px-4">Loan / Borrower</th>
                        <th className="py-3 px-4">Amount</th>
                        <th className="py-3 px-4">Gateway Mode</th>
                        <th className="py-3 px-4">HMAC Webhook</th>
                        <th className="py-3 px-4">Status &amp; Reason</th>
                        <th className="py-3 px-4">Initiated</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {(data.paymentTransactions || []).length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-6 px-4 text-center text-slate-500">
                            No payment gateway transactions recorded yet.
                          </td>
                        </tr>
                      ) : (
                        (data.paymentTransactions || []).map((tx) => (
                          <tr key={tx.id}>
                            <td className="py-3 px-4 font-mono font-semibold text-[#071326]">{tx.transactionRef}</td>
                            <td className="py-3 px-4">
                              <div className="font-mono font-semibold">{tx.loanId}</div>
                              <div className="text-[11px] text-slate-500">{tx.borrowerName || tx.borrowerId}</div>
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums">{formatInr(tx.amount)}</td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-600">
                              {tx.gatewayProvider} · {tx.gatewayMode}
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px]">
                              {tx.webhookVerified ? (
                                <span className="text-emerald-700 font-semibold">HMAC VALID</span>
                              ) : (
                                <span className="text-slate-400">Pending</span>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(tx.status)}`}>
                                {tx.status}
                              </span>
                              {(tx.refundReason || tx.failureReason) && (
                                <div className="text-[10px] text-slate-600 max-w-[200px] truncate mt-0.5">
                                  {tx.refundReason || tx.failureReason}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-500">
                              {tx.initiatedAt.slice(0, 19).replace('T', ' ')}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Automated FCCS Credit Score Audit */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-bold text-[#071326]">
                      FinChain Credit Score (FCCS) Automated Recalculation Ledger
                    </h3>
                    <p className="text-xs text-slate-500">
                      Append-only history verifying every score delta was triggered by backend financial, KYC, or verified webhook events.
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 font-mono text-[11px] text-slate-600">
                    {(data.creditScoreHistory || []).length} event(s)
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Borrower ID</th>
                        <th className="py-3 px-4">Trigger Event</th>
                        <th className="py-3 px-4">Score Change</th>
                        <th className="py-3 px-4">Delta</th>
                        <th className="py-3 px-4">Reason</th>
                        <th className="py-3 px-4">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {(data.creditScoreHistory || []).length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 px-4 text-center text-slate-500">
                            No credit score transitions logged yet.
                          </td>
                        </tr>
                      ) : (
                        (data.creditScoreHistory || []).slice(0, 30).map((h) => (
                          <tr key={h.id}>
                            <td className="py-3 px-4 font-mono text-[11px]">{h.user_id}</td>
                            <td className="py-3 px-4 font-mono font-semibold text-cyan-800">{h.trigger_event}</td>
                            <td className="py-3 px-4 font-mono tabular-nums">
                              {h.previous_score} → <strong>{h.new_score}</strong> ({h.score_category})
                            </td>
                            <td
                              className={`py-3 px-4 font-mono font-bold tabular-nums ${
                                h.delta > 0 ? 'text-emerald-700' : h.delta < 0 ? 'text-red-700' : 'text-slate-500'
                              }`}
                            >
                              {h.delta > 0 ? `+${h.delta}` : h.delta}
                            </td>
                            <td className="py-3 px-4 text-slate-600 max-w-xs truncate">{h.reason}</td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-500">
                              {String(h.created_at).slice(0, 19).replace('T', ' ')}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-5 border-b border-slate-200">
                  <h3 className="font-display text-base font-bold text-[#071326]">
                    Reverted Repayment Contract Calls
                  </h3>
                </div>
                <div className="divide-y divide-slate-100 text-xs">
                  {data.contractExecutions.filter(
                    (c) => (c.method_name || c.methodName) === 'recordRepayment' && c.status === 'REVERTED'
                  ).length === 0 ? (
                    <div className="p-6 text-center text-slate-500">No reverted repayment attempts logged.</div>
                  ) : (
                    data.contractExecutions
                      .filter(
                        (c) => (c.method_name || c.methodName) === 'recordRepayment' && c.status === 'REVERTED'
                      )
                      .map((c, idx) => (
                        <div key={c.id || idx} className="px-5 py-3 flex items-center justify-between gap-3">
                          <div>
                            <span className="font-mono font-bold">{c.loan_id || c.loanId}</span> ·{' '}
                            <span className="text-red-700 font-medium">{c.revert_reason || c.revertReason}</span>
                          </div>
                          <span className="font-mono text-[11px] text-slate-500">
                            {String(c.timestamp).slice(0, 19).replace('T', ' ')}
                          </span>
                        </div>
                      ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 11. DIGITAL IDENTITY AUDIT */}
          {section === 'identity-audit' && data && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="p-5 border-b border-slate-200">
                <h2 className="font-display text-lg font-bold text-[#071326]">
                  Digital Identity &amp; Verifiable Credential Audit
                </h2>
                <p className="text-xs text-slate-500">
                  Cryptographic ECDSA proof verification across all registered Borrower, Lender/Admin, and Auditor identities.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-3 px-4">User</th>
                      <th className="py-3 px-4">Role</th>
                      <th className="py-3 px-4">DID</th>
                      <th className="py-3 px-4">VC ECDSA Proof</th>
                      <th className="py-3 px-4">KYC Status</th>
                      <th className="py-3 px-4">Signature</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {data.identityAudit
                      .filter(
                        (u) =>
                          !globalQ ||
                          u.fullName.toLowerCase().includes(globalQ) ||
                          u.email.toLowerCase().includes(globalQ) ||
                          u.did.toLowerCase().includes(globalQ)
                      )
                      .map((u) => (
                        <tr key={u.id}>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{u.fullName}</div>
                            <div className="text-[11px] text-slate-500">{u.email}</div>
                          </td>
                          <td className="py-3 px-4 uppercase font-mono text-[11px]">{u.role}</td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-700">{u.did}</td>
                          <td className="py-3 px-4">
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(
                                u.credentialVerification?.valid ? 'VALID' : 'INVALID'
                              )}`}
                            >
                              {u.credentialVerification?.valid ? 'ECDSA VALID' : 'INVALID'}
                            </span>
                          </td>
                          <td className="py-3 px-4">{u.identityStatus}</td>
                          <td className="py-3 px-4">{u.signatureStatus}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 12. DOCUMENT INTEGRITY VERIFICATION */}
          {section === 'document-integrity' && data && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h2 className="font-display text-lg font-bold text-[#071326]">
                  Document Integrity &amp; IPFS Hash Verification
                </h2>
                <p className="text-xs text-slate-500">
                  Live-recompute SHA-256 digests and IPFS CIDv1 identifiers against stored vault records.
                </p>
              </div>

              {/* IPFS Anchored Documents */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200">
                  <h3 className="font-display text-sm font-bold text-[#071326]">
                    IPFS Content-Addressed Agreements ({data.ipfsDocuments.length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Doc ID</th>
                        <th className="py-3 px-4">Loan ID</th>
                        <th className="py-3 px-4">File Name</th>
                        <th className="py-3 px-4">IPFS CID</th>
                        <th className="py-3 px-4">Stored SHA-256</th>
                        <th className="py-3 px-4">Live Check</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {data.ipfsDocuments
                        .filter(
                          (doc) =>
                            !globalQ ||
                            doc.loan_id.toLowerCase().includes(globalQ) ||
                            doc.cid.toLowerCase().includes(globalQ) ||
                            doc.file_name.toLowerCase().includes(globalQ)
                        )
                        .map((doc) => {
                          const vr = docVerifyResults[doc.id];
                          return (
                            <tr key={doc.id}>
                              <td className="py-3 px-4 font-mono font-semibold">{doc.id}</td>
                              <td className="py-3 px-4 font-mono">{doc.loan_id}</td>
                              <td className="py-3 px-4">{doc.file_name}</td>
                              <td className="py-3 px-4 font-mono text-[11px] text-cyan-700 max-w-[140px] truncate">
                                {doc.cid}
                              </td>
                              <td className="py-3 px-4 font-mono text-[11px] text-slate-600 max-w-[140px] truncate">
                                {doc.sha256_hex}
                              </td>
                              <td className="py-3 px-4">
                                {vr ? (
                                  <span
                                    className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(
                                      vr.verified ? 'MATCHED' : 'FAILED'
                                    )}`}
                                  >
                                    {vr.verified ? 'HASH MATCHED' : 'MISMATCH'}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Not run</span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                                <button
                                  type="button"
                                  disabled={busyAction === `verify-doc-${doc.id}`}
                                  onClick={() => void handleVerifyDocument(doc.id)}
                                  className="px-2.5 py-1 rounded bg-cyan-700 hover:bg-cyan-800 text-white text-[11px] font-semibold"
                                >
                                  Verify Hash
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handlePreviewDocument(
                                      `/api/ipfs/retrieve/${encodeURIComponent(doc.cid)}`,
                                      doc.file_name
                                    )
                                  }
                                  className="px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold"
                                >
                                  View
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Uploaded KYC & Loan Verification Documents */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200">
                  <h3 className="font-display text-sm font-bold text-[#071326]">
                    Borrower Uploaded Documents ({data.uploadedDocuments.length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Doc ID</th>
                        <th className="py-3 px-4">Loan ID</th>
                        <th className="py-3 px-4">Category / Type</th>
                        <th className="py-3 px-4">File Name</th>
                        <th className="py-3 px-4">SHA-256</th>
                        <th className="py-3 px-4">Live Check</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {data.uploadedDocuments
                        .filter(
                          (doc) =>
                            !globalQ ||
                            (doc.loan_id || 'kyc').toLowerCase().includes(globalQ) ||
                            doc.file_name.toLowerCase().includes(globalQ) ||
                            doc.doc_type.toLowerCase().includes(globalQ)
                        )
                        .map((doc) => {
                          const vr = docVerifyResults[doc.id];
                          return (
                            <tr key={doc.id}>
                              <td className="py-3 px-4 font-mono font-semibold">{doc.id}</td>
                              <td className="py-3 px-4 font-mono">{doc.loan_id || 'KYC'}</td>
                              <td className="py-3 px-4">{doc.doc_type}</td>
                              <td className="py-3 px-4">{doc.file_name}</td>
                              <td className="py-3 px-4 font-mono text-[11px] text-slate-600 max-w-[140px] truncate">
                                {doc.sha256_hex}
                              </td>
                              <td className="py-3 px-4">
                                {vr ? (
                                  <span
                                    className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(
                                      vr.verified ? 'MATCHED' : 'FAILED'
                                    )}`}
                                  >
                                    {vr.verified ? 'HASH MATCHED' : 'MISMATCH'}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Not run</span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                                <button
                                  type="button"
                                  disabled={busyAction === `verify-doc-${doc.id}`}
                                  onClick={() => void handleVerifyDocument(doc.id)}
                                  className="px-2.5 py-1 rounded bg-cyan-700 hover:bg-cyan-800 text-white text-[11px] font-semibold"
                                >
                                  Verify Hash
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handlePreviewDocument(`/api/documents/file/${doc.id}`, doc.file_name)
                                  }
                                  className="px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold"
                                >
                                  View
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 13. NOTIFICATION LOGS */}
          {section === 'notification-logs' && data && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#071326]">
                    Notification Delivery &amp; Reminder Audit Logs
                  </h2>
                  <p className="text-xs text-slate-500">
                    Read-only inspection of IN_APP and EMAIL (Gmail SMTP) dispatch states for loan decisions, disbursements, receipts, and 3-day repayment reminders.
                  </p>
                </div>
                {data.providerStatus && (
                  <div className="flex flex-wrap gap-2 text-[11px] font-mono">
                    <span
                      className={`px-2 py-0.5 rounded border ${badgeClass(
                        data.providerStatus.emailConfigured ? 'SENT' : 'NOT_CONFIGURED'
                      )}`}
                    >
                      Email: {data.providerStatus.emailConfigured ? data.providerStatus.emailProvider : 'NOT_CONFIGURED'}
                    </span>
                  </div>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-3 px-4">Channel</th>
                      <th className="py-3 px-4">Trigger</th>
                      <th className="py-3 px-4">Loan ID</th>
                      <th className="py-3 px-4">Recipient</th>
                      <th className="py-3 px-4">Provider</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Summary / Note</th>
                      <th className="py-3 px-4">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {(data.notificationDeliveryLogs || []).length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-8 px-4 text-center text-slate-500">
                          No notification delivery logs recorded yet.
                        </td>
                      </tr>
                    ) : (
                      (data.notificationDeliveryLogs || [])
                        .filter(
                          (log) =>
                            !globalQ ||
                            (log.loan_id || '').toLowerCase().includes(globalQ) ||
                            log.channel.toLowerCase().includes(globalQ) ||
                            log.trigger_type.toLowerCase().includes(globalQ)
                        )
                        .map((log) => (
                          <tr key={log.id}>
                            <td className="py-3 px-4 font-mono font-bold text-[#071326]">{log.channel}</td>
                            <td className="py-3 px-4 font-mono text-[11px]">{log.trigger_type}</td>
                            <td className="py-3 px-4 font-mono text-[11px]">{log.loan_id || '—'}</td>
                            <td className="py-3 px-4 font-mono text-[11px]">{log.recipient || 'n/a'}</td>
                            <td className="py-3 px-4 font-mono text-[11px]">{log.provider}</td>
                            <td className="py-3 px-4">
                              <span
                                className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(
                                  log.status
                                )}`}
                              >
                                {log.status}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-slate-600 max-w-xs truncate">
                              {log.error_message || log.payload_summary}
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-500">
                              {log.created_at.slice(0, 19).replace('T', ' ')}
                            </td>
                          </tr>
                        ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 14. AUDIT REPORTS */}
          {section === 'audit-reports' && data && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#071326]">
                    Compliance Audit Report Generator
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Includes Loan ID, transaction history, blockchain verification results, smart contract execution history, document integrity results, tamper detection findings, and audit timestamp.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <select
                    value={reportScopeLoanId}
                    onChange={(e) => setReportScopeLoanId(e.target.value)}
                    className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 bg-white"
                  >
                    <option value="ALL">ALL LOANS (Full Platform Audit)</option>
                    {data.loans.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.id} · {l.borrowerName} ({l.status})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busyAction === 'preview-report'}
                    onClick={() => void handlePreviewAuditReport()}
                    className="px-3.5 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold"
                  >
                    Preview Audit JSON
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === 'download-json'}
                    onClick={() => void handleDownloadReport('json')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-700 hover:bg-cyan-800 text-white text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download JSON Report</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === 'download-pdf'}
                    onClick={() => void handleDownloadReport('pdf')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#06101E] hover:bg-slate-800 text-white text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download PDF Report</span>
                  </button>
                </div>
              </div>

              {reportPreview && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono font-bold text-[#071326]">
                      {reportPreview.reportId} · Scope: {reportPreview.loanId}
                    </span>
                    <span className="font-mono text-slate-500">{reportPreview.auditTimestamp}</span>
                  </div>
                  <pre className="p-4 rounded-lg bg-[#06101E] text-cyan-100 font-mono text-[11px] overflow-x-auto max-h-96">
                    {JSON.stringify(reportPreview, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          )}

          {/* 15. SYSTEM ACTIVITY LOGS */}
          {section === 'system-logs' && data && (
            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#071326]">System Activity &amp; Audit Logs</h2>
                  <p className="text-xs text-slate-500">
                    Unified chronological stream across auditor actions, signature seals, biometric checks, AI doc classifier, and auth activity.
                  </p>
                </div>
                <select
                  value={logCategoryFilter}
                  onChange={(e) => setLogCategoryFilter(e.target.value)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white"
                >
                  <option value="ALL">All Categories</option>
                  <option value="CREDIT_PAYMENT_AUDIT">CREDIT_PAYMENT_AUDIT</option>
                  <option value="AUDITOR">AUDITOR</option>
                  <option value="NOTIFICATION">NOTIFICATION</option>
                  <option value="SIGNATURE">SIGNATURE</option>
                  <option value="BIOMETRIC">BIOMETRIC</option>
                  <option value="DOCUMENT">DOCUMENT</option>
                  <option value="AUTH">AUTH</option>
                </select>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Category</th>
                        <th className="py-3 px-4">Event</th>
                        <th className="py-3 px-4">Target</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Details</th>
                        <th className="py-3 px-4">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {data.systemActivityLogs
                        .filter((l) => logCategoryFilter === 'ALL' || l.category === logCategoryFilter)
                        .filter(
                          (l) =>
                            !globalQ ||
                            l.eventType.toLowerCase().includes(globalQ) ||
                            l.targetId.toLowerCase().includes(globalQ) ||
                            l.summary.toLowerCase().includes(globalQ)
                        )
                        .map((log) => (
                          <tr key={log.id}>
                            <td className="py-3 px-4 font-mono font-semibold text-cyan-700">{log.category}</td>
                            <td className="py-3 px-4 font-mono">{log.eventType}</td>
                            <td className="py-3 px-4 font-mono text-[11px]">{log.targetId}</td>
                            <td className="py-3 px-4">
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badgeClass(log.status)}`}>
                                {log.status}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-slate-600 max-w-md truncate">{log.summary}</td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-500">
                              {log.timestamp.slice(0, 19).replace('T', ' ')}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* BLOCK INSPECTOR MODAL */}
      {inspectedBlock && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-3xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-6 py-4 bg-[#06101E] text-white flex items-center justify-between">
              <div>
                <div className="font-mono text-xs text-cyan-300">
                  Block #{inspectedBlock.blockIndex} · {inspectedBlock.txId}
                </div>
                <h3 className="font-display text-base font-bold">{inspectedBlock.eventType}</h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectedBlock(null)}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-3 text-xs font-mono">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <span className="text-slate-500">Loan Scope: </span>
                <strong>{inspectedBlock.loanId}</strong> · Actor: {inspectedBlock.actorDid}
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 break-all">
                <div>Previous Hash: {inspectedBlock.previousHash}</div>
                <div className="mt-1">Current Hash: {inspectedBlock.currentHash}</div>
                <div className="mt-1">ECDSA Signature: {inspectedBlock.signature}</div>
              </div>
              <div>
                <div className="font-sans font-semibold text-slate-700 mb-1">Payload JSON</div>
                <pre className="p-4 rounded-lg bg-[#06101E] text-cyan-100 overflow-x-auto">
                  {(() => {
                    try {
                      return JSON.stringify(JSON.parse(inspectedBlock.payloadJson), null, 2);
                    } catch {
                      return inspectedBlock.payloadJson;
                    }
                  })()}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* DOCUMENT PREVIEW MODAL */}
      {previewBlob && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-4xl w-full h-[85vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-5 py-3 bg-[#06101E] text-white flex items-center justify-between">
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
    </AuditorLayout>
  );
}
