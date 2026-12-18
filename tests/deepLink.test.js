/** Shareable links to a defect inside Test Pulse. Made-up ids only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { bugLinkPath, parseDeepLink, appBaseUrl, bugShareUrl } from '../static/hello-world/src/utils/deepLink.js';

const APP = '11111111-2222-4333-8444-555555555555';
const ENV = '66666666-7777-4888-9999-000000000000';
const ctx = { siteUrl: 'https://ejemplo.atlassian.net/', extension: { location: `https://ejemplo.atlassian.net/jira/software/projects/CUQ/apps/${APP}/${ENV}/algo?x=1` } };

test('path is built and read back; bad keys are refused', () => {
  assert.equal(bugLinkPath('cuq', 'cuq-12'), '/proyecto/CUQ/defecto/CUQ-12');
  assert.deepEqual(parseDeepLink('/proyecto/CUQ/defecto/CUQ-12'), { projectKey: 'CUQ', bugKey: 'CUQ-12' });
  assert.deepEqual(parseDeepLink('/proyecto/cuq/defecto/qa-7/'), { projectKey: 'CUQ', bugKey: 'QA-7' }); // bug of another project is fine
  assert.equal(bugLinkPath('CUQ', 'no es clave'), null);
  assert.equal(parseDeepLink('/'), null);
  assert.equal(parseDeepLink('/proyecto/CUQ/defecto/<script>'), null);
  assert.equal(parseDeepLink('/proyecto/CUQ/defecto/CUQ-1/extra'), null);
});

test('share URL always points at the global page, built from the context', () => {
  assert.equal(appBaseUrl(ctx), `https://ejemplo.atlassian.net/jira/apps/${APP}/${ENV}`);
  assert.equal(bugShareUrl(ctx, 'CUQ', 'CUQ-12'), `https://ejemplo.atlassian.net/jira/apps/${APP}/${ENV}/proyecto/CUQ/defecto/CUQ-12`);
  // Global page location, and the localId fallback.
  assert.equal(appBaseUrl({ siteUrl: 'https://ejemplo.atlassian.net', extension: { location: `https://ejemplo.atlassian.net/jira/apps/${APP}/${ENV}` } }), `https://ejemplo.atlassian.net/jira/apps/${APP}/${ENV}`);
  assert.equal(appBaseUrl({ siteUrl: 'https://ejemplo.atlassian.net', localId: `ari:cloud:ecosystem::extension/${APP}/${ENV}/static/x` }), `https://ejemplo.atlassian.net/jira/apps/${APP}/${ENV}`);
  assert.equal(appBaseUrl({ siteUrl: 'https://ejemplo.atlassian.net' }), null); // no ids: no link
  assert.equal(appBaseUrl({ ...ctx, siteUrl: 'javascript:alert(1)' }), null);
});
