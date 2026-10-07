import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildServer } from './server.js';

// Hosted mode: `/mcp` (key in the Authorization header) or `/mcp/<api-key>`.
const HOSTED_PATH = /^\/mcp(?:\/([^/]+))?$/;
// Shape check only (fb_live_/fb_test_ + random part); the API decides validity.
const API_KEY = /^fb_(?:live|test)_[A-Za-z0-9]{16,64}$/;
const BEARER = /^Bearer\s+(\S+)$/i;

const NO_KEY_MESSAGE = 'Missing or malformed API key. Connect to /mcp/<your-api-key>, or send '
  + '"Authorization: Bearer <your-api-key>" to /mcp. Get a free key at https://5dollarfootballapi.com';

/**
 * The caller's API key in hosted mode: `undefined` when the path is not the
 * MCP endpoint at all, `null` when it is but no key was supplied.
 */
function hostedKey(req, pathname) {
  const match = HOSTED_PATH.exec(pathname);
  if (!match) return undefined;
  return match[1] ?? BEARER.exec(req.headers.authorization ?? '')?.[1] ?? null;
}

/**
 * Serve the MCP server over Streamable HTTP so remote-only clients (ChatGPT
 * Developer mode, hosted agents) can reach it. Stateless: every request gets a
 * fresh transport + server pair, which is the SDK's recommended shape when no
 * per-session state is needed. Tools are read-only, so nothing is lost.
 *
 * Two shapes:
 *
 * - Single key (`footballClient`): everyone who reaches the endpoint spends the
 *   same API key. `token`, when set, is required as a path segment
 *   (`/mcp/<token>`) — ChatGPT connectors cannot send custom headers, so a
 *   secret in the URL is the only cheap gate between a shared tunnel URL and
 *   your API key.
 *
 * - Hosted (`clientFor`): every caller brings their own API key, as the path
 *   segment (`/mcp/<api-key>`, for clients that cannot send headers) or as
 *   `Authorization: Bearer <api-key>`. `clientFor(apiKey)` builds the football
 *   client for that one request, so usage lands on the caller's own plan.
 */
export function startHttpServer({
  footballClient,
  clientFor,
  version = '0.0.0',
  host = '127.0.0.1',
  port = 3333,
  token,
} = {}) {
  const hosted = typeof clientFor === 'function';
  const mcpPath = !hosted && token ? `/mcp/${token}` : '/mcp';
  const advertised = hosted ? '/mcp/<api-key>' : token ? '/mcp/<token>' : '/mcp';

  const httpServer = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');

    if (pathname === '/' || pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: 'football-api-mcp', version, mcp: advertised }));
      return;
    }

    const apiKey = hosted ? hostedKey(req, pathname) : undefined;
    const onEndpoint = hosted ? apiKey !== undefined : pathname === mcpPath;
    if (!onEndpoint) {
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

    if (hosted && (!apiKey || !API_KEY.test(apiKey))) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: NO_KEY_MESSAGE }, id: null }));
      return;
    }

    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => transport.close().catch(() => {}));
    try {
      const server = buildServer(hosted ? clientFor(apiKey) : footballClient, { version });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      // Never log req.url here: in hosted mode the path carries the caller's API key.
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
