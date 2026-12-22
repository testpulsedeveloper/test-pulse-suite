/**
 * designResolvers.js — phase 02 Diseñar of Test Pulse 6.0.0.
 *
 * Two things live here:
 *
 * 1. The FINDINGS REPORT WORKSPACE. The report keeps living in Confluence (team template of CU2);
 *    Test Pulse now lets people work on it without leaving the app:
 *      createFindingsReport   — creates the report page FROM THE TEMPLATE, section 1 filled in;
 *      getReportWorkspace     — the findings with their attention status / response / adjustment;
 *      saveReportWorkspace    — writes only what changed, in ONE Confluence update (the page is
 *                               read again just before writing, so edits made in Confluence
 *                               meanwhile are kept), plus the executive summary and questions by role;
 *      closeReportAnalysis    — "Cerrar análisis": every finding attended + QA conclusion
 *                               (lifecycle EDITORS only); the document counts as closed;
 *      reopenReportAnalysis   — undoes it (editors only);
 *      completeReportTemplate — turns a minimal AREX report (before 6.0) into the full template.
 *    Every Confluence call is made AS THE USER, so Confluence decides who may read / edit.
 *
 * 2. FUNCTIONALITIES (designFeatures.js): their "tipo de desarrollo" and the epic linked to them
 *      saveDesignFeature, linkFeatureEpic (lifecycle editors only).
 *
 * Logs record only ids and counts, never document content or people's names.
 */
import api, { route } from '@forge/api';
import { kvs as storage } from '@forge/kvs';
import { normalizeProjectRef, canAccessProject, AuthorizationError } from '../utils/authz.js';
import { canEditLifecycle, initiativeKey, readFindingsReport } from './lifecycleResolvers.js';
import { projectIdOf, documentOf, originKey, featureOfDoc, reportTemplateBody, JSON_HEADERS, syncTeamAttention } from './arexResolvers.js';
import { pageIdOf } from '../utils/arexKnowledge.js';
import { sourceKind } from '../utils/arexTemplates.js';
import { applyReportAutoFields } from '../utils/lifecycleOps.js';
import {
  readReportWorkspace, applyReportChanges, fillTemplate, completeWithTemplate,
  REPORT_STATUSES, ADJUST_VALUES, IMPACTS, FINDING_TYPES, OWNERS, isClosedStatus, executiveSummary, questionsByRole
} from '../utils/reportWorkspace.js';
import { DEV_TYPE_IDS, featureKeyOf, groupFeatures, docTypeOf } from '../utils/designFeatures.js';

const CLOSED_RESULT = 'HALLAZGOS ATENDIDOS';
const KEY_RX = /^[A-Z][A-Z0-9_]*-\d+$/;
const ID_RX = /^[a-z0-9]{6,24}$/i;

const clip = (v, max) => String(v ?? '').trim().slice(0, max);
const today = () => new Date().toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City', day: '2-digit', month: '2-digit', year: 'numeric' });

/** A Confluence page with its storage body, as the user. Returns { page } or { error }. */
async function readPage(pageId) {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`, { headers: { Accept: 'application/json' } });
  if (!res.ok) return { error: res.status === 404 ? 'La página del reporte no existe o no tienes permiso para verla en Confluence.' : `Confluence no permitió leer la página (HTTP ${res.status}).`, status: res.status };
  return { page: await res.json() };
}
/** Saves a new body for a page (version + 1), as the user. */
async function writePage(page, value, message) {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${page.id}`, {
    method: 'PUT', headers: JSON_HEADERS,
    body: JSON.stringify({ id: String(page.id), status: 'current', title: page.title, body: { representation: 'storage', value }, version: { number: Number(page?.version?.number || 0) + 1, message } })
  });
  if (!res.ok) return { error: res.status === 403 ? 'No tienes permiso para editar la página del reporte en Confluence.' : res.status === 409 ? 'conflict' : `Confluence no guardó el reporte (HTTP ${res.status}).` };
  const saved = await res.json().catch(() => ({}));
  return { ok: true, version: saved?.version?.number || Number(page?.version?.number || 0) + 1 };
}
/**
 * Read → change → write, retried once when somebody saved the page in between (409): the page is
 * read again and the same changes are applied on top of what they saved.
 */
async function updatePage(pageId, change, message) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const read = await readPage(pageId);
    if (read.error) return read;
    const value = change(read.page?.body?.storage?.value || '', read.page);
    if (value === null || value === undefined) return { error: 'nochange' };
    const saved = await writePage(read.page, value, message);
    if (saved.ok) return { ...saved, before: read.page };
    if (saved.error !== 'conflict') return saved;
  }
  return { error: 'Alguien editó el reporte al mismo tiempo dos veces seguidas; vuelve a intentarlo.' };
}

const templateBody = reportTemplateBody;

/** Writes changes into the stored deliverable (re-read just before, so nothing else is lost). */
async function updateDeliverable(doc, mutate) {
  const key = initiativeKey(doc.ref, doc.initiativeId);
  const initiative = await storage.get(key);
  const target = initiative?.phases?.design?.deliverables?.find(x => x.id === doc.deliverableId);
  if (!target) return null;
  await mutate(target, initiative);
  initiative.updatedAt = new Date().toISOString();
  await storage.set(key, initiative);
  return target;
}
/** Re-reads the report totals of phase 02 after a change (same reader as "Volver a leer"). */
async function refreshTotals(doc, url) {
  const report = await readFindingsReport(url);
  if (report.error) return;
  await updateDeliverable(doc, (d) => {
    if (d.url !== url) return;
    d.report = report;
    if (d.kind === 'findings') { const auto = applyReportAutoFields(d); d.owner = auto.owner; d.date = auto.date; }
  });
}

/** Display name of the current user (for "Analista QA"). */
async function myName() {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/myself`, { headers: { Accept: 'application/json' } });
    return res.ok ? clip((await res.json()).displayName, 120) : '';
  } catch (_) { return ''; }
}

const editorOnly = async (doc, context) => {
  if (!(await canEditLifecycle(doc.ref, context))) throw new AuthorizationError('FORBIDDEN', 'Solo los editores de Ciclo de vida pueden hacerlo.');
};

/** Rows sent by the browser → [{ id, status, response, adjust }] (only known values). */
function cleanRows(raw) {
  return (Array.isArray(raw) ? raw : []).slice(0, 300).map(r => {
    const out = { id: clip(r?.id, 20) };
    if (r?.status !== undefined) out.status = REPORT_STATUSES.includes(r.status) ? r.status : 'Pendiente';
    if (r?.response !== undefined) out.response = clip(r.response, 2000);
    if (r?.adjust !== undefined) out.adjust = ADJUST_VALUES.includes(r.adjust) ? r.adjust : '';
    return out;
  }).filter(r => r.id);
}
function cleanAdded(raw) {
  return (Array.isArray(raw) ? raw : []).slice(0, 50).map(a => ({
    type: FINDING_TYPES.includes(a?.type) ? a.type : 'Sugerencia',
    section: clip(a?.section, 200),
    description: clip(a?.description, 2000),
    impact: IMPACTS.includes(a?.impact) ? a.impact : 'Medio',
    recommendation: clip(a?.recommendation, 2000),
    owner: clip(a?.owner, 80)
  })).filter(a => a.description);
}

export function registerDesignResolvers(resolver) {
  resolver.define('getReportWorkspace', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    const d = doc.deliverable;
    const canEdit = await canEditLifecycle(doc.ref, context);
    const base = {
      document: { name: d.name, docType: docTypeOf(d.docType) || d.docType || '', sourceUrl: d.sourceUrl || '', kind: d.kind, docState: d.docState || null },
      analysis: d.analysis || null, canClose: canEdit, canEdit,
      options: { statuses: REPORT_STATUSES, adjust: ADJUST_VALUES, impacts: IMPACTS, types: FINDING_TYPES, owners: OWNERS }
    };
    const pageId = pageIdOf(d.url || '');
    if (!pageId) return { ...base, noReport: true, initiative: doc.initiative?.name || '' };
    const read = await readPage(pageId);
    if (read.error) return { ...base, url: d.url, error: read.error };
    const ws = readReportWorkspace(read.page?.body?.storage?.value || '');
    // v8.20.0: statuses edited straight in Confluence (section 9) reach the AREX rounds too.
    await syncTeamAttention(doc, read.page?.body?.storage?.value || '').catch(e => console.warn(`[design] attention sync failed: ${e?.message}`));
    console.log(`[design] workspace read doc=${doc.deliverableId} findings=${ws.findings.length}`);
    return {
      ...base, url: d.url, title: read.page.title, version: read.page?.version?.number || null,
      updatedAt: read.page?.version?.createdAt || null,
      recognized: ws.recognized, minimal: ws.minimal, general: ws.general,
      findings: ws.findings, conclusion: ws.conclusion, nextAction: ws.nextAction,
      summary: executiveSummary(ws.findings), questions: questionsByRole(ws.findings)
    };
  });

  resolver.define('saveReportWorkspace', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    const pageId = pageIdOf(doc.deliverable.url || '');
    if (!pageId) return { error: 'El documento no tiene reporte en Confluence.' };
    const rows = cleanRows(payload?.rows);
    const add = cleanAdded(payload?.add);
    if (!rows.length && !add.length) return { error: 'No hay cambios que guardar.' };
    let added = [];
    let written = '';
    const res = await updatePage(pageId, (value) => {
      const out = applyReportChanges(value, { rows, add, summaries: true });
      added = out.added;
      written = out.value;
      return out.value;
    }, 'Test Pulse: estado de atención de hallazgos');
    if (res.error) return { error: res.error };
    // v8.20.0: the findings just attended (section 9) stop counting as open in the AREX rounds.
    await syncTeamAttention(doc, written).catch(e => console.warn(`[design] attention sync failed: ${e?.message}`));
    // "Merged": the page had been edited in Confluence after the person opened it.
    const merged = Boolean(payload?.baseVersion) && Number(res.before?.version?.number) !== Number(payload.baseVersion);
    await refreshTotals(doc, doc.deliverable.url);
    console.log(`[design] workspace saved doc=${doc.deliverableId} rows=${rows.length} added=${added.length} merged=${merged}`);
    return { ok: true, version: res.version, added, merged };
  });

  resolver.define('closeReportAnalysis', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    await editorOnly(doc, context);
    const pageId = pageIdOf(doc.deliverable.url || '');
    if (!pageId) return { error: 'El documento no tiene reporte en Confluence.' };
    const conclusion = clip(payload?.conclusion, 2000);
    const nextAction = clip(payload?.nextAction, 600);
    if (!conclusion) return { error: 'Escribe la conclusión de QA antes de cerrar el análisis.' };
    let pending = [];
    const res = await updatePage(pageId, (value) => {
      const ws = readReportWorkspace(value);
      pending = ws.findings.filter(f => !isClosedStatus(f.status)).map(f => f.id);
      if (!ws.recognized || pending.length) return null;
      return applyReportChanges(value, { summaries: true, close: { conclusion, nextAction, result: CLOSED_RESULT } }).value;
    }, 'Test Pulse: cierre del análisis');
    if (res.error === 'nochange') {
      return { error: pending.length ? `Todos los hallazgos deben estar atendidos (Aclarado o Ajustado). Faltan: ${pending.slice(0, 15).join(', ')}${pending.length > 15 ? '…' : ''}.` : 'No se encontró la tabla de hallazgos en el reporte.' };
    }
    if (res.error) return { error: res.error };
    const at = new Date().toISOString();
    await updateDeliverable(doc, (d) => {
      d.analysis = { closedAt: at, closedBy: context?.accountId || null };
      d.status = 'delivered';
      if (d.kind === 'construction') { d.docState = 'reviewed'; d.docStateAt = at; d.docStateBy = context?.accountId || null; }
    });
    await refreshTotals(doc, doc.deliverable.url);
    console.log(`[design] analysis closed doc=${doc.deliverableId}`);
    return { ok: true, closedAt: at };
  });

  resolver.define('reopenReportAnalysis', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    await editorOnly(doc, context);
    await updateDeliverable(doc, (d) => {
      delete d.analysis;
      d.status = 'in_progress';
      if (d.kind === 'construction' && d.docState === 'reviewed') { d.docState = 'ready'; d.docStateAt = new Date().toISOString(); d.docStateBy = context?.accountId || null; }
    });
    console.log(`[design] analysis reopened doc=${doc.deliverableId}`);
    return { ok: true };
  });

  resolver.define('createFindingsReport', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    const d = doc.deliverable;
    if (pageIdOf(d.url || '')) return { error: 'El documento ya tiene su reporte de hallazgos.' };
    const projectId = await projectIdOf(doc.ref);
    const tpl = await templateBody(projectId);
    const parentId = sourceKind(d.sourceUrl) === 'confluence' ? pageIdOf(d.sourceUrl) : pageIdOf(tpl.cfg.reportParentUrl || '');
    if (!parentId) return { error: 'No hay dónde crear el reporte: liga el documento de Confluence o configura la "Página padre para los reportes" en Configuración › AREX 5.0.' };
    const parentRes = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${parentId}`, { headers: { Accept: 'application/json' } });
    if (!parentRes.ok) return { error: `No se pudo leer la página donde va el reporte (HTTP ${parentRes.status}).` };
    const parent = await parentRes.json();
    const type = docTypeOf(d.docType) || d.docType || '';
    const value = fillTemplate(tpl.body, {
      documentType: type, documentName: clip(payload?.documentName, 200) || d.name, version: clip(payload?.version, 40),
      initiative: doc.initiative?.name || '', area: clip(payload?.area, 120), analyst: clip(payload?.analyst, 120) || await myName(),
      date: today(), sourceUrl: d.sourceUrl || ''
    });
    const create = (title) => api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ spaceId: String(parent.spaceId), status: 'current', title, parentId: String(parentId), body: { representation: 'storage', value } })
    });
    const title = `Hallazgos · ${type ? `${type} ` : ''}${d.name}`.slice(0, 240);
    let res = await create(title);
    if (res.status === 400 || res.status === 409) res = await create(`${title} (${today()})`.slice(0, 255));
    if (!res.ok) return { error: res.status === 403 ? 'No tienes permiso para crear páginas en ese espacio de Confluence.' : `Confluence no creó el reporte (HTTP ${res.status}).` };
    const page = await res.json();
    const url = `${page?._links?.base || ''}${page?._links?.webui || ''}`;
    await updateDeliverable(doc, (t) => {
      t.url = url;
      // A plain document becomes a reviewed document with its findings report.
      if (t.kind === 'link') { t.kind = 'findings'; t.status = 'in_progress'; }
    });
    console.log(`[design] report created doc=${doc.deliverableId} template=${tpl.source}`);
    return { ok: true, url, templateSource: tpl.source };
  });

  resolver.define('completeReportTemplate', async ({ payload, context }) => {
    const doc = await documentOf(payload?.docRef, context);
    if (doc.error) return { error: doc.error };
    const pageId = pageIdOf(doc.deliverable.url || '');
    if (!pageId) return { error: 'El documento no tiene reporte en Confluence.' };
    const tpl = await templateBody(await projectIdOf(doc.ref));
    const d = doc.deliverable;
    const res = await updatePage(pageId, (value) => completeWithTemplate(value, tpl.body, {
      documentType: docTypeOf(d.docType) || d.docType || '', documentName: d.name, initiative: doc.initiative?.name || '', sourceUrl: d.sourceUrl || ''
    }), 'Test Pulse: reporte completado con la plantilla');
    if (res.error === 'nochange') return { error: 'Solo se completan los reportes mínimos que creó AREX; este reporte ya tiene su propio formato.' };
    if (res.error) return { error: res.error };
    console.log(`[design] report completed doc=${doc.deliverableId} template=${tpl.source}`);
    return { ok: true, templateSource: tpl.source };
  });

  // ── functionalities ──
  const featureTarget = async (payload, context) => {
    const ref = normalizeProjectRef(payload?.projectId);
    if (!ref || !(await canAccessProject(ref, context))) throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
    if (!(await canEditLifecycle(ref, context))) throw new AuthorizationError('FORBIDDEN', 'Solo los editores de Ciclo de vida pueden cambiar la funcionalidad.');
    const initiativeId = String(payload?.initiativeId || '');
    const featureKey = String(payload?.featureKey || '');
    if (!ID_RX.test(initiativeId) || !/^[a-z0-9-]{1,60}$/.test(featureKey)) throw new Error('Funcionalidad inválida.');
    const key = initiativeKey(String(ref), initiativeId);
    const initiative = await storage.get(key);
    if (!initiative) throw new Error('La iniciativa ya no existe.');
    return { ref: String(ref), key, initiative, featureKey };
  };
  const saveFeature = async (t, patch, context) => {
    const features = { ...(t.initiative.features || {}) };
    features[t.featureKey] = { ...(features[t.featureKey] || {}), ...patch, updatedAt: new Date().toISOString(), updatedBy: context?.accountId || null };
    Object.keys(patch).forEach(k => { if (patch[k] === null) delete features[t.featureKey][k]; });
    t.initiative.features = features;
    t.initiative.updatedAt = new Date().toISOString();
    await storage.set(t.key, t.initiative);
    return features[t.featureKey];
  };

  resolver.define('saveDesignFeature', async ({ payload, context }) => {
    const t = await featureTarget(payload, context);
    const devType = DEV_TYPE_IDS.includes(payload?.devType) ? payload.devType : null;
    const feature = await saveFeature(t, { devType }, context);
    console.log(`[design] feature type init=${t.initiative.id} type=${devType || 'none'}`);
    return { ok: true, feature };
  });

  // Links an epic that ALREADY exists (created by hand before AREX) to a functionality, so its
  // "Del documento a pruebas" counts its stories and cases and nothing is generated twice.
  resolver.define('linkFeatureEpic', async ({ payload, context }) => {
    const t = await featureTarget(payload, context);
    const epicKey = clip(payload?.epicKey, 30).toUpperCase();
    if (!epicKey) {
      const feature = await saveFeature(t, { epicKey: null }, context);
      return { ok: true, feature };
    }
    if (!KEY_RX.test(epicKey)) return { error: 'Escribe la clave de la épica, por ejemplo CUQ-123.' };
    // Taken by another functionality of this initiative?
    const owner = Object.entries(t.initiative.features || {}).find(([k, v]) => k !== t.featureKey && v?.epicKey === epicKey);
    if (owner) return { error: `La épica ${epicKey} ya está ligada a otra funcionalidad de la iniciativa.` };
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${epicKey}?fields=issuetype,project,summary`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return { error: res.status === 404 ? `No existe ${epicKey} o no tienes permiso para verla.` : `Jira no permitió leer ${epicKey} (HTTP ${res.status}).` };
    const issue = await res.json();
    const projectId = await projectIdOf(t.ref);
    if (String(issue?.fields?.project?.id) !== String(projectId)) return { error: `${epicKey} es de otro proyecto: la épica debe estar en el mismo proyecto de la iniciativa.` };
    const level = Number(issue?.fields?.issuetype?.hierarchyLevel);
    if (level !== 1 && !/epic|épica|epica/i.test(String(issue?.fields?.issuetype?.name || ''))) return { error: `${epicKey} no es una épica.` };
    t.initiative.epicKeys = [...new Set([...(t.initiative.epicKeys || []), epicKey])];
    const feature = await saveFeature(t, { epicKey }, context);
    // Refining the epic later compares it against the functionality's first source document.
    const f = groupFeatures(t.initiative.phases?.design?.deliverables || [], t.initiative.features).find(x => x.key === t.featureKey);
    const first = f && (f.feeding[0] || f.docs[0]);
    if (first) await storage.set(originKey(projectId, epicKey), { docRef: `TPDOC:${t.ref}:${t.initiative.id}:${first.id}`, at: new Date().toISOString(), linked: true }).catch(() => null);
    console.log(`[design] epic linked init=${t.initiative.id} epic=${epicKey}`);
    return { ok: true, feature, summary: clip(issue?.fields?.summary, 200) };
  });
}

// Exported for unit tests.
export const __test = { cleanRows, cleanAdded, featureKeyOf, featureOfDoc };
