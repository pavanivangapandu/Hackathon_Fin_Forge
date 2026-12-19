import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Fingerprint,
  Info,
  KeyRound,
  Mail,
  RefreshCw,
  Scale,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { LanguageSelector } from '../components/LanguageSelector';
import {
  createUserWithEmailAndPassword,
  firebaseAuth,
  updateProfile,
} from '../lib/firebase';
import {
  checkWebAuthnSupport,
  mapWebAuthnError,
  prepareAuthenticationRequestOptions,
  serializeAuthenticationCredential,
} from '../lib/webauthn';
import { UserProfile, UserRole } from '../types';

interface CaptchaChallengeResponse {
  mode: 'recaptcha' | 'hmac_challenge';
  siteKey: string;
  challengeId: string;
  prompt: string;
  svgDataUri: string;
  challengeToken: string;
  expiresAt: string;
}

interface ProviderStatusResponse {
  emailConfigured: boolean;
  emailProvider: string;
  emailStatusMessage: string;
  smsConfigured?: boolean;
  smsProvider?: string;
  smsStatusMessage?: string;
}

interface OtpDeliveryMeta {
  deliveryMode: string;
  provider: string;
  statusMessage: string;
  expiryMinutes: number;
  resendCooldownSeconds: number;
}

interface LoginOtpChallengeState {
  loginChallengeToken: string;
  maskedEmail: string;
  emailRequired: boolean;
  expiryMinutes: number;
  emailDelivery: OtpDeliveryMeta;
}

declare global {
  interface Window {
    grecaptcha?: {
      render: (
        container: HTMLElement,
        params: { sitekey: string; callback: (token: string) => void; 'expired-callback': () => void }
      ) => number;
      reset: (widgetId?: number) => void;
    };
  }
}

export function LoginPage() {
  const { navigate, setSession, notify, apiFetch, loginWithGoogle, t } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [providerStatus, setProviderStatus] = useState<ProviderStatusResponse | null>(null);

  // CAPTCHA state
  const [captcha, setCaptcha] = useState<CaptchaChallengeResponse | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(true);
  const captchaAnswerRef = useRef<HTMLInputElement | null>(null);
  const recaptchaContainerRef = useRef<HTMLDivElement | null>(null);
  const recaptchaWidgetIdRef = useRef<number | null>(null);

  // Step 2: Login Email OTP Verification state
  const [otpChallenge, setOtpChallenge] = useState<LoginOtpChallengeState | null>(null);
  const [loginEmailOtp, setLoginEmailOtp] = useState('');
  const [otpVerifying, setOtpVerifying] = useState(false);
  const [resendEmailCooldown, setResendEmailCooldown] = useState(0);
  const [resendBusy, setResendBusy] = useState<boolean>(false);

  const loadCaptcha = useCallback(async () => {
    setCaptchaLoading(true);
    setCaptchaAnswer('');
    setCaptchaToken('');
    try {
      const res = await fetch('/api/auth/captcha');
      const data = (await res.json()) as CaptchaChallengeResponse;
      setCaptcha(data);
      if (data.mode === 'recaptcha' && window.grecaptcha && recaptchaWidgetIdRef.current !== null) {
        window.grecaptcha.reset(recaptchaWidgetIdRef.current);
      }
    } catch {
      setError('Unable to load security CAPTCHA check.');
    } finally {
      setCaptchaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCaptcha();
    fetch('/api/auth/provider-status')
      .then((r) => r.json())
      .then((d) => setProviderStatus(d))
      .catch(() => undefined);
  }, [loadCaptcha]);

  useEffect(() => {
    if (resendEmailCooldown <= 0) return;
    const id = window.setTimeout(() => setResendEmailCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [resendEmailCooldown]);

  useEffect(() => {
    if (captcha?.mode !== 'recaptcha' || !captcha.siteKey) return;
    let active = true;

    const mountWidget = () => {
      if (!active || !window.grecaptcha || !recaptchaContainerRef.current) return;
      if (recaptchaWidgetIdRef.current !== null) return;
      recaptchaWidgetIdRef.current = window.grecaptcha.render(recaptchaContainerRef.current, {
        sitekey: captcha.siteKey,
        callback: (token: string) => setCaptchaToken(token),
        'expired-callback': () => setCaptchaToken(''),
      });
    };

    if (window.grecaptcha) {
      mountWidget();
      return () => {
        active = false;
      };
    }

    const script = document.createElement('script');
    script.src = 'https://www.google.com/recaptcha/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = () => mountWidget();
    document.head.appendChild(script);

    return () => {
      active = false;
    };
  }, [captcha?.mode, captcha?.siteKey]);

  async function handleSubmitCredentials(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (captcha?.mode === 'recaptcha' && !captchaToken) {
      setError('Please complete the Google reCAPTCHA verification check.');
      return;
    }
    if (captcha?.mode === 'hmac_challenge' && !captchaAnswer.trim()) {
      setError('Please enter the security CAPTCHA answer.');
      return;
    }

    setLoading(true);
    try {
      const data = await apiFetch<
        | { token: string; user: UserProfile; otpRequired?: false }
        | ({ otpRequired: true } & LoginOtpChallengeState)
      >('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          captchaToken: captcha?.mode === 'recaptcha' ? captchaToken : undefined,
          captchaAnswer: captcha?.mode === 'hmac_challenge' ? captchaAnswer.trim() : undefined,
          captchaChallengeToken: captcha?.mode === 'hmac_challenge' ? captcha.challengeToken : undefined,
        }),
      });

      if (data.otpRequired) {
        setOtpChallenge({
          loginChallengeToken: data.loginChallengeToken,
          maskedEmail: data.maskedEmail,
          emailRequired: data.emailRequired,
          expiryMinutes: data.expiryMinutes,
          emailDelivery: data.emailDelivery,
        });
        setLoginEmailOtp('');
        setResendEmailCooldown(data.emailDelivery.resendCooldownSeconds || 30);
        notify('info', `Verification OTP sent to ${data.maskedEmail}.`);
        return;
      }

      setSession(data.token, data.user);
      notify(
        'success',
        data.user.profileStatus === 'INCOMPLETE'
          ? `Welcome back, ${data.user.fullName}. Complete your profile to unlock lending.`
          : `Welcome back, ${data.user.fullName}.`
      );
    } catch (err: any) {
      setError(err.message || 'Sign in failed.');
      void loadCaptcha();
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyLoginOtps(e: React.FormEvent) {
    e.preventDefault();
    if (!otpChallenge) return;
    setError(null);
    setOtpVerifying(true);
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/login/verify-otp', {
        method: 'POST',
        body: JSON.stringify({
          loginChallengeToken: otpChallenge.loginChallengeToken,
          emailOtp: loginEmailOtp.trim(),
        }),
      });
      setSession(res.token, res.user);
      notify(
        'success',
        res.user.profileStatus === 'INCOMPLETE'
          ? `Login verified! Welcome back, ${res.user.fullName}. Complete your profile to unlock lending.`
          : `Login OTP verified. Welcome back, ${res.user.fullName}.`
      );
    } catch (err: any) {
      setError(err.message || 'Login OTP verification failed.');
    } finally {
      setOtpVerifying(false);
    }
  }

  async function handleResendLoginOtp() {
    if (!otpChallenge) return;
    setError(null);
    setResendBusy(true);
    try {
      const res = await apiFetch<{ channel: 'email'; delivery: OtpDeliveryMeta }>(
        '/api/auth/login/resend-otp',
        {
          method: 'POST',
          body: JSON.stringify({
            loginChallengeToken: otpChallenge.loginChallengeToken,
            channel: 'email',
          }),
        }
      );
      setOtpChallenge((prev) =>
        prev
          ? {
              ...prev,
              emailDelivery: res.delivery,
            }
          : prev
      );
      setResendEmailCooldown(res.delivery.resendCooldownSeconds || 30);
      notify('info', res.delivery.statusMessage);
    } catch (err: any) {
      setError(err.message || 'Failed to resend email OTP.');
    } finally {
      setResendBusy(false);
    }
  }

  async function handleGoogleLogin() {
    setError(null);
    setGoogleBusy(true);
    try {
      await loginWithGoogle('borrower');
    } catch (err: any) {
      setError(err?.message || 'Google Sign-In was cancelled or failed.');
    } finally {
      setGoogleBusy(false);
    }
  }

  async function handlePasskeyLogin() {
    setError(null);
    const support = await checkWebAuthnSupport();
    if (!support.supported) {
      setError(support.reason);
      return;
    }
    setPasskeyBusy(true);
    try {
      const optRes = await apiFetch<{ options: any; challengeId: string }>('/api/webauthn/login/options', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim() || undefined }),
      });
      const reqOptions = prepareAuthenticationRequestOptions(optRes.options);
      const assertion = (await navigator.credentials.get({
        publicKey: reqOptions,
      })) as PublicKeyCredential | null;

      if (!assertion) {
        throw new Error('Biometric passkey prompt was cancelled.');
      }

      const verifyRes = await apiFetch<{ verified: boolean; token: string; user: UserProfile }>(
        '/api/webauthn/login/verify',
        {
          method: 'POST',
          body: JSON.stringify({
            challengeId: optRes.challengeId,
            response: serializeAuthenticationCredential(assertion),
          }),
        }
      );

      setSession(verifyRes.token, verifyRes.user);
      notify('success', `Biometric passkey verified. Welcome back, ${verifyRes.user.fullName}!`);
    } catch (err: any) {
      const mapped = mapWebAuthnError(err);
      setError(mapped.message);
    } finally {
      setPasskeyBusy(false);
    }
  }

  function fillDemoAccount(demoEmail: string, demoPass: string) {
    setOtpChallenge(null);
    setEmail(demoEmail);
    setPassword(demoPass);
    setError(null);
    window.setTimeout(() => {
      captchaAnswerRef.current?.focus();
    }, 50);
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl w-full mx-auto mb-3 flex items-center justify-end">
        <LanguageSelector />
      </div>

      <div className="max-w-4xl w-full mx-auto grid md:grid-cols-12 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="md:col-span-5 bg-[#0A1628] text-white p-8 flex flex-col justify-between">
          <div>
            <button
              type="button"
              onClick={() => navigate('landing')}
              className="inline-flex items-center gap-2 text-xs text-slate-300 hover:text-white mb-8"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{t('common.backToHome')}</span>
            </button>
            <div className="flex items-center gap-2.5">
              <Scale className="w-5 h-5 text-blue-400" />
              <span className="font-display text-xl font-bold">FinTrust</span>
            </div>
            <h1 className="font-display text-2xl font-bold mt-6 leading-snug">
              Role-Verified Access Portal
            </h1>
            <p className="mt-2 text-sm text-slate-300 leading-relaxed">
              Every password sign-in verifies your security CAPTCHA and dispatches a 6-digit OTP verification code to
              your registered email address.
            </p>
          </div>

          <div className="mt-8 pt-6 border-t border-slate-800 space-y-2.5">
            <p className="text-xs font-medium text-blue-300">Quick-Fill Demo Accounts</p>
            <button
              type="button"
              onClick={() => fillDemoAccount('priya.demo@fintrust.demo', 'Borrower@2026')}
              className="w-full text-left px-3 py-2 rounded-lg bg-blue-600/20 border border-blue-500/30 hover:bg-blue-600/30 transition-colors"
            >
              <div className="text-xs font-semibold text-white">Priya · Borrower (Demo Account)</div>
              <div className="text-[11px] font-mono text-blue-200">priya.demo@fintrust.demo</div>
            </button>
            <button
              type="button"
              onClick={() => fillDemoAccount('arjun.lender@fintrust.demo', 'Lender@2026')}
              className="w-full text-left px-3 py-2 rounded-lg bg-slate-800/80 hover:bg-slate-800 transition-colors"
            >
              <div className="text-xs font-semibold text-white">Arjun · Lender / Admin</div>
              <div className="text-[11px] font-mono text-slate-400">arjun.lender@fintrust.demo</div>
            </button>
            <button
              type="button"
              onClick={() => fillDemoAccount('arvind.auditor@fintrust.demo', 'Auditor@2026')}
              className="w-full text-left px-3 py-2 rounded-lg bg-slate-800/80 hover:bg-slate-800 transition-colors"
            >
              <div className="text-xs font-semibold text-white">Auditor (Arvind) · Read-Only Auditor</div>
              <div className="text-[11px] font-mono text-slate-400">arvind.auditor@fintrust.demo</div>
            </button>
            <button
              type="button"
              onClick={() => fillDemoAccount('ananya.demo@fintrust.demo', 'Borrower@2026')}
              className="w-full text-left px-3 py-2 rounded-lg bg-slate-800/80 hover:bg-slate-800 transition-colors"
            >
              <div className="text-xs font-semibold text-white">Ananya Verma · Sample Borrower</div>
              <div className="text-[11px] font-mono text-slate-400">ananya.demo@fintrust.demo</div>
            </button>
          </div>
        </div>

        <div className="md:col-span-7 p-8 sm:p-10 flex flex-col justify-center">
          {otpChallenge ? (
            <div className="space-y-5">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-2xl font-bold text-slate-900">{t('auth.loginOtpTitle')}</h2>
                  <button
                    type="button"
                    onClick={() => {
                      setOtpChallenge(null);
                      setError(null);
                      void loadCaptcha();
                    }}
                    className="text-xs font-semibold text-blue-600 hover:underline"
                  >
                    {t('auth.backToCredentials')}
                  </button>
                </div>
                <p className="text-sm text-slate-500 mt-1">{t('auth.loginOtpSubtitle')}</p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>
              )}

              <form onSubmit={handleVerifyLoginOtps} className="space-y-4">
                {/* Registered Email OTP */}
                <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="login-email-otp" className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                      <Mail className="w-3.5 h-3.5 text-blue-600" />
                      <span>{t('auth.emailOtpLabel')}</span>
                    </label>
                    <span className="font-mono text-xs text-slate-600">{otpChallenge.maskedEmail}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      id="login-email-otp"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={loginEmailOtp}
                      onChange={(e) => setLoginEmailOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder={t('auth.enterEmailOtp')}
                      className="flex-1 px-3.5 py-2 rounded-lg border border-slate-300 bg-white font-mono text-sm tracking-widest focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <button
                      type="button"
                      disabled={resendBusy || resendEmailCooldown > 0}
                      onClick={() => void handleResendLoginOtp()}
                      className="px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-semibold text-slate-700 whitespace-nowrap"
                    >
                      {resendEmailCooldown > 0 ? `${t('auth.resendOtp')} (${resendEmailCooldown}s)` : t('auth.resendOtp')}
                    </button>
                  </div>
                  <p className="text-[11px] text-emerald-700 font-medium">{otpChallenge.emailDelivery.statusMessage}</p>
                </div>

                <div className="text-[11px] text-slate-500">{t('auth.otpExpiresNote')}</div>

                <button
                  type="submit"
                  disabled={otpVerifying || loginEmailOtp.length !== 6}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold transition-colors"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>{otpVerifying ? t('common.loading') : t('auth.verifyAndSignIn')}</span>
                </button>
              </form>
            </div>
          ) : (
            <>
              <h2 className="font-display text-2xl font-bold text-slate-900">{t('auth.loginTitle')}</h2>
              <p className="text-sm text-slate-500 mt-1">{t('auth.loginSubtitle')}</p>

              {providerStatus && !providerStatus.emailConfigured && (
                <div className="mt-3 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <span>
                    Email OTP configuration incomplete: {providerStatus.emailStatusMessage}
                  </span>
                </div>
              )}

              {error && (
                <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
                  {error}
                </div>
              )}

              <form onSubmit={handleSubmitCredentials} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-sm font-medium text-slate-700 mb-1">
                    {t('auth.email')}
                  </label>
                  <input
                    id="login-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-sm font-medium text-slate-700 mb-1">
                    {t('auth.password')}
                  </label>
                  <input
                    id="login-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                {/* Security CAPTCHA Box */}
                <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />
                      <span>{t('auth.captchaTitle')}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void loadCaptcha()}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700"
                    >
                      <RefreshCw className={`w-3 h-3 ${captchaLoading ? 'animate-spin' : ''}`} />
                      <span>{t('auth.captchaRefresh')}</span>
                    </button>
                  </div>

                  {captcha?.mode === 'recaptcha' ? (
                    <div ref={recaptchaContainerRef} className="min-h-[78px]" />
                  ) : (
                    <div className="flex flex-wrap items-center gap-3">
                      {captcha?.svgDataUri ? (
                        <img
                          src={captcha.svgDataUri}
                          alt="Security CAPTCHA challenge"
                          className="h-11 rounded-md border border-slate-300 bg-[#0f172a]"
                        />
                      ) : (
                        <div className="h-11 w-44 rounded-md bg-slate-200 animate-pulse" />
                      )}
                      <input
                        ref={captchaAnswerRef}
                        id="login-captcha"
                        type="text"
                        inputMode="numeric"
                        required
                        value={captchaAnswer}
                        onChange={(e) => setCaptchaAnswer(e.target.value)}
                        placeholder={t('auth.captchaAnswerLabel')}
                        className="flex-1 min-w-[140px] px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                  )}
                  <p className="text-[11px] text-slate-500">
                    Next step: A 6-digit OTP will be sent to your registered email ID via Gmail SMTP.
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={loading || googleBusy || passkeyBusy}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>{loading ? t('common.loading') : t('auth.signInBtn')}</span>
                </button>
              </form>

              <div className="mt-4 grid sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={loading || googleBusy || passkeyBusy}
                  onClick={handlePasskeyLogin}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#0A1628] hover:bg-slate-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                >
                  <Fingerprint className="w-4 h-4 text-blue-300" />
                  <span>{passkeyBusy ? 'Verifying Biometric...' : 'Biometric Passkey'}</span>
                </button>
                <button
                  type="button"
                  disabled={loading || googleBusy || passkeyBusy}
                  onClick={handleGoogleLogin}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold transition-colors"
                >
                  <span>{googleBusy ? 'Connecting Google...' : 'Sign in with Google'}</span>
                </button>
              </div>

              <div className="mt-6 pt-5 border-t border-slate-200 flex items-center justify-between text-sm">
                <span className="text-slate-600">New borrower or lender?</span>
                <button
                  type="button"
                  onClick={() => navigate('register')}
                  className="font-semibold text-blue-600 hover:text-blue-700"
                >
                  {t('common.register')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function RegisterPage() {
  const { navigate, setSession, notify, apiFetch, loginWithGoogle, t, language } = useAuth();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [role, setRole] = useState<UserRole>('borrower');
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [firebaseEmailHint, setFirebaseEmailHint] = useState(false);
  const [providerStatus, setProviderStatus] = useState<ProviderStatusResponse | null>(null);

  // Email OTP state
  const [emailOtp, setEmailOtp] = useState('');
  const [emailVerificationToken, setEmailVerificationToken] = useState('');
  const [emailOtpInfo, setEmailOtpInfo] = useState<OtpDeliveryMeta | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailCooldown, setEmailCooldown] = useState(0);
  const [emailOtpBusy, setEmailOtpBusy] = useState(false);

  useEffect(() => {
    fetch('/api/auth/provider-status')
      .then((r) => r.json())
      .then((d) => setProviderStatus(d))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (emailCooldown <= 0) return;
    const id = window.setTimeout(() => setEmailCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [emailCooldown]);

  async function handleSendEmailOtp() {
    setError(null);
    setEmailError(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      const msg = 'Please enter a valid email address before clicking Verify Email.';
      setEmailError(msg);
      return;
    }
    setEmailOtpBusy(true);
    try {
      const res = await apiFetch<OtpDeliveryMeta>('/api/auth/send-email-otp', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), purpose: 'REGISTER', language }),
      });
      setEmailOtpInfo(res);
      setEmailCooldown(res.resendCooldownSeconds || 30);
      notify('info', res.statusMessage || t('auth.emailOtpSent'));
    } catch (err: any) {
      const msg = err.message || 'Failed to send email verification OTP.';
      setEmailOtpInfo(null);
      setEmailError(msg);
      notify('error', msg);
    } finally {
      setEmailOtpBusy(false);
    }
  }

  async function handleVerifyEmailOtp() {
    setError(null);
    setEmailError(null);
    setEmailOtpBusy(true);
    try {
      const res = await apiFetch<{ verified: boolean; verificationProofToken: string }>(
        '/api/auth/verify-email-otp',
        {
          method: 'POST',
          body: JSON.stringify({ email: email.trim(), otp: emailOtp.trim(), purpose: 'REGISTER' }),
        }
      );
      setEmailVerificationToken(res.verificationProofToken);
      setEmailOtp('');
      setEmailOtpInfo(null);
      notify('success', `${t('auth.emailStatus')}: ${t('common.verified')}`);
    } catch (err: any) {
      const msg = err.message || 'Email OTP verification failed.';
      setEmailError(msg);
    } finally {
      setEmailOtpBusy(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (fullName.trim().length < 2) {
      setError('Full name must be at least 2 characters.');
      return;
    }
    if (!emailVerificationToken) {
      setError('Email verification is required before completing registration.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Password and Confirm Password do not match.');
      return;
    }

    setLoading(true);
    let firebaseUid = '';

    try {
      try {
        const cred = await createUserWithEmailAndPassword(firebaseAuth, email.trim(), password);
        await updateProfile(cred.user, { displayName: fullName.trim() });
        firebaseUid = cred.user.uid;
      } catch (fbErr: any) {
        if (fbErr?.code === 'auth/operation-not-allowed') {
          setFirebaseEmailHint(true);
        }
        // Do not block backend registration on Firebase-only errors (e.g. auth/email-already-in-use
        // from an earlier Google Sign-In or separate session); POST /api/auth/register enforces
        // verified email OTP proof and checks the FinTrust database for duplicate accounts.
      }

      const data = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullName.trim(),
          email: email.trim(),
          emailVerificationToken,
          preferredLanguage: language,
          password,
          confirmPassword,
          role,
          firebaseUid,
        }),
      });

      setSession(data.token, data.user);
      notify(
        'success',
        data.user.role === 'borrower'
          ? 'Email verified. Complete your 4-step profile to unlock loan applications.'
          : `${data.user.role === 'auditor' ? 'Auditor' : 'Lender/Admin'} account created and anchored on the ledger.`
      );
    } catch (err: any) {
      setError(err.message || 'Registration failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleSignup() {
    setError(null);
    setGoogleBusy(true);
    try {
      await loginWithGoogle(role);
    } catch (err: any) {
      setError(err?.message || 'Google sign-up failed.');
    } finally {
      setGoogleBusy(false);
    }
  }

  const emailVerifiedDone = Boolean(emailVerificationToken);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl w-full mx-auto mb-3 flex items-center justify-end">
        <LanguageSelector />
      </div>

      <div className="max-w-4xl w-full mx-auto grid md:grid-cols-12 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="md:col-span-5 bg-[#0A1628] text-white p-8 flex flex-col justify-between">
          <div>
            <button
              type="button"
              onClick={() => navigate('landing')}
              className="inline-flex items-center gap-2 text-xs text-slate-300 hover:text-white mb-8"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{t('common.backToHome')}</span>
            </button>
            <div className="flex items-center gap-2.5">
              <Scale className="w-5 h-5 text-blue-400" />
              <span className="font-display text-xl font-bold">FinTrust</span>
            </div>
            <h1 className="font-display text-2xl font-bold mt-6 leading-snug">
              {t('auth.registerTitle')}
            </h1>
            <p className="mt-2 text-sm text-slate-300 leading-relaxed">
              {t('auth.registerSubtitle')}
            </p>
          </div>

          <div className="mt-8 p-4 rounded-lg bg-slate-900 border border-slate-800 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-blue-300">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Strict Verification &amp; Onboarding</span>
            </div>
            <div className="space-y-1.5 text-xs text-slate-300">
              <div className="flex items-center justify-between">
                <span>{t('auth.emailStatus')}</span>
                <span className={emailVerifiedDone ? 'text-emerald-400 font-semibold' : 'text-amber-300'}>
                  {emailVerifiedDone ? t('common.verified') : t('common.notVerified')}
                </span>
              </div>
            </div>
            <ol className="text-xs text-slate-400 space-y-1 list-decimal list-inside pt-2 border-t border-slate-800">
              <li>Verify email address via OTP</li>
              <li>Complete 4-step user profile</li>
              <li>Complete Digital Identity &amp; KYC</li>
              <li>Verify email login OTP on every sign-in</li>
            </ol>
          </div>
        </div>

        <div className="md:col-span-7 p-8 sm:p-10">
          <h2 className="font-display text-2xl font-bold text-slate-900">{t('common.register')}</h2>
          <p className="text-sm text-slate-500 mt-1">{t('auth.verifyEmailRequired')}</p>

          {providerStatus && !providerStatus.emailConfigured && (
            <div className="mt-3 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">OTP Delivery Configuration Notice</div>
                <div className="mt-0.5 space-y-1">
                  <p>OTPs are delivered only through real email providers and are never shown in the browser.</p>
                  <p>
                    <span className="font-semibold">Email (Gmail SMTP):</span> {providerStatus.emailStatusMessage}
                  </p>
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}

          {firebaseEmailHint && (
            <div className="mt-4 p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-start gap-2">
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-blue-600" />
              <span>
                Note: Native Firebase Email/Password sign-in is disabled in this project console; account was securely
                registered via FinTrust backend scrypt auth.
              </span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <span className="block text-sm font-medium text-slate-700 mb-1.5">{t('auth.role')}</span>
              <div className="grid grid-cols-3 gap-2 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setRole('borrower')}
                  className={`py-2 px-3 rounded-md text-xs sm:text-sm font-medium transition-colors ${
                    role === 'borrower' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Borrower
                </button>
                <button
                  type="button"
                  onClick={() => setRole('lender')}
                  className={`py-2 px-3 rounded-md text-xs sm:text-sm font-medium transition-colors ${
                    role === 'lender' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Lender / Admin
                </button>
                <button
                  type="button"
                  onClick={() => setRole('auditor')}
                  className={`py-2 px-3 rounded-md text-xs sm:text-sm font-medium transition-colors ${
                    role === 'auditor' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Auditor
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="reg-name" className="block text-sm font-medium text-slate-700 mb-1">
                {t('auth.fullName')}
              </label>
              <input
                id="reg-name"
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Enter your full name"
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {/* Email + OTP Verification */}
            <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="reg-email" className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-blue-600" />
                  <span>{t('auth.email')}</span>
                </label>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                    emailVerifiedDone
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-amber-50 border-amber-200 text-amber-800'
                  }`}
                >
                  {emailVerifiedDone && <CheckCircle2 className="w-3 h-3" />}
                  <span>
                    {t('auth.emailStatus')}: {emailVerifiedDone ? t('common.verified') : t('common.notVerified')}
                  </span>
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  id="reg-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setEmailVerificationToken('');
                    setEmailOtpInfo(null);
                    setEmailOtp('');
                    setEmailCooldown(0);
                    setEmailError(null);
                  }}
                  placeholder="you@example.com"
                  className="flex-1 min-w-[180px] px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  type="button"
                  disabled={emailOtpBusy || emailCooldown > 0 || emailVerifiedDone}
                  onClick={() => void handleSendEmailOtp()}
                  className="px-3.5 py-2 rounded-lg bg-[#0A1628] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                >
                  {emailOtpBusy
                    ? 'Sending...'
                    : emailVerifiedDone
                      ? t('common.verified')
                      : emailCooldown > 0
                        ? `${t('auth.resendOtp')} (${emailCooldown}s)`
                        : emailOtpInfo
                          ? t('auth.resendOtp')
                          : t('auth.verifyEmailBtn')}
                </button>
              </div>
              {emailError && (
                <div className="p-2.5 rounded-md border border-red-200 bg-red-50 text-xs text-red-700 flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{emailError}</span>
                </div>
              )}
              {emailOtpInfo && !emailVerifiedDone && (
                <div className="space-y-2">
                  <div className="p-2.5 rounded border border-emerald-200 bg-emerald-50 text-xs text-emerald-900">
                    {t('auth.emailOtpSent')} Check your inbox ({t('auth.otpExpiresNote')}).
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={emailOtp}
                      onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder={t('auth.enterEmailOtp')}
                      className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-mono text-xs tracking-widest"
                    />
                    <button
                      type="button"
                      disabled={emailOtpBusy || emailOtp.length !== 6}
                      onClick={() => void handleVerifyEmailOtp()}
                      className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                    >
                      {t('auth.verifyOtp')}
                    </button>
                  </div>
                </div>
              )}
              {emailVerifiedDone && (
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs text-emerald-700 font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      {t('auth.emailStatus')}: {t('common.verified')}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    Now set your password below and click <strong>{t('auth.completeRegistration')}</strong> to create your account before signing in.
                  </p>
                </div>
              )}
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="reg-password" className="block text-sm font-medium text-slate-700 mb-1">
                  {t('auth.password')}
                </label>
                <input
                  id="reg-password"
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 6 characters"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label htmlFor="reg-confirm-password" className="block text-sm font-medium text-slate-700 mb-1">
                  {t('auth.confirmPassword')}
                </label>
                <input
                  id="reg-confirm-password"
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || googleBusy || !emailVerifiedDone}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold transition-colors"
            >
              <UserPlus className="w-4 h-4" />
              <span>{loading ? t('common.loading') : t('auth.completeRegistration')}</span>
            </button>
          </form>

          <div className="mt-3">
            <button
              type="button"
              disabled={loading || googleBusy}
              onClick={handleGoogleSignup}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold transition-colors"
            >
              <span>
                {googleBusy
                  ? 'Connecting Google...'
                  : `Continue with Google as ${role === 'lender' ? 'Lender / Admin' : role === 'auditor' ? 'Auditor' : 'Borrower'}`}
              </span>
            </button>
          </div>

          <div className="mt-6 pt-5 border-t border-slate-200 flex items-center justify-between text-sm">
            <span className="text-slate-600">Already registered?</span>
            <button
              type="button"
              onClick={() => navigate('login')}
              className="font-semibold text-blue-600 hover:text-blue-700"
            >
              {t('common.signIn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
