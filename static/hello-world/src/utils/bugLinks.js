/**
 * bugLinks.js (frontend copy of src/utils/bugLinks.js) — which linked issues count as bugs (v5.0.1).
 *
 * Bugs are often reported in ANOTHER Jira project (a development or support project), so a
 * linked bug must not be dropped just because its key has another prefix. Before v5.0.1 the
 * app kept only keys of the cycle's own project: a bug of another project was linked in Jira
 * but disappeared from Test Pulse on the next load.
 *
 * Rule:
 *   - an issue of the same project is kept as before (nothing that was shown disappears);
 *   - an issue of another project is kept when it is a defect: one of the bug types configured
 *     in Configuración › Defectos y SLA, or a type whose name looks like a defect. This still
 *     filters out other "Blocks" links (tasks, stories, test runs of other projects).
 */
const DEFECT_RX = /(bug|defect|defecto|falla|fallo|error|incident|incidente|problem|problema)/i;
const TEST_RX = /\btest\b|prueba|ejecuci/i;

/** True when an issue type name is a defect for this project. */
export function isDefectType(typeName, config) {
  const name = String(typeName || '').trim();
  if (!name) return false;
  const configured = Array.isArray(config?.bugIssueTypes) ? config.bugIssueTypes.map(t => String(t).toLowerCase()) : [];
  if (configured.includes(name.toLowerCase())) return true;
  return DEFECT_RX.test(name) && !TEST_RX.test(name);
}

/** Project key of an issue key ("ABC-12" → "ABC"). */
export const projectOfKey = (key) => (String(key || '').includes('-') ? String(key).split('-')[0].toUpperCase() : '');

/**
 * Should a linked issue be shown as a bug?
 * @param {{ key: string, typeName?: string, projectKey?: string }} issue
 * @param {string} ownProjectKey project of the run / cycle
 * @param {Object} [config] project configuration (bugIssueTypes)
 */
export function keepLinkedBug(issue, ownProjectKey, config) {
  if (!issue?.key) return false;
  const own = String(ownProjectKey || '').toUpperCase();
  const proj = String(issue.projectKey || projectOfKey(issue.key)).toUpperCase();
  if (!own || proj === own) return true;
  // Another project: only defects. Without the type we cannot tell, so we keep it (the
  // explicit link was made on purpose) — the batch read checks the type later.
  return issue.typeName === undefined ? true : isDefectType(issue.typeName, config);
}
