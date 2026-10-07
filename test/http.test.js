// Streamable HTTP transport tests: real MCP client over loopback, stubbed football client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startHttpServer } from '../src/http.js';

const stub = {
  fixtures: async () => ({ data: [{ id: 1 }], pagination: { page: 1, has_more: false } }),
  status: async () => ({ plan: 'free' }),
};

async function withServer(opts, fn) {
  const server = await startHttpServer({ footballClient: stub, version: '0.0.0-test', port: 0, ...opts });
  try {
    await fn(server);
  } finally {
    await server.close();
  }
}

async function connect(url) {
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}

test('serves the tool set over Streamable HTTP', async () => {
  await withServer({}, async ({ url }) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const client = await connect(url);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 11);
    const result = await client.callTool({ name: 'get_account_status', arguments: {} });
    assert.deepEqual(JSON.parse(result.content[0].text), { plan: 'free' });
    await client.close();
  });
});

test('handles independent requests without a session (stateless)', async () => {
  await withServer({}, async ({ url }) => {
    const a = await connect(url);
    const b = await connect(url);
    const [ra, rb] = await Promise.all([
      a.callTool({ name: 'get_fixtures', arguments: {} }),
      b.callTool({ name: 'get_fixtures', arguments: {} }),
    ]);
    assert.equal(JSON.parse(ra.content[0].text).results[0].id, 1);
    assert.equal(JSON.parse(rb.content[0].text).results[0].id, 1);
    await Promise.all([a.close(), b.close()]);
  });
});

test('token gates the endpoint path', async () => {
  await withServer({ token: 's3cret' }, async ({ url }) => {
    assert.match(url, /\/mcp\/s3cret$/);
    const bare = url.replace('/mcp/s3cret', '/mcp');
    const res = await fetch(bare, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 404);
    const client = await connect(url);
    assert.equal((await client.listTools()).tools.length, 11);
    await client.close();
  });
});

test('health endpoint does not leak the token', async () => {
  await withServer({ token: 's3cret' }, async ({ url }) => {
    const origin = new URL(url).origin;
    const body = await (await fetch(`${origin}/healthz`)).json();
    assert.equal(body.name, 'football-api-mcp');
    assert.equal(body.mcp, '/mcp/<token>');
    assert.ok(!JSON.stringify(body).includes('s3cret'));
  });
});

test('GET and DELETE on the endpoint are 405 (stateless has no stream to open)', async () => {
  await withServer({}, async ({ url }) => {
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(url, { method, headers: { accept: 'text/event-stream' } });
      assert.equal(res.status, 405, method);
      assert.equal(res.headers.get('allow'), 'POST');
    }
  });
});

// ---------------------------------------------------------------- hosted mode

const KEY_A = `fb_live_${'a'.repeat(32)}`;
const KEY_B = `fb_live_${'b'.repeat(32)}`;

// Each caller's client echoes the key it was built with, so a test can tell whose it got.
async function withHostedServer(fn) {
  const seen = [];
  const clientFor = (key) => {
    seen.push(key);
    return { status: async () => ({ key }) };
  };
  const server = await startHttpServer({ clientFor, version: '0.0.0-test', port: 0 });
  try {
    await fn({ ...server, seen });
  } finally {
    await server.close();
  }
}

async function whoAmI(client) {
  const result = await client.callTool({ name: 'get_account_status', arguments: {} });
  return JSON.parse(result.content[0].text).key;
}

const post = (url, headers = {}) => fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
});

test('hosted: API key as a path segment', async () => {
  await withHostedServer(async ({ url }) => {
    assert.match(url, /\/mcp$/);
    const client = await connect(`${url}/${KEY_A}`);
    assert.equal((await client.listTools()).tools.length, 11);
    assert.equal(await whoAmI(client), KEY_A);
    await client.close();
  });
});

test('hosted: API key as a Bearer header', async () => {
  await withHostedServer(async ({ url }) => {
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${KEY_B}` } },
    }));
    assert.equal(await whoAmI(client), KEY_B);
    await client.close();
  });
});

test('hosted: concurrent callers each spend their own key', async () => {
  await withHostedServer(async ({ url }) => {
    const a = await connect(`${url}/${KEY_A}`);
    const b = await connect(`${url}/${KEY_B}`);
    const [ka, kb] = await Promise.all([whoAmI(a), whoAmI(b)]);
    assert.equal(ka, KEY_A);
    assert.equal(kb, KEY_B);
    await Promise.all([a.close(), b.close()]);
  });
});

test('hosted: missing or malformed key is 401 and never builds a client', async () => {
  await withHostedServer(async ({ url, seen }) => {
    const attempts = [
      post(url),
      post(`${url}/not-a-key`),
      post(`${url}/fb_live_short`),
      post(url, { authorization: 'Bearer nope' }),
      post(url, { authorization: `Basic ${KEY_A}` }),
    ];
    for (const res of await Promise.all(attempts)) {
      assert.equal(res.status, 401);
      const body = await res.json();
      assert.match(body.error.message, /API key/);
    }
    assert.deepEqual(seen, []);
  });
});

test('hosted: unknown paths are 404, non-POST is 405, health leaks nothing', async () => {
  await withHostedServer(async ({ url }) => {
    const origin = new URL(url).origin;
    assert.equal((await post(`${origin}/mcp/${KEY_A}/extra`)).status, 404);
    assert.equal((await post(`${origin}/other`)).status, 404);
    assert.equal((await fetch(`${url}/${KEY_A}`, { headers: { accept: 'text/event-stream' } })).status, 405);
    const health = await (await fetch(`${origin}/healthz`)).json();
    assert.equal(health.mcp, '/mcp/<api-key>');
  });
});

// ------------------------------------------------------- opened in a browser

const BROWSER_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

test('a browser opening the endpoint gets a help page instead of a JSON-RPC error', async () => {
  await withServer({}, async ({ url }) => {
    const res = await fetch(url, { headers: { accept: BROWSER_ACCEPT } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const html = await res.text();
    assert.match(html, /MCP server, not a web page/);
    assert.ok(!html.includes('API key, so treat'));
  });
});

test('hosted: the help page never echoes the key from the path', async () => {
  await withHostedServer(async ({ url, seen }) => {
    const res = await fetch(`${url}/${KEY_A}`, { headers: { accept: BROWSER_ACCEPT } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    const html = await res.text();
    assert.match(html, /treat it like a password/);
    assert.ok(!html.includes(KEY_A));
    assert.deepEqual(seen, []);
    // Off the endpoint a browser still gets a plain 404.
    assert.equal((await fetch(`${new URL(url).origin}/other`, { headers: { accept: BROWSER_ACCEPT } })).status, 404);
  });
});
