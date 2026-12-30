/**
 * Deterministic synthetic benchmark dataset builder for user-initiated pipeline runs.
 * Clearly labeled as synthetic demo data when loaded.
 */
import { createRng, randNormal } from './math.js';
import type { PipelineInput } from './pipeline.js';
import type { FeedbackSource, WQBStore } from './wqb_store.js';
import { AlphaGenerator } from './wqb_generator.js';

export function buildSyntheticPipelineDataset(seed = 2026): PipelineInput {
  const rng = createRng(seed);
  const assets = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'NVDA', 'META', 'JPM', 'UNH'];
  const nDates = 160;
  const startDate = new Date('2025-01-02T00:00:00Z');
  const dates: string[] = [];
  const d = new Date(startDate);
  while (dates.length < nDates) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) dates.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }

  // Market series with two volatility regimes for LSTAR
  const regimeSeries: { date: string; close: number }[] = [];
  const marketReturns: number[] = [];
  let price = 100;
  for (let t = 0; t < nDates; t++) {
    const isHighVol = (t >= 45 && t < 85) || (t >= 115 && t < 140);
    const sigma = isHighVol ? 0.022 : 0.0075;
    const drift = isHighVol ? -0.0004 : 0.0009;
    const ret = drift + sigma * randNormal(rng);
    price *= Math.exp(ret);
    regimeSeries.push({ date: dates[t], close: Number(price.toFixed(4)) });
    marketReturns.push(ret);
  }

  const featureCols = ['momentum_5d', 'mean_rev_10d', 'vol_zscore', 'value_spread', 'liquidity_ratio'];
  const assetBetas = [1.18, 1.05, 1.12, 1.24, 1.55, 1.28, 0.92, 0.78];

  const featurePanel: PipelineInput['featurePanel'] = [];
  const returnsWideValues: number[][] = [];
  const prevSignal = new Map<string, number>();

  for (let t = 0; t < nDates; t++) {
    const mRet = marketReturns[t];
    const rowRets: number[] = [];
    for (let i = 0; i < assets.length; i++) {
      const asset = assets[i];
      const fMom = randNormal(rng);
      const fRev = randNormal(rng);
      const fVol = randNormal(rng);
      const fVal = randNormal(rng);
      const fLiq = randNormal(rng);

      // Build predictive structure so ElasticNet + Ensemble + Fama-MacBeth detect signal
      const signal = 0.0085 * fMom - 0.0072 * fRev + 0.0052 * fVal;
      const laggedSig = prevSignal.get(asset) ?? 0;
      const idio = 0.0045 * randNormal(rng);
      const targetReturn = 0.35 * assetBetas[i] * mRet + 0.72 * laggedSig + 0.65 * signal + idio;
      prevSignal.set(asset, signal);

      featurePanel.push({
        date: dates[t],
        asset,
        momentum_5d: fMom,
        mean_rev_10d: fRev,
        vol_zscore: fVol,
        value_spread: fVal,
        liquidity_ratio: fLiq,
        target_return: targetReturn,
      });
      rowRets.push(targetReturn);
    }
    returnsWideValues.push(rowRets);
  }

  return {
    regimeSeries,
    featurePanel,
    featureCols,
    returnsWide: {
      dates,
      assets,
      values: returnsWideValues,
      marketReturns,
    },
    options: {
      m1: { lookback: 18, initialTrainSize: 48, refitEvery: 16 },
      m2: { cv: 4, l1Ratio: 0.5 },
      m3: { seqLen: 5, treeWeight: 0.5, initialTrainFraction: 0.55, refitEvery: 15 },
      m4: { tThreshold: 2.0 },
      m6: { numSimulations: 60, degreesOfFreedom: 5, riskAversion: 3.0, randomState: seed },
    },
  };
}

export function seedSampleAlphaWorkspace(store: WQBStore): { alphasCreated: number; evaluationsCreated: number } {
  const rng = createRng(99);
  const generator = new AlphaGenerator(['close', 'volume', 'returns'], [5, 10, 20]);
  const baseConfig = {
    region: 'USA',
    universe: 'TOP3000',
    delay: 1,
    decay: 0,
    neutralization: 'INDUSTRY',
    truncation: 0.08,
    instrument_type: 'EQUITY',
  };

  const candidates = generator.generate().slice(0, 14);
  let alphasCreated = 0;
  let evaluationsCreated = 0;

  const evalDates = ['2026-10-01', '2026-10-08', '2026-10-15', '2026-10-22'];

  candidates.forEach((cand, idx) => {
    const { record, isNew } = store.registerCandidate(cand, baseConfig);
    if (isNew) alphasCreated++;

    const familyBoost =
      cand.family === 'reversal' ? 0.9 : cand.family === 'momentum' ? 0.45 : cand.family === 'volatility' ? -0.45 : 0.0;

    // Give first 10 candidates BRAIN evaluations across 4 dates so Meta-Learner has rich cohorts
    if (idx < 10) {
      evalDates.forEach((dateStr, dIdx) => {
        const sharpe = Number((1.15 + familyBoost + 0.25 * randNormal(rng)).toFixed(3));
        const fitness = Number((Math.max(0.1, sharpe * 0.62 + 0.12 * randNormal(rng))).toFixed(3));
        const returns = Number((0.06 + 0.04 * sharpe + 0.01 * randNormal(rng)).toFixed(4));
        const turnover = Number((Math.min(0.65, Math.max(0.08, 0.28 + 0.08 * randNormal(rng)))).toFixed(4));
        const drawdown = Number((Math.min(0.25, Math.max(0.03, 0.09 - 0.02 * familyBoost + 0.02 * Math.abs(randNormal(rng))))).toFixed(4));

        store.recordEvaluation(
          record.alpha_id,
          'BRAIN' as FeedbackSource,
          { sharpe, fitness, returns, turnover, drawdown },
          { ...baseConfig, cohort_label: 'sample_seed', round: dIdx + 1 },
          `${dateStr}T12:00:00Z`
        );
        evaluationsCreated++;
      });

      // Also add strictly separated MARKET evaluations
      evalDates.slice(0, 3).forEach((dateStr) => {
        store.recordEvaluation(
          record.alpha_id,
          'MARKET' as FeedbackSource,
          {
            forward_return: Number((0.004 + 0.003 * familyBoost + 0.0015 * randNormal(rng)).toFixed(5)),
            hit_rate: Number((Math.min(0.68, Math.max(0.42, 0.52 + 0.04 * familyBoost + 0.02 * randNormal(rng)))).toFixed(3)),
          },
          { ...baseConfig, cohort_label: 'sample_market' },
          `${dateStr}T16:00:00Z`
        );
        evaluationsCreated++;
      });

      // Advance a few candidates through realistic evidence-backed transitions
      if (idx < 6 && record.status === 'GENERATED') {
        const sharpeCheck = 1.15 + familyBoost >= 1.25 ? 'PASS' : 'FAIL';
        const fitnessCheck = (1.15 + familyBoost) * 0.62 >= 1.0 ? 'PASS' : 'FAIL';
        store.updateAlphaBrainData(
          record.alpha_id,
          [
            { name: 'LOW_SHARPE', result: sharpeCheck, limit: 1.25, value: Number((1.15 + familyBoost).toFixed(2)) },
            { name: 'LOW_FITNESS', result: fitnessCheck, limit: 1.0, value: Number(((1.15 + familyBoost) * 0.62).toFixed(2)) },
            { name: 'HIGH_TURNOVER', result: 'PASS', limit: 0.7, value: Number((0.24 + idx * 0.03).toFixed(2)) },
            { name: 'LOW_SUB_UNIVERSE_SHARPE', result: idx < 4 ? 'PASS' : 'WARNING', limit: 0.55, value: Number((0.72 - idx * 0.06).toFixed(2)) },
            { name: 'SELF_CORRELATION', result: idx === 1 ? 'WARNING' : 'PASS', limit: 0.7, value: Number((0.32 + idx * 0.08).toFixed(2)) },
          ],
          `BR${1000 + idx}`
        );

        // Synthetic daily PnL series (120 trading days) for self-correlation matrix testing
        const pnlDates: string[] = [];
        const pnlVals: number[] = [];
        const baseD = new Date('2026-04-01T00:00:00Z');
        for (let k = 0; k < 120; k++) {
          baseD.setUTCDate(baseD.getUTCDate() + 1);
          if (baseD.getUTCDay() === 0 || baseD.getUTCDay() === 6) continue;
          pnlDates.push(baseD.toISOString().slice(0, 10));
          const common = (idx % 2 === 0 ? 1 : -0.4) * Math.sin(k * 0.19) * 0.004;
          pnlVals.push(Number((common + 0.005 * randNormal(rng) + 0.0004 * (1 + familyBoost)).toFixed(6)));
        }
        store.savePnlSeries(record.alpha_id, pnlDates, pnlVals);

        store.recordEvent(record.alpha_id, 'EXPORTED', {
          export_id: `sim_seed_${idx + 1}`,
          platform: 'WorldQuant BRAIN',
        });
        store.recordEvent(record.alpha_id, 'SIMULATED', {
          simulation_id: `sim_seed_${idx + 1}`,
          brain_alpha_id: `BR${1000 + idx}`,
        });
        if (idx < 2) {
          store.recordEvent(record.alpha_id, 'CERTIFIED', {
            method: 'Fama-MacBeth',
            t_stat: Number((2.45 + idx * 0.41).toFixed(2)),
            threshold: 2.0,
          });
        }
      }
    }
  });

  return { alphasCreated, evaluationsCreated };
}
