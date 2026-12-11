const postService = require('./postService');

const SUPPORTED_FORMATS = ['carousel', 'reel', 'single', 'news-post', 'price-story'];
const MIN_SAMPLE_SIZE = 4;

class ExperimentService {
  constructor(customPostService = postService) {
    this.postService = customPostService;
  }

  /**
   * Calcula el Save-to-Reach Ratio (SRR): (saved / reach) * 100
   * Si reach <= 0, no es número finito o saved no es número finito no negativo, devuelve null.
   * Nunca produce NaN ni Infinity.
   *
   * @param {number|null} saved - Cantidad de veces guardado el post.
   * @param {number|null} reach - Alcance de cuentas del post.
   * @returns {number|null} SRR con 2 decimales numéricos o null si no es calculable.
   */
  calculateSRR(saved, reach) {
    if (
      typeof reach !== 'number' ||
      typeof saved !== 'number' ||
      !Number.isFinite(reach) ||
      !Number.isFinite(saved) ||
      reach <= 0 ||
      saved < 0
    ) {
      return null;
    }

    const ratio = (saved / reach) * 100;
    return Number.isFinite(ratio) ? Number(ratio.toFixed(2)) : null;
  }

  /**
   * Calcula Shares-to-Reach (%): (shares / reach) * 100.
   * Si el denominador <= 0 o no es finito (o shares < 0 / no finito), devuelve null.
   */
  calculateSharesPerReach(shares, reach) {
    if (
      typeof reach !== 'number' ||
      typeof shares !== 'number' ||
      !Number.isFinite(reach) ||
      !Number.isFinite(shares) ||
      reach <= 0 ||
      shares < 0
    ) {
      return null;
    }

    const ratio = (shares / reach) * 100;
    return Number.isFinite(ratio) ? Number(ratio.toFixed(2)) : null;
  }

  /**
   * Calcula Likes-to-Reach (%): (likes / reach) * 100.
   * Si el denominador <= 0 o no es finito (o likes < 0 / no finito), devuelve null.
   */
  calculateLikesPerReach(likes, reach) {
    if (
      typeof reach !== 'number' ||
      typeof likes !== 'number' ||
      !Number.isFinite(reach) ||
      !Number.isFinite(likes) ||
      reach <= 0 ||
      likes < 0
    ) {
      return null;
    }

    const ratio = (likes / reach) * 100;
    return Number.isFinite(ratio) ? Number(ratio.toFixed(2)) : null;
  }

  /**
   * Calcula el ratio de retención en vídeo/Reel: avgWatchTimeSec / durationSec.
   * Devuelve un ratio numérico redondeado a 2 decimales (puede superar 1.0 si hay replays) o null.
   */
  calculateRetentionRatio(avgWatchTimeSec, durationSec) {
    if (
      typeof avgWatchTimeSec !== 'number' ||
      typeof durationSec !== 'number' ||
      !Number.isFinite(avgWatchTimeSec) ||
      !Number.isFinite(durationSec) ||
      durationSec <= 0 ||
      avgWatchTimeSec < 0
    ) {
      return null;
    }

    const ratio = avgWatchTimeSec / durationSec;
    return Number.isFinite(ratio) ? Number(ratio.toFixed(2)) : null;
  }

  /**
   * Calcula el múltiplo respecto a la mediana (outlier multiple): value / median.
   * Devuelve un número con 2 decimales o null si median <= 0 o los valores no son válidos.
   */
  calculateOutlierMultiple(value, median) {
    if (
      typeof value !== 'number' ||
      typeof median !== 'number' ||
      !Number.isFinite(value) ||
      !Number.isFinite(median) ||
      median <= 0 ||
      value < 0
    ) {
      return null;
    }

    const multiple = value / median;
    return Number.isFinite(multiple) ? Number(multiple.toFixed(2)) : null;
  }

  /**
   * Calcula la mediana de un array numérico de valores >= 0.
   */
  _calculateMedian(values) {
    const valid = (Array.isArray(values) ? values : [])
      .filter(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)
      .sort((a, b) => a - b);

    if (valid.length === 0) return null;
    const mid = Math.floor(valid.length / 2);
    const median = valid.length % 2 === 1
      ? valid[mid]
      : (valid[mid - 1] + valid[mid]) / 2;
    return Number(median.toFixed(1));
  }

  /**
   * Resuelve el formato normalizado de una publicación.
   * @param {object} post - Objeto post.
   * @returns {string} Formato normalizado ('carousel', 'reel', 'single', 'news-post', 'price-story').
   */
  resolvePostFormat(post) {
    if (!post || typeof post !== 'object') return 'single';
    const raw = String(post.format || post.contentType || '').trim().toLowerCase();

    if (raw === 'carousel') return 'carousel';
    if (raw === 'reel' || raw === 'video' || raw === 'audio-reel') return 'reel';
    if (raw === 'news-post' || raw === 'news') return 'news-post';
    if (raw === 'price-story' || raw === 'story') return 'price-story';
    if (raw === 'single' || raw === 'image' || raw === 'flyer') return 'single';

    if (SUPPORTED_FORMATS.includes(raw)) return raw;
    return 'single';
  }

  /**
   * Determina si un post tiene métricas cuantitativas reales registradas.
   * @param {object} post - Objeto post.
   * @returns {boolean}
   */
  isPostMeasured(post) {
    if (!post || !post.metrics || typeof post.metrics !== 'object' || Array.isArray(post.metrics)) {
      return false;
    }
    const metricKeys = ['views', 'reach', 'saved', 'impressions', 'likes', 'comments', 'shares', 'total_interactions'];
    return metricKeys.some(k => typeof post.metrics[k] === 'number' && Number.isFinite(post.metrics[k]));
  }

  _formatPerformer(item) {
    return {
      id: item.post.id,
      format: item.format,
      srr: item.srr,
      sharesPerReach: item.sharesPerReach,
      likesPerReach: item.likesPerReach,
      reach: item.post.metrics?.reach ?? null,
      views: item.post.metrics?.views ?? null,
      saved: item.post.metrics?.saved ?? null,
      shares: item.post.metrics?.shares ?? null,
      pillar: item.pillar || null,
      hookFormulaId: item.hookFormulaId || null,
      hypothesis: item.post.hypothesis || null,
      briefing: item.post.briefing || null,
      publishedAt: item.post.publishedAt || null
    };
  }

  /**
   * Calcula una puntuación compuesta multi-señal para comparar rendimiento real
   * combinando distribución (Outlier Multiple frente a mediana), guardados (SRR)
   * y envíos por DM (Shares/Reach).
   */
  _computePerformanceScore(item, medianReach, medianViews) {
    const reach = typeof item.post?.metrics?.reach === 'number' && Number.isFinite(item.post.metrics.reach) ? item.post.metrics.reach : null;
    const views = typeof item.post?.metrics?.views === 'number' && Number.isFinite(item.post.metrics.views) ? item.post.metrics.views : null;
    const srr = typeof item.srr === 'number' && Number.isFinite(item.srr) ? item.srr : 0;
    const spr = typeof item.sharesPerReach === 'number' && Number.isFinite(item.sharesPerReach) ? item.sharesPerReach : 0;

    let outlier = 1;
    if (views !== null && typeof medianViews === 'number' && medianViews > 0) {
      outlier = Math.min(views / medianViews, 5);
    } else if (reach !== null && typeof medianReach === 'number' && medianReach > 0) {
      outlier = Math.min(reach / medianReach, 5);
    }

    // Balance: distribución real (outlier) + guardados (SRR) + compartidos (Sends/Reach x2)
    return Number((outlier * 2 + srr + spr * 2).toFixed(4));
  }

  /**
   * Comprueba si un post medido cumple el umbral mínimo de alcance (>= 20)
   * y antigüedad (>= 24h si tiene publishedAt) para evitar sesgos de muestra diminuta.
   */
  _isEligibleForRanking(item, nowMs = Date.now()) {
    const reach = item.post?.metrics?.reach;
    if (typeof reach === 'number' && Number.isFinite(reach) && reach < 20) {
      return false;
    }
    const publishedStr = item.post?.publishedTo?.instagram || item.post?.publishedAt;
    if (publishedStr) {
      const publishedMs = new Date(publishedStr).getTime();
      if (Number.isFinite(publishedMs)) {
        const ageHours = (nowMs - publishedMs) / (1000 * 60 * 60);
        if (ageHours >= 0 && ageHours < 24) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Compara dos items medidos para ranking de rendimiento.
   */
  _comparePerformanceDesc(a, b, medianReach = null, medianViews = null) {
    const aScore = this._computePerformanceScore(a, medianReach, medianViews);
    const bScore = this._computePerformanceScore(b, medianReach, medianViews);
    if (bScore !== aScore) return bScore - aScore;

    const aReach = typeof a.post?.metrics?.reach === 'number' && Number.isFinite(a.post.metrics.reach) ? a.post.metrics.reach : -1;
    const bReach = typeof b.post?.metrics?.reach === 'number' && Number.isFinite(b.post.metrics.reach) ? b.post.metrics.reach : -1;
    if (bReach !== aReach) return bReach - aReach;

    const aViews = typeof a.post?.metrics?.views === 'number' && Number.isFinite(a.post.metrics.views) ? a.post.metrics.views : -1;
    const bViews = typeof b.post?.metrics?.views === 'number' && Number.isFinite(b.post.metrics.views) ? b.post.metrics.views : -1;
    return bViews - aViews;
  }

  /**
   * Calcula agregaciones (totales, promedios, medianas, top/bottom performers y muestra mínima)
   * para una colección de posts clasificados.
   * @param {Array<object>} items - Lista de posts enriquecidos.
   * @returns {object} Métricas agregadas del grupo.
   */
  _aggregateGroup(items) {
    const totalPosts = items.length;
    const measuredItems = items.filter(i => i.isMeasured);
    const measuredPosts = measuredItems.length;
    const pendingMetricsPosts = totalPosts - measuredPosts;

    // Promedio y mediana de reach: solo posts con reach numérico >= 0
    const reachValues = items
      .map(i => i.post?.metrics?.reach)
      .filter(r => typeof r === 'number' && Number.isFinite(r) && r >= 0);

    const averageReach = reachValues.length > 0
      ? Number((reachValues.reduce((acc, v) => acc + v, 0) / reachValues.length).toFixed(1))
      : null;

    const medianReach = this._calculateMedian(reachValues);

    // Mediana de views: solo posts con views numérico >= 0
    const viewsValues = items
      .map(i => i.post?.metrics?.views)
      .filter(v => typeof v === 'number' && Number.isFinite(v) && v >= 0);

    const medianViews = this._calculateMedian(viewsValues);

    // Promedio de saved: solo posts con saved numérico >= 0
    const savedValues = items
      .map(i => i.post?.metrics?.saved)
      .filter(s => typeof s === 'number' && Number.isFinite(s) && s >= 0);

    const averageSaved = savedValues.length > 0
      ? Number((savedValues.reduce((acc, v) => acc + v, 0) / savedValues.length).toFixed(1))
      : null;

    // Promedio de SRR: solo de posts medidos con SRR calculable
    const srrValues = items
      .map(i => i.srr)
      .filter(s => typeof s === 'number' && Number.isFinite(s));

    const averageSRR = srrValues.length > 0
      ? Number((srrValues.reduce((acc, v) => acc + v, 0) / srrValues.length).toFixed(2))
      : null;

    // Promedio de Shares-to-Reach (%)
    const sharesPerReachValues = items
      .map(i => i.sharesPerReach)
      .filter(s => typeof s === 'number' && Number.isFinite(s));

    const averageSharesPerReach = sharesPerReachValues.length > 0
      ? Number((sharesPerReachValues.reduce((acc, v) => acc + v, 0) / sharesPerReachValues.length).toFixed(2))
      : null;

    // Promedio de Likes-to-Reach (%)
    const likesPerReachValues = items
      .map(i => i.likesPerReach)
      .filter(s => typeof s === 'number' && Number.isFinite(s));

    const averageLikesPerReach = likesPerReachValues.length > 0
      ? Number((likesPerReachValues.reduce((acc, v) => acc + v, 0) / likesPerReachValues.length).toFixed(2))
      : null;

    // Top performer (retrocompatible): post medido con mayor SRR
    let topPerformer = null;
    const itemsWithSRR = items.filter(i => typeof i.srr === 'number' && Number.isFinite(i.srr));
    if (itemsWithSRR.length > 0) {
      itemsWithSRR.sort((a, b) => b.srr - a.srr);
      const best = itemsWithSRR[0];
      topPerformer = {
        id: best.post.id,
        format: best.format,
        srr: best.srr,
        reach: best.post.metrics?.reach ?? null,
        saved: best.post.metrics?.saved ?? null,
        hypothesis: best.post.hypothesis || null,
        briefing: best.post.briefing || null,
        publishedAt: best.post.publishedAt || null
      };
    }

    // Top 3 y Bottom 3 sobre posts medidos elegibles (reach >= 20 y >= 24h si hay muestra elegible)
    const eligibleItems = measuredItems.filter(item => this._isEligibleForRanking(item));
    const rankingPool = eligibleItems.length > 0 ? eligibleItems : measuredItems;
    const rankedDesc = [...rankingPool].sort((a, b) => this._comparePerformanceDesc(a, b, medianReach, medianViews));
    const topPerformers = rankedDesc.slice(0, 3).map(item => this._formatPerformer(item));
    const bottomPerformers = [...rankedDesc].reverse().slice(0, 3).map(item => this._formatPerformer(item));

    const minSampleSize = MIN_SAMPLE_SIZE;
    const minSampleReached = measuredPosts >= minSampleSize;
    const auditNotes = [];
    if (!minSampleReached) {
      auditNotes.push(
        `Muestra insuficiente (${measuredPosts}/${minSampleSize} posts medidos): recopila al menos ${minSampleSize} publicaciones con métricas antes de extraer reglas de optimización definitivas.`
      );
    }
    const excludedCount = measuredItems.length - eligibleItems.length;
    if (eligibleItems.length > 0 && excludedCount > 0) {
      auditNotes.push(
        `${excludedCount} post(s) reciente(s) o con alcance < 20 excluidos del ranking Top/Bottom para evitar sesgos de muestra pequeña.`
      );
    }

    return {
      totalPosts,
      measuredPosts,
      pendingMetricsPosts,
      averageReach,
      medianReach,
      medianViews,
      averageSaved,
      averageSRR,
      averageSharesPerReach,
      averageLikesPerReach,
      topPerformer,
      topPerformers,
      bottomPerformers,
      minSampleSize,
      minSampleReached,
      auditNotes
    };
  }

  /**
   * Analiza el historial de posts clasificando por formato, pilar, fórmula de gancho
   * y rendimiento empírico.
   *
   * @param {Array<object>} posts - Lista de publicaciones a evaluar.
   * @returns {object} Agregados globales, por formato, por pilar, por gancho y detalle de posts.
   */
  analyzeExperiments(posts) {
    const rawPosts = Array.isArray(posts) ? posts : [];
    // Filtrar posts que sean objetos válidos con id
    const validPosts = rawPosts.filter(p => p && typeof p === 'object' && p.id);

    // Enriquecer cada post
    const enriched = validPosts.map(post => {
      const format = this.resolvePostFormat(post);
      const isMeasured = this.isPostMeasured(post);
      const srr = isMeasured ? this.calculateSRR(post.metrics?.saved, post.metrics?.reach) : null;
      const sharesPerReach = isMeasured ? this.calculateSharesPerReach(post.metrics?.shares, post.metrics?.reach) : null;
      const likesPerReach = isMeasured ? this.calculateLikesPerReach(post.metrics?.likes, post.metrics?.reach) : null;
      const avgWatch = post.metrics?.avg_watch_time;
      const durationSec = post.experimentMeta?.durationSec ?? post.durationSec ?? null;
      const retentionRatio = isMeasured ? this.calculateRetentionRatio(avgWatch, durationSec) : null;

      const rawPillar = post.experimentMeta?.pillar ?? post.pillar ?? null;
      const pillar = (typeof rawPillar === 'string' && rawPillar.trim()) ? rawPillar.trim() : null;

      const rawHook = post.experimentMeta?.hookFormulaId ?? post.hookFormulaId ?? null;
      const hookFormulaId = (typeof rawHook === 'string' && rawHook.trim()) ? rawHook.trim() : null;

      return {
        post,
        format,
        isMeasured,
        srr,
        sharesPerReach,
        likesPerReach,
        retentionRatio,
        pillar,
        hookFormulaId
      };
    });

    // Desglose por formato
    const byFormat = {};
    for (const fmt of SUPPORTED_FORMATS) {
      const formatItems = enriched.filter(e => e.format === fmt);
      byFormat[fmt] = this._aggregateGroup(formatItems);
    }

    // Desglose por pilar
    const byPillar = {};
    const pillarGroups = new Map();
    for (const item of enriched) {
      if (!item.pillar) continue;
      if (!pillarGroups.has(item.pillar)) pillarGroups.set(item.pillar, []);
      pillarGroups.get(item.pillar).push(item);
    }
    for (const [pillarKey, items] of pillarGroups.entries()) {
      byPillar[pillarKey] = this._aggregateGroup(items);
    }

    // Desglose por fórmula de gancho
    const byHookFormula = {};
    const hookGroups = new Map();
    for (const item of enriched) {
      if (!item.hookFormulaId) continue;
      if (!hookGroups.has(item.hookFormulaId)) hookGroups.set(item.hookFormulaId, []);
      hookGroups.get(item.hookFormulaId).push(item);
    }
    for (const [hookKey, items] of hookGroups.entries()) {
      byHookFormula[hookKey] = this._aggregateGroup(items);
    }

    // Resumen global
    const globalSummary = this._aggregateGroup(enriched);

    // Lista detallada de posts
    const detailedPosts = enriched.map(e => ({
      id: e.post.id,
      format: e.format,
      hypothesis: e.post.hypothesis || null,
      experimentMeta: e.post.experimentMeta || null,
      metrics: e.post.metrics || null,
      srr: e.srr,
      sharesPerReach: e.sharesPerReach,
      likesPerReach: e.likesPerReach,
      retentionRatio: e.retentionRatio,
      outlierMultiple: e.isMeasured
        ? this.calculateOutlierMultiple(e.post.metrics?.reach, globalSummary.medianReach)
        : null,
      status: e.isMeasured ? 'measured' : 'pending_metrics',
      briefing: e.post.briefing || null,
      timestamp: e.post.timestamp || null,
      publishedAt: e.post.publishedAt || null
    }));

    return {
      summary: globalSummary,
      global: globalSummary,
      byFormat,
      byPillar,
      byHookFormula,
      posts: detailedPosts
    };
  }

  /**
   * Registra o actualiza la hipótesis editorial en una publicación.
   *
   * @param {string} postId - ID del post a actualizar.
   * @param {object} hypothesisData - Contiene angle obligatorio y campos opcionales.
   * @returns {object} Post actualizado.
   */
  setPostHypothesis(postId, hypothesisData) {
    if (!postId || typeof postId !== 'string') {
      const err = new Error('El ID de post es obligatorio y debe ser un string.');
      err.statusCode = 400;
      throw err;
    }

    if (!hypothesisData || typeof hypothesisData !== 'object' || Array.isArray(hypothesisData)) {
      const err = new Error('Los datos de hipótesis son inválidos o están ausentes.');
      err.statusCode = 400;
      throw err;
    }

    if (!hypothesisData.angle || typeof hypothesisData.angle !== 'string' || !hypothesisData.angle.trim()) {
      const err = new Error("El campo 'angle' es obligatorio y debe ser un texto no vacío.");
      err.statusCode = 400;
      throw err;
    }

    const allowedStatuses = ['active', 'validated', 'invalidated'];
    if (hypothesisData.status && !allowedStatuses.includes(hypothesisData.status)) {
      const err = new Error(`El campo 'status' debe ser uno de: ${allowedStatuses.join(', ')}.`);
      err.statusCode = 400;
      throw err;
    }

    const posts = this.postService.getAll();
    const existingPost = posts.find(p => p.id === postId);
    if (!existingPost) {
      const err = new Error(`Post con ID '${postId}' no encontrado.`);
      err.statusCode = 404;
      throw err;
    }

    const hypothesis = {
      angle: hypothesisData.angle.trim(),
      expectedOutcome: (typeof hypothesisData.expectedOutcome === 'string' && hypothesisData.expectedOutcome.trim())
        ? hypothesisData.expectedOutcome.trim()
        : null,
      notes: (typeof hypothesisData.notes === 'string' && hypothesisData.notes.trim())
        ? hypothesisData.notes.trim()
        : null,
      status: hypothesisData.status || existingPost.hypothesis?.status || 'active',
      createdAt: existingPost.hypothesis?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const updated = this.postService.update(postId, { hypothesis });
    return updated;
  }

  /**
   * Evalúa automáticamente las hipótesis activas de posts publicados con >= 72h
   * y alcance >= 20 comparándolos contra la mediana real de la cuenta/formato.
   * Marca cada hipótesis como 'validated' o 'invalidated' con learningNote.
   *
   * @param {Date|string} [now]
   * @returns {{ evaluated: number, validated: number, invalidated: number, skipped: number }}
   */
  evaluateActiveHypotheses(now = new Date()) {
    const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
    const posts = this.postService.getAll();
    const analysis = this.analyzeExperiments(posts);

    let evaluated = 0;
    let validated = 0;
    let invalidated = 0;
    let skipped = 0;

    for (const post of posts) {
      if (!post || !post.id || !post.hypothesis || typeof post.hypothesis !== 'object') continue;
      const currentStatus = post.hypothesis.status || 'active';
      if (currentStatus !== 'active') continue;

      if (!this.isPostMeasured(post)) {
        skipped++;
        continue;
      }

      const publishedStr = post.publishedTo?.instagram || post.publishedAt;
      if (!publishedStr) {
        skipped++;
        continue;
      }
      const publishedMs = new Date(publishedStr).getTime();
      if (!Number.isFinite(publishedMs)) {
        skipped++;
        continue;
      }
      const ageHours = (nowMs - publishedMs) / (1000 * 60 * 60);
      const reach = post.metrics?.reach;
      if (ageHours < 72 || typeof reach !== 'number' || !Number.isFinite(reach) || reach < 20) {
        skipped++;
        continue;
      }

      const format = this.resolvePostFormat(post);
      const fmtGroup = analysis.byFormat?.[format];
      const useFmtBaseline = fmtGroup && fmtGroup.measuredPosts >= MIN_SAMPLE_SIZE;
      const baseViews = (useFmtBaseline ? fmtGroup.medianViews : analysis.summary?.medianViews) || 0;
      const baseReach = (useFmtBaseline ? fmtGroup.medianReach : analysis.summary?.medianReach) || 0;
      const baseSRR = (useFmtBaseline ? fmtGroup.averageSRR : analysis.summary?.averageSRR) || 0;

      const views = typeof post.metrics?.views === 'number' && Number.isFinite(post.metrics.views) ? post.metrics.views : 0;
      const shares = typeof post.metrics?.shares === 'number' && Number.isFinite(post.metrics.shares) ? post.metrics.shares : 0;
      const srr = this.calculateSRR(post.metrics?.saved, reach) || 0;
      const spr = this.calculateSharesPerReach(shares, reach) || 0;
      const skipRate = typeof post.metrics?.skip_rate === 'number' && Number.isFinite(post.metrics.skip_rate) ? post.metrics.skip_rate : null;
      const avgWatchMs = typeof post.metrics?.avg_watch_time === 'number' && Number.isFinite(post.metrics.avg_watch_time) ? post.metrics.avg_watch_time : null;

      let isWinner = false;
      if (format === 'reel') {
        isWinner =
          (skipRate !== null && skipRate < 70) ||
          (avgWatchMs !== null && avgWatchMs >= 6000) ||
          shares > 0 ||
          (baseViews > 0 && views >= baseViews * 1.2);
      } else {
        isWinner =
          (baseViews > 0 && views >= baseViews * 1.15) ||
          (baseReach > 0 && reach >= baseReach * 1.15) ||
          (baseSRR > 0 && srr >= baseSRR * 1.15) ||
          spr >= 1.0;
      }

      const nextStatus = isWinner ? 'validated' : 'invalidated';
      const watchPart = avgWatchMs !== null ? `, watch=${(avgWatchMs / 1000).toFixed(1)}s` : '';
      const skipPart = skipRate !== null ? `, skip=${skipRate}%` : '';
      const learningNote = `${isWinner ? 'Validada' : 'Invalidada'} auto (${Math.round(ageHours)}h): views=${views}, reach=${reach}, SRR=${srr}%, shares=${shares}${watchPart}${skipPart}.`;

      const updatedHypothesis = {
        ...post.hypothesis,
        angle: post.hypothesis.angle || post.experimentMeta?.angle || 'general',
        status: nextStatus,
        learningNote,
        evaluatedAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString()
      };

      this.postService.update(post.id, { hypothesis: updatedHypothesis });
      evaluated++;
      if (isWinner) validated++;
      else invalidated++;
    }

    return { evaluated, validated, invalidated, skipped };
  }
}

const defaultExperimentService = new ExperimentService();
defaultExperimentService.ExperimentService = ExperimentService;
module.exports = defaultExperimentService;
