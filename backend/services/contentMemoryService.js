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
   * Genera el bloque de contexto de memoria histórica para inyectar en el prompt del planificador.
   * @returns {string} Texto formateado para el agente
   */
  formatMemoryForPlanner() {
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
