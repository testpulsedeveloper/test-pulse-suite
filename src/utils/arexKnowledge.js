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
  return { pages: [...new Set(pages)].map(url => ({ url })), includeChildren: raw?.includeChildren !== false };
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
