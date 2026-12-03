/**
 * LifecycleTimeline5.jsx — Gantt of "Ciclo de vida" in Test Pulse 5.0 (v4.52.0).
 *
 * Same rows as the classic LifecycleTimeline (initiative → plans → cycles), drawn as a real
 * Gantt chart:
 *   - a two-level date axis (months, then weeks or days) with a "Hoy" marker and weekends shaded;
 *   - zoom Semanas / Meses / Trimestre and a "Hoy" button that scrolls to today;
 *   - a sticky left column with the tree (arrow, name, dates, status) so names never scroll away;
 *   - bars with the executed share filled in and the percentage written inside when it fits;
 *     late bars get a red "Atrasado" flag at their end instead of a red outline;
 *   - a hover card with dates, duration and the passed / failed / blocked / pending split;
 *   - rows without dates keep their place with a short note and can be hidden in one click;
 *   - milestones (deliverables with a date) on their own lane under the axis.
 *
 * Plain HTML/CSS (classes in tp5.css): positions are pixels from the first day, so it scrolls
 * horizontally instead of squeezing months into the page width.
 *
 * Props: the same as LifecycleTimeline: rows, milestones, onOpen, emptyText — plus, v6.3.0,
 *   planFilter = { options: [{ value, label }], value: [planKey], onChange } to show only some
 *   Test Plans (the parent view decides which rows to pass; this only draws the control).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { barState } from './LifecycleTimeline';
import Tp5ChipSelect from './Tp5ChipSelect';

const DAY = 24 * 60 * 60 * 1000;
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MONTHS_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
// Pixels per day of each zoom level.
const ZOOMS = [{ id: 'week', label: 'Semanas', ppd: 26 }, { id: 'month', label: 'Meses', ppd: 8 }, { id: 'quarter', label: 'Trimestre', ppd: 3 }];
const LABEL_W = 380;

const parseDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? Date.parse(`${v}T00:00:00Z`) : null);
const todayMs = () => { const n = new Date(); return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()); };
const fmt = (ms, withYear) => { const d = new Date(ms); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${withYear ? ` ${d.getUTCFullYear()}` : ''}`; };

const STATE = {
  done: { label: 'Completado', tone: 'success', color: '#1F845A' },
  late: { label: 'Atrasado', tone: 'danger', color: '#C9372C' },
  progress: { label: 'En curso', tone: 'info', color: '#0C66E4' },
  pending: { label: 'Sin iniciar', tone: 'neutral', color: '#8590A2' }
};

/** '#RRGGBB' + alpha (0–1) → '#RRGGBBAA'. */
const alpha = (hex, a) => `${hex}${Math.round(a * 255).toString(16).padStart(2, '0')}`;

export default function LifecycleTimeline5({ rows = [], milestones = [], onOpen, emptyText = 'Sin fechas para mostrar.', planFilter = null }) {
  const [zoomId, setZoomId] = useState('month');
  const [hideUndated, setHideUndated] = useState(false);
  const [tip, setTip] = useState(null); // { x, y, row }
  const scrollRef = useRef(null);
  const zoom = ZOOMS.find(z => z.id === zoomId);
  const today = todayMs();

  const prepared = useMemo(() => rows.map(r => {
    const s = parseDay(r.start); const e = parseDay(r.end);
    const ok = s !== null && e !== null && e >= s;
    const runs = r.runs || {};
    const total = runs.total || 0;
    const executed = (runs.passed || 0) + (runs.failed || 0) + (runs.blocked || 0);
    return { ...r, s: ok ? s : null, e: ok ? e : null, total, executed, pct: total ? Math.round((executed / total) * 100) : 0, state: barState(runs, ok ? e : null, today, ok ? s : null) };
  }), [rows, today]);
  const marks = milestones.map(m => ({ ...m, ms: parseDay(m.date) })).filter(m => m.ms !== null);
  const undated = prepared.filter(r => r.s === null).length;
  const visible = hideUndated ? prepared.filter(r => r.s !== null) : prepared;

  // Period: from the first Monday before the earliest date to a week after the latest one.
  const points = [...prepared.filter(r => r.s !== null).flatMap(r => [r.s, r.e]), ...marks.map(m => m.ms), today];
  let from = Math.min(...points) - 7 * DAY; let to = Math.max(...points) + 10 * DAY;
  const fromDow = (new Date(from).getUTCDay() + 6) % 7; from -= fromDow * DAY; // back to Monday
  const days = Math.round((to - from) / DAY) + 1;
  const width = days * zoom.ppd;
  const x = (ms) => ((ms - from) / DAY) * zoom.ppd;

  // Scroll to today when the chart opens or the zoom changes (today ~1/3 from the left).
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = Math.max(0, x(today) - (el.clientWidth - LABEL_W) / 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomId, from]);

  // v6.3.0: the plan filter stays on screen even when nothing matches, so it can be cleared.
  const filterControl = planFilter && planFilter.options.length > 1 ? (
    <span className="tp5-gantt__filter">
      <span className="tp5-subtle tp5-small">Planes</span>
      <Tp5ChipSelect ariaLabel="Filtrar por plan" value={planFilter.value} options={planFilter.options}
        onChange={planFilter.onChange} emptyText="Todos" addLabel="+ Filtrar" />
      {planFilter.value.length > 0 && <button type="button" className="tp5-link" onClick={() => planFilter.onChange([])}>Quitar filtro</button>}
    </span>
  ) : null;
  if (prepared.length === 0 && marks.length === 0) {
    return (
      <div className="tp5-gantt">
        {filterControl && <div className="tp5-gantt__toolbar">{filterControl}</div>}
        <div className="tp5-subtle tp5-small">{planFilter?.value?.length ? 'Ningún plan seleccionado tiene fechas.' : emptyText}</div>
      </div>
    );
  }

  // Axis: months on top; below, Mondays (week zoom shows every day number).
  const months = [];
  for (let m = Date.UTC(new Date(from).getUTCFullYear(), new Date(from).getUTCMonth(), 1); m < to; ) {
    const d = new Date(m); const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    months.push({ left: Math.max(0, x(m)), right: Math.min(width, x(next)), label: `${zoomId === 'quarter' ? MONTHS[d.getUTCMonth()] : MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}` });
    m = next;
  }
  const minor = [];
  for (let t = from; t <= to; t += DAY) {
    const d = new Date(t); const dow = (d.getUTCDay() + 6) % 7;
    if (zoomId === 'week') minor.push({ left: x(t), label: `${['L', 'M', 'M', 'J', 'V', 'S', 'D'][dow]} ${d.getUTCDate()}`, weekend: dow >= 5, monday: dow === 0 });
    else if (zoomId === 'month' && dow === 0) minor.push({ left: x(t), label: `${d.getUTCDate()}`, monday: true });
    else if (zoomId === 'quarter' && dow === 0 && d.getUTCDate() <= 7) minor.push({ left: x(t), label: '', monday: true });
  }
  const weekends = zoomId === 'week' ? minor.filter(m => m.weekend) : [];
  const legendStates = ['progress', 'late', 'done', 'pending'];

  const showTip = (e, row) => setTip({ x: e.clientX, y: e.clientY, row });

  return (
    <div className="tp5-gantt">
      <div className="tp5-gantt__toolbar">
        <span role="group" aria-label="Escala" className="tp5-seg tp5-seg--sm">
          {ZOOMS.map(z => <button key={z.id} type="button" className={zoomId === z.id ? 'is-on' : undefined} aria-pressed={zoomId === z.id} onClick={() => setZoomId(z.id)}>{z.label}</button>)}
        </span>
        {filterControl}
        <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" onClick={() => { const el = scrollRef.current; if (el) el.scrollTo({ left: Math.max(0, x(today) - (el.clientWidth - LABEL_W) / 3), behavior: 'smooth' }); }}>Hoy</button>
        {undated > 0 && (
          <button type="button" className={`tp5-chip${hideUndated ? ' is-on' : ''}`} aria-pressed={hideUndated} onClick={() => setHideUndated(h => !h)}>
            {hideUndated ? `Mostrar ${undated} sin fechas` : `Ocultar ${undated} sin fechas`}
          </button>
        )}
        <span className="tp5-gantt__legend">
          {legendStates.map(k => <span key={k}><i style={{ background: STATE[k].color }} />{STATE[k].label}</span>)}
          <span><i className="tp5-gantt__legend-fill" />Parte sólida = ejecutado</span>
          {marks.length > 0 && <span><i className="tp5-gantt__legend-ms" />Hito</span>}
        </span>
      </div>

      <div className="tp5-gantt__scroll" ref={scrollRef}>
        <div className="tp5-gantt__inner" style={{ width: LABEL_W + width }}>
          {/* Axis */}
          <div className="tp5-gantt__head">
            <div className="tp5-gantt__corner">Plan · ciclo</div>
            <div className="tp5-gantt__axis" style={{ width }}>
              {months.map((m, i) => <div key={i} className="tp5-gantt__month" style={{ left: m.left, width: m.right - m.left }}><span>{m.label}</span></div>)}
              {minor.map((m, i) => <div key={i} className={`tp5-gantt__tick${m.weekend ? ' is-weekend' : ''}`} style={{ left: m.left, width: zoomId === 'week' ? zoom.ppd : undefined }}>{m.label}</div>)}
              <div className="tp5-gantt__todaypill" style={{ left: x(today) + zoom.ppd / 2 }}>Hoy · {fmt(today)}</div>
            </div>
          </div>

          {/* Milestones lane */}
          {marks.length > 0 && (
            <div className="tp5-gantt__row tp5-gantt__row--ms">
              <div className="tp5-gantt__label"><span className="tp5-subtle tp5-small">Hitos · {marks.length}</span></div>
              <div className="tp5-gantt__track" style={{ width }}>
                {marks.map((m, i) => (
                  <span key={i} className="tp5-gantt__ms" style={{ left: x(m.ms) + zoom.ppd / 2 }} title={`${fmt(m.ms, true)} · ${m.label}`} aria-label={`Hito ${m.label}, ${fmt(m.ms, true)}`} />
                ))}
              </div>
            </div>
          )}

          {/* Rows */}
          <div className="tp5-gantt__body">
            {/* background: weekends and today line, behind every row */}
            <div className="tp5-gantt__bg" style={{ left: LABEL_W, width }} aria-hidden="true">
              {weekends.map((w, i) => <span key={i} className="tp5-gantt__weekend" style={{ left: w.left, width: zoom.ppd }} />)}
              {minor.filter(m => m.monday).map((m, i) => <span key={`g${i}`} className="tp5-gantt__gridline" style={{ left: m.left }} />)}
              <span className="tp5-gantt__today" style={{ left: x(today) + zoom.ppd / 2 }} />
            </div>
            {visible.map(r => {
              const st = STATE[r.state];
              const color = r.color || st.color;
              const lvl = Number(r.level) || 0;
              const left = r.s !== null ? x(r.s) : 0;
              const w = r.s !== null ? Math.max(zoom.ppd, x(r.e + DAY) - left) : 0;
              const days = r.s !== null ? Math.round((r.e - r.s) / DAY) + 1 : 0;
              const inside = w >= 64;
              return (
                <div key={r.id} className={`tp5-gantt__row tp5-gantt__row--l${lvl}`}>
                  <div className="tp5-gantt__label" style={{ paddingLeft: 10 + lvl * 20 }}>
                    {r.onToggle ? (
                      <button type="button" className="tp5-gantt__chev" aria-expanded={Boolean(r.open)} aria-label={r.open ? `Ocultar ${r.toggleTitle || 'ciclos'} de ${r.label}` : `Ver ${r.toggleTitle || 'ciclos'} de ${r.label}`} onClick={r.onToggle}>
                        <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" style={{ transform: r.open ? 'rotate(90deg)' : 'none' }}><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      </button>
                    ) : <span className="tp5-gantt__chev" aria-hidden="true" />}
                    <span className="tp5-gantt__dot" style={{ background: color }} aria-hidden="true" />
                    <span className="tp5-gantt__name">
                      {r.href
                        ? <button type="button" className="tp5-gantt__link" title="Abrir en Jira" onClick={() => onOpen && onOpen(r.href)}>{r.label}</button>
                        : <strong>{r.label}</strong>}
                      <span className="tp5-gantt__meta">
                        {[r.sublabel, r.s !== null ? `${fmt(r.s)} – ${fmt(r.e)}` : 'Sin fechas en Planeación', r.total ? `${r.executed}/${r.total}` : null].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className={`tp5-loz tp5-loz--${st.tone} tp5-gantt__state`}>{r.s === null ? 'SIN FECHAS' : st.label.toUpperCase()}</span>
                  </div>
                  <div className="tp5-gantt__track" style={{ width }}>
                    {r.s !== null ? (
                      <>
                        <div className={`tp5-gantt__bar${r.state === 'late' ? ' is-late' : ''}`}
                          style={{ left, width: w, background: alpha(color, 0.18), borderColor: alpha(color, 0.55) }}
                          onMouseMove={(e) => showTip(e, { ...r, days, color })} onMouseLeave={() => setTip(null)}
                          onClick={() => r.href && onOpen && onOpen(r.href)} role="img"
                          aria-label={`${r.label}: ${fmt(r.s, true)} a ${fmt(r.e, true)}, ${st.label}, ${r.pct}% ejecutado`}>
                          <span className="tp5-gantt__fill" style={{ width: `${r.pct}%`, background: color }} />
                          {inside && <span className="tp5-gantt__pct" style={{ color: r.pct >= 45 ? '#FFFFFF' : '#172B4D' }}>{r.total ? `${r.pct} %` : `${days} d`}</span>}
                        </div>
                        {!inside && <span className="tp5-gantt__outside" style={{ left: left + w + 6 }}>{r.total ? `${r.pct} %` : ''}</span>}
                        {r.state === 'late' && <span className="tp5-gantt__flag" style={{ left: left + w + (inside ? 6 : 44) }}>⚠ Atrasado</span>}
                        {r.state === 'done' && <span className="tp5-gantt__flag is-done" style={{ left: left + w + (inside ? 6 : 44) }}>✓</span>}
                      </>
                    ) : (
                      <span className="tp5-gantt__nodates">Sin fechas{r.total ? ` · ${r.executed} de ${r.total} ejecutados` : ''} · se definen en Planeación › Calendario y metas</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {tip && (() => {
        const r = tip.row; const runs = r.runs || {};
        const parts = [['Passed', runs.passed, '#1F845A'], ['Failed', runs.failed, '#C9372C'], ['Blocked', runs.blocked, '#E2B203'], ['Pendientes', (runs.notRun || 0) + (runs.other || 0), '#DCDFE4']];
        return (
          <div className="tp5-gantt__tip" style={{ left: Math.min(tip.x + 14, window.innerWidth - 290), top: tip.y + 16 }} role="tooltip">
            <strong>{r.label}</strong>
            <span className="tp5-subtle tp5-small">{fmt(r.s, true)} → {fmt(r.e, true)} · {r.days} día{r.days === 1 ? '' : 's'}</span>
            <span className={`tp5-loz tp5-loz--${STATE[r.state].tone}`} style={{ alignSelf: 'flex-start' }}>{STATE[r.state].label.toUpperCase()}</span>
            {r.total > 0 ? (
              <>
                <span className="tp5-gantt__tipbar">{parts.map(([l, n, c]) => (n ? <span key={l} style={{ width: `${(n / r.total) * 100}%`, background: c }} /> : null))}</span>
                <span className="tp5-small">{parts.filter(p => p[1]).map(([l, n]) => `${l} ${n}`).join(' · ')}</span>
                <span className="tp5-small"><strong>{r.executed} de {r.total}</strong> ejecutados ({r.pct} %)</span>
              </>
            ) : <span className="tp5-subtle tp5-small">Sin casos todavía.</span>}
            {r.href && <span className="tp5-subtle tp5-small">Clic para abrir en Jira</span>}
          </div>
        );
      })()}
    </div>
  );
}
