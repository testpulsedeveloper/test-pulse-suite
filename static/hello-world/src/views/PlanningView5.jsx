/**
 * PlanningView5.jsx — Planeación in Test Pulse 5.0 (v4.43.0), rebuilt from the approved boards
 * "Planeación" and "Planeación – calendario y metas".
 *
 * Layout:
 *   - left: "PLAN DE PRUEBAS" (rename), active plan, its cycles (key, cases, dates), "Nuevo ciclo",
 *     "Nuevo plan" and "Agregar un ciclo existente al plan";
 *   - main: cycle header (rename, Abrir en Jira, Más acciones, Ir a ejecutar), the schedule strip
 *     with the cycle traffic light, "Salud del ciclo" (8 indicators, Personalizar), "En el ciclo"
 *     table and the "Agregar casos" panel;
 *   - "Calendario y metas": right-hand drawer with tabs 1 · Plan and 2 · Ciclo and a live preview.
 *
 * It only changes the presentation. Every action calls the same handlers and resolvers the
 * classic Planeación uses (passed in `ctx` from App.js and in `d` from PlanningView.jsx).
 */
import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { router } from '@forge/bridge';
import { invoke } from '../utils/queryClient';
import { normalizeUiStatus } from '../utils/constants';
import { computeCycleHealth, schedulePreview, parseDay, shortDay, DEFAULT_SEMAFORO } from '../utils/cycleHealthIndicators';
import CaseTreePicker5, { getDragCases, TP_CASES_DRAG_TYPE } from '../components/CaseTreePicker5';
import { matchesCaseSearch, searchTerms } from '../utils/caseSearch';
import { CLOSURE_REASONS, closureOf, isCycleClosed, closureSuggestion, carryOverCases, pendingBreakdown, DEFAULT_CARRY } from '../utils/cycleClosure';
import { SidePanelToggle, useSidePanelHidden } from '../components/SidePanel';
import { PageSizePager, readPageSize, savePageSize, pageOf } from '../components/PageSize';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const range = (a, b, withYear) => {
  const s = parseDay(a); const e = parseDay(b);
  if (!s || !e) return 'Sin fechas';
  return `${s.getDate()} ${MONTHS[s.getMonth()]} – ${e.getDate()} ${MONTHS[e.getMonth()]}${withYear ? ` ${e.getFullYear()}` : ''}`;
};
const STATUS_TONE = { Passed: 'success', Failed: 'danger', Blocked: 'warning', 'Not Run': 'neutral' };
const STATUS_LABEL = { Passed: 'PASSED', Failed: 'FAILED', Blocked: 'BLOCKED', 'Not Run': 'SIN EJECUTAR' };
const LIGHT_TONE = { ok: 'success', risk: 'warning', late: 'danger', none: 'neutral' };
const holidayLabel = (h) => {
  const d = parseDay(typeof h === 'string' ? h : h?.date);
  const desc = typeof h === 'object' && h?.description ? ` · ${h.description}` : '';
  return d ? `${d.getDate()} ${MONTHS[d.getMonth()]}${desc}` : '';
};

/** Search box of a list of cases (v8.1.0). `type="search"` already brings its own ✕ to clear it. */
function CaseSearchBox({ value, onChange, label }) {
  return (
    <input type="search" className="tp5-input" style={{ flex: '1 1 220px', maxWidth: 360 }} aria-label={label} placeholder="Buscar caso (p. ej. venta oms)"
      value={value} onChange={e => onChange(e.target.value)} />
  );
}

/** Chips of holidays with "+ Agregar día" (date + description). */
function HolidayChips({ holidays, onChange, inheritedNote }) {
  const [adding, setAdding] = useState(false);
  const [date, setDate] = useState('');
  const [desc, setDesc] = useState('');
  const list = Array.isArray(holidays) ? holidays : [];
  return (
    <div className="tp5-chips">
      {list.map(h => {
        const key = typeof h === 'string' ? h : h?.date;
        return (
          <span key={key} className="tp5-chipitem">
            {holidayLabel(h)}{inheritedNote ? ' (del plan)' : ''}
            {onChange && <button type="button" aria-label={`Quitar ${holidayLabel(h)}`} onClick={() => onChange(list.filter(x => (typeof x === 'string' ? x : x?.date) !== key))}>✕</button>}
          </span>
        );
      })}
      {onChange && (adding ? (
        <span className="tp5-chipadd">
          <input type="date" value={date} onChange={e => setDate(e.target.value)} aria-label="Fecha del día festivo" />
          <input type="text" value={desc} maxLength={60} onChange={e => setDesc(e.target.value)} placeholder="Descripción" aria-label="Descripción del día festivo" />
          <button type="button" className="tp5-chip" disabled={!date} onClick={() => {
            const next = [...list.filter(x => (typeof x === 'string' ? x : x?.date) !== date), { date, description: desc.trim() || 'Día festivo' }]
              .sort((a, b) => String(a.date || a).localeCompare(String(b.date || b)));
            onChange(next); setAdding(false); setDate(''); setDesc('');
          }}>Agregar</button>
          <button type="button" className="tp5-chip tp5-chip--ghost" onClick={() => setAdding(false)}>Cancelar</button>
        </span>
      ) : (
        <button type="button" className="tp5-chipitem tp5-chipitem--add" onClick={() => setAdding(true)}>+ Agregar día</button>
      ))}
    </div>
  );
}

/** Green/amber/red preview box of the calendar drawer. */
function Preview({ pv, scope }) {
  if (!pv) return <div className="tp5-preview tp5-preview--neutral"><span className="tp5-eyebrow">Vista previa del {scope}</span><p>Define las fechas de inicio y fin para ver la vista previa.</p></div>;
  const tone = LIGHT_TONE[pv.light.key];
  return (
    <div className={`tp5-preview tp5-preview--${tone}`}>
      <div className="tp5-preview__head">
        <span className="tp5-eyebrow">Vista previa del {scope} con esta configuración</span>
        <span className={`tp5-loz tp5-loz--${tone}`}>{pv.light.label}</span>
      </div>
      <div className="tp5-preview__items">
        {pv.items.map(i => <div key={i.label}><strong>{i.value}</strong><span>{i.label}</span></div>)}
      </div>
      <div className="tp5-preview__bar" role="img" aria-label={`Hoy deberías llevar ${pv.expectedPct} por ciento, llevas ${pv.donePct} por ciento`}>
        <span style={{ width: `${pv.donePct}%` }} />
        <i style={{ left: `${pv.expectedPct}%` }} />
      </div>
      <p>{pv.text}</p>
    </div>
  );
}


/**
 * "Cerrar ciclo" dialog (v4.50.0). The reason is required; for "Cerrar sin liberar" the person
 * who decided is asked too. Pending cases can be carried over to another open cycle; the
 * results of the closed cycle stay frozen as evidence.
 */
function CloseCycleModal({ cycle, tests, cycles, preset, findTc, onCancel, onConfirm }) {
  const [reason, setReason] = useState(preset?.reason || 'timeout');
  const [comment, setComment] = useState('');
  const [decidedBy, setDecidedBy] = useState('');
  const [pick, setPick] = useState(DEFAULT_CARRY);
  const targets = (cycles || []).filter(c => String(c.id) !== String(cycle.id) && !isCycleClosed(c))
    .sort((a, b) => (String(a.planId) === String(cycle.planId) ? -1 : 0) - (String(b.planId) === String(cycle.planId) ? -1 : 0));
  const [targetId, setTargetId] = useState(preset?.targetId ? String(preset.targetId) : '');
  const [busy, setBusy] = useState(false);
  const br = pendingBreakdown(tests);
  const cases = targetId ? carryOverCases(tests, pick, findTc) : [];
  const target = targets.find(c => String(c.id) === targetId) || null;
  const needsWho = reason === 'not_released' && !decidedBy.trim();
  const opt = (k, n, label) => (
    <label className="tp5-cfgcheck"><input type="checkbox" checked={!!pick[k]} disabled={!targetId || n === 0} onChange={e => setPick(p => ({ ...p, [k]: e.target.checked }))} /> {label} · {n}</label>
  );
  return (
    <div className="tp5-modal-backdrop" role="presentation" onClick={() => !busy && onCancel()}>
      <div className="tp5-modal tp5-modal--wide" role="dialog" aria-modal="true" aria-labelledby="tp5-close-title" onClick={e => e.stopPropagation()}>
        <h2 id="tp5-close-title" className="tp5-h2" style={{ margin: 0 }}>Cerrar «{cycle.summary || cycle.key}»</h2>
        <p className="tp5-subtle tp5-small" style={{ margin: 0 }}>Los resultados del ciclo se conservan como evidencia y no se modifican. Puedes reabrirlo después si fue un error.</p>
        <fieldset className="tp5-field"><legend>Motivo</legend>
          {Object.entries(CLOSURE_REASONS).map(([id, r]) => (
            <label key={id} className={`tp5-optcard${reason === id ? ' is-on' : ''}`}>
              <input type="radio" name="tp5-close-reason" checked={reason === id} onChange={() => setReason(id)} />
              <span><strong>{r.label}</strong><small>{r.help}</small></span>
            </label>
          ))}
        </fieldset>
        {reason === 'not_released' && (
          <label className="tp5-field"><span>¿Quién lo decidió?</span>
            <input type="text" value={decidedBy} maxLength={120} placeholder="Ej. Comité de cambios, Product Owner" onChange={e => setDecidedBy(e.target.value)} />
          </label>
        )}
        <label className="tp5-field"><span>Comentario <em>(opcional)</em></span>
          <textarea className="tp5-textarea" rows={2} maxLength={1000} value={comment} placeholder="Por qué se cierra, riesgos abiertos, acuerdos…" onChange={e => setComment(e.target.value)} />
        </label>
        <div className="tp5-field"><span>Pendientes · {br.notRun + br.failed + br.blocked} de {br.notRun + br.failed + br.blocked + br.passed}</span>
          <select className="tp5-select" aria-label="Ciclo al que pasan los pendientes" value={targetId} onChange={e => setTargetId(e.target.value)}>
            <option value="">No traspasar (quedan pendientes en este ciclo)</option>
            {targets.map(c => <option key={c.id} value={c.id}>Pasar a «{c.summary || c.key}»{String(c.planId) === String(cycle.planId) ? ' · mismo plan' : ''}</option>)}
          </select>
          <span className="tp5-cfgchecks">
            {opt('notRun', br.notRun, 'Sin ejecutar o en curso')}
            {opt('failed', br.failed, 'Fallidos (re-probar)')}
            {opt('blocked', br.blocked, 'Bloqueados')}
          </span>
          {!targets.length && <small>No hay otro ciclo abierto. Crea uno con «Nuevo ciclo» si quieres traspasar los pendientes.</small>}
          {target && <small>Se agregarán {cases.length} caso{cases.length === 1 ? '' : 's'} a «{target.summary || target.key}» como «Sin ejecutar». Los que ya estén ahí no se duplican.</small>}
        </div>
        <div className="tp5-modal__actions">
          <button type="button" className="tp5-btn tp5-btn--secondary" disabled={busy} onClick={onCancel}>Cancelar</button>
          <button type="button" className="tp5-btn tp5-btn--primary" disabled={busy || needsWho}
            title={needsWho ? 'Indica quién decidió no liberar' : ''}
            onClick={async () => { setBusy(true); const ok = await onConfirm({ reason, comment, decidedBy, target, cases }); if (!ok) setBusy(false); }}>
            {busy ? 'Cerrando…' : (target && cases.length ? `Cerrar y pasar ${cases.length} caso${cases.length === 1 ? '' : 's'}` : 'Cerrar ciclo')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Lozenge of a closed cycle ("CERRADO · POR TIEMPO"). */
const ClosureLoz = ({ cycle }) => {
  const c = closureOf(cycle);
  if (!c) return null;
  const r = CLOSURE_REASONS[c.reason];
  return <span className={`tp5-loz tp5-loz--${r.tone}`} title={r.label}>CERRADO · {r.short}</span>;
};

export default function PlanningView5({ ctx, d }) {
  // v8.21.0: left panel hidden or shown (one choice for every module).
  const [sideHidden] = useSidePanelHidden();
  const {
    addNotification, availableEnvironments, calcScheduleDays, cycleScheduleForm, folderPaths, findTc,
    getExecVal, handleCreateIssue, openRenameDialog, handleCycleSelect, handleLinkCycleToPlan, handleUnlinkCycleFromPlan,
    handleDeleteCycle, canDeleteIssues, handleRemoveManyFromCycle, handleRemoveTestFromCycle, handleSaveCycleSchedule, handleSavePlanSchedule,
    isAddingAll, addingProgress, isAdmin, planScheduleForm, planningFolder, planningPriority, planningExecutionType,
    projectConfig, selectedCycle, selectedPlanId, selectedProjectId, selectedTestsForCycle, setActiveTab,
    setCycleScheduleForm, setPlanScheduleForm, setPlanningExecutionType, setPlanningFolder, setPlanningPriority,
    setSelectedPlanId, setSelectedTestsForCycle, setProjectConfig, showConfirm, testCycles, testPlans,
    handleResyncCycle, resyncRunning, resyncProgress, resyncResult, resyncCycleId, snapshotFieldMap
  } = ctx;
  const { deduplicatedCycleTests, availableFilteredTestCases, validSelectedTests, addCasesToSelectedCycle, currentPlan,
    cyclesInCurrentPlan, availableUnlinkedCycles, handleExportCyclePlanCsv, syncWithRelease, closeCycleWithCarryOver, reopenCycle } = d;
  // v4.50.0: "Cerrar ciclo" dialog; `closing` holds the preset ({ reason, targetId }) or null.
  const [closing, setClosing] = useState(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [dropOver, setDropOver] = useState(false); // v5.6.0: cases dragged over "En el ciclo"
  // v5.6.0: the tree replaces the folder filter, so a folder chosen in the classic view must not
  // hide cases here.
  useEffect(() => { if (addOpen && planningFolder) setPlanningFolder(''); }, [addOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const [cfgOpen, setCfgOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [cal, setCal] = useState(null); // null | 'plan' | 'cycle'
  const [calSnapshot, setCalSnapshot] = useState(null);
  const [availSearch, setAvailSearch] = useState('');
  const [cycleSearch, setCycleSearch] = useState('');
  // v8.22.0: the same filters as Ejecución for "En el ciclo" — status, tester and folder — and
  // rows per page (25 / 50 / 100 / Todos, shared with Ejecución).
  const [cycStatus, setCycStatus] = useState('ALL');
  const [cycTester, setCycTester] = useState('ALL');
  const [cycFolder, setCycFolder] = useState('');
  const [cycPage, setCycPage] = useState(1);
  const [cycSize, setCycSize] = useState(() => readPageSize());
  // v8.23.0: "Agrupar por carpeta" / "Sin agrupar", as in Ejecución. Same browser preference as
  // Ejecución (one choice for both lists), and which folder groups are closed.
  const [groupMode, setGroupMode] = useState(() => { try { return localStorage.getItem('tp5_exec_group') === 'none' ? 'none' : 'folder'; } catch (_) { return 'folder'; } });
  const changeGroupMode = (m) => { setGroupMode(m); try { localStorage.setItem('tp5_exec_group', m); } catch (_) { /* private window */ } };
  const [closedGroups, setClosedGroups] = useState({});
  const deferredAvailSearch = useDeferredValue(availSearch);
  const deferredCycleSearch = useDeferredValue(cycleSearch);
  // Another cycle starts without a search, so none of its cases is hidden by surprise.
  useEffect(() => { setCycleSearch(''); setAvailSearch(''); }, [selectedCycle?.id]);
  const [downtime, setDowntime] = useState([]);
  const [savingPref, setSavingPref] = useState(false);

  // Environment downtime of the project, once per cycle (for the availability indicator).
  useEffect(() => {
    if (!selectedProjectId || !selectedCycle?.id) return undefined;
    let cancelled = false;
    invoke('getEnvDowntime', { projectId: selectedProjectId })
      .then(res => { if (!cancelled) setDowntime(Array.isArray(res?.events) ? res.events : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [selectedProjectId, selectedCycle?.id]);

  const schedule = useMemo(() => ({ ...(selectedCycle?.schedule || {}), ...cycleScheduleForm }), [selectedCycle?.schedule, cycleScheduleForm]);
  const health = useMemo(
    () => computeCycleHealth({ tests: deduplicatedCycleTests, schedule, planSchedule: planScheduleForm, downtime, environments: availableEnvironments }),
    [deduplicatedCycleTests, schedule, planScheduleForm, downtime, availableEnvironments]
  );
  const hidden = projectConfig?.uiPrefs?.planningHealthHidden || [];
  const visibleTiles = health.indicators.filter(i => !hidden.includes(i.id));
  const light = health.figures.semaforo;

  const toggleTile = async (id) => {
    if (!isAdmin) return;
    const next = hidden.includes(id) ? hidden.filter(x => x !== id) : [...hidden, id];
    setSavingPref(true);
    try {
      const res = await invoke('setProjectUiPref', { projectId: selectedProjectId, key: 'planningHealthHidden', value: next });
      setProjectConfig(prev => ({ ...(prev || {}), uiPrefs: res?.uiPrefs || { ...(prev?.uiPrefs || {}), planningHealthHidden: next } }));
    } catch (err) {
      addNotification({ type: 'error', title: 'No se pudo guardar', description: err?.message || 'Intenta de nuevo.' });
    } finally {
      setSavingPref(false);
    }
  };

  const cycleDays = calcScheduleDays(cycleScheduleForm.startDate, cycleScheduleForm.endDate, cycleScheduleForm.excludeWeekends, cycleScheduleForm.holidays);
  const cycleHolidays = Array.isArray(cycleScheduleForm.holidays) ? cycleScheduleForm.holidays : [];

  // Plan totals for the plan preview: cases and results of every cycle in the plan.
  const planTotals = useMemo(() => (cyclesInCurrentPlan || []).reduce((a, c) => {
    const m = c.executionMeta || {};
    a.total += Number(m.total ?? c.testCount ?? 0) || 0;
    a.executed += (Number(m.passed) || 0) + (Number(m.failed) || 0) + (Number(m.blocked) || 0);
    a.failed += Number(m.failed) || 0;
    return a;
  }, { total: 0, executed: 0, failed: 0 }), [cyclesInCurrentPlan]);

  const planPv = schedulePreview({ ...planScheduleForm, ...planTotals, scope: 'plan', freezeDate: planScheduleForm.codeFreezeDate, goLiveDate: planScheduleForm.goLiveDate });
  const cyclePv = schedulePreview({ ...cycleScheduleForm, total: health.figures.total, executed: health.figures.executed, failed: health.figures.failed, semaforo: cycleScheduleForm.semaforo, scope: 'ciclo' });

  const openCal = (tab) => { setCalSnapshot({ plan: planScheduleForm, cycle: cycleScheduleForm }); setCal(tab); };
  const cancelCal = () => {
    if (calSnapshot) { setPlanScheduleForm(calSnapshot.plan); setCycleScheduleForm(calSnapshot.cycle); }
    setCal(null);
  };
  // v8.11.1: "Guardar" saves BOTH tabs (Plan and Ciclo) when they changed. Before, it saved only
  // the tab on screen: choosing the cycle's environment in "2 · Ciclo" and pressing Guardar from
  // "1 · Plan" lost it — Planeación kept showing it (unsaved form) while Ejecución read the saved
  // value (QA). A tab that did not change is not written again (no extra Jira calls).
  const saveCal = async () => {
    const changed = (a, b) => JSON.stringify(a || {}) !== JSON.stringify(b || {});
    const planChanged = !calSnapshot || changed(calSnapshot.plan, planScheduleForm);
    const cycleChanged = !calSnapshot || changed(calSnapshot.cycle, cycleScheduleForm);
    if (currentPlan && (planChanged || (cal === 'plan' && !cycleChanged))) await handleSavePlanSchedule();
    if (selectedCycle && (cycleChanged || (cal === 'cycle' && !planChanged))) await handleSaveCycleSchedule();
    setCal(null);
  };

  // v8.1.0: search by name or key in both lists, with the same rule as Ejecución (every word, in
  // any order, without accents). The lists use the deferred text, so typing stays fluid in
  // projects with thousands of cases. Everything is already in memory: no Jira calls.
  const availTerms = useMemo(() => searchTerms(deferredAvailSearch), [deferredAvailSearch]);
  const available = useMemo(
    () => (availTerms.length ? availableFilteredTestCases.filter(tc => matchesCaseSearch(tc, availTerms)) : availableFilteredTestCases),
    [availableFilteredTestCases, availTerms]
  );
  const cycleTerms = useMemo(() => searchTerms(deferredCycleSearch), [deferredCycleSearch]);
  // Only the key and name shown in the row: the key of the Test Run is not on screen here, and a
  // case found by it could be removed by surprise with "Quitar filtrados".
  const searchedCycleTests = cycleTerms.length
    ? deduplicatedCycleTests.filter(t => {
      const tc = findTc(t.testCaseId || t.id) || {};
      return matchesCaseSearch({ key: t.testCaseKey || t.key || tc.key, summary: t.summary || tc.summary }, cycleTerms);
    })
    : deduplicatedCycleTests;
  // Status, tester and folder use the same rules as Ejecución (ctx.matchesTester / matchesFolder).
  const cycleFilterOn = Boolean(cycleTerms.length || cycStatus !== 'ALL' || cycTester !== 'ALL' || cycFolder);
  const shownCycleTests = useMemo(() => searchedCycleTests.filter(t =>
    (cycStatus === 'ALL' || normalizeUiStatus(t.status) === cycStatus)
    && (!ctx.matchesTester || ctx.matchesTester(t, cycTester))
    && (!ctx.matchesFolder || ctx.matchesFolder(t, cycFolder))
  ), [searchedCycleTests, cycStatus, cycTester, cycFolder, ctx.matchesTester, ctx.matchesFolder]);
  const cycCounts = useMemo(() => {
    const c = { ALL: deduplicatedCycleTests.length, Passed: 0, Failed: 0, Blocked: 0, 'Not Run': 0 };
    deduplicatedCycleTests.forEach(t => { const st = normalizeUiStatus(t.status); c[st] = (c[st] || 0) + 1; });
    return c;
  }, [deduplicatedCycleTests]);
  const cycTesterOptions = useMemo(() => {
    const m = new Map();
    if (ctx._uid && ctx._uname) deduplicatedCycleTests.forEach(t => [t.assignee, t.executedBy].forEach(u => {
      const id = ctx._uid(u); const name = ctx._uname(u);
      if (id && name && !m.has(id)) m.set(id, name);
    }));
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }, [deduplicatedCycleTests, ctx._uid, ctx._uname]);
  const cycPaged = pageOf(shownCycleTests, cycPage, cycSize);
  const setCycFilter = (fn) => (v) => { fn(v); setCycPage(1); };
  const selSet = new Set((selectedTestsForCycle || []).map(String));
  const folderName = (id) => (folderPaths.find(f => f.id === id)?.name || 'Sin carpeta');
  const priorities = useMemo(() => [...new Set((ctx.testCases || []).map(tc => tc.rawFields?.priority?.name).filter(Boolean))], [ctx.testCases]);

  // ── Left column ──
  const renderAside = () => (
    <>
    <aside className="tp5-plan__aside" aria-label="Planes y ciclos" style={sideHidden ? { display: 'none' } : undefined}>
      <div className="tp5-folders__head">
        <span className="tp5-eyebrow">Plan de pruebas</span>
        <button type="button" className="tp5-iconbtn" aria-label="Renombrar plan" disabled={!currentPlan} onClick={() => openRenameDialog('plan', currentPlan)}>✎</button>
      </div>
      <label className="tp5-field-label">Plan activo
        <select className="tp5-select" value={selectedPlanId || ''} onChange={e => setSelectedPlanId(e.target.value)}>
          <option value="">Todos los ciclos</option>
          {testPlans.map(p => <option key={p.id} value={p.id}>{p.summary || p.key}</option>)}
        </select>
      </label>
      <span className="tp5-eyebrow">Ciclos · {cyclesInCurrentPlan.length}</span>
      <div className="tp5-cyclelist">
        {cyclesInCurrentPlan.map(c => {
          const on = selectedCycle && String(selectedCycle.id) === String(c.id);
          return (
            <button key={c.id} type="button" className={`tp5-cyclecard${on ? ' is-on' : ''}`} onClick={() => handleCycleSelect(c)}>
              <span className="tp5-strong">{c.summary || c.key}</span>
              <span className="tp5-cyclecard__meta"><span>{c.testCount || 0} casos</span><span>{range(c.schedule?.startDate, c.schedule?.endDate)}</span></span>
              {isCycleClosed(c) && <ClosureLoz cycle={c} />}
            </button>
          );
        })}
        {cyclesInCurrentPlan.length === 0 && <span className="tp5-subtle tp5-small">Este plan aún no tiene ciclos.</span>}
      </div>
      <button type="button" className="tp5-btn tp5-btn--primary tp5-btn--block" onClick={() => handleCreateIssue('cycle')}>Nuevo ciclo</button>
      <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--block" onClick={() => handleCreateIssue('plan')}>Nuevo plan</button>
      {selectedPlanId && (linkOpen ? (
        <select className="tp5-select" autoFocus aria-label="Ciclo existente a agregar" value="" onChange={e => { if (e.target.value) { handleLinkCycleToPlan(e.target.value, selectedPlanId); setLinkOpen(false); } }} onBlur={() => setLinkOpen(false)}>
          <option value="">{availableUnlinkedCycles.length ? 'Elige un ciclo sin plan…' : 'No hay ciclos sin plan'}</option>
          {availableUnlinkedCycles.map(c => <option key={c.id} value={c.id}>{c.summary || c.key}</option>)}
        </select>
      ) : (
        <button type="button" className="tp5-link tp5-center" onClick={() => setLinkOpen(true)}>Agregar un ciclo existente al plan</button>
      ))}
    </aside>
    <SidePanelToggle label="planes y ciclos" />
  </>
  );

  if (!selectedCycle) {
    return (
      <div className="tp5-plan">
        {renderAside()}
        <section className="tp5-plan__main">
          <div className="tp5-card tp5-empty" style={{ padding: 24 }}>
            <strong>Elige un ciclo</strong>
            <span>Selecciona un ciclo a la izquierda para ver su calendario, su salud y sus casos, o crea uno nuevo.</span>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="tp5-plan">
      {renderAside()}
      <section className="tp5-plan__main" aria-label="Ciclo">
        <header className="tp5-plan__head">
          <div>
            <span className="tp5-eyebrow">Ciclo</span>
            <h1 className="tp5-pagehead__title">{selectedCycle.summary || selectedCycle.name} <button type="button" className="tp5-inline-edit" aria-label="Renombrar ciclo" onClick={() => openRenameDialog('cycle', selectedCycle)}>✎</button></h1>
          </div>
          <div className="tp5-pagehead__actions">
            <button type="button" className="tp5-btn tp5-btn--secondary" onClick={() => router.open(`/browse/${selectedCycle.key}`).catch(() => {})}>Abrir en Jira</button>
            <span className="tp5-menu">
              <button type="button" className="tp5-btn tp5-btn--secondary" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(o => !o)}>
                Más acciones <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
              </button>
              {menuOpen && (
                <div className="tp5-menu__panel" role="menu" onMouseLeave={() => setMenuOpen(false)}>
                  <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => { setMenuOpen(false); syncWithRelease(); }}>Sincronizar con release</button>
                  <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => { setMenuOpen(false); handleExportCyclePlanCsv(); }}>Exportar plan</button>
                  {/* v4.51.0: moved here from Configuración (it is an action on THIS cycle). */}
                  {isAdmin && handleResyncCycle && <button type="button" role="menuitem" className="tp5-menu__item" disabled={resyncRunning} title="Copia a los Test Runs de este ciclo los cambios hechos después en sus casos" onClick={() => { setMenuOpen(false); handleResyncCycle(selectedCycle); }}>Actualizar ejecuciones desde los casos</button>}
                  {closeCycleWithCarryOver && (isCycleClosed(selectedCycle)
                    ? <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => { setMenuOpen(false); reopenCycle(selectedCycle); }}>Reabrir ciclo</button>
                    : <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => { setMenuOpen(false); setClosing({ reason: 'completed' }); }}>Cerrar ciclo…</button>)}
                  {selectedPlanId && <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => { setMenuOpen(false); handleUnlinkCycleFromPlan(selectedCycle.id); }}>Quitar ciclo del plan</button>}
                  {/* v8.0.1: only offered with Jira's "Delete issues" permission (the backend checks it too). */}
                  {canDeleteIssues && <button type="button" role="menuitem" className="tp5-menu__item is-danger" onClick={() => { setMenuOpen(false); handleDeleteCycle(selectedCycle.id); }}>Eliminar ciclo</button>}
                </div>
              )}
            </span>
            <button type="button" className="tp5-btn tp5-btn--primary" onClick={() => setActiveTab('execution')}>Ir a ejecutar</button>
          </div>
        </header>

        {(() => {
          // v4.50.0: closed banner, or the suggestions to close (overdue / newer cycle in the plan).
          const cl = closureOf(selectedCycle);
          if (cl) {
            const r = CLOSURE_REASONS[cl.reason];
            const cont = cl.continuedInId ? testCycles.find(c => String(c.id) === String(cl.continuedInId)) : null;
            const when = cl.closedAt ? new Date(cl.closedAt).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
            return (
              <div className={`tp5-closebar tp5-closebar--${r.tone}`} role="status">
                <ClosureLoz cycle={selectedCycle} />
                <span><strong>{r.label}</strong>{when ? ` el ${when}` : ''}{cl.decidedBy ? ` · decidió ${cl.decidedBy}` : ''}{cl.carried ? ` · ${cl.carried} pendiente${cl.carried === 1 ? '' : 's'} pasaron a ` : ''}{cl.carried && (cont ? <button type="button" className="tp5-link" onClick={() => handleCycleSelect(cont)}>{cont.summary || cont.key}</button> : (cl.continuedInKey || 'otro ciclo'))}{cl.comment ? <><br /><span className="tp5-subtle-2">{cl.comment}</span></> : null}</span>
                <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" style={{ marginLeft: 'auto' }} onClick={() => reopenCycle(selectedCycle)}>Reabrir</button>
              </div>
            );
          }
          const sug = closureSuggestion(selectedCycle, testCycles);
          // A newer cycle has an OLDER open one with pending work: point there.
          const older = testCycles.find(c => String(c.id) !== String(selectedCycle.id) && closureSuggestion(c, testCycles).newer && String(closureSuggestion(c, testCycles).newer.id) === String(selectedCycle.id));
          if (sug.newer) {
            return (
              <div className="tp5-closebar tp5-closebar--warning" role="status">
                <span aria-hidden="true">⚠</span>
                <span>Hay un ciclo más reciente en este plan: <strong>{sug.newer.summary || sug.newer.key}</strong>. Este aún tiene <strong>{sug.pending} pendiente{sug.pending === 1 ? '' : 's'}</strong>. ¿Lo cierras por tiempo y pasas sus pendientes al nuevo?</span>
                <button type="button" className="tp5-btn tp5-btn--primary tp5-btn--sm" style={{ marginLeft: 'auto' }} onClick={() => setClosing({ reason: 'timeout', targetId: sug.newer.id })}>Cerrar y traspasar…</button>
              </div>
            );
          }
          if (sug.overdue) {
            return (
              <div className="tp5-closebar tp5-closebar--warning" role="status">
                <span aria-hidden="true">⚠</span>
                <span>Este ciclo <strong>venció</strong> con <strong>{sug.pending} pendiente{sug.pending === 1 ? '' : 's'}</strong>. Si ya no se va a ejecutar, ciérralo con su motivo; puedes pasar los pendientes a otro ciclo.</span>
                <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" style={{ marginLeft: 'auto' }} onClick={() => setClosing({ reason: 'timeout' })}>Cerrar ciclo…</button>
              </div>
            );
          }
          if (older) {
            const p = closureSuggestion(older, testCycles).pending;
            return (
              <div className="tp5-closebar tp5-closebar--info" role="status">
                <span aria-hidden="true">ℹ</span>
                <span>El ciclo anterior <strong>{older.summary || older.key}</strong> sigue abierto con <strong>{p} pendiente{p === 1 ? '' : 's'}</strong>. Puedes cerrarlo y pasar sus pendientes a este ciclo.</span>
                <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" style={{ marginLeft: 'auto' }} onClick={() => handleCycleSelect(older)}>Ir al ciclo anterior</button>
              </div>
            );
          }
          return null;
        })()}

        {/* v4.51.0: progress / result of "Actualizar ejecuciones desde los casos" for this cycle. */}
        {String(resyncCycleId || '') === String(selectedCycle.id) && (resyncRunning || resyncResult) && (
          <div className={`tp5-closebar tp5-closebar--${resyncRunning ? 'info' : (resyncResult?.failed?.length ? 'warning' : 'success')}`} role="status">
            <span aria-hidden="true">↻</span>
            <span>
              {resyncRunning
                ? <>Actualizando ejecuciones desde los casos… <strong>{resyncProgress.done} de {resyncProgress.total || '…'}</strong></>
                : <><strong>{resyncResult.ok} ejecuciones actualizadas</strong>{resyncResult.failed.length ? ` · ${resyncResult.failed.length} con error (${resyncResult.failed.slice(0, 3).map(f => f.testRunKey || f.testRunId).join(', ')}${resyncResult.failed.length > 3 ? '…' : ''})` : ''}{resyncResult.withoutRun ? ` · ${resyncResult.withoutRun} casos sin Test Run` : ''}. Estados, evidencias e iteraciones no cambiaron.</>}
              {snapshotFieldMap && !resyncRunning && <><br /><span className="tp5-subtle tp5-small">Campos copiados: {[['precondition', 'Precondiciones'], ['steps', 'Pasos'], ['expected', 'Resultado esperado']].filter(([k]) => (snapshotFieldMap[k] || []).length).map(([, l]) => l).join(', ') || 'descripción del caso'}.</span></>}
            </span>
          </div>
        )}

        {closing && (
          <CloseCycleModal cycle={selectedCycle} tests={deduplicatedCycleTests} cycles={testCycles} preset={closing} findTc={findTc}
            onCancel={() => setClosing(null)}
            onConfirm={async (opts) => { const ok = await closeCycleWithCarryOver(selectedCycle, opts); if (ok) setClosing(null); return ok; }} />
        )}

        <section className="tp5-card tp5-strip" aria-label="Calendario y ambiente">
          <div><span>Fechas</span><strong>{range(cycleScheduleForm.startDate, cycleScheduleForm.endDate, true)}</strong></div>
          <div><span>Días hábiles</span><strong>{cycleDays.businessDays} · {cycleScheduleForm.excludeWeekends !== false ? 'sin fines de semana' : 'con fines de semana'}</strong></div>
          <div><span>Ambiente</span><strong>{cycleScheduleForm.environment || 'Sin definir'}</strong></div>
          <div><span>Días festivos</span><strong>{cycleHolidays.length}{cycleHolidays.length ? ` · ${cycleHolidays.map(h => holidayLabel(h).split(' · ')[0]).join(', ')}` : ''}</strong></div>
          <div><span>Salud del ciclo</span><span className={`tp5-loz tp5-loz--${LIGHT_TONE[light.key]}`}>{light.label}</span></div>
          <button type="button" className="tp5-btn tp5-btn--secondary tp5-strip__btn" onClick={() => openCal('plan')}>Calendario y metas</button>
        </section>

        <section className="tp5-healthsec" aria-label="Salud del ciclo">
          <div className="tp5-section__head">
            <h2 className="tp5-h2">Salud del ciclo</h2>
            <span className="tp5-subtle tp5-small">{visibleTiles.length} de {health.indicators.length} indicadores visibles</span>
            <span className="tp5-menu" style={{ marginLeft: 'auto' }}>
              <button type="button" className="tp5-chip" aria-expanded={cfgOpen} onClick={() => setCfgOpen(o => !o)}>Personalizar</button>
              {cfgOpen && (
                <div className="tp5-menu__panel tp5-cfg" role="group" aria-label="Indicadores visibles" onMouseLeave={() => setCfgOpen(false)}>
                  <span className="tp5-subtle tp5-small">{isAdmin ? 'Se guarda para todo el proyecto (solo administradores)' : 'Solo los administradores del proyecto pueden cambiarlo'}</span>
                  {health.indicators.map(t => (
                    <label key={t.id} className="tp5-radio"><input type="checkbox" checked={!hidden.includes(t.id)} disabled={!isAdmin || savingPref} onChange={() => toggleTile(t.id)} /> {t.label}</label>
                  ))}
                </div>
              )}
            </span>
          </div>
          <div className="tp5-tiles">
            {visibleTiles.map(t => (
              <div key={t.id} className={`tp5-card tp5-tile5 tp5-tile5--${t.tone}`}>
                <span className="tp5-kpi__label">{t.label}</span>
                <span className="tp5-tile5__value">{t.value}</span>
                <span className="tp5-kpi__detail">{t.detail}</span>
              </div>
            ))}
          </div>
        </section>

        <div className={`tp5-plan__cases${addOpen ? ' is-split' : ''}`}>
          {/* v5.6.0: drop zone. Cases or folders dragged from the tree are added to the cycle. */}
          <section className={`tp5-card tp5-cases${dropOver ? ' is-drop' : ''}`} aria-label="Casos en el ciclo"
            onDragOver={(e) => { if (!addOpen || isAddingAll || !selectedCycle) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (!dropOver) setDropOver(true); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDropOver(false); }}
            onDrop={(e) => {
              e.preventDefault(); setDropOver(false);
              const ids = new Set(getDragCases(e));
              // Not `available`: a dragged selection may include cases the current search hides.
              const list = availableFilteredTestCases.filter(tc => ids.has(String(tc.id)));
              if (list.length === 0) return;
              setSelectedTestsForCycle(prev => (prev || []).filter(id => !ids.has(String(id))));
              addCasesToSelectedCycle(list);
            }}>
            {dropOver && <div className="tp5-dropzone" aria-hidden="true">Suelta aquí para agregar al ciclo</div>}
            <div className="tp5-cases__head">
              <h2 className="tp5-h2">En el ciclo · {cycleFilterOn ? `${shownCycleTests.length} de ` : ''}{deduplicatedCycleTests.length}</h2>
              {/* With a search, only the cases found are removed: never one that is not on screen. */}
              {shownCycleTests.length > 0 && (
                <button type="button" className="tp5-chip tp5-chip--danger" disabled={cycleSearch !== deferredCycleSearch} onClick={() => {
                  const ids = shownCycleTests.map(t => t.id);
                  if (cycleFilterOn) showConfirm('Quitar los casos filtrados', `¿Quitar del ciclo ${ids.length === 1 ? 'el caso que coincide' : `los ${ids.length} casos que coinciden`} con los filtros?`, () => handleRemoveManyFromCycle(ids), { danger: true, confirmLabel: 'Quitar filtrados' });
                  else showConfirm('Quitar todos los casos', `¿Quitar los ${ids.length} casos del ciclo?`, () => handleRemoveManyFromCycle(ids), { danger: true, confirmLabel: 'Quitar todos' });
                }}>{cycleFilterOn ? 'Quitar filtrados' : 'Quitar todos'}</button>
              )}
              <button type="button" className="tp5-btn tp5-btn--primary" aria-expanded={addOpen} onClick={() => setAddOpen(o => !o)}>+ Agregar casos</button>
            </div>
            {deduplicatedCycleTests.length > 0 && (
              <>
                <div className="tp5-pills" role="group" aria-label="Filtrar por estado" style={{ padding: '0 16px 10px' }}>
                  {[['ALL', 'Todos'], ['Passed', 'Passed'], ['Failed', 'Failed'], ['Blocked', 'Blocked'], ['Not Run', 'Sin ejecutar']].map(([id, label]) => (
                    <button key={id} type="button" className={`tp5-pill--${id === 'ALL' ? 'all' : STATUS_TONE[id]}${cycStatus === id ? ' is-on' : ''}`} aria-pressed={cycStatus === id}
                      onClick={() => setCycFilter(setCycStatus)(id)}>
                      {id !== 'ALL' && <span className="tp5-pill__dot" aria-hidden="true" />}{label}<span className="tp5-pill__n">{cycCounts[id] || 0}</span>
                    </button>
                  ))}
                </div>
                <div className="tp5-toolbar" style={{ padding: '0 16px 12px' }}>
                  <CaseSearchBox value={cycleSearch} onChange={setCycFilter(setCycleSearch)} label="Buscar caso en el ciclo por nombre o clave" />
                  <select className="tp5-select" aria-label="Tester" value={cycTester} onChange={e => setCycFilter(setCycTester)(e.target.value)}>
                    <option value="ALL">Todos los testers</option>
                    {ctx.myAccountId && <option value="MINE">Mis asignaciones</option>}
                    <option value="UNASSIGNED">Sin asignar</option>
                    {cycTesterOptions.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  <select className="tp5-select" aria-label="Carpeta" value={cycFolder} onChange={e => setCycFilter(setCycFolder)(e.target.value)}>
                    <option value="">Todas las carpetas</option>
                    <option value="__ROOT__">Sin carpeta</option>
                    {folderPaths.map(f => <option key={f.id} value={f.id}>{f.path}</option>)}
                  </select>
                  <span role="group" aria-label="Agrupar" className="tp5-seg" style={{ marginLeft: 'auto' }}>
                    <button type="button" className={groupMode === 'folder' ? 'is-on' : undefined} aria-pressed={groupMode === 'folder'} onClick={() => changeGroupMode('folder')}>Agrupar por carpeta</button>
                    <button type="button" className={groupMode === 'none' ? 'is-on' : undefined} aria-pressed={groupMode === 'none'} onClick={() => changeGroupMode('none')}>Sin agrupar</button>
                  </span>
                </div>
              </>
            )}
            <div className="tp5-table-wrap">
              <table className="tp5-table" style={{ minWidth: 0 }}>
                <thead><tr><th>Caso</th><th>Carpeta</th><th>Estado</th><th><span className="tp5-sr-only">Quitar</span></th></tr></thead>
                <tbody>
                  {(() => {
                    const row = (t) => {
                    const tc = findTc(t.testCaseId || t.id) || {};
                    const st = normalizeUiStatus(t.status);
                    return (
                      <tr key={t.id}>
                        <td><span className="tp5-mono tp5-key">{t.testCaseKey || t.key || tc.key}</span><br />{t.summary || tc.summary}</td>
                        <td className="tp5-subtle-2">{folderName(t.folderId ?? tc.folderId)}</td>
                        <td><span className={`tp5-loz tp5-loz--${STATUS_TONE[st]}`}>{STATUS_LABEL[st]}</span></td>
                        <td style={{ textAlign: 'right' }}><button type="button" className="tp5-xbtn" aria-label={`Quitar ${t.testCaseKey || t.key} del ciclo`} onClick={() => handleRemoveTestFromCycle(t.id)}>✕</button></td>
                      </tr>
                    );
                    };
                    if (groupMode !== 'folder') return cycPaged.rows.map(row);
                    // Folder of a run: its own folderId, else the folder of its test case (as Ejecución).
                    const pathOf = new Map(folderPaths.map(f => [String(f.id), f.path]));
                    const groups = new Map();
                    cycPaged.rows.forEach(t => {
                      const tc = findTc(t.testCaseId || t.id) || {};
                      const fid = String(t.folderId ?? tc.folderId ?? '');
                      const id = fid && pathOf.has(fid) ? fid : '__ROOT__';
                      if (!groups.has(id)) groups.set(id, { id, name: id === '__ROOT__' ? 'Sin carpeta' : pathOf.get(id), items: [] });
                      groups.get(id).items.push(t);
                    });
                    const ordered = [...groups.values()].sort((x, y) => (x.id === '__ROOT__') - (y.id === '__ROOT__') || x.name.localeCompare(y.name, 'es'));
                    return ordered.map(g => {
                      const closed = Boolean(closedGroups[g.id]);
                      const done = g.items.filter(t => ['Passed', 'Failed', 'Blocked'].includes(normalizeUiStatus(t.status))).length;
                      return (
                        <React.Fragment key={g.id}>
                          <tr className="tp5-grouprow">
                            <td colSpan={4}>
                              <button type="button" aria-expanded={!closed} onClick={() => setClosedGroups(prev => ({ ...prev, [g.id]: !prev[g.id] }))}>
                                <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" style={{ transform: closed ? 'none' : 'rotate(90deg)' }}><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
                                <span className="tp5-ellipsis" title={g.name}>{g.name}</span>
                                <span className="tp5-subtle tp5-small" style={{ marginLeft: 'auto' }}>{g.items.length} caso{g.items.length === 1 ? '' : 's'} · {done} ejecutado{done === 1 ? '' : 's'}</span>
                              </button>
                            </td>
                          </tr>
                          {!closed && g.items.map(row)}
                        </React.Fragment>
                      );
                    });
                  })()}
                  {deduplicatedCycleTests.length === 0 && <tr><td colSpan={4} className="tp5-subtle">El ciclo aún no tiene casos. Usa «Agregar casos».</td></tr>}
                  {deduplicatedCycleTests.length > 0 && shownCycleTests.length === 0 && <tr><td colSpan={4} className="tp5-subtle">Ningún caso del ciclo coincide con los filtros.</td></tr>}
                </tbody>
              </table>
            </div>
            {shownCycleTests.length > 25 && (
              <div style={{ padding: '10px 16px' }}>
                <PageSizePager total={shownCycleTests.length} page={cycPaged.page} size={cycSize} onPage={setCycPage}
                  onSize={(v) => { savePageSize(v); setCycSize(v); setCycPage(1); }} />
              </div>
            )}
          </section>

          {addOpen && (
            <section className="tp5-card tp5-cases" aria-label="Agregar casos">
              <div className="tp5-cases__head">
                <h2 className="tp5-h2">Agregar casos</h2>
                <span className="tp5-subtle tp5-small">Disponibles · {available.length.toLocaleString('es-MX')}</span>
                <button type="button" className="tp5-iconbtn" style={{ marginLeft: 'auto' }} aria-label="Cerrar panel" onClick={() => setAddOpen(false)}>✕</button>
              </div>
              {/* Search (v8.1.0), priority and execution type; the folder tree does the rest. */}
              <div className="tp5-toolbar" style={{ padding: '0 16px 12px' }}>
                <CaseSearchBox value={availSearch} onChange={setAvailSearch} label="Buscar caso disponible por nombre o clave" />
                <select className="tp5-select" aria-label="Prioridad" value={planningPriority} onChange={e => setPlanningPriority(e.target.value)}>
                  <option value="">Todas las prioridades</option>
                  {priorities.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
                <select className="tp5-select" aria-label="Tipo de ejecución" value={planningExecutionType} onChange={e => setPlanningExecutionType(e.target.value)}>
                  <option value="">Manual y automatizado</option>
                  <option value="Manual">Manual</option>
                  <option value="Automatizado">Automatizado</option>
                </select>
                {selSet.size > 0 && <button type="button" className="tp5-link" style={{ marginLeft: 'auto' }} onClick={() => setSelectedTestsForCycle([])}>Limpiar selección</button>}
              </div>
              <p className="tp5-subtle tp5-small" style={{ margin: '0 16px 8px' }}>Marca carpetas o casos, o arrástralos a «En el ciclo».</p>
              <div className="tp5-cases__scroll">
                <CaseTreePicker5 folders={ctx.folders || []} cases={available} selectedIds={selSet} getExecVal={getExecVal} searching={availTerms.length > 0}
                  onToggle={(ids, checked) => setSelectedTestsForCycle(prev => {
                    const set = new Set((prev || []).map(String));
                    ids.forEach(id => (checked ? set.add(String(id)) : set.delete(String(id))));
                    return [...set];
                  })} />
              </div>
              <div className="tp5-cases__foot">
                <span className="tp5-small">{isAddingAll ? `Agregando ${addingProgress.current} de ${addingProgress.total}…` : `${validSelectedTests.length} seleccionado${validSelectedTests.length === 1 ? '' : 's'}`}</span>
                <button type="button" className="tp5-chip" disabled={isAddingAll || available.length === 0 || availSearch !== deferredAvailSearch} onClick={() => addCasesToSelectedCycle(available)}>Añadir todos los filtrados</button>
                <button type="button" className="tp5-btn tp5-btn--primary" disabled={isAddingAll || validSelectedTests.length === 0} onClick={() => addCasesToSelectedCycle(validSelectedTests)}>Añadir seleccionados</button>
              </div>
            </section>
          )}
        </div>
      </section>

      {cal && (
        <div className="tp5-drawer-backdrop" onClick={cancelCal}>
          <aside className="tp5-drawer" role="dialog" aria-modal="true" aria-label="Calendario y metas" onClick={e => e.stopPropagation()}>
            <div className="tp5-drawer__head">
              <div>
                <span className="tp5-eyebrow">Calendario y metas</span>
                <h2 className="tp5-drawer__title">{cal === 'plan' ? (currentPlan?.summary || currentPlan?.key || 'Sin plan') : (selectedCycle.summary || selectedCycle.key)}</h2>
              </div>
              <button type="button" className="tp5-iconbtn" aria-label="Cerrar" onClick={cancelCal}>✕</button>
            </div>
            <div className="tp5-drawer__tabs">
              <div role="tablist" className="tp5-tabs" style={{ borderBottom: 0 }}>
                <button type="button" role="tab" aria-selected={cal === 'plan'} className={cal === 'plan' ? 'is-on' : undefined} onClick={() => setCal('plan')} disabled={!currentPlan}>1 · Plan</button>
                <button type="button" role="tab" aria-selected={cal === 'cycle'} className={cal === 'cycle' ? 'is-on' : undefined} onClick={() => setCal('cycle')}>2 · Ciclo</button>
              </div>
              <span className="tp5-subtle tp5-small">El ciclo hereda fechas y festivos del plan</span>
            </div>
            <div className="tp5-drawer__body">
              {cal === 'plan' ? (
                <>
                  <div className="tp5-grid2">
                    <label className="tp5-field"><span>Inicio de pruebas</span><input type="date" value={planScheduleForm.startDate || ''} onChange={e => setPlanScheduleForm(p => ({ ...p, startDate: e.target.value }))} /></label>
                    <label className="tp5-field"><span>Fin de pruebas</span><input type="date" value={planScheduleForm.endDate || ''} onChange={e => setPlanScheduleForm(p => ({ ...p, endDate: e.target.value }))} /></label>
                    <label className="tp5-field"><span>Fecha de liberación (go-live)</span><input type="date" value={planScheduleForm.goLiveDate || ''} onChange={e => setPlanScheduleForm(p => ({ ...p, goLiveDate: e.target.value }))} /><small>Se usa en Inicio y en el criterio de salida.</small></label>
                    <label className="tp5-field"><span>Congelamiento de código</span><input type="date" value={planScheduleForm.codeFreezeDate || ''} onChange={e => setPlanScheduleForm(p => ({ ...p, codeFreezeDate: e.target.value }))} /><small>Después de esta fecha, un bug nuevo pone el plan en riesgo.</small></label>
                  </div>
                  <div className="tp5-field"><span className="tp5-h3">Días festivos del plan</span>
                    <HolidayChips holidays={planScheduleForm.holidays} onChange={(next) => setPlanScheduleForm(p => ({ ...p, holidays: next }))} />
                    <small>Todos los ciclos del plan los heredan, salvo que el ciclo diga lo contrario.</small>
                  </div>
                  <Preview pv={planPv} scope="plan" />
                </>
              ) : (
                <>
                  <div className="tp5-field"><span className="tp5-h3">Fechas del ciclo</span>
                    <div className="tp5-grid2">
                      <label className="tp5-field"><span>Inicio</span><input type="date" value={cycleScheduleForm.startDate || ''} onChange={e => setCycleScheduleForm(p => ({ ...p, startDate: e.target.value }))} /></label>
                      <label className="tp5-field"><span>Fin</span><input type="date" value={cycleScheduleForm.endDate || ''} onChange={e => setCycleScheduleForm(p => ({ ...p, endDate: e.target.value }))} /></label>
                    </div>
                    <label className="tp5-radio"><input type="checkbox" checked={cycleScheduleForm.excludeWeekends !== false} onChange={e => setCycleScheduleForm(p => ({ ...p, excludeWeekends: e.target.checked }))} /> Excluir fines de semana</label>
                    {planScheduleForm.startDate && planScheduleForm.endDate && (
                      <small>Dentro de las fechas del plan ({range(planScheduleForm.startDate, planScheduleForm.endDate)}).{(cycleScheduleForm.startDate && cycleScheduleForm.startDate < planScheduleForm.startDate) || (cycleScheduleForm.endDate && cycleScheduleForm.endDate > planScheduleForm.endDate) ? ' ⚠ El ciclo se sale de las fechas del plan.' : ''}</small>
                    )}
                  </div>
                  <div className="tp5-field"><span className="tp5-h3">Días festivos e inhábiles</span>
                    <label className="tp5-radio"><input type="checkbox" checked={cycleScheduleForm.usePlanHolidays !== false}
                      onChange={e => setCycleScheduleForm(p => ({ ...p, usePlanHolidays: e.target.checked, holidays: e.target.checked ? (planScheduleForm.holidays || []) : p.holidays }))} /> Usar los del plan</label>
                    <HolidayChips holidays={cycleScheduleForm.holidays} inheritedNote={cycleScheduleForm.usePlanHolidays !== false}
                      onChange={cycleScheduleForm.usePlanHolidays !== false ? null : (next) => setCycleScheduleForm(p => ({ ...p, holidays: next }))} />
                    <small>Cuentan como días sin ejecución: no restan holgura.</small>
                  </div>
                  <div className="tp5-grid2">
                    <label className="tp5-field"><span>Ambiente</span>
                      <select value={cycleScheduleForm.environment || ''} onChange={e => setCycleScheduleForm(p => ({ ...p, environment: e.target.value }))}>
                        {/* v8.12.0: "Sin definir" instead of silently showing the first environment, and a saved
                            value that is no longer in the catalog (e.g. "UAT") stays visible until changed. */}
                        <option value="">Sin definir</option>
                        {cycleScheduleForm.environment && !availableEnvironments.some(env => env.name === cycleScheduleForm.environment) && (
                          <option value={cycleScheduleForm.environment}>{cycleScheduleForm.environment} (fuera del catálogo)</option>
                        )}
                        {availableEnvironments.map(env => <option key={env.id} value={env.name}>{env.name}</option>)}
                      </select>
                      {isAdmin && <button type="button" className="tp5-link" style={{ alignSelf: 'flex-start' }} onClick={() => { cancelCal(); setActiveTab('config'); }}>Editar catálogo de ambientes</button>}
                    </label>
                    <div className="tp5-field"><span>Testers asignados</span>
                      <span className="tp5-subtle-2">{[...new Set(deduplicatedCycleTests.map(t => t.assignee?.displayName).filter(Boolean))].join(', ') || 'Sin asignar'}</span>
                      <small>Se toma de «Asignar tester»; sirve para la meta por persona.</small>
                    </div>
                  </div>
                  <div className="tp5-field"><span className="tp5-h3">Semáforo del ciclo</span>
                    {(() => {
                      const s = { ...DEFAULT_SEMAFORO, ...(cycleScheduleForm.semaforo || {}) };
                      const set = (k, v) => setCycleScheduleForm(p => ({ ...p, semaforo: { ...DEFAULT_SEMAFORO, ...(p.semaforo || {}), [k]: Math.max(0, Number(v) || 0) } }));
                      return (
                        <table className="tp5-table tp5-semtable" style={{ minWidth: 0 }}>
                          <thead><tr><th /><th>Holgura (días hábiles)</th><th>Casos fallidos</th></tr></thead>
                          <tbody>
                            <tr><td><span className="tp5-loz tp5-loz--success">A TIEMPO</span></td><td>0 o más</td><td>menos de <input type="number" min="0" max="100" value={s.onTimeFailPct} onChange={e => set('onTimeFailPct', e.target.value)} aria-label="Fallidos máximos a tiempo" /> %</td></tr>
                            <tr><td><span className="tp5-loz tp5-loz--warning">EN RIESGO</span></td><td>hasta <input type="number" min="0" max="30" value={s.riskDays} onChange={e => set('riskDays', e.target.value)} aria-label="Días de atraso en riesgo" /> días de atraso</td><td>menos de <input type="number" min="0" max="100" value={s.riskFailPct} onChange={e => set('riskFailPct', e.target.value)} aria-label="Fallidos máximos en riesgo" /> %</td></tr>
                            <tr><td><span className="tp5-loz tp5-loz--danger">ATRASADO</span></td><td>más atraso</td><td>o más fallidos</td></tr>
                          </tbody>
                        </table>
                      );
                    })()}
                    <small>Holgura = (% ejecutado − % del tiempo transcurrido) × días hábiles del ciclo. Es la misma regla de siempre; aquí solo se vuelve configurable.</small>
                  </div>
                  <Preview pv={cyclePv} scope="ciclo" />
                </>
              )}
            </div>
            <div className="tp5-drawer__foot">
              <span className="tp5-subtle tp5-small">Los cambios recalculan el semáforo en Inicio, Planeación y Ejecución.</span>
              <button type="button" className="tp5-btn tp5-btn--ghost" onClick={cancelCal}>Cancelar</button>
              <button type="button" className="tp5-btn tp5-btn--primary" onClick={saveCal}>Guardar</button>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
