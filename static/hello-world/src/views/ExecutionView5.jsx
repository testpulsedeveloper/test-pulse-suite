/**
 * ExecutionView5.jsx — Ejecución in Test Pulse 5.0 (v4.44.0), rebuilt from the approved boards
 * "Ejecución" and "Ejecución – detalle del caso".
 *
 * Layout: plans and cycles on the left (with progress), cycle header with Sincronizar /
 * Ambiente no disponible / Asignar tester / Ejecutar todo, the environment banner, five cards,
 * status pills with counts, tester and folder filters and the cases table. Opening a case shows
 * the run panel (Lateral / Amplio / Flotante) with result, steps (Pass / Fail / Block and the
 * obtained result), evidence, defects, iterations and comment.
 *
 * The tester flow is unchanged: a case changes status ONLY with "Iniciar ejecución" and a
 * result button. Every action calls the same App.js handlers as the classic Ejecución.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { router } from '@forge/bridge';
import { invoke } from '../utils/queryClient';
import { arexPrompts } from '../utils/arex';
import { normalizeUiStatus } from '../utils/constants';
import { adfToHtml, sanitizeHtml } from '../utils/adfUtils';
import { CLOSURE_REASONS, closureOf } from '../utils/cycleClosure';
import FileTypeIcon5 from '../components/FileTypeIcon5';
import EnvDowntimeBar from '../components/EnvDowntimeBar';
import PanelDockSwitcher, { usePanelDockPosition, usePanelDockWidth, PanelResizeHandle, getDockOverlayStyle, getDockContainerStyle, DOCK_SPLIT_WIDTH } from '../components/PanelDockSwitcher';
import { SidePanelToggle, useSidePanelHidden } from '../components/SidePanel';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const day = (v) => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const short = (v) => { const d = day(v); return d ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : ''; };
const TONE = { Passed: 'success', Failed: 'danger', Blocked: 'warning', 'Not Run': 'neutral' };
const LABEL = { Passed: 'PASSED', Failed: 'FAILED', Blocked: 'BLOCKED', 'Not Run': 'SIN EJECUTAR' };
const STEP_LABEL = { Passed: 'Pass', Failed: 'Fail', Blocked: 'Block' };
const nameOf = (u) => (u && typeof u === 'object' ? (u.displayName || '') : '');
const initials = (full) => { const p = String(full || '').trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[1][0]}.` : (p[0] || '—'); };
const evName = (e) => (typeof e === 'object' && e ? (e.filename || e.name || 'archivo') : String(e || 'archivo'));
// Identity of an evidence (id, name or url) so the same file is not listed twice.
const evKeys = (e) => (typeof e === 'object' && e ? [e.id, e.filename, e.url].filter(Boolean).map(String) : (e ? [String(e)] : []));
/** Small evidence chip: opens the 5.0 viewer with every evidence of the same group to browse. */
function EvChip({ ev, onOpen, onDelete, disabled }) {
  const name = evName(ev);
  // v6.3.9: an external link (e.g. a Google Drive video) opens in a new tab with the reader's
  // own access, instead of the file viewer.
  const isLink = Boolean(ev && typeof ev === 'object' && ev.isLink && ev.url);
  // Deleting removes the attachment from Jira for good, so it takes two clicks: ✕ → "¿Eliminar?".
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { if (!confirming) return undefined; const t = setTimeout(() => setConfirming(false), 4000); return () => clearTimeout(t); }, [confirming]);
  return (
    <span className="tp5-evchip">
      <button type="button" className="tp5-evchip__open" title={isLink ? `Abrir ${ev.url}` : `Ver ${name}`} onClick={isLink ? () => router.open(ev.url).catch(() => {}) : onOpen}>
        <FileTypeIcon5 file={ev} />
        <span className="tp5-ellipsis">{name}</span>
      </button>
      {onDelete && (confirming
        ? <button type="button" className="tp5-evchip__del is-confirm" disabled={disabled} onClick={() => { setConfirming(false); onDelete(); }}>¿Eliminar?</button>
        : <button type="button" className="tp5-evchip__del" aria-label={`Eliminar ${name}`} title="Eliminar evidencia" disabled={disabled} onClick={() => setConfirming(true)}>✕</button>)}
    </span>
  );
}

/** Tone of a severity name: critical / high in red, medium in amber, the rest neutral. */
const severityTone = (sev) => {
  const s = String(sev || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/(crit|bloq|block|highest|urgen|alt|high|mayor|major|s1|s2)/.test(s)) return 'danger';
  if (/(med|normal|moder|s3)/.test(s)) return 'warning';
  return 'neutral';
};

/** v5.5.6 — one linked defect: key, title, severity and a two-click "Desvincular". */
function BugRow5({ bug, onOpen, onUnlink }) {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { if (!confirming) return undefined; const t = setTimeout(() => setConfirming(false), 4000); return () => clearTimeout(t); }, [confirming]);
  const sev = bug.severity && !/^sin definir$/i.test(String(bug.severity)) ? String(bug.severity) : '';
  return (
    <div className="tp5-bugrow tp5-bugrow--linked">
      <button type="button" className="tp5-bugrow__open" title="Ver detalle del defecto" onClick={onOpen}>
        <span className="tp5-mono">{bug.key}</span><span className="tp5-ellipsis">{bug.summary || ''}</span>
      </button>
      {sev
        ? <span className={`tp5-loz tp5-loz--${severityTone(sev)}`} title="Severidad">{sev.toUpperCase()}</span>
        : <span className="tp5-loz tp5-loz--neutral" title="El bug no tiene severidad en Jira">SIN SEVERIDAD</span>}
      {onUnlink && (confirming
        ? <button type="button" className="tp5-bugrow__unlink is-confirm" onClick={() => { setConfirming(false); onUnlink(); }}>¿Desvincular?</button>
        : <button type="button" className="tp5-bugrow__unlink" aria-label={`Desvincular ${bug.key}`} title="Desvincular de esta ejecución (el bug no se borra)" onClick={() => setConfirming(true)}>✕</button>)}
    </div>
  );
}

/** Run panel of one case (Lateral / Amplio / Flotante). */
function ExecCasePanel5({ ctx, test, details, nav, onClose, downtimeForEnv }) {
  const {
    runningTests, handleRunTest, handleStopExecution, handleUpdateTestStatus, handleSaveRunFields, handleUploadEvidence,
    handleCaptureScreen, handleOpenQrCapture, handleCreateBug, doLinkBug, handleUnlinkBug, handleAddIteration, handlePreviewEvidence,
    setSelectedBug, findTc, handleIterationChange, handleDeleteIteration, handleDeleteEvidence, formatScenarioHtml, handleAddEvidenceLink
  } = ctx;
  // v6.3.9: external evidence link being added ({ url, title }) or null.
  const [evLink, setEvLink] = useState(null);
  const evLinkOk = (u) => /^https:\/\/[^\s<>"]+$/i.test(String(u || '').trim());
  const saveEvLink = () => {
    if (!evLink || !evLinkOk(evLink.url) || !handleAddEvidenceLink) return;
    handleAddEvidenceLink(test.id, evLink.url.trim(), evLink.title.trim());
    setEvLink(null);
  };
  const iterFileRef = useRef(null);
  const [iterUploadId, setIterUploadId] = useState(null);
  const [confirmIterId, setConfirmIterId] = useState(null); // iteration awaiting the 2nd delete click
  const [dockPosition, setDockPosition] = usePanelDockPosition();
  const [dockWidth, , isResizing] = usePanelDockWidth();
  const [linking, setLinking] = useState(false);
  const [bugKey, setBugKey] = useState('');
  const [comment, setComment] = useState(test.comment || '');
  const [floatPos, setFloatPos] = useState(() => ({ x: Math.max(8, Math.round((window.innerWidth - Math.min(1360, window.innerWidth * 0.96)) / 2)), y: 32 }));
  const fileRef = useRef(null);
  useEffect(() => { setComment(test.comment || ''); }, [test.id, test.comment]);

  const st = normalizeUiStatus(test.status);
  const running = !!runningTests[test.id];
  // v4.50.0: a closed cycle keeps its results frozen as evidence; no new runs start there.
  const cycleClosure = closureOf(ctx.selectedCycle);
  const closedTitle = cycleClosure ? `Ciclo ${CLOSURE_REASONS[cycleClosure.reason].label.toLowerCase()}: sus resultados quedan como evidencia. Reábrelo en Planeación para ejecutar.` : '';
  const isFloat = dockPosition === 'center';
  const wide = isFloat || dockWidth > 640;
  const key = test.testCaseKey || test.key;
  const tc = findTc(key) || findTc(test.id) || {};
  const summary = (test.summary || tc.summary || '').replace(/^\[Test Run\]\s*/i, '');
  const isAuto = test.isAutomated || test.testType === 'Automated' || String(test.executionType || '').toLowerCase().includes('auto');
  const steps = details?.type === 'traditional' && Array.isArray(details.content) ? details.content : [];
  const results = Array.isArray(test.stepResults) ? test.stepResults : [];
  const resultOf = (i) => results.find(r => r.i === i) || { i, status: '', actual: '' };
  const doneSteps = steps.filter((_, idx) => resultOf(idx + 1).status).length;
  const setStep = (i, patch) => {
    const next = [...results.filter(r => r.i !== i), { ...resultOf(i), ...patch }].sort((a, b) => a.i - b.i);
    handleSaveRunFields(test, { stepResults: next });
  };
  // Suggested result from the steps: any Fail → Failed, any Block → Blocked, all Pass → Passed.
  const stepSt = steps.map((_, idx) => resultOf(idx + 1).status);
  const suggested = stepSt.includes('Failed') ? 'Failed' : stepSt.includes('Blocked') ? 'Blocked' : (steps.length && stepSt.every(s => s === 'Passed') ? 'Passed' : null);
  const bugs = (test.linkedBugs || []).filter(b => b && b.key);
  // v5.7.0 — AREX 5.0: bug draft waiting on this Test Run (written by the agent in Rovo).
  const runKey = String(test.testRunKey || '');
  const [arexDraft, setArexDraft] = useState(false);
  const [arexTick, setArexTick] = useState(0);
  useEffect(() => {
    setArexDraft(false);
    if (!runKey) return undefined;
    let cancelled = false;
    invoke('getArexSuggestion', { issueKey: runKey })
      .then(res => { if (!cancelled && res?.suggestion?.kind === 'bug') setArexDraft(true); })
      .catch(() => { /* no banner */ });
    return () => { cancelled = true; };
  }, [runKey, arexTick, ctx.arexSignal]);
  // v5.5.6: severity of linked bugs saved before it was stored with the link (or linked by
  // hand): read once from Jira with getBugsBatch (cached ~2 min by the query client).
  const [sevByKey, setSevByKey] = useState({});
  const missingSev = bugs.filter(b => !b.severity || /^sin definir$/i.test(String(b.severity))).map(b => b.key).join(',');
  useEffect(() => {
    if (!missingSev) return undefined;
    let cancelled = false;
    invoke('getBugsBatch', { keys: missingSev.split(','), config: ctx.projectConfig || null })
      .then(map => {
        if (cancelled || !map || typeof map !== 'object') return;
        const next = {};
        Object.values(map).forEach(b => { if (b?.key && b.severity) next[b.key] = b.severity; });
        setSevByKey(prev => ({ ...prev, ...next }));
      })
      .catch(() => { /* keeps "Sin severidad" */ });
    return () => { cancelled = true; };
  }, [missingSev]);
  const iterations = Array.isArray(test.iterations) ? test.iterations : [];
  // As in the classic view: evidences that belong to an iteration are listed in that
  // iteration's row, not again in the case's general evidence list.
  const iterEvKeys = new Set();
  iterations.forEach(it => (it.evidences || []).forEach(e => evKeys(e).forEach(k => iterEvKeys.add(k))));
  const evidences = (test.evidences || (test.evidence ? [test.evidence] : [])).filter(e => e && !evKeys(e).some(k => iterEvKeys.has(k)));
  // Opens the viewer with the whole group so the tester can browse with ‹ › (or the arrow keys).
  const openEv = (list, idx, label) => handlePreviewEvidence && handlePreviewEvidence(list[idx], evName(list[idx]), { items: list, index: idx, label });

  // Case detail as written in Jira: description (free-text steps, data tables, <<<parameters>>>)
  // and BDD scenarios. Same sources and sanitising as the classic Ejecución.
  const scenarioDesc = test.description || tc.description || (details?.type === 'continuous' ? details.content : null);
  const fmt = (v) => (formatScenarioHtml ? formatScenarioHtml(v) : v);
  const rich = (v) => sanitizeHtml(fmt(adfToHtml(v)));
  const bdd = details?.type === 'bdd' && Array.isArray(details.content) ? details.content : [];
  const detailBlock = (scenarioDesc || bdd.length > 0) ? (
    <section className="tp5-card tp5-casedetail">
      <h3 className="tp5-sec-title">Detalle del caso</h3>
      {scenarioDesc && <div className="tp5-scenario" dangerouslySetInnerHTML={{ __html: rich(scenarioDesc) }} />}
      {bdd.map((sc, i) => (
        <div key={i} className="tp5-bdd">
          {sc.title && <strong>{sc.title}</strong>}
          <pre>{sc.gherkin}</pre>
        </div>
      ))}
    </section>
  ) : null;
  const tester = nameOf(test.executedBy) || nameOf(test.assignee);
  const startedAt = test.executedAt ? new Date(test.executedAt) : null;

  const setResult = (status) => { handleUpdateTestStatus(test.id, status, comment); };
  const resultButtons = (
    <div className="tp5-resbtns">
      {['Passed', 'Failed', 'Blocked'].map(s => (
        <button key={s} type="button" className={`tp5-resbtn tp5-resbtn--${TONE[s]}${st === s ? ' is-on' : ''}${suggested === s && running ? ' is-suggested' : ''}`}
          disabled={!running} title={running ? (suggested === s ? 'Sugerido por los pasos' : '') : 'Primero presiona «Iniciar ejecución»'} onClick={() => setResult(s)}>{s}</button>
      ))}
    </div>
  );

  const header = (
    <div className={`tp5-casepanel__top${isFloat ? ' is-draggable' : ''}`}
      onPointerDown={isFloat ? (e) => {
        if (e.target.closest('button, a, input, select, textarea')) return;
        const sx = e.clientX - floatPos.x; const sy = e.clientY - floatPos.y;
        const move = (ev) => setFloatPos({ x: Math.max(0, ev.clientX - sx), y: Math.max(0, ev.clientY - sy) });
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
      } : undefined}>
      {isFloat && <span className="tp5-grip" aria-hidden="true">⠿</span>}
      <button type="button" className="tp5-iconbtn" aria-label="Caso anterior" disabled={!nav.prev} onClick={nav.goPrev}>‹</button>
      <button type="button" className="tp5-iconbtn" aria-label="Caso siguiente" disabled={!nav.next} onClick={nav.goNext}>›</button>
      <span className="tp5-subtle tp5-small tp5-ellipsis">{wide ? `Caso ${nav.index} de ${nav.total} · ${nav.cycleName}` : `${nav.index} de ${nav.total}`}</span>
      <span className="tp5-casepanel__tools">
        <PanelDockSwitcher dockPosition={dockPosition} onChange={setDockPosition} />
        <button type="button" className="tp5-iconbtn" aria-label="Cerrar" onClick={onClose}>✕</button>
      </span>
    </div>
  );

  const stepsBlock = steps.length === 0 ? (
    scenarioDesc || bdd.length ? <span className="tp5-subtle tp5-small">Los pasos de este caso están en el detalle de arriba; registra lo obtenido en el comentario o en las iteraciones.</span>
      : <span className="tp5-subtle tp5-small">Este caso no tiene pasos registrados.</span>
  ) : wide ? (
    <div className="tp5-card tp5-table-wrap">
      <table className="tp5-table" style={{ minWidth: 0 }}>
        <thead><tr><th>#</th><th>Acción</th><th>Resultado esperado</th><th>Resultado obtenido</th><th>Paso</th></tr></thead>
        <tbody>
          {steps.map((step, idx) => {
            const r = resultOf(idx + 1);
            return (
              <tr key={idx} className={r.status === 'Failed' ? 'is-failrow' : undefined}>
                <td>{idx + 1}</td>
                <td><div className="tp5-scenario" dangerouslySetInnerHTML={{ __html: rich(step.action) }} />{step.data ? <span className="tp5-stepdata">Datos: <code>{step.data}</code></span> : null}</td>
                <td><div className="tp5-scenario" dangerouslySetInnerHTML={{ __html: rich(step.expectedResult) }} /></td>
                <td><textarea className="tp5-textarea" rows={2} defaultValue={r.actual} disabled={!running} aria-label={`Resultado obtenido del paso ${idx + 1}`}
                  onBlur={(e) => { if (e.target.value !== r.actual) setStep(idx + 1, { actual: e.target.value }); }} /></td>
                <td>
                  <span className="tp5-stepseg" role="group" aria-label={`Resultado del paso ${idx + 1}`}>
                    {['Passed', 'Failed', 'Blocked'].map(s => (
                      <button key={s} type="button" disabled={!running} className={`tp5-stepbtn--${TONE[s]}${r.status === s ? ' is-on' : ''}`}
                        onClick={() => setStep(idx + 1, { status: r.status === s ? '' : s })}>{STEP_LABEL[s]}</button>
                    ))}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  ) : (
    <ol className="tp5-steps">
      {steps.map((step, idx) => {
        const r = resultOf(idx + 1);
        return (
          <li key={idx}>
            <span className="tp5-steps__n">{idx + 1}</span>
            <span className="tp5-steps__txt"><span className="tp5-scenario" dangerouslySetInnerHTML={{ __html: rich(step.action) }} />{step.expectedResult ? <span className="tp5-subtle tp5-small">Esperado: <span dangerouslySetInnerHTML={{ __html: rich(step.expectedResult) }} /></span> : null}{step.data ? <span className="tp5-stepdata">Datos: <code>{step.data}</code></span> : null}</span>
            {running ? (
              <span className="tp5-stepseg tp5-stepseg--sm">
                {['Passed', 'Failed', 'Blocked'].map(s => (
                  <button key={s} type="button" className={`tp5-stepbtn--${TONE[s]}${r.status === s ? ' is-on' : ''}`} onClick={() => setStep(idx + 1, { status: r.status === s ? '' : s })}>{STEP_LABEL[s]}</button>
                ))}
              </span>
            ) : <span className={`tp5-loz tp5-loz--${TONE[r.status || 'Not Run']}`}>{r.status ? LABEL[r.status] : 'SIN EJECUTAR'}</span>}
          </li>
        );
      })}
    </ol>
  );

  const evidenceBlock = (
    <section className={wide ? 'tp5-card tp5-sidecard' : 'tp5-casepanel__sec'}>
      <h3 className="tp5-sec-title">Evidencias{evidences.length ? ` · ${evidences.length}` : ''}</h3>
      {evidences.length > 0 && (
        <div className="tp5-evlist">
          {evidences.map((e, i) => (
            <EvChip key={evKeys(e)[0] || i} ev={e} onOpen={() => openEv(evidences, i, 'Evidencias del caso')}
              disabled={!running} onDelete={handleDeleteEvidence && running ? () => handleDeleteEvidence(test.id, typeof e === 'object' ? e.id : e, (test.evidences || []).indexOf(e)) : null} />
          ))}
        </div>
      )}
      <div className="tp5-btnrow">
        <input ref={fileRef} type="file" hidden multiple onChange={(e) => { [...(e.target.files || [])].forEach(f => handleUploadEvidence(test.id, key, f)); e.target.value = ''; }} />
        <button type="button" className="tp5-chip" disabled={!running} onClick={() => fileRef.current?.click()}>Subir archivo</button>
        <button type="button" className="tp5-chip" disabled={!running} onClick={() => handleCaptureScreen(test.id, key)}>Grabar pantalla</button>
        <button type="button" className="tp5-chip" disabled={!running} onClick={() => handleOpenQrCapture(test)}>{wide ? 'Celular (QR)' : 'Desde el celular (QR)'}</button>
        {handleAddEvidenceLink && <button type="button" className="tp5-chip" disabled={!running || Boolean(evLink)} onClick={() => setEvLink({ url: '', title: '' })} title="Enlace a un video o archivo en Google Drive u otro sitio; se abre con el acceso de cada persona">Agregar enlace</button>}
      </div>
      {evLink && (
        <span className="tp5-buglink">
          <input className="tp5-input" aria-label="URL del enlace" placeholder="https://drive.google.com/…" value={evLink.url} autoFocus
            onChange={e => setEvLink(f => ({ ...f, url: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveEvLink(); } }} />
          <input className="tp5-input" aria-label="Título del enlace" placeholder="Título (opcional)" value={evLink.title} maxLength={120}
            onChange={e => setEvLink(f => ({ ...f, title: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveEvLink(); } }} />
          <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--primary" disabled={!evLinkOk(evLink.url)} onClick={saveEvLink}>Agregar</button>
          <button type="button" className="tp5-link" onClick={() => setEvLink(null)}>Cancelar</button>
        </span>
      )}
      {evLink && evLink.url && !evLinkOk(evLink.url) && <small className="tp5-tone-danger">El enlace debe empezar con https://</small>}
      {evidences.length === 0 && <span className="tp5-subtle tp5-small">Sin evidencias todavía{running ? '' : ' · se agregan durante la ejecución'}. Para marcar Passed, Failed o Blocked se necesita al menos una (archivo o enlace){iterations.length ? '; con iteraciones, cada iteración lleva la suya' : ''}.</span>}
    </section>
  );

  const failedRun = ['Failed', 'Blocked'].includes(normalizeUiStatus(test.status));
  const bugsBlock = (
    <section className={wide ? 'tp5-card tp5-sidecard' : 'tp5-casepanel__sec'}>
      <h3 className="tp5-sec-title">Defectos{bugs.length ? ` · ${bugs.length}` : ''}</h3>
      {arexDraft && (
        <div className="tp5-arexbanner" role="status">
          <span className="tp5-arexbadge" aria-hidden="true">✨</span>
          <span><strong>AREX 5.0 preparó un borrador de bug</strong> para este Run.</span>
          <span className="tp5-btnrow">
            <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn tp5-aibtn--ghost" onClick={() => ctx.setArexReview && ctx.setArexReview({ issueKey: runKey, run: test, onApplied: () => setArexTick(t => t + 1) })}>Revisar borrador</button>
          </span>
        </div>
      )}
      {/* v5.5.6: each defect shows its SEVERITY (not Jira's priority) and can be unlinked from
          the run (two clicks, like evidences). Unlinking never deletes the bug in Jira. */}
      {bugs.map(b => <BugRow5 key={b.key} bug={sevByKey[b.key] && (!b.severity || /^sin definir$/i.test(String(b.severity))) ? { ...b, severity: sevByKey[b.key] } : b} onOpen={() => setSelectedBug && setSelectedBug(b)}
        onUnlink={handleUnlinkBug && !cycleClosure ? () => handleUnlinkBug(test, b.key) : null} />)}
      <div className="tp5-btnrow">
        <button type="button" className="tp5-chip tp5-chip--danger" onClick={() => handleCreateBug(test)}>Reportar bug</button>
        {failedRun && runKey && ctx.askArex && (
          <button type="button" className="tp5-arexbtn" title="Abrir AREX 5.0 en Rovo para preparar el bug de este Run con la plantilla del proyecto"
            onClick={() => ctx.askArex(arexPrompts.bugFromRun(runKey), runKey)}><span className="tp5-spark" aria-hidden="true">✨</span>Bug con AREX</button>
        )}
        {linking ? (
          <span className="tp5-chipadd">
            <input type="text" value={bugKey} autoFocus placeholder="CLAVE-123" aria-label="Clave del bug" onChange={e => setBugKey(e.target.value.toUpperCase())}
              onKeyDown={e => { if (e.key === 'Enter' && bugKey.trim()) { doLinkBug(test, bugKey.trim()); setBugKey(''); setLinking(false); } }} />
            <button type="button" className="tp5-chip" disabled={!bugKey.trim()} onClick={() => { doLinkBug(test, bugKey.trim()); setBugKey(''); setLinking(false); }}>Vincular</button>
          </span>
        ) : <button type="button" className="tp5-chip" onClick={() => setLinking(true)}>{wide ? 'Vincular por clave' : 'Vincular bug existente'}</button>}
      </div>
    </section>
  );

  const iterationsBlock = (
    <section className="tp5-casepanel__sec">
      <div className="tp5-section__head" style={{ marginBottom: 0 }}>
        <h3 className="tp5-sec-title">Iteraciones (data-driven){iterations.length ? ` · ${iterations.length}` : ''}</h3>
        <button type="button" className="tp5-chip" style={{ marginLeft: 'auto' }} disabled={!running} title={running ? '' : 'Primero presiona «Iniciar ejecución»'} onClick={() => handleAddIteration(test)}>+ Agregar iteración</button>
      </div>
      {/* One hidden file input shared by every iteration row; iterUploadId says which row asked. */}
      <input ref={iterFileRef} type="file" hidden multiple onChange={(e) => {
        [...(e.target.files || [])].forEach(f => handleUploadEvidence(test.id, key, f, iterUploadId));
        e.target.value = ''; setIterUploadId(null);
      }} />
      {iterations.length === 0 ? (
        <span className="tp5-subtle tp5-small">Sin iteraciones. Agrega una por cada juego de datos que quieras probar.</span>
      ) : (
        <div className="tp5-card tp5-table-wrap">
          <table className="tp5-table tp5-itertable" style={{ minWidth: 0 }}>
            <thead><tr><th>#</th><th>Estado</th><th>Datos de entrada</th><th>Resultado obtenido</th><th>Evidencias</th><th><span className="tp5-sr-only">Acciones</span></th></tr></thead>
            <tbody>
              {iterations.map((it, i) => {
                const s = normalizeUiStatus(it.status);
                const itEvs = (Array.isArray(it.evidences) ? it.evidences : []).filter(Boolean);
                const label = `Iteración ${i + 1}`;
                return (
                  <tr key={it.id || i} className={s === 'Failed' ? 'is-failrow' : undefined}
                    onPaste={(e) => {
                      // Paste a screenshot straight into the iteration row (same as the classic view).
                      if (!running) return;
                      const item = [...(e.clipboardData?.items || [])].find(x => x.type.indexOf('image') !== -1);
                      const blob = item && item.getAsFile();
                      if (!blob) return;
                      e.preventDefault(); e.stopPropagation();
                      handleUploadEvidence(test.id, key, new File([blob], `captura_iter${i + 1}_${new Date().toISOString().replace(/[:.]/g, '-')}.png`, { type: blob.type || 'image/png' }), it.id);
                    }}>
                    <td className="tp5-mono">{i + 1}</td>
                    <td>
                      {running ? (
                        <select className={`tp5-select tp5-iterstatus tp5-iterstatus--${TONE[s]}`} value={['Passed', 'Failed', 'Blocked'].includes(s) ? s : 'Not Run'} aria-label={`Estado de la ${label}`}
                          onChange={e => handleIterationChange(test, it.id, 'status', e.target.value)}>
                          <option value="Not Run">Sin ejecutar</option><option value="Passed">Passed</option><option value="Failed">Failed</option><option value="Blocked">Blocked</option>
                        </select>
                      ) : <span className={`tp5-loz tp5-loz--${TONE[s]}`}>{LABEL[s]}</span>}
                    </td>
                    <td>
                      {running ? (
                        <input className="tp5-input tp5-mono" defaultValue={it.expectedData || ''} placeholder="p. ej. tarjeta=4152…" aria-label={`Datos de entrada de la ${label}`}
                          onBlur={e => { if (e.target.value !== (it.expectedData || '')) handleIterationChange(test, it.id, 'expectedData', e.target.value, { flush: true }); }} />
                      ) : <span className="tp5-mono">{it.expectedData || '—'}</span>}
                    </td>
                    <td>
                      {running ? (
                        <textarea className="tp5-textarea" rows={2} defaultValue={it.actualResult || ''} placeholder="Lo que pasó con estos datos" aria-label={`Resultado obtenido de la ${label}`}
                          onBlur={e => { if (e.target.value !== (it.actualResult || '')) handleIterationChange(test, it.id, 'actualResult', e.target.value, { flush: true }); }} />
                      ) : <span>{it.actualResult || '—'}</span>}
                    </td>
                    <td>
                      <div className="tp5-evlist">
                        {itEvs.map((e, j) => (
                          <EvChip key={evKeys(e)[0] || j} ev={e} onOpen={() => openEv(itEvs, j, label)}
                            disabled={!running} onDelete={handleDeleteEvidence && running ? () => handleDeleteEvidence(test.id, typeof e === 'object' ? e.id : e, j, it.id) : null} />
                        ))}
                        {itEvs.length === 0 && !running && <span className="tp5-subtle">—</span>}
                      </div>
                      {running && (
                        <span className="tp5-iteradd">
                          <button type="button" className="tp5-link" onClick={() => { setIterUploadId(it.id); iterFileRef.current?.click(); }}>Subir</button>
                          <button type="button" className="tp5-link" onClick={() => handleCaptureScreen(test.id, key, it.id)}>Grabar</button>
                          <button type="button" className="tp5-link" onClick={() => handleOpenQrCapture(test, it.id, label)}>QR</button>
                        </span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {running && handleDeleteIteration && (confirmIterId === it.id
                        ? <button type="button" className="tp5-chip tp5-chip--danger" onClick={() => { setConfirmIterId(null); handleDeleteIteration(test, it.id); }} onBlur={() => setConfirmIterId(null)}>¿Eliminar?</button>
                        : <button type="button" className="tp5-iconbtn" aria-label={`Eliminar ${label}`} title={`Eliminar ${label}`} onClick={() => setConfirmIterId(it.id)}>🗑</button>)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {running && iterations.length > 0 && <span className="tp5-subtle tp5-small">Tip: pega una captura (⌘V) sobre la fila de una iteración para adjuntarla ahí.</span>}
    </section>
  );

  const commentBlock = (
    <section className={wide ? 'tp5-card tp5-sidecard' : 'tp5-casepanel__sec'}>
      <h3 className="tp5-sec-title">Comentario</h3>
      <textarea className="tp5-textarea" rows={3} value={comment} disabled={!running} onChange={e => setComment(e.target.value)}
        onBlur={() => { if ((comment || '') !== (test.comment || '')) handleSaveRunFields(test, { comment }); }} placeholder="Observaciones de la ejecución" />
    </section>
  );

  const downtimeWarning = downtimeForEnv && (
    <div className="tp5-warnbar" role="status">
      ⚠ {downtimeForEnv.component ? <>Este ciclo usa <strong>{downtimeForEnv.component}</strong>, que está caído</> : <>El ambiente <strong>{downtimeForEnv.envName}</strong> está caído</>} en {downtimeForEnv.envName}{downtimeForEnv.ticket ? ` (${downtimeForEnv.ticket})` : ''}. Si no puedes avanzar, márcalo como <strong>Blocked</strong>.
    </div>
  );

  const body = wide ? (
    <div className="tp5-casepanel__scroll">
      <div className="tp5-exec-head">
        <div>
          <div className="tp5-exec-meta">
            <span className="tp5-mono tp5-key">{key}</span>
            {test.testRunKey && <span className="tp5-mono">Test Run {test.testRunKey}</span>}
            <span className={`tp5-loz ${isAuto ? 'tp5-loz--brand' : 'tp5-loz--neutral'}`}>{isAuto ? 'AUTOMATIZADO' : 'MANUAL'}</span>
            {tc.rawFields?.priority?.name && <span className="tp5-loz tp5-loz--danger">PRIORIDAD {tc.rawFields.priority.name.toUpperCase()}</span>}
          </div>
          <h2 className="tp5-exec-title">{summary}</h2>
          <span className="tp5-subtle tp5-small">{[ctx.selectedCycle?.schedule?.environment && `Ambiente ${ctx.selectedCycle.schedule.environment}`, tester && `Tester ${tester}`, startedAt && running && `Iniciado ${startedAt.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}`].filter(Boolean).join(' · ')}</span>
        </div>
        <div className="tp5-exec-headright">
          <span className={`tp5-loz tp5-loz--${TONE[st]}`}>{LABEL[st]}</span>
          {running ? resultButtons : <button type="button" className="tp5-btn tp5-btn--primary" disabled={!!cycleClosure} title={closedTitle} onClick={() => handleRunTest(test.id, test.key, test)}>Iniciar ejecución</button>}
        </div>
      </div>
      {downtimeWarning}
      <div className="tp5-exec-grid">
        <div className="tp5-exec-main">
          {detailBlock}
          <div className="tp5-section__head" style={{ marginBottom: 0 }}>
            <h3 className="tp5-h2">Pasos{steps.length ? ` · ${doneSteps} de ${steps.length}` : ''}</h3>
            {steps.length > 0 && <span className="tp5-subtle tp5-small">El resultado del caso se sugiere a partir de los pasos; tú lo confirmas.</span>}
          </div>
          {stepsBlock}
          {iterationsBlock}
        </div>
        <div className="tp5-exec-side">{evidenceBlock}{bugsBlock}{commentBlock}</div>
      </div>
    </div>
  ) : (
    <div className="tp5-casepanel__scroll">
      <span className="tp5-mono tp5-key">{key}</span>
      <h2 className="tp5-casepanel__title" style={{ margin: 0 }}>{summary}</h2>
      {downtimeWarning}
      <div className="tp5-section__head" style={{ marginBottom: 0 }}><span className="tp5-eyebrow">Resultado</span><span className={`tp5-loz tp5-loz--${TONE[st]}`} style={{ marginLeft: 'auto' }}>{LABEL[st]}</span></div>
      {!running ? (
        <div className="tp5-infobox">
          <p>Estás viendo el caso. Abrirlo no cambia su estado: cambia solo al presionar <strong>Iniciar ejecución</strong> y elegir un resultado.</p>
          <button type="button" className="tp5-btn tp5-btn--primary tp5-btn--block" disabled={!!cycleClosure} title={closedTitle} onClick={() => handleRunTest(test.id, test.key, test)}>Iniciar ejecución</button>
          {cycleClosure && <span className="tp5-subtle tp5-small">{closedTitle}</span>}
        </div>
      ) : (
        <div className="tp5-infobox"><p>Ejecución en curso. Marca los pasos y elige el resultado del caso.</p>
          <button type="button" className="tp5-btn tp5-btn--ghost tp5-btn--block" onClick={() => handleStopExecution(test.id, test)}>Detener sin resultado</button></div>
      )}
      {resultButtons}
      {detailBlock}
      <section className="tp5-casepanel__sec"><span className="tp5-eyebrow">Pasos</span>{stepsBlock}</section>
      {evidenceBlock}
      {bugsBlock}
      {iterationsBlock}
      {commentBlock}
    </div>
  );

  const footer = wide && (
    <div className="tp5-casepanel__foot">
      <span className="tp5-subtle tp5-small">Los cambios se guardan solos. El estado del caso solo cambia con los botones de resultado.</span>
      <button type="button" className="tp5-btn tp5-btn--secondary" disabled={!nav.prev} onClick={nav.goPrev}>Anterior</button>
      <button type="button" className="tp5-btn tp5-btn--primary" disabled={!nav.next} onClick={nav.goNext}>Siguiente caso</button>
    </div>
  );

  return (
    <div style={getDockOverlayStyle(dockPosition, 1200)} onClick={() => { if (isFloat) onClose(); }}>
      <div className={`tp5-casepanel${isFloat ? ' is-float' : ''}`}
        style={isFloat
          ? { position: 'fixed', left: floatPos.x, top: floatPos.y, width: 'min(1360px, 96vw)', height: 'min(860px, 90vh)', background: '#FFFFFF', color: '#172B4D' }
          : { ...getDockContainerStyle(dockPosition, { drawerWidth: DOCK_SPLIT_WIDTH, dockWidthPx: dockWidth, isResizing, drawerMinWidth: '380px', backgroundColor: '#FFFFFF' }), color: '#172B4D' }}
        onClick={e => e.stopPropagation()}>
        {!isFloat && <PanelResizeHandle dockPosition={dockPosition} />}
        {header}
        {body}
        {footer}
      </div>
    </div>
  );
}

export default function ExecutionView5({ ctx, d }) {
  // v8.21.0: left panel hidden or shown (one choice for every module).
  const [sideHidden] = useSidePanelHidden();
  const {
    selectedCycle, selectedPlanId, setSelectedPlanId, testPlans, handleCycleSelect, handleCreateIssue, executionStatusFilter,
    setExecutionStatusFilter, execTesterFilter, setExecTesterFilter, setExecTesterFilterSource, execFolderFilter, setExecFolderFilter,
    folderPaths, expandedExecutionTest, setExpandedExecutionTest, handleToggleExecutionTest, openAssignModal, availableEnvironments,
    addNotification, selectedProjectId, clearPersistentCache, queryClient, setRefreshTrigger, runningTests, findTc, setActiveTab,
    executionTestDetails, executionCurrentPage, setExecutionCurrentPage, myAccountId,
    executionSearchQuery, setExecutionSearchQuery
  } = ctx;
  // v5.6.0: "Agrupar por carpeta" / "Sin agrupar" for the case list (remembered per browser),
  // and which folder groups are closed.
  const [groupMode, setGroupMode] = useState(() => { try { return localStorage.getItem('tp5_exec_group') === 'none' ? 'none' : 'folder'; } catch (_) { return 'folder'; } });
  const changeGroupMode = (m) => { setGroupMode(m); try { localStorage.setItem('tp5_exec_group', m); } catch (_) { /* private window */ } };
  const [closedGroups, setClosedGroups] = useState({});
  const { counts, deduplicatedCycleTests, filteredTests, paginatedTests, totalPages, safeCurrentPage, testerOptions, sidebarCycles,
    cycleSched, cycleRemainingDays, manualTotalCount, autoTotalCount, handleReprocessAutomation, reprocessingAutomation } = d;

  const [syncOpen, setSyncOpen] = useState(false);
  const [downtimeFormOpen, setDowntimeFormOpen] = useState(false);
  const [openDowntime, setOpenDowntime] = useState([]); // open events, reported by EnvDowntimeBar
  // v7.4.0: only the QA team may report a downtime; EnvDowntimeBar tells us what the server said.
  const [canReportDowntime, setCanReportDowntime] = useState(false);

  const envName = cycleSched?.environment || selectedCycle?.environment || '';
  const envDown = openDowntime.filter(e => e.envName === envName);

  const pills = [
    { id: 'ALL', label: 'Todos', n: counts.total },
    { id: 'Passed', label: 'Passed', n: counts.passed },
    { id: 'Failed', label: 'Failed', n: counts.failed },
    { id: 'Blocked', label: 'Blocked', n: counts.blocked },
    { id: 'Not Run', label: 'Sin ejecutar', n: counts.notRun }
  ];

  const pctOf = (c) => {
    const m = c.executionMeta || {};
    const total = Number(m.total ?? c.testCount ?? 0) || 0;
    const done = (Number(m.passed) || 0) + (Number(m.failed) || 0) + (Number(m.blocked) || 0);
    return total ? Math.round((done / total) * 100) : 0;
  };

  // Panel navigation over the filtered list (same as the classic panel).
  const modalTest = expandedExecutionTest
    ? (deduplicatedCycleTests.find(t => String(t.id) === String(expandedExecutionTest)))
    : null;
  const navList = filteredTests.length ? filteredTests : deduplicatedCycleTests;
  const navIdx = modalTest ? navList.findIndex(t => String(t.id) === String(modalTest.id)) : -1;
  const nav = {
    index: navIdx + 1, total: navList.length, cycleName: selectedCycle?.summary || '',
    prev: navIdx > 0 ? navList[navIdx - 1] : null,
    next: navIdx >= 0 && navIdx < navList.length - 1 ? navList[navIdx + 1] : null
  };
  nav.goPrev = () => nav.prev && handleToggleExecutionTest(nav.prev.id, true);
  nav.goNext = () => nav.next && handleToggleExecutionTest(nav.next.id, true);

  const syncInfo = () => { clearPersistentCache(); queryClient.invalidateQueries(); handleCycleSelect(selectedCycle); addNotification({ type: 'info', title: 'Sincronizando información', description: 'Actualizando el ciclo desde Jira…' }); };
  const syncStatus = () => { clearPersistentCache(); queryClient.invalidateQueries(); setRefreshTrigger(p => p + 1); handleCycleSelect(selectedCycle); addNotification({ type: 'success', title: 'Estatus sincronizado', description: 'Estados de ejecución actualizados con Jira.' }); };

  return (
    <div className="tp5-plan">
      <aside className="tp5-plan__aside" aria-label="Planes y ciclos" style={sideHidden ? { display: 'none' } : undefined}>
        <div className="tp5-folders__head">
          <span className="tp5-eyebrow">Planes y ciclos</span>
          <button type="button" className="tp5-iconbtn" aria-label="Nuevo ciclo" title="Nuevo ciclo" onClick={() => handleCreateIssue('cycle')}>+</button>
        </div>
        <select className="tp5-select" aria-label="Plan" value={selectedPlanId || ''} onChange={e => setSelectedPlanId(e.target.value)}>
          <option value="">Todos los ciclos</option>
          {testPlans.map(p => <option key={p.id} value={p.id}>{p.summary}</option>)}
        </select>
        <div className="tp5-cyclelist">
          {sidebarCycles.map(c => {
            const on = selectedCycle && String(selectedCycle.id) === String(c.id);
            const p = pctOf(c);
            return (
              <button key={c.id} type="button" className={`tp5-cyclecard${on ? ' is-on' : ''}`} onClick={() => handleCycleSelect(c)}>
                <span className="tp5-strong">{c.summary || c.key}</span>
                <span className="tp5-cyclecard__meta"><span>Avance</span><span className="tp5-strong" style={{ color: 'var(--tp5-text)' }}>{p}%</span></span>
                {closureOf(c) && <span className={`tp5-loz tp5-loz--${CLOSURE_REASONS[closureOf(c).reason].tone}`}>CERRADO · {CLOSURE_REASONS[closureOf(c).reason].short}</span>}
                <span className="tp5-bar" style={{ height: 5 }}><span style={{ width: `${p}%`, background: 'var(--tp5-success)' }} /></span>
              </button>
            );
          })}
        </div>
      </aside>
      <SidePanelToggle label="planes y ciclos" />

      <section className="tp5-plan__main" aria-label="Ciclo en ejecución">
        {!selectedCycle ? (
          <div className="tp5-card tp5-empty" style={{ padding: 24 }}><strong>Elige un ciclo</strong><span>Selecciona un ciclo a la izquierda para ejecutar sus casos.</span></div>
        ) : (
          <>
            <header className="tp5-plan__head">
              <div>
                <span className="tp5-eyebrow">Ciclo</span>
                <h1 className="tp5-pagehead__title">{selectedCycle.summary}</h1>
                {closureOf(selectedCycle) && (() => {
                  const cl = closureOf(selectedCycle); const r = CLOSURE_REASONS[cl.reason];
                  return <span className="tp5-subtle tp5-small"><span className={`tp5-loz tp5-loz--${r.tone}`}>CERRADO · {r.short}</span> Sus resultados quedan como evidencia y no se pueden iniciar ejecuciones nuevas.{cl.continuedInKey ? ' Los pendientes continúan en otro ciclo.' : ''}</span>;
                })()}
              </div>
              <div className="tp5-pagehead__actions">
                <span className="tp5-menu">
                  <button type="button" className="tp5-btn tp5-btn--secondary" aria-haspopup="menu" aria-expanded={syncOpen} onClick={() => setSyncOpen(o => !o)}>
                    Sincronizar <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
                  </button>
                  {syncOpen && (
                    <div className="tp5-menu__panel" role="menu" onMouseLeave={() => setSyncOpen(false)}>
                      <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => { setSyncOpen(false); syncInfo(); }}>Sincronizar información</button>
                      <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => { setSyncOpen(false); syncStatus(); }}>Sincronizar estatus</button>
                      <button type="button" role="menuitem" className="tp5-menu__item" disabled={reprocessingAutomation} onClick={() => { setSyncOpen(false); handleReprocessAutomation(); }}>{reprocessingAutomation ? 'Reprocesando…' : 'Reprocesar automatización'}</button>
                    </div>
                  )}
                </span>
                {canReportDowntime && <button type="button" className="tp5-btn tp5-btn--warn" onClick={() => setDowntimeFormOpen(true)}>⚠ Ambiente no disponible</button>}
                {/* v5.1.1: report a bug without opening a case (an environment incident, for example). */}
                <button type="button" className="tp5-btn tp5-btn--danger-subtle" onClick={() => ctx.handleCreateBug && ctx.handleCreateBug(null)}>🐞 Reportar bug</button>
                <button type="button" className="tp5-btn tp5-btn--secondary" onClick={() => openAssignModal(filteredTests.map(t => ({ testRunId: t.testRunId || t.testRunKey, id: t.id })))}>Asignar tester</button>
                <button type="button" className="tp5-btn tp5-btn--primary" disabled={!navList.length} onClick={() => navList[0] && handleToggleExecutionTest(navList[0].id, true)}>Ejecutar todo</button>
              </div>
            </header>

            <EnvDowntimeBar
              projectId={selectedProjectId}
              environments={availableEnvironments}
              cycle={{ ...selectedCycle, environment: envName }}
              addNotification={addNotification}
              formOpen={downtimeFormOpen}
              onFormOpenChange={setDowntimeFormOpen}
              onOpenEventsChange={setOpenDowntime}
              onCanReportChange={setCanReportDowntime}
            />

            <div className="tp5-statcards">
              <div className="tp5-card"><span>Ventana</span><strong>{cycleSched?.startDate ? `${short(cycleSched.startDate)} – ${short(cycleSched.endDate)}` : 'Sin fechas'}</strong></div>
              <div className="tp5-card"><span>Ambiente</span><strong>{envName || 'Sin definir'}{envDown.length ? ` · ${envDown.length} caído` : ''}</strong></div>
              <div className="tp5-card"><span>Días hábiles restantes</span><strong>{cycleRemainingDays}</strong></div>
              <div className="tp5-card"><span>Ejecutados</span><strong>{counts.executed} de {counts.total}</strong></div>
              <div className="tp5-card"><span>Composición</span><strong>{manualTotalCount} man. · {autoTotalCount} auto</strong></div>
            </div>

            <div className="tp5-pills" role="group" aria-label="Filtrar por estado">
              {pills.map(p => (
                <button key={p.id} type="button" className={`tp5-pill--${p.id === 'ALL' ? 'all' : TONE[p.id]}${executionStatusFilter === p.id ? ' is-on' : ''}`} aria-pressed={executionStatusFilter === p.id}
                  onClick={() => { setExecutionStatusFilter(p.id); setExecutionCurrentPage(1); }}>
                  {p.id !== 'ALL' && <span className="tp5-pill__dot" aria-hidden="true" />}{p.label}<span className="tp5-pill__n">{p.n}</span>
                </button>
              ))}
            </div>
            <div className="tp5-toolbar" style={{ justifyContent: 'flex-end' }}>
              {/* v7.1.0: search by case name or key; every word must appear ("venta oms"). */}
              <span className="tp5-search" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: '1 1 240px', maxWidth: 360 }}>
                <input
                  type="search"
                  className="tp5-input"
                  style={{ width: '100%' }}
                  aria-label="Buscar caso por nombre o clave"
                  placeholder="Buscar caso (p. ej. venta oms)"
                  value={executionSearchQuery || ''}
                  onChange={e => { setExecutionSearchQuery(e.target.value); setExecutionCurrentPage(1); }}
                />
                {executionSearchQuery && (
                  <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" aria-label="Limpiar búsqueda" onClick={() => { setExecutionSearchQuery(''); setExecutionCurrentPage(1); }}>✕</button>
                )}
              </span>
              <select className="tp5-select" aria-label="Tester" value={execTesterFilter} onChange={e => { setExecTesterFilter(e.target.value); setExecTesterFilterSource('user'); setExecutionCurrentPage(1); }}>
                <option value="ALL">Todos los testers</option>
                {myAccountId && <option value="MINE">Mis asignaciones</option>}
                <option value="UNASSIGNED">Sin asignar</option>
                {testerOptions.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <span role="group" aria-label="Agrupar" className="tp5-seg" style={{ marginRight: 'auto' }}>
                <button type="button" className={groupMode === 'folder' ? 'is-on' : undefined} aria-pressed={groupMode === 'folder'} onClick={() => changeGroupMode('folder')}>Agrupar por carpeta</button>
                <button type="button" className={groupMode === 'none' ? 'is-on' : undefined} aria-pressed={groupMode === 'none'} onClick={() => changeGroupMode('none')}>Sin agrupar</button>
              </span>
              <select className="tp5-select" aria-label="Carpeta" value={execFolderFilter} onChange={e => { setExecFolderFilter(e.target.value); setExecutionCurrentPage(1); }}>
                <option value="">Todas las carpetas</option>
                <option value="__ROOT__">Sin carpeta</option>
                {folderPaths.map(f => <option key={f.id} value={f.id}>{f.path}</option>)}
              </select>
            </div>

            <div className="tp5-card tp5-table-wrap">
              <table className="tp5-table">
                <thead><tr><th>Caso de prueba</th><th>Tester</th><th>Estado</th><th>Bugs</th><th style={{ textAlign: 'right' }}>Acción</th></tr></thead>
                <tbody>
                  {(() => {
                    const row = (t) => {
                      const st = normalizeUiStatus(t.status);
                      const tc = findTc(t.testCaseKey || t.key) || findTc(t.id) || {};
                      const isOpen = String(expandedExecutionTest) === String(t.id);
                      return (
                        <tr key={t.id} className={isOpen ? 'is-selected' : undefined}>
                          <td><span className="tp5-mono tp5-key">{t.testCaseKey || t.key}</span><br />{(t.summary || tc.summary || '').replace(/^\[Test Run\]\s*/i, '')}</td>
                          <td className="tp5-subtle-2 tp5-nowrap">{initials(nameOf(t.assignee) || nameOf(t.executedBy))}</td>
                          <td><span className={`tp5-loz tp5-loz--${TONE[st]}`}>{LABEL[st]}</span></td>
                          <td>{(t.linkedBugs || []).filter(b => b?.key).map(b => <span key={b.key} className="tp5-mono tp5-bugkey">{b.key}</span>)}</td>
                          <td style={{ textAlign: 'right' }}><button type="button" className="tp5-btn tp5-btn--outline tp5-btn--sm" onClick={() => handleToggleExecutionTest(t.id, true)}>Ejecutar</button></td>
                        </tr>
                      );
                    };
                    if (groupMode !== 'folder') return paginatedTests.map(row);
                    // Folder of a run: its own folderId, else the folder of its test case.
                    const pathOf = new Map(folderPaths.map(f => [String(f.id), f.path]));
                    const groups = new Map();
                    paginatedTests.forEach(t => {
                      const tc = findTc(t.testCaseKey || t.key) || findTc(t.id) || {};
                      const fid = String(t.folderId ?? tc.folderId ?? '');
                      const id = fid && pathOf.has(fid) ? fid : '__ROOT__';
                      if (!groups.has(id)) groups.set(id, { id, name: id === '__ROOT__' ? 'Sin carpeta' : pathOf.get(id), items: [] });
                      groups.get(id).items.push(t);
                    });
                    const ordered = [...groups.values()].sort((a, b) => (a.id === '__ROOT__') - (b.id === '__ROOT__') || a.name.localeCompare(b.name, 'es'));
                    return ordered.map(g => {
                      const closed = Boolean(closedGroups[g.id]);
                      const done = g.items.filter(t => ['Passed', 'Failed', 'Blocked'].includes(normalizeUiStatus(t.status))).length;
                      return (
                        <React.Fragment key={g.id}>
                          <tr className="tp5-grouprow">
                            <td colSpan={5}>
                              <button type="button" aria-expanded={!closed} onClick={() => setClosedGroups(prev => ({ ...prev, [g.id]: !prev[g.id] }))}>
                                <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" style={{ transform: closed ? 'none' : 'rotate(90deg)' }}><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                                <span className="tp5-ellipsis" title={g.name}>{g.name}</span>
                                <span className="tp5-subtle tp5-small">{g.items.length} caso{g.items.length === 1 ? '' : 's'} · {done} ejecutado{done === 1 ? '' : 's'}</span>
                              </button>
                            </td>
                          </tr>
                          {!closed && g.items.map(row)}
                        </React.Fragment>
                      );
                    });
                  })()}
                  {paginatedTests.length === 0 && (
                    <tr><td colSpan={5} className="tp5-subtle">{counts.total ? 'Ningún caso coincide con los filtros.' : <>Este ciclo no tiene casos. <button type="button" className="tp5-link" onClick={() => setActiveTab('planning')}>Agrégalos en Planeación</button>.</>}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {totalPages > 1 && (
              <div className="tp5-pager">
                <span>Página {safeCurrentPage} de {totalPages} · {filteredTests.length} casos</span>
                <span className="tp5-pager__btns">
                  <button type="button" className="tp5-chip" disabled={safeCurrentPage <= 1} onClick={() => setExecutionCurrentPage(safeCurrentPage - 1)}>Anterior</button>
                  <button type="button" className="tp5-chip" disabled={safeCurrentPage >= totalPages} onClick={() => setExecutionCurrentPage(safeCurrentPage + 1)}>Siguiente</button>
                </span>
              </div>
            )}
          </>
        )}
      </section>

      {modalTest && (
        <ExecCasePanel5
          ctx={{ ...ctx, router }}
          test={modalTest}
          details={executionTestDetails[modalTest.id]}
          nav={nav}
          onClose={() => setExpandedExecutionTest(null)}
          downtimeForEnv={envDown[0] || null}
        />
      )}
    </div>
  );
}
