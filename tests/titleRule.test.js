/**
 * @file titleRule.test.js
 * @description Short test-case titles (Test Pulse 6.2.0). Made-up data.
 * Run with: node --test tests/titleRule.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { titleAdvice, TITLE_MAX } from '../src/utils/titleRule.js';

test('a short title in normal case passes', () => {
  assert.equal(titleAdvice('[CRM Clienteling] Campos obligatorios del registro de cliente').ok, true);
  assert.equal(titleAdvice('').ok, true);
});

test('a list of what is validated is flagged', () => {
  const r = titleAdvice('OBLIGATORIOS: NOMBRE DEL CLIENTE, APELLIDO 1, TELEFONO Y CORREO');
  assert.equal(r.ok, false);
  assert.match(r.warnings.join(' '), /lista/);
  assert.match(r.warnings.join(' '), /mayúsculas/);
});

test('long titles are flagged', () => {
  const r = titleAdvice(`[Pagos] ${'Pago con puntos y tarjeta '.repeat(5)}`);
  assert.equal(r.ok, false);
  assert.match(r.warnings[0], new RegExp(`máximo ${TITLE_MAX}`));
});

test('one comma or a short "y" is fine', () => {
  assert.equal(titleAdvice('[POS] Pago mixto con puntos y tarjeta').ok, true);
  assert.equal(titleAdvice('[POS] Cancelación, sin conexión').ok, true);
});
