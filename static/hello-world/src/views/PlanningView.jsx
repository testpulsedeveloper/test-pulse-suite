/**
 * PlanningView.jsx — data side of Planeación: available cases, adding cases in batches, closing /
 * reopening cycles, release sync and CSV export. PlanningView5 draws the screen.
 * v8.0.1: the classic 4.x screen that lived here was removed (docs/RETIRO_DISENO_ANTERIOR.md).
 */
import React from 'react';
import { normalizeUiStatus } from '../utils/constants';
import { invoke, queryClient, clearPersistentCache } from '../utils/queryClient';

import PlanningView5 from './PlanningView5';
export default function PlanningView({ ctx }) {
  const {
    activeCycleIdRef,
    addNotification,
    calcScheduleDays,
    cycleScheduleForm,
    cycleTests,
    deferredSearchQuery,
    deletedIdsRef,
    filteredTestCycles,
    findTc,
    getExecVal,
    handleSaveCycleSchedule,
    isCycleInPlan,
    perCycleCacheRef,
    perCycleDeletedRef,
    planScheduleForm,
    planningExecutionType,
    planningFolder,
    planningPriority,
    projectConfig,
    safeSetCycleTests,
    selectedCycle,
    selectedPlanId,
    selectedProjectId,
    selectedTestsForCycle,
    setAddingProgress,
    setCycleScheduleForm,
    setCycleTests,
    setIsAddingAll,
    setSelectedCycle,
    setSelectedTestsForCycle,
    setTestCycles,
    setTestPlans,
    testCases,
    testPlans
  } = ctx;

    // Deduplicate cycleTests strictly by test case key and ID
    const uniqueCycleTestsMap = new Map();
    for (const test of cycleTests) {
      const tcKey = test.testCaseKey || test.key;
      const tcId = String(test.testCaseId || test.id);
      const dedupeKey = tcKey ? `key_${tcKey}` : `id_${tcId}`;
      if (!uniqueCycleTestsMap.has(dedupeKey)) {
        uniqueCycleTestsMap.set(dedupeKey, test);
      } else {
        const existing = uniqueCycleTestsMap.get(dedupeKey);
        const hasExec = test.status && normalizeUiStatus(test.status) !== 'Not Run';
        const existingHasExec = existing.status && normalizeUiStatus(existing.status) !== 'Not Run';
        if (hasExec && !existingHasExec) {
          uniqueCycleTestsMap.set(dedupeKey, test);
        }
      }
    }
    const deduplicatedCycleTests = Array.from(uniqueCycleTestsMap.values());

    const currentPlan = testPlans.find(p => String(p.id) === String(selectedPlanId));

    const cycleTestIds = new Set(deduplicatedCycleTests.map(ct => String(ct.id)));
    const cycleTestKeys = new Set(deduplicatedCycleTests.map(ct => ct.testCaseKey || ct.key).filter(Boolean));

    const availableFilteredTestCases = testCases.filter(tc =>
      (planningFolder === '' || tc.folderId === planningFolder) &&
      (planningPriority === '' || tc.rawFields?.priority?.name === planningPriority) &&
      (planningExecutionType === '' || (planningExecutionType.toLowerCase() === 'manual' ? getExecVal(tc).includes('man') : getExecVal(tc).includes('auto'))) &&
      !cycleTestIds.has(String(tc.id)) &&
      (!tc.key || !cycleTestKeys.has(tc.key)) &&
      (!deferredSearchQuery || tc.key?.toLowerCase().includes(deferredSearchQuery.toLowerCase()) || tc.summary?.toLowerCase().includes(deferredSearchQuery.toLowerCase()))
    );

    // Normalized multi-selection of currently available (and filtered) test cases
    const selectedTestsSet = new Set((selectedTestsForCycle || []).map(id => String(id)));
    const validSelectedTests = availableFilteredTestCases.filter(tc => selectedTestsSet.has(String(tc.id)));

    /**
     * Adds cases to the selected cycle in chunks of 10 (v4.43.0: extracted from the "Añadir"
     * button so the classic and the 5.0 layouts share exactly the same logic).
     * @param {Array} testsToAdd test cases to add
     */
    const addCasesToSelectedCycle = async (testsToAdd) => {
                          if (!selectedCycle || !testsToAdd || testsToAdd.length === 0) return;

                          setIsAddingAll(true);
                          setAddingProgress({ current: 0, total: testsToAdd.length });
                          try {
                            const cycleId = String(selectedCycle.id);
                            testsToAdd.forEach(tc => {
                              const idStr = String(tc.id);
                              const keyStr = tc.key ? String(tc.key) : '';
                              deletedIdsRef.current.delete(idStr);
                              if (keyStr) deletedIdsRef.current.delete(keyStr);
                              if (perCycleDeletedRef.current[cycleId]) {
                                perCycleDeletedRef.current[cycleId].delete(idStr);
                                if (keyStr) perCycleDeletedRef.current[cycleId].delete(keyStr);
                              }
                            });

                            // 10 cases per call keeps each backend invocation well under
                            // Forge's 25 s limit (25 per call was timing out).
                            const CHUNK_SIZE = 10;
                            let allAddedTests = [];
                            // v6.1.1: Jira's call limit is SHARED by the whole app on the site, so
                            // a big add must not leave everybody without Test Pulse. A batch that
                            // fails is retried with a growing pause (marked as a retry, so the
                            // server checks for runs a timed-out call already created); if it
                            // still fails, the add STOPS and the cases left stay selected, ready
                            // to "Añadir" again in a minute (nothing is shown as added that wasn't).
                            let stoppedAt = -1;
                            let stopError = null;
                            for (let i = 0; i < testsToAdd.length; i += CHUNK_SIZE) {
                              const chunk = testsToAdd.slice(i, i + CHUNK_SIZE);
                              let bRes = null;
                              let lastErr = null;
                              for (let attempt = 0; attempt < 3; attempt++) {
                                try {
                                  bRes = await invoke('addBulkTestsToCycle', {
                                    cycleId: selectedCycle.id,
                                    cycleKey: selectedCycle.key || selectedCycle.id,
                                    projectId: selectedProjectId,
                                    config: projectConfig,
                                    testCases: chunk,
                                    skipIndexWrite: true,
                                    isRetry: attempt > 0
                                  });
                                  break;
                                } catch (errChunk) {
                                  lastErr = errChunk;
                                  console.warn('[addBulkTestsToCycle] Chunk error:', errChunk?.message || errChunk);
                                  // v6.1.2: Jira limited the whole app → stop now (retrying only prolongs it).
                                  if (/JIRA_RATE_LIMITED/.test(String(errChunk?.message || ''))) break;
                                  if (attempt < 2) await new Promise(r => setTimeout(r, attempt === 0 ? 4000 : 12000));
                                }
                              }
                              if (!bRes) { stoppedAt = i; stopError = lastErr; break; }
                              if (bRes.addedTests) allAddedTests = allAddedTests.concat(bRes.addedTests);
                              // v6.1.2: Jira warned the quota is almost used → give it room before the next batch.
                              if (bRes.slowDown && i + CHUNK_SIZE < testsToAdd.length) await new Promise(r => setTimeout(r, 20000));
                              setAddingProgress({ current: Math.min(i + CHUNK_SIZE, testsToAdd.length), total: testsToAdd.length });
                            }
                            const notAdded = stoppedAt >= 0 ? testsToAdd.slice(stoppedAt) : [];
                            if (stoppedAt >= 0) testsToAdd = testsToAdd.slice(0, stoppedAt);

                            if (allAddedTests.length > 0) {
                              try {
                                await invoke('syncCycleIndexWithRuns', {
                                  cycleId: selectedCycle.id,
                                  addedRuns: allAddedTests
                                });
                              } catch (errSync) {
                                console.warn('[syncCycleIndexWithRuns] Index sync warning:', errSync);
                              }
                            }

                            const locallyAdded = testsToAdd.map(tc => ({
                              id: String(tc.id),
                              testCaseId: String(tc.id),
                              key: tc.key,
                              testCaseKey: tc.key,
                              summary: tc.summary,
                              folderId: tc.folderId,
                              executionType: tc.executionType || 'Manual',
                              status: 'Not Run'
                            }));

                            const cycleIdStr = String(cycleId);
                            const existingBase = perCycleCacheRef.current[cycleIdStr] || deduplicatedCycleTests || [];
                            const newArr = [...existingBase];
                            locallyAdded.forEach(lt => {
                              let finalItem = lt;
                              if (allAddedTests && allAddedTests.length > 0) {
                                const matched = allAddedTests.find(t =>
                                  String(t.id) === String(lt.id) ||
                                  (lt.key && (t.key === lt.key || t.testCaseKey === lt.key))
                                );
                                if (matched) {
                                  finalItem = { ...lt, ...matched };
                                }
                              }
                              const alreadyExists = newArr.some(existing =>
                                String(existing.id) === String(lt.id) ||
                                (lt.key && (existing.key === lt.key || existing.testCaseKey === lt.key))
                              );
                              if (!alreadyExists) {
                                newArr.push(finalItem);
                              }
                            });
                            perCycleCacheRef.current[cycleIdStr] = newArr;
                            setTestCycles(cycles => cycles.map(c => String(c.id) === cycleIdStr ? { ...c, testCount: newArr.length } : c));
                            if (activeCycleIdRef.current === cycleIdStr) {
                              setCycleTests(newArr);
                              setSelectedCycle(c => (c && String(c.id) === cycleIdStr ? { ...c, testCount: newArr.length } : c));
                            }

                            // The cases that could not be added stay selected: "Añadir" resumes them.
                            setSelectedTestsForCycle(notAdded.map(tc => String(tc.id)));
                            if (testsToAdd.length > 0) addNotification({
                              type: 'success',
                              title: `${testsToAdd.length} caso${testsToAdd.length !== 1 ? 's' : ''} añadido${testsToAdd.length !== 1 ? 's' : ''} al ciclo`,
                              description: `Asignados a "${selectedCycle.name || selectedCycle.summary || selectedCycle.key}".`
                            });
                            if (notAdded.length > 0) addNotification({
                              type: 'warning',
                              title: `Faltan ${notAdded.length} caso${notAdded.length !== 1 ? 's' : ''} por añadir`,
                              description: `${/JIRA_RATE_LIMITED/.test(String(stopError?.message || '')) ? String(stopError.message).replace(/^.*JIRA_RATE_LIMITED:\s*/, '') : `Jira está limitando las llamadas de Test Pulse${stopError?.message ? ` (${String(stopError.message).slice(0, 120)})` : ''}.`} Se detuvo para no dejar sin servicio a los demás; los casos que faltan siguen seleccionados: vuelve a pulsar «Añadir» cuando Jira se recupere.`
                            });

                            setTimeout(async () => {
                              const finalExecution = await invoke('getCycleExecutionSummary', { cycleId: selectedCycle.id });
                              if (finalExecution) {
                                safeSetCycleTests(finalExecution, cycleId);
                              }
                            }, 2500);
                          } catch (err) {
                            console.error(err);
                            addNotification({
                              type: 'error',
                              title: 'Error al añadir casos al ciclo',
                              description: err.message || String(err)
                            });
                          }
                          setIsAddingAll(false);
                          setAddingProgress({ current: 0, total: 0 });
    };

    /**
     * v4.50.0 — closes a cycle with a reason and, optionally, carries its pending cases over to
     * another cycle first (ISTQB test closure / "carry-over"). Order matters: the cases are
     * added to the target BEFORE the closure is saved, so a failure never leaves a closed cycle
     * whose pending work went nowhere. Results of the closed cycle are never touched.
     * @param {Object} cycle   cycle being closed
     * @param {Object} opts    { reason, comment, decidedBy, target (cycle|null), cases (array) }
     * @returns {Promise<boolean>} true when the cycle was closed
     */
    const closeCycleWithCarryOver = async (cycle, { reason, comment, decidedBy, target, cases }) => {
      let carried = 0;
      try {
        if (target && Array.isArray(cases) && cases.length > 0) {
          const CHUNK_SIZE = 10; // same chunking as "Añadir" (keeps each call under Forge's 25 s)
          const added = [];
          for (let i = 0; i < cases.length; i += CHUNK_SIZE) {
            const chunk = cases.slice(i, i + CHUNK_SIZE);
            const res = await invoke('addBulkTestsToCycle', {
              cycleId: target.id, cycleKey: target.key || target.id, projectId: selectedProjectId,
              config: projectConfig, testCases: chunk, skipIndexWrite: true
            });
            if (res && Array.isArray(res.addedTests)) added.push(...res.addedTests);
          }
          if (added.length > 0) {
            await invoke('syncCycleIndexWithRuns', { cycleId: target.id, addedRuns: added }).catch(() => {});
          }
          carried = cases.length;
          // The target's cached list is stale now: drop it so it reloads when opened.
          delete perCycleCacheRef.current[String(target.id)];
        }
        const res = await invoke('closeCycle', {
          cycleId: cycle.id, reason, comment, decidedBy, carried,
          continuedInId: target ? String(target.id) : '', continuedInKey: target ? target.key : ''
        });
        const closure = res?.closure || null;
        setTestCycles(list => list.map(c => {
          if (String(c.id) === String(cycle.id)) return { ...c, closure };
          if (target && String(c.id) === String(target.id)) return { ...c, testCount: (Number(c.testCount) || 0) + carried };
          return c;
        }));
        setSelectedCycle(c => (c && String(c.id) === String(cycle.id) ? { ...c, closure } : c));
        addNotification({
          type: 'success',
          title: 'Ciclo cerrado',
          description: carried ? `${carried} caso${carried === 1 ? '' : 's'} pendiente${carried === 1 ? '' : 's'} pasaron a "${target.summary || target.key}".` : 'Sus resultados quedan como evidencia.'
        });
        return true;
      } catch (err) {
        addNotification({ type: 'error', title: 'No se pudo cerrar el ciclo', description: err?.message || String(err) });
        return false;
      }
    };

    /** v4.50.0 — reopens a cycle closed by mistake (its results were never changed). */
    const reopenCycle = async (cycle) => {
      try {
        await invoke('reopenCycle', { cycleId: cycle.id });
        setTestCycles(list => list.map(c => (String(c.id) === String(cycle.id) ? { ...c, closure: null, schedule: c.schedule ? { ...c.schedule, closure: undefined } : c.schedule } : c)));
        setSelectedCycle(c => (c && String(c.id) === String(cycle.id) ? { ...c, closure: null, schedule: c.schedule ? { ...c.schedule, closure: undefined } : c.schedule } : c));
        addNotification({ type: 'success', title: 'Ciclo reabierto', description: 'Se puede volver a ejecutar.' });
      } catch (err) {
        addNotification({ type: 'error', title: 'No se pudo reabrir el ciclo', description: err?.message || String(err) });
      }
    };

    const cycleDaysCalc = calcScheduleDays(
      cycleScheduleForm.startDate,
      cycleScheduleForm.endDate,
      cycleScheduleForm.excludeWeekends !== false,
      cycleScheduleForm.holidays || planScheduleForm.holidays || []
    );

    const cyclesInCurrentPlan = selectedPlanId
      ? filteredTestCycles.filter(c => isCycleInPlan(c, selectedPlanId))
      : filteredTestCycles;
    // v4.16.3: a cycle belongs to at most ONE plan, so only cycles WITHOUT a plan can be added.
    // (A cycle whose plan was deleted counts as free: its old link points to nothing.)
    const cycleHasLivePlan = (cycle) => (testPlans || []).some(plan => isCycleInPlan(cycle, plan.id));
    const availableUnlinkedCycles = selectedPlanId
      ? filteredTestCycles.filter(c => !cycleHasLivePlan(c))
      : [];

    /** "Sincronizar con release" (v4.43.0: extracted so the 5.0 "Más acciones" menu reuses it). */
    const syncWithRelease = async () => {
                        if (planScheduleForm.startDate && planScheduleForm.endDate && (!cycleScheduleForm.startDate || !cycleScheduleForm.endDate)) {
                          const syncedStart = cycleScheduleForm.startDate || planScheduleForm.startDate;
                          const syncedEnd = cycleScheduleForm.endDate || planScheduleForm.endDate;
                          setCycleScheduleForm(prev => ({
                            ...prev,
                            startDate: syncedStart,
                            endDate: syncedEnd
                          }));
                          await handleSaveCycleSchedule({ startDate: syncedStart, endDate: syncedEnd });
                        } else {
                          clearPersistentCache();
                          queryClient.invalidateQueries();
                          if (selectedProjectId) {
                            const [freshPlans, freshCycles] = await Promise.all([
                              invoke('getTestPlans', { projectId: selectedProjectId, issueTypeId: projectConfig?.testPlanIssueTypeId }).catch(() => null),
                              invoke('getTestCycles', { projectId: selectedProjectId, issueTypeId: projectConfig?.testCycleIssueTypeId }).catch(() => null)
                            ]);
                            if (Array.isArray(freshPlans)) setTestPlans(freshPlans);
                            if (Array.isArray(freshCycles)) {
                              setTestCycles(freshCycles);
                              if (selectedCycle?.id) {
                                const updated = freshCycles.find(c => String(c.id) === String(selectedCycle.id) || c.key === selectedCycle.key);
                                if (updated) setSelectedCycle(updated);
                              }
                            }
                          }
                          addNotification({
                            type: 'success',
                            title: 'Sincronizado con Release',
                            description: 'Planes y ciclos actualizados con la información más reciente de Jira.'
                          });
                        }
    };
    // Export current cycle plan to CSV
    const handleExportCyclePlanCsv = () => {
      if (!selectedCycle) return;
      const headers = ['Cycle Key', 'Cycle Summary', 'Start Date', 'End Date', 'Business Days', 'Test Key', 'Test Summary', 'Execution Type'];
      const rows = deduplicatedCycleTests.map(t => [
        selectedCycle.key || '',
        `"${(selectedCycle.summary || '').replace(/"/g, '""')}"`,
        cycleScheduleForm.startDate || '',
        cycleScheduleForm.endDate || '',
        cycleDaysCalc.businessDays || 0,
        t.testCaseKey || t.key || '',
        `"${(t.summary || findTc(t.id)?.summary || '').replace(/"/g, '""')}"`,
        getExecVal(t).includes('auto') ? 'AUTOMATIZADO' : 'MANUAL'
      ]);
      const csvContent = 'data:text/csv;charset=utf-8,\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
      const encodedUri = encodeURI(csvContent);
      const link = document.createElement('a');
      link.setAttribute('href', encodedUri);
      link.setAttribute('download', `Plan_${selectedCycle.key || 'Ciclo'}_${cycleScheduleForm.startDate || 'cronograma'}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    };

    // Test Pulse 5.0 (v4.43.0): Planeación as in the approved design; same data and handlers.
    return (
      <PlanningView5
        ctx={ctx}
        d={{ deduplicatedCycleTests, availableFilteredTestCases, validSelectedTests, addCasesToSelectedCycle, currentPlan,
          cyclesInCurrentPlan, availableUnlinkedCycles, handleExportCyclePlanCsv, syncWithRelease,
          closeCycleWithCarryOver, reopenCycle }}
      />
    );
}
