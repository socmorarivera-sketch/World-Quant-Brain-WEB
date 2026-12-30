/**
 * Module 4: Two-Stage Fama-MacBeth Filter with asset-level lagged Alpha.
 * Direct TypeScript port of mod4_famamacbeth.py.
 */
import { fitOLS, mean, std } from './math.js';
import type { EnsembleRow } from './mod3_ensemble.js';

export interface FamaMacBethSlope {
  date: string;
  gamma_1: number;
  n_assets: number;
}

export interface FamaMacBethResult {
  lambdaMean: number;
  standardError: number;
  tStat: number;
  tThreshold: number;
  nPeriods: number;
  isCertified: boolean;
  periodSlopes: FamaMacBethSlope[];
  certifiedAlphaByAsset: Record<string, number>;
}

export function runFamaMacBeth(
  rows: EnsembleRow[],
  tThreshold = 2.0,
  alphaCol: keyof EnsembleRow = 'orthogonal_alpha',
  returnCol: keyof EnsembleRow = 'target_return'
): FamaMacBethResult {
  if (!Number.isFinite(tThreshold) || tThreshold <= 0) {
    throw new Error('t_threshold debe ser un número positivo y finito.');
  }
  if (!rows.length) throw new Error('El panel Fama-MacBeth está vacío.');

  const allDates = Array.from(new Set(rows.map((r) => r.date))).sort();
  const prevDateMap = new Map<string, string | null>();
  allDates.forEach((d, i) => prevDateMap.set(d, i === 0 ? null : allDates[i - 1]));

  // Key: `${asset}\0${date}` -> alpha
  const alphaLookup = new Map<string, number>();
  for (const row of rows) {
    const val = Number(row[alphaCol]);
    if (Number.isFinite(val)) {
      alphaLookup.set(`${row.asset}\0${row.date}`, val);
    }
  }

  // Group by global date and run cross-sectional OLS: R(i,t) = g0 + g1 * Alpha(i,t-1) + e
  const byDate = new Map<string, { laggedAlpha: number; ret: number }[]>();
  for (const row of rows) {
    const prevDate = prevDateMap.get(row.date);
    if (!prevDate) continue;
    const laggedAlpha = alphaLookup.get(`${row.asset}\0${prevDate}`);
    const ret = Number(row[returnCol]);
    if (laggedAlpha === undefined || !Number.isFinite(ret)) continue;
    const list = byDate.get(row.date) ?? [];
    list.push({ laggedAlpha, ret });
    byDate.set(row.date, list);
  }

  const periodSlopes: FamaMacBethSlope[] = [];
  for (const date of allDates) {
    const obs = byDate.get(date);
    if (!obs || obs.length < 3) continue;
    const uniqueX = new Set(obs.map((o) => o.laggedAlpha));
    if (uniqueX.size < 2) continue;
    try {
      const { coefs } = fitOLS(
        obs.map((o) => [o.laggedAlpha]),
        obs.map((o) => o.ret)
      );
      if (Number.isFinite(coefs[0])) {
        periodSlopes.push({ date, gamma_1: coefs[0], n_assets: obs.length });
      }
    } catch {
      continue;
    }
  }

  if (periodSlopes.length < 2) {
    throw new Error(
      `Fama-MacBeth necesita al menos dos regresiones transversales válidas; se obtuvieron ${periodSlopes.length}.`
    );
  }

  const gammas = periodSlopes.map((s) => s.gamma_1);
  const lambdaMean = mean(gammas);
  const standardError = std(gammas, 1) / Math.sqrt(gammas.length);
  const tStat =
    Number.isFinite(standardError) && standardError > 0 ? lambdaMean / standardError : 0;
  const isCertified = Math.abs(tStat) > tThreshold;

  const assetSums = new Map<string, { sum: number; count: number }>();
  for (const row of rows) {
    const val = isCertified ? Number(row[alphaCol]) : 0;
    if (!Number.isFinite(val)) continue;
    const cur = assetSums.get(row.asset) ?? { sum: 0, count: 0 };
    cur.sum += val;
    cur.count += 1;
    assetSums.set(row.asset, cur);
  }

  const certifiedAlphaByAsset: Record<string, number> = {};
  for (const [asset, agg] of assetSums.entries()) {
    certifiedAlphaByAsset[asset] = agg.sum / agg.count;
  }

  return {
    lambdaMean,
    standardError,
    tStat,
    tThreshold,
    nPeriods: periodSlopes.length,
    isCertified,
    periodSlopes,
    certifiedAlphaByAsset,
  };
}
