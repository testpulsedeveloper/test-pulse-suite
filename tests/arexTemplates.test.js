/**
 * @file arexTemplates.test.js
 * @description AREX 5.0 (v5.7.0): templates, validation of what the agent saves, and the Jira
 * description built from it. Made-up data only.
 * Run with: node --test tests/arexTemplates.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceKind, backlogGate, validateBacklogProposal, storageToText, validateCaseBatch, coverageChangeErrors, adfToAgentText, parseCurrentSections, lostContentErrors, tableRows, DEFAULT_AREX_TEMPLATES, templatesOf, sanitizeTemplate, validateSections, sectionsToAdf, bugDraftOf, templateForAgent } from '../src/utils/arexTemplates.js';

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

// A made-up case written like the team's real ones: "Label: value" lines + a Gherkin code block.
const P = (label, value) => ({ type: 'paragraph', content: [{ type: 'text', text: `${label}: `, marks: [{ type: 'strong' }] }, { type: 'text', text: value }] });
const GHERKIN = 'Feature: Devoluciones\n  Scenario Outline: Devolución con ticket\n    Given una venta con <Medio>\n    When se cancela\n    Then se reembolsa\n    Examples:\n      | Medio | Resultado_Esperado |\n      | Débito | Reembolso |\n      | Efectivo | Efectivo |';
const CASE_ADF = { type: 'doc', version: 1, content: [P('Objetivo', 'Validar devoluciones'), P('Rol / Usuario', 'Cajero'), P('Nivel de Prueba', 'Componente'), P('Insumos', 'Venta del día'), { type: 'codeBlock', attrs: { language: 'gherkin' }, content: [{ type: 'text', text: GHERKIN }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Nota suelta' }] }] };

test('the agent text keeps the Gherkin code block (it used to be dropped)', () => {
  const t = adfToAgentText(CASE_ADF);
  assert.match(t, /```gherkin\nFeature: Devoluciones/);
  assert.match(t, /\| Débito \| Reembolso \|/);
});

test('parseCurrentSections sorts the case into the template, always the same way', () => {
  const a = parseCurrentSections(caseTpl, CASE_ADF);
  const b = parseCurrentSections(caseTpl, CASE_ADF);
  assert.deepEqual(a, b);
  assert.equal(a.sections.objetivo, 'Validar devoluciones');
  assert.equal(a.sections.rol, 'Cajero');
  assert.equal(a.sections.insumos, 'Venta del día');
  assert.match(a.sections.escenarios_bdd, /Scenario Outline/);
  assert.equal(a.unsorted, 'Nota suelta');
});

test('a refinement that drops scenarios or Examples rows is rejected', () => {
  const before = parseCurrentSections(caseTpl, CASE_ADF).sections;
  const fewer = { ...before, escenarios_bdd: 'Feature: Devoluciones\nScenario Outline: Devolución\nGiven x\nWhen y\nThen z\nExamples:\n| Medio | Resultado_Esperado |\n| Débito | Reembolso |' };
  assert.match(lostContentErrors(caseTpl, before, fewer).join(' '), /fila/);
  const emptied = { ...before, insumos: '' };
  assert.match(lostContentErrors(caseTpl, before, emptied).join(' '), /Insumos/);
  const more = { ...before, escenarios_bdd: `${before.escenarios_bdd}\n      | Puntos | Puntos |` };
  assert.deepEqual(lostContentErrors(caseTpl, before, more), []);
});

test('refining keeps the coverage type: a happy path case cannot gain negative variants', () => {
  assert.match(coverageChangeErrors({ etiquetas: '@happy_path @regression' }, { etiquetas: '@happy_path @negative' }).join(' '), /@negative/);
  assert.deepEqual(coverageChangeErrors({ etiquetas: '@happy_path' }, { etiquetas: '@happy_path @smoke' }), []);
  assert.deepEqual(coverageChangeErrors({ objetivo: 'sin etiquetas' }, { etiquetas: '@negative' }), []);
});

const mkCase = (summary, coverage, extra = {}) => ({ summary, coverage, sections: { ...HEAD, pasos: 'Cobrar | Se aprueba', tabla_datos: '| Tarjeta | Resultado_Esperado |\n| Débito | Aprobada |\n| Crédito | Aprobada |', ...extra } });

test('a generated batch must cover happy, negative and edge, one coverage per case', () => {
  const ok = validateCaseBatch(caseTpl, JSON.stringify([mkCase('POS-TEND-PAGO Pago válido', 'happy'), mkCase('POS-TEND-PAGO Tarjeta bloqueada', 'negativo'), mkCase('POS-TEND-PAGO Monto máximo', 'borde')]));
  assert.equal(ok.ok, true, ok.errors.join(' | '));
  assert.deepEqual(ok.cases.map(c => c.coverage), ['happy', 'negative', 'edge']);
  assert.match(ok.cases[1].sections.etiquetas, /@negative/); // tag added by Test Pulse
  const missing = validateCaseBatch(caseTpl, [mkCase('Pago válido', 'happy')]);
  assert.match(missing.errors.join(' '), /Negativo y Borde/);
  const mixed = validateCaseBatch(caseTpl, [mkCase('Pago', 'happy', { etiquetas: '@happy_path @negative' }), mkCase('B', 'negative'), mkCase('C', 'edge')]);
  assert.match(mixed.errors.join(' '), /un solo tipo de cobertura/);
});

test('a generated batch rejects duplicates of existing cases and of itself', () => {
  const r = validateCaseBatch(caseTpl, [mkCase('Pago válido', 'happy'), mkCase('pago valido', 'negative'), mkCase('C', 'edge')], ['Otro caso']);
  assert.match(r.errors.join(' '), /ya existe/);
  const r2 = validateCaseBatch(caseTpl, [mkCase('Otro caso', 'happy'), mkCase('B', 'negative'), mkCase('C', 'edge')], ['Otro caso']);
  assert.equal(r2.ok, false);
});

const epicTpl = DEFAULT_AREX_TEMPLATES.epic;
const DOC = { kind: 'findings', status: 'delivered', sourceUrl: 'https://ejemplo.atlassian.net/wiki/spaces/X/pages/123/Doc', report: { totals: { total: 5, open: 0, openByImpact: {} } } };

test('sourceKind accepts Confluence and Google Drive links only', () => {
  assert.equal(sourceKind(DOC.sourceUrl), 'confluence');
  assert.equal(sourceKind('https://docs.google.com/document/d/abc/edit'), 'drive');
  assert.equal(sourceKind('https://example.com/doc.pdf'), null);
  assert.equal(sourceKind('http://docs.google.com/x'), null);
});

test('backlog gate: delivered review, source link, no open findings, not generated before', () => {
  assert.equal(backlogGate(DOC, null).ok, true);
  const open = backlogGate({ ...DOC, report: { totals: { open: 3, openByImpact: { 'Alto': 1, 'Medio': 2 } } } }, null);
  assert.equal(open.ok, false);
  assert.match(open.reasons.join(' '), /3 hallazgos abiertos \(1 crítico \/ alto\)/);
  assert.match(backlogGate({ ...DOC, sourceUrl: '' }, null).reasons.join(' '), /documento revisado/);
  assert.equal(backlogGate({ ...DOC, sourceUrl: '' }, null, true).ok, true); // uploaded file counts
  assert.match(backlogGate({ ...DOC, status: 'in_progress' }, null).reasons.join(' '), /Entregado/);
  assert.match(backlogGate(DOC, { status: 'created', keys: ['DEMO-1'] }).reasons.join(' '), /DEMO-1/);
});

const EPIC_SECTIONS = { resumen: 'r', valor: 'v', metricas: 'm', alcance: 'a', fuera_alcance: 'f', criterios: 'AC-01: x' };
const STORY_SECTIONS = { como: 'cajero', quiero: 'cobrar', para: 'vender', reglas: 'RN-01: Monto', criterios: 'Escenario 1. A\nDado x\nCuando y\nEntonces z' };

test('backlog proposal: an epic with stories, or one story, each following its template', () => {
  const ok = validateBacklogProposal({ epic: epicTpl, story: storyTpl }, JSON.stringify({ type: 'epic', epic: { summary: 'EP-01: Pagos', sections: EPIC_SECTIONS }, stories: [{ summary: 'Cobrar con puntos', sections: STORY_SECTIONS }] }));
  assert.equal(ok.ok, true, ok.errors.join(' | '));
  assert.equal(ok.proposal.stories.length, 1);
  const one = validateBacklogProposal({ epic: epicTpl, story: storyTpl }, { type: 'story', story: { summary: 'Ajustar ticket', sections: STORY_SECTIONS } });
  assert.equal(one.ok, true, one.errors.join(' | '));
  const bad = validateBacklogProposal({ epic: epicTpl, story: storyTpl }, { type: 'epic', epic: { summary: '', sections: {} }, stories: [] });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(' '), /Resumen Ejecutivo/);
  assert.equal(validateBacklogProposal({ epic: epicTpl, story: storyTpl }, { type: 'otro' }).ok, false);
});

test('storageToText turns a Confluence page body into readable text', () => {
  assert.equal(storageToText('<h1>Título</h1><p>Uno &amp; dos</p><ul><li>a</li></ul><table><tr><td>x</td><td>y</td></tr></table>'), 'Título\nUno & dos\n- a\nx | y |');
});

test('a document in construction marked Revisado can generate the backlog (v5.18.0)', () => {
  const doc = { kind: 'construction', docState: 'reviewed', sourceUrl: 'https://docs.google.com/document/d/x' };
  assert.equal(backlogGate(doc, null).ok, true);
  assert.match(backlogGate({ ...doc, docState: 'building' }, null).reasons.join(' '), /Revisado/);
  assert.equal(backlogGate({ ...doc, sourceUrl: '' }, null, true).ok, true);
});

import { validateStoryBatch } from '../src/utils/arexTemplates.js';
test('stories proposed for an epic follow the template and never duplicate its stories (v5.19.0)', () => {
  const S = { como: 'cajero', quiero: 'cobrar', para: 'vender', reglas: 'RN-01: x', criterios: 'Escenario 1. A\nDado x\nCuando y\nEntonces z' };
  const ok = validateStoryBatch(storyTpl, JSON.stringify([{ summary: 'Cobrar con puntos', sections: S }]), ['Consultar saldo']);
  assert.equal(ok.ok, true, ok.errors.join(' | '));
  const dup = validateStoryBatch(storyTpl, [{ summary: 'consultar saldo', sections: S }], ['Consultar saldo']);
  assert.match(dup.errors.join(' '), /ya tiene una historia/);
  assert.equal(validateStoryBatch(storyTpl, [], []).ok, false);
});
