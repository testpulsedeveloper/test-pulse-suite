# Operación de Test Pulse desde la nube (sin la laptop)

Test Pulse corre en la nube de Atlassian (Forge): los equipos lo usan aunque la laptop del
responsable esté apagada. Lo que necesita una computadora es **diagnosticar, corregir y desplegar**.
Esta guía explica cómo hacerlo desde una sesión de Claude Code en la nube (claude.ai/code o la app
de Claude en el celular), sin depender de una máquina local.

> El repositorio es **público** en GitHub. Nunca escribas aquí tokens, contraseñas, correos ni
> datos de casos reales. Las credenciales van solo en las variables del entorno de la nube.

## 1. Preparación (una sola vez)

En claude.ai › Code › entornos, abre el entorno **TestPulse** y configura:

| Ajuste | Valor |
|---|---|
| Repositorio | `testpulsedeveloper/test-pulse-suite` (rama `main`) |
| Script de preparación | `bash scripts/cloud-setup.sh` |
| Acceso a red | `*.atlassian.net`, `api.atlassian.com`, `*.atlassian.com`, `registry.npmjs.org`, `github.com` |
| Variable `FORGE_EMAIL` | correo de la cuenta Atlassian dueña de la app |
| Variable `FORGE_API_TOKEN` | token creado en id.atlassian.com › Seguridad › API tokens (marcarla como secreta) |

`scripts/cloud-setup.sh` instala las dependencias y la CLI de Forge, y avisa si faltan las
credenciales. No despliega nada.

Prueba: abre una sesión en ese entorno y pide «corre `npm test` y `forge whoami`». Si
`forge whoami` muestra la cuenta, el entorno puede desplegar.

## 2. Ante un incidente

1. **Abre una sesión** en el entorno TestPulse y describe el síntoma: proyecto, caso o ciclo,
   hora aproximada (hora de México) y qué ve el usuario.
2. **Logs de producción** (lo primero que debe revisar la sesión):
   ```bash
   forge logs -e production --since 30m -n 500
   ```
   Buscar `ERROR`, `WARN`, `r429` (cuota de Jira agotada) y `[perf]` con muchos `pts`.
3. **Corrección normal**: cambio de código → subir versión (ver `AGENTS.md`, sección Versioning) →
   `npm test` → build → `forge lint` → `forge deploy --non-interactive -e production` → commit y
   push a `main`.
4. **Regresar a la versión anterior** si el último despliegue rompió algo:
   ```bash
   git revert --no-edit HEAD
   npm test && npm run build && forge lint && forge deploy --non-interactive -e production
   git push origin main
   ```
   (Si el problema vino de varios commits, revertirlos del más reciente al más viejo.)

## 3. Incidentes conocidos y su primera respuesta

| Síntoma | Primera revisión |
|---|---|
| Pantallas lentas o «se queda cargando» | Logs con `r429` → cuota de puntos de Jira. Ver qué resolver gasta más (`[perf] … pts=`). |
| El Repositorio no muestra casos nuevos | Estado del índice SQL en Configuración › Índice de casos; logs `[caseIndex]`. |
| Un resultado de ejecución «se borra» al recargar | Historial del Test Run en Jira (cambios de estado) y la propiedad `testpulse-run-data`. |
| AREX no guarda una sugerencia | Logs `[arex] … reasons=`: el motivo exacto del rechazo. |

## 4. Lo que la nube no tiene

- La memoria de la sesión local: lo esencial está en `AGENTS.md` y en esta guía.
- PowerPoint, archivos de Descargas y el navegador de la laptop: lo que se necesite debe estar en
  el repositorio o subirse a la sesión.
