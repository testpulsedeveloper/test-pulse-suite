/**
 * @file evidenceRule.js
 * @description v7.10.0 — every execution needs EVIDENCE.
 *
 * A Test Run (or one of its iterations) can only be marked with a final result (Passed, Failed or
 * Blocked) when it has at least one evidence: an attached file (jpg, png, pdf, xml, any file) or an
 * external link (Google Drive, video…), the same things Test Pulse already accepts as evidence.
 *
 * Rules (agreed with the QA lead, 2026-12-15):
 *   - Applies to Passed, Failed and Blocked.
 *   - A case WITH iterations: every iteration that gets a final result needs its OWN evidence.
 *   - A case WITHOUT iterations: the case needs at least one evidence.
 *   - Only CHANGES are checked (a new final result), so old runs saved before this rule can still
 *     be edited (comments, bugs…) without being blocked.
 *
 * This file is shared: the backend (src/index.js, updateTestStatus) enforces it, and the frontend
 * (static/hello-world/src/utils/evidenceRule.js re-exports it) warns before saving.
 */

/** Final results that require evidence. */
export const EVIDENCE_REQUIRED_STATUSES = ['Pass', 'Passed', 'Fail', 'Failed', 'Blocked'];

const isFinal = (status) => EVIDENCE_REQUIRED_STATUSES.includes(String(status || ''));

/** True when an evidence entry is real (a file id / name or a link), not an empty placeholder. */
const isEvidence = (ev) => {
  if (!ev) return false;
  if (typeof ev === 'string') return ev.trim().length > 0;
  return Boolean(ev.id || ev.filename || ev.url || ev.name);
};

/** Number of real evidences in a list. */
export const evidenceCount = (list) => (Array.isArray(list) ? list.filter(isEvidence).length : 0);

/**
 * Evidence problems of a change, or [] when it can be saved.
 *
 * @param {Object} change
 * @param {string} [change.previousStatus] - Result saved before this change.
 * @param {string} [change.status] - Result after this change.
 * @param {Array} [change.previousIterations] - Iterations saved before this change.
 * @param {Array} [change.iterations] - Iterations after this change.
 * @param {Array} [change.evidences] - Case-level evidences after this change (files + links).
 * @returns {string[]} Messages in Spanish for the tester.
 */
export function evidenceErrors({ previousStatus, status, previousIterations = [], iterations = [], evidences = [] }) {
  const errors = [];
  const iters = Array.isArray(iterations) ? iterations : [];
  const before = new Map((Array.isArray(previousIterations) ? previousIterations : []).map(it => [String(it?.id), it]));

  // Iterations that get a NEW final result (or keep one but lost all their evidence).
  iters.forEach((it, i) => {
    if (!isFinal(it?.status)) return;
    const prev = before.get(String(it?.id));
    const changed = !prev || prev.status !== it.status || evidenceCount(prev.evidences) > evidenceCount(it.evidences);
    if (changed && evidenceCount(it.evidences) === 0) {
      errors.push(`La iteración ${i + 1} necesita evidencia (foto, PDF, XML u otro archivo, o un enlace) antes de marcarla como ${it.status}.`);
    }
  });

  // The case result: only checked when it CHANGES to a final result.
  if (isFinal(status) && status !== previousStatus) {
    const finalIters = iters.filter(it => isFinal(it?.status));
    if (finalIters.length === 0 && evidenceCount(evidences) === 0) {
      errors.push(`Adjunta al menos una evidencia (foto, PDF, XML u otro archivo, o un enlace) antes de marcar el caso como ${status}.`);
    }
  }
  return errors;
}
