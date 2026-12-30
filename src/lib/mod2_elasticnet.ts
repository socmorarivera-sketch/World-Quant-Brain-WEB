/**
 * Module 2: Elastic Net Feature Selector with fixed rho = 0.5 and
 * Date-Grouped expanding TimeSeriesSplit CV.
 * Direct TypeScript port of mod2_elasticnet.py.
 */
import { logspace, mean, std } from './math.js';

export interface PanelRow {
  date: string;
  asset: string;
  target_return: number;
  regime_prob?: number | null;
  [key: string]: string | number | null | undefined;
}

export interface ElasticNetOptions {
  cv?: number;
  l1Ratio?: number;
  alphas?: number[];
  maxIter?: number;
}

export interface ElasticNetResult {
  data: PanelRow[];
  selectedFeatures: string[];
  featureWeights: Record<string, number>;
  bestAlpha: number;
  bestCvMse: number;
  l1Ratio: number;
  trainingRows: number;
}

const IDENTIFIER_COLUMNS = new Set([
  'date', 'datetime', 'timestamp', 'asset', 'ticker', 'symbol',
  'sid', 'permno', 'security_id', 'close',
]);

function softThreshold(z: number, gamma: number): number {
  if (z > gamma) return z - gamma;
  if (z < -gamma) return z + gamma;
  return 0;
}

function fitStandardScaler(X: number[][]): { means: number[]; stds: number[] } {
  const n = X.length;
  const p = X[0].length;
  const means = new Array<number>(p).fill(0);
  const stds = new Array<number>(p).fill(1);
  for (let j = 0; j < p; j++) {
    const col = new Array<number>(n);
    for (let i = 0; i < n; i++) col[i] = X[i][j];
    means[j] = mean(col);
    const s = std(col, 0);
    stds[j] = s > 1e-12 ? s : 1.0;
  }
  return { means, stds };
}

function transformScaler(X: number[][], scaler: { means: number[]; stds: number[] }): number[][] {
  return X.map((row) => row.map((v, j) => (v - scaler.means[j]) / scaler.stds[j]));
}

/**
 * Coordinate descent ElasticNet matching scikit-learn's objective:
 * (1 / (2n)) ||y - Xw - b||^2 + alpha * rho * ||w||_1 + 0.5 * alpha * (1 - rho) * ||w||_2^2
 */
function fitElasticNetCD(
  X: number[][],
  y: number[],
  alpha: number,
  l1Ratio: number,
  maxIter = 400
): { intercept: number; coefs: number[] } {
  const n = X.length;
  const p = X[0].length;
  const yMean = mean(y);
  const yc = y.map((v) => v - yMean);
  const w = new Array<number>(p).fill(0);
  const residual = [...yc];
  const l1 = alpha * l1Ratio;
  const l2 = alpha * (1 - l1Ratio);

  const colNormSq = new Array<number>(p).fill(0);
  for (let j = 0; j < p; j++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += X[i][j] * X[i][j];
    colNormSq[j] = s / n;
  }

  for (let iter = 0; iter < maxIter; iter++) {
    let maxChange = 0;
    for (let j = 0; j < p; j++) {
      const oldW = w[j];
      let rhoJ = 0;
      for (let i = 0; i < n; i++) {
        rhoJ += X[i][j] * (residual[i] + oldW * X[i][j]);
      }
      rhoJ /= n;
      const denom = colNormSq[j] + l2;
      const newW = denom > 1e-12 ? softThreshold(rhoJ, l1) / denom : 0;
      const diff = newW - oldW;
      if (Math.abs(diff) > 1e-12) {
        w[j] = newW;
        for (let i = 0; i < n; i++) residual[i] -= diff * X[i][j];
        if (Math.abs(diff) > maxChange) maxChange = Math.abs(diff);
      }
    }
    if (maxChange < 1e-5) break;
  }

  return { intercept: yMean, coefs: w };
}

export function runElasticNet(
  panel: PanelRow[],
  featureCols: string[],
  targetCol = 'target_return',
  options: ElasticNetOptions = {}
): ElasticNetResult {
  const cv = options.cv ?? 5;
  const l1Ratio = options.l1Ratio ?? 0.5;
  if (Math.abs(l1Ratio - 0.5) > 1e-9) {
    throw new Error('El manual establece rho (l1_ratio)=0.5; no se permite optimizarlo.');
  }
  if (cv < 2) throw new Error('cv debe ser un entero igual o mayor que 2.');
  if (!Array.isArray(panel) || panel.length === 0) {
    throw new Error('df debe ser un panel no vacío.');
  }

  const candidates = Array.from(
    new Set([
      ...featureCols,
      ...(panel.some((r) => typeof r.regime_prob === 'number') ? ['regime_prob'] : []),
    ])
  ).filter((c) => !IDENTIFIER_COLUMNS.has(c) && c !== targetCol);

  if (candidates.length === 0) {
    throw new Error('No hay características numéricas disponibles para Elastic Net.');
  }

  const validRows = panel
    .filter((row) => {
      const y = Number(row[targetCol]);
      if (!Number.isFinite(y) || !row.date) return false;
      return candidates.every((c) => Number.isFinite(Number(row[c])));
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.asset.localeCompare(b.asset));

  if (validRows.length === 0) {
    throw new Error('No quedan observaciones válidas después de limpiar factores y objetivo.');
  }

  const uniqueDates = Array.from(new Set(validRows.map((r) => r.date))).sort();
  if (uniqueDates.length <= cv) {
    throw new Error(
      `Se necesitan más de ${cv} fechas distintas; se recibieron ${uniqueDates.length}.`
    );
  }

  const XRaw = validRows.map((r) => candidates.map((c) => Number(r[c])));
  const yAll = validRows.map((r) => Number(r[targetCol]));

  // Date-grouped expanding TimeSeriesSplit
  const foldSize = Math.floor(uniqueDates.length / (cv + 1));
  const rem = uniqueDates.length % (cv + 1);
  const splits: { trainIdx: number[]; testIdx: number[] }[] = [];
  for (let k = 0; k < cv; k++) {
    const trainEndDateIdx = foldSize + rem + k * foldSize;
    const testEndDateIdx = trainEndDateIdx + foldSize;
    const trainDates = new Set(uniqueDates.slice(0, trainEndDateIdx));
    const testDates = new Set(uniqueDates.slice(trainEndDateIdx, testEndDateIdx));
    const trainIdx: number[] = [];
    const testIdx: number[] = [];
    for (let i = 0; i < validRows.length; i++) {
      if (trainDates.has(validRows[i].date)) trainIdx.push(i);
      else if (testDates.has(validRows[i].date)) testIdx.push(i);
    }
    if (trainIdx.length > 0 && testIdx.length > 0) {
      splits.push({ trainIdx, testIdx });
    }
  }

  const alphas = options.alphas ?? logspace(-4, 0.5, 22);
  let bestAlpha = alphas[0];
  let bestMse = Infinity;

  for (const alpha of alphas) {
    let mseSum = 0;
    for (const split of splits) {
      const XTrainRaw = split.trainIdx.map((i) => XRaw[i]);
      const yTrain = split.trainIdx.map((i) => yAll[i]);
      const XTestRaw = split.testIdx.map((i) => XRaw[i]);
      const yTest = split.testIdx.map((i) => yAll[i]);
      const scaler = fitStandardScaler(XTrainRaw);
      const XTrain = transformScaler(XTrainRaw, scaler);
      const XTest = transformScaler(XTestRaw, scaler);
      const model = fitElasticNetCD(XTrain, yTrain, alpha, l1Ratio, 200);
      let foldSse = 0;
      for (let i = 0; i < XTest.length; i++) {
        let pred = model.intercept;
        for (let j = 0; j < candidates.length; j++) pred += model.coefs[j] * XTest[i][j];
        const diff = yTest[i] - pred;
        foldSse += diff * diff;
      }
      mseSum += foldSse / XTest.length;
    }
    const avgMse = mseSum / splits.length;
    if (avgMse < bestMse) {
      bestMse = avgMse;
      bestAlpha = alpha;
    }
  }

  const finalScaler = fitStandardScaler(XRaw);
  const XScaled = transformScaler(XRaw, finalScaler);
  const finalModel = fitElasticNetCD(XScaled, yAll, bestAlpha, l1Ratio, options.maxIter ?? 400);

  const selectedFeatures: string[] = [];
  const featureWeights: Record<string, number> = {};
  candidates.forEach((col, j) => {
    const w = finalModel.coefs[j];
    if (Math.abs(w) > 1e-5) {
      selectedFeatures.push(col);
      featureWeights[col] = w;
    }
  });

  const keptData: PanelRow[] = validRows.map((row) => {
    const out: PanelRow = {
      date: row.date,
      asset: row.asset,
      target_return: Number(row[targetCol]),
    };
    if (row.regime_prob !== undefined) out.regime_prob = row.regime_prob;
    for (const col of selectedFeatures) out[col] = Number(row[col]);
    return out;
  });

  return {
    data: keptData,
    selectedFeatures,
    featureWeights,
    bestAlpha,
    bestCvMse: bestMse,
    l1Ratio,
    trainingRows: validRows.length,
  };
}
