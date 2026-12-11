const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const POSTS_PATH = path.join(__dirname, '../data/posts.json');
const OUTPUT_DIR = path.join(__dirname, '../output');

const EXPERIMENT_META_KEYS = [
  'pillar',
  'hookFormulaId',
  'hookText',
  'angle',
  'ctaType',
  'instagramSkill',
  'variantGroup',
  'variantLabel',
  'durationSec',
  'slideCount'
];

const VALID_SNAPSHOT_BUCKETS = new Set(['12h', '24h', '72h', '7d', '14d', 'manual']);

class PostService {
  constructor(postsPath = POSTS_PATH) {
    this.postsPath = postsPath;
    this.initDB();
  }

  initDB() {
    const dir = path.dirname(this.postsPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(this.postsPath)) fs.writeFileSync(this.postsPath, JSON.stringify([], null, 2));
  }

  _normalizeExperimentMeta(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const normalized = { ...raw };
    for (const key of EXPERIMENT_META_KEYS) {
      if (raw[key] !== undefined) {
        normalized[key] = raw[key];
      }
    }
    return normalized;
  }

  _sanitizeMediaUrl(url, localBase) {
    if (!url || typeof url !== 'string') return url;
    if (url.includes('/output/')) {
      const pathname = url.slice(url.indexOf('/output/'));
      return `${localBase}${pathname}`;
    }
    return url;
  }

  getAll() {
    try {
      const data = fs.readFileSync(this.postsPath, 'utf8');
      const posts = JSON.parse(data);
      let mutated = false;
      const localBase = `http://localhost:${process.env.PORT || 3001}`;
      for (const p of posts) {
        if (!p.approvalToken) {
          p.approvalToken = crypto.randomUUID();
          mutated = true;
        }
        if (Array.isArray(p.visuals)) {
          const original = JSON.stringify(p.visuals);
          p.visuals = p.visuals.map(v => this._sanitizeMediaUrl(v, localBase));
          if (JSON.stringify(p.visuals) !== original) mutated = true;
        }
        if (p.video && typeof p.video.url === 'string') {
          const sanitized = this._sanitizeMediaUrl(p.video.url, localBase);
          if (sanitized !== p.video.url) {
            p.video.url = sanitized;
            mutated = true;
          }
        }
        if (p.video && typeof p.video.thumbnail === 'string') {
          const sanitized = this._sanitizeMediaUrl(p.video.thumbnail, localBase);
          if (sanitized !== p.video.thumbnail) {
            p.video.thumbnail = sanitized;
            mutated = true;
          }
        }
      }
      if (mutated) {
        fs.writeFileSync(this.postsPath, JSON.stringify(posts, null, 2));
      }
      return posts;
    } catch (e) {
      return [];
    }
  }

  save(post) {
    const posts = this.getAll();
    const localBase = `http://localhost:${process.env.PORT || 3001}`;
    const sanitizedPost = { ...post };
    if (Array.isArray(sanitizedPost.visuals)) {
      sanitizedPost.visuals = sanitizedPost.visuals.map(v => this._sanitizeMediaUrl(v, localBase));
    }
    if (sanitizedPost.video && typeof sanitizedPost.video.url === 'string') {
      sanitizedPost.video = {
        ...sanitizedPost.video,
        url: this._sanitizeMediaUrl(sanitizedPost.video.url, localBase),
        ...(sanitizedPost.video.thumbnail ? { thumbnail: this._sanitizeMediaUrl(sanitizedPost.video.thumbnail, localBase) } : {})
      };
    }
    if (post && post.experimentMeta !== undefined) {
      const normalizedMeta = this._normalizeExperimentMeta(post.experimentMeta);
      if (normalizedMeta) {
        sanitizedPost.experimentMeta = normalizedMeta;
      } else {
        delete sanitizedPost.experimentMeta;
      }
    }
    const newPost = {
      id: Date.now().toString(),
      timestamp: new Date().toISOString(),
      ...sanitizedPost,
      approvalToken: (post && post.approvalToken) || crypto.randomUUID()
    };
    posts.unshift(newPost);
    fs.writeFileSync(this.postsPath, JSON.stringify(posts, null, 2));
    return newPost;
  }

  /**
   * Actualiza campos de un post existente (p. ej. publishedAt).
   */
  update(id, updates) {
    const posts = this.getAll();
    const idx = posts.findIndex(p => p.id === id);
    if (idx === -1) return null;
    posts[idx] = { ...posts[idx], ...updates };
    fs.writeFileSync(this.postsPath, JSON.stringify(posts, null, 2));
    return posts[idx];
  }

  /**
   * Actualiza el objeto de métricas de un post, mantiene snapshots históricos
   * por bucket ('24h' | '72h' | '7d' | '14d' | 'manual') y persiste en disco.
   * @param {string} id - ID del post.
   * @param {object} metricsPayload - Datos de métricas a fusionar/actualizar.
   * @param {object} [options] - Opciones del snapshot ({ bucket, ageHours, fetchedAt, origin }).
   * @returns {object|null} - Post actualizado o null si no se encuentra.
   */
  updateMetrics(id, metricsPayload, options = {}) {
    const posts = this.getAll();
    const idx = posts.findIndex(p => p.id === id);
    if (idx === -1) return null;

    const existingMetrics = (posts[idx].metrics && typeof posts[idx].metrics === 'object')
      ? posts[idx].metrics
      : {};

    const payload = (metricsPayload && typeof metricsPayload === 'object') ? metricsPayload : {};
    posts[idx].metrics = {
      ...existingMetrics,
      ...payload
    };

    const rawBucket = typeof options.bucket === 'string' ? options.bucket.trim() : 'manual';
    const bucket = VALID_SNAPSHOT_BUCKETS.has(rawBucket) ? rawBucket : 'manual';
    const fetchedAt = options.fetchedAt || payload.fetchedAt || new Date().toISOString();
    const origin = options.origin || payload.origin || (bucket === 'manual' ? 'manual' : 'api');

    let ageHours = null;
    if (typeof options.ageHours === 'number' && Number.isFinite(options.ageHours) && options.ageHours >= 0) {
      ageHours = Number(options.ageHours.toFixed(1));
    } else {
      const refDateStr = posts[idx].publishedTo?.instagram || posts[idx].publishedAt;
      if (refDateStr) {
        const diffMs = new Date(fetchedAt).getTime() - new Date(refDateStr).getTime();
        if (Number.isFinite(diffMs) && diffMs >= 0) {
          ageHours = Number((diffMs / (1000 * 60 * 60)).toFixed(1));
        }
      }
    }

    const snapshotEntry = {
      bucket,
      ageHours,
      fetchedAt,
      origin,
      metrics: { ...payload }
    };

    if (!Array.isArray(posts[idx].metricsSnapshots)) {
      posts[idx].metricsSnapshots = [];
    }

    if (bucket !== 'manual') {
      const existingSnapIdx = posts[idx].metricsSnapshots.findIndex(s => s && s.bucket === bucket);
      if (existingSnapIdx !== -1) {
        posts[idx].metricsSnapshots[existingSnapIdx] = snapshotEntry;
      } else {
        posts[idx].metricsSnapshots.push(snapshotEntry);
      }
    } else {
      posts[idx].metricsSnapshots.push(snapshotEntry);
    }

    fs.writeFileSync(this.postsPath, JSON.stringify(posts, null, 2));
    return posts[idx];
  }

  /**
   * Convierte una URL o ruta relativa de un archivo generado a su ruta absoluta en disco.
   * Acepta formatos: "http://localhost:PORT/output/file.png", "/output/file.png", "output/file.png"
   */
  _resolveFilePath(urlOrPath) {
    if (!urlOrPath || typeof urlOrPath !== 'string') return null;
    try {
      // Si es una URL completa, extraer solo la parte del path
      let filePath = urlOrPath;
      if (urlOrPath.startsWith('http')) {
        const url = new URL(urlOrPath);
        filePath = url.pathname; // "/output/image_xxx.png"
      }
      // Quitar la barra inicial y resolver desde el directorio output del backend
      const relative = filePath.replace(/^\/output\//, '').replace(/^output\//, '');
      const absolute = path.join(OUTPUT_DIR, relative);
      return absolute;
    } catch {
      return null;
    }
  }

  /**
   * Elimina un archivo del disco de forma segura (sin lanzar error si no existe).
   */
  _deleteFile(urlOrPath) {
    const absPath = this._resolveFilePath(urlOrPath);
    if (!absPath) return;
    try {
      if (fs.existsSync(absPath)) {
        fs.unlinkSync(absPath);
        console.log(`[PostService] 🗑️ Archivo eliminado: ${path.basename(absPath)}`);
      }
    } catch (e) {
      console.warn(`[PostService] No se pudo eliminar ${absPath}: ${e.message}`);
    }
  }

  /**
   * Elimina un post del registro JSON y borra todos sus archivos asociados del disco.
   */
  delete(id) {
    const posts = this.getAll();
    const post = posts.find(p => p.id === id);

    if (post) {
      if (Array.isArray(post.visuals)) {
        post.visuals.forEach(url => this._deleteFile(url));
      }
      if (post.video?.url) {
        this._deleteFile(post.video.url);
      }
      if (post.video?.thumbnail) {
        this._deleteFile(post.video.thumbnail);
      }
    }

    const updated = posts.filter(p => p.id !== id);
    fs.writeFileSync(this.postsPath, JSON.stringify(updated, null, 2));
    return true;
  }
}

const defaultPostService = new PostService();
defaultPostService.PostService = PostService;
module.exports = defaultPostService;
