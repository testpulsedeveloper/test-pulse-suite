/**
 * @file arexCoverage.js
 * @description v7.9.0 — "Completar cobertura": AREX generates ONLY the test cases a user story is
 * still missing, and Test Pulse checks that the story ends up 100% covered.
 *
 * Before this version "✨ Generar casos" only gave AREX the TITLES of the existing cases and the
 * save demanded happy path + negative + edge in EVERY batch, so asking for the missing cases of a
 * story that already had some made AREX generate the whole set again (seen on CUQ-8862), and
 * nothing checked that every business rule (RN) was covered.
 *
 * This module is pure (no Jira calls), so it can be unit tested:
 *   - storyRequirements(text)   → the RN-NN rules and "Escenario N" criteria of the story.
 *   - refsOf(text)              → which of those a piece of text mentions.
 *   - describeExistingCase(...) → coverage type (from its tags) and the requirements it mentions.
 *   - coverageMatrix(...)       → requirement → cases (existing and proposed) that cover it.
 *   - parseCoverageBatch(raw)   → the agent's JSON (old array form or the new object form).
 *   - coverageErrors(...)       → what makes a batch leave the story short of 100%.
 */

/** Coverage types of a test case, as the batch names them, with their tag. */
export const COVERAGE_TYPES = {
  happy: { label: 'Happy path', tag: '@happy_path' },
  negative: { label: 'Negativo', tag: '@negative' },
  edge: { label: 'Borde / límite', tag: '@edge_case' }
};

// Minimum length of a reason ("motivo") so it is a real explanation, not "N/A".
const MIN_REASON = 12;
const MAX_LABEL = 140;

// Markdown / ADF leftovers (**bold**, `code`, "### ") are removed before matching.
const plain = (text) => String(text || '').replace(/[*_`#>]+/g, ' ');

/** "RN-1", "rn 01", "RN_001" → "RN-01" (two digits at least, so they sort and compare well). */
export function normalizeRn(num) {
  const n = parseInt(num, 10);
  return Number.isFinite(n) ? `RN-${String(n).padStart(2, '0')}` : null;
}

/** "Escenario 3" (also "Esc. 3", "Scenario 3") → "Escenario 3". */
export function normalizeScenario(num) {
  const n = parseInt(num, 10);
  return Number.isFinite(n) ? `Escenario ${n}` : null;
}

const RN_DEF_RX = /\bRN[\s_-]?(\d{1,3})\b\s*[:.)\-–]?\s*([^\n]*)/gi;
const SCEN_DEF_RX = /\b(?:escenario|scenario)\s*(\d{1,3})\s*[.:)\-–]\s*([^\n]*)/gi;
const RN_REF_RX = /\bRN[\s_-]?(\d{1,3})\b/gi;
const SCEN_REF_RX = /\b(?:escenario|scenario|esc\.)\s*(\d{1,3})\b/gi;

/**
 * Rules (RN-NN) and acceptance scenarios ("Escenario N.") of a story, in order of appearance.
 * The FIRST mention of each id is its definition (the label is the rest of that line).
 *
 * @param {string} text - Story description as plain text.
 * @returns {Array<{id: string, kind: 'rn'|'escenario', label: string}>}
 */
export function storyRequirements(text) {
  const src = plain(text);
  const out = [];
  const seen = new Set();
  const add = (id, kind, label) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ id, kind, label: String(label || '').trim().slice(0, MAX_LABEL) });
  };
  for (const m of src.matchAll(RN_DEF_RX)) add(normalizeRn(m[1]), 'rn', m[2]);
  for (const m of src.matchAll(SCEN_DEF_RX)) add(normalizeScenario(m[1]), 'escenario', m[2]);
  return out;
}

/**
 * Requirement ids a text mentions ("valida RN-4 y el escenario 2" → RN-04, Escenario 2).
 *
 * @param {string|string[]} text - Free text, or a list such as a case's `covers`.
 * @returns {string[]} Unique normalized ids.
 */
export function refsOf(text) {
  const src = plain(Array.isArray(text) ? text.join(' \n ') : text);
  const ids = new Set();
  for (const m of src.matchAll(RN_REF_RX)) ids.add(normalizeRn(m[1]));
  for (const m of src.matchAll(SCEN_REF_RX)) ids.add(normalizeScenario(m[1]));
  ids.delete(null);
  return [...ids];
}

/** Coverage type of a case from its tags (@happy_path / @negative / @edge_case), or null. */
export function coverageOfText(text) {
  const t = String(text || '').toLowerCase();
  if (t.includes('@negative')) return 'negative';
  if (t.includes('@edge_case')) return 'edge';
  if (t.includes('@happy_path')) return 'happy';
  return null;
}

/** Accepts "happy", "negativo", "borde", "edge_case"… → happy | negative | edge | null. */
export function coverageKey(value) {
  const v = String(value || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z_]/g, '');
  if (['happy', 'happy_path', 'happypath', 'feliz', 'positivo'].includes(v)) return 'happy';
  if (['negative', 'negativo', 'test_to_fail'].includes(v)) return 'negative';
  if (['edge', 'edge_case', 'borde', 'limite', 'boundary', 'bordelimite'].includes(v)) return 'edge';
  return null;
}

/**
 * What an existing case of the story covers, read from its own text.
 *
 * @param {{key: string, summary: string, text: string}} c - Case with its description as text.
 * @param {Set<string>} known - Requirement ids of the story (mentions of other ids are ignored).
 * @returns {{key: string, summary: string, coverage: string|null, covers: string[], objetivo: string}}
 */
export function describeExistingCase(c, known) {
  const text = `${c.summary || ''}\n${c.text || ''}`;
  const objetivo = (String(c.text || '').match(/objetivo\s*[:：]?\s*\**\s*([^\n]+)/i) || [])[1] || '';
  return {
    key: c.key,
    summary: String(c.summary || ''),
    coverage: coverageOfText(text),
    covers: refsOf(text).filter(id => known.has(id)),
    objetivo: plain(objetivo).replace(/\s+/g, ' ').trim().slice(0, 200)
  };
}

/**
 * Normalizes the batch the agent sends. The old form (an array of cases) is still accepted; the
 * new form is an object:
 *   { cases: [...], existentes: [{key, coverage, covers}], sinCaso: [{ref, motivo}], refinar: [{key, motivo}] }
 *
 * @param {string|Array|Object} raw - casesJson as sent by the agent.
 * @returns {{ok: boolean, error?: string, cases: Array, existentes: Array, sinCaso: Array, refinar: Array}}
 */
export function parseCoverageBatch(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch (_) {
      return { ok: false, error: 'casesJson no es un JSON válido.', cases: [], existentes: [], sinCaso: [], refinar: [] };
    }
  }
  const list = (v) => (Array.isArray(v) ? v : []);
  if (Array.isArray(value)) return { ok: true, cases: value, existentes: [], sinCaso: [], refinar: [] };
  if (!value || typeof value !== 'object') {
    return { ok: false, error: 'casesJson debe ser un objeto {"cases": [...], "sinCaso": [...], "refinar": [...]} o un arreglo de casos.', cases: [], existentes: [], sinCaso: [], refinar: [] };
  }
  return {
    ok: true,
    cases: list(value.cases),
    existentes: list(value.existentes).map(e => ({ key: String(e?.key || '').trim().toUpperCase(), coverage: coverageKey(e?.coverage), covers: refsOf(e?.covers || []) })),
    sinCaso: list(value.sinCaso).map(s => ({ ref: String(s?.ref || '').trim(), motivo: String(s?.motivo || '').trim().slice(0, 400) })),
    refinar: list(value.refinar).map(r => ({ key: String(r?.key || '').trim().toUpperCase(), motivo: String(r?.motivo || '').trim().slice(0, 400) }))
  };
}

/**
 * Merges what Test Pulse read from each existing case with what the agent says about it (the
 * agent may classify an old case without tags or RN mentions). The agent can only ADD coverage
 * information to cases that really are linked to the story.
 */
export function mergeExisting(existing, declared) {
  const byKey = new Map((declared || []).filter(d => d.key).map(d => [d.key, d]));
  return (existing || []).map(e => {
    const d = byKey.get(String(e.key).toUpperCase());
    if (!d) return e;
    return { ...e, coverage: e.coverage || d.coverage || null, covers: [...new Set([...(e.covers || []), ...(d.covers || [])])] };
  });
}

/**
 * Requirement → existing cases and proposed cases that cover it, plus the declared gaps.
 *
 * @param {Array} requirements - From storyRequirements.
 * @param {Array} existing - Existing cases ({key, covers}).
 * @param {Array} proposed - Proposed cases ({summary, covers}).
 * @param {Array} [sinCaso] - Declared gaps ({ref, motivo}).
 * @returns {Array<{id, kind, label, existing: string[], proposed: string[], motivo: string|null}>}
 */
export function coverageMatrix(requirements, existing, proposed, sinCaso = []) {
  const gaps = new Map((sinCaso || []).map(s => [refsOf(s.ref)[0] || s.ref, s.motivo]));
  return (requirements || []).map(r => ({
    id: r.id,
    kind: r.kind,
    label: r.label,
    existing: (existing || []).filter(c => (c.covers || []).includes(r.id)).map(c => c.key),
    proposed: (proposed || []).filter(c => (c.covers || []).includes(r.id)).map(c => c.summary),
    motivo: gaps.get(r.id) || null
  }));
}

/**
 * Everything that keeps the story from being covered 100% after this batch.
 *
 * Rules:
 *  1. Every proposed case says which requirements it covers (`covers`), using the story's ids.
 *  2. Every RN and every scenario is covered by an existing or a proposed case, or listed in
 *     `sinCaso` with a real reason (e.g. a batch process that cannot be tested from the POS).
 *  3. Happy path, negative and edge exist among existing + proposed cases (not in every batch),
 *     unless `sinCaso` explains the missing type (ref "happy" / "negative" / "edge").
 *  4. A proposed case of the same type that covers only what an existing case already covers is
 *     a duplicate, unless it says what different condition it validates (`diferencia`).
 *  5. `refinar` only names cases of the story, each with its reason.
 *
 * @returns {string[]} Errors for the agent (empty when the batch is complete).
 */
export function coverageErrors({ requirements, existing, proposed, sinCaso = [], refinar = [] }) {
  const errors = [];
  const known = new Set((requirements || []).map(r => r.id));
  const existingKeys = new Set((existing || []).map(c => String(c.key).toUpperCase()));

  (proposed || []).forEach((c, i) => {
    const name = `Caso ${i + 1} (${String(c.summary || '').slice(0, 50)})`;
    if (known.size && !(c.covers || []).length) {
      errors.push(`${name}: indica en "covers" qué RN y escenarios de la historia cubre (por ejemplo ["RN-02", "Escenario 1"]).`);
    }
    const unknown = (c.rawCovers || []).filter(x => !known.has(x));
    if (known.size && unknown.length) errors.push(`${name}: "covers" menciona ${unknown.join(', ')}, que no están en la historia. Usa: ${[...known].join(', ')}.`);
    // Rule 4: same coverage type and nothing new compared with one existing case.
    const twin = (existing || []).find(e => e.coverage && e.coverage === c.coverage && (c.covers || []).length
      && (c.covers || []).every(id => (e.covers || []).includes(id)));
    if (twin && String(c.diferencia || '').trim().length < MIN_REASON) {
      errors.push(`${name}: ${twin.key} ya es ${COVERAGE_TYPES[c.coverage]?.label || c.coverage} y cubre ${c.covers.join(', ')}. No lo dupliques; si valida una condición distinta, explícala en "diferencia".`);
    }
  });

  const gapOf = new Map();
  (sinCaso || []).forEach(s => {
    const id = refsOf(s.ref)[0] || coverageKey(s.ref);
    if (!id) { errors.push(`sinCaso: "${s.ref}" no es una RN, un escenario ni un tipo de cobertura (happy / negative / edge).`); return; }
    if (!known.has(id) && !COVERAGE_TYPES[id]) { errors.push(`sinCaso: ${id} no está en la historia.`); return; }
    if (String(s.motivo || '').length < MIN_REASON) { errors.push(`sinCaso ${id}: explica por qué no lleva caso (motivo).`); return; }
    gapOf.set(id, s.motivo);
  });

  // Rule 2: 100% of the requirements.
  const covered = new Set([...(existing || []), ...(proposed || [])].flatMap(c => c.covers || []));
  const missing = [...known].filter(id => !covered.has(id) && !gapOf.has(id));
  if (missing.length) {
    errors.push(`Faltan por cubrir: ${missing.join(', ')}. Agrega un caso para cada uno (o, si no se puede probar, ponlo en "sinCaso" con su motivo). Los casos existentes ya cubren: ${[...covered].filter(id => known.has(id)).join(', ') || 'nada'}.`);
  }

  // Rule 3: the three coverage types, counting the existing cases.
  const types = new Set([...(existing || []), ...(proposed || [])].map(c => c.coverage).filter(Boolean));
  const missingTypes = Object.keys(COVERAGE_TYPES).filter(k => !types.has(k) && !gapOf.has(k));
  if (missingTypes.length) {
    errors.push(`Entre los casos existentes y los nuevos falta ${missingTypes.map(k => COVERAGE_TYPES[k].label).join(' y ')}. Agrégalo, o explica en "sinCaso" (ref "${missingTypes[0]}") por qué la historia no lo necesita.`);
  }

  // Rule 5: cases to refine.
  (refinar || []).forEach(r => {
    if (!existingKeys.has(r.key)) errors.push(`refinar: ${r.key || '(sin clave)'} no es un caso de esta historia.`);
    else if (String(r.motivo || '').length < MIN_REASON) errors.push(`refinar ${r.key}: explica qué hay que corregir (motivo).`);
  });
  return errors;
}

/** "CUQ-8862 · Cubre: RN-04, Escenario 2" — the case's Trazabilidad line. */
export function traceabilityLine(current, storyKey, covers) {
  const base = String(current || '').replace(/\s*·?\s*Cubre:.*$/i, '').trim() || storyKey;
  return (covers || []).length ? `${base} · Cubre: ${covers.join(', ')}` : base;
}
