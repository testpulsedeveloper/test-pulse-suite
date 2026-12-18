/** Default environment catalog and the upgrade of the old one. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { upgradeEnvCatalog, isOldDefaultCatalog, DEFAULT_EXECUTION_ENVIRONMENTS } from '../src/utils/envCatalog.js';

const OLD = [
  { id: 'env-qa', name: 'QA', description: 'x', components: [] },
  { id: 'env-uat', name: 'UAT', description: '' },
  { id: 'env-staging', name: 'Staging / Pre-Prod' },
  { id: 'env-int', name: 'Integración (SIT)' },
  { id: 'env-prod', name: 'Producción' }
];

test('the untouched old default becomes Sandbox, Dev, QA, PreProd, Prod', () => {
  assert.equal(isOldDefaultCatalog(OLD), true);
  assert.deepEqual(upgradeEnvCatalog(OLD).map(e => e.name), ['Sandbox', 'Dev', 'QA', 'PreProd', 'Prod']);
  assert.deepEqual(DEFAULT_EXECUTION_ENVIRONMENTS.map(e => e.name), ['Sandbox', 'Dev', 'QA', 'PreProd', 'Prod']);
});

test('an edited catalog is kept as it is', () => {
  const renamed = OLD.map((e, i) => (i === 1 ? { ...e, name: 'Certificación' } : e));
  assert.equal(upgradeEnvCatalog(renamed), renamed);
  const withComponents = OLD.map((e, i) => (i === 0 ? { ...e, components: ['OMS'] } : e));
  assert.equal(upgradeEnvCatalog(withComponents), withComponents);
  assert.equal(upgradeEnvCatalog(OLD.slice(0, 4)).length, 4);
  assert.equal(upgradeEnvCatalog(null), null);
});
