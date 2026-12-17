/**
 * lifecycleSharedCache.js — rules for sharing getLifecycleProgress between users (v6.6.0).
 *
 * Why it exists
 * -------------
 * The Ciclo de vida module asks for the progress of an initiative: its epics, stories and Test
 * Plans. Each call costs ~380 Jira points and, on 2026-12-08, it became the biggest consumer
 * (12,118 points in two morning hours). The browser already keeps the answer 12 hours, but per
 * person: every user who opens the same initiative pays it again. A shared copy (sharedCache.js)
 * lets the first person pay and the others reuse it.
 *
 * The catch: the progress is read AS THE USER (asUser), so what Jira returns depends on who asks,
 * and an initiative may contain epics of OTHER projects. Before serving a shared copy, the caller
 * checks that the person can browse every project that appears in it (see
 * `lifecycleProjectKeys`); if not, the progress is read again with that person's own permissions.
 *
 * Everything here is pure (no Jira, no storage) so it can be unit-tested.
 */

// Same pattern the lifecycle resolver uses for an issue key (ABC-123).
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
// v8.0.5: Jira is read at most once in this time per initiative, whoever asks and whatever changed
// meanwhile; only "Actualizar" skips the copy. Each read costs ~1,350 points and on 2026-12-16 it
// was repeated after every change, so the copy was used 0 of 107 times.
// The browser uses the same value (PROGRESS_MAX_AGE_MS in utils/lifecycleProgress.js).
export const LIFECYCLE_MAX_AGE_MS = 10 * 60_000;
// More projects than this in one copy: not worth checking one by one, read as the user instead.
export const MAX_PROJECTS_TO_CHECK = 25;
// Free text written by people: "RN-04" or "SPRINT-12" there looks like an issue key but is not one,
// and would be checked as a project that does not exist (v8.1.1). The real key of every item always
// comes in its own field (`key`), which is checked.
const FREE_TEXT_FIELDS = new Set(['summary', 'status', 'ae', 'displayName', 'error']);
// Limits applied by the resolver itself (lifecycleResolvers.js): the key must use the same lists.
const MAX_EPICS = 500;
const MAX_LOOSE_STORIES = 500;
const MAX_PLANS = 20;

/** Issue key as the resolver normalizes it ('' when it is not a key). */
function issueKeyOf(value) {
  const key = String(value ?? '').trim().slice(0, 30).toUpperCase();
  return ISSUE_KEY.test(key) ? key : '';
}

/**
 * Key of a shared lifecycle copy: the project and the three lists, normalized exactly like the
 * resolver normalizes them and IN THE SAME ORDER (the order of the answer follows the order asked).
 * `fresh` (the refresh button) is left out: it only decides whether the copy is read.
 */
export function lifecycleKeyPayload(payload = {}) {
  const list = (value) => (Array.isArray(value) ? value : []);
  return {
    projectId: String(payload.projectId ?? ''),
    // Epics: the resolver does not remove duplicates, so neither does the key.
    epicKeys: list(payload.epicKeys).map(issueKeyOf).filter(Boolean).slice(0, MAX_EPICS),
    storyKeys: [...new Set(list(payload.storyKeys).map(issueKeyOf).filter(Boolean))].slice(0, MAX_LOOSE_STORIES),
    planKeys: [...new Set(list(payload.planKeys).map(issueKeyOf).filter(Boolean))].slice(0, MAX_PLANS)
  };
}

/**
 * Projects a copy shows something of: the projects of the keys that were asked for, plus every
 * value inside the answer that is exactly an issue key (epics, stories, plans, cycles, cases…),
 * except in the fields of free text.
 * Returns `null` when there are too many to check, so the caller reads as the user instead.
 *
 * @param {Object} keyPayload - Result of `lifecycleKeyPayload`.
 * @param {*} value - The cached answer.
 * @returns {Set<string>|null} Project keys (e.g. 'CEL').
 */
export function lifecycleProjectKeys(keyPayload, value) {
  const projects = new Set();
  const add = (s) => {
    if (typeof s === 'string' && ISSUE_KEY.test(s)) projects.add(s.slice(0, s.lastIndexOf('-')));
  };
  [...(keyPayload?.epicKeys || []), ...(keyPayload?.storyKeys || []), ...(keyPayload?.planKeys || [])].forEach(add);

  // Walk the answer without recursion limits by depth (an explicit stack), visiting each value once.
  const stack = [value];
  const seen = new Set();
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') { add(current); continue; }
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    if (Array.isArray(current)) stack.push(...current);
    else for (const [field, child] of Object.entries(current)) if (!FREE_TEXT_FIELDS.has(field)) stack.push(child);
    if (projects.size > MAX_PROJECTS_TO_CHECK) return null;
  }
  return projects.size > MAX_PROJECTS_TO_CHECK ? null : projects;
}
