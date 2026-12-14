const fs = require('fs');
const path = require('path');

const SFX_DIR = path.join(__dirname, '../data/sfx');
const SAMPLE_RATE = 44100;

function writeMonoWav16(filePath, samples) {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20);  // PCM format
  buffer.writeUInt16LE(1, 22);  // Mono
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28); // Byte rate
  buffer.writeUInt16LE(2, 32);  // Block align
  buffer.writeUInt16LE(16, 34); // Bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  fs.writeFileSync(filePath, buffer);
}

/**
 * Whoosh suave para transiciones entre escenas (~0.30s).
 * Ruido filtrado pasa-bajos con envolvente Hann + barrido tonal sutil.
 */
function generateWhooshSamples() {
  const durationSec = 0.30;
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(n);
  let lp1 = 0;
  let lp2 = 0;
  // PRNG determinista para reproducibilidad
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let i = 0; i < n; i++) {
    const t = i / n;
    const env = Math.sin(Math.PI * t) ** 1.6;
    // Corte pasa-bajos que sube y baja suavemente
    const cutoff = 0.03 + 0.14 * Math.sin(Math.PI * t);
    const white = rand();
    lp1 += cutoff * (white - lp1);
    lp2 += cutoff * (lp1 - lp2);
    const body = Math.sin(2 * Math.PI * (140 + 220 * t) * (i / SAMPLE_RATE)) * 0.12;
    out[i] = (lp2 * 1.4 + body) * env * 0.42;
  }
  return out;
}

/**
 * Pop limpio y corto (~0.10s) para entrada de tarjetas de datos / estadísticas.
 */
function generatePopSamples() {
  const durationSec = 0.10;
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(n);
  let phase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / n;
    const freq = 520 * Math.pow(0.28, t);
    phase += (2 * Math.PI * freq) / SAMPLE_RATE;
    const env = Math.sin(Math.min(1, t * 8) * Math.PI * 0.5) * Math.exp(-t * 6.5);
    out[i] = Math.sin(phase) * env * 0.48;
  }
  return out;
}

/**
 * Chime cálido y sutil (~0.42s) para cierre / CTA final de HelpMeAgro.
 */
function generateChimeSamples() {
  const durationSec = 0.42;
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(n);
  const freqs = [523.25, 659.25, 783.99]; // C5, E5, G5

  for (let i = 0; i < n; i++) {
    const sec = i / SAMPLE_RATE;
    const attack = Math.min(1, sec / 0.015);
    const decay = Math.exp(-sec * 7.2);
    let val = 0;
    for (let f = 0; f < freqs.length; f++) {
      val += Math.sin(2 * Math.PI * freqs[f] * sec) * (1 / (f + 1.3));
    }
    out[i] = val * attack * decay * 0.28;
  }
  return out;
}

class SfxService {
  constructor(sfxDir = SFX_DIR) {
    this.sfxDir = sfxDir;
  }

  ensureSfxPack() {
    if (!fs.existsSync(this.sfxDir)) {
      fs.mkdirSync(this.sfxDir, { recursive: true });
    }
    const defs = [
      { name: 'whoosh.wav', gen: generateWhooshSamples },
      { name: 'pop.wav', gen: generatePopSamples },
      { name: 'chime.wav', gen: generateChimeSamples }
    ];
    const paths = {};
    for (const d of defs) {
      const fullPath = path.join(this.sfxDir, d.name);
      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).size < 100) {
        writeMonoWav16(fullPath, d.gen());
      }
      paths[d.name.replace('.wav', '')] = fullPath;
    }
    return paths;
  }

  getSfxUrls(port = process.env.PORT || 3001) {
    this.ensureSfxPack();
    const base = `http://localhost:${port}/sfx`;
    return {
      whoosh: `${base}/whoosh.wav`,
      pop: `${base}/pop.wav`,
      chime: `${base}/chime.wav`
    };
  }
}

const defaultSfxService = new SfxService();
defaultSfxService.SfxService = SfxService;
module.exports = defaultSfxService;
