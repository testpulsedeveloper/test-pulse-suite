/** v8.20.0 — findings closed by the team in section 9 count as attended in the AREX rounds. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTeamAttention, openFindingsOf, mergeRound } from '../src/utils/arexKnowledge.js';
import { readReportWorkspace } from '../src/utils/reportWorkspace.js';

const f = (id, status = 'abierto', extra = {}) => ({ id, status, tipo: 'Ambigüedad', evidencia: `texto ${id}`, impacto: 'Medio', area: 'PO', ...extra });

test('section 9 statuses mark AREX findings attended (and reopen them)', () => {
  const findings = [f('H-01'), f('H-02'), f('H-03', 'resuelto')];
  const r = applyTeamAttention(findings, [{ id: 'AX-01', closed: true }, { id: 'AX-02', closed: false }, { id: 'H-09', closed: true }]);
  assert.equal(r.changed, true);
  assert.deepEqual(r.findings.map(x => Boolean(x.attended)), [true, false, false]);
  assert.equal(openFindingsOf(r.findings).length, 1);
  const back = applyTeamAttention(r.findings, [{ id: 'AX-01', closed: false }]);
  assert.equal(back.findings[0].attended, false);
  assert.equal(applyTeamAttention(back.findings, [{ id: 'AX-01', closed: false }]).changed, false);
});

test('an attended finding stays attended in the next round and does not count as open', () => {
  const prev = [f('H-01', 'abierto', { attended: true }), f('H-02')];
  const m = mergeRound(prev, [{ tipo: 'Ambigüedad', evidencia: 'texto H-01', impacto: 'Medio' }, { tipo: 'Ambigüedad', evidencia: 'texto H-02', impacto: 'Medio' }], 2);
  assert.equal(m.findings.find(x => x.id === 'H-01').attended, true);
  assert.equal(openFindingsOf(m.findings).length, 1);
  assert.equal(m.maturity, 95);
});

test('only section 9 is read for the status (not an Estado column of the detail table)', () => {
  const row = (cells, tag = 'td') => `<tr>${cells.map(c => `<${tag}><p>${c}</p></${tag}>`).join('')}</tr>`;
  const page = `<h2>5. Detalle de hallazgos</h2><table><tbody>${row(['ID', 'Tipo de hallazgo', 'Descripción', 'Impacto', 'Estado'], 'th')}${row(['AX-01', 'Ambigüedad', 'x', 'Medio', 'Cerrado'])}${row(['AX-02', 'Vacío', 'y', 'Alto', 'Cerrado'])}</tbody></table>
  <h2>9. Estado de atención de hallazgos</h2><table><tbody>${row(['ID', 'Estado', 'Respuesta funcional', 'Ajuste requerido en documento'], 'th')}${row(['AX-01', 'Aclarado', 'ok', 'No'])}</tbody></table>`;
  const ws = readReportWorkspace(page);
  assert.deepEqual(ws.findings.map(x => [x.id, x.closed, x.inAttention]), [['AX-01', true, true], ['AX-02', false, false]]);
});
