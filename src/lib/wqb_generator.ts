/**
 * Expanded WorldQuant BRAIN FASTEXPR generator, parser, validator & mutator.
 * Includes group neutralization, decay, regression, winsorization, and dataset presets.
 */

export interface AlphaCandidate {
  expression: string;
  family: string;
  parameters: Record<string, string | number>;
}

export const BRAIN_GROUP_FIELDS = [
  'sector',
  'industry',
  'subindustry',
  'market',
  'country',
  'exchange',
];

export const DATAFIELD_PRESETS: Record<string, { label: string; fields: string[] }> = {
  pv: {
    label: 'Price & Volume',
    fields: ['close', 'open', 'high', 'low', 'vwap', 'volume', 'returns', 'adv20'],
  },
  fundamental: {
    label: 'Fundamentals',
    fields: ['earnings', 'revenue', 'ebitda', 'debt', 'cashflow', 'assets', 'book_value', 'cap'],
  },
  analyst: {
    label: 'Analyst Estimates',
    fields: ['eps_est', 'sales_est', 'target_price', 'rec_mean', 'est_revision'],
  },
  sentiment: {
    label: 'Sentiment & News',
    fields: ['news_sent', 'social_sent', 'short_interest', 'buzz_score'],
  },
};

export const OPERATOR_ARITIES: Record<string, [number, number]> = {
  // Cross-sectional
  rank: [1, 1],
  zscore: [1, 1],
  scale: [1, 2],
  winsorize: [1, 2],
  pasteurize: [1, 1],
  // Time-series
  ts_rank: [2, 2],
  ts_zscore: [2, 2],
  ts_delta: [2, 2],
  ts_delay: [2, 2],
  ts_mean: [2, 2],
  ts_std_dev: [2, 2],
  ts_sum: [2, 2],
  ts_product: [2, 2],
  ts_min: [2, 2],
  ts_max: [2, 2],
  ts_arg_min: [2, 2],
  ts_arg_max: [2, 2],
  ts_corr: [3, 3],
  ts_covariance: [3, 3],
  ts_decay_linear: [2, 3],
  ts_decay_exp_window: [2, 3],
  ts_av_diff: [2, 2],
  ts_scale: [2, 3],
  ts_quantile: [2, 3],
  ts_returns: [2, 3],
  ts_regression: [3, 5],
  // Group neutralization & ranking
  group_rank: [2, 2],
  group_zscore: [2, 2],
  group_neutralize: [2, 2],
  group_scale: [2, 2],
  group_mean: [3, 3],
  group_std_dev: [2, 2],
  group_backfill: [3, 4],
  // Vector & math
  signed_power: [2, 2],
  power: [2, 2],
  abs: [1, 1],
  log: [1, 1],
  sqrt: [1, 1],
  sign: [1, 1],
  add: [2, 4],
  subtract: [2, 2],
  multiply: [2, 4],
  divide: [2, 2],
  vector_neut: [2, 2],
  vec_avg: [1, 1],
  vec_sum: [1, 1],
  hump: [1, 2],
  trade_when: [3, 3],
};

class ExpressionParser {
  private tokens: string[] = [];
  private index = 0;

  constructor(
    expression: string,
    private fields: Set<string>,
    private arities: Record<string, [number, number]>
  ) {
    const tokenRe = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|([(),\-+/*]))/y;
    tokenRe.lastIndex = 0;
    while (tokenRe.lastIndex < expression.length) {
      const m = tokenRe.exec(expression);
      if (!m) {
        const rest = expression.slice(tokenRe.lastIndex);
        if (/^\s+$/.test(rest)) break;
        throw new Error(`Token no permitido cerca de '${rest.slice(0, 12)}'`);
      }
      this.tokens.push(m[1] ?? m[2] ?? m[3]);
    }
  }

  private peek(): string | null {
    return this.index < this.tokens.length ? this.tokens[this.index] : null;
  }

  private pop(expected?: string): string {
    const token = this.peek();
    if (token === null || (expected !== undefined && token !== expected)) {
      throw new Error('Expresión incompleta o mal formada');
    }
    this.index++;
    return token;
  }

  parse(): void {
    this.additive();
    if (this.peek() !== null) throw new Error('Tokens sobrantes');
  }

  private additive(): void {
    this.multiplicative();
    while (this.peek() === '+' || this.peek() === '-') {
      this.pop();
      this.multiplicative();
    }
  }

  private multiplicative(): void {
    this.primary();
    while (this.peek() === '*' || this.peek() === '/') {
      this.pop();
      this.primary();
    }
  }

  private primary(): void {
    if (this.peek() === '-') {
      this.pop('-');
      this.primary();
      return;
    }
    if (this.peek() === '(') {
      this.pop('(');
      this.additive();
      this.pop(')');
      return;
    }
    const token = this.pop();
    if (/^\d+(?:\.\d+)?$/.test(token)) return;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(token)) {
      throw new Error(`Operando no válido: ${token}`);
    }
    if (this.peek() === '(') {
      if (!(token in this.arities)) {
        throw new Error(`Operador no permitido: ${token}`);
      }
      this.pop('(');
      let count = 0;
      if (this.peek() !== ')') {
        while (true) {
          this.additive();
          count++;
          if (this.peek() !== ',') break;
          this.pop(',');
        }
      }
      this.pop(')');
      const [low, high] = this.arities[token];
      if (count < low || count > high) {
        throw new Error(`Aridad incorrecta para ${token}: se esperaban ${low}..${high}, recibidos ${count}`);
      }
    } else if (!this.fields.has(token) && !BRAIN_GROUP_FIELDS.includes(token)) {
      throw new Error(`Campo no declarado: ${token}`);
    }
  }
}

export class AlphaGenerator {
  readonly fields: string[];
  readonly lookbacks: number[];
  readonly operators: Record<string, [number, number]>;
  readonly groupField: string;

  constructor(
    fields: string[],
    lookbacks: number[] = [5, 10, 20, 60],
    operators: Record<string, [number, number]> = OPERATOR_ARITIES,
    groupField = 'subindustry'
  ) {
    const cleanFields = Array.from(new Set(fields.map((f) => String(f).trim()).filter(Boolean)));
    const cleanLookbacks = Array.from(new Set(lookbacks.map((n) => Math.trunc(Number(n))))).sort(
      (a, b) => a - b
    );
    if (!cleanFields.length) throw new Error('Debe declararse al menos un campo/factor disponible.');
    if (!cleanLookbacks.length || cleanLookbacks.some((n) => !Number.isFinite(n) || n < 1)) {
      throw new Error('lookbacks debe contener enteros positivos.');
    }
    if (cleanFields.some((f) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(f))) {
      throw new Error('Los nombres de campo deben ser identificadores simples.');
    }
    this.fields = cleanFields;
    this.lookbacks = cleanLookbacks;
    this.operators = { ...operators };
    this.groupField = BRAIN_GROUP_FIELDS.includes(groupField) ? groupField : 'subindustry';
  }

  validateExpression(expression: string): { valid: boolean; error?: string } {
    if (!expression || !expression.trim()) {
      return { valid: false, error: 'La expresión está vacía.' };
    }
    try {
      new ExpressionParser(expression.trim(), new Set(this.fields), this.operators).parse();
      return { valid: true };
    } catch (err) {
      return { valid: false, error: err instanceof Error ? err.message : 'Expresión inválida' };
    }
  }

  generate(includeAdvanced = true): AlphaCandidate[] {
    const map = new Map<string, AlphaCandidate>();
    const g = this.groupField;

    for (const field of this.fields) {
      for (const window of this.lookbacks) {
        const templates: [string, string, Record<string, string | number>][] = [
          [`rank(ts_delta(${field}, ${window}))`, 'momentum', { field, lookback: window, direction: 'positive' }],
          [`rank(-ts_delta(${field}, ${window}))`, 'reversal', { field, lookback: window, direction: 'negative' }],
          [`rank(ts_zscore(${field}, ${window}))`, 'relative_deviation', { field, lookback: window }],
          [`rank(ts_mean(${field}, ${window}))`, 'smoothed_level', { field, lookback: window }],
          [`rank(ts_std_dev(${field}, ${window}))`, 'volatility', { field, lookback: window }],
          [`ts_rank(${field}, ${window})`, 'time_series_rank', { field, lookback: window }],
        ];

        if (includeAdvanced) {
          templates.push(
            [
              `group_neutralize(ts_decay_linear(rank(ts_delta(${field}, ${window})), ${Math.max(3, Math.round(window / 2))}), ${g})`,
              'group_neutralized_momentum',
              { field, lookback: window, group: g },
            ],
            [
              `group_rank(-ts_av_diff(${field}, ${window}), ${g})`,
              'group_ranked_reversion',
              { field, lookback: window, group: g },
            ],
            [
              `group_zscore(ts_decay_linear(${field}, ${window}), ${g})`,
              'linear_decay_zscore',
              { field, lookback: window, group: g },
            ],
            [
              `scale(winsorize(rank(ts_zscore(${field}, ${window})), 4))`,
              'winsorized_zscore',
              { field, lookback: window },
            ]
          );
        }

        for (const [expression, family, parameters] of templates) {
          if (this.validateExpression(expression).valid && !map.has(expression)) {
            map.set(expression, { expression, family, parameters });
          }
        }
      }
    }

    for (let i = 0; i < this.fields.length; i++) {
      for (let j = i + 1; j < this.fields.length; j++) {
        const left = this.fields[i];
        const right = this.fields[j];
        for (const window of this.lookbacks) {
          const expression = `rank(ts_corr(${left}, ${right}, ${window}))`;
          if (this.validateExpression(expression).valid && !map.has(expression)) {
            map.set(expression, {
              expression,
              family: 'cross_factor_correlation',
              parameters: { field_1: left, field_2: right, lookback: window },
            });
          }
          if (includeAdvanced) {
            const spread = `group_neutralize(rank(ts_zscore(${left}, ${window})) - rank(ts_zscore(${right}, ${window})), ${g})`;
            if (this.validateExpression(spread).valid && !map.has(spread)) {
              map.set(spread, {
                expression: spread,
                family: 'cross_factor_spread',
                parameters: { field_1: left, field_2: right, lookback: window, group: g },
              });
            }
          }
        }
      }
    }
    return Array.from(map.values());
  }

  mutateLookback(candidate: AlphaCandidate, newLookback: number): AlphaCandidate {
    const next = Math.trunc(newLookback);
    if (!Number.isFinite(next) || next < 1) {
      throw new Error('new_lookback debe ser positivo.');
    }
    const old = candidate.parameters.lookback;
    if (old === undefined || old === null) {
      throw new Error('La Alpha no contiene un parámetro lookback modificable.');
    }
    const re = new RegExp(`(?<![A-Za-z0-9_])${Math.trunc(Number(old))}(?=\\))`, 'g');
    const expression = candidate.expression.replace(re, String(next));
    if (expression === candidate.expression || !this.validateExpression(expression).valid) {
      throw new Error('No fue posible aplicar una mutación válida de lookback.');
    }
    return {
      expression,
      family: candidate.family,
      parameters: { ...candidate.parameters, lookback: next },
    };
  }
}

export function extractOperators(expression: string): string[] {
  const ops: string[] = [];
  const re = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expression)) !== null) {
    if (!ops.includes(m[1])) ops.push(m[1]);
  }
  return ops;
}

export function inferFamily(operators: string[], expression = ''): string {
  if (operators.includes('group_neutralize') && operators.includes('ts_delta')) return 'group_neutralized_momentum';
  if (operators.includes('group_rank') && operators.includes('ts_av_diff')) return 'group_ranked_reversion';
  if (operators.includes('ts_corr')) return 'cross_factor_correlation';
  if (operators.includes('ts_delta') && /-\s*ts_delta\s*\(/.test(expression)) return 'reversal';
  if (operators.includes('ts_std_dev')) return 'volatility';
  if (operators.includes('ts_delta')) return 'momentum';
  if (operators.includes('ts_decay_linear')) return 'linear_decay_zscore';
  if (operators.includes('ts_mean')) return 'smoothed_level';
  if (operators.includes('ts_zscore')) return 'relative_deviation';
  if (operators.includes('ts_rank')) return 'time_series_rank';
  return 'other';
}
