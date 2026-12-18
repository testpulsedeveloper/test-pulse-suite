/** Extra filters of the defects list (assignee, severity, status). Made-up data only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { bugFilterOptions, filterBugRows, NO_ASSIGNEE } from '../static/hello-world/src/utils/bugListFilters.js';

const rows = [
  { key: 'QA-1', assignee: 'Ana Ejemplo', severity: 'Crítica', status: 'En progreso', isDone: false },
  { key: 'QA-2', assignee: 'Ana Ejemplo', severity: 'Critical', status: 'Abierto', isDone: false },
  { key: 'QA-3', assignee: '', severity: 'Menor', status: 'Abierto', isDone: false },
  { key: 'QA-4', assignee: 'Beto Prueba', severity: 'Bloqueante', status: 'Cerrado', isDone: true },
  { key: 'QA-5', assignee: 'Beto Prueba', severity: '', status: '', isDone: true }
];

test('options: severity merged by display name, in severity order; no severity and no assignee last; counts', () => {
  const o = bugFilterOptions(rows);
  assert.deepEqual(o.severity.map(s => s.value), ['Bloqueante', 'Crítico', 'Menor', 'Sin severidad']); // no severity last
  assert.equal(o.severity.find(s => s.value === 'Crítico').count, 2);
  assert.deepEqual(o.assignee.map(a => [a.value, a.count]), [['Ana Ejemplo', 2], ['Beto Prueba', 2], [NO_ASSIGNEE, 1]]);
  assert.equal(o.status.find(s => s.value === 'Abierto').count, 2);
  assert.equal(o.status.find(s => s.value === 'Cerrado').count, 2); // QA-5 has no status and is done
});

test('filters combine and keep order; empty filters return the same rows', () => {
  assert.equal(filterBugRows(rows), rows);
  assert.deepEqual(filterBugRows(rows, { severity: 'Crítico' }).map(r => r.key), ['QA-1', 'QA-2']);
  assert.deepEqual(filterBugRows(rows, { severity: 'Crítico', status: 'Abierto' }).map(r => r.key), ['QA-2']);
  assert.deepEqual(filterBugRows(rows, { assignee: NO_ASSIGNEE }).map(r => r.key), ['QA-3']);
  assert.deepEqual(filterBugRows(rows, { assignee: 'Beto Prueba', status: 'Cerrado' }).map(r => r.key), ['QA-4', 'QA-5']);
  assert.deepEqual(filterBugRows(rows, { assignee: 'Nadie' }), []);
});
