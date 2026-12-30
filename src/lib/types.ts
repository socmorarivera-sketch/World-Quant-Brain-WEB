export type ViewTab = 'pipeline' | 'alphas' | 'memory' | 'meta' | 'brain';

export type AlphaStatus =
  | 'GENERATED'
  | 'EXPORTED'
  | 'SIMULATED'
  | 'CERTIFIED'
  | 'REJECTED'
  | 'RETIRED';

export interface BrainCheckItem {
  name: string;
  result: string;
  limit?: number | null;
  value?: number | null;
}

export interface PnlSeriesRecord {
  alpha_id: string;
  dates: string[];
  values: number[];
}

export interface CorrelationMatrixResult {
  alphaIds: string[];
  labels: string[];
  matrix: (number | null)[][];
  maxPair: { a: string; b: string; corr: number } | null;
}

export interface WorkspaceSummary {
  alphaCount: number;
  brainEvaluationCount: number;
  marketEvaluationCount: number;
  eventCount: number;
  pnlSeriesCount: number;
  statusCounts: Record<AlphaStatus, number>;
  brainCredentialsConfigured: boolean;
  hasPipelineRun: boolean;
  lastPipelineStatus: string | null;
}

export interface PipelineOutput {
  status: 'COMPLETED' | 'HALTED_AT_M4';
  haltReason?: string;
  moduleOrder: string[];
  elapsedMs: number;
  m1: {
    points: {
      date: string;
      close: number;
      returns: number | null;
      transition_var: number | null;
      regime_prob: number | null;
      prediction_status: string;
    }[];
    finalGamma: number;
    finalThreshold: number;
    lookback: number;
    initialTrainSize: number;
    nOutOfSample: number;
  };
  m2: {
    selectedFeatures: string[];
    featureWeights: Record<string, number>;
    bestAlpha: number;
    bestCvMse: number;
    l1Ratio: number;
    trainingRows: number;
  };
  m3: {
    folds: { prediction_start: string; prediction_end: string; n_train: number; n_prediction: number }[];
    nOutOfSample: number;
    engineNote: string;
  };
  m4: {
    lambdaMean: number;
    standardError: number;
    tStat: number;
    tThreshold: number;
    nPeriods: number;
    isCertified: boolean;
    periodSlopes: { date: string; gamma_1: number; n_assets: number }[];
    certifiedAlphaByAsset: Record<string, number>;
  };
  m5: {
    assets: string[];
    shrinkageIntensity: number;
    covariance: number[][];
    betas: Record<string, number>;
    residualVariances: Record<string, number>;
    nObservations: number;
    usedMarketProxy: boolean;
  };
  m6: {
    assets: string[];
    weights: Record<string, number>;
    weightStd: Record<string, number>;
    expectedReturn: number;
    expectedVolatility: number;
    numSimulations: number;
    degreesOfFreedom: number;
    riskAversion: number;
  } | null;
}

export interface AlphaRecord {
  alpha_id: string;
  expression: string;
  expression_hash?: string;
  config: Record<string, unknown>;
  parent_id: string | null;
  operation: string;
  version: number;
  status: AlphaStatus;
  checks?: BrainCheckItem[];
  brain_alpha_id?: string | null;
  created_at: string;
}

export interface AlphaEventRecord {
  event_id: number;
  alpha_id: string;
  old_status: AlphaStatus;
  new_status: AlphaStatus;
  evidence: Record<string, unknown>;
  created_at: string;
}

export interface EvaluationRecord {
  evaluation_id: string;
  alpha_id: string;
  expression?: string;
  source: 'MARKET' | 'BRAIN';
  observed_at: string;
  metrics: Record<string, number>;
  context: Record<string, unknown>;
}

export interface GroupSummaryRow {
  group: string;
  n_alphas: number;
  n_evaluations: number;
  mean_score: number;
  ci95_lower: number | null;
  ci95_upper: number | null;
  decision: string;
}

export interface AlphaScoreRow {
  alpha_id: string;
  family: string;
  factor: string;
  transformations: string[];
  expression: string;
  n_evaluations: number;
  mean_score: number;
  ci95_lower: number | null;
  ci95_upper: number | null;
  decision: string;
}

export interface MetaLearnerResult {
  source: 'MARKET' | 'BRAIN';
  metric_profile: Record<string, { weight: number; direction: 'max' | 'min' }>;
  n_alphas: number;
  n_evaluations: number;
  cohorts: {
    context: Record<string, unknown>;
    n_alphas: number;
    alpha_scores: AlphaScoreRow[];
    groups: {
      family: GroupSummaryRow[];
      factor: GroupSummaryRow[];
      transformation: GroupSummaryRow[];
    };
    recommendations: { dimension: string; target: string; action: string; reason: string }[];
  }[];
  alpha_scores: AlphaScoreRow[];
  groups: {
    family: GroupSummaryRow[];
    factor: GroupSummaryRow[];
    transformation: GroupSummaryRow[];
  };
  message?: string;
}
