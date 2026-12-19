import React, { useState } from 'react';
import { Lock, Menu, RefreshCw, Search, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { AuditorSection } from '../../types';
import { LanguageSelector } from '../LanguageSelector';
import { AUDITOR_NAV_ITEMS, AuditorSidebar } from './AuditorSidebar';

interface AuditorLayoutProps {
  activeSection: AuditorSection;
  onSelectSection: (section: AuditorSection) => void;
  tamperedCount: number;
  chainValid: boolean;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onRefresh: () => void;
  refreshing?: boolean;
  children: React.ReactNode;
}

export function AuditorLayout({
  activeSection,
  onSelectSection,
  tamperedCount,
  chainValid,
  searchQuery,
  onSearchChange,
  onRefresh,
  refreshing = false,
  children,
}: AuditorLayoutProps) {
  const { user, logout, t } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  if (!user) return null;

  const activeItem = AUDITOR_NAV_ITEMS.find((i) => i.id === activeSection);

  return (
    <div className="min-h-screen flex bg-[#F2F6FA] text-slate-900">
      <aside className="hidden lg:flex lg:w-72 lg:flex-col shrink-0">
        <AuditorSidebar
          user={user}
          activeSection={activeSection}
          tamperedCount={tamperedCount}
          onSelectSection={onSelectSection}
          onSignOut={() => void logout()}
        />
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/60" onClick={() => setMobileOpen(false)} />
          <aside className="relative w-72 max-w-[85vw] flex flex-col z-10">
            <div className="absolute right-2 top-3 z-20">
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation"
                className="p-2 text-slate-300 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <AuditorSidebar
              user={user}
              activeSection={activeSection}
              tamperedCount={tamperedCount}
              onSelectSection={onSelectSection}
              onSignOut={() => void logout()}
              onCloseMobile={() => setMobileOpen(false)}
            />
          </aside>
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-7 flex items-center justify-between gap-4 shrink-0 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-cyan-700">
                Cryptographic Verification &amp; Audit Console
              </p>
              <h1 className="font-display text-base sm:text-lg font-bold text-slate-900 truncate">
                {activeItem?.label || 'Auditor Overview'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="relative hidden md:block w-60">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search Loan ID, Tx, Hash, CID..."
                className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs focus:outline-none focus:ring-2 focus:ring-cyan-600"
              />
            </div>

            <span className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
              <Lock className="w-3.5 h-3.5 text-slate-500" />
              <span>Read-Only</span>
            </span>

            <span
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border whitespace-nowrap ${
                chainValid
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-rose-50 text-rose-700 border-rose-200'
              }`}
            >
              {chainValid ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldAlert className="w-3.5 h-3.5" />}
              <span>{chainValid ? 'Chain Verified' : `${tamperedCount} Mismatch`}</span>
            </span>

            <LanguageSelector />

            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{t('common.refresh')}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-7 max-w-[1440px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
