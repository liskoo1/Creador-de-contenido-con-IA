# Tarea: SWARM-FAIL-001 — Fallos de Poe y falso éxito de vídeo

- Estado: done
- Objetivo observable: un Swarm de vídeo con clips fallidos/incompletos o montaje inválido debe fallar y no guardarse como completado; conservar diagnóstico seguro de Poe sin reintentos ciegos.
- Responsable / especialidad: arquitectura (pipeline/render), backend-integraciones (Poe/Agent), director (API/estado/documentación).
- Revisor independiente: `revision`, QA.
- Contexto: incidente trasladado por Luis el 11 de diciembre de 2026: tres escenas 9:16 Remotion fallan con HTTP 500 de Poe en menos de un segundo, pero Swarm registra misión completada. Logs aportados, no reproducción real de Poe.
- Archivos asignados en exclusiva: arquitectura posee AgentOrchestrator.js, videoService.js y swarm_video_failures.test.js; backend posee poeService.js, Agent.js y poe_failures.test.js; director posee server.js, app.js, workflowResultService.js, pruebas API/frontend y documentación.
- Dependencias: errores del proveedor conservan metadatos estructurados; workflow rechaza y API transforma a estado failed sin persistir post. QA valida tras las entregas.
- Riesgo dominante: convertir error/resultado parcial en éxito y repetir POST de coste incierto.
- Fuera de alcance: despliegue, publicaciones, automatizaciones, credenciales, cambio arbitrario de modelo, regeneración pagada y correcciones ajenas.
- Skills/herramientas: director-proyecto, ECC error-handling/backend/revisión; Codebase Memory raíz exacta y contraste con disco; ejecución y subagentes reales.
- Criterios de aceptación: total/parcial/nulo/mock/render inválido no completan; éxito mantiene contrato; API no guarda trabajo inválido; timeout no pasa a completed por respuesta tardía; Poe expone status/requestId seguro sin body ni secretos; POST ambiguo no se repite automáticamente.
- Pruebas: módulos/proveedores simulados, VM y almacenamiento temporal; no ejecutar suite histórica completa contra datos reales/catálogo remoto.
- Acciones externas: documentación pública oficial; ninguna generación/publicación/despliegue.

## Entrega del especialista

Arquitectura implementó pipeline/render y 27 pruebas aisladas; backend-integraciones
implementó diagnósticos seguros/no reintento y 18 pruebas. Director añadió guard de
API, timeout terminal y siete casos API/frontend. Siete pruebas editoriales existentes
verifican compatibilidad. Código, resultado y límites en
[informe del incidente](../INCIDENT_SWARM_POE_2026-12-11.md).

## Revisión e integración

QA `revision` aprobó el conjunto sin hallazgos bloqueantes tras inspección y ejecución
independiente de 59 pruebas (59/59). Director reprodujo el mismo resultado. Sintaxis
de siete módulos y diff --check correctos. Datos/proveedores y renderer simulados;
sin `.env`, red pagada, producción ni despliegue. Documentación, D-027 y backlog actualizados.

Estado final done para corrección local y regresiones. El HTTP 500 no demuestra por
sí solo indisponibilidad global, payload inválido ni ausencia de cargo; su causa remota
y recuperación permanecen sin validar y se registran en POE-LIVE-001.
