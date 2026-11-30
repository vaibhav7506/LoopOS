// ─────────────────────────────────────────────────────────────────────────────
// apps/api/src/lib/generator.ts
//
// Generator agent (Groq/OpenAI-compatible single-turn implementation).
// ─────────────────────────────────────────────────────────────────────────────

import type {
  LoopConfig,
  Effort,
  GeneratorResult,
} from '@loopos/shared';
import { ErrorType } from '@loopos/shared';
import type { Env } from '../types';
import {
  AiClientError,
  callChatCompletionWithRetry,
  type CallAccumulators,
} from './ai-client';

const EFFORT_MAX_TOKENS: Record<Effort, number> = {
  low:    2_048,
  medium: 4_096,
  high:   8_192,
  xhigh: 16_384,
  max:   32_768,
};

export class GeneratorError extends Error {
  constructor(
    message: string,
    public readonly errorType: ErrorType,
  ) {
    super(message);
    this.name = 'GeneratorError';
  }
}

export async function runGenerator(
  config: LoopConfig,
  prompt: string,
  env: Env,
): Promise<GeneratorResult> {
  const url = `${env.AI_GATEWAY_BASE}/chat/completions`;
  const maxTokens = EFFORT_MAX_TOKENS[config.effort] ?? 4096;

  const accum: CallAccumulators = {
    infraRetries: 0,
    allCallsCostUsd: 0,
  };

  const messages: { role: string; content: string }[] = [];

  if (config.generatorSystemPrompt) {
    messages.push({
      role: 'system',
      content: config.generatorSystemPrompt,
    });
  }

  messages.push({
    role: 'user',
    content: prompt,
  });

  const body = {
    model: 'llama-3.3-70b-versatile',
    messages,
    max_tokens: maxTokens,
  };

  try {
    const { content, inputTokens, outputTokens } = await callChatCompletionWithRetry(
      url,
      body,
      env.GROQ_API_KEY,
      accum,
    );

    return {
      output: content,
      turnsUsed: 1,
      infraRetryCount: accum.infraRetries,
      inputTokens,
      outputTokens,
      costUsd: accum.allCallsCostUsd,
      stopReason: 'end_turn',
    };
  } catch (err) {
    if (err instanceof AiClientError) {
      throw new GeneratorError(err.message, err.errorType);
    }
    throw err;
  }
}
