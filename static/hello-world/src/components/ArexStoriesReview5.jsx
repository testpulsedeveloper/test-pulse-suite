/**
 * ArexStoriesReview5.jsx — stories AREX 5.0 proposes for an epic (v5.19.0).
 *
 * After an epic is refined it may need more stories than it has (3 → 5…). AREX proposes only the
 * missing ones (never the epic's current stories). The person reads each one, picks which to
 * create and presses "Crear": they are created AS THE USER under the epic, labelled as drafts
 * pending refinement, and appear in 03 Construir. The rest stay for later or are discarded.
 *
 * Props: epicKey, invoke, addNotification, onClose, onDone(created)
 */
import React, { useEffect, useState } from 'react';

export default function ArexStoriesReview5({ epicKey, invoke, addNotification, onClose, onDone }) {
  const [data, setData] = useState(null);
  const [picked, setPicked] = useState(new Set());
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let cancelled = false;
    invoke('getArexStoryBatch', { epicKey })
      .then(res => { if (cancelled) return; setData(res || { error: 'Sin respuesta.' }); setPicked(new Set((res?.batch?.stories || []).map(s => s.index))); })
      .catch(err => { if (!cancelled) setData({ error: err?.message || String(err) }); });
    return () => { cancelled = true; };
  }, [epicKey, invoke]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const stories = data?.batch?.stories || [];
  const toggle = (i) => setPicked(prev => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; });

  const run = async (discardAll) => {
    setBusy(discardAll ? 'discard' : 'create');
    try {
      const res = await invoke('createArexStories', { epicKey, indexes: [...picked], discardAll });
      if (!res || res.error) throw new Error(res?.error || 'No se pudo completar.');
      if (discardAll) addNotification({ type: 'info', title: 'Propuesta de historias descartada' });
      else {
        if (res.keys?.length) addNotification({ type: 'success', title: `Historias creadas: ${res.keys.join(', ')}`, description: `Bajo la épica ${epicKey}, como borrador pendiente de refinamiento.` });
        if (res.failed?.length) addNotification({ type: 'error', title: `${res.failed.length} historia(s) no se crearon`, description: res.failed.slice(0, 3).join(' · ') });
      }
      onDone && onDone(res.keys || []);
      onClose();
    } catch (err) {
      addNotification({ type: 'error', title: 'No se pudo completar', description: err?.message || String(err) });
    } finally { setBusy(''); }
  };

  return (
    <div className="tp5-modal-backdrop" style={{ zIndex: 3000 }} onClick={() => !busy && onClose()}>
      <div className="tp5-modal tp5-arexreview" role="dialog" aria-modal="true" aria-label={`Historias propuestas para ${epicKey}`} onClick={e => e.stopPropagation()}>
        <div className="tp5-modal__head">
          <span className="tp5-arexbadge" aria-hidden="true">✨</span>
          <div>
            <span className="tp5-eyebrow">AREX 5.0 · Historias que le faltan a la épica</span>
            <h2 className="tp5-h2" style={{ margin: 0 }}>{epicKey}{data?.epic?.summary ? ` · ${data.epic.summary}` : ''}</h2>
          </div>
          <button type="button" className="tp5-iconbtn" style={{ marginLeft: 'auto' }} aria-label="Cerrar" disabled={!!busy} onClick={onClose}>✕</button>
        </div>
        <div className="tp5-modal__body">
          {!data && <span className="tp5-subtle">Cargando propuesta…</span>}
          {data?.error && <span className="tp5-tone-danger">{data.error}</span>}
          {data && !data.error && !stories.length && <span className="tp5-subtle">La épica no tiene historias propuestas pendientes.</span>}
          {stories.length > 0 && (
            <div className="tp5-arexcases">
              <div className="tp5-arexbanner">Se crearán <strong>bajo la épica</strong> como borrador pendiente de refinamiento; AREX no propone las historias que la épica ya tiene.</div>
              <div className="tp5-arexcases__list">
                {stories.map(st => (
                  <div key={st.index} className={`tp5-arexcases__item${picked.has(st.index) ? ' is-on' : ''}`}>
                    <div className="tp5-arexcases__row">
                      <input type="checkbox" aria-label={`Crear ${st.summary}`} checked={picked.has(st.index)} onChange={() => toggle(st.index)} />
                      <span className="tp5-loz tp5-loz--neutral">HISTORIA</span>
                      <button type="button" className="tp5-arexcases__title tp5-ellipsis" title={st.summary} onClick={() => setOpen(open === st.index ? null : st.index)}>{st.summary}</button>
                      <span className="tp5-subtle tp5-small">{open === st.index ? 'Ocultar' : 'Ver detalle'}</span>
                    </div>
                    {open === st.index && (
                      <div className="tp5-arexcases__detail">
                        {data.batch.order.filter(id => st.sections[id]).map(id => (
                          <div key={id} className="tp5-arexreview__sec">
                            <span className="tp5-strong">{data.batch.labels[id]}</span>
                            <pre className="tp5-arexreview__pre">{st.sections[id]}</pre>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        {stories.length > 0 && (
          <div className="tp5-modal__foot">
            <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={() => run(true)}>Descartar propuesta</button>
            <span style={{ marginLeft: 'auto' }} className="tp5-small">{picked.size} de {stories.length} seleccionadas</span>
            <button type="button" className="tp5-btn tp5-aibtn" disabled={!!busy || picked.size === 0} onClick={() => run(false)}>{busy === 'create' ? 'Creando…' : `Crear ${picked.size} historia${picked.size === 1 ? '' : 's'}`}</button>
          </div>
        )}
      </div>
    </div>
  );
}
