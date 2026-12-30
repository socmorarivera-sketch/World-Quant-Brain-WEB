import { useState } from 'react';
import { Upload, AlertCircle, CheckCircle2 } from 'lucide-react';
import type { EvaluationRecord } from '../lib/types';

interface MemoryViewProps {
  evaluations: EvaluationRecord[];
  onRefresh: () => Promise<void>;
}

const SAMPLE_BRAIN_CSV = `expression,region,universe,delay,date,sharpe,fitness,returns,turnover
rank(-ts_delta(close, 10)),USA,TOP3000,1,2026-11-01,1.82,1.15,0.124,0.22
rank(ts_zscore(volume, 20)),USA,TOP3000,1,2026-11-01,1.04,0.58,0.071,0.34`;

const SAMPLE_MARKET_CSV = `expression,region,universe,delay,date,forward_return,hit_rate
rank(-ts_delta(close, 10)),USA,TOP3000,1,2026-11-01,0.0068,0.56
rank(ts_zscore(volume, 20)),USA,TOP3000,1,2026-11-01,0.0021,0.51`;

function parseCsvText(raw: string): Record<string, unknown>[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) throw new Error('Provide a header row and at least one data row.');

  const splitRow = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitRow(lines[0]);
  return lines.slice(1).map((line) => {
    const vals = splitRow(line);
    const obj: Record<string, unknown> = {};
    headers.forEach((h, idx) => {
      obj[h] = vals[idx] ?? '';
    });
    return obj;
  });
}

export function MemoryView({ evaluations, onRefresh }: MemoryViewProps) {
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'BRAIN' | 'MARKET'>('ALL');
  const [importSource, setImportSource] = useState<'BRAIN' | 'MARKET'>('BRAIN');
  const [csvText, setCsvText] = useState(SAMPLE_BRAIN_CSV);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const filtered = evaluations.filter((e) => sourceFilter === 'ALL' || e.source === sourceFilter);

  const handleImport = async () => {
    setErr(null);
    setMsg(null);
    try {
      const rows = parseCsvText(csvText);
      const res = await fetch('/api/feedback/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: importSource, rows }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Import failed');
      setMsg(`Ingested ${data.ingested} ${importSource} evaluation records.`);
      await onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Invalid CSV input');
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Dual-Source Feedback Importer
            </h2>
            <p className="text-xs text-slate-500">
              Append-only storage strictly separating <span className="font-mono">BRAIN</span> simulation metrics from <span className="font-mono">MARKET</span> evaluation metrics.
            </p>
          </div>
          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md">
            {(['BRAIN', 'MARKET'] as const).map((src) => (
              <button
                key={src}
                type="button"
                onClick={() => {
                  setImportSource(src);
                  setCsvText(src === 'BRAIN' ? SAMPLE_BRAIN_CSV : SAMPLE_MARKET_CSV);
                  setMsg(null);
                  setErr(null);
                }}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                  importSource === src ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {src}
              </button>
            ))}
          </div>
        </div>

        <textarea
          rows={5}
          value={csvText}
          onChange={(e) => setCsvText(e.target.value)}
          className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-md bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
        />

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleImport}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Import into {importSource} Memory
          </button>
          {msg && (
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-700">
              <CheckCircle2 className="w-3.5 h-3.5" /> {msg}
            </span>
          )}
          {err && (
            <span className="inline-flex items-center gap-1.5 text-xs text-red-700">
              <AlertCircle className="w-3.5 h-3.5" /> {err}
            </span>
          )}
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Evaluation History ({filtered.length})
          </h3>
          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-md">
            {(['ALL', 'BRAIN', 'MARKET'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSourceFilter(s)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded cursor-pointer ${
                  sourceFilter === s ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {s === 'ALL' ? 'All Sources' : s}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <th className="text-left py-2.5 px-4 font-medium">Date</th>
                <th className="text-left py-2.5 px-3 font-medium">Source</th>
                <th className="text-left py-2.5 px-3 font-medium">Expression</th>
                <th className="text-left py-2.5 px-4 font-medium">Recorded Metrics</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-slate-500">
                    No evaluations recorded yet. Import CSV rows above or load the sample workspace.
                  </td>
                </tr>
              ) : (
                filtered.slice(0, 60).map((ev) => (
                  <tr key={ev.evaluation_id} className="border-b border-slate-100 last:border-b-0">
                    <td className="py-2 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {ev.observed_at.slice(0, 10)}
                    </td>
                    <td
                      className={`py-2 px-3 font-mono font-medium whitespace-nowrap ${
                        ev.source === 'BRAIN' ? 'text-blue-700' : 'text-teal-700'
                      }`}
                    >
                      {ev.source}
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-900 max-w-xs truncate">
                      {ev.expression || ev.alpha_id}
                    </td>
                    <td className="py-2 px-4 font-mono tabular-nums text-slate-700">
                      {Object.entries(ev.metrics)
                        .map(([k, v]) => `${k}: ${Number(v).toFixed(4)}`)
                        .join(' · ')}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
