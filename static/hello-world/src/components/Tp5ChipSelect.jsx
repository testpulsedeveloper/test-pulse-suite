/**
 * Tp5ChipSelect.jsx — multi-select of Test Pulse 5.0 (v4.49.0).
 *
 * Replaces the native `<select multiple>` of Configuración (it needed Ctrl / Cmd + click and,
 * inside the 5.0 layout, rendered as an empty box). The design shows:
 *  - the selected values as chips, each with ✕ to remove it;
 *  - a "+ Agregar" button that opens a small list with a search box where EVERY ROW is
 *    clickable (the checkbox is only a visual cue), so nobody has to aim at a tiny box.
 *
 * Props:
 *  - value:        array of selected values (strings).
 *  - options:      array of { value, label } to choose from.
 *  - onChange(next): receives the new array.
 *  - emptyText:    text shown when nothing is selected.
 *  - addLabel:     text of the add button (default "+ Agregar").
 *  - ariaLabel:    accessible name of the whole control.
 */
import React, { useEffect, useRef, useState } from 'react';

export default function Tp5ChipSelect({ value, options, onChange, emptyText, addLabel = '+ Agregar', ariaLabel }) {
  const selected = Array.isArray(value) ? value : [];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const boxRef = useRef(null);

  // Close the list when clicking outside of it or pressing Esc.
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const labelOf = (v) => (options.find(o => o.value === v) || {}).label || v;
  const toggle = (v) => onChange(selected.includes(v) ? selected.filter(x => x !== v) : [...selected, v]);
  const q = query.trim().toLowerCase();
  const visible = options.filter(o => !q || String(o.label).toLowerCase().includes(q));

  return (
    <div className="tp5-chipsel" ref={boxRef} role="group" aria-label={ariaLabel}>
      <div className="tp5-chipsel__chips">
        {selected.length === 0 && <span className="tp5-subtle tp5-small">{emptyText}</span>}
        {selected.map(v => (
          <span key={v} className="tp5-chipsel__chip">
            {labelOf(v)}
            <button type="button" aria-label={`Quitar ${labelOf(v)}`} title={`Quitar ${labelOf(v)}`} onClick={() => toggle(v)}>✕</button>
          </span>
        ))}
        <button type="button" className="tp5-chipsel__add" aria-expanded={open} onClick={() => { setOpen(o => !o); setQuery(''); }}>{addLabel}</button>
      </div>
      {open && (
        <div className="tp5-chipsel__pop" role="listbox" aria-multiselectable="true" aria-label={ariaLabel}>
          <input type="search" className="tp5-input" placeholder="Buscar…" value={query} autoFocus onChange={e => setQuery(e.target.value)} aria-label="Buscar tipo" />
          <div className="tp5-chipsel__list">
            {visible.length === 0 && <span className="tp5-subtle tp5-small" style={{ padding: '6px 8px' }}>Sin coincidencias.</span>}
            {visible.map(o => {
              const on = selected.includes(o.value);
              return (
                <button key={o.value} type="button" role="option" aria-selected={on} className={`tp5-chipsel__opt${on ? ' is-on' : ''}`} onClick={() => toggle(o.value)}>
                  <span className="tp5-chipsel__check" aria-hidden="true">{on ? '✓' : ''}</span>
                  <span className="tp5-ellipsis">{o.label}</span>
                </button>
              );
            })}
          </div>
          <div className="tp5-chipsel__foot">
            <span className="tp5-subtle tp5-small">{selected.length} seleccionado{selected.length === 1 ? '' : 's'}</span>
            <button type="button" className="tp5-btn tp5-btn--primary tp5-btn--sm" onClick={() => setOpen(false)}>Listo</button>
          </div>
        </div>
      )}
    </div>
  );
}
