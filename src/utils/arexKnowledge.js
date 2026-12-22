/**
 * arexKnowledge.js — grounding for AREX 5.0 (v5.10.0).
 *
 * 1. KNOWLEDGE BASE. Each project lists the Confluence pages that hold its business knowledge
 *    (glossary, business rules, processes…), optionally with their child pages. When AREX needs
 *    context it asks Test Pulse; Test Pulse returns the most relevant PASSAGES of those pages with
 *    their title and link, so the agent cites real sources instead of guessing. The ranking is a
 *    plain keyword match: the same question always returns the same passages.
 *
 * 2. STATIC REVIEW of a story (shift-left, for stories that do NOT come from a reviewed document).
 *    AREX proposes findings; Test Pulse only keeps findings whose EVIDENCE is a literal quote of the
 *    story (or, for something missing, the section where it is missing). The result and the
 *    maturity are computed here from the impacts, never taken from the agent.
 *
 * No imports and no network: unit tested with `node --test` (tests/arexKnowledge.test.js).
 */

export const norm = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

// Spanish / English words that say nothing about the topic.
const STOP = new Set('de la el los las un una unos unas y o u en con por para que se del al lo su sus es son como cuando debe deber sera ser esta este estos estas entre sobre sin mas menos ya si no the of and or to in for on with is are be by an a'.split(' '));

/** Topic words of a question (3+ letters, no stop words, no accents). */
export function tokenize(text) {
  return [...new Set(norm(text).replace(/[^a-z0-9ñ ]+/g, ' ').split(' ').filter(w => w.length >= 3 && !STOP.has(w)))];
}

/** Splits a page text into passages (paragraph groups of ~700 characters at most). */
export function splitPassages(text, max = 700) {
  const blocks = String(text || '').split(/\n{2,}|\n(?=[-•*]|\d+[.)]\s)/).map(b => b.trim()).filter(Boolean);
  const out = [];
  let cur = '';
  for (const b of blocks) {
    if ((cur + '\n' + b).length > max && cur) { out.push(cur); cur = b; } else cur = cur ? `${cur}\n${b}` : b;
  }
  if (cur) out.push(cur);
  return out.map(p => p.slice(0, max * 2));
}

/**
 * Most relevant passages for a question. `pages` = [{ title, url, text }].
 * Score = distinct question words found in the passage (+2 when they are in the page title).
 * Returns up to `limit` results [{ title, url, passage, score }], best first; ties keep page order.
 */
export function rankPassages(question, pages, limit = 6) {
  const words = tokenize(question);
  if (!words.length) return [];
  const results = [];
  (pages || []).forEach((page, pi) => {
    const titleHits = words.filter(w => norm(page.title).includes(w)).length;
    splitPassages(page.text).forEach((passage, i) => {
      const n = norm(passage);
      const hits = words.filter(w => n.includes(w)).length;
      if (hits === 0) return;
      results.push({ title: page.title, url: page.url, passage, score: hits + (titleHits ? 2 : 0), order: pi * 1000 + i });
    });
  });
  return results.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, limit).map(({ order, ...r }) => r);
}

/** Cleans the knowledge base configuration sent from Settings. */
export function sanitizeKnowledge(raw) {
  const pages = (Array.isArray(raw?.pages) ? raw.pages : []).map(p => String(p?.url || p || '').trim())
    .filter(u => /^https:\/\/[^\s]+\/wiki\/[^\s]*pages\/\d+/i.test(u) || /pageId=\d+/.test(u)).slice(0, 20);
  // v5.12.0: page under which new findings reports are created (documents that are not in Confluence).
  const parent = String(raw?.reportParentUrl || '').trim();
  const reportParentUrl = /\/pages\/\d+/.test(parent) || /pageId=\d+/.test(parent) ? parent : '';
  // v6.0.0: page of the findings-report TEMPLATE new reports are created from (empty = the CU2
  // template "Template de Hallazgos de QA Estático para Documentación Funcional").
  const tpl = String(raw?.reportTemplateUrl || '').trim();
  const reportTemplateUrl = /\/pages\/\d+/.test(tpl) || /pageId=\d+/.test(tpl) ? tpl : '';
  return { pages: [...new Set(pages)].map(url => ({ url })), includeChildren: raw?.includeChildren !== false, reportParentUrl, reportTemplateUrl };
}

/** Numeric id of a Confluence page link (…/pages/123/… or ?pageId=123). */
export const pageIdOf = (url) => (String(url).match(/\/pages\/(\d+)/) || String(url).match(/pageId=(\d+)/) || [])[1] || null;

// ───────────── static review ─────────────
export const FINDING_TYPES = ['Ambigüedad', 'Incompleto', 'Inconsistencia', 'No verificable', 'Regla faltante', 'Dependencia no identificada', 'Redacción'];
export const IMPACTS = ['Crítico', 'Alto', 'Medio', 'Bajo'];
// Types about something that is NOT in the story: their evidence is the section where it is missing.
const MISSING_TYPES = new Set(['Incompleto', 'Regla faltante', 'Dependencia no identificada']);
const MAX_FINDINGS = 30;

const pick = (value, list) => list.find(x => norm(x) === norm(value)) || null;

/**
 * Validates the findings of a static review against the story text.
 * `raw` = JSON (string or array) [{ tipo, impacto, seccion, evidencia, descripcion, recomendacion, fuente? }].
 * `storyText` = summary + description of the story. `sections` = labels of the story template.
 * Returns { ok, errors, findings, result, maturity }.
 */
export function validateStaticReview(raw, storyText, sections = []) {
  let list = raw;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (_) { return { ok: false, errors: ['findingsJson no es un JSON válido (arreglo de hallazgos).'], findings: [] }; }
  }
  if (!Array.isArray(list)) return { ok: false, errors: ['findingsJson debe ser un arreglo de hallazgos (puede estar vacío si la historia no tiene hallazgos).'], findings: [] };
  if (list.length > MAX_FINDINGS) return { ok: false, errors: [`Máximo ${MAX_FINDINGS} hallazgos; agrupa los repetidos.`], findings: [] };
  const story = norm(storyText);
  const errors = [];
  const findings = list.map((f, i) => {
    const name = `Hallazgo ${i + 1}`;
    const tipo = pick(f?.tipo, FINDING_TYPES);
    const impacto = pick(f?.impacto, IMPACTS);
    const seccion = String(f?.seccion || '').trim().slice(0, 80);
    const evidencia = String(f?.evidencia || '').trim().slice(0, 500);
    const descripcion = String(f?.descripcion || '').trim().slice(0, 1000);
    const recomendacion = String(f?.recomendacion || '').trim().slice(0, 1000);
    if (!tipo) errors.push(`${name}: tipo debe ser uno de ${FINDING_TYPES.join(', ')}.`);
    if (!impacto) errors.push(`${name}: impacto debe ser Crítico, Alto, Medio o Bajo.`);
    if (!descripcion) errors.push(`${name}: falta la descripción.`);
    if (!recomendacion) errors.push(`${name}: falta la recomendación.`);
    if (tipo && MISSING_TYPES.has(tipo)) {
      if (!seccion) errors.push(`${name}: indica en qué sección falta la información (seccion).`);
      else if (sections.length && !sections.some(s => norm(s) === norm(seccion))) errors.push(`${name}: la sección "${seccion}" no existe en la plantilla de historia (${sections.join(', ')}).`);
    } else if (tipo) {
      // Anti-hallucination: the quoted text must really be in the story.
      if (norm(evidencia).length < 8) errors.push(`${name}: cita en "evidencia" el texto exacto de la historia que origina el hallazgo (mínimo 8 caracteres).`);
      else if (!story.includes(norm(evidencia))) errors.push(`${name}: la evidencia "${evidencia.slice(0, 60)}" no aparece en la historia. Cita el texto tal cual o quita el hallazgo.`);
    }
    return { id: `H-${String(i + 1).padStart(2, '0')}`, tipo, impacto, seccion, evidencia, descripcion, recomendacion, fuente: String(f?.fuente || '').trim().slice(0, 300) };
  });
  const count = (imp) => findings.filter(f => f.impacto === imp).length;
  const serious = count('Crítico') + count('Alto');
  const result = serious ? 'No apta' : findings.length ? 'Apta con observaciones' : 'Apta';
  const maturity = Math.max(0, 100 - count('Crítico') * 25 - count('Alto') * 15 - count('Medio') * 5 - count('Bajo') * 2);
  return { ok: errors.length === 0, errors, findings, result, maturity };
}

/** Jira labels that show the result of an accepted static review in 03 Construir. */
export const STATIC_RESULT_LABELS = { 'Apta': 'tp-ae-apta', 'Apta con observaciones': 'tp-ae-con-observaciones', 'No apta': 'tp-ae-no-apta' };

// ───────────── v5.11.0: static review of a DOCUMENT IN CONSTRUCTION, in rounds ─────────────
// Documents (ERF, BRD…) are analysed while POs, Technical, Infra… are still writing them. Every
// "✨ Analizar avance" is a ROUND: AREX reports what it finds in the current version; Test Pulse
// compares it with the previous round (new / still open / resolved), keeps stable finding IDs and
// computes the maturity. For a Confluence document every evidence is checked against the page text;
// for Google Drive (only Rovo can read it) the findings are kept but marked "not verified".

export const DOC_AREAS = ['PO', 'Técnico', 'Infra', 'UAT', 'Negocio', 'QA'];
const MAX_DOC_FINDINGS = 40;

/** Same checks as the story review, plus the area responsible; evidence checked only when the
 *  document text is known (`docText` null = Google Drive → `verified: false`). */
export function validateDocReview(raw, docText) {
  let list = raw;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (_) { return { ok: false, errors: ['findingsJson no es un JSON válido (arreglo de hallazgos).'], findings: [] }; }
  }
  if (!Array.isArray(list)) return { ok: false, errors: ['findingsJson debe ser un arreglo (vacío si no hay hallazgos).'], findings: [] };
  if (list.length > MAX_DOC_FINDINGS) return { ok: false, errors: [`Máximo ${MAX_DOC_FINDINGS} hallazgos por ronda; agrupa los repetidos.`], findings: [] };
  const verified = docText !== null && docText !== undefined;
  const doc = verified ? norm(docText) : '';
  const errors = [];
  const findings = list.map((f, i) => {
    const name = `Hallazgo ${i + 1}`;
    const tipo = pick(f?.tipo, FINDING_TYPES);
    const impacto = pick(f?.impacto, IMPACTS);
    const area = pick(f?.area, DOC_AREAS);
    const seccion = String(f?.seccion || '').trim().slice(0, 120);
    const evidencia = String(f?.evidencia || '').trim().slice(0, 500);
    const descripcion = String(f?.descripcion || '').trim().slice(0, 1000);
    const recomendacion = String(f?.recomendacion || '').trim().slice(0, 1000);
    if (!tipo) errors.push(`${name}: tipo debe ser uno de ${FINDING_TYPES.join(', ')}.`);
    if (!impacto) errors.push(`${name}: impacto debe ser Crítico, Alto, Medio o Bajo.`);
    if (!area) errors.push(`${name}: area (responsable) debe ser una de ${DOC_AREAS.join(', ')}.`);
    if (!seccion) errors.push(`${name}: indica la sección del documento.`);
    if (!descripcion) errors.push(`${name}: falta la descripción.`);
    if (!recomendacion) errors.push(`${name}: falta la recomendación.`);
    if (tipo && !MISSING_TYPES.has(tipo)) {
      if (norm(evidencia).length < 8) errors.push(`${name}: cita en "evidencia" el texto exacto del documento (mínimo 8 caracteres).`);
      else if (verified && !doc.includes(norm(evidencia))) errors.push(`${name}: la evidencia "${evidencia.slice(0, 60)}" no aparece en el documento. Cita el texto tal cual o quita el hallazgo.`);
    }
    return { tipo, impacto, area, seccion, evidencia: tipo && MISSING_TYPES.has(tipo) ? '(falta)' : evidencia, descripcion, recomendacion, fuente: String(f?.fuente || '').trim().slice(0, 300), verified };
  });
  return { ok: errors.length === 0, errors, findings };
}

/** Identity of a finding across rounds: its type plus the quoted text (or the section, if missing). */
const findingKey = (f) => `${norm(f.tipo)}|${f.evidencia && f.evidencia !== '(falta)' ? norm(f.evidencia) : `falta:${norm(f.seccion)}`}`;

/**
 * v8.20.0 — open findings of a document: not resolved by AREX AND not attended by the team in the
 * findings report (status "Aclarado", "Ajustado", "Cerrado"… in "Estado de atención de
 * hallazgos"). Before, only AREX's own status counted, so findings the team closed in the report
 * stayed "abiertos" in Ciclo de vida and in the rounds.
 */
export const openFindingsOf = (findings) => (Array.isArray(findings) ? findings : []).filter(f => f && f.status !== 'resuelto' && !f.attended);

const reportIdKey = (id) => `ax${String(id || '').replace(/\D/g, '').padStart(2, '0')}`;
/**
 * v8.20.0 — copies the team's attention status from the findings report into the AREX findings.
 *   reportFindings = [{ id, closed }] as read from the report (readReportWorkspace).
 * An AREX finding (H-07 ↔ AX-07 in the report) listed there becomes attended when its status
 * there is a closing one, and open again when the team reopens it; findings not in the report keep
 * what they had. Returns { findings, changed }.
 */
export function applyTeamAttention(findings, reportFindings) {
  const byId = new Map();
  (Array.isArray(reportFindings) ? reportFindings : []).forEach(r => {
    const m = String(r?.id || '').match(/^\s*AX[-\s]?(\d+)\s*$/i);
    if (m) byId.set(`ax${m[1].padStart(2, '0')}`, Boolean(r.closed));
  });
  let changed = false;
  const next = (Array.isArray(findings) ? findings : []).map(f => {
    const k = reportIdKey(f.id);
    if (!byId.has(k)) return f;
    const attended = byId.get(k);
    if (Boolean(f.attended) === attended) return f;
    changed = true;
    return { ...f, attended };
  });
  return { findings: next, changed };
}

/**
 * Merges a new round into the current list of findings.
 *   prev  = findings of the record ([{ id, status, ...}]); status: 'nuevo' | 'abierto' | 'resuelto'
 *   found = validated findings of this round
 * A finding seen again keeps its ID ('abierto'); a new one gets the next ID ('nuevo'); an open one
 * not reported again is 'resuelto' (with the round). Returns { findings, counts, maturity, result }.
 */
export function mergeRound(prev, found, round) {
  const before = Array.isArray(prev) ? prev : [];
  const byKey = new Map(before.filter(f => f.status !== 'resuelto').map(f => [findingKey(f), f]));
  let next = before.reduce((m, f) => Math.max(m, Number(String(f.id).replace(/\D/g, '')) || 0), 0);
  const seen = new Set();
  const current = found.map(f => {
    const k = findingKey(f);
    const old = byKey.get(k);
    if (old) { seen.add(k); return { ...old, ...f, id: old.id, status: 'abierto', firstRound: old.firstRound, lastRound: round }; }
    next += 1;
    return { ...f, id: `H-${String(next).padStart(2, '0')}`, status: 'nuevo', firstRound: round, lastRound: round };
  });
  const resolved = before.filter(f => f.status !== 'resuelto' && !seen.has(findingKey(f))).map(f => ({ ...f, status: 'resuelto', resolvedRound: round }));
  const keptResolved = before.filter(f => f.status === 'resuelto');
  const findings = [...current, ...resolved, ...keptResolved];
  // v8.20.0: a finding the team attended in the report keeps that (the flag travels with it from
  // round to round) and does not count as open, nor against the maturity.
  const open = current.filter(f => !f.attended);
  const count = (imp) => open.filter(f => f.impacto === imp).length;
  const maturity = Math.max(0, 100 - count('Crítico') * 25 - count('Alto') * 15 - count('Medio') * 5 - count('Bajo') * 2);
  const result = count('Crítico') + count('Alto') ? 'No apta' : open.length ? 'Apta con observaciones' : 'Apta';
  return { findings, counts: { nuevos: current.filter(f => f.status === 'nuevo').length, abiertos: current.filter(f => f.status === 'abierto').length, resueltos: resolved.length }, maturity, result };
}

const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The findings as the two tables Test Pulse already reads from a Confluence findings report:
 * detail (ID | Tipo de hallazgo | Sección | Descripción | Impacto | Recomendación | Responsable)
 * and "Estado de atención de hallazgos" (ID | Estado | Respuesta funcional | Ajuste requerido en
 * documento). Returns { html, text } to paste in the Confluence page.
 */
export function reportTables(findings) {
  const list = (findings || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const detailHead = ['ID', 'Tipo de hallazgo', 'Sección', 'Descripción', 'Impacto', 'Recomendación', 'Responsable'];
  const ax = (id) => `AX-${String(id || '').replace(/\D/g, '').padStart(2, '0')}`;
  const detailRows = list.map(f => [ax(f.id), f.tipo, f.seccion, `${f.descripcion}${f.evidencia && f.evidencia !== '(falta)' ? ` (Evidencia: "${f.evidencia}")` : ''}`, f.impacto, f.recomendacion, f.area]);
  const stateHead = ['ID', 'Estado', 'Respuesta funcional', 'Ajuste requerido en documento'];
  const stateRows = list.map(f => [ax(f.id), f.status === 'resuelto' ? 'Cerrado' : 'Abierto', '', f.status === 'resuelto' ? 'No' : 'Sí']);
  const htmlTable = (head, rows) => `<table><tbody><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const textTable = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(r => `| ${r.map(c => String(c ?? '').replace(/\|/g, '/').replace(/\n/g, ' ')).join(' | ')} |`)].join('\n');
  return {
    html: `<h3>Detalle de hallazgos</h3>${htmlTable(detailHead, detailRows)}<h3>Estado de atención de hallazgos</h3>${htmlTable(stateHead, stateRows)}`,
    text: `Detalle de hallazgos\n${textTable(detailHead, detailRows)}\n\nEstado de atención de hallazgos\n${textTable(stateHead, stateRows)}`
  };
}

// ───────────── v5.15.0: long documents are read in PARTS ─────────────
// The agent gets one part at a time (≈35 000 characters), cut at a paragraph break so no sentence
// is split. The same text always gives the same parts. Evidence is still verified against the
// WHOLE document, so a quote from any part is accepted.
export const DOC_PART_CHARS = 35000;

/** Splits a text into parts of at most `size` characters, cutting at paragraph / line breaks. */
export function splitParts(text, size = DOC_PART_CHARS) {
  const src = String(text || '');
  if (src.length <= size) return src ? [src] : [];
  const parts = [];
  let start = 0;
  while (start < src.length) {
    let end = Math.min(src.length, start + size);
    if (end < src.length) {
      const window = src.slice(start, end);
      // Prefer a blank line, then a line break, then a sentence end, in the last 30 % of the part.
      const min = Math.floor(size * 0.7);
      const cut = [window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf('. ')].find(i => i >= min);
      if (cut !== undefined && cut > 0) end = start + cut + 1;
    }
    parts.push(src.slice(start, end).trim());
    start = end;
  }
  return parts.filter(Boolean);
}
