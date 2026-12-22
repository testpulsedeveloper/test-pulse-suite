/** Columns of Calidad › Defectos: choice, order and sorting (made-up data). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readBugColumnChoice, DEFAULT_BUG_COLUMN_IDS, toggleBugColumn, moveBugColumn, moveBugColumnTo, sortBugRows, nextBugSort, bugColumnById } from '../static/hello-world/src/utils/bugColumns.js';

test('stored choice keeps its order and drops unknown ids', () => {
  assert.deepEqual(readBugColumnChoice(null), DEFAULT_BUG_COLUMN_IDS);
  assert.deepEqual(readBugColumnChoice('{bad'), DEFAULT_BUG_COLUMN_IDS);
  assert.deepEqual(readBugColumnChoice(JSON.stringify(['environment', 'nada', 'severity', 'environment'])), ['environment', 'severity']);
  assert.deepEqual(readBugColumnChoice('[]'), []);
});

test('toggle and move', () => {
  assert.deepEqual(toggleBugColumn(['severity'], 'reporter', true), ['severity', 'reporter']);
  assert.deepEqual(toggleBugColumn(['severity', 'reporter'], 'severity', false), ['reporter']);
  assert.deepEqual(toggleBugColumn(['severity'], 'nada', true), ['severity']);
  assert.deepEqual(moveBugColumn(['a', 'b', 'c'], 'c', -1), ['a', 'c', 'b']);
  assert.deepEqual(moveBugColumn(['a', 'b'], 'a', -1), ['a', 'b']);
});

const rows = [
  { key: 'DEMO-10', summary: 'b', created: '2026-12-03T10:00:00.000-0600', environment: 'QA', cycles: new Set(['Ciclo uno']) },
  { key: 'DEMO-9', summary: 'a', created: '2026-11-01T10:00:00.000-0600', environment: '', cycles: new Set(['Ciclo dos']) },
  { key: 'DEMO-100', summary: 'c', created: '2026-12-10T10:00:00.000-0600', environment: 'Dev', cycles: new Set(['Sin vincular']) }
];

test('sorting: dates, keys by number, empty values last, plan from the cycle', () => {
  assert.deepEqual(sortBugRows(rows, { id: 'created', dir: 'asc' }).map(r => r.key), ['DEMO-9', 'DEMO-10', 'DEMO-100']);
  assert.deepEqual(sortBugRows(rows, { id: 'key', dir: 'desc' }).map(r => r.key), ['DEMO-100', 'DEMO-10', 'DEMO-9']);
  assert.deepEqual(sortBugRows(rows, { id: 'environment', dir: 'desc' }).map(r => r.key), ['DEMO-10', 'DEMO-100', 'DEMO-9']);
  assert.equal(sortBugRows(rows, null), rows);
  const ctx = { planOfCycleName: (n) => ({ 'Ciclo uno': 'Plan demo', 'Ciclo dos': 'Plan dos' }[n] || '') };
  assert.equal(bugColumnById('plan').text(rows[0], ctx), 'Plan demo');
  assert.equal(bugColumnById('cycle').text(rows[2], ctx), '');
  assert.equal(bugColumnById('created').text(rows[0]), '3 dic 2026');
});

test('header clicks cycle asc → desc → none', () => {
  assert.deepEqual(nextBugSort(null, 'created'), { id: 'created', dir: 'asc' });
  assert.deepEqual(nextBugSort({ id: 'created', dir: 'asc' }, 'created'), { id: 'created', dir: 'desc' });
  assert.equal(nextBugSort({ id: 'created', dir: 'desc' }, 'created'), null);
});

test('cycle and plan columns show the origin cycle, not every matched cycle', () => {
  const ctx = { planOfCycleName: (n) => ({ 'Ciclo uno': 'Plan demo', 'Ciclo dos': 'Plan dos' }[n] || '') };
  const b = { key: 'DEMO-5', cycles: new Set(['Ciclo uno', 'Ciclo dos']), originCycle: 'Ciclo dos' };
  assert.equal(bugColumnById('cycle').text(b), 'Ciclo dos');
  assert.equal(bugColumnById('plan').text(b, ctx), 'Plan dos');
  assert.equal(bugColumnById('cycle').text({ ...b, originCycle: '' }), 'Ciclo uno, Ciclo dos');
});

test('age column shows business time', async () => {
  const { ageText } = await import('../static/hello-world/src/utils/bugColumns.js');
  assert.equal(ageText({ ageHours: 4.5, ageDays: 0 }), '4.5 h hábiles');
  assert.equal(ageText({ ageHours: 12, ageDays: 1 }), '1 d hábil');
  assert.equal(ageText({ ageHours: 34, ageDays: 3 }), '3 d hábiles');
  assert.equal(ageText({ ageDays: 5 }), '5 días');
});

test('v8.24.0: drag and drop puts the dragged column in the place of the target', () => {
  assert.deepEqual(moveBugColumnTo(['a', 'b', 'c', 'd'], 'd', 'b'), ['a', 'd', 'b', 'c']);
  assert.deepEqual(moveBugColumnTo(['a', 'b', 'c', 'd'], 'a', 'c'), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveBugColumnTo(['a', 'b'], 'a', 'a'), ['a', 'b']);
  assert.deepEqual(moveBugColumnTo(['a', 'b'], 'x', 'a'), ['a', 'b']);
});
