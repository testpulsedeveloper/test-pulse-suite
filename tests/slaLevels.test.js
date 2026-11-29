/**
 * @file slaLevels.test.js
 * @description Configurable SLA levels per project severity (v4.52.0). Made-up data only.
 * Run with: node --test tests/slaLevels.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { slaLevelsOf, groupKeyOf, mttrBySeverity } from '../static/hello-world/src/utils/qaKpis.js';

const config = { slaLevels: [
  { id: 's1', label: 'Sev 1', severities: ['Bloqueante', 'Crítico'], targetHours: 8 },
  { id: 's2', label: 'Sev 2', severities: ['Mayor'], targetHours: 24 },
  { id: 's3', label: 'Sev 3', severities: ['Menor', 'Cosmético'], targetHours: 100 }
] };

test('without custom levels the three default groups (and slaTargets) are used', () => {
  const g = slaLevelsOf({ slaTargets: { critical: 12 } });
  assert.deepEqual(g.map(x => x.key), ['critical', 'high', 'medium', 'none']);
  assert.equal(g[0].targetHours, 12);
  assert.equal(groupKeyOf('Crítico', g), 'critical');
});

test('custom levels match the project severities exactly, ignoring case and accents', () => {
  const g = slaLevelsOf(config);
  assert.deepEqual(g.map(x => x.key), ['s1', 's2', 's3', 'none']);
  assert.equal(groupKeyOf('critico', g), 's1');
  assert.equal(groupKeyOf('MAYOR', g), 's2');
  assert.equal(groupKeyOf('cosmetico', g), 's3');
  assert.equal(groupKeyOf('Alta', g), 'none'); // not configured → no SLA
  assert.equal(groupKeyOf('', g), 'none');
  assert.equal(g[2].targetLabel, '≤ 10 días háb.');
});

test('MTTR and SLA compliance use the custom levels', () => {
  const g = slaLevelsOf(config);
  const r = mttrBySeverity([
    { severity: 'Bloqueante', isDone: true, hours: 6 },
    { severity: 'Crítico', isDone: true, hours: 10 },
    { severity: 'Mayor', isDone: false, hours: 30 },
    { severity: 'Rara', isDone: true, hours: 5 }
  ], g);
  const s1 = r.find(x => x.key === 's1');
  assert.equal(s1.closed, 2);
  assert.equal(s1.withinSla, 1);
  assert.equal(r.find(x => x.key === 's2').openOverdue, 1);
  assert.equal(r.find(x => x.key === 'none').closed, 1);
});
