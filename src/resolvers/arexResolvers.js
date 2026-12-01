/**
 * arexResolvers.js — AREX 5.0, the Rovo agent of Test Pulse (v5.7.0).
 *
 * Two halves:
 *
 * 1. ROVO ACTIONS (called by the agent while it talks with someone in Rovo):
 *      arexGetTemplate    — the project's template for a case / story / epic / bug, with the
 *                           exact section ids the agent must fill;
 *      arexGetIssue       — the content of an issue to refine (a test case, story or epic) or of a
 *                           failed Test Run (result, comment, steps, its case and the acceptance
 *                           criteria of the linked stories);
 *      arexSaveSuggestion — saves the agent's proposal AS A SUGGESTION. It is validated against
 *                           the template first; if it does not follow it, the errors go back to
 *                           the agent so it fixes them. Nothing is written into the issue itself.
 *
 * 2. TEST PULSE RESOLVERS (the person reviews the suggestion inside Test Pulse):
 *      getArexTemplates / saveArexTemplates — Configuración › AREX 5.0 (admins edit);
 *      getArexPending   — suggestions waiting for review in the project;
 *      getArexSuggestion / applyArexSuggestion / discardArexSuggestion.
 *
 * Authorization: every Jira call is `.asUser()`, so Jira itself decides what the person may read
 * and edit. Saving a suggestion writes an issue property, which needs "Edit issues" on that issue.
 * Inputs sent by the agent are treated as untrusted (they come from a language model): keys are
 * validated, sizes are bounded, and nothing is trusted for permissions.
 * Logs carry ids, kinds and counts only — never the text.
 */
import api, { route } from '@forge/api';
import { kvs as storage } from '@forge/kvs';
import { normalizeProjectRef, canAccessProject, canAdministerProject, AuthorizationError } from '../utils/authz.js';
import {
  AREX_KINDS, AREX_KIND_LABELS, AREX_SUGGESTION_PROP, templatesOf, sanitizeTemplate,
  validateSections, sectionsToAdf, bugDraftOf, templateForAgent,
  adfToAgentText, parseCurrentSections, lostContentErrors, coverageChangeErrors,
  validateCaseBatch, AREX_CASES_PROP, COVERAGES, dataRowCount
} from '../utils/arexTemplates.js';

// v5.8.0: what "generar casos desde una historia" means (sent with the story read).
const GENERATE_RULES = [
  'Genera casos NUEVOS a partir de la historia: cada caso con UN solo tipo de cobertura (happy, negative o edge).',
  'Happy path: uno por cada escenario elegible / feliz de los criterios de aceptación (si hay variantes de datos del mismo tipo, usa Scenario Outline + Examples o la Tabla de datos).',
  'Negativo: uno por cada regla de negocio (RN) que pueda incumplirse.',
  'Borde / límite: uno por cada límite (montos, fechas, cantidades, estatus frontera).',
  'No dupliques lo que ya existe en existingCases. Cada caso sigue la plantilla de caso del proyecto (pídela con "Obtener plantilla de AREX" kind case) y su título el formato de la plantilla.',
  'Guarda TODO el lote con "Guardar casos generados por AREX" (storyKey y casesJson = arreglo [{"summary", "coverage", "sections": {"id": "texto"}}]). Si responde ok:false, corrige y vuelve a guardar.'
];

// v5.7.2: what "refinar" means, sent with every read so the agent behaves the same every time.
const REFINE_RULES = [
  'Refinar = conservar y mejorar, NO reescribir desde cero.',
  'Parte de currentSections (el contenido actual ya ordenado por Test Pulse en las secciones de la plantilla) y de unsorted (lo que no se pudo ubicar: acomódalo en la sección que corresponda).',
  'Conserva el formato actual del caso (si ya es BDD sigue en BDD; si es Tradicional, sigue Tradicional) salvo que esté vacío.',
  'Conserva TODOS los escenarios, pasos y filas de datos existentes y su orden; puedes corregir redacción, ortografía y claridad.',
  'Conserva el TIPO DE COBERTURA del caso (happy path, negativo o borde/límite; se ve en sus etiquetas, título u objetivo). Si agregas variantes a la tabla o a Examples, que sean del MISMO tipo: un caso happy path solo recibe variantes happy path.',
  'NO agregues escenarios ni filas de otro tipo de cobertura. Si notas que falta cobertura negativa o de límite, solo recomiéndala en tu respuesta: esos casos se crean aparte desde la historia.',
  'ENRIQUECE LOS DATOS DE PRUEBA de ese mismo tipo: agrega a la tabla de datos o a los Examples nuevas variantes válidas del tipo del caso (para happy path: otros medios de pago, tipos de tarjeta, canales, montos o estatus que las reglas de linkedStories permiten). Propón al menos 2 variantes nuevas cuando las reglas lo permitan, al final de la tabla, con su Resultado_Esperado. Si el caso no tiene tabla y hay variantes, conviértelo en Scenario Outline + Examples (BDD) o agrega la Tabla de datos (Tradicional).',
  'Las variantes salen de las reglas de la historia ligada (linkedStories) o del propio caso; no inventes valores que las reglas no mencionen. Si no hay de dónde sacar variantes, dilo en tu respuesta.',
  'Completa también lo que falte de la plantilla (secciones obligatorias vacías). Lo nuevo va al final de su sección.',
  'Si un dato no está en el caso ni en las historias ligadas, escribe "Pendiente de definición"; nunca lo inventes.',
  'Guarda la sugerencia directamente con "Guardar sugerencia de AREX" (no cambia nada hasta que la persona la revise en Test Pulse) y después responde SOLO con: lista breve de cambios y "Revísala en Test Pulse".'
];

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };
const KEY_RX = /^[A-Z][A-Z0-9_]*-\d+$/;
const RUN_PROP = 'testpulse-run-data';
const MAX_PENDING = 200;
const MAX_TEXT = 12000;

const templatesKey = (projectId) => `arexTemplates_${projectId}`;
const pendingKey = (projectId) => `arexPending_${projectId}`;
const plain = (adf) => adfToAgentText(adf).slice(0, MAX_TEXT);
const cleanKey = (v) => String(v || '').trim().toUpperCase();

/** Numeric project id of a key or id, read as the user (cached for this invocation). */
const _projectIds = new Map();
async function projectIdOf(ref) {
  const r = normalizeProjectRef(ref);
  if (!r) return null;
  if (/^\d+$/.test(String(r))) return String(r);
  if (_projectIds.has(r)) return _projectIds.get(r);
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${String(r)}`, { headers: { Accept: 'application/json' } });
  const id = res.ok ? String((await res.json()).id || '') : null;
  if (id) _projectIds.set(r, id);
  return id;
}

async function projectTemplates(projectId) {
  return templatesOf(await storage.get(templatesKey(projectId)));
}

/** What kind of item an issue is, for AREX: run, case, story, epic or bug. */
function kindOf(issue) {
  if (issue?.properties?.[RUN_PROP]) return 'run';
  const t = issue?.fields?.issuetype || {};
  const name = String(t.name || '').toLowerCase();
  if (Number(t.hierarchyLevel) >= 1 || /epic|épica|epica/.test(name)) return 'epic';
  if (/test ?run|ejecuci/.test(name)) return 'run';
  if (/test|caso|prueba/.test(name)) return 'case';
  if (/bug|defect|defecto|error|incidente/.test(name)) return 'bug';
  if (/story|historia|hu\b/.test(name)) return 'story';
  return 'story';
}

/** Text of long custom fields whose name looks like steps / preconditions / expected results. */
function stepFieldsText(issue) {
  const names = issue?.names || {};
  const out = [];
  Object.entries(issue?.fields || {}).forEach(([id, value]) => {
    if (!/^customfield_/.test(id) || !value) return;
    const name = String(names[id] || '');
    if (!/(precondi|paso|step|resultado|expected|esperado)/i.test(name)) return;
    const text = typeof value === 'object' ? plain(value) : String(value).slice(0, MAX_TEXT);
    if (text.trim()) out.push({ field: name, text });
  });
  return out;
}

async function addPending(projectId, entry) {
  const key = pendingKey(projectId);
  const list = (await storage.get(key)) || [];
  const next = [entry, ...(Array.isArray(list) ? list : []).filter(x => x.issueKey !== entry.issueKey)].slice(0, MAX_PENDING);
  await storage.set(key, next);
}
async function removePending(projectId, issueKey) {
  const key = pendingKey(projectId);
  const list = (await storage.get(key)) || [];
  await storage.set(key, (Array.isArray(list) ? list : []).filter(x => x.issueKey !== issueKey));
}

// ─────────────────────────────── Rovo actions ───────────────────────────────

/** Issue key from the action inputs or, when the person is on an issue, from its context. */
const keyFromPayload = (payload) => cleanKey(payload?.issueKey || payload?.context?.jira?.issueKey);

export async function arexGetTemplate(payload) {
  const kind = String(payload?.kind || '').toLowerCase();
  if (!AREX_KINDS.includes(kind)) return { error: `kind debe ser uno de: ${AREX_KINDS.join(', ')}.` };
  const issueKey = keyFromPayload(payload);
  let projectId = null;
  if (KEY_RX.test(issueKey)) {
    const issue = await readIssueSafe(issueKey, ['project']);
    projectId = issue?.fields?.project?.id ? String(issue.fields.project.id) : null;
  }
  const templates = projectId ? await projectTemplates(projectId) : templatesOf(null);
  console.log(`[arex] template kind=${kind} project=${projectId || 'default'}`);
  return templateForAgent(kind, templates[kind]);
}

export async function arexGetIssue(payload) {
  const issueKey = keyFromPayload(payload);
  if (!KEY_RX.test(issueKey)) return { error: 'Indica la clave de la incidencia, por ejemplo CUQ-123.' };
  const issue = await readIssueSafe(issueKey, ['summary', 'description', 'issuetype', 'project', 'status', 'issuelinks', '*all'], [RUN_PROP], true);
  if (!issue) return { error: `No encontré ${issueKey} o no tienes permiso para verla.` };
  const kind = kindOf(issue);
  const base = {
    key: issue.key, kind, issueType: issue.fields?.issuetype?.name || '', project: issue.fields?.project?.key || '',
    summary: issue.fields?.summary || '', status: issue.fields?.status?.name || '', description: plain(issue.fields?.description)
  };
  if (kind === 'case') {
    base.stepFields = stepFieldsText(issue);
    // v5.8.1: the rules of the story the case covers, to propose more data variants of its type.
    base.linkedStories = await linkedStoriesOf(issue);
  }
  if (kind === 'story') {
    // Cases the story already has (so generated ones are not duplicates) and the generation rules.
    base.existingCases = (issue.fields?.issuelinks || []).map(l => l.outwardIssue || l.inwardIssue).filter(Boolean)
      .filter(i => /test|caso|prueba/i.test(String(i.fields?.issuetype?.name || '')) && !/run|ejecuci/i.test(String(i.fields?.issuetype?.name || '')))
      .map(i => ({ key: i.key, summary: i.fields?.summary || '' })).slice(0, 100);
    base.generateRules = GENERATE_RULES;
  }
  // v5.7.2: for a refinement the agent gets, in ONE read, the template and the current content
  // already sorted into its sections, plus the rules of what refining means.
  if (['case', 'story', 'epic'].includes(kind)) {
    const template = (await projectTemplates(String(issue.fields?.project?.id || '')))[kind];
    const parsed = parseCurrentSections(template, issue.fields?.description);
    base.template = templateForAgent(kind, template);
    base.currentSections = parsed.sections;
    base.unsorted = parsed.unsorted;
    base.refineRules = REFINE_RULES;
  }
  if (kind === 'run') {
    const run = issue.properties?.[RUN_PROP] || {};
    base.run = {
      status: run.status || '', comment: String(run.comment || '').slice(0, 4000),
      stepResults: (Array.isArray(run.stepResults) ? run.stepResults : []).slice(0, 100).map(r => ({ paso: r.i, estado: r.status, obtenido: String(r.actual || '').slice(0, 500) })),
      testCaseKey: run.testCaseKey || ''
    };
    const caseKey = cleanKey(run.testCaseKey);
    if (KEY_RX.test(caseKey)) {
      const tc = await readIssueSafe(caseKey, ['summary', 'description', 'issuelinks', '*all'], [], true);
      if (tc) {
        base.testCase = { key: tc.key, summary: tc.fields?.summary || '', description: plain(tc.fields?.description), stepFields: stepFieldsText(tc) };
        // Acceptance criteria live in the stories the case covers (first three links).
        base.linkedStories = await linkedStoriesOf(tc);
      }
    }
    base.suggestedKind = 'bug';
  } else {
    base.suggestedKind = kind === 'bug' ? 'bug' : kind;
  }
  console.log(`[arex] read ${issue.key} kind=${kind}`);
  return base;
}

export async function arexSaveSuggestion(payload, context) {
  const issueKey = keyFromPayload(payload);
  const kind = String(payload?.kind || '').toLowerCase();
  if (!KEY_RX.test(issueKey)) return { ok: false, errors: ['issueKey inválido (ejemplo: CUQ-123).'] };
  if (!AREX_KINDS.includes(kind)) return { ok: false, errors: [`kind debe ser uno de: ${AREX_KINDS.join(', ')}.`] };
  const issue = await readIssueSafe(issueKey, ['project', 'issuetype', 'summary', 'description'], [RUN_PROP]);
  if (!issue) return { ok: false, errors: [`No encontré ${issueKey} o no tienes permiso para verla.`] };
  const actual = kindOf(issue);
  if (kind === 'bug' && actual !== 'run') return { ok: false, errors: ['Los borradores de bug se guardan sobre el Test Run fallido (usa la clave del Run).'] };
  if (kind !== 'bug' && actual === 'run') return { ok: false, errors: ['Esa clave es un Test Run: para refinar usa la clave del caso, la historia o la épica.'] };
  const projectId = String(issue.fields?.project?.id || '');
  const template = (await projectTemplates(projectId))[kind];
  const check = validateSections(template, payload?.sectionsJson);
  // v5.7.2: a refinement may add or reword, never drop existing scenarios, rows or steps.
  let variantsNote = '';
  if (check.ok && kind !== 'bug') {
    const beforeSections = parseCurrentSections(template, issue.fields?.description).sections;
    if (kind === 'case') {
      const added = dataRowCount(template, check.sections) - dataRowCount(template, beforeSections);
      variantsNote = added > 0 ? ` Variantes de datos agregadas: ${added}.` : ' No agregaste variantes de datos: si las reglas de la historia permiten más variantes del mismo tipo, agrégalas y vuelve a guardar; si no, explícalo en tu respuesta.';
    }
    const lost = [...lostContentErrors(template, beforeSections, check.sections), ...(kind === 'case' ? coverageChangeErrors(beforeSections, check.sections) : [])];
    if (lost.length) { check.ok = false; check.errors.push(...lost); }
  }
  if (!check.ok) {
    console.log(`[arex] rejected ${issueKey} kind=${kind} errors=${check.errors.length}`);
    return { ok: false, errors: check.errors, howToFix: 'Corrige estos puntos y vuelve a llamar a "Guardar sugerencia de AREX". No cambies los ids de las secciones.' };
  }
  const summary = String(payload?.summary || '').trim().slice(0, 255);
  const value = {
    kind, sections: check.sections, summary, status: 'pending', agent: 'AREX 5.0',
    createdAt: new Date().toISOString(), createdBy: context?.principal?.accountId || context?.accountId || null
  };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${AREX_SUGGESTION_PROP}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(value) });
  if (!res.ok) return { ok: false, errors: [res.status === 403 ? `No tienes permiso para editar ${issueKey}.` : `Jira no guardó la sugerencia (HTTP ${res.status}).`] };
  await addPending(projectId, { issueKey, kind, createdAt: value.createdAt });
  console.log(`[arex] saved ${issueKey} kind=${kind} project=${projectId}`);
  return {
    ok: true,
    message: kind === 'bug'
      ? `Borrador de bug guardado en ${issueKey}. La persona lo abre en Test Pulse › Ejecución (panel del Run) con "Usar borrador de AREX" y crea el bug desde ahí.`
      : `Sugerencia guardada en ${issueKey}. La persona la revisa en Test Pulse (Inicio › Sugerencias de AREX o en el propio ${AREX_KIND_LABELS[kind].toLowerCase()}) y decide si la aplica.${variantsNote}`
  };
}

/**
 * v5.8.0 — saves the cases AREX generated for a story as ONE proposal on the story (property),
 * after checking the batch: template of each case, one coverage per case, the three coverages
 * present and no duplicates of the story's existing cases. Nothing is created in Jira here.
 */
export async function arexSaveCaseBatch(payload, context) {
  const storyKey = cleanKey(payload?.storyKey || payload?.context?.jira?.issueKey);
  if (!KEY_RX.test(storyKey)) return { ok: false, errors: ['storyKey inválido (ejemplo: CUQ-45).'] };
  const story = await readIssueSafe(storyKey, ['project', 'issuetype', 'summary', 'issuelinks'], [RUN_PROP]);
  if (!story) return { ok: false, errors: [`No encontré ${storyKey} o no tienes permiso para verla.`] };
  if (kindOf(story) !== 'story') return { ok: false, errors: [`${storyKey} no es una historia de usuario: los casos se generan desde una historia.`] };
  const projectId = String(story.fields?.project?.id || '');
  const template = (await projectTemplates(projectId)).case;
  const existing = (story.fields?.issuelinks || []).map(l => (l.outwardIssue || l.inwardIssue)?.fields?.summary).filter(Boolean);
  const check = validateCaseBatch(template, payload?.casesJson, existing);
  if (!check.ok) {
    console.log(`[arex] batch rejected ${storyKey} cases=${check.cases.length} errors=${check.errors.length}`);
    return { ok: false, errors: check.errors.slice(0, 25), howToFix: 'Corrige estos puntos y vuelve a llamar a "Guardar casos generados por AREX" con el lote completo.' };
  }
  const value = { status: 'pending', cases: check.cases, agent: 'AREX 5.0', createdAt: new Date().toISOString(), createdBy: context?.principal?.accountId || context?.accountId || null };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${storyKey}/properties/${AREX_CASES_PROP}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(value) });
  if (!res.ok) return { ok: false, errors: [res.status === 403 ? `No tienes permiso para editar ${storyKey}.` : `Jira no guardó la propuesta (HTTP ${res.status}).`] };
  await addPending(projectId, { issueKey: storyKey, kind: 'cases', count: check.cases.length, createdAt: value.createdAt });
  const by = Object.keys(COVERAGES).map(k => `${check.cases.filter(c => c.coverage === k).length} ${COVERAGES[k].label}`).join(', ');
  console.log(`[arex] batch saved ${storyKey} cases=${check.cases.length} project=${projectId}`);
  return { ok: true, message: `Propuesta de ${check.cases.length} casos guardada en ${storyKey} (${by}). La persona elige cuáles crear y en qué carpeta desde Test Pulse (Inicio › Sugerencias de AREX o en la historia).` };
}

/** Stories (and epics) linked to an issue, with their description: the business rules the
 *  agent needs to propose valid data variants. First three links, read as the user. */
async function linkedStoriesOf(issue) {
  const keys = (issue?.fields?.issuelinks || []).map(l => (l.outwardIssue || l.inwardIssue)).filter(Boolean)
    .filter(i => !/test|bug|defect|run|ejecuci/i.test(String(i.fields?.issuetype?.name || ''))).map(i => i.key).slice(0, 3);
  const out = [];
  for (const k of keys) {
    const st = await readIssueSafe(k, ['summary', 'description']);
    if (st) out.push({ key: st.key, summary: st.fields?.summary || '', description: plain(st.fields?.description) });
  }
  return out;
}

/** readIssue that never throws (Rovo shows errors as text). `names` adds the field names. */
async function readIssueSafe(issueKey, fields, properties = [], names = false) {
  try {
    const f = fields.join(',');
    const p = properties.join(',');
    const res = names
      ? await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=${f}&properties=${p}&expand=names`, { headers: { Accept: 'application/json' } })
      : await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=${f}&properties=${p}`, { headers: { Accept: 'application/json' } });
    return res.ok ? await res.json() : null;
  } catch (e) {
    console.warn(`[arex] read failed ${issueKey}: ${e?.message}`);
    return null;
  }
}

// ─────────────────────────── Test Pulse resolvers ───────────────────────────

export function registerArexResolvers(resolver) {
  resolver.define('getArexTemplates', async ({ payload, context }) => {
    const projectId = await projectIdOf(payload?.projectId);
    if (!projectId || !(await canAccessProject(projectId, context))) throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
    const [templates, canManage] = await Promise.all([projectTemplates(projectId), canAdministerProject(projectId, context)]);
    return { templates, canManage, labels: AREX_KIND_LABELS };
  });

  resolver.define('saveArexTemplates', async ({ payload, context }) => {
    const projectId = await projectIdOf(payload?.projectId);
    if (!projectId || !(await canAdministerProject(projectId, context))) throw new AuthorizationError('FORBIDDEN', 'Solo un administrador del proyecto puede cambiar las plantillas de AREX.');
    const raw = payload?.templates && typeof payload.templates === 'object' ? payload.templates : {};
    const out = {};
    AREX_KINDS.forEach(k => { if (raw[k]) out[k] = sanitizeTemplate(k, raw[k]); });
    await storage.set(templatesKey(projectId), out);
    console.log(`[arex] templates saved project=${projectId} kinds=${Object.keys(out).join(',')} by=${context?.accountId || 'unknown'}`);
    return { templates: templatesOf(out) };
  });

  // Pending suggestions of the project, with title and type read AS THE VIEWER (issues they
  // cannot see are left out).
  resolver.define('getArexPending', async ({ payload, context }) => {
    const projectId = await projectIdOf(payload?.projectId);
    if (!projectId || !(await canAccessProject(projectId, context))) throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
    const list = ((await storage.get(pendingKey(projectId))) || []).slice(0, 100);
    if (!list.length) return { items: [] };
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ jql: `key in (${list.map(i => i.issueKey).join(',')})`, fields: ['summary', 'issuetype'], maxResults: 100 })
    });
    if (!res.ok) return { items: [] };
    const byKey = new Map(((await res.json()).issues || []).map(i => [i.key, i]));
    return {
      items: list.filter(i => byKey.has(i.issueKey)).map(i => ({ ...i, summary: byKey.get(i.issueKey).fields?.summary || '', issueType: byKey.get(i.issueKey).fields?.issuetype?.name || '' }))
    };
  });

  // One suggestion with what is needed to review it: the current text, the proposed text (and
  // its ADF preview) and, for a bug, the draft for "Reportar bug".
  resolver.define('getArexSuggestion', async ({ payload }) => {
    const issueKey = cleanKey(payload?.issueKey);
    if (!KEY_RX.test(issueKey)) return { error: 'Clave inválida.' };
    const issue = await readIssueSafe(issueKey, ['summary', 'description', 'project'], [AREX_SUGGESTION_PROP]);
    if (!issue) return { error: 'No se encontró la incidencia o no tienes permiso para verla.' };
    const sug = issue.properties?.[AREX_SUGGESTION_PROP];
    if (!sug || sug.status !== 'pending') return { suggestion: null };
    const template = (await projectTemplates(String(issue.fields?.project?.id || '')))[sug.kind];
    return {
      suggestion: {
        ...sug,
        labels: Object.fromEntries(template.sections.map(x => [x.id, x.label])),
        order: template.sections.map(x => x.id),
        adf: sectionsToAdf(template, sug.sections),
        ...(sug.kind === 'bug' ? { bugDraft: { summary: sug.summary || '', ...bugDraftOf(sug.sections) } } : {})
      },
      current: { summary: issue.fields?.summary || '', description: plain(issue.fields?.description) }
    };
  });

  // Applies a case / story / epic suggestion to the issue: replaces or appends to the
  // description (and, if asked, takes the proposed summary). Done AS THE USER.
  resolver.define('applyArexSuggestion', async ({ payload, context }) => {
    const issueKey = cleanKey(payload?.issueKey);
    if (!KEY_RX.test(issueKey)) return { error: 'Clave inválida.' };
    const mode = payload?.mode === 'append' ? 'append' : 'replace';
    const issue = await readIssueSafe(issueKey, ['summary', 'description', 'project'], [AREX_SUGGESTION_PROP]);
    const sug = issue?.properties?.[AREX_SUGGESTION_PROP];
    if (!sug || sug.status !== 'pending') return { error: 'La sugerencia ya no está disponible.' };
    if (sug.kind === 'bug') return { error: 'Un borrador de bug se usa desde "Reportar bug" en Ejecución.' };
    const projectId = String(issue.fields?.project?.id || '');
    const template = (await projectTemplates(projectId))[sug.kind];
    const proposed = sectionsToAdf(template, sug.sections);
    const current = issue.fields?.description && issue.fields.description.type === 'doc' ? issue.fields.description : null;
    const description = mode === 'append' && current
      ? { type: 'doc', version: 1, content: [...(current.content || []), { type: 'rule' }, ...proposed.content] }
      : proposed;
    const fields = { description };
    if (payload?.applySummary && sug.summary) fields.summary = String(sug.summary).slice(0, 255);
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ fields }) });
    if (!res.ok) return { error: res.status === 403 ? 'No tienes permiso para editar esta incidencia.' : `Jira no guardó el cambio (HTTP ${res.status}).` };
    await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${AREX_SUGGESTION_PROP}`, { method: 'DELETE' }).catch(() => null);
    await removePending(projectId, issueKey).catch(() => null);
    console.log(`[arex] applied ${issueKey} kind=${sug.kind} mode=${mode} summary=${fields.summary ? 'yes' : 'no'} by=${context?.accountId || 'unknown'}`);
    return { success: true };
  });

  // v5.8.3 — light check used while Test Pulse waits for AREX (after a ✨ button): reads only
  // the app's own pending list (no Jira search), so polling it every few seconds is cheap.
  // Returns the pending entries of `issueKey` saved after `since` (ISO date).
  resolver.define('getArexPendingSince', async ({ payload, context }) => {
    const projectId = await projectIdOf(payload?.projectId);
    if (!projectId || !(await canAccessProject(projectId, context))) throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
    const key = cleanKey(payload?.issueKey);
    const since = Date.parse(payload?.since || '') || 0;
    const list = (await storage.get(pendingKey(projectId))) || [];
    return { items: (Array.isArray(list) ? list : []).filter(i => (!key || i.issueKey === key) && Date.parse(i.createdAt || '') >= since) };
  });

  // v5.8.0 — the batch of generated cases of a story, with a preview (ADF) of each case.
  resolver.define('getArexCaseBatch', async ({ payload }) => {
    const storyKey = cleanKey(payload?.storyKey);
    if (!KEY_RX.test(storyKey)) return { error: 'Clave inválida.' };
    const story = await readIssueSafe(storyKey, ['summary', 'project'], [AREX_CASES_PROP]);
    if (!story) return { error: 'No se encontró la historia o no tienes permiso para verla.' };
    const batch = story.properties?.[AREX_CASES_PROP];
    if (!batch || batch.status !== 'pending' || !Array.isArray(batch.cases) || !batch.cases.length) return { batch: null };
    const template = (await projectTemplates(String(story.fields?.project?.id || ''))).case;
    return {
      story: { key: story.key, summary: story.fields?.summary || '' },
      batch: {
        createdAt: batch.createdAt,
        cases: batch.cases.map((c, i) => ({ index: i, summary: c.summary, coverage: c.coverage, coverageLabel: COVERAGES[c.coverage]?.label || c.coverage, sections: c.sections, adf: sectionsToAdf(template, c.sections) })),
        labels: Object.fromEntries(template.sections.map(x => [x.id, x.label])),
        order: template.sections.map(x => x.id)
      }
    };
  });

  // Marks cases of the batch as created (or drops it all with `discardAll`). When nothing is
  // left, the proposal is removed from the story and from the pending list.
  resolver.define('finishArexCaseBatch', async ({ payload, context }) => {
    const storyKey = cleanKey(payload?.storyKey);
    if (!KEY_RX.test(storyKey)) return { error: 'Clave inválida.' };
    const story = await readIssueSafe(storyKey, ['project'], [AREX_CASES_PROP]);
    if (!story) return { error: 'No se encontró la historia o no tienes permiso para verla.' };
    const batch = story.properties?.[AREX_CASES_PROP];
    const done = new Set((Array.isArray(payload?.indexes) ? payload.indexes : []).map(Number));
    const left = payload?.discardAll || !batch ? [] : (batch.cases || []).filter((_, i) => !done.has(i));
    const projectId = String(story.fields?.project?.id || '');
    if (left.length) {
      await api.asUser().requestJira(route`/rest/api/3/issue/${storyKey}/properties/${AREX_CASES_PROP}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ ...batch, cases: left }) });
      await addPending(projectId, { issueKey: storyKey, kind: 'cases', count: left.length, createdAt: batch.createdAt }).catch(() => null);
    } else {
      await api.asUser().requestJira(route`/rest/api/3/issue/${storyKey}/properties/${AREX_CASES_PROP}`, { method: 'DELETE' }).catch(() => null);
      await removePending(projectId, storyKey).catch(() => null);
    }
    console.log(`[arex] batch ${payload?.discardAll ? 'discarded' : 'created'} ${storyKey} done=${done.size} left=${left.length} by=${context?.accountId || 'unknown'}`);
    return { success: true, left: left.length };
  });

  resolver.define('discardArexSuggestion', async ({ payload, context }) => {
    const issueKey = cleanKey(payload?.issueKey);
    if (!KEY_RX.test(issueKey)) return { error: 'Clave inválida.' };
    const issue = await readIssueSafe(issueKey, ['project']);
    if (!issue) return { error: 'No se encontró la incidencia o no tienes permiso para verla.' };
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${AREX_SUGGESTION_PROP}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) return { error: res.status === 403 ? 'No tienes permiso para editar esta incidencia.' : `No se pudo descartar (HTTP ${res.status}).` };
    await removePending(String(issue.fields?.project?.id || ''), issueKey).catch(() => null);
    console.log(`[arex] discarded ${issueKey} by=${context?.accountId || 'unknown'}`);
    return { success: true };
  });
}
