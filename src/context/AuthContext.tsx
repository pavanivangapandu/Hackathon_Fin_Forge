import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  firebaseAuth,
  firebaseSignOut,
  googleProvider,
  onAuthStateChanged,
  signInWithPopup,
  syncUserAccountToFirestore,
} from '../lib/firebase';
import {
  parsePathname,
  portalForRole,
  routeToUrlPath,
} from '../lib/routes';
import {
  translateKey,
  translateLoanStatus,
  translateRiskCategory,
  TranslationKey,
} from '../i18n/translations';
import { AuditorSection, LanguageCode, LenderAdminSection, PageRoute, UserProfile, UserRole } from '../types';

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  text: string;
}

interface AuthContextValue {
  user: UserProfile | null;
  token: string | null;
  authReady: boolean;
  activeRoute: PageRoute;
  lenderSection: LenderAdminSection;
  auditorSection: AuditorSection;
  selectedLoanId: string | null;
  toasts: ToastMessage[];
  navigate: (route: PageRoute, loanId?: string | null) => void;
  setLenderSection: (section: LenderAdminSection) => void;
  setAuditorSection: (section: AuditorSection) => void;
  setSession: (token: string, user: UserProfile, explicitRoute?: PageRoute) => void;
  updateUser: (updatedUser: UserProfile) => void;
  refreshUser: () => Promise<UserProfile | null>;
  loginWithGoogle: (role?: UserRole) => Promise<void>;
  logout: () => Promise<void>;
  notify: (type: ToastMessage['type'], text: string) => void;
  dismissToast: (id: string) => void;
  apiFetch: <T = any>(url: string, options?: RequestInit) => Promise<T>;
  language: LanguageCode;
  setLanguage: (lang: LanguageCode) => Promise<void>;
  t: (key: TranslationKey) => string;
  tStatus: (status: string) => string;
  tRisk: (risk: string) => string;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const BORROWER_ALLOWED_ROUTES: PageRoute[] = [
  'landing',
  'welcome-onboarding',
  'profile-wizard',
  'identity-kyc',
  'borrower-dashboard',
  'loan-apply',
  'borrower-applications',
  'borrower-credit-score',
  'ai-risk',
  'borrower-documents',
  'borrower-signature',
  'borrower-biometrics',
  'repay',
  'borrower-payment-history',
  'borrower-receipts',
  'borrower-notifications',
  'blockchain',
  'profile',
];

const LENDER_ADMIN_ALLOWED_ROUTES: PageRoute[] = ['landing', 'lender-dashboard', 'lender-review'];
const AUDITOR_ALLOWED_ROUTES: PageRoute[] = ['landing', 'auditor-dashboard'];

export function defaultRouteForRole(role: UserRole, profileStatus?: string): PageRoute {
  if (role === 'auditor') return 'auditor-dashboard';
  if (role === 'lender' || role === 'admin') return 'lender-dashboard';
  if (profileStatus === 'INCOMPLETE') return 'welcome-onboarding';
  return 'borrower-dashboard';
}

function isRouteAllowedForRole(route: PageRoute, role: UserRole): boolean {
  if (role === 'auditor') return AUDITOR_ALLOWED_ROUTES.includes(route);
  if (role === 'lender' || role === 'admin') return LENDER_ADMIN_ALLOWED_ROUTES.includes(route);
  return BORROWER_ALLOWED_ROUTES.includes(route);
}

function syncBrowserUrl(
  route: PageRoute,
  lenderSec: LenderAdminSection,
  auditorSec: AuditorSection,
  replace = false
) {
  const targetPath = routeToUrlPath(route, lenderSec, auditorSec);
  if (window.location.pathname !== targetPath) {
    if (replace) {
      window.history.replaceState(null, '', targetPath);
    } else {
      window.history.pushState(null, '', targetPath);
    }
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  // Store JWT exclusively in React memory (never localStorage/sessionStorage);
  // HTTP-only cookie restores the session across page refreshes via /api/auth/me.
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [activeRoute, setActiveRoute] = useState<PageRoute>(() => {
    const parsed = parsePathname(window.location.pathname);
    return parsed.requiredPortal === 'public' ? parsed.route : 'login';
  });
  const [lenderSection, setLenderSectionState] = useState<LenderAdminSection>(() => {
    const parsed = parsePathname(window.location.pathname);
    return parsed.lenderSection || 'overview';
  });
  const [auditorSection, setAuditorSectionState] = useState<AuditorSection>(() => {
    const parsed = parsePathname(window.location.pathname);
    return parsed.auditorSection || 'overview';
  });
  const [selectedLoanId, setSelectedLoanId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [language, setLanguageState] = useState<LanguageCode>(() => {
    try {
      const saved = window.localStorage.getItem('fintrust_lang');
      if (saved === 'te' || saved === 'hi' || saved === 'en') return saved;
    } catch {
      // ignore storage failure
    }
    return 'en';
  });

  useEffect(() => {
    document.documentElement.lang = language;
    try {
      window.localStorage.setItem('fintrust_lang', language);
    } catch {
      // ignore
    }
  }, [language]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback((type: ToastMessage['type'], text: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  const applyUrlForUser = useCallback(
    (currentUser: UserProfile | null, pathname: string, warnOnDeny: boolean) => {
      const parsed = parsePathname(pathname);
      if (!currentUser) {
        if (parsed.requiredPortal !== 'public') {
          setActiveRoute('login');
          syncBrowserUrl('login', 'overview', 'overview', true);
          if (warnOnDeny) notify('info', 'Please sign in to access your FinTrust dashboard.');
        } else {
          setActiveRoute(parsed.route);
        }
        return;
      }

      const rolePortal = portalForRole(currentUser.role);
      if (parsed.requiredPortal === rolePortal) {
        if (parsed.lenderSection) setLenderSectionState(parsed.lenderSection);
        if (parsed.auditorSection) setAuditorSectionState(parsed.auditorSection);
        setActiveRoute(parsed.route);
        return;
      }

      if (parsed.requiredPortal === 'public' && parsed.route === 'landing') {
        // On login restore from root '/', go straight to the user's dashboard;
        // on explicit Back to '/', stay on landing only if user explicitly navigated back.
        const fallbackRoute = defaultRouteForRole(currentUser.role, currentUser.profileStatus);
        setActiveRoute(fallbackRoute);
        syncBrowserUrl(fallbackRoute, 'overview', 'overview', true);
        return;
      }

      // Cross-role URL attempt -> force user back to their own portal
      const fallbackRoute = defaultRouteForRole(currentUser.role, currentUser.profileStatus);
      setActiveRoute(fallbackRoute);
      if (rolePortal === 'lender') setLenderSectionState('overview');
      if (rolePortal === 'auditor') setAuditorSectionState('overview');
      syncBrowserUrl(fallbackRoute, 'overview', 'overview', true);
      if (warnOnDeny && parsed.requiredPortal !== 'public') {
        notify('error', `Access restricted for ${currentUser.role} role. Redirected to your portal.`);
      }
    },
    [notify]
  );

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(firebaseAuth, () => {
      // Listener kept for Google Auth SDK lifecycle
    });

    (async () => {
      try {
        const res = await fetch('/api/auth/me', {
          method: 'GET',
          credentials: 'include',
        });
        if (!active) return;
        if (res.ok) {
          const data = (await res.json()) as { user: UserProfile; token?: string };
          if (data?.user) {
            setUser(data.user);
            if (data.token) setToken(data.token);
            if (data.user.preferredLanguage && ['en', 'te', 'hi'].includes(data.user.preferredLanguage)) {
              setLanguageState(data.user.preferredLanguage);
            }
            applyUrlForUser(data.user, window.location.pathname, true);
          } else {
            applyUrlForUser(null, window.location.pathname, false);
          }
        } else {
          applyUrlForUser(null, window.location.pathname, false);
        }
      } catch {
        applyUrlForUser(null, window.location.pathname, false);
      } finally {
        if (active) setAuthReady(true);
      }
    })();

    return () => {
      active = false;
      unsubscribe();
    };
  }, [applyUrlForUser]);

  useEffect(() => {
    if (!authReady) return;
    const onPopState = () => {
      const parsed = parsePathname(window.location.pathname);
      if (!user) {
        if (parsed.requiredPortal !== 'public') {
          setActiveRoute('login');
          syncBrowserUrl('login', 'overview', 'overview', true);
        } else {
          setActiveRoute(parsed.route);
        }
        return;
      }
      if (parsed.route === 'landing') {
        setActiveRoute('landing');
        return;
      }
      const rolePortal = portalForRole(user.role);
      if (parsed.requiredPortal === rolePortal) {
        if (parsed.lenderSection) setLenderSectionState(parsed.lenderSection);
        if (parsed.auditorSection) setAuditorSectionState(parsed.auditorSection);
        setActiveRoute(parsed.route);
      } else {
        const fallback = defaultRouteForRole(user.role, user.profileStatus);
        setActiveRoute(fallback);
        syncBrowserUrl(fallback, lenderSection, auditorSection, true);
        notify('error', `Access restricted for ${user.role} role. Redirected to your portal.`);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [authReady, user, lenderSection, auditorSection, notify]);

  const navigate = useCallback(
    (route: PageRoute, loanId?: string | null) => {
      if (loanId !== undefined) {
        setSelectedLoanId(loanId);
      }
      if (!user && !['landing', 'login', 'register'].includes(route)) {
        setActiveRoute('login');
        syncBrowserUrl('login', 'overview', 'overview', false);
        notify('info', 'Please sign in first.');
        return;
      }
      if (user && !['landing', 'login', 'register'].includes(route)) {
        if (!isRouteAllowedForRole(route, user.role)) {
          const fallback = defaultRouteForRole(user.role, user.profileStatus);
          setActiveRoute(fallback);
          syncBrowserUrl(fallback, lenderSection, auditorSection, true);
          notify('error', `Access denied for ${user.role} role.`);
          return;
        }
      }
      setActiveRoute(route);
      syncBrowserUrl(route, lenderSection, auditorSection, false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [user, lenderSection, auditorSection, notify]
  );

  const setLenderSection = useCallback(
    (section: LenderAdminSection) => {
      if (!user || (user.role !== 'lender' && user.role !== 'admin')) {
        if (user) {
          const fallback = defaultRouteForRole(user.role, user.profileStatus);
          setActiveRoute(fallback);
          syncBrowserUrl(fallback, 'overview', 'overview', true);
        }
        return;
      }
      setLenderSectionState(section);
      setActiveRoute('lender-dashboard');
      syncBrowserUrl('lender-dashboard', section, auditorSection, false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [user, auditorSection]
  );

  const setAuditorSection = useCallback(
    (section: AuditorSection) => {
      if (!user || user.role !== 'auditor') {
        if (user) {
          const fallback = defaultRouteForRole(user.role, user.profileStatus);
          setActiveRoute(fallback);
          syncBrowserUrl(fallback, 'overview', 'overview', true);
        }
        return;
      }
      setAuditorSectionState(section);
      setActiveRoute('auditor-dashboard');
      syncBrowserUrl('auditor-dashboard', lenderSection, section, false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [user, lenderSection]
  );

  const setSession = useCallback(
    (newToken: string, newUser: UserProfile, explicitRoute?: PageRoute) => {
      setToken(newToken);
      setUser(newUser);
      setLenderSectionState('overview');
      setAuditorSectionState('overview');
      const targetRoute =
        explicitRoute && isRouteAllowedForRole(explicitRoute, newUser.role)
          ? explicitRoute
          : defaultRouteForRole(newUser.role, newUser.profileStatus);
      setActiveRoute(targetRoute);
      syncBrowserUrl(targetRoute, 'overview', 'overview', false);
      void syncUserAccountToFirestore({
        uid: newUser.id,
        fullName: newUser.fullName,
        email: newUser.email,
        role: newUser.role,
        did: newUser.did,
        walletAddress: newUser.walletAddress,
        profileStatus: newUser.profileStatus,
        identityStatus: newUser.identityStatus,
        documentStatus: newUser.documentStatus,
        biometricStatus: newUser.biometricStatus,
        signatureStatus: newUser.signatureStatus,
        avatarUrl: newUser.avatarUrl,
        createdAt: newUser.createdAt,
      });
    },
    []
  );

  const updateUser = useCallback((updatedUser: UserProfile) => {
    setUser(updatedUser);
    void syncUserAccountToFirestore({
      uid: updatedUser.id,
      fullName: updatedUser.fullName,
      email: updatedUser.email,
      role: updatedUser.role,
      did: updatedUser.did,
      walletAddress: updatedUser.walletAddress,
      profileStatus: updatedUser.profileStatus,
      identityStatus: updatedUser.identityStatus,
      documentStatus: updatedUser.documentStatus,
      biometricStatus: updatedUser.biometricStatus,
      signatureStatus: updatedUser.signatureStatus,
      avatarUrl: updatedUser.avatarUrl,
      createdAt: updatedUser.createdAt,
    });
  }, []);

  const apiFetch = useCallback(
    async <T = any>(url: string, options: RequestInit = {}): Promise<T> => {
      const headers = new Headers(options.headers || {});
      if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
        headers.set('Content-Type', 'application/json');
      }
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }

      const res = await fetch(url, { ...options, headers, credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Request failed with status ${res.status}`);
      }
      return data as T;
    },
    [token]
  );

  const refreshUser = useCallback(async (): Promise<UserProfile | null> => {
    try {
      const data = await apiFetch<{ user: UserProfile; token?: string }>('/api/auth/me');
      setUser(data.user);
      if (data.token) setToken(data.token);
      if (data.user.preferredLanguage && ['en', 'te', 'hi'].includes(data.user.preferredLanguage)) {
        setLanguageState(data.user.preferredLanguage);
      }
      return data.user;
    } catch {
      return null;
    }
  }, [apiFetch]);

  const setLanguage = useCallback(
    async (lang: LanguageCode) => {
      setLanguageState(lang);
      try {
        window.localStorage.setItem('fintrust_lang', lang);
      } catch {
        // ignore
      }
      if (user) {
        try {
          await apiFetch('/api/preferences/language', {
            method: 'PUT',
            body: JSON.stringify({ language: lang }),
          });
          setUser((prev) => (prev ? { ...prev, preferredLanguage: lang } : prev));
        } catch {
          // keep local state even if offline
        }
      }
    },
    [user, apiFetch]
  );

  const t = useCallback((key: TranslationKey) => translateKey(language, key), [language]);
  const tStatus = useCallback((status: string) => translateLoanStatus(language, status), [language]);
  const tRisk = useCallback((risk: string) => translateRiskCategory(language, risk), [language]);

  const loginWithGoogle = useCallback(
    async (role: UserRole = 'borrower') => {
      const result = await signInWithPopup(firebaseAuth, googleProvider);
      const idToken = await result.user.getIdToken();
      const res = await fetch('/api/auth/firebase-exchange', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken, role }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Google authentication failed.');
      }
      setSession(data.token, data.user);
      notify(
        'success',
        data.user.role === 'borrower' && data.user.profileStatus === 'INCOMPLETE'
          ? `Signed in as ${data.user.fullName}. Please complete your profile to unlock lending.`
          : `Welcome back, ${data.user.fullName}.`
      );
    },
    [notify, setSession]
  );

  const logout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // Ignore network logout cleanup failures
    }
    setToken(null);
    setUser(null);
    setSelectedLoanId(null);
    setLenderSectionState('overview');
    setAuditorSectionState('overview');
    setActiveRoute('landing');
    window.history.pushState(null, '', '/');
    try {
      if (firebaseAuth.currentUser) {
        await firebaseSignOut(firebaseAuth);
      }
    } catch {
      // Ignore Firebase signout cleanup errors
    }
    notify('info', 'Signed out of FinTrust session.');
  }, [notify]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        authReady,
        activeRoute,
        lenderSection,
        auditorSection,
        selectedLoanId,
        toasts,
        navigate,
        setLenderSection,
        setAuditorSection,
        setSession,
        updateUser,
        refreshUser,
        loginWithGoogle,
        logout,
        notify,
        dismissToast,
        apiFetch,
        language,
        setLanguage,
        t,
        tStatus,
        tRisk,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
