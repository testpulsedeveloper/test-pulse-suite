/**
 * ArexStaticReview5.jsx — static review of a story proposed by AREX 5.0 (v5.10.0).
 *
 * Shift-left review of a story that does NOT come from a reviewed document. AREX proposes the
 * findings; Test Pulse already checked that every evidence is a literal quote of the story (or the
 * section where something is missing) and computed the result and maturity from the impacts.
 * Here the person reads the findings and:
 *   - "Aceptar análisis": the story gets a label with the result (Apta / con observaciones / No
 *     apta), shown in 03 Construir;
 *   - "Copiar tabla": the findings as a table to paste in Confluence (findings report);
 *   - "Descartar".
 *
 * Props: storyKey, invoke, addNotification, onClose, onDone(result) — result is null when discarded
 */
import React, { useEffect, useState } from 'react';

const TONE = { 'Crítico': 'danger', 'Alto': 'danger', 'Medio': 'warning', 'Bajo': 'neutral' };
const RESULT_TONE = { 'Apta': 'success', 'Apta con observaciones': 'warning', 'No apta': 'danger' };

export default function ArexStaticReview5({ storyKey, invoke, addNotification, onClose, onDone }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let cancelled = false;
    invoke('getArexStaticReview', { storyKey })
      .then(res => { if (!cancelled) setData(res || { error: 'Sin respuesta.' }); })
      .catch(err => { if (!cancelled) setData({ error: err?.message || String(err) }); });
    return () => { cancelled = true; };
  }, [storyKey, invoke]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const r = data?.review;
  const finish = async (accept) => {
    setBusy(accept ? 'accept' : 'discard');
    try {
      const res = await invoke('finishArexStaticReview', { storyKey, accept });
      if (!res || res.error) throw new Error(res?.error || 'No se pudo guardar.');
      addNotification({ type: accept ? 'success' : 'info', title: accept ? `${storyKey}: análisis estático aceptado (${res.result})` : 'Análisis estático descartado' });
      onDone && onDone(accept ? res.result : null);
      onClose();
    } catch (err) {
      addNotification({ type: 'error', title: 'No se pudo completar', description: err?.message || String(err) });
    } finally { setBusy(''); }
  };
  const copy = async () => {
    const head = '| ID | Tipo | Impacto | Sección | Evidencia | Descripción | Recomendación | Fuente |';
    const rows = r.findings.map(f => `| ${[f.id, f.tipo, f.impacto, f.seccion, f.evidencia, f.descripcion, f.recomendacion, f.fuente].map(x => String(x || '').replace(/\|/g, '/').replace(/\n/g, ' ')).join(' | ')} |`);
    try { await navigator.clipboard.writeText([head, '|---|---|---|---|---|---|---|---|', ...rows].join('\n')); addNotification({ type: 'success', title: 'Tabla copiada', description: 'Pégala en la página del reporte de hallazgos en Confluence.' }); }
    catch (_) { addNotification({ type: 'error', title: 'No se pudo copiar' }); }
  };

  return (
    <div className="tp5-modal-backdrop" style={{ zIndex: 3000 }} onClick={() => !busy && onClose()}>
      <div className="tp5-modal tp5-arexreview" role="dialog" aria-modal="true" aria-label={`Análisis estático de ${storyKey}`} onClick={e => e.stopPropagation()}>
        <div className="tp5-modal__head">
          <span className="tp5-arexbadge" aria-hidden="true">✨</span>
          <div>
            <span className="tp5-eyebrow">AREX 5.0 · Análisis estático (shift-left)</span>
            <h2 className="tp5-h2" style={{ margin: 0 }}>{storyKey}{data?.story?.summary ? ` · ${data.story.summary}` : ''}</h2>
          </div>
          <button type="button" className="tp5-iconbtn" style={{ marginLeft: 'auto' }} aria-label="Cerrar" disabled={!!busy} onClick={onClose}>✕</button>
        </div>
        <div className="tp5-modal__body">
          {!data && <span className="tp5-subtle">Cargando análisis…</span>}
          {data?.error && <span className="tp5-tone-danger">{data.error}</span>}
          {data && !data.error && !r && <span className="tp5-subtle">{data.last?.status === 'accepted' ? `El análisis ya se aceptó (${data.last.result}).` : 'No hay un análisis pendiente para esta historia.'}</span>}
          {r && (
            <div className="tp5-arexcases">
              <div className="tp5-arexcases__bar">
                <span className={`tp5-loz tp5-loz--${RESULT_TONE[r.result] || 'neutral'}`}>{String(r.result).toUpperCase()}</span>
                <span className="tp5-small">Madurez <strong>{r.maturity} %</strong> · {r.findings.length} hallazgo{r.findings.length === 1 ? '' : 's'}</span>
                <span className="tp5-subtle tp5-small" style={{ marginLeft: 'auto' }}>Las evidencias se verificaron contra el texto de la historia.</span>
              </div>
              {r.findings.length === 0 && <span className="tp5-subtle">Sin hallazgos: la historia está lista para generar sus casos.</span>}
              {r.findings.length > 0 && (
                <div className="tp5-table-wrap">
                  <table className="tp5-table" style={{ minWidth: 0 }}>
                    <thead><tr><th>ID</th><th>Impacto</th><th>Tipo / sección</th><th>Evidencia</th><th>Descripción y recomendación</th></tr></thead>
                    <tbody>
                      {r.findings.map(f => (
                        <tr key={f.id}>
                          <td className="tp5-mono">{f.id}</td>
                          <td><span className={`tp5-loz tp5-loz--${TONE[f.impacto] || 'neutral'}`}>{String(f.impacto).toUpperCase()}</span></td>
                          <td><strong>{f.tipo}</strong>{f.seccion ? <><br /><span className="tp5-subtle tp5-small">{f.seccion}</span></> : null}</td>
                          <td className="tp5-small"><em>{f.evidencia === '(falta)' || !f.evidencia ? 'No está en la historia' : `“${f.evidencia}”`}</em></td>
                          <td className="tp5-small">{f.descripcion}<br /><strong>Recomendación:</strong> {f.recomendacion}{f.fuente ? <><br /><span className="tp5-subtle">Fuente: {f.fuente}</span></> : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
        {r && (
          <div className="tp5-modal__foot">
            <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={() => finish(false)}>Descartar</button>
            {r.findings.length > 0 && <button type="button" className="tp5-btn tp5-aibtn tp5-aibtn--ghost" disabled={!!busy} onClick={copy}>Copiar tabla para Confluence</button>}
            <span style={{ marginLeft: 'auto' }} />
            <button type="button" className="tp5-btn tp5-btn--primary" disabled={!!busy} onClick={() => finish(true)}>{busy === 'accept' ? 'Guardando…' : 'Aceptar análisis'}</button>
          </div>
        )}
      </div>
    </div>
  );
}
