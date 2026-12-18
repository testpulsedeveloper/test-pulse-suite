/** Tests for static/hello-world/src/utils/repoColumns.js (v8.8.0). Made-up cases. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { availableColumns, visibleColumns, readColumnChoice, DEFAULT_COLUMN_IDS, REPO_COLUMNS, fieldText } from '../static/hello-world/src/utils/repoColumns.js';

const ctx = { config: {}, isAuto: () => false, reporterName: () => 'Persona Uno', folderPath: (tc) => (tc.folderId ? 'Pagos / Tarjeta' : ''), trace: (tc) => (tc.story ? { reqKey: 'DEMO-9', reqSummary: 'Historia inventada' } : {}) };
const cases = [
  { id: '1', rawFields: { status: { name: 'Listo' }, labels: ['@negative'], created: '2026-12-01T10:00:00.000-0600', customfield_10530: { value: 'SIT' } }, folderId: 'f1', story: true },
  { id: '2', rawFields: { status: { name: 'Borrador' } } }
];

test('only columns with data are offered (the defaults always are)', () => {
  const ids = availableColumns(cases, ctx).map(c => c.id);
  for (const id of ['type', 'priority', 'reporter', 'status', 'story', 'folder', 'coverage', 'testLevel', 'labels', 'created']) assert.ok(ids.includes(id), id);
  for (const id of ['epic', 'testType', 'assignee']) assert.ok(!ids.includes(id), id);
});

test('cell values', () => {
  const v = (id, tc = cases[0]) => REPO_COLUMNS.find(c => c.id === id).value(tc, ctx);
  assert.equal(v('coverage'), 'Negativo');
  assert.equal(v('testLevel'), 'SIT');
  assert.equal(v('story'), 'DEMO-9 · Historia inventada');
  assert.equal(v('created'), '1 dic 2026');
  assert.equal(v('folder', cases[1]), '');
  assert.equal(fieldText([{ value: 'A' }, { name: 'B' }]), 'A, B');
});

test('the stored choice: default when empty or broken, unknown ids dropped, hidden when no data here', () => {
  assert.deepEqual(readColumnChoice(null), DEFAULT_COLUMN_IDS);
  assert.deepEqual(readColumnChoice('{malo'), DEFAULT_COLUMN_IDS);
  assert.deepEqual(readColumnChoice(JSON.stringify(['status', 'inventada', 'type'])), ['type', 'status']);
  assert.deepEqual(readColumnChoice('[]'), []);
  const shown = visibleColumns(['type', 'epic', 'status'], availableColumns(cases, ctx)).map(c => c.id);
  assert.deepEqual(shown, ['type', 'status']);
});
