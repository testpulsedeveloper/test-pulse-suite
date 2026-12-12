/**
 * @file CaseIndexCard.jsx
 * @description Settings card "Índice de casos (Forge SQL)" (v7.0.0). Superusers manage every
 * project; since v7.7.0 a project admin manages the index of the project open in Test Pulse.
 *
 * Test Pulse can answer the case repository from a copy kept in Forge SQL instead of searching
 * Jira every time (each Jira search costs 1 point per case and the site has a points quota).
 * This card is how a superuser runs the migration project by project:
 *   1. "Construir índice" copies the project's cases from Jira. Big projects take several steps;
 *      the scheduled trigger continues every 5 minutes, or "Continuar ahora" runs the next step.
 *   2. When the state is LISTO, "Activar lectura" makes the repository read from the index.
 *   3. "Desactivar lectura" is the rollback: the repository reads from Jira again at once.
 * The server checks the permission on every call (src/index.js, requireCaseIndexAdmin): superuser,
 * or admin of the target project.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '../utils/queryClient';

// How each server state is shown.
const STATUS_LABELS = {
  ready: ['LISTO', 'tp5-loz--success'],
  building: ['CARGANDO', 'tp5-loz--info'],
  error: ['ERROR', 'tp5-loz--danger'],
  off: ['SIN CONSTRUIR', 'tp5-loz--neutral']
};

/** SQL datetime (UTC) → local date and time, or a dash. */
function fmt(value) {
  if (!value) return '—';
  const ms = Date.parse(`${String(value).replace(' ', 'T')}Z`);
  if (!Number.isFinite(ms)) return String(value);
  return new Date(ms).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
}

/**
 * @param {Object} props
 * @param {string} props.projectId - Project open in Test Pulse (target of "Construir índice").
 * @param {string} [props.projectKey] - Its key, for the labels.
 * @param {Function} props.addNotification - Toast helper of the app.
 */
export default function CaseIndexCard({ projectId, projectKey = '', addNotification }) {
  const [states, setStates] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Project id whose action is running (one at a time, to keep the steps easy to follow).
  const [busy, setBusy] = useState(null);

  // Same toast shape as the other Settings cards: { type, title, description }.
  const notify = (description, type = 'success') => {
    if (typeof addNotification === 'function') {
      addNotification({ type, title: type === 'error' ? 'Índice de casos: no se completó' : 'Índice de casos', description });
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      // v7.7.0: the open project is sent so a project admin (not a superuser) gets its state.
      const res = await invoke('getCaseIndexStatus', projectId ? { targetProjectId: String(projectId) } : {});
      if (!res?.ok) throw new Error(res?.error || 'No se pudo leer el estado del índice.');
      setStates(res.states || []);
    } catch (err) {
      setError(String(err?.message || err).replace(/^FORBIDDEN:\s*/, ''));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  /** Runs one admin action and shows its result in the table. */
  const run = async (targetProjectId, resolverName, payload, successMessage) => {
    setBusy(targetProjectId);
    try {
      const res = await invoke(resolverName, { targetProjectId, ...payload });
      if (!res?.ok) {
        notify(res?.error || res?.step?.error || 'La operación no se completó.', 'error');
      } else {
        notify(typeof successMessage === 'function' ? successMessage(res) : successMessage);
      }
      await load();
    } catch (err) {
      notify(String(err?.message || err), 'error');
    } finally {
      setBusy(null);
    }
  };

  const stepMessage = (res) => (res.step?.done
    ? `Carga terminada: ${res.state?.caseCount ?? res.step?.count ?? 0} casos en el índice.`
    : `Se copiaron ${res.step?.written || 0} casos. La carga continúa sola cada 5 minutos.`);

  const current = states.find((s) => String(s.projectId) === String(projectId));

  return (
    <section className="tp5-card tp5-cfgcard">
      <div className="tp5-section__head" style={{ marginBottom: 0 }}>
        <h3 className="tp5-h2">Índice de casos (Forge SQL)</h3>
        <span className="tp5-subtle tp5-small">El Repositorio lee los casos desde SQL en lugar de buscarlos en Jira. Jira sigue siendo la fuente de verdad.</span>
        <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" style={{ marginLeft: 'auto' }} onClick={load} disabled={loading}>{loading ? 'Cargando…' : 'Actualizar'}</button>
      </div>
      {error && <div className="tp5-warnbar" role="alert">{error}</div>}
      {!error && projectId && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '12px 0' }}>
          <span className="tp5-subtle-2">Proyecto abierto{projectKey ? ` (${projectKey})` : ''}:</span>
          <button
            type="button"
            className="tp5-btn tp5-btn--primary tp5-btn--sm"
            disabled={!!busy}
            onClick={() => run(String(projectId), 'startCaseIndexBuild', {}, stepMessage)}
            title="Copia todos los casos del proyecto desde Jira. Si ya existe, lo reconstruye sin apagar la lectura."
          >
            {busy === String(projectId) ? 'Construyendo…' : current ? 'Reconstruir índice' : 'Construir índice'}
          </button>
        </div>
      )}
      {!error && !loading && states.length === 0 && <span className="tp5-subtle tp5-small">Ningún proyecto tiene índice todavía.</span>}
      {states.length > 0 && (
        <div className="tp5-table-wrap">
          <table className="tp5-table" style={{ minWidth: 0 }}>
            <thead>
              <tr><th>Proyecto</th><th>Estado</th><th>Casos</th><th>Lectura</th><th>Última carga</th><th>Última sincronización</th><th><span className="tp5-sr-only">Acciones</span></th></tr>
            </thead>
            <tbody>
              {states.map((s) => {
                const [label, tone] = STATUS_LABELS[s.status] || [String(s.status || '').toUpperCase(), 'tp5-loz--neutral'];
                const isBusy = busy === s.projectId;
                return (
                  <tr key={s.projectId}>
                    <td className="tp5-mono">{s.projectId}{String(s.projectId) === String(projectId) && projectKey ? ` · ${projectKey}` : ''}</td>
                    <td>
                      <span className={`tp5-loz ${tone}`}>{label}</span>
                      {s.building && s.status === 'ready' && <span className="tp5-subtle tp5-small"> · actualizando</span>}
                      {s.lastError && <div className="tp5-subtle tp5-small" title={s.lastError}>{s.lastError.slice(0, 80)}</div>}
                    </td>
                    <td>{s.caseCount ?? '—'}</td>
                    <td><span className={`tp5-loz ${s.readEnabled ? 'tp5-loz--success' : 'tp5-loz--neutral'}`}>{s.readEnabled ? 'ACTIVA' : 'APAGADA'}</span></td>
                    <td className="tp5-nowrap">{fmt(s.lastRebuildAt)}</td>
                    <td className="tp5-nowrap">{fmt(s.lastSyncAt)}</td>
                    <td className="tp5-nowrap" style={{ textAlign: 'right' }}>
                      {s.building && (
                        <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" disabled={!!busy} onClick={() => run(s.projectId, 'runCaseIndexStep', {}, stepMessage)}>
                          {isBusy ? 'Copiando…' : 'Continuar ahora'}
                        </button>
                      )}{' '}
                      {s.readEnabled ? (
                        <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" disabled={!!busy} onClick={() => run(s.projectId, 'setCaseIndexRead', { enabled: false }, 'Lectura desde el índice apagada: el Repositorio lee de Jira.')}>
                          Desactivar lectura
                        </button>
                      ) : (
                        <button type="button" className="tp5-btn tp5-btn--primary tp5-btn--sm" disabled={!!busy || s.status !== 'ready'} title={s.status !== 'ready' ? 'Disponible cuando la carga termine' : ''} onClick={() => run(s.projectId, 'setCaseIndexRead', { enabled: true }, 'Lectura desde el índice activada.')}>
                          Activar lectura
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
