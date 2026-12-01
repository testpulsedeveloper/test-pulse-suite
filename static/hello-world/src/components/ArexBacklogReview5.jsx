/**
 * ArexBacklogReview5.jsx — backlog proposed by AREX 5.0 from a reviewed document (v5.9.0).
 *
 * AREX proposes either an EPIC with its child stories or a single STORY. The person:
 *   - reads every item (sections of the project's templates);
 *   - for an epic proposal, picks the stories to create and whether the epic itself is created
 *     ("Crear épica + historias") or only the stories ("Solo historias, sin épica");
 *   - presses "Crear". Everything is created AS THE USER in the SAME Jira project as the
 *     initiative, labelled as a draft (pending refinement and static analysis), linked to the
 *     source document, and added to 03 Construir of the initiative.
 *
 * Props: docRef, invoke, addNotification, onClose, onDone(result)
 */
import React, { useEffect, useState } from 'react';

function ItemView({ item }) {
  return (
    <div className="tp5-arexcases__detail" style={{ paddingLeft: 12 }}>
      {item.order.filter(id => item.sections[id]).map(id => (
        <div key={id} className="tp5-arexreview__sec">
          <span className="tp5-strong">{item.labels[id]}</span>
          <pre className="tp5-arexreview__pre">{item.sections[id]}</pre>
        </div>
      ))}
    </div>
  );
}

export default function ArexBacklogReview5({ docRef, invoke, addNotification, onClose, onDone }) {
  const [data, setData] = useState(null);
  const [picked, setPicked] = useState(new Set());
  const [open, setOpen] = useState('epic');
  const [withEpic, setWithEpic] = useState(true);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let cancelled = false;
    invoke('getArexBacklog', { docRef })
      .then(res => { if (cancelled) return; setData(res || { error: 'Sin respuesta.' }); setPicked(new Set((res?.proposal?.stories || []).map(s => s.index))); })
      .catch(err => { if (!cancelled) setData({ error: err?.message || String(err) }); });
    return () => { cancelled = true; };
  }, [docRef, invoke]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const p = data?.proposal;
  const toggle = (i) => setPicked(prev => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  const nothing = p?.type === 'epic' && !withEpic && picked.size === 0;

  const create = async () => {
    setBusy('create');
    try {
      const res = await invoke('createArexBacklog', { docRef, withEpic, storyIndexes: [...picked] });
      if (!res || res.error) throw new Error(res?.error || 'No se pudo crear el backlog.');
      const keys = [res.epic, ...(res.stories || [])].filter(Boolean);
      addNotification({ type: res.warning ? 'warning' : 'success', title: `Backlog creado: ${keys.join(', ')}`, description: res.warning || 'Quedó como borrador pendiente de refinamiento (DoR) en 03 Construir de la iniciativa.' });
      onDone && onDone(res);
      onClose();
    } catch (err) {
      addNotification({ type: 'error', title: 'No se creó el backlog', description: err?.message || String(err) });
    } finally { setBusy(''); }
  };
  const discard = async () => {
    setBusy('discard');
    await invoke('discardArexBacklog', { docRef }).catch(() => null);
    addNotification({ type: 'info', title: 'Propuesta de backlog descartada' });
    onDone && onDone(null);
    setBusy('');
    onClose();
  };

  return (
    <div className="tp5-modal-backdrop" style={{ zIndex: 3000 }} onClick={() => !busy && onClose()}>
      <div className="tp5-modal tp5-arexreview" role="dialog" aria-modal="true" aria-label="Backlog propuesto por AREX" onClick={e => e.stopPropagation()}>
        <div className="tp5-modal__head">
          <span className="tp5-arexbadge" aria-hidden="true">✨</span>
          <div>
            <span className="tp5-eyebrow">AREX 5.0 · Backlog desde el documento revisado</span>
            <h2 className="tp5-h2" style={{ margin: 0 }}>{data?.document?.name || 'Documento'}</h2>
          </div>
          <button type="button" className="tp5-iconbtn" style={{ marginLeft: 'auto' }} aria-label="Cerrar" disabled={!!busy} onClick={onClose}>✕</button>
        </div>
        <div className="tp5-modal__body">
          {!data && <span className="tp5-subtle">Cargando propuesta…</span>}
          {data?.error && <span className="tp5-tone-danger">{data.error}</span>}
          {data && !data.error && !p && <span className="tp5-subtle">{data.generated?.status === 'created' ? `El backlog ya se creó: ${(data.generated.keys || []).join(', ')}.` : 'No hay una propuesta pendiente para este documento.'}</span>}
          {p && data.gate && !data.gate.ok && <div className="tp5-arexbanner" style={{ marginBottom: 12 }}>⚠ {data.gate.reasons.join(' ')}</div>}
          {p && (
            <div className="tp5-arexcases">
              <div className="tp5-arexbanner">
                Se creará en el <strong>mismo proyecto</strong> como <strong>borrador</strong> pendiente de refinamiento (etiquetas <code>tp-generado-de-documento</code> y <code>tp-pendiente-refinamiento</code>), ligado al documento y agregado a 03 Construir. Su análisis estático ya es el reporte de hallazgos del documento. Después: ✨ Refinar → Refinamiento completado (DoR) → ✨ Generar casos.
              </div>
              {p.type === 'epic' ? (
                <>
                  <div className="tp5-arexcases__item is-on">
                    <div className="tp5-arexcases__row">
                      <input type="checkbox" aria-label="Crear la épica" checked={withEpic} onChange={e => setWithEpic(e.target.checked)} />
                      <span className="tp5-loz tp5-loz--brand">ÉPICA</span>
                      <button type="button" className="tp5-arexcases__title tp5-ellipsis" onClick={() => setOpen(open === 'epic' ? null : 'epic')}>{p.epic.summary}</button>
                      <span className="tp5-subtle tp5-small">{open === 'epic' ? 'Ocultar' : 'Ver detalle'}</span>
                    </div>
                    {open === 'epic' && <ItemView item={p.epic} />}
                  </div>
                  {!withEpic && <span className="tp5-subtle tp5-small">Las historias marcadas se crearán sin épica (sueltas en la iniciativa).</span>}
                  <span className="tp5-eyebrow">Historias hijas · {p.stories.length}</span>
                  <div className="tp5-arexcases__list">
                    {p.stories.map(st => (
                      <div key={st.index} className={`tp5-arexcases__item${picked.has(st.index) ? ' is-on' : ''}`}>
                        <div className="tp5-arexcases__row">
                          <input type="checkbox" aria-label={`Crear ${st.summary}`} checked={picked.has(st.index)} onChange={() => toggle(st.index)} />
                          <span className="tp5-loz tp5-loz--neutral">HISTORIA</span>
                          <button type="button" className="tp5-arexcases__title tp5-ellipsis" onClick={() => setOpen(open === st.index ? null : st.index)}>{st.summary}</button>
                          <span className="tp5-subtle tp5-small">{open === st.index ? 'Ocultar' : 'Ver detalle'}</span>
                        </div>
                        {open === st.index && <ItemView item={st} />}
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="tp5-arexcases__item is-on">
                  <div className="tp5-arexcases__row">
                    <span className="tp5-loz tp5-loz--neutral">HISTORIA</span>
                    <span className="tp5-arexcases__title">{p.story.summary}</span>
                  </div>
                  <ItemView item={p.story} />
                </div>
              )}
            </div>
          )}
        </div>
        {p && (
          <div className="tp5-modal__foot">
            <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={discard}>Descartar propuesta</button>
            <span style={{ marginLeft: 'auto' }} />
            <button type="button" className="tp5-btn tp5-btn--primary" disabled={!!busy || nothing || (data.gate && !data.gate.ok)} onClick={create}>
              {busy === 'create' ? 'Creando…' : p.type === 'story' ? 'Crear historia' : withEpic ? `Crear épica + ${picked.size} historia${picked.size === 1 ? '' : 's'}` : `Crear ${picked.size} historia${picked.size === 1 ? '' : 's'} sin épica`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
