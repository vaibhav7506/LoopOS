import { describe, it, expect } from 'vitest';
import { RunStatus, RunTerminationReason } from '@loopos/shared';
import type { RunRecord } from '@loopos/shared';
import { computeLineDiff, formatRunAsMarkdown } from '../diff';

describe('computeLineDiff', () => {
  it('marks added, removed, and unchanged lines', () => {
    const diff = computeLineDiff('line 1\nline 2\nline 3', 'line 1\nline two\nline 3\nline 4');
    expect(diff).toEqual([
      { type: 'unchanged', text: 'line 1' },
      { type: 'removed', text: 'line 2' },
      { type: 'added', text: 'line two' },
      { type: 'unchanged', text: 'line 3' },
      { type: 'added', text: 'line 4' },
    ]);
  });
});

describe('formatRunAsMarkdown', () => {
  it('produces a readable markdown report', () => {
    const run: RunRecord = {
      id: 'run-1234',
      loopId: 'loop-1',
      status: RunStatus.SUCCEEDED,
      terminationReason: RunTerminationReason.PASS,
      iterations: [],
      totalCostUsd: 0.0123,
      totalTokens: 500,
      retryCount: 0,
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:01:00.000Z',
    };
    const md = formatRunAsMarkdown(run);
    expect(md).toContain('# LoopOS Run Report: loop-1');
    expect(md).toContain('`run-1234`');
    expect(md).toContain('$0.0123');
  });
});
