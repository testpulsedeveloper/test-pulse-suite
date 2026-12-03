/**
 * @file bugForm.test.js
 * @description "Reportar bug" inside Test Pulse (v5.1.0): form fields, Jira values and the
 * template description. Made-up data only.
 * Run with: node --test tests/bugForm.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { formFieldsOf, jiraValueFor, bugDescriptionAdf, shapeOf, cleanEvidenceLinks } from '../src/utils/bugForm.js';

const meta = {
  summary: { fieldId: 'summary', name: 'Resumen', required: true, schema: { type: 'string' } },
  description: { fieldId: 'description', name: 'Descripción', required: true, schema: { type: 'string' } },
  priority: { fieldId: 'priority', name: 'Prioridad', required: false, schema: { type: 'priority' }, allowedValues: [{ id: '2', name: 'Alta' }] },
  customfield_10238: { fieldId: 'customfield_10238', name: 'Severidad', required: true, schema: { type: 'option' }, allowedValues: [{ id: '10', value: 'Crítico' }] },
  customfield_2: { fieldId: 'customfield_2', name: 'Área', required: true, hasDefaultValue: false, schema: { type: 'array', items: 'option' }, allowedValues: [{ id: '7', value: 'Cajas' }] },
  customfield_3: { fieldId: 'customfield_3', name: 'Opcional', required: false, schema: { type: 'string' } },
  customfield_4: { fieldId: 'customfield_4', name: 'Raro', required: true, schema: { type: 'sd-servicelevelagreement' } },
  reporter: { fieldId: 'reporter', name: 'Informador', required: true, schema: { type: 'user' } }
};

test('the form shows severity, priority and every required field, never its own fields', () => {
  const f = formFieldsOf(meta, ['customfield_10238']);
  assert.deepEqual(f.map(x => x.fieldId), ['customfield_10238', 'priority', 'customfield_2', 'customfield_4']);
  assert.equal(f[0].isSeverity, true);
  assert.equal(f[0].options[0].label, 'Crítico');
  assert.equal(f.find(x => x.fieldId === 'customfield_4').supported, false);
  assert.equal(shapeOf(meta.customfield_2), 'array:option');
});

test('values take the shape Jira expects', () => {
  assert.deepEqual(jiraValueFor({ shape: 'option' }, '10'), { id: '10' });
  assert.deepEqual(jiraValueFor({ shape: 'array:option' }, ['7', '8']), [{ id: '7' }, { id: '8' }]);
  assert.deepEqual(jiraValueFor({ shape: 'array:string' }, 'pos, caja nueva'), ['pos', 'caja_nueva']);
  assert.deepEqual(jiraValueFor({ shape: 'user' }, { accountId: 'a1' }), { accountId: 'a1' });
  assert.equal(jiraValueFor({ shape: 'number' }, '3'), 3);
  assert.equal(jiraValueFor({ shape: 'option' }, ''), undefined);
  assert.equal(jiraValueFor({ shape: 'string', rich: true }, 'uno').type, 'doc');
});

test('the description follows the template, with numbered steps and the evidence list', () => {
  const doc = bugDescriptionAdf({ actual: 'El POS rechaza', expected: 'Se cobra', precondition: '', steps: '1. Escanear\n2) Pagar', evidence: ['ticket.png'], frequency: 'Siempre', context: [['Caso', 'DEMO-1'], ['Ambiente', '']] });
  const text = JSON.stringify(doc);
  for (const label of ['Resultado actual:', 'Resultado esperado:', 'Precondición:', 'Pasos para reproducir el error:', 'Evidencia:', 'Frecuencia:', 'Contexto de la prueba']) assert.ok(text.includes(label), label);
  const ordered = doc.content.find(n => n.type === 'orderedList');
  assert.equal(ordered.content.length, 2);
  assert.equal(ordered.content[0].content[0].content[0].text, 'Escanear');
  assert.ok(text.includes('ticket.png (adjunto)'));
  assert.ok(!text.includes('Ambiente:')); // empty context values are left out
});

test('external evidence links: https only, a default title and a link in the description (v6.3.8)', () => {
  const links = cleanEvidenceLinks([
    { url: 'https://drive.google.com/file/d/abc/view' },
    { url: 'http://inseguro.example.com/v.mp4' },
    { url: 'javascript:alert(1)' },
    { url: 'https://videos.example.com/x.mp4', title: '  Grabación   del fallo ' }
  ]);
  assert.deepEqual(links.map(l => l.title), ['Google Drive', 'Grabación del fallo']);
  const doc = bugDescriptionAdf({ evidence: [], links });
  const text = JSON.stringify(doc);
  assert.ok(text.includes('"href":"https://drive.google.com/file/d/abc/view"'));
  assert.ok(text.includes(' (enlace)'));
  assert.ok(!text.includes('Sin evidencia adjunta.'));
});
