const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { assertWorkflowResult } = require('../services/workflowResultService');

// Execute real Express handlers with inert dependencies: no .env, sockets, cron or data writes.
function apiHarness(workflow) {
  const routes = new Map();
  const saved = [];
  const timers = [];
  const app = { use() {} };
  for (const method of ['get', 'post', 'put', 'delete', 'all']) {
    app[method] = (url, ...handlers) => routes.set(`${method.toUpperCase()} ${url}`, handlers.at(-1));
  }
  const noop = () => {};
  const express = Object.assign(() => app, { json: () => noop, urlencoded: () => noop, static: () => noop });
  const multer = Object.assign(() => ({ single: () => noop, array: () => noop }), { diskStorage: () => ({}) });
  const stubs = {
    express, cors: () => noop, path, fs: { existsSync: file => !file.endsWith('.env') },
    uuid: { v4: () => 'job-fixture' }, multer,
    './core/AgentOrchestrator': { runFullWorkflow: workflow, runAudioReelWorkflow: workflow },
    './services/knowledgeService': { getAllAsText: () => 'Fixture brand' },
    './services/postService': { save: post => { saved.push(post); return { ...post, id: 'post-fixture' }; } },
    './services/workflowResultService': { assertWorkflowResult },
    './routes/instagram': () => noop,
    './routes/businessContext': noop,
    './mcp/router': { createMcpRouter: () => ({ router: noop }) },
  };
  for (const name of ['geminiService', 'botStateService', 'publishingService', 'agroDataService',
    'agroImageService', 'productContextService', 'experimentService']) stubs[`./services/${name}`] = {};
  stubs['./automation/scheduler'] = {};
  stubs['./automation/instagramPublisher'] = {};
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8'), {
    module: mod,
    require(name) { assert.ok(Object.hasOwn(stubs, name), `Unexpected dependency: ${name}`); return stubs[name]; },
    __dirname: path.join(__dirname, '..'), process: { env: {} },
    console: { log: noop, warn: noop, error: noop },
    setTimeout(callback) { const timer = { callback }; timers.push(timer); return timer; },
    clearTimeout(timer) { timer.cleared = true; },
  }, { filename: 'server.js' });
  return {
    saved, timers,
    async create(body = { contentType: 'video', mediaType: 'video' }, audio = false) {
      let payload;
      await routes.get(`POST ${audio ? '/api/create-audio-reel' : '/api/create'}`)(
        { body: { briefing: 'Offline video fixture', ...body }, file: { path: 'fixture.wav', originalname: 'fixture.wav' } },
        { json(value) { payload = value; } });
      await new Promise(resolve => setImmediate(resolve));
      return payload;
    },
    status() {
      let value;
      routes.get('GET /api/status/:id')({ params: { id: 'job-fixture' } }, { json(data) { value = data; } });
      return value;
    },
  };
}

test('a rejected Swarm marks the API failed and never saves a post', async () => {
  const error = Object.assign(new Error('Faltan las escenas 1, 2 y 3.'), { code: 'VIDEO_SCENES_INCOMPLETE' });
  const api = apiHarness(async () => { throw error; });
  assert.equal((await api.create()).projectId, 'job-fixture');
  assert.equal(api.status().status, 'failed');
  assert.equal(api.status().errorCode, 'VIDEO_SCENES_INCOMPLETE');
  assert.equal(api.saved.length, 0);
});

test('API rejects resolved but missing, unsuccessful or mock final video', async () => {
  for (const video of [null, {}, { url: '  ' }, { url: '/output/clip.mp4', success: false }, { url: '/output/clip.mp4', mock: true }]) {
    const api = apiHarness(async () => ({ content: {}, visuals: [], video }));
    await api.create();
    assert.equal(api.status().status, 'failed');
    assert.equal(api.status().errorCode, 'VIDEO_RESULT_INVALID');
    assert.equal(api.saved.length, 0);
  }
});

test('a valid final video is saved once and marked completed', async () => {
  const api = apiHarness(async () => ({ content: {}, visuals: ['/output/final.mp4'], video: { url: '/output/final.mp4' } }));
  await api.create();
  assert.equal(api.status().status, 'completed');
  assert.equal(api.status().savedId, 'post-fixture');
  assert.equal(api.saved.length, 1);
  assert.equal(api.saved[0].video.url, '/output/final.mp4');
});

test('single images remain valid without video, but single video requests need video', async () => {
  for (const mediaType of ['image', 'video']) {
    const api = apiHarness(async () => ({ content: {}, visuals: ['/output/image.png'], video: null }));
    await api.create({ contentType: 'single', mediaType });
    assert.equal(api.status().status, mediaType === 'image' ? 'completed' : 'failed');
    assert.equal(api.saved.length, mediaType === 'image' ? 1 : 0);
  }
});

test('late success or rejection cannot overwrite timeout or persist a completed post', async () => {
  for (const rejectLate of [false, true]) {
    let finish, fail;
    const api = apiHarness(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
    await api.create();
    assert.equal(api.status().status, 'processing');
    api.timers[0].callback();
    if (rejectLate) fail(new Error('Late provider failure'));
    else finish({ content: {}, video: { url: '/output/late.mp4' } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(api.status().status, 'timeout');
    assert.equal(api.saved.length, 0);
  }
});

test('audio reel propagates failure and rejects missing final media, success still persists', async () => {
  for (const outcome of ['reject', 'empty', 'valid']) {
    const api = apiHarness(async () => {
      if (outcome === 'reject') throw new Error('Audio render failed');
      return { content: {}, visuals: [], video: outcome === 'valid' ? { url: '/output/audio.mp4' } : null };
    });
    await api.create({}, true);
    assert.equal(api.status().status, outcome === 'valid' ? 'completed' : 'failed');
    assert.equal(api.saved.length, outcome === 'valid' ? 1 : 0);
  }
});

test('frontend polling treats timeout and failure as terminal and never displays results', async () => {
  for (const status of ['failed', 'timeout']) {
    let tick, cleared = false;
    const states = [], alerts = [];
    const context = {
      document: { addEventListener() {} }, console,
      fetch: async () => ({ json: async () => ({ status, error: 'Fixture failure' }) }),
      setInterval(callback) { tick = callback; return 42; },
      clearInterval(id) { assert.equal(id, 42); cleared = true; },
      alert: message => alerts.push(message),
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/js/app.js'), 'utf8'), context);
    context.showLoader = () => {};
    context.updateStatus = (...args) => states.push(args);
    context.displayResults = () => assert.fail('Failed jobs must not display successful results');
    await context.pollStatus('job-fixture');
    await tick();
    assert.equal(cleared, true);
    assert.equal(states[0][1], 'failed');
    assert.equal(alerts.length, 1);
  }
});
