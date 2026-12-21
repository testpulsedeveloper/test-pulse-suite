/**
 * @file qaKpis.test.js
 * @description v4.17.0: blocked-cases rate (limit 10 %, fuse 30 %) and MTTR per severity against
 * the SLA of the KPI proposal (24 h / 48 h / 5 business days, in business hours).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  blockedRate,
  severityGroup,
  mttrBySeverity,
  formatBusinessDuration,
  slaCompliance,
  firstPassYield
} from '../static/hello-world/src/utils/qaKpis.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('blockedRate applies the 10 % limit and the 30 % fuse', () => {
  assert.equal(blockedRate(0, 0).level, 'empty');
  assert.equal(blockedRate(9, 100).level, 'ok');
  assert.equal(blockedRate(10, 100).level, 'warning');
  assert.equal(blockedRate(29, 100).level, 'warning');
  assert.equal(blockedRate(30, 100).level, 'fuse');
  assert.equal(blockedRate(3, 4).pct, 75);
});

test('severityGroup understands Spanish, English and Jira priority names', () => {
  assert.equal(severityGroup('Bloqueante'), 'critical');
  assert.equal(severityGroup('Crítico'), 'critical');
  assert.equal(severityGroup('Highest'), 'critical');
  assert.equal(severityGroup('Mayor'), 'high');
  assert.equal(severityGroup('Alta'), 'high');
  assert.equal(severityGroup('High'), 'high');
  assert.equal(severityGroup('Medio'), 'medium');
  assert.equal(severityGroup('Menor'), 'medium');
  assert.equal(severityGroup('Low'), 'medium');
  assert.equal(severityGroup(''), 'none');
  assert.equal(severityGroup(undefined), 'none');
});

test('mttrBySeverity averages closed bugs and measures SLA compliance', () => {
  const groups = mttrBySeverity([
    { severity: 'Bloqueante', isDone: true, hours: 10 },
    { severity: 'Crítico', isDone: true, hours: 30 },   // outside 24 h
    { severity: 'Mayor', isDone: true, hours: 40 },     // inside 48 h
    { severity: 'Menor', isDone: true, hours: 60 },     // outside 5 business days (50 h)
    { severity: 'Bloqueante', isDone: true, hours: null }, // no measurable time → ignored
    { severity: '', isDone: true, hours: 5 }
  ]);
  const byKey = Object.fromEntries(groups.map(g => [g.key, g]));
  assert.equal(byKey.critical.closed, 2);
  assert.equal(byKey.critical.avgHours, 20);
  assert.equal(byKey.critical.withinSla, 1);
  assert.equal(byKey.critical.compliancePct, 50);
  assert.equal(byKey.critical.level, 'ok'); // mean of 20 h is within 24 h
  assert.equal(byKey.high.level, 'ok');
  assert.equal(byKey.medium.level, 'breach');
  assert.equal(byKey.none.level, 'neutral');
  assert.equal(byKey.none.compliancePct, null);
});

test('open bugs past their SLA mark the group as breached', () => {
  const groups = mttrBySeverity([
    { severity: 'Crítico', isDone: true, hours: 5 },
    { severity: 'Crítico', isDone: false, hours: 30 },
    { severity: 'Crítico', isDone: false, hours: 3 }
  ]);
  const critical = groups[0];
  assert.equal(critical.open, 2);
  assert.equal(critical.openOverdue, 1);
  assert.equal(critical.level, 'breach');
  assert.equal(mttrBySeverity([])[0].level, 'empty');
  assert.equal(mttrBySeverity(null).length, 4);
});

test('0 hours counts inside the SLA; open overdue bugs are apart from the percentage', () => {
  const groups = mttrBySeverity([
    { severity: 'Crítico', isDone: true, hours: 0 },     // closed with no business hour gone by
    { severity: 'Crítico', isDone: true, hours: 30 },    // closed late
    { severity: 'Crítico', isDone: false, hours: 40 },   // open, already past 24 h
    { severity: 'Crítico', isDone: false, hours: 2 }     // open, still in time: not decided yet
  ]);
  const c = groups[0];
  assert.equal(c.closed, 2);
  assert.equal(c.withinSla, 1);
  assert.equal(c.compliancePct, 50);
  assert.equal(c.openOverdue, 1);
  const total = slaCompliance(groups);
  assert.equal(total.pct, 50);
  assert.equal(total.openOverdue, 1);
  assert.equal(total.level, 'breach');
  const onlyOpen = slaCompliance(mttrBySeverity([{ severity: 'Crítico', isDone: false, hours: 30 }]));
  assert.equal(onlyOpen.pct, null);
  assert.equal(onlyOpen.level, 'breach');
});

test('formatBusinessDuration switches to business days at 10 hours', () => {
  assert.equal(formatBusinessDuration(null), '—');
  assert.equal(formatBusinessDuration(4.25), '4.3 h');
  assert.equal(formatBusinessDuration(25), '2.5 días háb.');
});

// ── v4.39.0: CU-3 % within SLA and CE-4 First Pass Yield ───────────────────────────────────

test('SLA compliance adds every severity with an SLA and flags overdue open defects', () => {
  const groups = [
    { targetHours: 24, withinSla: 9, closed: 10, openOverdue: 0 },
    { targetHours: 48, withinSla: 9, closed: 10, openOverdue: 0 },
    { targetHours: null, withinSla: 0, closed: 5, openOverdue: 0 }
  ];
  const ok = slaCompliance(groups);
  assert.equal(ok.closed, 20, 'groups without SLA are left out');
  assert.equal(ok.pct, 90);
  assert.equal(ok.level, 'ok');
  assert.equal(slaCompliance([{ ...groups[0], withinSla: 8 }]).level, 'breach', 'below 90 %');
  assert.equal(slaCompliance([{ ...groups[0], openOverdue: 1 }]).level, 'breach', 'an open defect past its SLA');
  assert.equal(slaCompliance([]).level, 'empty');
});

test('First Pass Yield uses the recorded first result and estimates older runs', () => {
  const runs = [
    { status: 'Passed', firstResult: 'Passed' },
    { status: 'Passed', firstResult: 'Failed' },           // failed first, fixed later
    { status: 'Passed', firstResult: null, linkedBugs: 0 }, // estimated: first pass
    { status: 'Passed', firstResult: null, linkedBugs: 2 }, // estimated: had bugs → not first pass
    { status: 'Failed', firstResult: null },
    { status: 'Not Run' }                                    // not executed: out of the KPI
  ];
  const kpi = firstPassYield(runs);
  assert.equal(kpi.executed, 5);
  assert.equal(kpi.firstPass, 2);
  assert.equal(kpi.estimated, 3);
  assert.equal(kpi.pct, 40);
  assert.equal(kpi.level, 'breach');
  assert.equal(firstPassYield([{ status: 'Passed', firstResult: 'Passed' }]).level, 'ok');
  assert.equal(firstPassYield([]).level, 'empty');
});

// v8.0.1: the classic KPI widget was removed; Calidad 5.0 (QualityView5) uses the same shared rules.
test('Calidad 5.0 takes MTTR, SLA compliance and First Pass Yield from the shared rules', () => {
  const view = fs.readFileSync(path.join(ROOT_DIR, 'static/hello-world/src/views/QualityView5.jsx'), 'utf8');
  assert.match(view, /import \{[^}]*mttrBySeverity[^}]*slaCompliance[^}]*firstPassYield[^}]*\} from '\.\.\/utils\/qaKpis'/);
  assert.ok(view.includes('slaCompliance(mttrPlan)'));
  assert.ok(view.includes('firstPassYield(firstPassRuns || [])'));
});
