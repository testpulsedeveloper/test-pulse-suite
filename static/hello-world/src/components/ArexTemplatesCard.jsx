/**
 * ArexTemplatesCard.jsx — Configuración › AREX 5.0 (v5.7.0).
 *
 * The standard templates that AREX 5.0 (the Rovo agent of Test Pulse) must follow when it
 * refines a test case, a story or an epic, or drafts a bug from a failed Test Run. Each template
 * is a list of sections (name, format, required) plus guidance for the agent. Test Pulse rejects
 * any suggestion that does not follow them, so the format is the same every time.
 *
 * Everybody in the project can read them; only project administrators edit (the backend checks
 * again). "Restablecer" goes back to the standard templates of the team.
 */
import React, { useEffect, useState } from 'react';
import { invoke } from '../utils/queryClient';

const KINDS = ['case', 'story', 'epic', 'bug'];
const FORMATS = [
  { id: 'field', label: 'Dato corto (Etiqueta: valor)' },
  { id: 'text', label: 'Texto' },
  { id: 'list', label: 'Lista (una línea por punto)' },
  { id: 'steps', label: 'Pasos (acción | resultado esperado)' },
  { id: 'table', label: 'Tabla (| col | col |)' },
  { id: 'gherkin', label: 'Gherkin en texto (Dado / Cuando / Entonces)' },
  { id: 'feature', label: 'Gherkin en bloque de código (Feature / Examples)' }
];

export default function ArexTemplatesCard({ projectId, addNotification }) {
  const [data, setData] = useState(null);   // { templates, canManage, labels }
  const [kind, setKind] = useState('case');
  const [draft, setDraft] = useState(null); // templates being edited
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!projectId) return undefined;
    let cancelled = false;
    invoke('getArexTemplates', { projectId })
      .then(res => { if (!cancelled) { setData(res); setDraft(res?.templates || null); } })
      .catch(err => { if (!cancelled) setData({ error: err?.message || String(err) }); });
    return () => { cancelled = true; };
  }, [projectId]);

  if (!data) return <span className="tp5-subtle tp5-small">Cargando plantillas de AREX…</span>;
  if (data.error) return <span className="tp5-subtle tp5-small">No se pudieron leer las plantillas: {data.error}</span>;
  const canManage = Boolean(data.canManage);
  const tpl = draft?.[kind] || { sections: [], guidance: '' };
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.templates);

  const setTpl = (fn) => setDraft(prev => ({ ...prev, [kind]: fn(prev[kind]) }));
  const setSec = (i, patch) => setTpl(t => ({ ...t, sections: t.sections.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
  const move = (i, d) => setTpl(t => { const s = [...t.sections]; const j = i + d; if (j < 0 || j >= s.length) return t; [s[i], s[j]] = [s[j], s[i]]; return { ...t, sections: s }; });

  const save = async (templates) => {
    setSaving(true);
    try {
      const res = await invoke('saveArexTemplates', { projectId, templates });
      setData(prev => ({ ...prev, templates: res.templates }));
      setDraft(res.templates);
      addNotification && addNotification({ type: 'success', title: 'Plantillas de AREX guardadas', description: 'AREX 5.0 usará esta estructura desde su siguiente respuesta.' });
    } catch (err) {
      addNotification && addNotification({ type: 'error', title: 'No se guardaron las plantillas', description: err?.message || String(err) });
    } finally { setSaving(false); }
  };

  return (
    <section className="tp5-card tp5-cfgcard tp5-arexcfg">
      <p className="tp5-subtle tp5-small" style={{ margin: 0 }}>
        <strong>AREX 5.0</strong> es el agente de Rovo de Test Pulse. Al refinar un caso, una historia o una épica, o al preparar un bug desde un Run fallido, <strong>tiene que llenar exactamente estas secciones</strong>; si no las respeta, Test Pulse rechaza la propuesta y le pide corregirla. Lo que propone queda como sugerencia: tú la revisas y decides si se aplica.
      </p>
      <span role="group" aria-label="Plantilla" className="tp5-seg">
        {KINDS.map(k => <button key={k} type="button" className={kind === k ? 'is-on' : undefined} aria-pressed={kind === k} onClick={() => setKind(k)}>{data.labels?.[k] || k}</button>)}
      </span>
      <label className="tp5-field-label">Indicaciones para AREX
        <textarea className="tp5-input" rows={3} disabled={!canManage} value={tpl.guidance || ''} onChange={e => setTpl(t => ({ ...t, guidance: e.target.value }))} />
      </label>
      <div className="tp5-arexcfg__list">
        <div className="tp5-arexcfg__row tp5-arexcfg__head"><span>Sección</span><span>Formato</span><span>Obligatoria</span><span>Ayuda para AREX</span><span /></div>
        {tpl.sections.map((sec, i) => (
          <div key={`${sec.id}-${i}`} className="tp5-arexcfg__row">
            <input className="tp5-input" aria-label="Nombre de la sección" disabled={!canManage} value={sec.label} onChange={e => setSec(i, { label: e.target.value })} />
            <select className="tp5-select" aria-label="Formato" disabled={!canManage} value={sec.kind} onChange={e => setSec(i, { kind: e.target.value })}>
              {FORMATS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
            <label className="tp5-cfgcheck"><input type="checkbox" disabled={!canManage} checked={Boolean(sec.required)} onChange={e => setSec(i, { required: e.target.checked })} /> Sí</label>
            <input className="tp5-input" aria-label="Ayuda" disabled={!canManage} value={sec.hint || ''} onChange={e => setSec(i, { hint: e.target.value })} />
            {canManage ? (
              <span className="tp5-arexcfg__ops">
                <button type="button" className="tp5-xbtn" aria-label="Subir" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className="tp5-xbtn" aria-label="Bajar" disabled={i === tpl.sections.length - 1} onClick={() => move(i, 1)}>↓</button>
                <button type="button" className="tp5-xbtn" aria-label={`Quitar ${sec.label}`} onClick={() => setTpl(t => ({ ...t, sections: t.sections.filter((_, j) => j !== i) }))}>✕</button>
              </span>
            ) : <span />}
          </div>
        ))}
      </div>
      {tpl.requireOneOf?.length > 0 && (
        <span className="tp5-subtle tp5-small">Regla: debe llenar al menos una de {tpl.requireOneOf.map(g => g.map(id => tpl.sections.find(x => x.id === id)?.label || id).join(' o ')).join('; ')}.</span>
      )}
      {canManage ? (
        <div className="tp5-btnrow">
          <button type="button" className="tp5-chip" onClick={() => setTpl(t => ({ ...t, sections: [...t.sections, { id: '', label: 'Nueva sección', kind: 'text', required: false, hint: '' }] }))}>+ Agregar sección</button>
          <button type="button" className="tp5-chip" disabled={saving} onClick={() => save({ ...draft, [kind]: undefined })}>Restablecer esta plantilla</button>
          <span style={{ marginLeft: 'auto' }} />
          {dirty && <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" disabled={saving} onClick={() => setDraft(data.templates)}>Descartar cambios</button>}
          <button type="button" className="tp5-btn tp5-btn--primary tp5-btn--sm" disabled={saving || !dirty} onClick={() => save(draft)}>{saving ? 'Guardando…' : 'Guardar plantillas'}</button>
        </div>
      ) : <span className="tp5-subtle tp5-small">Solo los administradores del proyecto pueden editar las plantillas.</span>}
    </section>
  );
}
