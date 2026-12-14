const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { z } = require('zod');
const crypto = require('crypto');

const defaultDeps = {
  postService: require('../services/postService'),
  botStateService: require('../services/botStateService'),
  scheduler: require('../automation/scheduler'),
  experimentService: require('../services/experimentService'),
  contentMemoryService: require('../services/contentMemoryService'),
  knowledgeService: require('../services/knowledgeService'),
  productContextService: require('../services/productContextService'),
  publishingService: require('../services/publishingService'),
  approvalGateway: require('../automation/approvalGateway'),
  orchestrator: require('../core/AgentOrchestrator'),
  agroDataService: require('../services/agroDataService'),
  agroImageService: require('../services/agroImageService')
};

const mcpJobs = new Map();
const MAX_STORED_JOBS = 50;

function pruneJobs() {
  if (mcpJobs.size <= MAX_STORED_JOBS) return;
  const keys = Array.from(mcpJobs.keys());
  while (mcpJobs.size > MAX_STORED_JOBS && keys.length > 0) {
    mcpJobs.delete(keys.shift());
  }
}

function getPublicBaseUrl() {
  const raw = (process.env.MCP_PUBLIC_URL || process.env.SERVER_URL || `http://localhost:${process.env.PORT || 3001}`).trim();
  return raw.replace(/\/+$/, '');
}

function toPublicMediaUrl(urlOrPath) {
  if (!urlOrPath || typeof urlOrPath !== 'string') return null;
  if (urlOrPath.includes('/output/')) {
    const pathname = urlOrPath.slice(urlOrPath.indexOf('/output/'));
    return `${getPublicBaseUrl()}${pathname}`;
  }
  return urlOrPath;
}

function summarizePost(p) {
  const visuals = Array.isArray(p.visuals) ? p.visuals.map(toPublicMediaUrl).filter(Boolean) : [];
  const videoUrl = p.video?.url ? toPublicMediaUrl(p.video.url) : null;
  const igCopy = p.content?.instagram?.copy || p.content?.text || '';
  return {
    id: p.id,
    timestamp: p.timestamp,
    contentType: p.contentType,
    aspectRatio: p.aspectRatio || null,
    status: p.status || (p.publishedTo?.instagram || p.publishedTo?.facebook ? 'published' : 'draft'),
    publishedTo: p.publishedTo || null,
    publishedPlatformIds: p.publishedPlatformIds || null,
    briefing: (p.briefing || '').slice(0, 180),
    copyPreview: igCopy.slice(0, 260),
    visuals,
    videoUrl,
    metrics: p.metrics || null,
    hypothesis: p.hypothesis || null,
    experimentMeta: p.experimentMeta || null
  };
}

function okJson(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
  };
}

function errJson(message, details = undefined) {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: message, ...(details ? { details } : {}) }, null, 2) }]
  };
}

function resolveMediaProviders() {
  const envMedia = (process.env.MEDIA_PROVIDER || '').trim().toLowerCase();
  const envImage = (process.env.IMAGE_PROVIDER || '').trim().toLowerCase();
  const envVideo = (process.env.VIDEO_PROVIDER || '').trim().toLowerCase();
  const imageProvider = (envMedia === 'google' || envImage === 'google')
    ? 'google'
    : (envMedia === 'poe' || envImage === 'poe' ? 'poe' : 'google');
  const videoProvider = (envMedia === 'google' || envVideo === 'google')
    ? 'google'
    : (envMedia === 'poe' || envVideo === 'poe' ? 'poe' : 'google');
  return { imageProvider, videoProvider };
}

function createMcpServer(injectedDeps = {}) {
  const deps = { ...defaultDeps, ...injectedDeps };
  const server = new McpServer({
    name: 'helpmeagro-content-creator',
    version: '1.0.0'
  });

  // =========================================================================
  // 1. LECTURA Y ANALÍTICA
  // =========================================================================
  server.tool(
    'get_metrics_summary',
    'Devuelve el análisis de rendimiento de Instagram (alcance, vistas, guardados, compartidos, retención de Reels, ranking Top/Bottom, desglose por formato y pilar, y directivas autónomas actuales).',
    {},
    async () => {
      const posts = deps.postService.getAll();
      const analysis = deps.experimentService.analyzeExperiments(posts);
      const directives = typeof deps.experimentService.buildAutonomousDirectives === 'function'
        ? deps.experimentService.buildAutonomousDirectives(posts)
        : null;
      return okJson({ analysis, autonomousDirectives: directives });
    }
  );

  server.tool(
    'get_growth_hypotheses',
    'Devuelve las hipótesis editoriales activas, validadas e invalidadas junto con el bloque de memoria estratégica que usa el planificador.',
    {},
    async () => {
      const posts = deps.postService.getAll();
      const hypotheses = posts
        .filter(p => p.hypothesis)
        .slice(0, 30)
        .map(p => ({
          postId: p.id,
          timestamp: p.timestamp,
          contentType: p.contentType,
          hypothesis: p.hypothesis,
          metrics: p.metrics || null
        }));
      const plannerMemory = typeof deps.contentMemoryService.formatMemoryForPlanner === 'function'
        ? deps.contentMemoryService.formatMemoryForPlanner()
        : '';
      return okJson({ totalWithHypothesis: hypotheses.length, hypotheses, plannerMemory });
    }
  );

  server.tool(
    'get_autopilot_status',
    'Consulta el estado del Auto-Pilot (activo/pausado, modo semanal/mensual, semana/mes actual, formatos permitidos, presupuesto editorial y resumen del calendario).',
    {},
    async () => {
      const state = deps.botStateService.getState();
      const schedule = Array.isArray(state.schedule) ? state.schedule : [];
      const byStatus = schedule.reduce((acc, item) => {
        const s = item.status || 'unknown';
        acc[s] = (acc[s] || 0) + 1;
        return acc;
      }, {});
      return okJson({
        isAutoPilotActive: Boolean(state.isAutoPilotActive),
        planningMode: deps.botStateService.getPlanningMode(),
        currentMonth: state.currentMonth || null,
        currentWeek: state.currentWeek || null,
        allowedFormats: deps.botStateService.getAllowedFormats(),
        editorialBudget: deps.botStateService.getEditorialBudget(),
        scheduleTotal: schedule.length,
        scheduleByStatus: byStatus
      });
    }
  );

  server.tool(
    'get_calendar',
    'Obtiene las entradas del calendario editorial actual. Se puede filtrar por día del mes o por estado (planned, published, failed, generating).',
    {
      day: z.number().int().min(1).max(31).optional().describe('Filtrar por día concreto del mes (1-31)'),
      status: z.string().optional().describe('Filtrar por estado: planned, published, failed, generating')
    },
    async ({ day, status }) => {
      let schedule = deps.botStateService.getSchedule() || [];
      if (day !== undefined) schedule = schedule.filter(e => e.day === day);
      if (status) schedule = schedule.filter(e => e.status === status);
      return okJson({ count: schedule.length, entries: schedule });
    }
  );

  server.tool(
    'list_posts',
    'Lista los posts más recientes generados o publicados en la app con su estado, copy resumido, URLs públicas de preview y métricas.',
    {
      limit: z.number().int().min(1).max(30).default(10).describe('Número máximo de posts a devolver (1-30, por defecto 10)'),
      contentType: z.string().optional().describe('Filtrar por tipo: single, carousel, video, price-story, news-post')
    },
    async ({ limit, contentType }) => {
      let posts = deps.postService.getAll();
      if (contentType) posts = posts.filter(p => p.contentType === contentType);
      const sliced = posts.slice(0, limit).map(summarizePost);
      return okJson({ total: posts.length, returned: sliced.length, posts: sliced });
    }
  );

  server.tool(
    'get_post_detail',
    'Devuelve el detalle completo de un post por su ID (copy completo de IG y FB, hashtags, URLs públicas de imagen/vídeo, métricas y snapshots).',
    {
      postId: z.string().min(1).describe('ID exacto del post')
    },
    async ({ postId }) => {
      const post = deps.postService.getAll().find(p => p.id === postId);
      if (!post) return errJson(`Post no encontrado: ${postId}`);
      return okJson({
        ...summarizePost(post),
        content: post.content || null,
        metricsSnapshots: post.metricsSnapshots || [],
        agroData: post.agroData || null
      });
    }
  );

  server.tool(
    'get_knowledge_hub',
    'Consulta las URLs, notas y activos visuales guardados en el Hub de Conocimiento de la marca.',
    {},
    async () => {
      return okJson(deps.knowledgeService.getKnowledge());
    }
  );

  server.tool(
    'get_product_context',
    'Devuelve el contexto de producto y metadatos de HelpMeAgro que se inyectan en todos los agentes de contenido.',
    {},
    async () => {
      return okJson(deps.productContextService.get());
    }
  );

  // =========================================================================
  // 2. PLANIFICACIÓN Y AUTO-PILOT
  // =========================================================================
  server.tool(
    'toggle_autopilot',
    'Activa o pausa el Auto-Pilot de publicaciones automáticas.',
    {
      active: z.boolean().describe('true para activar el Auto-Pilot, false para pausarlo')
    },
    async ({ active }) => {
      const current = deps.botStateService.isActive();
      if (current !== active) {
        deps.botStateService.toggleAutoPilot();
      }
      return okJson({ isAutoPilotActive: deps.botStateService.isActive() });
    }
  );

  server.tool(
    'set_planning_mode',
    'Cambia el modo de planificación automática del calendario entre semanal (con investigación Grounding) y mensual.',
    {
      mode: z.enum(['weekly', 'monthly']).describe('Modo de planificación: weekly o monthly')
    },
    async ({ mode }) => {
      deps.botStateService.setPlanningMode(mode);
      return okJson({ planningMode: deps.botStateService.getPlanningMode() });
    }
  );

  server.tool(
    'sync_instagram_metrics',
    'Fuerza la sincronización inmediata de métricas e insights reales desde Instagram Graph API y evalúa hipótesis activas.',
    {},
    async () => {
      const result = await deps.scheduler.syncPublishedMetrics();
      return okJson({ synced: true, result: result || null });
    }
  );

  server.tool(
    'regenerate_weekly_plan',
    'Lanza en segundo plano la regeneración del calendario semanal con investigación de tendencias en tiempo real y memoria de métricas. Devuelve un jobId para consultar el progreso con get_generation_status.',
    {},
    async () => {
      const jobId = `weekly_${crypto.randomBytes(6).toString('hex')}`;
      const job = {
        jobId,
        type: 'weekly_plan',
        status: 'running',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        result: null,
        error: null
      };
      mcpJobs.set(jobId, job);
      pruneJobs();

      (async () => {
        try {
          await deps.scheduler.runWeeklyPlanning({ force: true });
          const schedule = deps.botStateService.getSchedule();
          job.status = 'completed';
          job.finishedAt = new Date().toISOString();
          job.result = { entriesCount: schedule.length, schedule };
        } catch (err) {
          job.status = 'failed';
          job.finishedAt = new Date().toISOString();
          job.error = err.message;
        }
      })();

      return okJson({
        jobId,
        status: 'running',
        message: 'Regeneración del plan semanal iniciada en segundo plano. Consulta get_generation_status con este jobId en ~20-40 segundos.'
      });
    }
  );

  // =========================================================================
  // 3. GENERACIÓN DE CONTENIDO (ASÍNCRONA CON jobId)
  // =========================================================================
  server.tool(
    'generate_content',
    'Genera un nuevo contenido (single, carousel, video Reel, price-story o news-post) en segundo plano y lo guarda como borrador. Devuelve jobId inmediato; usa get_generation_status para obtener el postId, copy y URLs de vista previa. NO publica automáticamente en redes.',
    {
      format: z.enum(['single', 'carousel', 'video', 'price-story', 'news-post']).describe('Tipo de contenido a generar'),
      briefing: z.string().optional().describe('Briefing o tema del contenido (obligatorio para single, carousel y video)'),
      mediaType: z.enum(['image', 'video']).optional().describe('Medio visual: image (incluye Reel de imágenes animado en Remotion) o video (clips IA).'),
      aspectRatio: z.enum(['1:1', '4:5', '9:16']).optional().describe('Relación de aspecto (por defecto 9:16 en video/price-story y 1:1 en el resto)'),
      angle: z.string().optional().describe('Ángulo editorial opcional'),
      pillar: z.string().optional().describe('Pilar de contenido opcional')
    },
    async ({ format, briefing, mediaType, aspectRatio, angle, pillar }) => {
      if (!['price-story', 'news-post'].includes(format) && (!briefing || !briefing.trim())) {
        return errJson('El campo briefing es obligatorio para single, carousel y video.');
      }

      const resolvedMediaType = mediaType || (format === 'video' ? 'video' : 'image');
      const resolvedAspectRatio = aspectRatio || ((format === 'video' || format === 'price-story') ? '9:16' : '1:1');
      const jobId = `gen_${crypto.randomBytes(6).toString('hex')}`;
      const job = {
        jobId,
        type: 'generate_content',
        format,
        mediaType: resolvedMediaType,
        aspectRatio: resolvedAspectRatio,
        status: 'running',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        postId: null,
        result: null,
        error: null
      };
      mcpJobs.set(jobId, job);
      pruneJobs();

      (async () => {
        try {
          let savedPost = null;

          if (format === 'price-story') {
            const prices = await deps.agroDataService.getLatestPrices();
            if (!prices || prices.length === 0) throw new Error('No hay precios agrícolas disponibles hoy.');
            const imageResult = await deps.agroImageService.generatePriceCardImage(prices);
            if (!imageResult?.url) throw new Error(imageResult?.error || 'No se pudo generar la tarjeta de precios.');
            const fecha = new Date(prices[0].Fecha).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
            const priceList = prices.map(p => `${p.NombreProductoCompleto}: ${parseFloat(p.Precio).toFixed(2)} €/kg`).join('\n');
            const meta = deps.productContextService.getMetadata();
            const hashtags = meta.defaultHashtags || '#preciosmedios #mercado';
            savedPost = deps.postService.save({
              briefing: briefing || `[MCP] Precios medios del día ${fecha}`,
              contentType: 'price-story',
              aspectRatio: '9:16',
              content: {
                text: `Precios medios del día ${fecha}\n\n${priceList}`,
                instagram: { copy: `Precios medios del día ${fecha}\n\n${priceList}`, hashtags },
                facebook: { copy: `Precios medios del día ${fecha}\n\n${priceList}`, hashtags }
              },
              visuals: [imageResult.url],
              video: null,
              autoGenerated: false,
              agroData: { type: 'price-story', prices, date: prices[0].Fecha }
            });
          } else if (format === 'news-post') {
            const noticias = await deps.agroDataService.getLatestNews();
            if (!noticias || noticias.length === 0) throw new Error('No hay noticias agrícolas disponibles hoy.');
            const newsItem = await deps.agroDataService.selectMostImportantNews(noticias);
            const newsUrl = deps.agroDataService.getNewsUrl(newsItem);
            const imageResult = await deps.agroImageService.generateNewsPostImage(newsItem);
            if (!imageResult?.url) throw new Error(imageResult?.error || 'No se pudo generar la imagen de noticia.');
            const copy = await deps.agroImageService.generateNewsCopy(newsItem, newsUrl);
            savedPost = deps.postService.save({
              briefing: briefing || `[MCP] Noticia: ${newsItem.Titulo}`,
              contentType: 'news-post',
              aspectRatio: '1:1',
              content: copy,
              visuals: [imageResult.url],
              video: null,
              autoGenerated: false,
              agroData: { type: 'news-post', newsId: newsItem.Id, newsTitle: newsItem.Titulo, newsUrl }
            });
          } else {
            const brandContext = deps.knowledgeService.getAllAsText();
            const { imageProvider, videoProvider } = resolveMediaProviders();
            const result = await deps.orchestrator.runFullWorkflow(
              briefing.trim(),
              brandContext,
              format,
              resolvedMediaType,
              resolvedAspectRatio,
              [],
              'reference',
              'remotion',
              imageProvider,
              null,
              videoProvider,
              null,
              { angle: angle || null, pillar: pillar || null }
            );
            savedPost = deps.postService.save({
              briefing: briefing.trim(),
              contentType: format,
              aspectRatio: resolvedAspectRatio,
              content: result.content,
              visuals: Array.isArray(result.visuals) ? result.visuals.filter(v => typeof v === 'string' && v.trim()) : [],
              video: result.video || null,
              autoGenerated: false,
              experimentMeta: { ...(result.experimentMeta || {}), ...(angle ? { angle } : {}), ...(pillar ? { pillar } : {}) }
            });
          }

          job.status = 'completed';
          job.finishedAt = new Date().toISOString();
          job.postId = savedPost.id;
          job.result = summarizePost(savedPost);
        } catch (err) {
          job.status = 'failed';
          job.finishedAt = new Date().toISOString();
          job.error = err.message;
        }
      })();

      return okJson({
        jobId,
        status: 'running',
        format,
        mediaType: resolvedMediaType,
        message: 'Generación lanzada en segundo plano. Usa get_generation_status con este jobId para consultar el progreso y obtener el postId listo para revisar/publicar.'
      });
    }
  );

  server.tool(
    'get_generation_status',
    'Consulta el estado de un trabajo lanzado por generate_content o regenerate_weekly_plan.',
    {
      jobId: z.string().min(1).describe('ID del trabajo devuelto por generate_content o regenerate_weekly_plan')
    },
    async ({ jobId }) => {
      const job = mcpJobs.get(jobId);
      if (!job) return errJson(`Trabajo no encontrado: ${jobId}`);
      return okJson(job);
    }
  );

  // =========================================================================
  // 4. PUBLICACIÓN Y BORRADO (CON SALVAGUARDA confirm: true)
  // =========================================================================
  server.tool(
    'publish_post',
    'Publica un post ya generado en Instagram y/o Facebook y envía correo informativo. SALVAGUARDA OBLIGATORIA: si confirm es false o se omite, NO publica y devuelve una vista previa del copy, medios y redes para que el usuario confirme primero.',
    {
      postId: z.string().min(1).describe('ID del post a publicar'),
      platforms: z.array(z.enum(['instagram', 'facebook'])).optional().describe('Plataformas destino (por defecto instagram y facebook)'),
      confirm: z.boolean().default(false).describe('DEBE ser true únicamente después de que el usuario haya confirmado explícitamente la publicación')
    },
    async ({ postId, platforms, confirm }) => {
      const post = deps.postService.getAll().find(p => p.id === postId);
      if (!post) return errJson(`Post no encontrado: ${postId}`);

      const job = deps.publishingService.resolvePublishJob(post);
      if (!job) return errJson(`El post ${postId} no tiene medios publicables válidos.`);

      const targetPlatforms = (Array.isArray(platforms) && platforms.length > 0)
        ? platforms
        : ['instagram', 'facebook'];
      const alreadyPublished = post.publishedTo || {};
      const pendingPlatforms = targetPlatforms.filter(p => !alreadyPublished[p]);

      if (!confirm) {
        return okJson({
          requiresConfirmation: true,
          message: 'Confirmación requerida antes de publicar en redes sociales. Muestra este resumen al usuario y vuelve a llamar a publish_post con confirm=true solo si el usuario aprueba.',
          preview: {
            ...summarizePost(post),
            publishType: job.type,
            targetPlatforms,
            pendingPlatforms,
            alreadyPublished
          }
        });
      }

      if (pendingPlatforms.length === 0) {
        return okJson({
          published: true,
          alreadyPublished: true,
          postId: post.id,
          publishedTo: alreadyPublished,
          publishedPlatformIds: post.publishedPlatformIds || null
        });
      }

      const igCaption = post.content?.instagram?.copy
        ? `${post.content.instagram.copy}${post.content.instagram.hashtags ? `\n\n${post.content.instagram.hashtags}` : ''}`.trim()
        : (post.content?.text || '');
      const fbCaption = post.content?.facebook?.copy
        ? `${post.content.facebook.copy}${post.content.facebook.hashtags ? `\n\n${post.content.facebook.hashtags}` : ''}`.trim()
        : igCaption;
      const caption = igCaption || fbCaption || '';

      const result = await deps.publishingService.publishViaBridge(
        job.path,
        job.type,
        job.type === 'story' ? (job.extra || 'IMAGE') : caption,
        fbCaption,
        { platforms: pendingPlatforms, ...(job.options || {}) }
      );

      const now = new Date().toISOString();
      const nextPublishedTo = { ...alreadyPublished };
      const nextPlatformIds = { ...(post.publishedPlatformIds || {}) };
      let anySucceeded = false;

      for (const p of pendingPlatforms) {
        if (result?.[p]?.success) {
          nextPublishedTo[p] = now;
          if (result[p].postId) nextPlatformIds[p] = result[p].postId;
          anySucceeded = true;
        }
      }

      const allCompleted = Boolean(nextPublishedTo.instagram && nextPublishedTo.facebook);
      const updates = {};
      if (anySucceeded) {
        updates.publishedTo = nextPublishedTo;
        updates.publishedPlatformIds = nextPlatformIds;
        if (!post.publishedAt) updates.publishedAt = now;
      }
      updates.status = allCompleted ? 'published' : (anySucceeded ? 'partial' : 'failed');

      const updatedPost = deps.postService.update(post.id, updates) || { ...post, ...updates };

      if (anySucceeded) {
        try {
          await deps.approvalGateway.sendPublishedNotificationEmail(
            updatedPost,
            { day: new Date().getDate(), format: post.contentType },
            result
          );
        } catch (mailErr) {
          console.warn('[MCP] Post publicado, pero falló envío de correo informativo:', mailErr.message);
        }
      }

      return okJson({
        published: anySucceeded,
        status: updates.status,
        postId: post.id,
        publishedTo: nextPublishedTo,
        publishedPlatformIds: nextPlatformIds,
        rawResult: result
      });
    }
  );

  server.tool(
    'delete_post',
    'Elimina un post y sus archivos asociados del archivo local. SALVAGUARDA OBLIGATORIA: requiere confirm=true tras confirmación explícita del usuario.',
    {
      postId: z.string().min(1).describe('ID del post a eliminar'),
      confirm: z.boolean().default(false).describe('DEBE ser true tras confirmación explícita del usuario')
    },
    async ({ postId, confirm }) => {
      const post = deps.postService.getAll().find(p => p.id === postId);
      if (!post) return errJson(`Post no encontrado: ${postId}`);

      if (!confirm) {
        return okJson({
          requiresConfirmation: true,
          message: 'Confirmación requerida antes de eliminar este post. Pide confirmación al usuario y vuelve a llamar con confirm=true.',
          preview: summarizePost(post)
        });
      }

      deps.postService.delete(postId);
      return okJson({ deleted: true, postId });
    }
  );

  // =========================================================================
  // 5. HUB DE CONOCIMIENTO Y CONTEXTO DE PRODUCTO
  // =========================================================================
  server.tool(
    'add_knowledge_note',
    'Añade una nota o referencia web al Hub de Conocimiento persistente de la marca.',
    {
      title: z.string().min(1).describe('Título breve de la nota o referencia'),
      summary: z.string().min(1).describe('Contenido o resumen clave a recordar por los agentes'),
      url: z.string().optional().describe('URL opcional de referencia')
    },
    async ({ title, summary, url }) => {
      const added = deps.knowledgeService.addUrl({
        title: title.trim(),
        summary: summary.trim(),
        url: (url || 'mcp://note').trim()
      });
      return okJson({ added: true, item: added });
    }
  );

  server.tool(
    'update_product_context',
    'Actualiza el texto descriptivo y/o metadatos del contexto de producto de HelpMeAgro.',
    {
      context: z.string().optional().describe('Texto completo actualizado del contexto del producto'),
      metadata: z.object({
        productName: z.string().optional(),
        industry: z.string().optional(),
        website: z.string().optional(),
        defaultHashtags: z.string().optional(),
        tone: z.string().optional(),
        targetAudience: z.string().optional(),
        keyBenefits: z.string().optional(),
        location: z.string().optional()
      }).optional().describe('Metadatos parciales a actualizar')
    },
    async ({ context, metadata }) => {
      if (context === undefined && !metadata) {
        return errJson('Debes proporcionar al menos context o metadata para actualizar.');
      }
      let updated;
      if (context !== undefined && metadata) {
        updated = deps.productContextService.saveAll(context, metadata);
      } else if (context !== undefined) {
        updated = deps.productContextService.saveContext(context);
      } else {
        updated = deps.productContextService.saveMetadata(metadata);
      }
      return okJson({ updated: true, productContext: updated });
    }
  );

  return server;
}

module.exports = {
  createMcpServer,
  mcpJobs,
  toPublicMediaUrl
};
