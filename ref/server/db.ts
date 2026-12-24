import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  ALL_MODES,
  DEFAULT_RANKS,
  DEFAULT_SETTINGS,
  type AllowedMatchMode,
  type AnalyticsSnapshot,
  type AppSettings,
  type CheckLogEntry,
  type FeedCard,
  type FeedSource,
  type FunnelMetrics,
  type InventoryValuation,
  type RadarPoolRow,
  type RadarPoolStats,
  type RankTierInfo,
  type RosterPlayer,
} from '../shared/types.js';

const require = createRequire(import.meta.url);

export interface SqliteStatementLike {
  run(...params: unknown[]): { changes?: number | bigint; lastInsertRowid?: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

export interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

export type SqliteDriverName = 'node:sqlite' | 'better-sqlite3';

function openSqlite(filePath: string): { db: SqliteDatabaseLike; driver: SqliteDriverName } {
  const dir = path.dirname(filePath);
  if (filePath !== ':memory:' && dir && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Primary: Node built-in node:sqlite (DatabaseSync)
  try {
    const nodeSqlite = require('node:sqlite') as {
      DatabaseSync: new (path: string) => SqliteDatabaseLike;
    };
    if (nodeSqlite && typeof nodeSqlite.DatabaseSync === 'function') {
      const db = new nodeSqlite.DatabaseSync(filePath);
      return { db, driver: 'node:sqlite' };
    }
  } catch {
    // Fallback to better-sqlite3 below
  }

  // Fallback: better-sqlite3
  try {
    const BetterSqlite3 = require('better-sqlite3') as new (path: string) => SqliteDatabaseLike;
    const db = new BetterSqlite3(filePath);
    return { db, driver: 'better-sqlite3' };
  } catch (err) {
    throw new Error(
      `Failed to initialize SQLite (tried node:sqlite and better-sqlite3): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function toNum(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function toStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : v == null ? fallback : String(v);
}

function toNullableStr(v: unknown): string | null {
  return v == null ? null : String(v);
}

function toNullableNum(v: unknown): number | null {
  if (v == null) return null;
  const n = toNum(v, Number.NaN);
  return Number.isFinite(n) ? n : null;
}

export interface UpsertRadarPoolInput {
  accountId: number;
  steamId64: string;
  personaName?: string;
  avatarFull?: string;
  rankTier?: number;
  lastMode?: string;
  region?: string;
  totalUsd?: number;
  cs2Usd?: number;
  dotaUsd?: number;
  rustUsd?: number;
  lastMatchId?: number | null;
  lastTeammatesJson?: string;
  lastGameId?: string | null;
  personaState?: number;
  locCountryCode?: string | null;
  passedThreshold?: boolean;
  valuationStatus?: string;
  inventoryCheckedAt?: number | null;
  lastTriggerAt?: number | null;
  source?: string;
}

export interface RadarPoolQuery {
  search?: string;
  rankTier?: number | null;
  mode?: string | null;
  region?: string | null;
  minUsd?: number | null;
  passedOnly?: boolean;
  limit?: number;
  offset?: number;
}

export class AppDatabase {
  readonly db: SqliteDatabaseLike;
  readonly driver: SqliteDriverName;

  constructor(dbPath: string = path.resolve(process.cwd(), 'data', 'deadlock-analytics.db')) {
    const opened = openSqlite(dbPath);
    this.db = opened.db;
    this.driver = opened.driver;
    this.initPragmas();
    this.initSchema();
  }

  private initPragmas(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
    `);
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS asset_cache (
        cache_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS price_cache (
        app_id INTEGER PRIMARY KEY,
        prices_json TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS seen_matches (
        match_id INTEGER PRIMARY KEY,
        seen_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_seen_matches_at ON seen_matches(seen_at);

      CREATE TABLE IF NOT EXISTS radar_pool (
        account_id INTEGER PRIMARY KEY,
        steam_id64 TEXT NOT NULL UNIQUE,
        persona_name TEXT NOT NULL DEFAULT '',
        avatar_full TEXT NOT NULL DEFAULT '',
        rank_tier INTEGER NOT NULL DEFAULT 0,
        last_mode TEXT NOT NULL DEFAULT 'Unranked',
        region TEXT NOT NULL DEFAULT 'Unknown',
        total_usd REAL NOT NULL DEFAULT 0,
        cs2_usd REAL NOT NULL DEFAULT 0,
        dota_usd REAL NOT NULL DEFAULT 0,
        rust_usd REAL NOT NULL DEFAULT 0,
        last_match_id INTEGER,
        last_teammates_json TEXT NOT NULL DEFAULT '[]',
        last_game_id TEXT,
        persona_state INTEGER NOT NULL DEFAULT 0,
        loc_country_code TEXT,
        passed_threshold INTEGER NOT NULL DEFAULT 0,
        valuation_status TEXT NOT NULL DEFAULT 'unchecked',
        inventory_checked_at INTEGER,
        last_trigger_at INTEGER,
        source TEXT NOT NULL DEFAULT 'match_stream',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_radar_pool_rank ON radar_pool(rank_tier);
      CREATE INDEX IF NOT EXISTS idx_radar_pool_checked ON radar_pool(inventory_checked_at);
      CREATE INDEX IF NOT EXISTS idx_radar_pool_passed ON radar_pool(passed_threshold);
      CREATE INDEX IF NOT EXISTS idx_radar_pool_usd ON radar_pool(total_usd DESC);

      CREATE TABLE IF NOT EXISTS inventory_cache (
        steam_id64 TEXT PRIMARY KEY,
        cs2_usd REAL NOT NULL DEFAULT 0,
        dota_usd REAL NOT NULL DEFAULT 0,
        rust_usd REAL NOT NULL DEFAULT 0,
        total_usd REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        provider TEXT NOT NULL,
        checked_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_inv_cache_exp ON inventory_cache(expires_at);

      CREATE TABLE IF NOT EXISTS feed_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER NOT NULL,
        steam_id64 TEXT NOT NULL,
        persona_name TEXT NOT NULL,
        avatar_full TEXT NOT NULL DEFAULT '',
        profile_url TEXT NOT NULL,
        persona_state INTEGER NOT NULL DEFAULT 0,
        game_id TEXT,
        loc_country_code TEXT,
        source TEXT NOT NULL,
        radar_event TEXT,
        match_id INTEGER NOT NULL,
        match_mode TEXT NOT NULL,
        match_end_time_ms INTEGER NOT NULL,
        match_duration_s INTEGER NOT NULL DEFAULT 0,
        rank_badge INTEGER NOT NULL DEFAULT 0,
        rank_tier INTEGER NOT NULL DEFAULT 0,
        rank_name TEXT NOT NULL DEFAULT 'Obscurus',
        rank_color TEXT NOT NULL DEFAULT '#64748b',
        rank_image TEXT,
        region TEXT NOT NULL DEFAULT 'Unknown',
        hero_id INTEGER NOT NULL DEFAULT 0,
        hero_name TEXT NOT NULL DEFAULT 'Unknown',
        hero_icon TEXT,
        kills INTEGER NOT NULL DEFAULT 0,
        deaths INTEGER NOT NULL DEFAULT 0,
        assists INTEGER NOT NULL DEFAULT 0,
        team INTEGER NOT NULL DEFAULT 0,
        winning_team INTEGER,
        cs2_usd REAL NOT NULL DEFAULT 0,
        dota_usd REAL NOT NULL DEFAULT 0,
        rust_usd REAL NOT NULL DEFAULT 0,
        total_usd REAL NOT NULL DEFAULT 0,
        valuation_provider TEXT NOT NULL DEFAULT 'lolz',
        roster_json TEXT NOT NULL DEFAULT '[]',
        note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_feed_created ON feed_entries(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_feed_source ON feed_entries(source);
      CREATE INDEX IF NOT EXISTS idx_feed_account_match ON feed_entries(account_id, match_id, source);

      CREATE TABLE IF NOT EXISTS check_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp INTEGER NOT NULL,
        level TEXT NOT NULL,
        category TEXT NOT NULL,
        message TEXT NOT NULL,
        meta_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_check_logs_ts ON check_logs(timestamp DESC);

      CREATE TABLE IF NOT EXISTS analytics_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'Unranked',
        source TEXT NOT NULL DEFAULT 'match_stream',
        count INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_analytics_ts ON analytics_events(timestamp);
      CREATE INDEX IF NOT EXISTS idx_analytics_type ON analytics_events(event_type);
    `);
  }

  close(): void {
    this.db.close();
  }

  // ---- Settings ----
  getSettings(): AppSettings {
    const row = this.db
      .prepare('SELECT value_json FROM app_settings WHERE key = ?')
      .get('config');
    if (!row || typeof row.value_json !== 'string') {
      return structuredClone(DEFAULT_SETTINGS);
    }
    try {
      const parsed = JSON.parse(row.value_json) as Partial<AppSettings>;
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        modes: { ...DEFAULT_SETTINGS.modes, ...(parsed.modes ?? {}) },
        regions: { ...DEFAULT_SETTINGS.regions, ...(parsed.regions ?? {}) },
        thresholds: { ...DEFAULT_SETTINGS.thresholds, ...(parsed.thresholds ?? {}) },
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.getSettings();
    const merged: AppSettings = {
      ...current,
      ...patch,
      modes: { ...current.modes, ...(patch.modes ?? {}) },
      regions: { ...current.regions, ...(patch.regions ?? {}) },
      thresholds: { ...current.thresholds, ...(patch.thresholds ?? {}) },
    };

    // Clamp numeric ranges cleanly
    merged.maxMatchAgeMinutes = Math.min(60, Math.max(3, Math.round(merged.maxMatchAgeMinutes || 10)));
    merged.pollIntervalSec = Math.min(15, Math.max(5, Math.round(merged.pollIntervalSec || 6)));
    merged.onlineRadarIntervalSec = Math.min(120, Math.max(45, Math.round(merged.onlineRadarIntervalSec || 50)));
    merged.minRankTier = Math.min(11, Math.max(1, Math.round(merged.minRankTier || 1)));
    merged.maxRankTier = Math.min(11, Math.max(merged.minRankTier, Math.round(merged.maxRankTier || 11)));
    merged.valuedCacheHours = Math.min(6, Math.max(3, Number(merged.valuedCacheHours || 4)));
    merged.emptyPrivateCacheHours = Math.min(48, Math.max(6, Number(merged.emptyPrivateCacheHours || 18)));

    this.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run('config', JSON.stringify(merged), Date.now());
    return merged;
  }

  // ---- Asset Cache ----
  getAssetCache<T>(cacheKey: string, maxAgeMs: number): T | null {
    const row = this.db
      .prepare('SELECT payload_json, fetched_at FROM asset_cache WHERE cache_key = ?')
      .get(cacheKey);
    if (!row) return null;
    const fetchedAt = toNum(row.fetched_at);
    if (Date.now() - fetchedAt > maxAgeMs) return null;
    try {
      return JSON.parse(toStr(row.payload_json)) as T;
    } catch {
      return null;
    }
  }

  setAssetCache(cacheKey: string, payload: unknown): void {
    this.db
      .prepare(
        `INSERT INTO asset_cache (cache_key, payload_json, fetched_at)
         VALUES (?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, fetched_at = excluded.fetched_at`,
      )
      .run(cacheKey, JSON.stringify(payload), Date.now());
  }

  // ---- Price Cache ----
  getPriceCache(appId: number, maxAgeMs: number): Record<string, number> | null {
    const row = this.db
      .prepare('SELECT prices_json, fetched_at FROM price_cache WHERE app_id = ?')
      .get(appId);
    if (!row) return null;
    if (Date.now() - toNum(row.fetched_at) > maxAgeMs) return null;
    try {
      return JSON.parse(toStr(row.prices_json)) as Record<string, number>;
    } catch {
      return null;
    }
  }

  setPriceCache(appId: number, prices: Record<string, number>): void {
    this.db
      .prepare(
        `INSERT INTO price_cache (app_id, prices_json, fetched_at)
         VALUES (?, ?, ?)
         ON CONFLICT(app_id) DO UPDATE SET prices_json = excluded.prices_json, fetched_at = excluded.fetched_at`,
      )
      .run(appId, JSON.stringify(prices), Date.now());
  }

  // ---- Seen Matches Deduplication ----
  loadRecentSeenMatches(ttlMs: number): Map<number, number> {
    const cutoff = Date.now() - ttlMs;
    this.db.prepare('DELETE FROM seen_matches WHERE seen_at < ?').run(cutoff);
    const rows = this.db
      .prepare('SELECT match_id, seen_at FROM seen_matches WHERE seen_at >= ?')
      .all(cutoff);
    const map = new Map<number, number>();
    for (const r of rows) {
      map.set(toNum(r.match_id), toNum(r.seen_at));
    }
    return map;
  }

  markMatchSeen(matchId: number, seenAt = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO seen_matches (match_id, seen_at)
         VALUES (?, ?)
         ON CONFLICT(match_id) DO UPDATE SET seen_at = excluded.seen_at`,
      )
      .run(matchId, seenAt);
  }

  pruneSeenMatches(ttlMs: number): void {
    this.db.prepare('DELETE FROM seen_matches WHERE seen_at < ?').run(Date.now() - ttlMs);
  }

  // ---- Inventory Cache ----
  getCachedValuation(steamId64: string, now = Date.now()): InventoryValuation | null {
    const row = this.db
      .prepare('SELECT * FROM inventory_cache WHERE steam_id64 = ? AND expires_at > ?')
      .get(steamId64, now);
    if (!row) return null;
    return {
      steamId64: toStr(row.steam_id64),
      cs2Usd: toNum(row.cs2_usd),
      dotaUsd: toNum(row.dota_usd),
      rustUsd: toNum(row.rust_usd),
      totalUsd: toNum(row.total_usd),
      status: toStr(row.status) as InventoryValuation['status'],
      provider: 'cache',
      checkedAt: toNum(row.checked_at),
    };
  }

  setCachedValuation(val: InventoryValuation, ttlMs: number): void {
    const expiresAt = val.checkedAt + ttlMs;
    this.db
      .prepare(
        `INSERT INTO inventory_cache (
          steam_id64, cs2_usd, dota_usd, rust_usd, total_usd, status, provider, checked_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(steam_id64) DO UPDATE SET
          cs2_usd = excluded.cs2_usd,
          dota_usd = excluded.dota_usd,
          rust_usd = excluded.rust_usd,
          total_usd = excluded.total_usd,
          status = excluded.status,
          provider = excluded.provider,
          checked_at = excluded.checked_at,
          expires_at = excluded.expires_at`,
      )
      .run(
        val.steamId64,
        val.cs2Usd,
        val.dotaUsd,
        val.rustUsd,
        val.totalUsd,
        val.status,
        val.provider,
        val.checkedAt,
        expiresAt,
      );
  }

  // ---- Radar Pool ----
  upsertRadarPlayer(input: UpsertRadarPoolInput): void {
    const now = Date.now();
    const existing = this.db
      .prepare('SELECT * FROM radar_pool WHERE account_id = ?')
      .get(input.accountId);

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO radar_pool (
            account_id, steam_id64, persona_name, avatar_full, rank_tier, last_mode, region,
            total_usd, cs2_usd, dota_usd, rust_usd, last_match_id, last_teammates_json,
            last_game_id, persona_state, loc_country_code, passed_threshold, valuation_status,
            inventory_checked_at, last_trigger_at, source, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.accountId,
          input.steamId64,
          input.personaName ?? '',
          input.avatarFull ?? '',
          input.rankTier ?? 0,
          input.lastMode ?? 'Unranked',
          input.region ?? 'Unknown',
          input.totalUsd ?? 0,
          input.cs2Usd ?? 0,
          input.dotaUsd ?? 0,
          input.rustUsd ?? 0,
          input.lastMatchId ?? null,
          input.lastTeammatesJson ?? '[]',
          input.lastGameId ?? null,
          input.personaState ?? 0,
          input.locCountryCode ?? null,
          input.passedThreshold ? 1 : 0,
          input.valuationStatus ?? 'unchecked',
          input.inventoryCheckedAt ?? null,
          input.lastTriggerAt ?? null,
          input.source ?? 'match_stream',
          now,
          now,
        );
      return;
    }

    this.db
      .prepare(
        `UPDATE radar_pool SET
          steam_id64 = ?,
          persona_name = COALESCE(NULLIF(?, ''), persona_name),
          avatar_full = COALESCE(NULLIF(?, ''), avatar_full),
          rank_tier = CASE WHEN ? > 0 THEN ? ELSE rank_tier END,
          last_mode = COALESCE(NULLIF(?, ''), last_mode),
          region = CASE WHEN ? != '' AND ? != 'Unknown' THEN ? ELSE region END,
          total_usd = COALESCE(?, total_usd),
          cs2_usd = COALESCE(?, cs2_usd),
          dota_usd = COALESCE(?, dota_usd),
          rust_usd = COALESCE(?, rust_usd),
          last_match_id = COALESCE(?, last_match_id),
          last_teammates_json = COALESCE(?, last_teammates_json),
          last_game_id = CASE WHEN ? IS NOT NULL THEN ? ELSE last_game_id END,
          persona_state = COALESCE(?, persona_state),
          loc_country_code = COALESCE(?, loc_country_code),
          passed_threshold = COALESCE(?, passed_threshold),
          valuation_status = COALESCE(?, valuation_status),
          inventory_checked_at = COALESCE(?, inventory_checked_at),
          last_trigger_at = COALESCE(?, last_trigger_at),
          updated_at = ?
        WHERE account_id = ?`,
      )
      .run(
        input.steamId64,
        input.personaName ?? '',
        input.avatarFull ?? '',
        input.rankTier ?? 0,
        input.rankTier ?? 0,
        input.lastMode ?? '',
        input.region ?? '',
        input.region ?? '',
        input.region ?? '',
        input.totalUsd !== undefined ? input.totalUsd : null,
        input.cs2Usd !== undefined ? input.cs2Usd : null,
        input.dotaUsd !== undefined ? input.dotaUsd : null,
        input.rustUsd !== undefined ? input.rustUsd : null,
        input.lastMatchId !== undefined ? input.lastMatchId : null,
        input.lastTeammatesJson !== undefined ? input.lastTeammatesJson : null,
        input.lastGameId !== undefined ? input.lastGameId : null,
        input.lastGameId !== undefined ? input.lastGameId : null,
        input.personaState !== undefined ? input.personaState : null,
        input.locCountryCode !== undefined ? input.locCountryCode : null,
        input.passedThreshold !== undefined ? (input.passedThreshold ? 1 : 0) : null,
        input.valuationStatus !== undefined ? input.valuationStatus : null,
        input.inventoryCheckedAt !== undefined ? input.inventoryCheckedAt : null,
        input.lastTriggerAt !== undefined ? input.lastTriggerAt : null,
        now,
        input.accountId,
      );
  }

  updateRadarPlayerOnlineState(
    accountId: number,
    gameId: string | null,
    personaState: number,
    personaName?: string,
    avatarFull?: string,
    locCountryCode?: string | null,
  ): void {
    this.db
      .prepare(
        `UPDATE radar_pool SET
          last_game_id = ?,
          persona_state = ?,
          persona_name = COALESCE(NULLIF(?, ''), persona_name),
          avatar_full = COALESCE(NULLIF(?, ''), avatar_full),
          loc_country_code = COALESCE(?, loc_country_code),
          updated_at = ?
        WHERE account_id = ?`,
      )
      .run(
        gameId,
        personaState,
        personaName ?? '',
        avatarFull ?? '',
        locCountryCode ?? null,
        Date.now(),
        accountId,
      );
  }

  markRadarTriggered(accountId: number, lastMatchId?: number | null, triggerAt = Date.now()): void {
    this.db
      .prepare(
        `UPDATE radar_pool
         SET last_trigger_at = ?, last_match_id = COALESCE(?, last_match_id), updated_at = ?
         WHERE account_id = ?`,
      )
      .run(triggerAt, lastMatchId ?? null, triggerAt, accountId);
  }

  getRadarPlayerByAccountId(accountId: number): RadarPoolRow | null {
    const row = this.db.prepare('SELECT * FROM radar_pool WHERE account_id = ?').get(accountId);
    return row ? this.mapRadarRow(row) : null;
  }

  getUncheckedRadarPlayers(limit: number, staleBeforeMs: number): RadarPoolRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM radar_pool
         WHERE inventory_checked_at IS NULL OR inventory_checked_at < ?
         ORDER BY
           CASE WHEN inventory_checked_at IS NULL THEN 0 ELSE 1 END ASC,
           updated_at DESC
         LIMIT ?`,
      )
      .all(staleBeforeMs, limit);
    return rows.map((r) => this.mapRadarRow(r));
  }

  getEligibleRadarMonitorPlayers(settings: AppSettings, limit = 300): RadarPoolRow[] {
    const enabledModes = ALL_MODES.filter((m) => settings.modes[m]);
    const rows = this.db
      .prepare(
        `SELECT * FROM radar_pool
         WHERE passed_threshold = 1
         ORDER BY COALESCE(last_trigger_at, 0) ASC, total_usd DESC
         LIMIT ?`,
      )
      .all(limit * 2);

    const mapped = rows.map((r) => this.mapRadarRow(r));
    return mapped
      .filter((p) => {
        if (enabledModes.length > 0 && p.lastMode && !enabledModes.includes(p.lastMode as AllowedMatchMode)) {
          return false;
        }
        if (p.rankTier > 0) {
          if (p.rankTier < settings.minRankTier || p.rankTier > settings.maxRankTier) return false;
        } else if (!settings.includeUnrankedBadge) {
          return false;
        }
        return true;
      })
      .slice(0, limit);
  }

  getPlayersForEnrichment(limit = 5): RadarPoolRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM radar_pool
         WHERE last_match_id IS NULL OR last_teammates_json = '[]'
         ORDER BY updated_at ASC
         LIMIT ?`,
      )
      .all(limit);
    return rows.map((r) => this.mapRadarRow(r));
  }

  queryRadarPool(query: RadarPoolQuery): { items: RadarPoolRow[]; total: number } {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (query.search && query.search.trim()) {
      const q = `%${query.search.trim()}%`;
      conditions.push('(persona_name LIKE ? OR steam_id64 LIKE ? OR CAST(account_id AS TEXT) LIKE ?)');
      params.push(q, q, q);
    }
    if (query.rankTier != null && query.rankTier > 0) {
      conditions.push('rank_tier = ?');
      params.push(query.rankTier);
    }
    if (query.mode && query.mode !== 'ALL') {
      conditions.push('last_mode = ?');
      params.push(query.mode);
    }
    if (query.region && query.region !== 'ALL') {
      conditions.push('region = ?');
      params.push(query.region);
    }
    if (query.minUsd != null && query.minUsd > 0) {
      conditions.push('total_usd >= ?');
      params.push(query.minUsd);
    }
    if (query.passedOnly) {
      conditions.push('passed_threshold = 1');
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const totalRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM radar_pool ${where}`).get(...params);
    const total = toNum(totalRow?.cnt);

    const limit = Math.min(500, Math.max(1, query.limit ?? 100));
    const offset = Math.max(0, query.offset ?? 0);
    const rows = this.db
      .prepare(
        `SELECT * FROM radar_pool ${where}
         ORDER BY passed_threshold DESC, total_usd DESC, updated_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset);

    return {
      items: rows.map((r) => this.mapRadarRow(r)),
      total,
    };
  }

  getRadarPoolStats(): RadarPoolStats {
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const row = this.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN inventory_checked_at IS NOT NULL THEN 1 ELSE 0 END) AS evaluated,
          SUM(CASE WHEN inventory_checked_at IS NULL THEN 1 ELSE 0 END) AS unchecked,
          SUM(CASE WHEN passed_threshold = 1 THEN 1 ELSE 0 END) AS passed_threshold,
          SUM(CASE WHEN valuation_status IN ('private', 'empty') THEN 1 ELSE 0 END) AS private_or_empty,
          SUM(CASE WHEN last_game_id = '1422450' THEN 1 ELSE 0 END) AS in_deadlock_now,
          SUM(CASE WHEN persona_state != 0 THEN 1 ELSE 0 END) AS online_now,
          SUM(CASE WHEN last_trigger_at IS NOT NULL AND last_trigger_at >= ? THEN 1 ELSE 0 END) AS triggered_24h
        FROM radar_pool`,
      )
      .get(dayAgo);

    return {
      total: toNum(row?.total),
      evaluated: toNum(row?.evaluated),
      unchecked: toNum(row?.unchecked),
      passedThreshold: toNum(row?.passed_threshold),
      privateOrEmpty: toNum(row?.private_or_empty),
      inDeadlockNow: toNum(row?.in_deadlock_now),
      onlineNow: toNum(row?.online_now),
      triggeredLast24h: toNum(row?.triggered_24h),
    };
  }

  private mapRadarRow(r: Record<string, unknown>): RadarPoolRow {
    return {
      accountId: toNum(r.account_id),
      steamId64: toStr(r.steam_id64),
      personaName: toStr(r.persona_name),
      avatarFull: toStr(r.avatar_full),
      rankTier: toNum(r.rank_tier),
      lastMode: toStr(r.last_mode, 'Unranked'),
      region: toStr(r.region, 'Unknown'),
      totalUsd: toNum(r.total_usd),
      cs2Usd: toNum(r.cs2_usd),
      dotaUsd: toNum(r.dota_usd),
      rustUsd: toNum(r.rust_usd),
      lastMatchId: toNullableNum(r.last_match_id),
      lastTeammatesJson: toStr(r.last_teammates_json, '[]'),
      lastGameId: toNullableStr(r.last_game_id),
      personaState: toNum(r.persona_state),
      locCountryCode: toNullableStr(r.loc_country_code),
      passedThreshold: toNum(r.passed_threshold) === 1,
      valuationStatus: toStr(r.valuation_status, 'unchecked'),
      inventoryCheckedAt: toNullableNum(r.inventory_checked_at),
      lastTriggerAt: toNullableNum(r.last_trigger_at),
      source: toStr(r.source, 'match_stream'),
      updatedAt: toNum(r.updated_at),
    };
  }

  // ---- Feed Entries ----
  insertFeedCard(card: Omit<FeedCard, 'id'>): FeedCard {
    // Avoid exact duplicate account + match + source within last 12h
    const existing = this.db
      .prepare(
        `SELECT id FROM feed_entries
         WHERE account_id = ? AND match_id = ? AND source = ? AND created_at > ?
         LIMIT 1`,
      )
      .get(card.accountId, card.matchId, card.source, Date.now() - 12 * 60 * 60 * 1000);

    if (existing) {
      const id = toNum(existing.id);
      this.db
        .prepare(
          `UPDATE feed_entries SET
            persona_name = ?, avatar_full = ?, persona_state = ?, game_id = ?,
            cs2_usd = ?, dota_usd = ?, rust_usd = ?, total_usd = ?,
            roster_json = ?, created_at = ?
           WHERE id = ?`,
        )
        .run(
          card.personaName,
          card.avatarFull,
          card.personaState,
          card.gameId,
          card.cs2Usd,
          card.dotaUsd,
          card.rustUsd,
          card.totalUsd,
          JSON.stringify(card.roster),
          card.createdAt,
          id,
        );
      return { ...card, id };
    }

    const res = this.db
      .prepare(
        `INSERT INTO feed_entries (
          account_id, steam_id64, persona_name, avatar_full, profile_url,
          persona_state, game_id, loc_country_code, source, radar_event,
          match_id, match_mode, match_end_time_ms, match_duration_s,
          rank_badge, rank_tier, rank_name, rank_color, rank_image,
          region, hero_id, hero_name, hero_icon, kills, deaths, assists,
          team, winning_team, cs2_usd, dota_usd, rust_usd, total_usd,
          valuation_provider, roster_json, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        card.accountId,
        card.steamId64,
        card.personaName,
        card.avatarFull,
        card.profileUrl,
        card.personaState,
        card.gameId,
        card.locCountryCode,
        card.source,
        card.radarEvent ?? null,
        card.matchId,
        card.matchMode,
        card.matchEndTimeMs,
        card.matchDurationS,
        card.rankBadge,
        card.rankTier,
        card.rankName,
        card.rankColor,
        card.rankImage ?? null,
        card.region,
        card.heroId,
        card.heroName,
        card.heroIcon ?? null,
        card.kills,
        card.deaths,
        card.assists,
        card.team,
        card.winningTeam,
        card.cs2Usd,
        card.dotaUsd,
        card.rustUsd,
        card.totalUsd,
        card.valuationProvider,
        JSON.stringify(card.roster),
        card.note ?? '',
        card.createdAt,
      );

    return { ...card, id: toNum(res.lastInsertRowid) };
  }

  getFeedCards(limit = 100, offset = 0): FeedCard[] {
    const rows = this.db
      .prepare('SELECT * FROM feed_entries ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(limit, offset);
    return rows.map((r) => this.mapFeedRow(r));
  }

  updateFeedCardNote(id: number, note: string): FeedCard | null {
    this.db.prepare('UPDATE feed_entries SET note = ? WHERE id = ?').run(note, id);
    const row = this.db.prepare('SELECT * FROM feed_entries WHERE id = ?').get(id);
    return row ? this.mapFeedRow(row) : null;
  }

  clearFeedCards(): void {
    this.db.prepare('DELETE FROM feed_entries').run();
  }

  private mapFeedRow(r: Record<string, unknown>): FeedCard {
    let roster: RosterPlayer[] = [];
    try {
      roster = JSON.parse(toStr(r.roster_json, '[]')) as RosterPlayer[];
    } catch {
      roster = [];
    }
    return {
      id: toNum(r.id),
      accountId: toNum(r.account_id),
      steamId64: toStr(r.steam_id64),
      personaName: toStr(r.persona_name),
      avatarFull: toStr(r.avatar_full),
      profileUrl: toStr(r.profile_url),
      personaState: toNum(r.persona_state),
      gameId: toNullableStr(r.game_id),
      locCountryCode: toNullableStr(r.loc_country_code),
      source: toStr(r.source, 'match_stream') as FeedSource,
      radarEvent: toNullableStr(r.radar_event) as FeedCard['radarEvent'],
      matchId: toNum(r.match_id),
      matchMode: toStr(r.match_mode, 'Unranked') as AllowedMatchMode,
      matchEndTimeMs: toNum(r.match_end_time_ms),
      matchDurationS: toNum(r.match_duration_s),
      rankBadge: toNum(r.rank_badge),
      rankTier: toNum(r.rank_tier),
      rankName: toStr(r.rank_name, 'Obscurus'),
      rankColor: toStr(r.rank_color, '#64748b'),
      rankImage: toNullableStr(r.rank_image) ?? undefined,
      region: toStr(r.region, 'Unknown') as FeedCard['region'],
      heroId: toNum(r.hero_id),
      heroName: toStr(r.hero_name, 'Unknown'),
      heroIcon: toNullableStr(r.hero_icon) ?? undefined,
      kills: toNum(r.kills),
      deaths: toNum(r.deaths),
      assists: toNum(r.assists),
      team: toNum(r.team) === 1 ? 1 : 0,
      winningTeam: r.winning_team == null ? null : toNum(r.winning_team) === 1 ? 1 : 0,
      cs2Usd: toNum(r.cs2_usd),
      dotaUsd: toNum(r.dota_usd),
      rustUsd: toNum(r.rust_usd),
      totalUsd: toNum(r.total_usd),
      valuationProvider: toStr(r.valuation_provider, 'lolz'),
      roster,
      note: toStr(r.note),
      createdAt: toNum(r.created_at),
    };
  }

  // ---- Check Logs ----
  insertLog(entry: Omit<CheckLogEntry, 'id'>): CheckLogEntry {
    const res = this.db
      .prepare(
        `INSERT INTO check_logs (timestamp, level, category, message, meta_json)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        entry.timestamp,
        entry.level,
        entry.category,
        entry.message,
        entry.meta ? JSON.stringify(entry.meta) : null,
      );

    // Keep table lean (~1000 latest logs)
    const id = toNum(res.lastInsertRowid);
    if (id % 100 === 0) {
      this.db
        .prepare('DELETE FROM check_logs WHERE id < (SELECT COALESCE(MAX(id), 0) - 1000 FROM check_logs)')
        .run();
    }
    return { ...entry, id };
  }

  getRecentLogs(limit = 150): CheckLogEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM check_logs ORDER BY id DESC LIMIT ?')
      .all(limit);
    return rows.map((r) => ({
      id: toNum(r.id),
      timestamp: toNum(r.timestamp),
      level: toStr(r.level, 'info') as CheckLogEntry['level'],
      category: toStr(r.category, 'system') as CheckLogEntry['category'],
      message: toStr(r.message),
      meta: r.meta_json ? (JSON.parse(toStr(r.meta_json)) as Record<string, unknown>) : undefined,
    }));
  }

  clearLogs(): void {
    this.db.prepare('DELETE FROM check_logs').run();
  }

  // ---- Analytics ----
  recordAnalytics(
    eventType: 'match_seen' | 'player_checked' | 'player_passed' | 'card_emitted',
    mode: string,
    source: FeedSource,
    count = 1,
    timestamp = Date.now(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO analytics_events (timestamp, event_type, mode, source, count)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(timestamp, eventType, mode, source, count);
  }

  getAnalyticsSnapshot(ranks: RankTierInfo[] = DEFAULT_RANKS): AnalyticsSnapshot {
    const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;

    const emptyFunnel = (): FunnelMetrics => ({
      matchesSeen: 0,
      playersChecked: 0,
      playersPassed: 0,
    });

    const aggregateWindow = (sinceMs: number | null) => {
      const rows = sinceMs == null
        ? this.db
            .prepare(
              `SELECT event_type, mode, source, SUM(count) AS total
               FROM analytics_events
               GROUP BY event_type, mode, source`,
            )
            .all()
        : this.db
            .prepare(
              `SELECT event_type, mode, source, SUM(count) AS total
               FROM analytics_events
               WHERE timestamp >= ?
               GROUP BY event_type, mode, source`,
            )
            .all(sinceMs);

      const funnel = emptyFunnel();
      const byMode: Record<AllowedMatchMode, FunnelMetrics> = {
        Unranked: emptyFunnel(),
        Ranked: emptyFunnel(),
        StreetBrawl: emptyFunnel(),
      };
      const bySource: Record<FeedSource, { checked: number; passed: number; cards: number }> = {
        match_stream: { checked: 0, passed: 0, cards: 0 },
        online_radar: { checked: 0, passed: 0, cards: 0 },
      };

      for (const r of rows) {
        const type = toStr(r.event_type);
        const mode = toStr(r.mode) as AllowedMatchMode;
        const source = (toStr(r.source) === 'online_radar' ? 'online_radar' : 'match_stream') as FeedSource;
        const total = toNum(r.total);

        const targetMode = ALL_MODES.includes(mode) ? byMode[mode] : null;

        if (type === 'match_seen') {
          funnel.matchesSeen += total;
          if (targetMode) targetMode.matchesSeen += total;
        } else if (type === 'player_checked') {
          funnel.playersChecked += total;
          if (targetMode) targetMode.playersChecked += total;
          bySource[source].checked += total;
        } else if (type === 'player_passed') {
          funnel.playersPassed += total;
          if (targetMode) targetMode.playersPassed += total;
          bySource[source].passed += total;
        } else if (type === 'card_emitted') {
          bySource[source].cards += total;
        }
      }

      return { funnel, byMode, bySource };
    };

    const w24 = aggregateWindow(cutoff24h);
    const wAll = aggregateWindow(null);

    const rankRows = this.db
      .prepare(
        `SELECT rank_tier, COUNT(*) AS cnt, SUM(CASE WHEN passed_threshold = 1 THEN 1 ELSE 0 END) AS passed
         FROM radar_pool
         GROUP BY rank_tier
         ORDER BY rank_tier ASC`,
      )
      .all();

    const rankMap = new Map(ranks.map((rk) => [rk.tier, rk]));
    const rankDistribution = rankRows.map((r) => {
      const tier = toNum(r.rank_tier);
      const info = rankMap.get(tier) ?? DEFAULT_RANKS[tier] ?? DEFAULT_RANKS[0];
      return {
        tier,
        name: info.name,
        color: info.color,
        count: toNum(r.cnt),
        passed: toNum(r.passed),
      };
    });

    return {
      last24h: w24.funnel,
      allTime: wAll.funnel,
      byMode24h: w24.byMode,
      byModeAllTime: wAll.byMode,
      bySource24h: w24.bySource,
      bySourceAllTime: wAll.bySource,
      rankDistribution,
      poolStats: this.getRadarPoolStats(),
    };
  }
}
