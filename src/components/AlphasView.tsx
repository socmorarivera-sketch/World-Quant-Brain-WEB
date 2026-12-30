import { useEffect, useState } from 'react';
import { Check, AlertCircle, GitBranch, Sparkles, ArrowRight } from 'lucide-react';
import type { AlphaEventRecord, AlphaRecord, AlphaStatus } from '../lib/types';

interface AlphasViewProps {
  alphas: AlphaRecord[];
  events: AlphaEventRecord[];
  onRefresh: () => Promise<void>;
}

const STATUS_OPTIONS: ('ALL' | AlphaStatus)[] = [
  'ALL',
  'GENERATED',
  'EXPORTED',
  'SIMULATED',
  'CERTIFIED',
  'REJECTED',
  'RETIRED',
];

const NEXT_TRANSITIONS: Record<AlphaStatus, AlphaStatus[]> = {
  GENERATED: ['EXPORTED', 'REJECTED', 'RETIRED'],
  EXPORTED: ['SIMULATED', 'REJECTED', 'RETIRED'],
  SIMULATED: ['CERTIFIED', 'REJECTED', 'RETIRED'],
  CERTIFIED: ['RETIRED'],
  REJECTED: ['RETIRED'],
  RETIRED: [],
};

function statusTextColor(status: AlphaStatus): string {
  switch (status) {
    case 'CERTIFIED':
      return 'text-emerald-700';
    case 'SIMULATED':
      return 'text-blue-700';
    case 'EXPORTED':
      return 'text-indigo-700';
    case 'REJECTED':
      return 'text-red-700';
    case 'RETIRED':
      return 'text-slate-400';
    default:
      return 'text-slate-700';
  }
}

function checkColor(result: string): string {
  if (result === 'PASS') return 'text-emerald-700';
  if (result === 'FAIL') return 'text-red-700';
  if (result === 'WARNING') return 'text-amber-700';
  return 'text-slate-500';
}

export function AlphasView({ alphas, events, onRefresh }: AlphasViewProps) {
  const [filter, setFilter] = useState<'ALL' | AlphaStatus>('ALL');
  const [search, setSearch] = useState('');

  // Catalog presets
  const [presets, setPresets] = useState<Record<string, { label: string; fields: string[] }>>({});
  const [groupFields, setGroupFields] = useState<string[]>(['subindustry', 'industry', 'sector', 'market']);

  // Generator controls
  const [fieldsInput, setFieldsInput] = useState('close, volume, returns');
  const [lookbacksInput, setLookbacksInput] = useState('5, 10, 20');
  const [groupField, setGroupField] = useState('subindustry');
  const [includeAdvanced, setIncludeAdvanced] = useState(true);
  const [region, setRegion] = useState('USA');
  const [universe, setUniverse] = useState('TOP3000');
  const [delay, setDelay] = useState(1);
  const [genMessage, setGenMessage] = useState<string | null>(null);
  const [genError, setGenError] = useState<string | null>(null);

  // Validator controls
  const [exprInput, setExprInput] = useState('group_neutralize(ts_decay_linear(rank(-ts_delta(close, 10)), 5), subindustry)');
  const [valResult, setValResult] = useState<{ valid: boolean; error?: string } | null>(null);

  // Selected Alpha
  const [selected, setSelected] = useState<AlphaRecord | null>(null);
  const [targetStatus, setTargetStatus] = useState<AlphaStatus>('EXPORTED');
  const [evidenceValue, setEvidenceValue] = useState('');
  const [tStat, setTStat] = useState('2.45');
  const [threshold, setThreshold] = useState('2.0');
  const [mutateLookback, setMutateLookback] = useState('40');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/generator/catalog')
      .then((r) => r.json())
      .then((d) => {
        if (d.presets) setPresets(d.presets);
        if (Array.isArray(d.groupFields)) setGroupFields(d.groupFields);
      })
      .catch(() => {});
  }, []);

  const filtered = alphas.filter((a) => {
    if (filter !== 'ALL' && a.status !== filter) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        a.expression.toLowerCase().includes(q) ||
        a.alpha_id.toLowerCase().includes(q) ||
        String(a.config._wqb_family ?? a.operation).toLowerCase().includes(q)
      );
    }
    return true;
  });

  const handleValidate = async () => {
    setGenError(null);
    const fields = fieldsInput.split(',').map((s) => s.trim()).filter(Boolean);
    const res = await fetch('/api/generator/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expression: exprInput, fields }),
    });
    setValResult(await res.json());
  };

  const handleRegisterSingle = async () => {
    setGenError(null);
    setGenMessage(null);
    const res = await fetch('/api/alphas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expression: exprInput,
        config: { region, universe, delay, instrument_type: 'EQUITY', neutralization: groupField.toUpperCase() },
        operation: 'manual_registration',
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setGenError(data.error || 'Failed to register Alpha');
      return;
    }
    setGenMessage(
      data.isNew
        ? `Registered Alpha ${data.record.alpha_id.slice(0, 10)} in GENERATED.`
        : `Alpha already exists (${data.record.alpha_id.slice(0, 10)}).`
    );
    await onRefresh();
  };

  const handleBatchGenerate = async () => {
    setGenError(null);
    setGenMessage(null);
    const fields = fieldsInput.split(',').map((s) => s.trim()).filter(Boolean);
    const lookbacks = lookbacksInput
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    const res = await fetch('/api/generator/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields,
        lookbacks,
        groupField,
        includeAdvanced,
        config: { region, universe, delay, instrument_type: 'EQUITY', neutralization: groupField.toUpperCase() },
        register: true,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setGenError(data.error || 'Generation failed');
      return;
    }
    setGenMessage(`Generated ${data.count} expressions (${data.registeredCount} new registered).`);
    await onRefresh();
  };

  const addPresetFields = (presetFields: string[]) => {
    const existing = fieldsInput.split(',').map((s) => s.trim()).filter(Boolean);
    const merged = Array.from(new Set([...existing, ...presetFields]));
    setFieldsInput(merged.join(', '));
  };

  const openAlpha = (a: AlphaRecord) => {
    setSelected(a);
    setActionError(null);
    setActionSuccess(null);
    const nextOpts = NEXT_TRANSITIONS[a.status];
    if (nextOpts.length) setTargetStatus(nextOpts[0]);
    setEvidenceValue('');
  };

  const handleTransition = async () => {
    if (!selected) return;
    setActionError(null);
    setActionSuccess(null);

    let evidence: Record<string, unknown> = {};
    if (targetStatus === 'EXPORTED') evidence = { export_id: evidenceValue || `exp_${Date.now()}` };
    else if (targetStatus === 'SIMULATED')
      evidence = { simulation_id: evidenceValue || `sim_${Date.now()}` };
    else if (targetStatus === 'CERTIFIED')
      evidence = { method: evidenceValue || 'Fama-MacBeth', t_stat: Number(tStat), threshold: Number(threshold) };
    else evidence = { reason: evidenceValue || 'Reviewed by researcher' };

    const res = await fetch(`/api/alphas/${selected.alpha_id}/transition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newStatus: targetStatus, evidence }),
    });
    const data = await res.json();
    if (!res.ok) {
      setActionError(data.error || 'Transition rejected');
      return;
    }
    setSelected(data.alpha);
    setActionSuccess(`Transitioned to ${data.alpha.status}.`);
    await onRefresh();
  };

  const handleMutate = async () => {
    if (!selected) return;
    setActionError(null);
    setActionSuccess(null);
    const fields = fieldsInput.split(',').map((s) => s.trim()).filter(Boolean);
    const res = await fetch(`/api/alphas/${selected.alpha_id}/mutate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newLookback: Number(mutateLookback), fields }),
    });
    const data = await res.json();
    if (!res.ok) {
      setActionError(data.error || 'Mutation failed');
      return;
    }
    setActionSuccess(`Created mutant v${data.record.version}: ${data.record.expression}`);
    await onRefresh();
  };

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              FASTEXPR Alpha Generator & Validator
            </h2>
            <p className="text-xs text-slate-500">
              Supports <span className="font-mono">group_neutralize</span>, <span className="font-mono">group_rank</span>,{' '}
              <span className="font-mono">ts_decay_linear</span>, <span className="font-mono">ts_av_diff</span>,{' '}
              <span className="font-mono">ts_regression</span>, <span className="font-mono">winsorize</span>, and arithmetic expressions.
            </p>
          </div>
          <button
            type="button"
            onClick={handleBatchGenerate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Generate & Register Batch
          </button>
        </div>

        {/* Field preset buttons */}
        {Object.keys(presets).length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="text-slate-500">Add dataset fields:</span>
            {Object.entries(presets).map(([key, p]) => (
              <button
                key={key}
                type="button"
                onClick={() => addPresetFields(p.fields)}
                className="px-2 py-1 text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
              >
                + {p.label}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-6 gap-3">
          <label className="md:col-span-2 space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Fields (comma-separated)</span>
            <input
              type="text"
              value={fieldsInput}
              onChange={(e) => setFieldsInput(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Lookbacks</span>
            <input
              type="text"
              value={lookbacksInput}
              onChange={(e) => setLookbacksInput(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50 focus:bg-white"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Neutralize group</span>
            <select
              value={groupField}
              onChange={(e) => setGroupField(e.target.value)}
              className="w-full px-2 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50"
            >
              {groupFields.map((gf) => (
                <option key={gf} value={gf}>
                  {gf}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Region / Universe</span>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={region}
                onChange={(e) => setRegion(e.target.value.toUpperCase())}
                className="w-14 px-2 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50"
              />
              <input
                type="text"
                value={universe}
                onChange={(e) => setUniverse(e.target.value.toUpperCase())}
                className="flex-1 min-w-0 px-2 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50"
              />
            </div>
          </label>
          <div className="flex items-end gap-2">
            <label className="flex-1 space-y-1">
              <span className="block text-[11px] font-medium text-slate-600">Delay</span>
              <select
                value={delay}
                onChange={(e) => setDelay(Number(e.target.value))}
                className="w-full px-2 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50"
              >
                <option value={1}>1</option>
                <option value={0}>0</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 pb-1.5 text-[11px] text-slate-600 whitespace-nowrap cursor-pointer">
              <input
                type="checkbox"
                checked={includeAdvanced}
                onChange={(e) => setIncludeAdvanced(e.target.checked)}
              />
              Adv
            </label>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-end gap-3">
          <label className="flex-1 min-w-[260px] space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Custom FASTEXPR expression</span>
            <input
              type="text"
              value={exprInput}
              onChange={(e) => {
                setExprInput(e.target.value);
                setValResult(null);
              }}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </label>
          <button
            type="button"
            onClick={handleValidate}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
          >
            Validate Syntax
          </button>
          <button
            type="button"
            onClick={handleRegisterSingle}
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
          >
            Register Expression
          </button>
        </div>

        {valResult && (
          <div className={`text-xs flex items-center gap-2 ${valResult.valid ? 'text-emerald-700' : 'text-red-700'}`}>
            {valResult.valid ? <Check className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
            <span>{valResult.valid ? 'Valid local grammar and operator arity.' : valResult.error}</span>
          </div>
        )}
        {genMessage && <p className="text-xs text-emerald-700">{genMessage}</p>}
        {genError && <p className="text-xs text-red-700">{genError}</p>}
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <section className={`${selected ? 'xl:col-span-8' : 'xl:col-span-12'} bg-white border border-slate-200 rounded-lg`}>
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-md">
              {STATUS_OPTIONS.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setFilter(st)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    filter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'ALL' ? 'All' : st.charAt(0) + st.slice(1).toLowerCase()}
                </button>
              ))}
            </div>
            <input
              type="text"
              placeholder="Filter expression or family..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md w-56 focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <th className="text-left py-2.5 px-4 font-medium">Expression</th>
                  <th className="text-left py-2.5 px-3 font-medium">Family</th>
                  <th className="text-right py-2.5 px-3 font-medium">Checks</th>
                  <th className="text-right py-2.5 px-3 font-medium">Ver</th>
                  <th className="text-left py-2.5 px-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-500">
                      No Alphas match this view. Generate a batch above or load sample Alphas.
                    </td>
                  </tr>
                ) : (
                  filtered.map((a) => {
                    const checks = a.checks ?? [];
                    const passed = checks.filter((c) => c.result === 'PASS').length;
                    return (
                      <tr
                        key={a.alpha_id}
                        onClick={() => openAlpha(a)}
                        className={`border-b border-slate-100 last:border-b-0 cursor-pointer transition-colors ${
                          selected?.alpha_id === a.alpha_id ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-2.5 px-4 font-mono text-slate-900 max-w-sm truncate">
                          {a.expression}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                          {String(a.config._wqb_family ?? a.operation)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {checks.length ? `${passed}/${checks.length}` : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                          v{a.version}
                        </td>
                        <td className={`py-2.5 px-4 font-medium whitespace-nowrap ${statusTextColor(a.status)}`}>
                          {a.status}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {selected && (
          <aside className="xl:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-mono text-slate-500">
                  ID {selected.alpha_id.slice(0, 12)}
                  {selected.brain_alpha_id ? ` · ${selected.brain_alpha_id}` : ''}
                </p>
                <p className="mt-1 text-xs font-mono text-slate-900 break-all">{selected.expression}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Close
              </button>
            </div>

            {selected.checks && selected.checks.length > 0 && (
              <div className="pt-3 border-t border-slate-100 space-y-1.5">
                <p className="text-xs font-semibold text-slate-900">BRAIN Checks</p>
                <table className="w-full text-[11px] font-mono tabular-nums">
                  <tbody>
                    {selected.checks.map((c) => (
                      <tr key={c.name} className="border-b border-slate-100 last:border-b-0">
                        <td className="py-1 text-slate-700">{c.name}</td>
                        <td className="py-1 text-right text-slate-500">
                          {c.value !== null && c.value !== undefined ? c.value : '—'}
                        </td>
                        <td className={`py-1 pl-2 text-right font-semibold ${checkColor(c.result)}`}>
                          {c.result}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {NEXT_TRANSITIONS[selected.status].length > 0 && (
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <p className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                  <ArrowRight className="w-3.5 h-3.5 text-blue-700" />
                  Evidence-backed transition
                </p>
                <select
                  value={targetStatus}
                  onChange={(e) => setTargetStatus(e.target.value as AlphaStatus)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded bg-slate-50"
                >
                  {NEXT_TRANSITIONS[selected.status].map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={evidenceValue}
                  onChange={(e) => setEvidenceValue(e.target.value)}
                  placeholder={targetStatus === 'CERTIFIED' ? 'Fama-MacBeth' : 'Evidence ID / reason'}
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded"
                />
                {targetStatus === 'CERTIFIED' && (
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step={0.05}
                      value={tStat}
                      onChange={(e) => setTStat(e.target.value)}
                      className="px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded"
                      placeholder="t-stat"
                    />
                    <input
                      type="number"
                      step={0.1}
                      value={threshold}
                      onChange={(e) => setThreshold(e.target.value)}
                      className="px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded"
                      placeholder="threshold"
                    />
                  </div>
                )}
                <button
                  type="button"
                  onClick={handleTransition}
                  className="w-full py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md cursor-pointer"
                >
                  Record {targetStatus} Event
                </button>
              </div>
            )}

            <div className="space-y-2 pt-3 border-t border-slate-100">
              <p className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                <GitBranch className="w-3.5 h-3.5 text-slate-600" />
                Lookback mutation
              </p>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={1}
                  value={mutateLookback}
                  onChange={(e) => setMutateLookback(e.target.value)}
                  className="w-24 px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded"
                />
                <button
                  type="button"
                  onClick={handleMutate}
                  className="flex-1 py-1.5 text-xs font-medium text-slate-800 border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                >
                  Create Mutant
                </button>
              </div>
            </div>

            {actionError && <p className="text-xs text-red-700">{actionError}</p>}
            {actionSuccess && <p className="text-xs text-emerald-700">{actionSuccess}</p>}

            <div className="pt-3 border-t border-slate-100 space-y-2">
              <p className="text-xs font-semibold text-slate-900">Audit Events</p>
              {events.filter((e) => e.alpha_id === selected.alpha_id).length === 0 ? (
                <p className="text-[11px] text-slate-500">No lifecycle events recorded yet.</p>
              ) : (
                <ul className="space-y-1.5 text-[11px] font-mono">
                  {events
                    .filter((e) => e.alpha_id === selected.alpha_id)
                    .map((e) => (
                      <li key={e.event_id} className="text-slate-700 bg-slate-50 rounded px-2 py-1.5">
                        {e.old_status} → {e.new_status}
                      </li>
                    ))}
                </ul>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
