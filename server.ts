import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { runSixModulePipeline, type PipelineInput } from './src/lib/pipeline.js';
import { buildSyntheticPipelineDataset, seedSampleAlphaWorkspace } from './src/lib/sample_data.js';
import {
  AlphaGenerator,
  BRAIN_GROUP_FIELDS,
  DATAFIELD_PRESETS,
  OPERATOR_ARITIES,
} from './src/lib/wqb_generator.js';
import { WQBStore, type AlphaStatus, type FeedbackSource } from './src/lib/wqb_store.js';
import { analyzeMetaLearner, proposeLearningCycle, type MetricSpec } from './src/lib/wqb_meta_learner.js';
import {
  brainEnvConfigured,
  buildBrainPayload,
  diagnoseBrainAuth,
  simulateBatchWithBrainAPI,
  simulateWithBrainAPI,
} from './src/lib/wqb_brain_api.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

const store = new WQBStore();
let lastPipelineOutput: ReturnType<typeof runSixModulePipeline> | null = null;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Unexpected server error';
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // Health & workspace summary
  app.get('/api/summary', (_req, res) => {
    const alphas = store.listAlphas();
    const brainEvals = store.getEvaluations(undefined, 'BRAIN');
    const marketEvals = store.getEvaluations(undefined, 'MARKET');
    const events = store.getEvents();
    const statusCounts: Record<string, number> = {
      GENERATED: 0,
      EXPORTED: 0,
      SIMULATED: 0,
      CERTIFIED: 0,
      REJECTED: 0,
      RETIRED: 0,
    };
    for (const a of alphas) statusCounts[a.status] = (statusCounts[a.status] ?? 0) + 1;
    res.json({
      alphaCount: alphas.length,
      brainEvaluationCount: brainEvals.length,
      marketEvaluationCount: marketEvals.length,
      eventCount: events.length,
      pnlSeriesCount: store.getPnlSeries().length,
      statusCounts,
      brainCredentialsConfigured: brainEnvConfigured(),
      hasPipelineRun: lastPipelineOutput !== null,
      lastPipelineStatus: lastPipelineOutput?.status ?? null,
    });
  });

  // Snapshot export / hydrate endpoints for Firestore sync
  app.get('/api/workspace/snapshot', (_req, res) => {
    res.json(store.exportSnapshot());
  });

  app.post('/api/workspace/hydrate', (req, res) => {
    try {
      store.hydrate(req.body ?? {});
      res.json({ ok: true, count: store.listAlphas().length });
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/workspace/seed', (_req, res) => {
    try {
      const result = seedSampleAlphaWorkspace(store);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/workspace/reset', (_req, res) => {
    store.reset();
    lastPipelineOutput = null;
    res.json({ ok: true });
  });

  // Quantitative six-module pipeline (synthetic OR uploaded real CSV panel)
  app.get('/api/pipeline/last', (_req, res) => {
    res.json({ result: lastPipelineOutput });
  });

  app.post('/api/pipeline/run', (req, res) => {
    try {
      const body = req.body as {
        useSample?: boolean;
        seed?: number;
        input?: PipelineInput;
        options?: PipelineInput['options'];
      };
      const baseInput =
        body.useSample || !body.input
          ? buildSyntheticPipelineDataset(Number(body.seed) || 2026)
          : body.input;
      const mergedInput: PipelineInput = {
        ...baseInput,
        options: {
          m1: { ...baseInput.options?.m1, ...body.options?.m1 },
          m2: { ...baseInput.options?.m2, ...body.options?.m2 },
          m3: { ...baseInput.options?.m3, ...body.options?.m3 },
          m4: { ...baseInput.options?.m4, ...body.options?.m4 },
          m6: { ...baseInput.options?.m6, ...body.options?.m6 },
        },
      };
      const output = runSixModulePipeline(mergedInput);
      lastPipelineOutput = output;
      res.json({ result: output, usedSyntheticData: Boolean(body.useSample || !body.input) });
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  // Alpha generator, catalog presets & syntax validator
  app.get('/api/generator/catalog', (_req, res) => {
    res.json({
      operators: OPERATOR_ARITIES,
      groupFields: BRAIN_GROUP_FIELDS,
      presets: DATAFIELD_PRESETS,
    });
  });

  app.post('/api/generator/validate', (req, res) => {
    try {
      const { expression, fields } = req.body as { expression: string; fields: string[] };
      const generator = new AlphaGenerator(fields?.length ? fields : ['close', 'volume', 'returns']);
      res.json(generator.validateExpression(String(expression ?? '')));
    } catch (err) {
      res.status(400).json({ valid: false, error: errorMessage(err) });
    }
  });

  app.post('/api/generator/generate', (req, res) => {
    try {
      const { fields, lookbacks, groupField, includeAdvanced, config, register } = req.body as {
        fields: string[];
        lookbacks: number[];
        groupField?: string;
        includeAdvanced?: boolean;
        config?: Record<string, unknown>;
        register?: boolean;
      };
      const generator = new AlphaGenerator(fields, lookbacks, OPERATOR_ARITIES, groupField);
      const candidates = generator.generate(includeAdvanced !== false);
      let registeredCount = 0;
      if (register) {
        for (const cand of candidates) {
          const { isNew } = store.registerCandidate(cand, config ?? {});
          if (isNew) registeredCount++;
        }
      }
      res.json({ candidates, count: candidates.length, registeredCount });
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  // Alpha registry & lifecycle transitions
  app.get('/api/alphas', (req, res) => {
    try {
      const status =
        typeof req.query.status === 'string' && req.query.status !== 'ALL'
          ? (req.query.status.toUpperCase() as AlphaStatus)
          : undefined;
      res.json({ alphas: store.listAlphas(status) });
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/alphas', (req, res) => {
    try {
      const { expression, config, parentId, operation } = req.body as {
        expression: string;
        config?: Record<string, unknown>;
        parentId?: string | null;
        operation?: string;
      };
      const result = store.registerAlpha(expression, config ?? {}, { parentId, operation });
      res.status(result.isNew ? 201 : 200).json(result);
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/alphas/prune', (req, res) => {
    try {
      const mode = req.body?.mode === 'unsimulated' ? 'unsimulated' : 'non_brain';
      res.json(store.pruneAlphas(mode));
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/alphas/:alphaId/mutate', (req, res) => {
    try {
      const alpha = store.getAlpha(req.params.alphaId);
      const newLookback = Number(req.body.newLookback);
      const fields =
        Array.isArray(req.body.fields) && req.body.fields.length
          ? req.body.fields
          : ['close', 'volume', 'returns', 'vwap', 'open', 'high', 'low'];
      const params = (alpha.config._wqb_parameters ?? {}) as Record<string, string | number>;
      const usedFields = [
        ...fields,
        ...(params.field ? [String(params.field)] : []),
        ...(params.field_1 ? [String(params.field_1)] : []),
        ...(params.field_2 ? [String(params.field_2)] : []),
      ];
      const generator = new AlphaGenerator(usedFields, [newLookback]);
      const mutated = generator.mutateLookback(
        {
          expression: alpha.expression,
          family: String(alpha.config._wqb_family ?? 'custom'),
          parameters: params,
        },
        newLookback
      );
      const baseCfg: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(alpha.config)) {
        if (!k.startsWith('_wqb_')) baseCfg[k] = v;
      }
      const registered = store.registerCandidate(mutated, baseCfg, {
        parentId: alpha.alpha_id,
        operation: 'lookback_mutation',
      });
      res.status(201).json(registered);
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/alphas/:alphaId/transition', (req, res) => {
    try {
      const { newStatus, evidence } = req.body as {
        newStatus: AlphaStatus;
        evidence: Record<string, unknown>;
      };
      const result = store.recordEvent(req.params.alphaId, newStatus, evidence);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  app.get('/api/alphas/:alphaId/lineage', (req, res) => {
    try {
      res.json({
        lineage: store.lineage(req.params.alphaId),
        events: store.getEvents(req.params.alphaId),
        evaluations: store.getEvaluations(req.params.alphaId),
      });
    } catch (err) {
      res.status(404).json({ error: errorMessage(err) });
    }
  });

  app.get('/api/events', (_req, res) => {
    res.json({ events: store.getEvents().slice().reverse() });
  });

  // Dual-source evaluations & feedback import
  app.get('/api/evaluations', (req, res) => {
    const source =
      typeof req.query.source === 'string' && req.query.source !== 'ALL'
        ? (req.query.source.toUpperCase() as FeedbackSource)
        : undefined;
    const alphaId = typeof req.query.alphaId === 'string' ? req.query.alphaId : undefined;
    const evals = store.getEvaluations(alphaId, source).map((ev) => {
      let expression = '';
      try {
        expression = store.getAlpha(ev.alpha_id).expression;
      } catch {
        expression = ev.alpha_id;
      }
      return { ...ev, expression };
    });
    res.json({ evaluations: evals.slice().reverse() });
  });

  app.post('/api/feedback/ingest', (req, res) => {
    try {
      const { source, rows } = req.body as {
        source: FeedbackSource;
        rows: Record<string, unknown>[];
      };
      const ids = store.ingestRows(source, rows);
      res.status(201).json({ ingested: ids.length, evaluationIds: ids });
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  // Meta-Learner & Learning Loop
  app.post('/api/meta-learner/analyze', (req, res) => {
    try {
      const body = req.body as {
        source: FeedbackSource;
        metrics: Record<string, MetricSpec>;
        minAlphas?: number;
        minEvaluations?: number;
        discardBelow?: number;
        contextFilter?: Record<string, unknown>;
      };
      const result = analyzeMetaLearner(store, body);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/meta-learner/propose', (req, res) => {
    try {
      const body = req.body as {
        source: FeedbackSource;
        metrics: Record<string, MetricSpec>;
        fields?: string[];
        lookbacks?: number[];
        minAlphas?: number;
        minEvaluations?: number;
        discardBelow?: number;
        contextFilter?: Record<string, unknown>;
        maxCandidates?: number;
        mutateTopN?: number;
      };
      const fields = body.fields?.length ? body.fields : ['close', 'volume', 'returns'];
      const lookbacks = body.lookbacks?.length ? body.lookbacks : [5, 10, 20, 60];
      const generator = new AlphaGenerator(fields, lookbacks);
      const result = proposeLearningCycle(store, generator, body);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  // WorldQuant BRAIN API Adapter + Self-Correlation Matrix
  app.get('/api/brain/status', (_req, res) => {
    const pending = store.listAlphas('GENERATED').concat(store.listAlphas('EXPORTED'));
    res.json({
      configured: brainEnvConfigured(),
      baseUrl: 'https://api.worldquantbrain.com',
      pendingCount: pending.length,
    });
  });

  app.get('/api/brain/correlation', (_req, res) => {
    res.json(store.computeCorrelationMatrix());
  });

  app.get('/api/brain/test-auth', async (_req, res) => {
    try {
      res.json(await diagnoseBrainAuth());
    } catch (err) {
      res.status(500).json({ ok: false, error: errorMessage(err) });
    }
  });

  app.post('/api/brain/preview-payload', (req, res) => {
    try {
      const { alphaId, settings } = req.body as {
        alphaId: string;
        settings?: Record<string, unknown>;
      };
      const alpha = store.getAlpha(alphaId);
      res.json({ payload: buildBrainPayload(alpha, settings ?? {}) });
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/brain/simulate', async (req, res) => {
    try {
      const { alphaId, settings, fetchPnl } = req.body as {
        alphaId: string;
        settings?: Record<string, unknown>;
        fetchPnl?: boolean;
      };
      const result = await simulateWithBrainAPI(store, alphaId, settings ?? {}, { fetchPnl });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/brain/simulate-batch', async (req, res) => {
    try {
      const { maxAlphas, settings } = req.body as {
        maxAlphas?: number;
        settings?: Record<string, unknown>;
      };
      const result = await simulateBatchWithBrainAPI(store, maxAlphas ?? 3, settings ?? {});
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: errorMessage(err) });
    }
  });

  // Frontend serving
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, isProd ? '../dist' : 'dist');
  if (isProd && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`World Quant Brain workbench listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
