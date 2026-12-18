/**
 * docFiles.js — the files loaded for ONE document of Ciclo de vida (v8.6.0).
 *
 * Before 8.6 a document had one loaded file; loading another replaced it. Now a document can
 * have several (e.g. the BRD in Word plus its rules in Excel). Only their TEXT is stored (the
 * browser extracts it), in Forge storage:
 *   arexDocTextMeta_<ref>_<ini>_<doc>  → { files: [{ id, filename, chars, chunks, uploadedAt, by }] }
 *   chunks of each file                → see arexResolvers.js (docTextChunkKey)
 * A document saved before 8.6 has the old meta ({ filename, chars, chunks, … }, no `files`): it is
 * read as one file with id '' (its chunks keep their old keys), so nothing has to be migrated.
 *
 * No imports: tested with `node --test` (tests/docFiles.test.js).
 */

export const MAX_DOC_FILES = 10;

/** Files of a stored meta value, oldest first ([] when there is none). */
export function filesOfMeta(meta) {
  if (!meta || typeof meta !== 'object') return [];
  if (Array.isArray(meta.files)) return meta.files.filter(f => f && Number(f.chunks) > 0);
  if (Number(meta.chunks) > 0) return [{ id: '', filename: meta.filename || 'documento', chars: meta.chars || 0, chunks: meta.chunks, uploadedAt: meta.uploadedAt || null, by: meta.by || null }];
  return [];
}

/**
 * Adds a file. A file with the same name (case and accents aside) is a new version: it replaces
 * the old one, which is returned in `replaced` so its chunks can be deleted.
 * @returns {{ files: Array, replaced: Object|null, error?: string }}
 */
export function addFile(files, file) {
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  const list = Array.isArray(files) ? files : [];
  const replaced = list.find(f => norm(f.filename) === norm(file.filename)) || null;
  const rest = list.filter(f => f !== replaced);
  if (rest.length >= MAX_DOC_FILES) return { files: list, replaced: null, error: `Un documento admite hasta ${MAX_DOC_FILES} archivos: quita uno antes de cargar otro.` };
  return { files: [...rest, file], replaced };
}

/** The meta value to store for a list of files (null = delete the key). */
export function metaOfFiles(files) {
  if (!files.length) return null;
  const last = files[files.length - 1];
  return { files, filename: files.map(f => f.filename).join(', '), chars: files.reduce((n, f) => n + (Number(f.chars) || 0), 0), uploadedAt: last.uploadedAt };
}

/** One text for AREX: a single file as is; several, each under a heading with its name. */
export function joinFileTexts(parts) {
  if (parts.length === 1) return parts[0].text;
  return parts.map((p, i) => `=== Archivo ${i + 1} de ${parts.length}: ${p.filename} ===\n\n${p.text}`).join('\n\n');
}
