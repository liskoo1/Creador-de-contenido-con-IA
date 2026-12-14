const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_STATE_PATH = path.join(__dirname, '../data/mcp_oauth_state.json');

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function sha256Base64Url(value) {
  return crypto
    .createHash('sha256')
    .update(String(value || ''), 'utf8')
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a ?? ''), 'utf8').digest();
  const hb = crypto.createHash('sha256').update(String(b ?? ''), 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidRedirectUri(uri) {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

class McpAuthManager {
  constructor(options = {}) {
    this.statePath = options.statePath || DEFAULT_STATE_PATH;
    this.getIssuer = options.getIssuer || (() => {
      const raw = (process.env.MCP_PUBLIC_URL || process.env.SERVER_URL || `http://localhost:${process.env.PORT || 3001}`).trim();
      return raw.replace(/\/+$/, '');
    });
    this.accessTokenTtlMs = options.accessTokenTtlMs || 24 * 60 * 60 * 1000; // 24h
    this.refreshTokenTtlMs = options.refreshTokenTtlMs || 30 * 24 * 60 * 60 * 1000; // 30d
    this.authCodeTtlMs = options.authCodeTtlMs || 5 * 60 * 1000; // 5m
    this.maxAuthFailures = options.maxAuthFailures || 12;
    this.rateWindowMs = options.rateWindowMs || 15 * 60 * 1000; // 15m

    this.pendingAuthRequests = new Map(); // csrf -> { clientId, redirectUri, state, codeChallenge, codeChallengeMethod, scope, expiresAt }
    this.authCodes = new Map(); // codeHash -> { clientId, redirectUri, codeChallenge, scope, expiresAt }
    this.failedAttempts = new Map(); // ip -> [timestamps]

    this.state = this._loadState();
  }

  _loadState() {
    try {
      if (fs.existsSync(this.statePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
        return {
          clients: parsed.clients && typeof parsed.clients === 'object' ? parsed.clients : {},
          accessTokens: parsed.accessTokens && typeof parsed.accessTokens === 'object' ? parsed.accessTokens : {},
          refreshTokens: parsed.refreshTokens && typeof parsed.refreshTokens === 'object' ? parsed.refreshTokens : {}
        };
      }
    } catch (e) {
      console.warn('[MCP-Auth] Error cargando estado OAuth, iniciando limpio:', e.message);
    }
    return { clients: {}, accessTokens: {}, refreshTokens: {} };
  }

  _saveState() {
    this._pruneExpired();
    try {
      const dir = path.dirname(this.statePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), 'utf8');
    } catch (e) {
      console.error('[MCP-Auth] Error guardando estado OAuth:', e.message);
    }
  }

  _pruneExpired() {
    const now = Date.now();
    for (const [k, v] of Object.entries(this.state.accessTokens)) {
      if (!v || v.expiresAt <= now) delete this.state.accessTokens[k];
    }
    for (const [k, v] of Object.entries(this.state.refreshTokens)) {
      if (!v || v.expiresAt <= now) delete this.state.refreshTokens[k];
    }
    for (const [k, v] of this.pendingAuthRequests.entries()) {
      if (!v || v.expiresAt <= now) this.pendingAuthRequests.delete(k);
    }
    for (const [k, v] of this.authCodes.entries()) {
      if (!v || v.expiresAt <= now) this.authCodes.delete(k);
    }
  }

  isConfigured() {
    const hasBearer = Boolean((process.env.MCP_BEARER_TOKEN || '').trim());
    const hasOAuth = Boolean((process.env.MCP_ADMIN_PASSWORD || '').trim());
    return hasBearer || hasOAuth;
  }

  isOAuthConfigured() {
    return Boolean((process.env.MCP_ADMIN_PASSWORD || '').trim());
  }

  _getClientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) {
      return fwd.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }

  _isRateLimited(ip) {
    const now = Date.now();
    const list = (this.failedAttempts.get(ip) || []).filter(ts => now - ts < this.rateWindowMs);
    this.failedAttempts.set(ip, list);
    return list.length >= this.maxAuthFailures;
  }

  _recordFailure(ip) {
    const now = Date.now();
    const list = (this.failedAttempts.get(ip) || []).filter(ts => now - ts < this.rateWindowMs);
    list.push(now);
    this.failedAttempts.set(ip, list);
  }

  _clearFailures(ip) {
    this.failedAttempts.delete(ip);
  }

  verifyBearerToken(rawToken) {
    const token = String(rawToken || '').trim();
    if (!token) return { valid: false };

    const staticToken = (process.env.MCP_BEARER_TOKEN || '').trim();
    if (staticToken && safeEqual(token, staticToken)) {
      return { valid: true, mode: 'bearer', subject: 'admin' };
    }

    const tokenHash = sha256Hex(token);
    const record = this.state.accessTokens[tokenHash];
    if (record && record.expiresAt > Date.now()) {
      return { valid: true, mode: 'oauth', subject: record.subject || 'admin', clientId: record.clientId };
    }

    return { valid: false };
  }

  extractToken(req) {
    const authHeader = String(req.headers.authorization || '').trim();
    if (authHeader) {
      const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
      if (bearerMatch) return bearerMatch[1].trim();
      if (!authHeader.includes(' ')) return authHeader;
    }
    const apiKeyHeader = req.headers['x-api-key'] || req.headers['api-key'] || req.headers['x-mcp-api-key'] || '';
    if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim()) {
      return apiKeyHeader.trim();
    }
    return '';
  }

  requireMcpAuth() {
    return (req, res, next) => {
      if (!this.isConfigured()) {
        return res.status(503).json({
          error: 'mcp_not_configured',
          message: 'Servidor MCP deshabilitado: configura MCP_BEARER_TOKEN y/o MCP_ADMIN_PASSWORD en backend/.env'
        });
      }

      const ip = this._getClientIp(req);
      if (this._isRateLimited(ip)) {
        return res.status(429).json({
          error: 'too_many_requests',
          message: 'Demasiados intentos fallidos de autenticación. Espera unos minutos.'
        });
      }

      const token = this.extractToken(req);
      const verified = this.verifyBearerToken(token);

      if (!verified.valid) {
        this._recordFailure(ip);
        console.warn(`[MCP-Auth] 401 ${req.method} ${req.path} ip=${ip} headers=[${Object.keys(req.headers || {}).join(',')}] hasToken=${Boolean(token)}`);
        const issuer = this.getIssuer(req);
        res.setHeader(
          'WWW-Authenticate',
          `Bearer realm="helpmeagro-mcp", resource_metadata="${issuer}/.well-known/oauth-protected-resource"`
        );
        return res.status(401).json({
          error: 'unauthorized',
          message: 'Se requiere autenticación OAuth 2.0 o Bearer/API Key válido.'
        });
      }

      this._clearFailures(ip);
      req.mcpAuth = verified;
      return next();
    };
  }

  getProtectedResourceMetadata(req) {
    const issuer = this.getIssuer(req);
    return {
      resource: `${issuer}/mcp`,
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: ['mcp:all']
    };
  }

  getAuthorizationServerMetadata(req) {
    const issuer = this.getIssuer(req);
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      scopes_supported: ['mcp:all']
    };
  }

  handleRegisterClient(req, res) {
    if (!this.isOAuthConfigured()) {
      return res.status(503).json({ error: 'oauth_not_configured', error_description: 'MCP_ADMIN_PASSWORD no configurado.' });
    }
    const body = req.body || {};
    const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter(isValidRedirectUri) : [];
    if (redirectUris.length === 0) {
      return res.status(400).json({
        error: 'invalid_redirect_uri',
        error_description: 'Se requiere al menos una redirect_uri HTTPS válida (o localhost).'
      });
    }

    const clientId = `mcp_client_${crypto.randomBytes(12).toString('hex')}`;
    const clientName = String(body.client_name || 'MCP Client').slice(0, 100);
    const record = {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      createdAt: new Date().toISOString()
    };

    this.state.clients[clientId] = record;
    this._saveState();

    return res.status(201).json({
      client_id: record.client_id,
      client_name: record.client_name,
      redirect_uris: record.redirect_uris,
      grant_types: record.grant_types,
      response_types: record.response_types,
      token_endpoint_auth_method: record.token_endpoint_auth_method
    });
  }

  _renderLoginHtml({ csrf, clientName, errorMessage = '' }) {
    return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Autorizar acceso MCP — HelpMeAgro</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0b1016; color:#e6edf3; display:flex; align-items:center; justify-content:center; min-height:100vh; }
    .card { width:100%; max-width:380px; background:#141b24; border:1px solid #263241; border-radius:14px; padding:28px; box-shadow:0 16px 40px rgba(0,0,0,0.45); }
    h1 { margin:0 0 8px; font-size:19px; color:#4ade80; }
    p { margin:0 0 18px; font-size:13px; color:#9fb0c3; line-height:1.45; }
    label { display:block; font-size:12px; color:#cbd5e1; margin-bottom:6px; }
    input { width:100%; box-sizing:border-box; padding:10px 12px; margin-bottom:14px; border-radius:8px; border:1px solid #334155; background:#0f172a; color:#f8fafc; font-size:14px; }
    button { width:100%; padding:11px; border:none; border-radius:8px; background:#22c55e; color:#052e16; font-weight:700; font-size:14px; cursor:pointer; }
    button:hover { background:#4ade80; }
    .err { background:#3f1219; border:1px solid #ef4444; color:#fecaca; padding:10px; border-radius:8px; font-size:13px; margin-bottom:14px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Autorizar conector MCP</h1>
    <p>El cliente <strong>${escapeHtml(clientName)}</strong> solicita acceso privado a tu Creador de Contenido HelpMeAgro.</p>
    ${errorMessage ? `<div class="err">${escapeHtml(errorMessage)}</div>` : ''}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="csrf" value="${escapeHtml(csrf)}" />
      <label for="username">Usuario administrador</label>
      <input id="username" name="username" type="text" autocomplete="username" required />
      <label for="password">Contraseña</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required />
      <button type="submit">Autorizar acceso</button>
    </form>
  </div>
</body>
</html>`;
  }

  handleAuthorizeGet(req, res) {
    if (!this.isOAuthConfigured()) {
      return res.status(503).send('OAuth no configurado: define MCP_ADMIN_PASSWORD en backend/.env');
    }

    const {
      response_type: responseType,
      client_id: clientId,
      redirect_uri: redirectUri,
      state = '',
      code_challenge: codeChallenge = '',
      code_challenge_method: codeChallengeMethod = 'S256',
      scope = 'mcp:all'
    } = req.query;

    if (responseType !== 'code') {
      return res.status(400).send('response_type debe ser "code".');
    }
    if (!clientId || !redirectUri || !isValidRedirectUri(redirectUri)) {
      return res.status(400).send('client_id o redirect_uri inválidos.');
    }

    const client = this.state.clients[clientId];
    if (client && !client.redirect_uris.includes(redirectUri)) {
      return res.status(400).send('redirect_uri no registrada para este client_id.');
    }
    if (!codeChallenge || codeChallengeMethod !== 'S256') {
      return res.status(400).send('Se requiere PKCE con code_challenge_method=S256.');
    }

    this._pruneExpired();
    const csrf = crypto.randomBytes(24).toString('hex');
    this.pendingAuthRequests.set(csrf, {
      clientId,
      redirectUri,
      state: String(state || ''),
      codeChallenge: String(codeChallenge),
      codeChallengeMethod: 'S256',
      scope: String(scope || 'mcp:all'),
      clientName: client?.client_name || clientId,
      expiresAt: Date.now() + this.authCodeTtlMs
    });

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(this._renderLoginHtml({ csrf, clientName: client?.client_name || clientId }));
  }

  handleAuthorizePost(req, res) {
    if (!this.isOAuthConfigured()) {
      return res.status(503).send('OAuth no configurado.');
    }
    const ip = this._getClientIp(req);
    if (this._isRateLimited(ip)) {
      return res.status(429).send('Demasiados intentos fallidos. Espera 15 minutos.');
    }

    const { csrf, username, password } = req.body || {};
    const pending = csrf ? this.pendingAuthRequests.get(String(csrf)) : null;
    if (!pending || pending.expiresAt <= Date.now()) {
      return res.status(400).send('La sesión de autorización ha caducado. Reintenta desde Muse.');
    }

    const expectedUser = (process.env.MCP_ADMIN_USER || 'admin').trim();
    const expectedPass = (process.env.MCP_ADMIN_PASSWORD || '').trim();

    if (!safeEqual(String(username || '').trim(), expectedUser) || !safeEqual(String(password || ''), expectedPass)) {
      this._recordFailure(ip);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(401).send(this._renderLoginHtml({
        csrf,
        clientName: pending.clientName,
        errorMessage: 'Credenciales incorrectas.'
      }));
    }

    this._clearFailures(ip);
    this.pendingAuthRequests.delete(String(csrf));

    const code = crypto.randomBytes(32).toString('base64url');
    this.authCodes.set(sha256Hex(code), {
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      scope: pending.scope,
      expiresAt: Date.now() + this.authCodeTtlMs
    });

    const redirect = new URL(pending.redirectUri);
    redirect.searchParams.set('code', code);
    if (pending.state) redirect.searchParams.set('state', pending.state);

    return res.redirect(302, redirect.toString());
  }

  handleToken(req, res) {
    if (!this.isOAuthConfigured()) {
      return res.status(503).json({ error: 'oauth_not_configured' });
    }
    const ip = this._getClientIp(req);
    if (this._isRateLimited(ip)) {
      return res.status(429).json({ error: 'too_many_requests' });
    }

    const body = req.body || {};
    const grantType = String(body.grant_type || '');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');

    if (grantType === 'authorization_code') {
      const code = String(body.code || '');
      const codeVerifier = String(body.code_verifier || '');
      const clientId = String(body.client_id || '');
      const redirectUri = String(body.redirect_uri || '');

      const codeHash = sha256Hex(code);
      const record = this.authCodes.get(codeHash);
      if (!record || record.expiresAt <= Date.now()) {
        this._recordFailure(ip);
        return res.status(400).json({ error: 'invalid_grant', error_description: 'Código inválido o caducado.' });
      }
      // Single-use
      this.authCodes.delete(codeHash);

      if (record.clientId !== clientId || record.redirectUri !== redirectUri) {
        this._recordFailure(ip);
        return res.status(400).json({ error: 'invalid_grant', error_description: 'client_id o redirect_uri no coinciden.' });
      }
      if (!codeVerifier || !safeEqual(sha256Base64Url(codeVerifier), record.codeChallenge)) {
        this._recordFailure(ip);
        return res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE code_verifier inválido.' });
      }

      return res.json(this._issueTokenPair({ clientId: record.clientId, scope: record.scope }));
    }

    if (grantType === 'refresh_token') {
      const refreshToken = String(body.refresh_token || '');
      const refreshHash = sha256Hex(refreshToken);
      const record = this.state.refreshTokens[refreshHash];
      if (!record || record.expiresAt <= Date.now()) {
        this._recordFailure(ip);
        return res.status(400).json({ error: 'invalid_grant', error_description: 'refresh_token inválido o caducado.' });
      }
      // Rotate refresh token
      delete this.state.refreshTokens[refreshHash];
      return res.json(this._issueTokenPair({ clientId: record.clientId, scope: record.scope }));
    }

    return res.status(400).json({ error: 'unsupported_grant_type' });
  }

  _issueTokenPair({ clientId, scope = 'mcp:all' }) {
    const now = Date.now();
    const accessToken = crypto.randomBytes(32).toString('base64url');
    const refreshToken = crypto.randomBytes(32).toString('base64url');

    this.state.accessTokens[sha256Hex(accessToken)] = {
      clientId,
      scope,
      subject: 'admin',
      createdAt: new Date(now).toISOString(),
      expiresAt: now + this.accessTokenTtlMs
    };
    this.state.refreshTokens[sha256Hex(refreshToken)] = {
      clientId,
      scope,
      subject: 'admin',
      createdAt: new Date(now).toISOString(),
      expiresAt: now + this.refreshTokenTtlMs
    };
    this._saveState();

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(this.accessTokenTtlMs / 1000),
      refresh_token: refreshToken,
      scope
    };
  }
}

module.exports = {
  McpAuthManager,
  safeEqual,
  sha256Base64Url,
  isValidRedirectUri
};
