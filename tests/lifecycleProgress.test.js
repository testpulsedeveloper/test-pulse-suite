/**
 * Tests for static/hello-world/src/utils/lifecycleProgress.js (v8.0.5): Inicio and Ciclo de vida
 * share one copy, the person sees their own changes at once and the age of the data is shown.
 * All data is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPayload, plansPayload, noteLocalChange, clearLocalChanges, applyLocalChanges,
  ageLabel, oldestReadAt, needsReload, PROGRESS_MAX_AGE_MS
} from '../static/hello-world/src/utils/lifecycleProgress.js';
import { LIFECYCLE_MAX_AGE_MS } from '../src/utils/lifecycleSharedCache.js';

const T0 = Date.parse('2026-01-15T16:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const figures = (readAt = iso(T0)) => ({
  readAt, stories: 3, storiesWithCases: 1, cases: 2,
  epics: [{ key: 'DEMO-1', cases: 2, storiesWithCases: 1, storyList: [
    { key: 'DEMO-2', cases: 2, draft: false }, { key: 'DEMO-3', cases: 0, draft: true, ae: '' }] }],
  looseStories: [{ key: 'DEMO-9', cases: 0, storiesWithCases: 0 }]
});

test('browser and server agree on how old the copy can be', () => {
  assert.equal(PROGRESS_MAX_AGE_MS, LIFECYCLE_MAX_AGE_MS);
});

test('the questions only differ by `fresh`', () => {
  const ini = { epicKeys: ['DEMO-1'], planKeys: ['DEMO-50'] };
  assert.deepEqual(buildPayload('1', ini), { projectId: '1', epicKeys: ['DEMO-1'], storyKeys: [], planKeys: [] });
  assert.deepEqual(plansPayload('1', ini, true), { projectId: '1', epicKeys: [], planKeys: ['DEMO-50'], fresh: true });
});

test('accepted cases appear at once in the story, its epic and the totals, only once', () => {
  clearLocalChanges();
  const original = figures();
  applyLocalChanges(original); // shown on screen
  noteLocalChange('demo-3', { addedCases: 4 }, T0 + 60_000);
  const out = applyLocalChanges(original);
  assert.equal(out.epics[0].storyList[1].cases, 4);
  assert.equal(out.epics[0].cases, 6);
  assert.equal(out.epics[0].storiesWithCases, 2);
  assert.equal(out.cases, 6);
  assert.equal(out.storiesWithCases, 2);
  assert.deepEqual(original, figures(), 'the cached answer is not modified');
  assert.equal(applyLocalChanges(original).cases, 6, 'applying it again gives the same');
  // A second batch for the same story adds up.
  noteLocalChange('DEMO-3', { addedCases: 2 }, T0 + 90_000);
  assert.equal(applyLocalChanges(original).epics[0].storyList[1].cases, 6);
});

test('cases that Jira already counts are not counted again', () => {
  clearLocalChanges();
  applyLocalChanges(figures());
  noteLocalChange('DEMO-3', { addedCases: 4 }, T0);
  const fresh = figures(iso(T0 + 30_000));
  fresh.epics[0].storyList[1].cases = 4;
  fresh.epics[0].cases = 6; fresh.cases = 6;
  assert.equal(applyLocalChanges(fresh).cases, 6);
});

test('a story without an epic is covered too; cases of UAT or Dev are not QA coverage', () => {
  clearLocalChanges();
  applyLocalChanges(figures());
  noteLocalChange('DEMO-9', { addedCases: 1 }, T0);
  const qa = applyLocalChanges(figures());
  assert.equal(qa.looseStories[0].cases, 1);
  assert.equal(qa.looseStories[0].storiesWithCases, 1);
  assert.equal(qa.storiesWithCases, 2);
  clearLocalChanges();
  applyLocalChanges(figures());
  noteLocalChange('DEMO-9', { addedCases: 1 }, T0);
  assert.equal(applyLocalChanges(figures(), 'uat').cases, 2);
});

test('refinement and static review are shown until Jira is read after the change', () => {
  clearLocalChanges();
  noteLocalChange('DEMO-3', { draft: false }, T0 + 60_000);
  noteLocalChange('DEMO-3', { ae: 'Apta' }, T0 + 60_000);
  const story = applyLocalChanges(figures()).epics[0].storyList[1];
  assert.equal(story.draft, false);
  assert.equal(story.ae, 'Apta');
  // Read well after the change: Jira decides (somebody may have marked it as a draft again).
  assert.equal(applyLocalChanges(figures(iso(T0 + 10 * 60_000))).epics[0].storyList[1].draft, true);
});

test('empty answers are safe', () => {
  assert.equal(applyLocalChanges(null), null);
  assert.deepEqual(applyLocalChanges({}).epics, []);
});

test('age of the data', () => {
  assert.equal(ageLabel(0, T0), '');
  assert.equal(ageLabel(T0, T0 + 20_000), 'Datos de hace un momento');
  assert.equal(ageLabel(T0, T0 + 6.5 * 60_000), 'Datos de hace 6 min');
  assert.equal(ageLabel(T0, T0 + 125 * 60_000), 'Datos de hace 2 h');
  assert.equal(oldestReadAt(iso(T0), undefined, iso(T0 - 5)), T0 - 5);
  assert.equal(oldestReadAt(undefined), 0);
});

test('reload when the tab is shown: only after a change, and again once an old copy expires', () => {
  assert.equal(needsReload({ changedAt: 0, loadedAt: T0, readAt: T0 }, T0 + 1e9), false);
  assert.equal(needsReload({ changedAt: T0 + 1, loadedAt: T0, readAt: T0 }, T0 + 2), true);
  // It loaded after the change, but got a copy read before it.
  const t = { changedAt: T0 + 60_000, loadedAt: T0 + 61_000, readAt: T0 };
  assert.equal(needsReload(t, T0 + 5 * 60_000), false);
  assert.equal(needsReload(t, T0 + 10 * 60_000), true);
  assert.equal(needsReload({ ...t, readAt: T0 + 60_500 }, T0 + 1e9), false);
});
