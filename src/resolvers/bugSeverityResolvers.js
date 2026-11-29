/**
 * bugSeverityResolvers.js — severity values of the project's bugs, for the configurable SLA
 * levels of Configuración › Defectos y SLA (Test Pulse 5.0, v4.52.0).
 *
 * Severities differ between projects (each one has its own options in the severity field of
 * its bug issue type), so the SLA levels are built from the real values. They are read with
 * Jira's create metadata of the project's bug types, AS THE USER: Jira only answers for a
 * project the person can create issues in, and nothing is written.
 *
 * Which field: the one configured for bug severity (or the default), else any field of the
 * bug type whose name contains "sever". When nothing can be read the UI lets the admin type
 * the severities by hand, so this never blocks the configuration.
 */
import api, { route } from '@forge/api';
import { resolveCustomFields, DEFAULT_CUSTOM_FIELDS } from '../utils/customFieldConfig.js';
import { normalizeProjectRef } from '../utils/authz.js';

const BUG_RX = /(bug|defect|defecto|falla|error|incident|incidente)/i;

/** Values of a createmeta field (allowedValues of a select / multi-select / cascading field). */
const valuesOf = (field) => (Array.isArray(field?.allowedValues) ? field.allowedValues : [])
  .map(v => String(v?.value || v?.name || '').trim())
  .filter(Boolean);

/**
 * Registers the resolver.
 * @param {import('@forge/resolver').default} resolver
 */
export function registerBugSeverityResolvers(resolver) {
  resolver.define('getBugSeverityOptions', async ({ payload }) => {
    const projectId = normalizeProjectRef(payload?.projectId);
    if (!projectId) throw new Error('Proyecto inválido.');
    const config = payload?.config && typeof payload.config === 'object' ? payload.config : {};
    const cf = resolveCustomFields(config);
    const wantedIds = [...new Set([cf.bugSeverity, DEFAULT_CUSTOM_FIELDS.bugSeverity].filter(Boolean))];
    const bugNames = (Array.isArray(config.bugIssueTypes) ? config.bugIssueTypes : []).map(n => String(n).toLowerCase());

    const typesRes = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes?maxResults=100`, { headers: { Accept: 'application/json' } });
    if (!typesRes.ok) return { fieldId: '', fieldName: '', options: [], error: `HTTP ${typesRes.status}` };
    const typesData = await typesRes.json();
    const types = (typesData?.issueTypes || typesData?.values || [])
      .filter(t => (bugNames.length ? bugNames.includes(String(t.name).toLowerCase()) : BUG_RX.test(String(t.name))))
      .slice(0, 3);

    let found = null;
    for (const t of types) {
      const res = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes/${t.id}?maxResults=200`, { headers: { Accept: 'application/json' } });
      if (!res.ok) continue;
      const data = await res.json();
      const fields = data?.fields || data?.values || [];
      const field = fields.find(f => wantedIds.includes(f.fieldId || f.key)) || fields.find(f => /sever/i.test(String(f.name || '')));
      if (field && valuesOf(field).length) { found = field; break; }
    }
    if (!found) return { fieldId: '', fieldName: '', options: [] };
    // Audit: ids and counts only.
    console.log(`[bugSeverity] options project=${projectId} field=${found.fieldId || found.key} count=${valuesOf(found).length}`);
    return { fieldId: found.fieldId || found.key || '', fieldName: String(found.name || ''), options: [...new Set(valuesOf(found))] };
  });
}
