import React from 'react';
import {
  CheckCircle2,
  Clock,
  FileCheck2,
  Fingerprint,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserX,
} from 'lucide-react';
import { PageRoute, UserProfile } from '../types';

interface StatusCardsProps {
  user: UserProfile;
  onNavigate?: (route: PageRoute) => void;
  compact?: boolean;
}

export function StatusCards({ user, onNavigate, compact = false }: StatusCardsProps) {
  const profileComplete = user.profileStatus === 'COMPLETED';
  const identityVerified = user.identityStatus === 'Verified';
  const identityRejected = user.identityStatus === 'Rejected';
  const docsSubmitted = user.documentStatus === 'All Required Documents Submitted';
  const biometricEnabled = user.biometricStatus === 'Enabled';

  const cards = [
    {
      label: 'PROFILE STATUS',
      value: profileComplete ? 'Completed' : 'Incomplete',
      detail: profileComplete ? 'All 4 profile steps verified' : 'Complete your 4-step profile',
      icon: profileComplete ? UserCheck : UserX,
      tone: profileComplete
        ? 'border-emerald-200 bg-emerald-50/40 text-emerald-800'
        : 'border-amber-200 bg-amber-50/40 text-amber-800',
      iconColor: profileComplete ? 'text-emerald-600' : 'text-amber-600',
      route: 'profile-wizard' as PageRoute,
      actionText: profileComplete ? 'View Profile' : 'Complete Profile',
    },
    {
      label: 'IDENTITY STATUS',
      value: user.identityStatus,
      detail: identityVerified
        ? 'Demo KYC & digital signature verified'
        : identityRejected
          ? 'Re-submit demo KYC details'
          : 'Simulated Aadhaar/PAN & challenge required',
      icon: identityVerified ? ShieldCheck : identityRejected ? ShieldAlert : Clock,
      tone: identityVerified
        ? 'border-emerald-200 bg-emerald-50/40 text-emerald-800'
        : identityRejected
          ? 'border-red-200 bg-red-50/40 text-red-800'
          : 'border-slate-200 bg-white text-slate-800',
      iconColor: identityVerified
        ? 'text-emerald-600'
        : identityRejected
          ? 'text-red-600'
          : 'text-blue-600',
      route: 'identity-kyc' as PageRoute,
      actionText: identityVerified ? 'Inspect KYC' : 'Verify Identity',
    },
    {
      label: 'DOCUMENT STATUS',
      value: user.documentStatus,
      detail: docsSubmitted ? 'Required proofs uploaded' : 'Upload employment-specific PDF/JPG proofs',
      icon: docsSubmitted ? CheckCircle2 : FileCheck2,
      tone: docsSubmitted
        ? 'border-emerald-200 bg-emerald-50/40 text-emerald-800'
        : 'border-slate-200 bg-white text-slate-800',
      iconColor: docsSubmitted ? 'text-emerald-600' : 'text-blue-600',
      route: 'loan-apply' as PageRoute,
      actionText: docsSubmitted ? 'View Documents' : 'Upload Documents',
    },
    {
      label: 'BIOMETRIC STATUS',
      value: user.biometricStatus,
      detail: biometricEnabled
        ? 'Passkey / device MFA enrolled'
        : 'Optional hardware WebAuthn passkey',
      icon: Fingerprint,
      tone: biometricEnabled
        ? 'border-blue-200 bg-blue-50/40 text-blue-900'
        : 'border-slate-200 bg-white text-slate-800',
      iconColor: biometricEnabled ? 'text-blue-600' : 'text-slate-500',
      route: 'identity-kyc' as PageRoute,
      actionText: biometricEnabled ? 'Manage Passkey' : 'Enable Biometrics',
    },
  ];

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <div
            key={card.label}
            className={`rounded-xl border p-4 sm:p-5 flex flex-col justify-between transition-colors ${card.tone}`}
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                  {card.label}
                </span>
                <Icon className={`w-4 h-4 shrink-0 ${card.iconColor}`} />
              </div>
              <p className="font-display text-base font-bold mt-2 leading-snug">{card.value}</p>
              {!compact && (
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">{card.detail}</p>
              )}
            </div>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate(card.route)}
                className="mt-3 text-left text-xs font-semibold text-blue-600 hover:text-blue-700 hover:underline whitespace-nowrap"
              >
                {card.actionText} →
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
