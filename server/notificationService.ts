import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { createNotification, db } from './db.ts';

export interface SmtpDiagnostic {
  configured: boolean;
  provider: 'smtp' | 'none';
  missingVars: string[];
  invalidVars: string[];
  variables: {
    SMTP_HOST: 'configured' | 'missing' | 'invalid';
    SMTP_PORT: 'configured' | 'missing' | 'invalid';
    SMTP_USER: 'configured' | 'missing' | 'invalid';
    SMTP_PASS: 'configured' | 'missing' | 'invalid';
    SMTP_FROM: 'configured' | 'missing' | 'invalid';
  };
  portMode: 'STARTTLS (587)' | 'SSL/TLS (465)' | 'custom' | 'unset';
  checks: {
    hostIsGmail: boolean;
    portIs587: boolean;
    userIsValidEmail: boolean;
    fromIsValidSender: boolean;
    fromMatchesUser: boolean;
    passMatchesAppPasswordFormat: boolean;
    secure: boolean;
    requireTLS: boolean;
    minTlsVersion: 'TLSv1.2';
  };
  message: string;
}

export interface SmtpFailureDetails {
  errorCode: string;
  errorMessage: string;
  smtpCode?: string;
  responseCode?: number;
  command?: string;
  smtpDetail?: string;
}

export interface NotificationProviderStatus {
  emailConfigured: boolean;
  emailProvider: 'smtp' | 'none';
  emailFrom: string;
  emailStatusMessage: string;
  smsConfigured: boolean;
  smsProvider: 'twilio' | 'msg91' | 'none';
  smsStatusMessage: string;
  smtpDiagnostic: SmtpDiagnostic;
}

export interface ChannelDispatchResult {
  channel: 'IN_APP' | 'EMAIL' | 'SMS';
  status: 'DELIVERED_IN_APP' | 'SENT' | 'FAILED' | 'NOT_CONFIGURED' | 'SKIPPED';
  provider: string;
  recipient: string;
  messageId: string;
  errorMessage: string;
  errorCode?: string;
  smtpCode?: string;
  responseCode?: number;
  command?: string;
  smtpDetail?: string;
}

export function formatLongDate(isoDate: string): string {
  const clean = isoDate.trim().slice(0, 10);
  const dt = new Date(`${clean}T00:00:00.000Z`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  return dt.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function cleanEnv(value: string | undefined): string {
  const trimmed = String(value || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function extractEmailAddress(raw: string): string {
  const val = raw.trim();
  const angleMatch = val.match(/<\s*([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)\s*>/);
  return (angleMatch ? angleMatch[1] : val).trim().toLowerCase();
}

function isValidSenderAddress(raw: string): boolean {
  const val = raw.trim();
  if (!val) return false;
  if (/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(val)) return true;
  const angleMatch = val.match(/^[^<>]+<\s*([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)\s*>$/);
  return Boolean(angleMatch);
}

function resolveSmtpConfig() {
  const smtpHost = cleanEnv(process.env.SMTP_HOST);
  const rawPort = cleanEnv(process.env.SMTP_PORT);
  const smtpUser = cleanEnv(process.env.SMTP_USER);
  const rawPass = cleanEnv(process.env.SMTP_PASS);
  let smtpPass = rawPass;
  const smtpFrom = cleanEnv(process.env.SMTP_FROM);

  // Normalize Gmail 16-character App Password copied with spaces or hyphens (e.g. "abcd efgh ijkl mnop").
  if (
    smtpHost.toLowerCase() === 'smtp.gmail.com' &&
    /^[a-z]{4}([\s-]+[a-z]{4}){3}$/i.test(smtpPass)
  ) {
    smtpPass = smtpPass.replace(/[\s-]+/g, '');
  }

  const parsedPort = rawPort ? Number(rawPort) : NaN;
  const smtpPort = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : NaN;

  return {
    smtpHost,
    rawPort,
    smtpPort,
    smtpUser,
    rawPass,
    smtpPass,
    smtpFrom,
  };
}

function sanitizeSmtpDetail(raw: string): string {
  const { smtpPass, rawPass, smtpUser } = resolveSmtpConfig();
  let clean = String(raw || '').replace(/[\r\n]+/g, ' ').trim();
  for (const secret of [smtpPass, rawPass]) {
    if (secret && secret.length >= 4) {
      clean = clean.split(secret).join('[REDACTED]');
    }
  }
  if (smtpUser) {
    clean = clean.split(smtpUser).join('[SMTP_USER]');
  }
  // Redact any base64-like auth blobs that might appear in protocol traces
  clean = clean.replace(/[A-Za-z0-9+/=]{24,}/g, '[REDACTED]');
  return clean.slice(0, 260);
}

export function getSmtpDiagnostic(): SmtpDiagnostic {
  const { smtpHost, rawPort, smtpPort, smtpUser, smtpPass, smtpFrom } = resolveSmtpConfig();
  const userIsValidEmail = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(smtpUser);
  const fromIsValidSender = isValidSenderAddress(smtpFrom);
  const hostIsGmail = smtpHost.toLowerCase() === 'smtp.gmail.com';
  const portIs587 = smtpPort === 587;
  const fromMatchesUser = Boolean(
    userIsValidEmail && fromIsValidSender && extractEmailAddress(smtpFrom) === smtpUser.toLowerCase()
  );
  const passMatchesAppPasswordFormat = /^[a-z]{16}$/i.test(smtpPass);

  const variables: SmtpDiagnostic['variables'] = {
    SMTP_HOST: smtpHost ? 'configured' : 'missing',
    SMTP_PORT: !rawPort ? 'missing' : Number.isFinite(smtpPort) ? 'configured' : 'invalid',
    SMTP_USER: !smtpUser ? 'missing' : userIsValidEmail ? 'configured' : 'invalid',
    SMTP_PASS: smtpPass ? 'configured' : 'missing',
    SMTP_FROM: !smtpFrom ? 'missing' : fromIsValidSender ? 'configured' : 'invalid',
  };

  const missingVars = (Object.keys(variables) as Array<keyof typeof variables>).filter(
    (k) => variables[k] === 'missing'
  );
  const invalidVars = (Object.keys(variables) as Array<keyof typeof variables>).filter(
    (k) => variables[k] === 'invalid'
  );

  const configured = missingVars.length === 0 && invalidVars.length === 0;
  const portMode: SmtpDiagnostic['portMode'] = !Number.isFinite(smtpPort)
    ? 'unset'
    : smtpPort === 587
      ? 'STARTTLS (587)'
      : smtpPort === 465
        ? 'SSL/TLS (465)'
        : 'custom';

  const secure = smtpPort === 465;
  const requireTLS = smtpPort === 587;

  let message: string;
  if (configured) {
    const warnings: string[] = [];
    if (!hostIsGmail) warnings.push('SMTP_HOST is not smtp.gmail.com');
    if (!portIs587) warnings.push(`SMTP_PORT is ${smtpPort} (expected 587 for STARTTLS)`);
    if (!fromMatchesUser) warnings.push('SMTP_FROM does not match SMTP_USER');
    if (hostIsGmail && !passMatchesAppPasswordFormat) {
      warnings.push('SMTP_PASS does not match Gmail 16-letter App Password format');
    }
    message =
      warnings.length > 0
        ? `Gmail SMTP variables are set (${portMode}), with notes: ${warnings.join('; ')}.`
        : `Gmail SMTP is configured and ready (${portMode}).`;
  } else {
    const parts: string[] = [];
    if (missingVars.length > 0) parts.push(`Missing: ${missingVars.join(', ')}`);
    if (invalidVars.length > 0) parts.push(`Invalid: ${invalidVars.join(', ')}`);
    message = `Gmail SMTP is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and SMTP_FROM in Environment Secrets. (${parts.join(' · ')})`;
  }

  return {
    configured,
    provider: configured ? 'smtp' : 'none',
    missingVars,
    invalidVars,
    variables,
    portMode,
    checks: {
      hostIsGmail,
      portIs587,
      userIsValidEmail,
      fromIsValidSender,
      fromMatchesUser,
      passMatchesAppPasswordFormat,
      secure,
      requireTLS,
      minTlsVersion: 'TLSv1.2',
    },
    message,
  };
}

function createSmtpTransporter() {
  const { smtpHost, smtpPort, smtpUser, smtpPass } = resolveSmtpConfig();
  const isSsl = smtpPort === 465;
  const useStartTls = smtpPort === 587;

  return nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: isSsl,
    requireTLS: useStartTls,
    tls: {
      minVersion: 'TLSv1.2',
    },
    auth: {
      user: smtpUser,
      pass: smtpPass,
    },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
}

function classifySmtpError(err: any): SmtpFailureDetails {
  const smtpCode = String(err?.code || '').toUpperCase() || undefined;
  const responseCode = Number.isFinite(Number(err?.responseCode)) && Number(err?.responseCode) > 0
    ? Number(err.responseCode)
    : undefined;
  const command = String(err?.command || '').toUpperCase() || undefined;
  const rawCombined = `${String(err?.message || '')} ${String(err?.response || '')}`.trim();
  const smtpDetail = sanitizeSmtpDetail(String(err?.response || err?.message || ''));

  if (/application-specific password|534-5\.7\.9|5\.7\.9/i.test(rawCombined)) {
    return {
      errorCode: 'GMAIL_APP_PASSWORD_REQUIRED',
      errorMessage:
        'Gmail requires a 16-character App Password (not your regular Gmail password). Enable 2-Step Verification on the Google Account for SMTP_USER, generate an App Password, and save it in SMTP_PASS.',
      smtpCode,
      responseCode,
      command,
      smtpDetail,
    };
  }

  if (
    responseCode === 534 ||
    /534-5\.7\.14|5\.7\.14|web browser|displayunlockcaptcha|sign-in attempt was blocked|suspicious/i.test(
      rawCombined
    )
  ) {
    return {
      errorCode: 'GMAIL_SIGNIN_BLOCKED',
      errorMessage:
        'Google blocked this SMTP sign-in attempt. Check your Google Account security alerts for SMTP_USER, approve the sign-in / ensure 2-Step Verification is active, and regenerate a fresh Gmail App Password for SMTP_PASS.',
      smtpCode,
      responseCode,
      command,
      smtpDetail,
    };
  }

  if (
    responseCode === 504 ||
    responseCode === 502 ||
    responseCode === 530 ||
    /unrecognized authentication|authentication mechanism|unsupported auth|auth.*not supported|must issue a starttls/i.test(
      rawCombined
    )
  ) {
    return {
      errorCode: 'SMTP_AUTH_UNSUPPORTED',
      errorMessage:
        'The SMTP server rejected the authentication method. Confirm SMTP_HOST is smtp.gmail.com, SMTP_PORT is 587, and STARTTLS is enabled.',
      smtpCode,
      responseCode,
      command,
      smtpDetail,
    };
  }

  if (
    smtpCode === 'EAUTH' ||
    responseCode === 535 ||
    /invalid login|username and password not accepted|badcredentials|535-5\.7\.8|5\.7\.8/i.test(rawCombined)
  ) {
    return {
      errorCode: 'GMAIL_INVALID_CREDENTIALS',
      errorMessage:
        'Gmail rejected SMTP_USER / SMTP_PASS (invalid credentials). Verify SMTP_USER is the exact Gmail address, regenerate a 16-character Gmail App Password with 2-Step Verification enabled, update SMTP_PASS in Google AI Studio Secrets, and restart the server.',
      smtpCode,
      responseCode,
      command,
      smtpDetail,
    };
  }

  if (
    smtpCode === 'ETLS' ||
    /starttls|self.signed|certificate|tls handshake|wrong version number/i.test(rawCombined)
  ) {
    return {
      errorCode: 'SMTP_TLS_FAILED',
      errorMessage:
        'SMTP STARTTLS handshake failed. Confirm SMTP_HOST is smtp.gmail.com and SMTP_PORT is 587.',
      smtpCode,
      responseCode,
      command,
      smtpDetail,
    };
  }

  if (
    smtpCode === 'ECONNECTION' ||
    smtpCode === 'ECONNREFUSED' ||
    smtpCode === 'ETIMEDOUT' ||
    smtpCode === 'ENOTFOUND' ||
    smtpCode === 'EHOSTUNREACH' ||
    smtpCode === 'ESOCKET' ||
    smtpCode === 'EDNS' ||
    /timeout|connection closed|getaddrinfo/i.test(rawCombined)
  ) {
    return {
      errorCode: 'SMTP_CONNECTION_FAILED',
      errorMessage:
        'Unable to connect to the Gmail SMTP server. Check that SMTP_HOST is smtp.gmail.com, SMTP_PORT is 587, and outbound SMTP connections are allowed.',
      smtpCode,
      responseCode,
      command,
      smtpDetail,
    };
  }

  if (smtpCode === 'EENVELOPE' || responseCode === 550 || responseCode === 553 || responseCode === 554) {
    return {
      errorCode: 'EMAIL_SEND_FAILED',
      errorMessage:
        'The SMTP server rejected the email message. Confirm the recipient email address is valid and SMTP_FROM matches your authenticated Gmail account.',
      smtpCode,
      responseCode,
      command,
      smtpDetail,
    };
  }

  return {
    errorCode: 'EMAIL_SEND_FAILED',
    errorMessage: smtpDetail
      ? `Email sending failed via Gmail SMTP: ${smtpDetail}`
      : 'Email sending failed via Gmail SMTP.',
    smtpCode,
    responseCode,
    command,
    smtpDetail,
  };
}

export async function verifySmtpConnection(): Promise<{
  ok: boolean;
  errorCode?: string;
  smtpCode?: string;
  responseCode?: number;
  command?: string;
  smtpDetail?: string;
  message: string;
  diagnostic: SmtpDiagnostic;
}> {
  const diagnostic = getSmtpDiagnostic();
  if (!diagnostic.configured) {
    return {
      ok: false,
      errorCode: 'EMAIL_SERVICE_NOT_CONFIGURED',
      message: diagnostic.message,
      diagnostic,
    };
  }

  const transporter = createSmtpTransporter();
  try {
    await transporter.verify();
    return {
      ok: true,
      message: `Gmail SMTP connection and authentication succeeded (${diagnostic.portMode}).`,
      diagnostic,
    };
  } catch (err: any) {
    const classified = classifySmtpError(err);
    return {
      ok: false,
      errorCode: classified.errorCode,
      smtpCode: classified.smtpCode,
      responseCode: classified.responseCode,
      command: classified.command,
      smtpDetail: classified.smtpDetail,
      message: classified.errorMessage,
      diagnostic,
    };
  } finally {
    transporter.close();
  }
}

export function getSmsProviderStatus(): {
  smsConfigured: boolean;
  smsProvider: 'twilio' | 'msg91' | 'none';
  smsStatusMessage: string;
} {
  const twilioSid = cleanEnv(process.env.TWILIO_ACCOUNT_SID);
  const twilioToken = cleanEnv(process.env.TWILIO_AUTH_TOKEN);
  const twilioFrom = cleanEnv(process.env.TWILIO_FROM_NUMBER);
  const hasTwilio = Boolean(twilioSid && twilioToken && twilioFrom);

  const msg91Key = cleanEnv(process.env.MSG91_AUTH_KEY);
  const msg91TemplateId = cleanEnv(process.env.MSG91_TEMPLATE_ID);
  const hasMsg91 = Boolean(msg91Key && msg91TemplateId);

  if (hasTwilio) {
    return {
      smsConfigured: true,
      smsProvider: 'twilio',
      smsStatusMessage: 'Twilio SMS OTP delivery is configured and ready.',
    };
  }
  if (hasMsg91) {
    return {
      smsConfigured: true,
      smsProvider: 'msg91',
      smsStatusMessage: 'MSG91 SMS OTP delivery is configured and ready.',
    };
  }
  return {
    smsConfigured: false,
    smsProvider: 'none',
    smsStatusMessage:
      'SMS OTP provider is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER (or MSG91_AUTH_KEY and MSG91_TEMPLATE_ID for India) in Environment Secrets.',
  };
}

export async function sendSmsViaConfiguredProvider(params: {
  to: string;
  body: string;
  otpCode?: string;
}): Promise<ChannelDispatchResult> {
  const recipient = params.to.trim();
  const smsStatus = getSmsProviderStatus();

  if (!/^\+\d{10,15}$/.test(recipient)) {
    return {
      channel: 'SMS',
      status: 'FAILED',
      provider: smsStatus.smsProvider,
      recipient,
      messageId: '',
      errorCode: 'INVALID_PHONE',
      errorMessage: 'Please enter a valid mobile number with country code (e.g. +919876543210).',
    };
  }

  if (!smsStatus.smsConfigured) {
    return {
      channel: 'SMS',
      status: 'NOT_CONFIGURED',
      provider: 'none',
      recipient,
      messageId: '',
      errorCode: 'SMS_SERVICE_NOT_CONFIGURED',
      errorMessage: smsStatus.smsStatusMessage,
    };
  }

  if (smsStatus.smsProvider === 'twilio') {
    const sid = cleanEnv(process.env.TWILIO_ACCOUNT_SID);
    const token = cleanEnv(process.env.TWILIO_AUTH_TOKEN);
    const from = cleanEnv(process.env.TWILIO_FROM_NUMBER);
    const authHeader = Buffer.from(`${sid}:${token}`).toString('base64');
    const form = new URLSearchParams({
      To: recipient,
      From: from,
      Body: params.body,
    });
    try {
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
      const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string; code?: number };
      if (!res.ok) {
        return {
          channel: 'SMS',
          status: 'FAILED',
          provider: 'twilio',
          recipient,
          messageId: '',
          errorCode: 'SMS_DELIVERY_FAILED',
          errorMessage: json.message || `Twilio SMS request failed (HTTP ${res.status}).`,
        };
      }
      return {
        channel: 'SMS',
        status: 'SENT',
        provider: 'twilio',
        recipient,
        messageId: String(json.sid || 'twilio-accepted'),
        errorMessage: '',
      };
    } catch (err: any) {
      return {
        channel: 'SMS',
        status: 'FAILED',
        provider: 'twilio',
        recipient,
        messageId: '',
        errorCode: 'SMS_CONNECTION_FAILED',
        errorMessage: err?.message || 'Unable to connect to Twilio SMS service.',
      };
    }
  }

  // MSG91 (India) OTP API
  const msg91Key = cleanEnv(process.env.MSG91_AUTH_KEY);
  const templateId = cleanEnv(process.env.MSG91_TEMPLATE_ID);
  const senderId = cleanEnv(process.env.MSG91_SENDER_ID);
  const mobileDigits = recipient.replace(/\D/g, '');
  try {
    const query = new URLSearchParams({
      template_id: templateId,
      mobile: mobileDigits,
      ...(params.otpCode ? { otp: params.otpCode } : {}),
    });
    if (senderId) query.set('sender', senderId);

    const res = await fetch(`https://control.msg91.com/api/v5/otp?${query.toString()}`, {
      method: 'POST',
      headers: {
        authkey: msg91Key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params.otpCode ? { OTP: params.otpCode } : {}),
    });
    const json = (await res.json().catch(() => ({}))) as { type?: string; request_id?: string; message?: string };
    if (!res.ok || json.type === 'error') {
      return {
        channel: 'SMS',
        status: 'FAILED',
        provider: 'msg91',
        recipient,
        messageId: '',
        errorCode: 'SMS_DELIVERY_FAILED',
        errorMessage: json.message || `MSG91 SMS request failed (HTTP ${res.status}).`,
      };
    }
    return {
      channel: 'SMS',
      status: 'SENT',
      provider: 'msg91',
      recipient,
      messageId: String(json.request_id || 'msg91-accepted'),
      errorMessage: '',
    };
  } catch (err: any) {
    return {
      channel: 'SMS',
      status: 'FAILED',
      provider: 'msg91',
      recipient,
      messageId: '',
      errorCode: 'SMS_CONNECTION_FAILED',
      errorMessage: err?.message || 'Unable to connect to MSG91 SMS service.',
    };
  }
}

export function getNotificationProviderStatus(): NotificationProviderStatus {
  const smtpDiagnostic = getSmtpDiagnostic();
  const { smtpFrom } = resolveSmtpConfig();
  const smsStatus = getSmsProviderStatus();

  const emailConfigured = smtpDiagnostic.configured;
  const emailProvider: 'smtp' | 'none' = emailConfigured ? 'smtp' : 'none';
  const resolvedEmailFrom = emailConfigured ? smtpFrom : '';
  const emailStatusMessage = smtpDiagnostic.message;

  return {
    emailConfigured,
    emailProvider,
    emailFrom: resolvedEmailFrom,
    emailStatusMessage,
    smsConfigured: smsStatus.smsConfigured,
    smsProvider: smsStatus.smsProvider,
    smsStatusMessage: smsStatus.smsStatusMessage,
    smtpDiagnostic,
  };
}

function logDeliveryAttempt(params: {
  notificationId?: string | null;
  userId: string;
  loanId?: string | null;
  scheduleId?: string | null;
  receiptId?: string | null;
  triggerType: string;
  result: ChannelDispatchResult;
  payloadSummary: string;
}) {
  const id = `DLV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO notification_delivery_logs (
      id, notification_id, user_id, loan_id, schedule_id, receipt_id,
      trigger_type, channel, recipient, provider, status, provider_message_id,
      error_message, payload_summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.notificationId ?? null,
    params.userId,
    params.loanId ?? null,
    params.scheduleId ?? null,
    params.receiptId ?? null,
    params.triggerType,
    params.result.channel,
    params.result.recipient,
    params.result.provider,
    params.result.status,
    params.result.messageId,
    params.result.errorMessage,
    params.payloadSummary.slice(0, 500),
    now
  );
  return id;
}

export async function sendEmailViaConfiguredProvider(params: {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachment?: { filename: string; content: Buffer; contentType?: string } | null;
}): Promise<ChannelDispatchResult> {
  const status = getNotificationProviderStatus();
  const recipient = params.to.trim();

  if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return {
      channel: 'EMAIL',
      status: 'FAILED',
      provider: status.emailProvider,
      recipient,
      messageId: '',
      errorMessage: 'Valid recipient email address is missing on borrower profile.',
    };
  }

  // Never attempt to route synthetic .demo addresses over external SMTP
  if (recipient.toLowerCase().endsWith('.demo')) {
    return {
      channel: 'EMAIL',
      status: 'FAILED',
      provider: status.emailProvider,
      recipient,
      messageId: '',
      errorMessage:
        'Synthetic .demo email addresses cannot receive real emails. Register or sign in using a real email address.',
    };
  }

  if (!status.emailConfigured) {
    return {
      channel: 'EMAIL',
      status: 'NOT_CONFIGURED',
      provider: 'none',
      recipient,
      messageId: '',
      errorCode: 'EMAIL_SERVICE_NOT_CONFIGURED',
      errorMessage: status.emailStatusMessage,
    };
  }

  // Gmail / SMTP via Nodemailer (port 587 STARTTLS)
  const { smtpFrom } = resolveSmtpConfig();
  const transporter = createSmtpTransporter();
  try {
    const info = await transporter.sendMail({
      from: smtpFrom,
      to: recipient,
      subject: params.subject,
      text: params.text,
      html: params.html,
      attachments: params.attachment
        ? [
            {
              filename: params.attachment.filename,
              content: params.attachment.content,
              contentType: params.attachment.contentType || 'application/pdf',
            },
          ]
        : undefined,
    });
    return {
      channel: 'EMAIL',
      status: 'SENT',
      provider: 'smtp',
      recipient,
      messageId: String(info.messageId || 'smtp-accepted'),
      errorMessage: '',
    };
  } catch (err: any) {
    const classified = classifySmtpError(err);
    return {
      channel: 'EMAIL',
      status: 'FAILED',
      provider: 'smtp',
      recipient,
      messageId: '',
      errorCode: classified.errorCode,
      errorMessage: classified.errorMessage,
      smtpCode: classified.smtpCode,
      responseCode: classified.responseCode,
      command: classified.command,
      smtpDetail: classified.smtpDetail,
    };
  } finally {
    transporter.close();
  }
}

function getBorrowerContact(userId: string): { email: string; fullName: string } {
  const user = db.prepare('SELECT email, full_name FROM users WHERE id = ?').get(userId) as any;
  const profile = db.prepare('SELECT email, full_name FROM user_profiles WHERE user_id = ?').get(userId) as any;
  return {
    email: (profile?.email || user?.email || '').trim(),
    fullName: (profile?.full_name || user?.full_name || 'Borrower').trim(),
  };
}

export async function dispatchMultiChannelNotification(params: {
  userId: string;
  loanId?: string | null;
  scheduleId?: string | null;
  receiptId?: string | null;
  triggerType:
    | 'REMINDER_3DAY'
    | 'OVERDUE'
    | 'PAYMENT_CONFIRMATION'
    | 'RECEIPT'
    | 'SCHEDULE_UPDATED'
    | 'LOAN_APPROVED'
    | 'LOAN_REJECTED'
    | 'LOAN_DISBURSED'
    | 'REPAYMENT_FAILED'
    | 'PAYMENT_REFUNDED'
    | 'PAYMENT_REVERSED'
    | 'RISK_ADVISORY'
    | 'OTP_VERIFICATION';
  title: string;
  message: string;
  html?: string;
  emailSubject: string;
  type?: 'info' | 'success' | 'warning' | 'error';
  repaymentAmount?: number | null;
  dueDate?: string | null;
  notificationDate?: string | null;
  dedupeKey?: string | null;
  channels?: { inApp?: boolean; email?: boolean };
  attachment?: { filename: string; content: Buffer; contentType?: string } | null;
}): Promise<{
  notificationId: string | null;
  deliveries: ChannelDispatchResult[];
}> {
  const useInApp = params.channels?.inApp !== false;
  const useEmail = params.channels?.email !== false;
  const contact = getBorrowerContact(params.userId);
  const deliveries: ChannelDispatchResult[] = [];

  let notificationId: string | null = null;
  if (useInApp) {
    notificationId = createNotification(params.userId, params.title, params.message, params.type || 'info', {
      loanId: params.loanId,
      scheduleId: params.scheduleId,
      repaymentAmount: params.repaymentAmount,
      dueDate: params.dueDate,
      notificationDate: params.notificationDate,
      dedupeKey: params.dedupeKey,
    });
    const inAppResult: ChannelDispatchResult = {
      channel: 'IN_APP',
      status: 'DELIVERED_IN_APP',
      provider: 'fintrust-in-app',
      recipient: params.userId,
      messageId: notificationId,
      errorMessage: '',
    };
    deliveries.push(inAppResult);
    logDeliveryAttempt({
      notificationId,
      userId: params.userId,
      loanId: params.loanId,
      scheduleId: params.scheduleId,
      receiptId: params.receiptId,
      triggerType: params.triggerType,
      result: inAppResult,
      payloadSummary: `${params.title}: ${params.message}`,
    });
  }

  if (useEmail) {
    const emailResult = await sendEmailViaConfiguredProvider({
      to: contact.email,
      subject: params.emailSubject,
      text: params.message,
      html: params.html,
      attachment: params.attachment,
    });
    deliveries.push(emailResult);
    logDeliveryAttempt({
      notificationId,
      userId: params.userId,
      loanId: params.loanId,
      scheduleId: params.scheduleId,
      receiptId: params.receiptId,
      triggerType: params.triggerType,
      result: emailResult,
      payloadSummary: params.emailSubject,
    });
  }

  if (notificationId) {
    const summary = deliveries
      .map((d) => `${d.channel}:${d.status}`)
      .join(' | ');
    db.prepare('UPDATE notifications SET channel_summary = ? WHERE id = ?').run(summary, notificationId);
  }

  return { notificationId, deliveries };
}

/**
 * Checks all unpaid scheduled installments in `repayment_schedules`:
 * - Marks past-due unpaid installments as 'Overdue' and sends an overdue notification (once per due_date).
 * - Sends the exact 3-day reminder when today >= reminder_date and due_date >= today (once per due_date).
 * - Strictly skips any 'Paid' or 'Cancelled' installments or loans with 0 outstanding balance.
 */
export async function processDueRepaymentNotifications(referenceDateIso?: string): Promise<{
  checkedSchedules: number;
  remindersTriggered: number;
  overdueTriggered: number;
  skippedPaid: number;
  details: Array<{ scheduleId: string; loanId: string; action: string; deliveries: ChannelDispatchResult[] }>;
}> {
  const today = (referenceDateIso || new Date().toISOString()).slice(0, 10);
  const now = new Date().toISOString();

  const schedules = db
    .prepare(
      `SELECT s.*, l.status as loan_status, l.outstanding_balance
       FROM repayment_schedules s
       JOIN loans l ON s.loan_id = l.id
       WHERE s.status IN ('Upcoming', 'Pending', 'Overdue')`
    )
    .all() as any[];

  let remindersTriggered = 0;
  let overdueTriggered = 0;
  let skippedPaid = 0;
  const details: Array<{ scheduleId: string; loanId: string; action: string; deliveries: ChannelDispatchResult[] }> = [];

  for (const s of schedules) {
    if (s.loan_status === 'Repaid' || Number(s.outstanding_balance) <= 0) {
      db.prepare(`UPDATE repayment_schedules SET status = 'Paid', updated_at = ? WHERE id = ?`).run(now, s.id);
      skippedPaid += 1;
      continue;
    }

    const amountFormatted = Math.round(Number(s.amount)).toLocaleString('en-IN');
    const dueLong = formatLongDate(s.due_date);

    // 1. Check overdue (due_date < today)
    if (s.due_date < today) {
      if (s.status !== 'Overdue') {
        db.prepare(`UPDATE repayment_schedules SET status = 'Overdue', updated_at = ? WHERE id = ?`).run(now, s.id);
      }
      if (s.overdue_sent_for_due_date !== s.due_date) {
        const msg = `Overdue Alert: Your loan repayment of ₹${amountFormatted} for ${s.loan_id} was due on ${dueLong} and is now overdue. Please pay immediately to maintain your FinTrust credit standing.`;
        const res = await dispatchMultiChannelNotification({
          userId: s.borrower_id,
          loanId: s.loan_id,
          scheduleId: s.id,
          triggerType: 'OVERDUE',
          title: `Overdue Repayment Alert (${s.loan_id})`,
          message: msg,
          emailSubject: `FinTrust Overdue Loan Repayment Alert – ${s.loan_id}`,
          type: 'error',
          repaymentAmount: Number(s.amount),
          dueDate: s.due_date,
          notificationDate: today,
          dedupeKey: `OVERDUE:${s.id}:${s.due_date}`,
        });
        db.prepare(`UPDATE repayment_schedules SET overdue_sent_for_due_date = ?, updated_at = ? WHERE id = ?`).run(
          s.due_date,
          now,
          s.id
        );
        overdueTriggered += 1;
        details.push({ scheduleId: s.id, loanId: s.loan_id, action: 'OVERDUE', deliveries: res.deliveries });
      }
      continue;
    }

    // 2. Check 3-day reminder (today >= reminder_date && due_date >= today)
    if (today >= s.reminder_date && s.reminder_sent_for_due_date !== s.due_date) {
      const reminderMessage = `Dear Borrower, your loan repayment of ₹${amountFormatted} is due on ${dueLong}. Please complete your payment before the due date. Thank you.`;
      const res = await dispatchMultiChannelNotification({
        userId: s.borrower_id,
        loanId: s.loan_id,
        scheduleId: s.id,
        triggerType: 'REMINDER_3DAY',
        title: `Repayment Reminder – Due ${dueLong}`,
        message: reminderMessage,
        emailSubject: `FinTrust Repayment Reminder (${s.loan_id}) – Due ${dueLong}`,
        type: 'warning',
        repaymentAmount: Number(s.amount),
        dueDate: s.due_date,
        notificationDate: s.reminder_date,
        dedupeKey: `REMINDER_3DAY:${s.id}:${s.due_date}`,
      });
      db.prepare(`UPDATE repayment_schedules SET reminder_sent_for_due_date = ?, updated_at = ? WHERE id = ?`).run(
        s.due_date,
        now,
        s.id
      );
      remindersTriggered += 1;
      details.push({ scheduleId: s.id, loanId: s.loan_id, action: 'REMINDER_3DAY', deliveries: res.deliveries });
    }
  }

  return {
    checkedSchedules: schedules.length,
    remindersTriggered,
    overdueTriggered,
    skippedPaid,
    details,
  };
}
