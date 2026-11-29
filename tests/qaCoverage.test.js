/**
 * @file qaCoverage.test.js
 * @description Phase 03 "Construir" counts only QA's test cases (v4.51.0). Made-up data only.
 * Run with: node --test tests/qaCoverage.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { caseTeam, teamMapOf, splitStoryCases } from '../src/utils/qaCoverage.js';

const teams = teamMapOf([{ accountId: 'q1', team: 'qa' }, { accountId: 'u1', team: 'uat' }, { accountId: 'd1', team: 'dev' }, { accountId: 'x', team: '' }]);
const tc = (reporter) => ({ fields: { reporter: reporter ? { accountId: reporter } : null } });

test('the reporter of the case decides its team; no team counts as QA', () => {
  assert.equal(caseTeam(tc('q1'), teams), 'qa');
  assert.equal(caseTeam(tc('u1'), teams), 'uat');
  assert.equal(caseTeam(tc('d1'), teams), 'dev');
  assert.equal(caseTeam(tc('nobody'), teams), 'qa');
  assert.equal(caseTeam(tc(null), teams), 'qa');
  assert.equal(caseTeam(tc('u1'), new Map()), 'qa');
});

test('a story covered only by UAT or Dev cases does not count as covered by QA', () => {
  const teamOfCase = new Map([['C-1', 'qa'], ['C-2', 'uat'], ['C-3', 'dev'], ['C-4', 'uat']]);
  const r = splitStoryCases([
    { caseKeys: ['C-1', 'C-2'] }, // QA + UAT → covered
    { caseKeys: ['C-4'] },        // only UAT → not covered by QA
    { caseKeys: ['C-3'] },        // only Dev → not covered by QA
    { caseKeys: [] },
    { caseKeys: ['C-9'] }         // unknown author → QA
  ], teamOfCase);
  assert.equal(r.storiesWithQaCases, 2);
  assert.deepEqual([...r.qa].sort(), ['C-1', 'C-9']);
  assert.deepEqual([...r.uat].sort(), ['C-2', 'C-4']);
  assert.deepEqual([...r.dev], ['C-3']);
});
