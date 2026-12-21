/**
 * bugForm.js — pure helpers of "Reportar bug" inside Test Pulse (v5.1.0).
 *
 * The bug is created from Test Pulse instead of Jira's own create dialog, so the tester never
 * leaves the app. These helpers:
 *   - pick, from Jira's create metadata of the bug type, the fields the form must show
 *     (every required field without a default, plus a few useful optional ones);
 *   - turn what the person typed into the value shape Jira expects for each field type;
 *   - build the description in Atlassian Document Format (ADF) from the bug template:
 *       Resultado actual · Resultado esperado · Precondición · Pasos para reproducir · Evidencia
 *     plus "Datos de prueba", "Frecuencia" and an automatic "Contexto de la prueba" block.
 * No imports and no network: unit tested with `node --test` (tests/bugForm.test.js).
 */

// Fields the form handles itself (never shown as "extra" fields).
const OWN_FIELDS = new Set(['summary', 'description', 'project', 'issuetype', 'reporter', 'attachment', 'issuelinks']);
// Field types the form can fill. Anything else that is REQUIRED makes the form offer
// "Abrir en el formulario de Jira" instead of failing on create.
const SUPPORTED = new Set(['string', 'number', 'date', 'datetime', 'option', 'priority', 'version', 'user', 'option-with-child', 'array:option', 'array:version', 'array:component', 'array:string', 'array:user']);

/** 'array:option', 'priority', … — the shape key of a createmeta field. */
export const shapeOf = (field) => {
  const s = field?.schema || {};
  return s.type === 'array' ? `array:${s.items || 'string'}` : String(s.type || 'string');
};

/** True for long-text fields (Jira API v3 expects ADF in them). */
export const isRichText = (field) => /textarea/.test(String(field?.schema?.custom || '')) || field?.fieldId === 'environment';

/**
 * Fields to show in the form, in this order: severity (configured field), priority, affected
 * version, components, then every other required field without a default value.
 * @param {Object} metaFields fieldId → createmeta field
 * @param {string[]} severityIds candidate ids of the severity field
 */
/**
 * v8.16.0 — fields Test Pulse can make REQUIRED when reporting a bug, on top of the ones Jira
 * already requires. Chosen in Configuración › Defectos y SLA (projectConfig.bugRequiredFields).
 * Until a project chooses, Severidad is required.
 */
export const BUG_REQUIRED_KEYS = ['severity', 'priority', 'versions', 'components'];
export function requiredKeysOf(config) {
  const list = config?.bugRequiredFields;
  return Array.isArray(list) ? list.map(String).filter(k => BUG_REQUIRED_KEYS.includes(k)) : ['severity'];
}

/**
 * Names of the Test Pulse-required fields the form showed but left empty. `fields` are the ones
 * the browser sent back ({ role, name, value, hasOptions }). A list Jira gave no options for
 * cannot be filled, so it is not demanded. A field missing from the bug's create screen is not
 * sent, so it cannot be demanded either.
 */
export function missingRequiredFields(fields, requiredKeys) {
  const keys = new Set(requiredKeys || []);
  const empty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
  return (Array.isArray(fields) ? fields : [])
    .filter(f => f && keys.has(String(f.role || '')) && f.hasOptions !== false && empty(f.value))
    .map(f => String(f.name || f.role));
}

/**
 * v8.18.0 — the "Contexto de la prueba (Test Pulse)" list Test Pulse writes at the end of a bug's
 * description, as { label: value } (e.g. { Ambiente: 'QA', Ciclo: 'SIT 1' }). Only "Label: value"
 * bullet items after that heading are read; {} for bugs not created by Test Pulse.
 */
export function testPulseContextOf(adf) {
  const out = {};
  const content = Array.isArray(adf?.content) ? adf.content : [];
  const textOf = (node) => (node?.type === 'text' ? String(node.text || '') : (Array.isArray(node?.content) ? node.content.map(textOf).join('') : ''));
  const at = content.findIndex(n => (n?.type === 'heading' || n?.type === 'paragraph') && /Contexto de la prueba \(Test Pulse\)/.test(textOf(n)));
  if (at < 0) return out;
  const listNode = content.slice(at + 1).find(n => n?.type === 'bulletList');
  (listNode?.content || []).forEach(item => {
    const m = textOf(item).match(/^\s*([^:]{1,60}):\s*(.{1,300})$/s);
    if (m && !(m[1].trim() in out)) out[m[1].trim()] = m[2].trim();
  });
  return out;
}

/**
 * Environment written by Test Pulse in the bug description ("Contexto de la prueba (Test Pulse)"
 * › "Ambiente: QA"), for bugs created before v8.16.0 copied it to Jira's Environment field.
 */
export function envFromTestPulseDescription(adf) {
  return testPulseContextOf(adf).Ambiente || '';
}

export function formFieldsOf(metaFields, severityIds = [], requiredKeys = []) {
  const all = Object.values(metaFields || {}).filter(f => f && f.fieldId && !OWN_FIELDS.has(f.fieldId));
  const sev = all.find(f => severityIds.includes(f.fieldId)) || all.find(f => /sever/i.test(String(f.name || '')));
  const pick = (id) => all.find(f => f.fieldId === id);
  const preferred = [sev, pick('priority'), pick('versions'), pick('components')].filter(Boolean);
  const required = all.filter(f => f.required && !f.hasDefaultValue && !preferred.includes(f));
  const roleOf = (f) => (f === sev ? 'severity' : ['priority', 'versions', 'components'].includes(f.fieldId) ? f.fieldId : '');
  const listShape = (f) => /option|priority|version|component/.test(shapeOf(f));
  const hasOptions = (f) => !listShape(f) || shapeOf(f) === 'priority' || (Array.isArray(f.allowedValues) && f.allowedValues.length > 0);
  return [...preferred, ...required].map(f => ({
    fieldId: f.fieldId,
    name: String(f.name || f.fieldId),
    role: roleOf(f),
    hasOptions: hasOptions(f),
    // Jira's own rule, or Test Pulse's (only when the field can actually be filled).
    required: Boolean(f.required && !f.hasDefaultValue) || (Boolean(roleOf(f)) && requiredKeys.includes(roleOf(f)) && hasOptions(f)),
    shape: shapeOf(f),
    rich: isRichText(f),
    supported: SUPPORTED.has(shapeOf(f)),
    isSeverity: f === sev,
    options: (Array.isArray(f.allowedValues) ? f.allowedValues : [])
      .map(v => ({ id: String(v.id ?? ''), label: String(v.value || v.name || v.id || '') }))
      .filter(o => o.id || o.label)
  }));
}

/** Minimal ADF document of plain paragraphs (one per line). */
export const adfText = (text) => ({
  type: 'doc', version: 1,
  content: String(text || '').split('\n').map(l => l.trimEnd()).filter((l, i, a) => l || (i > 0 && a[i - 1]))
    .map(l => (l ? { type: 'paragraph', content: [{ type: 'text', text: l }] } : { type: 'paragraph', content: [] }))
});

/**
 * Value in the shape Jira expects for a field, or undefined when it is empty.
 * @param {{shape:string, rich?:boolean}} field from formFieldsOf
 * @param {*} value what the form holds (string, array of ids, {accountId})
 */
export function jiraValueFor(field, value) {
  const empty = value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
  if (empty) return undefined;
  const ids = (Array.isArray(value) ? value : [value]).map(String);
  switch (field.shape) {
    case 'option': case 'priority': case 'version': case 'option-with-child': return { id: String(ids[0]) };
    case 'array:option': case 'array:version': case 'array:component': return ids.map(id => ({ id }));
    case 'array:string': return ids.flatMap(v => v.split(',')).map(v => v.trim().replace(/\s+/g, '_')).filter(Boolean);
    case 'user': return { accountId: String(typeof value === 'object' ? value.accountId : value) };
    case 'array:user': return (Array.isArray(value) ? value : [value]).map(v => ({ accountId: String(typeof v === 'object' ? v.accountId : v) }));
    case 'number': { const n = Number(value); return Number.isFinite(n) ? n : undefined; }
    case 'date': return String(value).slice(0, 10);
    case 'datetime': return String(value);
    default: return field.rich ? adfText(value) : String(value).slice(0, 32000);
  }
}

const p = (text, bold) => ({ type: 'paragraph', content: text ? [{ type: 'text', text, ...(bold ? { marks: [{ type: 'strong' }] } : {}) }] : [] });
const heading = (label) => ({ type: 'paragraph', content: [{ type: 'text', text: label, marks: [{ type: 'strong' }] }] });
const lines = (text) => String(text || '').split('\n').map(l => l.trim()).filter(Boolean);
const list = (type, items) => ({ type, content: items.map(t => ({ type: 'listItem', content: [p(t)] })) });

/**
 * Description of the bug in ADF, following the project's template.
 * @param {Object} t { actual, expected, precondition, steps (one per line), testData, frequency,
 *                     evidence: [filenames], links: [{ url, title }], context: [[label, value], …] }
 */
export function bugDescriptionAdf(t = {}) {
  const content = [];
  const section = (label, body) => {
    content.push(heading(label));
    const ls = lines(body);
    if (ls.length === 0) content.push(p('—'));
    else ls.forEach(l => content.push(p(l)));
  };
  section('Resultado actual:', t.actual);
  section('Resultado esperado:', t.expected);
  section('Precondición:', t.precondition);
  content.push(heading('Pasos para reproducir el error:'));
  const steps = lines(t.steps).map(s => s.replace(/^\d+[.)]\s*/, ''));
  content.push(steps.length ? list('orderedList', steps) : p('—'));
  if (lines(t.testData).length) section('Datos de prueba:', t.testData);
  if (t.frequency) section('Frecuencia:', t.frequency);
  content.push(heading('Evidencia:'));
  const ev = (Array.isArray(t.evidence) ? t.evidence : []).filter(Boolean);
  // v6.3.8: external links (e.g. a video in Google Drive), opened with the reader's own access.
  const links = cleanEvidenceLinks(t.links);
  const items = [
    ...ev.map(n => ({ type: 'listItem', content: [p(`${n} (adjunto)`)] })),
    ...links.map(l => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: l.title, marks: [{ type: 'link', attrs: { href: l.url } }] }, { type: 'text', text: ' (enlace)' }] }] }))
  ];
  content.push(items.length ? { type: 'bulletList', content: items } : p('Sin evidencia adjunta.'));
  const ctx = (Array.isArray(t.context) ? t.context : []).filter(([, v]) => v);
  if (ctx.length) {
    content.push(heading('Contexto de la prueba (Test Pulse):'));
    content.push(list('bulletList', ctx.map(([k, v]) => `${k}: ${v}`)));
  }
  return { type: 'doc', version: 1, content };
}

/**
 * v6.3.8 — external evidence links of a bug: https only, at most 10, title ≤ 120 characters
 * (default: "Google Drive" for Drive / Docs links, else the site's host name).
 */
export function cleanEvidenceLinks(raw) {
  return (Array.isArray(raw) ? raw : []).map(l => {
    const url = String(l?.url || '').trim();
    if (!/^https:\/\/[^\s<>"]+$/i.test(url) || url.length > 2000) return null;
    let host = '';
    try { host = new URL(url).hostname; } catch (_) { return null; }
    const fallback = /(^|\.)(drive|docs)\.google\.com$/i.test(host) ? 'Google Drive' : host;
    return { url, title: String(l?.title || '').replace(/\s+/g, ' ').trim().slice(0, 120) || fallback };
  }).filter(Boolean).slice(0, 10);
}
