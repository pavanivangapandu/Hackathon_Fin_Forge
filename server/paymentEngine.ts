import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  appendLedgerBlock,
  db,
  PAYMENT_RECEIPTS_DIR,
  recordAuditLog,
  saveContractReceipt,
} from './db.ts';
import { recalculateCreditScore } from './creditScoreEngine.ts';
import { generatePaymentReceiptPdf, storeToIpfs } from './ipfsEngine.ts';
import { dispatchMultiChannelNotification } from './notificationService.ts';
import { smartContractEngine } from './smartContractEngine.ts';

function getWebhookSecret(): string {
  if (process.env.PAYMENT_WEBHOOK_SECRET && process.env.PAYMENT_WEBHOOK_SECRET.trim().length > 0) {
    return process.env.PAYMENT_WEBHOOK_SECRET.trim();
  }
  return crypto
    .createHash('sha256')
    .update(process.env.JWT_SECRET || 'fintrust-simulated-gateway-webhook-secret')
    .digest('hex');
}

export function isPaymentGatewayConfigured(): boolean {
  return Boolean(
    process.env.PAYMENT_GATEWAY_PROVIDER &&
      process.env.PAYMENT_GATEWAY_PROVIDER.trim().length > 0 &&
      process.env.PAYMENT_WEBHOOK_SECRET &&
      process.env.PAYMENT_WEBHOOK_SECRET.trim().length > 0
  );
}

export function getGatewayProviderLabel(): string {
  return isPaymentGatewayConfigured()
    ? process.env.PAYMENT_GATEWAY_PROVIDER!.trim()
    : 'FINCHAIN_SIMULATED_GATEWAY';
}

export function signWebhookPayload(payloadString: string): string {
  return crypto.createHmac('sha256', getWebhookSecret()).update(payloadString).digest('hex');
}

export function verifyWebhookSignature(payloadString: string, signatureHex: string): boolean {
  if (!signatureHex) return false;
  const expected = signWebhookPayload(payloadString);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHex.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function formatPaymentTransactionRow(row: any) {
  if (!row) return null;
  return {
    id: row.id,
    transactionRef: row.transaction_ref,
    idempotencyKey: row.idempotency_key,
    loanId: row.loan_id,
    scheduleId: row.schedule_id,
    borrowerId: row.borrower_id,
    borrowerName: row.borrower_name || undefined,
    mandateId: row.mandate_id,
    amount: Number(row.amount),
    currency: row.currency,
    paymentMethod: row.payment_method,
    gatewayProvider: row.gateway_provider,
    gatewayMode: row.gateway_mode,
    status: row.status,
    webhookVerified: Boolean(row.webhook_verified),
    webhookSignature: row.webhook_signature,
    failureReason: row.failure_reason || '',
    refundReason: row.refund_reason || '',
    repaymentId: row.repayment_id || null,
    initiatedAt: row.initiated_at,
    verifiedAt: row.verified_at || null,
    updatedAt: row.updated_at,
  };
}

export function initiatePaymentTransaction(params: {
  loanId: string;
  borrowerId: string;
  amount: number;
  scheduleId?: string | null;
  mandateId?: string | null;
  paymentMethod?: string;
  idempotencyKey?: string;
}) {
  const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(params.loanId) as any;
  if (!loan) throw new Error('Loan not found.');
  if (loan.borrower_id !== params.borrowerId) throw new Error('Forbidden: borrower does not own this loan.');
  if (loan.status !== 'Disbursed') {
    throw new Error(`Repayments are only allowed on Disbursed loans (current status: ${loan.status}).`);
  }
  if (Number(loan.outstanding_balance) <= 0) {
    throw new Error('This loan is already fully repaid.');
  }

  const idemKey =
    (params.idempotencyKey || '').trim() ||
    `IDEM-${params.loanId}-${params.scheduleId || 'ADHOC'}-${crypto.randomUUID().slice(0, 10).toUpperCase()}`;

  const existingByIdem = db
    .prepare('SELECT * FROM payment_transactions WHERE idempotency_key = ?')
    .get(idemKey) as any;
  if (existingByIdem) {
    return {
      duplicate: true,
      transaction: formatPaymentTransactionRow(existingByIdem),
    };
  }

  let effectiveAmount = Number(params.amount);
  let targetSchedule: any = null;
  if (params.scheduleId) {
    targetSchedule = db
      .prepare('SELECT * FROM repayment_schedules WHERE id = ? AND loan_id = ?')
      .get(params.scheduleId, params.loanId) as any;
    if (!targetSchedule) throw new Error('Selected repayment schedule installment not found.');
    if (targetSchedule.status === 'Paid') {
      throw new Error('Selected installment has already been settled.');
    }
    if (!Number.isFinite(effectiveAmount) || effectiveAmount <= 0) {
      effectiveAmount = Math.max(1, Number(targetSchedule.amount) - Number(targetSchedule.paid_amount || 0));
    }
  }

  if (!Number.isFinite(effectiveAmount) || effectiveAmount <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }

  // Cap principal/balance payoff cleanly while allowing EMI interest component on scheduled installments
  const maxAllowed = targetSchedule
    ? Math.max(Number(loan.outstanding_balance), Number(targetSchedule.amount))
    : Number(loan.outstanding_balance);
  if (effectiveAmount > maxAllowed + 1) {
    throw new Error(`Payment amount exceeds maximum payable balance (₹${Math.round(maxAllowed)}).`);
  }

  const now = new Date().toISOString();
  const txId = `PTX-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const txRef = `FPG-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const gatewayMode = isPaymentGatewayConfigured() ? 'GATEWAY_LIVE' : 'SIMULATED';
  const gatewayProvider = getGatewayProviderLabel();
  const methodLabel =
    (params.paymentMethod || '').trim() ||
    (gatewayMode === 'SIMULATED' ? 'Simulated UPI / NetBanking Gateway' : 'Authorized Bank Gateway');

  db.prepare(
    `INSERT INTO payment_transactions (
      id, transaction_ref, idempotency_key, loan_id, schedule_id, borrower_id, mandate_id,
      amount, currency, payment_method, gateway_provider, gateway_mode, status,
      webhook_verified, webhook_signature, webhook_payload_json, failure_reason, refund_reason,
      repayment_id, initiated_at, verified_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, 'INITIATED', 0, '', '{}', '', '', NULL, ?, NULL, ?)`
  ).run(
    txId,
    txRef,
    idemKey,
    params.loanId,
    params.scheduleId ?? null,
    params.borrowerId,
    params.mandateId ?? null,
    Math.round(effectiveAmount),
    methodLabel,
    gatewayProvider,
    gatewayMode,
    now,
    now
  );

  recordAuditLog({
    actorId: params.borrowerId,
    actorRole: 'borrower',
    action: 'PAYMENT_INITIATED',
    entityType: 'payment_transaction',
    entityId: txId,
    details: {
      transactionRef: txRef,
      idempotencyKey: idemKey,
      loanId: params.loanId,
      scheduleId: params.scheduleId ?? null,
      amount: Math.round(effectiveAmount),
      gatewayMode,
    },
  });

  const row = db.prepare('SELECT * FROM payment_transactions WHERE id = ?').get(txId);
  return {
    duplicate: false,
    transaction: formatPaymentTransactionRow(row),
  };
}

export async function processVerifiedPaymentWebhook(params: {
  transactionRef: string;
  idempotencyKey?: string;
  outcome: 'SUCCEEDED' | 'FAILED';
  failureReason?: string;
  rawPayloadString: string;
  signature: string;
  actorId?: string;
}) {
  if (!verifyWebhookSignature(params.rawPayloadString, params.signature)) {
    throw new Error('Invalid payment webhook signature. Verification failed.');
  }

  const tx = db
    .prepare('SELECT * FROM payment_transactions WHERE transaction_ref = ?')
    .get(params.transactionRef) as any;
  if (!tx) {
    throw new Error('Payment transaction reference not found.');
  }

  // Idempotency guard: never double-process a verified payment
  if (tx.status === 'VERIFIED_PAID') {
    const existingRepayment = tx.repayment_id
      ? db.prepare('SELECT * FROM repayments WHERE id = ?').get(tx.repayment_id)
      : null;
    const existingReceipt = tx.repayment_id
      ? db.prepare('SELECT * FROM payment_receipts WHERE repayment_id = ?').get(tx.repayment_id)
      : null;
    return {
      idempotentReplay: true,
      transaction: formatPaymentTransactionRow(tx),
      repayment: existingRepayment,
      receipt: existingReceipt,
      creditScore: null,
    };
  }

  const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(tx.loan_id) as any;
  if (!loan) throw new Error('Associated loan not found.');

  const now = new Date().toISOString();

  if (params.outcome === 'FAILED') {
    const failReason = (params.failureReason || '').trim() || 'Bank debit authorization declined by issuer.';
    db.prepare(
      `UPDATE payment_transactions
       SET status = 'FAILED', webhook_verified = 1, webhook_signature = ?, webhook_payload_json = ?,
           failure_reason = ?, verified_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(params.signature, params.rawPayloadString, failReason, now, now, tx.id);

    if (tx.schedule_id) {
      db.prepare(
        `UPDATE repayment_schedules
         SET status = 'Failed', failure_reason = ?, updated_at = ?
         WHERE id = ? AND status != 'Paid'`
      ).run(failReason, now, tx.schedule_id);
    }

    await appendLedgerBlock({
      loanId: loan.id,
      eventType: 'REPAYMENT_FAILED',
      actorDid: loan.borrower_did,
      payload: {
        transactionRef: tx.transaction_ref,
        amount: tx.amount,
        scheduleId: tx.schedule_id,
        reason: failReason,
        gatewayMode: tx.gateway_mode,
      },
    });

    recordAuditLog({
      actorId: params.actorId || 'PAYMENT_WEBHOOK_VERIFIER',
      actorRole: 'system',
      action: 'PAYMENT_WEBHOOK_FAILED',
      entityType: 'payment_transaction',
      entityId: tx.id,
      details: { loanId: loan.id, transactionRef: tx.transaction_ref, reason: failReason },
    });

    await dispatchMultiChannelNotification({
      userId: loan.borrower_id,
      loanId: loan.id,
      scheduleId: tx.schedule_id,
      repaymentAmount: Number(tx.amount),
      triggerType: 'REPAYMENT_FAILED',
      title: `Payment Failed for ${loan.id}`,
      message: `Your payment of ₹${Math.round(tx.amount).toLocaleString('en-IN')} (${tx.transaction_ref}) failed: ${failReason}. Please retry via an authorized payment method.`,
      emailSubject: `FinTrust Payment Failed – ${loan.id}`,
      type: 'error',
    });

    const updatedScore = await recalculateCreditScore({
      userId: loan.borrower_id,
      triggerEvent: 'PAYMENT_FAILED',
      reason: `Payment ${tx.transaction_ref} for loan ${loan.id} failed (${failReason}).`,
      loanId: loan.id,
      paymentId: tx.id,
      actorId: 'PAYMENT_WEBHOOK_VERIFIER',
      actorRole: 'system',
    });

    const updatedTx = db.prepare('SELECT * FROM payment_transactions WHERE id = ?').get(tx.id);
    return {
      idempotentReplay: false,
      transaction: formatPaymentTransactionRow(updatedTx),
      repayment: null,
      receipt: null,
      creditScore: updatedScore,
    };
  }

  // Verified payment succeeded!
  const previousBalance = Number(loan.outstanding_balance);
  let targetSchedule: any = null;
  if (tx.schedule_id) {
    targetSchedule = db
      .prepare('SELECT * FROM repayment_schedules WHERE id = ? AND loan_id = ?')
      .get(tx.schedule_id, loan.id) as any;
  } else {
    targetSchedule = db
      .prepare(
        `SELECT * FROM repayment_schedules
         WHERE loan_id = ? AND status IN ('Overdue', 'Due', 'Failed', 'Upcoming', 'Pending')
         ORDER BY installment_number ASC LIMIT 1`
      )
      .get(loan.id) as any;
  }

  // Compute principal paydown safely (if EMI includes interest component, reduce outstanding principal cleanly)
  let principalReduction = Number(tx.amount);
  if (targetSchedule && Number(targetSchedule.principal_component) > 0 && Number(tx.amount) >= Number(targetSchedule.amount)) {
    principalReduction = Math.min(previousBalance, Number(targetSchedule.principal_component));
  } else {
    principalReduction = Math.min(previousBalance, Number(tx.amount));
  }
  if (principalReduction <= 0 && previousBalance > 0) {
    principalReduction = Math.min(previousBalance, Number(tx.amount));
  }

  const contractReceipt = smartContractEngine.executeRecordRepayment({
    loanId: loan.id,
    borrowerAddress: loan.borrower_wallet,
    amount: Math.max(1, Math.round(principalReduction)),
    state: {
      loanId: loan.id,
      borrowerAddress: loan.borrower_wallet,
      principalAmount: Math.round(loan.requested_amount),
      outstandingBalance: Math.round(loan.outstanding_balance),
      status: loan.status,
      decisionReason: loan.decision_reason || '',
      ipfsCid: loan.ipfs_cid || '',
      approvedAt: loan.updated_at,
      disbursedAt: loan.updated_at,
    },
  });
  saveContractReceipt(contractReceipt);

  if (contractReceipt.status === 'REVERTED') {
    throw new Error(contractReceipt.revertReason || 'Smart contract rejected repayment state transition.');
  }

  const nextBalance = Math.max(0, Math.round(previousBalance - principalReduction));
  const nextTotalRepaid = Math.round(Number(loan.total_repaid || 0) + Number(tx.amount));
  const nextLoanStatus = nextBalance <= 0 ? 'Repaid' : 'Disbursed';

  const repaymentId = `REP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const ledgerRes = await appendLedgerBlock({
    loanId: loan.id,
    eventType: 'REPAYMENT_COMPLETED',
    actorDid: loan.borrower_did,
    payload: {
      repaymentId,
      transactionRef: tx.transaction_ref,
      amountPaid: Number(tx.amount),
      principalReduction,
      previousBalance,
      remainingBalance: nextBalance,
      paymentMethod: tx.payment_method,
      gatewayMode: tx.gateway_mode,
      contractTxHash: contractReceipt.txHash,
      scheduleId: targetSchedule?.id ?? null,
    },
  });

  if (nextLoanStatus === 'Repaid') {
    await appendLedgerBlock({
      loanId: loan.id,
      eventType: 'LOAN_COMPLETED',
      actorDid: loan.borrower_did,
      payload: {
        loanId: loan.id,
        totalRepaid: nextTotalRepaid,
        completedAt: now,
      },
    });
    db.prepare(`UPDATE payment_mandates SET status = 'COMPLETED', updated_at = ? WHERE loan_id = ? AND status = 'ACTIVE'`).run(
      now,
      loan.id
    );
  }

  db.prepare(
    `UPDATE loans
     SET outstanding_balance = ?, total_repaid = ?, status = ?, updated_at = ?
     WHERE id = ?`
  ).run(nextBalance, nextTotalRepaid, nextLoanStatus, now, loan.id);

  const receiptId = `RCP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const receiptNumber = `FTR-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto
    .randomBytes(2)
    .toString('hex')
    .toUpperCase()}`;

  db.prepare(
    `INSERT INTO repayments (
      id, loan_id, borrower_id, schedule_id, transaction_id, amount, previous_balance, remaining_balance,
      payment_method, status, receipt_id, receipt_number, idempotency_key,
      verified_by, verified_at, contract_tx_hash, ledger_tx_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUCCESS', ?, ?, ?, 'PAYMENT_WEBHOOK_VERIFIER', ?, ?, ?, ?)`
  ).run(
    repaymentId,
    loan.id,
    loan.borrower_id,
    targetSchedule?.id ?? null,
    tx.id,
    Number(tx.amount),
    previousBalance,
    nextBalance,
    tx.payment_method,
    receiptId,
    receiptNumber,
    tx.idempotency_key,
    now,
    contractReceipt.txHash,
    ledgerRes.txId,
    now
  );

  if (targetSchedule) {
    db.prepare(
      `UPDATE repayment_schedules
       SET status = 'Paid', paid_amount = ?, paid_at = ?, failure_reason = '', repayment_id = ?, updated_at = ?
       WHERE id = ?`
    ).run(Number(tx.amount), now, repaymentId, now, targetSchedule.id);
  }

  if (nextLoanStatus === 'Repaid') {
    db.prepare(
      `UPDATE repayment_schedules
       SET status = 'Paid', paid_at = COALESCE(NULLIF(paid_at, ''), ?), updated_at = ?
       WHERE loan_id = ? AND status IN ('Upcoming', 'Due', 'Pending')`
    ).run(now, now, loan.id);
  }

  const contractArtifact = smartContractEngine.getArtifact();
  const pdfBuffer = await generatePaymentReceiptPdf({
    receiptNumber,
    repaymentId,
    loanId: loan.id,
    borrowerId: loan.borrower_id,
    borrowerName: loan.borrower_name,
    borrowerDid: loan.borrower_did,
    amountPaid: Number(tx.amount),
    previousBalance,
    remainingBalance: nextBalance,
    paymentMethod: `${tx.payment_method} (${tx.gateway_mode})`,
    paymentStatus: 'VERIFIED_PAID',
    contractTxHash: contractReceipt.txHash,
    ledgerTxId: ledgerRes.txId,
    contractAddress: loan.contract_address || contractArtifact.contractAddress,
    paidAt: now,
  });

  const pdfPath = path.resolve(PAYMENT_RECEIPTS_DIR, `${receiptId}.pdf`);
  fs.writeFileSync(pdfPath, pdfBuffer);
  const sha256Hex = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
  const ipfsRes = await storeToIpfs(pdfBuffer, `${receiptNumber}.pdf`, 'application/pdf');

  db.prepare(
    `INSERT INTO ipfs_documents (
      id, cid, loan_id, file_name, doc_type, mime_type, size_bytes, sha256_hex,
      storage_mode, external_verified, pinata_error, gateway_url, uploaded_by_did, created_at
    ) VALUES (?, ?, ?, ?, 'Payment Receipt PDF', 'application/pdf', ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `IPFS-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    ipfsRes.cid,
    loan.id,
    `${receiptNumber}.pdf`,
    ipfsRes.sizeBytes,
    ipfsRes.sha256Hex,
    ipfsRes.storageMode,
    ipfsRes.externalVerified ? 1 : 0,
    ipfsRes.pinataError || '',
    ipfsRes.gatewayUrl,
    loan.borrower_did,
    now
  );

  db.prepare(
    `INSERT INTO payment_receipts (
      id, receipt_number, repayment_id, loan_id, borrower_id, borrower_name,
      amount_paid, previous_balance, remaining_balance, payment_status, payment_method,
      contract_tx_hash, ledger_tx_id, sha256_hex, ipfs_cid, pdf_path, generated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUCCESS', ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    receiptId,
    receiptNumber,
    repaymentId,
    loan.id,
    loan.borrower_id,
    loan.borrower_name,
    Number(tx.amount),
    previousBalance,
    nextBalance,
    tx.payment_method,
    contractReceipt.txHash,
    ledgerRes.txId,
    sha256Hex,
    ipfsRes.cid,
    pdfPath,
    now
  );

  db.prepare(
    `UPDATE payment_transactions
     SET status = 'VERIFIED_PAID', webhook_verified = 1, webhook_signature = ?, webhook_payload_json = ?,
         repayment_id = ?, verified_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(params.signature, params.rawPayloadString, repaymentId, now, now, tx.id);

  recordAuditLog({
    actorId: params.actorId || 'PAYMENT_WEBHOOK_VERIFIER',
    actorRole: 'system',
    action: 'PAYMENT_WEBHOOK_VERIFIED',
    entityType: 'payment_transaction',
    entityId: tx.id,
    details: {
      transactionRef: tx.transaction_ref,
      repaymentId,
      receiptNumber,
      amount: Number(tx.amount),
      remainingBalance: nextBalance,
      loanStatus: nextLoanStatus,
    },
  });

  const dispatch = await dispatchMultiChannelNotification({
    userId: loan.borrower_id,
    loanId: loan.id,
    scheduleId: targetSchedule?.id ?? null,
    receiptId,
    repaymentAmount: Number(tx.amount),
    triggerType: 'PAYMENT_CONFIRMATION',
    title: `Repayment Confirmed (${receiptNumber})`,
    message: `Verified payment of ₹${Math.round(tx.amount).toLocaleString('en-IN')} received for ${loan.id}. Remaining balance: ₹${nextBalance.toLocaleString('en-IN')}.`,
    emailSubject: `FinTrust Payment Receipt ${receiptNumber} (${loan.id})`,
    type: 'success',
    notificationDate: now.slice(0, 10),
    attachment: {
      filename: `${receiptNumber}.pdf`,
      content: pdfBuffer,
      contentType: 'application/pdf',
    },
  });

  const isLate = Boolean(targetSchedule?.due_date && now.slice(0, 10) > targetSchedule.due_date);
  const triggerEvent = nextLoanStatus === 'Repaid' ? 'LOAN_COMPLETED' : isLate ? 'LATE_REPAYMENT_CONFIRMED' : 'ON_TIME_REPAYMENT_CONFIRMED';
  const reason =
    nextLoanStatus === 'Repaid'
      ? `Loan ${loan.id} fully repaid via verified transaction ${tx.transaction_ref}.`
      : isLate
        ? `Late installment settled (${tx.transaction_ref}) for loan ${loan.id}.`
        : `On-time verified repayment (${tx.transaction_ref}) for loan ${loan.id}.`;

  const updatedScore = await recalculateCreditScore({
    userId: loan.borrower_id,
    triggerEvent,
    reason,
    loanId: loan.id,
    paymentId: repaymentId,
    actorId: 'PAYMENT_WEBHOOK_VERIFIER',
    actorRole: 'system',
  });

  const updatedTx = db.prepare('SELECT * FROM payment_transactions WHERE id = ?').get(tx.id);
  const repaymentRow = db.prepare('SELECT * FROM repayments WHERE id = ?').get(repaymentId);
  const receiptRow = db.prepare('SELECT * FROM payment_receipts WHERE id = ?').get(receiptId);

  return {
    idempotentReplay: false,
    transaction: formatPaymentTransactionRow(updatedTx),
    repayment: repaymentRow,
    receipt: receiptRow,
    creditScore: updatedScore,
    deliveries: dispatch.deliveries,
  };
}

export async function refundOrReverseTransaction(params: {
  transactionId: string;
  mode: 'REFUNDED' | 'REVERSED';
  reason: string;
  actorId: string;
  actorRole: string;
  actorDid: string;
}) {
  const tx = db.prepare('SELECT * FROM payment_transactions WHERE id = ?').get(params.transactionId) as any;
  if (!tx) throw new Error('Payment transaction not found.');
  if (tx.status !== 'VERIFIED_PAID') {
    throw new Error(`Only verified paid transactions can be ${params.mode.toLowerCase()} (current: ${tx.status}).`);
  }

  const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(tx.loan_id) as any;
  if (!loan) throw new Error('Loan record not found.');
  const repayment = tx.repayment_id
    ? (db.prepare('SELECT * FROM repayments WHERE id = ?').get(tx.repayment_id) as any)
    : null;

  const now = new Date().toISOString();
  const today = now.slice(0, 10);

  // Restore loan outstanding balance safely using repayment previous/remaining delta
  const balanceDelta = repayment
    ? Math.max(0, Number(repayment.previous_balance) - Number(repayment.remaining_balance))
    : Number(tx.amount);
  const restoredOutstanding = Math.min(
    Number(loan.requested_amount),
    Math.round(Number(loan.outstanding_balance) + balanceDelta)
  );
  const adjustedTotalRepaid = Math.max(0, Math.round(Number(loan.total_repaid) - Number(tx.amount)));
  const restoredStatus = restoredOutstanding > 0 ? 'Disbursed' : loan.status;

  db.prepare(
    `UPDATE loans SET outstanding_balance = ?, total_repaid = ?, status = ?, updated_at = ? WHERE id = ?`
  ).run(restoredOutstanding, adjustedTotalRepaid, restoredStatus, now, loan.id);

  db.prepare(
    `UPDATE payment_transactions SET status = ?, refund_reason = ?, updated_at = ? WHERE id = ?`
  ).run(params.mode, params.reason, now, tx.id);

  if (repayment) {
    db.prepare(
      `UPDATE repayments SET status = ?, refunded_at = ?, refund_reason = ? WHERE id = ?`
    ).run(params.mode, now, params.reason, repayment.id);
  }

  if (tx.schedule_id) {
    const sch = db.prepare('SELECT * FROM repayment_schedules WHERE id = ?').get(tx.schedule_id) as any;
    if (sch) {
      const revertedStatus = sch.due_date < today ? 'Overdue' : 'Due';
      db.prepare(
        `UPDATE repayment_schedules
         SET status = ?, paid_amount = 0, paid_at = '', failure_reason = ?, repayment_id = NULL, updated_at = ?
         WHERE id = ?`
      ).run(revertedStatus, `${params.mode}: ${params.reason}`, now, sch.id);
    }
  }

  await appendLedgerBlock({
    loanId: loan.id,
    eventType: params.mode === 'REFUNDED' ? 'PAYMENT_REFUNDED' : 'PAYMENT_REVERSED',
    actorDid: params.actorDid,
    payload: {
      transactionId: tx.id,
      transactionRef: tx.transaction_ref,
      repaymentId: tx.repayment_id,
      amount: Number(tx.amount),
      restoredOutstanding,
      reason: params.reason,
    },
  });

  recordAuditLog({
    actorId: params.actorId,
    actorRole: params.actorRole,
    action: `PAYMENT_${params.mode}`,
    entityType: 'payment_transaction',
    entityId: tx.id,
    details: {
      transactionRef: tx.transaction_ref,
      loanId: loan.id,
      amount: Number(tx.amount),
      restoredOutstanding,
      reason: params.reason,
    },
  });

  await dispatchMultiChannelNotification({
    userId: loan.borrower_id,
    loanId: loan.id,
    scheduleId: tx.schedule_id,
    repaymentAmount: Number(tx.amount),
    triggerType: params.mode === 'REFUNDED' ? 'PAYMENT_REFUNDED' : 'PAYMENT_REVERSED',
    title: `Payment ${params.mode === 'REFUNDED' ? 'Refunded' : 'Reversed'} (${tx.transaction_ref})`,
    message: `Transaction ${tx.transaction_ref} (₹${Math.round(tx.amount).toLocaleString('en-IN')}) was ${params.mode.toLowerCase()}: ${params.reason}. Updated balance: ₹${restoredOutstanding.toLocaleString('en-IN')}.`,
    emailSubject: `FinTrust Payment ${params.mode === 'REFUNDED' ? 'Refunded' : 'Reversed'} – ${loan.id}`,
    type: 'warning',
  });

  const updatedScore = await recalculateCreditScore({
    userId: loan.borrower_id,
    triggerEvent: `PAYMENT_${params.mode}`,
    reason: `Transaction ${tx.transaction_ref} ${params.mode.toLowerCase()} (${params.reason}).`,
    loanId: loan.id,
    paymentId: tx.repayment_id,
    actorId: params.actorId,
    actorRole: params.actorRole,
  });

  const updatedTx = db.prepare('SELECT * FROM payment_transactions WHERE id = ?').get(tx.id);
  return {
    transaction: formatPaymentTransactionRow(updatedTx),
    creditScore: updatedScore,
  };
}
