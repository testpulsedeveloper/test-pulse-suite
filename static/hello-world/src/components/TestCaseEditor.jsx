/**
 * @file TestCaseEditor.jsx
 * @description Form to CREATE a Test Case inside Test Pulse → Design, instead of Jira's own
 * "create issue" window (v4.23.0; create-only since v4.23.1 — an existing case is edited
 * directly in its side panel, see TestCaseInlineEdit.jsx).
 *
 * Fields (the ones of the CSV template "Plantilla_Test_Cases.csv"):
 *   Resumen · Description (Pre-conditions + Test Script) · Historia (is tested by) · Épica ·
 *   Nivel de Prueba · Tipo de Prueba · Tipo de Ejecución · Prioridad · Carpeta
 *
 * How it works:
 *   1. On open it asks the backend for the options of the lists (`getTestCaseCreateMeta`). The
 *      browser keeps that answer for 10 minutes, so opening the form again costs nothing.
 *   2. "Crear" sends the values to `saveTestCase`; then the case is placed in its folder.
 *
 * It is loaded lazily (React.lazy in App.js): its code is downloaded the first time somebody
 * opens the form, not when Test Pulse starts.
 */

import React, { useEffect, useMemo, useState } from 'react';
import RichAdfEditor from './RichAdfEditor';
import { isAdfEmpty } from '../utils/adfEditor';
import { invoke } from '../utils/queryClient';
import { SearchableSelect } from './CommonComponents';
import { titleAdvice } from '../utils/titleRule';

const isEpicType = (typeName) => {
  const name = String(typeName || '').toLowerCase();
  return name.includes('epic') || name.includes('épica') || name.includes('epica');
};

// A list with no options yet (before the metadata arrives, or when the project lacks the field).
const NO_FIELD = { available: false, required: false, multiple: false, options: [] };

/**
 * @param {Object} props
 * @param {string} props.projectId
 * @param {Object} props.projectConfig     - Test Pulse configuration of the project.
 * @param {Object} props.requirementsMap   - key → { key, summary, issueType, epicKey, epicSummary }.
 * @param {Array}  props.folderPaths       - [{ id, path }] folders of Design.
 * @param {string} [props.defaultFolderId] - Folder selected in Design.
 * @param {Function} props.addNotification
 * @param {Function} props.onClose
 * @param {Function} props.onSaved         - Called with { id, key } of the new case.
 */
export default function TestCaseEditor({ projectId, projectConfig, requirementsMap, folderPaths, defaultFolderId, addNotification, onClose, onSaved }) {
  const issueTypeName = projectConfig?.testCaseType || 'Test Case';
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [meta, setMeta] = useState({ options: {}, otherRequired: [], stepFields: [] });
  // v5.4.3 (5.0): rich drafts — the description and the step fields (fieldId → ADF).
  const [descAdf, setDescAdf] = useState(null);
  const [stepDrafts, setStepDrafts] = useState({});
  const [form, setForm] = useState({
    summary: '', storyKey: '', epicKey: '', priorityId: '',
    testLevel: '', testType: '', executionType: '', folderId: defaultFolderId || ''
  });

  // Options of the lists (cached by the browser for 10 minutes).
  useEffect(() => {
    let cancelled = false;
    invoke('getTestCaseCreateMeta', { projectId, issueTypeName, config: projectConfig })
      .then(res => {
        if (cancelled) return;
        if (!res || res.error) setError(res?.error || 'No se pudieron leer las listas del proyecto.');
        else setMeta({ options: res.options || {}, otherRequired: res.otherRequired || [], stepFields: res.stepFields || [] });
      })
      .catch(loadError => { if (!cancelled) setError(loadError?.message || String(loadError)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // The form is opened once and closed; it does not need to react to later changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (field) => (event) => setForm(prev => ({ ...prev, [field]: event.target.value }));

  const priority = meta.options.priority || NO_FIELD;
  const epicField = meta.options.epic || NO_FIELD;
  const listFields = [
    { name: 'testLevel', label: 'Nivel de Prueba' },
    { name: 'testType', label: 'Tipo de Prueba' },
    { name: 'executionType', label: 'Tipo de Ejecución' }
  ].map(field => ({ ...field, ...(meta.options[field.name] || NO_FIELD) }));

  // Stories and epics of the project (Design already has them loaded).
  const storyOptions = useMemo(() => [
    { value: '', label: 'Sin historia' },
    ...Object.values(requirementsMap || {})
      .filter(req => !isEpicType(req.issueType))
      .sort((a, b) => String(a.key).localeCompare(String(b.key), undefined, { numeric: true }))
      .map(req => ({ value: req.key, label: `${req.key} — ${req.summary || ''}` }))
  ], [requirementsMap]);
  const epicOptions = useMemo(() => {
    const epics = new Map();
    for (const req of Object.values(requirementsMap || {})) {
      if (isEpicType(req.issueType)) epics.set(req.key, req.summary || '');
      if (req.epicKey && !epics.has(req.epicKey)) epics.set(req.epicKey, req.epicSummary || '');
    }
    return [...epics.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
  }, [requirementsMap]);
  // Epic the chosen story already belongs to: the case inherits it unless another is chosen.
  const storyEpicKey = requirementsMap?.[form.storyKey]?.epicKey || '';

  const missingRequired = listFields.some(field => field.required && field.options.length > 0 && !form[field.name])
    || (meta.stepFields.some(f => f.required && isAdfEmpty(stepDrafts[f.fieldId])));
  // Required fields this form does not have: the person is warned before trying to save.
  const otherRequired = meta.otherRequired;
  // v6.2.0 rule, shown again since v8.0.3: short title, no lists, no all caps. Warns, never blocks.
  const advice = titleAdvice(form.summary);
  const canSave = !loading && !saving && form.summary.trim() && !missingRequired;

  const handleSave = async () => {
    setSaving(true);
    setError('');
    try {
      // Only the fields that have a value are sent.
      const changes = { summary: form.summary };
      if (descAdf && !isAdfEmpty(descAdf)) changes.descriptionAdf = descAdf;
      const richFields = {};
      meta.stepFields.forEach(f => {
        if (stepDrafts[f.fieldId] && !isAdfEmpty(stepDrafts[f.fieldId])) richFields[f.fieldId] = { rich: f.rich, value: stepDrafts[f.fieldId] };
      });
      if (Object.keys(richFields).length) changes.richFields = richFields;
      if (form.priorityId) changes.priorityId = form.priorityId;
      if (form.epicKey) changes.epicKey = form.epicKey;
      listFields.forEach(field => {
        if (form[field.name]) changes[field.name] = { optionId: form[field.name], multiple: field.multiple };
      });

      const result = await invoke('saveTestCase', {
        projectId,
        caseId: null,
        issueTypeName,
        config: projectConfig,
        changes,
        requirement: form.storyKey ? { key: form.storyKey, linkType: projectConfig?.requirementLinkType || 'ANY' } : undefined
      });
      if (!result || result.error) {
        setError(result?.error || 'No se pudo crear el caso de prueba.');
        return;
      }

      // The new case goes to the chosen folder (same resolver Design uses to move cases).
      if (form.folderId) {
        await invoke('linkCaseToFolder', { caseId: result.id, folderId: form.folderId }).catch(() => {
          addNotification({ type: 'warning', title: 'El caso se creó, pero no se pudo colocar en la carpeta' });
        });
      }
      if (result.warning) addNotification({ type: 'warning', title: `Caso ${result.key} creado con una advertencia`, description: result.warning });
      else addNotification({ type: 'success', title: `Caso ${result.key} creado` });
      onSaved({ id: result.id, key: result.key });
    } catch (saveError) {
      setError(saveError?.message || String(saveError));
    } finally {
      setSaving(false);
    }
  };

  // ── v5.4.3: Test Pulse 5.0 layout ──
  const sel = (field, list, emptyLabel, disabled) => (
    <select value={form[field]} onChange={set(field)} disabled={disabled}>
      <option value="">{emptyLabel}</option>
      {list.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
    </select>
  );
  return (
      <div className="tp5-modal-backdrop tp5-drawer-backdrop--top" role="presentation" onClick={() => !saving && onClose()}>
        <div className="tp5-modal tp5-newcase" role="dialog" aria-modal="true" aria-labelledby="tp5-newcase-title" onClick={e => e.stopPropagation()}>
          <header className="tp5-newcase__head">
            <div><span className="tp5-eyebrow">Repositorio</span><h2 id="tp5-newcase-title" className="tp5-h2" style={{ margin: 0 }}>Nuevo caso de prueba</h2></div>
            <button type="button" className="tp5-iconbtn" aria-label="Cerrar" disabled={saving} onClick={onClose}>✕</button>
          </header>
          {loading ? <div className="tp5-newcase__body"><span className="tp5-subtle">Leyendo los campos del proyecto…</span></div> : (
            <div className="tp5-newcase__body">
              {otherRequired.length > 0 && <div className="tp5-warnbar">Este proyecto exige campos que este formulario no tiene: {otherRequired.join(', ')}. Es posible que no se pueda crear el caso hasta agregarlos.</div>}
              <label className="tp5-field"><span>Resumen <em className="tp5-tone-danger">*</em></span>
                <input type="text" value={form.summary} onChange={set('summary')} maxLength={255} autoFocus placeholder="Qué valida el caso, en una línea" />
              </label>
              {!advice.ok && <div className="tp5-warnbar" role="note">{advice.warnings.join(' ')} Ejemplo: «[CRM Clienteling] Campos obligatorios del registro de cliente».</div>}
              <div className="tp5-field tp5-richedit"><span>Descripción</span>
                <RichAdfEditor resetKey="new" value={null} onChange={setDescAdf} disabled={saving} ariaLabel="Descripción" minHeight={180}
                  placeholder="Objetivo, precondiciones, pasos y resultado esperado. Puedes insertar tablas y pegar desde Excel o Confluence." />
              </div>
              {meta.stepFields.map(f => (
                <div key={f.fieldId} className="tp5-field tp5-richedit"><span>{f.name}{f.required && <em className="tp5-tone-danger"> *</em>}{!f.rich && <em className="tp5-subtle"> · texto simple en Jira</em>}</span>
                  <RichAdfEditor resetKey={`new:${f.fieldId}`} value={null} onChange={(v) => setStepDrafts(p => ({ ...p, [f.fieldId]: v }))} disabled={saving} ariaLabel={f.name} minHeight={100} />
                </div>
              ))}
              <div className="tp5-grid2">
                <div className="tp5-field"><span>Historia que prueba</span>
                  <SearchableSelect value={form.storyKey} options={storyOptions} placeholder="Sin historia" onChange={(value) => setForm(prev => ({ ...prev, storyKey: value || '' }))} />
                </div>
                <label className="tp5-field"><span>Épica</span>
                  <select value={form.epicKey} onChange={set('epicKey')} disabled={!epicField.available}>
                    <option value="">{!epicField.available ? 'No disponible en este proyecto' : (storyEpicKey ? `La de su historia (${storyEpicKey})` : 'Sin épica')}</option>
                    {epicOptions.map(([key, summary]) => <option key={key} value={key}>{key} — {summary}</option>)}
                  </select>
                </label>
              </div>
              <div className="tp5-newcase__grid3">
                {listFields.map(field => (
                  <label key={field.name} className="tp5-field"><span>{field.label}{field.required && <em className="tp5-tone-danger"> *</em>}</span>
                    {sel(field.name, field.options, field.options.length === 0 ? 'No disponible en este proyecto' : 'Sin especificar', field.options.length === 0)}
                  </label>
                ))}
                <label className="tp5-field"><span>Prioridad</span>
                  {sel('priorityId', priority.options, priority.options.length === 0 ? 'No disponible en este proyecto' : 'La predeterminada del proyecto', priority.options.length === 0)}
                </label>
                <label className="tp5-field"><span>Carpeta</span>
                  <select value={form.folderId} onChange={set('folderId')}>
                    <option value="">Raíz (sin carpeta)</option>
                    {(folderPaths || []).map(folder => <option key={folder.id} value={folder.id}>{folder.path}</option>)}
                  </select>
                </label>
              </div>
              {error && <div className="tp5-warnbar" role="alert">{error}</div>}
            </div>
          )}
          <footer className="tp5-newcase__foot">
            <span className="tp5-subtle tp5-small">{missingRequired ? 'Completa los campos obligatorios (*).' : 'Se crea en Jira con tus permisos.'}</span>
            <button type="button" className="tp5-btn tp5-btn--secondary" onClick={onClose} disabled={saving}>Cancelar</button>
            <button type="button" className="tp5-btn tp5-btn--primary" onClick={handleSave} disabled={!canSave}>{saving ? 'Creando…' : 'Crear caso de prueba'}</button>
          </footer>
        </div>
      </div>
    );
}
