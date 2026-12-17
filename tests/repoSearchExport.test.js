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

// v7.2.0: "Exportar › Carpetas" (made-up folders and cases).
import { casesInFolders } from '../static/hello-world/src/utils/caseExport.js';

test('casesInFolders: picked folders, subfolders on/off and "Sin carpeta"', () => {
  const folders = [{ id: 'A', parentId: null }, { id: 'A1', parentId: 'A' }, { id: 'A1x', parentId: 'A1' }, { id: 'B', parentId: null }];
  const cases = [
    { key: 'T-1', folderId: 'A' }, { key: 'T-2', folderId: 'A1' }, { key: 'T-3', folderId: 'A1x' },
    { key: 'T-4', folderId: 'B' }, { key: 'T-5', folderId: null }, { key: 'T-6', folderId: 'BORRADA' }
  ];
  const keys = (list) => list.map(c => c.key);
  assert.deepEqual(keys(casesInFolders(cases, folders, { folderIds: ['A'] })), ['T-1', 'T-2', 'T-3']);
  assert.deepEqual(keys(casesInFolders(cases, folders, { folderIds: ['A'], includeSubfolders: false })), ['T-1']);
  assert.deepEqual(keys(casesInFolders(cases, folders, { folderIds: ['A1', 'B'] })), ['T-2', 'T-3', 'T-4']);
  // A folder and its own subfolder picked together: each case still once.
  assert.deepEqual(keys(casesInFolders(cases, folders, { folderIds: ['A', 'A1'] })), ['T-1', 'T-2', 'T-3']);
  assert.deepEqual(keys(casesInFolders(cases, folders, { folderIds: [], includeNoFolder: true })), ['T-5', 'T-6']);
});

// v7.3.0: "Incluir el detalle del caso" (made-up cases).
import { caseDetailCells, CASE_DETAIL_HEADERS } from '../static/hello-world/src/utils/caseExport.js';

test('caseDetailCells: traditional steps, BDD and missing detail', () => {
  const steps = caseDetailCells({
    description: 'Precondición: usuario dado de alta',
    format: { type: 'traditional', content: [
      { action: 'Abrir la venta', data: 'SKU 123', expectedResult: 'Se muestra el carrito' },
      { action: 'Pagar con tarjeta', data: '', expectedResult: '' },
      { action: 'Imprimir ticket', expectedResult: 'Ticket con descuento' }
    ] }
  });
  assert.deepEqual(steps, [
    'Precondición: usuario dado de alta',
    '1. Abrir la venta [Datos: SKU 123]\n2. Pagar con tarjeta\n3. Imprimir ticket',
    '1. Se muestra el carrito\n3. Ticket con descuento'
  ]);
  const bdd = caseDetailCells({ description: '', format: { type: 'bdd', content: [{ title: 'Venta', gherkin: 'Dado un carrito\nCuando pago\nEntonces se cobra' }] } });
  assert.equal(bdd[1], 'Escenario: Venta\nDado un carrito\nCuando pago\nEntonces se cobra');
  assert.equal(bdd[2], '');
  assert.deepEqual(caseDetailCells(undefined), ['', '', '']);
});

test('export rows with details add three columns', () => {
  const cases = [{ id: '10', key: 'T-1', summary: 'Venta OMS' }, { id: '11', key: 'T-2', summary: 'Sin detalle' }];
  const details = new Map([['10', { description: 'Desc', format: { type: 'traditional', content: [{ action: 'Paso', expectedResult: 'Ok' }] } }]]);
  const rows = buildCaseExportRows(cases, { details });
  assert.deepEqual(rows[0].slice(-3), CASE_DETAIL_HEADERS);
  assert.deepEqual(rows[1].slice(-3), ['Desc', '1. Paso', '1. Ok']);
  assert.deepEqual(rows[2].slice(-3), ['', '', '']);
  assert.equal(buildCaseExportRows(cases)[0].length, rows[0].length - 3);
});

// ── v8.1.0: search in Planeación ────────────────────────────────────────────────────────────
test('Planeación searches both lists with the same rule as Ejecución', async () => {
  const { readFileSync } = await import('node:fs');
  const view = readFileSync(new URL('../static/hello-world/src/views/PlanningView5.jsx', import.meta.url), 'utf8');
  assert.match(view, /availableFilteredTestCases\.filter\(tc => matchesCaseSearch\(tc, availTerms\)\)/);
  // Only what the row shows: not the key of the Test Run.
  assert.match(view, /matchesCaseSearch\(\{ key: t\.testCaseKey \|\| t\.key \|\| tc\.key, summary: t\.summary \|\| tc\.summary \}, cycleTerms\)/);
  // With a search, the bulk removal only takes the cases on screen.
  assert.match(view, /const ids = shownCycleTests\.map\(t => t\.id\);/);
  assert.doesNotMatch(view, /handleRemoveManyFromCycle\(deduplicatedCycleTests/);
});
