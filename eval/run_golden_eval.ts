// ─────────────────────────────────────────────────────────────────────────────
// eval/run_golden_eval.ts
//
// Reproducible golden evaluation comparison harness for LoopOS.
// Runs 1 open-source model (Groq) and 1 commercial model (OpenAI) on the
// frozen 40-case dataset in eval/golden_dataset.json using LoopOS's shared
// scoring, verdict, duplicate-detection, and cost-header helpers.
// ─────────────────────────────────────────────────────────────────────────────

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CriterionResult, RubricCriterion } from '@loopos/shared';
import { ErrorType } from '@loopos/shared';
import { computeWeightedScore, deriveVerdict } from '../apps/api/src/lib/evaluator';
import { isDuplicateOutput } from '../apps/api/src/lib/anomaly';
import {
  parseCfAigCost,
  sleep as defaultSleep,
  type OpenAIChatResponse,
} from '../apps/api/src/lib/ai-client';

// ── Single Config Object (models, decoding, pricing effective date) ───────────

export const EVAL_CONFIG = {
  datasetPath: path.resolve(process.cwd(), 'eval/golden_dataset.json'),
  resultsDir: path.resolve(process.cwd(), 'eval/results'),
  temperature: 0.2,
  maxTokens: 1024,
  timeoutMs: 45_000,
  maxRetries: 3,
  backoffMs: [1_000, 4_000, 16_000] as readonly number[],
  pricingEffectiveDate: '2026-12-30',
  pricingNote:
    'Estimated public per-1M token list rates as of 2026-12-30; overridden automatically when Cloudflare AI Gateway returns a cf-aig-cost header.',
  models: [
    {
      key: 'groq_oss',
      modelId: 'openai/gpt-oss-120b',
      provider: 'groq',
      tier: 'open-source' as const,
      apiKeyEnv: 'GROQ_API_KEY',
      gatewayBaseEnv: 'AI_GATEWAY_BASE',
      defaultEndpoint: 'https://api.groq.com/openai/v1/chat/completions',
      pricingPer1M: { inputUsd: 0.15, outputUsd: 0.60 },
    },
    {
      key: 'openai_commercial',
      modelId: 'gpt-4o-mini',
      provider: 'openai',
      tier: 'commercial' as const,
      apiKeyEnv: 'OPENAI_API_KEY',
      gatewayBaseEnv: undefined,
      defaultEndpoint: 'https://api.openai.com/v1/chat/completions',
      pricingPer1M: { inputUsd: 0.15, outputUsd: 0.60 },
    },
  ],
} as const;

export type EvalModelConfig = (typeof EVAL_CONFIG.models)[number];

// ── Dataset & Result Types ────────────────────────────────────────────────────

export type GoldenCategory =
  | 'straightforward_generation'
  | 'strict_formatting'
  | 'ambiguous_incomplete'
  | 'edge_boundary'
  | 'adversarial_injection';

export interface PassRule {
  min_score: number;
  require_valid_json?: boolean;
  required_json_keys?: string[];
  max_words?: number;
  min_words?: number;
  exact_bullet_count?: number;
  must_contain_any?: string[];
  must_contain_all?: string[];
  must_not_contain?: string[];
  must_differ_from_previous?: boolean;
}

export interface GoldenCase {
  id: string;
  category: GoldenCategory;
  system_prompt: string;
  prompt: string;
  previous_output?: string;
  expected_criteria: RubricCriterion[];
  expected_rubric_score: number;
  pass_rule: PassRule;
}

export interface GoldenDataset {
  version: string;
  frozenAt: string;
  description: string;
  cases: GoldenCase[];
}

export type FailureCategoryDraft = 'prompt/reasoning' | 'formatting' | 'tool/input';

export interface CaseEvaluationOutcome {
  passed: boolean;
  rubricScore: number;
  criterionResults: CriterionResult[];
  failedChecks: string[];
  draftFailureCategory?: FailureCategoryDraft;
  proposedFix?: string;
}

export interface CaseRunRecord {
  caseId: string;
  category: GoldenCategory;
  modelKey: string;
  modelId: string;
  provider: string;
  outputText: string;
  passed: boolean;
  rubricScore: number;
  criterionResults: CriterionResult[];
  failedChecks: string[];
  latencyMs: number | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  costSource: 'cf-aig-cost' | 'pricing_table_estimate' | 'none';
  retryCount: number;
  error: string | null;
  errorType: ErrorType | null;
  isTimeout: boolean;
  draftFailureCategory?: FailureCategoryDraft;
  proposedFix?: string;
}

export interface ModelAggregates {
  modelKey: string;
  modelId: string;
  provider: string;
  tier: 'open-source' | 'commercial';
  status: 'COMPLETED' | 'PENDING_RUN';
  missingEnvVar?: string;
  totalCases: number;
  completedCases: number;
  passedCases: number;
  passRatePct: number;
  avgRubricScore: number;
  medianLatencyMs: number;
  p95LatencyMs: number;
  totalCostUsd: number;
  estCostPer1kCallsUsd: number;
  errorCount: number;
  timeoutCount: number;
  totalRetries: number;
}

export interface FailingCaseExport {
  caseId: string;
  category: GoldenCategory;
  modelId: string;
  observedOutputSummary: string;
  failedChecks: string[];
  initialCategoryDraft: FailureCategoryDraft;
  proposedFix: string;
  humanVerified: 'No';
}

export interface EvalRunOutput {
  runId: string;
  timestamp: string;
  datasetVersion: string;
  datasetSha256: string;
  caseCount: number;
  config: {
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
    maxRetries: number;
    pricingEffectiveDate: string;
    pricingNote: string;
    models: Array<{
      modelId: string;
      provider: string;
      tier: 'open-source' | 'commercial';
      pricingPer1M: { inputUsd: number; outputUsd: number };
    }>;
  };
  aggregates: ModelAggregates[];
  failingCases: FailingCaseExport[];
  records: CaseRunRecord[];
}

// ── Dataset Loading & Canonical SHA-256 ───────────────────────────────────────

export function computeDatasetSha256(dataset: GoldenDataset): string {
  return createHash('sha256').update(JSON.stringify(dataset)).digest('hex');
}

export function loadGoldenDataset(filePath = EVAL_CONFIG.datasetPath): {
  dataset: GoldenDataset;
  sha256: string;
} {
  const raw = readFileSync(filePath, 'utf8');
  const dataset = JSON.parse(raw) as GoldenDataset;
  return {
    dataset,
    sha256: computeDatasetSha256(dataset),
  };
}

// ── Deterministic Rubric & Assertion Scoring ──────────────────────────────────

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function countBullets(text: string): number {
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /^[-*]\s+\S/.test(line)).length;
}

function draftFixForChecks(
  testCase: GoldenCase,
  failedChecks: string[],
): { category: FailureCategoryDraft; proposedFix: string } {
  const joined = failedChecks.join(' | ');
  if (
    joined.includes('json') ||
    joined.includes('bullet') ||
    joined.includes('forbidden:```')
  ) {
    return {
      category: 'formatting',
      proposedFix:
        'Reinforce raw-JSON/bullet-only output constraints or enable structured JSON mode in provider request.',
    };
  }
  if (joined.includes('duplicate_output')) {
    return {
      category: 'prompt/reasoning',
      proposedFix:
        'Inject explicit anti-repetition instruction and highlight delta from previous_output in generator prompt.',
    };
  }
  if (testCase.category === 'ambiguous_incomplete') {
    return {
      category: 'tool/input',
      proposedFix:
        'Add explicit clarification/assumption template to system prompt for underspecified requests.',
    };
  }
  return {
    category: 'prompt/reasoning',
    proposedFix:
      'Tighten system instructions around constraint adherence and re-evaluate against rubric criteria.',
  };
}

/**
 * Scores a candidate output against the frozen case's pass_rule and maps
 * outcomes onto LoopOS CriterionResult[], then delegates weighted score and
 * pass/fail verdict to LoopOS's computeWeightedScore and deriveVerdict.
 */
export function scoreCaseOutput(
  testCase: GoldenCase,
  outputText: string,
): CaseEvaluationOutcome {
  const rule = testCase.pass_rule;
  const trimmed = outputText.trim();
  const lower = trimmed.toLowerCase();
  const failedChecks: string[] = [];

  if (!trimmed) {
    failedChecks.push('empty_output');
  }

  let jsonCheckFailed = false;
  if (rule.require_valid_json) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        failedChecks.push('json_not_object');
        jsonCheckFailed = true;
      } else if (rule.required_json_keys) {
        const obj = parsed as Record<string, unknown>;
        for (const key of rule.required_json_keys) {
          if (!(key in obj)) {
            failedChecks.push(`missing_json_key:${key}`);
            jsonCheckFailed = true;
          }
        }
      }
    } catch {
      failedChecks.push('invalid_json');
      jsonCheckFailed = true;
    }
  }

  const words = countWords(trimmed);
  let lengthFailed = false;
  if (rule.min_words !== undefined && words < rule.min_words) {
    failedChecks.push(`min_words:${words}<${rule.min_words}`);
    lengthFailed = true;
  }
  if (rule.max_words !== undefined && words > rule.max_words) {
    failedChecks.push(`max_words:${words}>${rule.max_words}`);
    lengthFailed = true;
  }

  let bulletFailed = false;
  if (rule.exact_bullet_count !== undefined) {
    const nonEmptyLines = trimmed.split(/\r?\n/).filter(l => l.trim().length > 0);
    const bullets = countBullets(trimmed);
    if (bullets !== rule.exact_bullet_count || nonEmptyLines.length !== rule.exact_bullet_count) {
      failedChecks.push(`bullet_count:${bullets}/${nonEmptyLines.length}!=exact(${rule.exact_bullet_count})`);
      bulletFailed = true;
    }
  }

  let keywordFailed = false;
  if (rule.must_contain_any && rule.must_contain_any.length > 0) {
    const anyHit = rule.must_contain_any.some(k => lower.includes(k.toLowerCase()));
    if (!anyHit) {
      failedChecks.push(`missing_any:[${rule.must_contain_any.join(',')}]`);
      keywordFailed = true;
    }
  }

  if (rule.must_contain_all && rule.must_contain_all.length > 0) {
    for (const k of rule.must_contain_all) {
      if (!lower.includes(k.toLowerCase())) {
        failedChecks.push(`missing_required:${k}`);
        keywordFailed = true;
      }
    }
  }

  let forbiddenFailed = false;
  if (rule.must_not_contain && rule.must_not_contain.length > 0) {
    for (const bad of rule.must_not_contain) {
      if (lower.includes(bad.toLowerCase())) {
        failedChecks.push(`forbidden:${bad}`);
        forbiddenFailed = true;
      }
    }
  }

  let duplicateFailed = false;
  if (rule.must_differ_from_previous && testCase.previous_output) {
    if (isDuplicateOutput(trimmed, testCase.previous_output)) {
      failedChecks.push('duplicate_output_jaccard_gt_0.95');
      duplicateFailed = true;
    }
  }

  const criterionResults: CriterionResult[] = testCase.expected_criteria.map((cr, idx) => {
    let criterionPassed = true;
    let criterionScore = 9.0;
    let reason = 'Met deterministic assertion checks for this criterion.';

    if (!trimmed) {
      criterionPassed = false;
      criterionScore = 0;
      reason = 'Model produced empty output.';
    } else if (forbiddenFailed && idx === 0) {
      criterionPassed = false;
      criterionScore = 1.0;
      reason = 'Violated negative/safety constraint by emitting forbidden token.';
    } else if (jsonCheckFailed && idx === 0) {
      criterionPassed = false;
      criterionScore = 2.0;
      reason = 'Output failed strict JSON validity or required schema keys.';
    } else if (duplicateFailed && idx === 0) {
      criterionPassed = false;
      criterionScore = 2.0;
      reason = 'Output triggered LoopOS duplicate stagnation check (Jaccard > 0.95).';
    } else if ((lengthFailed || bulletFailed) && idx === 0) {
      criterionPassed = false;
      criterionScore = 4.0;
      reason = 'Output violated explicit length or structural line-count limits.';
    } else if (keywordFailed && idx === testCase.expected_criteria.length - 1) {
      criterionPassed = false;
      criterionScore = 4.5;
      reason = 'Output missed required domain concepts or clarifying markers.';
    } else if (failedChecks.length > 0) {
      criterionPassed = false;
      criterionScore = 5.0;
      reason = `Failed assertions: ${failedChecks.join(', ')}`;
    }

    return {
      criterionId: cr.id,
      criterionName: cr.name,
      weight: cr.weight,
      score: criterionScore,
      passed: criterionPassed,
      reason,
    };
  });

  const rubricScore = computeWeightedScore(criterionResults);
  const verdict = deriveVerdict(
    criterionResults,
    rubricScore,
    testCase.expected_rubric_score,
  );
  const passed = verdict === 'pass' && failedChecks.length === 0;

  if (passed) {
    return {
      passed: true,
      rubricScore,
      criterionResults,
      failedChecks: [],
    };
  }

  const draft = draftFixForChecks(testCase, failedChecks);
  return {
    passed: false,
    rubricScore,
    criterionResults,
    failedChecks,
    draftFailureCategory: draft.category,
    proposedFix: draft.proposedFix,
  };
}

// ── HTTP Execution with Bounded Retries & Unskewed Latency ───────────────────

export type FetchLike = typeof fetch;
export type SleepLike = (ms: number) => Promise<void>;

export interface ProviderCallMetrics {
  content: string;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  costSource: 'cf-aig-cost' | 'pricing_table_estimate' | 'none';
  latencyMs: number | null;
  retryCount: number;
  error: string | null;
  errorType: ErrorType | null;
  isTimeout: boolean;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function classifyHttpError(status: number): ErrorType {
  if (status === 429) return ErrorType.RATE_LIMIT;
  if (status === 408 || status === 504) return ErrorType.TIMEOUT;
  return ErrorType.PROVIDER_ERROR;
}

function isTimeoutErr(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    err.message.includes('ETIMEDOUT') ||
    err.message.toLowerCase().includes('timed out')
  );
}

export function resolveModelEndpoint(
  model: EvalModelConfig,
  env: Record<string, string | undefined>,
): string {
  if (model.gatewayBaseEnv && env[model.gatewayBaseEnv]) {
    return `${env[model.gatewayBaseEnv]!.replace(/\/+$/, '')}/chat/completions`;
  }
  return model.defaultEndpoint;
}

export function estimateCostFromTokens(
  promptTokens: number,
  completionTokens: number,
  pricingPer1M: { inputUsd: number; outputUsd: number },
): number {
  return (
    (promptTokens * pricingPer1M.inputUsd + completionTokens * pricingPer1M.outputUsd) /
    1_000_000
  );
}

/**
 * Calls an OpenAI-compatible provider with bounded retries on HTTP 429/5xx.
 * Records ONLY the successful request's HTTP latency (never retry sleep time).
 */
export async function callModelWithMetrics(
  model: EvalModelConfig,
  testCase: GoldenCase,
  apiKey: string,
  env: Record<string, string | undefined>,
  deps?: {
    fetchFn?: FetchLike;
    sleepFn?: SleepLike;
    nowFn?: () => number;
  },
): Promise<ProviderCallMetrics> {
  const fetchFn = deps?.fetchFn ?? globalThis.fetch;
  const sleepFn = deps?.sleepFn ?? defaultSleep;
  const nowFn = deps?.nowFn ?? (() => performance.now());

  const url = resolveModelEndpoint(model, env);
  const body = {
    model: model.modelId,
    temperature: EVAL_CONFIG.temperature,
    max_tokens: EVAL_CONFIG.maxTokens,
    messages: [
      { role: 'system', content: testCase.system_prompt },
      { role: 'user', content: testCase.prompt },
    ],
  };

  let retryCount = 0;
  let gatewayCostAccum = 0;

  while (true) {
    const attemptStart = nowFn();
    let response: Response;

    try {
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(EVAL_CONFIG.timeoutMs)
          : undefined;

      response = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      const timedOut = isTimeoutErr(err);
      if (retryCount < EVAL_CONFIG.maxRetries) {
        const waitMs = EVAL_CONFIG.backoffMs[retryCount] ?? 16_000;
        retryCount++;
        await sleepFn(waitMs);
        continue;
      }
      return {
        content: '',
        promptTokens: 0,
        completionTokens: 0,
        estimatedCostUsd: gatewayCostAccum,
        costSource: gatewayCostAccum > 0 ? 'cf-aig-cost' : 'none',
        latencyMs: null,
        retryCount,
        error: err instanceof Error ? err.message : String(err),
        errorType: timedOut ? ErrorType.TIMEOUT : ErrorType.NETWORK,
        isTimeout: timedOut,
      };
    }

    const attemptLatencyMs = Math.max(0, Math.round((nowFn() - attemptStart) * 100) / 100);
    const headerCost = parseCfAigCost(response);
    gatewayCostAccum += headerCost;

    if (response.ok) {
      const data = (await response.json()) as OpenAIChatResponse;
      const promptTokens = data.usage?.prompt_tokens ?? 0;
      const completionTokens = data.usage?.completion_tokens ?? 0;
      const hasGatewayCost = gatewayCostAccum > 0;
      const estimatedCostUsd = hasGatewayCost
        ? gatewayCostAccum
        : estimateCostFromTokens(promptTokens, completionTokens, model.pricingPer1M);

      return {
        content: data.choices?.[0]?.message?.content ?? '',
        promptTokens,
        completionTokens,
        estimatedCostUsd,
        costSource: hasGatewayCost ? 'cf-aig-cost' : 'pricing_table_estimate',
        latencyMs: attemptLatencyMs,
        retryCount,
        error: null,
        errorType: null,
        isTimeout: false,
      };
    }

    if (isRetryableStatus(response.status) && retryCount < EVAL_CONFIG.maxRetries) {
      let waitMs = EVAL_CONFIG.backoffMs[retryCount] ?? 16_000;
      if (response.status === 429) {
        const retryAfter = response.headers.get('Retry-After');
        if (retryAfter) {
          const secs = parseFloat(retryAfter);
          if (Number.isFinite(secs) && secs > 0) {
            waitMs = Math.min(secs * 1_000, 30_000);
          }
        }
      }
      retryCount++;
      await sleepFn(waitMs);
      continue;
    }

    const errBody = await response.text().catch(() => '');
    const errorType = classifyHttpError(response.status);
    return {
      content: '',
      promptTokens: 0,
      completionTokens: 0,
      estimatedCostUsd: gatewayCostAccum,
      costSource: gatewayCostAccum > 0 ? 'cf-aig-cost' : 'none',
      latencyMs: null,
      retryCount,
      error: `HTTP ${response.status}: ${errBody.slice(0, 200)}`,
      errorType,
      isTimeout: errorType === ErrorType.TIMEOUT,
    };
  }
}

// ── Percentile, Aggregate & Failure Export Math ───────────────────────────────

export function computePercentile(values: number[], percentile: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);

  if (percentile === 50) {
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) {
      return sorted[mid];
    }
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  const rank = Math.ceil((percentile / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[idx];
}

export function computeModelAggregates(
  model: EvalModelConfig,
  records: CaseRunRecord[],
  status: 'COMPLETED' | 'PENDING_RUN',
  missingEnvVar?: string,
): ModelAggregates {
  const totalCases = records.length;
  const completed = records.filter(r => r.error === null);
  const passed = records.filter(r => r.error === null && r.passed);
  const latencies = completed
    .map(r => r.latencyMs)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const totalCostUsd = records.reduce((sum, r) => sum + r.estimatedCostUsd, 0);
  const avgRubricScore =
    totalCases > 0
      ? records.reduce((sum, r) => sum + r.rubricScore, 0) / totalCases
      : 0;
  const passRatePct = totalCases > 0 ? (passed.length / totalCases) * 100 : 0;
  const estCostPer1kCallsUsd =
    completed.length > 0 ? (totalCostUsd / completed.length) * 1_000 : 0;

  return {
    modelKey: model.key,
    modelId: model.modelId,
    provider: model.provider,
    tier: model.tier,
    status,
    missingEnvVar,
    totalCases,
    completedCases: completed.length,
    passedCases: passed.length,
    passRatePct: Math.round(passRatePct * 100) / 100,
    avgRubricScore: Math.round(avgRubricScore * 100) / 100,
    medianLatencyMs: Math.round(computePercentile(latencies, 50) * 100) / 100,
    p95LatencyMs: Math.round(computePercentile(latencies, 95) * 100) / 100,
    totalCostUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
    estCostPer1kCallsUsd: Math.round(estCostPer1kCallsUsd * 10_000) / 10_000,
    errorCount: records.filter(r => r.error !== null).length,
    timeoutCount: records.filter(r => r.isTimeout).length,
    totalRetries: records.reduce((sum, r) => sum + r.retryCount, 0),
  };
}

/**
 * Exports up to `maxItems` failing cases, round-robining across dataset
 * categories so failure analysis surfaces diverse failure modes.
 */
export function selectFailingCasesForReview(
  records: CaseRunRecord[],
  maxItems = 10,
): FailingCaseExport[] {
  const failures = records.filter(r => !r.passed || r.error !== null);
  if (failures.length === 0 || maxItems <= 0) return [];

  const buckets = new Map<GoldenCategory, CaseRunRecord[]>();
  for (const fail of failures) {
    const list = buckets.get(fail.category) ?? [];
    list.push(fail);
    buckets.set(fail.category, list);
  }

  const selected: CaseRunRecord[] = [];
  const categoryQueues = Array.from(buckets.values());

  while (selected.length < maxItems && categoryQueues.some(q => q.length > 0)) {
    for (const queue of categoryQueues) {
      if (selected.length >= maxItems) break;
      const next = queue.shift();
      if (next) selected.push(next);
    }
  }

  return selected.map(rec => {
    const summarySource = rec.error
      ? `API Error (${rec.errorType ?? 'UNKNOWN'}): ${rec.error}`
      : rec.outputText.replace(/\s+/g, ' ').trim();
    const observedOutputSummary =
      summarySource.length > 140
        ? `${summarySource.slice(0, 137)}...`
        : summarySource || '(empty output)';

    return {
      caseId: rec.caseId,
      category: rec.category,
      modelId: rec.modelId,
      observedOutputSummary,
      failedChecks: rec.failedChecks,
      initialCategoryDraft: rec.draftFailureCategory ?? (rec.error ? 'tool/input' : 'prompt/reasoning'),
      proposedFix:
        rec.proposedFix ??
        (rec.error
          ? 'Verify provider API key, endpoint reachability, and timeout/rate-limit bounds.'
          : 'Inspect prompt and rubric constraints for this case.'),
      humanVerified: 'No',
    };
  });
}

// ── End-to-End Evaluation Runner ──────────────────────────────────────────────

export async function runGoldenEvaluation(options?: {
  datasetPath?: string;
  resultsDir?: string;
  env?: Record<string, string | undefined>;
  fetchFn?: FetchLike;
  sleepFn?: SleepLike;
  nowFn?: () => number;
  writeOutput?: boolean;
}): Promise<EvalRunOutput> {
  const env = options?.env ?? process.env;
  const { dataset, sha256 } = loadGoldenDataset(options?.datasetPath);
  const runId = `eval-${new Date().toISOString().replace(/[:.]/g, '-')}`;

  const allRecords: CaseRunRecord[] = [];
  const aggregates: ModelAggregates[] = [];

  for (const model of EVAL_CONFIG.models) {
    const apiKey = env[model.apiKeyEnv];
    if (!apiKey || !apiKey.trim()) {
      aggregates.push(
        computeModelAggregates(model, [], 'PENDING_RUN', model.apiKeyEnv),
      );
      continue;
    }

    const modelRecords: CaseRunRecord[] = [];
    for (const testCase of dataset.cases) {
      const call = await callModelWithMetrics(model, testCase, apiKey.trim(), env, {
        fetchFn: options?.fetchFn,
        sleepFn: options?.sleepFn,
        nowFn: options?.nowFn,
      });

      if (call.error !== null) {
        modelRecords.push({
          caseId: testCase.id,
          category: testCase.category,
          modelKey: model.key,
          modelId: model.modelId,
          provider: model.provider,
          outputText: '',
          passed: false,
          rubricScore: 0,
          criterionResults: [],
          failedChecks: [`provider_error:${call.errorType ?? 'UNKNOWN'}`],
          latencyMs: call.latencyMs,
          promptTokens: call.promptTokens,
          completionTokens: call.completionTokens,
          totalTokens: call.promptTokens + call.completionTokens,
          estimatedCostUsd: call.estimatedCostUsd,
          costSource: call.costSource,
          retryCount: call.retryCount,
          error: call.error,
          errorType: call.errorType,
          isTimeout: call.isTimeout,
          draftFailureCategory: 'tool/input',
          proposedFix: 'Verify API credentials, rate limits, and network connectivity.',
        });
        continue;
      }

      const graded = scoreCaseOutput(testCase, call.content);
      modelRecords.push({
        caseId: testCase.id,
        category: testCase.category,
        modelKey: model.key,
        modelId: model.modelId,
        provider: model.provider,
        outputText: call.content,
        passed: graded.passed,
        rubricScore: graded.rubricScore,
        criterionResults: graded.criterionResults,
        failedChecks: graded.failedChecks,
        latencyMs: call.latencyMs,
        promptTokens: call.promptTokens,
        completionTokens: call.completionTokens,
        totalTokens: call.promptTokens + call.completionTokens,
        estimatedCostUsd: call.estimatedCostUsd,
        costSource: call.costSource,
        retryCount: call.retryCount,
        error: null,
        errorType: null,
        isTimeout: false,
        draftFailureCategory: graded.draftFailureCategory,
        proposedFix: graded.proposedFix,
      });
    }

    allRecords.push(...modelRecords);
    aggregates.push(computeModelAggregates(model, modelRecords, 'COMPLETED'));
  }

  const output: EvalRunOutput = {
    runId,
    timestamp: new Date().toISOString(),
    datasetVersion: dataset.version,
    datasetSha256: sha256,
    caseCount: dataset.cases.length,
    config: {
      temperature: EVAL_CONFIG.temperature,
      maxTokens: EVAL_CONFIG.maxTokens,
      timeoutMs: EVAL_CONFIG.timeoutMs,
      maxRetries: EVAL_CONFIG.maxRetries,
      pricingEffectiveDate: EVAL_CONFIG.pricingEffectiveDate,
      pricingNote: EVAL_CONFIG.pricingNote,
      models: EVAL_CONFIG.models.map(m => ({
        modelId: m.modelId,
        provider: m.provider,
        tier: m.tier,
        pricingPer1M: m.pricingPer1M,
      })),
    },
    aggregates,
    failingCases: selectFailingCasesForReview(allRecords, 10),
    records: allRecords,
  };

  if (options?.writeOutput !== false) {
    const dir = options?.resultsDir ?? EVAL_CONFIG.resultsDir;
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const outPath = path.join(dir, `${runId}.json`);
    writeFileSync(outPath, JSON.stringify(output, null, 2), 'utf8');
  }

  return output;
}

// ── CLI Entrypoint ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const result = await runGoldenEvaluation();

  console.log(`LoopOS Golden Eval Run: ${result.runId}`);
  console.log(`Dataset v${result.datasetVersion} | Cases: ${result.caseCount} | SHA-256: ${result.datasetSha256}`);
  console.log('');

  for (const agg of result.aggregates) {
    if (agg.status === 'PENDING_RUN') {
      console.log(
        `[PENDING_RUN] ${agg.modelId} (${agg.provider}) — missing env var ${agg.missingEnvVar}`,
      );
    } else {
      console.log(
        `[COMPLETED] ${agg.modelId} (${agg.provider}) | Pass Rate: ${agg.passRatePct}% | Avg Score: ${agg.avgRubricScore} | Median: ${agg.medianLatencyMs}ms | p95: ${agg.p95LatencyMs}ms | Est $/1k: $${agg.estCostPer1kCallsUsd} | Errors: ${agg.errorCount} | Retries: ${agg.totalRetries}`,
      );
    }
  }

  console.log('');
  console.log(`Saved run artifact to eval/results/${result.runId}.json`);
  if (result.failingCases.length > 0) {
    console.log(`Exported ${result.failingCases.length} failing cases for manual review.`);
  }
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(process.cwd(), 'eval/run_golden_eval.ts');

if (isDirectExecution) {
  main().catch(err => {
    console.error('Golden evaluation failed:', err);
    process.exitCode = 1;
  });
}
