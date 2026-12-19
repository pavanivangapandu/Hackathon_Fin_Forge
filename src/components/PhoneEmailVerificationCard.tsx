import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Mail, Phone, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface PhoneEmailVerificationCardProps {
  mode?: 'both' | 'missingOnly' | 'emailOnly' | 'phoneOnly';
  onVerified?: () => void;
  compact?: boolean;
}

export function PhoneEmailVerificationCard({
  mode = 'both',
  onVerified,
  compact = false,
}: PhoneEmailVerificationCardProps) {
  const { user, apiFetch, refreshUser, notify, t, language } = useAuth();

  const [emailOtp, setEmailOtp] = useState('');
  const [emailSentInfo, setEmailSentInfo] = useState<{
    statusMessage: string;
    expiryMinutes: number;
  } | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailCooldown, setEmailCooldown] = useState(0);
  const [emailBusy, setEmailBusy] = useState(false);

  const [phoneInput, setPhoneInput] = useState(user?.phoneNumber || '');
  const [phoneOtp, setPhoneOtp] = useState('');
  const [phoneSentInfo, setPhoneSentInfo] = useState<{
    statusMessage: string;
    expiryMinutes: number;
  } | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [phoneCooldown, setPhoneCooldown] = useState(0);
  const [phoneBusy, setPhoneBusy] = useState(false);

  useEffect(() => {
    if (user?.phoneNumber && !phoneInput) {
      setPhoneInput(user.phoneNumber);
    }
  }, [user?.phoneNumber, phoneInput]);

  useEffect(() => {
    if (emailCooldown <= 0) return;
    const id = window.setTimeout(() => setEmailCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [emailCooldown]);

  useEffect(() => {
    if (phoneCooldown <= 0) return;
    const id = window.setTimeout(() => setPhoneCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [phoneCooldown]);

  if (!user) return null;

  const showEmail = mode === 'both' || mode === 'emailOnly' || (mode === 'missingOnly' && !user.emailVerified);
  const showPhone = mode === 'both' || mode === 'phoneOnly' || (mode === 'missingOnly' && !user.phoneVerified);
  if (!showEmail && !showPhone) return null;

  function normalizeClientPhone(input: string): string {
    const trimmed = input.trim();
    const hasPlus = trimmed.startsWith('+');
    const digits = trimmed.replace(/\D/g, '');
    if (!digits) return '';
    return hasPlus ? `+${digits}` : digits.length === 10 ? `+91${digits}` : `+${digits}`;
  }

  async function handleSendEmailOtp() {
    if (!user) return;
    setEmailBusy(true);
    setEmailError(null);
    try {
      const res = await apiFetch<{
        expiryMinutes: number;
        resendCooldownSeconds: number;
        statusMessage: string;
      }>('/api/auth/send-email-otp', {
        method: 'POST',
        body: JSON.stringify({
          email: user.email,
          purpose: 'PROFILE_VERIFY',
          language,
        }),
      });
      setEmailSentInfo({
        statusMessage: res.statusMessage || t('auth.emailOtpSent'),
        expiryMinutes: res.expiryMinutes,
      });
      setEmailCooldown(res.resendCooldownSeconds || 30);
      notify('info', res.statusMessage || t('auth.emailOtpSent'));
    } catch (err: any) {
      const msg = err.message || 'Failed to send email verification OTP.';
      setEmailSentInfo(null);
      setEmailError(msg);
      notify('error', msg);
    } finally {
      setEmailBusy(false);
    }
  }

  async function handleVerifyEmailOtp() {
    if (!user) return;
    setEmailBusy(true);
    setEmailError(null);
    try {
      await apiFetch('/api/auth/verify-email-otp', {
        method: 'POST',
        body: JSON.stringify({
          email: user.email,
          otp: emailOtp.trim(),
          purpose: 'PROFILE_VERIFY',
        }),
      });
      setEmailOtp('');
      setEmailSentInfo(null);
      await refreshUser();
      onVerified?.();
      notify('success', `${t('auth.emailStatus')}: ${t('common.verified')}`);
    } catch (err: any) {
      const msg = err.message || 'Email OTP verification failed.';
      setEmailError(msg);
      notify('error', msg);
    } finally {
      setEmailBusy(false);
    }
  }

  async function handleSendPhoneOtp() {
    if (!user) return;
    const normalized = normalizeClientPhone(phoneInput);
    if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
      setPhoneError('Enter a valid mobile number with country code (e.g. +919876543210).');
      return;
    }
    setPhoneBusy(true);
    setPhoneError(null);
    try {
      const res = await apiFetch<{
        expiryMinutes: number;
        resendCooldownSeconds: number;
        statusMessage: string;
      }>('/api/auth/send-phone-otp', {
        method: 'POST',
        body: JSON.stringify({
          phoneNumber: normalized,
          purpose: 'PROFILE_VERIFY',
          language,
        }),
      });
      setPhoneSentInfo({
        statusMessage: res.statusMessage || 'An OTP has been sent to your registered mobile number.',
        expiryMinutes: res.expiryMinutes,
      });
      setPhoneCooldown(res.resendCooldownSeconds || 30);
      notify('info', res.statusMessage || 'An OTP has been sent to your registered mobile number.');
    } catch (err: any) {
      const msg = err.message || 'Failed to send mobile verification OTP.';
      setPhoneSentInfo(null);
      setPhoneError(msg);
      notify('error', msg);
    } finally {
      setPhoneBusy(false);
    }
  }

  async function handleVerifyPhoneOtp() {
    if (!user) return;
    const normalized = normalizeClientPhone(phoneInput);
    setPhoneBusy(true);
    setPhoneError(null);
    try {
      await apiFetch('/api/auth/verify-phone-otp', {
        method: 'POST',
        body: JSON.stringify({
          phoneNumber: normalized,
          otp: phoneOtp.trim(),
          purpose: 'PROFILE_VERIFY',
        }),
      });
      setPhoneOtp('');
      setPhoneSentInfo(null);
      await refreshUser();
      onVerified?.();
      notify('success', `Mobile Number: ${t('common.verified')}`);
    } catch (err: any) {
      const msg = err.message || 'Mobile OTP verification failed.';
      setPhoneError(msg);
      notify('error', msg);
    } finally {
      setPhoneBusy(false);
    }
  }

  return (
    <div className={`bg-white border border-slate-200 rounded-xl ${compact ? 'p-4' : 'p-6'} space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-blue-600" />
          <h3 className="font-display text-sm font-bold text-slate-900">
            Email, Mobile &amp; Account Security Verification
          </h3>
        </div>
        <span className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 font-mono text-[11px] font-semibold text-slate-700">
          Account: {user.accountStatus || 'ACTIVE'}
        </span>
      </div>

      {showEmail && (
        <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/70 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
              <Mail className="w-4 h-4 text-blue-600" />
              <span>{t('auth.emailStatus')}</span>
            </div>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                user.emailVerified
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              {user.emailVerified && <CheckCircle2 className="w-3 h-3" />}
              <span>
                {t('auth.emailStatus')}: {user.emailVerified ? t('common.verified') : t('common.notVerified')}
              </span>
            </span>
          </div>

          <div className="font-mono text-xs text-slate-700 break-all">{user.email}</div>

          {emailError && (
            <div className="p-2.5 rounded-md border border-red-200 bg-red-50 text-xs text-red-700 flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{emailError}</span>
            </div>
          )}

          {!user.emailVerified ? (
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={emailBusy || emailCooldown > 0}
                onClick={() => void handleSendEmailOtp()}
                className="px-3 py-1.5 rounded-lg bg-[#0A1628] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
              >
                {emailBusy
                  ? 'Sending...'
                  : emailCooldown > 0
                    ? `${t('auth.resendOtp')} (${emailCooldown}s)`
                    : emailSentInfo
                      ? t('auth.resendOtp')
                      : t('auth.verifyEmailBtn')}
              </button>

              {emailSentInfo && (
                <div className="space-y-2">
                  <div className="p-2.5 rounded border border-emerald-200 bg-emerald-50 text-[11px] text-emerald-900">
                    {emailSentInfo.statusMessage} Check your inbox ({t('auth.otpExpiresNote')}).
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={emailOtp}
                      onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder={t('auth.enterEmailOtp')}
                      className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-mono text-xs tracking-widest"
                    />
                    <button
                      type="button"
                      disabled={emailBusy || emailOtp.length !== 6}
                      onClick={() => void handleVerifyEmailOtp()}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                    >
                      {t('auth.verifyOtp')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-xs text-emerald-700 font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  {t('auth.emailStatus')}: {t('common.verified')}
                </span>
              </div>
              {user.bankOwnershipStatus && (
                <div className="text-[11px] text-slate-500">
                  Bank/UPI Ownership Status: <span className="font-semibold">{user.bankOwnershipStatus}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showPhone && (
        <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/70 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
              <Phone className="w-4 h-4 text-blue-600" />
              <span>{t('auth.mobileNumber')}</span>
            </div>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                user.phoneVerified
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              {user.phoneVerified && <CheckCircle2 className="w-3 h-3" />}
              <span>{user.phoneVerified ? t('common.verified') : t('common.notVerified')}</span>
            </span>
          </div>

          {phoneError && (
            <div className="p-2.5 rounded-md border border-red-200 bg-red-50 text-xs text-red-700 flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{phoneError}</span>
            </div>
          )}

          {!user.phoneVerified ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => {
                    setPhoneInput(e.target.value);
                    setPhoneSentInfo(null);
                    setPhoneOtp('');
                    setPhoneError(null);
                  }}
                  placeholder="+919876543210"
                  className="flex-1 min-w-[170px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                />
                <button
                  type="button"
                  disabled={phoneBusy || phoneCooldown > 0}
                  onClick={() => void handleSendPhoneOtp()}
                  className="px-3 py-1.5 rounded-lg bg-[#0A1628] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                >
                  {phoneBusy
                    ? 'Sending...'
                    : phoneCooldown > 0
                      ? `${t('auth.resendOtp')} (${phoneCooldown}s)`
                      : phoneSentInfo
                        ? t('auth.resendOtp')
                        : 'Verify Phone'}
                </button>
              </div>

              {phoneSentInfo && (
                <div className="space-y-2">
                  <div className="p-2.5 rounded border border-emerald-200 bg-emerald-50 text-[11px] text-emerald-900">
                    {phoneSentInfo.statusMessage} Check your SMS ({t('auth.otpExpiresNote')}).
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={phoneOtp}
                      onChange={(e) => setPhoneOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Enter 6-digit SMS OTP"
                      className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-mono text-xs tracking-widest"
                    />
                    <button
                      type="button"
                      disabled={phoneBusy || phoneOtp.length !== 6}
                      onClick={() => void handleVerifyPhoneOtp()}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                    >
                      {t('auth.verifyOtp')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1">
              <div className="font-mono text-xs text-slate-700">{user.phoneNumber}</div>
              <div className="flex items-center gap-1.5 text-xs text-emerald-700 font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Mobile Number: {t('common.verified')}</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

