import { AuditorSection, LenderAdminSection, PageRoute, UserRole } from '../types';

export interface ParsedAppLocation {
  route: PageRoute;
  lenderSection?: LenderAdminSection;
  auditorSection?: AuditorSection;
  requiredPortal: 'public' | 'borrower' | 'lender' | 'auditor';
}

export const BORROWER_ROUTE_PATHS: Partial<Record<PageRoute, string>> = {
  'welcome-onboarding': '/borrower/onboarding',
  'borrower-dashboard': '/borrower/overview',
  'profile-wizard': '/borrower/profile',
  'identity-kyc': '/borrower/kyc',
  'loan-apply': '/borrower/apply',
  'borrower-applications': '/borrower/applications',
  'borrower-credit-score': '/borrower/credit-score',
  'ai-risk': '/borrower/ai-risk',
  'borrower-documents': '/borrower/documents',
  'borrower-signature': '/borrower/signature',
  'borrower-biometrics': '/borrower/biometrics',
  repay: '/borrower/repay',
  'borrower-payment-history': '/borrower/payment-history',
  'borrower-receipts': '/borrower/receipts',
  'borrower-notifications': '/borrower/notifications',
  blockchain: '/borrower/blockchain',
  profile: '/borrower/settings',
};

export const LENDER_SECTION_PATHS: Record<LenderAdminSection, string> = {
  overview: '/lender/overview',
  'all-loans': '/lender/applications',
  'pending-loans': '/lender/pending',
  'approved-loans': '/lender/approved',
  'rejected-loans': '/lender/rejected',
  borrowers: '/lender/borrowers',
  'ai-risk': '/lender/ai-risk',
  documents: '/lender/documents',
  signatures: '/lender/signatures',
  identity: '/lender/identity',
  agreements: '/lender/agreements',
  disbursements: '/lender/disbursement',
  repayments: '/lender/repayments',
  transactions: '/lender/transactions',
  notifications: '/lender/notifications',
  blockchain: '/lender/blockchain',
  'smart-contract': '/lender/smart-contracts',
  reports: '/lender/reports',
  settings: '/lender/settings',
};

export const AUDITOR_SECTION_PATHS: Record<AuditorSection, string> = {
  overview: '/auditor/overview',
  'blockchain-explorer': '/auditor/blockchain',
  'loan-transactions': '/auditor/transactions',
  'loan-timeline': '/auditor/timeline',
  'transaction-verification': '/auditor/verify-transactions',
  'hash-verification': '/auditor/hash-verification',
  'tamper-detection': '/auditor/tamper-detection',
  'smart-contract-logs': '/auditor/smart-contracts',
  'disbursement-audit': '/auditor/disbursement-audit',
  'repayment-audit': '/auditor/repayment-audit',
  'identity-audit': '/auditor/identity-audit',
  'document-integrity': '/auditor/document-integrity',
  'notification-logs': '/auditor/notifications',
  'audit-reports': '/auditor/reports',
  'system-logs': '/auditor/system-logs',
};

export function routeToUrlPath(
  route: PageRoute,
  lenderSection: LenderAdminSection = 'overview',
  auditorSection: AuditorSection = 'overview'
): string {
  if (route === 'landing') return '/';
  if (route === 'login') return '/login';
  if (route === 'register') return '/register';
  if (route === 'lender-dashboard' || route === 'lender-review') {
    return LENDER_SECTION_PATHS[lenderSection] || '/lender/overview';
  }
  if (route === 'auditor-dashboard' || route === 'admin-dashboard') {
    return AUDITOR_SECTION_PATHS[auditorSection] || '/auditor/overview';
  }
  return BORROWER_ROUTE_PATHS[route] || '/borrower/overview';
}

export function parsePathname(rawPathname: string): ParsedAppLocation {
  const clean = rawPathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return { route: 'landing', requiredPortal: 'public' };
  if (clean === '/login') return { route: 'login', requiredPortal: 'public' };
  if (clean === '/register') return { route: 'register', requiredPortal: 'public' };

  for (const [routeKey, routePath] of Object.entries(BORROWER_ROUTE_PATHS)) {
    if (clean === routePath) {
      return { route: routeKey as PageRoute, requiredPortal: 'borrower' };
    }
  }
  if (clean.startsWith('/borrower')) {
    return { route: 'borrower-dashboard', requiredPortal: 'borrower' };
  }

  for (const [secKey, secPath] of Object.entries(LENDER_SECTION_PATHS)) {
    if (clean === secPath) {
      return {
        route: 'lender-dashboard',
        lenderSection: secKey as LenderAdminSection,
        requiredPortal: 'lender',
      };
    }
  }
  if (clean.startsWith('/lender') || clean.startsWith('/admin')) {
    return {
      route: 'lender-dashboard',
      lenderSection: 'overview',
      requiredPortal: 'lender',
    };
  }

  for (const [secKey, secPath] of Object.entries(AUDITOR_SECTION_PATHS)) {
    if (clean === secPath) {
      return {
        route: 'auditor-dashboard',
        auditorSection: secKey as AuditorSection,
        requiredPortal: 'auditor',
      };
    }
  }
  if (clean.startsWith('/auditor')) {
    return {
      route: 'auditor-dashboard',
      auditorSection: 'overview',
      requiredPortal: 'auditor',
    };
  }

  return { route: 'landing', requiredPortal: 'public' };
}

export function portalForRole(role: UserRole): 'borrower' | 'lender' | 'auditor' {
  if (role === 'auditor') return 'auditor';
  if (role === 'lender' || role === 'admin') return 'lender';
  return 'borrower';
}
