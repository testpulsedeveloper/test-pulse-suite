/**
 * @file cycleClosure.test.js
 * @description Tests for closing a Test Cycle with a reason and carrying over its pending
 * cases (Test Pulse 5.0, v4.50.0). Made-up data only.
 * Run with: node --test tests/cycleClosure.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { closureOf, isCycleClosed, pendingCount, closureSuggestion, carryOverCases, pendingBreakdown, DEFAULT_CARRY } from '../static/hello-world/src/utils/cycleClosure.js';
import { buildClosure, mergeClosure } from '../src/utils/cycleClosure.js';
import { isCycleDone } from '../static/hello-world/src/utils/homeSummary.js';

const now = new Date(2026, 10, 28, 12);
const cyc = (id, extra = {}) => ({ id, planId: '9', executionMeta: { total: 10, passed: 6 }, rawFields: { created: '2026-11-01T10:00:00Z' }, schedule: { startDate: '2026-11-01', endDate: '2026-11-20' }, ...extra });

test('closureOf reads the closure from the cycle or its schedule and ignores unknown reasons', () => {
  assert.equal(closureOf({}), null);
  assert.equal(closureOf({ closure: { reason: 'timeout' } }).reason, 'timeout');
  assert.equal(closureOf({ schedule: { closure: { reason: 'completed' } } }).reason, 'completed');
  assert.equal(closureOf({ closure: { reason: 'whatever' } }), null);
  assert.equal(isCycleClosed({ closure: { reason: 'not_released' } }), true);
});

test('a closed cycle no longer counts as active in Inicio', () => {
  assert.equal(isCycleDone({ status: 'In Progress' }), false);
  assert.equal(isCycleDone({ status: 'In Progress', closure: { reason: 'timeout' } }), true);
});

test('pending = everything that is not Passed', () => {
  assert.equal(pendingCount(cyc('1')), 4);
  assert.equal(pendingCount({ testCount: 5 }), 5);
});

test('suggests closing an overdue cycle with pending cases', () => {
  const s = closureSuggestion(cyc('1'), [cyc('1')], now);
  assert.equal(s.overdue, true);
  assert.equal(s.pending, 4);
  assert.equal(s.newer, null);
});

test('does not suggest anything for a cycle still within its dates or already closed', () => {
  assert.equal(closureSuggestion(cyc('1', { schedule: { endDate: '2026-12-05' } }), [], now).overdue, false);
  assert.equal(closureSuggestion(cyc('1', { closure: { reason: 'timeout' } }), [], now).overdue, false);
});

test('detects a newer open cycle of the same plan, never one of another plan or a closed one', () => {
  const old = cyc('1');
  const newer = cyc('2', { rawFields: { created: '2026-11-21T10:00:00Z' }, schedule: { startDate: '2026-11-23', endDate: '2026-12-04' } });
  const otherPlan = cyc('3', { planId: '8', rawFields: { created: '2026-11-25T10:00:00Z' } });
  const closedNewer = cyc('4', { rawFields: { created: '2026-11-26T10:00:00Z' }, closure: { reason: 'completed' } });
  const s = closureSuggestion(old, [old, newer, otherPlan, closedNewer], now);
  assert.equal(s.newer.id, '2');
  // The newer cycle itself gets no "newer" suggestion.
  assert.equal(closureSuggestion(newer, [old, newer], now).newer, null);
});

test('no "newer" suggestion when nothing is pending', () => {
  const done = cyc('1', { executionMeta: { total: 10, passed: 10 } });
  const newer = cyc('2', { rawFields: { created: '2026-11-21T10:00:00Z' } });
  assert.equal(closureSuggestion(done, [done, newer], now).newer, null);
});

test('carryOverCases keeps only the chosen statuses, without duplicates or Passed', () => {
  const tests = [
    { id: '1', testCaseKey: 'DEMO-1', summary: '[Test Run] Uno', status: 'Passed' },
    { id: '2', testCaseKey: 'DEMO-2', summary: 'Dos', status: 'Failed' },
    { id: '3', testCaseKey: 'DEMO-3', summary: 'Tres', status: 'Blocked' },
    { id: '4', testCaseKey: 'DEMO-4', summary: 'Cuatro', status: 'Not Run' },
    { id: '5', testCaseKey: 'DEMO-5', summary: 'Cinco', status: 'In Progress' },
    { id: '4', testCaseKey: 'DEMO-4', summary: 'Cuatro', status: 'Not Run' }
  ];
  assert.deepEqual(carryOverCases(tests, DEFAULT_CARRY).map(t => t.key), ['DEMO-2', 'DEMO-3', 'DEMO-4', 'DEMO-5']);
  assert.deepEqual(carryOverCases(tests, { notRun: true, failed: false, blocked: false }).map(t => t.key), ['DEMO-4', 'DEMO-5']);
  const withTc = carryOverCases(tests, DEFAULT_CARRY, (k) => (k === 'DEMO-2' ? { folderId: 'f1', executionType: 'Automatizado' } : null));
  assert.equal(withTc[0].folderId, 'f1');
  assert.equal(pendingBreakdown(tests).notRun, 2);
  assert.equal(pendingBreakdown(tests).passed, 1);
});

test('buildClosure validates the reason, caps texts and takes the user from the context', () => {
  assert.throws(() => buildClosure({ reason: 'x' }, 'u1'));
  const c = buildClosure({ reason: 'not_released', comment: 'a'.repeat(2000), carried: '12', closedBy: 'someone-else' }, 'u1', new Date('2026-11-28T10:00:00Z'));
  assert.equal(c.reason, 'not_released');
  assert.equal(c.comment.length, 1000);
  assert.equal(c.carried, 12);
  assert.equal(c.closedBy, 'u1');
  assert.equal(c.closedAt, '2026-11-28T10:00:00.000Z');
});

test('mergeClosure keeps the stored closure unless the client sends one explicitly', () => {
  const existing = { closure: { reason: 'timeout' } };
  assert.equal(mergeClosure({ startDate: 'x' }, existing).reason, 'timeout');
  assert.equal(mergeClosure({ closure: null }, existing), null);
  assert.equal(mergeClosure({}, {}), null);
});
