import crypto from 'node:crypto';
import { db, recordAuditLog } from './db.ts';
import {
  getNotificationProviderStatus,
  sendEmailViaConfiguredProvider,
  sendSmsViaConfiguredProvider,
} from './notificationService.ts';

export type SupportedLanguage = 'en' | 'te' | 'hi';

export class OtpServiceError extends Error {
  statusCode: number;
  code: string;
  smtpMeta?: {
    smtpCode?: string;
    responseCode?: number;
    command?: string;
    smtpDetail?: string;
  };

  constructor(
    message: string,
    statusCode = 400,
    code = 'OTP_ERROR',
    smtpMeta?: {
      smtpCode?: string;
      responseCode?: number;
      command?: string;
      smtpDetail?: string;
    }
  ) {
    super(message);
    this.name = 'OtpServiceError';
    this.statusCode = statusCode;
    this.code = code;
    this.smtpMeta = smtpMeta;
  }
}

const RUNTIME_HMAC_SECRET =
  process.env.OTP_HMAC_SECRET ||
  process.env.JWT_SECRET ||
  crypto.randomBytes(32).toString('hex');

const OTP_EXPIRY_MINUTES = (() => {
  const raw = Number(process.env.OTP_EXPIRY_MINUTES || 5);
  return Number.isFinite(raw) && raw >= 1 && raw <= 30 ? Math.round(raw) : 5;
})();

const RESEND_COOLDOWN_SECONDS = 30;
const MAX_OTP_RESENDS = 5;
const MAX_OTP_ATTEMPTS = 5;

const usedCaptchaNonces = new Map<string, number>();
const rateWindowStore = new Map<string, number[]>();
const loginFailureStore = new Map<string, { count: number; lockedUntil: number }>();

function cleanupRateStores() {
  const now = Date.now();
  for (const [k, exp] of usedCaptchaNonces.entries()) {
    if (exp < now) usedCaptchaNonces.delete(k);
  }
  for (const [k, v] of loginFailureStore.entries()) {
    if (v.lockedUntil > 0 && v.lockedUntil < now - 600_000) loginFailureStore.delete(k);
  }
}

export function normalizePhoneNumber(raw: string): string {
  const trimmed = String(raw || '').trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (hasPlus) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

export function isValidPhoneNumber(raw: string): boolean {
  const norm = normalizePhoneNumber(raw);
  const digits = norm.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15;
}

export function maskPhoneNumber(raw: string): string {
  const norm = normalizePhoneNumber(raw);
  if (norm.length <= 4) return norm;
  return `${norm.slice(0, 3)}****${norm.slice(-4)}`;
}

export function maskEmailAddress(raw: string): string {
  const clean = String(raw || '').trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 1) return clean;
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

export function hashOtp(target: string, purpose: string, otpCode: string): string {
  return crypto
    .createHmac('sha256', RUNTIME_HMAC_SECRET)
    .update(`${purpose.toUpperCase()}|${target.trim().toLowerCase()}|${otpCode.trim()}`)
    .digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function checkSlidingRateLimit(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const list = (rateWindowStore.get(key) || []).filter((ts) => now - ts < windowMs);
  if (list.length >= maxRequests) {
    const oldest = list[0];
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    rateWindowStore.set(key, list);
    return { allowed: false, retryAfterSec };
  }
  list.push(now);
  rateWindowStore.set(key, list);
  return { allowed: true, retryAfterSec: 0 };
}

export function checkLoginRateLimit(ip: string, email: string): { allowed: boolean; message?: string; retryAfterSec?: number } {
  cleanupRateStores();
  const ipKey = `login:ip:${ip || 'unknown'}`;
  const ipCheck = checkSlidingRateLimit(ipKey, 20, 10 * 60 * 1000);
  if (!ipCheck.allowed) {
    return {
      allowed: false,
      retryAfterSec: ipCheck.retryAfterSec,
      message: `Too many login requests from this network. Please wait ${ipCheck.retryAfterSec} seconds and try again.`,
    };
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (normalizedEmail) {
    const failInfo = loginFailureStore.get(normalizedEmail);
    if (failInfo && failInfo.lockedUntil > Date.now()) {
      const waitSec = Math.ceil((failInfo.lockedUntil - Date.now()) / 1000);
      return {
        allowed: false,
        retryAfterSec: waitSec,
        message: `Account sign-in temporarily rate-limited after repeated failed attempts. Try again in ${waitSec} seconds.`,
      };
    }
  }
  return { allowed: true };
}

export function recordLoginAttemptOutcome(email: string, success: boolean) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) return;
  if (success) {
    loginFailureStore.delete(normalizedEmail);
    return;
  }
  const prev = loginFailureStore.get(normalizedEmail) || { count: 0, lockedUntil: 0 };
  const nextCount = prev.count + 1;
  const lockedUntil = nextCount >= 5 ? Date.now() + 3 * 60 * 1000 : 0;
  loginFailureStore.set(normalizedEmail, { count: nextCount, lockedUntil });
}

export function getCaptchaConfig() {
  const siteKey = (process.env.VITE_RECAPTCHA_SITE_KEY || process.env.RECAPTCHA_SITE_KEY || '').trim();
  const secretKey = (process.env.RECAPTCHA_SECRET_KEY || '').trim();
  const modeEnv = (process.env.CAPTCHA_MODE || 'auto').trim().toLowerCase();
  const useRecaptcha = modeEnv !== 'hmac' && Boolean(siteKey && secretKey);
  return {
    mode: useRecaptcha ? ('recaptcha' as const) : ('hmac_challenge' as const),
    siteKey: useRecaptcha ? siteKey : '',
  };
}

export function createCaptchaChallenge() {
  cleanupRateStores();
  const cfg = getCaptchaConfig();
  if (cfg.mode === 'recaptcha') {
    return {
      mode: 'recaptcha' as const,
      siteKey: cfg.siteKey,
      challengeId: '',
      prompt: '',
      svgDataUri: '',
      challengeToken: '',
      expiresAt: '',
    };
  }

  const a = crypto.randomInt(2, 19);
  const b = crypto.randomInt(2, 15);
  const op = crypto.randomInt(0, 2) === 0 ? '+' : '-';
  const big = Math.max(a, b);
  const small = Math.min(a, b);
  const prompt = op === '+' ? `${a} + ${b} = ?` : `${big} - ${small} = ?`;
  const answer = op === '+' ? String(a + b) : String(big - small);
  const challengeId = crypto.randomBytes(8).toString('hex');
  const exp = Date.now() + 5 * 60 * 1000;
  const answerHash = crypto
    .createHmac('sha256', RUNTIME_HMAC_SECRET)
    .update(`${challengeId}|${answer}|${exp}`)
    .digest('hex');

  const payloadB64 = Buffer.from(JSON.stringify({ challengeId, exp, answerHash })).toString('base64url');
  const sig = crypto.createHmac('sha256', RUNTIME_HMAC_SECRET).update(payloadB64).digest('base64url');

  // Generate clean high-contrast SVG security challenge
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="176" height="44" viewBox="0 0 176 44">
    <rect width="176" height="44" rx="8" fill="#0f172a"/>
    <path d="M8 32 Q 55 10 168 28" stroke="#334155" stroke-width="1.5" fill="none"/>
    <path d="M12 14 Q 90 38 164 12" stroke="#1e293b" stroke-width="1.5" fill="none"/>
    <text x="88" y="29" text-anchor="middle" font-family="monospace" font-size="19" font-weight="700" fill="#e2e8f0" letter-spacing="2">${prompt}</text>
  </svg>`;

  return {
    mode: 'hmac_challenge' as const,
    siteKey: '',
    challengeId,
    prompt,
    svgDataUri: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`,
    challengeToken: `${payloadB64}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export async function verifyCaptchaSubmission(params: {
  captchaToken?: string;
  captchaAnswer?: string;
  captchaChallengeToken?: string;
  remoteIp?: string;
}): Promise<{ valid: boolean; reason?: string }> {
  const cfg = getCaptchaConfig();
  if (cfg.mode === 'recaptcha') {
    const token = String(params.captchaToken || '').trim();
    if (!token) {
      return { valid: false, reason: 'Please complete the Google reCAPTCHA verification check.' };
    }
    try {
      const form = new URLSearchParams({
        secret: process.env.RECAPTCHA_SECRET_KEY!.trim(),
        response: token,
      });
      if (params.remoteIp) form.set('remoteip', params.remoteIp);
      const res = await fetch('https://www.google.com/recaptcha/api/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const json = (await res.json().catch(() => ({}))) as { success?: boolean };
      if (!json.success) {
        return { valid: false, reason: 'CAPTCHA verification failed. Please retry the challenge.' };
      }
      return { valid: true };
    } catch {
      return { valid: false, reason: 'Unable to validate CAPTCHA token with Google reCAPTCHA.' };
    }
  }

  const rawChallengeToken = String(params.captchaChallengeToken || '').trim();
  const rawAnswer = String(params.captchaAnswer || '').trim();
  if (!rawChallengeToken || !rawAnswer) {
    return { valid: false, reason: 'Please complete the security CAPTCHA check before signing in.' };
  }
  const parts = rawChallengeToken.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'Invalid CAPTCHA challenge token. Please refresh CAPTCHA.' };
  }
  const [payloadB64, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', RUNTIME_HMAC_SECRET).update(payloadB64).digest('base64url');
  if (!timingSafeHexEqual(sig, expectedSig)) {
    return { valid: false, reason: 'CAPTCHA challenge signature mismatch. Please refresh CAPTCHA.' };
  }

  let parsed: { challengeId: string; exp: number; answerHash: string };
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'Malformed CAPTCHA token.' };
  }

  if (!parsed.exp || Date.now() > parsed.exp) {
    return { valid: false, reason: 'CAPTCHA challenge expired. Please click Refresh and solve the new check.' };
  }
  if (usedCaptchaNonces.has(parsed.challengeId)) {
    return { valid: false, reason: 'CAPTCHA token was already used. Please refresh the security check.' };
  }

  const candidateHash = crypto
    .createHmac('sha256', RUNTIME_HMAC_SECRET)
    .update(`${parsed.challengeId}|${rawAnswer}|${parsed.exp}`)
    .digest('hex');

  if (!timingSafeHexEqual(candidateHash, parsed.answerHash)) {
    return { valid: false, reason: 'Incorrect CAPTCHA answer. Please check the calculation and try again.' };
  }

  usedCaptchaNonces.set(parsed.challengeId, parsed.exp);
  return { valid: true };
}

export function signVerificationProof(params: {
  channel: 'email' | 'phone';
  target: string;
  purpose: string;
}): string {
  const payload = {
    channel: params.channel,
    target: params.channel === 'phone' ? normalizePhoneNumber(params.target) : params.target.trim().toLowerCase(),
    purpose: params.purpose.toUpperCase(),
    exp: Date.now() + 30 * 60 * 1000,
  };
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', RUNTIME_HMAC_SECRET).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

export function verifyVerificationProof(params: {
  token: string;
  expectedChannel: 'email' | 'phone';
  expectedTarget: string;
}): boolean {
  const raw = String(params.token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 2) return false;
  const [b64, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', RUNTIME_HMAC_SECRET).update(b64).digest('base64url');
  if (!timingSafeHexEqual(sig, expectedSig)) return false;
  try {
    const decoded = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (decoded.channel !== params.expectedChannel) return false;
    if (Date.now() > Number(decoded.exp || 0)) return false;
    const normDecoded =
      params.expectedChannel === 'phone'
        ? normalizePhoneNumber(String(decoded.target || ''))
        : String(decoded.target || '').trim().toLowerCase();
    const normExpected =
      params.expectedChannel === 'phone'
        ? normalizePhoneNumber(String(params.expectedTarget || ''))
        : String(params.expectedTarget || '').trim().toLowerCase();
    return normDecoded.length > 0 && normDecoded === normExpected;
  } catch {
    return false;
  }
}

export interface LoginChallengePayload {
  challengeId: string;
  userId: string;
  email: string;
  emailRequired: boolean;
  language: SupportedLanguage;
  exp: number;
}

export function signLoginChallengeToken(params: Omit<LoginChallengePayload, 'challengeId' | 'exp'>): string {
  const payload: LoginChallengePayload = {
    challengeId: crypto.randomBytes(10).toString('hex'),
    userId: params.userId,
    email: params.email.trim().toLowerCase(),
    emailRequired: params.emailRequired,
    language: params.language,
    exp: Date.now() + 10 * 60 * 1000,
  };
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', RUNTIME_HMAC_SECRET).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

export function verifyLoginChallengeToken(token: string): LoginChallengePayload | null {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', RUNTIME_HMAC_SECRET).update(b64).digest('base64url');
  if (!timingSafeHexEqual(sig, expectedSig)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as LoginChallengePayload;
    if (!decoded?.userId || !decoded?.email || !decoded?.exp || Date.now() > decoded.exp) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function getOtpMessageContent(params: {
  channel: 'email';
  otpCode: string;
  expiryMinutes: number;
  language: SupportedLanguage;
}) {
  if (params.language === 'te') {
    return {
      subject: `FinTrust OTP ధృవీకరణ కోడ్ (${params.expiryMinutes} నిమిషాల్లో గడువు ముగుస్తుంది)`,
      body: `మీ FinTrust ఇమెయిల్ ధృవీకరణ OTP: ${params.otpCode}. ఇది ${params.expiryMinutes} నిమిషాలు మాత్రమే చెల్లుతుంది. దీన్ని ఎవరితోనూ పంచుకోకండి.`,
    };
  }
  if (params.language === 'hi') {
    return {
      subject: `FinTrust OTP सत्यापन कोड (${params.expiryMinutes} मिनट में समाप्त)`,
      body: `आपका FinTrust ईमेल सत्यापन OTP ${params.otpCode} है। यह ${params.expiryMinutes} मिनट में समाप्त हो जाएगा। इसे किसी के साथ साझा न करें।`,
    };
  }
  return {
    subject: `FinTrust Verification Code (Expires in ${params.expiryMinutes} minutes)`,
    body: `Your FinTrust email verification OTP is ${params.otpCode}. It expires in ${params.expiryMinutes} minutes. Never share this code with anyone.`,
  };
}

export async function issueEmailOtp(params: {
  email: string;
  userId?: string | null;
  purpose?: string;
  language?: SupportedLanguage;
  ip?: string;
  skipCooldown?: boolean;
}) {
  const email = params.email.trim().toLowerCase();
  const purpose = (params.purpose || 'REGISTER').toUpperCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new OtpServiceError('Please enter a valid email address.', 400, 'INVALID_EMAIL');
  }
  if (email.endsWith('.demo')) {
    throw new OtpServiceError(
      'Synthetic .demo addresses cannot receive real SMTP emails. Please register or sign in with a real email address.',
      400,
      'DEMO_EMAIL_UNSENDABLE'
    );
  }

  const providerStatus = getNotificationProviderStatus();
  if (!providerStatus.emailConfigured) {
    throw new OtpServiceError(providerStatus.emailStatusMessage, 503, 'EMAIL_SERVICE_NOT_CONFIGURED');
  }

  const rl = checkSlidingRateLimit(`otp:email:${email}:${params.ip || 'any'}`, 8, 15 * 60 * 1000);
  if (!rl.allowed) {
    throw new OtpServiceError(
      `Too many email OTP requests. Please wait ${rl.retryAfterSec} seconds.`,
      429,
      'OTP_RATE_LIMITED'
    );
  }

  const now = Date.now();
  const latest = db
    .prepare(`SELECT * FROM email_otps WHERE email = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1`)
    .get(email, purpose) as any;

  if (latest && !params.skipCooldown) {
    const elapsedSec = (now - new Date(latest.last_sent_at).getTime()) / 1000;
    if (elapsedSec < RESEND_COOLDOWN_SECONDS) {
      const wait = Math.ceil(RESEND_COOLDOWN_SECONDS - elapsedSec);
      throw new OtpServiceError(
        `Please wait ${wait} seconds before requesting another email OTP.`,
        429,
        'OTP_COOLDOWN'
      );
    }
    const ageMin = (now - new Date(latest.created_at).getTime()) / 60000;
    if (ageMin < 15 && Number(latest.resend_count || 0) >= MAX_OTP_RESENDS) {
      throw new OtpServiceError(
        'Maximum email OTP resend limit reached for this 15-minute window.',
        429,
        'OTP_RESEND_LIMIT'
      );
    }
  }

  const otpCode = String(crypto.randomInt(100000, 1000000));
  const otpHash = hashOtp(email, purpose, otpCode);
  const nowIso = new Date(now).toISOString();
  const expiresAt = new Date(now + OTP_EXPIRY_MINUTES * 60 * 1000).toISOString();
  const id = `EOTP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const resendCount = latest && (now - new Date(latest.created_at).getTime()) / 60000 < 15
    ? Number(latest.resend_count || 0) + 1
    : 0;

  db.prepare(`UPDATE email_otps SET used_at = ? WHERE email = ? AND purpose = ? AND used_at = ''`).run(
    'SUPERSEDED',
    email,
    purpose
  );

  db.prepare(
    `INSERT INTO email_otps (id, email, user_id, otp_hash, purpose, expires_at, attempts, max_attempts, resend_count, last_sent_at, used_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, '', ?)`
  ).run(id, email, params.userId ?? null, otpHash, purpose, expiresAt, MAX_OTP_ATTEMPTS, resendCount, nowIso, nowIso);

  const msg = getOtpMessageContent({
    channel: 'email',
    otpCode,
    expiryMinutes: OTP_EXPIRY_MINUTES,
    language: params.language || 'en',
  });

  const dispatchResult = await sendEmailViaConfiguredProvider({
    to: email,
    subject: msg.subject,
    text: msg.body,
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;padding:20px;border:1px solid #e2e8f0;border-radius:12px;">
      <h2 style="color:#0a1628;margin:0 0 8px;">FinTrust Security Verification</h2>
      <p style="color:#334155;font-size:14px;line-height:1.5;">${msg.body}</p>
      <div style="margin:16px 0;padding:14px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;font-size:26px;font-weight:700;letter-spacing:6px;text-align:center;color:#0f172a;">${otpCode}</div>
      <p style="color:#64748b;font-size:12px;">FinTrust AI &amp; Blockchain Lending Platform</p>
    </div>`,
  });

  if (dispatchResult.status !== 'SENT') {
    db.prepare(`DELETE FROM email_otps WHERE id = ?`).run(id);
    recordAuditLog({
      actorId: params.userId || maskEmailAddress(email),
      actorRole: params.userId ? 'user' : 'guest',
      action: 'EMAIL_OTP_FAILED',
      entityType: 'email_otp',
      entityId: id,
      details: {
        emailMasked: maskEmailAddress(email),
        purpose,
        providerStatus: dispatchResult.status,
        provider: dispatchResult.provider,
        error: dispatchResult.errorMessage,
      },
    });
    if (dispatchResult.status === 'NOT_CONFIGURED') {
      throw new OtpServiceError(dispatchResult.errorMessage, 503, 'EMAIL_SERVICE_NOT_CONFIGURED');
    }
    throw new OtpServiceError(
      dispatchResult.errorMessage,
      502,
      dispatchResult.errorCode || 'EMAIL_DELIVERY_FAILED',
      {
        smtpCode: dispatchResult.smtpCode,
        responseCode: dispatchResult.responseCode,
        command: dispatchResult.command,
        smtpDetail: dispatchResult.smtpDetail,
      }
    );
  }

  recordAuditLog({
    actorId: params.userId || maskEmailAddress(email),
    actorRole: params.userId ? 'user' : 'guest',
    action: 'EMAIL_OTP_ISSUED',
    entityType: 'email_otp',
    entityId: id,
    details: {
      emailMasked: maskEmailAddress(email),
      purpose,
      providerStatus: dispatchResult.status,
      provider: dispatchResult.provider,
      expiresAt,
    },
  });

  return {
    otpId: id,
    maskedTarget: maskEmailAddress(email),
    expiresAt,
    expiryMinutes: OTP_EXPIRY_MINUTES,
    resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
    deliveryMode: 'SMTP_LIVE' as const,
    provider: dispatchResult.provider,
    statusMessage: 'An OTP has been sent to your registered email address.',
  };
}

export function verifyEmailOtpCode(params: {
  email: string;
  otp: string;
  purpose?: string;
  userId?: string | null;
}) {
  const email = params.email.trim().toLowerCase();
  const otp = String(params.otp || '').trim();
  const purpose = (params.purpose || 'REGISTER').toUpperCase();
  if (!/^\d{6}$/.test(otp)) {
    throw new Error('Please enter the 6-digit email verification code.');
  }

  const row = db
    .prepare(
      `SELECT * FROM email_otps WHERE email = ? AND purpose = ? AND used_at = '' ORDER BY created_at DESC LIMIT 1`
    )
    .get(email, purpose) as any;

  if (!row) {
    throw new Error('No active email verification OTP found. Please request a new OTP.');
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare(`UPDATE email_otps SET used_at = 'EXPIRED' WHERE id = ?`).run(row.id);
    throw new OtpServiceError('Email OTP has expired. Please request a new OTP.', 400, 'OTP_EXPIRED');
  }
  if (Number(row.attempts) >= Number(row.max_attempts || MAX_OTP_ATTEMPTS)) {
    db.prepare(`UPDATE email_otps SET used_at = 'MAX_ATTEMPTS_EXCEEDED' WHERE id = ?`).run(row.id);
    throw new OtpServiceError(
      'Maximum verification attempts exceeded for this OTP. Please request a new OTP.',
      400,
      'OTP_MAX_ATTEMPTS'
    );
  }

  const candidateHash = hashOtp(email, purpose, otp);
  if (!timingSafeHexEqual(candidateHash, row.otp_hash)) {
    const nextAttempts = Number(row.attempts) + 1;
    const exhausted = nextAttempts >= Number(row.max_attempts || MAX_OTP_ATTEMPTS);
    db.prepare(`UPDATE email_otps SET attempts = ?, used_at = CASE WHEN ? = 1 THEN 'MAX_ATTEMPTS_EXCEEDED' ELSE used_at END WHERE id = ?`).run(
      nextAttempts,
      exhausted ? 1 : 0,
      row.id
    );
    const remaining = Math.max(0, Number(row.max_attempts || MAX_OTP_ATTEMPTS) - nextAttempts);
    throw new OtpServiceError(
      remaining > 0
        ? `Invalid email OTP. ${remaining} attempt(s) remaining.`
        : 'Invalid email OTP. Maximum attempts reached; please request a new OTP.',
      400,
      'INVALID_OTP'
    );
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE email_otps SET used_at = ? WHERE id = ?`).run(now, row.id);

  if (params.userId) {
    const existing = db.prepare('SELECT user_id FROM user_verifications WHERE user_id = ?').get(params.userId);
    if (existing) {
      db.prepare(
        `UPDATE user_verifications SET email = ?, email_verified = 1, email_verified_at = ?, updated_at = ? WHERE user_id = ?`
      ).run(email, now, now, params.userId);
    } else {
      db.prepare(
        `INSERT INTO user_verifications (user_id, email, email_verified, email_verified_at, updated_at) VALUES (?, ?, 1, ?, ?)`
      ).run(params.userId, email, now, now);
    }
  }

  recordAuditLog({
    actorId: params.userId || email,
    actorRole: params.userId ? 'user' : 'guest',
    action: 'EMAIL_OTP_VERIFIED',
    entityType: 'email_otp',
    entityId: row.id,
    details: { email, purpose },
  });

  return {
    verified: true,
    email,
    verifiedAt: now,
    verificationProofToken: signVerificationProof({ channel: 'email', target: email, purpose }),
  };
}

export function verifyLoginOtps(params: {
  userId: string;
  email: string;
  emailOtp: string;
}) {
  const email = params.email.trim().toLowerCase();
  const emailOtp = String(params.emailOtp || '').trim();
  const purpose = 'LOGIN';

  if (!/^\d{6}$/.test(emailOtp)) {
    throw new Error('Please enter the 6-digit OTP sent to your registered email address.');
  }

  const eRow = db
    .prepare(
      `SELECT * FROM email_otps WHERE email = ? AND purpose = ? AND used_at = '' ORDER BY created_at DESC LIMIT 1`
    )
    .get(email, purpose) as any;

  if (!eRow) {
    throw new Error('No active login email OTP found. Please click Resend Email OTP.');
  }
  if (new Date(eRow.expires_at).getTime() < Date.now()) {
    db.prepare(`UPDATE email_otps SET used_at = 'EXPIRED' WHERE id = ?`).run(eRow.id);
    throw new Error('Login email OTP has expired. Please request a new OTP.');
  }
  if (Number(eRow.attempts) >= Number(eRow.max_attempts || MAX_OTP_ATTEMPTS)) {
    db.prepare(`UPDATE email_otps SET used_at = 'MAX_ATTEMPTS_EXCEEDED' WHERE id = ?`).run(eRow.id);
    throw new Error('Maximum email OTP attempts exceeded. Please request a new OTP.');
  }

  // Check Email OTP hash
  const emailCandidateHash = hashOtp(email, purpose, emailOtp);
  if (!timingSafeHexEqual(emailCandidateHash, eRow.otp_hash)) {
    const nextAttempts = Number(eRow.attempts) + 1;
    const exhausted = nextAttempts >= Number(eRow.max_attempts || MAX_OTP_ATTEMPTS);
    db.prepare(
      `UPDATE email_otps SET attempts = ?, used_at = CASE WHEN ? = 1 THEN 'MAX_ATTEMPTS_EXCEEDED' ELSE used_at END WHERE id = ?`
    ).run(nextAttempts, exhausted ? 1 : 0, eRow.id);
    const remaining = Math.max(0, Number(eRow.max_attempts || MAX_OTP_ATTEMPTS) - nextAttempts);
    throw new Error(
      remaining > 0
        ? `Invalid email OTP. ${remaining} attempt(s) remaining.`
        : 'Invalid email OTP. Maximum attempts reached; please request a new OTP.'
    );
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE email_otps SET used_at = ? WHERE id = ?`).run(now, eRow.id);

  recordAuditLog({
    actorId: params.userId,
    actorRole: 'user',
    action: 'LOGIN_OTP_VERIFIED',
    entityType: 'user',
    entityId: params.userId,
    details: {
      emailMasked: maskEmailAddress(email),
    },
  });

  return { verified: true, verifiedAt: now };
}

export async function issuePhoneOtp(params: {
  phoneNumber: string;
  userId?: string | null;
  purpose?: string;
  language?: SupportedLanguage;
  ip?: string;
  skipCooldown?: boolean;
}) {
  const phone = normalizePhoneNumber(params.phoneNumber);
  const purpose = (params.purpose || 'REGISTER').toUpperCase();
  if (!isValidPhoneNumber(phone)) {
    throw new OtpServiceError(
      'Please enter a valid mobile number with country code (e.g. +919876543210).',
      400,
      'INVALID_PHONE'
    );
  }

  const providerStatus = getNotificationProviderStatus();
  if (!providerStatus.smsConfigured) {
    throw new OtpServiceError(providerStatus.smsStatusMessage, 503, 'SMS_SERVICE_NOT_CONFIGURED');
  }

  const rl = checkSlidingRateLimit(`otp:phone:${phone}:${params.ip || 'any'}`, 8, 15 * 60 * 1000);
  if (!rl.allowed) {
    throw new OtpServiceError(
      `Too many mobile OTP requests. Please wait ${rl.retryAfterSec} seconds.`,
      429,
      'OTP_RATE_LIMITED'
    );
  }

  const now = Date.now();
  const latest = db
    .prepare(`SELECT * FROM phone_otps WHERE phone_number = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1`)
    .get(phone, purpose) as any;

  if (latest && !params.skipCooldown) {
    const elapsedSec = (now - new Date(latest.last_sent_at).getTime()) / 1000;
    if (elapsedSec < RESEND_COOLDOWN_SECONDS) {
      const wait = Math.ceil(RESEND_COOLDOWN_SECONDS - elapsedSec);
      throw new OtpServiceError(
        `Please wait ${wait} seconds before requesting another mobile OTP.`,
        429,
        'OTP_COOLDOWN'
      );
    }
    const ageMin = (now - new Date(latest.created_at).getTime()) / 60000;
    if (ageMin < 15 && Number(latest.resend_count || 0) >= MAX_OTP_RESENDS) {
      throw new OtpServiceError(
        'Maximum mobile OTP resend limit reached for this 15-minute window.',
        429,
        'OTP_RESEND_LIMIT'
      );
    }
  }

  const otpCode = String(crypto.randomInt(100000, 1000000));
  const otpHash = hashOtp(phone, purpose, otpCode);
  const nowIso = new Date(now).toISOString();
  const expiresAt = new Date(now + OTP_EXPIRY_MINUTES * 60 * 1000).toISOString();
  const id = `POTP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const resendCount =
    latest && (now - new Date(latest.created_at).getTime()) / 60000 < 15
      ? Number(latest.resend_count || 0) + 1
      : 0;

  db.prepare(`UPDATE phone_otps SET used_at = ? WHERE phone_number = ? AND purpose = ? AND used_at = ''`).run(
    'SUPERSEDED',
    phone,
    purpose
  );

  db.prepare(
    `INSERT INTO phone_otps (id, phone_number, user_id, otp_hash, purpose, expires_at, attempts, max_attempts, resend_count, last_sent_at, used_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, '', ?)`
  ).run(id, phone, params.userId ?? null, otpHash, purpose, expiresAt, MAX_OTP_ATTEMPTS, resendCount, nowIso, nowIso);

  const smsBody =
    params.language === 'te'
      ? `మీ FinTrust మొబైల్ OTP: ${otpCode}. ఇది ${OTP_EXPIRY_MINUTES} నిమిషాల్లో గడువు ముగుస్తుంది. దీన్ని ఎవరితోనూ పంచుకోకండి.`
      : params.language === 'hi'
        ? `आपका FinTrust मोबाइल OTP ${otpCode} है। यह ${OTP_EXPIRY_MINUTES} मिनट में समाप्त हो जाएगा। इसे किसी के साथ साझा न करें।`
        : `Your FinTrust mobile verification OTP is ${otpCode}. It expires in ${OTP_EXPIRY_MINUTES} minutes. Do not share this code with anyone.`;

  const dispatchResult = await sendSmsViaConfiguredProvider({
    to: phone,
    body: smsBody,
    otpCode,
  });

  if (dispatchResult.status !== 'SENT') {
    db.prepare(`DELETE FROM phone_otps WHERE id = ?`).run(id);
    recordAuditLog({
      actorId: params.userId || maskPhoneNumber(phone),
      actorRole: params.userId ? 'user' : 'guest',
      action: 'PHONE_OTP_FAILED',
      entityType: 'phone_otp',
      entityId: id,
      details: {
        phoneMasked: maskPhoneNumber(phone),
        purpose,
        providerStatus: dispatchResult.status,
        provider: dispatchResult.provider,
        error: dispatchResult.errorMessage,
      },
    });
    if (dispatchResult.status === 'NOT_CONFIGURED') {
      throw new OtpServiceError(dispatchResult.errorMessage, 503, 'SMS_SERVICE_NOT_CONFIGURED');
    }
    throw new OtpServiceError(
      dispatchResult.errorMessage,
      502,
      dispatchResult.errorCode || 'SMS_DELIVERY_FAILED'
    );
  }

  recordAuditLog({
    actorId: params.userId || maskPhoneNumber(phone),
    actorRole: params.userId ? 'user' : 'guest',
    action: 'PHONE_OTP_ISSUED',
    entityType: 'phone_otp',
    entityId: id,
    details: {
      phoneMasked: maskPhoneNumber(phone),
      purpose,
      providerStatus: dispatchResult.status,
      provider: dispatchResult.provider,
      expiresAt,
    },
  });

  return {
    otpId: id,
    maskedTarget: maskPhoneNumber(phone),
    expiresAt,
    expiryMinutes: OTP_EXPIRY_MINUTES,
    resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
    deliveryMode: 'SMS_LIVE' as const,
    provider: dispatchResult.provider,
    statusMessage: 'An OTP has been sent to your registered mobile number.',
  };
}

export function verifyPhoneOtpCode(params: {
  phoneNumber: string;
  otp: string;
  purpose?: string;
  userId?: string | null;
}) {
  const phone = normalizePhoneNumber(params.phoneNumber);
  const otp = String(params.otp || '').trim();
  const purpose = (params.purpose || 'REGISTER').toUpperCase();
  if (!isValidPhoneNumber(phone)) {
    throw new OtpServiceError('Invalid mobile number format.', 400, 'INVALID_PHONE');
  }
  if (!/^\d{6}$/.test(otp)) {
    throw new OtpServiceError('Please enter the 6-digit mobile verification code.', 400, 'INVALID_OTP_FORMAT');
  }

  const row = db
    .prepare(
      `SELECT * FROM phone_otps WHERE phone_number = ? AND purpose = ? AND used_at = '' ORDER BY created_at DESC LIMIT 1`
    )
    .get(phone, purpose) as any;

  if (!row) {
    throw new OtpServiceError('No active mobile verification OTP found. Please request a new OTP.', 400, 'OTP_NOT_FOUND');
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare(`UPDATE phone_otps SET used_at = 'EXPIRED' WHERE id = ?`).run(row.id);
    throw new OtpServiceError('Mobile OTP has expired. Please request a new OTP.', 400, 'OTP_EXPIRED');
  }
  if (Number(row.attempts) >= Number(row.max_attempts || MAX_OTP_ATTEMPTS)) {
    db.prepare(`UPDATE phone_otps SET used_at = 'MAX_ATTEMPTS_EXCEEDED' WHERE id = ?`).run(row.id);
    throw new OtpServiceError(
      'Maximum verification attempts exceeded for this OTP. Please request a new OTP.',
      400,
      'OTP_MAX_ATTEMPTS'
    );
  }

  const candidateHash = hashOtp(phone, purpose, otp);
  if (!timingSafeHexEqual(candidateHash, row.otp_hash)) {
    const nextAttempts = Number(row.attempts) + 1;
    const exhausted = nextAttempts >= Number(row.max_attempts || MAX_OTP_ATTEMPTS);
    db.prepare(
      `UPDATE phone_otps SET attempts = ?, used_at = CASE WHEN ? = 1 THEN 'MAX_ATTEMPTS_EXCEEDED' ELSE used_at END WHERE id = ?`
    ).run(nextAttempts, exhausted ? 1 : 0, row.id);
    const remaining = Math.max(0, Number(row.max_attempts || MAX_OTP_ATTEMPTS) - nextAttempts);
    throw new OtpServiceError(
      remaining > 0
        ? `Invalid mobile OTP. ${remaining} attempt(s) remaining.`
        : 'Invalid mobile OTP. Maximum attempts reached; please request a new OTP.',
      400,
      'INVALID_OTP'
    );
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE phone_otps SET used_at = ? WHERE id = ?`).run(now, row.id);

  if (params.userId) {
    const existing = db.prepare('SELECT user_id FROM user_verifications WHERE user_id = ?').get(params.userId);
    if (existing) {
      db.prepare(
        `UPDATE user_verifications SET phone_number = ?, phone_verified = 1, phone_verified_at = ?, updated_at = ? WHERE user_id = ?`
      ).run(phone, now, now, params.userId);
    } else {
      db.prepare(
        `INSERT INTO user_verifications (user_id, phone_number, phone_verified, phone_verified_at, updated_at) VALUES (?, ?, 1, ?, ?)`
      ).run(params.userId, phone, now, now);
    }
  }

  recordAuditLog({
    actorId: params.userId || maskPhoneNumber(phone),
    actorRole: params.userId ? 'user' : 'guest',
    action: 'PHONE_OTP_VERIFIED',
    entityType: 'phone_otp',
    entityId: row.id,
    details: { phoneMasked: maskPhoneNumber(phone), purpose },
  });

  return {
    verified: true,
    phoneNumber: phone,
    verifiedAt: now,
    verificationProofToken: signVerificationProof({ channel: 'phone', target: phone, purpose }),
  };
}


