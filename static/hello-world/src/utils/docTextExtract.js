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
export const DOC_FILE_ACCEPT = '.docx,.pdf,.txt,.md';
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
    throw new Error('Formato no soportado: usa .docx, .pdf, .txt o .md (un .doc antiguo se guarda como .docx).');
  }
  text = text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('No se encontró texto en el archivo (si es un PDF escaneado, no tiene texto que leer).');
  return { text: text.slice(0, MAX_DOC_TEXT_CHARS), truncated: text.length > MAX_DOC_TEXT_CHARS, filename: file.name };
}
