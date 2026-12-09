/**
 * Tests for v7.1.0: the case search of Ejecución and the Repositorio export (CSV / Excel).
 * All data is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesCaseSearch, searchTerms } from '../static/hello-world/src/utils/caseSearch.js';
import {
  buildCaseExportRows, toCsv, toXlsx, safeCell, columnName, crc32, CASE_EXPORT_HEADERS
} from '../static/hello-world/src/utils/caseExport.js';

const cases = [
  { id: '1', key: 'DEMO-1', summary: 'Venta en OMS con tarjeta de crédito' },
  { id: '2', key: 'DEMO-2', summary: 'OMS: validar venta a meses' },
  { id: '3', key: 'DEMO-3', summary: 'Devolución en tienda' },
  { id: '4', testCaseKey: 'DEMO-4', testRunKey: 'DEMO-90' } // execution without its own summary
];
const findTc = (ref) => (String(ref) === 'DEMO-4' ? { key: 'DEMO-4', summary: 'Validación de pago en OMS' } : null);

test('every word must appear, in any order, ignoring case and accents', () => {
  const hits = (q) => cases.filter((c) => matchesCaseSearch(c, q, findTc)).map((c) => c.key || c.testCaseKey);
  assert.deepEqual(hits('venta oms'), ['DEMO-1', 'DEMO-2']);
  assert.deepEqual(hits('OMS VENTA'), ['DEMO-1', 'DEMO-2']);
  assert.deepEqual(hits('devolucion'), ['DEMO-3']);
  assert.deepEqual(hits('validacion pago'), ['DEMO-4']); // name taken from the repository case
  assert.deepEqual(hits('demo-90'), ['DEMO-4']); // run key
  assert.equal(hits('').length, 4);
  assert.deepEqual(searchTerms('  Venta   OMS '), ['venta', 'oms']);
});

test('export rows carry the columns the repository shows', () => {
  const rows = buildCaseExportRows([
    {
      key: 'DEMO-1', summary: 'Venta en OMS', status: 'Ready', folderId: 'f1', created: '2026-11-03T10:00:00.000-0600',
      rawFields: {
        customfield_10534: { value: 'Manual' }, customfield_10530: { value: 'SIT' }, customfield_10535: [{ value: 'Funcional' }],
        priority: { name: 'Alta' }, labels: ['oms', 'venta'], reporter: { displayName: 'Persona Inventada' }, assignee: null
      }
    },
    { key: 'DEMO-2', summary: 'Sin carpeta', rawFields: {} }
  ], { folderPathOf: (id) => (id === 'f1' ? 'Ventas > OMS' : ''), isAutomated: () => true });
  assert.deepEqual(rows[0], CASE_EXPORT_HEADERS);
  assert.deepEqual(rows[1], ['DEMO-1', 'Venta en OMS', 'Ready', 'Ventas > OMS', 'Manual', 'SIT', 'Funcional', 'Alta', 'oms, venta', 'Persona Inventada', '', '2026-11-03']);
  assert.equal(rows[2][3], 'Sin carpeta');
  assert.equal(rows[2][4], 'Automatizada'); // no field value: falls back to the automation rule
});

test('CSV quotes every cell, keeps accents and neutralizes formulas', () => {
  const csv = toCsv([['Clave', 'Resumen'], ['DEMO-1', 'Dijo "hola", señor'], ['DEMO-2', '=HYPERLINK("x")']]);
  assert.ok(csv.startsWith('﻿'));
  assert.match(csv, /"Dijo ""hola"", señor"/);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.equal(safeCell('-5'), "'-5");
  assert.equal(safeCell('Normal'), 'Normal');
});

test('helpers: Excel column names and CRC-32', () => {
  assert.equal(columnName(0), 'A');
  assert.equal(columnName(25), 'Z');
  assert.equal(columnName(26), 'AA');
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
});

test('the .xlsx opens as a real spreadsheet with the same cells', async () => {
  const { default: readXlsxFile } = await import('../static/hello-world/node_modules/read-excel-file/node/index.js');
  const rows = [['Clave', 'Resumen', 'Carpeta'], ['DEMO-1', 'Validación <OMS> & "venta"', 'Ventas > OMS'], ['DEMO-2', '=no es fórmula', '']];
  const bytes = toXlsx(rows, 'Casos');
  const sheets = await readXlsxFile(Buffer.from(bytes));
  const data = Array.isArray(sheets[0]?.data) ? sheets[0].data : sheets;
  assert.deepEqual(data[0], ['Clave', 'Resumen', 'Carpeta']);
  assert.deepEqual(data[1], ['DEMO-1', 'Validación <OMS> & "venta"', 'Ventas > OMS']);
  assert.equal(data[2][1], '=no es fórmula');
});
