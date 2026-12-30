/**
 * Module 6: Resampled Efficient Frontier (REF) Optimizer with
 * multivariate t-Student elliptical Monte Carlo sampling.
 * Direct TypeScript port of mod6_ref_optimizer.py.
 */
import { cholesky, createRng, projectSimplex, randChiSquare, randNormal } from './math.js';

export interface REFOptions {
  numSimulations?: number;
  degreesOfFreedom?: number;
  riskAversion?: number;
  nSamplesT?: number;
  randomState?: number;
}

export interface REFResult {
  assets: string[];
  weights: Record<string, number>;
  weightStd: Record<string, number>;
  expectedReturn: number;
  expectedVolatility: number;
  numSimulations: number;
  degreesOfFreedom: number;
  riskAversion: number;
}

function sampleMultivariateT(
  L: number[][],
  mu: number[],
  df: number,
  nSamples: number,
  rng: () => number
): number[][] {
  const d = mu.length;
  const out: number[][] = new Array(nSamples);
  for (let s = 0; s < nSamples; s++) {
    const z = new Array<number>(d);
    for (let j = 0; j < d; j++) z[j] = randNormal(rng);
    const chi2 = randChiSquare(df, rng);
    const scale = 1 / Math.sqrt(Math.max(chi2 / df, 1e-12));
    const row = new Array<number>(d);
    for (let i = 0; i < d; i++) {
      let acc = 0;
      for (let j = 0; j <= i; j++) acc += L[i][j] * z[j];
      row[i] = mu[i] + acc * scale;
    }
    out[s] = row;
  }
  return out;
}

/** Projected gradient descent for max w^T mu - (lambda/2) w^T Cov w s.t. w >= 0, sum(w) = 1. */
function optimizeSinglePortfolio(
  mu: number[],
  cov: number[][],
  riskAversion: number
): number[] {
  const n = mu.length;
  let w = new Array<number>(n).fill(1 / n);

  // Estimate Lipschitz constant via diagonal + Frobenius bound for safe step size
  let frob = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) frob += cov[i][j] * cov[i][j];
  }
  const L = Math.max(riskAversion * Math.sqrt(frob), 1e-6);
  const step = 1 / L;

  for (let iter = 0; iter < 150; iter++) {
    const grad = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let cw = 0;
      for (let j = 0; j < n; j++) cw += cov[i][j] * w[j];
      grad[i] = mu[i] - riskAversion * cw;
    }
    const candidate = w.map((wi, i) => wi + step * grad[i]);
    const nextW = projectSimplex(candidate);
    let diff = 0;
    for (let i = 0; i < n; i++) diff += Math.abs(nextW[i] - w[i]);
    w = nextW;
    if (diff < 1e-7) break;
  }
  return w;
}

export function runREFOptimizer(
  assets: string[],
  alphaVec: number[],
  covMatrix: number[][],
  options: REFOptions = {}
): REFResult {
  const numSimulations = options.numSimulations ?? 80;
  const df = options.degreesOfFreedom ?? 5;
  const riskAversion = options.riskAversion ?? 3.0;
  const nSamplesT = options.nSamplesT ?? 252;
  const rng = createRng(options.randomState ?? 42);

  if (df <= 2) {
    throw new Error('degrees_of_freedom debe ser mayor que 2 para definir una covarianza finita.');
  }
  const n = assets.length;
  if (n < 2) throw new Error('Se requieren al menos 2 activos para Módulo 6.');

  // Covariance scale matrix for multivariate t: Sigma * (df - 2) / df
  const factor = (df - 2) / df;
  const scaleMat = covMatrix.map((row, i) =>
    row.map((v, j) => v * factor + (i === j ? 1e-10 : 0))
  );
  const L = cholesky(scaleMat);

  const simWeights: number[][] = [];
  for (let sim = 0; sim < numSimulations; sim++) {
    const samples = sampleMultivariateT(L, alphaVec, df, nSamplesT, rng);
    const muSim = new Array<number>(n).fill(0);
    for (let t = 0; t < nSamplesT; t++) {
      for (let j = 0; j < n; j++) muSim[j] += samples[t][j];
    }
    for (let j = 0; j < n; j++) muSim[j] /= nSamplesT;

    const covSim: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    for (let i = 0; i < n; i++) {
      for (let j = i; j < n; j++) {
        let s = 0;
        for (let t = 0; t < nSamplesT; t++) {
          s += (samples[t][i] - muSim[i]) * (samples[t][j] - muSim[j]);
        }
        const v = s / (nSamplesT - 1);
        covSim[i][j] = v;
        covSim[j][i] = v;
      }
    }

    simWeights.push(optimizeSinglePortfolio(muSim, covSim, riskAversion));
  }

  const avgWeights = new Array<number>(n).fill(0);
  for (const w of simWeights) {
    for (let j = 0; j < n; j++) avgWeights[j] += w[j];
  }
  const totalW = avgWeights.reduce((a, b) => a + b, 0) || 1;
  const normWeights = avgWeights.map((w) => w / totalW);

  const weights: Record<string, number> = {};
  const weightStd: Record<string, number> = {};
  assets.forEach((asset, j) => {
    weights[asset] = normWeights[j];
    let ss = 0;
    for (const w of simWeights) {
      const d = w[j] - normWeights[j];
      ss += d * d;
    }
    weightStd[asset] = Math.sqrt(ss / Math.max(1, numSimulations - 1));
  });

  let expectedReturn = 0;
  let portVar = 0;
  for (let i = 0; i < n; i++) {
    expectedReturn += normWeights[i] * alphaVec[i];
    for (let j = 0; j < n; j++) {
      portVar += normWeights[i] * covMatrix[i][j] * normWeights[j];
    }
  }

  return {
    assets,
    weights,
    weightStd,
    expectedReturn,
    expectedVolatility: Math.sqrt(Math.max(0, portVar)),
    numSimulations,
    degreesOfFreedom: df,
    riskAversion,
  };
}
