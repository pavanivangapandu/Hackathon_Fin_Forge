import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  BadgeCheck,
  Bell,
  Blocks,
  CalendarClock,
  ClipboardList,
  Eye,
  FileCheck2,
  FileCode2,
  FileText,
  GitBranch,
  Hash,
  LayoutDashboard,
  LogOut,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { AuditorSection, UserProfile } from '../../types';

export interface AuditorNavItem {
  id: AuditorSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeKey?: 'tamper' | 'pending';
}

export const AUDITOR_NAV_ITEMS: AuditorNavItem[] = [
  { id: 'overview', label: 'Auditor Overview', icon: LayoutDashboard },
  { id: 'blockchain-explorer', label: 'Blockchain Explorer', icon: Blocks },
  { id: 'loan-transactions', label: 'All Loan Transactions', icon: ArrowLeftRight },
  { id: 'loan-timeline', label: 'Loan Timeline', icon: GitBranch },
  { id: 'transaction-verification', label: 'Transaction Verification', icon: ShieldCheck },
  { id: 'hash-verification', label: 'Hash Verification', icon: Hash },
  { id: 'tamper-detection', label: 'Tamper Detection', icon: AlertTriangle, badgeKey: 'tamper' },
  { id: 'smart-contract-logs', label: 'Smart Contract Logs', icon: FileCode2 },
  { id: 'disbursement-audit', label: 'Disbursement Audit', icon: Send },
  { id: 'repayment-audit', label: 'Repayment Audit', icon: CalendarClock },
  { id: 'identity-audit', label: 'Digital Identity Audit', icon: BadgeCheck },
  { id: 'document-integrity', label: 'Document Integrity Verification', icon: FileCheck2 },
  { id: 'notification-logs', label: 'Notification Logs', icon: Bell },
  { id: 'audit-reports', label: 'Audit Reports', icon: FileText },
  { id: 'system-logs', label: 'System Activity Logs', icon: Activity },
];

interface AuditorSidebarProps {
  user: UserProfile;
  activeSection: AuditorSection;
  tamperedCount: number;
  onSelectSection: (section: AuditorSection) => void;
  onSignOut: () => void;
  onCloseMobile?: () => void;
}

export function AuditorSidebar({
  user,
  activeSection,
  tamperedCount,
  onSelectSection,
  onSignOut,
  onCloseMobile,
}: AuditorSidebarProps) {
  return (
    <div className="flex flex-col h-full bg-[#06101E] text-slate-200 border-r border-slate-800">
      <div className="h-16 px-5 flex items-center gap-3 border-b border-slate-800/90 shrink-0">
        <div className="w-9 h-9 rounded-lg bg-cyan-500/15 border border-cyan-500/35 flex items-center justify-center shrink-0">
          <Eye className="w-5 h-5 text-cyan-400" />
        </div>
        <div className="min-w-0">
          <p className="font-display font-bold text-white tracking-tight leading-none truncate">FinTrust</p>
          <p className="text-[11px] font-medium text-cyan-300 mt-1 truncate">Compliance Audit Desk</p>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {AUDITOR_NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile?.();
              }}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800/75 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </span>
              {item.badgeKey === 'tamper' && tamperedCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px] font-bold tabular-nums shrink-0">
                  {tamperedCount}
                </span>
              )}
            </button>
          );
        })}

        <div className="pt-2 mt-2 border-t border-slate-800">
          <button
            type="button"
            onClick={() => {
              onCloseMobile?.();
              onSignOut();
            }}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-rose-300 hover:bg-rose-950/50 hover:text-rose-200 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>Sign Out</span>
          </button>
        </div>
      </nav>

      <div className="p-3.5 border-t border-slate-800 bg-[#040B15] shrink-0 space-y-2">
        <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-cyan-950/60 border border-cyan-800/50 text-[11px] font-medium text-cyan-200">
          <ClipboardList className="w-3.5 h-3.5 shrink-0 text-cyan-400" />
          <span className="truncate">Read-Only Auditor Mode</span>
        </div>
        <div className="flex items-center gap-2.5 px-1">
          {user.avatarUrl ? (
            <img
              src={user.avatarUrl}
              alt={user.fullName}
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-full object-cover border border-slate-700 shrink-0"
            />
          ) : (
            <div className="w-9 h-9 rounded-full bg-cyan-600 text-white flex items-center justify-center font-display text-sm font-bold shrink-0">
              {user.fullName.charAt(0).toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-white truncate">{user.fullName}</p>
            <p className="text-[11px] text-slate-400 truncate uppercase">Independent Auditor</p>
          </div>
        </div>
      </div>
    </div>
  );
}
