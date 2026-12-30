/**
 * v8.27.0 — a bug is reopened when it leaves Cerrada AND when a fix did not work (it leaves a
 * "fixed" status such as Resuelta back to work). Made-up issues.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBugChangelog } from '../src/utils/slaHelpers.js';

const issue = (status, moves) => ({
  fields: { created: '2026-12-01T09:00:00.000-0600', status: { name: status } },
  changelog: { histories: moves.map(([at, from, to]) => ({ created: at, items: [{ field: 'status', fromString: from, toString: to }] })) }
});

test('Resuelta → En curso (the fix did not work) is a reopening', () => {
  const m = analyzeBugChangelog(issue('En curso', [
    ['2026-12-02T10:00:00.000-0600', 'Nuevo', 'Resuelta'],
    ['2026-12-03T10:00:00.000-0600', 'Resuelta', 'En curso']
  ]));
  assert.equal(m.isReopened, true);
  assert.equal(m.reopenCount, 1);
});

test('Resuelta → En validación → Cerrada is NOT a reopening', () => {
  const m = analyzeBugChangelog(issue('Cerrada', [
    ['2026-12-02T10:00:00.000-0600', 'Nuevo', 'Resuelta'],
    ['2026-12-03T10:00:00.000-0600', 'Resuelta', 'En validación'],
    ['2026-12-04T10:00:00.000-0600', 'En validación', 'Cerrada']
  ]));
  assert.equal(m.isReopened, false);
  assert.equal(m.reopenCount, 0);
});

test('Resuelta → Reabierta counts once; Cerrada → En curso counts too', () => {
  const m = analyzeBugChangelog(issue('En curso', [
    ['2026-12-02T10:00:00.000-0600', 'Nuevo', 'Resuelta'],
    ['2026-12-03T10:00:00.000-0600', 'Resuelta', 'Reabierta'],
    ['2026-12-04T10:00:00.000-0600', 'Reabierta', 'Cerrada'],
    ['2026-12-05T10:00:00.000-0600', 'Cerrada', 'En curso']
  ]));
  assert.equal(m.reopenCount, 2);
});
