/**
 * testCaseTypes.js — issue-type helpers for test cases, plus the cache key of the case list (v6.5.2).
 *
 * Why it exists
 * -------------
 * The shared copy of the case repository (sharedCache.js) used to be keyed by the WHOLE payload.
 * Nine screens call getTestCases with slightly different payloads: a folder id that the Jira
 * query never uses, a project issue-type list only some screens send, a config object with other
 * keys. Each variant got its own copy, so the same 500 cases were paid for several times a day.
 * The key below keeps only what really changes the Jira query or its answer.
 */
import { getTestCaseJqlFields } from './customFieldConfig.js';

/** Issue types that count as test cases, most specific first. */
export function testCaseTypeCandidates(tcType) {
  return [
    tcType,
    'Test Case',
    'Caso de prueba',
    'Caso de Prueba',
    'Prueba',
    'Test',
    'TestCase'
  ];
}

/**
 * Keeps only the candidates the project really has (by name or id). Returns the candidates
 * unchanged when the project list is missing or matches none of them.
 */
export function filterValidIssueTypes(candidates, projectIssueTypes, primaryType) {
  const cleanCandidates = Array.from(new Set(
    (candidates || []).filter(t => typeof t === 'string' && t.trim().length > 0).map(t => t.trim())
  ));
  if (Array.isArray(projectIssueTypes) && projectIssueTypes.length > 0) {
    const projectTypeMap = new Map();
    const projectTypeById = new Map();
    for (const pt of projectIssueTypes) {
      const name = typeof pt === 'string' ? pt : pt?.name;
      const id = typeof pt === 'object' && pt?.id ? String(pt.id).trim() : null;
      if (name && typeof name === 'string') {
        projectTypeMap.set(name.trim().toLowerCase(), name.trim());
        if (id) projectTypeById.set(id, name.trim());
      }
    }
    const matched = [];
    for (const cand of cleanCandidates) {
      const exact = projectTypeById.get(cand) || projectTypeMap.get(cand.toLowerCase());
      if (exact && !matched.includes(exact)) {
        matched.push(exact);
      }
    }
    if (matched.length > 0) return matched;
  }
  return cleanCandidates;
}

/**
 * Key of a cached case list. Keeps: project, the issue types the query really uses, the fields
 * it asks for, the page token and how many pages each call returns (their answers differ in size).
 * Leaves out: folderId (the folder filter is applied in the browser), config objects that do not
 * change the fields, and any other payload noise.
 */
export function testCaseSharedKeyPayload(payload = {}) {
  const tcType = payload.config?.testCaseType || 'Test Case';
  const types = filterValidIssueTypes(testCaseTypeCandidates(tcType), payload.projectIssueTypes, tcType);
  const fields = getTestCaseJqlFields(payload.config, payload);
  return {
    projectId: payload.projectId || null,
    types: [...types].sort(),
    fields: [...new Set(fields)].sort(),
    nextPageToken: payload.nextPageToken || null,
    pagesPerCall: payload.pagesPerCall || null
  };
}
