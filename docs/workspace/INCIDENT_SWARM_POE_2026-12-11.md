# Incidente Swarm: HTTP 500 de Poe y falso éxito

Fecha: 11 de diciembre de 2026. Tarea: [SWARM-FAIL-001](tasks/TASK-SWARM-FAIL-001.md).
Estado: corrección local y QA aprobados; generación real y despliegue no realizados.

## Evidencia y diagnóstico

Luis aporta un incidente de una misión vídeo 9:16 con Remotion: estrategia,
redacción, revisión 9,2, planificación, character lock y enriquecimiento de tres
escenas completados. Las escenas talking 1/3 y b-roll 2 fallan en 0,6–0,9 segundos
con HTTP 500 de Poe y texto «Server got itself in trouble». Swarm registra después
misión completada. Estos son datos del encargo, no una reproducción de producción.

El fallo local está demostrado: `runFullWorkflow` capturaba excepciones de cada
clip, guardaba resultados nulos y omitía escenas sin URL. Sin escenas no ejecutaba
montaje, pero llegaba igualmente a su mensaje de misión completada y resolvía la
promesa. La API guardaba ese resultado como post y marcaba `completed`. Los catches
de montaje/directo/audio también permitían resolver trabajos sin vídeo final.
Además, el renderer descartaba entradas inaccesibles y podía acortar el plan.

El HTTP 500 no demuestra la causa remota ni la ausencia de cargos. La documentación
oficial de [Poe](https://creator.poe.com/docs/external-applications/openai-compatible-api)
describe 500 como error del proveedor o solicitud inválida y ofrece `x-request-id`
para diagnóstico. Se verificaron endpoint Chat Completions y `stream:false` para
multimedia. No se cambió modelo ni payload de vídeo atribuyendo una causa no probada.

## Corrección

- `AgentOrchestrator.js`: exige todas las escenas del plan y URLs de resultado
  no vacías; rechaza `success:false`, mocks y planes vacíos. Conserva índices,
  roles y diagnóstico seguro de escenas fallidas. Propaga fallos de montaje,
  clip directo y audio en lugar de declarar éxito; limpia intermedios solo al éxito.
- `videoService.js`: rechaza cualquier entrada inaccesible sin descartarla del
  relato. Un proceso Remotion que sale con código cero pero no deja archivo regular
  no vacío también falla. No se añadió decodificación completa del archivo.
- `poeService.js`: fallos estructurados con código, estado HTTP, requestId sanitizado,
  etapa, operación, duración y resultado incierto. No copia cuerpos remotos, prompts,
  claves o URLs firmadas al error. Cliente HTTP inyectable para pruebas aisladas.
- `Agent.js`: conserva esos datos y respeta prohibición de reintento automático
  de generación incierta; rechaza mocks y URLs vacías. Se elimina el segundo POST
  de imagen sin referencia tras un error. No hay fallback silencioso de proveedor.
- `workflowResultService.js` y `server.js`: validación final antes de guardar vídeos;
  los rechazos terminan en `failed` con código. Un resultado tardío no guarda un post
  ni reemplaza un `timeout` por `completed`. El timeout no cancela la petición remota.
- `frontend/js/app.js`: el polling considera `timeout` terminal junto con `failed`,
  deja de esperar y no muestra resultados de éxito.

No hay recuperación automática ni reanudación de escenas implementada. Conservar
intermedios evita borrarlos al fallo; no significa que la interfaz permita reusarlos.

## Validación

Baseline del especialista: de 24 casos iniciales, 21 fallaban y tres controles
de éxito pasaban. La suite final del incidente amplía estos casos y pasa:

```text
cd backend
node --test --test-concurrency=1 tests/poe_failures.test.js tests/swarm_video_failures.test.js tests/swarm_api_failures.test.js tests/instagram.test.js
59 pruebas, 59 aprobadas, 0 fallidas
```

- 18 casos Poe/Agent: HTTP 400/401/402/408/429/500/503, red/timeout, JSON inválido,
  medio ausente, descarga fallida, saldo, mocks, requestId seguro y único POST.
- 27 casos pipeline/render: todas/una escena fallida, vacío/parcial/mock, orden de
  escenas correctas, error/render sin salida, directo y Audio Reel.
- 7 casos API/frontend: handlers reales cargados en VM, sin persistir trabajos
  fallidos; éxito, imagen sin vídeo, audio y timeout con éxito/rechazo tardío.
- 7 casos editoriales existentes para comprobar compatibilidad de Agent.

Director y QA ejecutaron independientemente este conjunto. QA inspeccionó los
diffs sin hallazgos bloqueantes. Sintaxis de siete módulos runtime/helper y
`git diff --check` correctos. Los avisos CRLF de Git no son errores de las pruebas.

Se utilizaron VM, dependencias simuladas y archivos temporales. No se cargó `.env`,
no se leyó contenido privado ni se inició servidor/cron, no se consumieron APIs ni
se publicó o desplegó. La suite histórica completa no se ejecutó: incluye catálogo
remoto y pruebas que escriben JSON del entorno activo.

## Pendientes de validación real

1. Reproducir de forma controlada una generación con la cuenta/proveedor y correlacionar
   el requestId con Poe para determinar el motivo remoto. No consta recuperado el servicio.
2. Comprobar reproducción/decodificación del MP4 final, audio, duración, proporción
   y montaje completo. Existencia/tamaño de archivo no valida calidad audiovisual.
3. Confirmar formato/resolución aplicados: el payload vigente de vídeo usa modelo,
   mensajes y `stream:false`; los valores solicitados que retorna el servicio como
   metadata no prueban dimensiones efectivas. No se amplió ese contrato sin evidencia.
4. Verificar consumo real o cargo del incidente; no se midieron puntos y las constantes
   de coste del servicio son estimaciones, no recibos.
5. Desplegar requiere un encargo explícito. No se modificó producción.
