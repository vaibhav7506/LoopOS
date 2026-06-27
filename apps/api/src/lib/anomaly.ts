// ─────────────────────────────────────────────────────────────────────────────
// apps/api/src/lib/anomaly.ts
//
// MVP anomaly detection — exactly 2 checks, no more (AGENTS.md).
//
// Check 1: DUPLICATE_OUTPUT — Jaccard word-set similarity > 0.95
// Check 2: BUDGET_SPIKE     — iteration cost > 2× expected per-iteration cost
//
// Rules:
//   • Both functions are pure (no side effects, no DB, no network calls).
//   • The Durable Object calls these after each successful generate+evaluate
//     cycle and acts on the returned anomaly type.
//   • DO NOT add drift detection, embedding-based similarity, or any other
//     anomaly check here — those are V2 features (AGENTS.md).
// ─────────────────────────────────────────────────────────────────────────────

// ── Check 1: Duplicate Output ─────────────────────────────────────────────────

/**
 * Normalises a string for Jaccard comparison:
 *   1. Lowercases.
 *   2. Collapses all whitespace (tabs, newlines, multiple spaces) to a single space.
 *   3. Trims leading/trailing whitespace.
 */
function normalise(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Computes Jaccard similarity on the word-set level.
 *
 * Jaccard(A, B) = |A ∩ B| / |A ∪ B|
 *
 * Using sets (not multisets), so repeated words do not inflate the score.
 * Returns a value in [0, 1]; returns 0 if both inputs are empty.
 */
function jaccardSimilarity(a: string, b: string): number {
  const wordsA = new Set(a.split(' ').filter(w => w.length > 0));
  const wordsB = new Set(b.split(' ').filter(w => w.length > 0));

  if (wordsA.size === 0 && wordsB.size === 0) return 0;

  let intersectionSize = 0;
  for (const word of wordsA) {
    if (wordsB.has(word)) intersectionSize++;
  }

  const unionSize = wordsA.size + wordsB.size - intersectionSize;
  return unionSize === 0 ? 0 : intersectionSize / unionSize;
}

/**
 * Returns true if the current generator output is a near-duplicate of the
 * previous iteration's output (Jaccard similarity > 0.95).
 *
 * Trigger action (in loop-executor.ts):
 *   - Set anomalyType = "DUPLICATE_OUTPUT" on the iteration record.
 *   - Set terminationReason = ANOMALY, stop the run.
 *   - Broadcast { type: "anomaly", anomalyType: "DUPLICATE_OUTPUT" } event.
 *
 * @param currentOutput  Generator output from the current iteration.
 * @param previousOutput Generator output from the immediately preceding iteration.
 */
export function isDuplicateOutput(
  currentOutput: string,
  previousOutput: string,
): boolean {
  const a = normalise(currentOutput);
  const b = normalise(previousOutput);
  return jaccardSimilarity(a, b) > 0.95;
}

// ── Check 2: Budget Spike ─────────────────────────────────────────────────────

/**
 * Returns true if the current iteration's cost is more than 2× the expected
 * cost per iteration.
 *
 * Expected cost per iteration = maxBudgetUsd / maxIterations.
 * This is the "fair share" of the budget for a single iteration.  If one
 * iteration burns more than twice its fair share, it is flagged as anomalous.
 *
 * Trigger action (in loop-executor.ts):
 *   - Set anomalyType = "BUDGET_SPIKE" on the iteration record.
 *   - Set terminationReason = ANOMALY, stop the run.
 *   - Broadcast { type: "anomaly", anomalyType: "BUDGET_SPIKE" } event.
 *
 * @param currentIterationCost  costUsd for the current iteration (gen + eval,
 *                              including all retry costs per AGENTS.md).
 * @param totalCostSoFar        Cumulative costUsd across all prior iterations
 *                              in this run (available for future use; not used
 *                              in the MVP threshold formula).
 * @param maxBudgetUsd          config.maxBudgetUsd for the run.
 * @param maxIterations         config.maxIterations for the run.
 *                              NOTE: this is the *configured* maximum, not the
 *                              number of iterations completed so far.  The spec
 *                              uses this to derive the expected per-iteration
 *                              budget: maxBudgetUsd / maxIterations.
 */
export function isBudgetSpike(
  currentIterationCost: number,
  totalCostSoFar:       number,       // available for future heuristics; unused in MVP
  maxBudgetUsd:         number,
  maxIterations:        number,
): boolean {
  // Guard against division by zero.
  if (maxIterations <= 0) return false;

  const expectedCostPerIteration = maxBudgetUsd / maxIterations;

  // Spike threshold: 2× the expected per-iteration cost.
  return currentIterationCost > expectedCostPerIteration * 2;
}
