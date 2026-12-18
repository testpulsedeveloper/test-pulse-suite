/**
 * ReportsView.jsx — data side of Calidad: scopes cycles and bugs to the selected plan / cycles /
 * versions, and builds the executive report (modal, PDF, snapshot). QualityView5 draws the screen.
 * v8.0.1: the classic 4.x screen that lived here was removed (docs/RETIRO_DISENO_ANTERIOR.md).
 */
import { extractVersions, bugMatchesCycle } from '../utils/bugCycleMatch';
import { scopeEnvironmentText } from '../utils/cycleEnvironment';
import { executiveSemaforo } from '../utils/executiveSemaforo';
import React from 'react';
import { isDefectType, projectOfKey } from '../utils/bugLinks';
import { router } from '@forge/bridge';
import TestPulseLoader from '../components/TestPulseLoader';
import { LIVERPOOL_LOGO_WHITE_ANIMATED_B64, LIVERPOOL_LOGO_WHITE_B64 } from '../assets/liverpool-logo-b64';
import packageJson from '../../package.json';
import { normalizeUiStatus, formatBugCreatedDate, formatBugAge } from '../utils/constants';

const APP_VERSION = `v${packageJson.version || '4.3.0'}`;

// ─── Cache of business hours per bug, used by the QA KPIs widget (v4.17.0) ────────────────────
// formatBugAge walks the calendar minute by minute to count business time, which is expensive
// for bugs that have been open for weeks. The Reports view re-renders often (filters, hover,
// background sync), so the result is kept here. The key includes everything that can change the
// answer; for open bugs it also includes the current hour, so their age is refreshed hourly.
const bugBusinessHoursCache = new Map();
const BUG_HOURS_CACHE_MAX = 3000;

function cachedBugBusinessHours(bug) {
  if (!bug) return 0;
  const created = bug.created || bug.rawFields?.created || '';
  const resolved = bug.resolutiondate || bug.rawFields?.resolutiondate || '';
  const isDone = Boolean(bug.isDone);
  const hourBucket = isDone ? '' : Math.floor(Date.now() / 3600000);
  const cacheKey = [
    bug.key || bug.id || '', created, resolved, isDone, bug.status || '',
    bug.lastTerminalAt || '', bug.reopenedAt || '', bug.onHoldSince || '',
    bug.resolutionBusinessHours ?? '', bug.activeBusinessHours ?? '', bug.onHoldBusinessHours ?? '',
    hourBucket
  ].join('|');
  if (bugBusinessHoursCache.has(cacheKey)) return bugBusinessHoursCache.get(cacheKey);
  const hours = formatBugAge(created, resolved, isDone, bug)?.hours || 0;
  // Simple bound: the cache is small and cheap to rebuild, so it is emptied when it grows too much.
  if (bugBusinessHoursCache.size >= BUG_HOURS_CACHE_MAX) bugBusinessHoursCache.clear();
  bugBusinessHoursCache.set(cacheKey, hours);
  return hours;
}

import { runKeyOfExecution, runKeyOfLink } from '../utils/affectedRuns';
// Test Pulse 5.0 (v4.45.0): Calidad rebuilt from the approved boards.
import QualityView5 from './QualityView5';
export default function ReportsView({ ctx }) {
  const {
    addNotification,
    context,
    executiveReportBuild,
    executiveReportShowBlockers,
    setExecutiveReportShowBlockers,
    executiveReportContainerRef,
    executiveReportModalOpen,
    executiveReportNotes,
    executiveReportSubject,
    findTc,
    folderPaths,
    isCycleInPlan,
    isHydratingReport,
    loadReportData,
    perCycleCacheRef,
    projectConfig,
    projects,
    reportData,
    reportLoading,
    reportSelectedCycles,
    reportSelectedPlans,
    reportSelectedVersions,
    selectedProjectId,
    setExecutiveReportBuild,
    setExecutiveReportModalOpen,
    setExecutiveReportNotes,
    setExecutiveReportSubject,
    testCases,
    testCycles,
    testPlans,
    unlinkedBugs
  } = ctx;

    // Show TestPulseLoader only on initial load if no reportData is available yet
    if (reportLoading && (!reportData.cycles || reportData.cycles.length === 0)) {
      return (
        <TestPulseLoader
          size={64}
          text="Cargando métricas y tableros de Reports..."
        />
      );
    }

    if (reportData._loadError && (!reportData.cycles || reportData.cycles.length === 0)) {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '4rem', gap: '1rem', color: 'var(--text-secondary)' }}>
          <div style={{ fontSize: '2rem' }}>⚠️</div>
          <div style={{ fontWeight: 500 }}>El reporte tardó demasiado en cargar</div>
          <div style={{ fontSize: '0.85rem', marginBottom: '0.5rem' }}>Intenta de nuevo con el botón de abajo</div>
          <button className="btn-primary" onClick={() => loadReportData(selectedProjectId, projectConfig, false, true)} style={{ padding: '0.5rem 1.2rem' }}>
            🔄 Reintentar
          </button>
        </div>
      );
    }

    // 1. Plan Cycles (all cycles within the selected plan(s), or all cycles if no plan filter)
    const baseReportCycles = reportData.cycles || [];
    let planCycles = baseReportCycles.map(c => {
      const tcCycle = (testCycles || []).find(tc => String(tc.id) === String(c.id));
      const rawCSched = c.schedule?.value || c.schedule;
      const rawTcSched = tcCycle?.schedule?.value || tcCycle?.schedule;
      const mergedSchedule = (rawCSched && (rawCSched.startDate || rawCSched.endDate))
        ? rawCSched
        : ((rawTcSched && (rawTcSched.startDate || rawTcSched.endDate)) ? rawTcSched : (rawCSched || rawTcSched || null));
      const cMerged = {
        ...tcCycle,
        ...c,
        planId: c.planId || tcCycle?.planId || null,
        schedule: mergedSchedule,
        version: c.version || tcCycle?.version,
        versions: c.versions || tcCycle?.versions,
        fixVersions: c.fixVersions || tcCycle?.fixVersions,
        build: c.build || tcCycle?.build,
        buildVersion: c.buildVersion || tcCycle?.buildVersion,
        rawFields: c.rawFields || tcCycle?.rawFields
      };
      const cIdStr = String(c.id);
      const cached = perCycleCacheRef.current[cIdStr];
      if (cached && Array.isArray(cached) && cached.length > 0) {
        const execMap = new Map();
        (c.execution || []).forEach(item => {
          const k = item.testCaseKey || item.key || item.id;
          if (k) execMap.set(String(k), item);
        });
        // Live in-memory execution from Planning/Execution takes precedence for completeness & latest status,
        // while respecting backend bug sanitization (so moved/deleted bugs are never resurrected from cache).
        (cached || []).forEach(item => {
          const k = item.testCaseKey || item.key || item.id;
          if (k) {
            const existing = execMap.get(String(k));
            if (existing) {
              const baseBugs = Array.isArray(existing.linkedBugs) ? existing.linkedBugs : (item.linkedBugs || []);
              const mergedBugs = baseBugs.map(b => {
                const cb = (item.linkedBugs || []).find(x => x.key === b.key) || {};
                const eb = (existing.linkedBugs || []).find(x => x.key === b.key) || reportData?.bugMap?.[b.key] || {};
                return { ...cb, ...eb, ...b, severity: eb.severity || b.severity || cb.severity, summary: eb.summary || b.summary || cb.summary };
              });
              execMap.set(String(k), { ...existing, ...item, linkedBugs: mergedBugs });
            } else {
              execMap.set(String(k), item);
            }
          }
        });
        return {
          ...cMerged,
          execution: Array.from(execMap.values())
        };
      }
      return cMerged;
    });

    // Also include any cycles from testCycles that might belong to the plan but aren't yet in reportData
    (testCycles || []).forEach(tcCycle => {
      const exists = planCycles.some(pc => String(pc.id) === String(tcCycle.id));
      if (!exists) {
        const cIdStr = String(tcCycle.id);
        const cached = perCycleCacheRef.current[cIdStr] || [];
        planCycles.push({
          ...tcCycle,
          id: tcCycle.id,
          key: tcCycle.key,
          summary: tcCycle.summary,
          planId: tcCycle.planId,
          schedule: tcCycle.schedule?.value || tcCycle.schedule || null,
          version: tcCycle.version,
          versions: tcCycle.versions,
          fixVersions: tcCycle.fixVersions,
          build: tcCycle.build,
          buildVersion: tcCycle.buildVersion,
          rawFields: tcCycle.rawFields,
          execution: cached
        });
      }
    });

    if (reportSelectedPlans && reportSelectedPlans.length > 0) {
      planCycles = planCycles.filter(c => reportSelectedPlans.some(pId => isCycleInPlan(c, pId) || String(pId) === String(c.planId)));
    }

    // Helper to extract clean version strings and semantic versions from an entity (bug, cycle, etc.)
    // Helper to test if any item (bug, cycle, execution, test case) matches reportSelectedVersions
    const matchSelectedVersions = (item, selectedVers) => {
      if (!selectedVers || !Array.isArray(selectedVers) || selectedVers.length === 0) return true;
      if (!item) return false;

      const isBugItem = isActualBug(item);
      const itemVer = extractVersions(item, isBugItem);
      const targetsLower = selectedVers.map(t => String(t).trim().toLowerCase());
      const wantsSinVersion = targetsLower.includes('sin versión') || targetsLower.includes('sin version');

      if (itemVer.versions.length === 0 && itemVer.semanticVersions.length === 0) {
        return wantsSinVersion;
      }

      for (const t of targetsLower) {
        if (t === 'sin versión' || t === 'sin version') continue;
        const tSemVers = t.match(/\b\d+(\.\d+)+\b/g) || [];
        if (tSemVers.length > 0 && itemVer.semanticVersions.length > 0) {
          if (tSemVers.some(tsv => itemVer.semanticVersions.includes(tsv))) {
            return true;
          }
        }
        for (const ex of itemVer.versions) {
          if (ex === t || ex.includes(t) || t.includes(ex)) {
            return true;
          }
        }
      }

      return false;
    };

    // Helper to determine if a bug belongs to a specific cycle
    // Which bugs belong to which cycle: utils/bugCycleMatch.js (shared with the Testing Exit Report).

    // 2. Cycle-filtered Cycles (cycles filtered by specific cycle selection for Runs & Cycle Bugs)
    let filteredCycles = planCycles;
    if (reportSelectedCycles && reportSelectedCycles.length > 0) {
      filteredCycles = filteredCycles.filter(c => reportSelectedCycles.some(rcId => String(rcId) === String(c.id)));
    }

    const currentProjObj = projects.find(p => String(p.id) === String(selectedProjectId) || String(p.key) === String(selectedProjectId));
    const currentProjKey = currentProjObj?.key || (selectedProjectId && isNaN(selectedProjectId) ? String(selectedProjectId) : null);

    // ── Bug & Field Extraction Helpers ──
    const isActualBug = (bug) => {
      if (!bug || !bug.key) return false;
      // 0. v5.0.1: a bug of ANOTHER project counts when it is a defect (bugs are often reported in
      //    a dev / support project); before, it was dropped and linked bugs vanished from Calidad.
      if (currentProjKey) {
        const upperProjKey = String(currentProjKey).trim().toUpperCase();
        const bugProj = projectOfKey(bug.key);
        if (upperProjKey && bugProj && bugProj !== upperProjKey) {
          const typeName = typeof bug.issuetype === 'object' ? bug.issuetype?.name : bug.issuetype;
          return isDefectType(typeName || 'Bug', projectConfig);
        }
        if (bug.project) {
          const pKey = typeof bug.project === 'object' ? (bug.project.key || bug.project.id) : String(bug.project);
          if (pKey && String(pKey).trim().toUpperCase() !== upperProjKey && String(pKey).trim() !== String(selectedProjectId).trim()) {
            return false;
          }
        }
      }
      // 1. Exclude if key/id matches any known test case in the system
      if (testCases.some(t => String(t.id) === String(bug.id) || String(t.key) === String(bug.key))) {
        return false;
      }
      // 2. Exclude if key/id matches any known test cycle or test plan
      if (testCycles.some(c => String(c.id) === String(bug.id) || String(c.key) === String(bug.key))) {
        return false;
      }
      if (testPlans.some(p => String(p.id) === String(bug.id) || String(p.key) === String(bug.key))) {
        return false;
      }
      // 3. Exclude if summary has test management prefix
      if (bug.summary && (bug.summary.startsWith('[Test Case]') || bug.summary.startsWith('TC-') || bug.summary.startsWith('[Test Plan]') || bug.summary.startsWith('[Test Cycle]'))) {
        return false;
      }
      // 4. Strict issue type verification (only bug, error, defecto, defect, falla, incidente, incident, problem)
      const rawType = (bug.issuetype || bug.issueType?.name || bug.issueType || bug.rawFields?.issuetype?.name || '').toLowerCase().trim();
      if (rawType) {
        const validBugKeywords = ['bug', 'error', 'defecto', 'defect', 'falla', 'incidente', 'incident', 'problem', 'problema', 'fallo', 'anomalia', 'anomalía'];
        const isBug = validBugKeywords.some(kw => rawType.includes(kw));
        if (!isBug) return false;
      }
      // 5. Verify bug still exists in current project's live bugMap or unlinkedBugs
      const mapBug = reportData?.bugMap?.[bug.key];
      const projBug = (unlinkedBugs || []).find(ub => ub.key === bug.key);
      if (!mapBug && !projBug && !bug.rawFields && (!bug.summary || bug.summary === 'Defecto detectado en ciclo')) {
        return false;
      }
      if (reportData?._loadedAt && !reportData?._isSnapshot && !isHydratingReport && !mapBug && !projBug) {
        return false;
      }
      return true;
    };

    // Strict *Severity normalization: checks customfield_10238, customfields holding severity, or explicit severity
    const normalizeSeverity = (rawSev, rawFields) => {
      let s = '';
      if (rawFields?.['customfield_10238']) {
        const sf = rawFields['customfield_10238'];
        s = typeof sf === 'object' ? (sf.value || sf.name || sf.label || String(sf)) : String(sf);
      } else if (rawFields) {
        for (const [fKey, fVal] of Object.entries(rawFields)) {
          if (fKey.startsWith('customfield_') && fVal) {
            const vStr = typeof fVal === 'object' ? (fVal.value || fVal.name || '') : String(fVal);
            if (['bloqueante', 'crítico', 'critico', 'mayor', 'menor', 'medio', 'media', 'blocker', 'critical', 'major', 'minor', 'medium', 'alta', 'high', 'low'].includes(String(vStr).toLowerCase())) {
              s = vStr;
              break;
            }
          }
        }
      }
      if (!s && rawSev && rawSev !== 'N/A' && rawSev !== 'Sin definir') {
        s = String(rawSev).trim();
      }

      if (!s || s === 'Sin definir' || s === 'N/A') return 'Sin definir';

      const low = s.toLowerCase();
      if (low.includes('bloq') || low.includes('blocker')) return 'Bloqueante';
      if (low.includes('crit') || low.includes('crític')) return 'Crítico';
      if (low.includes('may') || low.includes('major') || low.includes('alta') || low.includes('high')) return 'Mayor';
      if (low.includes('med') || low.includes('medio') || low.includes('media')) return 'Medio';
      if (low.includes('men') || low.includes('minor') || low.includes('baja') || low.includes('low') || low.includes('trivial')) return 'Menor';
      return s;
    };

    // Strict business rule: ONLY 'closed', 'cerrado', 'cerrada' are considered closed; everything else is open!
    const isBugDone = (b) => {
      if (!b) return false;
      const statusStr = (typeof b === 'string' ? b : (b.status || b.fields?.status?.name || b.rawFields?.status?.name || '')).toLowerCase().trim();
      return ['closed', 'cerrado', 'cerrada'].includes(statusStr);
    };

    // Validates whether the bug's current status actually corresponds to a resolved/validation/closed state.
    // Prevents inventing or displaying stale Jira resolutions (e.g. "Listo" when status is "Análisis" or "Abierto").
    const isBugStatusResolved = (statusStr, isDoneFlag) => {
      const low = String(statusStr || '').toLowerCase().trim();
      return (
        Boolean(isDoneFlag) ||
        low.includes('resuelta') ||
        low.includes('resuelto') ||
        low.includes('resolved') ||
        low.includes('validaci') ||
        low.includes('validation') ||
        low.includes('cerrada') ||
        low.includes('cerrado') ||
        low.includes('closed') ||
        low.includes('done') ||
        low.includes('listo') ||
        low.includes('finalizad') ||
        low.includes('completad') ||
        low.includes('solucionad')
      );
    };

    const resolveValidBugResolution = (bugObj, isDoneFlag) => {
      const statusStr = bugObj?.status || bugObj?.fields?.status?.name || bugObj?.rawFields?.status?.name || '';
      if (!isBugStatusResolved(statusStr, isDoneFlag)) {
        return 'Sin resolver';
      }
      let rawRes = 'Sin resolver';
      if (bugObj?.resolution && typeof bugObj.resolution === 'string' && bugObj.resolution !== 'Unresolved' && bugObj.resolution !== 'Sin resolver') {
        rawRes = bugObj.resolution;
      } else if (bugObj?.rawFields?.resolution?.name && bugObj.rawFields.resolution.name !== 'Unresolved') {
        rawRes = bugObj.rawFields.resolution.name;
      } else if (typeof bugObj?.resolution === 'object' && bugObj.resolution?.name && bugObj.resolution.name !== 'Unresolved') {
        rawRes = bugObj.resolution.name;
      }
      return rawRes || 'Sin resolver';
    };

    // Test Type extraction helper for filtering Functional tests
    const getTestType = (tc, ex) => {
      const raw = tc?.rawFields?.['customfield_10535'] || 
                  (projectConfig?.testTypeFieldId && tc?.rawFields?.[projectConfig.testTypeFieldId]) ||
                  tc?.testType ||
                  tc?.tipoPrueba ||
                  ex?.rawFields?.['customfield_10535'] ||
                  ex?.testType ||
                  '';
      if (typeof raw === 'object' && raw !== null) {
        return (raw.value || raw.name || raw.label || String(raw)).trim();
      }
      return String(raw || '').trim();
    };

    const isFunctionalTest = (tc, ex) => {
      const tType = getTestType(tc, ex).toLowerCase();
      // If empty/undefined, Test Pulse defaults to 'Funcional'
      if (!tType) return true;
      if (tType.includes('no funcional') || tType.includes('no-funcional') || tType.includes('non-functional')) {
        return false;
      }
      return tType.includes('func') || tType === 'funcional' || tType === 'functional';
    };

    let totalCases = 0;
    let passed = 0;
    let failed = 0;
    let blocked = 0;
    let notRun = 0;
    // v4.39.0: one entry per run in scope, for the First Pass Yield KPI (status, first result and
    // number of linked bugs). Filled in the same loop that counts the statuses: no extra work.
    const firstPassRuns = [];
    let totalResolutionHours = 0;
    let resolvedCount = 0;

    // Custom metrics
    const featureStats = {};
    // ── 1. Plan-Level Bugs (Consolidated across all cycles in plan, all statuses) ──
    const planAllBugsMap = new Map();
    planCycles.forEach(cycle => {
      if (cycle.execution && Array.isArray(cycle.execution)) {
        const seenTcInCycle = new Set();
        cycle.execution.forEach((ex, idx) => {
          const tcKey = ex.key || ex.testCaseKey || (findTc(ex.id)?.key) || '';
          const tcId = String(ex.id || ex.testCaseId || '');
          const dedupeKey = tcKey ? `key_${tcKey}` : (tcId ? `id_${tcId}` : `item_${idx}`);
          if (seenTcInCycle.has(dedupeKey)) return;
          seenTcInCycle.add(dedupeKey);

          if (ex.linkedBugs && Array.isArray(ex.linkedBugs)) {
            const tc = findTc(ex.id);
            const tcKeyDisplay = tc ? tc.key : (ex.key || `TC-${ex.id}`);
            const tcSummary = tc ? tc.summary : (ex.summary || 'Caso de prueba');

            ex.linkedBugs.forEach(rawBug => {
              if (!rawBug || !rawBug.key || !isActualBug(rawBug)) return;

              const bugKey = rawBug.key;
              const projectBug = (unlinkedBugs || []).find(ub => ub.key === bugKey);
              const mapBug = reportData?.bugMap?.[bugKey];
              const bug = {
                ...rawBug,
                ...(mapBug || {}),
                ...(projectBug || {}),
                summary: mapBug?.summary || projectBug?.summary || ((rawBug.summary && rawBug.summary !== 'Defecto detectado en ciclo') ? rawBug.summary : 'Defecto detectado en ciclo'),
                severity: mapBug?.severity || projectBug?.severity || ((rawBug.severity && rawBug.severity !== 'Sin definir') ? rawBug.severity : 'Sin definir'),
                assignee: mapBug?.assignee || projectBug?.assignee || ((rawBug.assignee && rawBug.assignee !== 'Sin asignar') ? rawBug.assignee : 'Sin asignar'),
                status: mapBug?.status || projectBug?.status || rawBug.status || 'Abierto',
                resolution: mapBug?.resolution || projectBug?.resolution || rawBug.resolution || 'Sin resolver',
                created: mapBug?.created || projectBug?.created || rawBug.created || rawBug.rawFields?.created || null,
                resolutiondate: mapBug?.resolutiondate || projectBug?.resolutiondate || rawBug.resolutiondate || rawBug.rawFields?.resolutiondate || null,
                duedate: mapBug?.duedate || projectBug?.duedate || rawBug.duedate || rawBug.rawFields?.duedate || null,
                version: mapBug?.version || projectBug?.version || rawBug.version || 'Sin versión',
                versions: mapBug?.versions || projectBug?.versions || rawBug.versions || [],
                fixVersions: mapBug?.fixVersions || projectBug?.fixVersions || rawBug.fixVersions || [],
                rawFields: mapBug?.rawFields || projectBug?.rawFields || rawBug.rawFields
              };

              // Ensure bug belongs to this cycle (checks version compatibility and execution)
              if (!bugMatchesCycle(bug, cycle)) return;

              const isDone = isBugDone(bug);
              const finalSeverity = normalizeSeverity(bug.severity, bug.rawFields);
              const resName = resolveValidBugResolution(bug, isDone);

              const rawAff = bug.versions || bug.rawFields?.versions || [];
              const rawFix = bug.fixVersions || bug.rawFields?.fixVersions || [];
              const affectsVersions = (Array.isArray(rawAff) ? rawAff : [rawAff]).map(v => typeof v === 'object' ? (v.name || v.value || String(v)) : String(v)).filter(Boolean);
              const fixVersions = (Array.isArray(rawFix) ? rawFix : [rawFix]).map(v => typeof v === 'object' ? (v.name || v.value || String(v)) : String(v)).filter(Boolean);
              const versionDisplay = (bug.version && bug.version !== 'Sin versión')
                ? bug.version 
                : (affectsVersions.length > 0 ? affectsVersions.join(', ') : (fixVersions.length > 0 ? fixVersions.join(', ') : 'Sin versión'));

              const cycleName = cycle.summary || cycle.key || String(cycle.id);
              const cycleMatchesVersion = !reportSelectedVersions || reportSelectedVersions.length === 0 || matchSelectedVersions(cycle, reportSelectedVersions);
              const shouldAddCycle = cycleMatchesVersion || !reportSelectedVersions || reportSelectedVersions.length === 0;

              if (!planAllBugsMap.has(bugKey)) {
                planAllBugsMap.set(bugKey, {
                  key: bugKey,
                  summary: bug.summary || 'Defecto detectado en ciclo',
                  severity: finalSeverity,
                  assignee: (typeof bug.assignee === 'object' && bug.assignee !== null) ? (bug.assignee.displayName || bug.assignee.name || 'Sin asignar') : (bug.assignee || 'Sin asignar'),
                  status: bug.status || (isDone ? 'Cerrado' : 'Abierto'),
                  resolution: resName,
                  isDone: isDone,
                  version: versionDisplay,
                  versions: affectsVersions,
                  fixVersions: fixVersions,
                  created: bug.created || bug.rawFields?.created || null,
                  resolutiondate: bug.resolutiondate || bug.rawFields?.resolutiondate || null,
                  duedate: bug.duedate || null,
                  isReopened: Boolean(bug.isReopened),
                  reopenedAt: bug.reopenedAt || null,
                  reopenCount: bug.reopenCount || 0,
                  isOnHold: Boolean(bug.isOnHold),
                  onHoldSince: bug.onHoldSince || null,
                  onHoldBusinessHours: typeof bug.onHoldBusinessHours === 'number' ? bug.onHoldBusinessHours : null,
                  activeBusinessHours: typeof bug.activeBusinessHours === 'number' ? bug.activeBusinessHours : null,
                  resolutionBusinessHours: typeof bug.resolutionBusinessHours === 'number' ? bug.resolutionBusinessHours : null,
                  lastTerminalAt: bug.lastTerminalAt || null,
                  cycles: shouldAddCycle ? new Set([cycleName]) : new Set(),
                  affectedCases: new Map()
                });
              } else {
                if (shouldAddCycle) {
                  planAllBugsMap.get(bugKey).cycles.add(cycleName);
                }
              }

              const entry = planAllBugsMap.get(bugKey);
              entry.affectedCases.set(runKeyOfExecution(cycle, ex), {
                id: ex.id,
                key: tcKeyDisplay,
                summary: tcSummary,
                status: ex.status,
                cycleName: cycleName
              });
            });
          }
        });
      }
    });

    // ── 2. Cycle-Level Runs & Bugs (Scoped to filteredCycles) ──
    const cycleAllBugsMap = new Map();

    filteredCycles.forEach(cycle => {
      if (cycle.execution && Array.isArray(cycle.execution)) {
        const cycleName = cycle.summary || cycle.key || `Ciclo-${cycle.id}`;
        const seenTcInCycle = new Set();
        cycle.execution.forEach((ex, idx) => {
          const tcKey = ex.key || ex.testCaseKey || (findTc(ex.id)?.key) || '';
          const tcId = String(ex.id || ex.testCaseId || '');
          const dedupeKey = tcKey ? `key_${tcKey}` : (tcId ? `id_${tcId}` : `item_${idx}`);
          if (seenTcInCycle.has(dedupeKey)) return;
          seenTcInCycle.add(dedupeKey);

          const tc = findTc(ex.id);

          const normExStatus = normalizeUiStatus(ex.status);
          totalCases++;
          firstPassRuns.push({
            status: normExStatus,
            firstResult: ex.firstResult ? normalizeUiStatus(ex.firstResult) : null,
            linkedBugs: Array.isArray(ex.linkedBugs) ? ex.linkedBugs.length : 0
          });
          if (normExStatus === 'Passed') passed++;
          else if (normExStatus === 'Failed') failed++;
          else if (normExStatus === 'Blocked') blocked++;
          else notRun++;
          
          // Feature / Module (Only Functional Tests)
          const tcFeature = tc || findTc(ex.id);
          if (tcFeature && tcFeature.folderId && isFunctionalTest(tcFeature, ex)) {
            const fObj = folderPaths.find(f => f.id === tcFeature.folderId);
            if (fObj) {
              const folderPath = fObj.path;
              if (!featureStats[folderPath]) featureStats[folderPath] = { passed: 0, failed: 0, blocked: 0, notRun: 0, total: 0 };
              featureStats[folderPath].total++;
              if (normExStatus === 'Passed') featureStats[folderPath].passed++;
              else if (normExStatus === 'Failed') featureStats[folderPath].failed++;
              else if (normExStatus === 'Blocked') featureStats[folderPath].blocked++;
              else featureStats[folderPath].notRun++;
            }
          }

          // Bugs tracking (Scoped to selected cycle(s))
          if (ex.linkedBugs && Array.isArray(ex.linkedBugs)) {
            const tcKeyDisplay = tc ? tc.key : (ex.key || `TC-${ex.id}`);
            const tcSummary = tc ? tc.summary : (ex.summary || 'Caso de prueba');

            ex.linkedBugs.forEach(rawBug => {
              if (!rawBug || !rawBug.key || !isActualBug(rawBug)) return;

              const bugKey = rawBug.key;
              const projectBug = (unlinkedBugs || []).find(ub => ub.key === bugKey);
              const mapBug = reportData?.bugMap?.[bugKey];
              const bug = {
                ...rawBug,
                ...(mapBug || {}),
                ...(projectBug || {}),
                summary: mapBug?.summary || projectBug?.summary || ((rawBug.summary && rawBug.summary !== 'Defecto detectado en ciclo') ? rawBug.summary : 'Defecto detectado en ciclo'),
                severity: mapBug?.severity || projectBug?.severity || ((rawBug.severity && rawBug.severity !== 'Sin definir') ? rawBug.severity : 'Sin definir'),
                assignee: mapBug?.assignee || projectBug?.assignee || ((rawBug.assignee && rawBug.assignee !== 'Sin asignar') ? rawBug.assignee : 'Sin asignar'),
                status: mapBug?.status || projectBug?.status || rawBug.status || 'Abierto',
                resolution: mapBug?.resolution || projectBug?.resolution || rawBug.resolution || 'Sin resolver',
                created: mapBug?.created || projectBug?.created || rawBug.created || rawBug.rawFields?.created || null,
                resolutiondate: mapBug?.resolutiondate || projectBug?.resolutiondate || rawBug.resolutiondate || rawBug.rawFields?.resolutiondate || null,
                duedate: mapBug?.duedate || projectBug?.duedate || rawBug.duedate || rawBug.rawFields?.duedate || null,
                version: mapBug?.version || projectBug?.version || rawBug.version || 'Sin versión',
                versions: mapBug?.versions || projectBug?.versions || rawBug.versions || [],
                fixVersions: mapBug?.fixVersions || projectBug?.fixVersions || rawBug.fixVersions || [],
                rawFields: mapBug?.rawFields || projectBug?.rawFields || rawBug.rawFields
              };

              // Ensure bug belongs to this cycle (checks version compatibility and execution)
              if (!bugMatchesCycle(bug, cycle)) return;

              const isDone = isBugDone(bug);
              const finalSeverity = normalizeSeverity(bug.severity, bug.rawFields);
              const resName = resolveValidBugResolution(bug, isDone);

              const rawAff = bug.versions || bug.rawFields?.versions || [];
              const rawFix = bug.fixVersions || bug.rawFields?.fixVersions || [];
              const affectsVersions = (Array.isArray(rawAff) ? rawAff : [rawAff]).map(v => typeof v === 'object' ? (v.name || v.value || String(v)) : String(v)).filter(Boolean);
              const fixVersions = (Array.isArray(rawFix) ? rawFix : [rawFix]).map(v => typeof v === 'object' ? (v.name || v.value || String(v)) : String(v)).filter(Boolean);
              const versionDisplay = (bug.version && bug.version !== 'Sin versión')
                ? bug.version 
                : (affectsVersions.length > 0 ? affectsVersions.join(', ') : (fixVersions.length > 0 ? fixVersions.join(', ') : 'Sin versión'));

              // 1. Add to cycleAllBugsMap (All bugs found in the selected cycle runs)
              if (!cycleAllBugsMap.has(bugKey)) {
                cycleAllBugsMap.set(bugKey, {
                  key: bugKey,
                  summary: bug.summary || 'Defecto detectado en ciclo',
                  severity: finalSeverity,
                  assignee: (typeof bug.assignee === 'object' && bug.assignee !== null) ? (bug.assignee.displayName || bug.assignee.name || 'Sin asignar') : (bug.assignee || 'Sin asignar'),
                  status: bug.status || (isDone ? 'Cerrado' : 'Abierto'),
                  resolution: resName,
                  isDone: isDone,
                  version: versionDisplay,
                  versions: affectsVersions,
                  fixVersions: fixVersions,
                  created: bug.created || bug.rawFields?.created || null,
                  resolutiondate: bug.resolutiondate || bug.rawFields?.resolutiondate || null,
                  duedate: bug.duedate || null,
                  isReopened: Boolean(bug.isReopened),
                  reopenedAt: bug.reopenedAt || null,
                  reopenCount: bug.reopenCount || 0,
                  isOnHold: Boolean(bug.isOnHold),
                  onHoldSince: bug.onHoldSince || null,
                  onHoldBusinessHours: typeof bug.onHoldBusinessHours === 'number' ? bug.onHoldBusinessHours : null,
                  activeBusinessHours: typeof bug.activeBusinessHours === 'number' ? bug.activeBusinessHours : null,
                  resolutionBusinessHours: typeof bug.resolutionBusinessHours === 'number' ? bug.resolutionBusinessHours : null,
                  lastTerminalAt: bug.lastTerminalAt || null,
                  cycles: new Set([cycleName]),
                  affectedCases: new Map()
                });
              } else {
                cycleAllBugsMap.get(bugKey).cycles.add(cycleName);
              }

              const allEntry = cycleAllBugsMap.get(bugKey);
              allEntry.affectedCases.set(runKeyOfExecution(cycle, ex), {
                id: ex.id,
                key: tcKeyDisplay,
                summary: tcSummary,
                status: ex.status,
                cycleName: cycleName
              });

            });
          }
        });
      }
    });

    // Filter project bugs by workspace project and valid bug type
    const relevantProjectBugs = unlinkedBugs.filter(b => {
      if (!isActualBug(b)) return false;
      if (b.project) {
        const pKey = typeof b.project === 'object' ? (b.project.key || b.project.id) : String(b.project);
        if (currentProjKey && pKey && pKey !== currentProjKey && !b.key.startsWith(currentProjKey + '-')) return false;
      } else if (currentProjKey && b.key && !b.key.startsWith(currentProjKey + '-')) {
        return false;
      }
      return true;
    });

    const allBugsMap = new Map(planAllBugsMap);

    relevantProjectBugs.forEach(ub => {
      const isDone = isBugDone(ub);
      const finalSeverity = normalizeSeverity(ub.severity, ub.rawFields);
      const isLinkedToAnyTest = ub.isLinked || (ub.linkedTests && ub.linkedTests.length > 0);

      const rawAff = ub.versions || ub.rawFields?.versions || [];
      const rawFix = ub.fixVersions || ub.rawFields?.fixVersions || [];
      const affectsVersions = (Array.isArray(rawAff) ? rawAff : [rawAff]).map(v => typeof v === 'object' ? (v.name || v.value || String(v)) : String(v)).filter(Boolean);
      const fixVersions = (Array.isArray(rawFix) ? rawFix : [rawFix]).map(v => typeof v === 'object' ? (v.name || v.value || String(v)) : String(v)).filter(Boolean);
      const versionDisplay = (ub.version && ub.version !== 'Sin versión')
        ? ub.version 
        : (affectsVersions.length > 0 ? affectsVersions.join(', ') : (fixVersions.length > 0 ? fixVersions.join(', ') : 'Sin versión'));

      // Resolve origin cycles for any linked tests / runs
      const foundCycles = new Set();
      const affectedMap = new Map();

      // Search target cycles: target cycles for Plan bugs should ALWAYS be planCycles (or all project cycles if no plan selected)
      const targetCyclesForBugs = (reportSelectedPlans && reportSelectedPlans.length > 0)
        ? (planCycles || [])
        : (testCycles && testCycles.length > 0 ? testCycles : (reportData?.cycles || []));

      // 1. Populate affectedMap if bug has linked test cases in Jira
      if (ub.linkedTests && ub.linkedTests.length > 0) {
        ub.linkedTests.forEach(lt => {
          // v7.0.1: only a link to a TEST RUN is an affected case (see utils/affectedRuns.js);
          // links to the cycle, the plan or the test case itself are not executions.
          const runKey = runKeyOfLink(lt);
          if (runKey) {
            affectedMap.set(runKey, {
              key: lt.key,
              summary: lt.summary,
              status: lt.status || 'Ejecutado',
              type: lt.type
            });
          }
        });
      }

      // 2. Associate bug to cycle ONLY if bug belongs to that cycle (via execution or version match)
      targetCyclesForBugs.forEach(c => {
        const cName = c.summary || c.key || String(c.id);
        if (bugMatchesCycle(ub, c)) {
          foundCycles.add(cName);
        }
      });

      // Also include in cycleAllBugsMap if it matches any of the currently filteredCycles
      const matchedFilteredCycles = new Set();
      (filteredCycles || []).forEach(fc => {
        const fcName = fc.summary || fc.key || String(fc.id);
        if (bugMatchesCycle(ub, fc)) {
          matchedFilteredCycles.add(fcName);
        }
      });

      const ubResName = resolveValidBugResolution(ub, isDone);
      const normalizedAssignee = (typeof ub.assignee === 'object' && ub.assignee !== null)
        ? (ub.assignee.displayName || ub.assignee.name || 'Sin asignar')
        : (ub.assignee || 'Sin asignar');

      if (matchedFilteredCycles.size > 0) {
        if (!cycleAllBugsMap.has(ub.key)) {
          cycleAllBugsMap.set(ub.key, {
            key: ub.key,
            summary: ub.summary || 'Defecto detectado en ciclo',
            severity: finalSeverity,
            assignee: normalizedAssignee,
            status: ub.status || (isDone ? 'Cerrado' : 'Abierto'),
            resolution: ubResName,
            isDone: isDone,
            version: versionDisplay,
            versions: affectsVersions,
            fixVersions: fixVersions,
            created: ub.created || ub.rawFields?.created || null,
            resolutiondate: ub.resolutiondate || ub.rawFields?.resolutiondate || null,
            duedate: ub.duedate || ub.rawFields?.duedate || null,
            isReopened: Boolean(ub.isReopened),
            reopenedAt: ub.reopenedAt || null,
            reopenCount: ub.reopenCount || 0,
            isOnHold: Boolean(ub.isOnHold),
            onHoldSince: ub.onHoldSince || null,
            onHoldBusinessHours: typeof ub.onHoldBusinessHours === 'number' ? ub.onHoldBusinessHours : null,
            activeBusinessHours: typeof ub.activeBusinessHours === 'number' ? ub.activeBusinessHours : null,
            resolutionBusinessHours: typeof ub.resolutionBusinessHours === 'number' ? ub.resolutionBusinessHours : null,
            lastTerminalAt: ub.lastTerminalAt || null,
            cycles: new Set(matchedFilteredCycles),
            affectedCases: new Map(affectedMap)
          });
        } else {
          const entry = cycleAllBugsMap.get(ub.key);
          matchedFilteredCycles.forEach(cn => entry.cycles.add(cn));
          affectedMap.forEach((v, k) => { if (!entry.affectedCases.has(k)) entry.affectedCases.set(k, v); });
          if ((!entry.assignee || entry.assignee === 'Sin asignar') && normalizedAssignee !== 'Sin asignar') {
            entry.assignee = normalizedAssignee;
          }
        }

      }

      if (allBugsMap.has(ub.key)) {
        // Bug was already registered in a cycle execution of this plan — enrich its linked test details
        const existing = allBugsMap.get(ub.key);
        affectedMap.forEach((val, k) => {
          if (!existing.affectedCases.has(k)) {
            existing.affectedCases.set(k, val);
          }
        });
        // Only add inferred cycle if existing has no direct execution cycle
        if (!existing.cycles || existing.cycles.size === 0) {
          foundCycles.forEach(cName => {
            existing.cycles.add(cName);
          });
        }
        if ((!existing.assignee || existing.assignee === 'Sin asignar') && normalizedAssignee !== 'Sin asignar') {
          existing.assignee = normalizedAssignee;
        }
        if (!existing.version || existing.version === 'Sin versión') {
          existing.version = versionDisplay;
        }
        if (!existing.created) {
          existing.created = ub.created || ub.rawFields?.created || null;
        }
        if (!existing.resolutiondate) {
          existing.resolutiondate = ub.resolutiondate || ub.rawFields?.resolutiondate || null;
        }
        if (!existing.duedate) {
          existing.duedate = ub.duedate || ub.rawFields?.duedate || null;
        }
        if (ub.isReopened && !existing.isReopened) {
          existing.isReopened = true;
          existing.reopenedAt = ub.reopenedAt || existing.reopenedAt;
          existing.reopenCount = ub.reopenCount || existing.reopenCount;
        }
        if (ub.isOnHold && !existing.isOnHold) {
          existing.isOnHold = true;
          existing.onHoldSince = ub.onHoldSince || existing.onHoldSince;
        }
        if (typeof ub.activeBusinessHours === 'number' && typeof existing.activeBusinessHours !== 'number') {
          existing.activeBusinessHours = ub.activeBusinessHours;
        }
        if (typeof ub.resolutionBusinessHours === 'number' && typeof existing.resolutionBusinessHours !== 'number') {
          existing.resolutionBusinessHours = ub.resolutionBusinessHours;
        }
      } else {
        // Bug is in the project but wasn't part of planAllBugsMap
        // Include if it matched a target cycle OR when no specific Test Plan filter is active
        const noPlanFilterActive = !reportSelectedPlans || reportSelectedPlans.length === 0;
        if (foundCycles.size > 0 || noPlanFilterActive) {
          allBugsMap.set(ub.key, {
            key: ub.key,
            summary: ub.summary || (isLinkedToAnyTest ? 'Defecto vinculado a prueba' : 'Defecto sin vincular'),
            severity: finalSeverity,
            assignee: normalizedAssignee,
            status: ub.status || (isDone ? 'Cerrado' : 'Abierto'),
            resolution: ubResName,
            isDone: isDone,
            isUnlinked: !isLinkedToAnyTest && foundCycles.size === 0,
            version: versionDisplay,
            versions: affectsVersions,
            fixVersions: fixVersions,
            created: ub.created || ub.rawFields?.created || null,
            resolutiondate: ub.resolutiondate || ub.rawFields?.resolutiondate || null,
            duedate: ub.duedate || ub.rawFields?.duedate || null,
            isReopened: Boolean(ub.isReopened),
            reopenedAt: ub.reopenedAt || null,
            reopenCount: ub.reopenCount || 0,
            isOnHold: Boolean(ub.isOnHold),
            onHoldSince: ub.onHoldSince || null,
            onHoldBusinessHours: typeof ub.onHoldBusinessHours === 'number' ? ub.onHoldBusinessHours : null,
            activeBusinessHours: typeof ub.activeBusinessHours === 'number' ? ub.activeBusinessHours : null,
            resolutionBusinessHours: typeof ub.resolutionBusinessHours === 'number' ? ub.resolutionBusinessHours : null,
            lastTerminalAt: ub.lastTerminalAt || null,
            cycles: foundCycles,
            affectedCases: affectedMap
          });
        }

      }
    });

    const sortBugsByCreatedDesc = (a, b) => {
      const timeA = a && a.created ? new Date(a.created).getTime() : 0;
      const timeB = b && b.created ? new Date(b.created).getTime() : 0;
      const validA = isNaN(timeA) ? 0 : timeA;
      const validB = isNaN(timeB) ? 0 : timeB;
      if (validA !== validB) return validB - validA;
      const numA = parseInt((a?.key || '').split('-')[1] || '0', 10);
      const numB = parseInt((b?.key || '').split('-')[1] || '0', 10);
      if (numA !== numB) return numB - numA;
      return (b?.key || '').localeCompare(a?.key || '');
    };

    let planGeneralBugsList = Array.from(allBugsMap.values()).map(item => ({
      ...item,
      cycleList: item.cycles && item.cycles.size > 0 ? Array.from(item.cycles).join(', ') : 'Sin vincular',
      affectedCount: item.affectedCases ? item.affectedCases.size : 0,
      affectedCasesList: item.affectedCases ? Array.from(item.affectedCases.values()) : []
    })).sort(sortBugsByCreatedDesc);

    // Strictly scope planGeneralBugsList to the selected test plan(s)
    // NOTE: It intentionally ignores the cycle filter (reportSelectedCycles) so that Table 2 represents the whole Plan
    if (reportSelectedPlans && reportSelectedPlans.length > 0) {
      planGeneralBugsList = planGeneralBugsList.filter(b => 
        planCycles.some(pc => bugMatchesCycle(b, pc))
      );
    }

    // Filter by affected version if selected
    if (reportSelectedVersions && reportSelectedVersions.length > 0) {
      planGeneralBugsList = planGeneralBugsList.filter(b => matchSelectedVersions(b, reportSelectedVersions));
    }

    // Cycle-specific Bug Totals (Used in Runs subview and Cycle bugs)
    let cycleAllBugsList = Array.from(cycleAllBugsMap.values()).map(item => ({
      ...item,
      cycleList: item.cycles && item.cycles.size > 0 ? Array.from(item.cycles).join(', ') : 'Sin vincular',
      affectedCount: item.affectedCases ? item.affectedCases.size : 0,
      affectedCasesList: item.affectedCases ? Array.from(item.affectedCases.values()) : []
    })).sort(sortBugsByCreatedDesc);

    const activeCyclesForVersions = (reportSelectedCycles && reportSelectedCycles.length > 0)
      ? filteredCycles
      : ((reportSelectedPlans && reportSelectedPlans.length > 0) ? planCycles : (planCycles.length > 0 ? planCycles : (testCycles || [])));

    // Extract available versions for filtering across dashboard entities
    const availableDashboardVersions = Array.from(new Set(
      [
        ...(planGeneralBugsList.flatMap(b => b.versions || (b.version && b.version !== 'Sin versión' ? [b.version] : []))),
        ...(activeCyclesForVersions.flatMap(c => {
          const cVers = extractVersions(c, false);
          return cVers.versions;
        }))
      ].filter(Boolean)
    )).sort((a, b) => a.localeCompare(b));

    // Filter by affected version if selected
    if (reportSelectedVersions && reportSelectedVersions.length > 0) {
      cycleAllBugsList = cycleAllBugsList.filter(b => matchSelectedVersions(b, reportSelectedVersions));
    }

    // Global / Plan-wide Bug Totals (Used in Bugs subview)
    const totalAllPlanBugs = planGeneralBugsList.length;
    const totalAllBugs = totalAllPlanBugs;
    const totalOpenPlanBugs = planGeneralBugsList.filter(b => !b.isDone).length;
    const totalOpenBugs = totalOpenPlanBugs;
    const totalClosedPlanBugs = planGeneralBugsList.filter(b => b.isDone).length;
    const totalClosedBugs = totalClosedPlanBugs;

    const totalCycleBugs = cycleAllBugsList.length;
    const openCycleBugs = cycleAllBugsList.filter(b => !b.isDone).length;
    const closedCycleBugs = cycleAllBugsList.filter(b => b.isDone).length;

    // Calculate MTTR strictly from closed bugs belonging to the active/selected cycle(s) (cycleAllBugsList)
    cycleAllBugsList.forEach(bug => {
      if (bug.isDone) {
        // Pass `bug` metadata as 4th argument so MTTR excludes closed intervals and On Hold pauses
        const bugAgeInfo = formatBugAge(
          bug.created || bug.rawFields?.created,
          bug.resolutiondate || bug.rawFields?.resolutiondate,
          true,
          bug
        );
        if (bugAgeInfo && typeof bugAgeInfo.hours === 'number' && bugAgeInfo.hours > 0) {
          totalResolutionHours += bugAgeInfo.hours;
          resolvedCount++;
        }
      }
    });

    const evaluados = passed + failed + blocked;
    const successRate = evaluados > 0 ? ((passed / evaluados) * 100).toFixed(1) : '0.0';
    const allTotal = passed + failed + blocked + notRun;
    const coverageRate = allTotal > 0 ? ((evaluados / allTotal) * 100).toFixed(1) : '0.0';

    // Calc angles for donut
    const pPct = allTotal > 0 ? (passed / allTotal) * 100 : 0;
    const fPct = allTotal > 0 ? (failed / allTotal) * 100 : 0;
    const bPct = allTotal > 0 ? (blocked / allTotal) * 100 : 0;
    const nPct = allTotal > 0 ? (notRun / allTotal) * 100 : (allTotal === 0 ? 100 : 0);

    const avgResolutionHours = resolvedCount > 0 ? (totalResolutionHours / resolvedCount).toFixed(1) : '0';

    const ctxProj = context?.extension?.project;
    const currentProjectObj = projects.find(p => String(p.id) === String(selectedProjectId) || String(p.key) === String(selectedProjectId));
    
    // Project Name & Key resolution
    let currentProjectName = currentProjectObj?.name;
    if (!currentProjectName && ctxProj) {
      if (!selectedProjectId || String(ctxProj.id) === String(selectedProjectId) || String(ctxProj.key) === String(selectedProjectId)) {
        currentProjectName = ctxProj.name;
      }
    }
    if (!currentProjectName && ctxProj?.name) {
      currentProjectName = ctxProj.name;
    }

    let currentProjectKey = currentProjectObj?.key || ctxProj?.key || '';
    if (!currentProjectKey && selectedProjectId && isNaN(Number(selectedProjectId))) {
      currentProjectKey = selectedProjectId;
    }
    if (!currentProjectKey) {
      const sampleBug = Array.from(allBugsMap.values())[0];
      if (sampleBug?.key && sampleBug.key.includes('-')) {
        currentProjectKey = sampleBug.key.split('-')[0];
      } else if (testCases[0]?.key && testCases[0].key.includes('-')) {
        currentProjectKey = testCases[0].key.split('-')[0];
      }
    }

    // Clean up numeric-only names like "19919"
    if (!currentProjectName || /^\d+$/.test(String(currentProjectName).trim())) {
      if (ctxProj?.name && !/^\d+$/.test(String(ctxProj.name).trim())) {
        currentProjectName = ctxProj.name;
      } else if (currentProjectKey) {
        currentProjectName = currentProjectKey;
      } else {
        currentProjectName = 'Proyecto';
      }
    }

    const projectDisplay = (currentProjectName && currentProjectKey && currentProjectName !== currentProjectKey && !/^\d+$/.test(currentProjectKey))
      ? `${currentProjectName} (${currentProjectKey})`
      : currentProjectName;

    const buildExecutiveReportData = (customSubject = '', customNotes = '', customBuild = null, showPlanBlockers = Boolean(executiveReportShowBlockers)) => {
      const baseUrl = context?.siteUrl || '';
      const now = new Date();
      const dateFormatted = now.toLocaleDateString('es-ES', { 
        day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' 
      });

      // Scope description
      let scopeCyclesText = 'Todos los ciclos del proyecto';
      if (reportSelectedCycles.length === 1) {
        scopeCyclesText = filteredCycles[0]?.summary || 'Ciclo seleccionado';
      } else if (reportSelectedCycles.length > 1) {
        scopeCyclesText = `${reportSelectedCycles.length} Ciclos seleccionados (${filteredCycles.map(c => c.summary).slice(0, 3).join(', ')}${filteredCycles.length > 3 ? '...' : ''})`;
      }

      // v8.11.2: environment(s) of the cycles in scope (Planeación › Calendario y metas › Ciclo).
      // It used to be a fixed "QA". Escaped: environment names are typed by admins.
      const scopeEnvText = scopeEnvironmentText(filteredCycles)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

      // v8.12.0: traffic light of the cycles in scope (same rule as Planeación › Salud del ciclo).
      const sem = executiveSemaforo(filteredCycles);
      const SEM_STYLE = {
        ok: { bg: '#E8F8F0', bd: '#B7EBCE', fg: '#0E8A4C', dot: '🟢' },
        risk: { bg: '#FFF7D6', bd: '#F8E6A0', fg: '#974F0C', dot: '🟡' },
        late: { bg: '#FFF1F0', bd: '#FFCCC7', fg: '#BF2600', dot: '🔴' },
        none: { bg: '#F8F9FA', bd: '#E2E8F0', fg: '#626F86', dot: '⚪' },
        closed: { bg: '#F8F9FA', bd: '#E2E8F0', fg: '#626F86', dot: '⚪' }
      };
      const escTxt = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const semOverall = SEM_STYLE[sem.overall.key] || SEM_STYLE.none;
      // v8.13.0: only the overall light (the per-cycle list was too much detail for an executive).
      const semRowsHtml = false ? sem.rows.map(r => {
        const st = SEM_STYLE[r.key] || SEM_STYLE.none;
        return `<tr><td style="padding: 4px 8px; font-size: 12px; color: #172B4D;">${escTxt(r.name)}</td><td style="padding: 4px 8px; font-size: 12px; font-weight: 700; color: ${st.fg}; white-space: nowrap;">${st.dot} ${escTxt(r.label)}</td></tr>`;
      }).join('') : '';
      const semaforoHtml = sem.rows.length ? `
            <div class="tp-er-semaforo" style="background: ${semOverall.bg}; border: 1px solid ${semOverall.bd}; border-radius: 8px; padding: 12px 14px; margin-bottom: 18px;">
              <div style="font-size: 11px; font-weight: 700; color: #626F86; text-transform: uppercase; margin-bottom: 4px;">Semáforo${sem.rows.length > 1 ? ` · ${sem.rows.length} ciclos` : ' del ciclo'}</div>
              <div style="font-size: 18px; font-weight: 800; color: ${semOverall.fg};">${semOverall.dot} ${escTxt(sem.overall.text)}${sem.rows.length === 1 && sem.rows[0].label && sem.rows[0].key !== 'closed' ? ` <span style="font-size: 13px; font-weight: 600;">· ${escTxt(sem.rows[0].label.split(' · ')[1] || '')} de holgura</span>` : ''}</div>
              ${semRowsHtml ? `<table cellpadding="0" cellspacing="0" border="0" style="margin-top: 8px;">${semRowsHtml}</table>` : ''}
              <div style="font-size: 11px; color: #626F86; margin-top: 6px;">Misma regla que Planeación: holgura (avance de ejecución menos tiempo hábil transcurrido, en días) y % de casos fallidos, con los umbrales de cada ciclo en Calendario y metas${sem.rows.length > 1 ? '; con varios ciclos manda el abierto más atrasado' : ''}.</div>
            </div>` : '';

      let scopePlansText = 'Todos los planes';
      if (reportSelectedPlans.length === 1) {
        const pl = testPlans.find(p => String(p.id) === String(reportSelectedPlans[0]));
        scopePlansText = pl?.summary || 'Plan seleccionado';
      } else if (reportSelectedPlans.length > 1) {
        scopePlansText = `${reportSelectedPlans.length} Planes seleccionados`;
      }

      // Cycle bugs array (Scoped strictly to active cycle runs, filtered by version if selected)
      let cycleBugsArray = (cycleAllBugsList || []).slice().sort(sortBugsByCreatedDesc);

      // Blocker bugs from the general test plan bug table (Only Bloqueante / Blocker AND ONLY OPEN: "deberían ser sólo los abiertos. Los cerrados no importan.")
      const isBlockerBug = (bug) => {
        const s = String(bug.severity || '').toLowerCase();
        return s.includes('bloq') || s.includes('blocker');
      };
      let generalBlockerBugs = (planGeneralBugsList || []).filter(b => isBlockerBug(b) && !b.isDone);
      generalBlockerBugs.sort(sortBugsByCreatedDesc);
      const openGeneralBlockersCount = generalBlockerBugs.length;
      // v8.13.0: the Evaluación / Próximos pasos / Resumen texts count the OPEN BLOCKERS OF THE
      // DEFECTS LISTED IN THE REPORT (the cycle(s) in scope), with the same "Bloqueante" rule.
      // They used to count the plan-wide relation, so the text could say 1 while the list showed more.
      const openListedBlockersCount = (cycleAllBugsList || []).filter(b => isBlockerBug(b) && !b.isDone).length;
      const closedGeneralBlockersCount = (planGeneralBugsList || []).filter(b => isBlockerBug(b) && b.isDone).length;

      // Version extraction strictly from the selected cycles (or user specified)
      let scopeVersionsText = '';
      if (customBuild !== null && customBuild !== undefined) {
        scopeVersionsText = customBuild.trim();
      } else if (reportSelectedVersions && reportSelectedVersions.length > 0) {
        scopeVersionsText = reportSelectedVersions.join(', ');
      } else {
        const cycleVersionsSet = new Set();
        (filteredCycles || []).forEach(c => {
          const cVers = extractVersions(c, false);
          (cVers.versions || []).forEach(v => v && cycleVersionsSet.add(v));
        });
        if (cycleVersionsSet.size === 0) {
          cycleBugsArray.forEach(b => {
            if (b.version && b.version !== 'Sin versión') cycleVersionsSet.add(b.version);
            if (Array.isArray(b.versions)) b.versions.forEach(v => v && cycleVersionsSet.add(v));
            if (Array.isArray(b.fixVersions)) b.fixVersions.forEach(v => v && cycleVersionsSet.add(v));
          });
        }
        scopeVersionsText = cycleVersionsSet.size > 0 ? Array.from(cycleVersionsSet).join(', ') : '';
      }

      // ── 1. Table Rows: Cycle Bugs ──
      let tableRows = '';
      if (cycleBugsArray.length === 0) {
        tableRows = `
          <tr class="tp-er-tr-even">
            <td colspan="6" class="tp-er-empty-td" style="border: 1px solid #DFE1E6; padding: 14px; text-align: center; color: #006644; background-color: #E3FCEF; font-weight: 600;">
              🟢 No se registraron defectos vinculados en las ejecuciones del ciclo actual.
            </td>
          </tr>
        `;
      } else {
        cycleBugsArray.forEach((bug, idx) => {
          const isEven = idx % 2 === 0;
          const bgRow = isEven ? '#FFFFFF' : '#FAFBFC';
          const trClass = isEven ? 'tp-er-tr-even' : 'tp-er-tr-odd';
          
          // Severity styling (Liverpool & Jira harmonious tones)
          let sevBg = '#F4F5F7';
          let sevColor = '#172B4D';
          let sevClass = 'tp-er-sev-default';
          const sLow = (bug.severity || '').toLowerCase();
          if (sLow.includes('bloq') || sLow.includes('high') || sLow.includes('alt')) {
            sevBg = '#FFEBE6';
            sevColor = '#BF2600';
            sevClass = 'tp-er-sev-high';
          } else if (sLow.includes('crit')) {
            sevBg = '#FDF0F6';
            sevColor = '#C20062';
            sevClass = 'tp-er-sev-crit';
          } else if (sLow.includes('med') || sLow.includes('may')) {
            sevBg = '#FFF0B3';
            sevColor = '#172B4D';
            sevClass = 'tp-er-sev-med';
          } else if (sLow.includes('min') || sLow.includes('low') || sLow.includes('baj')) {
            sevBg = '#EAE6FF';
            sevColor = '#403294';
            sevClass = 'tp-er-sev-low';
          }

          // Dates, Aging & TTR (pass `bug` metadata for reopened counter reset & On Hold pause)
          const bugCreated = formatBugCreatedDate(bug.created);
          const bugAge = formatBugAge(bug.created, bug.resolutiondate, bug.isDone, bug);
          let resFormatted = null;
          if (bug.isDone && bug.resolutiondate) {
            resFormatted = formatBugCreatedDate(bug.resolutiondate);
          }

          // Status styling (On Hold uses blue/paused badge instead of red)
          const isBugOnHold = bugAge.tone === 'onhold';
          const statusBg = bug.isDone ? '#E3FCEF' : (isBugOnHold ? '#E9F2FF' : '#FFEBE6');
          const statusColor = bug.isDone ? '#006644' : (isBugOnHold ? '#0C66E4' : '#BF2600');
          const statusClass = bug.isDone ? 'tp-er-status-done' : (isBugOnHold ? 'tp-er-status-onhold' : 'tp-er-status-open');

          let agePillBg = '#E3FCEF';
          let agePillColor = '#006644';
          let agePillBorder = '#ABF5D1';
          let agePillClass = 'tp-er-age-green';
          if (!bug.isDone) {
            if (bugAge.tone === 'onhold') {
              agePillBg = '#E9F2FF';
              agePillColor = '#0C66E4';
              agePillBorder = '#CCE0FF';
              agePillClass = 'tp-er-age-onhold';
            } else if (bugAge.tone === 'orange') {
              agePillBg = '#FFF0B3';
              agePillColor = '#172B4D';
              agePillBorder = '#FFE380';
              agePillClass = 'tp-er-age-orange';
            } else if (bugAge.tone === 'red') {
              agePillBg = '#FFEBE6';
              agePillColor = '#BF2600';
              agePillBorder = '#FFBDAD';
              agePillClass = 'tp-er-age-red';
            }
          }

          const verVal = bug.version || (Array.isArray(bug.versions) && bug.versions.length > 0 ? bug.versions.join(', ') : (Array.isArray(bug.fixVersions) && bug.fixVersions.length > 0 ? bug.fixVersions.join(', ') : ''));

          tableRows += `
            <tr class="${trClass}" style="background-color: ${bgRow};">
              <td class="tp-er-td tp-er-fw-700 tp-er-w-15" style="border: 1px solid #DFE1E6; padding: 8px 8px; font-weight: 700; width: 15%; vertical-align: top;">
                <a href="${baseUrl}/browse/${bug.key}" class="tp-er-issue-link-pink" style="color: #E1007A; text-decoration: underline; font-size: 13px;" target="_blank">
                  ${bug.key}
                </a>
                ${verVal && verVal !== 'Sin versión' ? `
                  <div class="tp-er-mt-4" style="margin-top: 4px;">
                    <span class="tp-er-version-tag" style="font-size: 10px; font-weight: 700; color: #0C66E4; background-color: #E9F2FF; border: 1px solid #CCE0FF; padding: 1px 5px; border-radius: 4px; display: inline-block;">
                      🏷️ ${verVal}
                    </span>
                  </div>` : ''}
              </td>
              <td class="tp-er-td tp-er-fs-12 tp-er-w-31" style="border: 1px solid #DFE1E6; padding: 8px 8px; color: #172B4D; font-size: 12px; line-height: 1.35; width: 31%; word-break: break-word; overflow-wrap: break-word; vertical-align: top;">
                ${bug.summary || 'Sin resumen'}
              </td>
              <td class="tp-er-td tp-er-td-center tp-er-w-11" style="border: 1px solid #DFE1E6; padding: 8px 6px; text-align: center; width: 11%; vertical-align: top;">
                <span class="tp-er-badge ${sevClass}" style="display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; background-color: ${sevBg}; color: ${sevColor}; white-space: nowrap;">
                  ${bug.severity || 'Media'}
                </span>
              </td>
              <td class="tp-er-td tp-er-td-center tp-er-w-11" style="border: 1px solid #DFE1E6; padding: 8px 6px; text-align: center; width: 11%; vertical-align: top;">
                <span class="tp-er-badge ${statusClass}" style="display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; background-color: ${statusBg}; color: ${statusColor}; white-space: nowrap;">
                  ${isBugOnHold ? `⏸️ ${bug.status || 'ON HOLD'}` : (bug.status || (bug.isDone ? 'Cerrado' : 'Abierto'))}
                </span>
              </td>
              <td class="tp-er-td tp-er-fs-11 tp-er-w-20" style="border: 1px solid #DFE1E6; padding: 8px 8px; width: 20%; vertical-align: top; font-size: 11px;">
                <div class="tp-er-c-muted tp-er-mb-3" style="color: #626F86; margin-bottom: 3px;">
                  📅 <strong>Creado:</strong> ${bugCreated.dateStr}${bugCreated.timeStr ? ` ${bugCreated.timeStr}` : ''}
                </div>
                <div class="tp-er-age-pill ${agePillClass}" style="display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; background-color: ${agePillBg}; color: ${agePillColor}; border: 1px solid ${agePillBorder};">
                  ${bug.isDone ? `✅ ${bugAge.label}` : (isBugOnHold ? `⏸️ ${bugAge.label}` : `⏱️ ${bugAge.label}`)}
                </div>
                ${bug.isDone && resFormatted?.dateStr ? `
                  <div class="tp-er-c-green tp-er-fs-10 tp-er-mt-3" style="color: #006644; font-size: 10px; margin-top: 3px;">
                    🏁 Resuelto: ${resFormatted.dateStr}${resFormatted.timeStr ? ` ${resFormatted.timeStr}` : ''}
                  </div>` : ''}
              </td>
              <td class="tp-er-td tp-er-fs-11 tp-er-c-body-sub tp-er-w-12" style="border: 1px solid #DFE1E6; padding: 8px 8px; color: #44546F; font-size: 11px; width: 12%; word-break: break-word; vertical-align: top;">
                <div class="tp-er-fw-600 tp-er-c-dark" style="font-weight: 600; color: #172B4D;">${bug.assignee || 'Sin asignar'}</div>
                <div class="tp-er-c-muted tp-er-fs-10 tp-er-mt-2" style="color: #626F86; font-size: 10px; margin-top: 2px;">${bug.resolution || (bug.isDone ? 'Resuelto' : 'Sin resolver')}</div>
              </td>
            </tr>
          `;
        });
      }

      // ── 2. Table Rows: General Plan Blocker Bugs (Only Bloqueantes Abiertos) ──
      let generalBlockerTableRows = '';
      if (generalBlockerBugs.length === 0) {
        generalBlockerTableRows = `
          <tr class="tp-er-tr-even">
            <td colspan="6" class="tp-er-empty-td" style="border: 1px solid #DFE1E6; padding: 14px; text-align: center; color: #006644; background-color: #E3FCEF; font-weight: 600;">
              🟢 No se registran defectos bloqueantes abiertos en la relación general del plan de pruebas.
            </td>
          </tr>
        `;
      } else {
        generalBlockerBugs.forEach((bug, idx) => {
          const isEven = idx % 2 === 0;
          const bgRow = isEven ? '#FFFFFF' : '#FAFBFC';
          const trClass = isEven ? 'tp-er-tr-even' : 'tp-er-tr-odd';
          
          // Severity styling (Bloqueante Red Badge)
          const sevBg = '#FFEBE6';
          const sevColor = '#BF2600';

          // Dates, Aging & TTR (pass `bug` metadata for reopened counter reset & On Hold pause)
          const bugCreated = formatBugCreatedDate(bug.created);
          const bugAge = formatBugAge(bug.created, bug.resolutiondate, bug.isDone, bug);
          let resFormatted = null;
          if (bug.isDone && bug.resolutiondate) {
            resFormatted = formatBugCreatedDate(bug.resolutiondate);
          }

          // Status styling (On Hold uses blue/paused badge instead of red)
          const isBugOnHold = bugAge.tone === 'onhold';
          const statusBg = bug.isDone ? '#E3FCEF' : (isBugOnHold ? '#E9F2FF' : '#FFEBE6');
          const statusColor = bug.isDone ? '#006644' : (isBugOnHold ? '#0C66E4' : '#BF2600');
          const statusClass = bug.isDone ? 'tp-er-status-done' : (isBugOnHold ? 'tp-er-status-onhold' : 'tp-er-status-open');

          let agePillBg = '#E3FCEF';
          let agePillColor = '#006644';
          let agePillBorder = '#ABF5D1';
          let agePillClass = 'tp-er-age-green';
          if (!bug.isDone) {
            if (bugAge.tone === 'onhold') {
              agePillBg = '#E9F2FF';
              agePillColor = '#0C66E4';
              agePillBorder = '#CCE0FF';
              agePillClass = 'tp-er-age-onhold';
            } else if (bugAge.tone === 'orange') {
              agePillBg = '#FFF0B3';
              agePillColor = '#172B4D';
              agePillBorder = '#FFE380';
              agePillClass = 'tp-er-age-orange';
            } else if (bugAge.tone === 'red') {
              agePillBg = '#FFEBE6';
              agePillColor = '#BF2600';
              agePillBorder = '#FFBDAD';
              agePillClass = 'tp-er-age-red';
            }
          }

          const verVal = bug.version || (Array.isArray(bug.versions) && bug.versions.length > 0 ? bug.versions.join(', ') : (Array.isArray(bug.fixVersions) && bug.fixVersions.length > 0 ? bug.fixVersions.join(', ') : ''));
          const cycleDisplay = bug.cycleList && bug.cycleList !== 'Sin vincular' ? bug.cycleList : 'General del Plan';

          generalBlockerTableRows += `
            <tr class="${trClass}" style="background-color: ${bgRow};">
              <td class="tp-er-td tp-er-fw-700 tp-er-w-14" style="border: 1px solid #DFE1E6; padding: 8px 8px; font-weight: 700; width: 14%; vertical-align: top;">
                <a href="${baseUrl}/browse/${bug.key}" class="tp-er-issue-link-red" style="color: #DE350B; text-decoration: underline; font-size: 13px; font-weight: 800;" target="_blank">
                  ${bug.key}
                </a>
                ${verVal && verVal !== 'Sin versión' ? `
                  <div class="tp-er-mt-4" style="margin-top: 4px;">
                    <span class="tp-er-version-tag" style="font-size: 10px; font-weight: 700; color: #0C66E4; background-color: #E9F2FF; border: 1px solid #CCE0FF; padding: 1px 5px; border-radius: 4px; display: inline-block;">
                      🏷️ ${verVal}
                    </span>
                  </div>` : ''}
              </td>
              <td class="tp-er-td tp-er-fs-12 tp-er-w-28" style="border: 1px solid #DFE1E6; padding: 8px 8px; color: #172B4D; font-size: 12px; line-height: 1.35; width: 28%; word-break: break-word; overflow-wrap: break-word; vertical-align: top;">
                ${bug.summary || 'Sin resumen'}
              </td>
              <td class="tp-er-td tp-er-td-center tp-er-w-12" style="border: 1px solid #DFE1E6; padding: 8px 6px; text-align: center; width: 12%; vertical-align: top;">
                <span class="tp-er-badge tp-er-sev-blocker" style="display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; background-color: ${sevBg}; color: ${sevColor}; border: 1px solid #FFBDAD; white-space: nowrap;">
                  ✱ Bloqueante
                </span>
              </td>
              <td class="tp-er-td tp-er-td-center tp-er-w-11" style="border: 1px solid #DFE1E6; padding: 8px 6px; text-align: center; width: 11%; vertical-align: top;">
                <span class="tp-er-badge ${statusClass}" style="display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; background-color: ${statusBg}; color: ${statusColor}; white-space: nowrap;">
                  ${isBugOnHold ? `⏸️ ${bug.status || 'ON HOLD'}` : (bug.status || (bug.isDone ? 'Cerrado' : 'Abierto'))}
                </span>
              </td>
              <td class="tp-er-td tp-er-fs-11 tp-er-c-body-sub tp-er-w-15" style="border: 1px solid #DFE1E6; padding: 8px 6px; width: 15%; vertical-align: top; font-size: 11px; color: #44546F; word-break: break-word;">
                <div class="tp-er-fw-600 tp-er-c-dark" style="font-weight: 600; color: #172B4D;">🔄 ${cycleDisplay}</div>
                ${bug.affectedCount > 0 ? `<div class="tp-er-c-muted tp-er-fs-10 tp-er-mt-2" style="font-size: 10px; color: #626F86; margin-top: 2px;">${bug.affectedCount} caso(s) afectado(s)</div>` : ''}
              </td>
              <td class="tp-er-td tp-er-fs-11 tp-er-w-20" style="border: 1px solid #DFE1E6; padding: 8px 8px; width: 20%; vertical-align: top; font-size: 11px;">
                <div class="tp-er-c-muted tp-er-mb-3" style="color: #626F86; margin-bottom: 3px;">
                  📅 <strong>Creado:</strong> ${bugCreated.dateStr}${bugCreated.timeStr ? ` ${bugCreated.timeStr}` : ''}
                </div>
                <div class="tp-er-age-pill ${agePillClass}" style="display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; background-color: ${agePillBg}; color: ${agePillColor}; border: 1px solid ${agePillBorder};">
                  ${bug.isDone ? `✅ ${bugAge.label}` : (isBugOnHold ? `⏸️ ${bugAge.label}` : `⏱️ ${bugAge.label}`)}
                </div>
                ${bug.isDone && resFormatted?.dateStr ? `
                  <div class="tp-er-c-green tp-er-fs-10 tp-er-mt-2" style="color: #006644; font-size: 10px; margin-top: 2px;">
                    🏁 Resuelto: ${resFormatted.dateStr}${resFormatted.timeStr ? ` ${resFormatted.timeStr}` : ''}
                  </div>` : ''}
                <div class="tp-er-c-body-sub tp-er-fs-10 tp-er-mt-4" style="color: #44546F; font-size: 10px; margin-top: 4px;">
                  👤 <strong>Resp:</strong> ${bug.assignee || 'Sin asignar'}
                </div>
              </td>
            </tr>
          `;
        });
      }

      // Modules breakdown (Functional tests only)
      let moduleSectionHtml = '';
      const featureKeys = Object.keys(featureStats || {});
      if (featureKeys.length > 0) {
        let modRows = '';
        featureKeys.forEach((fk, idx) => {
          const mod = featureStats[fk];
          const mRate = mod.total > 0 ? ((mod.passed / mod.total) * 100).toFixed(0) : '0';
          const isEven = idx % 2 === 0;
          const trClass = isEven ? 'tp-er-tr-even' : 'tp-er-tr-odd';
          const rateColorClass = Number(mRate) >= 80 ? 'tp-er-c-green' : 'tp-er-c-danger';
          modRows += `
            <tr class="${trClass}" style="background-color: ${isEven ? '#FFFFFF' : '#FAFBFC'};">
              <td class="tp-er-td tp-er-fw-600 tp-er-c-dark" style="border: 1px solid #DFE1E6; padding: 6px 8px; font-weight: 600; color: #172B4D;" title="${escTxt(fk)}">${escTxt(String(fk).split(' > ').pop())}</td>
              <td class="tp-er-td tp-er-td-center tp-er-fw-700" style="border: 1px solid #DFE1E6; padding: 6px 6px; text-align: center; font-weight: 700;">${mod.total}</td>
              <td class="tp-er-td tp-er-td-center tp-er-fw-700 tp-er-c-green" style="border: 1px solid #DFE1E6; padding: 6px 6px; text-align: center; color: #006644; font-weight: 700;">${mod.passed}</td>
              <td class="tp-er-td tp-er-td-center tp-er-fw-700 tp-er-c-danger" style="border: 1px solid #DFE1E6; padding: 6px 6px; text-align: center; color: #DE350B; font-weight: 700;">${mod.failed}</td>
              <td class="tp-er-td tp-er-td-center tp-er-fw-700 tp-er-c-orange" style="border: 1px solid #DFE1E6; padding: 6px 6px; text-align: center; color: #FF8B00; font-weight: 700;">${mod.blocked}</td>
              <td class="tp-er-td tp-er-td-center tp-er-fw-700 ${rateColorClass}" style="border: 1px solid #DFE1E6; padding: 6px 6px; text-align: center; font-weight: 700; color: ${Number(mRate) >= 80 ? '#006644' : '#DE350B'};">${mRate}%</td>
            </tr>
          `;
        });

        moduleSectionHtml = `
          <div class="tp-er-section-block" style="margin-bottom: 22px;">
            <div class="tp-er-section-title-navy" style="font-size: 13px; font-weight: 700; color: #002D62; text-transform: uppercase; margin-bottom: 8px; letter-spacing: 0.5px;">
              📁 Cobertura Funcional por Módulo / Funcionalidad
            </div>
            <table width="100%" cellpadding="6" cellspacing="0" border="0" class="tp-er-data-table" style="width: 100%; border-collapse: collapse; font-size: 12px; border: 1px solid #DFE1E6; border-radius: 6px; overflow: hidden;">
              <thead class="tp-er-thead-gray">
                <tr style="background-color: #F4F5F7; color: #172B4D;">
                  <th class="tp-er-th-left" style="border: 1px solid #DFE1E6; padding: 8px 10px; text-align: left; font-weight: 700;">Módulo / Carpeta</th>
                  <th class="tp-er-th-center" style="border: 1px solid #DFE1E6; padding: 8px 6px; text-align: center; font-weight: 700;">Total</th>
                  <th class="tp-er-th-center tp-er-c-green" style="border: 1px solid #DFE1E6; padding: 8px 6px; text-align: center; font-weight: 700; color: #006644;">Pasados</th>
                  <th class="tp-er-th-center tp-er-c-danger" style="border: 1px solid #DFE1E6; padding: 8px 6px; text-align: center; font-weight: 700; color: #DE350B;">Fallidos</th>
                  <th class="tp-er-th-center tp-er-c-orange" style="border: 1px solid #DFE1E6; padding: 8px 6px; text-align: center; font-weight: 700; color: #FF8B00;">Bloqueados</th>
                  <th class="tp-er-th-center" style="border: 1px solid #DFE1E6; padding: 8px 6px; text-align: center; font-weight: 700;">% Éxito</th>
                </tr>
              </thead>
              <tbody>
                ${modRows}
              </tbody>
            </table>
          </div>
        `;
      }

      // Verdict Text
      let verdictText = '';
      const numSuccess = Number(successRate);
      if (numSuccess >= 90 && openCycleBugs === 0 && openListedBlockersCount === 0) {
        verdictText = '🟢 <strong>Estado Favorable (Aprobado):</strong> La suite de pruebas presenta una alta tasa de éxito y no se registran defectos bloqueantes abiertos en el ciclo ni en el plan. El avance se encuentra en condiciones óptimas para pase a producción o liberación.';
      } else if (openListedBlockersCount > 0) {
        verdictText = `🔴 <strong>Estado Crítico (Defectos Bloqueantes Activos):</strong> Se detectaron <strong>${openListedBlockersCount} defecto(s) bloqueante(s) abiertos</strong> en el ciclo que impiden la liberación segura. La tasa de éxito actual es del ${successRate}%.`;
      } else if (numSuccess >= 75) {
        verdictText = `🟡 <strong>Estado con Observaciones (Riesgo Moderado):</strong> Se alcanzó una tasa de éxito del ${successRate}%, con ${openCycleBugs} defecto(s) abierto(s) en el ciclo que requieren seguimiento antes del cierre final.`;
      } else {
        verdictText = `🔴 <strong>Estado Crítico (Riesgo Alto):</strong> La tasa de éxito actual es del ${successRate}% con ${openCycleBugs} defecto(s) abierto(s) y ${failed} caso(s) fallido(s). Se recomienda estabilizar las incidencias reportadas antes de autorizar la liberación.`;
      }

      const htmlTemplate = `
        <div class="tp-er-root" style="max-width: 780px; margin: 0 auto; background-color: #ffffff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #172B4D; border: 1px solid #E2E8F0; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 16px rgba(0, 45, 98, 0.08);">
          
          <!-- Header Banner (Liverpool Gradient & Logo) -->
          <div class="tp-er-header-banner" style="background: linear-gradient(135deg, #E1007A 0%, #002D62 100%); background-color: #E1007A; color: #ffffff; padding: 22px 26px;">
            <table width="100%" cellpadding="0" cellspacing="0" border="0" class="tp-er-header-table" style="width: 100%; border-collapse: collapse;">
              <tr>
                <td class="tp-er-header-left" style="vertical-align: middle;">
                  <div class="tp-er-header-subtitle" style="font-size: 13px; font-weight: 800; letter-spacing: 1.2px; text-transform: uppercase; color: #FFE0F0; margin-bottom: 8px;">
                    ⚡ TEST PULSE SUITE • REPORTE DE ESTATUS
                  </div>
                  <div class="tp-er-header-logo-wrap" style="margin-top: 4px;">
                    <img src="${LIVERPOOL_LOGO_WHITE_B64 || LIVERPOOL_LOGO_WHITE_ANIMATED_B64}" alt="Liverpool" class="liverpool-animated-logo tp-er-header-logo" style="height: 30px; width: auto; max-width: 150px; display: block; border: 0;" />
                  </div>
                </td>
                <td class="tp-er-header-right" style="vertical-align: middle; text-align: right;">
                  <span class="tp-er-header-date" style="display: inline-block; padding: 6px 14px; background: rgba(255, 255, 255, 0.2); border: 1px solid rgba(255, 255, 255, 0.3); border-radius: 20px; font-size: 12px; font-weight: 600; color: #ffffff;">
                    📅 ${dateFormatted}
                  </span>
                </td>
              </tr>
            </table>
          </div>

          <div class="tp-er-body" style="padding: 24px 26px;">
            
            <!-- Project & Scope Meta Box -->
            <div class="tp-er-meta-box" style="background-color: #FDF8FA; border: 1px solid #F3D3E2; border-radius: 8px; margin-bottom: 22px; padding: 12px 16px;">
              <table width="100%" cellpadding="0" cellspacing="0" border="0" class="tp-er-meta-table" style="width: 100%; border-collapse: collapse;">
                <tr>
                  <td class="tp-er-meta-td" style="padding: 4px 8px; font-size: 13px; vertical-align: top;">
                    <strong class="tp-er-meta-label" style="color: #626F86; font-size: 11px; text-transform: uppercase;">Proyecto:</strong><br/>
                    <span class="tp-er-meta-val-pink" style="font-weight: 700; color: #E1007A; font-size: 14px;">${projectDisplay}</span>
                  </td>
                  <td class="tp-er-meta-td" style="padding: 4px 8px; font-size: 13px; vertical-align: top;">
                    <strong class="tp-er-meta-label" style="color: #626F86; font-size: 11px; text-transform: uppercase;">Ambiente:</strong><br/>
                    <span class="tp-er-meta-val-navy" style="font-weight: 700; color: #002D62; font-size: 14px;">🟢 ${scopeEnvText}</span>
                  </td>
                  <td class="tp-er-meta-td" style="padding: 4px 8px; font-size: 13px; vertical-align: top;">
                    <strong class="tp-er-meta-label" style="color: #626F86; font-size: 11px; text-transform: uppercase;">Plan(es):</strong><br/>
                    <span class="tp-er-meta-val-dark" style="font-weight: 600; color: #172B4D;">${scopePlansText}</span>
                  </td>
                  <td class="tp-er-meta-td" style="padding: 4px 8px; font-size: 13px; vertical-align: top;">
                    <strong class="tp-er-meta-label" style="color: #626F86; font-size: 11px; text-transform: uppercase;">Ciclo(s):</strong><br/>
                    <span class="tp-er-meta-val-dark" style="font-weight: 600; color: #172B4D;">${scopeCyclesText}</span>
                  </td>
                  <td class="tp-er-meta-td" style="padding: 4px 8px; font-size: 13px; vertical-align: top;">
                    <strong class="tp-er-meta-label" style="color: #626F86; font-size: 11px; text-transform: uppercase;">Versión / Build:</strong><br/>
                    <span class="${scopeVersionsText ? 'tp-er-meta-val-blue' : 'tp-er-meta-val-muted'}" style="font-weight: 700; color: ${scopeVersionsText ? '#0C66E4' : '#626F86'}; font-size: 13px;">${scopeVersionsText || '(No especificado)'}</span>
                  </td>
                </tr>
              </table>
            </div>

            <!-- v8.12.0: traffic light (En tiempo / En riesgo / Retrasado) -->
            ${semaforoHtml}

            <!-- Executive KPI Grid (Cards) -->
            <table width="100%" cellpadding="0" cellspacing="0" border="0" class="tp-er-kpi-table" style="margin-bottom: 22px;">
              <tr>
                <!-- Card 1: Total Casos -->
                <td width="20%" class="tp-er-kpi-td-first" style="padding: 0 4px 0 0;">
                  <div class="tp-er-kpi-card tp-er-kpi-total" style="background: #F8F9FA; border: 1px solid #E2E8F0; border-radius: 8px; padding: 12px 8px; text-align: center;">
                    <div class="tp-er-kpi-title tp-er-c-muted" style="font-size: 11px; font-weight: 700; color: #626F86; text-transform: uppercase; margin-bottom: 4px;">Total Casos</div>
                    <div class="tp-er-kpi-num tp-er-c-navy" style="font-size: 22px; font-weight: 800; color: #002D62; line-height: 1.1;">${allTotal}</div>
                    <div class="tp-er-kpi-sub tp-er-c-muted" style="font-size: 11px; color: #626F86; margin-top: 4px;">${evaluados} evaluados</div>
                  </div>
                </td>

                <!-- Card 2: Tasa de Éxito -->
                <td width="20%" class="tp-er-kpi-td" style="padding: 0 4px;">
                  <div class="tp-er-kpi-card tp-er-kpi-success" style="background: #E8F8F0; border: 1px solid #B7EBCE; border-radius: 8px; padding: 12px 8px; text-align: center;">
                    <div class="tp-er-kpi-title tp-er-c-success" style="font-size: 11px; font-weight: 700; color: #0E8A4C; text-transform: uppercase; margin-bottom: 4px;">Tasa Éxito</div>
                    <div class="tp-er-kpi-num tp-er-c-success" style="font-size: 22px; font-weight: 800; color: #0E8A4C; line-height: 1.1;">${successRate}%</div>
                    <div class="tp-er-kpi-sub tp-er-c-success" style="font-size: 11px; color: #0E8A4C; margin-top: 4px;">${passed} Pasados</div>
                  </div>
                </td>

                <!-- Card 3: Cobertura -->
                <td width="20%" class="tp-er-kpi-td" style="padding: 0 4px;">
                  <div class="tp-er-kpi-card tp-er-kpi-coverage" style="background: #FDF2F7; border: 1px solid #F5B8D8; border-radius: 8px; padding: 12px 8px; text-align: center;">
                    <div class="tp-er-kpi-title tp-er-c-cov-sub" style="font-size: 11px; font-weight: 700; color: #C20062; text-transform: uppercase; margin-bottom: 4px;">Cobertura</div>
                    <div class="tp-er-kpi-num tp-er-c-pink" style="font-size: 22px; font-weight: 800; color: #E1007A; line-height: 1.1;">${coverageRate}%</div>
                    <div class="tp-er-kpi-sub tp-er-c-cov-sub" style="font-size: 11px; color: #C20062; margin-top: 4px;">${evaluados} ejecutados</div>
                  </div>
                </td>

                <!-- Card 4: Defectos del Ciclo -->
                <td width="20%" class="tp-er-kpi-td" style="padding: 0 4px;">
                  <div class="tp-er-kpi-card tp-er-kpi-defects" style="background: #FFF1F0; border: 1px solid #FFCCC7; border-radius: 8px; padding: 12px 8px; text-align: center;">
                    <div class="tp-er-kpi-title tp-er-c-crimson" style="font-size: 11px; font-weight: 700; color: #BF2600; text-transform: uppercase; margin-bottom: 4px;">Defectos Ciclo</div>
                    <div class="tp-er-kpi-num tp-er-c-red-val" style="font-size: 22px; font-weight: 800; color: #CF1322; line-height: 1.1;">${totalCycleBugs}</div>
                    <div class="tp-er-kpi-sub tp-er-c-crimson" style="font-size: 11px; color: #BF2600; margin-top: 4px;"><strong>${openCycleBugs}</strong> abiertos (${closedCycleBugs} cerrados)</div>
                  </div>
                </td>

                <!-- Card 5: MTTR -->
                <td width="20%" class="tp-er-kpi-td-last" style="padding: 0 0 0 4px;">
                  <div class="tp-er-kpi-card tp-er-kpi-mttr" style="background: #EEF2FB; border: 1px solid #CCD7F2; border-radius: 8px; padding: 12px 8px; text-align: center;">
                    <div class="tp-er-kpi-title tp-er-c-navy" style="font-size: 11px; font-weight: 700; color: #002D62; text-transform: uppercase; margin-bottom: 4px;">MTTR Prom.</div>
                    <div class="tp-er-kpi-num tp-er-c-navy" style="font-size: 22px; font-weight: 800; color: #002D62; line-height: 1.1;">${avgResolutionHours}h</div>
                    <div class="tp-er-kpi-sub tp-er-c-navy" style="font-size: 11px; color: #002D62; margin-top: 4px;">Resolución</div>
                  </div>
                </td>
              </tr>
            </table>

            ${(customNotes && typeof customNotes === 'string' && customNotes.trim().length > 0) ? `
            <!-- Observaciones y Notas Ejecutivas -->
            <div class="tp-er-notes-box" style="background-color: #F0F7FF; border: 1px solid #B9D5FF; border-left: 5px solid #002D62; border-radius: 8px; padding: 14px 18px; margin-bottom: 22px;">
              <div class="tp-er-notes-title" style="font-size: 13px; font-weight: 800; color: #002D62; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 6px;">
                📝 Observaciones y Notas Ejecutivas
              </div>
              <div class="tp-er-notes-body" style="font-size: 13px; color: #172B4D; line-height: 1.6; white-space: pre-wrap;">${customNotes.trim().replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>
            </div>
            ` : ''}

            <!-- Resumen de Cambios & Actividad del Ciclo -->
            <div class="tp-er-activity-box" style="background-color: #F8F9FA; border: 1px solid #E2E8F0; border-radius: 8px; padding: 14px 18px; margin-bottom: 22px;">
              <div class="tp-er-activity-header" style="margin-bottom: 10px;">
                <span class="tp-er-section-title-navy" style="font-size: 13px; font-weight: 800; color: #002D62; text-transform: uppercase; letter-spacing: 0.5px;">
                  📋 Resumen de Cambios & Actividad
                </span>
                <span class="tp-er-pill-gray tp-er-ml-8" style="font-size: 11px; font-weight: 600; color: #626F86; background: #EBECF0; padding: 2px 8px; border-radius: 12px; margin-left: 8px;">
                  Corte: ${dateFormatted}
                </span>
              </div>
              <table width="100%" cellpadding="0" cellspacing="0" border="0" class="tp-er-activity-table" style="font-size: 12px; line-height: 1.6; color: #172B4D;">
                <tr>
                  <td width="33%" class="tp-er-activity-col" style="vertical-align: top; padding-right: 12px;">
                    <div class="tp-er-activity-col-title tp-er-c-success" style="font-weight: 700; color: #0E8A4C; margin-bottom: 4px;">✅ Avance de Ejecución</div>
                    <div class="tp-er-activity-col-text" style="color: #44546F; font-size: 11.5px;">
                      • <strong>${evaluados}</strong> de ${allTotal} casos evaluados (<strong>${coverageRate}%</strong> cobertura).<br/>
                      • <strong>${passed}</strong> aprobados (${successRate}% éxito).
                    </div>
                  </td>
                  <td width="33%" class="tp-er-activity-col-sep" style="vertical-align: top; padding-right: 12px; border-left: 1px solid #E2E8F0; padding-left: 12px;">
                    <div class="tp-er-activity-col-title tp-er-c-danger" style="font-weight: 700; color: #DE350B; margin-bottom: 4px;">🐞 Estatus de Defectos</div>
                    <div class="tp-er-activity-col-text" style="color: #44546F; font-size: 11.5px;">
                      • <strong>${openCycleBugs}</strong> defecto(s) abiertos en el ciclo actual.<br/>
                      • <strong>${openListedBlockersCount}</strong> defecto(s) bloqueante(s) abiertos en el ciclo.<br/>
                      • MTTR de resolución: <strong>${avgResolutionHours}h</strong> hábiles.
                    </div>
                  </td>
                  <td width="34%" class="tp-er-activity-col-last" style="vertical-align: top; border-left: 1px solid #E2E8F0; padding-left: 12px;">
                    <div class="tp-er-activity-col-title tp-er-c-blue" style="font-weight: 700; color: #0C66E4; margin-bottom: 4px;">🎯 Estabilidad & Cierre</div>
                    <div class="tp-er-activity-col-text" style="color: #44546F; font-size: 11.5px;">
                      ${notRun > 0 ? `• Restan <strong>${notRun}</strong> caso(s) por ejecutar.<br/>` : `• <strong>100% de los casos</strong> evaluados en el ciclo.<br/>`}
                      ${openListedBlockersCount > 0 ? `• ⛔ <strong>${openListedBlockersCount} Bloqueante(s) Abierto(s)</strong> impiden liberación.` : (openCycleBugs === 0 ? `• 🟢 Sin defectos bloqueantes ni abiertos que impidan liberación.` : `• ⚠️ Requiere seguimiento de defectos antes de liberar.`)}
                    </div>
                  </td>
                </tr>
              </table>
            </div>

            <!-- Desglose de Ejecución (Visual Bar) -->
            <div class="tp-er-section-block" style="margin-bottom: 22px;">
              <div class="tp-er-section-title-navy" style="font-size: 13px; font-weight: 700; color: #002D62; text-transform: uppercase; margin-bottom: 8px; letter-spacing: 0.5px;">
                📊 Distribución de Ejecución
              </div>
              
              <!-- Progress Multi-Segment Bar -->
              <div class="tp-er-progress-wrap" style="height: 14px; border-radius: 6px; overflow: hidden; background-color: #EBECF0; margin-bottom: 8px;">
                <table width="100%" cellpadding="0" cellspacing="0" border="0" class="tp-er-progress-table" style="width: 100%; height: 14px; background-color: #EBECF0;">
                  <tr>
                    ${pPct > 0 ? `<td width="${pPct}%" class="tp-er-bar-seg tp-er-bar-pass" style="width: ${pPct}%; background-color: #28A745;"></td>` : ''}
                    ${fPct > 0 ? `<td width="${fPct}%" class="tp-er-bar-seg tp-er-bar-fail" style="width: ${fPct}%; background-color: #E1007A;"></td>` : ''}
                    ${bPct > 0 ? `<td width="${bPct}%" class="tp-er-bar-seg tp-er-bar-block" style="width: ${bPct}%; background-color: #FF9800;"></td>` : ''}
                    ${nPct > 0 ? `<td width="${nPct}%" class="tp-er-bar-seg tp-er-bar-notrun" style="width: ${nPct}%; background-color: #CBD5E1;"></td>` : ''}
                  </tr>
                </table>
              </div>

              <!-- Status Legend Grid -->
              <table width="100%" cellpadding="0" cellspacing="0" border="0" class="tp-er-legend-table" style="font-size: 12px;">
                <tr>
                  <td width="25%" class="tp-er-legend-td" style="color: #172B4D;">
                    <span class="tp-er-dot tp-er-bar-pass" style="display: inline-block; width: 10px; height: 10px; border-radius: 50%; background-color: #28A745; margin-right: 6px;"></span>
                    <strong>Pasados:</strong> ${passed} (${pPct.toFixed(1)}%)
                  </td>
                  <td width="25%" class="tp-er-legend-td" style="color: #172B4D;">
                    <span class="tp-er-dot tp-er-bar-fail" style="display: inline-block; width: 10px; height: 10px; border-radius: 50%; background-color: #E1007A; margin-right: 6px;"></span>
                    <strong>Fallidos:</strong> ${failed} (${fPct.toFixed(1)}%)
                  </td>
                  <td width="25%" class="tp-er-legend-td" style="color: #172B4D;">
                    <span class="tp-er-dot tp-er-bar-block" style="display: inline-block; width: 10px; height: 10px; border-radius: 50%; background-color: #FF9800; margin-right: 6px;"></span>
                    <strong>Bloqueados:</strong> ${blocked} (${bPct.toFixed(1)}%)
                  </td>
                  <td width="25%" class="tp-er-legend-td-muted" style="color: #626F86;">
                    <span class="tp-er-dot tp-er-bar-notrun" style="display: inline-block; width: 10px; height: 10px; border-radius: 50%; background-color: #CBD5E1; margin-right: 6px;"></span>
                    <strong>Sin Ejecutar:</strong> ${notRun} (${nPct.toFixed(1)}%)
                  </td>
                </tr>
              </table>
            </div>

            <!-- Defect Matrix Table (Scoped Strictly to Active Cycle) -->
            <div class="tp-er-section-block" style="margin-bottom: 22px;">
              <div class="tp-er-section-header" style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                <div class="tp-er-section-title-navy" style="font-size: 13px; font-weight: 700; color: #002D62; text-transform: uppercase; letter-spacing: 0.5px;">
                  🐞 DEFECTOS DEL CICLO ACTUAL (${cycleBugsArray.length})
                </div>
                <span class="tp-er-pill-gray" style="font-size: 11px; font-weight: 600; color: #626F86; background: #EBECF0; padding: 2px 8px; border-radius: 12px;">
                  Todos los defectos vinculados al ciclo
                </span>
              </div>
              <table width="100%" cellpadding="6" cellspacing="0" border="0" class="tp-er-data-table" style="width: 100%; border-collapse: collapse; font-size: 12px; border: 1px solid #DFE1E6; border-radius: 6px; overflow: hidden; table-layout: fixed;">
                <thead class="tp-er-thead-navy">
                  <tr style="background-color: #002D62; color: #ffffff;">
                    <th class="tp-er-th-left tp-er-w-15" style="border: 1px solid #002D62; padding: 8px 8px; text-align: left; font-weight: 700; width: 15%;">Incidencia</th>
                    <th class="tp-er-th-left tp-er-w-31" style="border: 1px solid #002D62; padding: 8px 8px; text-align: left; font-weight: 700; width: 31%;">Resumen</th>
                    <th class="tp-er-th-center tp-er-w-11" style="border: 1px solid #002D62; padding: 8px 6px; text-align: center; font-weight: 700; width: 11%;">Severidad</th>
                    <th class="tp-er-th-center tp-er-w-11" style="border: 1px solid #002D62; padding: 8px 6px; text-align: center; font-weight: 700; width: 11%;">Estado</th>
                    <th class="tp-er-th-left tp-er-w-20" style="border: 1px solid #002D62; padding: 8px 8px; text-align: left; font-weight: 700; width: 20%;">Línea de Tiempo / TTR</th>
                    <th class="tp-er-th-left tp-er-w-12" style="border: 1px solid #002D62; padding: 8px 8px; text-align: left; font-weight: 700; width: 12%;">Responsable</th>
                  </tr>
                </thead>
                <tbody>
                  ${tableRows}
                </tbody>
              </table>
            </div>

            <!-- General Plan Blocker Defects Table: v8.13.0 hidden unless "Incluir bloqueantes del plan" is checked -->
            ${showPlanBlockers ? `
            <div class="tp-er-section-block" style="margin-bottom: 22px;">
              <div class="tp-er-section-header" style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                <div class="tp-er-section-title-crimson" style="font-size: 13px; font-weight: 700; color: #BF2600; text-transform: uppercase; letter-spacing: 0.5px;">
                  ⛔ DEFECTOS BLOQUEANTES DE LA RELACIÓN GENERAL DEL PLAN (${generalBlockerBugs.length})
                </div>
                <span class="tp-er-pill-crimson" style="font-size: 11px; font-weight: 600; color: #BF2600; background: #FFEBE6; border: 1px solid #FFBDAD; padding: 2px 8px; border-radius: 12px;">
                  Filtrado estricto: Solo Bloqueantes Abiertos
                </span>
              </div>
              <table width="100%" cellpadding="6" cellspacing="0" border="0" class="tp-er-data-table" style="width: 100%; border-collapse: collapse; font-size: 12px; border: 1px solid #DFE1E6; border-radius: 6px; overflow: hidden; table-layout: fixed;">
                <thead class="tp-er-thead-crimson">
                  <tr style="background-color: #BF2600; color: #ffffff;">
                    <th class="tp-er-th-left tp-er-w-14" style="border: 1px solid #BF2600; padding: 8px 8px; text-align: left; font-weight: 700; width: 14%;">Incidencia</th>
                    <th class="tp-er-th-left tp-er-w-28" style="border: 1px solid #BF2600; padding: 8px 8px; text-align: left; font-weight: 700; width: 28%;">Resumen</th>
                    <th class="tp-er-th-center tp-er-w-12" style="border: 1px solid #BF2600; padding: 8px 6px; text-align: center; font-weight: 700; width: 12%;">Severidad</th>
                    <th class="tp-er-th-center tp-er-w-11" style="border: 1px solid #BF2600; padding: 8px 6px; text-align: center; font-weight: 700; width: 11%;">Estado</th>
                    <th class="tp-er-th-left tp-er-w-15" style="border: 1px solid #BF2600; padding: 8px 6px; text-align: left; font-weight: 700; width: 15%;">Ciclos / Origen</th>
                    <th class="tp-er-th-left tp-er-w-20" style="border: 1px solid #BF2600; padding: 8px 8px; text-align: left; font-weight: 700; width: 20%;">Línea de Tiempo / TTR</th>
                  </tr>
                </thead>
                <tbody>
                  ${generalBlockerTableRows}
                </tbody>
              </table>
            </div>
            ` : ''}

            <!-- Status by Module (Functional Tests Only) -->
            ${moduleSectionHtml}

            <!-- QA Assessment & Next Steps Box -->
            <div class="tp-er-verdict-box" style="background-color: #FDF8FA; border-left: 4px solid #E1007A; border-radius: 0 8px 8px 0; padding: 14px 18px; margin-bottom: 20px;">
              <div class="tp-er-verdict-title" style="font-size: 13px; font-weight: 700; color: #E1007A; text-transform: uppercase; margin-bottom: 6px;">
                📌 Evaluación de Calidad & Próximos Pasos
              </div>
              <p class="tp-er-verdict-p" style="margin: 0 0 10px 0; font-size: 13px; color: #172B4D; line-height: 1.5;">
                ${verdictText}
              </p>
              <ul class="tp-er-verdict-ul" style="margin: 0; padding-left: 18px; font-size: 12px; color: #44546F; line-height: 1.6;">
                ${openListedBlockersCount > 0 ? `<li>⛔ <strong>Prioridad Crítica:</strong> Resolver de inmediato los <strong>${openListedBlockersCount}</strong> defecto(s) bloqueante(s) abiertos del listado de defectos.</li>` : ''}
                <li>Priorizar la atención y resolución de los <strong>${openCycleBugs}</strong> defectos abiertos en el ciclo con el equipo de desarrollo.</li>
                <li>Realizar re-test de casos fallidos tras el despliegue del siguiente build o corrección.</li>
                ${notRun > 0 ? `<li>Completar la ejecución de los <strong>${notRun}</strong> casos pendientes para alcanzar la cobertura total.</li>` : '<li>Cierre formal y firma del ciclo de pruebas tras verificación de criterios de aceptación.</li>'}
              </ul>
            </div>

          </div>

          <!-- Footer -->
          <table width="100%" cellpadding="0" cellspacing="0" border="0" class="tp-er-footer-table" style="background-color: #FAFBFC; border-top: 1px solid #EBECF0; padding: 14px 26px;">
            <tr>
              <td class="tp-er-footer-td-left" style="font-size: 11px; color: #626F86;">
                Test Pulse Suite ${APP_VERSION} • Jira Cloud Quality Management • El Puerto de Liverpool
              </td>
              <td class="tp-er-footer-td-right" style="font-size: 11px; color: #626F86; text-align: right;">
                Generado automáticamente
              </td>
            </tr>
          </table>

        </div>
      `;

      // Plain text fallback
      const notesPlainText = (customNotes && typeof customNotes === 'string' && customNotes.trim().length > 0)
        ? `\n\nNOTAS Y OBSERVACIONES EJECUTIVAS:\n${customNotes.trim()}\n`
        : '';
      const plainText = `TEST PULSE SUITE - REPORTE DE ESTATUS\nProyecto: ${projectDisplay}\nFecha: ${dateFormatted}\nVersión: ${scopeVersionsText || 'N/A'}\nCasos Totales: ${allTotal} | Éxito: ${successRate}% (${passed} Pasados)\nCobertura: ${coverageRate}% | Defectos del Ciclo: ${cycleBugsArray.length} (${openCycleBugs} abiertos, ${closedCycleBugs} cerrados) | Defectos Bloqueantes Abiertos en Plan: ${openListedBlockersCount} | MTTR Prom: ${avgResolutionHours}h\nAlcance: ${scopeCyclesText} / ${scopePlansText}${notesPlainText}`;
      const defaultEmailSubject = `[Reporte de Estatus] ${currentProjectName} - ${scopeCyclesText} (${successRate}% Éxito - ${openCycleBugs} Defectos en Ciclo${openListedBlockersCount > 0 ? ` | ⛔ ${openListedBlockersCount} Bloqueantes Abiertos` : ''})`;
      const emailSubject = (customSubject && typeof customSubject === 'string' && customSubject.trim().length > 0)
        ? customSubject.trim()
        : defaultEmailSubject;

      return {
        htmlReport: htmlTemplate,
        plainText,
        emailSubject,
        projectDisplay,
        projectName: currentProjectName,
        projectKey: currentProjectKey,
        dateFormatted,
        scopeCyclesText,
        scopePlansText,
        scopeVersionsText,
        stats: {
          total: allTotal,
          passed,
          failed,
          blocked,
          notRun,
          successRate,
          coverageRate,
          totalAllBugs,
          totalOpenBugs,
          totalClosedBugs,
          totalCycleBugs,
          openCycleBugs,
          closedCycleBugs,
          totalGeneralBlockerBugs: generalBlockerBugs.length,
          openGeneralBlockerBugs: openGeneralBlockersCount,
          closedGeneralBlockerBugs: closedGeneralBlockersCount,
          avgResolutionHours
        },
        generalBlockerBugs: generalBlockerBugs.map(b => ({
          key: b.key,
          summary: b.summary,
          severity: b.severity,
          status: b.status,
          isDone: b.isDone,
          assignee: b.assignee,
          created: b.created,
          cycles: Array.from(b.cycles || [])
        }))
      };
    };

    /**
     * Programmatically applies each element's `style="..."` attribute declarations via the
     * JavaScript CSSOM (`el.style.setProperty(prop, val, priority)`).
     *
     * Why this is needed:
     * Under strict Atlassian Forge Content Security Policy (`style-src 'self'`), HTML strings
     * injected via `innerHTML` or `iframeDoc.write()` may have their raw `style="..."` attributes
     * ignored by the HTML parser, whereas JavaScript CSSOM property assignments (`el.style.setProperty`)
     * and external `'self'` stylesheets (`index.css`) are fully permitted.
     */
    const applyCssomInlineStyles = (rootEl) => {
      if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
      const elements = [rootEl, ...Array.from(rootEl.querySelectorAll('[style]'))];
      elements.forEach((el) => {
        if (!el || !el.getAttribute) return;
        const rawStyle = el.getAttribute('style');
        if (!rawStyle) return;
        rawStyle.split(';').forEach((decl) => {
          const colonIdx = decl.indexOf(':');
          if (colonIdx === -1) return;
          const prop = decl.slice(0, colonIdx).trim();
          let val = decl.slice(colonIdx + 1).trim();
          if (!prop || !val) return;
          let priority = '';
          if (/!important$/i.test(val)) {
            val = val.replace(/!important$/i, '').trim();
            priority = 'important';
          }
          try {
            el.style.setProperty(prop, val, priority);
          } catch (_) {
            // Ignore malformed individual CSS properties
          }
        });
      });
    };

    /**
     * Generates and triggers a native PDF / Print dialog directly inside the
     * Atlassian Forge Custom UI iframe so the printed PDF looks 100% identical to the
     * HTML email report (`buildExecutiveReportData`).
     *
     * Key architectural details for Forge CSP (`style-src 'self'`):
     * 1. Clones all `<link rel="stylesheet">` tags from `window.document.head` into the print
     *    iframe's `<head>`, so the Vite-bundled `index.css` (`.tp-er-*` classes and `@media print`
     *    rules) is loaded from `'self'` inside the print iframe.
     * 2. Runs `applyCssomInlineStyles` on the print DOM so any dynamic inline styles (e.g.,
     *    progress bar percentage widths) are also applied via JavaScript CSSOM.
     * 3. Blurs the active button before opening the print preview so no native browser tooltip
     *    floats over the captured PDF preview.
     */
    const handlePrintPdf = (reportHtml, docTitle) => {
      // Blur any focused button immediately to prevent native browser tooltips from appearing over the print dialog
      try {
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
      } catch (_) {}

      const cleanTitle = (docTitle || 'Reporte Ejecutivo - Test Pulse').replace(/"/g, '&quot;');

      // Collect all external 'self' stylesheets compiled by Vite in the parent document
      const stylesheetLinksHtml = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
        .map((link) => (link.href ? `<link rel="stylesheet" href="${link.href}" />` : ''))
        .filter(Boolean)
        .join('\n');

      const fullPrintDocument = `
        <!DOCTYPE html>
        <html lang="es">
          <head>
            <meta charset="utf-8" />
            <title>${cleanTitle}</title>
            ${stylesheetLinksHtml}
          </head>
          <body class="tp-print-iframe-body">
            <div class="tp-print-report-wrapper">
              ${reportHtml}
            </div>
          </body>
        </html>
      `;

      // Helper for Fallback Strategy: Direct @media print DOM container on current window (styled by index.css)
      const triggerDirectDomPrintFallback = () => {
        try {
          const prevTitle = document.title;
          document.title = docTitle || 'Reporte Ejecutivo - Test Pulse';

          const existingContainer = document.getElementById('tp-print-direct-container');
          if (existingContainer) existingContainer.remove();

          const printContainer = document.createElement('div');
          printContainer.id = 'tp-print-direct-container';
          printContainer.className = 'tp-print-report-wrapper';
          printContainer.innerHTML = reportHtml;

          document.documentElement.classList.add('tp-printing-exec-report');
          document.body.classList.add('tp-printing-exec-report');
          document.body.appendChild(printContainer);

          // Apply CSSOM styles in case CSP blocked raw style="" attributes on innerHTML
          applyCssomInlineStyles(printContainer);

          const cleanupDirectPrint = () => {
            document.title = prevTitle;
            document.documentElement.classList.remove('tp-printing-exec-report');
            document.body.classList.remove('tp-printing-exec-report');
            if (printContainer.parentNode) printContainer.parentNode.removeChild(printContainer);
            window.removeEventListener('afterprint', cleanupDirectPrint);
          };

          window.addEventListener('afterprint', cleanupDirectPrint);
          window.focus();
          window.print();
          // Safety cleanup in case afterprint does not fire in some browsers
          setTimeout(cleanupDirectPrint, 60000);
        } catch (fallbackErr) {
          console.error('[Test Pulse] Error en impresión directa de PDF:', fallbackErr);
          addNotification({
            type: 'error',
            title: 'Error al generar PDF',
            description: 'No se pudo iniciar el diálogo de impresión del navegador.'
          });
        }
      };

      try {
        const prevIframe = document.getElementById('tp-print-pdf-iframe');
        if (prevIframe && prevIframe.parentNode) {
          prevIframe.parentNode.removeChild(prevIframe);
        }

        const printIframe = document.createElement('iframe');
        printIframe.id = 'tp-print-pdf-iframe';
        printIframe.title = cleanTitle;
        printIframe.style.setProperty('position', 'fixed');
        printIframe.style.setProperty('right', '0');
        printIframe.style.setProperty('bottom', '0');
        printIframe.style.setProperty('width', '820px');
        printIframe.style.setProperty('height', '1100px');
        printIframe.style.setProperty('border', '0');
        printIframe.style.setProperty('opacity', '0');
        printIframe.style.setProperty('pointer-events', 'none');
        printIframe.style.setProperty('z-index', '-9999');
        document.body.appendChild(printIframe);

        const iframeWin = printIframe.contentWindow;
        const iframeDoc = printIframe.contentDocument || (iframeWin && iframeWin.document);
        if (!iframeDoc || !iframeWin) {
          triggerDirectDomPrintFallback();
          return;
        }

        const prevTitle = document.title;
        document.title = docTitle || 'Reporte Ejecutivo - Test Pulse';

        iframeDoc.open();
        iframeDoc.write(fullPrintDocument);
        iframeDoc.close();

        // Apply CSSOM inline styles onto all elements inside the print iframe
        if (iframeDoc.body) {
          applyCssomInlineStyles(iframeDoc.body);
        }

        let printed = false;
        const executeIframePrint = () => {
          if (printed) return;
          printed = true;
          try {
            if (iframeDoc.body) {
              applyCssomInlineStyles(iframeDoc.body);
            }
            iframeWin.focus();
            iframeWin.print();
            addNotification({
              type: 'info',
              title: '🖨️ Diálogo de PDF listo',
              description: 'Selecciona "Guardar como PDF" en el destino de impresión para descargar tu reporte.'
            });
          } catch (printErr) {
            console.warn('[Test Pulse] Fallback a impresión directa DOM:', printErr);
            triggerDirectDomPrintFallback();
          } finally {
            setTimeout(() => {
              document.title = prevTitle;
            }, 2500);
          }
        };

        // Wait for cloned external stylesheet links and images inside the iframe before invoking print()
        const waitAndPrint = () => {
          const links = Array.from(iframeDoc.querySelectorAll('link[rel="stylesheet"]'));
          const pendingLinks = links.filter((l) => !l.sheet);
          if (pendingLinks.length === 0) {
            setTimeout(executeIframePrint, 180);
            return;
          }
          let remaining = pendingLinks.length;
          const onSettled = () => {
            remaining -= 1;
            if (remaining <= 0) {
              setTimeout(executeIframePrint, 180);
            }
          };
          pendingLinks.forEach((l) => {
            l.addEventListener('load', onSettled, { once: true });
            l.addEventListener('error', onSettled, { once: true });
          });
        };

        printIframe.onload = waitAndPrint;
        waitAndPrint();
        // Safety fallback timer if stylesheet load events already fired
        setTimeout(executeIframePrint, 650);
      } catch (err) {
        console.warn('[Test Pulse] Error en iframe print, usando fallback DOM:', err);
        triggerDirectDomPrintFallback();
      }
    };

    const copyReportHtmlToClipboard = async (htmlTemplate, plainText) => {
      let copied = false;
      try {
        if (navigator.clipboard && window.ClipboardItem) {
          const item = new ClipboardItem({
            'text/html': new Blob([htmlTemplate], { type: 'text/html' }),
            'text/plain': new Blob([plainText || ''], { type: 'text/plain' })
          });
          await navigator.clipboard.write([item]);
          copied = true;
        }
      } catch (clipErr) {
        console.warn("navigator.clipboard.write failed, trying DOM fallback:", clipErr);
      }

      if (!copied) {
        const el = document.createElement('div');
        el.innerHTML = htmlTemplate;
        el.style.position = 'fixed';
        el.style.left = '-9999px';
        el.style.top = '0';
        document.body.appendChild(el);
        
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(el);
        selection.removeAllRanges();
        selection.addRange(range);
        
        document.execCommand('copy');
        selection.removeAllRanges();
        document.body.removeChild(el);
      }
      return true;
    };

    const handleOpenExecutiveReportModal = () => {
      try {
        const reportData = buildExecutiveReportData();
        setExecutiveReportSubject(reportData.emailSubject);
        setExecutiveReportBuild(reportData.scopeVersionsText || '');
        setExecutiveReportModalOpen(true);
      } catch (err) {
        console.error('Error al abrir modal de reporte:', err);
        addNotification({
          type: 'error',
          title: 'Error al preparar reporte',
          description: err.message
        });
      }
    };

    /** "Guardar snapshot" (v4.45.0: extracted so the 5.0 Calidad header reuses it). */
    const handleSaveSnapshot = () => {
                    if (reportData && Array.isArray(reportData.cycles) && reportData.cycles.length > 0) {
                      try {
                        const snapshotKey = `tp_report_snapshot_${selectedProjectId}`;
                        localStorage.setItem(snapshotKey, JSON.stringify({
                          reportData: { cycles: reportData.cycles, bugMap: reportData.bugMap || {}, totalCycles: reportData.totalCycles || reportData.cycles.length },
                          allCycleSummaries: testCycles || [],
                          timestamp: Date.now()
                        }));
                        addNotification({
                          type: 'success',
                          title: '📸 Snapshot Guardado',
                          description: 'Corte de métricas guardado exitosamente. La app estará protegida ante bloqueos de Jira durante las sesiones de estatus.'
                        });
                      } catch (e) {
                        addNotification({
                          type: 'error',
                          title: 'Error al guardar snapshot',
                          description: e.message
                        });
                      }
                    } else {
                      addNotification({
                        type: 'warning',
                        title: 'Sin datos para snapshot',
                        description: 'Espera a que carguen las métricas antes de guardar el snapshot.'
                      });
                    }
    };

    const renderExecutiveReportModal = () => {
      if (!executiveReportModalOpen) return null;
      const previewRep = buildExecutiveReportData(executiveReportSubject, executiveReportNotes, executiveReportBuild);

      const getActiveReportHtml = () => {
        return executiveReportContainerRef.current ? executiveReportContainerRef.current.innerHTML : previewRep.htmlReport;
      };

      return (
        <div
          className="modal-overlay"
          style={{
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: 'rgba(9, 30, 66, 0.65)'
          }}
          onClick={() => setExecutiveReportModalOpen(false)}
        >
          <div
            className="modal-content glass"
            style={{
              width: '92%',
              maxWidth: '980px',
              height: '92vh',
              maxHeight: '920px',
              display: 'flex',
              flexDirection: 'column',
              background: '#ffffff',
              borderRadius: '12px',
              boxShadow: '0 12px 36px rgba(0, 45, 98, 0.25)',
              overflow: 'hidden'
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '16px 24px',
              borderBottom: '1px solid #E2E8F0',
              background: 'linear-gradient(135deg, #002D62 0%, #0C66E4 100%)',
              color: '#ffffff'
            }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px', color: '#ffffff' }}>
                  <span>📧</span>
                  <span>Preparar y Enviar Reporte Ejecutivo</span>
                </h2>
                <div style={{ fontSize: '12px', color: '#DEEBFF', marginTop: '3px' }}>
                  Todo el contenido del reporte es editable en línea. Puedes hacer clic en cualquier texto o celda del reporte para modificarlo.
                </div>
              </div>
              <button
                onClick={() => setExecutiveReportModalOpen(false)}
                style={{
                  background: 'rgba(255, 255, 255, 0.15)',
                  border: 'none',
                  color: '#ffffff',
                  fontSize: '18px',
                  width: '32px',
                  height: '32px',
                  borderRadius: '50%',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
                title="Cerrar"
              >
                ✕
              </button>
            </div>

            {/* Modal Body: Editable Form & Live Preview */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '18px 24px', display: 'flex', flexDirection: 'column', gap: '16px', background: '#F8F9FA' }}>
              
              {/* Form Card */}
              <div style={{ background: '#ffffff', border: '1px solid #DFE1E6', borderRadius: '8px', padding: '16px 18px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <div style={{ fontSize: '12px', fontWeight: 700, color: '#002D62', textTransform: 'uppercase', marginBottom: '12px', letterSpacing: '0.5px' }}>
                  ✏️ Configuración General y Alcance
                </div>
                
                {/* Asunto Input */}
                <div style={{ marginBottom: '12px' }}>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#44546F', marginBottom: '4px' }}>
                    Asunto del Correo:
                  </label>
                  <input
                    type="text"
                    value={executiveReportSubject}
                    onChange={e => setExecutiveReportSubject(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      fontSize: '13px',
                      border: '1px solid #C1C7D0',
                      borderRadius: '6px',
                      outline: 'none',
                      boxSizing: 'border-box'
                    }}
                    placeholder="Asunto del correo..."
                  />
                </div>

                {/* Build / Version Input */}
                <div style={{ marginBottom: '12px' }}>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#44546F', marginBottom: '4px' }}>
                    Versión / Build (de los ciclos seleccionados; puedes modificarla o dejarla en blanco):
                  </label>
                  <input
                    type="text"
                    value={executiveReportBuild}
                    onChange={e => setExecutiveReportBuild(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      fontSize: '13px',
                      border: '1px solid #C1C7D0',
                      borderRadius: '6px',
                      outline: 'none',
                      boxSizing: 'border-box'
                    }}
                    placeholder="Ej. E2E 3.72.12.15 o déjalo en blanco"
                  />
                </div>

                {/* v8.13.0: the plan-wide blockers table is hidden by default; shown only if checked. */}
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 600, color: '#44546F', marginBottom: '12px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={Boolean(executiveReportShowBlockers)} onChange={e => setExecutiveReportShowBlockers(e.target.checked)} />
                  Incluir la tabla de defectos bloqueantes de la relación general del plan
                </label>

                {/* Notas / Observaciones Textarea */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#44546F', marginBottom: '4px' }}>
                    Notas y Observaciones Ejecutivas (Opcional - aparecerán al inicio del reporte):
                  </label>
                  <textarea
                    rows={3}
                    value={executiveReportNotes}
                    onChange={e => setExecutiveReportNotes(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      fontSize: '13px',
                      border: '1px solid #C1C7D0',
                      borderRadius: '6px',
                      outline: 'none',
                      resize: 'vertical',
                      boxSizing: 'border-box'
                    }}
                    placeholder="Ej. Se concluyeron las pruebas de regresión en QA con 95% de éxito. El bloqueo en pagos fue solventado y verificado en build #104. Listo para liberación."
                  />
                </div>
              </div>

              {/* Live Preview Container with Direct WYSIWYG Editing */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontSize: '12px', fontWeight: 700, color: '#002D62', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                      👁️ Vista Previa & Edición en Línea (WYSIWYG)
                    </span>
                    <span style={{ fontSize: '11px', color: '#0C66E4', background: '#E9F2FF', padding: '2px 8px', borderRadius: '10px', fontWeight: 600 }}>
                      ✏️ Haz clic en cualquier parte del reporte para editar
                    </span>
                  </div>
                  <span style={{ fontSize: '11px', color: '#006644', fontWeight: 600, background: '#E3FCEF', padding: '2px 8px', borderRadius: '10px' }}>
                    ✓ Sincronizado para PDF y Correo
                  </span>
                </div>
                <div style={{
                  background: '#ffffff',
                  border: '2px solid #0C66E4',
                  borderRadius: '8px',
                  padding: '16px',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.06)'
                }}>
                  <div
                    ref={(el) => {
                      executiveReportContainerRef.current = el;
                      if (el) applyCssomInlineStyles(el);
                    }}
                    contentEditable={true}
                    suppressContentEditableWarning={true}
                    style={{ outline: 'none', cursor: 'text' }}
                    dangerouslySetInnerHTML={{ __html: previewRep.htmlReport }}
                  />
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '14px 24px',
              borderTop: '1px solid #E2E8F0',
              background: '#ffffff'
            }}>
              <button
                className="btn-secondary"
                onClick={() => setExecutiveReportModalOpen(false)}
                style={{ padding: '8px 16px', fontSize: '13px', borderRadius: '6px', cursor: 'pointer' }}
              >
                Cancelar
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <button
                  className="btn-secondary"
                  onClick={() => handlePrintPdf(getActiveReportHtml(), previewRep.emailSubject)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 14px',
                    fontSize: '13px',
                    fontWeight: 600,
                    borderRadius: '6px',
                    cursor: 'pointer',
                    background: '#F4F5F7',
                    border: '1px solid #DFE1E6'
                  }}
                >
                  🖨️ Guardar PDF
                </button>

                <button
                  className="btn-secondary"
                  onClick={async () => {
                    await copyReportHtmlToClipboard(getActiveReportHtml(), previewRep.plainText);
                    addNotification({
                      type: 'success',
                      title: '📋 Reporte Copiado',
                      description: 'El reporte editado está en tu portapapeles listo para pegar en tu correo.'
                    });
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 14px',
                    fontSize: '13px',
                    fontWeight: 600,
                    borderRadius: '6px',
                    cursor: 'pointer',
                    background: '#F4F5F7',
                    border: '1px solid #DFE1E6'
                  }}
                >
                  📋 Solo Copiar
                </button>

                <button
                  className="btn-primary"
                  onClick={async () => {
                    const htmlToExport = getActiveReportHtml();
                    await copyReportHtmlToClipboard(htmlToExport, previewRep.plainText);
                    handlePrintPdf(htmlToExport, previewRep.emailSubject);
                    const subjectEnc = encodeURIComponent(previewRep.emailSubject);
                    setTimeout(() => {
                      router.open(`https://mail.google.com/mail/?view=cm&fs=1&su=${subjectEnc}`);
                    }, 600);
                    addNotification({
                      type: 'success',
                      title: '🚀 Reporte listo para enviar',
                      description: 'Diálogo de PDF iniciado y reporte copiado al portapapeles. Pégalo en Gmail (Ctrl+V) y adjunta tu archivo PDF.'
                    });
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '8px 18px',
                    fontSize: '13px',
                    fontWeight: 700,
                    borderRadius: '6px',
                    cursor: 'pointer',
                    background: 'linear-gradient(135deg, #E1007A 0%, #002D62 100%)',
                    boxShadow: '0 2px 6px rgba(225, 0, 122, 0.3)'
                  }}
                >
                  🚀 Guardar PDF, Copiar y Abrir Gmail
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    };

    // Test Pulse 5.0 (v4.45.0): Calidad as in the approved design; same data and handlers.
    return (
      <QualityView5
        ctx={ctx}
        d={{
          scopeCycles: activeCyclesForVersions, allPlanCycles: planCycles, cycleBugs: cycleAllBugsList, planBugs: planGeneralBugsList,
          firstPassRuns, availableVersions: availableDashboardVersions, cachedBugBusinessHours,
          handleOpenExecutiveReportModal, handleSaveSnapshot, handlePrintPdf,
          modals: <>{renderExecutiveReportModal()}</>
        }}
      />
    );
}
