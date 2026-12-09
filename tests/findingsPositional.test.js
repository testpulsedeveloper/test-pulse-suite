/**
 * v7.1.1 — section 9 status for a finding whose section 5 "ID" is a label, not an ID.
 * Made-up data (shape of a real report: "Documento A / Documento B" in section 5, "H001" in 9).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFindingsReport } from '../src/utils/confluenceFindingsParser.js';
import { readReportWorkspace, applyReportChanges } from '../src/utils/reportWorkspace.js';

const row = (cells, tag = 'td') => `<tr>${cells.map(c => `<${tag}><p>${c}</p></${tag}>`).join('')}</tr>`;
const page = (detail, attention) => '<h1>5. Detalle de hallazgos</h1><table><tbody>'
  + row(['ID', 'Tipo de hallazgo', 'Sección / referencia', 'Descripción del hallazgo', 'Impacto', 'Sugerencia de QA', 'Responsable de aclaración'], 'th')
  + detail.map(d => row(d)).join('') + '</tbody></table>'
  + '<h1>9. Estado de atención de hallazgos</h1><table><tbody>'
  + row(['ID', 'Estado', 'Respuesta funcional', 'Ajuste requerido en documento'], 'th')
  + attention.map(a => row(a)).join('') + '</tbody></table>';

const LABEL_PAGE = page(
  [['Documento A / Documento B', 'Contradicción', 'Ubicación del botón', 'Los documentos no coinciden', 'Alto', 'Alinear', 'Persona Ficticia']],
  [['H001', 'Aclarado', 'Es configuración del cliente', 'Si']]
);

test('phase 02 reader pairs by position when the section 5 ID is a label', () => {
  const r = parseFindingsReport(LABEL_PAGE);
  assert.equal(r.statusSource, 'attention-table');
  assert.equal(r.totals.closed, 1);
  assert.equal(r.totals.open, 0);
  assert.deepEqual(r.totals.byStatus, { Aclarado: 1 });
});

test('workspace takes the section 9 row and its ID, and saving updates that row', () => {
  const ws = readReportWorkspace(LABEL_PAGE);
  assert.equal(ws.findings[0].id, 'H001');
  assert.equal(ws.findings[0].detailId, 'Documento A / Documento B');
  assert.equal(ws.findings[0].status, 'Aclarado');
  assert.equal(ws.findings[0].closed, true);
  const { value } = applyReportChanges(LABEL_PAGE, { rows: [{ id: 'H001', status: 'Ajustado' }] });
  assert.equal((value.match(/<tr>/g) || []).length, 4); // 2 headers + 1 + 1: no extra row added
  assert.equal(readReportWorkspace(value).findings[0].status, 'Ajustado');
});

test('position never steals the row of another finding', () => {
  // Section 9 lists H-002 first: it belongs to the second finding, so the first one stays open.
  const p = page(
    [['Etiqueta', 'Vacío', '1', 'x', 'Medio', 'y', 'z'], ['H-002', 'Ambigüedad', '2', 'x', 'Alto', 'y', 'z']],
    [['H-002', 'Aclarado', '', 'No']]
  );
  const r = parseFindingsReport(p);
  assert.deepEqual(r.findings.map(f => f.closed), [false, true]);
  const ws = readReportWorkspace(p);
  assert.deepEqual(ws.findings.map(f => f.status), ['Pendiente', 'Aclarado']);
});

// ── v7.1.2: AREX writing into the team template stored with HTML entities ──────────────────
import { mergeReportStorage, refreshReportHeader } from '../src/utils/confluenceReportWriter.js';
import { fillTemplate, DEFAULT_TEMPLATE } from '../src/utils/reportWorkspace.js';

// The team template as Confluence may store it: accents as entities ("Descripci&oacute;n").
const ENTITY_TEMPLATE = DEFAULT_TEMPLATE
  .replace(/ó/g, '&oacute;').replace(/á/g, '&aacute;').replace(/Á/g, '&Aacute;').replace(/é/g, '&eacute;');
const AREX = [
  { id: 'H-01', tipo: 'Incompleto', seccion: 'Flujo', descripcion: 'Falta el recorrido del usuario', evidencia: '(falta)', impacto: 'Alto', recomendacion: 'Agregar el recorrido', area: 'PO', status: 'nuevo' },
  { id: 'H-02', tipo: 'Ambigüedad', seccion: 'Reglas', descripcion: 'No define el plazo', evidencia: 'en tiempo oportuno', impacto: 'Medio', recomendacion: 'Indicar el plazo', area: 'Negocio', status: 'nuevo' }
];

test('AREX fills the description and the header labels of an entity-encoded template', () => {
  const filled = fillTemplate(ENTITY_TEMPLATE, { version: 'v3', area: 'QA', date: '01/02/2026' });
  const value = refreshReportHeader(mergeReportStorage(filled, AREX).value, { version: 'Ronda 1', date: '02/02/2026', result: 'EN ANÁLISIS' });
  const ws = readReportWorkspace(value);
  assert.equal(ws.findings[0].description, 'Falta el recorrido del usuario');
  assert.match(ws.findings[1].description, /^No define el plazo \(Evidencia/);
  assert.equal(ws.general.version, 'Ronda 1');
  assert.equal(ws.general.area, 'QA');
  assert.equal(ws.general.date, '02/02/2026');
});

test('sections 4 and 7 follow the findings and their section 9 status', () => {
  const merged = mergeReportStorage(fillTemplate(ENTITY_TEMPLATE, {}), AREX).value;
  const value = applyReportChanges(merged, { summaries: true }).value;
  assert.match(value, /Se identificaron 2 hallazgos/);
  assert.match(value, /Quedan 2 por atender, 1 de impacto crítico o alto/);
  assert.doesNotMatch(value, /todos los hallazgos están atendidos/);
  assert.match(value, /AX-01: Agregar el recorrido/);
  // A status the team wrote in section 9 by hand is respected by the next AREX round.
  const attended = applyReportChanges(value, { rows: [{ id: 'AX-01', status: 'Aclarado' }, { id: 'AX-02', status: 'Ajustado' }], summaries: true }).value;
  const again = applyReportChanges(mergeReportStorage(attended, AREX).value, { summaries: true }).value;
  assert.match(again, /Todos los hallazgos están atendidos/);
});
