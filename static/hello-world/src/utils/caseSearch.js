/**
 * caseSearch.js — search of test cases by name or key (v7.1.0).
 *
 * Rule: every word typed must appear somewhere in the case (key, run key or name), in any order,
 * ignoring upper/lower case and accents. So "venta oms" finds "Venta en OMS con tarjeta" and
 * "OMS: validar venta", and "valida pago" finds "Validación de pago".
 */

/** Lower case without accents: "Validación" → "validacion". */
export function normalizeSearchText(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();
}

/** Words of a query, normalized (empty list when nothing was typed). */
export function searchTerms(query) {
  return normalizeSearchText(query).split(/\s+/).filter(Boolean);
}

/**
 * Does a case (or a cycle execution entry) match the query?
 *
 * @param {Object} item - Case or execution: `key`, `testCaseKey`, `testRunKey`, `summary`.
 * @param {string|string[]} query - Text typed, or the terms from `searchTerms`.
 * @param {Function} [findTc] - Looks up the repository case, to get the name when the execution lacks it.
 * @returns {boolean}
 */
export function matchesCaseSearch(item, query, findTc) {
  const terms = Array.isArray(query) ? query : searchTerms(query);
  if (terms.length === 0) return true;
  const tc = typeof findTc === 'function' ? (findTc(item?.testCaseKey || item?.key) || findTc(item?.id)) : null;
  const haystack = normalizeSearchText([
    item?.key, item?.testCaseKey, item?.testRunKey, item?.summary, tc?.key, tc?.summary
  ].filter(Boolean).join(' '));
  return terms.every((t) => haystack.includes(t));
}
