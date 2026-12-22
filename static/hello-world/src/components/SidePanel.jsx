/**
 * SidePanel.jsx — hide / show the LEFT side panel of a module (v8.21.0).
 *
 * Repositorio (folders), Planeación and Ejecución (plans and cycles), Calidad (board and scope) and
 * Ciclo de vida (initiatives) have a left panel. The person can hide it to give the content the
 * whole width, and show it again from a slim rail at the left edge. Inicio has no side panel.
 *
 * One choice for every module, remembered in this browser (localStorage), shared live between
 * the modules through a tiny store (no props to pass through the views):
 *   const [hidden, setHidden] = useSidePanelHidden();
 *   <aside style={hidden ? { display: 'none' } : undefined}> … </aside>
 *   <SidePanelToggle label="planes y ciclos" />
 * The panel is hidden with CSS, not unmounted, so what was typed in it (searches…) is kept.
 */
import React, { useSyncExternalStore } from 'react';

const KEY = 'tp5_side_hidden';
const listeners = new Set();
let hiddenNow = (() => { try { return localStorage.getItem(KEY) === '1'; } catch (_) { return false; } })();

const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const setHiddenAll = (value) => {
  hiddenNow = Boolean(value);
  try { localStorage.setItem(KEY, hiddenNow ? '1' : '0'); } catch (_) { /* private window: not remembered */ }
  listeners.forEach(fn => fn());
};

/** [hidden, setHidden] — the same value in every module. */
export function useSidePanelHidden() {
  const hidden = useSyncExternalStore(subscribe, () => hiddenNow);
  return [hidden, setHiddenAll];
}

/**
 * Thin strip placed right AFTER the side panel (a sibling, so it never covers the panel's own
 * buttons and the panel's scroll does not clip it). Its round button hides the panel ("‹") or,
 * when hidden, shows it again ("›").
 */
export function SidePanelToggle({ label = 'panel lateral' }) {
  const [hidden, setHidden] = useSidePanelHidden();
  return (
    <div className={`tp5-sidetoggle${hidden ? ' is-hidden' : ''}`}>
      <button type="button" className="tp5-sidetoggle__btn" aria-expanded={!hidden}
        aria-label={hidden ? `Mostrar ${label}` : `Ocultar ${label}`} title={hidden ? `Mostrar ${label}` : `Ocultar ${label}`}
        onClick={() => setHidden(!hidden)}>{hidden ? '›' : '‹'}</button>
    </div>
  );
}
