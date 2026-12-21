/** Required bug fields set in Test Pulse, and the environment read back from the description. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { requiredKeysOf, missingRequiredFields, formFieldsOf, envFromTestPulseDescription, bugDescriptionAdf } from '../src/utils/bugForm.js';

test('Severidad is required until the project chooses', () => {
  assert.deepEqual(requiredKeysOf({}), ['severity']);
  assert.deepEqual(requiredKeysOf({ bugRequiredFields: [] }), []);
  assert.deepEqual(requiredKeysOf({ bugRequiredFields: ['priority', 'nada', 'versions'] }), ['priority', 'versions']);
});

test('the form marks them required only when they can be filled', () => {
  const meta = {
    customfield_1: { fieldId: 'customfield_1', name: 'Severidad', schema: { type: 'option' }, allowedValues: [{ id: '1', value: 'Bloqueante' }] },
    priority: { fieldId: 'priority', name: 'Prioridad', schema: { type: 'priority' }, allowedValues: [] },
    versions: { fieldId: 'versions', name: 'Versiones afectadas', schema: { type: 'array', items: 'version' }, allowedValues: [] }
  };
  const f = formFieldsOf(meta, ['customfield_1'], ['severity', 'priority', 'versions']);
  const by = Object.fromEntries(f.map(x => [x.role, x]));
  assert.equal(by.severity.required, true);
  assert.equal(by.priority.required, true);
  assert.equal(by.versions.required, false); // Jira gave no versions to choose from
  assert.equal(formFieldsOf(meta, ['customfield_1'], []).find(x => x.role === 'severity').required, false);
});

test('the server names the empty required fields', () => {
  const sent = [
    { role: 'severity', name: 'Severidad', value: '', hasOptions: true },
    { role: 'priority', name: 'Prioridad', value: '3', hasOptions: true },
    { role: 'versions', name: 'Versiones afectadas', value: [], hasOptions: false }
  ];
  assert.deepEqual(missingRequiredFields(sent, ['severity', 'priority', 'versions']), ['Severidad']);
  assert.deepEqual(missingRequiredFields(sent, []), []);
});

test('environment of bugs created before v8.16 comes from their description', () => {
  const adf = bugDescriptionAdf({ actual: 'x', context: [['Tipo de problema', 'Falla del sistema'], ['Ambiente', 'PreProd'], ['Ciclo', 'SIT 1']] });
  assert.equal(envFromTestPulseDescription(adf), 'PreProd');
  assert.equal(envFromTestPulseDescription(bugDescriptionAdf({ actual: 'x', context: [['Ambiente', '']] })), '');
  assert.equal(envFromTestPulseDescription(null), '');
});

test('Test Pulse context of the description gives environment and origin cycle', async () => {
  const { testPulseContextOf } = await import('../src/utils/bugForm.js');
  const adf = bugDescriptionAdf({ actual: 'x', context: [['Ambiente', 'QA'], ['Ciclo', 'SIT 1: regresión']] });
  assert.deepEqual(testPulseContextOf(adf), { Ambiente: 'QA', Ciclo: 'SIT 1: regresión' });
  assert.deepEqual(testPulseContextOf({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ciclo: falso' }] }] }), {});
  assert.deepEqual(testPulseContextOf(null), {});
});
