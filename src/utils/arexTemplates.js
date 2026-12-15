/**
 * arexTemplates.js — standard templates of AREX 5.0, the Rovo agent of Test Pulse (v5.7.0).
 *
 * Problem this solves: when people asked an AI chat to write a test case, a story or a bug, the
 * answer came out with a different structure every time. AREX 5.0 cannot do that: it must fill
 * the SECTIONS of the project's template, and Test Pulse rejects anything that does not follow
 * them (missing required section, unknown section, steps without expected result, acceptance
 * criteria without Dado / Cuando / Entonces…). The template lives in Test Pulse (Configuración ›
 * AREX 5.0), per project, so the standard is in one place and everybody gets the same format.
 *
 * Section kinds:
 *   text    — free paragraph(s)
 *   list    — one item per line
 *   steps   — one step per line: "acción | resultado esperado" (both parts required)
 *   table   — a real Jira table (v5.7.1): first line is the header, one line per row,
 *             cells separated by | ("| Tarjeta | Monto | Resultado_Esperado |")
 *   field   — short "Etiqueta: valor" line (header data of a case: Objetivo, Rol, Nivel…)
 *   gherkin — one line per clause starting with Dado / Cuando / Entonces / Y (Given/When/Then/And),
 *             shown as paragraphs with the keyword in bold (story acceptance criteria)
 *   feature — same rules, shown as a Gherkin CODE BLOCK (Feature / Scenario Outline / Examples)
 *
 * No imports and no network: unit tested with `node --test` (tests/arexTemplates.test.js).
 */

// v6.2.0: short test-case titles (shared with the screen).
import { titleAdvice, TITLE_RULE_FOR_AGENT } from './titleRule.js';

export const AREX_KINDS = ['case', 'story', 'epic', 'bug'];
export const AREX_KIND_LABELS = { case: 'Caso de prueba', story: 'Historia de usuario', epic: 'Épica', bug: 'Bug (desde un Run fallido)' };
export const AREX_SECTION_KINDS = ['field', 'text', 'list', 'steps', 'table', 'gherkin', 'feature'];
export const AREX_SUGGESTION_PROP = 'testpulse-arex-suggestion';
export const MAX_SECTION_CHARS = 8000;
const MAX_SECTIONS = 15;

const s = (id, label, kind, required, hint = '') => ({ id, label, kind, required, hint });

/**
 * Templates used until a project administrator edits them. They follow the structures the team
 * already agreed on for its Rovo agent (the original AREX): mandatory sections of Épica and
 * Historia (PO / FUNC roles), the Test Lead flow for test cases (BDD for business / financial /
 * API logic, Traditional for UI / hardware, coverage tags, data tables) and the bug template
 * of Test Pulse (Resultado actual / esperado / Precondición / Pasos / Evidencia).
 * Missing information is written as "Pendiente de definición", never invented.
 */
export const DEFAULT_AREX_TEMPLATES = {
  case: {
    guidance: 'Rol TL. Título (Summary): "[QA] - DOMINIO_MODULO_Accion_Condicion" (ej. [QA] - POS_VTA_Cancelacion_Abono_Mismo_Dia). Encabezado con Objetivo, Rol / Usuario, Nivel de Prueba, Tipo de Prueba, Tipo de Ejecución e Insumos. Formato: lógica de negocio / financiera / fiscal / API / backend → BDD; UI / navegación / hardware → Tradicional (acción | resultado esperado); en empate, si hay lógica de negocio va en BDD y la navegación como insumo o nota. BDD: Feature + Scenario Outline con Examples SIEMPRE (los datos de prueba van en tabla, mínimo 3 filas, con columna Resultado_Esperado); Tradicional: pasos + Tabla de datos SIEMPRE. Un caso tiene UN tipo de cobertura (happy path, negativo o borde/límite): sus variantes de datos son todas de ese mismo tipo. Palabras clave Given / When / Then / And (o Dado / Cuando / Entonces / Y). Trazabilidad: HU/Épica o "Pendiente de asignación".',
    requireOneOf: [['escenarios_bdd', 'pasos']],
    sections: [
      s('objetivo', 'Objetivo', 'field', true, 'Qué valida el caso, en una frase.'),
      s('rol', 'Rol / Usuario', 'field', true, 'Ej. Cajero / Jefe de Tienda.'),
      s('nivel', 'Nivel de Prueba', 'field', true, 'Componente, Integración, Sistema, E2E o UAT.'),
      s('tipo_prueba', 'Tipo de Prueba', 'field', true, 'Funcional, Regresión, No funcional…'),
      s('tipo_ejecucion', 'Tipo de Ejecución', 'field', true, 'Manual o Automatizado.'),
      s('insumos', 'Insumos', 'field', true, 'Precondiciones físicas y lógicas: transacciones, credenciales, terminal, datos.'),
      s('escenarios_bdd', 'Escenarios (BDD)', 'feature', false, 'Feature / Scenario Outline / Given / When / Then / And / Examples con su tabla | col | col |.'),
      s('pasos', 'Pasos (Tradicional)', 'steps', false, 'Una línea por paso: acción | resultado esperado.'),
      s('tabla_datos', 'Tabla de datos', 'table', false, 'Obligatoria en formato Tradicional: variantes del MISMO tipo de cobertura del caso (mínimo 3 filas); columna Resultado_Esperado.'),
      s('etiquetas', 'Etiquetas de cobertura', 'list', false, '@happy_path @negative @edge_case @smoke @regression @data_driven'),
      s('trazabilidad', 'Trazabilidad', 'field', false, 'Clave de la HU / Épica o "Pendiente de asignación".')
    ]
  },
  story: {
    guidance: 'Rol FUNC. Título (Summary): Verbo/Acción + Componente/Módulo + Beneficio. Descripción en Como / Quiero / Para. Reglas de negocio numeradas "RN-01: Título" seguidas de su detalle (viñetas o frases). Criterios de aceptación como escenarios numerados "Escenario 1. Título" con Dado / Y / Cuando / Entonces: primero los casos elegibles o felices y después los negativos (uno por cada regla que pueda incumplirse). No inventes reglas: lo que falte va como "Pendiente de definición".',
    sections: [
      s('como', 'Como', 'text', true, 'Rol del usuario.'),
      s('quiero', 'Quiero', 'text', true, 'Lo que necesita que haga el sistema.'),
      s('para', 'Para', 'text', true, 'Beneficio o valor.'),
      s('reglas', 'Reglas de negocio', 'list', true, '"RN-01: Título" y debajo su detalle; una regla por bloque, numeradas.'),
      s('criterios', 'Criterios de aceptación', 'gherkin', true, '"Escenario 1. Título" y luego Dado / Y / Cuando / Entonces; un escenario negativo por cada regla.'),
      s('nfrs', 'Requisitos No Funcionales (NFRs)', 'list', false, 'Rendimiento, seguridad, disponibilidad, auditoría…'),
      s('dependencias', 'Dependencias', 'list', false, 'Sistemas, equipos o historias de las que depende.')
    ]
  },
  epic: {
    guidance: 'Rol PO. Título (Summary): "EP-01: Nombre de la épica". Resumen Ejecutivo en un párrafo (qué cambia y qué cubre). Valor de Negocio concreto. Métricas de Éxito medibles (porcentajes, conteos, cero incidencias…). Alcance y Fuera de Alcance en viñetas. Criterios de Aceptación de la Épica numerados "AC-01: …". No inventes cifras: si no las hay, "Pendiente de definición".',
    sections: [
      s('resumen', 'Resumen Ejecutivo', 'text', true, ''),
      s('valor', 'Valor de Negocio', 'text', true, ''),
      s('metricas', 'Métricas de Éxito', 'list', true, 'Medibles (KPIs/OKRs).'),
      s('alcance', 'Alcance', 'list', true, 'Qué incluye.'),
      s('fuera_alcance', 'Fuera de Alcance', 'list', true, ''),
      s('criterios', 'Criterios de Aceptación de la Épica', 'list', true, 'Numerados "AC-01: …", uno por línea.'),
      s('dependencias', 'Dependencias de la Épica', 'list', false, ''),
      s('desglose', 'Desglose Inicial (Child Issues)', 'list', false, 'Historias hijas propuestas.')
    ]
  },
  bug: {
    guidance: 'Rol TL. Resultado actual y esperado concretos y comparables. Pasos mínimos para reproducir, numerados. Separa regla funcional, restricción técnica, configuración, dato de prueba u operación manual. Si la evidencia está en el Run, menciónala; no inventes datos.',
    sections: [
      s('actual', 'Resultado actual', 'text', true, ''),
      s('esperado', 'Resultado esperado', 'text', true, ''),
      s('precondicion', 'Precondición', 'text', true, ''),
      s('pasos', 'Pasos para reproducir el error', 'list', true, 'Uno por línea.'),
      s('datos', 'Datos de prueba', 'list', false, ''),
      s('frecuencia', 'Frecuencia', 'text', false, 'Siempre / Intermitente / Una vez.')
    ]
  }
};

const clean = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const idOf = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

/** Cleans one template sent by the browser (Configuración). Falls back to the default. */
export function sanitizeTemplate(kind, raw) {
  const base = DEFAULT_AREX_TEMPLATES[kind];
  if (!base || !raw || typeof raw !== 'object') return base;
  const seen = new Set();
  const sections = (Array.isArray(raw.sections) ? raw.sections : []).slice(0, MAX_SECTIONS).map(x => {
    const label = clean(x?.label, 80);
    const id = idOf(x?.id || label);
    if (!label || !id || seen.has(id)) return null;
    seen.add(id);
    return { id, label, kind: AREX_SECTION_KINDS.includes(x?.kind) ? x.kind : 'text', required: Boolean(x?.required), hint: clean(x?.hint, 200) };
  }).filter(Boolean);
  if (!sections.length) return base;
  // "At least one of these sections" rules survive only while their sections still exist.
  const ids = new Set(sections.map(x => x.id));
  const requireOneOf = (Array.isArray(raw.requireOneOf) ? raw.requireOneOf : (base.requireOneOf || []))
    .map(g => (Array.isArray(g) ? g.map(String).filter(id => ids.has(id)) : [])).filter(g => g.length > 1);
  return { guidance: clean(raw.guidance, 1500), sections, ...(requireOneOf.length ? { requireOneOf } : {}) };
}

/** The four templates of a project (stored ones over the defaults). */
export function templatesOf(stored) {
  const out = {};
  AREX_KINDS.forEach(k => { out[k] = stored && stored[k] ? sanitizeTemplate(k, stored[k]) : DEFAULT_AREX_TEMPLATES[k]; });
  return out;
}

const lines = (t) => String(t || '').split('\n').map(l => l.trim()).filter(Boolean);

/** Rows of a "| a | b |" table (markdown separator lines like |---|---| are skipped). */
export function tableRows(text) {
  return lines(text)
    .filter(l => !/^\|?\s*:?-{2,}/.test(l.replace(/\s/g, '')) && !/^[|\s:-]+$/.test(l))
    .map(l => l.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim()));
}
// Gherkin lines: clauses, scenario titles, outlines, examples tables (|…|) and tags (@…).
const GHERKIN_RX = /^(dado|cuando|entonces|y|pero|given|when|then|and|but|escenario|esquema|ejemplos|antecedentes|caracter[ií]stica|scenario|examples|background|feature|\||@)/i;

/**
 * Checks what AREX wants to save against the template. Returns { ok, errors[], sections } where
 * `sections` is the cleaned { id: text } map. The errors are written for the agent, so it can
 * fix the answer and try again.
 */
export function validateSections(template, rawSections) {
  const errors = [];
  let obj = rawSections;
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj); } catch (_) { return { ok: false, errors: ['sectionsJson no es un JSON válido. Envía un objeto {"idDeSeccion": "texto"}.'], sections: {} }; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, errors: ['sectionsJson debe ser un objeto {"idDeSeccion": "texto"}.'], sections: {} };
  const known = new Map(template.sections.map(x => [x.id, x]));
  const unknown = Object.keys(obj).filter(k => !known.has(k));
  if (unknown.length) errors.push(`Secciones que no existen en la plantilla: ${unknown.join(', ')}. Usa solo: ${[...known.keys()].join(', ')}.`);
  const sections = {};
  template.sections.forEach(sec => {
    const text = clean(Array.isArray(obj[sec.id]) ? obj[sec.id].join('\n') : obj[sec.id], MAX_SECTION_CHARS);
    if (!text) { if (sec.required) errors.push(`Falta la sección obligatoria "${sec.label}" (${sec.id}).`); return; }
    if (sec.kind === 'steps') {
      const bad = lines(text).map((l, i) => ({ l, i })).filter(({ l }) => { const p = l.split('|'); return p.length < 2 || !p[0].trim() || !p.slice(1).join('|').trim(); });
      if (bad.length) errors.push(`"${sec.label}": cada paso debe ser "acción | resultado esperado" (revisa la(s) línea(s) ${bad.map(b => b.i + 1).join(', ')}).`);
    }
    if (sec.kind === 'table') {
      const rows = tableRows(text);
      if (rows.length < 2) errors.push(`"${sec.label}": la tabla necesita una fila de encabezado y al menos una fila de datos ("| col | col |" por línea).`);
      else {
        const width = rows[0].length;
        const bad = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.length !== width);
        if (width < 2) errors.push(`"${sec.label}": la tabla necesita al menos 2 columnas.`);
        if (bad.length) errors.push(`"${sec.label}": todas las filas deben tener ${width} columnas como el encabezado (revisa la(s) fila(s) ${bad.map(b => b.i + 1).join(', ')}).`);
      }
    }
    if (sec.kind === 'gherkin' || sec.kind === 'feature') {
      const ls = lines(text);
      const bad = ls.map((l, i) => ({ l, i })).filter(({ l }) => !GHERKIN_RX.test(l));
      if (bad.length) errors.push(`"${sec.label}": cada línea debe empezar con Dado, Cuando, Entonces o Y (línea(s) ${bad.map(b => b.i + 1).join(', ')}).`);
      // Each scenario ("Escenario 1. …") must have its own Dado, Cuando and Entonces; without
      // scenario titles the whole section counts as one scenario.
      const blocks = [];
      ls.forEach(l => { if (/^(escenario|esquema|scenario)/i.test(l) || !blocks.length) blocks.push({ title: l, lines: [] }); blocks[blocks.length - 1].lines.push(l); });
      // Blocks with no clause at all (only tags or a feature title) are not scenarios.
      const incomplete = blocks.filter(bk => bk.lines.some(l => /^(dado|cuando|entonces|y|pero|given|when|then|and|but)\b/i.test(l))).filter(bk => {
        const has = (rx) => bk.lines.some(l => rx.test(l));
        return !has(/^(dado|given)\b/i) || !has(/^(cuando|when)\b/i) || !has(/^(entonces|then)\b/i);
      });
      if (!ls.some(l => /^(dado|given)\b/i.test(l))) errors.push(`"${sec.label}": no hay ningún escenario con Dado / Cuando / Entonces.`);
      else if (incomplete.length) errors.push(`"${sec.label}": cada escenario necesita al menos un Dado, un Cuando y un Entonces (revisa: ${incomplete.map(bk => bk.title.slice(0, 40)).join(' · ')}).`);
    }
    sections[sec.id] = text;
  });
  (template.requireOneOf || []).forEach(group => {
    if (!group.some(id => sections[id])) {
      const labels = group.map(id => known.get(id)?.label || id);
      errors.push(`Llena al menos una de estas secciones: ${labels.join(' o ')}.`);
    }
  });
  return { ok: errors.length === 0, errors, sections };
}

// ── ADF (Jira's rich text) ──
const txt = (t, marks) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const para = (t) => ({ type: 'paragraph', content: t ? [txt(t)] : [] });
const heading = (t) => ({ type: 'heading', attrs: { level: 3 }, content: [txt(t)] });
const cell = (tag, t) => ({ type: tag, content: [para(t)] });

/** Builds the Jira description (ADF) of a validated suggestion, section by section. */
export function sectionsToAdf(template, sections) {
  const content = [];
  template.sections.forEach(sec => {
    const text = sections[sec.id];
    if (!text) return;
    if (sec.kind === 'field') {
      const [first, ...rest] = lines(text);
      content.push({ type: 'paragraph', content: [txt(`${sec.label}: `, [{ type: 'strong' }]), txt(first || '')] });
      rest.forEach(l => content.push(para(l)));
      return;
    }
    content.push(heading(sec.label));
    const ls = lines(text);
    if (sec.kind === 'text') ls.forEach(l => content.push(para(l)));
    if (sec.kind === 'table') {
      const [head, ...body] = tableRows(text);
      content.push({ type: 'table', attrs: { isNumberColumnEnabled: false, layout: 'default' }, content: [
        { type: 'tableRow', content: head.map(h => cell('tableHeader', h)) },
        ...body.map(r => ({ type: 'tableRow', content: head.map((_, j) => cell('tableCell', r[j] || '')) }))
      ] });
    }
    if (sec.kind === 'feature') content.push({ type: 'codeBlock', attrs: { language: 'gherkin' }, content: [txt(String(text).replace(/\n{3,}/g, '\n\n'))] });
    if (sec.kind === 'list') content.push({ type: 'bulletList', content: ls.map(l => ({ type: 'listItem', content: [para(l.replace(/^[-*•]\s*|^\d+[.)]\s*/, ''))] })) });
    if (sec.kind === 'gherkin') ls.forEach(l => {
      // Examples tables and tags stay as plain lines; clauses get their keyword in bold.
      if (/^[|@]/.test(l)) { content.push(para(l)); return; }
      const m = l.match(/^(\S+)\s*(.*)$/);
      content.push({ type: 'paragraph', content: [txt(`${m[1]} `, [{ type: 'strong' }]), ...(m[2] ? [txt(m[2])] : [])] });
    });
    if (sec.kind === 'steps') {
      const rows = ls.map((l, i) => { const [a, ...rest] = l.split('|'); return { type: 'tableRow', content: [cell('tableCell', String(i + 1)), cell('tableCell', a.trim().replace(/^\d+[.)]\s*/, '')), cell('tableCell', rest.join('|').trim())] }; });
      content.push({ type: 'table', attrs: { isNumberColumnEnabled: false, layout: 'default' }, content: [{ type: 'tableRow', content: [cell('tableHeader', '#'), cell('tableHeader', 'Acción'), cell('tableHeader', 'Resultado esperado')] }, ...rows] });
    }
  });
  return { type: 'doc', version: 1, content: content.length ? content : [para('')] };
}

/** Bug draft for the "Reportar bug" form of Test Pulse, from validated bug sections. */
export function bugDraftOf(sections) {
  return {
    actual: sections.actual || '', expected: sections.esperado || '', precondition: sections.precondicion || '',
    steps: lines(sections.pasos).map((l, i) => `${i + 1}. ${l.replace(/^\d+[.)]\s*/, '')}`).join('\n'),
    testData: sections.datos || '', frequency: sections.frecuencia || ''
  };
}

/** Plain-text view of a template, given to the agent so it knows the exact sections. */
export function templateForAgent(kind, template) {
  const KIND_HELP = {
    field: 'una línea corta (solo el valor, sin repetir la etiqueta)', text: 'texto libre', list: 'una viñeta por línea',
    steps: 'una línea por paso con el formato "acción | resultado esperado"',
    table: 'tabla: primera línea el encabezado y una línea por fila, celdas separadas por | (ej. "| Tarjeta | Monto | Resultado_Esperado |"); todas las filas con las mismas columnas',
    gherkin: 'una línea por cláusula empezando con Dado / Cuando / Entonces / Y; escenarios numerados "Escenario 1. Título"',
    feature: 'bloque Gherkin: Feature / Scenario (o Scenario Outline) / Given / When / Then / And con Scenario Outline y SIEMPRE Examples con su tabla | col | col | (incluye Resultado_Esperado y mínimo 3 filas de datos)'
  };
  return {
    kind, title: AREX_KIND_LABELS[kind], guidance: template.guidance,
    sections: template.sections.map(x => ({ id: x.id, label: x.label, required: x.required, format: KIND_HELP[x.kind], hint: x.hint })),
    ...(template.requireOneOf ? { atLeastOneOf: template.requireOneOf } : {}),
    // v6.2.0: how a test-case title must look (Test Pulse rejects titles that break it).
    ...(kind === 'case' ? { titleRule: TITLE_RULE_FOR_AGENT } : {}),
    howToSave: 'Llama a la acción "Guardar sugerencia de AREX" con issueKey, kind y sectionsJson = objeto JSON {"<id>": "<texto>"} usando EXACTAMENTE los ids de arriba. Si Test Pulse responde con errores, corrígelos y vuelve a guardar.'
  };
}

// ───────────── v5.7.2: what AREX reads, always the same way ─────────────
// Before, the agent read the case through a text converter that dropped code blocks, so it never
// saw the Gherkin (Feature / Scenario Outline / Examples) and wrote new scenarios every time.
// Now the description is read with code blocks and tables intact, and Test Pulse itself sorts
// the current content into the template sections (deterministic), so the agent REFINES what is
// there instead of starting over.

const inlineText = (nodes) => (Array.isArray(nodes) ? nodes : []).map(n => {
  if (!n) return '';
  if (n.type === 'text') return n.text || '';
  if (n.type === 'hardBreak') return '\n';
  if (n.type === 'mention') return n.attrs?.text || '@usuario';
  if (n.type === 'emoji') return n.attrs?.text || n.attrs?.shortName || '';
  if (n.type === 'inlineCard') return n.attrs?.url || '';
  if (n.type === 'status') return n.attrs?.text || '';
  return inlineText(n.content);
}).join('');

const rowsOfTable = (node) => (node.content || []).map(row => (row.content || []).map(c => blockText(c).replace(/\n+/g, ' ').trim()));
const tableText = (rows) => rows.map(r => `| ${r.join(' | ')} |`).join('\n');

/** Plain text of any ADF node, keeping code blocks and tables readable. */
function blockText(node) {
  if (!node) return '';
  switch (node.type) {
    case 'paragraph': case 'heading': return inlineText(node.content);
    case 'codeBlock': return inlineText(node.content);
    case 'table': return tableText(rowsOfTable(node));
    case 'bulletList': return (node.content || []).map(i => `- ${blockText(i)}`).join('\n');
    case 'orderedList': return (node.content || []).map((i, k) => `${k + 1}. ${blockText(i)}`).join('\n');
    case 'rule': return '---';
    default: return (node.content || []).map(blockText).filter(Boolean).join('\n');
  }
}

/** Full description for the agent: code blocks fenced as ```gherkin, tables as | rows |. */
export function adfToAgentText(adf) {
  if (!adf) return '';
  if (typeof adf === 'string') return adf;
  return (adf.content || []).map(n => (n.type === 'codeBlock' ? `\`\`\`${n.attrs?.language || ''}\n${inlineText(n.content)}\n\`\`\`` : blockText(n)))
    .filter(t => t !== '').join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000);
}

const norm = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Sorts the current description into the template sections. Recognises "Etiqueta: valor"
 * paragraphs, headings named like a section (the blocks under them go to that section), the
 * Gherkin code block, a steps table (# | Acción | Resultado) and data tables.
 * Returns { sections: { id: text }, unsorted: string } — the same input always gives the same output.
 */
export function parseCurrentSections(template, adf) {
  const out = {};
  const unsorted = [];
  if (!adf || typeof adf !== 'object') return { sections: out, unsorted: typeof adf === 'string' ? adf : '' };
  const byLabel = (label) => {
    const n = norm(label);
    if (!n) return null;
    return template.sections.find(x => norm(x.label) === n || norm(x.id) === n || norm(x.label).split(' ')[0] === n.split(' ')[0] && n.split(' ').length <= 3 && norm(x.label).startsWith(n)) || null;
  };
  const put = (sec, text) => { if (!sec || !String(text).trim()) return; out[sec.id] = out[sec.id] ? `${out[sec.id]}\n${text}` : String(text).trim(); };
  let current = null; // section opened by a heading
  for (const node of adf.content || []) {
    if (node.type === 'heading') { current = byLabel(inlineText(node.content)); if (!current) unsorted.push(inlineText(node.content)); continue; }
    if (node.type === 'codeBlock') {
      const sec = template.sections.find(x => x.kind === 'feature' && !out[x.id]) || (current && current.kind === 'feature' ? current : null);
      if (sec) put(sec, inlineText(node.content)); else unsorted.push(inlineText(node.content));
      current = null;
      continue;
    }
    if (node.type === 'table') {
      const rows = rowsOfTable(node);
      const head = (rows[0] || []).map(norm);
      const stepsSec = template.sections.find(x => x.kind === 'steps');
      const looksSteps = head.length >= 2 && head.some(h => /accion|paso|step/.test(h)) && head.some(h => /resultado|esperado|expected/.test(h));
      if (looksSteps && stepsSec) {
        const ia = head.findIndex(h => /accion|paso|step/.test(h));
        const ir = head.findIndex(h => /resultado|esperado|expected/.test(h));
        put(stepsSec, rows.slice(1).map(r => `${r[ia] || ''} | ${r[ir] || ''}`).join('\n'));
      } else {
        const sec = (current && current.kind === 'table' ? current : null) || template.sections.find(x => x.kind === 'table' && !out[x.id]);
        if (sec) put(sec, tableText(rows)); else unsorted.push(tableText(rows));
      }
      current = null;
      continue;
    }
    if (node.type === 'paragraph') {
      const text = inlineText(node.content);
      const m = text.match(/^\s*([^:\n]{2,45}):\s*([\s\S]*)$/);
      const sec = m ? byLabel(m[1]) : null;
      // A short "Etiqueta: valor" field ends there; a text / list label keeps collecting below.
      if (sec) { current = sec.kind === 'field' ? null : sec; put(sec, m[2]); continue; }
    }
    const text = blockText(node);
    if (current && !['feature', 'table'].includes(current.kind)) put(current, node.type === 'bulletList' || node.type === 'orderedList' ? text.replace(/^(- |\d+\. )/gm, '') : text);
    else if (text.trim()) unsorted.push(text);
  }
  return { sections: out, unsorted: unsorted.join('\n').trim().slice(0, 8000) };
}

/** Number of scenarios of a Gherkin text and of data rows of a table / Examples. */
const countScenarios = (t) => lines(t).filter(l => /^(escenario|esquema|scenario)/i.test(l)).length;
const countDataRows = (t) => Math.max(0, lines(t).filter(l => l.startsWith('|') && !/^[|\s:-]+$/.test(l)).length - 1);

/**
 * A refinement must not lose what the case already had: fewer scenarios or fewer data rows than
 * today is rejected (the agent may add, reword or fix, not drop).
 */
export function lostContentErrors(template, before, after) {
  const errors = [];
  template.sections.forEach(sec => {
    const b = before[sec.id];
    if (!b) return;
    const a = after[sec.id] || '';
    if (!a.trim()) { errors.push(`La sección "${sec.label}" ya tenía contenido en el caso: no la dejes vacía (mejórala o conserva lo que hay).`); return; }
    if (sec.kind === 'feature' || sec.kind === 'gherkin') {
      if (countScenarios(a) < countScenarios(b)) errors.push(`"${sec.label}": el caso tiene ${countScenarios(b)} escenario(s) y la propuesta ${countScenarios(a)}. No elimines escenarios existentes.`);
      if (countDataRows(a) < countDataRows(b)) errors.push(`"${sec.label}": los Examples tenían ${countDataRows(b)} fila(s) de datos y la propuesta ${countDataRows(a)}. Conserva las filas existentes.`);
    }
    if (sec.kind === 'table' && countDataRows(a) < countDataRows(b)) errors.push(`"${sec.label}": la tabla tenía ${countDataRows(b)} fila(s) de datos y la propuesta ${countDataRows(a)}. Conserva las filas existentes.`);
    if (sec.kind === 'steps' && lines(a).length < lines(b).length) errors.push(`"${sec.label}": el caso tiene ${lines(b).length} paso(s) y la propuesta ${lines(a).length}. No elimines pasos existentes.`);
  });
  return errors;
}

/**
 * v7.7.3 — a refinement keeps the case's FORMAT. A BDD case (it already has a Feature /
 * Scenario section) must not grow "Pasos (Tradicional)" or a separate "Tabla de datos": its data
 * variants go into the Examples of the Scenario Outline. A Traditional case (steps, no BDD) must
 * not grow a BDD section. Before this check AREX could add steps to a BDD case (seen on a
 * performance case), which the team then had to undo by hand.
 *
 * @param {Object} template - Case template ({ sections: [{ id, label, kind }] }).
 * @param {Object} before - Current sections by id.
 * @param {Object} after - Proposed sections by id.
 * @returns {string[]} Errors for the agent (empty when the format is kept).
 */
export function formatChangeErrors(template, before, after) {
  const has = (obj, kind) => template.sections.filter(x => x.kind === kind).some(x => String(obj?.[x.id] || '').trim());
  const added = (kind) => template.sections.filter(x => x.kind === kind && !String(before?.[x.id] || '').trim() && String(after?.[x.id] || '').trim());
  const errors = [];
  const wasBdd = has(before, 'feature');
  const wasTraditional = has(before, 'steps');
  if (wasBdd && !wasTraditional) {
    added('steps').forEach(x => errors.push(`El caso está en formato BDD: no agregues "${x.label}". Conserva el Scenario / Scenario Outline y deja esa sección vacía.`));
    added('table').forEach(x => errors.push(`El caso está en formato BDD: las variantes de datos van en los Examples del Scenario Outline, no en "${x.label}". Deja esa sección vacía.`));
  }
  if (wasTraditional && !wasBdd) {
    added('feature').forEach(x => errors.push(`El caso está en formato Tradicional: no agregues "${x.label}". Las variantes van en la Tabla de datos.`));
  }
  return errors;
}

/**
 * v7.8.0 — every test case carries its TEST DATA as a table. Before, the template and the rules
 * said "si hay variantes" and the agent decided there were none, so cases such as a negative
 * BIN check were born as a single Scenario with no data at all (seen on CUQ-8964).
 * - BDD case (it has a Feature / Scenario section): a Scenario Outline with Examples and at least
 *   MIN_DATA_ROWS data rows (the header row does not count).
 * - Traditional case (it has steps): the "Tabla de datos" section with at least MIN_DATA_ROWS rows.
 * Sections a project removed from its template are not required (the check only uses the kinds
 * the template still has).
 *
 * @param {Object} template - Case template ({ sections: [{ id, label, kind }] }).
 * @param {Object} sections - Proposed sections by id.
 * @returns {string[]} Errors for the agent (empty when the data table is there).
 */
export const MIN_DATA_ROWS = 2;
export function missingDataErrors(template, sections) {
  const of = (kind) => template.sections.filter(x => x.kind === kind);
  const filled = (list) => list.filter(x => String(sections?.[x.id] || '').trim());
  const errors = [];
  const features = filled(of('feature'));
  const steps = filled(of('steps'));
  if (features.length) {
    const rows = features.reduce((n, x) => n + countDataRows(sections[x.id]), 0);
    const hasExamples = features.some(x => /^\s*(examples|ejemplos)\s*:/im.test(sections[x.id]));
    if (!hasExamples || rows < MIN_DATA_ROWS) {
      errors.push(`"${features[0].label}": todo caso BDD lleva sus datos de prueba en tabla. Usa Scenario Outline con <parametros> y Examples con al menos ${MIN_DATA_ROWS} filas de datos (mejor 3 o más) y la columna Resultado_Esperado. Para un negativo o un límite, las filas son las variantes de ese mismo tipo (p. ej. distintos valores que incumplen la regla). Si un valor no está en la historia ni en el documento, escribe "Pendiente de definición" en la celda.`);
    }
  } else if (steps.length) {
    const tables = of('table');
    if (tables.length) {
      const rows = tables.reduce((n, x) => n + countDataRows(sections?.[x.id]), 0);
      if (rows < MIN_DATA_ROWS) errors.push(`"${tables[0].label}": todo caso Tradicional lleva su tabla de datos con al menos ${MIN_DATA_ROWS} filas (mejor 3 o más) y la columna Resultado_Esperado. Si un valor no está en la historia ni en el documento, escribe "Pendiente de definición" en la celda.`);
    }
  }
  return errors;
}

// v5.7.3: refining keeps the case's coverage type. A happy path case only gets happy path
// variants; negative and edge cases belong in their own cases (created from the story).
const COVERAGE_TAGS = ['@happy_path', '@negative', '@edge_case'];
const coverageTagsOf = (text) => COVERAGE_TAGS.filter(t => String(text || '').toLowerCase().includes(t));

/** Errors when a refinement adds a coverage tag the case did not have (e.g. @negative to a happy path). */
export function coverageChangeErrors(before, after) {
  const was = new Set(Object.values(before || {}).flatMap(coverageTagsOf));
  if (!was.size) return [];
  const added = [...new Set(Object.values(after || {}).flatMap(coverageTagsOf))].filter(t => !was.has(t));
  return added.length
    ? [`El caso es de cobertura ${[...was].join(', ')} y la propuesta agrega ${added.join(', ')}. Al refinar se conserva el tipo de cobertura: las variantes nuevas deben ser del mismo tipo. Si falta otra cobertura, recomiéndala en tu respuesta (se crea como caso aparte desde la historia).`]
    : [];
}

// ───────────── v5.8.0: generate test cases from a story (a batch) ─────────────
// Here — and only here — the coverage is mixed: AREX proposes happy path, negative and edge /
// limit cases for a story, EACH AS ITS OWN CASE with one coverage type. Test Pulse checks the
// batch before keeping it, and a person picks which ones to create and in which folder.

export const AREX_CASES_PROP = 'testpulse-arex-cases';
export const COVERAGES = { happy: { label: 'Happy path', tag: '@happy_path' }, negative: { label: 'Negativo', tag: '@negative' }, edge: { label: 'Borde / límite', tag: '@edge_case' } };
const MAX_BATCH = 20;
const COVERAGE_ALIASES = { happy: 'happy', happy_path: 'happy', feliz: 'happy', positivo: 'happy', negative: 'negative', negativo: 'negative', test_to_fail: 'negative', edge: 'edge', edge_case: 'edge', borde: 'edge', limite: 'edge', boundary: 'edge' };
const coverageOf = (v) => COVERAGE_ALIASES[norm(v).replace(/ /g, '_')] || null;

/**
 * Validates a batch of proposed cases. `raw` is the JSON (string or array) sent by the agent:
 * [{ summary, coverage, sections: { id: text } }]. `existing` are the titles of the cases the story
 * already has. Returns { ok, errors, cases } with cleaned cases (coverage tag added to "etiquetas").
 */
export function validateCaseBatch(template, raw, existing = [], options = {}) {
  // v7.9.0 ("Completar cobertura"): `coverageAcrossStory` = the three coverage types are checked
  // later against the story's existing cases + this batch (arexCoverage.coverageErrors), not in
  // every batch; an EMPTY batch is then valid (the story may already be fully covered).
  const { coverageAcrossStory = false } = options;
  let list = raw;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (_) { return { ok: false, errors: ['casesJson no es un JSON válido. Envía un arreglo [{"summary": "...", "coverage": "happy|negative|edge", "sections": {"id": "texto"}}].'], cases: [] }; }
  }
  if (coverageAcrossStory && Array.isArray(list) && list.length === 0) return { ok: true, errors: [], cases: [] };
  if (!Array.isArray(list) || list.length === 0) return { ok: false, errors: ['casesJson debe ser un arreglo con al menos un caso.'], cases: [] };
  if (list.length > MAX_BATCH) return { ok: false, errors: [`Máximo ${MAX_BATCH} casos por propuesta; divide la historia o prioriza.`], cases: [] };
  const errors = [];
  const seen = new Set((existing || []).map(norm));
  const cases = [];
  list.forEach((c, i) => {
    const name = `Caso ${i + 1}${c?.summary ? ` (${String(c.summary).slice(0, 50)})` : ''}`;
    const summary = clean(c?.summary, 255);
    if (!summary) { errors.push(`${name}: falta el título (summary).`); return; }
    if (seen.has(norm(summary))) errors.push(`${name}: ya existe un caso con ese título en la historia o en esta propuesta. No dupliques casos.`);
    // v6.2.0: titles follow the team's rule (short, "[Módulo] comportamiento + condición").
    const advice = titleAdvice(summary);
    if (!advice.ok) errors.push(`${name}: el título no sigue el estándar. ${advice.warnings.join(' ')} Usa "[Módulo] comportamiento + condición clave" y pasa la lista de lo que se valida a los pasos o la tabla de datos.`);
    seen.add(norm(summary));
    const coverage = coverageOf(c?.coverage);
    if (!coverage) { errors.push(`${name}: coverage debe ser happy, negative o edge.`); return; }
    const sections = { ...(c?.sections && typeof c.sections === 'object' ? c.sections : {}) };
    // The coverage tag is set by Test Pulse, so the case always says what it covers.
    const tagSec = template.sections.find(x => x.id === 'etiquetas');
    if (tagSec) {
      const others = coverageTagsOf(sections.etiquetas).filter(t => t !== COVERAGES[coverage].tag);
      if (others.length) errors.push(`${name}: es de cobertura ${COVERAGES[coverage].label} pero sus etiquetas incluyen ${others.join(', ')}. Un caso tiene un solo tipo de cobertura.`);
      if (!coverageTagsOf(sections.etiquetas).includes(COVERAGES[coverage].tag)) sections.etiquetas = [COVERAGES[coverage].tag, sections.etiquetas].filter(Boolean).join('\n');
    }
    const check = validateSections(template, sections);
    check.errors.forEach(e => errors.push(`${name}: ${e}`));
    // v7.8.0: the data table is mandatory (Examples in BDD, Tabla de datos in Tradicional).
    missingDataErrors(template, check.sections).forEach(e => errors.push(`${name}: ${e}`));
    // v7.9.0: what the case says it covers (RN / escenarios) and, for a case of the same type as
    // an existing one, the different condition it validates. Checked in arexCoverage.js.
    cases.push({
      summary, coverage, sections: check.sections,
      covers: Array.isArray(c?.covers) ? c.covers.map(x => clean(x, 60)).filter(Boolean).slice(0, 30) : (c?.covers ? [clean(c.covers, 300)] : []),
      ...(c?.diferencia ? { diferencia: clean(c.diferencia, 400) } : {})
    });
  });
  const kinds = new Set(cases.map(c => c.coverage));
  const missing = coverageAcrossStory ? [] : Object.keys(COVERAGES).filter(k => !kinds.has(k)).map(k => COVERAGES[k].label);
  if (missing.length) errors.push(`La propuesta debe cubrir los tres tipos: falta ${missing.join(' y ')}. Happy path por escenario, un negativo por cada regla que pueda incumplirse y borde / límite por cada límite (montos, fechas, cantidades).`);
  return { ok: errors.length === 0, errors, cases };
}

/** v5.8.1 — data rows (tables + Examples) of a set of sections: to tell how many variants a refinement added. */
export function dataRowCount(template, sections) {
  return template.sections.filter(x => ['table', 'feature', 'gherkin'].includes(x.kind)).reduce((n, x) => n + countDataRows(sections?.[x.id]), 0);
}

// ───────────── v5.9.0: Documento revisado → Backlog (épica + historias, o una historia) ─────────────
// After a document is reviewed (02 Diseñar), AREX reads the SOURCE document (Confluence or Google
// Drive) and proposes the backlog: an epic with its child stories, or a single story when the
// change is small. Everything is created in the SAME Jira project as a DRAFT (label below), to be
// refined (Definition of Ready) before test cases are generated. Its static analysis is the
// document's findings report, already closed when the backlog is generated.

// v5.10.0: what is generated from a REVIEWED document already passed its static analysis (the
// findings report, in 02 Diseñar). It is born pending REFINEMENT against the Definition of Ready.
export const DRAFT_LABEL = 'tp-pendiente-refinamiento';
export const GENERATED_LABEL = 'tp-generado-de-documento';
const MAX_BACKLOG_STORIES = 15;

/** 'confluence' | 'drive' | null — where the source document lives. */
export function sourceKind(url) {
  const u = String(url || '').trim();
  if (!/^https:\/\//i.test(u)) return null;
  if (/^https:\/\/(docs|drive)\.google\.com\//i.test(u)) return 'drive';
  if (/\.atlassian\.net\/wiki\//i.test(u) || /\/wiki\/spaces\//i.test(u)) return 'confluence';
  return null;
}

/**
 * Rules a reviewed document must meet before AREX may generate backlog from it.
 * `generated` is the record of a previous generation ({ status: 'created', keys }) or null.
 * Returns { ok, reasons[] } — the reasons are shown on the disabled button.
 */
export function backlogGate(deliverable, generated, hasFile = false) {
  const reasons = [];
  const d = deliverable || {};
  // v5.18.0: a document in construction marked "Revisado" also qualifies (its last round had no
  // open findings, which is what "Revisado" requires).
  const reviewedConstruction = d.kind === 'construction' && d.docState === 'reviewed';
  if (d.kind !== 'findings' && !reviewedConstruction) reasons.push(d.kind === 'construction' ? 'El documento en construcción debe estar marcado como "Revisado" (última ronda sin hallazgos abiertos).' : 'Solo aplica a documentos revisados (reportes de hallazgos).');
  // v5.13.0: an uploaded file of the document also counts as its source.
  if (!sourceKind(d.sourceUrl) && !hasFile) reasons.push('Falta el documento revisado: liga su enlace (Confluence o Google Drive) con "Editar" o carga el archivo.');
  if (!reviewedConstruction && d.status !== 'delivered') reasons.push('La revisión debe estar en estado "Entregado".');
  const totals = d.report?.totals;
  if (reviewedConstruction) { /* findings come from the AREX rounds: none open */ }
  else if (!totals) reasons.push('Lee el reporte de hallazgos ("Volver a leer") para conocer los hallazgos abiertos.');
  else if (Number(totals.open) > 0) {
    const by = totals.openByImpact || {};
    const serious = (Number(by['Crítico']) || 0) + (Number(by['Alto']) || 0);
    reasons.push(`Hay ${totals.open} hallazgo${totals.open === 1 ? '' : 's'} abierto${totals.open === 1 ? '' : 's'}${serious ? ` (${serious} crítico${serious === 1 ? '' : 's'} / alto${serious === 1 ? '' : 's'})` : ''}: deben cerrarse antes de generar el backlog.`);
  }
  if (generated && generated.status === 'created') reasons.push(`El backlog de este documento ya se generó (${(generated.keys || []).join(', ')}).`);
  return { ok: reasons.length === 0, reasons };
}

/**
 * Validates the backlog proposal of AREX:
 *   { type: 'epic', epic: { summary, sections }, stories: [{ summary, sections }] }
 *   { type: 'story', story: { summary, sections } }
 * against the project's epic and story templates. Returns { ok, errors, proposal }.
 */
export function validateBacklogProposal(templates, raw) {
  let p = raw;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch (_) { return { ok: false, errors: ['proposalJson no es un JSON válido.'], proposal: null }; }
  }
  if (!p || typeof p !== 'object') return { ok: false, errors: ['proposalJson debe ser un objeto.'], proposal: null };
  const type = p.type === 'story' ? 'story' : p.type === 'epic' ? 'epic' : null;
  if (!type) return { ok: false, errors: ['type debe ser "epic" (épica con sus historias) o "story" (una sola historia).'], proposal: null };
  const errors = [];
  const one = (item, kind, name) => {
    const summary = clean(item?.summary, 255);
    if (!summary) errors.push(`${name}: falta el título (summary).`);
    const check = validateSections(templates[kind], item?.sections || {});
    check.errors.forEach(e => errors.push(`${name}: ${e}`));
    return { summary, sections: check.sections };
  };
  if (type === 'epic') {
    const epic = one(p.epic, 'epic', 'Épica');
    const list = Array.isArray(p.stories) ? p.stories : [];
    if (list.length > MAX_BACKLOG_STORIES) errors.push(`Máximo ${MAX_BACKLOG_STORIES} historias por épica en una propuesta.`);
    const seen = new Set();
    const stories = list.slice(0, MAX_BACKLOG_STORIES).map((st, i) => {
      const item = one(st, 'story', `Historia ${i + 1}${st?.summary ? ` (${String(st.summary).slice(0, 40)})` : ''}`);
      // v6.0.0: who builds it — "interno" (Liverpool's development team) or "proveedor" (validation
      // story of what a provider such as Enactor delivers, for reception tests). '' when not said.
      // ("enactor", the 6.0.0 value, still means "proveedor".)
      const team = norm(st?.team || st?.equipo);
      item.team = /^(proveedor|enactor|vendor)/.test(team) ? 'proveedor' : team.startsWith('intern') ? 'interno' : '';
      if (item.summary && seen.has(norm(item.summary))) errors.push(`Historia ${i + 1}: título duplicado.`);
      seen.add(norm(item.summary));
      return item;
    });
    return { ok: errors.length === 0, errors, proposal: { type, epic, stories } };
  }
  const story = one(p.story, 'story', 'Historia');
  return { ok: errors.length === 0, errors, proposal: { type, story } };
}

/** Plain text of a Confluence storage-format body (for the agent to read the document). */
export function storageToText(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(p|div|h[1-6]|li|tr|br)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ').replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ───────────── v5.19.0: generate (or complete) the stories of an EPIC ─────────────
// After an epic is refined it may need more stories than it has. AREX proposes the missing ones
// (never duplicating the epic's current children); a person chooses which to create.
const MAX_EPIC_STORIES = 15;
export const AREX_STORIES_PROP = 'testpulse-arex-stories';

/** Validates [{ summary, sections }] against the story template; no duplicates of `existing`. */
export function validateStoryBatch(storyTemplate, raw, existing = []) {
  let list = raw;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (_) { return { ok: false, errors: ['storiesJson no es un JSON válido. Envía un arreglo [{"summary": "...", "sections": {"id": "texto"}}].'], stories: [] }; }
  }
  if (!Array.isArray(list) || !list.length) return { ok: false, errors: ['storiesJson debe ser un arreglo con al menos una historia.'], stories: [] };
  if (list.length > MAX_EPIC_STORIES) return { ok: false, errors: [`Máximo ${MAX_EPIC_STORIES} historias por propuesta.`], stories: [] };
  const errors = [];
  const seen = new Set((existing || []).map(norm));
  const stories = list.map((st, i) => {
    const name = `Historia ${i + 1}${st?.summary ? ` (${String(st.summary).slice(0, 50)})` : ''}`;
    const summary = clean(st?.summary, 255);
    if (!summary) errors.push(`${name}: falta el título (summary).`);
    else if (seen.has(norm(summary))) errors.push(`${name}: la épica ya tiene una historia con ese título (o se repite en la propuesta). No dupliques historias.`);
    seen.add(norm(summary));
    const check = validateSections(storyTemplate, st?.sections || {});
    check.errors.forEach(e => errors.push(`${name}: ${e}`));
    return { summary, sections: check.sections };
  });
  return { ok: errors.length === 0, errors, stories };
}
