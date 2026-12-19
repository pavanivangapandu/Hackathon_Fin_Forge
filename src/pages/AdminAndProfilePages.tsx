import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  FileCheck2,
  Fingerprint,
  History,
  KeyRound,
  RefreshCw,
  Save,
  Settings,
  ShieldAlert,
  ShieldCheck,
  User,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { PhoneEmailVerificationCard } from '../components/PhoneEmailVerificationCard';
import { SignatureSection } from '../components/SignatureSection';
import {
  BiometricAuditEvent,
  ChainVerificationResult,
  DetailedUserProfile,
  IdentityVerificationRecord,
  IpfsDocumentRecord,
  LedgerBlock,
  LoanRecord,
  LoginActivityRecord,
  RepaymentRecord,
  StoredDocumentRecord,
  UserProfile,
  WebAuthnCredentialRecord,
} from '../types';
import { StatusCards } from '../components/StatusCards';
import { formatINR, LoanStatusLabel, RiskCategoryLabel } from '../components/StatusText';

export function AdminDashboardPage() {
  const { apiFetch, navigate, notify } = useAuth();
  const [data, setData] = useState<{
    users: UserProfile[];
    loans: LoanRecord[];
    ledgerCount: number;
    verification: ChainVerificationResult;
    documents: IpfsDocumentRecord[];
    recentTimeline: LedgerBlock[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadOverview = useCallback(
    async (silent = true) => {
      if (!silent) setRefreshing(true);
      try {
        const res = await apiFetch<any>('/api/admin/overview');
        setData(res);
      } catch (err: any) {
        if (!silent) notify('error', err.message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [apiFetch, notify]
  );

  useEffect(() => {
    void loadOverview(false);
    const intervalId = window.setInterval(() => {
      void loadOverview(true);
    }, 8000);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadOverview(true);
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [loadOverview]);

  if (loading || !data) {
    return <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-900">Admin &amp; Compliance Auditor Console</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Real-time oversight of digital identities, KYC readiness, loan lifecycle events, blockchain integrity, and
            IPFS anchors.
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadOverview(false)}
            className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Syncing...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('blockchain')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0A1628] hover:bg-slate-800 text-white text-sm font-semibold whitespace-nowrap"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Open Tamper Verifier</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Total Users</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-2 tabular-nums">{data.users.length}</p>
          <p className="text-xs text-slate-400 mt-1">DIDs issued</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Loan Applications</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-2 tabular-nums">{data.loans.length}</p>
          <p className="text-xs text-slate-400 mt-1">Tracked end-to-end</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Transaction Count</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 mt-2 tabular-nums">{data.ledgerCount}</p>
          <p className="text-xs text-slate-400 mt-1">Sealed ledger blocks</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Blockchain Status</p>
          <div className="mt-2.5 flex items-center gap-1.5">
            {data.verification.valid ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                <span className="text-sm font-bold text-emerald-700">Verified Intact</span>
              </>
            ) : (
              <>
                <ShieldAlert className="w-4 h-4 text-red-700" />
                <span className="text-sm font-bold text-red-700">Tamper Alert</span>
              </>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-1.5">SHA-256 chain check</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">IPFS Storage Records</p>
          <p className="font-mono text-2xl font-semibold text-blue-700 mt-2 tabular-nums">
            {data.documents.length}
          </p>
          <p className="text-xs text-slate-400 mt-1">CIDv1 anchored PDFs</p>
        </div>
      </div>

      {/* Users Directory & Activity Timeline */}
      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="font-display text-base font-bold text-slate-900 mb-4">
            Registered Identities, Profile &amp; KYC Status
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="pb-2.5 font-medium">User</th>
                  <th className="pb-2.5 font-medium">Role</th>
                  <th className="pb-2.5 font-medium">Profile</th>
                  <th className="pb-2.5 font-medium">KYC</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-3">
                      <div className="font-semibold text-slate-900">{u.fullName}</div>
                      <div className="text-slate-500">{u.email}</div>
                    </td>
                    <td className="py-3 font-mono uppercase text-slate-700">{u.role}</td>
                    <td className="py-3 font-medium text-slate-700">{u.profileStatus}</td>
                    <td className="py-3 font-medium text-blue-700">{u.identityStatus}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="font-display text-base font-bold text-slate-900 mb-4">System Activity Timeline</h3>
          <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
            {data.recentTimeline.map((evt) => (
              <div
                key={evt.txId}
                className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100 last:border-b-0 text-xs"
              >
                <div>
                  <div className="font-semibold text-slate-900">
                    {evt.eventType} · <span className="font-mono text-blue-700">{evt.loanId}</span>
                  </div>
                  <div className="font-mono text-slate-500 mt-0.5">
                    {evt.txId} · {evt.actorDid.slice(0, 28)}...
                  </div>
                </div>
                <span className="font-mono text-slate-400 whitespace-nowrap">
                  {new Date(evt.timestamp).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Complete Loan Lifecycle Table */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h3 className="font-display text-base font-bold text-slate-900 mb-4">All Loan Lifecycle Records</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="pb-3 font-medium">Loan ID</th>
                <th className="pb-3 font-medium">Borrower</th>
                <th className="pb-3 font-medium text-right">Amount</th>
                <th className="pb-3 font-medium text-right">Outstanding</th>
                <th className="pb-3 font-medium pl-4">AI Risk</th>
                <th className="pb-3 font-medium">Status</th>
                <th className="pb-3 font-medium">IPFS CID</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.loans.map((l) => (
                <tr key={l.id}>
                  <td className="py-3 font-mono font-semibold text-slate-900">{l.id}</td>
                  <td className="py-3 font-medium text-slate-800">{l.borrowerName}</td>
                  <td className="py-3 text-right font-mono tabular-nums">{formatINR(l.requestedAmount)}</td>
                  <td className="py-3 text-right font-mono tabular-nums">{formatINR(l.outstandingBalance)}</td>
                  <td className="py-3 pl-4">
                    <RiskCategoryLabel risk={l.riskCategory} />
                  </td>
                  <td className="py-3">
                    <LoanStatusLabel status={l.status} />
                  </td>
                  <td className="py-3 font-mono text-blue-700 truncate max-w-[170px]">
                    {l.ipfsCid || 'Pending'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

type ProfileTab = 'overview' | 'details' | 'kyc' | 'history' | 'preferences';

export function ProfileSettingsPage() {
  const { user, token, apiFetch, refreshUser, navigate, notify } = useAuth();
  const [activeTab, setActiveTab] = useState<ProfileTab>('overview');
  const [profile, setProfile] = useState<DetailedUserProfile | null>(null);
  const [identity, setIdentity] = useState<IdentityVerificationRecord | null>(null);
  const [documents, setDocuments] = useState<StoredDocumentRecord[]>([]);
  const [passkeys, setPasskeys] = useState<WebAuthnCredentialRecord[]>([]);
  const [biometricAuditEvents, setBiometricAuditEvents] = useState<BiometricAuditEvent[]>([]);
  const [loginActivity, setLoginActivity] = useState<LoginActivityRecord[]>([]);
  const [loans, setLoans] = useState<LoanRecord[]>([]);
  const [repayments, setRepayments] = useState<RepaymentRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [verification, setVerification] = useState<{
    valid: boolean;
    recoveredSigner: string | null;
    expectedIssuerAddress: string;
  } | null>(null);
  const [verifying, setVerifying] = useState(false);

  // Preferences state
  const [emailAlerts, setEmailAlerts] = useState(true);
  const [loanUpdates, setLoanUpdates] = useState(true);
  const [securityAlerts, setSecurityAlerts] = useState(true);
  const [twoFactorPrompt, setTwoFactorPrompt] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);

  async function reloadProfileData() {
    const [profRes, loanRes, repRes] = await Promise.all([
      apiFetch<{
        profile: DetailedUserProfile | null;
        identity: IdentityVerificationRecord | null;
        documents: StoredDocumentRecord[];
        passkeys: WebAuthnCredentialRecord[];
        biometricAuditEvents: BiometricAuditEvent[];
        loginActivity: LoginActivityRecord[];
      }>('/api/profile'),
      apiFetch<{ loans: LoanRecord[] }>('/api/loans'),
      apiFetch<{ repayments: RepaymentRecord[] }>('/api/repayments'),
    ]);
    setProfile(profRes.profile);
    setIdentity(profRes.identity);
    setDocuments(profRes.documents || []);
    setPasskeys(profRes.passkeys || []);
    setBiometricAuditEvents(profRes.biometricAuditEvents || []);
    setLoginActivity(profRes.loginActivity || []);
    setLoans(loanRes.loans || []);
    setRepayments(repRes.repayments || []);

    if (profRes.profile) {
      setEmailAlerts(profRes.profile.notificationPrefs?.emailAlerts ?? true);
      setLoanUpdates(profRes.profile.notificationPrefs?.loanUpdates ?? true);
      setSecurityAlerts(profRes.profile.notificationPrefs?.securityAlerts ?? true);
      setTwoFactorPrompt(profRes.profile.accountPrefs?.twoFactorPrompt ?? false);
    }
  }

  useEffect(() => {
    let active = true;
    reloadProfileData()
      .catch((err: any) => {
        if (active) notify('error', err.message || 'Failed to load profile dashboard.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiFetch, notify]);

  async function handleRevokePasskey(credentialId: string) {
    try {
      await apiFetch(`/api/webauthn/credentials/${encodeURIComponent(credentialId)}`, { method: 'DELETE' });
      await refreshUser();
      await reloadProfileData();
      notify('info', 'Passkey revoked.');
    } catch (err: any) {
      notify('error', err.message || 'Failed to revoke passkey.');
    }
  }

  if (!user) return null;

  const profilePct = user.profileStatus === 'COMPLETED' ? 100 : 0;
  const kycPct =
    user.identityStatus === 'Verified'
      ? 100
      : identity?.demoAadhaarRef && identity?.digitalSignatureVerified
        ? 75
        : identity?.demoAadhaarRef
          ? 40
          : 0;

  async function verifyCredential() {
    setVerifying(true);
    try {
      const res = await apiFetch<{ verification: any }>('/api/identity/verify', { method: 'POST' });
      setVerification(res.verification);
      if (res.verification.valid) {
        notify('success', 'Verifiable Credential ECDSA signature mathematically verified.');
      } else {
        notify('error', 'Credential signature check failed.');
      }
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setVerifying(false);
    }
  }

  async function savePreferences() {
    setSavingPrefs(true);
    try {
      await apiFetch('/api/profile/preferences', {
        method: 'PATCH',
        body: JSON.stringify({
          notificationPrefs: { emailAlerts, loanUpdates, securityAlerts },
          accountPrefs: { currency: 'INR', twoFactorPrompt, theme: 'navy-blue' },
        }),
      });
      notify('success', 'Notification and security preferences saved.');
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setSavingPrefs(false);
    }
  }

  async function previewDoc(docId: string) {
    try {
      const res = await fetch(`/api/documents/file/${docId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Unable to preview document.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      notify('error', err.message);
    }
  }

  const tabs: Array<{ id: ProfileTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: 'Overview & Status', icon: User },
    { id: 'details', label: 'Personal & Financial', icon: FileCheck2 },
    { id: 'kyc', label: 'Identity & Biometrics', icon: ShieldCheck },
    { id: 'history', label: 'Documents & History', icon: History },
    { id: 'preferences', label: 'Preferences & Security', icon: Settings },
  ];

  if (loading) {
    return <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Header Summary */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6">
          <div className="flex items-center gap-4">
            {profile?.avatarDataUrl || user.avatarUrl ? (
              <img
                src={profile?.avatarDataUrl || user.avatarUrl}
                alt={user.fullName}
                referrerPolicy="no-referrer"
                className="w-16 h-16 rounded-full object-cover border border-slate-200 bg-slate-100 shrink-0"
              />
            ) : (
              <div className="w-16 h-16 rounded-full bg-[#0A1628] text-white flex items-center justify-center font-display text-xl font-bold shrink-0">
                {user.fullName.charAt(0).toUpperCase()}
              </div>
            )}
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">{user.fullName}</h2>
              <p className="text-sm text-slate-500">
                {user.email} · <span className="uppercase font-mono text-xs font-semibold">{user.role}</span>
              </p>
              <p className="text-xs font-mono text-slate-400 mt-0.5">{user.did}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate('profile-wizard')}
              className="px-4 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-800 whitespace-nowrap"
            >
              {user.profileStatus === 'COMPLETED' ? 'Edit 4-Step Profile' : 'Complete Your Profile'}
            </button>
            <button
              type="button"
              disabled={verifying}
              onClick={verifyCredential}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{verifying ? 'Verifying...' : 'Verify ECDSA Credential'}</span>
            </button>
          </div>
        </div>

        {/* Separate Profile Completion & KYC Completion Bars */}
        <div className="grid sm:grid-cols-2 gap-4 pt-3 border-t border-slate-200">
          <div>
            <div className="flex justify-between text-xs mb-1.5">
              <span className="font-semibold text-slate-700">Profile Completion</span>
              <span className="font-mono font-bold text-slate-900">{profilePct}% ({user.profileStatus})</span>
            </div>
            <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className={`h-full ${profilePct === 100 ? 'bg-emerald-600' : 'bg-amber-500'}`}
                style={{ width: `${profilePct}%` }}
              />
            </div>
          </div>
          <div>
            <div className="flex justify-between text-xs mb-1.5">
              <span className="font-semibold text-slate-700">Digital KYC Completion</span>
              <span className="font-mono font-bold text-blue-700">{kycPct}% ({user.identityStatus})</span>
            </div>
            <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className={`h-full ${kycPct === 100 ? 'bg-emerald-600' : 'bg-blue-600'}`}
                style={{ width: `${kycPct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {verification && (
        <div
          className={`p-4 rounded-xl border text-xs font-mono ${
            verification.valid
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div>Signature Status: {verification.valid ? 'VALID ECDSA secp256k1 PROOF' : 'INVALID'}</div>
          <div className="mt-1">Recovered Signer: {verification.recoveredSigner}</div>
          <div>Authority Issuer: {verification.expectedIssuerAddress}</div>
        </div>
      )}

      {/* Horizontal Tab Bar */}
      <div className="flex items-center gap-1 p-1.5 bg-white border border-slate-200 rounded-xl overflow-x-auto">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                active ? 'bg-[#0A1628] text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <PhoneEmailVerificationCard />
          <StatusCards user={user} onNavigate={(r) => navigate(r)} />

          {user.role === 'borrower' && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-700">
                Ready to apply? Once Email, 4-Step Profile, and Digital KYC are verified, return directly to your Loan Application.
              </div>
              <button
                type="button"
                onClick={() => navigate('loan-apply')}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap"
              >
                Return to Loan Application
              </button>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">Cryptographic Identity &amp; W3C VC</h3>
            <div className="grid sm:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                <span className="text-slate-500">Decentralized Identifier (DID)</span>
                <p className="font-mono font-semibold text-slate-900 mt-1 break-all">{user.did}</p>
              </div>
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                <span className="text-slate-500">Ethereum Wallet Address</span>
                <p className="font-mono font-semibold text-slate-900 mt-1 break-all">{user.walletAddress}</p>
              </div>
            </div>
            <pre className="p-4 rounded-lg bg-[#0A1628] text-slate-200 text-[11px] font-mono overflow-x-auto">
              {JSON.stringify(user.credential, null, 2)}
            </pre>
          </div>
        </div>
      )}

      {activeTab === 'details' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-bold text-slate-900">
              Personal, Contact, Professional &amp; Financial Profile
            </h3>
            <button
              type="button"
              onClick={() => navigate('profile-wizard')}
              className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
            >
              {profile ? 'Edit Details in Wizard' : 'Complete Your Profile'}
            </button>
          </div>

          {!profile ? (
            <div className="p-8 rounded-xl bg-slate-50 border border-slate-200 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-900">No Profile Details Entered Yet</p>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                FinTrust never inserts fictional personal or financial data automatically. Click &quot;Complete Your
                Profile&quot; to enter your details.
              </p>
            </div>
          ) : (
            <div className="grid md:grid-cols-2 gap-6 text-xs">
              <div className="space-y-2 p-4 rounded-xl bg-slate-50 border border-slate-200">
                <h4 className="font-bold text-slate-900 pb-2 border-b border-slate-200">Personal &amp; Contact</h4>
                <p><span className="text-slate-500">Full Name:</span> {profile.fullName}</p>
                <p><span className="text-slate-500">Date of Birth:</span> {profile.dateOfBirth}</p>
                <p><span className="text-slate-500">Gender:</span> {profile.gender || 'Not specified'}</p>
                <p><span className="text-slate-500">Mobile:</span> {profile.mobileNumber}</p>
                <p><span className="text-slate-500">Nationality:</span> {profile.nationality}</p>
                <p><span className="text-slate-500">Address:</span> {profile.address}, {profile.city}, {profile.state} {profile.postalCode}</p>
              </div>

              <div className="space-y-2 p-4 rounded-xl bg-slate-50 border border-slate-200">
                <h4 className="font-bold text-slate-900 pb-2 border-b border-slate-200">Professional &amp; Financial</h4>
                <p><span className="text-slate-500">Employment Type:</span> {profile.employmentType}</p>
                <p><span className="text-slate-500">Occupation:</span> {profile.occupation} ({profile.employmentStatus})</p>
                <p><span className="text-slate-500">Organization:</span> {profile.companyName}</p>
                <p><span className="text-slate-500">Monthly Income:</span> {formatINR(profile.monthlyIncome)}</p>
                <p><span className="text-slate-500">Monthly Expenses:</span> {formatINR(profile.monthlyExpenses)}</p>
                <p><span className="text-slate-500">Existing EMI / Loans:</span> {formatINR(profile.existingMonthlyEmi)} ({profile.existingLoansCount} active)</p>
                <p><span className="text-slate-500">Preferred Loan:</span> {formatINR(profile.preferredLoanAmount)} — {profile.loanPurpose}</p>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'kyc' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                Digital Identity, Demo KYC &amp; Biometric Passkey
              </h3>
              <button
                type="button"
                onClick={() => navigate('identity-kyc')}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
              >
                Manage KYC &amp; Passkeys
              </button>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500">Demo Aadhaar Reference</span>
                <p className="font-mono font-semibold text-slate-900 mt-1">
                  {identity?.demoAadhaarRef || 'Not Submitted'}
                </p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500">Demo PAN Reference</span>
                <p className="font-mono font-semibold text-slate-900 mt-1">
                  {identity?.demoPanRef || 'Not Submitted'}
                </p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500">Name Match / Signature</span>
                <p className="font-semibold text-slate-900 mt-1">
                  {identity?.nameMatchStatus || 'Pending'} ·{' '}
                  {identity?.digitalSignatureVerified ? 'Challenge Signed' : 'Unsigned'}
                </p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 sm:col-span-2 lg:col-span-3 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <Fingerprint className="w-5 h-5 text-blue-600" />
                  <div>
                    <p className="font-semibold text-slate-900">Biometric / Passkey Status: {user.biometricStatus}</p>
                    <p className="text-slate-500">{identity?.biometricDeviceStatus || 'No passkey enrolled yet'}</p>
                  </div>
                </div>
                <span className="font-mono text-slate-600">
                  {passkeys.filter((p) => !p.revoked).length} active passkey(s)
                </span>
              </div>
            </div>

            {passkeys.length > 0 && (
              <div className="pt-2 border-t border-slate-200 space-y-2">
                <p className="text-xs font-bold text-slate-800">Enrolled FIDO2 Passkeys</p>
                <div className="divide-y divide-slate-100 text-xs">
                  {passkeys.map((pk) => (
                    <div key={pk.id} className="py-2 flex items-center justify-between gap-3">
                      <div>
                        <span className="font-semibold text-slate-900">{pk.deviceLabel}</span>{' '}
                        <span className="font-mono text-slate-500">
                          · Counter {pk.counter} · {pk.revoked ? 'Revoked' : 'Active'}
                        </span>
                      </div>
                      {!pk.revoked && (
                        <button
                          type="button"
                          onClick={() => handleRevokePasskey(pk.id)}
                          className="text-red-600 hover:underline font-semibold"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {biometricAuditEvents.length > 0 && (
              <div className="pt-2 border-t border-slate-200 space-y-1">
                <p className="text-xs font-bold text-slate-800">Recent Biometric Events</p>
                {biometricAuditEvents.slice(0, 5).map((ev) => (
                  <div key={ev.id} className="text-[11px] flex justify-between gap-3 text-slate-600">
                    <span>
                      <strong className="font-mono text-blue-700">{ev.event_type}</strong>: {ev.details}
                    </span>
                    <span className="font-mono text-slate-400 shrink-0">{new Date(ev.timestamp).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <SignatureSection onStatusChanged={() => void refreshUser()} />
        </div>
      )}

      {activeTab === 'history' && (
        <div className="space-y-6">
          {/* Uploaded Documents with AI Metadata */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">
              Uploaded Verification &amp; Loan Documents (AI OCR Summary)
            </h3>
            {documents.length === 0 ? (
              <p className="text-xs text-slate-500">No documents uploaded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="pb-2.5 pr-3 font-medium">Required Type</th>
                      <th className="pb-2.5 pr-3 font-medium">File Name</th>
                      <th className="pb-2.5 pr-3 font-medium">Detected Type</th>
                      <th className="pb-2.5 pr-3 font-medium">Confidence</th>
                      <th className="pb-2.5 pr-3 font-medium">OCR</th>
                      <th className="pb-2.5 pr-3 font-medium">Status</th>
                      <th className="pb-2.5 pr-3 font-medium">Rejection Reason</th>
                      <th className="pb-2.5 pr-3 font-medium">Uploaded</th>
                      <th className="pb-2.5 font-medium text-right">View</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {documents.map((d) => (
                      <tr key={d.id} className={d.status === 'Rejected' ? 'bg-red-50/40' : ''}>
                        <td className="py-2.5 pr-3 font-semibold text-slate-900">{d.required_category || d.doc_type}</td>
                        <td className="py-2.5 pr-3 font-mono text-slate-600">{d.file_name}</td>
                        <td className="py-2.5 pr-3 text-slate-800">{d.detected_category || '—'}</td>
                        <td className="py-2.5 pr-3 font-mono text-slate-700">
                          {typeof d.ai_confidence === 'number' ? `${Math.round(d.ai_confidence * 100)}%` : '—'}
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-slate-500">{d.ocr_status || '—'}</td>
                        <td
                          className={`py-2.5 pr-3 font-semibold ${
                            d.status === 'Verified'
                              ? 'text-emerald-700'
                              : d.status === 'Rejected'
                                ? 'text-red-700'
                                : 'text-blue-700'
                          }`}
                        >
                          {d.status}
                        </td>
                        <td className="py-2.5 pr-3 text-red-700 max-w-[180px]">{d.rejection_reason || '—'}</td>
                        <td className="py-2.5 pr-3 font-mono text-slate-500 whitespace-nowrap">
                          {new Date(d.uploaded_at).toLocaleDateString()}
                        </td>
                        <td className="py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => previewDoc(d.id)}
                            className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline"
                          >
                            <span>Open</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Loan & Credit Risk Assessment History */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">Loan &amp; Credit Risk Assessment History</h3>
            {loans.length === 0 ? (
              <p className="text-xs text-slate-500">No loan applications or ML assessments recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="pb-2.5 font-medium">Loan ID</th>
                      <th className="pb-2.5 font-medium">Amount</th>
                      <th className="pb-2.5 font-medium">AI Risk Score</th>
                      <th className="pb-2.5 font-medium">Status</th>
                      <th className="pb-2.5 font-medium">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loans.map((l) => (
                      <tr key={l.id}>
                        <td className="py-2.5 font-mono font-semibold text-slate-900">{l.id}</td>
                        <td className="py-2.5 font-mono tabular-nums">{formatINR(l.requestedAmount)}</td>
                        <td className="py-2.5">
                          <RiskCategoryLabel risk={l.riskCategory} />
                        </td>
                        <td className="py-2.5">
                          <LoanStatusLabel status={l.status} />
                        </td>
                        <td className="py-2.5 font-mono text-slate-500">{new Date(l.createdAt).toLocaleDateString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Repayment History */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">Repayment History</h3>
            {repayments.length === 0 ? (
              <p className="text-xs text-slate-500">No repayment transactions recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="pb-2.5 font-medium">Repayment ID</th>
                      <th className="pb-2.5 font-medium">Loan ID</th>
                      <th className="pb-2.5 font-medium text-right">Amount</th>
                      <th className="pb-2.5 font-medium text-right">Remaining</th>
                      <th className="pb-2.5 font-medium pl-4">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {repayments.map((r) => (
                      <tr key={r.id}>
                        <td className="py-2.5 font-mono text-slate-900">{r.id}</td>
                        <td className="py-2.5 font-mono text-slate-600">{r.loan_id}</td>
                        <td className="py-2.5 text-right font-mono font-semibold text-emerald-700">
                          {formatINR(r.amount)}
                        </td>
                        <td className="py-2.5 text-right font-mono">{formatINR(r.remaining_balance)}</td>
                        <td className="py-2.5 pl-4 font-mono text-slate-500">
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
      )}

      {activeTab === 'preferences' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                Notification, Security &amp; Account Preferences
              </h3>
              <button
                type="button"
                disabled={savingPrefs || !profile}
                onClick={savePreferences}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingPrefs ? 'Saving...' : 'Save Preferences'}</span>
              </button>
            </div>

            {!profile && (
              <p className="text-xs text-amber-700">
                Complete your 4-step profile first to persist custom notification preferences.
              </p>
            )}

            <div className="grid sm:grid-cols-2 gap-4 text-xs">
              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 cursor-pointer">
                <div>
                  <span className="font-semibold text-slate-900 block">Email &amp; Ledger Alerts</span>
                  <span className="text-slate-500">Receive status notifications on loan decisions</span>
                </div>
                <input
                  type="checkbox"
                  checked={emailAlerts}
                  onChange={(e) => setEmailAlerts(e.target.checked)}
                  className="w-4 h-4 text-blue-600 rounded"
                />
              </label>

              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 cursor-pointer">
                <div>
                  <span className="font-semibold text-slate-900 block">Repayment Reminders</span>
                  <span className="text-slate-500">Alerts for upcoming EMI schedules</span>
                </div>
                <input
                  type="checkbox"
                  checked={loanUpdates}
                  onChange={(e) => setLoanUpdates(e.target.checked)}
                  className="w-4 h-4 text-blue-600 rounded"
                />
              </label>

              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 cursor-pointer">
                <div>
                  <span className="font-semibold text-slate-900 block">Security &amp; Sign-In Alerts</span>
                  <span className="text-slate-500">Log new session and passkey enrollment events</span>
                </div>
                <input
                  type="checkbox"
                  checked={securityAlerts}
                  onChange={(e) => setSecurityAlerts(e.target.checked)}
                  className="w-4 h-4 text-blue-600 rounded"
                />
              </label>

              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 cursor-pointer">
                <div>
                  <span className="font-semibold text-slate-900 block">Require Passkey / MFA Prompt</span>
                  <span className="text-slate-500">Enforce biometric/alt auth check on sensitive actions</span>
                </div>
                <input
                  type="checkbox"
                  checked={twoFactorPrompt}
                  onChange={(e) => setTwoFactorPrompt(e.target.checked)}
                  className="w-4 h-4 text-blue-600 rounded"
                />
              </label>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">Recent Login Activity</h3>
            {loginActivity.length === 0 ? (
              <p className="text-xs text-slate-500">No login activity recorded.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="pb-2.5 font-medium">Method</th>
                      <th className="pb-2.5 font-medium">Device / Agent</th>
                      <th className="pb-2.5 font-medium">Status</th>
                      <th className="pb-2.5 font-medium text-right">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loginActivity.map((act) => (
                      <tr key={act.id}>
                        <td className="py-2.5 font-semibold text-slate-900">{act.method}</td>
                        <td className="py-2.5 text-slate-600 truncate max-w-[260px]">{act.device_label}</td>
                        <td className="py-2.5 font-semibold text-emerald-700">{act.status}</td>
                        <td className="py-2.5 text-right font-mono text-slate-500">
                          {new Date(act.timestamp).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
