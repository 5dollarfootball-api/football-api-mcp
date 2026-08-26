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
