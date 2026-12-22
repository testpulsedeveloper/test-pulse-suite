// Tests of the bug translation rules (v8.26.0). Made-up texts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { translationSourceHash, validateTranslation, currentTranslation } from '../src/utils/bugTranslation.js';

const adf = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'El cambio sale mal' }] }] };

test('the fingerprint changes when the title or the description changes', () => {
  const a = translationSourceHash('Cambio mal calculado', adf);
  assert.equal(a, translationSourceHash('Cambio mal calculado', JSON.parse(JSON.stringify(adf))));
  assert.notEqual(a, translationSourceHash('Cambio mal calculado.', adf));
  assert.notEqual(a, translationSourceHash('Cambio mal calculado', null));
});

test('a translation needs a title and stays within the limits', () => {
  assert.equal(validateTranslation({ summary: '', description: 'x' }).ok, false);
  assert.equal(validateTranslation({ summary: 'a'.repeat(401) }).ok, false);
  const ok = validateTranslation({ summary: '  Change is miscalculated ', description: 'Steps…' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, { lang: 'en', summary: 'Change is miscalculated', description: 'Steps…' });
});

test('only a translation of the current text is shown', () => {
  const prop = { lang: 'en', summary: 'Change is miscalculated', description: 'Steps', sourceHash: translationSourceHash('Cambio mal calculado', adf) };
  assert.equal(currentTranslation(prop, 'Cambio mal calculado', adf).summary, 'Change is miscalculated');
  assert.equal(currentTranslation(prop, 'Otro título', adf), null);
  assert.equal(currentTranslation(null, 'Cambio mal calculado', adf), null);
});
