import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import PDFDocument from 'pdfkit';
import { createDemoIdentity, hashPassword } from './identityEngine.ts';
import { computeBlockHash, LedgerEventType, signBlockHash } from './blockchainEngine.ts';
import { creditRiskModel } from './mlEngine.ts';
import { smartContractEngine } from './smartContractEngine.ts';
import { generateLoanAgreementPdf, generatePaymentReceiptPdf, storeToIpfs } from './ipfsEngine.ts';

const DATA_DIR = path.resolve(
  process.env.FINTRUST_DATA_DIR && process.env.FINTRUST_DATA_DIR.trim()
    ? process.env.FINTRUST_DATA_DIR.trim()
    : path.resolve(process.cwd(), 'data')
);
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const BACKUPS_DIR = path.resolve(DATA_DIR, 'backups');
if (!fs.existsSync(BACKUPS_DIR)) {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

export const USER_DOCS_DIR = path.resolve(DATA_DIR, 'user_docs');
if (!fs.existsSync(USER_DOCS_DIR)) {
  fs.mkdirSync(USER_DOCS_DIR, { recursive: true });
}

export const USER_SIGNATURES_DIR = path.resolve(DATA_DIR, 'user_signatures');
if (!fs.existsSync(USER_SIGNATURES_DIR)) {
  fs.mkdirSync(USER_SIGNATURES_DIR, { recursive: true });
}

export const PAYMENT_RECEIPTS_DIR = path.resolve(DATA_DIR, 'payment_receipts');
if (!fs.existsSync(PAYMENT_RECEIPTS_DIR)) {
  fs.mkdirSync(PAYMENT_RECEIPTS_DIR, { recursive: true });
}

export const DB_PATH = path.resolve(DATA_DIR, 'fintrust.db');
export const db = new DatabaseSync(DB_PATH);

export function checkpointDatabase(mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'PASSIVE'): boolean {
  try {
    db.exec(`PRAGMA wal_checkpoint(${mode});`);
    return true;
  } catch {
    return false;
  }
}

function backupDatabaseBeforeMigration(migrationName: string): string | null {
  try {
    checkpointDatabase('PASSIVE');
    const safeName = migrationName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.resolve(BACKUPS_DIR, `fintrust-pre-${safeName}-${stamp}.db`);
    if (!backupPath.startsWith(BACKUPS_DIR + path.sep)) return null;
    if (fs.existsSync(DB_PATH) && fs.statSync(DB_PATH).size > 0) {
      db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}';`);
      return backupPath;
    }
  } catch {
    // Non-fatal if disk/vacuum backup is unavailable
  }
  return null;
}

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA busy_timeout = 5000;
  PRAGMA wal_autocheckpoint = 100;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('borrower', 'lender', 'admin', 'auditor')),
    did TEXT UNIQUE NOT NULL,
    wallet_address TEXT NOT NULL,
    credential_json TEXT NOT NULL,
    avatar_url TEXT NOT NULL,
    profile_status TEXT NOT NULL DEFAULT 'INCOMPLETE',
    identity_status TEXT NOT NULL DEFAULT 'Not Started',
    document_status TEXT NOT NULL DEFAULT 'Documents Pending',
    biometric_status TEXT NOT NULL DEFAULT 'Not Enabled',
    signature_status TEXT NOT NULL DEFAULT 'Not Uploaded',
    account_status TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS user_profiles (
    user_id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    date_of_birth TEXT NOT NULL,
    gender TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL,
    mobile_number TEXT NOT NULL,
    avatar_data_url TEXT NOT NULL DEFAULT '',
    nationality TEXT NOT NULL,
    address TEXT NOT NULL,
    city TEXT NOT NULL,
    state TEXT NOT NULL,
    postal_code TEXT NOT NULL,
    occupation TEXT NOT NULL,
    employment_status TEXT NOT NULL,
    company_name TEXT NOT NULL,
    income_source TEXT NOT NULL,
    work_experience_years REAL NOT NULL DEFAULT 0,
    education_qualification TEXT NOT NULL,
    employment_type TEXT NOT NULL,
    monthly_income REAL NOT NULL,
    monthly_expenses REAL NOT NULL DEFAULT 0,
    existing_loans_count INTEGER NOT NULL DEFAULT 0,
    existing_monthly_emi REAL NOT NULL DEFAULT 0,
    repayment_history_score REAL NOT NULL DEFAULT 75,
    preferred_loan_amount REAL NOT NULL DEFAULT 0,
    loan_purpose TEXT NOT NULL DEFAULT '',
    notification_prefs_json TEXT NOT NULL DEFAULT '{"emailAlerts":true,"loanUpdates":true,"securityAlerts":true}',
    account_prefs_json TEXT NOT NULL DEFAULT '{"currency":"INR","twoFactorPrompt":false,"theme":"navy-blue"}',
    completion_percent INTEGER NOT NULL DEFAULT 100,
    confirmed INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS identity_verifications (
    user_id TEXT PRIMARY KEY,
    demo_aadhaar_ref TEXT NOT NULL DEFAULT '',
    demo_pan_ref TEXT NOT NULL DEFAULT '',
    date_of_birth TEXT NOT NULL DEFAULT '',
    name_match_status TEXT NOT NULL DEFAULT 'Pending',
    identity_status TEXT NOT NULL DEFAULT 'Not Started',
    challenge_nonce TEXT NOT NULL DEFAULT '',
    digital_signature_verified INTEGER NOT NULL DEFAULT 0,
    signature_hex TEXT NOT NULL DEFAULT '',
    credential_timestamp TEXT NOT NULL DEFAULT '',
    biometric_enabled INTEGER NOT NULL DEFAULT 0,
    biometric_credential_id TEXT NOT NULL DEFAULT '',
    biometric_device_status TEXT NOT NULL DEFAULT 'Not Checked',
    alternative_pin_verified INTEGER NOT NULL DEFAULT 0,
    alternative_pin_hash TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS user_signatures (
    id TEXT PRIMARY KEY,
    user_id TEXT UNIQUE NOT NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    render_image_path TEXT NOT NULL,
    sha256_hex TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Uploaded',
    consent_confirmed INTEGER NOT NULL DEFAULT 0,
    consent_timestamp TEXT NOT NULL DEFAULT '',
    signature_digest_hex TEXT NOT NULL DEFAULT '',
    uploaded_at TEXT NOT NULL,
    verified_at TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS signature_audit_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    signature_id TEXT NOT NULL DEFAULT '',
    loan_id TEXT DEFAULT NULL,
    action TEXT NOT NULL,
    details TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS webauthn_credentials (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    public_key_b64 TEXT NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    transports_json TEXT NOT NULL DEFAULT '[]',
    device_label TEXT NOT NULL DEFAULT 'Device Passkey',
    rp_id TEXT NOT NULL,
    aaguid TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL DEFAULT '',
    revoked INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS webauthn_challenges (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    challenge TEXT NOT NULL,
    purpose TEXT NOT NULL,
    rp_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS biometric_audit_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    credential_id TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL,
    details TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS loan_documents (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    loan_id TEXT DEFAULT NULL,
    category TEXT NOT NULL DEFAULT 'loan',
    doc_key TEXT NOT NULL,
    doc_type TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'Uploaded',
    review_status TEXT NOT NULL DEFAULT 'Pending Review',
    required_category TEXT NOT NULL DEFAULT '',
    detected_category TEXT NOT NULL DEFAULT '',
    ocr_status TEXT NOT NULL DEFAULT 'Pending',
    ocr_text_preview TEXT NOT NULL DEFAULT '',
    ai_confidence REAL NOT NULL DEFAULT 0,
    classification_result TEXT NOT NULL DEFAULT 'PENDING',
    rejection_reason TEXT NOT NULL DEFAULT '',
    analysis_summary TEXT NOT NULL DEFAULT '',
    sha256_hex TEXT NOT NULL,
    ipfs_cid TEXT DEFAULT NULL,
    storage_path TEXT NOT NULL,
    uploaded_at TEXT NOT NULL,
    verified_at TEXT NOT NULL DEFAULT '',
    reupload_count INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS document_audit_events (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    loan_id TEXT DEFAULT NULL,
    doc_key TEXT NOT NULL,
    required_category TEXT NOT NULL,
    detected_category TEXT NOT NULL,
    classification_result TEXT NOT NULL,
    ai_confidence REAL NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    file_name TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    loan_id TEXT DEFAULT NULL,
    schedule_id TEXT DEFAULT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'info',
    repayment_amount REAL DEFAULT NULL,
    due_date TEXT DEFAULT NULL,
    notification_date TEXT NOT NULL DEFAULT '',
    channel_summary TEXT NOT NULL DEFAULT 'In-App',
    dedupe_key TEXT DEFAULT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS login_activity (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    method TEXT NOT NULL,
    device_label TEXT NOT NULL,
    status TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS loans (
    id TEXT PRIMARY KEY,
    borrower_id TEXT NOT NULL,
    borrower_name TEXT NOT NULL,
    borrower_did TEXT NOT NULL,
    borrower_wallet TEXT NOT NULL,
    purpose TEXT NOT NULL,
    monthly_income REAL NOT NULL,
    requested_amount REAL NOT NULL,
    existing_monthly_debt REAL NOT NULL,
    repayment_history_score REAL NOT NULL,
    loan_tenure_months INTEGER NOT NULL,
    employment_stability INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('Pending', 'Approved', 'Rejected', 'Disbursed', 'Repaid')),
    outstanding_balance REAL NOT NULL,
    total_repaid REAL NOT NULL DEFAULT 0,
    risk_category TEXT NOT NULL,
    risk_prediction_json TEXT NOT NULL,
    decision_reason TEXT NOT NULL DEFAULT '',
    lender_id TEXT DEFAULT NULL,
    lender_name TEXT DEFAULT NULL,
    lender_did TEXT DEFAULT NULL,
    ipfs_cid TEXT DEFAULT NULL,
    contract_address TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (borrower_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS repayment_schedules (
    id TEXT PRIMARY KEY,
    loan_id TEXT NOT NULL,
    borrower_id TEXT NOT NULL,
    installment_number INTEGER NOT NULL DEFAULT 1,
    amount REAL NOT NULL,
    principal_component REAL NOT NULL DEFAULT 0,
    interest_component REAL NOT NULL DEFAULT 0,
    remaining_balance_after REAL NOT NULL DEFAULT 0,
    due_date TEXT NOT NULL,
    reminder_date TEXT NOT NULL,
    frequency TEXT NOT NULL DEFAULT 'Monthly',
    status TEXT NOT NULL CHECK(status IN ('Upcoming', 'Due', 'Paid', 'Overdue', 'Failed', 'Cancelled', 'Pending')) DEFAULT 'Upcoming',
    paid_amount REAL NOT NULL DEFAULT 0,
    paid_at TEXT NOT NULL DEFAULT '',
    failure_reason TEXT NOT NULL DEFAULT '',
    repayment_id TEXT DEFAULT NULL,
    reminder_sent_for_due_date TEXT NOT NULL DEFAULT '',
    overdue_sent_for_due_date TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (loan_id) REFERENCES loans(id),
    FOREIGN KEY (borrower_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS repayments (
    id TEXT PRIMARY KEY,
    loan_id TEXT NOT NULL,
    borrower_id TEXT NOT NULL,
    schedule_id TEXT DEFAULT NULL,
    amount REAL NOT NULL,
    previous_balance REAL NOT NULL DEFAULT 0,
    remaining_balance REAL NOT NULL,
    payment_method TEXT NOT NULL DEFAULT 'Simulated UPI / FinTrust Wallet',
    status TEXT NOT NULL DEFAULT 'SUCCESS',
    receipt_id TEXT DEFAULT NULL,
    receipt_number TEXT DEFAULT NULL,
    idempotency_key TEXT UNIQUE DEFAULT NULL,
    verified_by TEXT DEFAULT NULL,
    verified_at TEXT DEFAULT NULL,
    contract_tx_hash TEXT NOT NULL,
    ledger_tx_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (loan_id) REFERENCES loans(id)
  );

  CREATE TABLE IF NOT EXISTS payment_receipts (
    id TEXT PRIMARY KEY,
    receipt_number TEXT UNIQUE NOT NULL,
    repayment_id TEXT UNIQUE NOT NULL,
    loan_id TEXT NOT NULL,
    borrower_id TEXT NOT NULL,
    borrower_name TEXT NOT NULL,
    amount_paid REAL NOT NULL,
    previous_balance REAL NOT NULL,
    remaining_balance REAL NOT NULL,
    payment_status TEXT NOT NULL DEFAULT 'SUCCESS',
    payment_method TEXT NOT NULL,
    contract_tx_hash TEXT NOT NULL,
    ledger_tx_id TEXT NOT NULL,
    sha256_hex TEXT NOT NULL,
    ipfs_cid TEXT DEFAULT NULL,
    pdf_path TEXT NOT NULL,
    generated_at TEXT NOT NULL,
    FOREIGN KEY (repayment_id) REFERENCES repayments(id),
    FOREIGN KEY (loan_id) REFERENCES loans(id),
    FOREIGN KEY (borrower_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS notification_delivery_logs (
    id TEXT PRIMARY KEY,
    notification_id TEXT DEFAULT NULL,
    user_id TEXT NOT NULL,
    loan_id TEXT DEFAULT NULL,
    schedule_id TEXT DEFAULT NULL,
    receipt_id TEXT DEFAULT NULL,
    trigger_type TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('IN_APP', 'EMAIL', 'SMS')),
    recipient TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT 'none',
    status TEXT NOT NULL CHECK(status IN ('DELIVERED_IN_APP', 'SENT', 'FAILED', 'NOT_CONFIGURED', 'SKIPPED')),
    provider_message_id TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    payload_summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ledger_blocks (
    block_index INTEGER PRIMARY KEY,
    tx_id TEXT UNIQUE NOT NULL,
    loan_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    actor_did TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    original_payload_json TEXT NOT NULL,
    previous_hash TEXT NOT NULL,
    current_hash TEXT NOT NULL,
    signature TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS contract_executions (
    id TEXT PRIMARY KEY,
    tx_hash TEXT NOT NULL,
    method_name TEXT NOT NULL,
    loan_id TEXT NOT NULL,
    caller_address TEXT NOT NULL,
    calldata_hex TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('SUCCESS', 'REVERTED')),
    revert_reason TEXT,
    gas_used INTEGER NOT NULL,
    block_number INTEGER NOT NULL,
    timestamp TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ipfs_documents (
    id TEXT PRIMARY KEY,
    cid TEXT NOT NULL,
    loan_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    doc_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256_hex TEXT NOT NULL,
    storage_mode TEXT NOT NULL,
    gateway_url TEXT NOT NULL,
    uploaded_by_did TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auditor_audit_events (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    actor_did TEXT NOT NULL,
    event_type TEXT NOT NULL,
    loan_id TEXT DEFAULT NULL,
    target_id TEXT DEFAULT NULL,
    status TEXT NOT NULL,
    details_json TEXT NOT NULL,
    timestamp TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS credit_scores (
    user_id TEXT PRIMARY KEY,
    score INTEGER NOT NULL DEFAULT 650,
    score_category TEXT NOT NULL DEFAULT 'Good',
    previous_score INTEGER NOT NULL DEFAULT 650,
    score_delta INTEGER NOT NULL DEFAULT 0,
    data_source TEXT NOT NULL DEFAULT 'FINCHAIN_SIMULATED_FCCS',
    bureau_integrated INTEGER NOT NULL DEFAULT 0,
    consent_granted INTEGER NOT NULL DEFAULT 0,
    consent_timestamp TEXT NOT NULL DEFAULT '',
    consent_statement TEXT NOT NULL DEFAULT '',
    on_time_rate REAL NOT NULL DEFAULT 100,
    total_payments INTEGER NOT NULL DEFAULT 0,
    on_time_payments INTEGER NOT NULL DEFAULT 0,
    late_payments INTEGER NOT NULL DEFAULT 0,
    missed_payments INTEGER NOT NULL DEFAULT 0,
    failed_payments INTEGER NOT NULL DEFAULT 0,
    completed_loans INTEGER NOT NULL DEFAULT 0,
    active_loans INTEGER NOT NULL DEFAULT 0,
    outstanding_amount REAL NOT NULL DEFAULT 0,
    breakdown_json TEXT NOT NULL DEFAULT '{}',
    last_event TEXT NOT NULL DEFAULT 'INITIALIZED',
    last_reason TEXT NOT NULL DEFAULT '',
    calculated_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS credit_score_history (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    loan_id TEXT DEFAULT NULL,
    payment_id TEXT DEFAULT NULL,
    previous_score INTEGER NOT NULL,
    new_score INTEGER NOT NULL,
    delta INTEGER NOT NULL,
    score_category TEXT NOT NULL,
    trigger_event TEXT NOT NULL,
    reason TEXT NOT NULL,
    breakdown_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS credit_assessments (
    id TEXT PRIMARY KEY,
    loan_id TEXT NOT NULL,
    borrower_id TEXT NOT NULL,
    fccs_score INTEGER NOT NULL,
    fccs_category TEXT NOT NULL,
    on_time_rate REAL NOT NULL,
    completed_loans INTEGER NOT NULL,
    active_loans INTEGER NOT NULL,
    outstanding_balance REAL NOT NULL,
    late_or_missed_count INTEGER NOT NULL,
    risk_category TEXT NOT NULL,
    risk_score_normalized REAL NOT NULL,
    eligibility_recommendation TEXT NOT NULL,
    suggested_interest_rate REAL NOT NULL,
    ai_summary TEXT NOT NULL,
    summary_source TEXT NOT NULL DEFAULT 'DETERMINISTIC_ML',
    assessed_by TEXT DEFAULT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (loan_id) REFERENCES loans(id),
    FOREIGN KEY (borrower_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS payment_transactions (
    id TEXT PRIMARY KEY,
    transaction_ref TEXT UNIQUE NOT NULL,
    idempotency_key TEXT UNIQUE NOT NULL,
    loan_id TEXT NOT NULL,
    schedule_id TEXT DEFAULT NULL,
    borrower_id TEXT NOT NULL,
    mandate_id TEXT DEFAULT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'INR',
    payment_method TEXT NOT NULL,
    gateway_provider TEXT NOT NULL DEFAULT 'FINCHAIN_SIMULATED_GATEWAY',
    gateway_mode TEXT NOT NULL DEFAULT 'SIMULATED',
    status TEXT NOT NULL CHECK(status IN ('INITIATED', 'VERIFIED_PAID', 'FAILED', 'REFUNDED', 'REVERSED')) DEFAULT 'INITIATED',
    webhook_verified INTEGER NOT NULL DEFAULT 0,
    webhook_signature TEXT NOT NULL DEFAULT '',
    webhook_payload_json TEXT NOT NULL DEFAULT '{}',
    failure_reason TEXT NOT NULL DEFAULT '',
    refund_reason TEXT NOT NULL DEFAULT '',
    repayment_id TEXT DEFAULT NULL,
    initiated_at TEXT NOT NULL,
    verified_at TEXT DEFAULT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (loan_id) REFERENCES loans(id),
    FOREIGN KEY (borrower_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS payment_mandates (
    id TEXT PRIMARY KEY,
    borrower_id TEXT NOT NULL,
    loan_id TEXT NOT NULL,
    max_debit_amount REAL NOT NULL,
    frequency TEXT NOT NULL DEFAULT 'Monthly',
    payment_channel TEXT NOT NULL DEFAULT 'Simulated Auto-Debit Mandate',
    status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'PAUSED', 'REVOKED', 'COMPLETED')) DEFAULT 'ACTIVE',
    consent_confirmed INTEGER NOT NULL DEFAULT 0,
    consent_timestamp TEXT NOT NULL,
    consent_statement TEXT NOT NULL,
    authorization_ref TEXT UNIQUE NOT NULL,
    next_debit_date TEXT NOT NULL DEFAULT '',
    last_executed_at TEXT DEFAULT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (borrower_id) REFERENCES users(id),
    FOREIGN KEY (loan_id) REFERENCES loans(id)
  );

  CREATE TABLE IF NOT EXISTS credit_disputes (
    id TEXT PRIMARY KEY,
    borrower_id TEXT NOT NULL,
    loan_id TEXT DEFAULT NULL,
    schedule_id TEXT DEFAULT NULL,
    dispute_type TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('OPEN', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED')) DEFAULT 'OPEN',
    resolution_note TEXT NOT NULL DEFAULT '',
    resolved_by TEXT DEFAULT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (borrower_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    details_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_verifications (
    user_id TEXT PRIMARY KEY,
    email TEXT NOT NULL DEFAULT '',
    phone_number TEXT NOT NULL DEFAULT '',
    email_verified INTEGER NOT NULL DEFAULT 0,
    email_verified_at TEXT NOT NULL DEFAULT '',
    phone_verified INTEGER NOT NULL DEFAULT 0,
    phone_verified_at TEXT NOT NULL DEFAULT '',
    bank_ownership_status TEXT NOT NULL DEFAULT 'Unverified',
    upi_id_masked TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS email_otps (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    user_id TEXT DEFAULT NULL,
    otp_hash TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'REGISTER',
    expires_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    resend_count INTEGER NOT NULL DEFAULT 0,
    last_sent_at TEXT NOT NULL,
    used_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS phone_otps (
    id TEXT PRIMARY KEY,
    phone_number TEXT NOT NULL,
    user_id TEXT DEFAULT NULL,
    otp_hash TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'REGISTER',
    expires_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    resend_count INTEGER NOT NULL DEFAULT 0,
    last_sent_at TEXT NOT NULL,
    used_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS credit_risk_assessments (
    id TEXT PRIMARY KEY,
    loan_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    risk_category TEXT NOT NULL,
    model_confidence REAL NOT NULL,
    trees_voted INTEGER NOT NULL DEFAULT 15,
    low_votes INTEGER NOT NULL DEFAULT 0,
    medium_votes INTEGER NOT NULL DEFAULT 0,
    high_votes INTEGER NOT NULL DEFAULT 0,
    proposed_emi REAL NOT NULL,
    debt_to_income_ratio REAL NOT NULL,
    loan_to_annual_ratio REAL NOT NULL,
    positive_drivers_json TEXT NOT NULL DEFAULT '[]',
    risk_drivers_json TEXT NOT NULL DEFAULT '[]',
    explanation TEXT NOT NULL,
    explanation_i18n_json TEXT NOT NULL DEFAULT '{}',
    evaluated_at TEXT NOT NULL,
    FOREIGN KEY (loan_id) REFERENCES loans(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS risk_advisory_notifications (
    id TEXT PRIMARY KEY,
    assessment_id TEXT NOT NULL,
    loan_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    risk_category TEXT NOT NULL,
    language_code TEXT NOT NULL DEFAULT 'en',
    subject TEXT NOT NULL,
    message_body TEXT NOT NULL,
    action_url TEXT NOT NULL,
    email_status TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
    sms_status TEXT NOT NULL DEFAULT 'SKIPPED',
    in_app_notification_id TEXT DEFAULT NULL,
    dedupe_key TEXT UNIQUE NOT NULL,
    created_at TEXT NOT NULL,
    delivered_at TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (assessment_id) REFERENCES credit_risk_assessments(id),
    FOREIGN KEY (loan_id) REFERENCES loans(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS user_language_preferences (
    user_id TEXT PRIMARY KEY,
    language_code TEXT NOT NULL CHECK(language_code IN ('en', 'te', 'hi')) DEFAULT 'en',
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
`);

// Safe migrations for existing databases
const alterStatements = [
  `ALTER TABLE users ADD COLUMN profile_status TEXT NOT NULL DEFAULT 'INCOMPLETE'`,
  `ALTER TABLE users ADD COLUMN identity_status TEXT NOT NULL DEFAULT 'Not Started'`,
  `ALTER TABLE users ADD COLUMN document_status TEXT NOT NULL DEFAULT 'Documents Pending'`,
  `ALTER TABLE users ADD COLUMN biometric_status TEXT NOT NULL DEFAULT 'Not Enabled'`,
  `ALTER TABLE users ADD COLUMN signature_status TEXT NOT NULL DEFAULT 'Not Uploaded'`,
  `ALTER TABLE users ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE identity_verifications ADD COLUMN alternative_pin_hash TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loan_documents ADD COLUMN required_category TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loan_documents ADD COLUMN detected_category TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loan_documents ADD COLUMN ocr_status TEXT NOT NULL DEFAULT 'Pending'`,
  `ALTER TABLE loan_documents ADD COLUMN ocr_text_preview TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loan_documents ADD COLUMN ai_confidence REAL NOT NULL DEFAULT 0`,
  `ALTER TABLE loan_documents ADD COLUMN classification_result TEXT NOT NULL DEFAULT 'PENDING'`,
  `ALTER TABLE loan_documents ADD COLUMN rejection_reason TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loan_documents ADD COLUMN analysis_summary TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loan_documents ADD COLUMN verified_at TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loan_documents ADD COLUMN reupload_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE user_signatures ADD COLUMN consent_statement TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE user_signatures ADD COLUMN integrity_seal_hex TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE webauthn_credentials ADD COLUMN user_verified INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE webauthn_credentials ADD COLUMN device_type TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE ipfs_documents ADD COLUMN mime_type TEXT NOT NULL DEFAULT 'application/pdf'`,
  `ALTER TABLE ipfs_documents ADD COLUMN external_verified INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE ipfs_documents ADD COLUMN pinata_error TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE notifications ADD COLUMN loan_id TEXT DEFAULT NULL`,
  `ALTER TABLE notifications ADD COLUMN schedule_id TEXT DEFAULT NULL`,
  `ALTER TABLE notifications ADD COLUMN repayment_amount REAL DEFAULT NULL`,
  `ALTER TABLE notifications ADD COLUMN due_date TEXT DEFAULT NULL`,
  `ALTER TABLE notifications ADD COLUMN notification_date TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE notifications ADD COLUMN channel_summary TEXT NOT NULL DEFAULT 'In-App'`,
  `ALTER TABLE notifications ADD COLUMN dedupe_key TEXT DEFAULT NULL`,
  `ALTER TABLE repayments ADD COLUMN schedule_id TEXT DEFAULT NULL`,
  `ALTER TABLE repayments ADD COLUMN previous_balance REAL NOT NULL DEFAULT 0`,
  `ALTER TABLE repayments ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'Simulated UPI / FinTrust Wallet'`,
  `ALTER TABLE repayments ADD COLUMN status TEXT NOT NULL DEFAULT 'SUCCESS'`,
  `ALTER TABLE repayments ADD COLUMN receipt_id TEXT DEFAULT NULL`,
  `ALTER TABLE repayments ADD COLUMN receipt_number TEXT DEFAULT NULL`,
  `ALTER TABLE repayments ADD COLUMN idempotency_key TEXT DEFAULT NULL`,
  `ALTER TABLE repayments ADD COLUMN verified_by TEXT DEFAULT NULL`,
  `ALTER TABLE repayments ADD COLUMN verified_at TEXT DEFAULT NULL`,
  `ALTER TABLE repayments ADD COLUMN transaction_id TEXT DEFAULT NULL`,
  `ALTER TABLE repayments ADD COLUMN refunded_at TEXT DEFAULT NULL`,
  `ALTER TABLE repayments ADD COLUMN refund_reason TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loans ADD COLUMN interest_rate REAL NOT NULL DEFAULT 12.0`,
  `ALTER TABLE loans ADD COLUMN repayment_frequency TEXT NOT NULL DEFAULT 'Monthly'`,
  `ALTER TABLE loans ADD COLUMN approved_amount REAL DEFAULT NULL`,
  `ALTER TABLE repayment_schedules ADD COLUMN principal_component REAL NOT NULL DEFAULT 0`,
  `ALTER TABLE repayment_schedules ADD COLUMN interest_component REAL NOT NULL DEFAULT 0`,
  `ALTER TABLE repayment_schedules ADD COLUMN remaining_balance_after REAL NOT NULL DEFAULT 0`,
  `ALTER TABLE repayment_schedules ADD COLUMN failure_reason TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN account_status TEXT NOT NULL DEFAULT 'ACTIVE'`,
  `ALTER TABLE loan_documents ADD COLUMN signature_verification_status TEXT NOT NULL DEFAULT 'Not Checked'`,
  `ALTER TABLE loan_documents ADD COLUMN signature_match_score REAL DEFAULT NULL`,
  `ALTER TABLE loan_documents ADD COLUMN signature_verification_message TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loan_documents ADD COLUMN signature_crop_path TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loan_documents ADD COLUMN signature_verified_against_id TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE loan_documents ADD COLUMN signature_verified_at TEXT NOT NULL DEFAULT ''`,
];
for (const sql of alterStatements) {
  try {
    db.exec(sql);
  } catch {
    // Column already exists
  }
}

// Tracked non-destructive schema migrations registry
db.exec(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TEXT NOT NULL
  );
`);

function runVersionedMigration(id: string, description: string, fn: () => void) {
  const already = db.prepare('SELECT id FROM schema_migrations WHERE id = ?').get(id);
  if (already) return;
  backupDatabaseBeforeMigration(id);
  fn();
  db.prepare('INSERT INTO schema_migrations (id, description, applied_at) VALUES (?, ?, ?)').run(
    id,
    description,
    new Date().toISOString()
  );
  checkpointDatabase('TRUNCATE');
}

runVersionedMigration(
  '20261218_001_webauthn_login_challenges',
  'Create persistent webauthn_login_challenges table for discoverable passkey sign-in',
  () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS webauthn_login_challenges (
        id TEXT PRIMARY KEY,
        challenge TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'login',
        rp_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `);
  }
);

runVersionedMigration(
  '20261218_002_signature_verification_fields',
  'Ensure signature verification audit columns exist on loan_documents',
  () => {
    const cols = db.prepare('PRAGMA table_info(loan_documents)').all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    const additions: Array<[string, string]> = [
      ['signature_verification_status', `ALTER TABLE loan_documents ADD COLUMN signature_verification_status TEXT NOT NULL DEFAULT 'Not Checked'`],
      ['signature_match_score', `ALTER TABLE loan_documents ADD COLUMN signature_match_score REAL DEFAULT NULL`],
      ['signature_verification_message', `ALTER TABLE loan_documents ADD COLUMN signature_verification_message TEXT NOT NULL DEFAULT ''`],
      ['signature_crop_path', `ALTER TABLE loan_documents ADD COLUMN signature_crop_path TEXT NOT NULL DEFAULT ''`],
      ['signature_verified_against_id', `ALTER TABLE loan_documents ADD COLUMN signature_verified_against_id TEXT NOT NULL DEFAULT ''`],
      ['signature_verified_at', `ALTER TABLE loan_documents ADD COLUMN signature_verified_at TEXT NOT NULL DEFAULT ''`],
    ];
    for (const [col, stmt] of additions) {
      if (!names.has(col)) db.exec(stmt);
    }
  }
);

// Upgrade existing repayment_schedules CHECK constraint to include 'Due' and 'Failed'
try {
  const schTableDef = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'repayment_schedules'`)
    .get() as { sql?: string } | undefined;
  if (schTableDef?.sql && (!schTableDef.sql.includes(`'Due'`) || !schTableDef.sql.includes(`'Failed'`))) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN TRANSACTION;
      CREATE TABLE repayment_schedules_new (
        id TEXT PRIMARY KEY,
        loan_id TEXT NOT NULL,
        borrower_id TEXT NOT NULL,
        installment_number INTEGER NOT NULL DEFAULT 1,
        amount REAL NOT NULL,
        principal_component REAL NOT NULL DEFAULT 0,
        interest_component REAL NOT NULL DEFAULT 0,
        remaining_balance_after REAL NOT NULL DEFAULT 0,
        due_date TEXT NOT NULL,
        reminder_date TEXT NOT NULL,
        frequency TEXT NOT NULL DEFAULT 'Monthly',
        status TEXT NOT NULL CHECK(status IN ('Upcoming', 'Due', 'Paid', 'Overdue', 'Failed', 'Cancelled', 'Pending')) DEFAULT 'Upcoming',
        paid_amount REAL NOT NULL DEFAULT 0,
        paid_at TEXT NOT NULL DEFAULT '',
        failure_reason TEXT NOT NULL DEFAULT '',
        repayment_id TEXT DEFAULT NULL,
        reminder_sent_for_due_date TEXT NOT NULL DEFAULT '',
        overdue_sent_for_due_date TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (loan_id) REFERENCES loans(id),
        FOREIGN KEY (borrower_id) REFERENCES users(id)
      );
      INSERT INTO repayment_schedules_new (
        id, loan_id, borrower_id, installment_number, amount,
        principal_component, interest_component, remaining_balance_after,
        due_date, reminder_date, frequency, status, paid_amount, paid_at,
        failure_reason, repayment_id, reminder_sent_for_due_date, overdue_sent_for_due_date,
        created_by, created_at, updated_at
      )
      SELECT
        id, loan_id, borrower_id, installment_number, amount,
        COALESCE(principal_component, 0), COALESCE(interest_component, 0), COALESCE(remaining_balance_after, 0),
        due_date, reminder_date, frequency,
        CASE WHEN status = 'Pending' THEN 'Due' ELSE status END,
        paid_amount, paid_at,
        COALESCE(failure_reason, ''), repayment_id, reminder_sent_for_due_date, overdue_sent_for_due_date,
        created_by, created_at, updated_at
      FROM repayment_schedules;
      DROP TABLE repayment_schedules;
      ALTER TABLE repayment_schedules_new RENAME TO repayment_schedules;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  } else {
    db.exec(`UPDATE repayment_schedules SET status = 'Due' WHERE status = 'Pending'`);
  }
} catch (err) {
  try {
    db.exec('ROLLBACK; PRAGMA foreign_keys = ON;');
  } catch {
    // ignore
  }
  console.error('Repayment schedules migration check warning:', err);
}

// Upgrade existing users table CHECK constraint to allow 'auditor' if created with older schema
try {
  const tableDef = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
    .get() as { sql?: string } | undefined;
  if (tableDef?.sql && !tableDef.sql.includes(`'auditor'`)) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN TRANSACTION;
      CREATE TABLE users_new (
        id TEXT PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('borrower', 'lender', 'admin', 'auditor')),
        did TEXT UNIQUE NOT NULL,
        wallet_address TEXT NOT NULL,
        credential_json TEXT NOT NULL,
        avatar_url TEXT NOT NULL,
        profile_status TEXT NOT NULL DEFAULT 'INCOMPLETE',
        identity_status TEXT NOT NULL DEFAULT 'Not Started',
        document_status TEXT NOT NULL DEFAULT 'Documents Pending',
        biometric_status TEXT NOT NULL DEFAULT 'Not Enabled',
        signature_status TEXT NOT NULL DEFAULT 'Not Uploaded',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO users_new (
        id, full_name, email, password_hash, role, did, wallet_address, credential_json, avatar_url,
        profile_status, identity_status, document_status, biometric_status, signature_status, created_at, updated_at
      )
      SELECT
        id, full_name, email, password_hash, role, did, wallet_address, credential_json, avatar_url,
        profile_status, identity_status, document_status, biometric_status, signature_status, created_at, updated_at
      FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }
} catch (err) {
  try {
    db.exec('ROLLBACK; PRAGMA foreign_keys = ON;');
  } catch {
    // ignore
  }
  console.error('Users table migration check warning:', err);
}

export interface RequiredDocSpec {
  docKey: string;
  docType: string;
  classifierCategory: string;
  description: string;
  required: boolean;
}

export function getRequiredDocumentsForBorrower(employmentType: string, loanPurpose: string): RequiredDocSpec[] {
  const baseDocs: RequiredDocSpec[] = [
    {
      docKey: 'identity_proof',
      docType: 'Aadhaar Demo Identity Document',
      classifierCategory: 'Aadhaar Demo Document',
      description: 'Simulated / fictional Aadhaar demo document (PDF, JPG, PNG)',
      required: true,
    },
    {
      docKey: 'pan_proof',
      docType: 'PAN Demo Document',
      classifierCategory: 'PAN Demo Document',
      description: 'Simulated / fictional PAN demo document (PDF, JPG, PNG)',
      required: true,
    },
    {
      docKey: 'address_proof',
      docType: 'Address Proof',
      classifierCategory: 'Address Proof',
      description: 'Sample utility bill or fictional address certificate',
      required: true,
    },
  ];

  const isStudent =
    employmentType === 'Student' ||
    loanPurpose.toLowerCase().includes('education') ||
    loanPurpose.toLowerCase().includes('student');

  if (isStudent) {
    return [
      ...baseDocs,
      {
        docKey: 'student_id',
        docType: 'Student ID',
        classifierCategory: 'Student ID',
        description: 'Sample institutional student identification card',
        required: true,
      },
      {
        docKey: 'admission_certificate',
        docType: 'Admission or Fee Document',
        classifierCategory: 'Admission or Fee Document',
        description: 'Sample university enrollment / admission letter',
        required: true,
      },
      {
        docKey: 'fee_structure',
        docType: 'Fee Structure Document',
        classifierCategory: 'Admission or Fee Document',
        description: 'Sample academic fee schedule document',
        required: true,
      },
      {
        docKey: 'guardian_income_proof',
        docType: 'Income Proof (Guardian)',
        classifierCategory: 'Income Proof',
        description: 'Sample co-applicant / guardian income proof',
        required: true,
      },
    ];
  }

  if (employmentType === 'Self-Employed' || employmentType === 'Business Owner' || employmentType === 'Freelancer') {
    return [
      ...baseDocs,
      {
        docKey: 'income_statement',
        docType: 'Income Proof',
        classifierCategory: 'Income Proof',
        description: 'Synthetic self-employed income / ITR summary',
        required: true,
      },
      {
        docKey: 'business_registration',
        docType: 'Employment / Business Proof',
        classifierCategory: 'Employment Proof',
        description: 'Sample sole proprietorship or freelance registration certificate',
        required: true,
      },
      {
        docKey: 'bank_statement',
        docType: 'Bank Statement (Synthetic Demo)',
        classifierCategory: 'Bank Statement',
        description: 'Synthetic 3-month sample cash-flow statement',
        required: true,
      },
    ];
  }

  // Salaried default
  return [
    ...baseDocs,
    {
      docKey: 'salary_slips',
      docType: 'Income Proof (Salary Slips)',
      classifierCategory: 'Income Proof',
      description: 'Synthetic recent monthly salary statement',
      required: true,
    },
    {
      docKey: 'employment_certificate',
      docType: 'Employment Proof',
      classifierCategory: 'Employment Proof',
      description: 'Sample HR / employer confirmation certificate',
      required: true,
    },
    {
      docKey: 'bank_statement',
      docType: 'Bank Statement (Synthetic Demo)',
      classifierCategory: 'Bank Statement',
      description: 'Synthetic 3-month sample bank statement',
      required: true,
    },
  ];
}

export function createNotification(
  userId: string,
  title: string,
  message: string,
  type = 'info',
  meta?: {
    loanId?: string | null;
    scheduleId?: string | null;
    repaymentAmount?: number | null;
    dueDate?: string | null;
    notificationDate?: string | null;
    channelSummary?: string;
    dedupeKey?: string | null;
  }
) {
  if (meta?.dedupeKey) {
    const existing = db
      .prepare('SELECT id FROM notifications WHERE dedupe_key = ? LIMIT 1')
      .get(meta.dedupeKey) as { id: string } | undefined;
    if (existing) return existing.id;
  }
  const id = `NTF-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  const notifDate = meta?.notificationDate || now.slice(0, 10);
  db.prepare(
    `INSERT INTO notifications (
      id, user_id, loan_id, schedule_id, title, message, type,
      repayment_amount, due_date, notification_date, channel_summary, dedupe_key, read, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    id,
    userId,
    meta?.loanId ?? null,
    meta?.scheduleId ?? null,
    title,
    message,
    type,
    meta?.repaymentAmount ?? null,
    meta?.dueDate ?? null,
    notifDate,
    meta?.channelSummary || 'In-App',
    meta?.dedupeKey ?? null,
    now
  );
  return id;
}

export function computeReminderDate(dueDateIso: string): string {
  const clean = dueDateIso.trim().slice(0, 10);
  const dt = new Date(`${clean}T00:00:00.000Z`);
  if (Number.isNaN(dt.getTime())) {
    throw new Error('Invalid due date format (expected YYYY-MM-DD).');
  }
  dt.setUTCDate(dt.getUTCDate() - 3);
  return dt.toISOString().slice(0, 10);
}

export function recordLoginActivity(userId: string, method: string, deviceLabel: string, status = 'Success') {
  const id = `LOG-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO login_activity (id, user_id, method, device_label, status, timestamp)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, userId, method, deviceLabel.slice(0, 160), status, now);
}

export function recordSignatureAudit(params: {
  userId: string;
  signatureId?: string;
  loanId?: string | null;
  action: string;
  details: string;
  actorId: string;
}) {
  const id = `SAU-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO signature_audit_events (id, user_id, signature_id, loan_id, action, details, actor_id, timestamp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.userId,
    params.signatureId || '',
    params.loanId ?? null,
    params.action,
    params.details,
    params.actorId,
    now
  );
}

export function recordBiometricAudit(params: {
  userId: string;
  credentialId?: string;
  eventType: string;
  details: string;
}) {
  const id = `BAU-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO biometric_audit_events (id, user_id, credential_id, event_type, details, timestamp)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, params.userId, params.credentialId || '', params.eventType, params.details, now);
}

export function recordAuditorEvent(params: {
  actorId: string;
  actorDid: string;
  eventType: string;
  loanId?: string | null;
  targetId?: string | null;
  status: string;
  details: Record<string, unknown>;
}) {
  const id = `AUD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO auditor_audit_events (
      id, actor_id, actor_did, event_type, loan_id, target_id, status, details_json, timestamp
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.actorId,
    params.actorDid,
    params.eventType,
    params.loanId ?? null,
    params.targetId ?? null,
    params.status,
    JSON.stringify(params.details),
    now
  );
  return { id, timestamp: now };
}

export function recordAuditLog(params: {
  actorId: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  details: Record<string, unknown>;
}) {
  const id = `ALOG-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.actorId,
    params.actorRole,
    params.action,
    params.entityType,
    params.entityId,
    JSON.stringify(params.details),
    now
  );
  return { id, createdAt: now };
}

export async function appendLedgerBlock(params: {
  loanId: string;
  eventType: LedgerEventType;
  actorDid: string;
  payload: Record<string, unknown>;
}) {
  const lastRow = db
    .prepare('SELECT block_index, current_hash FROM ledger_blocks ORDER BY block_index DESC LIMIT 1')
    .get() as { block_index: number; current_hash: string } | undefined;

  const blockIndex = lastRow ? lastRow.block_index + 1 : 0;
  const previousHash = lastRow ? lastRow.current_hash : '0x' + '0'.repeat(64);
  const txId = `FTX-${String(blockIndex).padStart(4, '0')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const timestamp = new Date().toISOString();
  const payloadJson = JSON.stringify(params.payload);

  const currentHash = computeBlockHash({
    blockIndex,
    txId,
    loanId: params.loanId,
    eventType: params.eventType,
    actorDid: params.actorDid,
    timestamp,
    payloadJson,
    previousHash,
  });

  const signature = await signBlockHash(currentHash);

  db.prepare(
    `INSERT INTO ledger_blocks (
      block_index, tx_id, loan_id, event_type, actor_did, timestamp,
      payload_json, original_payload_json, previous_hash, current_hash, signature
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    blockIndex,
    txId,
    params.loanId,
    params.eventType,
    params.actorDid,
    timestamp,
    payloadJson,
    payloadJson,
    previousHash,
    currentHash,
    signature
  );

  return { blockIndex, txId, currentHash, previousHash, timestamp };
}

export function saveContractReceipt(receipt: {
  txHash: string;
  methodName: string;
  loanId: string;
  callerAddress: string;
  calldataHex: string;
  status: 'SUCCESS' | 'REVERTED';
  revertReason: string | null;
  gasUsed: number;
  blockNumber: number;
  timestamp: string;
}) {
  const id = `CTX-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  db.prepare(
    `INSERT INTO contract_executions (
      id, tx_hash, method_name, loan_id, caller_address, calldata_hex,
      status, revert_reason, gas_used, block_number, timestamp
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    receipt.txHash,
    receipt.methodName,
    receipt.loanId,
    receipt.callerAddress,
    receipt.calldataHex,
    receipt.status,
    receipt.revertReason,
    receipt.gasUsed,
    receipt.blockNumber,
    receipt.timestamp
  );
}

export async function initializeDatabaseSeed() {
  const userCountRow = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
  if (userCountRow.cnt > 0) {
    db.prepare(
      `UPDATE users SET profile_status = 'COMPLETED', identity_status = 'Verified', document_status = 'All Required Documents Submitted'
       WHERE id IN ('USR-LENDER-01', 'USR-LENDER-02', 'USR-ADMIN-01', 'USR-AUDITOR-01', 'USR-BORROWER-01') AND profile_status = 'INCOMPLETE'`
    ).run();
    // Migrate existing seeded compliance auditor to 'auditor' role
    db.prepare(
      `UPDATE users SET role = 'auditor', updated_at = ? WHERE email = 'arvind.auditor@fintrust.demo' AND role != 'auditor'`
    ).run(new Date().toISOString());

    // Ensure Arjun Mehta (Institutional Lender/Admin) is seeded in existing databases
    const arjunExists = db.prepare('SELECT id FROM users WHERE email = ?').get('arjun.lender@fintrust.demo');
    if (!arjunExists) {
      const now = new Date().toISOString();
      const arjunIdentity = await createDemoIdentity({
        fullName: 'Arjun Mehta',
        email: 'arjun.lender@fintrust.demo',
        role: 'lender',
      });
      db.prepare(
        `INSERT INTO users (
          id, full_name, email, password_hash, role, did, wallet_address, credential_json, avatar_url,
          profile_status, identity_status, document_status, biometric_status, signature_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', 'Verified', 'All Required Documents Submitted', 'Not Enabled', 'Not Uploaded', ?, ?)`
      ).run(
        'USR-LENDER-02',
        'Arjun Mehta',
        'arjun.lender@fintrust.demo',
        hashPassword('Lender@2026'),
        'lender',
        arjunIdentity.did,
        arjunIdentity.walletAddress,
        JSON.stringify(arjunIdentity.credential),
        '/src/assets/images/avatar_lender_exec_1797571710132.jpg',
        now,
        now
      );
      await appendLedgerBlock({
        loanId: 'IDENTITY-REGISTRY',
        eventType: 'LENDER_REGISTERED',
        actorDid: arjunIdentity.did,
        payload: { fullName: 'Arjun Mehta', role: 'lender', walletAddress: arjunIdentity.walletAddress },
      });
    }
    await ensureSeededScheduleAndReceipt();
    await ensurePriyaSeeded();
    ensureSeededVerificationsAndPreferences();
    checkpointDatabase('TRUNCATE');
    return;
  }

  const now = new Date().toISOString();

  await appendLedgerBlock({
    loanId: 'SYSTEM-GENESIS',
    eventType: 'GENESIS',
    actorDid: 'did:fintrust:authority:genesis',
    payload: {
      network: 'FinTrust Permissioned Verification Chain',
      contractAddress: smartContractEngine.getArtifact().contractAddress,
      note: 'Genesis block initialized',
    },
  });

  // Seed Institutional Lender / Admin (Meera Nair)
  const lenderId = 'USR-LENDER-01';
  const lenderIdentity = await createDemoIdentity({
    fullName: 'Meera Nair',
    email: 'meera.lender@fintrust.demo',
    role: 'lender',
  });
  db.prepare(
    `INSERT INTO users (
      id, full_name, email, password_hash, role, did, wallet_address, credential_json, avatar_url,
      profile_status, identity_status, document_status, biometric_status, signature_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', 'Verified', 'All Required Documents Submitted', 'Not Enabled', 'Not Uploaded', ?, ?)`
  ).run(
    lenderId,
    'Meera Nair',
    'meera.lender@fintrust.demo',
    hashPassword('Lender@2026'),
    'lender',
    lenderIdentity.did,
    lenderIdentity.walletAddress,
    JSON.stringify(lenderIdentity.credential),
    '/src/assets/images/avatar_lender_exec_1797571710132.jpg',
    now,
    now
  );

  await appendLedgerBlock({
    loanId: 'IDENTITY-REGISTRY',
    eventType: 'LENDER_REGISTERED',
    actorDid: lenderIdentity.did,
    payload: { fullName: 'Meera Nair', role: 'lender', walletAddress: lenderIdentity.walletAddress },
  });

  // Seed Institutional Lender / Admin (Arjun Mehta)
  const arjunId = 'USR-LENDER-02';
  const arjunIdentity = await createDemoIdentity({
    fullName: 'Arjun Mehta',
    email: 'arjun.lender@fintrust.demo',
    role: 'lender',
  });
  db.prepare(
    `INSERT INTO users (
      id, full_name, email, password_hash, role, did, wallet_address, credential_json, avatar_url,
      profile_status, identity_status, document_status, biometric_status, signature_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', 'Verified', 'All Required Documents Submitted', 'Not Enabled', 'Not Uploaded', ?, ?)`
  ).run(
    arjunId,
    'Arjun Mehta',
    'arjun.lender@fintrust.demo',
    hashPassword('Lender@2026'),
    'lender',
    arjunIdentity.did,
    arjunIdentity.walletAddress,
    JSON.stringify(arjunIdentity.credential),
    '/src/assets/images/avatar_lender_exec_1797571710132.jpg',
    now,
    now
  );

  await appendLedgerBlock({
    loanId: 'IDENTITY-REGISTRY',
    eventType: 'LENDER_REGISTERED',
    actorDid: arjunIdentity.did,
    payload: { fullName: 'Arjun Mehta', role: 'lender', walletAddress: arjunIdentity.walletAddress },
  });

  // Seed Independent Compliance Auditor (Arvind Kulkarni)
  const auditorId = 'USR-AUDITOR-01';
  const auditorIdentity = await createDemoIdentity({
    fullName: 'Arvind Kulkarni',
    email: 'arvind.auditor@fintrust.demo',
    role: 'auditor',
  });
  db.prepare(
    `INSERT INTO users (
      id, full_name, email, password_hash, role, did, wallet_address, credential_json, avatar_url,
      profile_status, identity_status, document_status, biometric_status, signature_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', 'Verified', 'All Required Documents Submitted', 'Not Enabled', 'Not Uploaded', ?, ?)`
  ).run(
    auditorId,
    'Arvind Kulkarni',
    'arvind.auditor@fintrust.demo',
    hashPassword('Auditor@2026'),
    'auditor',
    auditorIdentity.did,
    auditorIdentity.walletAddress,
    JSON.stringify(auditorIdentity.credential),
    '/src/assets/images/avatar_auditor_admin_1797571711851.jpg',
    now,
    now
  );

  await appendLedgerBlock({
    loanId: 'IDENTITY-REGISTRY',
    eventType: 'AUDITOR_REGISTERED',
    actorDid: auditorIdentity.did,
    payload: { fullName: 'Arvind Kulkarni', role: 'auditor', walletAddress: auditorIdentity.walletAddress },
  });

  // Seed Sample Borrower (Ananya Verma)
  const sampleBorrowerId = 'USR-BORROWER-01';
  const ananyaIdentity = await createDemoIdentity({
    fullName: 'Ananya Verma',
    email: 'ananya.demo@fintrust.demo',
    role: 'borrower',
  });
  db.prepare(
    `INSERT INTO users (
      id, full_name, email, password_hash, role, did, wallet_address, credential_json, avatar_url,
      profile_status, identity_status, document_status, biometric_status, signature_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', 'Verified', 'All Required Documents Submitted', 'Not Enabled', 'Not Uploaded', ?, ?)`
  ).run(
    sampleBorrowerId,
    'Ananya Verma',
    'ananya.demo@fintrust.demo',
    hashPassword('Borrower@2026'),
    'borrower',
    ananyaIdentity.did,
    ananyaIdentity.walletAddress,
    JSON.stringify(ananyaIdentity.credential),
    '/src/assets/images/avatar_borrower_rahul_1797571710359.jpg',
    now,
    now
  );

  db.prepare(
    `INSERT INTO user_profiles (
      user_id, full_name, date_of_birth, gender, email, mobile_number, nationality, address, city, state, postal_code,
      occupation, employment_status, company_name, income_source, work_experience_years, education_qualification,
      employment_type, monthly_income, monthly_expenses, existing_loans_count, existing_monthly_emi,
      repayment_history_score, preferred_loan_amount, loan_purpose, completion_percent, confirmed, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, 1, ?)`
  ).run(
    sampleBorrowerId,
    'Ananya Verma',
    '1995-08-14',
    'Female',
    'ananya.demo@fintrust.demo',
    '+91 9800001001',
    'Indian',
    '42 MG Road, Indiranagar',
    'Bengaluru',
    'Karnataka',
    '560038',
    'Operations Manager',
    'Employed Full-Time',
    'Verma Logistics Pvt Ltd',
    'Monthly Salary',
    5,
    'MBA Operations',
    'Salaried',
    72000,
    24000,
    1,
    6500,
    91,
    48000,
    'Small Business Working Capital',
    now
  );

  db.prepare(
    `INSERT INTO identity_verifications (
      user_id, demo_aadhaar_ref, demo_pan_ref, date_of_birth, name_match_status, identity_status,
      digital_signature_verified, credential_timestamp, biometric_enabled, biometric_device_status, updated_at
    ) VALUES (?, ?, ?, ?, 'Matched', 'Verified', 1, ?, 0, 'Not Checked', ?)`
  ).run(sampleBorrowerId, 'DEMO-AAD-0000-1001', 'DEMOP1001A', '1995-08-14', now, now);

  await appendLedgerBlock({
    loanId: 'IDENTITY-REGISTRY',
    eventType: 'BORROWER_REGISTERED',
    actorDid: ananyaIdentity.did,
    payload: { fullName: 'Ananya Verma', role: 'borrower', walletAddress: ananyaIdentity.walletAddress },
  });

  // Historical sample loan for Ananya
  const sampleLoanId = 'LN-2026-1001';
  const sampleFeatures = {
    monthlyIncome: 72000,
    requestedAmount: 48000,
    existingMonthlyDebt: 6500,
    repaymentHistoryScore: 91,
    loanTenureMonths: 12,
    employmentStability: 3,
  };
  const prediction = creditRiskModel.predict(sampleFeatures);
  const contractAddr = smartContractEngine.getArtifact().contractAddress;

  const regReceipt = smartContractEngine.executeRegisterApplication({
    loanId: sampleLoanId,
    borrowerAddress: ananyaIdentity.walletAddress,
    principalAmount: 48000,
    existingState: null,
  });
  saveContractReceipt(regReceipt);

  const appReceipt = smartContractEngine.executeApproveLoan({
    loanId: sampleLoanId,
    lenderAddress: lenderIdentity.walletAddress,
    reason: 'Strong repayment history (91/100) and conservative 14.6% DTI.',
    state: regReceipt.resultingState,
  });
  saveContractReceipt(appReceipt);

  const disbReceipt = smartContractEngine.executeDisburseLoan({
    loanId: sampleLoanId,
    lenderAddress: lenderIdentity.walletAddress,
    state: appReceipt.resultingState,
  });
  saveContractReceipt(disbReceipt);

  const repReceipt = smartContractEngine.executeRecordRepayment({
    loanId: sampleLoanId,
    borrowerAddress: ananyaIdentity.walletAddress,
    amount: 8000,
    state: disbReceipt.resultingState,
  });
  saveContractReceipt(repReceipt);

  const pdfBuffer = await generateLoanAgreementPdf({
    loanId: sampleLoanId,
    borrowerName: 'Ananya Verma',
    borrowerDid: ananyaIdentity.did,
    lenderName: 'Meera Nair',
    lenderDid: lenderIdentity.did,
    principalAmount: 48000,
    tenureMonths: 12,
    estimatedEmi: prediction.proposedEmi,
    riskCategory: prediction.riskCategory,
    contractAddress: contractAddr,
    decisionReason: 'Strong repayment history (91/100) and conservative 14.6% DTI.',
    createdAt: now,
  });
  const ipfsRes = await storeToIpfs(pdfBuffer, `${sampleLoanId}-agreement.pdf`);

  db.prepare(
    `INSERT INTO ipfs_documents (
      id, cid, loan_id, file_name, doc_type, size_bytes, sha256_hex, storage_mode, gateway_url, uploaded_by_did, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `DOC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    ipfsRes.cid,
    sampleLoanId,
    `${sampleLoanId}-agreement.pdf`,
    'Loan Agreement PDF',
    ipfsRes.sizeBytes,
    ipfsRes.sha256Hex,
    ipfsRes.storageMode,
    ipfsRes.gatewayUrl,
    lenderIdentity.did,
    now
  );

  db.prepare(
    `INSERT INTO loans (
      id, borrower_id, borrower_name, borrower_did, borrower_wallet, purpose,
      monthly_income, requested_amount, existing_monthly_debt, repayment_history_score,
      loan_tenure_months, employment_stability, status, outstanding_balance, total_repaid,
      risk_category, risk_prediction_json, decision_reason, lender_id, lender_name,
      lender_did, ipfs_cid, contract_address, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    sampleLoanId,
    sampleBorrowerId,
    'Ananya Verma',
    ananyaIdentity.did,
    ananyaIdentity.walletAddress,
    'Small Business Working Capital',
    sampleFeatures.monthlyIncome,
    sampleFeatures.requestedAmount,
    sampleFeatures.existingMonthlyDebt,
    sampleFeatures.repaymentHistoryScore,
    sampleFeatures.loanTenureMonths,
    sampleFeatures.employmentStability,
    'Disbursed',
    40000,
    8000,
    prediction.riskCategory,
    JSON.stringify(prediction),
    'Strong repayment history (91/100) and conservative 14.6% DTI.',
    lenderId,
    'Meera Nair',
    lenderIdentity.did,
    ipfsRes.cid,
    contractAddr,
    now,
    now
  );

  await appendLedgerBlock({
    loanId: sampleLoanId,
    eventType: 'LOAN_APPLIED',
    actorDid: ananyaIdentity.did,
    payload: { requestedAmount: 48000, tenureMonths: 12, purpose: 'Small Business Working Capital' },
  });
  await appendLedgerBlock({
    loanId: sampleLoanId,
    eventType: 'AI_RISK_ASSESSED',
    actorDid: 'did:fintrust:ml-engine:rf-v1',
    payload: { riskCategory: prediction.riskCategory, probabilities: prediction.probabilities },
  });
  await appendLedgerBlock({
    loanId: sampleLoanId,
    eventType: 'LOAN_APPROVED',
    actorDid: lenderIdentity.did,
    payload: { decision: 'Approved', reason: 'Strong repayment history (91/100) and conservative 14.6% DTI.' },
  });
  await appendLedgerBlock({
    loanId: sampleLoanId,
    eventType: 'LOAN_DISBURSED',
    actorDid: lenderIdentity.did,
    payload: { disbursedAmount: 48000, contractTxHash: disbReceipt.txHash },
  });
  await appendLedgerBlock({
    loanId: sampleLoanId,
    eventType: 'IPFS_AGREEMENT_ANCHORED',
    actorDid: lenderIdentity.did,
    payload: { cid: ipfsRes.cid, sha256: ipfsRes.sha256Hex },
  });
  const repBlock = await appendLedgerBlock({
    loanId: sampleLoanId,
    eventType: 'REPAYMENT_COMPLETED',
    actorDid: ananyaIdentity.did,
    payload: { amountPaid: 8000, remainingBalance: 40000, contractTxHash: repReceipt.txHash },
  });

  db.prepare(
    `INSERT INTO repayments (
      id, loan_id, borrower_id, amount, previous_balance, remaining_balance,
      payment_method, status, contract_tx_hash, ledger_tx_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'SUCCESS', ?, ?, ?)`
  ).run(
    'REP-1001',
    sampleLoanId,
    sampleBorrowerId,
    8000,
    48000,
    40000,
    'Simulated NetBanking',
    repReceipt.txHash,
    repBlock.txId,
    now
  );

  await ensureSeededScheduleAndReceipt();
  await ensurePriyaSeeded();
  ensureSeededVerificationsAndPreferences();
}

async function ensureSeededScheduleAndReceipt() {
  const sampleLoan = db.prepare(`SELECT * FROM loans WHERE id = 'LN-2026-1001'`).get() as any;
  if (!sampleLoan) return;

  // Backfill previous_balance on REP-1001 if needed and generate PDF receipt if missing
  const repRow = db.prepare(`SELECT * FROM repayments WHERE id = 'REP-1001'`).get() as any;
  if (repRow) {
    if (!repRow.previous_balance) {
      db.prepare(`UPDATE repayments SET previous_balance = 48000, status = 'SUCCESS' WHERE id = 'REP-1001'`).run();
    }
    const existingRcpt = db.prepare(`SELECT id FROM payment_receipts WHERE repayment_id = 'REP-1001'`).get();
    if (!existingRcpt) {
      const rcptId = 'RCPT-ID-1001';
      const rcptNumber = 'RCPT-2026-1001';
      const pdfBuffer = await generatePaymentReceiptPdf({
        receiptNumber: rcptNumber,
        repaymentId: repRow.id,
        loanId: sampleLoan.id,
        borrowerId: sampleLoan.borrower_id,
        borrowerName: sampleLoan.borrower_name,
        borrowerDid: sampleLoan.borrower_did,
        amountPaid: Number(repRow.amount),
        previousBalance: 48000,
        remainingBalance: Number(repRow.remaining_balance),
        paymentStatus: 'SUCCESS',
        paymentMethod: repRow.payment_method || 'Simulated NetBanking',
        paidAt: repRow.created_at,
        contractTxHash: repRow.contract_tx_hash,
        ledgerTxId: repRow.ledger_tx_id,
        contractAddress: sampleLoan.contract_address,
      });
      const pdfPath = path.resolve(PAYMENT_RECEIPTS_DIR, `${rcptNumber}.pdf`);
      if (pdfPath.startsWith(PAYMENT_RECEIPTS_DIR + path.sep)) {
        fs.writeFileSync(pdfPath, pdfBuffer);
      }
      const ipfsRes = await storeToIpfs(pdfBuffer, `${rcptNumber}.pdf`, 'application/pdf');
      db.prepare(
        `INSERT INTO payment_receipts (
          id, receipt_number, repayment_id, loan_id, borrower_id, borrower_name,
          amount_paid, previous_balance, remaining_balance, payment_status, payment_method,
          contract_tx_hash, ledger_tx_id, sha256_hex, ipfs_cid, pdf_path, generated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUCCESS', ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        rcptId,
        rcptNumber,
        repRow.id,
        sampleLoan.id,
        sampleLoan.borrower_id,
        sampleLoan.borrower_name,
        Number(repRow.amount),
        48000,
        Number(repRow.remaining_balance),
        repRow.payment_method || 'Simulated NetBanking',
        repRow.contract_tx_hash,
        repRow.ledger_tx_id,
        ipfsRes.sha256Hex,
        ipfsRes.cid,
        pdfPath,
        repRow.created_at
      );
      db.prepare(`UPDATE repayments SET receipt_id = ?, receipt_number = ? WHERE id = 'REP-1001'`).run(
        rcptId,
        rcptNumber
      );
      db.prepare(
        `INSERT INTO ipfs_documents (
          id, cid, loan_id, file_name, doc_type, mime_type, size_bytes, sha256_hex, storage_mode, external_verified, pinata_error, gateway_url, uploaded_by_did, created_at
        ) VALUES (?, ?, ?, ?, ?, 'application/pdf', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        `DOC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        ipfsRes.cid,
        sampleLoan.id,
        `${rcptNumber}.pdf`,
        'Payment Receipt PDF',
        ipfsRes.sizeBytes,
        ipfsRes.sha256Hex,
        ipfsRes.storageMode,
        ipfsRes.externalVerified ? 1 : 0,
        ipfsRes.pinataError || '',
        ipfsRes.gatewayUrl,
        sampleLoan.borrower_did,
        repRow.created_at
      );
    }
  }

  const existingSchedule = db
    .prepare(`SELECT id FROM repayment_schedules WHERE loan_id = 'LN-2026-1001' LIMIT 1`)
    .get();
  if (!existingSchedule && sampleLoan.status === 'Disbursed' && Number(sampleLoan.outstanding_balance) > 0) {
    const due = new Date();
    due.setUTCDate(due.getUTCDate() + 14);
    const dueDate = due.toISOString().slice(0, 10);
    const reminderDate = computeReminderDate(dueDate);
    const now = new Date().toISOString();
    let emi = 4256;
    try {
      const parsed = JSON.parse(sampleLoan.risk_prediction_json || '{}');
      if (Number(parsed.proposedEmi) > 0) emi = Math.min(Math.round(parsed.proposedEmi), Number(sampleLoan.outstanding_balance));
    } catch {
      // keep default
    }
    db.prepare(
      `INSERT INTO repayment_schedules (
        id, loan_id, borrower_id, installment_number, amount, due_date, reminder_date,
        frequency, status, paid_amount, paid_at, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, 2, ?, ?, ?, 'Monthly', 'Upcoming', 0, '', 'USR-LENDER-01', ?, ?)`
    ).run(
      'SCH-1002',
      sampleLoan.id,
      sampleLoan.borrower_id,
      emi,
      dueDate,
      reminderDate,
      now,
      now
    );
  }
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createInkSignaturePngBuffer(): Buffer {
  const width = 220;
  const height = 70;
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(height * rowSize);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const idx = rowStart + 1 + x * 4;
      raw[idx] = 255;
      raw[idx + 1] = 255;
      raw[idx + 2] = 255;
      raw[idx + 3] = 255;
    }
  }
  const paintDot = (cx: number, cy: number, radius = 1) => {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const px = Math.round(cx + dx);
        const py = Math.round(cy + dy);
        if (px >= 0 && px < width && py >= 0 && py < height) {
          const idx = py * rowSize + 1 + px * 4;
          raw[idx] = 10;
          raw[idx + 1] = 22;
          raw[idx + 2] = 40;
          raw[idx + 3] = 255;
        }
      }
    }
  };
  for (let t = 0; t <= 400; t++) {
    const u = t / 400;
    const x = 18 + u * 175;
    const y = 38 - Math.sin(u * Math.PI * 5) * 14 * (1 - u * 0.35) + Math.cos(u * Math.PI * 2) * 5;
    paintDot(x, y, 1);
  }
  for (let x = 22; x <= 198; x++) {
    paintDot(x, 56 - Math.sin((x - 22) / 55) * 2, 0);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function generateSyntheticDocPdfBuffer(docKey: string, fullName: string, did: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.rect(0, 0, doc.page.width, 72).fill('#0A1628');
    doc.fillColor('#FFFFFF').fontSize(15).font('Helvetica-Bold');

    if (docKey === 'identity_proof') {
      doc.text('AADHAAR DEMO IDENTITY DOCUMENT (SYNTHETIC)', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).text('UIDAI-STYLE SYNTHETIC DEMO AADHAAR RECORD', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Holder Name: ${fullName}`, 50, 126);
      doc.text('Demo Aadhaar Number: DEMO-AAD-4821-2002', 50, 146);
      doc.text('Date of Birth: 1997-04-22  |  Gender: Female', 50, 166);
      doc.text('Address: 18 Koramangala 4th Block, Bengaluru, Karnataka 560034', 50, 186);
      doc.text(`DID Anchor: ${did}`, 50, 206);
    } else if (docKey === 'pan_proof') {
      doc.text('INCOME TAX DEPARTMENT - PAN DEMO CARD (SYNTHETIC)', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).text('PERMANENT ACCOUNT NUMBER (DEMO PAN CARD)', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Taxpayer Name: ${fullName}`, 50, 126);
      doc.text('Demo PAN Number: DEMOP2002S', 50, 146);
      doc.text('PAN Category: Individual Demo Taxpayer', 50, 166);
      doc.text(`DID Anchor: ${did}`, 50, 186);
    } else if (docKey === 'address_proof') {
      doc.text('SYNTHETIC UTILITY BILL - ADDRESS PROOF', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).text('RESIDENTIAL ELECTRICITY & ADDRESS STATEMENT (DEMO)', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Account Holder: ${fullName}`, 50, 126);
      doc.text('Service Address: 18 Koramangala 4th Block, Bengaluru 560034', 50, 146);
      doc.text('Billing Period: Current Cycle  |  Consumer ID: DEMO-UTIL-2002', 50, 166);
    } else if (docKey === 'salary_slips') {
      doc.text('SYNTHETIC INCOME PROOF / SALARY SLIP (DEMO)', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).text('MONTHLY EARNINGS & SALARY PAYSLIP (SYNTHETIC DEMO)', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Employee Name: ${fullName}  |  Employer: FinEdge Analytics Pvt Ltd`, 50, 126);
      doc.text('Gross Monthly Salary: INR 85,000.00  |  Net Take-Home: INR 76,200.00', 50, 146);
    } else if (docKey === 'employment_certificate') {
      doc.text('SYNTHETIC EMPLOYMENT PROOF CERTIFICATE', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).text('HR EMPLOYMENT & DESIGNATION VERIFICATION LETTER (DEMO)', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Employee Name: ${fullName}  |  Designation: Senior Product Analyst`, 50, 126);
      doc.text('Status: Active Full-Time  |  Company: FinEdge Analytics Pvt Ltd  |  Tenure: 4 Years', 50, 146);
    } else {
      doc.text('SYNTHETIC 3-MONTH BANK STATEMENT (DEMO)', 50, 26);
      doc.fillColor('#0F172A').fontSize(12).text('FINTRUST DEMO BANK - ACCOUNT TRANSACTION STATEMENT', 50, 96);
      doc.fontSize(11).font('Helvetica').fillColor('#334155');
      doc.text(`Account Name: ${fullName}  |  Account No: DEMO-XXXX-2002`, 50, 126);
      doc.text('Closing Balance: INR 2,40,800.00  |  Monthly Salary Credits: INR 76,200.00', 50, 146);
    }
    doc.fontSize(9).fillColor('#64748B').text('Synthetic verification document seeded for FinTrust hackathon workflow.', 50, 235);
    doc.end();
  });
}

async function ensurePriyaSeeded() {
  const priyaId = 'USR-BORROWER-02';
  const priyaEmail = 'priya.demo@fintrust.demo';
  const now = new Date().toISOString();

  let priyaRow = db.prepare('SELECT * FROM users WHERE email = ? OR id = ?').get(priyaEmail, priyaId) as any;
  if (!priyaRow) {
    const priyaIdentity = await createDemoIdentity({
      fullName: 'Priya Sharma',
      email: priyaEmail,
      role: 'borrower',
    });
    db.prepare(
      `INSERT INTO users (
        id, full_name, email, password_hash, role, did, wallet_address, credential_json, avatar_url,
        profile_status, identity_status, document_status, biometric_status, signature_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'borrower', ?, ?, ?, ?, 'COMPLETED', 'Verified', 'All Required Documents Submitted', 'Not Enabled', 'Verified', ?, ?)`
    ).run(
      priyaId,
      'Priya Sharma',
      priyaEmail,
      hashPassword('Borrower@2026'),
      priyaIdentity.did,
      priyaIdentity.walletAddress,
      JSON.stringify(priyaIdentity.credential),
      '/src/assets/images/avatar_borrower_rahul_1797571710359.jpg',
      now,
      now
    );

    await appendLedgerBlock({
      loanId: 'IDENTITY-REGISTRY',
      eventType: 'BORROWER_REGISTERED',
      actorDid: priyaIdentity.did,
      payload: { fullName: 'Priya Sharma', role: 'borrower', walletAddress: priyaIdentity.walletAddress },
    });

    createNotification(
      priyaId,
      'Welcome to FinTrust',
      'Your Borrower profile, KYC, digital signature, and Salaried documents are verified. You can apply for a loan immediately.',
      'success'
    );
    priyaRow = db.prepare('SELECT * FROM users WHERE id = ?').get(priyaId) as any;
  }

  const profileExists = db.prepare('SELECT user_id FROM user_profiles WHERE user_id = ?').get(priyaRow.id);
  if (!profileExists) {
    db.prepare(
      `INSERT INTO user_profiles (
        user_id, full_name, date_of_birth, gender, email, mobile_number, nationality, address, city, state, postal_code,
        occupation, employment_status, company_name, income_source, work_experience_years, education_qualification,
        employment_type, monthly_income, monthly_expenses, existing_loans_count, existing_monthly_emi,
        repayment_history_score, preferred_loan_amount, loan_purpose, completion_percent, confirmed, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, 1, ?)`
    ).run(
      priyaRow.id,
      'Priya Sharma',
      '1997-04-22',
      'Female',
      priyaEmail,
      '+91 9820011223',
      'Indian',
      '18 Koramangala 4th Block',
      'Bengaluru',
      'Karnataka',
      '560034',
      'Senior Product Analyst',
      'Employed Full-Time',
      'FinEdge Analytics Pvt Ltd',
      'Monthly Salary',
      4,
      'B.Tech Computer Science',
      'Salaried',
      85000,
      26000,
      0,
      0,
      88,
      120000,
      'Home Renovation',
      now
    );
  }

  const kycExists = db.prepare('SELECT user_id FROM identity_verifications WHERE user_id = ?').get(priyaRow.id);
  if (!kycExists) {
    const challenge = `FINTRUST-KYC-PRIYA2026`;
    const sigHex = `sha256:${crypto.createHash('sha256').update(`${challenge}|${priyaRow.id}|${priyaRow.did}`).digest('hex')}`;
    db.prepare(
      `INSERT INTO identity_verifications (
        user_id, demo_aadhaar_ref, demo_pan_ref, date_of_birth, name_match_status, identity_status,
        challenge_nonce, digital_signature_verified, signature_hex, credential_timestamp, biometric_enabled, biometric_device_status, updated_at
      ) VALUES (?, ?, ?, ?, 'Matched', 'Verified', ?, 1, ?, ?, 0, 'Not Checked', ?)`
    ).run(priyaRow.id, 'DEMO-AAD-4821-2002', 'DEMOP2002S', '1997-04-22', challenge, sigHex, now, now);
  }

  const sigRow = db.prepare('SELECT * FROM user_signatures WHERE user_id = ?').get(priyaRow.id) as any;
  if (!sigRow) {
    const sigId = 'SIG-PRIYA001';
    const pngBuf = createInkSignaturePngBuffer();
    const rawPath = path.resolve(USER_SIGNATURES_DIR, `${sigId}.png`);
    const renderPath = path.resolve(USER_SIGNATURES_DIR, `${sigId}-render.png`);
    fs.writeFileSync(rawPath, pngBuf);
    fs.writeFileSync(renderPath, pngBuf);
    const sha256Hex = crypto.createHash('sha256').update(pngBuf).digest('hex');
    const statement =
      'I confirm this uploaded signature image belongs to me and I consent to attach it to my FinTrust loan confirmation documents.';
    const sealHex = `sha256:${crypto
      .createHash('sha256')
      .update(`${sigId}|${priyaRow.id}|${sha256Hex}|${now}|${statement}`)
      .digest('hex')}`;

    db.prepare(
      `INSERT INTO user_signatures (
        id, user_id, file_name, mime_type, storage_path, render_image_path, sha256_hex,
        status, consent_confirmed, consent_timestamp, consent_statement, integrity_seal_hex,
        signature_digest_hex, uploaded_at, verified_at
      ) VALUES (?, ?, 'priya_signature.png', 'image/png', ?, ?, ?, 'Verified', 1, ?, ?, ?, ?, ?, ?)`
    ).run(sigId, priyaRow.id, rawPath, renderPath, sha256Hex, now, statement, sealHex, sealHex, now, now);
    db.prepare(`UPDATE users SET signature_status = 'Verified', updated_at = ? WHERE id = ?`).run(now, priyaRow.id);
  }

  const specs = getRequiredDocumentsForBorrower('Salaried', 'Home Renovation');
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const existingDoc = db
      .prepare(`SELECT id FROM loan_documents WHERE user_id = ? AND category = 'loan' AND doc_key = ?`)
      .get(priyaRow.id, spec.docKey);
    if (!existingDoc) {
      const docId = `DOC-PRIYA0${i + 1}`;
      const pdfBuf = await generateSyntheticDocPdfBuffer(spec.docKey, 'Priya Sharma', priyaRow.did);
      const storagePath = path.resolve(USER_DOCS_DIR, `${docId}.bin`);
      fs.writeFileSync(storagePath, pdfBuf);
      const sha256Hex = crypto.createHash('sha256').update(pdfBuf).digest('hex');
      const fileName = `priya_${spec.docKey}.pdf`;
      const ipfsRes = await storeToIpfs(pdfBuf, fileName, 'application/pdf');

      db.prepare(
        `INSERT INTO loan_documents (
          id, user_id, loan_id, category, doc_key, doc_type, file_name, mime_type, size_bytes,
          status, review_status, required_category, detected_category, ocr_status, ocr_text_preview,
          ai_confidence, classification_result, rejection_reason, sha256_hex, ipfs_cid, storage_path,
          uploaded_at, verified_at, reupload_count
        ) VALUES (?, ?, NULL, 'loan', ?, ?, ?, 'application/pdf', ?, 'Verified', 'Verified', ?, ?, 'PDF Text + Vision OCR', ?, 0.98, 'VERIFIED', '', ?, ?, ?, ?, ?, 0)`
      ).run(
        docId,
        priyaRow.id,
        spec.docKey,
        spec.docType,
        fileName,
        pdfBuf.length,
        spec.classifierCategory,
        spec.classifierCategory,
        `Verified synthetic ${spec.docType} for Priya Sharma`,
        sha256Hex,
        ipfsRes.cid,
        storagePath,
        now,
        now
      );
    }
  }
}

export function ensureSeededVerificationsAndPreferences() {
  const now = new Date().toISOString();
  const seededPhones: Record<string, string> = {
    'USR-BORROWER-01': '+91 9800001001',
    'USR-BORROWER-02': '+91 9820011223',
    'USR-LENDER-01': '+91 9820099001',
    'USR-LENDER-02': '+91 9820099002',
    'USR-AUDITOR-01': '+91 9820099003',
  };
  const seededUsers = db.prepare('SELECT id, email FROM users').all() as Array<{ id: string; email: string }>;
  for (const u of seededUsers) {
    const existingVerif = db.prepare('SELECT user_id FROM user_verifications WHERE user_id = ?').get(u.id);
    if (!existingVerif) {
      const profile = db.prepare('SELECT mobile_number FROM user_profiles WHERE user_id = ?').get(u.id) as
        | { mobile_number?: string }
        | undefined;
      const isSeededDemo = u.id.startsWith('USR-') && u.email.endsWith('.demo');
      const phone = (profile?.mobile_number || seededPhones[u.id] || '').trim();
      db.prepare(
        `INSERT INTO user_verifications (
          user_id, email, phone_number, email_verified, email_verified_at,
          phone_verified, phone_verified_at, bank_ownership_status, upi_id_masked, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)`
      ).run(
        u.id,
        u.email,
        phone,
        isSeededDemo ? 1 : 0,
        isSeededDemo ? now : '',
        isSeededDemo && phone ? 1 : 0,
        isSeededDemo && phone ? now : '',
        isSeededDemo ? 'Simulated' : 'Unverified',
        now
      );
    }
    const existingLang = db.prepare('SELECT user_id FROM user_language_preferences WHERE user_id = ?').get(u.id);
    if (!existingLang) {
      db.prepare(
        `INSERT INTO user_language_preferences (user_id, language_code, updated_at) VALUES (?, 'en', ?)`
      ).run(u.id, now);
    }
  }
}

