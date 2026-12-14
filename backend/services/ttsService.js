const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const AUDIO_DIR = path.join(__dirname, '../data/audio');
const DEFAULT_VOICE = 'es-ES-AlvaroNeural';
const DEFAULT_RATE = '+6%';
const TTS_TIMEOUT_MS = 15000;

/**
 * Genera captions aproximadas palabra-a-palabra cuando ya existe un diálogo hablado
 * (por ejemplo, clips nativos de vídeo sin timestamps de palabra).
 * Distribuye el tiempo proporcionalmente a la longitud de cada palabra dentro de la ventana activa.
 */
function buildApproximateCaptions(text, durationMs = 6000, startOffsetMs = 200) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const words = clean.split(' ').filter(Boolean);
  if (words.length === 0) return [];

  const usableMs = Math.max(800, durationMs - startOffsetMs - 300);
  const weights = words.map(w => Math.max(2, w.replace(/[^\p{L}\p{N}]/gu, '').length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  let cursor = startOffsetMs;
  return words.map((word, idx) => {
    const slice = Math.max(120, Math.round((weights[idx] / totalWeight) * usableMs));
    const startMs = cursor;
    const endMs = idx === words.length - 1 ? Math.max(startMs + 150, startOffsetMs + usableMs) : startMs + slice;
    cursor = endMs;
    return {
      text: idx === 0 ? word : ` ${word}`,
      startMs,
      endMs,
      timestampMs: startMs,
      confidence: 0.9
    };
  });
}

/**
 * Servicio de locución neuronal en la nube (Edge-TTS).
 * - 0% carga de CPU/RAM local (no ejecuta modelos locales).
 * - Gratuito, sin API key, voces es-ES muy naturales.
 * - Devuelve audio MP3 + marcas de tiempo exactas palabra a palabra para @remotion/captions.
 */
class TtsService {
  constructor(options = {}) {
    this.audioDir = options.audioDir || AUDIO_DIR;
    this.defaultVoice = options.voice || process.env.TTS_VOICE || DEFAULT_VOICE;
    this.defaultRate = options.rate || process.env.TTS_RATE || DEFAULT_RATE;
    this.timeoutMs = options.timeoutMs || TTS_TIMEOUT_MS;
    this._ensureDir();
  }

  _ensureDir() {
    if (!fs.existsSync(this.audioDir)) {
      fs.mkdirSync(this.audioDir, { recursive: true });
    }
  }

  _cleanTextForSpeech(rawText) {
    return String(rawText || '')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/#[\p{L}\p{N}_]+/gu, '')
      .replace(/[*_`~]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Sintetiza un texto en castellano a MP3 y extrae captions palabra-a-palabra.
   * Nunca lanza excepción fatal si falla la red cuando failOpen=true (por defecto).
   */
  async synthesizeSceneNarration(text, options = {}) {
    const cleanText = this._cleanTextForSpeech(text);
    if (!cleanText) return null;

    const voice = options.voice || this.defaultVoice;
    const rate = options.rate || this.defaultRate;
    const failOpen = options.failOpen !== false;

    this._ensureDir();
    const filename = `tts_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.mp3`;
    const audioPath = path.join(this.audioDir, filename);

    try {
      const result = await this._synthesizeWithTimeout(cleanText, voice, rate);
      if (!result || !result.audioBuffer || result.audioBuffer.length < 200) {
        throw new Error('Edge-TTS devolvió un buffer de audio vacío.');
      }

      fs.writeFileSync(audioPath, result.audioBuffer);

      const words = result.words || [];
      let durationMs = 0;
      if (words.length > 0) {
        durationMs = Math.max(...words.map(w => w.endMs)) + 320;
      } else {
        // 48kbps mono MP3 ≈ 6000 bytes/s
        durationMs = Math.max(1500, Math.round((result.audioBuffer.length / 6000) * 1000) + 250);
      }

      const captions = words.length > 0
        ? words.map((w, idx) => ({
            text: idx === 0 ? w.text : ` ${w.text}`,
            startMs: w.startMs,
            endMs: w.endMs,
            timestampMs: w.startMs,
            confidence: 1.0
          }))
        : buildApproximateCaptions(cleanText, durationMs, 100);

      const port = process.env.PORT || 3001;
      const audioUrl = `http://localhost:${port}/audio/${encodeURIComponent(filename)}`;

      return {
        audioPath,
        audioUrl,
        fileName: filename,
        durationMs,
        durationSec: +(durationMs / 1000).toFixed(2),
        captions,
        voice
      };
    } catch (err) {
      console.warn(`[TTS] ⚠️ Fallo sintetizando locución Edge-TTS (${err.message}).`);
      try { if (fs.existsSync(audioPath)) fs.unlinkSync(audioPath); } catch (_) {}
      if (!failOpen) throw err;
      return null;
    }
  }

  _synthesizeWithTimeout(cleanText, voice, rate) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Timeout Edge-TTS (${this.timeoutMs}ms)`));
        }
      }, this.timeoutMs);

      (async () => {
        const tts = new MsEdgeTTS();
        await tts.setMetadata(
          voice,
          OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3,
          { wordBoundaryEnabled: true }
        );

        const streamOpts = rate ? { rate } : undefined;
        const { audioStream, metadataStream } = tts.toStream(cleanText, streamOpts);
        const chunks = [];
        const words = [];

        audioStream.on('data', (chunk) => {
          if (Buffer.isBuffer(chunk)) chunks.push(chunk);
          else chunks.push(Buffer.from(chunk));
        });

        if (metadataStream) {
          metadataStream.on('data', (data) => {
            try {
              const parsed = JSON.parse(data.toString('utf8'));
              const list = Array.isArray(parsed?.Metadata) ? parsed.Metadata : [];
              for (const item of list) {
                if (item.Type === 'WordBoundary' && item.Data?.text?.Text) {
                  const startMs = Math.round((item.Data.Offset || 0) / 10000);
                  const durMs = Math.round((item.Data.Duration || 0) / 10000);
                  words.push({
                    text: String(item.Data.text.Text),
                    startMs,
                    endMs: Math.max(startMs + 60, startMs + durMs)
                  });
                }
              }
            } catch (_) { /* ignore malformed metadata frame */ }
          });
        }

        audioStream.on('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            try { tts.close(); } catch (_) {}
            reject(err);
          }
        });

        audioStream.on('end', () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            try { tts.close(); } catch (_) {}
            resolve({ audioBuffer: Buffer.concat(chunks), words });
          }
        });
      })().catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }
}

const defaultTtsService = new TtsService();
defaultTtsService.TtsService = TtsService;
defaultTtsService.buildApproximateCaptions = buildApproximateCaptions;
module.exports = defaultTtsService;
