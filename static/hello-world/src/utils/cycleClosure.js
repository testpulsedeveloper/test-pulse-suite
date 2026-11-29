/**
 * cycleClosure.js — closing a Test Cycle with a reason (Test Pulse 5.0, v4.50.0).
 *
 * How the industry handles it (ISTQB test closure; Xray / Zephyr / qTest): a cycle is never
 * deleted or "restarted"; it is CLOSED with a reason and its results are frozen as evidence.
 * Pending cases are carried over to a new cycle, which stays linked to the old one.
 *
 *   - completed     → the exit criteria were met.
 *   - not_released  → the release was cancelled or postponed (who decided and why is recorded).
 *   - timeout       → the time window ended with pending cases (usually carried over).
 *
 * The closure lives in the cycle's `testpulse-schedule` property as `schedule.closure`
 * ({ reason, comment, closedAt, closedBy, continuedInId, continuedInKey, carried }).
 *
 * Detection (the app SUGGESTS, never closes on its own, because two cycles of a plan may
 * legitimately run at the same time, e.g. regression + new features or QA + UAT):
 *   - overdue: the end date passed and the cycle still has pending cases;
 *   - newer:   a more recent open cycle exists in the same plan.
 *
 * Pure functions (no React, no Forge) so they can be unit tested with `node --test`.
 */

export const CLOSURE_REASONS = {
  completed: { label: 'Completado', short: 'COMPLETADO', tone: 'success', help: 'Se cumplieron los criterios de salida.' },
  not_released: { label: 'Cerrado sin liberar', short: 'SIN LIBERAR', tone: 'danger', help: 'La liberación se canceló o se pospuso. Anota quién lo decidió y por qué.' },
  timeout: { label: 'Cerrado por tiempo', short: 'POR TIEMPO', tone: 'warning', help: 'Terminó la ventana con casos pendientes; normalmente se traspasan a otro ciclo.' }
};

/** The closure of a cycle, or null when it is open. */
export const closureOf = (cycle) => {
  const c = cycle?.closure || cycle?.schedule?.closure || null;
  return c && CLOSURE_REASONS[c.reason] ? c : null;
};

/** True when the cycle was closed in Test Pulse. */
export const isCycleClosed = (cycle) => Boolean(closureOf(cycle));

/** Counts from `executionMeta` (or the test count when there are no counters yet). */
const counts = (cycle) => {
  const m = cycle?.executionMeta || {};
  const total = Number(m.total ?? cycle?.testCount ?? 0) || 0;
  const passed = Number(m.passed) || 0;
  return { total, passed, pending: Math.max(0, total - passed) };
};

/** Cases still needing work: everything that is not Passed. */
export const pendingCount = (cycle) => counts(cycle).pending;

const dayOf = (v) => {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

/**
 * What the app should suggest for `cycle`.
 * @returns {{ overdue: boolean, newer: object|null, pending: number }}
 */
export const closureSuggestion = (cycle, cycles, now = new Date()) => {
  const none = { overdue: false, newer: null, pending: 0 };
  if (!cycle || isCycleClosed(cycle)) return none;
  const pending = pendingCount(cycle);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = dayOf(cycle.schedule?.endDate);
  const overdue = Boolean(end && end < today && pending > 0);
  // A newer open cycle of the same plan: created later, or starting after this one starts.
  const created = (c) => Date.parse(c?.rawFields?.created || '') || 0;
  const start = (c) => (dayOf(c?.schedule?.startDate) || new Date(0)).getTime();
  const newer = cycle.planId ? (cycles || [])
    .filter(c => c && String(c.id) !== String(cycle.id) && String(c.planId || '') === String(cycle.planId) && !isCycleClosed(c))
    .filter(c => created(c) > created(cycle) || start(c) > start(cycle))
    .sort((a, b) => created(b) - created(a))[0] || null : null;
  return { overdue, newer: pending > 0 ? newer : null, pending };
};

/** Which statuses travel to the next cycle by default. */
export const DEFAULT_CARRY = { notRun: true, failed: true, blocked: true };

const bucket = (status) => {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'passed' || s === 'pass' || s === 'aprobado') return 'passed';
  if (s === 'failed' || s === 'fail' || s === 'fallido') return 'failed';
  if (s === 'blocked' || s === 'bloqueado') return 'blocked';
  return 'notRun'; // Not Run, In Progress, Retest and anything unknown still needs to be run.
};

/**
 * Cases of the closing cycle to add to the next one, as the minimal shape the
 * `addBulkTestsToCycle` resolver expects. Duplicates (same test case) are removed.
 * @param {Array} tests cases of the closing cycle (from getCycleExecutionSummary)
 * @param {{notRun:boolean, failed:boolean, blocked:boolean}} pick
 * @param {Function} [findTc] looks up the full test case (for folder and execution type)
 */
export const carryOverCases = (tests, pick = DEFAULT_CARRY, findTc = () => null) => {
  const seen = new Set();
  const out = [];
  (tests || []).forEach(t => {
    const b = bucket(t?.status);
    if (b === 'passed' || !pick[b]) return;
    const id = String(t.testCaseId || t.id || '');
    if (!id || seen.has(id)) return;
    seen.add(id);
    const tc = findTc(t.testCaseKey || t.key) || findTc(id) || {};
    out.push({
      id,
      key: t.testCaseKey || tc.key || t.key || '',
      summary: String(t.summary || tc.summary || '').replace(/^\[Test Run\]\s*/i, ''),
      folderId: tc.folderId || t.folderId || null,
      executionType: t.executionType || tc.executionType || 'Manual'
    });
  });
  return out;
};

/** Counts per bucket, to show "12 sin ejecutar · 3 fallidos · 2 bloqueados" before closing. */
export const pendingBreakdown = (tests) => {
  const r = { notRun: 0, failed: 0, blocked: 0, passed: 0 };
  const seen = new Set();
  (tests || []).forEach(t => {
    const id = String(t?.testCaseId || t?.id || '');
    if (id && seen.has(id)) return;
    if (id) seen.add(id);
    r[bucket(t?.status)] += 1;
  });
  return r;
};
