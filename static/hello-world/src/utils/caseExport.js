/**
 * caseExport.js — "Exportar" of the Repositorio (v7.1.0): the cases on screen as CSV or Excel.
 *
 * What is exported: the cases of the current view (folder + filters + search), every page, with
 * the columns the repository shows. Test steps are NOT included: they live in each case's detail
 * and reading them would cost one Jira call per case (thousands of points for a big folder).
 *
 * Excel: a real .xlsx built here (no library). An .xlsx is a zip of a few XML files; the zip is
 * written "stored" (no compression), which every Excel, Google Sheets and LibreOffice opens.
 * Everything is pure except `downloadFile`, so it can be unit-tested.
 */

// Default Jira custom fields (same as src/utils/customFieldConfig.js on the server).
const FIELD_EXECUTION_TYPE = 'customfield_10534';
const FIELD_TEST_LEVEL = 'customfield_10530';
const FIELD_TEST_TYPE = 'customfield_10535';

/** A Jira field value as text: options, users, lists… */
export function fieldText(val) {
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) return val.map(fieldText).filter(Boolean).join(', ');
  if (typeof val === 'object') return String(val.value || val.name || val.displayName || val.key || '');
  return String(val);
}

/** Column titles of the export, in order. */
export const CASE_EXPORT_HEADERS = [
  'Clave', 'Resumen', 'Estado', 'Carpeta', 'Tipo de ejecución', 'Nivel de prueba', 'Tipo de prueba',
  'Prioridad', 'Etiquetas', 'Informador', 'Asignado', 'Creado'
];

/** Columns added when the export includes the detail of each case (v7.3.0). */
export const CASE_DETAIL_HEADERS = ['Descripción', 'Pasos', 'Resultado esperado'];

// Excel cells hold at most 32,767 characters; a longer text is cut with a note.
const MAX_CELL = 32000;
const cellCut = (text) => (text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}… (texto recortado)` : text);

/**
 * The three detail cells of a case, from what getCaseDetailsForExport returns:
 *   - Descripción: the Jira description as plain text;
 *   - Pasos: traditional steps numbered ("1. Acción [Datos: …]"), the BDD scenarios (title and
 *     Gherkin) or the free-text steps of the "continuous" format;
 *   - Resultado esperado: the expected result of each step, with the same numbers.
 * A case with no detail (or one Jira did not return) gives three empty cells.
 *
 * @param {{ description?: string, format?: { type: string, content: any } }|undefined} detail
 * @returns {string[]} [description, steps, expected]
 */
export function caseDetailCells(detail) {
  if (!detail) return ['', '', ''];
  const description = String(detail.description || '').trim();
  const format = detail.format || null;
  let steps = '';
  let expected = '';
  if (format?.type === 'bdd' && Array.isArray(format.content)) {
    steps = format.content.map(sc => [sc?.title ? `Escenario: ${sc.title}` : '', String(sc?.gherkin || '').trim()].filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
  } else if (Array.isArray(format?.content)) {
    const list = format.content.filter(st => st && (st.action || st.data || st.expectedResult));
    steps = list.map((st, i) => `${i + 1}. ${String(st.action || '').trim()}${st.data ? ` [Datos: ${String(st.data).trim()}]` : ''}`).join('\n');
    expected = list.map((st, i) => (st.expectedResult ? `${i + 1}. ${String(st.expectedResult).trim()}` : '')).filter(Boolean).join('\n');
  } else if (typeof format?.content === 'string') {
    steps = format.content.trim();
  }
  return [cellCut(description), cellCut(steps), cellCut(expected)];
}

/**
 * One row per case.
 *
 * @param {Object[]} cases - Repository cases ({ key, summary, status, folderId, created, rawFields }).
 * @param {Object} opts
 * @param {Function} [opts.folderPathOf] - folderId → "Padre > Hijo".
 * @param {Object} [opts.config] - Project config (custom field ids may override the defaults).
 * @param {Function} [opts.isAutomated] - Case → boolean, used when the execution-type field is empty.
 * @returns {string[][]} Header row first.
 */
export function buildCaseExportRows(cases, { folderPathOf, config = {}, isAutomated, details = null } = {}) {
  const pick = (raw, ...ids) => {
    for (const id of ids) {
      if (id && raw?.[id] !== undefined && raw?.[id] !== null && raw?.[id] !== '') return fieldText(raw[id]);
    }
    return '';
  };
  // v7.3.0: with `details` (Map caseId → detail) three columns are added: description, steps
  // and expected results (see caseDetailCells).
  const rows = [details ? [...CASE_EXPORT_HEADERS, ...CASE_DETAIL_HEADERS] : CASE_EXPORT_HEADERS];
  for (const tc of Array.isArray(cases) ? cases : []) {
    const raw = tc?.rawFields || {};
    let execType = pick(raw, config.executionTypeFieldId, FIELD_EXECUTION_TYPE);
    if (!execType && typeof isAutomated === 'function') execType = isAutomated(tc) ? 'Automatizada' : 'Manual';
    const created = tc?.created || raw.created || '';
    rows.push([
      tc?.key || '',
      tc?.summary || raw.summary || '',
      tc?.status || fieldText(raw.status),
      tc?.folderId ? (folderPathOf ? folderPathOf(tc.folderId) || '' : String(tc.folderId)) : 'Sin carpeta',
      execType,
      pick(raw, config.testLevelFieldId, FIELD_TEST_LEVEL),
      pick(raw, config.testTypeFieldId, FIELD_TEST_TYPE),
      fieldText(raw.priority),
      Array.isArray(raw.labels) ? raw.labels.join(', ') : fieldText(raw.labels),
      fieldText(raw.reporter),
      fieldText(raw.assignee),
      created ? String(created).slice(0, 10) : '',
      ...(details ? caseDetailCells(details.get(String(tc?.id))) : [])
    ]);
  }
  return rows;
}

/**
 * Text safe to open in a spreadsheet: a cell that starts with = + - @ (or tab/CR) would run as a
 * formula when opened ("CSV injection"); it is prefixed with an apostrophe.
 */
export function safeCell(value) {
  const s = String(value ?? '');
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** CSV with BOM (so Excel reads accents), comma separated, every cell quoted. */
export function toCsv(rows) {
  const body = rows.map(r => r.map(c => `"${safeCell(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  return `﻿${body}`;
}

// ── .xlsx ───────────────────────────────────────────────────────────────────────────────

const xmlEscape = (s) => String(s)
  // Characters XML 1.0 does not allow (control characters) are dropped.
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Excel column name of a 0-based index: 0 → A, 26 → AA. */
export function columnName(index) {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    name = String.fromCharCode(65 + r) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/** The worksheet XML: every cell as inline text, the header row bold and frozen. */
function sheetXml(rows) {
  const widths = (rows[0] || []).map((_, c) => Math.min(60, Math.max(10, ...rows.slice(0, 200).map(r => String(r[c] ?? '').length + 2))));
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const data = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) =>
    `<c r="${columnName(ci)}${ri + 1}" t="inlineStr"${ri === 0 ? ' s="1"' : (String(c ?? '').includes('\n') ? ' s="2"' : '')}><is><t xml:space="preserve">${xmlEscape(c ?? '')}</t></is></c>`).join('')}</row>`).join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `<cols>${cols}</cols><sheetData>${data}</sheetData>` +
    (rows.length > 1 && rows[0].length ? `<autoFilter ref="A1:${columnName(rows[0].length - 1)}${rows.length}"/>` : '') +
    '</worksheet>';
}

/** The files inside the .xlsx. */
export function xlsxParts(rows, sheetName = 'Casos') {
  const name = xmlEscape(String(sheetName).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Casos');
  return [
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets>${rows.length > 1 && rows[0].length ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${name.replace(/'/g, "''")}'!$A$1:$${columnName(rows[0].length - 1)}$${rows.length}</definedName></definedNames>` : ''}</workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf fontId="0"/><xf fontId="1" applyFont="1"/><xf fontId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', sheetXml(rows)]
  ];
}

// CRC-32 (the checksum every zip entry carries).
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/** A zip (no compression) of [name, text] files. Returns the bytes. */
export function zipStored(files) {
  const enc = new TextEncoder();
  const entries = files.map(([name, text]) => ({ name: enc.encode(name), data: enc.encode(text) }));
  const localSize = entries.reduce((n, e) => n + 30 + e.name.length + e.data.length, 0);
  const centralSize = entries.reduce((n, e) => n + 46 + e.name.length, 0);
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  let p = 0;
  const offsets = [];
  for (const e of entries) {
    e.crc = crc32(e.data);
    offsets.push(p);
    view.setUint32(p, 0x04034b50, true); view.setUint16(p + 4, 20, true); view.setUint16(p + 6, 0x0800, true); // UTF-8 names
    view.setUint16(p + 8, 0, true); view.setUint32(p + 10, 0, true); view.setUint32(p + 14, e.crc, true);
    view.setUint32(p + 18, e.data.length, true); view.setUint32(p + 22, e.data.length, true);
    view.setUint16(p + 26, e.name.length, true); view.setUint16(p + 28, 0, true);
    out.set(e.name, p + 30); out.set(e.data, p + 30 + e.name.length);
    p += 30 + e.name.length + e.data.length;
  }
  const centralStart = p;
  entries.forEach((e, i) => {
    view.setUint32(p, 0x02014b50, true); view.setUint16(p + 4, 20, true); view.setUint16(p + 6, 20, true);
    view.setUint16(p + 8, 0x0800, true); view.setUint16(p + 10, 0, true); view.setUint32(p + 12, 0, true);
    view.setUint32(p + 16, e.crc, true); view.setUint32(p + 20, e.data.length, true); view.setUint32(p + 24, e.data.length, true);
    view.setUint16(p + 28, e.name.length, true); view.setUint16(p + 30, 0, true); view.setUint16(p + 32, 0, true);
    view.setUint16(p + 34, 0, true); view.setUint16(p + 36, 0, true); view.setUint32(p + 38, 0, true);
    view.setUint32(p + 42, offsets[i], true);
    out.set(e.name, p + 46);
    p += 46 + e.name.length;
  });
  view.setUint32(p, 0x06054b50, true); view.setUint16(p + 8, entries.length, true); view.setUint16(p + 10, entries.length, true);
  view.setUint32(p + 12, p - centralStart, true); view.setUint32(p + 16, centralStart, true);
  return out;
}

/** The .xlsx bytes of a table. */
export function toXlsx(rows, sheetName) {
  // Cells are written as inline TEXT, never as formulas, so no formula guard is needed here.
  return zipStored(xlsxParts(rows, sheetName));
}

/** Saves a file in the browser (works inside the Forge iframe, as the other exports). */
export function downloadFile(content, fileName, mime) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * v7.2.0 — the cases of one or more folders, for "Exportar › Carpetas".
 *
 * @param {Object[]} cases - Every case of the project (already loaded: no Jira calls).
 * @param {Object[]} folders - [{ id, parentId }] of the project.
 * @param {Object} opts
 * @param {Array<string>} opts.folderIds - Folders picked by the person.
 * @param {boolean} [opts.includeSubfolders=true] - Also the cases of every subfolder.
 * @param {boolean} [opts.includeNoFolder=false] - Also the cases with no folder (or whose folder
 *        was deleted), i.e. what "Sin carpeta" shows.
 * @returns {Object[]} cases in the order received, each one once.
 */
export function casesInFolders(cases, folders, { folderIds = [], includeSubfolders = true, includeNoFolder = false } = {}) {
  const list = Array.isArray(cases) ? cases : [];
  const all = Array.isArray(folders) ? folders : [];
  const existing = new Set(all.map(f => String(f.id)));
  // Children of each folder, built once so a deep tree is walked in one pass per picked folder.
  const children = new Map();
  for (const f of all) {
    const parent = f.parentId == null ? null : String(f.parentId);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(String(f.id));
  }
  const wanted = new Set();
  const stack = folderIds.map(String);
  while (stack.length) {
    const id = stack.pop();
    if (wanted.has(id)) continue;
    wanted.add(id);
    if (includeSubfolders) stack.push(...(children.get(id) || []));
  }
  return list.filter(tc => {
    const id = tc?.folderId ? String(tc.folderId) : '';
    if (!id || !existing.has(id)) return includeNoFolder;
    return wanted.has(id);
  });
}
