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
