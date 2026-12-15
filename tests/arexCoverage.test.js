/**
 * @file arexCoverage.test.js
 * @description v7.9.0 "Completar cobertura": AREX generates only the missing cases and the story
 * must end 100% covered. Made-up story and cases only (no client data).
 * Run with: node --test tests/arexCoverage.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  storyRequirements, refsOf, describeExistingCase, parseCoverageBatch, mergeExisting,
  coverageMatrix, coverageErrors, traceabilityLine
} from '../src/utils/arexCoverage.js';
import { validateCaseBatch } from '../src/utils/arexTemplates.js';

// A made-up story: a gift-wrap service with three rules and two scenarios.
const STORY = `### Reglas de negocio
* **RN-01**: Envoltura gratis en compras mayores a 500.
* RN-2: Máximo 3 envolturas por ticket.
* RN-03: Proceso nocturno de inventario de papel.
### Criterios de aceptación
**Escenario** 1. Envoltura gratis aplicada
Dado ... Entonces se aplica según RN-01.
**Escenario** 2. Límite de envolturas superado`;

const reqs = storyRequirements(STORY);
const known = new Set(reqs.map(r => r.id));

test('reads RN and scenarios once, normalized, with their labels', () => {
  assert.deepEqual(reqs.map(r => r.id), ['RN-01', 'RN-02', 'RN-03', 'Escenario 1', 'Escenario 2']);
  assert.match(reqs[0].label, /Envoltura gratis/);
  assert.match(reqs[4].label, /Límite/);
});

test('refsOf finds mentions in text and in a covers list', () => {
  assert.deepEqual(refsOf('valida rn 2 y el escenario 2').sort(), ['Escenario 2', 'RN-02']);
  assert.deepEqual(refsOf(['RN-001', 'Esc. 1']).sort(), ['Escenario 1', 'RN-01']);
});

test('an existing case: type from its tags, requirements it mentions', () => {
  const c = describeExistingCase({ key: 'GW-10', summary: '[POS] Envoltura gratis', text: 'Objetivo: validar RN-01 (Escenario 1)\n@happy_path\nRN-99 no existe' }, known);
  assert.equal(c.coverage, 'happy');
  assert.deepEqual(c.covers.sort(), ['Escenario 1', 'RN-01']);
  assert.match(c.objetivo, /validar RN-01/);
});

test('parseCoverageBatch accepts the old array and the new object', () => {
  assert.equal(parseCoverageBatch('[{"summary":"a"}]').cases.length, 1);
  const b = parseCoverageBatch(JSON.stringify({ cases: [], sinCaso: [{ ref: 'RN-03', motivo: 'Proceso batch nocturno fuera del POS' }], refinar: [{ key: 'gw-10', motivo: 'x' }] }));
  assert.equal(b.ok, true);
  assert.equal(b.refinar[0].key, 'GW-10');
  assert.equal(parseCoverageBatch('{no').ok, false);
});

const existing = [{ key: 'GW-10', coverage: 'happy', covers: ['RN-01', 'Escenario 1'] }];

test('gap-only batch: only negative + edge are needed when happy path exists', () => {
  const proposed = [
    { summary: 'Más de 3 envolturas', coverage: 'negative', covers: ['RN-02', 'Escenario 2'] },
    { summary: 'Compra de 500 exactos', coverage: 'edge', covers: ['RN-01'] }
  ];
  const errors = coverageErrors({ requirements: reqs, existing, proposed, sinCaso: [{ ref: 'RN-03', motivo: 'Proceso batch nocturno fuera del POS' }] });
  assert.deepEqual(errors, []);
});

test('a requirement left without a case and without a reason is rejected', () => {
  const proposed = [{ summary: 'Más de 3', coverage: 'negative', covers: ['RN-02', 'Escenario 2'] }, { summary: 'Borde', coverage: 'edge', covers: ['RN-01'] }];
  const errors = coverageErrors({ requirements: reqs, existing, proposed });
  assert.ok(errors.some(e => e.includes('Faltan por cubrir: RN-03')));
});

test('a short reason is not enough', () => {
  const errors = coverageErrors({ requirements: reqs, existing, proposed: [], sinCaso: [{ ref: 'RN-03', motivo: 'N/A' }] });
  assert.ok(errors.some(e => e.startsWith('sinCaso RN-03')));
});

test('missing coverage types count the existing cases', () => {
  const errors = coverageErrors({ requirements: reqs, existing, proposed: [{ summary: 'n', coverage: 'negative', covers: ['RN-02', 'RN-03', 'Escenario 2'] }] });
  assert.ok(errors.some(e => e.includes('falta Borde / límite')));
  assert.ok(!errors.some(e => e.includes('Happy path')));
});

test('a case of the same type that adds nothing is a duplicate unless it explains the difference', () => {
  const dup = { summary: 'Otra envoltura gratis', coverage: 'happy', covers: ['RN-01'] };
  assert.ok(coverageErrors({ requirements: reqs, existing, proposed: [dup] }).some(e => e.includes('GW-10 ya es Happy path')));
  const ok = { ...dup, diferencia: 'Valida el pago con tarjeta departamental en lugar de efectivo' };
  assert.ok(!coverageErrors({ requirements: reqs, existing, proposed: [ok] }).some(e => e.includes('GW-10 ya es')));
});

test('a new case must say what it covers; unknown ids are flagged', () => {
  const errors = coverageErrors({ requirements: reqs, existing, proposed: [{ summary: 'x', coverage: 'edge', covers: [], rawCovers: ['RN-09'] }] });
  assert.ok(errors.some(e => e.includes('indica en "covers"')));
  assert.ok(errors.some(e => e.includes('RN-09')));
});

test('refinar only accepts cases of the story with a reason', () => {
  const errors = coverageErrors({ requirements: [], existing, proposed: [], sinCaso: [{ ref: 'negative', motivo: 'La historia no tiene reglas que incumplir' }, { ref: 'edge', motivo: 'La historia no define límites numéricos' }], refinar: [{ key: 'GW-99', motivo: 'Datos equivocados en la tabla' }, { key: 'GW-10', motivo: 'x' }] });
  assert.deepEqual(errors.length, 2);
});

test('mergeExisting lets AREX classify an untagged case', () => {
  const merged = mergeExisting([{ key: 'GW-11', coverage: null, covers: [] }], [{ key: 'GW-11', coverage: 'edge', covers: ['RN-02'] }, { key: 'OTHER-1', coverage: 'happy', covers: [] }]);
  assert.deepEqual(merged, [{ key: 'GW-11', coverage: 'edge', covers: ['RN-02'] }]);
});

test('coverage matrix and traceability line', () => {
  const m = coverageMatrix(reqs, existing, [{ summary: 'n', covers: ['RN-02'] }], [{ ref: 'RN-03', motivo: 'batch' }]);
  assert.deepEqual(m.find(r => r.id === 'RN-01').existing, ['GW-10']);
  assert.deepEqual(m.find(r => r.id === 'RN-02').proposed, ['n']);
  assert.equal(m.find(r => r.id === 'RN-03').motivo, 'batch');
  assert.equal(traceabilityLine('GW-1 · Cubre: RN-01', 'GW-1', ['RN-02']), 'GW-1 · Cubre: RN-02');
  assert.equal(traceabilityLine('', 'GW-1', []), 'GW-1');
});

test('validateCaseBatch with coverageAcrossStory: no three-type rule, empty batch ok, covers kept', () => {
  const tpl = { sections: [{ id: 'objetivo', label: 'Objetivo', kind: 'text', required: true }, { id: 'tabla_datos', label: 'Tabla de datos', kind: 'table', required: false }, { id: 'etiquetas', label: 'Etiquetas', kind: 'list', required: false }] };
  assert.equal(validateCaseBatch(tpl, [], [], { coverageAcrossStory: true }).ok, true);
  const one = [{ summary: '[POS] Más de tres envolturas en un ticket', coverage: 'negative', covers: ['RN-02'], sections: { objetivo: 'Validar el límite', tabla_datos: '| n |\n| 4 |\n| 5 |' } }];
  const r = validateCaseBatch(tpl, one, [], { coverageAcrossStory: true });
  assert.ok(!r.errors.some(e => e.includes('tres tipos')), r.errors.join('\n'));
  assert.deepEqual(r.cases[0]?.covers, ['RN-02']);
  assert.ok(validateCaseBatch(tpl, one, []).errors.some(e => e.includes('tres tipos')));
});
