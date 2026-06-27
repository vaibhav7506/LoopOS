// ─────────────────────────────────────────────────────────────────────────────
// apps/api/src/lib/evaluator.ts
//
// Evaluator (Groq/OpenAI compatible test-only version).
//
// ─────────────────────────────────────────────────────────────────────────────

import type {
  LoopConfig,
  RubricCriterion,
  CriterionResult,
  StructuredFeedback,
  EvaluatorResult,
} from '@loopos/shared';
import { ErrorType } from '@loopos/shared';
import type { Env } from '../types';

// ── Internal error class ──────────────────────────────────────────────────────

export class EvaluatorError extends Error {
  constructor(
    message: string,
    public readonly errorType: ErrorType,
  ) {
    super(message);
    this.name = 'EvaluatorError';
  }
}

// ── Constants ─────────────────────────────────────────────────────────────────

const EVALUATOR_MAX_TOKENS = 4_096;
const MAX_PARSE_RETRIES = 2;

// ── Evaluator system prompt ───────────────────────────────────────────────────

const EVALUATOR_SYSTEM_PROMPT = `You are a strict, impartial evaluator. You did not write the work you are grading.
You must evaluate ONLY against the rubric criteria provided. Do not invent new criteria. Do not be lenient because an attempt is close.

For each criterion, assign a score (0.0–10.0) and decide whether it passed (true/false) based solely on whether the output genuinely meets that criterion's description. There is no fixed numeric threshold for pass — use your judgment from the rubric description alone.

Return ONLY a valid JSON object. No preamble. No markdown fences. No explanation outside the JSON.

Schema:
{
  "criterionResults": [
    {
      "criterionId": "string",
      "criterionName": "string",
      "weight": number,
      "score": number,
      "passed": boolean,
      "reason": "string (one sentence)"
    }
  ],
  "feedback": {
    "summary": "string (≤2 sentences, used as generator's next prompt prefix)",
    "issues": ["string"],
    "recommendations": ["string"]
  }
}`;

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

function buildUserMessage(rubric: RubricCriterion[], generatorOutput: string): string {
  const rubricJson = JSON.stringify(
    rubric.map(c => ({
      id:          c.id,
      name:        c.name,
      description: c.description,
      weight:      c.weight,
    })),
    null,
    2,
  );

  return `## Rubric Criteria
${rubricJson}

## Output to Evaluate
${generatorOutput}`;
}

function computeWeightedScore(criterionResults: CriterionResult[]): number {
  if (criterionResults.length === 0) return 0;
  let weightedSum = 0;
  let totalWeight = 0;
  for (const cr of criterionResults) {
    weightedSum += cr.score * cr.weight;
    totalWeight += cr.weight;
  }
  return totalWeight === 0 ? 0 : weightedSum / totalWeight;
}

function deriveVerdict(
  criterionResults: CriterionResult[],
  weightedScore: number,
  passScore: number,
): 'pass' | 'fail' {
  const allCriteriaPassed = criterionResults.every(cr => cr.passed);
  return allCriteriaPassed && weightedScore >= passScore ? 'pass' : 'fail';
}

// ── Raw model output type (internal) ─────────────────────────────────────────

interface RawCriterionResult {
  criterionId:   string;
  criterionName: string;
  weight:        number;
  score:         number;
  passed:        boolean;
  reason:        string;
}

interface RawFeedback {
  summary:         string;
  issues:          string[];
  recommendations: string[];
}

interface RawEvaluatorJson {
  criterionResults: RawCriterionResult[];
  feedback:         RawFeedback;
}

function parseEvaluatorJson(raw: string): RawEvaluatorJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('JSON.parse failed');
  }

  const obj = parsed as Record<string, unknown>;

  if (!Array.isArray(obj.criterionResults)) {
    throw new Error('criterionResults is not an array');
  }
  if (typeof obj.feedback !== 'object' || obj.feedback === null) {
    throw new Error('feedback is missing or not an object');
  }

  for (const [i, cr] of (obj.criterionResults as unknown[]).entries()) {
    const c = cr as Record<string, unknown>;
    if (
      typeof c.criterionId   !== 'string' ||
      typeof c.criterionName !== 'string' ||
      typeof c.weight        !== 'number' ||
      typeof c.score         !== 'number' ||
      typeof c.passed        !== 'boolean' ||
      typeof c.reason        !== 'string'
    ) {
      throw new Error(`criterionResults[${i}] is missing required fields or has wrong types`);
    }
  }

  const fb = obj.feedback as Record<string, unknown>;
  if (
    typeof fb.summary !== 'string' ||
    !Array.isArray(fb.issues) ||
    !Array.isArray(fb.recommendations)
  ) {
    throw new Error('feedback is missing required fields');
  }

  return parsed as RawEvaluatorJson;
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

// ── Core HTTP call (single-turn, with parse-failure retry) ───────────────────

async function callGroqEvaluator(
  url: string,
  body: Record<string, unknown>,
  apiKey: string,
  costAccum: { totalCostUsd: number },
): Promise<{ rawText: string; inputTokens: number; outputTokens: number }> {
  const TRANSIENT_CODES = new Set([408, 429, 503, 504]);
  const BACKOFF = [1_000, 4_000, 16_000] as const;
  let attempt = 0;

  while (true) {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type':  'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });
    } catch (networkErr) {
      const msg = networkErr instanceof Error ? networkErr.message : 'Network error';
      const isTransient = ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'fetch failed'].some(
        p => msg.includes(p),
      );
      if (isTransient && attempt < 3) {
        await sleep(BACKOFF[attempt] ?? 16_000);
        attempt++;
        continue;
      }
      const errType = msg.includes('ETIMEDOUT') ? ErrorType.TIMEOUT : ErrorType.NETWORK;
      throw new EvaluatorError(msg, errType);
    }

    costAccum.totalCostUsd += parseCfAigCost(response);

    if (response.ok) {
      const json = (await response.json()) as OpenAIResponse;
      const rawText = json.choices[0]?.message?.content ?? '';

      return {
        rawText,
        inputTokens:  json.usage?.prompt_tokens  ?? 0,
        outputTokens: json.usage?.completion_tokens ?? 0,
      };
    }

    if (TRANSIENT_CODES.has(response.status) && attempt < 3) {
      let waitMs = BACKOFF[attempt] ?? 16_000;
      if (response.status === 429) {
        const retryAfter = response.headers.get('Retry-After');
        if (retryAfter) {
          const secs = parseFloat(retryAfter);
          if (Number.isFinite(secs) && secs > 0) waitMs = secs * 1_000;
        }
      }
      await sleep(waitMs);
      attempt++;
      continue;
    }

    const bodyText = await response.text().catch(() => '');
    const errType  = response.status === 429 ? ErrorType.RATE_LIMIT : ErrorType.PROVIDER_ERROR;
    throw new EvaluatorError(
      `Groq error ${response.status}: ${bodyText.slice(0, 256)}`,
      errType,
    );
  }
}

// ── Public evaluator entry point ─────────────────────────────────────────────

export async function runEvaluator(
  config: LoopConfig,
  generatorOutput: string,
  env: Env,
): Promise<EvaluatorResult> {
  const url = `${env.AI_GATEWAY_BASE}/v1/chat/completions`;

  const userMessage = buildUserMessage(config.rubric, generatorOutput);

  const requestBody: Record<string, unknown> = {
    model:      'llama-3.3-70b-versatile',
    max_tokens: EVALUATOR_MAX_TOKENS,
    messages:   [
      { role: 'system', content: EVALUATOR_SYSTEM_PROMPT },
      { role: 'user', content: userMessage }
    ],
  };

  const costAccum = { totalCostUsd: 0 };

  let totalInputTokens  = 0;
  let totalOutputTokens = 0;
  let parseAttempt = 0;
  let lastRawJson  = '';

  while (true) {
    const { rawText, inputTokens, outputTokens } = await callGroqEvaluator(
      url,
      requestBody,
      env.GROQ_API_KEY,
      costAccum,
    );

    lastRawJson       = rawText;
    totalInputTokens  += inputTokens;
    totalOutputTokens += outputTokens;

    let parsed: RawEvaluatorJson;
    try {
      parsed = parseEvaluatorJson(rawText);
    } catch (parseErr) {
      if (parseAttempt < MAX_PARSE_RETRIES) {
        parseAttempt++;
        await sleep(500);
        continue;
      }
      throw new EvaluatorError(
        `Evaluator JSON parse failed after ${MAX_PARSE_RETRIES + 1} attempts: ${
          parseErr instanceof Error ? parseErr.message : String(parseErr)
        }`,
        ErrorType.INVALID_RESPONSE,
      );
    }

    const criterionResults: CriterionResult[] = parsed.criterionResults.map(cr => ({
      criterionId:   cr.criterionId,
      criterionName: cr.criterionName,
      weight:        cr.weight,
      score:         cr.score,
      passed:        cr.passed,
      reason:        cr.reason,
    }));

    const score = computeWeightedScore(criterionResults);
    const verdict = deriveVerdict(criterionResults, score, config.passScore);

    const feedback: StructuredFeedback = {
      summary:         parsed.feedback.summary,
      issues:          parsed.feedback.issues,
      recommendations: parsed.feedback.recommendations,
    };

    return {
      criterionResults,
      score,
      verdict,
      feedback,
      inputTokens:  totalInputTokens,
      outputTokens: totalOutputTokens,
      costUsd: costAccum.totalCostUsd,
      rawJson: lastRawJson,
    };
  }
}
