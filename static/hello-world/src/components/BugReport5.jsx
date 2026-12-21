/**
 * BugReport5.jsx — "Reportar bug" inside Test Pulse 5.0 (v5.1.0).
 *
 * Replaces Jira's create dialog: the tester stays in Test Pulse. The panel:
 *   1. reads the bug type of the project and the fields Jira requires for it (getBugCreateMeta);
 *   2. pre-fills the project's template from the run — Resultado actual / esperado (of the failed
 *      step), Precondición, Pasos (the case's steps up to the failed one) and the evidence files —
 *      plus "Datos de prueba", "Frecuencia" and an automatic context block (case, cycle,
 *      environment, run, tester);
 *   3. creates the bug as the user (createBugFromTestPulse), copies the chosen evidence files to
 *      it one by one (copyAttachmentToIssue) and links it to the run with the existing flow.
 * When the project requires a field Test Pulse cannot fill, it offers Jira's own dialog instead.
 *
 * Props: test (the run row, or null when reported from the cycle header), details (case steps),
 *        cycle, cycleTests (runs of the cycle, to link one optionally), environments (catalog,
 *        for environment incidents), projectId, projectConfig, findTc, invoke, addNotification,
 *        onClose, onCreated(key, run|null) → links the bug, onOpenJiraForm().
 *
 * v5.1.1: it also opens from Ejecución's header WITHOUT a run (e.g. an environment incident):
 * the QA team (v8.3.0) chooses "Falla del sistema" or "Incidente de ambiente" (environment +
 * component from the catalog), everybody else reports a system failure and, optionally, the run of the cycle to link; with no run the bug is
 * linked to the cycle itself. Extra evidence can be added from the computer or pasted (⌘V),
 * besides the run's files.
 */
import React, { useEffect, useMemo, useState } from 'react';
import FileTypeIcon5 from './FileTypeIcon5';
import { uploadFileToIssue } from '../utils/jiraAttachments';
import Tp5ChipSelect from './Tp5ChipSelect';

/** Plain text of a step value (string with HTML, or an ADF node). */
const plain = (v) => {
  if (!v) return '';
  if (typeof v === 'string') return v.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
  const out = [];
  const walk = (n) => { if (!n) return; if (n.type === 'text' && n.text) out.push(n.text); (n.content || []).forEach(walk); if (n.type === 'paragraph') out.push('\n'); };
  walk(v);
  return out.join('').replace(/\n{2,}/g, '\n').trim();
};
const nameOf = (u) => (u && typeof u === 'object' ? (u.displayName || '') : '');
const FREQUENCIES = ['Siempre', 'Intermitente', 'Ocurrió una vez'];

/** Picker of one Jira user (for required user fields), with the project's user search. */
function UserField({ value, onChange, invoke, projectId, label }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return undefined; }
    const t = setTimeout(() => { invoke('searchAssignableUsers', { projectId, query: q.trim() }).then(r => setResults(Array.isArray(r) ? r.slice(0, 8) : [])).catch(() => setResults([])); }, 300);
    return () => clearTimeout(t);
  }, [q, invoke, projectId]);
  if (value?.accountId) {
    return <span className="tp5-chipsel__chip">{value.displayName || 'Seleccionado'}<button type="button" aria-label={`Quitar ${label}`} onClick={() => onChange(null)}>✕</button></span>;
  }
  return (
    <span className="tp5-cfgsearch">
      <input className="tp5-input" value={q} placeholder="Busca por nombre…" aria-label={label} onChange={e => setQ(e.target.value)} />
      {results.length > 0 && (
        <span className="tp5-cfgsearch__results">
          {results.map(u => <button key={u.accountId} type="button" className="tp5-cfgperson tp5-cfgperson--pick" onClick={() => { onChange({ accountId: u.accountId, displayName: u.displayName }); setQ(''); }}>{u.displayName}</button>)}
        </span>
      )}
    </span>
  );
}

const MAX_EXTRA = 8; // extra files per bug (each ≤ 10 MB)

export default function BugReport5({ test: runArg, details, cycle, cycleTests = [], environments = [], projectId, projectConfig, findTc, invoke, addNotification, onClose, onCreated, onOpenJiraForm, draft = null }) {
  const fromRun = Boolean(runArg);
  const test = runArg || {};
  // Kind of problem and, for environment incidents, which environment / component failed.
  // v8.3.0: always starts as a system failure (from the cycle it used to start as an environment
  // incident, and many were created by mistake). Only QA can choose the other one.
  const [kind, setKind] = useState('system');
  const cycleEnv = cycle?.schedule?.environment || cycle?.environment || '';
  const [envName, setEnvName] = useState(cycleEnv);
  const [component, setComponent] = useState('');
  const envItem = environments.find(e => e.name === envName);
  // Run to link when reporting from the header (optional).
  const [linkRunId, setLinkRunId] = useState(fromRun ? String(test.id) : '');
  // Extra evidence chosen from the computer or pasted.
  const [extra, setExtra] = useState([]); // File[]
  // v6.3.5: affected version typed by hand when the Jira project has no versions to choose from
  // (its "Versiones afectadas" list is empty). It is written in the bug's description context.
  const [versionText, setVersionText] = useState('');
  // v6.3.8: external evidence links (e.g. a video in Google Drive) the developer opens with their
  // own access. They become the bug's web links in Jira and are listed in the description.
  const [links, setLinks] = useState([]);            // [{ url, title }]
  const [linkForm, setLinkForm] = useState(null);    // { url, title } while adding one
  const linkOk = (u) => /^https:\/\/[^\s<>"]+$/i.test(String(u || '').trim());
  const addLink = () => {
    if (!linkForm || !linkOk(linkForm.url)) return;
    setLinks(prev => [...prev, { url: linkForm.url.trim(), title: linkForm.title.trim() }].slice(0, 10));
    setLinkForm(null);
  };
  const fileRef = React.useRef(null);
  const addFiles = (files) => {
    const ok = [...files].filter(f => f && f.size <= 10 * 1024 * 1024);
    const big = [...files].length - ok.length;
    setExtra(prev => [...prev, ...ok].slice(0, MAX_EXTRA));
    if (big) addNotification({ type: 'warning', title: 'Archivo muy grande', description: 'Cada evidencia puede pesar hasta 10 MB.' });
  };
  const key = test.testCaseKey || test.key;
  const tc = (findTc && (findTc(key) || findTc(test.id))) || {};
  const caseSummary = String(test.summary || tc.summary || '').replace(/^\[Test Run\]\s*/i, '');

  // ── Pre-fill from the run ──
  const prefill = useMemo(() => {
    const steps = details?.type === 'traditional' && Array.isArray(details.content) ? details.content : [];
    const results = Array.isArray(test.stepResults) ? test.stepResults : [];
    const failIdx = results.filter(r => r.status === 'Failed' || r.status === 'Blocked').map(r => r.i - 1).sort((a, b) => a - b)[0];
    const upTo = Number.isInteger(failIdx) ? steps.slice(0, failIdx + 1) : steps;
    const failStep = Number.isInteger(failIdx) ? steps[failIdx] : null;
    const failResult = Number.isInteger(failIdx) ? results.find(r => r.i === failIdx + 1) : null;
    return {
      summary: !fromRun ? '' : (failStep ? `${caseSummary} — falla en el paso ${failIdx + 1}` : caseSummary),
      actual: (failResult?.actual || test.comment || '').trim(),
      expected: plain(failStep?.expectedResult),
      precondition: plain(tc.precondition || tc.rawFields?.precondition || ''),
      steps: upTo.map((s, i) => `${i + 1}. ${plain(s.action)}${s.data ? ` (datos: ${s.data})` : ''}`).join('\n'),
      testData: steps.map(s => s.data).filter(Boolean).join('\n')
    };
  }, [details, test, caseSummary, tc]);

  // v5.7.0: a bug draft written by AREX 5.0 wins over what is read from the run (the person still
  // reviews every field before creating the bug).
  const [summary, setSummary] = useState((draft && draft.summary) || prefill.summary);
  const [tpl, setTpl] = useState(draft ? {
    actual: draft.actual || prefill.actual, expected: draft.expected || prefill.expected, precondition: draft.precondition || prefill.precondition,
    steps: draft.steps || prefill.steps, testData: draft.testData || prefill.testData, frequency: FREQUENCIES.find(f => String(draft.frequency || '').toLowerCase().startsWith(f.toLowerCase().slice(0, 5))) || 'Siempre'
  } : { actual: prefill.actual, expected: prefill.expected, precondition: prefill.precondition, steps: prefill.steps, testData: prefill.testData, frequency: 'Siempre' });
  // v6.3.4: the evidence offered is the one of the run the bug is LINKED to. Opened from the cycle
  // ("Nuevo bug del ciclo"), the chosen run's evidence was never loaded, so nothing was copied to
  // the bug. Its detail (attachments + per-iteration evidence) is now read when it is chosen.
  const [linkedDetail, setLinkedDetail] = useState({ id: '', loading: false, data: null });
  useEffect(() => {
    if (fromRun || !linkRunId) { setLinkedDetail({ id: '', loading: false, data: null }); return undefined; }
    const run = cycleTests.find(r => String(r.id) === linkRunId);
    if (!run) return undefined;
    if (run._detailLoaded) { setLinkedDetail({ id: linkRunId, loading: false, data: run }); return undefined; }
    let alive = true;
    setLinkedDetail({ id: linkRunId, loading: true, data: null });
    invoke('getTestExecution', { cycleId: cycle?.id, testId: run.id, testRunId: run.testRunId || run.testRunKey })
      .then(d => { if (alive) setLinkedDetail({ id: linkRunId, loading: false, data: d && !d.error ? d : run }); })
      .catch(() => { if (alive) setLinkedDetail({ id: linkRunId, loading: false, data: run }); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromRun, linkRunId]);
  const evidenceRun = fromRun ? test : (linkedDetail.id === linkRunId ? linkedDetail.data : null);
  const evidences = useMemo(() => {
    const src = evidenceRun || {};
    const all = [...(src.evidences || []), ...(src.iterations || []).flatMap(it => it.evidences || [])].filter(e => e && typeof e === 'object' && e.id);
    const seen = new Set();
    return all.filter(e => (seen.has(String(e.id)) ? false : seen.add(String(e.id))));
  }, [evidenceRun]);
  const [evSel, setEvSel] = useState(() => new Set(evidences.slice(0, 5).map(e => String(e.id))));
  // A different run → its first evidence files come pre-selected (as when opened from the run).
  const evidenceIds = evidences.map(e => String(e.id)).join(',');
  useEffect(() => { if (!fromRun) setEvSel(new Set(evidences.slice(0, 5).map(e => String(e.id)))); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [evidenceIds]);

  // ── Jira fields of the bug type ──
  const [meta, setMeta] = useState(null); // { issueType, issueTypes, fields, unsupportedRequired } | { error }
  const [typeId, setTypeId] = useState('');
  const [values, setValues] = useState({});
  useEffect(() => {
    let alive = true;
    setMeta(null);
    invoke('getBugCreateMeta', { projectId, config: projectConfig, issueTypeId: typeId || undefined })
      .then(r => { if (!alive) return; setMeta(r || { error: 'Sin respuesta' }); if (r?.issueType && !typeId) setTypeId(r.issueType.id); })
      .catch(e => alive && setMeta({ error: e?.message || 'No se pudo leer Jira' }));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeId]);

  const fields = meta?.fields || [];
  // v8.3.0: told by the server, which checks it again on creation. It is remembered because the
  // fields are read again when the issue type changes.
  const [canReportEnv, setCanReportEnv] = useState(false);
  useEffect(() => { if (meta && !meta.error) setCanReportEnv(meta.canReportEnv === true); }, [meta]);
  const missing = fields.filter(f => f.required && f.supported && (values[f.fieldId] === undefined || values[f.fieldId] === '' || (Array.isArray(values[f.fieldId]) && !values[f.fieldId].length)));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const linkRun = linkRunId ? (fromRun && String(test.id) === linkRunId ? test : cycleTests.find(r => String(r.id) === linkRunId)) : null;
  const linkKey = linkRun ? (linkRun.testCaseKey || linkRun.key) : '';
  const context = [
    ['Tipo de problema', kind === 'env' ? 'Incidente de ambiente' : 'Falla del sistema'],
    ['Ambiente', kind === 'env' ? envName : cycleEnv],
    ['Componente', kind === 'env' ? component : ''],
    ['Versión afectada', versionText.trim()],
    ['Caso de prueba', linkRun ? `${linkKey} — ${String(linkRun.summary || '').replace(/^\[Test Run\]\s*/i, '')}` : ''],
    ['Ciclo', cycle?.summary || cycle?.key || ''],
    ['Ejecución (Test Run)', linkRun?.testRunKey || ''],
    ['Tester', fromRun ? (nameOf(test.executedBy) || nameOf(test.assignee)) : '']
  ];

  const submit = async () => {
    setError('');
    if (!summary.trim()) { setError('El resumen es obligatorio.'); return; }
    if (missing.length) { setError(`Faltan campos obligatorios: ${missing.map(f => f.name).join(', ')}.`); return; }
    setBusy('Creando el bug en Jira…');
    try {
      const chosen = evidences.filter(e => evSel.has(String(e.id)));
      const res = await invoke('createBugFromTestPulse', {
        projectId, issueTypeId: typeId, summary: summary.trim(),
        // v8.16.0: role / name / hasOptions let the server check the fields the project made required.
        fields: fields.filter(f => f.supported).map(f => ({ fieldId: f.fieldId, shape: f.shape, rich: f.rich, value: values[f.fieldId], role: f.role || '', name: f.name, hasOptions: f.hasOptions !== false })),
        // v8.16.0: copied to the bug's Environment field (shown in the bug panel).
        environment: kind === 'env' ? envName : cycleEnv,
        // v6.3.9: a run's link evidence goes to the bug as a link (it is not a file to copy).
        template: { ...tpl, evidence: [...chosen.filter(e => !e.isLink).map(e => e.filename || e.name || `evidencia ${e.id}`), ...extra.map(f => f.name)], links: [...links, ...chosen.filter(e => e.isLink && e.url).map(e => ({ url: e.url, title: e.filename || '' }))], context },
        // v5.3.0: environment incidents are recorded apart (Calidad › Impedimentos, not defects).
        ...(kind === 'env' ? { incident: { kind: 'env', cycleId: cycle?.id ? String(cycle.id) : '', env: envName, component } } : {})
      });
      if (!res?.success) { setError(res?.error || 'Jira no creó el bug.'); setBusy(''); return; }
      // Evidence: one call per file (far from Forge's time limit); a failure does not undo the bug.
      const notCopied = (res.linkFailed || []).map(t => `${t} (enlace)`);
      const files = chosen.filter(e => !e.isLink);
      for (let i = 0; i < files.length; i++) {
        setBusy(`Copiando evidencia ${i + 1} de ${files.length}…`);
        const c = await invoke('copyAttachmentToIssue', { attachmentId: String(files[i].id), issueKey: res.key }).catch(() => ({ error: true }));
        if (!c?.success) notCopied.push(files[i].filename || files[i].id);
      }
      // Extra files from the computer / pasted: uploaded straight to the new bug.
      for (let i = 0; i < extra.length; i++) {
        setBusy(`Subiendo evidencia adicional ${i + 1} de ${extra.length}…`);
        // v6.3.7: straight from the browser to Jira (multipart); documents of a few MB used to be
        // rejected silently by the resolver payload limit and the bug was created without them.
        try {
          await uploadFileToIssue(res.key, extra[i]);
        } catch (err) { notCopied.push(`${extra[i].name} (${err?.message || 'error'})`); }
      }
      setBusy(linkRun ? 'Ligando el bug a la ejecución…' : 'Ligando el bug al ciclo…');
      await onCreated(res.key, linkRun);
      addNotification({
        type: notCopied.length ? 'error' : 'success',
        ...(notCopied.length ? { duration: 15000 } : {}),
        title: `Bug ${res.key} creado y ligado`,
        description: notCopied.length ? `No se adjuntaron: ${notCopied.join(', ')}.` : `Con ${chosen.length + extra.length + links.length} evidencia${chosen.length + extra.length + links.length === 1 ? '' : 's'}${linkRun ? '' : ' · ligado al ciclo'}.`
      });
      onClose();
    } catch (e) {
      setError(e?.message || 'No se pudo crear el bug.');
      setBusy('');
    }
  };

  const setV = (id, v) => setValues(prev => ({ ...prev, [id]: v }));
  const control = (f) => {
    const v = values[f.fieldId];
    if (!f.supported) return <span className="tp5-subtle tp5-small">Este campo solo se llena en el formulario de Jira.</span>;
    if (['option', 'priority', 'version', 'option-with-child'].includes(f.shape)) {
      // v6.1.7: Jira gave no values for this list in this project (e.g. "*Severity" in a project
      // whose field context has no options). Say so, instead of an empty "Sin definir" list.
      if (f.shape !== 'priority' && f.options.length === 0) {
        return (
          <span className="tp5-subtle tp5-small" role="note">
            Jira no tiene opciones de «{f.name}» configuradas para este proyecto. Pide a un administrador de Jira que las agregue al contexto del campo; mientras tanto, el bug se crea sin este dato.
          </span>
        );
      }
      return (
        <select className="tp5-select tp5-select--full" value={v || ''} aria-label={f.name} onChange={e => setV(f.fieldId, e.target.value)}>
          <option value="">{f.required ? 'Selecciona…' : 'Sin definir'}</option>
          {f.options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      );
    }
    if (['array:option', 'array:version', 'array:component'].includes(f.shape)) {
      return <Tp5ChipSelect ariaLabel={f.name} value={v || []} options={f.options.map(o => ({ value: o.id, label: o.label }))} emptyText="Ninguno" onChange={next => setV(f.fieldId, next)} />;
    }
    if (f.shape === 'user' || f.shape === 'array:user') return <UserField value={Array.isArray(v) ? v[0] : v} onChange={u => setV(f.fieldId, u ? (f.shape === 'user' ? u : [u]) : null)} invoke={invoke} projectId={projectId} label={f.name} />;
    if (f.shape === 'number') return <input className="tp5-input" type="number" value={v || ''} aria-label={f.name} onChange={e => setV(f.fieldId, e.target.value)} />;
    if (f.shape === 'date') return <input className="tp5-input" type="date" value={v || ''} aria-label={f.name} onChange={e => setV(f.fieldId, e.target.value)} />;
    if (f.rich) return <textarea className="tp5-textarea" rows={2} value={v || ''} aria-label={f.name} onChange={e => setV(f.fieldId, e.target.value)} />;
    return <input className="tp5-input" value={v || ''} aria-label={f.name} placeholder={f.shape === 'array:string' ? 'Separadas por coma' : ''} onChange={e => setV(f.fieldId, e.target.value)} />;
  };
  const area = (k, label, rows, help) => (
    <label className="tp5-field"><span>{label}</span>
      <textarea className="tp5-textarea" rows={rows} value={tpl[k]} onChange={e => setTpl(t => ({ ...t, [k]: e.target.value }))} />
      {help && <small>{help}</small>}
    </label>
  );

  return (
    <div className="tp5-drawer-backdrop tp5-drawer-backdrop--top" role="presentation" onClick={() => !busy && onClose()}>
      <aside className="tp5-drawer tp5-bugdrawer" role="dialog" aria-modal="true" aria-labelledby="tp5-bug-title" onClick={e => e.stopPropagation()}
        onPaste={e => {
          // A pasted screenshot becomes an extra evidence file (text pastes are left alone).
          const imgs = [...(e.clipboardData?.items || [])].filter(it => it.kind === 'file').map(it => it.getAsFile()).filter(Boolean);
          if (!imgs.length) return;
          e.preventDefault();
          addFiles(imgs.map((b, i) => new File([b], b.name && b.name !== 'image.png' ? b.name : `captura_${new Date().toISOString().replace(/[:.]/g, '-')}${i ? `_${i}` : ''}.png`, { type: b.type || 'image/png' })));
        }}>
        <header className="tp5-drawer__head">
          <div>
            <span className="tp5-eyebrow">Reportar bug · {fromRun ? key : (cycle?.summary || 'ciclo')}</span>
            <h2 id="tp5-bug-title" className="tp5-drawer__title">{fromRun ? 'Nuevo bug ligado a esta ejecución' : 'Nuevo bug del ciclo'}</h2>
          </div>
          <button type="button" className="tp5-iconbtn" aria-label="Cerrar" disabled={!!busy} onClick={onClose}>✕</button>
        </header>

        <div className="tp5-drawer__body">
          {meta?.error && <div className="tp5-warnbar" role="alert">{meta.error} <button type="button" className="tp5-link" onClick={onOpenJiraForm}>Usar el formulario de Jira</button></div>}
          {meta?.unsupportedRequired?.length > 0 && (
            <div className="tp5-warnbar" role="status">El proyecto exige {meta.unsupportedRequired.join(', ')}, que solo se llena en Jira. <button type="button" className="tp5-link" onClick={onOpenJiraForm}>Abrir el formulario de Jira</button></div>
          )}

          <div className="tp5-bugkind" role="radiogroup" aria-label="Tipo de problema">
            {[['system', 'Falla del sistema', 'El software no hace lo esperado.'], ['env', 'Incidente de ambiente', 'Un ambiente o componente no está disponible o falla.']].filter(([id]) => id !== 'env' || canReportEnv).map(([id, t, h]) => (
              <label key={id} className={`tp5-optcard${kind === id ? ' is-on' : ''}`}>
                <input type="radio" name="tp5-bug-kind" checked={kind === id} onChange={() => {
                  setKind(id);
                  if (id === 'env' && !summary.trim()) setSummary(`[Ambiente ${envName || cycleEnv || ''}] ${component || 'componente'} no disponible`.replace(/\s+/g, ' '));
                }} />
                <span><strong>{t}</strong><small>{h}</small></span>
              </label>
            ))}
          </div>
          {kind === 'env' && (
            <div className="tp5-grid2">
              <label className="tp5-field"><span>Ambiente</span>
                <select value={envName} onChange={e => { setEnvName(e.target.value); setComponent(''); }}>
                  <option value="">Selecciona…</option>
                  {environments.map(e => <option key={e.id || e.name} value={e.name}>{e.name}</option>)}
                </select>
              </label>
              <label className="tp5-field"><span>Componente</span>
                <select value={component} onChange={e => { setComponent(e.target.value); }}>
                  <option value="">Todo el ambiente</option>
                  {(envItem?.components || []).map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
            </div>
          )}
          {!fromRun && (
            <label className="tp5-field"><span>Ligar a una ejecución del ciclo <em>(opcional)</em></span>
              <select value={linkRunId} onChange={e => setLinkRunId(e.target.value)}>
                <option value="">Ninguna: ligar al ciclo</option>
                {cycleTests.map(r => <option key={r.id} value={String(r.id)}>{(r.testCaseKey || r.key)} · {String(r.summary || '').replace(/^\[Test Run\]\s*/i, '').slice(0, 70)}</option>)}
              </select>
              <small>Si el problema bloquea casos, ligarlo a uno ayuda a explicar su estado.</small>
            </label>
          )}

          <label className="tp5-field"><span>Resumen <em className="tp5-tone-danger">*</em></span>
            <input type="text" value={summary} maxLength={255} autoFocus onChange={e => setSummary(e.target.value)} placeholder="Qué falla, dónde y con qué" />
            <small>Ej.: «El POS rechaza el pago mixto con puntos y tarjeta en QA».</small>
          </label>

          <section className="tp5-bugfields" aria-label="Campos de Jira">
            {meta?.issueTypes?.length > 1 && (
              <label className="tp5-field"><span>Tipo</span>
                <select value={typeId} onChange={e => { setTypeId(e.target.value); setValues({}); }}>{meta.issueTypes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
              </label>
            )}
            {!meta && <span className="tp5-subtle tp5-small">Leyendo los campos del bug en Jira…</span>}
            {/* v6.3.3: no duplicated or empty lists. Jira's "Componentes" is hidden for an
                environment incident (its component is chosen above, from the environment
                catalog), and a multi-value list Jira gave no options for (e.g. "Versiones
                afectadas" or "Componentes" in a project without them) cannot be filled, so it
                is hidden too. A field Jira REQUIRES is always shown. */}
            {fields.filter(f => f.required || !(
              (kind === 'env' && f.fieldId === 'components') ||
              (['array:option', 'array:version', 'array:component'].includes(f.shape) && f.options.length === 0)
            )).map(f => (
              <div key={f.fieldId} className="tp5-field"><span>{f.name}{f.required && <em className="tp5-tone-danger"> *</em>}</span>{control(f)}</div>
            ))}
            {/* v6.3.5: the project has no versions in Jira → the version is typed and goes in the
                description; once versions exist in Jira (Lanzamientos), Jira's own list is shown. */}
            {meta && !meta.error && !fields.some(f => f.fieldId === 'versions' && f.options.length > 0) && (
              <label className="tp5-field"><span>Versión afectada</span>
                <input className="tp5-input" value={versionText} onChange={e => setVersionText(e.target.value)} maxLength={80} placeholder="Ej.: POS 3.2.1" />
                <small>Este proyecto no tiene versiones en Jira, así que se escribe aquí y queda en la descripción del bug. Si un administrador del proyecto crea las versiones en Jira (Lanzamientos), aparecerá la lista de Jira.</small>
              </label>
            )}
          </section>

          <section className="tp5-bugtpl" aria-label="Descripción">
            <h3 className="tp5-sec-title">Descripción <span className="tp5-subtle tp5-small">{fromRun ? '· prellenada desde la ejecución; revísala' : '· con la plantilla del proyecto'}</span></h3>
            {area('actual', 'Resultado actual', 2, kind === 'env' ? 'Qué falla en el ambiente: mensaje, código de error, desde cuándo.' : 'Lo que pasó. Mensaje de error exacto si lo hubo.')}
            {area('expected', 'Resultado esperado', 2)}
            {area('precondition', 'Precondición', 2)}
            {area('steps', 'Pasos para reproducir el error', 5, 'Uno por línea; se numeran solos.')}
            {area('testData', 'Datos de prueba', 2, 'Tarjeta, monto, SKU, usuario… sin datos personales reales.')}
            <label className="tp5-field"><span>Frecuencia</span>
              <select value={tpl.frequency} onChange={e => setTpl(t => ({ ...t, frequency: e.target.value }))}>{FREQUENCIES.map(f => <option key={f}>{f}</option>)}</select>
            </label>
            <div className="tp5-field"><span>Evidencia</span>
              {!fromRun && linkedDetail.loading && <small>Cargando las evidencias de la ejecución…</small>}
              {evidences.length === 0 ? ((fromRun || (linkRunId && !linkedDetail.loading)) ? <small>La ejecución no tiene evidencias.</small> : null) : (
                <span className="tp5-cfgchecks">
                  {evidences.map(e => (
                    <label key={e.id} className="tp5-cfgcheck"><input type="checkbox" checked={evSel.has(String(e.id))} onChange={() => setEvSel(s => { const n = new Set(s); if (n.has(String(e.id))) n.delete(String(e.id)); else n.add(String(e.id)); return n; })} /> <FileTypeIcon5 file={e} size={24} /> {e.filename || e.name || `Evidencia ${e.id}`}</label>
                  ))}
                </span>
              )}
              {evidences.length > 0 && <small>Las marcadas se copian al bug (hasta 10 MB cada una) y quedan listadas en la descripción.</small>}
              {/* v5.1.1: extra evidence from the computer or pasted (⌘V anywhere in the panel). */}
              <input ref={fileRef} type="file" hidden multiple onChange={e => { addFiles(e.target.files || []); e.target.value = ''; }} />
              <span className="tp5-evlist" style={{ marginTop: 6 }}>
                {extra.map((f, i) => (
                  <span key={`${f.name}-${i}`} className="tp5-evchip"><span className="tp5-evchip__open" style={{ cursor: 'default' }}>📎 <span className="tp5-ellipsis">{f.name}</span></span>
                    <button type="button" className="tp5-evchip__del" aria-label={`Quitar ${f.name}`} onClick={() => setExtra(prev => prev.filter((_, j) => j !== i))}>✕</button></span>
                ))}
                {extra.length < MAX_EXTRA && <button type="button" className="tp5-chipsel__add" onClick={() => fileRef.current?.click()}>+ Agregar archivo</button>}
              </span>
              <small>También puedes pegar una captura (⌘V / Ctrl+V) aquí. Hasta {MAX_EXTRA} archivos de 10 MB.</small>
              {/* v6.3.8: links to evidence stored elsewhere (Google Drive videos…). */}
              <span className="tp5-evlist" style={{ marginTop: 8 }}>
                {links.map((l, i) => (
                  <span key={`${l.url}-${i}`} className="tp5-evchip"><span className="tp5-evchip__open" style={{ cursor: 'default' }} title={l.url}>🔗 <span className="tp5-ellipsis">{l.title || l.url}</span></span>
                    <button type="button" className="tp5-evchip__del" aria-label={`Quitar ${l.title || l.url}`} onClick={() => setLinks(prev => prev.filter((_, j) => j !== i))}>✕</button></span>
                ))}
                {!linkForm && links.length < 10 && <button type="button" className="tp5-chipsel__add" onClick={() => setLinkForm({ url: '', title: '' })}>+ Agregar enlace</button>}
              </span>
              {linkForm && (
                <span className="tp5-buglink">
                  <input className="tp5-input" aria-label="URL del enlace" placeholder="https://drive.google.com/…" value={linkForm.url} autoFocus
                    onChange={e => setLinkForm(f => ({ ...f, url: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addLink(); } }} />
                  <input className="tp5-input" aria-label="Título del enlace" placeholder="Título (opcional), p. ej. Video del fallo" value={linkForm.title} maxLength={120}
                    onChange={e => setLinkForm(f => ({ ...f, title: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addLink(); } }} />
                  <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--primary" disabled={!linkOk(linkForm.url)} onClick={addLink}>Agregar</button>
                  <button type="button" className="tp5-link" onClick={() => setLinkForm(null)}>Cancelar</button>
                </span>
              )}
              {linkForm && linkForm.url && !linkOk(linkForm.url) && <small className="tp5-tone-danger">El enlace debe empezar con https://</small>}
              <small>Para videos u otros archivos en Google Drive: pega su enlace. Quien abra el bug lo verá con su propio acceso a Drive.</small>
            </div>
            <div className="tp5-field"><span>Contexto de la prueba <em className="tp5-subtle">(se agrega solo)</em></span>
              <ul className="tp5-bugctx">{context.filter(([, v]) => v).map(([k, v]) => <li key={k}><strong>{k}:</strong> {v}</li>)}</ul>
            </div>
          </section>
          {error && <div className="tp5-warnbar" role="alert">{error}</div>}
        </div>

        <footer className="tp5-drawer__foot">
          <span className="tp5-subtle tp5-small">{busy || `Se crea en Jira con tus permisos y se liga ${linkRun ? 'a la ejecución' : 'al ciclo'}.`}</span>
          <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={onClose}>Cancelar</button>
          <button type="button" className="tp5-btn tp5-btn--primary" disabled={!!busy || !meta || !!meta.error || !typeId} onClick={submit}>{busy ? 'Creando…' : 'Crear bug y ligar'}</button>
        </footer>
      </aside>
    </div>
  );
}
