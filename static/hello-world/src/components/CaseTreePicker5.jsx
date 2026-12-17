/**
 * CaseTreePicker5.jsx — "Agregar casos" of Planeación 5.0 as the Repositorio folder tree (v5.6.0).
 *
 * Shows the cases that can still be added to the cycle inside the same folder tree as the
 * Repositorio, so people pick by folder the way they organise their cases:
 *   - every folder has a checkbox that selects ALL the available cases of the folder and of its
 *     subfolders (it shows "partly selected" when only some are);
 *   - folders open and close with the chevron; while searching, every folder with a match opens;
 *   - cases and folders can be DRAGGED onto the "En el ciclo" list (Planeación handles the drop):
 *     dragging a selected case drags the whole selection, dragging a folder drags its cases.
 *
 * v5.7.1: EVERY folder of the Repositorio is shown, as in the Repositorio itself. A folder with
 * nothing to add (empty, all its cases already in the cycle, or none matching the filters) is
 * dimmed and its checkbox is off. Cases without a folder go under "Sin carpeta" (only when there
 * are some). Large folders show 200 cases first ("Mostrar más") to keep it fast.
 *
 * Props:
 *   folders      — [{ id, name, parentId }] of the project (same list as the Repositorio)
 *   cases        — available test cases, already filtered (priority, type, search)
 *   selectedIds  — Set of selected case ids (strings)
 *   onToggle     — (ids: string[], checked: boolean) => void
 *   getExecVal   — case → 'manual' / 'automatizado' text (from the app)
 *   searching    — true while there is a search text: folders with matches open by themselves and
 *                  the others are hidden (v8.1.0)
 */
import React, { useMemo, useState } from 'react';

// MIME type of the drag payload: only Test Pulse drop zones accept it.
export const TP_CASES_DRAG_TYPE = 'application/x-testpulse-cases';
const NONE = '__none__';
const PAGE = 200;
// While searching every folder with matches is open, so each one draws fewer cases at first.
const SEARCH_PAGE = 50;

/** Puts the dragged case ids on the drag event (also as text, for browsers that need it). */
export const setDragCases = (event, ids) => {
  const payload = JSON.stringify(ids.map(String));
  try { event.dataTransfer.setData(TP_CASES_DRAG_TYPE, payload); } catch (_) { /* old browsers */ }
  try { event.dataTransfer.setData('text/plain', `testpulse-cases:${payload}`); } catch (_) { /* ignore */ }
  event.dataTransfer.effectAllowed = 'copy';
};

/** Reads the case ids of a drop, or [] when the drop does not come from Test Pulse. */
export const getDragCases = (event) => {
  try {
    const raw = event.dataTransfer.getData(TP_CASES_DRAG_TYPE)
      || String(event.dataTransfer.getData('text/plain') || '').replace(/^testpulse-cases:/, '');
    const ids = JSON.parse(raw);
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch (_) { return []; }
};

const FolderIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /></svg>
);

export default function CaseTreePicker5({ folders, cases, selectedIds, onToggle, getExecVal, searching }) {
  const [open, setOpen] = useState({});        // folderId → true when expanded
  const [shown, setShown] = useState({});      // folderId → how many cases are rendered

  // Tree maps, rebuilt only when folders or the available cases change.
  const tree = useMemo(() => {
    const known = new Set((folders || []).map(f => String(f.id)));
    const children = new Map();
    (folders || []).forEach(f => {
      const parent = f.parentId && known.has(String(f.parentId)) ? String(f.parentId) : '';
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(f);
    });
    children.forEach(list => list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es')));
    const direct = new Map();
    (cases || []).forEach(tc => {
      const fid = tc.folderId && known.has(String(tc.folderId)) ? String(tc.folderId) : NONE;
      if (!direct.has(fid)) direct.set(fid, []);
      direct.get(fid).push(tc);
    });
    // Every available case id under a folder (its own cases + all subfolders), post-order.
    const deep = new Map();
    const walk = (fid) => {
      const ids = (direct.get(fid) || []).map(tc => String(tc.id));
      (children.get(fid) || []).forEach(ch => { ids.push(...walk(String(ch.id))); });
      deep.set(fid, ids);
      return ids;
    };
    walk('');
    deep.set(NONE, (direct.get(NONE) || []).map(tc => String(tc.id)));
    return { children, direct, deep };
  }, [folders, cases]);

  // What was opened or closed while searching is remembered apart ("s:" keys), so clearing the
  // search brings the tree back as it was.
  const openKey = (fid) => (searching ? `s:${fid}` : fid);
  const isOpen = (fid) => open[openKey(fid)] ?? Boolean(searching);
  const toggleOpen = (fid) => setOpen(prev => ({ ...prev, [openKey(fid)]: !isOpen(fid) }));

  const caseRow = (tc, level) => {
    const id = String(tc.id);
    const auto = String(getExecVal ? getExecVal(tc) : '').includes('auto');
    return (
      <div key={id} className="tp5-ctree__row tp5-ctree__case" style={{ paddingLeft: 10 + level * 18 }} draggable
        onDragStart={(e) => setDragCases(e, selectedIds.has(id) ? [...selectedIds] : [id])}
        title="Arrastra al ciclo para agregarlo (si está seleccionado, se arrastra toda la selección)">
        <input type="checkbox" aria-label={`Seleccionar ${tc.key}`} checked={selectedIds.has(id)} onChange={e => onToggle([id], e.target.checked)} />
        <span className="tp5-mono tp5-key">{tc.key}</span>
        <span className={`tp5-loz ${auto ? 'tp5-loz--brand' : 'tp5-loz--neutral'}`}>{auto ? 'AUTO' : 'MANUAL'}</span>
        <span className="tp5-ellipsis tp5-ctree__summary" title={tc.summary}>{tc.summary}</span>
        <span className="tp5-subtle-2 tp5-ctree__prio">{tc.rawFields?.priority?.name || ''}</span>
      </div>
    );
  };

  const folderRow = (f, level, label) => {
    const fid = f ? String(f.id) : NONE;
    const ids = tree.deep.get(fid) || [];
    if (!f && ids.length === 0) return null; // "Sin carpeta" only when it has cases
    const empty = ids.length === 0;
    if (empty && searching) return null; // no match in this folder nor in its subfolders
    const picked = ids.filter(id => selectedIds.has(id)).length;
    const all = picked === ids.length;
    const kids = f ? (tree.children.get(fid) || []) : [];
    const own = tree.direct.get(fid) || [];
    const expanded = isOpen(fid);
    const step = searching ? SEARCH_PAGE : PAGE;
    const limit = Math.max(shown[fid] || 0, step);
    return (
      <div key={fid} role="group">
        <div className={`tp5-ctree__row tp5-ctree__folder${empty ? ' is-empty' : ''}`} style={{ paddingLeft: 4 + level * 18 }} draggable={!empty}
          onDragStart={(e) => setDragCases(e, ids)}
          title={empty ? 'Sin casos por agregar: la carpeta está vacía, sus casos ya están en el ciclo o no coinciden con los filtros' : 'Arrastra la carpeta al ciclo para agregar todos sus casos'}>
          <button type="button" className="tp5-folder__chev" aria-expanded={expanded} aria-label={expanded ? `Contraer ${label}` : `Expandir ${label}`} onClick={() => toggleOpen(fid)}>
            <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" style={{ transform: expanded ? 'rotate(90deg)' : 'none' }}><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          <input type="checkbox" aria-label={`Seleccionar los ${ids.length} casos de ${label}`} checked={!empty && all} disabled={empty}
            ref={el => { if (el) el.indeterminate = picked > 0 && !all; }}
            onChange={e => onToggle(ids, e.target.checked)} />
          <FolderIcon />
          <button type="button" className="tp5-ctree__name tp5-ellipsis" title={label} onClick={() => toggleOpen(fid)}>{label}</button>
          <span className="tp5-ctree__count">{picked ? `${picked}/` : ''}{ids.length}</span>
        </div>
        {expanded && (
          <>
            {kids.map(ch => folderRow(ch, level + 1, ch.name))}
            {own.slice(0, limit).map(tc => caseRow(tc, level + 1))}
            {own.length > limit && (
              <button type="button" className="tp5-link tp5-ctree__more" style={{ marginLeft: 28 + (level + 1) * 18 }}
                onClick={() => setShown(prev => ({ ...prev, [fid]: limit + step }))}>
                Mostrar más ({own.length - limit} restantes)
              </button>
            )}
          </>
        )}
      </div>
    );
  };

  const roots = tree.children.get('') || [];
  const empty = (cases || []).length === 0;
  return (
    <div className="tp5-ctree" role="tree" aria-label="Casos disponibles por carpeta">
      {empty && (searching || roots.length === 0) && <span className="tp5-subtle tp5-small" style={{ padding: 12 }}>{searching ? 'Ningún caso disponible coincide con la búsqueda.' : 'No hay casos disponibles con estos filtros.'}</span>}
      {roots.map(f => folderRow(f, 0, f.name))}
      {folderRow(null, 0, 'Sin carpeta')}
    </div>
  );
}
