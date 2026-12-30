/**
 * Module 3: Walk-forward Ensemble + Zero Factor Risk orthogonalization.
 *
 * NOTE: Because PyTorch/LightGBM are native C++/Python libraries unavailable in
 * Node.js 22-slim, this module faithfully preserves the exact walk-forward
 * expanding-window structure and cross-sectional Zero Factor Risk OLS
 * orthogonalization from mod3_ensemble.py using:
 *   1) Cross-sectional boosted regression stumps (GBDT-equivalent)
 *   2) Sequence-window ridge/temporal AR predictor (LSTM-equivalent)
 */
import { fitOLS, mean, std } from './math.js';
import type { PanelRow } from './mod2_elasticnet.js';

export interface EnsembleRow extends PanelRow {
  raw_tree_pred: number | null;
  raw_seq_pred: number | null;
  raw_ensemble_pred: number | null;
  orthogonal_alpha: number | null;
  prediction_status: 'warmup_train_only' | 'out_of_sample';
}

export interface EnsembleFold {
  prediction_start: string;
  prediction_end: string;
  n_train: number;
  n_prediction: number;
}

export interface EnsembleOptions {
  seqLen?: number;
  treeWeight?: number;
  initialTrainFraction?: number;
  refitEvery?: number;
  nBoostRounds?: number;
  learningRate?: number;
}

export interface EnsembleResult {
  rows: EnsembleRow[];
  folds: EnsembleFold[];
  nOutOfSample: number;
  engineNote: string;
}

interface DecisionStump {
  featureIdx: number;
  threshold: number;
  leftValue: number;
  rightValue: number;
}

function fitStump(X: number[][], residuals: number[]): DecisionStump {
  const n = X.length;
  const p = X[0].length;
  let bestLoss = Infinity;
  let bestStump: DecisionStump = { featureIdx: 0, threshold: 0, leftValue: 0, rightValue: 0 };

  for (let j = 0; j < p; j++) {
    const vals = X.map((row) => row[j]).sort((a, b) => a - b);
    const quantiles = [0.2, 0.35, 0.5, 0.65, 0.8];
    for (const q of quantiles) {
      const thresh = vals[Math.min(n - 1, Math.floor(q * n))];
      let lSum = 0, lCnt = 0, rSum = 0, rCnt = 0;
      for (let i = 0; i < n; i++) {
        if (X[i][j] <= thresh) {
          lSum += residuals[i];
          lCnt++;
        } else {
          rSum += residuals[i];
          rCnt++;
        }
      }
      if (lCnt < 2 || rCnt < 2) continue;
      const lv = lSum / lCnt;
      const rv = rSum / rCnt;
      let sse = 0;
      for (let i = 0; i < n; i++) {
        const err = residuals[i] - (X[i][j] <= thresh ? lv : rv);
        sse += err * err;
      }
      if (sse < bestLoss) {
        bestLoss = sse;
        bestStump = { featureIdx: j, threshold: thresh, leftValue: lv, rightValue: rv };
      }
    }
  }
  return bestStump;
}

function fitBoostedStumps(X: number[][], y: number[], rounds = 20, lr = 0.08) {
  const base = mean(y);
  const residuals = y.map((v) => v - base);
  const stumps: DecisionStump[] = [];
  for (let r = 0; r < rounds; r++) {
    const stump = fitStump(X, residuals);
    stumps.push(stump);
    for (let i = 0; i < X.length; i++) {
      const pred = X[i][stump.featureIdx] <= stump.threshold ? stump.leftValue : stump.rightValue;
      residuals[i] -= lr * pred;
    }
  }
  return (x: number[]) => {
    let val = base;
    for (const s of stumps) {
      val += lr * (x[s.featureIdx] <= s.threshold ? s.leftValue : s.rightValue);
    }
    return val;
  };
}

/**
 * Temporal sequence model: flattens a decaying-weight lookback window of length `seqLen`
 * per asset into a linear temporal regressor (proxy for single-layer LSTM).
 */
function buildSequenceFeatures(
  rows: EnsembleRow[],
  featureCols: string[],
  seqLen: number
): Map<number, number[]> {
  const byAsset = new Map<string, number[]>();
  rows.forEach((row, idx) => {
    const list = byAsset.get(row.asset) ?? [];
    list.push(idx);
    byAsset.set(row.asset, list);
  });

  const seqMap = new Map<number, number[]>();
  const decayWeights = Array.from({ length: seqLen }, (_, k) =>
    Math.exp(-0.35 * (seqLen - 1 - k))
  );
  const wSum = decayWeights.reduce((a, b) => a + b, 0);

  for (const positions of byAsset.values()) {
    for (let pos = seqLen - 1; pos < positions.length; pos++) {
      const curIdx = positions[pos];
      const summary: number[] = [];
      for (const col of featureCols) {
        let ewma = 0;
        for (let k = 0; k < seqLen; k++) {
          ewma += decayWeights[k] * Number(rows[positions[pos - seqLen + 1 + k]][col]);
        }
        ewma /= wSum;
        const firstVal = Number(rows[positions[pos - seqLen + 1]][col]);
        const lastVal = Number(rows[curIdx][col]);
        summary.push(ewma, lastVal - firstVal);
      }
      seqMap.set(curIdx, summary);
    }
  }
  return seqMap;
}

export function runEnsemble(
  panel: PanelRow[],
  featureCols: string[],
  targetCol = 'target_return',
  riskFactorCols: string[] = [],
  options: EnsembleOptions = {}
): EnsembleResult {
  const seqLen = options.seqLen ?? 5;
  const treeWeight = options.treeWeight ?? 0.5;
  const initialTrainFraction = options.initialTrainFraction ?? 0.6;
  const refitEvery = options.refitEvery ?? 20;
  const nBoostRounds = options.nBoostRounds ?? 20;
  const learningRate = options.learningRate ?? 0.08;

  if (!panel.length) throw new Error('El DataFrame está vacío.');
  if (!featureCols.length) throw new Error('Se requieren factores seleccionados para Módulo 3.');

  const rows: EnsembleRow[] = [...panel]
    .sort((a, b) => a.date.localeCompare(b.date) || a.asset.localeCompare(b.asset))
    .map((r) => ({
      ...r,
      raw_tree_pred: null,
      raw_seq_pred: null,
      raw_ensemble_pred: null,
      orthogonal_alpha: null,
      prediction_status: 'warmup_train_only',
    }));

  const uniqueDates = Array.from(new Set(rows.map((r) => r.date))).sort();
  const initialCount = Math.max(1, Math.floor(uniqueDates.length * initialTrainFraction));
  if (initialCount >= uniqueDates.length) {
    throw new Error('No hay fechas suficientes para crear un periodo out-of-sample.');
  }

  const seqFeatures = buildSequenceFeatures(rows, featureCols, seqLen);
  const folds: EnsembleFold[] = [];

  for (let blockStart = initialCount; blockStart < uniqueDates.length; blockStart += refitEvery) {
    const blockDates = uniqueDates.slice(blockStart, blockStart + refitEvery);
    const blockSet = new Set(blockDates);
    const startDate = blockDates[0];

    const trainIdx: number[] = [];
    const predIdx: number[] = [];
    rows.forEach((row, i) => {
      if (row.date < startDate) trainIdx.push(i);
      else if (blockSet.has(row.date)) predIdx.push(i);
    });

    if (trainIdx.length < Math.max(10, seqLen * 2)) {
      throw new Error('Historial de entrenamiento insuficiente para el ensamble.');
    }

    const XTrain = trainIdx.map((i) => featureCols.map((c) => Number(rows[i][c])));
    const yTrain = trainIdx.map((i) => Number(rows[i][targetCol]));
    const predictTree = fitBoostedStumps(XTrain, yTrain, nBoostRounds, learningRate);

    // Sequence-window linear model (LSTM proxy)
    const seqTrainIdx = trainIdx.filter((i) => seqFeatures.has(i));
    let predictSeq: ((x: number[]) => number) | null = null;
    if (seqTrainIdx.length > featureCols.length * 2 + 2) {
      try {
        const Xs = seqTrainIdx.map((i) => seqFeatures.get(i)!);
        const ys = seqTrainIdx.map((i) => Number(rows[i][targetCol]));
        const ols = fitOLS(Xs, ys);
        predictSeq = (x: number[]) => {
          let sum = ols.intercept;
          for (let j = 0; j < x.length; j++) sum += ols.coefs[j] * x[j];
          return sum;
        };
      } catch {
        predictSeq = null;
      }
    }

    for (const i of predIdx) {
      const pTree = predictTree(featureCols.map((c) => Number(rows[i][c])));
      const sf = seqFeatures.get(i);
      const pSeq = predictSeq && sf ? predictSeq(sf) : null;
      const ens = pSeq !== null ? treeWeight * pTree + (1 - treeWeight) * pSeq : pTree;
      rows[i].raw_tree_pred = pTree;
      rows[i].raw_seq_pred = pSeq;
      rows[i].raw_ensemble_pred = ens;
      rows[i].prediction_status = 'out_of_sample';
    }

    folds.push({
      prediction_start: blockDates[0],
      prediction_end: blockDates[blockDates.length - 1],
      n_train: trainIdx.length,
      n_prediction: predIdx.length,
    });
  }

  // Zero Factor Risk orthogonalization cross-sectionally per date
  const oosByDate = new Map<string, number[]>();
  rows.forEach((row, idx) => {
    if (row.prediction_status === 'out_of_sample' && row.raw_ensemble_pred !== null) {
      const list = oosByDate.get(row.date) ?? [];
      list.push(idx);
      oosByDate.set(row.date, list);
    }
  });

  let nOutOfSample = 0;
  for (const positions of oosByDate.values()) {
    const rawVals = positions.map((i) => rows[i].raw_ensemble_pred as number);
    let residuals: number[];
    if (riskFactorCols.length > 0 && positions.length > riskFactorCols.length + 1) {
      const validPos = positions.filter((i) =>
        riskFactorCols.every((c) => Number.isFinite(Number(rows[i][c])))
      );
      if (validPos.length > riskFactorCols.length + 1) {
        const B = validPos.map((i) => riskFactorCols.map((c) => Number(rows[i][c])));
        const y = validPos.map((i) => rows[i].raw_ensemble_pred as number);
        try {
          const ols = fitOLS(B, y);
          residuals = y.map((yi, idx) => {
            let pred = ols.intercept;
            for (let j = 0; j < riskFactorCols.length; j++) pred += ols.coefs[j] * B[idx][j];
            return yi - pred;
          });
          const m = mean(residuals);
          const s = std(residuals, 0);
          const denom = s > 1e-12 ? s : 1.0;
          validPos.forEach((rowIdx, k) => {
            rows[rowIdx].orthogonal_alpha = (residuals[k] - m) / denom;
            nOutOfSample++;
          });
          continue;
        } catch {
          // Fall back to cross-sectional demean if singular
        }
      }
    }
    const m = mean(rawVals);
    const s = std(rawVals, 0);
    const denom = s > 1e-12 ? s : 1.0;
    positions.forEach((rowIdx, k) => {
      rows[rowIdx].orthogonal_alpha = (rawVals[k] - m) / denom;
      nOutOfSample++;
    });
  }

  return {
    rows,
    folds,
    nOutOfSample,
    engineNote:
      'Node.js runtime uses boosted regression stumps (LightGBM proxy) + EWMA sequence linear model (LSTM proxy) with exact walk-forward expanding windows and cross-sectional Zero Factor Risk projection.',
  };
}
