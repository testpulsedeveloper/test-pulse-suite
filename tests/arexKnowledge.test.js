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
