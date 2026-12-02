/**
 * @file reportWorkspace.test.js
 * @description The findings report as a workspace (Test Pulse 6.0.0): reading findings with
 * their attention data, writing only what changed, new manual findings, closing lines, filling
 * the template and completing a minimal AREX report. Made-up data.
 * Run with: node --test tests/reportWorkspace.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readReportWorkspace, applyReportChanges, fillTemplate, completeWithTemplate, DEFAULT_TEMPLATE, executiveSummary } from '../src/utils/reportWorkspace.js';
import { parseFindingsReport } from '../src/utils/confluenceFindingsParser.js';
import { newReportStorage } from '../src/utils/confluenceReportWriter.js';

const PAGE = '<h1>1. Datos generales</h1><ul><li><p><strong>Documento analizado:</strong> BRD</p></li><li><p><strong>Resultado general:</strong> CON OBSERVACIONES</p></li></ul>'
  + '<h1>4. Resumen ejecutivo de hallazgos</h1><p>[Agregar un resumen breve]</p>'
  + '<h1>5. Detalle</h1><table><tbody><tr><th>ID</th><th>Tipo de hallazgo</th><th>Sección / referencia</th><th>Descripción del hallazgo</th><th>Impacto</th><th>Sugerencia de QA</th><th>Responsable de aclaración</th></tr>'
  + '<tr><td><p>H-001</p></td><td><p>Ambigüedad</p></td><td><p>2.1</p></td><td><p>No define el plazo</p></td><td><p>Alto</p></td><td><p>Indicar plazo</p></td><td><p>PO</p></td></tr>'
  + '<tr><td><p>AX-02</p></td><td><p>Vacío de información</p></td><td><p>User Journey</p></td><td><p>Falta el recorrido</p></td><td><p>Medio</p></td><td><p>Agregar pasos</p></td><td><p>Funcional</p></td></tr></tbody></table>'
  + '<h1>7. Preguntas abiertas para definición</h1><p>Ejemplo</p>'
  + '<h1>9. Estado de atención</h1><table><tbody><tr><th>ID</th><th>Estado</th><th>Respuesta funcional</th><th>Ajuste requerido en documento</th></tr>'
  + '<tr><td><p>H-001</p></td><td><p>Pendiente</p></td><td><p></p></td><td><p>Sí</p></td></tr></tbody></table>'
  + '<p>Nota del equipo que no se toca</p>';

test('reads findings with their attention data', () => {
  const ws = readReportWorkspace(PAGE);
  assert.equal(ws.recognized, true);
  assert.equal(ws.findings.length, 2);
  assert.equal(ws.findings[0].status, 'Pendiente');
  assert.equal(ws.findings[1].arex, true);
  assert.equal(ws.findings[1].inAttention, false);
  assert.equal(ws.general.documentType, 'BRD');
});

test('writes only the changed cells and adds missing attention rows', () => {
  const { value } = applyReportChanges(PAGE, { rows: [{ id: 'H-001', status: 'Aclarado', response: 'Son 5 días hábiles', adjust: 'No' }] });
  const ws = readReportWorkspace(value);
  assert.equal(ws.findings[0].status, 'Aclarado');
  assert.equal(ws.findings[0].response, 'Son 5 días hábiles');
  assert.equal(ws.findings[0].closed, true);
  assert.equal(ws.findings[1].inAttention, true);
  assert.match(value, /Nota del equipo que no se toca/);
  // The reader of phase 02 counts it closed.
  assert.equal(parseFindingsReport(value).totals.closed, 1);
});

test('"Ajustado" counts as attended for the phase 02 reader', () => {
  const { value } = applyReportChanges(PAGE, { rows: [{ id: 'H-001', status: 'Ajustado' }, { id: 'AX-02', status: 'Aclarado' }] });
  assert.equal(parseFindingsReport(value).totals.open, 0);
});

test('new manual findings get the next H-NNN id in both tables', () => {
  const { value, added } = applyReportChanges(PAGE, { add: [{ type: 'Sugerencia', section: '3', description: 'Agregar glosario', impact: 'Bajo', recommendation: 'Anexar glosario', owner: 'BA' }] });
  assert.deepEqual(added, ['H-002']);
  const f = readReportWorkspace(value).findings.find(x => x.id === 'H-002');
  assert.equal(f.status, 'Pendiente');
  assert.equal(f.inAttention, true);
});

test('summaries and closing lines', () => {
  const { value } = applyReportChanges(PAGE, { summaries: true, close: { conclusion: 'Puede continuar', nextAction: 'Emitir nueva versión', result: 'HALLAZGOS ATENDIDOS' } });
  assert.doesNotMatch(value, /Agregar un resumen breve/);
  assert.match(value, /Se identificaron 2 hallazgos/);
  // Section 7 had text written by the team ("Ejemplo"): it is kept, never overwritten.
  assert.match(value, /<p>Ejemplo<\/p>/);
  assert.doesNotMatch(value, /<strong>PO<\/strong>/);
  // Once Test Pulse wrote a section, later saves keep it up to date.
  const again = applyReportChanges(value, { rows: [{ id: 'H-001', status: 'Aclarado' }], summaries: true }).value;
  assert.match(again, /Queda 1 por atender/);
  const ws = readReportWorkspace(value);
  assert.equal(ws.conclusion, 'Puede continuar');
  assert.equal(ws.general.result, 'HALLAZGOS ATENDIDOS');
  assert.match(executiveSummary([]), /No se registraron/);
});

test('fills the template and removes example rows', () => {
  const tpl = DEFAULT_TEMPLATE.replace('</tr></tbody></table>', '</tr><tr><td><p>[H-001]</p></td><td><p>[Ambigüedad]</p></td></tr></tbody></table>');
  const html = fillTemplate(tpl, { documentType: 'ERF', documentName: 'ERF Ejemplo', analyst: 'Analista QA', sourceUrl: 'https://x.atlassian.net/wiki/spaces/A/pages/9/D' });
  const ws = readReportWorkspace(html);
  assert.equal(ws.general.documentType, 'ERF');
  assert.equal(ws.general.result, 'EN ANÁLISIS');
  assert.equal(ws.findings.length, 0);
  assert.doesNotMatch(html, /\[H-001\]/);
  assert.match(html, /Generado por Test Pulse/);
  assert.match(html, /href="https:\/\/x\.atlassian\.net/);
});

test('completes a minimal AREX report with the template, keeping its findings', () => {
  const minimal = newReportStorage({ docType: 'BRD', documentName: 'BRD Ejemplo', date: '01/12/2026', result: 'CON OBSERVACIONES' }, [{ id: 'H-01', tipo: 'Ambigüedad', impacto: 'Alto', descripcion: 'Plazo indefinido', recomendacion: 'Definir', area: 'PO', status: 'abierto' }]);
  assert.equal(readReportWorkspace(minimal).minimal, true);
  const full = completeWithTemplate(minimal, DEFAULT_TEMPLATE, {});
  const ws = readReportWorkspace(full);
  assert.equal(ws.minimal, false);
  assert.equal(ws.findings.length, 1);
  assert.equal(ws.findings[0].id, 'AX-01');
  assert.match(full, /Objetivo del reporte/);
  assert.equal(completeWithTemplate(PAGE, DEFAULT_TEMPLATE, {}), null);
});
