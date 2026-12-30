// ─────────────────────────────────────────────────────────────────────────────
// apps/api/src/lib/ai-client.ts
//
// Shared OpenAI-compatible chat completion HTTP client for Cloudflare AI Gateway.
// Handles transient HTTP/network retries, request timeouts, and cf-aig-cost
// accumulation across all call attempts.
// ─────────────────────────────────────────────────────────────────────────────

import { ErrorType } from '@loopos/shared';

const TRANSIENT_HTTP_CODES = new Set([408, 429, 503, 504]);

const TRANSIENT_NET_PATTERNS = [
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'fetch failed',
  'network error',
];

const BACKOFF_MS = [1_000, 4_000, 16_000] as const;
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_TRANSIENT_RETRIES = 3;

export interface OpenAIChatResponse {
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

export interface CallAccumulators {
  infraRetries: number;
  allCallsCostUsd: number;
}

export class AiClientError extends Error {
  constructor(
    message: string,
    public readonly errorType: ErrorType,
  ) {
    super(message);
    this.name = 'AiClientError';
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function parseCfAigCost(response: Response): number {
  const raw = response.headers.get('cf-aig-cost');
  if (!raw) return 0;
  const val = parseFloat(raw);
  return Number.isFinite(val) ? val : 0;
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    err.message.includes('ETIMEDOUT') ||
    err.message.toLowerCase().includes('timed out')
  );
}

function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (isTimeoutError(err)) return true;
  const msg = err.message;
  return TRANSIENT_NET_PATTERNS.some(p => msg.includes(p));
}

function errorTypeForHttpStatus(status: number): ErrorType {
  if (status === 429) return ErrorType.RATE_LIMIT;
  if (status === 408 || status === 504) return ErrorType.TIMEOUT;
  return ErrorType.PROVIDER_ERROR;
}

/**
 * Executes an OpenAI-compatible chat completion call through Cloudflare AI Gateway
 * with exponential backoff on transient HTTP/network failures and timeout protection.
 */
export async function callChatCompletionWithRetry(
  url: string,
  body: Record<string, unknown>,
  apiKey: string,
  accum: CallAccumulators,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{
  content: string;
  inputTokens: number;
  outputTokens: number;
}> {
  let attempt = 0;

  while (true) {
    let response: Response;
    try {
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(timeoutMs)
          : undefined;

      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (networkErr) {
      if (isTransientNetworkError(networkErr) && attempt < MAX_TRANSIENT_RETRIES) {
        accum.infraRetries++;
        await sleep(BACKOFF_MS[attempt] ?? 16_000);
        attempt++;
        continue;
      }
      const msg = networkErr instanceof Error ? networkErr.message : 'Network error';
      const errType = isTimeoutError(networkErr) ? ErrorType.TIMEOUT : ErrorType.NETWORK;
      throw new AiClientError(msg, errType);
    }

    accum.allCallsCostUsd += parseCfAigCost(response);

    if (response.ok) {
      const data = (await response.json()) as OpenAIChatResponse;
      return {
        content: data.choices?.[0]?.message?.content ?? '',
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
      };
    }

    if (TRANSIENT_HTTP_CODES.has(response.status) && attempt < MAX_TRANSIENT_RETRIES) {
      accum.infraRetries++;
      let waitMs: number = BACKOFF_MS[attempt] ?? 16_000;
      if (response.status === 429) {
        const retryAfterHeader = response.headers.get('Retry-After');
        if (retryAfterHeader) {
          const secs = parseFloat(retryAfterHeader);
          if (Number.isFinite(secs) && secs > 0) waitMs = Math.min(secs * 1_000, 30_000);
        }
      }
      await sleep(waitMs);
      attempt++;
      continue;
    }

    const bodyText = await response.text().catch(() => '');
    throw new AiClientError(
      `Provider error ${response.status}: ${bodyText.slice(0, 256)}`,
      errorTypeForHttpStatus(response.status),
    );
  }
}
