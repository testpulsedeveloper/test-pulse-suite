/**
 * bugColumns.js — the columns a person can show, hide and reorder in Calidad › Defectos (v8.17.0).
 *
 * "Clave" and "Resumen" are always shown first. Every other column reads data the defect list
 * ALREADY has (the bugs of the cycles in scope, plus the project's bug list read with the Calidad
 * data), so showing a column never asks Jira for anything.
 *
 * The choice is an ORDERED list of column ids, remembered in this browser (localStorage), so each
 * person keeps their own view. Clicking a column header sorts the rows by it (see sortBugRows).
 *
 * Pure (no React): tested in tests/bugColumns.test.js.
 */

export const BUG_COLUMNS_STORAGE_KEY = 'tp_bug_columns_v1';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** "2026-12-03T10:00:00.000-0600" → "3 dic 2026" ('' when it is not a date). */
export const shortDate = (v) => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : ''; };

const list = (v) => (Array.isArray(v) ? v : v instanceof Set ? [...v] : v ? [v] : []);
/** Names of the cycles a bug belongs to ("Sin vincular" is not a cycle). */
export const cycleNamesOf = (b) => list(b?.cycles).map(String).filter(n => n && n !== 'Sin vincular');
/**
 * v8.18.0: the cycle the bug was REPORTED in (from the project's bug list: Test Pulse's "Ciclo"
 * line, or the one cycle it is linked to). Only when that is unknown, the cycles it matched.
 */
export const originCycleNamesOf = (b) => (b?.originCycle ? [String(b.originCycle)] : cycleNamesOf(b));

/** "4.5 h hábiles" under 10 business hours, else "3 d hábiles"; calendar days when no hours. */
export const ageText = (b) => {
  if (b?.ageHours != null) return b.ageHours < 10 ? `${b.ageHours.toFixed(1)} h hábiles` : `${b.ageDays} d ${b.ageDays === 1 ? 'hábil' : 'hábiles'}`;
  return b?.ageDays == null ? '' : `${b.ageDays} día${b.ageDays === 1 ? '' : 's'}`;
};

/**
 * Column definitions.
 * - `text(b, ctx)`: what the cell shows ('' = no data, drawn as "—").
 * - `sort(b, ctx)`: value used to sort (number or string); defaults to `text`.
 * - `defaultOn`: shown until the person chooses (the columns of before 8.17, in their order).
 * ctx gives what the screen knows: { planOfCycleName(name) → plan name, sevLabel(sev), sevRank(sev) }.
 */
export const BUG_COLUMNS = [
  { id: 'severity', label: 'Severidad', defaultOn: true, text: (b, ctx) => (ctx?.sevLabel ? ctx.sevLabel(b.severity) : String(b.severity || '')), sort: (b, ctx) => (ctx?.sevRank ? ctx.sevRank(b.severity) : String(b.severity || '')) },
  { id: 'status', label: 'Estado', defaultOn: true, text: (b) => String(b.status || (b.isDone ? 'Cerrado' : 'Abierto')) },
  // v8.19.2: business time (as the bug panel): under one business day in hours, else in days.
  { id: 'age', label: 'Días hábiles abierto', defaultOn: true, text: (b) => ageText(b), sort: (b) => (b.ageHours != null ? b.ageHours : (b.ageDays == null ? null : b.ageDays * 10)) },
  { id: 'sla', label: 'SLA', defaultOn: true, text: (b) => (b.slaState === 'late' ? 'VENCIDO' : b.slaState === 'ok' ? 'EN SLA' : ''), sort: (b) => (b.slaState === 'late' ? 0 : b.slaState === 'ok' ? 1 : null) },
  { id: 'affected', label: 'Casos afectados', defaultOn: true, text: (b) => String(b.affected ?? b.affectedCount ?? 0), sort: (b) => Number(b.affected ?? b.affectedCount ?? 0) },
  { id: 'assignee', label: 'Asignado', defaultOn: true, text: (b) => (b.assignee && b.assignee !== 'Sin asignar' ? String(b.assignee) : '') },
  { id: 'environment', label: 'Ambiente / Entorno', text: (b) => String(b.environment || '').replace(/\s+/g, ' ').trim() },
  { id: 'created', label: 'Fecha de creación', text: (b) => shortDate(b.created), sort: (b) => String(b.created || '') || null },
  { id: 'reporter', label: 'Informador', text: (b) => String(b.reporter || '') },
  { id: 'cycle', label: 'Ciclo', text: (b) => originCycleNamesOf(b).join(', ') },
  { id: 'plan', label: 'Plan', text: (b, ctx) => [...new Set(originCycleNamesOf(b).map(n => (ctx?.planOfCycleName ? ctx.planOfCycleName(n) : '')).filter(Boolean))].join(', ') },
  { id: 'priority', label: 'Prioridad', text: (b) => String(b.priority || '') },
  { id: 'version', label: 'Versión afectada', text: (b) => list(b.versions).join(', ') || (b.version && b.version !== 'Sin versión' ? String(b.version) : '') },
  { id: 'fixVersion', label: 'Versión de corrección', text: (b) => list(b.fixVersions).join(', ') },
  { id: 'resolved', label: 'Fecha de cierre', text: (b) => (b.isDone ? shortDate(b.resolutiondate) : ''), sort: (b) => (b.isDone && b.resolutiondate ? String(b.resolutiondate) : null) },
  { id: 'duedate', label: 'Fecha estimada', text: (b) => shortDate(b.duedate), sort: (b) => String(b.duedate || '') || null },
  { id: 'resolution', label: 'Resolución', text: (b) => String(b.resolution || '') }
];
const BY_ID = new Map(BUG_COLUMNS.map(c => [c.id, c]));
export const bugColumnById = (id) => BY_ID.get(id) || null;

/** Ids shown by default, in the order of before 8.17. */
export const DEFAULT_BUG_COLUMN_IDS = BUG_COLUMNS.filter(c => c.defaultOn).map(c => c.id);

/** Stored choice → ordered ids (unknown or repeated ids dropped; nothing valid stored = default). */
export function readBugColumnChoice(raw) {
  try {
    const ids = JSON.parse(raw);
    if (!Array.isArray(ids)) return DEFAULT_BUG_COLUMN_IDS;
    return [...new Set(ids.map(String))].filter(id => BY_ID.has(id));
  } catch (_) { return DEFAULT_BUG_COLUMN_IDS; }
}

/** Shows (at the end) or hides a column. */
export function toggleBugColumn(ids, id, on) {
  const cur = (ids || []).filter(x => x !== id);
  return on && BY_ID.has(id) ? [...cur, id] : cur;
}

/** Moves a shown column one place left (-1) or right (+1); unchanged at the edges. */
export function moveBugColumn(ids, id, delta) {
  const arr = [...(ids || [])];
  const i = arr.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= arr.length) return arr;
  [arr[i], arr[j]] = [arr[j], arr[i]];
  return arr;
}

/**
 * v8.24.0 — drag and drop: the column `fromId` takes the place of `toId` (the others shift).
 * Unknown ids or the same id → the same order.
 */
export function moveBugColumnTo(ids, fromId, toId) {
  const arr = [...(ids || [])];
  const i = arr.indexOf(fromId);
  const j = arr.indexOf(toId);
  if (i < 0 || j < 0 || i === j) return arr;
  arr.splice(i, 1);
  arr.splice(j, 0, fromId);
  return arr;
}

/**
 * Rows sorted by a column ({ id, dir: 'asc' | 'desc' }); no sort → the list's own order
 * (open first by severity and age, then closed). Rows with no value always go last, and equal
 * values keep their original order (stable sort). "key" / "summary" sort by the bug key / text.
 */
export function sortBugRows(rows, sort, ctx) {
  const arr = Array.isArray(rows) ? rows : [];
  if (!sort || !sort.id) return arr;
  const col = sort.id === 'key' ? { sort: (b) => { const m = String(b.key || '').match(/^(.*)-(\d+)$/); return m ? `${m[1]}-${m[2].padStart(9, '0')}` : String(b.key || ''); } }
    : sort.id === 'summary' ? { text: (b) => String(b.summary || '') }
      : BY_ID.get(sort.id);
  if (!col) return arr;
  const valueOf = (b) => {
    const v = col.sort ? col.sort(b, ctx) : col.text(b, ctx);
    return v === '' || v === undefined ? null : v;
  };
  const sign = sort.dir === 'desc' ? -1 : 1;
  return arr.map((b, i) => ({ b, i, v: valueOf(b) })).sort((x, y) => {
    if (x.v === null || y.v === null) return (x.v === null) - (y.v === null) || x.i - y.i;
    const c = typeof x.v === 'number' && typeof y.v === 'number' ? x.v - y.v : String(x.v).localeCompare(String(y.v), 'es', { numeric: true, sensitivity: 'base' });
    return c * sign || x.i - y.i;
  }).map(x => x.b);
}

/** Next sort when a header is clicked: ascending → descending → back to the list's order. */
export function nextBugSort(sort, id) {
  if (!sort || sort.id !== id) return { id, dir: 'asc' };
  return sort.dir === 'asc' ? { id, dir: 'desc' } : null;
}

/**
 * The table to export: "Clave", "Resumen" and the columns the person chose, in their order, with
 * the rows as the list shows them (filters and sort included). Day counts and affected cases stay
 * numbers; an empty cell is ''.
 */
export function bugExportTable(rows, columnIds, ctx) {
  const cols = (columnIds || []).map(id => BY_ID.get(id)).filter(Boolean);
  const header = ['Clave', 'Resumen', ...cols.map(c => c.label)];
  const body = (rows || []).map(b => [String(b.key || ''), String(b.summary || ''), ...cols.map(c => {
    // Business days with one decimal (10 h = 1 day), so Excel can sum or sort them.
    if (c.id === 'age') return b.ageHours != null ? Math.round(b.ageHours) / 10 : (b.ageDays == null ? '' : b.ageDays);
    if (c.id === 'affected') return Number(b.affected ?? b.affectedCount ?? 0);
    return c.text(b, ctx);
  })]);
  return { header, rows: body };
}
