/** Traffic light of the executive report. Made-up cycles only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { executiveSemaforo } from '../static/hello-world/src/utils/executiveSemaforo.js';

const runs = (st) => st.map((s, i) => ({ key: `X-${i}`, status: s }));
// Mon 2026-12-07 .. Fri 2026-12-18 = 10 working days; "now" = Mon 2026-12-14 → 5 elapsed (half).
const sched = { startDate: '2026-12-07', endDate: '2026-12-18', excludeWeekends: true };
const now = new Date(2026, 11, 14);

test('per cycle and overall (the worst open cycle)', () => {
  const r = executiveSemaforo([
    { summary: 'Adelantado', schedule: sched, execution: runs(['Passed', 'Passed', 'Passed', 'Passed', 'Passed', 'Passed', 'To Do', 'To Do', 'To Do', 'To Do']) },
    { summary: 'Atrasado', schedule: sched, execution: runs(['Passed', 'To Do', 'To Do', 'To Do', 'To Do', 'To Do', 'To Do', 'To Do', 'To Do', 'To Do']) },
    { summary: 'Sin fechas', schedule: {}, execution: runs(['Passed']) },
    { summary: 'Cerrado', closure: { reason: 'done' }, schedule: sched, execution: runs(['To Do']) }
  ], now);
  assert.deepEqual(r.rows.map(x => [x.name, x.key]), [['Adelantado', 'ok'], ['Atrasado', 'late'], ['Sin fechas', 'none'], ['Cerrado', 'closed']]);
  assert.match(r.rows[0].label, /^A TIEMPO/);
  assert.deepEqual(r.overall, { key: 'late', text: 'Retrasado' });
});

test('risk band, duplicates, and empty scope', () => {
  // 4 of 10 executed at half time: holgura −1 d → EN RIESGO (default riskDays 2).
  const r = executiveSemaforo([{ summary: 'C', schedule: sched, execution: runs(['Passed', 'Passed', 'Passed', 'Passed', 'To Do', 'To Do', 'To Do', 'To Do', 'To Do', 'To Do']).concat([{ key: 'X-0', status: 'Passed' }]) }], now);
  assert.equal(r.rows[0].key, 'risk');
  assert.deepEqual(r.overall, { key: 'risk', text: 'En riesgo' });
  assert.deepEqual(executiveSemaforo([], now).overall, { key: 'none', text: 'Sin datos' });
});
