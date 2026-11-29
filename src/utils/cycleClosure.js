/**
 * cycleClosure.js (backend) — validates what the client sends when a Test Cycle is closed
 * (Test Pulse 5.0, v4.50.0). The reasons match static/hello-world/src/utils/cycleClosure.js.
 *
 * Only known reasons are accepted, texts are trimmed and capped, and the person who closed
 * the cycle is taken from the Forge context (never from the payload).
 */

export const CLOSURE_REASON_IDS = ['completed', 'not_released', 'timeout'];

/**
 * Builds the closure object stored in the cycle's `testpulse-schedule` property.
 * @param {Object} input payload from the client
 * @param {string} accountId Atlassian accountId of the caller (from the Forge context)
 * @param {Date} [now]
 * @returns {Object} closure
 * @throws {Error} when the reason is not one of CLOSURE_REASON_IDS
 */
export function buildClosure(input, accountId, now = new Date()) {
  const reason = String(input?.reason || '');
  if (!CLOSURE_REASON_IDS.includes(reason)) throw new Error('Motivo de cierre no válido.');
  const str = (v, max) => String(v || '').trim().slice(0, max);
  const carried = Math.max(0, Math.min(100000, Math.floor(Number(input?.carried) || 0)));
  return {
    reason,
    comment: str(input?.comment, 1000),
    decidedBy: str(input?.decidedBy, 120),
    closedAt: now.toISOString(),
    closedBy: accountId ? String(accountId) : '',
    continuedInId: str(input?.continuedInId, 40),
    continuedInKey: str(input?.continuedInKey, 40),
    carried
  };
}

/**
 * Keeps an existing closure when the schedule is saved again from Planning (the calendar form
 * does not know about the closure, so without this a date change would silently reopen it).
 */
export function mergeClosure(incoming, existing) {
  if (incoming && Object.prototype.hasOwnProperty.call(incoming, 'closure')) return incoming.closure || null;
  return existing && typeof existing === 'object' && existing.closure ? existing.closure : null;
}
