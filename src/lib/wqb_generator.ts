/**
 * Port of wqb_alpha_generator.py (parser, validator, generator, mutator).
 */

export interface AlphaCandidate {
  expression: string;
  family: string;
  parameters: Record<string, string | number>;
}

export const OPERATOR_ARITIES: Record<string, [number, number]> = {
  rank: [1, 1],
  zscore: [1, 1],
  ts_rank: [2, 2],
  ts_zscore: [2, 2],
  ts_delta: [2, 2],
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
  signed_power: [2, 2],
  abs: [1, 1],
  log: [1, 1],
  sqrt: [1, 1],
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
    const tokenRe = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|([(),\-]))/y;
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
    this.expression();
    if (this.peek() !== null) throw new Error('Tokens sobrantes');
  }

  private expression(): void {
    if (this.peek() === '-') {
      this.pop('-');
      this.expression();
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
          this.expression();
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
    } else if (!this.fields.has(token)) {
      throw new Error(`Campo no declarado: ${token}`);
    }
  }
}

export class AlphaGenerator {
  readonly fields: string[];
  readonly lookbacks: number[];
  readonly operators: Record<string, [number, number]>;

  constructor(
    fields: string[],
    lookbacks: number[] = [5, 10, 20, 60],
    operators: Record<string, [number, number]> = OPERATOR_ARITIES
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

  generate(): AlphaCandidate[] {
    const map = new Map<string, AlphaCandidate>();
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
  if (operators.includes('ts_corr')) return 'cross_factor_correlation';
  if (operators.includes('ts_delta') && /-\s*ts_delta\s*\(/.test(expression)) return 'reversal';
  if (operators.includes('ts_std_dev')) return 'volatility';
  if (operators.includes('ts_delta')) return 'momentum';
  if (operators.includes('ts_mean')) return 'smoothed_level';
  if (operators.includes('ts_zscore')) return 'relative_deviation';
  if (operators.includes('ts_rank')) return 'time_series_rank';
  return 'other';
}
