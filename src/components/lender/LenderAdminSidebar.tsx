import React from 'react';
import {
  Activity,
  BadgeCheck,
  BarChart3,
  Bell,
  Blocks,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileCode2,
  FileScan,
  FileSignature,
  LayoutDashboard,
  LogOut,
  PenTool,
  Receipt,
  Scale,
  Send,
  Settings,
  Users,
  XCircle,
} from 'lucide-react';
import { LenderAdminSection, UserProfile } from '../../types';

export interface LenderNavItem {
  id: LenderAdminSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeKey?: 'pending';
}

export const LENDER_NAV_ITEMS: LenderNavItem[] = [
  { id: 'overview', label: 'Lender/Admin Overview', icon: LayoutDashboard },
  { id: 'all-loans', label: 'All Loan Applications', icon: ClipboardList },
  { id: 'pending-loans', label: 'Pending Applications', icon: Clock, badgeKey: 'pending' },
  { id: 'approved-loans', label: 'Approved Loans', icon: CheckCircle2 },
  { id: 'rejected-loans', label: 'Rejected Loans', icon: XCircle },
  { id: 'borrowers', label: 'Borrower Management', icon: Users },
  { id: 'ai-risk', label: 'AI Risk Assessment', icon: Activity },
  { id: 'documents', label: 'Document Verification', icon: FileScan },
  { id: 'signatures', label: 'Digital Signature Verification', icon: PenTool },
  { id: 'identity', label: 'Identity Verification', icon: BadgeCheck },
  { id: 'agreements', label: 'Loan Agreement Management', icon: FileSignature },
  { id: 'disbursements', label: 'Loan Disbursement', icon: Send },
  { id: 'repayments', label: 'Repayment Management', icon: CalendarClock },
  { id: 'transactions', label: 'Payment Transactions', icon: Receipt },
  { id: 'notifications', label: 'Notification Management', icon: Bell },
  { id: 'blockchain', label: 'Blockchain Explorer', icon: Blocks },
  { id: 'smart-contract', label: 'Smart Contract Activity', icon: FileCode2 },
  { id: 'reports', label: 'Reports & Analytics', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

interface LenderAdminSidebarProps {
  user: UserProfile;
  activeSection: LenderAdminSection;
  pendingCount: number;
  onSelectSection: (section: LenderAdminSection) => void;
  onSignOut: () => void;
  onCloseMobile?: () => void;
}

export function LenderAdminSidebar({
  user,
  activeSection,
  pendingCount,
  onSelectSection,
  onSignOut,
  onCloseMobile,
}: LenderAdminSidebarProps) {
  return (
    <div className="flex flex-col h-full bg-[#07111F] text-slate-200 border-r border-slate-800">
      <div className="h-16 px-5 flex items-center gap-3 border-b border-slate-800/90 shrink-0">
        <div className="w-9 h-9 rounded-lg bg-blue-600/20 border border-blue-500/40 flex items-center justify-center shrink-0">
          <Scale className="w-5 h-5 text-blue-400" />
        </div>
        <div className="min-w-0">
          <p className="font-display font-bold text-white tracking-tight leading-none truncate">FinTrust</p>
          <p className="text-[11px] font-medium text-blue-300 mt-1 truncate">Lender &amp; Admin Desk</p>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {LENDER_NAV_ITEMS.map((item) => {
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
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800/75 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </span>
              {item.badgeKey === 'pending' && pendingCount > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold tabular-nums shrink-0 ${
                    active ? 'bg-white/20 text-white' : 'bg-amber-500/20 text-amber-300'
                  }`}
                >
                  {pendingCount}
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

      <div className="p-3.5 border-t border-slate-800 bg-[#050D19] shrink-0">
        <div className="flex items-center gap-2.5">
          {user.avatarUrl ? (
            <img
              src={user.avatarUrl}
              alt={user.fullName}
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-full object-cover border border-slate-700 shrink-0"
            />
          ) : (
            <div className="w-9 h-9 rounded-full bg-blue-600 text-white flex items-center justify-center font-display text-sm font-bold shrink-0">
              {user.fullName.charAt(0).toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-white truncate">{user.fullName}</p>
            <p className="text-[11px] text-slate-400 truncate uppercase">{user.role} Authority</p>
          </div>
        </div>
      </div>
    </div>
  );
}
