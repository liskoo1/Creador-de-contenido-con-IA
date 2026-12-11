const postService = require('./postService');
const experimentService = require('./experimentService');
const geminiService = require('./geminiService');

class ContentMemoryService {
  constructor(customPostService = postService, customExpService = experimentService) {
    this.postService = customPostService;
    this.experimentService = customExpService;
  }

  /**
   * Obtiene el historial reciente de contenidos generados y publicados
   * para evitar repeticiones y aprender del rendimiento pasado.
   *
   * @param {number} limit - Número máximo de publicaciones a recordar
   * @returns {object} Memoria estructurada
   */
  getRecentMemory(limit = 25) {
    const allPosts = this.postService.getAll();
    const sorted = [...allPosts].sort((a, b) => (b.timestamp || b.id || 0) - (a.timestamp || a.id || 0));
    const recent = sorted.slice(0, limit);

    // Temas y conceptos recientes
    const coveredTopics = recent.map(p => {
      const topic = p.briefing || p.concept || p.content?.instagram?.copy?.substring(0, 100) || 'Contenido general';
      const angle = p.angle || p.hypothesis?.angle || 'general';
      const format = this.experimentService.resolvePostFormat(p);
      const date = p.timestamp ? new Date(p.timestamp).toLocaleDateString('es-ES') : 'reciente';
      return { id: p.id, topic, angle, format, date };
    });

    // Análisis de experimentos
    const analysis = this.experimentService.analyzeExperiments(allPosts);

    return {
      totalHistoricalPosts: allPosts.length,
      recentCoveredTopics: coveredTopics,
      topPerformer: analysis?.summary?.topPerformer || null,
      topPerformers: analysis?.summary?.topPerformers || [],
      bottomPerformers: analysis?.summary?.bottomPerformers || [],
      byFormat: analysis?.byFormat || {},
      byPillar: analysis?.byPillar || {},
      byHookFormula: analysis?.byHookFormula || {},
      summary: analysis?.summary || {}
    };
  }

  _formatGroupBreakdown(groupMap, label) {
    const entries = Object.entries(groupMap || {})
      .filter(([, stats]) => stats && stats.measuredPosts > 0);
    if (entries.length === 0) return '';

    const ranked = [...entries].sort(([, a], [, b]) => {
      const aSrr = typeof a.averageSRR === 'number' ? a.averageSRR : -1;
      const bSrr = typeof b.averageSRR === 'number' ? b.averageSRR : -1;
      if (bSrr !== aSrr) return bSrr - aSrr;
      const aReach = typeof a.averageReach === 'number' ? a.averageReach : -1;
      const bReach = typeof b.averageReach === 'number' ? b.averageReach : -1;
      return bReach - aReach;
    });

    let section = `\nDESGLOSE POR ${label} (ordenado de mejor a peor rendimiento):\n`;
    ranked.forEach(([key, stats], idx) => {
      const srrLabel = stats.averageSRR !== null && stats.averageSRR !== undefined ? `${stats.averageSRR}%` : 'N/A';
      const sharesLabel = stats.averageSharesPerReach !== null && stats.averageSharesPerReach !== undefined ? `${stats.averageSharesPerReach}%` : 'N/A';
      const reachLabel = stats.averageReach !== null && stats.averageReach !== undefined ? `${stats.averageReach}` : 'N/A';
      const sampleTag = stats.minSampleReached ? 'muestra suficiente' : `muestra baja: ${stats.measuredPosts}/${stats.minSampleSize || 4}`;
      section += `${idx + 1}. ${key}: SRR medio=${srrLabel} | Shares/Reach=${sharesLabel} | Reach medio=${reachLabel} (${sampleTag})\n`;
    });

    if (ranked.length >= 2) {
      const best = ranked[0][0];
      const worst = ranked[ranked.length - 1][0];
      section += `   -> Mejor ${label.toLowerCase()}: "${best}" | Peor ${label.toLowerCase()}: "${worst}"\n`;
    }

    return section;
  }

  /**
   * Construye directivas autónomas de exploración/explotación a partir de las métricas
   * reales de la cuenta (retención de Reels, compartidos, hipótesis validadas/invalidadas
   * y pilares/fórmulas aún sin probar) para que el planificador varíe sin supervisión.
   */
  buildAutonomousDirectives(allPosts, analysis) {
    const directives = [];
    const posts = Array.isArray(allPosts) ? allPosts : [];
    const summary = analysis?.summary || {};
    const byFormat = analysis?.byFormat || {};

    // 1. Diagnóstico real de retención en Reels
    const measuredReels = posts.filter(p => {
      const fmt = this.experimentService.resolvePostFormat(p);
      return fmt === 'reel' && this.experimentService.isPostMeasured(p) && (p.metrics?.reach ?? 0) >= 15;
    });
    const skipRates = measuredReels.map(p => p.metrics?.skip_rate).filter(v => typeof v === 'number' && Number.isFinite(v));
    const watchTimesSec = measuredReels
      .map(p => p.metrics?.avg_watch_time)
      .filter(v => typeof v === 'number' && Number.isFinite(v))
      .map(ms => ms / 1000);

    if (skipRates.length > 0 || watchTimesSec.length > 0) {
      const avgSkip = skipRates.length > 0
        ? Number((skipRates.reduce((a, b) => a + b, 0) / skipRates.length).toFixed(1))
        : null;
      const avgWatch = watchTimesSec.length > 0
        ? Number((watchTimesSec.reduce((a, b) => a + b, 0) / watchTimesSec.length).toFixed(2))
        : null;

      if ((avgSkip !== null && avgSkip > 75) || (avgWatch !== null && avgWatch < 6)) {
        directives.push(
          `ALERTA RETENCIÓN REELS (skip_rate medio=${avgSkip ?? 'N/A'}%, watch_time medio=${avgWatch ?? 'N/A'}s): ` +
          `PROHIBIDO abrir Reels vendiendo la app. Abre en el frame 0 con un dato económico concreto, plaga real de Almería o fecha límite normativa, ` +
          `mantén la duración en 15-18s y menciona HelpMeAgro solo en los últimos 3 segundos.`
        );
      }
    }

    // 2. Diagnóstico de viralidad / compartidos (Shares/Reach)
    if (typeof summary.averageSharesPerReach === 'number' && summary.averageSharesPerReach < 0.5 && (summary.measuredPosts || 0) >= 4) {
      directives.push(
        `BAJA TASA DE COMPARTIDOS (Shares/Reach=${summary.averageSharesPerReach}%): aplica la regla 70% valor práctico local / 30% producto. ` +
        `Al menos 2 piezas de la semana deben diseñarse para guardar y reenviar por WhatsApp/DM (carrusel checklist de 6-7 slides o alerta local accionable) con CTA explícita de guardar/compartir.`
      );
    }

    // 3. Comparativa real por formato (ej. si carruseles/noticias superan a Reels en alcance)
    const carouselMed = byFormat.carousel?.medianViews;
    const reelMed = byFormat.reel?.medianViews;
    if (typeof carouselMed === 'number' && typeof reelMed === 'number' && carouselMed > reelMed * 1.5) {
      directives.push(
        `DESEQUILIBRIO DE FORMATOS (mediana Views: carrusel=${carouselMed} vs reel=${reelMed}): mantén carruseles educativos de alta utilidad como base estable y experimenta en Reels con ángulos informativos/locales que ya funcionaron en noticias o carruseles.`
      );
    }

    // 4. Exploración autónoma de pilares y fórmulas de gancho aún sin probar
    const ALL_PILLARS = ['fitosanitarios', 'mercados-subastas', 'costes-albaranes', 'juridico', 'tecnico'];
    const testedPillars = new Set(Object.keys(analysis?.byPillar || {}));
    const untestedPillars = ALL_PILLARS.filter(p => !testedPillars.has(p));
    if (untestedPillars.length > 0) {
      directives.push(
        `EXPLORACIÓN DE PILARES PENDIENTES: incluye al menos 1-2 piezas esta semana sobre estos pilares aún sin métricas: ${untestedPillars.join(', ')}.`
      );
    }

    const HOOK_FORMULAS = ['hook-01-contrarian', 'hook-03-nobody-tells-you', 'hook-05-time-collapse', 'hook-08-cost-leak', 'hook-12-mistake', 'hook-19-deadline'];
    const testedHooks = new Set(Object.keys(analysis?.byHookFormula || {}));
    const untestedHooks = HOOK_FORMULAS.filter(h => !testedHooks.has(h));
    if (untestedHooks.length > 0) {
      directives.push(
        `EXPLORACIÓN DE FÓRMULAS DE GANCHO: asigna explícitamente un hookFormulaId distinto a cada pieza priorizando los no probados: ${untestedHooks.slice(0, 4).join(', ')}.`
      );
    }

    // 5. Aprendizaje de hipótesis evaluadas automáticamente
    const validatedHyps = posts.filter(p => p.hypothesis?.status === 'validated').slice(0, 3);
    const invalidatedHyps = posts.filter(p => p.hypothesis?.status === 'invalidated').slice(0, 3);
    if (validatedHyps.length > 0) {
      directives.push(
        `HIPÓTESIS VALIDADAS (ESCALAR/VARIAR): ${validatedHyps.map(p => `"${p.hypothesis.angle}" (${p.hypothesis.learningNote || 'ganadora'})`).join(' | ')}`
      );
    }
    if (invalidatedHyps.length > 0) {
      directives.push(
        `HIPÓTESIS INVALIDADAS (PIVOTAR/EVITAR): ${invalidatedHyps.map(p => `"${p.hypothesis.angle}" (${p.hypothesis.learningNote || 'bajo rendimiento'})`).join(' | ')}`
      );
    }

    return directives;
  }

  /**
   * Genera el bloque de contexto de memoria histórica para inyectar en el prompt del planificador.
   * @returns {string} Texto formateado para el agente
   */
  formatMemoryForPlanner() {
    const allPosts = this.postService.getAll();
    const memory = this.getRecentMemory(20);
    const summary = memory.summary || {};
    const measuredPosts = Number(summary.measuredPosts || 0);
    const minSampleSize = Number(summary.minSampleSize || 4);
    const minSampleReached = Boolean(summary.minSampleReached ?? (measuredPosts >= minSampleSize));

    let out = '\n=== MEMORIA DE CONTENIDO AYER Y HOY (ANTI-REPETICIÓN Y RENDIMIENTO) ===\n';

    if (memory.recentCoveredTopics.length > 0) {
      out += 'TEMAS Y ÁNGULOS RECIENTES TRATADOS (PROHIBIDO REPETIR O CLONAR ESTOS ENFOQUES):\n';
      memory.recentCoveredTopics.slice(0, 12).forEach((t, i) => {
        const cleanTopic = String(t.topic).replace(/\n/g, ' ').substring(0, 120);
        out += `${i + 1}. [Formato: ${t.format} | Ángulo: ${t.angle}] ${cleanTopic}\n`;
      });
    } else {
      out += 'No hay contenidos previos registrados en la memoria local.\n';
    }

    if (!minSampleReached) {
      out += `\nADVERTENCIA DE MUESTRA INSUFICIENTE (${measuredPosts}/${minSampleSize} posts medidos):
- Aún no se ha alcanzado el mínimo de ${minSampleSize} publicaciones con métricas reales.
- NO apliques reglas rígidas de optimización ni descartes formatos/pilares todavía; prioriza exploración equilibrada para reunir evidencia.\n`;
    } else {
      if (Array.isArray(memory.topPerformers) && memory.topPerformers.length > 0) {
        out += `\nTOP 3 PUBLICACIONES GANADORAS (EVIDENCIA REAL, n=${measuredPosts}):\n`;
        memory.topPerformers.slice(0, 3).forEach((p, i) => {
          const srrTxt = p.srr !== null && p.srr !== undefined ? `${p.srr}%` : 'N/A';
          const sharesTxt = p.sharesPerReach !== null && p.sharesPerReach !== undefined ? `${p.sharesPerReach}%` : 'N/A';
          const angleTxt = p.hypothesis?.angle || p.pillar || 'N/A';
          const hookTxt = p.hookFormulaId ? ` | Gancho: ${p.hookFormulaId}` : '';
          const briefTxt = p.briefing ? String(p.briefing).replace(/\n/g, ' ').substring(0, 80) : p.id;
          out += `${i + 1}. [${p.format}] SRR=${srrTxt} | Shares/Reach=${sharesTxt} | Reach=${p.reach ?? 'N/A'} | Pilar/Ángulo=${angleTxt}${hookTxt} — ${briefTxt}\n`;
        });
      }

      if (Array.isArray(memory.bottomPerformers) && memory.bottomPerformers.length > 0) {
        out += `\nBOTTOM 3 PUBLICACIONES CON PEOR RENDIMIENTO (EVITAR REPETIR PATRÓN):\n`;
        memory.bottomPerformers.slice(0, 3).forEach((p, i) => {
          const srrTxt = p.srr !== null && p.srr !== undefined ? `${p.srr}%` : 'N/A';
          const sharesTxt = p.sharesPerReach !== null && p.sharesPerReach !== undefined ? `${p.sharesPerReach}%` : 'N/A';
          const angleTxt = p.hypothesis?.angle || p.pillar || 'N/A';
          const hookTxt = p.hookFormulaId ? ` | Gancho: ${p.hookFormulaId}` : '';
          const briefTxt = p.briefing ? String(p.briefing).replace(/\n/g, ' ').substring(0, 80) : p.id;
          out += `${i + 1}. [${p.format}] SRR=${srrTxt} | Shares/Reach=${sharesTxt} | Reach=${p.reach ?? 'N/A'} | Pilar/Ángulo=${angleTxt}${hookTxt} — ${briefTxt}\n`;
        });
      }

      out += `\nREGLAS DE OPTIMIZACIÓN BASADAS EN EVIDENCIA (n=${measuredPosts} >= ${minSampleSize}):
- Replica las mecánicas de retención, formato y utilidad práctica del TOP 3 con temas nuevos y sin clonar el mismo ángulo.
- Evita repetir la estructura o enfoque de los contenidos del BOTTOM 3 salvo que propongas una hipótesis explícita de mejora.\n`;
    }

    const autonomousDirectives = this.buildAutonomousDirectives(allPosts, {
      summary: memory.summary,
      byFormat: memory.byFormat,
      byPillar: memory.byPillar,
      byHookFormula: memory.byHookFormula
    });
    if (autonomousDirectives.length > 0) {
      out += `\nDIRECTIVAS AUTÓNOMAS DE EXPERIMENTACIÓN (OBLIGATORIAS PARA ESTA SEMANA):\n`;
      autonomousDirectives.forEach((d, i) => {
        out += `${i + 1}. ${d}\n`;
      });
    }

    const pillarBreakdown = this._formatGroupBreakdown(memory.byPillar, 'PILARES');
    if (pillarBreakdown) out += pillarBreakdown;

    const hookBreakdown = this._formatGroupBreakdown(memory.byHookFormula, 'FÓRMULAS DE GANCHO');
    if (hookBreakdown) out += hookBreakdown;

    out += `\nDIRECTRICES DE INNOVACIÓN EDITORIAL:
1. Explora nuevos dolores del agricultor (gestión de cuadrillas, cuaderno de campo digital, fertirriego eficiente, inspecciones, control de costes en campaña).
2. Diversifica formatos: alterna carruseles de utilidad técnica con reels cortos de pantalla o reflexiones del sector.
=========================================================================\n`;

    return out;
  }

  /**
   * Investiga en internet con Grounding (Google Search) las tendencias y contenidos virales
   * del sector agrícola, agrotech y hortícola de España y Almería.
   *
   * @returns {Promise<string>} Resumen de tendencias extraídas en tiempo real
   */
  async searchMarketTrends() {
    try {
      console.log('\x1b[36m[ContentMemory] 🌐 Investigando tendencias y virales del sector agro en internet (Grounding)...\x1b[0m');
      const searchPrompt = `
Actúa como analista de tendencias e inteligencia de mercado para Helpmeagro en Instagram.
Investiga en la web en tiempo real:
1. ¿Cuáles son las noticias, debates, quejas o preocupaciones más candentes de los agricultores de invernadero en Almería y el campo español esta semana?
2. ¿Qué temas están funcionando mejor en redes sociales sobre Agrotech, gestión de explotaciones y digitalización agrícola?
3. ¿Qué virales, novedades de precios, plagas o normativas (cuaderno digital, inspecciones, costes de insumos) están comentando los horticultores?

Devuelve un resumen muy concreto de 4-5 puntos clave con hechos verificables y ángulos editoriales recomendados para publicaciones de alto impacto en Instagram.
`;

      const groundingResult = await geminiService.generateTextWithGrounding(
        searchPrompt,
        process.env.GEMINI_TEXT_GROUNDING_MODEL || 'gemini-3.8-flash'
      );

      return groundingResult || 'No se obtuvieron tendencias externas; recurriendo al contexto de marca Helpmeagro.';
    } catch (error) {
      console.warn('[ContentMemory] Error en la búsqueda de tendencias con Grounding:', error.message);
      return 'Búsqueda web temporalmente no disponible; aplicando mejores prácticas de Instagram y contexto de marca.';
    }
  }
}

const defaultContentMemoryService = new ContentMemoryService();
defaultContentMemoryService.ContentMemoryService = ContentMemoryService;
module.exports = defaultContentMemoryService;
