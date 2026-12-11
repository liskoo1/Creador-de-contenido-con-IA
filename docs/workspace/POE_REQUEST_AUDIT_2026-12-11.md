# Auditoría de la petición de vídeo a Poe sin nuevas generaciones

Fecha: 11 de diciembre de 2026. Tarea: [POE-CAUSE-001](tasks/TASK-POE-CAUSE-001.md).

## Conclusión y límites

**Se confirma un defecto local: el modelo predeterminado 1.1 está desalineado con
el catálogo público actual, que lista 1.2.** Se corrige el default en desarrollo,
se permite selección explícita y se comprueba disponibilidad/modalidad antes de
enviar generación. Esto corrige la selección local y evita nuevos envíos con un
modelo ausente del catálogo; **no demuestra la causa exacta del HTTP 500 ni que el
servicio remoto ya genere correctamente**. No se hicieron nuevas generaciones.

La petición del ensayo es compatible con el esquema estándar de Chat Completions.
El intento original solo conservó estado/tiempo y errores seguros; no guardó el
cuerpo enviado ni el cuerpo remoto. La reconstrucción del código con las mismas
fixtures no es una captura histórica de red. No se puede recuperar ahora el mensaje
interno remoto que se descartó en aquella ejecución.

## Evidencia del modelo

El GET público `https://api.poe.com/v1/models`, sin autenticación, devolvió HTTP 200
el 11 de diciembre a las 08:23:27 UTC: 287 modelos, cero coincidencias para
`gemini-omni-1.1-flash` sin distinguir mayúsculas y `gemini-omni-1.2-flash` como único
modelo de la familia Omni listado. [Snapshot reducido con descriptor](evidence/POE-CATALOG-2026-12-11.json).
Es una selección de la respuesta observada, no el catálogo bruto completo.

La [referencia del catálogo](https://creator.poe.com/api-reference/listModels)
declara que lista los modelos disponibles y que no requiere autenticación.
La [ficha oficial de 1.1](https://poe.com/gemini-omni-1.1-flash/api) lo presenta como
generación anterior y recomienda 1.2, aunque aún muestra acceso por API. Por esa
inconsistencia no se afirma retirada absoluta del bot. Exigir presencia en el
catálogo es una política conservadora deliberada de esta aplicación.

## Revisión de lo que enviamos

Reconstrucción determinista offline de Agent → Orquestador → Poe, con clave falsa
no impresa y el guion público del ensayo:

```json
{
  "model": "gemini-omni-1.1-flash",
  "messages": [{ "role": "user", "content": "<prompt agrícola de prueba; marcador, no captura de red>" }],
  "stream": false
}
```

| Elemento | Evaluación |
| --- | --- |
| Endpoint del ensayo | `POST https://api.poe.com/v1/chat/completions`, correcto según referencia |
| Autorización | Cabecera Bearer, sin copiar valor; el ensayo pasó la comprobación previa de saldo antes de la POST |
| Cabeceras de contenido | Content-Type y Accept application/json |
| Cuerpo | Campos estándar model, messages y stream:false |
| Referencias en el ensayo | Ninguna: no image_url, data URI ni archivo adjunto |
| Parámetros extra | No se enviaron task, resolution, aspect_ratio, parameters ni extra_body |
| 9:16 y ocho segundos | Instrucciones del prompt; no parámetros explícitos ni formato comprobado en un archivo |
| 720p | Intención local, no control serializado en esa petición |

La [referencia Chat Completions](https://creator.poe.com/api-reference/createChatCompletion)
admite el cuerpo estándar y recomienda stream:false para multimedia. La
[guía de configuración](https://creator.poe.com/docs/external-applications/interface-configuration)
indica que los nombres de modelo no distinguen mayúsculas: cambiar capitalización
no resuelve la ausencia del catálogo. La ficha de 1.1 anuncia generación desde
texto; no hay evidencia de que una imagen fuese obligatoria para el ensayo.

## Hipótesis descartadas y no resueltas

- **Los antiguos extras de videos_api:** D-024 y D-026 corrigieron errores HTTP 400
  distintos. El cuerpo actual no lleva esos campos; no explican el último ensayo.
- **Imagen de referencia defectuosa:** no existía referencia en el ensayo que falló.
  Eso no certifica que cualquier referencia de otros trabajos sea correcta.
- **Endpoint duplicado /v1/v1:** era reproducible al configurar apiBase con /v1,
  pero el ensayo fijó la raíz correcta. Se corrige como defecto contractual separado.
- **Caída global, permiso de cuenta, incompatibilidad interna del bot o capa intermedia:**
  el HTTP 500 y los 136 ms no permiten distinguirlas. El catálogo no prueba acceso
  efectivo de una cuenta a un modelo ni sustituye una generación satisfactoria.

La [guía de errores de Poe](https://creator.poe.com/docs/external-applications/openai-compatible-api)
incluye tanto fallos del proveedor como solicitudes inválidas bajo HTTP 500.
No se recibió un requestId conservable en el diagnóstico; no se puede atribuir
con certeza aquella respuesta a una capa concreta sin datos del proveedor.

## Correcciones en desarrollo

1. Default `gemini-omni-1.2-flash`, basado en el catálogo, no elegido después de
   fallar una petición. Opción de constructor y `POE_VIDEO_MODEL` permiten selección
   explícita. `.env-example` documenta el cambio; no se modifican credenciales ni `.env`.
2. Preflight público, con timeout y cliente HTTP inyectable. El modelo exacto debe
   tener una única coincidencia case-insensitive y salida de vídeo. Modelo ausente,
   catálogo inválido/inaccesible o modalidad incorrecta impiden saldo/POST; sin
   fallback a otro modelo ni nuevos intentos de pago.
3. Bases `https://api.poe.com` y `https://api.poe.com/v1` se normalizan para obtener
   un único `/v1/chat/completions`. Esto no cambia el diagnóstico del ensayo anterior.
4. Se conserva el cuerpo estándar sin reintroducir extras. `requestedModel` y
   `appliedModel` distinguen selección y nombre canónico; `requestedMedia` registra
   intención y `appliedMedia:null` evita presentar ajustes solicitados como medidos.

El descriptor 1.2 lista controles de aspecto/resolución/task, pero la referencia
Chat Completions y la guía de extras no son uniformes sobre su transporte; además,
el rechazo histórico de 1.1 fue explícito. No se aplican enums de 1.2 a 1.1 ni se
reintroducen controles a ciegas. El [endpoint /v1/videos](https://creator.poe.com/api-reference/createVideo)
documenta Veo/Grok, no Omni; migrar a él tampoco está justificado para este modelo.

La constante de reserva/coste de vídeo procede de la integración anterior. No es
un precio validado para 1.2 ni una medición de consumo, y no acredita que un clip
futuro respete proporción, duración, audio o presupuesto.

## Validación y continuación

Pruebas offline ejecutadas y aprobadas tras el cierre de implementación (**113/113 pruebas en verde** en `poe_pilot.test.js`, `poe_contract.test.js`, `poe_failures.test.js`, `swarm_video_failures.test.js`, `swarm_api_failures.test.js` e `instagram.test.js`), junto con comprobación de sintaxis Node y `git diff --check` limpio. La revisión independiente de QA confirmó estáticamente **0 hallazgos abiertos** sobre el contrato y las evidencias (con la limitación explícita de que el subagente QA no dispone de herramienta shell y la ejecución de batería quedó verificada por el director). No se ejecutó `--live` ni POST de generación; el candado `.paid-attempt.lock` y el diagnóstico de `POE-LIVE-001` permanecen intactos. Sólo se consultó documentación y catálogo públicos.

Si se necesita resolver de forma concluyente la causa del 500 histórico, el
siguiente paso sin gasto es contrastar con soporte de Poe el horario UTC, endpoint,
modelo, estado y ausencia de requestId recogido. No se envió ningún mensaje a
soporte. Puede prepararse un paquete revisable con esta evidencia sin credenciales;
no hace falta repetir una generación para describir el incidente.
