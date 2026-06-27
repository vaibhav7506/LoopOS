export interface Env {
  DB: D1Database;
  LOOP_EXECUTOR: DurableObjectNamespace;
  AI_GATEWAY_BASE: string;
  GROQ_API_KEY: string;
}
