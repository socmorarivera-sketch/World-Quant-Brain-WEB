import { useState } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Cell,
} from 'recharts';
import { Play, AlertCircle, CheckCircle2, Ban, Upload } from 'lucide-react';
import type { PipelineOutput } from '../lib/types';

interface PipelineViewProps {
  result: PipelineOutput | null;
  loading: boolean;
  onRunPipeline: (payload: Record<string, unknown>) => Promise<void>;
  error: string | null;
}

function covColor(val: number, maxAbs: number): string {
  if (maxAbs <= 0) return 'transparent';
  const ratio = Math.min(1, Math.abs(val) / maxAbs);
  if (val >= 0) return `rgba(29, 78, 216, ${(0.08 + ratio * 0.52).toFixed(2)})`;
  return `rgba(220, 38, 38, ${(0.08 + ratio * 0.45).toFixed(2)})`;
}

/** Parses a long-format CSV (date, asset, [close], [target_return], factor_1, ...) into PipelineInput. */
function parsePanelCsv(csvText: string) {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 30) {
    throw new Error('Provide a header row and enough historical observations (>= 30 rows).');
  }
  const headers = lines[0].split(',').map((h) => h.trim());
  const dateIdx = headers.findIndex((h) => h.toLowerCase() === 'date');
  const assetIdx = headers.findIndex((h) =>
    ['asset', 'ticker', 'symbol'].includes(h.toLowerCase())
  );
  const targetIdx = headers.findIndex((h) =>
    ['target_return', 'return', 'returns', 'fwd_return'].includes(h.toLowerCase())
  );
  const closeIdx = headers.findIndex((h) => h.toLowerCase() === 'close');

  if (dateIdx < 0 || assetIdx < 0) {
    throw new Error('CSV requires at least `date` and `asset` (or `ticker`/`symbol`) columns.');
  }
  if (targetIdx < 0 && closeIdx < 0) {
    throw new Error('CSV requires either `target_return` (or `returns`) or `close` to derive returns.');
  }

  const excludedIdx = new Set([dateIdx, assetIdx, targetIdx, closeIdx].filter((i) => i >= 0));
  const featureCols = headers.filter((_, idx) => !excludedIdx.has(idx));
  if (!featureCols.length) {
    throw new Error('CSV must include at least one numeric factor column besides date/asset/target.');
  }

  interface RawRow {
    date: string;
    asset: string;
    close?: number;
    target_return?: number;
    factors: Record<string, number>;
  }

  const rows: RawRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(',').map((p) => p.trim());
    const date = parts[dateIdx];
    const asset = parts[assetIdx];
    if (!date || !asset) continue;
    const factors: Record<string, number> = {};
    let valid = true;
    headers.forEach((h, idx) => {
      if (excludedIdx.has(idx)) return;
      const v = Number(parts[idx]);
      if (!Number.isFinite(v)) valid = false;
      factors[h] = v;
    });
    if (!valid) continue;
    rows.push({
      date,
      asset,
      close: closeIdx >= 0 ? Number(parts[closeIdx]) : undefined,
      target_return: targetIdx >= 0 ? Number(parts[targetIdx]) : undefined,
      factors,
    });
  }

  // Group by asset to compute next-day log returns if target_return missing
  const byAsset = new Map<string, RawRow[]>();
  for (const r of rows) {
    const list = byAsset.get(r.asset) ?? [];
    list.push(r);
    byAsset.set(r.asset, list);
  }
  for (const list of byAsset.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 0; i < list.length; i++) {
      if (list[i].target_return === undefined && closeIdx >= 0 && i > 0) {
        const prev = list[i - 1].close!;
        const cur = list[i].close!;
        if (prev > 0 && cur > 0) list[i].target_return = Math.log(cur / prev);
      }
    }
  }

  const validRows = rows.filter(
    (r) => typeof r.target_return === 'number' && Number.isFinite(r.target_return)
  );
  const dates = Array.from(new Set(validRows.map((r) => r.date))).sort();
  const assets = Array.from(new Set(validRows.map((r) => r.asset))).sort();
  if (dates.length < 30 || assets.length < 2) {
    throw new Error(`Parsed ${dates.length} dates and ${assets.length} assets; need >= 30 dates and >= 2 assets.`);
  }

  // Build aligned returnsWide matrix and synthetic benchmark index from equal-weighted returns
  const retLookup = new Map<string, number>();
  for (const r of validRows) retLookup.set(`${r.date}\0${r.asset}`, r.target_return!);

  const completeDates = dates.filter((d) =>
    assets.every((a) => retLookup.has(`${d}\0${a}`))
  );
  const returnsValues = completeDates.map((d) => assets.map((a) => retLookup.get(`${d}\0${a}`)!));
  const marketReturns = returnsValues.map((row) => row.reduce((s, v) => s + v, 0) / row.length);

  let level = 100;
  const regimeSeries = completeDates.map((d, i) => {
    level *= Math.exp(marketReturns[i]);
    return { date: d, close: Number(level.toFixed(4)) };
  });

  const featurePanel = validRows.map((r) => ({
    date: r.date,
    asset: r.asset,
    target_return: r.target_return!,
    ...r.factors,
  }));

  return {
    regimeSeries,
    featurePanel,
    featureCols,
    returnsWide: {
      dates: completeDates,
      assets,
      values: returnsValues,
      marketReturns,
    },
  };
}

export function PipelineView({ result, loading, onRunPipeline, error }: PipelineViewProps) {
  const [dataSource, setDataSource] = useState<'sample' | 'csv'>('sample');
  const [csvText, setCsvText] = useState('');
  const [csvError, setCsvError] = useState<string | null>(null);
  const [csvMeta, setCsvMeta] = useState<string | null>(null);

  const [seed, setSeed] = useState(2026);
  const [tThreshold, setTThreshold] = useState(2.0);
  const [degreesOfFreedom, setDegreesOfFreedom] = useState(5);
  const [numSimulations, setNumSimulations] = useState(60);
  const [riskAversion, setRiskAversion] = useState(3.0);
  const [lookback, setLookback] = useState(18);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result ?? '');
      setCsvText(content);
      setCsvError(null);
      setCsvMeta(`Loaded ${file.name} (${Math.round(content.length / 1024)} KB)`);
    };
    reader.readAsText(file);
  };

  const handleRun = async () => {
    setCsvError(null);
    const options = {
      m1: { lookback, initialTrainSize: dataSource === 'csv' ? 25 : undefined },
      m4: { tThreshold },
      m6: { degreesOfFreedom, numSimulations, riskAversion, randomState: seed },
    };

    if (dataSource === 'csv') {
      try {
        const parsed = parsePanelCsv(csvText);
        await onRunPipeline({
          useSample: false,
          input: parsed,
          options: {
            ...options,
            m1: {
              lookback: Math.min(lookback, Math.floor(parsed.regimeSeries.length / 4)),
              initialTrainSize: Math.max(15, Math.floor(parsed.regimeSeries.length * 0.35)),
              minCalibrationObs: 10,
            },
            m2: { cv: Math.min(4, Math.max(2, Math.floor(parsed.regimeSeries.length / 15))), l1Ratio: 0.5 },
            m3: { seqLen: 4, initialTrainFraction: 0.5, refitEvery: 10 },
          },
        });
      } catch (e) {
        setCsvError(e instanceof Error ? e.message : 'Invalid CSV panel');
      }
      return;
    }

    await onRunPipeline({ useSample: true, seed, options });
  };

  const m2Data = result
    ? Object.entries(result.m2.featureWeights)
        .map(([feature, weight]) => ({ feature, weight: Number(weight.toFixed(6)) }))
        .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
    : [];

  const m6Data = result?.m6
    ? result.m6.assets
        .map((asset) => ({
          asset,
          weightPct: Number((result.m6!.weights[asset] * 100).toFixed(2)),
          stdPct: Number((result.m6!.weightStd[asset] * 100).toFixed(2)),
        }))
        .sort((a, b) => b.weightPct - a.weightPct)
    : [];

  const maxCov = result
    ? Math.max(...result.m5.covariance.flatMap((row) => row.map((v) => Math.abs(v))), 1e-12)
    : 1;

  return (
    <div className="space-y-6">
      {/* Control Strip */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">
              Six-Module Quantitative Pipeline
            </h2>
            <p className="text-xs text-slate-500">
              M1 LSTAR · M2 Elastic Net (ρ = 0.5) · M3 Walk-Forward Ensemble + ZFR · M4 Fama-MacBeth · M5 Ledoit-Wolf CAPM · M6 REF t-Student
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md">
              <button
                type="button"
                onClick={() => setDataSource('sample')}
                className={`px-2.5 py-1 text-[11px] font-medium rounded cursor-pointer ${
                  dataSource === 'sample' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Sample Panel
              </button>
              <button
                type="button"
                onClick={() => setDataSource('csv')}
                className={`px-2.5 py-1 text-[11px] font-medium rounded cursor-pointer ${
                  dataSource === 'csv' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Upload Historical CSV
              </button>
            </div>
            <button
              type="button"
              onClick={handleRun}
              disabled={loading}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {loading ? 'Running...' : dataSource === 'csv' ? 'Run CSV Pipeline' : 'Run Sample Pipeline'}
            </button>
          </div>
        </div>

        {dataSource === 'csv' && (
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-700">
                Long-format CSV with <span className="font-mono">date, asset, close</span> (or{' '}
                <span className="font-mono">target_return</span>) plus numeric factor columns.
              </p>
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                Choose CSV File
                <input type="file" accept=".csv,text/csv" onChange={handleFileChange} className="hidden" />
              </label>
            </div>
            {csvMeta && <p className="text-[11px] font-mono text-emerald-700">{csvMeta}</p>}
            <textarea
              rows={4}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder="date,asset,close,momentum_5d,value_score&#10;2025-01-02,AAPL,242.5,0.45,-0.12&#10;..."
              className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
            {csvError && <p className="text-xs text-red-700">{csvError}</p>}
          </div>
        )}

        <div className="pt-3 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Dataset seed</span>
            <input
              type="number"
              value={seed}
              onChange={(e) => setSeed(Number(e.target.value) || 2026)}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">M1 lookback</span>
            <input
              type="number"
              min={5}
              max={40}
              value={lookback}
              onChange={(e) => setLookback(Number(e.target.value) || 18)}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">M4 t-threshold</span>
            <input
              type="number"
              step={0.1}
              min={0.5}
              value={tThreshold}
              onChange={(e) => setTThreshold(Number(e.target.value) || 2.0)}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">M6 t-Student df</span>
            <input
              type="number"
              min={3}
              max={30}
              value={degreesOfFreedom}
              onChange={(e) => setDegreesOfFreedom(Number(e.target.value) || 5)}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">M6 MC paths</span>
            <input
              type="number"
              min={10}
              max={250}
              value={numSimulations}
              onChange={(e) => setNumSimulations(Number(e.target.value) || 60)}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">M6 risk aversion</span>
            <input
              type="number"
              step={0.5}
              min={0.5}
              value={riskAversion}
              onChange={(e) => setRiskAversion(Number(e.target.value) || 3.0)}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </label>
        </div>

        {error && (
          <div className="flex items-center gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </section>

      {!result && !loading && (
        <section className="bg-white border border-slate-200 rounded-lg p-12 text-center">
          <h3 className="text-sm font-semibold text-slate-900">No pipeline run yet</h3>
          <p className="mt-1.5 text-xs text-slate-500 max-w-md mx-auto">
            Upload your own historical panel CSV or run the synthetic 8-asset benchmark to inspect walk-forward LSTAR regimes, Elastic Net selection, Fama-MacBeth certification, Ledoit-Wolf shrinkage, and REF weights.
          </p>
          <button
            type="button"
            onClick={handleRun}
            className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            Run Sample Pipeline
          </button>
        </section>
      )}

      {loading && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
      )}

      {result && !loading && (
        <>
          {result.status === 'HALTED_AT_M4' && (
            <div className="flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-xs text-amber-900">
              <Ban className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
              <div>
                <p className="font-semibold">Pipeline halted at Module 4 certification gate</p>
                <p className="mt-0.5 text-amber-800">{result.haltReason}</p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-[11px] font-medium text-slate-500">M1 LSTAR threshold</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
                {(result.m1.finalThreshold * 100).toFixed(2)}%
              </p>
              <p className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                γ = {result.m1.finalGamma.toFixed(2)} · {result.m1.nOutOfSample} OOS days
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-[11px] font-medium text-slate-500">M2 Selected features</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
                {result.m2.selectedFeatures.length}
              </p>
              <p className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                α = {result.m2.bestAlpha.toExponential(2)} · ρ = {result.m2.l1Ratio}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-[11px] font-medium text-slate-500">M4 Fama-MacBeth t-stat</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
                {result.m4.tStat.toFixed(3)}
              </p>
              <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium">
                {result.m4.isCertified ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                    <span className="text-emerald-700">Certified (&gt; {result.m4.tThreshold})</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-3.5 h-3.5 text-amber-700" />
                    <span className="text-amber-700">Not certified (≤ {result.m4.tThreshold})</span>
                  </>
                )}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-[11px] font-medium text-slate-500">M5 Shrinkage intensity δ</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
                {result.m5.shrinkageIntensity.toFixed(3)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                {result.m5.nObservations} obs · {result.m5.assets.length} assets
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-[11px] font-medium text-slate-500">M6 REF Execution</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
                {result.elapsedMs} ms
              </p>
              <p className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                {result.m6 ? `${result.m6.numSimulations} paths · ν=${result.m6.degreesOfFreedom}` : 'Halted at M4'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
              <div className="mb-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  01. LSTAR Regime Probability & Market Price
                </h3>
                <p className="text-xs text-slate-500">
                  Walk-forward transition probability (right axis) vs benchmark price (left axis)
                </p>
              </div>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={result.m1.points} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={28} />
                    <YAxis yAxisId="price" domain={['auto', 'auto']} tick={{ fontSize: 10, fill: '#64748b' }} width={42} />
                    <YAxis yAxisId="prob" orientation="right" domain={[0, 1]} tick={{ fontSize: 10, fill: '#1d4ed8' }} width={34} />
                    <Tooltip contentStyle={{ fontSize: 11, borderColor: '#cbd5e1', borderRadius: 6 }} />
                    <Area yAxisId="prob" type="monotone" dataKey="regime_prob" name="Regime Prob" stroke="#1d4ed8" fill="#dbeafe" fillOpacity={0.6} strokeWidth={1.5} connectNulls={false} />
                    <Line yAxisId="price" type="monotone" dataKey="close" name="Market Close" stroke="#0f172a" dot={false} strokeWidth={1.6} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
              <div className="mb-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  02. Elastic Net Selected Coefficients
                </h3>
                <p className="text-xs text-slate-500">
                  Date-grouped expanding CV · {result.m2.trainingRows} rows
                </p>
              </div>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={m2Data} layout="vertical" margin={{ top: 8, right: 16, bottom: 0, left: 12 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                    <XAxis type="number" tick={{ fontSize: 10, fill: '#64748b' }} />
                    <YAxis type="category" dataKey="feature" width={108} tick={{ fontSize: 11, fill: '#334155', fontFamily: 'IBM Plex Mono' }} />
                    <ReferenceLine x={0} stroke="#64748b" />
                    <Tooltip contentStyle={{ fontSize: 11, borderColor: '#cbd5e1', borderRadius: 6 }} />
                    <Bar dataKey="weight" radius={[2, 2, 2, 2]}>
                      {m2Data.map((entry) => (
                        <Cell key={entry.feature} fill={entry.weight >= 0 ? '#1d4ed8' : '#dc2626'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
              <div className="mb-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  04. Fama-MacBeth Cross-Sectional Slopes γ₁(t)
                </h3>
                <p className="text-xs text-slate-500 font-mono tabular-nums">
                  λ̄ = {result.m4.lambdaMean.toFixed(6)} · SE = {result.m4.standardError.toFixed(6)} · n = {result.m4.nPeriods}
                </p>
              </div>
              <div className="h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={result.m4.periodSlopes} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#64748b' }} minTickGap={24} />
                    <YAxis tick={{ fontSize: 10, fill: '#64748b' }} width={48} />
                    <ReferenceLine y={0} stroke="#64748b" />
                    <ReferenceLine y={result.m4.lambdaMean} stroke="#1d4ed8" strokeDasharray="4 4" />
                    <Tooltip contentStyle={{ fontSize: 11, borderColor: '#cbd5e1', borderRadius: 6 }} />
                    <Bar dataKey="gamma_1" radius={[2, 2, 0, 0]}>
                      {result.m4.periodSlopes.map((s) => (
                        <Cell key={s.date} fill={s.gamma_1 >= 0 ? '#0f766e' : '#dc2626'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
              <div className="mb-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  06. REF Optimal Portfolio Weights
                </h3>
                <p className="text-xs text-slate-500">
                  {result.m6 ? 'Multivariate t-Student resampled average (sum = 100%, w ≥ 0)' : 'Halted at M4'}
                </p>
              </div>
              {result.m6 ? (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={m6Data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="asset" tick={{ fontSize: 11, fill: '#334155', fontFamily: 'IBM Plex Mono' }} />
                      <YAxis tick={{ fontSize: 10, fill: '#64748b' }} unit="%" width={40} />
                      <Tooltip contentStyle={{ fontSize: 11, borderColor: '#cbd5e1', borderRadius: 6 }} />
                      <Bar dataKey="weightPct" fill="#1d4ed8" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="h-60 flex items-center justify-center text-xs text-slate-500 border border-dashed border-slate-200 rounded">
                  Lower M4 t-threshold or adjust data to pass certification gate.
                </div>
              )}
            </div>
          </div>

          <section className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  05. Ledoit-Wolf CAPM Shrunk Covariance Matrix (×10⁴)
                </h3>
                <p className="text-xs text-slate-500">
                  Shrinkage intensity δ = {result.m5.shrinkageIntensity.toFixed(4)}
                </p>
              </div>
              <p className="text-[11px] text-slate-500 max-w-md">{result.m3.engineNote}</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono tabular-nums border-collapse">
                <thead>
                  <tr>
                    <th className="text-left py-2 px-2 text-slate-500 font-medium border-b border-slate-200">Asset</th>
                    <th className="text-right py-2 px-2 text-slate-500 font-medium border-b border-slate-200">β</th>
                    {result.m5.assets.map((a) => (
                      <th key={a} className="text-right py-2 px-2 text-slate-700 font-medium border-b border-slate-200">
                        {a}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.m5.assets.map((rowAsset, i) => (
                    <tr key={rowAsset} className="border-b border-slate-100 last:border-b-0">
                      <td className="py-2 px-2 font-medium text-slate-900">{rowAsset}</td>
                      <td className="py-2 px-2 text-right text-slate-600">{result.m5.betas[rowAsset].toFixed(2)}</td>
                      {result.m5.covariance[i].map((val, j) => (
                        <td
                          key={result.m5.assets[j]}
                          className="py-2 px-2 text-right text-slate-900"
                          style={{ backgroundColor: covColor(val, maxCov) }}
                        >
                          {(val * 10000).toFixed(2)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
