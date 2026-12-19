import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { NextFunction, Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import PDFDocument from 'pdfkit';
import {
  appendLedgerBlock,
  checkpointDatabase,
  computeReminderDate,
  createNotification,
  db,
  getRequiredDocumentsForBorrower,
  initializeDatabaseSeed,
  PAYMENT_RECEIPTS_DIR,
  recordAuditLog,
  recordAuditorEvent,
  recordBiometricAudit,
  recordLoginActivity,
  recordSignatureAudit,
  saveContractReceipt,
  USER_DOCS_DIR,
  USER_SIGNATURES_DIR,
} from './server/db.ts';
import {
  calculateFccsFromVerifiedRecords,
  fccsToRepaymentHistoryScore,
  generateAmortizationSchedule,
  generateCreditAssessment,
  getBorrowerCreditScoreHistory,
  getBorrowerCreditScoreRecord,
  isCreditBureauConfigured,
  recalculateCreditScore,
} from './server/creditScoreEngine.ts';
import {
  formatPaymentTransactionRow,
  getGatewayProviderLabel,
  initiatePaymentTransaction,
  isPaymentGatewayConfigured,
  processVerifiedPaymentWebhook,
  refundOrReverseTransaction,
  signWebhookPayload,
} from './server/paymentEngine.ts';
import {
  createDemoIdentity,
  hashPassword,
  JwtPayload,
  signJwt,
  UserRole,
  verifyIdentityCredential,
  verifyJwt,
  verifyPassword,
} from './server/identityEngine.ts';
import { creditRiskModel } from './server/mlEngine.ts';
import { LedgerBlock, verifyLedgerChain } from './server/blockchainEngine.ts';
import { ContractStateRecord, smartContractEngine } from './server/smartContractEngine.ts';
import {
  computeIpfsCidV1,
  generateLoanAgreementPdf,
  generatePaymentReceiptPdf,
  isPinataConfigured,
  retrieveFromIpfsWithIntegrity,
  storeToIpfs,
} from './server/ipfsEngine.ts';
import {
  completeAuthenticationVerification,
  completeRegistrationVerification,
  createAuthenticationChallenge,
  createRegistrationChallenge,
  listUserPasskeys,
  revokeUserPasskey,
} from './server/webauthnEngine.ts';
import { classifyUploadedDocument } from './server/documentClassifier.ts';
import { verifyDocumentSignatureForUser } from './server/signatureVerifier.ts';
import {
  dispatchMultiChannelNotification,
  formatLongDate,
  getNotificationProviderStatus,
  getSmtpDiagnostic,
  processDueRepaymentNotifications,
  verifySmtpConnection,
} from './server/notificationService.ts';
import {
  checkLoginRateLimit,
  createCaptchaChallenge,
  issueEmailOtp,
  issuePhoneOtp,
  isValidPhoneNumber,
  maskEmailAddress,
  maskPhoneNumber,
  normalizePhoneNumber,
  recordLoginAttemptOutcome,
  signLoginChallengeToken,
  SupportedLanguage,
  verifyCaptchaSubmission,
  verifyEmailOtpCode,
  verifyLoginChallengeToken,
  verifyLoginOtps,
  verifyPhoneOtpCode,
  verifyVerificationProof,
} from './server/securityService.ts';
import {
  formatCreditRiskAssessmentRow,
  recordAndDispatchRiskAssessment,
} from './server/advisoryService.ts';

interface AuthenticatedRequest extends Request {
  user?: JwtPayload;
}

const FIREBASE_CONFIG = (() => {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    }
  } catch {
    // ignore
  }
  return null;
})();

const SESSION_COOKIE_NAME = 'fintrust_session';

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return req.secure || xfProto === 'https';
}

function setSessionCookie(req: Request, res: Response, token: string) {
  const secure = isHttpsRequest(req);
  const attrs = secure
    ? `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=43200`
    : `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`;
  res.setHeader('Set-Cookie', attrs);
}

function clearSessionCookie(req: Request, res: Response) {
  const secure = isHttpsRequest(req);
  const attrs = secure
    ? `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`
    : `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  res.setHeader('Set-Cookie', attrs);
}

function getBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim();
}

function isSafeCookieMutationOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsedOrigin = new URL(origin);
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    return Boolean(host) && parsedOrigin.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const bearer = getBearerToken(req);
  const cookieToken = parseCookies(req)[SESSION_COOKIE_NAME] || null;
  const token = bearer || cookieToken;
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  if (!bearer && cookieToken && !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) {
    if (!isSafeCookieMutationOrigin(req)) {
      res.status(403).json({ error: 'Invalid request origin for cookie-authenticated mutation.' });
      return;
    }
  }
  const payload = verifyJwt(token);
  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid token. Please sign in again.' });
    return;
  }
  // Always read authoritative role & identity from database to prevent token/frontend role spoofing
  const userRow = db
    .prepare('SELECT id, email, full_name, role, did, wallet_address FROM users WHERE id = ?')
    .get(payload.sub) as any;
  if (!userRow) {
    res.status(401).json({ error: 'Authenticated account no longer exists.' });
    return;
  }
  req.user = {
    ...payload,
    sub: userRow.id,
    email: userRow.email,
    fullName: userRow.full_name,
    role: userRow.role as UserRole,
    did: userRow.did,
    walletAddress: userRow.wallet_address,
  };
  next();
}

function requireRole(roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({
        error: `Access denied. Required role: ${roles.join(' or ')}. Current role: ${req.user.role}.`,
      });
      return;
    }
    next();
  };
}

function sanitizeUserRow(row: any) {
  const verif = db.prepare('SELECT * FROM user_verifications WHERE user_id = ?').get(row.id) as any;
  const langRow = db
    .prepare('SELECT language_code FROM user_language_preferences WHERE user_id = ?')
    .get(row.id) as { language_code?: string } | undefined;
  const profileRow = db
    .prepare('SELECT mobile_number FROM user_profiles WHERE user_id = ?')
    .get(row.id) as { mobile_number?: string } | undefined;
  const preferredLanguage =
    langRow?.language_code === 'te' || langRow?.language_code === 'hi' ? langRow.language_code : 'en';

  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    role: row.role,
    did: row.did,
    walletAddress: row.wallet_address,
    credential: JSON.parse(row.credential_json),
    avatarUrl: row.avatar_url,
    profileStatus: row.profile_status || 'INCOMPLETE',
    identityStatus: row.identity_status || 'Not Started',
    documentStatus: row.document_status || 'Documents Pending',
    biometricStatus: row.biometric_status || 'Not Enabled',
    signatureStatus: row.signature_status || 'Not Uploaded',
    emailVerified: Boolean(verif?.email_verified),
    phoneVerified: Boolean(verif?.phone_verified),
    phoneNumber: verif?.phone_number || profileRow?.mobile_number || '',
    accountStatus: row.account_status || 'ACTIVE',
    preferredLanguage,
    bankOwnershipStatus: verif?.bank_ownership_status || 'Unverified',
    createdAt: row.created_at,
  };
}

function resolveOptionalUser(req: Request): JwtPayload | null {
  const bearer = getBearerToken(req);
  const cookieToken = parseCookies(req)[SESSION_COOKIE_NAME] || null;
  const token = bearer || cookieToken;
  if (!token) return null;
  const payload = verifyJwt(token);
  if (!payload) return null;
  const userRow = db.prepare('SELECT id, email, full_name, role, did, wallet_address FROM users WHERE id = ?').get(payload.sub) as any;
  if (!userRow) return null;
  return {
    ...payload,
    sub: userRow.id,
    email: userRow.email,
    fullName: userRow.full_name,
    role: userRow.role as UserRole,
    did: userRow.did,
    walletAddress: userRow.wallet_address,
  };
}

function formatSignatureRow(row: any) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sha256Hex: row.sha256_hex,
    status: row.status as 'Not Uploaded' | 'Uploaded' | 'Verified',
    consentConfirmed: Boolean(row.consent_confirmed),
    consentTimestamp: row.consent_timestamp || '',
    consentStatement: row.consent_statement || '',
    integritySealHex: row.integrity_seal_hex || row.signature_digest_hex || '',
    signatureDigestHex: row.signature_digest_hex || '',
    uploadedAt: row.uploaded_at,
    verifiedAt: row.verified_at || '',
    previewUrl: `/api/signatures/file/${row.user_id}?v=${encodeURIComponent(row.uploaded_at)}`,
  };
}

function formatProfileRow(row: any) {
  if (!row) return null;
  return {
    userId: row.user_id,
    fullName: row.full_name,
    dateOfBirth: row.date_of_birth,
    gender: row.gender,
    email: row.email,
    mobileNumber: row.mobile_number,
    avatarDataUrl: row.avatar_data_url,
    nationality: row.nationality,
    address: row.address,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code,
    occupation: row.occupation,
    employmentStatus: row.employment_status,
    companyName: row.company_name,
    incomeSource: row.income_source,
    workExperienceYears: row.work_experience_years,
    educationQualification: row.education_qualification,
    employmentType: row.employment_type,
    monthlyIncome: row.monthly_income,
    monthlyExpenses: row.monthly_expenses,
    existingLoansCount: row.existing_loans_count,
    existingMonthlyEmi: row.existing_monthly_emi,
    repaymentHistoryScore: row.repayment_history_score,
    preferredLoanAmount: row.preferred_loan_amount,
    loanPurpose: row.loan_purpose,
    notificationPrefs: JSON.parse(row.notification_prefs_json || '{}'),
    accountPrefs: JSON.parse(row.account_prefs_json || '{}'),
    completionPercent: row.completion_percent,
    confirmed: Boolean(row.confirmed),
    updatedAt: row.updated_at,
  };
}

function formatIdentityRow(row: any) {
  if (!row) return null;
  return {
    userId: row.user_id,
    demoAadhaarRef: row.demo_aadhaar_ref,
    demoPanRef: row.demo_pan_ref,
    dateOfBirth: row.date_of_birth,
    nameMatchStatus: row.name_match_status,
    identityStatus: row.identity_status,
    digitalSignatureVerified: Boolean(row.digital_signature_verified),
    signatureHex: row.signature_hex,
    credentialTimestamp: row.credential_timestamp,
    biometricEnabled: Boolean(row.biometric_enabled),
    biometricCredentialId: row.biometric_credential_id,
    biometricDeviceStatus: row.biometric_device_status,
    alternativePinVerified: Boolean(row.alternative_pin_verified),
    updatedAt: row.updated_at,
  };
}

function formatLoanRow(row: any) {
  return {
    id: row.id,
    borrowerId: row.borrower_id,
    borrowerName: row.borrower_name,
    borrowerDid: row.borrower_did,
    borrowerWallet: row.borrower_wallet,
    purpose: row.purpose,
    monthlyIncome: row.monthly_income,
    requestedAmount: row.requested_amount,
    existingMonthlyDebt: row.existing_monthly_debt,
    repaymentHistoryScore: row.repayment_history_score,
    loanTenureMonths: row.loan_tenure_months,
    employmentStability: row.employment_stability,
    status: row.status,
    interestRate: Number(row.interest_rate ?? 12),
    repaymentFrequency: row.repayment_frequency || 'Monthly',
    approvedAmount: row.approved_amount != null ? Number(row.approved_amount) : null,
    outstandingBalance: row.outstanding_balance,
    totalRepaid: row.total_repaid,
    riskCategory: row.risk_category,
    riskPrediction: JSON.parse(row.risk_prediction_json),
    decisionReason: row.decision_reason,
    lenderId: row.lender_id,
    lenderName: row.lender_name,
    lenderDid: row.lender_did,
    ipfsCid: row.ipfs_cid,
    contractAddress: row.contract_address,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toContractState(row: any): ContractStateRecord {
  return {
    loanId: row.id,
    borrowerAddress: row.borrower_wallet,
    principalAmount: Math.round(row.requested_amount),
    outstandingBalance: Math.round(row.outstanding_balance),
    status: row.status,
    decisionReason: row.decision_reason || '',
    ipfsCid: row.ipfs_cid || '',
    approvedAt: row.status !== 'Pending' && row.status !== 'Rejected' ? row.updated_at : null,
    disbursedAt: row.status === 'Disbursed' || row.status === 'Repaid' ? row.updated_at : null,
  };
}

function detectFileMagic(buffer: Buffer, mimeType: string): boolean {
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer.length >= 4 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  return false;
}

function validateExtensionMatchesMime(fileName: string, mimeType: string): boolean {
  const ext = path.extname(fileName).toLowerCase();
  if (!ext) return true;
  if (mimeType === 'application/pdf') return ext === '.pdf';
  if (mimeType === 'image/png') return ext === '.png';
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') return ext === '.jpg' || ext === '.jpeg';
  return false;
}

function recomputeUserDocumentStatus(userId: string, loanPurposeOverride?: string) {
  const profileRow = db.prepare('SELECT employment_type, loan_purpose FROM user_profiles WHERE user_id = ?').get(userId) as any;
  const employmentType = profileRow?.employment_type || 'Salaried';
  const purpose = loanPurposeOverride || profileRow?.loan_purpose || '';
  const requiredSpecs = getRequiredDocumentsForBorrower(employmentType, purpose);
  const uploadedRows = db
    .prepare(`SELECT doc_key, status FROM loan_documents WHERE user_id = ? AND category = 'loan'`)
    .all(userId) as any[];

  const acceptedKeys = new Set(uploadedRows.filter((r) => r.status !== 'Rejected').map((r) => r.doc_key));
  const verifiedKeys = new Set(uploadedRows.filter((r) => r.status === 'Verified').map((r) => r.doc_key));
  const allVerified = requiredSpecs.every((spec) => verifiedKeys.has(spec.docKey));
  const allSubmitted = requiredSpecs.every((spec) => acceptedKeys.has(spec.docKey));
  const anyUploaded = uploadedRows.length > 0;

  const docStatus = allVerified || allSubmitted
    ? 'All Required Documents Submitted'
    : anyUploaded
      ? 'Under Review'
      : 'Documents Pending';

  db.prepare('UPDATE users SET document_status = ?, updated_at = ? WHERE id = ?').run(
    docStatus,
    new Date().toISOString(),
    userId
  );

  return { docStatus, requiredSpecs, uploadedRows };
}

function syncScheduleOverdueStatuses() {
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE repayment_schedules
     SET status = 'Due', updated_at = ?
     WHERE status IN ('Upcoming', 'Pending') AND due_date = ?`
  ).run(now, today);

  const newlyOverdue = db
    .prepare(
      `SELECT DISTINCT borrower_id, loan_id FROM repayment_schedules
       WHERE status IN ('Upcoming', 'Due', 'Pending') AND due_date < ?`
    )
    .all(today) as Array<{ borrower_id: string; loan_id: string }>;

  if (newlyOverdue.length > 0) {
    db.prepare(
      `UPDATE repayment_schedules
       SET status = 'Overdue', updated_at = ?
       WHERE status IN ('Upcoming', 'Due', 'Pending') AND due_date < ?`
    ).run(now, today);

    for (const item of newlyOverdue) {
      void recalculateCreditScore({
        userId: item.borrower_id,
        triggerEvent: 'SCHEDULE_OVERDUE',
        reason: `Installment on loan ${item.loan_id} passed due date without verified settlement.`,
        loanId: item.loan_id,
        actorId: 'SYSTEM_SCHEDULE_MONITOR',
        actorRole: 'system',
      }).catch(() => {});
    }
  }
}

function getEnrichedRepayments(whereClause = '', params: any[] = []) {
  return db
    .prepare(
      `SELECT r.*, u.full_name as borrower_name, u.email as borrower_email, u.did as borrower_did
       FROM repayments r
       LEFT JOIN users u ON r.borrower_id = u.id
       ${whereClause}
       ORDER BY r.created_at DESC`
    )
    .all(...params) as any[];
}

function getEnrichedSchedules(whereClause = '', params: any[] = []) {
  syncScheduleOverdueStatuses();
  return db
    .prepare(
      `SELECT s.*, l.requested_amount, l.approved_amount, l.interest_rate, l.repayment_frequency,
              l.outstanding_balance, l.total_repaid, l.status as loan_status,
              l.purpose, l.loan_tenure_months, u.full_name as borrower_name, u.email as borrower_email, u.did as borrower_did
       FROM repayment_schedules s
       JOIN loans l ON s.loan_id = l.id
       JOIN users u ON s.borrower_id = u.id
       ${whereClause}
       ORDER BY CASE
         WHEN s.status = 'Overdue' THEN 0
         WHEN s.status = 'Failed' THEN 1
         WHEN s.status = 'Due' THEN 2
         WHEN s.status IN ('Upcoming', 'Pending') THEN 3
         ELSE 4
       END, s.due_date ASC, s.installment_number ASC`
    )
    .all(...params) as any[];
}

async function ensureCreditScoresSeeded() {
  const borrowers = db.prepare(`SELECT id FROM users WHERE role = 'borrower'`).all() as Array<{ id: string }>;
  for (const b of borrowers) {
    const existing = db.prepare('SELECT user_id FROM credit_scores WHERE user_id = ?').get(b.id);
    if (!existing) {
      await recalculateCreditScore({
        userId: b.id,
        triggerEvent: 'INITIAL_FCCS_BASELINE',
        reason: 'Automated FinChain Credit Score (FCCS) baseline generated from verified records.',
        actorId: 'SYSTEM_FCCS_ENGINE',
        actorRole: 'system',
        appendLedger: false,
      });
    }
  }
  // Ensure seeded sample loan LN-2026-1001 has a complete assessment row
  const sampleLoan = db.prepare(`SELECT id FROM loans WHERE id = 'LN-2026-1001'`).get() as { id: string } | undefined;
  if (sampleLoan) {
    const existingAssess = db.prepare(`SELECT id FROM credit_assessments WHERE loan_id = 'LN-2026-1001'`).get();
    if (!existingAssess) {
      await generateCreditAssessment('LN-2026-1001', 'USR-LENDER-01').catch(() => {});
    }
  }
}

async function startServer() {
  await initializeDatabaseSeed();
  syncScheduleOverdueStatuses();
  await ensureCreditScoresSeeded();
  checkpointDatabase('TRUNCATE');
  await processDueRepaymentNotifications().catch((err) => {
    console.warn('Initial reminder sweep warning:', err?.message || err);
  });
  const reminderTimer = setInterval(() => {
    void processDueRepaymentNotifications().catch((err) => {
      console.warn('Scheduled reminder sweep warning:', err?.message || err);
    });
  }, 60_000);
  if (typeof reminderTimer.unref === 'function') {
    reminderTimer.unref();
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10mb' }));

  // Health & Platform Capabilities
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      pinataConfigured: isPinataConfigured(),
      ipfsMode: isPinataConfigured() ? 'pinata' : 'local-ipfs-blockstore',
      contractAddress: smartContractEngine.getArtifact().contractAddress,
      mlModel: creditRiskModel.getEvaluationReport().modelType,
      firebaseConfigured: Boolean(FIREBASE_CONFIG?.projectId),
    });
  });

  // ---------------- SECURITY CAPTCHA, EMAIL/MOBILE OTP & LANGUAGE PREFERENCES ----------------
  app.get('/api/auth/captcha', (_req, res) => {
    res.json(createCaptchaChallenge());
  });

  app.get('/api/auth/provider-status', (_req, res) => {
    const status = getNotificationProviderStatus();
    res.json({
      emailConfigured: status.emailConfigured,
      emailProvider: status.emailProvider,
      emailStatusMessage: status.emailStatusMessage,
      smtpDiagnostic: status.smtpDiagnostic,
      smsConfigured: status.smsConfigured,
      smsProvider: status.smsProvider,
      smsStatusMessage: status.smsStatusMessage,
    });
  });

  // Safe non-secret diagnostic reporting which SMTP env vars are set/missing/invalid
  app.get('/api/auth/smtp-diagnostic', (_req, res) => {
    res.json(getSmtpDiagnostic());
  });

  // Live Gmail SMTP handshake & authentication verification (protected, never sends email or leaks credentials)
  app.post('/api/auth/smtp-diagnostic/verify', requireAuth, requireRole(['lender', 'admin']), async (_req, res) => {
    const result = await verifySmtpConnection();
    res.status(result.ok ? 200 : result.errorCode === 'EMAIL_SERVICE_NOT_CONFIGURED' ? 503 : 502).json(result);
  });

  const handleSendEmailOtp = async (req: Request, res: Response) => {
    try {
      const authUser = resolveOptionalUser(req);
      const email = String(req.body.email || authUser?.email || '').trim().toLowerCase();
      const purpose = String(req.body.purpose || (authUser ? 'PROFILE_VERIFY' : 'REGISTER')).trim().toUpperCase();
      const language: SupportedLanguage =
        req.body.language === 'te' || req.body.language === 'hi' ? req.body.language : 'en';

      if (purpose === 'REGISTER') {
        const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
        if (existing) {
          res.status(409).json({ error: 'An account with this email is already registered.' });
          return;
        }
      }

      const result = await issueEmailOtp({
        email,
        userId: authUser?.sub || null,
        purpose,
        language,
        ip: req.ip,
      });
      res.json(result);
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        error: err?.message || 'Failed to send email verification OTP.',
        code: err?.code || 'EMAIL_OTP_ERROR',
        ...(err?.smtpMeta ? { smtpMeta: err.smtpMeta } : {}),
      });
    }
  };

  const handleVerifyEmailOtp = (req: Request, res: Response) => {
    try {
      const authUser = resolveOptionalUser(req);
      const email = String(req.body.email || authUser?.email || '').trim().toLowerCase();
      const otp = String(req.body.otp || '').trim();
      const purpose = String(req.body.purpose || (authUser ? 'PROFILE_VERIFY' : 'REGISTER')).trim().toUpperCase();

      const verified = verifyEmailOtpCode({
        email,
        otp,
        purpose,
        userId: authUser?.sub || null,
      });
      const updatedUser = authUser
        ? sanitizeUserRow(db.prepare('SELECT * FROM users WHERE id = ?').get(authUser.sub))
        : null;
      res.json({ ...verified, user: updatedUser });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        error: err?.message || 'Email OTP verification failed.',
        code: err?.code || 'EMAIL_OTP_VERIFY_FAILED',
      });
    }
  };

  app.post('/api/auth/send-email-otp', handleSendEmailOtp);
  app.post('/api/auth/verify-email-otp', handleVerifyEmailOtp);

  app.post('/api/verification/email/send', handleSendEmailOtp);
  app.post('/api/verification/email/verify', handleVerifyEmailOtp);

  const handleSendPhoneOtp = async (req: Request, res: Response) => {
    try {
      const authUser = resolveOptionalUser(req);
      const rawPhone = String(req.body.phoneNumber || '').trim();
      const phoneNumber = normalizePhoneNumber(rawPhone);
      const purpose = String(req.body.purpose || (authUser ? 'PROFILE_VERIFY' : 'REGISTER')).trim().toUpperCase();
      const language: SupportedLanguage =
        req.body.language === 'te' || req.body.language === 'hi' ? req.body.language : 'en';

      if (!isValidPhoneNumber(phoneNumber)) {
        res.status(400).json({
          error: 'Please enter a valid mobile number with country code (e.g. +919876543210).',
          code: 'INVALID_PHONE',
        });
        return;
      }

      if (purpose === 'REGISTER') {
        const existingPhone = db
          .prepare('SELECT user_id FROM user_verifications WHERE phone_number = ? AND phone_verified = 1')
          .get(phoneNumber);
        if (existingPhone) {
          res.status(409).json({
            error: 'An account with this verified mobile number is already registered.',
            code: 'PHONE_ALREADY_REGISTERED',
          });
          return;
        }
      }

      const result = await issuePhoneOtp({
        phoneNumber,
        userId: authUser?.sub || null,
        purpose,
        language,
        ip: req.ip,
      });
      res.json(result);
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        error: err?.message || 'Failed to send mobile verification OTP.',
        code: err?.code || 'PHONE_OTP_ERROR',
      });
    }
  };

  const handleVerifyPhoneOtp = (req: Request, res: Response) => {
    try {
      const authUser = resolveOptionalUser(req);
      const phoneNumber = normalizePhoneNumber(String(req.body.phoneNumber || '').trim());
      const otp = String(req.body.otp || '').trim();
      const purpose = String(req.body.purpose || (authUser ? 'PROFILE_VERIFY' : 'REGISTER')).trim().toUpperCase();

      const verified = verifyPhoneOtpCode({
        phoneNumber,
        otp,
        purpose,
        userId: authUser?.sub || null,
      });
      checkpointDatabase('PASSIVE');
      const updatedUser = authUser
        ? sanitizeUserRow(db.prepare('SELECT * FROM users WHERE id = ?').get(authUser.sub))
        : null;
      res.json({ ...verified, user: updatedUser });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        error: err?.message || 'Mobile OTP verification failed.',
        code: err?.code || 'PHONE_OTP_VERIFY_FAILED',
      });
    }
  };

  app.post('/api/auth/send-phone-otp', handleSendPhoneOtp);
  app.post('/api/auth/verify-phone-otp', handleVerifyPhoneOtp);

  app.post('/api/verification/phone/send', handleSendPhoneOtp);
  app.post('/api/verification/phone/verify', handleVerifyPhoneOtp);

  app.get('/api/verification/status', requireAuth, (req: AuthenticatedRequest, res) => {
    const userRow = db.prepare('SELECT id, email, account_status FROM users WHERE id = ?').get(req.user!.sub) as any;
    const verif = db.prepare('SELECT * FROM user_verifications WHERE user_id = ?').get(req.user!.sub) as any;
    const langRow = db
      .prepare('SELECT language_code FROM user_language_preferences WHERE user_id = ?')
      .get(req.user!.sub) as { language_code?: string } | undefined;
    const providerStatus = getNotificationProviderStatus();

    res.json({
      verification: {
        userId: req.user!.sub,
        email: verif?.email || userRow?.email || req.user!.email,
        phoneNumber: verif?.phone_number || '',
        emailVerified: Boolean(verif?.email_verified),
        emailVerifiedAt: verif?.email_verified_at || '',
        phoneVerified: Boolean(verif?.phone_verified),
        phoneVerifiedAt: verif?.phone_verified_at || '',
        accountStatus: userRow?.account_status || 'ACTIVE',
        bankOwnershipStatus: verif?.bank_ownership_status || 'Unverified',
        upiIdMasked: verif?.upi_id_masked || '',
        preferredLanguage:
          langRow?.language_code === 'te' || langRow?.language_code === 'hi' ? langRow.language_code : 'en',
        smtpConfigured: providerStatus.emailConfigured,
        smsConfigured: providerStatus.smsConfigured,
      },
    });
  });

  app.get('/api/preferences/language', requireAuth, (req: AuthenticatedRequest, res) => {
    const row = db
      .prepare('SELECT language_code, updated_at FROM user_language_preferences WHERE user_id = ?')
      .get(req.user!.sub) as { language_code?: string; updated_at?: string } | undefined;
    const language = row?.language_code === 'te' || row?.language_code === 'hi' ? row.language_code : 'en';
    res.json({ language, updatedAt: row?.updated_at || '' });
  });

  app.put('/api/preferences/language', requireAuth, (req: AuthenticatedRequest, res) => {
    const lang = String(req.body.language || '').trim();
    if (!['en', 'te', 'hi'].includes(lang)) {
      res.status(400).json({ error: 'Unsupported language code. Allowed values: en, te, hi.' });
      return;
    }
    const now = new Date().toISOString();
    const exists = db.prepare('SELECT user_id FROM user_language_preferences WHERE user_id = ?').get(req.user!.sub);
    if (exists) {
      db.prepare('UPDATE user_language_preferences SET language_code = ?, updated_at = ? WHERE user_id = ?').run(
        lang,
        now,
        req.user!.sub
      );
    } else {
      db.prepare('INSERT INTO user_language_preferences (user_id, language_code, updated_at) VALUES (?, ?, ?)').run(
        req.user!.sub,
        lang,
        now
      );
    }
    res.json({ language: lang, updatedAt: now });
  });

  // ---------------- AUTH & DIGITAL IDENTITY ----------------
  app.post('/api/auth/register', async (req, res) => {
    try {
      const fullName = typeof req.body.fullName === 'string' ? req.body.fullName.trim() : '';
      const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const phoneRaw = typeof req.body.phoneNumber === 'string' ? req.body.phoneNumber.trim() : '';
      const phoneNumber = phoneRaw ? normalizePhoneNumber(phoneRaw) : '';
      const emailVerificationToken = String(req.body.emailVerificationToken || '').trim();
      const phoneVerificationToken = String(req.body.phoneVerificationToken || '').trim();
      const preferredLanguage: SupportedLanguage =
        req.body.preferredLanguage === 'te' || req.body.preferredLanguage === 'hi' ? req.body.preferredLanguage : 'en';
      const password = typeof req.body.password === 'string' ? req.body.password : '';
      const confirmPassword = typeof req.body.confirmPassword === 'string' ? req.body.confirmPassword : '';
      const requestedRole: UserRole =
        req.body.role === 'lender' ? 'lender' : req.body.role === 'auditor' ? 'auditor' : 'borrower';
      const firebaseUid = typeof req.body.firebaseUid === 'string' ? req.body.firebaseUid.trim() : '';

      if (fullName.length < 2 || fullName.length > 80) {
        res.status(400).json({ error: 'Full name must be between 2 and 80 characters.' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: 'Please provide a valid email address.' });
        return;
      }
      if (!verifyVerificationProof({ token: emailVerificationToken, expectedChannel: 'email', expectedTarget: email })) {
        res.status(400).json({
          error: 'Email verification is incomplete. Please verify the OTP sent to your email address before registering.',
          missingVerification: 'email',
        });
        return;
      }
      let isPhoneVerified = false;
      if (phoneNumber && phoneVerificationToken) {
        if (!isValidPhoneNumber(phoneNumber)) {
          res.status(400).json({
            error: 'Please provide a valid mobile number with country code (e.g. +919876543210).',
          });
          return;
        }
        if (!verifyVerificationProof({ token: phoneVerificationToken, expectedChannel: 'phone', expectedTarget: phoneNumber })) {
          res.status(400).json({
            error: 'Mobile number verification is incomplete. Please verify the OTP sent to your mobile number before registering.',
            missingVerification: 'phone',
          });
          return;
        }
        isPhoneVerified = true;
      }
      if (password.length < 6) {
        res.status(400).json({ error: 'Password must be at least 6 characters.' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'Password and Confirm Password do not match.' });
        return;
      }

      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const id = firebaseUid
        ? firebaseUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
        : `USR-${requestedRole.toUpperCase()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      const identity = await createDemoIdentity({ fullName, email, role: requestedRole });
      const createdAt = new Date().toISOString();

      // IMPORTANT: Borrower registration creates ONLY a basic authenticated account with INCOMPLETE profile and unverified KYC.
      // Never auto-populate personal/professional/financial fields or fictional sample person data!
      const initialProfileStatus = requestedRole === 'borrower' ? 'INCOMPLETE' : 'COMPLETED';
      const initialIdentityStatus = requestedRole === 'borrower' ? 'Not Started' : 'Verified';
      const initialDocStatus = requestedRole === 'borrower' ? 'Documents Pending' : 'All Required Documents Submitted';

      db.prepare(
        `INSERT INTO users (
          id, full_name, email, password_hash, role, did, wallet_address, credential_json, avatar_url,
          profile_status, identity_status, document_status, biometric_status, account_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 'Not Enabled', 'ACTIVE', ?, ?)`
      ).run(
        id,
        fullName,
        email,
        hashPassword(password),
        requestedRole,
        identity.did,
        identity.walletAddress,
        JSON.stringify(identity.credential),
        initialProfileStatus,
        initialIdentityStatus,
        initialDocStatus,
        createdAt,
        createdAt
      );

      db.prepare(
        `INSERT INTO user_verifications (
          user_id, email, phone_number, email_verified, email_verified_at,
          phone_verified, phone_verified_at, bank_ownership_status, upi_id_masked, updated_at
        ) VALUES (?, ?, ?, 1, ?, ?, ?, 'Unverified', '', ?)`
      ).run(
        id,
        email,
        isPhoneVerified ? phoneNumber : '',
        createdAt,
        isPhoneVerified ? 1 : 0,
        isPhoneVerified ? createdAt : '',
        createdAt
      );

      db.prepare(
        `INSERT INTO user_language_preferences (user_id, language_code, updated_at) VALUES (?, ?, ?)`
      ).run(id, preferredLanguage, createdAt);

      createNotification(
        id,
        'Welcome to FinTrust',
        requestedRole === 'borrower'
          ? 'Your email address is verified. Please complete your 4-step profile and digital KYC verification to apply for loans.'
          : `Your ${requestedRole === 'auditor' ? 'Auditor' : 'Lender/Admin'} role account has been provisioned and anchored on the ledger.`,
        'info'
      );
      recordLoginActivity(
        id,
        'Verified Email Registration',
        String(req.headers['user-agent'] || 'Web Browser'),
        'Success'
      );

      await appendLedgerBlock({
        loanId: 'IDENTITY-REGISTRY',
        eventType:
          requestedRole === 'lender'
            ? 'LENDER_REGISTERED'
            : requestedRole === 'auditor'
              ? 'AUDITOR_REGISTERED'
              : 'BORROWER_REGISTERED',
        actorDid: identity.did,
        payload: {
          fullName,
          role: requestedRole,
          walletAddress: identity.walletAddress,
          emailVerified: true,
          ...(phoneNumber ? { phoneMasked: maskPhoneNumber(phoneNumber) } : {}),
          profileStatus: initialProfileStatus,
        },
      });

      const token = signJwt({
        sub: id,
        email,
        fullName,
        role: requestedRole,
        did: identity.did,
        walletAddress: identity.walletAddress,
      });

      setSessionCookie(req, res, token);
      checkpointDatabase('PASSIVE');
      const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      res.status(201).json({
        token,
        user: sanitizeUserRow(row),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Registration failed.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    const rl = checkLoginRateLimit(req.ip || '', email);
    if (!rl.allowed) {
      res.status(429).json({ error: rl.message || 'Too many login attempts. Please try again later.', retryAfterSec: rl.retryAfterSec });
      return;
    }

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const captchaCheck = await verifyCaptchaSubmission({
      captchaToken: req.body.captchaToken,
      captchaAnswer: req.body.captchaAnswer,
      captchaChallengeToken: req.body.captchaChallengeToken,
      remoteIp: req.ip,
    });
    if (!captchaCheck.valid) {
      res.status(400).json({
        error: captchaCheck.reason || 'CAPTCHA verification failed. Please solve the security check and retry.',
        captchaFailed: true,
      });
      return;
    }

    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as any;
    if (!row || !verifyPassword(password, row.password_hash)) {
      recordLoginAttemptOutcome(email, false);
      if (row) {
        recordLoginActivity(row.id, 'Password Sign In', String(req.headers['user-agent'] || 'Web Browser'), 'Failed');
      }
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (row.account_status && row.account_status !== 'ACTIVE') {
      res.status(403).json({ error: `Account is currently ${row.account_status}. Please contact support.` });
      return;
    }

    const langRow = db
      .prepare('SELECT language_code FROM user_language_preferences WHERE user_id = ?')
      .get(row.id) as { language_code?: string } | undefined;
    const preferredLanguage: SupportedLanguage =
      langRow?.language_code === 'te' || langRow?.language_code === 'hi' ? langRow.language_code : 'en';

    try {
      const providerStatus = getNotificationProviderStatus();
      if (!providerStatus.emailConfigured) {
        res.status(503).json({ error: providerStatus.emailStatusMessage, code: 'EMAIL_SERVICE_NOT_CONFIGURED' });
        return;
      }

      const emailDelivery = await issueEmailOtp({
        email: row.email,
        userId: row.id,
        purpose: 'LOGIN',
        language: preferredLanguage,
        ip: req.ip,
        skipCooldown: true,
      });

      const loginChallengeToken = signLoginChallengeToken({
        userId: row.id,
        email: row.email,
        emailRequired: true,
        language: preferredLanguage,
      });

      recordLoginAttemptOutcome(email, true);
      recordLoginActivity(
        row.id,
        'Password & CAPTCHA Verified (Email Login OTP Sent)',
        String(req.headers['user-agent'] || 'Web Browser'),
        'Success'
      );

      res.json({
        otpRequired: true,
        loginChallengeToken,
        maskedEmail: maskEmailAddress(row.email),
        emailRequired: true,
        expiryMinutes: emailDelivery.expiryMinutes,
        emailDelivery,
      });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        error: err?.message || 'Unable to dispatch login verification OTP.',
        code: err?.code || 'LOGIN_OTP_ERROR',
      });
    }
  });

  app.post('/api/auth/login/resend-otp', async (req, res) => {
    const challengeToken = String(req.body.loginChallengeToken || '').trim();
    const channel = String(req.body.channel || 'email').trim().toLowerCase();
    const challenge = verifyLoginChallengeToken(challengeToken);
    if (!challenge) {
      res.status(401).json({ error: 'Login verification session expired. Please sign in again.' });
      return;
    }

    try {
      if (channel === 'email') {
        const result = await issueEmailOtp({
          email: challenge.email,
          userId: challenge.userId,
          purpose: 'LOGIN',
          language: challenge.language,
          ip: req.ip,
          skipCooldown: false,
        });
        res.json({ channel: 'email', delivery: result });
        return;
      }
      res.status(400).json({ error: 'Only email OTP verification is supported.' });
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({
        error: err?.message || 'Failed to resend login email OTP.',
        code: err?.code || 'RESEND_OTP_ERROR',
      });
    }
  });

  app.post('/api/auth/login/verify-otp', (req, res) => {
    const challengeToken = String(req.body.loginChallengeToken || '').trim();
    const emailOtp = String(req.body.emailOtp || '').trim();

    const challenge = verifyLoginChallengeToken(challengeToken);
    if (!challenge) {
      res.status(401).json({ error: 'Login verification session expired. Please enter your credentials again.' });
      return;
    }

    const rl = checkLoginRateLimit(req.ip || '', challenge.email);
    if (!rl.allowed) {
      res.status(429).json({ error: rl.message || 'Too many login attempts. Please try again later.', retryAfterSec: rl.retryAfterSec });
      return;
    }

    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(challenge.userId) as any;
    if (!row || (row.account_status && row.account_status !== 'ACTIVE')) {
      res.status(403).json({ error: 'Account is not active.' });
      return;
    }

    try {
      verifyLoginOtps({
        userId: challenge.userId,
        email: challenge.email,
        emailOtp,
      });
    } catch (err: any) {
      recordLoginAttemptOutcome(challenge.email, false);
      res.status(400).json({ error: err?.message || 'Login OTP verification failed.' });
      return;
    }

    recordLoginAttemptOutcome(challenge.email, true);
    recordLoginActivity(
      row.id,
      'Login Verified (Email OTP)',
      String(req.headers['user-agent'] || 'Web Browser'),
      'Success'
    );

    const token = signJwt({
      sub: row.id,
      email: row.email,
      fullName: row.full_name,
      role: row.role as UserRole,
      did: row.did,
      walletAddress: row.wallet_address,
    });

    setSessionCookie(req, res, token);
    res.json({
      token,
      user: sanitizeUserRow(row),
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Exchange verified Firebase ID Token (from Google Sign-In or Firebase Email Auth) for backend session
  app.post('/api/auth/firebase-exchange', async (req, res) => {
    try {
      const idToken = typeof req.body.idToken === 'string' ? req.body.idToken.trim() : '';
      const requestedRole: UserRole =
        req.body.role === 'lender' ? 'lender' : req.body.role === 'auditor' ? 'auditor' : 'borrower';
      if (!idToken || !FIREBASE_CONFIG?.apiKey) {
        res.status(400).json({ error: 'Firebase ID token is required.' });
        return;
      }

      const lookupRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_CONFIG.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
        }
      );

      if (!lookupRes.ok) {
        res.status(401).json({ error: 'Invalid Firebase authentication token.' });
        return;
      }

      const lookupJson = (await lookupRes.json()) as {
        users?: Array<{ localId: string; email?: string; displayName?: string }>;
      };
      const fbUser = lookupJson.users?.[0];
      if (!fbUser || !fbUser.email) {
        res.status(401).json({ error: 'Unable to verify Firebase account details.' });
        return;
      }

      const email = fbUser.email.toLowerCase();
      let row = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as any;

      if (!row) {
        const uid = fbUser.localId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
        const fullName = (fbUser.displayName || email.split('@')[0]).slice(0, 80);
        const identity = await createDemoIdentity({ fullName, email, role: requestedRole });
        const now = new Date().toISOString();

        db.prepare(
          `INSERT INTO users (
            id, full_name, email, password_hash, role, did, wallet_address, credential_json, avatar_url,
            profile_status, identity_status, document_status, biometric_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 'INCOMPLETE', 'Not Started', 'Documents Pending', 'Not Enabled', ?, ?)`
        ).run(
          uid,
          fullName,
          email,
          hashPassword(crypto.randomBytes(24).toString('hex')),
          requestedRole,
          identity.did,
          identity.walletAddress,
          JSON.stringify(identity.credential),
          now,
          now
        );

        createNotification(
          uid,
          'Welcome to FinTrust',
          'Signed in with Google. Please complete your 4-step profile and digital KYC verification.',
          'info'
        );
        await appendLedgerBlock({
          loanId: 'IDENTITY-REGISTRY',
          eventType: requestedRole === 'lender' ? 'LENDER_REGISTERED' : 'BORROWER_REGISTERED',
          actorDid: identity.did,
          payload: { fullName, role: requestedRole, authProvider: 'Firebase Google Auth', profileStatus: 'INCOMPLETE' },
        });
        row = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
      }

      recordLoginActivity(row.id, 'Firebase Google Auth', String(req.headers['user-agent'] || 'Web Browser'), 'Success');

      const token = signJwt({
        sub: row.id,
        email: row.email,
        fullName: row.full_name,
        role: row.role as UserRole,
        did: row.did,
        walletAddress: row.wallet_address,
      });

      setSessionCookie(req, res, token);
      res.json({ token, user: sanitizeUserRow(row) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Firebase session exchange failed.' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.sub) as any;
    if (!row) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    const user = sanitizeUserRow(row);
    const verification = verifyIdentityCredential(user.credential);
    const freshToken = signJwt({
      sub: row.id,
      email: row.email,
      fullName: row.full_name,
      role: row.role as UserRole,
      did: row.did,
      walletAddress: row.wallet_address,
    });
    res.json({ user, token: freshToken, credentialVerification: verification });
  });

  app.post('/api/identity/verify', requireAuth, (req: AuthenticatedRequest, res) => {
    const row = db.prepare('SELECT credential_json FROM users WHERE id = ?').get(req.user!.sub) as any;
    if (!row) {
      res.status(404).json({ error: 'Identity not found.' });
      return;
    }
    const credential = JSON.parse(row.credential_json);
    const verification = verifyIdentityCredential(credential);
    res.json({ credential, verification });
  });

  // ---------------- MULTI-STEP PROFILE MANAGEMENT ----------------
  app.get('/api/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.sub) as any;
    if (!userRow) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    const profileRow = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(req.user!.sub);
    const kycRow = db.prepare('SELECT * FROM identity_verifications WHERE user_id = ?').get(req.user!.sub);
    const documents = db
      .prepare('SELECT * FROM loan_documents WHERE user_id = ? ORDER BY uploaded_at DESC')
      .all(req.user!.sub);
    const notifications = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30')
      .all(req.user!.sub);
    const loginActivity = db
      .prepare('SELECT * FROM login_activity WHERE user_id = ? ORDER BY timestamp DESC LIMIT 20')
      .all(req.user!.sub);
    const sigRow = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(req.user!.sub);
    const signatureAuditEvents = db
      .prepare('SELECT * FROM signature_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 30')
      .all(req.user!.sub);
    const biometricAuditEvents = db
      .prepare('SELECT * FROM biometric_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 30')
      .all(req.user!.sub);
    const documentAuditEvents = db
      .prepare('SELECT * FROM document_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 30')
      .all(req.user!.sub);
    const passkeys = listUserPasskeys(req.user!.sub);

    const repayments = getEnrichedRepayments('WHERE r.borrower_id = ?', [req.user!.sub]);
    const repaymentSchedules = getEnrichedSchedules('WHERE s.borrower_id = ?', [req.user!.sub]);
    const paymentReceipts = db
      .prepare('SELECT * FROM payment_receipts WHERE borrower_id = ? ORDER BY generated_at DESC')
      .all(req.user!.sub);
    const providerStatus = getNotificationProviderStatus();

    res.json({
      user: sanitizeUserRow(userRow),
      profile: formatProfileRow(profileRow),
      identity: formatIdentityRow(kycRow),
      documents,
      notifications,
      loginActivity,
      signature: formatSignatureRow(sigRow),
      signatureAuditEvents,
      passkeys,
      biometricAuditEvents,
      documentAuditEvents,
      repayments,
      repaymentSchedules,
      paymentReceipts,
      providerStatus,
    });
  });

  app.put('/api/profile', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const b = req.body || {};
      const fullName = String(b.fullName || '').trim();
      const dateOfBirth = String(b.dateOfBirth || '').trim();
      const gender = String(b.gender || '').trim();
      const email = String(b.email || req.user!.email).trim().toLowerCase();
      const mobileNumber = String(b.mobileNumber || '').trim();
      const avatarDataUrl = typeof b.avatarDataUrl === 'string' ? b.avatarDataUrl.slice(0, 400000) : '';
      const nationality = String(b.nationality || '').trim();
      const address = String(b.address || '').trim();
      const city = String(b.city || '').trim();
      const state = String(b.state || '').trim();
      const postalCode = String(b.postalCode || '').trim();

      const occupation = String(b.occupation || '').trim();
      const employmentStatus = String(b.employmentStatus || '').trim();
      const companyName = String(b.companyName || '').trim();
      const incomeSource = String(b.incomeSource || '').trim();
      const workExperienceYears = Number(b.workExperienceYears ?? 0);
      const educationQualification = String(b.educationQualification || '').trim();
      const employmentType = String(b.employmentType || '').trim();

      const monthlyIncome = Number(b.monthlyIncome);
      const monthlyExpenses = Number(b.monthlyExpenses ?? 0);
      const existingLoansCount = Math.round(Number(b.existingLoansCount ?? 0));
      const existingMonthlyEmi = Number(b.existingMonthlyEmi ?? 0);
      // Authoritative backend FCCS score: never trust client-submitted repaymentHistoryScore
      const computedFccs = calculateFccsFromVerifiedRecords(req.user!.sub);
      const repaymentHistoryScore = fccsToRepaymentHistoryScore(computedFccs.score);
      const preferredLoanAmount = Number(b.preferredLoanAmount ?? 0);
      const loanPurpose = String(b.loanPurpose || '').trim();
      const confirmed = Boolean(b.confirmed);

      if (!confirmed) {
        res.status(400).json({ error: 'Please confirm that all profile details are accurate before saving.' });
        return;
      }

      if (
        fullName.length < 2 ||
        !dateOfBirth ||
        mobileNumber.length < 6 ||
        !nationality ||
        !address ||
        !city ||
        !state ||
        !postalCode ||
        !occupation ||
        !employmentStatus ||
        !companyName ||
        !incomeSource ||
        !educationQualification ||
        !['Salaried', 'Self-Employed', 'Student', 'Business Owner', 'Freelancer'].includes(employmentType) ||
        !Number.isFinite(monthlyIncome) ||
        monthlyIncome <= 0 ||
        !Number.isFinite(monthlyExpenses) ||
        monthlyExpenses < 0 ||
        !Number.isFinite(existingMonthlyEmi) ||
        existingMonthlyEmi < 0 ||
        !Number.isFinite(preferredLoanAmount) ||
        preferredLoanAmount <= 0 ||
        !loanPurpose
      ) {
        res.status(400).json({ error: 'Please complete all required personal, professional, and financial fields.' });
        return;
      }

      const now = new Date().toISOString();
      const existing = db.prepare('SELECT user_id FROM user_profiles WHERE user_id = ?').get(req.user!.sub);

      if (existing) {
        db.prepare(
          `UPDATE user_profiles SET
            full_name = ?, date_of_birth = ?, gender = ?, email = ?, mobile_number = ?, avatar_data_url = ?,
            nationality = ?, address = ?, city = ?, state = ?, postal_code = ?,
            occupation = ?, employment_status = ?, company_name = ?, income_source = ?,
            work_experience_years = ?, education_qualification = ?, employment_type = ?,
            monthly_income = ?, monthly_expenses = ?, existing_loans_count = ?, existing_monthly_emi = ?,
            repayment_history_score = ?, preferred_loan_amount = ?, loan_purpose = ?,
            completion_percent = 100, confirmed = 1, updated_at = ?
          WHERE user_id = ?`
        ).run(
          fullName,
          dateOfBirth,
          gender,
          email,
          mobileNumber,
          avatarDataUrl,
          nationality,
          address,
          city,
          state,
          postalCode,
          occupation,
          employmentStatus,
          companyName,
          incomeSource,
          Math.max(0, workExperienceYears),
          educationQualification,
          employmentType,
          monthlyIncome,
          monthlyExpenses,
          Math.max(0, existingLoansCount),
          existingMonthlyEmi,
          repaymentHistoryScore,
          preferredLoanAmount,
          loanPurpose,
          now,
          req.user!.sub
        );
      } else {
        db.prepare(
          `INSERT INTO user_profiles (
            user_id, full_name, date_of_birth, gender, email, mobile_number, avatar_data_url,
            nationality, address, city, state, postal_code,
            occupation, employment_status, company_name, income_source,
            work_experience_years, education_qualification, employment_type,
            monthly_income, monthly_expenses, existing_loans_count, existing_monthly_emi,
            repayment_history_score, preferred_loan_amount, loan_purpose,
            completion_percent, confirmed, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, 1, ?)`
        ).run(
          req.user!.sub,
          fullName,
          dateOfBirth,
          gender,
          email,
          mobileNumber,
          avatarDataUrl,
          nationality,
          address,
          city,
          state,
          postalCode,
          occupation,
          employmentStatus,
          companyName,
          incomeSource,
          Math.max(0, workExperienceYears),
          educationQualification,
          employmentType,
          monthlyIncome,
          monthlyExpenses,
          Math.max(0, existingLoansCount),
          existingMonthlyEmi,
          repaymentHistoryScore,
          preferredLoanAmount,
          loanPurpose,
          now
        );
      }

      db.prepare(
        `UPDATE users SET full_name = ?, profile_status = 'COMPLETED', avatar_url = CASE WHEN ? != '' THEN ? ELSE avatar_url END, updated_at = ? WHERE id = ?`
      ).run(fullName, avatarDataUrl, avatarDataUrl, now, req.user!.sub);

      recomputeUserDocumentStatus(req.user!.sub, loanPurpose);
      await recalculateCreditScore({
        userId: req.user!.sub,
        triggerEvent: 'PROFILE_UPDATED',
        reason: 'Verified financial and employment profile updated.',
        actorId: req.user!.sub,
        actorRole: req.user!.role,
      });
      createNotification(
        req.user!.sub,
        'Profile Completed',
        'Your 4-step profile is saved (100% completed). Next step: Complete Digital Identity & Demo KYC Verification.',
        'success'
      );

      const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.sub);
      const profileRow = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(req.user!.sub);

      res.json({
        user: sanitizeUserRow(userRow),
        profile: formatProfileRow(profileRow),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to save profile.' });
    }
  });

  app.patch('/api/profile/preferences', requireAuth, requireRole(['borrower', 'lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const profileRow = db.prepare('SELECT user_id FROM user_profiles WHERE user_id = ?').get(req.user!.sub);
    if (!profileRow) {
      res.status(400).json({ error: 'Complete your profile before updating preferences.' });
      return;
    }
    const notificationPrefs = JSON.stringify(req.body.notificationPrefs || {});
    const accountPrefs = JSON.stringify(req.body.accountPrefs || {});
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE user_profiles SET notification_prefs_json = ?, account_prefs_json = ?, updated_at = ? WHERE user_id = ?`
    ).run(notificationPrefs, accountPrefs, now, req.user!.sub);
    const updated = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(req.user!.sub);
    res.json({ profile: formatProfileRow(updated) });
  });

  app.patch('/api/notifications/:id/read', requireAuth, (req: AuthenticatedRequest, res) => {
    db.prepare('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.user!.sub);
    res.json({ ok: true });
  });

  app.patch('/api/notifications/read-all', requireAuth, (req: AuthenticatedRequest, res) => {
    db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').run(req.user!.sub);
    res.json({ ok: true });
  });

  app.get('/api/risk-advisories', requireAuth, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.sub;
    const advisories = db
      .prepare(
        `SELECT ran.*, l.requested_amount, l.status as loan_status, n.read as notif_read
         FROM risk_advisory_notifications ran
         LEFT JOIN loans l ON ran.loan_id = l.id
         LEFT JOIN notifications n ON ran.in_app_notification_id = n.id
         WHERE ran.user_id = ?
         ORDER BY ran.created_at DESC`
      )
      .all(userId) as any[];

    const assessments = db
      .prepare(`SELECT * FROM credit_risk_assessments WHERE user_id = ? ORDER BY evaluated_at DESC`)
      .all(userId) as any[];

    const unreadCount = advisories.filter((a) => !a.notif_read).length;

    res.json({
      advisories: advisories.map((a) => ({
        id: a.id,
        assessmentId: a.assessment_id,
        loanId: a.loan_id,
        userId: a.user_id,
        requestedAmount: a.requested_amount != null ? Number(a.requested_amount) : undefined,
        loanStatus: a.loan_status,
        riskCategory: a.risk_category,
        languageCode: a.language_code,
        subject: a.subject,
        messageBody: a.message_body,
        actionUrl: a.action_url,
        emailStatus: a.email_status,
        smsStatus: a.sms_status,
        inAppNotificationId: a.in_app_notification_id,
        read: Boolean(a.notif_read),
        createdAt: a.created_at,
        deliveredAt: a.delivered_at,
      })),
      assessments: assessments.map(formatCreditRiskAssessmentRow),
      unreadCount,
    });
  });

  // ---------------- DIGITAL IDENTITY & DEMO KYC ----------------
  app.get('/api/kyc', requireAuth, (req: AuthenticatedRequest, res) => {
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.sub) as any;
    const profileRow = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(req.user!.sub) as any;
    const kycRow = db.prepare('SELECT * FROM identity_verifications WHERE user_id = ?').get(req.user!.sub);
    const kycDocs = db
      .prepare(`SELECT * FROM loan_documents WHERE user_id = ? AND category = 'kyc' ORDER BY uploaded_at DESC`)
      .all(req.user!.sub);
    const sigRow = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(req.user!.sub);
    const signatureAuditEvents = db
      .prepare('SELECT * FROM signature_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 20')
      .all(req.user!.sub);
    const passkeys = listUserPasskeys(req.user!.sub);
    const biometricAuditEvents = db
      .prepare('SELECT * FROM biometric_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 20')
      .all(req.user!.sub);

    res.json({
      user: sanitizeUserRow(userRow),
      profile: formatProfileRow(profileRow),
      identity: formatIdentityRow(kycRow),
      kycDocuments: kycDocs,
      signature: formatSignatureRow(sigRow),
      signatureAuditEvents,
      passkeys,
      biometricAuditEvents,
    });
  });

  app.post('/api/kyc/details', requireAuth, requireRole(['borrower', 'lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const demoAadhaarRef = String(req.body.demoAadhaarRef || '').trim().toUpperCase();
    const demoPanRef = String(req.body.demoPanRef || '').trim().toUpperCase();
    const dateOfBirth = String(req.body.dateOfBirth || '').trim();
    const enteredName = String(req.body.enteredName || '').trim();

    if (!demoAadhaarRef.startsWith('DEMO') || demoAadhaarRef.length < 8) {
      res.status(400).json({
        error: 'Use a clearly marked mock reference starting with DEMO (e.g., DEMO-AAD-4821-9012). Never enter real Aadhaar numbers.',
      });
      return;
    }
    if (!demoPanRef.startsWith('DEMO') || demoPanRef.length < 8) {
      res.status(400).json({
        error: 'Use a fictional PAN reference starting with DEMO (e.g., DEMOP1234F). Never enter real PAN numbers.',
      });
      return;
    }
    if (!dateOfBirth) {
      res.status(400).json({ error: 'Date of birth is required.' });
      return;
    }

    const userRow = db.prepare('SELECT full_name FROM users WHERE id = ?').get(req.user!.sub) as any;
    const profileRow = db.prepare('SELECT full_name, date_of_birth FROM user_profiles WHERE user_id = ?').get(req.user!.sub) as any;
    const referenceName = (profileRow?.full_name || userRow?.full_name || '').trim().toLowerCase();
    const nameMatched = referenceName.length > 0 && enteredName.trim().toLowerCase() === referenceName;
    const dobMatched = !profileRow?.date_of_birth || profileRow.date_of_birth === dateOfBirth;

    const nameMatchStatus = nameMatched && dobMatched ? 'Matched' : 'Mismatch';
    const existingKyc = db.prepare('SELECT * FROM identity_verifications WHERE user_id = ?').get(req.user!.sub) as any;
    const hasSignature = Boolean(existingKyc?.digital_signature_verified);
    const hasKycDoc =
      (
        db
          .prepare(`SELECT COUNT(*) as cnt FROM loan_documents WHERE user_id = ? AND category = 'kyc'`)
          .get(req.user!.sub) as { cnt: number }
      ).cnt > 0;

    const identityStatus =
      nameMatchStatus === 'Matched' && hasSignature && hasKycDoc ? 'Verified' : 'Pending';

    const now = new Date().toISOString();
    if (existingKyc) {
      db.prepare(
        `UPDATE identity_verifications SET
          demo_aadhaar_ref = ?, demo_pan_ref = ?, date_of_birth = ?, name_match_status = ?, identity_status = ?, updated_at = ?
         WHERE user_id = ?`
      ).run(demoAadhaarRef, demoPanRef, dateOfBirth, nameMatchStatus, identityStatus, now, req.user!.sub);
    } else {
      db.prepare(
        `INSERT INTO identity_verifications (
          user_id, demo_aadhaar_ref, demo_pan_ref, date_of_birth, name_match_status, identity_status, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(req.user!.sub, demoAadhaarRef, demoPanRef, dateOfBirth, nameMatchStatus, identityStatus, now);
    }

    db.prepare('UPDATE users SET identity_status = ?, updated_at = ? WHERE id = ?').run(
      identityStatus,
      now,
      req.user!.sub
    );

    const kycRow = db.prepare('SELECT * FROM identity_verifications WHERE user_id = ?').get(req.user!.sub);
    res.json({
      identity: formatIdentityRow(kycRow),
      identityStatus,
      dobMatched,
      nameMatchStatus,
    });
  });

  app.post('/api/kyc/challenge', requireAuth, requireRole(['borrower', 'lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const nonce = `FINTRUST-KYC-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    const existing = db.prepare('SELECT user_id FROM identity_verifications WHERE user_id = ?').get(req.user!.sub);
    if (existing) {
      db.prepare('UPDATE identity_verifications SET challenge_nonce = ?, updated_at = ? WHERE user_id = ?').run(
        nonce,
        now,
        req.user!.sub
      );
    } else {
      db.prepare(
        `INSERT INTO identity_verifications (user_id, challenge_nonce, identity_status, updated_at)
         VALUES (?, ?, 'Pending', ?)`
      ).run(req.user!.sub, nonce, now);
    }
    res.json({
      challenge: nonce,
      did: req.user!.did,
      issuedAt: now,
    });
  });

  app.post('/api/kyc/sign-confirm', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    const kycRow = db.prepare('SELECT * FROM identity_verifications WHERE user_id = ?').get(req.user!.sub) as any;
    const challenge = kycRow?.challenge_nonce || `FINTRUST-KYC-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    const consentAccepted = req.body?.consentAccepted !== false;
    if (!consentAccepted) {
      res.status(400).json({ error: 'Explicit KYC challenge confirmation consent is required.' });
      return;
    }
    const now = new Date().toISOString();

    // Server-side SHA-256 audit attestation linking this challenge nonce + timestamp + user DID
    // (clearly labeled as a challenge attestation digest, not a user-held private key signature)
    const challengeAttestationHex = `sha256:${crypto
      .createHash('sha256')
      .update(`${challenge}|${req.user!.sub}|${req.user!.did}|${now}`)
      .digest('hex')}`;

    const hasKycDoc =
      (
        db
          .prepare(`SELECT COUNT(*) as cnt FROM loan_documents WHERE user_id = ? AND category = 'kyc' AND status != 'Rejected'`)
          .get(req.user!.sub) as { cnt: number }
      ).cnt > 0;
    const hasDemoRefs = Boolean(kycRow?.demo_aadhaar_ref && kycRow?.demo_pan_ref && kycRow?.name_match_status === 'Matched');
    const nextIdentityStatus = hasDemoRefs && hasKycDoc ? 'Verified' : 'Pending';

    if (kycRow) {
      db.prepare(
        `UPDATE identity_verifications SET
          digital_signature_verified = 1, signature_hex = ?, credential_timestamp = ?, identity_status = ?, updated_at = ?
         WHERE user_id = ?`
      ).run(challengeAttestationHex, now, nextIdentityStatus, now, req.user!.sub);
    } else {
      db.prepare(
        `INSERT INTO identity_verifications (
          user_id, challenge_nonce, digital_signature_verified, signature_hex, credential_timestamp, identity_status, updated_at
        ) VALUES (?, ?, 1, ?, ?, ?, ?)`
      ).run(req.user!.sub, challenge, challengeAttestationHex, now, nextIdentityStatus, now);
    }

    db.prepare('UPDATE users SET identity_status = ?, updated_at = ? WHERE id = ?').run(
      nextIdentityStatus,
      now,
      req.user!.sub
    );

    if (nextIdentityStatus === 'Verified') {
      createNotification(
        req.user!.sub,
        'Digital Identity Verified',
        'Your simulated Demo KYC and challenge confirmation are complete.',
        'success'
      );
    }

    const updated = db.prepare('SELECT * FROM identity_verifications WHERE user_id = ?').get(req.user!.sub);
    res.json({ identity: formatIdentityRow(updated), identityStatus: nextIdentityStatus });
  });

  // ---------------- DIGITAL SIGNATURE UPLOAD & CRYPTOGRAPHIC E-SIGN ----------------
  app.get('/api/signatures/me', requireAuth, (req: AuthenticatedRequest, res) => {
    const sigRow = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(req.user!.sub);
    const auditEvents = db
      .prepare('SELECT * FROM signature_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 30')
      .all(req.user!.sub);
    res.json({
      signature: formatSignatureRow(sigRow),
      auditEvents,
    });
  });

  app.post('/api/signatures/upload', requireAuth, requireRole(['borrower', 'lender', 'admin']), (req: AuthenticatedRequest, res) => {
    try {
      const rawName = String(req.body.fileName || 'signature.png').trim();
      const mimeType = String(req.body.mimeType || '').trim().toLowerCase();
      const base64Data = String(req.body.base64Data || '').trim();
      const renderedPngBase64 = typeof req.body.renderedPngBase64 === 'string' ? req.body.renderedPngBase64.trim() : '';

      if (!['image/png', 'image/jpeg', 'image/jpg', 'application/pdf'].includes(mimeType)) {
        res.status(400).json({ error: 'Signature must be a PNG, JPG, JPEG, or PDF file.' });
        return;
      }
      if (!base64Data) {
        res.status(400).json({ error: 'Signature file content is required.' });
        return;
      }

      const rawBuffer = Buffer.from(base64Data.replace(/^data:[^;]+;base64,/, ''), 'base64');
      if (rawBuffer.length === 0 || rawBuffer.length > 4 * 1024 * 1024) {
        res.status(400).json({ error: 'Signature file size must be between 1 byte and 4 MB.' });
        return;
      }
      if (!detectFileMagic(rawBuffer, mimeType)) {
        res.status(400).json({ error: 'Signature file bytes do not match the declared PNG, JPG, or PDF format.' });
        return;
      }

      let renderBuffer: Buffer;
      if (mimeType === 'application/pdf') {
        if (!renderedPngBase64) {
          res.status(400).json({
            error: 'Please select or crop the signature region from the PDF preview before saving.',
            requiresPdfCrop: true,
          });
          return;
        }
        renderBuffer = Buffer.from(renderedPngBase64.replace(/^data:image\/png;base64,/, ''), 'base64');
        if (!detectFileMagic(renderBuffer, 'image/png') || renderBuffer.length < 100) {
          res.status(400).json({ error: 'Extracted PDF signature crop must be a valid PNG image.' });
          return;
        }
      } else {
        renderBuffer = rawBuffer;
      }

      const existing = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(req.user!.sub) as any;
      const sigId = existing?.id || `SIG-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const safeFileName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'signature.png';
      const rawExt = mimeType === 'application/pdf' ? '.pdf' : mimeType === 'image/png' ? '.png' : '.jpg';
      const renderExt = mimeType === 'image/jpeg' || mimeType === 'image/jpg' ? '.jpg' : '.png';

      const storagePath = path.resolve(USER_SIGNATURES_DIR, `${sigId}${rawExt}`);
      const renderImagePath = path.resolve(USER_SIGNATURES_DIR, `${sigId}-render${renderExt}`);
      if (
        !storagePath.startsWith(USER_SIGNATURES_DIR + path.sep) ||
        !renderImagePath.startsWith(USER_SIGNATURES_DIR + path.sep)
      ) {
        res.status(400).json({ error: 'Invalid signature storage path.' });
        return;
      }

      fs.writeFileSync(storagePath, rawBuffer);
      fs.writeFileSync(renderImagePath, renderBuffer);

      const sha256Hex = crypto.createHash('sha256').update(renderBuffer).digest('hex');
      const now = new Date().toISOString();

      if (existing) {
        db.prepare(
          `UPDATE user_signatures SET
            file_name = ?, mime_type = ?, storage_path = ?, render_image_path = ?, sha256_hex = ?,
            status = 'Uploaded', consent_confirmed = 0, consent_timestamp = '', consent_statement = '',
            integrity_seal_hex = '', signature_digest_hex = '', uploaded_at = ?, verified_at = ''
           WHERE user_id = ?`
        ).run(safeFileName, mimeType, storagePath, renderImagePath, sha256Hex, now, req.user!.sub);
      } else {
        db.prepare(
          `INSERT INTO user_signatures (
            id, user_id, file_name, mime_type, storage_path, render_image_path, sha256_hex,
            status, consent_confirmed, uploaded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Uploaded', 0, ?)`
        ).run(sigId, req.user!.sub, safeFileName, mimeType, storagePath, renderImagePath, sha256Hex, now);
      }

      db.prepare(`UPDATE users SET signature_status = 'Uploaded', updated_at = ? WHERE id = ?`).run(now, req.user!.sub);

      recordSignatureAudit({
        userId: req.user!.sub,
        signatureId: sigId,
        action: existing ? 'SIGNATURE_REPLACED' : 'SIGNATURE_UPLOADED',
        details: `Uploaded ${safeFileName} (${mimeType}, image_sha256=${sha256Hex.slice(0, 16)}...). Awaiting explicit signer consent confirmation.`,
        actorId: req.user!.sub,
      });

      const saved = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(req.user!.sub);
      const auditEvents = db
        .prepare('SELECT * FROM signature_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 30')
        .all(req.user!.sub);

      checkpointDatabase('PASSIVE');
      res.status(201).json({
        signature: formatSignatureRow(saved),
        signatureStatus: 'Uploaded',
        auditEvents,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Signature upload failed.' });
    }
  });

  app.post('/api/signatures/verify', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const consentConfirmed = Boolean(req.body.consentConfirmed);
      const statement = String(
        req.body.statement || 'I confirm this uploaded signature image belongs to me and I consent to attach it to my FinTrust loan confirmation documents.'
      )
        .trim()
        .slice(0, 300);

      if (!consentConfirmed) {
        res.status(400).json({
          error: 'Explicit signer consent is required before confirming this signature for loan agreements.',
        });
        return;
      }

      const sigRow = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(req.user!.sub) as any;
      if (!sigRow) {
        res.status(404).json({ error: 'No uploaded signature found. Please upload your PNG, JPG, or PDF signature first.' });
        return;
      }

      const resolvedRender = path.resolve(sigRow.render_image_path);
      if (!resolvedRender.startsWith(USER_SIGNATURES_DIR + path.sep) || !fs.existsSync(resolvedRender)) {
        res.status(404).json({ error: 'Signature image file is missing on disk. Please re-upload your signature.' });
        return;
      }

      const diskBytes = fs.readFileSync(resolvedRender);
      const computedSha = crypto.createHash('sha256').update(diskBytes).digest('hex');
      if (computedSha !== sigRow.sha256_hex) {
        recordSignatureAudit({
          userId: req.user!.sub,
          signatureId: sigRow.id,
          action: 'SIGNATURE_INTEGRITY_FAILED',
          details: 'Stored signature file SHA-256 mismatch detected.',
          actorId: req.user!.sub,
        });
        res.status(409).json({ error: 'Signature integrity check failed. Please re-upload your signature.' });
        return;
      }

      const now = new Date().toISOString();
      // Deterministic SHA-256 document-integrity seal binding the uploaded image hash + consent statement + timestamp.
      // Explicitly NOT claimed as a borrower private-key signature.
      const integritySealHex = `sha256:${crypto
        .createHash('sha256')
        .update(`${sigRow.id}|${req.user!.sub}|${computedSha}|${now}|${statement}`)
        .digest('hex')}`;

      db.prepare(
        `UPDATE user_signatures SET
          status = 'Verified', consent_confirmed = 1, consent_timestamp = ?, consent_statement = ?,
          integrity_seal_hex = ?, signature_digest_hex = ?, verified_at = ?
         WHERE user_id = ?`
      ).run(now, statement, integritySealHex, integritySealHex, now, req.user!.sub);

      db.prepare(`UPDATE users SET signature_status = 'Verified', updated_at = ? WHERE id = ?`).run(now, req.user!.sub);

      recordSignatureAudit({
        userId: req.user!.sub,
        signatureId: sigRow.id,
        action: 'SIGNATURE_CONSENT_VERIFIED',
        details: `Explicit signer consent recorded and image SHA-256 verified (${computedSha.slice(0, 16)}...). Integrity seal=${integritySealHex.slice(0, 22)}...`,
        actorId: req.user!.sub,
      });

      await appendLedgerBlock({
        loanId: 'IDENTITY-REGISTRY',
        eventType: 'SIGNATURE_CONSENT_RECORDED' as any,
        actorDid: req.user!.did,
        payload: {
          signatureId: sigRow.id,
          imageSha256: computedSha,
          integritySealHex,
          consentConfirmed: true,
          consentTimestamp: now,
        },
      });

      const updated = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(req.user!.sub);
      const auditEvents = db
        .prepare('SELECT * FROM signature_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 30')
        .all(req.user!.sub);

      checkpointDatabase('PASSIVE');
      res.json({
        signature: formatSignatureRow(updated),
        signatureStatus: 'Verified',
        auditEvents,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Signature consent confirmation failed.' });
    }
  });

  app.get('/api/signatures/file/:userId', requireAuth, (req: AuthenticatedRequest, res) => {
    const targetUserId = String(req.params.userId || '').trim();
    if (req.user!.role === 'borrower' && req.user!.sub !== targetUserId) {
      res.status(403).json({ error: 'Forbidden: borrowers can only view their own signature.' });
      return;
    }

    const sigRow = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(targetUserId) as any;
    if (!sigRow) {
      res.status(404).json({ error: 'Signature not uploaded for this user.' });
      return;
    }

    const useRaw = req.query.raw === '1';
    const filePath = path.resolve(useRaw ? sigRow.storage_path : sigRow.render_image_path);
    if (!filePath.startsWith(USER_SIGNATURES_DIR + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Signature file missing on disk.' });
      return;
    }

    const contentType = useRaw
      ? sigRow.mime_type
      : sigRow.render_image_path.endsWith('.jpg')
        ? 'image/jpeg'
        : 'image/png';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store');
    res.send(fs.readFileSync(filePath));
  });

  app.post('/api/signatures/:userId/admin-verify', requireAuth, requireRole(['lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const targetUserId = String(req.params.userId || '').trim();
    const action = req.body.status === 'Uploaded' ? 'Uploaded' : 'Verified';
    const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 240) : '';
    const sigRow = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(targetUserId) as any;
    if (!sigRow) {
      res.status(404).json({ error: 'Borrower signature has not been uploaded yet.' });
      return;
    }
    const resolvedRender = path.resolve(sigRow.render_image_path);
    if (!resolvedRender.startsWith(USER_SIGNATURES_DIR + path.sep) || !fs.existsSync(resolvedRender)) {
      res.status(404).json({ error: 'Signature file is missing on disk.' });
      return;
    }
    const diskBytes = fs.readFileSync(resolvedRender);
    const computedSha = crypto.createHash('sha256').update(diskBytes).digest('hex');
    if (computedSha !== sigRow.sha256_hex) {
      res.status(409).json({ error: 'Signature SHA-256 mismatch detected; cannot mark verified.' });
      return;
    }

    const now = new Date().toISOString();
    const sealHex =
      sigRow.integrity_seal_hex ||
      `sha256:${crypto
        .createHash('sha256')
        .update(`${sigRow.id}|${targetUserId}|${computedSha}|${now}|LENDER_ADMIN_REVIEW`)
        .digest('hex')}`;

    db.prepare(
      `UPDATE user_signatures SET status = ?, verified_at = ?, integrity_seal_hex = ?, signature_digest_hex = ? WHERE user_id = ?`
    ).run(action, action === 'Verified' ? now : '', sealHex, sealHex, targetUserId);
    db.prepare(`UPDATE users SET signature_status = ?, updated_at = ? WHERE id = ?`).run(action, now, targetUserId);

    recordSignatureAudit({
      userId: targetUserId,
      signatureId: sigRow.id,
      action: action === 'Verified' ? 'LENDER_SIGNATURE_VERIFIED' : 'LENDER_SIGNATURE_REOPENED',
      details: note || `Lender/Admin (${req.user!.fullName}) marked signature as ${action} after SHA-256 inspection.`,
      actorId: req.user!.sub,
    });

    createNotification(
      targetUserId,
      action === 'Verified' ? 'Borrower Signature Verified' : 'Signature Review Updated',
      note || `Lender/Admin ${req.user!.fullName} set your signature verification status to ${action}.`,
      action === 'Verified' ? 'success' : 'info'
    );

    const updated = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(targetUserId);
    res.json({ signature: formatSignatureRow(updated) });
  });

  // ---------------- REAL WEBAUTHN / FIDO2 BIOMETRIC PASSKEY AUTH ----------------
  app.post('/api/webauthn/register/options', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const userRow = db.prepare('SELECT id, email, full_name FROM users WHERE id = ?').get(req.user!.sub) as any;
      if (!userRow) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      const result = await createRegistrationChallenge(req, {
        id: userRow.id,
        email: userRow.email,
        fullName: userRow.full_name,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Unable to generate WebAuthn registration challenge.' });
    }
  });

  app.post('/api/webauthn/register/verify', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const userRow = db.prepare('SELECT id, email, full_name FROM users WHERE id = ?').get(req.user!.sub) as any;
      if (!userRow) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      const result = await completeRegistrationVerification({
        user: { id: userRow.id, email: userRow.email, fullName: userRow.full_name },
        response: req.body.response,
        challengeId: typeof req.body.challengeId === 'string' ? req.body.challengeId : undefined,
        consentAccepted: Boolean(req.body.consentAccepted),
        deviceLabel: typeof req.body.deviceLabel === 'string' ? req.body.deviceLabel : undefined,
      });

      createNotification(
        userRow.id,
        'Biometric Passkey Registered',
        'FIDO2 WebAuthn public-key credential enrolled. Only your public key is stored—no raw biometric data is collected.',
        'success'
      );

      res.status(201).json({
        ...result,
        biometricStatus: 'Enabled',
        passkeys: listUserPasskeys(userRow.id),
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Passkey registration verification failed.' });
    }
  });

  app.post('/api/webauthn/auth/options', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await createAuthenticationChallenge({
        req,
        userId: req.user!.sub,
        purpose: 'auth',
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Unable to generate biometric verification challenge.' });
    }
  });

  app.post('/api/webauthn/auth/verify', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await completeAuthenticationVerification({
        response: req.body.response,
        challengeId: typeof req.body.challengeId === 'string' ? req.body.challengeId : undefined,
        expectedUserId: req.user!.sub,
        purpose: 'auth',
      });
      res.json(result);
    } catch (err: any) {
      res.status(401).json({ verified: false, error: err?.message || 'Biometric verification failed.' });
    }
  });

  app.post('/api/webauthn/login/options', async (req, res) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : undefined;
      const result = await createAuthenticationChallenge({
        req,
        email: email || undefined,
        purpose: 'login',
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Unable to prepare passkey sign-in challenge.' });
    }
  });

  app.post('/api/webauthn/login/verify', async (req, res) => {
    try {
      const result = await completeAuthenticationVerification({
        response: req.body.response,
        challengeId: typeof req.body.challengeId === 'string' ? req.body.challengeId : undefined,
        purpose: 'login',
      });

      const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(result.userId) as any;
      if (!userRow) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      if (userRow.account_status && userRow.account_status !== 'ACTIVE') {
        res.status(403).json({ error: `Account is currently ${userRow.account_status}. Please contact support.` });
        return;
      }

      const token = signJwt({
        sub: userRow.id,
        email: userRow.email,
        fullName: userRow.full_name,
        role: userRow.role as UserRole,
        did: userRow.did,
        walletAddress: userRow.wallet_address,
      });

      setSessionCookie(req, res, token);
      res.json({
        verified: true,
        token,
        user: sanitizeUserRow(userRow),
        credentialId: result.credentialId,
      });
    } catch (err: any) {
      res.status(401).json({ verified: false, error: err?.message || 'Passkey sign-in verification failed.' });
    }
  });

  app.post('/api/webauthn/audit-client-event', requireAuth, requireRole(['borrower', 'lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const eventType = String(req.body.eventType || 'CLIENT_EVENT').trim().slice(0, 60);
    const details = String(req.body.details || 'Client biometric prompt cancelled or failed.').trim().slice(0, 260);
    recordBiometricAudit({
      userId: req.user!.sub,
      eventType,
      details,
    });
    res.json({ ok: true });
  });

  app.get('/api/webauthn/credentials', requireAuth, (req: AuthenticatedRequest, res) => {
    const passkeys = listUserPasskeys(req.user!.sub);
    const auditEvents = db
      .prepare('SELECT * FROM biometric_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 30')
      .all(req.user!.sub);
    res.json({ passkeys, auditEvents });
  });

  app.delete('/api/webauthn/credentials/:id', requireAuth, requireRole(['borrower', 'lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const credentialId = String(req.params.id || '').trim();
    const ok = revokeUserPasskey(req.user!.sub, credentialId);
    if (!ok) {
      res.status(404).json({ error: 'Passkey credential not found for this account.' });
      return;
    }
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.sub);
    res.json({
      ok: true,
      passkeys: listUserPasskeys(req.user!.sub),
      user: sanitizeUserRow(userRow),
    });
  });

  // Explicit Alternative Device Passcode MFA fallback (only for fallback when hardware WebAuthn unavailable)
  app.post('/api/kyc/biometric', requireAuth, requireRole(['borrower', 'lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const method = req.body.method === 'alternative-pin' ? 'alternative-pin' : 'webauthn';
    if (method !== 'alternative-pin') {
      res.status(400).json({
        error: 'WebAuthn passkeys must be registered via cryptographic challenge verification (/api/webauthn/register/verify).',
      });
      return;
    }

    const passcode = String(req.body.passcode || '').trim();
    if (!/^\d{6}$/.test(passcode)) {
      res.status(400).json({ error: 'Backup MFA passcode must be exactly 6 numeric digits.' });
      return;
    }

    const now = new Date().toISOString();
    const pinHash = hashPassword(passcode);
    const credLabel = `ALT-MFA-${crypto.randomUUID().slice(0, 8)}`;
    const deviceStatus = 'Backup 6-Digit Passcode MFA Active';
    const existing = db.prepare('SELECT user_id FROM identity_verifications WHERE user_id = ?').get(req.user!.sub);

    if (existing) {
      db.prepare(
        `UPDATE identity_verifications SET
          biometric_enabled = 1,
          biometric_credential_id = COALESCE(NULLIF(biometric_credential_id, ''), ?),
          biometric_device_status = ?,
          alternative_pin_verified = 1,
          alternative_pin_hash = ?,
          updated_at = ?
         WHERE user_id = ?`
      ).run(credLabel, deviceStatus, pinHash, now, req.user!.sub);
    } else {
      db.prepare(
        `INSERT INTO identity_verifications (
          user_id, identity_status, biometric_enabled, biometric_credential_id, biometric_device_status,
          alternative_pin_verified, alternative_pin_hash, updated_at
        ) VALUES (?, 'Not Started', 1, ?, ?, 1, ?, ?)`
      ).run(req.user!.sub, credLabel, deviceStatus, pinHash, now);
    }

    db.prepare(`UPDATE users SET biometric_status = 'Enabled', updated_at = ? WHERE id = ?`).run(now, req.user!.sub);
    recordBiometricAudit({
      userId: req.user!.sub,
      credentialId: credLabel,
      eventType: 'BACKUP_PIN_ENABLED',
      details: 'Salted 6-digit backup passcode MFA configured as fallback when hardware WebAuthn is unavailable.',
    });
    recordLoginActivity(req.user!.sub, 'Backup Passcode MFA Setup', deviceStatus, 'Success');

    const updated = db.prepare('SELECT * FROM identity_verifications WHERE user_id = ?').get(req.user!.sub);
    res.json({ identity: formatIdentityRow(updated), biometricStatus: 'Enabled' });
  });

  app.post('/api/kyc/biometric/verify-pin', requireAuth, requireRole(['borrower', 'lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const passcode = String(req.body.passcode || '').trim();
    const kycRow = db.prepare('SELECT alternative_pin_hash FROM identity_verifications WHERE user_id = ?').get(req.user!.sub) as any;
    if (!kycRow?.alternative_pin_hash) {
      res.status(400).json({ verified: false, error: 'No backup passcode has been configured for this account.' });
      return;
    }
    const ok = verifyPassword(passcode, kycRow.alternative_pin_hash);
    recordBiometricAudit({
      userId: req.user!.sub,
      eventType: ok ? 'BACKUP_PIN_VERIFIED' : 'BACKUP_PIN_FAILED',
      details: ok ? 'Backup 6-digit MFA passcode verified.' : 'Invalid backup 6-digit MFA passcode entered.',
    });
    if (!ok) {
      res.status(401).json({ verified: false, error: 'Incorrect backup MFA passcode.' });
      return;
    }
    res.json({ verified: true, verifiedAt: new Date().toISOString() });
  });

  // ---------------- MANDATORY DOCUMENT VERIFICATION & AI CLASSIFICATION ----------------
  app.get('/api/documents/requirements', requireAuth, (req: AuthenticatedRequest, res) => {
    const profileRow = db.prepare('SELECT employment_type, loan_purpose FROM user_profiles WHERE user_id = ?').get(req.user!.sub) as any;
    const employmentType = String(req.query.employmentType || profileRow?.employment_type || 'Salaried');
    const purpose = String(req.query.purpose || profileRow?.loan_purpose || '');
    const specs = getRequiredDocumentsForBorrower(employmentType, purpose);
    const docs = db
      .prepare(`SELECT * FROM loan_documents WHERE user_id = ? ORDER BY uploaded_at DESC`)
      .all(req.user!.sub) as any[];

    const loanDocs = docs.filter((d) => d.category === 'loan');
    const acceptedKeys = new Set(loanDocs.filter((d) => d.status !== 'Rejected').map((d) => d.doc_key));
    const completedCount = specs.filter((s) => acceptedKeys.has(s.docKey)).length;
    const completionPercent = specs.length > 0 ? Math.round((completedCount / specs.length) * 100) : 0;

    res.json({
      employmentType,
      purpose,
      requirements: specs.map((spec) => {
        const match = loanDocs.find((d) => d.doc_key === spec.docKey);
        return {
          ...spec,
          status: match ? match.status : 'Not Uploaded',
          document: match || null,
        };
      }),
      allUploaded: completedCount === specs.length,
      completionPercent,
      allDocuments: docs,
    });
  });

  app.post('/api/documents/upload', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const category = req.body.category === 'kyc' ? 'kyc' : 'loan';
      const docKey = String(req.body.docKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
      const docType = String(req.body.docType || '').trim();
      const rawName = String(req.body.fileName || 'sample-document.pdf').trim();
      const mimeType = String(req.body.mimeType || 'application/pdf').trim().toLowerCase();
      const base64Data = String(req.body.base64Data || '').trim();
      const explicitLoanId = typeof req.body.loanId === 'string' && req.body.loanId.trim() ? req.body.loanId.trim() : null;

      if (!docKey || !docType || !base64Data) {
        res.status(400).json({ error: 'Document key, type, and file contents are required.' });
        return;
      }

      if (!['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'].includes(mimeType)) {
        res.status(400).json({ error: 'Only PDF, JPG, JPEG, or PNG files are supported.' });
        return;
      }

      const safeFileName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_') || `${docKey}.pdf`;
      if (!validateExtensionMatchesMime(safeFileName, mimeType)) {
        res.status(400).json({
          error: `File extension of "${safeFileName}" does not match declared MIME type "${mimeType}".`,
        });
        return;
      }

      const cleanedBase64 = base64Data.replace(/^data:[^;]+;base64,/, '');
      const buffer = Buffer.from(cleanedBase64, 'base64');
      if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
        res.status(400).json({ error: 'File size must be between 1 byte and 5 MB.' });
        return;
      }

      if (!detectFileMagic(buffer, mimeType)) {
        res.status(400).json({ error: 'File header bytes do not match the declared PDF/JPG/PNG format.' });
        return;
      }

      // Resolve authoritative required document category (never trust filename)
      const profileRow = db
        .prepare('SELECT employment_type, loan_purpose FROM user_profiles WHERE user_id = ?')
        .get(req.user!.sub) as any;
      const specs = getRequiredDocumentsForBorrower(
        profileRow?.employment_type || 'Salaried',
        profileRow?.loan_purpose || ''
      );
      const matchedSpec = specs.find((s) => s.docKey === docKey);
      const requiredCategory =
        typeof req.body.requiredCategory === 'string' && req.body.requiredCategory.trim()
          ? req.body.requiredCategory.trim()
          : matchedSpec?.classifierCategory ||
            (category === 'kyc' ? 'KYC Identity Demo Document' : docType);

      // Run local PDF.js text extraction / Ghostscript + Tesseract OCR & ML classification
      const classification = await classifyUploadedDocument({
        buffer,
        mimeType,
        fileName: safeFileName,
        requiredCategory,
        docKey,
      });

      const docId = `DOC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const storagePath = path.resolve(USER_DOCS_DIR, `${docId}.bin`);
      if (!storagePath.startsWith(USER_DOCS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid file storage path.' });
        return;
      }
      fs.writeFileSync(storagePath, buffer);

      const sha256Hex = crypto.createHash('sha256').update(buffer).digest('hex');
      let ipfsCid: string | null = null;
      if (mimeType === 'application/pdf' && classification.status !== 'Rejected') {
        const ipfsRes = await storeToIpfs(buffer, safeFileName);
        ipfsCid = ipfsRes.cid;
      }

      const now = new Date().toISOString();
      const existing = db
        .prepare('SELECT * FROM loan_documents WHERE user_id = ? AND category = ? AND doc_key = ?')
        .get(req.user!.sub, category, docKey) as any;

      const resolvedLoanId =
        explicitLoanId ||
        existing?.loan_id ||
        (category === 'loan'
          ? ((
              db
                .prepare(`SELECT id FROM loans WHERE borrower_id = ? ORDER BY created_at DESC LIMIT 1`)
                .get(req.user!.sub) as any
            )?.id ?? null)
          : null);

      const verifiedAt = classification.status === 'Verified' ? now : '';
      const reviewStatus =
        classification.status === 'Verified'
          ? 'Verified'
          : classification.status === 'Rejected'
            ? 'Rejected'
            : 'Under Review';

      if (existing) {
        db.prepare(
          `UPDATE loan_documents SET
            loan_id = ?, file_name = ?, mime_type = ?, size_bytes = ?, status = ?, review_status = ?,
            required_category = ?, detected_category = ?, ocr_status = ?, ocr_text_preview = ?,
            ai_confidence = ?, classification_result = ?, rejection_reason = ?, analysis_summary = ?, verified_at = ?,
            reupload_count = reupload_count + 1, sha256_hex = ?, ipfs_cid = ?, storage_path = ?, uploaded_at = ?
           WHERE id = ?`
        ).run(
          resolvedLoanId,
          safeFileName,
          mimeType,
          buffer.length,
          classification.status,
          reviewStatus,
          classification.requiredCategory,
          classification.detectedCategory,
          classification.ocrStatus,
          classification.ocrTextPreview,
          classification.aiConfidence,
          classification.classificationResult,
          classification.rejectionReason,
          classification.analysisSummary,
          verifiedAt,
          sha256Hex,
          ipfsCid,
          storagePath,
          now,
          existing.id
        );
      } else {
        db.prepare(
          `INSERT INTO loan_documents (
            id, user_id, loan_id, category, doc_key, doc_type, file_name, mime_type, size_bytes,
            status, review_status, required_category, detected_category, ocr_status, ocr_text_preview,
            ai_confidence, classification_result, rejection_reason, analysis_summary, sha256_hex, ipfs_cid, storage_path,
            uploaded_at, verified_at, reupload_count
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
        ).run(
          docId,
          req.user!.sub,
          resolvedLoanId,
          category,
          docKey,
          docType,
          safeFileName,
          mimeType,
          buffer.length,
          classification.status,
          reviewStatus,
          classification.requiredCategory,
          classification.detectedCategory,
          classification.ocrStatus,
          classification.ocrTextPreview,
          classification.aiConfidence,
          classification.classificationResult,
          classification.rejectionReason,
          classification.analysisSummary,
          sha256Hex,
          ipfsCid,
          storagePath,
          now,
          verifiedAt
        );
      }

      const savedRowInitial = db
        .prepare('SELECT * FROM loan_documents WHERE user_id = ? AND category = ? AND doc_key = ?')
        .get(req.user!.sub, category, docKey) as any;

      const signatureVerification = await verifyDocumentSignatureForUser({
        userId: req.user!.sub,
        docId: savedRowInitial.id,
        documentBuffer: buffer,
        mimeType,
      });

      db.prepare(
        `UPDATE loan_documents SET
          signature_verification_status = ?,
          signature_match_score = ?,
          signature_verification_message = ?,
          signature_crop_path = ?,
          signature_verified_against_id = ?,
          signature_verified_at = ?
         WHERE id = ?`
      ).run(
        signatureVerification.status,
        signatureVerification.matchScore,
        signatureVerification.message,
        signatureVerification.extractedCropPath,
        signatureVerification.registeredSignatureId,
        signatureVerification.verifiedAt,
        savedRowInitial.id
      );

      recordSignatureAudit({
        userId: req.user!.sub,
        signatureId: signatureVerification.registeredSignatureId || 'NONE',
        loanId: resolvedLoanId,
        action: `DOC_SIG_${signatureVerification.status.toUpperCase().replace(/\s+/g, '_')}`,
        details: `${safeFileName}: ${signatureVerification.message}`,
        actorId: req.user!.sub,
      });

      const savedRow = db
        .prepare('SELECT * FROM loan_documents WHERE id = ?')
        .get(savedRowInitial.id) as any;

      db.prepare(
        `INSERT INTO document_audit_events (
          id, doc_id, user_id, loan_id, doc_key, required_category, detected_category,
          classification_result, ai_confidence, status, reason, file_name, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        `DAU-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        savedRow.id,
        req.user!.sub,
        resolvedLoanId,
        docKey,
        classification.requiredCategory,
        classification.detectedCategory,
        classification.classificationResult,
        classification.aiConfidence,
        classification.status,
        classification.rejectionReason || classification.analysisSummary || 'Verified by AI inspector',
        safeFileName,
        now
      );

      if (category === 'kyc') {
        const kycRow = db.prepare('SELECT * FROM identity_verifications WHERE user_id = ?').get(req.user!.sub) as any;
        if (
          classification.status === 'Verified' &&
          kycRow?.demo_aadhaar_ref &&
          kycRow?.demo_pan_ref &&
          kycRow?.name_match_status === 'Matched' &&
          kycRow?.digital_signature_verified
        ) {
          db.prepare(`UPDATE identity_verifications SET identity_status = 'Verified', updated_at = ? WHERE user_id = ?`).run(
            now,
            req.user!.sub
          );
          db.prepare(`UPDATE users SET identity_status = 'Verified', updated_at = ? WHERE id = ?`).run(now, req.user!.sub);
        }
      } else {
        recomputeUserDocumentStatus(req.user!.sub);
      }

      checkpointDatabase('PASSIVE');

      if (classification.status === 'Rejected') {
        res.status(422).json({
          accepted: false,
          error: classification.rejectionReason,
          document: savedRow,
          classification,
          signatureVerification,
        });
        return;
      }

      res.status(201).json({
        accepted: true,
        document: savedRow,
        classification,
        signatureVerification,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Document upload failed.' });
    }
  });

  app.post('/api/documents/:id/verify-signature', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const docRow = db.prepare('SELECT * FROM loan_documents WHERE id = ?').get(req.params.id) as any;
      if (!docRow) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      if (req.user!.role === 'borrower' && docRow.user_id !== req.user!.sub) {
        res.status(403).json({ error: 'You do not have permission to verify signatures on this document.' });
        return;
      }
      if (req.user!.role === 'auditor') {
        res.status(403).json({ error: 'Auditors have read-only access.' });
        return;
      }
      const resolved = path.resolve(docRow.storage_path);
      if (!resolved.startsWith(USER_DOCS_DIR + path.sep) || !fs.existsSync(resolved)) {
        res.status(404).json({ error: 'Stored document file is missing on disk.' });
        return;
      }

      // Always verify strictly against the document owner's registered signature
      const targetUserId = req.user!.role === 'borrower' ? req.user!.sub : docRow.user_id;
      const documentBuffer = fs.readFileSync(resolved);
      const signatureVerification = await verifyDocumentSignatureForUser({
        userId: targetUserId,
        docId: docRow.id,
        documentBuffer,
        mimeType: docRow.mime_type,
      });

      db.prepare(
        `UPDATE loan_documents SET
          signature_verification_status = ?,
          signature_match_score = ?,
          signature_verification_message = ?,
          signature_crop_path = ?,
          signature_verified_against_id = ?,
          signature_verified_at = ?
         WHERE id = ?`
      ).run(
        signatureVerification.status,
        signatureVerification.matchScore,
        signatureVerification.message,
        signatureVerification.extractedCropPath,
        signatureVerification.registeredSignatureId,
        signatureVerification.verifiedAt,
        docRow.id
      );

      recordSignatureAudit({
        userId: targetUserId,
        signatureId: signatureVerification.registeredSignatureId || 'NONE',
        loanId: docRow.loan_id ?? null,
        action: `DOC_SIG_${signatureVerification.status.toUpperCase().replace(/\s+/g, '_')}`,
        details: `${docRow.file_name}: ${signatureVerification.message}`,
        actorId: req.user!.sub,
      });

      checkpointDatabase('PASSIVE');
      const updatedDoc = db.prepare('SELECT * FROM loan_documents WHERE id = ?').get(docRow.id);
      res.json({ document: updatedDoc, signatureVerification });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Signature verification failed.' });
    }
  });

  app.get('/api/documents/:id/signature-crop', requireAuth, (req: AuthenticatedRequest, res) => {
    const docRow = db.prepare('SELECT * FROM loan_documents WHERE id = ?').get(req.params.id) as any;
    if (!docRow) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (req.user!.role === 'borrower' && docRow.user_id !== req.user!.sub) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    if (!docRow.signature_crop_path) {
      res.status(404).json({ error: 'No extracted signature preview available for this document.' });
      return;
    }
    const resolved = path.resolve(docRow.signature_crop_path);
    if (!resolved.startsWith(USER_SIGNATURES_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Extracted signature image file not found on disk.' });
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(fs.readFileSync(resolved));
  });

  app.get('/api/documents/file/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const docRow = db.prepare('SELECT * FROM loan_documents WHERE id = ?').get(req.params.id) as any;
    if (!docRow) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    if (req.user!.role === 'borrower' && docRow.user_id !== req.user!.sub) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const resolved = path.resolve(docRow.storage_path);
    if (!resolved.startsWith(USER_DOCS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Document file missing on disk.' });
      return;
    }
    res.setHeader('Content-Type', docRow.mime_type);
    res.setHeader('Content-Disposition', `inline; filename="${docRow.file_name}"`);
    res.send(fs.readFileSync(resolved));
  });

  app.post('/api/documents/:id/review', requireAuth, requireRole(['lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const status = req.body.status;
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
    if (!['Under Review', 'Verified', 'Rejected'].includes(status)) {
      res.status(400).json({ error: 'Status must be Under Review, Verified, or Rejected.' });
      return;
    }
    const docRow = db.prepare('SELECT * FROM loan_documents WHERE id = ?').get(req.params.id) as any;
    if (!docRow) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const now = new Date().toISOString();
    const rejectionReason = status === 'Rejected' ? reason || 'Rejected during manual lender review.' : '';
    const verifiedAt = status === 'Verified' ? now : '';
    db.prepare(
      'UPDATE loan_documents SET status = ?, review_status = ?, rejection_reason = ?, verified_at = ? WHERE id = ?'
    ).run(status, status, rejectionReason, verifiedAt, docRow.id);

    db.prepare(
      `INSERT INTO document_audit_events (
        id, doc_id, user_id, loan_id, doc_key, required_category, detected_category,
        classification_result, ai_confidence, status, reason, file_name, timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `DAU-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      docRow.id,
      docRow.user_id,
      docRow.loan_id ?? null,
      docRow.doc_key,
      docRow.required_category || docRow.doc_type,
      docRow.detected_category || docRow.doc_type,
      `MANUAL_${status.toUpperCase().replace(/\s+/g, '_')}`,
      docRow.ai_confidence || 1,
      status,
      reason || `Manual review marked document as ${status} by ${req.user!.fullName}.`,
      docRow.file_name,
      now
    );

    if (docRow.category === 'loan') {
      recomputeUserDocumentStatus(docRow.user_id);
    }
    res.json({ document: db.prepare('SELECT * FROM loan_documents WHERE id = ?').get(docRow.id) });
  });

  app.post('/api/documents/:id/run-ocr', requireAuth, requireRole(['lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const docRow = db.prepare('SELECT * FROM loan_documents WHERE id = ?').get(req.params.id) as any;
      if (!docRow) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      const resolved = path.resolve(docRow.storage_path);
      if (!resolved.startsWith(USER_DOCS_DIR + path.sep) || !fs.existsSync(resolved)) {
        res.status(404).json({ error: 'Stored document bytes not found on disk.' });
        return;
      }
      const buffer = fs.readFileSync(resolved);
      const classification = await classifyUploadedDocument({
        buffer,
        mimeType: docRow.mime_type,
        fileName: docRow.file_name,
        requiredCategory: docRow.required_category || docRow.doc_type,
        docKey: docRow.doc_key,
      });
      const now = new Date().toISOString();
      const verifiedAt = classification.status === 'Verified' ? now : '';
      const reviewStatus =
        classification.status === 'Verified'
          ? 'Verified'
          : classification.status === 'Rejected'
            ? 'Rejected'
            : 'Under Review';

      db.prepare(
        `UPDATE loan_documents SET
          status = ?, review_status = ?, detected_category = ?, ocr_status = ?, ocr_text_preview = ?,
          ai_confidence = ?, classification_result = ?, rejection_reason = ?, analysis_summary = ?, verified_at = ?
         WHERE id = ?`
      ).run(
        classification.status,
        reviewStatus,
        classification.detectedCategory,
        classification.ocrStatus,
        classification.ocrTextPreview,
        classification.aiConfidence,
        classification.classificationResult,
        classification.rejectionReason,
        classification.analysisSummary,
        verifiedAt,
        docRow.id
      );

      db.prepare(
        `INSERT INTO document_audit_events (
          id, doc_id, user_id, loan_id, doc_key, required_category, detected_category,
          classification_result, ai_confidence, status, reason, file_name, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        `DAU-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        docRow.id,
        docRow.user_id,
        docRow.loan_id ?? null,
        docRow.doc_key,
        classification.requiredCategory,
        classification.detectedCategory,
        classification.classificationResult,
        classification.aiConfidence,
        classification.status,
        classification.rejectionReason || classification.analysisSummary || `Lender OCR scan triggered by ${req.user!.fullName}`,
        docRow.file_name,
        now
      );

      if (docRow.category === 'loan') {
        recomputeUserDocumentStatus(docRow.user_id);
      }
      res.json({
        document: db.prepare('SELECT * FROM loan_documents WHERE id = ?').get(docRow.id),
        classification,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'OCR classification re-run failed.' });
    }
  });

  // Synthetic sample PDF generator for hackathon upload testing (distinct structured demo templates)
  app.get('/api/documents/sample-pdf/:docKey', requireAuth, (req: AuthenticatedRequest, res) => {
    const docKey = String(req.params.docKey || 'sample').replace(/[^a-zA-Z0-9_-]/g, '');
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="synthetic-${docKey}.pdf"`);
    doc.pipe(res);

    const nowIso = new Date().toISOString();
    doc.rect(0, 0, doc.page.width, 72).fill('#0A1628');
    doc.fillColor('#FFFFFF').fontSize(15).font('Helvetica-Bold');

    if (docKey === 'identity_proof' || docKey === 'kyc_identity_sample') {
      doc.text('AADHAAR DEMO IDENTITY DOCUMENT (SYNTHETIC)', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).font('Helvetica-Bold').text('UIDAI-STYLE SYNTHETIC DEMO AADHAAR RECORD', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Holder Name: ${req.user!.fullName}`, 50, 126);
      doc.text(`Demo Aadhaar Number: DEMO-AAD-4821-9012`, 50, 146);
      doc.text(`Date of Birth: 1998-05-14  |  Gender: Verified Demo`, 50, 166);
      doc.text(`Address: 24 FinTrust Demo Enclave, Bengaluru, Karnataka 560001`, 50, 186);
      doc.text(`DID Anchor: ${req.user!.did}`, 50, 206);
    } else if (docKey === 'pan_proof') {
      doc.text('INCOME TAX DEPARTMENT - PAN DEMO CARD (SYNTHETIC)', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).font('Helvetica-Bold').text('PERMANENT ACCOUNT NUMBER (DEMO PAN CARD)', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Taxpayer Name: ${req.user!.fullName}`, 50, 126);
      doc.text(`Demo PAN Number: DEMOP1234F`, 50, 146);
      doc.text(`PAN Category: Individual Demo Taxpayer`, 50, 166);
      doc.text(`DID Anchor: ${req.user!.did}`, 50, 186);
    } else if (docKey === 'address_proof') {
      doc.text('SYNTHETIC UTILITY BILL - ADDRESS PROOF', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).font('Helvetica-Bold').text('RESIDENTIAL ELECTRICITY & ADDRESS STATEMENT (DEMO)', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Account Holder: ${req.user!.fullName}`, 50, 126);
      doc.text(`Service Address: 24 FinTrust Demo Enclave, Indiranagar, Bengaluru 560038`, 50, 146);
      doc.text(`Billing Period: Current Cycle  |  Consumer ID: DEMO-UTIL-9921`, 50, 166);
    } else if (docKey === 'bank_statement') {
      doc.text('SYNTHETIC 3-MONTH BANK STATEMENT (DEMO)', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).font('Helvetica-Bold').text('FINTRUST DEMO BANK - ACCOUNT TRANSACTION STATEMENT', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Account Name: ${req.user!.fullName}  |  Account No: DEMO-XXXX-8841`, 50, 126);
      doc.text(`Closing Balance: INR 1,85,400.00  |  Monthly Credits: INR 75,000.00`, 50, 146);
      doc.text(`Entries: Salary Credit +75,000 | Rent Debit -18,000 | Utilities -3,400`, 50, 166);
    } else if (docKey === 'student_id') {
      doc.text('SYNTHETIC UNIVERSITY STUDENT ID CARD', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).font('Helvetica-Bold').text('NATIONAL DEMO INSTITUTE OF TECHNOLOGY - STUDENT ID', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Student Name: ${req.user!.fullName}  |  Roll No: DEMO-STU-2026-041`, 50, 126);
      doc.text(`Program: B.Tech Computer Science  |  Valid Thru: 2028`, 50, 146);
    } else if (docKey === 'admission_certificate' || docKey === 'fee_structure') {
      doc.text('SYNTHETIC ADMISSION & ACADEMIC FEE DOCUMENT', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).font('Helvetica-Bold').text('UNIVERSITY ADMISSION & TUITION FEE SCHEDULE (DEMO)', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Student Name: ${req.user!.fullName}  |  Admission Ref: DEMO-ADM-7712`, 50, 126);
      doc.text(`Annual Tuition & Lab Fee: INR 1,20,000.00  |  Academic Year: 2026-27`, 50, 146);
    } else if (docKey === 'employment_certificate' || docKey === 'business_registration') {
      doc.text('SYNTHETIC EMPLOYMENT / BUSINESS PROOF CERTIFICATE', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).font('Helvetica-Bold').text('HR EMPLOYMENT & DESIGNATION VERIFICATION LETTER (DEMO)', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Employee / Proprietor Name: ${req.user!.fullName}`, 50, 126);
      doc.text(`Status: Active Full-Time / Registered Demo Entity  |  Tenure: 4 Years`, 50, 146);
    } else {
      doc.text('SYNTHETIC INCOME PROOF / SALARY SLIP (DEMO)', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).font('Helvetica-Bold').text('MONTHLY EARNINGS & SALARY PAYSLIP (SYNTHETIC DEMO)', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Employee Name: ${req.user!.fullName}  |  Pay Period: Current Month`, 50, 126);
      doc.text(`Gross Monthly Salary: INR 75,000.00  |  Net Take-Home: INR 68,500.00`, 50, 146);
    }

    doc.moveDown(2);
    doc.fontSize(9.5).fillColor('#64748B').text(`Generated Timestamp: ${nowIso}`, 50, 250);
    doc.text(
      'NOTICE: Synthetic placeholder document generated for FinTrust hackathon verification testing. Contains no real credentials.',
      50,
      270,
      { width: 490 }
    );
    doc.end();
  });

  // ---------------- AI / ML CREDIT RISK ----------------
  app.get('/api/ml/report', (_req, res) => {
    res.json(creditRiskModel.getEvaluationReport());
  });

  const parseDatasetQuery = (query: Record<string, any>) => {
    const rawSplit = String(query.split || 'all').toLowerCase();
    const split: 'all' | 'train' | 'test' =
      rawSplit === 'train' || rawSplit === 'test' ? rawSplit : 'all';
    const rawRisk = String(query.risk || 'all');
    const risk: 'all' | 'Low Risk' | 'Medium Risk' | 'High Risk' =
      rawRisk === 'Low Risk' || rawRisk === 'Medium Risk' || rawRisk === 'High Risk' ? rawRisk : 'all';
    const rawMatch = String(query.match || 'all').toLowerCase();
    const match: 'all' | 'matched' | 'mismatched' =
      rawMatch === 'matched' || rawMatch === 'mismatched' ? rawMatch : 'all';
    const search = String(query.search || '').slice(0, 80);
    const page = Number(query.page) || 1;
    const pageSize = Number(query.pageSize) || 15;
    return { split, risk, match, search, page, pageSize };
  };

  app.get('/api/ml/dataset', (req, res) => {
    const opts = parseDatasetQuery(req.query as Record<string, any>);
    res.json(creditRiskModel.getDatasetRecords(opts));
  });

  app.get('/api/ml/dataset/download', (req, res) => {
    const format = String(req.query.format || 'csv').toLowerCase() === 'json' ? 'json' : 'csv';
    const opts = parseDatasetQuery(req.query as Record<string, any>);
    const suffix = opts.split === 'all' ? 'full' : opts.split;

    if (format === 'json') {
      const records = creditRiskModel.getAllDatasetRecords(opts);
      const report = creditRiskModel.getEvaluationReport();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="fintrust-credit-risk-dataset-${suffix}.json"`
      );
      res.send(
        JSON.stringify(
          {
            modelType: report.modelType,
            datasetSize: report.datasetSize,
            trainSize: report.trainSize,
            testSize: report.testSize,
            testAccuracy: report.accuracy,
            exportedCount: records.length,
            filters: {
              split: opts.split,
              risk: opts.risk,
              match: opts.match,
              search: opts.search,
            },
            records,
          },
          null,
          2
        )
      );
      return;
    }

    const csv = creditRiskModel.getDatasetCsv(opts);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="fintrust-credit-risk-dataset-${suffix}.csv"`
    );
    res.send(csv);
  });

  app.post('/api/ml/predict', requireAuth, (req, res) => {
    const monthlyIncome = Number(req.body.monthlyIncome);
    const requestedAmount = Number(req.body.requestedAmount);
    const existingMonthlyDebt = Number(req.body.existingMonthlyDebt ?? 0);
    const repaymentHistoryScore = Number(req.body.repaymentHistoryScore);
    const loanTenureMonths = Number(req.body.loanTenureMonths);
    const employmentStability = Number(req.body.employmentStability);

    if (
      !Number.isFinite(monthlyIncome) ||
      monthlyIncome <= 0 ||
      !Number.isFinite(requestedAmount) ||
      requestedAmount <= 0 ||
      !Number.isFinite(existingMonthlyDebt) ||
      existingMonthlyDebt < 0 ||
      !Number.isFinite(repaymentHistoryScore) ||
      repaymentHistoryScore < 0 ||
      repaymentHistoryScore > 100 ||
      !Number.isFinite(loanTenureMonths) ||
      loanTenureMonths <= 0 ||
      !Number.isFinite(employmentStability) ||
      employmentStability < 0 ||
      employmentStability > 3
    ) {
      res.status(400).json({ error: 'Invalid financial parameters for credit risk model.' });
      return;
    }

    const prediction = creditRiskModel.predict({
      monthlyIncome,
      requestedAmount,
      existingMonthlyDebt,
      repaymentHistoryScore,
      loanTenureMonths,
      employmentStability,
    });
    res.json({ prediction });
  });

  // ---------------- LOANS WORKFLOW ----------------
  app.get('/api/loans', requireAuth, (req: AuthenticatedRequest, res) => {
    let rows: any[];
    if (req.user!.role === 'borrower') {
      rows = db
        .prepare('SELECT * FROM loans WHERE borrower_id = ? ORDER BY created_at DESC')
        .all(req.user!.sub) as any[];
    } else {
      rows = db.prepare('SELECT * FROM loans ORDER BY created_at DESC').all() as any[];
    }
    res.json({ loans: rows.map(formatLoanRow) });
  });

  app.get('/api/loans/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const row = db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.id) as any;
    if (!row) {
      res.status(404).json({ error: 'Loan not found.' });
      return;
    }
    if (req.user!.role === 'borrower' && row.borrower_id !== req.user!.sub) {
      res.status(403).json({ error: 'Borrowers can only access their own loans.' });
      return;
    }
    const repayments = getEnrichedRepayments('WHERE r.loan_id = ?', [row.id]);
    const schedules = getEnrichedSchedules('WHERE s.loan_id = ?', [row.id]);
    const receipts = db
      .prepare('SELECT * FROM payment_receipts WHERE loan_id = ? ORDER BY generated_at DESC')
      .all(row.id);
    const documents = db
      .prepare('SELECT * FROM ipfs_documents WHERE loan_id = ? ORDER BY created_at DESC')
      .all(row.id);
    const verificationDocuments = db
      .prepare('SELECT * FROM loan_documents WHERE user_id = ? ORDER BY uploaded_at DESC')
      .all(row.borrower_id);
    const contractTxs = db
      .prepare('SELECT * FROM contract_executions WHERE loan_id = ? ORDER BY timestamp DESC')
      .all(row.id);
    const sigRow = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(row.borrower_id);
    const signatureAuditEvents = db
      .prepare('SELECT * FROM signature_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 20')
      .all(row.borrower_id);
    const documentAuditEvents = db
      .prepare('SELECT * FROM document_audit_events WHERE user_id = ? ORDER BY timestamp DESC LIMIT 30')
      .all(row.borrower_id);
    const creditRiskAssessmentRow = db
      .prepare('SELECT * FROM credit_risk_assessments WHERE loan_id = ? ORDER BY evaluated_at DESC LIMIT 1')
      .get(row.id);
    const advisoryRow =
      req.user!.role === 'borrower'
        ? db
            .prepare('SELECT * FROM risk_advisory_notifications WHERE loan_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1')
            .get(row.id, req.user!.sub)
        : db
            .prepare('SELECT * FROM risk_advisory_notifications WHERE loan_id = ? ORDER BY created_at DESC LIMIT 1')
            .get(row.id);

    res.json({
      loan: formatLoanRow(row),
      repayments,
      schedules,
      receipts,
      documents,
      verificationDocuments,
      contractTxs,
      borrowerSignature: formatSignatureRow(sigRow),
      signatureAuditEvents,
      documentAuditEvents,
      creditRiskAssessment: formatCreditRiskAssessmentRow(creditRiskAssessmentRow),
      advisoryNotification: advisoryRow || null,
    });
  });

  app.post('/api/loans/apply', requireAuth, requireRole(['borrower']), async (req: AuthenticatedRequest, res) => {
    try {
      // GATE 0: Verify active account and email verification
      const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.sub) as any;
      const verifRow = db.prepare('SELECT * FROM user_verifications WHERE user_id = ?').get(req.user!.sub) as any;
      if (!userRow || (userRow.account_status && userRow.account_status !== 'ACTIVE')) {
        res.status(403).json({
          error: 'Your account must be active before applying for a loan.',
          missingStep: 'account',
        });
        return;
      }
      if (!verifRow?.email_verified) {
        res.status(403).json({
          error: 'Email verification is required before applying for a loan. Please verify your registered email address via OTP.',
          missingStep: 'email',
        });
        return;
      }

      // GATE 1: Verify completed user profile
      const profileRow = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(req.user!.sub) as any;
      if (userRow.profile_status !== 'COMPLETED' || !profileRow || !profileRow.confirmed) {
        res.status(400).json({
          error: 'Profile is incomplete. Please complete all 4 steps of your profile before applying for a loan.',
          missingStep: 'profile',
        });
        return;
      }

      // GATE 2: Verify Demo Identity & KYC
      const kycRow = db.prepare('SELECT * FROM identity_verifications WHERE user_id = ?').get(req.user!.sub) as any;
      if (
        userRow.identity_status !== 'Verified' ||
        !kycRow ||
        !kycRow.digital_signature_verified ||
        kycRow.name_match_status !== 'Matched'
      ) {
        res.status(400).json({
          error: 'Digital Identity & Demo KYC verification is pending. Complete KYC details, identity document upload, and signed verification first.',
          missingStep: 'identity',
        });
        return;
      }

      const purpose = typeof req.body.purpose === 'string' ? req.body.purpose.trim() : profileRow.loan_purpose || 'Personal Credit';
      const termsAccepted = Boolean(req.body.termsAccepted);
      if (!termsAccepted) {
        res.status(400).json({
          error: 'You must accept the FinTrust Smart Loan Terms & Conditions before submitting.',
          missingStep: 'terms',
        });
        return;
      }

      const uploadedDocs = db
        .prepare(`SELECT id, doc_key, status FROM loan_documents WHERE user_id = ? AND category = 'loan'`)
        .all(req.user!.sub) as any[];

      const monthlyIncome = Number(req.body.monthlyIncome);
      const requestedAmount = Number(req.body.requestedAmount);
      const existingMonthlyDebt = Number(req.body.existingMonthlyDebt ?? 0);
      // Authoritative backend FCCS score: never accept borrower-submitted credit/repayment score
      const borrowerFccs = calculateFccsFromVerifiedRecords(req.user!.sub);
      const repaymentHistoryScore = fccsToRepaymentHistoryScore(borrowerFccs.score);
      const loanTenureMonths = Math.round(Number(req.body.loanTenureMonths));
      const employmentStability = Math.round(Number(req.body.employmentStability));
      const rawFreq = String(req.body.repaymentFrequency || 'Monthly').trim();
      const repaymentFrequency: 'Monthly' | 'Bi-Weekly' | 'Quarterly' =
        rawFreq === 'Bi-Weekly' || rawFreq === 'Quarterly' ? rawFreq : 'Monthly';

      if (
        !Number.isFinite(monthlyIncome) ||
        monthlyIncome < 1000 ||
        !Number.isFinite(requestedAmount) ||
        requestedAmount < 1000 ||
        requestedAmount > 5000000 ||
        !Number.isFinite(existingMonthlyDebt) ||
        existingMonthlyDebt < 0 ||
        !Number.isFinite(loanTenureMonths) ||
        loanTenureMonths < 3 ||
        loanTenureMonths > 60 ||
        employmentStability < 0 ||
        employmentStability > 3
      ) {
        res.status(400).json({ error: 'Please enter valid financial parameters within allowed bounds.' });
        return;
      }

      const prediction = creditRiskModel.predict({
        monthlyIncome,
        requestedAmount,
        existingMonthlyDebt,
        repaymentHistoryScore,
        loanTenureMonths,
        employmentStability,
      });

      const defaultInterestRate =
        prediction.riskCategory === 'Low Risk' ? 10.5 : prediction.riskCategory === 'Medium Risk' ? 13.0 : 16.0;

      const countRow = db.prepare('SELECT COUNT(*) as cnt FROM loans').get() as { cnt: number };
      const loanId = `LN-2026-${1001 + countRow.cnt}`;
      const now = new Date().toISOString();
      const contractAddress = smartContractEngine.getArtifact().contractAddress;

      const contractReceipt = smartContractEngine.executeRegisterApplication({
        loanId,
        borrowerAddress: req.user!.walletAddress,
        principalAmount: requestedAmount,
        existingState: null,
      });
      saveContractReceipt(contractReceipt);

      db.prepare(
        `INSERT INTO loans (
          id, borrower_id, borrower_name, borrower_did, borrower_wallet, purpose,
          monthly_income, requested_amount, existing_monthly_debt, repayment_history_score,
          loan_tenure_months, employment_stability, status, interest_rate, repayment_frequency, approved_amount,
          outstanding_balance, total_repaid, risk_category, risk_prediction_json, contract_address, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, NULL, ?, 0, ?, ?, ?, ?, ?)`
      ).run(
        loanId,
        req.user!.sub,
        userRow.full_name,
        req.user!.did,
        req.user!.walletAddress,
        purpose || 'Personal Credit',
        monthlyIncome,
        requestedAmount,
        existingMonthlyDebt,
        repaymentHistoryScore,
        loanTenureMonths,
        employmentStability,
        defaultInterestRate,
        repaymentFrequency,
        requestedAmount,
        prediction.riskCategory,
        JSON.stringify(prediction),
        contractAddress,
        now,
        now
      );

      // Link uploaded documents to this loan ID
      db.prepare(`UPDATE loan_documents SET loan_id = ? WHERE user_id = ? AND category = 'loan' AND loan_id IS NULL`).run(
        loanId,
        req.user!.sub
      );

      const appBlock = await appendLedgerBlock({
        loanId,
        eventType: 'LOAN_APPLIED',
        actorDid: req.user!.did,
        payload: {
          borrowerName: userRow.full_name,
          requestedAmount,
          loanTenureMonths,
          purpose,
          documentsVerifiedCount: uploadedDocs.length,
          contractTxHash: contractReceipt.txHash,
        },
      });

      const aiBlock = await appendLedgerBlock({
        loanId,
        eventType: 'AI_RISK_ASSESSED',
        actorDid: 'did:fintrust:ml-engine:rf-v1',
        payload: {
          riskCategory: prediction.riskCategory,
          probabilities: prediction.probabilities,
          debtToIncomeRatio: prediction.debtToIncomeRatio,
          proposedEmi: prediction.proposedEmi,
        },
      });

      createNotification(
        req.user!.sub,
        `Loan ${loanId} Submitted`,
        `Your application for ₹${requestedAmount.toLocaleString('en-IN')} was scored as ${prediction.riskCategory} and sealed on the ledger.`,
        'success'
      );

      await generateCreditAssessment(loanId);
      const advisoryOutcome = await recordAndDispatchRiskAssessment({
        loanId,
        borrowerId: req.user!.sub,
        borrowerName: userRow.full_name,
        requestedAmount,
        prediction,
      });

      const saved = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
      res.status(201).json({
        loan: formatLoanRow(saved),
        ledgerBlocks: [appBlock, aiBlock],
        contractReceipt,
        creditRiskAssessmentId: advisoryOutcome.assessmentId,
        highRiskAdvisory: advisoryOutcome.advisory,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to submit loan application.' });
    }
  });

  // Borrower modifies an existing Pending loan application (updates lender records & AI score immediately)
  app.put('/api/loans/:id', requireAuth, requireRole(['borrower']), async (req: AuthenticatedRequest, res) => {
    try {
      const loanRow = db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.id) as any;
      if (!loanRow) {
        res.status(404).json({ error: 'Loan not found.' });
        return;
      }
      if (loanRow.borrower_id !== req.user!.sub) {
        res.status(403).json({ error: 'Borrowers can only modify their own loan applications.' });
        return;
      }
      if (loanRow.status !== 'Pending') {
        res.status(400).json({ error: `Only Pending applications can be modified. Current status: ${loanRow.status}.` });
        return;
      }

      const purpose = typeof req.body.purpose === 'string' && req.body.purpose.trim() ? req.body.purpose.trim() : loanRow.purpose;
      const monthlyIncome = req.body.monthlyIncome !== undefined ? Number(req.body.monthlyIncome) : loanRow.monthly_income;
      const requestedAmount = req.body.requestedAmount !== undefined ? Number(req.body.requestedAmount) : loanRow.requested_amount;
      const existingMonthlyDebt =
        req.body.existingMonthlyDebt !== undefined ? Number(req.body.existingMonthlyDebt) : loanRow.existing_monthly_debt;
      // Backend-controlled FCCS derived score; ignore any client-supplied score
      const borrowerFccs = calculateFccsFromVerifiedRecords(req.user!.sub);
      const repaymentHistoryScore = fccsToRepaymentHistoryScore(borrowerFccs.score);
      const loanTenureMonths =
        req.body.loanTenureMonths !== undefined ? Math.round(Number(req.body.loanTenureMonths)) : loanRow.loan_tenure_months;
      const employmentStability =
        req.body.employmentStability !== undefined ? Math.round(Number(req.body.employmentStability)) : loanRow.employment_stability;

      if (
        !Number.isFinite(monthlyIncome) ||
        monthlyIncome < 1000 ||
        !Number.isFinite(requestedAmount) ||
        requestedAmount < 1000 ||
        requestedAmount > 5000000 ||
        !Number.isFinite(existingMonthlyDebt) ||
        existingMonthlyDebt < 0 ||
        !Number.isFinite(loanTenureMonths) ||
        loanTenureMonths < 3 ||
        loanTenureMonths > 60 ||
        employmentStability < 0 ||
        employmentStability > 3
      ) {
        res.status(400).json({ error: 'Please enter valid financial parameters within allowed bounds.' });
        return;
      }

      const prediction = creditRiskModel.predict({
        monthlyIncome,
        requestedAmount,
        existingMonthlyDebt,
        repaymentHistoryScore,
        loanTenureMonths,
        employmentStability,
      });

      const now = new Date().toISOString();
      db.prepare(
        `UPDATE loans SET
          purpose = ?, monthly_income = ?, requested_amount = ?, outstanding_balance = ?,
          existing_monthly_debt = ?, repayment_history_score = ?, loan_tenure_months = ?,
          employment_stability = ?, risk_category = ?, risk_prediction_json = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        purpose,
        monthlyIncome,
        requestedAmount,
        requestedAmount,
        existingMonthlyDebt,
        repaymentHistoryScore,
        loanTenureMonths,
        employmentStability,
        prediction.riskCategory,
        JSON.stringify(prediction),
        now,
        loanRow.id
      );

      await generateCreditAssessment(loanRow.id);
      const advisoryOutcome = await recordAndDispatchRiskAssessment({
        loanId: loanRow.id,
        borrowerId: req.user!.sub,
        borrowerName: loanRow.borrower_name,
        requestedAmount,
        prediction,
      });

      const updateBlock = await appendLedgerBlock({
        loanId: loanRow.id,
        eventType: 'LOAN_APPLICATION_UPDATED' as any,
        actorDid: req.user!.did,
        payload: {
          purpose,
          requestedAmount,
          loanTenureMonths,
          riskCategory: prediction.riskCategory,
          proposedEmi: prediction.proposedEmi,
        },
      });

      const updated = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanRow.id);
      res.json({
        loan: formatLoanRow(updated),
        ledgerBlock: updateBlock,
        highRiskAdvisory: advisoryOutcome.advisory,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to update loan application.' });
    }
  });

  // Lender/Admin Approve / Reject (with automatic amortization schedule generation on approval)
  app.post('/api/loans/:id/decision', requireAuth, requireRole(['lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const loanRow = db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.id) as any;
      if (!loanRow) {
        res.status(404).json({ error: 'Loan not found.' });
        return;
      }
      const decision = req.body.decision;
      const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
      const rawRate = req.body.interestRate !== undefined ? Number(req.body.interestRate) : Number(loanRow.interest_rate || 12.0);
      const interestRate = Number.isFinite(rawRate) ? Math.max(4, Math.min(36, Math.round(rawRate * 100) / 100)) : 12.0;
      const rawFreq = String(req.body.repaymentFrequency || loanRow.repayment_frequency || 'Monthly').trim();
      const repaymentFrequency: 'Monthly' | 'Bi-Weekly' | 'Quarterly' =
        rawFreq === 'Bi-Weekly' || rawFreq === 'Quarterly' ? rawFreq : 'Monthly';

      if (decision !== 'Approved' && decision !== 'Rejected') {
        res.status(400).json({ error: 'Decision must be Approved or Rejected.' });
        return;
      }
      if (reason.length < 4) {
        res.status(400).json({ error: 'Please provide a clear underwriting decision reason.' });
        return;
      }

      const currentState = toContractState(loanRow);
      const receipt =
        decision === 'Approved'
          ? smartContractEngine.executeApproveLoan({
              loanId: loanRow.id,
              lenderAddress: req.user!.walletAddress,
              reason,
              state: currentState,
            })
          : smartContractEngine.executeRejectLoan({
              loanId: loanRow.id,
              lenderAddress: req.user!.walletAddress,
              reason,
              state: currentState,
            });

      saveContractReceipt(receipt);
      if (receipt.status === 'REVERTED') {
        res.status(400).json({ error: receipt.revertReason, contractReceipt: receipt });
        return;
      }

      const now = new Date().toISOString();
      const approvedAmount = decision === 'Approved' ? Number(loanRow.requested_amount) : null;
      db.prepare(
        `UPDATE loans
         SET status = ?, decision_reason = ?, interest_rate = ?, repayment_frequency = ?, approved_amount = ?,
             lender_id = ?, lender_name = ?, lender_did = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        decision,
        reason,
        interestRate,
        repaymentFrequency,
        approvedAmount,
        req.user!.sub,
        req.user!.fullName,
        req.user!.did,
        now,
        loanRow.id
      );

      let generatedSchedules: any[] = [];
      if (decision === 'Approved') {
        generatedSchedules = generateAmortizationSchedule({
          loanId: loanRow.id,
          borrowerId: loanRow.borrower_id,
          principalAmount: Number(loanRow.requested_amount),
          annualInterestRate: interestRate,
          tenureMonths: Number(loanRow.loan_tenure_months || 12),
          frequency: repaymentFrequency,
          createdBy: req.user!.sub,
        });
      }

      await generateCreditAssessment(loanRow.id, req.user!.sub);
      recordAuditLog({
        actorId: req.user!.sub,
        actorRole: req.user!.role,
        action: `LOAN_${decision.toUpperCase()}`,
        entityType: 'loan',
        entityId: loanRow.id,
        details: {
          decision,
          reason,
          interestRate,
          repaymentFrequency,
          schedulesGenerated: generatedSchedules.length,
        },
      });

      const block = await appendLedgerBlock({
        loanId: loanRow.id,
        eventType: decision === 'Approved' ? 'LOAN_APPROVED' : 'LOAN_REJECTED',
        actorDid: req.user!.did,
        payload: {
          lenderName: req.user!.fullName,
          decision,
          reason,
          interestRate,
          repaymentFrequency,
          schedulesGenerated: generatedSchedules.length,
          contractTxHash: receipt.txHash,
        },
      });

      await dispatchMultiChannelNotification({
        userId: loanRow.borrower_id,
        loanId: loanRow.id,
        triggerType: decision === 'Approved' ? 'LOAN_APPROVED' : 'LOAN_REJECTED',
        title: `Loan ${loanRow.id} ${decision}`,
        message:
          decision === 'Approved'
            ? `Lender ${req.user!.fullName} approved your loan at ${interestRate}% APR (${repaymentFrequency}, ${generatedSchedules.length} scheduled installments): ${reason}`
            : `Lender ${req.user!.fullName} rejected your application: ${reason}`,
        emailSubject: `FinTrust Application ${decision} – ${loanRow.id}`,
        type: decision === 'Approved' ? 'success' : 'error',
        notificationDate: now.slice(0, 10),
      });

      const updated = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanRow.id);
      res.json({
        loan: formatLoanRow(updated),
        generatedSchedules,
        contractReceipt: receipt,
        ledgerBlock: block,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to record lender decision.' });
    }
  });

  // Lender/Admin Simulated Smart Contract Disbursement
  app.post('/api/loans/:id/disburse', requireAuth, requireRole(['lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const loanRow = db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.id) as any;
      if (!loanRow) {
        res.status(404).json({ error: 'Loan not found.' });
        return;
      }

      const currentState = toContractState(loanRow);
      const receipt = smartContractEngine.executeDisburseLoan({
        loanId: loanRow.id,
        lenderAddress: req.user!.walletAddress,
        state: currentState,
      });
      saveContractReceipt(receipt);

      if (receipt.status === 'REVERTED') {
        res.status(400).json({ error: receipt.revertReason, contractReceipt: receipt });
        return;
      }

      const now = new Date().toISOString();
      db.prepare(`UPDATE loans SET status = 'Disbursed', updated_at = ? WHERE id = ?`).run(now, loanRow.id);

      // Ensure complete amortization schedule exists upon disbursement
      const existingSchedule = db
        .prepare(`SELECT id FROM repayment_schedules WHERE loan_id = ? AND status != 'Cancelled' LIMIT 1`)
        .get(loanRow.id);
      if (!existingSchedule && Number(loanRow.outstanding_balance) > 0) {
        generateAmortizationSchedule({
          loanId: loanRow.id,
          borrowerId: loanRow.borrower_id,
          principalAmount: Number(loanRow.approved_amount || loanRow.requested_amount),
          annualInterestRate: Number(loanRow.interest_rate || 12.0),
          tenureMonths: Number(loanRow.loan_tenure_months || 12),
          frequency: (loanRow.repayment_frequency as any) || 'Monthly',
          createdBy: req.user!.sub,
        });
      }

      const block = await appendLedgerBlock({
        loanId: loanRow.id,
        eventType: 'LOAN_DISBURSED',
        actorDid: req.user!.did,
        payload: {
          disbursedAmount: loanRow.requested_amount,
          borrowerWallet: loanRow.borrower_wallet,
          contractTxHash: receipt.txHash,
        },
      });

      await dispatchMultiChannelNotification({
        userId: loanRow.borrower_id,
        loanId: loanRow.id,
        triggerType: 'LOAN_DISBURSED',
        title: `Loan ${loanRow.id} Disbursed`,
        message: `₹${Number(loanRow.requested_amount).toLocaleString('en-IN')} has been disbursed via FinTrustLoanManager.sol (Tx ${receipt.txHash.slice(0, 18)}...).`,
        emailSubject: `FinTrust Loan Disbursed – ${loanRow.id}`,
        type: 'success',
        repaymentAmount: Number(loanRow.requested_amount),
        notificationDate: now.slice(0, 10),
      });

      const updated = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanRow.id);
      res.json({ loan: formatLoanRow(updated), contractReceipt: receipt, ledgerBlock: block });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Disbursement failed.' });
    }
  });

  // Borrower Authorized Repayment (routed through verified PaymentTransaction + signed webhook pipeline)
  app.post('/api/loans/:id/repay', requireAuth, requireRole(['borrower']), async (req: AuthenticatedRequest, res) => {
    try {
      const loanRow = db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.id) as any;
      if (!loanRow) {
        res.status(404).json({ error: 'Loan not found.' });
        return;
      }
      if (loanRow.borrower_id !== req.user!.sub) {
        res.status(403).json({ error: 'Borrowers can only make repayments on their own loans.' });
        return;
      }

      const amount = Math.round(Number(req.body.amount));
      const paymentMethod = String(req.body.paymentMethod || 'Simulated UPI / FinTrust Gateway')
        .trim()
        .slice(0, 80);
      const scheduleId = req.body.scheduleId ? String(req.body.scheduleId).trim() : null;
      const idempotencyKey = req.body.idempotencyKey ? String(req.body.idempotencyKey).trim().slice(0, 100) : undefined;
      const simulateFailure = Boolean(req.body.simulateFailure);

      const initiated = initiatePaymentTransaction({
        loanId: loanRow.id,
        borrowerId: req.user!.sub,
        amount,
        scheduleId,
        paymentMethod,
        idempotencyKey,
      });

      if (initiated.duplicate && initiated.transaction?.status === 'VERIFIED_PAID') {
        const existingRepayment = initiated.transaction.repaymentId
          ? getEnrichedRepayments('WHERE r.id = ?', [initiated.transaction.repaymentId])[0]
          : null;
        const existingReceipt = initiated.transaction.repaymentId
          ? db.prepare('SELECT * FROM payment_receipts WHERE repayment_id = ?').get(initiated.transaction.repaymentId)
          : null;
        res.json({
          duplicatePrevented: true,
          loan: formatLoanRow(loanRow),
          transaction: initiated.transaction,
          repayment: existingRepayment,
          receipt: existingReceipt,
          creditScore: getBorrowerCreditScoreRecord(req.user!.sub),
          deliveries: [],
        });
        return;
      }

      const outcome: 'SUCCEEDED' | 'FAILED' = simulateFailure ? 'FAILED' : 'SUCCEEDED';
      const webhookBody = JSON.stringify({
        transactionRef: initiated.transaction!.transactionRef,
        outcome,
        failureReason: simulateFailure ? 'Simulated payment gateway declined authorization.' : '',
        timestamp: new Date().toISOString(),
      });
      const signature = signWebhookPayload(webhookBody);

      const settled = await processVerifiedPaymentWebhook({
        transactionRef: initiated.transaction!.transactionRef,
        outcome,
        failureReason: simulateFailure ? 'Simulated payment gateway declined authorization.' : '',
        rawPayloadString: webhookBody,
        signature,
        actorId: req.user!.sub,
      });

      if (outcome === 'FAILED') {
        res.status(400).json({
          error: 'Simulated payment gateway declined the transaction. No balance was deducted and FCCS was updated.',
          paymentStatus: 'FAILED',
          transaction: settled.transaction,
          creditScore: settled.creditScore,
        });
        return;
      }

      const updatedLoan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanRow.id);
      res.json({
        loan: formatLoanRow(updatedLoan),
        transaction: settled.transaction,
        repayment: settled.repayment,
        receipt: settled.receipt,
        creditScore: settled.creditScore,
        deliveries: settled.deliveries || [],
        providerStatus: getNotificationProviderStatus(),
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Repayment processing failed.' });
    }
  });

  app.get('/api/repayments', requireAuth, (req: AuthenticatedRequest, res) => {
    const rows =
      req.user!.role === 'borrower'
        ? getEnrichedRepayments('WHERE r.borrower_id = ?', [req.user!.sub])
        : getEnrichedRepayments();
    res.json({ repayments: rows });
  });

  app.post('/api/repayments/:id/verify', requireAuth, requireRole(['lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const rep = db.prepare('SELECT * FROM repayments WHERE id = ?').get(req.params.id) as any;
    if (!rep) {
      res.status(404).json({ error: 'Repayment transaction not found.' });
      return;
    }
    if (rep.status !== 'SUCCESS') {
      res.status(400).json({ error: 'Only successful repayments can be verified.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE repayments SET verified_by = ?, verified_at = ? WHERE id = ?').run(req.user!.sub, now, rep.id);
    const updated = getEnrichedRepayments('WHERE r.id = ?', [rep.id])[0];
    res.json({ repayment: updated });
  });

  // ---------------- REPAYMENT SCHEDULES & REMINDERS ----------------
  app.get('/api/repayment-schedules', requireAuth, (req: AuthenticatedRequest, res) => {
    const schedules =
      req.user!.role === 'borrower'
        ? getEnrichedSchedules('WHERE s.borrower_id = ?', [req.user!.sub])
        : getEnrichedSchedules();
    res.json({ schedules, providerStatus: getNotificationProviderStatus() });
  });

  app.post('/api/repayment-schedules', requireAuth, requireRole(['lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const loanId = String(req.body.loanId || '').trim();
      const amount = Math.round(Number(req.body.amount));
      const dueDate = String(req.body.dueDate || '').trim().slice(0, 10);
      const frequency = String(req.body.frequency || 'Monthly').trim();
      const allowedFrequencies = ['Monthly', 'Bi-Weekly', 'Quarterly', 'One-Time'];

      if (!loanId || !Number.isFinite(amount) || amount <= 0) {
        res.status(400).json({ error: 'Valid loanId and positive installment amount are required.' });
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
        res.status(400).json({ error: 'dueDate must be a valid YYYY-MM-DD calendar date.' });
        return;
      }
      const safeFreq = allowedFrequencies.includes(frequency) ? frequency : 'Monthly';

      const loanRow = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as any;
      if (!loanRow) {
        res.status(404).json({ error: 'Loan not found.' });
        return;
      }
      if (!['Approved', 'Disbursed'].includes(loanRow.status)) {
        res.status(400).json({ error: `Cannot schedule repayments on a ${loanRow.status} loan.` });
        return;
      }

      const reminderDate = computeReminderDate(dueDate);
      const today = new Date().toISOString().slice(0, 10);
      const status = dueDate < today ? 'Overdue' : 'Upcoming';
      const maxInstRow = db
        .prepare('SELECT COALESCE(MAX(installment_number), 0) as maxNum FROM repayment_schedules WHERE loan_id = ?')
        .get(loanId) as { maxNum: number };
      const installmentNumber = Number(maxInstRow?.maxNum || 0) + 1;
      const schId = `SCH-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      const now = new Date().toISOString();

      db.prepare(
        `INSERT INTO repayment_schedules (
          id, loan_id, borrower_id, installment_number, amount, due_date, reminder_date,
          frequency, status, paid_amount, paid_at, reminder_sent_for_due_date, overdue_sent_for_due_date,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', '', '', ?, ?, ?)`
      ).run(
        schId,
        loanId,
        loanRow.borrower_id,
        installmentNumber,
        amount,
        dueDate,
        reminderDate,
        safeFreq,
        status,
        req.user!.sub,
        now,
        now
      );

      await appendLedgerBlock({
        loanId,
        eventType: 'REPAYMENT_SCHEDULE_UPDATED',
        actorDid: req.user!.did,
        payload: {
          action: 'CREATED',
          scheduleId: schId,
          installmentNumber,
          amount,
          dueDate,
          reminderDate,
          frequency: safeFreq,
        },
      });

      const dueLong = formatLongDate(dueDate);
      const reminderLong = formatLongDate(reminderDate);
      await dispatchMultiChannelNotification({
        userId: loanRow.borrower_id,
        loanId,
        scheduleId: schId,
        triggerType: 'SCHEDULE_UPDATED',
        title: `Repayment Date Scheduled (${loanId})`,
        message: `Installment #${installmentNumber} of ₹${amount.toLocaleString('en-IN')} is scheduled for ${dueLong}. Automatic reminder scheduled for ${reminderLong} (3 days prior).`,
        emailSubject: `FinTrust Repayment Schedule Updated – ${loanId}`,
        type: 'info',
        repaymentAmount: amount,
        dueDate,
        notificationDate: now.slice(0, 10),
        dedupeKey: `SCH_CREATED:${schId}:${dueDate}`,
      });

      // Immediately process 3-day reminder / overdue notifications if dueDate is already within window
      const reminderSweep = await processDueRepaymentNotifications();
      const created = getEnrichedSchedules('WHERE s.id = ?', [schId])[0];
      res.status(201).json({ schedule: created, reminderSweep });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to create repayment schedule.' });
    }
  });

  app.put('/api/repayment-schedules/:id', requireAuth, requireRole(['lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const existing = db.prepare('SELECT * FROM repayment_schedules WHERE id = ?').get(req.params.id) as any;
      if (!existing) {
        res.status(404).json({ error: 'Repayment schedule not found.' });
        return;
      }
      if (req.body.status !== undefined) {
        res.status(403).json({
          error:
            'Repayment schedule statuses (Upcoming, Due, Paid, Overdue, Failed) are strictly system-controlled and cannot be manually altered.',
        });
        return;
      }
      if (existing.status === 'Paid') {
        res.status(400).json({ error: 'Paid installments cannot be rescheduled or modified.' });
        return;
      }

      const amount = req.body.amount !== undefined ? Math.round(Number(req.body.amount)) : Number(existing.amount);
      const dueDate = req.body.dueDate ? String(req.body.dueDate).trim().slice(0, 10) : existing.due_date;
      const frequency = req.body.frequency ? String(req.body.frequency).trim() : existing.frequency;

      if (!Number.isFinite(amount) || amount <= 0) {
        res.status(400).json({ error: 'Installment amount must be greater than zero.' });
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
        res.status(400).json({ error: 'dueDate must be a valid YYYY-MM-DD date.' });
        return;
      }

      const reminderDate = computeReminderDate(dueDate);
      const today = new Date().toISOString().slice(0, 10);
      const nextStatus = dueDate < today ? 'Overdue' : 'Upcoming';
      const dueDateChanged = dueDate !== existing.due_date;
      const now = new Date().toISOString();

      db.prepare(
        `UPDATE repayment_schedules
         SET amount = ?, due_date = ?, reminder_date = ?, frequency = ?, status = ?,
             reminder_sent_for_due_date = ?, overdue_sent_for_due_date = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        amount,
        dueDate,
        reminderDate,
        frequency,
        nextStatus,
        dueDateChanged ? '' : existing.reminder_sent_for_due_date,
        dueDateChanged ? '' : existing.overdue_sent_for_due_date,
        now,
        existing.id
      );

      await appendLedgerBlock({
        loanId: existing.loan_id,
        eventType: 'REPAYMENT_SCHEDULE_UPDATED',
        actorDid: req.user!.did,
        payload: {
          action: 'RESCHEDULED',
          scheduleId: existing.id,
          previousDueDate: existing.due_date,
          dueDate,
          reminderDate,
          amount,
          frequency,
        },
      });

      const dueLong = formatLongDate(dueDate);
      const reminderLong = formatLongDate(reminderDate);
      await dispatchMultiChannelNotification({
        userId: existing.borrower_id,
        loanId: existing.loan_id,
        scheduleId: existing.id,
        triggerType: 'SCHEDULE_UPDATED',
        title: `Repayment Date Updated (${existing.loan_id})`,
        message: `Your scheduled repayment for ${existing.loan_id} is now ₹${amount.toLocaleString('en-IN')} due on ${dueLong}. Automatic 3-day reminder set for ${reminderLong}.`,
        emailSubject: `FinTrust Repayment Date Updated – ${existing.loan_id}`,
        type: 'info',
        repaymentAmount: amount,
        dueDate,
        notificationDate: now.slice(0, 10),
        dedupeKey: `SCH_UPDATED:${existing.id}:${dueDate}:${amount}`,
      });

      const reminderSweep = await processDueRepaymentNotifications();
      const updated = getEnrichedSchedules('WHERE s.id = ?', [existing.id])[0];
      res.json({ schedule: updated, reminderSweep });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to update repayment schedule.' });
    }
  });

  // ---------------- PAYMENT RECEIPTS (PDF + EMAIL DISPATCH) ----------------
  function findAuthorizedReceipt(req: AuthenticatedRequest, receiptKey: string): any | null {
    const row = db
      .prepare('SELECT * FROM payment_receipts WHERE id = ? OR receipt_number = ?')
      .get(receiptKey, receiptKey) as any;
    if (!row) return null;
    if (req.user!.role === 'borrower' && row.borrower_id !== req.user!.sub) {
      return 'FORBIDDEN';
    }
    return row;
  }

  async function loadOrRegenerateReceiptPdf(receiptRow: any): Promise<Buffer> {
    const resolved = path.resolve(receiptRow.pdf_path || path.resolve(PAYMENT_RECEIPTS_DIR, `${receiptRow.receipt_number}.pdf`));
    if (!resolved.startsWith(PAYMENT_RECEIPTS_DIR + path.sep)) {
      throw new Error('Receipt path violates storage directory boundary.');
    }
    if (fs.existsSync(resolved)) {
      return fs.readFileSync(resolved);
    }
    const loanRow = db.prepare('SELECT borrower_did, contract_address FROM loans WHERE id = ?').get(receiptRow.loan_id) as any;
    const buf = await generatePaymentReceiptPdf({
      receiptNumber: receiptRow.receipt_number,
      repaymentId: receiptRow.repayment_id,
      loanId: receiptRow.loan_id,
      borrowerId: receiptRow.borrower_id,
      borrowerName: receiptRow.borrower_name,
      borrowerDid: loanRow?.borrower_did || '',
      amountPaid: Number(receiptRow.amount_paid),
      previousBalance: Number(receiptRow.previous_balance),
      remainingBalance: Number(receiptRow.remaining_balance),
      paymentStatus: receiptRow.payment_status,
      paymentMethod: receiptRow.payment_method,
      paidAt: receiptRow.generated_at,
      contractTxHash: receiptRow.contract_tx_hash,
      ledgerTxId: receiptRow.ledger_tx_id,
      contractAddress: loanRow?.contract_address || smartContractEngine.getArtifact().contractAddress,
    });
    fs.writeFileSync(resolved, buf);
    return buf;
  }

  app.get('/api/receipts', requireAuth, (req: AuthenticatedRequest, res) => {
    const receipts =
      req.user!.role === 'borrower'
        ? db.prepare('SELECT * FROM payment_receipts WHERE borrower_id = ? ORDER BY generated_at DESC').all(req.user!.sub)
        : db.prepare('SELECT * FROM payment_receipts ORDER BY generated_at DESC').all();
    res.json({ receipts, providerStatus: getNotificationProviderStatus() });
  });

  app.get('/api/receipts/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const found = findAuthorizedReceipt(req, req.params.id);
    if (!found) {
      res.status(404).json({ error: 'Payment receipt not found.' });
      return;
    }
    if (found === 'FORBIDDEN') {
      res.status(403).json({ error: 'You can only view your own payment receipts.' });
      return;
    }
    res.json({ receipt: found, providerStatus: getNotificationProviderStatus() });
  });

  app.get('/api/receipts/:id/pdf', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const found = findAuthorizedReceipt(req, req.params.id);
      if (!found) {
        res.status(404).json({ error: 'Payment receipt not found.' });
        return;
      }
      if (found === 'FORBIDDEN') {
        res.status(403).json({ error: 'You can only access your own payment receipts.' });
        return;
      }
      const pdfBuffer = await loadOrRegenerateReceiptPdf(found);
      const isDownload = req.query.download === '1';
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `${isDownload ? 'attachment' : 'inline'}; filename="${found.receipt_number}.pdf"`
      );
      res.send(pdfBuffer);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Unable to load payment receipt PDF.' });
    }
  });

  app.post('/api/receipts/:id/send', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const found = findAuthorizedReceipt(req, req.params.id);
      if (!found) {
        res.status(404).json({ error: 'Payment receipt not found.' });
        return;
      }
      if (found === 'FORBIDDEN') {
        res.status(403).json({ error: 'You can only dispatch your own payment receipts.' });
        return;
      }
      const channel = String(req.body.channel || 'email').toLowerCase();
      if (channel !== 'email') {
        res.status(400).json({ error: 'Only email receipt dispatch is supported.' });
        return;
      }

      const pdfBuffer = await loadOrRegenerateReceiptPdf(found);
      const amt = Math.round(Number(found.amount_paid)).toLocaleString('en-IN');
      const bal = Math.round(Number(found.remaining_balance)).toLocaleString('en-IN');
      const dispatch = await dispatchMultiChannelNotification({
        userId: found.borrower_id,
        loanId: found.loan_id,
        receiptId: found.id,
        triggerType: 'RECEIPT',
        title: `Payment Receipt ${found.receipt_number}`,
        message: `FinTrust Payment Receipt ${found.receipt_number} for Loan ${found.loan_id}: Paid ₹${amt} via ${found.payment_method}. Remaining balance: ₹${bal}. Tx ID: ${found.repayment_id}.`,
        emailSubject: `FinTrust Payment Receipt ${found.receipt_number} (${found.loan_id})`,
        repaymentAmount: Number(found.amount_paid),
        notificationDate: new Date().toISOString().slice(0, 10),
        channels: { inApp: false, email: true },
        attachment: {
          filename: `${found.receipt_number}.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf',
        },
      });

      res.json({
        receipt: found,
        deliveries: dispatch.deliveries,
        providerStatus: getNotificationProviderStatus(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to dispatch receipt notification.' });
    }
  });

  // ---------------- NOTIFICATIONS & DUE REMINDER ENGINE ----------------
  app.get('/api/notifications/provider-status', requireAuth, (_req, res) => {
    res.json({ providerStatus: getNotificationProviderStatus() });
  });

  app.get('/api/notifications', requireAuth, (req: AuthenticatedRequest, res) => {
    const notifications = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(req.user!.sub);
    const deliveryLogs =
      req.user!.role === 'borrower'
        ? db
            .prepare('SELECT * FROM notification_delivery_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
            .all(req.user!.sub)
        : db
            .prepare('SELECT * FROM notification_delivery_logs ORDER BY created_at DESC LIMIT 120')
            .all();
    res.json({
      notifications,
      deliveryLogs,
      providerStatus: getNotificationProviderStatus(),
    });
  });

  app.post('/api/notifications/process-due', requireAuth, requireRole(['lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const refDateRaw = req.body?.referenceDate ? String(req.body.referenceDate).trim().slice(0, 10) : undefined;
      if (refDateRaw && !/^\d{4}-\d{2}-\d{2}$/.test(refDateRaw)) {
        res.status(400).json({ error: 'referenceDate must be YYYY-MM-DD format.' });
        return;
      }
      const result = await processDueRepaymentNotifications(refDateRaw);
      res.json({ ...result, providerStatus: getNotificationProviderStatus() });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to process due repayment notifications.' });
    }
  });

  // ---------------- SMART CONTRACT INSPECTOR & SUITE ----------------
  app.get('/api/smart-contract/info', requireAuth, (req: AuthenticatedRequest, res) => {
    const artifact = smartContractEngine.getArtifact();
    let executions: any[];
    if (req.user!.role === 'borrower') {
      executions = db
        .prepare(
          `SELECT c.* FROM contract_executions c
           JOIN loans l ON c.loan_id = l.id
           WHERE l.borrower_id = ?
           ORDER BY c.timestamp DESC LIMIT 50`
        )
        .all(req.user!.sub);
    } else {
      executions = db.prepare('SELECT * FROM contract_executions ORDER BY timestamp DESC LIMIT 50').all();
    }
    res.json({ artifact, executions });
  });

  app.post('/api/smart-contract/verify-suite', requireAuth, requireRole(['lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const receipts = smartContractEngine.runInvariantVerificationSuite(req.user!.walletAddress);
    for (const r of receipts) {
      saveContractReceipt(r);
    }
    res.json({ receipts });
  });

  // ---------------- BLOCKCHAIN EXPLORER & TAMPER DETECTION ----------------
  function getBorrowerScopedLoanIds(userId: string): Set<string> {
    const rows = db.prepare('SELECT id FROM loans WHERE borrower_id = ?').all(userId) as Array<{ id: string }>;
    return new Set(rows.map((r) => r.id));
  }

  app.get('/api/blockchain/ledger', requireAuth, (req: AuthenticatedRequest, res) => {
    const rows = db.prepare('SELECT * FROM ledger_blocks ORDER BY block_index DESC').all() as any[];
    let scopedRows = rows;
    if (req.user!.role === 'borrower') {
      const ownLoanIds = getBorrowerScopedLoanIds(req.user!.sub);
      scopedRows = rows.filter(
        (r) => ownLoanIds.has(r.loan_id) || r.actor_did === req.user!.did
      );
    }
    const blocks: LedgerBlock[] = scopedRows.map((r) => ({
      blockIndex: r.block_index,
      txId: r.tx_id,
      loanId: r.loan_id,
      eventType: r.event_type,
      actorDid: r.actor_did,
      timestamp: r.timestamp,
      payloadJson: r.payload_json,
      previousHash: r.previous_hash,
      currentHash: r.current_hash,
      signature: r.signature,
    }));
    res.json({
      blocks,
      tamperedCount: scopedRows.filter((r) => r.payload_json !== r.original_payload_json).length,
    });
  });

  app.post('/api/blockchain/verify', requireAuth, (req: AuthenticatedRequest, res) => {
    const rows = db.prepare('SELECT * FROM ledger_blocks ORDER BY block_index ASC').all() as any[];
    const blocks: LedgerBlock[] = rows.map((r) => ({
      blockIndex: r.block_index,
      txId: r.tx_id,
      loanId: r.loan_id,
      eventType: r.event_type,
      actorDid: r.actor_did,
      timestamp: r.timestamp,
      payloadJson: r.payload_json,
      previousHash: r.previous_hash,
      currentHash: r.current_hash,
      signature: r.signature,
    }));
    const fullVerification = verifyLedgerChain(blocks);
    if (req.user!.role !== 'borrower') {
      res.json({ verification: fullVerification });
      return;
    }
    const ownLoanIds = getBorrowerScopedLoanIds(req.user!.sub);
    const ownTxIds = new Set(
      rows.filter((r) => ownLoanIds.has(r.loan_id) || r.actor_did === req.user!.did).map((r) => r.tx_id)
    );
    const ownStatuses = fullVerification.blockStatuses.filter((b) => ownTxIds.has(b.txId));
    const ownMismatches = fullVerification.mismatches.filter((m) => ownTxIds.has(m.txId));
    res.json({
      verification: {
        ...fullVerification,
        checkedBlocks: ownStatuses.length,
        verifiedCount: ownStatuses.filter((b) => b.verified).length,
        failedCount: ownStatuses.filter((b) => !b.verified).length,
        valid: ownMismatches.length === 0,
        mismatches: ownMismatches,
        blockStatuses: ownStatuses,
      },
    });
  });

  app.post('/api/blockchain/tamper-demo', requireAuth, requireRole(['lender', 'admin']), (req, res) => {
    const txId = typeof req.body.txId === 'string' ? req.body.txId.trim() : '';
    const tamperedValue = typeof req.body.tamperedValue === 'string' ? req.body.tamperedValue.trim() : '';
    if (!txId || !tamperedValue) {
      res.status(400).json({ error: 'Transaction ID and tampered payload value are required.' });
      return;
    }

    const row = db.prepare('SELECT * FROM ledger_blocks WHERE tx_id = ?').get(txId) as any;
    if (!row) {
      res.status(404).json({ error: 'Block transaction not found.' });
      return;
    }

    const mutatedPayload = JSON.stringify({
      ...JSON.parse(row.payload_json),
      tamperNote: tamperedValue,
    });

    db.prepare('UPDATE ledger_blocks SET payload_json = ? WHERE tx_id = ?').run(mutatedPayload, txId);
    res.json({ message: `Block ${txId} payload modified in database without hash update.` });
  });

  app.post('/api/blockchain/restore-demo', requireAuth, requireRole(['lender', 'admin']), (req, res) => {
    const txId = typeof req.body.txId === 'string' ? req.body.txId.trim() : '';
    if (txId) {
      db.prepare('UPDATE ledger_blocks SET payload_json = original_payload_json WHERE tx_id = ?').run(txId);
    } else {
      db.prepare('UPDATE ledger_blocks SET payload_json = original_payload_json').run();
    }
    res.json({ message: 'Ledger payload restored to original sealed state.' });
  });

  // ---------------- IPFS DOCUMENT STORAGE ----------------
  app.get('/api/ipfs/documents', requireAuth, (req: AuthenticatedRequest, res) => {
    let docs: any[];
    if (req.user!.role === 'borrower') {
      docs = db
        .prepare(
          `SELECT d.* FROM ipfs_documents d
           LEFT JOIN loans l ON d.loan_id = l.id
           WHERE l.borrower_id = ? OR d.uploaded_by_did = ?
           ORDER BY d.created_at DESC`
        )
        .all(req.user!.sub, req.user!.did);
    } else {
      docs = db.prepare('SELECT * FROM ipfs_documents ORDER BY created_at DESC').all();
    }
    res.json({
      documents: docs,
      pinataConfigured: isPinataConfigured(),
      storageMode: isPinataConfigured() ? 'pinata' : 'local-ipfs-blockstore',
    });
  });

  app.post('/api/ipfs/generate-agreement', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const loanId = typeof req.body.loanId === 'string' ? req.body.loanId.trim() : '';
      const loanRow = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as any;
      if (!loanRow) {
        res.status(404).json({ error: 'Loan not found.' });
        return;
      }
      if (req.user!.role === 'borrower' && loanRow.borrower_id !== req.user!.sub) {
        res.status(403).json({ error: 'Forbidden.' });
        return;
      }

      // Retrieve borrower's uploaded signature and block generation if missing (never insert blank/fake signatures)
      const borrowerSigRow = db
        .prepare('SELECT * FROM user_signatures WHERE user_id = ?')
        .get(loanRow.borrower_id) as any;
      if (!borrowerSigRow) {
        res.status(400).json({
          error:
            'Borrower signature has not been uploaded yet. Please ask the borrower to upload their PNG, JPG, or PDF signature before generating the signed loan confirmation PDF.',
          missingSignature: true,
        });
        return;
      }

      const resolvedBorrowerSigPath = path.resolve(borrowerSigRow.render_image_path);
      if (
        !resolvedBorrowerSigPath.startsWith(USER_SIGNATURES_DIR + path.sep) ||
        !fs.existsSync(resolvedBorrowerSigPath)
      ) {
        res.status(400).json({
          error: 'Borrower signature file could not be loaded from storage. Please ask the borrower to re-upload their signature.',
          missingSignature: true,
        });
        return;
      }

      const borrowerSignatureBuffer = fs.readFileSync(resolvedBorrowerSigPath);

      let lenderSignatureBuffer: Buffer | null = null;
      let lenderSignatureId: string | undefined;
      if (loanRow.lender_id) {
        const lenderSigRow = db
          .prepare('SELECT * FROM user_signatures WHERE user_id = ?')
          .get(loanRow.lender_id) as any;
        if (lenderSigRow?.render_image_path) {
          const resolvedLenderSigPath = path.resolve(lenderSigRow.render_image_path);
          if (
            resolvedLenderSigPath.startsWith(USER_SIGNATURES_DIR + path.sep) &&
            fs.existsSync(resolvedLenderSigPath)
          ) {
            lenderSignatureBuffer = fs.readFileSync(resolvedLenderSigPath);
            lenderSignatureId = lenderSigRow.id;
          }
        }
      }

      const prediction = JSON.parse(loanRow.risk_prediction_json);
      const createdAt = new Date().toISOString();
      const pdfBuffer = await generateLoanAgreementPdf({
        loanId: loanRow.id,
        borrowerName: loanRow.borrower_name,
        borrowerDid: loanRow.borrower_did,
        lenderName: loanRow.lender_name || 'FinTrust Credit Pool',
        lenderDid: loanRow.lender_did || 'did:fintrust:authority:pool',
        principalAmount: loanRow.requested_amount,
        tenureMonths: loanRow.loan_tenure_months,
        estimatedEmi: prediction.proposedEmi,
        riskCategory: loanRow.risk_category,
        contractAddress: loanRow.contract_address,
        decisionReason: loanRow.decision_reason || 'Standard underwriting terms',
        createdAt,
        borrowerSignatureBuffer,
        borrowerSignatureId: borrowerSigRow.id,
        borrowerSignatureStatus: borrowerSigRow.status,
        borrowerSignatureSha256: borrowerSigRow.sha256_hex,
        borrowerConsentTimestamp: borrowerSigRow.consent_timestamp || borrowerSigRow.verified_at || borrowerSigRow.uploaded_at,
        borrowerConsentStatement: borrowerSigRow.consent_statement || '',
        lenderSignatureBuffer,
        lenderSignatureId,
      });

      const fileName = `${loanRow.id}-agreement.pdf`;
      const ipfsRes = await storeToIpfs(pdfBuffer, fileName, 'application/pdf');
      const docId = `DOC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

      db.prepare(
        `INSERT INTO ipfs_documents (
          id, cid, loan_id, file_name, doc_type, mime_type, size_bytes, sha256_hex, storage_mode, external_verified, pinata_error, gateway_url, uploaded_by_did, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        docId,
        ipfsRes.cid,
        loanRow.id,
        fileName,
        'Generated Signed Loan Agreement PDF',
        'application/pdf',
        ipfsRes.sizeBytes,
        ipfsRes.sha256Hex,
        ipfsRes.storageMode,
        ipfsRes.externalVerified ? 1 : 0,
        ipfsRes.pinataError || '',
        ipfsRes.gatewayUrl,
        req.user!.did,
        createdAt
      );

      db.prepare('UPDATE loans SET ipfs_cid = ?, updated_at = ? WHERE id = ?').run(ipfsRes.cid, createdAt, loanRow.id);

      recordSignatureAudit({
        userId: loanRow.borrower_id,
        signatureId: borrowerSigRow.id,
        loanId: loanRow.id,
        action: 'APPLIED_TO_PDF',
        details: `Borrower signature ${borrowerSigRow.id} embedded into confirmation PDF ${fileName} (CID=${ipfsRes.cid.slice(0, 16)}..., PDF_SHA256=${ipfsRes.sha256Hex.slice(0, 16)}...).`,
        actorId: req.user!.sub,
      });

      const ledgerBlock = await appendLedgerBlock({
        loanId: loanRow.id,
        eventType: 'IPFS_AGREEMENT_ANCHORED',
        actorDid: req.user!.did,
        payload: {
          cid: ipfsRes.cid,
          fileName,
          sizeBytes: ipfsRes.sizeBytes,
          pdfSha256: ipfsRes.sha256Hex,
          storageMode: ipfsRes.storageMode,
          externalVerified: ipfsRes.externalVerified,
          borrowerSignatureId: borrowerSigRow.id,
          borrowerSignatureStatus: borrowerSigRow.status,
          borrowerSignatureSha256: borrowerSigRow.sha256_hex,
        },
      });

      const docRow = db.prepare('SELECT * FROM ipfs_documents WHERE id = ?').get(docId);
      res.status(201).json({
        document: docRow,
        ledgerBlock,
        externalVerified: ipfsRes.externalVerified,
        pinataError: ipfsRes.pinataError || '',
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to generate and store agreement to IPFS.' });
    }
  });

  app.post('/api/ipfs/upload', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const loanId = typeof req.body.loanId === 'string' ? req.body.loanId.trim() : '';
      const rawName = typeof req.body.fileName === 'string' ? req.body.fileName.trim() : 'document.pdf';
      const base64Data = typeof req.body.base64Data === 'string' ? req.body.base64Data.trim() : '';

      if (!loanId || !base64Data) {
        res.status(400).json({ error: 'Loan ID and PDF file data are required.' });
        return;
      }

      const loanRow = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as any;
      if (!loanRow) {
        res.status(404).json({ error: 'Loan not found.' });
        return;
      }
      if (req.user!.role === 'borrower' && loanRow.borrower_id !== req.user!.sub) {
        res.status(403).json({ error: 'Borrowers can only attach documents to their own loans.' });
        return;
      }

      const cleanedBase64 = base64Data.replace(/^data:application\/pdf;base64,/, '');
      const buffer = Buffer.from(cleanedBase64, 'base64');
      if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
        res.status(400).json({ error: 'PDF size must be between 1 byte and 5 MB.' });
        return;
      }
      if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
        res.status(400).json({ error: 'Invalid file format. Only valid PDF files (%PDF-) are accepted.' });
        return;
      }

      const safeFileName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'loan-document.pdf';
      const ipfsRes = await storeToIpfs(buffer, safeFileName, 'application/pdf');
      const docId = `DOC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const createdAt = new Date().toISOString();

      db.prepare(
        `INSERT INTO ipfs_documents (
          id, cid, loan_id, file_name, doc_type, mime_type, size_bytes, sha256_hex, storage_mode, external_verified, pinata_error, gateway_url, uploaded_by_did, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        docId,
        ipfsRes.cid,
        loanId,
        safeFileName,
        'Uploaded PDF Document',
        'application/pdf',
        ipfsRes.sizeBytes,
        ipfsRes.sha256Hex,
        ipfsRes.storageMode,
        ipfsRes.externalVerified ? 1 : 0,
        ipfsRes.pinataError || '',
        ipfsRes.gatewayUrl,
        req.user!.did,
        createdAt
      );

      db.prepare('UPDATE loans SET ipfs_cid = ?, updated_at = ? WHERE id = ?').run(ipfsRes.cid, createdAt, loanId);

      const ledgerBlock = await appendLedgerBlock({
        loanId,
        eventType: 'IPFS_AGREEMENT_ANCHORED',
        actorDid: req.user!.did,
        payload: {
          cid: ipfsRes.cid,
          fileName: safeFileName,
          sizeBytes: ipfsRes.sizeBytes,
          sha256Hex: ipfsRes.sha256Hex,
          storageMode: ipfsRes.storageMode,
          externalVerified: ipfsRes.externalVerified,
        },
      });

      const docRow = db.prepare('SELECT * FROM ipfs_documents WHERE id = ?').get(docId);
      res.status(201).json({
        document: docRow,
        ledgerBlock,
        externalVerified: ipfsRes.externalVerified,
        pinataError: ipfsRes.pinataError || '',
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'IPFS upload failed.' });
    }
  });

  function canAccessIpfsMetadata(req: AuthenticatedRequest, docMeta: any): boolean {
    if (req.user!.role !== 'borrower') return true;
    if (!docMeta) return false;
    if (docMeta.uploaded_by_did === req.user!.did) return true;
    if (docMeta.loan_id) {
      const loan = db.prepare('SELECT borrower_id FROM loans WHERE id = ?').get(docMeta.loan_id) as any;
      if (loan && loan.borrower_id === req.user!.sub) return true;
    }
    return false;
  }

  app.get('/api/ipfs/retrieve/:cid', requireAuth, async (req: AuthenticatedRequest, res) => {
    const cid = req.params.cid.replace(/[^a-zA-Z0-9]/g, '');
    const docMeta = db.prepare('SELECT * FROM ipfs_documents WHERE cid = ?').get(cid) as any;
    if (req.user!.role === 'borrower' && !canAccessIpfsMetadata(req, docMeta)) {
      res.status(403).json({ error: 'Borrowers can only retrieve their own loan or receipt documents.' });
      return;
    }
    const retrieved = await retrieveFromIpfsWithIntegrity(cid, docMeta?.sha256_hex, docMeta?.gateway_url);
    if (!retrieved) {
      res.status(404).json({ error: 'CID not found in local IPFS blockstore or external Pinata gateway.' });
      return;
    }
    if (!retrieved.integrityMatches) {
      res.status(409).json({ error: 'Retrieved IPFS payload failed SHA-256 content integrity check.' });
      return;
    }

    const fileName = docMeta?.file_name || `${cid}.pdf`;
    res.setHeader('Content-Type', docMeta?.mime_type || 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    res.setHeader('X-IPFS-CID', cid);
    res.setHeader('X-IPFS-Source', retrieved.source);
    res.setHeader('X-Content-SHA256', retrieved.computedSha256);
    res.send(retrieved.buffer);
  });

  app.get('/api/ipfs/inspect/:cid', requireAuth, async (req: AuthenticatedRequest, res) => {
    const cid = req.params.cid.replace(/[^a-zA-Z0-9]/g, '');
    const docMeta = db.prepare('SELECT * FROM ipfs_documents WHERE cid = ?').get(cid) as any;
    if (req.user!.role === 'borrower' && !canAccessIpfsMetadata(req, docMeta)) {
      res.status(403).json({ error: 'Borrowers can only inspect their own loan documents.' });
      return;
    }
    const retrieved = await retrieveFromIpfsWithIntegrity(cid, docMeta?.sha256_hex, docMeta?.gateway_url);
    if (!docMeta && !retrieved) {
      res.status(404).json({ error: 'No document found matching that CID.' });
      return;
    }
    const recomputedCid = retrieved ? computeIpfsCidV1(retrieved.buffer).cid : null;
    res.json({
      found: true,
      cid,
      metadata: docMeta || null,
      verifiedBytes: retrieved ? retrieved.buffer.length : 0,
      computedSha256: retrieved?.computedSha256 || null,
      computedRawCid: recomputedCid,
      integrityMatches: retrieved ? retrieved.integrityMatches : false,
      retrievalSource: retrieved?.source || 'unavailable',
      externalVerified: Boolean(docMeta?.external_verified),
    });
  });

  // ---------------- UNIFIED LENDER / ADMIN DASHBOARD API ----------------
  app.get('/api/lender/overview', requireAuth, requireRole(['lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const loans = db.prepare('SELECT * FROM loans ORDER BY created_at DESC').all().map(formatLoanRow);
    const borrowerRows = db
      .prepare(`SELECT * FROM users WHERE role = 'borrower' ORDER BY created_at DESC`)
      .all() as any[];

    const profiles = db.prepare('SELECT * FROM user_profiles').all() as any[];
    const profileMap = new Map(profiles.map((p) => [p.user_id, formatProfileRow(p)]));

    const identities = db.prepare('SELECT * FROM identity_verifications').all() as any[];
    const identityMap = new Map(identities.map((i) => [i.user_id, formatIdentityRow(i)]));

    const sigRows = db.prepare('SELECT * FROM user_signatures').all() as any[];
    const sigMap = new Map(sigRows.map((s) => [s.user_id, formatSignatureRow(s)]));

    const allDocs = db.prepare('SELECT * FROM loan_documents ORDER BY uploaded_at DESC').all() as any[];
    const repayments = getEnrichedRepayments();
    const repaymentSchedules = getEnrichedSchedules();
    const paymentReceipts = db
      .prepare('SELECT * FROM payment_receipts ORDER BY generated_at DESC')
      .all() as any[];
    const notificationDeliveryLogs = db
      .prepare('SELECT * FROM notification_delivery_logs ORDER BY created_at DESC LIMIT 120')
      .all() as any[];
    const providerStatus = getNotificationProviderStatus();
    const contractExecutions = db
      .prepare('SELECT * FROM contract_executions ORDER BY timestamp DESC')
      .all() as any[];
    const ipfsDocuments = db.prepare('SELECT * FROM ipfs_documents ORDER BY created_at DESC').all() as any[];
    const notifications = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(req.user!.sub);

    const blocksAsc = db.prepare('SELECT * FROM ledger_blocks ORDER BY block_index ASC').all() as any[];
    const mappedBlocksAsc: LedgerBlock[] = blocksAsc.map((r) => ({
      blockIndex: r.block_index,
      txId: r.tx_id,
      loanId: r.loan_id,
      eventType: r.event_type,
      actorDid: r.actor_did,
      timestamp: r.timestamp,
      payloadJson: r.payload_json,
      previousHash: r.previous_hash,
      currentHash: r.current_hash,
      signature: r.signature,
    }));
    const verification = verifyLedgerChain(mappedBlocksAsc);

    const userMap = new Map<string, any>();
    for (const u of borrowerRows) {
      userMap.set(u.id, sanitizeUserRow(u));
    }

    const borrowers = borrowerRows.map((u) => {
      const userLoans = loans.filter((l) => l.borrowerId === u.id);
      const userDocs = allDocs.filter((d) => d.user_id === u.id);
      return {
        ...sanitizeUserRow(u),
        profile: profileMap.get(u.id) || null,
        identity: identityMap.get(u.id) || null,
        signature: sigMap.get(u.id) || null,
        creditScore: getBorrowerCreditScoreRecord(u.id),
        loanCount: userLoans.length,
        activeLoanCount: userLoans.filter((l) => l.status === 'Disbursed').length,
        documentCount: userDocs.length,
        verifiedDocCount: userDocs.filter((d) => d.status === 'Verified').length,
        loans: userLoans,
      };
    });

    const enrichedDocuments = allDocs.map((d) => {
      const owner = userMap.get(d.user_id);
      return {
        ...d,
        borrowerName: owner?.fullName || 'Unknown Borrower',
        borrowerEmail: owner?.email || '',
        borrowerDid: owner?.did || '',
      };
    });

    const signatureAuditEvents = db
      .prepare('SELECT * FROM signature_audit_events ORDER BY timestamp DESC LIMIT 100')
      .all() as any[];

    const signatures = sigRows.map((s) => {
      const owner = userMap.get(s.user_id);
      const borrowerLoans = loans.filter((l) => l.borrowerId === s.user_id);
      return {
        ...formatSignatureRow(s)!,
        borrowerName: owner?.fullName || 'Unknown User',
        borrowerEmail: owner?.email || '',
        borrowerDid: owner?.did || '',
        associatedLoans: borrowerLoans.map((l) => ({
          id: l.id,
          status: l.status,
          requestedAmount: l.requestedAmount,
          ipfsCid: l.ipfsCid,
        })),
      };
    });

    const failedRepayments = contractExecutions.filter(
      (c) => c.method_name === 'recordRepayment' && c.status === 'REVERTED'
    );

    const paymentTransactionsRaw = db
      .prepare(
        `SELECT pt.*, u.full_name as borrower_name
         FROM payment_transactions pt
         LEFT JOIN users u ON pt.borrower_id = u.id
         ORDER BY pt.initiated_at DESC LIMIT 150`
      )
      .all() as any[];
    const paymentTransactions = paymentTransactionsRaw.map(formatPaymentTransactionRow);

    const paymentMandatesRaw = db
      .prepare(
        `SELECT pm.*, u.full_name as borrower_name
         FROM payment_mandates pm
         LEFT JOIN users u ON pm.borrower_id = u.id
         ORDER BY pm.created_at DESC`
      )
      .all() as any[];
    const paymentMandates = paymentMandatesRaw.map((m) => ({
      id: m.id,
      borrowerId: m.borrower_id,
      borrowerName: m.borrower_name,
      loanId: m.loan_id,
      maxDebitAmount: Number(m.max_debit_amount),
      frequency: m.frequency,
      paymentChannel: m.payment_channel,
      status: m.status,
      consentConfirmed: Boolean(m.consent_confirmed),
      consentTimestamp: m.consent_timestamp,
      consentStatement: m.consent_statement,
      authorizationRef: m.authorization_ref,
      nextDebitDate: m.next_debit_date,
      lastExecutedAt: m.last_executed_at,
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    }));

    const creditDisputesRaw = db
      .prepare(
        `SELECT cd.*, u.full_name as borrower_name
         FROM credit_disputes cd
         LEFT JOIN users u ON cd.borrower_id = u.id
         ORDER BY cd.created_at DESC`
      )
      .all() as any[];
    const creditDisputes = creditDisputesRaw.map((d) => ({
      id: d.id,
      borrowerId: d.borrower_id,
      borrowerName: d.borrower_name,
      loanId: d.loan_id,
      scheduleId: d.schedule_id,
      disputeType: d.dispute_type,
      description: d.description,
      status: d.status,
      resolutionNote: d.resolution_note || '',
      resolvedBy: d.resolved_by || null,
      createdAt: d.created_at,
      updatedAt: d.updated_at,
    }));

    const auditLogsRaw = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 120').all() as any[];
    const auditLogs = auditLogsRaw.map((a) => ({
      id: a.id,
      actorId: a.actor_id,
      actorRole: a.actor_role,
      action: a.action,
      entityType: a.entity_type,
      entityId: a.entity_id,
      details: JSON.parse(a.details_json || '{}'),
      createdAt: a.created_at,
    }));

    const upcomingSchedulesList = repaymentSchedules.filter((s) => ['Upcoming', 'Due', 'Pending'].includes(s.status));
    const overdueSchedulesList = repaymentSchedules.filter((s) => s.status === 'Overdue');

    const stats = {
      totalBorrowers: borrowers.length,
      totalApplications: loans.length,
      pendingApplications: loans.filter((l) => l.status === 'Pending').length,
      approvedApplications: loans.filter((l) => ['Approved', 'Disbursed', 'Repaid'].includes(l.status)).length,
      rejectedApplications: loans.filter((l) => l.status === 'Rejected').length,
      totalRequestedAmount: loans.reduce((sum, l) => sum + Number(l.requestedAmount || 0), 0),
      totalApprovedAmount: loans
        .filter((l) => ['Approved', 'Disbursed', 'Repaid'].includes(l.status))
        .reduce((sum, l) => sum + Number(l.requestedAmount || 0), 0),
      totalDisbursedAmount: loans
        .filter((l) => ['Disbursed', 'Repaid'].includes(l.status))
        .reduce((sum, l) => sum + Number(l.requestedAmount || 0), 0),
      totalRepaidAmount: loans.reduce((sum, l) => sum + Number(l.totalRepaid || 0), 0),
      highRiskApplications: loans.filter((l) => l.riskCategory === 'High Risk').length,
      activeLoans: loans.filter((l) => l.status === 'Disbursed').length,
      completedLoans: loans.filter((l) => l.status === 'Repaid').length,
      pendingRepayments: loans.filter((l) => l.status === 'Disbursed' && l.outstandingBalance > 0).length,
      upcomingRepayments: upcomingSchedulesList.length,
      overdueRepayments: overdueSchedulesList.length,
      upcomingRepaymentAmount: upcomingSchedulesList.reduce((sum, s) => sum + Math.max(0, Number(s.amount || 0) - Number(s.paid_amount || 0)), 0),
      overdueRepaymentAmount: overdueSchedulesList.reduce((sum, s) => sum + Math.max(0, Number(s.amount || 0) - Number(s.paid_amount || 0)), 0),
      totalOutstandingBalance: loans
        .filter((l) => l.status === 'Disbursed')
        .reduce((sum, l) => sum + Number(l.outstandingBalance || 0), 0),
      openDisputes: creditDisputes.filter((d) => d.status === 'OPEN' || d.status === 'UNDER_REVIEW').length,
      activeMandates: paymentMandates.filter((m) => m.status === 'ACTIVE').length,
    };

    res.json({
      stats,
      loans,
      borrowers,
      documents: enrichedDocuments,
      signatures,
      signatureAuditEvents,
      repayments,
      repaymentSchedules,
      paymentTransactions,
      paymentMandates,
      creditDisputes,
      auditLogs,
      paymentReceipts,
      notificationDeliveryLogs,
      providerStatus,
      failedRepayments,
      ipfsDocuments,
      contractExecutions,
      contractArtifact: smartContractEngine.getArtifact(),
      ledgerBlocks: [...mappedBlocksAsc].reverse(),
      verification,
      notifications,
      mlReport: creditRiskModel.getEvaluationReport(),
      integrationStatus: {
        bureauConfigured: isCreditBureauConfigured(),
        paymentGatewayConfigured: isPaymentGatewayConfigured(),
        gatewayProvider: getGatewayProviderLabel(),
        blockchainMode: process.env.BLOCKCHAIN_RPC_URL ? 'RPC_CONFIGURED' : 'SIMULATED_PERMISSIONED_LEDGER',
        geminiConfigured: Boolean(
          process.env.GEMINI_API_KEY &&
            process.env.GEMINI_API_KEY.trim().length > 15 &&
            !process.env.GEMINI_API_KEY.trim().startsWith('MY_')
        ),
      },
    });
  });

  app.get('/api/lender/reports/export', requireAuth, requireRole(['lender', 'admin']), (_req: AuthenticatedRequest, res) => {
    const loans = db.prepare('SELECT * FROM loans ORDER BY created_at DESC').all().map(formatLoanRow);
    const repayments = getEnrichedRepayments();
    const schedules = getEnrichedSchedules();
    const format = String(_req.query.format || 'csv').toLowerCase();

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', 'attachment; filename="fintrust-lender-portfolio-report.json"');
      res.json({
        exportedAt: new Date().toISOString(),
        totalLoans: loans.length,
        loans,
        repayments,
        schedules,
      });
      return;
    }

    const esc = (v: unknown) => {
      const s = String(v ?? '').replace(/"/g, '""');
      return `"${s}"`;
    };
    const header = [
      'Loan ID',
      'Borrower',
      'Purpose',
      'Status',
      'Risk Category',
      'Requested Amount',
      'Total Repaid',
      'Outstanding Balance',
      'Tenure Months',
      'Lender',
      'Decision Reason',
      'Created At',
    ].join(',');
    const rows = loans.map((l) =>
      [
        l.id,
        l.borrowerName,
        l.purpose,
        l.status,
        l.riskCategory,
        l.requestedAmount,
        l.totalRepaid,
        l.outstandingBalance,
        l.loanTenureMonths,
        l.lenderName || '',
        l.decisionReason || '',
        l.createdAt,
      ]
        .map(esc)
        .join(',')
    );
    const csv = [header, ...rows].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="fintrust-lender-portfolio-report.csv"');
    res.send(csv);
  });

  // Backwards-compatible alias for Lender/Admin
  app.get('/api/admin/overview', requireAuth, requireRole(['lender', 'admin']), (_req, res) => {
    const users = db.prepare('SELECT * FROM users ORDER BY created_at DESC').all().map(sanitizeUserRow);
    const loans = db.prepare('SELECT * FROM loans ORDER BY created_at DESC').all().map(formatLoanRow);
    const blocksRows = db.prepare('SELECT * FROM ledger_blocks ORDER BY block_index ASC').all() as any[];
    const blocks: LedgerBlock[] = blocksRows.map((r) => ({
      blockIndex: r.block_index,
      txId: r.tx_id,
      loanId: r.loan_id,
      eventType: r.event_type,
      actorDid: r.actor_did,
      timestamp: r.timestamp,
      payloadJson: r.payload_json,
      previousHash: r.previous_hash,
      currentHash: r.current_hash,
      signature: r.signature,
    }));
    const verification = verifyLedgerChain(blocks);
    const documents = db.prepare('SELECT * FROM ipfs_documents ORDER BY created_at DESC').all();
    const userDocuments = db.prepare('SELECT * FROM loan_documents ORDER BY uploaded_at DESC').all();
    const contractExecutions = db.prepare('SELECT * FROM contract_executions ORDER BY timestamp DESC').all();

    res.json({
      users,
      loans,
      ledgerCount: blocks.length,
      verification,
      documents,
      userDocuments,
      contractExecutions,
      recentTimeline: [...blocks].reverse().slice(0, 20),
    });
  });

  // ---------------- AUDITOR READ-ONLY & CRYPTOGRAPHIC AUDIT SUITE ----------------
  function loadAllLedgerBlocksAsc(): { raw: any[]; blocks: LedgerBlock[] } {
    const raw = db.prepare('SELECT * FROM ledger_blocks ORDER BY block_index ASC').all() as any[];
    const blocks: LedgerBlock[] = raw.map((r) => ({
      blockIndex: r.block_index,
      txId: r.tx_id,
      loanId: r.loan_id,
      eventType: r.event_type,
      actorDid: r.actor_did,
      timestamp: r.timestamp,
      payloadJson: r.payload_json,
      previousHash: r.previous_hash,
      currentHash: r.current_hash,
      signature: r.signature,
    }));
    return { raw, blocks };
  }

  function buildLoanTimelineStages(loanId: string) {
    const loanRow = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as any;
    if (!loanRow) return null;
    const borrowerRow = db.prepare('SELECT * FROM users WHERE id = ?').get(loanRow.borrower_id) as any;
    const identityRow = db
      .prepare('SELECT * FROM identity_verifications WHERE user_id = ?')
      .get(loanRow.borrower_id) as any;
    const blocks = db
      .prepare('SELECT * FROM ledger_blocks WHERE loan_id = ? ORDER BY block_index ASC')
      .all(loanId) as any[];
    const regBlock = db
      .prepare(
        `SELECT * FROM ledger_blocks WHERE event_type = 'BORROWER_REGISTERED' AND actor_did = ? ORDER BY block_index ASC LIMIT 1`
      )
      .get(loanRow.borrower_did) as any;
    const contractExecs = db
      .prepare('SELECT * FROM contract_executions WHERE loan_id = ? ORDER BY timestamp ASC')
      .all(loanId) as any[];
    const repayments = db
      .prepare('SELECT * FROM repayments WHERE loan_id = ? ORDER BY created_at ASC')
      .all(loanId) as any[];
    const ipfsDocs = db
      .prepare('SELECT * FROM ipfs_documents WHERE loan_id = ? ORDER BY created_at ASC')
      .all(loanId) as any[];

    const findBlock = (type: string) => blocks.find((b) => b.event_type === type);
    const appliedBlock = findBlock('LOAN_APPLIED');
    const aiBlock = findBlock('AI_RISK_ASSESSED');
    const approvedBlock = findBlock('LOAN_APPROVED');
    const rejectedBlock = findBlock('LOAN_REJECTED');
    const decisionBlock = approvedBlock || rejectedBlock;
    const disbursedBlock = findBlock('LOAN_DISBURSED');
    const repaymentBlocks = blocks.filter((b) => b.event_type === 'REPAYMENT_COMPLETED');
    const isRejected = loanRow.status === 'Rejected';

    const decisionExec = contractExecs.find(
      (c) => ['approveLoan', 'rejectLoan', 'disburseLoan'].includes(c.method_name) && c.status === 'SUCCESS'
    );
    const disburseExec = contractExecs.find((c) => c.method_name === 'disburseLoan' && c.status === 'SUCCESS');

    const stages = [
      {
        stageNumber: 1,
        key: 'BORROWER_REGISTRATION',
        title: 'Borrower Registration',
        occurred: Boolean(borrowerRow),
        status: borrowerRow ? 'COMPLETED' : 'PENDING',
        timestamp: regBlock?.timestamp || borrowerRow?.created_at || null,
        actorDid: loanRow.borrower_did,
        txId: regBlock?.tx_id || null,
        details: borrowerRow
          ? `${borrowerRow.full_name} registered (${borrowerRow.email}) with DID ${loanRow.borrower_did}`
          : 'Borrower registration pending',
      },
      {
        stageNumber: 2,
        key: 'IDENTITY_VERIFICATION',
        title: 'Identity Verification',
        occurred: borrowerRow?.identity_status === 'Verified',
        status: borrowerRow?.identity_status === 'Verified' ? 'COMPLETED' : 'PENDING',
        timestamp:
          borrowerRow?.identity_status === 'Verified'
            ? identityRow?.credential_timestamp || identityRow?.updated_at || borrowerRow?.updated_at || null
            : null,
        actorDid: loanRow.borrower_did,
        txId: null,
        details:
          borrowerRow?.identity_status === 'Verified'
            ? `Digital KYC verified (Ref: ${identityRow?.demo_aadhaar_ref || 'Verified'}, Name Match: ${identityRow?.name_match_status || 'Matched'})`
            : `Identity verification status: ${borrowerRow?.identity_status || 'Not Started'}`,
      },
      {
        stageNumber: 3,
        key: 'LOAN_APPLICATION',
        title: 'Loan Application',
        occurred: Boolean(appliedBlock || loanRow),
        status: 'COMPLETED',
        timestamp: appliedBlock?.timestamp || loanRow.created_at,
        actorDid: loanRow.borrower_did,
        txId: appliedBlock?.tx_id || null,
        details: `Requested ₹${Number(loanRow.requested_amount).toLocaleString('en-IN')} for ${loanRow.loan_tenure_months} months (${loanRow.purpose})`,
      },
      {
        stageNumber: 4,
        key: 'AI_RISK_ASSESSMENT',
        title: 'AI Risk Assessment',
        occurred: Boolean(aiBlock || loanRow.risk_category),
        status: aiBlock || loanRow.risk_category ? 'COMPLETED' : 'PENDING',
        timestamp: aiBlock?.timestamp || loanRow.created_at,
        actorDid: aiBlock?.actor_did || 'did:fintrust:ml-engine:rf-v1',
        txId: aiBlock?.tx_id || null,
        details: `Random Forest scored as ${loanRow.risk_category}`,
      },
      {
        stageNumber: 5,
        key: 'LENDER_DECISION',
        title: 'Lender Approval / Rejection',
        occurred: Boolean(decisionBlock || ['Approved', 'Rejected', 'Disbursed', 'Repaid'].includes(loanRow.status)),
        status: rejectedBlock || isRejected ? 'REJECTED' : decisionBlock || ['Approved', 'Disbursed', 'Repaid'].includes(loanRow.status) ? 'COMPLETED' : 'PENDING',
        timestamp: decisionBlock?.timestamp || (loanRow.lender_id ? loanRow.updated_at : null),
        actorDid: loanRow.lender_did || decisionBlock?.actor_did || null,
        txId: decisionBlock?.tx_id || null,
        details: decisionBlock || loanRow.lender_name
          ? `${isRejected ? 'Rejected' : 'Approved'} by ${loanRow.lender_name || 'Lender'}: ${loanRow.decision_reason || ''}`
          : 'Awaiting Lender/Admin underwriting decision',
      },
      {
        stageNumber: 6,
        key: 'SMART_CONTRACT_EXECUTION',
        title: 'Smart Contract Execution',
        occurred: Boolean(decisionExec),
        status: decisionExec ? (isRejected ? 'REJECTED' : 'COMPLETED') : isRejected ? 'SKIPPED' : 'PENDING',
        timestamp: decisionExec?.timestamp || null,
        actorDid: decisionExec?.caller_address || null,
        txId: decisionExec?.tx_hash || null,
        details: decisionExec
          ? `${decisionExec.method_name}() confirmed on FinTrustLoanManager.sol (Block #${decisionExec.block_number})`
          : 'Smart contract approval/disbursement method not yet executed',
      },
      {
        stageNumber: 7,
        key: 'SIMULATED_DISBURSEMENT',
        title: 'Simulated Disbursement',
        occurred: Boolean(disbursedBlock || ['Disbursed', 'Repaid'].includes(loanRow.status)),
        status:
          disbursedBlock || ['Disbursed', 'Repaid'].includes(loanRow.status)
            ? 'COMPLETED'
            : isRejected
              ? 'SKIPPED'
              : 'PENDING',
        timestamp: disbursedBlock?.timestamp || disburseExec?.timestamp || null,
        actorDid: disbursedBlock?.actor_did || loanRow.lender_did || null,
        txId: disbursedBlock?.tx_id || disburseExec?.tx_hash || null,
        details:
          disbursedBlock || ['Disbursed', 'Repaid'].includes(loanRow.status)
            ? `Disbursed ₹${Number(loanRow.requested_amount).toLocaleString('en-IN')} to wallet ${loanRow.borrower_wallet}`
            : isRejected
              ? 'Not applicable (loan application was rejected)'
              : 'Loan not yet disbursed',
      },
      {
        stageNumber: 8,
        key: 'REPAYMENT',
        title: 'Repayment',
        occurred: repayments.length > 0 || repaymentBlocks.length > 0,
        status:
          repayments.length > 0 || repaymentBlocks.length > 0
            ? 'COMPLETED'
            : isRejected
              ? 'SKIPPED'
              : 'PENDING',
        timestamp: repayments.length > 0 ? repayments[repayments.length - 1].created_at : repaymentBlocks[0]?.timestamp || null,
        actorDid: repaymentBlocks[0]?.actor_did || loanRow.borrower_did,
        txId: repayments.length > 0 ? repayments[repayments.length - 1].ledger_tx_id : null,
        details:
          repayments.length > 0
            ? `${repayments.length} repayment(s) recorded totaling ₹${Number(loanRow.total_repaid).toLocaleString('en-IN')}; remaining balance ₹${Number(loanRow.outstanding_balance).toLocaleString('en-IN')}`
            : isRejected
              ? 'Not applicable (loan rejected)'
              : 'No repayments posted yet',
      },
      {
        stageNumber: 9,
        key: 'LOAN_COMPLETION',
        title: 'Loan Completion',
        occurred: loanRow.status === 'Repaid' && Number(loanRow.outstanding_balance) <= 0,
        status:
          loanRow.status === 'Repaid' && Number(loanRow.outstanding_balance) <= 0
            ? 'COMPLETED'
            : isRejected
              ? 'SKIPPED'
              : 'PENDING',
        timestamp:
          loanRow.status === 'Repaid' && Number(loanRow.outstanding_balance) <= 0 ? loanRow.updated_at : null,
        actorDid: loanRow.borrower_did,
        txId: loanRow.status === 'Repaid' && repayments.length > 0 ? repayments[repayments.length - 1].ledger_tx_id : null,
        details:
          loanRow.status === 'Repaid' && Number(loanRow.outstanding_balance) <= 0
            ? `Loan fully settled (${ipfsDocs.length} IPFS document(s) anchored)`
            : isRejected
              ? 'Closed as Rejected'
              : `Outstanding balance remaining: ₹${Number(loanRow.outstanding_balance).toLocaleString('en-IN')}`,
      },
    ];

    return {
      loan: formatLoanRow(loanRow),
      stages,
      completedStages: stages.filter((s) => s.occurred).length,
      totalStages: stages.length,
    };
  }

  app.get('/api/auditor/overview', requireAuth, requireRole(['auditor']), (_req: AuthenticatedRequest, res) => {
    const { raw: rawBlocks, blocks } = loadAllLedgerBlocksAsc();
    const verification = verifyLedgerChain(blocks);
    const loans = db.prepare('SELECT * FROM loans ORDER BY created_at DESC').all().map(formatLoanRow);
    const repayments = getEnrichedRepayments();
    const repaymentSchedules = getEnrichedSchedules();
    const paymentReceipts = db
      .prepare('SELECT * FROM payment_receipts ORDER BY generated_at DESC')
      .all() as any[];
    const notificationDeliveryLogs = db
      .prepare('SELECT * FROM notification_delivery_logs ORDER BY created_at DESC LIMIT 120')
      .all() as any[];
    const providerStatus = getNotificationProviderStatus();
    const contractExecutions = db
      .prepare('SELECT * FROM contract_executions ORDER BY timestamp DESC')
      .all() as any[];
    const ipfsDocuments = db.prepare('SELECT * FROM ipfs_documents ORDER BY created_at DESC').all() as any[];
    const uploadedDocuments = db.prepare('SELECT * FROM loan_documents ORDER BY uploaded_at DESC').all() as any[];
    const users = db.prepare('SELECT * FROM users ORDER BY created_at DESC').all() as any[];
    const identities = db.prepare('SELECT * FROM identity_verifications').all() as any[];
    const signatures = db.prepare('SELECT * FROM user_signatures').all() as any[];
    const auditEvents = db
      .prepare('SELECT * FROM auditor_audit_events ORDER BY timestamp DESC LIMIT 100')
      .all() as any[];
    const signatureAuditEvents = db
      .prepare('SELECT * FROM signature_audit_events ORDER BY timestamp DESC LIMIT 80')
      .all() as any[];
    const biometricAuditEvents = db
      .prepare('SELECT * FROM biometric_audit_events ORDER BY timestamp DESC LIMIT 80')
      .all() as any[];
    const documentAuditEvents = db
      .prepare('SELECT * FROM document_audit_events ORDER BY timestamp DESC LIMIT 80')
      .all() as any[];
    const loginActivity = db
      .prepare('SELECT * FROM login_activity ORDER BY timestamp DESC LIMIT 80')
      .all() as any[];

    const identityMap = new Map(identities.map((i) => [i.user_id, formatIdentityRow(i)]));
    const sigMap = new Map(signatures.map((s) => [s.user_id, formatSignatureRow(s)]));

    const identityAudit = users.map((u) => {
      const sanitized = sanitizeUserRow(u);
      const credVerification = verifyIdentityCredential(sanitized.credential);
      return {
        ...sanitized,
        credentialVerification: credVerification,
        kyc: identityMap.get(u.id) || null,
        signature: sigMap.get(u.id) || null,
      };
    });

    const systemActivityLogs = [
      ...auditEvents.map((e) => ({
        id: e.id,
        category: 'AUDITOR',
        eventType: e.event_type,
        actor: e.actor_did,
        targetId: e.loan_id || e.target_id || '-',
        status: e.status,
        summary: e.details_json,
        timestamp: e.timestamp,
      })),
      ...notificationDeliveryLogs.map((e) => ({
        id: e.id,
        category: 'NOTIFICATION',
        eventType: `${e.trigger_type}_${e.channel}`,
        actor: e.user_id,
        targetId: e.receipt_id || e.schedule_id || e.loan_id || '-',
        status: e.status,
        summary: `${e.channel} -> ${e.recipient || 'n/a'} (${e.provider}): ${e.payload_summary}`,
        timestamp: e.created_at,
      })),
      ...signatureAuditEvents.map((e) => ({
        id: e.id,
        category: 'SIGNATURE',
        eventType: e.action,
        actor: e.actor_id,
        targetId: e.loan_id || e.signature_id || e.user_id,
        status: 'RECORDED',
        summary: e.details,
        timestamp: e.timestamp,
      })),
      ...biometricAuditEvents.map((e) => ({
        id: e.id,
        category: 'BIOMETRIC',
        eventType: e.event_type,
        actor: e.user_id,
        targetId: e.credential_id || '-',
        status: e.event_type.includes('FAIL') ? 'FAILED' : 'RECORDED',
        summary: e.details,
        timestamp: e.timestamp,
      })),
      ...documentAuditEvents.map((e) => ({
        id: e.id,
        category: 'DOCUMENT',
        eventType: e.classification_result,
        actor: e.user_id,
        targetId: e.doc_id,
        status: e.status,
        summary: `${e.file_name}: ${e.reason}`,
        timestamp: e.timestamp,
      })),
      ...loginActivity.map((e) => ({
        id: e.id,
        category: 'AUTH',
        eventType: e.method,
        actor: e.user_id,
        targetId: '-',
        status: e.status,
        summary: e.device_label,
        timestamp: e.timestamp,
      })),
      ...(db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 80').all() as any[]).map((e) => ({
        id: e.id,
        category: 'CREDIT_PAYMENT_AUDIT',
        eventType: e.action,
        actor: `${e.actor_role}:${e.actor_id}`,
        targetId: `${e.entity_type}:${e.entity_id}`,
        status: 'RECORDED',
        summary: e.details_json,
        timestamp: e.created_at,
      })),
    ]
      .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
      .slice(0, 220);

    const sandboxFindingsCount = auditEvents.filter((e) => e.event_type === 'TAMPER_SANDBOX_TEST').length;
    const tamperedProductionRows = rawBlocks.filter((r) => r.payload_json !== r.original_payload_json).length;

    const stats = {
      totalBlockchainRecords: blocks.length,
      verifiedRecords: verification.verifiedCount,
      failedVerificationRecords: verification.failedCount,
      tamperedRecordsDetected: Math.max(tamperedProductionRows, verification.mismatches.length),
      sandboxDetectionsLogged: sandboxFindingsCount,
      totalLoanTransactions:
        loans.length +
        repayments.length +
        contractExecutions.filter((c) => c.method_name === 'disburseLoan' && c.status === 'SUCCESS').length,
      smartContractExecutions: contractExecutions.length,
      successfulTransactions: contractExecutions.filter((c) => c.status === 'SUCCESS').length,
      failedTransactions: contractExecutions.filter((c) => c.status === 'REVERTED').length,
      documentsVerified: uploadedDocuments.filter((d) => d.status === 'Verified').length + ipfsDocuments.length,
      pendingAuditActivities:
        uploadedDocuments.filter((d) => ['Under Review', 'Uploaded'].includes(d.status)).length +
        loans.filter((l) => l.status === 'Pending').length,
    };

    const paymentTransactions = (
      db
        .prepare(
          `SELECT pt.*, u.full_name as borrower_name
           FROM payment_transactions pt
           LEFT JOIN users u ON pt.borrower_id = u.id
           ORDER BY pt.initiated_at DESC LIMIT 120`
        )
        .all() as any[]
    ).map(formatPaymentTransactionRow);

    const creditScoreHistory = db
      .prepare('SELECT * FROM credit_score_history ORDER BY created_at DESC LIMIT 100')
      .all();

    res.json({
      stats,
      ledgerBlocks: [...blocks].reverse(),
      verification,
      loans,
      repayments,
      repaymentSchedules,
      paymentTransactions,
      creditScoreHistory,
      paymentReceipts,
      notificationDeliveryLogs,
      providerStatus,
      contractExecutions,
      contractArtifact: smartContractEngine.getArtifact(),
      ipfsDocuments,
      uploadedDocuments,
      identityAudit,
      auditEvents,
      systemActivityLogs,
    });
  });

  app.get('/api/auditor/loan-timeline/:loanId', requireAuth, requireRole(['auditor']), (req, res) => {
    const timeline = buildLoanTimelineStages(String(req.params.loanId || '').trim());
    if (!timeline) {
      res.status(404).json({ error: 'Loan not found.' });
      return;
    }
    res.json(timeline);
  });

  app.post('/api/auditor/verify-ledger', requireAuth, requireRole(['auditor']), (req: AuthenticatedRequest, res) => {
    const { blocks } = loadAllLedgerBlocksAsc();
    const verification = verifyLedgerChain(blocks);
    const auditEvent = recordAuditorEvent({
      actorId: req.user!.sub,
      actorDid: req.user!.did,
      eventType: 'LEDGER_VERIFICATION_RUN',
      status: verification.valid ? 'VERIFIED' : 'MISMATCH_FOUND',
      details: {
        checkedBlocks: verification.checkedBlocks,
        verifiedCount: verification.verifiedCount,
        failedCount: verification.failedCount,
        headHash: verification.headHash,
      },
    });
    res.json({ verification, auditEvent });
  });

  // Controlled Non-Destructive Tamper Detection Sandbox (never mutates production ledger_blocks!)
  app.post('/api/auditor/tamper-sandbox', requireAuth, requireRole(['auditor']), (req: AuthenticatedRequest, res) => {
    const { blocks } = loadAllLedgerBlocksAsc();
    if (blocks.length === 0) {
      res.status(400).json({ error: 'No blockchain blocks exist to test.' });
      return;
    }

    const requestedTxId = typeof req.body.txId === 'string' ? req.body.txId.trim() : '';
    const tamperedValue =
      typeof req.body.tamperedValue === 'string' && req.body.tamperedValue.trim()
        ? req.body.tamperedValue.trim().slice(0, 180)
        : 'ALTERED_SANDBOX_AMOUNT_999999';

    const targetIndex = requestedTxId
      ? blocks.findIndex((b) => b.txId === requestedTxId)
      : blocks.length - 1;
    const resolvedIdx = targetIndex >= 0 ? targetIndex : blocks.length - 1;

    // Clone blocks in memory — production database table ledger_blocks is NEVER modified
    const clonedBlocks: LedgerBlock[] = blocks.map((b) => ({ ...b }));
    const originalBlock = { ...blocks[resolvedIdx] };
    let parsedPayload: Record<string, unknown> = {};
    try {
      parsedPayload = JSON.parse(originalBlock.payloadJson);
    } catch {
      parsedPayload = { raw: originalBlock.payloadJson };
    }

    clonedBlocks[resolvedIdx].payloadJson = JSON.stringify({
      ...parsedPayload,
      sandboxTamperedValue: tamperedValue,
    });

    const sandboxVerification = verifyLedgerChain(clonedBlocks);
    const productionVerification = verifyLedgerChain(blocks);

    const auditEvent = recordAuditorEvent({
      actorId: req.user!.sub,
      actorDid: req.user!.did,
      eventType: 'TAMPER_SANDBOX_TEST',
      loanId: originalBlock.loanId,
      targetId: originalBlock.txId,
      status: sandboxVerification.valid ? 'NO_MISMATCH' : 'TAMPER_DETECTED',
      details: {
        txId: originalBlock.txId,
        blockIndex: originalBlock.blockIndex,
        tamperedValue,
        mismatchesDetected: sandboxVerification.mismatches.length,
        productionIntact: productionVerification.valid,
      },
    });

    res.json({
      targetTxId: originalBlock.txId,
      targetBlockIndex: originalBlock.blockIndex,
      originalBlock,
      mutatedTestBlock: clonedBlocks[resolvedIdx],
      sandboxVerification,
      productionVerification,
      productionIntact: productionVerification.valid,
      auditEvent,
    });
  });

  app.post('/api/auditor/verify-document/:docId', requireAuth, requireRole(['auditor']), async (req: AuthenticatedRequest, res) => {
    const docId = String(req.params.docId || '').trim();
    const now = new Date().toISOString();

    const ipfsDoc = db
      .prepare('SELECT * FROM ipfs_documents WHERE id = ? OR cid = ?')
      .get(docId, docId) as any;

    if (ipfsDoc) {
      const retrieved = await retrieveFromIpfsWithIntegrity(ipfsDoc.cid, ipfsDoc.sha256_hex, ipfsDoc.gateway_url);
      const recomputedCid = retrieved ? computeIpfsCidV1(retrieved.buffer).cid : null;
      const matches = Boolean(retrieved && retrieved.integrityMatches && recomputedCid === ipfsDoc.cid);

      recordAuditorEvent({
        actorId: req.user!.sub,
        actorDid: req.user!.did,
        eventType: 'DOCUMENT_INTEGRITY_CHECK',
        loanId: ipfsDoc.loan_id,
        targetId: ipfsDoc.id,
        status: matches ? 'MATCHED' : 'FAILED',
        details: {
          cid: ipfsDoc.cid,
          fileName: ipfsDoc.file_name,
          savedSha256: ipfsDoc.sha256_hex,
          computedSha256: retrieved?.computedSha256 || null,
          matches,
        },
      });

      res.json({
        verified: matches,
        matches,
        kind: 'ipfs',
        docId: ipfsDoc.id,
        loanId: ipfsDoc.loan_id,
        fileName: ipfsDoc.file_name,
        docType: ipfsDoc.doc_type,
        savedSha256: ipfsDoc.sha256_hex,
        computedSha256: retrieved?.computedSha256 || null,
        savedCid: ipfsDoc.cid,
        computedCid: recomputedCid,
        retrievalSource: retrieved?.source || 'missing',
        checkedAt: now,
      });
      return;
    }

    const loanDoc = db.prepare('SELECT * FROM loan_documents WHERE id = ?').get(docId) as any;
    if (!loanDoc) {
      res.status(404).json({ error: 'Document record not found.' });
      return;
    }

    const resolved = path.resolve(loanDoc.storage_path);
    let computedSha256: string | null = null;
    let computedCid: string | null = null;
    if (resolved.startsWith(USER_DOCS_DIR + path.sep) && fs.existsSync(resolved)) {
      const bytes = fs.readFileSync(resolved);
      computedSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      if (loanDoc.ipfs_cid) {
        computedCid = computeIpfsCidV1(bytes).cid;
      }
    }

    const shaMatch = Boolean(computedSha256 && computedSha256 === loanDoc.sha256_hex);
    const cidMatch = !loanDoc.ipfs_cid || computedCid === loanDoc.ipfs_cid;
    const matches = shaMatch && cidMatch;

    recordAuditorEvent({
      actorId: req.user!.sub,
      actorDid: req.user!.did,
      eventType: 'DOCUMENT_INTEGRITY_CHECK',
      loanId: loanDoc.loan_id,
      targetId: loanDoc.id,
      status: matches ? 'MATCHED' : 'FAILED',
      details: {
        fileName: loanDoc.file_name,
        savedSha256: loanDoc.sha256_hex,
        computedSha256,
        matches,
      },
    });

    res.json({
      verified: matches,
      matches,
      kind: 'uploaded_document',
      docId: loanDoc.id,
      loanId: loanDoc.loan_id,
      fileName: loanDoc.file_name,
      docType: loanDoc.doc_type,
      savedSha256: loanDoc.sha256_hex,
      computedSha256,
      savedCid: loanDoc.ipfs_cid || null,
      computedCid,
      retrievalSource: computedSha256 ? 'local-vault' : 'missing',
      checkedAt: now,
    });
  });

  app.post('/api/auditor/verify-receipt/:receiptId', requireAuth, requireRole(['auditor']), (req: AuthenticatedRequest, res) => {
    const receipt = db
      .prepare('SELECT * FROM payment_receipts WHERE id = ? OR receipt_number = ?')
      .get(req.params.receiptId, req.params.receiptId) as any;
    if (!receipt) {
      res.status(404).json({ error: 'Payment receipt not found.' });
      return;
    }

    const resolvedPath = path.resolve(receipt.pdf_path || path.resolve(PAYMENT_RECEIPTS_DIR, `${receipt.receipt_number}.pdf`));
    let computedSha256: string | null = null;
    let computedCid: string | null = null;
    let matches = false;
    let filePresent = false;

    if (resolvedPath.startsWith(PAYMENT_RECEIPTS_DIR + path.sep) && fs.existsSync(resolvedPath)) {
      filePresent = true;
      const buf = fs.readFileSync(resolvedPath);
      computedSha256 = crypto.createHash('sha256').update(buf).digest('hex');
      computedCid = computeIpfsCidV1(buf).cid;
      matches = computedSha256 === receipt.sha256_hex && (!receipt.ipfs_cid || computedCid === receipt.ipfs_cid);
    }

    const now = new Date().toISOString();
    recordAuditorEvent({
      actorId: req.user!.sub,
      actorDid: req.user!.did,
      eventType: 'RECEIPT_INTEGRITY_CHECK',
      loanId: receipt.loan_id,
      targetId: receipt.receipt_number,
      status: matches ? 'VERIFIED' : 'MISMATCH',
      details: {
        receiptId: receipt.id,
        receiptNumber: receipt.receipt_number,
        savedSha256: receipt.sha256_hex,
        computedSha256,
        savedCid: receipt.ipfs_cid,
        computedCid,
        filePresent,
        matches,
      },
    });

    res.json({
      verified: matches,
      matches,
      receiptId: receipt.id,
      receiptNumber: receipt.receipt_number,
      loanId: receipt.loan_id,
      savedSha256: receipt.sha256_hex,
      computedSha256,
      savedCid: receipt.ipfs_cid,
      computedCid,
      filePresent,
      checkedAt: now,
    });
  });

  app.get('/api/auditor/report/:loanId', requireAuth, requireRole(['auditor']), (req: AuthenticatedRequest, res) => {
    const requestedLoanId = String(req.params.loanId || 'ALL').trim();
    const format = String(req.query.format || 'json').toLowerCase();
    const download = req.query.download !== '0';
    const auditTimestamp = new Date().toISOString();

    const { blocks } = loadAllLedgerBlocksAsc();
    const verification = verifyLedgerChain(blocks);
    const allLoans = db.prepare('SELECT * FROM loans ORDER BY created_at DESC').all().map(formatLoanRow);
    const targetLoans =
      requestedLoanId === 'ALL' ? allLoans : allLoans.filter((l) => l.id === requestedLoanId);

    if (requestedLoanId !== 'ALL' && targetLoans.length === 0) {
      res.status(404).json({ error: 'Loan not found for audit report.' });
      return;
    }

    const loanIds = targetLoans.map((l) => l.id);
    const scopedBlocks =
      requestedLoanId === 'ALL' ? blocks : blocks.filter((b) => b.loanId === requestedLoanId);
    const contractExecutions = (
      db.prepare('SELECT * FROM contract_executions ORDER BY timestamp DESC').all() as any[]
    ).filter((c) => requestedLoanId === 'ALL' || loanIds.includes(c.loan_id));
    const repayments = (
      db.prepare('SELECT * FROM repayments ORDER BY created_at DESC').all() as any[]
    ).filter((r) => requestedLoanId === 'ALL' || loanIds.includes(r.loan_id));
    const ipfsDocuments = (
      db.prepare('SELECT * FROM ipfs_documents ORDER BY created_at DESC').all() as any[]
    ).filter((d) => requestedLoanId === 'ALL' || loanIds.includes(d.loan_id));
    const uploadedDocuments = (
      db.prepare('SELECT * FROM loan_documents ORDER BY uploaded_at DESC').all() as any[]
    ).filter((d) => requestedLoanId === 'ALL' || (d.loan_id && loanIds.includes(d.loan_id)));
    const tamperFindings = db
      .prepare(
        `SELECT * FROM auditor_audit_events WHERE event_type IN ('TAMPER_SANDBOX_TEST', 'LEDGER_VERIFICATION_RUN', 'DOCUMENT_INTEGRITY_CHECK') ORDER BY timestamp DESC LIMIT 40`
      )
      .all() as any[];

    const reportPayload = {
      reportId: `REP-AUD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      loanId: requestedLoanId,
      auditTimestamp,
      auditor: {
        id: req.user!.sub,
        name: req.user!.fullName,
        did: req.user!.did,
      },
      loanSummary: targetLoans,
      transactionHistory: {
        repayments,
        ledgerTransactions: scopedBlocks,
      },
      blockchainVerificationResults: {
        chainValid: verification.valid,
        checkedBlocks: verification.checkedBlocks,
        verifiedCount: verification.verifiedCount,
        failedCount: verification.failedCount,
        headHash: verification.headHash,
        validatorAddress: verification.validatorAddress,
        mismatches: verification.mismatches,
        scopedBlockStatuses: verification.blockStatuses.filter(
          (b) => requestedLoanId === 'ALL' || b.loanId === requestedLoanId
        ),
      },
      smartContractExecutionHistory: contractExecutions,
      documentIntegrityResults: {
        ipfsDocuments: ipfsDocuments.map((d) => ({
          id: d.id,
          loanId: d.loan_id,
          fileName: d.file_name,
          cid: d.cid,
          sha256: d.sha256_hex,
          storageMode: d.storage_mode,
        })),
        uploadedDocuments: uploadedDocuments.map((d) => ({
          id: d.id,
          loanId: d.loan_id,
          docType: d.doc_type,
          fileName: d.file_name,
          status: d.status,
          sha256: d.sha256_hex,
          ipfsCid: d.ipfs_cid,
        })),
      },
      tamperDetectionFindings: tamperFindings.map((f) => ({
        id: f.id,
        eventType: f.event_type,
        loanId: f.loan_id,
        targetId: f.target_id,
        status: f.status,
        details: JSON.parse(f.details_json || '{}'),
        timestamp: f.timestamp,
      })),
    };

    recordAuditorEvent({
      actorId: req.user!.sub,
      actorDid: req.user!.did,
      eventType: 'AUDIT_REPORT_DOWNLOADED',
      loanId: requestedLoanId === 'ALL' ? null : requestedLoanId,
      targetId: reportPayload.reportId,
      status: 'GENERATED',
      details: { format: format.toUpperCase(), loanCount: targetLoans.length },
    });

    if (format === 'pdf') {
      const pdf = new PDFDocument({ size: 'A4', margin: 45 });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `${download ? 'attachment' : 'inline'}; filename="fintrust-audit-${requestedLoanId}.pdf"`
      );
      pdf.pipe(res);

      pdf.rect(0, 0, pdf.page.width, 72).fill('#071326');
      pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(16).text('FINTRUST COMPLIANCE AUDIT REPORT', 45, 22);
      pdf.font('Helvetica').fontSize(9.5).fillColor('#93C5FD').text(`Report ID: ${reportPayload.reportId}  |  Scope: ${requestedLoanId}  |  Generated: ${auditTimestamp}`, 45, 44);

      let y = 92;
      const writeSection = (title: string, lines: string[]) => {
        if (y > 700) {
          pdf.addPage();
          y = 50;
        }
        pdf.fillColor('#0A1628').font('Helvetica-Bold').fontSize(11).text(title, 45, y);
        y += 16;
        pdf.font('Helvetica').fontSize(9).fillColor('#334155');
        for (const line of lines) {
          if (y > 750) {
            pdf.addPage();
            y = 50;
          }
          pdf.text(line, 45, y, { width: 505 });
          y += 13;
        }
        y += 10;
      };

      writeSection('1. AUDITOR & SCOPE METADATA', [
        `Auditor: ${req.user!.fullName} (${req.user!.did})`,
        `Audit Timestamp: ${auditTimestamp}`,
        `Loans Audited: ${targetLoans.length}`,
        ...targetLoans.slice(0, 6).map((l) => `• ${l.id} | ${l.borrowerName} | Status: ${l.status} | Principal: INR ${l.requestedAmount} | Outstanding: INR ${l.outstandingBalance}`),
      ]);

      writeSection('2. BLOCKCHAIN VERIFICATION RESULTS', [
        `Chain Integrity Valid: ${verification.valid ? 'YES (TAMPER-FREE)' : 'NO (MISMATCHES DETECTED)'}`,
        `Blocks Checked: ${verification.checkedBlocks} | Verified: ${verification.verifiedCount} | Failed: ${verification.failedCount}`,
        `Validator Signer: ${verification.validatorAddress}`,
        `Head Hash: ${verification.headHash}`,
      ]);

      writeSection('3. SMART CONTRACT EXECUTION HISTORY', [
        `Total Contract Calls in Scope: ${contractExecutions.length} (${contractExecutions.filter((c) => c.status === 'SUCCESS').length} SUCCESS / ${contractExecutions.filter((c) => c.status === 'REVERTED').length} REVERTED)`,
        ...contractExecutions.slice(0, 10).map((c) => `• [${c.status}] ${c.method_name}(${c.loan_id}) Block #${c.block_number} Tx ${String(c.tx_hash).slice(0, 22)}... ${c.revert_reason ? '| Revert: ' + c.revert_reason : ''}`),
      ]);

      writeSection('4. TRANSACTION & REPAYMENT HISTORY', [
        `Ledger Blocks in Scope: ${scopedBlocks.length} | Repayments: ${repayments.length}`,
        ...repayments.slice(0, 8).map((r) => `• ${r.id} | Loan ${r.loan_id} | Paid: INR ${r.amount} | Balance: INR ${r.remaining_balance} | Tx: ${r.ledger_tx_id}`),
      ]);

      writeSection('5. DOCUMENT INTEGRITY & TAMPER DETECTION FINDINGS', [
        `IPFS Anchored Docs: ${ipfsDocuments.length} | Uploaded Verification Docs: ${uploadedDocuments.length}`,
        ...ipfsDocuments.slice(0, 6).map((d) => `• IPFS ${d.file_name} | CID: ${d.cid} | SHA256: ${String(d.sha256_hex).slice(0, 20)}...`),
        `Logged Audit / Tamper Sandbox Checks: ${tamperFindings.length}`,
        ...tamperFindings.slice(0, 6).map((f) => `• [${f.status}] ${f.event_type} (${f.target_id || f.loan_id || 'CHAIN'}) @ ${f.timestamp}`),
      ]);

      pdf.end();
      return;
    }

    if (download) {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="fintrust-audit-${requestedLoanId}.json"`);
    }
    res.json(reportPayload);
  });

  // ---------------- AUTOMATED FINCHAIN CREDIT SCORE (FCCS), MANDATES, DISPUTES & PAYMENT WEBHOOKS ----------------
  app.get('/api/credit-score', requireAuth, (req: AuthenticatedRequest, res) => {
    const requestedUserId = String(req.query.userId || '').trim();
    const targetUserId =
      req.user!.role === 'borrower'
        ? req.user!.sub
        : requestedUserId || req.user!.sub;

    if (req.user!.role === 'borrower' && requestedUserId && requestedUserId !== req.user!.sub) {
      res.status(403).json({ error: 'Borrowers can only access their own FinChain Credit Score.' });
      return;
    }

    syncScheduleOverdueStatuses();
    const creditScore = getBorrowerCreditScoreRecord(targetUserId);
    const history = getBorrowerCreditScoreHistory(targetUserId);
    const repayments = getEnrichedRepayments('WHERE r.borrower_id = ?', [targetUserId]);
    const schedules = getEnrichedSchedules('WHERE s.borrower_id = ?', [targetUserId]);
    const disputes = db
      .prepare('SELECT * FROM credit_disputes WHERE borrower_id = ? ORDER BY created_at DESC')
      .all(targetUserId) as any[];
    const mandates = db
      .prepare('SELECT * FROM payment_mandates WHERE borrower_id = ? ORDER BY created_at DESC')
      .all(targetUserId) as any[];

    res.json({
      creditScore,
      history,
      repayments,
      schedules,
      disputes: disputes.map((d) => ({
        id: d.id,
        borrowerId: d.borrower_id,
        loanId: d.loan_id,
        scheduleId: d.schedule_id,
        disputeType: d.dispute_type,
        description: d.description,
        status: d.status,
        resolutionNote: d.resolution_note || '',
        resolvedBy: d.resolved_by || null,
        createdAt: d.created_at,
        updatedAt: d.updated_at,
      })),
      mandates: mandates.map((m) => ({
        id: m.id,
        borrowerId: m.borrower_id,
        loanId: m.loan_id,
        maxDebitAmount: Number(m.max_debit_amount),
        frequency: m.frequency,
        paymentChannel: m.payment_channel,
        status: m.status,
        consentConfirmed: Boolean(m.consent_confirmed),
        consentTimestamp: m.consent_timestamp,
        consentStatement: m.consent_statement,
        authorizationRef: m.authorization_ref,
        nextDebitDate: m.next_debit_date,
        lastExecutedAt: m.last_executed_at,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
      })),
      integrationStatus: {
        bureauConfigured: isCreditBureauConfigured(),
        paymentGatewayConfigured: isPaymentGatewayConfigured(),
        gatewayProvider: getGatewayProviderLabel(),
        blockchainMode: process.env.BLOCKCHAIN_RPC_URL ? 'RPC_CONFIGURED' : 'SIMULATED_PERMISSIONED_LEDGER',
        geminiConfigured: Boolean(
          process.env.GEMINI_API_KEY &&
            process.env.GEMINI_API_KEY.trim().length > 15 &&
            !process.env.GEMINI_API_KEY.trim().startsWith('MY_')
        ),
      },
    });
  });

  app.post('/api/credit-score/consent', requireAuth, requireRole(['borrower']), async (req: AuthenticatedRequest, res) => {
    try {
      const consentAccepted = Boolean(req.body.consentAccepted);
      if (!consentAccepted) {
        res.status(400).json({ error: 'Explicit authorization consent is required.' });
        return;
      }
      const statement =
        typeof req.body.consentStatement === 'string' && req.body.consentStatement.trim().length >= 10
          ? req.body.consentStatement.trim()
          : 'I authorize FinTrust to automatically evaluate my verified loan & repayment records to calculate FinChain Credit Score (FCCS) and query authorized bureau APIs if configured.';
      const now = new Date().toISOString();

      await recalculateCreditScore({
        userId: req.user!.sub,
        triggerEvent: 'CONSENT_GRANTED',
        reason: 'Borrower granted explicit consent for automated FCCS credit score computation.',
        actorId: req.user!.sub,
        actorRole: 'borrower',
      });

      db.prepare(
        `UPDATE credit_scores SET consent_granted = 1, consent_timestamp = ?, consent_statement = ?, updated_at = ? WHERE user_id = ?`
      ).run(now, statement, now, req.user!.sub);

      recordAuditLog({
        actorId: req.user!.sub,
        actorRole: 'borrower',
        action: 'CREDIT_CONSENT_GRANTED',
        entityType: 'credit_score',
        entityId: req.user!.sub,
        details: { consentTimestamp: now, statement },
      });

      res.json({ creditScore: getBorrowerCreditScoreRecord(req.user!.sub) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to record credit consent.' });
    }
  });

  // Explicitly block any borrower attempt to manually alter credit score or repayment status
  app.post('/api/credit-score/manual', requireAuth, (_req: AuthenticatedRequest, res) => {
    res.status(403).json({
      error:
        'FinChain Credit Score (FCCS) is strictly backend-derived from verified financial and repayment records and cannot be entered or altered manually.',
    });
  });

  app.get('/api/credit-score/disputes', requireAuth, (req: AuthenticatedRequest, res) => {
    const rows =
      req.user!.role === 'borrower'
        ? (db.prepare('SELECT * FROM credit_disputes WHERE borrower_id = ? ORDER BY created_at DESC').all(req.user!.sub) as any[])
        : (db
            .prepare(
              `SELECT cd.*, u.full_name as borrower_name FROM credit_disputes cd LEFT JOIN users u ON cd.borrower_id = u.id ORDER BY cd.created_at DESC`
            )
            .all() as any[]);
    res.json({
      disputes: rows.map((d) => ({
        id: d.id,
        borrowerId: d.borrower_id,
        borrowerName: d.borrower_name,
        loanId: d.loan_id,
        scheduleId: d.schedule_id,
        disputeType: d.dispute_type,
        description: d.description,
        status: d.status,
        resolutionNote: d.resolution_note || '',
        resolvedBy: d.resolved_by || null,
        createdAt: d.created_at,
        updatedAt: d.updated_at,
      })),
    });
  });

  app.post('/api/credit-score/disputes', requireAuth, requireRole(['borrower']), async (req: AuthenticatedRequest, res) => {
    try {
      const disputeType = String(req.body.disputeType || 'Repayment Record Clarification').trim().slice(0, 80);
      const description = String(req.body.description || '').trim();
      const loanId = req.body.loanId ? String(req.body.loanId).trim() : null;
      const scheduleId = req.body.scheduleId ? String(req.body.scheduleId).trim() : null;

      if (description.length < 10) {
        res.status(400).json({ error: 'Please describe the repayment or credit score discrepancy (min 10 characters).' });
        return;
      }
      if (loanId) {
        const loan = db.prepare('SELECT borrower_id FROM loans WHERE id = ?').get(loanId) as { borrower_id?: string } | undefined;
        if (!loan || loan.borrower_id !== req.user!.sub) {
          res.status(403).json({ error: 'You can only raise disputes for your own loans.' });
          return;
        }
      }

      const id = `DSP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO credit_disputes (
          id, borrower_id, loan_id, schedule_id, dispute_type, description, status, resolution_note, resolved_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'OPEN', '', NULL, ?, ?)`
      ).run(id, req.user!.sub, loanId, scheduleId, disputeType, description, now, now);

      await appendLedgerBlock({
        loanId: loanId || 'CREDIT-DISPUTE-REGISTRY',
        eventType: 'DISPUTE_SUBMITTED',
        actorDid: req.user!.did,
        payload: { disputeId: id, disputeType, scheduleId, description: description.slice(0, 180) },
      });

      recordAuditLog({
        actorId: req.user!.sub,
        actorRole: 'borrower',
        action: 'DISPUTE_SUBMITTED',
        entityType: 'credit_dispute',
        entityId: id,
        details: { disputeType, loanId, scheduleId },
      });

      const saved = db.prepare('SELECT * FROM credit_disputes WHERE id = ?').get(id) as any;
      res.status(201).json({
        dispute: {
          id: saved.id,
          borrowerId: saved.borrower_id,
          loanId: saved.loan_id,
          scheduleId: saved.schedule_id,
          disputeType: saved.dispute_type,
          description: saved.description,
          status: saved.status,
          resolutionNote: saved.resolution_note,
          resolvedBy: saved.resolved_by,
          createdAt: saved.created_at,
          updatedAt: saved.updated_at,
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to submit dispute.' });
    }
  });

  app.post('/api/credit-score/disputes/:id/resolve', requireAuth, requireRole(['lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const dispute = db.prepare('SELECT * FROM credit_disputes WHERE id = ?').get(req.params.id) as any;
      if (!dispute) {
        res.status(404).json({ error: 'Dispute not found.' });
        return;
      }
      const nextStatus = String(req.body.status || 'RESOLVED').trim();
      const resolutionNote = String(req.body.resolutionNote || '').trim();
      if (!['UNDER_REVIEW', 'RESOLVED', 'REJECTED'].includes(nextStatus)) {
        res.status(400).json({ error: 'Status must be UNDER_REVIEW, RESOLVED, or REJECTED.' });
        return;
      }
      if (resolutionNote.length < 4) {
        res.status(400).json({ error: 'Please provide a resolution note.' });
        return;
      }

      const now = new Date().toISOString();
      db.prepare(
        `UPDATE credit_disputes SET status = ?, resolution_note = ?, resolved_by = ?, updated_at = ? WHERE id = ?`
      ).run(nextStatus, resolutionNote, req.user!.sub, now, dispute.id);

      await appendLedgerBlock({
        loanId: dispute.loan_id || 'CREDIT-DISPUTE-REGISTRY',
        eventType: 'DISPUTE_RESOLVED',
        actorDid: req.user!.did,
        payload: { disputeId: dispute.id, status: nextStatus, resolutionNote },
      });

      recordAuditLog({
        actorId: req.user!.sub,
        actorRole: req.user!.role,
        action: 'DISPUTE_RESOLVED',
        entityType: 'credit_dispute',
        entityId: dispute.id,
        details: { status: nextStatus, resolutionNote },
      });

      createNotification(
        dispute.borrower_id,
        `Credit Dispute ${dispute.id} ${nextStatus}`,
        `Lender/Admin update on your dispute: ${resolutionNote}`,
        nextStatus === 'RESOLVED' ? 'success' : 'info'
      );

      if (nextStatus === 'RESOLVED') {
        await recalculateCreditScore({
          userId: dispute.borrower_id,
          triggerEvent: 'DISPUTE_RESOLVED',
          reason: `Dispute ${dispute.id} resolved (${resolutionNote.slice(0, 80)}).`,
          loanId: dispute.loan_id,
          actorId: req.user!.sub,
          actorRole: req.user!.role,
        });
      }

      const updated = db.prepare('SELECT * FROM credit_disputes WHERE id = ?').get(dispute.id) as any;
      res.json({
        dispute: {
          id: updated.id,
          borrowerId: updated.borrower_id,
          loanId: updated.loan_id,
          scheduleId: updated.schedule_id,
          disputeType: updated.dispute_type,
          description: updated.description,
          status: updated.status,
          resolutionNote: updated.resolution_note,
          resolvedBy: updated.resolved_by,
          createdAt: updated.created_at,
          updatedAt: updated.updated_at,
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to resolve dispute.' });
    }
  });

  // ---------------- PAYMENT INITIATION, VERIFIED WEBHOOKS, REFUNDS & MANDATES ----------------
  app.get('/api/payments/transactions', requireAuth, (req: AuthenticatedRequest, res) => {
    const rows =
      req.user!.role === 'borrower'
        ? (db
            .prepare(
              `SELECT pt.*, u.full_name as borrower_name
               FROM payment_transactions pt
               LEFT JOIN users u ON pt.borrower_id = u.id
               WHERE pt.borrower_id = ?
               ORDER BY pt.initiated_at DESC`
            )
            .all(req.user!.sub) as any[])
        : (db
            .prepare(
              `SELECT pt.*, u.full_name as borrower_name
               FROM payment_transactions pt
               LEFT JOIN users u ON pt.borrower_id = u.id
               ORDER BY pt.initiated_at DESC`
            )
            .all() as any[]);
    res.json({
      transactions: rows.map(formatPaymentTransactionRow),
      gatewayConfigured: isPaymentGatewayConfigured(),
      gatewayProvider: getGatewayProviderLabel(),
    });
  });

  app.post('/api/payments/initiate', requireAuth, requireRole(['borrower']), (req: AuthenticatedRequest, res) => {
    try {
      const b = req.body || {};
      // Never accept or store UPI PINs, bank passwords, or card security credentials
      const forbiddenKeys = ['upiPin', 'upi_pin', 'pin', 'mpin', 'bankPassword', 'password', 'cvv', 'cardCvv'];
      for (const fk of forbiddenKeys) {
        if (b[fk] !== undefined && String(b[fk]).trim() !== '') {
          res.status(400).json({
            error: 'FinTrust never collects or stores UPI PINs, bank passwords, or card security codes.',
          });
          return;
        }
      }

      const verif = db.prepare('SELECT email_verified, bank_ownership_status FROM user_verifications WHERE user_id = ?').get(req.user!.sub) as any;

      if (b.transactionConfirmed !== true) {
        res.status(400).json({
          error: 'Please review the full transaction summary and confirm authorization before initiating payment.',
          confirmationRequired: true,
        });
        return;
      }

      const loanId = String(b.loanId || '').trim();
      const scheduleId = b.scheduleId ? String(b.scheduleId).trim() : null;
      const amount = Math.round(Number(b.amount || 0));
      const paymentMethod = String(b.paymentMethod || 'Simulated UPI / Bank Transfer').trim().slice(0, 80);
      const idempotencyKey = b.idempotencyKey ? String(b.idempotencyKey).trim() : undefined;

      const initiated = initiatePaymentTransaction({
        loanId,
        borrowerId: req.user!.sub,
        amount,
        scheduleId,
        paymentMethod,
        idempotencyKey,
      });

      recordAuditLog({
        actorId: req.user!.sub,
        actorRole: 'borrower',
        action: 'PAYMENT_TRANSFER_CONFIRMED',
        entityType: 'payment_transaction',
        entityId: initiated.transaction?.id || loanId,
        details: {
          loanId,
          amount,
          paymentMethod,
          emailVerified: Boolean(verif?.email_verified),
          bankOwnershipStatus: verif?.bank_ownership_status || 'Unverified',
          ownershipNote: 'Payment explicitly confirmed by borrower; bank/UPI ownership verified separately by authorized provider or simulation.',
          gatewayMode: initiated.transaction?.gatewayMode || 'SIMULATED',
        },
      });

      res.status(initiated.duplicate ? 200 : 201).json({
        duplicatePrevented: initiated.duplicate,
        transaction: initiated.transaction,
        gatewayMode: initiated.transaction?.gatewayMode || 'SIMULATED',
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Failed to initiate payment.' });
    }
  });

  app.post('/api/payments/webhook', async (req: Request, res: Response) => {
    try {
      const signature = String(req.headers['x-finchain-signature'] || '').trim();
      const rawPayloadString = JSON.stringify(req.body || {});
      const transactionRef = String(req.body?.transactionRef || '').trim();
      const outcome = String(req.body?.outcome || '').trim().toUpperCase() === 'FAILED' ? 'FAILED' : 'SUCCEEDED';
      const failureReason = typeof req.body?.failureReason === 'string' ? req.body.failureReason : '';

      if (!transactionRef) {
        res.status(400).json({ error: 'transactionRef is required.' });
        return;
      }

      const settled = await processVerifiedPaymentWebhook({
        transactionRef,
        outcome,
        failureReason,
        rawPayloadString,
        signature,
      });

      res.json(settled);
    } catch (err: any) {
      res.status(401).json({ error: err?.message || 'Webhook verification failed.' });
    }
  });

  app.post('/api/payments/simulate-webhook', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      if (isPaymentGatewayConfigured()) {
        res.status(403).json({
          error: 'Simulated webhook endpoint is disabled when a live payment gateway is configured.',
        });
        return;
      }
      const transactionRef = String(req.body.transactionRef || '').trim();
      const outcome = String(req.body.outcome || 'SUCCEEDED').trim().toUpperCase() === 'FAILED' ? 'FAILED' : 'SUCCEEDED';
      const failureReason =
        typeof req.body.failureReason === 'string' && req.body.failureReason.trim()
          ? req.body.failureReason.trim()
          : 'Simulated issuer decline / insufficient mandate funds.';

      const tx = db.prepare('SELECT * FROM payment_transactions WHERE transaction_ref = ?').get(transactionRef) as any;
      if (!tx) {
        res.status(404).json({ error: 'Initiated payment transaction not found.' });
        return;
      }
      if (req.user!.role === 'borrower' && tx.borrower_id !== req.user!.sub) {
        res.status(403).json({ error: 'Borrowers can only confirm their own initiated payments.' });
        return;
      }

      const rawPayloadString = JSON.stringify({
        transactionRef,
        outcome,
        failureReason: outcome === 'FAILED' ? failureReason : '',
        simulatedBy: req.user!.sub,
        timestamp: new Date().toISOString(),
      });
      const signature = signWebhookPayload(rawPayloadString);

      const settled = await processVerifiedPaymentWebhook({
        transactionRef,
        outcome,
        failureReason,
        rawPayloadString,
        signature,
        actorId: req.user!.sub,
      });

      const updatedLoan = db.prepare('SELECT * FROM loans WHERE id = ?').get(tx.loan_id);
      res.json({
        ...settled,
        loan: updatedLoan ? formatLoanRow(updatedLoan) : null,
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Simulated webhook processing failed.' });
    }
  });

  app.post('/api/payments/:txId/refund', requireAuth, requireRole(['lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const reason = String(req.body.reason || '').trim();
      if (reason.length < 4) {
        res.status(400).json({ error: 'Please provide a clear refund reason.' });
        return;
      }
      const result = await refundOrReverseTransaction({
        transactionId: req.params.txId,
        mode: 'REFUNDED',
        reason,
        actorId: req.user!.sub,
        actorRole: req.user!.role,
        actorDid: req.user!.did,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Refund failed.' });
    }
  });

  app.post('/api/payments/:txId/reverse', requireAuth, requireRole(['lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const reason = String(req.body.reason || '').trim();
      if (reason.length < 4) {
        res.status(400).json({ error: 'Please provide a clear payment reversal reason.' });
        return;
      }
      const result = await refundOrReverseTransaction({
        transactionId: req.params.txId,
        mode: 'REVERSED',
        reason,
        actorId: req.user!.sub,
        actorRole: req.user!.role,
        actorDid: req.user!.did,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Reversal failed.' });
    }
  });

  app.get('/api/mandates', requireAuth, (req: AuthenticatedRequest, res) => {
    const rows =
      req.user!.role === 'borrower'
        ? (db.prepare('SELECT * FROM payment_mandates WHERE borrower_id = ? ORDER BY created_at DESC').all(req.user!.sub) as any[])
        : (db
            .prepare(
              `SELECT pm.*, u.full_name as borrower_name FROM payment_mandates pm LEFT JOIN users u ON pm.borrower_id = u.id ORDER BY pm.created_at DESC`
            )
            .all() as any[]);
    res.json({
      mandates: rows.map((m) => ({
        id: m.id,
        borrowerId: m.borrower_id,
        borrowerName: m.borrower_name,
        loanId: m.loan_id,
        maxDebitAmount: Number(m.max_debit_amount),
        frequency: m.frequency,
        paymentChannel: m.payment_channel,
        status: m.status,
        consentConfirmed: Boolean(m.consent_confirmed),
        consentTimestamp: m.consent_timestamp,
        consentStatement: m.consent_statement,
        authorizationRef: m.authorization_ref,
        nextDebitDate: m.next_debit_date,
        lastExecutedAt: m.last_executed_at,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
      })),
    });
  });

  app.post('/api/mandates', requireAuth, requireRole(['borrower']), async (req: AuthenticatedRequest, res) => {
    try {
      const loanId = String(req.body.loanId || '').trim();
      const maxDebitAmount = Math.round(Number(req.body.maxDebitAmount || 0));
      const frequency = ['Monthly', 'Bi-Weekly', 'Quarterly'].includes(String(req.body.frequency))
        ? String(req.body.frequency)
        : 'Monthly';
      const paymentChannel = String(req.body.paymentChannel || 'Simulated Auto-Debit Mandate (e-NACH)').trim().slice(0, 80);
      const consentConfirmed = Boolean(req.body.consentConfirmed);

      if (!consentConfirmed) {
        res.status(400).json({ error: 'Explicit borrower authorization consent is required to set up automatic payments.' });
        return;
      }

      const loan = db.prepare('SELECT * FROM loans WHERE id = ? AND borrower_id = ?').get(loanId, req.user!.sub) as any;
      if (!loan) {
        res.status(404).json({ error: 'Active loan not found for borrower.' });
        return;
      }
      if (!['Approved', 'Disbursed'].includes(loan.status)) {
        res.status(400).json({ error: `Auto-pay mandates can only be authorized on Approved or Disbursed loans.` });
        return;
      }
      if (!Number.isFinite(maxDebitAmount) || maxDebitAmount <= 0) {
        res.status(400).json({ error: 'Maximum debit cap must be positive.' });
        return;
      }

      const nextSch = db
        .prepare(
          `SELECT due_date FROM repayment_schedules WHERE loan_id = ? AND status IN ('Overdue', 'Due', 'Upcoming', 'Failed') ORDER BY due_date ASC LIMIT 1`
        )
        .get(loanId) as { due_date?: string } | undefined;

      const id = `MND-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const authRef = `ENACH-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const now = new Date().toISOString();
      const consentStatement =
        typeof req.body.consentStatement === 'string' && req.body.consentStatement.trim().length >= 10
          ? req.body.consentStatement.trim()
          : `I explicitly authorize FinTrust (${getGatewayProviderLabel()}) to automatically debit up to ₹${maxDebitAmount.toLocaleString('en-IN')} (${frequency}) for loan ${loanId} upon installment due dates.`;

      db.prepare(
        `UPDATE payment_mandates SET status = 'REVOKED', updated_at = ? WHERE loan_id = ? AND borrower_id = ? AND status IN ('ACTIVE', 'PAUSED')`
      ).run(now, loanId, req.user!.sub);

      db.prepare(
        `INSERT INTO payment_mandates (
          id, borrower_id, loan_id, max_debit_amount, frequency, payment_channel, status,
          consent_confirmed, consent_timestamp, consent_statement, authorization_ref,
          next_debit_date, last_executed_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', 1, ?, ?, ?, ?, NULL, ?, ?)`
      ).run(
        id,
        req.user!.sub,
        loanId,
        maxDebitAmount,
        frequency,
        paymentChannel,
        now,
        consentStatement,
        authRef,
        nextSch?.due_date || now.slice(0, 10),
        now,
        now
      );

      await appendLedgerBlock({
        loanId,
        eventType: 'MANDATE_AUTHORIZED',
        actorDid: req.user!.did,
        payload: { mandateId: id, authorizationRef: authRef, maxDebitAmount, frequency, paymentChannel },
      });

      recordAuditLog({
        actorId: req.user!.sub,
        actorRole: 'borrower',
        action: 'PAYMENT_MANDATE_AUTHORIZED',
        entityType: 'payment_mandate',
        entityId: id,
        details: { loanId, maxDebitAmount, frequency, authorizationRef: authRef },
      });

      const saved = db.prepare('SELECT * FROM payment_mandates WHERE id = ?').get(id) as any;
      res.status(201).json({
        mandate: {
          id: saved.id,
          borrowerId: saved.borrower_id,
          loanId: saved.loan_id,
          maxDebitAmount: Number(saved.max_debit_amount),
          frequency: saved.frequency,
          paymentChannel: saved.payment_channel,
          status: saved.status,
          consentConfirmed: Boolean(saved.consent_confirmed),
          consentTimestamp: saved.consent_timestamp,
          consentStatement: saved.consent_statement,
          authorizationRef: saved.authorization_ref,
          nextDebitDate: saved.next_debit_date,
          lastExecutedAt: saved.last_executed_at,
          createdAt: saved.created_at,
          updatedAt: saved.updated_at,
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to create payment mandate.' });
    }
  });

  app.patch('/api/mandates/:id', requireAuth, requireRole(['borrower', 'lender', 'admin']), (req: AuthenticatedRequest, res) => {
    const mandate = db.prepare('SELECT * FROM payment_mandates WHERE id = ?').get(req.params.id) as any;
    if (!mandate) {
      res.status(404).json({ error: 'Mandate not found.' });
      return;
    }
    if (req.user!.role === 'borrower' && mandate.borrower_id !== req.user!.sub) {
      res.status(403).json({ error: 'Borrowers can only manage their own mandates.' });
      return;
    }
    const status = String(req.body.status || '').trim();
    if (!['ACTIVE', 'PAUSED', 'REVOKED'].includes(status)) {
      res.status(400).json({ error: 'Status must be ACTIVE, PAUSED, or REVOKED.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE payment_mandates SET status = ?, updated_at = ? WHERE id = ?').run(status, now, mandate.id);
    recordAuditLog({
      actorId: req.user!.sub,
      actorRole: req.user!.role,
      action: `PAYMENT_MANDATE_${status}`,
      entityType: 'payment_mandate',
      entityId: mandate.id,
      details: { loanId: mandate.loan_id, status },
    });
    const updated = db.prepare('SELECT * FROM payment_mandates WHERE id = ?').get(mandate.id) as any;
    res.json({
      mandate: {
        id: updated.id,
        borrowerId: updated.borrower_id,
        loanId: updated.loan_id,
        maxDebitAmount: Number(updated.max_debit_amount),
        frequency: updated.frequency,
        paymentChannel: updated.payment_channel,
        status: updated.status,
        consentConfirmed: Boolean(updated.consent_confirmed),
        consentTimestamp: updated.consent_timestamp,
        consentStatement: updated.consent_statement,
        authorizationRef: updated.authorization_ref,
        nextDebitDate: updated.next_debit_date,
        lastExecutedAt: updated.last_executed_at,
        createdAt: updated.created_at,
        updatedAt: updated.updated_at,
      },
    });
  });

  app.post('/api/mandates/:id/execute-due', requireAuth, requireRole(['borrower', 'lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const mandate = db.prepare('SELECT * FROM payment_mandates WHERE id = ?').get(req.params.id) as any;
      if (!mandate) {
        res.status(404).json({ error: 'Mandate not found.' });
        return;
      }
      if (req.user!.role === 'borrower' && mandate.borrower_id !== req.user!.sub) {
        res.status(403).json({ error: 'Borrowers can only trigger their own authorized mandates.' });
        return;
      }
      if (mandate.status !== 'ACTIVE' || !mandate.consent_confirmed) {
        res.status(400).json({ error: 'Mandate must be ACTIVE with confirmed borrower consent.' });
        return;
      }

      const nextSch = db
        .prepare(
          `SELECT * FROM repayment_schedules
           WHERE loan_id = ? AND status IN ('Overdue', 'Due', 'Upcoming', 'Failed')
           ORDER BY installment_number ASC LIMIT 1`
        )
        .get(mandate.loan_id) as any;
      if (!nextSch) {
        res.status(400).json({ error: 'No unpaid installments found for this loan.' });
        return;
      }

      const debitAmount = Math.round(Number(nextSch.amount) - Number(nextSch.paid_amount || 0));
      if (debitAmount > Number(mandate.max_debit_amount)) {
        res.status(400).json({
          error: `Installment ₹${debitAmount} exceeds authorized mandate debit cap ₹${mandate.max_debit_amount}.`,
        });
        return;
      }

      const initiated = initiatePaymentTransaction({
        loanId: mandate.loan_id,
        borrowerId: mandate.borrower_id,
        amount: debitAmount,
        scheduleId: nextSch.id,
        mandateId: mandate.id,
        paymentMethod: `Auto-Debit Mandate (${mandate.authorization_ref})`,
        idempotencyKey: `MANDATE-${mandate.id}-${nextSch.id}-${new Date().toISOString().slice(0, 10)}`,
      });

      const rawPayload = JSON.stringify({
        transactionRef: initiated.transaction!.transactionRef,
        outcome: 'SUCCEEDED',
        mandateId: mandate.id,
        timestamp: new Date().toISOString(),
      });
      const signature = signWebhookPayload(rawPayload);
      const settled = await processVerifiedPaymentWebhook({
        transactionRef: initiated.transaction!.transactionRef,
        outcome: 'SUCCEEDED',
        rawPayloadString: rawPayload,
        signature,
        actorId: req.user!.sub,
      });

      const now = new Date().toISOString();
      const followingSch = db
        .prepare(
          `SELECT due_date FROM repayment_schedules WHERE loan_id = ? AND status IN ('Overdue', 'Due', 'Upcoming', 'Failed') ORDER BY installment_number ASC LIMIT 1`
        )
        .get(mandate.loan_id) as { due_date?: string } | undefined;
      db.prepare('UPDATE payment_mandates SET last_executed_at = ?, next_debit_date = ?, updated_at = ? WHERE id = ?').run(
        now,
        followingSch?.due_date || '',
        now,
        mandate.id
      );

      res.json(settled);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Mandate execution failed.' });
    }
  });

  app.get('/api/lender/credit-assessment/:loanId', requireAuth, requireRole(['lender', 'admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.loanId) as any;
      if (!loan) {
        res.status(404).json({ error: 'Loan not found.' });
        return;
      }
      const assessment = await generateCreditAssessment(loan.id, req.user!.sub);
      const creditScore = getBorrowerCreditScoreRecord(loan.borrower_id);
      const scoreHistory = getBorrowerCreditScoreHistory(loan.borrower_id);
      const borrowerLoans = db
        .prepare('SELECT * FROM loans WHERE borrower_id = ? ORDER BY created_at DESC')
        .all(loan.borrower_id)
        .map(formatLoanRow);
      const verifiedRepayments = getEnrichedRepayments('WHERE r.borrower_id = ?', [loan.borrower_id]);
      const schedules = getEnrichedSchedules('WHERE s.borrower_id = ?', [loan.borrower_id]);
      const creditRiskAssessment = formatCreditRiskAssessmentRow(
        db.prepare('SELECT * FROM credit_risk_assessments WHERE loan_id = ? ORDER BY evaluated_at DESC LIMIT 1').get(loan.id)
      );
      const advisoryNotification = db
        .prepare('SELECT * FROM risk_advisory_notifications WHERE loan_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(loan.id);

      res.json({
        assessment,
        creditScore,
        scoreHistory,
        borrowerLoans,
        verifiedRepayments,
        schedules,
        creditRiskAssessment,
        advisoryNotification: advisoryNotification || null,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to generate credit assessment.' });
    }
  });

  app.get('/api/audit-logs', requireAuth, requireRole(['lender', 'admin', 'auditor']), (_req, res) => {
    const rows = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200').all() as any[];
    res.json({
      auditLogs: rows.map((a) => ({
        id: a.id,
        actorId: a.actor_id,
        actorRole: a.actor_role,
        action: a.action,
        entityType: a.entity_type,
        entityId: a.entity_id,
        details: JSON.parse(a.details_json || '{}'),
        createdAt: a.created_at,
      })),
    });
  });

  // Vite dev / static production middleware
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const PORT = 3000;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`FinTrust server listening on http://localhost:${PORT}`);
  });

  const handleShutdown = (signal: string) => {
    console.log(`Received ${signal}; checkpointing SQLite database before exit...`);
    try {
      checkpointDatabase('TRUNCATE');
    } catch (err) {
      console.error('SQLite shutdown checkpoint failed:', err);
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.once('SIGINT', () => handleShutdown('SIGINT'));
  process.once('SIGTERM', () => handleShutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('Failed to start FinTrust server:', err);
  process.exit(1);
});
