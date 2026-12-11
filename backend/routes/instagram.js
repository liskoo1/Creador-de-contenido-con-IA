const express = require('express');
const skills = require('../services/instagramSkillsService');

const ALLOWED_REPURPOSE_FORMATS = new Set(['carousel', 'reel', 'story', 'single']);
const ENGAGE_MODE_SKILLS = Object.freeze({
  comment: 'ig-comment',
  reply: 'ig-reply',
  dm: 'ig-dm'
});
const PROVIDER_ERROR_MSG = 'No se pudo generar el borrador. Revisa la configuración del proveedor e inténtalo de nuevo.';
const BUSY_ERROR_MSG = 'Hay un borrador en curso. Espera a que termine.';

function parseHookVariants(raw, maxCount) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const cleaned = raw.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const firstBracket = cleaned.indexOf('[');
    const start = firstBrace === -1 ? firstBracket : (firstBracket === -1 ? firstBrace : Math.min(firstBrace, firstBracket));
    if (start !== -1) {
      const isArray = cleaned[start] === '[';
      const lastClose = cleaned.lastIndexOf(isArray ? ']' : '}');
      if (lastClose > start) {
        try {
          parsed = JSON.parse(cleaned.substring(start, lastClose + 1));
        } catch {
          parsed = null;
        }
      }
    }
  }

  const list = Array.isArray(parsed)
    ? parsed
    : (Array.isArray(parsed?.variants) ? parsed.variants : []);

  return list
    .filter(item => item && typeof item === 'object' && !Array.isArray(item))
    .slice(0, maxCount)
    .map(item => ({
      hookFormulaId: item.hookFormulaId != null ? String(item.hookFormulaId).trim() : '',
      hookText: typeof item.hookText === 'string' ? item.hookText.trim() : '',
      angle: typeof item.angle === 'string' ? item.angle.trim() : '',
      hypothesis: typeof item.hypothesis === 'string' ? item.hypothesis.trim() : ''
    }))
    .filter(item => item.hookText.length > 0);
}

function isValidOptionalListOrText(value) {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.length <= 5000;
  if (Array.isArray(value)) {
    return value.length <= 20 && value.every(v => typeof v === 'string' && v.length <= 500);
  }
  return false;
}

function formatListOrText(value) {
  if (Array.isArray(value)) {
    const items = value.map(v => v.trim()).filter(Boolean);
    return items.length ? items.map((v, i) => `${i + 1}. ${v}`).join('\n') : '(no aportado)';
  }
  if (typeof value === 'string' && value.trim()) return value.trim();
  return '(no aportado)';
}

// Dependencies injected so HTTP behavior can be tested without models or cron jobs.
module.exports = function instagramRoutes({ generateText, getProductContext }) {
  const router = express.Router();
  let drafting = false;

  router.get('/skills', (req, res) => res.json({ skills: skills.list() }));

  router.post('/review-caption', (req, res) => {
    if (typeof req.body?.caption !== 'string' || req.body.caption.length > 20000) {
      return res.status(400).json({ error: 'Escribe un texto de hasta 20.000 caracteres.' });
    }
    res.json(skills.reviewCaption(req.body.caption));
  });

  router.post('/draft', async (req, res) => {
    const { skill, input } = req.body || {};
    if (!skills.list().some(x => x.id === skill) || typeof input !== 'string' ||
        !input.trim() || input.length > 20000) {
      return res.status(400).json({ error: 'Selecciona una tarea y aporta entre 1 y 20.000 caracteres.' });
    }
    if (drafting) return res.status(409).json({ error: BUSY_ERROR_MSG });
    drafting = true;
    try {
      const draft = await skills.draft({ skill, input, productContext: getProductContext(), generateText });
      res.json({ skill, draft });
    } catch {
      res.status(502).json({ error: PROVIDER_ERROR_MSG });
    } finally {
      drafting = false;
    }
  });

  router.post('/hook-variants', async (req, res) => {
    const { briefing, contentType = 'reel', count = 2 } = req.body || {};
    if (typeof briefing !== 'string' || !briefing.trim() || briefing.length > 20000) {
      return res.status(400).json({ error: 'Aporta un briefing válido de entre 1 y 20.000 caracteres.' });
    }
    if (typeof contentType !== 'string' || !contentType.trim() || contentType.length > 50) {
      return res.status(400).json({ error: 'El parámetro contentType debe ser un texto válido.' });
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 2 || count > 3) {
      return res.status(400).json({ error: 'El parámetro count debe ser un entero entre 2 y 3.' });
    }
    if (drafting) return res.status(409).json({ error: BUSY_ERROR_MSG });
    drafting = true;
    try {
      const references = await skills.context(['ig-reel']);
      const productContext = getProductContext() || '';
      const prompt = `${references}\n\nCONTEXTO DE PRODUCTO:\n${productContext}\n\n` +
        `TAREA: Genera exactamente ${count} variantes de gancho medibles para un contenido de tipo "${contentType.trim()}" ` +
        `basándote en el CATÁLOGO DE FÓRMULAS (hooks.json) y en el siguiente briefing.\n` +
        `BRIEFING:\n${briefing.trim()}\n\n` +
        `Devuelve EXCLUSIVAMENTE un JSON válido (sin markdown ni texto extra) con esta estructura:\n` +
        `{\n` +
        `  "variants": [\n` +
        `    {\n` +
        `      "hookFormulaId": "id numérico o nombre exacto de la fórmula de hooks.json",\n` +
        `      "hookText": "gancho concreto en español listo para los primeros 2 segundos",\n` +
        `      "angle": "ángulo editorial principal",\n` +
        `      "hypothesis": "hipótesis editorial medible sin prometer resultados"\n` +
        `    }\n` +
        `  ]\n` +
        `}`;
      const raw = await generateText(prompt);
      const variants = parseHookVariants(raw, count);
      res.json({ success: true, variants, raw });
    } catch {
      res.status(502).json({ error: PROVIDER_ERROR_MSG });
    } finally {
      drafting = false;
    }
  });

  router.post('/repurpose', async (req, res) => {
    const {
      sourceText,
      sourceType = 'general',
      targetFormats = ['carousel', 'reel', 'story']
    } = req.body || {};

    if (typeof sourceText !== 'string' || !sourceText.trim() || sourceText.length > 20000) {
      return res.status(400).json({ error: 'Aporta sourceText de entre 1 y 20.000 caracteres.' });
    }
    if (typeof sourceType !== 'string' || !sourceType.trim() || sourceType.length > 60) {
      return res.status(400).json({ error: 'El parámetro sourceType debe ser un texto válido.' });
    }
    if (!Array.isArray(targetFormats) || targetFormats.length === 0 ||
        !targetFormats.every(f => typeof f === 'string' && ALLOWED_REPURPOSE_FORMATS.has(f.trim().toLowerCase()))) {
      return res.status(400).json({ error: 'targetFormats debe ser un array no vacío con formatos válidos (carousel, reel, story, single).' });
    }
    if (drafting) return res.status(409).json({ error: BUSY_ERROR_MSG });
    drafting = true;
    try {
      const normalizedFormats = [...new Set(targetFormats.map(f => f.trim().toLowerCase()))];
      const formatInstructions = [];
      if (normalizedFormats.includes('carousel')) formatInstructions.push('- Carrusel educativo de 6 a 7 slides (portada con gancho, desarrollo paso a paso, cierre con CTA de guardado).');
      if (normalizedFormats.includes('reel')) formatInstructions.push('- Guion de Reel de 20 a 25 segundos (gancho visual y hablado en los primeros 2s, desarrollo y CTA único).');
      if (normalizedFormats.includes('story')) formatInstructions.push('- Secuencia de Story interactiva (encuesta, pregunta o caja de respuesta).');
      if (normalizedFormats.includes('single')) formatInstructions.push('- Post único con copy claro y CTA específico.');

      const input = `TIPO DE FUENTE: ${sourceType.trim()}\n` +
        `FORMATOS OBJETIVO: ${normalizedFormats.join(', ')}\n` +
        `ENTREGABLES SOLICITADOS (solo borradores, sin publicar):\n${formatInstructions.join('\n')}\n\n` +
        `CONTENIDO FUENTE:\n${sourceText.trim()}`;

      const draft = await skills.draft({
        skill: 'ig-repurpose',
        input,
        productContext: getProductContext(),
        generateText
      });
      res.json({ success: true, skill: 'ig-repurpose', draft });
    } catch {
      res.status(502).json({ error: PROVIDER_ERROR_MSG });
    } finally {
      drafting = false;
    }
  });

  router.post('/profile-audit', async (req, res) => {
    const { displayName, bio, pinnedPosts, highlights } = req.body || {};
    if (displayName !== undefined && (typeof displayName !== 'string' || displayName.length > 2000)) {
      return res.status(400).json({ error: 'El parámetro displayName debe ser un texto de hasta 2.000 caracteres.' });
    }
    if (bio !== undefined && (typeof bio !== 'string' || bio.length > 2000)) {
      return res.status(400).json({ error: 'El parámetro bio debe ser un texto de hasta 2.000 caracteres.' });
    }
    if (!isValidOptionalListOrText(pinnedPosts) || !isValidOptionalListOrText(highlights)) {
      return res.status(400).json({ error: 'pinnedPosts y highlights deben ser texto o listas de texto válidas.' });
    }
    const hasDisplayName = typeof displayName === 'string' && displayName.trim().length > 0;
    const hasBio = typeof bio === 'string' && bio.trim().length > 0;
    if (!hasDisplayName && !hasBio) {
      return res.status(400).json({ error: 'Aporta al menos displayName o bio para auditar el perfil.' });
    }
    if (drafting) return res.status(409).json({ error: BUSY_ERROR_MSG });
    drafting = true;
    try {
      const input = `AUDITORÍA DE CONVERSIÓN DE PERFIL PARA HELPMEAGRO:\n` +
        `NOMBRE VISIBLE (displayName): ${hasDisplayName ? displayName.trim() : '(no aportado)'}\n` +
        `BIOGRAFÍA (bio): ${hasBio ? bio.trim() : '(no aportada)'}\n` +
        `PUBLICACIONES FIJADAS (pinnedPosts):\n${formatListOrText(pinnedPosts)}\n` +
        `HISTORIAS DESTACADAS (highlights):\n${formatListOrText(highlights)}\n\n` +
        `Evalúa la conversión del perfil aplicando la rúbrica editorial (rubric.json) y propón mejoras concretas y accionables para HelpMeAgro.`;

      const draft = await skills.draft({
        skill: 'ig-profile',
        input,
        productContext: getProductContext(),
        generateText
      });
      res.json({ success: true, skill: 'ig-profile', draft });
    } catch {
      res.status(502).json({ error: PROVIDER_ERROR_MSG });
    } finally {
      drafting = false;
    }
  });

  router.post('/engage-draft', async (req, res) => {
    const { mode, incomingText, context = '' } = req.body || {};
    const normalizedMode = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
    const skill = Object.hasOwn(ENGAGE_MODE_SKILLS, normalizedMode) ? ENGAGE_MODE_SKILLS[normalizedMode] : null;
    if (!skill) {
      return res.status(400).json({ error: "El parámetro mode debe ser 'comment', 'reply' o 'dm'." });
    }
    if (typeof incomingText !== 'string' || !incomingText.trim() || incomingText.length > 10000) {
      return res.status(400).json({ error: 'Aporta incomingText de entre 1 y 10.000 caracteres.' });
    }
    if (context !== undefined && (typeof context !== 'string' || context.length > 10000)) {
      return res.status(400).json({ error: 'El parámetro context debe ser un texto de hasta 10.000 caracteres.' });
    }
    if (drafting) return res.status(409).json({ error: BUSY_ERROR_MSG });
    drafting = true;
    try {
      const input = `MODO DE INTERACCIÓN: ${mode.trim().toLowerCase()} (SOLO BORRADOR SUPERVISADO — NUNCA ENVIAR AUTOMÁTICAMENTE)\n` +
        `MENSAJE/COMENTARIO RECIBIDO:\n${incomingText.trim()}\n` +
        (context && context.trim() ? `\nCONTEXTO ADICIONAL:\n${context.trim()}\n` : '');

      const draft = await skills.draft({
        skill,
        input,
        productContext: getProductContext(),
        generateText
      });
      res.json({ success: true, skill, draft, draftOnly: true });
    } catch {
      res.status(502).json({ error: PROVIDER_ERROR_MSG });
    } finally {
      drafting = false;
    }
  });

  return router;
};
