/**
 * @file arexTemplates.test.js
 * @description AREX 5.0 (v5.7.0): templates, validation of what the agent saves, and the Jira
 * description built from it. Made-up data only.
 * Run with: node --test tests/arexTemplates.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { tableRows, DEFAULT_AREX_TEMPLATES, templatesOf, sanitizeTemplate, validateSections, sectionsToAdf, bugDraftOf, templateForAgent } from '../src/utils/arexTemplates.js';

const caseTpl = DEFAULT_AREX_TEMPLATES.case;
// Header fields of a made-up case.
const HEAD = { objetivo: 'Validar pago con puntos', rol: 'Cajero', nivel: 'Componente', tipo_prueba: 'Funcional', tipo_ejecucion: 'Manual', insumos: 'Terminal de prueba y usuario con saldo' };
const storyTpl = DEFAULT_AREX_TEMPLATES.story;

test('defaults are used until a project saves its own templates', () => {
  const t = templatesOf(null);
  assert.deepEqual(Object.keys(t), ['case', 'story', 'epic', 'bug']);
  assert.equal(t.case, DEFAULT_AREX_TEMPLATES.case);
});

test('sanitizeTemplate keeps valid sections, builds ids, drops duplicates and bad kinds', () => {
  const t = sanitizeTemplate('case', { guidance: 'g', sections: [
    { label: 'Precondición', kind: 'text', required: true },
    { label: 'Precondición', kind: 'list' },
    { label: 'Pasos', kind: 'steps', required: 1 },
    { label: 'Raro', kind: 'html' }
  ] });
  assert.deepEqual(t.sections.map(x => [x.id, x.kind, x.required]), [['precondicion', 'text', true], ['pasos', 'steps', true], ['raro', 'text', false]]);
  assert.equal(sanitizeTemplate('case', { sections: [] }), DEFAULT_AREX_TEMPLATES.case);
});

test('validateSections accepts a well formed case', () => {
  const r = validateSections(caseTpl, JSON.stringify({ ...HEAD, pasos: 'Abrir caja | Se muestra la venta\nPagar con puntos | Se descuentan los puntos', etiquetas: '@happy_path', trazabilidad: 'DEMO-1' }));
  assert.equal(r.ok, true, r.errors.join(' '));
  assert.equal(r.sections.pasos.split('\n').length, 2);
});

test('validateSections reports missing required, unknown sections and steps without expected result', () => {
  const r = validateSections(caseTpl, { objetivo: 'x', pasos: 'Abrir caja\nPagar | ok', inventada: 'y' });
  assert.equal(r.ok, false);
  const all = r.errors.join(' | ');
  assert.match(all, /inventada/);
  assert.match(all, /Rol \/ Usuario/);
  assert.match(all, /línea\(s\) 1/);
});

test('a case needs BDD scenarios OR traditional steps', () => {
  const base = { ...HEAD };
  const none = validateSections(caseTpl, base);
  assert.equal(none.ok, false);
  assert.match(none.errors.join(' '), /al menos una/);
  const bdd = validateSections(caseTpl, { ...base, escenarios_bdd: 'Feature: Pagos\n@happy_path\nScenario Outline: pago\n  Given un monto <m>\n  When pago\n  Then se aprueba\n  And se imprime el ticket\n  Examples:\n    | m | Resultado_Esperado |\n    | 10 | Aprobado |' });
  assert.equal(bdd.ok, true, bdd.errors.join(' '));
});

test('gherkin criteria need Dado, Cuando and Entonces, line by line', () => {
  const base = { como: 'cajero', quiero: 'cobrar', para: 'vender', reglas: 'RN-01: Monto mínimo\nEl monto debe ser mayor a cero.' };
  assert.equal(validateSections(storyTpl, { ...base, criterios: 'Dado un ticket\nCuando cobro\nEntonces se imprime' }).ok, true);
  const bad = validateSections(storyTpl, { ...base, criterios: 'Dado un ticket\nse imprime' });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(' '), /Dado, Cuando o Entonces|Dado, un Cuando y un Entonces/);
});

test('every numbered scenario is checked on its own', () => {
  const base = { como: 'cajero', quiero: 'cobrar', para: 'vender', reglas: 'RN-01: Monto' };
  const ok = validateSections(storyTpl, { ...base, criterios: 'Escenario 1. Pago válido\nDado un monto de 10\nY una tarjeta activa\nCuando cobro\nEntonces se aprueba\nEscenario 2. Monto cero\nDado un monto de 0\nCuando cobro\nEntonces se rechaza' });
  assert.equal(ok.ok, true, ok.errors.join(' '));
  const bad = validateSections(storyTpl, { ...base, criterios: 'Escenario 1. Pago válido\nDado un monto\nCuando cobro\nEntonces se aprueba\nEscenario 2. Sin cierre\nDado un monto de 0\nCuando cobro' });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(' '), /Escenario 2/);
});

test('bad JSON is explained to the agent', () => {
  const r = validateSections(caseTpl, '{no json');
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /JSON/);
});

test('sectionsToAdf writes headings, a steps table and bold Gherkin keywords', () => {
  const adf = sectionsToAdf(caseTpl, { ...HEAD, pasos: 'Abrir | Abre', escenarios_bdd: 'Feature: X\nScenario: Y\nGiven a\nWhen b\nThen c' });
  assert.deepEqual(adf.content[0].content.map(n => n.text), ['Objetivo: ', 'Validar pago con puntos']);
  assert.equal(adf.content.find(n => n.type === 'codeBlock')?.attrs?.language, 'gherkin');
  const table = adf.content.find(n => n.type === 'table');
  assert.ok(table);
  assert.equal(table.content.length, 2);
  assert.equal(table.content[1].content[2].content[0].content[0].text, 'Abre');
  const story = sectionsToAdf(storyTpl, { como: 'a', quiero: 'b', para: 'c', criterios: 'Dado x\nCuando y\nEntonces z\n| a |' });
  const g = story.content.filter(n => n.type === 'paragraph' && n.content?.[0]?.marks?.[0]?.type === 'strong');
  assert.equal(g.length, 3);
});

test('bugDraftOf numbers the steps for the Reportar bug form', () => {
  const d = bugDraftOf({ actual: 'Falla', esperado: 'Pasa', precondicion: 'P', pasos: 'Abrir\n2. Pagar' });
  assert.equal(d.steps, '1. Abrir\n2. Pagar');
  assert.equal(d.expected, 'Pasa');
});

test('templateForAgent lists the exact ids and formats', () => {
  const t = templateForAgent('case', caseTpl);
  assert.deepEqual(t.sections.map(x => x.id), ['objetivo', 'rol', 'nivel', 'tipo_prueba', 'tipo_ejecucion', 'insumos', 'escenarios_bdd', 'pasos', 'tabla_datos', 'etiquetas', 'trazabilidad']);
  assert.match(t.sections[7].format, /acción \| resultado esperado/);
  assert.match(t.sections[6].format, /Examples/);
  assert.deepEqual(t.atLeastOneOf, [['escenarios_bdd', 'pasos']]);
});

test('tables: header + rows, same width, markdown separators skipped, real ADF table', () => {
  assert.deepEqual(tableRows('| Medio | Resultado_Esperado |\n|---|---|\n| Débito | Aprobado |'), [['Medio', 'Resultado_Esperado'], ['Débito', 'Aprobado']]);
  const ok = validateSections(caseTpl, { ...HEAD, pasos: 'Pagar | Aprobado', tabla_datos: '| Medio | Monto | Resultado_Esperado |\n| Débito | 10 | Aprobado |\n| Efectivo | 0 | Rechazado |\n| Puntos | 5 | Aprobado |' });
  assert.equal(ok.ok, true, ok.errors.join(' '));
  const bad = validateSections(caseTpl, { ...HEAD, pasos: 'Pagar | Aprobado', tabla_datos: '| Medio | Monto |\n| Débito |' });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(' '), /2 columnas como el encabezado|columnas/);
  const adf = sectionsToAdf(caseTpl, ok.sections);
  const tables = adf.content.filter(n => n.type === 'table');
  assert.equal(tables.length, 2); // steps + data table
  assert.equal(tables[1].content[0].content[2].content[0].content[0].text, 'Resultado_Esperado');
  assert.equal(tables[1].content.length, 4);
});
