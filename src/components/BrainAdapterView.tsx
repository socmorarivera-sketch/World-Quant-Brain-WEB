import { useEffect, useState } from 'react';
import { Send, Eye, AlertCircle, CheckCircle2, ShieldAlert, Layers, Trash2, Copy, Check } from 'lucide-react';
import type { AlphaRecord, CorrelationMatrixResult } from '../lib/types';

interface BrainAdapterViewProps {
  alphas: AlphaRecord[];
  configured: boolean;
  onRefresh: () => Promise<void>;
  onPrune: (mode: 'non_brain' | 'unsimulated') => Promise<{ removedCount: number; remainingCount: number }>;
}

function corrBg(val: number | null): string {
  if (val === null) return 'transparent';
  const abs = Math.abs(val);
  if (abs >= 0.7) return 'rgba(220, 38, 38, 0.25)';
  if (abs >= 0.4) return 'rgba(217, 119, 6, 0.16)';
  return 'rgba(22, 163, 74, 0.10)';
}

export function BrainAdapterView({ alphas, configured, onRefresh, onPrune }: BrainAdapterViewProps) {
  const eligible = alphas.filter((a) => a.status === 'GENERATED' || a.status === 'EXPORTED');
  const selectable = [
    ...eligible,
    ...alphas.filter(
      (a) => a.status !== 'GENERATED' && a.status !== 'EXPORTED' && a.status !== 'RETIRED'
    ),
  ];
  const [selectedId, setSelectedId] = useState<string>(selectable[0]?.alpha_id ?? '');
  const [region, setRegion] = useState('USA');
  const [universe, setUniverse] = useState('TOP3000');
  const [delay, setDelay] = useState(1);
  const [neutralization, setNeutralization] = useState('SUBINDUSTRY');
  const [truncation, setTruncation] = useState(0.08);
  const [decay, setDecay] = useState(0);
  const [batchSize, setBatchSize] = useState(3);
  const [preview, setPreview] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);
  const [cleanMessage, setCleanMessage] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [corr, setCorr] = useState<CorrelationMatrixResult | null>(null);

  const activeAlpha =
    selectable.find((a) => a.alpha_id === selectedId) ?? selectable[0] ?? null;
  const activeId = activeAlpha?.alpha_id ?? '';
  const isResimulate =
    Boolean(activeAlpha) &&
    activeAlpha?.status !== 'GENERATED' &&
    activeAlpha?.status !== 'EXPORTED';
  const settings = { region, universe, delay, neutralization, truncation, decay };

  const parseJsonSafe = async (res: Response) => {
    const text = await res.text();
    if (!text) return {};
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      const snippet = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
      throw new Error(`El servidor respondió HTTP ${res.status} (no JSON): ${snippet || 'timeout o error de gateway'}`);
    }
  };

  const simulateOneWithResume = async (
    alphaId: string,
    labelPrefix = '',
    fallbackAlpha?: AlphaRecord | null
  ) => {
    let targetId = alphaId;
    const maxAttempts = 12;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      setProgressLabel(`${labelPrefix}polling (${attempt}/${maxAttempts})...`);
      let res: Response;
      let data: Record<string, unknown>;
      try {
        res = await fetch('/api/brain/simulate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ alphaId: targetId, settings, fetchPnl: true }),
        });
        data = await parseJsonSafe(res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (attempt < maxAttempts && /502|503|504|gateway|timeout/i.test(msg)) {
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        throw err;
      }
      if (
        !res.ok &&
        attempt === 1 &&
        fallbackAlpha &&
        String(data.error ?? '').includes('No existe Alpha')
      ) {
        const regRes = await fetch('/api/alphas', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expression: fallbackAlpha.expression,
            config: {
              ...fallbackAlpha.config,
              ...settings,
              instrument_type: fallbackAlpha.config?.instrument_type ?? 'EQUITY',
            },
            operation: fallbackAlpha.operation || 'manual_registration',
          }),
        });
        const regData = await parseJsonSafe(regRes);
        if (regRes.ok && regData.record) {
          targetId = (regData.record as AlphaRecord).alpha_id;
          setSelectedId(targetId);
          res = await fetch('/api/brain/simulate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ alphaId: targetId, settings, fetchPnl: true }),
          });
          data = await parseJsonSafe(res);
        }
      }
      if (!res.ok) throw new Error(String(data.error || `Simulation failed (HTTP ${res.status})`));
      if (data.status !== 'PENDING') return data;
    }
    return {
      status: 'PENDING',
      alpha_id: targetId,
      message: 'La simulación sigue en curso en BRAIN; quedó en EXPORTED para reanudar más tarde.',
    };
  };

  const loadCorr = () => {
    fetch('/api/brain/correlation')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setCorr(d);
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadCorr();
  }, [alphas]);

  const handlePreview = async () => {
    if (!activeId) return;
    setError(null);
    try {
      const res = await fetch('/api/brain/preview-payload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alphaId: activeId, settings }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok) {
        setError(String(data.error || 'Could not build payload'));
        return;
      }
      setPreview(JSON.stringify(data.payload, null, 2));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not build payload');
    }
  };

  const handleSimulate = async () => {
    if (!activeAlpha) return;
    setError(null);
    setResult(null);
    setLoading(true);
    try {
      let targetId = activeAlpha.alpha_id;
      if (isResimulate) {
        setProgressLabel('Creating new version with updated settings...');
        const cloneConfig = {
          ...activeAlpha.config,
          ...settings,
          instrument_type: activeAlpha.config?.instrument_type ?? 'EQUITY',
        };
        let cloneRes = await fetch('/api/alphas', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expression: activeAlpha.expression,
            config: cloneConfig,
            parentId: activeAlpha.alpha_id,
            operation: 'settings_tuning',
          }),
        });
        let cloneData = await parseJsonSafe(cloneRes);
        if (!cloneRes.ok && String(cloneData.error ?? '').includes('No existe Alpha padre')) {
          cloneRes = await fetch('/api/alphas', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              expression: activeAlpha.expression,
              config: cloneConfig,
              operation: 'settings_tuning',
            }),
          });
          cloneData = await parseJsonSafe(cloneRes);
        }
        if (!cloneRes.ok) {
          throw new Error(String(cloneData.error || 'Could not clone Alpha with new settings'));
        }
        const rec = cloneData.record as AlphaRecord;
        if (rec.status !== 'GENERATED' && rec.status !== 'EXPORTED') {
          throw new Error(
            'Ya existe una simulación con esa misma expresión y configuración. Cambia Decay (u otro ajuste) para crear una nueva.'
          );
        }
        targetId = rec.alpha_id;
        setSelectedId(targetId);
      }
      const data = await simulateOneWithResume(targetId, '', activeAlpha);
      setResult(JSON.stringify(data, null, 2));
      await onRefresh();
      loadCorr();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Simulation failed');
    } finally {
      setLoading(false);
      setProgressLabel(null);
    }
  };

  const handleBatch = async () => {
    const queue = eligible.slice(0, batchSize);
    if (!queue.length) return;
    setError(null);
    setResult(null);
    setLoading(true);
    const results: unknown[] = [];
    const errors: { alpha_id: string; error: string }[] = [];
    try {
      for (let i = 0; i < queue.length; i++) {
        const a = queue[i];
        try {
          const data = await simulateOneWithResume(a.alpha_id, `[${i + 1}/${queue.length}] `, a);
          results.push({ alpha_id: a.alpha_id, ...data });
          await onRefresh();
          loadCorr();
        } catch (e) {
          errors.push({
            alpha_id: a.alpha_id,
            error: e instanceof Error ? e.message : 'Simulation failed',
          });
        }
        setResult(JSON.stringify({ processed: results.length, total: queue.length, results, errors }, null, 2));
      }
    } finally {
      setLoading(false);
      setProgressLabel(null);
    }
  };

  const handleCleanUnused = async () => {
    setError(null);
    setCleanMessage(null);
    setCleaning(true);
    try {
      const { removedCount, remainingCount } = await onPrune('non_brain');
      setCleanMessage(
        removedCount > 0
          ? `Removed ${removedCount} unused candidate(s). Kept ${remainingCount} real BRAIN Alpha(s).`
          : 'No unused candidates to remove.'
      );
      setSelectedId('');
      loadCorr();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not clean unused candidates');
    } finally {
      setCleaning(false);
    }
  };

  const handleCopyJson = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = result;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(ta);
      }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const unusedCount = alphas.filter((a) => !a.brain_alpha_id).length;

  const parsedResult = (() => {
    if (!result) return null;
    try {
      return JSON.parse(result) as Record<string, unknown>;
    } catch {
      return null;
    }
  })();

  const singleMetrics =
    parsedResult && parsedResult.metrics && typeof parsedResult.metrics === 'object'
      ? (parsedResult.metrics as Record<string, number>)
      : null;

  const singleChecks =
    parsedResult && Array.isArray(parsedResult.checks)
      ? (parsedResult.checks as { name: string; result: string; value: number | null; limit: number | null }[])
      : null;

  return (
    <div className="space-y-8">
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">
              WorldQuant BRAIN Simulation Adapter
            </h2>
            <p className="text-xs text-slate-500">
              Simulate single Alphas, clone &amp; tune <span className="font-mono">decay</span>, fetch daily PnL, and inspect self-correlation. Never calls <span className="font-mono">/submit</span>.
            </p>
          </div>
          <div className="text-xs font-medium flex items-center gap-1.5 shrink-0">
            {configured ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                <span className="text-emerald-700">Connected</span>
              </>
            ) : (
              <>
                <ShieldAlert className="w-4 h-4 text-amber-700" />
                <span className="text-amber-700">Credentials not set</span>
              </>
            )}
          </div>
        </div>

        {!configured && (
          <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-4">
            Set <span className="font-mono font-medium">WQ_BRAIN_USERNAME</span> /{' '}
            <span className="font-mono font-medium">WQ_BRAIN_PASSWORD</span> or{' '}
            <span className="font-mono font-medium">WQ_BRAIN_COOKIE</span> in your server environment to enable live simulation calls.
          </div>
        )}

        {/* Step 1: Full-width Alpha selector */}
        <div className="pt-4 border-t border-slate-100 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-700">
              1. Alpha candidate
            </span>
            {unusedCount > 0 && (
              <button
                type="button"
                disabled={cleaning || loading}
                onClick={handleCleanUnused}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-50 rounded-md cursor-pointer"
                title="Deletes sample/unsimulated candidates without a real BRAIN ID"
              >
                <Trash2 className="w-3 h-3" />
                {cleaning ? 'Cleaning...' : `Clean unused (${unusedCount})`}
              </button>
            )}
          </div>
          {cleanMessage && (
            <p className="text-xs text-emerald-700">{cleanMessage}</p>
          )}
          <label className="block">
            <select
              value={activeId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm font-mono text-slate-900 border border-slate-300 rounded-md bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            >
              {selectable.length === 0 ? (
                <option value="">No Alphas loaded</option>
              ) : (
                selectable.map((a) => (
                  <option key={a.alpha_id} value={a.alpha_id}>
                    [{a.status}{a.brain_alpha_id ? ` · ${a.brain_alpha_id}` : ''}] {a.expression}
                  </option>
                ))
              )}
            </select>
          </label>
          {isResimulate && (
            <p className="text-xs text-slate-500">
              This Alpha is already simulated. Adjust <span className="font-medium text-slate-700">Decay</span> (or any setting below) and click <span className="font-medium text-slate-700">Clone &amp; Simulate</span> to test a new version here.
            </p>
          )}
        </div>

        {/* Step 2: Spacious 3x2 settings grid */}
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-slate-700">
            2. Simulation settings
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-600">Region</span>
              <input
                type="text"
                value={region}
                onChange={(e) => setRegion(e.target.value.toUpperCase())}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-600">Universe</span>
              <input
                type="text"
                value={universe}
                onChange={(e) => setUniverse(e.target.value.toUpperCase())}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-600">Neutralization</span>
              <select
                value={neutralization}
                onChange={(e) => setNeutralization(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md bg-white"
              >
                <option value="SUBINDUSTRY">SUBINDUSTRY</option>
                <option value="INDUSTRY">INDUSTRY</option>
                <option value="SECTOR">SECTOR</option>
                <option value="MARKET">MARKET</option>
                <option value="NONE">NONE</option>
              </select>
            </label>

            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-600">Delay</span>
              <input
                type="number"
                min={0}
                max={1}
                value={delay}
                onChange={(e) => setDelay(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md bg-white"
              />
              <span className="block text-[11px] text-slate-400">0 or 1 day lag</span>
            </label>
            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-800">Decay</span>
              <input
                type="number"
                min={0}
                value={decay}
                onChange={(e) => setDecay(Number(e.target.value) || 0)}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-blue-400 rounded-md bg-blue-50/40"
              />
              <span className="block text-[11px] text-slate-500">Smoothing days (e.g. 4, 6, 10)</span>
            </label>
            <label className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-600">Truncation</span>
              <input
                type="number"
                step={0.01}
                min={0}
                max={1}
                value={truncation}
                onChange={(e) => setTruncation(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md bg-white"
              />
              <span className="block text-[11px] text-slate-400">Max stock weight (0.08 = 8%)</span>
            </label>
          </div>
        </div>

        {/* Step 3: Action bar */}
        <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={!activeId || !configured || loading}
              onClick={handleSimulate}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md cursor-pointer"
            >
              <Send className="w-4 h-4" />
              {loading
                ? 'Running...'
                : isResimulate
                ? `Clone & Simulate (decay=${decay})`
                : 'Simulate Selected'}
            </button>
            <button
              type="button"
              disabled={!activeId}
              onClick={handlePreview}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md cursor-pointer"
            >
              <Eye className="w-4 h-4" />
              Preview Payload
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="text-xs text-slate-500">Batch qty:</span>
            <input
              type="number"
              min={1}
              max={10}
              value={batchSize}
              onChange={(e) => setBatchSize(Math.min(10, Math.max(1, Number(e.target.value) || 3)))}
              className="w-16 px-2.5 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
            />
            <button
              type="button"
              disabled={!eligible.length || !configured || loading}
              onClick={handleBatch}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md cursor-pointer"
            >
              <Layers className="w-4 h-4" />
              Run Batch Queue
            </button>
          </div>
        </div>

        {progressLabel && (
          <div className="text-xs font-mono text-blue-800 bg-blue-50 border border-blue-200 rounded-md px-4 py-2.5">
            {progressLabel}
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-4 py-3">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
      </section>

      {/* Readable Simulation Result */}
      {parsedResult && (
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Latest Simulation Result
              {parsedResult.brain_alpha_id ? (
                <span className="ml-2 font-mono text-xs text-slate-500">
                  ID: {String(parsedResult.brain_alpha_id)}
                </span>
              ) : null}
            </h3>
            <button
              type="button"
              onClick={handleCopyJson}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied!' : 'Copy JSON'}
            </button>
          </div>

          {singleMetrics && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              {[
                ['Sharpe', singleMetrics.sharpe?.toFixed(2)],
                ['Returns', singleMetrics.returns !== undefined ? `${(singleMetrics.returns * 100).toFixed(2)}%` : undefined],
                ['Turnover', singleMetrics.turnover !== undefined ? `${(singleMetrics.turnover * 100).toFixed(2)}%` : undefined],
                ['Fitness', singleMetrics.fitness?.toFixed(2)],
              ]
                .filter(([, v]) => v !== undefined)
                .map(([label, val]) => (
                  <div key={label as string} className="bg-slate-50 border border-slate-200 rounded-md px-4 py-3">
                    <span className="block text-[11px] font-medium text-slate-500">{label}</span>
                    <span className="block text-lg font-mono font-semibold tabular-nums text-slate-900 mt-0.5">
                      {val}
                    </span>
                  </div>
                ))}
            </div>
          )}

          {singleChecks && singleChecks.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-xs font-mono tabular-nums">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Check</th>
                    <th className="text-left px-3 py-2 font-medium">Result</th>
                    <th className="text-right px-3 py-2 font-medium">Value</th>
                    <th className="text-right px-3 py-2 font-medium">Limit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {singleChecks.map((c) => (
                    <tr key={c.name}>
                      <td className="px-3 py-2 text-slate-800">{c.name}</td>
                      <td
                        className={`px-3 py-2 font-semibold ${
                          c.result === 'PASS'
                            ? 'text-emerald-700'
                            : c.result === 'FAIL'
                            ? 'text-red-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {c.result}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-700">
                        {c.value !== null ? c.value.toFixed(3) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-500">
                        {c.limit !== null ? c.limit.toFixed(3) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <details className="text-xs">
            <summary className="cursor-pointer text-slate-600 hover:text-slate-900 font-medium">
              Show raw JSON response
            </summary>
            <div className="mt-2 relative">
              <button
                type="button"
                onClick={handleCopyJson}
                className="absolute top-2 right-2 inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                {copied ? 'Copied!' : 'Copy'}
              </button>
              <pre className="text-xs font-mono bg-slate-50 text-slate-800 border border-slate-200 rounded-md p-4 pr-20 overflow-x-auto">
                {result}
              </pre>
            </div>
          </details>
        </section>
      )}

      {/* Self-Correlation Matrix */}
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">
              Local PnL Self-Correlation Matrix
            </h3>
            <p className="text-xs text-slate-500">
              Highlights pairs with |r| ≥ 0.70 (red) or ≥ 0.40 (amber) to avoid redundant submissions.
            </p>
          </div>
          {corr?.maxPair && corr.alphaIds.length >= 2 && (
            <span className="text-xs font-mono tabular-nums text-slate-600">
              Max |r|: {Math.abs(corr.maxPair.corr).toFixed(3)}
            </span>
          )}
        </div>

        {!corr || corr.alphaIds.length < 2 ? (
          <p className="text-xs text-slate-500 py-8 text-center border border-dashed border-slate-200 rounded-md">
            Simulate at least 2 Alphas to inspect pairwise PnL self-correlation.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs font-mono tabular-nums border-collapse">
              <thead>
                <tr>
                  <th className="text-left py-2.5 px-3 text-slate-500 font-medium border-b border-slate-200">
                    Alpha
                  </th>
                  {corr.alphaIds.map((id) => (
                    <th key={id} className="text-right py-2.5 px-3 text-slate-600 font-medium border-b border-slate-200">
                      {id.slice(0, 6)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {corr.alphaIds.map((rowId, i) => (
                  <tr key={rowId} className="border-b border-slate-100 last:border-b-0">
                    <td className="py-2.5 px-3 text-slate-800 whitespace-nowrap" title={corr.labels[i]}>
                      {rowId.slice(0, 6)} · {corr.labels[i]}
                    </td>
                    {corr.matrix[i].map((val, j) => (
                      <td
                        key={corr.alphaIds[j]}
                        className="py-2.5 px-3 text-right text-slate-900"
                        style={{ backgroundColor: i === j ? '#f1f5f9' : corrBg(val) }}
                      >
                        {val !== null ? val.toFixed(2) : '—'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {preview && (
        <section className="bg-white border border-slate-200 rounded-lg p-6">
          <h3 className="text-sm font-semibold text-slate-900 mb-3">
            Generated <span className="font-mono">/simulations</span> Payload
          </h3>
          <pre className="text-xs font-mono bg-slate-900 text-slate-100 rounded-md p-4 overflow-x-auto">
            {preview}
          </pre>
        </section>
      )}
    </div>
  );
}
