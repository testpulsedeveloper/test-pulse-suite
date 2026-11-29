/**
 * @file bugLinks.test.js
 * @description Bugs of other Jira projects stay linked (v5.0.1). Made-up data only.
 * Run with: node --test tests/bugLinks.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isDefectType, keepLinkedBug, projectOfKey } from '../src/utils/bugLinks.js';
import * as front from '../static/hello-world/src/utils/bugLinks.js';

test('defect types: configured names and the usual defect words, never test issues', () => {
  assert.equal(isDefectType('Bug'), true);
  assert.equal(isDefectType('Defecto'), true);
  assert.equal(isDefectType('Incidente'), true);
  assert.equal(isDefectType('Historia'), false);
  assert.equal(isDefectType('Test Run'), false);
  assert.equal(isDefectType('Hallazgo QA', { bugIssueTypes: ['Hallazgo QA'] }), true);
  assert.equal(isDefectType(''), false);
});

test('same-project issues are kept as before; other projects only when they are defects', () => {
  assert.equal(projectOfKey('dev-12'), 'DEV');
  assert.equal(keepLinkedBug({ key: 'CUQ-5', typeName: 'Tarea' }, 'CUQ'), true);
  assert.equal(keepLinkedBug({ key: 'DEV-9', typeName: 'Bug' }, 'CUQ'), true);
  assert.equal(keepLinkedBug({ key: 'DEV-9', typeName: 'Tarea' }, 'CUQ'), false);
  assert.equal(keepLinkedBug({ key: 'DEV-9', projectKey: 'DEV', typeName: 'Defecto' }, 'CUQ'), true);
  // Explicit link without type information: kept (the batch read checks the type later).
  assert.equal(keepLinkedBug({ key: 'DEV-9' }, 'CUQ'), true);
  assert.equal(keepLinkedBug({ key: '' }, 'CUQ'), false);
});

test('the frontend copy follows the same rule', () => {
  assert.equal(front.isDefectType('Bug'), isDefectType('Bug'));
  assert.equal(front.keepLinkedBug({ key: 'DEV-9', typeName: 'Tarea' }, 'CUQ'), false);
});
