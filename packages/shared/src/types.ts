// ─────────────────────────────────────────────────────────────────────────────
// packages/shared/src/types.ts
// Single source of truth for all LoopOS types.
// AGENTS.md rule: No type definitions live anywhere else in the monorepo.
// ─────────────────────────────────────────────────────────────────────────────

// ── Effort ───────────────────────────────────────────────────────────────────

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

// ── Loop config ───────────────────────────────────────────────────────────────

export interface RubricCriterion {
  id: string;          // stable UUID, referenced in CriterionResult
  name: string;        // short label, e.g. "Dialogue Realism"
  description: string; // what "passing" looks like
  weight: number;      // 1–5, used for weighted score average
}

export interface LoopConfig {
  id: string;
  name: string;
  goal: string;
  generatorSystemPrompt?: string;
  rubric: RubricCriterion[];
  passScore: number;              // minimum weighted average to trigger pass check (e.g. 7.0)
  maxIterations: number;
  maxTurnsPerIteration: number;
  maxBudgetUsd: number;
  effort: Effort;
  allowWebSearch: boolean;
  schemaVersion: number;          // default 1, bump on breaking config changes
}

// ── Structured Feedback (never a plain string) ────────────────────────────────

export interface StructuredFeedback {
  summary: string;           // ≤ 2 sentences for generator's next prompt
  issues: string[];          // specific problems found
  recommendations: string[]; // actionable fixes
}

// ── Per-criterion evaluation result ──────────────────────────────────────────
// AGENTS.md rule: criterion-level `passed` is the evaluator's own boolean
// judgment. It must NOT be derived from or tied to `passScore`.
// `passScore` is only the gate on the computed weighted average of the run.

export interface CriterionResult {
  criterionId: string;
  criterionName: string;
  weight: number;
  score: number;   // 0–10
  passed: boolean; // evaluator's own boolean judgment — independent of passScore
  reason: string;  // one sentence explanation
}

// ── Iteration ─────────────────────────────────────────────────────────────────

export interface IterationRecord {
  id: string;
  runId: string;
  iterationNumber: number;

  // Generator output
  generatorPromptSnapshot: string; // exact prompt sent this iteration (for debugging)
  generatorOutput: string;
  generatorTurnsUsed: number;
  generatorRetryCount: number;    // infra retries within this iteration (never counts as extra iterations)

  // Evaluator output
  criterionResults: CriterionResult[];
  score: number;                  // weighted average of criterionResults[].score — computed, never model-supplied
  verdict: "pass" | "fail";
  feedback: StructuredFeedback;
  evaluatorRawJson?: string;      // raw evaluator API response string, nullable — stored even on parse failure

  // Token metrics — always populated, never deferred
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;

  // Cost — sourced from AI Gateway `cf-aig-cost` response header, never hardcoded rates.
  // Includes ALL retry call costs within this iteration, not just the final successful call.
  costUsd: number;

  // Timing
  durationMs: number;
  createdAt: string;

  // Anomaly — nullable; set only when an anomaly check triggers
  anomalyType?: "DUPLICATE_OUTPUT" | "BUDGET_SPIKE";
}

// ── Run ───────────────────────────────────────────────────────────────────────

export enum RunStatus {
  QUEUED     = "QUEUED",
  GENERATING = "GENERATING",
  EVALUATING = "EVALUATING",
  RETRYING   = "RETRYING",           // infra-level retry in progress (does not create an extra iteration)
  SUCCEEDED  = "SUCCEEDED",
  FAILED_BUDGET     = "FAILED_BUDGET",
  FAILED_ITERATIONS = "FAILED_ITERATIONS",
  CANCELLED  = "CANCELLED",
  ERROR      = "ERROR",
}

// AGENTS.md rule: RunTerminationReason must be stored explicitly in the DB.
// Never infer it from RunStatus — they are separate fields.
export enum RunTerminationReason {
  PASS           = "PASS",
  MAX_ITERATIONS = "MAX_ITERATIONS",
  MAX_BUDGET     = "MAX_BUDGET",
  ANOMALY        = "ANOMALY",
  CANCELLED      = "CANCELLED",
  ERROR          = "ERROR",
}

export enum ErrorType {
  RATE_LIMIT      = "RATE_LIMIT",
  TIMEOUT         = "TIMEOUT",
  NETWORK         = "NETWORK",
  PROVIDER_ERROR  = "PROVIDER_ERROR",
  INVALID_RESPONSE = "INVALID_RESPONSE",
  UNKNOWN         = "UNKNOWN",
}

export interface RunRecord {
  id: string;
  loopId: string;
  status: RunStatus;
  terminationReason?: RunTerminationReason; // stored explicitly, never inferred from status
  iterations: IterationRecord[];
  totalCostUsd: number;   // sum of ALL iteration costUsd values (each already includes retry costs)
  totalTokens: number;
  retryCount: number;     // run-level infra retry counter (orthogonal to iteration count and turns)
  lastError?: string;
  lastErrorType?: ErrorType;
  lastErrorAt?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface RunSummary {
  id: string;
  loopId: string;
  status: RunStatus;
  terminationReason?: RunTerminationReason;
  totalCostUsd: number;
  totalTokens: number;
  iterationCount: number;
  latestScore?: number;
  startedAt: string;
  finishedAt?: string;
}

// ── WebSocket stream events ───────────────────────────────────────────────────

export type RunStreamEvent =
  | { type: "status";    status: RunStatus; retryAttempt?: number; errorReason?: string }
  | { type: "iteration"; iteration: IterationRecord }
  | { type: "anomaly";   anomalyType: "DUPLICATE_OUTPUT" | "BUDGET_SPIKE"; iterationNumber: number }
  | { type: "done";      run: RunRecord };

// ── Internal: Generator result ────────────────────────────────────────────────
// Used exclusively by apps/api/src/lib/generator.ts.
// Not stored directly in D1 — fields are distributed into IterationRecord.

export interface GeneratorResult {
  output: string;
  turnsUsed: number;
  infraRetryCount: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;   // from AI Gateway cf-aig-cost header (accumulated across all retry calls)
  stopReason: "end_turn" | "max_turns" | "max_budget" | "refusal";
}

// ── Internal: Evaluator result ────────────────────────────────────────────────
// Used exclusively by apps/api/src/lib/evaluator.ts.
// score is the computed weighted average — NEVER a model-supplied number.

export interface EvaluatorResult {
  criterionResults: CriterionResult[];
  score: number;          // computed: sum(score * weight) / sum(weight)
  verdict: "pass" | "fail";
  feedback: StructuredFeedback;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;        // from AI Gateway cf-aig-cost header
  rawJson: string;        // raw evaluator response — stored as evaluatorRawJson in IterationRecord
}
