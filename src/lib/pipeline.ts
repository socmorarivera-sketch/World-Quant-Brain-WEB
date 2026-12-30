/**
 * Orchestrator connecting Modules 1 -> 6 in strict order, matching wqb_orchestrator.py.
 */
import { runLSTAR, type LSTAROptions, type LSTARResult, type MarketPriceRow } from './mod1_lstar.js';
import { runElasticNet, type ElasticNetOptions, type ElasticNetResult, type PanelRow } from './mod2_elasticnet.js';
import { runEnsemble, type EnsembleOptions, type EnsembleResult } from './mod3_ensemble.js';
import { runFamaMacBeth, type FamaMacBethResult } from './mod4_famamacbeth.js';
import { runLedoitWolf, type LedoitWolfResult } from './mod5_shrinkage.js';
import { runREFOptimizer, type REFOptions, type REFResult } from './mod6_ref.js';

export interface PipelineInput {
  regimeSeries: MarketPriceRow[];
  featurePanel: PanelRow[];
  featureCols: string[];
  returnsWide: {
    dates: string[];
    assets: string[];
    values: number[][];
    marketReturns?: number[];
  };
  riskFactorCols?: string[];
  options?: {
    m1?: LSTAROptions;
    m2?: ElasticNetOptions;
    m3?: EnsembleOptions;
    m4?: { tThreshold?: number };
    m6?: REFOptions;
  };
}

export interface PipelineOutput {
  status: 'COMPLETED' | 'HALTED_AT_M4';
  haltReason?: string;
  moduleOrder: string[];
  elapsedMs: number;
  m1: LSTARResult;
  m2: ElasticNetResult;
  m3: EnsembleResult;
  m4: FamaMacBethResult;
  m5: LedoitWolfResult;
  m6: REFResult | null;
}

export function runSixModulePipeline(input: PipelineInput): PipelineOutput {
  const start = Date.now();
  const moduleOrder = [
    'M1_LSTAR',
    'M2_ELASTIC_NET',
    'M3_ENSEMBLE_ZFR',
    'M4_FAMA_MACBETH',
    'M5_LEDOIT_WOLF_CAPM',
    'M6_REF_T_STUDENT',
  ];

  // M1: Walk-forward LSTAR regime classifier
  const m1 = runLSTAR(input.regimeSeries, input.options?.m1);
  const regimeMap = new Map<string, number | null>();
  for (const pt of m1.points) regimeMap.set(pt.date, pt.regime_prob);

  const panelWithRegime: PanelRow[] = input.featurePanel.map((row) => ({
    ...row,
    regime_prob: regimeMap.get(row.date) ?? null,
  }));
  const alignedCount = panelWithRegime.filter((r) => typeof r.regime_prob === 'number').length;
  if (alignedCount === 0) {
    throw new Error('No hay probabilidades LSTAR alineables con feature_panel.');
  }

  // M2: Elastic Net feature selector (rho = 0.5, date-grouped expanding CV)
  const m2 = runElasticNet(panelWithRegime, input.featureCols, 'target_return', input.options?.m2);
  if (!m2.selectedFeatures.length) {
    throw new Error('Módulo 2 no seleccionó factores; no se ejecuta Módulo 3 con entradas vacías.');
  }

  // M3: Walk-forward ensemble + Zero Factor Risk projection
  // Retain riskFactorCols if passed and present in panelWithRegime
  const riskCols = (input.riskFactorCols ?? []).filter((c) => c in (m2.data[0] ?? {}));
  const m3 = runEnsemble(m2.data, m2.selectedFeatures, 'target_return', riskCols, input.options?.m3);

  // M4: Fama-MacBeth two-stage filter (lagged alpha)
  const tThreshold = input.options?.m4?.tThreshold ?? 2.0;
  const m4 = runFamaMacBeth(m3.rows, tThreshold);

  // M5: Ledoit-Wolf CAPM shrinkage covariance
  const m5 = runLedoitWolf(
    input.returnsWide.assets,
    input.returnsWide.values,
    input.returnsWide.marketReturns
  );

  // Gate M6 on M4 certification (strictly mirrors wqb_orchestrator.py lines 171-175)
  if (!m4.isCertified) {
    return {
      status: 'HALTED_AT_M4',
      haltReason: `Módulo 4 no certificó la señal (|t|=${Math.abs(m4.tStat).toFixed(3)} ≤ ${m4.tThreshold.toFixed(2)}). Módulo 6 detenido.`,
      moduleOrder,
      elapsedMs: Date.now() - start,
      m1,
      m2,
      m3,
      m4,
      m5,
      m6: null,
    };
  }

  // Align certified alphas to covariance asset order
  const alignedAssets: string[] = [];
  const alignedAlphas: number[] = [];
  const alignedIndices: number[] = [];
  m5.assets.forEach((asset, idx) => {
    const val = m4.certifiedAlphaByAsset[asset];
    if (typeof val === 'number' && Number.isFinite(val)) {
      alignedAssets.push(asset);
      alignedAlphas.push(val * m4.lambdaMean);
      alignedIndices.push(idx);
    }
  });
  if (alignedAssets.length < 2) {
    throw new Error('No hay Alphas certificadas suficientes para Módulo 6.');
  }
  const subCov = alignedIndices.map((i) => alignedIndices.map((j) => m5.covariance[i][j]));

  // M6: REF multivariate t-Student portfolio optimizer
  const m6 = runREFOptimizer(alignedAssets, alignedAlphas, subCov, input.options?.m6);

  return {
    status: 'COMPLETED',
    moduleOrder,
    elapsedMs: Date.now() - start,
    m1,
    m2,
    m3,
    m4,
    m5,
    m6,
  };
}
