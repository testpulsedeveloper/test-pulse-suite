/**
 * adfEditor.js — converts Jira's rich format (ADF) to the HTML of Test Pulse's rich editor and
 * back, WITHOUT losing anything (v5.4.0).
 *
 * Before v5.4.0 the test case description was edited as plain text, so tables, images, links…
 * (for example a table written by Rovo) were destroyed on save. Now:
 *   - editable nodes (paragraphs, headings, lists, quotes, code blocks, rules, TABLES, and text
 *     with bold / italic / underline / strike / code / link) become normal HTML the person edits;
 *   - every other node (images and files, mentions, emojis, panels, expands, status, dates,
 *     task lists, macros…) becomes a PROTECTED block: shown with a label, not editable inside,
 *     and turned back into the exact original ADF node on save (it travels in `data-adf`);
 *   - unknown text styles (colour, sub / superscript…) travel in `data-marks` and come back too.
 *
 * Security: text is always HTML-escaped; links keep only http(s) / mailto addresses; pasted HTML
 * is rebuilt through ADF, so scripts, styles and unknown tags never reach the editor.
 * Works on any DOM (browser); `adfToEditorHtml` is pure and unit tested.
 */

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const enc = (o) => encodeURIComponent(JSON.stringify(o));
const dec = (s) => { try { return JSON.parse(decodeURIComponent(s)); } catch (_) { return null; } };
const SAFE_URL = /^(https?:|mailto:)/i;
const KNOWN_MARKS = { strong: 'strong', em: 'em', underline: 'u', strike: 's', code: 'code' };

/** Short label of a protected node, so the person knows what is there. */
const opaqueLabel = (n) => {
  const t = n?.type;
  if (t === 'mediaSingle' || t === 'mediaGroup' || t === 'media' || t === 'mediaInline') return '🖼 Imagen o archivo adjunto';
  if (t === 'mention') return `@${n.attrs?.text?.replace(/^@/, '') || 'mención'}`;
  if (t === 'emoji') return n.attrs?.text || n.attrs?.shortName || '🙂';
  if (t === 'inlineCard' || t === 'blockCard' || t === 'embedCard') return `🔗 ${n.attrs?.url || 'enlace'}`;
  if (t === 'status') return `[${n.attrs?.text || 'estado'}]`;
  if (t === 'date') { const d = new Date(Number(n.attrs?.timestamp)); return Number.isNaN(d.getTime()) ? '📅 fecha' : `📅 ${d.toISOString().slice(0, 10)}`; }
  if (t === 'panel') return `Panel ${n.attrs?.panelType || ''}: ${plainOf(n).slice(0, 80)}`;
  if (t === 'expand' || t === 'nestedExpand') return `▸ ${n.attrs?.title || 'Sección desplegable'}`;
  if (t === 'taskList') return `☐ Lista de tareas (${(n.content || []).length})`;
  if (t === 'decisionList') return 'Decisiones';
  if (t === 'layoutSection') return 'Columnas';
  if (/extension/i.test(String(t))) return `Macro: ${n.attrs?.extensionKey || n.attrs?.title || 'contenido especial'}`;
  return `Contenido especial (${t || 'desconocido'})`;
};
const plainOf = (n) => (n?.type === 'text' ? n.text || '' : (n?.content || []).map(plainOf).join(' ')).replace(/\s+/g, ' ').trim();

const INLINE_OPAQUE = new Set(['mention', 'emoji', 'inlineCard', 'status', 'date', 'mediaInline', 'placeholder', 'inlineExtension']);

/** Inline ADF nodes → HTML. */
function inlineHtml(nodes) {
  return (nodes || []).map(n => {
    if (!n) return '';
    if (n.type === 'hardBreak') return '<br>';
    if (n.type !== 'text') {
      return `<span class="adf-opaque-inline" contenteditable="false" data-adf="${enc(n)}">${esc(opaqueLabel(n))}</span>`;
    }
    let html = esc(n.text);
    const extra = [];
    for (const m of n.marks || []) {
      if (KNOWN_MARKS[m.type]) html = `<${KNOWN_MARKS[m.type]}>${html}</${KNOWN_MARKS[m.type]}>`;
      else if (m.type === 'link' && SAFE_URL.test(String(m.attrs?.href || ''))) html = `<a href="${esc(m.attrs.href)}" data-attrs="${enc(m.attrs)}">${html}</a>`;
      else extra.push(m);
    }
    return extra.length ? `<span data-marks="${enc(extra)}">${html}</span>` : html;
  }).join('');
}

/** Block ADF nodes → HTML. */
function blockHtml(nodes) {
  return (nodes || []).map(n => {
    if (!n) return '';
    switch (n.type) {
      case 'paragraph': { const inner = inlineHtml(n.content); return `<p>${inner || '<br>'}</p>`; }
      case 'heading': { const l = Math.min(6, Math.max(1, Number(n.attrs?.level) || 2)); return `<h${l}>${inlineHtml(n.content) || '<br>'}</h${l}>`; }
      case 'bulletList': return `<ul>${(n.content || []).map(li => `<li>${blockHtml(li.content)}</li>`).join('')}</ul>`;
      case 'orderedList': { const s = Number(n.attrs?.order) > 1 ? ` start="${Number(n.attrs.order)}"` : ''; return `<ol${s}>${(n.content || []).map(li => `<li>${blockHtml(li.content)}</li>`).join('')}</ol>`; }
      case 'blockquote': return `<blockquote>${blockHtml(n.content)}</blockquote>`;
      case 'codeBlock': return `<pre data-lang="${esc(n.attrs?.language || '')}"><code>${esc((n.content || []).map(t => t.text || '').join(''))}</code></pre>`;
      case 'rule': return '<hr>';
      case 'table': return `<table data-attrs="${enc(n.attrs || {})}"><tbody>${(n.content || []).map(row => `<tr>${(row.content || []).map(cell => {
        const tag = cell.type === 'tableHeader' ? 'th' : 'td';
        const a = cell.attrs || {};
        const span = `${Number(a.colspan) > 1 ? ` colspan="${Number(a.colspan)}"` : ''}${Number(a.rowspan) > 1 ? ` rowspan="${Number(a.rowspan)}"` : ''}`;
        return `<${tag}${span} data-attrs="${enc(a)}">${blockHtml(cell.content) || '<p><br></p>'}</${tag}>`;
      }).join('')}</tr>`).join('')}</tbody></table>`;
      default:
        return `<div class="adf-opaque" contenteditable="false" data-adf="${enc(n)}">${esc(opaqueLabel(n))}</div>`;
    }
  }).join('');
}

/** ADF document (or string / null) → editor HTML. */
export function adfToEditorHtml(doc) {
  if (!doc) return '<p><br></p>';
  if (typeof doc === 'string') return doc.split('\n').map(l => `<p>${esc(l) || '<br>'}</p>`).join('');
  return blockHtml(doc.content) || '<p><br></p>';
}

// ── HTML (DOM) → ADF ──────────────────────────────────────────────────────────────────────────

const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER']);
const isBlockEl = (el) => el && el.nodeType === 1 && (BLOCK_TAGS.has(el.nodeName) || el.classList?.contains('adf-opaque'));
const sameMarks = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);

/** Inline children of an element → ADF inline nodes (marks accumulated from parents). */
function inlinesOf(el, marks = []) {
  const out = [];
  const push = (node) => {
    const last = out[out.length - 1];
    if (node.type === 'text' && last?.type === 'text' && sameMarks(last.marks, node.marks)) last.text += node.text;
    else out.push(node);
  };
  for (const child of Array.from(el.childNodes || [])) {
    if (child.nodeType === 3) {
      const text = String(child.nodeValue || '').replace(/ /g, ' ').replace(/[\r\n]+/g, ' ');
      if (text) push(marks.length ? { type: 'text', text, marks: marks.map(m => ({ ...m })) } : { type: 'text', text });
      continue;
    }
    if (child.nodeType !== 1) continue;
    const tag = child.nodeName;
    if (child.classList?.contains('adf-opaque-inline')) { const n = dec(child.getAttribute('data-adf')); if (n) out.push(n); continue; }
    if (tag === 'BR') { out.push({ type: 'hardBreak' }); continue; }
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE') continue;
    let m = marks;
    const add = (mk) => { if (!m.some(x => x.type === mk.type)) m = [...m, mk]; };
    if (tag === 'STRONG' || tag === 'B') add({ type: 'strong' });
    else if (tag === 'EM' || tag === 'I') add({ type: 'em' });
    else if (tag === 'U' || tag === 'INS') add({ type: 'underline' });
    else if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') add({ type: 'strike' });
    else if (tag === 'CODE') add({ type: 'code' });
    else if (tag === 'A') {
      const href = String(child.getAttribute('href') || '');
      const attrs = dec(child.getAttribute('data-attrs') || '') || {};
      if (SAFE_URL.test(href)) add({ type: 'link', attrs: { ...attrs, href } });
    } else if (tag === 'SPAN' && child.getAttribute('data-marks')) {
      (dec(child.getAttribute('data-marks')) || []).forEach(add);
    }
    if (isBlockEl(child)) { // a block inside inline content (pasted) → a line break + its text
      if (out.length) out.push({ type: 'hardBreak' });
    }
    inlinesOf(child, m).forEach(push);
  }
  return out;
}

const paragraph = (content) => ({ type: 'paragraph', content: (content || []).filter(n => !(n.type === 'text' && !n.text)) });

/** Block children of an element → ADF block nodes. Loose inline content becomes paragraphs. */
function blocksOf(el) {
  const out = [];
  let loose = [];
  const flush = () => {
    if (loose.length) {
      const wrap = { childNodes: loose };
      const content = inlinesOf(wrap);
      if (content.length && !(content.length === 1 && content[0].type === 'text' && !content[0].text.trim())) out.push(paragraph(content));
      loose = [];
    }
  };
  for (const child of Array.from(el.childNodes || [])) {
    if (!isBlockEl(child)) { loose.push(child); continue; }
    flush();
    const b = blockOf(child);
    if (Array.isArray(b)) out.push(...b); else if (b) out.push(b);
  }
  flush();
  return out;
}

/** One block element → ADF node (or several). */
function blockOf(el) {
  if (el.classList?.contains('adf-opaque')) return dec(el.getAttribute('data-adf'));
  const tag = el.nodeName;
  if (/^H[1-6]$/.test(tag)) return { type: 'heading', attrs: { level: Number(tag[1]) }, content: inlinesOf(el) };
  if (tag === 'P') return paragraph(inlinesOf(el));
  if (tag === 'HR') return { type: 'rule' };
  if (tag === 'PRE') {
    const text = String(el.textContent || '').replace(/\n$/, '');
    const lang = el.getAttribute('data-lang');
    return { type: 'codeBlock', ...(lang ? { attrs: { language: lang } } : {}), content: text ? [{ type: 'text', text }] : [] };
  }
  if (tag === 'BLOCKQUOTE') { const c = blocksOf(el).filter(b => b.type === 'paragraph' || b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'codeBlock'); return { type: 'blockquote', content: c.length ? c : [paragraph([])] }; }
  if (tag === 'UL' || tag === 'OL') {
    const items = Array.from(el.childNodes || []).filter(c => c.nodeType === 1 && c.nodeName === 'LI').map(li => {
      let content = blocksOf(li).filter(b => ['paragraph', 'bulletList', 'orderedList', 'codeBlock', 'mediaSingle'].includes(b.type));
      if (!content.length || content[0].type !== 'paragraph') content = [paragraph([]), ...content];
      return { type: 'listItem', content };
    });
    if (!items.length) return null;
    const start = Number(el.getAttribute('start'));
    return tag === 'OL' ? { type: 'orderedList', attrs: { order: start > 1 ? start : 1 }, content: items } : { type: 'bulletList', content: items };
  }
  if (tag === 'TABLE') {
    const rows = Array.from(el.querySelectorAll ? el.querySelectorAll('tr') : []).filter(tr => tr.closest('table') === el).map(tr => ({
      type: 'tableRow',
      content: Array.from(tr.childNodes).filter(c => c.nodeType === 1 && (c.nodeName === 'TD' || c.nodeName === 'TH')).map(cell => {
        const attrs = { ...(dec(cell.getAttribute('data-attrs') || '') || {}) };
        const cs = Number(cell.getAttribute('colspan')); const rs = Number(cell.getAttribute('rowspan'));
        if (cs > 1) attrs.colspan = cs; else delete attrs.colspan;
        if (rs > 1) attrs.rowspan = rs; else delete attrs.rowspan;
        const content = blocksOf(cell).filter(b => b.type !== 'table');
        return { type: cell.nodeName === 'TH' ? 'tableHeader' : 'tableCell', attrs, content: content.length ? content : [paragraph([])] };
      })
    })).filter(r => r.content.length);
    if (!rows.length) return null;
    return { type: 'table', attrs: { isNumberColumnEnabled: false, layout: 'default', ...(dec(el.getAttribute('data-attrs') || '') || {}) }, content: rows };
  }
  // DIV, SECTION, LI used as a line, THEAD/TBODY outside a table… → their blocks.
  const inner = blocksOf(el);
  return inner.length ? inner : paragraph([]);
}

/** Editor element (or any DOM element) → ADF document. Never returns an empty document. */
export function editorDomToAdf(root) {
  const content = blocksOf(root).filter(Boolean);
  return { type: 'doc', version: 1, content: content.length ? content : [paragraph([])] };
}

/** Pasted HTML → safe editor HTML (rebuilt through ADF: no scripts, styles or unknown tags). */
export function cleanPastedHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  return adfToEditorHtml(editorDomToAdf(doc.body));
}

/** True when the ADF has nothing but empty paragraphs. */
export const isAdfEmpty = (adf) => !adf || !(adf.content || []).some(n => n.type !== 'paragraph' || (n.content || []).some(c => c.type !== 'text' || c.text.trim()));
