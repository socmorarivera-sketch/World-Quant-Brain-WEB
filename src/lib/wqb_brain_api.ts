/**
 * Upgraded Server-Side WorldQuant BRAIN Simulation API Adapter.
 * Extracts real checks (LOW_SHARPE, SELF_CORRELATION, etc.), fetches PnL recordset
 * for local self-correlation screening, and supports safe batch simulation queues.
 * Never calls /submit.
 */
import {
  BRAIN_METRIC_ALIASES,
  type AlphaRecord,
  type BrainCheckItem,
  type WQBStore,
} from './wqb_store.js';

export const BRAIN_BASE_URL = 'https://api.worldquantbrain.com';

const DEFAULT_SETTINGS: Record<string, unknown> = {
  instrumentType: 'EQUITY',
  delay: 1,
  decay: 0,
  neutralization: 'INDUSTRY',
  truncation: 0.08,
  pasteurization: 'ON',
  unitHandling: 'VERIFY',
  nanHandling: 'OFF',
  language: 'FASTEXPR',
  visualization: false,
};

const SETTINGS_ALIASES: Record<string, string> = {
  instrument_type: 'instrumentType',
  instrumenttype: 'instrumentType',
  region: 'region',
  universe: 'universe',
  delay: 'delay',
  decay: 'decay',
  neutralization: 'neutralization',
  truncation: 'truncation',
  pasteurization: 'pasteurization',
  unit_handling: 'unitHandling',
  unithandling: 'unitHandling',
  nan_handling: 'nanHandling',
  nanhandling: 'nanHandling',
  max_trade: 'maxTrade',
  maxtrade: 'maxTrade',
  test_period: 'testPeriod',
  testperiod: 'testPeriod',
  language: 'language',
  visualization: 'visualization',
};

export function buildBrainPayload(
  alpha: Pick<AlphaRecord, 'expression' | 'config'>,
  overrides: Record<string, unknown> = {}
) {
  const expr = alpha.expression?.trim();
  if (!expr) throw new Error('El candidato requiere expression no vacía.');

  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  const combined: Record<string, unknown> = { ...(alpha.config || {}), ...overrides };
  for (const [key, value] of Object.entries(combined)) {
    const normalized = key.replace(/-/g, '_').toLowerCase();
    if (normalized.startsWith('_wqb_') || ['parent_id', 'operation', 'version'].includes(normalized)) {
      continue;
    }
    const apiKey = SETTINGS_ALIASES[normalized];
    if (apiKey && value !== undefined && value !== '') merged[apiKey] = value;
  }

  if (!merged.region || !merged.universe) {
    throw new Error('La configuración BRAIN requiere region y universe explícitos.');
  }
  const delay = Number(merged.delay);
  if (delay !== 0 && delay !== 1) throw new Error('delay debe ser 0 o 1.');
  merged.delay = delay;

  const truncation = Number(merged.truncation);
  if (!Number.isFinite(truncation) || truncation < 0 || truncation > 1) {
    throw new Error('truncation debe estar entre 0 y 1.');
  }
  merged.truncation = truncation;

  return { type: 'REGULAR', settings: merged, regular: expr };
}

function safeBrainUrl(location: string): string {
  const url = new URL(location, `${BRAIN_BASE_URL}/`);
  const base = new URL(BRAIN_BASE_URL);
  if (url.protocol !== 'https:' || url.host !== base.host) {
    throw new Error('BRAIN devolvió una URL de seguimiento fuera del dominio API autorizado.');
  }
  return url.toString();
}

function extractMetrics(alphaDetail: Record<string, unknown>): Record<string, number> {
  const metrics: Record<string, number> = {};
  const sources: [string, Record<string, unknown>][] = [['summary', alphaDetail]];
  for (const seg of ['is', 'os', 'train', 'test', 'in_sample', 'out_of_sample']) {
    const val = alphaDetail[seg];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      sources.push([seg, val as Record<string, unknown>]);
    }
  }
  for (const [seg, obj] of sources) {
    for (const [rawKey, val] of Object.entries(obj)) {
      const k = rawKey.trim().toLowerCase().replace(/[\s-]+/g, '_');
      const alias = BRAIN_METRIC_ALIASES[k];
      if (!alias || typeof val === 'boolean') continue;
      const num = Number(val);
      if (Number.isFinite(num)) {
        const key = seg === 'summary' || seg === 'is' ? alias : `${seg}_${alias}`;
        metrics[key] = num;
      }
    }
  }
  return metrics;
}

function extractChecks(alphaDetail: Record<string, unknown>): BrainCheckItem[] {
  const isObj = alphaDetail.is as Record<string, unknown> | undefined;
  const rawList = Array.isArray(isObj?.checks)
    ? isObj!.checks
    : Array.isArray(alphaDetail.checks)
    ? alphaDetail.checks
    : [];

  return rawList
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      name: String(item.name ?? 'UNKNOWN'),
      result: String(item.result ?? 'PENDING').toUpperCase(),
      limit: Number.isFinite(Number(item.limit)) ? Number(item.limit) : null,
      value: Number.isFinite(Number(item.value)) ? Number(item.value) : null,
    }));
}

function parsePnlRecordset(raw: unknown): { dates: string[]; values: number[] } | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { schema?: { properties?: { name: string }[] }; records?: unknown[][] };
  if (!Array.isArray(obj.records) || !obj.records.length) return null;

  const props = obj.schema?.properties?.map((p) => p.name.toLowerCase()) ?? ['date', 'pnl'];
  const dateIdx = props.indexOf('date') >= 0 ? props.indexOf('date') : 0;
  const pnlIdx = props.indexOf('pnl') >= 0 ? props.indexOf('pnl') : 1;

  const dates: string[] = [];
  const cum: number[] = [];
  for (const row of obj.records) {
    if (!Array.isArray(row)) continue;
    const d = String(row[dateIdx] ?? '').slice(0, 10);
    const v = Number(row[pnlIdx]);
    if (d && Number.isFinite(v)) {
      dates.push(d);
      cum.push(v);
    }
  }
  if (dates.length < 2) return null;
  // Convert cumulative PnL to daily increments for Pearson correlation
  const dailyDates: string[] = [];
  const dailyVals: number[] = [];
  for (let i = 1; i < cum.length; i++) {
    dailyDates.push(dates[i]);
    dailyVals.push(cum[i] - cum[i - 1]);
  }
  return { dates: dailyDates, values: dailyVals };
}

function getConfiguredCookie(): string {
  let raw = (process.env.WQ_BRAIN_COOKIE ?? '').trim();
  if (!raw) return '';
  if (/^cookie:\s*/i.test(raw)) raw = raw.replace(/^cookie:\s*/i, '').trim();

  // 1) JSON array export (e.g. Cookie-Editor extension): [{"name":"t","value":"...","domain":"..."}]
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : (parsed as { cookies?: unknown[] })?.cookies ?? [parsed];
      const pairs: string[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const name = String(rec.name ?? '').trim();
        const value = String(rec.value ?? '').trim();
        const domain = String(rec.domain ?? '').toLowerCase();
        if (!name || !value) continue;
        if (domain && !domain.includes('worldquantbrain')) continue;
        pairs.push(`${name}=${value}`);
      }
      if (pairs.length) return pairs.join('; ');
    } catch {
      // Fall through to other formats
    }
  }

  // 2) Strip outer quotes if wrapped
  if (
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    raw = raw.slice(1, -1).trim();
  }

  // 3) Netscape cookies.txt line(s): domain \t includeSub \t path \t secure \t expires \t name \t value
  if (raw.includes('\t')) {
    const pairs: string[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const cols = trimmed.split('\t').map((c) => c.trim());
      if (cols.length >= 7 && cols[0].toLowerCase().includes('worldquantbrain') && cols[5] && cols[6]) {
        pairs.push(`${cols[5]}=${cols[6]}`);
      }
    }
    if (pairs.length) return pairs.join('; ');
  }

  return raw.includes('=') ? raw : `t=${raw}`;
}

export function brainEnvConfigured(): boolean {
  return Boolean(
    getConfiguredCookie() ||
      (process.env.WQ_BRAIN_USERNAME && process.env.WQ_BRAIN_PASSWORD)
  );
}

function extractCookieHeader(headers: Headers): string {
  const list =
    typeof (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
      : [];
  const rawList = list.length ? list : [headers.get('set-cookie') ?? ''].filter(Boolean);
  const pairs = rawList
    .map((entry) => entry.split(';')[0]?.trim())
    .filter((pair): pair is string => Boolean(pair && pair.includes('=')));
  return pairs.join('; ');
}

function isWrappedInQuotes(s: string): boolean {
  return (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  );
}

export async function diagnoseBrainAuth() {
  const rawCookie = (process.env.WQ_BRAIN_COOKIE ?? '').trim();
  const cookieOverride = getConfiguredCookie();
  if (cookieOverride) {
    const cookieRes = await fetch(`${BRAIN_BASE_URL}/users/self`, {
      method: 'GET',
      headers: { Cookie: cookieOverride, Accept: 'application/json' },
    });
    const cookieText = await cookieRes.text().catch(() => '');

    const parsedNames = cookieOverride
      .split(';')
      .map((p) => p.split('=')[0]?.trim())
      .filter(Boolean);

    let jsonParseOk = false;
    let jsonDomains: string[] = [];
    let jsonNames: string[] = [];
    if (rawCookie.startsWith('[') || rawCookie.startsWith('{')) {
      try {
        const parsed = JSON.parse(rawCookie) as unknown;
        jsonParseOk = true;
        const list = Array.isArray(parsed)
          ? parsed
          : (parsed as { cookies?: unknown[] })?.cookies ?? [parsed];
        jsonNames = list
          .map((item) => String((item as Record<string, unknown>)?.name ?? ''))
          .filter(Boolean);
        jsonDomains = [
          ...new Set(
            list
              .map((item) => String((item as Record<string, unknown>)?.domain ?? ''))
              .filter(Boolean)
          ),
        ];
      } catch {
        jsonParseOk = false;
      }
    }

    return {
      ok: cookieRes.ok,
      mode: 'cookie',
      status: cookieRes.status,
      detail: cookieRes.ok
        ? 'COOKIE_VALID'
        : cookieText.slice(0, 160) || 'COOKIE_INVALID_OR_EXPIRED',
      cookieMeta: {
        rawLength: rawCookie.length,
        hasWhitespace: /\s/.test(rawCookie),
        startsWith: rawCookie[0] ?? '',
        jsonParseOk,
        jsonNames,
        jsonDomains,
        parsedNames,
        hasTCookie: parsedNames.includes('t'),
      },
    };
  }

  const rawUser = process.env.WQ_BRAIN_USERNAME ?? '';
  const rawPass = process.env.WQ_BRAIN_PASSWORD ?? '';
  const username = rawUser.trim();
  const password = rawPass.trim();
  if (!username || !password) {
    return {
      ok: false,
      mode: 'basic',
      status: 0,
      detail: 'MISSING_ENV_VARS',
      envMeta: { hasUser: Boolean(username), hasPass: Boolean(password) },
    };
  }
  const basicAuth = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  const authRes = await fetch(`${BRAIN_BASE_URL}/authentication`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      Accept: 'application/json',
      'User-Agent': 'WorldQuantBrainWorkbench/1.0',
    },
  });
  const text = await authRes.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  return {
    ok: authRes.ok,
    mode: 'basic',
    status: authRes.status,
    wwwAuthenticate: authRes.headers.get('www-authenticate'),
    detail: body?.detail ?? text.slice(0, 200),
    hasInquiry: Boolean(body?.inquiry),
    cookieCount: extractCookieHeader(authRes.headers).split('; ').filter(Boolean).length,
    envMeta: {
      userLooksLikeEmail: username.includes('@'),
      userHadWhitespace: rawUser !== username,
      passHadWhitespace: rawPass !== password,
      userWrappedInQuotes: isWrappedInQuotes(username),
      passWrappedInQuotes: isWrappedInQuotes(password),
      userHasNonAscii: /[^\x20-\x7E]/.test(username),
      passHasNonAscii: /[^\x20-\x7E]/.test(password),
      passLength: password.length,
    },
  };
}

async function authenticateBrain(): Promise<string> {
  const cookieOverride = getConfiguredCookie();
  if (cookieOverride) {
    return cookieOverride;
  }

  const username = (process.env.WQ_BRAIN_USERNAME ?? '').trim();
  const password = (process.env.WQ_BRAIN_PASSWORD ?? '').trim();
  if (!username || !password) {
    throw new Error(
      'Defina WQ_BRAIN_USERNAME y WQ_BRAIN_PASSWORD (o WQ_BRAIN_COOKIE) en las variables de entorno del servidor.'
    );
  }
  const basicAuth = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  const authRes = await fetch(`${BRAIN_BASE_URL}/authentication`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      Accept: 'application/json',
      'User-Agent': 'WorldQuantBrainWorkbench/1.0',
    },
  });
  if (authRes.status === 401) {
    const challenge = (authRes.headers.get('www-authenticate') ?? '').toLowerCase();
    const rawBody = await authRes.text().catch(() => '');
    let detail = '';
    let hasInquiry = false;
    try {
      const parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
      detail = String(parsed.detail ?? '').trim();
      hasInquiry = Boolean(parsed.inquiry);
    } catch {
      detail = rawBody.slice(0, 160).trim();
    }
    if (challenge.includes('persona') || hasInquiry || /persona|biometric/i.test(detail)) {
      throw new Error(
        'BRAIN exige verificación biométrica/persona interactiva. Complete la verificación en la web de WorldQuant BRAIN y reintente.'
      );
    }
    const suffix = detail ? ` Detalle: ${detail}.` : '';
    throw new Error(`BRAIN rechazó las credenciales (HTTP 401).${suffix}`);
  }
  if (!authRes.ok) {
    const rawBody = await authRes.text().catch(() => '');
    throw new Error(
      `No se pudo autenticar en BRAIN (HTTP ${authRes.status}). ${rawBody.slice(0, 180)}`.trim()
    );
  }
  return extractCookieHeader(authRes.headers);
}

export async function simulateWithBrainAPI(
  store: WQBStore,
  alphaId: string,
  settings: Record<string, unknown> = {},
  options: { fetchPnl?: boolean; cookie?: string } = {}
) {
  const alpha = store.getAlpha(alphaId);
  if (alpha.status !== 'GENERATED' && alpha.status !== 'EXPORTED') {
    throw new Error(`Solo se pueden enviar Alphas GENERATED/EXPORTED; estado actual: ${alpha.status}.`);
  }

  const cookie = options.cookie ?? (await authenticateBrain());
  let progressUrl: string;
  let simulationId: string;
  let payloadSettings = settings;

  if (alpha.status === 'GENERATED') {
    const payload = buildBrainPayload(alpha, settings);
    payloadSettings = payload.settings;
    const subRes = await fetch(`${BRAIN_BASE_URL}/simulations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(payload),
    });
    if (![200, 201, 202].includes(subRes.status)) {
      const txt = await subRes.text();
      throw new Error(`BRAIN rechazó la simulación (HTTP ${subRes.status}): ${txt.slice(0, 400)}`);
    }
    const loc = subRes.headers.get('location');
    if (!loc) throw new Error('BRAIN aceptó la petición sin devolver cabecera Location.');
    progressUrl = safeBrainUrl(loc);
    simulationId = new URL(progressUrl).pathname.replace(/\/$/, '').split('/').pop() || 'sim';
    store.recordEvent(alphaId, 'EXPORTED', {
      export_id: simulationId,
      progress_url: progressUrl,
      settings: payload.settings,
      platform: 'WorldQuant BRAIN',
    });
  } else {
    const exported = store.getEvents(alphaId).filter((e) => e.new_status === 'EXPORTED').pop();
    if (!exported?.evidence.progress_url) {
      throw new Error('Alpha EXPORTED sin URL de seguimiento persistida.');
    }
    progressUrl = safeBrainUrl(String(exported.evidence.progress_url));
    simulationId = String(exported.evidence.export_id);
  }

  const deadline = Date.now() + 15_000;
  let brainAlphaId: string | null = null;
  while (Date.now() < deadline) {
    const pollRes = await fetch(progressUrl, { headers: { Cookie: cookie } });
    const retryAfter = pollRes.headers.get('retry-after');
    if ([202, 429, 503].includes(pollRes.status) || retryAfter !== null) {
      const waitMs = Math.min(10_000, Math.max(1000, Number(retryAfter ?? 2) * 1000));
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    if (!pollRes.ok) {
      throw new Error(`Error consultando progreso de BRAIN (HTTP ${pollRes.status}).`);
    }
    const body = (await pollRes.json()) as Record<string, unknown>;
    const aid = body.alpha ?? body.alpha_id;
    if (aid) {
      brainAlphaId = String(aid);
      break;
    }
    const status = String(body.status ?? '').toUpperCase();
    if (['FAILED', 'ERROR', 'CANCELLED', 'CANCELED', 'FAIL', 'TIMEOUT'].includes(status)) {
      throw new Error(`La simulación BRAIN terminó con estado ${status}.`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (!brainAlphaId) {
    return {
      status: 'PENDING',
      simulation_id: simulationId,
      progress_url: progressUrl,
      message: 'La simulación sigue en curso en BRAIN; el Alpha permanece EXPORTED para reanudar.',
    };
  }

  const detailRes = await fetch(`${BRAIN_BASE_URL}/alphas/${brainAlphaId}`, {
    headers: { Cookie: cookie },
  });
  if (!detailRes.ok) {
    throw new Error(`No se pudo recuperar Alpha ${brainAlphaId} (HTTP ${detailRes.status}).`);
  }
  const alphaDetail = (await detailRes.json()) as Record<string, unknown>;
  const metrics = extractMetrics(alphaDetail);
  const checks = extractChecks(alphaDetail);
  if (!Object.keys(metrics).length) {
    throw new Error('La simulación terminó sin métricas numéricas reconocidas.');
  }

  // Optional PnL recordset download for local self-correlation matrix
  let pnlPointsSaved = 0;
  if (options.fetchPnl !== false) {
    try {
      const pnlRes = await fetch(`${BRAIN_BASE_URL}/alphas/${brainAlphaId}/recordsets/pnl`, {
        headers: { Cookie: cookie },
      });
      if (pnlRes.ok) {
        const parsed = parsePnlRecordset(await pnlRes.json());
        if (parsed) {
          store.savePnlSeries(alphaId, parsed.dates, parsed.values);
          pnlPointsSaved = parsed.dates.length;
        }
      }
    } catch {
      // Non-fatal if recordset is temporarily unavailable
    }
  }

  store.updateAlphaBrainData(alphaId, checks, brainAlphaId);

  const ev = store.recordEvaluation(alphaId, 'BRAIN', metrics, {
    platform: 'WorldQuant BRAIN',
    brain_alpha_id: brainAlphaId,
    simulation_id: simulationId,
    progress_url: progressUrl,
    settings: payloadSettings,
    brain_status: alphaDetail.status,
    checks,
  });

  store.recordEvent(alphaId, 'SIMULATED', {
    simulation_id: simulationId,
    brain_alpha_id: brainAlphaId,
    evaluation_id: ev.evaluation_id,
    checks_passed: checks.filter((c) => c.result === 'PASS').length,
    checks_total: checks.length,
  });

  return {
    simulation_id: simulationId,
    brain_alpha_id: brainAlphaId,
    metrics,
    checks,
    pnl_points_saved: pnlPointsSaved,
    evaluation_id: ev.evaluation_id,
  };
}

export async function simulateBatchWithBrainAPI(
  store: WQBStore,
  maxAlphas: number,
  settings: Record<string, unknown> = {}
) {
  const limit = Math.min(10, Math.max(1, Math.trunc(maxAlphas || 3)));
  const pending = store
    .listAlphas('EXPORTED')
    .concat(store.listAlphas('GENERATED'))
    .slice(0, limit);
  if (!pending.length) {
    return { processed: 0, results: [], errors: [] };
  }
  const cookie = await authenticateBrain();
  const results: unknown[] = [];
  const errors: { alpha_id: string; error: string }[] = [];

  for (const alpha of pending) {
    try {
      const res = await simulateWithBrainAPI(store, alpha.alpha_id, settings, {
        fetchPnl: true,
        cookie,
      });
      results.push({ alpha_id: alpha.alpha_id, ...res });
    } catch (e) {
      errors.push({
        alpha_id: alpha.alpha_id,
        error: e instanceof Error ? e.message : 'Simulation failed',
      });
    }
  }
  return { processed: results.length, results, errors };
}
