/**
 * FileTypeIcon5.jsx — icon of a file with its extension written on it: XLSX, PDF, PNG… (v8.2.0).
 *
 * A sheet of paper with a folded corner, a small drawing of its family (picture, play, table,
 * lines…) and a coloured band with the extension. Drawn as SVG: no images to download, and sharp
 * at any size. Colour is never the only clue: the extension is always written.
 *
 * Props: file — evidence ({ filename, mimeType, isLink, url }) or a file name; size — height in px.
 */
import React from 'react';
import { fileTypeOf } from '../utils/fileType';

// Band colours: all of them dark enough for white text.
const COLOR = {
  image: '#6E5DC6', video: '#AE4787', audio: '#943D73', pdf: '#C9372C', sheet: '#1F845A', doc: '#0C66E4',
  slides: '#B65C02', code: '#206A83', text: '#626F86', mail: '#0055CC', zip: '#7F5F01', link: '#0C66E4', file: '#626F86'
};

// Small drawing of each family, inside the upper part of the sheet (x 8–24, y 8–17).
const DRAWING = {
  image: <><circle cx="11.5" cy="10" r="1.6" fill="currentColor" stroke="none" /><path d="M8 17l5-5 3 3 2.5-2.5L24 17z" fill="currentColor" stroke="none" /></>,
  video: <path d="M12.5 8v9l8-4.5z" fill="currentColor" stroke="none" />,
  audio: <path d="M13 16V8.5l7-1.5v7.5M13 16a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM20 14.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0z" />,
  pdf: <path d="M9 9h8M9 12.5h14M9 16h11" />,
  sheet: <path d="M9 8h14v9H9zM9 12.5h14M14 8v9" />,
  doc: <path d="M9 9h8M9 12.5h14M9 16h14" />,
  slides: <path d="M9 8h14v8H9zM13 13v-1.5M16 13v-3M19 13v-2" />,
  code: <path d="M12 8.5L8.5 12.5 12 16.5M20 8.5l3.5 4-3.5 4M17.3 8l-2.6 9" />,
  text: <path d="M9 9h8M9 12.5h14M9 16h9" />,
  mail: <path d="M9 8h14v9H9zM9 8.5l7 5 7-5" />,
  zip: <path d="M16 6v2M16 10v2M16 14v3" strokeWidth="2.6" />,
  file: <path d="M9 12.5h14M9 16h9" />
};

export default function FileTypeIcon5({ file, size = 30 }) {
  const { family, label, name } = fileTypeOf(file);
  const color = COLOR[family];
  if (family === 'link') {
    return (
      <svg className="tp5-fileicon" width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} viewBox="0 0 24 24" role="img" aria-label={name} style={{ color }}>
        <path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg className="tp5-fileicon" width={Math.round(size * 32 / 34)} height={size} viewBox="0 0 32 34" role="img" aria-label={label ? `${name} ${label}` : name} style={{ color }}>
      {/* Sheet with the folded corner. */}
      <path d="M6 1.5h14.5L27 8v22.5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-27a2 2 0 0 1 1-2z" fill="#FFFFFF" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M20.5 1.5V8H27" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{DRAWING[family]}</g>
      {label && (
        <>
          <rect x="0.5" y="19.5" width="31" height="11" rx="2" fill="currentColor" />
          <text x="16" y="28" textAnchor="middle" fill="#FFFFFF" fontSize={label.length > 3 ? 9 : 10} fontWeight="700" fontFamily="Inter, Arial, sans-serif">{label}</text>
        </>
      )}
    </svg>
  );
}
