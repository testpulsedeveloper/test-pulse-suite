/** Executive report: a release position only once UAT is under way. Made-up data only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { hasUatUnderWay, reportVerdict } from '../static/hello-world/src/utils/reportVerdict.js';

const run = (status) => [{ status }];
const base = { successRate: '95.0', evaluated: 10, total: 10, failed: 0, notRun: 0, openBugs: 0, openBlockers: 0 };
const all = (r) => `${r.verdict} ${r.closing} ${r.finalStep}`;

test('UAT is read from the cycle name and needs executed cases', () => {
  for (const summary of ['UAT', 'Ciclo uat 2', 'UAT2 Ventas', 'E2E_UAT_1', 'SIT/UAT']) {
    assert.equal(hasUatUnderWay([{ summary, execution: run('Passed') }]), true, summary);
  }
  assert.equal(hasUatUnderWay([{ summary: 'Zona Ecuatorial', execution: run('Passed') }]), false);
  assert.equal(hasUatUnderWay([{ summary: 'SIT 1', execution: run('Passed') }, { summary: 'UAT', execution: run('To Do') }]), false);
  assert.equal(hasUatUnderWay([{ summary: 'UAT' }]), false);
  assert.equal(hasUatUnderWay(null), false);
});

test('before UAT no text mentions a release, whatever the figures', () => {
  for (const successRate of ['95.0', '80.0', '20.0']) for (const openBugs of [0, 3]) for (const openBlockers of [0, 1, 2]) for (const notRun of [0, 4]) {
    if (openBlockers > openBugs) continue;
    const text = all(reportVerdict({ ...base, uat: false, successRate, openBugs, openBlockers, notRun }));
    assert.doesNotMatch(text, /liber|producci|aprobad|favorable|recomendable/i);
  }
  assert.match(reportVerdict({ ...base, uat: false, openBugs: 3, openBlockers: 2 }).verdict, /3 defectos abiertos<\/strong>, de ellos 2 bloqueantes/);
});

test('in UAT the position follows the figures', () => {
  const v = (p) => reportVerdict({ ...base, uat: true, ...p }).verdict;
  assert.match(v({}), /Favorable para liberar/);
  assert.match(v({ notRun: 4, evaluated: 6 }), /Favorable hasta ahora.*4 casos por ejecutar/);
  assert.match(v({ openBugs: 2, openBlockers: 1 }), /No recomendable liberar.*1 defecto bloqueante abierto</);
  assert.match(v({ successRate: '80.0', openBugs: 2 }), /Con observaciones/);
  assert.match(v({ successRate: '50.0', openBugs: 2, failed: 5 }), /No recomendable liberar.*5 casos fallidos/);
});
