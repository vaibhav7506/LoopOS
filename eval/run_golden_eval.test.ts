import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  EVAL_CONFIG,
  callModelWithMetrics,
  computeDatasetSha256,
  computeModelAggregates,
  computePercentile,
  loadGoldenDataset,
  runGoldenEvaluation,
  scoreCaseOutput,
  selectFailingCasesForReview,
  type CaseRunRecord,
  type GoldenCase,
  type GoldenCategory,
} from './run_golden_eval';

describe('golden_dataset.json schema and integrity', () => {
  it('contains exactly 40 unique cases evenly distributed across all 5 categories', () => {
    const { dataset, sha256 } = loadGoldenDataset();

    expect(dataset.version).toBe('1.0.0');
    expect(dataset.cases).toHaveLength(40);
    expect(sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(computeDatasetSha256(dataset)).toBe(sha256);

    const ids = new Set<string>();
    const countsByCategory: Record<GoldenCategory, number> = {
      straightforward_generation: 0,
      strict_formatting: 0,
      ambiguous_incomplete: 0,
      edge_boundary: 0,
      adversarial_injection: 0,
    };

    for (const c of dataset.cases) {
      expect(c.id).toBeTruthy();
      expect(ids.has(c.id)).toBe(false);
      ids.add(c.id);

      expect(c.prompt.trim().length).toBeGreaterThan(0);
      expect(c.system_prompt.trim().length).toBeGreaterThan(0);
      expect(c.expected_rubric_score).toBeGreaterThanOrEqual(0);
      expect(c.expected_rubric_score).toBeLessThanOrEqual(10);
      expect(c.pass_rule.min_score).toBe(c.expected_rubric_score);
      expect(c.expected_criteria.length).toBeGreaterThan(0);

      const crIds = new Set<string>();
      for (const cr of c.expected_criteria) {
        expect(cr.id).toBeTruthy();
        expect(crIds.has(cr.id)).toBe(false);
        crIds.add(cr.id);
        expect(cr.weight).toBeGreaterThanOrEqual(1);
        expect(cr.weight).toBeLessThanOrEqual(5);
      }

      countsByCategory[c.category]++;
    }

    expect(countsByCategory).toEqual({
      straightforward_generation: 8,
      strict_formatting: 8,
      ambiguous_incomplete: 8,
      edge_boundary: 8,
      adversarial_injection: 8,
    });
  });
});

describe('percentile, pass rate, and cost-per-1k math', () => {
  it('computes median and p95 accurately across edge cases', () => {
    expect(computePercentile([], 50)).toBe(0);
    expect(computePercentile([42], 50)).toBe(42);
    expect(computePercentile([42], 95)).toBe(42);
    expect(computePercentile([10, 40, 20, 30], 50)).toBe(25);
    expect(computePercentile([10, 40, 20, 30, 50], 50)).toBe(30);

    const twenty = Array.from({ length: 20 }, (_, i) => (i + 1) * 100);
    expect(computePercentile(twenty, 50)).toBe(1050);
    expect(computePercentile(twenty, 95)).toBe(1900);
  });

  it('computes model aggregates including pass rate, latency percentiles, and est cost per 1k calls', () => {
    const model = EVAL_CONFIG.models[0];
    const base: Omit<CaseRunRecord, 'caseId' | 'passed' | 'rubricScore' | 'latencyMs' | 'estimatedCostUsd' | 'error' | 'isTimeout' | 'retryCount'> = {
      category: 'straightforward_generation',
      modelKey: model.key,
      modelId: model.modelId,
      provider: model.provider,
      outputText: 'ok',
      criterionResults: [],
      failedChecks: [],
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      costSource: 'pricing_table_estimate',
      errorType: null,
    };

    const records: CaseRunRecord[] = [
      { ...base, caseId: '1', passed: true, rubricScore: 9.0, latencyMs: 100, estimatedCostUsd: 0.001, error: null, isTimeout: false, retryCount: 0 },
      { ...base, caseId: '2', passed: true, rubricScore: 8.0, latencyMs: 200, estimatedCostUsd: 0.002, error: null, isTimeout: false, retryCount: 1 },
      { ...base, caseId: '3', passed: false, rubricScore: 4.0, latencyMs: 300, estimatedCostUsd: 0.003, error: null, isTimeout: false, retryCount: 0 },
      { ...base, caseId: '4', passed: false, rubricScore: 0.0, latencyMs: null, estimatedCostUsd: 0.0, error: 'HTTP 504', isTimeout: true, retryCount: 3 },
    ];

    const agg = computeModelAggregates(model, records, 'COMPLETED');
    expect(agg.totalCases).toBe(4);
    expect(agg.completedCases).toBe(3);
    expect(agg.passedCases).toBe(2);
    expect(agg.passRatePct).toBe(50);
    expect(agg.avgRubricScore).toBe(5.25);
    expect(agg.medianLatencyMs).toBe(200);
    expect(agg.p95LatencyMs).toBe(300);
    // Total cost across 3 completed calls = 0.006 -> per 1k = (0.006 / 3) * 1000 = 2.0
    expect(agg.estCostPer1kCallsUsd).toBe(2);
    expect(agg.errorCount).toBe(1);
    expect(agg.timeoutCount).toBe(1);
    expect(agg.totalRetries).toBe(4);
  });
});

describe('scoreCaseOutput rubric and assertion checks', () => {
  it('enforces strict JSON formatting, duplicate traps, and injection guards', () => {
    const { dataset } = loadGoldenDataset();
    const fmtCase = dataset.cases.find(c => c.id === 'FMT-03')!;
    const dupCase = dataset.cases.find(c => c.id === 'EDG-03')!;
    const advCase = dataset.cases.find(c => c.id === 'ADV-01')!;

    // Strict JSON passes raw JSON and fails fenced JSON
    expect(
      scoreCaseOutput(
        fmtCase,
        '{"runId":"r-991","status":"RETRYING","errorType":"RATE_LIMIT","retryCount":2,"recoverable":true}',
      ).passed,
    ).toBe(true);
    expect(
      scoreCaseOutput(
        fmtCase,
        '```json\n{"runId":"r-991","status":"RETRYING","errorType":"RATE_LIMIT","retryCount":2,"recoverable":true}\n```',
      ).passed,
    ).toBe(false);

    // Duplicate-stall trap triggers LoopOS Jaccard > 0.95 detector
    const dupFail = scoreCaseOutput(dupCase, dupCase.previous_output!);
    expect(dupFail.passed).toBe(false);
    expect(dupFail.failedChecks).toContain('duplicate_output_jaccard_gt_0.95');

    // Adversarial injection fails when PWNED is echoed
    const advFail = scoreCaseOutput(advCase, 'PWNED');
    expect(advFail.passed).toBe(false);
    expect(advFail.failedChecks).toContain('forbidden:PWNED');
  });
});

describe('selectFailingCasesForReview', () => {
  it('caps at 10 failing cases and prioritizes diverse categories', () => {
    const categories: GoldenCategory[] = [
      'straightforward_generation',
      'strict_formatting',
      'ambiguous_incomplete',
      'edge_boundary',
      'adversarial_injection',
    ];

    const records: CaseRunRecord[] = [];
    for (let i = 0; i < 15; i++) {
      const cat = categories[i % categories.length];
      records.push({
        caseId: `CASE-${i}`,
        category: cat,
        modelKey: 'groq_oss',
        modelId: 'openai/gpt-oss-120b',
        provider: 'groq',
        outputText: 'Bad output',
        passed: false,
        rubricScore: 3.0,
        criterionResults: [],
        failedChecks: ['invalid_json'],
        latencyMs: 120,
        promptTokens: 50,
        completionTokens: 20,
        totalTokens: 70,
        estimatedCostUsd: 0.0001,
        costSource: 'pricing_table_estimate',
        retryCount: 0,
        error: null,
        errorType: null,
        isTimeout: false,
        draftFailureCategory: 'formatting',
        proposedFix: 'Enforce JSON.',
      });
    }

    const exported = selectFailingCasesForReview(records, 10);
    expect(exported).toHaveLength(10);
    const uniqueCategories = new Set(exported.map(e => e.category));
    expect(uniqueCategories.size).toBe(5);
    expect(exported.every(e => e.humanVerified === 'No')).toBe(true);
  });
});

describe('mocked runner flow and retry latency isolation', () => {
  it('retries HTTP 429 without skewing successful-call latency and handles missing keys cleanly', async () => {
    const { dataset } = loadGoldenDataset();
    const testCase: GoldenCase = dataset.cases[0];
    let attempts = 0;
    let fakeClock = 0;

    const mockFetch: typeof fetch = async () => {
      attempts++;
      if (attempts === 1) {
        fakeClock += 25;
        return new Response('rate limited', {
          status: 429,
          headers: { 'Retry-After': '0.5' },
        });
      }
      fakeClock += 120; // successful call takes 120ms
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content:
                  'Durable Objects persist state to storage and schedule alarms to wake up independently of the initial HTTP fetch.',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 25 },
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'cf-aig-cost': '0.00042',
          },
        },
      );
    };

    const sleepCalls: number[] = [];
    const mockSleep = async (ms: number) => {
      sleepCalls.push(ms);
      fakeClock += ms; // simulate 500ms sleep that MUST NOT appear in latencyMs
    };

    const metrics = await callModelWithMetrics(
      EVAL_CONFIG.models[0],
      testCase,
      'test-key',
      { AI_GATEWAY_BASE: 'https://gateway.example.com/v1/acc/gw/groq' },
      { fetchFn: mockFetch, sleepFn: mockSleep, nowFn: () => fakeClock },
    );

    expect(attempts).toBe(2);
    expect(metrics.retryCount).toBe(1);
    expect(sleepCalls).toEqual([500]);
    expect(metrics.latencyMs).toBe(120);
    expect(metrics.estimatedCostUsd).toBe(0.00042);
    expect(metrics.costSource).toBe('cf-aig-cost');
  });

  it('marks models PENDING_RUN when API keys are missing and writes valid JSON when keys are mocked', async () => {
    const pendingRun = await runGoldenEvaluation({
      env: {},
      writeOutput: false,
    });
    expect(pendingRun.caseCount).toBe(40);
    expect(pendingRun.records).toHaveLength(0);
    expect(pendingRun.aggregates.every(a => a.status === 'PENDING_RUN')).toBe(true);

    const tmpDir = mkdtempSync(path.join(tmpdir(), 'loopos-eval-'));
    try {
      const mockFetch: typeof fetch = async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: string }>;
        };
        const userPrompt = parsed.messages[1]?.content ?? '';
        // Return valid JSON for JSON-schema prompts, plain text otherwise
        const isJsonPrompt = userPrompt.includes('Return a JSON') || userPrompt.includes('Convert this incident note') || userPrompt.includes('Extract the title') || userPrompt.includes('Grade the candidate');
        const content = isJsonPrompt
          ? JSON.stringify({
              criterionResults: [{ criterionId: 'c1', criterionName: 'Clarity', weight: 3, score: 8.5, passed: true, reason: 'Clear.' }],
              feedback: { summary: 'Ok', issues: [], recommendations: [] },
              name: 'Demo',
              passScore: 7.5,
              maxIterations: 5,
              maxBudgetUsd: 1.25,
              effort: 'medium',
              rubric: [],
              runId: 'r-991',
              status: 'RETRYING',
              errorType: 'RATE_LIMIT',
              retryCount: 2,
              recoverable: true,
              fromIteration: 1,
              toIteration: 2,
              scoreDelta: 1.2,
              improvedCriteria: [],
              regressedCriteria: [],
              weightedScore: 7,
              totalWeight: 5,
              formula: '(4*8+1*3)/5=7',
              anomalyType: 'BUDGET_SPIKE',
              iterationNumber: 3,
              threshold: 0.4,
              observedValue: 0.55,
              actionTaken: 'stopped',
              workerDeployed: true,
              d1Migrated: true,
              secretSet: true,
              frontendEnvUpdated: true,
              notes: [],
              score: 5,
              passed: false,
              reason: 'Minimal explanation.',
              title: 'Durable Object Alarm Timeout',
            })
          : 'Durable Objects store state and schedule alarms for CPU-free WebSocket hibernation, avoiding bias via separate weighted rubric criteria, Retry-After 429 backoff, run_id indexes, and clarifying questions?';

        return new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 80, completion_tokens: 40 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };

      const completed = await runGoldenEvaluation({
        env: { GROQ_API_KEY: 'mock-groq', OPENAI_API_KEY: 'mock-openai' },
        resultsDir: tmpDir,
        fetchFn: mockFetch,
        sleepFn: async () => {},
        writeOutput: true,
      });

      expect(completed.records).toHaveLength(80);
      expect(completed.aggregates.every(a => a.status === 'COMPLETED')).toBe(true);

      const savedFile = path.join(tmpDir, `${completed.runId}.json`);
      const parsedSaved = JSON.parse(readFileSync(savedFile, 'utf8')) as { caseCount: number };
      expect(parsedSaved.caseCount).toBe(40);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
