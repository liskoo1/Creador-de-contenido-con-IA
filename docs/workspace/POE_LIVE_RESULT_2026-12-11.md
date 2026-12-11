# Prueba real de vídeo Poe — 11 de diciembre de 2026

## Segundo ensayo autorizado (`gemini-omni-1.2-flash`): **ÉXITO de generación Poe y montaje Remotion**

Tras corregir `POE-CAUSE-001` (`gemini-omni-1.2-flash` + preflight) y recibir nueva autorización explícita de Luis («Necesito que hagas una prueba para ver si ya funciona»), se ejecutó una única prueba controlada con UUID `0295dc81-200b-4138-9ed4-a6e49a04fce2` (conservando intacto el registro y candado del primer intento en `2c3ab509-a366-4fc6-9bee-c72d9139c461/`).

| Dato | Observación verificada |
| --- | --- |
| Envío | 11 de diciembre, 08:47:50 UTC (`09:47:50` Europe/Madrid) |
| Modelo empleado | `gemini-omni-1.2-flash` |
| Peticiones de generación | Una única `POST https://api.poe.com/v1/chat/completions` |
| Respuesta Poe | **HTTP 200**, `57.801 ms`, `requestId: req_poe_9389f784fc955ba17e8f48ad3c7fb4ba` |
| Consumo medido | `798.374 -> 779.622` puntos (`18.752` puntos consumidos) |
| Clip descargado Poe | `poe_1796978928236_lxfll0c.mp4` (`5.910.465` bytes), H.264 `1280x720`, `24 fps`, `192` frames, `8.00s` vídeo + `8.04s` AAC |
| Montaje final Remotion | `swarm_reel_1796978928783.mp4` / `final.mp4` (`8.372.970` bytes), H.264 `1080x1920` (9:16), `30 fps`, `240` frames decodificados, `8.00s` vídeo + `8.04s` AAC, thumbnail `thumb_swarm_reel_1796978928783.jpg` |
| Nota del harness | El paso final del script (`ffmpeg -f null -`, código `3165764104`) falló porque el binario `ffmpeg.exe` mínimo de Remotion omite el muxer `wrapped_avframe`. La decodificación de los `240` frames de `final.mp4` y `192` de origen se verificó localmente con `ffprobe -count_frames`; se actualizó `poe-live-smoke.js` para futuros ensayos. |
| Nota de proporción origen | El b-roll sin imagen de referencia devuelto por `1.2` llegó en `1280x720` (16:9 por defecto del bot sin adjunto), y Remotion lo compuso correctamente en `1080x1920` (9:16). |
| Evidencia conservada | [POE-LIVE-002-2026-12-11.json](evidence/POE-LIVE-002-2026-12-11.json) (copia de `backend/output/live-smoke/0295dc81-200b-4138-9ed4-a6e49a04fce2/diagnostic.json`). |

No hubo publicación en Instagram/Facebook, envío de correos, ejecución del autopiloto ni despliegue a producción.

---

## Primer ensayo histórico (`gemini-omni-1.1-flash`, conservado)

**Resultado: HTTP 500 real de Poe; ningún vídeo generado.** Swarm rechazó la misión
con `VIDEO_SCENES_INCOMPLETE`. Remotion no se ejecutó porque faltaba el único clip.
No hubo reintento, publicación, despliegue, post persistido ni ejecución del autopiloto.

Luis autorizó explícitamente una generación corta y montaje local. Se ejecutó el
harness [poe-live-smoke.js](../../backend/scripts/poe-live-smoke.js) una sola vez,
tras preflight y revisión independiente, con este comando desde la raíz:

```text
node backend/scripts/poe-live-smoke.js --live --run-id 2c3ab509-a366-4fc6-9bee-c72d9139c461
```

El comando anterior documenta lo ya ejecutado; **no debe repetirse**. El directorio
exclusivo y `backend/output/live-smoke/.paid-attempt.lock` conservan el intento.
No se deben eliminar para reintentar sin un nuevo encargo que considere el gasto incierto.

## Qué ocurrió realmente

| Dato | Observación |
| --- | --- |
| Envío | 11 de diciembre, 09:16:57 Europe/Madrid (08:16:57 UTC) |
| Peticiones de generación | Una, POST `/v1/chat/completions` en Poe |
| Modelo del código | `gemini-omni-1.1-flash` |
| Escena | Un b-roll fijo de invernadero con tomates; sin personas, diálogo, logos ni referencia de imagen |
| Formato solicitado | 9:16, 720p, ocho segundos en el prompt; sin salida que permita verificarlo |
| Respuesta | HTTP 500; 136 ms medidos alrededor de fetch, 139 ms en servicio |
| Error del workflow | `VIDEO_SCENES_INCOMPLETE` |
| Error de escena | `POE_HTTP_ERROR`, escena 1, rol `broll`, etapa `generation` |
| Política de repetición | `retryable:false`, `outcomeUnknown:true`; no segundo POST |
| Request ID | Ningún identificador quedó recogido en el diagnóstico sanitizado |
| Artefactos | Solo diagnóstico JSON; ningún clip ni MP4 final |

La respuesta demuestra que el HTTP 500 persiste en este ensayo. No identifica la
causa remota, no demuestra caída global y no confirma si se consumieron puntos.

## Qué se valida y qué queda pendiente

Se ejecutaron los métodos de producción de Agent, PoeService y AgentOrchestrator.
Texto, planificación, contexto de marca, skills de texto y BGM eran fixtures
declaradas para limitar el ensayo a una única generación de vídeo y no enviar datos
privados del negocio. La fase multimedia no estaba simulada.

La corrección del falso éxito quedó comprobada ante un fallo **real** de Poe: la
promesa del workflow rechazó y no continuó al montaje. La lista `actual` del JSON
indica implementaciones configuradas en el harness, no todas las etapas alcanzadas:
**Remotion no fue alcanzado ni validado en esta ejecución**.

Continúan pendientes generación satisfactoria, montaje real con ese clip,
decodificación/dimensiones/audio del resultado y consumo efectivo. No se realizará
otra generación dentro de este encargo. No se usó la cuenta para publicar.

## Conservación y revisión

- [Diagnóstico conservado](evidence/POE-LIVE-001-2026-12-11.json), copia exacta del
  archivo original en `backend/output/live-smoke/2c3ab509-a366-4fc6-9bee-c72d9139c461/diagnostic.json`.
  Sus SHA-256 se comprobaron iguales. Sin claves, cuerpo remoto ni URL firmada.
- QA `revision` revisó el harness antes del envío y contrastó después el JSON,
  el candado y la ausencia de clips. Confirma un único POST y fallo sin falso éxito.
- Preflight: Chromium/CLI Remotion instalados; FFmpeg/FFprobe empaquetados ejecutan
  correctamente. GET público a Poe respondió HTTP 200 fuera del sandbox. Ese GET
  no fue una generación. El proceso de ensayo usó red autorizada fuera del sandbox.
- Solo se añadió el harness y documentación/evidencia de prueba; se conservaron
  los cambios locales de la corrección anterior.
