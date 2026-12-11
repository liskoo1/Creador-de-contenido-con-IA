const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Load actual classes, with imports/environment isolated: no .env, files, sockets or providers.
function load(relative, dependencies = {}) {
  const filename = path.join(__dirname, relative);
  const module = { exports: {} };
  const logs = [];
  const context = {
    module, exports: module.exports, __dirname: path.dirname(filename), Buffer, URL, AbortSignal,
    process: { env: {} }, Date, setTimeout,
    console: Object.fromEntries(['log', 'warn', 'error'].map(k => [k, (...args) => logs.push(args.join(' '))])),
    require(name) {
      if (Object.hasOwn(dependencies, name)) return dependencies[name];
      if (name === 'fs') return { existsSync: () => true };
      if (['path', 'url'].includes(name)) return require(name);
      throw new Error('Unmocked import: ' + name);
    },
    fetch() { throw new Error('Unexpected non-injected network'); }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  return { exported: module.exports, logs };
}
const { PoeService } = load('../services/poeService.js').exported;
const privateMarker = 'PRIVATE_PROVIDER_TRACE_NOT_FOR_PUBLIC';
function response(status, data = {}, requestId = 'req_offline_123') {
  return { status, ok: status >= 200 && status < 300,
    headers: { get: key => key === 'x-request-id' ? requestId : null },
    async text() { throw new Error('Provider body must not be read'); },
    async json() { return data; }
  };
}
function client(fetchImpl) {
  const requests = [];
  const service = new PoeService({ apiKey: 'offline_fake_key', fetch: async (...args) => {
    requests.push(args); return fetchImpl(...args);
  }});
  service.getBalance = async () => ({ success: true, balance: 100000 });
  service.getModelsCatalog = async () => ({ success: true, models: [{ id: 'gemini-omni-1.2-flash', architecture: { output_modalities: ['video'] } }] });
  return { service, requests };
}
function agent(service) {
  const { exported: Agent, logs } = load('../agents/Agent.js', {
    '../services/geminiService': {}, '../services/openaiService': {},
    '../services/poeService': service, '../core/SkillLoader': {},
    '../services/productContextService': {}, '../services/instagramSkillsService': {}
  });
  const worker = new Agent('OfflineVideo', 'unused', 'video');
  worker._backoff = async () => { throw new Error('Paid POST must not retry'); };
  return { worker, logs };
}
const videoContext = { is_pure_video_request: true, videoProvider: 'poe', aspectRatio: '9:16' };

for (const status of [400, 401, 402, 408, 429, 500, 503]) {
  test(`HTTP ${status}: structured failure survives Agent and exactly one generation POST`, async () => {
    const { service, requests } = client(() => response(status, { error: privateMarker }));
    const { worker, logs } = agent(service);
    await assert.rejects(worker.execute('offline prompt', videoContext), error => {
      assert.equal(error.provider, 'poe');
      assert.equal(error.httpStatus, status);
      assert.equal(error.requestId, 'req_offline_123');
      assert.equal(error.retryable, false);
      assert.equal(error.outcomeUnknown, status >= 500 || status === 408);
      assert.equal(error.stage, 'generation');
      assert.equal(error.operation, 'generateVideo');
      assert.equal(error.code, 'POE_HTTP_ERROR');
      assert.ok(error.elapsedMs >= 0);
      assert.ok(!JSON.stringify(error).includes(privateMarker));
      assert.ok(!error.message.includes(privateMarker));
      return true;
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0][1].method, 'POST');
    const payload = JSON.parse(requests[0][1].body);
    assert.equal(payload.model, 'gemini-omni-1.2-flash');
    assert.equal(payload.stream, false);
    assert.ok(!logs.join('').includes(privateMarker));
  });
}
for (const name of ['TimeoutError', 'AbortError', 'TypeError']) {
  test(`${name}: unknown outcome, no retry and no exception text leak`, async () => {
    const { service, requests } = client(() => { const error = new Error(privateMarker); error.name = name; throw error; });
    const { worker, logs } = agent(service);
    await assert.rejects(worker.execute('offline prompt', videoContext), error => {
      assert.equal(error.httpStatus, null);
      assert.equal(error.outcomeUnknown, true);
      assert.equal(error.retryable, false);
      assert.equal(error.code, name === 'TypeError' ? 'POE_NETWORK_ERROR' : 'POE_TIMEOUT');
      assert.ok(!error.message.includes(privateMarker));
      return true;
    });
    assert.equal(requests.length, 1);
    assert.ok(!logs.join('').includes(privateMarker));
  });
}
test('200 malformed JSON / missing media never becomes success or exposes response body', async () => {
  for (const badJson of [false, true]) {
    const { service, requests } = client(() => ({ ...response(200, { content: privateMarker }),
      ...(badJson ? { json: async () => { throw new Error(privateMarker); } } : {}) }));
    const result = await service.generateVideo({ prompt: 'offline prompt' });
    assert.equal(result.success, false);
    assert.equal(result.httpStatus, 200);
    assert.equal(result.outcomeUnknown, true);
    assert.equal(result.code, badJson ? 'POE_INVALID_RESPONSE' : 'POE_MEDIA_MISSING');
    assert.equal(result.rawResponse, undefined);
    assert.ok(!JSON.stringify(result).includes(privateMarker));
    assert.equal(requests.length, 1);
  }
});
test('post-generation download failure is a failure, never resubmits generation', async () => {
  const { service, requests } = client(() => response(200, { choices: [{ message: { content: 'https://example.test/clip.mp4' } }] }));
  service.downloadMediaFile = async () => { throw new Error(privateMarker); };
  const result = await service.generateVideo({ prompt: 'offline prompt' });
  assert.equal(result.code, 'POE_DOWNLOAD_FAILED');
  assert.equal(result.stage, 'download');
  assert.equal(result.outcomeUnknown, true);
  assert.equal(requests.length, 1);
  assert.ok(!JSON.stringify(result).includes(privateMarker));
});
test('image failure with a reference does not silently resend without the reference', async () => {
  const { service, requests } = client(() => response(500));
  const result = await service.generateImage({ prompt: 'offline prompt', referenceImage: 'https://example.test/ref.png' });
  assert.equal(result.success, false);
  assert.equal(result.retryable, false);
  assert.equal(requests.length, 1);
  assert.ok(JSON.parse(requests[0][1].body).messages[0].content.some(part => part.type === 'image_url'));
});
test('balance failure / insufficient balance / invalid prompt submit no POST', async () => {
  const { service, requests } = client(() => { throw new Error('No POST expected'); });
  for (const generate of ['generateImage', 'generateVideo']) {
    for (const balanceResult of [{ success: false, error: privateMarker }, { success: true, balance: NaN }, { success: true, balance: 0 }]) {
      service.getBalance = async () => balanceResult;
      const result = await service[generate]({ prompt: 'offline prompt' });
      assert.equal(result.stage, 'balance');
      assert.equal(result.outcomeUnknown, false);
      assert.equal(result.httpStatus, null);
      assert.ok(!JSON.stringify(result).includes(privateMarker));
    }
    const invalid = await service[generate]({ prompt: ' ' });
    assert.equal(invalid.stage, 'validation');
  }
  assert.equal(requests.length, 0);
});
test('request ID is optional and sanitized, never reflects injected key or arbitrary text', async () => {
  for (const requestId of [null, '<script>bad</script>', 'x'.repeat(129), 'req_offline_fake_key']) {
    const { service } = client(() => response(500, {}, requestId));
    assert.equal((await service.generateVideo({ prompt: 'offline prompt' })).requestId, null);
  }
});
test('balance HTTP diagnostics identify preflight and never call generation', async () => {
  const requests = [];
  const service = new PoeService({ apiKey: 'offline_fake_key', fetch: async (url, opts) => {
    requests.push({ url, method: opts.method }); return response(500);
  }});
  service.getModelsCatalog = async () => ({ success: true, models: [{ id: 'gemini-omni-1.2-flash', architecture: { output_modalities: ['video'] } }] });
  const result = await service.generateVideo({ prompt: 'offline prompt' });
  assert.equal(result.stage, 'balance');
  assert.equal(result.httpStatus, 500);
  assert.equal(result.requestId, 'req_offline_123');
  assert.equal(result.outcomeUnknown, false);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'GET');
});
test('valid successful video preserves current downstream contract (offline mocked file checks)', async () => {
  const { service, requests } = client(() => response(200, { choices: [{ message: { content: 'https://example.test/clip.mp4' } }] }));
  service.downloadMediaFile = async () => ({ localPath: '/offline/clip.mp4', publicUrl: '/output/clip.mp4' });
  service.inspectVideoFile = async () => ({ hasAudio: true, duration: 8, audioCodec: 'aac' });
  const result = await service.generateVideo({ prompt: 'offline prompt' });
  assert.equal(result.success, true);
  assert.equal(result.url, '/output/clip.mp4');
  assert.equal(result.duration, 8);
  assert.equal(result.engine, 'gemini-omni-poe');
  assert.equal(requests.length, 1);
});

test('Agent refuses mocked media and malformed URLs without treating fixtures as real generation', async () => {
  for (const result of [{ success: true, mock: true, url: '/output/fixture.mp4' },
    { success: true, url: '   ' }, { success: true, url: 123 }]) {
    let calls = 0;
    const { worker } = agent({ generateVideo: async () => { calls++; return result; } });
    await assert.rejects(worker.execute('offline prompt', videoContext), error => {
      assert.equal(error.retryable, false);
      if (result.mock) assert.match(error.message, /simulado/);
      return true;
    });
    assert.equal(calls, 1);
  }
});
