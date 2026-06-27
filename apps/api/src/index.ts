// ─────────────────────────────────────────────────────────────────────────────
// apps/api/src/index.ts
//
// LoopOS API entrypoint using Hono v4.
//
// Routes:
//   POST /loops             — validate and insert a new Loop config into D1.
//   GET  /loops             — list all loops.
//   GET  /loops/:id         — get a single loop configuration.
//   POST /loops/:id/run     — start a run, insert runs row, call DO stub.
//   GET  /runs/:runId       — proxy run state retrieval to DO stub.
//   GET  /runs/:runId/stream — proxy WebSocket connection to DO stub.
//
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { RunStatus, RunTerminationReason, ErrorType } from '@loopos/shared';
import type { LoopConfig, RubricCriterion } from '@loopos/shared';
import type { Env } from './types';

// Expose the Durable Object class for wrangler mapping
export { LoopExecutor } from './durable-objects/loop-executor';

type Variables = {
  userId: string;
};

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// ── Middleware ───────────────────────────────────────────────────────────────

// CORS middleware (permissive for dev)
app.use('*', cors());

// TODO: replace with real auth middleware
app.use('*', async (c, next) => {
  c.set('userId', 'demo-user');
  await next();
});

// ── Error Handling Middleware ────────────────────────────────────────────────

app.onError((err, c) => {
  console.error('[Hono Server Error]:', err);
  
  // Custom status checking if err has status property
  const status = (err as any).status || 500;
  
  return c.json({
    error: err.message || 'An unexpected error occurred',
    errorType: ErrorType.UNKNOWN,
  }, status);
});

// ── Helper: Map D1 row to LoopConfig ─────────────────────────────────────────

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

// ── Routes ───────────────────────────────────────────────────────────────────

/**
 * POST /loops
 * Validates request body, inserts the loop configuration into D1,
 * and returns the created LoopConfig.
 */
app.post('/loops', async (c) => {
  // TODO: replace with real auth
  const userId = c.get('userId'); // eslint-disable-line @typescript-eslint/no-unused-vars
  
  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body', errorType: 'INVALID_REQUEST' }, 400);
  }

  // Validate required fields
  if (!body.name || typeof body.name !== 'string') {
    return c.json({ error: 'Missing or invalid loop name', errorType: 'INVALID_REQUEST' }, 400);
  }
  if (!body.goal || typeof body.goal !== 'string') {
    return c.json({ error: 'Missing or invalid goal text', errorType: 'INVALID_REQUEST' }, 400);
  }
  if (!Array.isArray(body.rubric) || body.rubric.length === 0) {
    return c.json({ error: 'Rubric must be a non-empty array', errorType: 'INVALID_REQUEST' }, 400);
  }

  const loopId = body.id || crypto.randomUUID();
  const rubric: RubricCriterion[] = body.rubric.map((cr: any) => ({
    id: cr.id || crypto.randomUUID(),
    name: String(cr.name || 'Unnamed Criterion'),
    description: String(cr.description || ''),
    weight: typeof cr.weight === 'number' ? Math.max(1, Math.min(5, cr.weight)) : 1,
  }));

  const passScore = typeof body.passScore === 'number' ? body.passScore : 7.0;
  const maxIterations = typeof body.maxIterations === 'number' ? body.maxIterations : 5;
  const maxTurnsPerIteration = typeof body.maxTurnsPerIteration === 'number' ? body.maxTurnsPerIteration : 10;
  const maxBudgetUsd = typeof body.maxBudgetUsd === 'number' ? body.maxBudgetUsd : 1.0;
  const effort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(body.effort) ? body.effort : 'medium';
  const allowWebSearch = body.allowWebSearch === true;

  try {
    await c.env.DB.prepare(
      `INSERT INTO loops (
        id, name, goal, generator_system_prompt, rubric_json,
        pass_score, max_iterations, max_turns_per_iteration, max_budget_usd,
        effort, allow_web_search, schema_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    ).bind(
      loopId,
      body.name,
      body.goal,
      body.generatorSystemPrompt ?? null,
      JSON.stringify(rubric),
      passScore,
      maxIterations,
      maxTurnsPerIteration,
      maxBudgetUsd,
      effort,
      allowWebSearch ? 1 : 0
    ).run();
  } catch (err: any) {
    console.error('Failed to save loop configuration to D1:', err);
    return c.json({ error: 'Database write failed: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }

  const config: LoopConfig = {
    id: loopId,
    name: body.name,
    goal: body.goal,
    generatorSystemPrompt: body.generatorSystemPrompt,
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
  // TODO: replace with real auth
  const userId = c.get('userId'); // eslint-disable-line @typescript-eslint/no-unused-vars

  try {
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM loops ORDER BY created_at DESC`
    ).all();

    const loops = results.map(mapRowToLoopConfig);
    return c.json(loops);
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
  // TODO: replace with real auth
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
 * POST /loops/:loopId/run
 * Creates a run record in QUEUED state, instantiates/fetches the run's
 * Durable Object stub, starts execution, and returns the generated run ID.
 */
app.post('/loops/:loopId/run', async (c) => {
  // TODO: replace with real auth
  const userId = c.get('userId'); // eslint-disable-line @typescript-eslint/no-unused-vars
  const loopId = c.req.param('loopId');

  // Fetch loop configuration first to ensure it exists and get settings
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

  // Create initial run record in database
  try {
    await c.env.DB.prepare(
      `INSERT INTO runs (
        id, loop_id, status, total_cost_usd, total_tokens, retry_count, started_at
      ) VALUES (?, ?, ?, 0, 0, 0, ?)`
    ).bind(
      runId,
      loopId,
      RunStatus.QUEUED,
      startedAt
    ).run();
  } catch (err: any) {
    console.error('Failed to create run record in DB:', err);
    return c.json({ error: 'Database write failed: ' + err.message, errorType: 'DATABASE_ERROR' }, 500);
  }

  // Bind to Durable Object instance and call start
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

      // Transition run status to ERROR in DB
      await c.env.DB.prepare(
        `UPDATE runs SET status = ?, termination_reason = ?, last_error = ?, last_error_type = ?, last_error_at = ?, finished_at = ? WHERE id = ?`
      ).bind(
        RunStatus.ERROR,
        RunTerminationReason.ERROR,
        `Initialization failed: ${errorText}`,
        ErrorType.PROVIDER_ERROR,
        new Date().toISOString(),
        new Date().toISOString(),
        runId
      ).run();

      return c.json({ error: 'Failed to initiate execution stub: ' + errorText, errorType: 'PROVIDER_ERROR' }, 500);
    }
  } catch (err: any) {
    console.error('Error starting run in Durable Object:', err);

    // Transition run status to ERROR in DB
    await c.env.DB.prepare(
      `UPDATE runs SET status = ?, termination_reason = ?, last_error = ?, last_error_type = ?, last_error_at = ?, finished_at = ? WHERE id = ?`
    ).bind(
      RunStatus.ERROR,
      RunTerminationReason.ERROR,
      `Trigger error: ${err.message}`,
      ErrorType.UNKNOWN,
      new Date().toISOString(),
      new Date().toISOString(),
      runId
    ).run();

    return c.json({ error: 'Failed to trigger execution stub: ' + err.message, errorType: 'UNKNOWN' }, 500);
  }

  return c.json({ runId }, 201);
});

/**
 * GET /runs/:runId
 * Proxies run state retrieval to the Durable Object stub.
 */
app.get('/runs/:runId', async (c) => {
  const runId = c.req.param('runId');

  try {
    const doId = c.env.LOOP_EXECUTOR.idFromName(runId);
    const stub = c.env.LOOP_EXECUTOR.get(doId);

    // Fetch state from Durable Object
    const doResponse = await stub.fetch(new Request('http://do/state', {
      headers: c.req.raw.headers,
    }));

    return doResponse;
  } catch (err: any) {
    console.error('Failed to proxy run state request to DO:', err);
    return c.json({ error: 'Failed to fetch run state: ' + err.message, errorType: 'UNKNOWN' }, 500);
  }
});

/**
 * GET /runs/:runId/stream
 * Proxies WebSocket upgrade request directly to the Durable Object stub.
 */
app.get('/runs/:runId/stream', async (c) => {
  const runId = c.req.param('runId');

  if (c.req.header('Upgrade') !== 'websocket') {
    return c.json({ error: 'Expected WebSocket upgrade connection', errorType: 'INVALID_RESPONSE' }, 426);
  }

  try {
    const doId = c.env.LOOP_EXECUTOR.idFromName(runId);
    const stub = c.env.LOOP_EXECUTOR.get(doId);

    // Proxy WebSocket upgrade fetch directly to DO
    return stub.fetch(new Request('http://do/stream', {
      headers: c.req.raw.headers,
    }));
  } catch (err: any) {
    console.error('Failed to proxy WebSocket stream to DO:', err);
    return c.json({ error: 'WebSocket proxy failed: ' + err.message, errorType: 'UNKNOWN' }, 500);
  }
});

export default app;
