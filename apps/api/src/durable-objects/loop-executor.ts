// ─────────────────────────────────────────────────────────────────────────────
// apps/api/src/durable-objects/loop-executor.ts
//
// Alarm-based run state machine — one DO instance per run.
//
// Architecture rules (non-negotiable, per spec §13 + AGENTS.md):
//   • One alarm tick = one generator+evaluator cycle (iteration).
//   • Infrastructure failures NEVER create extra iterations or affect scoring.
//     A generator that retries twice still produces one iteration row.
//   • Three counters are orthogonal and must never be mixed:
//       turns         — inner loop inside generator.ts
//       infraRetries  — HTTP/network retries inside generator.ts / evaluator.ts
//       iterations    — outer cycles managed here (iterationsCompleted field)
//   • RunTerminationReason is stored explicitly — never inferred from RunStatus.
//   • costUsd per iteration = generator.costUsd + evaluator.costUsd, both of
//     which already include ALL their internal retry call costs.
//   • generatorPromptSnapshot is captured BEFORE calling the generator.
//   • Remaining budget (not full budget) is passed to the generator so its
//     internal budget guard sees what's actually left in the run.
//
// DO routes (called by Hono in apps/api/src/index.ts):
//   POST /start  — stores config+runId, fires first alarm
//   GET  /stream — hibernatable WebSocket upgrade for live Observatory feed
//   GET  /state  — returns current RunRecord (polling fallback)
//
// TODO (Phase 5): replace the local Env interface with:
//   import type { Env } from '../types';
// ─────────────────────────────────────────────────────────────────────────────

import {
  RunStatus,
  RunTerminationReason,
  ErrorType,
} from '@loopos/shared';
import type {
  LoopConfig,
  IterationRecord,
  RunRecord,
  RunStreamEvent,
  StructuredFeedback,
} from '@loopos/shared';
import { runGenerator, GeneratorError } from '../lib/generator';
import { runEvaluator, EvaluatorError } from '../lib/evaluator';
import { isDuplicateOutput, isBudgetSpike } from '../lib/anomaly';

import type { Env } from '../types';

// ── Internal persisted DO state ───────────────────────────────────────────────

/**
 * Everything the DO needs across alarm ticks and WebSocket connections.
 * Stored as a single 'state' key in DO storage.
 *
 * Naming note:
 *   iterationsCompleted  — count of SUCCESSFUL generate+evaluate cycles.
 *   retryCount           — run-level infra retry counter (distinct from iterations).
 */
interface ExecutorState {
  config:               LoopConfig;
  runId:                string;
  iterationsCompleted:  number;
  runStatus:            RunStatus;
  terminationReason?:   RunTerminationReason;
  totalCostUsd:         number;
  totalTokens:          number;
  retryCount:           number;      // run-level infra retry counter
  lastOutput:           string;      // previous iteration's generator output (for duplicate check)
  lastFeedback?:        StructuredFeedback;
  lastError?:           string;
  lastErrorType?:       string;
  lastErrorAt?:         string;
  startedAt:            string;
  finishedAt?:          string;
  iterations:           IterationRecord[];
}

// ─────────────────────────────────────────────────────────────────────────────
// LoopExecutor Durable Object
// ─────────────────────────────────────────────────────────────────────────────

export class LoopExecutor {
  readonly ctx: DurableObjectState;
  readonly env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  // ── HTTP request router ─────────────────────────────────────────────────────

  async fetch(request: Request): Promise<Response> {
    const url    = new URL(request.url);
    const path   = url.pathname;
    const method = request.method.toUpperCase();

    if (method === 'POST' && path === '/start')  return this.handleStart(request);
    if (method === 'POST' && path === '/cancel') return this.handleCancel();
    if (method === 'GET'  && path === '/stream') return this.handleStream(request);
    if (method === 'GET'  && path === '/state')  return this.handleGetState();

    return new Response('Not found', { status: 404 });
  }

  // ── POST /start ─────────────────────────────────────────────────────────────

  /**
   * Called by the Hono route after the runs row is inserted.
   * Stores the config and runId, then fires the first alarm immediately.
   */
  private async handleStart(request: Request): Promise<Response> {
    // Guard against duplicate start calls.
    const existing = await this.ctx.storage.get<string>('runId');
    if (existing) {
      return json({ error: 'Run already started', runId: existing }, 409);
    }

    let body: { config: LoopConfig; runId: string };
    try {
      body = await request.json() as { config: LoopConfig; runId: string };
    } catch {
      return json({ error: 'Invalid JSON body' }, 400);
    }

    const { config, runId } = body;

    const state: ExecutorState = {
      config,
      runId,
      iterationsCompleted: 0,
      runStatus:           RunStatus.QUEUED,
      totalCostUsd:        0,
      totalTokens:         0,
      retryCount:          0,
      lastOutput:          '',
      startedAt:           new Date().toISOString(),
      iterations:          [],
    };

    await this.saveState(state);

    // Fire first alarm as soon as possible (50ms delay gives the Worker time to
    // return the 200 response before the alarm fires).
    await this.ctx.storage.setAlarm(Date.now() + 50);

    return json({ ok: true, runId });
  }

  // ── GET /stream ─────────────────────────────────────────────────────────────

  /**
   * Upgrades the connection to a hibernatable WebSocket.
   * The client receives RunStreamEvent JSON messages as the run progresses.
   * The DO uses Cloudflare's WebSocket hibernation API so idle connections
   * do not consume CPU while the alarm is between ticks.
   */
  private handleStream(request: Request): Response {
    if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);

    return new Response(null, { status: 101, webSocket: client });
  }

  // ── POST /cancel ────────────────────────────────────────────────────────────

  /**
   * Cancels an active run: deletes any scheduled alarm, transitions state to
   * CANCELLED, persists to D1, and broadcasts `done`. Idempotent on terminal runs.
   */
  private async handleCancel(): Promise<Response> {
    const state = await this.loadState();
    if (!state) {
      return json({ error: 'Run not initialized' }, 404);
    }

    if (isTerminalStatus(state.runStatus)) {
      return json(this.toRunRecord(state));
    }

    await this.ctx.storage.deleteAlarm();
    await this.terminateRun(state, RunStatus.CANCELLED, RunTerminationReason.CANCELLED);

    return json(this.toRunRecord(state));
  }

  // ── GET /state ──────────────────────────────────────────────────────────────

  /**
   * Returns the current RunRecord as JSON — polling fallback for clients that
   * cannot maintain a WebSocket connection.
   */
  private async handleGetState(): Promise<Response> {
    const state = await this.loadState();
    if (!state) {
      return json({ error: 'Run not initialized' }, 404);
    }
    return json(this.toRunRecord(state));
  }

  // ── Alarm handler (main iteration loop tick) ─────────────────────────────────

  /**
   * One alarm tick = one generate+evaluate cycle attempt.
   *
   * On infra failure: increments retryCount, reschedules with 30s backoff (up to 3
   * times), then enters ERROR. Does NOT increment iterationsCompleted or create an
   * IterationRecord — infrastructure failures never produce iterations.
   *
   * On success: creates exactly one IterationRecord regardless of how many infra
   * retries happened internally inside generator.ts or evaluator.ts.
   */
  async alarm(): Promise<void> {
    let state: ExecutorState | undefined;
    try {
      state = await this.loadState();
    } catch (err) {
      console.error('[LoopExecutor] alarm: failed to load state', err);
      return;
    }

    if (!state) {
      console.error('[LoopExecutor] alarm: fired with no stored state');
      return;
    }

    try {
      await this.runIteration(state);
    } catch (err) {
      // Unexpected error not caught by runIteration's own handlers.
      console.error('[LoopExecutor] alarm: unexpected error', err);
      await this.handleUnrecoverableError(state, err);
    }
  }

  // ── Core iteration logic ────────────────────────────────────────────────────

  private async runIteration(state: ExecutorState): Promise<void> {
    if (isTerminalStatus(state.runStatus)) {
      return;
    }

    const { config } = state;

    // ── Pre-flight budget and iteration gates ──────────────────────────────
    // These are business-logic terminations (expected outcomes, system is healthy).

    if (state.totalCostUsd >= config.maxBudgetUsd) {
      await this.terminateRun(state, RunStatus.FAILED_BUDGET, RunTerminationReason.MAX_BUDGET);
      return;
    }

    if (state.iterationsCompleted >= config.maxIterations) {
      await this.terminateRun(state, RunStatus.FAILED_ITERATIONS, RunTerminationReason.MAX_ITERATIONS);
      return;
    }

    // The iteration number this alarm tick is attempting.
    // Does NOT increment on retry — infra retries replay the same iteration number.
    const iterationNumber  = state.iterationsCompleted + 1;
    const iterationStartMs = Date.now();

    // ── Generator phase ────────────────────────────────────────────────────

    state.runStatus = RunStatus.GENERATING;
    await this.saveState(state);
    this.broadcast({ type: 'status', status: RunStatus.GENERATING });

    // Build prompt and snapshot it BEFORE calling the generator.
    // The snapshot is stored verbatim in the iterations row for debugging.
    const generatorPrompt         = this.buildGeneratorPrompt(config, state.lastFeedback);
    const generatorPromptSnapshot = generatorPrompt;

    // Pass the REMAINING budget (not the full configured budget) so that the
    // generator's internal per-turn budget guard sees what is actually left.
    const remainingBudget  = Math.max(0, config.maxBudgetUsd - state.totalCostUsd);
    const generatorConfig  = { ...config, maxBudgetUsd: remainingBudget };

    let genResult: Awaited<ReturnType<typeof runGenerator>>;
    try {
      genResult = await runGenerator(generatorConfig, generatorPrompt, this.env);
    } catch (err) {
      await this.handleUnrecoverableError(state, err);
      return;
    }

    // ── Evaluator phase ────────────────────────────────────────────────────

    state.runStatus = RunStatus.EVALUATING;
    await this.saveState(state);
    this.broadcast({ type: 'status', status: RunStatus.EVALUATING });

    // Evaluator always receives the ORIGINAL config (full passScore, full rubric).
    // The remaining-budget override applies only to the generator.
    let evalResult: Awaited<ReturnType<typeof runEvaluator>>;
    try {
      evalResult = await runEvaluator(config, genResult.output, this.env);
    } catch (err) {
      await this.handleUnrecoverableError(state, err);
      return;
    }

    // ── Anomaly checks ─────────────────────────────────────────────────────
    // Run AFTER both generator and evaluator succeed — never on failure paths.

    const iterationCostUsd = genResult.costUsd + evalResult.costUsd;
    const iterationInputTokens  = genResult.inputTokens  + evalResult.inputTokens;
    const iterationOutputTokens = genResult.outputTokens + evalResult.outputTokens;
    const iterationTotalTokens  = iterationInputTokens   + iterationOutputTokens;

    let anomalyType: IterationRecord['anomalyType'] = undefined;

    // Check 1: Duplicate output (skip on first iteration — no previous output).
    if (state.lastOutput && isDuplicateOutput(genResult.output, state.lastOutput)) {
      anomalyType = 'DUPLICATE_OUTPUT';
    }

    // Check 2: Budget spike (only if no duplicate already flagged).
    if (
      !anomalyType &&
      isBudgetSpike(iterationCostUsd, state.totalCostUsd, config.maxBudgetUsd, config.maxIterations)
    ) {
      anomalyType = 'BUDGET_SPIKE';
    }

    // ── Build IterationRecord ──────────────────────────────────────────────
    // Exactly one record per successful generate+evaluate cycle.
    // costUsd = gen.costUsd + eval.costUsd — both already include ALL their
    // internal retry costs (per AGENTS.md rule).

    const iterationId = crypto.randomUUID();
    const createdAt   = new Date().toISOString();

    const iterationRecord: IterationRecord = {
      id:                      iterationId,
      runId:                   state.runId,
      iterationNumber,

      // Generator
      generatorPromptSnapshot,             // captured before the call
      generatorOutput:         genResult.output,
      generatorTurnsUsed:      genResult.turnsUsed,
      generatorRetryCount:     genResult.infraRetryCount,

      // Evaluator
      criterionResults:        evalResult.criterionResults,
      score:                   evalResult.score,     // weighted average, never model-supplied
      verdict:                 evalResult.verdict,
      feedback:                evalResult.feedback,
      evaluatorRawJson:        evalResult.rawJson,   // stored even when parsing required retries

      // Tokens (generator + evaluator combined)
      inputTokens:  iterationInputTokens,
      outputTokens: iterationOutputTokens,
      totalTokens:  iterationTotalTokens,

      // Cost = gen cost + eval cost (each includes all retry costs)
      costUsd: iterationCostUsd,

      durationMs: Date.now() - iterationStartMs,
      createdAt,
      anomalyType,
    };

    // ── Update run state ───────────────────────────────────────────────────
    // Update before persisting so D1 gets the up-to-date totals.

    state.totalCostUsd        += iterationCostUsd;
    state.totalTokens         += iterationTotalTokens;
    state.iterationsCompleted  = iterationNumber;   // mark this cycle as complete
    state.lastOutput           = genResult.output;  // store for next duplicate check
    state.lastFeedback         = evalResult.feedback;
    state.iterations.push(iterationRecord);

    // ── Persist to D1 ─────────────────────────────────────────────────────
    // D1 write happens before broadcast so the data is durable first.

    await this.persistIteration(iterationRecord);
    await this.persistRunUpdate(state);
    await this.saveState(state);

    // ── Broadcast iteration event ──────────────────────────────────────────

    this.broadcast({ type: 'iteration', iteration: iterationRecord });

    // ── Anomaly: flag, broadcast, stop ────────────────────────────────────
    // Anomaly data is already written to the iteration row in D1 above.

    if (anomalyType) {
      this.broadcast({
        type:            'anomaly',
        anomalyType,
        iterationNumber,
      });
      await this.terminateRun(state, RunStatus.ERROR, RunTerminationReason.ANOMALY);
      return;
    }

    // ── Pass verdict: run succeeded ────────────────────────────────────────

    if (evalResult.verdict === 'pass') {
      await this.terminateRun(state, RunStatus.SUCCEEDED, RunTerminationReason.PASS);
      return;
    }

    // ── Post-iteration budget / iteration limits ───────────────────────────
    // Terminate immediately rather than scheduling an unnecessary extra alarm tick.

    if (state.totalCostUsd >= config.maxBudgetUsd) {
      await this.terminateRun(state, RunStatus.FAILED_BUDGET, RunTerminationReason.MAX_BUDGET);
      return;
    }

    if (state.iterationsCompleted >= config.maxIterations) {
      await this.terminateRun(state, RunStatus.FAILED_ITERATIONS, RunTerminationReason.MAX_ITERATIONS);
      return;
    }

    // ── Fail verdict: schedule next iteration ──────────────────────────────
    // 1-second brief backoff before the next alarm tick.

    await this.ctx.storage.setAlarm(Date.now() + 1_000);
  }

  // ── Unrecoverable error handler ─────────────────────────────────────────────

  /**
   * Called when generator.ts or evaluator.ts throws a non-retriable error
   * (i.e., after their own internal infra retries are exhausted).
   *
   * Run-level retry budget: up to 3 retries (retryCount 1, 2 → RETRYING;
   * retryCount 3 → ERROR).  Each retry reschedules the SAME iterationNumber —
   * no extra iterations are created.
   */
  private async handleUnrecoverableError(
    state: ExecutorState,
    err:   unknown,
  ): Promise<void> {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const errorType =
      err instanceof GeneratorError ? err.errorType :
      err instanceof EvaluatorError ? err.errorType :
      ErrorType.UNKNOWN;

    state.lastError     = errorMessage;
    state.lastErrorType = errorType;
    state.lastErrorAt   = new Date().toISOString();

    if (errorType === ErrorType.INVALID_RESPONSE) {
      await this.terminateRun(state, RunStatus.ERROR, RunTerminationReason.ERROR);
      return;
    }

    state.retryCount++;

    if (state.retryCount < 3) {
      // Still within retry budget — enter RETRYING, reschedule in 30s.
      state.runStatus = RunStatus.RETRYING;
      await this.saveState(state);
      await this.persistRunUpdate(state);

      this.broadcast({
        type:         'status',
        status:       RunStatus.RETRYING,
        retryAttempt: state.retryCount,
        errorReason:  errorMessage,
      });

      await this.ctx.storage.setAlarm(Date.now() + 30_000);
    } else {
      // Retry budget exhausted → hard ERROR.
      await this.terminateRun(state, RunStatus.ERROR, RunTerminationReason.ERROR);
    }
  }

  // ── Run finalization ────────────────────────────────────────────────────────

  /**
   * Moves the run to a terminal state, persists to D1, and broadcasts the
   * final `done` event.  Called for all terminal outcomes:
   *   SUCCEEDED, FAILED_BUDGET, FAILED_ITERATIONS, ERROR (including ANOMALY).
   */
  private async terminateRun(
    state:               ExecutorState,
    status:              RunStatus,
    terminationReason:   RunTerminationReason,
  ): Promise<void> {
    state.runStatus          = status;
    state.terminationReason  = terminationReason;   // stored explicitly, never inferred
    state.finishedAt         = new Date().toISOString();

    await this.saveState(state);
    await this.persistFinalRun(state);

    this.broadcast({ type: 'done', run: this.toRunRecord(state) });
  }

  // ── WebSocket lifecycle (hibernatable) ─────────────────────────────────────

  webSocketMessage(ws: WebSocket, _message: string | ArrayBuffer): void {
    // Observatory clients only receive; they do not send commands.
    // Close with 1003 (Unsupported Data) if a message arrives.
    try { ws.close(1003, 'Unsupported'); } catch { /* already closed */ }
  }

  webSocketClose(
    _ws:      WebSocket,
    _code:    number,
    _reason:  string,
    _wasClean: boolean,
  ): void {
    // Cleanup is managed automatically by the hibernation runtime.
    // No action needed for MVP.
  }

  // ── Helpers: broadcast ──────────────────────────────────────────────────────

  /**
   * Fans the event out to every connected hibernatable WebSocket.
   * Swallows per-socket send errors — a closed socket should not abort the run.
   */
  private broadcast(event: RunStreamEvent): void {
    const msg = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(msg); } catch { /* socket closed; ignore */ }
    }
  }

  // ── Helpers: prompt building ────────────────────────────────────────────────

  /**
   * Builds the exact string that will be sent to the generator as the user prompt.
   * This string is also saved verbatim as generatorPromptSnapshot.
   *
   * Iteration 1:       goal only.
   * Iteration 2+:      goal + feedback.summary + feedback.recommendations (joined).
   */
  private buildGeneratorPrompt(config: LoopConfig, lastFeedback?: StructuredFeedback): string {
    if (!lastFeedback) {
      return config.goal;
    }

    const recommendationLines = lastFeedback.recommendations
      .map(r => `- ${r}`)
      .join('\n');

    return [
      config.goal,
      '',
      `Previous evaluation summary: ${lastFeedback.summary}`,
      '',
      'Recommendations to address in this iteration:',
      recommendationLines,
    ].join('\n');
  }

  // ── Helpers: DO state storage ───────────────────────────────────────────────

  private async loadState(): Promise<ExecutorState | undefined> {
    return this.ctx.storage.get<ExecutorState>('state');
  }

  private async saveState(state: ExecutorState): Promise<void> {
    await this.ctx.storage.put('state', state);
    // Also persist runId as a top-level key so handleStart's guard is fast.
    await this.ctx.storage.put('runId', state.runId);
  }

  // ── Helpers: D1 persistence ─────────────────────────────────────────────────

  /**
   * Inserts one completed iteration row plus all its criterion_result rows
   * in a single D1 batch for atomicity.
   */
  private async persistIteration(iteration: IterationRecord): Promise<void> {
    const iterStmt = this.env.DB.prepare(
      `INSERT INTO iterations (
         id, run_id, iteration_number,
         generator_prompt_snapshot, generator_output,
         generator_turns_used, generator_retry_count,
         score, verdict, feedback_json, evaluator_raw_json,
         input_tokens, output_tokens, total_tokens,
         cost_usd, duration_ms,
         anomaly_type, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      iteration.id,
      iteration.runId,
      iteration.iterationNumber,
      iteration.generatorPromptSnapshot,
      iteration.generatorOutput,
      iteration.generatorTurnsUsed,
      iteration.generatorRetryCount,
      iteration.score,
      iteration.verdict,
      JSON.stringify(iteration.feedback),
      iteration.evaluatorRawJson ?? null,
      iteration.inputTokens,
      iteration.outputTokens,
      iteration.totalTokens,
      iteration.costUsd,
      iteration.durationMs,
      iteration.anomalyType ?? null,
      iteration.createdAt,
    );

    const criterionStmts = iteration.criterionResults.map(cr =>
      this.env.DB.prepare(
        `INSERT INTO criterion_results
           (iteration_id, criterion_id, criterion_name, weight, score, passed, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        iteration.id,
        cr.criterionId,
        cr.criterionName,
        cr.weight,
        cr.score,
        cr.passed ? 1 : 0,  // SQLite boolean
        cr.reason,
      ),
    );

    await this.env.DB.batch([iterStmt, ...criterionStmts]);
  }

  /**
   * Updates the runs row with current run state during an active (non-terminal) run.
   * Used after each iteration and after RETRYING transitions.
   */
  private async persistRunUpdate(state: ExecutorState): Promise<void> {
    await this.env.DB.prepare(
      `UPDATE runs SET
         status         = ?,
         total_cost_usd = ?,
         total_tokens   = ?,
         retry_count    = ?,
         last_error     = ?,
         last_error_type = ?,
         last_error_at  = ?
       WHERE id = ?`,
    ).bind(
      state.runStatus,
      state.totalCostUsd,
      state.totalTokens,
      state.retryCount,
      state.lastError     ?? null,
      state.lastErrorType ?? null,
      state.lastErrorAt   ?? null,
      state.runId,
    ).run();
  }

  /**
   * Updates the runs row for terminal states: sets termination_reason and
   * finished_at in addition to all the fields updated by persistRunUpdate.
   *
   * AGENTS.md: termination_reason is stored explicitly — never inferred from status.
   */
  private async persistFinalRun(state: ExecutorState): Promise<void> {
    await this.env.DB.prepare(
      `UPDATE runs SET
         status             = ?,
         termination_reason = ?,
         total_cost_usd     = ?,
         total_tokens       = ?,
         retry_count        = ?,
         last_error         = ?,
         last_error_type    = ?,
         last_error_at      = ?,
         finished_at        = ?
       WHERE id = ?`,
    ).bind(
      state.runStatus,
      state.terminationReason ?? null,   // explicitly stored
      state.totalCostUsd,
      state.totalTokens,
      state.retryCount,
      state.lastError      ?? null,
      state.lastErrorType  ?? null,
      state.lastErrorAt    ?? null,
      state.finishedAt     ?? null,
      state.runId,
    ).run();
  }

  // ── Helpers: type mapping ────────────────────────────────────────────────────

  /**
   * Constructs a RunRecord from the internal ExecutorState.
   * Used for GET /state responses and the `done` broadcast event.
   */
  private toRunRecord(state: ExecutorState): RunRecord {
    return {
      id:                 state.runId,
      loopId:             state.config.id,
      status:             state.runStatus,
      terminationReason:  state.terminationReason,
      iterations:         state.iterations,
      totalCostUsd:       state.totalCostUsd,
      totalTokens:        state.totalTokens,
      retryCount:         state.retryCount,
      lastError:          state.lastError,
      lastErrorType:      state.lastErrorType as (typeof ErrorType)[keyof typeof ErrorType] | undefined,
      lastErrorAt:        state.lastErrorAt,
      startedAt:          state.startedAt,
      finishedAt:         state.finishedAt,
    };
  }
}

// ── Utility ──────────────────────────────────────────────────────────────────

function isTerminalStatus(status: RunStatus): boolean {
  return (
    status === RunStatus.SUCCEEDED ||
    status === RunStatus.FAILED_BUDGET ||
    status === RunStatus.FAILED_ITERATIONS ||
    status === RunStatus.CANCELLED ||
    status === RunStatus.ERROR
  );
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
