/** CSV / .xlsx export of a table (made-up data). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from '../static/hello-world/node_modules/fflate/esm/index.mjs';
import { buildCsv, buildXlsx, colLetter } from '../static/hello-world/src/utils/sheetExport.js';
import { bugExportTable } from '../static/hello-world/src/utils/bugColumns.js';

test('CSV quotes every cell and starts with a BOM', () => {
  assert.equal(buildCsv(['A', 'B'], [['x "y"', 3]]), '\uFEFF"A","B"\r\n"x ""y""","3"');
});

test('column letters', () => {
  assert.deepEqual([0, 25, 26, 27, 701, 702].map(colLetter), ['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
});

test('xlsx holds the header, text escaped and numbers as numbers', () => {
  const files = unzipSync(buildXlsx('Defectos', ['Clave', 'Días'], [['DEMO-1 <a&b>', 4]]));
  assert.ok(files['[Content_Types].xml'] && files['xl/workbook.xml'] && files['xl/styles.xml']);
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /<c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">Clave<\/t>/);
  assert.match(sheet, /DEMO-1 &lt;a&amp;b&gt;/);
  assert.match(sheet, /<c r="B2"><v>4<\/v><\/c>/);
});

test('export table follows the chosen columns and their order', () => {
  const rows = [{ key: 'DEMO-2', summary: 'Falla', environment: 'QA', ageDays: 3, reporter: 'Ana Prueba' }];
  const t = bugExportTable(rows, ['environment', 'age', 'reporter']);
  assert.deepEqual(t.header, ['Clave', 'Resumen', 'Ambiente / Entorno', 'Días hábiles abierto', 'Informador']);
  assert.deepEqual(t.rows, [['DEMO-2', 'Falla', 'QA', 3, 'Ana Prueba']]);
});
