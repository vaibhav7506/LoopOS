# LoopOS AGENTS.md

## Architecture
- Monorepo: npm workspaces (apps/api, apps/web, packages/shared)
- All shared TypeScript types live ONLY in packages/shared/src/types.ts
- All Anthropic API calls route through Cloudflare AI Gateway
- Durable Object is alarm-based, never a long-running fetch

## Key Files
- packages/shared/src/types.ts — source of truth for all types
- apps/api/src/lib/generator.ts — generator agent loop
- apps/api/src/lib/evaluator.ts — evaluator (separate from generator)
- apps/api/src/lib/anomaly.ts — 2 anomaly checks only (MVP)
- apps/api/src/durable-objects/loop-executor.ts — run state machine
- apps/api/src/index.ts — Hono routes
- apps/web/src/components/Observatory.tsx — core product UI

## Rules
- Generator never grades its own output
- Evaluator JSON parse failure = INVALID_RESPONSE infra error, retry max 2, not a fake fail iteration
- Score = weighted average of criterion scores (never a model-supplied number)
- cost_usd per iteration = ALL retry costs summed (including failed retry attempts)
- Infrastructure failures (429, timeout, network) must NEVER create extra iterations or affect scoring
- Business failures (max iterations, max budget) are expected outcomes — system is healthy
- RunTerminationReason enum must be stored explicitly — never infer it from RunStatus
- No hardcoded token rates — read cf-aig-cost header from AI Gateway
- No templates table in MVP
- loops table has schema_version INTEGER DEFAULT 1
- iterations table has generator_prompt_snapshot TEXT NOT NULL and evaluator_raw_json TEXT (nullable)
- Criterion-level passed is evaluator's own boolean judgment — do not tie it to passScore
- passScore is only the gate on the computed weighted average

## Do Not Touch
- Do not add drag-and-drop UI
- Do not add a templates table
- Do not mix turns / infraRetries / iterations counters
- Do not infer RunTerminationReason from RunStatus — store separately
- Do not hardcode a numeric per-criterion pass threshold (e.g. 7.0) in the evaluator system prompt — the evaluator decides pass/fail contextually from the rubric description
- Do not add an "overall score" field to the evaluator prompt
