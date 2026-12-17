/**
 * qaReporter.js — may this person report environment problems? (v8.3.0)
 *
 * One rule for the two places where an environment problem is reported:
 *   - "Ambiente no disponible" in Ejecución (envDowntimeResolvers.js), and
 *   - "Incidente de ambiente" in Reportar bug (bugCreateResolvers.js).
 * Allowed: the QA team of the project (Configuración › Equipos, or editors with team QA), the
 * project administrators and the Test Pulse superusers. Everybody else reports system failures.
 *
 * Cost: two Forge storage reads. Jira is only asked (administrator?) when the person is not in
 * the QA team, and authz.js remembers that answer for a while.
 */
import { kvs as storage } from '@forge/kvs';
import { canAdministerProject } from './authz.js';
import { qaReporterState } from './envDowntime.js';
import { lifecycleTeamsKey, lifecycleEditorsKey } from './lifecycleEditors.js';

/** Message for the person when the server refuses. */
export const ONLY_QA_MESSAGE = 'Solo el equipo de QA puede reportar problemas de ambiente. Si eres de QA, pide a un administrador del proyecto que te agregue en Configuración › Equipos.';

/**
 * @param {string} projectId - Project id or key, already normalised.
 * @param {Object} context - Forge resolver context.
 * @returns {Promise<boolean>}
 */
export async function canReportEnvironment(projectId, context) {
  const [teams, editors] = await Promise.all([
    storage.get(lifecycleTeamsKey(projectId)),
    storage.get(lifecycleEditorsKey(projectId))
  ]);
  if (qaReporterState({ members: teams?.members, editors: editors?.editors, accountId: context?.accountId }).allowed) return true;
  return canAdministerProject(projectId, context);
}
