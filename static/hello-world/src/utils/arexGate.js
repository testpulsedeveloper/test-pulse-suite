/**
 * arexGate.js — rules a reviewed document must meet before AREX 5.0 may generate its backlog
 * (v5.9.0). Same rules as the server (src/utils/arexTemplates.js › backlogGate), used here to
 * enable the ✨ button and to tell why it is disabled. The server checks again before saving
 * and before creating.
 */
export function sourceKind(url) {
  const u = String(url || '').trim();
  if (!/^https:\/\//i.test(u)) return null;
  if (/^https:\/\/(docs|drive)\.google\.com\//i.test(u)) return 'drive';
  if (/\.atlassian\.net\/wiki\//i.test(u) || /\/wiki\/spaces\//i.test(u)) return 'confluence';
  return null;
}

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
