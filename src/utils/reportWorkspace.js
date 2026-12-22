/**
 * reportWorkspace.js — the findings report as a WORKSPACE (Test Pulse 6.0.0).
 *
 * The findings report keeps living in Confluence, built on the team's template "Template de
 * Hallazgos de QA Estático para Documentación Funcional" (space CU2). This module lets Test Pulse:
 *
 *   readReportWorkspace(storage)       → the findings with their attention status, response and
 *                                        "ajuste requerido", plus the general data and the closing
 *                                        lines, for the editable table of Test Pulse;
 *   applyReportChanges(storage, ch)    → writes ONLY what the person changed (status / response /
 *                                        adjustment of each finding, new manual findings, the
 *                                        executive summary, the questions by role and the closing
 *                                        lines). Everything else of the page is kept as it is;
 *   fillTemplate(template, meta)       → a NEW report from the template: section 1 filled in and
 *                                        the example rows ([H-001]…) removed;
 *   completeWithTemplate(old, tpl, m)  → turns a minimal report that AREX created before 6.0 into
 *                                        the full template, keeping its two findings tables.
 *
 * Statuses are those of the template: Pendiente / En revisión (open) and Aclarado / Ajustado
 * (attended). Older words ("Abierto", "Cerrado", "Resuelto"…) are still understood.
 *
 * Plain strings in, plain strings out (Confluence "storage" format). No imports, no network:
 * tests/reportWorkspace.test.js tests it with `node --test`.
 */

export const REPORT_STATUSES = ['Pendiente', 'En revisión', 'Aclarado', 'Ajustado'];
export const ADJUST_VALUES = ['Sí', 'No'];
export const IMPACTS = ['Crítico', 'Alto', 'Medio', 'Bajo'];
export const FINDING_TYPES = ['Ambigüedad', 'Contradicción', 'Vacío de información', 'Sugerencia'];
// Who must clarify (column "Responsable de aclaración" of the template). Free text is allowed too.
export const OWNERS = ['PO', 'Funcional', 'Técnico', 'Calidad', 'BA', 'Autor del documento'];

const CLOSED = /\b(cerrad[oa]s?|corregid[oa]s?|resuelt[oa]s?|atendid[oa]s?|solucionad[oa]s?|aclarad[oa]s?|ajustad[oa]s?|closed|done|fixed)\b/;
// Marker of the minimal page AREX created before 6.0 (see confluenceReportWriter.newReportStorage).
const MINIMAL_MARKER = 'Reporte generado y actualizado por Test Pulse';

// v7.1.2: Confluence storage may write accented letters as HTML entities ("Descripci&oacute;n").
// Without decoding them, headers such as "Descripción del hallazgo" and labels such as "Versión"
// were not recognized, so AREX left those cells empty.
const ACCENT_ENTITIES = {
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', Uuml: 'Ü',
  iquest: '¿', iexcl: '¡', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', ndash: '–', mdash: '—', hellip: '…'
};
const decode = (s) => String(s || '')
  .replace(/&([A-Za-z]+);/g, (whole, name) => ACCENT_ENTITIES[name] ?? whole)
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
/** Regex source of a label where every accented letter also matches its entity forms. */
const ENTITY_OF = Object.fromEntries(Object.entries(ACCENT_ENTITIES).map(([name, ch]) => [ch, name]));
const flexLabel = (label) => [...String(label)].map(ch => {
  const safe = ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return ENTITY_OF[ch] ? `(?:${safe}|&${ENTITY_OF[ch]};|&#${ch.codePointAt(0)};)` : safe;
}).join('');
const cellText = (html) => decode(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>\s*<p\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const idKey = (id) => norm(id).replace(/[^a-z0-9]/g, '');
/** Multi-line text as Confluence paragraphs. */
const paras = (value) => String(value ?? '').split(/\n+/).map(l => l.trim()).filter(Boolean).map(l => `<p>${esc(l)}</p>`).join('') || '<p></p>';

/** Is this status an attended one (Aclarado / Ajustado / Cerrado…)? */
export const isClosedStatus = (status) => CLOSED.test(norm(status));

// ── tables ────────────────────────────────────────────────────────────────────────────────

/** Every <table> of the page with its position. */
const tablesOf = (html) => [...String(html).matchAll(/<table\b[\s\S]*?<\/table>/gi)].map(m => ({ html: m[0], start: m.index, end: m.index + m[0].length }));
/** Rows of a table: [{ html, cells: [{ tag, attrs, inner }] }]. */
const rowsOf = (table) => (table.match(/<tr\b[\s\S]*?<\/tr>/gi) || []).map(tr => ({
  html: tr,
  cells: [...tr.matchAll(/<t([hd])\b([^>]*)>([\s\S]*?)<\/t\1>/gi)].map(m => ({ tag: m[1], attrs: m[2], inner: m[3] }))
}));

const COLS = {
  id: (h) => h === 'id' || h.startsWith('id ') || h === '#',
  type: (h) => h.includes('tipo'),
  section: (h) => h.includes('seccion') || h.includes('referencia'),
  description: (h) => h.includes('descripcion') || h === 'hallazgo',
  impact: (h) => h.includes('impacto') || h.includes('severidad'),
  recommendation: (h) => h.includes('sugerencia') || h.includes('recomendacion'),
  owner: (h) => h.includes('responsable'),
  status: (h) => /\b(estado|estatus|status)\b/.test(h),
  response: (h) => h.includes('respuesta'),
  adjust: (h) => h.includes('ajuste')
};
/** { field: columnIndex } of a header row. */
function columnsOf(headCells) {
  const out = {};
  headCells.map(c => norm(cellText(c.inner))).forEach((h, i) => {
    for (const [field, test] of Object.entries(COLS)) {
      if (out[field] === undefined && test(h)) { out[field] = i; break; }
    }
  });
  return out;
}
/** 'detail' (section 5), 'attention' (section 9) or null. */
function kindOf(table) {
  const head = rowsOf(table)[0];
  if (!head) return null;
  const c = columnsOf(head.cells);
  if (c.id === undefined) return null;
  const detail = c.type !== undefined || c.description !== undefined || c.impact !== undefined;
  if (detail) return 'detail';
  if (c.status !== undefined) return 'attention';
  return null;
}
/** Example rows of the template: every cell is a "[placeholder]" (e.g. "[H-001]"). */
const isPlaceholderRow = (row) => row.cells.length > 0 && /^\[[^\]]*\]$/.test(cellText(row.cells[0].inner));

/** Finds the first detail and attention tables. */
function findTables(html) {
  const out = { detail: null, attention: null };
  for (const t of tablesOf(html)) {
    const k = kindOf(t.html);
    if (k && !out[k]) out[k] = t;
  }
  return out;
}

/** A row rebuilt with some cells replaced ({ index: plainText }). */
function rowWith(row, values) {
  const cells = row.cells.map((c, i) => (i in values ? `<t${c.tag}${c.attrs}>${paras(values[i])}</t${c.tag}>` : `<t${c.tag}${c.attrs}>${c.inner}</t${c.tag}>`));
  const open = (row.html.match(/^<tr\b[^>]*>/i) || ['<tr>'])[0];
  return `${open}${cells.join('')}</tr>`;
}
/** A new row with as many cells as the header ({ index: plainText }). */
const newRow = (width, values) => `<tr>${Array.from({ length: width }, (_, i) => `<td>${paras(values[i] ?? '')}</td>`).join('')}</tr>`;

/** Replaces the rows of a table body (keeps the <table> attributes / colgroup). */
function withRows(table, rowsHtml) {
  if (/<tbody\b[^>]*>[\s\S]*<\/tbody>/i.test(table)) return table.replace(/(<tbody\b[^>]*>)[\s\S]*(<\/tbody>)/i, `$1${rowsHtml}$2`);
  return table.replace(/(<table\b[^>]*>)[\s\S]*(<\/table>)/i, `$1<tbody>${rowsHtml}</tbody>$2`);
}

// ── labelled lines ("Documento analizado: …", "Conclusión de QA: …") ──────────────────────

/** Regex of "<strong>Label:</strong> value" up to the end of its paragraph / list item. */
const labelRx = (label) => new RegExp(`(<strong>\\s*${flexLabel(label)}\\s*:?\\s*</strong>\\s*:?)([\\s\\S]*?)(</p>|</li>)`, 'i');

/** Value of a labelled line, or ''. */
function labeled(html, label) {
  const m = String(html).match(labelRx(label));
  if (!m) return '';
  const v = cellText(m[2]);
  return /^\[[^\]]*\]$/.test(v) ? '' : v;
}
/** Sets a labelled line; returns { html, found }. The value may be a link ({ text, url }). */
function setLabeled(html, label, value) {
  const rx = labelRx(label);
  if (!rx.test(html)) return { html, found: false };
  const v = value && typeof value === 'object' ? `<a href="${esc(value.url)}">${esc(value.text || value.url)}</a>` : esc(value);
  return { html: html.replace(rx, (_, a, __, c) => `${a} ${v}${c}`), found: true };
}

const GENERAL = [
  ['documentType', 'Documento analizado'], ['documentName', 'Nombre del documento'], ['version', 'Versión'],
  ['initiative', 'Proyecto / Iniciativa'], ['area', 'Área solicitante'], ['analyst', 'Analista QA'],
  ['date', 'Fecha del análisis'], ['source', 'Fuente del documento'], ['result', 'Resultado general']
];

// ── sections (by heading) ─────────────────────────────────────────────────────────────────

// Sections 4 and 7 written by Test Pulse carry this note; only those (or empty / "[placeholder]"
// ones) are rewritten, so text the team wrote by hand in an existing report is never lost.
const GEN_NOTE = 'Generado por Test Pulse con el estado de los hallazgos; se actualiza cada vez que se guarda.';
const genBody = (inner) => `${inner}<p><em>${esc(GEN_NOTE)}</em></p>`;
/** Body text of a section ('' when missing), to decide whether Test Pulse may rewrite it. */
function sectionText(html, headingRx) {
  const heads = [...String(html).matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)];
  const i = heads.findIndex(m => headingRx.test(norm(cellText(m[2]))));
  if (i < 0) return null;
  const level = Number(heads[i][1]);
  const next = heads.slice(i + 1).find(m => Number(m[1]) <= level);
  return cellText(html.slice(heads[i].index + heads[i][0].length, next ? next.index : html.length));
}
const mayRewrite = (text) => text !== null && (!text.trim() || /^\[/.test(text.trim()) || text.includes(GEN_NOTE));

/** Replaces the body of the section whose heading matches `headingRx` (up to the next heading of
 *  the same or a higher level). Returns { html, found }. */
function setSection(html, headingRx, bodyHtml) {
  const heads = [...String(html).matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)];
  const i = heads.findIndex(m => headingRx.test(norm(cellText(m[2]))));
  if (i < 0) return { html, found: false };
  const level = Number(heads[i][1]);
  const from = heads[i].index + heads[i][0].length;
  const next = heads.slice(i + 1).find(m => Number(m[1]) <= level);
  const to = next ? next.index : html.length;
  return { html: html.slice(0, from) + bodyHtml + html.slice(to), found: true };
}

// ── reading ───────────────────────────────────────────────────────────────────────────────

/**
 * The report as Test Pulse's workspace shows it.
 * @returns {{ recognized, minimal, general, findings: Array, conclusion, nextAction, hasAttention }}
 */
export function readReportWorkspace(storage) {
  const html = String(storage || '');
  const { detail, attention } = findTables(html);
  const general = Object.fromEntries(GENERAL.map(([k, label]) => [k, labeled(html, label)]));
  const att = new Map();
  // v7.1.1: section 9 rows in order (id as written + its data), to pair by position a finding
  // whose section 5 ID does not appear in section 9 (see below).
  const attOrdered = [];
  if (attention) {
    const rows = rowsOf(attention.html);
    const c = columnsOf(rows[0].cells);
    for (const r of rows.slice(1)) {
      if (isPlaceholderRow(r)) continue;
      const id = cellText(r.cells[c.id]?.inner);
      if (!id) continue;
      const data = {
        id,
        status: c.status !== undefined ? cellText(r.cells[c.status]?.inner) : '',
        response: c.response !== undefined ? cellText(r.cells[c.response]?.inner) : '',
        adjust: c.adjust !== undefined ? cellText(r.cells[c.adjust]?.inner) : ''
      };
      att.set(idKey(id), data);
      attOrdered.push(data);
    }
  }
  const findings = [];
  if (detail) {
    const rows = rowsOf(detail.html);
    const c = columnsOf(rows[0].cells);
    const get = (r, f) => (c[f] === undefined ? '' : cellText(r.cells[c[f]]?.inner));
    const detailRows = rows.slice(1).filter(r => !isPlaceholderRow(r) && (get(r, 'id') || get(r, 'description')));
    const detailKeys = new Set(detailRows.map(r => idKey(get(r, 'id'))).filter(Boolean));
    detailRows.forEach((r, index) => {
      const detailId = get(r, 'id');
      // Section 9 row of this finding: by ID, or else the row in the SAME position when its ID
      // belongs to no finding of section 5 (section 5 sometimes holds a label such as
      // "BRD / Functional Spect" in the ID column while section 9 says "H001"). In that case the
      // finding takes the section 9 ID, so saving its status updates that row instead of adding
      // a new one.
      let a = att.get(idKey(detailId));
      if (!a && attOrdered[index] && !detailKeys.has(idKey(attOrdered[index].id))) a = attOrdered[index];
      const id = a ? a.id : detailId;
      // v8.20.0: the attention status comes ONLY from section 9; a finding with no row there is
      // pending (an "Estado" column of the detail table is not read).
      const data = a || { status: '', response: '', adjust: '' };
      findings.push({
        id, detailId, type: get(r, 'type'), section: get(r, 'section'), description: get(r, 'description'),
        impact: get(r, 'impact'), recommendation: get(r, 'recommendation'), owner: get(r, 'owner'),
        status: data.status || 'Pendiente', response: data.response, adjust: data.adjust,
        closed: isClosedStatus(data.status), arex: /^ax\d+$/.test(idKey(id)), inAttention: Boolean(a)
      });
    });
  }
  return {
    recognized: Boolean(detail),
    minimal: html.includes(MINIMAL_MARKER) && !/objetivo del reporte/i.test(cellText(html)),
    hasAttention: Boolean(attention),
    general,
    findings,
    conclusion: labeled(html, 'Conclusión de QA'),
    nextAction: labeled(html, 'Siguiente acción esperada')
  };
}

// ── summaries written into the report ─────────────────────────────────────────────────────

/** Section 4 "Resumen ejecutivo de hallazgos", computed from the findings. */
export function executiveSummary(findings) {
  const list = Array.isArray(findings) ? findings : [];
  if (!list.length) return 'No se registraron hallazgos en el análisis.';
  const count = (key) => list.reduce((acc, f) => { const k = f[key] || 'Sin clasificar'; acc[k] = (acc[k] || 0) + 1; return acc; }, {});
  const phrase = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(', ');
  const open = list.filter(f => !f.closed);
  const serious = open.filter(f => /^(critico|alto)/.test(norm(f.impact))).length;
  return `Se identificaron ${list.length} hallazgo${list.length === 1 ? '' : 's'} (${phrase(count('type'))}). ` +
    `Por impacto: ${phrase(count('impact'))}. ` +
    (open.length ? `${open.length === 1 ? 'Queda' : 'Quedan'} ${open.length} por atender${serious ? `, ${serious} de impacto crítico o alto` : ''}.` : 'Todos los hallazgos están atendidos.');
}

/** Section 7 "Preguntas abiertas para definición": the open findings grouped by who must answer. */
export function questionsByRole(findings) {
  const groups = new Map();
  for (const f of (Array.isArray(findings) ? findings : []).filter(x => !x.closed)) {
    const role = (f.owner || 'Sin responsable').trim();
    if (!groups.has(role)) groups.set(role, []);
    groups.get(role).push(`${f.id ? `${f.id}: ` : ''}${f.recommendation || f.description}`);
  }
  return [...groups.entries()].map(([role, items]) => ({ role, items }));
}
const questionsHtml = (findings) => {
  const groups = questionsByRole(findings);
  if (!groups.length) return '<p>Sin preguntas abiertas: todos los hallazgos están atendidos.</p>';
  return groups.map(g => `<p><strong>${esc(g.role)}</strong></p><ul>${g.items.map(i => `<li><p>${esc(i)}</p></li>`).join('')}</ul>`).join('');
};

// ── writing ───────────────────────────────────────────────────────────────────────────────

/** Next manual id: "H-001" style of the template (after the highest H-NNN of the report). */
function nextManualId(findings) {
  const max = findings.reduce((m, f) => { const n = /^h\d+$/.test(idKey(f.id)) ? Number(idKey(f.id).slice(1)) : 0; return Math.max(m, n); }, 0);
  return (offset) => `H-${String(max + offset).padStart(3, '0')}`;
}

/**
 * Writes the person's changes into the report.
 *
 * @param {string} storage - Current page body (read just before writing, so changes made in
 *        Confluence meanwhile are kept: only the cells the person changed are replaced).
 * @param {Object} changes
 *   rows:  [{ id, status?, response?, adjust? }] — attention data of existing findings
 *   add:   [{ type, section, description, impact, recommendation, owner }] — new manual findings
 *   close: { conclusion, nextAction, result } — section 10 and "Resultado general"
 *   summaries: true → rewrite section 4 (executive summary) and 7 (questions by role)
 * @returns {{ value: string, added: string[], changed: number }}
 */
export function applyReportChanges(storage, changes = {}) {
  let html = String(storage || '');
  const before = readReportWorkspace(html);
  const rowChanges = new Map((Array.isArray(changes.rows) ? changes.rows : []).filter(r => r && r.id).map(r => [idKey(r.id), r]));
  const nextId = nextManualId(before.findings);
  const added = (Array.isArray(changes.add) ? changes.add : []).filter(a => a && String(a.description || '').trim()).slice(0, 50)
    .map((a, i) => ({ ...a, id: nextId(i + 1) }));
  let changed = 0;

  // Detail table (section 5): new manual findings at the end.
  let { detail } = findTables(html);
  if (added.length) {
    if (!detail) {
      html += '<h1>5. Detalle de hallazgos</h1><table><tbody><tr><th><p>ID</p></th><th><p>Tipo de hallazgo</p></th><th><p>Sección / referencia</p></th><th><p>Descripción del hallazgo</p></th><th><p>Impacto</p></th><th><p>Sugerencia de QA</p></th><th><p>Responsable de aclaración</p></th></tr></tbody></table>';
      detail = findTables(html).detail;
    }
    const rows = rowsOf(detail.html);
    const c = columnsOf(rows[0].cells);
    const width = rows[0].cells.length;
    const kept = rows.filter(r => !isPlaceholderRow(r)).map(r => r.html);
    const extra = added.map(a => newRow(width, { [c.id]: a.id, [c.type]: a.type, [c.section]: a.section, [c.description]: a.description, [c.impact]: a.impact, [c.recommendation]: a.recommendation, [c.owner]: a.owner }));
    const table = withRows(detail.html, [...kept, ...extra].join(''));
    html = html.slice(0, detail.start) + table + html.slice(detail.end);
    changed += added.length;
  }

  // Attention table (section 9): one row per finding; changed cells replaced, missing rows added.
  const all = [...before.findings, ...added.map(a => ({ id: a.id, status: a.status || 'Pendiente', response: '', adjust: a.adjust || 'Sí', inAttention: false }))];
  let { attention } = findTables(html);
  if (!attention && (rowChanges.size || all.length)) {
    html += '<h1>9. Estado de atención de hallazgos</h1><table><tbody><tr><th><p>ID</p></th><th><p>Estado</p></th><th><p>Respuesta funcional</p></th><th><p>Ajuste requerido en documento</p></th></tr></tbody></table>';
    attention = findTables(html).attention;
  }
  if (attention) {
    const rows = rowsOf(attention.html);
    const c = columnsOf(rows[0].cells);
    const width = rows[0].cells.length;
    const seen = new Set();
    const out = [rows[0].html];
    for (const r of rows.slice(1)) {
      if (isPlaceholderRow(r)) continue;
      const key = idKey(cellText(r.cells[c.id]?.inner));
      seen.add(key);
      const ch = rowChanges.get(key);
      if (!ch) { out.push(r.html); continue; }
      const values = {};
      if (ch.status !== undefined && c.status !== undefined) values[c.status] = ch.status;
      if (ch.response !== undefined && c.response !== undefined) values[c.response] = ch.response;
      if (ch.adjust !== undefined && c.adjust !== undefined) values[c.adjust] = ch.adjust;
      out.push(rowWith(r, values));
      changed++;
    }
    for (const f of all) {
      const key = idKey(f.id);
      if (!key || seen.has(key)) continue;
      const ch = rowChanges.get(key) || {};
      out.push(newRow(width, { [c.id]: f.id, [c.status]: ch.status ?? f.status ?? 'Pendiente', [c.response]: ch.response ?? f.response ?? '', [c.adjust]: ch.adjust ?? f.adjust ?? '' }));
      if (rowChanges.has(key)) changed++;
    }
    attention = findTables(html).attention;
    html = html.slice(0, attention.start) + withRows(attention.html, out.join('')) + html.slice(attention.end);
  }

  // Sections 4 and 7, from the findings as they are AFTER the changes.
  if (changes.summaries) {
    const now = readReportWorkspace(html).findings;
    if (mayRewrite(sectionText(html, /resumen ejecutivo/))) html = setSection(html, /resumen ejecutivo/, genBody(`<p>${esc(executiveSummary(now))}</p>`)).html;
    if (mayRewrite(sectionText(html, /preguntas abiertas/))) html = setSection(html, /preguntas abiertas/, genBody(questionsHtml(now))).html;
  }

  // Section 10 and "Resultado general".
  if (changes.close) {
    const close = changes.close;
    let lines = '';
    for (const [label, value] of [['Conclusión de QA', close.conclusion], ['Siguiente acción esperada', close.nextAction]]) {
      if (value === undefined) continue;
      const r = setLabeled(html, label, value);
      if (r.found) html = r.html; else lines += `<p><strong>${esc(label)}:</strong> ${esc(value)}</p>`;
    }
    if (lines) html += `<h1>10. Cierre del análisis</h1>${lines}`;
    if (close.result) html = setLabeled(html, 'Resultado general', close.result).html;
    changed++;
  }
  return { value: html, added: added.map(a => a.id), changed };
}

/**
 * A NEW report from the template: section 1 filled in, example rows removed.
 * @param {Object} meta { documentType, documentName, version, initiative, area, analyst, date, sourceUrl }
 */
export function fillTemplate(template, meta = {}) {
  let html = String(template || '') || DEFAULT_TEMPLATE;
  const set = (label, value) => { if (value) html = setLabeled(html, label, value).html; };
  set('Documento analizado', meta.documentType);
  set('Nombre del documento', meta.documentName);
  set('Versión', meta.version);
  set('Proyecto / Iniciativa', meta.initiative);
  set('Área solicitante', meta.area);
  set('Analista QA', meta.analyst);
  set('Fecha del análisis', meta.date);
  if (meta.sourceUrl) set('Fuente del documento', { text: meta.documentName || meta.sourceUrl, url: meta.sourceUrl });
  set('Resultado general', meta.result || 'EN ANÁLISIS');
  // Sections 4 and 7 of a NEW report are Test Pulse's (the template only has examples there).
  html = setSection(html, /resumen ejecutivo/, genBody(`<p>${esc(executiveSummary([]))}</p>`)).html;
  html = setSection(html, /preguntas abiertas/, genBody(questionsHtml([]))).html;
  // Example rows ("[H-001] | [Ambigüedad / …]") of both tables go away.
  for (const t of tablesOf(html).reverse()) {
    if (!kindOf(t.html)) continue;
    const rows = rowsOf(t.html);
    const kept = rows.filter((r, i) => i === 0 || !isPlaceholderRow(r)).map(r => r.html).join('');
    html = html.slice(0, t.start) + withRows(t.html, kept) + html.slice(t.end);
  }
  return html;
}

/**
 * Turns a minimal AREX report (pre-6.0) into the full template, keeping its findings tables and
 * the general data it had. Returns null when the page is not such a minimal report (reports the
 * team built themselves are never rewritten).
 */
export function completeWithTemplate(oldStorage, template, meta = {}) {
  const old = String(oldStorage || '');
  const ws = readReportWorkspace(old);
  if (!ws.minimal) return null;
  const g = ws.general;
  let html = fillTemplate(template, {
    documentType: meta.documentType || g.documentType, documentName: meta.documentName || g.documentName,
    version: meta.version || g.version, initiative: meta.initiative || g.initiative, area: meta.area,
    analyst: meta.analyst, date: meta.date || g.date, sourceUrl: meta.sourceUrl, result: g.result || 'EN ANÁLISIS'
  });
  const from = findTables(old);
  for (const kind of ['detail', 'attention']) {
    const target = findTables(html)[kind];
    if (target && from[kind]) html = html.slice(0, target.start) + from[kind].html + html.slice(target.end);
    else if (from[kind]) html += from[kind].html;
  }
  return applyReportChanges(html, { summaries: true }).value;
}

/**
 * Built-in copy of the CU2 template, used when the template page configured in Configuración ›
 * AREX 5.0 cannot be read (permissions, live document not served by the API…). Same sections,
 * labels and tables, without the example content of sections 7 and 11.
 */
export const DEFAULT_TEMPLATE = [
  '<p>Este reporte documenta los hallazgos del análisis estático de documentación funcional (ERF, ERT, BRD, Functional Spec): ambigüedades, contradicciones, vacíos de información y sugerencias de mejora antes de que el documento pase a diseño, desarrollo o ejecución de pruebas.</p>',
  '<h1>1. Datos generales del análisis</h1><ul>',
  ...['Documento analizado', 'Nombre del documento', 'Versión', 'Proyecto / Iniciativa', 'Área solicitante', 'Analista QA', 'Fecha del análisis', 'Fuente del documento', 'Resultado general']
    .map(l => `<li><p><strong>${l}:</strong> [${l}]</p></li>`),
  '</ul>',
  '<h1>2. Objetivo del reporte</h1><p>Registrar hallazgos detectados durante la revisión estática de documentación funcional para solicitar aclaraciones, correcciones o mejoras antes de continuar con etapas posteriores del ciclo de vida.</p>',
  '<h1>3. Alcance de la revisión</h1><ul><li><p>Ambigüedades de redacción</p></li><li><p>Contradicciones entre secciones o documentos</p></li><li><p>Información incompleta o faltante (incluido el User Journey)</p></li><li><p>Reglas de negocio no definidas con precisión</p></li><li><p>Criterios de aceptación poco verificables</p></li><li><p>Dependencias no especificadas</p></li><li><p>Sugerencias de mejora para claridad, trazabilidad o testabilidad</p></li></ul>',
  '<h1>4. Resumen ejecutivo de hallazgos</h1><p>[Resumen]</p>',
  '<h1>5. Detalle de hallazgos</h1><table><tbody><tr><th><p>ID</p></th><th><p>Tipo de hallazgo</p></th><th><p>Sección / referencia</p></th><th><p>Descripción del hallazgo</p></th><th><p>Impacto</p></th><th><p>Sugerencia de QA</p></th><th><p>Responsable de aclaración</p></th></tr></tbody></table>',
  '<h1>6. Criterios para clasificar hallazgos</h1><p><strong>Ambigüedad:</strong> la redacción permite múltiples interpretaciones o no define con claridad el comportamiento esperado.</p><p><strong>Contradicción:</strong> dos secciones o documentos indican reglas, flujos o condiciones incompatibles entre sí.</p><p><strong>Sugerencia:</strong> el contenido podría mejorar en claridad, trazabilidad o capacidad de prueba sin implicar un error explícito.</p><p><strong>Vacío de información:</strong> faltan datos esenciales para comprender o validar el requerimiento.</p>',
  '<h1>7. Preguntas abiertas para definición</h1><p>[Preguntas por rol]</p>',
  '<h1>8. Riesgos identificados si no se atienden los hallazgos</h1><ul><li><p>Riesgo de interpretación distinta entre negocio, desarrollo y QA</p></li><li><p>Riesgo de defectos funcionales por reglas incompletas</p></li><li><p>Riesgo de retrabajo en diseño, desarrollo o pruebas</p></li><li><p>Riesgo de criterios de aceptación no verificables</p></li></ul>',
  '<h1>9. Estado de atención de hallazgos</h1><table><tbody><tr><th><p>ID</p></th><th><p>Estado</p></th><th><p>Respuesta funcional</p></th><th><p>Ajuste requerido en documento</p></th></tr></tbody></table>',
  '<h1>10. Cierre del análisis</h1><p><strong>Conclusión de QA:</strong> [Conclusión]</p><p><strong>Siguiente acción esperada:</strong> [Siguiente acción]</p>',
  '<h1>11. Anexo sugerido</h1><ul><li><p>Ligas al ERF, ERT, BRD o Functional Spec revisado</p></li><li><p>Control de cambios de la versión observada</p></li><li><p>Evidencia de comentarios realizados en sesión o herramienta colaborativa</p></li></ul>'
].join('');
