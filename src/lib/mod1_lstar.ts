/**
 * Module 1: Walk-forward LSTAR Regime Classifier (no look-ahead).
 * Direct TypeScript port of mod1_regimenes.py.
 */
import { median, std } from './math.js';

export interface MarketPriceRow {
  date: string;
  close: number;
}

export interface LSTARPoint {
  date: string;
  close: number;
  returns: number | null;
  transition_var: number | null;
  regime_prob: number | null;
  calibration_gamma: number | null;
  calibration_threshold: number | null;
  prediction_status: 'calibration_only' | 'out_of_sample';
}

export interface LSTAROptions {
  lookback?: number;
  defaultGamma?: number;
  initialTrainSize?: number | null;
  refitEvery?: number;
  annualization?: number;
  minCalibrationObs?: number;
}

export interface LSTARResult {
  points: LSTARPoint[];
  finalGamma: number;
  finalThreshold: number;
  lookback: number;
  initialTrainSize: number;
  nOutOfSample: number;
}

function logisticTransition(s: number, gamma: number, c: number): number {
  const arg = Math.max(-500, Math.min(500, -gamma * (s - c)));
  return 1.0 / (1.0 + Math.exp(arg));
}

function validatePrices(rows: MarketPriceRow[]): MarketPriceRow[] {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('regime_df debe ser una serie no vacía.');
  }
  const seen = new Set<string>();
  const cleaned = rows.map((row) => {
    const close = Number(row.close);
    if (!Number.isFinite(close) || close <= 0) {
      throw new Error('Los precios deben ser numéricos, finitos y estrictamente positivos.');
    }
    const date = String(row.date).trim();
    if (!date) throw new Error('La columna de fechas contiene valores inválidos.');
    if (seen.has(date)) {
      throw new Error('Hay fechas duplicadas; se requiere una observación por fecha.');
    }
    seen.add(date);
    return { date, close };
  });
  for (let i = 1; i < cleaned.length; i++) {
    if (cleaned[i].date < cleaned[i - 1].date) {
      throw new Error('Los datos deben estar ordenados cronológicamente.');
    }
  }
  return cleaned;
}

function calibrate(
  sArr: number[],
  rArr: number[],
  defaultGamma: number,
  minObs: number
): { gamma: number; threshold: number; sse: number } {
  if (sArr.length < minObs) {
    throw new Error(
      `Datos insuficientes para calibrar LSTAR: ${sArr.length} observaciones; se requieren ${minObs}.`
    );
  }
  let sMin = Infinity;
  let sMax = -Infinity;
  for (const v of sArr) {
    if (v < sMin) sMin = v;
    if (v > sMax) sMax = v;
  }
  if (Math.abs(sMax - sMin) < 1e-12) {
    throw new Error('La volatilidad de transición no varía; no se puede calibrar LSTAR.');
  }

  const loss = (gamma: number, c: number): number => {
    let lowSum = 0;
    let highSum = 0;
    let lowR = 0;
    let highR = 0;
    const tr = new Array<number>(sArr.length);
    for (let i = 0; i < sArr.length; i++) {
      const g = logisticTransition(sArr[i], gamma, c);
      tr[i] = g;
      const lw = 1 - g;
      lowSum += lw;
      highSum += g;
      lowR += lw * rArr[i];
      highR += g * rArr[i];
    }
    if (lowSum <= 1e-12 || highSum <= 1e-12) return 1e18;
    const muLow = lowR / lowSum;
    const muHigh = highR / highSum;
    let sse = 0;
    for (let i = 0; i < sArr.length; i++) {
      const pred = (1 - tr[i]) * muLow + tr[i] * muHigh;
      const diff = rArr[i] - pred;
      sse += diff * diff;
    }
    return sse;
  };

  // Coarse grid over (gamma, c) followed by bounded Nelder-Mead-style coordinate refinement
  const cInit = median(sArr);
  const gammaGrid = [0.5, 1.5, defaultGamma, 4.0, 8.0, 16.0, 30.0];
  let bestGamma = Math.min(50, Math.max(0.1, defaultGamma));
  let bestC = cInit;
  let bestLoss = loss(bestGamma, bestC);

  const cSteps = 9;
  for (const g of gammaGrid) {
    for (let k = 0; k < cSteps; k++) {
      const c = sMin + ((sMax - sMin) * (k + 0.5)) / cSteps;
      const l = loss(g, c);
      if (l < bestLoss) {
        bestLoss = l;
        bestGamma = g;
        bestC = c;
      }
    }
  }

  let stepG = 4.0;
  let stepC = (sMax - sMin) / 6;
  for (let iter = 0; iter < 40; iter++) {
    let improved = false;
    for (const dg of [-stepG, stepG]) {
      const ng = Math.min(50.0, Math.max(0.1, bestGamma + dg));
      const l = loss(ng, bestC);
      if (l < bestLoss - 1e-14) {
        bestLoss = l;
        bestGamma = ng;
        improved = true;
      }
    }
    for (const dc of [-stepC, stepC]) {
      const nc = Math.min(sMax, Math.max(sMin, bestC + dc));
      const l = loss(bestGamma, nc);
      if (l < bestLoss - 1e-14) {
        bestLoss = l;
        bestC = nc;
        improved = true;
      }
    }
    if (!improved) {
      stepG *= 0.5;
      stepC *= 0.5;
      if (stepG < 1e-4 && stepC < 1e-6) break;
    }
  }

  return { gamma: bestGamma, threshold: bestC, sse: bestLoss };
}

export function runLSTAR(rows: MarketPriceRow[], options: LSTAROptions = {}): LSTARResult {
  const lookback = options.lookback ?? 20;
  const defaultGamma = options.defaultGamma ?? 2.0;
  const refitEvery = options.refitEvery ?? 20;
  const annualization = options.annualization ?? 252;
  const minCalibrationObs = options.minCalibrationObs ?? 30;

  if (lookback < 2) throw new Error('lookback debe ser al menos 2.');
  if (defaultGamma <= 0) throw new Error('default_gamma debe ser positivo.');
  if (refitEvery < 1) throw new Error('refit_every debe ser al menos 1.');

  const data = validatePrices(rows);
  const returns: (number | null)[] = data.map((row, idx) =>
    idx === 0 ? null : Math.log(row.close / data[idx - 1].close)
  );
  const transitionVar: (number | null)[] = data.map((_, idx) => {
    if (idx < lookback) return null;
    const window: number[] = [];
    for (let j = idx - lookback + 1; j <= idx; j++) {
      const r = returns[j];
      if (r !== null && Number.isFinite(r)) window.push(r);
    }
    if (window.length < lookback) return null;
    return std(window, 1) * Math.sqrt(annualization);
  });

  const trainSize = options.initialTrainSize ?? Math.max(3 * lookback, 60);
  if (trainSize >= data.length) {
    throw new Error(
      `initial_train_size (${trainSize}) debe ser menor que el número de filas (${data.length}).`
    );
  }

  let fittedGamma: number | null = null;
  let fittedThreshold: number | null = null;
  let nOutOfSample = 0;

  const points: LSTARPoint[] = data.map((row, idx) => ({
    date: row.date,
    close: row.close,
    returns: returns[idx],
    transition_var: transitionVar[idx],
    regime_prob: null,
    calibration_gamma: null,
    calibration_threshold: null,
    prediction_status: 'calibration_only',
  }));

  for (let currentIdx = trainSize; currentIdx < data.length; currentIdx++) {
    if (fittedGamma === null || (currentIdx - trainSize) % refitEvery === 0) {
      const sHist: number[] = [];
      const rHist: number[] = [];
      for (let j = 0; j < currentIdx; j++) {
        const s = transitionVar[j];
        const r = returns[j];
        if (s !== null && r !== null && Number.isFinite(s) && Number.isFinite(r)) {
          sHist.push(s);
          rHist.push(r);
        }
      }
      const cal = calibrate(sHist, rHist, defaultGamma, minCalibrationObs);
      fittedGamma = cal.gamma;
      fittedThreshold = cal.threshold;
    }

    const sCur = transitionVar[currentIdx];
    if (sCur !== null && Number.isFinite(sCur) && fittedGamma !== null && fittedThreshold !== null) {
      points[currentIdx].regime_prob = logisticTransition(sCur, fittedGamma, fittedThreshold);
      points[currentIdx].calibration_gamma = fittedGamma;
      points[currentIdx].calibration_threshold = fittedThreshold;
      points[currentIdx].prediction_status = 'out_of_sample';
      nOutOfSample++;
    }
  }

  return {
    points,
    finalGamma: fittedGamma ?? defaultGamma,
    finalThreshold: fittedThreshold ?? 0,
    lookback,
    initialTrainSize: trainSize,
    nOutOfSample,
  };
}
