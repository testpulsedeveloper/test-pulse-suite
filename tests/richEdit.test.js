/**
 * @file richEdit.test.js
 * @description Rich editing of test cases (v5.4.0): ADF validation, step-field detection and
 * ADF → editor HTML (tables and protected nodes survive). Made-up data only.
 * Run with: node --test tests/richEdit.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeAdfDoc, stepFieldsOf } from '../src/utils/testCaseText.js';
import { adfToEditorHtml, isAdfEmpty } from '../static/hello-world/src/utils/adfEditor.js';

const table = { type: 'table', attrs: { layout: 'default' }, content: [
  { type: 'tableRow', content: [{ type: 'tableHeader', attrs: {}, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Tarjeta' }] }] }] },
  { type: 'tableRow', content: [{ type: 'tableCell', attrs: { colspan: 2 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Oro <b>' }] }] }] }
] };
const doc = { type: 'doc', version: 1, content: [
  { type: 'paragraph', content: [{ type: 'text', text: 'Ver', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }, { type: 'text', text: ' guía', marks: [{ type: 'link', attrs: { href: 'https://ejemplo.mx' } }, { type: 'textColor', attrs: { color: '#ff0000' } }] }] },
  table,
  { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'abc', type: 'file', collection: 'c' } }] }
] };

test('sanitizeAdfDoc keeps the structure and drops unsafe links', () => {
  const clean = sanitizeAdfDoc(doc);
  assert.equal(clean.type, 'doc');
  assert.equal(clean.content[1].type, 'table');
  assert.equal(clean.content[0].content[0].marks, undefined); // javascript: link removed
  assert.equal(clean.content[0].content[1].marks[0].attrs.href, 'https://ejemplo.mx');
  assert.equal(sanitizeAdfDoc({ type: 'paragraph' }), null);
  assert.equal(sanitizeAdfDoc({ type: 'doc', content: [] }).content[0].type, 'paragraph');
});

test('stepFieldsOf finds Precondiciones / Pasos / Resultados by name, in order', () => {
  const f = stepFieldsOf({
    customfield_3: { name: 'Resultados Esperados', schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea' } },
    customfield_1: { name: 'Precondición', schema: { custom: 'x:textarea' } },
    customfield_2: { name: 'Pasos de prueba', schema: { custom: 'x:textfield' } },
    summary: { name: 'Resumen' }
  });
  assert.deepEqual(f.map(x => x.kind), ['precondition', 'steps', 'expected']);
  assert.equal(f[1].rich, false);
  assert.deepEqual(stepFieldsOf({ summary: { name: 'Resumen' } }), []);
});

test('the editor HTML keeps tables, escapes text and protects unknown nodes', () => {
  const html = adfToEditorHtml(doc);
  assert.ok(html.includes('<table'));
  assert.ok(html.includes('colspan="2"'));
  assert.ok(html.includes('Oro &lt;b&gt;'));
  assert.ok(!html.includes('javascript:'));
  assert.ok(html.includes('class="adf-opaque"'));
  assert.ok(html.includes('data-marks='));
  assert.ok(isAdfEmpty({ type: 'doc', content: [{ type: 'paragraph', content: [] }] }));
  assert.ok(!isAdfEmpty(doc));
});

import { adfToPlainText, plainTextToAdf } from '../src/utils/testCaseText.js';

test('v5.4.1 patch: a simple table survives the plain-text editor (wiki syntax both ways)', () => {
  const tableDoc = { type: 'doc', version: 1, content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Datos:' }] },
    { type: 'table', content: [
      { type: 'tableRow', content: [{ type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Tarjeta' }] }] }, { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Monto' }] }] }] },
      { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Oro' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1,250' }] }] }] }
    ] }
  ] };
  const { text, hasRichContent } = adfToPlainText(tableDoc);
  assert.equal(hasRichContent, false);
  assert.ok(text.includes('||Tarjeta||Monto||'));
  assert.ok(text.includes('|Oro|1,250|'));
  const back = plainTextToAdf(text);
  const t = back.content.find(n => n.type === 'table');
  assert.ok(t, 'table rebuilt');
  assert.equal(t.content[0].content[0].type, 'tableHeader');
  assert.equal(t.content[1].content[1].content[0].content[0].text, '1,250');
  // A typed table in the middle of text.
  const typed = plainTextToAdf('Antes\n||A||B||\n|1|2|\nDespués');
  assert.deepEqual(typed.content.map(n => n.type), ['paragraph', 'table', 'paragraph']);
});
