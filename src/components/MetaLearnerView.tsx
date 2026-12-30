import { useState } from 'react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, Cell } from 'recharts';
import { Play, Sparkles, AlertCircle } from 'lucide-react';
import type { MetaLearnerResult } from '../lib/types';

interface MetaLearnerViewProps {
  onRefreshWorkspace: () => Promise<void>;
}

function decisionColor(d: string): string {
  switch (d) {
    case 'EXPLORE_MORE':
      return 'text-emerald-700';
    case 'KEEP_EXPLORING':
      return 'text-blue-700';
    case 'MODIFY_OR_DEPRIORITIZE':
      return 'text-amber-700';
    case 'DISCARD_CANDIDATE':
      return 'text-red-700';
    default:
      return 'text-slate-500';
  }
}

function decisionBarFill(d: string): string {
  switch (d) {
    case 'EXPLORE_MORE':
      return '#059669';
    case 'KEEP_EXPLORING':
      return '#1d4ed8';
    case 'MODIFY_OR_DEPRIORITIZE':
      return '#d97706';
    case 'DISCARD_CANDIDATE':
      return '#dc2626';
    default:
      return '#94a3b8';
  }
}

export function MetaLearnerView({ onRefreshWorkspace }: MetaLearnerViewProps) {
  const [source, setSource] = useState<'BRAIN' | 'MARKET'>('BRAIN');
  const [minAlphas, setMinAlphas] = useState(2);
  const [minEvaluations, setMinEvaluations] = useState(2);
  const [discardBelow, setDiscardBelow] = useState(0.25);
  const [result, setResult] = useState<MetaLearnerResult | null>(null);
  const [proposeMsg, setProposeMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const metricProfile =
    source === 'BRAIN'
      ? {
          sharpe: { weight: 0.6, direction: 'max' as const },
          fitness: { weight: 0.4, direction: 'max' as const },
        }
      : {
          forward_return: { weight: 0.7, direction: 'max' as const },
          hit_rate: { weight: 0.3, direction: 'max' as const },
        };

  const handleAnalyze = async () => {
    setError(null);
    setProposeMsg(null);
    setLoading(true);
    try {
      const res = await fetch('/api/meta-learner/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source,
          metrics: metricProfile,
          minAlphas,
          minEvaluations,
          discardBelow,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Analysis failed');
      setResult(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Analysis failed');
    } finally {
      setLoading(false);
    }
  };

  const handlePropose = async () => {
    setError(null);
    setProposeMsg(null);
    try {
      const res = await fetch('/api/meta-learner/propose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source,
          metrics: metricProfile,
          fields: ['close', 'volume', 'returns'],
          lookbacks: [5, 10, 20, 40, 60],
          minAlphas,
          minEvaluations,
          discardBelow,
          maxCandidates: 20,
          mutateTopN: 4,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Proposal failed');
      setProposeMsg(data.message);
      await onRefreshWorkspace();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Proposal failed');
    }
  };

  const cohort = result?.cohorts[0];

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Meta-Learner & Learning Loop
            </h2>
            <p className="text-xs text-slate-500">
              Computes within-cohort, same-date cross-sectional percentile scores without mixing <span className="font-mono">BRAIN</span> and <span className="font-mono">MARKET</span> channels.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleAnalyze}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {loading ? 'Analyzing...' : 'Run Analysis'}
            </button>
            <button
              type="button"
              onClick={handlePropose}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Propose Next Candidates
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-3 border-t border-slate-100">
          <div className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Evidence channel</span>
            <div className="flex gap-1 bg-slate-100 p-1 rounded">
              {(['BRAIN', 'MARKET'] as const).map((src) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => setSource(src)}
                  className={`flex-1 py-1 text-xs font-medium rounded cursor-pointer ${
                    source === src ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  {src}
                </button>
              ))}
            </div>
          </div>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Min Alphas</span>
            <input
              type="number"
              min={2}
              value={minAlphas}
              onChange={(e) => setMinAlphas(Math.max(2, Number(e.target.value) || 2))}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Min Evaluations</span>
            <input
              type="number"
              min={2}
              value={minEvaluations}
              onChange={(e) => setMinEvaluations(Math.max(2, Number(e.target.value) || 2))}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Discard threshold</span>
            <input
              type="number"
              step={0.05}
              min={0.05}
              max={0.45}
              value={discardBelow}
              onChange={(e) => setDiscardBelow(Number(e.target.value) || 0.25)}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
            />
          </label>
        </div>

        <p className="text-[11px] text-slate-500 font-mono">
          Active profile ({source}):{' '}
          {Object.entries(metricProfile)
            .map(([k, v]) => `${k} (w=${v.weight}, ${v.direction})`)
            .join(' · ')}
        </p>

        {proposeMsg && <p className="text-xs text-emerald-700">{proposeMsg}</p>}
        {error && (
          <div className="flex items-center gap-2 text-xs text-red-700">
            <AlertCircle className="w-3.5 h-3.5" /> {error}
          </div>
        )}
      </section>

      {result && result.n_alphas === 0 && (
        <section className="bg-white border border-slate-200 rounded-lg p-10 text-center text-xs text-slate-500">
          {result.message || 'No evaluations match the selected source and metric profile.'}
        </section>
      )}

      {cohort && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <section className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-3">
                Family Percentile Ranking
              </h3>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={cohort.groups.family}
                    layout="vertical"
                    margin={{ top: 4, right: 16, bottom: 4, left: 24 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                    <XAxis type="number" domain={[0, 1]} tick={{ fontSize: 10, fill: '#64748b' }} />
                    <YAxis
                      type="category"
                      dataKey="group"
                      width={116}
                      tick={{ fontSize: 11, fill: '#334155', fontFamily: 'IBM Plex Mono' }}
                    />
                    <ReferenceLine x={0.5} stroke="#475569" strokeDasharray="3 3" />
                    <Tooltip
                      contentStyle={{ fontSize: 11, borderColor: '#cbd5e1', borderRadius: 6 }}
                      formatter={(val: unknown) => [Number(val).toFixed(3), 'Mean Percentile']}
                    />
                    <Bar dataKey="mean_score" radius={[2, 2, 2, 2]}>
                      {cohort.groups.family.map((row) => (
                        <Cell key={row.group} fill={decisionBarFill(row.decision)} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section className="lg:col-span-6 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-900">
                  Family & Transformation Decisions
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                      <th className="text-left py-2 px-4 font-medium">Group</th>
                      <th className="text-right py-2 px-3 font-medium">n</th>
                      <th className="text-right py-2 px-3 font-medium">Score</th>
                      <th className="text-left py-2 px-4 font-medium">Decision</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cohort.groups.family.map((row) => (
                      <tr key={row.group} className="border-b border-slate-100 last:border-b-0">
                        <td className="py-2 px-4 font-mono text-slate-900">{row.group}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                          {row.n_alphas}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-900">
                          {row.mean_score.toFixed(3)}
                        </td>
                        <td className={`py-2 px-4 font-medium ${decisionColor(row.decision)}`}>
                          {row.decision}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Individual Alpha Scores ({cohort.alpha_scores.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <th className="text-left py-2 px-4 font-medium">Expression</th>
                    <th className="text-left py-2 px-3 font-medium">Family</th>
                    <th className="text-right py-2 px-3 font-medium">Evals</th>
                    <th className="text-right py-2 px-3 font-medium">Mean Score</th>
                    <th className="text-right py-2 px-3 font-medium">95% CI</th>
                    <th className="text-left py-2 px-4 font-medium">Decision</th>
                  </tr>
                </thead>
                <tbody>
                  {cohort.alpha_scores.map((a) => (
                    <tr key={a.alpha_id} className="border-b border-slate-100 last:border-b-0">
                      <td className="py-2 px-4 font-mono text-slate-900 max-w-xs truncate">
                        {a.expression}
                      </td>
                      <td className="py-2 px-3 text-slate-600">{a.family}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                        {a.n_evaluations}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-900">
                        {a.mean_score.toFixed(3)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-500">
                        {a.ci95_lower !== null && a.ci95_upper !== null
                          ? `[${a.ci95_lower.toFixed(2)}, ${a.ci95_upper.toFixed(2)}]`
                          : '—'}
                      </td>
                      <td className={`py-2 px-4 font-medium ${decisionColor(a.decision)}`}>
                        {a.decision}
                      </td>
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
