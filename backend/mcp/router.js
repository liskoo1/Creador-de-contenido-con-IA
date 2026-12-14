const express = require('express');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { McpAuthManager } = require('./auth');
const { createMcpServer } = require('./tools');

/**
 * Monta las rutas OAuth 2.0 + descubrimiento (.well-known) + endpoint MCP Streamable HTTP (/mcp)
 * sobre una instancia Express existente sin exponer el resto de rutas del panel web.
 */
function createMcpRouter(options = {}) {
  const router = express.Router();
  const authManager = options.authManager || new McpAuthManager(options.authOptions || {});
  const deps = options.deps || {};

  // 1. Metadatos de descubrimiento OAuth 2.0 para MCP (RFC 9728 / RFC 8414)
  router.get('/.well-known/oauth-protected-resource', (req, res) => {
    res.json(authManager.getProtectedResourceMetadata(req));
  });
  router.get('/.well-known/oauth-protected-resource/mcp', (req, res) => {
    res.json(authManager.getProtectedResourceMetadata(req));
  });
  router.get('/.well-known/oauth-authorization-server', (req, res) => {
    res.json(authManager.getAuthorizationServerMetadata(req));
  });
  router.get('/.well-known/openid-configuration', (req, res) => {
    res.json(authManager.getAuthorizationServerMetadata(req));
  });

  // 2. Endpoints OAuth 2.0 (DCR + Authorization Code con PKCE + Token)
  router.post('/oauth/register', (req, res) => authManager.handleRegisterClient(req, res));
  router.get('/oauth/authorize', (req, res) => authManager.handleAuthorizeGet(req, res));
  router.post('/oauth/authorize', (req, res) => authManager.handleAuthorizePost(req, res));
  router.post('/oauth/token', (req, res) => authManager.handleToken(req, res));

  // 3. Endpoint MCP Streamable HTTP protegido por OAuth / Bearer Token
  const requireAuth = authManager.requireMcpAuth();

  router.post('/mcp', requireAuth, async (req, res) => {
    // Algunos clientes cloud (como Meta Muse al validar API Key) envían solo Accept: application/json o */*.
    // Normalizamos Accept cuando enableJsonResponse está activo para evitar 406 innecesarios del SDK.
    const rawAccept = String(req.headers.accept || '');
    if (!rawAccept.includes('text/event-stream')) {
      req.headers.accept = rawAccept ? `${rawAccept}, text/event-stream` : 'application/json, text/event-stream';
    }

    const server = createMcpServer(deps);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // Stateless: resiliente a múltiples workers cloud (Meta Muse) y reinicios
      enableJsonResponse: true
    });

    res.on('close', () => {
      try { transport.close(); } catch (_) {}
      try { server.close(); } catch (_) {}
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('[MCP] Error atendiendo petición Streamable HTTP:', error.message);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal MCP server error' },
          id: null
        });
      }
    }
  });

  // En modo stateless, GET y DELETE en /mcp devuelven 405 estándar MCP
  router.get('/mcp', requireAuth, (_req, res) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed (stateless Streamable HTTP MCP).' },
      id: null
    });
  });

  router.delete('/mcp', requireAuth, (_req, res) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed (stateless Streamable HTTP MCP).' },
      id: null
    });
  });

  return { router, authManager };
}

module.exports = {
  createMcpRouter
};
