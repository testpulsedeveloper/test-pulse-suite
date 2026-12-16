/**
 * lifecycleProgress.js — how the browser asks for the figures of an initiative (v8.0.5).
 *
 * Why it exists
 * -------------
 * Reading the figures of ONE initiative costs ~1,350 Jira points, out of the 65,000 per hour the
 * whole app has. On 2026-12-16 Ciclo de vida spent 73 % of them, because it read Jira again after
 * every change made in Test Pulse. Now:
 *   - the server keeps one copy per initiative for everybody and reads Jira at most once every
 *     10 minutes (see SHARED_CACHE_RESOLVERS in src/index.js); only "Actualizar" skips it;
 *   - Inicio and Ciclo de vida ask with EXACTLY the same two questions (`buildPayload` and
 *     `plansPayload`), so both use the same copy instead of paying for one each;
 *   - what this person just did (accept cases, finish a refinement…) is drawn over the copy
 *     (`applyLocalChanges`), so they see it at once without reading Jira.
 *
 * No React and no Forge here, so it can be tested with `node --test`.
 */

/** How old the shared copy can be. Same value as the server's (LIFECYCLE_MAX_AGE_MS). */
export const PROGRESS_MAX_AGE_MS = 10 * 60_000;
// Margin for a browser clock that is not exactly the server's. It is harmless: applying a change
// that the copy already includes does not alter it.
const CLOCK_MARGIN_MS = 2 * 60_000;

/** Question for phase 03: epics and stories without an epic. */
export const buildPayload = (projectId, initiative, fresh = false) => ({
  projectId,
  epicKeys: initiative?.epicKeys || [],
  storyKeys: initiative?.storyKeys || [],
  planKeys: [],
  ...(fresh ? { fresh: true } : {})
});

/** Question for phase 04: the Test Plans. */
export const plansPayload = (projectId, initiative, fresh = false) => ({
  projectId,
  epicKeys: [],
  planKeys: initiative?.planKeys || [],
  ...(fresh ? { fresh: true } : {})
});

// ── Changes made by this person in this browser session ─────────────────────────────────────

const changes = new Map();    // story / epic key → { at, draft?, ae?, atLeastCases? }
const shownCases = new Map(); // story key → test cases it had the last time its figures were shown
const keyOf = (key) => String(key || '').trim().toUpperCase();

/**
 * Remembers something this person just changed in a story or an epic.
 *
 * @param {string} issueKey
 * @param {{ draft?: boolean, ae?: string, addedCases?: number }} change
 *   draft: false when its refinement was completed; ae: accepted result of the static review;
 *   addedCases: test cases just created for the story.
 */
export const noteLocalChange = (issueKey, { draft, ae, addedCases } = {}, now = Date.now()) => {
  const key = keyOf(issueKey);
  if (!key) return;
  const next = { ...(changes.get(key) || {}), at: now };
  if (draft !== undefined) next.draft = draft;
  if (ae) next.ae = ae;
  // Kept as "it has AT LEAST n cases" and not as "add n", so it can never be counted twice when
  // Jira's own figures already include the new cases.
  if (addedCases > 0 && shownCases.has(key)) {
    next.atLeastCases = Math.max(next.atLeastCases || 0, shownCases.get(key)) + addedCases;
  }
  changes.set(key, next);
};

/** Forgets everything (tests). */
export const clearLocalChanges = () => { changes.clear(); shownCases.clear(); };

/**
 * Draws the changes of this person over figures that were read from Jira BEFORE those changes.
 * Returns new objects; the cached answer is never modified.
 *
 * @param {Object} figures - Answer of getLifecycleProgress for phase 03.
 * @param {string} [team] - Team of this person; cases written by UAT or Dev are not QA coverage.
 */
export const applyLocalChanges = (figures, team = '') => {
  if (!figures) return figures;
  const readAt = Date.parse(figures.readAt || '') || 0;
  const countsAsQa = team !== 'uat' && team !== 'dev';
  let cases = 0;
  let covered = 0;

  // `group` is the epic of the story, or null for a story without an epic.
  const patchStory = (story, group) => {
    const key = keyOf(story.key);
    const change = changes.get(key);
    let out = story;
    if (change && readAt <= change.at + CLOCK_MARGIN_MS) {
      out = { ...story };
      if (change.draft !== undefined) out.draft = change.draft;
      if (change.ae) out.ae = change.ae;
      const before = story.cases || 0;
      const extra = countsAsQa ? (change.atLeastCases || 0) - before : 0;
      if (extra > 0) {
        out.cases = before + extra;
        cases += extra;
        if (group) group.cases = (group.cases || 0) + extra;
        if (before === 0) {
          covered += 1;
          // A story without an epic is its own group: it counts itself as covered.
          const owner = group || out;
          owner.storiesWithCases = (owner.storiesWithCases || 0) + 1;
        }
      }
    }
    shownCases.set(key, out.cases || 0);
    return out;
  };

  const epics = (figures.epics || []).map((epic) => {
    const out = { ...epic };
    const change = changes.get(keyOf(epic.key));
    if (change && change.draft !== undefined && readAt <= change.at + CLOCK_MARGIN_MS) out.draft = change.draft;
    out.storyList = (epic.storyList || []).map((story) => patchStory(story, out));
    return out;
  });
  const looseStories = (figures.looseStories || []).map((story) => patchStory(story, null));
  return {
    ...figures,
    epics,
    looseStories,
    cases: (figures.cases || 0) + cases,
    storiesWithCases: (figures.storiesWithCases || 0) + covered
  };
};

// ── Age of what is shown ────────────────────────────────────────────────────────────────────

/** Oldest of the given ISO dates, in ms (0 when none is known). */
export const oldestReadAt = (...dates) => {
  const known = dates.map((d) => Date.parse(d || '')).filter((ms) => ms > 0);
  return known.length ? Math.min(...known) : 0;
};

/** "Datos de hace 6 min" ('' when the age is not known). */
export const ageLabel = (readAtMs, now = Date.now()) => {
  if (!readAtMs) return '';
  const minutes = Math.floor(Math.max(0, now - readAtMs) / 60_000);
  if (minutes < 1) return 'Datos de hace un momento';
  if (minutes < 60) return `Datos de hace ${minutes} min`;
  return `Datos de hace ${Math.floor(minutes / 60)} h`;
};

/**
 * Must Ciclo de vida load again when its tab is shown? Only if something changed in Test Pulse
 * since it loaded, or if it loaded a copy older than the change and that copy has now expired.
 *
 * @param {{ changedAt: number, loadedAt: number, readAt: number }} times - In ms; 0 = never.
 */
export const needsReload = ({ changedAt, loadedAt, readAt }, now = Date.now()) => {
  if (!changedAt) return false;
  if (changedAt > loadedAt) return true;
  return readAt > 0 && changedAt > readAt && now - readAt >= PROGRESS_MAX_AGE_MS;
};
