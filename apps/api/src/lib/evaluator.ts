// ─────────────────────────────────────────────────────────────────────────────
// apps/api/src/lib/evaluator.ts
//
// Evaluator (Groq/OpenAI-compatible implementation).
// Evaluates candidate output strictly against the user-configured rubric.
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
import {
  AiClientError,
  callChatCompletionWithRetry,
  sleep,
  type CallAccumulators,
} from './ai-client';

export class EvaluatorError extends Error {
  constructor(
    message: string,
    public readonly errorType: ErrorType,
  ) {
    super(message);
    this.name = 'EvaluatorError';
  }
}

const EVALUATOR_MAX_TOKENS = 1_536;
const MAX_PARSE_RETRIES = 2;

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

function buildUserMessage(rubric: RubricCriterion[], generatorOutput: string): string {
  const rubricJson = JSON.stringify(
    rubric.map(c => ({
      id: c.id,
      name: c.name,
      description: c.description,
      weight: c.weight,
    })),
    null,
    2,
  );

  return `## Rubric Criteria
${rubricJson}

## Output to Evaluate
${generatorOutput}`;
}

export function computeWeightedScore(criterionResults: CriterionResult[]): number {
  if (criterionResults.length === 0) return 0;
  let weightedSum = 0;
  let totalWeight = 0;
  for (const cr of criterionResults) {
    weightedSum += cr.score * cr.weight;
    totalWeight += cr.weight;
  }
  return totalWeight === 0 ? 0 : weightedSum / totalWeight;
}

export function deriveVerdict(
  criterionResults: CriterionResult[],
  weightedScore: number,
  passScore: number,
): 'pass' | 'fail' {
  if (criterionResults.length === 0) return 'fail';
  const allCriteriaPassed = criterionResults.every(cr => cr.passed);
  return allCriteriaPassed && weightedScore >= passScore ? 'pass' : 'fail';
}

interface RawCriterionResult {
  criterionId: string;
  criterionName: string;
  weight: number;
  score: number;
  passed: boolean;
  reason: string;
}

interface RawFeedback {
  summary: string;
  issues: string[];
  recommendations: string[];
}

interface RawEvaluatorJson {
  criterionResults: RawCriterionResult[];
  feedback: RawFeedback;
}

export function extractJsonString(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function parseEvaluatorJson(raw: string, rubric: RubricCriterion[]): RawEvaluatorJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonString(raw));
  } catch {
    throw new Error('JSON.parse failed');
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Parsed evaluator output is not an object');
  }

  const obj = parsed as Record<string, unknown>;

  if (!Array.isArray(obj.criterionResults) || obj.criterionResults.length === 0) {
    throw new Error('criterionResults is missing or empty');
  }
  if (typeof obj.feedback !== 'object' || obj.feedback === null) {
    throw new Error('feedback is missing or not an object');
  }

  const rubricIds = new Set(rubric.map(r => r.id));
  const seenIds = new Set<string>();

  for (const [i, cr] of (obj.criterionResults as unknown[]).entries()) {
    const c = cr as Record<string, unknown>;
    if (
      typeof c !== 'object' ||
      c === null ||
      typeof c.criterionId !== 'string' ||
      typeof c.criterionName !== 'string' ||
      typeof c.weight !== 'number' || !Number.isFinite(c.weight) ||
      typeof c.score !== 'number' || !Number.isFinite(c.score) ||
      typeof c.passed !== 'boolean' ||
      typeof c.reason !== 'string'
    ) {
      throw new Error(`criterionResults[${i}] is missing required fields or has wrong types`);
    }
    if (!rubricIds.has(c.criterionId)) {
      throw new Error(`criterionResults[${i}] has unknown criterionId: ${c.criterionId}`);
    }
    if (seenIds.has(c.criterionId)) {
      throw new Error(`criterionResults[${i}] duplicates criterionId: ${c.criterionId}`);
    }
    seenIds.add(c.criterionId);
  }

  if (seenIds.size !== rubricIds.size) {
    throw new Error(`criterionResults missing ${rubricIds.size - seenIds.size} rubric criteria`);
  }

  const fb = obj.feedback as Record<string, unknown>;
  if (
    typeof fb.summary !== 'string' ||
    !Array.isArray(fb.issues) ||
    !Array.isArray(fb.recommendations)
  ) {
    throw new Error('feedback is missing required fields');
  }

  return {
    criterionResults: obj.criterionResults as RawCriterionResult[],
    feedback: {
      summary: fb.summary,
      issues: (fb.issues as unknown[]).map(item => String(item)),
      recommendations: (fb.recommendations as unknown[]).map(item => String(item)),
    },
  };
}

export async function runEvaluator(
  config: LoopConfig,
  generatorOutput: string,
  env: Env,
): Promise<EvaluatorResult> {
  const url = `${env.AI_GATEWAY_BASE}/chat/completions`;
  const userMessage = buildUserMessage(config.rubric, generatorOutput);

  const requestBody: Record<string, unknown> = {
    model: 'llama-3.1-8b-instant',
    max_tokens: EVALUATOR_MAX_TOKENS,
    messages: [
      { role: 'system', content: EVALUATOR_SYSTEM_PROMPT },
      { role: 'user', content: userMessage },
    ],
  };

  const accum: CallAccumulators = {
    infraRetries: 0,
    allCallsCostUsd: 0,
  };

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let parseAttempt = 0;
  let lastRawJson = '';

  while (true) {
    let rawText: string;
    let inputTokens: number;
    let outputTokens: number;

    try {
      const res = await callChatCompletionWithRetry(
        url,
        requestBody,
        env.GROQ_API_KEY,
        accum,
      );
      rawText = res.content;
      inputTokens = res.inputTokens;
      outputTokens = res.outputTokens;
    } catch (err) {
      if (err instanceof AiClientError) {
        throw new EvaluatorError(err.message, err.errorType);
      }
      throw err;
    }

    lastRawJson = rawText;
    totalInputTokens += inputTokens;
    totalOutputTokens += outputTokens;

    let parsed: RawEvaluatorJson;
    try {
      parsed = parseEvaluatorJson(rawText, config.rubric);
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

    const rubricById = new Map(config.rubric.map(r => [r.id, r]));
    const criterionResults: CriterionResult[] = parsed.criterionResults.map(cr => {
      const rubricItem = rubricById.get(cr.criterionId);
      return {
        criterionId: cr.criterionId,
        criterionName: rubricItem?.name ?? cr.criterionName,
        weight: rubricItem?.weight ?? cr.weight,
        score: Math.max(0, Math.min(10, cr.score)),
        passed: cr.passed,
        reason: cr.reason,
      };
    });

    const score = computeWeightedScore(criterionResults);
    const verdict = deriveVerdict(criterionResults, score, config.passScore);

    const feedback: StructuredFeedback = {
      summary: parsed.feedback.summary,
      issues: parsed.feedback.issues,
      recommendations: parsed.feedback.recommendations,
    };

    return {
      criterionResults,
      score,
      verdict,
      feedback,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      costUsd: accum.allCallsCostUsd,
      rawJson: lastRawJson,
    };
  }
}
