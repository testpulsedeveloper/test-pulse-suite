/**
 * cycleEnvironment.js — environment(s) of the cycles in a report's scope (v8.11.2).
 *
 * The environment of a cycle is chosen in Planeación › Calendario y metas › 2 · Ciclo and saved
 * in the cycle's schedule (`schedule.environment`; the loader also copies it to `environment`).
 * The executive report used to print a fixed "QA"; it now names the environments of the cycles
 * it covers, in the order they first appear, without repeats.
 */

/** Environment of one cycle, or '' when none was saved. */
export function cycleEnvironment(cycle) {
  return String(cycle?.schedule?.environment || cycle?.environment || '').trim();
}

/**
 * Text for the report header: "UAT", "QA, UAT", "QA, UAT, SIT y 2 más", or "Sin definir" when no
 * cycle in scope has an environment saved.
 */
export function scopeEnvironmentText(cycles, max = 3) {
  const names = [];
  (Array.isArray(cycles) ? cycles : []).forEach((c) => {
    const env = cycleEnvironment(c);
    if (env && !names.includes(env)) names.push(env);
  });
  if (!names.length) return 'Sin definir';
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown} y ${names.length - max} más` : shown;
}
