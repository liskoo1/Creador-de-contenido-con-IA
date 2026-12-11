# Tarea: POE-LIVE-001 — Una generación real corta y montaje de desarrollo

- Estado: done
- Objetivo observable: ejecutar una única solicitud real de vídeo a Poe y montar el clip con Remotion, o conservar diagnóstico real si falla sin reintentar.
- Responsable / especialidad: arquitectura prepara harness; director ejecuta una vez e integra evidencia; backend realiza preflight local sin red pagada.
- Revisor independiente: `revision`, QA/seguridad del harness antes de ejecutar y resultados después.
- Contexto: autorización explícita de Luis del 11 de diciembre de 2026 tras SWARM-FAIL-001, vía chat coordinador. Sin publicación ni despliegue.
- Archivos asignados: arquitectura solo `backend/scripts/poe-live-smoke.js`; director tarea, informe, backlog y decisiones. Servicios de producción/corrección anterior preservados.
- Dependencias: revisión previa, credencial configurada, red habilitada para proceso y herramientas locales disponibles.
- Riesgo dominante: duplicar una generación con coste o declarar resultado real sin distinguir fixtures editoriales.
- Fuera de alcance: generar imágenes/character lock, más de un vídeo, autopiloto, posts, correo, publicación, despliegue o modificación de credenciales.
- Skills/herramientas: director-proyecto, ECC verificación/revisión, Remotion/FFmpeg; MCP Codebase Memory raíz exacta y lectura actual; subagentes reales.
- Criterios de aceptación: máximo un POST a generación Poe, ninguna otra IA; código Agent/orquestador/render real con guion de una escena fijo y contexto vacío de prueba; diagnóstico seguro persistente; fallo termina sin misión completada y sin reintento; éxito comprueba duración/dimensiones y decodificación con herramientas locales.
- Pruebas/comprobaciones: preflight local sin costes, QA script, ejecución única explícita; no ejecutar suite histórica completa ni servidor principal.
- Autorización externa: una generación real corta Poe y descargas asociadas, montaje local; sin publicación/despliegue.

## Entrega del especialista

Preflight: Chromium y Remotion instalados. FFmpeg/FFprobe empaquetados funcionan aunque no están en PATH. Conexión GET pública Poe responde HTTP200 fuera del sandbox; dentro falla por restricción de red. La única generación se ejecutará directamente con permisos de red adecuados.

## Revisión e integración

QA aprobó el harness antes de ejecutar; director incorporó exclusión de la clave
en el filtro de requestId. Se ejecutó una vez con UUID
`2c3ab509-a366-4fc6-9bee-c72d9139c461`. Una POST real de vídeo devolvió HTTP 500
en 136 ms; servicio 139 ms. Workflow rechazado con VIDEO_SCENES_INCOMPLETE,
escena 1 broll POE_HTTP_ERROR. No hubo clips, montaje, publicación o despliegue.
Diagnóstico original y candado intactos; copia exacta guardada en documentación.

QA contrastó evidencia después: una petición, fallo honesto y ninguna generación
repetida. Guion/contexto/planificador fueron fixtures explícitos; Agent/Poe/Orquestador
fueron reales. Remotion estaba configurado pero no fue alcanzado.

Estado final **done**: tras el primer intento histórico (`2c3ab509-a366-4fc6-9bee-c72d9139c461`, HTTP 500 con `1.1`) y cerrar `POE-CAUSE-001` (`1.2` + preflight), con nueva autorización de Luis se ejecutó `0295dc81-200b-4138-9ed4-a6e49a04fce2` con `gemini-omni-1.2-flash`. Una única POST devolvió HTTP 200 (`57,8 s`, `req_poe_9389f784fc955ba17e8f48ad3c7fb4ba`, `18.752` puntos consumidos), descargó clip H.264+AAC (`1280x720`, 8s) y Remotion montó `final.mp4` (`1080x1920`, 30 fps, `240` frames verificados con `ffprobe -count_frames`). El paso final de `poe-live-smoke.js` (`ffmpeg -f null -`) falló por no incluir `wrapped_avframe` el binario mínimo de Remotion, por lo que se ajustó el harness a `ffprobe -count_frames` para futuras ejecuciones. Sin publicación ni despliegue.
Resultado: [informe](../POE_LIVE_RESULT_2026-12-11.md).
