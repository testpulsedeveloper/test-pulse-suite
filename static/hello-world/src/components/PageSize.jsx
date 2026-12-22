/**
 * PageSize.jsx — "Mostrar 25 / 50 / 100 / Todos" for the case lists (v8.22.0).
 *
 * Ejecución and Planeación show their case lists in pages. The person picks how many rows a page
 * has; the choice is shared by both lists and remembered in this browser (localStorage).
 *   const size = readPageSize();             // 25 | 50 | 100 | 'ALL'
 *   <PageSizePager total={n} page={p} size={size} onPage={setP} onSize={s => { savePageSize(s); … }} />
 */
import React from 'react';

export const PAGE_SIZE_KEY = 'tp5_page_size';
export const PAGE_SIZES = [25, 50, 100, 'ALL'];

/** Saved size, or 25. */
export function readPageSize() {
  try {
    const v = localStorage.getItem(PAGE_SIZE_KEY);
    if (v === 'ALL') return 'ALL';
    const n = Number(v);
    return PAGE_SIZES.includes(n) ? n : 25;
  } catch (_) { return 25; }
}

export function savePageSize(size) {
  try { localStorage.setItem(PAGE_SIZE_KEY, String(size)); } catch (_) { /* private window: not remembered */ }
}

/** Rows of one page of `list` (all of them with 'ALL'). Page is clamped to the last page. */
export function pageOf(list, page, size) {
  if (size === 'ALL') return { rows: list, page: 1, pages: 1 };
  const pages = Math.max(1, Math.ceil(list.length / size));
  const p = Math.min(Math.max(1, page), pages);
  return { rows: list.slice((p - 1) * size, p * size), page: p, pages };
}

/** "1–25 de 80 · Mostrar [25 ▾] · Anterior · Siguiente". Hidden when the list is short. */
export function PageSizePager({ total, page, size, onPage, onSize }) {
  if (total <= PAGE_SIZES[0]) return null;
  const pages = size === 'ALL' ? 1 : Math.max(1, Math.ceil(total / size));
  const first = size === 'ALL' ? 1 : (page - 1) * size + 1;
  const last = size === 'ALL' ? total : Math.min(page * size, total);
  return (
    <div className="tp5-pager">
      <span>{first}–{last} de {total}</span>
      <label className="tp5-inline-field">Mostrar
        <select className="tp5-select" value={String(size)} onChange={e => onSize(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))}>
          {PAGE_SIZES.map(s => <option key={s} value={String(s)}>{s === 'ALL' ? 'Todos' : s}</option>)}
        </select>
      </label>
      {pages > 1 && (
        <span className="tp5-pager__btns">
          <button type="button" className="tp5-chip" disabled={page <= 1} onClick={() => onPage(page - 1)}>Anterior</button>
          <button type="button" className="tp5-chip" disabled={page >= pages} onClick={() => onPage(page + 1)}>Siguiente</button>
        </span>
      )}
    </div>
  );
}
