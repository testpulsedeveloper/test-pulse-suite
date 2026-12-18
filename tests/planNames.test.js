/** Plan names in the executive report. Made-up plans only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { planNamesText } from '../static/hello-world/src/utils/planNames.js';

const plans = [{ id: 1, summary: 'Plan Uno' }, { id: 2, summary: 'Plan Dos' }, { id: 3, key: 'DEMO-3' }];

test('names while they fit, then a count', () => {
  assert.equal(planNamesText(plans, ['2']), 'Plan Dos');
  assert.equal(planNamesText(plans, [1, 2]), 'Plan Uno, Plan Dos');
  assert.equal(planNamesText(plans, [1, 2, 3], 18), 'Plan Uno, Plan Dos y 1 más');
  assert.equal(planNamesText(plans, [1, 2, 3], 5), 'Plan Uno y 2 más');
});

test('no selection, and plans that are not loaded', () => {
  assert.equal(planNamesText(plans, []), 'Plan Uno, Plan Dos, DEMO-3');
  assert.equal(planNamesText(plans, [], 10), 'Todos los planes');
  assert.equal(planNamesText([], []), 'Todos los planes');
  assert.equal(planNamesText(plans, ['99']), 'Plan seleccionado');
  assert.equal(planNamesText(plans, [1, 99]), 'Plan Uno y 1 más');
});
