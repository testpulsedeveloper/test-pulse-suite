// v7.7.3 — a refinement keeps the case format (BDD stays BDD, Traditional stays Traditional).
// Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatChangeErrors, DEFAULT_AREX_TEMPLATES } from '../src/utils/arexTemplates.js';

const tpl = DEFAULT_AREX_TEMPLATES.case;
const bdd = { objetivo: 'Validar tiempo', escenarios_bdd: 'Feature: X\nScenario Outline: Y\n  Given a\n  Examples:\n  | A | Resultado_Esperado |\n  | 1 | ok |' };
const trad = { objetivo: 'Validar pantalla', pasos: 'Abrir pantalla | Se muestra' };

test('BDD case that gains steps is rejected', () => {
  const errs = formatChangeErrors(tpl, bdd, { ...bdd, pasos: 'Paso 1 | ok' });
  assert.equal(errs.length, 1);
  assert.match(errs[0], /BDD/);
});

test('BDD case that gains a separate data table is rejected', () => {
  assert.equal(formatChangeErrors(tpl, bdd, { ...bdd, tabla_datos: '| A |\n| 2 |' }).length, 1);
});

test('BDD case that only grows its Examples is fine', () => {
  assert.deepEqual(formatChangeErrors(tpl, bdd, { ...bdd, escenarios_bdd: bdd.escenarios_bdd + '\n  | 2 | ok |' }), []);
});

test('Traditional case that gains BDD is rejected, data table is fine', () => {
  assert.equal(formatChangeErrors(tpl, trad, { ...trad, escenarios_bdd: 'Feature: Z' }).length, 1);
  assert.deepEqual(formatChangeErrors(tpl, trad, { ...trad, tabla_datos: '| A | Resultado_Esperado |\n| 1 | ok |' }), []);
});

test('An empty case may take any format', () => {
  assert.deepEqual(formatChangeErrors(tpl, {}, { pasos: 'a | b', escenarios_bdd: 'Feature: Q' }), []);
});
