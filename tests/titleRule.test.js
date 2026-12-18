/**
 * @file titleRule.test.js
 * @description Naming standard of test-case titles (v8.7.0: "INI-FUNC-SUBF Nombre corto"). Made-up data.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { titleAdvice, titleParts, titleMustComply, TITLE_MAX } from '../src/utils/titleRule.js';

test('a title in the standard passes and its parts are read', () => {
  assert.equal(titleAdvice('POS-INVC-CANC Cancelar factura con pago mixto').ok, true);
  assert.equal(titleAdvice('BNR-TEND-MX01 Pago con puntos y tarjeta').ok, true);
  assert.deepEqual(titleParts('POS-INVC-CANC Cancelar factura'), { initiative: 'POS', feature: 'INVC', sub: 'CANC', name: 'Cancelar factura' });
  assert.equal(titleAdvice('').ok, true);
});

test('other forms are rejected', () => {
  for (const t of ['[CRM Clienteling] Campos obligatorios', 'pos-invc-canc Cancelar', 'POS-INV-CANC Cancelar', 'POSX-INVC-CANC Cancelar', 'POS-INVC-CANC', 'POS_INVC_CANC Cancelar', 'POS-INVC-CANC - ']) {
    assert.equal(titleAdvice(t).ok, false, t);
  }
  assert.match(titleAdvice('[POS] Pago').warnings[0], /estándar de nombres/);
});

test('the short name keeps the old advice (no lists, no capitals, short)', () => {
  const r = titleAdvice('POS-CRMC-REGI OBLIGATORIOS: NOMBRE DEL CLIENTE, APELLIDO 1, TELEFONO Y CORREO');
  assert.equal(r.ok, false);
  assert.match(r.warnings.join(' '), /lista/);
  assert.match(r.warnings.join(' '), /mayúsculas/);
  assert.match(titleAdvice(`POS-TEND-MIXT ${'Pago con puntos y tarjeta '.repeat(5)}`).warnings.join(' '), new RegExp(`máximo ${TITLE_MAX}`));
});

test('only a new or changed title must comply; every path checks it', () => {
  assert.equal(titleMustComply('[POS] viejo', '[POS] viejo'), false);
  assert.equal(titleMustComply('POS-INVC-CANC Nuevo', '[POS] viejo'), true);
  const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(read('../src/resolvers/testCaseResolvers.js'), /ch\.summary !== undefined && !titleAdvice\(ch\.summary\)\.ok/);
  assert.match(read('../src/index.js'), /badTitles\.length\) return \{ results: \[\], error/);
  assert.match(read('../static/hello-world/src/components/TestCaseEditor.jsx'), /advice\.ok && !missingRequired/);
  assert.match(read('../static/hello-world/src/components/TestCaseInlineEdit.jsx'), /if \(!advice\.ok\) \{ addNotification/);
  assert.match(read('../static/hello-world/src/App.js'), /bulkBadTitles\.length > 0 \|\| bulkStatus === 'uploading'/);
});
