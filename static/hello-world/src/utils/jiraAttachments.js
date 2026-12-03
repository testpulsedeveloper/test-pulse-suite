/**
 * jiraAttachments.js — attach a file from the browser to a Jira issue (Test Pulse 6.3.7).
 *
 * Until 6.3.6 every file went to the server as base64 inside a resolver call (uploadAttachment).
 * Base64 makes a file ~33 % bigger and a resolver call has a payload size limit, so documents of
 * a few MB were rejected IN THE BROWSER, before reaching the server, and the bug was created
 * without them. Now the file is sent straight from the browser to Jira's attachments endpoint
 * (multipart, as the user: Jira checks "Create attachments"), which has no such limit. The old
 * resolver path stays as a fallback for small files only.
 *
 * Returns Jira's array of created attachments ([{ id, filename, content, mimeType, … }]).
 * Throws an Error with a readable message when the file could not be attached.
 */
import { requestJira } from '@forge/bridge';
import { invoke } from './queryClient';

// Above this size the resolver fallback cannot carry the file (base64 + payload limit).
const FALLBACK_MAX_BYTES = 3 * 1024 * 1024;

const readAsDataUrl = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('No se pudo leer el archivo.'));
  r.readAsDataURL(file);
});

export async function uploadFileToIssue(issueKeyOrId, file) {
  if (!issueKeyOrId || !file) throw new Error('Falta la incidencia o el archivo.');
  let directError = null;
  try {
    const form = new FormData();
    form.append('file', file, file.name || 'evidencia');
    const res = await requestJira(`/rest/api/3/issue/${encodeURIComponent(String(issueKeyOrId))}/attachments`, {
      method: 'POST',
      headers: { 'X-Atlassian-Token': 'no-check' },
      body: form
    });
    if (res.ok) {
      const data = await res.json().catch(() => []);
      if (Array.isArray(data) && data.length) return data;
      directError = new Error('Jira no devolvió el adjunto.');
    } else {
      directError = new Error(res.status === 413 ? 'El archivo excede el tamaño que Jira permite.' : res.status === 403 ? 'No tienes permiso para adjuntar archivos en esta incidencia.' : `Jira no aceptó el archivo (HTTP ${res.status}).`);
      // A clear refusal from Jira will not change through the fallback.
      if (res.status === 403 || res.status === 413) throw directError;
    }
  } catch (err) {
    directError = directError || err;
    if (directError && /permiso|tamaño/.test(directError.message || '')) throw directError;
  }
  // Fallback: the previous resolver path, only for files small enough for it.
  if (file.size > FALLBACK_MAX_BYTES) throw directError || new Error('No se pudo adjuntar el archivo.');
  const base64Data = await readAsDataUrl(file);
  const res = await invoke('uploadAttachment', { issueId: issueKeyOrId, filename: file.name, base64Data, mimeType: file.type });
  if (Array.isArray(res) && res.length) return res;
  throw new Error(res?.error || directError?.message || 'No se pudo adjuntar el archivo.');
}
