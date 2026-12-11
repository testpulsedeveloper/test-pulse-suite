/**
 * v7.4.1 — shared rule "does this bug belong to this cycle?" (Calidad and Testing Exit Report).
 * Made-up keys and versions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { bugMatchesCycle, extractVersions } from '../static/hello-world/src/utils/bugCycleMatch.js';

const cycle = { id: '500', key: 'PRJ-500', summary: 'Regresión', execution: [
  { id: '10', testCaseKey: 'PRJ-10', testRunKey: 'PRJ-900', testRunId: '900', linkedBugs: [{ key: 'PRJ-1' }] }
] };

test('a bug registered from an execution belongs to the cycle', () => {
  assert.equal(bugMatchesCycle({ key: 'PRJ-1' }, cycle), true);
});

test('a bug linked in Jira only to a Test Run of the cycle also belongs (the Exit Report missed it)', () => {
  assert.equal(bugMatchesCycle({ key: 'PRJ-2', linkedTests: [{ key: 'PRJ-900', kind: 'run' }] }, cycle), true);
});

test('an unrelated bug without version does not belong', () => {
  assert.equal(bugMatchesCycle({ key: 'PRJ-3', linkedTests: [{ key: 'PRJ-777' }] }, cycle), false);
});

test('versions decide when both have one', () => {
  const versioned = { ...cycle, summary: 'Regresión 3.72.12' };
  assert.equal(bugMatchesCycle({ key: 'PRJ-4', versions: [{ name: '3.72.12' }] }, versioned), true);
  assert.equal(bugMatchesCycle({ key: 'PRJ-1', versions: [{ name: '3.80.1' }] }, versioned), false);
  assert.deepEqual(extractVersions(versioned).semanticVersions, ['3.72.12']);
});
