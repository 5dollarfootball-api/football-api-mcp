import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildServer } from './server.js';

/**
 * Serve the MCP server over Streamable HTTP so remote-only clients (ChatGPT
 * Developer mode, hosted agents) can reach it. Stateless: every request gets a
 * fresh transport + server pair, which is the SDK's recommended shape when no
 * per-session state is needed. Tools are read-only, so nothing is lost.
 *
 * `token`, when set, is required as a path segment (`/mcp/<token>`) — ChatGPT
 * connectors cannot send custom headers, so a secret in the URL is the only
 * cheap gate between a shared tunnel URL and your API key.
 */
export function startHttpServer({
  footballClient,
  version = '0.0.0',
  host = '127.0.0.1',
  port = 3333,
  token,
} = {}) {
  const mcpPath = token ? `/mcp/${token}` : '/mcp';

  const httpServer = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');

    if (pathname === '/' || pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: 'football-api-mcp', version, mcp: token ? '/mcp/<token>' : '/mcp' }));
      return;
    }

    if (pathname !== mcpPath) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }

    // Stateless mode has no server-initiated stream and nothing to delete, so
    // only POST is meaningful (this mirrors the SDK's stateless example).
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null }));
      return;
    }

    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => transport.close().catch(() => {}));
    try {
      const server = buildServer(footballClient, { version });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      console.error('football-api-mcp: request failed:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'internal error' }, id: null }));
      }
    }
  });

  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => {
      const { port: boundPort } = httpServer.address();
      resolve({
        url: `http://${host}:${boundPort}${mcpPath}`,
        close: () => new Promise((r) => httpServer.close(r)),
      });
    });
  });
}
