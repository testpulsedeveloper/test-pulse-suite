/**
 * envIncidents.js — environment incidents reported as bugs (Test Pulse 5.0, v5.3.0).
 *
 * A bug reported as "Incidente de ambiente" (Reportar bug › Tipo de problema) is NOT a product
 * defect: it stays out of Calidad's defect metrics (count, MTTR, SLA) and is shown apart, under
 * "Impedimentos". To find them again, each one is recorded in Forge KVS when it is created:
 * `tp5-env-incidents:<projectId>` → [{ key, cycleId, env, component, createdAt, createdBy }],
 * newest first, at most MAX_INCIDENTS (≈150 bytes each, far below the 240 KiB KVS limit).
 * Only ids are stored (issue key, cycle id, accountId); the title and status are read from
 * Jira as the viewer, so nobody sees an incident they could not open in Jira.
 * Kept free of Forge imports so it can be unit tested with `node --test`.
 */
export const MAX_INCIDENTS = 500;
export const incidentsKey = (projectId) => `tp5-env-incidents:${String(projectId)}`;
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001F]/g, ' ').trim().slice(0, max);
const KEY_RX = /^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/;

/** Validated record of a new incident (throws on an invalid issue key). */
export function buildIncident(input, accountId, now = new Date()) {
  const key = clean(input?.key, 30).toUpperCase();
  if (!KEY_RX.test(key)) throw new Error('Clave de incidencia inválida.');
  const cycleId = clean(input?.cycleId, 20);
  return {
    key,
    cycleId: /^\d+$/.test(cycleId) ? cycleId : '',
    env: clean(input?.env, 60),
    component: clean(input?.component, 60),
    createdAt: now.toISOString(),
    createdBy: clean(accountId, 128)
  };
}

/** Adds (or replaces, same key) an incident, newest first, capped. */
export const addIncident = (list, inc) => [inc, ...(Array.isArray(list) ? list : []).filter(i => i?.key !== inc.key)].slice(0, MAX_INCIDENTS);

/** Incidents of the given cycles (all when `cycleIds` is empty). */
export const incidentsOfCycles = (list, cycleIds) => {
  const ids = new Set((Array.isArray(cycleIds) ? cycleIds : []).map(String));
  return (Array.isArray(list) ? list : []).filter(i => i && (ids.size === 0 || ids.has(String(i.cycleId))));
};

/** v6.3.2: removes an incident (it was really a product defect): back into the defect metrics. */
export const removeIncident = (list, key) => (Array.isArray(list) ? list : []).filter(i => i?.key !== String(key || '').toUpperCase());
