/**
 * executiveSemaforo.js — traffic light of the executive report (v8.12.0).
 *
 * Uses the SAME rule as Planeación › Salud del ciclo (cycleHealthIndicators.computeCycleHealth):
 * holgura = (% executed − % of working time elapsed) × working days, with each cycle's own
 * thresholds (Calendario y metas › semáforo). Result per cycle: A TIEMPO / EN RIESGO / ATRASADO,
 * SIN DATOS (no dates or no cases) or CERRADO (closed cycle). The report's overall light is the
 * worst of the open cycles: one late cycle makes the scope late.
 */
import { computeCycleHealth } from './cycleHealthIndicators.js';

const RANK = { late: 3, risk: 2, ok: 1, none: 0 };
export const SEMAFORO_TEXT = { ok: 'En tiempo', risk: 'En riesgo', late: 'Retrasado', none: 'Sin datos' };

/** One case per test case key/id (a cycle may list the same case twice). */
function uniqueRuns(execution) {
  const seen = new Set();
  return (Array.isArray(execution) ? execution : []).filter((ex, i) => {
    const k = ex?.key || ex?.testCaseKey || ex?.id || ex?.testCaseId || `i${i}`;
    if (seen.has(String(k))) return false;
    seen.add(String(k));
    return true;
  });
}

/**
 * @param {Array} cycles  cycles in scope ({ summary, key, schedule, closure, execution[] })
 * @param {Date}  [now]
 * @returns {{ overall: {key, text}, rows: Array<{name, key, label, text}> }}
 */
export function executiveSemaforo(cycles, now = new Date()) {
  const rows = (Array.isArray(cycles) ? cycles : []).map((c) => {
    const name = c?.summary || c?.key || 'Ciclo';
    if (c?.closure) return { name, key: 'closed', label: 'CERRADO', text: 'Cerrado' };
    const health = computeCycleHealth({ tests: uniqueRuns(c?.execution), schedule: c?.schedule || {}, now });
    const light = health.figures.semaforo;
    return { name, key: light.key, label: light.label, text: SEMAFORO_TEXT[light.key] };
  });
  const open = rows.filter(r => r.key !== 'closed');
  const worst = open.reduce((w, r) => (RANK[r.key] > RANK[w] ? r.key : w), 'none');
  const overallKey = open.length ? worst : (rows.length ? 'closed' : 'none');
  return { overall: { key: overallKey, text: overallKey === 'closed' ? 'Cerrado' : SEMAFORO_TEXT[overallKey] }, rows };
}
