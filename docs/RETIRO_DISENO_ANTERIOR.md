# Retiro del diseño anterior (vista clásica 4.x)

**Estado (fase 2 hecha en v8.0.1, 2026-12-15):** Test Pulse 5.0 es el **único** diseño para todos los proyectos y
todas las personas. Ya no existe forma de volver a la vista anterior:

- `utils/designFlag.js`: `resolveNewDesign()` e `isProjectDesignOn()` devuelven siempre `true`;
  se ignoran el interruptor del proyecto (`newDesignEnabled`) y la preferencia personal del navegador.
- Se quitó el menú «Diseño 5.0 / Volver a la vista anterior» de la barra superior.
- En Configuración › Acceso y estado el interruptor se cambió por la etiqueta **FIJO**.
- El resolver `setNewDesignEnabled` rechaza apagar el diseño (pestañas viejas aún podrían llamarlo).

El código del diseño anterior **sigue en el repositorio pero ya no se ejecuta**. Este documento es
el inventario para borrarlo por fases sin romper nada.

## Cómo está armado hoy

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
3. **Fase 3 — App.js, LifecycleView y SettingsView:** reemplazar `newDesign` por `true` y
   simplificar cada rama (`newDesign ? A : B` → `A`, `!newDesign && …` → nada). Quitar `TAB_LABELS.classic`.
4. **Fase 4 — componentes y CSS:** quitar ramas `v5`/`newDesign` de componentes; borrar de
   `index.css` las clases que ya nadie usa.
5. **Fase 5 — limpieza de datos:** `newDesignEnabled` en `testops-config` y la preferencia
   `tp_design_pref_v5` del navegador quedan sin efecto; se pueden dejar (no estorban) o borrar el
   resolver `setNewDesignEnabled` cuando ya no haya pestañas viejas abiertas.

## Riesgos y cómo cubrirlos

- **Estado compartido:** algo que solo parecía clásico lo usa la 5.0 por `ctx` o `d`. Borrar en
  fases chicas y compilar/probar cada pestaña (Inicio, Repositorio, Planeación, Ejecución, Calidad,
  Ciclo de vida, Configuración).
- **Modales comunes:** reportes ejecutivos, carga CSV, asignación, QR y evidencias se abren desde
  ambos diseños; revisar que la 5.0 no dependa del JSX que se borra.
- **Orden de hooks:** no borrar hooks que estén antes del `return` de la 5.0 sin revisar
  `tests/hooksOrder.test.js`.
