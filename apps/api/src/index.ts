// ─────────────────────────────────────────────────────────────────────────────
// apps/api/src/index.ts
//
// LoopOS API entrypoint using Hono v4.
//
// Routes:
//   POST   /loops               — validate and insert a new Loop config into D1.
//   GET    /loops               — list all loops.
//   GET    /loops/:id           — get a single loop configuration.
//   DELETE /loops/:id           — delete a loop and all associated runs/iterations.
//   GET    /loops/:id/runs      — list historical runs for a loop from D1.
//   POST   /loops/:id/run       — start a run, insert runs row, call DO stub.
//   GET    /runs/:runId         — get run state (DO first, D1 reconstruction fallback).
//   POST   /runs/:runId/cancel  — cancel an active run.
//   GET    /runs/:runId/stream  — proxy WebSocket connection to DO stub.
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { RunStatus, RunTerminationReason, ErrorType } from '@loopos/shared';
import type {
  LoopConfig,
  RubricCriterion,
  RunRecord,
  RunSummary,
  IterationRecord,
  CriterionResult,
  StructuredFeedback,
} from '@loopos/shared';
import type { Env } from './types';

// Expose the Durable Object class for wrangler mapping
export { LoopExecutor } from './durable-objects/loop-executor';

type Variables = {
  userId: string;
};

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// ── Middleware ───────────────────────────────────────────────────────────────

app.use('*', cors());

// TODO: replace with real auth middleware
app.use('*', async (c, next) => {
  c.set('userId', 'demo-user');
  await next();
});

// ── Error Handling Middleware ────────────────────────────────────────────────

app.onError((err, c) => {
  console.error('[Hono Server Error]:', err);
  const status = (err as any).status || 500;
  return c.json({
    error: err.message || 'An unexpected error occurred',
    errorType: ErrorType.UNKNOWN,
  }, status);
});

// ── Helpers: D1 Mapping & Reconstruction ─────────────────────────────────────

function mapRowToLoopConfig(row: any): LoopConfig {
  return {
    id: row.id,
    name: row.name,
    goal: row.goal,
    generatorSystemPrompt: row.generator_system_prompt ?? undefined,
    rubric: JSON.parse(row.rubric_json),
    passScore: row.pass_score,
    maxIterations: row.max_iterations,
    maxTurnsPerIteration: row.max_turns_per_iteration,
    maxBudgetUsd: row.max_budget_usd,
    effort: row.effort,
    allowWebSearch: row.allow_web_search === 1,
    schemaVersion: row.schema_version,
  };
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function loadRunFromD1(db: D1Database, runId: string): Promise<RunRecord | null> {
  const runRow = await db.prepare(
    `SELECT * FROM runs WHERE id = ?`,
  ).bind(runId).first<any>();

  if (!runRow) return null;

  const { results: iterRows } = await db.prepare(
    `SELECT * FROM iterations WHERE run_id = ? ORDER BY iteration_number ASC`,
  ).bind(runId).all<any>();

  const { results: crRows } = await db.prepare(
    `SELECT cr.*
     FROM criterion_results cr
     INNER JOIN iterations it ON cr.iteration_id = it.id
     WHERE it.run_id = ?
     ORDER BY cr.id ASC`,
  ).bind(runId).all<any>();

  const criteriaByIteration = new Map<string, CriterionResult[]>();
  for (const row of crRows) {
    const list = criteriaByIteration.get(row.iteration_id) ?? [];
    list.push({
      criterionId: row.criterion_id,
      criterionName: row.criterion_name,
      weight: row.weight,
      score: row.score,
      passed: row.passed === 1,
      reason: row.reason,
    });
    criteriaByIteration.set(row.iteration_id, list);
  }

  const iterations: IterationRecord[] = iterRows.map(row => ({
    id: row.id,
    runId: row.run_id,
    iterationNumber: row.iteration_number,
    generatorPromptSnapshot: row.generator_prompt_snapshot,
    generatorOutput: row.generator_output,
    generatorTurnsUsed: row.generator_turns_used,
    generatorRetryCount: row.generator_retry_count,
    criterionResults: criteriaByIteration.get(row.id) ?? [],
    score: row.score,
    verdict: row.verdict as 'pass' | 'fail',
    feedback: safeJsonParse<StructuredFeedback>(row.feedback_json, {
      summary: '',
      issues: [],
      recommendations: [],
    }),
    evaluatorRawJson: row.evaluator_raw_json ?? undefined,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    totalTokens: row.total_tokens,
    costUsd: row.cost_usd,
    durationMs: row.duration_ms,
    createdAt: row.created_at,
    anomalyType: row.anomaly_type ?? undefined,
  }));

  return {
    id: runRow.id,
    loopId: runRow.loop_id,
    status: runRow.status as RunStatus,
    terminationReason: (runRow.termination_reason as RunTerminationReason) ?? undefined,
    iterations,
    totalCostUsd: runRow.total_cost_usd,
    totalTokens: runRow.total_tokens,
    retryCount: runRow.retry_count,
    lastError: runRow.last_error ?? undefined,
    lastErrorType: (runRow.last_error_type as ErrorType) ?? undefined,
    lastErrorAt: runRow.last_error_at ?? undefined,
    startedAt: runRow.started_at,
    finishedAt: runRow.finished_at ?? undefined,
  };
}

// ── Routes ───────────────────────────────────────────────────────────────────

/**
 * POST /loops
 * Validates request body, inserts the loop configuration into D1,
 * and returns the created LoopConfig.
 */
app.post('/loops', async (c) => {
  const userId = c.get('userId'); // eslint-disable-line @typescript-eslint/no-unused-vars

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body', errorType: 'INVALID_REQUEST' }, 400);
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const goal = typeof body.goal === 'string' ? body.goal.trim() : '';

  if (!name) {
    return c.json({ error: 'Missing or invalid loop name', errorType: 'INVALID_REQUEST' }, 400);
  }
  if (!goal) {
    return c.json({ error: 'Missing or invalid goal text', errorType: 'INVALID_REQUEST' }, 400);
  }
  if (!Array.isArray(body.rubric) || body.rubric.length === 0) {
    return c.json({ error: 'Rubric must be a non-empty array', errorType: 'INVALID_REQUEST' }, 400);
  }

  const rubric: RubricCriterion[] = [];
  for (let i = 0; i < body.rubric.length; i++) {
    const cr = body.rubric[i];
    const crName = typeof cr?.name === 'string' ? cr.name.trim() : '';
    const crDesc = typeof cr?.description === 'string' ? cr.description.trim() : '';
    if (!crName || !crDesc) {
      return c.json({
        error: `Rubric criterion #${i + 1} must have a non-empty name and description`,
        errorType: 'INVALID_REQUEST',
      }, 400);
    }
    const rawWeight = typeof cr.weight === 'number' && Number.isFinite(cr.weight) ? cr.weight : 1;
    rubric.push({
      id: typeof cr.id === 'string' && cr.id.trim() ? cr.id.trim() : crypto.randomUUID(),
      name: crName,
      description: crDesc,
      weight: Math.max(1, Math.min(5, Math.round(rawWeight))),
    });
  }

  const rawPassScore = typeof body.passScore === 'number' && Number.isFinite(body.passScore) ? body.passScore : 7.0;
  const passScore = Math.max(1.0, Math.min(10.0, rawPassScore));

  const rawMaxIter = typeof body.maxIterations === 'number' && Number.isFinite(body.maxIterations) ? body.maxIterations : 5;
  const maxIterations = Math.max(1, Math.min(50, Math.round(rawMaxIter)));

  const rawMaxTurns = typeof body.maxTurnsPerIteration === 'number' && Number.isFinite(body.maxTurnsPerIteration)
    ? body.maxTurnsPerIteration
    : 1;
  const maxTurnsPerIteration = Math.max(1, Math.min(30, Math.round(rawMaxTurns)));

  const rawBudget = typeof body.maxBudgetUsd === 'number' && Number.isFinite(body.maxBudgetUsd) ? body.maxBudgetUsd : 1.0;
  const maxBudgetUsd = Math.max(0.01, Math.min(100.0, rawBudget));

  const effort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(body.effort) ? body.effort : 'medium';
  const allowWebSearch = body.allowWebSearch === true;
  const generatorSystemPrompt =
    typeof body.generatorSystemPrompt === 'string' && body.generatorSystemPrompt.trim()
      ? body.generatorSystemPrompt.trim()
      : undefined;

  const loopId = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : crypto.randomUUID();

  try {
    await c.env.DB.prepare(
      `INSERT INTO loops (
        id, name, goal, generator_system_prompt, rubric_json,
        pass_score, max_iterations, max_turns_per_iteration, max_budget_usd,
        effort, allow_web_search, schema_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    ).bind(
      loopId,
      name,
      goal,
      generatorSystemPrompt ?? null,
      JSON.stringify(rubric),
      passScore,
      maxIterations,
      maxTurnsPerIteration,
      maxBudgetUsd,
      effort,
      allowWebSearch ? 1 : 0,
    ).run();
  } catch (err: any) {
    console.error('Failed to save loop configuration to D1:', err);
    return c.json({ error: 'Database write failed: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }

  const config: LoopConfig = {
    id: loopId,
    name,
    goal,
    generatorSystemPrompt,
    rubric,
    passScore,
    maxIterations,
    maxTurnsPerIteration,
    maxBudgetUsd,
    effort: effort as any,
    allowWebSearch,
    schemaVersion: 1,
  };

  return c.json(config, 201);
});

/**
 * GET /loops
 * Retrieves list of all loop configurations.
 */
app.get('/loops', async (c) => {
  const userId = c.get('userId'); // eslint-disable-line @typescript-eslint/no-unused-vars

  try {
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM loops ORDER BY created_at DESC`
    ).all();

    return c.json(results.map(mapRowToLoopConfig));
  } catch (err: any) {
    console.error('Failed to retrieve loops from D1:', err);
    return c.json({ error: 'Database query failed: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }
});

/**
 * GET /loops/:id
 * Retrieves a single loop configuration by ID.
 */
app.get('/loops/:id', async (c) => {
  const userId = c.get('userId'); // eslint-disable-line @typescript-eslint/no-unused-vars
  const id = c.req.param('id');

  try {
    const row = await c.env.DB.prepare(
      `SELECT * FROM loops WHERE id = ?`
    ).bind(id).first();

    if (!row) {
      return c.json({ error: 'Loop config not found', errorType: 'NOT_FOUND' }, 404);
    }

    return c.json(mapRowToLoopConfig(row));
  } catch (err: any) {
    console.error('Failed to retrieve loop from D1:', err);
    return c.json({ error: 'Database query failed: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }
});

/**
 * DELETE /loops/:id
 * Cancels any active runs for this loop and deletes the loop + all runs/iterations/criteria from D1.
 */
app.delete('/loops/:id', async (c) => {
  const id = c.req.param('id');

  try {
    const existing = await c.env.DB.prepare(
      `SELECT id FROM loops WHERE id = ?`,
    ).bind(id).first();

    if (!existing) {
      return c.json({ error: 'Loop config not found', errorType: 'NOT_FOUND' }, 404);
    }

    const { results: activeRuns } = await c.env.DB.prepare(
      `SELECT id FROM runs WHERE loop_id = ? AND status IN (?, ?, ?, ?)`,
    ).bind(
      id,
      RunStatus.QUEUED,
      RunStatus.GENERATING,
      RunStatus.EVALUATING,
      RunStatus.RETRYING,
    ).all<{ id: string }>();

    await Promise.allSettled(
      activeRuns.map(r => {
        const stub = c.env.LOOP_EXECUTOR.get(c.env.LOOP_EXECUTOR.idFromName(r.id));
        return stub.fetch(new Request('http://do/cancel', { method: 'POST' }));
      }),
    );

    await c.env.DB.batch([
      c.env.DB.prepare(
        `DELETE FROM criterion_results WHERE iteration_id IN (
           SELECT id FROM iterations WHERE run_id IN (SELECT id FROM runs WHERE loop_id = ?)
         )`,
      ).bind(id),
      c.env.DB.prepare(
        `DELETE FROM iterations WHERE run_id IN (SELECT id FROM runs WHERE loop_id = ?)`,
      ).bind(id),
      c.env.DB.prepare(`DELETE FROM runs WHERE loop_id = ?`).bind(id),
      c.env.DB.prepare(`DELETE FROM loops WHERE id = ?`).bind(id),
    ]);

    return c.json({ deleted: true, id });
  } catch (err: any) {
    console.error('Failed to delete loop from D1:', err);
    return c.json({ error: 'Database delete failed: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }
});

/**
 * GET /loops/:id/runs
 * Lists historical runs for a loop from D1, ordered newest first.
 */
app.get('/loops/:id/runs', async (c) => {
  const loopId = c.req.param('id');

  try {
    const { results } = await c.env.DB.prepare(
      `SELECT r.*,
         (SELECT COUNT(*) FROM iterations i WHERE i.run_id = r.id) AS iteration_count,
         (SELECT i.score FROM iterations i WHERE i.run_id = r.id ORDER BY i.iteration_number DESC LIMIT 1) AS latest_score
       FROM runs r
       WHERE r.loop_id = ?
       ORDER BY r.started_at DESC`,
    ).bind(loopId).all<any>();

    const summaries: RunSummary[] = results.map(row => ({
      id: row.id,
      loopId: row.loop_id,
      status: row.status as RunStatus,
      terminationReason: (row.termination_reason as RunTerminationReason) ?? undefined,
      totalCostUsd: row.total_cost_usd,
      totalTokens: row.total_tokens,
      iterationCount: Number(row.iteration_count ?? 0),
      latestScore: typeof row.latest_score === 'number' ? row.latest_score : undefined,
      startedAt: row.started_at,
      finishedAt: row.finished_at ?? undefined,
    }));

    return c.json(summaries);
  } catch (err: any) {
    console.error('Failed to retrieve loop runs from D1:', err);
    return c.json({ error: 'Database query failed: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }
});

/**
 * POST /loops/:loopId/run
 * Creates a run record in QUEUED state, instantiates/fetches the run's
 * Durable Object stub, starts execution, and returns the generated run ID.
 */
app.post('/loops/:loopId/run', async (c) => {
  const userId = c.get('userId'); // eslint-disable-line @typescript-eslint/no-unused-vars
  const loopId = c.req.param('loopId');

  let loopRow: any;
  try {
    loopRow = await c.env.DB.prepare(
      `SELECT * FROM loops WHERE id = ?`
    ).bind(loopId).first();
  } catch (err: any) {
    console.error('Failed to retrieve loop configuration:', err);
    return c.json({ error: 'Database query failed: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }

  if (!loopRow) {
    return c.json({ error: 'Loop config not found', errorType: 'NOT_FOUND' }, 404);
  }

  const config = mapRowToLoopConfig(loopRow);
  const runId = crypto.randomUUID();
  const startedAt = new Date().toISOString();

  try {
    await c.env.DB.prepare(
      `INSERT INTO runs (
        id, loop_id, status, total_cost_usd, total_tokens, retry_count, started_at
      ) VALUES (?, ?, ?, 0, 0, 0, ?)`
    ).bind(
      runId,
      loopId,
      RunStatus.QUEUED,
      startedAt,
    ).run();
  } catch (err: any) {
    console.error('Failed to create run record in DB:', err);
    return c.json({ error: 'Database write failed: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }

  try {
    const doId = c.env.LOOP_EXECUTOR.idFromName(runId);
    const stub = c.env.LOOP_EXECUTOR.get(doId);

    const doResponse = await stub.fetch(new Request('http://do/start', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ config, runId }),
    }));

    if (!doResponse.ok) {
      const errorText = await doResponse.text();
      console.error('Durable Object initialization failed:', errorText);

      await c.env.DB.prepare(
        `UPDATE runs SET status = ?, termination_reason = ?, last_error = ?, last_error_type = ?, last_error_at = ?, finished_at = ? WHERE id = ?`
      ).bind(
        RunStatus.ERROR,
        RunTerminationReason.ERROR,
        `Initialization failed: ${errorText}`,
        ErrorType.PROVIDER_ERROR,
        new Date().toISOString(),
        new Date().toISOString(),
        runId,
      ).run();

      return c.json({ error: 'Failed to initiate execution stub: ' + errorText, errorType: 'PROVIDER_ERROR' }, 500);
    }
  } catch (err: any) {
    console.error('Error starting run in Durable Object:', err);

    await c.env.DB.prepare(
      `UPDATE runs SET status = ?, termination_reason = ?, last_error = ?, last_error_type = ?, last_error_at = ?, finished_at = ? WHERE id = ?`
    ).bind(
      RunStatus.ERROR,
      RunTerminationReason.ERROR,
      `Trigger error: ${err.message}`,
      ErrorType.UNKNOWN,
      new Date().toISOString(),
      new Date().toISOString(),
      runId,
    ).run();

    return c.json({ error: 'Failed to trigger execution stub: ' + err.message, errorType: 'UNKNOWN' }, 500);
  }

  return c.json({ runId }, 201);
});

/**
 * GET /runs/:runId
 * Retrieves run state from the Durable Object stub, falling back to D1 reconstruction
 * when DO state is missing (e.g. historical runs or after DO storage eviction).
 */
app.get('/runs/:runId', async (c) => {
  const runId = c.req.param('runId');

  try {
    const doId = c.env.LOOP_EXECUTOR.idFromName(runId);
    const stub = c.env.LOOP_EXECUTOR.get(doId);
    const doResponse = await stub.fetch(new Request('http://do/state', {
      headers: c.req.raw.headers,
    }));

    if (doResponse.ok) {
      return doResponse;
    }
  } catch (err: any) {
    console.warn('DO state fetch failed, falling back to D1:', err?.message);
  }

  try {
    const run = await loadRunFromD1(c.env.DB, runId);
    if (!run) {
      return c.json({ error: 'Run not found', errorType: 'NOT_FOUND' }, 404);
    }
    return c.json(run);
  } catch (err: any) {
    console.error('Failed to reconstruct run from D1:', err);
    return c.json({ error: 'Failed to fetch run state: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }
});

/**
 * POST /runs/:runId/cancel
 * Cancels an active run via its Durable Object, with D1 fallback if DO is uninitialized.
 */
app.post('/runs/:runId/cancel', async (c) => {
  const runId = c.req.param('runId');

  try {
    const doId = c.env.LOOP_EXECUTOR.idFromName(runId);
    const stub = c.env.LOOP_EXECUTOR.get(doId);
    const doResponse = await stub.fetch(new Request('http://do/cancel', { method: 'POST' }));

    if (doResponse.ok) {
      return doResponse;
    }

    if (doResponse.status !== 404) {
      return doResponse;
    }
  } catch (err: any) {
    console.warn('DO cancel failed, checking D1:', err?.message);
  }

  try {
    const run = await loadRunFromD1(c.env.DB, runId);
    if (!run) {
      return c.json({ error: 'Run not found', errorType: 'NOT_FOUND' }, 404);
    }
    const isTerminal = [
      RunStatus.SUCCEEDED,
      RunStatus.FAILED_BUDGET,
      RunStatus.FAILED_ITERATIONS,
      RunStatus.CANCELLED,
      RunStatus.ERROR,
    ].includes(run.status);

    if (!isTerminal) {
      const finishedAt = new Date().toISOString();
      await c.env.DB.prepare(
        `UPDATE runs SET status = ?, termination_reason = ?, finished_at = ? WHERE id = ?`,
      ).bind(RunStatus.CANCELLED, RunTerminationReason.CANCELLED, finishedAt, runId).run();
      run.status = RunStatus.CANCELLED;
      run.terminationReason = RunTerminationReason.CANCELLED;
      run.finishedAt = finishedAt;
    }

    return c.json(run);
  } catch (err: any) {
    console.error('Failed to cancel run in D1:', err);
    return c.json({ error: 'Failed to cancel run: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }
});

/**
 * GET /runs/:runId/stream
 * Proxies WebSocket upgrade request directly to the Durable Object stub.
 */
app.get('/runs/:runId/stream', async (c) => {
  const runId = c.req.param('runId');

  if ((c.req.header('Upgrade') ?? '').toLowerCase() !== 'websocket') {
    return c.json({ error: 'Expected WebSocket upgrade connection', errorType: 'INVALID_RESPONSE' }, 426);
  }

  try {
    const doId = c.env.LOOP_EXECUTOR.idFromName(runId);
    const stub = c.env.LOOP_EXECUTOR.get(doId);

    return stub.fetch(new Request('http://do/stream', {
      headers: c.req.raw.headers,
    }));
  } catch (err: any) {
    console.error('Failed to proxy WebSocket stream to DO:', err);
    return c.json({ error: 'WebSocket proxy failed: ' + err.message, errorType: 'UNKNOWN' }, 500);
  }
});

export default app;
