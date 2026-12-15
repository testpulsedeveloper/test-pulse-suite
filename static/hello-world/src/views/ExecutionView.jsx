/**
 * ExecutionView.jsx — data side of Ejecución: deduplicates the cycle's cases, applies filters, order
 * and pagination, and hands the result to ExecutionView5, which draws the screen.
 * v8.0.1: the classic 4.x screen that lived here was removed (docs/RETIRO_DISENO_ANTERIOR.md).
 */
import React from 'react';
import { normalizeUiStatus } from '../utils/constants';
import { invoke, queryClient, clearPersistentCache } from '../utils/queryClient';
import ExecutionView5 from './ExecutionView5';
import { matchesCaseSearch, searchTerms } from '../utils/caseSearch';

export default function ExecutionView({ ctx }) {
  const {
    _uid,
    _uname,
    addNotification,
    calcScheduleDays,
    cycleScheduleForm,
    cycleTests,
    deferredExecutionSearch,
    execFolderFilter,
    execTesterFilter,
    execTesterFilterSource,
    executionCurrentPage,
    executionPageSize,
    executionSortBy,
    executionStatusFilter,
    filteredTestCycles,
    findTc,
    getExecVal,
    handleCycleSelect,
    isCycleInPlan,
    isTestMine,
    matchesFolder,
    matchesTester,
    mergeIterationsPreservingLocal,
    runningTests,
    selectedCycle,
    selectedPlanId,
    testCycles
  } = ctx;

  // "Reprocesar automatización": ingests automation result comments (any tool) posted on this cycle's
  // Test Runs before the automatic comment trigger existed (or while it failed).
  const [reprocessingAutomation, setReprocessingAutomation] = React.useState(false);
  const handleReprocessAutomation = async () => {
    if (!selectedCycle?.id || reprocessingAutomation) return;
    setReprocessingAutomation(true);
    let recorded = 0;
    let offset = 0;
    try {
      // Each call works ~18 s; keep calling until every Test Run of the cycle was checked.
      for (let round = 0; round < 30 && offset !== null; round++) {
        const res = await invoke('reprocessAutomationComments', { cycleId: String(selectedCycle.id), offset });
        recorded += res?.recorded || 0;
        offset = res?.nextOffset ?? null;
      }
      clearPersistentCache();
      queryClient.invalidateQueries();
      handleCycleSelect(selectedCycle);
      addNotification({
        type: 'success',
        title: 'Automatización reprocesada',
        description: recorded > 0
          ? `Se registraron ${recorded} resultado(s) de automatización.`
          : 'No se encontraron resultados de automatización nuevos en este ciclo.'
      });
    } catch (err) {
      addNotification({ type: 'error', title: 'No se pudo reprocesar', description: err?.message || String(err) });
    } finally {
      setReprocessingAutomation(false);
    }
  };

    const isPassed = s => normalizeUiStatus(s) === 'Passed';
    const isFailed = s => normalizeUiStatus(s) === 'Failed';
    const isBlocked = s => normalizeUiStatus(s) === 'Blocked';
    const isNotRun = s => normalizeUiStatus(s) === 'Not Run';

    // Deduplicate cycleTests strictly to guarantee zero duplicate artifacts
    const uniqueCycleTestsMap = new Map();
    cycleTests.forEach(test => {
      const matchKey = test.key || test.testCaseKey || (findTc(test.id)?.key) || String(test.id);
      if (!uniqueCycleTestsMap.has(matchKey)) {
        uniqueCycleTestsMap.set(matchKey, test);
      } else {
        const existing = uniqueCycleTestsMap.get(matchKey);
        const mergedIters = mergeIterationsPreservingLocal(existing.iterations, test.iterations);
        const hasExec = test.status && normalizeUiStatus(test.status) !== 'Not Run';
        const existingHasExec = existing.status && normalizeUiStatus(existing.status) !== 'Not Run';
        if (hasExec && !existingHasExec) {
          uniqueCycleTestsMap.set(matchKey, { ...test, iterations: mergedIters });
        } else {
          uniqueCycleTestsMap.set(matchKey, { ...existing, iterations: mergedIters });
        }
      }
    });
    const deduplicatedCycleTests = Array.from(uniqueCycleTestsMap.values());

    const totalInCycle = deduplicatedCycleTests.length;
    const passedCount = deduplicatedCycleTests.filter(t => isPassed(t.status)).length;
    const failedCount = deduplicatedCycleTests.filter(t => isFailed(t.status)).length;
    const blockedCount = deduplicatedCycleTests.filter(t => isBlocked(t.status)).length;
    const notRunCount = deduplicatedCycleTests.filter(t => isNotRun(t.status)).length;

    // Breakdown of Manual vs Automated cases and execution progress in the active cycle
    const isCycleTestAuto = t => getExecVal(t).includes('auto') || t?.isAutomated === true || String(t?.testType || '').toLowerCase().includes('auto');
    const autoCycleTests = deduplicatedCycleTests.filter(isCycleTestAuto);
    const manualCycleTests = deduplicatedCycleTests.filter(t => !isCycleTestAuto(t));
    const autoTotalCount = autoCycleTests.length;
    const manualTotalCount = manualCycleTests.length;

    // Tester + folder scope (applied before status/search). "Mine" falls back to all when it came from the
    // project default and the user has nothing assigned/executed in this cycle (avoids an empty screen).
    const mineCount = deduplicatedCycleTests.filter(isTestMine).length;
    const testerFallbackActive = execTesterFilter === 'MINE' && execTesterFilterSource === 'default' && mineCount === 0 && totalInCycle > 0;
    const effectiveTesterFilter = testerFallbackActive ? 'ALL' : execTesterFilter;
    const scopedTests = deduplicatedCycleTests.filter(t => matchesTester(t, effectiveTesterFilter) && matchesFolder(t, execFolderFilter));
    const testerOptions = (() => {
      const m = new Map();
      deduplicatedCycleTests.forEach(t => {
        [t.assignee, t.executedBy].forEach(u => {
          const id = _uid(u);
          const name = _uname(u);
          if (id && name && !m.has(id)) m.set(id, name);
        });
      });
      return Array.from(m.entries()).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    })();

    // Filter tests
    const executionSearchTerms = searchTerms(deferredExecutionSearch);
    let filteredTests = scopedTests.filter(test => {
      const isCurrentlyRunning = !!runningTests[test.id];
      if (!isCurrentlyRunning) {
        if (executionStatusFilter === 'Passed' && !isPassed(test.status)) return false;
        if (executionStatusFilter === 'Failed' && !isFailed(test.status)) return false;
        if (executionStatusFilter === 'Blocked' && !isBlocked(test.status)) return false;
        if (executionStatusFilter === 'Not Run' && !isNotRun(test.status)) return false;
      }

      // v7.1.0: every word typed must appear (any order, no accents): "venta oms" finds
      // "Venta en OMS…" and "OMS: validar venta" (see utils/caseSearch.js).
      if (executionSearchTerms.length > 0 && !matchesCaseSearch(test, executionSearchTerms, findTc)) return false;

      return true;
    });

    // Sort tests (only if explicitly requested by user)
    if (executionSortBy && executionSortBy !== 'none') {
      filteredTests = [...filteredTests].sort((a, b) => {
        if (executionSortBy === 'key-asc') {
          const keyA = a.testCaseKey || a.key || '';
          const keyB = b.testCaseKey || b.key || '';
          return keyA.localeCompare(keyB, undefined, { numeric: true });
        }
        if (executionSortBy === 'key-desc') {
          const keyA = a.testCaseKey || a.key || '';
          const keyB = b.testCaseKey || b.key || '';
          return keyB.localeCompare(keyA, undefined, { numeric: true });
        }
        if (executionSortBy === 'status') {
          const getRank = s => isFailed(s) ? 1 : (isBlocked(s) ? 2 : (isNotRun(s) ? 3 : 4));
          return getRank(a.status) - getRank(b.status);
        }
        if (executionSortBy === 'summary') {
          const sumA = a.summary || (findTc(a.id)?.summary) || '';
          const sumB = b.summary || (findTc(b.id)?.summary) || '';
          return sumA.localeCompare(sumB);
        }
        return 0;
      });
    }

    // Pagination calculations
    const pageSize = executionPageSize === 'ALL' ? filteredTests.length : Number(executionPageSize);
    const totalPages = Math.max(1, Math.ceil(filteredTests.length / (pageSize || 1)));
    const safeCurrentPage = Math.min(Math.max(1, executionCurrentPage), totalPages);
    const paginatedTests = executionPageSize === 'ALL'
      ? filteredTests
      : filteredTests.slice((safeCurrentPage - 1) * pageSize, safeCurrentPage * pageSize);

    const sidebarCycles = selectedPlanId
      ? filteredTestCycles.filter(c => isCycleInPlan(c, selectedPlanId))
      : filteredTestCycles;

    // Schedule of the active cycle (remaining business days)
    const nowDate = new Date();
    const todayIso = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;

    const cycleInList = selectedCycle
      ? (testCycles.find(c => String(c.id) === String(selectedCycle.id)) || selectedCycle)
      : null;
    const cycleSched = (cycleInList?.schedule && (cycleInList.schedule.startDate || cycleInList.schedule.endDate))
      ? cycleInList.schedule
      : (cycleScheduleForm || {});
    const cycleDaysCalc = calcScheduleDays(
      cycleSched.startDate,
      cycleSched.endDate,
      cycleSched.excludeWeekends !== false,
      cycleSched.holidays
    );
    const cycleTotalBizDays = cycleDaysCalc.businessDays || 0;
    let cycleElapsedDays = 0;
    if (cycleSched.startDate && cycleSched.endDate && cycleTotalBizDays > 0) {
      if (todayIso <= cycleSched.startDate) {
        cycleElapsedDays = todayIso === cycleSched.startDate ? 1 : 0;
      } else if (todayIso >= cycleSched.endDate) {
        cycleElapsedDays = cycleTotalBizDays;
      } else {
        cycleElapsedDays = calcScheduleDays(
          cycleSched.startDate,
          todayIso,
          cycleSched.excludeWeekends !== false,
          cycleSched.holidays
        ).businessDays;
      }
    }

    // Test Pulse 5.0 (v4.44.0): Ejecución as in the approved design; same data and handlers.
    return (
      <ExecutionView5
        ctx={{ ...ctx, clearPersistentCache, queryClient }}
        d={{
          counts: { total: totalInCycle, passed: passedCount, failed: failedCount, blocked: blockedCount, notRun: notRunCount, executed: passedCount + failedCount + blockedCount },
          deduplicatedCycleTests, filteredTests, paginatedTests, totalPages, safeCurrentPage, testerOptions, sidebarCycles,
          cycleSched, cycleRemainingDays: Math.max(0, cycleTotalBizDays - cycleElapsedDays),
          manualTotalCount, autoTotalCount, handleReprocessAutomation, reprocessingAutomation
        }}
      />
    );
}
