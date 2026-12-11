# Tarea: POE-CAUSE-001 — Investigar HTTP 500 sin nuevas generaciones

- Estado: done
- Objetivo observable: contrastar la petición con fuentes primarias, corregir defectos locales demostrados y distinguirlos de la causa remota no confirmada, sin gasto de generación.
- Responsable/especialidad: director integra; backend investiga catálogo/contrato; arquitectura reconstruye petición offline e implementa validación/modelo.
- Revisor independiente: `revision`, QA adversarial y de cambios.
- Contexto: HTTP 500 real de POE-LIVE-001; Luis prohíbe más generaciones y pide resolver la causa/revisar petición.
- Propiedad: arquitectura posee poeService.js, poe_failures.test.js, poe_pilot.test.js y nuevo poe_contract.test.js. Backend escribe solo snapshot público POE-CATALOG-2026-12-11.json. Director conserva script live, .env-example y documentación.
- Dependencias: contraste de catálogo/ficha antes de modificar selección; revisión independiente tras pruebas offline.
- Riesgo dominante: confundir conformidad de esquema o modelo desactualizado con causa remota probada; consumir puntos al investigar.
- Fuera de alcance: POST a modelos, --live, cambios de credenciales, despliegue, publicaciones o envíos a soporte.
- Skills/herramientas: dirección, ECC revisión/backend/error handling, Codebase Memory contrastado, web con fuentes oficiales y GET público sin autenticación.
- Aceptación: endpoint/body/cabeceras/referencias reconstruidos sin claves; evidencia fechada; modelo configurable con default vigente y política previa fail-closed; catálogo ausente/fallido/modalidad inválida bloquean generación; sin fallback ni retries; tests sin red/pago; no afirmar recuperado el 500.
- Verificaciones: fixtures oficiales públicas y fetch simulado, regresiones previas aisladas, sintaxis/diff y revisión QA.
- Autorización externa: solo consulta pública de documentación/catálogo; cero generación de pago.

## Entrega especializada

Snapshot público: 287 modelos, sin `gemini-omni-1.1-flash` y con `gemini-omni-1.2-flash`. Ficha 1.1 remite a 1.2, pero aún anuncia API. Reconstrucción del humo: `model`/`messages`/`stream:false` sin referencias ni `extra_body`, endpoint `/v1/chat/completions` correcto. Latencia/código no identifican causa remota. Implementación completada en `poeService.js`, `.env-example`, `poe_contract.test.js`, `poe_failures.test.js` y `poe_pilot.test.js` (incluyendo corrección final de aserciones `POE_INSUFFICIENT_BALANCE` y aislamiento offline completo para `nano-banana-2.1` + colisión case-insensitive en catálogo).

## Revisión e integración

Revisión independiente (`qa-reviewer`) en dos rondas: en la primera detectó llamada real de red en `poe_pilot.test.js` (`1c`) y falta de cobertura explícita para colisión duplicada en catálogo; tras corregir ambos puntos, la segunda inspección devolvió **CONFORME (0 hallazgos abiertos)** en todos los criterios contractuales y de evidencia. Por carecer el subagente QA de herramienta shell, la ejecución de pruebas (`113/113` aprobadas, `694 ms`, en `tests/poe_pilot.test.js`, `tests/poe_contract.test.js`, `tests/poe_failures.test.js`, `tests/swarm_video_failures.test.js`, `tests/swarm_api_failures.test.js` y `tests/instagram.test.js`), comprobación de sintaxis de 6 módulos y `git diff --check` fueron ejecutadas y verificadas directamente por el director tras la edición final.

El diagnóstico original y el candado `.paid-attempt.lock` de `POE-LIVE-001` permanecen intactos; no se ejecutó `--live` ni ningún POST de generación, ni se afirma recuperado el HTTP 500 remoto.
