const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');

const { createMcpRouter } = require('../mcp/router');
const { sha256Base64Url } = require('../mcp/auth');
const publishingServiceReal = require('../services/publishingService');

async function startTestApp({ deps = {}, statePath }) {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  const { router, authManager } = createMcpRouter({
    deps,
    authOptions: {
      statePath,
      getIssuer: () => `http://127.0.0.1:${server.address().port}`
    }
  });
  app.use(router);

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { server, baseUrl, authManager };
}

async function callMcpJsonRpc(baseUrl, token, payload) {
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream'
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });

  const text = await res.text();
  let parsed = null;
  if (res.headers.get('content-type')?.includes('text/event-stream')) {
    const dataLine = text.split('\n').find(l => l.startsWith('data: '));
    if (dataLine) parsed = JSON.parse(dataLine.slice(6));
  } else {
    try { parsed = JSON.parse(text); } catch { parsed = text; }
  }
  return { status: res.status, headers: res.headers, body: parsed, raw: text };
}

describe('MCP-001: Servidor MCP Streamable HTTP + OAuth 2.0 + Salvaguardas para Meta Muse', () => {
  let prevBearer;
  let prevUser;
  let prevPass;
  let prevPublic;
  let tmpDir;
  let statePath;

  beforeEach(() => {
    prevBearer = process.env.MCP_BEARER_TOKEN;
    prevUser = process.env.MCP_ADMIN_USER;
    prevPass = process.env.MCP_ADMIN_PASSWORD;
    prevPublic = process.env.MCP_PUBLIC_URL;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-oauth-test-'));
    statePath = path.join(tmpDir, 'oauth.json');
  });

  afterEach(() => {
    const restore = (k, v) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    };
    restore('MCP_BEARER_TOKEN', prevBearer);
    restore('MCP_ADMIN_USER', prevUser);
    restore('MCP_ADMIN_PASSWORD', prevPass);
    restore('MCP_PUBLIC_URL', prevPublic);

    if (fs.existsSync(statePath)) fs.unlinkSync(statePath);
    if (fs.existsSync(tmpDir)) fs.rmdirSync(tmpDir);
  });

  test('1) Fail-closed: sin credenciales configuradas devuelve 503', async () => {
    delete process.env.MCP_BEARER_TOKEN;
    delete process.env.MCP_ADMIN_PASSWORD;

    const { server, baseUrl } = await startTestApp({ statePath });
    try {
      const res = await callMcpJsonRpc(baseUrl, null, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {}
      });
      assert.equal(res.status, 503);
      assert.equal(res.body.error, 'mcp_not_configured');
    } finally {
      server.close();
    }
  });

  test('2) Bloquea peticiones sin token con 401 y WWW-Authenticate estándar MCP', async () => {
    process.env.MCP_BEARER_TOKEN = 'secret-test-token-123';
    const { server, baseUrl } = await startTestApp({ statePath });
    try {
      const res = await callMcpJsonRpc(baseUrl, null, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {}
      });
      assert.equal(res.status, 401);
      const wwwAuth = res.headers.get('www-authenticate') || '';
      assert.match(wwwAuth, /resource_metadata=/);
      assert.match(wwwAuth, /\.well-known\/oauth-protected-resource/);
    } finally {
      server.close();
    }
  });

  test('3) Bearer Token válido lista todas las herramientas MCP esperadas', async () => {
    process.env.MCP_BEARER_TOKEN = 'secret-test-token-456';
    const { server, baseUrl } = await startTestApp({ statePath });
    try {
      const res = await callMcpJsonRpc(baseUrl, 'secret-test-token-456', {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {}
      });
      assert.equal(res.status, 200);
      const names = (res.body?.result?.tools || []).map(t => t.name);
      for (const expected of [
        'get_metrics_summary',
        'get_growth_hypotheses',
        'get_autopilot_status',
        'get_calendar',
        'list_posts',
        'get_post_detail',
        'toggle_autopilot',
        'set_planning_mode',
        'sync_instagram_metrics',
        'regenerate_weekly_plan',
        'generate_content',
        'get_generation_status',
        'publish_post',
        'delete_post',
        'add_knowledge_note',
        'update_product_context'
      ]) {
        assert.ok(names.includes(expected), `Debe exponer la herramienta ${expected}`);
      }
    } finally {
      server.close();
    }
  });

  test('4) Flujo completo OAuth 2.0 + PKCE + DCR + Refresh Token autentica /mcp', async () => {
    delete process.env.MCP_BEARER_TOKEN;
    process.env.MCP_ADMIN_USER = 'luis';
    process.env.MCP_ADMIN_PASSWORD = 'super-secret-password-2026';

    const { server, baseUrl } = await startTestApp({ statePath });
    try {
      // Descubrimiento
      const metaRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
      assert.equal(metaRes.status, 200);
      const meta = await metaRes.json();
      assert.equal(meta.token_endpoint, `${baseUrl}/oauth/token`);

      // DCR
      const regRes = await fetch(`${baseUrl}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Meta Muse Test',
          redirect_uris: ['https://muse.meta.com/oauth/callback']
        })
      });
      assert.equal(regRes.status, 201);
      const client = await regRes.json();
      assert.ok(client.client_id);

      // PKCE
      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const codeChallenge = sha256Base64Url(codeVerifier);

      // GET /oauth/authorize -> obtener CSRF
      const authUrl = new URL(`${baseUrl}/oauth/authorize`);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', client.client_id);
      authUrl.searchParams.set('redirect_uri', 'https://muse.meta.com/oauth/callback');
      authUrl.searchParams.set('state', 'xyz123');
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');

      const getAuth = await fetch(authUrl);
      assert.equal(getAuth.status, 200);
      const html = await getAuth.text();
      const csrfMatch = html.match(/name="csrf" value="([^"]+)"/);
      assert.ok(csrfMatch, 'Debe incluir token CSRF en el formulario');
      const csrf = csrfMatch[1];

      // Contraseña incorrecta -> 401
      const badPost = await fetch(`${baseUrl}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        redirect: 'manual',
        body: new URLSearchParams({ csrf, username: 'luis', password: 'wrong' })
      });
      assert.equal(badPost.status, 401);

      // Contraseña correcta -> 302 con code
      const okPost = await fetch(`${baseUrl}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        redirect: 'manual',
        body: new URLSearchParams({ csrf, username: 'luis', password: 'super-secret-password-2026' })
      });
      assert.equal(okPost.status, 302);
      const location = new URL(okPost.headers.get('location'));
      const code = location.searchParams.get('code');
      assert.ok(code);
      assert.equal(location.searchParams.get('state'), 'xyz123');

      // Canje de código por token
      const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code,
          code_verifier: codeVerifier,
          client_id: client.client_id,
          redirect_uri: 'https://muse.meta.com/oauth/callback'
        })
      });
      assert.equal(tokenRes.status, 200);
      const tokens = await tokenRes.json();
      assert.ok(tokens.access_token);
      assert.ok(tokens.refresh_token);

      // Usar access_token contra /mcp
      const mcpRes = await callMcpJsonRpc(baseUrl, tokens.access_token, {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/list',
        params: {}
      });
      assert.equal(mcpRes.status, 200);
      assert.ok(mcpRes.body?.result?.tools?.length > 10);

      // Refresh token
      const refRes = await fetch(`${baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'refresh_token',
          refresh_token: tokens.refresh_token
        })
      });
      assert.equal(refRes.status, 200);
      const refreshed = await refRes.json();
      assert.ok(refreshed.access_token && refreshed.access_token !== tokens.access_token);
    } finally {
      server.close();
    }
  });

  test('5) Salvaguarda confirm=true en publish_post y delete_post', async () => {
    process.env.MCP_BEARER_TOKEN = 'secret-guard-token';
    process.env.MCP_PUBLIC_URL = 'https://mcp.helpmeagro.online';

    const posts = [
      {
        id: 'p_guard_1',
        timestamp: '2026-12-14T08:00:00.000Z',
        contentType: 'single',
        visuals: ['http://localhost:3001/output/poe/test_guard.png'],
        content: { instagram: { copy: 'Copy de prueba', hashtags: '#helpmeagro' } }
      }
    ];
    let bridgeCalls = 0;
    let emailCalls = 0;
    let deleteCalls = 0;

    const mockDeps = {
      postService: {
        getAll: () => posts,
        update: (id, patch) => {
          const p = posts.find(x => x.id === id);
          if (p) Object.assign(p, patch);
          return p;
        },
        delete: (id) => {
          deleteCalls++;
          const idx = posts.findIndex(x => x.id === id);
          if (idx >= 0) posts.splice(idx, 1);
          return true;
        }
      },
      publishingService: {
        resolvePublishJob: (p) => publishingServiceReal.resolvePublishJob(p),
        publishViaBridge: async () => {
          bridgeCalls++;
          return {
            instagram: { success: true, postId: 'ig_999' },
            facebook: { success: true, postId: 'fb_999' }
          };
        }
      },
      approvalGateway: {
        sendPublishedNotificationEmail: async () => { emailCalls++; }
      }
    };

    const { server, baseUrl } = await startTestApp({ deps: mockDeps, statePath });
    try {
      // Sin confirm -> preview, 0 llamadas reales
      const previewRes = await callMcpJsonRpc(baseUrl, 'secret-guard-token', {
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: { name: 'publish_post', arguments: { postId: 'p_guard_1' } }
      });
      const previewData = JSON.parse(previewRes.body.result.content[0].text);
      assert.equal(previewData.requiresConfirmation, true);
      assert.equal(previewData.preview.visuals[0], 'https://mcp.helpmeagro.online/output/poe/test_guard.png');
      assert.equal(bridgeCalls, 0);

      // Con confirm=true -> publica y manda correo
      const pubRes = await callMcpJsonRpc(baseUrl, 'secret-guard-token', {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: { name: 'publish_post', arguments: { postId: 'p_guard_1', confirm: true } }
      });
      const pubData = JSON.parse(pubRes.body.result.content[0].text);
      assert.equal(pubData.published, true);
      assert.equal(pubData.status, 'published');
      assert.equal(bridgeCalls, 1);
      assert.equal(emailCalls, 1);

      // delete_post sin confirm -> no borra
      const delPrev = await callMcpJsonRpc(baseUrl, 'secret-guard-token', {
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: { name: 'delete_post', arguments: { postId: 'p_guard_1', confirm: false } }
      });
      assert.equal(JSON.parse(delPrev.body.result.content[0].text).requiresConfirmation, true);
      assert.equal(deleteCalls, 0);

      // delete_post con confirm=true -> borra
      const delOk = await callMcpJsonRpc(baseUrl, 'secret-guard-token', {
        jsonrpc: '2.0',
        id: 23,
        method: 'tools/call',
        params: { name: 'delete_post', arguments: { postId: 'p_guard_1', confirm: true } }
      });
      assert.equal(JSON.parse(delOk.body.result.content[0].text).deleted, true);
      assert.equal(deleteCalls, 1);
    } finally {
      server.close();
    }
  });

  test('6) generate_content asíncrono devuelve jobId y get_generation_status entrega resultado final', async () => {
    process.env.MCP_BEARER_TOKEN = 'secret-gen-token';
    const saved = [];
    const mockDeps = {
      knowledgeService: { getAllAsText: () => 'HelpMeAgro context' },
      orchestrator: {
        runFullWorkflow: async () => ({
          content: { instagram: { copy: 'Reel generado por MCP' } },
          visuals: ['/output/poe/gen_1.png'],
          video: null,
          experimentMeta: { pillar: 'mercados' }
        })
      },
      postService: {
        save: (p) => {
          const item = { id: 'p_gen_1', timestamp: new Date().toISOString(), ...p };
          saved.push(item);
          return item;
        }
      }
    };

    const { server, baseUrl } = await startTestApp({ deps: mockDeps, statePath });
    try {
      const startRes = await callMcpJsonRpc(baseUrl, 'secret-gen-token', {
        jsonrpc: '2.0',
        id: 30,
        method: 'tools/call',
        params: {
          name: 'generate_content',
          arguments: { format: 'single', briefing: 'Precios del calabacín en Almería' }
        }
      });
      const startData = JSON.parse(startRes.body.result.content[0].text);
      assert.equal(startData.status, 'running');
      assert.ok(startData.jobId);

      // Esperar breve tick para que complete el mock asíncrono
      await new Promise(r => setTimeout(r, 30));

      const statusRes = await callMcpJsonRpc(baseUrl, 'secret-gen-token', {
        jsonrpc: '2.0',
        id: 31,
        method: 'tools/call',
        params: { name: 'get_generation_status', arguments: { jobId: startData.jobId } }
      });
      const statusData = JSON.parse(statusRes.body.result.content[0].text);
      assert.equal(statusData.status, 'completed');
      assert.equal(statusData.postId, 'p_gen_1');
      assert.equal(saved.length, 1);
    } finally {
      server.close();
    }
  });

  test('7) Plantilla IIS web.config bloquea panel web y solo permite MCP, OAuth/OpenID y /output/*', () => {
    const webConfigPath = path.join(__dirname, '../../config/iis/mcp.helpmeagro.online/web.config');
    assert.equal(fs.existsSync(webConfigPath), true);
    const xml = fs.readFileSync(webConfigPath, 'utf8');
    assert.match(xml, /directoryBrowse enabled="false"/);
    assert.match(xml, /openid-configuration/);
    assert.match(xml, /statusCode="404"/);
  });

  test('8) Acepta x-api-key, Accept: application/json sin SSE y expone /.well-known/openid-configuration', async () => {
    process.env.MCP_BEARER_TOKEN = 'secret-apikey-header-789';
    const { server, baseUrl } = await startTestApp({ statePath });
    try {
      const oidc = await fetch(`${baseUrl}/.well-known/openid-configuration`);
      assert.equal(oidc.status, 200);
      const oidcJson = await oidc.json();
      assert.equal(oidcJson.token_endpoint, `${baseUrl}/oauth/token`);

      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'x-api-key': 'secret-apikey-header-789'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} })
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.ok((body?.result?.tools || []).length >= 18);
    } finally {
      server.close();
    }
  });
});
