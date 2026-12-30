/**
 * In-memory compute store for WQB Alphas, append-only evaluations,
 * lifecycle events, BRAIN checks, and PnL series (self-correlation matrix).
 * Synced to/from Cloud Firestore on the authenticated client.
 */
import crypto from 'node:crypto';
import type { AlphaCandidate } from './wqb_generator.js';

export type AlphaStatus =
  | 'GENERATED'
  | 'EXPORTED'
  | 'SIMULATED'
  | 'CERTIFIED'
  | 'REJECTED'
  | 'RETIRED';

export type FeedbackSource = 'MARKET' | 'BRAIN';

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

export interface AlphaRecord {
  alpha_id: string;
  expression: string;
  expression_hash: string;
  config: Record<string, unknown>;
  metadata: Record<string, unknown>;
  parent_id: string | null;
  operation: string;
  version: number;
  status: AlphaStatus;
  checks?: BrainCheckItem[];
  brain_alpha_id?: string | null;
  created_at: string;
}

export interface EvaluationRecord {
  evaluation_id: string;
  alpha_id: string;
  source: FeedbackSource;
  observed_at: string;
  metrics: Record<string, number>;
  context: Record<string, unknown>;
}

export interface AlphaEventRecord {
  event_id: number;
  alpha_id: string;
  old_status: AlphaStatus;
  new_status: AlphaStatus;
  evidence: Record<string, unknown>;
  created_at: string;
}

export const ALPHA_TRANSITIONS: Record<AlphaStatus, AlphaStatus[]> = {
  GENERATED: ['EXPORTED', 'REJECTED', 'RETIRED'],
  EXPORTED: ['SIMULATED', 'REJECTED', 'RETIRED'],
  SIMULATED: ['CERTIFIED', 'REJECTED', 'RETIRED'],
  CERTIFIED: ['RETIRED'],
  REJECTED: ['RETIRED'],
  RETIRED: [],
};

export const REQUIRED_EVIDENCE: Partial<Record<AlphaStatus, string>> = {
  EXPORTED: 'export_id',
  SIMULATED: 'simulation_id',
  CERTIFIED: 'method',
  REJECTED: 'reason',
  RETIRED: 'reason',
};

export const BRAIN_METRIC_ALIASES: Record<string, string> = {
  sharpe: 'sharpe',
  fitness: 'fitness',
  returns: 'returns',
  return: 'returns',
  turnover: 'turnover',
  drawdown: 'drawdown',
  max_drawdown: 'drawdown',
  subuniverse_sharpe: 'subuniverse_sharpe',
  self_correlation: 'self_correlation',
  prod_correlation: 'prod_correlation',
  correlation: 'correlation',
  stability: 'stability',
  margin: 'margin',
};

export const ALPHA_CONFIG_FIELDS = new Set([
  'region', 'universe', 'delay', 'decay', 'neutralization', 'truncation',
  'pasteurization', 'unit', 'nan_handling', 'max_trade', 'instrument_type',
]);

function stableStringify(obj: Record<string, unknown>): string {
  const keys = Object.keys(obj).sort();
  const sorted: Record<string, unknown> = {};
  for (const k of keys) {
    const val = obj[k];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      sorted[k] = JSON.parse(stableStringify(val as Record<string, unknown>));
    } else {
      sorted[k] = val;
    }
  }
  return JSON.stringify(sorted);
}

function normalizeCol(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function pearsonCorrelation(pairs: [number, number][]): number | null {
  const n = pairs.length;
  if (n < 5) return null;
  let sx = 0, sy = 0;
  for (const [x, y] of pairs) {
    sx += x;
    sy += y;
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (const [x, y] of pairs) {
    const dx = x - mx;
    const dy = y - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const denom = Math.sqrt(dx2 * dy2);
  if (denom <= 1e-12) return null;
  return num / denom;
}

export class WQBStore {
  private alphas = new Map<string, AlphaRecord>();
  private evaluations: EvaluationRecord[] = [];
  private events: AlphaEventRecord[] = [];
  private pnlSeries = new Map<string, PnlSeriesRecord>();
  private nextEventId = 1;

  reset(): void {
    this.alphas.clear();
    this.evaluations = [];
    this.events = [];
    this.pnlSeries.clear();
    this.nextEventId = 1;
  }

  exportSnapshot() {
    return {
      alphas: this.listAlphas(),
      evaluations: this.getEvaluations(),
      events: this.getEvents(),
      pnlSeries: Array.from(this.pnlSeries.values()),
    };
  }

  hydrate(payload: {
    alphas?: AlphaRecord[];
    evaluations?: EvaluationRecord[];
    events?: AlphaEventRecord[];
    pnlSeries?: PnlSeriesRecord[];
  }): void {
    this.reset();
    for (const a of payload.alphas ?? []) {
      this.alphas.set(a.alpha_id, {
        ...a,
        config: a.config ?? {},
        metadata: a.metadata ?? { config: a.config ?? {} },
        expression_hash: a.expression_hash ?? a.alpha_id,
      });
    }
    for (const ev of payload.evaluations ?? []) {
      if (this.alphas.has(ev.alpha_id)) {
        this.evaluations.push(ev);
      }
    }
    let maxId = 0;
    for (const e of payload.events ?? []) {
      this.events.push(e);
      if (e.event_id > maxId) maxId = e.event_id;
    }
    this.nextEventId = maxId + 1;
    for (const p of payload.pnlSeries ?? []) {
      this.pnlSeries.set(p.alpha_id, p);
    }
  }

  registerAlpha(
    expression: string,
    config: Record<string, unknown> = {},
    options: { parentId?: string | null; operation?: string } = {}
  ): { record: AlphaRecord; isNew: boolean } {
    if (!expression || !expression.trim()) {
      throw new Error('expression debe ser una expresión Alpha no vacía.');
    }
    const cleanExpr = expression.trim();
    const canonical = cleanExpr.split(/\s+/).join(' ');
    const parentId = options.parentId ?? null;
    const operation = options.operation ?? 'initial_generation';

    let version = 1;
    if (parentId !== null) {
      const parent = this.alphas.get(parentId);
      if (!parent) throw new Error(`No existe Alpha padre ${parentId}.`);
      version = parent.version + 1;
    }

    const metadata: Record<string, unknown> = { config };
    if (parentId !== null) metadata.lineage = { parent_id: parentId, operation };
    const identityPayload = `${canonical}\0${stableStringify(metadata)}`;
    const hash = crypto.createHash('sha256').update(identityPayload, 'utf8').digest('hex');
    const alphaId = hash.slice(0, 24);

    const existing = this.alphas.get(alphaId);
    if (existing) return { record: existing, isNew: false };

    const record: AlphaRecord = {
      alpha_id: alphaId,
      expression: cleanExpr,
      expression_hash: hash,
      config: { ...config },
      metadata,
      parent_id: parentId,
      operation,
      version,
      status: 'GENERATED',
      checks: [],
      brain_alpha_id: null,
      created_at: new Date().toISOString(),
    };
    this.alphas.set(alphaId, record);
    return { record, isNew: true };
  }

  registerCandidate(
    candidate: AlphaCandidate,
    config: Record<string, unknown> = {},
    options: { parentId?: string | null; operation?: string } = {}
  ): { record: AlphaRecord; isNew: boolean } {
    const enriched: Record<string, unknown> = {
      ...config,
      _wqb_family: candidate.family,
      _wqb_parameters: { ...candidate.parameters },
    };
    return this.registerAlpha(candidate.expression, enriched, {
      parentId: options.parentId,
      operation: options.operation ?? candidate.family,
    });
  }

  updateAlphaBrainData(alphaId: string, checks: BrainCheckItem[], brainAlphaId?: string) {
    const rec = this.getAlpha(alphaId);
    rec.checks = checks.slice(0, 40);
    if (brainAlphaId) rec.brain_alpha_id = brainAlphaId;
  }

  pruneAlphas(mode: 'non_brain' | 'unsimulated' = 'non_brain'): {
    removedIds: string[];
    removedCount: number;
    remainingCount: number;
  } {
    const removedIds: string[] = [];
    for (const [id, rec] of this.alphas.entries()) {
      const hasBrainId = Boolean(rec.brain_alpha_id);
      const shouldRemove =
        mode === 'non_brain'
          ? !hasBrainId
          : !hasBrainId &&
            (rec.status === 'GENERATED' || rec.status === 'REJECTED' || rec.status === 'RETIRED');
      if (shouldRemove) removedIds.push(id);
    }
    const removedSet = new Set(removedIds);
    for (const id of removedIds) {
      this.alphas.delete(id);
      this.pnlSeries.delete(id);
    }
    this.evaluations = this.evaluations.filter((ev) => !removedSet.has(ev.alpha_id));
    this.events = this.events.filter((e) => !removedSet.has(e.alpha_id));
    return {
      removedIds,
      removedCount: removedIds.length,
      remainingCount: this.alphas.size,
    };
  }

  savePnlSeries(alphaId: string, dates: string[], values: number[]) {
    if (!this.alphas.has(alphaId)) return;
    const len = Math.min(dates.length, values.length, 3000);
    this.pnlSeries.set(alphaId, {
      alpha_id: alphaId,
      dates: dates.slice(-len),
      values: values.slice(-len),
    });
  }

  getPnlSeries(): PnlSeriesRecord[] {
    return Array.from(this.pnlSeries.values());
  }

  computeCorrelationMatrix(): {
    alphaIds: string[];
    labels: string[];
    matrix: (number | null)[][];
    maxPair: { a: string; b: string; corr: number } | null;
  } {
    const series = this.getPnlSeries();
    const alphaIds = series.map((s) => s.alpha_id);
    const labels = series.map((s) => {
      const a = this.alphas.get(s.alpha_id);
      return a ? a.expression.slice(0, 32) : s.alpha_id.slice(0, 10);
    });
    const lookups = series.map((s) => {
      const map = new Map<string, number>();
      s.dates.forEach((d, i) => {
        if (Number.isFinite(s.values[i])) map.set(d, s.values[i]);
      });
      return map;
    });

    const n = series.length;
    const matrix: (number | null)[][] = Array.from({ length: n }, () => new Array(n).fill(null));
    let maxPair: { a: string; b: string; corr: number } | null = null;

    for (let i = 0; i < n; i++) {
      matrix[i][i] = 1.0;
      for (let j = i + 1; j < n; j++) {
        const pairs: [number, number][] = [];
        for (const [d, v] of lookups[i].entries()) {
          const other = lookups[j].get(d);
          if (other !== undefined) pairs.push([v, other]);
        }
        const corr = pearsonCorrelation(pairs);
        matrix[i][j] = corr;
        matrix[j][i] = corr;
        if (corr !== null && (!maxPair || Math.abs(corr) > Math.abs(maxPair.corr))) {
          maxPair = { a: alphaIds[i], b: alphaIds[j], corr };
        }
      }
    }
    return { alphaIds, labels, matrix, maxPair };
  }

  getAlpha(alphaId: string): AlphaRecord {
    const rec = this.alphas.get(alphaId);
    if (!rec) throw new Error(`No existe Alpha ${alphaId} en el gestor.`);
    return rec;
  }

  listAlphas(status?: AlphaStatus): AlphaRecord[] {
    const items = Array.from(this.alphas.values());
    const filtered = status ? items.filter((a) => a.status === status) : items;
    return filtered.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.alpha_id.localeCompare(b.alpha_id));
  }

  lineage(alphaId: string): AlphaRecord[] {
    let cur = this.getAlpha(alphaId);
    const chain = [cur];
    while (cur.parent_id !== null) {
      const parent = this.alphas.get(cur.parent_id);
      if (!parent) break;
      chain.push(parent);
      cur = parent;
    }
    return chain.reverse();
  }

  recordEvaluation(
    alphaId: string,
    source: FeedbackSource,
    metrics: Record<string, number>,
    context: Record<string, unknown> = {},
    observedAt?: string
  ): EvaluationRecord {
    const src = String(source).toUpperCase() as FeedbackSource;
    if (src !== 'MARKET' && src !== 'BRAIN') {
      throw new Error("source debe ser 'MARKET' o 'BRAIN'.");
    }
    if (!this.alphas.has(alphaId)) {
      throw new Error(`No existe alpha_id '${alphaId}'.`);
    }
    const entries = Object.entries(metrics);
    if (!entries.length) throw new Error('metrics no puede estar vacío.');
    const cleanMetrics: Record<string, number> = {};
    for (const [k, v] of entries) {
      const num = Number(v);
      if (typeof v === 'boolean' || !Number.isFinite(num)) {
        throw new Error(`La métrica '${k}' debe ser numérica y finita.`);
      }
      cleanMetrics[k] = num;
    }
    const rec: EvaluationRecord = {
      evaluation_id: crypto.randomUUID().replace(/-/g, ''),
      alpha_id: alphaId,
      source: src,
      observed_at: observedAt?.trim() || new Date().toISOString(),
      metrics: cleanMetrics,
      context: { ...context },
    };
    this.evaluations.push(rec);
    return rec;
  }

  getEvaluations(alphaId?: string, source?: FeedbackSource): EvaluationRecord[] {
    return this.evaluations.filter((e) => {
      if (alphaId && e.alpha_id !== alphaId) return false;
      if (source && e.source !== source) return false;
      return true;
    });
  }

  ingestRows(source: FeedbackSource, rows: Record<string, unknown>[]): string[] {
    if (!Array.isArray(rows) || !rows.length) {
      throw new Error('El export debe ser una lista no vacía de filas.');
    }
    const ids: string[] = [];
    rows.forEach((row, idx) => {
      const expr = typeof row.expression === 'string' ? row.expression.trim() : '';
      if (!expr) throw new Error(`La fila ${idx} no contiene una expression válida.`);

      const metrics: Record<string, number> = {};
      const config: Record<string, unknown> = {};
      const context: Record<string, unknown> = {};
      let observedAt: string | undefined;

      for (const [rawKey, rawVal] of Object.entries(row)) {
        if (rawVal === null || rawVal === undefined || rawVal === '') continue;
        const norm = normalizeCol(rawKey);
        if (norm === 'expression') continue;
        if (norm === 'date' || norm === 'observed_at') {
          observedAt = String(rawVal);
          continue;
        }
        if (ALPHA_CONFIG_FIELDS.has(norm)) {
          const maybeNum = Number(rawVal);
          config[norm] = norm === 'delay' || norm === 'decay' || norm === 'truncation'
            ? (Number.isFinite(maybeNum) ? maybeNum : rawVal)
            : rawVal;
          continue;
        }
        if (source === 'BRAIN') {
          const alias = BRAIN_METRIC_ALIASES[norm];
          if (alias) {
            const num = Number(rawVal);
            if (Number.isFinite(num)) metrics[alias] = num;
          } else {
            context[rawKey] = rawVal;
          }
        } else {
          const num = Number(rawVal);
          if (typeof rawVal !== 'boolean' && rawVal !== '' && Number.isFinite(num)) {
            metrics[rawKey] = num;
          } else {
            context[rawKey] = rawVal;
          }
        }
      }

      if (!Object.keys(metrics).length) {
        throw new Error(
          source === 'BRAIN'
            ? `La fila ${idx} no contiene métricas BRAIN reconocidas.`
            : `La fila ${idx} no contiene métricas numéricas de mercado.`
        );
      }

      const { record } = this.registerAlpha(expr, config, { operation: 'feedback_import' });
      const ev = this.recordEvaluation(record.alpha_id, source, metrics, context, observedAt);
      ids.push(ev.evaluation_id);
    });
    return ids;
  }

  recordEvent(
    alphaId: string,
    newStatus: AlphaStatus,
    evidence: Record<string, unknown>
  ): { alpha: AlphaRecord; event: AlphaEventRecord } {
    const target = String(newStatus).toUpperCase().trim() as AlphaStatus;
    const reqKey = REQUIRED_EVIDENCE[target];
    if (!reqKey) {
      throw new Error(`Estado/evento no gestionado por el orquestador: ${target}`);
    }
    const alpha = this.getAlpha(alphaId);
    const oldStatus = alpha.status;

    if (!ALPHA_TRANSITIONS[oldStatus].includes(target)) {
      throw new Error(`Transición no permitida: ${oldStatus} -> ${target}`);
    }
    if (target === 'SIMULATED' && oldStatus !== 'EXPORTED') {
      throw new Error('La transición a SIMULATED requiere el estado previo EXPORTED.');
    }
    if (target === 'CERTIFIED' && oldStatus !== 'SIMULATED') {
      throw new Error('La transición a CERTIFIED requiere el estado previo SIMULATED.');
    }
    if (target === 'EXPORTED' && oldStatus !== 'GENERATED') {
      throw new Error('La transición a EXPORTED requiere el estado previo GENERATED.');
    }
    if (!evidence || evidence[reqKey] === undefined || evidence[reqKey] === null || evidence[reqKey] === '') {
      throw new Error(`La transición a ${target} requiere evidencia '${reqKey}'.`);
    }
    if (target === 'CERTIFIED') {
      const tStat = Number(evidence.t_stat);
      const threshold = Number(evidence.threshold ?? 2.0);
      if (!Number.isFinite(tStat) || !Number.isFinite(threshold) || Math.abs(tStat) <= threshold) {
        throw new Error('CERTIFIED requiere |t_stat| estrictamente superior al threshold.');
      }
    }

    alpha.status = target;
    const event: AlphaEventRecord = {
      event_id: this.nextEventId++,
      alpha_id: alphaId,
      old_status: oldStatus,
      new_status: target,
      evidence: { ...evidence },
      created_at: new Date().toISOString(),
    };
    this.events.push(event);
    return { alpha, event };
  }

  getEvents(alphaId?: string): AlphaEventRecord[] {
    return alphaId ? this.events.filter((e) => e.alpha_id === alphaId) : [...this.events];
  }
}
