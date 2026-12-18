/**
 * repoColumns.js — the columns a person can show or hide in Repositorio (v8.8.0).
 *
 * "Clave" and "Caso de prueba" are always shown. Every other column reads its value from data the
 * case list ALREADY has (Jira fields read with the list, plus Test Pulse's own: folder, story,
 * coverage), so showing a column never asks Jira for anything.
 *
 * The picker offers only the columns that have data in at least one case of the folder in view
 * (`availableColumns`): a project that does not use "Nivel de prueba" never sees that option.
 * The choice is remembered in this browser (localStorage).
 *
 * Pure (no React): tested in tests/repoColumns.test.js.
 */
import { resolveCustomFields } from '../../../../src/utils/customFieldConfig.js';

export const REPO_COLUMNS_STORAGE_KEY = 'tp_repo_columns_v1';

/** Text of a Jira field value: option, user, list of options, or plain text. */
export const fieldText = (val) => {
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'string' || typeof val === 'number') return String(val);
  if (Array.isArray(val)) return val.map(fieldText).filter(Boolean).join(', ');
  if (typeof val === 'object') return String(val.value || val.name || val.displayName || val.label || '');
  return '';
};

const COVERAGE = [[/happy/i, 'Happy path'], [/negativ/i, 'Negativo'], [/edge|borde|limite/i, 'Borde']];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const shortDate = (v) => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : ''; };

/**
 * Column definitions. `value(tc, ctx)` returns the text of the cell ('' = no data); ctx gives what
 * the screen already knows: { config, isAuto(tc), reporterName(tc), folderPath(tc), trace(tc) }.
 * `sortable` columns are not used yet; `defaultOn` = shown until the person chooses.
 */
export const REPO_COLUMNS = [
  { id: 'type', label: 'Tipo', defaultOn: true, value: (tc, ctx) => (ctx.isAuto(tc) ? 'AUTO' : 'MANUAL') },
  { id: 'priority', label: 'Prioridad', defaultOn: true, value: (tc) => fieldText(tc.rawFields?.priority || tc.priority) },
  { id: 'reporter', label: 'Informador', defaultOn: true, value: (tc, ctx) => { const n = ctx.reporterName(tc); return n && n !== '—' ? n : ''; } },
  { id: 'status', label: 'Estado', value: (tc) => fieldText(tc.rawFields?.status || tc.status) },
  { id: 'story', label: 'Historia', value: (tc, ctx) => { const t = ctx.trace(tc); return t?.reqKey ? `${t.reqKey}${t.reqSummary ? ` · ${t.reqSummary}` : ''}` : ''; } },
  { id: 'epic', label: 'Épica', value: (tc, ctx) => { const t = ctx.trace(tc); return t?.epicKey ? `${t.epicKey}${t.epicSummary ? ` · ${t.epicSummary}` : ''}` : ''; } },
  { id: 'folder', label: 'Carpeta', value: (tc, ctx) => ctx.folderPath(tc) || '' },
  { id: 'coverage', label: 'Cobertura', value: (tc) => { const labels = (tc.rawFields?.labels || tc.labels || []).join(' '); const hit = COVERAGE.find(([rx]) => rx.test(labels)); return hit ? hit[1] : ''; } },
  { id: 'testLevel', label: 'Nivel de prueba', value: (tc, ctx) => fieldText(tc.rawFields?.[resolveCustomFields(ctx.config).testLevel]) || fieldText(tc.testLevel) },
  { id: 'testType', label: 'Tipo de prueba', value: (tc, ctx) => fieldText(tc.rawFields?.[resolveCustomFields(ctx.config).testType]) },
  { id: 'labels', label: 'Etiquetas', value: (tc) => (tc.rawFields?.labels || tc.labels || []).join(', ') },
  { id: 'assignee', label: 'Asignado', value: (tc) => fieldText(tc.rawFields?.assignee) },
  { id: 'created', label: 'Creado', value: (tc) => shortDate(tc.rawFields?.created || tc.created) }
];
const BY_ID = new Map(REPO_COLUMNS.map(c => [c.id, c]));

/** Ids shown by default (the columns of before 8.8). */
export const DEFAULT_COLUMN_IDS = REPO_COLUMNS.filter(c => c.defaultOn).map(c => c.id);

/** Columns with data in at least one of the cases (scan stops at the first case with data). */
export function availableColumns(cases, ctx) {
  const list = Array.isArray(cases) ? cases : [];
  return REPO_COLUMNS.filter(col => col.defaultOn || list.some(tc => { try { return Boolean(col.value(tc, ctx)); } catch (_) { return false; } }));
}

/** Stored choice → ids, in the order of REPO_COLUMNS (unknown ids dropped; nothing stored = default). */
export function readColumnChoice(raw) {
  try {
    const ids = JSON.parse(raw);
    if (!Array.isArray(ids)) return DEFAULT_COLUMN_IDS;
    return REPO_COLUMNS.filter(c => ids.includes(c.id)).map(c => c.id);
  } catch (_) { return DEFAULT_COLUMN_IDS; }
}

/** Columns to draw: chosen AND available here. */
export function visibleColumns(chosenIds, available) {
  const avail = new Set((available || []).map(c => c.id));
  return (chosenIds || []).filter(id => avail.has(id)).map(id => BY_ID.get(id)).filter(Boolean);
}
