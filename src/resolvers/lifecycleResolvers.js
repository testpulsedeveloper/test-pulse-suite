/**
 * @file lifecycleResolvers.js
 * @description Backend of the "Ciclo de vida" view (v4.17.0): shows, per initiative, the five
 * phases of the QA framework (Planear, Diseñar, Construir, Ejecutar, Liberar) and the
 * deliverables produced in each one.
 *
 * Why initiatives are their own record and not a Jira epic:
 *   The Shift-Left phase (static review of BRD / ERF / Functional Spec) happens BEFORE the epic
 *   and its stories exist. An initiative is therefore created first, and the epics are linked to
 *   it later, when they are written.
 *
 * Where data lives:
 *   - Initiatives and their deliverables: Forge Key-Value Storage, one key per initiative
 *     (`lifecycle_<projectId>_<initiativeId>`), so two people editing different initiatives never
 *     overwrite each other.
 *   - Findings reports stay in CONFLUENCE. Test Pulse only reads the page (as the current user,
 *     so Confluence enforces who may see it) and stores the totals next to the deliverable.
 *   - Phases 3 and 4 (cases, executions, bugs) are calculated from Jira on demand.
 *
 * Authorization:
 *   Every resolver receives `projectId`, so the central filter in index.js has already verified
 *   that the user is a member of the project before any code here runs. Deleting an initiative
 *   additionally requires being a project administrator.
 */

import api, { route } from '@forge/api';
import { caseTeam, teamMapOf, splitStoryCases } from '../utils/qaCoverage.js';
import { kvs as storage, WhereConditions } from '@forge/kvs';
import { requireProjectAdmin, canAdministerProject, AuthorizationError, normalizeProjectRef } from '../utils/authz.js';
import {
  lifecycleEditorsKey,
  sanitizeLifecycleEditors,
  isListedLifecycleEditor,
  cleanLifecycleTeam,
  lifecycleTeamsKey,
  sanitizeLifecycleTeamMembers,
  mergeLifecyclePeople
} from '../utils/lifecycleEditors.js';
import { jqlQuote } from '../utils/jqlHelpers.js';
import { sanitizeFeatures, PROVIDER_LABELS } from '../utils/designFeatures.js';
import { extractConfluencePageId, parseFindingsReport } from '../utils/confluenceFindingsParser.js';
import { readXlsx } from '../utils/xlsxReader.js';
import { evaluateTestPlan } from '../utils/testPlanChecklist.js';
import { currentPlanRefOfCycle, isSamePlan } from '../utils/planCycleRules.js';
// Performance helpers (v4.22.1): bounded parallelism and a 60-second memory of expensive lists.
import { mapLimit, createShortCache } from '../utils/asyncHelpers.js';
// v4.23.6: one change at a time, applied to the stored version (see lifecycleOps.js).
import { applyLifecycleOperation, fitsInStorage, lostDeliverables, restoreMissingDeliverables, applyReportAutoFields } from '../utils/lifecycleOps.js';

// Shared by the resolvers of this file; entries are per user (see asyncHelpers.js).
const cachedFor = createShortCache();

// The five phases of the framework, in order. The ids are stored; the labels live in the UI.
export const LIFECYCLE_PHASES = ['plan', 'design', 'build', 'execute', 'release'];
// v5.10.0: label of the epics / stories AREX 5.0 created from a reviewed document, pending
// refinement against the Definition of Ready (their static analysis was the findings report).
const AREX_DRAFT_LABEL = 'tp-pendiente-refinamiento';

const DELIVERABLE_STATUSES = ['pending', 'in_progress', 'delivered'];
const MAX_INITIATIVES = 100;
// v4.23.6: raised from 30. It is only a safety ceiling; the real limit is the size of the
// initiative in storage, checked with fitsInStorage() before every write.
const MAX_DELIVERABLES_PER_PHASE = 200;
// v4.22.2: an initiative may take every epic of a project, so there is no functional limit.
// These numbers are only safety ceilings that keep one initiative inside what Forge storage and
// the 25-second resolver limit can handle; a real project is far below them.
const MAX_EPICS = 500;
// v4.24.0: stories WITHOUT an epic added directly to phase 03 (same kind of safety ceiling).
const MAX_LOOSE_STORIES = 500;
// Epics per JQL search ("parent in (…)"): keeps each query short and lets them run in parallel.
const EPICS_PER_SEARCH = 50;
// Stories read per group of epics, and test cases whose executions are read, per initiative.
const MAX_STORIES_PER_SEARCH = 1000;
const MAX_CASES = 3000;
// Epics / Test Plans offered by the picker of phases 03 and 04.
const MAX_CANDIDATES = 1000;
// v4.21.0: Test Plans of Test Pulse an initiative can follow in phase 04 (Ejecutar).
const MAX_PLANS = 20;
// Test Plan workbook (v4.20.0): the biggest Excel attachment Test Pulse will download and read.
const MAX_TEST_PLAN_BYTES = 5 * 1024 * 1024;

/** "cuq-123 " → "CUQ-123"; anything that is not a Jira issue key → ''. */
const issueKeyOf = (value) => {
  const key = text(value, 30).toUpperCase();
  return /^[A-Z][A-Z0-9_]*-\d+$/.test(key) ? key : '';
};

const keyPrefix = (projectId) => `lifecycle_${projectId}_`;
/** v5.9.0: storage key of one initiative (used by AREX to add generated epics / stories). */
export const initiativeKey = (projectId, initiativeId) => `${keyPrefix(projectId)}${initiativeId}`;

/**
 * A stored report without the per-finding list (v4.31.0). Reports saved before that version still
 * carry `findings`; they are slimmed down the next time the initiative is written.
 */
const compactReport = (report) => {
  if (!report || typeof report !== 'object' || !('findings' in report)) return report;
  const { findings, ...rest } = report;
  return { ...rest, findingsCount: rest.findingsCount ?? (Array.isArray(findings) ? findings.length : 0) };
};

/** Trims a value to a safe, bounded string. */
const text = (value, max = 200) => String(value ?? '').trim().slice(0, max);

/** Only http(s) links are stored, so a deliverable link can never run script when clicked. */
const safeUrl = (value) => {
  const url = text(value, 1000);
  return /^https?:\/\/[^\s]+$/i.test(url) ? url : '';
};

/** A short random id for initiatives and deliverables. */
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const TOO_BIG_MESSAGE = 'La iniciativa llegó al tamaño máximo que Test Pulse puede guardar. Quita entregables que ya no uses o divide la iniciativa en dos.';

const isSafeId = (value) => /^[a-z0-9]{6,24}$/i.test(String(value || ''));

/**
 * Cleans a deliverable sent by the browser. Fields Test Pulse calculates (`report`) are never
 * taken from the browser: they are copied from the stored record instead.
 *
 * @param {Object} raw - Deliverable as sent by the UI.
 * @param {Object} [stored] - The same deliverable as currently stored, if it exists.
 * @param {string} [accountId] - Who is saving; recorded as the author of NEW deliverables.
 * @returns {Object}
 */
function sanitizeDeliverable(raw, stored, accountId) {
  const url = safeUrl(raw?.url);
  // 'findings' = Shift-Left report read from Confluence; 'testplan' = Test Plan workbook attached
  // to a Jira issue and checked against the 17 standard elements; 'link' = any other document.
  // v5.11.0: 'construction' = a document still being written (PO, Technical, Infra…) that AREX
  // 5.0 analyses in rounds; it becomes a 'findings' deliverable once its report is in Confluence.
  const kind = ['findings', 'testplan', 'construction'].includes(raw?.kind) ? raw.kind : 'link';
  const clean = {
    id: isSafeId(raw?.id) ? String(raw.id) : newId(),
    kind,
    name: text(raw?.name, 160) || 'Entregable',
    docType: text(raw?.docType, 40),
    url,
    owner: text(raw?.owner, 120),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.date || '')) ? String(raw.date) : '',
    status: DELIVERABLE_STATUSES.includes(raw?.status) ? raw.status : 'pending',
    notes: text(raw?.notes, 600),
    // v4.24.0: team that produced it (Dev, QA, UAT or ''), used to group findings reports.
    team: cleanLifecycleTeam(raw?.team),
    // v4.24.0: who added it and when. Set once by the server, never taken from the browser.
    // Deliverables created before this version have no author (null).
    createdBy: stored ? (stored.createdBy || null) : (accountId || null),
    createdAt: stored ? (stored.createdAt || null) : new Date().toISOString()
  };
  // v5.9.0: link to the SOURCE document that was reviewed (Confluence or Google Drive). AREX 5.0
  // reads it to propose the backlog; `url` above is the findings report page.
  if (kind === 'findings' || kind === 'construction') clean.sourceUrl = safeUrl(raw?.sourceUrl);
  if (kind === 'construction') {
    // Areas that write the document. Its state (building / ready / reviewed) is NEVER taken from
    // the browser: only the setConstructionState resolver changes it (editors and POs).
    const AREAS = ['PO', 'Técnico', 'Infra', 'UAT', 'Negocio', 'QA'];
    clean.areas = (Array.isArray(raw?.areas) ? raw.areas : []).map(String).filter(a => AREAS.includes(a));
    clean.docState = ['building', 'ready', 'reviewed'].includes(stored?.docState) ? stored.docState : 'building';
    // v5.18.0: once Revisado, the review stays delivered even if the form sends another status.
    if (clean.docState === 'reviewed') clean.status = 'delivered';
    if (stored?.docStateBy) { clean.docStateBy = stored.docStateBy; clean.docStateAt = stored.docStateAt; }
  }
  // v6.0.0: "Cerrar análisis" (every finding attended + QA conclusion). Only the closeReportAnalysis
  // resolver sets or clears it; the browser can never send it.
  if ((kind === 'findings' || kind === 'construction') && stored?.analysis?.closedAt) clean.analysis = stored.analysis;
  // Keep the last report read from Confluence only while the link still points to the same page.
  if (kind === 'findings' && stored?.report && stored.url === url) {
    clean.report = compactReport(stored.report);
    // v4.33.0: "Responsable" and "Fecha de entrega" come from the report (Analista QA and the
    // latest of last edit / analysis date); a value typed by hand stays only when it has none.
    const auto = applyReportAutoFields(clean);
    clean.owner = auto.owner;
    clean.date = auto.date;
  }
  if (kind === 'testplan') {
    // Where the Excel is attached, and the link that covers element 16 (defect management).
    clean.issueKey = issueKeyOf(raw?.issueKey);
    clean.defectsUrl = safeUrl(raw?.defectsUrl);
    // v4.20.1: Test Plan of Test Pulse whose schedule and cycles cover element 14.
    clean.planKey = issueKeyOf(raw?.planKey);
    // Keep the last evaluation only while it still refers to the same Jira issue.
    if (stored?.report && stored.issueKey === clean.issueKey) clean.report = compactReport(stored.report);
  }
  return clean;
}

/** Cleans a whole initiative sent by the browser, preserving server-side fields. */
function sanitizeInitiative(raw, stored, accountId) {
  const now = new Date().toISOString();
  const phases = {};
  for (const phase of LIFECYCLE_PHASES) {
    const storedList = stored?.phases?.[phase]?.deliverables || [];
    const rawList = Array.isArray(raw?.phases?.[phase]?.deliverables) ? raw.phases[phase].deliverables : [];
    phases[phase] = {
      deliverables: rawList.slice(0, MAX_DELIVERABLES_PER_PHASE).map(d =>
        sanitizeDeliverable(d, storedList.find(s => s.id === d?.id), accountId)
      )
    };
  }
  const epicKeys = (Array.isArray(raw?.epicKeys) ? raw.epicKeys : [])
    .map(k => text(k, 30).toUpperCase())
    .filter(k => /^[A-Z][A-Z0-9_]*-\d+$/.test(k));

  return {
    id: stored?.id || newId(),
    name: text(raw?.name, 120) || 'Iniciativa sin nombre',
    description: text(raw?.description, 600),
    epicKeys: [...new Set(epicKeys)].slice(0, MAX_EPICS),
    // v4.21.0: Test Plans followed in phase 04. Each one is shown with its cycles and progress.
    planKeys: [...new Set((Array.isArray(raw?.planKeys) ? raw.planKeys : []).map(issueKeyOf).filter(Boolean))].slice(0, MAX_PLANS),
    // v4.24.0: stories without an epic shown in phase 03 next to the epics.
    storyKeys: [...new Set((Array.isArray(raw?.storyKeys) ? raw.storyKeys : []).map(issueKeyOf).filter(Boolean))].slice(0, MAX_LOOSE_STORIES),
    phases,
    // v6.0.0: data of each functionality of phase 02 (tipo de desarrollo, linked epic). Written
    // only by the saveDesignFeature / linkFeatureEpic resolvers, never taken from the browser.
    features: sanitizeFeatures(stored?.features),
    createdAt: stored?.createdAt || now,
    createdBy: stored?.createdBy || accountId || null,
    updatedAt: now,
    updatedBy: accountId || null
  };
}

/** Lists every initiative of a project, newest first. */
async function listInitiatives(projectId) {
  const prefix = keyPrefix(projectId);
  const initiatives = [];
  let cursor;
  do {
    let query = storage.query().where('key', WhereConditions.beginsWith(prefix)).limit(20);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    for (const item of page?.results || []) {
      if (item?.value?.id) initiatives.push(item.value);
    }
    cursor = page?.nextCursor;
  } while (cursor && initiatives.length < MAX_INITIATIVES);
  return initiatives.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** Storage keys are built from the project reference, so it must be a well-formed ID or key. */
const projectKeyPart = (projectId) => {
  const ref = normalizeProjectRef(projectId);
  if (!ref) throw new Error('Proyecto inválido.');
  return String(ref);
};

/**
 * Reads a findings report from Confluence as the current user and returns its summary.
 * Never throws: a page that cannot be read produces `{ error }`, which the UI shows next to
 * the deliverable while keeping the previous numbers.
 *
 * @param {string} url - Link to the Confluence page.
 * @returns {Promise<Object>}
 */
export async function readFindingsReport(url) {
  const fetchedAt = new Date().toISOString();
  const pageId = extractConfluencePageId(url);
  if (!pageId) {
    return { fetchedAt, error: 'El enlace no es de una página de Confluence. Usa el enlace completo (…/wiki/spaces/…/pages/123456/…), no el enlace corto.' };
  }
  let response;
  try {
    response = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`, {
      headers: { Accept: 'application/json' }
    });
  } catch (e) {
    console.warn('[lifecycle] Confluence request failed:', e?.message);
    return { fetchedAt, pageId, error: 'No se pudo consultar Confluence. Verifica que Test Pulse esté instalado en Confluence y que hayas aceptado el permiso.' };
  }
  if (response.status === 404) {
    return { fetchedAt, pageId, error: 'La página no existe o no tienes permiso para verla en Confluence.' };
  }
  if (!response.ok) {
    console.warn(`[lifecycle] Confluence page ${pageId} answered ${response.status}`);
    return { fetchedAt, pageId, error: `Confluence no permitió leer la página (HTTP ${response.status}).` };
  }
  const page = await response.json();
  const parsed = parseFindingsReport(page?.body?.storage?.value || '');
  return {
    fetchedAt,
    pageId,
    pageTitle: text(page?.title, 255),
    pageVersion: page?.version?.number || null,
    pageUpdatedAt: page?.version?.createdAt || null,
    recognized: parsed.recognized,
    hasStatusColumn: parsed.hasStatusColumn,
    // 'attention-table' = statuses read from section 9, "Estado de atención de hallazgos".
    statusSource: parsed.statusSource,
    general: parsed.general,
    totals: parsed.totals,
    // v4.31.0: the list of findings is NOT stored any more, only its totals (above). The page
    // never showed it, and keeping one row per finding (with the people responsible) inside the
    // initiative is what made initiatives with many reports reach the storage size limit.
    findingsCount: parsed.findings.length,
    maturityPct: parsed.maturityPct,
    maturitySource: parsed.maturitySource,
    error: parsed.recognized ? null : 'No se encontró la tabla de hallazgos. La tabla de detalle debe tener una columna "ID" y columnas como "Tipo de hallazgo" e "Impacto"; el estado se toma de la tabla "Estado de atención de hallazgos" (ID y Estado).'
  };
}

/**
 * Reads a `{ total, passed, failed, blocked, notRun, other }` summary from the `execution-meta`
 * property of a Test Cycle. Test Pulse writes that summary every time the cycle changes, so the
 * progress of a cycle is known without reading its executions one by one.
 */
const cycleCounters = (issue) => {
  const raw = issue?.properties?.['execution-meta'];
  const meta = raw?.value && typeof raw.value === 'object' ? raw.value : raw;
  const number = (value) => Math.max(0, Number(value) || 0);
  return {
    total: number(meta?.total),
    passed: number(meta?.passed),
    failed: number(meta?.failed),
    blocked: number(meta?.blocked),
    notRun: number(meta?.notRun),
    other: number(meta?.other)
  };
};

/**
 * Dates of a Test Cycle as saved in Planning (property `testpulse-schedule`), for the timeline
 * (v4.26.0). Only "YYYY-MM-DD" values are passed on; anything else becomes ''.
 */
const cycleDates = (issue) => {
  const raw = issue?.properties?.['testpulse-schedule'];
  const schedule = raw?.value && typeof raw.value === 'object' ? raw.value : (raw || {});
  const day = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value || '').slice(0, 10)) ? String(value).slice(0, 10) : '');
  return { startDate: day(schedule.startDate), endDate: day(schedule.endDate) };
};

/**
 * Reads one Test Plan of Test Pulse with its children (the Test Cycles linked to it) and the
 * progress of each cycle, as the current user. Used by:
 *   - phase 04 "Ejecutar" of an initiative (v4.21.0), to show plans → cycles → progress;
 *   - element 14 of the Test Plan check ("Periodo y ciclos", v4.20.1).
 *
 * How it is read:
 *   - the period is the schedule saved on the plan (property `testpulse-schedule`, set in
 *     Planning → calendar of the plan);
 *   - the link cycle → plan lives in an issue property, which JQL cannot search, so the cycles of
 *     the project are listed once and matched with the rule Planning uses (planCycleRules.js);
 *   - the counters of each cycle come from its `execution-meta` property.
 *
 * Never throws: a problem is returned as `{ key, error }`.
 *
 * @param {string} planKey - Key of the Test Plan issue, e.g. "CUQ-10".
 * @param {string} [accountId] - Current user. With it, the cycles of a project are listed once
 *        and shared by every plan of that project for 60 seconds (see cachedFor).
 * @returns {Promise<Object>} { key, summary, status, startDate, endDate, cycles: [...], totals }
 */
async function readTestPulsePlanDetail(planKey, accountId, notBefore = 0) {
  try {
    const planRes = await api.asUser().requestJira(
      route`/rest/api/3/issue/${planKey}?fields=summary,project,issuetype,status&properties=testpulse-schedule`,
      { headers: { Accept: 'application/json' } }
    );
    if (!planRes.ok) return { key: planKey, error: `No se pudo leer el plan ${planKey} en Jira (HTTP ${planRes.status}).` };
    const plan = await planRes.json();
    const rawSchedule = plan?.properties?.['testpulse-schedule'];
    const schedule = rawSchedule?.value && typeof rawSchedule.value === 'object' ? rawSchedule.value : (rawSchedule || {});

    // Cycles of the project. Listing them is the expensive part, so it is done once per project
    // and user, and shared between the plans read in this and the next requests.
    const projectId = String(plan?.fields?.project?.id || '');
    const listProjectCycles = async () => {
      // Cycle issue types of the project, by name (each project may name them differently).
      const projectRes = await api.asUser().requestJira(route`/rest/api/3/project/${projectId}`, { headers: { Accept: 'application/json' } });
      const cycleTypes = projectRes.ok
        ? ((await projectRes.json())?.issueTypes || []).map(type => String(type?.name || '')).filter(name => /cycle|ciclo/i.test(name))
        : [];
      if (cycleTypes.length === 0) return [];
      const typeList = cycleTypes.map(name => jqlQuote(name)).join(',');
      return searchAll(
        `project = ${projectId} AND issuetype in (${typeList})`,
        // v4.26.0: `testpulse-schedule` brings each cycle's dates for the Lifecycle timeline,
        // in the same search (Jira returns at most 5 properties per search; this is the 4th).
        ['summary', 'status', 'parent'], 1000, ['testops-plan-link', 'testpulse-v2', 'execution-meta', 'testpulse-schedule']
      );
    };
    let projectCycles = [];
    if (/^\d+$/.test(projectId)) {
      projectCycles = accountId
        ? await cachedFor(`cycles:${accountId}:${projectId}`, listProjectCycles, { notBefore })
        : await listProjectCycles();
    }

    const cycles = (projectCycles || [])
      .filter(issue => isSamePlan(currentPlanRefOfCycle(issue), { id: plan.id, key: plan.key }))
      .map(issue => ({
        key: issue.key,
        summary: text(issue?.fields?.summary, 160),
        status: text(issue?.fields?.status?.name, 40),
        ...cycleDates(issue),
        ...cycleCounters(issue)
      }))
      .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));

    // Totals of the plan = sum of its cycles.
    const totals = { total: 0, passed: 0, failed: 0, blocked: 0, notRun: 0, other: 0 };
    for (const cycle of cycles) for (const field of Object.keys(totals)) totals[field] += cycle[field];

    return {
      key: plan.key || planKey,
      summary: text(plan?.fields?.summary, 160),
      status: text(plan?.fields?.status?.name, 40),
      startDate: text(schedule.startDate, 10),
      endDate: text(schedule.endDate, 10),
      cycles,
      totals
    };
  } catch (e) {
    console.warn('[lifecycle] Test Pulse plan read failed:', e?.message);
    return { key: planKey, error: `No se pudo leer el plan ${planKey} de Test Pulse.` };
  }
}

/**
 * What element 14 of the Test Plan check needs from a Test Pulse plan: its period and how many
 * cycles it has.
 *
 * @param {string} planKey
 * @returns {Promise<{key: string, startDate?: string, endDate?: string, cycles?: number, error?: string}>}
 */
async function readTestPulsePlan(planKey) {
  const detail = await readTestPulsePlanDetail(planKey);
  if (detail.error) return detail;
  return { key: detail.key, startDate: detail.startDate, endDate: detail.endDate, cycles: detail.cycles.length };
}

/**
 * Reads the Test Plan workbook attached to a Jira issue, as the current user, and checks it
 * against the 17 standard elements (see testPlanChecklist.js). Never throws: a problem produces
 * `{ error }`, shown next to the deliverable while the previous evaluation is kept.
 *
 * Which attachment is used: the newest .xlsx of the issue; when several exist, one whose name
 * contains "plan" is preferred. Uploading a new version to the same issue is enough to update.
 *
 * @param {Object} deliverable - Stored deliverable of kind 'testplan' (issueKey, defectsUrl).
 * @param {Object} initiative - Stored initiative (its epics cover element 15).
 * @returns {Promise<Object>}
 */
async function readTestPlanReport(deliverable, initiative) {
  const fetchedAt = new Date().toISOString();
  const base = { reportKind: 'testplan', fetchedAt, issueKey: deliverable.issueKey || '' };
  if (!deliverable.issueKey) {
    return { ...base, error: 'Captura la clave de la incidencia de Jira donde está adjunto el Excel del plan (por ejemplo CUQ-123).' };
  }
  try {
    // 1. List the attachments of the issue (Jira checks that the user can see the issue).
    const issueRes = await api.asUser().requestJira(route`/rest/api/3/issue/${deliverable.issueKey}?fields=attachment`, {
      headers: { Accept: 'application/json' }
    });
    if (!issueRes.ok) {
      return { ...base, error: `Jira no permitió leer la incidencia ${deliverable.issueKey} (HTTP ${issueRes.status}).` };
    }
    const attachments = ((await issueRes.json())?.fields?.attachment || [])
      .filter(item => /\.xlsx$/i.test(String(item?.filename || '')))
      .sort((a, b) => String(b.created).localeCompare(String(a.created)));
    const attachment = attachments.find(item => /plan/i.test(item.filename)) || attachments[0];
    if (!attachment) {
      return { ...base, error: `La incidencia ${deliverable.issueKey} no tiene ningún Excel (.xlsx) adjunto.` };
    }
    const fileInfo = {
      fileName: text(attachment.filename, 255),
      fileCreated: attachment.created || null,
      fileAuthor: text(attachment.author?.displayName, 120)
    };
    if (Number(attachment.size) > MAX_TEST_PLAN_BYTES) {
      return { ...base, ...fileInfo, error: 'El Excel adjunto pesa más de 5 MB; no se puede evaluar.' };
    }

    // 2. Download it and read its cells.
    const contentRes = await api.asUser().requestJira(route`/rest/api/3/attachment/content/${String(attachment.id)}`);
    if (contentRes.status !== 200) {
      return { ...base, ...fileInfo, error: `No se pudo descargar el Excel adjunto (HTTP ${contentRes.status}).` };
    }
    const workbook = readXlsx(Buffer.from(await contentRes.arrayBuffer()));

    // 3. Check the 17 elements.
    const evaluation = evaluateTestPlan(workbook, {
      epicCount: (initiative?.epicKeys || []).length,
      defectsUrl: deliverable.defectsUrl,
      // Element 14 comes from Test Pulse when a plan was captured on the deliverable.
      testPulsePlan: deliverable.planKey ? await readTestPulsePlan(deliverable.planKey) : null
    });
    return {
      ...base,
      ...fileInfo,
      recognized: evaluation.recognized,
      elements: evaluation.elements,
      totals: evaluation.totals,
      compliancePct: evaluation.compliancePct,
      error: evaluation.recognized ? null : 'El Excel no tiene la estructura de la plantilla de Plan de Pruebas (hojas "Estrategia", "Recursos", "Datos o Insumos", "Registro de riesgos" y "Planeación").'
    };
  } catch (e) {
    console.warn('[lifecycle] test plan read failed:', e?.message);
    return { ...base, error: `No se pudo leer el Excel del plan: ${e?.message || 'error desconocido'}` };
  }
}

/** Runs one page of a JQL search as the current user. */
async function searchPage(jql, fields, nextPageToken, properties) {
  const body = { jql, fields, maxResults: 100 };
  // Issue properties to return with each issue (Jira accepts at most 5 per search).
  if (properties?.length) body.properties = properties;
  if (nextPageToken) body.nextPageToken = nextPageToken;
  const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`Jira no pudo completar la búsqueda (HTTP ${response.status}).`);
  return response.json();
}

/**
 * Reads issues BY KEY with `POST /rest/api/3/issue/bulkfetch`, as the current user (v4.28.2).
 *
 * Why not a JQL `key in (…)` search: if ONE key of the list was deleted, moved or cannot be seen
 * by the user, Jira rejects the whole query, so every other issue of the list came back empty
 * too. That is why some epics appeared without a name. Bulk fetch returns every issue it can
 * read and reports only the failing ones apart (`issueErrors`).
 *
 * Read 100 keys per request (the API limit), four requests at a time.
 *
 * @param {string[]} keys - Issue keys.
 * @param {string[]} fields - Fields to return.
 * @param {string[]} [properties] - Issue properties to return.
 * @returns {Promise<Object[]>} The issues that could be read (missing ones are skipped).
 */
async function fetchIssuesByKeys(keys, fields, properties) {
  const chunks = [];
  for (let i = 0; i < keys.length; i += 100) chunks.push(keys.slice(i, i + 100));
  const results = await mapLimit(chunks, 4, async (chunk) => {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/bulkfetch`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      // `properties` (v4.29.0): issue properties to return too, e.g. 'testpulse-run-data'.
      body: JSON.stringify({ issueIdsOrKeys: chunk, fields, ...(properties?.length ? { properties } : {}) })
    });
    if (!response.ok) {
      // Logged without keys or titles: only how many and the HTTP status.
      console.warn(`[lifecycle] bulkfetch HTTP ${response.status} for ${chunk.length} issue(s)`);
      return [];
    }
    const body = await response.json();
    if (Array.isArray(body?.issueErrors) && body.issueErrors.length > 0) {
      console.log(`[lifecycle] bulkfetch skipped ${body.issueErrors.length} issue(s) that could not be read`);
    }
    return body?.issues || [];
  });
  return results.flat();
}

/** Runs a JQL search up to `maxIssues` issues. */
async function searchAll(jql, fields, maxIssues, properties) {
  const issues = [];
  let token;
  do {
    const page = await searchPage(jql, fields, token, properties);
    issues.push(...(page.issues || []));
    token = page.nextPageToken;
  } while (token && issues.length < maxIssues);
  return issues.slice(0, maxIssues);
}

// Issue type names are matched loosely so the projects' own names keep working.
const typeName = (issue) => String(issue?.fields?.issuetype?.name || '').toLowerCase();
const isTestCase = (issue) => { const t = typeName(issue); return t.includes('test case') || t.includes('caso de prueba'); };
const isTestRun = (issue) => typeName(issue).includes('test run');
const isBug = (issue) => { const t = typeName(issue); return t === 'bug' || t === 'error' || t.includes('defect'); };
/**
 * Reporter ("Informador") of an issue: { accountId, displayName } or null (v4.25.0). The
 * reporter decides the team an epic or a story belongs to in phase 03.
 */
const reporterOf = (issue) => {
  const reporter = issue?.fields?.reporter;
  return reporter?.accountId ? { accountId: String(reporter.accountId), displayName: text(reporter.displayName, 120) } : null;
};
const linkedIssues = (issue) => (issue?.fields?.issuelinks || []).map(l => l.outwardIssue || l.inwardIssue).filter(Boolean);

/**
 * Calculates phases 3 (Construir) and 4 (Ejecutar) for the epics of an initiative:
 * stories, stories with at least one test case, test cases, executions by status and bugs.
 *
 * Costs 2 searches for a typical initiative (stories, then test cases), read as the user.
 *
 * v4.24.0: `storyKeys` are stories WITHOUT an epic added directly to the initiative. They are
 * read by key, counted in the same totals and returned one by one in `looseStories`.
 *
 * @param {string[]} epicKeys
 * @param {string[]} [storyKeys]
 * @param {Map<string,string>} [teamByAccount] v4.51.0: accountId → team ('dev' | 'qa' | 'uat'),
 *   so the coverage counts only QA's test cases (UAT and Dev cases are returned apart).
 * @returns {Promise<Object>}
 */
async function computeProgress(epicKeys, storyKeys = [], teamByAccount = new Map()) {
  const noRuns = () => ({ total: 0, passed: 0, failed: 0, blocked: 0, notRun: 0, other: 0 });
  const empty = { stories: 0, storiesWithCases: 0, cases: 0, uatCases: 0, devCases: 0, runs: noRuns(), bugs: { total: 0, open: 0 }, epics: [], looseStories: [], truncated: false };
  if (!epicKeys.length && !storyKeys.length) return empty;

  // The epics are searched in groups of 50, three groups at a time (v4.22.2): an initiative with
  // hundreds of epics costs a few parallel searches instead of one huge, slow query.
  // `parent` and `summary` (v4.21.0) let phase 03 show each epic with its own figures.
  const epicGroups = [];
  for (let i = 0; i < epicKeys.length; i += EPICS_PER_SEARCH) epicGroups.push(epicKeys.slice(i, i + EPICS_PER_SEARCH));
  // v4.22.3: the epics themselves are also read (only their title). Before, the title was taken
  // from the stories, so an epic WITHOUT stories appeared with no name. Both searches of a group
  // run at the same time, so this adds requests but almost no waiting.
  // v5.9.0: `labels` tells which epics / stories are AREX drafts pending static analysis.
  const storyFields = ['issuetype', 'issuelinks', 'status', 'summary', 'parent', 'labels'];
  // The epics themselves (title and, since v4.25.0, reporter) are read by key with bulk fetch
  // (v4.28.2), at the same time as the stories.
  const [storyGroups, epicIssues] = await Promise.all([
    mapLimit(epicGroups, 3, async (group) => {
      const keyList = group.map(k => jqlQuote(k)).join(',');
      try {
        return await searchAll(`parent in (${keyList})`, storyFields, MAX_STORIES_PER_SEARCH);
      } catch (e) {
        // v4.28.2: one epic of the group that no longer exists (or cannot be seen) makes Jira
        // reject the whole query. Then each epic is searched on its own, so only that one is
        // left without stories instead of the whole group.
        console.warn(`[lifecycle] stories of ${group.length} epic(s) failed as a group; retrying one by one`);
        const single = await mapLimit(group, 3, (key) =>
          searchAll(`parent = ${jqlQuote(key)}`, storyFields, MAX_STORIES_PER_SEARCH).catch(() => []));
        return single.flat();
      }
    }),
    fetchIssuesByKeys(epicKeys, ['summary', 'reporter', 'labels'])
  ]);
  const epicIssuesByKey = new Map(epicIssues.map(issue => [String(issue.key).toUpperCase(), issue]));
  const epicTitles = new Map([...epicIssuesByKey].map(([key, issue]) => [key, text(issue?.fields?.summary, 160)]));
  const epicStories = storyGroups.flat();

  // v4.24.0: stories added without an epic (same fields). A story
  // that is ALSO under one of the initiative's epics is counted only once, under its epic.
  // v4.28.2: read by key with bulk fetch, so one deleted story does not hide the others.
  const looseIssues = await fetchIssuesByKeys(storyKeys, ['issuetype', 'issuelinks', 'status', 'summary', 'parent', 'reporter', 'labels']);
  const seenStoryKeys = new Set(epicStories.map(issue => String(issue.key).toUpperCase()));
  const stories = [...epicStories, ...looseIssues.filter(issue => !seenStoryKeys.has(String(issue.key).toUpperCase()))];
  // True when some group had more stories than are read at once: the figures are then partial.
  const storiesTruncated = storyGroups.some(group => group.length >= MAX_STORIES_PER_SEARCH);

  // One entry per epic of the initiative, in the order they were added. An epic without stories
  // still appears (with zeros) so it is visible that nothing has been built for it yet.
  // `runs` (v4.22.0) are the executions of the epic's test cases: they give its general status.
  // v4.27.0: `storyList` = the epic's stories one by one (key, title, status, test cases and the
  // executions of those cases), so phase 03 can open an epic and point at stories WITHOUT cases.
  // The v5.9.0 label (tp-pendiente-analisis-estatico) still counts, for drafts created with it.
  const isDraft = (issue) => (issue?.fields?.labels || []).some(l => l === AREX_DRAFT_LABEL || l === 'tp-pendiente-analisis-estatico');
  // v5.10.0: origin (generated from a reviewed document) and result of the accepted static review.
  const fromDoc = (issue) => (issue?.fields?.labels || []).includes('tp-generado-de-documento');
  const AE = { 'tp-ae-apta': 'Apta', 'tp-ae-con-observaciones': 'Apta con observaciones', 'tp-ae-no-apta': 'No apta' };
  const aeOf = (issue) => { const l = (issue?.fields?.labels || []).find(x => AE[x]); return l ? AE[l] : ''; };
  const epicMap = new Map(epicKeys.map(key => [key, { key, summary: epicTitles.get(key) || '', reporter: reporterOf(epicIssuesByKey.get(key)), draft: isDraft(epicIssuesByKey.get(key)), stories: 0, storiesWithCases: 0, cases: 0, runs: noRuns(), storyList: [] }]));
  // v4.24.0: one entry per story without epic, in the order they were added. A story the user
  // cannot see (or that was deleted) still appears, with zeros, so it can be removed.
  const looseMap = new Map(storyKeys.map(key => [key, { key, summary: '', status: '', reporter: null, stories: 1, storiesWithCases: 0, cases: 0, runs: noRuns() }]));
  // Test case key → groups (epic or loose-story entries) it belongs to, to credit each
  // execution to its group(s).
  const caseGroups = new Map();
  const groupCases = new Map();

  const caseKeys = new Set();
  const bugs = new Map(); // key → is it open?
  // v4.51.0: the cases of each story are kept and counted AFTER their authors are known.
  const storyCaseLists = []; // { caseKeys, targets: [group, storyEntry] }
  const noteBug = (issue) => bugs.set(issue.key, issue?.fields?.status?.statusCategory?.key !== 'done');

  for (const story of stories) {
    if (isTestCase(story) || isTestRun(story)) continue; // defensive: only requirements count as stories
    if (isBug(story)) { noteBug(story); continue; }
    const links = linkedIssues(story);
    const storyCases = links.filter(isTestCase);
    storyCases.forEach(c => caseKeys.add(c.key));
    links.filter(isBug).forEach(noteBug);

    // Per-group breakdown: the story's epic, or the story itself when it was added on its own.
    const parentKey = String(story?.fields?.parent?.key || '').toUpperCase();
    const storyKey = String(story?.key || '').toUpperCase();
    const epic = epicMap.get(parentKey);
    const loose = epic ? null : looseMap.get(storyKey);
    if (epic) {
      epic.summary = epic.summary || text(story?.fields?.parent?.fields?.summary, 160);
      epic.stories++;
    }
    if (loose) {
      loose.summary = text(story?.fields?.summary, 160);
      loose.status = text(story?.fields?.status?.name, 40);
      loose.reporter = reporterOf(story);
      loose.draft = isDraft(story);
      loose.fromDoc = fromDoc(story);
      loose.ae = aeOf(story);
    }
    const group = epic || loose;
    const storyEntry = group && epic
      ? { key: story.key, summary: text(story?.fields?.summary, 160), status: text(story?.fields?.status?.name, 40), draft: isDraft(story), fromDoc: fromDoc(story), ae: aeOf(story),
        // v6.0.0: validation story of what a PROVIDER delivers (reception tests), not internal work.
        provider: (story?.fields?.labels || []).some(l => PROVIDER_LABELS.includes(l)), cases: 0, uatCases: 0, runs: noRuns() }
      : null;
    if (storyEntry) epic.storyList.push(storyEntry);
    const targets = [group, storyEntry].filter(Boolean);
    storyCaseLists.push({ caseKeys: storyCases.map(c => c.key), targets });
    // Executions are credited for EVERY linked case (phase 04 is unchanged).
    for (const target of targets) {
      storyCases.forEach(c => {
        if (!caseGroups.has(c.key)) caseGroups.set(c.key, new Set());
        caseGroups.get(c.key).add(target);
      });
    }
  }
  const storyCount = stories.filter(s => !isTestCase(s) && !isTestRun(s) && !isBug(s)).length;

  // Executions: every Test Run is linked to its Test Case, and the link carries the run's status.
  const runs = { ...empty.runs };
  const seenRuns = new Set();
  const caseList = [...caseKeys].slice(0, MAX_CASES);
  // The test cases are read in groups of 100. The groups are independent, so they are requested
  // four at a time instead of one by one (v4.22.1).
  // v4.28.2: read by key with bulk fetch (100 per request, four at a time): one deleted test
  // case no longer makes the executions of the other 99 disappear.
  // v4.51.0: `reporter` tells who designed each case (QA, UAT or Dev, from "Equipos").
  const testCases = await fetchIssuesByKeys(caseList, ['issuelinks', 'reporter']);
  const teamOfCase = new Map(testCases.map(tc => [tc.key, caseTeam(tc, teamByAccount)]));
  const split = splitStoryCases(storyCaseLists, teamOfCase);
  const storiesWithCases = split.storiesWithQaCases;
  // Per group / story: QA cases give coverage ("cases"), UAT scenarios are counted apart.
  for (const entry of storyCaseLists) {
    const hasQa = entry.caseKeys.some(key => (teamOfCase.get(key) || 'qa') === 'qa');
    // targets[0] is the epic (or the loose story itself); it counts the story once.
    if (hasQa && entry.targets[0]) entry.targets[0].storiesWithCases++;
    for (const target of entry.targets) {
      if (!groupCases.has(target)) groupCases.set(target, { qa: new Set(), uat: new Set() });
      const g = groupCases.get(target);
      for (const key of entry.caseKeys) {
        const t = teamOfCase.get(key) || 'qa';
        if (t === 'qa') g.qa.add(key); else if (t === 'uat') g.uat.add(key);
      }
    }
  }
  for (const epic of epicMap.values()) {
    for (const st of epic.storyList) { const g = groupCases.get(st); st.cases = g?.qa.size || 0; st.uatCases = g?.uat.size || 0; }
    // Stories without QA cases first, then by key, so the gaps are seen at a glance.
    epic.storyList.sort((a, b) => (a.cases > 0) - (b.cases > 0) || String(a.key).localeCompare(String(b.key), undefined, { numeric: true }));
  }
  for (const group of [...epicMap.values(), ...looseMap.values()]) { const g = groupCases.get(group); group.cases = g?.qa.size || 0; group.uatCases = g?.uat.size || 0; }

  // v4.29.0: Test Runs that were taken OUT of their cycle are not executions of the initiative.
  // When an executed case is removed from a cycle, its run is kept (to preserve the result) but
  // unlinked from the cycle and flagged `unlinkedFromCycle` in its `testpulse-run-data`
  // property. It is still linked to the test case, so until now it was counted (a "limbo" run).
  // The flag is only in the run itself, so the runs are read once more, by key, 100 per request.
  const runKeys = new Set();
  for (const testCase of testCases) {
    for (const linked of linkedIssues(testCase)) if (isTestRun(linked)) runKeys.add(linked.key);
  }
  const outOfCycle = new Set();
  if (runKeys.size > 0) {
    const runIssues = await fetchIssuesByKeys([...runKeys], ['status'], ['testpulse-run-data']);
    for (const run of runIssues) {
      const raw = run?.properties?.['testpulse-run-data'];
      const data = raw?.value && typeof raw.value === 'object' ? raw.value : (raw || {});
      if (data.unlinkedFromCycle === true) outOfCycle.add(run.key);
    }
  }

  for (const cases of [testCases]) {
    for (const testCase of cases) {
      for (const linked of linkedIssues(testCase)) {
        if (isBug(linked)) { noteBug(linked); continue; }
        if (!isTestRun(linked) || seenRuns.has(linked.key)) continue;
        seenRuns.add(linked.key);
        if (outOfCycle.has(linked.key)) continue; // removed from its cycle: not counted
        const status = String(linked?.fields?.status?.name || '').toLowerCase();
        let bucket = 'other';
        if (status.startsWith('pass')) bucket = 'passed';
        else if (status.startsWith('fail')) bucket = 'failed';
        else if (status.startsWith('block')) bucket = 'blocked';
        else if (status === 'not run' || status === 'to do') bucket = 'notRun';
        runs.total++;
        runs[bucket]++;
        // The same execution also counts for the epic(s) / loose stories of its test case.
        for (const group of caseGroups.get(testCase.key) || []) {
          group.runs.total++;
          group.runs[bucket]++;
        }
      }
    }
  }

  return {
    stories: storyCount,
    storiesWithCases,
    // v4.51.0: QA's test cases only; UAT scenarios and cases written by Dev come apart.
    cases: split.qa.size + Math.max(0, caseKeys.size - testCases.length),
    uatCases: split.uat.size,
    devCases: split.dev.size,
    runs,
    bugs: { total: bugs.size, open: [...bugs.values()].filter(Boolean).length },
    epics: [...epicMap.values()],
    looseStories: [...looseMap.values()],
    truncated: storiesTruncated || caseKeys.size > MAX_CASES,
    // v4.29.0: how many runs were left out because they were removed from their cycle.
    runsOutOfCycle: outOfCycle.size
  };
}

/**
 * Lists the epics and the Test Plans of a project for the picker of phases 03 and 04, as the
 * current user. v4.24.0: also the stories that have NO epic, for phase 03.
 *
 * @param {string} projectId - Project id or key, already validated.
 * @returns {Promise<{epics: Array, plans: Array, stories: Array, maxEpics: number, maxPlans: number, maxStories: number}>}
 */
async function listCandidates(projectId) {
  // The names of the issue types differ between projects ("Epic" / "Épica", "Test Plan" /
  // "Plan de Pruebas" / "Test Set"), so they are taken from the project itself:
  //   - epics are the types one level above stories (hierarchyLevel 1);
  //   - Test Plans are recognized by name.
  const projectRes = await api.asUser().requestJira(route`/rest/api/3/project/${projectId}`, { headers: { Accept: 'application/json' } });
  if (!projectRes.ok) throw new Error(`Jira no permitió leer el proyecto (HTTP ${projectRes.status}).`);
  const issueTypes = (await projectRes.json())?.issueTypes || [];
  const epicTypes = issueTypes.filter(type => type?.hierarchyLevel === 1).map(type => String(type.name));
  const planTypes = issueTypes.map(type => String(type?.name || ''))
    .filter(name => /test ?plan|plan de prueba|test ?set|conjunto de prueba/i.test(name));
  // Requirement types: the standard level (hierarchyLevel 0) whose name says story/requirement
  // ("Historia", "Story", "Enhancement"…). Tasks, bugs and the test types are left out.
  const storyTypes = issueTypes
    .filter(type => type?.hierarchyLevel === 0)
    .map(type => String(type?.name || ''))
    .filter(name => /histori|story|enhancement|mejora|requerim|requirement/i.test(name));

  // `extra` narrows the search, e.g. "parent is EMPTY" for stories without an epic.
  const list = async (typeNames, extra = '') => {
    if (typeNames.length === 0) return [];
    const types = typeNames.map(name => jqlQuote(name)).join(',');
    const issues = await searchAll(
      `project = ${jqlQuote(projectId)} AND issuetype in (${types})${extra} ORDER BY created DESC`,
      ['summary', 'status'], MAX_CANDIDATES
    );
    return issues.map(issue => ({
      key: issue.key,
      summary: text(issue?.fields?.summary, 160),
      status: text(issue?.fields?.status?.name, 40)
    }));
  };
  const [epics, plans, stories] = await Promise.all([
    list(epicTypes),
    list(planTypes),
    list(storyTypes, ' AND parent is EMPTY')
  ]);
  // v4.30.3: counts and issue-type NAMES only (no keys or titles), to see why a list is empty.
  console.log(`[lifecycle] candidates project=${projectId} epics=${epics.length} plans=${plans.length} stories=${stories.length} storyTypes=${JSON.stringify(storyTypes)}`);
  return { epics, plans, stories, maxEpics: MAX_EPICS, maxPlans: MAX_PLANS, maxStories: MAX_LOOSE_STORIES };
}

/**
 * Registers the lifecycle resolvers on the shared Forge Resolver instance.
 *
 * @param {import('@forge/resolver').default} resolver - Forge Resolver instance.
 */
/** Reads the editors list of a project (empty when nobody has been picked yet). */
async function readLifecycleEditors(projectId) {
  const stored = await storage.get(lifecycleEditorsKey(projectId));
  return Array.isArray(stored?.editors) ? stored.editors : [];
}

/** Reads the team members list of a project (v4.25.0; empty until an admin fills it). */
async function readLifecycleTeams(projectId) {
  const stored = await storage.get(lifecycleTeamsKey(projectId));
  return Array.isArray(stored?.members) ? stored.members : [];
}

/**
 * Can the current user change the lifecycle of `projectId`? (v4.19.0)
 * Project administrators and superusers always can; everybody else only when a project
 * administrator added them to the editors list in Settings.
 *
 * @param {string} projectId - Project id already cleaned with projectKeyPart.
 * @param {Object} context - Forge resolver context (`context.accountId`).
 * @returns {Promise<boolean>}
 */
export async function canEditLifecycle(projectId, context) {
  if (await canAdministerProject(projectId, context)) return true;
  return isListedLifecycleEditor(await readLifecycleEditors(projectId), context?.accountId);
}

/** Throws `AuthorizationError('FORBIDDEN')` unless the user may change the lifecycle. */
async function requireLifecycleEditor(projectId, context) {
  if (!(await canEditLifecycle(projectId, context))) {
    throw new AuthorizationError('FORBIDDEN', 'Solo los editores de Lifecycle de este proyecto pueden hacer cambios. Pide a un administrador del proyecto que te agregue en Configuración.');
  }
}

export const registerLifecycleResolvers = (resolver) => {
  // Lists the initiatives of a project with their phases and deliverables. Everybody who can use
  // Test Pulse in the project can read it; `canEdit` tells the UI whether to show edit controls
  // (the server checks again on every change, the flag is only for display).
  resolver.define('getLifecycle', async ({ payload, context }) => {
    const projectId = projectKeyPart(payload.projectId);
    const [initiatives, canEdit, editors, members] = await Promise.all([
      listInitiatives(projectId),
      canEditLifecycle(projectId, context),
      readLifecycleEditors(projectId),
      readLifecycleTeams(projectId)
    ]);
    // Names and teams of the known people (v4.24.0; team lists since v4.25.0), so the page can
    // group reports, epics and stories by team or by person, and pre-select the team of whoever
    // adds a new report.
    const people = mergeLifecyclePeople(members, editors);
    const me = people.find(person => person.accountId === context?.accountId);
    return { initiatives, canEdit, people, myTeam: me?.team || '' };
  });

  // Returns who may edit the lifecycle of the project, for the Settings card.
  resolver.define('getLifecycleEditors', async ({ payload, context }) => {
    const projectId = projectKeyPart(payload.projectId);
    const [editors, canManage] = await Promise.all([
      readLifecycleEditors(projectId),
      canAdministerProject(projectId, context)
    ]);
    return { editors, canManage };
  });

  // Replaces the editors list of the project (project administrators only).
  resolver.define('saveLifecycleEditors', async ({ payload, context }) => {
    const projectId = projectKeyPart(payload.projectId);
    await requireProjectAdmin(projectId, context);
    const editors = sanitizeLifecycleEditors(payload.editors);
    await storage.set(lifecycleEditorsKey(projectId), {
      editors,
      updatedAt: new Date().toISOString(),
      updatedBy: context?.accountId || null
    });
    return { editors };
  });

  // v4.25.0: who belongs to the Dev, QA and UAT teams. Everybody can read it; only project
  // administrators change it (same rule as the editors list).
  resolver.define('getLifecycleTeams', async ({ payload, context }) => {
    const projectId = projectKeyPart(payload.projectId);
    const [members, canManage] = await Promise.all([
      readLifecycleTeams(projectId),
      canAdministerProject(projectId, context)
    ]);
    return { members, canManage };
  });

  resolver.define('saveLifecycleTeams', async ({ payload, context }) => {
    const projectId = projectKeyPart(payload.projectId);
    await requireProjectAdmin(projectId, context);
    const members = sanitizeLifecycleTeamMembers(payload.members);
    await storage.set(lifecycleTeamsKey(projectId), {
      members,
      updatedAt: new Date().toISOString(),
      updatedBy: context?.accountId || null
    });
    return { members };
  });

  // Creates or updates one initiative (lifecycle editors only).
  resolver.define('saveLifecycleInitiative', async ({ payload, context }) => {
    const projectId = projectKeyPart(payload.projectId);
    await requireLifecycleEditor(projectId, context);
    const raw = payload.initiative || {};
    let stored = null;
    if (raw.id) {
      if (!isSafeId(raw.id)) throw new Error('Iniciativa inválida.');
      stored = await storage.get(`${keyPrefix(projectId)}${raw.id}`);
      if (!stored) throw new Error('La iniciativa ya no existe. Recarga la vista.');
    } else if ((await listInitiatives(projectId)).length >= MAX_INITIATIVES) {
      throw new Error(`Se alcanzó el máximo de ${MAX_INITIATIVES} iniciativas por proyecto.`);
    }
    // v4.31.0: this whole-initiative save is only used to CREATE initiatives (and by browser tabs
    // opened before v4.23.6). A stale copy must never erase documents: whatever is stored and
    // missing from the copy is put back.
    let source = raw;
    if (stored) {
      const fixed = restoreMissingDeliverables(stored, raw);
      source = fixed.raw;
      if (fixed.restored > 0) {
        console.warn(`[lifecycle] saveLifecycleInitiative kept ${fixed.restored} deliverable(s) missing from a stale copy initiative=${stored.id} by=${context?.accountId || 'n/a'}`);
      }
    }
    const initiative = sanitizeInitiative(source, stored, context?.accountId);
    if (!fitsInStorage(initiative)) throw new Error(TOO_BIG_MESSAGE);
    await storage.set(`${keyPrefix(projectId)}${initiative.id}`, initiative);
    return { initiative };
  });

  // v4.23.6: applies ONE change (add/edit/remove a deliverable, add/remove epics or plans, rename)
  // to the version of the initiative stored right now, instead of replacing the whole initiative
  // with the browser's copy. Two changes that overlap no longer erase each other.
  resolver.define('updateLifecycleInitiative', async ({ payload, context }) => {
    const projectId = projectKeyPart(payload.projectId);
    await requireLifecycleEditor(projectId, context);
    if (!isSafeId(payload.initiativeId)) throw new Error('Iniciativa inválida.');
    const key = `${keyPrefix(projectId)}${payload.initiativeId}`;
    // Read as late as possible: everything between this read and the write below is synchronous
    // except the write itself, so the window in which another change could slip in is minimal.
    const stored = await storage.get(key);
    if (!stored) throw new Error('La iniciativa ya no existe. Recarga la vista.');
    const initiative = sanitizeInitiative(applyLifecycleOperation(stored, payload.op), stored, context?.accountId);
    // v4.31.0: a deliverable may only disappear through an explicit "Quitar".
    const lost = lostDeliverables(stored, initiative, payload.op);
    if (lost.length > 0) {
      console.error(`[lifecycle] refused update that would drop ${lost.length} deliverable(s) initiative=${stored.id} op=${String(payload.op?.type).slice(0, 30)} by=${context?.accountId || 'n/a'}`);
      throw new Error('El cambio se canceló porque habría quitado documentos que no elegiste. Recarga la vista e inténtalo de nuevo.');
    }
    if (!fitsInStorage(initiative)) throw new Error(TOO_BIG_MESSAGE);
    await storage.set(key, initiative);
    // Only ids and counts are logged (no names, links or people), to trace lost changes.
    const count = LIFECYCLE_PHASES.reduce((sum, phase) => sum + (initiative.phases?.[phase]?.deliverables?.length || 0), 0);
    console.log(`[lifecycle] update initiative=${initiative.id} op=${String(payload.op?.type).slice(0, 30)} phase=${String(payload.op?.phaseId || '-').slice(0, 10)} deliverables=${count} by=${context?.accountId || 'n/a'}`);
    return { initiative };
  });

  // Deletes an initiative (project administrators only). Jira and Confluence are not touched.
  resolver.define('deleteLifecycleInitiative', async ({ payload, context }) => {
    const projectId = projectKeyPart(payload.projectId);
    await requireProjectAdmin(projectId, context);
    if (!isSafeId(payload.initiativeId)) throw new Error('Iniciativa inválida.');
    await storage.delete(`${keyPrefix(projectId)}${payload.initiativeId}`);
    return { deleted: true };
  });

  // Re-reads from Confluence the findings report(s) of an initiative and stores their totals.
  // `deliverableId` limits the refresh to one report; without it, every report is refreshed.
  resolver.define('refreshLifecycleFindings', async ({ payload }) => {
    const projectId = projectKeyPart(payload.projectId);
    if (!isSafeId(payload.initiativeId)) throw new Error('Iniciativa inválida.');
    const key = `${keyPrefix(projectId)}${payload.initiativeId}`;
    const initiative = await storage.get(key);
    if (!initiative) throw new Error('La iniciativa ya no existe. Recarga la vista.');

    // v4.31.0: `deliverableIds` (a list) lets the page refresh EVERY report in batches; before,
    // only the first 10 of an initiative were ever re-read.
    const wantedIds = Array.isArray(payload.deliverableIds) ? new Set(payload.deliverableIds.map(String)) : null;
    const targets = [];
    for (const phase of LIFECYCLE_PHASES) {
      for (const deliverable of initiative.phases?.[phase]?.deliverables || []) {
        const wanted = wantedIds ? wantedIds.has(String(deliverable.id))
          : (!payload.deliverableId || deliverable.id === payload.deliverableId);
        if (deliverable.kind === 'findings' && deliverable.url && wanted) targets.push(deliverable);
        // v4.20.0: the Test Plan workbook attached in Jira is re-evaluated the same way.
        if (deliverable.kind === 'testplan' && wanted) targets.push(deliverable);
      }
    }
    // At most 10 pages per call (read three at a time) keeps the resolver well inside its time
    // limit; the ids left are returned in `remaining` so the page asks for them next.
    const batch = targets.slice(0, 10);
    await mapLimit(batch, 3, async (deliverable) => {
      const report = deliverable.kind === 'testplan'
        ? await readTestPlanReport(deliverable, initiative)
        : await readFindingsReport(deliverable.url);
      // A failed read keeps the previous numbers and only records the error.
      deliverable.report = report.error && deliverable.report?.totals
        ? { ...compactReport(deliverable.report), error: report.error, fetchedAt: report.fetchedAt }
        : report;
    });
    const remaining = targets.slice(10).map(t => t.id);
    if (targets.length > 0) {
      // Re-read before writing so an edit saved meanwhile is not lost: only reports are merged in.
      const latest = (await storage.get(key)) || initiative;
      for (const phase of LIFECYCLE_PHASES) {
        for (const deliverable of latest.phases?.[phase]?.deliverables || []) {
          // Only merge when the deliverable still points to what was read (same page or same issue).
          const refreshed = batch.find(t => t.id === deliverable.id && t.url === deliverable.url && (t.issueKey || '') === (deliverable.issueKey || ''));
          if (refreshed) {
            deliverable.report = refreshed.report;
            // v4.33.0: a findings report just read also fills Responsable and Fecha de entrega.
            const auto = applyReportAutoFields(deliverable);
            deliverable.owner = auto.owner;
            deliverable.date = auto.date;
          }
          // Reports saved before v4.31.0 lose their per-finding list here, too.
          else if (deliverable.report) deliverable.report = compactReport(deliverable.report);
        }
      }
      if (!fitsInStorage(latest)) throw new Error(TOO_BIG_MESSAGE);
      await storage.set(key, latest);
      const count = LIFECYCLE_PHASES.reduce((sum, phase) => sum + (latest.phases?.[phase]?.deliverables?.length || 0), 0);
      console.log(`[lifecycle] refresh initiative=${latest.id} reports=${batch.length} remaining=${remaining.length} deliverables=${count}`);
      return { initiative: latest, refreshed: batch.length, remaining };
    }
    return { initiative, refreshed: 0, remaining: [] };
  });

  // v4.30.3: looks ONE issue up by key for the "historias sin épica" picker, so a story can be
  // added by typing its key even when it is not in the list (e.g. Jira's search index has not
  // caught up yet, or its type is named differently). Read as the user with bulk fetch.
  // Only requirement-level issues of THIS project are accepted; epics, sub-tasks, bugs and the
  // test types are refused with a clear message. A story that has an epic can still be added.
  resolver.define('findLifecycleStory', async ({ payload }) => {
    const projectId = projectKeyPart(payload.projectId);
    const key = issueKeyOf(payload.key);
    if (!key) return { error: 'Escribe la clave completa de la historia, por ejemplo CUQ-123.' };
    const [issue] = await fetchIssuesByKeys([key], ['summary', 'status', 'issuetype', 'parent', 'project']);
    if (!issue) return { error: `No se encontró ${key} o no tienes permiso para verla.` };
    const project = issue.fields?.project || {};
    if (String(project.id) !== String(projectId) && String(project.key) !== String(projectId)) {
      return { error: `${issue.key} es de otro proyecto (${project.key || '?'}).` };
    }
    const type = issue.fields?.issuetype || {};
    if (type.subtask || (type.hierarchyLevel !== undefined && Number(type.hierarchyLevel) !== 0) || isTestCase(issue) || isTestRun(issue) || isBug(issue) ||
        /cycle|ciclo|test ?set|test ?plan|plan de prueba/i.test(String(type.name || ''))) {
      return { error: `${issue.key} es de tipo "${text(type.name, 40)}"; aquí solo se agregan historias o requerimientos.` };
    }
    const parent = issue.fields?.parent;
    return {
      story: {
        key: issue.key,
        summary: text(issue.fields?.summary, 160),
        status: text(issue.fields?.status?.name, 40),
        // Shown as a note: this story already has an epic.
        parentKey: parent?.key || ''
      }
    };
  });

  // Picker of phases 03 and 04 (v4.22.0): the epics and the Test Plans of the project, so they can
  // be chosen from a list instead of typing their keys. Read as the current user.
  resolver.define('getLifecycleCandidates', async ({ payload, context }) => {
    const projectId = projectKeyPart(payload.projectId);
    // Opening the picker twice in a minute (epics, then plans) reuses the same listing. Without
    // a known user nothing is shared.
    if (!context?.accountId) return listCandidates(projectId);
    // v4.30.2: `fresh` = the page knows plans/cycles changed, so the 60-second copy is not reused.
    return cachedFor(`candidates:${context.accountId}:${projectId}`, () => listCandidates(projectId),
      { notBefore: payload.fresh ? Date.now() : 0 });
  });

  // v4.26.0: general timeline of the project. For every initiative: its Test Plans with their
  // dates and progress, and the deliverables that have a delivery date (milestones). Loaded only
  // when the user opens "Cronograma general". Plans are read five at a time and share one
  // listing of the project's cycles (60-second cache per user), as in phase 04.
  resolver.define('getLifecycleTimeline', async ({ payload, context }) => {
    const projectId = projectKeyPart(payload.projectId);
    const initiatives = await listInitiatives(projectId);
    const allPlanKeys = [...new Set(initiatives.flatMap(initiative => initiative.planKeys || []))];
    const notBefore = payload.fresh ? Date.now() : 0;
    const details = await mapLimit(allPlanKeys, 5, (planKey) => readTestPulsePlanDetail(planKey, context?.accountId, notBefore));
    const byKey = new Map(details.map(detail => [detail.key, detail]));
    return {
      initiatives: initiatives.map(initiative => ({
        id: initiative.id,
        name: initiative.name,
        plans: (initiative.planKeys || []).map(key => {
          const detail = byKey.get(key) || { key, error: 'No se pudo leer el plan.' };
          // v4.51.1: the cycles are returned too (already lean: key, name, dates and counters),
          // so a plan of the general timeline can be expanded into its cycles.
          const cycles = Array.isArray(detail.cycles) ? detail.cycles : [];
          return { ...detail, cycles, cycleCount: cycles.length };
        }),
        milestones: LIFECYCLE_PHASES.flatMap(phase => (initiative.phases?.[phase]?.deliverables || [])
          .filter(deliverable => deliverable.date)
          .map(deliverable => ({ phase, date: deliverable.date, name: deliverable.name, status: deliverable.status })))
      }))
    };
  });

  // Phases 3 and 4: test design and execution figures for the epics of an initiative.
  resolver.define('getLifecycleProgress', async ({ payload, context }) => {
    projectKeyPart(payload.projectId);
    const epicKeys = (Array.isArray(payload.epicKeys) ? payload.epicKeys : [])
      .map(k => String(k || '').trim().toUpperCase())
      .filter(k => /^[A-Z][A-Z0-9_]*-\d+$/.test(k))
      .slice(0, MAX_EPICS);
    // v4.21.0: Test Plans followed in phase 04, each with its cycles and their progress.
    const planKeys = [...new Set((Array.isArray(payload.planKeys) ? payload.planKeys : []).map(issueKeyOf).filter(Boolean))].slice(0, MAX_PLANS);
    // v4.24.0: stories without an epic, added directly to phase 03.
    const storyKeys = [...new Set((Array.isArray(payload.storyKeys) ? payload.storyKeys : []).map(issueKeyOf).filter(Boolean))].slice(0, MAX_LOOSE_STORIES);
    // Epics and plans are independent, so both are read at the same time; the plans go five at
    // a time and share one listing of the project's cycles (v4.22.1).
    const readStartedAt = Date.now();
    const freshSince = payload.fresh ? readStartedAt : 0;
    const [progress, plans] = await Promise.all([
      // v4.51.0: the teams decide which cases are QA's (read in parallel with the plans).
      readLifecycleTeams(projectKeyPart(payload.projectId)).catch(() => [])
        .then(members => computeProgress(epicKeys, storyKeys, teamMapOf(members))),
      // v4.30.2: `fresh` re-reads the project's cycles ONCE (one timestamp for every plan, so
      // they share the new load) instead of reusing the 60-second copy.
      mapLimit(planKeys, 5, (planKey) => readTestPulsePlanDetail(planKey, context?.accountId, freshSince))
    ]);
    // v8.0.5: when Jira was read. It travels inside the shared copy, so the page can say how old
    // the figures are.
    return { ...progress, plans, readAt: new Date(readStartedAt).toISOString() };
  });
};

// Exported for unit tests.
export const __test = { sanitizeInitiative, sanitizeDeliverable, safeUrl };
