/**
 * ArexDocReview5.jsx — static review of a document IN CONSTRUCTION, round by round (v5.11.0).
 *
 * Shows the rounds AREX 5.0 made on the document (maturity, open findings, new / still open /
 * resolved) and the findings with the AREA responsible (PO, Técnico, Infra…), so each area knows
 * what to fix. From here:
 *   - state: "Listo para revisión" / "Volver a construcción" (Lifecycle editors and POs) and
 *     "Marcar revisado" (editors, only when the last round has no open findings);
 *   - "Copiar reporte para Confluence": the two tables Test Pulse already reads from a findings
 *     report, to paste in the Confluence page — the report keeps living in Confluence;
 *   - "✨ Analizar avance": a new round.
 * Google Drive documents cannot be read by Test Pulse, so their evidence is marked "no verificada".
 *
 * Props: docRef, invoke, addNotification, onClose, onAnalyze(), onChanged()
 */
import React, { useEffect, useState } from 'react';
import { router } from '@forge/bridge';

const TONE = { 'Crítico': 'danger', 'Alto': 'danger', 'Medio': 'warning', 'Bajo': 'neutral' };
const STATUS = { nuevo: ['NUEVO', 'brand'], abierto: ['SIGUE', 'warning'], resuelto: ['RESUELTO', 'success'], atendido: ['ATENDIDO', 'success'] };
// v8.20.0: closed by the team in section 9 of the report ("Estado de atención de hallazgos").
const isOpen = (f) => f.status !== 'resuelto' && !f.attended;
const statusOf = (f) => (f.status !== 'resuelto' && f.attended ? 'atendido' : f.status);
const STATE = { building: ['EN CONSTRUCCIÓN', 'neutral'], ready: ['LISTO PARA REVISIÓN', 'brand'], reviewed: ['REVISADO', 'success'] };

/** The same two tables the Confluence findings-report reader understands. */
function reportTables(findings) {
  const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const list = (findings || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  // AREX ids go to Confluence as AX-01… so they never collide with the team's H-01… (v5.12.0).
  const ax = (id) => `AX-${String(id || '').replace(/\D/g, '').padStart(2, '0')}`;
  const detail = [['ID', 'Tipo de hallazgo', 'Sección', 'Descripción', 'Impacto', 'Recomendación', 'Responsable'],
    ...list.map(f => [ax(f.id), f.tipo, f.seccion, `${f.descripcion}${f.evidencia && f.evidencia !== '(falta)' ? ` (Evidencia: "${f.evidencia}")` : ''}`, f.impacto, f.recomendacion, f.area])];
  const state = [['ID', 'Estado', 'Respuesta funcional', 'Ajuste requerido en documento'],
    ...list.map(f => [ax(f.id), f.status === 'resuelto' ? 'Cerrado' : f.attended ? 'Aclarado' : 'Abierto', '', f.status === 'resuelto' ? 'No' : 'Sí'])];
  const html = (rows) => `<table><tbody>${rows.map((r, i) => `<tr>${r.map(c => (i === 0 ? `<th>${esc(c)}</th>` : `<td>${esc(c)}</td>`)).join('')}</tr>`).join('')}</tbody></table>`;
  const text = (rows) => rows.map((r, i) => `| ${r.map(c => String(c ?? '').replace(/\|/g, '/').replace(/\n/g, ' ')).join(' | ')} |${i === 0 ? `\n|${r.map(() => '---').join('|')}|` : ''}`).join('\n');
  return {
    html: `<h3>Detalle de hallazgos</h3>${html(detail)}<h3>Estado de atención de hallazgos</h3>${html(state)}`,
    text: `Detalle de hallazgos\n${text(detail)}\n\nEstado de atención de hallazgos\n${text(state)}`
  };
}

export default function ArexDocReview5({ docRef, invoke, addNotification, onClose, onAnalyze, onChanged }) {
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('open');
  const [area, setArea] = useState('');
  const [busy, setBusy] = useState('');

  const load = () => invoke('getArexDocReview', { docRef, markSeen: true })
    .then(res => setData(res || { error: 'Sin respuesta.' }))
    .catch(err => setData({ error: err?.message || String(err) }));
  useEffect(() => { load(); }, [docRef]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const setState = async (state) => {
    setBusy(state);
    try {
      const res = await invoke('setConstructionState', { docRef, state });
      if (!res || res.error) throw new Error(res?.error || 'No se pudo cambiar el estado.');
      addNotification({ type: 'success', title: state === 'ready' ? 'Documento listo para revisión' : state === 'reviewed' ? 'Documento marcado como Revisado' : 'Documento de vuelta en construcción', description: state === 'reviewed' ? 'Quedó como Entregado: ya puedes usar ✨ Generar backlog en el documento (Ciclo de vida › 02 Diseñar).' : '' });
      onChanged && onChanged();
      await load();
    } catch (err) {
      addNotification({ type: 'error', title: 'No se pudo cambiar el estado', description: err?.message || String(err) });
    } finally { setBusy(''); }
  };
  const copy = async () => {
    const t = reportTables(data.findings);
    try {
      if (window.ClipboardItem && navigator.clipboard?.write) {
        await navigator.clipboard.write([new window.ClipboardItem({ 'text/html': new Blob([t.html], { type: 'text/html' }), 'text/plain': new Blob([t.text], { type: 'text/plain' }) })]);
      } else await navigator.clipboard.writeText(t.text);
      addNotification({ type: 'success', title: 'Reporte copiado', description: 'Pégalo en la página del reporte de hallazgos en Confluence (las dos tablas que Test Pulse lee).' });
    } catch (_) { addNotification({ type: 'error', title: 'No se pudo copiar' }); }
  };

  // v5.12.0: writes the findings straight into the findings report page in Confluence.
  const updateReport = async () => {
    setBusy('confluence');
    try {
      const res = await invoke('updateConfluenceReport', { docRef });
      if (!res || res.error) throw new Error(res?.error || 'No se pudo actualizar el reporte.');
      addNotification({ type: 'success', title: res.created ? 'Reporte creado en Confluence' : `Reporte actualizado en Confluence${res.version ? ` (versión ${res.version})` : ''}`, description: res.created ? 'Quedó ligado al documento; con cada ronda se actualiza solo.' : 'Se actualizaron las tablas de hallazgos; lo escrito a mano se conservó.' });
      await load();
      onChanged && onChanged();
    } catch (err) {
      addNotification({ type: 'error', title: 'No se actualizó el reporte', description: err?.message || String(err) });
    } finally { setBusy(''); }
  };

  const doc = data?.document;
  const rounds = data?.rounds || [];
  const last = rounds[rounds.length - 1];
  const findings = (data?.findings || []).filter(f => (filter === 'all' || (filter === 'open' ? isOpen(f) : !isOpen(f))) && (!area || f.area === area));
  const areas = [...new Set((data?.findings || []).filter(isOpen).map(f => f.area))];

  return (
    <div className="tp5-modal-backdrop" style={{ zIndex: 3000 }} onClick={() => !busy && onClose()}>
      <div className="tp5-modal tp5-arexreview" role="dialog" aria-modal="true" aria-label="Análisis del documento en construcción" onClick={e => e.stopPropagation()}>
        <div className="tp5-modal__head">
          <span className="tp5-arexbadge" aria-hidden="true">✨</span>
          <div style={{ minWidth: 0 }}>
            <span className="tp5-eyebrow">AREX 5.0 · {doc && !doc.state ? 'Análisis del documento revisado' : 'Documento en construcción'}</span>
            <h2 className="tp5-h2 tp5-ellipsis" style={{ margin: 0 }}>{doc?.name || 'Documento'}</h2>
          </div>
          {doc && doc.state && <span className={`tp5-loz tp5-loz--${STATE[doc.state]?.[1] || 'neutral'}`} style={{ marginLeft: 12 }}>{STATE[doc.state]?.[0]}</span>}
          <button type="button" className="tp5-iconbtn" style={{ marginLeft: 'auto' }} aria-label="Cerrar" disabled={!!busy} onClick={onClose}>✕</button>
        </div>
        <div className="tp5-modal__body">
          {!data && <span className="tp5-subtle">Cargando rondas…</span>}
          {data?.error && <span className="tp5-tone-danger">{data.error}</span>}
          {doc && (
            <div className="tp5-arexcases">
              {doc.sourceKind === 'drive' && <div className="tp5-arexbanner">Documento de Google Drive: Test Pulse no puede leerlo, así que las evidencias de AREX quedan como <strong>no verificadas</strong>.</div>}
              {rounds.length === 0 ? <span className="tp5-subtle">Aún no hay rondas. Usa ✨ Analizar avance cuando quieras ver cómo va el documento.</span> : (
                <div className="tp5-docrounds">
                  {rounds.map(r => (
                    <div key={r.n} className={`tp5-docround${r === last ? ' is-last' : ''}`}>
                      <strong>Ronda {r.n}</strong>
                      <span className="tp5-small">{new Date(r.at).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}{r.version ? ` · v${r.version}` : ''}</span>
                      <span className="tp5-small">Madurez <strong>{r.maturity} %</strong></span>
                      <span className="tp5-small">{r.open} abiertos · +{r.counts.nuevos} / ✓{r.counts.resueltos}</span>
                    </div>
                  ))}
                </div>
              )}
              {(data.findings || []).length > 0 && (
                <>
                  <div className="tp5-arexcases__bar">
                    <span role="group" aria-label="Filtro" className="tp5-seg">
                      {[['open', 'Abiertos'], ['resolved', 'Resueltos y atendidos'], ['all', 'Todos']].map(([k, l]) => <button key={k} type="button" className={filter === k ? 'is-on' : undefined} onClick={() => setFilter(k)}>{l}</button>)}
                    </span>
                    {areas.length > 0 && (
                      <select className="tp5-select" value={area} onChange={e => setArea(e.target.value)} aria-label="Área">
                        <option value="">Todas las áreas</option>
                        {areas.map(a => <option key={a} value={a}>{a} · {(data.findings || []).filter(f => isOpen(f) && f.area === a).length}</option>)}
                      </select>
                    )}
                  </div>
                  <div className="tp5-table-wrap">
                    <table className="tp5-table" style={{ minWidth: 0 }}>
                      <thead><tr><th>ID</th><th>Estado</th><th>Impacto</th><th>Área</th><th>Tipo / sección</th><th>Evidencia</th><th>Descripción y recomendación</th></tr></thead>
                      <tbody>
                        {findings.map(f => (
                          <tr key={f.id}>
                            <td className="tp5-mono">{f.id}</td>
                            <td><span className={`tp5-loz tp5-loz--${STATUS[statusOf(f)]?.[1] || 'neutral'}`}>{STATUS[statusOf(f)]?.[0]}</span></td>
                            <td><span className={`tp5-loz tp5-loz--${TONE[f.impacto] || 'neutral'}`}>{String(f.impacto).toUpperCase()}</span></td>
                            <td>{f.area}</td>
                            <td><strong>{f.tipo}</strong><br /><span className="tp5-subtle tp5-small">{f.seccion}</span></td>
                            <td className="tp5-small"><em>{f.evidencia === '(falta)' ? 'No está en el documento' : `“${f.evidencia}”`}</em>{f.verified === false && <><br /><span className="tp5-subtle">no verificada</span></>}</td>
                            <td className="tp5-small">{f.descripcion}<br /><strong>Recomendación:</strong> {f.recomendacion}{f.fuente ? <><br /><span className="tp5-subtle">Fuente: {f.fuente}</span></> : null}</td>
                          </tr>
                        ))}
                        {findings.length === 0 && <tr><td colSpan={7} className="tp5-subtle">Nada con este filtro.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
        {doc && (
          <div className="tp5-modal__foot">
            {data.canSetState && doc.state === 'building' && <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={() => setState('ready')}>Listo para revisión</button>}
            {data.canSetState && doc.state === 'ready' && <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={() => setState('building')}>Volver a construcción</button>}
            {data.canReview && doc.state && doc.state !== 'reviewed' && last && last.open === 0 && <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={() => setState('reviewed')}>Marcar revisado</button>}
            {rounds.length > 0 && data.canReview && <button type="button" className="tp5-btn tp5-aibtn" disabled={!!busy} onClick={updateReport} title="Con cada ronda el reporte se actualiza solo; este botón lo vuelve a escribir (o lo crea si aún no existe)">{busy === 'confluence' ? 'Guardando…' : data.reportUrl ? 'Actualizar reporte en Confluence' : 'Crear reporte en Confluence'}</button>}
            {/* v5.18.1: router.open — a plain link does not open from inside the Jira iframe. */}
            {data.reportUrl && <button type="button" className="tp5-btn tp5-aibtn tp5-aibtn--ghost" onClick={() => router.open(data.reportUrl).catch(() => {})}>Ver reporte en Confluence ↗</button>}
            {(data.findings || []).length > 0 && <button type="button" className="tp5-btn tp5-aibtn tp5-aibtn--ghost" onClick={copy}>Copiar reporte</button>}
            <span style={{ marginLeft: 'auto' }} />
            {doc.state !== 'reviewed' && onAnalyze && <button type="button" className="tp5-arexbtn" onClick={() => { onAnalyze(); onClose(); }}><span className="tp5-spark" aria-hidden="true">✨</span>Analizar avance</button>}
          </div>
        )}
      </div>
    </div>
  );
}
