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

// A person pasting the endpoint into a browser address bar, as opposed to an MCP
// client probing for an SSE stream (which asks for text/event-stream).
const fromBrowser = (req) => req.method === 'GET' && /\btext\/html\b/i.test(req.headers.accept ?? '');

// Static on purpose: it never echoes the request path, which may carry an API key.
const helpPage = (hosted) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>football-api-mcp</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:36rem;margin:12vh auto;padding:0 1.25rem;color:#1a1a1a}h1{font-size:1.3rem}</style>
</head>
<body>
<h1>This is an MCP server, not a web page</h1>
<p>It gives AI assistants live football data from 5DollarFootballAPI: fixtures, scores, standings, odds and odds history.</p>
<p>To use it, copy this page's address and add it as a custom connector (remote MCP server) in Claude, ChatGPT or any other MCP client. Opening it in a browser does nothing.</p>
${hosted ? '<p>The address ends with your API key, so treat it like a password.</p>\n' : ''}<p><a href="https://github.com/5dollarfootball-api/football-api-mcp#readme">Setup guide</a> · <a href="https://5dollarfootballapi.com">Get an API key</a></p>
</body>
</html>
`;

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

    if (fromBrowser(req)) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      });
      res.end(helpPage(hosted));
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
