import React, { useEffect, useState } from 'react';
import { AlertTriangle, Menu, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { TranslationKey } from '../../i18n/translations';
import { PageRoute } from '../../types';
import { LanguageSelector } from '../LanguageSelector';
import { BorrowerSidebar } from './BorrowerSidebar';

const BORROWER_ROUTE_KEYS: Partial<Record<PageRoute, TranslationKey>> = {
  'welcome-onboarding': 'nav.overview',
  'borrower-dashboard': 'nav.overview',
  'borrower-credit-score': 'nav.creditScore',
  'profile-wizard': 'nav.profile',
  'identity-kyc': 'gate.kycCheck',
  'loan-apply': 'nav.applyLoan',
  'borrower-applications': 'nav.myApplications',
  'ai-risk': 'nav.aiInsights',
  'borrower-documents': 'nav.documents',
  'borrower-signature': 'nav.signature',
  'borrower-biometrics': 'nav.biometrics',
  repay: 'nav.repay',
  'borrower-payment-history': 'nav.paymentHistory',
  'borrower-receipts': 'nav.receipts',
  'borrower-notifications': 'nav.notifications',
  blockchain: 'nav.blockchain',
  profile: 'nav.profile',
};

export function BorrowerLayout({ children }: { children: React.ReactNode }) {
  const { user, activeRoute, navigate, logout, apiFetch, t } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [unreadAdvisoriesCount, setUnreadAdvisoriesCount] = useState(0);

  useEffect(() => {
    if (!user || user.role !== 'borrower') return;
    let active = true;
    apiFetch<{ unreadCount: number }>('/api/risk-advisories')
      .then((res) => {
        if (active) setUnreadAdvisoriesCount(Number(res.unreadCount || 0));
      })
      .catch(() => {
        // ignore advisory count failure
      });
    return () => {
      active = false;
    };
  }, [user, activeRoute, apiFetch]);

  if (!user) return <>{children}</>;

  const titleKey = BORROWER_ROUTE_KEYS[activeRoute] || 'nav.overview';

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      <aside className="hidden lg:flex lg:w-64 lg:flex-col shrink-0 border-r border-slate-800">
        <BorrowerSidebar
          user={user}
          activeRoute={activeRoute}
          unreadAdvisoriesCount={unreadAdvisoriesCount}
          onNavigate={(route) => navigate(route)}
          onSignOut={() => void logout()}
          onBrandClick={() => navigate('borrower-dashboard')}
        />
      </aside>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/60" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-72 max-w-[85vw] flex flex-col z-10">
            <div className="absolute right-2 top-3 z-20">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="p-2 text-slate-300 hover:text-white rounded-md"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <BorrowerSidebar
              user={user}
              activeRoute={activeRoute}
              unreadAdvisoriesCount={unreadAdvisoriesCount}
              onNavigate={(route) => navigate(route)}
              onSignOut={() => void logout()}
              onBrandClick={() => {
                navigate('borrower-dashboard');
                setMobileMenuOpen(false);
              }}
              onCloseMobile={() => setMobileMenuOpen(false)}
            />
          </aside>
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm text-slate-500 min-w-0">
              <span className="hidden sm:inline whitespace-nowrap">{t('landing.borrowerPortal')}</span>
              <span className="hidden sm:inline" aria-hidden="true">/</span>
              <h1 className="font-display font-semibold text-slate-900 truncate">
                {t(titleKey)}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {unreadAdvisoriesCount > 0 && activeRoute !== 'ai-risk' && (
              <button
                type="button"
                onClick={() => navigate('ai-risk')}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-xs font-semibold hover:bg-amber-100 transition-colors whitespace-nowrap"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                <span>{t('ai.unreadAdvisories')}: {unreadAdvisoriesCount}</span>
              </button>
            )}
            <LanguageSelector />
            <span className="hidden xl:inline text-xs font-mono text-slate-500 truncate max-w-[180px]">
              {user.did}
            </span>
            {user.profileStatus !== 'COMPLETED' && activeRoute !== 'profile-wizard' && (
              <button
                type="button"
                onClick={() => navigate('profile-wizard')}
                className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                {t('gate.completeAction')}
              </button>
            )}
            {user.profileStatus === 'COMPLETED' && activeRoute !== 'loan-apply' && (
              <button
                type="button"
                onClick={() => navigate('loan-apply')}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                {t('nav.applyLoan')}
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1360px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
