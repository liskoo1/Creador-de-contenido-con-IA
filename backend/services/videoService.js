const ffmpeg = require('fluent-ffmpeg');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const http = require('http');
const https = require('https');

// ─── Constantes ─────────────────────────────────────────────────────────────
const RENDER_TIMEOUT_MS = 600000; // 10 min (4 escenas mixtas vídeo+imagen + bundle Remotion)

let cachedFfmpeg = undefined; // { bin, cwd } | null

function resolveFfmpeg() {
  if (cachedFfmpeg !== undefined) return cachedFfmpeg;

  const candidates = [
    process.env.FFMPEG_PATH,
    path.resolve(__dirname, '../../video-engine/node_modules/@remotion/compositor-win32-x64-msvc/ffmpeg.exe'),
    path.resolve(__dirname, '../../video-engine/node_modules/@remotion/compositor-darwin-x64/ffmpeg'),
    path.resolve(__dirname, '../../video-engine/node_modules/@remotion/compositor-linux-x64/ffmpeg'),
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) {
      cachedFfmpeg = { bin, cwd: path.dirname(bin) };
      console.log(`[VideoEngine] ffmpeg: ${bin}`);
      return cachedFfmpeg;
    }
  }

  cachedFfmpeg = { bin: 'ffmpeg', cwd: undefined };
  return cachedFfmpeg;
}

/**
 * Genera un env limpio para child processes de Remotion.
 * Elimina --watch de NODE_OPTIONS para evitar crash del FSWatcher.
 */
function getCleanEnv() {
  const env = { ...process.env, NODE_OPTIONS: '--no-warnings' };
  // Limpiar NODE_OPTIONS de cualquier --watch que el padre pueda tener
  if (env.NODE_OPTIONS) {
    env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/--watch[^ ]*/g, '').trim();
  }
  return env;
}

/**
 * Servicio para procesar y montar vídeos usando FFmpeg y Remotion.
 */
class VideoService {
  /**
   * Verifica que una URL de media es accesible (HTTP 200).
   * @param {string} url - URL a verificar
   * @returns {Promise<boolean>}
   */
  async _validateMediaUrl(url) {
    if (typeof url !== 'string' || !url.trim()) return false;
    // Skip validation for localhost URLs (always accessible during render)
    if (url.includes('localhost') || url.includes('127.0.0.1')) {
      return true;
    }

    return new Promise((resolve) => {
      const client = url.startsWith('https') ? https : http;
      const req = client.get(url, { timeout: 10000 }, (res) => {
        resolve(res.statusCode === 200);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    });
  }

  /**
   * Valida todas las URLs de escenas antes del render.
   * @param {Array} scenes - Array de escenas con campo url
   * @returns {Promise<{valid: Array, invalid: Array}>}
   */
  async _validateSceneUrls(scenes) {
    const results = await Promise.allSettled(
      scenes.map(async (scene, i) => {
        const url = scene?.url || scene?.imageUrl;
        const isValid = await this._validateMediaUrl(url);
        return { index: i, url, isValid };
      })
    );

    const valid = [];
    const invalid = [];
    results.forEach((r, index) => {
      if (r.status === 'fulfilled') {
        (r.value.isValid ? valid : invalid).push(r.value);
      } else {
        invalid.push({ index, url: 'unknown', isValid: false });
      }
    });

    if (invalid.length > 0) {
      console.warn(`[VideoEngine] ⚠️ ${invalid.length} URLs inaccesibles:`, invalid.map(i => i.url));
    }

    return { valid, invalid };
  }

  _assertRenderOutput(outputPath) {
    try {
      const stat = fs.statSync(outputPath);
      if (stat.isFile() && stat.size > 0) return;
    } catch (_) { /* Missing output is a failed render even when the command exits zero. */ }
    const error = new Error('Remotion no produjo un archivo de vídeo válido.');
    error.code = 'VIDEO_RENDER_OUTPUT_MISSING';
    throw error;
  }

  _toLocalRemotionUrl(url) {
    if (typeof url !== 'string' || !url.trim()) return url;
    const port = process.env.PORT || 3001;
    const localBase = `http://localhost:${port}`;
    for (const prefix of ['/output/', '/audio/', '/bgm/', '/sfx/', '/assets/']) {
      if (url.includes(prefix)) {
        return `${localBase}${url.slice(url.indexOf(prefix))}`;
      }
    }
    if (url.startsWith('/')) return `${localBase}${url}`;
    return url;
  }

  _resolveOutputAbsPath(urlOrPath) {
    if (!urlOrPath || typeof urlOrPath !== 'string') return null;
    if (fs.existsSync(urlOrPath)) return urlOrPath;
    try {
      let pathname = urlOrPath;
      if (urlOrPath.startsWith('http')) pathname = new URL(urlOrPath).pathname;
      if (pathname.includes('/output/')) {
        const rel = pathname.slice(pathname.indexOf('/output/') + '/output/'.length);
        return path.resolve(__dirname, '../output', rel);
      }
      if (pathname.includes('/audio/')) {
        const rel = pathname.slice(pathname.indexOf('/audio/') + '/audio/'.length);
        return path.resolve(__dirname, '../data/audio', rel);
      }
    } catch (_) {}
    return null;
  }

  /**
   * Obtiene la duración en segundos de un archivo multimedia usando FFmpeg.
   */
  async probeDurationSec(filePathOrUrl) {
    const { execFile } = require('child_process');
    const abs = this._resolveOutputAbsPath(filePathOrUrl);
    if (!abs || !fs.existsSync(abs)) return null;
    const ff = resolveFfmpeg();
    return new Promise((resolve) => {
      execFile(ff.bin, ['-i', abs], { timeout: 15000, cwd: ff.cwd }, (_err, _stdout, stderr) => {
        const text = String(stderr || '');
        const match = text.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
        if (!match) return resolve(null);
        const secs = parseInt(match[1], 10) * 3600 + parseInt(match[2], 10) * 60 + parseFloat(match[3]);
        resolve(Number.isFinite(secs) && secs > 0 ? +secs.toFixed(2) : null);
      });
    });
  }

  /**
   * Detecta y recorta aire muerto inicial (silencio >= 0.25s hasta 1.2s) en clips de vídeo IA
   * para que el frame 0 arranque con voz/acción inmediata y reduzca el skip_rate.
   */
  async trimLeadingSilence(clipPathOrUrl, options = {}) {
    const { execFile } = require('child_process');
    const { promisify } = require('util');
    const execFileAsync = promisify(execFile);

    const maxTrimSec = typeof options.maxTrimSec === 'number' ? options.maxTrimSec : 1.2;
    const minSilenceSec = typeof options.minSilenceSec === 'number' ? options.minSilenceSec : 0.25;
    const thresholdDb = typeof options.thresholdDb === 'number' ? options.thresholdDb : -38;

    const abs = this._resolveOutputAbsPath(clipPathOrUrl);
    if (!abs || !fs.existsSync(abs)) return { trimmed: false, path: abs, trimSec: 0 };

    const ff = resolveFfmpeg();
    try {
      let stderrText = '';
      try {
        const res = await execFileAsync(ff.bin, [
          '-i', abs,
          '-af', `silencedetect=n=${thresholdDb}dB:d=${minSilenceSec}`,
          '-f', 'null', '-'
        ], { timeout: 25000, cwd: ff.cwd });
        stderrText = String(res.stderr || '');
      } catch (e) {
        stderrText = String(e.stderr || '');
      }

      // Buscar si el silencio empieza al inicio del clip (<= 0.08s)
      const startMatch = stderrText.match(/silence_start:\s*([0-9.]+)/);
      const endMatch = stderrText.match(/silence_end:\s*([0-9.]+)/);
      if (!startMatch || !endMatch) return { trimmed: false, path: abs, trimSec: 0 };

      const silenceStart = parseFloat(startMatch[1]);
      const silenceEnd = parseFloat(endMatch[1]);
      if (silenceStart > 0.08 || !Number.isFinite(silenceEnd)) {
        return { trimmed: false, path: abs, trimSec: 0 };
      }

      const trimSec = +(Math.min(maxTrimSec, silenceEnd - 0.06)).toFixed(2);
      if (trimSec < 0.2) return { trimmed: false, path: abs, trimSec: 0 };

      const dir = path.dirname(abs);
      const ext = path.extname(abs) || '.mp4';
      const base = path.basename(abs, ext);
      const outPath = path.join(dir, `${base}_trimmed${ext}`);

      await execFileAsync(ff.bin, [
        '-y',
        '-ss', String(trimSec),
        '-i', abs,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
        '-c:a', 'aac', '-b:a', '192k',
        '-movflags', '+faststart',
        outPath
      ], { timeout: 45000, cwd: ff.cwd });

      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 10000) {
        console.log(`[VideoEngine] ✂️ Recortados ${trimSec}s de silencio inicial en ${path.basename(abs)}`);
        const outUrl = `/output/${path.relative(path.resolve(__dirname, '../output'), outPath).replace(/\\/g, '/')}`;
        return { trimmed: true, path: outPath, url: outUrl, trimSec };
      }
      return { trimmed: false, path: abs, trimSec: 0 };
    } catch (e) {
      console.warn(`[VideoEngine] trimLeadingSilence omitido (${e.message})`);
      return { trimmed: false, path: abs, trimSec: 0 };
    }
  }

  /**
   * Masterización ligera de audio con FFmpeg (loudnorm -14 LUFS + faststart) sin recodificar vídeo (-c:v copy).
   * Tarda <1s y deja el volumen a estándar broadcast de Instagram Reels. Fail-open si no hay pista de audio.
   */
  async masterVideoAudio(videoPath) {
    const { execFile } = require('child_process');
    const { promisify } = require('util');
    const execFileAsync = promisify(execFile);

    if (!videoPath || !fs.existsSync(videoPath)) return false;
    // Ignorar ficheros de prueba diminutos (mocks de tests)
    if (fs.statSync(videoPath).size < 2048) return false;

    const ff = resolveFfmpeg();
    const tmpPath = `${videoPath}.mastered.mp4`;
    try {
      await execFileAsync(ff.bin, [
        '-y',
        '-i', videoPath,
        '-c:v', 'copy',
        '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11',
        '-c:a', 'aac', '-b:a', '192k',
        '-movflags', '+faststart',
        tmpPath
      ], { timeout: 60000, cwd: ff.cwd });

      if (fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 2048) {
        fs.renameSync(tmpPath, videoPath);
        console.log(`[VideoEngine] 🎚️ Audio masterizado a -14 LUFS (+faststart): ${path.basename(videoPath)}`);
        return true;
      }
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      return false;
    } catch (e) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      console.warn(`[VideoEngine] Masterización loudnorm omitida (${e.message.split('\n')[0]})`);
      return false;
    }
  }

  /**
   * Une varios clips de vídeo en uno solo.
   */
  async concatenateClips(clipPaths) {
    const outputPath = path.join(__dirname, `../../temp/merged_${uuidv4()}.mp4`);
    
    if (!fs.existsSync(path.dirname(outputPath))) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    }

    return new Promise((resolve, reject) => {
      const command = ffmpeg();
      clipPaths.forEach(clip => command.input(clip));

      command
        .on('error', (err) => {
          console.error('[VideoEngine] Error procesando vídeo:', err);
          reject(err);
        })
        .on('end', () => {
          console.log('[VideoEngine] Vídeo fusionado correctamente.');
          resolve(outputPath);
        })
        .mergeToFile(outputPath);
    });
  }

  /**
   * Renderiza un vídeo usando el motor de Remotion (SwarmReel).
   * @param {Array<{url: string, title: string, subtitle: string}>} scenes
   * @param {{ bgmUrl?: string|null, bgmVolume?: number }} options
   */
  async renderSwarmReel(scenes, options = {}) {
    if (!Array.isArray(scenes) || scenes.length === 0 || scenes.some(s => typeof s?.url !== 'string' || !s.url.trim())) {
      throw new Error('Todas las escenas del Reel deben tener una URL válida.');
    }
    const { exec } = require('child_process');
    const bgmUrl = options.bgmUrl || null;
    const bgmVolume = typeof options.bgmVolume === 'number' ? options.bgmVolume : 0.28;

    // Validar URLs antes de renderizar
    console.log(`[VideoEngine] 🔍 Validando ${scenes.length} URLs de escenas...`);
    const { invalid } = await this._validateSceneUrls(scenes);
    if (invalid.length > 0) {
      throw new Error('Hay escenas inaccesibles. No se puede montar un Reel incompleto.');
    }
    const validScenes = scenes;

    return new Promise((resolve, reject) => {
      const enginePath = path.resolve(__dirname, '../../video-engine');
      const timestamp = Date.now();
      const outputFilename = `swarm_reel_${timestamp}.mp4`;
      const outputPath = path.resolve(__dirname, '../output', outputFilename);
      
      const sanitizedScenes = validScenes
        .map(s => ({
          url: this._toLocalRemotionUrl(s.url),
          title: s.title || '',
          subtitle: s.subtitle || '',
          animationStyle: s.animationStyle || null,
          mood: s.mood || null,
          spokenDialog: s.spokenDialog || null,
          hasNativeAudio: s.hasNativeAudio === true,
          role: s.role === 'talking' ? 'talking' : (s.role === 'broll' ? 'broll' : (s.spokenDialog ? 'talking' : 'broll')),
          durationFrames: Number.isFinite(s.durationFrames) && s.durationFrames >= 45 ? Math.round(s.durationFrames) : null,
          voiceOverUrl: s.voiceOverUrl ? this._toLocalRemotionUrl(s.voiceOverUrl) : null,
          captions: Array.isArray(s.captions) ? s.captions : [],
          statBadge: s.statBadge && typeof s.statBadge === 'object' ? s.statBadge : null,
          ctaBadge: s.ctaBadge || null,
          brandTag: s.brandTag || null,
        }));

      if (sanitizedScenes.length === 0) {
        throw new Error('Ninguna escena tiene URL válida tras sanitización.');
      }

      const sfxUrls = options.sfxUrls || null;
      const props = {
        scenes: sanitizedScenes,
        bgmUrl: bgmUrl ? this._toLocalRemotionUrl(bgmUrl) : null,
        bgmVolume,
        sfxUrls
      };
      const propsPath = path.join(require('os').tmpdir(), `remotion_swarm_props_${timestamp}.json`);
      fs.writeFileSync(propsPath, JSON.stringify(props));

      console.log(`[VideoEngine] 🎬 Renderizando SwarmReel (${validScenes.length} escenas)${bgmUrl ? ' + BGM' : ''}${sfxUrls ? ' + SFX' : ''}...`);
      console.log(`[VideoEngine] Props: ${JSON.stringify(sanitizedScenes.map(s => ({ url: s.url?.substring(0, 60), title: s.title, frames: s.durationFrames, hasVO: Boolean(s.voiceOverUrl) })))}`);
      const startTime = Date.now();
      
      const cmd = `npx remotion render src/index.ts SwarmReel "${outputPath}" --props="${propsPath}" --log=error`;
      
      const child = exec(cmd, { cwd: enginePath, timeout: RENDER_TIMEOUT_MS, env: getCleanEnv() }, (error, stdout, stderr) => {
        if (fs.existsSync(propsPath)) fs.unlinkSync(propsPath);
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

        if (error) {
          console.error(`[VideoEngine] ❌ Error tras ${elapsed}s:`, error.message);
          if (stderr) console.error(`[VideoEngine] STDERR:\n${stderr.slice(-500)}`);
          try {
            if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
              fs.unlinkSync(outputPath);
              console.warn(`[VideoEngine] 🗑️ MP4 incompleto eliminado: ${outputFilename}`);
            }
          } catch (_) { /* ignore */ }
          reject(error);
          return;
        }
        
        try { this._assertRenderOutput(outputPath); } catch (outputError) { reject(outputError); return; }
        console.log(`[VideoEngine] ✅ SwarmReel completado en ${elapsed}s: ${outputFilename}`);
        if (stdout) console.log(`[VideoEngine] STDOUT (últimas 300 chars):\n${stdout.slice(-300)}`);
        this.masterVideoAudio(outputPath)
          .catch(() => false)
          .then(() => this.extractVideoThumbnail(outputPath))
          .then((thumb) => {
            resolve({
              url: `/output/${outputFilename}`,
              bgmUrl: bgmUrl || null,
              thumbnail: thumb?.url || null
            });
          })
          .catch(() => {
            resolve({ url: `/output/${outputFilename}`, bgmUrl: bgmUrl || null, thumbnail: null });
          });
      });
    });
  }

  /**
   * Extrae el primer frame de un MP4 como JPG para previews (archive, etc.).
   * @param {string} videoPathOrUrl - Ruta absoluta o URL/path tipo /output/file.mp4
   * @returns {Promise<{path:string,url:string}|null>}
   */
  async extractVideoThumbnail(videoPathOrUrl) {
    const { execFile } = require('child_process');
    const { promisify } = require('util');
    const execFileAsync = promisify(execFile);

    let abs = videoPathOrUrl;
    if (!abs) return null;
    if (String(abs).startsWith('http') || String(abs).includes('/output/')) {
      try {
        let pathname = abs;
        if (abs.startsWith('http')) pathname = new URL(abs).pathname;
        const relative = pathname.replace(/^\/output\//, '').replace(/^output\//, '');
        abs = path.resolve(__dirname, '../output', relative);
      } catch {
        return null;
      }
    }

    if (!fs.existsSync(abs)) {
      console.warn(`[VideoEngine] Thumbnail: no existe ${abs}`);
      return null;
    }

    const base = path.basename(abs, path.extname(abs));
    const thumbName = `thumb_${base}.jpg`;
    const thumbPath = path.join(path.dirname(abs), thumbName);

    try {
      const ff = resolveFfmpeg();
      // Frame cercano al inicio (0.15s) para evitar frame negro
      await execFileAsync(ff.bin, [
        '-y', '-ss', '0.15', '-i', abs,
        '-frames:v', '1', '-q:v', '3',
        thumbPath
      ], { timeout: 30000, cwd: ff.cwd });

      if (!fs.existsSync(thumbPath) || fs.statSync(thumbPath).size < 100) {
        return null;
      }
      console.log(`[VideoEngine] 🖼️ Thumbnail: ${thumbName}`);
      return { path: thumbPath, url: `/output/${thumbName}` };
    } catch (e) {
      console.warn(`[VideoEngine] No se pudo extraer thumbnail: ${e.message}`);
      return null;
    }
  }

  /**
   * Renderiza un Audio Reel usando Remotion con audio + imágenes sincronizadas + subtítulos.
   */
  async renderAudioReel(scenes, audioPath, totalDuration) {
    if (!Array.isArray(scenes) || scenes.length === 0 || scenes.some(s => typeof s?.imageUrl !== 'string' || !s.imageUrl.trim())) {
      throw new Error('Todas las escenas del Audio Reel deben tener una imagen válida.');
    }
    const { exec } = require('child_process');

    // Validar URLs de escenas
    console.log(`[VideoEngine] 🔍 Validando ${scenes.length} URLs de escenas (Audio Reel)...`);
    const { invalid } = await this._validateSceneUrls(scenes);
    if (invalid.length > 0) {
      throw new Error('Hay imágenes inaccesibles. No se puede montar un Audio Reel incompleto.');
    }

    return new Promise((resolve, reject) => {
      const enginePath = path.resolve(__dirname, '../../video-engine');
      const timestamp = Date.now();
      const outputFilename = `audio_reel_${timestamp}.mp4`;
      const outputPath = path.resolve(__dirname, '../output', outputFilename);
      const FPS = 30;
      const PORT = process.env.PORT || 3001;

      const audioBasename = path.basename(audioPath);
      const audioFullUrl = `http://localhost:${PORT}/audio/${audioBasename}`;

      const remotionScenes = scenes.map(scene => ({
        url: scene.imageUrl.startsWith('http') 
          ? scene.imageUrl 
          : `http://localhost:${PORT}${scene.imageUrl.startsWith('/') ? '' : '/'}${scene.imageUrl}`,
        startFrame: Math.round(scene.startTime * FPS),
        durationFrames: Math.round((scene.endTime - scene.startTime) * FPS),
        subtitles: (scene.subtitles || []).map(sub => ({
          text: sub.text,
          startMs: Math.round(sub.start * 1000),
          endMs: Math.round(sub.end * 1000),
        })),
      }));

      const captions = [];
      for (const scene of scenes) {
        for (const sub of (scene.subtitles || [])) {
          captions.push({
            text: ` ${sub.text}`,
            startMs: Math.round(sub.start * 1000),
            endMs: Math.round(sub.end * 1000),
            timestampMs: Math.round(sub.start * 1000),
            confidence: 1.0,
          });
        }
      }

      const props = {
        scenes: remotionScenes,
        audioUrl: audioFullUrl,
        captions: captions,
      };

      const propsPath = path.join(require('os').tmpdir(), `remotion_audio_props_${timestamp}.json`);
      fs.writeFileSync(propsPath, JSON.stringify(props));

      console.log(`[VideoEngine] 🎬 Renderizando Audio Reel (${scenes.length} escenas, ${totalDuration}s)...`);
      const startTime = Date.now();

      const cmd = `npx remotion render src/index.ts AudioReel "${outputPath}" --props="${propsPath}" --log=error`;

      const child = exec(cmd, { cwd: enginePath, timeout: RENDER_TIMEOUT_MS, env: getCleanEnv() }, (error, stdout, stderr) => {
        if (fs.existsSync(propsPath)) fs.unlinkSync(propsPath);
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

        if (error) {
          console.error(`[VideoEngine] ❌ Audio Reel error tras ${elapsed}s:`, error.message);
          if (stderr) console.error(`[VideoEngine] STDERR:\n${stderr.slice(-500)}`);
          try {
            if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
              fs.unlinkSync(outputPath);
              console.warn(`[VideoEngine] 🗑️ MP4 incompleto eliminado: ${outputFilename}`);
            }
          } catch (_) { /* ignore */ }
          reject(error);
          return;
        }

        try { this._assertRenderOutput(outputPath); } catch (outputError) { reject(outputError); return; }
        console.log(`[VideoEngine] ✅ Audio Reel completado en ${elapsed}s: ${outputFilename}`);
        this.masterVideoAudio(outputPath)
          .catch(() => false)
          .then(() => this.extractVideoThumbnail(outputPath))
          .then((thumb) => resolve({ url: `/output/${outputFilename}`, thumbnail: thumb?.url || null }))
          .catch(() => resolve({ url: `/output/${outputFilename}`, thumbnail: null }));
      });
    });
  }
}

module.exports = new VideoService();
