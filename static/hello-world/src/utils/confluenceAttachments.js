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

export const SUPPORTED_ATTACHMENT = /\.(xlsx|csv|docx|pdf|txt|md)$/i;
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

/** Numeric page id of a Confluence link (…/pages/123/… or ?pageId=123). */
export const pageIdOfUrl = (url) => (String(url || '').match(/\/pages\/(\d+)/) || String(url || '').match(/pageId=(\d+)/) || [])[1] || null;

/** Attachments of a page: [{ id, title, mediaType, fileSize, downloadLink, supported }]. */
export async function listPageAttachments(pageId) {
  const res = await requestConfluence(`/wiki/api/v2/pages/${encodeURIComponent(pageId)}/attachments?limit=50`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(res.status === 403 || res.status === 401 ? 'Test Pulse aún no tiene permiso para leer adjuntos de Confluence o no puedes ver esa página.' : `Confluence no listó los adjuntos (HTTP ${res.status}).`);
  const data = await res.json();
  return (data?.results || []).map(a => ({
    id: String(a.id || '').replace(/^att/, ''), title: String(a.title || ''), mediaType: a.mediaType || '', fileSize: Number(a.fileSize) || 0,
    downloadLink: a.downloadLink || a?._links?.download || '', supported: SUPPORTED_ATTACHMENT.test(String(a.title || '')) && Number(a.fileSize || 0) <= MAX_ATTACHMENT_BYTES
  }));
}

/** Downloads one attachment as a File (so the same text readers as an upload can be used). */
export async function downloadAttachment(pageId, att) {
  const tries = [
    `/wiki/rest/api/content/${encodeURIComponent(pageId)}/child/attachment/${encodeURIComponent(att.id)}/download`,
    att.downloadLink ? `/wiki${att.downloadLink.startsWith('/') ? '' : '/'}${att.downloadLink}` : null
  ].filter(Boolean);
  let last = '';
  for (const path of tries) {
    try {
      const res = await requestConfluence(path);
      if (res.ok) return new File([await res.arrayBuffer()], att.title, { type: att.mediaType || 'application/octet-stream' });
      last = `HTTP ${res.status}`;
    } catch (e) { last = e?.message || String(e); }
  }
  throw new Error(`No se pudo descargar "${att.title}" (${last}).`);
}
