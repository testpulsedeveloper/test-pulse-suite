/**
 * envDowntimeResolvers.js — "Ambiente no disponible" (Test Pulse 5.0, v4.42.0).
 *
 * Lets the QA team of the project (v7.4.0; before, any user) report that a test environment (or one of its components)
 * is down, and mark it as restored later. The whole team sees the open reports in
 * Ejecución. Reports are stored per project in Forge KVS (see utils/envDowntime.js); they
 * never change the status of a test case.
 *
 * Authorization: reading and writing require access to THAT project (Jira "Browse
 * projects" or a Test Pulse superuser), checked with `canAccessProject`. KVS is only
 * reachable as the app, so this check is what keeps one project's data from another.
 */
import { kvs as storage } from '@forge/kvs';
import { canAccessProject, canAdministerProject, AuthorizationError, normalizeProjectRef } from '../utils/authz.js';
import { storageKey, buildEvent, addEvent, closeEvent, qaReporterState } from '../utils/envDowntime.js';
import { lifecycleTeamsKey, lifecycleEditorsKey } from '../utils/lifecycleEditors.js';

/** Throws FORBIDDEN unless the current user can use Test Pulse in `projectId`. */
const requireProjectAccess = async (projectId, context) => {
  const ref = normalizeProjectRef(projectId);
  if (!ref || !(await canAccessProject(ref, context))) {
    throw new AuthorizationError('FORBIDDEN', 'No tienes acceso a este proyecto.');
  }
  return ref;
};

/**
 * v7.4.0: may the current user report or close a downtime in this project? Only the QA team
 * (people with team "QA" in Configuración), project administrators and superusers. See
 * qaReporterState for the rule while a project has no QA team yet.
 */
const canReportDowntime = async (projectId, context) => {
  const [teams, editors] = await Promise.all([
    storage.get(lifecycleTeamsKey(projectId)),
    storage.get(lifecycleEditorsKey(projectId))
  ]);
  const state = qaReporterState({ members: teams?.members, editors: editors?.editors, accountId: context?.accountId });
  if (state.allowed) return true;
  return canAdministerProject(projectId, context);
};

/** Throws FORBIDDEN unless the user may report / close downtimes (see canReportDowntime). */
const requireQaReporter = async (projectId, context) => {
  if (!(await canReportDowntime(projectId, context))) {
    throw new AuthorizationError('FORBIDDEN', 'Solo el equipo de QA puede reportar o cerrar un «Ambiente no disponible». Si eres de QA, pide a un administrador que te marque con el equipo QA en Configuración.');
  }
};

const readEvents = async (projectId) => {
  const value = await storage.get(storageKey(projectId));
  return Array.isArray(value) ? value : [];
};

/**
 * Registers the environment downtime resolvers.
 * @param {import('@forge/resolver').default} resolver
 */
export function registerEnvDowntimeResolvers(resolver) {
  // Open reports plus the latest closed ones (for the history in Configuración and metrics).
  resolver.define('getEnvDowntime', async ({ payload, context }) => {
    const projectId = await requireProjectAccess(payload?.projectId, context);
    const [events, canReport] = await Promise.all([readEvents(projectId), canReportDowntime(projectId, context)]);
    // `canReport` only tells the screen whether to show the buttons; the server checks again.
    return { events, canReport };
  });

  resolver.define('reportEnvDowntime', async ({ payload, context }) => {
    const projectId = await requireProjectAccess(payload?.projectId, context);
    await requireQaReporter(projectId, context);
    const event = buildEvent(payload || {}, context?.accountId);
    // Read-modify-write. Two reports in the same instant are very unlikely; if it happens,
    // the later write wins and the duplicate-check simply sees the latest state.
    const next = addEvent(await readEvents(projectId), event);
    await storage.set(storageKey(projectId), next);
    // Audit: ids only, no names.
    console.log(`[envDowntime] report project=${projectId} env=${event.envId} component=${event.component ? 'yes' : 'no'} ticket=${event.ticket ? 'yes' : 'no'} by=${event.startedBy || 'unknown'}`);
    return { event, events: next };
  });

  resolver.define('resolveEnvDowntime', async ({ payload, context }) => {
    const projectId = await requireProjectAccess(payload?.projectId, context);
    await requireQaReporter(projectId, context);
    const next = closeEvent(await readEvents(projectId), String(payload?.id || ''), context?.accountId);
    await storage.set(storageKey(projectId), next);
    console.log(`[envDowntime] restored project=${projectId} id=${payload?.id} by=${context?.accountId || 'unknown'}`);
    return { events: next };
  });
}
