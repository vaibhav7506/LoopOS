// ─────────────────────────────────────────────────────────────────────────────
// apps/api/src/lib/generator.ts
//
// Generator agent loop (Groq/OpenAI compatible test-only version).
//
// ─────────────────────────────────────────────────────────────────────────────

import type {
  LoopConfig,
  Effort,
  GeneratorResult,
} from '@loopos/shared';
import { ErrorType } from '@loopos/shared';
import type { Env } from '../types';

// ── Constants ─────────────────────────────────────────────────────────────────

const EFFORT_MAX_TOKENS: Record<Effort, number> = {
  low:    2_048,
  medium: 4_096,
  high:   8_192,
  xhigh: 16_384,
  max:   32_768,
};

const TRANSIENT_HTTP_CODES = new Set([408, 429, 503, 504]);

const TRANSIENT_NET_PATTERNS = [
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'fetch failed',
  'network error',
];

const BACKOFF_MS = [1_000, 4_000, 16_000] as const;

// ── Internal error class ──────────────────────────────────────────────────────

export class GeneratorError extends Error {
  constructor(
    message: string,
    public readonly errorType: ErrorType,
  ) {
    super(message);
    this.name = 'GeneratorError';
  }
}

// ── OpenAI API types (internal to this file) ──────────────────────────────────

interface OpenAIResponse {
  choices: Array<{
    message: {
      role: string;
      content: string;
    };
    finish_reason: string;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
  };
}

interface CostAccumulator {
  infraRetries: number;
  allCallsCostUsd: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function parseCfAigCost(response: Response): number {
  const raw = response.headers.get('cf-aig-cost');
  if (!raw) return 0;
  const val = parseFloat(raw);
  return Number.isFinite(val) ? val : 0;
}

function isTransientHttpCode(status: number): boolean {
  return TRANSIENT_HTTP_CODES.has(status);
}

function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  return TRANSIENT_NET_PATTERNS.some(p => msg.includes(p));
}

function errorTypeForHttpStatus(status: number): ErrorType {
  if (status === 429) return ErrorType.RATE_LIMIT;
  return ErrorType.PROVIDER_ERROR;
}

// ── Core HTTP call with infra retry ──────────────────────────────────────────

async function callGroqWithRetry(
  url: string,
  body: Record<string, unknown>,
  apiKey: string,
  accum: CostAccumulator,
): Promise<{ data: OpenAIResponse; inputTokens: number; outputTokens: number }> {
  let attempt = 0;

  while (true) {
    let response: Response;
    try {
      response = await fetch(url, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'cf-aig-authorization': `Bearer ${apiKey}`,
  },
  body: JSON.stringify(body),
});
    } catch (networkErr) {
      if (isTransientNetworkError(networkErr) && attempt < 3) {
        accum.infraRetries++;
        await sleep(BACKOFF_MS[attempt] ?? 16_000);
        attempt++;
        continue;
      }
      const msg = networkErr instanceof Error ? networkErr.message : 'Network error';
      const errType = msg.includes('ETIMEDOUT') ? ErrorType.TIMEOUT : ErrorType.NETWORK;
      throw new GeneratorError(msg, errType);
    }

    const callCost = parseCfAigCost(response);
    accum.allCallsCostUsd += callCost;

if (!response.ok) {
  const errorText = await response.text();

  console.log('====================');
  console.log('GROQ REQUEST FAILED');
  console.log('STATUS:', response.status);
  console.log('BODY:', errorText);
  console.log('URL:', url);
  console.log('====================');

  throw new GeneratorError(
    `Groq error ${response.status}: ${errorText}`,
    errorTypeForHttpStatus(response.status),
  );
}
    if (response.ok) {
      const data = (await response.json()) as OpenAIResponse;
      return {
        data,
        inputTokens:  data.usage?.prompt_tokens  ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
      };
    }

    if (isTransientHttpCode(response.status) && attempt < 3) {
      accum.infraRetries++;
      let waitMs = BACKOFF_MS[attempt] ?? 16_000;
      if (response.status === 429) {
        const retryAfterHeader = response.headers.get('Retry-After');
        if (retryAfterHeader) {
          const secs = parseFloat(retryAfterHeader);
          if (Number.isFinite(secs) && secs > 0) waitMs = secs * 1_000;
        }
      }
      await sleep(waitMs);
      attempt++;
      continue;
    }

    const bodyText = await response.text().catch(() => '');
    throw new GeneratorError(
      `Groq error ${response.status}: ${bodyText.slice(0, 256)}`,
      errorTypeForHttpStatus(response.status),
    );
  }
}

// ── Public generator entry point ─────────────────────────────────────────────
export async function runGenerator(
  config: LoopConfig,
  prompt: string,
  env: Env,
): Promise<GeneratorResult> {

  const url = `${env.AI_GATEWAY_BASE}/v1/chat/completions`;

  console.log("========== GENERATOR DEBUG ==========");
  console.log("AI_GATEWAY_BASE =", env.AI_GATEWAY_BASE);
  console.log("GROQ KEY EXISTS =", !!env.GROQ_API_KEY);
  console.log("API KEY LENGTH =", env.GROQ_API_KEY?.length);
  console.log("API KEY FIRST 10 =", env.GROQ_API_KEY?.slice(0, 10));
  console.log("API KEY LAST 5 =", env.GROQ_API_KEY?.slice(-5));
  console.log("URL =", url);
  console.log("=====================================");

  const maxTokens = EFFORT_MAX_TOKENS[config.effort] ?? 4096;

  const accum: CostAccumulator = {
    infraRetries: 0,
    allCallsCostUsd: 0,
  };

  const messages: { role: string; content: string }[] = [];

  if (config.generatorSystemPrompt) {
    messages.push({
      role: "system",
      content: config.generatorSystemPrompt,
    });
  }

  messages.push({
    role: "user",
    content: prompt,
  });

  const body = {
    model: "llama-3.3-70b-versatile",
    messages,
    max_tokens: maxTokens,
  };

  const { data, inputTokens, outputTokens } =
    await callGroqWithRetry(
      url,
      body,
      env.GROQ_API_KEY,
      accum,
    );

  const output =
    data.choices?.[0]?.message?.content ?? "";

  return {
    output,
    turnsUsed: 1,
    infraRetryCount: accum.infraRetries,
    inputTokens,
    outputTokens,
    costUsd: accum.allCallsCostUsd,
    stopReason: "end_turn",
  };
}