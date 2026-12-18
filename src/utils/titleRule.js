/**
 * titleRule.js — the team's rule for TEST CASE TITLES (Test Pulse 6.2.0).
 *
 * v8.7.0 — the team's naming standard (it replaces the "[Módulo] …" form of 6.2):
 *     POS-INVC-CANC Cancelar factura con pago mixto
 *     │   │    │    └ short name: what is tested, in normal case
 *     │   │    └ sub-functionality, 4 letters / digits
 *     │   └ main functionality, 4 letters / digits (INVC invoicing, TEND tender…)
 *     └ initiative, 3 letters (POS, BNR…)
 * It is REQUIRED for new titles and renamed cases everywhere in Test Pulse (new case, rename,
 * bulk upload, AREX) and checked again by the server. Existing cases keep their names until
 * someone renames them. The older advice still applies to the short name:
 * What exactly is validated (the list of fields, values, rules) goes in the body of the case
 * (steps, data table, expected result). Example:
 *   ✗ "OBLIGATORIOS: NOMBRE DEL CLIENTE, APELLIDO 1, TELEFONO Y CORREO"
 *   ✓ "[CRM Clienteling] Campos obligatorios del registro de cliente"
 *
 *
 * No imports: the server (AREX validation) and the browser (re-exported from
 * static/hello-world/src/utils/titleRule.js) use this same file; tests/titleRule.test.js tests it.
 */
export const TITLE_MAX = 90;
export const TITLE_EXAMPLE = 'POS-INVC-CANC Cancelar factura con pago mixto';
/** Three codes and a short name: "POS-INVC-CANC Nombre corto". */
const FORMAT_RX = /^([A-Z]{3})-([A-Z0-9]{4})-([A-Z0-9]{4}) ([0-9A-Za-zÁÉÍÓÚÑÜáéíóúñü¿¡"«].*)$/;
export const TITLE_FORMAT_TEXT = `INICIATIVA (3 letras)-FUNCIONALIDAD (4)-SUBFUNCIONALIDAD (4) y el nombre corto, p. ej. «${TITLE_EXAMPLE}»`;

/** Parts of a title in the standard, or null. */
export function titleParts(title) {
  const m = String(title || '').replace(/\s+/g, ' ').trim().match(FORMAT_RX);
  return m ? { initiative: m[1], feature: m[2], sub: m[3], name: m[4] } : null;
}

/**
 * Advice about a title. Returns { ok, warnings: [text] } — ok is false when any rule is broken:
 *   - not in the format "XXX-XXXX-XXXX Nombre corto" (codes in capitals);
 *   - longer than TITLE_MAX characters;
 *   - the short name is a list of what is validated, or all in capitals.
 * An empty title is "ok" here: the forms already require one.
 */
export function titleAdvice(title) {
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  const warnings = [];
  if (!t) return { ok: true, warnings };
  const parts = titleParts(t);
  if (!parts) warnings.push(`No sigue el estándar de nombres: ${TITLE_FORMAT_TEXT}.`);
  if (t.length > TITLE_MAX) warnings.push(`Tiene ${t.length} caracteres; el título debe ser breve (máximo ${TITLE_MAX}).`);
  const name = parts ? parts.name : t;
  const commas = (name.match(/,/g) || []).length;
  // "OBLIGATORIOS: NOMBRE, APELLIDO…" — a colon followed by a list, or a long enumeration.
  const afterColon = name.includes(':') ? name.slice(name.indexOf(':') + 1) : '';
  if (commas >= 2 || (afterColon && /,|\by\b|\be\b/i.test(afterColon) && afterColon.split(/,|\by\b|\be\b/i).filter(x => x.trim()).length >= 3)) {
    warnings.push('El nombre corto parece una lista de lo que se valida: deja en el título qué se prueba y pasa la lista a los pasos o a la tabla de datos.');
  }
  const letters = name.replace(/[^A-Za-zÁÉÍÓÚÑÜáéíóúñü]/g, '');
  const upper = letters.replace(/[^A-ZÁÉÍÓÚÑÜ]/g, '');
  if (letters.length >= 20 && upper.length / letters.length > 0.8) warnings.push('El nombre corto está en mayúsculas: escríbelo en mayúsculas y minúsculas normales.');
  return { ok: warnings.length === 0, warnings };
}

/** Must this title follow the standard? Only a NEW title: a case keeps its old name until renamed. */
export const titleMustComply = (title, previous = null) => {
  const norm = (v) => String(v || '').replace(/\s+/g, ' ').trim();
  return Boolean(norm(title)) && norm(title) !== norm(previous);
};

/** Text for AREX (rules it must follow when it writes a case title). */
export const TITLE_RULE_FOR_AGENT = `Título del caso (obligatorio): "INI-FUNC-SUBF Nombre corto", p. ej. "${TITLE_EXAMPLE}". INI = clave de 3 letras de la iniciativa (p. ej. POS, BNR); FUNC = funcionalidad principal en 4 letras o dígitos (p. ej. INVC de invoicing, TEND de tender); SUBF = subfuncionalidad en 4 letras o dígitos; todo en mayúsculas, separados por guiones, y un espacio antes del nombre corto. Propón los códigos a partir de la iniciativa, la épica y la historia, y USA LOS MISMOS CÓDIGOS que ya tengan los casos de la misma historia o épica (y entre los casos de una misma propuesta) para que no haya dos códigos para lo mismo. El nombre corto dice qué se prueba, en mayúsculas y minúsculas normales; el título completo mide máximo ${TITLE_MAX} caracteres. NO pongas en el título la lista de lo que se valida (campos, valores, reglas): eso va en los pasos, la tabla de datos o el resultado esperado.`;
