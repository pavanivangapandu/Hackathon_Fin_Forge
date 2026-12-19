export type RiskCategory = 'Low Risk' | 'Medium Risk' | 'High Risk';

export interface CreditFeatures {
  monthlyIncome: number;
  requestedAmount: number;
  existingMonthlyDebt: number;
  repaymentHistoryScore: number; // 0 to 100
  loanTenureMonths: number;
  employmentStability: number; // 0: Variable/Gig, 1: Self-Employed, 2: Salaried <2y, 3: Salaried 2y+
}

export interface FeatureImpact {
  feature: string;
  label: string;
  valueDisplay: string;
  importanceWeight: number;
  impactDirection: 'positive' | 'neutral' | 'negative';
  note: string;
}

export interface CreditPredictionResult {
  riskCategory: RiskCategory;
  probabilities: {
    low: number;
    medium: number;
    high: number;
  };
  modelConfidence: number;
  treeVotes: {
    low: number;
    medium: number;
    high: number;
  };
  positiveDrivers: string[];
  riskDrivers: string[];
  syntheticNotice: string;
  riskScoreNormalized: number; // 0-100 where higher = higher risk
  proposedEmi: number;
  debtToIncomeRatio: number;
  loanToAnnualIncomeRatio: number;
  featureImpacts: FeatureImpact[];
  explanation: string;
  localizedExplanations: {
    en: string;
    te: string;
    hi: string;
  };
  modelName: string;
  treesVoted: number;
}

export interface ModelEvaluationReport {
  modelType: string;
  datasetSize: number;
  trainSize: number;
  testSize: number;
  numTrees: number;
  maxDepth: number;
  accuracy: number;
  classes: RiskCategory[];
  confusionMatrix: number[][];
  classMetrics: Array<{
    riskClass: RiskCategory;
    precision: number;
    recall: number;
    f1Score: number;
    support: number;
  }>;
  featureImportances: Array<{
    feature: string;
    label: string;
    importance: number;
  }>;
  sensitiveAttributesExcluded: string[];
  trainedAt: string;
}

export interface DatasetRecord {
  recordId: string;
  sampleIndex: number;
  split: 'train' | 'test';
  monthlyIncome: number;
  requestedAmount: number;
  existingMonthlyDebt: number;
  repaymentHistoryScore: number;
  loanTenureMonths: number;
  employmentStability: number;
  employmentStabilityLabel: string;
  proposedEmi: number;
  debtToIncomeRatio: number;
  loanToAnnualIncomeRatio: number;
  actualRisk: RiskCategory;
  predictedRisk: RiskCategory;
  predictionMatch: boolean;
  modelConfidence: number;
  probabilities: {
    low: number;
    medium: number;
    high: number;
  };
  treeVotes: {
    low: number;
    medium: number;
    high: number;
  };
}

export interface DatasetQueryOptions {
  split?: 'all' | 'train' | 'test';
  risk?: 'all' | RiskCategory;
  match?: 'all' | 'matched' | 'mismatched';
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface DatasetResponse {
  records: DatasetRecord[];
  page: number;
  pageSize: number;
  totalPages: number;
  filteredCount: number;
  totalRecords: number;
  trainCount: number;
  testCount: number;
  testMatchCount: number;
  testAccuracy: number;
  overallMatchCount: number;
  overallAccuracy: number;
  classCounts: {
    actual: { low: number; medium: number; high: number };
    predicted: { low: number; medium: number; high: number };
  };
}

const STABILITY_LABELS = [
  'Variable / Freelance',
  'Self-Employed / Contract',
  'Salaried (< 2 yrs)',
  'Salaried (2+ yrs)',
];

function escapeCsvCell(value: string | number | boolean): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

interface TreeNode {
  isLeaf: boolean;
  prediction?: number;
  classCounts?: [number, number, number];
  featureIndex?: number;
  threshold?: number;
  left?: TreeNode;
  right?: TreeNode;
}

const CLASSES: RiskCategory[] = ['Low Risk', 'Medium Risk', 'High Risk'];
const FEATURE_KEYS: Array<keyof CreditFeatures> = [
  'monthlyIncome',
  'requestedAmount',
  'existingMonthlyDebt',
  'repaymentHistoryScore',
  'loanTenureMonths',
  'employmentStability',
];
const FEATURE_LABELS: Record<keyof CreditFeatures, string> = {
  monthlyIncome: 'Monthly Income',
  requestedAmount: 'Requested Loan Amount',
  existingMonthlyDebt: 'Existing Monthly Debt',
  repaymentHistoryScore: 'Previous Repayment History',
  loanTenureMonths: 'Loan Tenure',
  employmentStability: 'Income Stability Indicator',
};

// Seeded PRNG (Mulberry32) so training & evaluation are reproducible
function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalNoise(rng: () => number, stdDev: number): number {
  const u1 = Math.max(rng(), 1e-9);
  const u2 = rng();
  const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return z0 * stdDev;
}

function toVector(f: CreditFeatures): number[] {
  const proposedEmi = f.requestedAmount / Math.max(f.loanTenureMonths, 1);
  const dti = (f.existingMonthlyDebt + proposedEmi) / Math.max(f.monthlyIncome, 1);
  const loanToAnnual = f.requestedAmount / Math.max(f.monthlyIncome * 12, 1);
  return [
    f.monthlyIncome,
    f.requestedAmount,
    f.existingMonthlyDebt,
    f.repaymentHistoryScore,
    f.loanTenureMonths,
    f.employmentStability,
    dti,
    loanToAnnual,
  ];
}

function generateSyntheticDataset(nSamples = 1200, seed = 42): Array<{ x: number[]; y: number }> {
  const rng = createRng(seed);
  const tenures = [6, 12, 18, 24, 36, 48];
  const dataset: Array<{ x: number[]; y: number }> = [];

  for (let i = 0; i < nSamples; i++) {
    const monthlyIncome = Math.round(15000 + rng() * 165000);
    const requestedAmount = Math.round(10000 + rng() * 440000);
    const existingMonthlyDebt = Math.round(rng() * (monthlyIncome * 0.55));
    const repaymentHistoryScore = Math.round(35 + rng() * 64);
    const loanTenureMonths = tenures[Math.floor(rng() * tenures.length)];

    const rStab = rng();
    const employmentStability = rStab < 0.12 ? 0 : rStab < 0.35 ? 1 : rStab < 0.65 ? 2 : 3;

    const proposedEmi = requestedAmount / loanTenureMonths;
    const dti = (existingMonthlyDebt + proposedEmi) / Math.max(monthlyIncome, 1);
    const loanToAnnual = requestedAmount / Math.max(monthlyIncome * 12, 1);

    // Actuarial risk surface with realistic boundary noise
    let riskIndex =
      dti * 52.0 +
      (100 - repaymentHistoryScore) * 0.45 +
      loanToAnnual * 22.0 +
      (3 - employmentStability) * 6.5 +
      normalNoise(rng, 2.8);

    const y = riskIndex < 32 ? 0 : riskIndex < 52 ? 1 : 2;
    dataset.push({
      x: [
        monthlyIncome,
        requestedAmount,
        existingMonthlyDebt,
        repaymentHistoryScore,
        loanTenureMonths,
        employmentStability,
        dti,
        loanToAnnual,
      ],
      y,
    });
  }

  return dataset;
}

function giniImpurity(counts: [number, number, number], total: number): number {
  if (total === 0) return 0;
  let sumSq = 0;
  for (let c = 0; c < 3; c++) {
    const p = counts[c] / total;
    sumSq += p * p;
  }
  return 1 - sumSq;
}

function countClasses(rows: Array<{ x: number[]; y: number }>): [number, number, number] {
  const counts: [number, number, number] = [0, 0, 0];
  for (const r of rows) counts[r.y]++;
  return counts;
}

function argmax(counts: [number, number, number]): number {
  let bestIdx = 0;
  if (counts[1] > counts[bestIdx]) bestIdx = 1;
  if (counts[2] > counts[bestIdx]) bestIdx = 2;
  return bestIdx;
}

function buildDecisionTree(
  rows: Array<{ x: number[]; y: number }>,
  depth: number,
  maxDepth: number,
  minSamplesLeaf: number,
  rng: () => number,
  featureGainAccumulator: number[]
): TreeNode {
  const counts = countClasses(rows);
  const total = rows.length;
  const majorityClass = argmax(counts);
  const parentGini = giniImpurity(counts, total);

  if (depth >= maxDepth || total < minSamplesLeaf * 2 || parentGini === 0) {
    return { isLeaf: true, prediction: majorityClass, classCounts: counts };
  }

  // Random Forest feature subsampling (mtry = 4 features per split)
  const indices = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  const candidateFeatures = indices.slice(0, 4);

  let bestGain = 0;
  let bestFeature = -1;
  let bestThreshold = 0;
  let bestLeft: Array<{ x: number[]; y: number }> = [];
  let bestRight: Array<{ x: number[]; y: number }> = [];

  for (const fIdx of candidateFeatures) {
    const sorted = [...rows].sort((a, b) => a.x[fIdx] - b.x[fIdx]);
    // Evaluate up to 18 quantile split thresholds for fast deterministic CART training
    const step = Math.max(1, Math.floor(sorted.length / 18));
    for (let i = minSamplesLeaf; i < sorted.length - minSamplesLeaf; i += step) {
      const valA = sorted[i - 1].x[fIdx];
      const valB = sorted[i].x[fIdx];
      if (valA === valB) continue;
      const threshold = (valA + valB) / 2;

      const leftRows = sorted.slice(0, i);
      const rightRows = sorted.slice(i);
      const leftCounts = countClasses(leftRows);
      const rightCounts = countClasses(rightRows);

      const weightedGini =
        (leftRows.length / total) * giniImpurity(leftCounts, leftRows.length) +
        (rightRows.length / total) * giniImpurity(rightCounts, rightRows.length);

      const gain = parentGini - weightedGini;
      if (gain > bestGain) {
        bestGain = gain;
        bestFeature = fIdx;
        bestThreshold = threshold;
        bestLeft = leftRows;
        bestRight = rightRows;
      }
    }
  }

  if (bestFeature === -1 || bestGain <= 1e-6) {
    return { isLeaf: true, prediction: majorityClass, classCounts: counts };
  }

  featureGainAccumulator[bestFeature] += bestGain * total;

  return {
    isLeaf: false,
    featureIndex: bestFeature,
    threshold: bestThreshold,
    left: buildDecisionTree(bestLeft, depth + 1, maxDepth, minSamplesLeaf, rng, featureGainAccumulator),
    right: buildDecisionTree(bestRight, depth + 1, maxDepth, minSamplesLeaf, rng, featureGainAccumulator),
  };
}

function predictTree(node: TreeNode, x: number[]): [number, number, number] {
  if (node.isLeaf) {
    return node.classCounts || [0, 0, 0];
  }
  const fIdx = node.featureIndex!;
  if (x[fIdx] <= node.threshold!) {
    return predictTree(node.left!, x);
  }
  return predictTree(node.right!, x);
}

class RandomForestCreditModel {
  private trees: TreeNode[] = [];
  private featureImportanceMap: Record<keyof CreditFeatures, number>;
  private evaluationReport: ModelEvaluationReport;
  private datasetRecords: DatasetRecord[] = [];
  private datasetSummary: {
    totalRecords: number;
    trainCount: number;
    testCount: number;
    testMatchCount: number;
    overallMatchCount: number;
    classCounts: DatasetResponse['classCounts'];
  };

  constructor() {
    const NUM_TREES = 15;
    const MAX_DEPTH = 7;
    const MIN_LEAF = 4;
    const rng = createRng(202604);

    const dataset = generateSyntheticDataset(1200, 42);
    // Deterministic shuffle before 80/20 split
    for (let i = dataset.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [dataset[i], dataset[j]] = [dataset[j], dataset[i]];
    }

    const splitIdx = Math.floor(dataset.length * 0.8);
    const trainSet = dataset.slice(0, splitIdx);
    const testSet = dataset.slice(splitIdx);

    const gainAccumulator = [0, 0, 0, 0, 0, 0, 0, 0];

    for (let t = 0; t < NUM_TREES; t++) {
      // Bootstrap sample with replacement
      const bootstrap: Array<{ x: number[]; y: number }> = [];
      for (let i = 0; i < trainSet.length; i++) {
        bootstrap.push(trainSet[Math.floor(rng() * trainSet.length)]);
      }
      this.trees.push(buildDecisionTree(bootstrap, 0, MAX_DEPTH, MIN_LEAF, rng, gainAccumulator));
    }

    const totalGain = gainAccumulator.reduce((acc, v) => acc + v, 0) || 1;
    const rawImportances = gainAccumulator.map((g) => g / totalGain);
    this.featureImportanceMap = {
      monthlyIncome: Number((rawImportances[0] + rawImportances[6] * 0.4).toFixed(4)),
      requestedAmount: Number((rawImportances[1] + rawImportances[7]).toFixed(4)),
      existingMonthlyDebt: Number((rawImportances[2] + rawImportances[6] * 0.6).toFixed(4)),
      repaymentHistoryScore: Number(rawImportances[3].toFixed(4)),
      loanTenureMonths: Number(rawImportances[4].toFixed(4)),
      employmentStability: Number(rawImportances[5].toFixed(4)),
    };

    // Evaluate on held-out 20% test set and record exact matched predictions for every sample
    const confusionMatrix: number[][] = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    let correct = 0;
    let overallMatchCount = 0;
    const actualCounts = { low: 0, medium: 0, high: 0 };
    const predictedCounts = { low: 0, medium: 0, high: 0 };

    const buildDatasetRecord = (
      sample: { x: number[]; y: number },
      idx: number,
      split: 'train' | 'test'
    ): DatasetRecord => {
      const result = this.predictClassIndex(sample.x);
      const predIdx = result.predictedIndex;
      const monthlyIncome = sample.x[0];
      const requestedAmount = sample.x[1];
      const existingMonthlyDebt = sample.x[2];
      const repaymentHistoryScore = sample.x[3];
      const loanTenureMonths = sample.x[4];
      const employmentStability = sample.x[5];
      const proposedEmi = Math.round(requestedAmount / Math.max(loanTenureMonths, 1));
      const debtToIncomeRatio = Number(sample.x[6].toFixed(4));
      const loanToAnnualIncomeRatio = Number(sample.x[7].toFixed(4));
      const actualRisk = CLASSES[sample.y];
      const predictedRisk = CLASSES[predIdx];
      const predictionMatch = predIdx === sample.y;

      if (predictionMatch) overallMatchCount++;
      if (sample.y === 0) actualCounts.low++;
      else if (sample.y === 1) actualCounts.medium++;
      else actualCounts.high++;
      if (predIdx === 0) predictedCounts.low++;
      else if (predIdx === 1) predictedCounts.medium++;
      else predictedCounts.high++;

      if (split === 'test') {
        confusionMatrix[sample.y][predIdx]++;
        if (predictionMatch) correct++;
      }

      return {
        recordId: `FT-DS-${String(idx + 1).padStart(4, '0')}`,
        sampleIndex: idx + 1,
        split,
        monthlyIncome,
        requestedAmount,
        existingMonthlyDebt,
        repaymentHistoryScore,
        loanTenureMonths,
        employmentStability,
        employmentStabilityLabel: STABILITY_LABELS[Math.min(3, Math.max(0, Math.round(employmentStability)))],
        proposedEmi,
        debtToIncomeRatio,
        loanToAnnualIncomeRatio,
        actualRisk,
        predictedRisk,
        predictionMatch,
        modelConfidence: Math.round(Math.max(...result.probabilities) * 100),
        probabilities: {
          low: result.probabilities[0],
          medium: result.probabilities[1],
          high: result.probabilities[2],
        },
        treeVotes: result.treeVotes,
      };
    };

    // Keep test records first or in deterministic sample order (train: 1..960, test: 961..1200)
    const trainRecords = trainSet.map((sample, i) => buildDatasetRecord(sample, i, 'train'));
    const testRecords = testSet.map((sample, i) => buildDatasetRecord(sample, splitIdx + i, 'test'));
    this.datasetRecords = [...trainRecords, ...testRecords];
    this.datasetSummary = {
      totalRecords: this.datasetRecords.length,
      trainCount: trainRecords.length,
      testCount: testRecords.length,
      testMatchCount: correct,
      overallMatchCount,
      classCounts: {
        actual: actualCounts,
        predicted: predictedCounts,
      },
    };

    const classMetrics = CLASSES.map((riskClass, cIdx) => {
      const tp = confusionMatrix[cIdx][cIdx];
      const fp = confusionMatrix.reduce((sum, row, rIdx) => (rIdx === cIdx ? sum : sum + row[cIdx]), 0);
      const fn = confusionMatrix[cIdx].reduce((sum, val, colIdx) => (colIdx === cIdx ? sum : sum + val), 0);
      const support = confusionMatrix[cIdx].reduce((sum, val) => sum + val, 0);
      const precision = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(4)) : 0;
      const recall = tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(4)) : 0;
      const f1Score =
        precision + recall > 0 ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4)) : 0;
      return { riskClass, precision, recall, f1Score, support };
    });

    const featureImportances = FEATURE_KEYS.map((k) => ({
      feature: k,
      label: FEATURE_LABELS[k],
      importance: this.featureImportanceMap[k],
    })).sort((a, b) => b.importance - a.importance);

    this.evaluationReport = {
      modelType: 'Random Forest Classifier (15 CART Decision Trees, Gini Impurity)',
      datasetSize: dataset.length,
      trainSize: trainSet.length,
      testSize: testSet.length,
      numTrees: NUM_TREES,
      maxDepth: MAX_DEPTH,
      accuracy: Number((correct / testSet.length).toFixed(4)),
      classes: CLASSES,
      confusionMatrix,
      classMetrics,
      featureImportances,
      sensitiveAttributesExcluded: [
        'Gender',
        'Caste / Religion',
        'Aadhaar / National ID',
        'PAN Number',
        'Bank Account Number',
        'Home Address / Pin Code',
      ],
      trainedAt: new Date().toISOString(),
    };
  }

  private predictClassIndex(x: number[]): {
    predictedIndex: number;
    probabilities: [number, number, number];
    treeVotes: { low: number; medium: number; high: number };
  } {
    const classProbs: [number, number, number] = [0, 0, 0];
    const votes: [number, number, number] = [0, 0, 0];
    for (const tree of this.trees) {
      const counts = predictTree(tree, x);
      const total = counts[0] + counts[1] + counts[2] || 1;
      classProbs[0] += counts[0] / total;
      classProbs[1] += counts[1] / total;
      classProbs[2] += counts[2] / total;
      votes[argmax(counts)] += 1;
    }
    const n = this.trees.length || 1;
    const normalized: [number, number, number] = [
      Number((classProbs[0] / n).toFixed(4)),
      Number((classProbs[1] / n).toFixed(4)),
      Number((classProbs[2] / n).toFixed(4)),
    ];
    return {
      predictedIndex: argmax(normalized),
      probabilities: normalized,
      treeVotes: {
        low: votes[0],
        medium: votes[1],
        high: votes[2],
      },
    };
  }

  public predict(features: CreditFeatures): CreditPredictionResult {
    const vector = toVector(features);
    const { predictedIndex, probabilities, treeVotes } = this.predictClassIndex(vector);
    const riskCategory = CLASSES[predictedIndex];
    const modelConfidence = Math.round(Math.max(...probabilities) * 100);

    const proposedEmi = Math.round(features.requestedAmount / Math.max(features.loanTenureMonths, 1));
    const debtToIncomeRatio = Number(
      ((features.existingMonthlyDebt + proposedEmi) / Math.max(features.monthlyIncome, 1)).toFixed(4)
    );
    const loanToAnnualIncomeRatio = Number(
      (features.requestedAmount / Math.max(features.monthlyIncome * 12, 1)).toFixed(4)
    );
    const riskScoreNormalized = Math.round(probabilities[1] * 50 + probabilities[2] * 100);

    const stabilityNames = ['Variable / Freelance', 'Self-Employed / Contract', 'Salaried (< 2 yrs)', 'Salaried (2+ yrs)'];

    const featureImpacts: FeatureImpact[] = [
      {
        feature: 'repaymentHistoryScore',
        label: 'Previous Repayment History',
        valueDisplay: `${features.repaymentHistoryScore} / 100`,
        importanceWeight: this.featureImportanceMap.repaymentHistoryScore,
        impactDirection:
          features.repaymentHistoryScore >= 78 ? 'positive' : features.repaymentHistoryScore >= 58 ? 'neutral' : 'negative',
        note:
          features.repaymentHistoryScore >= 78
            ? 'Consistent historical repayments significantly lower default probability.'
            : features.repaymentHistoryScore >= 58
              ? 'Moderate repayment track record introduces measured caution.'
              : 'Irregular prior repayment score elevates predicted credit risk.',
      },
      {
        feature: 'existingMonthlyDebt',
        label: 'Debt-to-Income Load (with EMI)',
        valueDisplay: `${(debtToIncomeRatio * 100).toFixed(1)}% DTI`,
        importanceWeight: Number((this.featureImportanceMap.existingMonthlyDebt + this.featureImportanceMap.monthlyIncome).toFixed(4)),
        impactDirection: debtToIncomeRatio <= 0.35 ? 'positive' : debtToIncomeRatio <= 0.5 ? 'neutral' : 'negative',
        note:
          debtToIncomeRatio <= 0.35
            ? `Combined monthly obligations (₹${(features.existingMonthlyDebt + proposedEmi).toLocaleString('en-IN')}) remain comfortably under 35% of monthly income.`
            : debtToIncomeRatio <= 0.5
              ? `Combined obligations occupy ${(debtToIncomeRatio * 100).toFixed(1)}% of monthly income, leaving moderate buffer.`
              : `High monthly debt load (${(debtToIncomeRatio * 100).toFixed(1)}% DTI) strains repayment capacity.`,
      },
      {
        feature: 'requestedAmount',
        label: 'Requested Principal vs Annual Income',
        valueDisplay: `₹${features.requestedAmount.toLocaleString('en-IN')} (${(loanToAnnualIncomeRatio * 100).toFixed(1)}%)`,
        importanceWeight: this.featureImportanceMap.requestedAmount,
        impactDirection:
          loanToAnnualIncomeRatio <= 0.35 ? 'positive' : loanToAnnualIncomeRatio <= 0.65 ? 'neutral' : 'negative',
        note:
          loanToAnnualIncomeRatio <= 0.35
            ? 'Requested principal is conservative relative to annual earning capacity.'
            : loanToAnnualIncomeRatio <= 0.65
              ? 'Loan size is balanced relative to annual income.'
              : 'Requested principal represents a large share of annual income.',
      },
      {
        feature: 'employmentStability',
        label: 'Income Stability Indicator',
        valueDisplay: stabilityNames[Math.min(3, Math.max(0, Math.round(features.employmentStability)))],
        importanceWeight: this.featureImportanceMap.employmentStability,
        impactDirection:
          features.employmentStability >= 2 ? 'positive' : features.employmentStability === 1 ? 'neutral' : 'negative',
        note:
          features.employmentStability >= 2
            ? 'Steady salaried income supports predictable monthly installments.'
            : 'Variable or shorter-tenure earnings reduce cash-flow predictability.',
      },
      {
        feature: 'loanTenureMonths',
        label: 'Loan Tenure & Installment Pacing',
        valueDisplay: `${features.loanTenureMonths} months (₹${proposedEmi.toLocaleString('en-IN')}/mo)`,
        importanceWeight: this.featureImportanceMap.loanTenureMonths,
        impactDirection: proposedEmi / Math.max(features.monthlyIncome, 1) <= 0.2 ? 'positive' : 'neutral',
        note: `Amortizing over ${features.loanTenureMonths} months sets an estimated installment of ₹${proposedEmi.toLocaleString('en-IN')}/month.`,
      },
    ];

    const topPositive = featureImpacts.filter((f) => f.impactDirection === 'positive').map((f) => f.label);
    const topNegative = featureImpacts.filter((f) => f.impactDirection === 'negative').map((f) => f.label);
    const dtiPct = (debtToIncomeRatio * 100).toFixed(1);
    const emiStr = proposedEmi.toLocaleString('en-IN');

    let explanation = `The 15-tree Random Forest classifier assigned ${riskCategory} (${modelConfidence}% ensemble confidence; votes: Low=${treeVotes.low}, Medium=${treeVotes.medium}, High=${treeVotes.high}) based on an estimated monthly installment of ₹${emiStr} and a total Debt-to-Income ratio of ${dtiPct}%. `;

    if (topPositive.length > 0) {
      explanation += `Favorable drivers: ${topPositive.join(', ')}. `;
    }
    if (topNegative.length > 0) {
      explanation += `Risk-elevating drivers: ${topNegative.join(', ')}.`;
    } else if (riskCategory === 'Medium Risk') {
      explanation += `Balanced mid-tier debt ratios and stability metrics place this application in the moderate review band.`;
    }

    const riskLabelTe =
      riskCategory === 'Low Risk' ? 'తక్కువ రిస్క్ (Low Risk)' : riskCategory === 'Medium Risk' ? 'మధ్యస్థ రిస్క్ (Medium Risk)' : 'అధిక రిస్క్ (High Risk)';
    const riskLabelHi =
      riskCategory === 'Low Risk' ? 'कम जोखिम (Low Risk)' : riskCategory === 'Medium Risk' ? 'मध्यम जोखिम (Medium Risk)' : 'उच्च जोखिम (High Risk)';

    const localizedExplanations = {
      en: explanation.trim(),
      te: `15-ట్రీ రాండమ్ ఫారెస్ట్ మోడల్ ${riskLabelTe} గా వర్గీకరించింది (${modelConfidence}% విశ్వాసం). అంచనా నెలవారీ EMI ₹${emiStr} మరియు మొత్తం రుణ-ఆదాయ నిష్పత్తి (DTI) ${dtiPct}%. ${topPositive.length > 0 ? `అనుకూల అంశాలు: ${topPositive.join(', ')}. ` : ''}${topNegative.length > 0 ? `రిస్క్ పెంచే అంశాలు: ${topNegative.join(', ')}.` : ''}`.trim(),
      hi: `15-ट्री रैंडम फ़ॉरेस्ट मॉडल ने इसे ${riskLabelHi} के रूप में वर्गीकृत किया है (${modelConfidence}% विश्वास)। अनुमानित मासिक EMI ₹${emiStr} और कुल ऋण-से-आय अनुपात (DTI) ${dtiPct}% है। ${topPositive.length > 0 ? `सकारात्मक कारक: ${topPositive.join(', ')}। ` : ''}${topNegative.length > 0 ? `जोखिम बढ़ाने वाले कारक: ${topNegative.join(', ')}।` : ''}`.trim(),
    };

    return {
      riskCategory,
      probabilities: {
        low: probabilities[0],
        medium: probabilities[1],
        high: probabilities[2],
      },
      modelConfidence,
      treeVotes,
      positiveDrivers: topPositive,
      riskDrivers: topNegative,
      syntheticNotice:
        'Prototype Risk Assessment: Trained on a deterministic 1,200-record synthetic lending dataset for explainable demonstration. Advisory output only; does not replace institutional underwriting or official credit bureau scores.',
      riskScoreNormalized,
      proposedEmi,
      debtToIncomeRatio,
      loanToAnnualIncomeRatio,
      featureImpacts,
      explanation: explanation.trim(),
      localizedExplanations,
      modelName: 'FinTrust Random Forest v1 (15 CART Estimators)',
      treesVoted: this.trees.length,
    };
  }

  public getEvaluationReport(): ModelEvaluationReport {
    return this.evaluationReport;
  }

  private filterDataset(options: DatasetQueryOptions = {}): DatasetRecord[] {
    const split = options.split || 'all';
    const risk = options.risk || 'all';
    const match = options.match || 'all';
    const search = (options.search || '').trim().toLowerCase();

    return this.datasetRecords.filter((rec) => {
      if (split !== 'all' && rec.split !== split) return false;
      if (risk !== 'all' && rec.predictedRisk !== risk && rec.actualRisk !== risk) return false;
      if (match === 'matched' && !rec.predictionMatch) return false;
      if (match === 'mismatched' && rec.predictionMatch) return false;
      if (search) {
        const hay = `${rec.recordId} ${rec.monthlyIncome} ${rec.requestedAmount} ${rec.existingMonthlyDebt} ${rec.employmentStabilityLabel} ${rec.actualRisk} ${rec.predictedRisk}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
  }

  public getAllDatasetRecords(options: DatasetQueryOptions = {}): DatasetRecord[] {
    return this.filterDataset(options);
  }

  public getDatasetRecords(options: DatasetQueryOptions = {}): DatasetResponse {
    const filtered = this.filterDataset(options);
    const pageSize = Math.min(100, Math.max(5, Math.floor(Number(options.pageSize) || 15)));
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const page = Math.min(totalPages, Math.max(1, Math.floor(Number(options.page) || 1)));
    const start = (page - 1) * pageSize;

    return {
      records: filtered.slice(start, start + pageSize),
      page,
      pageSize,
      totalPages,
      filteredCount: filtered.length,
      totalRecords: this.datasetSummary.totalRecords,
      trainCount: this.datasetSummary.trainCount,
      testCount: this.datasetSummary.testCount,
      testMatchCount: this.datasetSummary.testMatchCount,
      testAccuracy: this.evaluationReport.accuracy,
      overallMatchCount: this.datasetSummary.overallMatchCount,
      overallAccuracy: Number(
        (this.datasetSummary.overallMatchCount / Math.max(1, this.datasetSummary.totalRecords)).toFixed(4)
      ),
      classCounts: this.datasetSummary.classCounts,
    };
  }

  public getDatasetCsv(options: DatasetQueryOptions = {}): string {
    const rows = this.filterDataset(options);
    const headers = [
      'record_id',
      'sample_index',
      'split',
      'monthly_income_inr',
      'requested_amount_inr',
      'existing_monthly_debt_inr',
      'repayment_history_score',
      'loan_tenure_months',
      'employment_stability_code',
      'employment_stability_label',
      'proposed_emi_inr',
      'debt_to_income_ratio',
      'loan_to_annual_income_ratio',
      'actual_risk_label',
      'predicted_risk_label',
      'prediction_match',
      'model_confidence_pct',
      'prob_low',
      'prob_medium',
      'prob_high',
      'votes_low',
      'votes_medium',
      'votes_high',
    ];

    const lines = [headers.join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.recordId,
          r.sampleIndex,
          r.split,
          r.monthlyIncome,
          r.requestedAmount,
          r.existingMonthlyDebt,
          r.repaymentHistoryScore,
          r.loanTenureMonths,
          r.employmentStability,
          r.employmentStabilityLabel,
          r.proposedEmi,
          r.debtToIncomeRatio,
          r.loanToAnnualIncomeRatio,
          r.actualRisk,
          r.predictedRisk,
          r.predictionMatch ? 'true' : 'false',
          r.modelConfidence,
          r.probabilities.low,
          r.probabilities.medium,
          r.probabilities.high,
          r.treeVotes.low,
          r.treeVotes.medium,
          r.treeVotes.high,
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
    return lines.join('\n');
  }
}

export const creditRiskModel = new RandomForestCreditModel();

export type DocumentMlCategory =
  | 'Aadhaar Demo Document'
  | 'PAN Demo Document'
  | 'Address Proof'
  | 'Income Proof'
  | 'Bank Statement'
  | 'Employment Proof'
  | 'Student ID'
  | 'Admission or Fee Document'
  | 'Screenshot / Unrelated Content';

export interface DocumentMlPrediction {
  predictedCategory: DocumentMlCategory | 'Blank or Unreadable Document' | 'Other / Uncertain Document';
  confidence: number;
  margin: number;
  probabilities: Record<DocumentMlCategory, number>;
  matchedKeywords: string[];
  structuralSignals: string[];
  isScreenshotOrUnrelated: boolean;
  isReadable: boolean;
  reason: string;
}

const DOC_ML_CATEGORIES: DocumentMlCategory[] = [
  'Aadhaar Demo Document',
  'PAN Demo Document',
  'Address Proof',
  'Income Proof',
  'Bank Statement',
  'Employment Proof',
  'Student ID',
  'Admission or Fee Document',
  'Screenshot / Unrelated Content',
];

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'this',
  'that',
  'from',
  'are',
  'was',
  'were',
  'will',
  'have',
  'has',
  'not',
  'only',
  'demo',
  'synthetic',
  'sample',
  'document',
  'fintrust',
  'holder',
  'date',
  'name',
  'generated',
  'timestamp',
  'notice',
  'placeholder',
  'hackathon',
  'verification',
  'testing',
  'contains',
  'real',
  'credentials',
]);

const DOCUMENT_TRAINING_CORPUS: Array<{ category: DocumentMlCategory; text: string }> = [
  // Aadhaar Demo Document
  {
    category: 'Aadhaar Demo Document',
    text: 'aadhaar demo identity document uidai style synthetic demo aadhaar record demo-aad-4821-9012 unique identification authority india 12 digit dob gender address did anchor government identity',
  },
  {
    category: 'Aadhaar Demo Document',
    text: 'government of india unique identification authority uidai aadhaar card enrolment vid virtual id 4821 9012 3344 resident address date of birth male female',
  },
  {
    category: 'Aadhaar Demo Document',
    text: 'aadhaar demo card resident identity proof 12-digit number vid mobile linked biometric kyc uidai bengaluru karnataka',
  },
  // PAN Demo Document
  {
    category: 'PAN Demo Document',
    text: 'income tax department pan demo card permanent account number demop1234f individual taxpayer father name date of birth did anchor tax card',
  },
  {
    category: 'PAN Demo Document',
    text: 'income tax department govt of india permanent account number pan card abcde1234f signature taxpayer id',
  },
  {
    category: 'PAN Demo Document',
    text: 'pan verification card permanent account number tax identification demop9876k father name',
  },
  // Address Proof
  {
    category: 'Address Proof',
    text: 'synthetic utility bill address proof residential electricity address statement consumer id meter reading billing period service address kilowatt hours domicile residence certificate',
  },
  {
    category: 'Address Proof',
    text: 'bescom electricity bill water utility broadband telephone gas bill consumer number service address pin code 560038 indiranagar residential proof',
  },
  {
    category: 'Address Proof',
    text: 'rental lease agreement residential address proof landlord tenant premises municipality property tax water bill',
  },
  // Income Proof
  {
    category: 'Income Proof',
    text: 'synthetic income proof salary slip monthly earnings payslip pay period gross monthly salary net take-home basic pay hra dearness allowance pf epf tds deductions inr',
  },
  {
    category: 'Income Proof',
    text: 'monthly payslip salary statement employee earnings deductions gross pay net salary provident fund professional tax bank transfer',
  },
  {
    category: 'Income Proof',
    text: 'income tax return itr acknowledgement form 16 assessment year total gross income taxable income guardian annual earnings',
  },
  // Bank Statement
  {
    category: 'Bank Statement',
    text: 'synthetic 3-month bank statement account transaction statement account no closing balance opening balance monthly credits salary credit rent debit utilities withdrawal deposit ifsc micr',
  },
  {
    category: 'Bank Statement',
    text: 'bank account statement savings checking ledger balance transaction date particulars debit credit neft imps upi rtgs branch ifsc code statement period',
  },
  {
    category: 'Bank Statement',
    text: 'cash flow bank passbook three month transactions closing balance average monthly balance credits debits',
  },
  // Employment Proof
  {
    category: 'Employment Proof',
    text: 'synthetic employment business proof certificate hr employment designation verification letter employee proprietor active full-time tenure years registered entity',
  },
  {
    category: 'Employment Proof',
    text: 'offer letter employment confirmation certificate human resources designation department joining date full time salaried',
  },
  {
    category: 'Employment Proof',
    text: 'business registration certificate sole proprietorship udyam msme gstin shop establishment freelance practice certificate trade license',
  },
  // Student ID
  {
    category: 'Student ID',
    text: 'synthetic university student id card national institute of technology roll no program b.tech computer science valid thru campus student identity card',
  },
  {
    category: 'Student ID',
    text: 'college university student identity card enrollment number roll number degree course academic batch library barcode valid upto',
  },
  {
    category: 'Student ID',
    text: 'institute of technology student pass id card department computer engineering semester registrar',
  },
  // Admission or Fee Document
  {
    category: 'Admission or Fee Document',
    text: 'synthetic admission academic fee document university admission tuition fee schedule admission ref annual tuition lab fee academic year',
  },
  {
    category: 'Admission or Fee Document',
    text: 'provisional admission letter bonafide certificate fee structure receipt tuition fees hostel fee examination fee semester university dean',
  },
  {
    category: 'Admission or Fee Document',
    text: 'college fee schedule demand notice academic year 2026-27 course fee installment educational loan',
  },
  // Screenshot / Unrelated Content
  {
    category: 'Screenshot / Unrelated Content',
    text: 'http localhost 3000 dashboard overview sign out chrome safari browser tab bookmarks settings battery wifi notification bar chat whatsapp instagram',
  },
  {
    category: 'Screenshot / Unrelated Content',
    text: 'window react component console error screenshot desktop capture wallpaper file explorer folder recycle bin terminal bash command',
  },
  {
    category: 'Screenshot / Unrelated Content',
    text: 'hello good morning how are you reply send message emoji like comment share subscribe video meme photo scenery food',
  },
];

function extractDocumentTokensAndFeatures(text: string): {
  tokens: string[];
  structuralSignals: string[];
  screenshotHits: number;
  strongCategoryHints: Partial<Record<DocumentMlCategory, number>>;
} {
  const lower = text.toLowerCase();
  const words = lower
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));

  const tokens: string[] = [...words];
  for (let i = 0; i < words.length - 1; i++) {
    tokens.push(`${words[i]}_${words[i + 1]}`);
  }

  const structuralSignals: string[] = [];
  const strongCategoryHints: Partial<Record<DocumentMlCategory, number>> = {};
  let screenshotHits = 0;

  if (/\b(?:demo-aad-[\d-]+|\d{4}[\s-]\d{4}[\s-]\d{4})\b/i.test(text) || /\b(aadhaar|uidai)\b/i.test(text)) {
    tokens.push('__feat_aadhaar__');
    structuralSignals.push('Aadhaar/UIDAI identifier pattern');
    strongCategoryHints['Aadhaar Demo Document'] = (strongCategoryHints['Aadhaar Demo Document'] || 0) + 1;
  }

  if (/\b(?:demop\d{4}[a-z]|[a-z]{5}\d{4}[a-z])\b/i.test(text) || /\b(permanent account number|income tax department)\b/i.test(text)) {
    tokens.push('__feat_pan__');
    structuralSignals.push('PAN / Income Tax pattern');
    strongCategoryHints['PAN Demo Document'] = (strongCategoryHints['PAN Demo Document'] || 0) + 1;
  }

  if (/\b(utility bill|electricity|consumer id|meter|billing period|service address|indiranagar|rental agreement|lease agreement|water bill)\b/i.test(text)) {
    tokens.push('__feat_address__');
    structuralSignals.push('Residential address / utility billing markers');
    strongCategoryHints['Address Proof'] = (strongCategoryHints['Address Proof'] || 0) + 1;
  }

  if (/\b(salary slip|payslip|gross monthly salary|net take-home|net pay|basic pay|hra|pf|epf|tds|form 16|monthly earnings)\b/i.test(text)) {
    tokens.push('__feat_income__');
    structuralSignals.push('Payroll / earnings & deductions markers');
    strongCategoryHints['Income Proof'] = (strongCategoryHints['Income Proof'] || 0) + 1;
  }

  if (/\b(bank statement|closing balance|opening balance|transaction statement|account no|ifsc|micr|neft|imps|salary credit|rent debit)\b/i.test(text)) {
    tokens.push('__feat_bank__');
    structuralSignals.push('Bank ledger / transaction balance markers');
    strongCategoryHints['Bank Statement'] = (strongCategoryHints['Bank Statement'] || 0) + 1;
  }

  if (/\b(employment|designation|employer|hr employment|proprietor|business registration|udyam|gstin|tenure|full-time|offer letter)\b/i.test(text)) {
    tokens.push('__feat_employment__');
    structuralSignals.push('Employment / business verification markers');
    strongCategoryHints['Employment Proof'] = (strongCategoryHints['Employment Proof'] || 0) + 1;
  }

  if (/\b(student id|roll no|enrollment|b\.tech|m\.tech|valid thru|university student)\b/i.test(text)) {
    tokens.push('__feat_student_id__');
    structuralSignals.push('Student ID / roll number markers');
    strongCategoryHints['Student ID'] = (strongCategoryHints['Student ID'] || 0) + 1;
  }

  if (/\b(admission|tuition|fee schedule|fee structure|academic year|semester fee|bonafide|admission ref)\b/i.test(text)) {
    tokens.push('__feat_fee_doc__');
    structuralSignals.push('Academic admission / tuition fee markers');
    strongCategoryHints['Admission or Fee Document'] = (strongCategoryHints['Admission or Fee Document'] || 0) + 1;
  }

  const uiMatches = lower.match(/\b(localhost|http|https|chrome|safari|whatsapp|instagram|youtube|screenshot|battery|bookmarks|console|webpack|sign out|nav|sidebar|terminal)\b/g);
  if (uiMatches && uiMatches.length > 0) {
    screenshotHits = uiMatches.length;
    tokens.push('__feat_screenshot_ui__');
    if (uiMatches.length >= 2) {
      tokens.push('__feat_screenshot_ui__');
    }
    structuralSignals.push(`UI/browser screenshot tokens (${uiMatches.slice(0, 3).join(', ')})`);
    strongCategoryHints['Screenshot / Unrelated Content'] =
      (strongCategoryHints['Screenshot / Unrelated Content'] || 0) + uiMatches.length;
  }

  return { tokens, structuralSignals, screenshotHits, strongCategoryHints };
}

class DocumentVerificationMlModel {
  private readonly vocab = new Set<string>();
  private readonly tokenCounts = new Map<DocumentMlCategory, Map<string, number>>();
  private readonly totalTokensPerClass = new Map<DocumentMlCategory, number>();
  private readonly alpha = 0.6;

  constructor() {
    for (const cat of DOC_ML_CATEGORIES) {
      this.tokenCounts.set(cat, new Map());
      this.totalTokensPerClass.set(cat, 0);
    }

    for (const sample of DOCUMENT_TRAINING_CORPUS) {
      const { tokens } = extractDocumentTokensAndFeatures(sample.text);
      const counts = this.tokenCounts.get(sample.category)!;
      for (const tok of tokens) {
        this.vocab.add(tok);
        counts.set(tok, (counts.get(tok) || 0) + 1);
        this.totalTokensPerClass.set(sample.category, (this.totalTokensPerClass.get(sample.category) || 0) + 1);
      }
    }
  }

  public classifyText(params: {
    extractedText: string;
    ocrMeanConfidence?: number; // 0..100 when OCR ran on raster/image
    isImage: boolean;
    imageStats?: { width: number; height: number; meanStdDev: number };
  }): DocumentMlPrediction {
    const cleanText = params.extractedText.replace(/\s+/g, ' ').trim();
    const alnumChars = cleanText.replace(/[^a-zA-Z0-9]/g, '').length;
    const words = cleanText
      .split(/\s+/)
      .map((w) => w.replace(/[^a-zA-Z0-9-]/g, ''))
      .filter((w) => w.length >= 2);
    const meaningfulWords = words.filter((w) => /[a-zA-Z]{2,}/.test(w) || /\d{3,}/.test(w));

    const { tokens, structuralSignals, screenshotHits, strongCategoryHints } =
      extractDocumentTokensAndFeatures(cleanText);

    const zeroProbs = {} as Record<DocumentMlCategory, number>;
    for (const cat of DOC_ML_CATEGORIES) zeroProbs[cat] = 0;

    // 1. Check readability first (do NOT pretend unreadable/blank files are verified)
    if (alnumChars < 12 || meaningfulWords.length < 3) {
      // If it's a sharp, rich raster image/screenshot with almost zero text (e.g. photo, wallpaper, icon, meme without words)
      if (
        params.isImage &&
        params.imageStats &&
        params.imageStats.width >= 200 &&
        params.imageStats.height >= 200 &&
        params.imageStats.meanStdDev >= 22 &&
        alnumChars <= 8
      ) {
        return {
          predictedCategory: 'Screenshot / Unrelated Content',
          confidence: 0.84,
          margin: 0.7,
          probabilities: { ...zeroProbs, 'Screenshot / Unrelated Content': 0.84 },
          matchedKeywords: [],
          structuralSignals: ['High visual pixel variance with no readable KYC/financial document text'],
          isScreenshotOrUnrelated: true,
          isReadable: true,
          reason:
            'Image appears to be an unrelated photo or non-document graphic containing no verifiable document text or fields.',
        };
      }

      return {
        predictedCategory: 'Blank or Unreadable Document',
        confidence: 0.94,
        margin: 0.9,
        probabilities: zeroProbs,
        matchedKeywords: [],
        structuralSignals: ['Insufficient readable text extracted by local OCR'],
        isScreenshotOrUnrelated: false,
        isReadable: false,
        reason: `Extracted only ${alnumChars} alphanumeric character(s) and ${meaningfulWords.length} recognizable word(s); document is unreadable, blurry, or blank.`,
      };
    }

    // Reject garbled low-confidence OCR garbage without strong structured domain hints
    const hasAnyStrongDomainHint = Object.entries(strongCategoryHints).some(
      ([k, v]) => k !== 'Screenshot / Unrelated Content' && (v || 0) > 0
    );
    if (
      typeof params.ocrMeanConfidence === 'number' &&
      params.ocrMeanConfidence > 0 &&
      params.ocrMeanConfidence < 32 &&
      !hasAnyStrongDomainHint
    ) {
      return {
        predictedCategory: 'Blank or Unreadable Document',
        confidence: 0.88,
        margin: 0.8,
        probabilities: zeroProbs,
        matchedKeywords: [],
        structuralSignals: [`Low Tesseract OCR confidence (${Math.round(params.ocrMeanConfidence)}%)`],
        isScreenshotOrUnrelated: false,
        isReadable: false,
        reason: `OCR text extraction quality is too low (${Math.round(params.ocrMeanConfidence)}% word confidence) and no clear document structure could be recognized.`,
      };
    }

    // 2. Run Multinomial Naive Bayes inference over extracted content tokens
    const vocabSize = Math.max(1, this.vocab.size);
    const logScores = new Map<DocumentMlCategory, number>();
    const matchedKeywords = new Set<string>();

    for (const tok of tokens) {
      if (this.vocab.has(tok) && !tok.startsWith('__feat_')) {
        matchedKeywords.add(tok.replace(/_/g, ' '));
      }
    }

    for (const cat of DOC_ML_CATEGORIES) {
      const counts = this.tokenCounts.get(cat)!;
      const denom = (this.totalTokensPerClass.get(cat) || 0) + this.alpha * vocabSize;
      let logP = 0;
      for (const tok of tokens) {
        const c = counts.get(tok) || 0;
        logP += Math.log((c + this.alpha) / denom);
      }
      // Ensemble structural boost from domain regex/marker hints
      const hintCount = strongCategoryHints[cat] || 0;
      if (hintCount > 0) {
        logP += hintCount * 3.2;
      }
      logScores.set(cat, logP);
    }

    // Softmax normalization with gentle temperature scaling
    const maxLog = Math.max(...logScores.values());
    const temp = Math.max(1.5, Math.min(4.5, tokens.length / 8));
    let sumExp = 0;
    const rawExp = new Map<DocumentMlCategory, number>();
    for (const cat of DOC_ML_CATEGORIES) {
      const v = Math.exp((logScores.get(cat)! - maxLog) / temp);
      rawExp.set(cat, v);
      sumExp += v;
    }

    const probabilities = {} as Record<DocumentMlCategory, number>;
    const ranked: Array<{ category: DocumentMlCategory; prob: number }> = [];
    for (const cat of DOC_ML_CATEGORIES) {
      const p = Number(((rawExp.get(cat)! / sumExp) || 0).toFixed(4));
      probabilities[cat] = p;
      ranked.push({ category: cat, prob: p });
    }
    ranked.sort((a, b) => b.prob - a.prob);

    const top = ranked[0];
    const second = ranked[1] || { category: top.category, prob: 0 };
    const margin = Number((top.prob - second.prob).toFixed(4));

    // Blend Naive Bayes posterior with OCR clarity factor and structural match strength
    const ocrQualityFactor =
      typeof params.ocrMeanConfidence === 'number' && params.ocrMeanConfidence > 0
        ? Math.min(1, Math.max(0.55, params.ocrMeanConfidence / 85))
        : 1;
    const hintSupport = strongCategoryHints[top.category] || 0;
    let calibratedConfidence = top.prob * ocrQualityFactor;
    if (hintSupport > 0 && margin >= 0.12) {
      calibratedConfidence = Math.min(0.99, Math.max(calibratedConfidence, 0.78 + Math.min(0.18, margin * 0.25)));
    }
    calibratedConfidence = Number(Math.min(0.99, Math.max(0.05, calibratedConfidence)).toFixed(4));

    // Check explicit unrelated screenshot condition
    if (
      top.category === 'Screenshot / Unrelated Content' ||
      (screenshotHits >= 2 && !hasAnyStrongDomainHint)
    ) {
      return {
        predictedCategory: 'Screenshot / Unrelated Content',
        confidence: Math.max(calibratedConfidence, 0.82),
        margin,
        probabilities,
        matchedKeywords: Array.from(matchedKeywords).slice(0, 8),
        structuralSignals,
        isScreenshotOrUnrelated: true,
        isReadable: true,
        reason: `Detected UI/browser/non-document content (${structuralSignals.join('; ') || 'no financial or KYC fields'}).`,
      };
    }

    // If zero vocabulary words matched AND no structural domain hints -> uncertain/unrelated
    if (matchedKeywords.size === 0 && !hasAnyStrongDomainHint) {
      return {
        predictedCategory: 'Other / Uncertain Document',
        confidence: Number(Math.min(0.45, calibratedConfidence).toFixed(4)),
        margin,
        probabilities,
        matchedKeywords: [],
        structuralSignals: ['No domain-specific KYC or financial tokens matched'],
        isScreenshotOrUnrelated: false,
        isReadable: true,
        reason: `Extracted text (${meaningfulWords.length} words) did not match known KYC, salary, bank, or academic document patterns.`,
      };
    }

    return {
      predictedCategory: top.category,
      confidence: calibratedConfidence,
      margin,
      probabilities,
      matchedKeywords: Array.from(matchedKeywords).slice(0, 10),
      structuralSignals,
      isScreenshotOrUnrelated: false,
      isReadable: true,
      reason: `ML text + structural classifier identified "${top.category}" (${Math.round(
        calibratedConfidence * 100
      )}% confidence) from content signals: ${
        structuralSignals.length > 0
          ? structuralSignals.join(', ')
          : Array.from(matchedKeywords).slice(0, 5).join(', ')
      }.`,
    };
  }
}

export const documentClassifierModel = new DocumentVerificationMlModel();

