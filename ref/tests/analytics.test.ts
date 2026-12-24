import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, type AppSettings } from '../shared/types.js';
import {
  accountIdToSteamId64,
  steamId64ToAccountId,
  parseSteamOrAccountIdentifiers,
  countryCodeToRegion,
} from '../server/steamClient.js';
import {
  classifyMatchMode,
  computeMatchAgeMinutes,
  computeMatchEndTimeMs,
  extractMatchBadge,
  normalizeRegion,
  parseNormalizedMatch,
  parseRetryAfterMs,
  parseUnixTimestampSec,
  passesMatchFilters,
} from '../server/deadlockProducer.js';
import {
  computeValuationCacheTtlMs,
  evaluateInventoryThreshold,
  parseLolzTokens,
} from '../server/valuationEngine.js';
import { parseProxyLine, parseProxyList } from '../server/httpProxyPool.js';
import {
  detectOnlineRadarTransition,
  isRadarCooldownActive,
} from '../server/deadlockRadar.js';
import { AppDatabase } from '../server/db.js';
import { createServer } from '../server/index.js';

// ============================================================================
// 1. SteamID Conversion & Identifier Parsing
// ============================================================================
test('SteamID 32-bit <-> 64-bit conversion uses exact BigInt offset 76561197960265728n', () => {
  assert.equal(accountIdToSteamId64(355439333), '76561198315705061');
  assert.equal(steamId64ToAccountId('76561198315705061'), 355439333);

  assert.equal(accountIdToSteamId64(1), '76561197960265729');
  assert.equal(steamId64ToAccountId('76561197960265729'), 1);

  assert.equal(accountIdToSteamId64(22202), '76561197960287930');
  assert.equal(steamId64ToAccountId(76561197960287930n), 22202);

  assert.throws(() => accountIdToSteamId64(0), RangeError);
  assert.throws(() => accountIdToSteamId64(-5), RangeError);
  assert.throws(() => steamId64ToAccountId('76561197960265728'), RangeError);
});

test('parseSteamOrAccountIdentifiers handles mixed 32-bit, 64-bit, URLs and deduplicates', () => {
  const input = `
    355439333
    https://steamcommunity.com/profiles/76561198315705061/
    76561197960287930, invalid_token, 12345
  `;
  const parsed = parseSteamOrAccountIdentifiers(input);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], { accountId: 355439333, steamId64: '76561198315705061' });
  assert.deepEqual(parsed[1], { accountId: 22202, steamId64: '76561197960287930' });
  assert.deepEqual(parsed[2], { accountId: 12345, steamId64: '76561197960278073' });
});

test('countryCodeToRegion and normalizeRegion map Deadlock enums and ISO codes', () => {
  assert.equal(countryCodeToRegion('RU'), 'CIS');
  assert.equal(countryCodeToRegion('ua'), 'CIS');
  assert.equal(countryCodeToRegion('DE'), 'Europe');
  assert.equal(countryCodeToRegion('US'), 'NA');
  assert.equal(countryCodeToRegion('BR'), 'SA');
  assert.equal(countryCodeToRegion('SG'), 'Asia');
  assert.equal(countryCodeToRegion('AU'), 'Oceania');
  assert.equal(countryCodeToRegion('ZZ'), 'Unknown');

  assert.equal(normalizeRegion(0), 'NA');
  assert.equal(normalizeRegion(1), 'Europe');
  assert.equal(normalizeRegion(4), 'CIS');
  assert.equal(normalizeRegion('us_south_central'), 'NA');
  assert.equal(normalizeRegion('se_asia'), 'Asia');
  assert.equal(normalizeRegion(null, 'PL'), 'Europe');
});

// ============================================================================
// 2. Deadlock Mode, Rank, Freshness & Defensive Parsing
// ============================================================================
test('classifyMatchMode detects Unranked, Ranked, StreetBrawl and excludes Private/Bot/Tutorial/HeroLabs', () => {
  // Numeric codes from /v1/matches/recently-fetched & /v1/matches/{id}/metadata
  assert.equal(classifyMatchMode(1, 1), 'Unranked');
  assert.equal(classifyMatchMode(4, 1), 'Ranked');
  assert.equal(classifyMatchMode(1, 4), 'StreetBrawl');

  // String enums from batch /v1/matches/metadata & /v1/matches/active
  assert.equal(classifyMatchMode('Unranked', 'Normal'), 'Unranked');
  assert.equal(classifyMatchMode('Ranked', 'KECitadelGameModeNormal'), 'Ranked');
  assert.equal(classifyMatchMode('Unranked', 'StreetBrawl'), 'StreetBrawl');
  assert.equal(classifyMatchMode('Unranked', 'KECitadelGameModeStreetBrawl'), 'StreetBrawl');

  // Excluded modes
  assert.equal(classifyMatchMode(2, 1), null); // PrivateLobby
  assert.equal(classifyMatchMode('PrivateLobby', 'StreetBrawl'), null);
  assert.equal(classifyMatchMode(3, 1), null); // CoopBot
  assert.equal(classifyMatchMode('CoopBot', 'Normal'), null);
  assert.equal(classifyMatchMode(6, 1), null); // Tutorial
  assert.equal(classifyMatchMode('Tutorial', 'Normal'), null);
  assert.equal(classifyMatchMode(7, 1), null); // HeroLabs
  assert.equal(classifyMatchMode('HeroLabs', 'Normal'), null);
  assert.equal(classifyMatchMode(1, 3), null); // Sandbox
});

test('extractMatchBadge prioritizes average_badge with fallback to average_badge_team0/team1', () => {
  assert.deepEqual(
    extractMatchBadge({ average_badge: 73, average_badge_team0: 0, average_badge_team1: 0 }),
    { badge: 73, tier: 7 },
  );
  assert.deepEqual(
    extractMatchBadge({ average_badge: null, average_badge_team0: 82, average_badge_team1: 88 }),
    { badge: 85, tier: 8 },
  );
  assert.deepEqual(
    extractMatchBadge({ average_badge: 0, average_badge_team0: 112, average_badge_team1: 0 }),
    { badge: 112, tier: 11 },
  );
  assert.deepEqual(
    extractMatchBadge({ average_badge: null, average_badge_team0: 0, average_badge_team1: 0 }),
    { badge: 0, tier: 0 },
  );
});

test('passesMatchFilters enforces freshness, modes, rank tier range, and regions', () => {
  const nowMs = Date.UTC(2026, 11, 24, 12, 0, 0);
  const startTimeSec = Math.floor(nowMs / 1000) - 2400; // started 40m ago
  const durationS = 2100; // 35m long -> ended 5m ago
  assert.equal(computeMatchEndTimeMs(startTimeSec, durationS), nowMs - 300_000);
  assert.equal(Math.round(computeMatchAgeMinutes(startTimeSec, durationS, nowMs)), 5);

  const cfg: AppSettings = {
    ...DEFAULT_SETTINGS,
    maxMatchAgeMinutes: 10,
    minRankTier: 5,
    maxRankTier: 10,
    includeUnrankedBadge: false,
    modes: { Unranked: false, Ranked: true, StreetBrawl: true },
    regions: { Europe: true, CIS: true, NA: false, SA: false, Asia: false, Oceania: false },
  };

  // Fresh, Ranked, tier 7, Europe -> PASS
  assert.equal(
    passesMatchFilters(
      { startTimeSec, durationS, mode: 'Ranked', rankTier: 7, region: 'Europe' },
      cfg,
      nowMs,
    ).ok,
    true,
  );

  // Stale (ended 15m ago > 10m) -> FAIL
  const staleRes = passesMatchFilters(
    { startTimeSec: startTimeSec - 600, durationS, mode: 'Ranked', rankTier: 7, region: 'Europe' },
    cfg,
    nowMs,
  );
  assert.equal(staleRes.ok, false);
  assert.match(staleRes.reason ?? '', /^stale:/);

  // Mode disabled (Unranked) -> FAIL
  assert.equal(
    passesMatchFilters(
      { startTimeSec, durationS, mode: 'Unranked', rankTier: 7, region: 'Europe' },
      cfg,
      nowMs,
    ).ok,
    false,
  );

  // Rank too low (tier 3 < 5) -> FAIL
  assert.equal(
    passesMatchFilters(
      { startTimeSec, durationS, mode: 'Ranked', rankTier: 3, region: 'Europe' },
      cfg,
      nowMs,
    ).ok,
    false,
  );

  // Region disabled (NA) -> FAIL
  assert.equal(
    passesMatchFilters(
      { startTimeSec, durationS, mode: 'Ranked', rankTier: 7, region: 'NA' },
      cfg,
      nowMs,
    ).ok,
    false,
  );
});

test('parseNormalizedMatch defensively parses ClickHouse SQL dates, batch metadata, and match_info wrapper', () => {
  assert.equal(parseUnixTimestampSec('2026-12-23 08:09:46'), Math.floor(Date.UTC(2026, 11, 23, 8, 9, 46) / 1000));
  assert.equal(parseUnixTimestampSec(1798013386), 1798013386);
  assert.equal(parseRetryAfterMs('15'), 15_000);

  // Batch metadata shape
  const batchMatch = parseNormalizedMatch({
    match_id: 159366751,
    start_time: '2026-12-23 08:09:46',
    duration_s: 812,
    match_mode: 'Unranked',
    game_mode: 'StreetBrawl',
    average_badge: 64,
    winning_team: 'Team0',
    players: [
      { account_id: 33458062, hero_id: 3, team: 'Team0', kills: 6, deaths: 2, assists: 9 },
      { account_id: 838614382, hero_id: 18, team: 'Team1', kills: 1, deaths: 3, assists: 9 },
      { account_id: 100001, hero_id: 1, team: 'Team0', kills: 4, deaths: 1, assists: 5 },
      { account_id: 100002, hero_id: 2, team: 'Team0', kills: 2, deaths: 4, assists: 7 },
      { account_id: 100003, hero_id: 4, team: 'Team1', kills: 3, deaths: 3, assists: 4 },
      { account_id: 100004, hero_id: 6, team: 'Team1', kills: 5, deaths: 2, assists: 1 },
    ],
  });
  assert.ok(batchMatch);
  assert.equal(batchMatch.mode, 'StreetBrawl');
  assert.equal(batchMatch.rankTier, 6);
  assert.equal(batchMatch.winningTeam, 0);
  assert.equal(batchMatch.needsEnrichment, false);
  assert.equal(batchMatch.players[1].team, 1);

  // Recently-fetched minimal shape needs enrichment
  const recentMatch = parseNormalizedMatch({
    match_id: 159984183,
    start_time: 1798100522,
    duration_s: 2571,
    match_mode: 4,
    game_mode: 1,
    average_badge: 73,
    players: [{ account_id: 355439333 }, { account_id: 268322664 }],
  });
  assert.ok(recentMatch);
  assert.equal(recentMatch.mode, 'Ranked');
  assert.equal(recentMatch.rankTier, 7);
  assert.equal(recentMatch.needsEnrichment, true);
});

// ============================================================================
// 3. Inventory Valuation Thresholds & Caching
// ============================================================================
test('evaluateInventoryThreshold supports BY_GAME_OR and TOTAL_USD modes accurately', () => {
  const byGameCfg = {
    mode: 'BY_GAME_OR' as const,
    minTotalUsd: 100,
    cs2Enabled: true,
    cs2MinUsd: 80,
    dotaEnabled: true,
    dotaMinUsd: 60,
    rustEnabled: false,
    rustMinUsd: 20,
  };

  // Passes via Dota >= 60 even though CS2 < 80
  const r1 = evaluateInventoryThreshold({ cs2Usd: 25, dotaUsd: 60, rustUsd: 0, totalUsd: 85 }, byGameCfg);
  assert.equal(r1.passed, true);
  assert.deepEqual(r1.matchedGames, ['dota']);

  // Fails because Rust is disabled even though rustUsd = 200
  const r2 = evaluateInventoryThreshold({ cs2Usd: 10, dotaUsd: 10, rustUsd: 200, totalUsd: 220 }, byGameCfg);
  assert.equal(r2.passed, false);

  // TOTAL_USD mode sums enabled games
  const totalCfg = {
    ...byGameCfg,
    mode: 'TOTAL_USD' as const,
    minTotalUsd: 100,
    cs2Enabled: true,
    dotaEnabled: true,
    rustEnabled: false,
  };
  assert.equal(
    evaluateInventoryThreshold({ cs2Usd: 55, dotaUsd: 45, rustUsd: 0, totalUsd: 100 }, totalCfg).passed,
    true,
  );
  assert.equal(
    evaluateInventoryThreshold({ cs2Usd: 40, dotaUsd: 40, rustUsd: 500, totalUsd: 580 }, totalCfg).passed,
    false,
  );
});

test('computeValuationCacheTtlMs and parseLolzTokens behave cleanly', () => {
  assert.equal(
    computeValuationCacheTtlMs('private', { valuedCacheHours: 4, emptyPrivateCacheHours: 18 }),
    18 * 3600_000,
  );
  assert.equal(
    computeValuationCacheTtlMs('empty', { valuedCacheHours: 4, emptyPrivateCacheHours: 18 }),
    18 * 3600_000,
  );
  assert.equal(
    computeValuationCacheTtlMs('ok', { valuedCacheHours: 5, emptyPrivateCacheHours: 18 }),
    5 * 3600_000,
  );
  assert.deepEqual(parseLolzTokens('# comment\nBearer tokA\ntokB\ntokA\n  '), ['tokA', 'tokB']);
});

// ============================================================================
// 4. HTTP Proxy List Parsing
// ============================================================================
test('parseProxyLine and parseProxyList handle all common proxy formats and deduplicate', () => {
  const p1 = parseProxyLine('http://alice:s3cr3t@198.51.100.10:8080');
  assert.ok(p1);
  assert.equal(p1.host, '198.51.100.10');
  assert.equal(p1.port, 8080);
  assert.equal(p1.username, 'alice');
  assert.equal(p1.password, 's3cr3t');

  const p2 = parseProxyLine('203.0.113.25:3128');
  assert.ok(p2);
  assert.equal(p2.url, 'http://203.0.113.25:3128');

  const p3 = parseProxyLine('203.0.113.26:8000:bob:p@ss:word');
  assert.ok(p3);
  assert.equal(p3.host, '203.0.113.26');
  assert.equal(p3.port, 8000);
  assert.equal(p3.username, 'bob');
  assert.equal(p3.password, 'p@ss:word');

  const p4 = parseProxyLine('user1:pass1@proxy.example.com:9000');
  assert.ok(p4);
  assert.equal(p4.host, 'proxy.example.com');
  assert.equal(p4.port, 9000);
  assert.equal(p4.username, 'user1');

  assert.equal(parseProxyLine('# comment'), null);
  assert.equal(parseProxyLine('bad_line_without_port'), null);
  assert.equal(parseProxyLine('1.2.3.4:99999'), null);

  const list = parseProxyList(`
    # My proxies
    203.0.113.25:3128
    http://203.0.113.25:3128
    https://u:p@198.51.100.1:443
    198.51.100.2:8080:usr:pwd
    invalid
  `);
  assert.equal(list.length, 3);
});

// ============================================================================
// 5. Online Radar Transitions & SQLite Repository
// ============================================================================
test('detectOnlineRadarTransition & 12h cooldown logic', () => {
  assert.equal(detectOnlineRadarTransition('1422450', null, 1), 'exited_deadlock');
  assert.equal(detectOnlineRadarTransition('1422450', '730', 1), 'exited_deadlock');
  assert.equal(detectOnlineRadarTransition('1422450', null, 0), null); // went offline
  assert.equal(detectOnlineRadarTransition(null, '1422450', 1), 'entered_deadlock');
  assert.equal(detectOnlineRadarTransition('1422450', '1422450', 1), null);

  const now = 1_800_000_000_000;
  assert.equal(isRadarCooldownActive(now - 6 * 3600_000, now), true);
  assert.equal(isRadarCooldownActive(now - 13 * 3600_000, now), false);
  assert.equal(isRadarCooldownActive(null, now), false);
});

test('AppDatabase (:memory:) persists radar_pool, feed notes, and 24h/all-time analytics', () => {
  const db = new AppDatabase(':memory:');
  try {
    db.upsertRadarPlayer({
      accountId: 355439333,
      steamId64: '76561198315705061',
      personaName: 'TestPlayer',
      rankTier: 7,
      lastMode: 'Ranked',
      region: 'Europe',
      cs2Usd: 120,
      dotaUsd: 30,
      rustUsd: 0,
      totalUsd: 150,
      passedThreshold: true,
      valuationStatus: 'ok',
      inventoryCheckedAt: Date.now(),
    });

    const queryRes = db.queryRadarPool({ search: 'TestPlayer', passedOnly: true });
    assert.equal(queryRes.total, 1);
    assert.equal(queryRes.items[0].totalUsd, 150);

    const card = db.insertFeedCard({
      accountId: 355439333,
      steamId64: '76561198315705061',
      personaName: 'TestPlayer',
      avatarFull: '',
      profileUrl: 'https://steamcommunity.com/profiles/76561198315705061/',
      personaState: 1,
      gameId: '1422450',
      locCountryCode: 'DE',
      source: 'match_stream',
      radarEvent: null,
      matchId: 159984183,
      matchMode: 'Ranked',
      matchEndTimeMs: Date.now() - 120_000,
      matchDurationS: 1800,
      rankBadge: 73,
      rankTier: 7,
      rankName: 'Emissary',
      rankColor: '#b47feb',
      region: 'Europe',
      heroId: 1,
      heroName: 'Infernus',
      kills: 10,
      deaths: 3,
      assists: 8,
      team: 0,
      winningTeam: 0,
      cs2Usd: 120,
      dotaUsd: 30,
      rustUsd: 0,
      totalUsd: 150,
      valuationProvider: 'lolz',
      roster: [],
      note: '',
      createdAt: Date.now(),
    });
    const updated = db.updateFeedCardNote(card.id, 'High-value CS2 inventory');
    assert.equal(updated?.note, 'High-value CS2 inventory');

    const now = Date.now();
    db.recordAnalytics('match_seen', 'Ranked', 'match_stream', 2, now);
    db.recordAnalytics('player_checked', 'Ranked', 'match_stream', 10, now);
    db.recordAnalytics('player_passed', 'Ranked', 'match_stream', 3, now);
    db.recordAnalytics('match_seen', 'StreetBrawl', 'match_stream', 5, now - 48 * 3600_000);

    const snap = db.getAnalyticsSnapshot();
    assert.equal(snap.last24h.matchesSeen, 2);
    assert.equal(snap.last24h.playersChecked, 10);
    assert.equal(snap.last24h.playersPassed, 3);
    assert.equal(snap.allTime.matchesSeen, 7);
    assert.equal(snap.byModeAllTime.StreetBrawl.matchesSeen, 5);
  } finally {
    db.close();
  }
});

test('Fastify server endpoints (bootstrap, settings, radar import/export, analytics) work end-to-end', async () => {
  const ctx = await createServer({ dbPath: ':memory:', skipAssetInit: true });
  try {
    const bootRes = await ctx.app.inject({ method: 'GET', url: '/api/bootstrap' });
    assert.equal(bootRes.statusCode, 200);
    const boot = bootRes.json();
    assert.equal(boot.settings.maxMatchAgeMinutes, 10);
    assert.equal(boot.status.dbDriver, 'node:sqlite');

    const saveRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: {
        maxMatchAgeMinutes: 25,
        theme: 'light',
        httpProxies: '203.0.113.25:3128\n203.0.113.26:8000:u:p',
      },
    });
    assert.equal(saveRes.statusCode, 200);
    const saved = saveRes.json();
    assert.equal(saved.settings.maxMatchAgeMinutes, 25);
    assert.equal(saved.settings.theme, 'light');
    assert.equal(saved.status.proxyCount, 2);

    const impRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/radar/import',
      payload: { text: '355439333\n76561197960287930', enrich: false },
    });
    assert.equal(impRes.statusCode, 200);
    assert.equal(impRes.json().imported, 2);

    const csvRes = await ctx.app.inject({ method: 'GET', url: '/api/radar/export?format=csv' });
    assert.equal(csvRes.statusCode, 200);
    assert.match(csvRes.body, /76561198315705061/);
    assert.match(csvRes.body, /76561197960287930/);
  } finally {
    await ctx.app.close();
  }
});
