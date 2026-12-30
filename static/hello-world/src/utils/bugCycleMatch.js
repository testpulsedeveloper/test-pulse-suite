/**
 * bugCycleMatch.js — which bugs belong to which test cycle (v7.4.1).
 *
 * Moved out of ReportsView.jsx (Calidad) so the Testing Exit Report (Configuración › Reportes)
 * uses EXACTLY the same rule. Before, the Exit Report only counted the bugs registered from an
 * execution (`ex.linkedBugs`) and missed the ones linked in Jira to a Test Run of the cycle, so
 * Calidad and the Exit Report showed different numbers for the same cycles.
 *
 * Pure functions, no imports: unit tested in tests/bugCycleMatch.test.js.
 */

/**
 * Versions of a bug or a cycle, lower case: Jira versions / fixVersions / version / build and,
 * for cycles only, version numbers written in the name ("Regresión 3.72.12").
 * @returns {{ versions: string[], semanticVersions: string[] }}
 */
export const extractVersions = (entity, isBug = false) => {
  if (!entity) return { versions: [], semanticVersions: [] };
  const rawList = [];
  const addVal = (val) => {
    if (!val) return;
    if (typeof val === 'string') {
      val.split(',').forEach(s => {
        const trimmed = s.trim();
        if (trimmed && trimmed.toLowerCase() !== 'sin versión' && trimmed.toLowerCase() !== 'sin version') {
          rawList.push(trimmed);
        }
      });
    } else if (typeof val === 'object' && val !== null) {
      const name = val.name || val.value || val.label || '';
      if (name && typeof name === 'string') {
        const trimmed = name.trim();
        if (trimmed && trimmed.toLowerCase() !== 'sin versión' && trimmed.toLowerCase() !== 'sin version') {
          rawList.push(trimmed);
        }
      }
    }
  };

  const processList = (list) => {
    if (!list) return;
    if (Array.isArray(list)) list.forEach(addVal);
    else addVal(list);
  };

  processList(entity.versions);
  processList(entity.fixVersions);
  processList(entity.version);
  processList(entity.build);
  processList(entity.buildVersion);
  if (entity.rawFields) {
    processList(entity.rawFields.versions);
    processList(entity.rawFields.fixVersions);
  }

  // ONLY extract version from summary/name for non-bugs (e.g. cycles, plans, test suites)
  if (!isBug) {
    const entityName = String(entity.summary || entity.name || '').trim();
    if (entityName) {
      const semVerRegex = /\b\d+(\.\d+)+\b/g;
      const matches = entityName.match(semVerRegex);
      if (matches) {
        matches.forEach(m => rawList.push(m));
      }
    }
  }

  const normalized = Array.from(new Set(rawList.map(v => v.trim().toLowerCase())));
  const semanticVersions = Array.from(new Set(
    normalized.flatMap(v => {
      const m = v.match(/\b\d+(\.\d+)+\b/g);
      return m ? m : [];
    })
  ));

  return { versions: normalized, semanticVersions };
};

/**
 * v8.26.2: test-phase words that can sit beside a version number, as one canonical code each
 * ("regresión" and "reg" are the same phase). Any other word → '' (it is not a phase).
 */
const PHASE_ALIASES = {
  reg: 'reg', regresion: 'reg', 'regresión': 'reg', regression: 'reg',
  uat: 'uat', e2e: 'e2e', sit: 'sit', smoke: 'smoke', qa: 'qa', dev: 'dev',
  preprod: 'preprod', prod: 'prod', sandbox: 'sandbox'
};
const phaseOf = (word) => PHASE_ALIASES[String(word || '').toLowerCase()] || '';

/**
 * Does `bug` belong to `cycle`? When both carry a version, the versions decide (a bug of another
 * version never counts, even with historical links). Otherwise the bug must be linked to the
 * cycle, to one of its executions (bug registered from the run) or, in Jira, to its Test Runs.
 */
export const bugMatchesCycle = (bug, cycle) => {
  if (!bug || !cycle) return false;

  // v8.26.4: a bug belongs to the cycle where it was FOUND, never where it is RESOLVED. So only
  // the bug's "Versión afectada" (Jira `versions`) and build fields count here; its "Versión de
  // corrección" (`fixVersions`) — and `version`, which falls back to it when there is no affected
  // version — are left out. (The version FILTER of the screen still reads both.)
  const bugVer = extractVersions({
    versions: (Array.isArray(bug.versions) && bug.versions.length) ? bug.versions : (bug.rawFields?.versions || []),
    build: bug.build,
    buildVersion: bug.buildVersion
  }, true);
  const cycleVer = extractVersions(cycle, false);

  const bugHasExplicitVersion = bugVer.versions.length > 0 || bugVer.semanticVersions.length > 0;
  const cycleHasExplicitVersion = cycleVer.versions.length > 0 || cycleVer.semanticVersions.length > 0;

  // v8.26.3: WHERE the bug was found wins over its versions. A bug reported from a run of this
  // cycle (Test Pulse registered it on the execution, or Jira links it to the cycle or to one of
  // its Test Runs), or whose "Ciclo" line (Test Pulse's description) names this cycle, belongs
  // here even when its fix version has another number ("POS 3.72.12.16.03" fixed later, found in
  // "REG 3.72.12.16.04"). A link to the test CASE only is NOT this proof: the same case runs in
  // several cycles (REG and UAT), so that stays a weak hint used only when there is no version.
  const cycleName = String(cycle.summary || cycle.name || '').trim().toLowerCase();
  const originName = String(bug.originCycle || '').trim().toLowerCase();
  const sameBug = (lb) => lb && ((lb.key && lb.key === bug.key) || (lb.id && String(lb.id) === String(bug.id)));
  const foundInThisCycle = (
    Array.isArray(bug.linkedTests) && bug.linkedTests.some(lt => lt && (
      (lt.key && lt.key === cycle.key) || (lt.id && String(lt.id) === String(cycle.id))
    ))
  ) || (
    Array.isArray(cycle.execution) && cycle.execution.some(ex =>
      (Array.isArray(ex.linkedBugs) && ex.linkedBugs.some(sameBug)) ||
      (Array.isArray(bug.linkedTests) && bug.linkedTests.some(lt => lt && (
        (lt.key && ex.testRunKey && lt.key === ex.testRunKey) || (lt.id && ex.testRunId && String(lt.id) === String(ex.testRunId))
      )))
    )
  );
  if (foundInThisCycle || (originName && cycleName && originName === cycleName)) return true;
  // Reported in ANOTHER cycle (its "Ciclo" line names it): it is not a bug of this one.
  if (originName) return false;

  // Check if bug was explicitly recorded in this cycle's test executions or Jira issuelinks
  const isDirectlyExecutedInCycle = (
    Array.isArray(bug.linkedTests) && bug.linkedTests.some(lt => lt && (
      (lt.key && lt.key === cycle.key) ||
      (lt.id && String(lt.id) === String(cycle.id))
    ))
  ) || (
    Array.isArray(cycle.execution) && cycle.execution.some(ex => 
      (Array.isArray(ex.linkedBugs) && ex.linkedBugs.some(lb => lb && ((lb.key && lb.key === bug.key) || (lb.id && String(lb.id) === String(bug.id))))) ||
      (Array.isArray(bug.linkedTests) && bug.linkedTests.some(lt => lt && (
        (lt.key && (lt.key === ex.key || lt.key === ex.testCaseKey || lt.key === ex.testRunKey)) ||
        (lt.id && (String(lt.id) === String(ex.id) || String(lt.id) === String(ex.testCaseId) || String(lt.id) === String(ex.testRunId)))
      )))
    )
  );

  // 1. If BOTH bug and cycle have semantic version numbers (e.g. Bug: 3.72.12.07 vs Cycle: 3.72.12.12)
  if (bugVer.semanticVersions.length > 0 && cycleVer.semanticVersions.length > 0) {
    // v8.26.1: the native Jira version decides the PHASE too, not only its number. A bug whose
    // version is "REG 3.72.12.16.03" belongs to the cycle "REG 3.72.12.16.03" and NOT to
    // "UAT 3.72.12.16.03", although both share the number.
    // v8.26.2: only PHASE words (REG, UAT, E2E, SIT…) are compared. Other words beside the number
    // ("POS 3.72.12.16.03", "Release 3.72.12") name the product or the release, not a cycle, so
    // those versions keep matching every cycle with the number (v8.26.1 hid those bugs).
    const cycleWords = String(cycle.summary || cycle.name || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const hasMatchingSemVer = bugVer.versions.some(name => {
      const nums = name.match(/\b\d+(\.\d+)+\b/g) || [];
      if (!nums.some(n => cycleVer.semanticVersions.includes(n))) return false;
      const phases = name.replace(/\b\d+(\.\d+)+\b/g, ' ').split(/[^\p{L}\p{N}]+/u).map(phaseOf).filter(Boolean);
      // No phase in the version → the number alone decides; else the cycle must be of that phase.
      return phases.length === 0 || cycleWords.some(w => phases.includes(phaseOf(w)));
    }) || (
      // A number that came from no version name (defensive: every semver comes from a name today).
      bugVer.semanticVersions.some(bv => cycleVer.semanticVersions.includes(bv) &&
        !bugVer.versions.some(name => name.includes(bv)))
    );
    if (hasMatchingSemVer) return true;
    // HARD CONFLICT: Bug is explicitly for a different version than this cycle!
    // Never include in this cycle even if a test case has historical links.
    return false;
  }

  // 2. If BOTH have named versions (e.g. Bug: "Release Sprint 4" vs Cycle: "Release Sprint 5")
  if (bugVer.versions.length > 0 && cycleVer.versions.length > 0) {
    const hasMatchingVer = bugVer.versions.some(bv => 
      cycleVer.versions.some(cv => cv === bv || cv.includes(bv) || bv.includes(cv))
    );
    if (hasMatchingVer) return true;
    // HARD CONFLICT: Named versions differ
    return false;
  }

  // 3. If Bug has an explicit version, but Cycle has NO version info:
  if (bugHasExplicitVersion && !cycleHasExplicitVersion) {
    const cycleSummaryLower = String(cycle.summary || cycle.key || '').toLowerCase();
    const matchesSummary = bugVer.versions.some(bv => cycleSummaryLower.includes(bv)) ||
                           bugVer.semanticVersions.some(bv => cycleSummaryLower.includes(bv));
    if (matchesSummary) return true;
    // If not in summary, only include if directly executed in this unversioned cycle
    return isDirectlyExecutedInCycle;
  }

  // 4. If Bug has NO version ("Sin versión"):
  // It belongs to this cycle ONLY IF it was directly linked/executed in this cycle
  if (!bugHasExplicitVersion) {
    return isDirectlyExecutedInCycle;
  }

  return false;
};
