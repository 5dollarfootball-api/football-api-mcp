import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

/**
 * MCP server exposing the 5DollarFootballAPI (https://5dollarfootballapi.com)
 * as read-only tools. `footballClient` is an instance of the official
 * `fivedollarfootball` npm client (injected so tests can pass a stub).
 */
export function buildServer(footballClient, { version = '0.0.0' } = {}) {
  const server = new McpServer({ name: 'football-api-mcp', version });

  // Every tool only reads. Saying so explicitly matters: clients that honour
  // annotations (ChatGPT in particular) otherwise assume the worst — "public
  // write / destructive" — and ask for confirmation on every single call.
  const READ_ONLY = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };

  const ok = (payload) => ({
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  });

  const run = (handler) => async (args) => {
    try {
      return ok(await handler(args ?? {}));
    } catch (err) {
      const bits = [err.message];
      if (err.code) bits.push(`code=${err.code}`);
      if (err.status) bits.push(`http=${err.status}`);
      if (err.requestId) bits.push(`request_id=${err.requestId}`);
      return { isError: true, content: [{ type: 'text', text: bits.join(' | ') }] };
    }
  };

  const paged = ({ data, pagination }) => ({ results: data, pagination });

  const dateWindow = (date) => {
    if (!date) return {};
    const start = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(start.getTime())) throw new Error(`invalid date: ${date} (expected YYYY-MM-DD)`);
    return { startTime: start, endTime: new Date(start.getTime() + 24 * 3600 * 1000) };
  };

  const STATUS = z.enum(['all', 'scheduled', 'live', 'finished']).optional()
    .describe('Filter by match status (default all)');
  const LANG = z.string().optional()
    .describe('Language code for team/league names, e.g. en, es, de, ja, zh-cn');
  const PAGE = z.number().int().min(1).optional().describe('Page number (default 1)');

  server.registerTool('get_fixtures', {
    description: 'List football fixtures for a calendar day (UTC). Defaults to today. Includes live scores, corners and cards for each match.',
    annotations: READ_ONLY,
    inputSchema: {
      date: z.string().optional().describe('Day to list, YYYY-MM-DD (UTC). Default: today'),
      league_id: z.number().int().optional().describe('Only this league'),
      status: STATUS,
      lang: LANG,
      page: PAGE,
    },
  }, run(async ({ date, league_id, status, lang, page }) =>
    paged(await footballClient.fixtures({ ...dateWindow(date), league: league_id, status, lang, page }))));

  server.registerTool('get_fixture', {
    description: 'Get one fixture by id, optionally with the event timeline (goals, cards, corners) and match statistics.',
    annotations: READ_ONLY,
    inputSchema: {
      fixture_id: z.number().int().describe('Fixture id'),
      include_events: z.boolean().optional().describe('Include the event timeline'),
      include_stats: z.boolean().optional().describe('Include match statistics'),
      lang: LANG,
    },
  }, run(async ({ fixture_id, include_events, include_stats, lang }) => {
    const include = [
      ...(include_events ? ['events'] : []),
      ...(include_stats ? ['stats'] : []),
    ];
    return footballClient.fixture(fixture_id, { include: include.length ? include : undefined, lang });
  }));

  server.registerTool('get_fixture_odds', {
    description: 'Current betting odds for a fixture: 1x2, Asian handicap, goal line, corner line, card lines, BTTS — per bookmaker.',
    annotations: READ_ONLY,
    inputSchema: {
      fixture_id: z.number().int().describe('Fixture id'),
      market: z.string().optional().describe('One market only, e.g. 1x2, asian, goalline, corner, cards, btts (default: all)'),
      bookmakers: z.array(z.string()).optional().describe('Bookmaker slugs, e.g. ["bet365","pinnacle"] (default bet365; GET bookmakers via get_bookmakers)'),
    },
  }, run(async ({ fixture_id, market, bookmakers }) =>
    footballClient.fixtureOdds(fixture_id, { market, bookmakers })));

  server.registerTool('get_odds_history', {
    description: 'Full price-movement history (every recorded tick) for one fixture and market. Each tick has the price, match minute, running score and UTC timestamp.',
    annotations: READ_ONLY,
    inputSchema: {
      fixture_id: z.number().int().describe('Fixture id'),
      market: z.string().describe('Market: 1x2, asian, goalline, corner, corner_asian, cards, cards_asian, btts, or a *_half variant'),
      bookmaker: z.string().optional().describe('Bookmaker slug (default bet365)'),
      page: PAGE,
    },
  }, run(async ({ fixture_id, market, bookmaker, page }) =>
    paged(await footballClient.oddsHistory(fixture_id, market, { bookmaker, page }))));

  server.registerTool('get_bookmakers', {
    description: 'List the bookmaker slugs usable in the odds tools.',
    annotations: READ_ONLY,
    inputSchema: {},
  }, run(async () => footballClient.bookmakers()));

  server.registerTool('get_standings', {
    description: 'League table for a league and season. type "corner" and "card" return corner/card standings instead of points.',
    annotations: READ_ONLY,
    inputSchema: {
      league_id: z.number().int().describe('League id'),
      season: z.string().optional().describe('Season, e.g. "2026" or "26/27" (default: current). Some leagues have no season records; for those season_not_found carries season_addressing "date": omit season instead of trying other spellings'),
      type: z.enum(['total', 'corner', 'card']).optional().describe('Table type (default total)'),
      lang: LANG,
    },
  }, run(async ({ league_id, season, type, lang }) =>
    footballClient.standings(league_id, { season, type, lang })));

  server.registerTool('search_leagues', {
    description: 'Find leagues by name, country or popularity. Use this to discover league ids.',
    annotations: READ_ONLY,
    inputSchema: {
      search: z.string().optional().describe('League name substring'),
      country_id: z.number().int().optional().describe('Only this country (see search_countries)'),
      popular: z.boolean().optional().describe('Only popular leagues'),
      lang: LANG,
      page: PAGE,
    },
  }, run(async ({ search, country_id, popular, lang, page }) =>
    paged(await footballClient.leagues({ search, country: country_id, popular, lang, page }))));

  server.registerTool('search_countries', {
    description: 'List countries (optionally filtered by name substring), for use with search_leagues.',
    annotations: READ_ONLY,
    inputSchema: {
      search: z.string().optional().describe('Country name substring'),
      lang: LANG,
      page: PAGE,
    },
  }, run(async ({ search, lang, page }) => paged(await footballClient.countries({ search, lang, page }))));

  server.registerTool('get_league_fixtures', {
    description: "A league's fixtures and results, newest first, optionally for one season. A 404 season_not_found affects only that league and season: other calls are unaffected.",
    annotations: READ_ONLY,
    inputSchema: {
      league_id: z.number().int().describe('League id'),
      season: z.string().optional().describe('Season, e.g. "2026" or "26/27" (default: the plan\'s full window plus upcoming fixtures). Some leagues have no season records; for those season_not_found carries season_addressing "date": omit season instead of trying other spellings'),
      status: STATUS,
      lang: LANG,
      page: PAGE,
    },
  }, run(async ({ league_id, season, status, lang, page }) =>
    paged(await footballClient.leagueFixtures(league_id, { season, status, lang, page }))));

  server.registerTool('get_team_fixtures', {
    description: "A team's matches home or away, most recent first.",
    annotations: READ_ONLY,
    inputSchema: {
      team_id: z.number().int().describe('Team id'),
      status: STATUS,
      lang: LANG,
      page: PAGE,
    },
  }, run(async ({ team_id, status, lang, page }) =>
    paged(await footballClient.teamFixtures(team_id, { status, lang, page }))));

  server.registerTool('get_account_status', {
    description: 'Your API plan, usage and rate-limit state.',
    annotations: READ_ONLY,
    inputSchema: {},
  }, run(async () => footballClient.status()));

  // ------------------------------------------------------------- prompts

  server.registerPrompt('todays-briefing', {
    title: "Today's football briefing",
    description: 'Summarize the most interesting fixtures of a day: kickoff times, live scores, standout results.',
    argsSchema: {
      date: z.string().optional().describe('Day to brief, YYYY-MM-DD (UTC). Default: today'),
    },
  }, ({ date }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `Use the get_fixtures tool${date ? ` with date=${date}` : ''} to fetch the day's football fixtures, `
          + 'then write a short briefing: group matches by league, lead with anything in play or finished with a '
          + 'surprising score, note corner counts where they stand out, and list notable upcoming kickoffs with times in UTC.',
      },
    }],
  }));

  server.registerPrompt('odds-movement-report', {
    title: 'Odds movement report',
    description: 'Analyze how the betting market moved on one fixture: opening vs closing, key swings, in-play reaction.',
    argsSchema: {
      fixture_id: z.string().describe('Fixture id (find one via get_fixtures)'),
      market: z.string().optional().describe('Market to analyze, e.g. 1x2, asian, corner (default 1x2)'),
    },
  }, ({ fixture_id, market }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `Use get_fixture on fixture ${fixture_id} for context, then get_odds_history with market=${market || '1x2'} `
          + 'to pull the full tick history. Report: opening vs latest pre-match price for each side with percentage moves, '
          + 'which side the money favoured, any line changes, and how prices reacted in play to goals or cards. '
          + 'Finish with a one-sentence plain-language read of what the market believed.',
      },
    }],
  }));

  server.registerPrompt('corner-scout', {
    title: 'Corner stats scout',
    description: "Scout a league's corner tendencies from its corner standings and recent results.",
    argsSchema: {
      league_id: z.string().describe('League id (find one via search_leagues)'),
    },
  }, ({ league_id }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `Use get_standings with league_id=${league_id} and type=corner, plus get_league_fixtures with status=finished `
          + 'for the recent matches. Identify the teams generating and conceding the most corners, call out any team whose '
          + 'corner numbers diverge from their league position, and summarize which upcoming pairings look corner-heavy.',
      },
    }],
  }));

  // ----------------------------------------------------------- resources

  server.registerResource('popular-leagues', 'football://leagues/popular', {
    title: 'Popular leagues',
    description: 'The popular football leagues with their ids, for use with the league tools.',
    mimeType: 'application/json',
  }, async (uri) => ({
    contents: [{
      uri: uri.href,
      mimeType: 'application/json',
      text: JSON.stringify((await footballClient.leagues({ popular: true, perPage: 100 })).data, null, 2),
    }],
  }));

  server.registerResource('bookmakers', 'football://bookmakers', {
    title: 'Bookmakers',
    description: 'The bookmaker slugs accepted by the odds tools.',
    mimeType: 'application/json',
  }, async (uri) => ({
    contents: [{
      uri: uri.href,
      mimeType: 'application/json',
      text: JSON.stringify(await footballClient.bookmakers(), null, 2),
    }],
  }));

  return server;
}
