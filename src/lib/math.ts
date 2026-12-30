/**
 * Shared numerical linear algebra, PRNG, and statistical helpers.
 * Pure TypeScript so modules run identically in Node.js with zero native addons.
 */

export function createRng(seed: number): () => number {
  let state = (seed >>> 0) || 0x12345678;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randNormal(rng: () => number): number {
  let u1 = rng();
  let u2 = rng();
  while (u1 <= 1e-15) u1 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

/** Marsaglia & Tsang gamma sampler for alpha >= 1, boosted for alpha < 1. */
export function randGamma(alpha: number, rng: () => number): number {
  if (alpha <= 0) throw new Error('Gamma shape must be positive.');
  if (alpha < 1) {
    const u = Math.max(rng(), 1e-15);
    return randGamma(alpha + 1, rng) * Math.pow(u, 1 / alpha);
  }
  const d = alpha - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  while (true) {
    const x = randNormal(rng);
    let v = 1 + c * x;
    if (v <= 0) continue;
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(Math.max(u, 1e-15)) < 0.5 * x * x + d * (1 - v + Math.log(v))) {
      return d * v;
    }
  }
}

export function randChiSquare(df: number, rng: () => number): number {
  return 2 * randGamma(df / 2, rng);
}

export function mean(values: number[]): number {
  if (values.length === 0) return NaN;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

export function variance(values: number[], ddof = 1): number {
  if (values.length <= ddof) return NaN;
  const m = mean(values);
  let ss = 0;
  for (let i = 0; i < values.length; i++) {
    const d = values[i] - m;
    ss += d * d;
  }
  return ss / (values.length - ddof);
}

export function std(values: number[], ddof = 1): number {
  const v = variance(values, ddof);
  return Number.isFinite(v) ? Math.sqrt(Math.max(0, v)) : NaN;
}

export function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function logspace(startExp: number, endExp: number, count: number): number[] {
  if (count <= 1) return [Math.pow(10, startExp)];
  const step = (endExp - startExp) / (count - 1);
  return Array.from({ length: count }, (_, i) => Math.pow(10, startExp + i * step));
}

export function cholesky(matrix: number[][]): number[][] {
  const n = matrix.length;
  const L: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = matrix[i][j];
      for (let k = 0; k < j; k++) sum -= L[i][k] * L[j][k];
      if (i === j) {
        if (sum <= 1e-14) {
          throw new Error('Matrix is not positive definite.');
        }
        L[i][j] = Math.sqrt(sum);
      } else {
        L[i][j] = sum / L[j][j];
      }
    }
  }
  return L;
}

/** Solve linear system A * x = b using Gaussian elimination with partial pivoting. */
export function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) throw new Error('Singular matrix in linear solver.');
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const pivot = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / pivot;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r][n];
    for (let c = r + 1; c < n; c++) sum -= M[r][c] * x[c];
    x[r] = sum / M[r][r];
  }
  return x;
}

/** Ordinary least squares with intercept: y = b0 + X * b. */
export function fitOLS(X: number[][], y: number[]): { intercept: number; coefs: number[] } {
  const n = X.length;
  const p = X[0]?.length ?? 0;
  if (n <= p + 1) throw new Error('Insufficient observations for OLS.');
  const k = p + 1;
  const XtX: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
  const Xty: number[] = new Array(k).fill(0);
  for (let i = 0; i < n; i++) {
    const row = X[i];
    const yi = y[i];
    XtX[0][0] += 1;
    Xty[0] += yi;
    for (let j = 0; j < p; j++) {
      const xij = row[j];
      XtX[0][j + 1] += xij;
      XtX[j + 1][0] += xij;
      Xty[j + 1] += xij * yi;
      for (let l = j; l < p; l++) {
        const prod = xij * row[l];
        XtX[j + 1][l + 1] += prod;
        if (l !== j) XtX[l + 1][j + 1] += prod;
      }
    }
  }
  // Tiny ridge safeguard for exact collinearity while preserving unbiased slopes
  for (let j = 0; j < k; j++) XtX[j][j] += 1e-10;
  const beta = solveLinearSystem(XtX, Xty);
  return { intercept: beta[0], coefs: beta.slice(1) };
}

/** Euclidean projection of vector v onto the probability simplex {w >= 0, sum(w) = 1}. */
export function projectSimplex(v: number[]): number[] {
  const n = v.length;
  const sorted = [...v].sort((a, b) => b - a);
  let cumsum = 0;
  let rho = 0;
  for (let j = 0; j < n; j++) {
    cumsum += sorted[j];
    const t = (cumsum - 1) / (j + 1);
    if (sorted[j] - t > 0) rho = j;
  }
  let sumRho = 0;
  for (let j = 0; j <= rho; j++) sumRho += sorted[j];
  const theta = (sumRho - 1) / (rho + 1);
  return v.map((val) => Math.max(0, val - theta));
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
