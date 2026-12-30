import { describe, it, expect } from 'vitest';
import { isDuplicateOutput, isBudgetSpike } from '../anomaly';

describe('isDuplicateOutput', () => {
  it('flags identical outputs after whitespace and case normalization', () => {
    expect(isDuplicateOutput('Hello   World\nTest', '  hello world test  ')).toBe(true);
  });

  it('flags near-duplicate outputs above 0.95 Jaccard similarity', () => {
    const words = Array.from({ length: 30 }, (_, i) => `word${i}`);
    const a = words.join(' ');
    const b = [...words, 'extra'].join(' ');
    // 30 / 31 = 0.9677 > 0.95
    expect(isDuplicateOutput(a, b)).toBe(true);
  });

  it('does not flag meaningfully different outputs', () => {
    expect(
      isDuplicateOutput(
        'The Durable Object coordinates alarms and persists state.',
        'A completely different response discussing React hooks and Zustand.',
      ),
    ).toBe(false);
  });

  it('returns false when both outputs are empty', () => {
    expect(isDuplicateOutput('   ', '')).toBe(false);
  });
});

describe('isBudgetSpike', () => {
  it('triggers when iteration cost exceeds 2x expected cost per iteration', () => {
    // Expected = 1.00 / 5 = 0.20, spike > 0.40
    expect(isBudgetSpike(0.41, 0, 1.0, 5)).toBe(true);
    expect(isBudgetSpike(0.40, 0, 1.0, 5)).toBe(false);
    expect(isBudgetSpike(0.25, 0.2, 1.0, 5)).toBe(false);
  });

  it('guards against maxIterations <= 0', () => {
    expect(isBudgetSpike(1.0, 0, 1.0, 0)).toBe(false);
  });
});
