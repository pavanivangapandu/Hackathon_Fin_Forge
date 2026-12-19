import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCode2,
  HardDrive,
  Play,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  ChainVerificationResult,
  ContractExecutionReceipt,
  IpfsDocumentRecord,
  LedgerBlock,
  LoanRecord,
} from '../types';

export function BlockchainExplorerPage() {
  const { user, apiFetch, notify } = useAuth();
  const [blocks, setBlocks] = useState<LedgerBlock[]>([]);
  const [verification, setVerification] = useState<ChainVerificationResult | null>(null);
  const [tamperTxId, setTamperTxId] = useState('');
  const [tamperNote, setTamperNote] = useState('UNAUTHORIZED_AMOUNT_EDIT: ₹9,99,999');
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);

  async function loadLedger() {
    const res = await apiFetch<{ blocks: LedgerBlock[] }>('/api/blockchain/ledger');
    setBlocks(res.blocks);
    if (res.blocks.length > 0 && !tamperTxId) {
      const candidate = res.blocks.find((b) => b.eventType !== 'GENESIS') || res.blocks[0];
      setTamperTxId(candidate.txId);
    }
  }

  useEffect(() => {
    loadLedger()
      .catch((err: any) => notify('error', err.message))
      .finally(() => setLoading(false));
  }, []);

  async function handleVerify() {
    setVerifying(true);
    try {
      const res = await apiFetch<{ verification: ChainVerificationResult }>('/api/blockchain/verify', {
        method: 'POST',
      });
      setVerification(res.verification);
      if (res.verification.valid) {
        notify('success', `Blockchain integrity verified across ${res.verification.checkedBlocks} blocks.`);
      } else {
        notify(
          'error',
          `Tampering detected! ${res.verification.mismatches.length} cryptographic mismatch(es) found.`
        );
      }
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setVerifying(false);
    }
  }

  async function handleTamperDemo() {
    if (!tamperTxId) return;
    try {
      await apiFetch('/api/blockchain/tamper-demo', {
        method: 'POST',
        body: JSON.stringify({ txId: tamperTxId, tamperedValue: tamperNote }),
      });
      await loadLedger();
      notify('info', `Modified stored payload on ${tamperTxId} without updating hash. Click Verify Blockchain!`);
    } catch (err: any) {
      notify('error', err.message);
    }
  }

  async function handleRestoreDemo() {
    try {
      await apiFetch('/api/blockchain/restore-demo', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await loadLedger();
      await handleVerify();
    } catch (err: any) {
      notify('error', err.message);
    }
  }

  if (loading) {
    return <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  const isBorrower = user?.role === 'borrower';

  return (
    <div className="space-y-6">
      {/* Header & Verify Action */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">
            {isBorrower ? 'My Blockchain Transaction History' : 'Tamper-Evident Blockchain Transaction Explorer'}
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            {isBorrower
              ? 'Read-only SHA-256 hash-linked ledger records strictly scoped to your identity DID, loan applications, AI credit scores, and repayments.'
              : 'Append-only SHA-256 hash-linked ledger sealing registration, applications, AI scores, decisions, disbursements, and repayments.'}
          </p>
        </div>
        <button
          type="button"
          disabled={verifying}
          onClick={handleVerify}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold whitespace-nowrap shrink-0 transition-colors"
        >
          <ShieldCheck className="w-4 h-4" />
          <span>{verifying ? 'Verifying Hashes...' : isBorrower ? 'Verify My Chain Records' : 'Verify Blockchain'}</span>
        </button>
      </div>

      {/* Verification Status Banner */}
      {verification && (
        <div
          className={`rounded-xl border p-5 ${
            verification.valid ? 'bg-emerald-50 border-emerald-200' : 'bg-red-50 border-red-300'
          }`}
        >
          <div className="flex items-start gap-3">
            {verification.valid ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            ) : (
              <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
            )}
            <div className="flex-1 min-w-0">
              <h3 className={`font-display text-base font-bold ${verification.valid ? 'text-emerald-900' : 'text-red-900'}`}>
                {verification.valid
                  ? `Chain Integrity Verified (${verification.checkedBlocks} / ${verification.checkedBlocks} Blocks Valid)`
                  : `TAMPER DETECTION ALERT: Cryptographic Hash Mismatch Found`}
              </h3>
              <p className={`text-xs mt-1 font-mono ${verification.valid ? 'text-emerald-800' : 'text-red-800'}`}>
                Head Hash: {verification.headHash} · Verified At: {new Date(verification.verifiedAt).toLocaleString()}
              </p>

              {!verification.valid && (
                <div className="mt-3 space-y-2">
                  {verification.mismatches.map((m, idx) => (
                    <div key={idx} className="p-3 rounded-lg bg-white border border-red-200 text-xs font-mono space-y-1">
                      <div className="font-bold text-red-700">
                        Block #{m.blockIndex} ({m.txId} · {m.eventType}) — {m.issue}
                      </div>
                      <div className="text-slate-600 break-all">Stored Hash: {m.storedHash}</div>
                      <div className="text-red-700 break-all">Recalculated Hash: {m.recalculatedHash}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tamper Detection Simulator — strictly hidden from Borrowers */}
      {!isBorrower && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-slate-900">
                Auditor Tamper-Detection Demonstration
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Mutate a stored ledger record in the database without updating its hash, then run Verify Blockchain to
                observe immediate detection.
              </p>
            </div>
            {user?.role !== 'admin' && user?.role !== 'lender' && (
              <span className="text-xs font-medium text-amber-700">
                Read-only verification access
              </span>
            )}
          </div>

          <div className="grid md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-4">
              <label htmlFor="tamper-tx" className="block text-xs font-medium text-slate-700 mb-1">
                Target Block Transaction
              </label>
              <select
                id="tamper-tx"
                value={tamperTxId}
                onChange={(e) => setTamperTxId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono bg-white"
              >
                {blocks.map((b) => (
                  <option key={b.txId} value={b.txId}>
                    #{b.blockIndex} · {b.txId} ({b.eventType})
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-4">
              <label htmlFor="tamper-note" className="block text-xs font-medium text-slate-700 mb-1">
                Injected Payload Modification
              </label>
              <input
                id="tamper-note"
                type="text"
                value={tamperNote}
                onChange={(e) => setTamperNote(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
              />
            </div>
            <div className="md:col-span-4 flex gap-2">
              <button
                type="button"
                disabled={user?.role !== 'admin' && user?.role !== 'lender'}
                onClick={handleTamperDemo}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-45 text-white text-xs font-semibold whitespace-nowrap"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Modify Test Record</span>
              </button>
              <button
                type="button"
                disabled={user?.role !== 'admin' && user?.role !== 'lender'}
                onClick={handleRestoreDemo}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 disabled:opacity-45 text-slate-700 text-xs font-semibold whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Ledger Table */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h3 className="font-display text-base font-bold text-slate-900 mb-4">
          Hash-Linked Ledger Blocks ({blocks.length})
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="pb-3 font-medium">Blk</th>
                <th className="pb-3 font-medium">Transaction ID</th>
                <th className="pb-3 font-medium">Loan ID</th>
                <th className="pb-3 font-medium">Event Type</th>
                <th className="pb-3 font-medium">Previous Hash</th>
                <th className="pb-3 font-medium">Current Hash</th>
                <th className="pb-3 font-medium">Payload Snapshot</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {blocks.map((b) => {
                const isTamperedFlag = verification?.mismatches.some((m) => m.txId === b.txId);
                return (
                  <tr key={b.txId} className={isTamperedFlag ? 'bg-red-50/80' : 'hover:bg-slate-50/70'}>
                    <td className="py-3 font-mono font-semibold text-slate-700">#{b.blockIndex}</td>
                    <td className="py-3 font-mono font-medium text-blue-700 whitespace-nowrap">{b.txId}</td>
                    <td className="py-3 font-mono text-slate-800 whitespace-nowrap">{b.loanId}</td>
                    <td className="py-3 font-semibold text-slate-900 whitespace-nowrap">{b.eventType}</td>
                    <td className="py-3 font-mono text-slate-500">{b.previousHash.slice(0, 14)}...</td>
                    <td className="py-3 font-mono text-slate-800">{b.currentHash.slice(0, 14)}...</td>
                    <td className="py-3 font-mono text-[11px] text-slate-600 max-w-[260px] truncate" title={b.payloadJson}>
                      {b.payloadJson}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function SmartContractPage() {
  const { apiFetch, notify } = useAuth();
  const [artifact, setArtifact] = useState<any>(null);
  const [executions, setExecutions] = useState<ContractExecutionReceipt[]>([]);
  const [suiteResults, setSuiteResults] = useState<ContractExecutionReceipt[]>([]);
  const [showSource, setShowSource] = useState(false);
  const [runningSuite, setRunningSuite] = useState(false);

  async function loadContract() {
    const res = await apiFetch<{ artifact: any; executions: ContractExecutionReceipt[] }>(
      '/api/smart-contract/info'
    );
    setArtifact(res.artifact);
    setExecutions(res.executions);
  }

  useEffect(() => {
    loadContract().catch((err: any) => notify('error', err.message));
  }, []);

  async function runVerificationSuite() {
    setRunningSuite(true);
    try {
      const res = await apiFetch<{ receipts: ContractExecutionReceipt[] }>('/api/smart-contract/verify-suite', {
        method: 'POST',
      });
      setSuiteResults(res.receipts);
      await loadContract();
      notify('success', 'Executed all 6 Solidity lifecycle invariant scenarios.');
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setRunningSuite(false);
    }
  }

  const suiteLabels = [
    '1. Successful Loan Approval',
    '2. Successful Loan Disbursement',
    '3. Successful Repayment (₹5,000)',
    '4. Failed Disbursement Before Approval',
    '5. Failed Duplicate Disbursement',
    '6. Failed Invalid Repayment (> Balance)',
  ];

  return (
    <div className="space-y-6">
      {/* Contract Metadata */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <FileCode2 className="w-6 h-6 text-blue-600 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">
                FinTrustLoanManager.sol — Smart Contract Engine
              </h2>
              <p className="text-xs text-slate-500 mt-1 font-mono">
                Address: {artifact?.contractAddress || 'Loading...'} · Solidity {artifact?.compilerVersion?.split('+')[0]} · Bytecode {artifact?.bytecodeLength || 0} bytes
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setShowSource((s) => !s)}
              className="px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap"
            >
              {showSource ? 'Hide Solidity Source' : 'Inspect Solidity Source'}
            </button>
            <button
              type="button"
              disabled={runningSuite}
              onClick={runVerificationSuite}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{runningSuite ? 'Running 6 Scenarios...' : 'Run 6 Lifecycle Rule Tests'}</span>
            </button>
          </div>
        </div>

        {showSource && artifact?.sourceCode && (
          <pre className="p-4 rounded-lg bg-[#0A1628] text-slate-200 text-xs font-mono overflow-x-auto max-h-80">
            {artifact.sourceCode}
          </pre>
        )}
      </div>

      {/* 6-Scenario Verification Results */}
      {suiteResults.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h3 className="font-display text-base font-bold text-slate-900">
            Smart Contract Invariant Test Suite Output
          </h3>
          <div className="grid md:grid-cols-2 gap-4">
            {suiteResults.map((r, i) => (
              <div key={r.txHash + i} className="p-4 rounded-lg border border-slate-200 bg-slate-50/70 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900">{suiteLabels[i]}</span>
                  <span
                    className={`text-xs font-mono font-semibold ${
                      r.status === 'SUCCESS' ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {r.status}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-500">
                  Method: {r.methodName}() · Gas: {r.gasUsed} · Tx: {r.txHash.slice(0, 18)}...
                </div>
                {r.revertReason ? (
                  <div className="text-xs font-mono text-red-700 bg-red-50 border border-red-200 rounded px-2.5 py-1.5">
                    EVM Revert: {r.revertReason}
                  </div>
                ) : (
                  <div className="text-xs font-mono text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1.5">
                    State Transition Confirmed (Block #{r.blockNumber})
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Execution History */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h3 className="font-display text-base font-bold text-slate-900 mb-4">
          Contract Execution Receipts ({executions.length})
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="pb-3 font-medium">Tx Hash</th>
                <th className="pb-3 font-medium">Loan ID</th>
                <th className="pb-3 font-medium">Method</th>
                <th className="pb-3 font-medium">Result</th>
                <th className="pb-3 font-medium">Details / Revert Reason</th>
                <th className="pb-3 font-medium text-right">Gas</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {executions.map((ex, i) => {
                const txHash = ex.txHash || ex.tx_hash || '';
                const method = ex.methodName || ex.method_name || '';
                const loanId = ex.loanId || ex.loan_id || '';
                const revertReason = ex.revertReason ?? ex.revert_reason;
                const gasUsed = ex.gasUsed ?? ex.gas_used ?? 0;
                return (
                  <tr key={txHash + i}>
                    <td className="py-3 font-mono text-blue-700">{txHash.slice(0, 16)}...</td>
                    <td className="py-3 font-mono text-slate-800">{loanId}</td>
                    <td className="py-3 font-mono font-semibold text-slate-900">{method}()</td>
                    <td className="py-3 font-mono font-semibold">
                      <span className={ex.status === 'SUCCESS' ? 'text-emerald-700' : 'text-red-700'}>
                        {ex.status}
                      </span>
                    </td>
                    <td className="py-3 font-mono text-slate-600">
                      {revertReason ? revertReason : 'Executed & committed'}
                    </td>
                    <td className="py-3 text-right font-mono tabular-nums text-slate-500">{gasUsed}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function IpfsDocumentsPage() {
  const { token, apiFetch, selectedLoanId, notify } = useAuth();
  const [loans, setLoans] = useState<LoanRecord[]>([]);
  const [docs, setDocs] = useState<IpfsDocumentRecord[]>([]);
  const [storageMode, setStorageMode] = useState<string>('local-ipfs-blockstore');
  const [pinataConfigured, setPinataConfigured] = useState<boolean>(false);
  const [targetLoanId, setTargetLoanId] = useState('');
  const [cidQuery, setCidQuery] = useState('');
  const [inspectResult, setInspectResult] = useState<any>(null);
  const [agreementError, setAgreementError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    const [loanRes, docRes] = await Promise.all([
      apiFetch<{ loans: LoanRecord[] }>('/api/loans'),
      apiFetch<{ documents: IpfsDocumentRecord[]; storageMode: string; pinataConfigured?: boolean }>('/api/ipfs/documents'),
    ]);
    setLoans(loanRes.loans);
    setDocs(docRes.documents);
    setStorageMode(docRes.storageMode);
    setPinataConfigured(Boolean(docRes.pinataConfigured));
    if (!targetLoanId && loanRes.loans.length > 0) {
      setTargetLoanId(selectedLoanId || loanRes.loans[0].id);
    }
  }

  useEffect(() => {
    refresh().catch((err: any) => notify('error', err.message));
  }, []);

  async function handleGenerateAgreement() {
    if (!targetLoanId) return;
    setBusy(true);
    setAgreementError(null);
    try {
      const response = await fetch('/api/ipfs/generate-agreement', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ loanId: targetLoanId }),
      });
      const res = await response.json().catch(() => ({}));
      if (!response.ok) {
        const msg = res.error || 'Failed to generate signed loan agreement PDF.';
        setAgreementError(msg);
        notify('error', msg);
        return;
      }
      if (res.externalVerified) {
        notify('success', `Generated signed PDF and verified external Pinata IPFS CID: ${res.document.cid}`);
      } else if (res.pinataError) {
        notify(
          'info',
          `PDF saved to local content-addressed store (CID: ${res.document.cid}). Pinata upload/retrieval check failed: ${res.pinataError}`
        );
      } else {
        notify(
          'success',
          `Generated signed PDF in local content-addressed blockstore (CIDv1: ${res.document.cid}).`
        );
      }
      setCidQuery(res.document.cid);
      await refresh();
    } catch (err: any) {
      setAgreementError(err.message);
      notify('error', err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handlePdfUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !targetLoanId) return;
    if (file.type !== 'application/pdf') {
      notify('error', 'Please select a valid PDF document.');
      return;
    }
    setBusy(true);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const res = await apiFetch<{
        document: IpfsDocumentRecord;
        externalVerified?: boolean;
        pinataError?: string;
      }>('/api/ipfs/upload', {
        method: 'POST',
        body: JSON.stringify({ loanId: targetLoanId, fileName: file.name, base64Data }),
      });
      if (res.externalVerified) {
        notify('success', `Uploaded ${file.name} and verified external Pinata CID: ${res.document.cid}`);
      } else if (res.pinataError) {
        notify(
          'info',
          `Saved ${file.name} locally (CID: ${res.document.cid}). External Pinata unverified: ${res.pinataError}`
        );
      } else {
        notify('success', `Stored ${file.name} in local content-addressed blockstore (CID: ${res.document.cid})`);
      }
      setCidQuery(res.document.cid);
      await refresh();
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  async function handleRetrieveInspect(e: React.FormEvent) {
    e.preventDefault();
    if (!cidQuery.trim()) return;
    try {
      const res = await apiFetch<any>(`/api/ipfs/inspect/${cidQuery.trim()}`);
      setInspectResult(res);
      if (res.integrityMatches) {
        notify('success', `Verified CID ${cidQuery.trim()} (${res.verifiedBytes} bytes, SHA-256 & CIDv1 matched).`);
      } else {
        notify('error', `CID ${cidQuery.trim()} retrieved but failed byte integrity verification.`);
      }
    } catch (err: any) {
      setInspectResult(null);
      notify('error', err.message);
    }
  }

  async function downloadByCid(cid: string, fileName: string) {
    try {
      const res = await fetch(`/api/ipfs/retrieve/${cid}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Document retrieval failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || `${cid}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      notify('error', err.message);
    }
  }

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <HardDrive className="w-6 h-6 text-blue-600 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">
                IPFS Content-Addressed Document Storage
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Active Environment:{' '}
                <span className="font-mono font-semibold text-slate-800">
                  {pinataConfigured && storageMode === 'pinata'
                    ? 'External Decentralized IPFS (Pinata Network — Upload + Gateway Retrieval Verified)'
                    : 'Local Content-Addressed IPFS Blockstore (SHA-256 + Raw Multihash CIDv1; Non-External Fallback)'}
                </span>
              </p>
            </div>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold whitespace-nowrap self-start ${
              pinataConfigured
                ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                : 'bg-amber-50 border border-amber-200 text-amber-800'
            }`}
          >
            {pinataConfigured ? 'Pinata JWT Active' : 'Local Blockstore Only (PINATA_JWT Unset)'}
          </span>
        </div>
        {!pinataConfigured && (
          <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
            External Pinata decentralized pinning is disabled until <code className="font-mono font-semibold">PINATA_JWT</code>{' '}
            is configured on the server. CIDs below are authentic content-addressed SHA-256 CIDv1 digests stored and
            verified in FinTrust&apos;s local blockstore rather than external IPFS nodes.
          </p>
        )}
      </div>

      <div className="grid lg:grid-cols-12 gap-6">
        {/* Generate or Upload Agreement */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h3 className="font-display text-base font-bold text-slate-900">
            Generate or Upload Loan Agreement PDF
          </h3>
          <div>
            <label htmlFor="ipfs-loan" className="block text-xs font-medium text-slate-700 mb-1">
              Bind Document to Loan ID
            </label>
            <select
              id="ipfs-loan"
              value={targetLoanId}
              onChange={(e) => setTargetLoanId(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono bg-white"
            >
              {loans.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.id} · {l.borrowerName} ({l.status})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              disabled={busy || !targetLoanId}
              onClick={handleGenerateAgreement}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{busy ? 'Generating CIDv1...' : 'Generate & Pin Loan Agreement PDF'}</span>
            </button>

            <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer">
              <Upload className="w-4 h-4" />
              <span>Upload Custom PDF</span>
              <input type="file" accept="application/pdf" className="hidden" onChange={handlePdfUpload} />
            </label>
          </div>

          {agreementError && (
            <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="font-semibold">Unable to Generate Signed Confirmation PDF</p>
                <p className="mt-0.5">{agreementError}</p>
              </div>
              <button
                type="button"
                onClick={() => setAgreementError(null)}
                className="text-red-700 hover:underline font-semibold shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>

        {/* Retrieve by CID */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h3 className="font-display text-base font-bold text-slate-900">Retrieve Document by IPFS CID</h3>
          <form onSubmit={handleRetrieveInspect} className="flex gap-2">
            <input
              type="text"
              value={cidQuery}
              onChange={(e) => setCidQuery(e.target.value)}
              placeholder="Paste CIDv1 (e.g., bafkrei...)"
              className="flex-1 px-3.5 py-2.5 rounded-lg border border-slate-300 text-xs font-mono"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#0A1628] text-white text-xs font-semibold whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5" />
              <span>Retrieve</span>
            </button>
          </form>

          {inspectResult && (
            <div
              className={`p-4 rounded-lg border text-xs space-y-1.5 ${
                inspectResult.integrityMatches
                  ? 'bg-emerald-50 border-emerald-200'
                  : 'bg-red-50 border-red-200'
              }`}
            >
              <div
                className={`font-bold ${
                  inspectResult.integrityMatches ? 'text-emerald-900' : 'text-red-900'
                }`}
              >
                {inspectResult.integrityMatches
                  ? `CID & Byte Integrity Verified · ${inspectResult.verifiedBytes.toLocaleString()} bytes`
                  : 'Integrity Check Failed'}
              </div>
              <div className="font-mono text-slate-800 break-all">CID: {inspectResult.cid}</div>
              {inspectResult.computedSha256 && (
                <div className="font-mono text-[11px] text-slate-700 break-all">
                  Recomputed SHA-256: {inspectResult.computedSha256}
                </div>
              )}
              {inspectResult.computedRawCid && (
                <div className="font-mono text-[11px] text-slate-700 break-all">
                  Recomputed CIDv1: {inspectResult.computedRawCid}
                </div>
              )}
              <div className="font-mono text-[11px] text-slate-700">
                Retrieval Source:{' '}
                <span className="font-semibold">
                  {inspectResult.retrievalSource === 'pinata-gateway'
                    ? 'External Pinata IPFS Gateway'
                    : inspectResult.retrievalSource === 'local-blockstore'
                      ? 'Local Content-Addressed Blockstore'
                      : inspectResult.retrievalSource}
                </span>{' '}
                · External Pinata Verified: {inspectResult.externalVerified ? 'Yes' : 'No (Local Only)'}
              </div>
              <button
                type="button"
                onClick={() =>
                  downloadByCid(inspectResult.cid, inspectResult.metadata?.file_name || 'agreement.pdf')
                }
                className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-700 text-white font-semibold"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Verified PDF</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Stored Documents Table */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h3 className="font-display text-base font-bold text-slate-900 mb-4">
          Anchored IPFS Records ({docs.length})
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="pb-3 font-medium">Loan ID</th>
                <th className="pb-3 font-medium">Document</th>
                <th className="pb-3 font-medium">IPFS CIDv1</th>
                <th className="pb-3 font-medium">Storage</th>
                <th className="pb-3 font-medium">External Pinning</th>
                <th className="pb-3 font-medium text-right">Size</th>
                <th className="pb-3 font-medium text-right">Download</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {docs.map((doc) => {
                const isExt = Boolean(doc.external_verified);
                return (
                  <tr key={doc.id}>
                    <td className="py-3 font-mono font-semibold text-slate-900">{doc.loan_id}</td>
                    <td className="py-3 font-medium text-slate-800">{doc.file_name}</td>
                    <td className="py-3 font-mono text-blue-700 break-all max-w-[260px]">{doc.cid}</td>
                    <td className="py-3 font-mono text-slate-600">{doc.storage_mode}</td>
                    <td className="py-3">
                      {isExt ? (
                        <span className="font-semibold text-emerald-700">Pinata Verified</span>
                      ) : (
                        <div>
                          <span className="font-semibold text-amber-700">Local Only</span>
                          {doc.pinata_error ? (
                            <p className="text-[10px] text-red-600 max-w-[180px] truncate" title={doc.pinata_error}>
                              {doc.pinata_error}
                            </p>
                          ) : null}
                        </div>
                      )}
                    </td>
                    <td className="py-3 text-right font-mono tabular-nums text-slate-600">
                      {(doc.size_bytes / 1024).toFixed(1)} KB
                    </td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        onClick={() => downloadByCid(doc.cid, doc.file_name)}
                        className="inline-flex items-center gap-1 text-blue-600 hover:underline font-semibold"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>PDF</span>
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
  );
}
