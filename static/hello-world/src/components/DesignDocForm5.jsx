/**
 * DesignDocForm5.jsx — add / edit a document of phase 02 Diseñar (Test Pulse 6.1.0).
 *
 * The 5.x form asked for eleven fields, several of them filled later by Confluence anyway. Now it
 * asks only what Test Pulse cannot know:
 *   1. Funcionalidad — documents with the same functionality are grouped (suggestions offered);
 *   2. Tipo de documento — BRD, ERF, ERT, Functional Spec…;
 *   3. Etapa — "En construcción" (AREX analyses it in rounds) or "Listo para revisión de QA"
 *      (reviewed with the findings report of the CU2 template);
 *   4. Documento — its Confluence / Google Drive link, or its file;
 *   5. (only if it exists) the link of a findings report already in Confluence.
 * Responsable, fecha and estado come from the report and from "Cerrar análisis"; equipo and notas
 * stay under "Más opciones".
 *
 * Props: initial, prefillName (functionality of a new document), featureNames, defaultTeam, saving,
 *        onCancel, onSave(form)
 *   onSave receives the deliverable plus `_docFile` (text of the file, saved apart) and
 *   `_openReport` (true → open the workspace to create the report from the template).
 */
import React, { useState } from 'react';
import { extractDocText, DOC_FILE_ACCEPT } from '../utils/docTextExtract';

const DOC_TYPES = ['BRD', 'ERF', 'ERT', 'Functional Spec', 'Historia de Usuario', 'Otro'];
const TEAM_LABELS = { dev: 'Dev', qa: 'QA', uat: 'UAT', po: 'PO' };
const SOURCE_RX = /^https:\/\/((docs|drive)\.google\.com\/|\S+\/wiki\/)\S*$/i;
const REPORT_RX = /^https:\/\/\S+\/wiki\/\S*(pages\/\d+|pageId=\d+)/i;

export default function DesignDocForm5({ initial, prefillName = '', featureNames = [], defaultTeam = '', saving, onCancel, onSave }) {
  const [form, setForm] = useState(() => ({
    name: prefillName, docType: 'ERF', sourceUrl: '', url: '', team: initial ? (initial.team || '') : defaultTeam, notes: '',
    ...(initial || {})
  }));
  const [stage, setStage] = useState(initial?.kind === 'construction' ? 'building' : 'review');
  const [hasReport, setHasReport] = useState(Boolean(initial?.url));
  const [more, setMore] = useState(false);
  const [docFile, setDocFile] = useState(null); // { text, filename } | { error } | { reading }
  const set = (field) => (e) => setForm(f => ({ ...f, [field]: e.target.value }));

  const source = String(form.sourceUrl || '').trim();
  const report = hasReport ? String(form.url || '').trim() : '';
  const sourceBad = source && !SOURCE_RX.test(source);
  const reportBad = report && !REPORT_RX.test(report);
  const canSave = form.name.trim() && !sourceBad && !reportBad && !docFile?.reading;

  const readFile = async (file) => {
    if (!file) return;
    setDocFile({ reading: true, filename: file.name });
    try { setDocFile(await extractDocText(file)); } catch (err) { setDocFile({ error: err?.message || String(err), filename: file.name }); }
  };
  const save = () => {
    const kind = stage === 'building' ? 'construction' : 'findings';
    onSave({
      ...form,
      name: form.name.trim(),
      sourceUrl: source,
      url: report,
      kind,
      // The state follows the work: it becomes "Entregado" when the analysis is closed.
      status: initial?.status || (report ? 'in_progress' : 'pending'),
      _docFile: docFile?.text ? { text: docFile.text, filename: docFile.filename } : null,
      _openReport: kind === 'findings' && !report && !initial?.url
    });
  };

  return (
    <div className="tp5-ddf">
      <div className="tp5-ddf__row">
        <label className="tp5-field-label tp5-ddf__grow">Funcionalidad *
          <input className="tp5-input" list="tp5-ddf-features" value={form.name} onChange={set('name')} maxLength={160} placeholder="Tarjetas internas" autoFocus={!initial && !prefillName} />
          <datalist id="tp5-ddf-features">{featureNames.map(n => <option key={n} value={n} />)}</datalist>
          <span className="tp5-subtle tp5-small">Los documentos con la misma funcionalidad se agrupan y generan una sola épica.</span>
        </label>
        <div className="tp5-field-label">Tipo de documento
          <span role="group" aria-label="Tipo de documento" className="tp5-seg tp5-seg--sm tp5-ddf__types">
            {DOC_TYPES.map(t => <button key={t} type="button" aria-pressed={form.docType === t} className={form.docType === t ? 'is-on' : undefined} onClick={() => setForm(f => ({ ...f, docType: t }))}>{t === 'Historia de Usuario' ? 'Historia' : t}</button>)}
          </span>
        </div>
      </div>

      <div className="tp5-field-label">¿En qué etapa está el documento?
        <div className="tp5-ddf__stages" role="radiogroup" aria-label="Etapa del documento">
          {[['building', 'En construcción', 'Aún se escribe. AREX lo analiza por rondas y su reporte se crea solo.'],
            ['review', 'Listo para revisión de QA', 'Se revisa con el reporte de hallazgos de la plantilla de CU2.']].map(([id, title, text]) => (
            <button key={id} type="button" role="radio" aria-checked={stage === id} className={`tp5-ddf__stage${stage === id ? ' is-on' : ''}`} onClick={() => setStage(id)}>
              <strong>{title}</strong><span className="tp5-small">{text}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="tp5-field-label">Documento
        <div className="tp5-ddf__source">
          <input className="tp5-input" aria-label="Liga del documento" value={form.sourceUrl || ''} onChange={set('sourceUrl')} maxLength={1000} placeholder="Liga de Confluence o Google Drive" />
          <span className="tp5-subtle tp5-small">o</span>
          <label className="tp5-btn tp5-btn--sm tp5-aibtn" style={{ cursor: 'pointer' }}>
            {docFile?.reading ? 'Leyendo…' : docFile?.text ? 'Cambiar archivo' : 'Cargar archivo'}
            <input type="file" accept={DOC_FILE_ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; readFile(f); }} />
          </label>
        </div>
        {sourceBad && <span className="tp5-tone-danger tp5-small">La liga debe ser de Confluence (…/wiki/…) o de Google Drive.</span>}
        {docFile?.error && <span className="tp5-tone-danger tp5-small">{docFile.error}</span>}
        {docFile?.text && <span className="tp5-subtle tp5-small">📄 {docFile.filename}: {docFile.text.length.toLocaleString('es-MX')} caracteres. Solo se guarda el texto.</span>}
        {!docFile?.text && <span className="tp5-subtle tp5-small">AREX lo lee para el análisis y para generar la épica. El archivo sirve cuando no puede abrir la liga (por ejemplo, Google Drive).</span>}
      </div>

      {stage === 'review' && (
        hasReport ? (
          <label className="tp5-field-label">Reporte de hallazgos que ya existe en Confluence
            <input className="tp5-input" value={form.url || ''} onChange={set('url')} maxLength={1000} placeholder="https://…/wiki/spaces/…/pages/123456/…" />
            {reportBad && <span className="tp5-tone-danger tp5-small">Usa la liga completa de la página (…/pages/123456/…).</span>}
            {!initial?.url && <button type="button" className="tp5-link" style={{ alignSelf: 'flex-start' }} onClick={() => { setHasReport(false); setForm(f => ({ ...f, url: '' })); }}>No tiene reporte: crearlo con la plantilla</button>}
          </label>
        ) : (
          <span className="tp5-small tp5-ddf__note">Al guardar se abre <strong>Crear reporte</strong> con la plantilla de CU2. <button type="button" className="tp5-link" onClick={() => setHasReport(true)}>¿Ya tiene su reporte en Confluence?</button></span>
        )
      )}

      <button type="button" className="tp5-link" style={{ alignSelf: 'flex-start' }} aria-expanded={more} onClick={() => setMore(m => !m)}>{more ? '▾' : '▸'} Más opciones</button>
      {more && (
        <div className="tp5-ddf__row">
          <label className="tp5-field-label">Equipo
            <select className="tp5-select" value={form.team || ''} onChange={set('team')}>
              <option value="">Sin equipo</option>
              {Object.entries(TEAM_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <label className="tp5-field-label tp5-ddf__grow">Notas
            <input className="tp5-input" value={form.notes || ''} onChange={set('notes')} maxLength={600} />
          </label>
        </div>
      )}

      <div className="tp5-btnrow" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="tp5-btn tp5-btn--secondary" disabled={saving} onClick={onCancel}>Cancelar</button>
        <button type="button" className="tp5-btn tp5-btn--primary" disabled={!canSave || saving} onClick={save}>{saving ? 'Guardando…' : initial ? 'Guardar' : 'Agregar documento'}</button>
      </div>
    </div>
  );
}
