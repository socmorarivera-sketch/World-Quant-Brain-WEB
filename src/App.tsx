import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  GitBranch,
  Database,
  TrendingUp,
  Globe,
  RotateCcw,
  PlusCircle,
  LogIn,
  LogOut,
  Cloud,
} from 'lucide-react';
import type {
  AlphaEventRecord,
  AlphaRecord,
  EvaluationRecord,
  PipelineOutput,
  ViewTab,
  WorkspaceSummary,
} from './lib/types';
import {
  auth,
  clearUserWorkspace,
  deleteAlphasFromFirestore,
  loadUserWorkspace,
  signInWithGoogle,
  signOutUser,
  syncSnapshotToFirestore,
  testConnection,
} from './lib/firebase';
import { PipelineView } from './components/PipelineView';
import { AlphasView } from './components/AlphasView';
import { MemoryView } from './components/MemoryView';
import { MetaLearnerView } from './components/MetaLearnerView';
import { BrainAdapterView } from './components/BrainAdapterView';

const NAV_ITEMS: { id: ViewTab; label: string; icon: typeof Activity }[] = [
  { id: 'pipeline', label: 'Pipeline (M1–M6)', icon: Activity },
  { id: 'alphas', label: 'Alphas & Lifecycle', icon: GitBranch },
  { id: 'memory', label: 'Dual-Source Memory', icon: Database },
  { id: 'meta', label: 'Meta-Learner', icon: TrendingUp },
  { id: 'brain', label: 'BRAIN API Adapter', icon: Globe },
];

const VIEW_TITLES: Record<ViewTab, string> = {
  pipeline: 'Quantitative Pipeline',
  alphas: 'Alpha Generator & Lifecycle',
  memory: 'Experiment Memory',
  meta: 'Meta-Learner & Learning Loop',
  brain: 'WorldQuant BRAIN Adapter',
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ViewTab>('pipeline');
  const [summary, setSummary] = useState<WorkspaceSummary | null>(null);
  const [pipelineResult, setPipelineResult] = useState<PipelineOutput | null>(null);
  const [pipelineLoading, setPipelineLoading] = useState(false);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [alphas, setAlphas] = useState<AlphaRecord[]>([]);
  const [events, setEvents] = useState<AlphaEventRecord[]>([]);
  const [evaluations, setEvaluations] = useState<EvaluationRecord[]>([]);
  const [seeding, setSeeding] = useState(false);

  // Firebase Auth & persistence state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle');
  const [syncError, setSyncError] = useState<string | null>(null);
  const hasHydratedRef = useRef(false);

  const fetchServerState = useCallback(async () => {
    const [sumRes, alphaRes, evRes, evalRes, pipeRes] = await Promise.all([
      fetch('/api/summary'),
      fetch('/api/alphas'),
      fetch('/api/events'),
      fetch('/api/evaluations'),
      fetch('/api/pipeline/last'),
    ]);
    if (sumRes.ok) setSummary(await sumRes.json());
    if (alphaRes.ok) setAlphas((await alphaRes.json()).alphas ?? []);
    if (evRes.ok) setEvents((await evRes.json()).events ?? []);
    if (evalRes.ok) setEvaluations((await evalRes.json()).evaluations ?? []);
    if (pipeRes.ok) {
      const p = await pipeRes.json();
      if (p.result) setPipelineResult(p.result);
    }
  }, []);

  const persistToCloud = useCallback(async (uid: string) => {
    setSyncState('syncing');
    setSyncError(null);
    try {
      const snapRes = await fetch('/api/workspace/snapshot');
      if (!snapRes.ok) throw new Error('Failed to export snapshot');
      const snap = await snapRes.json();
      await syncSnapshotToFirestore(uid, snap);
      setSyncState('synced');
    } catch (e) {
      setSyncState('error');
      setSyncError(e instanceof Error ? e.message : 'Sync failed');
    }
  }, []);

  const refreshWorkspace = useCallback(
    async (pushCloud = true) => {
      await fetchServerState();
      if (pushCloud && user && hasHydratedRef.current) {
        await persistToCloud(user.uid);
      }
    },
    [fetchServerState, persistToCloud, user]
  );

  // Startup connection check & Auth listener
  useEffect(() => {
    testConnection().catch(() => {});
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      hasHydratedRef.current = false;
      if (nextUser) {
        setSyncState('syncing');
        setSyncError(null);
        try {
          const data = await loadUserWorkspace(nextUser.uid);
          if (data.alphas.length > 0 || data.evaluations.length > 0) {
            await fetch('/api/workspace/hydrate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(data),
            });
          }
          hasHydratedRef.current = true;
          await fetchServerState();
          setSyncState('synced');
        } catch (e) {
          hasHydratedRef.current = true;
          setSyncState('error');
          setSyncError(e instanceof Error ? e.message : 'Could not load cloud workspace');
          await fetchServerState();
        }
      } else {
        setSyncState('idle');
        await fetchServerState();
      }
    });
    return unsub;
  }, [fetchServerState]);

  const handleRunPipeline = async (payload: Record<string, unknown>) => {
    setPipelineError(null);
    setPipelineLoading(true);
    try {
      const res = await fetch('/api/pipeline/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Pipeline execution failed');
      setPipelineResult(data.result);
      await refreshWorkspace(false);
    } catch (e) {
      setPipelineError(e instanceof Error ? e.message : 'Pipeline execution failed');
    } finally {
      setPipelineLoading(false);
    }
  };

  const handleSeedWorkspace = async () => {
    setSeeding(true);
    try {
      await fetch('/api/workspace/seed', { method: 'POST' });
      await refreshWorkspace(true);
    } finally {
      setSeeding(false);
    }
  };

  const handleResetWorkspace = async () => {
    await fetch('/api/workspace/reset', { method: 'POST' });
    setPipelineResult(null);
    setPipelineError(null);
    if (user) {
      setSyncState('syncing');
      try {
        await clearUserWorkspace(user.uid);
        setSyncState('synced');
      } catch (e) {
        setSyncState('error');
        setSyncError(e instanceof Error ? e.message : 'Failed to clear cloud workspace');
      }
    }
    await fetchServerState();
  };

  const handlePruneAlphas = async (mode: 'non_brain' | 'unsimulated') => {
    const res = await fetch('/api/alphas/prune', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    const data = (await res.json()) as {
      removedIds?: string[];
      removedCount?: number;
      remainingCount?: number;
    };
    if (!res.ok) throw new Error('Could not clean candidates');
    if (user && Array.isArray(data.removedIds) && data.removedIds.length > 0) {
      setSyncState('syncing');
      try {
        await deleteAlphasFromFirestore(user.uid, data.removedIds);
        setSyncState('synced');
      } catch (e) {
        setSyncState('error');
        setSyncError(e instanceof Error ? e.message : 'Failed to prune cloud workspace');
      }
    }
    await fetchServerState();
    return { removedCount: data.removedCount ?? 0, remainingCount: data.remainingCount ?? 0 };
  };

  const handleSignIn = async () => {
    setSyncError(null);
    try {
      await signInWithGoogle();
    } catch (e) {
      setSyncError(e instanceof Error ? e.message : 'Sign-in cancelled');
    }
  };

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Sidebar Navigation */}
      <aside className="w-60 shrink-0 bg-slate-900 text-slate-200 flex flex-col border-r border-slate-800">
        <div className="h-14 px-5 flex items-center border-b border-slate-800">
          <span className="text-sm font-semibold tracking-tight text-white whitespace-nowrap">
            World Quant Brain
          </span>
        </div>

        <nav className="flex-1 py-4 px-3 space-y-1">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/50'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>

        {/* Cloud Auth / Persistence Status */}
        <div className="px-4 py-3 border-t border-slate-800 space-y-2">
          {authReady && user ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Cloud className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                  <span className="truncate">{user.email || user.displayName}</span>
                </span>
                <button
                  type="button"
                  onClick={() => signOutUser()}
                  title="Sign out"
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-[10px] font-mono text-slate-400">
                Firestore: {syncState === 'syncing' ? 'syncing...' : syncState === 'synced' ? 'synced' : syncState === 'error' ? 'error' : 'ready'}
              </p>
              {syncError && (
                <p className="text-[10px] text-amber-300 break-words">{syncError.slice(0, 120)}</p>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={handleSignIn}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-md cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              Sign in to Save (Cloud)
            </button>
          )}
        </div>

        <div className="p-4 border-t border-slate-800 space-y-2 text-[11px] font-mono tabular-nums text-slate-400">
          <div className="flex justify-between">
            <span>Alphas</span>
            <span className="text-slate-200">{summary?.alphaCount ?? 0}</span>
          </div>
          <div className="flex justify-between">
            <span>BRAIN evals</span>
            <span className="text-slate-200">{summary?.brainEvaluationCount ?? 0}</span>
          </div>
          <div className="flex justify-between">
            <span>MARKET evals</span>
            <span className="text-slate-200">{summary?.marketEvaluationCount ?? 0}</span>
          </div>
          <div className="flex justify-between">
            <span>PnL series</span>
            <span className="text-slate-200">{summary?.pnlSeriesCount ?? 0}</span>
          </div>
          <div className="flex justify-between">
            <span>Audit events</span>
            <span className="text-slate-200">{summary?.eventCount ?? 0}</span>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-6 bg-white border-b border-slate-200 flex items-center justify-between gap-6 shrink-0">
          <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0">
            <span className="whitespace-nowrap">Workspace</span>
            <span aria-hidden="true">/</span>
            <h1 className="text-sm font-semibold text-slate-900 truncate">
              {VIEW_TITLES[activeTab]}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSeedWorkspace}
              disabled={seeding}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-md whitespace-nowrap cursor-pointer"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              {seeding ? 'Loading...' : 'Load Sample Alphas'}
            </button>
            <button
              type="button"
              onClick={handleResetWorkspace}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md whitespace-nowrap cursor-pointer"
              title="Reset workspace"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-[1400px] w-full mx-auto">
          {activeTab === 'pipeline' && (
            <PipelineView
              result={pipelineResult}
              loading={pipelineLoading}
              onRunPipeline={handleRunPipeline}
              error={pipelineError}
            />
          )}
          {activeTab === 'alphas' && (
            <AlphasView alphas={alphas} events={events} onRefresh={() => refreshWorkspace(true)} />
          )}
          {activeTab === 'memory' && (
            <MemoryView evaluations={evaluations} onRefresh={() => refreshWorkspace(true)} />
          )}
          {activeTab === 'meta' && (
            <MetaLearnerView onRefreshWorkspace={() => refreshWorkspace(true)} />
          )}
          {activeTab === 'brain' && (
            <BrainAdapterView
              alphas={alphas}
              configured={Boolean(summary?.brainCredentialsConfigured)}
              onRefresh={() => refreshWorkspace(true)}
              onPrune={handlePruneAlphas}
            />
          )}
        </main>
      </div>
    </div>
  );
}
