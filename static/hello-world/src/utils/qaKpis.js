/**
 * @file qaKpis.js
 * @description Pure calculations for the QA KPIs shown in Reports (v4.17.0):
 *
 *   1. Tasa de Casos Bloqueados  = Blocked cases / total cases in scope x 100
 *        - Operating limit:  below 10 %  → healthy
 *        - Between 10 % and 30 %        → warning
 *        - 30 % or more                 → "fuse": the QA cycle should be formally suspended
 *
 *   2. MTTR (Mean Time To Repair) per severity, compared with the agreed SLA:
 *        - Bloqueante / Crítico → 24 business hours
 *        - Alto / Mayor         → 48 business hours
 *        - Medio / Menor        → 5 business days
 *
 * The targets come from the document "Propuesta de KPIs QA POS Enactor 2026".
 *
 * IMPORTANT: Test Pulse measures bug time in BUSINESS hours (see formatBugAge in constants.js,
 * where one business day is 10 hours). The targets below use the same unit so the numbers shown
 * here agree with the bug ages shown everywhere else in the app.
 *
 * This file has no imports so it can be unit-tested with plain Node (tests/qaKpis.test.js) and it
 * never calls Jira: it only works on data the Reports view has already loaded, so it adds no
 * network requests.
 */

// Thresholds of the blocked-cases KPI, in percent.
export const BLOCKED_LIMIT_PCT = 10;
export const BLOCKED_FUSE_PCT = 30;

// Business hours in one business day, same value formatBugAge uses.
export const BUSINESS_HOURS_PER_DAY = 10;

// Severity groups, in the order they are displayed. `targetHours` is the SLA in business hours;
// null means "no SLA agreed" (bugs without severity are counted but not judged).
export const MTTR_GROUPS = [
  { key: 'critical', label: 'Bloqueante / Crítico', targetHours: 24, targetLabel: '≤ 24 h' },
  { key: 'high', label: 'Alto / Mayor', targetHours: 48, targetLabel: '≤ 48 h' },
  { key: 'medium', label: 'Medio / Menor', targetHours: 5 * BUSINESS_HOURS_PER_DAY, targetLabel: '≤ 5 días háb.' },
  { key: 'none', label: 'Sin severidad', targetHours: null, targetLabel: 'Sin SLA' }
];

/**
 * Blocked-cases rate and its traffic-light level.
 *
 * @param {number} blocked - Cases currently in status Blocked.
 * @param {number} total   - All cases in the selected scope (any status).
 * @returns {{pct: number, level: 'empty'|'ok'|'warning'|'fuse', blocked: number, total: number}}
 */
export function blockedRate(blocked, total) {
  const b = Math.max(0, Number(blocked) || 0);
  const t = Math.max(0, Number(total) || 0);
  if (t === 0) return { pct: 0, level: 'empty', blocked: b, total: t };
  const pct = (b / t) * 100;
  let level = 'ok';
  if (pct >= BLOCKED_FUSE_PCT) level = 'fuse';
  else if (pct >= BLOCKED_LIMIT_PCT) level = 'warning';
  return { pct, level, blocked: b, total: t };
}

/**
 * Maps the free-text severity of a bug to one of the SLA groups. It accepts Spanish and English
 * names and the Jira priority names (Highest/High/Medium/Low) because projects are not uniform.
 *
 * @param {string} severity
 * @returns {'critical'|'high'|'medium'|'none'}
 */
export function severityGroup(severity) {
  const s = String(severity || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // remove accents: "crítico" → "critico"
    .trim();
  if (!s) return 'none';
  if (s.includes('bloq') || s.includes('block') || s.includes('crit') || s === 'highest') return 'critical';
  if (s.includes('may') || s.includes('major') || s.includes('alt') || s.includes('high')) return 'high';
  if (
    s.includes('med') || s.includes('men') || s.includes('minor') ||
    s.includes('baj') || s.includes('low') || s.includes('triv')
  ) return 'medium';
  return 'none';
}

/**
 * v7.0.1: the severity a bug was reported with, as people read it in Test Pulse.
 *
 * The SLA groups above merge severities (Bloqueante and Crítico share the 24 h target; Menor and
 * Medio share another), so a list that showed the GROUP made a Blocker read "Crítico" and a Minor
 * read "Medio". Lists must show the bug's own severity instead: the Spanish name of the same level
 * when Jira has it in English (Blocker → Bloqueante, Critical → Crítico, Major → Mayor,
 * Medium → Medio, Minor → Menor, Trivial → Trivial). A name that is none of these is shown as is.
 *
 * @param {string} severity - Severity value from Jira (any language, any case).
 * @returns {{ label: string, rank: number }} `rank` 1 = most severe … 6 = trivial; 0 = unknown/none.
 */
export function severityDisplay(severity) {
  const raw = String(severity || '').trim();
  const s = raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!s || s === 'sin definir' || s === 'sin severidad' || s === 'none') return { label: 'Sin severidad', rank: 0 };
  const levels = [
    ['Bloqueante', 1, /^(bloqueante|blocker)$/],
    ['Crítico', 2, /^(critico|critica|critical)$/],
    ['Mayor', 3, /^(mayor|major)$/],
    ['Medio', 4, /^(medio|media|medium|moderate|moderado)$/],
    ['Menor', 5, /^(menor|minor)$/],
    ['Trivial', 6, /^(trivial)$/]
  ];
  const found = levels.find(([, , rx]) => rx.test(s));
  return found ? { label: found[0], rank: found[1] } : { label: raw, rank: 0 };
}

/**
 * MTTR and SLA compliance per severity group.
 *
 * @param {Array<{severity?: string, isDone?: boolean, hours?: number}>} bugs
 *        `hours` is the business time of the bug: time to resolve it when isDone is true, or
 *        the time it has been open so far when it is not. The caller computes it with
 *        formatBugAge so pauses (On Hold) and reopenings are already discounted.
 * @returns {Array<Object>} One entry per group of MTTR_GROUPS, in the same order:
 *        closed        - closed bugs with a measured time
 *        avgHours      - mean hours to repair (null when there are no closed bugs)
 *        withinSla     - closed bugs repaired within the target
 *        compliancePct - withinSla / closed x 100 (null without target or closed bugs)
 *        open          - bugs still open
 *        openOverdue   - open bugs that have already exceeded the target
 *        level         - 'empty' | 'ok' | 'breach' | 'neutral' (neutral = group without SLA)
 */
/**
 * SLA groups with the project's own targets (v4.46.0, Configuración › Defectos y SLA).
 * `targets` = { critical, high, medium } in business hours; missing values keep the defaults.
 */
export function mttrGroupsWith(targets) {
  if (!targets || typeof targets !== 'object') return MTTR_GROUPS;
  const fmt = (h) => (h % BUSINESS_HOURS_PER_DAY === 0 && h >= BUSINESS_HOURS_PER_DAY * 2 ? `≤ ${h / BUSINESS_HOURS_PER_DAY} días háb.` : `≤ ${h} h`);
  return MTTR_GROUPS.map(g => {
    const h = Number(targets[g.key]);
    return g.targetHours !== null && Number.isFinite(h) && h > 0 ? { ...g, targetHours: h, targetLabel: fmt(h) } : g;
  });
}

/**
 * v4.52.0 — SLA levels of the project (Configuración › Defectos y SLA). Severities differ per
 * project, so an admin can define the levels: a name, the Jira severity values it covers and its
 * target in business hours. Stored as `projectConfig.slaLevels`:
 *   [{ id, label, severities: ['Bloqueante', 'Crítico'], targetHours: 24 }, …]
 * Without custom levels the three default groups (with `slaTargets`) are used, as before.
 * A last "Sin severidad" group (no SLA) always closes the list.
 */
const norm = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
const fmtTarget = (h) => (h % BUSINESS_HOURS_PER_DAY === 0 && h >= BUSINESS_HOURS_PER_DAY * 2 ? `≤ ${h / BUSINESS_HOURS_PER_DAY} días háb.` : `≤ ${h} h`);

export function slaLevelsOf(config) {
  const custom = Array.isArray(config?.slaLevels) ? config.slaLevels.filter(l => l && String(l.label || '').trim()) : [];
  if (custom.length === 0) return mttrGroupsWith(config?.slaTargets);
  const levels = custom.map((l, i) => {
    const h = Number(l.targetHours);
    const ok = Number.isFinite(h) && h > 0;
    return {
      key: String(l.id || `lvl${i}`), label: String(l.label).trim(),
      severities: (Array.isArray(l.severities) ? l.severities : []).map(String),
      targetHours: ok ? h : null, targetLabel: ok ? fmtTarget(h) : 'Sin SLA'
    };
  });
  return [...levels, { key: 'none', label: 'Sin severidad / otras', severities: [], targetHours: null, targetLabel: 'Sin SLA' }];
}

/**
 * Key of the group a severity belongs to. Custom levels match the severity value exactly
 * (ignoring case and accents); the default groups keep the name-based guess (severityGroup).
 */
export function groupKeyOf(severity, groups) {
  const custom = Array.isArray(groups) && groups.some(g => Array.isArray(g.severities) && g.severities.length);
  if (!custom) return severityGroup(severity);
  const s = norm(severity);
  if (!s) return 'none';
  const hit = groups.find(g => (g.severities || []).some(v => norm(v) === s));
  return hit ? hit.key : 'none';
}

export function mttrBySeverity(bugs, targets = null) {
  // v4.52.0: `targets` may also be the list of groups from slaLevelsOf (custom levels).
  const GROUPS = Array.isArray(targets) ? targets : mttrGroupsWith(targets);
  const acc = {};
  GROUPS.forEach(g => {
    acc[g.key] = { closed: 0, sumHours: 0, withinSla: 0, open: 0, openOverdue: 0 };
  });

  (Array.isArray(bugs) ? bugs : []).forEach(bug => {
    if (!bug) return;
    const group = GROUPS.find(g => g.key === groupKeyOf(bug.severity, GROUPS)) || GROUPS[GROUPS.length - 1];
    const bucket = acc[group.key];
    // v8.19.0: 0 hours is a real time (e.g. reported and closed outside business hours, so no
    // business hour went by): it counts, inside the SLA. Only a missing time (null / undefined,
    // e.g. no creation date) is left out. Before, a 0 left the bug out of "cerrados".
    const hours = bug.hours === null || bug.hours === undefined || bug.hours === '' ? NaN : Number(bug.hours);
    const hasHours = Number.isFinite(hours) && hours >= 0;

    if (bug.isDone) {
      // A closed bug without a measurable time (missing dates) cannot be averaged.
      if (!hasHours) return;
      bucket.closed++;
      bucket.sumHours += hours;
      if (group.targetHours !== null && hours <= group.targetHours) bucket.withinSla++;
    } else {
      bucket.open++;
      if (group.targetHours !== null && hasHours && hours > group.targetHours) bucket.openOverdue++;
    }
  });

  return GROUPS.map(group => {
    const b = acc[group.key];
    const avgHours = b.closed > 0 ? b.sumHours / b.closed : null;
    // v8.19.0: compliance = closed within SLA ÷ (closed + open ones ALREADY past their SLA). An open
    // bug past its SLA has already missed it, whenever it is closed; open ones still within their
    // SLA are not decided yet and stay out. Before, only closed bugs counted, so a list full of
    // overdue open bugs could still read 100 %.
    const measured = b.closed + b.openOverdue;
    const compliancePct = group.targetHours !== null && measured > 0 ? (b.withinSla / measured) * 100 : null;
    let level = 'empty';
    if (group.targetHours === null) level = 'neutral';
    else if (avgHours !== null) level = avgHours <= group.targetHours ? 'ok' : 'breach';
    // Open bugs past their SLA are a breach even when the closed ones look healthy.
    if (group.targetHours !== null && b.openOverdue > 0) level = 'breach';
    return {
      ...group,
      closed: b.closed,
      avgHours,
      withinSla: b.withinSla,
      measured,
      compliancePct,
      open: b.open,
      openOverdue: b.openOverdue,
      level
    };
  });
}

/**
 * Formats business hours for display: "18.5 h" below one business day, "2.3 días háb." above.
 *
 * @param {number|null} hours
 * @returns {string}
 */
export function formatBusinessDuration(hours) {
  if (hours === null || hours === undefined || !Number.isFinite(Number(hours))) return '—';
  const h = Number(hours);
  if (h < BUSINESS_HOURS_PER_DAY) return `${h.toFixed(1)} h`;
  return `${(h / BUSINESS_HOURS_PER_DAY).toFixed(1)} días háb.`;
}

// ─── v4.39.0: two more KPIs from "KPIs de Calidad QA – CU-POS" ───────────────────────────────

/** CU-3 target: share of closed defects repaired within their SLA. */
export const SLA_COMPLIANCE_TARGET_PCT = 90;

/**
 * CU-3 · Cumplimiento de SLA de corrección: one percentage for all severities that have an SLA,
 * built from the per-severity rows of mttrBySeverity (so both always agree).
 *
 * @param {Array<Object>} mttrGroups - Result of mttrBySeverity().
 * v8.19.0: pct = within SLA ÷ measured, where measured = closed + open already past their SLA
 * (same rule as each severity row).
 * @returns {{pct: (number|null), withinSla: number, closed: number, openOverdue: number, measured: number, level: 'empty'|'ok'|'breach'}}
 *   level 'breach' when below the target OR when an open defect is already past its SLA.
 */
export function slaCompliance(mttrGroups) {
  let withinSla = 0;
  let closed = 0;
  let openOverdue = 0;
  (Array.isArray(mttrGroups) ? mttrGroups : []).forEach(group => {
    if (!group || group.targetHours === null || group.targetHours === undefined) return;
    withinSla += Number(group.withinSla) || 0;
    closed += Number(group.closed) || 0;
    openOverdue += Number(group.openOverdue) || 0;
  });
  const measured = closed + openOverdue;
  if (measured === 0) return { pct: null, withinSla, closed, openOverdue, measured, level: 'empty' };
  const pct = (withinSla / measured) * 100;
  const level = pct >= SLA_COMPLIANCE_TARGET_PCT && openOverdue === 0 ? 'ok' : 'breach';
  return { pct, withinSla, closed, openOverdue, measured, level };
}

/** CE-4 thresholds: at or above the target is healthy; below the warning floor is a breach. */
export const FIRST_PASS_TARGET_PCT = 85;
export const FIRST_PASS_WARNING_PCT = 70;

/**
 * CE-4 · Efectividad a la primera ejecución (First Pass Yield): executed cases that passed on
 * their first execution ÷ executed cases.
 *
 * Exact when the run recorded its first result (runs executed from v4.39.0 on: `firstResult`).
 * For older runs it is ESTIMATED: a run that is Passed now and has no linked bug is counted as
 * passed at the first try; a run with linked bugs, or Failed / Blocked now, is not. The result
 * says how many were estimated so the screen can show it.
 *
 * @param {Array<{status: string, firstResult?: (string|null), linkedBugs?: number}>} runs
 *        `status` already normalized (Passed / Failed / Blocked / Not Run); `linkedBugs` = count.
 * @returns {{pct: (number|null), firstPass: number, executed: number, estimated: number, level: 'empty'|'ok'|'warning'|'breach'}}
 */
export function firstPassYield(runs) {
  let executed = 0;
  let firstPass = 0;
  let estimated = 0;
  (Array.isArray(runs) ? runs : []).forEach(run => {
    if (!run || !['Passed', 'Failed', 'Blocked'].includes(run.status)) return;
    executed++;
    if (['Passed', 'Failed', 'Blocked'].includes(run.firstResult)) {
      if (run.firstResult === 'Passed') firstPass++;
    } else {
      estimated++;
      if (run.status === 'Passed' && !(Number(run.linkedBugs) > 0)) firstPass++;
    }
  });
  if (executed === 0) return { pct: null, firstPass, executed, estimated, level: 'empty' };
  const pct = (firstPass / executed) * 100;
  let level = 'breach';
  if (pct >= FIRST_PASS_TARGET_PCT) level = 'ok';
  else if (pct >= FIRST_PASS_WARNING_PCT) level = 'warning';
  return { pct, firstPass, executed, estimated, level };
}
