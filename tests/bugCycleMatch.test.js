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

test('v8.26.1: the whole native version decides — "REG 1.2.3.4" is not the "UAT 1.2.3.4" cycle', () => {
  const reg = { ...cycle, key: 'PRJ-501', id: '501', summary: 'REG 1.2.3.4' };
  const uat = { ...cycle, key: 'PRJ-502', id: '502', summary: 'UAT 1.2.3.4' };
  // Linked in Jira to a case that runs in BOTH cycles; the version still picks only REG.
  const bug = { key: 'PRJ-5', versions: [{ name: 'REG 1.2.3.4' }], fixVersions: [{ name: 'REG 1.2.3.4' }], linkedTests: [{ key: 'PRJ-10', kind: 'case' }] };
  assert.equal(bugMatchesCycle(bug, reg), true);
  assert.equal(bugMatchesCycle(bug, uat), false);
  // A version that is only the number still matches both.
  assert.equal(bugMatchesCycle({ key: 'PRJ-6', versions: [{ name: '1.2.3.4' }] }, uat), true);
  // Versions in both cycles → both.
  const both = { key: 'PRJ-7', versions: [{ name: 'REG 1.2.3.4' }, { name: 'UAT 1.2.3.4' }] };
  assert.equal(bugMatchesCycle(both, reg) && bugMatchesCycle(both, uat), true);
});

test('v8.26.2: a product or release word beside the number is not a phase — "POS 1.2.3.4" matches REG and UAT', () => {
  const reg = { ...cycle, key: 'PRJ-501', id: '501', summary: 'REG 1.2.3.4' };
  const uat = { ...cycle, key: 'PRJ-502', id: '502', summary: 'UAT 1.2.3.4' };
  const pos = { key: 'PRJ-8', fixVersions: [{ name: 'POS 1.2.3.4' }] };
  assert.equal(bugMatchesCycle(pos, reg), true);
  assert.equal(bugMatchesCycle(pos, uat), true);
  // "Regresión" in the cycle name is the same phase as "REG" in the version.
  assert.equal(bugMatchesCycle({ key: 'PRJ-9', versions: [{ name: 'REG 1.2.3.4' }] }, { ...reg, summary: 'Regresión 1.2.3.4' }), true);
});
