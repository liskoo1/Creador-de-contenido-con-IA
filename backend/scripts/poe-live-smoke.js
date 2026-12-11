#!/usr/bin/env node
'use strict';

// Explicit, one-shot integration check. Never imported by server.js or the test suite.
// Editorial/planner/brand/BGM inputs are fixed fixtures; Agent, Poe and Remotion run for real.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

const BACKEND = path.resolve(__dirname, '..');
const ENGINE = path.resolve(BACKEND, '../video-engine');
const RUNS = path.join(BACKEND, 'output/live-smoke');
const FFMPEG_DIR = path.join(ENGINE, 'node_modules/@remotion/compositor-win32-x64-msvc');
const PROMPT = 'Vertical cinematic documentary shot inside a clean Mediterranean greenhouse. Rows of healthy tomato plants, morning sunlight and subtle leaf movement. Slow stable forward camera movement. No people, no faces, no dialogue, no text, no logos. Eight second agricultural b-roll, realistic colours.';

function safeError(code) { return Object.assign(new Error(code), { code }); }
function safeMetadata(error) {
  const result = {};
  for (const key of ['code', 'provider', 'stage', 'httpStatus', 'status', 'requestId', 'retryable', 'outcomeUnknown', 'elapsedMs']) {
    const value = error?.[key];
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) result[key] = value;
    if (typeof value === 'string' && /^[A-Za-z0-9_.:\-]{1,160}$/.test(value)) result[key] = value;
  }
  return result;
}

function loadProduction(relative, overrides) {
  const filename = path.join(BACKEND, relative);
  const nativeRequire = createRequire(filename);
  const module = { exports: {} };
  const requireDependency = name => {
    if (Object.hasOwn(overrides, name)) return overrides[name];
    if (['path', 'fs', 'events'].includes(name)) return nativeRequire(name);
    throw safeError('SMOKE_UNEXPECTED_DEPENDENCY');
  };
  const quiet = { log() {}, warn() {}, error() {} };
  vm.runInNewContext('(function(require,module,exports,__dirname,process,console,setTimeout){' +
    fs.readFileSync(filename, 'utf8') + '\n})', {}, { filename })(
    requireDependency, module, module.exports, path.dirname(filename), process, quiet, setTimeout);
  return module.exports;
}

function preflight() {
  const ffmpeg = path.join(FFMPEG_DIR, 'ffmpeg.exe');
  const ffprobe = path.join(FFMPEG_DIR, 'ffprobe.exe');
  for (const file of [ffmpeg, ffprobe,
    path.join(ENGINE, 'node_modules/.bin/remotion.cmd'),
    path.join(ENGINE, 'node_modules/@remotion/cli/remotion-cli.js'),
    path.join(ENGINE, 'node_modules/.remotion/chrome-headless-shell/win64/chrome-headless-shell-win64/chrome-headless-shell.exe')]) {
    if (!fs.existsSync(file)) throw safeError('SMOKE_LOCAL_RUNTIME_MISSING');
  }
  for (const file of [ffmpeg, ffprobe]) execFileSync(file, ['-version'], { cwd: FFMPEG_DIR, stdio: 'pipe', windowsHide: true, timeout: 10000 });
  return { ffmpeg, ffprobe };
}

function serveClip(runDirectory) {
  return http.createServer((req, res) => {
    // Expose only newly generated clips in this run, never the app, manifests or other assets.
    const match = /^\/output\/poe\/(poe_[A-Za-z0-9_.-]+\.(?:mp4|webm|mov))$/.exec((req.url || '').split('?')[0]);
    if (!match || !['HEAD', 'GET'].includes(req.method)) { res.writeHead(404).end(); return; }
    const file = path.join(runDirectory, match[1]);
    let stat;
    try { stat = fs.statSync(file); } catch { res.writeHead(404).end(); return; }
    if (!stat.isFile() || !stat.size) { res.writeHead(404).end(); return; }
    let start = 0;
    let end = stat.size - 1;
    const range = req.headers.range;
    if (range) {
      const bounds = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (!bounds) { res.writeHead(416).end(); return; }
      start = Number(bounds[1]);
      end = bounds[2] ? Math.min(Number(bounds[2]), end) : end;
      if (start > end || start >= stat.size) { res.writeHead(416).end(); return; }
    }
    const headers = { 'Content-Type': file.endsWith('.webm') ? 'video/webm' : 'video/mp4', 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', 'Content-Length': end - start + 1 };
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  });
}

async function main(args = process.argv.slice(2)) {
  if (args.length !== 3 || args[0] !== '--live' || args[1] !== '--run-id' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(args[2])) {
    throw safeError('SMOKE_EXPLICIT_LIVE_AND_UUID_REQUIRED');
  }
  const runId = args[2].toLowerCase();
  const directory = path.join(RUNS, runId);
  fs.mkdirSync(RUNS, { recursive: true });
  fs.mkdirSync(directory); // exclusive run lock: rerunning this UUID always fails, even after a crash.
  const manifestPath = path.join(directory, 'diagnostic.json');
  const manifest = { runId, status: 'started', startedAt: new Date().toISOString(), generationPosts: 0,
    live: true, editorial: 'Fixed public agricultural b-roll fixture; no business data or editorial AI called.',
    fixtures: ['text', 'planner', 'brand', 'skills', 'bgm'], actual: ['Agent video', 'PoeService', 'AgentOrchestrator workflow', 'Remotion'],
    aspectRatio: '9:16', resolution: '720p', requests: [] };
  const save = () => {
    const temporary = manifestPath + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(manifest, null, 2));
    fs.renameSync(temporary, manifestPath);
  };
  save();
  const originalFetch = global.fetch;
  const originalConsole = { log: console.log, warn: console.warn, error: console.error };
  let server;
  try {
    const binaries = preflight(); // no paid request before installed local rendering/probe checks.
    // Read only into a temporary object; export only the single credential needed by this process.
    const dotenv = require('dotenv');
    const envFile = path.join(BACKEND, '.env');
    const localConfig = {};
    if (fs.existsSync(envFile)) dotenv.config({ path: envFile, processEnv: localConfig, quiet: true });
    const key = process.env.POE_API_KEY || localConfig.POE_API_KEY;
    if (!key?.trim()) throw safeError('SMOKE_POE_KEY_MISSING');
    server = serveClip(directory);
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    process.env.PORT = String(server.address().port);
    process.env.LOCAL_SERVER_URL = baseUrl;
    process.env.FFMPEG_PATH = binaries.ffmpeg;

    global.fetch = async (input, options = {}) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      const method = (options.method || 'GET').toUpperCase();
      if (method === 'POST') {
        if (url.origin !== 'https://api.poe.com' || url.pathname !== '/v1/chat/completions' || manifest.generationPosts !== 0) {
          throw safeError('SMOKE_SECOND_OR_UNEXPECTED_POST_BLOCKED');
        }
        // Cross-run lock is intentionally never released: a timeout/500 may still consume points.
        fs.writeFileSync(path.join(RUNS, '.paid-attempt.lock'), JSON.stringify({ runId, at: new Date().toISOString() }), { flag: 'wx' });
        manifest.generationPosts = 1;
        manifest.status = 'submitted';
        manifest.submittedAt = new Date().toISOString();
        save(); // durable before the actual request.
        const request = { operation: 'generateVideo', submittedAt: manifest.submittedAt };
        manifest.requests.push(request);
        const start = Date.now();
        try {
          // A redirected POST must never become an uncounted second paid request.
          const response = await originalFetch(input, { ...options, redirect: 'error' });
          request.httpStatus = response.status;
          const id = response.headers.get('x-request-id') || response.headers.get('request-id');
          if (id && /^[A-Za-z0-9_.:\-]{1,160}$/.test(id) && !id.includes(key.trim())) request.requestId = id;
          return response;
        } finally { request.elapsedMs = Date.now() - start; save(); }
      }
      if (method !== 'GET' || url.protocol !== 'https:') throw safeError('SMOKE_UNEXPECTED_NETWORK_OPERATION');
      return originalFetch(input, options); // balance and production media download; no response body logged.
    };
    console.log = console.warn = console.error = () => {}; // service logs may contain remote URLs; manifest is the only output.

    const { PoeService } = require('../services/poeService');
    const poe = new PoeService({ apiKey: key, apiBase: 'https://api.poe.com', outputDir: directory, serverUrl: baseUrl, fetch: global.fetch });
    const blocked = new Proxy({}, { get: () => () => { throw safeError('SMOKE_EXTRA_AI_CALL_BLOCKED'); } });
    const brand = { getMetadata: () => ({}), getAsPromptSection: () => '' };
    const RealAgent = loadProduction('agents/Agent.js', {
      '../services/poeService': poe, '../services/geminiService': blocked, '../services/openaiService': blocked,
      '../core/SkillLoader': blocked, '../services/productContextService': brand, '../services/instagramSkillsService': blocked
    });
    class FixtureAgent {
      constructor(name, skill, type) {
        if (type === 'video') return new RealAgent(name, skill, type);
        this.name = name;
        this.skill = skill;
      }
      async execute() {
        if (this.skill === 'video-orchestrator') return { characterProfile: null, mood: 'calm', visualDirective: {}, scenes: [{
          promptVisual: PROMPT, spokenDialog: null, title: 'INVERNADERO', subtitle: 'Prueba técnica', mood: 'calm', animationStyle: 'cinematic'
        }] };
        if (this.skill === 'content-reviewer') return { approved: true, score: 9, feedback: '' };
        if (this.skill === 'content-writer') return { instagram: { copy: 'Prueba técnica de generación agrícola. No publicar.' } };
        return { text: PROMPT };
      }
    }
    const ffmpeg = require('fluent-ffmpeg');
    ffmpeg.setFfmpegPath(binaries.ffmpeg);
    ffmpeg.setFfprobePath(binaries.ffprobe);
    const video = require('../services/videoService');
    const orchestrator = loadProduction('core/AgentOrchestrator.js', {
      '../agents/Agent': FixtureAgent, '../services/knowledgeService': { getAllAsText: () => '', getImageAssets: () => [] },
      '../services/productContextService': brand, '../services/geminiService': blocked, '../services/videoService': video,
      '../services/bgmService': { pickMoodFromScenes: () => 'calm', ensureTrack: async () => ({}), resolveVolume: () => 0 }
    });
    // Keep original downloaded clip as evidence; this is the only overridden workflow helper.
    orchestrator._cleanupFiles = () => {};
    const result = await orchestrator.runFullWorkflow('Prueba técnica agrícola de una escena sin personas.', '', 'video', 'video', '9:16', [], 'reference', 'remotion', 'poe', runId, 'poe');
    if (manifest.generationPosts !== 1 || !result?.video?.url) throw safeError('SMOKE_INVALID_FINAL_RESULT');
    const output = /^\/output\/([A-Za-z0-9_.-]+\.mp4)$/.exec(result.video.url);
    if (!output) throw safeError('SMOKE_INVALID_FINAL_PATH');
    const finalPath = path.join(BACKEND, 'output', output[1]);
    const finalCopy = path.join(directory, 'final.mp4');
    fs.copyFileSync(finalPath, finalCopy, fs.constants.COPYFILE_EXCL);
    const probe = JSON.parse(execFileSync(binaries.ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', finalCopy], {
      cwd: FFMPEG_DIR, encoding: 'utf8', windowsHide: true, timeout: 30000
    }));
    const stream = probe.streams?.find(s => s.codec_type === 'video');
    const duration = Number(probe.format?.duration);
    if (!stream || stream.width !== 1080 || stream.height !== 1920 || !Number.isFinite(duration) || duration <= 0) throw safeError('SMOKE_FINAL_PROBE_FAILED');
    const frameProbe = JSON.parse(execFileSync(binaries.ffprobe, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'json', finalCopy], {
      cwd: FFMPEG_DIR, encoding: 'utf8', windowsHide: true, timeout: 60000
    }));
    const readFrames = Number(frameProbe.streams?.[0]?.nb_read_frames);
    if (!Number.isFinite(readFrames) || readFrames <= 0) throw safeError('SMOKE_FINAL_DECODE_FAILED');
    manifest.status = 'succeeded';
    manifest.validation = { width: stream.width, height: stream.height, durationSeconds: duration, decoded: true };
    manifest.files = fs.readdirSync(directory).filter(name => /\.(mp4|webm|mov|jpg)$/.test(name));
    manifest.originalRender = `output/${output[1]}`;
  } catch (error) {
    manifest.status = 'failed';
    manifest.error = { code: 'SMOKE_FAILED', ...safeMetadata(error) };
    if (Array.isArray(error?.failedScenes)) manifest.failedScenes = error.failedScenes.map(scene => ({
      scene: Number(scene.scene), role: ['talking', 'broll', 'image'].includes(scene.role) ? scene.role : 'unknown', ...safeMetadata(scene)
    }));
    process.exitCode = 1;
  } finally {
    global.fetch = originalFetch;
    Object.assign(console, originalConsole);
    if (server) await new Promise(resolve => server.close(resolve));
    manifest.finishedAt = new Date().toISOString();
    save();
  }
  originalConsole.log(JSON.stringify({ runId, status: manifest.status, generationPosts: manifest.generationPosts,
    diagnostic: path.relative(BACKEND, manifestPath).replaceAll('\\', '/'), error: manifest.error || null }));
  return manifest;
}

if (require.main === module) main().catch(() => {
  console.error('SMOKE_ABORTED: no automatic retry. Inspect the existing diagnostic before any new action.');
  process.exitCode = 1;
});

module.exports = { main };
