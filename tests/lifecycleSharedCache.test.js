/**
 * Tests for src/utils/lifecycleSharedCache.js (v6.6.0): when a lifecycle copy can be shared.
 * All data is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { lifecycleKeyPayload, lifecycleProjectKeys, MAX_PROJECTS_TO_CHECK } from '../src/utils/lifecycleSharedCache.js';
import { stableStringify } from '../src/utils/sharedCache.js';

const keyOf = (p) => stableStringify(lifecycleKeyPayload(p));
const ask = { projectId: '10001', epicKeys: ['demo-1', 'DEMO-2'], storyKeys: ['DEMO-9'], planKeys: [] };

test('two users asking for the same initiative share one key; `fresh` does not change it', () => {
  assert.equal(keyOf(ask), keyOf({ ...ask }));
  assert.equal(keyOf(ask), keyOf({ ...ask, fresh: true }));
});

test('keys are normalized like the resolver (upper case, invalid ones dropped)', () => {
  assert.equal(keyOf(ask), keyOf({ ...ask, epicKeys: [' DEMO-1 ', 'demo-2', 'not a key', null] }));
});

test('order is part of the key (the answer follows the order asked)', () => {
  assert.notEqual(keyOf(ask), keyOf({ ...ask, epicKeys: ['DEMO-2', 'DEMO-1'] }));
});

test('another project or another list never shares the copy', () => {
  assert.notEqual(keyOf(ask), keyOf({ ...ask, projectId: '10002' }));
  assert.notEqual(keyOf(ask), keyOf({ ...ask, planKeys: ['DEMO-50'] }));
});

test('projects to check come from what was asked AND from every issue key in the answer', () => {
  const answer = {
    epics: [{ key: 'DEMO-1', summary: 'Pago con OTRO-5 en el titulo', stories: [{ key: 'OTRO-12' }] }],
    plans: [{ key: 'PLAN-3', cycles: [{ key: 'CICLO-7', runs: ['RUN-1'] }] }],
    total: 3
  };
  const projects = lifecycleProjectKeys(lifecycleKeyPayload(ask), answer);
  // OTRO-5 is only inside a sentence, not a whole value: it does not count.
  assert.deepEqual([...projects].sort(), ['CICLO', 'DEMO', 'OTRO', 'PLAN', 'RUN']);
});

test('text written by people that looks like a key is not a project (v8.1.1)', () => {
  const answer = {
    epics: [{ key: 'DEMO-1', summary: 'RN-04', reporter: { accountId: 'u1', displayName: 'QA-1' }, storyList: [{ key: 'OTRO-2', summary: 'HU-12', status: 'V-1', ae: '' }] }],
    plans: [{ key: 'DEMO-9', summary: 'SPRINT-12', cycles: [{ key: 'DEMO-10', summary: 'CICLO-3' }] }]
  };
  assert.deepEqual([...lifecycleProjectKeys(lifecycleKeyPayload(ask), answer)].sort(), ['DEMO', 'OTRO']);
});

test('too many projects to check: null (the caller reads with the user permissions)', () => {
  const answer = { stories: Array.from({ length: MAX_PROJECTS_TO_CHECK + 1 }, (_, i) => ({ key: `P${i}X-1` })) };
  assert.equal(lifecycleProjectKeys(lifecycleKeyPayload({ projectId: '1' }), answer), null);
});

test('circular or empty answers do not break the walk', () => {
  const answer = { key: 'DEMO-1' };
  answer.self = answer;
  assert.deepEqual([...lifecycleProjectKeys(lifecycleKeyPayload({ projectId: '1' }), answer)], ['DEMO']);
  assert.deepEqual([...lifecycleProjectKeys(lifecycleKeyPayload({}), null)], []);
});
