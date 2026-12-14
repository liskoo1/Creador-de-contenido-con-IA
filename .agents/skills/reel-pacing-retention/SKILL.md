---
name: reel-pacing-retention
description: Reglas de ritmo, retención y audio para Reels cortos de Instagram (corte cada 3-4s en imágenes, gancho inmediato en frame 0, voz en off Edge-TTS sincronizada y masterización -14 LUFS).
---

# Reel Pacing & Retention Playbook

Optimiza cada montaje para reducir el `skip_rate` (< 70%) y aumentar guardados/envíos por WhatsApp:

## Reglas de Ritmo
1. **Frame 0 instantáneo**: el gancho visual y textual aparece en el frame 0 sin fade-in lento. En clips de vídeo IA, recortar silencios iniciales (`trimLeadingSilence`).
2. **Reels de imágenes (`mediaType: "image"`)**:
   - **4 a 6 escenas** ágiles de **3 a 4,5 segundos** (total ~16–22 s), nunca 8 s estáticos.
   - Cada escena lleva `voiceOver` en español castellano (8–16 palabras) narrado con **Edge-TTS** + subtítulos sincronizados palabra-a-palabra.
   - Variar encuadre/movimiento de cámara en cada plano (*pattern interrupt* cada ~3 s).
3. **Reels de vídeo (`mediaType: "video"`)**:
   - **3 a 4 escenas** alternando plano hablando a cámara (`talking`) y `broll` de invernadero/subasta/app.
   - Diálogo `spokenDialog` <= 14 palabras por clip, con subtítulos dinámicos sincronizados.

## Reglas de Audio
- **Voz dominante**: `1.0`; música de fondo (BGM) atenuada automáticamente (`<= 0.085`) cuando hay voz o locución.
- **SFX sutiles**: `whoosh` en transiciones, `pop` en tarjetas `data-stat` / gancho y `chime` en el cierre `cta-card`.
- **Masterización final**: FFmpeg `loudnorm=I=-14:TP=-1.5:LRA=11` + `-movflags +faststart`.
