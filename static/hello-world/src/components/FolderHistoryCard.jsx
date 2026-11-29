/**
 * @file FolderHistoryCard.jsx
 * @description Settings card "Historial de carpetas" (v4.36.0).
 *
 * Before every change to the folder tree of the repository, the server saves the version being
 * replaced (the newest 30 per project; see src/utils/folderHistory.js). This card lists those
 * versions and lets a project administrator bring one back:
 *   - "Recuperar faltantes": adds the folders of that version that are missing now. Nothing that
 *     exists now is changed or removed. This is the safe choice.
 *   - "Volver a esta versión": the tree becomes exactly that version (undoes later renames and
 *     moves, and removes folders created after it). Asks for confirmation.
 * Either way the current tree is saved to the history first, so a restore can be undone.
 * Test cases are never touched: they keep pointing at their folder id.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '../utils/queryClient';

// Same look as the other Settings cards.
const cardStyle = {
  background: 'var(--bg-surface, #161b22)',
  border: '1px solid var(--ds-border, #30363d)',
  borderRadius: '10px',
  padding: '1.5rem 1.75rem',
  boxShadow: '0 2px 8px rgba(0,0,0,0.1)'
};
const mutedStyle = { color: 'var(--text-secondary, #8b949e)', fontSize: '0.88rem' };
const linkBtn = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--jira-blue, #0C66E4)', fontSize: '0.82rem', fontWeight: 600 };

// What each operation in the history means, in the user's words.
const OP_LABELS = {
  create: 'Antes de crear una carpeta',
  rename: 'Antes de renombrar',
  move: 'Antes de mover',
  delete: 'Antes de eliminar',
  restore: 'Antes de restaurar desde el navegador',
  restoreVersion: 'Antes de restaurar una versión'
};

/**
 * @param {Object} props
 * @param {string} props.projectId - Project whose folders are shown.
 * @param {Function} props.addNotification - Toast helper of the app.
 * @param {Function} [props.onFoldersChanged] - Receives the new tree after a restore.
 */
export default function FolderHistoryCard({ projectId, addNotification, onFoldersChanged, v5 = false, projectKey = '' }) {
  const [versions, setVersions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  // Id of the version whose "Volver a esta versión" is waiting for the inline confirmation.
  // (window.confirm may be blocked inside the Forge iframe, so the card asks by itself.)
  const [confirmId, setConfirmId] = useState(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError('');
    try {
      const res = await invoke('getFolderHistory', { projectId });
      setVersions(Array.isArray(res?.versions) ? res.versions : []);
    } catch (e) {
      setError(e?.message || 'No se pudo leer el historial.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  const restore = async (version, mode) => {
    setBusyId(version.id);
    try {
      const res = await invoke('restoreFolderVersion', { projectId, snapshotId: version.id, mode });
      if (Array.isArray(res?.folders) && onFoldersChanged) onFoldersChanged(res.folders);
      const parts = [`${res?.added || 0} carpetas recuperadas`];
      if (mode === 'replace') parts.push(`${res?.removed || 0} quitadas`);
      addNotification({ type: 'success', title: 'Carpetas restauradas', description: `${parts.join(', ')}. La versión anterior quedó en el historial.` });
      await load();
    } catch (e) {
      addNotification({ type: 'error', title: 'No se pudo restaurar', description: e?.message });
    } finally {
      setBusyId(null);
    }
  };

  // Test Pulse 5.0 (v4.49.0): table of versions as in the approved board, same actions.
  if (v5) {
    const fmt = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
    return (
      <section className="tp5-card tp5-cfgcard">
        <div className="tp5-section__head" style={{ marginBottom: 0 }}>
          <h3 className="tp5-h2">Versiones del árbol de carpetas{projectKey ? ` · ${projectKey}` : ''}</h3>
          <span className="tp5-subtle tp5-small">Se guardan las últimas 30. Los borrados siempre generan versión.</span>
          <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" style={{ marginLeft: 'auto' }} onClick={load} disabled={loading}>{loading ? 'Cargando…' : 'Actualizar'}</button>
        </div>
        {error && <div className="tp5-warnbar" role="alert">{error}</div>}
        {!error && !loading && versions.length === 0 && <span className="tp5-subtle tp5-small">Aún no hay versiones guardadas. Se guardará una en el próximo cambio de carpetas.</span>}
        {versions.length > 0 && (
          <div className="tp5-table-wrap">
            <table className="tp5-table" style={{ minWidth: 0 }}>
              <thead><tr><th>Fecha</th><th>Cambio</th><th>Carpetas</th><th>Hecho por</th><th><span className="tp5-sr-only">Acciones</span></th></tr></thead>
              <tbody>
                {versions.map(version => (
                  <React.Fragment key={version.id}>
                    <tr>
                      <td className="tp5-nowrap">{fmt(version.savedAt)}</td>
                      <td>{OP_LABELS[version.op] || version.op}{version.op === 'delete' && <span className="tp5-loz tp5-loz--danger" style={{ marginLeft: 6 }}>BORRADO</span>}</td>
                      <td>{version.count}</td>
                      <td className="tp5-subtle-2">{version.byName || '—'}</td>
                      <td className="tp5-nowrap" style={{ textAlign: 'right' }}>
                        <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" disabled={!!busyId} onClick={() => restore(version, 'merge')} title="Solo agrega las carpetas que ya no están">{busyId === version.id ? 'Restaurando…' : 'Recuperar faltantes'}</button>{' '}
                        <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" disabled={!!busyId} onClick={() => setConfirmId(version.id)}>Volver a esta versión…</button>
                      </td>
                    </tr>
                    {confirmId === version.id && (
                      <tr><td colSpan={5}>
                        <div className="tp5-confirm">
                          <span>El árbol quedará exactamente como estaba en esta versión ({version.count} carpetas): se deshacen los cambios posteriores y se quitan las carpetas creadas después. Los casos no se modifican y el árbol actual queda en el historial.</span>
                          <button type="button" className="tp5-btn tp5-btn--primary tp5-btn--sm" disabled={!!busyId} onClick={() => { setConfirmId(null); restore(version, 'replace'); }}>Confirmar</button>
                          <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" onClick={() => setConfirmId(null)}>Cancelar</button>
                        </div>
                      </td></tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="tp5-infobox"><p style={{ margin: 0 }}>Protección activa: si una lectura de Jira falla, Test Pulse <strong>no</strong> guarda el árbol vacío. «Recuperar faltantes» solo agrega lo que falta; «Volver a esta versión» deja el árbol exactamente como estaba. Los casos de prueba no se modifican.</p></div>
      </section>
    );
  }

  return (
    <div className="glass" style={cardStyle}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.4rem' }}>
        <span style={{ fontSize: '1.3rem' }}>🗂️</span>
        <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: '600', color: 'var(--text-primary, #e6edf3)' }}>Historial de carpetas</h2>
        <button type="button" style={{ ...linkBtn, marginLeft: 'auto' }} onClick={load} disabled={loading}>{loading ? 'Cargando…' : 'Actualizar'}</button>
      </div>
      <p style={{ ...mutedStyle, marginTop: 0 }}>
        Antes de cada cambio en las carpetas del repositorio se guarda la versión anterior (las últimas 30).
        "Recuperar faltantes" solo agrega las carpetas que ya no están; "Volver a esta versión" deja el árbol exactamente como estaba.
        Los casos de prueba no se modifican.
      </p>
      {error && <div style={{ ...mutedStyle, color: '#F87168' }}>{error}</div>}
      {!error && !loading && versions.length === 0 && (
        <div style={mutedStyle}>Aún no hay versiones guardadas. Se guardará una en el próximo cambio de carpetas.</div>
      )}
      {versions.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {versions.map(version => (
            <div key={version.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--ds-border, #30363d)' }}>
              <strong style={{ fontSize: '0.86rem', color: 'var(--text-primary, #e6edf3)' }}>{new Date(version.savedAt).toLocaleString('es-MX')}</strong>
              <span style={mutedStyle}>{version.count} {version.count === 1 ? 'carpeta' : 'carpetas'}</span>
              <span style={mutedStyle}>{OP_LABELS[version.op] || version.op}{version.byName ? ` · ${version.byName}` : ''}</span>
              <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: '14px' }}>
                <button type="button" style={linkBtn} disabled={!!busyId} onClick={() => restore(version, 'merge')}>
                  {busyId === version.id ? 'Restaurando…' : 'Recuperar faltantes'}
                </button>
                <button type="button" style={{ ...linkBtn, color: '#F87168' }} disabled={!!busyId} onClick={() => setConfirmId(version.id)}>
                  Volver a esta versión
                </button>
              </span>
              {confirmId === version.id && (
                <div style={{ flexBasis: '100%', ...mutedStyle, display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <span>
                    El árbol quedará exactamente como estaba en esta versión ({version.count} carpetas): se deshacen los cambios
                    posteriores y se quitan las carpetas creadas después. Los casos no se modifican y el árbol actual queda en el historial.
                  </span>
                  <button type="button" className="btn-primary" style={{ fontSize: '0.8rem', padding: '0.25rem 0.7rem' }} disabled={!!busyId}
                    onClick={() => { setConfirmId(null); restore(version, 'replace'); }}>Confirmar</button>
                  <button type="button" className="btn-secondary" style={{ fontSize: '0.8rem', padding: '0.25rem 0.7rem' }} onClick={() => setConfirmId(null)}>Cancelar</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
