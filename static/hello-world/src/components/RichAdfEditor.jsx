/**
 * RichAdfEditor.jsx — rich text editor of Test Pulse 5.0 that keeps Jira's format (v5.4.0).
 *
 * Edits an ADF document (Jira's rich format) without flattening it (see utils/adfEditor.js):
 *   - toolbar: paragraph / headings, bold, italic, underline, strike, inline code, link, bullet
 *     and numbered lists, quote, code block, rule, and TABLES (insert 3×3 with a header row,
 *     add / remove rows and columns, header row on / off);
 *   - images, mentions, panels, macros… stay as protected blocks (moved or deleted, never
 *     broken), so a table or an image written by Rovo or in Jira survives an edit;
 *   - pasting from Excel, Word, Confluence or a web page keeps tables, lists and styles, rebuilt
 *     through ADF (no scripts or foreign styles get in); plain text pastes as text.
 *
 * Props:
 *   value    — initial ADF (or plain string); read once per `resetKey`
 *   onChange — receives the new ADF (debounced while typing, immediately on blur)
 *   resetKey — change it to load a new `value` (e.g. another case)
 *   ariaLabel, minHeight, disabled, placeholder
 */
import React, { useEffect, useRef, useState } from 'react';
import { adfToEditorHtml, editorDomToAdf, cleanPastedHtml } from '../utils/adfEditor';

const exec = (cmd, arg = null) => { try { document.execCommand(cmd, false, arg); } catch (_) { /* old browsers */ } };

/** Cell (td / th) that holds the caret, inside this editor. */
const currentCell = (root) => {
  const sel = window.getSelection();
  let n = sel && sel.anchorNode;
  while (n && n !== root) { if (n.nodeType === 1 && (n.nodeName === 'TD' || n.nodeName === 'TH')) return n; n = n.parentNode; }
  return null;
};
const emptyCell = (tag) => { const c = document.createElement(tag); c.innerHTML = '<p><br></p>'; return c; };

export default function RichAdfEditor({ value, onChange, resetKey, ariaLabel = 'Editor de texto', minHeight = 220, disabled = false, placeholder = '' }) {
  const ref = useRef(null);
  const timer = useRef(null);
  const [inTable, setInTable] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const savedRange = useRef(null);

  // Load the value when the editor opens (or `resetKey` changes); typing never resets it.
  useEffect(() => {
    if (ref.current) ref.current.innerHTML = adfToEditorHtml(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  const emit = (now) => {
    clearTimeout(timer.current);
    const run = () => { if (ref.current) onChange(editorDomToAdf(ref.current)); };
    if (now) run(); else timer.current = setTimeout(run, 300);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  const track = () => setInTable(Boolean(currentCell(ref.current)));
  const act = (fn) => (e) => { e.preventDefault(); if (disabled) return; ref.current?.focus(); fn(); emit(true); track(); };

  // ── Tables ──
  const insertTable = () => {
    const head = '<tr><th><p>Columna 1</p></th><th><p>Columna 2</p></th><th><p>Columna 3</p></th></tr>';
    const row = '<tr><td><p><br></p></td><td><p><br></p></td><td><p><br></p></td></tr>';
    exec('insertHTML', `<table><tbody>${head}${row}${row}</tbody></table><p><br></p>`);
  };
  const tableOp = (op) => {
    const cell = currentCell(ref.current);
    if (!cell) return;
    const tr = cell.parentNode; const table = cell.closest('table');
    const col = Array.from(tr.children).indexOf(cell);
    const rows = Array.from(table.querySelectorAll('tr')).filter(r => r.closest('table') === table);
    if (op === 'rowBelow') { const r = document.createElement('tr'); Array.from(tr.children).forEach(() => r.appendChild(emptyCell('td'))); tr.after(r); }
    if (op === 'colRight') rows.forEach((r, i) => { const ref2 = r.children[col]; const c = emptyCell(i === 0 && ref2?.nodeName === 'TH' ? 'th' : 'td'); if (ref2) ref2.after(c); else r.appendChild(c); });
    if (op === 'delRow') { if (rows.length > 1) tr.remove(); else table.remove(); }
    if (op === 'delCol') { if (tr.children.length > 1) rows.forEach(r => r.children[col]?.remove()); else table.remove(); }
    if (op === 'header') {
      const first = rows[0]; if (!first) return;
      const toTh = !Array.from(first.children).every(c => c.nodeName === 'TH');
      Array.from(first.children).forEach(c => { const n = document.createElement(toTh ? 'th' : 'td'); n.innerHTML = c.innerHTML; Array.from(c.attributes).forEach(a => n.setAttribute(a.name, a.value)); c.replaceWith(n); });
    }
    if (op === 'delTable') table.remove();
  };

  // ── Links (inline box: window.prompt is blocked inside Forge) ──
  const openLink = (e) => {
    e.preventDefault();
    const sel = window.getSelection();
    savedRange.current = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    setLinkUrl('https://'); setLinkOpen(true);
  };
  const applyLink = () => {
    const url = linkUrl.trim();
    setLinkOpen(false);
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return;
    ref.current?.focus();
    const sel = window.getSelection();
    if (savedRange.current) { sel.removeAllRanges(); sel.addRange(savedRange.current); }
    if (sel && sel.toString()) exec('createLink', url);
    else exec('insertHTML', `<a href="${url.replace(/"/g, '&quot;')}">${url.replace(/</g, '&lt;')}</a>`);
    emit(true);
  };

  const onPaste = (e) => {
    const html = e.clipboardData?.getData('text/html');
    const text = e.clipboardData?.getData('text/plain');
    if (!html && !text) return; // files: let other handlers decide
    e.preventDefault();
    if (html) exec('insertHTML', cleanPastedHtml(html));
    else exec('insertText', text);
    emit(true);
  };

  const B = ({ label, title, onDown, on }) => (
    <button type="button" className={`tp5-rte__btn${on ? ' is-on' : ''}`} title={title} aria-label={title} disabled={disabled} onMouseDown={onDown}>{label}</button>
  );

  return (
    <div className={`tp5-rte${disabled ? ' is-disabled' : ''}`}>
      <div className="tp5-rte__bar" role="toolbar" aria-label={`Formato de ${ariaLabel}`}>
        <select className="tp5-rte__block" aria-label="Tipo de bloque" disabled={disabled} defaultValue=""
          onChange={e => { const v = e.target.value; e.target.value = ''; ref.current?.focus(); if (v) exec('formatBlock', v); emit(true); }}>
          <option value="" disabled>Texto</option>
          <option value="P">Párrafo</option><option value="H2">Título</option><option value="H3">Subtítulo</option><option value="H4">Encabezado menor</option>
        </select>
        <span className="tp5-rte__sep" />
        <B label={<strong>B</strong>} title="Negritas" onDown={act(() => exec('bold'))} />
        <B label={<em>I</em>} title="Cursivas" onDown={act(() => exec('italic'))} />
        <B label={<u>U</u>} title="Subrayado" onDown={act(() => exec('underline'))} />
        <B label={<s>S</s>} title="Tachado" onDown={act(() => exec('strikeThrough'))} />
        <B label={<code>{'</>'}</code>} title="Código en línea" onDown={act(() => { const s = window.getSelection(); const t = s ? s.toString() : ''; if (t) exec('insertHTML', `<code>${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code>`); })} />
        <B label="🔗" title="Enlace" onDown={openLink} />
        <span className="tp5-rte__sep" />
        <B label="• Lista" title="Lista con viñetas" onDown={act(() => exec('insertUnorderedList'))} />
        <B label="1. Lista" title="Lista numerada" onDown={act(() => exec('insertOrderedList'))} />
        <B label="❝" title="Cita" onDown={act(() => exec('formatBlock', 'BLOCKQUOTE'))} />
        <B label="{ }" title="Bloque de código" onDown={act(() => exec('formatBlock', 'PRE'))} />
        <B label="―" title="Línea divisoria" onDown={act(() => exec('insertHorizontalRule'))} />
        <span className="tp5-rte__sep" />
        <B label="▦ Tabla" title="Insertar tabla" onDown={act(insertTable)} />
        {inTable && (
          <span className="tp5-rte__tablebar" role="group" aria-label="Tabla">
            <B label="+ Fila" title="Agregar fila abajo" onDown={act(() => tableOp('rowBelow'))} />
            <B label="+ Columna" title="Agregar columna a la derecha" onDown={act(() => tableOp('colRight'))} />
            <B label="− Fila" title="Quitar fila" onDown={act(() => tableOp('delRow'))} />
            <B label="− Columna" title="Quitar columna" onDown={act(() => tableOp('delCol'))} />
            <B label="Encabezado" title="Primera fila como encabezado" onDown={act(() => tableOp('header'))} />
            <B label="🗑" title="Quitar tabla" onDown={act(() => tableOp('delTable'))} />
          </span>
        )}
      </div>
      {linkOpen && (
        <div className="tp5-rte__link">
          <input className="tp5-input" autoFocus value={linkUrl} aria-label="Dirección del enlace" onChange={e => setLinkUrl(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } if (e.key === 'Escape') setLinkOpen(false); }} />
          <button type="button" className="tp5-btn tp5-btn--primary tp5-btn--sm" onClick={applyLink}>Aplicar</button>
          <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" onClick={() => setLinkOpen(false)}>Cancelar</button>
        </div>
      )}
      <div ref={ref} className="tp5-rte__area tp5-scenario" contentEditable={!disabled} suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={ariaLabel}
        data-placeholder={placeholder} style={{ minHeight }}
        onInput={() => emit(false)} onBlur={() => emit(true)} onPaste={onPaste} onKeyUp={track} onMouseUp={track} />
      <span className="tp5-rte__hint">Las imágenes, menciones y paneles de Jira aparecen como bloques protegidos: se conservan tal cual al guardar.</span>
    </div>
  );
}
