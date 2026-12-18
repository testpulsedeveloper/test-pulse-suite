/**
 * bugListFilters.js — extra filters of the defects list in Calidad (v8.9.0): by assignee,
 * severity and Jira status, on top of Todos / Abiertos / Cerrados.
 *
 * Pure functions on the rows the list already has: no Jira call is made to filter.
 *
 * - Severity is grouped by its DISPLAY name (severityDisplay), so "Crítica", "Critical" and
 *   "critico" are one option, shown in severity order (Bloqueante first).
 * - A bug with no assignee is "Sin asignar"; with no status, "Abierto" / "Cerrado".
 * - The options of each filter are counted on the rows of the current Todos / Abiertos /
 *   Cerrados choice, so a count always matches what choosing it would show.
 */
import { severityDisplay } from './qaKpis.js';

export const NO_ASSIGNEE = 'Sin asignar';

/** The values a row has for each filter. */
export const bugFilterValues = (b) => ({
  assignee: String(b.assignee || '').trim() || NO_ASSIGNEE,
  severity: severityDisplay(b.severity).label,
  status: String(b.status || '').trim() || (b.isDone ? 'Cerrado' : 'Abierto')
});

/**
 * Options of the three filters with how many rows have each value.
 * @returns {{ assignee: Array<{value,count}>, severity: Array<{value,count}>, status: Array<{value,count}> }}
 */
export function bugFilterOptions(rows) {
  const counts = { assignee: new Map(), severity: new Map(), status: new Map() };
  const sevRank = new Map();
  for (const b of rows || []) {
    const v = bugFilterValues(b);
    for (const k of Object.keys(counts)) counts[k].set(v[k], (counts[k].get(v[k]) || 0) + 1);
    sevRank.set(v.severity, severityDisplay(b.severity).rank || 99);
  }
  const byCountThenName = (a, b) => (b.count - a.count) || a.value.localeCompare(b.value, 'es');
  const list = (m) => [...m.entries()].map(([value, count]) => ({ value, count }));
  return {
    // "Sin asignar" always last, the rest by number of bugs.
    assignee: list(counts.assignee).sort((a, b) => (Number(a.value === NO_ASSIGNEE) - Number(b.value === NO_ASSIGNEE)) || byCountThenName(a, b)),
    severity: list(counts.severity).sort((a, b) => (sevRank.get(a.value) - sevRank.get(b.value)) || a.value.localeCompare(b.value, 'es')),
    status: list(counts.status).sort(byCountThenName)
  };
}

/** Rows that match every chosen filter ('' = any). Keeps the list's order. */
export function filterBugRows(rows, { assignee = '', severity = '', status = '' } = {}) {
  if (!assignee && !severity && !status) return rows || [];
  return (rows || []).filter(b => {
    const v = bugFilterValues(b);
    return (!assignee || v.assignee === assignee) && (!severity || v.severity === severity) && (!status || v.status === status);
  });
}
