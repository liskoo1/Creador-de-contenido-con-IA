import {
  AbsoluteFill,
  Img,
  interpolate,
  spring,
  Easing,
  useCurrentFrame,
  useVideoConfig,
  Sequence,
} from 'remotion';
import { Audio, Video } from '@remotion/media';
import {
  TransitionSeries,
  linearTiming,
  springTiming,
} from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';
import { slide } from '@remotion/transitions/slide';
import { wipe } from '@remotion/transitions/wipe';
import { loadFont as loadInter } from '@remotion/google-fonts/Inter';
import { loadFont as loadMontserrat } from '@remotion/google-fonts/Montserrat';
import type { Caption } from '@remotion/captions';
import { createTikTokStyleCaptions } from '@remotion/captions';
import React, { useMemo } from 'react';

// ─── Google Fonts (pesos exactos usados → rápido y sin timeouts) ────────────
const { fontFamily: interFamily } = loadInter('normal', {
  weights: ['400', '600', '700', '800'],
  subsets: ['latin', 'latin-ext'],
  ignoreTooManyRequestsWarning: true,
});
const { fontFamily: montserratFamily } = loadMontserrat('normal', {
  weights: ['700', '800', '900'],
  subsets: ['latin', 'latin-ext'],
  ignoreTooManyRequestsWarning: true,
});

const FONT_DISPLAY = montserratFamily;
const FONT_BODY = interFamily;

// ─── Paleta Editorial HelpMeAgro ────────────────────────────────────────────
const BRAND = {
  emeraldDark: '#0C2D1C',
  emerald: '#1B5E3A',
  greenBright: '#22C55E',
  gold: '#FACC15',
  goldMuted: '#D4A843',
  cream: '#FAF8F4',
  alertRed: '#EF4444',
  scrimDark: 'rgba(8, 18, 12, 0.84)',
};

// ─── Constantes de ritmo ────────────────────────────────────────────────────
export const DEFAULT_VIDEO_SCENE_FRAMES = 240; // 8s para clips de vídeo Veo/Omni
export const DEFAULT_IMAGE_SCENE_FRAMES = 105; // 3.5s dinámicos para escenas de imagen
export const TRANSITION_FRAMES = 12;           // 0.4s ágil estilo Reels

// ─── Tipos ──────────────────────────────────────────────────────────────────
export type StyleId =
  | 'editorial-hook'
  | 'data-stat'
  | 'kinetic-editorial'
  | 'lower-third-pro'
  | 'cta-card';

export type SceneRole = 'talking' | 'broll';

export type StatBadge = {
  value: string;
  label?: string | null;
  trend?: 'up' | 'down' | 'neutral' | null;
  compare?: string | null;
};

export type SfxUrls = {
  whoosh?: string | null;
  pop?: string | null;
  chime?: string | null;
};

export type SwarmScene = {
  url: string;
  title: string;
  subtitle: string;
  animationStyle?: string | null;
  mood?: string | null;
  spokenDialog?: string | null;
  hasNativeAudio?: boolean;
  role?: SceneRole | null;
  durationFrames?: number | null;
  voiceOverUrl?: string | null;
  captions?: Caption[] | null;
  statBadge?: StatBadge | null;
  ctaBadge?: string | null;
  brandTag?: string | null;
};

export type SwarmReelProps = {
  scenes: SwarmScene[];
  bgmUrl?: string | null;
  bgmVolume?: number;
  sfxUrls?: SfxUrls | null;
};

// ─── Helpers compartidos con Root.tsx ───────────────────────────────────────
export function isVideoAsset(url: string): boolean {
  const lower = (url || '').toLowerCase();
  return lower.endsWith('.mp4') || lower.includes('.mp4') || lower.endsWith('.mov') || lower.endsWith('.webm');
}

export function resolveSceneFrames(scene: SwarmScene): number {
  if (typeof scene.durationFrames === 'number' && Number.isFinite(scene.durationFrames) && scene.durationFrames >= 45) {
    return Math.round(scene.durationFrames);
  }
  return isVideoAsset(scene.url) ? DEFAULT_VIDEO_SCENE_FRAMES : DEFAULT_IMAGE_SCENE_FRAMES;
}

export function calculateTotalSwarmFrames(scenes: SwarmScene[]): number {
  if (!scenes || scenes.length === 0) return DEFAULT_IMAGE_SCENE_FRAMES;
  const total = scenes.reduce((sum, s) => sum + resolveSceneFrames(s), 0);
  const transitions = Math.max(0, scenes.length - 1);
  return Math.max(30, total - transitions * TRANSITION_FRAMES);
}

/**
 * Mapea estilos nuevos y heredados al Design System HelpMeAgro
 * (elimina estilos neón/glitch/cian genéricos preservando compatibilidad 100%).
 */
function resolveStyleId(
  requested: string | null | undefined,
  opts: { isTalking: boolean; isHook: boolean; isFinal: boolean; hasStat: boolean; hasCta: boolean; sceneIndex: number }
): StyleId {
  if (opts.isTalking) return 'lower-third-pro';
  if (opts.hasStat) return 'data-stat';
  if (opts.isFinal && opts.hasCta) return 'cta-card';

  const norm = (requested || '').toLowerCase().replace(/_/g, '-').trim();
  if (norm === 'editorial-hook' || norm === 'zoom-reveal') return 'editorial-hook';
  if (norm === 'data-stat' || norm === 'price-board' || norm === 'split') return 'data-stat';
  if (norm === 'kinetic-editorial' || norm === 'slide-up' || norm === 'cinematic' || norm === 'glitch' || norm === 'neon-glow' || norm === 'typewriter') {
    return opts.isHook ? 'editorial-hook' : 'kinetic-editorial';
  }
  if (norm === 'lower-third-pro' || norm === 'minimal-bar') return 'lower-third-pro';
  if (norm === 'cta-card') return 'cta-card';

  if (opts.isHook) return 'editorial-hook';
  if (opts.isFinal) return 'cta-card';
  return opts.sceneIndex % 2 === 1 ? 'kinetic-editorial' : 'lower-third-pro';
}

/**
 * Extrae automáticamente una estadística visual (ej: "1,31 €/kg", "+45%", "3 ERRORES")
 * si el planificador no envió statBadge explícito pero el título contiene cifras clave.
 */
function inferStatBadge(scene: SwarmScene): StatBadge | null {
  if (scene.statBadge && scene.statBadge.value) return scene.statBadge;
  const combined = `${scene.title || ''} ${scene.subtitle || ''}`;
  const priceMatch = combined.match(/([+-]?\d+[.,]\d+\s*€(?:\/kg)?)/i);
  if (priceMatch) {
    const isDown = /baja|alerta|caída|cae|menos|-/i.test(combined);
    const isUp = /sube|alza|máximo|más|\+/i.test(combined);
    return {
      value: priceMatch[1].trim(),
      label: scene.subtitle || scene.title,
      trend: isDown ? 'down' : (isUp ? 'up' : 'neutral'),
      compare: null,
    };
  }
  return null;
}

// ─── Zona segura estricta de Instagram Reels 9:16 ───────────────────────────
const IG_SAFE_ZONE: React.CSSProperties = {
  paddingTop: 170,
  paddingBottom: 310,
  paddingRight: 135,
  paddingLeft: 56,
  boxSizing: 'border-box',
};

// ─── Fondo con coreografía de cámara suave (Ken Burns variado) ──────────────
const CAMERA_PRESETS = [
  { s0: 1.04, s1: 1.16, x0: 0, x1: 22, y0: 0, y1: -10 },
  { s0: 1.16, s1: 1.04, x0: -20, x1: 14, y0: 8, y1: -8 },
  { s0: 1.05, s1: 1.18, x0: 16, x1: -18, y0: -6, y1: 10 },
  { s0: 1.14, s1: 1.03, x0: -12, x1: 12, y0: -14, y1: 12 },
  { s0: 1.02, s1: 1.15, x0: 0, x1: 0, y0: 14, y1: -14 },
  { s0: 1.12, s1: 1.04, x0: 18, x1: -10, y0: 6, y1: -6 },
];

const SceneBackground: React.FC<{
  url: string;
  sceneIndex: number;
  durationFrames: number;
  clipVolume: number;
}> = ({ url, sceneIndex, durationFrames, clipVolume }) => {
  const frame = useCurrentFrame();
  const isVideo = isVideoAsset(url);
  const preset = CAMERA_PRESETS[sceneIndex % CAMERA_PRESETS.length];

  const scale = interpolate(frame, [0, durationFrames], [preset.s0, preset.s1], {
    extrapolateRight: 'clamp',
    easing: Easing.bezier(0.35, 0, 0.25, 1),
  });
  const panX = interpolate(frame, [0, durationFrames], [preset.x0, preset.x1], {
    extrapolateRight: 'clamp',
    easing: Easing.bezier(0.35, 0, 0.25, 1),
  });
  const panY = interpolate(frame, [0, durationFrames], [preset.y0, preset.y1], {
    extrapolateRight: 'clamp',
    easing: Easing.bezier(0.35, 0, 0.25, 1),
  });

  return (
    <>
      {isVideo ? (
        <Video
          src={url}
          volume={clipVolume}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          objectFit="cover"
        />
      ) : (
        <Img
          src={url}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            transform: `scale(${scale}) translate3d(${panX}px, ${panY}px, 0)`,
            filter: 'contrast(1.04) saturate(1.07)',
          }}
        />
      )}
    </>
  );
};

// ─── Overlays de contraste editorial (legibilidad garantizada sobre blanco/invernadero) ─
const EditorialScrim: React.FC<{ talkingHead: boolean; hasCaptions: boolean; styleId: StyleId }> = ({
  talkingHead,
  hasCaptions,
  styleId,
}) => {
  if (talkingHead) {
    return (
      <AbsoluteFill
        style={{
          background:
            'linear-gradient(to top, rgba(8,18,12,0.82) 0%, rgba(8,18,12,0.30) 28%, rgba(8,18,12,0) 50%, rgba(8,18,12,0.35) 100%)',
        }}
      />
    );
  }
  const topStrength = hasCaptions || styleId === 'editorial-hook' || styleId === 'data-stat' ? 0.62 : 0.32;
  return (
    <AbsoluteFill
      style={{
        background: `linear-gradient(to bottom, rgba(8,18,12,${topStrength}) 0%, rgba(8,18,12,0.18) 38%, rgba(8,18,12,0.35) 68%, rgba(8,18,12,0.88) 100%)`,
      }}
    />
  );
};

// ─── Viñeta cinematográfica sutil + barra superior de progreso global ───────
const GlobalProgressBar: React.FC<{ totalFrames: number }> = ({ totalFrames }) => {
  const frame = useCurrentFrame();
  const pct = interpolate(frame, [0, Math.max(1, totalFrames)], [0, 100], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  return (
    <div
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        height: 6,
        background: 'rgba(255,255,255,0.14)',
        zIndex: 50,
      }}
    >
      <div
        style={{
          height: '100%',
          width: `${pct}%`,
          background: `linear-gradient(90deg, ${BRAND.greenBright}, ${BRAND.gold})`,
          boxShadow: '0 0 12px rgba(250,204,21,0.45)',
        }}
      />
    </div>
  );
};

// ─── Subtítulos dinámicos palabra-a-palabra (@remotion/captions) ───────────
const DynamicCaptionsOverlay: React.FC<{ captions: Caption[] }> = ({ captions }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const { pages } = useMemo(() => {
    return createTikTokStyleCaptions({
      captions,
      combineTokensWithinMilliseconds: 1050,
    });
  }, [captions]);

  const currentTimeMs = (frame / fps) * 1000;
  const currentPage = pages.find((page, idx) => {
    const nextPage = pages[idx + 1];
    const endMs = nextPage ? nextPage.startMs : page.startMs + 2800;
    return currentTimeMs >= page.startMs && currentTimeMs < endMs;
  });

  if (!currentPage) return null;

  const pageAgeFrames = Math.max(0, Math.round(((currentTimeMs - currentPage.startMs) / 1000) * fps));
  const popScale = spring({
    frame: pageAgeFrames,
    fps,
    config: { damping: 16, stiffness: 260, mass: 0.6 },
    from: 0.90,
    to: 1,
  });

  return (
    <AbsoluteFill
      style={{
        justifyContent: 'flex-end',
        alignItems: 'center',
        paddingTop: 180,
        paddingBottom: 315,
        paddingLeft: 56,
        paddingRight: 130,
        pointerEvents: 'none',
        zIndex: 30,
      }}
    >
      <div
        style={{
          background: 'rgba(10, 22, 15, 0.84)',
          border: '2px solid rgba(34, 197, 94, 0.45)',
          borderRadius: 18,
          padding: '16px 26px',
          maxWidth: '100%',
          boxShadow: '0 14px 36px rgba(0,0,0,0.55)',
          transform: `scale(${popScale})`,
        }}
      >
        <p
          style={{
            margin: 0,
            textAlign: 'center',
            fontFamily: FONT_DISPLAY,
            fontSize: 48,
            fontWeight: 900,
            lineHeight: 1.22,
            letterSpacing: '-0.5px',
            textTransform: 'uppercase',
            whiteSpace: 'pre-wrap',
            textShadow: '0 3px 10px rgba(0,0,0,0.9)',
          }}
        >
          {currentPage.tokens.map((token, idx) => {
            const isActive = token.fromMs <= currentTimeMs && token.toMs > currentTimeMs;
            return (
              <span
                key={`${token.fromMs}_${idx}`}
                style={{
                  color: isActive ? BRAND.gold : BRAND.cream,
                  display: 'inline-block',
                  transform: isActive ? 'scale(1.07)' : 'scale(1)',
                  textShadow: isActive
                    ? '0 0 18px rgba(250,204,21,0.55), 0 3px 8px rgba(0,0,0,0.95)'
                    : '0 3px 8px rgba(0,0,0,0.95)',
                }}
              >
                {token.text}
              </span>
            );
          })}
        </p>
      </div>
    </AbsoluteFill>
  );
};

// ─── Componentes de texto y Motion Graphics HelpMeAgro ──────────────────────
type OverlayProps = {
  title: string;
  subtitle: string;
  isHookScene: boolean;
  hasCaptions: boolean;
  durationFrames: number;
  statBadge: StatBadge | null;
  ctaBadge: string | null;
  brandTag: string | null;
};

function useSceneFadeOut(frame: number, durationFrames: number): number {
  const start = Math.max(10, durationFrames - 14);
  return interpolate(frame, [start, durationFrames], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.bezier(0.4, 0, 1, 1),
  });
}

function isHighlightWord(word: string): boolean {
  return /[\d€%+]/.test(word) || word.length >= 9;
}

/** 1. EDITORIAL-HOOK: Impacto inmediato en frame 0 (0ms delay para frenar scroll) */
const EditorialHookOverlay: React.FC<OverlayProps> = ({
  title,
  subtitle,
  isHookScene,
  hasCaptions,
  durationFrames,
  brandTag,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useSceneFadeOut(frame, durationFrames);

  const slideY = isHookScene
    ? 0
    : spring({ frame, fps, config: { damping: 16, stiffness: 200 }, from: 28, to: 0 });
  const accentScale = isHookScene
    ? 1
    : interpolate(frame, [0, 12], [0.2, 1], { extrapolateRight: 'clamp' });
  const words = (title || '').trim().split(/\s+/).filter(Boolean);

  return (
    <AbsoluteFill
      style={{
        ...IG_SAFE_ZONE,
        justifyContent: hasCaptions ? 'flex-start' : 'center',
        alignItems: 'flex-start',
        opacity: fadeOut,
      }}
    >
      <div style={{ transform: `translateY(${slideY}px)`, maxWidth: '100%' }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            background: BRAND.emerald,
            border: `2px solid ${BRAND.gold}`,
            borderRadius: 999,
            padding: '8px 22px',
            marginBottom: 20,
            boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
          }}
        >
          <span style={{ width: 10, height: 10, borderRadius: 99, background: BRAND.gold, display: 'inline-block' }} />
          <span
            style={{
              color: BRAND.cream,
              fontFamily: FONT_BODY,
              fontSize: 22,
              fontWeight: 800,
              letterSpacing: '1.6px',
              textTransform: 'uppercase',
            }}
          >
            {brandTag || 'CAMPO AL DÍA · HELPMEAGRO'}
          </span>
        </div>

        <h1
          style={{
            margin: 0,
            fontFamily: FONT_DISPLAY,
            fontSize: words.length > 6 ? 64 : 76,
            fontWeight: 900,
            lineHeight: 1.06,
            letterSpacing: '-1.5px',
            textTransform: 'uppercase',
            color: BRAND.cream,
            textShadow: '0 6px 28px rgba(0,0,0,0.92), 0 2px 6px rgba(0,0,0,1)',
          }}
        >
          {words.map((w, idx) => (
            <span
              key={idx}
              style={{
                color: isHighlightWord(w) ? BRAND.gold : BRAND.cream,
                marginRight: 14,
                display: 'inline-block',
              }}
            >
              {w}
            </span>
          ))}
        </h1>

        <div
          style={{
            width: 180,
            height: 6,
            borderRadius: 99,
            background: `linear-gradient(90deg, ${BRAND.gold}, ${BRAND.greenBright})`,
            marginTop: 22,
            transform: `scaleX(${accentScale})`,
            transformOrigin: 'left',
          }}
        />

        {subtitle && !hasCaptions ? (
          <p
            style={{
              margin: '18px 0 0 0',
              fontFamily: FONT_BODY,
              fontSize: 34,
              fontWeight: 600,
              lineHeight: 1.3,
              color: 'rgba(250, 248, 244, 0.92)',
              textShadow: '0 3px 14px rgba(0,0,0,0.9)',
            }}
          >
            {subtitle}
          </p>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

/** 2. DATA-STAT: Tarjeta animada estilo Vox / Pizarra de subasta */
const DataStatOverlay: React.FC<OverlayProps> = ({
  title,
  subtitle,
  isHookScene,
  hasCaptions,
  durationFrames,
  statBadge,
  brandTag,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useSceneFadeOut(frame, durationFrames);

  const cardScale = isHookScene
    ? 1
    : spring({ frame, fps, config: { damping: 14, stiffness: 210 }, from: 0.86, to: 1 });
  const barWidth = interpolate(frame, [4, 24], [12, 100], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.bezier(0.16, 1, 0.3, 1),
  });

  const trend = statBadge?.trend || 'neutral';
  const trendColor = trend === 'up' ? BRAND.greenBright : trend === 'down' ? BRAND.alertRed : BRAND.gold;
  const trendLabel = trend === 'up' ? '▲ AL ALZA' : trend === 'down' ? '▼ ALERTA' : '● DATO CLAVE';

  return (
    <AbsoluteFill
      style={{
        ...IG_SAFE_ZONE,
        justifyContent: hasCaptions ? 'flex-start' : 'center',
        alignItems: 'stretch',
        opacity: fadeOut,
      }}
    >
      <div
        style={{
          background: 'rgba(10, 28, 19, 0.88)',
          border: `2px solid ${trendColor}`,
          borderRadius: 24,
          padding: '30px 34px',
          boxShadow: '0 22px 50px rgba(0,0,0,0.65)',
          transform: `scale(${cardScale})`,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <span
            style={{
              fontFamily: FONT_BODY,
              fontSize: 22,
              fontWeight: 800,
              letterSpacing: '1.5px',
              textTransform: 'uppercase',
              color: 'rgba(250,248,244,0.8)',
            }}
          >
            {brandTag || 'DATO DE CAMPO'}
          </span>
          <span
            style={{
              background: trendColor,
              color: '#06150d',
              fontFamily: FONT_BODY,
              fontSize: 20,
              fontWeight: 900,
              padding: '6px 14px',
              borderRadius: 999,
              letterSpacing: '0.8px',
            }}
          >
            {trendLabel}
          </span>
        </div>

        <p
          style={{
            margin: 0,
            fontFamily: FONT_DISPLAY,
            fontSize: statBadge?.value ? 86 : 62,
            fontWeight: 900,
            lineHeight: 1.05,
            color: BRAND.gold,
            letterSpacing: '-1.5px',
            textShadow: '0 4px 20px rgba(0,0,0,0.6)',
          }}
        >
          {statBadge?.value || title}
        </p>

        <div
          style={{
            height: 8,
            borderRadius: 99,
            background: 'rgba(255,255,255,0.12)',
            marginTop: 18,
            marginBottom: 16,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${barWidth}%`,
              height: '100%',
              background: `linear-gradient(90deg, ${BRAND.greenBright}, ${trendColor})`,
              borderRadius: 99,
            }}
          />
        </div>

        <p
          style={{
            margin: 0,
            fontFamily: FONT_BODY,
            fontSize: 34,
            fontWeight: 700,
            color: BRAND.cream,
            lineHeight: 1.25,
          }}
        >
          {statBadge?.label || title}
        </p>

        {(statBadge?.compare || (!hasCaptions && subtitle)) ? (
          <p
            style={{
              margin: '10px 0 0 0',
              fontFamily: FONT_BODY,
              fontSize: 26,
              fontWeight: 500,
              color: 'rgba(250,248,244,0.78)',
            }}
          >
            {statBadge?.compare || subtitle}
          </p>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

/** 3. KINETIC-EDITORIAL: Palabras escalonadas con física spring y acento dorado */
const KineticEditorialOverlay: React.FC<OverlayProps> = ({
  title,
  subtitle,
  isHookScene,
  hasCaptions,
  durationFrames,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useSceneFadeOut(frame, durationFrames);
  const words = (title || '').trim().split(/\s+/).filter(Boolean);

  return (
    <AbsoluteFill
      style={{
        ...IG_SAFE_ZONE,
        justifyContent: hasCaptions ? 'flex-start' : 'flex-end',
        alignItems: 'flex-start',
        opacity: fadeOut,
      }}
    >
      <div style={{ maxWidth: '100%' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px 14px' }}>
          {words.map((word, i) => {
            const delay = isHookScene ? 0 : i * 2;
            const prog = isHookScene
              ? 1
              : spring({ frame: Math.max(0, frame - delay), fps, config: { damping: 15, stiffness: 220 } });
            const y = interpolate(prog, [0, 1], [26, 0]);
            const highlight = isHighlightWord(word);
            return (
              <span
                key={i}
                style={{
                  display: 'inline-block',
                  fontFamily: FONT_DISPLAY,
                  fontSize: words.length > 6 ? 58 : 70,
                  fontWeight: 900,
                  lineHeight: 1.08,
                  textTransform: 'uppercase',
                  color: highlight ? BRAND.gold : BRAND.cream,
                  background: highlight ? 'rgba(12, 45, 28, 0.85)' : 'transparent',
                  padding: highlight ? '4px 12px' : 0,
                  borderRadius: highlight ? 10 : 0,
                  textShadow: '0 6px 24px rgba(0,0,0,0.92)',
                  transform: `translateY(${y}px)`,
                  opacity: Math.max(isHookScene ? 1 : 0.01, prog),
                }}
              >
                {word}
              </span>
            );
          })}
        </div>

        {subtitle && !hasCaptions ? (
          <div
            style={{
              marginTop: 18,
              borderLeft: `5px solid ${BRAND.greenBright}`,
              paddingLeft: 18,
              opacity: interpolate(frame, [6, 18], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }),
            }}
          >
            <p
              style={{
                margin: 0,
                fontFamily: FONT_BODY,
                fontSize: 32,
                fontWeight: 600,
                color: 'rgba(250,248,244,0.9)',
                textShadow: '0 3px 12px rgba(0,0,0,0.9)',
              }}
            >
              {subtitle}
            </p>
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

/** 4. LOWER-THIRD-PRO: Barra broadcast limpia para presentador/talking-head */
const LowerThirdProOverlay: React.FC<OverlayProps> = ({
  title,
  subtitle,
  isHookScene,
  hasCaptions,
  durationFrames,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useSceneFadeOut(frame, durationFrames);

  const slideX = isHookScene
    ? 0
    : spring({ frame, fps, config: { damping: 18, stiffness: 200 }, from: -36, to: 0 });

  return (
    <AbsoluteFill
      style={{
        ...IG_SAFE_ZONE,
        justifyContent: hasCaptions ? 'flex-start' : 'flex-end',
        alignItems: 'flex-start',
        opacity: fadeOut,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'stretch',
          background: BRAND.scrimDark,
          borderRadius: 16,
          overflow: 'hidden',
          border: '1px solid rgba(250, 204, 21, 0.35)',
          boxShadow: '0 14px 36px rgba(0,0,0,0.55)',
          transform: `translateX(${slideX}px)`,
          maxWidth: '100%',
        }}
      >
        <div style={{ width: 10, background: `linear-gradient(180deg, ${BRAND.gold}, ${BRAND.greenBright})` }} />
        <div style={{ padding: '18px 26px' }}>
          <p
            style={{
              margin: 0,
              fontFamily: FONT_DISPLAY,
              fontSize: 42,
              fontWeight: 900,
              lineHeight: 1.12,
              textTransform: 'uppercase',
              color: BRAND.cream,
            }}
          >
            {title}
          </p>
          {subtitle && !hasCaptions ? (
            <p
              style={{
                margin: '8px 0 0 0',
                fontFamily: FONT_BODY,
                fontSize: 26,
                fontWeight: 500,
                color: 'rgba(250,248,244,0.82)',
              }}
            >
              {subtitle}
            </p>
          ) : null}
        </div>
      </div>
    </AbsoluteFill>
  );
};

/** 5. CTA-CARD: Tarjeta de cierre orientada a guardados/compartidos + marca HelpMeAgro */
const CtaCardOverlay: React.FC<OverlayProps> = ({
  title,
  subtitle,
  hasCaptions,
  durationFrames,
  ctaBadge,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useSceneFadeOut(frame, durationFrames);

  const scaleIn = spring({ frame, fps, config: { damping: 15, stiffness: 200 }, from: 0.9, to: 1 });
  const pulse = 1 + Math.sin(frame * 0.16) * 0.025;

  return (
    <AbsoluteFill
      style={{
        ...IG_SAFE_ZONE,
        justifyContent: hasCaptions ? 'flex-start' : 'center',
        alignItems: 'center',
        textAlign: 'center',
        opacity: fadeOut,
      }}
    >
      <div
        style={{
          background: 'rgba(10, 28, 19, 0.90)',
          border: `2px solid ${BRAND.gold}`,
          borderRadius: 26,
          padding: '32px 36px',
          boxShadow: '0 24px 56px rgba(0,0,0,0.68)',
          transform: `scale(${scaleIn})`,
          maxWidth: '100%',
        }}
      >
        <p
          style={{
            margin: '0 0 12px 0',
            fontFamily: FONT_BODY,
            fontSize: 22,
            fontWeight: 800,
            letterSpacing: '2px',
            textTransform: 'uppercase',
            color: BRAND.greenBright,
          }}
        >
          HELPMEAGRO · APP DE CAMPO
        </p>

        <p
          style={{
            margin: 0,
            fontFamily: FONT_DISPLAY,
            fontSize: 54,
            fontWeight: 900,
            lineHeight: 1.12,
            textTransform: 'uppercase',
            color: BRAND.cream,
          }}
        >
          {title}
        </p>

        {subtitle && !hasCaptions ? (
          <p
            style={{
              margin: '14px 0 0 0',
              fontFamily: FONT_BODY,
              fontSize: 28,
              fontWeight: 500,
              color: 'rgba(250,248,244,0.86)',
            }}
          >
            {subtitle}
          </p>
        ) : null}

        <div
          style={{
            marginTop: 24,
            display: 'inline-block',
            background: BRAND.gold,
            color: '#071c11',
            fontFamily: FONT_DISPLAY,
            fontSize: 28,
            fontWeight: 900,
            padding: '14px 30px',
            borderRadius: 999,
            textTransform: 'uppercase',
            letterSpacing: '0.6px',
            transform: `scale(${pulse})`,
            boxShadow: '0 8px 24px rgba(250,204,21,0.45)',
          }}
        >
          {ctaBadge || 'GUÁRDALO Y COMPÁRTELO'}
        </div>
      </div>
    </AbsoluteFill>
  );
};

const OVERLAY_BY_STYLE: Record<StyleId, React.FC<OverlayProps>> = {
  'editorial-hook': EditorialHookOverlay,
  'data-stat': DataStatOverlay,
  'kinetic-editorial': KineticEditorialOverlay,
  'lower-third-pro': LowerThirdProOverlay,
  'cta-card': CtaCardOverlay,
};

// ─── Escena individual ──────────────────────────────────────────────────────
const Scene: React.FC<{
  scene: SwarmScene;
  sceneIndex: number;
  totalScenes: number;
  durationFrames: number;
  sfxUrls?: SfxUrls | null;
}> = ({ scene, sceneIndex, totalScenes, durationFrames, sfxUrls }) => {
  const isTalking = scene.role === 'talking' || Boolean(scene.spokenDialog);
  const isHook = sceneIndex === 0;
  const isFinal = sceneIndex === totalScenes - 1;
  const statBadge = inferStatBadge(scene);
  const captions = Array.isArray(scene.captions) ? scene.captions : [];
  const hasCaptions = captions.length > 0;

  const styleId = resolveStyleId(scene.animationStyle, {
    isTalking,
    isHook,
    isFinal,
    hasStat: Boolean(statBadge),
    hasCta: Boolean(scene.ctaBadge),
    sceneIndex,
  });

  const OverlayComp = OVERLAY_BY_STYLE[styleId];
  const isVideo = isVideoAsset(scene.url);
  const hasVoiceOver = Boolean(scene.voiceOverUrl);
  const clipVolume = hasVoiceOver
    ? 0.15
    : (isTalking ? 1 : (isVideo && scene.hasNativeAudio ? 0.65 : (isVideo ? 0.35 : 0)));

  const displayTitle = isTalking
    ? (scene.title || '').trim().split(/\s+/).slice(0, 6).join(' ')
    : (scene.title || '');
  const displaySubtitle = isTalking
    ? (scene.subtitle || '').trim().split(/\s+/).slice(0, 8).join(' ')
    : (scene.subtitle || '');

  return (
    <AbsoluteFill style={{ backgroundColor: BRAND.emeraldDark }}>
      <SceneBackground
        url={scene.url}
        sceneIndex={sceneIndex}
        durationFrames={durationFrames}
        clipVolume={clipVolume}
      />

      <EditorialScrim talkingHead={isTalking} hasCaptions={hasCaptions} styleId={styleId} />

      {/* Locución por escena (Edge-TTS nube para Reels de imágenes) */}
      {scene.voiceOverUrl ? <Audio src={scene.voiceOverUrl} volume={1.0} /> : null}

      {/* SFX sutiles de transición / impacto / cierre */}
      {sceneIndex > 0 && sfxUrls?.whoosh ? (
        <Sequence from={0} durationInFrames={18}>
          <Audio src={sfxUrls.whoosh} volume={0.22} />
        </Sequence>
      ) : null}
      {(styleId === 'data-stat' || isHook) && sfxUrls?.pop ? (
        <Sequence from={2} durationInFrames={12}>
          <Audio src={sfxUrls.pop} volume={0.18} />
        </Sequence>
      ) : null}
      {isFinal && styleId === 'cta-card' && sfxUrls?.chime ? (
        <Sequence from={4} durationInFrames={24}>
          <Audio src={sfxUrls.chime} volume={0.16} />
        </Sequence>
      ) : null}

      {displayTitle || statBadge ? (
        <OverlayComp
          title={displayTitle}
          subtitle={displaySubtitle}
          isHookScene={isHook}
          hasCaptions={hasCaptions}
          durationFrames={durationFrames}
          statBadge={statBadge}
          ctaBadge={scene.ctaBadge || null}
          brandTag={scene.brandTag || null}
        />
      ) : null}

      {hasCaptions ? <DynamicCaptionsOverlay captions={captions} /> : null}
    </AbsoluteFill>
  );
};

// ─── Transiciones editoriales ágiles (sin flip 3D barato) ───────────────────
function getTransition(index: number): import('@remotion/transitions').TransitionPresentation<Record<string, unknown>> {
  const transitions = [
    () => slide({ direction: 'from-right' }),
    () => fade(),
    () => wipe({ direction: 'from-right' }),
    () => slide({ direction: 'from-left' }),
  ];
  return transitions[index % transitions.length]() as import('@remotion/transitions').TransitionPresentation<Record<string, unknown>>;
}

// ─── Composición raíz SwarmReel ─────────────────────────────────────────────
export const SwarmReel: React.FC<SwarmReelProps> = ({
  scenes,
  bgmUrl = null,
  bgmVolume = 0.24,
  sfxUrls = null,
}) => {
  if (!scenes || scenes.length === 0) return null;

  const totalFrames = calculateTotalSwarmFrames(scenes);
  const hasAnyVoice = scenes.some(
    (s) => s.role === 'talking' || Boolean(s.spokenDialog) || Boolean(s.voiceOverUrl)
  );
  const targetBgm = hasAnyVoice ? Math.min(bgmVolume, 0.085) : bgmVolume;

  return (
    <AbsoluteFill style={{ backgroundColor: BRAND.emeraldDark }}>
      {bgmUrl ? (
        <Audio
          src={bgmUrl}
          volume={(f) => {
            const fadeIn = interpolate(f, [0, 18], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
            const fadeOut = interpolate(f, [Math.max(0, totalFrames - 24), totalFrames], [1, 0], {
              extrapolateLeft: 'clamp',
              extrapolateRight: 'clamp',
            });
            return targetBgm * fadeIn * fadeOut;
          }}
        />
      ) : null}

      <TransitionSeries>
        {scenes.map((scene, i) => {
          const durationFrames = resolveSceneFrames(scene);
          return (
            <React.Fragment key={i}>
              <TransitionSeries.Sequence durationInFrames={durationFrames}>
                <Scene
                  scene={scene}
                  sceneIndex={i}
                  totalScenes={scenes.length}
                  durationFrames={durationFrames}
                  sfxUrls={sfxUrls}
                />
              </TransitionSeries.Sequence>
              {i < scenes.length - 1 && (
                <TransitionSeries.Transition
                  presentation={getTransition(i)}
                  timing={
                    i % 2 === 0
                      ? springTiming({ config: { damping: 200 }, durationInFrames: TRANSITION_FRAMES })
                      : linearTiming({ durationInFrames: TRANSITION_FRAMES })
                  }
                />
              )}
            </React.Fragment>
          );
        })}
      </TransitionSeries>

      <GlobalProgressBar totalFrames={totalFrames} />
    </AbsoluteFill>
  );
};
