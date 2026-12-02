/**
 * ReportWorkspace5.jsx — workspace of a findings report (Test Pulse 6.0.0).
 *
 * The report keeps living in Confluence (team template of CU2). Here the person works on it
 * without leaving Test Pulse:
 *   - no report yet → "Crear reporte desde la plantilla" (section 1 filled in for them);
 *   - Hallazgos: each finding with its Estado (Pendiente / En revisión / Aclarado / Ajustado),
 *     Respuesta funcional and Ajuste requerido, filters, and new manual findings;
 *   - Preguntas por rol: the open findings grouped by who must answer (section 7);
 *   - Cierre: executive summary, QA conclusion, next action and "Cerrar análisis" (editors only,
 *     every finding attended).
 * Editing is instant and local; "Guardar en Confluence" sends every change in ONE update. The
 * server reads the page again just before writing, so edits made in Confluence meanwhile are kept.
 *
 * Props: docRef, invoke, addNotification, onClose, onChanged(), openLink(url), onAnalyze() (optional)
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';

const IMPACT_TONE = { 'Crítico': 'danger', 'Alto': 'danger', 'Medio': 'warning', 'Bajo': 'neutral' };
const STATUS_TONE = { 'Pendiente': 'danger', 'En revisión': 'warning', 'Aclarado': 'success', 'Ajustado': 'success' };
const NEXT_ACTIONS = ['Continuar a construcción', 'Actualizar documento', 'Emitir nueva versión', 'Resolver dudas en sesión', 'Confirmar reglas'];
const closedStatus = (s) => /\b(cerrad|corregid|resuelt|atendid|solucionad|aclarad|ajustad|closed|done|fixed)/i.test(String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, ''));
const EMPTY_ADD = { type: 'Ambigüedad', section: '', description: '', impact: 'Medio', recommendation: '', owner: 'PO' };

export default function ReportWorkspace5({ docRef, invoke, addNotification, onClose, onChanged, openLink, onAnalyze }) {
  const [data, setData] = useState(null);
  const [edits, setEdits] = useState({});          // id → { status?, response?, adjust? }
  const [adds, setAdds] = useState([]);            // new manual findings, not saved yet
  const [addForm, setAddForm] = useState(null);
  const [tab, setTab] = useState('findings');
  const [filter, setFilter] = useState({ status: 'open', impact: '', owner: '' });
  const [busy, setBusy] = useState('');
  const [create, setCreate] = useState({ version: '', area: '', analyst: '', analyze: true });
  const [closeForm, setCloseForm] = useState({ conclusion: '', nextAction: NEXT_ACTIONS[0] });
  // Closing with unsaved changes asks inside the modal (window.confirm may be blocked in the Forge iframe).
  const [confirmLeave, setConfirmLeave] = useState(false);

  const load = useCallback(() => {
    setData(null);
    return invoke('getReportWorkspace', { docRef })
      .then(res => {
        setData(res || { error: 'Sin respuesta.' });
        setEdits({}); setAdds([]);
        setCloseForm({ conclusion: res?.conclusion || '', nextAction: res?.nextAction || NEXT_ACTIONS[0] });
      })
      .catch(err => setData({ error: err?.message || String(err) }));
  }, [docRef, invoke]);
  useEffect(() => { load(); }, [load]);

  const dirty = Object.keys(edits).length + adds.length;
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy && !dirty) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, dirty, onClose]);

  // Findings as they look WITH the unsaved edits (what the person sees and what closing needs).
  const findings = useMemo(() => (data?.findings || []).map(f => {
    const e = edits[f.id];
    if (!e) return f;
    const next = { ...f, ...e };
    return { ...next, closed: closedStatus(next.status) };
  }), [data, edits]);
  const pending = findings.filter(f => !f.closed);
  const owners = [...new Set(findings.map(f => f.owner).filter(Boolean))];
  const shown = findings.filter(f => (filter.status === 'all' || !f.closed) && (!filter.impact || f.impact === filter.impact) && (!filter.owner || f.owner === filter.owner));
  const edit = (id, patch) => setEdits(prev => ({ ...prev, [id]: { ...(prev[id] || {}), ...patch } }));

  const run = async (key, fn) => {
    setBusy(key);
    try { await fn(); } catch (err) { addNotification({ type: 'error', title: 'No se pudo completar', description: err?.message || String(err) }); }
    finally { setBusy(''); }
  };
  const check = (res, fallback) => { if (!res || res.error) throw new Error(res?.error || fallback); return res; };

  const save = () => run('save', async () => {
    const rows = Object.entries(edits).map(([id, e]) => ({ id, ...e }));
    const res = check(await invoke('saveReportWorkspace', { docRef, rows, add: adds, baseVersion: data.version }), 'No se guardó.');
    addNotification({ type: 'success', title: 'Reporte guardado en Confluence', description: `${res.added?.length ? `Nuevos hallazgos: ${res.added.join(', ')}. ` : ''}${res.merged ? 'Alguien había editado la página en Confluence: se combinaron los cambios sin perder los suyos.' : 'Resumen ejecutivo y preguntas por rol actualizados.'}` });
    onChanged && onChanged();
    await load();
  });
  const closeAnalysis = () => run('close', async () => {
    check(await invoke('closeReportAnalysis', { docRef, ...closeForm }), 'No se cerró el análisis.');
    addNotification({ type: 'success', title: 'Análisis cerrado', description: 'El reporte en Confluence quedó con la conclusión de QA y el documento cuenta como cerrado para generar la épica.' });
    onChanged && onChanged();
    await load();
  });
  const reopen = () => run('reopen', async () => {
    check(await invoke('reopenReportAnalysis', { docRef }), 'No se reabrió.');
    addNotification({ type: 'info', title: 'Análisis reabierto' });
    onChanged && onChanged();
    await load();
  });
  const createReport = () => run('create', async () => {
    const res = check(await invoke('createFindingsReport', { docRef, version: create.version, area: create.area, analyst: create.analyst }), 'No se creó el reporte.');
    addNotification({ type: 'success', title: 'Reporte creado en Confluence', description: res.templateSource === 'builtin' ? 'No se pudo leer la página de la plantilla: se usó la copia de Test Pulse con las mismas secciones.' : 'Creado con la plantilla del equipo.' });
    onChanged && onChanged();
    if (create.analyze && onAnalyze) onAnalyze();
    await load();
  });
  const complete = () => run('complete', async () => {
    check(await invoke('completeReportTemplate', { docRef }), 'No se completó.');
    addNotification({ type: 'success', title: 'Reporte completado con la plantilla', description: 'Se agregaron las secciones que faltaban; los hallazgos se conservaron.' });
    await load();
  });
  const tryClose = () => { if (!dirty) onClose(); else setConfirmLeave(true); };

  const doc = data?.document || {};
  const total = findings.length;
  const attended = total - pending.length;
  const closed = Boolean(data?.analysis?.closedAt);
  const closeBlock = !data?.canClose ? 'Solo los editores de Ciclo de vida pueden cerrar el análisis.'
    : dirty ? 'Guarda los cambios antes de cerrar.'
      : pending.length ? `Faltan ${pending.length} hallazgo${pending.length === 1 ? '' : 's'} por atender (Aclarado o Ajustado).`
        : !closeForm.conclusion.trim() ? 'Escribe la conclusión de QA.' : '';

  return (
    <div className="tp5-modal-backdrop" style={{ zIndex: 3000 }} onClick={() => !busy && tryClose()}>
      <div className="tp5-modal tp5-arexreview tp5-ws" role="dialog" aria-modal="true" aria-label={`Reporte de hallazgos de ${doc.name || 'documento'}`} onClick={e => e.stopPropagation()}>
        <div className="tp5-modal__head">
          <div style={{ minWidth: 0, flex: 1 }}>
            <span className="tp5-eyebrow">Reporte de hallazgos{doc.docType ? ` · ${doc.docType}` : ''}</span>
            <h2 className="tp5-h2 tp5-ellipsis" style={{ margin: 0 }}>{doc.name || 'Documento'}{data?.general?.version ? ` · v${data.general.version}` : ''}</h2>
            {data?.updatedAt && <span className="tp5-subtle tp5-small">Confluence versión {data.version} · actualizado {new Date(data.updatedAt).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' })}</span>}
          </div>
          {data && !data.noReport && !data.error && (
            <span className={`tp5-loz tp5-loz--${closed ? 'success' : pending.length ? 'warning' : 'success'}`}>{closed ? 'ANÁLISIS CERRADO' : pending.length ? 'CON OBSERVACIONES' : 'TODO ATENDIDO'}</span>
          )}
          {onAnalyze && data && !data.noReport && !closed && <button type="button" className="tp5-arexbtn tp5-arexbtn--sm" onClick={onAnalyze}><span className="tp5-spark" aria-hidden="true">✨</span>Analizar avance</button>}
          <button type="button" className="tp5-iconbtn" aria-label="Cerrar" disabled={!!busy} onClick={tryClose}>✕</button>
        </div>

        <div className="tp5-modal__body">
          {!data && <span className="tp5-subtle">Leyendo el reporte de Confluence…</span>}
          {data?.error && <div className="tp5-arexbanner">⚠ {data.error}{data.url && <button type="button" className="tp5-link" onClick={() => openLink(data.url)}>Abrir en Confluence ↗</button>}</div>}

          {/* No report yet: create it from the template. */}
          {data?.noReport && (
            <div className="tp5-ws__create">
              <p className="tp5-small" style={{ margin: 0 }}>Se crea en Confluence con la <strong>plantilla del equipo</strong> (Template de Hallazgos de QA Estático) y la sección 1 llena: documento, nombre, iniciativa, fecha y fuente. {doc.sourceUrl ? 'Queda como subpágina del documento.' : 'Queda bajo la página padre de reportes (Configuración › AREX 5.0).'}</p>
              <div className="tp5-ws__grid">
                <label className="tp5-field-label">Versión del documento<input className="tp5-input" value={create.version} onChange={e => setCreate(c => ({ ...c, version: e.target.value }))} placeholder="1.0" /></label>
                <label className="tp5-field-label">Área solicitante<input className="tp5-input" value={create.area} onChange={e => setCreate(c => ({ ...c, area: e.target.value }))} placeholder="Negocio / Producto" /></label>
                <label className="tp5-field-label">Analista QA<input className="tp5-input" value={create.analyst} onChange={e => setCreate(c => ({ ...c, analyst: e.target.value }))} placeholder="Tu nombre (si lo dejas vacío)" /></label>
              </div>
              {onAnalyze && <label className="tp5-cfgcheck"><input type="checkbox" checked={create.analyze} onChange={e => setCreate(c => ({ ...c, analyze: e.target.checked }))} /> Pedir a AREX la primera ronda de análisis al crear</label>}
            </div>
          )}

          {data && !data.noReport && !data.error && (
            <>
              {data.minimal && (
                <div className="tp5-arexbanner" style={{ marginBottom: 12 }}>
                  Este reporte lo creó AREX con el formato mínimo (solo datos y tablas).
                  <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn" disabled={!!busy} onClick={complete}>{busy === 'complete' ? 'Completando…' : 'Completar con la plantilla'}</button>
                </div>
              )}
              {!data.recognized && <div className="tp5-arexbanner" style={{ marginBottom: 12 }}>No se encontró la tabla de hallazgos (ID, Tipo, Descripción, Impacto). El reporte se sigue leyendo como antes; edítalo en Confluence.</div>}

              <div className="tp5-ws__metrics">
                <div><strong>{total}</strong><span>Hallazgos</span></div>
                <div><strong className={pending.length ? 'tp5-tone-danger' : undefined}>{pending.length}</strong><span>Por atender</span></div>
                <div><strong className="tp5-tone-success">{attended}</strong><span>Atendidos</span></div>
                <div><strong>{total ? Math.round((attended / total) * 100) : 0} %</strong><span>Avance</span></div>
              </div>

              <div className="tp5-ws__tabs">
                <span role="tablist" className="tp5-seg tp5-seg--sm">
                  {[['findings', 'Hallazgos'], ['questions', 'Preguntas por rol'], ['close', 'Cierre']].map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'is-on' : undefined} onClick={() => setTab(id)}>{label}</button>
                  ))}
                </span>
                {tab === 'findings' && (
                  <span className="tp5-ws__filters">
                    <select className="tp5-select" aria-label="Estado" value={filter.status} onChange={e => setFilter(f => ({ ...f, status: e.target.value }))}><option value="open">Por atender</option><option value="all">Todos</option></select>
                    <select className="tp5-select" aria-label="Impacto" value={filter.impact} onChange={e => setFilter(f => ({ ...f, impact: e.target.value }))}><option value="">Todo impacto</option>{(data.options?.impacts || []).map(i => <option key={i}>{i}</option>)}</select>
                    {owners.length > 0 && <select className="tp5-select" aria-label="Responsable" value={filter.owner} onChange={e => setFilter(f => ({ ...f, owner: e.target.value }))}><option value="">Todo responsable</option>{owners.map(o => <option key={o}>{o}</option>)}</select>}
                  </span>
                )}
              </div>

              {tab === 'findings' && (
                <div className="tp5-ws__list">
                  {shown.length === 0 && <span className="tp5-subtle tp5-small">{total ? 'Ningún hallazgo con estos filtros.' : 'El reporte no tiene hallazgos todavía.'}</span>}
                  {shown.map(f => (
                    <div key={f.id} className={`tp5-ws__row${edits[f.id] ? ' is-dirty' : ''}`}>
                      <span className="tp5-mono tp5-small">{f.id}</span>
                      <span><span className={`tp5-loz tp5-loz--${IMPACT_TONE[f.impact] || 'neutral'}`}>{String(f.impact || '—').toUpperCase()}</span></span>
                      <div className="tp5-ws__text">
                        <span className="tp5-small"><strong>{f.type || 'Hallazgo'}</strong>{f.section ? ` · ${f.section}` : ''}{f.owner ? ` · ${f.owner}` : ''}{f.arex ? ' · AREX' : ''}</span>
                        <span>{f.description}</span>
                        {f.recommendation && <span className="tp5-subtle tp5-small">Sugerencia de QA: {f.recommendation}</span>}
                        <input className="tp5-input tp5-ws__resp" aria-label={`Respuesta funcional de ${f.id}`} placeholder="Respuesta funcional" disabled={closed}
                          value={f.response || ''} onChange={e => edit(f.id, { response: e.target.value })} />
                      </div>
                      <select className={`tp5-select tp5-ws__status tp5-ws__status--${STATUS_TONE[f.status] || 'neutral'}`} aria-label={`Estado de ${f.id}`} disabled={closed}
                        value={(data.options?.statuses || []).includes(f.status) ? f.status : ''} onChange={e => edit(f.id, { status: e.target.value })}>
                        {!(data.options?.statuses || []).includes(f.status) && <option value="">{f.status || 'Sin estado'}</option>}
                        {(data.options?.statuses || []).map(s => <option key={s}>{s}</option>)}
                      </select>
                      <select className="tp5-select" aria-label={`Ajuste requerido en ${f.id}`} disabled={closed}
                        value={(data.options?.adjust || []).includes(f.adjust) ? f.adjust : ''} onChange={e => edit(f.id, { adjust: e.target.value })}>
                        <option value="">Ajuste…</option>
                        {(data.options?.adjust || []).map(s => <option key={s} value={s}>Ajuste: {s}</option>)}
                      </select>
                    </div>
                  ))}
                  {adds.map((a, i) => (
                    <div key={`new-${i}`} className="tp5-ws__row is-dirty">
                      <span className="tp5-mono tp5-small">Nuevo</span>
                      <span><span className={`tp5-loz tp5-loz--${IMPACT_TONE[a.impact] || 'neutral'}`}>{a.impact.toUpperCase()}</span></span>
                      <div className="tp5-ws__text"><span className="tp5-small"><strong>{a.type}</strong>{a.section ? ` · ${a.section}` : ''} · {a.owner}</span><span>{a.description}</span></div>
                      <span className="tp5-small">Pendiente</span>
                      <button type="button" className="tp5-link tp5-link--danger" onClick={() => setAdds(list => list.filter((_, j) => j !== i))}>Quitar</button>
                    </div>
                  ))}
                  {!closed && !addForm && <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--secondary" style={{ alignSelf: 'flex-start' }} onClick={() => setAddForm({ ...EMPTY_ADD })}>+ Agregar hallazgo manual</button>}
                  {addForm && (
                    <div className="tp5-ws__add">
                      <div className="tp5-ws__grid">
                        <label className="tp5-field-label">Tipo<select className="tp5-select" value={addForm.type} onChange={e => setAddForm(f => ({ ...f, type: e.target.value }))}>{(data.options?.types || []).map(t => <option key={t}>{t}</option>)}</select></label>
                        <label className="tp5-field-label">Impacto<select className="tp5-select" value={addForm.impact} onChange={e => setAddForm(f => ({ ...f, impact: e.target.value }))}>{(data.options?.impacts || []).map(t => <option key={t}>{t}</option>)}</select></label>
                        <label className="tp5-field-label">Responsable de aclaración<input className="tp5-input" list="tp5-ws-owners" value={addForm.owner} onChange={e => setAddForm(f => ({ ...f, owner: e.target.value }))} /></label>
                        <label className="tp5-field-label">Sección / referencia<input className="tp5-input" value={addForm.section} onChange={e => setAddForm(f => ({ ...f, section: e.target.value }))} placeholder="4.2 Criterios de aceptación" /></label>
                      </div>
                      <datalist id="tp5-ws-owners">{(data.options?.owners || []).map(o => <option key={o} value={o} />)}</datalist>
                      <label className="tp5-field-label">Descripción del hallazgo<textarea className="tp5-input" rows={2} value={addForm.description} onChange={e => setAddForm(f => ({ ...f, description: e.target.value }))} /></label>
                      <label className="tp5-field-label">Sugerencia de QA<textarea className="tp5-input" rows={2} value={addForm.recommendation} onChange={e => setAddForm(f => ({ ...f, recommendation: e.target.value }))} /></label>
                      <div className="tp5-btnrow">
                        <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--secondary" onClick={() => setAddForm(null)}>Cancelar</button>
                        <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--primary" disabled={!addForm.description.trim()} onClick={() => { setAdds(list => [...list, addForm]); setAddForm(null); }}>Agregar</button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {tab === 'questions' && (
                <div className="tp5-ws__list">
                  <span className="tp5-subtle tp5-small">Lo que cada área debe aclarar (hallazgos por atender). Al guardar se escribe en la sección 7 del reporte, salvo que el equipo ya la haya escrito a mano: esa no se toca.</span>
                  {pending.length === 0 && <span className="tp5-small">Sin preguntas abiertas: todos los hallazgos están atendidos.</span>}
                  {[...new Set(pending.map(f => f.owner || 'Sin responsable'))].map(role => (
                    <div key={role} className="tp5-ws__role">
                      <strong>{role}</strong>
                      <ul>{pending.filter(f => (f.owner || 'Sin responsable') === role).map(f => <li key={f.id} className="tp5-small"><span className="tp5-mono">{f.id}</span> {f.recommendation || f.description}</li>)}</ul>
                    </div>
                  ))}
                </div>
              )}

              {tab === 'close' && (
                <div className="tp5-ws__list">
                  <div className="tp5-arexbanner">{data.summary}</div>
                  {closed ? (
                    <>
                      <span className="tp5-small">Análisis cerrado el {new Date(data.analysis.closedAt).toLocaleDateString('es-MX')}. <strong>Conclusión de QA:</strong> {data.conclusion || '—'} · <strong>Siguiente acción:</strong> {data.nextAction || '—'}</span>
                      {data.canClose && <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--secondary" style={{ alignSelf: 'flex-start' }} disabled={!!busy} onClick={reopen}>Reabrir análisis</button>}
                    </>
                  ) : (
                    <>
                      <label className="tp5-field-label">Conclusión de QA<textarea className="tp5-input" rows={3} value={closeForm.conclusion} onChange={e => setCloseForm(f => ({ ...f, conclusion: e.target.value }))} placeholder="El documento puede continuar: los hallazgos se aclararon y se ajustó la versión 1.3." /></label>
                      <label className="tp5-field-label">Siguiente acción esperada<select className="tp5-select" value={closeForm.nextAction} onChange={e => setCloseForm(f => ({ ...f, nextAction: e.target.value }))}>{[...new Set([...NEXT_ACTIONS, closeForm.nextAction].filter(Boolean))].map(a => <option key={a}>{a}</option>)}</select></label>
                      {closeBlock && <span className="tp5-subtle tp5-small">{closeBlock}</span>}
                      <button type="button" className="tp5-btn tp5-btn--primary" style={{ alignSelf: 'flex-start' }} disabled={!!busy || !!closeBlock} onClick={closeAnalysis}>{busy === 'close' ? 'Cerrando…' : 'Cerrar análisis'}</button>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="tp5-modal__foot">
          {data?.noReport ? (
            <>
              <span style={{ marginLeft: 'auto' }} />
              <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={tryClose}>Cancelar</button>
              <button type="button" className="tp5-btn tp5-btn--primary" disabled={!!busy} onClick={createReport}>{busy === 'create' ? 'Creando…' : 'Crear en Confluence'}</button>
            </>
          ) : (
            confirmLeave ? (
              <>
                <span className="tp5-small tp5-tone-warning">¿Cerrar sin guardar {dirty} cambio{dirty === 1 ? '' : 's'}?</span>
                <span style={{ marginLeft: 'auto' }} />
                <button type="button" className="tp5-btn tp5-btn--secondary" onClick={() => setConfirmLeave(false)}>Seguir editando</button>
                <button type="button" className="tp5-btn tp5-btn--secondary tp5-tone-danger" onClick={onClose}>Descartar y cerrar</button>
              </>
            ) : <>
              {dirty > 0 && <span className="tp5-small tp5-tone-warning">✎ {dirty} cambio{dirty === 1 ? '' : 's'} sin guardar</span>}
              <span style={{ marginLeft: 'auto' }} />
              {data?.url && <button type="button" className="tp5-btn tp5-btn--secondary" onClick={() => openLink(data.url)}>Ver en Confluence ↗</button>}
              {data && !data.error && data.recognized && <button type="button" className="tp5-btn tp5-btn--primary" disabled={!!busy || !dirty} onClick={save}>{busy === 'save' ? 'Guardando…' : 'Guardar en Confluence'}</button>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
