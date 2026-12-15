/**
 * @file evidenceRule.test.js
 * @description v7.10.0: a final result (Passed / Failed / Blocked) needs evidence (file or link),
 * on the case or on each iteration with a result. Made-up data only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceErrors, evidenceCount } from '../src/utils/evidenceRule.js';

const file = { id: '101', filename: 'captura.png' };
const link = { url: 'https://example.com/video', title: 'Video' };

test('a case without iterations needs one evidence for each final result', () => {
  for (const status of ['Passed', 'Failed', 'Blocked']) {
    assert.equal(evidenceErrors({ previousStatus: 'Not Run', status, evidences: [] }).length, 1, status);
    assert.deepEqual(evidenceErrors({ previousStatus: 'Not Run', status, evidences: [file] }), []);
  }
});

test('a link counts as evidence; empty entries do not', () => {
  assert.deepEqual(evidenceErrors({ previousStatus: 'Not Run', status: 'Passed', evidences: [link] }), []);
  assert.equal(evidenceCount([null, '', {}, file]), 1);
});

test('Not Run and unchanged results are not checked (old runs stay editable)', () => {
  assert.deepEqual(evidenceErrors({ previousStatus: 'Passed', status: 'Not Run', evidences: [] }), []);
  assert.deepEqual(evidenceErrors({ previousStatus: 'Passed', status: 'Passed', evidences: [] }), []);
});

test('each iteration with a new final result needs its own evidence', () => {
  const previousIterations = [{ id: 'a', status: 'Not Run', evidences: [] }, { id: 'b', status: 'Not Run', evidences: [] }];
  const iterations = [{ id: 'a', status: 'Passed', evidences: [file] }, { id: 'b', status: 'Failed', evidences: [] }];
  const errors = evidenceErrors({ previousStatus: 'Not Run', status: 'Failed', previousIterations, iterations, evidences: [file] });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /iteración 2/);
});

test('case result is fine when its final iterations carry the evidence', () => {
  const iterations = [{ id: 'a', status: 'Passed', evidences: [link] }];
  assert.deepEqual(evidenceErrors({ previousStatus: 'Not Run', status: 'Passed', previousIterations: iterations, iterations, evidences: [] }), []);
});

test('removing the last evidence of a finished iteration is refused', () => {
  const previousIterations = [{ id: 'a', status: 'Passed', evidences: [file] }];
  const iterations = [{ id: 'a', status: 'Passed', evidences: [] }];
  assert.equal(evidenceErrors({ previousStatus: 'Passed', status: 'Passed', previousIterations, iterations }).length, 1);
});

test('an old finished iteration without evidence does not block other edits', () => {
  const its = [{ id: 'a', status: 'Passed', evidences: [], inputData: 'x' }];
  assert.deepEqual(evidenceErrors({ previousStatus: 'Passed', status: 'Passed', previousIterations: its, iterations: [{ ...its[0], inputData: 'y' }] }), []);
});
