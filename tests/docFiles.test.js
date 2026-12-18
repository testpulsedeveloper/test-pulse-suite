/** Tests for src/utils/docFiles.js (v8.6.0): several loaded files per document. Made-up names. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { filesOfMeta, addFile, metaOfFiles, joinFileTexts, MAX_DOC_FILES } from '../src/utils/docFiles.js';

const file = (id, filename) => ({ id, filename, chars: 100, chunks: 1, uploadedAt: `2026-12-1${id.length}` });

test('a document saved before 8.6 is read as one file with id ""', () => {
  assert.deepEqual(filesOfMeta({ filename: 'brd.docx', chars: 900, chunks: 1, uploadedAt: 'x' }).map(f => [f.id, f.filename]), [['', 'brd.docx']]);
  assert.deepEqual(filesOfMeta(null), []);
  assert.deepEqual(filesOfMeta({ files: [] }), []);
});

test('files are added; the same name (any case or accents) is a new version', () => {
  let r = addFile(filesOfMeta({ filename: 'BRD Pagos.docx', chunks: 1 }), file('a', 'reglas.xlsx'));
  assert.equal(r.files.length, 2); assert.equal(r.replaced, null);
  r = addFile(r.files, file('b', 'brd pagós.docx'));
  assert.equal(r.files.length, 2); assert.equal(r.replaced.id, '');
  assert.deepEqual(r.files.map(f => f.filename), ['reglas.xlsx', 'brd pagós.docx']);
});

test('at most MAX_DOC_FILES files, and the meta lists them', () => {
  let list = [];
  for (let i = 0; i < MAX_DOC_FILES; i++) list = addFile(list, file(`x${i}`, `archivo ${i}.pdf`)).files;
  assert.match(addFile(list, file('y', 'otro.pdf')).error, /hasta 10/);
  assert.equal(addFile(list, file('z', 'archivo 3.pdf')).files.length, MAX_DOC_FILES, 'a new version still fits');
  assert.equal(metaOfFiles([]), null);
  assert.equal(metaOfFiles(list.slice(0, 2)).filename, 'archivo 0.pdf, archivo 1.pdf');
});

test('AREX reads one text; with several files each has its heading', () => {
  assert.equal(joinFileTexts([{ filename: 'a.docx', text: 'uno' }]), 'uno');
  assert.match(joinFileTexts([{ filename: 'a.docx', text: 'uno' }, { filename: 'b.xlsx', text: 'dos' }]), /=== Archivo 1 de 2: a\.docx ===\n\nuno\n\n=== Archivo 2 de 2: b\.xlsx ===\n\ndos/);
});
