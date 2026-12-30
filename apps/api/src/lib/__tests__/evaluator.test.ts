import { describe, it, expect } from 'vitest';
import type { CriterionResult, RubricCriterion } from '@loopos/shared';
import {
  extractJsonString,
  parseEvaluatorJson,
  computeWeightedScore,
  deriveVerdict,
} from '../evaluator';

const RUBRIC: RubricCriterion[] = [
  { id: 'c1', name: 'Accuracy', description: 'Must be accurate', weight: 3 },
  { id: 'c2', name: 'Clarity', description: 'Must be clear', weight: 1 },
];

describe('extractJsonString', () => {
  it('strips markdown json fences', () => {
    const wrapped = '```json\n{"a":1}\n```';
    expect(extractJsonString(wrapped)).toBe('{"a":1}');
  });

  it('extracts JSON object from preamble and postamble text', () => {
    const noisy = 'Here is my evaluation:\n{"a":1,"b":{"c":2}}\nHope that helps!';
    expect(extractJsonString(noisy)).toBe('{"a":1,"b":{"c":2}}');
  });
});

describe('parseEvaluatorJson', () => {
  const validPayload = JSON.stringify({
    criterionResults: [
      { criterionId: 'c1', criterionName: 'Accuracy', weight: 3, score: 8.5, passed: true, reason: 'Solid.' },
      { criterionId: 'c2', criterionName: 'Clarity', weight: 1, score: 7.0, passed: true, reason: 'Clear.' },
    ],
    feedback: {
      summary: 'Good job overall.',
      issues: [],
      recommendations: ['Add one example.'],
    },
  });

  it('parses valid fenced JSON matching all rubric criteria', () => {
    const parsed = parseEvaluatorJson(`\`\`\`json\n${validPayload}\n\`\`\``, RUBRIC);
    expect(parsed.criterionResults).toHaveLength(2);
    expect(parsed.feedback.recommendations).toEqual(['Add one example.']);
  });

  it('rejects missing rubric criteria', () => {
    const partial = JSON.stringify({
      criterionResults: [
        { criterionId: 'c1', criterionName: 'Accuracy', weight: 3, score: 8.5, passed: true, reason: 'Solid.' },
      ],
      feedback: { summary: 'Ok', issues: [], recommendations: [] },
    });
    expect(() => parseEvaluatorJson(partial, RUBRIC)).toThrow(/missing 1 rubric criteria/);
  });

  it('rejects duplicate criterionId entries', () => {
    const dup = JSON.stringify({
      criterionResults: [
        { criterionId: 'c1', criterionName: 'Accuracy', weight: 3, score: 8.5, passed: true, reason: 'Solid.' },
        { criterionId: 'c1', criterionName: 'Accuracy', weight: 3, score: 7.5, passed: true, reason: 'Dup.' },
      ],
      feedback: { summary: 'Ok', issues: [], recommendations: [] },
    });
    expect(() => parseEvaluatorJson(dup, RUBRIC)).toThrow(/duplicates criterionId/);
  });

  it('rejects unknown criterionId', () => {
    const unknown = JSON.stringify({
      criterionResults: [
        { criterionId: 'c1', criterionName: 'Accuracy', weight: 3, score: 8.5, passed: true, reason: 'Solid.' },
        { criterionId: 'cx', criterionName: 'Extra', weight: 1, score: 7.5, passed: true, reason: 'Nope.' },
      ],
      feedback: { summary: 'Ok', issues: [], recommendations: [] },
    });
    expect(() => parseEvaluatorJson(unknown, RUBRIC)).toThrow(/unknown criterionId/);
  });
});

describe('computeWeightedScore & deriveVerdict', () => {
  it('computes weighted average accurately', () => {
    const results: CriterionResult[] = [
      { criterionId: 'c1', criterionName: 'Accuracy', weight: 3, score: 8.0, passed: true, reason: 'Good' },
      { criterionId: 'c2', criterionName: 'Clarity', weight: 1, score: 4.0, passed: false, reason: 'Unclear' },
    ];
    // (8*3 + 4*1) / 4 = 28 / 4 = 7.0
    expect(computeWeightedScore(results)).toBe(7.0);
  });

  it('requires BOTH all criterion passed=true AND score >= passScore', () => {
    const mixed: CriterionResult[] = [
      { criterionId: 'c1', criterionName: 'Accuracy', weight: 3, score: 9.0, passed: true, reason: 'Good' },
      { criterionId: 'c2', criterionName: 'Clarity', weight: 1, score: 5.0, passed: false, reason: 'Failed judgment' },
    ];
    expect(deriveVerdict(mixed, 8.0, 7.0)).toBe('fail');

    const allPass: CriterionResult[] = [
      { criterionId: 'c1', criterionName: 'Accuracy', weight: 3, score: 7.5, passed: true, reason: 'Good' },
      { criterionId: 'c2', criterionName: 'Clarity', weight: 1, score: 7.5, passed: true, reason: 'Good' },
    ];
    expect(deriveVerdict(allPass, 7.5, 7.0)).toBe('pass');
    expect(deriveVerdict(allPass, 7.5, 8.0)).toBe('fail');
  });
});
