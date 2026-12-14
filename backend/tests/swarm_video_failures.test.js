const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');

// Every dependency is explicit: never import live services, credentials or data.
function loadIsolated(relative, mocks, transform = source => source) {
  const filename = path.resolve(__dirname, relative);
  const module = { exports: {} };
  const quietConsole = { log() {}, warn() {}, error() {} };
  const safeRequire = (name) => {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (['path', 'events', 'util'].includes(name)) return require(name);
    throw new Error(`Unexpected dependency: ${name}`);
  };
  vm.runInNewContext('(function(require,module,exports,__dirname,process,console){' +
    transform(fs.readFileSync(filename, 'utf8')) + '\n})', {}, { filename })(
    safeRequire, module, module.exports, path.dirname(filename), { env: {} }, quietConsole);
  return module.exports;
}

function fixture({ failed = [], invalid = {}, emptyPlan = false, renderError, rendered = { url: '/output/final.mp4' } } = {}) {
  const scenes = [1, 2, 3].map(n => ({ promptVisual: `scene-${n}-test`, spokenDialog: n === 2 ? null : 'Texto de prueba', title: `Titulo ${n}`, subtitle: '' }));
  const calls = { render: 0, clips: [], cleanup: 0 };
  const upstream = Object.assign(new Error('Poe HTTP 500'), { provider: 'poe', code: 'POE_HTTP_ERROR', httpStatus: 500, requestId: 'fixture-request', outcomeUnknown: true, rawResponse: 'must not propagate' });
  class FakeAgent {
    constructor(name, skill) { this.name = name; this.skill = skill; }
    async execute(input) {
      if (this.skill === 'video-orchestrator') return { scenes: emptyPlan ? [] : scenes };
      return { text: 'Photographic scene for a test business' };
    }
  }
  const renderer = {
    async renderSwarmReel(input) { calls.render++; calls.scenes = input; if (renderError) throw renderError; return rendered; },
    async renderAudioReel(input) { return this.renderSwarmReel(input); }
  };
  const audioData = { totalDuration: 24, scenes: scenes.map((s, i) => ({ transcript: 'Prueba', imagePrompt: s.promptVisual, startTime: i * 8, endTime: (i + 1) * 8 })) };
  const orchestrator = loadIsolated('../core/AgentOrchestrator.js', {
    fs: { existsSync: () => false }, '../agents/Agent': FakeAgent,
    '../services/knowledgeService': { getAllAsText: () => '', getImageAssets: () => [] },
    '../services/productContextService': { getMetadata: () => ({}), getAsPromptSection: () => '' },
    '../services/geminiService': { transcribeAndSegmentAudio: async () => audioData },
    '../services/videoService': renderer,
    '../services/bgmService': { pickMoodFromScenes: () => 'calm', ensureTrack: async () => ({}), resolveVolume: () => 0.2 },
    '../services/ttsService': { synthesizeSceneNarration: async () => null, buildApproximateCaptions: () => [] },
    '../services/sfxService': { getSfxUrls: () => null }
  });
  orchestrator.executeWithReview = async () => ({ instagram: { copy: 'Prueba.' } });
  orchestrator._generateVisualDirective = async () => ({});
  orchestrator._enrichVideoScenePrompt = async (scene) => ({ prompt: scene.promptVisual });
  orchestrator._optimizeScenePrompt = async (prompt) => prompt;
  orchestrator._cleanupFiles = () => { calls.cleanup++; };
  orchestrator.agents.editor.execute = async (prompt) => {
    const n = Number(prompt.match(/scene-(\d)/)?.[1] || 1);
    calls.clips.push(n);
    if (failed.includes(n)) throw upstream;
    return Object.hasOwn(invalid, n) ? invalid[n] : { url: `/output/clip-${n}.mp4`, hasAudio: n !== 2 };
  };
  orchestrator.executeVisualWithReview = async (worker, reviewer, prompt) => {
    const n = Number(prompt.match(/scene-(\d)/)?.[1] || 1);
    return Object.hasOwn(invalid, n) ? invalid[n] : { url: `/output/image-${n}.png` };
  };
  return { orchestrator, calls, upstream, run: (type = 'video', engine = 'remotion') => orchestrator.runFullWorkflow('Prueba', '', type, 'video', '9:16', [], 'reference', engine, 'poe', null, 'poe') };
}

for (const failed of [[1, 2, 3], [1], [2], [3]]) {
  test(`Swarm rejects missing clips ${failed} before rendering`, async () => {
    const f = fixture({ failed });
    await assert.rejects(f.run(), error => {
      assert.equal(error.code, 'VIDEO_SCENES_INCOMPLETE');
      assert.deepEqual(Array.from(error.failedScenes, s => s.scene).sort(), failed);
      assert.equal(error.cause, f.upstream);
      assert.equal(error.failedScenes[0].requestId, 'fixture-request');
      assert.equal(error.failedScenes[0].code, 'POE_HTTP_ERROR');
      assert.equal(error.failedScenes[0].rawResponse, undefined);
      assert.equal(error.httpStatus, 500);
      return true;
    });
    assert.equal(f.calls.render, 0);
    assert.equal(f.calls.cleanup, 0);
  });
}

test('Swarm rejects an empty plan before generating clips', async () => {
  const f = fixture({ emptyPlan: true });
  await assert.rejects(f.run(), { code: 'VIDEO_SCENES_INCOMPLETE' });
  assert.equal(f.calls.clips.length, 0);
  assert.equal(f.calls.render, 0);
});

for (const bad of [null, {}, { url: '   ' }, { success: false, url: '/output/bad.mp4' }, { mock: true, url: '/output/mock.mp4' }]) {
  test(`Swarm rejects invalid scene result ${JSON.stringify(bad)}`, async () => {
    const f = fixture({ invalid: { 2: bad } });
    await assert.rejects(f.run(), { code: 'VIDEO_SCENES_INCOMPLETE' });
    assert.equal(f.calls.render, 0);
  });
}

test('Swarm propagates render failure and preserves intermediates', async () => {
  const f = fixture({ renderError: new Error('render unavailable') });
  await assert.rejects(f.run(), /render unavailable/);
  assert.equal(f.calls.cleanup, 0);
});

for (const rendered of [null, {}, { url: ' ' }, { success: false, url: '/output/bad.mp4' }, { mock: true, url: '/output/mock.mp4' }]) {
  test(`Swarm rejects invalid render result ${JSON.stringify(rendered)}`, async () => {
    const f = fixture({ rendered });
    await assert.rejects(f.run(), { code: 'VIDEO_RESULT_INVALID' });
    assert.equal(f.calls.cleanup, 0);
  });
}

test('Swarm success preserves order, final URL and cleanup', async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.video.url, '/output/final.mp4');
  assert.deepEqual(Array.from(f.calls.scenes, s => s.url.match(/clip-(\d)/)[1]), ['1', '2', '3']);
  assert.equal(result.visuals.length, 1);
  assert.equal(f.calls.cleanup, 1);
});

test('Direct clip rejection and invalid response do not complete', async () => {
  await assert.rejects(fixture({ failed: [1] }).run('single', 'direct'), /Poe HTTP 500/);
  await assert.rejects(fixture({ invalid: { 1: {} } }).run('single', 'direct'), { code: 'VIDEO_RESULT_INVALID' });
  await assert.rejects(fixture({ invalid: { 1: { mock: true, url: '/output/mock.mp4' } } }).run('single', 'direct'), { code: 'VIDEO_RESULT_INVALID' });
  assert.equal((await fixture().run('single', 'direct')).video.url, '/output/clip-1.mp4');
});

test('Audio Reel does not complete when image, render or final URL is missing', async () => {
  for (const options of [{ invalid: { 2: null } }, { renderError: new Error('render unavailable') }, { rendered: {} }]) {
    const f = fixture(options);
    await assert.rejects(f.orchestrator.runAudioReelWorkflow('/tmp/fake.wav'));
    assert.equal(f.calls.cleanup, 0);
  }
  assert.equal((await fixture().orchestrator.runAudioReelWorkflow('/tmp/fake.wav')).video.url, '/output/final.mp4');
});

function renderFixture(t, { invalidIndex = -1, output = 'video', renderError } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-render-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const calls = { exec: 0 };
  const service = loadIsolated('../services/videoService.js', {
    fs, os: { tmpdir: () => tmp }, http: {}, https: {}, 'fluent-ffmpeg': () => {}, uuid: { v4: () => 'test' },
    child_process: { exec: (command, options, callback) => {
      calls.exec++;
      const file = command.match(/(?:SwarmReel|AudioReel) "([^"]+)"/)[1];
      if (output !== null) fs.writeFileSync(file, output);
      callback(renderError, '', '');
    } }
  }, source => source.replaceAll("path.resolve(__dirname, '../output', outputFilename)", "path.join(require('os').tmpdir(), outputFilename)"));
  service._validateSceneUrls = async scenes => ({ valid: [], invalid: invalidIndex < 0 ? [] : [{ index: invalidIndex }] });
  service.extractVideoThumbnail = async () => null;
  return { service, calls, tmp };
}

const renderScenes = [1, 2].map(n => ({ url: `http://localhost/clip-${n}.mp4`, imageUrl: `/image-${n}.png`, startTime: n - 1, endTime: n }));
for (const method of ['renderSwarmReel', 'renderAudioReel']) {
  test(`${method} aborts on any inaccessible input`, async t => {
    const f = renderFixture(t, { invalidIndex: 1 });
    await assert.rejects(f.service[method](renderScenes, 'audio.wav', 2));
    assert.equal(f.calls.exec, 0);
  });
  for (const output of [null, '']) {
    test(`${method} rejects exit zero without nonempty output (${output})`, async t => {
      const f = renderFixture(t, { output });
      await assert.rejects(f.service[method](renderScenes, 'audio.wav', 2), { code: 'VIDEO_RENDER_OUTPUT_MISSING' });
    });
  }
  test(`${method} returns valid final result and propagates command error`, async t => {
    const ok = renderFixture(t);
    assert.match((await ok.service[method](renderScenes, 'audio.wav', 2)).url, /\.mp4$/);
    const bad = renderFixture(t, { renderError: new Error('render command failed') });
    await assert.rejects(bad.service[method](renderScenes, 'audio.wav', 2), /render command failed/);
  });
}
