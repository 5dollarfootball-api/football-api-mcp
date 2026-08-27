// In-memory MCP client <-> server tests with a stubbed football client. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer } from '../src/server.js';

function stubFootballClient(overrides = {}) {
  const paged = { data: [{ id: 1 }], pagination: { page: 1, has_more: false } };
  return {
    fixtures: async () => paged,
    fixture: async () => ({ id: 1 }),
    fixtureOdds: async () => ({ '1x2': {} }),
    oddsHistory: async () => paged,
    bookmakers: async () => [{ slug: 'bet365' }],
    standings: async () => ({ table: [] }),
    leagues: async () => paged,
    countries: async () => paged,
    leagueFixtures: async () => paged,
    teamFixtures: async () => paged,
    status: async () => ({ plan: 'pro' }),
    ...overrides,
  };
}

async function connectedPair(footballClient) {
  const server = buildServer(footballClient, { version: '0.0.0-test' });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

test('registers the full tool set', async () => {
  const client = await connectedPair(stubFootballClient());
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    'get_account_status', 'get_bookmakers', 'get_fixture', 'get_fixture_odds',
    'get_fixtures', 'get_league_fixtures', 'get_odds_history', 'get_standings',
    'get_team_fixtures', 'search_countries', 'search_leagues',
  ]);
});

test('get_fixtures converts date into a 24h UTC window', async () => {
  let captured;
  const client = await connectedPair(stubFootballClient({
    fixtures: async (params) => { captured = params; return { data: [], pagination: null }; },
  }));
  await client.callTool({ name: 'get_fixtures', arguments: { date: '2026-08-22' } });
  assert.equal(captured.startTime.toISOString(), '2026-08-22T00:00:00.000Z');
  assert.equal(captured.endTime.toISOString(), '2026-08-23T00:00:00.000Z');
});

test('get_fixture maps include flags', async () => {
  let captured;
  const client = await connectedPair(stubFootballClient({
    fixture: async (id, params) => { captured = { id, params }; return { id }; },
  }));
  await client.callTool({
    name: 'get_fixture',
    arguments: { fixture_id: 42, include_events: true, include_stats: true },
  });
  assert.equal(captured.id, 42);
  assert.deepEqual(captured.params.include, ['events', 'stats']);
});

test('tool results are JSON text', async () => {
  const client = await connectedPair(stubFootballClient());
  const result = await client.callTool({ name: 'get_account_status', arguments: {} });
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(result.content[0].text), { plan: 'pro' });
});

test('API errors surface as isError with code and request id', async () => {
  const err = Object.assign(new Error('No fixture with id 9.'), {
    code: 'fixture_not_found', status: 404, requestId: 'req_x1',
  });
  const client = await connectedPair(stubFootballClient({
    fixture: async () => { throw err; },
  }));
  const result = await client.callTool({ name: 'get_fixture', arguments: { fixture_id: 9 } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /fixture_not_found/);
  assert.match(result.content[0].text, /req_x1/);
});

test('invalid date is a tool error, not a crash', async () => {
  const client = await connectedPair(stubFootballClient());
  const result = await client.callTool({ name: 'get_fixtures', arguments: { date: 'yesterday' } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /invalid date/);
});

test('every tool is annotated read-only', async () => {
  const client = await connectedPair(stubFootballClient());
  const { tools } = await client.listTools();
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations?.destructiveHint, false, tool.name);
  }
});

test('prompts are registered and render with arguments', async () => {
  const client = await connectedPair(stubFootballClient());
  const { prompts } = await client.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name).sort(),
    ['corner-scout', 'odds-movement-report', 'todays-briefing']);
  const rendered = await client.getPrompt({
    name: 'odds-movement-report',
    arguments: { fixture_id: '42', market: 'corner' },
  });
  assert.match(rendered.messages[0].content.text, /fixture 42/);
  assert.match(rendered.messages[0].content.text, /market=corner/);
});

test('resources are registered and readable', async () => {
  const client = await connectedPair(stubFootballClient({
    bookmakers: async () => [{ slug: 'bet365' }],
  }));
  const { resources } = await client.listResources();
  assert.deepEqual(resources.map((r) => r.uri).sort(),
    ['football://bookmakers', 'football://leagues/popular']);
  const read = await client.readResource({ uri: 'football://bookmakers' });
  assert.deepEqual(JSON.parse(read.contents[0].text), [{ slug: 'bet365' }]);
});
