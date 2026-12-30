import { useState } from 'react';
import { Send, Eye, AlertCircle, CheckCircle2, ShieldAlert } from 'lucide-react';
import type { AlphaRecord } from '../lib/types';

interface BrainAdapterViewProps {
  alphas: AlphaRecord[];
  configured: boolean;
  onRefresh: () => Promise<void>;
}

export function BrainAdapterView({ alphas, configured, onRefresh }: BrainAdapterViewProps) {
  const eligible = alphas.filter((a) => a.status === 'GENERATED' || a.status === 'EXPORTED');
  const [selectedId, setSelectedId] = useState<string>(eligible[0]?.alpha_id ?? '');
  const [region, setRegion] = useState('USA');
  const [universe, setUniverse] = useState('TOP3000');
  const [delay, setDelay] = useState(1);
  const [neutralization, setNeutralization] = useState('INDUSTRY');
  const [truncation, setTruncation] = useState(0.08);
  const [decay, setDecay] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const activeId = selectedId || eligible[0]?.alpha_id || '';
  const settings = { region, universe, delay, neutralization, truncation, decay };

  const handlePreview = async () => {
    if (!activeId) return;
    setError(null);
    const res = await fetch('/api/brain/preview-payload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alphaId: activeId, settings }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Could not build payload');
      return;
    }
    setPreview(JSON.stringify(data.payload, null, 2));
  };

  const handleSimulate = async () => {
    if (!activeId) return;
    setError(null);
    setResult(null);
    setLoading(true);
    try {
      const res = await fetch('/api/brain/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alphaId: activeId, settings }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Simulation failed');
      setResult(JSON.stringify(data, null, 2));
      await onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Simulation failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              WorldQuant BRAIN Simulation Adapter
            </h2>
            <p className="text-xs text-slate-500">
              Server-side proxy for <span className="font-mono">POST /authentication</span>,{' '}
              <span className="font-mono">POST /simulations</span>, <span className="font-mono">Location/Retry-After</span> polling, and{' '}
              <span className="font-mono">GET /alphas/{'{id}'}</span>. Never executes <span className="font-mono">/submit</span>.
            </p>
          </div>
          <div className="text-xs font-medium flex items-center gap-1.5">
            {configured ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                <span className="text-emerald-700">Server env configured</span>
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
          <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-3.5">
            Set <span className="font-mono font-medium">WQ_BRAIN_USERNAME</span> and{' '}
            <span className="font-mono font-medium">WQ_BRAIN_PASSWORD</span> in your server environment to enable live simulation calls to{' '}
            <span className="font-mono">https://api.worldquantbrain.com</span>. Credentials are never entered or stored in the browser.
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-6 gap-3 pt-2 border-t border-slate-100">
          <label className="md:col-span-2 space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Alpha candidate</span>
            <select
              value={activeId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50"
            >
              {eligible.length === 0 ? (
                <option value="">No GENERATED/EXPORTED Alphas</option>
              ) : (
                eligible.map((a) => (
                  <option key={a.alpha_id} value={a.alpha_id}>
                    [{a.status}] {a.expression}
                  </option>
                ))
              )}
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Region</span>
            <input
              type="text"
              value={region}
              onChange={(e) => setRegion(e.target.value.toUpperCase())}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Universe</span>
            <input
              type="text"
              value={universe}
              onChange={(e) => setUniverse(e.target.value.toUpperCase())}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600">Neutralization</span>
            <select
              value={neutralization}
              onChange={(e) => setNeutralization(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded bg-slate-50"
            >
              <option value="INDUSTRY">INDUSTRY</option>
              <option value="SUBINDUSTRY">SUBINDUSTRY</option>
              <option value="SECTOR">SECTOR</option>
              <option value="MARKET">MARKET</option>
              <option value="NONE">NONE</option>
            </select>
          </label>
          <div className="grid grid-cols-3 gap-1.5">
            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-slate-600">Delay</span>
              <input
                type="number"
                min={0}
                max={1}
                value={delay}
                onChange={(e) => setDelay(Number(e.target.value))}
                className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-slate-600">Decay</span>
              <input
                type="number"
                min={0}
                value={decay}
                onChange={(e) => setDecay(Number(e.target.value) || 0)}
                className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-slate-600">Trunc</span>
              <input
                type="number"
                step={0.01}
                min={0}
                max={1}
                value={truncation}
                onChange={(e) => setTruncation(Number(e.target.value))}
                className="w-full px-2 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded bg-slate-50"
              />
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={!activeId}
            onClick={handlePreview}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            Preview Simulation Payload
          </button>
          <button
            type="button"
            disabled={!activeId || !configured || loading}
            onClick={handleSimulate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {loading ? 'Submitting...' : 'Simulate on BRAIN'}
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 text-xs text-red-700">
            <AlertCircle className="w-3.5 h-3.5" /> {error}
          </div>
        )}
      </section>

      {preview && (
        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-2">
            Generated <span className="font-mono">/simulations</span> Payload
          </h3>
          <pre className="text-xs font-mono bg-slate-900 text-slate-100 rounded-md p-4 overflow-x-auto">
            {preview}
          </pre>
        </section>
      )}

      {result && (
        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-2">Simulation Response</h3>
          <pre className="text-xs font-mono bg-slate-50 text-slate-800 border border-slate-200 rounded-md p-4 overflow-x-auto">
            {result}
          </pre>
        </section>
      )}
    </div>
  );
}
