import React from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  FileCheck2,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { useAuth, defaultRouteForRole } from '../context/AuthContext';
import { StatusCards } from '../components/StatusCards';

export function WelcomeOnboardingPage() {
  const { user, navigate } = useAuth();
  if (!user) return null;

  const isProfileComplete = user.profileStatus === 'COMPLETED';
  const isKycVerified = user.identityStatus === 'Verified';
  const areDocsSubmitted = user.documentStatus === 'All Required Documents Submitted';

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="bg-[#0A1628] text-white rounded-xl p-7 sm:p-9 border border-slate-800">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">
              Account Created · Profile Status: {user.profileStatus}
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-bold leading-tight">
              Welcome to FinTrust, {user.fullName}
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              Your basic authenticated account (<span className="font-mono text-blue-300">{user.email}</span>) and DID (
              <span className="font-mono text-slate-200">{user.did}</span>) are ready. No personal, financial, or KYC
              information has been assumed—complete the onboarding steps below to unlock smart loan applications.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 shrink-0">
            {!isProfileComplete ? (
              <button
                type="button"
                onClick={() => navigate('profile-wizard')}
                className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors whitespace-nowrap"
              >
                <UserPlus className="w-4 h-4" />
                <span>Complete Your Profile</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : !isKycVerified ? (
              <button
                type="button"
                onClick={() => navigate('identity-kyc')}
                className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors whitespace-nowrap"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Start Digital KYC Verification</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigate(defaultRouteForRole(user.role, 'COMPLETED'))}
                className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold transition-colors whitespace-nowrap"
              >
                <span>Open Dashboard</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 4 Required Status Dashboard Cards */}
      <StatusCards user={user} onNavigate={(r) => navigate(r)} />

      {/* Onboarding Progress Checklist */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-lg font-bold text-slate-900">Verification & Loan Readiness Steps</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Each stage validates independently before enabling AI credit scoring and loan submission.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate(user.role === 'lender' ? 'lender-dashboard' : 'borrower-dashboard')}
            className="text-xs font-semibold text-slate-600 hover:text-slate-900 underline self-start sm:self-auto"
          >
            Preview Dashboard →
          </button>
        </div>

        <div className="grid md:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold text-slate-500">STEP 1</span>
                {isProfileComplete && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
              </div>
              <h4 className="font-display font-bold text-slate-900 flex items-center gap-2">
                <ClipboardList className="w-4 h-4 text-blue-600" />
                <span>4-Step User Profile</span>
              </h4>
              <p className="text-xs text-slate-600 leading-relaxed">
                Enter personal contact details, employment category, and monthly financial metrics.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('profile-wizard')}
              className="w-full py-2 px-3 rounded-lg bg-[#0A1628] hover:bg-blue-700 text-white text-xs font-semibold transition-colors"
            >
              {isProfileComplete ? 'Edit Completed Profile' : 'Complete Your Profile'}
            </button>
          </div>

          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold text-slate-500">STEP 2</span>
                {isKycVerified && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
              </div>
              <h4 className="font-display font-bold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600" />
                <span>Digital Identity & Demo KYC</span>
              </h4>
              <p className="text-xs text-slate-600 leading-relaxed">
                Submit fictional demo references, sample ID proof, signed challenge, and optional device passkey.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('identity-kyc')}
              className="w-full py-2 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-900 text-xs font-semibold transition-colors"
            >
              {isKycVerified ? 'View Verified KYC' : 'Open Identity Verification'}
            </button>
          </div>

          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold text-slate-500">STEP 3</span>
                {areDocsSubmitted && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
              </div>
              <h4 className="font-display font-bold text-slate-900 flex items-center gap-2">
                <FileCheck2 className="w-4 h-4 text-blue-600" />
                <span>Loan Document & Application</span>
              </h4>
              <p className="text-xs text-slate-600 leading-relaxed">
                Upload required documents tailored to your employment type before submitting for AI risk scoring.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('loan-apply')}
              className="w-full py-2 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-900 text-xs font-semibold transition-colors"
            >
              Go to Loan Application
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
