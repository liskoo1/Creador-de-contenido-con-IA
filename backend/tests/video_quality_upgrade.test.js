const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { SfxService } = require('../services/sfxService');
const bgmService = require('../services/bgmService');
const { buildApproximateCaptions } = require('../services/ttsService');
const videoService = require('../services/videoService');
const orchestrator = require('../core/AgentOrchestrator');

describe('VIDEO-UPGRADE-001: Calidad Pro HelpMeAgro (SFX, Edge-TTS, FFmpeg, Remotion Motion Graphics)', () => {
  test('1) SfxService genera WAV PCM válidos (whoosh, pop, chime) y URLs locales localhost', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfx-test-'));
    try {
      const svc = new SfxService(tmpDir);
      const urls = svc.getSfxUrls(3001);
      assert.equal(urls.whoosh, 'http://localhost:3001/sfx/whoosh.wav');
      assert.equal(urls.pop, 'http://localhost:3001/sfx/pop.wav');
      assert.equal(urls.chime, 'http://localhost:3001/sfx/chime.wav');

      for (const name of ['whoosh.wav', 'pop.wav', 'chime.wav']) {
        const p = path.join(tmpDir, name);
        assert.equal(fs.existsSync(p), true, `${name} debe existir`);
        const buf = fs.readFileSync(p);
        assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
        assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
        assert.ok(buf.length > 4000, `${name} debe tener audio real`);
      }
    } finally {
      for (const name of ['whoosh.wav', 'pop.wav', 'chime.wav']) {
        const p = path.join(tmpDir, name);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
      if (fs.existsSync(tmpDir)) fs.rmdirSync(tmpDir);
    }
  });

  test('2) bgmService.toPublicUrl usa siempre localhost por defecto aunque SERVER_URL sea externo (fix IIS 404)', () => {
    const prevServerUrl = process.env.SERVER_URL;
    const prevPort = process.env.PORT;
    try {
      process.env.SERVER_URL = 'https://mcp.helpmeagro.online';
      process.env.PORT = '3001';
      const url = bgmService.toPublicUrl('/fake/path/calm-fields.mp3');
      assert.equal(url, 'http://localhost:3001/bgm/calm-fields.mp3');
    } finally {
      if (prevServerUrl === undefined) delete process.env.SERVER_URL;
      else process.env.SERVER_URL = prevServerUrl;
      if (prevPort === undefined) delete process.env.PORT;
      else process.env.PORT = prevPort;
    }
  });

  test('3) buildApproximateCaptions reparte timestamps ordenados y válidos por palabra', () => {
    const caps = buildApproximateCaptions('El calabacín sube a 1,31 euros en Almería', 4500, 150);
    assert.equal(caps.length, 8);
    assert.equal(caps[0].text, 'El');
    assert.equal(caps[1].text, ' calabacín');
    for (let i = 0; i < caps.length; i++) {
      assert.ok(caps[i].endMs > caps[i].startMs, 'endMs debe ser mayor que startMs');
      if (i > 0) {
        assert.ok(caps[i].startMs >= caps[i - 1].endMs, 'timestamps deben ir en orden creciente');
      }
    }
  });

  test('4) videoService._toLocalRemotionUrl normaliza rutas /output/ externas a localhost', () => {
    const prevPort = process.env.PORT;
    try {
      process.env.PORT = '3001';
      assert.equal(
        videoService._toLocalRemotionUrl('https://mcp.helpmeagro.online/output/poe/img1.png'),
        'http://localhost:3001/output/poe/img1.png'
      );
      assert.equal(
        videoService._toLocalRemotionUrl('/output/poe/img2.png'),
        'http://localhost:3001/output/poe/img2.png'
      );
    } finally {
      if (prevPort === undefined) delete process.env.PORT;
      else process.env.PORT = prevPort;
    }
  });

  test('5) AgentOrchestrator._parseAndValidateScenes preserva statBadge, ctaBadge, brandTag, voiceOver y estilos HelpMeAgro', () => {
    const parsed = orchestrator._parseAndValidateScenes({
      scenes: [
        {
          promptVisual: 'Close up of fresh zucchini crates in an Almeria greenhouse',
          title: 'CALABACÍN AL ALZA',
          subtitle: 'Pizarra de hoy',
          voiceOver: 'El calabacín fino sube hoy a uno con treinta y uno en Almería.',
          brandTag: 'MERCADO ALMERÍA',
          statBadge: { value: '1,31 €/kg', label: 'Calabacín fino', trend: 'up', compare: 'vs 0,62 € nov' },
          animationStyle: 'data-stat'
        },
        {
          promptVisual: 'Wide shot of greenhouse aisles in morning sunlight',
          title: 'COMPARA SUBASTAS',
          subtitle: 'HelpMeAgro app',
          voiceOver: 'Consulta las pizarras diarias antes de cortar.',
          ctaBadge: 'ENVÍALO POR WHATSAPP'
        }
      ]
    }, 'fallback');

    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].animationStyle, 'data-stat');
    assert.equal(parsed[0].statBadge.value, '1,31 €/kg');
    assert.equal(parsed[0].statBadge.trend, 'up');
    assert.equal(parsed[0].brandTag, 'MERCADO ALMERÍA');
    assert.match(parsed[0].voiceOver, /calabacín/i);
    assert.equal(parsed[1].animationStyle, 'cta-card');
    assert.equal(parsed[1].ctaBadge, 'ENVÍALO POR WHATSAPP');
  });

  test('6) SwarmReel.tsx, Root.tsx y AudioReel.tsx usan identidad HelpMeAgro, zona segura 9:16 y duración dinámica', () => {
    const swarmSrc = fs.readFileSync(path.join(__dirname, '../../video-engine/src/SwarmReel.tsx'), 'utf8');
    const rootSrc = fs.readFileSync(path.join(__dirname, '../../video-engine/src/Root.tsx'), 'utf8');
    const audioSrc = fs.readFileSync(path.join(__dirname, '../../video-engine/src/AudioReel.tsx'), 'utf8');

    // Sin cian neón ni morado genérico
    assert.doesNotMatch(swarmSrc, /#00f0ff/i);
    assert.doesNotMatch(swarmSrc, /#7b2fbe/i);
    assert.doesNotMatch(audioSrc, /#00f0ff/i);

    // Zona segura inferior >= 310px en ambos Reels
    assert.match(swarmSrc, /paddingBottom:\s*31[0-9]/);
    assert.match(audioSrc, /padding:\s*'180px 130px 315px 56px'/);

    // Subtítulos dinámicos, duración dinámica y SFX presentes
    assert.match(swarmSrc, /createTikTokStyleCaptions/);
    assert.match(swarmSrc, /calculateTotalSwarmFrames/);
    assert.match(swarmSrc, /sfxUrls/);
    assert.match(rootSrc, /calculateTotalSwarmFrames/);
  });

  test('7) bgmService.ensureTrack siempre devuelve cama musical válida (fallback integrado sin MP3 externos)', async () => {
    const prevKey = process.env.FREESOUND_API_KEY;
    try {
      delete process.env.FREESOUND_API_KEY;
      const track = await bgmService.ensureTrack('farm');
      assert.ok(track.absolutePath && fs.existsSync(track.absolutePath), 'Debe resolver un archivo de audio existente');
      assert.ok(fs.statSync(track.absolutePath).size > 10000, 'La pista BGM debe tener contenido de audio');
    } finally {
      if (prevKey === undefined) delete process.env.FREESOUND_API_KEY;
      else process.env.FREESOUND_API_KEY = prevKey;
    }
  });
});
