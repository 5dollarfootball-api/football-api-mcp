#!/usr/bin/env node
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from 'fivedollarfootball';
import { buildServer } from './server.js';
import { startHttpServer } from './http.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json');

const { values: opts } = parseArgs({
  options: {
    http: { type: 'boolean', default: false },
    hosted: { type: 'boolean', default: false },
    host: { type: 'string', default: process.env.MCP_HTTP_HOST ?? '127.0.0.1' },
    port: { type: 'string', default: process.env.MCP_HTTP_PORT ?? '3333' },
    token: { type: 'string', default: process.env.MCP_HTTP_TOKEN },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (opts.help) {
  console.log(`football-api-mcp ${version}

Usage:
  football-api-mcp              MCP over stdio (Claude Code, Claude Desktop, Cursor, ...)
  football-api-mcp --http       MCP over Streamable HTTP at http://127.0.0.1:3333/mcp
                                (ChatGPT Developer mode and other remote-only clients;
                                expose it with a tunnel such as cloudflared or ngrok)
  football-api-mcp --hosted     MCP over Streamable HTTP for many users: each caller brings
                                their own API key as /mcp/<api-key> or "Authorization: Bearer"

Options:
  --host <host>    bind address for --http/--hosted (default 127.0.0.1, env MCP_HTTP_HOST)
  --port <port>    port for --http/--hosted (default 3333, env MCP_HTTP_PORT)
  --token <secret> require the secret as a path segment: /mcp/<secret> (env MCP_HTTP_TOKEN;
                   --http only)

Environment:
  FIVEDOLLARFOOTBALL_API_KEY   required except with --hosted — get a free key at
                               https://5dollarfootballapi.com
`);
  process.exit(0);
}

const parsePort = () => {
  const port = Number(opts.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`football-api-mcp: invalid --port ${opts.port}`);
    process.exit(1);
  }
  return port;
};

const serveUntilSignalled = (close) => {
  const shutdown = () => close().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
};

if (opts.hosted) {
  if (opts.token) {
    console.error('football-api-mcp: --token does not apply to --hosted (callers authenticate with their own API key)');
    process.exit(1);
  }
  // No retries: a 429 should reach the assistant at once instead of parking the
  // request for Retry-After seconds on a server shared by every caller.
  const clientFor = (key) => new Client(key, { maxRetries: 0 });
  const { url, close } = await startHttpServer({ clientFor, version, host: opts.host, port: parsePort() });
  console.error(`football-api-mcp ${version} ready (http, hosted) — MCP endpoint: ${url}/<api-key>`);
  serveUntilSignalled(close);
} else {
  const apiKey = process.env.FIVEDOLLARFOOTBALL_API_KEY;
  if (!apiKey) {
    console.error('football-api-mcp: set FIVEDOLLARFOOTBALL_API_KEY (get a free key at https://5dollarfootballapi.com)');
    process.exit(1);
  }

  const footballClient = new Client(apiKey);

  if (opts.http) {
    const { url, close } = await startHttpServer({
      footballClient, version, host: opts.host, port: parsePort(), token: opts.token,
    });
    console.error(`football-api-mcp ${version} ready (http) — MCP endpoint: ${url}`);
    if (!opts.token) {
      console.error('football-api-mcp: no --token set; anyone who can reach this URL can use your API key');
    }
    serveUntilSignalled(close);
  } else {
    const server = buildServer(footballClient, { version });
    await server.connect(new StdioServerTransport());
    console.error(`football-api-mcp ${version} ready (stdio)`);
  }
}
