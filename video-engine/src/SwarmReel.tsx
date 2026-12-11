import {
  AbsoluteFill,
  Img,
  interpolate,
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
import { flip } from '@remotion/transitions/flip';
import { loadFont as loadInter } from '@remotion/google-fonts/Inter';
import { loadFont as loadPlayfair } from '@remotion/google-fonts/PlayfairDisplay';
import React from 'react';

// ─── Google Fonts (solo pesos/subsets usados → evita 100+ requests y timeouts) ─
const { fontFamily: interFamily } = loadInter('normal', {
  weights: ['400', '600', '700'],
  subsets: ['latin', 'latin-ext'],
  ignoreTooManyRequestsWarning: true,
});
const { fontFamily: playfairFamily } = loadPlayfair('normal', {
  weights: ['700'],
  subsets: ['latin', 'latin-ext'],
  ignoreTooManyRequestsWarning: true,
});

const FONT_TITLE = playfairFamily;
const FONT_BODY = interFamily;
const FONT_MONO = '"JetBrains Mono", "Courier New", monospace';

// ─── Constantes ─────────────────────────────────────────────────────────────
const SCENE_FRAMES = 240;      // 8 s a 30 fps (alineado con clips Veo)
const TRANSITION_FRAMES = 18;  // 0.6 s de transición
const FADEOUT_START = SCENE_FRAMES - 30; // Fade-out cerca del final

// ─── Estilos de fondo ───────────────────────────────────────────────────────
type StyleId = 'cinematic' | 'glitch' | 'slide-up' | 'zoom-reveal' | 'split' | 'typewriter' | 'neon-glow' | 'minimal-bar';
type SceneRole = 'talking' | 'broll';

export type SwarmScene = {
  url: string;
  title: string;
  subtitle: string;
  animationStyle?: string | null;
  mood?: string | null;
  spokenDialog?: string | null;
  hasNativeAudio?: boolean;
  role?: SceneRole | null;
};

export type SwarmReelProps = {
  scenes: SwarmScene[];
  bgmUrl?: string | null;
  bgmVolume?: number;
};

const ANIMATION_STYLES: StyleId[] = [
  'cinematic',
  'slide-up',
  'zoom-reveal',
  'split',
  'glitch',
  'typewriter',
  'neon-glow',
  'minimal-bar',
];

// ─── Fade-out helper ────────────────────────────────────────────────────────
function useFadeOut(frame: number): number {
  return interpolate(frame, [FADEOUT_START, SCENE_FRAMES], [1, 0], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
    easing: Easing.bezier(0.4, 0, 1, 1),
  });
}

// ─── Background ─────────────────────────────────────────────────────────────
const SceneBackground: React.FC<{ url: string; styleId: StyleId; clipVolume: number }> = ({
  url, styleId, clipVolume,
}) => {
  const frame = useCurrentFrame();
  const isVideo = url.toLowerCase().endsWith('.mp4') || url.toLowerCase().includes('.mp4');

  const scaleStart = styleId === 'zoom-reveal' ? 1.35 : 1.05;
  const scaleEnd   = styleId === 'zoom-reveal' ? 1.0  : 1.22;
  const scale = interpolate(frame, [0, SCENE_FRAMES], [scaleStart, scaleEnd], {
    extrapolateRight: 'clamp',
    easing: Easing.bezier(0.45, 0, 0.55, 1),
  });

  const panX = (styleId === 'slide-up' || styleId === 'split')
    ? interpolate(frame, [0, SCENE_FRAMES], [-30, 30], { extrapolateRight: 'clamp' })
    : 0;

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
            width: '100%', height: '100%', objectFit: 'cover',
            transform: `scale(${scale}) translateX(${panX}px)`,
          }}
        />
      )}
    </>
  );
};

// ─── Overlays de gradiente ──────────────────────────────────────────────────
const Gradient: React.FC<{ styleId: StyleId; talkingHead?: boolean }> = ({ styleId, talkingHead }) => {
  // Talking-head: gradiente suave solo abajo para no tapar boca/ojos
  if (talkingHead) {
    return (
      <AbsoluteFill
        style={{
          background: 'linear-gradient(to top, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.18) 22%, rgba(0,0,0,0) 42%)',
        }}
      />
    );
  }

  const gradients: Record<StyleId, string> = {
    'cinematic':    'linear-gradient(to top, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.10) 60%)',
    'glitch':       'linear-gradient(160deg, rgba(10,0,30,0.82) 0%, rgba(0,0,0,0.30) 100%)',
    'slide-up':     'linear-gradient(to top, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.20) 55%)',
    'zoom-reveal':  'radial-gradient(ellipse at center, rgba(0,0,0,0.0) 0%, rgba(0,0,0,0.75) 100%)',
    'split':        'linear-gradient(to right, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.10) 60%)',
    'typewriter':   'linear-gradient(to bottom, rgba(0,0,0,0.80) 0%, rgba(0,0,0,0.20) 50%, rgba(0,0,0,0.80) 100%)',
    'neon-glow':    'linear-gradient(to top, rgba(0,0,20,0.92) 0%, rgba(0,0,40,0.30) 60%)',
    'minimal-bar':  'linear-gradient(to top, rgba(0,0,0,0.90) 0%, rgba(0,0,0,0.05) 40%)',
  };
  return <AbsoluteFill style={{ background: gradients[styleId] }} />;
};

// ─── Progress Bar ───────────────────────────────────────────────────────────
const ProgressBar: React.FC<{ sceneIndex: number; totalScenes: number }> = ({ sceneIndex, totalScenes }) => {
  const frame = useCurrentFrame();
  const progress = interpolate(frame, [0, SCENE_FRAMES], [0, 1], { extrapolateRight: 'clamp' });
  const segmentWidth = 100 / totalScenes;
  const completedWidth = sceneIndex * segmentWidth;
  const currentWidth = progress * segmentWidth;

  return (
    <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '4px', background: 'rgba(255,255,255,0.15)' }}>
      <div style={{
        height: '100%',
        width: `${completedWidth + currentWidth}%`,
        background: 'linear-gradient(90deg, #00f0ff, #7b2fbe)',
        transition: 'none',
      }} />
    </div>
  );
};

// ─── Zona segura de Instagram Reels 9:16 ────────────────────────────────────
// Evita solapamiento con la barra superior, los botones laterales derechos y la descripción inferior.
const IG_SAFE_ZONE: React.CSSProperties = {
  paddingTop: 180,
  paddingBottom: 300,
  paddingRight: 140,
  paddingLeft: 60,
  boxSizing: 'border-box',
};

type TextCompProps = {
  title: string;
  subtitle: string;
  isHookScene?: boolean;
};

// ─── Componentes de texto por estilo ────────────────────────────────────────

const CinematicText: React.FC<TextCompProps> = ({ title, subtitle, isHookScene = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useFadeOut(frame);

  const titleOpacity = (isHookScene
    ? 1
    : interpolate(frame, [0, Math.max(1, fps * 0.25)], [0.85, 1], { extrapolateRight: 'clamp', easing: Easing.bezier(0.16, 1, 0.3, 1) })
  ) * fadeOut;
  const titleY = isHookScene
    ? 0
    : interpolate(frame, [0, Math.max(1, fps * 0.3)], [24, 0], { extrapolateRight: 'clamp', easing: Easing.bezier(0.16, 1, 0.3, 1) });
  const subOpacity = interpolate(frame, [fps * 0.3, fps * 0.9], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) * fadeOut;
  const lineScale = isHookScene
    ? 1
    : interpolate(frame, [fps * 0.2, fps * 0.7], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });

  return (
    <AbsoluteFill style={{ justifyContent: 'flex-end', alignItems: 'flex-start', ...IG_SAFE_ZONE }}>
      <div>
        <p style={{ color: '#fff', fontSize: '82px', fontWeight: 900, fontFamily: FONT_TITLE, lineHeight: 1.05, textTransform: 'uppercase', letterSpacing: '-2px', textShadow: '0 4px 30px rgba(0,0,0,0.8)', opacity: titleOpacity, transform: `translateY(${titleY}px)`, margin: 0 }}>{title}</p>
        <div style={{ height: '4px', background: 'linear-gradient(90deg, #00f0ff, #7b2fbe)', marginTop: '18px', transform: `scaleX(${lineScale * fadeOut})`, transformOrigin: 'left' }} />
        <p style={{ color: 'rgba(255,255,255,0.85)', fontSize: '36px', fontWeight: 400, fontFamily: FONT_BODY, marginTop: '16px', opacity: subOpacity, letterSpacing: '1px' }}>{subtitle}</p>
      </div>
    </AbsoluteFill>
  );
};

const GlitchText: React.FC<TextCompProps> = ({ title, subtitle, isHookScene = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useFadeOut(frame);

  const glitchFrames = [12, 28, 72, 105, 130];
  const isGlitch = glitchFrames.some(f => Math.abs(frame - f) < 3);
  const offsetR = isGlitch ? Math.sin(frame * 37) * 6 : 0;
  const offsetB = isGlitch ? Math.sin(frame * 53 + 1) * -5 : 0;

  const enter = (isHookScene
    ? 1
    : interpolate(frame, [0, Math.max(1, fps * 0.25)], [0.85, 1], { extrapolateRight: 'clamp', easing: Easing.bezier(0.34, 1.56, 0.64, 1) })
  ) * fadeOut;
  const scaleIn = isHookScene
    ? 1
    : interpolate(frame, [0, Math.max(1, fps * 0.25)], [0.94, 1], { extrapolateRight: 'clamp', easing: Easing.bezier(0.34, 1.56, 0.64, 1) });

  const titleStyle: React.CSSProperties = { fontSize: '90px', fontWeight: 900, textTransform: 'uppercase', fontFamily: FONT_MONO, lineHeight: 1, margin: 0, opacity: enter, transform: `scale(${scaleIn})` };

  return (
    <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center', ...IG_SAFE_ZONE }}>
      <div style={{ textAlign: 'center', position: 'relative', maxWidth: '100%' }}>
        <p style={{ ...titleStyle, color: 'rgba(255,50,50,0.75)', position: 'absolute', left: 0, right: 0, transform: `scale(${scaleIn}) translateX(${offsetR}px)` }}>{title}</p>
        <p style={{ ...titleStyle, color: 'rgba(50,100,255,0.75)', position: 'absolute', left: 0, right: 0, transform: `scale(${scaleIn}) translateX(${offsetB}px)` }}>{title}</p>
        <p style={{ ...titleStyle, color: '#fff', position: 'relative' }}>{title}</p>
        <Sequence from={fps * 0.4} premountFor={fps}>
          <p style={{ color: '#0ff', fontSize: '34px', fontFamily: FONT_MONO, letterSpacing: '4px', marginTop: '24px', opacity: interpolate(frame - fps * 0.4, [0, fps * 0.4], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) * fadeOut }}>{'>  '}{subtitle}</p>
        </Sequence>
      </div>
    </AbsoluteFill>
  );
};

const SlideUpText: React.FC<TextCompProps> = ({ title, subtitle, isHookScene = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useFadeOut(frame);
  const words = title.split(' ');

  return (
    <AbsoluteFill style={{ justifyContent: 'flex-end', ...IG_SAFE_ZONE }}>
      <div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', overflow: 'hidden' }}>
          {words.map((word, i) => {
            const delay = isHookScene ? 0 : i * 3;
            const progress = isHookScene
              ? 1
              : interpolate(frame - delay, [0, Math.max(1, fps * 0.3)], [0.85, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.bezier(0.22, 1, 0.36, 1) });
            const offsetY = isHookScene ? 0 : interpolate(progress, [0.85, 1], [24, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
            return (
              <div key={i} style={{ overflow: 'hidden' }}>
                <span style={{ display: 'block', color: '#fff', fontSize: '80px', fontWeight: 900, fontFamily: FONT_BODY, textTransform: 'uppercase', lineHeight: 1.1, textShadow: '0 8px 30px rgba(0,0,0,0.9)', transform: `translateY(${offsetY}px)`, opacity: progress * fadeOut }}>{word}</span>
              </div>
            );
          })}
        </div>
        <Sequence from={fps * 0.6} premountFor={fps}>
          <p style={{ color: 'rgba(255,255,255,0.80)', fontSize: '36px', fontFamily: FONT_BODY, marginTop: '14px', opacity: interpolate(frame - fps * 0.6, [0, fps * 0.4], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) * fadeOut }}>{subtitle}</p>
        </Sequence>
      </div>
    </AbsoluteFill>
  );
};

const ZoomRevealText: React.FC<TextCompProps> = ({ title, subtitle, isHookScene = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useFadeOut(frame);

  const reveal = (isHookScene
    ? 1
    : interpolate(frame, [0, Math.max(1, fps * 0.3)], [0.85, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.bezier(0.16, 1, 0.3, 1) })
  ) * fadeOut;
  const titleScale = isHookScene
    ? 1
    : interpolate(frame, [0, Math.max(1, fps * 0.3)], [1.15, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.bezier(0.16, 1, 0.3, 1) });

  return (
    <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center', textAlign: 'center', ...IG_SAFE_ZONE }}>
      <div>
        <p style={{ color: '#fff', fontSize: '94px', fontWeight: 900, fontFamily: FONT_TITLE, textTransform: 'uppercase', lineHeight: 1.0, textShadow: '0 0 60px rgba(255,255,255,0.4)', opacity: reveal, transform: `scale(${titleScale})`, margin: 0 }}>{title}</p>
        <Sequence from={fps * 0.5} premountFor={fps}>
          <p style={{ color: '#fff', fontSize: '38px', marginTop: '28px', fontFamily: FONT_BODY, letterSpacing: '8px', textTransform: 'uppercase', opacity: interpolate(frame - fps * 0.5, [0, fps * 0.4], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) * fadeOut }}>{subtitle}</p>
        </Sequence>
      </div>
    </AbsoluteFill>
  );
};

const SplitText: React.FC<TextCompProps> = ({ title, subtitle, isHookScene = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useFadeOut(frame);

  const enterLeft = isHookScene
    ? 0
    : interpolate(frame, [0, Math.max(1, fps * 0.3)], [-80, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.bezier(0.22, 1, 0.36, 1) });
  const enterRight = interpolate(frame, [fps * 0.25, fps * 0.85], [160, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.bezier(0.22, 1, 0.36, 1) });
  const opLeft = (isHookScene
    ? 1
    : interpolate(frame, [0, Math.max(1, fps * 0.25)], [0.85, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
  ) * fadeOut;
  const opRight = interpolate(frame, [fps * 0.25, fps * 0.7], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) * fadeOut;

  return (
    <AbsoluteFill style={{ justifyContent: 'center', flexDirection: 'column', gap: '20px', ...IG_SAFE_ZONE }}>
      <p style={{ color: '#fff', fontSize: '86px', fontWeight: 900, fontFamily: FONT_TITLE, textTransform: 'uppercase', lineHeight: 1.05, margin: 0, textShadow: '0 6px 30px rgba(0,0,0,0.8)', transform: `translateX(${enterLeft}px)`, opacity: opLeft }}>{title}</p>
      <p style={{ color: 'rgba(255,255,255,0.80)', fontSize: '38px', fontFamily: FONT_BODY, textAlign: 'right', margin: 0, transform: `translateX(${enterRight}px)`, opacity: opRight }}>{subtitle}</p>
    </AbsoluteFill>
  );
};

const TypewriterText: React.FC<TextCompProps> = ({ title, subtitle, isHookScene = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useFadeOut(frame);

  const titleChars = isHookScene ? title.length : Math.max(1, Math.floor((frame + 2) / 2));
  const titleVisible = title.slice(0, titleChars);
  const subStart = isHookScene ? fps * 0.3 : (title.length * 2) + fps * 0.3;
  const subChars = Math.max(0, Math.floor((frame - subStart) / 1.5));
  const subVisible = subtitle.slice(0, subChars);
  const cursor = frame % 30 < 20 ? '|' : '';

  return (
    <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'flex-start', opacity: fadeOut, ...IG_SAFE_ZONE }}>
      <div>
        <p style={{ color: '#fff', fontSize: '74px', fontWeight: 700, fontFamily: FONT_MONO, lineHeight: 1.1, textTransform: 'uppercase', textShadow: '0 4px 20px rgba(0,0,0,0.9)', margin: 0 }}>{titleVisible}{titleChars < title.length ? cursor : ''}</p>
        {subVisible.length > 0 && (
          <p style={{ color: '#0ff', fontSize: '34px', fontFamily: FONT_MONO, marginTop: '20px', letterSpacing: '2px' }}>{subVisible}{subChars < subtitle.length ? cursor : ''}</p>
        )}
      </div>
    </AbsoluteFill>
  );
};

/** NEON-GLOW — título con resplandor neón animado */
const NeonGlowText: React.FC<TextCompProps> = ({ title, subtitle, isHookScene = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useFadeOut(frame);

  const enter = (isHookScene
    ? 1
    : interpolate(frame, [0, Math.max(1, fps * 0.25)], [0.85, 1], { extrapolateRight: 'clamp', easing: Easing.bezier(0.16, 1, 0.3, 1) })
  ) * fadeOut;
  const glowPulse = Math.sin(frame * 0.08) * 15 + 40;
  const subEnter = interpolate(frame, [fps * 0.4, fps * 1.0], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) * fadeOut;

  return (
    <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center', textAlign: 'center', ...IG_SAFE_ZONE }}>
      <div>
        <p style={{ color: '#00f0ff', fontSize: '88px', fontWeight: 900, fontFamily: FONT_BODY, textTransform: 'uppercase', lineHeight: 1.05, margin: 0, opacity: enter, textShadow: `0 0 ${glowPulse}px rgba(0,240,255,0.6), 0 0 ${glowPulse * 2}px rgba(0,240,255,0.3), 0 4px 20px rgba(0,0,0,0.9)`, letterSpacing: '-1px' }}>{title}</p>
        <p style={{ color: 'rgba(255,255,255,0.7)', fontSize: '36px', fontFamily: FONT_BODY, fontWeight: 400, marginTop: '24px', opacity: subEnter, letterSpacing: '3px' }}>{subtitle}</p>
      </div>
    </AbsoluteFill>
  );
};

/** MINIMAL-BAR — barra inferior con texto limpio (talking-head friendly) en zona segura 9:16 */
const MinimalBarText: React.FC<TextCompProps> = ({ title, subtitle, isHookScene = false }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fadeOut = useFadeOut(frame);

  const barSlide = isHookScene
    ? 0
    : interpolate(frame, [0, Math.max(1, fps * 0.25)], [24, 0], { extrapolateRight: 'clamp', easing: Easing.bezier(0.22, 1, 0.36, 1) });
  const textOp = (isHookScene
    ? 1
    : interpolate(frame, [0, Math.max(1, fps * 0.25)], [0.85, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
  ) * fadeOut;
  const accentWidth = isHookScene
    ? 100
    : interpolate(frame, [0, Math.max(1, fps * 0.4)], [30, 100], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });

  return (
    <AbsoluteFill style={{ justifyContent: 'flex-end', ...IG_SAFE_ZONE }}>
      <div style={{ background: 'rgba(0,0,0,0.78)', backdropFilter: 'blur(16px)', borderRadius: '16px', padding: '24px 32px', transform: `translateY(${barSlide}px)`, opacity: fadeOut }}>
        <div style={{ width: `${accentWidth}%`, height: '2px', background: 'linear-gradient(90deg, #c4a35a, #2d6a4f)', marginBottom: '14px' }} />
        <p style={{ color: '#fff', fontSize: '48px', fontWeight: 800, fontFamily: FONT_BODY, textTransform: 'uppercase', lineHeight: 1.1, margin: 0, opacity: textOp }}>{title}</p>
        {subtitle ? (
          <p style={{ color: 'rgba(255,255,255,0.65)', fontSize: '26px', fontFamily: FONT_BODY, fontWeight: 400, marginTop: '8px', opacity: textOp }}>{subtitle}</p>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

// ─── Mapa de componentes de texto ───────────────────────────────────────────
const TEXT_COMPONENTS: Record<StyleId, React.FC<TextCompProps>> = {
  'cinematic':   CinematicText,
  'glitch':      GlitchText,
  'slide-up':    SlideUpText,
  'zoom-reveal': ZoomRevealText,
  'split':       SplitText,
  'typewriter':  TypewriterText,
  'neon-glow':   NeonGlowText,
  'minimal-bar': MinimalBarText,
};

// ─── Escena individual ──────────────────────────────────────────────────────
const Scene: React.FC<{
  url: string;
  title: string;
  subtitle: string;
  sceneIndex: number;
  totalScenes: number;
  animationStyle?: string | null;
  hasNativeAudio?: boolean;
  role?: SceneRole | null;
  spokenDialog?: string | null;
}> = ({
  url, title, subtitle, sceneIndex, totalScenes, animationStyle,
  hasNativeAudio, role, spokenDialog,
}) => {
  const isTalking = role === 'talking' || !!spokenDialog;
  const requested = (animationStyle || '').toLowerCase().replace(/_/g, '-') as StyleId;
  // Talking-head: barra inferior corta para no tapar la cara
  const styleId: StyleId = isTalking
    ? 'minimal-bar'
    : (ANIMATION_STYLES.includes(requested)
      ? requested
      : ANIMATION_STYLES[sceneIndex % ANIMATION_STYLES.length]);
  const TextComp = TEXT_COMPONENTS[styleId];
  // Diálogo/lip-sync a volumen pleno; B-roll con ambiente un poco más bajo; sin audio → 0
  const isVideo = url.toLowerCase().includes('.mp4');
  const clipVolume = isTalking ? 1 : (isVideo && hasNativeAudio ? 0.65 : (isVideo ? 0.45 : 0));

  const displayTitle = isTalking
    ? title.trim().split(/\s+/).slice(0, 6).join(' ')
    : title;
  const displaySubtitle = isTalking
    ? (subtitle || '').trim().split(/\s+/).slice(0, 8).join(' ')
    : subtitle;

  return (
    <AbsoluteFill style={{ backgroundColor: '#000' }}>
      <SceneBackground url={url} styleId={styleId} clipVolume={clipVolume} />
      <Gradient styleId={styleId} talkingHead={isTalking} />
      <TextComp title={displayTitle} subtitle={displaySubtitle} isHookScene={sceneIndex === 0} />
      <ProgressBar sceneIndex={sceneIndex} totalScenes={totalScenes} />
    </AbsoluteFill>
  );
};

// ─── Selección de transición ────────────────────────────────────────────────
function getTransition(index: number): import('@remotion/transitions').TransitionPresentation<Record<string, unknown>> {
  const transitions = [
    () => fade(),
    () => slide({ direction: 'from-right' }),
    () => slide({ direction: 'from-left' }),
    () => wipe({ direction: 'from-right' }),
    () => flip({ direction: 'from-right' }),
  ];
  return transitions[index % transitions.length]() as import('@remotion/transitions').TransitionPresentation<Record<string, unknown>>;
}

// ─── Composición raíz ────────────────────────────────────────────────────────
export const SwarmReel: React.FC<SwarmReelProps> = ({
  scenes,
  bgmUrl = null,
  bgmVolume = 0.28,
}) => {
  if (!scenes || scenes.length === 0) return null;

  // Duck automático solo si hay diálogo nativo (no por ambiente B-roll)
  const hasDialog = scenes.some(
    (s) => s.role === 'talking' || !!s.spokenDialog
  );
  const effectiveBgmVolume = hasDialog ? Math.min(bgmVolume, 0.08) : bgmVolume;

  return (
    <AbsoluteFill style={{ backgroundColor: '#000' }}>
      {bgmUrl ? <Audio src={bgmUrl} volume={effectiveBgmVolume} /> : null}
      <TransitionSeries>
        {scenes.map((scene, i) => (
          <React.Fragment key={i}>
            <TransitionSeries.Sequence durationInFrames={SCENE_FRAMES}>
              <Scene
                url={scene.url}
                title={scene.title}
                subtitle={scene.subtitle}
                sceneIndex={i}
                totalScenes={scenes.length}
                animationStyle={scene.animationStyle}
                hasNativeAudio={scene.hasNativeAudio}
                role={scene.role}
                spokenDialog={scene.spokenDialog}
              />
            </TransitionSeries.Sequence>
            {i < scenes.length - 1 && (
              <TransitionSeries.Transition
                presentation={getTransition(i)}
                timing={i % 2 === 0
                  ? linearTiming({ durationInFrames: TRANSITION_FRAMES })
                  : springTiming({ config: { damping: 200 }, durationInFrames: TRANSITION_FRAMES })
                }
              />
            )}
          </React.Fragment>
        ))}
      </TransitionSeries>
    </AbsoluteFill>
  );
};
