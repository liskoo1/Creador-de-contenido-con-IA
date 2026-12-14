---
name: helpmeagro-motion-design
description: Sistema visual y de motion graphics de vídeo para HelpMeAgro en Remotion (paleta verde/dorado/crema, tarjetas de datos estilo Vox, tipografía display, prohibición de estética neón/glitch).
---

# HelpMeAgro Motion Design System

Usa este sistema visual en **todos** los Reels, montajes y plantillas Remotion de HelpMeAgro.

## Paleta Oficial de Vídeo
- **Verde campo profundo (fondos/tarjetas)**: `#0C2D1C` / `#1B5E3A`
- **Verde vivo (subidas de precio / barras de progreso)**: `#22C55E`
- **Dorado cosecha (cifras clave / palabra activa en subtítulos / CTA)**: `#FACC15`
- **Crema editorial (texto principal de alta legibilidad)**: `#FAF8F4`
- **Rojo alerta (bajadas de precio / plagas / alertas)**: `#EF4444`

## Prohibiciones Estrictas
- ❌ NUNCA usar estética ciberpunk, neón cian (`#00f0ff`), morado genérico (`#7b2fbe`) ni efectos `glitch` o `typewriter` monospace.
- ❌ NUNCA colocar texto ni subtítulos fuera de la zona segura de Instagram Reels 9:16 (`paddingTop >= 170px`, `paddingBottom >= 310px`, `paddingRight >= 135px`, `paddingLeft >= 56px`).
- ❌ NUNCA generar imágenes con texto incrustado en el prompt visual: la tipografía y las cifras SIEMPRE las dibuja Remotion.

## Estilos de Escena Válidos
1. **`editorial-hook`** (Escena 1 por defecto): etiqueta superior (`brandTag`) + titular grande en frame 0 (0 ms de retraso) + barra dorada.
2. **`data-stat`** (estilo *Vox* / Pizarra de subasta): tarjeta oscura con `statBadge: { value, label, trend: "up"|"down"|"neutral", compare }` para precios €/kg, porcentajes o datos concretos.
3. **`kinetic-editorial`**: palabras con entrada *spring* resaltando cifras o términos clave en dorado `#FACC15`.
4. **`lower-third-pro`**: barra broadcast compacta para escenas con presentador hablando a cámara (`talking`).
5. **`cta-card`** (escena final): tarjeta de cierre con `ctaBadge` único orientado a compartir por WhatsApp o guardar.
