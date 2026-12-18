/**
 * reportVerdict.js — texts of "Evaluación de Calidad & Próximos Pasos" and "Estabilidad & Cierre"
 * in the executive report (v8.15.0).
 *
 * The cycle is the phase (pre-ciclo, SIT, QA, UAT…). A position about RELEASING only makes sense
 * once UAT is under way, so it is given only when the report covers a cycle whose name includes
 * "UAT" and that cycle has at least one executed case (a UAT cycle that is merely planned does
 * not count). Before that the texts describe progress and defects, and never mention a release.
 */
import { normalizeUiStatus } from './constants.js';

// "UAT", "UAT 2", "UAT2", "E2E_UAT_1"; not words that merely contain the letters ("Ecuatorial").
const UAT_RX = /(^|[^a-z0-9])uat(?![a-z])/i;
const EXECUTED = new Set(['Passed', 'Failed', 'Blocked']);

/** True when some cycle in scope is a UAT cycle that already has executed cases. */
export function hasUatUnderWay(cycles) {
  return (Array.isArray(cycles) ? cycles : []).some((c) => UAT_RX.test(String(c?.summary || c?.name || '')) &&
    (Array.isArray(c?.execution) ? c.execution : []).some((ex) => EXECUTED.has(normalizeUiStatus(ex?.status))));
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * @param {object} p { uat, successRate, evaluated, total, failed, notRun, openBugs, openBlockers }
 * @returns {{ verdict: string, closing: string, finalStep: string }} HTML fragments (numbers only, no user text)
 */
export function reportVerdict({ uat, successRate, evaluated, total, failed, notRun, openBugs, openBlockers }) {
  const rate = Number(successRate) || 0;
  const blockers = `<strong>${plural(openBlockers, 'defecto bloqueante abierto', 'defectos bloqueantes abiertos')}</strong>`;
  const bugs = plural(openBugs, 'defecto abierto', 'defectos abiertos');
  const pending = plural(notRun, 'caso por ejecutar', 'casos por ejecutar');
  const finalStep = notRun > 0
    ? `Completar la ejecución de los <strong>${notRun}</strong> casos pendientes para alcanzar la cobertura total.`
    : (uat ? 'Cierre formal y firma del ciclo de pruebas tras verificación de criterios de aceptación.' : 'Cerrar el ciclo de pruebas.');

  if (!uat) {
    // Before UAT: facts only, no position about the release.
    const defects = openBugs === 0 ? 'Sin defectos abiertos.'
      : `Hay <strong>${bugs}</strong>${openBlockers > 0 ? `, de ellos ${plural(openBlockers, 'bloqueante', 'bloqueantes')}` : ', ninguno bloqueante'}.`;
    return {
      verdict: `Se han ejecutado <strong>${evaluated} de ${total}</strong> casos, con una tasa de éxito del <strong>${successRate}%</strong>. ${defects}`,
      closing: openBlockers > 0 ? `• ⛔ ${blockers}.` : (openBugs === 0 ? '• 🟢 Sin defectos abiertos.' : `• ⚠️ ${bugs} en seguimiento.`),
      finalStep
    };
  }

  let verdict;
  if (openBlockers > 0) {
    verdict = `🔴 <strong>No recomendable liberar:</strong> hay ${blockers}. La tasa de éxito actual es del ${successRate}%.`;
  } else if (rate >= 90 && openBugs === 0) {
    // All green is only "ready" when nothing is left to execute.
    verdict = notRun > 0
      ? `🟡 <strong>Favorable hasta ahora:</strong> tasa de éxito del ${successRate}% y sin defectos abiertos; faltan ${pending}.`
      : `🟢 <strong>Favorable para liberar:</strong> todos los casos ejecutados, tasa de éxito del ${successRate}% y sin defectos abiertos.`;
  } else if (rate >= 75) {
    verdict = `🟡 <strong>Con observaciones:</strong> tasa de éxito del ${successRate}%, con ${bugs} por atender antes de liberar.`;
  } else {
    verdict = `🔴 <strong>No recomendable liberar:</strong> tasa de éxito del ${successRate}%, con ${bugs} y ${plural(failed, 'caso fallido', 'casos fallidos')}.`;
  }
  const closing = openBlockers > 0 ? `• ⛔ ${blockers} impiden la liberación.`
    : (openBugs === 0 ? '• 🟢 Sin defectos abiertos que impidan la liberación.' : '• ⚠️ Requiere seguimiento de defectos antes de liberar.');
  return { verdict, closing: openBlockers === 1 ? closing.replace('impiden', 'impide') : closing, finalStep };
}
