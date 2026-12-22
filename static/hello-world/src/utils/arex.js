/**
 * arex.js — opens AREX 5.0 (the Rovo agent of Test Pulse) from a ✨ button (v5.7.0).
 *
 * Uses Forge's `rovo.open` bridge with the agent declared in manifest.yml (key `arex-5`) and the
 * request already written. If Rovo cannot open from here (Rovo off for the site, or a module that
 * does not support it), the request is copied to the clipboard so the person pastes it in Rovo.
 * Returns 'opened' | 'copied' | 'failed'.
 */
import { rovo } from '@forge/bridge';

export const AREX_AGENT = { type: 'forge', agentKey: 'arex-5', agentName: 'AREX 5.0' };

export async function openArexChat(prompt) {
  try {
    await rovo.open({ ...AREX_AGENT, prompt });
    return 'opened';
  } catch (_) {
    try { await navigator.clipboard.writeText(prompt); return 'copied'; } catch (__) { return 'failed'; }
  }
}

/** Ready-made requests for each ✨ button. */
export const arexPrompts = {
  // v5.7.2: the same explicit request every time (read → refine keeping content → save).
  refineCase: (key) => `Refina el caso de prueba ${key}: léelo, conserva su contenido y formato, ajústalo a la plantilla del proyecto y guarda la sugerencia.`,
  refineIssue: (key, kindLabel) => `Refina la ${kindLabel} ${key}: léela, conserva su contenido, ajústala a la plantilla del proyecto y guarda la sugerencia.`,
  // v7.9.0 "Completar cobertura": only the cases the story is missing to cover 100% of its RN and
  // scenarios; existing cases that are wrong are flagged to refine (never rewritten here).
  completeCoverage: (key) => `Analiza la historia de usuario ${key} con sus RN y criterios de aceptación. Revisa su matriz de cobertura (coverageMatrix) y genera SOLO los casos que faltan para cubrir el 100% de las RN y escenarios (happy path, negativos y de borde / límite, cada uno como caso separado con la plantilla del proyecto), sin duplicar los existentes. Indica en cada caso qué RN y escenarios cubre. Si un caso existente está mal o incompleto, márcalo para refinar con su motivo. Guarda la propuesta.`,
  refineCaseBecause: (key, motivo) => `Refina el caso de prueba ${key}: léelo, conserva su contenido y formato, ajústalo a la plantilla del proyecto y corrige esto: ${motivo}. Guarda la sugerencia.`,
  // v8.26.0: English translation shown under the Spanish text of the bug panel.
  translateBug: (key) => `Traduce al inglés el bug ${key}: léelo, traduce fielmente el título y la descripción completa y guarda la traducción.`,
  bugFromRun: (key) => `Prepara el borrador de bug del Test Run fallido ${key} con la plantilla de bug del proyecto y guárdalo como sugerencia.`
};

/** Notification text for the result of openArexChat. */
export const arexOpenNotice = (result) => (result === 'opened'
  ? null
  : result === 'copied'
    ? { type: 'info', title: 'Petición copiada', description: 'No se pudo abrir Rovo desde aquí. Abre Rovo, elige el agente AREX 5.0 y pega la petición.' }
    : { type: 'error', title: 'No se pudo abrir AREX 5.0', description: 'Abre Rovo y elige el agente AREX 5.0.' });
