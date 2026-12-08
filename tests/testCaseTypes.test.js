/**
 * Tests for src/utils/testCaseTypes.js (v6.5.2): the cache key of the case list.
 * All data is made up. The point of the key: same answer from Jira => same key (one shared copy),
 * different answer => different key (never a wrong copy).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { testCaseSharedKeyPayload, filterValidIssueTypes } from '../src/utils/testCaseTypes.js';
import { stableStringify } from '../src/utils/sharedCache.js';

const base = {
  projectId: '10001',
  config: { testCaseType: 'Test Case', testCycleType: 'Test Cycle' },
  pagesPerCall: 5,
  nextPageToken: null
};
const keyOf = (p) => stableStringify(testCaseSharedKeyPayload(p));

test('a folder id does not split the copy (the Jira query never uses it)', () => {
  assert.equal(keyOf({ ...base, folderId: null }), keyOf({ ...base, folderId: 'folder-7' }));
});

test('config key order and extra config keys do not split the copy', () => {
  const reordered = { ...base, config: { testCycleType: 'Test Cycle', testCaseType: 'Test Case' } };
  assert.equal(keyOf(base), keyOf(reordered));
});

test('the page token and page size still split the copy (different answers)', () => {
  assert.notEqual(keyOf(base), keyOf({ ...base, nextPageToken: 'tok-2' }));
  assert.notEqual(keyOf(base), keyOf({ ...base, pagesPerCall: 1 }));
});

test('another project never shares the copy', () => {
  assert.notEqual(keyOf(base), keyOf({ ...base, projectId: '10002' }));
});

test('a project issue-type list that changes the query splits the copy', () => {
  // The project only has "Caso de prueba": the query is different from the one with every candidate.
  const withTypes = { ...base, projectIssueTypes: [{ id: '5', name: 'Caso de prueba' }] };
  assert.notEqual(keyOf(base), keyOf(withTypes));
});

test('filterValidIssueTypes keeps the old behaviour', () => {
  assert.deepEqual(filterValidIssueTypes(['Test Case', 'Prueba'], [{ name: 'prueba' }], 'Test Case'), ['prueba']);
  assert.deepEqual(filterValidIssueTypes(['Test Case', 'Prueba'], undefined, 'Test Case'), ['Test Case', 'Prueba']);
  assert.deepEqual(filterValidIssueTypes(['Test Case'], [{ name: 'Bug' }], 'Test Case'), ['Test Case']);
});
