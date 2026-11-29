/**
 * TestPulseMark.jsx — the Test Pulse logo mark (v5.5.0).
 *
 * The idea of the mark: a heartbeat ("pulse") line that ends in a CHECK MARK, i.e. "the quality
 * signal of the project resolves into a pass". It sits on the brand squircle (blue → purple, the
 * same gradient as the Forge app icon) so it reads well at 20 px in the top bar and at 96 px on
 * the start screen.
 *
 * Animation (only when `animated`): the line draws itself from left to right, the dot at the tip
 * of the check pops, then the line erases forward and the loop starts again. All motion lives in
 * index.css (`.tpm-*` classes, no inline <style>: Forge's CSP blocks it) and stops for people who
 * ask the system for reduced motion.
 *
 * Props:
 *   size     — width/height in px (default 40)
 *   animated — draw / pop loop (default false: a still logo)
 *   title    — accessible name; pass '' when the logo sits next to the visible "Test Pulse" text
 */
import React, { useId } from 'react';

// Pulse → check path on a 64×64 grid. `pathLength="100"` normalises its length so the CSS dash
// animation does not depend on the exact geometry.
export const TP_MARK_PATH = 'M10 33 H18 L22 25 L27.5 41 L31.5 33 L36 38 L52 21';

export default function TestPulseMark({ size = 40, animated = false, title = 'Test Pulse' }) {
  // Unique ids: several logos can be on screen at once (top bar + loader) and SVG gradient ids
  // are global to the page, so a shared id would make one logo borrow another's gradient.
  const uid = useId().replace(/:/g, '');
  const bg = `tpm-bg-${uid}`;
  const shine = `tpm-shine-${uid}`;
  return (
    <svg
      className={`tpm${animated ? ' tpm--animated' : ''}`}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role={title ? 'img' : undefined}
      aria-label={title || undefined}
      aria-hidden={title ? undefined : true}
    >
      <defs>
        <linearGradient id={bg} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#0C66E4" />
          <stop offset="0.55" stopColor="#5E4DB2" />
          <stop offset="1" stopColor="#8247E5" />
        </linearGradient>
        {/* Soft light from the top-left corner gives the squircle some depth. */}
        <radialGradient id={shine} cx="0.25" cy="0.15" r="0.75">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.28" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Brand squircle */}
      <rect x="2" y="2" width="60" height="60" rx="17" fill={`url(#${bg})`} />
      <rect x="2" y="2" width="60" height="60" rx="17" fill={`url(#${shine})`} />
      <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="16.25" stroke="#FFFFFF" strokeOpacity="0.18" strokeWidth="1.5" />

      {/* Faint full line under the animated one, so the shape is always readable */}
      <path d={TP_MARK_PATH} stroke="#FFFFFF" strokeOpacity={animated ? 0.22 : 0} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      {/* The pulse that turns into a check */}
      <path className="tpm-line" d={TP_MARK_PATH} pathLength="100" stroke="#FFFFFF" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      {/* Tip of the check: the "pass" signal */}
      <circle className="tpm-dot" cx="52" cy="21" r="3.6" fill="#FFFFFF" />
    </svg>
  );
}
