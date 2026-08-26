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

Options:
  --host <host>    bind address for --http (default 127.0.0.1, env MCP_HTTP_HOST)
  --port <port>    port for --http (default 3333, env MCP_HTTP_PORT)
  --token <secret> require the secret as a path segment: /mcp/<secret> (env MCP_HTTP_TOKEN)

Environment:
  FIVEDOLLARFOOTBALL_API_KEY   required — get a free key at https://5dollarfootballapi.com
`);
  process.exit(0);
}

const apiKey = process.env.FIVEDOLLARFOOTBALL_API_KEY;
if (!apiKey) {
  console.error('football-api-mcp: set FIVEDOLLARFOOTBALL_API_KEY (get a free key at https://5dollarfootballapi.com)');
  process.exit(1);
}

const footballClient = new Client(apiKey);

if (opts.http) {
  const port = Number(opts.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`football-api-mcp: invalid --port ${opts.port}`);
    process.exit(1);
  }
  const { url, close } = await startHttpServer({
    footballClient, version, host: opts.host, port, token: opts.token,
  });
  console.error(`football-api-mcp ${version} ready (http) — MCP endpoint: ${url}`);
  if (!opts.token) {
    console.error('football-api-mcp: no --token set; anyone who can reach this URL can use your API key');
  }
  const shutdown = () => close().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} else {
  const server = buildServer(footballClient, { version });
  await server.connect(new StdioServerTransport());
  console.error(`football-api-mcp ${version} ready (stdio)`);
}
