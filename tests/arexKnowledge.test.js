/**
 * @file arexKnowledge.test.js
 * @description AREX 5.0 grounding (v5.10.0): knowledge-base passages and the static review with
 * literal evidence. Made-up data only.
 * Run with: node --test tests/arexKnowledge.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, splitPassages, rankPassages, sanitizeKnowledge, pageIdOf, validateStaticReview } from '../src/utils/arexKnowledge.js';

const PAGES = [
  { title: 'Glosario de pagos', url: 'https://ejemplo.atlassian.net/wiki/spaces/X/pages/1/Glosario', text: 'Monedero: saldo electrónico del cliente.\n\nTarjeta departamental: tarjeta emitida por la tienda.' },
  { title: 'Reglas de devoluciones', url: 'https://ejemplo.atlassian.net/wiki/spaces/X/pages/2/Reglas', text: 'Una devolución con tarjeta departamental se reembolsa a la misma tarjeta.\n\nEl monedero no acepta devoluciones parciales.' }
];

test('tokenize keeps topic words only, without accents', () => {
  assert.deepEqual(tokenize('¿Cómo se reembolsa la devolución con Tarjeta?'), ['reembolsa', 'devolucion', 'tarjeta']);
});

test('rankPassages returns the same cited passages for the same question', () => {
  const a = rankPassages('reembolso de devolución con tarjeta departamental', PAGES);
  const b = rankPassages('reembolso de devolución con tarjeta departamental', PAGES);
  assert.deepEqual(a, b);
  assert.equal(a[0].title, 'Reglas de devoluciones');
  assert.match(a[0].passage, /misma tarjeta/);
  assert.ok(a[0].url.includes('/pages/2/'));
  assert.deepEqual(rankPassages('xyz', PAGES), []);
});

test('splitPassages groups paragraphs and knowledge config keeps only Confluence page links', () => {
  assert.equal(splitPassages('a\n\nb\n\nc', 2).length, 3);
  const cfg = sanitizeKnowledge({ pages: ['https://ejemplo.atlassian.net/wiki/spaces/X/pages/123/T', 'https://otro.com/x', 'https://ejemplo.atlassian.net/wiki/spaces/X/pages/123/T'] });
  assert.equal(cfg.pages.length, 1);
  assert.equal(pageIdOf(cfg.pages[0].url), '123');
});

const STORY = 'Como cajero quiero aplicar el descuento para vender más. RN-01: El descuento aplica a clientes elegibles.';

test('static review keeps findings whose evidence is a literal quote of the story', () => {
  const r = validateStaticReview([
    { tipo: 'Ambigüedad', impacto: 'Medio', seccion: 'Reglas de negocio', evidencia: 'aplica a clientes elegibles', descripcion: 'No define qué es elegible.', recomendacion: 'Listar las condiciones.' },
    { tipo: 'Regla faltante', impacto: 'Alto', seccion: 'Reglas de negocio', evidencia: '(falta)', descripcion: 'No hay monto mínimo.', recomendacion: 'Definir el monto mínimo.' }
  ], STORY, ['Como', 'Quiero', 'Para', 'Reglas de negocio']);
  assert.equal(r.ok, true, r.errors.join(' | '));
  assert.equal(r.result, 'No apta');
  assert.equal(r.maturity, 80);
  assert.equal(r.findings[0].id, 'H-01');
});

test('a finding quoting text that is not in the story is rejected (no hallucinations)', () => {
  const r = validateStaticReview([{ tipo: 'Inconsistencia', impacto: 'Bajo', evidencia: 'el descuento es del 15 por ciento', descripcion: 'x', recomendacion: 'y' }], STORY, []);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /no aparece en la historia/);
  const missingSection = validateStaticReview([{ tipo: 'Incompleto', impacto: 'Bajo', seccion: 'Inventada', descripcion: 'x', recomendacion: 'y' }], STORY, ['Como']);
  assert.match(missingSection.errors.join(' '), /no existe en la plantilla/);
});

test('no findings means Apta with full maturity', () => {
  const r = validateStaticReview('[]', STORY);
  assert.equal(r.ok, true);
  assert.equal(r.result, 'Apta');
  assert.equal(r.maturity, 100);
});

// ── v5.11.0: document in construction, analysed in rounds ──
import { validateDocReview, mergeRound, reportTables } from '../src/utils/arexKnowledge.js';
const DOC = 'Alcance: el sistema permite devoluciones con ticket. Reglas: el reembolso se hace en 48 horas hábiles.';
const F = (over) => ({ tipo: 'Ambigüedad', impacto: 'Medio', area: 'PO', seccion: 'Reglas', evidencia: 'el reembolso se hace en 48 horas', descripcion: 'd', recomendacion: 'r', ...over });

test('document review: evidence checked against Confluence text, area required, Drive = not verified', () => {
  assert.equal(validateDocReview([F()], DOC).ok, true);
  assert.match(validateDocReview([F({ evidencia: 'texto que no existe en el documento' })], DOC).errors.join(' '), /no aparece en el documento/);
  assert.match(validateDocReview([F({ area: 'Ventas' })], DOC).errors.join(' '), /area/);
  const drive = validateDocReview([F({ evidencia: 'texto que no existe en el documento' })], null);
  assert.equal(drive.ok, true);
  assert.equal(drive.findings[0].verified, false);
});

test('rounds keep IDs, mark new / open / resolved and recompute maturity', () => {
  const r1 = mergeRound([], validateDocReview([F(), F({ tipo: 'Regla faltante', impacto: 'Alto', seccion: 'Cancelaciones', evidencia: '' })], DOC).findings, 1);
  assert.deepEqual(r1.findings.map(f => [f.id, f.status]), [['H-01', 'nuevo'], ['H-02', 'nuevo']]);
  assert.equal(r1.result, 'No apta');
  // Round 2: the ambiguity is still there, the missing rule was written, a new finding appears.
  const r2 = mergeRound(r1.findings, validateDocReview([F(), F({ tipo: 'Redacción', impacto: 'Bajo', evidencia: 'devoluciones con ticket' })], DOC).findings, 2);
  const byId = Object.fromEntries(r2.findings.map(f => [f.id, f.status]));
  assert.deepEqual(byId, { 'H-01': 'abierto', 'H-02': 'resuelto', 'H-03': 'nuevo' });
  assert.deepEqual(r2.counts, { nuevos: 1, abiertos: 1, resueltos: 1 });
  assert.equal(r2.maturity, 93);
  assert.equal(r2.result, 'Apta con observaciones');
});

test('report tables use the columns Test Pulse reads from Confluence', () => {
  const r1 = mergeRound([], validateDocReview([F()], DOC).findings, 1);
  const t = reportTables(r1.findings);
  assert.match(t.html, /<th>Tipo de hallazgo<\/th>/);
  assert.match(t.html, /Estado de atención de hallazgos/);
  assert.match(t.text, /\| AX-01 \| Abierto \|/);
});

// ── v5.15.0: long documents in parts ──
import { splitParts } from '../src/utils/arexKnowledge.js';
test('long documents are split into parts at paragraph breaks, always the same way', () => {
  const para = (n) => `Párrafo ${n}. ` + 'texto '.repeat(30).trim();
  const text = Array.from({ length: 60 }, (_, i) => para(i + 1)).join('\n\n');
  const a = splitParts(text, 2000);
  assert.deepEqual(a, splitParts(text, 2000));
  assert.ok(a.length > 1);
  assert.ok(a.every(p => p.length <= 2000));
  assert.ok(a.every(p => p.startsWith('Párrafo')));           // never cut in the middle of a paragraph
  assert.equal(a.join('\n\n').replace(/\s+/g, ' '), text.replace(/\s+/g, ' ')); // nothing lost
  assert.deepEqual(splitParts('corto', 2000), ['corto']);
});
