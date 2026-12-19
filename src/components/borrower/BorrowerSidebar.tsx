import React from 'react';
import {
  Activity,
  Bell,
  Blocks,
  CreditCard,
  FileCheck2,
  FileText,
  Fingerprint,
  Gauge,
  History,
  LayoutDashboard,
  LogOut,
  PenTool,
  Receipt,
  Scale,
  ShieldCheck,
  UserCheck,
  UserCircle2,
  WalletCards,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { TranslationKey } from '../../i18n/translations';
import { PageRoute, UserProfile } from '../../types';

export interface BorrowerNavItem {
  route: PageRoute;
  labelKey: TranslationKey;
  icon: React.ComponentType<{ className?: string }>;
}

export const BORROWER_NAV_ITEMS: BorrowerNavItem[] = [
  { route: 'borrower-dashboard', labelKey: 'nav.overview', icon: LayoutDashboard },
  { route: 'borrower-credit-score', labelKey: 'nav.creditScore', icon: Gauge },
  { route: 'profile-wizard', labelKey: 'nav.profile', icon: UserCheck },
  { route: 'identity-kyc', labelKey: 'gate.kycCheck', icon: ShieldCheck },
  { route: 'loan-apply', labelKey: 'nav.applyLoan', icon: FileText },
  { route: 'borrower-applications', labelKey: 'nav.myApplications', icon: WalletCards },
  { route: 'ai-risk', labelKey: 'nav.aiInsights', icon: Activity },
  { route: 'borrower-documents', labelKey: 'nav.documents', icon: FileCheck2 },
  { route: 'borrower-signature', labelKey: 'nav.signature', icon: PenTool },
  { route: 'borrower-biometrics', labelKey: 'nav.biometrics', icon: Fingerprint },
  { route: 'repay', labelKey: 'nav.repay', icon: CreditCard },
  { route: 'borrower-payment-history', labelKey: 'nav.paymentHistory', icon: History },
  { route: 'borrower-receipts', labelKey: 'nav.receipts', icon: Receipt },
  { route: 'borrower-notifications', labelKey: 'nav.notifications', icon: Bell },
  { route: 'blockchain', labelKey: 'nav.blockchain', icon: Blocks },
  { route: 'profile', labelKey: 'nav.profile', icon: UserCircle2 },
];

interface BorrowerSidebarProps {
  user: UserProfile;
  activeRoute: PageRoute;
  unreadAdvisoriesCount?: number;
  onNavigate: (route: PageRoute) => void;
  onSignOut: () => void;
  onBrandClick: () => void;
  onCloseMobile?: () => void;
}

export function BorrowerSidebar({
  user,
  activeRoute,
  unreadAdvisoriesCount = 0,
  onNavigate,
  onSignOut,
  onBrandClick,
  onCloseMobile,
}: BorrowerSidebarProps) {
  const { t } = useAuth();

  return (
    <div className="flex flex-col h-full bg-[#0A1628] text-slate-100">
      <div className="h-16 px-6 flex items-center border-b border-slate-800/80 shrink-0">
        <button
          type="button"
          onClick={onBrandClick}
          className="flex items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded"
        >
          <Scale className="w-5 h-5 text-blue-400 shrink-0" />
          <div className="min-w-0">
            <span className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap block leading-none">
              FinTrust
            </span>
            <span className="text-[10px] font-medium text-blue-300 tracking-wide uppercase block mt-0.5">
              {t('landing.borrowerPortal')}
            </span>
          </div>
        </button>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        {BORROWER_NAV_ITEMS.filter((item, idx, arr) => arr.findIndex((x) => x.route === item.route) === idx).map((item) => {
          const Icon = item.icon;
          const active = activeRoute === item.route;
          const showBadge = item.route === 'ai-risk' && unreadAdvisoriesCount > 0;
          return (
            <button
              key={item.route}
              type="button"
              onClick={() => {
                onNavigate(item.route);
                onCloseMobile?.();
              }}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-3 min-w-0">
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{t(item.labelKey)}</span>
              </span>
              {showBadge && (
                <span className="px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[10px] font-bold tabular-nums shrink-0">
                  {unreadAdvisoriesCount}
                </span>
              )}
            </button>
          );
        })}

        <div className="pt-2 mt-2 border-t border-slate-800/80">
          <button
            type="button"
            onClick={() => {
              onCloseMobile?.();
              onSignOut();
            }}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-rose-300 hover:bg-rose-950/50 hover:text-rose-200 transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span className="truncate">{t('common.signOut')}</span>
          </button>
        </div>
      </nav>

      <div className="p-4 border-t border-slate-800 shrink-0">
        <div className="flex items-center gap-3 px-1">
          {user.avatarUrl ? (
            <img
              src={user.avatarUrl}
              alt={user.fullName}
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-full object-cover border border-slate-700 shrink-0 bg-slate-800"
            />
          ) : (
            <div className="w-9 h-9 rounded-full bg-blue-600 text-white flex items-center justify-center font-display text-sm font-bold shrink-0">
              {user.fullName.charAt(0).toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-white truncate">{user.fullName}</p>
            <p className="text-xs text-slate-400 truncate">
              {user.emailVerified ? `${t('common.verified')} · ${user.email}` : t('common.notVerified')}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
