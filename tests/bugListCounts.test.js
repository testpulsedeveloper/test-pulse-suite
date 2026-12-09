/**
 * Tests for the bug lists (v7.0.1): the severity shown and the "casos afectados" count.
 * All data is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { severityDisplay } from '../static/hello-world/src/utils/qaKpis.js';
import { runKeyOfExecution, runKeyOfLink } from '../static/hello-world/src/utils/affectedRuns.js';

test('a bug shows the severity it was reported with, never its SLA group', () => {
  assert.deepEqual(severityDisplay('Blocker'), { label: 'Bloqueante', rank: 1 });
  assert.deepEqual(severityDisplay('Bloqueante'), { label: 'Bloqueante', rank: 1 });
  assert.deepEqual(severityDisplay('Critical'), { label: 'Crítico', rank: 2 });
  assert.deepEqual(severityDisplay('CRÍTICO'), { label: 'Crítico', rank: 2 });
  assert.deepEqual(severityDisplay('Major'), { label: 'Mayor', rank: 3 });
  assert.deepEqual(severityDisplay('Medium'), { label: 'Medio', rank: 4 });
  assert.deepEqual(severityDisplay('Minor'), { label: 'Menor', rank: 5 });
  assert.deepEqual(severityDisplay('menor'), { label: 'Menor', rank: 5 });
  assert.deepEqual(severityDisplay('Trivial'), { label: 'Trivial', rank: 6 });
});

test('unknown and empty severities are shown as they are', () => {
  assert.deepEqual(severityDisplay('Cosmético'), { label: 'Cosmético', rank: 0 });
  assert.equal(severityDisplay('').label, 'Sin severidad');
  assert.equal(severityDisplay('Sin definir').label, 'Sin severidad');
  assert.equal(severityDisplay(null).label, 'Sin severidad');
});

test('only links to a Test Run are affected cases', () => {
  assert.equal(runKeyOfLink({ kind: 'run', id: '20001', key: 'DEMO-501' }), 'run:20001');
  assert.equal(runKeyOfLink({ kind: 'cycle', id: '20002', key: 'DEMO-400' }), null);
  assert.equal(runKeyOfLink({ kind: 'case', id: '20003', key: 'DEMO-10' }), null);
  assert.equal(runKeyOfLink({ kind: 'plan', id: '20004' }), null);
  assert.equal(runKeyOfLink(null), null);
});

test('the same run from the execution and from the bug link counts once', () => {
  const cycle = { id: '20002', key: 'DEMO-400' };
  const ex = { id: '20003', testRunId: '20001' };
  const affected = new Map();
  affected.set(runKeyOfExecution(cycle, ex), {});
  // The bug is linked to the run AND to the cycle: still one affected case.
  [{ kind: 'run', id: '20001' }, { kind: 'cycle', id: '20002' }].forEach((link) => {
    const k = runKeyOfLink(link);
    if (k && !affected.has(k)) affected.set(k, {});
  });
  assert.equal(affected.size, 1);
});

test('an execution without a run id is still one per case and cycle', () => {
  assert.equal(runKeyOfExecution({ id: 'c1' }, { id: 't1' }), 'exec:c1:t1');
  assert.notEqual(runKeyOfExecution({ id: 'c1' }, { id: 't1' }), runKeyOfExecution({ id: 'c2' }, { id: 't1' }));
});
