import type { LoopConfig, RunRecord } from '@loopos/shared';

export interface DiffLine {
  type: 'unchanged' | 'added' | 'removed';
  text: string;
}

/**
 * Computes a line-level diff between two strings using LCS dynamic programming.
 * Falls back to a prefix/suffix diff when input line counts are very large.
 */
export function computeLineDiff(prevText: string, nextText: string): DiffLine[] {
  if (prevText === nextText) {
    return prevText.split('\n').map(text => ({ type: 'unchanged', text }));
  }

  const a = prevText.split('\n');
  const b = nextText.split('\n');

  // Guard against quadratic memory/time on very large outputs
  if (a.length * b.length > 250_000) {
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < a.length - prefix &&
      suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
      suffix++;
    }

    const result: DiffLine[] = [];
    for (let i = 0; i < prefix; i++) result.push({ type: 'unchanged', text: a[i] });
    for (let i = prefix; i < a.length - suffix; i++) result.push({ type: 'removed', text: a[i] });
    for (let i = prefix; i < b.length - suffix; i++) result.push({ type: 'added', text: b[i] });
    for (let i = a.length - suffix; i < a.length; i++) result.push({ type: 'unchanged', text: a[i] });
    return result;
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const diff: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      diff.push({ type: 'unchanged', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      diff.push({ type: 'removed', text: a[i] });
      i++;
    } else {
      diff.push({ type: 'added', text: b[j] });
      j++;
    }
  }
  while (i < m) {
    diff.push({ type: 'removed', text: a[i] });
    i++;
  }
  while (j < n) {
    diff.push({ type: 'added', text: b[j] });
    j++;
  }

  return diff;
}

/**
 * Formats a LoopOS RunRecord as a structured Markdown report for export.
 */
export function formatRunAsMarkdown(run: RunRecord, loop?: LoopConfig): string {
  const lines: string[] = [];
  lines.push(`# LoopOS Run Report: ${loop?.name ?? run.loopId}`);
  lines.push('');
  lines.push(`- **Run ID:** \`${run.id}\``);
  lines.push(`- **Loop ID:** \`${run.loopId}\``);
  lines.push(`- **Status:** ${run.status}`);
  if (run.terminationReason) {
    lines.push(`- **Termination Reason:** ${run.terminationReason}`);
  }
  lines.push(`- **Total Iterations:** ${run.iterations.length}`);
  lines.push(`- **Total Tokens:** ${run.totalTokens.toLocaleString()}`);
  lines.push(`- **Total Cost (USD):** $${run.totalCostUsd.toFixed(4)}`);
  lines.push(`- **Started At:** ${run.startedAt}`);
  if (run.finishedAt) {
    lines.push(`- **Finished At:** ${run.finishedAt}`);
  }
  lines.push('');

  if (loop) {
    lines.push('## Goal');
    lines.push(loop.goal);
    lines.push('');
    lines.push(`## Rubric (Pass Score: ${loop.passScore.toFixed(1)})`);
    lines.push('');
    lines.push('| Criterion | Weight | Description |');
    lines.push('|---|---:|---|');
    for (const c of loop.rubric) {
      lines.push(`| ${c.name} | ${c.weight} | ${c.description.replace(/\|/g, '\\|')} |`);
    }
    lines.push('');
  }

  lines.push('## Iterations');
  lines.push('');

  for (const it of run.iterations) {
    lines.push(`### Iteration #${it.iterationNumber} — ${it.score.toFixed(2)}/10.0 (${it.verdict.toUpperCase()})`);
    lines.push('');
    lines.push(
      `- **Tokens:** ${it.totalTokens.toLocaleString()} (in: ${it.inputTokens}, out: ${it.outputTokens}) | **Cost:** $${it.costUsd.toFixed(4)} | **Duration:** ${(it.durationMs / 1000).toFixed(1)}s`,
    );
    if (it.anomalyType) {
      lines.push(`- **Anomaly:** ${it.anomalyType}`);
    }
    lines.push('');
    lines.push('| Criterion | Weight | Passed | Score | Reason |');
    lines.push('|---|---:|:---:|---:|---|');
    for (const cr of it.criterionResults) {
      lines.push(
        `| ${cr.criterionName} | ${cr.weight} | ${cr.passed ? 'PASS' : 'FAIL'} | ${cr.score.toFixed(1)} | ${cr.reason.replace(/\|/g, '\\|')} |`,
      );
    }
    lines.push('');
    lines.push('#### Feedback');
    lines.push(`> ${it.feedback.summary}`);
    if (it.feedback.issues.length > 0) {
      lines.push('');
      lines.push('**Issues:**');
      for (const issue of it.feedback.issues) lines.push(`- ${issue}`);
    }
    if (it.feedback.recommendations.length > 0) {
      lines.push('');
      lines.push('**Recommendations:**');
      for (const rec of it.feedback.recommendations) lines.push(`- ${rec}`);
    }
    lines.push('');
    lines.push('#### Generated Output');
    lines.push('```');
    lines.push(it.generatorOutput);
    lines.push('```');
    lines.push('');
  }

  return lines.join('\n');
}
