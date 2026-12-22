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
  storyRequirements, describeExistingCase, parseCoverageBatch, mergeExisting, coverageMatrix,
  coverageErrors, refsOf, traceabilityLine
} from '../utils/arexCoverage.js';
import {
  AREX_KINDS, AREX_KIND_LABELS, AREX_SUGGESTION_PROP, templatesOf, sanitizeTemplate,
  validateSections, sectionsToAdf, bugDraftOf, templateForAgent,
  adfToAgentText, parseCurrentSections, lostContentErrors, coverageChangeErrors, formatChangeErrors, missingDataErrors,
  validateCaseBatch, AREX_CASES_PROP, COVERAGES, dataRowCount,
  backlogGate, validateBacklogProposal, sourceKind, storageToText, DRAFT_LABEL, GENERATED_LABEL,
  validateStoryBatch, AREX_STORIES_PROP
} from '../utils/arexTemplates.js';
import { canEditLifecycle, initiativeKey } from './lifecycleResolvers.js';
import { rankPassages, sanitizeKnowledge, pageIdOf, validateStaticReview, STATIC_RESULT_LABELS, validateDocReview, mergeRound, DOC_AREAS, splitParts, openFindingsOf, applyTeamAttention } from '../utils/arexKnowledge.js';
import { lifecycleTeamsKey } from '../utils/lifecycleEditors.js';
import { mergeReportStorage, refreshReportHeader } from '../utils/confluenceReportWriter.js';
import { fillTemplate, DEFAULT_TEMPLATE, applyReportChanges, readReportWorkspace } from '../utils/reportWorkspace.js';
import { titleAdvice, TITLE_RULE_FOR_AGENT } from '../utils/titleRule.js';
import { TRANSLATION_PROP, translationSourceHash, validateTranslation } from '../utils/bugTranslation.js';
import { filesOfMeta, addFile, metaOfFiles, joinFileTexts } from '../utils/docFiles.js';
import { groupFeatures, featureGate, featureKeyOf, docTypeOf, docClosed, DEV_TYPES, PROVIDER_LABEL, USER_JOURNEY_TYPES } from '../utils/designFeatures.js';

// v5.8.0: what "generar casos desde una historia" means (sent with the story read).
const GENERATE_RULES = [
  // v7.9.0 "Completar cobertura": generate ONLY what the story is missing, so it ends 100% covered.
  'Parte de coverageMatrix: cada RN y cada escenario de la historia con los casos existentes que ya lo cubren. Genera SOLO los casos que faltan para cubrir el 100% de las RN y escenarios; no regeneres ni dupliques los que ya existen (existingCases).',
  'Cada caso con UN solo tipo de cobertura (happy, negative o edge) y la plantilla de caso del proyecto (pídela con "Obtener plantilla de AREX" kind case); su título sigue el formato de la plantilla.',
  'Happy path por cada escenario elegible / feliz; un negativo por cada RN que pueda incumplirse; borde / límite por cada límite (montos, fechas, cantidades, estatus frontera). Los tres tipos se cuentan junto con los casos existentes: si la historia ya tiene happy path, no generes otro igual.',
  'Cada caso nuevo indica en "covers" qué RN y escenarios cubre, con los ids de requirements (por ejemplo ["RN-04", "Escenario 2"]). Si es del mismo tipo que un caso existente que ya cubre esas RN, explica en "diferencia" qué condición distinta valida.',
  'Si un caso existente no indica qué cubre o su tipo, clasifícalo en "existentes" ([{"key", "coverage", "covers"}]) según su contenido.',
  'Si una RN o escenario no se puede probar con un caso (por ejemplo, un proceso batch fuera del POS), ponlo en "sinCaso" ([{"ref": "RN-03", "motivo": "…"}]). No dejes ninguna RN sin caso y sin motivo.',
  'Si un caso existente está mal o incompleto (no valida la regla, datos equivocados, formato), NO lo reescribas aquí: ponlo en "refinar" ([{"key", "motivo"}]); la persona lo refina aparte con ✨ Refinar.',
  'Guarda con "Guardar casos generados por AREX": storyKey y casesJson = objeto {"cases": [{"summary", "coverage", "covers", "sections": {"id": "texto"}}], "existentes": [...], "sinCaso": [...], "refinar": [...]}. "cases" puede ir vacío si la historia ya está cubierta al 100%. Si responde ok:false, corrige y vuelve a guardar.'
];

// v5.7.2: what "refinar" means, sent with every read so the agent behaves the same every time.
const REFINE_RULES = [
  'Refinar = conservar y mejorar, NO reescribir desde cero.',
  'Parte de currentSections (el contenido actual ya ordenado por Test Pulse en las secciones de la plantilla) y de unsorted (lo que no se pudo ubicar: acomódalo en la sección que corresponda).',
  'Conserva el formato actual del caso (si ya es BDD sigue en BDD; si es Tradicional, sigue Tradicional) salvo que esté vacío. Un caso BDD NUNCA lleva Pasos (Tradicional) ni Tabla de datos aparte: sus variantes van en los Examples del Scenario Outline. Test Pulse rechaza la sugerencia si cambias el formato.',
  'Conserva TODOS los escenarios, pasos y filas de datos existentes y su orden; puedes corregir redacción, ortografía y claridad.',
  'Conserva el TIPO DE COBERTURA del caso (happy path, negativo o borde/límite; se ve en sus etiquetas, título u objetivo). Si agregas variantes a la tabla o a Examples, que sean del MISMO tipo: un caso happy path solo recibe variantes happy path.',
  'NO agregues escenarios ni filas de otro tipo de cobertura. Si notas que falta cobertura negativa o de límite, solo recomiéndala en tu respuesta: esos casos se crean aparte desde la historia.',
  'ENRIQUECE LOS DATOS DE PRUEBA de ese mismo tipo: agrega a la tabla de datos o a los Examples nuevas variantes válidas del tipo del caso (para happy path: otros medios de pago, tipos de tarjeta, canales, montos o estatus que las reglas de linkedStories permiten). Propón al menos 2 variantes nuevas cuando las reglas lo permitan, al final de la tabla, con su Resultado_Esperado. Si el caso no tiene tabla, SIEMPRE agrégala: en BDD convierte el Scenario en Scenario Outline con <parametros> + Examples (conservando sus pasos); en Tradicional llena la Tabla de datos. Test Pulse rechaza un caso sin tabla de datos (mínimo 2 filas).',
  'Las variantes salen de las reglas de la historia ligada (linkedStories) o del propio caso; no inventes valores que las reglas no mencionen. Si no hay de dónde sacar variantes, dilo en tu respuesta.',
  'Completa también lo que falte de la plantilla (secciones obligatorias vacías). Lo nuevo va al final de su sección.',
  'Si la respuesta trae sourceDocument (documento fuente de la épica o historia), compáralo con la incidencia: agrega los criterios de aceptación, reglas de negocio, alcance y métricas que el documento tiene y la incidencia no, al final de su sección y citando "Documento fuente". Lee TODAS sus partes antes de guardar.',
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

export async function arexGetIssue(payload, context) {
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
    // v7.9.0: not only their titles: what each existing case covers (type + RN / escenarios), the
    // story's requirements and the coverage matrix, so AREX generates only what is missing.
    const coverage = await loadStoryCoverage(issue);
    base.requirements = coverage.requirements;
    base.existingCases = coverage.existing;
    base.coverageMatrix = coverageMatrix(coverage.requirements, coverage.existing, []).map(r => ({ id: r.id, label: r.label, cubiertoPor: r.existing }));
    base.pendientes = base.coverageMatrix.filter(r => !r.cubiertoPor.length).map(r => r.id);
    base.coberturasExistentes = [...new Set(coverage.existing.map(c => c.coverage).filter(Boolean))];
    base.generateRules = GENERATE_RULES;
    // v5.10.0: static review rules; a story generated from a reviewed document does not need one.
    base.fromReviewedDocument = (issue.fields?.labels || []).includes(GENERATED_LABEL);
    base.staticReviewRules = STATIC_RULES;
  }
  // v5.7.2: for a refinement the agent gets, in ONE read, the template and the current content
  // already sorted into its sections, plus the rules of what refining means.
  // v5.19.0: the stories the epic already has (so generated ones are never duplicates).
  if (kind === 'epic') {
    try {
      const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ jql: `parent = ${issue.key}`, fields: ['summary', 'status'], maxResults: 100 }) });
      if (res.ok) base.existingStories = ((await res.json()).issues || []).map(i => ({ key: i.key, summary: i.fields?.summary || '', status: i.fields?.status?.name || '' }));
    } catch (_) { base.existingStories = []; }
    base.generateStoriesRules = [
      'Genera SOLO las historias que la épica necesita y aún no tiene (compara su alcance, criterios AC-NN y desglose con existingStories). No dupliques ni reescribas las existentes.',
      'Cada historia con la plantilla de historia del proyecto (pídela con "Obtener plantilla de AREX" kind story): Como / Quiero / Para, RN-NN, escenarios con Dado / Cuando / Entonces. Título: Verbo/Acción + Componente/Módulo + Beneficio.',
      'Si la épica tiene documento fuente (sourceDocument), úsalo para tomar reglas y criterios; no inventes.',
      'Guarda con "Guardar historias generadas por AREX" (epicKey y storiesJson). Si responde ok:false, corrige y vuelve a guardar.'
    ];
  }
  // v5.17.0: an epic, or a story WITHOUT epic, may have a source document to refine against.
  // v7.7.2: since v6.0.0 every generated story hangs from the epic of its functionality, and
  // the document is recorded on the EPIC, so refining a story (and its cases) stopped receiving
  // the document. Now a story falls back to its epic's document, and a case to the document of
  // the story it covers (or that story's epic).
  if (['epic', 'story', 'case'].includes(kind)) {
    const src = await sourceForRefine(String(issue.fields?.project?.id || ''), issue, kind, base.linkedStories, context);
    if (src) base.sourceDocument = { from: src.from, ...documentPart(src.text, payload?.part, 'refine') };
  }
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

/**
 * v8.26.0 — Rovo action "Guardar traducción de AREX": stores AREX's English translation of a bug
 * on the bug (issue property, written AS THE USER, so Jira itself checks they may edit it). The
 * Spanish text is never changed. The fingerprint of the Spanish title + description it was made
 * from is taken from the live bug, so an edit made later makes the translation stale.
 */
export async function arexSaveTranslation(payload, context) {
  const issueKey = keyFromPayload(payload);
  if (!KEY_RX.test(issueKey)) return { ok: false, errors: ['issueKey inválido (ejemplo: CUQ-123).'] };
  const issue = await readIssueSafe(issueKey, ['summary', 'description', 'issuetype', 'project'], [RUN_PROP]);
  if (!issue) return { ok: false, errors: [`No encontré ${issueKey} o no tienes permiso para verla.`] };
  if (kindOf(issue) === 'run') return { ok: false, errors: ['Esa clave es un Test Run: traduce la clave del bug.'] };
  const check = validateTranslation(payload || {});
  if (!check.ok) return { ok: false, errors: check.errors, howToFix: 'Corrige estos puntos y vuelve a llamar a "Guardar traducción de AREX".' };
  const value = {
    ...check.value, agent: 'AREX 5.0', createdAt: new Date().toISOString(),
    createdBy: context?.principal?.accountId || context?.accountId || null,
    sourceHash: translationSourceHash(issue.fields?.summary, issue.fields?.description)
  };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${TRANSLATION_PROP}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(value) });
  if (!res.ok) return { ok: false, errors: [res.status === 403 ? `No tienes permiso para editar ${issueKey}.` : `Jira no guardó la traducción (HTTP ${res.status}).`] };
  console.log(`[arex] translation saved ${issueKey}`);
  return { ok: true, message: `Traducción de ${issueKey} guardada. Ya se ve en el panel del bug en Test Pulse, debajo del texto en español.` };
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
    const lost = [...lostContentErrors(template, beforeSections, check.sections), ...(kind === 'case' ? [...coverageChangeErrors(beforeSections, check.sections), ...formatChangeErrors(template, beforeSections, check.sections), ...missingDataErrors(template, check.sections)] : [])];
    if (lost.length) { check.ok = false; check.errors.push(...lost); }
  }
  // v6.2.0: a new title for a test case must follow the team's rule (short, no lists).
  if (kind === 'case' && String(payload?.summary || '').trim()) {
    const advice = titleAdvice(payload.summary);
    if (!advice.ok) { check.ok = false; check.errors.push(`summary: el título no sigue el estándar. ${advice.warnings.join(' ')} ${TITLE_RULE_FOR_AGENT}`); }
  }
  if (!check.ok) {
    // v7.7.2: the reasons too (cut), so a rejection loop can be diagnosed from the logs.
    console.log(`[arex] rejected ${issueKey} kind=${kind} errors=${check.errors.length} reasons=${JSON.stringify(check.errors.map(e => String(e).slice(0, 160)))}`);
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

// v7.9.0 — test case issue types linked to a story (Test Runs and other links are left out).
const caseLinksOf = (story) => (story?.fields?.issuelinks || []).map(l => l.outwardIssue || l.inwardIssue).filter(Boolean)
  .filter(i => /test|caso|prueba/i.test(String(i.fields?.issuetype?.name || '')) && !/run|ejecuci/i.test(String(i.fields?.issuetype?.name || '')));

/**
 * v7.9.0 — what a story asks for and what its existing cases already cover.
 * Reads the linked cases' descriptions in ONE search per 100 cases (1 Jira point per case), as the
 * user, so only cases the user can see are counted.
 *
 * @param {Object} story - Story issue read with `description` and `issuelinks`.
 * @returns {Promise<{requirements: Array, existing: Array}>}
 */
async function loadStoryCoverage(story) {
  const requirements = storyRequirements(plain(story?.fields?.description));
  const known = new Set(requirements.map(r => r.id));
  const links = caseLinksOf(story).slice(0, 200);
  const texts = new Map();
  for (let i = 0; i < links.length; i += 100) {
    const keys = links.slice(i, i + 100).map(l => l.key);
    try {
      const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST', headers: JSON_HEADERS,
        body: JSON.stringify({ jql: `key in (${keys.join(',')})`, fields: ['summary', 'description', 'labels'], maxResults: 100 })
      });
      if (res.ok) ((await res.json()).issues || []).forEach(x => texts.set(x.key, `${plain(x.fields?.description).slice(0, 6000)}\n${(x.fields?.labels || []).map(l => `@${l}`).join(' ')}`));
    } catch (e) {
      console.warn(`[arex] coverage read failed ${story?.key}: ${e?.message}`);
    }
  }
  const existing = links.map(l => describeExistingCase({ key: l.key, summary: l.fields?.summary || '', text: texts.get(l.key) || '' }, known));
  return { requirements, existing };
}

/**
 * v5.8.0 — saves the cases AREX generated for a story as ONE proposal on the story (property),
 * after checking the batch: template of each case, one coverage per case, the three coverages
 * present and no duplicates of the story's existing cases. Nothing is created in Jira here.
 */
export async function arexSaveCaseBatch(payload, context) {
  const storyKey = cleanKey(payload?.storyKey || payload?.context?.jira?.issueKey);
  if (!KEY_RX.test(storyKey)) return { ok: false, errors: ['storyKey inválido (ejemplo: CUQ-45).'] };
  const story = await readIssueSafe(storyKey, ['project', 'issuetype', 'summary', 'issuelinks', 'description'], [RUN_PROP]);
  if (!story) return { ok: false, errors: [`No encontré ${storyKey} o no tienes permiso para verla.`] };
  if (kindOf(story) !== 'story') return { ok: false, errors: [`${storyKey} no es una historia de usuario: los casos se generan desde una historia.`] };
  const projectId = String(story.fields?.project?.id || '');
  const template = (await projectTemplates(projectId)).case;
  const existingTitles = (story.fields?.issuelinks || []).map(l => (l.outwardIssue || l.inwardIssue)?.fields?.summary).filter(Boolean);
  // v7.9.0: the batch completes the story's coverage (see utils/arexCoverage.js).
  const parsed = parseCoverageBatch(payload?.casesJson);
  if (!parsed.ok) return { ok: false, errors: [parsed.error], howToFix: 'Envía casesJson como {"cases": [...], "existentes": [...], "sinCaso": [...], "refinar": [...]}.' };
  const check = validateCaseBatch(template, parsed.cases, existingTitles, { coverageAcrossStory: true });
  const coverage = await loadStoryCoverage(story);
  const known = new Set(coverage.requirements.map(r => r.id));
  const existing = mergeExisting(coverage.existing, parsed.existentes.map(e => ({ ...e, covers: e.covers.filter(id => known.has(id)) })));
  const proposed = check.cases.map(c => {
    const rawCovers = refsOf(c.covers);
    return { ...c, rawCovers, covers: known.size ? rawCovers.filter(id => known.has(id)) : rawCovers };
  });
  const errors = [...check.errors, ...coverageErrors({ requirements: coverage.requirements, existing, proposed, sinCaso: parsed.sinCaso, refinar: parsed.refinar })];
  if (errors.length) {
    console.log(`[arex] batch rejected ${storyKey} cases=${proposed.length} errors=${errors.length} reasons=${errors.slice(0, 3).map(e => e.slice(0, 120)).join(' | ')}`);
    return { ok: false, errors: errors.slice(0, 25), howToFix: 'Corrige estos puntos y vuelve a llamar a "Guardar casos generados por AREX" con el lote completo.' };
  }
  // Each new case says in its Trazabilidad what it covers, so the next generation reads it.
  const hasTrace = template.sections.some(x => x.id === 'trazabilidad');
  const cases = proposed.map(({ rawCovers, ...c }) => ({
    ...c,
    sections: hasTrace ? { ...c.sections, trazabilidad: traceabilityLine(c.sections?.trazabilidad, storyKey, c.covers) } : c.sections
  }));
  const matrix = coverageMatrix(coverage.requirements, existing, cases, parsed.sinCaso);
  const refinar = parsed.refinar.map(r => ({ ...r, summary: existing.find(e => e.key === r.key)?.summary || '' }));
  if (!cases.length && !refinar.length) {
    console.log(`[arex] batch complete ${storyKey}: already covered requirements=${matrix.length}`);
    return { ok: true, message: `${storyKey} ya está cubierta al 100% (${matrix.length} RN y escenarios) con sus casos existentes. No hace falta crear casos nuevos.` };
  }
  const value = { status: 'pending', cases, coverage: matrix, refinar, agent: 'AREX 5.0', createdAt: new Date().toISOString(), createdBy: context?.principal?.accountId || context?.accountId || null };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${storyKey}/properties/${AREX_CASES_PROP}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(value) });
  if (!res.ok) return { ok: false, errors: [res.status === 403 ? `No tienes permiso para editar ${storyKey}.` : `Jira no guardó la propuesta (HTTP ${res.status}).`] };
  await addPending(projectId, { issueKey: storyKey, kind: 'cases', count: cases.length || refinar.length, createdAt: value.createdAt });
  const by = Object.keys(COVERAGES).map(k => `${cases.filter(c => c.coverage === k).length} ${COVERAGES[k].label}`).join(', ');
  console.log(`[arex] batch saved ${storyKey} cases=${cases.length} refine=${refinar.length} requirements=${matrix.length} project=${projectId}`);
  return { ok: true, message: `Propuesta de ${cases.length} casos guardada en ${storyKey} (${by}); con ella la historia queda cubierta al 100% (${matrix.length} RN y escenarios)${refinar.length ? `. Casos existentes a refinar: ${refinar.map(r => r.key).join(', ')}` : ''}. La persona elige cuáles crear y en qué carpeta desde Test Pulse (Inicio › Sugerencias de AREX o en la historia).` };
}

// ───────────── v5.9.0: Documento revisado → Backlog ─────────────
// A reviewed document is identified by a reference Test Pulse writes in the ✨ request:
//   TPDOC:<project ref>:<initiative id>:<deliverable id>
// The project comes ONLY from that reference, so generated issues are always created in the same
// Jira project as the initiative (never in another space).
const DOCREF_RX = /^TPDOC:([A-Za-z0-9_]{1,40}):([a-z0-9]{6,24}):([a-z0-9]{6,24})$/i;
const backlogKey = (ref, initiativeId, deliverableId) => `arexBacklog_${ref}_${initiativeId}_${deliverableId}`;
const BACKLOG_RULES = [
  'Lee el documento completo antes de proponer. Si es de Google Drive, ábrelo con tu conector de Google Drive usando sourceUrl.',
  'Decide el tipo: "epic" si el documento cubre varias capacidades (épica + sus historias hijas); "story" si es un cambio acotado (una sola historia).',
  'Épica: usa la plantilla epic (título "EP-NN: Nombre"). Historias: plantilla story (Como / Quiero / Para, reglas RN-NN numeradas, escenarios "Escenario N." con Dado / Cuando / Entonces).',
  'Toma las reglas, alcances y criterios del documento; lo que no esté en el documento va como "Pendiente de definición". No inventes cifras ni reglas.',
  'Todo se crea como BORRADOR pendiente de refinamiento (Definición de Ready), en el mismo proyecto. El análisis estático ya se hizo: es el reporte de hallazgos del documento.',
  'Guarda la propuesta con "Guardar backlog propuesto por AREX" (docRef y proposalJson). Si responde ok:false, corrige y vuelve a guardar.'
];
// v6.0.0: ONE epic per functionality, generated from ALL its documents.
const FEATURE_BACKLOG_RULES = [
  'Es UNA sola épica para toda la funcionalidad: lee también cada documento de relatedDocuments con rol "fuente" (llama a "Leer documento revisado para AREX" con su docRef y purpose "related", todas sus partes). Los de rol "referencia" son solo contexto: no generes alcance a partir de ellos.',
  'Qué aporta cada documento: BRD = qué y para qué (alcance, reglas, valor, fuera de alcance); Functional Spec = cómo se comporta para el usuario (de ahí salen los criterios de aceptación / escenarios); ERF = desarrollo interno de Liverpool (integraciones, servicios, datos); ERT = requisitos no funcionales, integraciones, restricciones y dependencias.',
  'Parte las historias siguiendo los pasos del User Journey (viene dentro del BRD y/o del ERF): idealmente una historia por paso, sin huecos entre pasos.',
  'Cada historia lleva "team": "interno" (la construye el equipo de Liverpool, sale del ERF) o "proveedor" (historia de VALIDACIÓN de lo que entrega el proveedor, p. ej. Enactor, para las pruebas de recepción en Liverpool; sale del BRD y la Functional Spec). El proveedor lleva su desarrollo en su propio Jira: aquí solo se valida su entrega.',
  'Si dos documentos se contradicen, no elijas uno: escribe la regla como "Pendiente de definición" y menciona la contradicción.'
];

/** Initiative + deliverable of a document reference, read from Test Pulse's storage. */
async function documentOf(docRef, context) {
  const m = String(docRef || '').trim().match(DOCREF_RX);
  if (!m) return { error: 'docRef inválido: usa la referencia que trae la petición de Test Pulse (TPDOC:…).' };
  const [, ref, initiativeId, deliverableId] = m;
  if (!(await canAccessProject(ref, context))) return { error: 'No tienes acceso a este proyecto.' };
  const initiative = await storage.get(initiativeKey(ref, initiativeId));
  const deliverable = (initiative?.phases?.design?.deliverables || []).find(d => d.id === deliverableId);
  if (!initiative || !deliverable) return { error: 'No encontré el documento revisado: puede que lo hayan quitado de la iniciativa.' };
  const generated = await storage.get(backlogKey(ref, initiativeId, deliverableId));
  return { ref, initiativeId, deliverableId, initiative, deliverable, generated };
}

/**
 * v6.0.0 — the FUNCTIONALITY a document belongs to (all the documents of phase 02 with the same
 * "Funcionalidad revisada" name) and the docRef of each of its documents.
 */
function featureOfDoc(doc) {
  const docs = doc.initiative?.phases?.design?.deliverables || [];
  const feature = groupFeatures(docs, doc.initiative?.features).find(f => f.key === featureKeyOf(doc.deliverable.name));
  const refOf = (d) => `TPDOC:${doc.ref}:${doc.initiativeId}:${d.id}`;
  return feature ? { ...feature, refOf } : null;
}
/** Other documents of the same functionality, as the agent sees them. */
function relatedDocsOf(doc, feature) {
  if (!feature) return [];
  const feeding = new Set(feature.feeding.map(d => d.id));
  return feature.docs.filter(d => d.id !== doc.deliverableId).map(d => ({
    docRef: feature.refOf(d), name: d.name, docType: docTypeOf(d.docType) || d.docType || '',
    role: feeding.has(d.id) ? 'fuente' : 'referencia', closed: docClosed(d)
  }));
}
/**
 * v6.0.0 — may the backlog (the EPIC of the functionality) be generated from this document?
 * With a tipo de desarrollo, the rules are those of the functionality (every required document
 * closed, ERT closed if it exists, no epic yet); without it, the rules of a single document.
 */
function docBacklogGate(doc, hasFile) {
  const feature = featureOfDoc(doc);
  if (feature && feature.devType) {
    const gate = featureGate(feature);
    const reasons = [...gate.reasons];
    if (!feature.feeding.some(d => sourceKind(d.sourceUrl)) && !hasFile) reasons.push('Ningún documento de la funcionalidad tiene enlace (Confluence o Google Drive) ni archivo cargado.');
    if (doc.generated && doc.generated.status === 'created') reasons.push(`El backlog de este documento ya se generó (${(doc.generated.keys || []).join(', ')}).`);
    return { ok: reasons.length === 0, reasons, feature };
  }
  return { ...backlogGate(doc.deliverable, doc.generated, hasFile), feature };
}

/** Can this person mark a document in construction as ready / back to construction? Lifecycle
 *  editors and the members of the PO team (Configuración › Equipos). */
async function canSetDocState(ref, context) {
  if (await canEditLifecycle(ref, context)) return true;
  const teams = await storage.get(lifecycleTeamsKey(ref));
  return (Array.isArray(teams?.members) ? teams.members : []).some(m => m?.accountId === context?.accountId && m?.team === 'po');
}

export async function arexSaveDocReview(payload, context) {
  const doc = await documentOf(payload?.docRef, context);
  if (doc.error) return { ok: false, errors: [doc.error] };
  const d = doc.deliverable;
  if (!['construction', 'findings'].includes(d.kind)) return { ok: false, errors: ['Ese entregable no es un documento revisado ni en construcción.'] };
  if (d.kind === 'construction' && d.docState === 'reviewed') return { ok: false, errors: ['El documento ya está marcado como Revisado.'] };
  const kind = sourceKind(d.sourceUrl);
  // Text to verify the evidence: the Confluence page or the uploaded file (v5.13.0). Only a Drive
  // document without an uploaded file stays unverified.
  const src = await sourceTextOf(doc);
  if (src?.error) return { ok: false, errors: [src.error] };
  if (!src && kind !== 'drive') return { ok: false, errors: ['El documento no tiene enlace ni archivo cargado.'] };
  const docText = src ? src.text : null;
  const version = src ? src.version : null;
  const check = validateDocReview(payload?.findingsJson, docText);
  if (!check.ok) {
    console.log(`[arex] doc round rejected doc=${doc.deliverableId} errors=${check.errors.length}`);
    return { ok: false, errors: check.errors.slice(0, 25), howToFix: 'Corrige estos puntos (las evidencias deben ser texto exacto del documento) y vuelve a guardar la ronda.' };
  }
  const key = docReviewKey(doc.ref, doc.initiativeId, doc.deliverableId);
  const record = (await storage.get(key)) || { rounds: [], findings: [] };
  const n = record.rounds.length + 1;
  const merged = mergeRound(record.findings, check.findings, n);
  const round = { n, at: new Date().toISOString(), by: context?.accountId || null, version, verified: Boolean(src), maturity: merged.maturity, result: merged.result, counts: merged.counts, open: openFindingsOf(merged.findings).length };
  await storage.set(key, { rounds: [...record.rounds, round].slice(-30), findings: merged.findings.slice(0, 200) });
  const projectId = await projectIdOf(doc.ref);
  await addPending(projectId, { issueKey: `DOC-${String(doc.deliverableId).toUpperCase()}`, kind: 'docreview', docRef: String(payload.docRef).trim(), summary: `Ronda ${n} de "${d.name}"`, count: round.open, createdAt: round.at });
  // v5.12.0: the findings report in Confluence follows every round (created on the first one).
  let report;
  try { report = await writeReportForDoc(doc, { rounds: [...record.rounds, round], findings: merged.findings }); }
  catch (e) { report = { error: e?.message || 'No se pudo escribir el reporte en Confluence.' }; }
  console.log(`[arex] doc round saved doc=${doc.deliverableId} round=${n} open=${round.open} new=${merged.counts.nuevos} resolved=${merged.counts.resueltos} report=${report.ok ? (report.created ? 'created' : 'updated') : 'failed'}`);
  const reportNote = report.ok ? (report.created ? ` Se creó el reporte de hallazgos en Confluence: ${report.url}` : ' El reporte de hallazgos en Confluence se actualizó.') : ` La ronda se guardó, pero el reporte en Confluence no se actualizó: ${report.error}`;
  return { ok: true, message: `Ronda ${n} guardada: ${round.open} hallazgo(s) abiertos (${merged.counts.nuevos} nuevos, ${merged.counts.abiertos} siguen, ${merged.counts.resueltos} resueltos), madurez ${merged.maturity} %, resultado ${merged.result}${!src ? ' (evidencias no verificadas: documento de Google Drive sin archivo cargado)' : ''}.${reportNote} Se revisa en Test Pulse › Ciclo de vida › 02 Diseñar.` };
}

/**
 * v5.12.0 — keeps the findings report in Confluence up to date with the AREX rounds of a document.
 * If the document has no report page yet, it is CREATED (as a child of the source document when
 * that is in Confluence, otherwise under the "página padre para los reportes" of Configuración)
 * and linked to the document. Everything AS THE USER: Confluence decides whether they may create
 * or edit there. Returns { ok, created, url, version } or { error }.
 */
/** Report body with sections 4 and 7 recomputed from its findings (see writeReportForDoc). */
const withSummaries = (value) => applyReportChanges(value, { summaries: true }).value;

async function writeReportForDoc(doc, record) {
  const d = doc.deliverable;
  const round = record.rounds[record.rounds.length - 1];
  const now = new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City', day: '2-digit', month: '2-digit', year: 'numeric' });
  const meta = { docType: d.docType || '', documentName: d.name, version: round?.version ? String(round.version) : `Ronda ${round?.n || 1}`, initiative: doc.initiative?.name || '', date: now, result: round?.result || '', sourceUrl: d.sourceUrl || '' };
  const reportId = pageIdOf(d.url || '');
  if (reportId) {
    const getRes = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${reportId}?body-format=storage`, { headers: { Accept: 'application/json' } });
    if (!getRes.ok) return { error: getRes.status === 404 ? 'La página del reporte no existe o no tienes permiso para verla.' : `Confluence no permitió leer el reporte (HTTP ${getRes.status}).` };
    const page = await getRes.json();
    // v8.20.0: what the team closed in section 9 is kept in the AREX record first.
    record = (await syncTeamAttention(doc, page?.body?.storage?.value || '', record)) || record;
    // v7.1.2: sections 4 (executive summary) and 7 (open questions by role) are recomputed from
    // the findings just written, with their status in section 9. Before, they kept what the
    // empty template said ("No se registraron hallazgos" / "todos están atendidos"). Only
    // sections Test Pulse wrote (or still empty / "[placeholder]") are rewritten.
    const value = withSummaries(refreshReportHeader(mergeReportStorage(page?.body?.storage?.value || '', record.findings || []).value, meta));
    const putRes = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${reportId}`, {
      method: 'PUT', headers: JSON_HEADERS,
      body: JSON.stringify({ id: String(reportId), status: 'current', title: page.title, body: { representation: 'storage', value }, version: { number: Number(page?.version?.number || 0) + 1, message: `Test Pulse · AREX 5.0: hallazgos de la ronda ${round?.n || ''}` } })
    });
    if (!putRes.ok) return { error: putRes.status === 403 ? 'No tienes permiso para editar la página del reporte en Confluence.' : putRes.status === 409 ? 'Alguien editó el reporte al mismo tiempo; vuelve a intentarlo.' : `Confluence no guardó el reporte (HTTP ${putRes.status}).` };
    const saved = await putRes.json().catch(() => ({}));
    return { ok: true, created: false, url: d.url, version: saved?.version?.number || null };
  }
  // No report yet → create it.
  const projectId = await projectIdOf(doc.ref);
  const cfg = sanitizeKnowledge(await storage.get(knowledgeKey(projectId)));
  const parentId = sourceKind(d.sourceUrl) === 'confluence' ? pageIdOf(d.sourceUrl) : pageIdOf(cfg.reportParentUrl || '');
  if (!parentId) return { error: 'El documento no tiene página de reporte y no hay dónde crearla: configura la "Página padre para los reportes" en Configuración › AREX 5.0 (o liga una página de reporte al documento).' };
  const parentRes = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${parentId}`, { headers: { Accept: 'application/json' } });
  if (!parentRes.ok) return { error: `No se pudo leer la página padre del reporte (HTTP ${parentRes.status}).` };
  const parent = await parentRes.json();
  // v6.0.0: a new report is built on the team's TEMPLATE (CU2), not the old minimal page.
  const tpl = await reportTemplateBody(projectId);
  const body = withSummaries(mergeReportStorage(fillTemplate(tpl.body, { documentType: d.docType || '', documentName: d.name, version: meta.version, initiative: meta.initiative, date: now, sourceUrl: d.sourceUrl || '', result: meta.result || 'EN ANÁLISIS' }), record.findings || []).value);
  const create = (title) => api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ spaceId: String(parent.spaceId), status: 'current', title, parentId: String(parentId), body: { representation: 'storage', value: body } })
  });
  let res = await create(`Hallazgos · ${d.name}`.slice(0, 255));
  // A page with that title may already exist in the space: retry once with the date.
  if (res.status === 400 || res.status === 409) res = await create(`Hallazgos · ${d.name} (${now})`.slice(0, 255));
  if (!res.ok) return { error: res.status === 403 ? 'No tienes permiso para crear páginas en ese espacio de Confluence.' : `Confluence no creó el reporte (HTTP ${res.status}).` };
  const page = await res.json();
  const url = `${page?._links?.base || ''}${page?._links?.webui || ''}` || '';
  // Link the new report to the document (Ciclo de vida storage).
  const key = initiativeKey(doc.ref, doc.initiativeId);
  const initiative = await storage.get(key);
  const target = initiative?.phases?.design?.deliverables?.find(x => x.id === doc.deliverableId);
  if (target && url) { target.url = url; initiative.updatedAt = new Date().toISOString(); await storage.set(key, initiative); }
  return { ok: true, created: true, url, version: page?.version?.number || 1 };
}

// Page id of the team template "Template de Hallazgos de QA Estático para Documentación
// Funcional" (space CU2), used when Configuración › AREX 5.0 has no other template page.
const DEFAULT_TEMPLATE_PAGE_ID = '2718892142';
/**
 * v6.0.0 — body of the findings-report TEMPLATE: the page configured in Configuración › AREX 5.0,
 * else the CU2 template, else the built-in copy (same sections) when the page cannot be read.
 * Returns { body, source: 'confluence' | 'builtin', cfg }.
 */
async function reportTemplateBody(projectId) {
  const cfg = sanitizeKnowledge(await storage.get(knowledgeKey(projectId)));
  const id = pageIdOf(cfg.reportTemplateUrl || '') || DEFAULT_TEMPLATE_PAGE_ID;
  try {
    const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}?body-format=storage`, { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const body = (await res.json())?.body?.storage?.value || '';
      if (/<table\b/i.test(body)) return { body, source: 'confluence', cfg };
    }
  } catch (_) { /* fall back to the built-in copy */ }
  return { body: DEFAULT_TEMPLATE, source: 'builtin', cfg };
}

// v5.13.0 — text of an UPLOADED document file (extracted in the browser; the file is not kept),
// for documents AREX cannot read from Google Drive. Stored in chunks (storage values are limited).
const docTextMetaKey = (ref, ini, del) => `arexDocTextMeta_${ref}_${ini}_${del}`;
const docTextChunkKey = (ref, ini, del, i) => `arexDocText_${ref}_${ini}_${del}_${i}`;
const DOC_TEXT_CHUNK = 50000;
// v8.6.0: a document can have several files (utils/docFiles.js). Chunks of a file added since 8.6
// carry its id; the single file of before 8.6 (id '') keeps its old keys.
const fileChunkKey = (doc, f, i) => (f.id ? `arexDocText_${doc.ref}_${doc.initiativeId}_${doc.deliverableId}_${f.id}_${i}` : docTextChunkKey(doc.ref, doc.initiativeId, doc.deliverableId, i));
async function deleteFileChunks(doc, f) {
  for (let i = 0; i < f.chunks; i++) await storage.delete(fileChunkKey(doc, f, i));
}
async function readDocFile(doc) {
  const meta = await storage.get(docTextMetaKey(doc.ref, doc.initiativeId, doc.deliverableId));
  const files = filesOfMeta(meta);
  if (!files.length) return null;
  const parts = [];
  for (const f of files) {
    const chunks = [];
    for (let i = 0; i < f.chunks; i++) chunks.push((await storage.get(fileChunkKey(doc, f, i))) || '');
    parts.push({ filename: f.filename, text: chunks.join('') });
  }
  return { ...metaOfFiles(files), text: joinFileTexts(parts) };
}
/** Source text of a document for AREX: the Confluence page or, if not in Confluence, the uploaded file. */
async function sourceTextOf(doc) {
  const d = doc.deliverable;
  const file = await readDocFile(doc);
  if (sourceKind(d.sourceUrl) === 'confluence') {
    const page = await readConfluenceText(d.sourceUrl);
    // v5.13.1: if the Confluence page cannot be read (permissions…), the uploaded file is used.
    // v5.16.0: also when the page has almost no text (its content is an attachment) and a file
    // (uploaded or taken from that attachment) is loaded.
    if (!page.error && !(file && String(page.text || '').trim().length < 200)) return { text: page.text, version: page.version ? String(page.version) : null, from: 'confluence' };
    if (!file) return { error: page.error };
  }
  if (file) return { text: file.text, version: `archivo ${file.filename} (${String(file.uploadedAt).slice(0, 10)})`, from: 'file', filename: file.filename };
  return null;
}

// v5.17.0 — SOURCE document of an epic / story without epic, used when refining it: an attached
// file (text only) or, for backlog generated by AREX, the reviewed document it came from.
const refSourceMetaKey = (projectId, issueKey) => `arexRefSourceMeta_${projectId}_${issueKey}`;
const refSourceChunkKey = (projectId, issueKey, i) => `arexRefSource_${projectId}_${issueKey}_${i}`;
const originKey = (projectId, issueKey) => `arexOrigin_${projectId}_${issueKey}`;
async function sourceForIssue(projectId, issueKey, context) {
  const meta = await storage.get(refSourceMetaKey(projectId, issueKey));
  if (meta?.chunks) {
    const parts = [];
    for (let i = 0; i < meta.chunks; i++) parts.push((await storage.get(refSourceChunkKey(projectId, issueKey, i))) || '');
    return { text: parts.join(''), from: `archivo adjuntado para refinar: ${meta.filename}` };
  }
  const origin = await storage.get(originKey(projectId, issueKey));
  if (origin?.docRef) {
    const doc = await documentOf(origin.docRef, context);
    if (!doc.error) {
      const src = await sourceTextOf(doc);
      if (src?.text) return { text: src.text, from: `documento revisado del que se generó: ${doc.deliverable.name}` };
    }
  }
  return null;
}

/**
 * v7.7.2 — source document for a refinement: the issue's own; for a story, its epic's; for a
 * case, the one of the first linked story that has one (the story's own, else its epic's).
 * Returns { text, from } or null. Reads at most a few storage keys and Jira issues.
 */
async function sourceForRefine(projectId, issue, kind, linkedStories, context) {
  const own = await sourceForIssue(projectId, issue.key, context);
  if (own) return own;
  const viaEpic = async (epicKey, label) => {
    if (!epicKey) return null;
    const src = await sourceForIssue(projectId, epicKey, context);
    return src ? { text: src.text, from: `${src.from} (${label})` } : null;
  };
  if (kind === 'story') return viaEpic(issue.fields?.parent?.key, `de la épica ${issue.fields?.parent?.key}`);
  if (kind === 'case') {
    for (const st of (linkedStories || []).slice(0, 3)) {
      const src = await sourceForIssue(projectId, st.key, context);
      if (src) return { text: src.text, from: `${src.from} (de la historia ${st.key})` };
      const fromEpic = await viaEpic(st.parentKey, `de la épica ${st.parentKey} de la historia ${st.key}`);
      if (fromEpic) return fromEpic;
    }
  }
  return null;
}

/** Text of a Confluence page (source document), read as the user. */
async function readConfluenceText(url) {
  const id = (String(url).match(/\/pages\/(\d+)/) || String(url).match(/pageId=(\d+)/) || [])[1];
  if (!id) return { error: 'El enlace de Confluence no trae el número de página (usa el enlace completo …/pages/123456/…).' };
  try {
    const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}?body-format=storage`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return { error: `Confluence no permitió leer la página (HTTP ${res.status}).` };
    const page = await res.json();
    // v5.15.0: the whole document (up to 300 000 characters); the agent reads it in parts.
    return { title: String(page?.title || ''), version: page?.version?.number || null, text: storageToText(page?.body?.storage?.value || '').slice(0, 300000) };
  } catch (e) { return { error: 'No se pudo consultar Confluence.' }; }
}

// v5.11.0 — rounds of a document in construction.
const docReviewKey = (ref, initiativeId, deliverableId) => `arexDocReview_${ref}_${initiativeId}_${deliverableId}`;

/**
 * v8.20.0 — the team's attention status of each AREX finding, read ONLY from section 9 ("Estado de
 * atención de hallazgos") of the findings report page, is copied into the document's AREX record,
 * so Ciclo de vida, the rounds and the next AREX round treat findings the team closed as attended.
 * `pageHtml` = the page body (storage format) already read by the caller (no extra Confluence
 * call). The last round's "open" count is recomputed. Saves only when something changed.
 * Returns the (possibly updated) record, or null when the document has no AREX rounds.
 */
export async function syncTeamAttention(doc, pageHtml, record = null) {
  const key = docReviewKey(doc.ref, doc.initiativeId, doc.deliverableId);
  const rec = record || (await storage.get(key));
  if (!rec?.rounds?.length || !Array.isArray(rec.findings)) return rec || null;
  const inSection9 = readReportWorkspace(String(pageHtml || '')).findings.filter(f => f.inAttention).map(f => ({ id: f.id, closed: f.closed }));
  const { findings, changed } = applyTeamAttention(rec.findings, inSection9);
  if (!changed) return rec;
  const rounds = rec.rounds.slice();
  const last = { ...rounds[rounds.length - 1], open: openFindingsOf(findings).length };
  rounds[rounds.length - 1] = last;
  const next = { ...rec, rounds, findings };
  await storage.set(key, next);
  console.log(`[arex] team attention synced doc=${doc.deliverableId} open=${last.open}`);
  return next;
}
const DOC_REVIEW_RULES = [
  'Análisis estático (shift-left) de un documento EN CONSTRUCCIÓN: analiza lo que ya existe; no penalices secciones que el documento aún no pretende cubrir salvo que sean necesarias (márcalas como Incompleto con impacto acorde).',
  'Cada hallazgo: tipo, impacto, area responsable (PO, Técnico, Infra, UAT, Negocio, QA), seccion, evidencia (cita TEXTUAL o "(falta)"), descripcion, recomendacion y, si aplica, fuente de la base de conocimiento.',
  'Revisa previousOpenFindings: si un hallazgo sigue presente, repórtalo de nuevo con la MISMA evidencia (Test Pulse conserva su ID); si ya se corrigió, no lo repitas (Test Pulse lo marca como resuelto).',
  'Consulta la base de conocimiento antes de afirmar reglas de negocio. No inventes requisitos: lo que no esté se reporta como faltante o duda.',
  'Guarda la ronda con "Guardar ronda de análisis del documento" (docRef y findingsJson). Si responde ok:false, corrige y vuelve a guardar.'
];
/**
 * v6.0.0 — extra review rules: the User Journey inside the BRD / ERF, and the cross-document check
 * against the other documents of the same functionality.
 */
function reviewExtraRules(deliverable, feature) {
  const rules = [];
  const type = docTypeOf(deliverable.docType);
  if (USER_JOURNEY_TYPES.includes(type)) {
    rules.push(`Este ${type} debe traer su USER JOURNEY: actor, pasos en orden y resultado esperado de cada paso. Si falta o está incompleto, repórtalo como tipo "Incompleto" (vacío de información), seccion "User Journey", impacto Alto, area PO.`);
  }
  if (feature && feature.docs.length > 1) {
    rules.push('Revisión cruzada: lee los documentos de relatedDocuments (llama a "Leer documento revisado para AREX" con su docRef y purpose "related") y reporta como tipo "Inconsistencia" (contradicción entre documentos) cada regla, monto, flujo o paso del User Journey que choque con ESTE documento. La evidencia es la cita textual de ESTE documento; en la descripción menciona el otro documento y su sección.');
  }
  return rules;
}

/**
 * v5.15.0 — one part of a long document for the agent. A document longer than ~35 000 characters
 * is read in parts (part 1 of N, 2 of N…); the agent must read all of them before saving.
 */
function documentPart(text, partInput, mode) {
  const parts = splitParts(text);
  const total = parts.length || 1;
  const part = Math.min(total, Math.max(1, parseInt(partInput, 10) || 1));
  const out = { text: parts[part - 1] || '', part, parts: total };
  if (total > 1 && mode === 'refine') {
    out.readingInstruction = part < total
      ? `El documento fuente tiene ${total} partes y estás leyendo la ${part}. Antes de guardar la sugerencia, vuelve a llamar a "Leer incidencia para AREX" con el mismo issueKey y part ${part + 1}, hasta la parte ${total}.`
      : `Esta es la última parte del documento fuente (${part} de ${total}). Ya puedes guardar la sugerencia.`;
  } else if (total > 1 && mode === 'related') {
    // v6.0.0: another document of the same functionality.
    out.readingInstruction = part < total
      ? `Este documento relacionado tiene ${total} partes y estás leyendo la ${part}. Vuelve a llamar a "Leer documento revisado para AREX" con el mismo docRef, purpose "related" y part ${part + 1}, hasta la parte ${total}.`
      : `Esta es la última parte del documento relacionado (${part} de ${total}).`;
  } else if (total > 1) {
    out.readingInstruction = part < total
      ? `Este documento tiene ${total} partes y estás leyendo la ${part}. Antes de ${mode === 'review' ? 'guardar la ronda' : 'guardar la propuesta'}, vuelve a llamar a "Leer documento revisado para AREX" con el mismo docRef${mode === 'review' ? ', purpose "review"' : ''} y part ${part + 1}, hasta leer la parte ${total}. Luego guarda UNA sola ${mode === 'review' ? 'ronda con los hallazgos de todo el documento' : 'propuesta con todo el documento'}.`
      : `Esta es la última parte (${part} de ${total}). Ya puedes ${mode === 'review' ? 'guardar UNA sola ronda con los hallazgos de todo el documento' : 'guardar la propuesta'}.`;
  }
  return out;
}

export async function arexGetDocument(payload, context) {
  const doc = await documentOf(payload?.docRef, context);
  if (doc.error) return { error: doc.error };
  const { deliverable, generated, ref, initiative } = doc;
  const feature = featureOfDoc(doc);
  // v6.0.0: another document of the same functionality, read only for its text (no rules).
  if (payload?.purpose === 'related') {
    const src = await sourceTextOf(doc);
    const out = { mode: 'related', document: deliverable.name, docType: docTypeOf(deliverable.docType) || deliverable.docType || '', sourceUrl: deliverable.sourceUrl || '' };
    if (src?.text) out.content = { ...documentPart(src.text, payload?.part, 'related'), from: src.from === 'file' ? `archivo cargado en Test Pulse: ${src.filename}` : 'Confluence' };
    else if (src?.error) out.content = { error: src.error };
    else if (sourceKind(deliverable.sourceUrl) === 'drive') out.content = { note: 'Documento de Google Drive: léelo con tu conector de Google Drive usando sourceUrl.' };
    else out.content = { note: 'El documento no tiene enlace ni archivo cargado.' };
    console.log(`[arex] related doc read doc=${doc.deliverableId}`);
    return out;
  }
  // v5.11.1: rounds also work on an existing reviewed document (purpose 'review'), not only on
  // documents registered as 'en construcción'.
  // v5.18.0: a reviewed document in construction can also be read for the backlog (purpose 'backlog').
  if ((deliverable.kind === 'construction' && payload?.purpose !== 'backlog') || payload?.purpose === 'review') {
    // Static review in rounds (v5.11.0) instead of backlog generation.
    const kind = sourceKind(deliverable.sourceUrl);
    const record = (await storage.get(docReviewKey(ref, doc.initiativeId, doc.deliverableId))) || { rounds: [], findings: [] };
    const out = {
      mode: 'review', document: deliverable.name, docType: deliverable.docType || '', initiative: initiative.name,
      state: deliverable.kind === 'construction' ? (deliverable.docState || 'building') : 'reviewing', areas: deliverable.areas || [], sourceUrl: deliverable.sourceUrl || '', sourceKind: kind,
      round: record.rounds.length + 1,
      previousOpenFindings: openFindingsOf(record.findings).map(f => ({ id: f.id, tipo: f.tipo, impacto: f.impacto, area: f.area, seccion: f.seccion, evidencia: f.evidencia })),
      rules: [...DOC_REVIEW_RULES, ...reviewExtraRules(deliverable, feature)], allowedAreas: DOC_AREAS,
      // v6.0.0: the other documents of the same functionality, for the cross-document check.
      functionality: feature ? { name: feature.name, devType: feature.devType ? DEV_TYPES[feature.devType].label : 'sin definir' } : null,
      relatedDocuments: relatedDocsOf(doc, feature)
    };
    const src = await sourceTextOf(doc);
    if (deliverable.kind === 'construction' && deliverable.docState === 'reviewed') out.stop = 'El documento ya está marcado como Revisado: no hace falta otra ronda.';
    else if (src?.text) out.content = { ...documentPart(src.text, payload?.part, 'review'), from: src.from === 'file' ? `archivo cargado en Test Pulse: ${src.filename}` : 'Confluence' };
    // The previous findings are needed only once (with part 1).
    if (out.content?.part > 1) delete out.previousOpenFindings;
    else if (src?.error) out.content = { error: src.error };
    else if (kind === 'drive') out.content = { note: 'Documento de Google Drive: léelo con tu conector de Google Drive usando sourceUrl. Test Pulse no puede verificar las evidencias: cópialas con mucho cuidado. (Si no puedes abrirlo, pide que carguen el archivo en Test Pulse.)' };
    else out.stop = 'El documento no tiene enlace ni archivo cargado: liga su enlace o carga el archivo (.docx, .pdf) en Test Pulse.';
    console.log(`[arex] doc review read doc=${doc.deliverableId} round=${out.round} source=${kind || 'none'}`);
    return out;
  }
  const file = await readDocFile(doc);
  const fullGate = docBacklogGate(doc, Boolean(file));
  const gate = { ok: fullGate.ok, reasons: fullGate.reasons };
  const kind = sourceKind(deliverable.sourceUrl);
  const projectId = await projectIdOf(ref);
  const templates = await projectTemplates(projectId);
  const withFeature = Boolean(feature && feature.devType);
  const out = {
    document: deliverable.name, docType: deliverable.docType || '', initiative: initiative.name,
    sourceUrl: deliverable.sourceUrl || '', sourceKind: kind,
    review: { totals: deliverable.report?.totals || null, maturityPct: deliverable.report?.maturityPct ?? null },
    gate, templates: { epic: templateForAgent('epic', templates.epic), story: templateForAgent('story', templates.story) },
    rules: withFeature ? [...BACKLOG_RULES, ...FEATURE_BACKLOG_RULES] : BACKLOG_RULES
  };
  if (withFeature) {
    out.functionality = { name: feature.name, devType: DEV_TYPES[feature.devType].label, devTypeHint: DEV_TYPES[feature.devType].hint, defaultTeam: feature.devType === 'proveedor' ? 'proveedor' : feature.devType === 'interno' ? 'interno' : 'interno o proveedor según el documento' };
    out.relatedDocuments = relatedDocsOf(doc, feature);
  }
  if (!gate.ok) out.stop = 'No generes el backlog: el documento no cumple las reglas (gate.reasons). Explícale al usuario qué falta.';
  else if (kind === 'confluence') {
    const page = await readConfluenceText(deliverable.sourceUrl);
    out.content = page.error ? page : { title: page.title, ...documentPart(page.text, payload?.part, 'backlog') };
  }
  else if (file) out.content = { ...documentPart(file.text, payload?.part, 'backlog'), from: `archivo cargado en Test Pulse: ${file.filename}` };
  else if (kind === 'drive') out.content = { note: 'Documento de Google Drive: léelo con tu conector de Google Drive usando sourceUrl (Test Pulse no lo lee directamente).' };
  console.log(`[arex] document read init=${doc.initiativeId} doc=${doc.deliverableId} gate=${gate.ok} source=${kind || 'none'}`);
  return out;
}

export async function arexSaveBacklog(payload, context) {
  const doc = await documentOf(payload?.docRef, context);
  if (doc.error) return { ok: false, errors: [doc.error] };
  const gate = docBacklogGate(doc, Boolean(await storage.get(docTextMetaKey(doc.ref, doc.initiativeId, doc.deliverableId))));
  if (!gate.ok) return { ok: false, errors: gate.reasons, howToFix: 'La funcionalidad o el documento no cumple las reglas; no se puede guardar el backlog.' };
  const projectId = await projectIdOf(doc.ref);
  const templates = await projectTemplates(projectId);
  const check = validateBacklogProposal(templates, payload?.proposalJson);
  // v6.0.0: who builds each story. Proveedor / Interno functionalities have a single team; a mixed
  // one needs it said story by story.
  const devType = gate.feature?.devType || '';
  if (check.ok && check.proposal.type === 'epic') {
    for (const [i, st] of check.proposal.stories.entries()) {
      if (!st.team && devType === 'proveedor') st.team = 'proveedor';
      if (!st.team && devType === 'interno') st.team = 'interno';
      if (!st.team && devType === 'mixto') { check.ok = false; check.errors.push(`Historia ${i + 1}: indica "team": "interno" (equipo de Liverpool, del ERF) o "proveedor" (validación de lo que entrega el proveedor, del BRD / Functional Spec).`); }
    }
  }
  if (!check.ok) {
    console.log(`[arex] backlog rejected doc=${doc.deliverableId} errors=${check.errors.length}`);
    return { ok: false, errors: check.errors.slice(0, 25), howToFix: 'Corrige estos puntos y vuelve a llamar a "Guardar backlog propuesto por AREX" con la propuesta completa.' };
  }
  const value = { status: 'pending', proposal: check.proposal, createdAt: new Date().toISOString(), createdBy: context?.principal?.accountId || context?.accountId || null };
  await storage.set(backlogKey(doc.ref, doc.initiativeId, doc.deliverableId), value);
  const count = check.proposal.type === 'epic' ? 1 + check.proposal.stories.length : 1;
  await addPending(projectId, { issueKey: `DOC-${String(doc.deliverableId).toUpperCase()}`, kind: 'backlog', docRef: String(payload.docRef).trim(), summary: `Backlog de "${doc.deliverable.name}"`, count, createdAt: value.createdAt });
  console.log(`[arex] backlog saved doc=${doc.deliverableId} type=${check.proposal.type} items=${count}`);
  return { ok: true, message: `Propuesta guardada (${check.proposal.type === 'epic' ? `1 épica y ${check.proposal.stories.length} historias` : '1 historia'}). Todavía no está en Jira: la persona la revisa y la crea en Test Pulse › Ciclo de vida › 02 Diseñar, con "Ver épica propuesta" en su funcionalidad (o "Ver backlog propuesto" en la fila del documento); se crea como borrador en el mismo proyecto y entonces aparece en 03 Construir.` };
}

// ───────────── v5.10.0: knowledge base + static review ─────────────
const knowledgeKey = (projectId) => `arexKnowledge_${projectId}`;
// v5.14.0: knowledge-base FILES (Excel, CSV, Word, PDF…): only their text, extracted in the browser.
const kbFilesKey = (projectId) => `arexKbFiles_${projectId}`;
const kbChunkKey = (projectId, id, i) => `arexKbFile_${projectId}_${id}_${i}`;
const MAX_KB_FILES = 20; // v5.16.0: page attachments also become knowledge files
const KB_CHUNK = 50000;
const STATIC_PROP = 'testpulse-arex-static';
const MAX_KB_PAGES = 25;
const STATIC_RULES = [
  'Análisis estático (shift-left) de la historia: revisa ambigüedad, información incompleta, inconsistencias, criterios no verificables, reglas o dependencias faltantes y redacción.',
  'Cada hallazgo: tipo, impacto (Crítico / Alto / Medio / Bajo), seccion (de la plantilla de historia), evidencia, descripcion y recomendacion.',
  'EVIDENCIA = cita TEXTUAL de la historia (copia exacta). Para lo que FALTA (Incompleto, Regla faltante, Dependencia no identificada) la evidencia es "(falta)" y seccion indica dónde falta. Test Pulse rechaza citas que no estén en la historia.',
  'Antes de afirmar algo del negocio, consulta "Consultar base de conocimiento de AREX". Si un hallazgo se basa en una regla de negocio, pon en fuente el título y enlace de la página. Si no hay fuente, no lo afirmes: márcalo como duda (Ambigüedad) y pide definirlo.',
  'No reescribas la historia ni propongas soluciones técnicas: solo hallazgos y recomendaciones. Si no hay hallazgos, envía un arreglo vacío.',
  'Guarda con "Guardar análisis estático de AREX" (storyKey y findingsJson). Si responde ok:false, corrige y vuelve a guardar.'
];

/** Project id of the issue or document the agent is working on. */
async function projectOfRequest(payload, context) {
  if (payload?.docRef) { const d = await documentOf(payload.docRef, context); return d.error ? null : projectIdOf(d.ref); }
  const key = cleanKey(payload?.issueKey || payload?.context?.jira?.issueKey);
  if (!KEY_RX.test(key)) return null;
  const issue = await readIssueSafe(key, ['project']);
  return issue?.fields?.project?.id ? String(issue.fields.project.id) : null;
}

/** Text of the knowledge-base pages, read AS THE USER on every request (never cached between
 *  people: someone without access to a page never gets its content). */
async function knowledgePages(projectId) {
  const cfg = sanitizeKnowledge(await storage.get(knowledgeKey(projectId)));
  const ids = [];
  for (const p of cfg.pages) {
    const id = pageIdOf(p.url);
    if (!id || ids.includes(id)) continue;
    ids.push(id);
    if (cfg.includeChildren && ids.length < MAX_KB_PAGES) {
      try {
        const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}/children?limit=25`, { headers: { Accept: 'application/json' } });
        if (res.ok) ((await res.json()).results || []).forEach(c => { if (c?.id && !ids.includes(String(c.id))) ids.push(String(c.id)); });
      } catch (_) { /* children are optional */ }
    }
  }
  const pages = [];
  for (let i = 0; i < Math.min(ids.length, MAX_KB_PAGES); i += 5) {
    const batch = await Promise.all(ids.slice(i, i + 5).map(async (id) => {
      try {
        const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}?body-format=storage`, { headers: { Accept: 'application/json' } });
        if (!res.ok) return null;
        const page = await res.json();
        const base = page?._links?.base || '';
        return { title: String(page?.title || ''), url: `${base}${page?._links?.webui || ''}` || '', text: storageToText(page?.body?.storage?.value || '').slice(0, 80000) };
      } catch (_) { return null; }
    }));
    pages.push(...batch.filter(Boolean));
  }
  // v5.14.0: uploaded files join the pages (cited by their file name).
  const files = (await storage.get(kbFilesKey(projectId))) || [];
  for (const f of files) {
    const parts = [];
    for (let i = 0; i < f.chunks; i++) parts.push((await storage.get(kbChunkKey(projectId, f.id, i))) || '');
    pages.push({ title: `Archivo: ${f.filename}`, url: '', text: parts.join(''), file: true });
  }
  return { configured: cfg.pages.length + files.length, pages };
}

export async function arexSearchKnowledge(payload, context) {
  const projectId = await projectOfRequest(payload, context);
  if (!projectId) return { error: 'Indica issueKey (o docRef) para saber de qué proyecto es la base de conocimiento.' };
  const question = String(payload?.query || '').trim().slice(0, 300);
  if (!question) return { error: 'Indica qué buscar (query).' };
  const { configured, pages } = await knowledgePages(projectId);
  if (!configured) return { results: [], note: 'El proyecto no tiene base de conocimiento configurada (Configuración › AREX 5.0). No afirmes reglas de negocio sin fuente: márcalas como "Pendiente de definición".' };
  // Files are cited by name (they have no link).
  const results = rankPassages(question, pages, 6);
  console.log(`[arex] knowledge project=${projectId} pages=${pages.length} results=${results.length}`);
  return results.length
    ? { results, note: 'Cita la página (title y url) de lo que uses. Si estas fuentes no responden la pregunta, no lo afirmes.' }
    : { results: [], note: 'No hay información sobre esto en la base de conocimiento. No lo afirmes: márcalo como "Pendiente de definición".' };
}

export async function arexSaveStaticReview(payload, context) {
  const storyKey = cleanKey(payload?.storyKey || payload?.context?.jira?.issueKey);
  if (!KEY_RX.test(storyKey)) return { ok: false, errors: ['storyKey inválido (ejemplo: CUQ-45).'] };
  const story = await readIssueSafe(storyKey, ['project', 'issuetype', 'summary', 'description', 'labels'], [RUN_PROP]);
  if (!story) return { ok: false, errors: [`No encontré ${storyKey} o no tienes permiso para verla.`] };
  if (kindOf(story) !== 'story') return { ok: false, errors: [`${storyKey} no es una historia de usuario.`] };
  if ((story.fields?.labels || []).includes(GENERATED_LABEL)) return { ok: false, errors: [`${storyKey} se generó desde un documento revisado: su análisis estático es el reporte de hallazgos del documento. Lo que corresponde es refinarla (Definición de Ready).`] };
  const projectId = String(story.fields?.project?.id || '');
  const template = (await projectTemplates(projectId)).story;
  const storyText = `${story.fields?.summary || ''}\n${adfToAgentText(story.fields?.description)}`;
  const check = validateStaticReview(payload?.findingsJson, storyText, template.sections.map(x => x.label));
  if (!check.ok) {
    console.log(`[arex] static rejected ${storyKey} errors=${check.errors.length}`);
    return { ok: false, errors: check.errors.slice(0, 25), howToFix: 'Corrige estos puntos (las evidencias deben ser texto exacto de la historia) y vuelve a llamar a "Guardar análisis estático de AREX".' };
  }
  const value = { status: 'pending', findings: check.findings, result: check.result, maturity: check.maturity, createdAt: new Date().toISOString(), createdBy: context?.principal?.accountId || context?.accountId || null };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${storyKey}/properties/${STATIC_PROP}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(value) });
  if (!res.ok) return { ok: false, errors: [res.status === 403 ? `No tienes permiso para editar ${storyKey}.` : `Jira no guardó el análisis (HTTP ${res.status}).`] };
  await addPending(projectId, { issueKey: storyKey, kind: 'static', count: check.findings.length, createdAt: value.createdAt });
  console.log(`[arex] static saved ${storyKey} findings=${check.findings.length} result=${check.result}`);
  return { ok: true, message: `Análisis estático guardado en ${storyKey}: ${check.findings.length} hallazgo(s), resultado ${check.result}, madurez ${check.maturity} %. La persona lo revisa y acepta en Test Pulse › Ciclo de vida › 03 Construir.` };
}

/**
 * v5.19.0 — stories AREX proposes for an EPIC (the ones it still needs), saved as ONE proposal on
 * the epic. Validated against the story template and the epic's current stories (no duplicates).
 */
export async function arexSaveStoryBatch(payload, context) {
  const epicKey = cleanKey(payload?.epicKey || payload?.context?.jira?.issueKey);
  if (!KEY_RX.test(epicKey)) return { ok: false, errors: ['epicKey inválido (ejemplo: CUQ-10).'] };
  const epic = await readIssueSafe(epicKey, ['project', 'issuetype', 'summary'], [RUN_PROP]);
  if (!epic) return { ok: false, errors: [`No encontré ${epicKey} o no tienes permiso para verla.`] };
  if (kindOf(epic) !== 'epic') return { ok: false, errors: [`${epicKey} no es una épica.`] };
  const projectId = String(epic.fields?.project?.id || '');
  let existing = [];
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ jql: `parent = ${epicKey}`, fields: ['summary'], maxResults: 100 }) });
    if (res.ok) existing = ((await res.json()).issues || []).map(i => i.fields?.summary).filter(Boolean);
  } catch (_) { /* no children */ }
  const check = validateStoryBatch((await projectTemplates(projectId)).story, payload?.storiesJson, existing);
  if (!check.ok) {
    console.log(`[arex] story batch rejected ${epicKey} errors=${check.errors.length}`);
    return { ok: false, errors: check.errors.slice(0, 25), howToFix: 'Corrige estos puntos y vuelve a llamar a "Guardar historias generadas por AREX" con la propuesta completa.' };
  }
  const value = { status: 'pending', stories: check.stories, createdAt: new Date().toISOString(), createdBy: context?.principal?.accountId || context?.accountId || null };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${epicKey}/properties/${AREX_STORIES_PROP}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(value) });
  if (!res.ok) return { ok: false, errors: [res.status === 403 ? `No tienes permiso para editar ${epicKey}.` : `Jira no guardó la propuesta (HTTP ${res.status}).`] };
  await addPending(projectId, { issueKey: epicKey, kind: 'stories', count: check.stories.length, createdAt: value.createdAt });
  console.log(`[arex] story batch saved ${epicKey} stories=${check.stories.length}`);
  return { ok: true, message: `Propuesta de ${check.stories.length} historia(s) guardada en ${epicKey}. La persona elige cuáles crear en Test Pulse › Ciclo de vida › 03 Construir ("Ver historias propuestas"); se crean bajo la épica como borrador pendiente de refinamiento.` };
}

/** Stories (and epics) linked to an issue, with their description: the business rules the
 *  agent needs to propose valid data variants. First three links, read as the user. */
async function linkedStoriesOf(issue) {
  const keys = (issue?.fields?.issuelinks || []).map(l => (l.outwardIssue || l.inwardIssue)).filter(Boolean)
    .filter(i => !/test|bug|defect|run|ejecuci/i.test(String(i.fields?.issuetype?.name || ''))).map(i => i.key).slice(0, 3);
  const out = [];
  for (const k of keys) {
    const st = await readIssueSafe(k, ['summary', 'description', 'parent']);
    // v7.7.2: parentKey (the story's epic) lets a case refinement find the source document.
    if (st) out.push({ key: st.key, summary: st.fields?.summary || '', description: plain(st.fields?.description), parentKey: st.fields?.parent?.key || '' });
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
    // v5.9.0: backlog proposals belong to a reviewed DOCUMENT (not a Jira issue): they keep their
    // own title and are not looked up in Jira.
    const DOC_KINDS = ['backlog', 'docreview', 'docready'];
    const docs = list.filter(i => DOC_KINDS.includes(i.kind));
    const issues = list.filter(i => !DOC_KINDS.includes(i.kind) && KEY_RX.test(String(i.issueKey)));
    let byKey = new Map();
    if (issues.length) {
      const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST', headers: JSON_HEADERS,
        body: JSON.stringify({ jql: `key in (${issues.map(i => i.issueKey).join(',')})`, fields: ['summary', 'issuetype'], maxResults: 100 })
      });
      if (res.ok) byKey = new Map(((await res.json()).issues || []).map(i => [i.key, i]));
    }
    return {
      items: [
        ...docs,
        ...issues.filter(i => byKey.has(i.issueKey)).map(i => ({ ...i, summary: byKey.get(i.issueKey).fields?.summary || '', issueType: byKey.get(i.issueKey).fields?.issuetype?.name || '' }))
      ]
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

  // v5.9.0 — backlog proposals / generated records of the documents of an initiative.
  resolver.define('getArexBacklogStatus', async ({ payload, context }) => {
    const ref = normalizeProjectRef(payload?.projectId);
    if (!ref || !(await canAccessProject(ref, context))) throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
    const initiativeId = String(payload?.initiativeId || '');
    const ids = (Array.isArray(payload?.deliverableIds) ? payload.deliverableIds : []).map(String).filter(id => /^[a-z0-9]{6,24}$/i.test(id)).slice(0, 60);
    if (!/^[a-z0-9]{6,24}$/i.test(initiativeId)) return { byDeliverable: {} };
    const out = {};
    for (const id of ids) {
      const v = await storage.get(backlogKey(String(ref), initiativeId, id));
      if (v) out[id] = { status: v.status, keys: v.keys || [], count: v.proposal ? (v.proposal.type === 'epic' ? 1 + (v.proposal.stories || []).length : 1) : 0 };
    }
    return { byDeliverable: out };
  });

  resolver.define('getArexBacklog', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    const v = doc.generated;
    if (!v || v.status !== 'pending') return { proposal: null, generated: v || null };
    const templates = await projectTemplates(await projectIdOf(doc.ref));
    const view = (kind, item) => ({ ...item, labels: Object.fromEntries(templates[kind].sections.map(x => [x.id, x.label])), order: templates[kind].sections.map(x => x.id) });
    const p = v.proposal;
    return {
      document: { name: doc.deliverable.name, sourceUrl: doc.deliverable.sourceUrl || '' },
      gate: (({ ok, reasons }) => ({ ok, reasons }))(docBacklogGate(doc, true)),
      // v6.0.0: the functionality the epic is for (its stories show who builds them).
      functionality: (() => { const f = featureOfDoc(doc); return f && f.devType ? { name: f.name, devType: f.devType, devTypeLabel: DEV_TYPES[f.devType].label } : null; })(),
      proposal: p.type === 'epic'
        ? { type: 'epic', epic: view('epic', p.epic), stories: p.stories.map((st, i) => ({ index: i, ...view('story', st) })) }
        : { type: 'story', story: view('story', p.story) }
    };
  });

  // Creates the backlog AS THE USER in the initiative's own project: the epic (optional) and the
  // chosen stories, all labelled as drafts, linked to the source document, and added to 03 Construir.
  resolver.define('createArexBacklog', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    if (!(await canEditLifecycle(doc.ref, context))) return { error: 'Solo los editores de Ciclo de vida de este proyecto pueden crear el backlog.' };
    const v = doc.generated;
    if (!v || v.status !== 'pending') return { error: 'La propuesta ya no está disponible.' };
    const gate = docBacklogGate(doc, true);
    if (!gate.ok) return { error: gate.reasons.join(' ') };
    const projectId = await projectIdOf(doc.ref);
    const templates = await projectTemplates(projectId);
    // Issue types of the project (as the user): the epic level and a story type.
    const metaRes = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes?maxResults=200`, { headers: { Accept: 'application/json' } });
    if (!metaRes.ok) return { error: `No se pudieron leer los tipos de incidencia del proyecto (HTTP ${metaRes.status}).` };
    const types = (await metaRes.json()).issueTypes || [];
    const epicType = types.find(t => Number(t.hierarchyLevel) === 1) || types.find(t => /epic|épica|epica/i.test(t.name));
    const storyType = types.find(t => /^(historia|story|historia de usuario|user story)$/i.test(String(t.name).trim())) || types.find(t => /historia|story/i.test(t.name) && !t.subtask);
    const p = v.proposal;
    const withEpic = p.type === 'epic' && payload?.withEpic !== false;
    if (withEpic && !epicType) return { error: 'El proyecto no tiene un tipo de incidencia de épica disponible para ti.' };
    if (!storyType && (p.type === 'story' || (p.stories || []).length)) return { error: 'El proyecto no tiene un tipo de incidencia de historia disponible para ti.' };
    const chosen = p.type === 'epic' ? new Set((Array.isArray(payload?.storyIndexes) ? payload.storyIndexes : []).map(Number)) : null;
    const labels = [DRAFT_LABEL, GENERATED_LABEL];
    // v6.0.0: the epic is linked to EVERY source document of its functionality.
    const sourceLinks = (gate.feature?.devType ? gate.feature.feeding : [doc.deliverable]).filter(d => d.sourceUrl).map(d => ({ url: d.sourceUrl, title: `${docTypeOf(d.docType) || 'Documento'} revisado: ${d.name}` }));
    const create = async (typeId, item, kind, parentKey) => {
      const fields = {
        project: { id: String(projectId) }, issuetype: { id: String(typeId) },
        // v6.0.0: validation stories of what the provider delivers carry their own label.
        summary: item.summary, description: sectionsToAdf(templates[kind], item.sections), labels: item.team === 'proveedor' ? [...labels, PROVIDER_LABEL] : labels,
        ...(parentKey ? { parent: { key: parentKey } } : {})
      };
      const res = await api.asUser().requestJira(route`/rest/api/3/issue`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ fields }) });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try { const e = await res.json(); msg = [...(e.errorMessages || []), ...Object.values(e.errors || {})].join(' · ').slice(0, 300) || msg; } catch (_) { /* keep status */ }
        throw new Error(`Jira no creó "${item.summary}": ${msg}`);
      }
      const key = (await res.json()).key;
      // Link back to the source document(s) (shown as web links in the Jira issue).
      for (const link of sourceLinks) {
        await api.asUser().requestJira(route`/rest/api/3/issue/${key}/remotelink`, {
          method: 'POST', headers: JSON_HEADERS,
          body: JSON.stringify({ object: { url: link.url, title: link.title.slice(0, 255) } })
        }).catch(() => null);
      }
      return key;
    };
    const created = { epic: null, stories: [] };
    try {
      if (p.type === 'story') created.stories.push(await create(storyType.id, p.story, 'story', null));
      else {
        if (withEpic) created.epic = await create(epicType.id, p.epic, 'epic', null);
        for (const [i, st] of (p.stories || []).entries()) {
          if (!chosen.has(i)) continue;
          created.stories.push(await create(storyType.id, st, 'story', created.epic));
        }
      }
    } catch (e) {
      console.warn(`[arex] backlog create failed doc=${doc.deliverableId}: ${e?.message}`);
      if (!created.epic && !created.stories.length) return { error: e.message };
      // Partial: what was created is kept and recorded below; the error is reported.
      created.error = e.message;
    }
    // Add to 03 Construir of the initiative: the epic (its stories come with it) or loose stories.
    const key = initiativeKey(doc.ref, doc.initiativeId);
    const initiative = await storage.get(key);
    if (initiative) {
      if (created.epic) initiative.epicKeys = [...new Set([...(initiative.epicKeys || []), created.epic])];
      // v6.0.0: the epic becomes THE epic of the functionality (shown in its "Del documento a pruebas").
      if (created.epic) {
        const fk = featureKeyOf(doc.deliverable.name);
        initiative.features = { ...(initiative.features || {}), [fk]: { ...((initiative.features || {})[fk] || {}), epicKey: created.epic, updatedAt: new Date().toISOString(), updatedBy: context?.accountId || null } };
      }
      else if (created.stories.length) initiative.storyKeys = [...new Set([...(initiative.storyKeys || []), ...created.stories])];
      initiative.updatedAt = new Date().toISOString();
      await storage.set(key, initiative);
    }
    const keys = [created.epic, ...created.stories].filter(Boolean);
    // v5.17.0: each created issue remembers the document it came from, so refining it later can
    // compare against that document.
    for (const k of keys) await storage.set(originKey(projectId, k), { docRef: String(payload.docRef).trim(), at: new Date().toISOString() }).catch(() => null);
    await storage.set(backlogKey(doc.ref, doc.initiativeId, doc.deliverableId), { status: 'created', keys, createdAt: v.createdAt, doneAt: new Date().toISOString(), by: context?.accountId || null });
    await removePending(projectId, `DOC-${String(doc.deliverableId).toUpperCase()}`).catch(() => null);
    console.log(`[arex] backlog created doc=${doc.deliverableId} keys=${keys.length} project=${projectId}`);
    return { success: true, epic: created.epic, stories: created.stories, warning: created.error || '' };
  });

  resolver.define('discardArexBacklog', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    await storage.delete(backlogKey(doc.ref, doc.initiativeId, doc.deliverableId));
    await removePending(await projectIdOf(doc.ref), `DOC-${String(doc.deliverableId).toUpperCase()}`).catch(() => null);
    return { success: true };
  });

  // Marks the refinement (Definition of Ready) of a generated draft as done (removes the label).
  resolver.define('clearArexDraft', async ({ payload, context }) => {
    const issueKey = cleanKey(payload?.issueKey);
    if (!KEY_RX.test(issueKey)) return { error: 'Clave inválida.' };
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ update: { labels: [{ remove: DRAFT_LABEL }, { remove: 'tp-pendiente-analisis-estatico' }] } }) });
    if (!res.ok) return { error: res.status === 403 ? 'No tienes permiso para editar esta incidencia.' : `Jira no guardó el cambio (HTTP ${res.status}).` };
    console.log(`[arex] draft cleared ${issueKey} by=${context?.accountId || 'unknown'}`);
    return { success: true };
  });

  // v5.11.0 — rounds of a document in construction (opening it marks the latest round as seen).
  resolver.define('getArexDocReview', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    let record = (await storage.get(docReviewKey(doc.ref, doc.initiativeId, doc.deliverableId))) || { rounds: [], findings: [] };
    // v8.20.0: section 9 of the findings report is read when the rounds are opened (one page, as
    // the user), so a status changed straight in Confluence shows here too. If the page cannot be
    // read, the rounds show what was last synced.
    const reportPageId = record.rounds.length ? pageIdOf(doc.deliverable.url || '') : null;
    if (reportPageId) {
      try {
        const pr = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${reportPageId}?body-format=storage`, { headers: { Accept: 'application/json' } });
        if (pr.ok) record = (await syncTeamAttention(doc, (await pr.json())?.body?.storage?.value || '', record)) || record;
      } catch (e) { console.warn(`[arex] attention sync on open failed doc=${doc.deliverableId}: ${e?.message}`); }
    }
    if (payload?.markSeen) await removePending(await projectIdOf(doc.ref), `DOC-${String(doc.deliverableId).toUpperCase()}`).catch(() => null);
    return {
      document: { name: doc.deliverable.name, sourceUrl: doc.deliverable.sourceUrl || '', state: doc.deliverable.kind === 'construction' ? (doc.deliverable.docState || 'building') : null, areas: doc.deliverable.areas || [], sourceKind: sourceKind(doc.deliverable.sourceUrl) },
      rounds: record.rounds, findings: record.findings, reportUrl: doc.deliverable.url || '',
      canSetState: await canSetDocState(doc.ref, context), canReview: await canEditLifecycle(doc.ref, context)
    };
  });

  // v5.12.0 — writes the AREX findings into the findings report page in Confluence (only its two
  // report tables; everything else of the page, and what the team typed, is kept). AS THE USER, so
  // Confluence checks they may edit the page; each update is a new page version (reversible).
  resolver.define('updateConfluenceReport', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    if (!(await canEditLifecycle(doc.ref, context))) return { error: 'Solo los editores de Ciclo de vida pueden actualizar el reporte en Confluence.' };
    const record = await storage.get(docReviewKey(doc.ref, doc.initiativeId, doc.deliverableId));
    if (!record?.rounds?.length) return { error: 'Aún no hay rondas de AREX que escribir.' };
    const res = await writeReportForDoc(doc, record);
    if (res.error) return { error: res.error };
    console.log(`[arex] confluence report ${res.created ? 'created' : 'updated'} doc=${doc.deliverableId} by=${context?.accountId || 'unknown'}`);
    return { success: true, created: res.created, url: res.url, version: res.version };
  });

  // v5.13.0 — text of an uploaded document file (the browser extracts it; the file is not kept).
  resolver.define('saveArexDocFile', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    if (!(await canSetDocState(doc.ref, context))) return { error: 'Solo los editores de Ciclo de vida y los PO pueden cargar el documento.' };
    const text = String(payload?.text || '').slice(0, 200000);
    if (text.trim().length < 50) return { error: 'El archivo no tiene suficiente texto para analizarlo.' };
    const filename = String(payload?.filename || 'documento').replace(/[^\w .()\-áéíóúñÁÉÍÓÚÑ]/g, '').slice(0, 120);
    // v8.6.0: the file is ADDED to the document's files (same name = new version of that file).
    const metaKey = docTextMetaKey(doc.ref, doc.initiativeId, doc.deliverableId);
    const chunks = Math.ceil(text.length / DOC_TEXT_CHUNK);
    const file = { id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, filename, chars: text.length, chunks, uploadedAt: new Date().toISOString(), by: context?.accountId || null };
    const added = addFile(filesOfMeta(await storage.get(metaKey)), file);
    if (added.error) return { error: added.error };
    for (let i = 0; i < chunks; i++) await storage.set(fileChunkKey(doc, file, i), text.slice(i * DOC_TEXT_CHUNK, (i + 1) * DOC_TEXT_CHUNK));
    await storage.set(metaKey, metaOfFiles(added.files));
    if (added.replaced) await deleteFileChunks(doc, added.replaced);
    console.log(`[arex] doc file saved doc=${doc.deliverableId} chars=${text.length} chunks=${chunks} files=${added.files.length} replaced=${added.replaced ? 'yes' : 'no'} by=${context?.accountId || 'unknown'}`);
    return { success: true, file, files: added.files.map(({ id, filename: n, uploadedAt }) => ({ id, filename: n, uploadedAt })) };
  });

  // v8.6.0 — removes ONE loaded file of a document (the others stay).
  resolver.define('removeArexDocFile', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    if (!(await canSetDocState(doc.ref, context))) return { error: 'Solo los editores de Ciclo de vida y los PO pueden quitar archivos del documento.' };
    const metaKey = docTextMetaKey(doc.ref, doc.initiativeId, doc.deliverableId);
    const files = filesOfMeta(await storage.get(metaKey));
    const target = files.find(f => f.id === String(payload?.fileId ?? ''));
    if (!target) return { error: 'Ese archivo ya no está cargado.' };
    const rest = files.filter(f => f !== target);
    const meta = metaOfFiles(rest);
    if (meta) await storage.set(metaKey, meta); else await storage.delete(metaKey);
    await deleteFileChunks(doc, target);
    console.log(`[arex] doc file removed doc=${doc.deliverableId} left=${rest.length} by=${context?.accountId || 'unknown'}`);
    return { success: true };
  });

  // Summary of every document in construction of an initiative (state, rounds, open findings).
  resolver.define('getArexDocReviewStatus', async ({ payload, context }) => {
    const ref = normalizeProjectRef(payload?.projectId);
    if (!ref || !(await canAccessProject(ref, context))) throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
    const initiativeId = String(payload?.initiativeId || '');
    if (!/^[a-z0-9]{6,24}$/i.test(initiativeId)) return { byDeliverable: {} };
    const ids = (Array.isArray(payload?.deliverableIds) ? payload.deliverableIds : []).map(String).filter(id => /^[a-z0-9]{6,24}$/i.test(id)).slice(0, 60);
    const out = {};
    // v5.18.1: the link of the findings report (it may have been created by AREX after the
    // initiative was loaded in the browser), so the row can show "Ver reporte en Confluence".
    const initiative = await storage.get(initiativeKey(String(ref), initiativeId));
    const urlOf = new Map((initiative?.phases?.design?.deliverables || []).map(x => [x.id, x.url || '']));
    for (const id of ids) {
      const r = await storage.get(docReviewKey(String(ref), initiativeId, id));
      const last = r?.rounds?.[r.rounds.length - 1];
      const files = filesOfMeta(await storage.get(docTextMetaKey(String(ref), initiativeId, id)));
      const file = metaOfFiles(files);
      const reportUrl = urlOf.get(id) || '';
      // v8.6.0: `files` lists each loaded file (to show and remove them); `file` stays for the checks.
      if (last || file || reportUrl) out[id] = { ...(last ? { rounds: r.rounds.length, open: openFindingsOf(r.findings).length, maturity: last.maturity, result: last.result, at: last.at } : {}), ...(file ? { file: { filename: file.filename, uploadedAt: file.uploadedAt }, files: files.map(f => ({ id: f.id, filename: f.filename, uploadedAt: f.uploadedAt })) } : {}), ...(reportUrl ? { reportUrl } : {}) };
    }
    return { byDeliverable: out };
  });

  // Building → ready (and back): Lifecycle editors and POs. → reviewed: editors, with no open findings.
  resolver.define('setConstructionState', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    const state = String(payload?.state || '');
    if (!['building', 'ready', 'reviewed'].includes(state)) return { error: 'Estado inválido.' };
    if (doc.deliverable.kind !== 'construction') return { error: 'El documento no está en construcción.' };
    if (state === 'reviewed') {
      if (!(await canEditLifecycle(doc.ref, context))) return { error: 'Solo los editores de Ciclo de vida pueden marcarlo como Revisado.' };
      const record = await storage.get(docReviewKey(doc.ref, doc.initiativeId, doc.deliverableId));
      const last = record?.rounds?.[record.rounds.length - 1];
      if (!last) return { error: 'Haz al menos una ronda de análisis antes de marcarlo como Revisado.' };
      const openNow = openFindingsOf(record.findings).length;
      if (openNow > 0) return { error: `Hay ${openNow} hallazgo(s) abierto(s): deben resolverse o atenderse antes de marcarlo como Revisado.` };
    } else if (!(await canSetDocState(doc.ref, context))) {
      return { error: 'Solo los editores de Ciclo de vida y los PO (Configuración › Equipos) pueden cambiar este estado.' };
    }
    const key = initiativeKey(doc.ref, doc.initiativeId);
    const initiative = await storage.get(key);
    const list = initiative?.phases?.design?.deliverables || [];
    const target = list.find(x => x.id === doc.deliverableId);
    if (!target) return { error: 'No encontré el documento.' };
    target.docState = state; target.docStateBy = context?.accountId || null; target.docStateAt = new Date().toISOString();
    // v5.18.0: "Revisado" also delivers the review, which enables ✨ Generar backlog.
    if (state === 'reviewed') target.status = 'delivered';
    initiative.updatedAt = target.docStateAt;
    await storage.set(key, initiative);
    // "Listo para revisión" appears in Inicio for QA until someone analyses it or it goes back.
    const projectId = await projectIdOf(doc.ref);
    const pendingId = `READY-${String(doc.deliverableId).toUpperCase()}`;
    if (state === 'ready') await addPending(projectId, { issueKey: pendingId, kind: 'docready', docRef: `TPDOC:${doc.ref}:${doc.initiativeId}:${doc.deliverableId}`, summary: `"${doc.deliverable.name}" listo para revisión`, createdAt: target.docStateAt });
    else await removePending(projectId, pendingId).catch(() => null);
    console.log(`[arex] doc state doc=${doc.deliverableId} state=${state} by=${context?.accountId || 'unknown'}`);
    return { success: true, state };
  });

  // v5.10.0 — knowledge base of the project (Configuración › AREX 5.0).
  resolver.define('getArexKnowledge', async ({ payload, context }) => {
    const projectId = await projectIdOf(payload?.projectId);
    if (!projectId || !(await canAccessProject(projectId, context))) throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
    const [cfg, canManage, files] = await Promise.all([storage.get(knowledgeKey(projectId)), canAdministerProject(projectId, context), storage.get(kbFilesKey(projectId))]);
    return { knowledge: sanitizeKnowledge(cfg), canManage, files: files || [] };
  });
  resolver.define('saveArexKnowledge', async ({ payload, context }) => {
    const projectId = await projectIdOf(payload?.projectId);
    if (!projectId || !(await canAdministerProject(projectId, context))) throw new AuthorizationError('FORBIDDEN', 'Solo un administrador del proyecto puede cambiar la base de conocimiento de AREX.');
    const clean = sanitizeKnowledge(payload?.knowledge);
    await storage.set(knowledgeKey(projectId), clean);
    console.log(`[arex] knowledge saved project=${projectId} pages=${clean.pages.length} by=${context?.accountId || 'unknown'}`);
    return { knowledge: clean };
  });
  // v5.16.2 — downloads ONE Confluence attachment as the user and returns it in base64, so the
  // browser can extract its text. Done here because Confluence answers the download with a
  // redirect to its file service, which the browser inside the app cannot follow. The file is
  // not stored anywhere.
  resolver.define('downloadConfluenceAttachment', async ({ payload, context }) => {
    const pageId = String(payload?.pageId || '');
    const attachmentId = String(payload?.attachmentId || '').replace(/^att/, '');
    if (!/^\d+$/.test(pageId) || !/^\d+$/.test(attachmentId)) return { error: 'Datos inválidos.' };
    const metaRes = await api.asUser().requestConfluence(route`/wiki/api/v2/attachments/${'att' + attachmentId}`, { headers: { Accept: 'application/json' } });
    if (!metaRes.ok) return { error: metaRes.status === 403 || metaRes.status === 401 ? 'No tienes permiso para ver ese adjunto (o Test Pulse aún no tiene el permiso de adjuntos).' : `Confluence no encontró el adjunto (HTTP ${metaRes.status}).` };
    const meta = await metaRes.json();
    const size = Number(meta?.fileSize) || 0;
    if (size > 5 * 1024 * 1024) return { error: 'El adjunto pesa más de 5 MB: descárgalo y súbelo con "Cargar archivo".' };
    const res = await api.asUser().requestConfluence(route`/wiki/rest/api/content/${pageId}/child/attachment/${'att' + attachmentId}/download`);
    if (!res.ok) return { error: `No se pudo descargar el adjunto (HTTP ${res.status}).` };
    const buffer = Buffer.from(await res.arrayBuffer());
    console.log(`[arex] attachment downloaded page=${pageId} att=${attachmentId} bytes=${buffer.length} by=${context?.accountId || 'unknown'}`);
    return { filename: String(meta?.title || 'adjunto'), mediaType: String(meta?.mediaType || ''), base64: buffer.toString('base64') };
  });

  // v5.17.0 — attach a SOURCE document to an epic or a story without epic (text only), for refining.
  resolver.define('saveArexRefSource', async ({ payload, context }) => {
    const issueKey = cleanKey(payload?.issueKey);
    if (!KEY_RX.test(issueKey)) return { error: 'Clave inválida.' };
    const issue = await readIssueSafe(issueKey, ['project', 'issuetype', 'parent'], [RUN_PROP]);
    if (!issue) return { error: 'No se encontró la incidencia o no tienes permiso para verla.' };
    const kind = kindOf(issue);
    if (!(kind === 'epic' || (kind === 'story' && !issue.fields?.parent))) return { error: 'El documento fuente se adjunta solo a épicas y a historias sin épica.' };
    const projectId = String(issue.fields?.project?.id || '');
    if (!(await canEditLifecycle(projectId, context))) return { error: 'Solo los editores de Ciclo de vida pueden adjuntar el documento fuente.' };
    const text = String(payload?.text || '').slice(0, 200000);
    if (text.trim().length < 50) return { error: 'El archivo no tiene suficiente texto.' };
    const filename = String(payload?.filename || 'documento').replace(/[^\w .()\-áéíóúñÁÉÍÓÚÑ]/g, '').slice(0, 120);
    const old = await storage.get(refSourceMetaKey(projectId, issueKey));
    const chunks = Math.ceil(text.length / DOC_TEXT_CHUNK);
    for (let i = 0; i < chunks; i++) await storage.set(refSourceChunkKey(projectId, issueKey, i), text.slice(i * DOC_TEXT_CHUNK, (i + 1) * DOC_TEXT_CHUNK));
    for (let i = chunks; i < (old?.chunks || 0); i++) await storage.delete(refSourceChunkKey(projectId, issueKey, i));
    await storage.set(refSourceMetaKey(projectId, issueKey), { filename, chars: text.length, chunks, uploadedAt: new Date().toISOString(), by: context?.accountId || null });
    console.log(`[arex] ref source saved ${issueKey} chars=${text.length} by=${context?.accountId || 'unknown'}`);
    return { success: true };
  });

  // v5.14.0 — knowledge-base files (project administrators).
  resolver.define('saveArexKbFile', async ({ payload, context }) => {
    const projectId = await projectIdOf(payload?.projectId);
    if (!projectId || !(await canAdministerProject(projectId, context))) throw new AuthorizationError('FORBIDDEN', 'Solo un administrador del proyecto puede cambiar la base de conocimiento de AREX.');
    const text = String(payload?.text || '').slice(0, 200000);
    if (text.trim().length < 20) return { error: 'El archivo no tiene suficiente texto.' };
    const files = (await storage.get(kbFilesKey(projectId))) || [];
    const filename = String(payload?.filename || 'archivo').replace(/[^\w .()\-áéíóúñÁÉÍÓÚÑ]/g, '').slice(0, 120);
    // Same name = new version of that file (replaces it).
    const old = files.find(f => f.filename === filename);
    if (!old && files.length >= MAX_KB_FILES) return { error: `Máximo ${MAX_KB_FILES} archivos en la base de conocimiento; quita alguno primero.` };
    const id = old ? old.id : Math.random().toString(36).slice(2, 12);
    const chunks = Math.ceil(text.length / KB_CHUNK);
    for (let i = 0; i < chunks; i++) await storage.set(kbChunkKey(projectId, id, i), text.slice(i * KB_CHUNK, (i + 1) * KB_CHUNK));
    if (old) for (let i = chunks; i < old.chunks; i++) await storage.delete(kbChunkKey(projectId, id, i));
    const entry = { id, filename, sheets: Number(payload?.sheets) || 0, chars: text.length, chunks, uploadedAt: new Date().toISOString(), by: context?.accountId || null };
    const next = [entry, ...files.filter(f => f.id !== id)];
    await storage.set(kbFilesKey(projectId), next);
    console.log(`[arex] kb file saved project=${projectId} chars=${text.length} sheets=${entry.sheets} by=${context?.accountId || 'unknown'}`);
    return { files: next };
  });
  resolver.define('deleteArexKbFile', async ({ payload, context }) => {
    const projectId = await projectIdOf(payload?.projectId);
    if (!projectId || !(await canAdministerProject(projectId, context))) throw new AuthorizationError('FORBIDDEN', 'Solo un administrador del proyecto puede cambiar la base de conocimiento de AREX.');
    const files = (await storage.get(kbFilesKey(projectId))) || [];
    const f = files.find(x => x.id === String(payload?.id || ''));
    if (!f) return { files };
    for (let i = 0; i < f.chunks; i++) await storage.delete(kbChunkKey(projectId, f.id, i));
    const next = files.filter(x => x.id !== f.id);
    await storage.set(kbFilesKey(projectId), next);
    return { files: next };
  });

  // Quick check from Settings: which pages Test Pulse can read for this person, and a sample search.
  resolver.define('testArexKnowledge', async ({ payload, context }) => {
    const projectId = await projectIdOf(payload?.projectId);
    if (!projectId || !(await canAccessProject(projectId, context))) throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
    const { configured, pages } = await knowledgePages(projectId);
    const q = String(payload?.query || '').trim();
    return { configured, readable: pages.map(p => ({ title: p.title, url: p.url, chars: p.text.length })), results: q ? rankPassages(q, pages, 4) : [] };
  });

  // v5.10.0 — static review of a story: read, accept (labels the story with its result) or discard.
  resolver.define('getArexStaticReview', async ({ payload }) => {
    const storyKey = cleanKey(payload?.storyKey);
    if (!KEY_RX.test(storyKey)) return { error: 'Clave inválida.' };
    const story = await readIssueSafe(storyKey, ['summary'], [STATIC_PROP]);
    if (!story) return { error: 'No se encontró la historia o no tienes permiso para verla.' };
    const v = story.properties?.[STATIC_PROP];
    return { story: { key: story.key, summary: story.fields?.summary || '' }, review: v && v.status === 'pending' ? v : null, last: v || null };
  });
  resolver.define('finishArexStaticReview', async ({ payload, context }) => {
    const storyKey = cleanKey(payload?.storyKey);
    if (!KEY_RX.test(storyKey)) return { error: 'Clave inválida.' };
    const story = await readIssueSafe(storyKey, ['project'], [STATIC_PROP]);
    const v = story?.properties?.[STATIC_PROP];
    if (!v || v.status !== 'pending') return { error: 'El análisis ya no está pendiente.' };
    const accept = payload?.accept === true;
    if (accept) {
      // The result travels as a label, so 03 Construir shows it without reading properties.
      const add = STATIC_RESULT_LABELS[v.result];
      const update = { labels: [...Object.values(STATIC_RESULT_LABELS).filter(l => l !== add).map(l => ({ remove: l })), { add }] };
      const res = await api.asUser().requestJira(route`/rest/api/3/issue/${storyKey}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ update }) });
      if (!res.ok) return { error: res.status === 403 ? 'No tienes permiso para editar esta historia.' : `Jira no guardó el resultado (HTTP ${res.status}).` };
      await api.asUser().requestJira(route`/rest/api/3/issue/${storyKey}/properties/${STATIC_PROP}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ ...v, status: 'accepted', acceptedAt: new Date().toISOString(), acceptedBy: context?.accountId || null }) });
    } else {
      await api.asUser().requestJira(route`/rest/api/3/issue/${storyKey}/properties/${STATIC_PROP}`, { method: 'DELETE' }).catch(() => null);
    }
    await removePending(String(story.fields?.project?.id || ''), storyKey).catch(() => null);
    console.log(`[arex] static ${accept ? 'accepted' : 'discarded'} ${storyKey} result=${v.result} by=${context?.accountId || 'unknown'}`);
    return { success: true, result: v.result };
  });

  // v5.19.0 — stories proposed for an epic: read, create (under the epic) or discard.
  resolver.define('getArexStoryBatch', async ({ payload }) => {
    const epicKey = cleanKey(payload?.epicKey);
    if (!KEY_RX.test(epicKey)) return { error: 'Clave inválida.' };
    const epic = await readIssueSafe(epicKey, ['summary', 'project'], [AREX_STORIES_PROP]);
    if (!epic) return { error: 'No se encontró la épica o no tienes permiso para verla.' };
    const v = epic.properties?.[AREX_STORIES_PROP];
    if (!v || v.status !== 'pending' || !v.stories?.length) return { batch: null };
    const tpl = (await projectTemplates(String(epic.fields?.project?.id || ''))).story;
    return {
      epic: { key: epic.key, summary: epic.fields?.summary || '' },
      batch: { stories: v.stories.map((st, i) => ({ index: i, ...st })), labels: Object.fromEntries(tpl.sections.map(x => [x.id, x.label])), order: tpl.sections.map(x => x.id) }
    };
  });

  resolver.define('createArexStories', async ({ payload, context }) => {
    const epicKey = cleanKey(payload?.epicKey);
    if (!KEY_RX.test(epicKey)) return { error: 'Clave inválida.' };
    const epic = await readIssueSafe(epicKey, ['project'], [AREX_STORIES_PROP]);
    const v = epic?.properties?.[AREX_STORIES_PROP];
    if (!v || v.status !== 'pending') return { error: 'La propuesta ya no está disponible.' };
    const projectId = String(epic.fields?.project?.id || '');
    const finish = async (left) => {
      if (left.length) await api.asUser().requestJira(route`/rest/api/3/issue/${epicKey}/properties/${AREX_STORIES_PROP}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ ...v, stories: left }) });
      else { await api.asUser().requestJira(route`/rest/api/3/issue/${epicKey}/properties/${AREX_STORIES_PROP}`, { method: 'DELETE' }).catch(() => null); await removePending(projectId, epicKey).catch(() => null); }
    };
    if (payload?.discardAll) { await finish([]); return { success: true, keys: [] }; }
    if (!(await canEditLifecycle(projectId, context))) return { error: 'Solo los editores de Ciclo de vida pueden crear las historias.' };
    const metaRes = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes?maxResults=200`, { headers: { Accept: 'application/json' } });
    if (!metaRes.ok) return { error: `No se pudieron leer los tipos de incidencia (HTTP ${metaRes.status}).` };
    const types = (await metaRes.json()).issueTypes || [];
    const storyType = types.find(t => /^(historia|story|historia de usuario|user story)$/i.test(String(t.name).trim())) || types.find(t => /historia|story/i.test(t.name) && !t.subtask);
    if (!storyType) return { error: 'El proyecto no tiene un tipo de incidencia de historia disponible para ti.' };
    const tpl = (await projectTemplates(projectId)).story;
    const chosen = new Set((Array.isArray(payload?.indexes) ? payload.indexes : []).map(Number));
    const origin = await storage.get(originKey(projectId, epicKey));
    const keys = []; const failed = [];
    for (const [i, st] of v.stories.entries()) {
      if (!chosen.has(i)) continue;
      const res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
        method: 'POST', headers: JSON_HEADERS,
        body: JSON.stringify({ fields: { project: { id: projectId }, issuetype: { id: String(storyType.id) }, summary: st.summary, description: sectionsToAdf(tpl, st.sections), labels: [DRAFT_LABEL, 'tp-generado-de-epica'], parent: { key: epicKey } } })
      });
      if (!res.ok) { failed.push(st.summary); continue; }
      const key = (await res.json()).key;
      keys.push({ index: i, key });
      // The new story inherits the epic's source document (for refining it later).
      if (origin?.docRef) await storage.set(originKey(projectId, key), origin).catch(() => null);
    }
    const done = new Set(keys.map(k => k.index));
    await finish(v.stories.filter((_, i) => !done.has(i)));
    console.log(`[arex] stories created epic=${epicKey} created=${keys.length} failed=${failed.length} by=${context?.accountId || 'unknown'}`);
    return { success: true, keys: keys.map(k => k.key), failed };
  });

  // v5.8.0 — the batch of generated cases of a story, with a preview (ADF) of each case.
  resolver.define('getArexCaseBatch', async ({ payload }) => {
    const storyKey = cleanKey(payload?.storyKey);
    if (!KEY_RX.test(storyKey)) return { error: 'Clave inválida.' };
    const story = await readIssueSafe(storyKey, ['summary', 'project'], [AREX_CASES_PROP]);
    if (!story) return { error: 'No se encontró la historia o no tienes permiso para verla.' };
    const batch = story.properties?.[AREX_CASES_PROP];
    // v7.9.0: a proposal may hold only cases to refine (the story was already covered).
    const hasCases = Array.isArray(batch?.cases) && batch.cases.length > 0;
    const hasRefine = Array.isArray(batch?.refinar) && batch.refinar.length > 0;
    if (!batch || batch.status !== 'pending' || (!hasCases && !hasRefine)) return { batch: null };
    const template = (await projectTemplates(String(story.fields?.project?.id || ''))).case;
    return {
      story: { key: story.key, summary: story.fields?.summary || '' },
      batch: {
        createdAt: batch.createdAt,
        cases: (batch.cases || []).map((c, i) => ({ index: i, summary: c.summary, coverage: c.coverage, coverageLabel: COVERAGES[c.coverage]?.label || c.coverage, covers: c.covers || [], diferencia: c.diferencia || '', sections: c.sections, adf: sectionsToAdf(template, c.sections) })),
        // v7.9.0: RN / escenario → cases that cover it (snapshot taken when AREX saved the batch).
        coverage: Array.isArray(batch.coverage) ? batch.coverage : [],
        refinar: Array.isArray(batch.refinar) ? batch.refinar : [],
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
    // v7.9.0: cases sent to ✨ Refinar leave the list; the rest stay with the proposal.
    const refined = new Set((Array.isArray(payload?.refineDone) ? payload.refineDone : []).map(k => String(k).toUpperCase()));
    const refineLeft = payload?.discardAll || !batch ? [] : (batch.refinar || []).filter(r => !refined.has(String(r.key).toUpperCase()));
    const projectId = String(story.fields?.project?.id || '');
    if (left.length || refineLeft.length) {
      await api.asUser().requestJira(route`/rest/api/3/issue/${storyKey}/properties/${AREX_CASES_PROP}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ ...batch, cases: left, refinar: refineLeft }) });
      await addPending(projectId, { issueKey: storyKey, kind: 'cases', count: left.length || refineLeft.length, createdAt: batch.createdAt }).catch(() => null);
    } else {
      await api.asUser().requestJira(route`/rest/api/3/issue/${storyKey}/properties/${AREX_CASES_PROP}`, { method: 'DELETE' }).catch(() => null);
      await removePending(projectId, storyKey).catch(() => null);
    }
    console.log(`[arex] batch ${payload?.discardAll ? 'discarded' : 'created'} ${storyKey} done=${done.size} left=${left.length} refineLeft=${refineLeft.length} by=${context?.accountId || 'unknown'}`);
    return { success: true, left: left.length, refineLeft: refineLeft.length };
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

// v6.0.0: helpers shared with designResolvers.js (findings report workspace, functionalities).
export { projectIdOf, documentOf, originKey, knowledgeKey, featureOfDoc, reportTemplateBody, JSON_HEADERS };
