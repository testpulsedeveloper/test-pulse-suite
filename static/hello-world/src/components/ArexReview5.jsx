/**
 * ArexReview5.jsx — review of a suggestion made by AREX 5.0 (v5.7.0).
 *
 * Shows, side by side, what the issue says today and what AREX proposes (section by section, in
 * the project's template). Nothing changes until the person decides:
 *   - case / story / epic: "Reemplazar descripción" or "Agregar al final" (and, optionally, take
 *     the proposed title). Saved in Jira AS THE USER;
 *   - bug draft (from a failed Test Run): "Usar en Reportar bug" opens Test Pulse's bug form
 *     already filled (only from Ejecución, where the run is at hand);
 *   - "Descartar" deletes the suggestion.
 *
 * Props: issueKey, invoke, addNotification, onClose, onApplied(), onUseBugDraft(draft) (optional).
 */
import React, { useEffect, useState } from 'react';

const KIND_LABEL = { case: 'Caso de prueba', story: 'Historia de usuario', epic: 'Épica', bug: 'Borrador de bug' };

export default function ArexReview5({ issueKey, invoke, addNotification, onClose, onApplied, onUseBugDraft }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [useTitle, setUseTitle] = useState(true);

  useEffect(() => {
    let cancelled = false;
    invoke('getArexSuggestion', { issueKey })
      .then(res => { if (!cancelled) setData(res || { error: 'Sin respuesta.' }); })
      .catch(err => { if (!cancelled) setData({ error: err?.message || String(err) }); });
    return () => { cancelled = true; };
  }, [issueKey, invoke]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const sug = data?.suggestion;
  const act = async (what, fn) => {
    setBusy(what);
    try {
      const res = await fn();
      if (res?.error) throw new Error(res.error);
      return true;
    } catch (err) {
      addNotification({ type: 'error', title: 'No se pudo completar', description: err?.message || String(err) });
      return false;
    } finally { setBusy(''); }
  };
  const apply = async (mode) => {
    if (await act(mode, () => invoke('applyArexSuggestion', { issueKey, mode, applySummary: useTitle && Boolean(sug.summary) }))) {
      addNotification({ type: 'success', title: 'Sugerencia aplicada', description: `${issueKey} se actualizó en Jira.` });
      onApplied && onApplied();
      onClose();
    }
  };
  const discard = async () => {
    if (await act('discard', () => invoke('discardArexSuggestion', { issueKey }))) {
      addNotification({ type: 'info', title: 'Sugerencia descartada', description: `${issueKey} queda como estaba.` });
      onApplied && onApplied();
      onClose();
    }
  };

  return (
    // v5.7.3: above the case / run panels (they sit at z-index 1000), so it never opens behind them.
    <div className="tp5-modal-backdrop" style={{ zIndex: 3000 }} onClick={onClose}>
      <div className="tp5-modal tp5-arexreview" role="dialog" aria-modal="true" aria-label={`Sugerencia de AREX para ${issueKey}`} onClick={e => e.stopPropagation()}>
        <div className="tp5-modal__head">
          <span className="tp5-arexbadge" aria-hidden="true">✨</span>
          <div>
            <span className="tp5-eyebrow">AREX 5.0 · {KIND_LABEL[sug?.kind] || 'Sugerencia'}</span>
            <h2 className="tp5-h2" style={{ margin: 0 }}>{issueKey}</h2>
          </div>
          <button type="button" className="tp5-iconbtn" style={{ marginLeft: 'auto' }} aria-label="Cerrar" onClick={onClose}>✕</button>
        </div>
        <div className="tp5-modal__body">
          {!data && <span className="tp5-subtle">Cargando sugerencia…</span>}
          {data?.error && <span className="tp5-tone-danger">{data.error}</span>}
          {data && !data.error && !sug && <span className="tp5-subtle">Esta incidencia ya no tiene una sugerencia pendiente (se aplicó o se descartó).</span>}
          {sug && (
            <div className="tp5-arexreview__cols">
              <section>
                <span className="tp5-eyebrow">Hoy</span>
                <strong>{data.current.summary}</strong>
                <pre className="tp5-arexreview__pre">{data.current.description || 'Sin descripción.'}</pre>
              </section>
              <section>
                <span className="tp5-eyebrow">Propuesta de AREX</span>
                {sug.summary && <strong>{sug.summary}</strong>}
                {sug.order.filter(id => sug.sections[id]).map(id => (
                  <div key={id} className="tp5-arexreview__sec">
                    <span className="tp5-strong">{sug.labels[id]}</span>
                    <pre className="tp5-arexreview__pre">{sug.sections[id]}</pre>
                  </div>
                ))}
              </section>
            </div>
          )}
        </div>
        {sug && (
          <div className="tp5-modal__foot">
            <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={discard}>{busy === 'discard' ? 'Descartando…' : 'Descartar'}</button>
            <span style={{ marginLeft: 'auto' }} />
            {sug.kind === 'bug' ? (
              onUseBugDraft
                ? <button type="button" className="tp5-btn tp5-btn--primary" onClick={() => { onUseBugDraft(sug.bugDraft); onClose(); }}>Usar en Reportar bug</button>
                : <span className="tp5-subtle tp5-small">Ábrelo desde el Run en Ejecución para crear el bug con este borrador.</span>
            ) : (
              <>
                {sug.summary && <label className="tp5-cfgcheck"><input type="checkbox" checked={useTitle} onChange={e => setUseTitle(e.target.checked)} /> Usar el título propuesto</label>}
                <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={() => apply('append')}>{busy === 'append' ? 'Guardando…' : 'Agregar al final'}</button>
                <button type="button" className="tp5-btn tp5-btn--primary" disabled={!!busy} onClick={() => apply('replace')}>{busy === 'replace' ? 'Guardando…' : 'Reemplazar descripción'}</button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
