/**
 * bugTranslation.js — v8.26.0: the English translation of a bug, made by AREX (Rovo).
 *
 * The translation is stored on the bug itself as a Jira issue property (`testpulse-translation`),
 * so it travels with the bug and needs no app database. It remembers a short fingerprint of the
 * Spanish text it was made from: when someone edits the bug's title or description afterwards,
 * the old translation no longer matches and the panel offers to translate again instead of
 * showing an English text that says something else.
 *
 * Pure functions only (no Forge calls), shared by the Rovo action and the bug panel resolver,
 * and covered by tests/bugTranslation.test.js.
 */

export const TRANSLATION_PROP = 'testpulse-translation';

// Limits of what AREX may save (Jira properties allow 32 KB; this leaves room for the JSON).
export const MAX_SUMMARY = 400;
export const MAX_DESCRIPTION = 12000;

/**
 * Fingerprint of the Spanish source (title + description). FNV-1a 32-bit over the JSON of both:
 * it is NOT security, only "did the text change?". The description may be Jira ADF (an object)
 * or plain text; both are turned into a stable string.
 */
export function translationSourceHash(summary, description) {
  const text = JSON.stringify([String(summary || ''), description == null ? '' : description]);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Checks and cleans what AREX wants to save. Returns { ok, errors, value } where value is the
 * property to store (without the fingerprint, which the caller adds from the live bug).
 */
export function validateTranslation({ summary, description }) {
  const errors = [];
  const s = String(summary || '').trim();
  const d = String(description || '').trim();
  if (!s) errors.push('summary: falta el título traducido al inglés.');
  if (s.length > MAX_SUMMARY) errors.push(`summary: máximo ${MAX_SUMMARY} caracteres.`);
  if (d.length > MAX_DESCRIPTION) errors.push(`description: máximo ${MAX_DESCRIPTION} caracteres; resume las partes repetidas.`);
  return { ok: errors.length === 0, errors, value: { lang: 'en', summary: s, description: d } };
}

/**
 * The translation to show for a bug, or null when there is none or it was made from a text
 * that has changed since.
 */
export function currentTranslation(prop, summary, description) {
  if (!prop || typeof prop !== 'object' || !prop.summary) return null;
  if (prop.sourceHash !== translationSourceHash(summary, description)) return null;
  return { lang: prop.lang || 'en', summary: String(prop.summary), description: String(prop.description || ''), createdAt: prop.createdAt || null };
}
