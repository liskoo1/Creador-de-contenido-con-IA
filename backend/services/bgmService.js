const fs = require('fs');
const path = require('path');

const BGM_DIR = path.join(__dirname, '../data/bgm');
const MANIFEST_PATH = path.join(BGM_DIR, 'manifest.json');

const MOODS = ['epic', 'calm', 'urgent', 'playful', 'dark', 'inspiring', 'farm', 'news'];

const DEFAULT_MANIFEST = {
  epic: ['epic-drive.mp3'],
  calm: ['calm-fields.mp3'],
  urgent: ['urgent-pulse.mp3'],
  playful: ['playful-upbeat.mp3'],
  dark: ['dark-ambient.mp3'],
  inspiring: ['inspiring-rise.mp3'],
  farm: ['calm-fields.mp3'],
  news: ['inspiring-rise.mp3'],
  default: ['calm-fields.mp3']
};

/**
 * Selección de BGM local por mood para Reels Remotion.
 * Coloca MP3 en backend/data/bgm/ y mapea en manifest.json.
 * Opcional: FREESOUND_API_KEY para descargar un preview si falta el archivo.
 */
class BgmService {
  constructor() {
    this._ensureDir();
  }

  _ensureDir() {
    if (!fs.existsSync(BGM_DIR)) fs.mkdirSync(BGM_DIR, { recursive: true });
    if (!fs.existsSync(MANIFEST_PATH)) {
      fs.writeFileSync(MANIFEST_PATH, JSON.stringify(DEFAULT_MANIFEST, null, 2));
    }
  }

  _loadManifest() {
    try {
      return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    } catch {
      return DEFAULT_MANIFEST;
    }
  }

  normalizeMood(raw) {
    if (!raw) return 'calm';
    const m = String(raw).toLowerCase().trim();
    if (MOODS.includes(m)) return m;
    if (/epic|cinematic|heroic|grand/.test(m)) return 'epic';
    if (/calm|relax|soft|peace|ambient|gentle/.test(m)) return 'calm';
    if (/urgent|tense|fast|alert|drama/.test(m)) return 'urgent';
    if (/play|fun|happy|upbeat|cheerful/.test(m)) return 'playful';
    if (/dark|mystery|noir|serious/.test(m)) return 'dark';
    if (/inspir|hope|motiv|uplift/.test(m)) return 'inspiring';
    if (/farm|agro|rural|nature|field|agricult/.test(m)) return 'farm';
    if (/news|report|editorial|inform/.test(m)) return 'news';
    return 'calm';
  }

  /**
   * Elige un track local para el mood. Devuelve ruta absoluta o null.
   */
  resolveLocalTrack(moodInput) {
    this._ensureDir();
    const mood = this.normalizeMood(moodInput);
    const manifest = this._loadManifest();
    const candidates = [
      ...(manifest[mood] || []),
      ...(manifest.default || []),
      ...Object.values(manifest).flat()
    ];

    for (const file of candidates) {
      const abs = path.isAbsolute(file) ? file : path.join(BGM_DIR, file);
      if (fs.existsSync(abs) && fs.statSync(abs).size > 1000) {
        return { mood, absolutePath: abs, fileName: path.basename(abs) };
      }
    }
    return { mood, absolutePath: null, fileName: null };
  }

  /**
   * URL servida por Express en localhost para Remotion (evita 404 en proxies externos como IIS/MCP).
   */
  toPublicUrl(absolutePath, serverUrl) {
    if (!absolutePath) return null;
    const defaultLocal = `http://localhost:${process.env.PORT || 3001}`;
    const base = (serverUrl || defaultLocal).trim().replace(/\/+$/, '');
    const fileName = path.basename(absolutePath);
    return `${base}/bgm/${encodeURIComponent(fileName)}`;
  }

  /**
   * Genera una cama musical ambiental cálida (WAV 22.05kHz mono, 28s, libre de derechos)
   * cuando no hay MP3 propios ni FREESOUND_API_KEY, para que ningún Reel quede mudo.
   */
  _ensureBuiltinAmbientBed(mood) {
    this._ensureDir();
    const preset = ['urgent', 'epic', 'dark'].includes(mood) ? 'pulse' : 'warm';
    const fileName = `builtin-${preset}.wav`;
    const dest = path.join(BGM_DIR, fileName);

    if (!fs.existsSync(dest) || fs.statSync(dest).size < 10000) {
      const sampleRate = 22050;
      const durationSec = 28;
      const numSamples = sampleRate * durationSec;
      const dataSize = numSamples * 2;
      const buf = Buffer.alloc(44 + dataSize);

      buf.write('RIFF', 0);
      buf.writeUInt32LE(36 + dataSize, 4);
      buf.write('WAVE', 8);
      buf.write('fmt ', 12);
      buf.writeUInt32LE(16, 16);
      buf.writeUInt16LE(1, 20);
      buf.writeUInt16LE(1, 22);
      buf.writeUInt32LE(sampleRate, 24);
      buf.writeUInt32LE(sampleRate * 2, 28);
      buf.writeUInt16LE(2, 32);
      buf.writeUInt16LE(16, 34);
      buf.write('data', 36);
      buf.writeUInt32LE(dataSize, 40);

      // Progresión de acordes cálida (C - G - Am - F) o pulso editorial suave (Dm - Bb - F - C)
      const chords = preset === 'pulse'
        ? [[146.83, 220.0, 293.66, 349.23], [116.54, 174.61, 233.08, 293.66], [174.61, 220.0, 261.63, 349.23], [130.81, 196.0, 261.63, 329.63]]
        : [[130.81, 196.0, 261.63, 329.63], [196.0, 246.94, 293.66, 392.0], [110.0, 164.81, 220.0, 261.63], [174.61, 220.0, 261.63, 349.23]];

      const chordLen = 3.5; // segundos por acorde
      const beatFreq = preset === 'pulse' ? 2.0 : 1.0;

      for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        const chordIdx = Math.floor(t / chordLen) % chords.length;
        const localT = t % chordLen;
        // Envolvente suave en cambios de acorde
        const chordEnv = Math.min(1, localT / 0.25) * Math.min(1, (chordLen - localT) / 0.25);
        const masterEnv = Math.min(1, t / 0.8) * Math.min(1, (durationSec - t) / 1.2);
        const pulse = 0.78 + 0.22 * Math.sin(2 * Math.PI * beatFreq * t);
        const notes = chords[chordIdx];

        let s = 0;
        for (let k = 0; k < notes.length; k++) {
          const weight = k === 0 ? 0.35 : 0.22;
          s += Math.sin(2 * Math.PI * notes[k] * t) * weight;
          // 2º armónico muy suave para calidez tipo piano eléctrico/pad
          s += Math.sin(2 * Math.PI * notes[k] * 2 * t) * (weight * 0.14);
        }
        const val = Math.max(-0.9, Math.min(0.9, s * chordEnv * masterEnv * pulse * 0.34));
        buf.writeInt16LE(Math.round(val * 32767), 44 + i * 2);
      }
      fs.writeFileSync(dest, buf);
      console.log(`[BGM] 🎹 Cama musical ambiental integrada generada: ${fileName}`);
    }

    return { mood, absolutePath: dest, fileName, source: 'builtin' };
  }

  /**
   * Intenta Freesound si hay API key y no hay archivo local.
   * Si no hay MP3 local ni Freesound, genera una cama musical integrada libre de derechos.
   */
  async ensureTrack(moodInput) {
    let resolved = this.resolveLocalTrack(moodInput);
    if (resolved.absolutePath) return resolved;

    const apiKey = (process.env.FREESOUND_API_KEY || '').trim();
    if (!apiKey) {
      return this._ensureBuiltinAmbientBed(resolved.mood);
    }

    try {
      const mood = resolved.mood;
      const query = encodeURIComponent(this._freesoundQuery(mood));
      const searchUrl = `https://freesound.org/apiv2/search/text/?query=${query}&filter=duration:[30 TO 180]&fields=id,name,previews,license&page_size=5&token=${apiKey}`;
      const searchRes = await fetch(searchUrl);
      const searchData = await searchRes.json();
      const hit = (searchData.results || []).find(r => r.previews?.['preview-hq-mp3'] || r.previews?.['preview-lq-mp3']);
      if (!hit) {
        console.warn(`[BGM] Freesound no devolvió previews para "${mood}". Usando cama musical integrada.`);
        return this._ensureBuiltinAmbientBed(mood);
      }

      const previewUrl = hit.previews['preview-hq-mp3'] || hit.previews['preview-lq-mp3'];
      const fileName = `${mood}-freesound-${hit.id}.mp3`;
      const dest = path.join(BGM_DIR, fileName);
      const audioRes = await fetch(previewUrl);
      if (!audioRes.ok) throw new Error(`HTTP ${audioRes.status}`);
      const buf = Buffer.from(await audioRes.arrayBuffer());
      fs.writeFileSync(dest, buf);

      // Registrar en manifest
      const manifest = this._loadManifest();
      manifest[mood] = [fileName, ...(manifest[mood] || []).filter(f => f !== fileName)];
      fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

      console.log(`\x1b[32m[BGM] ✅ Descargado de Freesound: ${fileName} (${hit.license || 'license n/a'})\x1b[0m`);
      return { mood, absolutePath: dest, fileName, source: 'freesound', attribution: hit.name };
    } catch (e) {
      console.warn(`[BGM] Freesound falló (${e.message}). Usando cama musical integrada.`);
      return this._ensureBuiltinAmbientBed(resolved.mood);
    }
  }

  _freesoundQuery(mood) {
    const map = {
      epic: 'cinematic epic orchestra instrumental',
      calm: 'calm ambient soft instrumental',
      urgent: 'tense suspense pulse instrumental',
      playful: 'upbeat fun light instrumental',
      dark: 'dark ambient drone instrumental',
      inspiring: 'inspiring hopeful uplift instrumental',
      farm: 'acoustic folk nature calm instrumental',
      news: 'corporate news soft bed instrumental'
    };
    return map[mood] || 'instrumental background music';
  }

  /**
   * Infieres mood dominante de un array de escenas o del plan Remotion.
   */
  pickMoodFromScenes(scenes = [], planMood = null) {
    if (planMood) return this.normalizeMood(planMood);
    const counts = {};
    for (const s of scenes) {
      const m = this.normalizeMood(s.mood);
      counts[m] = (counts[m] || 0) + 1;
    }
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return best ? best[0] : 'calm';
  }

  /**
   * Volumen BGM recomendado. Duck fuerte si hay diálogo nativo Veo.
   */
  resolveVolume({ hasNativeDialog = false } = {}) {
    if (hasNativeDialog) {
      return Number(process.env.BGM_VOLUME_DUCKED || 0.06);
    }
    return Number(process.env.BGM_VOLUME || 0.25);
  }
}

module.exports = new BgmService();
