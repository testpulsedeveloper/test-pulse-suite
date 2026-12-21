/**
 * bugCreateResolvers.js — "Reportar bug" inside Test Pulse (v5.1.0).
 *
 * Replaces Jira's own create dialog so the tester never leaves Test Pulse:
 *   - getBugCreateMeta: the bug issue type of the project and the fields the form must show
 *     (required fields without a default + severity, priority, affected version, components),
 *     from Jira's create metadata read AS THE USER (Jira only answers what they may create);
 *   - createBugFromTestPulse: creates the bug as the user with the template description (ADF);
 *   - copyAttachmentToIssue: copies ONE evidence file of the run to the new bug (one call per
 *     file keeps every call far from Forge's 25-second limit).
 * Linking the bug to the run is done afterwards by the existing `linkBugToTest`, exactly as
 * when an existing bug is linked by key.
 *
 * Authorization: every Jira call is `.asUser()`, so Jira checks "Create issues", "Browse" and
 * "Create attachments" for that person. Logs carry ids and counts only.
 */
import api, { route } from '@forge/api';
import { resolveCustomFields, DEFAULT_CUSTOM_FIELDS } from '../utils/customFieldConfig.js';
import { normalizeProjectRef } from '../utils/authz.js';
import { formFieldsOf, jiraValueFor, bugDescriptionAdf, cleanEvidenceLinks, requiredKeysOf, missingRequiredFields, adfText } from '../utils/bugForm.js';
import { kvs as storage } from '@forge/kvs';
import { canAccessProject, AuthorizationError } from '../utils/authz.js';
import { canReportEnvironment, ONLY_QA_MESSAGE } from '../utils/qaReporter.js';
import { incidentsKey, buildIncident, addIncident, incidentsOfCycles, removeIncident } from '../utils/envIncidents.js';

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };
const BUG_RX = /(bug|defect|defecto|falla|error|incident|incidente)/i;
const MAX_COPY_BYTES = 10 * 1024 * 1024; // evidence files over 10 MB stay only in the run

/** Short, safe text of a Jira error response. */
const jiraError = async (res) => {
  try {
    const data = await res.json();
    const parts = [...(data.errorMessages || []), ...Object.entries(data.errors || {}).map(([k, v]) => `${k}: ${v}`)];
    return parts.join(' · ').slice(0, 400) || `HTTP ${res.status}`;
  } catch (_) { return `HTTP ${res.status}`; }
};

/** Bug issue types the user can create in the project, best match first. */
async function bugTypesOf(projectRef, config) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectRef}/issuetypes?maxResults=200`, { headers: { Accept: 'application/json' } });
  if (!res.ok) return { error: await jiraError(res) };
  const data = await res.json();
  const all = data.issueTypes || data.values || [];
  const configured = (Array.isArray(config?.bugIssueTypes) ? config.bugIssueTypes : []).map(t => String(t).toLowerCase());
  const types = all.filter(t => configured.includes(String(t.name).toLowerCase()))
    .concat(all.filter(t => !configured.includes(String(t.name).toLowerCase()) && BUG_RX.test(String(t.name)) && !/test/i.test(String(t.name))));
  return { types };
}

/**
 * Registers the resolvers.
 * @param {import('@forge/resolver').default} resolver
 */
export function registerBugCreateResolvers(resolver) {
  resolver.define('getBugCreateMeta', async ({ payload, context }) => {
    const projectRef = normalizeProjectRef(payload?.projectId);
    if (!projectRef) return { error: 'Proyecto inválido.' };
    const config = payload?.config && typeof payload.config === 'object' ? payload.config : {};
    const { types, error } = await bugTypesOf(projectRef, config);
    if (error) return { error };
    if (!types.length) return { error: 'No puedes crear bugs en este proyecto (no hay un tipo de incidencia de defecto disponible para ti).' };
    const wanted = String(payload?.issueTypeId || '');
    const type = types.find(t => String(t.id) === wanted) || types[0];

    // v8.3.0: only QA sees "Incidente de ambiente". Started now and awaited at the end, so it adds
    // no waiting; if it cannot be checked the answer is "no" (the bug can still be reported).
    const canReportEnv = canReportEnvironment(projectRef, context).catch(() => false);

    // Fields of the type; Jira pages them, so every page is read (custom fields are often later).
    const meta = {};
    for (let startAt = 0, page = 0; page < 10; page++) {
      const res = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectRef}/issuetypes/${String(type.id)}?startAt=${String(startAt)}&maxResults=200`, { headers: { Accept: 'application/json' } });
      if (!res.ok) return { error: await jiraError(res) };
      const data = await res.json();
      const list = data.fields || data.values || [];
      list.forEach(f => { if (f?.fieldId) meta[f.fieldId] = f; });
      startAt += list.length;
      if (list.length === 0 || startAt >= Number(data.total ?? startAt)) break;
    }
    const cf = resolveCustomFields(config);
    // v8.16.0: plus the fields the project made required in Test Pulse (Severidad by default).
    const fields = formFieldsOf(meta, [cf.bugSeverity, DEFAULT_CUSTOM_FIELDS.bugSeverity].filter(Boolean), requiredKeysOf(config));
    return {
      issueType: { id: String(type.id), name: String(type.name) },
      issueTypes: types.map(t => ({ id: String(t.id), name: String(t.name) })),
      fields,
      canReportEnv: await canReportEnv,
      // Required fields Test Pulse cannot fill: the form offers Jira's own dialog for these.
      unsupportedRequired: fields.filter(f => f.required && !f.supported).map(f => f.name)
    };
  });

  resolver.define('createBugFromTestPulse', async ({ payload, context }) => {
    const projectRef = normalizeProjectRef(payload?.projectId);
    if (!projectRef) return { error: 'Proyecto inválido.' };
    const summary = String(payload?.summary || '').trim().slice(0, 255);
    if (!summary) return { error: 'El resumen es obligatorio.' };
    const issueTypeId = String(payload?.issueTypeId || '');
    if (!/^\d+$/.test(issueTypeId)) return { error: 'Tipo de incidencia inválido.' };
    // v8.3.0: checked before creating anything, so a refused report leaves no bug behind.
    if (payload?.incident?.kind === 'env' && !(await canReportEnvironment(projectRef, context))) return { error: ONLY_QA_MESSAGE };

    // v8.16.0: fields the project made required in Test Pulse are checked HERE too, against the
    // project's saved configuration (read as the app: it is the admins' setting, not the user's).
    // A refused report leaves no bug behind.
    let savedConfig = {};
    try {
      const cr = await api.asApp().requestJira(route`/rest/api/3/project/${String(projectRef)}/properties/testops-config`, { headers: { Accept: 'application/json' } });
      if (cr.ok) savedConfig = (await cr.json())?.value || {};
    } catch (e) { /* no saved config: the default (Severidad) applies */ }
    const missingTp = missingRequiredFields(payload?.fields, requiredKeysOf(savedConfig));
    if (missingTp.length) return { error: `Faltan campos obligatorios: ${missingTp.join(', ')}.` };

    // Field values: only fields the form showed (sent back with their shape) are accepted.
    const extra = {};
    for (const f of Array.isArray(payload?.fields) ? payload.fields.slice(0, 40) : []) {
      if (!f || !/^[a-zA-Z0-9_]+$/.test(String(f.fieldId || ''))) continue;
      const v = jiraValueFor({ shape: String(f.shape || 'string'), rich: Boolean(f.rich) }, f.value);
      if (v !== undefined) extra[f.fieldId] = v;
    }
    const body = {
      fields: {
        ...extra,
        project: /^\d+$/.test(String(projectRef)) ? { id: String(projectRef) } : { key: String(projectRef) },
        issuetype: { id: issueTypeId },
        summary,
        description: bugDescriptionAdf(payload?.template || {})
      }
    };
    const res = await api.asUser().requestJira(route`/rest/api/3/issue`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
    if (!res.ok) return { error: `Jira no creó el bug: ${await jiraError(res)}` };
    const created = await res.json();
    console.log(`[bugCreate] created ${created.key} project=${projectRef} fields=${Object.keys(extra).length} by=${context?.accountId || 'unknown'}`);
    // v8.16.0: the environment where the problem happened (the cycle's, or the one chosen for an
    // environment incident) goes to Jira's Environment field, which the bug panel shows. Set
    // after creating because that field is often not on the create screen; if Jira refuses it,
    // the bug stays as created (the environment is in the description too).
    const environment = String(payload?.environment || '').trim().slice(0, 200);
    if (environment) {
      const er = await api.asUser().requestJira(route`/rest/api/3/issue/${created.key}`, {
        method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ fields: { environment: adfText(environment) } })
      }).catch(() => null);
      if (!er || !er.ok) console.warn(`[bugCreate] environment not set on ${created.key}: HTTP ${er?.status || 'error'}`);
    }
    // v6.3.8: external evidence links (Drive videos…) as the bug's web links, as the user. A link
    // that fails does not undo the bug: it is reported back and stays in the description anyway.
    const linkFailed = [];
    for (const l of cleanEvidenceLinks(payload?.template?.links)) {
      const lr = await api.asUser().requestJira(route`/rest/api/3/issue/${created.key}/remotelink`, {
        method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ object: { url: l.url, title: l.title } })
      }).catch(() => null);
      if (!lr || !lr.ok) linkFailed.push(l.title);
    }
    // v5.3.0: environment incidents are recorded apart, so Calidad shows them under
    // "Impedimentos" and keeps them out of the defect metrics. The bug was just created as
    // this user in this project, which is the authorization for writing the record.
    if (payload?.incident?.kind === 'env') {
      try {
        const k = incidentsKey(projectRef);
        await storage.set(k, addIncident(await storage.get(k), buildIncident({ key: created.key, cycleId: payload.incident.cycleId, env: payload.incident.env, component: payload.incident.component }, context?.accountId)));
      } catch (e) { console.warn(`[bugCreate] incident record failed for ${created.key}: ${e?.message}`); }
    }
    return { success: true, id: String(created.id), key: String(created.key), linkFailed };
  });

  // v5.3.0 — environment incidents of the given cycles, with title and status read from Jira AS
  // THE VIEWER (an issue they cannot see is simply left out). Needs access to the project.
  resolver.define('getEnvIncidents', async ({ payload, context }) => {
    const projectRef = normalizeProjectRef(payload?.projectId);
    if (!projectRef || !(await canAccessProject(projectRef, context))) throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
    const list = incidentsOfCycles(await storage.get(incidentsKey(projectRef)), payload?.cycleIds).slice(0, 100);
    if (!list.length) return { incidents: [] };
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ jql: `key in (${list.map(i => i.key).join(',')})`, fields: ['summary', 'status', 'resolutiondate', 'created'], maxResults: 100 })
    });
    if (!res.ok) return { incidents: [], error: await jiraError(res) };
    const byKey = new Map(((await res.json()).issues || []).map(i => [i.key, i]));
    return {
      incidents: list.filter(i => byKey.has(i.key)).map(i => {
        const issue = byKey.get(i.key);
        return { ...i, summary: String(issue.fields?.summary || ''), status: String(issue.fields?.status?.name || ''), done: issue.fields?.status?.statusCategory?.key === 'done', resolvedAt: issue.fields?.resolutiondate || null };
      })
    };
  });

  // v6.3.2 — a bug reported by mistake as "Incidente de ambiente" goes back to being a product
  // defect: its Test Pulse record is removed, so Calidad counts it again (defects, MTTR, SLA).
  // The bug itself does not change in Jira. Allowed to whoever can EDIT that bug in Jira.
  resolver.define('reclassifyEnvIncident', async ({ payload, context }) => {
    const projectRef = normalizeProjectRef(payload?.projectId);
    if (!projectRef || !(await canAccessProject(projectRef, context))) throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
    const key = String(payload?.key || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/.test(key)) return { error: 'Clave de bug inválida.' };
    const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?issueKey=${key}&permissions=EDIT_ISSUES`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return { error: res.status === 404 ? `No existe ${key} o no tienes permiso para verlo.` : `Jira no confirmó tus permisos (HTTP ${res.status}).` };
    const canEdit = Boolean((await res.json())?.permissions?.EDIT_ISSUES?.havePermission);
    if (!canEdit) return { error: `Solo quien puede editar ${key} en Jira puede cambiar su clasificación.` };
    const k = incidentsKey(projectRef);
    const list = await storage.get(k);
    if (!(Array.isArray(list) ? list : []).some(i => i?.key === key)) return { error: `${key} ya no está registrado como incidente de ambiente.` };
    await storage.set(k, removeIncident(list, key));
    console.log(`[bugCreate] ${key} reclassified env→system project=${projectRef} by=${context?.accountId || 'unknown'}`);
    return { success: true };
  });

  resolver.define('copyAttachmentToIssue', async ({ payload }) => {
    const attachmentId = String(payload?.attachmentId || '');
    const issueKey = String(payload?.issueKey || '');
    if (!/^\d+$/.test(attachmentId) || !/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)) return { error: 'Datos inválidos.' };
    // Size first: big videos stay only in the run (the description says where they are).
    const metaRes = await api.asUser().requestJira(route`/rest/api/3/attachment/${attachmentId}`, { headers: { Accept: 'application/json' } });
    if (!metaRes.ok) return { error: `No se pudo leer la evidencia (HTTP ${metaRes.status}).` };
    const meta = await metaRes.json();
    if (Number(meta.size) > MAX_COPY_BYTES) return { skipped: true, reason: 'too-big', filename: meta.filename };
    const content = await api.asUser().requestJira(route`/rest/api/3/attachment/content/${attachmentId}`);
    if (content.status !== 200) return { error: `No se pudo descargar la evidencia (HTTP ${content.status}).` };
    const buffer = Buffer.from(await content.arrayBuffer());
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: meta.mimeType || 'application/octet-stream' }), String(meta.filename || `evidencia_${attachmentId}`));
    const up = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/attachments`, {
      method: 'POST', headers: { Accept: 'application/json', 'X-Atlassian-Token': 'no-check' }, body: form
    });
    if (!up.ok) return { error: `No se pudo adjuntar al bug (HTTP ${up.status}).` };
    return { success: true, filename: meta.filename };
  });
}
