#!/usr/bin/env node
import { createRequire } from 'node:module';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from 'fivedollarfootball';
import { buildServer } from './server.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json');

const apiKey = process.env.FIVEDOLLARFOOTBALL_API_KEY;
if (!apiKey) {
  console.error('football-api-mcp: set FIVEDOLLARFOOTBALL_API_KEY (get a free key at https://5dollarfootballapi.com)');
  process.exit(1);
}

const server = buildServer(new Client(apiKey), { version });
await server.connect(new StdioServerTransport());
console.error(`football-api-mcp ${version} ready (stdio)`);
