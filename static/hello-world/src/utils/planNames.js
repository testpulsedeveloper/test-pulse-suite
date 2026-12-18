/**
 * planNames.js — "Plan(es)" text of the executive report (v8.14.0).
 *
 * Names the plans of the report while they fit in the header cell. When they do not all fit, it
 * names the ones that do and counts the rest: "Plan A, Plan B y 3 más".
 * With no plan selected the report covers the whole project: the names are listed only when ALL
 * of them fit; otherwise it says "Todos los planes".
 */
export function planNamesText(plans, selectedIds = [], maxChars = 90) {
  const ids = (selectedIds || []).map(String);
  const nameOf = (p) => String(p?.summary || p?.key || '').trim();
  const list = Array.isArray(plans) ? plans : [];
  const names = (ids.length ? list.filter((p) => ids.includes(String(p.id))) : list).map(nameOf).filter(Boolean);
  const total = ids.length || names.length;
  const all = names.join(', ');
  // Every plan is known and fits. A single plan is always named in full.
  if (names.length && names.length === total && (total === 1 || all.length <= maxChars)) return all;
  if (!ids.length) return 'Todos los planes';
  if (!names.length) return total === 1 ? 'Plan seleccionado' : `${total} planes seleccionados`;
  // At least the first name is shown, then as many as fit.
  const shown = [names[0]];
  for (const n of names.slice(1)) {
    if ([...shown, n].join(', ').length > maxChars) break;
    shown.push(n);
  }
  const rest = total - shown.length;
  return rest > 0 ? `${shown.join(', ')} y ${rest} más` : shown.join(', ');
}
