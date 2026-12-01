/**
 * confluenceAttachments.js — attachments of a Confluence page, read IN THE BROWSER (v5.16.0).
 *
 * Some pages keep their content only as an attachment (for example a live doc whose whole body is
 * an Excel file). Test Pulse lists the page's attachments and downloads the supported ones as the
 * user (Confluence decides what they may see); their TEXT is then extracted in the browser with
 * the same readers as an uploaded file. The file itself is never stored.
 * Needs the app permission read:attachment:confluence.
 */
import { requestConfluence } from '@forge/bridge';
import { invoke } from './queryClient';

/** v5.16.2: no step may stay "Leyendo…" forever: after `ms` it fails with a clear message. */
export const withTimeout = (promise, ms, what) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} tardó demasiado (más de ${Math.round(ms / 1000)} s). Inténtalo de nuevo; si es un Excel muy grande, guárdalo como CSV y súbelo con "Cargar archivo".`)), ms))
]);

export const SUPPORTED_ATTACHMENT = /\.(xlsx|csv|docx|pdf|txt|md)$/i;
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

/** Numeric page id of a Confluence link (…/pages/123/… or ?pageId=123). */
export const pageIdOfUrl = (url) => (String(url || '').match(/\/pages\/(\d+)/) || String(url || '').match(/pageId=(\d+)/) || [])[1] || null;

/** Attachments of a page: [{ id, title, mediaType, fileSize, downloadLink, supported }]. */
export async function listPageAttachments(pageId) {
  const res = await withTimeout(requestConfluence(`/wiki/api/v2/pages/${encodeURIComponent(pageId)}/attachments?limit=50`, { headers: { Accept: 'application/json' } }), 30000, 'Buscar los adjuntos');
  if (!res.ok) throw new Error(res.status === 403 || res.status === 401 ? 'Test Pulse aún no tiene permiso para leer adjuntos de Confluence o no puedes ver esa página.' : `Confluence no listó los adjuntos (HTTP ${res.status}).`);
  const data = await res.json();
  return (data?.results || []).map(a => ({
    id: String(a.id || '').replace(/^att/, ''), title: String(a.title || ''), mediaType: a.mediaType || '', fileSize: Number(a.fileSize) || 0,
    downloadLink: a.downloadLink || a?._links?.download || '', supported: SUPPORTED_ATTACHMENT.test(String(a.title || '')) && Number(a.fileSize || 0) <= MAX_ATTACHMENT_BYTES
  }));
}

/**
 * Downloads one attachment as a File (so the same text readers as an upload can be used).
 * v5.16.2: through Test Pulse's server — Confluence answers downloads with a redirect to its file
 * service that the browser inside the app cannot follow (the request hung with no error).
 */
export async function downloadAttachment(pageId, att) {
  const res = await withTimeout(invoke('downloadConfluenceAttachment', { pageId: String(pageId), attachmentId: String(att.id) }), 90000, `Descargar "${att.title}"`);
  if (!res || res.error || !res.base64) throw new Error(res?.error || `No se pudo descargar "${att.title}".`);
  const bin = atob(res.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], res.filename || att.title, { type: res.mediaType || att.mediaType || 'application/octet-stream' });
}
