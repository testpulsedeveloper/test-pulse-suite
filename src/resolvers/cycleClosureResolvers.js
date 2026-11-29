/**
 * cycleClosureResolvers.js — close / reopen a Test Cycle with a reason (Test Pulse 5.0, v4.50.0).
 *
 * The closure is stored inside the cycle's `testpulse-schedule` issue property (see
 * utils/cycleClosure.js), because the cycle list already reads that property and Jira lets a
 * search bring at most 5 properties (the list already uses all 5).
 *
 * Authorization: both resolvers write the property with `.asUser()`, so Jira itself checks that
 * the person can edit that issue; nobody can close a cycle they could not edit in Jira.
 * Closing never changes the Jira status of the cycle nor any test result: results are frozen
 * as evidence and pending cases are carried over by the client with `addBulkTestsToCycle`.
 */
import api, { route } from '@forge/api';
import { buildClosure } from '../utils/cycleClosure.js';

const PROP = 'testpulse-schedule';

/** Reads the current schedule property of the cycle ({} when it does not exist yet). */
const readSchedule = async (cycleId) => {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${cycleId}/properties/${PROP}`, {
    method: 'GET', headers: { Accept: 'application/json' }
  });
  if (res.status === 404) return {};
  if (!res.ok) throw new Error(`No se pudo leer el ciclo (HTTP ${res.status}).`);
  const data = await res.json();
  const value = data?.value;
  return value && typeof value === 'object' ? value : {};
};

const writeSchedule = async (cycleId, value) => {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${cycleId}/properties/${PROP}`, {
    method: 'PUT',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(value)
  });
  if (!res.ok) throw new Error(res.status === 403 ? 'No tienes permiso para editar este ciclo en Jira.' : `No se pudo guardar el cierre (HTTP ${res.status}).`);
};

/**
 * Registers the cycle closure resolvers.
 * @param {import('@forge/resolver').default} resolver
 */
export function registerCycleClosureResolvers(resolver) {
  resolver.define('closeCycle', async ({ payload, context }) => {
    const cycleId = String(payload?.cycleId || '');
    if (!/^\d+$/.test(cycleId)) throw new Error('Ciclo no válido.');
    const closure = buildClosure(payload || {}, context?.accountId);
    const schedule = await readSchedule(cycleId);
    const next = { ...schedule, closure, updatedAt: new Date().toISOString() };
    await writeSchedule(cycleId, next);
    // Audit: ids and counts only (no names or comments).
    console.log(`[cycleClosure] close cycle=${cycleId} reason=${closure.reason} carried=${closure.carried} to=${closure.continuedInId || '-'} by=${closure.closedBy || 'unknown'}`);
    return { closure };
  });

  resolver.define('reopenCycle', async ({ payload, context }) => {
    const cycleId = String(payload?.cycleId || '');
    if (!/^\d+$/.test(cycleId)) throw new Error('Ciclo no válido.');
    const schedule = await readSchedule(cycleId);
    const { closure, ...rest } = schedule;
    await writeSchedule(cycleId, { ...rest, updatedAt: new Date().toISOString() });
    console.log(`[cycleClosure] reopen cycle=${cycleId} wasClosed=${closure ? 'yes' : 'no'} by=${context?.accountId || 'unknown'}`);
    return { closure: null };
  });
}
