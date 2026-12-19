import crypto from 'node:crypto';
import { db, recordAuditLog } from './db.ts';
import { CreditPredictionResult } from './mlEngine.ts';
import { dispatchMultiChannelNotification } from './notificationService.ts';
import { SupportedLanguage } from './securityService.ts';

function getUserLanguage(userId: string): SupportedLanguage {
  const row = db
    .prepare('SELECT language_code FROM user_language_preferences WHERE user_id = ?')
    .get(userId) as { language_code?: string } | undefined;
  if (row?.language_code === 'te' || row?.language_code === 'hi') return row.language_code;
  return 'en';
}

function buildAdviceItems(prediction: CreditPredictionResult, lang: SupportedLanguage): string[] {
  const dtiPct = prediction.debtToIncomeRatio * 100;
  if (lang === 'te') {
    const items: string[] = [];
    if (dtiPct > 40) items.push('నెలవారీ EMI భారాన్ని తగ్గించడానికి రుణ కాలాన్ని (Tenure) పెంచండి లేదా తక్కువ మొత్తాన్ని ఎంచుకోండి.');
    if (prediction.riskDrivers.some((d) => d.toLowerCase().includes('repayment')))
      items.push('FCCS క్రెడిట్ స్కోర్ పెంచుకోవడానికి ప్రస్తుత వాయిదాలను సమయానికి చెల్లించండి.');
    if (dtiPct > 35) items.push('ఇప్పటికే ఉన్న చిన్న రుణాలను తగ్గించి DTI నిష్పత్తిని 35% లోపు ఉంచండి.');
    items.push('ఆదాయ మరియు బ్యాంక్ స్టేట్‌మెంట్ పత్రాలు తాజాగా ఉన్నాయని నిర్ధారించుకోండి.');
    items.push('రుణ ఆమోదం కోసం మీ అర్హత స్థితిని మెరుగుపరచడానికి సమీక్షించండి.');
    return items;
  }
  if (lang === 'hi') {
    const items: string[] = [];
    if (dtiPct > 40) items.push('मासिक EMI बोझ कम करने के लिए ऋण अवधि (Tenure) बढ़ाएँ या कम राशि चुनें।');
    if (prediction.riskDrivers.some((d) => d.toLowerCase().includes('repayment')))
      items.push('FCCS क्रेडिट स्कोर सुधारने के लिए सभी चालू किस्तों का समय पर भुगतान करें।');
    if (dtiPct > 35) items.push('मौजूदा कर्ज़ कम करके कुल ऋण-से-आय अनुपात (DTI) को 35% से नीचे लाएँ।');
    items.push('सुनिश्चित करें कि आय प्रमाण और बैंक स्टेटमेंट दस्तावेज़ अद्यतन हों।');
    items.push('आगे समीक्षा से पहले अपनी पात्रता प्रोफ़ाइल को मज़बूत करें।');
    return items;
  }
  const items: string[] = [];
  if (dtiPct > 40) {
    items.push('Consider lowering your requested loan amount or extending the repayment tenure to reduce monthly EMI strain.');
  }
  if (prediction.riskDrivers.some((d) => d.toLowerCase().includes('repayment'))) {
    items.push('Maintain consecutive on-time payments on active obligations to strengthen your FinChain Credit Score (FCCS).');
  }
  if (dtiPct > 35) {
    items.push('Pay down existing monthly debt obligations to bring total Debt-to-Income (DTI) below 35%.');
  }
  items.push('Keep income proof and recent bank statements verified and up to date.');
  items.push('Review the detailed factor breakdown in AI Credit Insights before adjusting your application.');
  return items;
}

function formatAdvisoryPayload(params: {
  loanId: string;
  borrowerName: string;
  requestedAmount: number;
  prediction: CreditPredictionResult;
  lang: SupportedLanguage;
}) {
  const { loanId, borrowerName, requestedAmount, prediction, lang } = params;
  const dtiPct = (prediction.debtToIncomeRatio * 100).toFixed(1);
  const emiFormatted = Math.round(prediction.proposedEmi).toLocaleString('en-IN');
  const amtFormatted = Math.round(requestedAmount).toLocaleString('en-IN');
  const confidence = prediction.modelConfidence ?? Math.round(Math.max(prediction.probabilities.low, prediction.probabilities.medium, prediction.probabilities.high) * 100);
  const highTrees = prediction.treeVotes?.high ?? Math.round(prediction.probabilities.high * prediction.treesVoted);
  const posList = prediction.positiveDrivers.length > 0 ? prediction.positiveDrivers.join(', ') : lang === 'te' ? 'ప్రస్తుతానికి ప్రత్యేక అనుకూల అంశాలు లేవు' : lang === 'hi' ? 'कोई प्रमुख सकारात्मक कारक नहीं' : 'None highlighted';
  const riskList = prediction.riskDrivers.length > 0 ? prediction.riskDrivers.join(', ') : lang === 'te' ? 'మొత్తం రుణ నిష్పత్తి' : lang === 'hi' ? 'कुल जोखिम अनुपात' : 'Elevated combined risk ratio';
  const adviceItems = buildAdviceItems(prediction, lang);
  const actionUrl = `/borrower/ai-risk?loanId=${encodeURIComponent(loanId)}`;

  if (lang === 'te') {
    const subject = `FinTrust క్రెడిట్ రిస్క్ సలహా – లోన్ ${loanId} (High Risk)`;
    const messageBody =
      `ప్రియమైన ${borrowerName},\n\n` +
      `మీ లోన్ అప్లికేషన్ ${loanId} (₹${amtFormatted}) FinTrust రాండమ్ ఫారెస్ట్ క్రెడిట్ రిస్క్ మోడల్ ద్వారా High Risk గా వర్గీకరించబడింది.\n\n` +
      `• మోడల్ విశ్వాసం: ${confidence}% (${highTrees}/${prediction.treesVoted} ట్రీలు High Risk ఓటు వేశాయి)\n` +
      `• అంచనా EMI: ₹${emiFormatted}/నెల | అంచనా DTI: ${dtiPct}%\n` +
      `• అనుకూల అంశాలు: ${posList}\n` +
      `• రిస్క్ పెంచే అంశాలు: ${riskList}\n\n` +
      `సూచించిన చర్యలు:\n${adviceItems.map((i) => `- ${i}`).join('\n')}\n\n` +
      `గమనిక: ఇది ఆర్థిక సలహా మాత్రమే, ఆటోమేటిక్ తిరస్కరణ కాదు. మానవ లెండర్ సమీక్ష కొనసాగుతుంది.`;
    return { subject, messageBody, adviceItems, actionUrl };
  }

  if (lang === 'hi') {
    const subject = `FinTrust क्रेडिट जोखिम सलाह – ऋण ${loanId} (High Risk)`;
    const messageBody =
      `प्रिय ${borrowerName},\n\n` +
      `आपका ऋण आवेदन ${loanId} (₹${amtFormatted}) FinTrust रैंडम फ़ॉरेस्ट क्रेडिट जोखिम मॉडल द्वारा High Risk के रूप में वर्गीकृत किया गया है।\n\n` +
      `• मॉडल विश्वास: ${confidence}% (${highTrees}/${prediction.treesVoted} ट्री ने High Risk वोट दिया)\n` +
      `• अनुमानित EMI: ₹${emiFormatted}/माह | अनुमानित DTI: ${dtiPct}%\n` +
      `• सकारात्मक कारक: ${posList}\n` +
      `• जोखिम बढ़ाने वाले कारक: ${riskList}\n\n` +
      `सुझाए गए कदम:\n${adviceItems.map((i) => `- ${i}`).join('\n')}\n\n` +
      `नोट: यह केवल एक वित्तीय सलाह है, स्वचालित अस्वीकृति नहीं। मानव ऋणदाता समीक्षा जारी रहेगी।`;
    return { subject, messageBody, adviceItems, actionUrl };
  }

  const subject = `FinTrust AI Credit Risk Advisory – Loan ${loanId} (High Risk)`;
  const messageBody =
    `Dear ${borrowerName},\n\n` +
    `Your loan application ${loanId} (₹${amtFormatted}) was classified as High Risk by the FinTrust 15-tree Random Forest assessment (${confidence}% confidence; ${highTrees}/${prediction.treesVoted} trees voted High Risk).\n\n` +
    `• Estimated EMI: ₹${emiFormatted}/month | Projected DTI: ${dtiPct}%\n` +
    `• Positive Indicators: ${posList}\n` +
    `• Risk-Elevating Factors: ${riskList}\n\n` +
    `Actionable Recommendations:\n${adviceItems.map((i) => `- ${i}`).join('\n')}\n\n` +
    `Important Advisory Notice: This notification is personalized financial guidance to help improve your approval readiness—it is NOT an automatic loan rejection. Your application remains available for lender underwriting review.`;
  return { subject, messageBody, adviceItems, actionUrl };
}

export async function recordAndDispatchRiskAssessment(params: {
  loanId: string;
  borrowerId: string;
  borrowerName: string;
  requestedAmount: number;
  prediction: CreditPredictionResult;
}) {
  const now = new Date().toISOString();
  const assessmentId = `CRA-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const { prediction, loanId, borrowerId, borrowerName, requestedAmount } = params;

  db.prepare(
    `INSERT INTO credit_risk_assessments (
      id, loan_id, user_id, risk_category, model_confidence, trees_voted,
      low_votes, medium_votes, high_votes, proposed_emi, debt_to_income_ratio,
      loan_to_annual_ratio, positive_drivers_json, risk_drivers_json,
      explanation, explanation_i18n_json, evaluated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    assessmentId,
    loanId,
    borrowerId,
    prediction.riskCategory,
    prediction.modelConfidence,
    prediction.treesVoted,
    prediction.treeVotes.low,
    prediction.treeVotes.medium,
    prediction.treeVotes.high,
    prediction.proposedEmi,
    prediction.debtToIncomeRatio,
    prediction.loanToAnnualIncomeRatio,
    JSON.stringify(prediction.positiveDrivers),
    JSON.stringify(prediction.riskDrivers),
    prediction.explanation,
    JSON.stringify(prediction.localizedExplanations),
    now
  );

  if (prediction.riskCategory !== 'High Risk') {
    return { assessmentId, advisory: null };
  }

  const lang = getUserLanguage(borrowerId);
  const verif = db
    .prepare('SELECT email_verified FROM user_verifications WHERE user_id = ?')
    .get(borrowerId) as any;

  const formatted = formatAdvisoryPayload({
    loanId,
    borrowerName,
    requestedAmount,
    prediction,
    lang,
  });

  const metricHash = crypto
    .createHash('sha256')
    .update(`${loanId}|${prediction.riskCategory}|${prediction.proposedEmi}|${prediction.debtToIncomeRatio}|${lang}`)
    .digest('hex')
    .slice(0, 12);
  const dedupeKey = `HIGH_RISK_ADVISORY:${loanId}:${metricHash}`;

  const existingAdvisory = db
    .prepare('SELECT * FROM risk_advisory_notifications WHERE dedupe_key = ?')
    .get(dedupeKey) as any;

  if (existingAdvisory) {
    return { assessmentId, advisory: existingAdvisory };
  }

  const appOrigin = (process.env.APP_URL && !process.env.APP_URL.startsWith('MY_')
    ? process.env.APP_URL.replace(/\/$/, '')
    : 'http://localhost:3000');
  const deepLinkFull = `${appOrigin}${formatted.actionUrl}`;

  const html = `
    <div style="font-family:'DM Sans',Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;background:#ffffff;">
      <div style="background:#0a1628;color:#ffffff;padding:20px 24px;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#93c5fd;">FinTrust AI Credit Risk Advisory</div>
        <h2 style="margin:6px 0 0;font-size:20px;">${formatted.subject}</h2>
      </div>
      <div style="padding:24px;color:#1e293b;font-size:14px;line-height:1.6;">
        <p style="margin-top:0;white-space:pre-line;">${formatted.messageBody}</p>
        <div style="margin:22px 0;">
          <a href="${deepLinkFull}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px;">View Risk Assessment</a>
        </div>
        <p style="font-size:12px;color:#64748b;margin-bottom:0;">Prototype advisory powered by FinTrust Explainable Random Forest (15 trees).</p>
      </div>
    </div>
  `;

  const dispatch = await dispatchMultiChannelNotification({
    userId: borrowerId,
    loanId,
    triggerType: 'RISK_ADVISORY',
    title: formatted.subject,
    message: formatted.messageBody,
    html,
    emailSubject: formatted.subject,
    type: 'warning',
    notificationDate: now.slice(0, 10),
    dedupeKey,
    channels: {
      inApp: true,
      email: Boolean(verif?.email_verified ?? 1),
    },
  });

  const emailDelivery = dispatch.deliveries.find((d) => d.channel === 'EMAIL');
  const advisoryId = `RAD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

  db.prepare(
    `INSERT INTO risk_advisory_notifications (
      id, assessment_id, loan_id, user_id, risk_category, language_code,
      subject, message_body, action_url, email_status, sms_status,
      in_app_notification_id, dedupe_key, created_at, delivered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    advisoryId,
    assessmentId,
    loanId,
    borrowerId,
    prediction.riskCategory,
    lang,
    formatted.subject,
    formatted.messageBody,
    formatted.actionUrl,
    emailDelivery?.status || 'SKIPPED',
    'DISABLED',
    dispatch.notificationId,
    dedupeKey,
    now,
    now
  );

  recordAuditLog({
    actorId: 'ML_ADVISORY_ENGINE',
    actorRole: 'system',
    action: 'HIGH_RISK_ADVISORY_DISPATCHED',
    entityType: 'risk_advisory',
    entityId: advisoryId,
    details: {
      loanId,
      borrowerId,
      languageCode: lang,
      emailStatus: emailDelivery?.status || 'SKIPPED',
      smsStatus: 'DISABLED',
      inAppNotificationId: dispatch.notificationId,
    },
  });

  const saved = db.prepare('SELECT * FROM risk_advisory_notifications WHERE id = ?').get(advisoryId);
  return { assessmentId, advisory: saved };
}

export function formatCreditRiskAssessmentRow(row: any) {
  if (!row) return null;
  let positiveDrivers: string[] = [];
  let riskDrivers: string[] = [];
  let explanationI18n: Record<string, string> = {};
  try {
    positiveDrivers = JSON.parse(row.positive_drivers_json || '[]');
  } catch {
    positiveDrivers = [];
  }
  try {
    riskDrivers = JSON.parse(row.risk_drivers_json || '[]');
  } catch {
    riskDrivers = [];
  }
  try {
    explanationI18n = JSON.parse(row.explanation_i18n_json || '{}');
  } catch {
    explanationI18n = {};
  }
  return {
    id: row.id,
    loanId: row.loan_id,
    userId: row.user_id,
    riskCategory: row.risk_category,
    modelConfidence: Number(row.model_confidence),
    treesVoted: Number(row.trees_voted),
    lowVotes: Number(row.low_votes),
    mediumVotes: Number(row.medium_votes),
    highVotes: Number(row.high_votes),
    proposedEmi: Number(row.proposed_emi),
    debtToIncomeRatio: Number(row.debt_to_income_ratio),
    loanToAnnualRatio: Number(row.loan_to_annual_ratio),
    positiveDrivers,
    riskDrivers,
    explanation: row.explanation,
    explanationI18n,
    evaluatedAt: row.evaluated_at,
  };
}
