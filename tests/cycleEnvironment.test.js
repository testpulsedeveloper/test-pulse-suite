/** Environment text of the executive report. Made-up cycles only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cycleEnvironment, scopeEnvironmentText } from '../static/hello-world/src/utils/cycleEnvironment.js';

test('environment of the cycles in scope, without repeats', () => {
  assert.equal(cycleEnvironment({ schedule: { environment: ' UAT ' } }), 'UAT');
  assert.equal(cycleEnvironment({ environment: 'QA' }), 'QA');
  assert.equal(cycleEnvironment({}), '');
  assert.equal(scopeEnvironmentText([]), 'Sin definir');
  assert.equal(scopeEnvironmentText([{ schedule: {} }]), 'Sin definir');
  assert.equal(scopeEnvironmentText([{ schedule: { environment: 'UAT' } }, { environment: 'UAT' }]), 'UAT');
  assert.equal(scopeEnvironmentText([{ environment: 'QA' }, {}, { environment: 'UAT' }]), 'QA, UAT');
  assert.equal(scopeEnvironmentText(['A', 'B', 'C', 'D', 'E'].map(environment => ({ environment }))), 'A, B, C y 2 más');
});
