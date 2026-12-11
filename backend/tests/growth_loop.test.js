const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const instagramPublisher = require('../automation/instagramPublisher');
const postService = require('../services/postService');
const { PostService } = postService;
const experimentService = require('../services/experimentService');
const contentMemoryService = require('../services/contentMemoryService');
const { ContentMemoryService } = contentMemoryService;
const agroDataService = require('../services/agroDataService');
const agroImageService = require('../services/agroImageService');
const scheduler = require('../automation/scheduler');
const botStateService = require('../services/botStateService');
const publishingService = require('../services/publishingService');

describe('GROWTH-LOOP: Bucle de Insights, Experimentos, Memoria, Precios con Delta y Cron', () => {

  // =========================================================================
  // 1. instagramPublisher.getMediaInsights (views, shares, Reels fallback)
  // =========================================================================
  describe('1. instagramPublisher.getMediaInsights(mediaId, { mediaType })', () => {
    let originalToken;
    let originalFetch;

    beforeEach(() => {
      originalToken = process.env.INSTAGRAM_ACCESS_TOKEN;
      originalFetch = global.fetch;
    });

    afterEach(() => {
      if (originalToken === undefined) delete process.env.INSTAGRAM_ACCESS_TOKEN;
      else process.env.INSTAGRAM_ACCESS_TOKEN = originalToken;
      global.fetch = originalFetch;
    });

    test('a) Consulta views/shares/likes/comments/reach/saved/total_interactions y distingue 0 vs null', async () => {
      process.env.INSTAGRAM_ACCESS_TOKEN = 'EAAB_fake_token';
      const calledUrls = [];

      global.fetch = async (url) => {
        calledUrls.push(url);
        return {
          ok: true,
          json: async () => ({
            data: [
              { name: 'views', values: [{ value: 1450 }] },
              { name: 'reach', values: [{ value: 980 }] },
              { name: 'saved', values: [{ value: 0 }] }, // 0 legítimo
              { name: 'shares', total_value: { value: 34 } },
              { name: 'likes', values: [{ value: 112 }] },
              { name: 'comments', values: [] }, // ausente -> null
              { name: 'total_interactions', total_value: { value: 146 } }
            ]
          })
        };
      };

      const res = await instagramPublisher.getMediaInsights('ig_media_001');

      assert.equal(res.success, true);
      assert.equal(calledUrls.length, 1);
      assert.ok(calledUrls[0].includes('metric=views,reach,saved,shares,likes,comments,total_interactions'));
      assert.ok(!calledUrls[0].includes('impressions'));

      assert.strictEqual(res.metrics.views, 1450);
      assert.strictEqual(res.metrics.impressions, null);
      assert.strictEqual(res.metrics.reach, 980);
      assert.strictEqual(res.metrics.saved, 0);
      assert.strictEqual(res.metrics.shares, 34);
      assert.strictEqual(res.metrics.likes, 112);
      assert.strictEqual(res.metrics.comments, null);
      assert.strictEqual(res.metrics.total_interactions, 146);
      assert.strictEqual(res.metrics.avg_watch_time, null);
      assert.strictEqual(res.metrics.total_watch_time, null);
      assert.strictEqual(res.metrics.skip_rate, null);
    });

    test('b) Con mediaType="reel" consulta métricas de retención y las normaliza', async () => {
      process.env.INSTAGRAM_ACCESS_TOKEN = 'IG_fake_token';
      const calledUrls = [];

      global.fetch = async (url) => {
        calledUrls.push(url);
        if (url.includes('ig_reels_avg_watch_time')) {
          return {
            ok: true,
            json: async () => ({
              data: [
                { name: 'ig_reels_avg_watch_time', values: [{ value: 12.4 }] },
                { name: 'ig_reels_video_view_total_time', values: [{ value: 18500 }] },
                { name: 'reels_skip_rate', values: [{ value: 0.28 }] }
              ]
            })
          };
        }
        return {
          ok: true,
          json: async () => ({
            data: [
              { name: 'views', values: [{ value: 2100 }] },
              { name: 'reach', values: [{ value: 1600 }] },
              { name: 'saved', values: [{ value: 80 }] },
              { name: 'shares', values: [{ value: 45 }] }
            ]
          })
        };
      };

      const res = await instagramPublisher.getMediaInsights('ig_reel_001', { mediaType: 'reel' });

      assert.equal(res.success, true);
      assert.equal(calledUrls.length, 2);
      assert.ok(calledUrls[1].includes('metric=ig_reels_avg_watch_time,ig_reels_video_view_total_time,reels_skip_rate'));
      assert.strictEqual(res.metrics.views, 2100);
      assert.strictEqual(res.metrics.avg_watch_time, 12.4);
      assert.strictEqual(res.metrics.total_watch_time, 18500);
      assert.strictEqual(res.metrics.skip_rate, 0.28);
    });

    test('c) Fallback seguro si Meta rechaza las métricas de retención de Reels', async () => {
      process.env.INSTAGRAM_ACCESS_TOKEN = 'EAAB_fake_token';

      global.fetch = async (url) => {
        if (url.includes('ig_reels_avg_watch_time')) {
          return {
            ok: false,
            json: async () => ({
              error: { message: 'Metric reels_skip_rate not supported for this media' }
            })
          };
        }
        return {
          ok: true,
          json: async () => ({
            data: [
              { name: 'views', values: [{ value: 500 }] },
              { name: 'reach', values: [{ value: 420 }] }
            ]
          })
        };
      };

      const res = await instagramPublisher.getMediaInsights('ig_reel_002', { mediaType: 'video' });

      assert.equal(res.success, true);
      assert.strictEqual(res.metrics.views, 500);
      assert.strictEqual(res.metrics.reach, 420);
      assert.strictEqual(res.metrics.avg_watch_time, null);
      assert.strictEqual(res.metrics.total_watch_time, null);
      assert.strictEqual(res.metrics.skip_rate, null);
    });
  });

  // =========================================================================
  // 2. postService: experimentMeta y metricsSnapshots (aislado en tmpfile)
  // =========================================================================
  describe('2. postService.save(experimentMeta) y updateMetrics(metricsSnapshots)', () => {
    let tempPostsFile;
    let isolatedPostService;

    beforeEach(() => {
      tempPostsFile = path.join(os.tmpdir(), `posts_growth_test_${Date.now()}_${Math.random().toString(36).slice(2)}.json`);
      isolatedPostService = new PostService(tempPostsFile);
    });

    afterEach(() => {
      if (tempPostsFile && fs.existsSync(tempPostsFile)) {
        fs.unlinkSync(tempPostsFile);
      }
    });

    test('a) save() preserva experimentMeta completo y lo persiste', () => {
      const meta = {
        pillar: 'control_costes',
        hookFormulaId: 'hook_error_comun',
        hookText: '3 errores al apuntar albaranes',
        angle: 'albaranes',
        ctaType: 'save',
        instagramSkill: 'carousel-orchestrator',
        variantGroup: 'exp_ab_01',
        variantLabel: 'A',
        durationSec: null,
        slideCount: 7
      };

      const saved = isolatedPostService.save({
        briefing: 'Carrusel sobre errores de albaranes',
        contentType: 'carousel',
        experimentMeta: meta
      });

      assert.deepEqual(saved.experimentMeta, meta);
      const reloaded = isolatedPostService.getAll().find(p => p.id === saved.id);
      assert.deepEqual(reloaded.experimentMeta, meta);
    });

    test('b) updateMetrics() crea y deduplica snapshots por bucket salvo manual', () => {
      const saved = isolatedPostService.save({
        briefing: 'Post de prueba snapshots',
        contentType: 'reel',
        publishedAt: '2026-11-01T10:00:00.000Z'
      });

      // Primer snapshot 24h
      let updated = isolatedPostService.updateMetrics(
        saved.id,
        { views: 800, reach: 600, saved: 30, origin: 'api' },
        { bucket: '24h', ageHours: 24.5, fetchedAt: '2026-11-02T10:30:00.000Z', origin: 'api' }
      );
      assert.equal(updated.metricsSnapshots.length, 1);
      assert.equal(updated.metricsSnapshots[0].bucket, '24h');
      assert.equal(updated.metricsSnapshots[0].ageHours, 24.5);
      assert.equal(updated.metricsSnapshots[0].metrics.reach, 600);

      // Re-ejecución del mismo bucket 24h -> reemplaza sin duplicar
      updated = isolatedPostService.updateMetrics(
        saved.id,
        { views: 850, reach: 640, saved: 35, origin: 'api' },
        { bucket: '24h', ageHours: 25.0, fetchedAt: '2026-11-02T11:00:00.000Z', origin: 'api' }
      );
      assert.equal(updated.metricsSnapshots.length, 1);
      assert.equal(updated.metricsSnapshots[0].metrics.reach, 640);

      // Nuevo bucket 72h -> agrega
      updated = isolatedPostService.updateMetrics(
        saved.id,
        { views: 1500, reach: 1100, saved: 70, origin: 'api' },
        { bucket: '72h', ageHours: 72.1, fetchedAt: '2026-11-04T10:06:00.000Z', origin: 'api' }
      );
      assert.equal(updated.metricsSnapshots.length, 2);

      // Dos snapshots manuales -> se acumulan ambos
      updated = isolatedPostService.updateMetrics(saved.id, { reach: 1200 }, { bucket: 'manual' });
      updated = isolatedPostService.updateMetrics(saved.id, { reach: 1250 }, { bucket: 'manual' });
      assert.equal(updated.metricsSnapshots.length, 4);
      assert.equal(updated.metricsSnapshots.filter(s => s.bucket === 'manual').length, 2);
    });
  });

  // =========================================================================
  // 3. experimentService: calculadoras seguras y analyzeExperiments enriquecido
  // =========================================================================
  describe('3. experimentService: calculadoras, rankings y muestra mínima', () => {
    test('a) Calculadoras seguras nunca producen NaN/Infinity y validan denominadores <= 0', () => {
      assert.strictEqual(experimentService.calculateSharesPerReach(25, 1000), 2.5);
      assert.strictEqual(experimentService.calculateSharesPerReach(0, 500), 0);
      assert.strictEqual(experimentService.calculateSharesPerReach(10, 0), null);
      assert.strictEqual(experimentService.calculateSharesPerReach(10, -5), null);
      assert.strictEqual(experimentService.calculateSharesPerReach(NaN, 100), null);
      assert.strictEqual(experimentService.calculateSharesPerReach(10, Infinity), null);

      assert.strictEqual(experimentService.calculateLikesPerReach(80, 1000), 8);
      assert.strictEqual(experimentService.calculateLikesPerReach(10, 0), null);
      assert.strictEqual(experimentService.calculateLikesPerReach(-1, 100), null);

      assert.strictEqual(experimentService.calculateRetentionRatio(15, 20), 0.75);
      assert.strictEqual(experimentService.calculateRetentionRatio(24, 20), 1.2);
      assert.strictEqual(experimentService.calculateRetentionRatio(10, 0), null);
      assert.strictEqual(experimentService.calculateRetentionRatio(null, 20), null);

      assert.strictEqual(experimentService.calculateOutlierMultiple(2500, 1000), 2.5);
      assert.strictEqual(experimentService.calculateOutlierMultiple(500, 0), null);
      assert.strictEqual(experimentService.calculateOutlierMultiple(500, null), null);
      assert.strictEqual(experimentService.calculateOutlierMultiple(Infinity, 1000), null);
    });

    test('b) analyzeExperiments con < 4 posts medidos marca minSampleReached=false y añade auditNotes', () => {
      const posts = [
        { id: 'p1', format: 'carousel', metrics: { reach: 1000, views: 1400, saved: 50, shares: 20, likes: 80 } },
        { id: 'p2', format: 'reel', metrics: { reach: 2000, views: 3000, saved: 120, shares: 60, likes: 160 } },
        { id: 'p3', format: 'single', metrics: null }
      ];

      const analysis = experimentService.analyzeExperiments(posts);

      assert.equal(analysis.summary.totalPosts, 3);
      assert.equal(analysis.summary.measuredPosts, 2);
      assert.equal(analysis.summary.pendingMetricsPosts, 1);
      assert.equal(analysis.summary.minSampleSize, 4);
      assert.equal(analysis.summary.minSampleReached, false);
      assert.ok(Array.isArray(analysis.summary.auditNotes) && analysis.summary.auditNotes.length > 0);
      assert.match(analysis.summary.auditNotes[0], /Muestra insuficiente/);
    });

    test('c) analyzeExperiments con >= 4 posts calcula medianas, topPerformers, bottomPerformers, byPillar y byHookFormula', () => {
      const posts = [
        {
          id: 'p1',
          format: 'carousel',
          experimentMeta: { pillar: 'costes', hookFormulaId: 'hook_num' },
          metrics: { reach: 1000, views: 1300, saved: 100, shares: 50, likes: 100 } // SRR 10%
        },
        {
          id: 'p2',
          format: 'reel',
          experimentMeta: { pillar: 'costes', hookFormulaId: 'hook_num' },
          metrics: { reach: 2000, views: 2800, saved: 160, shares: 80, likes: 180 } // SRR 8%
        },
        {
          id: 'p3',
          format: 'carousel',
          experimentMeta: { pillar: 'plagas', hookFormulaId: 'hook_pregunta' },
          metrics: { reach: 1500, views: 1900, saved: 60, shares: 30, likes: 90 } // SRR 4%
        },
        {
          id: 'p4',
          format: 'single',
          experimentMeta: { pillar: 'plagas', hookFormulaId: 'hook_pregunta' },
          metrics: { reach: 500, views: 700, saved: 5, shares: 2, likes: 20 } // SRR 1%
        },
        {
          id: 'p5',
          format: 'single',
          experimentMeta: { pillar: 'normativa', hookFormulaId: 'hook_alerta' },
          metrics: { reach: 800, views: 1000, saved: 16, shares: 8, likes: 40 } // SRR 2%
        }
      ];

      const analysis = experimentService.analyzeExperiments(posts);

      assert.equal(analysis.summary.minSampleReached, true);
      assert.equal(analysis.summary.auditNotes.length, 0);
      assert.strictEqual(analysis.summary.medianReach, 1000);
      assert.strictEqual(analysis.summary.medianViews, 1300);
      assert.strictEqual(analysis.summary.topPerformer.id, 'p1');
      assert.deepEqual(analysis.summary.topPerformers.map(p => p.id), ['p1', 'p2', 'p3']);
      assert.deepEqual(analysis.summary.bottomPerformers.map(p => p.id), ['p4', 'p5', 'p3']);

      assert.ok(analysis.byPillar.costes);
      assert.equal(analysis.byPillar.costes.measuredPosts, 2);
      assert.strictEqual(analysis.byPillar.costes.averageSRR, 9);
      assert.strictEqual(analysis.byPillar.costes.minSampleReached, false);

      assert.ok(analysis.byHookFormula.hook_num);
      assert.strictEqual(analysis.byHookFormula.hook_num.averageSRR, 9);
      assert.ok(analysis.byHookFormula.hook_pregunta);
      assert.strictEqual(analysis.byHookFormula.hook_pregunta.averageSRR, 2.5);
    });
  });

  // =========================================================================
  // 4. contentMemoryService.formatMemoryForPlanner (<4 vs >=4 posts)
  // =========================================================================
  describe('4. contentMemoryService.formatMemoryForPlanner()', () => {
    test('a) Con < 4 posts medidos advierte muestra insuficiente y no formula reglas de optimización', () => {
      const mockPosts = [
        { id: 'm1', format: 'carousel', briefing: 'Tema A', metrics: { reach: 500, saved: 25 } },
        { id: 'm2', format: 'single', briefing: 'Tema B', metrics: { reach: 300, saved: 3 } }
      ];
      const memSvc = new ContentMemoryService({ getAll: () => mockPosts }, experimentService);
      const text = memSvc.formatMemoryForPlanner();

      assert.match(text, /MUESTRA INSUFICIENTE \(2\/4 posts medidos\)/);
      assert.doesNotMatch(text, /REGLAS DE OPTIMIZACIÓN BASADAS EN EVIDENCIA/);
    });

    test('b) Con >= 4 posts medidos incluye Top 3, Bottom 3, reglas de optimización y desglose de pilares/ganchos', () => {
      const mockPosts = [
        {
          id: 'm1', format: 'carousel', briefing: 'Checklist albaranes',
          experimentMeta: { pillar: 'costes', hookFormulaId: 'hook_lista' },
          metrics: { reach: 1000, saved: 120, shares: 40 }
        },
        {
          id: 'm2', format: 'reel', briefing: 'Cuaderno digital en 30s',
          experimentMeta: { pillar: 'costes', hookFormulaId: 'hook_lista' },
          metrics: { reach: 1500, saved: 135, shares: 60 }
        },
        {
          id: 'm3', format: 'carousel', briefing: 'Riego eficiente',
          experimentMeta: { pillar: 'riego', hookFormulaId: 'hook_mito' },
          metrics: { reach: 1200, saved: 72, shares: 24 }
        },
        {
          id: 'm4', format: 'single', briefing: 'Anuncio genérico',
          experimentMeta: { pillar: 'marca', hookFormulaId: 'hook_plano' },
          metrics: { reach: 600, saved: 6, shares: 0 }
        }
      ];
      const memSvc = new ContentMemoryService({ getAll: () => mockPosts }, experimentService);
      const text = memSvc.formatMemoryForPlanner();

      assert.match(text, /TOP 3 PUBLICACIONES GANADORAS/);
      assert.match(text, /BOTTOM 3 PUBLICACIONES CON PEOR RENDIMIENTO/);
      assert.match(text, /REGLAS DE OPTIMIZACIÓN BASADAS EN EVIDENCIA/);
      assert.match(text, /DESGLOSE POR PILARES/);
      assert.match(text, /DESGLOSE POR FÓRMULAS DE GANCHO/);
      assert.match(text, /costes/);
      assert.match(text, /hook_lista/);
    });
  });

  // =========================================================================
  // 5. agroDataService.enrichPricesWithDelta y agroImageService._buildPricePrompt
  // =========================================================================
  describe('5. agroDataService.enrichPricesWithDelta y agroImageService', () => {
    test('a) Calcula subida, bajada, estable y ausente con formato español', () => {
      const current = [
        { NombreProductoCompleto: 'Tomate Pera', Precio: 1.42, Fecha: '2026-11-10' },
        { NombreProductoCompleto: 'Pimiento California Rojo', Precio: 1.12, Fecha: '2026-11-10' },
        { NombreProductoCompleto: 'Pepino Almería', Precio: 0.85, Fecha: '2026-11-10' },
        { NombreProductoCompleto: 'Calabacín Fino', Precio: 0.90, Fecha: '2026-11-10' }
      ];
      const previous = [
        { NombreProductoCompleto: 'Tomate Pera', Precio: 1.30, Fecha: '2026-11-09' },
        { NombreProductoCompleto: 'Pimiento California Rojo', Precio: 1.20, Fecha: '2026-11-09' },
        { NombreProductoCompleto: 'Pepino Almería', Precio: 0.85, Fecha: '2026-11-09' }
      ];

      const enriched = agroDataService.enrichPricesWithDelta(current, previous);

      assert.strictEqual(enriched[0].previousPrice, 1.3);
      assert.strictEqual(enriched[0].delta, 0.12);
      assert.strictEqual(enriched[0].deltaFormatted, '▲ +0,12 €/kg');

      assert.strictEqual(enriched[1].previousPrice, 1.2);
      assert.strictEqual(enriched[1].delta, -0.08);
      assert.strictEqual(enriched[1].deltaFormatted, '▼ -0,08 €/kg');

      assert.strictEqual(enriched[2].delta, 0);
      assert.strictEqual(enriched[2].deltaFormatted, '= 0,00 €/kg');

      assert.strictEqual(enriched[3].previousPrice, null);
      assert.strictEqual(enriched[3].delta, null);
      assert.strictEqual(enriched[3].deltaFormatted, null);
    });

    test('b) agroImageService._buildPricePrompt incluye deltaFormatted y pregunta interactiva en footer', () => {
      const enriched = agroDataService.enrichPricesWithDelta(
        [{ NombreProductoCompleto: 'Tomate Rama', Precio: 1.55, Fecha: '2026-11-10' }],
        [{ NombreProductoCompleto: 'Tomate Rama', Precio: 1.40, Fecha: '2026-11-09' }]
      );

      const built = agroImageService._buildPricePrompt(enriched);
      assert.ok(built.cardsText.includes('▲ +0,15 €/kg'));
      assert.ok(built.footerText.length > 0);
      assert.match(built.footerText, /\?/);
    });
  });

  // =========================================================================
  // 6. scheduler: PUB-002 (tryClaimApprovalPublish), SCHED-002 y syncPublishedMetrics
  // =========================================================================
  describe('6. scheduler: tryClaimApprovalPublish, guarda weekly y syncPublishedMetrics', () => {
    let originalToken;
    let origGetAll;
    let origUpdateMetrics;
    let origGetInsights;
    let origTryClaim;
    let origIsActive;
    let origResolveJob;

    beforeEach(() => {
      originalToken = process.env.INSTAGRAM_ACCESS_TOKEN;
      origGetAll = postService.getAll;
      origUpdateMetrics = postService.updateMetrics;
      origGetInsights = instagramPublisher.getMediaInsights;
      origTryClaim = botStateService.tryClaimApprovalPublish;
      origIsActive = botStateService.isActive;
      origResolveJob = publishingService.resolvePublishJob;
    });

    afterEach(() => {
      if (originalToken === undefined) delete process.env.INSTAGRAM_ACCESS_TOKEN;
      else process.env.INSTAGRAM_ACCESS_TOKEN = originalToken;
      postService.getAll = origGetAll;
      postService.updateMetrics = origUpdateMetrics;
      instagramPublisher.getMediaInsights = origGetInsights;
      botStateService.tryClaimApprovalPublish = origTryClaim;
      botStateService.isActive = origIsActive;
      publishingService.resolvePublishJob = origResolveJob;
    });

    test('a) PUB-002: publishScheduledPost usa tryClaimApprovalPublish y aborta si claimed=false', async () => {
      let claimedId = null;
      let resolveCalled = false;

      postService.getAll = () => [{ id: 'post_claim_1', visuals: ['http://example.com/a.png'] }];
      botStateService.tryClaimApprovalPublish = (id) => {
        claimedId = id;
        return { claimed: false, status: 'publishing', entry: null };
      };
      publishingService.resolvePublishJob = () => {
        resolveCalled = true;
        return null;
      };

      await scheduler.publishScheduledPost(10, { postId: 'post_claim_1' }, 0);

      assert.equal(claimedId, 'post_claim_1');
      assert.equal(resolveCalled, false, 'No debe intentar resolver ni publicar si claimed=false');
    });

    test('b) SCHED-002: runWeeklyPlanning no ejecuta si Auto-Pilot está desactivado', async () => {
      botStateService.isActive = () => false;
      const res = await scheduler.runWeeklyPlanning();
      assert.strictEqual(res, null);
    });

    test('c) syncPublishedMetrics omite si falta INSTAGRAM_ACCESS_TOKEN', async () => {
      delete process.env.INSTAGRAM_ACCESS_TOKEN;
      const res = await scheduler.syncPublishedMetrics(new Date('2026-11-10T12:00:00.000Z'));
      assert.equal(res.skipped, true);
      assert.equal(res.reason, 'missing_token');
      assert.equal(res.synced, 0);
    });

    test('d) syncPublishedMetrics sincroniza buckets pendientes (24h/72h/7d/14d), salta existentes y es fail-safe', async () => {
      process.env.INSTAGRAM_ACCESS_TOKEN = 'EAAB_fake_token';
      const now = new Date('2026-11-10T12:00:00.000Z');

      const fakePosts = [
        // 30h de antigüedad, sin snapshot -> debe sincronizar bucket '24h'
        {
          id: 'p_24h',
          contentType: 'reel',
          publishedAt: '2026-11-09T06:00:00.000Z',
          publishedPlatformIds: { instagram: 'ig_24h' },
          metricsSnapshots: []
        },
        // 80h de antigüedad, ya tiene '72h' -> debe omitirse
        {
          id: 'p_72h_done',
          contentType: 'carousel',
          publishedAt: '2026-11-07T04:00:00.000Z',
          publishedPlatformIds: { instagram: 'ig_72h_done' },
          metricsSnapshots: [{ bucket: '72h' }]
        },
        // 8 días de antigüedad, solo tiene '24h' -> debe sincronizar '7d' (pero falla -> fail-safe)
        {
          id: 'p_7d_err',
          contentType: 'single',
          publishedAt: '2026-11-02T10:00:00.000Z',
          publishedPlatformIds: { instagram: 'ig_7d_err' },
          metricsSnapshots: [{ bucket: '24h' }]
        },
        // 10h de antigüedad (<24h) -> demasiado reciente, se omite
        {
          id: 'p_too_new',
          contentType: 'single',
          publishedAt: '2026-11-10T02:00:00.000Z',
          publishedPlatformIds: { instagram: 'ig_new' }
        }
      ];

      const updatedCalls = [];
      postService.getAll = () => fakePosts;
      postService.updateMetrics = (id, payload, opts) => {
        updatedCalls.push({ id, payload, opts });
        return fakePosts.find(p => p.id === id);
      };
      instagramPublisher.getMediaInsights = async (mediaId, { mediaType }) => {
        if (mediaId === 'ig_7d_err') {
          throw new Error('Simulated Graph API timeout');
        }
        return {
          success: true,
          mediaId,
          metrics: { views: 900, reach: 700, saved: 35, shares: 14, mediaTypeEcho: mediaType }
        };
      };

      const res = await scheduler.syncPublishedMetrics(now);

      assert.equal(res.skipped, false);
      assert.equal(res.checked, 2);
      assert.equal(res.synced, 1);
      assert.equal(res.errors, 1);

      assert.equal(updatedCalls.length, 1);
      assert.equal(updatedCalls[0].id, 'p_24h');
      assert.equal(updatedCalls[0].opts.bucket, '24h');
      assert.equal(updatedCalls[0].payload.views, 900);
      assert.equal(updatedCalls[0].payload.mediaTypeEcho, 'reel');
    });

    test('e) evaluateActiveHypotheses valida e invalida hipótesis >= 72h y omite muestra < 20', () => {
      const now = new Date('2026-12-11T12:00:00.000Z');
      const posts = [
        {
          id: 'h_win',
          contentType: 'carousel',
          publishedAt: new Date(now.getTime() - 96 * 3600 * 1000).toISOString(),
          metrics: { views: 250, reach: 120, saved: 10, shares: 3 },
          hypothesis: { angle: 'Checklist inspección', status: 'active' }
        },
        {
          id: 'h_lose',
          contentType: 'reel',
          publishedAt: new Date(now.getTime() - 100 * 3600 * 1000).toISOString(),
          metrics: { views: 25, reach: 22, saved: 0, shares: 0, skip_rate: 91, avg_watch_time: 3100 },
          hypothesis: { angle: 'Promo genérica app', status: 'active' }
        },
        {
          id: 'h_small',
          contentType: 'reel',
          publishedAt: new Date(now.getTime() - 100 * 3600 * 1000).toISOString(),
          metrics: { views: 10, reach: 5, saved: 1, shares: 0 },
          hypothesis: { angle: 'Muestra pequeña', status: 'active' }
        }
      ];
      const updates = [];
      const mockStore = {
        getAll: () => posts,
        update: (id, patch) => {
          updates.push({ id, patch });
          const p = posts.find(x => x.id === id);
          if (p) Object.assign(p, patch);
          return p;
        }
      };
      const { ExperimentService: ExpSvc } = require('../services/experimentService');
      const exp = new ExpSvc(mockStore);
      const summary = exp.evaluateActiveHypotheses(now);
      assert.equal(summary.evaluated, 2);
      assert.equal(summary.validated, 1);
      assert.equal(summary.invalidated, 1);
      assert.equal(summary.skipped, 1);
      assert.equal(posts.find(p => p.id === 'h_win').hypothesis.status, 'validated');
      assert.equal(posts.find(p => p.id === 'h_lose').hypothesis.status, 'invalidated');
      assert.equal(posts.find(p => p.id === 'h_small').hypothesis.status, 'active');
    });

    test('f) buildAutonomousDirectives detecta skip_rate alto en Reels, baja viralidad y pilares pendientes', () => {
      const samplePosts = [
        { id: 'r1', contentType: 'reel', metrics: { views: 30, reach: 24, saved: 1, shares: 0, skip_rate: 89, avg_watch_time: 3200 } },
        { id: 'r2', contentType: 'reel', metrics: { views: 40, reach: 30, saved: 1, shares: 0, skip_rate: 85, avg_watch_time: 3800 } },
        { id: 'c1', contentType: 'carousel', metrics: { views: 120, reach: 60, saved: 2, shares: 0 } },
        { id: 'c2', contentType: 'carousel', metrics: { views: 140, reach: 70, saved: 3, shares: 0 } }
      ];
      const mockStore = { getAll: () => samplePosts };
      const { ExperimentService: ExpSvc } = require('../services/experimentService');
      const { ContentMemoryService: MemSvc } = require('../services/contentMemoryService');
      const exp = new ExpSvc(mockStore);
      const mem = new MemSvc(mockStore, exp);
      const promptBlock = mem.formatMemoryForPlanner();
      assert.match(promptBlock, /ALERTA RETENCIÓN REELS/);
      assert.match(promptBlock, /BAJA TASA DE COMPARTIDOS/);
      assert.match(promptBlock, /EXPLORACIÓN DE PILARES PENDIENTES/);
      assert.match(promptBlock, /EXPLORACIÓN DE FÓRMULAS DE GANCHO/);
    });

    test('g) _finalizeGeneratedPost publica directamente usando resolvePublishJob real y envía email informativo sin pedir aprobación', async () => {
      const prevReq = process.env.REQUIRE_EMAIL_APPROVAL;
      const publishingService = require('../services/publishingService');
      const approvalGateway = require('../automation/approvalGateway');
      const origBridge = publishingService.publishViaBridge;
      const origNotify = approvalGateway.sendPublishedNotificationEmail;
      const origApprove = approvalGateway.sendApprovalEmail;
      const origUpdatePost = postService.update;
      const origUpdateSched = botStateService.updateScheduleEntry;

      let approvalCalled = false;
      let notifyCalled = false;
      let schedStatus = null;
      let bridgedJob = null;

      try {
        delete process.env.REQUIRE_EMAIL_APPROVAL;
        assert.equal(typeof publishingService.resolvePublishJob, 'function', 'publishingService.resolvePublishJob debe existir');
        publishingService.publishViaBridge = async (mediaPath, type, captionOrExtra) => {
          bridgedJob = { mediaPath, type, captionOrExtra };
          return {
            instagram: { success: true, postId: 'ig_auto_1' },
            facebook: { success: true, postId: 'fb_auto_1' }
          };
        };
        approvalGateway.sendApprovalEmail = async () => { approvalCalled = true; };
        approvalGateway.sendPublishedNotificationEmail = async () => { notifyCalled = true; };
        postService.update = (id, updates) => ({ id, ...updates });
        botStateService.updateScheduleEntry = (_d, _i, patch) => { schedStatus = patch.status; };

        await scheduler._finalizeGeneratedPost(11, 0, {
          id: 'p_auto_1',
          contentType: 'carousel',
          visuals: ['/output/test1.png', '/output/test2.png'],
          content: { instagram: { copy: 'Test auto' } }
        }, { day: 11, hour: '18:00', format: 'carousel' });

        assert.equal(approvalCalled, false, 'No debe pedir aprobación por email en modo autónomo');
        assert.equal(notifyCalled, true, 'Debe enviar email informativo tras publicar');
        assert.equal(schedStatus, 'published');
        assert.equal(bridgedJob.type, 'carousel');
        assert.deepEqual(bridgedJob.mediaPath, ['/output/test1.png', '/output/test2.png']);
      } finally {
        if (prevReq === undefined) delete process.env.REQUIRE_EMAIL_APPROVAL;
        else process.env.REQUIRE_EMAIL_APPROVAL = prevReq;
        publishingService.publishViaBridge = origBridge;
        approvalGateway.sendPublishedNotificationEmail = origNotify;
        approvalGateway.sendApprovalEmail = origApprove;
        postService.update = origUpdatePost;
        botStateService.updateScheduleEntry = origUpdateSched;
      }
    });

    test('h) MediaCleanupService borra imágenes, audios y vídeos > 30 días sin tocar métricas (.json) ni recientes', () => {
      const { MediaCleanupService } = require('../services/mediaCleanupService');
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-cleanup-test-'));
      const now = new Date('2026-12-11T04:00:00.000Z');
      const oldDate = new Date(now.getTime() - 35 * 24 * 60 * 60 * 1000);
      const recentDate = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);

      const oldImg = path.join(tmpDir, 'old_img.png');
      const oldVid = path.join(tmpDir, 'old_reel.mp4');
      const oldAud = path.join(tmpDir, 'old_voice.mp3');
      const recentImg = path.join(tmpDir, 'recent_img.jpg');
      const metricsJson = path.join(tmpDir, 'posts.json');
      const lockFile = path.join(tmpDir, '.paid-attempt.lock');

      try {
        for (const f of [oldImg, oldVid, oldAud, metricsJson, lockFile]) {
          fs.writeFileSync(f, 'old-data');
          fs.utimesSync(f, oldDate, oldDate);
        }
        fs.writeFileSync(recentImg, 'recent-data');
        fs.utimesSync(recentImg, recentDate, recentDate);

        const svc = new MediaCleanupService({ directories: [tmpDir], maxAgeDays: 30 });
        const res = svc.cleanupOldGeneratedMedia({ now });

        assert.equal(res.deletedCount, 3, 'Debe borrar los 3 medios > 30 días');
        assert.equal(res.keptCount, 1, 'Debe conservar el medio reciente');
        assert.equal(res.errors, 0);
        assert.equal(fs.existsSync(oldImg), false);
        assert.equal(fs.existsSync(oldVid), false);
        assert.equal(fs.existsSync(oldAud), false);
        assert.equal(fs.existsSync(recentImg), true, 'Medio reciente intacto');
        assert.equal(fs.existsSync(metricsJson), true, 'posts.json (métricas) NUNCA debe borrarse');
        assert.equal(fs.existsSync(lockFile), true, 'Archivos ocultos/candados NUNCA deben borrarse');
      } finally {
        for (const f of [oldImg, oldVid, oldAud, recentImg, metricsJson, lockFile]) {
          if (fs.existsSync(f)) fs.unlinkSync(f);
        }
        if (fs.existsSync(tmpDir)) fs.rmdirSync(tmpDir);
      }
    });
  });
});
