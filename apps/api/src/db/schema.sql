-- ─────────────────────────────────────────────────────────────────────────────
-- apps/api/src/db/schema.sql
-- Cloudflare D1 (SQLite) schema for LoopOS.
--
-- AGENTS.md rules enforced here:
--   • No `templates` table — V2 feature, not core runtime.
--   • No `cost_events` table — AI Gateway is the cost ledger; cost_usd per
--     iteration is cached here for fast dashboard reads only.
--   • termination_reason stored as explicit column — never inferred from status.
--   • generator_prompt_snapshot NOT NULL — always captured before generator call.
--   • evaluator_raw_json nullable — stored even on parse failure, for debugging.
--   • schema_version on loops table defaults to 1; bump on breaking LoopConfig changes.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── loops ─────────────────────────────────────────────────────────────────────
-- Static blueprint: goal + rubric + limits. Never "runs" itself.

CREATE TABLE IF NOT EXISTS loops (
  id                      TEXT    PRIMARY KEY,
  name                    TEXT    NOT NULL,
  goal                    TEXT    NOT NULL,
  generator_system_prompt TEXT,                                   -- nullable; optional field
  rubric_json             TEXT    NOT NULL,                       -- RubricCriterion[] serialised as JSON
  pass_score              REAL    NOT NULL DEFAULT 7.0,           -- gate on computed weighted average only
  max_iterations          INTEGER NOT NULL DEFAULT 5,
  max_turns_per_iteration INTEGER NOT NULL DEFAULT 10,
  max_budget_usd          REAL    NOT NULL DEFAULT 1.0,
  effort                  TEXT    NOT NULL DEFAULT 'medium',      -- Effort: low|medium|high|xhigh|max
  allow_web_search        INTEGER NOT NULL DEFAULT 0,             -- SQLite boolean: 0|1
  schema_version          INTEGER NOT NULL DEFAULT 1,             -- bump when LoopConfig shape changes
  created_at              TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ── runs ──────────────────────────────────────────────────────────────────────
-- One execution of a Loop. Lifecycle: QUEUED → … → SUCCEEDED | FAILED_* | ERROR.

CREATE TABLE IF NOT EXISTS runs (
  id                 TEXT    PRIMARY KEY,
  loop_id            TEXT    NOT NULL REFERENCES loops(id),
  status             TEXT    NOT NULL DEFAULT 'QUEUED',   -- RunStatus enum value
  termination_reason TEXT,                                -- RunTerminationReason; stored explicitly, never inferred from status
  total_cost_usd     REAL    NOT NULL DEFAULT 0,          -- sum of all iteration cost_usd (each includes retry costs)
  total_tokens       INTEGER NOT NULL DEFAULT 0,
  retry_count        INTEGER NOT NULL DEFAULT 0,          -- run-level infra retry counter; orthogonal to iteration_number
  last_error         TEXT,
  last_error_type    TEXT,                                -- ErrorType enum value
  last_error_at      TEXT,
  started_at         TEXT    NOT NULL DEFAULT (datetime('now')),
  finished_at        TEXT                                 -- NULL until run reaches a terminal status
);

-- ── iterations ────────────────────────────────────────────────────────────────
-- One generate+evaluate cycle inside a Run. Scored 0–10.
-- Infrastructure failures (retries) must NEVER create extra rows here;
-- they are absorbed into generator_retry_count on the same row.

CREATE TABLE IF NOT EXISTS iterations (
  id                         TEXT    PRIMARY KEY,
  run_id                     TEXT    NOT NULL REFERENCES runs(id),
  iteration_number           INTEGER NOT NULL,             -- 1-based; infra retries do not increment this

  -- Generator fields
  generator_prompt_snapshot  TEXT    NOT NULL,             -- exact prompt string sent to generator this iteration
  generator_output           TEXT    NOT NULL,
  generator_turns_used       INTEGER NOT NULL,
  generator_retry_count      INTEGER NOT NULL DEFAULT 0,   -- infra retries within this iteration (not extra iterations)

  -- Evaluator fields
  score                      REAL    NOT NULL,             -- computed weighted average of criterion scores; never model-supplied
  verdict                    TEXT    NOT NULL,             -- 'pass' | 'fail'
  feedback_json              TEXT    NOT NULL,             -- StructuredFeedback serialised as JSON
  evaluator_raw_json         TEXT,                         -- nullable: raw evaluator API response string; stored even on parse failure

  -- Token metrics — always populated, never deferred
  input_tokens               INTEGER NOT NULL,
  output_tokens              INTEGER NOT NULL,
  total_tokens               INTEGER NOT NULL,

  -- Cost — from AI Gateway cf-aig-cost header; includes ALL retry call costs for this iteration
  cost_usd                   REAL    NOT NULL,

  -- Timing
  duration_ms                INTEGER NOT NULL,

  -- Anomaly — nullable; set only when an anomaly check triggers on this iteration
  anomaly_type               TEXT,                         -- 'DUPLICATE_OUTPUT' | 'BUDGET_SPIKE' | NULL

  created_at                 TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ── criterion_results ─────────────────────────────────────────────────────────
-- Per-criterion evaluation result for each iteration.
-- `passed` is the evaluator's own boolean judgment — it is NOT derived from
-- or tied to loops.pass_score. pass_score is only the gate on the
-- computed weighted average score in the iterations table.

CREATE TABLE IF NOT EXISTS criterion_results (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  iteration_id   TEXT    NOT NULL REFERENCES iterations(id),
  criterion_id   TEXT    NOT NULL,      -- stable UUID matching RubricCriterion.id
  criterion_name TEXT    NOT NULL,
  weight         REAL    NOT NULL,      -- 1–5
  score          REAL    NOT NULL,      -- 0–10
  passed         INTEGER NOT NULL,      -- SQLite boolean: evaluator's own judgment; 0|1
  reason         TEXT    NOT NULL       -- one sentence explanation
);

-- ── Indexes ───────────────────────────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS idx_runs_loop_id                     ON runs(loop_id);
CREATE INDEX IF NOT EXISTS idx_iterations_run_id                ON iterations(run_id);
CREATE INDEX IF NOT EXISTS idx_criterion_results_iteration_id   ON criterion_results(iteration_id);
