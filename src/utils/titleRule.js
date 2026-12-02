/**
 * titleRule.js — the team's rule for TEST CASE TITLES (Test Pulse 6.2.0).
 *
 * A title says WHAT is tested, in one short line: "[Módulo] comportamiento + condición clave".
 * What exactly is validated (the list of fields, values, rules) goes in the body of the case
 * (steps, data table, expected result). Example:
 *   ✗ "OBLIGATORIOS: NOMBRE DEL CLIENTE, APELLIDO 1, TELEFONO Y CORREO"
 *   ✓ "[CRM Clienteling] Campos obligatorios del registro de cliente"
 *
 * The screen only WARNS (it never blocks: Jira's own limit is 255 characters). AREX must follow
 * it: its proposals are rejected until the title complies.
 *
 * No imports: the server (AREX validation) and the browser (re-exported from
 * static/hello-world/src/utils/titleRule.js) use this same file; tests/titleRule.test.js tests it.
 */
export const TITLE_MAX = 80;

/**
 * Advice about a title. Returns { ok, warnings: [text] } — ok is false when any rule is broken.
 *   - longer than TITLE_MAX characters;
 *   - written as a list of what is validated ("X: a, b, c y d" or several commas);
 *   - written all in capitals.
 */
export function titleAdvice(title) {
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  const warnings = [];
  if (!t) return { ok: true, warnings };
  if (t.length > TITLE_MAX) warnings.push(`Tiene ${t.length} caracteres; el título debe ser breve (máximo ${TITLE_MAX}).`);
  const commas = (t.match(/,/g) || []).length;
  // "OBLIGATORIOS: NOMBRE, APELLIDO…" — a colon followed by a list, or a long enumeration.
  const afterColon = t.includes(':') ? t.slice(t.indexOf(':') + 1) : '';
  if (commas >= 2 || (afterColon && /,|\by\b|\be\b/i.test(afterColon) && afterColon.split(/,|\by\b|\be\b/i).filter(x => x.trim()).length >= 3)) {
    warnings.push('Parece una lista de lo que se valida: deja en el título qué se prueba y pasa la lista a los pasos o a la tabla de datos.');
  }
  const letters = t.replace(/[^A-Za-zÁÉÍÓÚÑÜáéíóúñü]/g, '');
  const upper = letters.replace(/[^A-ZÁÉÍÓÚÑÜ]/g, '');
  if (letters.length >= 20 && upper.length / letters.length > 0.8) warnings.push('Está en mayúsculas: escríbelo en mayúsculas y minúsculas normales.');
  return { ok: warnings.length === 0, warnings };
}

/** Text for AREX (rules it must follow when it writes a case title). */
export const TITLE_RULE_FOR_AGENT = `Título del caso: una línea breve de máximo ${TITLE_MAX} caracteres con el formato "[Módulo] comportamiento + condición clave" (p. ej. "[CRM Clienteling] Campos obligatorios del registro de cliente"), en mayúsculas y minúsculas normales. NO pongas en el título la lista de lo que se valida (campos, valores, reglas): eso va en los pasos, la tabla de datos o el resultado esperado.`;
