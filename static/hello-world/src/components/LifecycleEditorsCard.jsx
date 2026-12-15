/**
 * @file LifecycleEditorsCard.jsx
 * @description Settings card "Editores de Lifecycle" (v4.19.0).
 *
 * Everybody in the project can SEE the Lifecycle tab. This card is where a project administrator
 * picks the people who can also CHANGE it (create initiatives, add or edit deliverables). The
 * list is stored by the backend per project, so no Jira group is needed.
 *
 * How it works:
 *   - On mount it loads the current list with the `getLifecycleEditors` resolver.
 *   - Typing in the search box looks people up with the existing `searchAssignableUsers`
 *     resolver (the same one used to assign testers), 300 ms after the last keystroke.
 *   - Adding or removing a person saves the whole list at once with `saveLifecycleEditors`.
 *     The backend checks again that the caller administers the project.
 *   - Teams (Dev, QA, UAT) are managed in their own card since v4.25.0 (LifecycleTeamsCard):
 *     being in a team does not give edit rights.
 */

import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '../utils/queryClient';



export default function LifecycleEditorsCard({ projectId, addNotification }) {
  const [editors, setEditors] = useState([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  // Sequence number of the latest search, so a slow old answer never replaces a newer one.
  const searchSeqRef = useRef(0);

  // Load the current editors when the card opens or the project changes.
  useEffect(() => {
    if (!projectId) return undefined;
    let cancelled = false;
    setLoading(true);
    invoke('getLifecycleEditors', { projectId })
      .then(res => {
        if (cancelled) return;
        setEditors(res?.editors || []);
        setCanManage(Boolean(res?.canManage));
      })
      .catch(() => { if (!cancelled) setEditors([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId]);

  // Search people while typing (debounced). Fewer than 2 characters clears the results.
  useEffect(() => {
    const text = query.trim();
    if (text.length < 2 || !projectId) {
      setResults([]);
      setSearching(false);
      return undefined;
    }
    const seq = ++searchSeqRef.current;
    setSearching(true);
    const timer = setTimeout(() => {
      invoke('searchAssignableUsers', { projectId, query: text, markOutside: true })
        .then(users => { if (seq === searchSeqRef.current) setResults(Array.isArray(users) ? users : []); })
        .catch(() => { if (seq === searchSeqRef.current) setResults([]); })
        .finally(() => { if (seq === searchSeqRef.current) setSearching(false); });
    }, 300);
    return () => clearTimeout(timer);
  }, [query, projectId]);

  /** Saves the new list; on error the previous list is shown again. */
  const saveEditors = async (nextEditors, successTitle) => {
    const previous = editors;
    setEditors(nextEditors);
    setSaving(true);
    try {
      const res = await invoke('saveLifecycleEditors', { projectId, editors: nextEditors });
      setEditors(res?.editors || nextEditors);
      addNotification({ type: 'success', title: successTitle });
    } catch (error) {
      setEditors(previous);
      addNotification({ type: 'error', title: 'No se pudo guardar la lista de editores', description: error?.message || String(error || '') });
    } finally {
      setSaving(false);
    }
  };

  const addEditor = (user) => {
    if (editors.some(editor => editor.accountId === user.accountId)) return;
    setQuery('');
    setResults([]);
    saveEditors(
      [...editors, { accountId: user.accountId, displayName: user.displayName, avatarUrl: user.avatarUrl || '', team: '' }],
      `${user.displayName} ahora puede editar Lifecycle`
    );
  };

  const removeEditor = (user) => saveEditors(
    editors.filter(editor => editor.accountId !== user.accountId),
    `${user.displayName} ya no puede editar Lifecycle`
  );

  // People found that are not editors yet.
  const candidates = results.filter(user => !editors.some(editor => editor.accountId === user.accountId));

  // Test Pulse 5.0 (v4.49.0): same data and actions, laid out as in the approved board.
  return (
      <section className="tp5-card tp5-cfgcard">
        {canManage && (
          <div className="tp5-cfgsearch">
            <input type="search" className="tp5-input" value={query} disabled={saving} placeholder="Busca a una persona por nombre para agregarla"
              aria-label="Buscar persona para agregar como editor" onChange={(event) => setQuery(event.target.value)} />
            {query.trim().length >= 2 && (
              <div className="tp5-cfgsearch__results">
                {searching && <span className="tp5-subtle tp5-small">Buscando…</span>}
                {!searching && candidates.length === 0 && <span className="tp5-subtle tp5-small">Sin resultados.</span>}
                {!searching && candidates.map(user => (
                  <button key={user.accountId} type="button" className="tp5-cfgperson tp5-cfgperson--pick" disabled={saving} onClick={() => addEditor(user)}>
                    <span className="tp5-avatar" aria-hidden="true">{String(user.displayName || '?').charAt(0).toUpperCase()}</span>
                    <span className="tp5-strong">{user.displayName}</span>{user.outside && <span className="tp5-subtle tp5-small" title="No aparece como asignable en este proyecto de Jira"> · fuera del proyecto</span>}<span className="tp5-link" style={{ marginLeft: 'auto' }}>Agregar</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {loading ? <span className="tp5-subtle tp5-small">Cargando editores…</span> : (
          <div className="tp5-cfglist">
            {editors.length === 0 && <span className="tp5-subtle tp5-small">Aún no hay editores: por ahora solo los administradores pueden hacer cambios.</span>}
            {editors.map(editor => (
              <div key={editor.accountId} className="tp5-cfgperson">
                <span className="tp5-avatar" aria-hidden="true">{String(editor.displayName || '?').charAt(0).toUpperCase()}</span>
                <span className="tp5-strong">{editor.displayName}</span>
                <span className="tp5-subtle tp5-small">Editor</span>
                {canManage && <button type="button" className="tp5-link tp5-link--danger" style={{ marginLeft: 'auto' }} disabled={saving} onClick={() => removeEditor(editor)} aria-label={`Quitar a ${editor.displayName}`}>Quitar</button>}
              </div>
            ))}
          </div>
        )}
        <span className="tp5-subtle tp5-small">Los administradores del proyecto siempre pueden editar. {canManage ? 'Solo un administrador cambia esta lista.' : 'Solo un administrador del proyecto puede cambiar esta lista.'}</span>
      </section>
    );
}
