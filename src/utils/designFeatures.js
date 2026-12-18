/**
 * designFeatures.js — "funcionalidades" of phase 02 Diseñar (Test Pulse 6.0.0).
 *
 * In 6.0 the unit of phase 02 is the FUNCTIONALITY (e.g. "Big Ticket Orders"), not the single
 * document. A functionality groups every document written for it (BRD, Functional Spec, ERF,
 * ERT…), has a "tipo de desarrollo" that says which documents are REQUIRED, and gets ONE epic
 * that AREX generates from all of its documents once they are closed.
 *
 *   Tipo de desarrollo   Required documents                  User Journey
 *   ──────────────────   ─────────────────────────────────   ─────────────────────
 *   Proveedor            BRD + Functional Spec               inside the BRD
 *   Interno              ERF                                 inside the ERF
 *   Mixto                BRD + Functional Spec + ERF         inside the BRD and ERF
 *
 * - An ERT FEEDS the epic too (non-functional requirements, integrations, dependencies): it is
 *   not required, but when it exists it must be closed before the epic is generated.
 * - "Historia de usuario" and "Otro" are only REFERENCES: AREX may read them, they never block.
 *
 * Grouping: documents are grouped by their "Funcionalidad revisada" name (the `name` field every
 * deliverable already has), so the documents registered before 6.0 group themselves without any
 * migration. The functionality's own data (tipo de desarrollo, linked epic) lives in
 * `initiative.features[featureKey]`, written only by the server.
 *
 * This file has NO imports and NO network: the server uses it to check the rules, the browser
 * re-exports it (static/hello-world/src/utils/designFeatures.js) to draw the same rules, and
 * tests/designFeatures.test.js tests it with `node --test`.
 */

/** Development types of a functionality and the document types each one requires. */
export const DEV_TYPES = {
  // v6.1.0: "Proveedor" (Enactor or any other vendor; was "Enactor" in 6.0, still read).
  proveedor: { label: 'Proveedor', required: ['BRD', 'Functional Spec'], hint: 'Lo desarrolla un proveedor (por ejemplo Enactor): BRD + Functional Spec (el User Journey va dentro del BRD).' },
  interno: { label: 'Interno', required: ['ERF'], hint: 'Desarrollo interno de Liverpool: ERF (el User Journey va dentro del ERF).' },
  mixto: { label: 'Mixto', required: ['BRD', 'Functional Spec', 'ERF'], hint: 'Proveedor e interno: BRD + Functional Spec + ERF (User Journey dentro del BRD y del ERF).' }
};
export const DEV_TYPE_IDS = Object.keys(DEV_TYPES);

/** Document types that feed the epic when they exist (not required). */
export const OPTIONAL_FEEDING_TYPES = ['ERT'];
/** Document types AREX may read only as context. */
export const REFERENCE_TYPES = ['Historia de Usuario', 'Otro'];
/** Document types whose User Journey section AREX checks in every review round. */
export const USER_JOURNEY_TYPES = ['BRD', 'ERF'];

/** Label of the stories that represent what a PROVIDER delivers (reception tests in Liverpool). */
export const PROVIDER_LABEL = 'tp-entrega-proveedor';
/** Every label that marks such a story (6.0.0 used "tp-entrega-enactor"). */
export const PROVIDER_LABELS = [PROVIDER_LABEL, 'tp-entrega-enactor'];
/** 6.0.0 stored the type as "enactor": it is the same as "proveedor". */
export const devTypeOf = (value) => (value === 'enactor' ? 'proveedor' : DEV_TYPE_IDS.includes(value) ? value : '');

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Key of a functionality from its name: "Big Ticket  Orders" and "big ticket orders" are the
 * same functionality. Letters, digits and dashes only (it is used inside storage objects).
 */
export function featureKeyOf(name) {
  return norm(name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'sin-nombre';
}

/** Canonical document type: 'BRD', 'ERF', 'ERT', 'Functional Spec', 'Historia de Usuario', 'Otro' or ''. */
export function docTypeOf(docType) {
  const t = norm(docType);
  if (!t) return '';
  if (t === 'brd' || t.startsWith('brd ')) return 'BRD';
  if (t === 'erf' || t.startsWith('erf ')) return 'ERF';
  if (t === 'ert' || t.startsWith('ert ')) return 'ERT';
  if (t.includes('functional spec') || t === 'fs' || t.includes('especificacion funcional')) return 'Functional Spec';
  if (t.includes('historia')) return 'Historia de Usuario';
  return 'Otro';
}

/**
 * Is the analysis of this document CLOSED (every finding attended)?
 *   - 6.0: "Cerrar análisis" was used (`analysis.closedAt`), which requires every finding to be
 *     Aclarado / Ajustado and the QA conclusion written;
 *   - a document in construction marked Revisado (its last AREX round had no open findings);
 *   - documents closed BEFORE 6.0: a findings report marked Entregado with no open findings.
 */
export function docClosed(d) {
  if (!d) return false;
  if (d.analysis?.closedAt) return true;
  if (d.kind === 'construction') return d.docState === 'reviewed';
  if (d.kind === 'findings') return d.status === 'delivered' && Boolean(d.report?.totals) && Number(d.report.totals.open) === 0 && Number(d.report.totals.total) >= 0 && !d.report.error;
  return false;
}

/** Open findings of a document, when known (report read from Confluence). */
const openOf = (d) => (d?.report?.totals && !d.report.error ? Math.max(0, Number(d.report.totals.open) || 0) : null);

/**
 * Groups the documents of phase 02 into functionalities.
 *
 * @param {Array<Object>} deliverables - Deliverables of phase 02.
 * @param {Object} [features] - `initiative.features` ({ [key]: { name, devType, epicKey } }).
 * @returns {Array<Object>} one entry per functionality, in the order of their first document:
 *   { key, name, devType, epicKey, docs, feeding, references, required: [{ type, docs, ok }],
 *     missing: [type], closedAll: boolean, open: number|null }
 */
export function groupFeatures(deliverables, features) {
  const map = new Map();
  for (const d of Array.isArray(deliverables) ? deliverables : []) {
    if (!d || !['findings', 'construction', 'link'].includes(d.kind || 'link')) continue;
    const key = featureKeyOf(d.name);
    if (!map.has(key)) map.set(key, { key, name: String(d.name || 'Sin nombre'), docs: [] });
    map.get(key).docs.push(d);
  }
  const meta = features && typeof features === 'object' ? features : {};
  return [...map.values()].map(f => {
    const m = meta[f.key] || {};
    const devType = devTypeOf(m.devType);
    const requiredTypes = devType ? DEV_TYPES[devType].required : [];
    const byType = (type) => f.docs.filter(d => docTypeOf(d.docType) === type);
    const required = requiredTypes.map(type => {
      const docs = byType(type);
      return { type, docs, ok: docs.length > 0 && docs.every(docClosed) };
    });
    const feedingTypes = [...requiredTypes, ...OPTIONAL_FEEDING_TYPES];
    const feeding = f.docs.filter(d => feedingTypes.includes(docTypeOf(d.docType)));
    const references = f.docs.filter(d => !feedingTypes.includes(docTypeOf(d.docType)));
    const opens = f.docs.map(openOf).filter(n => n !== null);
    return {
      ...f,
      devType,
      epicKey: /^[A-Z][A-Z0-9_]*-\d+$/.test(String(m.epicKey || '')) ? String(m.epicKey) : '',
      required,
      missing: required.filter(r => r.docs.length === 0).map(r => r.type),
      feeding,
      references,
      closedAll: f.docs.length > 0 && feeding.length > 0 && feeding.every(docClosed),
      open: opens.length ? opens.reduce((a, b) => a + b, 0) : null
    };
  });
}

/** Is the document's text readable by AREX through Confluence (its link is a Confluence page)? */
const isConfluenceLink = (url) => /^https:\/\/\S+\/wiki\//i.test(String(url || '').trim());
const isDriveLink = (url) => /^https:\/\/(docs|drive)\.google\.com\//i.test(String(url || '').trim());

/**
 * v8.5.0 — documents that feed the epic but AREX has no way to read: not a Confluence page and no
 * file loaded in Test Pulse (a Google Drive link alone is not enough, Test Pulse cannot open it).
 * `hasFile(d)` tells whether a file was loaded for that document. Without `hasFile` (unknown,
 * e.g. on the server) nothing is reported.
 *
 * @returns {Array<{ doc: Object, reason: string }>}
 */
export function unreadableDocs(feature, hasFile) {
  if (typeof hasFile !== 'function') return [];
  return (feature?.feeding || []).filter(d => !isConfluenceLink(d.sourceUrl) && !hasFile(d)).map(d => ({
    doc: d,
    reason: `Carga el archivo del ${docTypeOf(d.docType) || 'documento'} "${d.name}" (Word, Excel o PDF) con "Cargar archivo" en su fila: ${isDriveLink(d.sourceUrl) ? 'está en Google Drive y Test Pulse no puede leerlo' : 'no tiene enlace a Confluence'}.`
  }));
}

/**
 * May AREX generate the epic of this functionality? Returns { ok, reasons, feeding }.
 * The server checks it again before saving and before creating the backlog.
 */
export function featureGate(feature, { hasFile } = {}) {
  const reasons = [];
  const f = feature || {};
  if (!f.devType) reasons.push('Indica el tipo de desarrollo de la funcionalidad (Proveedor, Interno o Mixto) para saber qué documentos se requieren.');
  for (const r of f.required || []) {
    if (!r.docs.length) reasons.push(`Falta el ${r.type}: agrégalo a la funcionalidad.`);
    else if (!r.ok) reasons.push(`El análisis del ${r.type} no está cerrado: atiende todos sus hallazgos y usa "Cerrar análisis".`);
  }
  for (const d of (f.feeding || []).filter(x => docTypeOf(x.docType) === 'ERT')) {
    if (!docClosed(d)) reasons.push(`El ERT "${d.name}" también alimenta la épica: cierra su análisis antes de generarla.`);
  }
  // v8.5.0: only when the closing rules are met, so the person sees one thing to do at a time.
  if (!reasons.length) unreadableDocs(f, hasFile).forEach(u => reasons.push(u.reason));
  if (f.epicKey) reasons.push(`La funcionalidad ya tiene su épica (${f.epicKey}). Usa "✨ Generar historias" en la épica para lo que falte.`);
  return { ok: reasons.length === 0, reasons, feeding: f.feeding || [] };
}

/**
 * The next step of a functionality, for the "N funcionalidades necesitan un siguiente paso"
 * notice and the filter of phase 02. Returns { id, label } or null when nothing is pending.
 *   type     → no tipo de desarrollo yet
 *   missing  → a required document is missing
 *   report   → a document has no findings report yet
 *   attend   → findings still open / analysis not closed
 *   load     → (v8.5.0) a document AREX cannot read: load its file
 *   epic     → everything closed and no epic: generate it (or link an existing one)
 */
export function featureNextStep(feature, { hasFile } = {}) {
  const f = feature || {};
  if (!f.devType) return { id: 'type', label: 'Sin tipo de desarrollo' };
  if ((f.missing || []).length) return { id: 'missing', label: `Falta ${f.missing.join(' y ')}` };
  if ((f.docs || []).some(d => d.kind === 'link' || (d.kind === 'findings' && !d.url))) return { id: 'report', label: 'Documento sin reporte' };
  if (!(f.feeding || []).every(docClosed)) return { id: 'attend', label: 'Hallazgos por atender' };
  if (!f.epicKey && unreadableDocs(f, hasFile).length) return { id: 'load', label: 'Cargar archivo' };
  if (!f.epicKey) return { id: 'epic', label: 'Sin épica' };
  return null;
}

/** Cleans `initiative.features` (server side): known keys, known dev types, epic keys only. */
export function sanitizeFeatures(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, v] of Object.entries(raw).slice(0, 300)) {
    if (!/^[a-z0-9-]{1,60}$/.test(key) || !v || typeof v !== 'object') continue;
    const item = {};
    if (devTypeOf(v.devType)) item.devType = devTypeOf(v.devType);
    const epic = String(v.epicKey || '').trim().toUpperCase();
    if (/^[A-Z][A-Z0-9_]*-\d+$/.test(epic)) item.epicKey = epic;
    if (v.updatedAt) item.updatedAt = String(v.updatedAt).slice(0, 40);
    if (v.updatedBy) item.updatedBy = String(v.updatedBy).slice(0, 128);
    if (Object.keys(item).length) out[key] = item;
  }
  return out;
}
