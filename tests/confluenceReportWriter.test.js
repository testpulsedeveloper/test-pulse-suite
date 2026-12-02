/**
 * @file confluenceReportWriter.test.js
 * @description AREX findings written into a Confluence findings report (v5.12.0): only the two
 * report tables change; manual rows, typed answers and closing statuses are kept. Made-up data.
 * Run with: node --test tests/confluenceReportWriter.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeReportStorage, arexReportId } from '../src/utils/confluenceReportWriter.js';
import { parseFindingsReport } from '../src/utils/confluenceFindingsParser.js';

const PAGE = '<h1>Reporte</h1><p>Documento analizado: BRD</p>'
  + '<table><tbody><tr><th>ID</th><th>Tipo de hallazgo</th><th>Descripción</th><th>Impacto</th></tr>'
  + '<tr><td>H-01</td><td>Ambigüedad</td><td>Manual</td><td>Alto</td></tr>'
  + '<tr><td>AX-02</td><td>Viejo</td><td>De una ronda anterior</td><td>Bajo</td></tr></tbody></table>'
  + '<h2>Estado de atención de hallazgos</h2>'
  + '<table><tbody><tr><th>ID</th><th>Estado</th><th>Respuesta funcional</th></tr>'
  + '<tr><td>H-01</td><td>Abierto</td><td>En revisión</td></tr>'
  + '<tr><td>AX-01</td><td>Aclarado</td><td>El PO respondió</td></tr></tbody></table>'
  + '<p>Firma del analista</p>';
const F = [
  { id: 'H-01', status: 'abierto', tipo: 'Regla faltante', impacto: 'Alto', area: 'PO', seccion: 'Reglas', evidencia: '(falta)', descripcion: 'Falta el monto mínimo', recomendacion: 'Definirlo' },
  { id: 'H-02', status: 'resuelto', tipo: 'Redacción', impacto: 'Bajo', area: 'PO', seccion: 'Alcance', evidencia: 'se podra', descripcion: 'Ortografía', recomendacion: 'Corregir' }
];

test('AREX ids never collide with the team ids', () => {
  assert.equal(arexReportId('H-7'), 'AX-07');
});

test('only the report tables change; manual rows, answers and closing statuses are kept', () => {
  const { value, detailFound, attentionFound } = mergeReportStorage(PAGE, F);
  assert.ok(detailFound && attentionFound);
  assert.match(value, /<h1>Reporte<\/h1>/);
  assert.match(value, /Firma del analista/);
  assert.match(value, /<td>H-01<\/td><td>Ambigüedad<\/td><td>Manual<\/td>/); // manual finding untouched
  assert.doesNotMatch(value, /De una ronda anterior/); // old AREX rows are replaced
  assert.match(value, /AX-01[\s\S]*Falta el monto mínimo/);
  assert.match(value, /<td><p>AX-01<\/p><\/td><td><p>Aclarado<\/p><\/td><td><p>El PO respondió<\/p><\/td>/); // team status + answer win
  assert.match(value, /<td><p>AX-02<\/p><\/td><td><p>Ajustado<\/p><\/td>/);
});

test('the updated page is still read by the Test Pulse report parser', () => {
  const parsed = parseFindingsReport(mergeReportStorage(PAGE, F).value);
  assert.equal(parsed.recognized, true);
  assert.equal(parsed.totals.total, 3); // H-01 manual + AX-01 + AX-02
  assert.equal(parsed.totals.open, 1);  // H-01 (AX-01 aclarado, AX-02 cerrado)
});

test('a page without report tables gets both tables at the end', () => {
  const { value, detailFound } = mergeReportStorage('<p>Borrador</p>', F);
  assert.equal(detailFound, false);
  assert.match(value, /^<p>Borrador<\/p><h2>Detalle de hallazgos<\/h2>/);
  assert.match(value, /Estado de atención de hallazgos/);
  assert.equal(parseFindingsReport(value).totals.total, 2);
});

import { newReportStorage, refreshReportHeader } from '../src/utils/confluenceReportWriter.js';

test('a new report page has the header and tables the report reader understands', () => {
  const body = newReportStorage({ docType: 'BRD', documentName: 'BRD Garantía', version: '7', initiative: 'Iniciativa de ejemplo', date: '01/12/2026', result: 'No apta' }, F);
  const parsed = parseFindingsReport(body);
  assert.equal(parsed.recognized, true);
  assert.equal(parsed.general.documentName, 'BRD Garantía');
  assert.equal(parsed.general.overallResult, 'No apta');
  assert.equal(parsed.totals.total, 2);
  const next = refreshReportHeader(body, { date: '05/12/2026', version: '9', result: 'Apta' });
  assert.match(next, /Fecha del análisis:<\/strong> 05\/12\/2026/);
  assert.equal(parseFindingsReport(next).general.overallResult, 'Apta');
});
