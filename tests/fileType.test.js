/** Tests for static/hello-world/src/utils/fileType.js (v8.2.0): icon of each evidence. Made-up names. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileTypeOf } from '../static/hello-world/src/utils/fileType.js';

const brief = (f) => { const t = fileTypeOf(f); return `${t.family}:${t.label}`; };

test('the extension is written on the icon and decides its family', () => {
  const expected = { 'a.xls': 'sheet:XLS', 'a.XLSX': 'sheet:XLSX', 'a.xlm': 'sheet:XLM', 'a.csv': 'sheet:CSV', 'a.pdf': 'pdf:PDF', 'a.jpg': 'image:JPG',
    'a.jpeg': 'image:JPEG', 'a.png': 'image:PNG', 'a.txt': 'text:TXT', 'a.log': 'text:LOG', 'a.xml': 'code:XML', 'a.json': 'code:JSON',
    'a.docx': 'doc:DOCX', 'a.pptx': 'slides:PPTX', 'a.mp4': 'video:MP4', 'a.zip': 'zip:ZIP', 'a.msg': 'mail:MSG', 'venta.v2.final.pdf': 'pdf:PDF' };
  for (const [name, want] of Object.entries(expected)) assert.equal(brief({ filename: name }), want, name);
  assert.equal(brief('captura.png'), 'image:PNG');
});

test('without a known extension, the MIME type decides', () => {
  assert.equal(brief({ filename: 'captura', mimeType: 'image/jpeg' }), 'image:JPG');
  assert.equal(brief({ filename: 'captura', mimeType: 'image/png' }), 'image:PNG');
  assert.equal(brief({ filename: 'venta 1.2', mimeType: 'application/pdf' }), 'pdf:PDF');
  assert.equal(brief({ filename: 'datos', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'sheet:XLSX');
});

test('links, unknown files and empty values are safe', () => {
  assert.equal(brief({ filename: 'video.mp4', url: 'https://example.com/v', isLink: true }), 'link:');
  assert.equal(brief({ filename: 'traza.dat' }), 'file:DAT');
  assert.equal(brief({ filename: 'sin extension' }), 'file:');
  assert.equal(brief(null), 'file:');
  assert.equal(brief(undefined), 'file:');
});
