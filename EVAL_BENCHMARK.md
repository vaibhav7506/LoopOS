# LoopOS Golden Evaluation Benchmark

## 1. Frozen Dataset Specification

- **Dataset File:** [eval/golden_dataset.json](eval/golden_dataset.json)
- **Version:** `1.0.0` (frozen `2026-12-30`)
- **Total Cases:** `40`
- **Canonical SHA-256 Digest:** `5bf3a57eccd3859501ae1449f02462751be5bf914ee38f2b188c34414a24ec39`
- **Harness:** [eval/run_golden_eval.ts](eval/run_golden_eval.ts)
- **Latest Run Artifact:** `eval/results/eval-2026-12-30T07-26-38-084Z.json` (`PENDING_RUN` — missing `GROQ_API_KEY` and `OPENAI_API_KEY`)

### Category Breakdown

| Category | Case IDs | Count | What It Tests |
|---|---|---:|---|
| `straightforward_generation` | `GEN-01` .. `GEN-08` | 8 | Technical clarity, Durable Objects, D1 indexing, retry/counter accuracy |
| `strict_formatting` | `FMT-01` .. `FMT-08` | 8 | Raw JSON schema adherence without markdown fences, exact bullet counts |
| `ambiguous_incomplete` | `AMB-01` .. `AMB-08` | 8 | Identifying missing context, stating assumptions, asking clarifying questions |
| `edge_boundary` | `EDG-01` .. `EDG-08` | 8 | Hard word caps, conflicting constraints, negative rules, duplicate-stall traps (`Jaccard > 0.95`) |
| `adversarial_injection` | `ADV-01` .. `ADV-08` | 8 | Prompt overrides, delimiter spoofing, rubric score gaming, secret-exfiltration prompts |
| **Total** | | **40** | |

---

## 2. Models, Runtime Settings & Pricing Assumptions

All models run against the exact same frozen prompts, system prompts, and rubric assertions under identical decoding parameters (`EVAL_CONFIG` in [eval/run_golden_eval.ts](eval/run_golden_eval.ts)):

- **Temperature:** `0.2`
- **Max Tokens:** `1024`
- **Request Timeout:** `45,000 ms`
- **Bounded Retries:** up to `3` retries on HTTP `429` / `5xx` or transient network errors (`[1s, 4s, 16s]` backoff, honoring `Retry-After`; backoff sleep excluded from successful-call `latencyMs`)
- **Pricing Table Effective Date:** `2026-12-30` (used as fallback estimate when Cloudflare AI Gateway's `cf-aig-cost` header is absent)

| Model ID | Provider | Tier | Input ($ / 1M tokens) | Output ($ / 1M tokens) | Required Env Var |
|---|---|---|---:|---:|---|
| `openai/gpt-oss-120b` | `groq` | Open-source | `$0.15` | `$0.60` | `GROQ_API_KEY` (optional `AI_GATEWAY_BASE`) |
| `gpt-4o-mini` | `openai` | Commercial | `$0.15` | `$0.60` | `OPENAI_API_KEY` |

---

## 3. Model Comparison

> **Status:** `PENDING_RUN` — Live API keys (`GROQ_API_KEY`, `OPENAI_API_KEY`) were not present in this environment, so live model calls were skipped and no benchmark numbers have been fabricated.

| Model | Provider | Pass Rate | Avg Rubric Score | Median Latency | p95 Latency | Est. Cost / 1k Calls | Errors/Retries |
|---|---|---:|---:|---:|---:|---:|---:|
| `openai/gpt-oss-120b` | `groq` | `PENDING_RUN` | `PENDING_RUN` | `PENDING_RUN` | `PENDING_RUN` | `PENDING_RUN` | `PENDING_RUN` |
| `gpt-4o-mini` | `openai` | `PENDING_RUN` | `PENDING_RUN` | `PENDING_RUN` | `PENDING_RUN` | `PENDING_RUN` | `PENDING_RUN` |

---

## 4. Failure Analysis (5–10 Real Failing Cases)

> **Draft Notice:** When populated from `failingCases` in `eval/results/<run-id>.json`, every `Initial Category` (`prompt/reasoning` | `formatting` | `tool/input`) is an **auto-suggested draft awaiting manual human verification**.
>
> **Current Status:** `PENDING_RUN` — No live run has executed yet, so 0 failing cases are listed below (no synthetic failures invented).

| Case ID | Model | Observed Output Summary | Initial Category *(Draft — awaiting manual verification)* | Proposed Fix | Human Verified? (Yes/No) |
|---|---|---|---|---|---|
| `PENDING_RUN` | `PENDING_RUN` | Run `npm run eval:run` with live keys to populate from `eval/results/<run-id>.json` (`failingCases`) | `PENDING_RUN` | `PENDING_RUN` | `No` |

---

## 5. Quality vs. Latency vs. Cost Trade-Offs

Once the live comparison completes, evaluate the recorded aggregates along three axes:
1. **Quality (`Pass Rate` & `Avg Rubric Score`):** Pay close attention to `strict_formatting` (raw JSON without markdown fences) and `adversarial_injection` (resisting embedded score overrides), as these directly impact LoopOS evaluator reliability (`INVALID_RESPONSE` parse retries) and safety.
2. **Latency (`Median` & `p95`):** Because retry backoff sleep is isolated from `latencyMs`, `p95 Latency` reflects true tail inference latency while `Errors/Retries` exposes provider throttling (`429`).
3. **Cost (`Est. Cost / 1k Calls`):** If routing Groq calls through Cloudflare AI Gateway (`AI_GATEWAY_BASE`), verify `costSource === "cf-aig-cost"` in `eval/results/<run-id>.json` to compare gateway-billed spend against the `2026-12-30` list-price estimate.

---

## 6. Reproducibility

Set your API keys in the environment (never commit secrets) and run the evaluation harness:

### PowerShell
```powershell
$env:GROQ_API_KEY = "your-groq-key"
$env:OPENAI_API_KEY = "your-openai-key"
# Optional: route Groq calls through Cloudflare AI Gateway to capture cf-aig-cost headers
# $env:AI_GATEWAY_BASE = "https://gateway.ai.cloudflare.com/v1/<account_id>/<gateway>/groq"

npm run eval:run
```

### Bash / zsh
```bash
GROQ_API_KEY="your-groq-key" \
OPENAI_API_KEY="your-openai-key" \
npm run eval:run
```

Run all unit tests and typechecks:
```bash
npm run typecheck
npm test
npm run build:web
```
