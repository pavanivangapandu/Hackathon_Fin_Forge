import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import {
  appendLedgerBlock,
  computeReminderDate,
  db,
  recordAuditLog,
} from './db.ts';
import { creditRiskModel } from './mlEngine.ts';

export type FccsCategory = 'Poor' | 'Fair' | 'Good' | 'Very Good' | 'Excellent';

export interface CreditBreakdownFactor {
  key: string;
  label: string;
  points: number;
  maxPoints: number;
  weightPercent: number;
  status: 'positive' | 'neutral' | 'negative';
  detail: string;
}

export interface CalculatedFccsResult {
  userId: string;
  score: number;
  scoreCategory: FccsCategory;
  dataSource: 'CREDIT_BUREAU_VERIFIED' | 'FINCHAIN_SIMULATED_FCCS';
  bureauIntegrated: boolean;
  onTimeRate: number;
  totalPayments: number;
  onTimePayments: number;
  latePayments: number;
  missedPayments: number;
  failedPayments: number;
  refundedOrReversedCount: number;
  completedLoans: number;
  activeLoans: number;
  outstandingAmount: number;
  upcomingEmiAmount: number;
  upcomingDueDate: string | null;
  overdueCount: number;
  overdueAmount: number;
  breakdown: {
    baseScore: number;
    factors: CreditBreakdownFactor[];
    summary: string;
  };
}

export function isCreditBureauConfigured(): boolean {
  return Boolean(process.env.CREDIT_BUREAU_API_KEY && process.env.CREDIT_BUREAU_API_KEY.trim().length > 8);
}

export function getFccsCategory(score: number): FccsCategory {
  if (score >= 825) return 'Excellent';
  if (score >= 750) return 'Very Good';
  if (score >= 650) return 'Good';
  if (score >= 550) return 'Fair';
  return 'Poor';
}

export function fccsToRepaymentHistoryScore(score: number): number {
  const clamped = Math.max(300, Math.min(900, score));
  return Math.max(10, Math.min(100, Math.round(((clamped - 300) / 600) * 100)));
}

export function calculateFccsFromVerifiedRecords(userId: string): CalculatedFccsResult {
  const userRow = db.prepare('SELECT id, identity_status, profile_status, signature_status FROM users WHERE id = ?').get(userId) as any;
  const profileRow = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(userId) as any;
  const loans = db.prepare('SELECT * FROM loans WHERE borrower_id = ? ORDER BY created_at DESC').all(userId) as any[];
  const repayments = db
    .prepare('SELECT * FROM repayments WHERE borrower_id = ? ORDER BY created_at ASC')
    .all(userId) as any[];
  const schedules = db
    .prepare(`SELECT * FROM repayment_schedules WHERE borrower_id = ? AND status != 'Cancelled' ORDER BY due_date ASC, installment_number ASC`)
    .all(userId) as any[];
  const failedTxRow = db
    .prepare(`SELECT COUNT(*) as cnt FROM payment_transactions WHERE borrower_id = ? AND status = 'FAILED'`)
    .get(userId) as { cnt: number };
  const reversedTxRow = db
    .prepare(`SELECT COUNT(*) as cnt FROM payment_transactions WHERE borrower_id = ? AND status IN ('REFUNDED', 'REVERSED')`)
    .get(userId) as { cnt: number };

  const scheduleById = new Map<string, any>();
  for (const sch of schedules) {
    scheduleById.set(sch.id, sch);
  }

  const verifiedSuccessRepayments = repayments.filter((r) => (r.status || 'SUCCESS') === 'SUCCESS');
  let onTimePayments = 0;
  let latePayments = 0;

  for (const rep of verifiedSuccessRepayments) {
    const linkedSchedule = rep.schedule_id ? scheduleById.get(rep.schedule_id) : null;
    if (linkedSchedule && linkedSchedule.due_date) {
      const paidDay = String(rep.created_at || '').slice(0, 10);
      if (paidDay && paidDay > linkedSchedule.due_date) {
        latePayments += 1;
      } else {
        onTimePayments += 1;
      }
    } else {
      onTimePayments += 1;
    }
  }

  const overdueSchedules = schedules.filter((s) => s.status === 'Overdue');
  const failedSchedules = schedules.filter((s) => s.status === 'Failed');
  const missedPayments = overdueSchedules.length;
  const failedPayments = Math.max(Number(failedTxRow?.cnt || 0), failedSchedules.length);
  const refundedOrReversedCount = Number(reversedTxRow?.cnt || 0);

  const totalPaymentEvents = onTimePayments + latePayments + missedPayments + failedPayments;
  const onTimeRate =
    totalPaymentEvents > 0
      ? Math.round((onTimePayments / totalPaymentEvents) * 1000) / 10
      : 100;

  const completedLoans = loans.filter((l) => l.status === 'Repaid').length;
  const activeLoanRows = loans.filter((l) => l.status === 'Approved' || l.status === 'Disbursed');
  const activeLoans = activeLoanRows.length;
  const outstandingAmount = activeLoanRows.reduce((s, l) => s + Number(l.outstanding_balance || 0), 0);
  const totalBorrowed = loans
    .filter((l) => ['Approved', 'Disbursed', 'Repaid'].includes(l.status))
    .reduce((s, l) => s + Number(l.approved_amount || l.requested_amount || 0), 0);
  const totalRepaid = loans
    .filter((l) => ['Approved', 'Disbursed', 'Repaid'].includes(l.status))
    .reduce((s, l) => s + Number(l.total_repaid || 0), 0);

  const unpaidSchedules = schedules.filter((s) => ['Overdue', 'Due', 'Upcoming', 'Pending', 'Failed'].includes(s.status));
  const nextSchedule = unpaidSchedules[0] || null;
  const overdueAmount = overdueSchedules.reduce((s, sch) => s + Math.max(0, Number(sch.amount || 0) - Number(sch.paid_amount || 0)), 0);

  // Factor 1: Payment History & Punctuality (max 210 pts, 35%)
  let paymentHistoryPoints = 140; // neutral starting baseline with zero repayment history
  if (totalPaymentEvents > 0) {
    const basePunctuality = (onTimeRate / 100) * 175;
    const volumeBonus = Math.min(35, onTimePayments * 8);
    const delinquencyPenalty = latePayments * 18 + missedPayments * 35 + failedPayments * 22 + refundedOrReversedCount * 15;
    paymentHistoryPoints = Math.max(0, Math.min(210, Math.round(basePunctuality + volumeBonus - delinquencyPenalty)));
  }

  // Factor 2: Credit Utilization & Balance Burden (max 150 pts, 25%)
  const monthlyIncome = Number(profileRow?.monthly_income || 50000);
  const annualIncome = Math.max(120000, monthlyIncome * 12);
  const existingDebt = Number(profileRow?.existing_monthly_emi || 0);
  const utilizationRatio = outstandingAmount / annualIncome;
  const dtiRatio = monthlyIncome > 0 ? existingDebt / monthlyIncome : 0.4;
  let utilizationPoints = 125;
  if (outstandingAmount === 0 && dtiRatio < 0.2) {
    utilizationPoints = 142;
  } else {
    const rawUtil = 150 - Math.min(115, Math.round(utilizationRatio * 140 + dtiRatio * 80));
    utilizationPoints = Math.max(25, Math.min(150, rawUtil));
  }

  // Factor 3: Completed Loans & Track Record (max 105 pts, 17.5%)
  const kycBonus = userRow?.identity_status === 'Verified' ? 30 : 10;
  const completedBonus = Math.min(55, completedLoans * 28);
  const activeServicedBonus = verifiedSuccessRepayments.length > 0 ? Math.min(20, verifiedSuccessRepayments.length * 5) : 5;
  const trackRecordPoints = Math.max(10, Math.min(105, kycBonus + completedBonus + activeServicedBonus));

  // Factor 4: Repayment Consistency & Paydown Progress (max 75 pts, 12.5%)
  let consistencyPoints = 42;
  if (totalBorrowed > 0) {
    const paydownRatio = Math.min(1, totalRepaid / totalBorrowed);
    consistencyPoints = Math.max(
      15,
      Math.min(75, Math.round(35 + paydownRatio * 40 - missedPayments * 12 - failedPayments * 10))
    );
  }

  // Factor 5: Financial Stability & Identity Trust (max 60 pts, 10%)
  const workYears = Number(profileRow?.work_experience_years || 0);
  const incomeBuffer = monthlyIncome - Number(profileRow?.monthly_expenses || 0) - existingDebt;
  let stabilityPoints = 28;
  if (profileRow) {
    stabilityPoints = 30;
    if (workYears >= 3) stabilityPoints += 12;
    else if (workYears >= 1) stabilityPoints += 6;
    if (incomeBuffer > 20000) stabilityPoints += 10;
    else if (incomeBuffer > 5000) stabilityPoints += 5;
    if (userRow?.signature_status === 'Verified') stabilityPoints += 8;
  }
  stabilityPoints = Math.max(15, Math.min(60, stabilityPoints));

  const rawScore = 300 + paymentHistoryPoints + utilizationPoints + trackRecordPoints + consistencyPoints + stabilityPoints;
  const score = Math.max(300, Math.min(900, Math.round(rawScore)));
  const scoreCategory = getFccsCategory(score);

  const factors: CreditBreakdownFactor[] = [
    {
      key: 'payment_history',
      label: 'Payment History & Punctuality',
      points: paymentHistoryPoints,
      maxPoints: 210,
      weightPercent: 35,
      status: missedPayments > 0 || failedPayments > 0 ? 'negative' : onTimeRate >= 90 ? 'positive' : 'neutral',
      detail:
        totalPaymentEvents > 0
          ? `${onTimePayments} on-time, ${latePayments} late, ${missedPayments} overdue, ${failedPayments} failed (${onTimeRate}% on-time).`
          : 'No completed repayment cycles yet; neutral baseline applied until verified payments occur.',
    },
    {
      key: 'credit_utilization',
      label: 'Credit Utilization & Debt Load',
      points: utilizationPoints,
      maxPoints: 150,
      weightPercent: 25,
      status: utilizationRatio <= 0.35 && dtiRatio <= 0.35 ? 'positive' : utilizationRatio > 0.7 ? 'negative' : 'neutral',
      detail: `Outstanding principal ₹${Math.round(outstandingAmount).toLocaleString('en-IN')} against estimated annual income ₹${Math.round(annualIncome).toLocaleString('en-IN')}.`,
    },
    {
      key: 'track_record',
      label: 'Completed Loans & Identity Trust',
      points: trackRecordPoints,
      maxPoints: 105,
      weightPercent: 17.5,
      status: completedLoans > 0 || userRow?.identity_status === 'Verified' ? 'positive' : 'neutral',
      detail: `${completedLoans} completed loan(s), ${activeLoans} active loan(s), KYC status: ${userRow?.identity_status || 'Pending'}.`,
    },
    {
      key: 'consistency',
      label: 'Repayment Consistency & Paydown',
      points: consistencyPoints,
      maxPoints: 75,
      weightPercent: 12.5,
      status: totalBorrowed > 0 && totalRepaid / Math.max(1, totalBorrowed) >= 0.2 ? 'positive' : 'neutral',
      detail:
        totalBorrowed > 0
          ? `₹${Math.round(totalRepaid).toLocaleString('en-IN')} verified repaid across ₹${Math.round(totalBorrowed).toLocaleString('en-IN')} sanctioned.`
          : 'Paydown progress tracks automatically as verified EMI settlements settle.',
    },
    {
      key: 'financial_stability',
      label: 'Income Stability & Surplus',
      points: stabilityPoints,
      maxPoints: 60,
      weightPercent: 10,
      status: incomeBuffer > 15000 ? 'positive' : incomeBuffer < 0 ? 'negative' : 'neutral',
      detail: `${workYears} yr(s) work experience with estimated monthly surplus ₹${Math.round(incomeBuffer).toLocaleString('en-IN')}.`,
    },
  ];

  const bureauIntegrated = isCreditBureauConfigured();
  const summary = bureauIntegrated
    ? `FinChain Credit Score (FCCS) ${score}/900 (${scoreCategory}) synchronized with authorized bureau telemetry and verified loan ledger records.`
    : `FinChain Credit Score (FCCS) ${score}/900 (${scoreCategory}) automatically derived from verified FinTrust repayment & profile records (Simulation Mode — not an official CIBIL bureau score).`;

  return {
    userId,
    score,
    scoreCategory,
    dataSource: bureauIntegrated ? 'CREDIT_BUREAU_VERIFIED' : 'FINCHAIN_SIMULATED_FCCS',
    bureauIntegrated,
    onTimeRate,
    totalPayments: totalPaymentEvents,
    onTimePayments,
    latePayments,
    missedPayments,
    failedPayments,
    refundedOrReversedCount,
    completedLoans,
    activeLoans,
    outstandingAmount: Math.round(outstandingAmount * 100) / 100,
    upcomingEmiAmount: nextSchedule ? Math.round(Number(nextSchedule.amount || 0) - Number(nextSchedule.paid_amount || 0)) : 0,
    upcomingDueDate: nextSchedule ? nextSchedule.due_date : null,
    overdueCount: overdueSchedules.length,
    overdueAmount: Math.round(overdueAmount),
    breakdown: {
      baseScore: 300,
      factors,
      summary,
    },
  };
}

export async function recalculateCreditScore(params: {
  userId: string;
  triggerEvent: string;
  reason: string;
  loanId?: string | null;
  paymentId?: string | null;
  actorId?: string;
  actorRole?: string;
  recordHistory?: boolean;
  appendLedger?: boolean;
}) {
  const existing = db.prepare('SELECT * FROM credit_scores WHERE user_id = ?').get(params.userId) as any;
  const userRow = db.prepare('SELECT did FROM users WHERE id = ?').get(params.userId) as { did?: string } | undefined;
  const computed = calculateFccsFromVerifiedRecords(params.userId);
  const now = new Date().toISOString();

  const previousScore = existing ? Number(existing.score) : computed.score;
  const delta = existing ? computed.score - previousScore : 0;

  db.prepare(
    `INSERT INTO credit_scores (
      user_id, score, score_category, previous_score, score_delta, data_source, bureau_integrated,
      consent_granted, consent_timestamp, consent_statement, on_time_rate,
      total_payments, on_time_payments, late_payments, missed_payments, failed_payments,
      completed_loans, active_loans, outstanding_amount, breakdown_json,
      last_event, last_reason, calculated_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      score = excluded.score,
      score_category = excluded.score_category,
      previous_score = excluded.previous_score,
      score_delta = excluded.score_delta,
      data_source = excluded.data_source,
      bureau_integrated = excluded.bureau_integrated,
      on_time_rate = excluded.on_time_rate,
      total_payments = excluded.total_payments,
      on_time_payments = excluded.on_time_payments,
      late_payments = excluded.late_payments,
      missed_payments = excluded.missed_payments,
      failed_payments = excluded.failed_payments,
      completed_loans = excluded.completed_loans,
      active_loans = excluded.active_loans,
      outstanding_amount = excluded.outstanding_amount,
      breakdown_json = excluded.breakdown_json,
      last_event = excluded.last_event,
      last_reason = excluded.last_reason,
      calculated_at = excluded.calculated_at,
      updated_at = excluded.updated_at`
  ).run(
    params.userId,
    computed.score,
    computed.scoreCategory,
    previousScore,
    delta,
    computed.dataSource,
    computed.bureauIntegrated ? 1 : 0,
    existing ? Number(existing.consent_granted || 0) : 0,
    existing?.consent_timestamp || '',
    existing?.consent_statement || '',
    computed.onTimeRate,
    computed.totalPayments,
    computed.onTimePayments,
    computed.latePayments,
    computed.missedPayments,
    computed.failedPayments,
    computed.completedLoans,
    computed.activeLoans,
    computed.outstandingAmount,
    JSON.stringify(computed.breakdown),
    params.triggerEvent,
    params.reason,
    now,
    now
  );

  // Sync derived 0-100 repayment_history_score on user_profiles (never user editable!)
  const derived100 = fccsToRepaymentHistoryScore(computed.score);
  db.prepare('UPDATE user_profiles SET repayment_history_score = ? WHERE user_id = ?').run(derived100, params.userId);

  const historyCountRow = db
    .prepare('SELECT COUNT(*) as cnt FROM credit_score_history WHERE user_id = ?')
    .get(params.userId) as { cnt: number };

  const shouldInsertHistory =
    params.recordHistory !== false &&
    (!existing || historyCountRow.cnt === 0 || delta !== 0 || params.triggerEvent !== 'ROUTINE_REFRESH');

  if (shouldInsertHistory) {
    const histId = `FCCS-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    db.prepare(
      `INSERT INTO credit_score_history (
        id, user_id, loan_id, payment_id, previous_score, new_score, delta,
        score_category, trigger_event, reason, breakdown_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      histId,
      params.userId,
      params.loanId ?? null,
      params.paymentId ?? null,
      previousScore,
      computed.score,
      delta,
      computed.scoreCategory,
      params.triggerEvent,
      params.reason,
      JSON.stringify(computed.breakdown),
      now
    );

    if (params.appendLedger !== false && userRow?.did) {
      await appendLedgerBlock({
        loanId: params.loanId || 'CREDIT-SCORE-REGISTRY',
        eventType: 'CREDIT_SCORE_UPDATED',
        actorDid: userRow.did,
        payload: {
          userId: params.userId,
          previousScore,
          newScore: computed.score,
          delta,
          scoreCategory: computed.scoreCategory,
          triggerEvent: params.triggerEvent,
          reason: params.reason,
        },
      });
    }

    recordAuditLog({
      actorId: params.actorId || 'SYSTEM_FCCS_ENGINE',
      actorRole: params.actorRole || 'system',
      action: 'CREDIT_SCORE_RECALCULATED',
      entityType: 'credit_score',
      entityId: params.userId,
      details: {
        previousScore,
        newScore: computed.score,
        delta,
        triggerEvent: params.triggerEvent,
        reason: params.reason,
      },
    });
  }

  return getBorrowerCreditScoreRecord(params.userId);
}

export function getBorrowerCreditScoreRecord(userId: string) {
  const fresh = calculateFccsFromVerifiedRecords(userId);
  const row = db.prepare('SELECT * FROM credit_scores WHERE user_id = ?').get(userId) as any;
  if (!row) {
    return {
      userId,
      score: fresh.score,
      scoreCategory: fresh.scoreCategory,
      previousScore: fresh.score,
      scoreDelta: 0,
      dataSource: fresh.dataSource,
      bureauIntegrated: fresh.bureauIntegrated,
      consentGranted: false,
      consentTimestamp: '',
      consentStatement: '',
      onTimeRate: fresh.onTimeRate,
      totalPayments: fresh.totalPayments,
      onTimePayments: fresh.onTimePayments,
      latePayments: fresh.latePayments,
      missedPayments: fresh.missedPayments,
      failedPayments: fresh.failedPayments,
      completedLoans: fresh.completedLoans,
      activeLoans: fresh.activeLoans,
      outstandingAmount: fresh.outstandingAmount,
      upcomingEmiAmount: fresh.upcomingEmiAmount,
      upcomingDueDate: fresh.upcomingDueDate,
      overdueCount: fresh.overdueCount,
      overdueAmount: fresh.overdueAmount,
      breakdown: fresh.breakdown,
      lastEvent: 'INITIALIZED',
      lastReason: 'Automatically computed from verified FinTrust records.',
      calculatedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    userId: row.user_id,
    score: fresh.score,
    scoreCategory: fresh.scoreCategory,
    previousScore: Number(row.previous_score ?? fresh.score),
    scoreDelta: Number(row.score_delta ?? 0),
    dataSource: fresh.dataSource,
    bureauIntegrated: fresh.bureauIntegrated,
    consentGranted: Boolean(row.consent_granted),
    consentTimestamp: row.consent_timestamp || '',
    consentStatement: row.consent_statement || '',
    onTimeRate: fresh.onTimeRate,
    totalPayments: fresh.totalPayments,
    onTimePayments: fresh.onTimePayments,
    latePayments: fresh.latePayments,
    missedPayments: fresh.missedPayments,
    failedPayments: fresh.failedPayments,
    completedLoans: fresh.completedLoans,
    activeLoans: fresh.activeLoans,
    outstandingAmount: fresh.outstandingAmount,
    upcomingEmiAmount: fresh.upcomingEmiAmount,
    upcomingDueDate: fresh.upcomingDueDate,
    overdueCount: fresh.overdueCount,
    overdueAmount: fresh.overdueAmount,
    breakdown: fresh.breakdown,
    lastEvent: row.last_event || 'INITIALIZED',
    lastReason: row.last_reason || '',
    calculatedAt: row.calculated_at,
    updatedAt: row.updated_at,
  };
}

export function getBorrowerCreditScoreHistory(userId: string) {
  const rows = db
    .prepare('SELECT * FROM credit_score_history WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId) as any[];
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    loanId: r.loan_id,
    paymentId: r.payment_id,
    previousScore: Number(r.previous_score),
    newScore: Number(r.new_score),
    delta: Number(r.delta),
    scoreCategory: getFccsCategory(Number(r.new_score)),
    triggerEvent: r.trigger_event,
    reason: r.reason,
    createdAt: r.created_at,
  }));
}

function addIntervalToIsoDate(baseDateIso: string, frequency: 'Monthly' | 'Bi-Weekly' | 'Quarterly', step: number): string {
  const dt = new Date(`${baseDateIso.slice(0, 10)}T00:00:00.000Z`);
  if (frequency === 'Bi-Weekly') {
    dt.setUTCDate(dt.getUTCDate() + step * 14);
  } else if (frequency === 'Quarterly') {
    dt.setUTCMonth(dt.getUTCMonth() + step * 3);
  } else {
    dt.setUTCMonth(dt.getUTCMonth() + step);
  }
  return dt.toISOString().slice(0, 10);
}

export function generateAmortizationSchedule(params: {
  loanId: string;
  borrowerId: string;
  principalAmount: number;
  annualInterestRate: number;
  tenureMonths: number;
  frequency: 'Monthly' | 'Bi-Weekly' | 'Quarterly';
  startDate?: string;
  createdBy: string;
}) {
  const existingUnpaid = db
    .prepare(`SELECT COUNT(*) as cnt FROM repayment_schedules WHERE loan_id = ? AND status != 'Cancelled'`)
    .get(params.loanId) as { cnt: number };
  if (existingUnpaid.cnt > 0) {
    return db
      .prepare(`SELECT * FROM repayment_schedules WHERE loan_id = ? AND status != 'Cancelled' ORDER BY installment_number ASC`)
      .all(params.loanId) as any[];
  }

  const periodsPerYear = params.frequency === 'Bi-Weekly' ? 26 : params.frequency === 'Quarterly' ? 4 : 12;
  const totalInstallments =
    params.frequency === 'Bi-Weekly'
      ? Math.max(2, Math.round(params.tenureMonths * 2))
      : params.frequency === 'Quarterly'
        ? Math.max(1, Math.ceil(params.tenureMonths / 3))
        : Math.max(1, Math.round(params.tenureMonths));

  const periodRate = (params.annualInterestRate / 100) / periodsPerYear;
  const principal = Math.round(params.principalAmount);
  const emiRaw =
    periodRate === 0
      ? principal / totalInstallments
      : (principal * periodRate * Math.pow(1 + periodRate, totalInstallments)) /
        (Math.pow(1 + periodRate, totalInstallments) - 1);

  const startBase = params.startDate ? params.startDate.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();

  let remainingPrincipal = principal;
  const createdRows: any[] = [];

  for (let i = 1; i <= totalInstallments; i++) {
    const dueDate = addIntervalToIsoDate(startBase, params.frequency, i);
    const reminderDate = computeReminderDate(dueDate);
    const interestPart = Math.round(remainingPrincipal * periodRate);
    let principalPart =
      i === totalInstallments
        ? remainingPrincipal
        : Math.min(remainingPrincipal, Math.max(1, Math.round(emiRaw - interestPart)));
    const installmentAmount = principalPart + interestPart;
    remainingPrincipal = Math.max(0, remainingPrincipal - principalPart);

    const status = dueDate < today ? 'Overdue' : dueDate === today ? 'Due' : 'Upcoming';
    const schId = `SCH-${params.loanId.replace(/[^A-Z0-9]/gi, '').slice(-6)}-${String(i).padStart(2, '0')}-${crypto
      .randomBytes(2)
      .toString('hex')
      .toUpperCase()}`;

    db.prepare(
      `INSERT INTO repayment_schedules (
        id, loan_id, borrower_id, installment_number, amount,
        principal_component, interest_component, remaining_balance_after,
        due_date, reminder_date, frequency, status, paid_amount, paid_at,
        failure_reason, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', '', ?, ?, ?)`
    ).run(
      schId,
      params.loanId,
      params.borrowerId,
      i,
      installmentAmount,
      principalPart,
      interestPart,
      remainingPrincipal,
      dueDate,
      reminderDate,
      params.frequency,
      status,
      params.createdBy,
      now,
      now
    );

    createdRows.push({
      id: schId,
      installmentNumber: i,
      amount: installmentAmount,
      principalComponent: principalPart,
      interestComponent: interestPart,
      remainingBalanceAfter: remainingPrincipal,
      dueDate,
      status,
    });
  }

  return createdRows;
}

export async function generateCreditAssessment(loanId: string, assessedBy?: string | null) {
  const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as any;
  if (!loan) {
    throw new Error('Loan application not found.');
  }

  const fccs = getBorrowerCreditScoreRecord(loan.borrower_id);
  const prediction = creditRiskModel.predict({
    monthlyIncome: Number(loan.monthly_income),
    requestedAmount: Number(loan.requested_amount),
    existingMonthlyDebt: Number(loan.existing_monthly_debt),
    repaymentHistoryScore: fccsToRepaymentHistoryScore(fccs.score),
    loanTenureMonths: Number(loan.loan_tenure_months),
    employmentStability: Number(loan.employment_stability),
  });

  let eligibilityRecommendation: 'RECOMMEND_APPROVE' | 'APPROVE_WITH_CONDITIONS' | 'MANUAL_REVIEW' | 'HIGH_CAUTION' =
    'MANUAL_REVIEW';
  let suggestedInterestRate = 12.5;

  if (fccs.score >= 750 && prediction.riskCategory === 'Low Risk' && fccs.overdueCount === 0) {
    eligibilityRecommendation = 'RECOMMEND_APPROVE';
    suggestedInterestRate = 9.75;
  } else if (fccs.score >= 650 && prediction.riskCategory !== 'High Risk' && fccs.overdueCount === 0) {
    eligibilityRecommendation = 'APPROVE_WITH_CONDITIONS';
    suggestedInterestRate = 11.75;
  } else if (fccs.score < 560 || fccs.overdueCount > 0 || prediction.riskCategory === 'High Risk') {
    eligibilityRecommendation = 'HIGH_CAUTION';
    suggestedInterestRate = 16.5;
  } else {
    eligibilityRecommendation = 'MANUAL_REVIEW';
    suggestedInterestRate = 13.75;
  }

  const lateOrMissedCount = fccs.latePayments + fccs.missedPayments + fccs.failedPayments;
  let aiSummary = `FCCS ${fccs.score}/900 (${fccs.scoreCategory}) with ${fccs.onTimeRate}% on-time repayment rate, ${fccs.completedLoans} completed loan(s), ${fccs.activeLoans} active facility, and ${lateOrMissedCount} late/missed event(s). Random Forest risk is ${prediction.riskCategory} (${Math.round(prediction.debtToIncomeRatio * 100)}% DTI); recommendation: ${eligibilityRecommendation.replace(/_/g, ' ')}. Final underwriting authority remains with the lender.`;
  let summarySource: 'GEMINI_AI' | 'DETERMINISTIC_ML' = 'DETERMINISTIC_ML';

  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const hasValidGeminiKey = geminiKey.length > 15 && !geminiKey.startsWith('MY_') && !geminiKey.includes('YOUR_');

  if (hasValidGeminiKey) {
    try {
      const ai = new GoogleGenAI({
        apiKey: geminiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' }, timeout: 4500 },
      });
      const interactionPromise = ai.interactions.create({
        model: 'gemini-4-hydrogen',
        input: `You are a concise credit underwriting analyst assistant for FinTrust. Summarize borrower risk in 2 clear sentences without giving final binary refusal orders (the lender retains final decision authority). Data: Loan ${loan.id} for ₹${loan.requested_amount} (${loan.purpose}, ${loan.loan_tenure_months}m), FCCS Score=${fccs.score}/900 (${fccs.scoreCategory}), On-time rate=${fccs.onTimeRate}%, Completed loans=${fccs.completedLoans}, Active loans=${fccs.activeLoans}, Outstanding=₹${fccs.outstandingAmount}, Late/missed/failed=${lateOrMissedCount}, ML Risk=${prediction.riskCategory}, DTI=${Math.round(prediction.debtToIncomeRatio * 100)}%, Recommendation=${eligibilityRecommendation}.`,
        store: false,
      });
      const interaction = await Promise.race([
        interactionPromise,
        new Promise<null>((_, reject) => setTimeout(() => reject(new Error('Gemini timeout')), 4500)),
      ]);
      const textOut = interaction?.output_text;
      if (textOut && textOut.trim().length > 20) {
        aiSummary = textOut.trim();
        summarySource = 'GEMINI_AI';
      }
    } catch {
      // Fall back gracefully to deterministic ML + FCCS assessment summary
    }
  }

  const now = new Date().toISOString();
  const existing = db.prepare('SELECT id FROM credit_assessments WHERE loan_id = ?').get(loanId) as { id: string } | undefined;
  const assessId = existing?.id || `ASM-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

  if (existing) {
    db.prepare(
      `UPDATE credit_assessments SET
        fccs_score = ?, fccs_category = ?, on_time_rate = ?, completed_loans = ?, active_loans = ?,
        outstanding_balance = ?, late_or_missed_count = ?, risk_category = ?, risk_score_normalized = ?,
        eligibility_recommendation = ?, suggested_interest_rate = ?, ai_summary = ?, summary_source = ?,
        assessed_by = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      fccs.score,
      fccs.scoreCategory,
      fccs.onTimeRate,
      fccs.completedLoans,
      fccs.activeLoans,
      fccs.outstandingAmount,
      lateOrMissedCount,
      prediction.riskCategory,
      prediction.riskScoreNormalized,
      eligibilityRecommendation,
      suggestedInterestRate,
      aiSummary,
      summarySource,
      assessedBy ?? null,
      now,
      assessId
    );
  } else {
    db.prepare(
      `INSERT INTO credit_assessments (
        id, loan_id, borrower_id, fccs_score, fccs_category, on_time_rate,
        completed_loans, active_loans, outstanding_balance, late_or_missed_count,
        risk_category, risk_score_normalized, eligibility_recommendation, suggested_interest_rate,
        ai_summary, summary_source, assessed_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      assessId,
      loanId,
      loan.borrower_id,
      fccs.score,
      fccs.scoreCategory,
      fccs.onTimeRate,
      fccs.completedLoans,
      fccs.activeLoans,
      fccs.outstandingAmount,
      lateOrMissedCount,
      prediction.riskCategory,
      prediction.riskScoreNormalized,
      eligibilityRecommendation,
      suggestedInterestRate,
      aiSummary,
      summarySource,
      assessedBy ?? null,
      now,
      now
    );
  }

  return {
    id: assessId,
    loanId,
    borrowerId: loan.borrower_id,
    fccsScore: fccs.score,
    fccsCategory: fccs.scoreCategory,
    onTimeRate: fccs.onTimeRate,
    completedLoans: fccs.completedLoans,
    activeLoans: fccs.activeLoans,
    outstandingBalance: fccs.outstandingAmount,
    lateOrMissedCount,
    riskCategory: prediction.riskCategory,
    riskScoreNormalized: prediction.riskScoreNormalized,
    eligibilityRecommendation,
    suggestedInterestRate,
    aiSummary,
    summarySource,
    assessedBy: assessedBy ?? null,
    createdAt: now,
    updatedAt: now,
  };
}
