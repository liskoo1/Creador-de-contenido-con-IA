const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const instagramRoutes = require('../routes/instagram');
const orchestrator = require('../core/AgentOrchestrator');
const knowledgeService = require('../services/knowledgeService');
const productContextService = require('../services/productContextService');
const postService = require('../services/postService');
const contentMemoryService = require('../services/contentMemoryService');
const { app } = require('../server');

// Despacho en memoria sobre Express Router sin abrir sockets ni cargar .env.
function dispatch(router, method, url, body) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, data }); }
    };
    router.handle({ method, url, body, headers: {} }, res, error => reject(error || new Error('Route not found')));
  });
}

describe('API de Crecimiento Instagram (/api/instagram)', () => {
  test('POST /hook-variants: validación 400, éxito 200 con hooks.json, error 502 y concurrencia 409', async () => {
    let calls = 0;
    let lastPrompt = '';
    const sampleJson = JSON.stringify({
      variants: [
        {
          hookFormulaId: '5',
          hookText: 'Antes tardaba 3 horas en revisar albaranes. Ahora 2 minutos.',
          angle: 'Ahorro de tiempo real en campaña',
          hypothesis: 'La fórmula Time Collapse debería mejorar la retención inicial en los primeros 3 segundos.'
        },
        {
          hookFormulaId: '1',
          hookText: 'Un fallo en el albarán me costó 1.200 € en una semana.',
          angle: 'Control de pérdidas en invernadero',
          hypothesis: 'La confesión de coste busca aumentar guardados y compartidos entre agricultores.'
        }
      ]
    });

    const router = instagramRoutes({
      getProductContext: () => 'HelpMeAgro: gestión agrícola en Almería.',
      generateText: async (prompt) => {
        calls++;
        lastPrompt = prompt;
        if (calls === 1) throw new Error('SECRET_UPSTREAM_FAILURE');
        return sampleJson;
      }
    });

    // Validación 400
    for (const invalid of [
      {},
      { briefing: '   ' },
      { briefing: 'x'.repeat(20001) },
      { briefing: 'Ok', count: 1 },
      { briefing: 'Ok', count: 4 },
      { briefing: 'Ok', count: 2.5 },
      { briefing: 'Ok', count: '2' },
      { briefing: 'Ok', contentType: 123 }
    ]) {
      const res = await dispatch(router, 'POST', '/hook-variants', invalid);
      assert.equal(res.status, 400);
    }
    assert.equal(calls, 0);

    // Error 502 sin filtrar detalles internos
    const failed = await dispatch(router, 'POST', '/hook-variants', {
      briefing: 'Control de albaranes desde el móvil',
      contentType: 'reel',
      count: 2
    });
    assert.equal(failed.status, 502);
    assert.doesNotMatch(failed.data.error, /SECRET_UPSTREAM_FAILURE/);

    // Éxito 200
    const ok = await dispatch(router, 'POST', '/hook-variants', {
      briefing: 'Control de albaranes desde el móvil',
      contentType: 'reel',
      count: 2
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.success, true);
    assert.equal(ok.data.variants.length, 2);
    assert.equal(ok.data.variants[0].hookFormulaId, '5');
    assert.ok(ok.data.variants[0].hookText.length > 0);
    assert.ok(ok.data.variants[0].angle.length > 0);
    assert.ok(ok.data.variants[0].hypothesis.length > 0);
    assert.equal(ok.data.raw, sampleJson);
    assert.match(lastPrompt, /CATÁLOGO DE FÓRMULAS/);

    // Concurrencia 409
    let release;
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const busyRouter = instagramRoutes({
      getProductContext: () => 'HelpMeAgro',
      generateText: () => {
        entered();
        return new Promise(resolve => { release = resolve; });
      }
    });
    const pending = dispatch(busyRouter, 'POST', '/hook-variants', { briefing: 'Tema A', count: 2 });
    await started;
    const conflict = await dispatch(busyRouter, 'POST', '/hook-variants', { briefing: 'Tema B', count: 2 });
    assert.equal(conflict.status, 409);
    release(sampleJson);
    assert.equal((await pending).status, 200);
  });

  test('POST /repurpose: validación 400, éxito 200 con ig-repurpose, error 502 y concurrencia 409', async () => {
    let calls = 0;
    let lastPrompt = '';
    const router = instagramRoutes({
      getProductContext: () => 'HelpMeAgro',
      generateText: async (prompt) => {
        calls++;
        lastPrompt = prompt;
        if (calls === 1) throw new Error('INTERNAL_REPURPOSE_ERR');
        return 'Borrador multi-formato listo.';
      }
    });

    for (const invalid of [
      {},
      { sourceText: '' },
      { sourceText: 'Noticia', sourceType: 99 },
      { sourceText: 'Noticia', targetFormats: [] },
      { sourceText: 'Noticia', targetFormats: ['tiktok'] }
    ]) {
      assert.equal((await dispatch(router, 'POST', '/repurpose', invalid)).status, 400);
    }
    assert.equal(calls, 0);

    const failed = await dispatch(router, 'POST', '/repurpose', {
      sourceText: 'Subida del pimiento california en alhóndigas de Almería.',
      sourceType: 'pizarra',
      targetFormats: ['carousel', 'reel', 'story']
    });
    assert.equal(failed.status, 502);
    assert.doesNotMatch(failed.data.error, /INTERNAL_REPURPOSE_ERR/);

    const ok = await dispatch(router, 'POST', '/repurpose', {
      sourceText: 'Subida del pimiento california en alhóndigas de Almería.',
      sourceType: 'pizarra',
      targetFormats: ['carousel', 'reel', 'story']
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.success, true);
    assert.equal(ok.data.skill, 'ig-repurpose');
    assert.equal(ok.data.draft, 'Borrador multi-formato listo.');
    assert.match(lastPrompt, /REFERENCIA ig-repurpose/);
    assert.match(lastPrompt, /6 a 7 slides/);
    assert.match(lastPrompt, /20 a 25 segundos/);

    let release;
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const busyRouter = instagramRoutes({
      getProductContext: () => '',
      generateText: () => {
        entered();
        return new Promise(resolve => { release = resolve; });
      }
    });
    const pending = dispatch(busyRouter, 'POST', '/repurpose', { sourceText: 'Texto fuente' });
    await started;
    assert.equal((await dispatch(busyRouter, 'POST', '/repurpose', { sourceText: 'Otro texto' })).status, 409);
    release('OK');
    assert.equal((await pending).status, 200);
  });

  test('POST /profile-audit: validación 400, éxito 200 con ig-profile + rubric.json, error 502 y concurrencia 409', async () => {
    let calls = 0;
    let lastPrompt = '';
    const router = instagramRoutes({
      getProductContext: () => 'HelpMeAgro: software agrícola.',
      generateText: async (prompt) => {
        calls++;
        lastPrompt = prompt;
        if (calls === 1) throw new Error('INTERNAL_PROFILE_ERR');
        return 'Auditoría de perfil HelpMeAgro.';
      }
    });

    for (const invalid of [
      {},
      { displayName: '   ', bio: '' },
      { displayName: 123 },
      { bio: 'Bio', pinnedPosts: 123 },
      { bio: 'Bio', highlights: [1, 2] }
    ]) {
      assert.equal((await dispatch(router, 'POST', '/profile-audit', invalid)).status, 400);
    }
    assert.equal(calls, 0);

    const payload = {
      displayName: 'HelpMeAgro | Gestión Agrícola Almería',
      bio: 'Controla precios de alhóndigas y albaranes desde tu móvil.',
      pinnedPosts: ['Guía de precios', 'Demo albarán'],
      highlights: ['Precios', 'App', 'Clientes']
    };

    const failed = await dispatch(router, 'POST', '/profile-audit', payload);
    assert.equal(failed.status, 502);
    assert.doesNotMatch(failed.data.error, /INTERNAL_PROFILE_ERR/);

    const ok = await dispatch(router, 'POST', '/profile-audit', payload);
    assert.equal(ok.status, 200);
    assert.equal(ok.data.success, true);
    assert.equal(ok.data.skill, 'ig-profile');
    assert.equal(ok.data.draft, 'Auditoría de perfil HelpMeAgro.');
    assert.match(lastPrompt, /REFERENCIA ig-profile/);
    assert.match(lastPrompt, /RÚBRICA EDITORIAL/);

    let release;
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const busyRouter = instagramRoutes({
      getProductContext: () => '',
      generateText: () => {
        entered();
        return new Promise(resolve => { release = resolve; });
      }
    });
    const pending = dispatch(busyRouter, 'POST', '/profile-audit', payload);
    await started;
    assert.equal((await dispatch(busyRouter, 'POST', '/profile-audit', payload)).status, 409);
    release('OK');
    assert.equal((await pending).status, 200);
  });

  test('POST /engage-draft: validación 400, éxito 200 en comment/reply/dm con draftOnly: true, error 502 y 409', async () => {
    let failNext = false;
    let lastPrompt = '';
    const router = instagramRoutes({
      getProductContext: () => 'HelpMeAgro',
      generateText: async (prompt) => {
        lastPrompt = prompt;
        if (failNext) {
          failNext = false;
          throw new Error('INTERNAL_ENGAGE_ERR');
        }
        return 'Respuesta supervisada propuesta.';
      }
    });

    for (const invalid of [
      {},
      { mode: 'auto-send', incomingText: 'Hola' },
      { mode: 'comment', incomingText: '   ' },
      { mode: 'dm', incomingText: 'Hola', context: 42 }
    ]) {
      assert.equal((await dispatch(router, 'POST', '/engage-draft', invalid)).status, 400);
    }

    failNext = true;
    const failed = await dispatch(router, 'POST', '/engage-draft', {
      mode: 'reply',
      incomingText: '¿Sirve para invernaderos de tomate?'
    });
    assert.equal(failed.status, 502);
    assert.doesNotMatch(failed.data.error, /INTERNAL_ENGAGE_ERR/);

    for (const [mode, expectedSkill] of [['comment', 'ig-comment'], ['reply', 'ig-reply'], ['dm', 'ig-dm']]) {
      const ok = await dispatch(router, 'POST', '/engage-draft', {
        mode,
        incomingText: '¿Cómo funciona la app con los albaranes?',
        context: 'Post sobre gestión de cuadrillas'
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.data.success, true);
      assert.equal(ok.data.skill, expectedSkill);
      assert.equal(ok.data.draftOnly, true);
      assert.equal(ok.data.draft, 'Respuesta supervisada propuesta.');
      assert.match(lastPrompt, new RegExp(`REFERENCIA ${expectedSkill}`));
    }

    let release;
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const busyRouter = instagramRoutes({
      getProductContext: () => '',
      generateText: () => {
        entered();
        return new Promise(resolve => { release = resolve; });
      }
    });
    const pending = dispatch(busyRouter, 'POST', '/engage-draft', { mode: 'dm', incomingText: 'Info' });
    await started;
    assert.equal((await dispatch(busyRouter, 'POST', '/engage-draft', { mode: 'dm', incomingText: 'Info 2' })).status, 409);
    release('OK');
    assert.equal((await pending).status, 200);
  });
});

describe('AgentOrchestrator: propagación de instagramSkill y experimentMeta', () => {
  test('propaga instagramSkill a writer y reviewer y devuelve experimentMeta enriquecido desde strategist', async () => {
    const originals = {
      strategist: orchestrator.agents.strategist.execute,
      writer: orchestrator.agents.writer.execute,
      reviewer: orchestrator.agents.reviewer.execute,
      photoOptimizer: orchestrator.agents.photoOptimizer.execute,
      designer: orchestrator.agents.designer.execute,
      getAllAsText: knowledgeService.getAllAsText,
      getImageAssets: knowledgeService.getImageAssets,
      getMetadata: productContextService.getMetadata,
      getAsPromptSection: productContextService.getAsPromptSection
    };

    const seenWriterContexts = [];
    const seenReviewerContexts = [];

    try {
      knowledgeService.getAllAsText = () => 'Marca HelpMeAgro';
      knowledgeService.getImageAssets = () => [];
      productContextService.getMetadata = () => ({ productName: 'HelpMeAgro', industry: 'Agrotech' });
      productContextService.getAsPromptSection = () => 'HelpMeAgro contexto';

      orchestrator.agents.strategist.execute = async () => ({
        angle: 'Ahorro de tiempo en cuaderno de campo',
        hook: 'Deja de perder 2 horas cada viernes con los albaranes.',
        cta: 'Guarda este post para tu próxima campaña',
        audience_insight: 'Los agricultores revisan papeles al final de la jornada',
        avoid: ['clichés genéricos']
      });

      orchestrator.agents.writer.execute = async (_input, context) => {
        seenWriterContexts.push(context);
        return { instagram: { copy: 'Copy de prueba.', hashtags: '#Almería' } };
      };

      orchestrator.agents.reviewer.execute = async (_input, context) => {
        seenReviewerContexts.push(context);
        return { approved: true, score: 9, feedback: 'OK' };
      };

      orchestrator.agents.photoOptimizer.execute = async () => ({
        text: 'A detailed English photograph of a modern Almeria greenhouse with natural morning light.'
      });

      orchestrator.agents.designer.execute = async () => ({
        success: true,
        url: '/output/mock_single.png'
      });

      const result = await orchestrator.runFullWorkflow(
        'Cómo llevar al día los albaranes',
        'HelpMeAgro',
        'single',
        'image',
        '4:5',
        [],
        'reference',
        'remotion',
        'google',
        null,
        null,
        'ig-caption',
        {
          pillar: 'productividad',
          hookFormulaId: '5',
          variantGroup: 'exp-01',
          variantLabel: 'A'
        }
      );

      assert.equal(seenWriterContexts.length, 1);
      assert.equal(seenWriterContexts[0].instagramSkill, 'ig-caption');
      assert.equal(seenReviewerContexts.length, 1);
      assert.equal(seenReviewerContexts[0].instagramSkill, 'ig-caption');

      assert.ok(result.experimentMeta);
      assert.equal(result.experimentMeta.instagramSkill, 'ig-caption');
      assert.equal(result.experimentMeta.pillar, 'productividad');
      assert.equal(result.experimentMeta.hookFormulaId, '5');
      assert.equal(result.experimentMeta.variantGroup, 'exp-01');
      assert.equal(result.experimentMeta.variantLabel, 'A');
      assert.equal(result.experimentMeta.angle, 'Ahorro de tiempo en cuaderno de campo');
      assert.equal(result.experimentMeta.hookText, 'Deja de perder 2 horas cada viernes con los albaranes.');
      assert.equal(result.experimentMeta.ctaType, 'Guarda este post para tu próxima campaña');
      assert.equal(result.experimentMeta.audienceInsight, 'Los agricultores revisan papeles al final de la jornada');
    } finally {
      orchestrator.agents.strategist.execute = originals.strategist;
      orchestrator.agents.writer.execute = originals.writer;
      orchestrator.agents.reviewer.execute = originals.reviewer;
      orchestrator.agents.photoOptimizer.execute = originals.photoOptimizer;
      orchestrator.agents.designer.execute = originals.designer;
      knowledgeService.getAllAsText = originals.getAllAsText;
      knowledgeService.getImageAssets = originals.getImageAssets;
      productContextService.getMetadata = originals.getMetadata;
      productContextService.getAsPromptSection = originals.getAsPromptSection;
    }
  });
});

describe('Server API: /api/experiments/audit y métricas modernas', () => {
  let server;
  let baseUrl;
  let origGetAll;
  let origUpdateMetrics;
  let origGetRecentMemory;
  let posts;

  beforeEach(async () => {
    posts = [
      {
        id: 'p1',
        contentType: 'carousel',
        briefing: 'Guía de albaranes',
        timestamp: Date.now() - 10000,
        metrics: { reach: 400, saved: 28, views: 520, shares: 11 }
      },
      {
        id: 'p2',
        contentType: 'video',
        briefing: 'Reel precios pimiento',
        timestamp: Date.now() - 5000
      }
    ];

    origGetAll = postService.getAll;
    origUpdateMetrics = postService.updateMetrics;
    origGetRecentMemory = contentMemoryService.getRecentMemory;

    postService.getAll = () => posts;
    postService.updateMetrics = (id, metricsData) => {
      const p = posts.find(x => x.id === id);
      if (!p) return null;
      p.metrics = { ...(p.metrics || {}), ...metricsData };
      return p;
    };

    server = app.listen(0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    postService.getAll = origGetAll;
    postService.updateMetrics = origUpdateMetrics;
    contentMemoryService.getRecentMemory = origGetRecentMemory;
    if (server) await new Promise(resolve => server.close(resolve));
  });

  test('GET /api/experiments/audit devuelve análisis de experimentos + memoria reciente (20)', async () => {
    let requestedLimit = null;
    contentMemoryService.getRecentMemory = (limit) => {
      requestedLimit = limit;
      return { totalHistoricalPosts: 2, recentCoveredTopics: [{ id: 'p2', topic: 'Reel precios pimiento' }] };
    };

    const res = await fetch(`${baseUrl}/api/experiments/audit`);
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.success, true);
    assert.equal(requestedLimit, 20);
    assert.ok(body.summary);
    assert.equal(body.summary.totalPosts, 2);
    assert.equal(body.summary.measuredPosts, 1);
    assert.ok(body.byFormat);
    assert.ok(Array.isArray(body.posts));
    assert.deepEqual(body.memory, {
      totalHistoricalPosts: 2,
      recentCoveredTopics: [{ id: 'p2', topic: 'Reel precios pimiento' }]
    });
  });

  test('POST /api/posts/:id/metrics/import acepta métricas modernas opcionales y rechaza valores inválidos', async () => {
    const resOk = await fetch(`${baseUrl}/api/posts/p2/metrics/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        views: 1200,
        shares: 15,
        likes: 64,
        comments: 9,
        follows: 4,
        avg_watch_time: 14.5,
        total_watch_time: 17400,
        skip_rate: 32.4
      })
    });
    assert.equal(resOk.status, 200);
    const okBody = await resOk.json();
    assert.equal(okBody.success, true);
    assert.equal(okBody.metrics.views, 1200);
    assert.equal(okBody.metrics.shares, 15);
    assert.equal(okBody.metrics.follows, 4);
    assert.equal(okBody.metrics.avg_watch_time, 14.5);
    assert.equal(okBody.metrics.total_watch_time, 17400);
    assert.equal(okBody.metrics.skip_rate, 32.4);

    // String vacío o negativo deben rechazarse con 400
    const resEmpty = await fetch(`${baseUrl}/api/posts/p2/metrics/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ views: '' })
    });
    assert.equal(resEmpty.status, 400);

    const resNeg = await fetch(`${baseUrl}/api/posts/p2/metrics/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skip_rate: -1 })
    });
    assert.equal(resNeg.status, 400);

    // Clave arbitraria no incluida en allowlist debe rechazarse con 400
    const resUnknown = await fetch(`${baseUrl}/api/posts/p2/metrics/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arbitraryKey: 10 })
    });
    assert.equal(resUnknown.status, 400);
  });

  test('POST /api/instagram/engage-draft rechaza claves de Object.prototype (ej. constructor) con 400', async () => {
    const res = await fetch(`${baseUrl}/api/instagram/engage-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'constructor', incomingText: 'Hola' })
    });
    assert.equal(res.status, 400);
  });

  test('instagramSkillsService.forAgent inyecta la skill explícita solicitada (ej. ig-story)', async () => {
    const instagramSkillsService = require('../services/instagramSkillsService');
    const guidance = await instagramSkillsService.forAgent('content-writer', 'single', 'ig-story');
    assert.ok(guidance.includes('REFERENCIA ig-story'), 'Debe incluir la referencia real de ig-story');
    const ignored = await instagramSkillsService.forAgent('content-writer', 'single', 'auto');
    assert.ok(!ignored.includes('REFERENCIA auto'), 'No debe inyectar centinela auto');
  });

  test('Reel de imágenes (format=video, mediaType=image) anima imágenes en Remotion sin llamar a la IA de vídeo', async () => {
    const orchestrator = require('../core/AgentOrchestrator');
    const videoService = require('../services/videoService');
    const bgmService = require('../services/bgmService');

    const origAgents = {
      strategist: orchestrator.agents.strategist.execute,
      writer: orchestrator.agents.writer.execute,
      reviewer: orchestrator.agents.reviewer.execute,
      photoOptimizer: orchestrator.agents.photoOptimizer.execute,
      remotionAgent: orchestrator.agents.remotionAgent.execute,
      designer: orchestrator.agents.designer.execute,
      editor: orchestrator.agents.editor.execute
    };
    const origRender = videoService.renderSwarmReel;
    const origPickMood = bgmService.pickMoodFromScenes;
    const origEnsureTrack = bgmService.ensureTrack;
    const origCleanup = orchestrator._cleanupFiles;

    let videoAiCalls = 0;
    let designerCalls = 0;
    let renderedScenes = null;

    try {
      orchestrator.agents.strategist.execute = async () => ({ angle: 'Plagas', hook: 'Prevén hongos', cta: 'Guarda' });
      orchestrator.agents.writer.execute = async () => ({ instagram: { copy: 'Copy IG', hashtags: '#Almeria' } });
      orchestrator.agents.reviewer.execute = async () => ({ approved: true, score: 9 });
      orchestrator.agents.photoOptimizer.execute = async () => ({ text: 'Greenhouse tomato rows' });
      orchestrator.agents.remotionAgent.execute = async () => ({
        characterProfile: 'Agronomist in greenhouse',
        mood: 'calm',
        visualDirective: { colorPalette: 'green' },
        scenes: [
          { promptVisual: 'Greenhouse scene 1', spokenDialog: 'Mira cómo prevenir Botrytis', title: 'BOTRYTIS', subtitle: 'Paso 1' },
          { promptVisual: 'Greenhouse scene 2', spokenDialog: null, title: 'CLIMA', subtitle: 'Paso 2' }
        ]
      });
      orchestrator.agents.designer.execute = async () => {
        designerCalls++;
        return { url: `/output/img_${designerCalls}.png` };
      };
      orchestrator.agents.editor.execute = async () => {
        videoAiCalls++;
        throw new Error('NO debe llamarse a la IA de vídeo cuando mediaType=image');
      };
      bgmService.pickMoodFromScenes = () => 'calm';
      bgmService.ensureTrack = async () => ({ absolutePath: null });
      orchestrator._cleanupFiles = () => {};
      videoService.renderSwarmReel = async (scenes) => {
        renderedScenes = scenes;
        return { url: '/output/swarm_img_reel.mp4', thumbnail: '/output/thumb.jpg' };
      };

      const res = await orchestrator.runFullWorkflow(
        'Reel de imágenes sobre trips y Botrytis',
        '',
        'video',
        'image',
        '9:16',
        [],
        'reference',
        'remotion',
        'poe',
        null,
        'poe'
      );

      assert.equal(videoAiCalls, 0, 'Cero llamadas a la IA de vídeo');
      assert.equal(designerCalls, 2, 'Debe generar 2 imágenes estáticas con el diseñador');
      assert.equal(res.video.url, '/output/swarm_img_reel.mp4');
      assert.equal(renderedScenes.length, 2);
      assert.ok(renderedScenes.every(s => s.url.endsWith('.png') && s.hasNativeAudio === false && s.role === 'broll'));
    } finally {
      orchestrator.agents.strategist.execute = origAgents.strategist;
      orchestrator.agents.writer.execute = origAgents.writer;
      orchestrator.agents.reviewer.execute = origAgents.reviewer;
      orchestrator.agents.photoOptimizer.execute = origAgents.photoOptimizer;
      orchestrator.agents.remotionAgent.execute = origAgents.remotionAgent;
      orchestrator.agents.designer.execute = origAgents.designer;
      orchestrator.agents.editor.execute = origAgents.editor;
      videoService.renderSwarmReel = origRender;
      bgmService.pickMoodFromScenes = origPickMood;
      bgmService.ensureTrack = origEnsureTrack;
      orchestrator._cleanupFiles = origCleanup;
    }
  });
});
