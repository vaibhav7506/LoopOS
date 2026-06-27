# LoopOS — The Operating System for Self-Improving AI Systems

LoopOS is an observability-first platform for loop-engineered self-improving AI systems. Rather than focusing on drag-and-drop workflow builders, LoopOS provides the **Loop Observatory** — a real-time tracking dashboard where users can define goals and evaluation rubrics, run autonomous generator-evaluator loops, and watch agent performance improve cycle-by-cycle with complete scoring, token usage, cost, and anomaly telemetry.

---

## Architecture Overview

LoopOS is structured as a monorepo utilizing `npm workspaces`:

```
loopos/
├── package.json                     # npm workspaces root
├── packages/
│   └── shared/                      # Shared library
│       └── src/types.ts             # Source of truth for TypeScript types
└── apps/
    ├── api/                         # Cloudflare Worker (Hono backend)
    │   ├── src/
    │   │   ├── index.ts             # Hono endpoints & routing
    │   │   ├── types.ts             # Worker environment bindings
    │   │   ├── db/schema.sql        # Database migration schema
    │   │   ├── lib/
    │   │   │   ├── generator.ts     # Generator agent loop (multi-turn + budget guard)
    │   │   │   ├── evaluator.ts     # Evaluator grading logic (parse retries)
    │   │   │   └── anomaly.ts       # Anomaly rule assertions (duplicate, spike)
    │   │   └── durable-objects/
    │   │       └── loop-executor.ts # Alarm-based iteration DO state machine
    │   └── wrangler.toml
    └── web/                         # React frontend (Vite)
        ├── src/
        │   ├── main.tsx             # React mount
        │   ├── App.tsx              # Double-view navigation router
        │   ├── store/
        │   │   └── loop-store.ts    # Zustand global state & WS stream handler
        │   └── components/
        │       ├── LoopBuilder.tsx  # Loop parameters & Rubric editor
        │       └── Observatory.tsx  # Real-time charts, metrics & diff logs
        ├── vite.config.ts
        └── tailwind.config.js
```

- **packages/shared**: Contains shared TS types.
- **apps/api**: Runs as a Cloudflare Worker using Hono. Employs a hibernatable **Durable Object** (`LoopExecutor`) to run the main generator-evaluator state machine under an alarm scheduler. Uses Cloudflare D1 for storage. All Anthropic Claude calls route through Cloudflare AI Gateway.
- **apps/web**: Single Page React 18 application styled with TailwindCSS, using Zustand for state synchronization and Recharts for progress visualization.

---

## Getting Started

### 1. Installation
Clone the repository and install the dependencies from the root directory:
```bash
npm install
```

### 2. D1 Database Setup
Create the Cloudflare D1 database:
```bash
npx wrangler d1 create loopos
```

- Copy the `database_id` outputted by the command.
- Open `apps/api/wrangler.toml` and paste it into the `database_id` field:
```toml
[[d1_databases]]
binding = "DB"
database_name = "loopos"
database_id = "YOUR_DATABASE_ID_HERE"
```

Initialize the database schema tables:
- **Local Dev D1 Database:**
  ```bash
  npm run db:migrate:local
  ```
- **Remote Production D1 Database:**
  ```bash
  npm run db:migrate:remote
  ```

### 3. Cloudflare AI Gateway Configuration
All model calls must route through Cloudflare AI Gateway to enable unified cost headers reading.
1. Log into your Cloudflare Dashboard, navigate to **AI Gateway**, and create a new Gateway.
2. Select **Groq** as the API provider for the current test configuration.
3. Obtain your AI Gateway base URL (e.g. `https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_name}/groq`).
4. Paste this URL into `apps/api/wrangler.toml` under `AI_GATEWAY_BASE`:
```toml
[vars]
AI_GATEWAY_BASE = "https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_name}/groq"
```

### 4. Set Groq API Secret Key
Configure the Groq API key as a secret on your Worker environment. The key must never be committed to source control:
- **Local development:** Create a file named `apps/api/.dev.vars` and add the key:
  ```env
  GROQ_API_KEY=your-actual-api-key-here
  ```
- **Remote deployment:** Run the wrangler secret command:
  ```bash
  npx wrangler secret put GROQ_API_KEY --cwd apps/api
  ```

---

## Local Development

Start both the backend API and the frontend client simultaneously in development mode:

1. **Start the API Server (Cloudflare Worker on port 8787):**
   ```bash
   npm run dev:api
   ```
2. **Start the React Frontend (Vite server on port 3000 with relative API proxy):**
   ```bash
   npm run dev:web
   ```
3. Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Production Deployment

1. **Apply remote database migration:**
   ```bash
   npm run db:migrate:remote
   ```
2. **Deploy the Hono API Worker & Durable Object:**
   ```bash
   npm run deploy:api
   ```
3. **Build and Deploy React Frontend:**
   Build frontend assets:
   ```bash
   npm run build --workspace=apps/web
   ```
   *The generated static build files in `apps/web/dist` can be deployed directly to Cloudflare Pages.*
