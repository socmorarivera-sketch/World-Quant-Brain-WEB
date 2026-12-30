/**
 * Server-side WorldQuant BRAIN Simulation API Adapter.
 * Direct TypeScript port of wqb_brain_api.py.
 * Credentials come strictly from process.env.WQ_BRAIN_USERNAME / WQ_BRAIN_PASSWORD.
 * Never calls /submit.
 */
import { BRAIN_METRIC_ALIASES, type AlphaRecord, type WQBStore } from './wqb_store.js';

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

export function brainEnvConfigured(): boolean {
  return Boolean(process.env.WQ_BRAIN_USERNAME && process.env.WQ_BRAIN_PASSWORD);
}

export async function simulateWithBrainAPI(
  store: WQBStore,
  alphaId: string,
  settings: Record<string, unknown> = {}
) {
  const username = process.env.WQ_BRAIN_USERNAME;
  const password = process.env.WQ_BRAIN_PASSWORD;
  if (!username || !password) {
    throw new Error(
      'Defina WQ_BRAIN_USERNAME y WQ_BRAIN_PASSWORD en las variables de entorno del servidor.'
    );
  }

  const alpha = store.getAlpha(alphaId);
  if (alpha.status !== 'GENERATED' && alpha.status !== 'EXPORTED') {
    throw new Error(`Solo se pueden enviar Alphas GENERATED/EXPORTED; estado actual: ${alpha.status}.`);
  }

  // Authenticate via Basic Auth
  const basicAuth = Buffer.from(`${username}:${password}`).toString('base64');
  const authRes = await fetch(`${BRAIN_BASE_URL}/authentication`, {
    method: 'POST',
    headers: { Authorization: `Basic ${basicAuth}` },
  });
  if (authRes.status === 401) {
    const challenge = (authRes.headers.get('www-authenticate') ?? '').toLowerCase();
    if (challenge.includes('persona')) {
      throw new Error(
        'BRAIN exige verificación biométrica/persona interactiva. Complete la verificación en el navegador y reintente.'
      );
    }
    throw new Error('BRAIN rechazó las credenciales (HTTP 401).');
  }
  if (!authRes.ok) {
    throw new Error(`No se pudo autenticar en BRAIN (HTTP ${authRes.status}).`);
  }
  const cookie = authRes.headers.get('set-cookie') ?? '';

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

  // Poll up to 90s for interactive request budget
  const deadline = Date.now() + 90_000;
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
    throw new Error('La simulación sigue en curso; el Alpha permanece EXPORTED para reanudar.');
  }

  const detailRes = await fetch(`${BRAIN_BASE_URL}/alphas/${brainAlphaId}`, {
    headers: { Cookie: cookie },
  });
  if (!detailRes.ok) {
    throw new Error(`No se pudo recuperar Alpha ${brainAlphaId} (HTTP ${detailRes.status}).`);
  }
  const alphaDetail = (await detailRes.json()) as Record<string, unknown>;
  const metrics = extractMetrics(alphaDetail);
  if (!Object.keys(metrics).length) {
    throw new Error('La simulación terminó sin métricas numéricas reconocidas.');
  }

  const ev = store.recordEvaluation(alphaId, 'BRAIN', metrics, {
    platform: 'WorldQuant BRAIN',
    brain_alpha_id: brainAlphaId,
    simulation_id: simulationId,
    progress_url: progressUrl,
    settings: payloadSettings,
    brain_status: alphaDetail.status,
  });

  store.recordEvent(alphaId, 'SIMULATED', {
    simulation_id: simulationId,
    brain_alpha_id: brainAlphaId,
    evaluation_id: ev.evaluation_id,
  });

  return {
    simulation_id: simulationId,
    brain_alpha_id: brainAlphaId,
    metrics,
    evaluation_id: ev.evaluation_id,
  };
}
