# Retiro del diseño anterior (vista clásica 4.x)

**Estado (fase 4 hecha en v8.0.3, 2026-12-15):** Test Pulse 5.0 es el **único** diseño para todos los proyectos y
todas las personas. Ya no existe forma de volver a la vista anterior:

- Se borró `utils/designFlag.js`; los nombres de las pestañas viven en `utils/tabLabels.js`.
- Se quitó el menú «Diseño 5.0 / Volver a la vista anterior» de la barra superior.
- En Configuración › Acceso y estado el interruptor se cambió por la etiqueta **FIJO**.
- El resolver `setNewDesignEnabled` rechaza apagar el diseño (pestañas viejas aún podrían llamarlo).

Este documento es el inventario para borrar el código anterior por fases sin romper nada.

## Cómo estaba armado (v8.0.0, antes de borrar)

Las vistas clásicas son también el "contenedor" de las 5.0: calculan estado y datos (hooks,
filtros, paginación) y, si `ctx.newDesign`, devuelven la vista 5.0 pasándole ese estado en `d={...}`.
Por eso **no se pueden borrar los archivos completos**: hay que conservar la parte de arriba
(hooks y cálculos que usa la 5.0) y quitar solo el JSX clásico que viene después del `return`.

| Archivo | Líneas | Punto de corte | Código clásico aprox. |
|---|---|---|---|
| `views/ExecutionView.jsx` | 3 610 | `if (ctx.newDesign) return <ExecutionView5 …>` (l. ~454) | ~3 100 líneas de JSX |
| `views/PlanningView.jsx` | 2 549 | `if (ctx.newDesign) return <PlanningView5 …>` (l. ~555) | ~2 000 |
| `views/ReportsView.jsx` | 6 176 | `if (ctx.newDesign) return <QualityView5 …>` (l. ~2 798) | ~3 300 (revisar antes el reporte ejecutivo y modales que la 5.0 todavía abra) |
| `views/LifecycleView.jsx` | 2 665 | `if (ctx.newDesign) return renderV5()` (l. ~2 613) | render clásico + 55 ramas `newDesign` |
| `views/SettingsView.jsx` | 4 516 | `ctx.newDesign ? (TP5_FORM_SECTIONS…) : (…)` (l. ~4 214) | formulario clásico + 28 ramas |
| `App.js` | 9 856 | 75 ramas `newDesign` / `!newDesign` | barra lateral de carpetas clásica, modal de caso clásico, menú de diseño, pestañas `TAB_LABELS.classic` |
| `index.css` | 4 403 | estilos `.tp-*` / clásicos | revisar con búsqueda de clases: parte la siguen usando componentes compartidos |
| Componentes con ramas | `TestCaseEditor`, `TestCaseInlineEdit`, `LifecycleTeamsCard`, `ArexKnowledgeCard`, `BugReport5`, `EnvDowntimeBar`… | ramas `v5` / `newDesign` | quitar la rama clásica |

En total se espera retirar **~10 000–12 000 líneas** y reducir el bundle principal (hoy > 1,2 MB).

## Fases propuestas

1. **Fase 1 — hecha (v8.0.0):** 5.0 fija, sin menú ni interruptor.
2. **Fase 2 — hecha (v8.0.1):** se borró la pantalla clásica de `ExecutionView` (3 610 → ~230
   líneas), `PlanningView` (2 549 → ~390) y `ReportsView` (6 176 → ~2 280), con los estados,
   funciones e imports que solo usaba. Quedan como la parte de datos de las vistas 5.0. Se comparó
   el HTML antes y después en 15 escenarios con datos inventados: idéntico.
   Funciones que solo tenía la pantalla clásica (la 5.0 ya no las mostraba):
   - Ejecución: enlace al comentario de Jira de donde salió un resultado automatizado.
   - Calidad: aviso «Fusible: suspender ciclo» por exceso de casos bloqueados (la 5.0 muestra el
     porcentaje y el límite de 10 %, sin ese aviso).
3. **Fase 3 — hecha (v8.0.2):** `newDesign` ya no existe en el código. `App.js` pasó de 9 856 a
   ~7 130 líneas, `LifecycleView` de 2 665 a ~2 480 y `SettingsView` de 4 516 a ~2 970. También se
   quitaron los estados y funciones que nadie leía y una consulta (`getTestCaseDetails`) que se
   hacía cada vez que se abría un caso del Repositorio sin usar la respuesta.
4. **Fase 4 — hecha (v8.0.3):** los componentes compartidos ya no tienen ramas `v5`; se borraron
   `CycleHealthCard`, `LifecycleTimeline` (sus reglas viven en `utils/timelineRules.js`) y dos logos
   sin uso. `index.css` pasó de 4 403 a ~2 250 líneas. Se compararon 40 pantallas con datos
   inventados, contenido y estilos calculados: solo cambió lo buscado (un aviso en
   Defectos, retirado en v8.0.4, y el bloque «Tablero del diseño anterior», que se quitó de Configuración).
   El consejo de título (v6.2.0) solo existía en el formulario clásico: ahora está en el de 5.0.
5. **Fase 5 — limpieza de datos:** `newDesignEnabled` en `testops-config` y la preferencia
   `tp_design_pref_v5` del navegador quedan sin efecto; se pueden dejar (no estorban) o borrar el
   resolver `setNewDesignEnabled` (y `logDesignChoice`, `saveBulkMapping`, `getBulkMapping`…, que ya
   ninguna pantalla llama) cuando ya no haya pestañas viejas abiertas.

## Riesgos y cómo cubrirlos

- **Estado compartido:** algo que solo parecía clásico lo usa la 5.0 por `ctx` o `d`. Borrar en
  fases chicas y compilar/probar cada pestaña (Inicio, Repositorio, Planeación, Ejecución, Calidad,
  Ciclo de vida, Configuración).
- **Modales comunes:** reportes ejecutivos, carga CSV, asignación, QR y evidencias se abren desde
  ambos diseños; revisar que la 5.0 no dependa del JSX que se borra.
- **Orden de hooks:** no borrar hooks que estén antes del `return` de la 5.0 sin revisar
  `tests/hooksOrder.test.js`.
