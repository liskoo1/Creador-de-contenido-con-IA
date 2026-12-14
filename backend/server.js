const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const multer = require('multer');

// Cargar variables de entorno de forma robusta
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  require('dotenv').config({ path: envPath });
  console.log(`\n\x1b[32m[Server] ✅ Archivo .env cargado correctamente.\x1b[0m`);
} else {
  console.warn(`\n\x1b[33m⚠️ [Server] Archivo .env no encontrado en: ${envPath}\x1b[0m`);
}

// Diagnóstico inmediato de URL pública
const publicUrl = (process.env.SERVER_URL || 'http://localhost:3001').trim();
console.log(`\x1b[32m[Server] 🌐 URL Pública detectada: ${publicUrl}\x1b[0m\n`);

const orchestrator = require('./core/AgentOrchestrator');
const knowledgeService = require('./services/knowledgeService');
const geminiService = require('./services/geminiService');
const postService = require('./services/postService');
const botStateService = require('./services/botStateService');
const scheduler = require('./automation/scheduler');
const publishingService = require('./services/publishingService');
const agroDataService = require('./services/agroDataService');
const agroImageService = require('./services/agroImageService');
const productContextService = require('./services/productContextService');
const instagramPublisher = require('./automation/instagramPublisher');
const experimentService = require('./services/experimentService');
const { assertWorkflowResult } = require('./services/workflowResultService');

/** Candado en memoria: evita doble publicación concurrente del mismo postId (doble clic email). */
const activePublishLocks = new Set();

// === INICIALIZACIÓN DE DIRECTORIOS ===
const requiredDirs = [
  'data/assets',
  'data/temp_refs',
  'data/audio',
  'data/bgm',
  'output',
  'output/agro'
];

requiredDirs.forEach(dir => {
  const fullPath = path.join(__dirname, dir);
  if (!fs.existsSync(fullPath)) {
    console.log(`[Init] Creando directorio: ${dir}`);
    fs.mkdirSync(fullPath, { recursive: true });
  }
});

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// Servidor MCP remoto (Streamable HTTP + OAuth 2.0 / Bearer) para Meta Muse
const { createMcpRouter } = require('./mcp/router');
const { router: mcpRouter } = createMcpRouter();
app.use(mcpRouter);

app.use('/api/instagram', require('./routes/instagram')({
  generateText: (prompt) => geminiService.generateText(prompt, process.env.GEMINI_TEXT_MODEL || 'gemini-2.5-flash'),
  getProductContext: () => productContextService.getAsPromptSection()
}));
// Middleware para bypass de ngrok interstitial y Content-Type correcto en archivos de output
app.use('/output', cors(), (req, res, next) => {
  // Forzar Content-Type correcto basado en la extensión del archivo
  const ext = path.extname(req.path).toLowerCase();
  const mimeTypes = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime'
  };
  if (mimeTypes[ext]) {
    res.setHeader('Content-Type', mimeTypes[ext]);
  }
  // Headers para bypass de ngrok interstitial
  res.setHeader('ngrok-skip-browser-warning', 'true');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  next();
}, express.static('output'));
app.use('/assets', cors(), express.static('data/assets'));
app.use('/temp_refs', cors(), express.static('data/temp_refs'));
app.use('/audio', cors(), express.static('data/audio'));
app.use('/bgm', cors(), express.static(path.join(__dirname, 'data/bgm')));
app.use('/sfx', cors(), express.static(path.join(__dirname, 'data/sfx')));
// Servir imágenes de noticias desde el directorio local de FullAgro
if (process.env.NOTICE_IMAGES_DIR) {
  app.use('/notice_images', cors(), express.static(process.env.NOTICE_IMAGES_DIR));
}
app.use(express.static(path.join(__dirname, '../frontend')));

const projects = new Map();

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'data/assets/'),
  filename: (req, file, cb) => cb(null, `context_${Date.now()}${path.extname(file.originalname)}`)
});
const upload = multer({ storage });

const tempStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'data/temp_refs/'),
  filename: (req, file, cb) => cb(null, `ref_${Date.now()}${path.extname(file.originalname)}`)
});
const uploadTemp = multer({ storage: tempStorage });

const audioStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const audioDir = path.join(__dirname, 'data/audio');
    if (!fs.existsSync(audioDir)) fs.mkdirSync(audioDir, { recursive: true });
    cb(null, 'data/audio/');
  },
  filename: (req, file, cb) => cb(null, `audio_${Date.now()}${path.extname(file.originalname)}`)
});
const uploadAudio = multer({ 
  storage: audioStorage,
  fileFilter: (req, file, cb) => {
    const allowed = ['.mp3', '.wav', '.m4a', '.ogg', '.webm', '.flac'];
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, allowed.includes(ext));
  }
});

/**
 * Endpoints de Conocimiento (Knowledge Hub)
 */
app.get('/api/knowledge', (req, res) => {
  res.json(knowledgeService.getKnowledge());
});

app.post('/api/knowledge/upload', upload.array('files'), async (req, res) => {
  const assets = [];
  
  for (const file of req.files) {
    let description = file.originalname;
    const isImage = file.mimetype.startsWith('image/');
    
    if (isImage) {
      try {
        console.log(`[Vision] Analizando imagen: ${file.filename}...`);
        const prompt = "Describe esta imagen de forma técnica y corta (máximo 5 palabras) para usarla como nombre de archivo descriptivo. Ejemplo: 'Logo corporativo sobre blanco' o 'Captura dashboard analíticas'.";
        const visionAnalysis = await geminiService.generateText(prompt, process.env.GEMINI_TEXT_MODEL || 'gemini-2.5-flash', path.join(__dirname, 'data/assets', file.filename));
        description = visionAnalysis.trim().replace(/[".]/g, '');
      } catch (e) {
        console.error("[Vision] Error analizando imagen:", e.message);
      }
    }

    const asset = {
      fileName: file.filename,
      description: description,
      type: isImage ? 'image' : 'file',
      mimetype: file.mimetype
    };
    
    knowledgeService.addAsset(asset);
    assets.push(asset);
  }
  
  res.json({ success: true, assets });
});

app.post('/api/knowledge/url', async (req, res) => {
  const { url } = req.body;
  try {
    const urlEntry = { 
      url, 
      title: url.replace('https://', '').replace('http://', '').split('/')[0],
      summary: "URL Guardada para investigación del enjambre.",
      keywords: ["web"]
    };
    knowledgeService.addUrl(urlEntry);
    res.json({ success: true, urlEntry });
  } catch (error) {
    res.status(500).json({ error: "No se pudo guardar la URL." });
  }
});

app.delete('/api/knowledge/:type/:id', (req, res) => {
  knowledgeService.deleteItem(req.params.type, parseInt(req.params.id));
  res.json({ success: true });
});

/**
 * Endpoints de Contexto de Producto y Análisis Web
 */
app.use('/api/product-context', require('./routes/businessContext'));

app.get('/api/product-context', (req, res) => {
  res.json(productContextService.get());
});

app.post('/api/product-context', (req, res) => {
  const { context, metadata } = req.body;
  const result = productContextService.saveAll(context, metadata);
  console.log(`\x1b[32m[Server] 📝 Contexto de producto actualizado (${(context || '').length} chars).\x1b[0m`);
  res.json({ success: true, data: result });
});

app.put('/api/product-context/context', (req, res) => {
  const { context } = req.body;
  const result = productContextService.saveContext(context);
  res.json({ success: true, data: result });
});

app.put('/api/product-context/metadata', (req, res) => {
  const metadata = req.body;
  const result = productContextService.saveMetadata(metadata);
  res.json({ success: true, data: result });
});

/**
 * Endpoints de Referencias Temporales
 */
app.post('/api/temp-upload', uploadTemp.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No se subió ningún archivo.' });
  res.json({ 
    success: true, 
    path: path.join('data/temp_refs', req.file.filename),
    url: `/temp_refs/${req.file.filename}`
  });
});

/**
 * IA: Refinamiento y Sugerencias
 */
app.post('/api/ai/refine-prompt', async (req, res) => {
  const { prompt } = req.body;
  const context = knowledgeService.getAllAsText();
  const productContextSection = productContextService.getAsPromptSection();
  
  const instruction = `
    Eres un Optimizador de Prompts para un enjambre de marketing.
    TU MISIÓN: Coger el borrador del usuario y convertirlo en un BRIEFING TÉCNICO PROFESIONAL.
    
    1. Hazlo detallado.
    2. Define el tono de voz basado en el contexto de marca.
    3. Añade directrices de composición visual (luces, encuadre, elementos).
    4. Asegúrate de mencionar activos de la Media Library si son relevantes.
    5. Si hay contexto de producto, el briefing DEBE estar alineado con ese producto.
    
    ${productContextSection ? productContextSection : ''}
    
    MARCA: ${context}
    BORRADOR: ${prompt}
    
    Respuesta: SOLO el briefing mejorado, sin introducciones.
  `;
  try {
    const refined = await geminiService.generateText(instruction, process.env.GEMINI_TEXT_MODEL || 'gemini-2.5-flash', null, { temperature: 0.8 });
    res.json({ refined: refined.trim() });
  } catch (e) {
    res.status(500).json({ error: "No se pudo refinar." });
  }
});

app.post('/api/ai/suggest-idea', async (req, res) => {
  const { type, media, aspectRatio, engineMode } = req.body;
  const context = knowledgeService.getAllAsText();
  const productContextSection = productContextService.getAsPromptSection();
  
  const angles = [
    "Dramático y urgente (enfocado en el dolor del usuario)",
    "Educativo y técnico (enfocado en datos y eficiencia)",
    "Disruptivo y sarcástico (enfocado en la competencia o el status quo)",
    "Storytelling emocional (enfocado en el éxito de un cliente real)",
    "Contenido tipo 'How-to' rápido y viral",
    "Comparativa táctica (Antes vs Después)"
  ];
  const randomAngle = angles[Math.floor(Math.random() * angles.length)];
  const seed = Date.now();

  const prompt = `
    Eres un Director Creativo experto encargado de generar una idea ÚNICA para redes sociales.
    
    SEMILLA DE CREATIVIDAD: ${seed}
    ÁNGULO OBLIGATORIO: ${randomAngle}
    
    CONFIGURACIÓN ACTUAL SELECCIONADA POR EL USUARIO:
    - Formato de Publicación: ${type.toUpperCase()} (single = Post/Imagen única, video = Reel/TikTok, carousel = Carrusel, flyer = Cartel Promocional)
    - Medio Visual Principal: ${media.toUpperCase()} (image = Imágenes estáticas, video = Clips de vídeo)
    - Aspect Ratio (Proporción): ${aspectRatio}
    - Motor de Vídeo: ${engineMode} (remotion = composición programática, direct = vídeo IA 100% puro)
    
    CONOCIMIENTO DE MARCA:
    ${context}
    
    ${productContextSection ? productContextSection : ''}
    
    ⚠️ RESTRICCIÓN TÉCNICA CRÍTICA DE VÍDEO ⚠️
    El generador de vídeo por IA (Google Veo) produce EXACTAMENTE 8 SEGUNDOS por clip.
    NO se puede generar un vídeo más largo ni más corto. Son siempre 8 segundos fijos.
    
    TU MISIÓN: 
    Genera un BRIEFING TÉCNICO que el equipo de IA pueda ejecutar. 
    REGLAS ESTRICTAS SEGÚN EL FORMATO Y MEDIO:

    1. Si es SINGLE (POST) + Medio IMAGE: Propón una única imagen potente con un copy persuasivo.
    2. Si es SINGLE (POST) + Medio VIDEO: Propón UNA ÚNICA ESCENA de vídeo de 8 segundos.
       - Describe UN SOLO plano/escena cinematográfico concreto y detallado.
       - NO propongas múltiples escenas ni guiones. Solo 1 escena = 1 vídeo de 8 seg.
       - El briefing debe ser una descripción visual directa y concisa de lo que se ve en esos 8 segundos.
    3. Si es CAROUSEL + Medio IMAGE: Propón una secuencia lógica de 3 a 5 diapositivas estáticas.
    4. Si es CAROUSEL + Medio VIDEO: Propón de 3 a 5 escenas de vídeo (cada una de 8 seg).
       - Cada escena debe ser un plano independiente y autosuficiente de 8 seg.
    5. Si es VIDEO (REEL) + REMOTION + Medio IMAGE: Propón un Reel compuesto por imágenes animadas con Ken Burns y voz en off.
    6. Si es VIDEO (REEL) + REMOTION + Medio VIDEO: Propón un Reel con 3 a 6 clips de 8 seg cada uno que se montarán juntos.
       - Cada clip debe describir UNA escena visual concreta.
    7. Si es VIDEO (REEL) + DIRECT + Medio VIDEO: Propón UNA ÚNICA ESCENA de vídeo de 8 segundos (el modo directo genera un solo clip).
    8. Si es FLYER: Propón una composición estática promocional directa y orientada a venta.

    IMPORTANTE: Asegúrate de que tu idea respete absolutamente el formato, la proporción y el medio elegido.
    IMPORTANTE: Si el medio es VIDEO, NUNCA propongas escenas que duren más o menos de 8 segundos.
    IMPORTANTE: Si es un SINGLE + VIDEO, el briefing debe ser una descripción de UNA SOLA ESCENA.
    
    Devuelve un JSON corto:
    {
      "briefing": "BRIEFING DETALLADO: [Tu propuesta aquí]",
      "concept": "Concepto rápido"
    }
  `;
  try {
    const suggestion = await geminiService.generateText(prompt, process.env.GEMINI_TEXT_MODEL || 'gemini-2.5-flash', null, { temperature: 1.0 });
    res.json(JSON.parse(suggestion.replace(/```json|```/g, '').trim()));
  } catch (e) {
    res.status(500).json({ error: "No se pudo generar la idea." });
  }
});

/**
 * Endpoints de Historial (NoSQL Store)
 */
app.get('/api/posts', async (req, res) => {
  res.json(postService.getAll());
});

app.delete('/api/posts/:id', (req, res) => {
  postService.delete(req.params.id);
  res.json({ success: true });
});

/**
 * ============================================
 * ENDPOINTS DE MÉTRICAS (MET-001)
 * ============================================
 */

/**
 * GET /api/posts/:id/metrics
 * Devuelve el post y sus métricas actuales (o null si no existen).
 */
app.get('/api/posts/:id/metrics', (req, res) => {
  const post = postService.getAll().find(p => p.id === req.params.id);
  if (!post) {
    return res.status(404).json({ error: 'Post no encontrado.' });
  }

  res.json({
    success: true,
    postId: post.id,
    metrics: post.metrics || null,
    post
  });
});

/**
 * POST /api/posts/:id/metrics/sync
 * Sincroniza métricas remotas desde Instagram Graph API v25.0 vía instagramPublisher.
 */
app.post('/api/posts/:id/metrics/sync', async (req, res) => {
  const post = postService.getAll().find(p => p.id === req.params.id);
  if (!post) {
    return res.status(404).json({ error: 'Post no encontrado.' });
  }

  const mediaId = post.publishedPlatformIds?.instagram;
  if (!mediaId) {
    return res.status(400).json({
      error: 'El post no cuenta con un ID de Instagram publicado (publishedPlatformIds.instagram).'
    });
  }

  try {
    const rawType = String(post.contentType || post.format || '').trim().toLowerCase();
    const mediaType = (rawType === 'reel' || rawType === 'video' || rawType === 'audio-reel' || post.video?.url) ? 'reel' : 'image';
    const result = await instagramPublisher.getMediaInsights(mediaId, { mediaType });

    if (result.mock) {
      return res.status(200).json({
        success: false,
        mock: true,
        message: result.message || 'Credenciales de Meta no configuradas.'
      });
    }

    if (!result.success) {
      return res.status(502).json({
        success: false,
        error: result.error || 'Error al obtener métricas de Instagram Graph API.'
      });
    }

    const metricsPayload = {
      ...result.metrics,
      origin: 'api',
      fetchedAt: new Date().toISOString()
    };

    const updatedPost = postService.updateMetrics(post.id, metricsPayload);
    return res.json({
      success: true,
      postId: post.id,
      metrics: updatedPost.metrics,
      post: updatedPost
    });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

/**
 * POST /api/posts/:id/metrics/import
 * Permite importar manualmente métricas con validación estricta (no negativos, distinción null vs 0).
 */
app.post('/api/posts/:id/metrics/import', (req, res) => {
  const post = postService.getAll().find(p => p.id === req.params.id);
  if (!post) {
    return res.status(404).json({ error: 'Post no encontrado.' });
  }

  const body = req.body || {};
  const inputMetrics = (body.metrics && typeof body.metrics === 'object' && !Array.isArray(body.metrics))
    ? body.metrics
    : body;

  if (!inputMetrics || typeof inputMetrics !== 'object' || Array.isArray(inputMetrics)) {
    return res.status(400).json({ error: 'Cuerpo de petición inválido para métricas.' });
  }

  // Métricas modernas y clásicas soportadas (todas opcionales, números finitos >= 0 o null):
  // impressions, reach, saved, total_interactions, views, shares, likes, comments, follows,
  // avg_watch_time, total_watch_time, skip_rate.
  const metaKeys = new Set(['origin', 'fetchedAt', '_id']);
  const allowedMetricKeys = new Set([
    'impressions', 'reach', 'saved', 'total_interactions',
    'views', 'shares', 'likes', 'comments', 'follows',
    'avg_watch_time', 'total_watch_time', 'skip_rate'
  ]);
  const cleanedMetrics = Object.create(null);
  let validKeysCount = 0;

  for (const [key, rawVal] of Object.entries(inputMetrics)) {
    if (metaKeys.has(key)) continue;
    if (!allowedMetricKeys.has(key)) {
      return res.status(400).json({
        error: `Métrica no permitida: '${key}'.`
      });
    }

    // Distinción estricta: null o undefined se preservan como null
    if (rawVal === null || rawVal === undefined) {
      cleanedMetrics[key] = null;
      validKeysCount++;
      continue;
    }

    // Rechazo de tipos inválidos (boolean, array, object, string vacío)
    if (
      typeof rawVal === 'boolean' ||
      Array.isArray(rawVal) ||
      (typeof rawVal === 'object' && rawVal !== null) ||
      (typeof rawVal === 'string' && rawVal.trim() === '')
    ) {
      return res.status(400).json({
        error: `El campo '${key}' tiene un tipo inválido. Debe ser un número no negativo o null.`
      });
    }

    const num = Number(rawVal);
    if (Number.isNaN(num) || !Number.isFinite(num)) {
      return res.status(400).json({
        error: `El campo '${key}' debe ser un número válido o null.`
      });
    }

    // Validación de valor no negativo
    if (num < 0) {
      return res.status(400).json({
        error: `El campo '${key}' no puede ser negativo (valor recibido: ${rawVal}).`
      });
    }

    // Preserva numéricamente 0 como 0
    cleanedMetrics[key] = num;
    validKeysCount++;
  }

  if (validKeysCount === 0) {
    return res.status(400).json({ error: 'No se enviaron campos válidos de métricas para importar.' });
  }

  const metricsPayload = {
    ...cleanedMetrics,
    origin: 'manual',
    fetchedAt: new Date().toISOString()
  };

  const updatedPost = postService.updateMetrics(post.id, metricsPayload);
  return res.json({
    success: true,
    postId: post.id,
    metrics: updatedPost.metrics,
    post: updatedPost
  });
});

/**
 * ============================================
 * ENDPOINTS DE EXPERIMENTOS (EXP-001)
 * ============================================
 */

/**
 * GET /api/experiments
 * Analiza posts evaluando formatos, distinción de métricas reales vs ausentes y SRR.
 */
app.get('/api/experiments', (req, res) => {
  try {
    const posts = postService.getAll();
    const data = experimentService.analyzeExperiments(posts);
    return res.json({ success: true, data });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/experiments/audit
 * Auditoría completa de experimentos + memoria reciente de contenido.
 */
app.get('/api/experiments/audit', (req, res) => {
  try {
    const contentMemoryService = require('./services/contentMemoryService');
    const posts = postService.getAll();
    const analysis = experimentService.analyzeExperiments(posts);
    return res.json({
      success: true,
      ...analysis,
      memory: contentMemoryService.getRecentMemory(20)
    });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/posts/:id/hypothesis
 * Registra o actualiza la hipótesis editorial vinculada a un post.
 */
app.post('/api/posts/:id/hypothesis', (req, res) => {
  const postId = req.params.id;
  const body = req.body || {};

  if (!body.angle || typeof body.angle !== 'string' || !body.angle.trim()) {
    return res.status(400).json({
      success: false,
      error: "El campo 'angle' es obligatorio y no puede estar vacío."
    });
  }

  const allowedStatuses = ['active', 'validated', 'invalidated'];
  if (body.status && !allowedStatuses.includes(body.status)) {
    return res.status(400).json({
      success: false,
      error: `El campo 'status' debe ser uno de: ${allowedStatuses.join(', ')}.`
    });
  }

  try {
    const updatedPost = experimentService.setPostHypothesis(postId, body);
    return res.json({ success: true, post: updatedPost });
  } catch (err) {
    const status = err.statusCode || 500;
    return res.status(status).json({ success: false, error: err.message });
  }
});

app.get('/api/status/:id', (req, res) => res.json(projects.get(req.params.id) || {}));

/**
 * SSE: Streaming de progreso en tiempo real
 */
app.get('/api/status/:id/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });

  const onProgress = (progress) => {
    res.write(`data: ${JSON.stringify(progress)}\n\n`);
  };

  // Escuchar eventos de progreso del orquestador
  orchestrator.progressEmitter.on(req.params.id, onProgress);

  // Cerrar cuando el cliente se desconecte
  req.on('close', () => {
    orchestrator.progressEmitter.removeListener(req.params.id, onProgress);
  });

  // Timeout: cerrar después de 15 min
  setTimeout(() => {
    orchestrator.progressEmitter.removeListener(req.params.id, onProgress);
    res.end();
  }, 900000);
});

/**
 * Creación Manual de Contenido
 */
app.post('/api/create', async (req, res) => {
  const {
    briefing, contentType, mediaType, aspectRatio, externalReferences, refMode, engineMode, imageModel,
    instagramSkill, pillar, hookFormulaId, variantGroup, variantLabel
  } = req.body;
  const inputExperimentMeta = {};
  const cleanSkill = typeof instagramSkill === 'string' ? instagramSkill.trim() : '';
  const cleanPillar = typeof pillar === 'string' ? pillar.trim() : '';
  if (cleanSkill && cleanSkill.toLowerCase() !== 'auto') inputExperimentMeta.instagramSkill = cleanSkill;
  if (cleanPillar && cleanPillar.toLowerCase() !== 'auto') inputExperimentMeta.pillar = cleanPillar;
  if (typeof hookFormulaId === 'string' && hookFormulaId.trim()) inputExperimentMeta.hookFormulaId = hookFormulaId.trim();
  else if (typeof hookFormulaId === 'number' && Number.isFinite(hookFormulaId)) inputExperimentMeta.hookFormulaId = String(hookFormulaId);
  if (typeof variantGroup === 'string' && variantGroup.trim()) inputExperimentMeta.variantGroup = variantGroup.trim();
  if (typeof variantLabel === 'string' && variantLabel.trim()) inputExperimentMeta.variantLabel = variantLabel.trim();
  const hasInputExperimentMeta = Object.keys(inputExperimentMeta).length > 0;
  console.log(`\n\x1b[33m[API] Recibida orden de despliegue: ${contentType} (${aspectRatio}) [Media: ${mediaType || 'image'}] [Engine: ${engineMode || 'default'}] [ImageModel: ${imageModel || 'google'}]\x1b[0m`);
  if (externalReferences && externalReferences.length > 0) {
    console.log(`[API] Se adjuntaron ${externalReferences.length} referencias externas [Modo: ${refMode || 'reference'}].`);
  }
  
  const brandContext = knowledgeService.getAllAsText(); 

  const projectId = uuidv4();
  projects.set(projectId, { id: projectId, status: 'processing', data: null });

  // Timeout de workflow: 25 min (clips Veo + imágenes + montaje Remotion)
  const WORKFLOW_TIMEOUT_MS = 1500000;
  const timeoutHandle = setTimeout(() => {
    const project = projects.get(projectId);
    if (project && project.status === 'processing') {
      console.error(`[API] ⏰ Workflow ${projectId} excedió el timeout de 25 min.`);
      projects.set(projectId, { id: projectId, status: 'timeout', error: 'El workflow excedió el tiempo máximo de 25 minutos.' });
    }
  }, WORKFLOW_TIMEOUT_MS);

  orchestrator.runFullWorkflow(
    briefing, brandContext, contentType, mediaType, aspectRatio, externalReferences, refMode, engineMode, imageModel, projectId,
    null, inputExperimentMeta.instagramSkill || null, hasInputExperimentMeta ? inputExperimentMeta : null
  )
    .then(result => {
      clearTimeout(timeoutHandle);
      // A late provider response must not overwrite an already terminal timeout.
      if (projects.get(projectId)?.status !== 'processing') return;
      assertWorkflowResult(result, { contentType, mediaType });
      const finalExperimentMeta = result.experimentMeta
        ? { ...inputExperimentMeta, ...result.experimentMeta }
        : (hasInputExperimentMeta ? inputExperimentMeta : null);
      const savedPost = postService.save({
        briefing,
        contentType,
        aspectRatio,
        content: result.content,
        visuals: result.visuals,
        video: result.video,
        ...(finalExperimentMeta ? { experimentMeta: finalExperimentMeta } : {})
      });
      
      projects.set(projectId, { id: projectId, status: 'completed', data: { ...result, contentType, _savedId: savedPost.id }, savedId: savedPost.id });
    })
    .catch(err => {
      clearTimeout(timeoutHandle);
      console.error("Workflow Error:", err);
      if (projects.get(projectId)?.status !== 'processing') return;
      projects.set(projectId, { id: projectId, status: 'failed', error: err.message, errorCode: err.code });
    });

  res.json({ projectId });
});

/**
 * Creación de Audio Reel
 */
app.post('/api/create-audio-reel', uploadAudio.single('audioFile'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No se subió ningún archivo de audio.' });
  
  const { aspectRatio, imageModel } = req.body;
  const audioPath = path.resolve(__dirname, req.file.path);
  
  console.log(`\n\x1b[33m[API] Recibida orden AUDIO REEL (${aspectRatio || '9:16'}) [Audio: ${req.file.originalname}] [ImageModel: ${imageModel || 'google'}]\x1b[0m`);

  const projectId = uuidv4();
  projects.set(projectId, { id: projectId, status: 'processing', data: null });

  orchestrator.runAudioReelWorkflow(audioPath, aspectRatio || '9:16', imageModel || 'google')
    .then(result => {
      assertWorkflowResult(result, { contentType: 'audio-reel' });
      const savedPost = postService.save({
        briefing: '[Audio Reel] ' + req.file.originalname,
        contentType: 'audio-reel',
        aspectRatio: aspectRatio || '9:16',
        content: result.content,
        visuals: result.visuals,
        video: result.video
      });
      
      projects.set(projectId, { id: projectId, status: 'completed', data: { ...result, contentType: 'audio-reel', _savedId: savedPost.id }, savedId: savedPost.id });
    })
    .catch(err => {
      console.error("Audio Reel Workflow Error:", err);
      projects.set(projectId, { id: projectId, status: 'failed', error: err.message, errorCode: err.code });
    });

  res.json({ projectId });
});

/**
 * Publicación manual desde el Frontend (Instagram y/o Facebook vía tokens .env)
 * Body opcional: { platforms: ['instagram'] | ['facebook'] | ['instagram','facebook'] }
 */
/**
 * Aplica de forma unificada y atómica el resultado de publicación a un post:
 * - Registra en publishedTo las marcas de tiempo de las redes con éxito.
 * - Registra en publishedPlatformIds los IDs devueltos por Meta.
 * - Si todas las redes principales (IG y FB) quedan confirmadas, registra publishedAt.
 * - Persiste en postService solo si hubo algún cambio exitoso.
 */
function applyPublishResult(post, result) {
  const now = new Date().toISOString();
  const prevPublishedTo = post.publishedTo || {};
  const prevPlatformIds = post.publishedPlatformIds || {};

  const nextPublishedTo = { ...prevPublishedTo };
  const nextPublishedPlatformIds = { ...prevPlatformIds };

  const supportedPlatforms = ['instagram', 'facebook'];
  let anyPlatformSucceeded = false;

  for (const p of supportedPlatforms) {
    const pRes = result[p];
    if (pRes?.success) {
      if (!nextPublishedTo[p]) {
        nextPublishedTo[p] = now;
      }
      if (pRes.postId) {
        nextPublishedPlatformIds[p] = pRes.postId;
      }
      anyPlatformSucceeded = true;
    }
  }

  const allCompleted = Boolean(nextPublishedTo.instagram && nextPublishedTo.facebook);

  // Si ninguna plataforma solicitada tuvo éxito en este intento:
  if (!result.success || !anyPlatformSucceeded) {
    return {
      success: false,
      allOk: false,
      partial: false,
      allCompleted,
      updatedPost: post,
      nextPublishedTo: prevPublishedTo,
      nextPublishedPlatformIds: prevPlatformIds
    };
  }

  const updates = {
    publishedTo: nextPublishedTo,
    publishedPlatformIds: nextPublishedPlatformIds
  };

  if (allCompleted) {
    updates.publishedAt = post.publishedAt || now;
  }

  const updatedPost = postService.update(post.id, updates) || { ...post, ...updates };

  return {
    success: result.success,
    allOk: result.allOk,
    partial: result.partial,
    allCompleted,
    updatedPost,
    nextPublishedTo,
    nextPublishedPlatformIds
  };
}

app.post('/api/publish/:id', async (req, res) => {
  const postId = req.params.id;
  const post = postService.getAll().find(p => p.id === postId);
  if (!post) return res.status(404).json({ error: 'Post no encontrado.' });

  const rawPlatforms = req.body?.platforms || req.query?.platforms || ['instagram', 'facebook'];
  const platforms = (Array.isArray(rawPlatforms) ? rawPlatforms : String(rawPlatforms).split(','))
    .map(p => String(p).trim().toLowerCase())
    .filter(p => p === 'instagram' || p === 'facebook');

  if (platforms.length === 0) {
    return res.status(400).json({ error: 'Indica al menos una plataforma: instagram o facebook.' });
  }

  const publishedTo = post.publishedTo || {};
  const already = platforms.filter(p => publishedTo[p]);
  const pending = platforms.filter(p => !publishedTo[p]);

  if (pending.length === 0) {
    return res.status(409).json({
      error: `Ya publicado en: ${already.join(', ')}.`,
      alreadyPublished: true,
      publishedTo,
      publishedPlatformIds: post.publishedPlatformIds || {}
    });
  }

  const lockKey = `${postId}:${pending.sort().join('+')}`;
  if (activePublishLocks.has(postId) || activePublishLocks.has(lockKey)) {
    return res.status(409).json({ error: 'Publicación ya en curso para este post.', inProgress: true });
  }
  activePublishLocks.add(postId);
  activePublishLocks.add(lockKey);

  const igCaption = post.content?.instagram?.copy
    ? `${post.content.instagram.copy}\n\n${post.content.instagram.hashtags || ''}`.trim()
    : '';
  const fbCaption = post.content?.facebook?.copy
    ? `${post.content.facebook.copy}\n\n${post.content.facebook.hashtags || ''}`.trim()
    : igCaption;
  const caption = igCaption || fbCaption;

  const job = publishingService.resolvePublishJob(post);
  const publishOpts = { platforms: pending };

  try {
    if (!job) {
      return res.status(400).json({ error: 'No hay contenido visual para publicar.' });
    }
    const result = await publishingService.publishViaBridge(
      job.path,
      job.type,
      job.type === 'story' ? (job.extra || 'IMAGE') : caption,
      fbCaption,
      { ...publishOpts, ...(job.options || {}) }
    );

    const applied = applyPublishResult(post, result);

    if (applied.allCompleted) {
      botStateService.markApprovalPublished(postId);
    }

    console.log(`\x1b[32m[API] Publicación [${pending.join('+')}]: IG=${result.instagram?.success ? 'OK' : (result.instagram?.skipped ? 'SKIP' : 'NO')} FB=${result.facebook?.success ? 'OK' : (result.facebook?.skipped ? 'SKIP' : 'NO')}\x1b[0m`);
    res.json({
      ...result,
      publishedTo: applied.nextPublishedTo,
      publishedPlatformIds: applied.nextPublishedPlatformIds,
      allCompleted: applied.allCompleted,
      post: applied.updatedPost
    });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  } finally {
    activePublishLocks.delete(postId);
    activePublishLocks.delete(lockKey);
  }
});

/**
 * ============================================
 * ENDPOINTS DE AGRO (FullAgro Integration)
 * ============================================
 */

app.get('/api/agro/prices', async (req, res) => {
  try {
    const prices = await agroDataService.getLatestPrices();
    res.json({ success: true, prices, date: prices.length > 0 ? prices[0].Fecha : null });
  } catch (e) {
    console.error('[API] Error obteniendo precios:', e.message);
    res.status(500).json({ error: 'Error conectando a la base de datos: ' + e.message });
  }
});

app.get('/api/agro/news', async (req, res) => {
  try {
    const noticias = await agroDataService.getLatestNews();
    if (noticias.length === 0) {
      return res.json({ success: true, news: null, message: 'No hay noticias del día.' });
    }
    const selected = await agroDataService.selectMostImportantNews(noticias);
    const newsUrl = agroDataService.getNewsUrl(selected);
    const imageUrl = agroDataService.getNewsImageUrl(selected);
    res.json({ success: true, news: selected, newsUrl, imageUrl });
  } catch (e) {
    console.error('[API] Error obteniendo noticias:', e.message);
    res.status(500).json({ error: 'Error conectando a la base de datos: ' + e.message });
  }
});

app.post('/api/agro/generate-price-story', async (req, res) => {
  try {
    console.log('\x1b[33m[API] Generando historia de precios del día...\x1b[0m');

    const prices = await agroDataService.getLatestPrices();
    if (prices.length === 0) {
      return res.status(404).json({ error: 'No hay precios disponibles en la base de datos.' });
    }

    const imageResult = await agroImageService.generatePriceCardImage(prices);
    if (!imageResult) {
      return res.status(500).json({ error: 'No se pudo generar la imagen de precios.' });
    }

    const fecha = new Date(prices[0].Fecha).toLocaleDateString('es-ES', {
      day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Madrid'
    });

    const priceList = prices.map(p =>
      `${p.NombreProductoCompleto}: ${parseFloat(p.Precio).toFixed(2)} €/kg`
    ).join('\n');

    const pMeta = productContextService.getMetadata();
    const websiteLine = pMeta.website ? `\n\nMás información en ${pMeta.website}` : '';
    const priceHashtags = pMeta.defaultHashtags || '#preciosmedios #mercado';

    const savedPost = postService.save({
      briefing: `Precios medios del día ${fecha}`,
      contentType: 'price-story',
      aspectRatio: '9:16',
      content: {
        text: `Precios medios del día ${fecha}\n\n${priceList}`,
        facebook: {
          copy: `Precios medios del día ${fecha}\n\n${priceList}${websiteLine}`,
          hashtags: priceHashtags
        },
        instagram: {
          copy: `Precios medios del día ${fecha}\n\n${priceList}`,
          hashtags: priceHashtags
        }
      },
      visuals: [imageResult.url],
      video: null,
      agroData: { type: 'price-story', prices, date: prices[0].Fecha }
    });

    console.log(`\x1b[32m[API] Historia de precios generada. Post ID: ${savedPost.id}\x1b[0m`);
    res.json({ success: true, postId: savedPost.id, image: imageResult.url, prices });
  } catch (e) {
    console.error('[API] Error generando historia de precios:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/agro/generate-news-post', async (req, res) => {
  try {
    console.log('\x1b[33m[API] Generando post de noticia del día...\x1b[0m');

    const noticias = await agroDataService.getLatestNews();
    if (noticias.length === 0) {
      return res.status(404).json({ error: 'No hay noticias disponibles en la base de datos.' });
    }

    const newsItem = await agroDataService.selectMostImportantNews(noticias);
    const newsUrl = agroDataService.getNewsUrl(newsItem);

    const imageResult = await agroImageService.generateNewsPostImage(newsItem);
    if (!imageResult) {
      return res.status(500).json({ error: 'No se pudo generar la imagen de la noticia.' });
    }

    const copy = await agroImageService.generateNewsCopy(newsItem, newsUrl);

    const savedPost = postService.save({
      briefing: `Noticia: ${newsItem.Titulo}`,
      contentType: 'news-post',
      aspectRatio: '1:1',
      content: copy,
      visuals: [imageResult.url],
      video: null,
      agroData: {
        type: 'news-post',
        newsId: newsItem.Id,
        newsTitle: newsItem.Titulo,
        newsUrl,
        newsImageOriginal: agroDataService.getNewsImageUrl(newsItem)
      }
    });

    botStateService.markNewsUsed(newsItem.Id);

    console.log(`\x1b[32m[API] Post de noticia generado. Post ID: ${savedPost.id}\x1b[0m`);
    res.json({ success: true, postId: savedPost.id, image: imageResult.url, news: newsItem, newsUrl, copy });
  } catch (e) {
    console.error('[API] Error generando post de noticia:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/agro/auto-daily', async (req, res) => {
  try {
    console.log('\x1b[35m[API] Ejecutando contenido agro diario automático...\x1b[0m');
    const results = { priceStory: null, newsPost: null };
    const autoMeta = productContextService.getMetadata();
    const autoWebsiteLine = autoMeta.website ? `\n\nMás información en ${autoMeta.website}` : '';
    const autoHashtags = autoMeta.defaultHashtags || '#preciosmedios #mercado';

    // 1. Generar historia de precios
    try {
      const prices = await agroDataService.getLatestPrices();
      if (prices.length > 0) {
        const imageResult = await agroImageService.generatePriceCardImage(prices);
        if (imageResult) {
          const fecha = new Date(prices[0].Fecha).toLocaleDateString('es-ES', {
            day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Madrid'
          });
          const priceList = prices.map(p =>
            `${p.NombreProductoCompleto}: ${parseFloat(p.Precio).toFixed(2)} €/kg`
          ).join('\n');

          const savedPost = postService.save({
            briefing: `[Auto] Precios medios del día ${fecha}`,
            contentType: 'price-story',
            aspectRatio: '9:16',
            content: {
              text: `Precios medios del día ${fecha}\n\n${priceList}`,
              facebook: {
                copy: `Precios medios del día ${fecha}\n\n${priceList}${autoWebsiteLine}`,
                hashtags: autoHashtags
              },
              instagram: {
                copy: `Precios medios del día ${fecha}\n\n${priceList}`,
                hashtags: autoHashtags
              }
            },
            visuals: [imageResult.url],
            video: null,
            autoGenerated: true,
            agroData: { type: 'price-story', prices, date: prices[0].Fecha }
          });
          results.priceStory = { postId: savedPost.id, image: imageResult.url };
        }
      }
    } catch (e) {
      console.error('[API] Error en precio diario automático:', e.message);
    }

    // 2. Generar post de noticia
    try {
      const noticias = await agroDataService.getLatestNews();
      if (noticias.length > 0) {
        const newsItem = await agroDataService.selectMostImportantNews(noticias);
        const newsUrl = agroDataService.getNewsUrl(newsItem);
        const imageResult = await agroImageService.generateNewsPostImage(newsItem);
        if (imageResult) {
          const copy = await agroImageService.generateNewsCopy(newsItem, newsUrl);
          const savedPost = postService.save({
            briefing: `[Auto] Noticia: ${newsItem.Titulo}`,
            contentType: 'news-post',
            aspectRatio: '1:1',
            content: copy,
            visuals: [imageResult.url],
            video: null,
            autoGenerated: true,
            agroData: {
              type: 'news-post',
              newsId: newsItem.Id,
              newsTitle: newsItem.Titulo,
              newsUrl,
              newsImageOriginal: agroDataService.getNewsImageUrl(newsItem)
            }
          });
          results.newsPost = { postId: savedPost.id, image: imageResult.url, newsUrl };
          botStateService.markNewsUsed(newsItem.Id);
        }
      }
    } catch (e) {
      console.error('[API] Error en noticia diaria automática:', e.message);
    }

    console.log(`\x1b[32m[API] Contenido agro diario completado: PriceStory=${results.priceStory ? 'OK' : 'FAIL'}, NewsPost=${results.newsPost ? 'OK' : 'FAIL'}\x1b[0m`);
    res.json({ success: true, results });
  } catch (e) {
    console.error('[API] Error en auto-daily agro:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/**
 * ============================================
 * ENDPOINTS DEL AUTO-PILOT
 * ============================================
 */

app.get('/api/config/providers', (req, res) => {
  const mediaProvider = (process.env.MEDIA_PROVIDER || 'poe').trim().toLowerCase();
  const imageProvider = (process.env.IMAGE_PROVIDER || mediaProvider).trim().toLowerCase();
  const videoProvider = (process.env.VIDEO_PROVIDER || mediaProvider).trim().toLowerCase();
  res.json({
    mediaProvider,
    imageProvider,
    videoProvider,
    textModel: process.env.GEMINI_TEXT_MODEL || 'gemini-3.8-flash'
  });
});

app.get('/api/memory', (req, res) => {
  const contentMemoryService = require('./services/contentMemoryService');
  res.json(contentMemoryService.getRecentMemory());
});

app.get('/api/bot/state', (req, res) => {
  const state = botStateService.getState();
  state.isInstagramConnected = !!(process.env.INSTAGRAM_ACCESS_TOKEN && process.env.INSTAGRAM_ACCOUNT_ID);
  state.isFacebookConnected = !!(process.env.FACEBOOK_PAGE_ID && process.env.FACEBOOK_PAGE_ACCESS_TOKEN);
  res.json(state);
});

app.post('/api/bot/toggle', (req, res) => {
  const state = botStateService.toggleAutoPilot();
  console.log(`\x1b[35m[API] Auto-Pilot ${state.isAutoPilotActive ? '🟢 ACTIVADO' : '🔴 DESACTIVADO'}\x1b[0m`);
  res.json(state);
});

app.post('/api/bot/email', (req, res) => {
  const { email } = req.body;
  botStateService.setAdminEmail(email);
  res.json({ success: true });
});

app.post('/api/bot/formats', (req, res) => {
  const { formats } = req.body;
  if (!Array.isArray(formats)) {
    return res.status(400).json({ error: 'formats debe ser un array' });
  }
  botStateService.setAllowedFormats(formats);
  res.json({ success: true, allowedFormats: formats });
});

app.get('/api/bot/planning-mode', (req, res) => {
  res.json({ success: true, mode: botStateService.getPlanningMode() });
});

app.post('/api/bot/planning-mode', (req, res) => {
  const { mode } = req.body;
  try {
    const updated = botStateService.setPlanningMode(mode);
    res.json({ success: true, mode: updated });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

let syncingMetrics = false;

app.post('/api/experiments/sync', async (req, res) => {
  if (syncingMetrics) {
    return res.status(409).json({ success: false, error: 'Ya hay una sincronización de métricas en curso. Espera a que termine.' });
  }
  syncingMetrics = true;
  try {
    const posts = postService.getAll();
    const publishedWithIG = posts.filter(p => p.publishedPlatformIds && p.publishedPlatformIds.instagram);
    let updatedCount = 0;

    for (const post of publishedWithIG) {
      try {
        const mediaId = post.publishedPlatformIds.instagram;
        const rawType = String(post.contentType || post.format || '').trim().toLowerCase();
    const mediaType = (rawType === 'reel' || rawType === 'video' || rawType === 'audio-reel' || post.video?.url) ? 'reel' : 'image';
    const result = await instagramPublisher.getMediaInsights(mediaId, { mediaType });
        if (result && result.success && result.metrics) {
          const metricsPayload = {
            ...result.metrics,
            origin: 'api',
            fetchedAt: new Date().toISOString()
          };
          postService.updateMetrics(post.id, metricsPayload);
          updatedCount++;
        }
      } catch (err) {
        console.warn(`[SyncMetrics] Error sincronizando post ${post.id}:`, err.message);
      }
    }

    const refreshedPosts = postService.getAll();
    const data = experimentService.analyzeExperiments(refreshedPosts);
    return res.json({ success: true, updatedCount, totalChecked: publishedWithIG.length, data });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  } finally {
    syncingMetrics = false;
  }
});

app.get('/api/bot/schedule', (req, res) => {
  res.json(botStateService.getSchedule());
});


app.post('/api/bot/force-plan-week', async (req, res) => {
  try {
    const result = await scheduler.forceWeeklyPlanning();
    res.json({ success: true, result, schedule: botStateService.getSchedule() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/bot/force-plan', async (req, res) => {
  try {
    await scheduler.forceMonthlyPlanning();
    res.json({ success: true, schedule: botStateService.getSchedule() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/bot/schedule/:day/:index?', (req, res) => {
  const day = parseInt(req.params.day);
  const index = req.params.index !== undefined ? parseInt(req.params.index) : 0;
  const updates = req.body;
  const schedule = botStateService.getSchedule();
  const dayEntries = schedule.filter(e => e.day === day);

  if (dayEntries.length === 0) {
    const newEntry = { day, status: 'planned', postId: null, ...updates };
    botStateService.addScheduleEntry(newEntry);
    return res.json({ success: true, entry: newEntry });
  }

  botStateService.updateScheduleEntry(day, index, updates);
  res.json({ success: true, entry: { ...dayEntries[index], ...updates } });
});

app.delete('/api/bot/schedule/:day/:index?', (req, res) => {
  const day = parseInt(req.params.day);
  const index = req.params.index !== undefined ? parseInt(req.params.index) : null;
  
  if (index !== null) {
    botStateService.removeScheduleEntryByIndex(day, index);
  } else {
    botStateService.removeScheduleEntry(day);
  }
  res.json({ success: true });
});

app.post('/api/bot/execute/:day/:index?', async (req, res) => {
  const day = parseInt(req.params.day);
  const index = req.params.index !== undefined ? parseInt(req.params.index) : 0;
  const schedule = botStateService.getSchedule();
  const dayEntries = schedule.filter(e => e.day === day);
  const entry = dayEntries[index];

  if (!entry) return res.status(404).json({ error: 'No hay entrada para ese día/índice' });
  if (entry.status !== 'planned') return res.status(400).json({ error: `El estado actual es '${entry.status}', debe ser 'planned'` });

  res.json({ success: true, message: `Generando contenido para el día ${day} (${entry.format})...` });

  // Delegar al scheduler que ya tiene la lógica de enrutamiento por tipo
  if (entry.format === 'price-story' || entry.format === 'news-post') {
    scheduler.executeAgroContent(day, entry, index).catch(e =>
      console.error(`[Manual] Error contenido agro día ${day}:`, e.message)
    );
  } else {
    scheduler.executeCreativeContent(day, entry, index).catch(e =>
      console.error(`[Manual] Error contenido creativo día ${day}:`, e.message)
    );
  }
});

app.all('/api/webhooks/approve/:postId', async (req, res) => {
  const { postId } = req.params;

  const post = postService.getAll().find(p => p.id === postId);
  if (!post) return res.send(renderWebhookPage('error', 'Post no encontrado.'));

  if (!post.approvalToken || req.query.token !== post.approvalToken) {
    return res.status(403).send(renderWebhookPage('error', 'Acceso no autorizado: Token de aprobación inválido o ausente.'));
  }

  // Si es un escaneo GET desde correo que acepta HTML (sin confirmación explícita), mostrar pantalla de revisión segura sin publicar
  const acceptsHtml = (req.headers.accept || '').includes('text/html');
  const isDirectApi = !acceptsHtml || req.query.confirm === 'true' || req.query.immediate === 'true';
  const isPostRequest = req.method === 'POST';

  if (!isPostRequest && !isDirectApi) {
    return res.send(renderReviewPage(post, req.query.token));
  }

  // Si se eligió aprobar para fecha programada diferida (sin publicar ahora)
  const approvalMode = req.body?.mode || req.query?.mode;
  if (approvalMode === 'scheduled') {
    postService.update(postId, { status: 'approved', approvedAt: new Date().toISOString() });
    botStateService.updateScheduleEntryByPostId(postId, { status: 'approved' });
    console.log(`\x1b[32m[Webhook] 📅 Post ${postId} APROBADO para publicación programada diferida.\x1b[0m`);
    return res.send(renderWebhookPage('approved', '¡Contenido aprobado exitosamente! Queda programado para publicarse en su fecha prevista.'));
  }

  console.log(`\x1b[32m[Webhook] ✅ Post ${postId} APROBADO por el administrador.\x1b[0m`);

  const publishedTo = post.publishedTo || {};
  const isAlreadyFullyPublished = Boolean(post.publishedAt || (publishedTo.instagram && publishedTo.facebook));

  // Anti-duplicado: ya publicado completamente
  if (isAlreadyFullyPublished) {
    return res.send(renderWebhookPage('approved', 'Este contenido ya estaba publicado. No se ha vuelto a publicar.'));
  }

  // Determinar plataformas pendientes (si ya se publicó una en intento previo, solo intentamos la restante)
  const defaultPlatforms = ['instagram', 'facebook'];
  const pending = defaultPlatforms.filter(p => !publishedTo[p]);

  if (pending.length === 0) {
    return res.send(renderWebhookPage('approved', 'Este contenido ya estaba publicado. No se ha vuelto a publicar.'));
  }

  // Candado en memoria ANTES de cualquier await (doble clic / prefetch email)
  if (activePublishLocks.has(postId)) {
    return res.send(renderWebhookPage('approved', 'Publicación ya en curso. No se duplicará.'));
  }
  activePublishLocks.add(postId);

  const claim = botStateService.tryClaimApprovalPublish(postId);
  if (!claim.claimed) {
    activePublishLocks.delete(postId);
    const msg = claim.status === 'published'
      ? 'Este contenido ya estaba publicado. No se ha vuelto a publicar.'
      : 'Publicación ya en curso o previamente aprobada. No se duplicará.';
    return res.send(renderWebhookPage('approved', msg));
  }

  const igCaption = post.content?.instagram?.copy
    ? `${post.content.instagram.copy}\n\n${post.content.instagram.hashtags || ''}`.trim()
    : '';
  const fbCaption = post.content?.facebook?.copy
    ? `${post.content.facebook.copy}\n\n${post.content.facebook.hashtags || ''}`.trim()
    : igCaption;
  const caption = igCaption || fbCaption || '';

  try {
    const job = publishingService.resolvePublishJob(post);
    if (!job) {
      botStateService.releaseApprovalPublishClaim(postId);
      return res.send(renderWebhookPage('error', 'No hay contenido visual/vídeo para publicar.'));
    }

    const publishOpts = {
      platforms: pending,
      ...(job.options || {})
    };

    const result = await publishingService.publishViaBridge(
      job.path,
      job.type,
      job.type === 'story' ? (job.extra || 'IMAGE') : caption,
      fbCaption,
      publishOpts
    );

    // Caso a: Fallo total (!result.success)
    if (!result.success) {
      botStateService.releaseApprovalPublishClaim(postId);
      const errMsg = result.error || 'Fallo al publicar en las redes seleccionadas.';
      return res.send(renderWebhookPage('error', `Error al publicar: ${errMsg}. Puedes reintentar el enlace.`));
    }

    // Persistir el resultado unificado
    const applied = applyPublishResult(post, result);

    // Caso b: Éxito parcial (alguna red falló o aún quedan redes pendientes por completar)
    if (result.partial || !applied.allCompleted) {
      botStateService.releaseApprovalPublishClaim(postId);
      const successfulNets = Object.keys(applied.nextPublishedTo).filter(k => applied.nextPublishedTo[k]).join(', ');
      const remainingNets = defaultPlatforms.filter(k => !applied.nextPublishedTo[k]).join(', ');
      return res.send(renderWebhookPage('error', `Publicado parcialmente en: ${successfulNets}. Pendiente: ${remainingNets}. Puedes volver a abrir el enlace para reintentar la red pendiente.`));
    }

    // Caso c: Éxito total
    botStateService.markApprovalPublished(postId);
    return res.send(renderWebhookPage('approved', '¡Contenido aprobado y publicado exitosamente en Instagram y Facebook!'));

  } catch (e) {
    console.error('[Webhook] Error publicando:', e.message);
    botStateService.releaseApprovalPublishClaim(postId);
    res.send(renderWebhookPage('error', `Error al publicar: ${e.message}. Puedes reintentar el enlace.`));
  } finally {
    activePublishLocks.delete(postId);
  }
});

app.get('/api/webhooks/reject/:postId', async (req, res) => {
  const { postId } = req.params;

  const post = postService.getAll().find(p => p.id === postId);
  if (!post) return res.send(renderWebhookPage('error', 'Post no encontrado.'));

  if (!post.approvalToken || req.query.token !== post.approvalToken) {
    return res.status(403).send(renderWebhookPage('error', 'Acceso no autorizado: Token de aprobación inválido o ausente.'));
  }

  console.log(`\x1b[31m[Webhook] ❌ Post ${postId} RECHAZADO. Regenerando...\x1b[0m`);

  const claimStatus = botStateService.getPublishClaimStatus(postId);
  const hasAnyPublishedNetwork = post.publishedTo && Object.values(post.publishedTo).some(Boolean);
  if (post.publishedAt || hasAnyPublishedNetwork || claimStatus === 'published' || claimStatus === 'publishing') {
    return res.send(renderWebhookPage('error', 'Este contenido ya se está publicando o ya fue publicado. No se puede rechazar.'));
  }

  const schedule = botStateService.getSchedule();
  const entry = schedule.find(e => e.postId === postId);
  if (entry) {
    botStateService.updateScheduleEntryByPostId(postId, { status: 'planned', postId: null });
  }
  botStateService.removePendingApproval(postId);

  res.send(renderWebhookPage('rejected', 'Contenido rechazado. El enjambre regenerará una nueva versión.'));
});

/**
 * Renderiza una pequeña página de confirmación tras el clic en el email.
 */

function renderReviewPage(post, token) {
  const igCopy = post.content?.instagram?.copy || post.content?.text || '';
  const visualUrl = (post.visuals && post.visuals[0]) || post.video?.url || '';
  const isVideo = Boolean(post.video);

  return `
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="utf-8">
      <title>Revisión Editorial - Helpmeagro</title>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <style>
        body { margin: 0; background: #0a0a0f; font-family: 'Segoe UI', Roboto, sans-serif; color: #f0f0f5; padding: 24px; display: flex; justify-content: center; }
        .container { max-width: 680px; width: 100%; background: #131320; border: 1px solid #2a2a40; border-radius: 16px; padding: 32px; box-shadow: 0 10px 40px rgba(0,0,0,0.5); }
        h1 { font-size: 24px; color: #00e676; margin-top: 0; }
        .meta-tag { display: inline-block; background: #1e1e36; color: #82b1ff; padding: 4px 10px; border-radius: 6px; font-size: 13px; font-weight: 600; margin-bottom: 16px; }
        .preview-box { background: #0a0a14; border: 1px solid #1f1f33; border-radius: 12px; padding: 18px; margin-bottom: 24px; }
        .preview-media { text-align: center; margin-bottom: 16px; }
        .preview-media img, .preview-media video { max-width: 100%; max-height: 400px; border-radius: 8px; border: 1px solid #2a2a40; }
        .copy-box { white-space: pre-wrap; font-size: 14px; line-height: 1.6; color: #ddd; background: #16162a; padding: 12px; border-radius: 8px; margin-top: 8px; }
        .actions { display: flex; gap: 12px; margin-top: 24px; flex-wrap: wrap; }
        button { cursor: pointer; border: none; font-size: 15px; font-weight: 600; padding: 14px 22px; border-radius: 10px; transition: all 0.2s ease; }
        .btn-publish { background: #00e676; color: #000; flex: 1; }
        .btn-publish:hover { background: #00c853; }
        .btn-schedule { background: #2979ff; color: #fff; flex: 1; }
        .btn-schedule:hover { background: #1565c0; }
        .btn-reject { background: #ff5252; color: #fff; padding: 14px 20px; text-decoration: none; border-radius: 10px; font-size: 15px; font-weight: 600; display: inline-block; text-align: center; }
        .btn-reject:hover { background: #d50000; }
      </style>
    </head>
    <body>
      <div class="container">
        <span class="meta-tag">${(post.contentType || 'Publicación').toUpperCase()}</span>
        <h1>Revisión de Contenido Programado</h1>
        <p style="color: #aaa; margin-top: -8px;">Comprueba el material antes de confirmar su publicación.</p>
        
        <div class="preview-box">
          <div class="preview-media">
            ${isVideo 
              ? `<video src="${visualUrl}" controls poster="${visualUrl}.thumb.jpg"></video>`
              : visualUrl ? `<img src="${visualUrl}" alt="Previsualización">` : '<p style="color: #666;">Sin imagen adjunta</p>'}
          </div>
          <strong>Texto para Instagram:</strong>
          <div class="copy-box">${igCopy || 'Sin texto'}</div>
        </div>

        <form method="POST" action="/api/webhooks/approve/${post.id}?token=${encodeURIComponent(token)}">
          <div class="actions">
            <button type="submit" name="mode" value="immediate" class="btn-publish">🚀 Aprobar y Publicar Ahora</button>
            <button type="submit" name="mode" value="scheduled" class="btn-schedule">📅 Aprobar para Fecha Programada</button>
            <a href="/api/webhooks/reject/${post.id}?token=${encodeURIComponent(token)}" class="btn-reject">❌ Rechazar</a>
          </div>
        </form>
      </div>
    </body>
    </html>
  `;
}

function renderWebhookPage(type, message) {
  const colors = { approved: '#00c853', rejected: '#ff1744', error: '#ff9100' };
  const icons = { approved: '✅', rejected: '🔄', error: '⚠️' };
  const safeMessage = String(message || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  return `
    <!DOCTYPE html><html><head><meta charset="utf-8">
    <style>body{margin:0;display:flex;justify-content:center;align-items:center;min-height:100vh;background:#0a0a0f;font-family:'Segoe UI',sans-serif;color:#fff;}
    .card{text-align:center;padding:60px;border-radius:20px;background:#12121f;border:1px solid ${colors[type]};box-shadow:0 0 40px ${colors[type]}33;}
    h1{font-size:60px;margin:0;}p{font-size:18px;color:#aaa;margin-top:15px;}</style>
    </head><body><div class="card"><h1>${icons[type]}</h1><p>${safeMessage}</p></div></body></html>
  `;
}

/**
 * Arranque del servidor
 */
let serverInstance = null;
if (require.main === module) {
  serverInstance = app.listen(PORT, () => {
    const publicUrl = (process.env.SERVER_URL || 'http://localhost:3001').trim();
    console.log(`\n\x1b[32m[Server] ✅ Corriendo en http://localhost:${PORT}\x1b[0m`);
    console.log(`\x1b[32m[Server] 🌐 URL Pública detectada: ${publicUrl}\x1b[0m`);
    console.log(`\x1b[32m[Server] 🔍 Grounding activo.\x1b[0m\n`);
    scheduler.start();
  });
}

/**
 * Coherencia horaria (Europe/Madrid):
 * Calcula componentes y representaciones de día, mes y año de negocio en "Europe/Madrid".
 * @param {Date|string|number} [date=new Date()]
 */
function getBusinessDateMadrid(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(d).reduce((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = part.value;
    return acc;
  }, {});

  const year = parseInt(parts.year, 10);
  const month = parseInt(parts.month, 10);
  const day = parseInt(parts.day, 10);
  const hour = parseInt(parts.hour, 10);
  const minute = parseInt(parts.minute, 10);
  const second = parseInt(parts.second, 10);
  const isoDateString = `${parts.year}-${parts.month}-${parts.day}`;
  const monthKey = `${parts.year}-${parts.month}`;

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    isoDateString,
    monthKey,
    formattedMadrid: d.toLocaleDateString('es-ES', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'Europe/Madrid'
    })
  };
}

module.exports = {
  app,
  applyPublishResult,
  activePublishLocks,
  renderWebhookPage,
  serverInstance,
  getBusinessDateMadrid,
  experimentService
};
