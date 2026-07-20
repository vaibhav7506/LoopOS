<div align="center">

# LoopOS

### Observability-first infrastructure for iterative AI systems

Define a goal, configure an evaluation rubric, run generator–evaluator loops, and inspect how output quality, cost, token usage, and anomalies change across iterations.

[![Live App](https://img.shields.io/badge/Live_App-Open_LoopOS-111111?style=for-the-badge&logo=cloudflare&logoColor=white)](https://loopos-web.pages.dev/)
[![GitHub](https://img.shields.io/badge/Source-View_on_GitHub-181717?style=for-the-badge&logo=github)](https://github.com/vaibhav7506/LoopOS)
[![Cloudflare](https://img.shields.io/badge/Runtime-Cloudflare_Workers-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![License](https://img.shields.io/badge/License-MIT-success?style=for-the-badge)](#license)

</div>

---

## Overview

LoopOS is an observability-first platform for building and monitoring iterative AI systems.

Instead of presenting AI workflows as opaque chains of prompts, LoopOS models improvement as a measurable loop:

1. A **generator** produces an answer.
2. An **evaluator** scores that answer against a user-defined rubric.
3. Feedback is returned to the generator.
4. The next iteration attempts to improve the result.
5. Every score, token, cost estimate, change, and anomaly is recorded.

The central product experience is the **Loop Observatory**: a live dashboard for inspecting how an AI loop behaves over time.

LoopOS does not assume that every iteration is better than the previous one. It gives users the telemetry required to verify whether quality is improving, stagnating, regressing, or becoming unstable.

---

## Why LoopOS?

Many AI tools focus on composing workflows.

LoopOS focuses on understanding what happens **inside repeated AI execution**.

Without observability, iterative AI systems can:

- consume tokens without meaningful improvement;
- repeatedly generate near-identical outputs;
- regress after an initially strong result;
- produce evaluator scores that fluctuate unexpectedly;
- exceed cost or iteration budgets;
- appear successful without showing why.

LoopOS makes these behaviours visible through scoring history, token usage, cost telemetry, output comparisons, execution events, and anomaly detection.

---

## Core Capabilities

### Loop Builder

- Define the objective of the loop
- Configure generator instructions
- Create weighted evaluation rubrics
- Set iteration limits
- Configure token and cost budgets
- Select execution parameters
- Start a new generator–evaluator run

### Generator–Evaluator Engine

- Multi-turn generator execution
- Evaluator feedback passed into subsequent iterations
- Weighted rubric scoring
- Structured evaluator responses
- Evaluator parse retries
- Iteration and budget guards
- Durable execution state

### Loop Observatory

- Real-time iteration tracking
- Score progression charts
- Rubric-level score visibility
- Token usage telemetry
- Cost estimation
- Output and feedback history
- Iteration-to-iteration diff logs
- Run status and execution events
- Live synchronization through WebSockets

### Anomaly Detection

LoopOS can flag suspicious loop behaviour such as:

- duplicate or near-duplicate output;
- sudden score spikes;
- score regression;
- stalled improvement;
- unexpected evaluator behaviour;
- budget exhaustion.

Anomalies are surfaced as evidence for review rather than treated as automatic proof of failure.

### Execution Safety

- Maximum iteration limits
- Token-budget guards
- Cost-budget checks
- Durable Object state isolation
- Alarm-based continuation
- Structured persistence in Cloudflare D1
- Provider secrets stored outside source control

---

## How LoopOS Works

```mermaid
flowchart LR
    A[Goal and Rubric] --> B[Generator]
    B --> C[Candidate Output]
    C --> D[Evaluator]
    D --> E[Rubric Scores]
    D --> F[Feedback]
    E --> G[Observatory]
    F --> H{Continue?}
    H -->|Within limits| B
    H -->|Goal reached or budget exhausted| I[Final Result]
    I --> G
```

Each loop run is coordinated by a Cloudflare Durable Object.

The Durable Object stores the active execution state, schedules the next iteration through alarms, persists results to D1, and streams updates to the frontend.

---

## Architecture

```mermaid
flowchart TB
    WEB[React Web App] --> API[Hono API Worker]
    API --> DO[LoopExecutor Durable Object]
    DO --> GEN[Generator]
    DO --> EVAL[Evaluator]
    GEN --> GATEWAY[Cloudflare AI Gateway]
    EVAL --> GATEWAY
    GATEWAY --> MODEL[Groq Model API]
    DO --> D1[(Cloudflare D1)]
    DO --> WS[WebSocket Stream]
    WS --> WEB
```

### Runtime Responsibilities

| Component | Responsibility |
|---|---|
| React web app | Loop configuration, live monitoring, charts, and result inspection |
| Hono Worker | API routing, validation, run creation, and data access |
| Durable Object | Per-loop state machine, iteration coordination, alarms, and streaming |
| Generator | Produces and revises candidate outputs |
| Evaluator | Grades outputs against the configured rubric |
| Cloudflare AI Gateway | Routes model traffic and centralizes provider telemetry |
| Cloudflare D1 | Stores loops, runs, iterations, scores, and events |
| WebSocket stream | Delivers live run updates to the Observatory |

---

## Monorepo Structure

```text
loopos/
├── package.json
│
├── packages/
│   └── shared/
│       └── src/
│           └── types.ts
│
└── apps/
    ├── api/
    │   ├── src/
    │   │   ├── index.ts
    │   │   ├── types.ts
    │   │   │
    │   │   ├── db/
    │   │   │   └── schema.sql
    │   │   │
    │   │   ├── lib/
    │   │   │   ├── generator.ts
    │   │   │   ├── evaluator.ts
    │   │   │   └── anomaly.ts
    │   │   │
    │   │   └── durable-objects/
    │   │       └── loop-executor.ts
    │   │
    │   └── wrangler.toml
    │
    └── web/
        ├── src/
        │   ├── main.tsx
        │   ├── App.tsx
        │   │
        │   ├── store/
        │   │   └── loop-store.ts
        │   │
        │   └── components/
        │       ├── LoopBuilder.tsx
        │       └── Observatory.tsx
        │
        ├── vite.config.ts
        └── tailwind.config.js
```

### Workspace Summary

#### `packages/shared`

The shared TypeScript contract layer.

It contains the source-of-truth types used by both the API and frontend, reducing contract drift between execution data and the Observatory UI.

#### `apps/api`

A Cloudflare Worker built with Hono.

It handles API routes, D1 persistence, generator and evaluator orchestration, anomaly checks, AI Gateway requests, and Durable Object bindings.

#### `apps/web`

A React and Vite single-page application.

It provides the Loop Builder and Loop Observatory, synchronizes run state through Zustand, receives live execution events, and visualizes progress with Recharts.

---

## Tech Stack

### Frontend

- React 18
- TypeScript
- Vite
- Tailwind CSS
- Zustand
- Recharts
- WebSockets

### Backend

- Cloudflare Workers
- Hono
- TypeScript
- Cloudflare Durable Objects
- Cloudflare D1
- Cloudflare AI Gateway

### Model Provider

- Groq API through Cloudflare AI Gateway

The model integration is routed through the gateway so provider traffic can be observed and managed consistently.

---

## Prerequisites

Before running LoopOS locally, install:

- Node.js 20 or newer
- npm
- A Cloudflare account
- Wrangler CLI access
- A Groq API key

You should also create a Cloudflare AI Gateway before starting model-backed loop runs.

---

## Getting Started

### 1. Clone and install

```bash
git clone https://github.com/vaibhav7506/LoopOS.git
cd LoopOS
npm install
```

---

### 2. Authenticate Wrangler

```bash
npx wrangler login
```

This opens the Cloudflare authorization flow in your browser.

---

### 3. Create the D1 database

```bash
npx wrangler d1 create loopos
```

Wrangler returns a database identifier.

Add that identifier to `apps/api/wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "loopos"
database_id = "YOUR_DATABASE_ID"
```

---

### 4. Apply the database schema

For local development:

```bash
npm run db:migrate:local
```

For the remote Cloudflare database:

```bash
npm run db:migrate:remote
```

---

### 5. Configure Cloudflare AI Gateway

In the Cloudflare dashboard:

1. Open **AI Gateway**.
2. Create a gateway for LoopOS.
3. Configure Groq as the current model provider.
4. Copy the gateway base URL.

Add the URL to `apps/api/wrangler.toml`:

```toml
[vars]
AI_GATEWAY_BASE = "https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_name}/groq"
```

Replace:

- `{account_id}` with your Cloudflare account ID;
- `{gateway_name}` with the gateway name you created.

---

### 6. Configure the Groq API key

#### Local development

Create:

```text
apps/api/.dev.vars
```

Add:

```env
GROQ_API_KEY=your-groq-api-key
```

Do not commit `.dev.vars`.

#### Production

Store the key as a Cloudflare Worker secret:

```bash
npx wrangler secret put GROQ_API_KEY --cwd apps/api
```

Wrangler prompts you to enter the key securely.

---

## Local Development

Run the API and frontend in separate terminals.

### Terminal 1 — API

```bash
npm run dev:api
```

The Cloudflare Worker runs at:

```text
http://localhost:8787
```

### Terminal 2 — Web App

```bash
npm run dev:web
```

The Vite application runs at:

```text
http://localhost:3000
```

Open the web application and create a loop from the Loop Builder.

The frontend uses its configured development proxy to communicate with the local Worker.

---

## Creating a Loop

A LoopOS run requires:

- a goal;
- generator instructions;
- at least one evaluation criterion;
- criterion weights;
- an iteration limit;
- budget settings.

Example objective:

```text
Produce a concise technical explanation of how Durable Objects
coordinate stateful Cloudflare applications.
```

Example evaluation rubric:

| Criterion | Weight | Description |
|---|---:|---|
| Technical accuracy | 40% | The explanation must correctly describe state and coordination |
| Clarity | 25% | The explanation should be understandable without unnecessary jargon |
| Completeness | 20% | It should cover identity, storage, concurrency, and alarms |
| Conciseness | 15% | It should avoid repetition and irrelevant detail |

Once started, the Loop Observatory displays every iteration and the evaluator feedback used for the next cycle.

---

## Execution Lifecycle

A loop moves through the following states:

```text
Created
  ↓
Running
  ↓
Generating
  ↓
Evaluating
  ↓
Persisting
  ↓
Scheduling next iteration
  ↓
Completed / Failed / Budget exhausted
```

The `LoopExecutor` Durable Object coordinates this lifecycle.

It uses alarm-based continuation so the loop does not depend on a single long-running request remaining open.

---

## Observability Model

LoopOS records execution data at multiple levels.

### Run-level telemetry

- current status;
- total iterations;
- aggregate token usage;
- estimated total cost;
- start and completion timestamps;
- final score;
- termination reason.

### Iteration-level telemetry

- generated output;
- evaluator feedback;
- overall score;
- rubric-level scores;
- token usage;
- estimated cost;
- execution duration;
- detected anomalies;
- change from the previous iteration.

### Why this matters

A higher final score alone does not prove that a loop behaved well.

LoopOS allows users to inspect:

- whether improvement was gradual or unstable;
- which rubric dimensions improved;
- whether additional iterations were worth their cost;
- whether the evaluator produced inconsistent results;
- whether output diversity collapsed;
- why execution stopped.

---

## Anomaly Rules

The current anomaly layer includes deterministic checks for behaviour such as duplicate output and unexpected score changes.

Example anomaly events:

```text
DUPLICATE_OUTPUT
SCORE_SPIKE
SCORE_REGRESSION
NO_MEANINGFUL_CHANGE
BUDGET_THRESHOLD_REACHED
```

Anomaly detection is intended to assist human review.

It does not automatically claim that a model response is incorrect or unsafe.

---

## Deployment

### 1. Apply the production database migration

```bash
npm run db:migrate:remote
```

### 2. Configure the production secret

```bash
npx wrangler secret put GROQ_API_KEY --cwd apps/api
```

### 3. Deploy the API Worker

```bash
npm run deploy:api
```

This deploys:

- the Hono API;
- Durable Object bindings;
- D1 bindings;
- Worker environment configuration.

### 4. Build the frontend

```bash
npm run build --workspace=apps/web
```

The production frontend is generated in:

```text
apps/web/dist
```

Deploy this directory to Cloudflare Pages.

---

## Environment and Bindings

The API Worker expects the following configuration:

| Name | Type | Purpose |
|---|---|---|
| `DB` | D1 binding | Persistent LoopOS data |
| `LOOP_EXECUTOR` | Durable Object binding | Per-run execution state |
| `AI_GATEWAY_BASE` | Worker variable | Cloudflare AI Gateway endpoint |
| `GROQ_API_KEY` | Worker secret | Groq authentication |

Secrets must never be committed to the repository.

---

## Design Principles

### Observability before autonomy

A loop should not be trusted simply because it runs without human intervention.

Its decisions, scores, costs, and failure states should remain inspectable.

### Evaluation is part of the system

LoopOS treats evaluation as an explicit execution stage rather than an informal prompt afterthought.

### Improvement must be measured

The platform records whether output quality actually changes across iterations instead of assuming repeated generation creates improvement.

### Budgets are product constraints

Iteration, token, and cost limits are enforced as part of the execution model.

### Durable execution over long requests

Long-running AI workflows should not depend on keeping one HTTP request alive.

Durable Objects and alarms provide resumable, stateful coordination.

---

## Current Scope

LoopOS currently focuses on:

- single-loop generator–evaluator execution;
- rubric-based scoring;
- Groq model calls through Cloudflare AI Gateway;
- D1-backed run persistence;
- Durable Object orchestration;
- live Observatory telemetry;
- deterministic anomaly checks.

---

## Roadmap

Planned improvements include:

- multiple model-provider adapters;
- model comparison runs;
- evaluator calibration tools;
- reusable rubric templates;
- loop versioning;
- replay and fork-from-iteration support;
- richer output diffs;
- configurable anomaly rules;
- run export;
- team workspaces;
- experiment comparison;
- automated stopping based on score convergence;
- provider-level cost reconciliation.

---

## Known Limitations

- Groq is the currently configured model provider.
- Evaluator scores depend on model consistency and rubric quality.
- Cost values may be estimates when exact provider billing data is unavailable.
- Anomaly checks are rule-based and do not replace human review.
- A rising evaluator score does not guarantee real-world output quality.
- The current implementation is focused on one generator–evaluator loop pattern rather than arbitrary workflow orchestration.

---

## Project Philosophy

LoopOS is not a drag-and-drop automation builder.

It is an execution and observability layer for developers exploring iterative AI behaviour.

The goal is not to make a model repeat itself until a score rises.

The goal is to make every iteration measurable, inspectable, budget-aware, and understandable.

---

## License

This project is licensed under the MIT License.

---

<div align="center">

Built and maintained by  
**[Vaibhav Sharma](https://www.linkedin.com/in/vaibhav-sharma-996aa8249/)**

[Portfolio](https://vaibhav7506portfolio.vercel.app/) · [GitHub](https://github.com/vaibhav7506)

</div>
