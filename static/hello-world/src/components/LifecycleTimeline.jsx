/**
 * @file LifecycleTimeline.jsx
 * @description Gantt-style timeline of the Lifecycle module (v4.26.0).
 *
 * Draws one horizontal bar per row (a Test Plan, a Test Cycle or an initiative) between its start
 * and end dates, plus diamond markers ◆ for milestones (deliverables with a delivery date) and a
 * vertical line for today. It is plain HTML/CSS: every bar is positioned with a percentage of the
 * total period, so it needs no chart library and scales with the width of the page.
 *
 * Bar colours:
 *   - v4.28.0: a row with `color` (a Test Plan and its cycles) is drawn in that colour, so the
 *     cycles of each plan are easy to tell apart. Since v4.28.2 its OUTLINE says whether it is
 *     on time: red = late (its start date passed and nothing was executed, or its end date
 *     passed with executions left), green = running or finished, none = not due to start yet.
 *   - rows without `color` (an initiative in the general timeline) use the state colours:
 *     green = every execution passed, red = late, blue = in progress, grey = not started.
 * The solid part of a bar is the share of executions already run (passed + failed + blocked).
 *
 * Rows without dates (v4.29.0) keep their place in the list, with a dashed "Sin fechas en
 * Planeación" strip instead of a bar, so nobody thinks they were forgotten.
 *
 * Props:
 *   rows: Array<{ id, label, sublabel?, start: 'YYYY-MM-DD', end: 'YYYY-MM-DD', runs?, level?, href?,
 *                 onToggle?, open?, color? }>  (`color`: '#RRGGBB' of the plan the row belongs to)
 *         `level` 1 indents the row (a cycle under its plan); v4.51.1: `level` 2 indents twice
 *         (a cycle under a plan under an initiative in the general timeline). `toggleTitle` names the children. `runs` = { total, passed, failed,
 *         blocked, notRun, other }. `onToggle`/`open` show an arrow that opens/closes child rows.
 *   milestones: Array<{ date, label }>
 *   onOpen: (href) => void - Opens a Jira issue (rows with `href`).
 *   emptyText: string - Shown when no row has dates.
 */

import React from 'react';

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** "2026-11-17" → milliseconds at 00:00 UTC, or null when the text is not a date. */
const parseDay = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(ms) ? null : ms;
};

/** Today at 00:00 UTC, so "today" and the dates are compared on the same scale. */
const todayMs = () => {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
};

/** "2026-11-17" → "17 nov 2026". */
const formatDay = (value) => {
  const ms = parseDay(value);
  if (ms === null) return '';
  const date = new Date(ms);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
};

/** Colour of a bar from its executions and its end date (see the file header). */
export const barState = (runs, endMs, today = todayMs(), startMs = null) => {
  const total = runs?.total || 0;
  const executed = (runs?.passed || 0) + (runs?.failed || 0) + (runs?.blocked || 0);
  if (total > 0 && runs.passed === total) return 'done';
  // Late: the end date passed with executions left (or with nothing to execute)…
  if (endMs !== null && endMs < today && total > 0 && executed < total) return 'late';
  if (endMs !== null && endMs < today && total === 0) return 'late';
  // …or (v4.28.2) the start date passed and nothing has been executed yet: it should have begun.
  if (startMs !== null && startMs < today && executed === 0) return 'late';
  if (executed > 0) return 'progress';
  return 'pending';
};

/**
 * Outline of a coloured bar (v4.28.2), the "is it on time?" signal:
 *   - red   → late (see barState);
 *   - green → on time: already running or finished;
 *   - none  → has not started and is not due to start yet.
 */
// Drawn with CSS `outline` (painted ON TOP of the executed part of the bar, which otherwise
// hid an inset shadow), pulled 2px inside the bar so it never overlaps the next row.
const OUTLINES = {
  late: '#C9372C',
  progress: '#1F845A',
  done: '#1F845A'
};
const outlineStyle = (color) => ({ outline: `2px solid ${color}`, outlineOffset: '-2px' });

// Bar colours of rows WITHOUT a plan colour (initiatives in the general timeline).
const STATE_COLORS = {
  done: { bar: '#BAF3DB', fill: '#1F845A', label: 'Completado' },
  late: { bar: '#FFD5D2', fill: '#C9372C', label: 'Atrasado' },
  progress: { bar: '#CCE0FF', fill: '#0C66E4', label: 'En curso' },
  pending: { bar: '#DCDFE4', fill: '#8590A2', label: 'Sin iniciar' }
};

const LABEL_WIDTH = 260;

/**
 * Colours given to the Test Plans of a timeline, in order (v4.28.0). Chosen to be told apart
 * from each other and readable on white; after the last one the list starts again.
 */
export const PLAN_COLORS = ['#0C66E4', '#6E5DC6', '#1F845A', '#B65C02', '#AE4787', '#227D9B', '#5B7F24', '#943D73'];
export const planColor = (index) => PLAN_COLORS[index % PLAN_COLORS.length];

export default function LifecycleTimeline({ rows = [], milestones = [], onOpen, emptyText = 'Sin fechas para mostrar.' }) {
  const today = todayMs();
  const dated = rows.map(row => ({ ...row, startMs: parseDay(row.start), endMs: parseDay(row.end) }));
  const hasDates = (row) => row.startMs !== null && row.endMs !== null && row.endMs >= row.startMs;
  const drawable = dated.filter(hasDates);
  const marks = milestones.map(m => ({ ...m, ms: parseDay(m.date) })).filter(m => m.ms !== null);

  // v4.29.0: rows without dates are drawn too (with a "Sin fechas" strip), so the chart is only
  // empty when there is nothing at all.
  if (dated.length === 0 && marks.length === 0) {
    return <div style={{ color: 'var(--jira-subtle, #626F86)', fontSize: '0.8rem' }}>{emptyText}</div>;
  }

  // Period shown: from the earliest to the latest date (bars, milestones and today), with a
  // few days of margin on both sides so nothing touches the edges.
  // With no dated bar at all, a month around today is shown.
  const points = [...drawable.flatMap(row => [row.startMs, row.endMs]), ...marks.map(m => m.ms), today,
    ...(drawable.length === 0 && marks.length === 0 ? [today - 14 * DAY_MS, today + 14 * DAY_MS] : [])];
  const from = Math.min(...points) - 3 * DAY_MS;
  const to = Math.max(...points) + 4 * DAY_MS;
  const span = Math.max(to - from, DAY_MS);
  const pos = (ms) => `${((ms - from) / span) * 100}%`;
  const width = (startMs, endMs) => `${Math.max(((endMs - startMs + DAY_MS) / span) * 100, 0.6)}%`;

  // Month ticks along the top axis.
  const ticks = [];
  const first = new Date(from);
  let tick = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1);
  while (tick < to) {
    const date = new Date(tick);
    ticks.push({ ms: tick, label: `${MONTHS[date.getUTCMonth()]}${date.getUTCMonth() === 0 ? ` ${date.getUTCFullYear()}` : ''}` });
    tick = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  }

  const grid = (children, height) => (
    <div style={{ position: 'relative', flex: '1 1 auto', minWidth: 0, height }}>
      {ticks.map(t => <div key={t.ms} style={{ position: 'absolute', left: pos(t.ms), top: 0, bottom: 0, borderLeft: '1px dashed var(--jira-border, #DCDFE4)' }} />)}
      {today >= from && today <= to && <div title="Hoy" style={{ position: 'absolute', left: pos(today), top: 0, bottom: 0, borderLeft: '2px solid #E2483D' }} />}
      {children}
    </div>
  );

  return (
    <div style={{ fontSize: '0.78rem' }}>
      {/* Axis: months and today */}
      <div style={{ display: 'flex' }}>
        <div style={{ flex: `0 0 ${LABEL_WIDTH}px`, width: `${LABEL_WIDTH}px` }} />
        {grid(
          <>
            {ticks.map(t => <span key={t.ms} style={{ position: 'absolute', left: pos(t.ms), top: 0, paddingLeft: '3px', color: 'var(--jira-subtle, #626F86)' }}>{t.label}</span>)}
            {today >= from && today <= to && <span style={{ position: 'absolute', left: pos(today), bottom: 0, paddingLeft: '3px', color: '#E2483D', fontWeight: 700 }}>Hoy</span>}
          </>, 30)}
      </div>

      {/* Milestones: one line with every deliverable that has a delivery date */}
      {marks.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', borderTop: '1px solid var(--jira-border, #DCDFE4)' }}>
          <div style={{ flex: `0 0 ${LABEL_WIDTH}px`, width: `${LABEL_WIDTH}px`, boxSizing: 'border-box', padding: '4px 8px 4px 0', color: 'var(--jira-subtle, #626F86)' }}>Hitos (entregables)</div>
          {grid(marks.map((m, i) => (
            <span key={`${m.date}-${i}`} title={`${m.label} · ${formatDay(m.date)}`}
              style={{ position: 'absolute', left: pos(m.ms + DAY_MS / 2), top: '50%', transform: 'translate(-50%, -50%) rotate(45deg)', width: '9px', height: '9px', background: '#6E5DC6', border: '1px solid #FFFFFF' }} />
          )), 24)}
        </div>
      )}

      {/* One bar per row (rows without dates get a dashed "Sin fechas" strip, v4.29.0) */}
      {dated.map(row => {
        const undated = !hasDates(row);
        const state = barState(row.runs, row.endMs, today, row.startMs);
        // A plan colour wins over the state colour; the state stays in the tooltip and a late bar
        // is outlined in red.
        const colors = row.color
          // v4.28.1: the whole bar carries the plan colour (55% opacity) and the executed share is
          // the same colour, solid. The names on the left stay in the normal text colour.
          ? { bar: `${row.color}8C`, fill: row.color, label: STATE_COLORS[state].label }
          : STATE_COLORS[state];
        const lateOutline = row.color && OUTLINES[state] ? outlineStyle(OUTLINES[state]) : {};
        const total = row.runs?.total || 0;
        const executed = (row.runs?.passed || 0) + (row.runs?.failed || 0) + (row.runs?.blocked || 0);
        const pct = total > 0 ? Math.round((executed / total) * 100) : 0;
        const tooltip = `${row.label}${row.sublabel ? ` — ${row.sublabel}` : ''}\n${formatDay(row.start)} → ${formatDay(row.end)}\n${colors.label}${total > 0 ? ` · ${executed} de ${total} ejecutados (${pct}%)` : ''}`;
        return (
          <div key={row.id} style={{ display: 'flex', alignItems: 'center', borderTop: '1px solid var(--jira-border, #DCDFE4)' }}>
            {/* border-box: the indent of a cycle row stays INSIDE the label column, so every row's
                chart starts at the same x and the month / "Hoy" lines line up (v4.28.0 fix). */}
            <div style={{ flex: `0 0 ${LABEL_WIDTH}px`, width: `${LABEL_WIDTH}px`, boxSizing: 'border-box', padding: `5px 8px 5px ${(Number(row.level) || 0) * 18}px`, minWidth: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
              {row.onToggle && (
                <button type="button" onClick={row.onToggle} aria-expanded={Boolean(row.open)} title={row.open ? `Ocultar ${row.toggleTitle || 'ciclos'}` : `Ver ${row.toggleTitle || 'ciclos'}`}
                  style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: 'var(--jira-subtle, #626F86)', width: '12px' }}>
                  {row.open ? '▾' : '▸'}
                </button>
              )}
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={row.sublabel || row.label}>
                {row.href
                  ? <button type="button" onClick={() => onOpen?.(row.href)} title="Abrir en Jira" style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: 'var(--jira-text, #172B4D)', fontWeight: row.level ? 400 : 700, fontSize: 'inherit', textAlign: 'left' }}>{row.label}</button>
                  : <strong style={{ color: 'var(--jira-text, #172B4D)' }}>{row.label}</strong>}
                {row.sublabel && <span style={{ color: 'var(--jira-subtle, #626F86)' }}> {row.sublabel}</span>}
              </span>
            </div>
            {grid(undated ? (
              <div title={`${row.label}: sin fechas de inicio y fin en Planeación`}
                style={{ position: 'absolute', left: 0, right: 0, top: '5px', bottom: '5px', border: `1px dashed ${row.color || '#8590A2'}`, borderRadius: '4px', display: 'flex', alignItems: 'center', paddingLeft: '8px', color: 'var(--jira-subtle, #626F86)', fontSize: '0.72rem', background: 'var(--jira-surface, #FFFFFF)' }}>
                Sin fechas en Planeación{total > 0 ? ` · ${executed} de ${total} ejecutados` : ''}
              </div>
            ) : (
              <div title={tooltip} style={{ position: 'absolute', left: pos(row.startMs), width: width(row.startMs, row.endMs), top: '5px', bottom: '5px', background: colors.bar, borderRadius: '4px', overflow: 'hidden', ...lateOutline }}>
                <div style={{ width: `${pct}%`, height: '100%', background: colors.fill }} />
              </div>
            ), 26)}
          </div>
        );
      })}

      {/* Legend */}
      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '8px', color: 'var(--jira-subtle, #626F86)' }}>
        {dated.some(row => row.color) && (
          <>
            <span>Cada plan y sus ciclos tienen su color.</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ width: '14px', height: '8px', borderRadius: '2px', ...outlineStyle(OUTLINES.late) }} />Atrasado (ya debió empezar o terminar)
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ width: '14px', height: '8px', borderRadius: '2px', ...outlineStyle(OUTLINES.progress) }} />A tiempo
            </span>
          </>
        )}
        {dated.some(row => !row.color) && Object.values(STATE_COLORS).map(c => (
          <span key={c.label} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '14px', height: '8px', borderRadius: '2px', background: c.fill }} />{c.label}
          </span>
        ))}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
          <span style={{ width: '8px', height: '8px', background: '#6E5DC6', transform: 'rotate(45deg)' }} />Hito
        </span>
        <span>La parte sólida de cada barra es lo ya ejecutado.</span>
      </div>

    </div>
  );
}
