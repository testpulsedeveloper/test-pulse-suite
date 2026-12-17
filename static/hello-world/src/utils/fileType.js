/**
 * fileType.js — which icon an evidence gets, from its name or its MIME type (v8.2.0).
 *
 * Pure (no React), so it can be tested with `node --test`. The drawing is in
 * components/FileTypeIcon5.jsx.
 */

// Family → extensions. The family decides the colour and the drawing of the icon.
const FAMILIES = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic', 'tif', 'tiff'],
  video: ['mp4', 'mov', 'webm', 'avi', 'mkv', 'm4v'],
  audio: ['mp3', 'wav', 'm4a', 'ogg'],
  pdf: ['pdf'],
  sheet: ['xls', 'xlsx', 'xlsm', 'xlsb', 'xlm', 'csv', 'ods'],
  doc: ['doc', 'docx', 'docm', 'odt', 'rtf'],
  slides: ['ppt', 'pptx', 'ppsx', 'odp'],
  code: ['xml', 'json', 'html', 'htm', 'xsd', 'wsdl', 'yml', 'yaml', 'sql', 'js', 'har'],
  text: ['txt', 'log', 'md'],
  mail: ['msg', 'eml'],
  zip: ['zip', 'rar', '7z', 'gz', 'tar']
};
const FAMILY_OF = new Map(Object.entries(FAMILIES).flatMap(([family, list]) => list.map((ext) => [ext, family])));

/** What a person reads in the tooltip. */
export const FAMILY_NAME = {
  image: 'Imagen', video: 'Video', audio: 'Audio', pdf: 'Documento PDF', sheet: 'Hoja de cálculo', doc: 'Documento de texto',
  slides: 'Presentación', code: 'Datos o código', text: 'Archivo de texto', mail: 'Correo', zip: 'Archivo comprimido',
  link: 'Enlace', file: 'Archivo'
};

// MIME types → extension, for files whose name has none (some captures from the phone).
const EXT_OF_MIME = [
  [/^image\/jpe?g/, 'jpg'], [/^image\/svg/, 'svg'], [/^image\/(png|gif|webp|bmp|heic|tiff)/, null],
  [/^video\/quicktime/, 'mov'], [/^video\/(mp4|webm)/, null], [/^audio\/mpeg/, 'mp3'],
  [/^application\/pdf/, 'pdf'], [/spreadsheetml/, 'xlsx'], [/ms-excel/, 'xls'], [/^text\/csv/, 'csv'],
  [/wordprocessingml/, 'docx'], [/msword/, 'doc'], [/presentationml/, 'pptx'], [/ms-powerpoint/, 'ppt'],
  [/^(text|application)\/xml/, 'xml'], [/^application\/json/, 'json'], [/^text\/html/, 'html'], [/^text\/plain/, 'txt'],
  [/^application\/(x-)?zip/, 'zip']
];

const extOfMime = (mimeType) => {
  const mime = String(mimeType || '').toLowerCase();
  for (const [rx, ext] of EXT_OF_MIME) {
    const m = mime.match(rx);
    if (m) return ext || m[1]; // null = the extension is the MIME subtype itself (image/png → png)
  }
  return '';
};

/**
 * @param {Object|string} file - Evidence ({ filename, mimeType, isLink, url }) or just its name.
 * @returns {{ family: string, label: string, name: string }}
 *   family: see FAMILY_NAME; label: text of the icon ("XLSX", "PDF"; '' for links and unknown
 *   files); name: the type in words.
 */
export const fileTypeOf = (file) => {
  const item = file && typeof file === 'object' ? file : { filename: file };
  if (item.isLink && item.url) return { family: 'link', label: '', name: FAMILY_NAME.link };
  const filename = String(item.filename || item.name || '').trim();
  const fromName = (filename.match(/\.([a-z0-9]{1,5})$/i) || [])[1]?.toLowerCase() || '';
  // A known extension wins; then the MIME type; then whatever the name ends with ("evidencia.dat").
  const ext = FAMILY_OF.has(fromName) ? fromName : (extOfMime(item.mimeType) || fromName);
  const family = FAMILY_OF.get(ext) || 'file';
  // Five letters do not fit in the icon.
  return { family, label: ext.slice(0, 4).toUpperCase(), name: FAMILY_NAME[family] };
};
