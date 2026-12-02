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
import { extractKbText, KB_FILE_ACCEPT } from '../utils/docTextExtract';
import { listPageAttachments, downloadAttachment, pageIdOfUrl, withTimeout } from '../utils/confluenceAttachments';

export default function ArexKnowledgeCard({ projectId, addNotification }) {
  const [data, setData] = useState(null);      // { knowledge, canManage }
  const [text, setText] = useState('');        // one URL per line
  const [children, setChildren] = useState(true);
  const [parentUrl, setParentUrl] = useState(''); // v5.12.0: where new findings reports are created
  const [templateUrl, setTemplateUrl] = useState(''); // v6.0.0: template page of new findings reports
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [test, setTest] = useState(null);
  const [files, setFiles] = useState([]);      // v5.14.0: uploaded knowledge files
  const [uploading, setUploading] = useState('');
  // v5.16.1: every hook goes BEFORE the early returns below (React error #310 otherwise).
  const [syncing, setSyncing] = useState('');

  useEffect(() => {
    if (!projectId) return undefined;
    let cancelled = false;
    invoke('getArexKnowledge', { projectId })
      .then(res => { if (cancelled) return; setData(res); setText((res?.knowledge?.pages || []).map(p => p.url).join('\n')); setChildren(res?.knowledge?.includeChildren !== false); setParentUrl(res?.knowledge?.reportParentUrl || ''); setTemplateUrl(res?.knowledge?.reportTemplateUrl || ''); setFiles(res?.files || []); })
      .catch(err => { if (!cancelled) setData({ error: err?.message || String(err) }); });
    return () => { cancelled = true; };
  }, [projectId]);

  if (!data) return <span className="tp5-subtle tp5-small">Cargando base de conocimiento…</span>;
  if (data.error) return <span className="tp5-subtle tp5-small">No se pudo leer la base de conocimiento: {data.error}</span>;
  const canManage = Boolean(data.canManage);

  const save = async () => {
    setSaving(true);
    try {
      const res = await invoke('saveArexKnowledge', { projectId, knowledge: { pages: text.split('\n').map(s => s.trim()).filter(Boolean), includeChildren: children, reportParentUrl: parentUrl.trim(), reportTemplateUrl: templateUrl.trim() } });
      setData(prev => ({ ...prev, knowledge: res.knowledge }));
      setText(res.knowledge.pages.map(p => p.url).join('\n'));
      addNotification && addNotification({ type: 'success', title: 'Base de conocimiento guardada', description: `${res.knowledge.pages.length} página(s). Los enlaces que no son páginas de Confluence se descartaron.` });
    } catch (err) {
      addNotification && addNotification({ type: 'error', title: 'No se guardó', description: err?.message || String(err) });
    } finally { setSaving(false); }
  };
  // v5.14.0: Excel / CSV / Word / PDF in the knowledge base (text extracted in the browser).
  const uploadKb = async (file) => {
    if (!file) return;
    setUploading(file.name);
    try {
      const { text, filename, sheets, truncated } = await withTimeout(extractKbText(file), 90000, `Leer "${file.name}"`);
      const res = await invoke('saveArexKbFile', { projectId, text, filename, sheets });
      if (!res || res.error) throw new Error(res?.error || 'No se guardó el archivo.');
      setFiles(res.files || []);
      addNotification && addNotification({ type: 'success', title: `Agregado a la base: ${filename}`, description: `${text.length.toLocaleString('es-MX')} caracteres${sheets ? ` de ${sheets} hoja(s)` : ''}${truncated ? ' (se tomaron los primeros 200 mil)' : ''}. Si ya existía un archivo con ese nombre, se reemplazó.` });
    } catch (err) {
      addNotification && addNotification({ type: 'error', title: 'No se pudo agregar el archivo', description: err?.message || String(err) });
    } finally { setUploading(''); }
  };
  // v5.16.0: pages whose content is an ATTACHMENT (e.g. an Excel): its text joins the base.
  const syncAttachments = async () => {
    const ids = [...new Set(text.split('\n').map(pageIdOfUrl).filter(Boolean))];
    if (!ids.length) { addNotification && addNotification({ type: 'info', title: 'No hay páginas configuradas' }); return; }
    const done = []; const failed = []; let latest = files;
    try {
      for (const id of ids) {
        setSyncing('Buscando adjuntos…');
        let list = [];
        try { list = (await listPageAttachments(id)).filter(a => a.supported); }
        catch (err) { failed.push(err?.message || String(err)); continue; }
        for (const att of list) {
          setSyncing(`Leyendo ${att.title}…`);
          try {
            const file = await downloadAttachment(id, att);
            const { text: t, sheets } = await withTimeout(extractKbText(file), 90000, `Leer "${att.title}"`);
            const res = await invoke('saveArexKbFile', { projectId, text: t, filename: att.title, sheets });
            if (!res || res.error) throw new Error(res?.error || 'No se guardó.');
            latest = res.files || latest;
            done.push(`${att.title} (${t.length.toLocaleString('es-MX')} caracteres)`);
          } catch (err) { failed.push(`${att.title}: ${err?.message || err}`); }
        }
      }
    } finally { setSyncing(''); setFiles(latest); }
    if (done.length) addNotification && addNotification({ type: 'success', title: `Adjuntos sincronizados: ${done.length}`, description: done.join(' · ') });
    if (failed.length) addNotification && addNotification({ type: 'error', title: 'Algunos adjuntos no se pudieron leer', description: failed.slice(0, 3).join(' · ') });
    if (!done.length && !failed.length) addNotification && addNotification({ type: 'info', title: 'Las páginas no tienen adjuntos Excel, CSV, Word o PDF' });
  };

  const removeKb = async (f) => {
    try { const res = await invoke('deleteArexKbFile', { projectId, id: f.id }); setFiles(res?.files || []); }
    catch (err) { addNotification && addNotification({ type: 'error', title: 'No se pudo quitar', description: err?.message || String(err) }); }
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
      <div className="tp5-field-label">Archivos (Excel, CSV, Word, PDF) · {files.length} de 20
        <span className="tp5-subtle tp5-small">Para lo que vive en Google Sheets o Drive: descárgalo como .xlsx / .csv / .docx / .pdf y súbelo aquí. Solo se guarda el texto (las hojas, fila por fila con sus encabezados); el archivo no se sube. Subir uno con el mismo nombre lo reemplaza.</span>
        {files.map(f => (
          <span key={f.id} className="tp5-small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            📄 <strong>{f.filename}</strong>
            <span className="tp5-subtle">{f.sheets ? `${f.sheets} hoja(s) · ` : ''}{Math.round(f.chars / 1000)} mil caracteres · {String(f.uploadedAt).slice(0, 10)}</span>
            {canManage && <button type="button" className="tp5-link tp5-link--danger" onClick={() => removeKb(f)}>Quitar</button>}
          </span>
        ))}
        {canManage && (
          <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn" style={{ alignSelf: 'flex-start' }} disabled={!!syncing} onClick={syncAttachments}
            title="Lee los adjuntos (Excel, CSV, Word, PDF) de las páginas configuradas y los agrega a la base; vuelve a usarlo cuando un adjunto cambie">
            {syncing || 'Sincronizar adjuntos de las páginas'}
          </button>
        )}
        {canManage && (
          <label className="tp5-btn tp5-btn--sm tp5-aibtn" style={{ alignSelf: 'flex-start', cursor: uploading ? 'wait' : 'pointer' }}>
            {uploading ? `Leyendo ${uploading}…` : 'Cargar archivo'}
            <input type="file" accept={KB_FILE_ACCEPT} hidden disabled={!!uploading} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; uploadKb(f); }} />
          </label>
        )}
      </div>
      <label className="tp5-field-label">Página padre para los reportes de hallazgos
        <input className="tp5-input" disabled={!canManage} value={parentUrl} onChange={e => setParentUrl(e.target.value)} placeholder="https://…/wiki/spaces/…/pages/123456/Reportes de hallazgos" />
        <span className="tp5-subtle tp5-small">Ahí se crean los reportes de documentos que no están en Confluence (Google Drive). Los de Confluence se crean como subpágina del propio documento.</span>
      </label>
      <label className="tp5-field-label">Plantilla del reporte de hallazgos
        <input className="tp5-input" disabled={!canManage} value={templateUrl} onChange={e => setTemplateUrl(e.target.value)} placeholder="Vacío = Template de Hallazgos de QA Estático (espacio CU2)" />
        <span className="tp5-subtle tp5-small">Los reportes nuevos se crean copiando esta página (sus secciones y tablas) con los datos generales llenos. Si no se puede leer, Test Pulse usa su copia de la plantilla de CU2.</span>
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
          <span>{test.configured ? `Test Pulse puede leer ${test.readable.length} fuente(s) para ti:` : 'No hay páginas ni archivos configurados.'}</span>
          {test.readable.slice(0, 35).map((p, i) => <span key={p.url || i} className="tp5-subtle">· {p.title} ({Math.round(p.chars / 1000)} mil caracteres)</span>)}
          {query && (test.results.length
            ? test.results.map((r, i) => <div key={i} className="tp5-arexbanner"><strong>{r.title}</strong>: {r.passage.slice(0, 280)}{r.passage.length > 280 ? '…' : ''}</div>)
            : <span className="tp5-subtle">Ningún fragmento coincide con la pregunta de prueba.</span>)}
        </div>
      )}
    </section>
  );
}
