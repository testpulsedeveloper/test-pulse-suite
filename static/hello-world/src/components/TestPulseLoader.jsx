/**
 * TestPulseLoader.jsx — loading state of Test Pulse (redesigned in v5.5.0).
 *
 * Two looks, same component:
 *   - variant "splash": the start screen shown while Test Pulse opens. Animated logo with soft
 *     "pulse" rings behind it, the "Test Pulse" wordmark, an indeterminate progress bar and the
 *     loading message. Fills the whole frame.
 *   - variant "inline" (default): used while a module (Planning, Ejecución, Reportes…) loads its
 *     code. Animated logo plus the message, centred in the content area.
 *
 * Styles live in index.css (`.tpl-*`), with light and dark colours (Jira's dark theme sets
 * `html[data-color-mode='dark']`) and no motion for people who ask for reduced motion.
 *
 * Props: size (logo px), text (message), variant ('inline' | 'splash').
 */
import React from 'react';
import TestPulseMark from './TestPulseMark';

export const TestPulseLoader = ({ size = 72, text = 'Cargando Test Pulse...', variant = 'inline' }) => {
  if (variant === 'splash') {
    return (
      <div className="tpl tpl--splash" role="status" aria-live="polite">
        <div className="tpl__stage" style={{ width: size * 2, height: size * 2 }}>
          {/* Two rings leave the logo in turns, like a signal going out */}
          <span className="tpl__ring" style={{ width: size, height: size }} />
          <span className="tpl__ring tpl__ring--late" style={{ width: size, height: size }} />
          <TestPulseMark size={size} animated title="" />
        </div>
        <div className="tpl__brand">
          <span className="tpl__word">Test <span className="tpl__word-accent">Pulse</span></span>
          <span className="tpl__tag">Suite de gestión de pruebas</span>
        </div>
        <div className="tpl__bar" aria-hidden="true"><span /></div>
        {text && <span className="tpl__text">{text}</span>}
      </div>
    );
  }
  return (
    <div className="tpl tpl--inline" role="status" aria-live="polite">
      <TestPulseMark size={size} animated title="" />
      {text && <span className="tpl__text">{text}</span>}
    </div>
  );
};

export default TestPulseLoader;
