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

// v7.8.0 — every case carries its data table (Examples in BDD, Tabla de datos in Tradicional).
import { missingDataErrors, validateCaseBatch } from '../src/utils/arexTemplates.js';

const twoRows = 'Feature: Validar tarjeta\n  Scenario Outline: Rechazo por tarjeta no soportada\n    Given el cajero cobra con <Tarjeta>\n    Then el POS muestra <Resultado_Esperado>\n    Examples:\n      | Tarjeta | Resultado_Esperado |\n      | Extranjera | Rechazo |\n      | Prepago no soportada | Rechazo |';

test('BDD case with a single Scenario and no Examples is rejected', () => {
  const errs = missingDataErrors(tpl, { escenarios_bdd: 'Feature: X\n  Scenario: Y\n    Given a\n    Then b' });
  assert.equal(errs.length, 1);
  assert.match(errs[0], /Examples/);
});

test('BDD case with Examples but only one data row is rejected; two rows pass', () => {
  const oneRow = twoRows.split('\n').slice(0, -1).join('\n');
  assert.equal(missingDataErrors(tpl, { escenarios_bdd: oneRow }).length, 1);
  assert.deepEqual(missingDataErrors(tpl, { escenarios_bdd: twoRows }), []);
});

test('Traditional case needs its Tabla de datos', () => {
  assert.equal(missingDataErrors(tpl, { pasos: 'Cobrar | Se aprueba' }).length, 1);
  assert.deepEqual(missingDataErrors(tpl, { pasos: 'Cobrar | Se aprueba', tabla_datos: '| Monto | Resultado_Esperado |\n| 100 | Aprobada |\n| 200 | Aprobada |' }), []);
});

test('A project template without a table section does not require one in Tradicional', () => {
  const noTable = { ...tpl, sections: tpl.sections.filter(x => x.kind !== 'table') };
  assert.deepEqual(missingDataErrors(noTable, { pasos: 'Cobrar | Se aprueba' }), []);
});

test('A generated batch with a case without data table is rejected', () => {
  const head = { objetivo: 'o', rol: 'Cajero', nivel: 'Sistema', tipo_prueba: 'Funcional', tipo_ejecucion: 'Manual', insumos: 'Pinpad' };
  const r = validateCaseBatch(tpl, [
    { summary: '[Tenders] Cobro aprobado con tarjeta bancaria', coverage: 'happy', sections: { ...head, escenarios_bdd: twoRows } },
    { summary: '[Tenders] Rechazo de tarjeta por BIN no configurado', coverage: 'negative', sections: { ...head, escenarios_bdd: 'Feature: X\n  Scenario: Y\n    Given a\n    Then b' } },
    { summary: '[Tenders] Cobro con monto en el límite permitido', coverage: 'edge', sections: { ...head, escenarios_bdd: twoRows } }
  ]);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /Caso 2.*Examples/);
});
