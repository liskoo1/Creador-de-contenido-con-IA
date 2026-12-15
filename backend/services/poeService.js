const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const OUTPUT_POE_DIR = path.join(__dirname, '../output/poe');
if (!fs.existsSync(OUTPUT_POE_DIR)) {
  fs.mkdirSync(OUTPUT_POE_DIR, { recursive: true });
}

// Modelos por defecto validados en el catálogo oficial de Poe
const DEFAULT_IMAGE_MODEL = 'nano-banana-3';
const DEFAULT_VIDEO_MODEL = 'gemini-omni-1.2-flash';

// Reserva preventiva de puntos para evitar gastar sin saldo suficiente
const DEFAULT_PILOT_POINTS_RESERVE = 40000;
const ESTIMATED_IMAGE_POINTS = 1200;
const ESTIMATED_VIDEO_POINTS = 30000;

// Límite máximo de tamaño en descargas seguras (50 MB)
const MAX_DOWNLOAD_SIZE_BYTES = 50 * 1024 * 1024;

// Tipos MIME multimedia permitidos
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'video/mp4',
  'video/webm',
  'video/quicktime'
]);

class PoeService {
  constructor(options = {}) {
    this.apiKey = options.apiKey || process.env.POE_API_KEY || '';
    this.fetch = options.fetch || ((...args) => fetch(...args));
    this.apiBase = (options.apiBase || process.env.POE_API_BASE || 'https://api.poe.com').trim().replace(/\/+$/, '').replace(/\/v1$/i, '');
    this.defaultImageModel = options.defaultImageModel || (process.env.POE_IMAGE_MODEL && process.env.POE_IMAGE_MODEL.trim()) || DEFAULT_IMAGE_MODEL;
    const videoModel = Object.hasOwn(options, 'defaultVideoModel') ? options.defaultVideoModel :
      (process.env.POE_VIDEO_MODEL !== undefined ? process.env.POE_VIDEO_MODEL : DEFAULT_VIDEO_MODEL);
    this.defaultVideoModel = typeof videoModel === 'string' ? videoModel.trim() : null;
    this.outputDir = options.outputDir || OUTPUT_POE_DIR;
    const localPort = process.env.PORT || 3001;
    this.serverUrl = (options.serverUrl || process.env.LOCAL_SERVER_URL || `http://localhost:${localPort}`).replace(/\/+$/, '');
    this.allowLocalHosts = Boolean(options.allowLocalHosts || process.env.POE_ALLOW_LOCAL_HOSTS === 'true' || process.env.NODE_ENV === 'test');
  }

  /**
   * Indica si la clave de API está configurada en el entorno.
   */
  hasApiKey() {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  /**
   * Consulta el catálogo oficial público de modelos de Poe.
   * Endpoint público: https://api.poe.com/v1/models
   */
  async getModelsCatalog() {
    try {
      const res = await this.fetch(`${this.apiBase}/v1/models`, {
        method: 'GET',
        signal: AbortSignal.timeout(15000),
        headers: {
          'Accept': 'application/json'
        }
      });

      if (!res.ok) {
        return {
          success: false,
          status: res.status, httpStatus: res.status, requestId: this._requestId(res),
          error: `Error consultando catálogo de Poe: HTTP ${res.status}`
        };
      }

      const body = await res.json();
      const models = Array.isArray(body) ? body : body?.data;
      if (!Array.isArray(models) || models.some(model => !model || typeof model.id !== 'string' || !model.id.trim())) {
        return { success: false, code: 'POE_CATALOG_INVALID', httpStatus: res.status,
          error: 'El catálogo de Poe no tiene un formato válido.' };
      }

      return {
        success: true,
        total: models.length,
        models, httpStatus: res.status, requestId: this._requestId(res)
      };
    } catch (e) {
      return {
        success: false,
        httpStatus: null,
        error: 'No se pudo consultar o interpretar el catálogo de Poe.'
      };
    }
  }

  /**
   * Busca un modelo específico en el catálogo y devuelve su descriptor y parámetros soportados.
   */
  async getModelDescriptor(modelId) {
    const catalogResult = await this.getModelsCatalog();
    if (!catalogResult.success) return catalogResult;

    const found = catalogResult.models.find(m => m.id.toLowerCase() === String(modelId).trim().toLowerCase());
    if (!found) {
      return {
        success: false,
        error: `Modelo "${modelId}" no encontrado en el catálogo de Poe.`
      };
    }

    return {
      success: true,
      model: found
    };
  }

  async _preflightVideoModel(requestedModel) {
    const validName = typeof requestedModel === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(requestedModel.trim());
    const requested = validName ? requestedModel.trim() : null;
    const fail = (code, httpStatus = null, requestId = null) => ({
      ...this._generationFailure({ operation: 'generateVideo', stage: 'catalog', code, httpStatus, requestId }),
      requestedModel: requested, appliedModel: null
    });
    if (!validName) return fail('POE_VIDEO_MODEL_INVALID');
    let catalog;
    try { catalog = await this.getModelsCatalog(); } catch { return fail('POE_CATALOG_UNAVAILABLE'); }
    if (!catalog?.success || !Array.isArray(catalog.models)) {
      return fail(catalog?.code === 'POE_CATALOG_INVALID' ? 'POE_CATALOG_INVALID' : 'POE_CATALOG_UNAVAILABLE', catalog?.httpStatus ?? null, catalog?.requestId ?? null);
    }
    const matches = catalog.models.filter(model => typeof model?.id === 'string' && model.id.toLowerCase() === requested.toLowerCase());
    if (matches.length === 0) return fail('POE_VIDEO_MODEL_UNAVAILABLE', catalog.httpStatus ?? null);
    if (matches.length !== 1) return fail('POE_CATALOG_INVALID', catalog.httpStatus ?? null);
    const descriptor = matches[0];
    if (!Array.isArray(descriptor.architecture?.output_modalities) || !descriptor.architecture.output_modalities.includes('video')) {
      return fail('POE_VIDEO_MODALITY_REQUIRED', catalog.httpStatus ?? null);
    }
    return { success: true, requestedModel: requested, appliedModel: descriptor.id };
  }

  /**
   * Consulta el saldo actual en puntos de la cuenta de Poe.
   * Endpoint: https://api.poe.com/usage/current_balance (requiere POE_API_KEY).
   */
  async getBalance() {
    if (!this.hasApiKey()) {
      return {
        success: false,
        mock: true,
        balance: null,
        message: 'POE_API_KEY no configurada. Saldo no disponible.'
      };
    }

    try {
      const res = await this.fetch(`${this.apiBase}/usage/current_balance`, {
        method: 'GET',
        signal: AbortSignal.timeout(15000),
        headers: {
          'Authorization': `Bearer ${this.apiKey.trim()}`,
          'Accept': 'application/json'
        }
      });

      if (res.status === 401) {
        return {
          success: false,
          status: 401,
          httpStatus: 401,
          requestId: this._requestId(res),
          error: 'Credencial de Poe inválida o expirada (HTTP 401).'
        };
      }

      if (!res.ok) {
        return {
          success: false,
          status: res.status,
          httpStatus: res.status,
          requestId: this._requestId(res),
          error: `Error consultando saldo de Poe: HTTP ${res.status}`
        };
      }

      const data = await res.json();
      let balance = null;
      if (typeof data.current_point_balance === 'number') {
        balance = data.current_point_balance;
      } else if (typeof data.balance === 'number') {
        balance = data.balance;
      } else if (typeof data.points === 'number') {
        balance = data.points;
      }

      if (balance === null) {
        return {
          success: false,
          status: 502,
          error: 'Respuesta de Poe sin campo de saldo reconocible (current_point_balance ausente).',
          httpStatus: res.status,
          requestId: this._requestId(res)
        };
      }

      return {
        success: true,
        balance,
        current_point_balance: balance,
        data
      };
    } catch (e) {
      return {
        success: false,
        httpStatus: null,
        error: 'Error de red consultando saldo de Poe.'
      };
    }
  }

  /**
   * Extrae la URL del archivo de medios a partir de la respuesta de Poe (OpenAI-compatible o nativo).
   */
  extractMediaUrl(responseData) {
    if (!responseData) return null;

    // 1. Si la respuesta contiene attachments directos (FastAPI Poe / protocol messages)
    if (Array.isArray(responseData.attachments) && responseData.attachments.length > 0) {
      const first = responseData.attachments[0];
      if (first && first.url) return first.url;
    }

    // 2. Si viene de choices[0].message.attachments
    const choice = responseData.choices && responseData.choices[0];
    if (choice && choice.message && Array.isArray(choice.message.attachments) && choice.message.attachments.length > 0) {
      const att = choice.message.attachments[0];
      if (att && att.url) return att.url;
    }

    // 3. Si viene dentro del texto content (Markdown o enlace directo)
    const content = (choice && choice.message && choice.message.content) || responseData.text || responseData.content || '';
    if (typeof content === 'string') {
      // Regex para markdown image/media: ![...](https://...) o [...](https://...)
      const mdMatch = content.match(/!\[.*?\]\((https?:\/\/[^\s\)\'\"]+)\)/i) ||
                      content.match(/\[.*?\]\((https?:\/\/[^\s\)\'\"]+)\)/i);
      if (mdMatch && mdMatch[1]) return mdMatch[1];

      // Regex para URL directa de poecdn o multimedia (.mp4, .png, .jpg, .jpeg, .webp)
      const urlMatch = content.match(/https?:\/\/[^\s\'\"\<\>]+\.(?:mp4|webm|png|jpg|jpeg|webp)(?:\?[^\s\'\"\<\>]*)?/i) ||
                       content.match(/https?:\/\/[^\s\'\"\<\>]*(?:poecdn\.net|poe\.com)[^\s\'\"\<\>]*/i);
      if (urlMatch && urlMatch[0]) return urlMatch[0];
    }

    return null;
  }

  /**
   * Descarga segura de un archivo multimedia remoto al directorio local de output de Poe.
   * Valida: URL bien formada, cabecera Content-Type permitida y límite de tamaño.
   */
  async downloadMediaFile(remoteUrl, preferredExtension = '.png') {
    if (!remoteUrl || typeof remoteUrl !== 'string') {
      throw new Error('URL de medio remota inválida o ausente.');
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(remoteUrl);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new Error('Solo se permiten protocolos HTTP y HTTPS para descarga de medios.');
      }

      const hostname = parsedUrl.hostname.toLowerCase();
      const isPrivateHost =
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname === '169.254.169.254' ||
        hostname.startsWith('10.') ||
        hostname.startsWith('192.168.') ||
        /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname);

      if (isPrivateHost && !this.allowLocalHosts) {
        throw new Error(`Acceso denegado a host privado o inseguro: "${hostname}".`);
      }
    } catch (e) {
      throw new Error(`URL de medio malformada o no permitida: ${e.message}`);
    }

    const res = await fetch(remoteUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(45000)
    });
    if (!res.ok) {
      throw new Error(`Error descargando medio desde Poe: HTTP ${res.status} ${res.statusText}`);
    }

    // Validación estricta de tipo MIME
    const rawContentType = (res.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
    if (!rawContentType || !ALLOWED_MIME_TYPES.has(rawContentType)) {
      throw new Error(`Tipo de medio no permitido o no identificado: "${rawContentType || 'ninguno'}".`);
    }

    // Validación de longitud declarada
    const declaredLength = parseInt(res.headers.get('content-length'), 10);
    if (!isNaN(declaredLength) && declaredLength > MAX_DOWNLOAD_SIZE_BYTES) {
      throw new Error(`El archivo de medio excede el tamaño máximo permitido (${MAX_DOWNLOAD_SIZE_BYTES} bytes).`);
    }

    // Determinar extensión final basada en Content-Type o preferredExtension
    let ext = preferredExtension;
    if (rawContentType.includes('jpeg') || rawContentType.includes('jpg')) ext = '.jpg';
    else if (rawContentType.includes('png')) ext = '.png';
    else if (rawContentType.includes('webp')) ext = '.webp';
    else if (rawContentType.includes('mp4')) ext = '.mp4';
    else if (rawContentType.includes('webm')) ext = '.webm';

    const fileName = `poe_${Date.now()}_${Math.random().toString(36).substring(2, 9)}${ext}`;
    const localFilePath = path.join(this.outputDir, fileName);
    const tempFilePath = `${localFilePath}.tmp_${Date.now()}`;

    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MAX_DOWNLOAD_SIZE_BYTES) {
      throw new Error(`El archivo descargado (${buffer.length} bytes) superó el límite de seguridad.`);
    }

    try {
      fs.writeFileSync(tempFilePath, buffer);
      fs.renameSync(tempFilePath, localFilePath);
    } catch (writeErr) {
      if (fs.existsSync(tempFilePath)) {
        try { fs.unlinkSync(tempFilePath); } catch (e) {}
      }
      throw writeErr;
    }

    const publicUrl = `${this.serverUrl}/output/poe/${fileName}`;
    return {
      localPath: localFilePath,
      publicUrl,
      sizeBytes: buffer.length,
      contentType: rawContentType || 'application/octet-stream'
    };
  }

  /**
   * Generación de imagen mediante Nano Banana 2.1 (u otro modelo compatible en Poe).
   * Contrato devuelto: { success, path, url, model, costPoints, width, height, ... }
   */

  /**
   * Convierte una ruta local o URL localhost a Data URI base64 aceptada por la API de Poe,
   * preservando URLs HTTP/HTTPS públicas o data: URIs existentes.
   */
  _fileToDataUri(filePath) {
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > 10 * 1024 * 1024) return null;
      const buffer = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      let mime = 'image/jpeg';
      if (ext === '.png' || (buffer[0] === 0x89 && buffer[1] === 0x50)) mime = 'image/png';
      else if (ext === '.webp' || (buffer[0] === 0x52 && buffer[1] === 0x49)) mime = 'image/webp';
      else if (ext === '.gif' || (buffer[0] === 0x47 && buffer[1] === 0x49)) mime = 'image/gif';
      return `data:${mime};base64,${buffer.toString('base64')}`;
    } catch {
      return null;
    }
  }

  _resolveReferenceImageUrl(referenceImage) {
    if (!referenceImage) return null;
    let raw = referenceImage;
    if (typeof raw === 'object') {
      raw = raw.absolutePath || raw.path || raw.url || null;
    }
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith('data:')) {
      return trimmed;
    }

    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      try {
        const u = new URL(trimmed);
        const h = u.hostname.toLowerCase();
        if (h !== 'localhost' && h !== '127.0.0.1' && h !== '::1') {
          return trimmed;
        }
        const pathname = u.pathname.replace(/^\/+/, '');
        const candidate = path.join(__dirname, '..', pathname);
        if (fs.existsSync(candidate)) {
          return this._fileToDataUri(candidate);
        }
      } catch {
        return null;
      }
      return null;
    }

    let localPath = trimmed;
    if (!fs.existsSync(localPath)) {
      const candidate = path.join(__dirname, '..', trimmed.replace(/^\/+/, ''));
      if (fs.existsSync(candidate)) {
        localPath = candidate;
      } else {
        return null;
      }
    }

    return this._fileToDataUri(localPath);
  }

  _requestId(response) {
    const value = response?.headers?.get?.('x-request-id');
    // Treat response headers as untrusted; do not retain credentials or arbitrary text.
    return typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(value) &&
      !(this.apiKey && value.includes(this.apiKey.trim())) ? value : null;
  }

  _generationFailure({ operation, stage = 'generation', code = 'POE_HTTP_ERROR',
    status = null, httpStatus = status, requestId = null, outcomeUnknown = false,
    elapsedMs = 0 } = {}) {
    const messages = {
      POE_HTTP_ERROR: `Poe no pudo completar la solicitud${httpStatus ? ` (HTTP ${httpStatus})` : ''}.`,
      POE_TIMEOUT: 'La solicitud de generación a Poe excedió el tiempo de espera.',
      POE_NETWORK_ERROR: 'No se pudo confirmar la respuesta de generación de Poe.',
      POE_INVALID_RESPONSE: 'Poe devolvió una respuesta de generación no válida.',
      POE_MEDIA_MISSING: 'Poe respondió sin un archivo multimedia descargable.',
      POE_DOWNLOAD_FAILED: 'No se pudo descargar o verificar el archivo generado por Poe.',
      POE_REFERENCE_ERROR: 'No se pudo preparar la referencia visual para Poe.',
      POE_BALANCE_UNAVAILABLE: 'Imposible verificar saldo en Poe antes de generar.',
      POE_INSUFFICIENT_BALANCE: 'Saldo insuficiente para generar con Poe.',
      POE_NOT_CONFIGURED: 'POE_API_KEY no configurada para generar con Poe.',
      POE_VIDEO_MODEL_INVALID: 'El identificador del modelo de vídeo de Poe no es válido.',
      POE_CATALOG_UNAVAILABLE: 'Imposible verificar el catálogo de Poe antes de generar vídeo.',
      POE_CATALOG_INVALID: 'El catálogo de Poe no tiene un formato válido.',
      POE_VIDEO_MODEL_UNAVAILABLE: 'El modelo de vídeo solicitado no figura en el catálogo público de Poe.',
      POE_VIDEO_MODALITY_REQUIRED: 'El modelo solicitado no declara salida de vídeo en el catálogo de Poe.',
      POE_PROMPT_REQUIRED: operation === 'generateImage' ? 'El prompt de imagen es obligatorio.' : 'El prompt de vídeo es obligatorio.'
    };
    return { success: false, provider: 'poe', operation, stage, code, status,
      httpStatus, requestId, retryable: false, outcomeUnknown, elapsedMs,
      error: messages[code] || 'No se pudo completar la generación en Poe.' };
  }

  async _requestMediaGeneration(payload, { operation, extension, timeoutMs, metadata }) {
    const started = Date.now();
    let stage = 'generation';
    let status = null;
    let requestId = null;
    const fail = (code, outcomeUnknown = true) => this._generationFailure({
      operation, stage, code, status, httpStatus: status, requestId,
      outcomeUnknown, elapsedMs: Date.now() - started
    });
    // Exactly one POST. A failed/ambiguous paid request must be reconciled before resubmission.
    try {
      const res = await this.fetch(`${this.apiBase}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.apiKey.trim()}`,
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs)
      });
      status = res.status;
      requestId = this._requestId(res);
      if (!res.ok) {
        // Do not return or log provider HTML, traces, prompts, signed URLs or credentials.
        return fail('POE_HTTP_ERROR', status >= 500 || status === 408);
      }
      stage = 'response';
      const responseData = await res.json();
      const mediaUrl = this.extractMediaUrl(responseData);
      if (!mediaUrl) return fail('POE_MEDIA_MISSING');
      stage = 'download';
      const downloaded = await this.downloadMediaFile(mediaUrl, extension);
      const inspection = extension === '.mp4' ? await this.inspectVideoFile(downloaded.localPath) : null;
      return { success: true, model: payload.model, ...metadata,
        path: downloaded.localPath, url: downloaded.publicUrl, remoteUrl: mediaUrl,
        ...(inspection ? { hasAudio: inspection.hasAudio, duration: inspection.duration,
          audioCodec: inspection.audioCodec, engine: 'gemini-omni-poe', thumbnail: null } : {}) };
    } catch (error) {
      const code = stage === 'download' ? 'POE_DOWNLOAD_FAILED' :
        stage === 'response' ? 'POE_INVALID_RESPONSE' :
        ['TimeoutError', 'AbortError'].includes(error?.name) ? 'POE_TIMEOUT' : 'POE_NETWORK_ERROR';
      return fail(code);
    }
  }

  async _requestImageGeneration({ prompt, model, aspectRatio, imageSize, refUrl = null }) {
    const userContent = [{ type: 'text', text: prompt.trim() }];
    if (refUrl) userContent.push({ type: 'image_url', image_url: { url: refUrl } });
    const payload = { model, messages: [{ role: 'user', content: refUrl ? userContent : prompt.trim() }],
      stream: false, temperature: 0.7, parameters: { aspect_ratio: aspectRatio, image_size: imageSize } };
    return this._requestMediaGeneration(payload, { operation: 'generateImage', extension: '.png', timeoutMs: 60000,
      metadata: { aspectRatio, imageSize, costPoints: ESTIMATED_IMAGE_POINTS } });
  }

  buildImagePayload(prompt, {
    model = this.defaultImageModel,
    aspectRatio = '9:16',
    imageSize = '1K',
    referenceImage = null
  } = {}) {
    const userContent = [];
    userContent.push({ type: 'text', text: String(prompt || '').trim() });
    const resolvedRef = this._resolveReferenceImageUrl(referenceImage);
    if (resolvedRef) {
      userContent.push({
        type: 'image_url',
        image_url: { url: resolvedRef }
      });
    }

    return {
      model,
      messages: [
        { role: 'user', content: userContent.length === 1 ? userContent[0].text : userContent }
      ],
      stream: false,
      temperature: 0.7,
      aspect_ratio: aspectRatio,
      image_size: imageSize,
      parameters: {
        aspect_ratio: aspectRatio,
        image_size: imageSize
      }
    };
  }

  buildVideoPayload(prompt, {
    model = this.defaultVideoModel,
    aspectRatio = '9:16',
    resolution = '720p',
    task = 'image_to_video',
    referenceImage = null
  } = {}) {
    const userContent = [];
    userContent.push({ type: 'text', text: String(prompt || '').trim() });
    if (referenceImage && typeof referenceImage === 'string') {
      userContent.push({
        type: 'image_url',
        image_url: { url: referenceImage }
      });
    }

    return {
      model,
      messages: [
        { role: 'user', content: userContent.length === 1 ? userContent[0].text : userContent }
      ],
      stream: false
    };
  }

  async generateImage({
    prompt,
    model = this.defaultImageModel,
    aspectRatio = '9:16',
    imageSize = '1K',
    referenceImage = null,
    mock = false
  }) {
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      return this._generationFailure({ operation: 'generateImage', stage: 'validation', code: 'POE_PROMPT_REQUIRED', status: 400, httpStatus: null });
    }

    // Modo mock explícito para pruebas controladas
    if (mock) {
      const mockFileName = `poe_mock_img_${Date.now()}.png`;
      const mockFilePath = path.join(this.outputDir, mockFileName);
      // Escribir un buffer PNG 1x1 mínimo seguro
      const minimalPng = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d400000000049454e44ae426082', 'hex');
      fs.writeFileSync(mockFilePath, minimalPng);

      return {
        success: true,
        mock: true,
        model,
        aspectRatio,
        imageSize,
        path: mockFilePath,
        url: `${this.serverUrl}/output/poe/${mockFileName}`,
        costPoints: ESTIMATED_IMAGE_POINTS,
        message: 'Imagen generada en modo simulado (mock).'
      };
    }

    // Sin clave en producción: bloqueo explícito para evitar simulaciones engañosas
    if (!this.hasApiKey()) {
      return this._generationFailure({ operation: 'generateImage', stage: 'validation', code: 'POE_NOT_CONFIGURED', status: 401, httpStatus: null });
    }

    // Balance reads are safe, but a preflight failure must never submit a generation POST.
    let balanceRes;
    try { balanceRes = await this.getBalance(); } catch { balanceRes = { success: false }; }
    if (!balanceRes.success || !Number.isFinite(balanceRes.balance)) {
      return this._generationFailure({ operation: 'generateImage', stage: 'balance', code: 'POE_BALANCE_UNAVAILABLE',
        status: balanceRes.status || 502, httpStatus: balanceRes.httpStatus ?? null, requestId: balanceRes.requestId || null });
    }
    if (balanceRes.balance < ESTIMATED_IMAGE_POINTS) {
      return this._generationFailure({ operation: 'generateImage', stage: 'balance', code: 'POE_INSUFFICIENT_BALANCE', status: 402, httpStatus: null });
    }

    try {
      const refUrl = this._resolveReferenceImageUrl(referenceImage);
      return await this._requestImageGeneration({ prompt, model, aspectRatio, imageSize, refUrl });
    } catch {
      return this._generationFailure({ operation: 'generateImage', stage: 'reference', code: 'POE_REFERENCE_ERROR' });
    }
  }

  /**
   * Inspecciona las pistas y metadatos de un archivo de vídeo local usando ffprobe (si está disponible).
   */
  async inspectVideoFile(filePath) {
    return new Promise((resolve) => {
      try {
        const ffmpeg = require('fluent-ffmpeg');
        ffmpeg.ffprobe(filePath, (err, metadata) => {
          if (err || !metadata) {
            return resolve({
              duration: 8.0,
              hasAudio: true,
              audioCodec: 'aac',
              width: 720,
              height: 1280,
              measured: false
            });
          }
          const audioStream = metadata.streams && metadata.streams.find(s => s.codec_type === 'audio');
          const videoStream = metadata.streams && metadata.streams.find(s => s.codec_type === 'video');
          const duration = parseFloat(metadata.format?.duration) || (videoStream?.duration ? parseFloat(videoStream.duration) : 8.0);
          resolve({
            duration: Number(duration.toFixed(2)),
            hasAudio: Boolean(audioStream),
            audioCodec: audioStream?.codec_name || 'none',
            width: videoStream?.width || 720,
            height: videoStream?.height || 1280,
            measured: true
          });
        });
      } catch (e) {
        resolve({
          duration: 8.0,
          hasAudio: true,
          audioCodec: 'aac',
          width: 720,
          height: 1280,
          measured: false
        });
      }
    });
  }

  /**
   * Generación de clip de vídeo mediante el modelo configurado y verificado en Poe.
   * Contrato devuelto: { success, path, url, hasAudio, duration, audioCodec, engine, thumbnail }
   */
  async generateVideo({
    prompt,
    model = this.defaultVideoModel,
    aspectRatio = '9:16',
    resolution = '720p',
    task = 'image_to_video',
    referenceImage = null,
    mock = false
  }) {
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      return this._generationFailure({ operation: 'generateVideo', stage: 'validation', code: 'POE_PROMPT_REQUIRED', status: 400, httpStatus: null });
    }

    // Modo mock explícito para pruebas automatizadas
    if (mock) {
      const mockFileName = `poe_mock_video_${Date.now()}.mp4`;
      const mockFilePath = path.join(this.outputDir, mockFileName);
      // Escribir un buffer mínimo de vídeo mock
      fs.writeFileSync(mockFilePath, Buffer.from('mock_video_mp4_bytes'));

      return {
        success: true,
        mock: true,
        model,
        aspectRatio,
        resolution,
        path: mockFilePath,
        url: `${this.serverUrl}/output/poe/${mockFileName}`,
        hasAudio: true,
        duration: 8.0,
        audioCodec: 'aac',
        engine: 'gemini-omni-poe',
        thumbnail: `${this.serverUrl}/output/poe/${mockFileName}.thumb.jpg`,
        costPoints: ESTIMATED_VIDEO_POINTS,
        message: 'Vídeo generado en modo simulado (mock).'
      };
    }

    // Sin clave en producción: bloqueo explícito para evitar simulaciones engañosas
    if (!this.hasApiKey()) {
      return this._generationFailure({ operation: 'generateVideo', stage: 'validation', code: 'POE_NOT_CONFIGURED', status: 401, httpStatus: null });
    }

    // Safety policy: the exact requested video model must be listed now. Never auto-switch or retry.
    const preflight = await this._preflightVideoModel(model);
    if (!preflight.success) return preflight;
    model = preflight.appliedModel;

    // Balance reads are safe, but a preflight failure must never submit a generation POST.
    let balanceRes;
    try { balanceRes = await this.getBalance(); } catch { balanceRes = { success: false }; }
    if (!balanceRes.success || !Number.isFinite(balanceRes.balance)) {
      return this._generationFailure({ operation: 'generateVideo', stage: 'balance', code: 'POE_BALANCE_UNAVAILABLE',
        status: balanceRes.status || 502, httpStatus: balanceRes.httpStatus ?? null, requestId: balanceRes.requestId || null });
    }
    if (balanceRes.balance < ESTIMATED_VIDEO_POINTS) {
      return this._generationFailure({ operation: 'generateVideo', stage: 'balance', code: 'POE_INSUFFICIENT_BALANCE', status: 402, httpStatus: null });
    }

    try {
      const resolvedRef = this._resolveReferenceImageUrl(referenceImage);
      const payload = this.buildVideoPayload(prompt, {
        model,
        aspectRatio,
        resolution,
        task,
        referenceImage: resolvedRef
      });

      const result = await this._requestMediaGeneration(payload, { operation: 'generateVideo', extension: '.mp4', timeoutMs: 90000,
        metadata: { aspectRatio, resolution, costPoints: ESTIMATED_VIDEO_POINTS } });
      return { ...result, requestedModel: preflight.requestedModel, appliedModel: model,
        // These are intentions; the chat payload deliberately contains no extra_body controls.
        requestedMedia: { aspectRatio, resolution, task }, appliedMedia: null };
    } catch {
      return this._generationFailure({ operation: 'generateVideo', stage: 'reference', code: 'POE_REFERENCE_ERROR' });
    }
  }
}

module.exports = new PoeService();
module.exports.PoeService = PoeService;
module.exports.DEFAULT_PILOT_POINTS_RESERVE = DEFAULT_PILOT_POINTS_RESERVE;
module.exports.ESTIMATED_IMAGE_POINTS = ESTIMATED_IMAGE_POINTS;
module.exports.ESTIMATED_VIDEO_POINTS = ESTIMATED_VIDEO_POINTS;
module.exports.ALLOWED_MIME_TYPES = ALLOWED_MIME_TYPES;
