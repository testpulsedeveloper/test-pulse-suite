/**
 * timelineRules.js — rules of the Lifecycle timeline (drawn by components/LifecycleTimeline5.jsx).
 * Kept apart from the component so they can be tested without rendering anything.
 */

/** Today at 00:00 UTC, so "today" and the dates of the bars are compared on the same scale. */
const todayMs = () => {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
};

/**
 * State of a bar from its executions and its dates: 'done', 'late', 'progress' or 'pending'.
 * @param {{ total?: number, passed?: number, failed?: number, blocked?: number }} runs
 * @param {number|null} endMs   end date in milliseconds
 * @param {number} [today]      today in milliseconds
 * @param {number|null} [startMs] start date in milliseconds
 */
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
 * Colours given to the Test Plans of a timeline, in order (v4.28.0). Chosen to be told apart
 * from each other and readable on white; after the last one the list starts again.
 */
const PLAN_COLORS = ['#0C66E4', '#6E5DC6', '#1F845A', '#B65C02', '#AE4787', '#227D9B', '#5B7F24', '#943D73'];
export const planColor = (index) => PLAN_COLORS[index % PLAN_COLORS.length];
