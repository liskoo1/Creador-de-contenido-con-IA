import React from 'react';
import { Composition, CalculateMetadataFunction } from 'remotion';
import {
  SwarmReel,
  calculateTotalSwarmFrames,
  DEFAULT_IMAGE_SCENE_FRAMES,
  type SwarmReelProps,
} from './SwarmReel';
import { AudioReel } from './AudioReel';
import type { AudioReelProps } from './AudioReel';

/**
 * SwarmReel: duración dinámica según los frames reales de cada escena
 * (ej. ~3.5s en imágenes, duración exacta de locución Edge-TTS o 6-8s en clips de vídeo),
 * restando el solapamiento de transiciones.
 */
const calculateMetadata: CalculateMetadataFunction<SwarmReelProps> = ({ props }) => {
  return {
    durationInFrames: calculateTotalSwarmFrames(props.scenes || []),
  };
};

/**
 * AudioReel: duración basada en la suma de frames de todas las escenas,
 * menos las transiciones de solapamiento (15 frames cada una).
 */
const AUDIO_REEL_TRANSITION_FRAMES = 15;
const calculateAudioReelMetadata: CalculateMetadataFunction<AudioReelProps> = ({ props }) => {
  if (!props.scenes || props.scenes.length === 0) {
    return { durationInFrames: 30 };
  }
  const totalSceneFrames = props.scenes.reduce((sum, s) => sum + s.durationFrames, 0);
  const transitions = Math.max(0, props.scenes.length - 1);
  return {
    durationInFrames: Math.max(30, totalSceneFrames - transitions * AUDIO_REEL_TRANSITION_FRAMES),
  };
};

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="SwarmReel"
        component={SwarmReel}
        durationInFrames={DEFAULT_IMAGE_SCENE_FRAMES}
        fps={30}
        width={1080}
        height={1920}
        calculateMetadata={calculateMetadata}
        defaultProps={{
          scenes: [],
          bgmUrl: null,
          bgmVolume: 0.24,
          sfxUrls: null,
        }}
      />
      <Composition
        id="AudioReel"
        component={AudioReel}
        durationInFrames={300}
        fps={30}
        width={1080}
        height={1920}
        calculateMetadata={calculateAudioReelMetadata}
        defaultProps={{
          scenes: [],
          audioUrl: '',
          captions: [],
        }}
      />
    </>
  );
};
