/**
 * @file LifecycleView.jsx
 * @description "Ciclo de vida" tab (v4.17.0). Shows, for each initiative of the project, the five
 * phases of the QA framework and the deliverables produced in each one:
 *
 *   01 Planear   → Plan de QA (link)
 *   02 Diseñar   → Reportes de hallazgos Shift-Left. They are written in Confluence; Test Pulse
 *                  reads the page and shows its totals (findings, open, by impact, maturity).
 *   03 Construir → Stories and test cases of the linked epics (calculated from Jira).
 *   04 Ejecutar  → Executions and bugs of those cases (calculated from Jira).
 *   05 Liberar   → Dictamen Go / No-Go (link)
 *
 * Performance: nothing here runs until the tab is opened. Opening it costs one storage read;
 * Jira is queried only for the initiative that is expanded, and Confluence only when a report is
 * older than 15 minutes or the user presses "Actualizar".
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { router } from '@forge/bridge';
import TestPulseLoader from '../components/TestPulseLoader';
// v4.26.0: Gantt-style timeline of plans, cycles and deliverable milestones.
import LifecycleTimeline, { planColor } from '../components/LifecycleTimeline';
import LifecycleTimeline5 from '../components/LifecycleTimeline5';
import { invoke, invalidateResolverCache, subscribeToMutations } from '../utils/queryClient';
import { designTotals, designState, reportDocumentName } from '../utils/designTotals';

// The five phases, in order. `auto` phases get their figures from Jira.
// Test Pulse 5.0 (v4.43.0): Go / No-Go recommendation in 05 Liberar.
import GoNoGoCard from '../components/GoNoGoCard';
import { summarizeInitiative } from '../utils/initiativeSummary';
import { openArexChat, arexOpenNotice, arexPrompts } from '../utils/arex';
import { backlogGate } from '../utils/arexGate';
// v6.0.0: functionalities of phase 02 (same rules as the server) and the findings report workspace.
import { groupFeatures, featureGate, featureNextStep, DEV_TYPES, DEV_TYPE_IDS, docTypeOf, docClosed } from '../utils/designFeatures';
import ReportWorkspace5 from '../components/ReportWorkspace5';
import DesignDocForm5 from '../components/DesignDocForm5';
import { extractDocText, extractKbText, DOC_FILE_ACCEPT, KB_FILE_ACCEPT } from '../utils/docTextExtract';
import { listPageAttachments, downloadAttachment, pageIdOfUrl, withTimeout } from '../utils/confluenceAttachments';

/** v5.19.1: paperclip icon ("adjunto") drawn with the text colour, used by "Refinar con 📎". */
const PaperclipIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  </svg>
);

const PHASES = [
  { id: 'plan', number: '01', title: 'Planear', subtitle: 'Estrategia', deliverable: 'Plan de QA' },
  { id: 'design', number: '02', title: 'Diseñar', subtitle: 'Shift-Left', deliverable: 'Reportes de hallazgos' },
  { id: 'build', number: '03', title: 'Construir', subtitle: 'Preparación', deliverable: 'Épicas e historias con sus casos de prueba', auto: true },
  { id: 'execute', number: '04', title: 'Ejecutar', subtitle: 'Validación', deliverable: 'Planes de prueba con sus ciclos y avance', auto: true },
  { id: 'release', number: '05', title: 'Liberar', subtitle: 'Certificación', deliverable: 'Dictamen Go / No-Go' }
];

const STATUS_LABELS = { pending: 'Pendiente', in_progress: 'En curso', delivered: 'Entregado' };
const STATUS_CLASS = { pending: 'ads-lozenge-subtle', in_progress: 'ads-lozenge-brand', delivered: 'ads-lozenge-success' };
const DOC_TYPES = ['BRD', 'ERF', 'ERT', 'Functional Spec', 'Historia de Usuario', 'Otro'];
const IMPACT_ORDER = ['Crítico', 'Alto', 'Medio', 'Bajo', 'N/A', 'Sin clasificar'];
const IMPACT_COLOR = { 'Crítico': '#AE2A19', 'Alto': '#C9372C', 'Medio': '#B65C02', 'Bajo': '#216E4E', 'N/A': '#626F86', 'Sin clasificar': '#626F86' };

// A report read from Confluence is considered fresh for 15 minutes.
// v6.1.5: findings reports are read again only after 12 h (or with "Actualizar"), not on every
// visit to Ciclo de vida.
const REPORT_FRESH_MS = 12 * 60 * 60 * 1000;

// Figures of phases 03 and 04 before Jira answers (or when the initiative has no epics).
const EMPTY_RUNS = { total: 0, passed: 0, failed: 0, blocked: 0, notRun: 0, other: 0 };
const EMPTY_PROGRESS = { stories: 0, storiesWithCases: 0, cases: 0, runs: EMPTY_RUNS, bugs: { total: 0, open: 0 }, epics: [], looseStories: [], truncated: false };

// v4.24.0: teams of the findings reports. Who belongs to each team is set in Settings →
// "Editores de Lifecycle"; a report keeps the team chosen when it was added (editable).
const TEAM_LABELS = { dev: 'Dev', qa: 'QA', uat: 'UAT', po: 'PO' };
const TEAM_ORDER = ['po', 'dev', 'qa', 'uat', ''];
// How the reviewed documents of phase 02 are listed.
const GROUP_MODES = [
  // v6.0.0: the functionality is the unit of phase 02 (its documents, its tipo de desarrollo, its epic).
  { id: 'feature', label: 'Funcionalidad' },
  { id: 'team', label: 'Equipo' },
  { id: 'user', label: 'Usuario' },
  { id: 'none', label: 'Sin agrupar' }
];

const emptyPhases = () => Object.fromEntries(PHASES.map(p => [p.id, { deliverables: [] }]));
const deliverablesOf = (initiative, phaseId) => initiative?.phases?.[phaseId]?.deliverables || [];

/**
 * General status of a group of executions (an epic, a Test Plan or a whole phase), v4.22.0.
 * The worst situation wins: failures, then blocks; "Aprobado" only when everything passed.
 *
 * @param {{total: number, passed: number, failed: number, blocked: number}} runs
 * @returns {{label: string, color: string, background: string}}
 */
const executionState = (runs) => {
  const total = runs?.total || 0;
  const executed = (runs?.passed || 0) + (runs?.failed || 0) + (runs?.blocked || 0);
  // v4.29.0: clearer names. "Sin ciclo" = none of its test cases has been added to a cycle (no
  // Test Runs); "En ciclo, sin ejecutar" = there are Test Runs but none has been run yet.
  if (total === 0) return { label: 'Sin ciclo', color: '#44546F', background: '#F1F2F4' };
  if (executed === 0) return { label: 'En ciclo, sin ejecutar', color: '#44546F', background: '#F1F2F4' };
  if (runs.failed > 0) return { label: 'Con fallas', color: '#AE2A19', background: '#FFECEB' };
  if (runs.blocked > 0) return { label: 'Con bloqueos', color: '#974F0C', background: '#FFF7D6' };
  if (runs.passed === total) return { label: 'Aprobado', color: '#216E4E', background: '#DCFFF1' };
  return { label: 'En ejecución', color: '#0055CC', background: '#E9F2FF' };
};

/** Small coloured tag with the general status of a group of executions. */
const StateTag = ({ runs }) => {
  const state = executionState(runs);
  return (
    <span style={{ display: 'inline-block', fontSize: '0.72rem', fontWeight: 700, color: state.color, background: state.background, borderRadius: '3px', padding: '1px 6px', whiteSpace: 'nowrap' }}>
      {state.label}
    </span>
  );
};

/**
 * Sum of the counters of every Test Plan added to phase 04, or null when there are none.
 * Plans that could not be read (`error`) are skipped.
 */
const planTotals = (progress) => {
  const plans = (progress?.plans || []).filter(plan => plan && !plan.error && plan.totals);
  if (plans.length === 0) return null;
  const totals = { total: 0, passed: 0, failed: 0, blocked: 0, notRun: 0, other: 0 };
  for (const plan of plans) for (const field of Object.keys(totals)) totals[field] += plan.totals[field] || 0;
  return totals;
};

/** Adds the executions of several epics / stories, for the status of a group (v4.25.0). */
const sumRuns = (items) => {
  const totals = { total: 0, passed: 0, failed: 0, blocked: 0, notRun: 0, other: 0 };
  for (const item of items) for (const field of Object.keys(totals)) totals[field] += item?.runs?.[field] || 0;
  return totals;
};

/** Status of a phase, derived from its deliverables (or from Jira figures for automatic phases). */
const phaseStatus = (initiative, phase, progress) => {
  if (phase.id === 'build') {
    // Nothing is known until the epics' figures have arrived (they load apart from the plans).
    if (!progress?.epicsLoaded || !progress.cases) return 'pending';
    return progress.stories > 0 && progress.storiesWithCases >= progress.stories ? 'delivered' : 'in_progress';
  }
  if (phase.id === 'execute') {
    // v4.21.0: when Test Plans were added to the phase, their cycles decide the status;
    // otherwise the executions found through the epics do.
    const runs = planTotals(progress) || progress?.runs;
    if (!runs || runs.total === 0) return 'pending';
    const executed = runs.passed + runs.failed + runs.blocked;
    if (executed === 0) return 'pending';
    return runs.passed === runs.total ? 'delivered' : 'in_progress';
  }
  const list = deliverablesOf(initiative, phase.id);
  if (list.length === 0) return 'pending';
  if (list.every(d => d.status === 'delivered')) return 'delivered';
  return list.some(d => d.status !== 'pending') ? 'in_progress' : 'pending';
};

const formatDateTime = (iso) => {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

const pct = (part, total) => (total > 0 ? Math.round((part / total) * 100) : 0);

// ── Small presentational pieces ─────────────────────────────────────────────────────────────

const styles = {
  card: { background: 'var(--jira-surface, #FFFFFF)', border: '1px solid var(--jira-border, #DCDFE4)', borderRadius: '10px' },
  label: { fontSize: '0.72rem', fontWeight: 600, color: 'var(--jira-subtle, #626F86)', display: 'block', marginBottom: '4px' },
  input: { width: '100%', height: '32px', padding: '0 8px', border: '1px solid var(--jira-border, #DCDFE4)', borderRadius: '6px', fontSize: '0.85rem', background: 'var(--jira-surface, #FFFFFF)', color: 'var(--jira-text, #172B4D)', boxSizing: 'border-box' },
  muted: { fontSize: '0.78rem', color: 'var(--jira-subtle, #626F86)' },
  linkBtn: { border: 'none', background: 'none', padding: 0, color: 'var(--jira-blue, #0C66E4)', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 500 }
};

const Lozenge = ({ status }) => (
  <span className={`ads-lozenge ${STATUS_CLASS[status]}`} style={{ fontSize: '10px' }}>{STATUS_LABELS[status]}</span>
);

const Metric = ({ value, label, color }) => (
  <div style={{ minWidth: '84px' }}>
    <div style={{ fontSize: '1.25rem', fontWeight: 700, color: color || 'var(--jira-text, #172B4D)', lineHeight: 1.1 }}>{value}</div>
    <div style={styles.muted}>{label}</div>
  </div>
);

const Bar = ({ value, color = 'var(--jira-blue, #0C66E4)' }) => (
  <div style={{ height: '6px', borderRadius: '3px', background: 'var(--jira-bg-subtle, #F1F2F4)', overflow: 'hidden' }}>
    <div style={{ width: `${Math.max(0, Math.min(100, value))}%`, height: '100%', background: color }} />
  </div>
);

/** Opens a link in a new browser tab through the Forge bridge (plain <a> cannot leave the iframe). */
const openLink = (url) => { if (url) router.open(url).catch(() => {}); };

// ── Findings report (phase 02) ──────────────────────────────────────────────────────────────

const FindingsSummary = ({ report }) => {
  if (!report) return <div style={styles.muted}>Aún no se ha leído el reporte de Confluence.</div>;
  if (!report.totals) return <div style={{ ...styles.muted, color: '#AE2A19' }}>{report.error}</div>;
  const { totals, general = {} } = report;
  return (
    <div>
      <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Metric value={totals.total} label="Hallazgos" />
        <Metric value={totals.open} label="Abiertos" color={totals.open > 0 ? '#C9372C' : '#216E4E'} />
        <Metric value={totals.closed} label="Cerrados" color="#216E4E" />
        {report.maturityPct !== null && report.maturityPct !== undefined && (
          <div style={{ minWidth: '150px', flex: '0 1 200px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', ...styles.muted }}>
              <span>Madurez del documento{report.maturitySource === 'calculated' ? ' (calculada)' : ''}</span>
              <strong style={{ color: 'var(--jira-text, #172B4D)' }}>{report.maturityPct}%</strong>
            </div>
            <Bar value={report.maturityPct} color="#1F845A" />
          </div>
        )}
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {IMPACT_ORDER.filter(impact => totals.byImpact?.[impact]).map(impact => (
            <span key={impact} style={{ fontSize: '0.75rem', fontWeight: 600, color: IMPACT_COLOR[impact], border: `1px solid ${IMPACT_COLOR[impact]}`, borderRadius: '10px', padding: '1px 8px' }}>
              {impact}: {totals.byImpact[impact]}{totals.openByImpact?.[impact] ? ` (${totals.openByImpact[impact]} abiertos)` : ''}
            </span>
          ))}
        </div>
      </div>
      <div style={{ ...styles.muted, marginTop: '8px' }}>
        {[general.overallResult && `Resultado: ${general.overallResult}`, general.version && `Versión: ${general.version}`, general.analyst && `Analista: ${general.analyst}`, general.analysisDate && `Análisis: ${general.analysisDate}`].filter(Boolean).join(' · ')}
      </div>
      {/* Status of the findings as written in the report (section 9), one chip per status. */}
      {totals.byStatus && Object.keys(totals.byStatus).length > 0 && (
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', marginTop: '8px' }}>
          <span style={styles.muted}>Estado de atención:</span>
          {Object.entries(totals.byStatus).map(([status, amount]) => (
            <span key={status} style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--jira-text, #172B4D)', background: 'var(--jira-bg-subtle, #F1F2F4)', borderRadius: '10px', padding: '1px 8px' }}>
              {status}: {amount}
            </span>
          ))}
        </div>
      )}
      {report.statusSource === 'attention-table' && (
        <div style={{ ...styles.muted, marginTop: '4px' }}>
          Estados tomados de la sección "Estado de atención de hallazgos". Un hallazgo sin estado ahí cuenta como abierto.
        </div>
      )}
      {!report.hasStatusColumn && totals.total > 0 && (
        <div style={{ ...styles.muted, marginTop: '4px' }}>
          El reporte no tiene la tabla "Estado de atención de hallazgos": los cerrados se toman de la columna "Tipo de hallazgo".
        </div>
      )}
      {report.error && <div style={{ ...styles.muted, color: '#AE2A19', marginTop: '4px' }}>{report.error}</div>}
    </div>
  );
};


// ── Findings detail of Test Pulse 5.0 (v4.50.0), as in the approved board "Ciclo de vida" ──
const IMPACT_TONE = { 'Crítico': '#AE2E24', 'Alto': '#C9372C', 'Medio': '#A54800', 'Bajo': '#216E4E', 'N/A': '#626F86', 'Sin clasificar': '#626F86' };
const IMPACT_BAR = { 'Crítico': '#AE2E24', 'Alto': '#C9372C', 'Medio': '#C25100', 'Bajo': '#1F845A', 'N/A': '#8590A2', 'Sin clasificar': '#8590A2' };

/** "Hallazgos por impacto": one bar per impact level with its total and how many are open. */
const FindingsByImpact5 = ({ report }) => {
  if (!report) return <span className="tp5-subtle tp5-small">Aún no se ha leído el reporte de Confluence.</span>;
  if (!report.totals) return <span className="tp5-tone-danger tp5-small">{report.error}</span>;
  const { byImpact = {}, openByImpact = {} } = report.totals;
  // Always show the four main levels (with 0), plus N/A or unclassified only when present.
  const levels = IMPACT_ORDER.filter(l => ['Crítico', 'Alto', 'Medio', 'Bajo'].includes(l) || byImpact[l]);
  const max = Math.max(1, ...levels.map(l => Number(byImpact[l]) || 0));
  return (
    <div className="tp5-impact">
      <span className="tp5-eyebrow">Hallazgos por impacto</span>
      {levels.map(l => {
        const n = Number(byImpact[l]) || 0; const o = Number(openByImpact[l]) || 0;
        return (
          <div key={l} className="tp5-impact__row">
            <span style={{ color: IMPACT_TONE[l], fontWeight: 600 }}>{l}</span>
            <span className="tp5-bar" style={{ height: 8 }}><span style={{ width: `${(n / max) * 100}%`, background: IMPACT_BAR[l] }} /></span>
            <span className="tp5-impact__n">{n}{o ? ` · ${o} ab.` : ''}</span>
          </div>
        );
      })}
    </div>
  );
};

/** "Estado de atención": open findings in words, the statuses of section 9 and the report data. */
const FindingsAttention5 = ({ report }) => {
  const t = report?.totals;
  if (!t) return null;
  const general = report.general || {};
  const openParts = IMPACT_ORDER.filter(l => t.openByImpact?.[l]).map(l => `${t.openByImpact[l]} ${l.toLowerCase()}`);
  return (
    <div className="tp5-attention">
      <span className="tp5-eyebrow">Estado de atención</span>
      <span>{t.open > 0
        ? <>{t.open} hallazgo{t.open === 1 ? '' : 's'} abierto{t.open === 1 ? '' : 's'}{openParts.length ? ` (${openParts.join(', ')})` : ''} de {t.total}.</>
        : <>{t.total ? `Los ${t.total} hallazgos están cerrados.` : 'El reporte no tiene hallazgos.'}</>}</span>
      {t.byStatus && Object.keys(t.byStatus).length > 0 && (
        <span className="tp5-cfgchips">{Object.entries(t.byStatus).map(([st, n]) => <span key={st} className="tp5-chipsel__chip" style={{ paddingRight: 10 }}>{st}: {n}</span>)}</span>
      )}
      {(general.overallResult || general.version || general.analyst || general.analysisDate) && (
        <span className="tp5-subtle-2 tp5-small">{[general.overallResult && `Resultado: ${general.overallResult}`, general.version && `Versión: ${general.version}`, general.analyst && `Analista: ${general.analyst}`, general.analysisDate && `Análisis: ${general.analysisDate}`].filter(Boolean).join(' · ')}</span>
      )}
      {report.statusSource === 'attention-table' && <span className="tp5-subtle tp5-small">Estados tomados de la sección «Estado de atención de hallazgos»; un hallazgo sin estado ahí cuenta como abierto.</span>}
      {!report.hasStatusColumn && t.total > 0 && <span className="tp5-subtle tp5-small">El reporte no tiene la tabla «Estado de atención de hallazgos»: los cerrados se toman de la columna «Tipo de hallazgo».</span>}
      {report.error && <span className="tp5-tone-danger tp5-small">{report.error}</span>}
    </div>
  );
};

// ── Test Plan checklist (phase 01, v4.20.0) ─────────────────────────────────────────────────

// How each result of the 17-element check is shown.
const PLAN_STATUS = {
  complete: { label: 'Cumple', color: '#216E4E', background: '#DCFFF1' },
  partial: { label: 'Parcial', color: '#974F0C', background: '#FFF7D6' },
  missing: { label: 'Falta', color: '#AE2A19', background: '#FFECEB' },
  deferred: { label: 'Más adelante', color: '#44546F', background: '#F1F2F4' }
};
const PLAN_PHASE_NAMES = { plan: 'Planear', design: 'Diseñar', build: 'Construir', execute: 'Ejecutar', release: 'Liberar' };
const PLAN_SOURCE_NAMES = { excel: 'Excel', jira: 'Jira', confluence: 'Confluence', testpulse: 'Test Pulse' };

/**
 * Shows the result of checking the Test Plan workbook against the 17 standard elements: the
 * totals, the compliance percentage, and one row per element with why it got its result.
 * An element that is not complete yet but is only due in a later phase is shown as
 * "Más adelante" and is not counted against the plan.
 */
const TestPlanSummary = ({ report }) => {
  if (!report) return <div style={styles.muted}>Aún no se ha leído el Excel del plan de pruebas.</div>;
  if (!report.totals) return <div style={{ ...styles.muted, color: '#AE2A19' }}>{report.error}</div>;
  const { totals, elements = [] } = report;
  return (
    <div>
      <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Metric value={`${totals.complete} / ${totals.total}`} label="Elementos que cumplen" color="#216E4E" />
        <Metric value={totals.partial} label="Parciales" color={totals.partial > 0 ? '#974F0C' : undefined} />
        <Metric value={totals.missing} label="Faltan" color={totals.missing > 0 ? '#C9372C' : undefined} />
        <Metric value={totals.deferred} label="Para fases posteriores" />
        <div style={{ minWidth: '170px', flex: '0 1 220px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', ...styles.muted }}>
            <span>Cumplimiento a esta fase</span>
            <strong style={{ color: 'var(--jira-text, #172B4D)' }}>{report.compliancePct}%</strong>
          </div>
          <Bar value={report.compliancePct} color="#1F845A" />
        </div>
      </div>
      <div style={{ marginTop: '10px', borderTop: '1px solid var(--jira-border, #DCDFE4)' }}>
        {elements.map(element => {
          const tone = PLAN_STATUS[element.deferred ? 'deferred' : element.status] || PLAN_STATUS.missing;
          return (
            <div key={element.number} style={{ display: 'flex', gap: '10px', alignItems: 'baseline', padding: '5px 0', borderBottom: '1px solid var(--jira-border, #DCDFE4)', fontSize: '0.82rem' }}>
              <span style={{ flex: '0 0 22px', color: 'var(--jira-subtle, #626F86)', textAlign: 'right' }}>{element.number}</span>
              <span style={{ flex: '0 0 96px' }}>
                <span style={{ display: 'inline-block', fontSize: '0.72rem', fontWeight: 700, color: tone.color, background: tone.background, borderRadius: '3px', padding: '1px 6px' }}>{tone.label}</span>
              </span>
              <span style={{ flex: '1 1 0', minWidth: 0, color: 'var(--jira-text, #172B4D)' }}>
                <strong>{element.name}</strong>
                <span style={styles.muted}>
                  {' — '}{element.detail}
                  {element.deferred ? ` Se cubre en la fase ${PLAN_PHASE_NAMES[element.duePhase] || element.duePhase}.` : ''}
                </span>
              </span>
              <span style={{ flex: '0 0 auto', ...styles.muted }}>{PLAN_SOURCE_NAMES[element.source] || ''}</span>
            </div>
          );
        })}
      </div>
      {report.error && <div style={{ ...styles.muted, color: '#AE2A19', marginTop: '4px' }}>{report.error}</div>}
    </div>
  );
};

// ── Deliverable form ────────────────────────────────────────────────────────────────────────

const DeliverableForm = ({ phase, initial, onCancel, onSave, saving, defaultTeam = '' }) => {
  const isFindings = phase.id === 'design';
  // v4.20.0: in phase 01 a deliverable can be THE Test Plan: an Excel attached to a Jira issue
  // that Test Pulse checks against the 17 standard elements.
  const canBeTestPlan = phase.id === 'plan';
  const [form, setForm] = useState(() => ({
    name: '', docType: isFindings ? 'ERF' : '', url: '', owner: '', date: '', status: 'pending', notes: '',
    issueKey: '', defectsUrl: '', planKey: '',
    // v4.24.0: a new report starts with the team of the person adding it (from Settings).
    team: initial ? (initial.team || '') : defaultTeam,
    ...(initial || {})
  }));
  const [isTestPlan, setIsTestPlan] = useState(canBeTestPlan && initial?.kind === 'testplan');
  // v5.11.0: a document still being written (no findings report yet): AREX analyses it in rounds.
  // Unticking it later (with the report link) turns it into a normal findings report.
  const [isConstruction, setIsConstruction] = useState(isFindings && initial?.kind === 'construction');
  // v5.13.1: the document file can also be attached here (text extracted in the browser; the
  // file is not kept). It is saved for the document right after the document itself is saved.
  const [docFile, setDocFile] = useState(null); // { text, filename, truncated } | { error } | { reading }
  const set = (field) => (event) => setForm(prev => ({ ...prev, [field]: event.target.value }));
  const DOC_AREAS = ['PO', 'Técnico', 'Infra', 'UAT', 'Negocio', 'QA'];
  const sourceOk = /^https:\/\/((docs|drive)\.google\.com\/|\S+\/wiki\/)\S*$/i.test(String(form.sourceUrl || '').trim());
  // v4.33.0: which of Responsable / Fecha de entrega the findings report already provides.
  // While the link is the one that was read, those come from Confluence and are not editable.
  const report = isFindings && initial?.report && initial.url === form.url ? initial.report : null;
  const ownerAuto = Boolean(String(report?.general?.analyst || '').trim());
  const dateAuto = Boolean(report?.pageUpdatedAt || report?.general?.analysisDate);
  // A new report (not read yet) or a changed link: both are filled once the page is read.
  // If the page could not be read (the report only has an error), they can be typed by hand.
  const pendingRead = isFindings && !report;
  const ownerLocked = ownerAuto || pendingRead;
  const dateLocked = dateAuto || pendingRead;
  const looksLikeUrl = (value) => !value || /^https?:\/\/\S+$/i.test(String(value).trim());
  const urlLooksValid = looksLikeUrl(form.url);
  const defectsUrlLooksValid = looksLikeUrl(form.defectsUrl);
  const issueKeyLooksValid = /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(String(form.issueKey || '').trim());
  // Optional: Test Plan of Test Pulse whose dates and cycles cover element 14.
  const planKeyLooksValid = !String(form.planKey || '').trim() || /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(String(form.planKey).trim());
  // v5.13.0: a document in construction may have no link (its file is uploaded in the row).
  const canSave = form.name.trim() && urlLooksValid && (!isFindings || (isConstruction ? (!String(form.sourceUrl || '').trim() || sourceOk) : form.url.trim())) &&
    (!isTestPlan || (issueKeyLooksValid && defectsUrlLooksValid && planKeyLooksValid));

  return (
    <div style={{ ...styles.card, padding: '12px', background: 'var(--jira-bg-app, #F7F8F9)', marginTop: '8px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px' }}>
        {isFindings && (
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={{ ...styles.label, display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
              <input type="checkbox" checked={isConstruction} onChange={e => setIsConstruction(e.target.checked)} />
              Documento en construcción (aún sin reporte de hallazgos: AREX 5.0 lo analiza por rondas)
            </label>
          </div>
        )}
        <div>
          {/* v4.34.0: in phase 02 this is the functionality that was reviewed; the document's own
              name is read from the report (field below). */}
          <label style={styles.label}>{isFindings ? 'Funcionalidad revisada *' : 'Entregable *'}</label>
          <input style={styles.input} value={form.name} onChange={set('name')} maxLength={160} placeholder={isFindings ? 'Tarjetas Internas' : phase.deliverable} />
        </div>
        {isFindings && (
          <div>
            <label style={styles.label}>Nombre del documento (del reporte)</label>
            <input style={styles.input} value={reportDocumentName(report)} disabled
              placeholder="Se toma del reporte de Confluence" />
          </div>
        )}
        {isFindings && (
          <div>
            <label style={styles.label}>Tipo de documento</label>
            <select style={styles.input} value={form.docType} onChange={set('docType')}>
              {DOC_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
            </select>
          </div>
        )}
        {isFindings && (
          <div>
            <label style={styles.label}>Equipo</label>
            <select style={styles.input} value={form.team || ''} onChange={set('team')}>
              <option value="">Sin equipo</option>
              {Object.entries(TEAM_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
        )}
        {<div style={{ gridColumn: 'span 2' }}>
          <label style={styles.label}>{isConstruction ? 'Enlace a la página del reporte de hallazgos (opcional: AREX la actualiza)' : isFindings ? 'Enlace al reporte de hallazgos en Confluence *' : 'Enlace al documento'}</label>
          <input style={styles.input} value={form.url} onChange={set('url')} maxLength={1000} placeholder="https://liverpooldigital.atlassian.net/wiki/spaces/…/pages/…" />
          {!urlLooksValid && <div style={{ ...styles.muted, color: '#AE2A19' }}>El enlace debe empezar con https://</div>}
        </div>}
        {isFindings && (
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={styles.label}>Archivo del documento (.docx, .pdf, .txt) — para cuando AREX no puede leerlo de Google Drive</label>
            <input type="file" accept={DOC_FILE_ACCEPT} onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) { setDocFile(null); return; }
              setDocFile({ reading: true, filename: f.name });
              try { setDocFile(await extractDocText(f)); } catch (err) { setDocFile({ error: err?.message || String(err), filename: f.name }); }
            }} />
            <div style={styles.muted}>
              {docFile?.reading ? 'Leyendo archivo…'
                : docFile?.error ? <span style={{ color: '#AE2A19' }}>{docFile.error}</span>
                  : docFile?.text ? `Listo: ${docFile.text.length.toLocaleString('es-MX')} caracteres de "${docFile.filename}". Solo se guarda el texto; el archivo no se sube.`
                    : 'Opcional. Solo se guarda el texto que se extrae en tu navegador.'}
            </div>
          </div>
        )}
        {isConstruction && (
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={styles.label}>Áreas que construyen el documento</label>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              {DOC_AREAS.map(a => (
                <label key={a} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer', fontSize: '0.85rem' }}>
                  <input type="checkbox" checked={(form.areas || []).includes(a)}
                    onChange={e => setForm(prev => ({ ...prev, areas: e.target.checked ? [...(prev.areas || []), a] : (prev.areas || []).filter(x => x !== a) }))} /> {a}
                </label>
              ))}
            </div>
          </div>
        )}
        {isFindings && (
          // v5.9.0: the SOURCE document (ERF, BRD…) that was reviewed. AREX 5.0 reads it to
          // propose the backlog (epic + stories, or one story) once the review is closed.
          <div style={{ gridColumn: 'span 2' }}>
            <label style={styles.label}>Enlace al documento {isConstruction ? 'en construcción (Confluence o Google Drive; o carga su archivo después)' : 'revisado (Confluence o Google Drive)'}</label>
            <input style={styles.input} value={form.sourceUrl || ''} onChange={set('sourceUrl')} maxLength={1000} placeholder="https://…/wiki/spaces/…/pages/… o https://docs.google.com/…" />
            <div style={styles.muted}>Necesario para que AREX 5.0 genere la épica o la historia a partir del documento.</div>
          </div>
        )}
        {canBeTestPlan && (
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={{ ...styles.label, display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
              <input type="checkbox" checked={isTestPlan} onChange={(event) => setIsTestPlan(event.target.checked)} />
              Es el Plan de pruebas: evaluar el Excel adjunto en Jira contra los 17 elementos estándar
            </label>
          </div>
        )}
        {isTestPlan && (
          <div>
            <label style={styles.label}>Incidencia de Jira con el Excel adjunto *</label>
            <input style={styles.input} value={form.issueKey} onChange={set('issueKey')} maxLength={30} placeholder="CUQ-123" />
            {form.issueKey && !issueKeyLooksValid && <div style={{ ...styles.muted, color: '#AE2A19' }}>Usa la clave de la incidencia, por ejemplo CUQ-123.</div>}
          </div>
        )}
        {isTestPlan && (
          <div>
            <label style={styles.label}>Plan en Test Pulse (elemento 14: periodo y ciclos)</label>
            <input style={styles.input} value={form.planKey} onChange={set('planKey')} maxLength={30} placeholder="Clave del Test Plan, p. ej. CUQ-10" />
            {!planKeyLooksValid && <div style={{ ...styles.muted, color: '#AE2A19' }}>Usa la clave del Test Plan, por ejemplo CUQ-10.</div>}
          </div>
        )}
        {isTestPlan && (
          <div style={{ gridColumn: 'span 2' }}>
            <label style={styles.label}>Enlace a Gestión de defectos en Confluence (elemento 16)</label>
            <input style={styles.input} value={form.defectsUrl} onChange={set('defectsUrl')} maxLength={1000} placeholder="https://liverpooldigital.atlassian.net/wiki/spaces/…/pages/…" />
            {!defectsUrlLooksValid && <div style={{ ...styles.muted, color: '#AE2A19' }}>El enlace debe empezar con https://</div>}
          </div>
        )}
        {/* v4.33.0: in a findings report both fields are filled from Confluence (Analista QA,
            and the latest of the page's last edit and the analysis date). They can be typed by
            hand only when the report read does not have that value. */}
        <div>
          <label style={styles.label}>Responsable{ownerAuto ? ' (del reporte)' : ''}</label>
          <input style={styles.input} value={form.owner} onChange={set('owner')} maxLength={120}
            disabled={ownerLocked} placeholder={pendingRead ? 'Se toma del "Analista QA" del reporte' : ''} />
        </div>
        <div>
          <label style={styles.label}>Fecha de entrega{dateAuto ? ' (última del documento)' : ''}</label>
          <input type="date" style={styles.input} value={form.date} onChange={set('date')} disabled={dateLocked} />
          {pendingRead && <div style={styles.muted}>Se toma de la última edición del documento.</div>}
        </div>
        <div>
          <label style={styles.label}>Estado</label>
          <select style={styles.input} value={form.status} onChange={set('status')}>
            {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      </div>
      <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '12px' }}>
        <button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>Cancelar</button>
        <button type="button" className="btn-primary" disabled={!canSave || saving}
          onClick={() => onSave({
            ...form,
            name: form.name.trim(),
            url: form.url.trim(),
            sourceUrl: String(form.sourceUrl || '').trim(),
            issueKey: isTestPlan ? String(form.issueKey || '').trim().toUpperCase() : '',
            defectsUrl: isTestPlan ? String(form.defectsUrl || '').trim() : '',
            planKey: isTestPlan ? String(form.planKey || '').trim().toUpperCase() : '',
            kind: isFindings ? (isConstruction ? 'construction' : 'findings') : (isTestPlan ? 'testplan' : 'link'),
            // Not stored with the deliverable: handleSaveDeliverable saves it apart (v5.13.1).
            _docFile: docFile?.text ? { text: docFile.text, filename: docFile.filename } : null
          })}>
          {saving ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
    </div>
  );
};

// ── Main view ───────────────────────────────────────────────────────────────────────────────

const LifecycleView = ({ ctx }) => {
  const { selectedProjectId, isAdmin, addNotification, isActive = true, refreshSignal = 0 } = ctx;

  const [initiatives, setInitiatives] = useState([]);
  const [loading, setLoading] = useState(true);
  // v4.19.0: everybody can see Lifecycle, only editors can change it. The backend sends this flag
  // and checks the permission again on every save, so hiding the buttons is only for clarity.
  const [canEdit, setCanEdit] = useState(false);
  // v4.24.0: editors with their team (accountId → { displayName, team }) and the team of the
  // current user, both from getLifecycle. Used to group reports and to pre-fill the team.
  const [people, setPeople] = useState([]);
  const [myTeam, setMyTeam] = useState('');
  // v4.26.0: general timeline of every initiative, loaded only when it is opened.
  // { open, loading, error, data: { initiatives: [...] } }
  const [generalTimeline, setGeneralTimeline] = useState({ open: false, loading: false, error: '', data: null });
  // v4.29.0: bumping it reloads everything ("Actualizar"). The tab now stays mounted while other
  // tabs are used, so data is only reloaded on purpose (or when the project changes).
  const [reloadToken, setReloadToken] = useState(0);
  // v4.30.2: "the next request must not reuse the server's 60-second copy" flags, one per kind.
  const freshRef = useRef({ progress: false, candidates: false, timeline: false });
  // v4.25.0: groups the user closed in phases 02/03 ("initiative:phase:mode:group" → true).
  const [collapsedGroups, setCollapsedGroups] = useState({});
  // How phases 02 and 03 group their items: 'team', 'user' or 'none' (remembered in this browser).
  // v5.8.2 — AREX 5.0 on the epics and stories of 03 Construir (5.0 design). In 5.0 there is no
  // Trazabilidad menu, so this is where stories and epics live: ✨ Generar casos (stories),
  // ✨ Refinar (both) and the proposals waiting for review.
  const [arexPending, setArexPending] = useState([]);
  const [arexTick, setArexTick] = useState(0);
  useEffect(() => {
    if (!ctx.newDesign || !isActive || !selectedProjectId) return undefined;
    let cancelled = false;
    invoke('getArexPending', { projectId: selectedProjectId })
      .then(res => { if (!cancelled) setArexPending(Array.isArray(res?.items) ? res.items : []); })
      .catch(() => { if (!cancelled) setArexPending([]); });
    return () => { cancelled = true; };
  }, [ctx.newDesign, isActive, selectedProjectId, arexTick, ctx.arexSignal]);
  // v5.9.0 — backlog generated from reviewed documents: status per document ("initId:docId" →
  // { status: 'pending' | 'created', keys, count }) for the documents that have a source link.
  const [backlogById, setBacklogById] = useState({});
  const [roundsById, setRoundsById] = useState({}); // v5.11.0: "initId:docId" → last round
  // v6.0.0: findings report workspace being shown ({ initiativeId, docRef, d }), the filter of
  // functionalities ('all' | 'next') and the "Ligar épica existente" boxes (featureKey → text).
  const [workspace, setWorkspace] = useState(null);
  const [featureFilter, setFeatureFilter] = useState('all');
  const [epicInput, setEpicInput] = useState({});
  const [featureBusy, setFeatureBusy] = useState('');
  // v6.3.0: Test Plans shown in the timelines ([] = all): one list for the general timeline and
  // one per initiative.
  const [generalPlanFilter, setGeneralPlanFilter] = useState([]);
  const [initPlanFilter, setInitPlanFilter] = useState({});
  useEffect(() => {
    if (!ctx.newDesign || !isActive || !selectedProjectId) return undefined;
    let cancelled = false;
    (async () => {
      const next = {};
      const rounds = {};
      for (const ini of initiatives) {
        const list = ini?.phases?.design?.deliverables || [];
        const ids = list.filter(d => (d.kind === 'findings' && d.sourceUrl) || (d.kind === 'construction' && d.docState === 'reviewed')).map(d => d.id);
        // Documents in construction AND existing reviewed documents with a source link (v5.11.1).
        // Documents in construction AND reviewed documents (rounds and/or an uploaded file, v5.13.0).
        const building = list.filter(d => d.kind === 'construction' || d.kind === 'findings').map(d => d.id);
        try {
          if (ids.length) {
            const res = await invoke('getArexBacklogStatus', { projectId: selectedProjectId, initiativeId: ini.id, deliverableIds: ids });
            Object.entries(res?.byDeliverable || {}).forEach(([id, v]) => { next[`${ini.id}:${id}`] = v; });
          }
          // v5.11.0: last round of every document in construction.
          if (building.length) {
            const res = await invoke('getArexDocReviewStatus', { projectId: selectedProjectId, initiativeId: ini.id, deliverableIds: building });
            Object.entries(res?.byDeliverable || {}).forEach(([id, v]) => { rounds[`${ini.id}:${id}`] = v; });
          }
        } catch (_) { /* buttons stay in their default state */ }
      }
      if (!cancelled) { setBacklogById(next); setRoundsById(rounds); }
    })();
    return () => { cancelled = true; };
  }, [ctx.newDesign, isActive, selectedProjectId, initiatives, arexTick, ctx.arexSignal]); // eslint-disable-line react-hooks/exhaustive-deps
  const docRefOf = (initiative, d) => `TPDOC:${String(selectedProjectId)}:${initiative.id}:${d.id}`;
  // v5.13.0: upload the document file (text extracted in the browser; the file is not kept).
  const [uploadingDoc, setUploadingDoc] = useState('');
  const uploadDocFile = async (initiative, d, file) => {
    if (!file) return;
    setUploadingDoc(d.id);
    try {
      const { text, truncated, filename } = await extractDocText(file);
      const res = await invoke('saveArexDocFile', { docRef: docRefOf(initiative, d), text, filename });
      if (!res || res.error) throw new Error(res?.error || 'No se guardó el archivo.');
      addNotification({ type: 'success', title: `Documento cargado: ${filename}`, description: `${text.length.toLocaleString('es-MX')} caracteres de texto${truncated ? ' (se tomaron los primeros 200 mil)' : ''}. AREX lo usará en la siguiente ronda y verificará las evidencias contra él.` });
      setArexTick(t => t + 1);
    } catch (err) {
      addNotification({ type: 'error', title: 'No se pudo cargar el documento', description: err?.message || String(err) });
    } finally { setUploadingDoc(''); }
  };
  // v5.16.0: the document is an ATTACHMENT of its Confluence page (Word / PDF / Excel). Its text is
  // taken from the attachment (as the user) and saved like an uploaded file.
  const [attachPick, setAttachPick] = useState(null); // { docId, list, initiative, d }
  // v5.19.2: the ONE open menu of the document rows: 'load:<docId>' ("Cargar ▾") or 'more:<docId>'
  // (⋯). Only one is open at a time; a click outside any menu, or Escape, closes it.
  const [docMenu, setDocMenu] = useState('');
  const [confirmRemoveDoc, setConfirmRemoveDoc] = useState('');
  useEffect(() => {
    if (!docMenu) return undefined;
    const onDown = (e) => { if (!(e.target && e.target.closest && e.target.closest('.tp5-docmenu'))) { setDocMenu(''); setConfirmRemoveDoc(''); } };
    const onKey = (e) => { if (e.key === 'Escape') { setDocMenu(''); setConfirmRemoveDoc(''); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [docMenu]);
  const loadAttachment = async (initiative, d, att) => {
    const pageId = pageIdOfUrl(d.sourceUrl);
    setUploadingDoc(d.id);
    try {
      let chosen = att;
      if (!chosen) {
        const list = (await listPageAttachments(pageId)).filter(a => a.supported);
        if (!list.length) throw new Error('La página no tiene adjuntos Word, PDF, Excel, CSV o texto.');
        if (list.length > 1) { setAttachPick({ docId: d.id, list, initiative, d }); return; }
        chosen = list[0];
      }
      setAttachPick(null);
      const file = await downloadAttachment(pageId, chosen);
      const { text, truncated } = await withTimeout(extractKbText(file), 90000, `Leer "${chosen.title}"`);
      const res = await invoke('saveArexDocFile', { docRef: docRefOf(initiative, d), text, filename: chosen.title });
      if (!res || res.error) throw new Error(res?.error || 'No se guardó el adjunto.');
      addNotification({ type: 'success', title: `Adjunto cargado: ${chosen.title}`, description: `${text.length.toLocaleString('es-MX')} caracteres${truncated ? ' (se tomaron los primeros 200 mil)' : ''}. AREX lo analizará en la siguiente ronda.` });
      setArexTick(t => t + 1);
    } catch (err) {
      addNotification({ type: 'error', title: 'No se pudo usar el adjunto', description: err?.message || String(err) });
    } finally { setUploadingDoc(''); }
  };
  const attachmentControls = (initiative, d) => {
    if (!pageIdOfUrl(d.sourceUrl)) return null;
    const picking = attachPick && attachPick.docId === d.id;
    return (
      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {!picking && <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn" disabled={!!uploadingDoc} onClick={() => loadAttachment(initiative, d, null)} title="Si el documento es un adjunto (Word, PDF, Excel) de la página de Confluence, AREX analiza ese adjunto">Usar adjunto de Confluence</button>}
        {picking && (
          <>
            <select className="tp5-select" aria-label="Adjunto" onChange={e => { const a = attachPick.list.find(x => x.id === e.target.value); if (a) loadAttachment(attachPick.initiative, attachPick.d, a); }} defaultValue="">
              <option value="" disabled>Elige el adjunto…</option>
              {attachPick.list.map(a => <option key={a.id} value={a.id}>{a.title}</option>)}
            </select>
            <button type="button" className="tp5-link" onClick={() => setAttachPick(null)}>Cancelar</button>
          </>
        )}
      </span>
    );
  };

  /** "Cargar archivo" button (a hidden file input behind a normal button). */
  const uploadButton = (initiative, d, info) => (
    <label className="tp5-btn tp5-btn--sm tp5-aibtn" style={{ cursor: uploadingDoc ? 'wait' : 'pointer' }} title="Carga el .docx o .pdf del documento: se extrae su texto en tu navegador (el archivo no se guarda) y AREX lo analiza verificando las evidencias">
      {uploadingDoc === d.id ? 'Leyendo archivo…' : info ? 'Cargar nueva versión' : 'Cargar archivo (.docx / .pdf)'}
      <input type="file" accept={DOC_FILE_ACCEPT} hidden disabled={!!uploadingDoc} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; uploadDocFile(initiative, d, f); }} />
    </label>
  );
  /** v5.19.2: ONE "Cargar ▾" button for the two ways of giving AREX the document's text:
   *  uploading the file, or taking the attachment of its Confluence page. Without a Confluence
   *  page there is only one way, so it stays a plain "Cargar" button (no menu). */
  const loadControl = (initiative, d, info) => {
    const label = info ? 'Cargar nueva versión' : 'Cargar documento';
    // Choosing among several attachments of the page: the picker replaces the button meanwhile.
    if (attachPick && attachPick.docId === d.id) return attachmentControls(initiative, d);
    if (uploadingDoc === d.id) return <span className="tp5-btn tp5-btn--sm tp5-aibtn" aria-busy="true">Leyendo archivo…</span>;
    if (!pageIdOfUrl(d.sourceUrl)) return uploadButton(initiative, d, info);
    const id = `load:${d.id}`;
    const open = docMenu === id;
    return (
      <span className="tp5-menu tp5-docmenu">
        <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn" aria-haspopup="menu" aria-expanded={open} disabled={!!uploadingDoc}
          title="Da a AREX el texto del documento: sube el archivo o usa el adjunto de su página de Confluence"
          onClick={() => setDocMenu(open ? '' : id)}>{label} <span aria-hidden="true">▾</span></button>
        {open && (
          <div className="tp5-menu__panel tp5-menu__panel--start" role="menu">
            {/* The menu stays open while the file dialog is open: removing the <input> before the
                person picks a file would lose its "change" event. It closes once a file arrives. */}
            <label className="tp5-menu__item" role="menuitem" style={{ cursor: 'pointer' }}>
              Subir archivo (.docx / .pdf)
              <input type="file" accept={DOC_FILE_ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; setDocMenu(''); uploadDocFile(initiative, d, f); }} />
            </label>
            <button type="button" className="tp5-menu__item" role="menuitem" onClick={() => { setDocMenu(''); loadAttachment(initiative, d, null); }}>Usar adjunto de la página de Confluence</button>
          </div>
        )}
      </span>
    );
  };
  /** v5.19.2: "⋯" menu of a document row with the less frequent actions (open the document,
   *  read the report again, edit, remove). "Quitar" asks once more before removing. */
  const moreMenu = (initiative, phaseId, d, { openUrl, openLabel, onReread } = {}) => {
    if (!openUrl && !onReread && !canEdit) return null;
    const id = `more:${d.id}`;
    const open = docMenu === id;
    const close = () => { setDocMenu(''); setConfirmRemoveDoc(''); };
    return (
      <span className="tp5-menu tp5-docmenu">
        <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--secondary tp5-docmenu__dots" aria-label="Más acciones del documento" aria-haspopup="menu" aria-expanded={open}
          onClick={() => { setConfirmRemoveDoc(''); setDocMenu(open ? '' : id); }}>⋯</button>
        {open && (
          <div className="tp5-menu__panel" role="menu">
            {confirmRemoveDoc === d.id ? (
              <>
                <span className="tp5-small" style={{ padding: '6px 12px' }}>¿Quitar «{d.name}» de la iniciativa?</span>
                <button type="button" role="menuitem" className="tp5-menu__item is-danger" disabled={!!busy} onClick={() => { close(); handleRemoveDeliverable(initiative, phaseId, d.id); }}>Sí, quitar</button>
                <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => setConfirmRemoveDoc('')}>No</button>
              </>
            ) : (
              <>
                {openUrl && <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => { close(); openLink(openUrl); }}>{openLabel || 'Abrir documento'} ↗</button>}
                {onReread && <button type="button" role="menuitem" className="tp5-menu__item" disabled={!!busy} onClick={() => { close(); onReread(); }}>{busy === d.id ? 'Leyendo…' : 'Volver a leer el reporte'}</button>}
                {canEdit && <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => { close(); setEditing({ initiativeId: initiative.id, phaseId, deliverable: d }); }}>Editar</button>}
                {canEdit && <button type="button" role="menuitem" className="tp5-menu__item is-danger" onClick={() => setConfirmRemoveDoc(d.id)}>Quitar…</button>}
              </>
            )}
          </div>
        )}
      </span>
    );
  };
  // ─── v6.0.0: functionalities of phase 02 ───
  /** Functionalities of an initiative (documents grouped by "Funcionalidad revisada"). */
  const featuresOf = (initiative) => groupFeatures(deliverablesOf(initiative, 'design'), initiative.features);
  const featureOfDeliverable = (initiative, d) => featuresOf(initiative).find(f => f.docs.some(x => x.id === d.id)) || null;
  /** The document whose docRef asks AREX for the epic: the BRD, else the first source document. */
  const primaryDoc = (f) => f.feeding.find(d => docTypeOf(d.docType) === 'BRD') || f.feeding.find(d => docTypeOf(d.docType) === 'ERF') || f.feeding[0] || null;
  const openWorkspace = (initiative, d) => setWorkspace({ initiativeId: initiative.id, docRef: docRefOf(initiative, d), d });
  /** Server call for a functionality; on success the initiative and its Jira figures reload. */
  const featureCall = async (name, payload, okTitle) => {
    setFeatureBusy(`${payload.featureKey}:${name}`);
    try {
      const res = await invoke(name, { projectId: selectedProjectId, ...payload });
      if (!res || res.error) throw new Error(res?.error || 'No se guardó.');
      if (okTitle) addNotification({ type: 'success', title: okTitle });
      reloadAll();
      return res;
    } catch (err) {
      addNotification({ type: 'error', title: 'No se pudo guardar', description: err?.message || String(err) });
      return null;
    } finally { setFeatureBusy(''); }
  };

  /** Header of a functionality: tipo de desarrollo, required documents and "Del documento a pruebas". */
  const featureHeader = (initiative, f) => {
    const gate = featureGate(f);
    const next = featureNextStep(f);
    const busyHere = (name) => featureBusy === `${f.key}:${name}`;
    const primary = primaryDoc(f);
    const pendingProposal = primary ? backlogById[`${initiative.id}:${primary.id}`] : null;
    const progress = progressById[initiative.id];
    const epic = f.epicKey ? (progress?.epics || []).find(e => e.key === f.epicKey) : null;
    const stories = epic?.storyList || [];
    const dor = stories.filter(st => !st.draft).length;
    const withCases = stories.filter(st => st.cases > 0).length;
    const provider = stories.filter(st => st.provider).length;
    const closedDocs = f.feeding.filter(docClosed).length;
    const chip = (r) => {
      const state = !r.docs.length ? ['falta', 'danger', '✗'] : r.ok ? ['cerrado', 'success', '✓'] : ['abierto', 'warning', '•'];
      return <span key={r.type} className={`tp5-loz tp5-loz--${state[1]}`} title={`${r.type}: ${state[0]}`}>{state[2]} {r.type}</span>;
    };
    const generateEpic = () => askArex(`Genera la épica de la funcionalidad "${f.name}" a partir de sus documentos revisados (docRef ${docRefOf(initiative, primary)}, purpose backlog): lee también los documentos relacionados, parte las historias por el User Journey, indica el team de cada historia, usa las plantillas del proyecto y guarda la propuesta.`, `DOC-${String(primary.id).toUpperCase()}`);
    const step = (label, value, tone, action) => (
      <div className={`tp5-feat__step tp5-feat__step--${tone}`}>
        <span className="tp5-feat__steplabel">{tone === 'success' ? '✓ ' : ''}{label}</span>
        <span className="tp5-small">{value}</span>
        {action}
      </div>
    );
    return (
      <div className="tp5-feat">
        <div className="tp5-feat__head">
          <strong className="tp5-ellipsis">{f.name}</strong>
          <span className="tp5-subtle tp5-small">{f.docs.length} documento{f.docs.length === 1 ? '' : 's'}</span>
          {/* v6.1.0: add another document (BRD, Functional Spec…) to THIS functionality. */}
          {canEdit && <button type="button" className="tp5-link" onClick={() => setEditing({ initiativeId: initiative.id, phaseId: 'design', prefillName: f.name })}>+ Documento</button>}
          {canEdit ? (
            <select className="tp5-select tp5-feat__type" aria-label={`Tipo de desarrollo de ${f.name}`} value={f.devType} disabled={busyHere('saveDesignFeature')}
              title={f.devType ? DEV_TYPES[f.devType].hint : 'Indica quién desarrolla para saber qué documentos se requieren'}
              onChange={e => featureCall('saveDesignFeature', { initiativeId: initiative.id, featureKey: f.key, devType: e.target.value || null })}>
              <option value="">Tipo de desarrollo…</option>
              {DEV_TYPE_IDS.map(id => <option key={id} value={id}>{DEV_TYPES[id].label}</option>)}
            </select>
          ) : <span className="tp5-loz tp5-loz--neutral">{f.devType ? DEV_TYPES[f.devType].label : 'Sin tipo de desarrollo'}</span>}
          {f.required.map(chip)}
          {f.feeding.filter(d => docTypeOf(d.docType) === 'ERT').map(d => <span key={d.id} className={`tp5-loz tp5-loz--${docClosed(d) ? 'success' : 'warning'}`}>{docClosed(d) ? '✓' : '•'} ERT</span>)}
          {next && <span className="tp5-loz tp5-loz--brand" style={{ marginLeft: 'auto' }}>Siguiente: {next.label}</span>}
        </div>
        {f.devType && (
          <div className="tp5-feat__track" aria-label="Del documento a pruebas">
            {step('Documentos', `${closedDocs}/${f.feeding.length} cerrados`, f.closedAll && !f.missing.length ? 'success' : 'warning', null)}
            {step('Épica', f.epicKey || (pendingProposal?.status === 'pending' ? 'Propuesta lista' : 'Sin épica'), f.epicKey ? 'success' : gate.ok ? 'info' : 'neutral', (
              <span className="tp5-feat__acts">
                {f.epicKey && <button type="button" className="tp5-link" onClick={() => openLink(`/browse/${f.epicKey}`)}>Abrir ↗</button>}
                {!f.epicKey && pendingProposal?.status === 'pending' && ctx.openArexItem && <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn tp5-aibtn--ghost" onClick={() => ctx.openArexItem(docRefOf(initiative, primary), 'backlog', () => { setArexTick(t => t + 1); reloadAll(); })}>Ver épica propuesta</button>}
                {!f.epicKey && pendingProposal?.status !== 'pending' && primary && (
                  <button type="button" className="tp5-arexbtn tp5-arexbtn--sm" disabled={!gate.ok} style={gate.ok ? undefined : { opacity: 0.5, cursor: 'not-allowed' }} title={gate.ok ? 'AREX lee todos los documentos de la funcionalidad y propone UNA épica con sus historias' : gate.reasons.join(' ')} onClick={generateEpic}><span className="tp5-spark" aria-hidden="true">✨</span>Generar épica</button>
                )}
                {canEdit && !f.epicKey && (
                  <span className="tp5-feat__link">
                    <input className="tp5-input" aria-label="Clave de la épica existente" placeholder="Ligar existente: CUQ-123" value={epicInput[f.key] || ''} onChange={e => setEpicInput(v => ({ ...v, [f.key]: e.target.value }))} />
                    <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--secondary" disabled={!String(epicInput[f.key] || '').trim() || busyHere('linkFeatureEpic')}
                      onClick={async () => { if (await featureCall('linkFeatureEpic', { initiativeId: initiative.id, featureKey: f.key, epicKey: epicInput[f.key] }, 'Épica ligada a la funcionalidad')) setEpicInput(v => ({ ...v, [f.key]: '' })); }}>Ligar</button>
                  </span>
                )}
                {canEdit && f.epicKey && <button type="button" className="tp5-link tp5-link--danger" disabled={busyHere('linkFeatureEpic')} onClick={() => featureCall('linkFeatureEpic', { initiativeId: initiative.id, featureKey: f.key, epicKey: '' }, 'Épica desligada')}>Desligar</button>}
              </span>
            ))}
            {step('Historias', !f.epicKey ? '—' : !epic ? 'Cargando…' : `${stories.length} · ${dor} con DoR${provider ? ` · ${provider} de proveedor` : ''}`, !epic ? 'neutral' : stories.length && dor === stories.length ? 'success' : 'info', f.epicKey && epic && (
              <span className="tp5-feat__acts">
                <button type="button" className="tp5-arexbtn tp5-arexbtn--sm" onClick={() => askArex(`Genera las historias que le faltan a la épica ${f.epicKey}: compara su alcance, criterios y documento fuente con sus historias actuales, propón solo las que faltan con la plantilla del proyecto y guarda la propuesta.`, f.epicKey)}><span className="tp5-spark" aria-hidden="true">✨</span>Faltantes</button>
                {dor < stories.length && <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--secondary" onClick={() => setV5Phase('build')}>Refinar {stories.length - dor}</button>}
              </span>
            ))}
            {step('Casos', !epic ? '—' : `${epic.cases} · ${withCases}/${stories.length} historias`, !epic ? 'neutral' : stories.length && withCases === stories.length ? 'success' : 'info', epic && withCases < stories.length && (
              <span className="tp5-feat__acts"><button type="button" className="tp5-btn tp5-btn--sm tp5-btn--secondary" onClick={() => setV5Phase('build')}>Generar en Construir</button></span>
            ))}
            {step('Plan', 'Pendiente', 'neutral', null)}
          </div>
        )}
        {f.devType && !f.epicKey && !gate.ok && <span className="tp5-subtle tp5-small tp5-feat__why">{gate.reasons.join(' ')}</span>}
      </div>
    );
  };

  /** v5.18.0: "✨ Generar backlog" of a reviewed document or of a document in construction marked
   *  Revisado (same rules, checked again by the server). */
  const backlogControl = (initiative, d) => {
    // v6.0.0: when the document belongs to a functionality with a tipo de desarrollo, its ONE
    // epic is generated from the functionality (header of the group), never per document.
    if (featureOfDeliverable(initiative, d)?.devType) return null;
    const st = backlogById[`${initiative.id}:${d.id}`];
    if (st?.status === 'created') return <span className="tp5-subtle tp5-small">Backlog generado: <strong>{(st.keys || []).join(', ')}</strong></span>;
    if (st?.status === 'pending' && ctx.openArexItem) return <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn tp5-aibtn--ghost" onClick={() => ctx.openArexItem(docRefOf(initiative, d), 'backlog', () => setArexTick(t => t + 1))}>Ver backlog propuesto</button>;
    const gate = backlogGate(d, st, Boolean(roundsById[`${initiative.id}:${d.id}`]?.file));
    return (
      <span style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <button type="button" className="tp5-arexbtn tp5-arexbtn--sm" disabled={!gate.ok}
          title={gate.ok ? 'AREX 5.0 lee el documento revisado y propone una épica con sus historias, o una historia, como borrador' : gate.reasons.join(' ')}
          style={gate.ok ? undefined : { opacity: 0.5, cursor: 'not-allowed' }}
          onClick={() => askArex(`Genera el backlog del documento revisado ${docRefOf(initiative, d)} (purpose backlog): léelo, decide si corresponde una épica con sus historias o una sola historia, usa las plantillas del proyecto y guarda la propuesta.`, `DOC-${String(d.id).toUpperCase()}`)}><span className="tp5-spark" aria-hidden="true">✨</span>Generar backlog</button>
        {/* Disabled buttons do not show tooltips everywhere, so the reasons are written. */}
        {!gate.ok && <span className="tp5-subtle tp5-small">{gate.reasons.join(' ')}</span>}
      </span>
    );
  };
  // v5.11.1: same request for documents in construction and existing reviewed documents.
  const arexAnalyzePrompt = (ref) => `Analiza el avance del documento ${ref} (purpose review): léelo, consulta la base de conocimiento, revisa los hallazgos abiertos de la ronda anterior y guarda la nueva ronda.`;

  // App's askArex also waits for AREX's answer (v5.8.3); the local one is only a fallback.
  const askArex = async (prompt, key) => {
    if (ctx.askArex) return ctx.askArex(prompt, key);
    const n = arexOpenNotice(await openArexChat(prompt)); if (n) addNotification(n);
    return undefined;
  };
  /** v5.10.0: "Borrador" mark of an epic / story AREX created from a REVIEWED document. Its static
   *  analysis was the document's findings report; what is left is the refinement against the
   *  Definition of Ready. The button removes the draft label in Jira. */
  const draftMark = (item) => {
    if (!ctx.newDesign || !item?.draft) return null;
    return (
      <span className="tp5-arexrow" style={{ flex: '0 0 auto' }}>
        <span className="tp5-loz tp5-loz--warning" title="Creado por AREX 5.0 desde un documento revisado (su análisis estático es el reporte de hallazgos). Falta refinarlo contra la Definición de Ready antes de generar casos.">BORRADOR · PENDIENTE DE REFINAMIENTO</span>
        {canEdit && (
          <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm"
            onClick={async () => {
              const res = await invoke('clearArexDraft', { issueKey: item.key }).catch(err => ({ error: err?.message || String(err) }));
              if (res?.error) { addNotification({ type: 'error', title: 'No se pudo marcar', description: res.error }); return; }
              addNotification({ type: 'success', title: `${item.key}: refinamiento completado`, description: 'Cumple la Definición de Ready; ya puedes generar sus casos de prueba.' });
              reloadAll();
            }}>Refinamiento completado (DoR)</button>
        )}
      </span>
    );
  };

  /** v5.10.0: result of the accepted static review of a story (label in Jira). */
  const AE_TONE = { 'Apta': 'success', 'Apta con observaciones': 'warning', 'No apta': 'danger' };
  const aeMark = (item) => (ctx.newDesign && item?.ae
    ? <span className={`tp5-loz tp5-loz--${AE_TONE[item.ae] || 'neutral'}`} style={{ flex: '0 0 auto' }} title="Resultado del análisis estático aceptado">AE: {String(item.ae).toUpperCase()}</span>
    : null);

  /** ✨ buttons of one epic / story row. */
  // v5.17.0: attach the SOURCE document of an epic / story without epic and refine against it.
  const [sourcing, setSourcing] = useState('');
  const refineWithSource = async (key, isEpic, file) => {
    if (!file) return;
    setSourcing(key);
    try {
      const { text, truncated } = await withTimeout(extractKbText(file), 90000, `Leer "${file.name}"`);
      const res = await invoke('saveArexRefSource', { issueKey: key, text, filename: file.name });
      if (!res || res.error) throw new Error(res?.error || 'No se guardó el documento.');
      addNotification({ type: 'success', title: `Documento fuente adjuntado a ${key}`, description: `${text.length.toLocaleString('es-MX')} caracteres${truncated ? ' (los primeros 200 mil)' : ''}. Se abre AREX para refinar contra ese documento.` });
      askArex(`Refina la ${isEpic ? 'épica' : 'historia'} ${key} usando su documento fuente (sourceDocument): léelo completo, agrega los criterios de aceptación, reglas y alcance que el documento tiene y la incidencia no, conserva lo existente y guarda la sugerencia.`, key);
    } catch (err) {
      addNotification({ type: 'error', title: 'No se pudo adjuntar el documento', description: err?.message || String(err) });
    } finally { setSourcing(''); }
  };

  const arexActions = (key, isEpic, item, canSource = false) => {
    if (!ctx.newDesign || !key) return null;
    const k = String(key).toUpperCase();
    const pend = arexPending.filter(p => p.issueKey === k);
    const batch = pend.find(p => p.kind === 'cases');
    const stat = pend.find(p => p.kind === 'static');
    const storiesProp = pend.find(p => p.kind === 'stories');
    const sug = pend.find(p => !['cases', 'static', 'stories'].includes(p.kind));
    const done = () => setArexTick(t => t + 1);
    return (
      <span className="tp5-arexrow" style={{ flex: '0 0 auto' }}>
        {batch && ctx.openArexItem && <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn tp5-aibtn--ghost" onClick={() => ctx.openArexItem(k, 'cases', done)}>Ver {batch.count || ''} casos propuestos</button>}
        {storiesProp && ctx.openArexItem && <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn tp5-aibtn--ghost" onClick={() => ctx.openArexItem(k, 'stories', done)}>Ver {storiesProp.count || ''} historias propuestas</button>}
        {/* v5.19.0: an epic can (re)generate the stories it still needs, e.g. after refining it. */}
        {isEpic && (
          <button type="button" className="tp5-arexbtn tp5-arexbtn--sm" title="AREX 5.0 propone las historias que le faltan a la épica (por ejemplo, después de refinarla), sin duplicar las que ya tiene; tú eliges cuáles crear"
            onClick={() => askArex(`Genera las historias que le faltan a la épica ${k}: compara su alcance, criterios y documento fuente con sus historias actuales, propón solo las que faltan con la plantilla del proyecto y guarda la propuesta.`, k)}><span className="tp5-spark" aria-hidden="true">✨</span>Generar historias</button>
        )}
        {/* v5.19.0: the static review of a story belongs to 02 Diseñar, not to Construir. */}
        {sug && ctx.openArexItem && <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn tp5-aibtn--ghost" onClick={() => ctx.openArexItem(k, sug.kind, done)}>Revisar sugerencia</button>}
        {!isEpic && (
          <button type="button" className="tp5-arexbtn tp5-arexbtn--sm" title={item?.cases > 0 ? 'AREX 5.0 genera SOLO los casos que le faltan a la historia para cubrir el 100% de sus RN y escenarios y marca para refinar los existentes que estén mal; tú eliges cuáles crear y en qué carpeta' : 'AREX 5.0 genera casos happy path, negativos y de borde / límite que cubren el 100% de las RN y escenarios de la historia; tú eliges cuáles crear y en qué carpeta'}
            onClick={() => askArex(arexPrompts.completeCoverage(k), k)}><span className="tp5-spark" aria-hidden="true">✨</span>{item?.cases > 0 ? 'Completar cobertura' : 'Generar casos'}</button>
        )}
        {canSource && (
          // v5.19.1: "Refinar con 📎" in a pink gradient (it feeds AREX a document AND refines).
          <label className="tp5-btn tp5-btn--sm tp5-aibtn tp5-aibtn--grad" style={{ cursor: sourcing ? 'wait' : 'pointer' }}
            title="Adjunta el documento fuente (.docx, .pdf, .xlsx…) y AREX refina comparando contra él: agrega los criterios, reglas y alcance que falten. Si se generó desde un documento revisado, ✨ Refinar ya lo usa.">
            {sourcing === String(key).toUpperCase() ? 'Leyendo documento…' : <>Refinar con <PaperclipIcon /><span className="tp5-sr-only">documento adjunto</span></>}
            <input type="file" accept={KB_FILE_ACCEPT} hidden disabled={!!sourcing} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; refineWithSource(String(key).toUpperCase(), isEpic, f); }} />
          </label>
        )}
        <button type="button" className="tp5-arexbtn tp5-arexbtn--sm" title={`AREX 5.0 refina la ${isEpic ? 'épica' : 'historia'} con la plantilla del proyecto`}
          onClick={() => askArex(`Refina la ${isEpic ? 'épica' : 'historia'} ${k}: léela, conserva su contenido, ajústala a la plantilla del proyecto y guarda la sugerencia.`, k)}><span className="tp5-spark" aria-hidden="true">✨</span>Refinar</button>
      </span>
    );
  };

  const [groupMode, setGroupMode] = useState(() => {
    // v6.0.0: a new key, so everybody starts once on "Funcionalidad" (their old choice was "Equipo").
    try { return localStorage.getItem('tp_lifecycle_group_v6') || 'feature'; } catch (e) { return 'feature'; }
  });
  const [loadError, setLoadError] = useState('');
  const [expandedId, setExpandedId] = useState(null);
  const [progressById, setProgressById] = useState({});     // initiativeId → figures of phases 3-4
  const [busy, setBusy] = useState('');                      // id of what is being saved/refreshed
  const [editing, setEditing] = useState(null);              // { initiativeId, phaseId, deliverable? }
  const [initiativeForm, setInitiativeForm] = useState(null); // { id?, name, description }
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  // v4.21.0: phases 03 and 04 take several deliverables (epics / Test Plans), added by issue key.
  // Picker of epics / Test Plans (v4.22.0): { initiativeId, phaseId, loading, error, items, selected, search }
  const [picker, setPicker] = useState(null);
  const [openRows, setOpenRows] = useState({});              // "initiativeId:KEY" → expanded?
  // v4.46.0 (5.0): selected phase, initiative search and the ⋯ menu.
  const [v5Phase, setV5Phase] = useState(null);
  const [v5Search, setV5Search] = useState('');
  const [v5Menu, setV5Menu] = useState(false);
  // 5.0 shows one initiative at a time: open the first one when none is selected.
  useEffect(() => {
    if (ctx.newDesign && !expandedId && initiatives.length > 0) setExpandedId(initiatives[0].id);
  }, [ctx.newDesign, expandedId, initiatives]);
  const progressTokenRef = useRef({});                       // initiativeId → latest request of Jira figures
  const refreshedRef = useRef(new Set());                    // initiatives auto-refreshed in this visit

  const notifyError = useCallback((title, error) => {
    addNotification({ type: 'error', title, description: error?.message || String(error || '') });
  }, [addNotification]);

  /**
   * Copies the `report` of each deliverable of `fresh` into the initiative shown on screen,
   * matching deliverables by id. Deliverables only one side knows are left as they are.
   */
  const mergeReports = (fresh) => setInitiatives(prev => prev.map(item => {
    if (item.id !== fresh.id) return item;
    const reports = new Map();
    for (const phase of Object.values(fresh.phases || {})) {
      // v4.33.0: owner and date travel with the report, because the server fills them from it.
      for (const deliverable of phase?.deliverables || []) reports.set(deliverable.id, { report: deliverable.report, owner: deliverable.owner, date: deliverable.date });
    }
    const phases = {};
    for (const [phaseId, phase] of Object.entries(item.phases || {})) {
      phases[phaseId] = {
        ...phase,
        deliverables: (phase?.deliverables || []).map(d => (reports.has(d.id) ? { ...d, ...reports.get(d.id) } : d))
      };
    }
    return { ...item, phases };
  }));

  // Load the initiatives of the project when the tab opens or the project changes.
  useEffect(() => {
    if (!selectedProjectId) return undefined;
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    refreshedRef.current = new Set();
    invoke('getLifecycle', { projectId: selectedProjectId })
      .then(res => {
        if (cancelled) return;
        const list = res?.initiatives || [];
        setInitiatives(list);
        setCanEdit(Boolean(res?.canEdit));
        setPeople(Array.isArray(res?.people) ? res.people : []);
        setMyTeam(res?.myTeam || '');
        // Keep the initiative that was open when "Actualizar" was pressed.
        setExpandedId(prev => (prev && list.some(item => item.id === prev) ? prev : (list.length === 1 ? list[0].id : null)));
      })
      .catch(error => { if (!cancelled) setLoadError(error?.message || String(error)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selectedProjectId, reloadToken]);

  /**
   * "Actualizar" (v4.29.0): forgets the cached Jira figures and reads everything again: the
   * initiatives, the figures of the expanded one and, if it is open, the general timeline.
   * Confluence reports are re-read only when they are older than 15 minutes, as on first load.
   */
  const reloadAll = () => {
    invalidateResolverCache('getLifecycleProgress');
    invalidateResolverCache('getLifecycleCandidates');
    // v4.30.2: the next Jira reads also skip the server's 60-second copies (cycles, pickers).
    freshRef.current = { progress: true, candidates: true, timeline: true };
    setProgressById({});
    setGeneralTimeline({ open: false, loading: false, error: '', data: null });
    setReloadToken(token => token + 1);
  };

  // v4.30.2: plans, cycles, dates or executions changed in another tab while Lifecycle was kept
  // in memory → it is marked stale and refreshes by itself the next time it is shown.
  const staleRef = useRef(false);
  useEffect(() => subscribeToMutations(() => { staleRef.current = true; }), []);
  // v4.31.1: the app's shared refresh button (next to "Buscar Test…") reloads Lifecycle too.
  useEffect(() => {
    if (refreshSignal > 0) reloadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);
  useEffect(() => {
    if (isActive && staleRef.current) {
      staleRef.current = false;
      reloadAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive]);

  const refreshFindings = useCallback(async (initiative, deliverableId, silent) => {
    setBusy(deliverableId || `refresh_${initiative.id}`);
    try {
      let res = await invoke('refreshLifecycleFindings', { projectId: selectedProjectId, initiativeId: initiative.id, deliverableId });
      // v4.23.6: only the reports that were read are copied into what the page shows. Replacing
      // the whole initiative could hide a deliverable saved while Confluence was being read.
      if (res?.initiative) mergeReports(res.initiative);
      // v4.31.0: the server reads 10 reports per call; keep asking until every one is read.
      for (let round = 0; round < 30 && !deliverableId && res?.remaining?.length; round++) {
        res = await invoke('refreshLifecycleFindings', { projectId: selectedProjectId, initiativeId: initiative.id, deliverableIds: res.remaining });
        if (res?.initiative) mergeReports(res.initiative);
      }
    } catch (error) {
      if (!silent) notifyError('No se pudo actualizar el entregable', error);
    } finally {
      setBusy('');
    }
  }, [selectedProjectId, notifyError]);

  /**
   * Loads the Jira figures of an initiative (v4.22.1). Two things make it feel fast:
   *   - the epics (phase 03) and the Test Plans (phase 04) are requested separately and at the
   *     same time, so each phase appears as soon as its own answer arrives and neither waits for
   *     the other;
   *   - it is called directly after epics or plans are added or removed, so the phase never
   *     stays on "Consultando Jira…".
   * `progressTokenRef` identifies the latest request of each initiative: an answer that belongs
   * to an older selection of epics/plans is ignored.
   */
  const loadProgress = useCallback((initiative) => {
    const id = initiative.id;
    const epicKeys = initiative.epicKeys || [];
    const planKeys = initiative.planKeys || [];
    // v4.24.0: stories without an epic travel with the epics (both feed phase 03).
    const storyKeys = initiative.storyKeys || [];
    const hasBuildKeys = epicKeys.length > 0 || storyKeys.length > 0;
    const token = `${epicKeys.join(',')}|${storyKeys.join(',')}|${planKeys.join(',')}`;
    // v4.30.2: after "Actualizar" or a change in another tab, ask the server for fresh data once.
    const fresh = freshRef.current.progress;
    freshRef.current.progress = false;
    progressTokenRef.current[id] = token;
    const apply = (patch) => {
      if (progressTokenRef.current[id] !== token) return;
      setProgressById(prev => ({ ...prev, [id]: { ...(prev[id] || {}), ...patch } }));
    };
    const message = (error) => error?.message || String(error);

    // Start from a clean slate; parts with nothing to ask are complete from the beginning.
    setProgressById(prev => ({
      ...prev,
      [id]: {
        ...(!hasBuildKeys ? { ...EMPTY_PROGRESS, epicsLoaded: true } : {}),
        ...(planKeys.length === 0 ? { plans: [], plansLoaded: true } : {})
      }
    }));
    if (hasBuildKeys) {
      invoke('getLifecycleProgress', { projectId: selectedProjectId, epicKeys, storyKeys, planKeys: [], ...(fresh ? { fresh: true } : {}) })
        .then(res => { const { plans, ...figures } = res || {}; apply({ ...EMPTY_PROGRESS, ...figures, epicsLoaded: true }); })
        .catch(error => apply({ ...EMPTY_PROGRESS, epicsLoaded: true, epicsError: message(error) }));
    }
    if (planKeys.length > 0) {
      invoke('getLifecycleProgress', { projectId: selectedProjectId, epicKeys: [], planKeys, ...(fresh ? { fresh: true } : {}) })
        .then(res => apply({ plans: res?.plans || [], plansLoaded: true }))
        .catch(error => apply({ plans: [], plansLoaded: true, plansError: message(error) }));
    }
  }, [selectedProjectId]);

  // When an initiative is expanded: load its Jira figures and refresh stale Confluence reports.
  useEffect(() => {
    const initiative = initiatives.find(item => item.id === expandedId);
    if (!initiative) return;

    if (!progressById[initiative.id]) loadProgress(initiative);

    if (!refreshedRef.current.has(initiative.id)) {
      refreshedRef.current.add(initiative.id);
      // Findings reports (Confluence) and the Test Plan workbook (Jira attachment) are re-read
      // when what is stored is older than 15 minutes.
      const isStale = (d) => !d.report?.fetchedAt || Date.now() - new Date(d.report.fetchedAt).getTime() > REPORT_FRESH_MS;
      const stale = deliverablesOf(initiative, 'design').some(d => d.kind === 'findings' && d.url && isStale(d)) ||
        deliverablesOf(initiative, 'plan').some(d => d.kind === 'testplan' && d.issueKey && isStale(d));
      if (stale) refreshFindings(initiative, undefined, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedId, initiatives.length, reloadToken]);

  const saveInitiative = async (initiative, busyKey) => {
    setBusy(busyKey);
    try {
      const res = await invoke('saveLifecycleInitiative', { projectId: selectedProjectId, initiative });
      const saved = res.initiative;
      setInitiatives(prev => (prev.some(item => item.id === saved.id)
        ? prev.map(item => (item.id === saved.id ? saved : item))
        : [saved, ...prev]));
      return saved;
    } catch (error) {
      notifyError('No se pudo guardar', error);
      return null;
    } finally {
      setBusy('');
    }
  };

  /**
   * Sends ONE change of an existing initiative to the server (v4.23.6). The server applies it to
   * the version stored at that moment and answers with the result, so a change made meanwhile by
   * another save, a Confluence refresh or another person is never erased by this one.
   *
   * @param {string} initiativeId - Initiative to change.
   * @param {Object} op - Operation, see src/utils/lifecycleOps.js (type + its fields).
   * @param {string} busyKey - What the UI shows as "busy" while the request runs.
   * @returns {Promise<Object|null>} The stored initiative, or null when the change failed.
   */
  const updateInitiative = async (initiativeId, op, busyKey) => {
    setBusy(busyKey);
    try {
      const res = await invoke('updateLifecycleInitiative', { projectId: selectedProjectId, initiativeId, op });
      const saved = res.initiative;
      setInitiatives(prev => prev.map(item => (item.id === saved.id ? saved : item)));
      return saved;
    } catch (error) {
      notifyError('No se pudo guardar', error);
      return null;
    } finally {
      setBusy('');
    }
  };

  const handleSaveInitiativeForm = async () => {
    const form = initiativeForm;
    const existing = initiatives.find(item => item.id === form.id);
    // Epics, Test Plans and deliverables are not part of this form (v4.22.2): an existing
    // initiative only changes its name and description, so nothing else can be overwritten.
    const saved = existing
      ? await updateInitiative(existing.id, { type: 'info', name: form.name.trim(), description: form.description.trim() }, 'initiative')
      : await saveInitiative({ phases: emptyPhases(), name: form.name.trim(), description: form.description.trim() }, 'initiative');
    if (saved) {
      setInitiativeForm(null);
      setExpandedId(saved.id);
      loadProgress(saved);
    }
  };

  const handleSaveDeliverable = async (initiative, phaseId, deliverableIn) => {
    // v5.13.1: the document file text travels apart (never inside the initiative).
    const { _docFile: docFile, _openReport: _ignored, ...deliverable } = deliverableIn || {};
    const idsBefore = new Set(deliverablesOf(initiative, phaseId).map(x => x.id));
    // Only this deliverable travels to the server (v4.23.6); the rest of the initiative is
    // taken from what is stored, so reports added meanwhile are kept.
    const saved = await updateInitiative(initiative.id, { type: 'upsertDeliverable', phaseId, deliverable }, 'deliverable');
    if (!saved) return;
    setEditing(null);
    if (docFile?.text) {
      const target = deliverable.id ? { id: deliverable.id } : deliverablesOf(saved, phaseId).find(x => !idsBefore.has(x.id));
      if (target) {
        const res = await invoke('saveArexDocFile', { docRef: `TPDOC:${String(selectedProjectId)}:${saved.id}:${target.id}`, text: docFile.text, filename: docFile.filename }).catch(err => ({ error: err?.message || String(err) }));
        if (res?.error) addNotification({ type: 'error', title: 'El documento se guardó, pero no su archivo', description: res.error });
        else { addNotification({ type: 'success', title: `Archivo cargado: ${docFile.filename}`, description: 'AREX lo usará en la siguiente ronda y verificará las evidencias contra él.' }); setArexTick(t => t + 1); }
      }
    }
    // A new or re-linked findings report is read from Confluence right away.
    if (deliverable.kind === 'findings') {
      const target = deliverablesOf(saved, phaseId).find(item => item.url === deliverable.url && !item.report);
      if (target) refreshFindings(saved, target.id, false);
    }
    // The Test Plan is evaluated again after every save: the Jira issue or the defect-management
    // link (element 16) may have changed.
    if (deliverable.kind === 'testplan') {
      const target = deliverablesOf(saved, phaseId).find(item =>
        item.kind === 'testplan' && (deliverable.id ? item.id === deliverable.id : item.issueKey === deliverable.issueKey && !item.report));
      if (target) refreshFindings(saved, target.id, false);
    }
    // v6.1.0: the saved initiative and the id of the deliverable (new or edited), for follow-ups.
    const savedId = deliverable.id || deliverablesOf(saved, phaseId).find(x => !idsBefore.has(x.id))?.id || null;
    return { saved, id: savedId };
  };

  /**
   * Opens the picker of a phase and loads what can be added: the epics of the project (phase 03)
   * or its Test Plans (phase 04). They come from Jira, so nobody has to type keys.
   */
  const openPicker = async (initiative, phase, field) => {
    // `field` (v4.24.0) is the list being filled: 'epicKeys' or 'storyKeys' in phase 03,
    // 'planKeys' in phase 04.
    const base = { initiativeId: initiative.id, phaseId: phase.id, field, loading: true, error: '', items: [], selected: [], search: '', max: 0 };
    setPicker(base);
    try {
      const fresh = freshRef.current.candidates;
      freshRef.current.candidates = false;
      const res = await invoke('getLifecycleCandidates', { projectId: selectedProjectId, ...(fresh ? { fresh: true } : {}) });
      const source = {
        epicKeys: [res?.epics, res?.maxEpics],
        storyKeys: [res?.stories, res?.maxStories],
        planKeys: [res?.plans, res?.maxPlans]
      }[field] || [[], 0];
      setPicker(prev => (prev && prev.initiativeId === base.initiativeId && prev.phaseId === base.phaseId && prev.field === field
        ? { ...prev, loading: false, items: source[0] || [], max: source[1] || 20 }
        : prev));
    } catch (error) {
      setPicker(prev => (prev ? { ...prev, loading: false, error: error?.message || String(error) } : prev));
    }
  };

  /**
   * Adds the items chosen in the picker to the initiative.
   * `field` is the list that stores them: 'epicKeys' / 'storyKeys' (phase 03) or 'planKeys' (phase 04).
   */
  const handleAddSelected = async (initiative, field) => {
    const current = initiative[field] || [];
    const chosen = (picker?.selected || []).filter(key => !current.includes(key));
    if (chosen.length === 0) return;
    const saved = await updateInitiative(initiative.id, { type: 'addKeys', field, keys: chosen }, 'keys');
    if (saved) {
      setPicker(null);
      loadProgress(saved); // read the figures again with the new selection
    }
  };

  /** Removes an epic or a Test Plan from the initiative. Nothing is changed in Jira. */
  const handleRemoveKey = async (initiative, field, key) => {
    const saved = await updateInitiative(initiative.id, { type: 'removeKey', field, key }, `remove_${key}`);
    if (saved) loadProgress(saved);
  };

  const toggleRow = (initiativeId, key) =>
    setOpenRows(prev => ({ ...prev, [`${initiativeId}:${key}`]: !prev[`${initiativeId}:${key}`] }));

  const handleRemoveDeliverable = (initiative, phaseId, deliverableId) =>
    updateInitiative(initiative.id, { type: 'removeDeliverable', phaseId, deliverableId }, deliverableId);

  const handleDeleteInitiative = async (initiativeId) => {
    setBusy(`delete_${initiativeId}`);
    try {
      await invoke('deleteLifecycleInitiative', { projectId: selectedProjectId, initiativeId });
      setInitiatives(prev => prev.filter(item => item.id !== initiativeId));
      setConfirmDeleteId(null);
    } catch (error) {
      notifyError('No se pudo eliminar la iniciativa', error);
    } finally {
      setBusy('');
    }
  };

  // ── Rendering helpers ──────────────────────────────────────────────────────────────────────

  const renderStepper = (initiative, progress) => (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${PHASES.length}, minmax(0, 1fr))`, gap: '6px' }}>
      {PHASES.map(phase => {
        const status = phaseStatus(initiative, phase, progress);
        const color = status === 'delivered' ? '#1F845A' : status === 'in_progress' ? 'var(--jira-blue, #0C66E4)' : 'var(--jira-border, #DCDFE4)';
        return (
          <div key={phase.id} style={{ borderTop: `4px solid ${color}`, paddingTop: '6px', minWidth: 0 }}>
            <div style={{ fontSize: '0.7rem', color: 'var(--jira-subtle, #626F86)', fontWeight: 600 }}>{phase.number} · {phase.subtitle}</div>
            <div style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--jira-text, #172B4D)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{phase.title}</div>
            <Lozenge status={status} />
          </div>
        );
      })}
    </div>
  );

  const renderDeliverable = (initiative, phase, deliverable) => {
    const isEditing = editing && editing.initiativeId === initiative.id && editing.deliverable?.id === deliverable.id;
    if (isEditing) {
      return (
        <DeliverableForm key={deliverable.id} phase={phase} initial={deliverable} saving={busy === 'deliverable'}
          onCancel={() => setEditing(null)} onSave={(form) => handleSaveDeliverable(initiative, phase.id, { ...form, id: deliverable.id })} />
      );
    }
    // v4.31.0: findings reports and the Test Plan start COLLAPSED (one line with their totals) so
    // a phase with many documents stays readable; ▸ opens one, "Expandir todos" opens them all.
    const collapsible = deliverable.kind === 'findings' || deliverable.kind === 'testplan';
    const docOpen = !collapsible || Boolean(openRows[`${initiative.id}:doc:${deliverable.id}`]);
    const totals = deliverable.report?.totals;
    const oneLine = deliverable.kind === 'findings'
      ? (totals ? `${totals.total} hallazgos · ${totals.open} abiertos${deliverable.report.maturityPct != null ? ` · madurez ${deliverable.report.maturityPct}%` : ''}` : (deliverable.report?.error ? 'No se pudo leer el reporte' : 'Sin leer'))
      : (deliverable.report?.compliancePct != null ? `Cumplimiento ${deliverable.report.compliancePct}%` : 'Sin evaluar');
    return (
      <div key={deliverable.id} style={{ ...styles.card, padding: '10px 12px', marginTop: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {collapsible && (
            <button type="button" onClick={() => toggleRow(initiative.id, `doc:${deliverable.id}`)} aria-expanded={docOpen}
              title={docOpen ? 'Contraer' : 'Expandir'} style={{ ...styles.linkBtn, color: 'var(--jira-subtle, #626F86)', width: '12px' }}>
              {docOpen ? '▾' : '▸'}
            </button>
          )}
          <strong style={{ fontSize: '0.88rem', color: 'var(--jira-text, #172B4D)' }}>{deliverable.name}</strong>
          {deliverable.docType && <span className="ads-lozenge ads-lozenge-subtle" style={{ fontSize: '10px' }}>{deliverable.docType}</span>}
          {/* v4.34.0: name of the reviewed Confluence document, read from the report. */}
          {deliverable.kind === 'findings' && reportDocumentName(deliverable.report) && (
            <span style={styles.muted}>Documento: {reportDocumentName(deliverable.report)}</span>
          )}
          {TEAM_LABELS[teamOfDeliverable(deliverable)] && <span className="ads-lozenge ads-lozenge-brand" style={{ fontSize: '10px' }}>{TEAM_LABELS[teamOfDeliverable(deliverable)]}</span>}
          <Lozenge status={deliverable.status} />
          <span style={styles.muted}>
            {[deliverable.owner, deliverable.date].filter(Boolean).join(' · ')}
          </span>
          {collapsible && !docOpen && (
            <span style={{ ...styles.muted, fontWeight: 600, color: totals?.open > 0 ? '#AE2A19' : 'var(--jira-subtle, #626F86)' }}>{oneLine}</span>
          )}
          <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: '12px' }}>
            {deliverable.url && <button type="button" style={styles.linkBtn} onClick={() => openLink(deliverable.url)}>{deliverable.kind === 'findings' ? 'Abrir en Confluence ↗' : 'Abrir ↗'}</button>}
            {(deliverable.kind === 'findings' || deliverable.kind === 'testplan') && (
              <button type="button" style={styles.linkBtn} disabled={!!busy} onClick={() => refreshFindings(initiative, deliverable.id, false)}>
                {busy === deliverable.id ? 'Leyendo…' : 'Actualizar'}
              </button>
            )}
            {canEdit && <button type="button" style={styles.linkBtn} onClick={() => setEditing({ initiativeId: initiative.id, phaseId: phase.id, deliverable })}>Editar</button>}
            {canEdit && <button type="button" style={{ ...styles.linkBtn, color: '#AE2A19' }} disabled={!!busy} onClick={() => handleRemoveDeliverable(initiative, phase.id, deliverable.id)}>Quitar</button>}
          </span>
        </div>
        {deliverable.kind === 'testplan' && docOpen && (
          <div style={{ marginTop: '10px' }}>
            <TestPlanSummary report={deliverable.report} />
            {deliverable.report?.fetchedAt && (
              <div style={{ ...styles.muted, marginTop: '4px' }}>
                {deliverable.report.fileName ? `Excel evaluado: ${deliverable.report.fileName} (adjunto en ${deliverable.report.issueKey}` : `Incidencia: ${deliverable.report.issueKey}`}
                {deliverable.report.fileCreated ? `, subido el ${formatDateTime(deliverable.report.fileCreated)}` : ''}
                {deliverable.report.fileName ? ')' : ''}
                {` · Evaluado: ${formatDateTime(deliverable.report.fetchedAt)}`}
              </div>
            )}
          </div>
        )}
        {deliverable.kind === 'findings' && docOpen && (
          <div style={{ marginTop: '10px' }}>
            <FindingsSummary report={deliverable.report} />
            {deliverable.report?.fetchedAt && (
              <div style={{ ...styles.muted, marginTop: '4px' }}>
                Leído de Confluence: {formatDateTime(deliverable.report.fetchedAt)}
                {deliverable.report.pageUpdatedAt ? ` · Página editada: ${formatDateTime(deliverable.report.pageUpdatedAt)}` : ''}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  /** Name of the person who added a deliverable, from the editors list (v4.24.0). */
  const authorName = (accountId) => {
    if (!accountId) return '';
    return people.find(person => person.accountId === accountId)?.displayName || 'Otro usuario';
  };

  const changeGroupMode = (mode) => {
    setGroupMode(mode);
    try { localStorage.setItem('tp_lifecycle_group_v6', mode); } catch (e) { /* private window: not remembered */ }
  };

  /** Team of a person from the team lists in Settings ('' when unknown). */
  const teamOfPerson = (accountId) => (accountId ? (people.find(person => person.accountId === accountId)?.team || '') : '');

  /**
   * v5.5.3: team of a findings report. The team chosen in the form wins; a report saved without
   * one (e.g. added before its author was put in a team in Settings › Equipos) now follows the
   * CURRENT team of the person who added it, instead of staying "Sin equipo" forever.
   */
  const teamOfDeliverable = (d) => (TEAM_LABELS[d?.team] ? d.team : teamOfPerson(d?.createdBy));

  /**
   * v5.5.3: names of the people behind a "Sin equipo" group, so the admin knows exactly whom to
   * add in Settings › Equipos. `userOf` gives { id, label } of each item.
   */
  const peopleWithoutTeam = (items, userOf) => [...new Set(items.map(i => userOf(i)).filter(u => u && u.id).map(u => u.label))].slice(0, 8);
  const noTeamNote = (names) => (names.length
    ? `Sin equipo en Configuración › Equipos: ${names.join(', ')}`
    : 'No se sabe quién los agregó o informó');

  /** Opens or closes one group of a phase. Groups are open until the user closes them. */
  const toggleGroup = (key) => setCollapsedGroups(prev => ({ ...prev, [key]: !prev[key] }));

  /**
   * Lists the items of a phase grouped by team, by user, or not at all (v4.24.0; collapsible and
   * shared by phases 02 and 03 since v4.25.0). The same "Agrupar por" choice applies to both.
   *
   * @param {Object} initiative
   * @param {string} phaseId - Used to remember which groups are closed.
   * @param {Object[]} items - What to list.
   * @param {Object} options
   * @param {(item) => string} options.teamOf - Team id of an item ('' = no team).
   * @param {(item) => {id: string, label: string}} options.userOf - Person of an item.
   * @param {(item) => JSX.Element} options.renderItem - One row/card.
   * @param {string} options.noun / options.nounPlural - "reporte" / "reportes", shown in headers.
   * @param {(items) => JSX.Element} [options.groupExtra] - Extra info in a group header.
   */
  const renderGroups = (initiative, phaseId, items, { teamOf, userOf, renderItem, noun, nounPlural, groupExtra, headerExtra }) => {
    if (items.length === 0) return null;
    const groups = new Map();
    const add = (id, label, item) => {
      if (!groups.has(id)) groups.set(id, { id, label, items: [] });
      groups.get(id).items.push(item);
    };
    for (const item of items) {
      if (groupMode === 'team') {
        const team = TEAM_LABELS[teamOf(item)] ? teamOf(item) : '';
        add(team, team ? TEAM_LABELS[team] : 'Sin equipo', item);
      } else if (groupMode === 'user') {
        const user = userOf(item);
        add(user.id, user.label, item);
      } else {
        add('all', '', item);
      }
    }
    const ordered = [...groups.values()];
    if (groupMode === 'team') ordered.sort((a, b) => TEAM_ORDER.indexOf(a.id) - TEAM_ORDER.indexOf(b.id));
    // People alphabetically; items without a known person at the end.
    if (groupMode === 'user') ordered.sort((a, b) => (!a.id) - (!b.id) || a.label.localeCompare(b.label));

    return (
      <>
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', margin: '8px 0 4px' }}>
          <span style={styles.muted}>Agrupar por:</span>
          {GROUP_MODES.map(mode => (
            <button key={mode.id} type="button" onClick={() => changeGroupMode(mode.id)} aria-pressed={groupMode === mode.id}
              className={groupMode === mode.id ? 'ads-lozenge ads-lozenge-brand' : 'ads-lozenge ads-lozenge-subtle'}
              style={{ border: 'none', cursor: 'pointer', fontSize: '11px' }}>
              {mode.label}
            </button>
          ))}
          {/* Total always visible, so nobody thinks a document vanished inside a closed group. */}
          <span style={styles.muted}>· {items.length} {items.length === 1 ? noun : nounPlural} en total</span>
          {headerExtra}
        </div>
        {ordered.map(group => {
          if (!group.label) return <div key="all">{group.items.map(renderItem)}</div>;
          const key = `${initiative.id}:${phaseId}:${groupMode}:${group.id || 'none'}`;
          const open = !collapsedGroups[key];
          return (
            <div key={key} style={{ marginTop: '8px' }}>
              <button type="button" onClick={() => toggleGroup(key)} aria-expanded={open}
                style={{ border: 'none', background: 'none', padding: '2px 0', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem', fontWeight: 700, color: 'var(--jira-text, #172B4D)' }}>
                <span style={{ color: 'var(--jira-subtle, #626F86)', width: '12px' }}>{open ? '▾' : '▸'}</span>
                {group.label}
                <span style={{ ...styles.muted, fontWeight: 400 }}>({group.items.length} {group.items.length === 1 ? noun : nounPlural})</span>
              </button>
              {groupExtra && <span style={{ marginLeft: '8px' }}>{groupExtra(group.items)}</span>}
              {groupMode === 'team' && !group.id && <div style={{ ...styles.muted, margin: '2px 0 4px 18px' }}>{noTeamNote(peopleWithoutTeam(group.items, userOf))}</div>}
              {open && group.items.map(renderItem)}
            </div>
          );
        })}
      </>
    );
  };

  /** Opens (true) or closes (false) every document of a phase at once (v4.31.0). */
  const setAllDocs = (initiative, phaseId, open) => setOpenRows(prev => {
    const next = { ...prev };
    for (const deliverable of deliverablesOf(initiative, phaseId)) next[`${initiative.id}:doc:${deliverable.id}`] = open;
    return next;
  });

  /**
   * Phase 02 counters (v4.32.0): the same kind of row phase 04 "Ejecutar" opens with, added up
   * from the findings reports already loaded with each document. It costs no extra request.
   */
  const renderDesignCounters = (initiative, phase) => {
    const totals = designTotals(deliverablesOf(initiative, phase.id));
    const state = designState(totals);
    return (
      <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '10px' }}>
        <Metric value={totals.documents} label="Documentos" />
        <div style={{ minWidth: '120px' }}>
          <div style={{ marginBottom: '4px' }}>
            <span style={{ display: 'inline-block', fontSize: '0.72rem', fontWeight: 700, color: state.color, background: state.background, borderRadius: '3px', padding: '1px 6px', whiteSpace: 'nowrap' }}>{state.label}</span>
          </div>
          <div style={styles.muted}>Estado general</div>
        </div>
        <Metric value={totals.total} label="Hallazgos" />
        <Metric value={totals.open} label="Abiertos" color={totals.open > 0 ? '#C9372C' : '#216E4E'} />
        <Metric value={totals.closed} label="Cerrados" color="#216E4E" />
        <Metric value={totals.seriousOpen} label="Críticos / altos abiertos" color={totals.seriousOpen > 0 ? '#AE2A19' : undefined} />
        <Metric value={`${totals.delivered} / ${totals.documents}`} label="Entregados / total" />
        {totals.unread > 0 && <Metric value={totals.unread} label="Sin leer de Confluence" color="#B65C02" />}
        {totals.maturityAvg !== null && <Metric value={`${totals.maturityAvg}%`} label="Madurez promedio" />}
        <div style={{ minWidth: '150px', flex: '0 1 220px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', ...styles.muted }}>
            <span>Hallazgos cerrados</span><strong style={{ color: 'var(--jira-text, #172B4D)' }}>{totals.closedPct}%</strong>
          </div>
          <Bar value={totals.closedPct} color="#1F845A" />
        </div>
      </div>
    );
  };

  /** Phase 02: the reviewed documents, grouped by the team chosen on each one or by who added it. */
  const renderGroupedDeliverables = (initiative, phase) => renderGroups(initiative, phase.id, deliverablesOf(initiative, phase.id), {
    headerExtra: deliverablesOf(initiative, phase.id).length > 1 && (
      <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: '12px' }}>
        <button type="button" style={styles.linkBtn} onClick={() => setAllDocs(initiative, phase.id, true)}>Expandir todos</button>
        <button type="button" style={styles.linkBtn} onClick={() => setAllDocs(initiative, phase.id, false)}>Contraer todos</button>
      </span>
    ),
    teamOf: (deliverable) => teamOfDeliverable(deliverable),
    userOf: (deliverable) => ({ id: deliverable.createdBy || '', label: authorName(deliverable.createdBy) || 'Sin registro de quién lo agregó' }),
    renderItem: (deliverable) => renderDeliverable(initiative, phase, deliverable),
    noun: 'reporte',
    nounPlural: 'reportes'
  });

  /** Row header shared by epics and Test Plans: expand arrow, key (opens Jira), title, and "Quitar". */
  const renderItemHeader = (initiative, field, item, children, extra) => {
    const open = Boolean(openRows[`${initiative.id}:${item.key}`]);
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <button type="button" onClick={() => toggleRow(initiative.id, item.key)} aria-expanded={open}
          title={open ? 'Ocultar detalle' : 'Ver detalle'}
          style={{ ...styles.linkBtn, color: 'var(--jira-subtle, #626F86)', width: '14px' }}>
          {open ? '▾' : '▸'}
        </button>
        {field === 'planKeys' && item.summary ? (
          // Test Plans are known by name: the name itself opens Jira, no key shown.
          <button type="button" style={{ ...styles.linkBtn, fontWeight: 700, fontSize: '0.88rem' }} title="Abrir en Jira" onClick={() => openLink(`/browse/${item.key}`)}>{item.summary}</button>
        ) : (
          <>
            <button type="button" style={{ ...styles.linkBtn, fontWeight: 700 }} onClick={() => openLink(`/browse/${item.key}`)}>{item.key}</button>
            <strong style={{ fontSize: '0.88rem', color: 'var(--jira-text, #172B4D)' }}>{item.summary || ''}</strong>
          </>
        )}
        {extra}
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: '12px', alignItems: 'center' }}>
          {children}
          {canEdit && (
            <button type="button" style={{ ...styles.linkBtn, color: '#AE2A19' }} disabled={!!busy}
              onClick={() => handleRemoveKey(initiative, field, item.key)}>Quitar</button>
          )}
        </span>
      </div>
    );
  };

  /**
   * Picker to add epics (phase 03) or Test Plans (phase 04): a searchable list with checkboxes
   * and "select all". Items already in the initiative are not offered again.
   */
  const renderPicker = (initiative, phase, field, noun) => {
    if (!picker || picker.initiativeId !== initiative.id || picker.phaseId !== phase.id || picker.field !== field) return null;
    const current = initiative[field] || [];
    const search = picker.search.trim().toLowerCase();
    const available = picker.items.filter(item => !current.includes(item.key));
    const visible = available.filter(item => !search || `${item.key} ${item.summary}`.toLowerCase().includes(search));
    const room = Math.max(0, (picker.max || 0) - current.length);
    const allVisibleSelected = visible.length > 0 && visible.every(item => picker.selected.includes(item.key));
    const toggle = (key) => setPicker(prev => ({
      ...prev,
      selected: prev.selected.includes(key) ? prev.selected.filter(item => item !== key) : [...prev.selected, key]
    }));
    // "Select all" works on what the search shows, and never goes over the limit of the initiative.
    const toggleAll = () => setPicker(prev => {
      const visibleKeys = visible.map(item => item.key);
      if (allVisibleSelected) return { ...prev, selected: prev.selected.filter(key => !visibleKeys.includes(key)) };
      return { ...prev, selected: [...new Set([...prev.selected, ...visibleKeys])].slice(0, room) };
    });
    const overLimit = picker.selected.length > room;
    // v4.30.3: stories can also be found BY KEY in Jira when they are not in the list.
    const typedKey = String(picker.search || '').trim().toUpperCase();
    const canLookUp = field === 'storyKeys' && /^[A-Z][A-Z0-9_]*-\d+$/.test(typedKey) &&
      !picker.items.some(item => item.key === typedKey) && !current.includes(typedKey);
    const lookUp = async () => {
      setPicker(prev => ({ ...prev, lookingUp: true, lookupMessage: '' }));
      try {
        const res = await invoke('findLifecycleStory', { projectId: selectedProjectId, key: typedKey });
        setPicker(prev => {
          if (!prev) return prev;
          if (!res?.story) return { ...prev, lookingUp: false, lookupMessage: res?.error || 'No se encontró la historia.' };
          return {
            ...prev,
            lookingUp: false,
            lookupMessage: res.story.parentKey ? `${res.story.key} pertenece a la épica ${res.story.parentKey}; se agrega igualmente como historia suelta.` : '',
            items: [res.story, ...prev.items.filter(item => item.key !== res.story.key)],
            selected: prev.selected.includes(res.story.key) ? prev.selected : [...prev.selected, res.story.key]
          };
        });
      } catch (error) {
        setPicker(prev => (prev ? { ...prev, lookingUp: false, lookupMessage: error?.message || String(error) } : prev));
      }
    };
    return (
      <div style={{ ...styles.card, padding: '12px', marginTop: '8px', background: 'var(--jira-bg-app, #F7F8F9)' }}>
        {picker.loading && <div style={styles.muted}>Consultando {noun} del proyecto…</div>}
        {picker.error && <div style={{ ...styles.muted, color: '#AE2A19' }}>No se pudo consultar Jira: {picker.error}</div>}
        {!picker.loading && !picker.error && (
          <>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '8px' }}>
              <input style={{ ...styles.input, width: '260px' }} autoFocus value={picker.search} placeholder={`Buscar ${noun} por clave o nombre`}
                onChange={(event) => setPicker(prev => ({ ...prev, search: event.target.value }))} />
              <label style={{ ...styles.muted, display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: visible.length ? 'pointer' : 'default' }}>
                <input type="checkbox" checked={allVisibleSelected} disabled={visible.length === 0} onChange={toggleAll} />
                Seleccionar todas ({visible.length})
              </label>
              <span style={{ ...styles.muted, marginLeft: 'auto' }}>{picker.selected.length} seleccionadas</span>
            </div>
            <div style={{ maxHeight: '240px', overflowY: 'auto', border: '1px solid var(--jira-border, #DCDFE4)', borderRadius: '6px', background: 'var(--jira-surface, #FFFFFF)' }}>
              {canLookUp && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 10px', borderBottom: '1px solid var(--jira-border, #DCDFE4)', fontSize: '0.82rem' }}>
                  <span style={styles.muted}>{typedKey} no está en la lista.</span>
                  <button type="button" style={styles.linkBtn} disabled={picker.lookingUp} onClick={lookUp}>
                    {picker.lookingUp ? 'Buscando…' : `Buscar ${typedKey} en Jira`}
                  </button>
                </div>
              )}
              {picker.lookupMessage && <div style={{ ...styles.muted, padding: '8px 10px', color: '#974F0C' }}>{picker.lookupMessage}</div>}
              {visible.length === 0 && !canLookUp && (
                <div style={{ ...styles.muted, padding: '10px' }}>
                  {available.length === 0 ? `No hay más ${noun} en el proyecto para agregar.` : 'Nada coincide con la búsqueda.'}
                  {field === 'storyKeys' && ' Escribe la clave de la historia (p. ej. CUQ-123) para buscarla en Jira.'}
                </div>
              )}
              {visible.map(item => (
                <label key={item.key} style={{ display: 'flex', gap: '8px', alignItems: 'center', padding: '6px 10px', borderBottom: '1px solid var(--jira-border, #DCDFE4)', fontSize: '0.82rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={picker.selected.includes(item.key)} onChange={() => toggle(item.key)} />
                  <strong style={{ flex: '0 0 auto', color: 'var(--jira-blue, #0C66E4)' }}>{item.key}</strong>
                  <span style={{ flex: '1 1 0', minWidth: 0, color: 'var(--jira-text, #172B4D)' }}>{item.summary}</span>
                  <span style={{ flex: '0 0 auto', ...styles.muted }}>{item.status}</span>
                </label>
              ))}
            </div>
            {overLimit && <div style={{ ...styles.muted, color: '#AE2A19', marginTop: '6px' }}>Solo caben {room} más en esta iniciativa. Quita algunas de la selección.</div>}
          </>
        )}
        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '10px' }}>
          <button type="button" className="btn-secondary" disabled={busy === 'keys'} onClick={() => setPicker(null)}>Cancelar</button>
          <button type="button" className="btn-primary" disabled={picker.loading || picker.selected.length === 0 || overLimit || busy === 'keys'}
            onClick={() => handleAddSelected(initiative, field)}>
            {busy === 'keys' ? 'Agregando…' : `Agregar ${picker.selected.length || ''} ${noun}`.replace('  ', ' ')}
          </button>
        </div>
      </div>
    );
  };

  /** Coloured bar of executions: passed / failed / blocked over the total. */
  const renderRunsBar = (runs) => {
    const total = runs.total || 0;
    const width = (value) => `${total > 0 ? (value / total) * 100 : 0}%`;
    return (
      <div style={{ display: 'flex', height: '6px', borderRadius: '3px', overflow: 'hidden', background: 'var(--jira-bg-subtle, #F1F2F4)', minWidth: '120px', flex: '1 1 160px' }}
        title={`Passed ${runs.passed} · Failed ${runs.failed} · Blocked ${runs.blocked} · Sin ejecutar ${(runs.notRun || 0) + (runs.other || 0)}`}>
        <div style={{ width: width(runs.passed), background: '#1F845A' }} />
        <div style={{ width: width(runs.failed), background: '#C9372C' }} />
        <div style={{ width: width(runs.blocked), background: '#B65C02' }} />
      </div>
    );
  };

  // Phase 03 "Construir": the epics chosen for the initiative. The phase shows the totals (epics,
  // stories, test cases) and a general status based on the executions linked to them; the list
  // of epics is one compact line each, without story detail.
  const renderBuildPhase = (initiative, phase, progress) => {
    const epicKeys = initiative.epicKeys || [];
    const storyKeys = initiative.storyKeys || [];
    const form = renderPicker(initiative, phase, 'epicKeys', 'épicas') || renderPicker(initiative, phase, 'storyKeys', 'historias');
    if (epicKeys.length === 0 && storyKeys.length === 0) {
      return <>{!form && <div style={styles.muted}>Sin épicas ni historias registradas. Agrega las épicas de la iniciativa, o las historias que no tienen épica, para ver su estado.</div>}{form}</>;
    }
    if (!progress?.epicsLoaded) return <><div style={styles.muted}>Consultando Jira…</div>{form}</>;
    if (progress.epicsError) return <><div style={{ ...styles.muted, color: '#AE2A19' }}>{progress.epicsError}</div>{form}</>;
    const coverage = pct(progress.storiesWithCases, progress.stories);
    const noRuns = EMPTY_RUNS;
    // Older cached answers have no per-epic breakdown: fall back to one row per key.
    const epics = (progress.epics && progress.epics.length > 0) ? progress.epics : epicKeys.map(key => ({ key, stories: 0, storiesWithCases: 0, cases: 0, runs: noRuns }));
    // v4.24.0: stories without an epic, one row each.
    const looseStories = (progress.looseStories && progress.looseStories.length > 0) ? progress.looseStories : storyKeys.map(key => ({ key, cases: 0, runs: noRuns }));
    // v4.27.0: stories WITHOUT test cases (inside the epics and among the stories without epic).
    const storiesWithoutCases = epics.reduce((sum, epic) => sum + (epic.storyList || []).filter(st => !st.cases).length, 0) +
      looseStories.filter(story => !story.cases).length;
    // "Solo historias sin casos": keeps only those stories (and the epics that have any).
    const noCasesOnly = Boolean(openRows[`${initiative.id}:nocases`]);

    // One list for phase 03: epics first, then the stories added without an epic.
    const buildItems = [
      ...epics.map(epic => ({ ...epic, kind: 'epic' })),
      ...looseStories.map(story => ({ ...story, kind: 'story' }))
    ].filter(item => !noCasesOnly || (item.kind === 'epic'
      ? (item.storyList || []).some(st => !st.cases)
      : !item.cases));

    /** Stories of an epic, shown when the epic is opened (or always with the filter on). */
    const renderEpicStories = (epic) => {
      const list = (epic.storyList || []).filter(st => !noCasesOnly || !st.cases);
      if (list.length === 0) {
        return <div style={{ ...styles.muted, padding: '4px 0 8px 46px' }}>{noCasesOnly ? 'Todas sus historias tienen casos.' : 'Esta épica no tiene historias.'}</div>;
      }
      return list.map(story => (
        <div key={story.key} style={{ display: 'flex', gap: '10px', alignItems: 'center', padding: '5px 0 5px 46px', borderBottom: '1px dotted var(--jira-border, #DCDFE4)', fontSize: '0.8rem', flexWrap: 'wrap' }}>
          <button type="button" style={{ ...styles.linkBtn, flex: '0 0 auto' }} onClick={() => openLink(`/browse/${story.key}`)}>{story.key}</button>
          <span style={{ flex: '1 1 180px', minWidth: 0, color: 'var(--jira-text, #172B4D)' }}>{story.summary || ''}</span>
          {story.status && <span style={{ flex: '0 0 auto', ...styles.muted }}>{story.status}</span>}
          {story.cases > 0
            ? <span style={{ flex: '0 0 auto', ...styles.muted }}>{story.cases} {story.cases === 1 ? 'caso' : 'casos'} QA</span>
            : <span className="ads-lozenge" style={{ flex: '0 0 auto', fontSize: '10px', background: '#FFECEB', color: '#AE2A19' }}>{story.uatCases ? 'Sin casos QA' : 'Sin casos'}</span>}
          {story.uatCases > 0 && <span style={{ flex: '0 0 auto', ...styles.muted }}>{story.uatCases} UAT</span>}
          <StateTag runs={story.runs || noRuns} />
          {draftMark(story)}
          {aeMark(story)}
          {/* v6.0.0: validation story of what the provider delivers (reception tests). */}
          {ctx.newDesign && story.provider && <span className="tp5-loz tp5-loz--brand" style={{ flex: '0 0 auto' }} title="Historia de validación de lo que entrega el proveedor (pruebas de recepción en Liverpool); el proveedor lleva su desarrollo en su propio Jira">VALIDACIÓN PROVEEDOR</span>}
          {arexActions(story.key, false, story)}
        </div>
      ));
    };
    /** One row of phase 03: an epic (that opens to show its stories) or a story without epic. */
    const renderBuildItem = (item) => {
      const isEpic = item.kind === 'epic';
      const epicOpen = isEpic && (noCasesOnly || Boolean(openRows[`${initiative.id}:story:${item.key}`]));
      const missing = isEpic ? (item.storyList || []).filter(st => !st.cases).length : 0;
      return (
      <div key={`${item.kind}:${item.key}`}>
      <div style={{ display: 'flex', gap: '10px', alignItems: 'center', padding: '7px 0 7px 18px', borderBottom: '1px solid var(--jira-border, #DCDFE4)', fontSize: '0.82rem', flexWrap: 'wrap' }}>
        {isEpic ? (
          <button type="button" onClick={() => toggleRow(initiative.id, `story:${item.key}`)} aria-expanded={epicOpen} disabled={noCasesOnly}
            title={epicOpen ? 'Ocultar historias' : 'Ver historias'}
            style={{ ...styles.linkBtn, color: 'var(--jira-subtle, #626F86)', width: '12px', flex: '0 0 auto' }}>
            {epicOpen ? '▾' : '▸'}
          </button>
        ) : <span style={{ width: '12px', flex: '0 0 auto' }} />}
        <span className="ads-lozenge ads-lozenge-subtle" style={{ fontSize: '10px', flex: '0 0 auto' }}>{isEpic ? 'Épica' : 'Historia'}</span>
        <button type="button" style={{ ...styles.linkBtn, flex: '0 0 auto', fontWeight: 700 }} onClick={() => openLink(`/browse/${item.key}`)}>{item.key}</button>
        <span style={{ flex: '1 1 180px', minWidth: 0, color: 'var(--jira-text, #172B4D)' }}>{item.summary || ''}</span>
        <span style={{ flex: '0 0 auto', ...styles.muted }}>
          {item.kind === 'epic'
            ? `${item.stories} ${item.stories === 1 ? 'historia' : 'historias'} · ${item.cases} casos QA${item.uatCases ? ` · ${item.uatCases} UAT` : ''}`
            : `${item.status ? `${item.status} · ` : ''}${item.cases} ${item.cases === 1 ? 'caso' : 'casos'} QA${item.uatCases ? ` · ${item.uatCases} UAT` : ''}`}
        </span>
        {isEpic && missing > 0 && <span className="ads-lozenge" style={{ flex: '0 0 auto', fontSize: '10px', background: '#FFECEB', color: '#AE2A19' }}>{missing} sin casos</span>}
        {!isEpic && !item.cases && <span className="ads-lozenge" style={{ flex: '0 0 auto', fontSize: '10px', background: '#FFECEB', color: '#AE2A19' }}>Sin casos</span>}
        {groupMode !== 'user' && item.reporter?.displayName && <span style={{ flex: '0 0 auto', ...styles.muted }}>Informador: {item.reporter.displayName}</span>}
        <StateTag runs={item.runs || noRuns} />
        {draftMark(item)}
        {!isEpic && aeMark(item)}
        {ctx.newDesign && !isEpic && item.provider && <span className="tp5-loz tp5-loz--brand" style={{ flex: '0 0 auto' }}>VALIDACIÓN PROVEEDOR</span>}
        {/* v6.0.0: an epic no functionality of 02 Diseñar points to (link it from there). */}
        {ctx.newDesign && isEpic && !featuresOf(initiative).some(f => f.epicKey === item.key) && <span className="tp5-loz tp5-loz--warning" style={{ flex: '0 0 auto' }} title="Ninguna funcionalidad de 02 Diseñar tiene ligada esta épica: lígala con «Ligar existente» en su funcionalidad">SIN DOCUMENTO DE ORIGEN</span>}
        {arexActions(item.key, isEpic, item, true)}
        {canEdit && (
          <button type="button" style={{ ...styles.linkBtn, color: '#AE2A19' }} disabled={!!busy}
            onClick={() => handleRemoveKey(initiative, isEpic ? 'epicKeys' : 'storyKeys', item.key)}>Quitar</button>
        )}
      </div>
      {epicOpen && renderEpicStories(item)}
      </div>
      );
    };
    return (
      <>
        <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Metric value={epicKeys.length} label="Épicas" />
          {storyKeys.length > 0 && <Metric value={storyKeys.length} label="Historias sin épica" />}
          <Metric value={progress.stories} label="Historias" />
          <Metric value={progress.cases} label="Casos de prueba (QA)" />
          {/* v4.51.0: UAT scenarios are an acceptance level of the business: shown apart, not counted in QA's coverage. */}
          {progress.uatCases > 0 && <Metric value={progress.uatCases} label="Escenarios UAT (aparte)" />}
          <Metric value={storiesWithoutCases} label="Historias sin casos" color={storiesWithoutCases > 0 ? '#C9372C' : undefined} />
          <div style={{ minWidth: '120px' }}>
            <div style={{ marginBottom: '4px' }}><StateTag runs={progress.runs} /></div>
            <div style={styles.muted}>Estado general</div>
          </div>
          <div style={{ minWidth: '150px', flex: '0 1 220px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', ...styles.muted }}>
              <span>Historias con casos</span><strong style={{ color: 'var(--jira-text, #172B4D)' }}>{coverage}%</strong>
            </div>
            <Bar value={coverage} />
          </div>
        </div>
        <div style={{ ...styles.muted, marginTop: '8px' }}>
          La cobertura cuenta solo los casos diseñados por QA (el informador del caso está en el equipo QA o no tiene equipo).
          Los escenarios de UAT y los casos que escribe Dev se ven aparte y no suben el porcentaje.{progress.devCases > 0 ? ` Casos de Dev: ${progress.devCases}.` : ''}
        </div>
        {/* v4.27.0: show only the stories that still have no test cases. */}
        {storiesWithoutCases > 0 && (
          <label style={{ ...styles.muted, display: 'inline-flex', alignItems: 'center', gap: '6px', marginTop: '10px', cursor: 'pointer' }}>
            <input type="checkbox" checked={noCasesOnly} onChange={() => toggleRow(initiative.id, 'nocases')} />
            Solo historias sin casos ({storiesWithoutCases})
          </label>
        )}
        {noCasesOnly && buildItems.length === 0 && <div style={{ ...styles.muted, marginTop: '6px' }}>Todas las historias tienen casos de prueba.</div>}
        {/* v4.25.0: epics and stories without epic in one list, grouped by the team (or the
            person) of their Jira reporter. Each group can be opened and closed. */}
        {renderGroups(initiative, phase.id, buildItems, {
          teamOf: (item) => teamOfPerson(item.reporter?.accountId),
          userOf: (item) => ({ id: item.reporter?.accountId || '', label: item.reporter?.displayName || 'Sin informador' }),
          renderItem: renderBuildItem,
          noun: 'elemento',
          nounPlural: 'elementos',
          groupExtra: (items) => <StateTag runs={sumRuns(items)} />
        })}
        {progress.truncated && <div style={{ ...styles.muted, marginTop: '6px' }}>Hay más historias de las que se pueden leer de una vez; las cifras son parciales.</div>}
        {form}
      </>
    );
  };

  // Phase 04 "Ejecutar": one deliverable per Test Plan, each with its cycles (children) and progress.
  const renderExecutePhase = (initiative, phase, progress) => {
    const planKeys = initiative.planKeys || [];
    // v4.24.0: stories without an epic also feed the executions shown here.
    const hasEpics = (initiative.epicKeys || []).length > 0 || (initiative.storyKeys || []).length > 0;
    const form = renderPicker(initiative, phase, 'planKeys', 'planes');
    if (planKeys.length === 0 && !hasEpics) {
      return <>{!form && <div style={styles.muted}>Sin planes de prueba registrados. Agrega los Test Plans de Test Pulse para ver sus ciclos y su avance.</div>}{form}</>;
    }
    // With plans, the phase only needs the plans' answer; without them it shows the figures
    // calculated from the epics, so it waits for those instead.
    const ready = planKeys.length > 0 ? progress?.plansLoaded : progress?.epicsLoaded;
    if (!ready) return <><div style={styles.muted}>Consultando Jira…</div>{form}</>;
    const loadError = planKeys.length > 0 ? progress.plansError : progress.epicsError;
    if (loadError) return <><div style={{ ...styles.muted, color: '#AE2A19' }}>{loadError}</div>{form}</>;

    // Top figures: the plans when there are any; otherwise the executions found through the epics.
    const runs = planTotals(progress) || progress.runs || EMPTY_RUNS;
    const executed = runs.passed + runs.failed + runs.blocked;
    const bugs = progress.bugs || { total: 0, open: 0 };
    return (
      <>
        <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          {planKeys.length > 0 && <Metric value={planKeys.length} label="Planes" />}
          <div style={{ minWidth: '120px' }}>
            <div style={{ marginBottom: '4px' }}><StateTag runs={runs} /></div>
            <div style={styles.muted}>Estado general</div>
          </div>
          <Metric value={runs.total} label="Ejecuciones" />
          <Metric value={runs.passed} label="Passed" color="#216E4E" />
          <Metric value={runs.failed} label="Failed" color="#C9372C" />
          <Metric value={runs.blocked} label="Blocked" color="#B65C02" />
          <Metric value={(runs.notRun || 0) + (runs.other || 0)} label="Sin ejecutar" />
          {hasEpics && progress.epicsLoaded && !progress.epicsError && <Metric value={`${bugs.open} / ${bugs.total}`} label="Bugs abiertos / total" color={bugs.open > 0 ? '#C9372C' : undefined} />}
          <div style={{ minWidth: '150px', flex: '0 1 220px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', ...styles.muted }}>
              <span>Avance de ejecución</span><strong style={{ color: 'var(--jira-text, #172B4D)' }}>{pct(executed, runs.total)}%</strong>
            </div>
            <Bar value={pct(executed, runs.total)} />
          </div>
        </div>
        {planKeys.length === 0 && (
          <div style={{ ...styles.muted, marginTop: '6px' }}>Cifras calculadas a partir de las épicas. Agrega los Test Plans para ver el avance por plan y por ciclo.</div>
        )}
        {planKeys.map(planKey => {
          const plan = (progress.plans || []).find(item => item.key === planKey) || { key: planKey, cycles: [], totals: { total: 0, passed: 0, failed: 0, blocked: 0, notRun: 0, other: 0 } };
          const open = Boolean(openRows[`${initiative.id}:${plan.key}`]);
          if (plan.error) {
            return (
              <div key={planKey} style={{ ...styles.card, padding: '10px 12px', marginTop: '8px' }}>
                {renderItemHeader(initiative, 'planKeys', plan, null)}
                <div style={{ ...styles.muted, color: '#AE2A19', marginTop: '4px' }}>{plan.error}</div>
              </div>
            );
          }
          const planExecuted = plan.totals.passed + plan.totals.failed + plan.totals.blocked;
          return (
            <div key={planKey} style={{ ...styles.card, padding: '10px 12px', marginTop: '8px' }}>
              {renderItemHeader(initiative, 'planKeys', plan, (
                <span style={styles.muted}>
                  {plan.cycles.length} {plan.cycles.length === 1 ? 'ciclo' : 'ciclos'} · {planExecuted} de {plan.totals.total} ejecutados · {pct(planExecuted, plan.totals.total)}%
                </span>
              ), (
                <>
                  <StateTag runs={plan.totals} />
                  <span style={styles.muted}>
                    {plan.startDate && plan.endDate ? `${plan.startDate} → ${plan.endDate}` : 'Sin fechas en Planning'}
                  </span>
                </>
              ))}
              <div style={{ display: 'flex', marginTop: '6px' }}>{renderRunsBar(plan.totals)}</div>
              {open && (
                <div style={{ marginTop: '8px', borderTop: '1px solid var(--jira-border, #DCDFE4)' }}>
                  {plan.cycles.length === 0 && <div style={{ ...styles.muted, padding: '6px 0' }}>Este plan aún no tiene ciclos asociados.</div>}
                  {plan.cycles.map(cycle => {
                    const cycleExecuted = cycle.passed + cycle.failed + cycle.blocked;
                    return (
                      <div key={cycle.key} style={{ display: 'flex', gap: '10px', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--jira-border, #DCDFE4)', fontSize: '0.82rem', flexWrap: 'wrap' }}>
                        {/* Cycles are known by name: the name opens Jira, no key shown. */}
                        <button type="button" style={{ ...styles.linkBtn, flex: '1 1 180px', minWidth: 0, textAlign: 'left' }} title="Abrir en Jira" onClick={() => openLink(`/browse/${cycle.key}`)}>{cycle.summary || cycle.key}</button>
                        <span style={{ flex: '0 0 auto', ...styles.muted }}>
                          {cycle.passed} Passed · {cycle.failed} Failed · {cycle.blocked} Blocked · {(cycle.notRun || 0) + (cycle.other || 0)} sin ejecutar
                        </span>
                        {renderRunsBar(cycle)}
                        <strong style={{ flex: '0 0 44px', textAlign: 'right', color: 'var(--jira-text, #172B4D)' }}>{pct(cycleExecuted, cycle.total)}%</strong>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
        {form}
      </>
    );
  };

  const renderAutoPhase = (initiative, phase, progress) => (phase.id === 'build'
    ? renderBuildPhase(initiative, phase, progress)
    : renderExecutePhase(initiative, phase, progress));

  const renderPhase = (initiative, phase, progress) => {
    const isAdding = editing && editing.initiativeId === initiative.id && editing.phaseId === phase.id && !editing.deliverable;
    return (
      <div key={phase.id} style={{ padding: '14px 0', borderTop: '1px solid var(--jira-border, #DCDFE4)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
          <strong style={{ fontSize: '0.9rem', color: 'var(--jira-text, #172B4D)' }}>{phase.number} {phase.title}</strong>
          <span style={styles.muted}>Entregable: {phase.deliverable}</span>
          {canEdit && phase.auto && !(picker && picker.initiativeId === initiative.id && picker.phaseId === phase.id) && (
            <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: '14px' }}>
              {phase.id === 'build' ? (
                <>
                  <button type="button" style={styles.linkBtn} onClick={() => openPicker(initiative, phase, 'epicKeys')}>+ Agregar épicas</button>
                  {/* v4.24.0: stories that have no epic can be followed too. */}
                  <button type="button" style={styles.linkBtn} onClick={() => openPicker(initiative, phase, 'storyKeys')}>+ Agregar historias sin épica</button>
                </>
              ) : (
                <button type="button" style={styles.linkBtn} onClick={() => openPicker(initiative, phase, 'planKeys')}>+ Agregar planes de prueba</button>
              )}
            </span>
          )}
          {canEdit && !phase.auto && !isAdding && (
            <button type="button" style={{ ...styles.linkBtn, marginLeft: 'auto' }}
              onClick={() => setEditing({ initiativeId: initiative.id, phaseId: phase.id })}>
              {phase.id === 'design' ? '+ Agregar funcionalidad revisada' : '+ Agregar entregable'}
            </button>
          )}
        </div>
        {/* v4.43.0 (5.0): 05 Liberar shows the Go / No-Go recommendation computed from the
            executions of phase 04 (its Test Plans' cycles, or the epics' executions). The bug
            criterion is left out here because Ciclo de vida doesn't load bugs; Calidad has it. */}
        {ctx.newDesign && phase.id === 'release' && (() => {
          const runs = planTotals(progress) || progress?.runs;
          if (!runs || !runs.total) return null;
          return (
            <GoNoGoCard
              passed={runs.passed || 0}
              failed={runs.failed || 0}
              blocked={runs.blocked || 0}
              notRun={(runs.notRun || 0) + (runs.other || 0)}
              includeBugs={false}
              scopeLabel={`${runs.total.toLocaleString('es-MX')} casos de la fase 04 Ejecutar`}
              footnote="Revisa los defectos Crítico / Alto abiertos en Calidad antes de registrar el dictamen."
            />
          );
        })()}
        {phase.auto
          ? renderAutoPhase(initiative, phase, progress)
          : (
            <>
              {deliverablesOf(initiative, phase.id).length === 0 && !isAdding && <div style={styles.muted}>Sin entregables registrados.</div>}
              {/* v4.32.0: row of counters for phase 02, like the one of phase 04. */}
              {phase.id === 'design' && deliverablesOf(initiative, phase.id).length > 0 && renderDesignCounters(initiative, phase)}
              {phase.id === 'design'
                ? renderGroupedDeliverables(initiative, phase)
                : deliverablesOf(initiative, phase.id).map(deliverable => renderDeliverable(initiative, phase, deliverable))}
              {isAdding && (
                <DeliverableForm phase={phase} saving={busy === 'deliverable'} onCancel={() => setEditing(null)} defaultTeam={myTeam}
                  onSave={(form) => handleSaveDeliverable(initiative, phase.id, form)} />
              )}
            </>
          )}
      </div>
    );
  };

  const renderInitiativeForm = () => (
    <div style={{ ...styles.card, padding: '14px', marginBottom: '14px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
        <div>
          <label style={styles.label}>Nombre de la iniciativa *</label>
          <input style={styles.input} value={initiativeForm.name} maxLength={120} placeholder="Tarjetas Internas"
            onChange={(e) => setInitiativeForm(prev => ({ ...prev, name: e.target.value }))} />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <label style={styles.label}>Descripción</label>
          <input style={styles.input} value={initiativeForm.description} maxLength={600}
            onChange={(e) => setInitiativeForm(prev => ({ ...prev, description: e.target.value }))} />
        </div>
      </div>
      <div style={{ ...styles.muted, marginTop: '6px' }}>Las épicas y los planes de prueba se agregan dentro de la iniciativa, en las fases 03 Construir y 04 Ejecutar.</div>
      <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '10px' }}>
        <button type="button" className="btn-secondary" onClick={() => setInitiativeForm(null)} disabled={busy === 'initiative'}>Cancelar</button>
        <button type="button" className="btn-primary" disabled={!initiativeForm.name.trim() || busy === 'initiative'} onClick={handleSaveInitiativeForm}>
          {busy === 'initiative' ? 'Guardando…' : 'Guardar iniciativa'}
        </button>
      </div>
    </div>
  );

  // v4.52.0: the 5.0 design draws the Gantt with LifecycleTimeline5 (same rows); classic keeps the old one.
  const Timeline = ctx?.newDesign ? LifecycleTimeline5 : LifecycleTimeline;

  /** Deliverables of an initiative that have a delivery date, as timeline milestones. */
  const milestonesOf = (initiative, prefix = '') => PHASES.flatMap(phase => deliverablesOf(initiative, phase.id)
    .filter(deliverable => deliverable.date)
    .map(deliverable => ({ date: deliverable.date, label: `${prefix}${phase.number} ${phase.title}: ${deliverable.name}` })));

  /**
   * Timeline of one initiative (v4.26.0): a bar per Test Plan of phase 04 (its dates from
   * Planning) with its cycles under it, and the deliverables with a date as milestones.
   * It reuses the plans already loaded for phase 04, so it costs no extra request.
   */
  const renderInitiativeTimeline = (initiative, progress) => {
    const closedKey = `${initiative.id}:timeline-closed`;
    const open = !openRows[closedKey];
    const planKeys = initiative.planKeys || [];
    let body = null;
    if (open) {
      if (planKeys.length > 0 && !progress?.plansLoaded) {
        body = <div style={styles.muted}>Consultando Jira…</div>;
      } else {
        const rows = [];
        // v6.3.0: plan filter of this initiative ([] or plans no longer in it = all).
        const wanted = (initPlanFilter[initiative.id] || []).filter(k => planKeys.includes(k));
        const planOptions = planKeys.map(key => ({ value: key, label: ((progress?.plans || []).find(item => item.key === key) || {}).summary || key }));
        // v4.28.0: only names are shown (the key stays in the link), and each plan, with its
        // cycles, gets its own colour.
        planKeys.forEach((key, index) => {
          if (wanted.length && !wanted.includes(key)) return;
          const plan = (progress?.plans || []).find(item => item.key === key) || { key, cycles: [] };
          const color = planColor(index);
          const cyclesOpen = Boolean(openRows[`${initiative.id}:tl:${key}`]);
          const cycles = plan.cycles || [];
          rows.push({
            id: `plan:${key}`, label: plan.summary || key, start: plan.startDate, end: plan.endDate,
            runs: plan.totals, href: `/browse/${key}`, color,
            ...(cycles.length > 0 ? { open: cyclesOpen, onToggle: () => toggleRow(initiative.id, `tl:${key}`) } : {})
          });
          if (cyclesOpen) {
            for (const cycle of cycles) {
              rows.push({ id: `cycle:${cycle.key}`, label: cycle.summary || cycle.key, start: cycle.startDate, end: cycle.endDate, runs: cycle, href: `/browse/${cycle.key}`, level: 1, color });
            }
          }
        });
        body = (
          <Timeline rows={rows} milestones={milestonesOf(initiative)} onOpen={openLink}
            planFilter={{ options: planOptions, value: wanted, onChange: (next) => setInitPlanFilter(prev => ({ ...prev, [initiative.id]: next })) }}
            emptyText="Sin fechas todavía. Agrega Test Plans en 04 Ejecutar (con fechas en Planeación) o fechas de entrega a los entregables." />
        );
      }
    }
    return (
      <div style={{ marginTop: '14px' }}>
        <button type="button" style={{ ...styles.linkBtn, fontWeight: 700 }} aria-expanded={open} onClick={() => toggleRow(initiative.id, 'timeline-closed')}>
          {open ? '▾ Cronograma' : '▸ Cronograma'}
        </button>
        {open && <div style={{ marginTop: '6px' }}>{body}</div>}
      </div>
    );
  };

  /** Opens/closes the general timeline; the first opening loads it (one request). */
  const toggleGeneralTimeline = async () => {
    if (generalTimeline.open) {
      setGeneralTimeline(prev => ({ ...prev, open: false }));
      return;
    }
    setGeneralTimeline(prev => ({ ...prev, open: true, loading: true, error: '' }));
    try {
      const fresh = freshRef.current.timeline;
      freshRef.current.timeline = false;
      const data = await invoke('getLifecycleTimeline', { projectId: selectedProjectId, ...(fresh ? { fresh: true } : {}) });
      setGeneralTimeline({ open: true, loading: false, error: '', data });
    } catch (error) {
      setGeneralTimeline({ open: true, loading: false, error: error?.message || String(error), data: null });
    }
  };

  /**
   * General timeline (v4.26.0): one bar per initiative, from the first start to the last end of
   * its Test Plans, with the sum of their executions. Each initiative opens to show its plans.
   */
  const renderGeneralTimeline = () => {
    if (!generalTimeline.open) return null;
    let body;
    if (generalTimeline.loading) body = <div style={styles.muted}>Consultando los planes de todas las iniciativas…</div>;
    else if (generalTimeline.error) body = <div style={{ ...styles.muted, color: '#AE2A19' }}>No se pudo cargar el cronograma: {generalTimeline.error}</div>;
    else {
      const rows = [];
      const milestones = [];
      // v6.3.0: plan filter. The options are every plan of every initiative (a plan shared by two
      // initiatives appears once); with a filter, only the initiatives that have those plans are
      // shown, already open, with only those plans (and their figures).
      const planOptions = [];
      for (const item of generalTimeline.data?.initiatives || []) {
        for (const plan of item.plans || []) {
          if (plan.error || planOptions.some(o => o.value === plan.key)) continue;
          planOptions.push({ value: plan.key, label: plan.summary || plan.key });
        }
      }
      planOptions.sort((a, b) => a.label.localeCompare(b.label, 'es'));
      const wanted = generalPlanFilter.filter(k => planOptions.some(o => o.value === k));
      for (const item of generalTimeline.data?.initiatives || []) {
        const plans = (item.plans || []).filter(plan => !plan.error && (!wanted.length || wanted.includes(plan.key)));
        if (wanted.length && plans.length === 0) continue;
        const starts = plans.map(plan => plan.startDate).filter(Boolean).sort();
        const ends = plans.map(plan => plan.endDate).filter(Boolean).sort();
        const runs = { total: 0, passed: 0, failed: 0, blocked: 0, notRun: 0, other: 0 };
        for (const plan of plans) for (const field of Object.keys(runs)) runs[field] += plan.totals?.[field] || 0;
        const key = `general:tl:${item.id}`;
        // With a plan filter the initiative is shown open: the plans chosen are what matters.
        const open = wanted.length > 0 || Boolean(openRows[`general:${key}`]);
        rows.push({
          id: `init:${item.id}`, label: item.name, sublabel: `${plans.length} ${plans.length === 1 ? 'plan' : 'planes'}`,
          start: starts[0], end: ends[ends.length - 1], runs,
          ...(plans.length > 0 && !wanted.length ? { open, onToggle: () => toggleRow('general', key), toggleTitle: 'planes' } : {})
        });
        if (open) {
          plans.forEach((plan, index) => {
            // v4.51.1: each plan opens into the cycles it is made of (level 2, same colour).
            const cycles = Array.isArray(plan.cycles) ? plan.cycles : [];
            const planKey = `general:tl:${item.id}:${plan.key}`;
            const planOpen = Boolean(openRows[`general:${planKey}`]);
            const color = planColor(index);
            rows.push({
              id: `init:${item.id}:${plan.key}`, label: plan.summary || plan.key,
              sublabel: cycles.length ? `${cycles.length} ${cycles.length === 1 ? 'ciclo' : 'ciclos'}` : undefined,
              start: plan.startDate, end: plan.endDate, runs: plan.totals, href: `/browse/${plan.key}`, level: 1, color,
              ...(cycles.length > 0 ? { open: planOpen, onToggle: () => toggleRow('general', planKey), toggleTitle: 'ciclos' } : {})
            });
            if (planOpen) {
              cycles.forEach(cycle => rows.push({
                id: `init:${item.id}:${plan.key}:${cycle.key}`, label: cycle.summary || cycle.key,
                start: cycle.startDate, end: cycle.endDate, runs: cycle, href: `/browse/${cycle.key}`, level: 2, color
              }));
            }
          });
        }
        for (const m of item.milestones || []) milestones.push({ date: m.date, label: `${item.name} · ${m.name}` });
      }
      body = <Timeline rows={rows} milestones={milestones} onOpen={openLink}
        planFilter={{ options: planOptions, value: wanted, onChange: setGeneralPlanFilter }}
        emptyText="Ninguna iniciativa tiene todavía planes con fechas ni entregables con fecha." />;
    }
    return (
      <div style={{ ...styles.card, padding: '14px 16px', marginBottom: '14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: '8px' }}>
          <strong style={{ fontSize: '0.95rem', color: 'var(--jira-text, #172B4D)' }}>Cronograma general</strong>
          <span style={{ ...styles.muted, marginLeft: '8px' }}>Fechas de los Test Plans de cada iniciativa</span>
        </div>
        {body}
      </div>
    );
  };

  const renderInitiative = (initiative) => {
    const expanded = expandedId === initiative.id;
    const progress = progressById[initiative.id];
    return (
      <div key={initiative.id} style={{ ...styles.card, padding: '14px 16px', marginBottom: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px', flexWrap: 'wrap' }}>
          <button type="button" onClick={() => setExpandedId(expanded ? null : initiative.id)}
            style={{ border: 'none', background: 'none', cursor: 'pointer', padding: 0, textAlign: 'left', display: 'inline-flex', alignItems: 'center', gap: '8px' }}
            aria-expanded={expanded}>
            <span style={{ color: 'var(--jira-subtle, #626F86)' }}>{expanded ? '▾' : '▸'}</span>
            <span style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--jira-text, #172B4D)' }}>{initiative.name}</span>
          </button>
          {/* v4.22.2: the epics are no longer listed here; they live in phase 03 "Construir". */}
          <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: '12px' }}>
            {canEdit && (
              <button type="button" style={styles.linkBtn}
                onClick={() => setInitiativeForm({ id: initiative.id, name: initiative.name, description: initiative.description || '' })}>
                Editar iniciativa
              </button>
            )}
            {isAdmin && confirmDeleteId !== initiative.id && (
              <button type="button" style={{ ...styles.linkBtn, color: '#AE2A19' }} onClick={() => setConfirmDeleteId(initiative.id)}>Eliminar</button>
            )}
            {isAdmin && confirmDeleteId === initiative.id && (
              <span style={{ fontSize: '0.8rem', color: '#AE2A19' }}>
                ¿Eliminar la iniciativa y sus entregables registrados?{' '}
                <button type="button" style={{ ...styles.linkBtn, color: '#AE2A19', fontWeight: 700 }} disabled={!!busy} onClick={() => handleDeleteInitiative(initiative.id)}>Sí, eliminar</button>
                {' · '}
                <button type="button" style={styles.linkBtn} onClick={() => setConfirmDeleteId(null)}>No</button>
              </span>
            )}
          </span>
        </div>
        {initiative.description && <div style={{ ...styles.muted, marginBottom: '10px' }}>{initiative.description}</div>}
        {renderStepper(initiative, progress)}
        {expanded && renderInitiativeTimeline(initiative, progress)}
        {expanded && <div style={{ marginTop: '14px' }}>{PHASES.map(phase => renderPhase(initiative, phase, progress))}</div>}
      </div>
    );
  };

  // ─── 5.0 (v4.47.0): phase 02 "Diseñar" as in the approved board ───
  // Group switch + "Agregar funcionalidad", six counters, closed-findings bar, and a table of the
  // reviewed documents (grouped like before) whose rows open to show the findings by impact and
  // the actions (open in Confluence, read again, edit, remove). Same data and handlers as before.
  // 'YYYY-MM-DD' as "12 nov" without the time-zone shift of new Date('YYYY-MM-DD').
  const shortDocDate = (v) => {
    const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${Number(m[3])} ${['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][Number(m[2]) - 1]}` : (v || '');
  };
  const V5_STATUS = { delivered: ['Entregado', 'success'], in_progress: ['En curso', 'warning'], pending: ['Pendiente', 'neutral'] };
  const renderDesign5 = (initiative, phase) => {
    const docs = deliverablesOf(initiative, phase.id);
    // v5.11.0: documents still in construction have no report yet: they do not count in the totals.
    const totals = designTotals(docs.filter(x => x.kind !== 'construction'));
    const isAdding = editing && editing.initiativeId === initiative.id && editing.phaseId === phase.id && !editing.deliverable;
    // Groups exactly as the classic view builds them (team / user / none).
    const groups = new Map();
    // v6.0.0: by functionality, with its header (tipo de desarrollo, documents, epic…).
    const features = featuresOf(initiative);
    const needing = features.filter(f => featureNextStep(f));
    if (groupMode === 'feature') {
      features.filter(f => featureFilter === 'all' || featureNextStep(f)).forEach(f => groups.set(f.key, { id: f.key, label: '', feature: f, items: f.docs }));
    }
    if (groupMode !== 'feature') docs.forEach(d => {
      let id = 'all'; let label = '';
      if (groupMode === 'team') { id = teamOfDeliverable(d); label = TEAM_LABELS[id] ? TEAM_LABELS[id] : 'Sin equipo'; if (!TEAM_LABELS[id]) id = ''; }
      else if (groupMode === 'user') { id = d.createdBy || ''; label = authorName(d.createdBy) || 'Sin registro de quién lo agregó'; }
      if (!groups.has(id)) groups.set(id, { id, label, items: [] });
      groups.get(id).items.push(d);
    });
    const ordered = [...groups.values()];
    if (groupMode === 'team') ordered.sort((a, b) => TEAM_ORDER.indexOf(a.id) - TEAM_ORDER.indexOf(b.id));
    if (groupMode === 'user') ordered.sort((a, b) => (!a.id) - (!b.id) || a.label.localeCompare(b.label));

    const row = (d) => {
      if (editing && editing.initiativeId === initiative.id && editing.deliverable?.id === d.id) {
        // v6.1.0: the short form of phase 02 (functionality, type, stage, document).
        return <DesignDocForm5 key={d.id} initial={d} featureNames={features.map(f => f.name)} saving={busy === 'deliverable'}
          onCancel={() => setEditing(null)} onSave={(form) => handleSaveDeliverable(initiative, phase.id, { ...form, id: d.id })} />;
      }
      const open = Boolean(openRows[`${initiative.id}:doc:${d.id}`]);
      // v5.11.0: a document in construction, analysed by AREX in rounds.
      if (d.kind === 'construction') {
        const r = roundsById[`${initiative.id}:${d.id}`];
        const STATE = { building: ['En construcción', 'neutral'], ready: ['Listo para revisión', 'brand'], reviewed: ['Revisado', 'success'] };
        const stt = STATE[d.docState] || STATE.building;
        const ref = docRefOf(initiative, d);
        const analyze = () => askArex(arexAnalyzePrompt(ref), `DOC-${String(d.id).toUpperCase()}`);
        return (
          <div key={d.id} className={`tp5-docrow${open ? ' is-open' : ''}`}>
            <button type="button" className="tp5-docrow__main" aria-expanded={open} onClick={() => toggleRow(initiative.id, `doc:${d.id}`)}>
              <span className="tp5-docrow__chev" aria-hidden="true">{open ? '⌄' : '›'}</span>
              <span className="tp5-strong tp5-ellipsis">{d.name}</span>
              <span className="tp5-ellipsis">En construcción {d.docType && <span className="tp5-loz tp5-loz--neutral">{d.docType}</span>} {(d.areas || []).join(' · ')}</span>
              <span className="tp5-subtle-2">{r?.rounds ? `Ronda ${r.rounds} · madurez ${r.maturity} %` : 'Sin rondas'}</span>
              <span className={r?.rounds ? (r.open > 0 ? 'tp5-tone-danger tp5-strong' : 'tp5-tone-success tp5-strong') : 'tp5-subtle'}>{r?.rounds ? `${r.open} abiertos` : '—'}</span>
              <span className={`tp5-loz tp5-loz--${stt[1]}`} style={{ justifySelf: 'end' }}>{stt[0]}</span>
            </button>
            {open && (
              <div className="tp5-docrow__detail tp5-docrow__detail--wide">
                <div className="tp5-subtle tp5-small">AREX 5.0 analiza el documento mientras se construye; cada análisis es una ronda que compara con la anterior (hallazgos nuevos, que siguen y resueltos) e indica qué área debe atender cada uno. Al cerrar, el reporte se copia a Confluence como siempre.</div>
                <div className="tp5-docrow__actions">
                  {/* v5.18.1: the findings report that AREX keeps up to date in Confluence. */}
                  {/* v6.0.0: the report is worked on inside Test Pulse (and saved to Confluence). */}
                  <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--primary" onClick={() => openWorkspace(initiative, d)}>{(r?.reportUrl || d.url) ? 'Atender hallazgos' : 'Crear reporte'}</button>
                  {d.docState !== 'reviewed' && (d.sourceUrl || r?.file) && <button type="button" className="tp5-arexbtn tp5-arexbtn--sm" onClick={analyze}><span className="tp5-spark" aria-hidden="true">✨</span>Analizar avance</button>}
                  {d.docState !== 'reviewed' && loadControl(initiative, d, r?.file)}
                  {ctx.openArexItem && r?.rounds && <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn tp5-aibtn--ghost" onClick={() => ctx.openArexItem(ref, 'docreview', () => setArexTick(t => t + 1), analyze)}>Ver rondas ({r.rounds})</button>}
                  {/* v5.18.0: once Revisado, the backlog can be generated straight from here. */}
                  {d.docState === 'reviewed' && backlogControl(initiative, d)}
                  {moreMenu(initiative, phase.id, d, { openUrl: d.sourceUrl, openLabel: 'Abrir documento' })}
                  {/* v5.19.1: the file caption goes last, so the buttons stay together on one line. */}
                  {r?.file && <span className="tp5-subtle tp5-small">Archivo: {r.file.filename} · {String(r.file.uploadedAt).slice(0, 10)}</span>}
                </div>
              </div>
            )}
          </div>
        );
      }
      const t = d.report?.totals;
      const st = V5_STATUS[d.status] || V5_STATUS.pending;
      return (
        <div key={d.id} className={`tp5-docrow${open ? ' is-open' : ''}`}>
          <button type="button" className="tp5-docrow__main" aria-expanded={open} onClick={() => toggleRow(initiative.id, `doc:${d.id}`)}>
            <span className="tp5-docrow__chev" aria-hidden="true">{open ? '⌄' : '›'}</span>
            <span className="tp5-strong tp5-ellipsis">{d.name}</span>
            <span className="tp5-ellipsis">{reportDocumentName(d.report) || '—'} {d.docType && <span className="tp5-loz tp5-loz--neutral">{d.docType}</span>}</span>
            <span className="tp5-subtle-2">{[d.owner, shortDocDate(d.date)].filter(Boolean).join(' · ') || '—'}</span>
            <span className={t ? (t.open > 0 ? 'tp5-tone-danger tp5-strong' : 'tp5-tone-success tp5-strong') : 'tp5-subtle'}>{t ? `${t.total} · ${t.open} abiertos` : (d.report?.error ? 'No se pudo leer' : 'Sin leer')}</span>
            <span className={`tp5-loz tp5-loz--${st[1]}`} style={{ justifySelf: 'end' }}>{st[0]}</span>
          </button>
          {open && (
            <div className="tp5-docrow__detail">
              <div><FindingsByImpact5 report={d.report} /></div>
              <div className="tp5-docrow__info">
                <FindingsAttention5 report={d.report} />
                {d.report?.maturityPct != null && <span className="tp5-subtle-2">Madurez del documento{d.report.maturitySource === 'calculated' ? ' (calculada)' : ''}: <strong style={{ color: 'var(--tp5-text)' }}>{d.report.maturityPct} %</strong>{d.report?.fetchedAt ? ` · leído de Confluence ${formatDateTime(d.report.fetchedAt)}` : ''}</span>}
                {d.createdBy && <span className="tp5-subtle">Agregado por {authorName(d.createdBy)}</span>}
                {d.notes && <span className="tp5-subtle">{d.notes}</span>}
              </div>
              <div className="tp5-docrow__actions">
                {/* v6.0.0: work on the report (or create it from the template) without leaving Test Pulse. */}
                {ctx.newDesign && <button type="button" className="tp5-btn tp5-btn--sm tp5-btn--primary" onClick={() => openWorkspace(initiative, d)}>{d.url ? 'Atender hallazgos' : 'Crear reporte desde la plantilla'}</button>}
                {ctx.newDesign && (() => {
                  // v5.11.1: static review in rounds also for an existing reviewed document.
                  const ref = docRefOf(initiative, d);
                  const r = roundsById[`${initiative.id}:${d.id}`];
                  const analyze = () => askArex(arexAnalyzePrompt(ref), `DOC-${String(d.id).toUpperCase()}`);
                  return (
                    <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      {(d.sourceUrl || r?.file) && <button type="button" className="tp5-arexbtn tp5-arexbtn--sm" onClick={analyze}><span className="tp5-spark" aria-hidden="true">✨</span>Analizar avance</button>}
                      {r?.rounds && ctx.openArexItem && <button type="button" className="tp5-btn tp5-btn--sm tp5-aibtn tp5-aibtn--ghost" onClick={() => ctx.openArexItem(ref, 'docreview', () => setArexTick(t => t + 1), analyze)}>Ver rondas ({r.rounds})</button>}
                      {/* Documents not in Confluence (Drive or no link): upload the file instead. */}
                      {/* Always available: for Drive, or when the Confluence page cannot be read (v5.13.1). */}
                      {loadControl(initiative, d, r?.file)}
                      {r?.file && <span className="tp5-subtle tp5-small">Archivo: {r.file.filename}</span>}
                      {!d.sourceUrl && !r?.file && <span className="tp5-subtle tp5-small">Liga el documento (Editar) o carga su archivo para analizarlo.</span>}
                    </span>
                  );
                })()}
                {ctx.newDesign && backlogControl(initiative, d)}
                {/* v5.19.2: open / read again / edit / remove live in the ⋯ menu. */}
                {moreMenu(initiative, phase.id, d, { openUrl: d.url, openLabel: 'Abrir en Confluence', onReread: () => refreshFindings(initiative, d.id, false) })}
                {busy === d.id && <span className="tp5-subtle tp5-small">Leyendo el reporte de Confluence…</span>}
              </div>
            </div>
          )}
        </div>
      );
    };

    return (
      <>
        <div className="tp5-design5__tools">
          <span className="tp5-subtle-2">Agrupar por</span>
          <span role="group" aria-label="Agrupar por" className="tp5-seg">
            {GROUP_MODES.map(m => <button key={m.id} type="button" aria-pressed={groupMode === m.id} className={groupMode === m.id ? 'is-on' : undefined} onClick={() => changeGroupMode(m.id)}>{m.label}</button>)}
          </span>
          {canEdit && !isAdding && <button type="button" className="tp5-btn tp5-btn--primary" onClick={() => setEditing({ initiativeId: initiative.id, phaseId: phase.id })}>+ Agregar documento</button>}
        </div>
        {isAdding && (
          <DesignDocForm5 key={editing.prefillName || 'new'} prefillName={editing.prefillName || ''} featureNames={features.map(f => f.name)} saving={busy === 'deliverable'} defaultTeam={myTeam}
            onCancel={() => setEditing(null)}
            onSave={async (form) => {
              const res = await handleSaveDeliverable(initiative, phase.id, form);
              // A document ready for QA without a report → straight to "Crear reporte" (CU2 template).
              const created = res?.id && deliverablesOf(res.saved, phase.id).find(x => x.id === res.id);
              if (form._openReport && created) setWorkspace({ initiativeId: res.saved.id, docRef: docRefOf(res.saved, created), d: created });
            }} />
        )}
        {docs.length === 0 ? <div className="tp5-subtle tp5-small">Sin documentos todavía. Agrega el primero (BRD, ERF, Functional Spec…) con «+ Agregar documento».</div> : (
          <>
            <div className="tp5-design5__counters">
              <div><strong>{totals.documents}</strong><span>Documentos</span></div>
              <div><strong>{totals.delivered} / {totals.documents}</strong><span>Entregados / total</span></div>
              <div><strong>{totals.total}</strong><span>Hallazgos</span></div>
              <div><strong className={totals.open ? 'tp5-tone-danger' : undefined}>{totals.open}</strong><span>Abiertos</span></div>
              <div><strong className={totals.seriousOpen ? 'tp5-tone-danger' : undefined}>{totals.seriousOpen}</strong><span>Críticos / altos abiertos</span></div>
              <div><strong>{totals.maturityAvg == null ? '—' : `${totals.maturityAvg} %`}</strong><span>Madurez promedio</span></div>
            </div>
            <div className="tp5-design5__progress">
              <span>Hallazgos cerrados</span>
              <span className="tp5-bar" style={{ height: 10 }}><span style={{ width: `${totals.closedPct}%`, background: 'var(--tp5-success)' }} /></span>
              <strong>{totals.closed} de {totals.total} · {totals.closedPct} %</strong>
              <button type="button" className="tp5-link" onClick={() => setAllDocs(initiative, phase.id, !docs.every(d => openRows[`${initiative.id}:doc:${d.id}`]))}>{docs.every(d => openRows[`${initiative.id}:doc:${d.id}`]) ? 'Contraer todos' : 'Expandir todos'}</button>
            </div>
            <div className="tp5-docrow__head"><span /><span>Funcionalidad revisada</span><span>Documento (del reporte)</span><span>Responsable · entrega</span><span>Hallazgos</span><span style={{ textAlign: 'right' }}>Estado</span></div>
            {groupMode === 'feature' && needing.length > 0 && (
              <div className="tp5-feat__notice">
                <span><strong>{needing.length}</strong> {needing.length === 1 ? 'funcionalidad necesita' : 'funcionalidades necesitan'} un siguiente paso</span>
                <span role="group" aria-label="Mostrar" className="tp5-seg tp5-seg--sm">
                  <button type="button" aria-pressed={featureFilter === 'all'} className={featureFilter === 'all' ? 'is-on' : undefined} onClick={() => setFeatureFilter('all')}>Todas ({features.length})</button>
                  <button type="button" aria-pressed={featureFilter === 'next'} className={featureFilter === 'next' ? 'is-on' : undefined} onClick={() => setFeatureFilter('next')}>Necesitan un paso ({needing.length})</button>
                </span>
              </div>
            )}
            {ordered.map(g => (
              <div key={g.id || 'none'} className={`tp5-docgroup${g.feature ? ' tp5-docgroup--feature' : ''}`}>
                {g.feature && featureHeader(initiative, g.feature)}
                {g.label && <div className="tp5-docgroup__label"><strong>{g.label}</strong> · {g.items.length} {g.items.length === 1 ? 'reporte' : 'reportes'}
                  {groupMode === 'team' && !g.id && <span className="tp5-subtle"> · {noTeamNote(peopleWithoutTeam(g.items, (d) => ({ id: d.createdBy || '', label: authorName(d.createdBy) })))}</span>}</div>}
                {g.items.map(row)}
              </div>
            ))}
          </>
        )}
        {/* v6.0.0: workspace of a findings report (create from the template, attend, close). */}
        {workspace && workspace.initiativeId === initiative.id && (
          <ReportWorkspace5 docRef={workspace.docRef} invoke={invoke} addNotification={addNotification} openLink={openLink}
            onClose={() => setWorkspace(null)} onChanged={reloadAll}
            onAnalyze={workspace.d.sourceUrl || roundsById[`${initiative.id}:${workspace.d.id}`]?.file ? () => askArex(arexAnalyzePrompt(workspace.docRef), `DOC-${String(workspace.d.id).toUpperCase()}`) : null} />
        )}
      </>
    );
  };

  // ─── Test Pulse 5.0 (v4.46.0): layout of the approved board "Ciclo de vida" ───
  // Initiatives on the left (bars per phase), the selected initiative with a five-card phase
  // stepper, and the selected phase's content below. The content of each phase is the same
  // renderPhase used by the classic view, so every action (add deliverables, plans, epics,
  // re-read reports…) works exactly as before.
  const V5_TONE_COLOR = { success: '#1F845A', warning: '#E2B203', danger: '#C9372C', info: '#0C66E4', neutral: '#DCDFE4' };
  const renderV5 = () => {
    const q = v5Search.trim().toLowerCase();
    const list = initiatives.filter(i => !q || (i.name || '').toLowerCase().includes(q));
    const current = initiatives.find(i => i.id === expandedId) || null;
    const progress = current ? progressById[current.id] : null;
    const summary = current ? summarizeInitiative(current, progress || null) : [];
    const phaseId = v5Phase || (summary.find(p => p.tone !== 'success')?.id) || 'plan';
    const phase = PHASES.find(p => p.id === phaseId) || PHASES[0];
    const sumOf = (id) => summary.find(p => p.id === id) || { tone: 'neutral', label: '' };
    const icon = (tone, n) => (tone === 'success' ? '✓' : tone === 'warning' || tone === 'danger' ? '!' : tone === 'info' ? '•' : n);
    return (
      <div className="tp5-life">
        <header className="tp5-qhead" style={{ paddingBottom: 16 }}>
          <div className="tp5-qhead__row">
            <div>
              <span className="tp5-eyebrow">Ciclo de vida de QA</span>
              <h1 className="tp5-pagehead__title">Fases y entregables por iniciativa</h1>
            </div>
            <div role="group" aria-label="Vista" className="tp5-seg" style={{ marginLeft: 24 }}>
              <button type="button" className={!generalTimeline.open ? 'is-on' : undefined} aria-pressed={!generalTimeline.open} onClick={() => { if (generalTimeline.open) toggleGeneralTimeline(); }}>Iniciativa</button>
              <button type="button" className={generalTimeline.open ? 'is-on' : undefined} aria-pressed={generalTimeline.open} onClick={() => { if (!generalTimeline.open) toggleGeneralTimeline(); }}>Cronograma general</button>
            </div>
            <div className="tp5-pagehead__actions">
              {!loadError && <span className={`tp5-loz ${canEdit ? 'tp5-loz--success' : 'tp5-loz--neutral'}`} title={canEdit ? '' : 'Un administrador del proyecto define quién edita en Configuración › Editores.'}>{canEdit ? 'PUEDES EDITAR' : 'SOLO LECTURA'}</span>}
              <button type="button" className="tp5-btn tp5-btn--secondary" onClick={reloadAll} disabled={loading}>↻ Actualizar</button>
            </div>
          </div>
        </header>
        <div className="tp5-plan" style={{ height: 'auto', flex: 1, minHeight: 0 }}>
          <aside className="tp5-plan__aside" aria-label="Iniciativas">
            <div className="tp5-folders__head">
              <span className="tp5-eyebrow">Iniciativas · {initiatives.length}</span>
              {canEdit && <button type="button" className="tp5-btn tp5-btn--primary tp5-btn--sm" style={{ marginLeft: 'auto' }} onClick={() => setInitiativeForm({ name: '', description: '' })}>+ Nueva</button>}
            </div>
            <input type="search" className="tp5-select" placeholder="Buscar iniciativa…" aria-label="Buscar iniciativa" value={v5Search} onChange={e => setV5Search(e.target.value)} />
            <div className="tp5-cyclelist">
              {list.map(i => {
                const sm = summarizeInitiative(i, progressById[i.id] || null);
                const cur = sm.find(p => p.tone !== 'success') || sm[sm.length - 1];
                return (
                  <button key={i.id} type="button" className={`tp5-cyclecard${current && current.id === i.id ? ' is-on' : ''}`} onClick={() => { setExpandedId(i.id); setV5Phase(null); }}>
                    <span className="tp5-strong">{i.name}</span>
                    <span className="tp5-phasebars">{sm.map(p => <span key={p.id} style={{ background: V5_TONE_COLOR[p.tone] }} title={`${p.name}: ${p.label}`} />)}</span>
                    <span className="tp5-subtle tp5-small">{cur.name} · {cur.label}</span>
                  </button>
                );
              })}
              {list.length === 0 && <span className="tp5-subtle tp5-small">{initiatives.length ? 'Ninguna coincide con la búsqueda.' : 'Aún no hay iniciativas.'}</span>}
            </div>
            <p className="tp5-folders__note" style={{ marginTop: 'auto' }}>Cada barra es una fase: verde completa, amarilla con pendientes, roja con hallazgo crítico abierto, azul en curso, gris sin iniciar.</p>
          </aside>
          <section className="tp5-plan__main">
            {loadError && <div className="tp5-card" style={{ padding: 12, color: '#AE2A19' }}>No se pudo cargar el ciclo de vida: {loadError}</div>}
            {initiativeForm && renderInitiativeForm()}
            {generalTimeline.open ? renderGeneralTimeline() : !current ? (
              <div className="tp5-card tp5-empty" style={{ padding: 24 }}><strong>{initiatives.length ? 'Elige una iniciativa' : 'Aún no hay iniciativas en este proyecto'}</strong><span>{initiatives.length ? 'Selecciónala a la izquierda para ver sus fases y entregables.' : 'Crea una iniciativa para registrar sus entregables desde la fase de planeación y Shift-Left.'}</span></div>
            ) : (
              <>
                <header className="tp5-plan__head">
                  <div>
                    <span className="tp5-eyebrow">Iniciativa</span>
                    <h1 className="tp5-pagehead__title">{current.name}</h1>
                    {current.description && <span className="tp5-subtle-2">{current.description}</span>}
                  </div>
                  <div className="tp5-pagehead__actions">
                    {canEdit && <button type="button" className="tp5-btn tp5-btn--secondary" onClick={() => setInitiativeForm({ id: current.id, name: current.name, description: current.description || '' })}>Editar iniciativa</button>}
                    {isAdmin && (
                      <span className="tp5-menu">
                        <button type="button" className="tp5-iconbtn" style={{ width: 36, height: 36 }} aria-label="Más acciones" onClick={() => setV5Menu(o => !o)}>⋯</button>
                        {v5Menu && (
                          <div className="tp5-menu__panel" role="menu" onMouseLeave={() => { setV5Menu(false); setConfirmDeleteId(null); }}>
                            {confirmDeleteId === current.id ? (
                              <>
                                <span className="tp5-small" style={{ padding: '6px 12px' }}>¿Eliminar la iniciativa y sus entregables registrados?</span>
                                <button type="button" role="menuitem" className="tp5-menu__item is-danger" disabled={!!busy} onClick={() => { handleDeleteInitiative(current.id); setV5Menu(false); }}>Sí, eliminar</button>
                                <button type="button" role="menuitem" className="tp5-menu__item" onClick={() => setConfirmDeleteId(null)}>No</button>
                              </>
                            ) : <button type="button" role="menuitem" className="tp5-menu__item is-danger" onClick={() => setConfirmDeleteId(current.id)}>Eliminar iniciativa</button>}
                          </div>
                        )}
                      </span>
                    )}
                  </div>
                </header>
                <div className="tp5-stepper">
                  {PHASES.map((p, idx) => {
                    const sm = sumOf(p.id);
                    return (
                      <button key={p.id} type="button" className={`tp5-stepcard${p.id === phase.id ? ' is-on' : ''}`} aria-pressed={p.id === phase.id} onClick={() => setV5Phase(p.id)}>
                        <span className={`tp5-stepicon tp5-stepicon--${sm.tone}`} aria-hidden="true">{icon(sm.tone, idx + 1)}</span>
                        <span className="tp5-stepcard__text">
                          <strong>{p.number} {p.title}</strong>
                          <span className="tp5-subtle tp5-small">{p.deliverable}</span>
                          <span className={`tp5-loz tp5-loz--${sm.tone === 'neutral' ? 'neutral' : sm.tone}`} style={{ alignSelf: 'flex-start', marginTop: 4 }}>{sm.label}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <section className="tp5-card tp5-qcard tp5-life__phase">
                  <div className="tp5-section__head" style={{ marginBottom: 0 }}>
                    <h2 className="tp5-h2">{phase.number} {phase.title} · {phase.deliverable}</h2>
                    <span className="tp5-subtle tp5-small">{phase.subtitle}{phase.id === 'design' ? ': hallazgos en documentos antes de construir' : ''}</span>
                  </div>
                  {phase.id === 'design' ? renderDesign5(current, phase) : renderPhase(current, phase, progress)}
                </section>
              </>
            )}
          </section>
        </div>
      </div>
    );
  };

  if (loading) return <TestPulseLoader size={64} text="Cargando ciclo de vida..." />;

  if (ctx.newDesign) return renderV5();

  return (
    // The app shell hides overflow, so this view scrolls by itself.
    <div style={{ height: '100%', overflowY: 'auto', boxSizing: 'border-box' }}>
    {/* v4.30.1: full width like the other modules (it used to stop at 1200px, centred). */}
    <div style={{ padding: '16px 20px', width: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '14px' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.15rem', color: 'var(--jira-text, #172B4D)' }}>Ciclo de vida de QA</h2>
          <div style={styles.muted}>Fases del marco de trabajo y entregables de cada iniciativa.</div>
        </div>
        {!canEdit && !loadError && (
          <span style={{ ...styles.muted, marginLeft: 'auto' }} title="Un administrador del proyecto define quién edita en Configuración → Editores de Lifecycle.">
            Solo lectura
          </span>
        )}
        {/* v4.29.0: the tab is kept in memory, so fresh data is requested only from here. */}
        <button type="button" className="btn-secondary" style={{ marginLeft: canEdit ? 'auto' : undefined }} onClick={reloadAll}
          disabled={loading} title="Volver a leer iniciativas, cifras de Jira y cronograma">
          ↻ Actualizar
        </button>
        {!loadError && initiatives.length > 0 && (
          <button type="button" className="btn-secondary" onClick={toggleGeneralTimeline}>
            {generalTimeline.open ? 'Ocultar cronograma general' : 'Cronograma general'}
          </button>
        )}
        {canEdit && !initiativeForm && (
          <button type="button" className="btn-primary"
            onClick={() => setInitiativeForm({ name: '', description: '' })}>
            + Nueva iniciativa
          </button>
        )}
      </div>

      {loadError && <div style={{ ...styles.card, padding: '12px', color: '#AE2A19', marginBottom: '12px' }}>No se pudo cargar el ciclo de vida: {loadError}</div>}
      {initiativeForm && renderInitiativeForm()}
      {renderGeneralTimeline()}

      {!loadError && initiatives.length === 0 && !initiativeForm && (
        <div style={{ ...styles.card, padding: '28px', textAlign: 'center' }}>
          <div style={{ fontWeight: 700, color: 'var(--jira-text, #172B4D)', marginBottom: '4px' }}>Aún no hay iniciativas en este proyecto</div>
          <div style={styles.muted}>Crea una iniciativa para registrar sus entregables desde la fase de planeación y Shift-Left.</div>
        </div>
      )}

      {initiatives.map(renderInitiative)}
    </div>
    </div>
  );
};

export default LifecycleView;
