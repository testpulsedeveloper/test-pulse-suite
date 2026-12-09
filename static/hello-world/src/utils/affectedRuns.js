/**
 * affectedRuns.js — how the bug lists count "casos afectados" (v7.0.1).
 *
 * Rule agreed with QA: a defect affects the TEST RUNS it was found in (one run = one case executed
 * in one cycle). Nothing else counts:
 *   - a link from the bug to the cycle ("ligar al ciclo") only tells which cycle it belongs to;
 *   - a link to the test case itself (not to a run) or to a plan is not an execution.
 *
 * The same run can reach a bug list twice: from the cycle's execution (which knows the case id
 * and, usually, the run id) and from the bug's Jira links (which know the run issue). Both are
 * keyed by the run's issue id so the run is counted once.
 */

/**
 * Key of the run behind a cycle execution entry.
 * Falls back to "cycle + case" when the entry has no run id (older cycles): still one per run.
 *
 * @param {Object} cycle - Cycle with `id`/`key`.
 * @param {Object} ex - Execution entry (`testRunId`, `id` = test case id).
 * @returns {string}
 */
export function runKeyOfExecution(cycle, ex) {
  if (ex?.testRunId) return `run:${ex.testRunId}`;
  return `exec:${cycle?.id || cycle?.key || ''}:${ex?.testCaseId || ex?.id || ex?.key || ''}`;
}

/**
 * Key of a bug link when it points to a Test Run, or null for anything else (cycle, plan, case).
 *
 * @param {Object} link - Item of `bug.linkedTests` (`kind`, `id`, `key`).
 * @returns {string|null}
 */
export function runKeyOfLink(link) {
  if (!link || link.kind !== 'run') return null;
  const id = link.id || link.key;
  return id ? `run:${id}` : null;
}
