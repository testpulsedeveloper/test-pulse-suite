/**
 * envCatalog.js — default catalog of execution environments (v8.12.0).
 *
 * An environment is WHERE a cycle runs: Sandbox, Dev, QA, PreProd or Prod. The cycle itself is
 * the phase (pre-ciclo, SIT, UAT…), so phases are not environments. Until v8.11 the default
 * catalog mixed both (QA, UAT, Staging / Pre-Prod, Integración (SIT), Producción).
 *
 * `upgradeEnvCatalog` swaps a catalog that is still exactly that OLD default (same five names,
 * no components configured) for the new one. A catalog an admin edited is returned unchanged.
 * Cycles keep the environment name they saved; the planning form still shows it until changed.
 */
export const DEFAULT_EXECUTION_ENVIRONMENTS = [
  { id: 'env-sandbox', name: 'Sandbox', description: 'Ambiente aislado para pruebas exploratorias y pre-ciclos' },
  { id: 'env-dev', name: 'Dev', description: 'Ambiente de desarrollo' },
  { id: 'env-qa', name: 'QA', description: 'Ambiente de aseguramiento de calidad' },
  { id: 'env-preprod', name: 'PreProd', description: 'Ambiente pre-productivo / homologación' },
  { id: 'env-prod', name: 'Prod', description: 'Ambiente productivo (smoke / sanity post-release)' }
];

const OLD_DEFAULT_NAMES = ['qa', 'uat', 'staging / pre-prod', 'integración (sit)', 'producción'];

/** True when the list is the untouched pre-v8.12 default. */
export function isOldDefaultCatalog(list) {
  if (!Array.isArray(list) || list.length !== OLD_DEFAULT_NAMES.length) return false;
  const names = list.map(e => String(typeof e === 'string' ? e : e?.name || '').trim().toLowerCase()).sort();
  const hasComponents = list.some(e => e && typeof e === 'object' && Array.isArray(e.components) && e.components.length > 0);
  return !hasComponents && names.join('|') === [...OLD_DEFAULT_NAMES].sort().join('|');
}

/** The new default instead of an untouched old default; any other list as it is. */
export function upgradeEnvCatalog(list) {
  return isOldDefaultCatalog(list) ? DEFAULT_EXECUTION_ENVIRONMENTS.map(e => ({ ...e, components: [] })) : list;
}
