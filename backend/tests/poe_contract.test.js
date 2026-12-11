const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const snapshot = require('../../docs/workspace/evidence/POE-CATALOG-2026-12-11.json');
const current = snapshot.full1_2Descriptor;

function client(options = {}, env = {}, catalog = { data: [current] }) {
  const module = { exports: {} };
  const filename = path.resolve(__dirname, '../services/poeService.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports,
    __dirname: path.dirname(filename), URL, Buffer, AbortSignal, process: { env },
    console: { log() {}, warn() {}, error() {} },
    require(name) {
      if (name === 'fs') return { existsSync: () => true };
      if (['path', 'url'].includes(name)) return require(name);
      throw new Error('Unmocked import ' + name);
    }, fetch() { throw new Error('No global network allowed'); }
  });
  const requests = [];
  const service = new module.exports.PoeService({ apiKey: 'offline_fake_key', ...options, fetch: async (url, config) => {
    requests.push({ url, config });
    if (url.endsWith('/v1/models')) {
      if (catalog instanceof Error) throw catalog;
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => catalog };
    }
    if (url.endsWith('/usage/current_balance')) return { ok: true, status: 200, json: async () => ({ current_point_balance: 100000 }) };
    return { ok: false, status: 500, headers: { get: () => null } };
  } });
  return { service, requests };
}
const postCount = requests => requests.filter(r => r.config.method === 'POST').length;

test('default uses captured current model, permits one literal standard chat POST', async () => {
  const { service, requests } = client();
  const result = await service.generateVideo({ prompt: 'Public offline agricultural fixture', aspectRatio: '9:16', resolution: '720p', task: 'text_to_video' });
  assert.equal(service.defaultVideoModel, current.id);
  assert.equal(postCount(requests), 1);
  assert.deepEqual(requests.map(r => r.config.method), ['GET', 'GET', 'POST']);
  const request = requests.at(-1);
  assert.equal(request.url, 'https://api.poe.com/v1/chat/completions');
  assert.deepEqual(JSON.parse(request.config.body), { model: current.id, messages: [{ role: 'user', content: 'Public offline agricultural fixture' }], stream: false });
  assert.equal(result.requestedModel, current.id);
  assert.equal(result.appliedModel, current.id);
  assert.equal(result.appliedMedia, null);
  assert.equal(result.requestedMedia.resolution, '720p');
  assert.equal(result.outcomeUnknown, true);
});

test('constructor takes precedence over env, canonical ID used without spaces', async () => {
  const { service, requests } = client({ defaultVideoModel: '  GEMINI-OMNI-1.2-FLASH  ' }, { POE_VIDEO_MODEL: 'legacy' });
  const result = await service.generateVideo({ prompt: 'fixture' });
  assert.equal(result.requestedModel, 'GEMINI-OMNI-1.2-FLASH');
  assert.equal(result.appliedModel, current.id);
  assert.equal(JSON.parse(requests.at(-1).config.body).model, current.id);
  assert.equal(client({}, { POE_VIDEO_MODEL: 'custom-bot' }).service.defaultVideoModel, 'custom-bot');
});

test('explicit unavailable legacy model never falls back to default', async () => {
  const { service, requests } = client();
  const result = await service.generateVideo({ prompt: 'fixture', model: 'gemini-omni-1.1-flash' });
  assert.equal(result.code, 'POE_VIDEO_MODEL_UNAVAILABLE');
  assert.equal(result.requestedModel, 'gemini-omni-1.1-flash');
  assert.equal(result.appliedModel, null);
  assert.equal(result.outcomeUnknown, false);
  assert.equal(postCount(requests), 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].config.method, 'GET');
});

test('environment selection is applied and an empty env override never silently falls back', async () => {
  const selected = client({}, { POE_VIDEO_MODEL: ' GEMINI-OMNI-1.2-FLASH ' });
  assert.equal((await selected.service.generateVideo({ prompt: 'fixture' })).appliedModel, current.id);
  const empty = client({}, { POE_VIDEO_MODEL: '' });
  assert.equal((await empty.service.generateVideo({ prompt: 'fixture' })).code, 'POE_VIDEO_MODEL_INVALID');
  assert.equal(empty.requests.length, 0);
});

test('malformed catalogue JSON fails closed without exposing parse details', async () => {
  const { service } = client();
  let requests = 0;
  service.fetch = async () => { requests++; return { ok: true, status: 200, json: async () => { throw new Error('PRIVATE_JSON_MARKER'); } }; };
  const result = await service.generateVideo({ prompt: 'fixture' });
  assert.equal(result.code, 'POE_CATALOG_UNAVAILABLE');
  assert.equal(requests, 1);
  assert.ok(!JSON.stringify(result).includes('PRIVATE_JSON_MARKER'));
});

for (const model of ['', 'bad name', 123, null]) {
  test(`invalid configured model ${JSON.stringify(model)} sends no request`, async () => {
    const { service, requests } = client({ defaultVideoModel: model });
    assert.equal((await service.generateVideo({ prompt: 'fixture' })).code, 'POE_VIDEO_MODEL_INVALID');
    assert.equal(requests.length, 0);
  });
}

for (const catalog of [null, {}, { data: {} }, { data: [null] }, { data: [{ id: 1 }] }, new Error('PRIVATE_MARKER')]) {
  test(`invalid/unavailable catalogue ${JSON.stringify(catalog)} blocks before balance`, async () => {
    const { service, requests } = client({}, {}, catalog);
    const result = await service.generateVideo({ prompt: 'fixture' });
    assert.ok(['POE_CATALOG_INVALID', 'POE_CATALOG_UNAVAILABLE'].includes(result.code));
    assert.equal(result.stage, 'catalog');
    assert.equal(postCount(requests), 0);
    assert.equal(requests.length, 1);
    assert.ok(!JSON.stringify(result).includes('PRIVATE_MARKER'));
  });
}

for (const architecture of [undefined, {}, { input_modalities: ['video'], output_modalities: ['image'] }, { output_modalities: 'video' }]) {
  test('input video/image or malformed modality is never treated as video output', async () => {
    const { service, requests } = client({}, {}, { data: [{ id: current.id, architecture }] });
    assert.equal((await service.generateVideo({ prompt: 'fixture' })).code, 'POE_VIDEO_MODALITY_REQUIRED');
    assert.equal(postCount(requests), 0);
  });
}

for (const apiBase of ['https://api.poe.com', 'https://api.poe.com/', 'https://api.poe.com///', 'https://api.poe.com/v1', 'https://api.poe.com/v1///']) {
  test(`normalizes root or v1 base ${apiBase}`, async () => {
    const { service, requests } = client({ apiBase });
    await service.generateVideo({ prompt: 'fixture' });
    assert.deepEqual(requests.map(r => r.url), ['https://api.poe.com/v1/models', 'https://api.poe.com/usage/current_balance', 'https://api.poe.com/v1/chat/completions']);
  });
}

test('synthetic image reference remains a standard image_url attachment, no extra_body controls', async () => {
  const referenceImage = 'data:image/png;base64,OFFLINE_SYNTHETIC_REFERENCE';
  const { service, requests } = client();
  await service.generateVideo({ prompt: 'fixture', referenceImage });
  assert.deepEqual(JSON.parse(requests.at(-1).config.body), { model: current.id,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'fixture' }, { type: 'image_url', image_url: { url: referenceImage } }] }], stream: false });
});

test('catalogue HTTP failure is safe and submits no generation', async () => {
  const { service } = client();
  let requests = 0;
  service.fetch = async () => { requests++; return { ok: false, status: 503, headers: { get: () => null }, json: async () => { throw new Error('Do not read error body'); } }; };
  const result = await service.generateVideo({ prompt: 'fixture' });
  assert.equal(result.code, 'POE_CATALOG_UNAVAILABLE');
  assert.equal(result.httpStatus, 503);
  assert.equal(requests, 1);
});

test('case-insensitive duplicate catalog entries fail closed without balance or POST', async () => {
  const duplicateCatalog = {
    data: [
      { id: 'gemini-omni-1.2-flash', architecture: { output_modalities: ['video'] } },
      { id: 'Gemini-Omni-1.2-Flash', architecture: { output_modalities: ['video'] } }
    ]
  };
  const { service, requests } = client({}, {}, duplicateCatalog);
  const result = await service.generateVideo({ prompt: 'fixture' });
  assert.equal(result.code, 'POE_CATALOG_INVALID');
  assert.equal(result.stage, 'catalog');
  assert.equal(postCount(requests), 0);
  assert.equal(requests.length, 1);
});
