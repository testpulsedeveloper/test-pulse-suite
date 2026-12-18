/**
 * deepLink.js — shareable links that open a defect INSIDE Test Pulse (v8.10.0).
 *
 * Forge gives a full-page app its own address space after its base URL:
 *     {site}/jira/apps/{appId}/{envId}/<our path>
 * Test Pulse reads <our path> with `view.createHistory()` (in App.js) when it starts. A link
 * to a defect looks like:
 *     {site}/jira/apps/{appId}/{envId}/proyecto/CUQ/defecto/CUQ-1234
 * Opening it loads Test Pulse on that project and opens the defect's panel, instead of the
 * native Jira issue or the Inicio screen.
 *
 * Links always point at the GLOBAL page (the same address for everyone), even when the person
 * copies it from the project page. Opening one still needs access to Jira and to Test Pulse:
 * the link carries no permission of its own.
 */

// Jira keys: project key (letter first, letters/digits/_), a dash, a number.
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,9}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,9}-\d{1,9}$/;

/** Our path for a defect: "/proyecto/CUQ/defecto/CUQ-1234" (null when a key is not valid). */
export function bugLinkPath(projectKey, bugKey) {
  const p = String(projectKey || '').toUpperCase();
  const b = String(bugKey || '').toUpperCase();
  if (!PROJECT_KEY.test(p) || !ISSUE_KEY.test(b)) return null;
  return `/proyecto/${p}/defecto/${b}`;
}

/**
 * Reads our path when the app starts. Returns { projectKey, bugKey } for a defect link, or
 * null for anything else (the normal start). Tolerates a trailing slash and lower case.
 */
export function parseDeepLink(pathname) {
  const m = /^\/proyecto\/([^/]+)\/defecto\/([^/]+)\/?$/i.exec(String(pathname || ''));
  if (!m) return null;
  const projectKey = decodeURIComponent(m[1]).toUpperCase();
  const bugKey = decodeURIComponent(m[2]).toUpperCase();
  return PROJECT_KEY.test(projectKey) && ISSUE_KEY.test(bugKey) ? { projectKey, bugKey } : null;
}

/**
 * Base URL of the global page from the Forge context: "{site}/jira/apps/{appId}/{envId}".
 * Forge has no "appId" field: the ids are read from `extension.location` (the full URL of the
 * page Jira shows, which has ".../apps/{appId}/{envId}..." on both the global and the project
 * page). `localId` is a fallback, in case its format carries them. Null when unknown.
 */
export function appBaseUrl(ctx) {
  const site = String(ctx?.siteUrl || '').replace(/\/+$/, '');
  const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const m = new RegExp(`/apps/(${UUID})/(${UUID})(?:[/?#]|$)`, 'i').exec(String(ctx?.extension?.location || ''))
    || new RegExp(`extension/(${UUID})/(${UUID})/`, 'i').exec(String(ctx?.localId || ''));
  if (!/^https:\/\/[^/]+$/.test(site) || !m) return null;
  return `${site}/jira/apps/${m[1]}/${m[2]}`;
}

/** Full shareable URL of a defect, or null when it cannot be built. */
export function bugShareUrl(ctx, projectKey, bugKey) {
  const base = appBaseUrl(ctx);
  const path = bugLinkPath(projectKey, bugKey);
  return base && path ? base + path : null;
}
