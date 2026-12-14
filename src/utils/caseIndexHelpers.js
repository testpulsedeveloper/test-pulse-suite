/**
 * caseIndexHelpers.js — pure helpers of the case index (Test Pulse 7.0.0).
 *
 * The case index keeps a copy of each project's test cases in Forge SQL (table `test_cases`)
 * so the repository screens read from SQL instead of searching Jira, which costs 1 point per
 * case returned. Jira stays the source of truth: every row can be dropped and rebuilt from Jira.
 *
 * Everything in this file is pure (no SQL, no Jira) so it can be unit-tested. The database
 * access lives in src/sql/caseIndex.js and the orchestration in src/index.js.
 */
import { createHash } from 'node:crypto';

// Prefix of the page tokens handed out by the index, so they are never confused with Jira's.
export const SQL_TOKEN_PREFIX = 'sql:';
// One INSERT stays well under the 1 MiB request limit of Forge SQL.
export const MAX_UPSERT_BYTES = 600_000;

/** 'YYYY-MM-DD HH:MM:SS.mmm' in UTC, the format a DATETIME(3) column accepts. */
export function toSqlDateTime(value) {
  const ms = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
}

/** Inverse of toSqlDateTime: a DATETIME(3) value (string or Date) to milliseconds (UTC). */
export function fromSqlDateTime(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== 'string' || !value) return NaN;
  return Date.parse(`${value.trim().replace(' ', 'T')}Z`);
}

/**
 * Fingerprint of the Jira field list a case list was read with. If the project configuration
 * changes the fields asked for, the fingerprint changes and the index is not used until rebuilt.
 */
export function fieldsSignature(fields) {
  const list = [...new Set((Array.isArray(fields) ? fields : []).map(String))].sort();
  return createHash('sha1').update(list.join(',')).digest('hex').slice(0, 16);
}

/** Page token of the index: position of the last case returned (creation time + id). */
export function encodeCursor(createdMs, issueId) {
  const json = JSON.stringify({ c: createdMs, i: String(issueId) });
  return SQL_TOKEN_PREFIX + Buffer.from(json, 'utf8').toString('base64url');
}

/** Returns `{ createdMs, issueId }`, or null when the token is not an index token or is damaged. */
export function decodeCursor(token) {
  if (typeof token !== 'string' || !token.startsWith(SQL_TOKEN_PREFIX)) return null;
  try {
    const data = JSON.parse(Buffer.from(token.slice(SQL_TOKEN_PREFIX.length), 'base64url').toString('utf8'));
    if (!Number.isFinite(data?.c) || typeof data?.i !== 'string' || !data.i) return null;
    return { createdMs: data.c, issueId: data.i };
  } catch (_) {
    return null;
  }
}

/** True when a page token comes from the index (a Jira token must keep going to Jira). */
export const isIndexToken = (token) => typeof token === 'string' && token.startsWith(SQL_TOKEN_PREFIX);

/**
 * A case exactly as getTestCases sends it to the browser → a `test_cases` row.
 * `issue` is the raw Jira issue (for its type and update time), `caseObj` the compacted case.
 */
export function caseToRow(caseObj, issue, projectId, signature, nowMs = Date.now()) {
  const createdMs = Date.parse(caseObj.created || issue?.fields?.created || '');
  const updatedMs = Date.parse(issue?.fields?.updated || '') || createdMs || nowMs;
  return {
    issue_id: String(caseObj.id),
    issue_key: String(caseObj.key || ''),
    project_id: String(projectId),
    issue_type: String(issue?.fields?.issuetype?.name || caseObj.rawFields?.issuetype?.name || ''),
    summary: String(caseObj.summary || '').slice(0, 512),
    status: caseObj.status ? String(caseObj.status).slice(0, 80) : null,
    folder_id: caseObj.folderId ? String(caseObj.folderId).slice(0, 64) : null,
    // The original `created` text is kept so the browser gets the very same string as from Jira.
    raw_fields: JSON.stringify({ r: caseObj.rawFields || {}, c: caseObj.created || '' }),
    fields_signature: signature,
    created_at: toSqlDateTime(Number.isFinite(createdMs) ? createdMs : nowMs),
    jira_updated_at: toSqlDateTime(updatedMs),
    indexed_at: toSqlDateTime(nowMs)
  };
}

/** A `test_cases` row → the case shape getTestCases has always returned. */
export function rowToCase(row) {
  let stored = row?.raw_fields;
  if (typeof stored === 'string') {
    try { stored = JSON.parse(stored); } catch (_) { stored = {}; }
  }
  const createdText = stored?.c || (() => {
    const ms = fromSqlDateTime(row?.created_at);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
  })();
  return {
    id: String(row.issue_id),
    key: String(row.issue_key || ''),
    summary: row.summary || '',
    status: row.status || '',
    created: createdText,
    folderId: row.folder_id || null,
    rawFields: stored?.r || {}
  };
}

const UPSERT_COLUMNS = ['issue_id', 'issue_key', 'project_id', 'issue_type', 'summary', 'status', 'folder_id',
  'raw_fields', 'fields_signature', 'created_at', 'jira_updated_at', 'indexed_at'];

/**
 * One multi-row INSERT … ON DUPLICATE KEY UPDATE.
 *  - Normal sync: a row only moves forward (an answer older than the stored one is ignored), and
 *    the folder is not touched, because folders change through Test Pulse (write-through).
 *  - `rebuild`: everything is overwritten with what Jira has now, folders included, and a row that
 *    was marked deleted comes back if Jira still has it.
 */
export function buildUpsertStatement(rows, { rebuild = false } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const placeholders = rows.map(() => `(${UPSERT_COLUMNS.map(() => '?').join(', ')})`).join(', ');
  const params = rows.flatMap((row) => UPSERT_COLUMNS.map((col) => (row[col] === undefined ? null : row[col])));
  const newer = 'VALUES(jira_updated_at) >= jira_updated_at';
  const set = (col) => (rebuild ? `${col} = VALUES(${col})` : `${col} = IF(${newer}, VALUES(${col}), ${col})`);
  const updates = ['issue_key', 'issue_type', 'summary', 'status', 'raw_fields', 'fields_signature', 'created_at']
    .map(set);
  if (rebuild) updates.push('folder_id = VALUES(folder_id)', 'deleted_at = NULL');
  // Jira still returns it, so it exists: a row marked deleted (e.g. a restored issue) comes back.
  else updates.push(`deleted_at = IF(${newer}, NULL, deleted_at)`);
  // jira_updated_at goes LAST: the IF() conditions above must still see the stored value.
  updates.push('indexed_at = VALUES(indexed_at)',
    rebuild ? 'jira_updated_at = VALUES(jira_updated_at)' : `jira_updated_at = GREATEST(jira_updated_at, VALUES(jira_updated_at))`);
  const query = `INSERT INTO test_cases (${UPSERT_COLUMNS.join(', ')}) VALUES ${placeholders} ON DUPLICATE KEY UPDATE ${updates.join(', ')}`;
  return { query, params };
}

/** Splits rows so each INSERT stays under `maxBytes` of data. */
export function chunkRowsByBytes(rows, maxBytes = MAX_UPSERT_BYTES) {
  const chunks = [];
  let current = [];
  let size = 0;
  for (const row of rows || []) {
    const rowSize = JSON.stringify(row).length;
    if (current.length > 0 && size + rowSize > maxBytes) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(row);
    size += rowSize;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Minutes to look back in the "what changed since the last sync" search. JQL `updated` works in
 * whole minutes, so the window starts two minutes before the last sync to never miss a change.
 */
export function syncWindowMinutes(lastSyncMs, nowMs = Date.now()) {
  if (!Number.isFinite(lastSyncMs) || lastSyncMs <= 0) return null;
  return Math.max(2, Math.ceil((nowMs - lastSyncMs) / 60_000) + 2);
}

/** Can a project's repository be read from the index right now? */
export function canReadFromIndex(state, signature) {
  // v7.8.0: the index is on for every project. There is no per-project read switch any more
  // (read_enabled is ignored): a READY index whose fields match is always served, and any doubt
  // or SQL error still falls back to Jira in the caller.
  return Boolean(state) && state.status === 'ready' &&
    Boolean(signature) && state.fields_signature === signature;
}
