/**
 * Module 5: Ledoit-Wolf Shrinkage towards a single-factor CAPM target.
 * Direct TypeScript port of mod5_shrinkage.py.
 */
import { mean, variance } from './math.js';

export interface LedoitWolfResult {
  assets: string[];
  shrinkageIntensity: number;
  covariance: number[][];
  sampleCovariance: number[][];
  targetMatrix: number[][];
  betas: Record<string, number>;
  residualVariances: Record<string, number>;
  nObservations: number;
  usedMarketProxy: boolean;
}

export function runLedoitWolf(
  assets: string[],
  returnsMatrix: number[][],
  marketReturns?: number[]
): LedoitWolfResult {
  const nObs = returnsMatrix.length;
  const nAssets = assets.length;
  if (nAssets < 1) throw new Error('Se requiere al menos un activo.');
  if (nObs < 3) throw new Error('Se requieren al menos 3 observaciones completas.');

  const usedMarketProxy = !marketReturns || marketReturns.length !== nObs;
  const m = usedMarketProxy
    ? returnsMatrix.map((row) => mean(row))
    : marketReturns!;

  // Center columns and market
  const colMeans = Array.from({ length: nAssets }, (_, j) =>
    mean(returnsMatrix.map((row) => row[j]))
  );
  const mMean = mean(m);
  const mCentered = m.map((v) => v - mMean);
  let marketSS = 0;
  for (let t = 0; t < nObs; t++) marketSS += mCentered[t] * mCentered[t];
  if (marketSS <= 1e-15) {
    throw new Error('La varianza del factor de mercado debe ser positiva.');
  }

  const xCentered = returnsMatrix.map((row) => row.map((v, j) => v - colMeans[j]));
  const betasArr = new Array<number>(nAssets).fill(0);
  for (let j = 0; j < nAssets; j++) {
    let cov = 0;
    for (let t = 0; t < nObs; t++) cov += xCentered[t][j] * mCentered[t];
    betasArr[j] = cov / marketSS;
  }

  const resVarArr = new Array<number>(nAssets).fill(0);
  for (let j = 0; j < nAssets; j++) {
    const res = xCentered.map((row, t) => row[j] - betasArr[j] * mCentered[t]);
    resVarArr[j] = variance(res, 1);
  }
  const marketVar = marketSS / (nObs - 1);

  const target: number[][] = Array.from({ length: nAssets }, (_, i) =>
    Array.from({ length: nAssets }, (_, j) =>
      betasArr[i] * betasArr[j] * marketVar + (i === j ? resVarArr[i] : 0)
    )
  );

  const sampleCov: number[][] = Array.from({ length: nAssets }, () =>
    new Array<number>(nAssets).fill(0)
  );
  for (let i = 0; i < nAssets; i++) {
    for (let j = i; j < nAssets; j++) {
      let s = 0;
      for (let t = 0; t < nObs; t++) s += xCentered[t][i] * xCentered[t][j];
      const v = s / (nObs - 1);
      sampleCov[i][j] = v;
      sampleCov[j][i] = v;
    }
  }

  // Plug-in Frobenius estimation error E||S - Sigma||_F^2
  let estimationError = 0;
  let targetDistance = 0;
  for (let i = 0; i < nAssets; i++) {
    for (let j = 0; j < nAssets; j++) {
      const cross = new Array<number>(nObs);
      for (let t = 0; t < nObs; t++) cross[t] = xCentered[t][i] * xCentered[t][j];
      estimationError += variance(cross, 1) / nObs;
      const diff = sampleCov[i][j] - target[i][j];
      targetDistance += diff * diff;
    }
  }

  const delta =
    targetDistance <= 1e-15 ? 1.0 : Math.min(1.0, Math.max(0.0, estimationError / targetDistance));

  const shrunk: number[][] = Array.from({ length: nAssets }, (_, i) =>
    Array.from({ length: nAssets }, (_, j) => {
      const v = delta * target[i][j] + (1 - delta) * sampleCov[i][j];
      return v;
    })
  );
  // Symmetrize
  for (let i = 0; i < nAssets; i++) {
    for (let j = i + 1; j < nAssets; j++) {
      const avg = 0.5 * (shrunk[i][j] + shrunk[j][i]);
      shrunk[i][j] = avg;
      shrunk[j][i] = avg;
    }
  }

  const betas: Record<string, number> = {};
  const residualVariances: Record<string, number> = {};
  assets.forEach((a, i) => {
    betas[a] = betasArr[i];
    residualVariances[a] = resVarArr[i];
  });

  return {
    assets,
    shrinkageIntensity: delta,
    covariance: shrunk,
    sampleCovariance: sampleCov,
    targetMatrix: target,
    betas,
    residualVariances,
    nObservations: nObs,
    usedMarketProxy,
  };
}
