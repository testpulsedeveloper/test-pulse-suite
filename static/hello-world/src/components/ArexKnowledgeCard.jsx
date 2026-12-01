/**
 * ArexKnowledgeCard.jsx — Configuración › AREX 5.0 › Base de conocimiento (v5.10.0).
 *
 * The Confluence pages that hold the project's business knowledge (glossary, business rules,
 * processes…). AREX 5.0 searches them before stating anything about the business and cites the
 * page it used. With "incluir subpáginas", the child pages of each one are searched too (up to 25
 * pages in total). Pages are always read AS THE PERSON asking, so nobody gets content they cannot
 * see in Confluence.
 *
 * "Probar" shows which pages Test Pulse can read for you and the passages a sample question finds.
 * Only project administrators edit the list (the server checks again).
 */
import React, { useEffect, useState } from 'react';
import { invoke } from '../utils/queryClient';

export default function ArexKnowledgeCard({ projectId, addNotification }) {
  const [data, setData] = useState(null);      // { knowledge, canManage }
  const [text, setText] = useState('');        // one URL per line
  const [children, setChildren] = useState(true);
  const [parentUrl, setParentUrl] = useState(''); // v5.12.0: where new findings reports are created
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [test, setTest] = useState(null);

  useEffect(() => {
    if (!projectId) return undefined;
    let cancelled = false;
    invoke('getArexKnowledge', { projectId })
      .then(res => { if (cancelled) return; setData(res); setText((res?.knowledge?.pages || []).map(p => p.url).join('\n')); setChildren(res?.knowledge?.includeChildren !== false); setParentUrl(res?.knowledge?.reportParentUrl || ''); })
      .catch(err => { if (!cancelled) setData({ error: err?.message || String(err) }); });
    return () => { cancelled = true; };
  }, [projectId]);

  if (!data) return <span className="tp5-subtle tp5-small">Cargando base de conocimiento…</span>;
  if (data.error) return <span className="tp5-subtle tp5-small">No se pudo leer la base de conocimiento: {data.error}</span>;
  const canManage = Boolean(data.canManage);

  const save = async () => {
    setSaving(true);
    try {
      const res = await invoke('saveArexKnowledge', { projectId, knowledge: { pages: text.split('\n').map(s => s.trim()).filter(Boolean), includeChildren: children, reportParentUrl: parentUrl.trim() } });
      setData(prev => ({ ...prev, knowledge: res.knowledge }));
      setText(res.knowledge.pages.map(p => p.url).join('\n'));
      addNotification && addNotification({ type: 'success', title: 'Base de conocimiento guardada', description: `${res.knowledge.pages.length} página(s). Los enlaces que no son páginas de Confluence se descartaron.` });
    } catch (err) {
      addNotification && addNotification({ type: 'error', title: 'No se guardó', description: err?.message || String(err) });
    } finally { setSaving(false); }
  };
  const runTest = async () => {
    setTest({ loading: true });
    try { setTest(await invoke('testArexKnowledge', { projectId, query })); }
    catch (err) { setTest({ error: err?.message || String(err) }); }
  };

  return (
    <section className="tp5-card tp5-cfgcard tp5-arexcfg">
      <strong style={{ fontSize: 15 }}>Base de conocimiento de negocio</strong>
      <p className="tp5-subtle tp5-small" style={{ margin: 0 }}>
        Páginas de Confluence con el conocimiento del negocio (glosario, reglas, procesos). AREX las consulta antes de afirmar algo del negocio y <strong>cita la página</strong>; si ahí no está, lo marca como "Pendiente de definición" en lugar de inventarlo. Se leen con los permisos de quien usa AREX.
      </p>
      <label className="tp5-field-label">Páginas de Confluence (una por línea)
        <textarea className="tp5-input" rows={4} disabled={!canManage} value={text} onChange={e => setText(e.target.value)} placeholder="https://…atlassian.net/wiki/spaces/…/pages/123456/Glosario" />
      </label>
      <label className="tp5-cfgcheck"><input type="checkbox" disabled={!canManage} checked={children} onChange={e => setChildren(e.target.checked)} /> Incluir sus subpáginas (hasta 25 páginas en total)</label>
      <label className="tp5-field-label">Página padre para los reportes de hallazgos
        <input className="tp5-input" disabled={!canManage} value={parentUrl} onChange={e => setParentUrl(e.target.value)} placeholder="https://…/wiki/spaces/…/pages/123456/Reportes de hallazgos" />
        <span className="tp5-subtle tp5-small">Ahí se crean los reportes de documentos que no están en Confluence (Google Drive). Los de Confluence se crean como subpágina del propio documento.</span>
      </label>
      <div className="tp5-btnrow">
        {canManage && <button type="button" className="tp5-btn tp5-btn--primary tp5-btn--sm" disabled={saving} onClick={save}>{saving ? 'Guardando…' : 'Guardar páginas'}</button>}
        <input className="tp5-input" style={{ maxWidth: 280 }} value={query} onChange={e => setQuery(e.target.value)} placeholder="Pregunta de prueba (opcional)" aria-label="Pregunta de prueba" />
        <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" onClick={runTest}>Probar</button>
      </div>
      {test?.loading && <span className="tp5-subtle tp5-small">Leyendo páginas…</span>}
      {test?.error && <span className="tp5-tone-danger tp5-small">{test.error}</span>}
      {test && !test.loading && !test.error && (
        <div className="tp5-small" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span>{test.configured ? `Test Pulse puede leer ${test.readable.length} página(s) para ti:` : 'No hay páginas configuradas.'}</span>
          {test.readable.slice(0, 25).map(p => <span key={p.url} className="tp5-subtle">· {p.title} ({Math.round(p.chars / 1000)} mil caracteres)</span>)}
          {query && (test.results.length
            ? test.results.map((r, i) => <div key={i} className="tp5-arexbanner"><strong>{r.title}</strong>: {r.passage.slice(0, 280)}{r.passage.length > 280 ? '…' : ''}</div>)
            : <span className="tp5-subtle">Ningún fragmento coincide con la pregunta de prueba.</span>)}
        </div>
      )}
    </section>
  );
}
