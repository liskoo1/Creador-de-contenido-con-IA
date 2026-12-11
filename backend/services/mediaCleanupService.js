const fs = require('fs');
const path = require('path');

const MEDIA_EXTENSIONS = /\.(png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|m4a|ogg|aac)$/i;
const DEFAULT_MAX_AGE_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Directorios explícitos donde se almacenan medios generados/temporales.
 * NUNCA incluye data/posts.json (métricas e historial), data/botState.json,
 * data/productContext.json, data/assets (activos de marca), data/bgm ni output/live-smoke.
 */
function getDefaultMediaDirectories(backendRoot = path.join(__dirname, '..')) {
  return [
    path.join(backendRoot, 'output'),
    path.join(backendRoot, 'output', 'poe'),
    path.join(backendRoot, 'output', 'agro'),
    path.join(backendRoot, 'data', 'audio'),
    path.join(backendRoot, 'data', 'temp_refs'),
    path.join(backendRoot, 'data', 'temp_captures')
  ];
}

class MediaCleanupService {
  constructor({ directories = null, maxAgeDays = DEFAULT_MAX_AGE_DAYS } = {}) {
    this.directories = Array.isArray(directories) ? directories : getDefaultMediaDirectories();
    this.maxAgeDays = maxAgeDays;
  }

  /**
   * Elimina únicamente archivos multimedia individuales (imágenes, audio y vídeo)
   * con más de `maxAgeDays` días de antigüedad dentro de las carpetas permitidas.
   * No realiza borrados recursivos ni toca archivos JSON de métricas, activos de marca o BGM.
   *
   * @param {object} [options]
   * @param {number} [options.maxAgeDays=30]
   * @param {Date|string|number} [options.now]
   * @param {boolean} [options.dryRun=false]
   * @returns {{ deletedCount: number, freedBytes: number, keptCount: number, skippedCount: number, errors: number, deletedFiles: string[] }}
   */
  cleanupOldGeneratedMedia({
    maxAgeDays = this.maxAgeDays,
    now = new Date(),
    dryRun = false
  } = {}) {
    const safeDays = (typeof maxAgeDays === 'number' && Number.isFinite(maxAgeDays) && maxAgeDays >= 1)
      ? maxAgeDays
      : DEFAULT_MAX_AGE_DAYS;
    const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
    const cutoffMs = nowMs - safeDays * MS_PER_DAY;

    let deletedCount = 0;
    let freedBytes = 0;
    let keptCount = 0;
    let skippedCount = 0;
    let errors = 0;
    const deletedFiles = [];

    for (const dir of this.directories) {
      if (!dir || !fs.existsSync(dir)) continue;

      let entries;
      try {
        entries = fs.readdirSync(dir);
      } catch (err) {
        errors++;
        console.warn(`[MediaCleanup] No se pudo leer directorio ${dir}:`, err.message);
        continue;
      }

      for (const name of entries) {
        // Ignorar siempre archivos ocultos/candados y no multimedia (ej. .json, .lock, subcarpetas)
        if (!name || name.startsWith('.') || !MEDIA_EXTENSIONS.test(name)) {
          skippedCount++;
          continue;
        }

        const fullPath = path.join(dir, name);
        try {
          const stat = fs.lstatSync(fullPath);
          if (!stat.isFile() || stat.isSymbolicLink()) {
            skippedCount++;
            continue;
          }

          if (stat.mtimeMs < cutoffMs) {
            if (!dryRun) {
              fs.unlinkSync(fullPath);
            }
            deletedCount++;
            freedBytes += stat.size || 0;
            deletedFiles.push(fullPath);
          } else {
            keptCount++;
          }
        } catch (fileErr) {
          errors++;
          console.warn(`[MediaCleanup] Error procesando ${fullPath}:`, fileErr.message);
        }
      }
    }

    return {
      deletedCount,
      freedBytes,
      keptCount,
      skippedCount,
      errors,
      deletedFiles
    };
  }
}

const defaultMediaCleanupService = new MediaCleanupService();
defaultMediaCleanupService.MediaCleanupService = MediaCleanupService;
defaultMediaCleanupService.getDefaultMediaDirectories = getDefaultMediaDirectories;
defaultMediaCleanupService.MEDIA_EXTENSIONS = MEDIA_EXTENSIONS;
module.exports = defaultMediaCleanupService;
