/**
 * Port of wqb_meta_learner.py and wqb_learning_loop.py.
 * Separate MARKET and BRAIN evidence, within-cohort cross-sectional percentiles,
 * interpretable decisions, and idempotent candidate proposal/mutation.
 */
import { extractOperators, inferFamily, AlphaGenerator } from './wqb_generator.js';
import type { AlphaRecord, FeedbackSource, WQBStore } from './wqb_store.js';

export type MetricDirection = 'max' | 'min';

export interface MetricSpec {
  weight: number;
  direction: MetricDirection;
}

export type MetaDecision =
  | 'EXPLORE_MORE'
  | 'KEEP_EXPLORING'
  | 'MODIFY_OR_DEPRIORITIZE'
  | 'DISCARD_CANDIDATE'
  | 'INSUFFICIENT_EVIDENCE';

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
  decision: MetaDecision;
}

export interface GroupSummaryRow {
  group: string;
  n_alphas: number;
  n_evaluations: number;
  mean_score: number;
  ci95_lower: number | null;
  ci95_upper: number | null;
  decision: MetaDecision;
}

export interface CohortReport {
  context: Record<string, unknown>;
  n_alphas: number;
  alpha_scores: AlphaScoreRow[];
  groups: {
    family: GroupSummaryRow[];
    factor: GroupSummaryRow[];
    transformation: GroupSummaryRow[];
  };
  recommendations: {
    dimension: string;
    target: string;
    action: MetaDecision;
    reason: string;
  }[];
}

export interface MetaLearnerResult {
  source: FeedbackSource;
  metric_profile: Record<string, MetricSpec>;
  n_alphas: number;
  n_evaluations: number;
  cohorts: CohortReport[];
  alpha_scores: AlphaScoreRow[];
  groups: CohortReport['groups'];
  recommendations: CohortReport['recommendations'];
  message?: string;
}

const COHORT_KEYS = [
  'region', 'universe', 'delay', 'decay', 'neutralization',
  'truncation', 'instrument_type',
];
const OPERATORS = new Set([
  'rank', 'zscore', 'ts_rank', 'ts_zscore', 'ts_delta', 'ts_mean',
  'ts_std_dev', 'ts_sum', 'ts_product', 'ts_min', 'ts_max',
  'ts_arg_min', 'ts_arg_max', 'ts_corr', 'ts_covariance',
  'signed_power', 'abs', 'log', 'sqrt', 'trade_when',
]);

function percentile(values: number[], value: number, direction: MetricDirection): number {
  let less = 0;
  let equal = 0;
  for (const x of values) {
    if (x < value) less++;
    else if (x === value) equal++;
  }
  const p = (less + 0.5 * equal) / values.length;
  return direction === 'max' ? p : 1 - p;
}

function interval95(values: number[]): [number | null, number | null] {
  if (values.length < 2) return [null, null];
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((s, x) => s + (x - m) ** 2, 0) / (values.length - 1);
  const half = 1.96 * Math.sqrt(variance / values.length);
  return [Math.max(0, m - half), Math.min(1, m + half)];
}

function decide(
  lower: number | null,
  upper: number | null,
  n: number,
  minimum: number,
  discardBelow: number
): MetaDecision {
  if (n < minimum || lower === null || upper === null) return 'INSUFFICIENT_EVIDENCE';
  if (upper < discardBelow) return 'DISCARD_CANDIDATE';
  if (lower > 0.5) return 'EXPLORE_MORE';
  if (upper < 0.5) return 'MODIFY_OR_DEPRIORITIZE';
  return 'KEEP_EXPLORING';
}

function describeAlpha(alpha: AlphaRecord) {
  const ops = extractOperators(alpha.expression);
  const idTokens = alpha.expression.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? [];
  const factors = Array.from(new Set(idTokens.filter((t) => !OPERATORS.has(t))));
  const params = (alpha.config._wqb_parameters ?? {}) as Record<string, string | number>;
  let factor = params.field ? String(params.field) : undefined;
  if (!factor && params.field_1) factor = `${params.field_1} × ${params.field_2 ?? ''}`.trim();
  if (!factor && factors.length > 1) factor = factors.join(' × ');
  const family = (alpha.config._wqb_family as string) || inferFamily(ops, alpha.expression);
  return {
    alpha_id: alpha.alpha_id,
    family,
    factor: factor || factors[0] || 'UNSPECIFIED',
    transformations: ops.length ? ops : ['identity'],
    expression: alpha.expression,
    config: alpha.config,
  };
}

export function analyzeMetaLearner(
  store: WQBStore,
  options: {
    source: FeedbackSource;
    metrics: Record<string, MetricSpec>;
    minAlphas?: number;
    minEvaluations?: number;
    contextFilter?: Record<string, unknown>;
    discardBelow?: number;
  }
): MetaLearnerResult {
  const source = options.source;
  if (source !== 'MARKET' && source !== 'BRAIN') {
    throw new Error('source debe ser MARKET o BRAIN; las fuentes no se mezclan.');
  }
  const minAlphas = options.minAlphas ?? 3;
  const minEvaluations = options.minEvaluations ?? 3;
  const discardBelow = options.discardBelow ?? 0.25;

  const entries = Object.entries(options.metrics);
  if (!entries.length) throw new Error('Debe definirse un perfil explícito de métricas.');
  let totalW = 0;
  for (const [name, spec] of entries) {
    if (!Number.isFinite(spec.weight) || spec.weight <= 0) {
      throw new Error(`El peso de ${name} debe ser positivo y finito.`);
    }
    if (spec.direction !== 'max' && spec.direction !== 'min') {
      throw new Error(`Dirección inválida para ${name}: use 'max' o 'min'.`);
    }
    totalW += spec.weight;
  }
  const profile: Record<string, MetricSpec> = {};
  for (const [name, spec] of entries) {
    profile[name] = { weight: spec.weight / totalW, direction: spec.direction };
  }

  interface EvalRow {
    alpha_id: string;
    descriptor: ReturnType<typeof describeAlpha>;
    cohort: Record<string, unknown>;
    cohortKey: string;
    observed_at: string;
    metrics: Record<string, number>;
    score?: number;
  }

  const records: EvalRow[] = [];
  const alphaSet = new Set<string>();
  for (const alpha of store.listAlphas()) {
    const descriptor = describeAlpha(alpha);
    const history = store.getEvaluations(alpha.alpha_id, source);
    for (const ev of history) {
      const cohort: Record<string, unknown> = {};
      for (const k of COHORT_KEYS) {
        const val = ev.context[k] ?? descriptor.config[k];
        if (val !== undefined && val !== null && val !== '') cohort[k] = val;
      }
      if (options.contextFilter) {
        const mismatch = Object.entries(options.contextFilter).some(
          ([k, v]) => v !== undefined && v !== '' && String(cohort[k] ?? '') !== String(v)
        );
        if (mismatch) continue;
      }
      const selected: Record<string, number> = {};
      for (const mName of Object.keys(profile)) {
        if (typeof ev.metrics[mName] === 'number' && Number.isFinite(ev.metrics[mName])) {
          selected[mName] = ev.metrics[mName];
        }
      }
      if (Object.keys(selected).length) {
        const cohortKey = JSON.stringify(
          Object.fromEntries(Object.keys(cohort).sort().map((k) => [k, cohort[k]]))
        );
        records.push({
          alpha_id: alpha.alpha_id,
          descriptor,
          cohort,
          cohortKey,
          observed_at: ev.observed_at,
          metrics: selected,
        });
        alphaSet.add(alpha.alpha_id);
      }
    }
  }

  if (!records.length) {
    return {
      source,
      metric_profile: profile,
      n_alphas: 0,
      n_evaluations: 0,
      cohorts: [],
      alpha_scores: [],
      groups: { family: [], factor: [], transformation: [] },
      recommendations: [],
      message: 'No hay observaciones compatibles con el perfil solicitado.',
    };
  }

  const byCohort = new Map<string, EvalRow[]>();
  for (const rec of records) {
    const list = byCohort.get(rec.cohortKey) ?? [];
    list.push(rec);
    byCohort.set(rec.cohortKey, list);
  }

  const cohortReports: CohortReport[] = [];
  for (const rows of byCohort.values()) {
    const byDate = new Map<string, EvalRow[]>();
    for (const r of rows) {
      const d = r.observed_at ? r.observed_at.slice(0, 10) : 'UNDATED';
      const list = byDate.get(d) ?? [];
      list.push(r);
      byDate.set(d, list);
    }

    for (const dated of byDate.values()) {
      const metricVals: Record<string, number[]> = {};
      for (const mName of Object.keys(profile)) {
        metricVals[mName] = dated
          .filter((r) => r.metrics[mName] !== undefined)
          .map((r) => r.metrics[mName]);
      }
      for (const row of dated) {
        let weighted = 0;
        let wSum = 0;
        for (const [mName, spec] of Object.entries(profile)) {
          if (row.metrics[mName] === undefined || !metricVals[mName].length) continue;
          weighted += spec.weight * percentile(metricVals[mName], row.metrics[mName], spec.direction);
          wSum += spec.weight;
        }
        row.score = wSum > 0 ? weighted / wSum : undefined;
      }
    }

    const byAlpha = new Map<string, { scores: number[]; descriptor: ReturnType<typeof describeAlpha> }>();
    for (const row of rows) {
      if (row.score === undefined) continue;
      const entry = byAlpha.get(row.alpha_id) ?? { scores: [], descriptor: row.descriptor };
      entry.scores.push(row.score);
      byAlpha.set(row.alpha_id, entry);
    }

    const alphaScores: AlphaScoreRow[] = [];
    for (const [alphaId, entry] of byAlpha.entries()) {
      const m = entry.scores.reduce((a, b) => a + b, 0) / entry.scores.length;
      const [lo, hi] = interval95(entry.scores);
      let decision = decide(lo, hi, entry.scores.length, minEvaluations, discardBelow);
      if (byAlpha.size < minAlphas) decision = 'INSUFFICIENT_EVIDENCE';
      alphaScores.push({
        alpha_id: alphaId,
        family: entry.descriptor.family,
        factor: entry.descriptor.factor,
        transformations: entry.descriptor.transformations,
        expression: entry.descriptor.expression,
        n_evaluations: entry.scores.length,
        mean_score: m,
        ci95_lower: lo,
        ci95_upper: hi,
        decision,
      });
    }
    alphaScores.sort((a, b) => b.mean_score - a.mean_score);

    const groups: CohortReport['groups'] = { family: [], factor: [], transformation: [] };
    const recommendations: CohortReport['recommendations'] = [];
    (['family', 'factor', 'transformation'] as const).forEach((dim) => {
      const members = new Map<string, AlphaScoreRow[]>();
      for (const item of alphaScores) {
        const vals = dim === 'transformation' ? item.transformations : [item[dim]];
        for (const v of vals) {
          const list = members.get(v) ?? [];
          list.push(item);
          members.set(v, list);
        }
      }
      const summaries: GroupSummaryRow[] = [];
      if (alphaScores.length >= minAlphas) {
        for (const [grp, items] of members.entries()) {
          const vals = items.map((x) => x.mean_score);
          const m = vals.reduce((a, b) => a + b, 0) / vals.length;
          const [lo, hi] = interval95(vals);
          const d = decide(lo, hi, items.length, minAlphas, discardBelow);
          summaries.push({
            group: grp,
            n_alphas: items.length,
            n_evaluations: items.reduce((s, x) => s + x.n_evaluations, 0),
            mean_score: m,
            ci95_lower: lo,
            ci95_upper: hi,
            decision: d,
          });
        }
      }
      summaries.sort((a, b) => b.mean_score - a.mean_score);
      groups[dim] = summaries;
      for (const s of summaries) {
        recommendations.push({
          dimension: dim,
          target: s.group,
          action: s.decision,
          reason: `${s.n_alphas} Alphas; puntuación percentil media ${s.mean_score.toFixed(3)}`,
        });
      }
    });

    cohortReports.push({
      context: rows[0].cohort,
      n_alphas: alphaScores.length,
      alpha_scores: alphaScores,
      groups,
      recommendations,
    });
  }

  return {
    source,
    metric_profile: profile,
    n_alphas: alphaSet.size,
    n_evaluations: records.length,
    cohorts: cohortReports,
    alpha_scores: cohortReports.length === 1 ? cohortReports[0].alpha_scores : [],
    groups: cohortReports.length === 1
      ? cohortReports[0].groups
      : { family: [], factor: [], transformation: [] },
    recommendations: cohortReports.length === 1 ? cohortReports[0].recommendations : [],
  };
}

export function proposeLearningCycle(
  store: WQBStore,
  generator: AlphaGenerator,
  options: {
    source: FeedbackSource;
    metrics: Record<string, MetricSpec>;
    contextFilter?: Record<string, unknown>;
    minAlphas?: number;
    minEvaluations?: number;
    discardBelow?: number;
    maxCandidates?: number;
    mutateTopN?: number;
  }
) {
  const analysis = analyzeMetaLearner(store, options);
  if (analysis.cohorts.length > 1) {
    throw new Error(
      'El historial contiene varias cohortes; especifique context_filter para seleccionar una cohorte.'
    );
  }
  if (!analysis.cohorts.length) {
    return {
      source: options.source,
      cohort_context: options.contextFilter ?? {},
      analysis,
      n_registered: 0,
      candidates: [] as AlphaRecord[],
      message: 'No existe evidencia suficiente para orientar generación en una cohorte.',
    };
  }

  const cohort = analysis.cohorts[0];
  const allowed = new Set<MetaDecision>(['EXPLORE_MORE', 'KEEP_EXPLORING']);
  const blocked = new Set<MetaDecision>(['DISCARD_CANDIDATE', 'MODIFY_OR_DEPRIORITIZE']);

  const actions = {
    family: new Map(cohort.groups.family.map((r) => [r.group, r.decision])),
    factor: new Map(cohort.groups.factor.map((r) => [r.group, r.decision])),
    transformation: new Map(cohort.groups.transformation.map((r) => [r.group, r.decision])),
  };

  const maxCandidates = options.maxCandidates ?? 30;
  const mutateTopN = options.mutateTopN ?? 5;
  const registered: AlphaRecord[] = [];

  for (const cand of generator.generate()) {
    const factor = cand.parameters.field
      ? String(cand.parameters.field)
      : cand.parameters.field_1
      ? `${cand.parameters.field_1} × ${cand.parameters.field_2 ?? ''}`.trim()
      : 'UNSPECIFIED';
    const fAct = actions.family.get(cand.family);
    const facAct = actions.factor.get(factor);
    if (!fAct || !allowed.has(fAct) || !facAct || !allowed.has(facAct)) continue;
    const ops = extractOperators(cand.expression);
    if (ops.some((op) => {
      const a = actions.transformation.get(op);
      return a && blocked.has(a);
    })) continue;
    if (!ops.some((op) => {
      const a = actions.transformation.get(op);
      return a && allowed.has(a);
    })) continue;

    const { record, isNew } = store.registerCandidate(cand, cohort.context);
    if (isNew) registered.push(record);
    if (registered.length >= maxCandidates) break;
  }

  if (mutateTopN > 0 && registered.length < maxCandidates) {
    const top = cohort.alpha_scores.filter((r) => allowed.has(r.decision)).slice(0, mutateTopN);
    for (const row of top) {
      let parent: AlphaRecord;
      try {
        parent = store.getAlpha(row.alpha_id);
      } catch {
        continue;
      }
      const params = (parent.config._wqb_parameters ?? {}) as Record<string, string | number>;
      const oldLookback = params.lookback;
      if (oldLookback === undefined) continue;
      const baseCfg: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parent.config)) {
        if (!k.startsWith('_wqb_')) baseCfg[k] = v;
      }
      for (const nextLb of generator.lookbacks) {
        if (Number(nextLb) === Number(oldLookback)) continue;
        try {
          const mutated = generator.mutateLookback(
            {
              expression: parent.expression,
              family: String(parent.config._wqb_family ?? row.family),
              parameters: params,
            },
            nextLb
          );
          const { record, isNew } = store.registerCandidate(mutated, baseCfg, {
            parentId: parent.alpha_id,
            operation: 'meta_learner_mutation',
          });
          if (isNew) registered.push(record);
        } catch {
          continue;
        }
        if (registered.length >= maxCandidates) break;
      }
      if (registered.length >= maxCandidates) break;
    }
  }

  return {
    source: options.source,
    cohort_context: cohort.context,
    analysis,
    n_registered: registered.length,
    candidates: registered,
    message: registered.length
      ? `Se registraron ${registered.length} nuevas propuestas en GENERATED.`
      : 'No se generaron propuestas nuevas (idempotente).',
  };
}
