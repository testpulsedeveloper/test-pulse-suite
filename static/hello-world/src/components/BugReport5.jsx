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
 * Props: test (the run row), details (case steps), cycle, projectId, projectConfig, findTc,
 *        invoke, addNotification, onClose, onCreated(key) → links the bug, onOpenJiraForm().
 */
import React, { useEffect, useMemo, useState } from 'react';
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

export default function BugReport5({ test, details, cycle, projectId, projectConfig, findTc, invoke, addNotification, onClose, onCreated, onOpenJiraForm }) {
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
      summary: failStep ? `${caseSummary} — falla en el paso ${failIdx + 1}` : caseSummary,
      actual: (failResult?.actual || test.comment || '').trim(),
      expected: plain(failStep?.expectedResult),
      precondition: plain(tc.precondition || tc.rawFields?.precondition || ''),
      steps: upTo.map((s, i) => `${i + 1}. ${plain(s.action)}${s.data ? ` (datos: ${s.data})` : ''}`).join('\n'),
      testData: steps.map(s => s.data).filter(Boolean).join('\n')
    };
  }, [details, test, caseSummary, tc]);

  const [summary, setSummary] = useState(prefill.summary);
  const [tpl, setTpl] = useState({ actual: prefill.actual, expected: prefill.expected, precondition: prefill.precondition, steps: prefill.steps, testData: prefill.testData, frequency: 'Siempre' });
  const evidences = useMemo(() => {
    const all = [...(test.evidences || []), ...(test.iterations || []).flatMap(it => it.evidences || [])].filter(e => e && typeof e === 'object' && e.id);
    const seen = new Set();
    return all.filter(e => (seen.has(String(e.id)) ? false : seen.add(String(e.id))));
  }, [test]);
  const [evSel, setEvSel] = useState(() => new Set(evidences.slice(0, 5).map(e => String(e.id))));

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
  const missing = fields.filter(f => f.required && f.supported && (values[f.fieldId] === undefined || values[f.fieldId] === '' || (Array.isArray(values[f.fieldId]) && !values[f.fieldId].length)));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const context = [
    ['Caso de prueba', `${key} — ${caseSummary}`],
    ['Ciclo', cycle?.summary || cycle?.key || ''],
    ['Ambiente', cycle?.schedule?.environment || cycle?.environment || ''],
    ['Ejecución (Test Run)', test.testRunKey || ''],
    ['Tester', nameOf(test.executedBy) || nameOf(test.assignee)]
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
        fields: fields.filter(f => f.supported).map(f => ({ fieldId: f.fieldId, shape: f.shape, rich: f.rich, value: values[f.fieldId] })),
        template: { ...tpl, evidence: chosen.map(e => e.filename || e.name || `evidencia ${e.id}`), context }
      });
      if (!res?.success) { setError(res?.error || 'Jira no creó el bug.'); setBusy(''); return; }
      // Evidence: one call per file (far from Forge's time limit); a failure does not undo the bug.
      const notCopied = [];
      for (let i = 0; i < chosen.length; i++) {
        setBusy(`Copiando evidencia ${i + 1} de ${chosen.length}…`);
        const c = await invoke('copyAttachmentToIssue', { attachmentId: String(chosen[i].id), issueKey: res.key }).catch(() => ({ error: true }));
        if (!c?.success) notCopied.push(chosen[i].filename || chosen[i].id);
      }
      setBusy('Ligando el bug a la ejecución…');
      await onCreated(res.key);
      addNotification({
        type: notCopied.length ? 'warning' : 'success',
        title: `Bug ${res.key} creado y ligado`,
        description: notCopied.length ? `No se copiaron a Jira: ${notCopied.join(', ')} (siguen en la ejecución).` : `Con ${chosen.length} evidencia${chosen.length === 1 ? '' : 's'}.`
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
      <aside className="tp5-drawer tp5-bugdrawer" role="dialog" aria-modal="true" aria-labelledby="tp5-bug-title" onClick={e => e.stopPropagation()}>
        <header className="tp5-drawer__head">
          <div>
            <span className="tp5-eyebrow">Reportar bug · {key}</span>
            <h2 id="tp5-bug-title" className="tp5-drawer__title">Nuevo bug ligado a esta ejecución</h2>
          </div>
          <button type="button" className="tp5-iconbtn" aria-label="Cerrar" disabled={!!busy} onClick={onClose}>✕</button>
        </header>

        <div className="tp5-drawer__body">
          {meta?.error && <div className="tp5-warnbar" role="alert">{meta.error} <button type="button" className="tp5-link" onClick={onOpenJiraForm}>Usar el formulario de Jira</button></div>}
          {meta?.unsupportedRequired?.length > 0 && (
            <div className="tp5-warnbar" role="status">El proyecto exige {meta.unsupportedRequired.join(', ')}, que solo se llena en Jira. <button type="button" className="tp5-link" onClick={onOpenJiraForm}>Abrir el formulario de Jira</button></div>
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
            {fields.map(f => (
              <div key={f.fieldId} className="tp5-field"><span>{f.name}{f.required && <em className="tp5-tone-danger"> *</em>}</span>{control(f)}</div>
            ))}
          </section>

          <section className="tp5-bugtpl" aria-label="Descripción">
            <h3 className="tp5-sec-title">Descripción <span className="tp5-subtle tp5-small">· prellenada desde la ejecución; revísala</span></h3>
            {area('actual', 'Resultado actual', 2, 'Lo que pasó. Mensaje de error exacto si lo hubo.')}
            {area('expected', 'Resultado esperado', 2)}
            {area('precondition', 'Precondición', 2)}
            {area('steps', 'Pasos para reproducir el error', 5, 'Uno por línea; se numeran solos.')}
            {area('testData', 'Datos de prueba', 2, 'Tarjeta, monto, SKU, usuario… sin datos personales reales.')}
            <label className="tp5-field"><span>Frecuencia</span>
              <select value={tpl.frequency} onChange={e => setTpl(t => ({ ...t, frequency: e.target.value }))}>{FREQUENCIES.map(f => <option key={f}>{f}</option>)}</select>
            </label>
            <div className="tp5-field"><span>Evidencia</span>
              {evidences.length === 0 ? <small>La ejecución no tiene evidencias. Puedes adjuntarlas después en Jira o en la ejecución.</small> : (
                <span className="tp5-cfgchecks">
                  {evidences.map(e => (
                    <label key={e.id} className="tp5-cfgcheck"><input type="checkbox" checked={evSel.has(String(e.id))} onChange={() => setEvSel(s => { const n = new Set(s); if (n.has(String(e.id))) n.delete(String(e.id)); else n.add(String(e.id)); return n; })} /> {e.filename || e.name || `Evidencia ${e.id}`}</label>
                  ))}
                </span>
              )}
              {evidences.length > 0 && <small>Se copian al bug (hasta 10 MB cada una) y quedan listadas en la descripción.</small>}
            </div>
            <div className="tp5-field"><span>Contexto de la prueba <em className="tp5-subtle">(se agrega solo)</em></span>
              <ul className="tp5-bugctx">{context.filter(([, v]) => v).map(([k, v]) => <li key={k}><strong>{k}:</strong> {v}</li>)}</ul>
            </div>
          </section>
          {error && <div className="tp5-warnbar" role="alert">{error}</div>}
        </div>

        <footer className="tp5-drawer__foot">
          <span className="tp5-subtle tp5-small">{busy || 'Se crea en Jira con tus permisos y se liga a esta ejecución.'}</span>
          <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!!busy} onClick={onClose}>Cancelar</button>
          <button type="button" className="tp5-btn tp5-btn--primary" disabled={!!busy || !meta || !!meta.error || !typeId} onClick={submit}>{busy ? 'Creando…' : 'Crear bug y ligar'}</button>
        </footer>
      </aside>
    </div>
  );
}
