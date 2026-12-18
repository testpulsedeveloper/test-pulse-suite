/**
 * docTextExtract.js — text of a document file, extracted IN THE BROWSER (v5.13.0).
 *
 * For documents AREX 5.0 cannot read from Google Drive: the person uploads the file (.docx, .pdf,
 * .txt / .md) and only its TEXT is sent to Test Pulse — the file itself is never uploaded or kept.
 *   - .docx → mammoth (raw text, paragraphs; tables become lines)
 *   - .pdf  → PDF.js, page by page (same loading as the PDF preview of Test Pulse)
 *   - .txt / .md → as is
 * Both libraries are loaded only when a file is chosen (they do not weigh on the app's start).
 */
// v8.4.0: Excel too (read with extractKbText, which sends spreadsheets row by row).
export const DOC_FILE_ACCEPT = '.docx,.pdf,.xlsx,.csv,.txt,.md';
export const MAX_DOC_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_DOC_TEXT_CHARS = 200000;

export async function extractDocText(file) {
  if (!file) throw new Error('No se eligió ningún archivo.');
  if (file.size > MAX_DOC_FILE_BYTES) throw new Error('El archivo pesa más de 15 MB.');
  const name = String(file.name || '').toLowerCase();
  let text = '';
  if (name.endsWith('.docx')) {
    const mammoth = await import('mammoth');
    const res = await (mammoth.default || mammoth).extractRawText({ arrayBuffer: await file.arrayBuffer() });
    text = res?.value || '';
  } else if (name.endsWith('.pdf')) {
    const [pdfjsModule, workerModule] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs')]);
    if (!globalThis.pdfjsWorker) globalThis.pdfjsWorker = workerModule;
    const pdfjs = pdfjsModule.default || pdfjsModule;
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      // Items on the same line are joined; a new line starts when the item says so.
      pages.push(content.items.map(it => `${it.str}${it.hasEOL ? '\n' : ' '}`).join('').replace(/[ \t]+\n/g, '\n'));
    }
    pdf.destroy();
    text = pages.join('\n\n');
  } else if (name.endsWith('.txt') || name.endsWith('.md')) {
    text = await file.text();
  } else {
    throw new Error('Formato no soportado: usa Word (.docx), Excel (.xlsx o .csv), PDF o texto. Un .doc antiguo se guarda como .docx.');
  }
  text = text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('No se encontró texto en el archivo (si es un PDF escaneado, no tiene texto que leer).');
  return { text: text.slice(0, MAX_DOC_TEXT_CHARS), truncated: text.length > MAX_DOC_TEXT_CHARS, filename: file.name };
}

// ───────────── v5.14.0: knowledge-base files (spreadsheets too) ─────────────
export const KB_FILE_ACCEPT = '.xlsx,.csv,.docx,.pdf,.txt,.md';
const MAX_KB_ROWS = 5000;

/** Rows → readable text: every row becomes "Encabezado: valor · Encabezado: valor", one per
 *  paragraph, so a search finds THE row (e.g. "Tarjeta: Liverpool VISA · Estatus: A · Aplica: Sí"). */
export function rowsToText(rows, title) {
  const clean = (v) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).replace(/\s+/g, ' ').trim());
  const list = (rows || []).map(r => (Array.isArray(r) ? r.map(clean) : [])).filter(r => r.some(Boolean));
  if (!list.length) return '';
  const head = list[0].map((h, i) => h || `Columna ${i + 1}`);
  const body = list.slice(1, MAX_KB_ROWS + 1).map(r => r.map((v, i) => (v ? `${head[i] || `Columna ${i + 1}`}: ${v}` : '')).filter(Boolean).join(' · ')).filter(Boolean);
  return [`## ${title}`, ...body].join('\n\n');
}

/** Minimal CSV parser (quotes, escaped quotes, commas or semicolons). */
export function parseCsv(text) {
  const src = String(text || '').replace(/^﻿/, '');
  const firstLine = src.split('\n')[0] || '';
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows;
}

/** Text of a knowledge-base file: spreadsheets row by row, documents as text. */
export async function extractKbText(file) {
  if (!file) throw new Error('No se eligió ningún archivo.');
  if (file.size > MAX_DOC_FILE_BYTES) throw new Error('El archivo pesa más de 15 MB.');
  const name = String(file.name || '').toLowerCase();
  let text = '';
  let sheets = 0;
  if (name.endsWith('.xlsx')) {
    // v5.16.3: the "universal" build. The "browser" one parses the sheets inside a web worker,
    // and the Forge iframe blocks workers, so the reading never finished.
    const mod = await import('read-excel-file/universal');
    const all = await (mod.default || mod.readXlsxFile)(file);
    sheets = all.length;
    text = all.map(s => rowsToText(s.data, `Hoja: ${s.sheet}`)).filter(Boolean).join('\n\n');
  } else if (name.endsWith('.csv')) {
    sheets = 1;
    text = rowsToText(parseCsv(await file.text()), `Archivo: ${file.name}`);
  } else if (name.endsWith('.xls')) {
    throw new Error('El formato .xls (Excel antiguo) no se puede leer: guárdalo como .xlsx o descárgalo de Google Sheets como .xlsx o .csv.');
  } else {
    return { ...(await extractDocText(file)), sheets: 0 };
  }
  text = text.trim();
  if (!text) throw new Error('No se encontraron datos en la hoja de cálculo.');
  return { text: text.slice(0, MAX_DOC_TEXT_CHARS), truncated: text.length > MAX_DOC_TEXT_CHARS, filename: file.name, sheets };
}
