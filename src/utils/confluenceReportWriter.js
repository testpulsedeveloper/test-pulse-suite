/**
 * confluenceReportWriter.js — writes AREX 5.0 findings into a Confluence findings report (v5.12.0).
 *
 * The report keeps living in Confluence. This module only rewrites the TWO tables Test Pulse reads:
 *   - detail ("ID | Tipo de hallazgo | Sección | Descripción | Impacto | Recomendación | Responsable")
 *   - "Estado de atención de hallazgos" ("ID | Estado | Respuesta funcional | Ajuste requerido…")
 * and nothing else of the page. What people wrote by hand is kept:
 *   - rows whose ID is not an AREX finding (manual findings) stay as they are;
 *   - in the attention table, the "Respuesta funcional" (and any other column) typed in Confluence
 *     is kept, and a status already written by the team that closes the finding ("Aclarado",
 *     "Cerrado"…) wins over AREX's "Abierto".
 * AREX findings use their own IDs (AX-01, AX-02…) so they never collide with the team's (H-01…).
 * If the page has no such tables, both are added at the end of the page.
 *
 * No imports and no network: unit tested with `node --test` (tests/confluenceReportWriter.test.js).
 */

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
const cellText = (html) => decode(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const idKey = (id) => norm(id).replace(/[^a-z0-9]/g, '');
const CLOSED = /\b(cerrad[oa]s?|corregid[oa]s?|resuelt[oa]s?|atendid[oa]s?|solucionad[oa]s?|aclarad[oa]s?|ajustad[oa]s?|closed|done|fixed)\b/;
// v6.0.0: statuses of the CU2 template ("Pendiente / En revisión / Aclarado / Ajustado"). AREX
// writes "Pendiente" for an open finding and "Ajustado" when the document was corrected; a status
// the TEAM typed ("En revisión", "Aclarado"…) is never overwritten by AREX's "Pendiente".
const AREX_OPEN = 'Pendiente';
const AREX_FIXED = 'Ajustado';
const TEAM_KEEPS = /\b(en revision|revision|cerrad[oa]s?|corregid[oa]s?|resuelt[oa]s?|atendid[oa]s?|solucionad[oa]s?|aclarad[oa]s?|ajustad[oa]s?|closed|done|fixed)\b/;

/** "H-07" (AREX internal id) → "AX-07" (id written in Confluence). */
export const arexReportId = (id) => `AX-${String(id || '').replace(/\D/g, '').padStart(2, '0')}`;

/** Rows (raw cell HTML) of a table: [{ html, cells: [cellHtml] }]. */
const rowsOf = (table) => (table.match(/<tr\b[\s\S]*?<\/tr>/gi) || []).map(tr => ({ html: tr, cells: [...tr.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(m => m[1]) }));

/** Which kind of report table this is: 'detail', 'attention' or null (same rules as the reader). */
function kindOfTable(table) {
  const head = (rowsOf(table)[0]?.cells || []).map(c => norm(cellText(c)));
  const has = (test) => head.some(test);
  const id = has(h => h === 'id' || h.startsWith('id ') || h === '#');
  const status = has(h => /\b(estado|estatus|status)\b/.test(h));
  const detailCols = has(h => h.includes('tipo')) || has(h => h.includes('descripcion')) || has(h => h.includes('impacto') || h.includes('severidad'));
  if (id && detailCols) return 'detail';
  if (id && status && !detailCols) return 'attention';
  return null;
}

const DETAIL_HEAD = ['ID', 'Tipo de hallazgo', 'Sección', 'Descripción', 'Impacto', 'Recomendación', 'Responsable'];
const ATTN_HEAD = ['ID', 'Estado', 'Respuesta funcional', 'Ajuste requerido en documento'];
const tr = (cells, th = false) => `<tr>${cells.map(c => (th ? `<th><p>${esc(c)}</p></th>` : `<td><p>${esc(c)}</p></td>`)).join('')}</tr>`;

/** Values of an AREX finding in the column order of a given header row (unknown columns empty). */
function detailValues(head, f) {
  const desc = `${f.descripcion || ''}${f.evidencia && f.evidencia !== '(falta)' ? ` (Evidencia: "${f.evidencia}")` : ''}`;
  return head.map(h => {
    const n = norm(cellText(h));
    if (n === 'id' || n.startsWith('id ') || n === '#') return arexReportId(f.id);
    if (n.includes('tipo')) return f.tipo || '';
    if (n.includes('seccion') || n.includes('referencia')) return f.seccion || '';
    if (n.includes('descripcion')) return desc;
    if (n.includes('impacto') || n.includes('severidad')) return f.impacto;
    if (n.includes('recomendacion') || n.includes('sugerencia')) return f.recomendacion || '';
    if (n.includes('responsable')) return f.area || '';
    if (/\b(estado|estatus|status)\b/.test(n)) return f.status === 'resuelto' ? AREX_FIXED : AREX_OPEN;
    return '';
  });
}

/** New detail table: existing manual rows + one row per AREX finding (in the table's own columns). */
function rebuildDetail(table, findings) {
  const rows = rowsOf(table);
  const head = rows[0]?.cells || DETAIL_HEAD.map(esc);
  const idCol = head.findIndex(h => { const n = norm(cellText(h)); return n === 'id' || n.startsWith('id ') || n === '#'; });
  const isArex = (r) => /^ax\d+$/.test(idKey(cellText(r.cells[idCol] || '')));
  const manual = rows.slice(1).filter(r => !isArex(r)).map(r => r.html);
  const arex = findings.map(f => `<tr>${detailValues(head, f).map(v => `<td><p>${esc(v)}</p></td>`).join('')}</tr>`);
  return table.replace(/<tbody\b[^>]*>[\s\S]*<\/tbody>/i, `<tbody>${rows[0] ? rows[0].html : tr(DETAIL_HEAD, true)}${manual.join('')}${arex.join('')}</tbody>`);
}

/** New attention table: manual rows kept; AREX rows keep what the team typed and a closing status. */
function rebuildAttention(table, findings) {
  const rows = rowsOf(table);
  const head = (rows[0]?.cells || ATTN_HEAD.map(esc)).map(cellText).map(norm);
  const col = (test) => head.findIndex(test);
  const idCol = col(h => h === 'id' || h.startsWith('id ') || h === '#');
  const stCol = col(h => /\b(estado|estatus|status)\b/.test(h));
  const adjCol = col(h => h.includes('ajuste'));
  const existing = new Map(rows.slice(1).map(r => [idKey(cellText(r.cells[idCol] || '')), r]));
  const manual = rows.slice(1).filter(r => !/^ax\d+$/.test(idKey(cellText(r.cells[idCol] || '')))).map(r => r.html);
  const arex = findings.map(f => {
    const id = arexReportId(f.id);
    const old = existing.get(idKey(id));
    const cells = head.map((_, i) => (old && old.cells[i] !== undefined ? old.cells[i] : ''));
    cells[idCol] = `<p>${esc(id)}</p>`;
    const typed = old ? cellText(old.cells[stCol]) : '';
    const status = f.status === 'resuelto' ? AREX_FIXED : (TEAM_KEEPS.test(norm(typed)) ? typed : AREX_OPEN);
    if (stCol >= 0) cells[stCol] = `<p>${esc(status)}</p>`;
    if (adjCol >= 0 && !cellText(cells[adjCol])) cells[adjCol] = `<p>${f.status === 'resuelto' ? 'No' : 'Sí'}</p>`;
    return `<tr>${cells.map(c => `<td>${/^\s*<p\b/i.test(c) ? c : `<p>${c}</p>`}</td>`).join('')}</tr>`;
  });
  return table.replace(/<tbody\b[^>]*>[\s\S]*<\/tbody>/i, `<tbody>${rows[0] ? rows[0].html : tr(ATTN_HEAD, true)}${manual.join('')}${arex.join('')}</tbody>`);
}

/**
 * Page body (Confluence storage format) with AREX findings written into the report tables.
 * Returns { value, detailFound, attentionFound } — `value` is the new body.
 */
export function mergeReportStorage(storage, findings) {
  let body = String(storage || '');
  const list = (findings || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  let detailFound = false;
  let attentionFound = false;
  body = body.replace(/<table\b[\s\S]*?<\/table>/gi, (table) => {
    const kind = kindOfTable(table);
    if (kind === 'detail' && !detailFound) { detailFound = true; return /<tbody\b/i.test(table) ? rebuildDetail(table, list) : table; }
    if (kind === 'attention' && !attentionFound) { attentionFound = true; return /<tbody\b/i.test(table) ? rebuildAttention(table, list) : table; }
    return table;
  });
  const extra = [];
  if (!detailFound) extra.push(`<h2>Detalle de hallazgos</h2><table><tbody>${tr(DETAIL_HEAD, true)}${list.map(f => `<tr>${detailValues(DETAIL_HEAD, f).map(v => `<td><p>${esc(v)}</p></td>`).join('')}</tr>`).join('')}</tbody></table>`);
  if (!attentionFound) extra.push(`<h2>Estado de atención de hallazgos</h2><table><tbody>${tr(ATTN_HEAD, true)}${list.map(f => tr([arexReportId(f.id), f.status === 'resuelto' ? AREX_FIXED : AREX_OPEN, '', f.status === 'resuelto' ? 'No' : 'Sí'])).join('')}</tbody></table>`);
  return { value: body + extra.join(''), detailFound, attentionFound };
}

/**
 * v5.12.0 — body of a NEW findings report page (storage format), for a document that has none yet.
 * The header uses the labels the Test Pulse report reader understands ("Documento analizado",
 * "Nombre del documento", "Versión", "Proyecto / Iniciativa", "Fecha del análisis", "Resultado
 * general"), followed by the two findings tables.
 * @param {Object} meta { docType, documentName, version, initiative, date, result, maturity, sourceUrl }
 */
export function newReportStorage(meta, findings) {
  const line = (label, value) => `<p><strong>${esc(label)}:</strong> ${esc(value || '—')}</p>`;
  const head = [
    '<p>Reporte generado y actualizado por Test Pulse · AREX 5.0 en cada ronda de análisis estático. Lo que el equipo escriba en las columnas de respuesta o en otras secciones se conserva.</p>',
    line('Documento analizado', meta.docType),
    line('Nombre del documento', meta.documentName),
    line('Versión', meta.version),
    line('Proyecto / Iniciativa', meta.initiative),
    line('Fecha del análisis', meta.date),
    line('Resultado general', meta.result),
    meta.sourceUrl ? `<p><strong>Documento fuente:</strong> <a href="${esc(meta.sourceUrl)}">${esc(meta.documentName || meta.sourceUrl)}</a></p>` : ''
  ].join('');
  return mergeReportStorage(head, findings).value;
}

/** Updates the "Fecha del análisis", "Versión" and "Resultado general" lines of the header, if present. */
export function refreshReportHeader(storage, meta) {
  let s = String(storage || '');
  const set = (label, value) => {
    const rx = new RegExp(`(<p\\b[^>]*>\\s*<strong>\\s*${flexLabel(label)}\\s*:\\s*<\\/strong>)([^<]*)(<\\/p>)`, 'i');
    if (value && rx.test(s)) s = s.replace(rx, `$1 ${esc(value)}$3`);
  };
  set('Fecha del análisis', meta.date);
  set('Versión', meta.version);
  set('Resultado general', meta.result);
  return s;
}
