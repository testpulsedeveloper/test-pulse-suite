/**
 * @file designFeatures.test.js
 * @description Functionalities of phase 02 (Test Pulse 6.0.0): grouping by name, required
 * documents by development type, closed analysis and the epic gate. Made-up data.
 * Run with: node --test tests/designFeatures.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupFeatures, featureGate, featureKeyOf, docTypeOf, docClosed, featureNextStep, sanitizeFeatures } from '../src/utils/designFeatures.js';

const closedReport = (id, name, docType) => ({ id, name, docType, kind: 'findings', url: 'https://x.atlassian.net/wiki/spaces/A/pages/1/R', status: 'delivered', report: { totals: { total: 3, open: 0 } } });
const openReport = (id, name, docType) => ({ id, name, docType, kind: 'findings', url: 'https://x.atlassian.net/wiki/spaces/A/pages/2/R', status: 'in_progress', report: { totals: { total: 3, open: 2 } } });

test('functionality key ignores case, accents and spaces', () => {
  assert.equal(featureKeyOf('Pedidos  Grandes'), featureKeyOf('pedidos grandes'));
  assert.equal(featureKeyOf('Devolución exprés'), 'devolucion-expres');
});

test('document types are recognised', () => {
  assert.equal(docTypeOf('brd'), 'BRD');
  assert.equal(docTypeOf('Functional Spec'), 'Functional Spec');
  assert.equal(docTypeOf('ERT'), 'ERT');
  assert.equal(docTypeOf('Historia de Usuario'), 'Historia de Usuario');
});

test('closed analysis: explicit close, reviewed construction, legacy delivered report', () => {
  assert.equal(docClosed({ kind: 'findings', analysis: { closedAt: '2026-12-01' } }), true);
  assert.equal(docClosed({ kind: 'construction', docState: 'reviewed' }), true);
  assert.equal(docClosed(closedReport('a1b2c3', 'X', 'BRD')), true);
  assert.equal(docClosed(openReport('a1b2c4', 'X', 'BRD')), false);
});

test('documents group by functionality and Proveedor requires BRD + Functional Spec', () => {
  const docs = [closedReport('aaaaaa1', 'Pedidos grandes', 'BRD'), openReport('aaaaaa2', 'pedidos grandes', 'Functional Spec'), closedReport('aaaaaa3', 'Otra cosa', 'ERF')];
  const [f, other] = groupFeatures(docs, { 'pedidos-grandes': { devType: 'proveedor' } });
  assert.equal(f.docs.length, 2);
  assert.equal(other.devType, '');
  const gate = featureGate(f);
  assert.equal(gate.ok, false);
  assert.match(gate.reasons.join(' '), /Functional Spec/);
  assert.equal(featureNextStep(f).id, 'attend');
});

test('Interno needs only the ERF; an ERT feeds and must be closed; references never block', () => {
  const docs = [closedReport('bbbbbb1', 'Ajustes', 'ERF'), openReport('bbbbbb2', 'Ajustes', 'Historia de Usuario')];
  let [f] = groupFeatures(docs, { ajustes: { devType: 'interno' } });
  assert.equal(featureGate(f).ok, true);
  assert.equal(f.references.length, 1);
  [f] = groupFeatures([...docs, openReport('bbbbbb3', 'Ajustes', 'ERT')], { ajustes: { devType: 'interno' } });
  assert.equal(featureGate(f).ok, false);
  assert.match(featureGate(f).reasons.join(' '), /ERT/);
});

test('missing type, missing document and existing epic', () => {
  const [noType] = groupFeatures([closedReport('cccccc1', 'Z', 'ERF')], {});
  assert.equal(featureNextStep(noType).id, 'type');
  const [mixed] = groupFeatures([closedReport('cccccc2', 'Z', 'ERF')], { z: { devType: 'mixto' } });
  assert.deepEqual(mixed.missing, ['BRD', 'Functional Spec']);
  const [done] = groupFeatures([closedReport('cccccc3', 'Z', 'ERF')], { z: { devType: 'interno', epicKey: 'ABC-12' } });
  assert.equal(featureGate(done).ok, false);
  assert.equal(featureNextStep(done), null);
});

test('features are sanitised on the server', () => {
  const out = sanitizeFeatures({ 'ok-key': { devType: 'mixto', epicKey: 'abc-7' }, 'BAD KEY': { devType: 'mixto' }, x: { devType: 'otro' } });
  assert.deepEqual(Object.keys(out), ['ok-key']);
  assert.equal(out['ok-key'].epicKey, 'ABC-7');
});

test('6.0.0 type "enactor" is read as "proveedor"', () => {
  const [f] = groupFeatures([closedReport('dddddd1', 'Q', 'BRD')], { q: { devType: 'enactor' } });
  assert.equal(f.devType, 'proveedor');
  assert.equal(sanitizeFeatures({ q: { devType: 'enactor' } }).q.devType, 'proveedor');
});

// v8.5.0: a document AREX cannot read (Drive link alone, or no link) blocks the epic until its file is loaded.
import { unreadableDocs } from '../src/utils/designFeatures.js';
test('the epic asks to load the file of a document AREX cannot read', () => {
  const closed = { analysis: { closedAt: '2026-12-01' }, url: 'https://ejemplo.atlassian.net/wiki/spaces/X/pages/9' };
  const f = groupFeatures([
    { id: 'a1', name: 'Pago inventado', docType: 'ERF', kind: 'findings', sourceUrl: 'https://docs.google.com/document/d/inventado', ...closed },
    { id: 'a2', name: 'Pago inventado', docType: 'ERT', kind: 'findings', sourceUrl: 'https://ejemplo.atlassian.net/wiki/spaces/X/pages/1', ...closed }
  ], { 'pago-inventado': { devType: 'interno' } })[0];
  assert.equal(featureGate(f).ok, true, 'unknown files (server): not blocked');
  const none = featureGate(f, { hasFile: () => false });
  assert.equal(none.ok, false);
  assert.match(none.reasons.join(' '), /Carga el archivo del ERF "Pago inventado".*Google Drive/);
  assert.equal(unreadableDocs(f, () => false).length, 1, 'the Confluence document is readable');
  assert.equal(featureNextStep(f, { hasFile: () => false }).id, 'load');
  assert.equal(featureGate(f, { hasFile: (d) => d.id === 'a1' }).ok, true);
  assert.equal(featureNextStep(f, { hasFile: (d) => d.id === 'a1' }).id, 'epic');
});
