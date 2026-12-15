/**
 * @file envIncidents.test.js
 * @description Environment incidents kept apart from defects (v5.3.0). Made-up data only.
 * Run with: node --test tests/envIncidents.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIncident, addIncident, incidentsOfCycles, MAX_INCIDENTS, incidentsKey, removeIncident } from '../src/utils/envIncidents.js';

test('an incident stores ids only and validates the issue key', () => {
  const i = buildIncident({ key: 'cuq-12', cycleId: '19769', env: 'QA', component: 'Autorizador' }, 'acc-1', new Date('2026-11-29T10:00:00Z'));
  assert.equal(i.key, 'CUQ-12');
  assert.equal(i.cycleId, '19769');
  assert.equal(i.createdBy, 'acc-1');
  assert.throws(() => buildIncident({ key: 'no es clave' }, 'a'));
  assert.equal(buildIncident({ key: 'A-1', cycleId: 'x' }, 'a').cycleId, '');
  assert.equal(incidentsKey('10001'), 'tp5-env-incidents:10001');
});

test('the list keeps one record per key, newest first, capped', () => {
  let list = [];
  list = addIncident(list, { key: 'A-1', cycleId: '1' });
  list = addIncident(list, { key: 'A-2', cycleId: '2' });
  list = addIncident(list, { key: 'A-1', cycleId: '1', env: 'UAT' });
  assert.deepEqual(list.map(i => i.key), ['A-1', 'A-2']);
  assert.equal(list[0].env, 'UAT');
  const many = Array.from({ length: MAX_INCIDENTS + 5 }, (_, n) => ({ key: `B-${n}` })).reduce(addIncident, []);
  assert.equal(many.length, MAX_INCIDENTS);
  assert.deepEqual(incidentsOfCycles(list, ['2']).map(i => i.key), ['A-2']);
  assert.equal(incidentsOfCycles(list, []).length, 2);
});

test('an incident reported by mistake goes back to being a defect (v6.3.2)', () => {
  const list = [{ key: 'ABC-2' }, { key: 'ABC-1' }];
  assert.deepEqual(removeIncident(list, 'abc-2').map(i => i.key), ['ABC-1']);
  assert.deepEqual(removeIncident(list, 'ABC-9').map(i => i.key), ['ABC-2', 'ABC-1']);
  assert.deepEqual(removeIncident(null, 'ABC-1'), []);
});

test('v8.0.3: the defects list names the incidents it leaves out, and the case form shows the title advice', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (f) => readFileSync(new URL(`../static/hello-world/src/${f}`, import.meta.url), 'utf8');
  const quality = read('views/QualityView5.jsx');
  // Same source and same keys for what is counted and what is announced: the two always add up.
  assert.match(quality, /const cycleBugs = useMemo\(\(\) => \(cycleBugsAll \|\| \[\]\)\.filter\(b => !incidentKeys\.has\(b\.key\)\)/);
  assert.match(quality, /const excludedBugs = useMemo\(\(\) => \(cycleBugsAll \|\| \[\]\)\.filter\(b => incidentKeys\.has\(b\.key\)\)/);
  assert.match(quality, /incidente de ambiente no se cuenta aquí/);
  assert.match(read('components/TestCaseEditor.jsx'), /!advice\.ok && <div className="tp5-warnbar"/);
});
