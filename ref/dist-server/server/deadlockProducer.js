import { fetch as undiciFetch } from 'undici';
import { ALL_REGIONS, DEFAULT_RANKS, } from '../shared/types.js';
import { accountIdToSteamId64, countryCodeToRegion, isPublicSteamProfile, steamId64ToAccountId, } from './steamClient.js';
import { evaluateInventoryThreshold } from './valuationEngine.js';
export { accountIdToSteamId64, steamId64ToAccountId };
export const DEADLOCK_API_BASE = 'https://api.deadlock-api.com';
const ASSET_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MATCH_DEDUP_TTL_MS = 3 * 60 * 60 * 1000;
const ACTIVE_POLL_INTERVAL_MS = 30_000;
/**
 * Parses HTTP Retry-After header (seconds integer or HTTP-date string) into milliseconds.
 */
export function parseRetryAfterMs(headerValue, fallbackMs = 10_000) {
    if (!headerValue)
        return fallbackMs;
    const trimmed = headerValue.trim();
    if (!trimmed)
        return fallbackMs;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const secs = Number(trimmed);
        return Math.min(300_000, Math.max(1000, Math.ceil(secs * 1000)));
    }
    const parsedDate = Date.parse(trimmed);
    if (!Number.isNaN(parsedDate)) {
        const delta = parsedDate - Date.now();
        return Math.min(300_000, Math.max(1000, delta));
    }
    return fallbackMs;
}
/**
 * Defensively parses timestamps returned by Deadlock API:
 * - Unix seconds (number or numeric string)
 * - Unix milliseconds (> 1e12)
 * - ClickHouse SQL UTC string "YYYY-MM-DD HH:mm:ss"
 * - ISO-8601 string
 */
export function parseUnixTimestampSec(val) {
    if (typeof val === 'number' && Number.isFinite(val)) {
        return val > 1e12 ? Math.floor(val / 1000) : Math.floor(val);
    }
    if (typeof val === 'string') {
        const trimmed = val.trim();
        if (!trimmed)
            return 0;
        if (/^\d+$/.test(trimmed)) {
            const n = Number(trimmed);
            return n > 1e12 ? Math.floor(n / 1000) : n;
        }
        // ClickHouse UTC format "2026-12-23 08:09:46"
        const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed)
            ? `${trimmed.replace(' ', 'T')}Z`
            : trimmed;
        const ms = Date.parse(normalized);
        if (!Number.isNaN(ms))
            return Math.floor(ms / 1000);
    }
    return 0;
}
/**
 * Classifies Deadlock match_mode + game_mode (integers or strings from OpenAPI/ClickHouse)
 * into AllowedMatchMode ('Unranked' | 'Ranked' | 'StreetBrawl') or null if excluded.
 *
 * Known Deadlock API mappings (verified via openapi.json + live responses):
 * match_mode:
 *   0=Invalid, 1=Unranked, 2=PrivateLobby, 3=CoopBot, 4=Ranked,
 *   5=ServerTest, 6=Tutorial, 7=HeroLabs, 8=NewPlayerPlacement, 9=DevMM1
 * game_mode:
 *   0=Invalid, 1=Normal, 2=1v1Test, 3=Sandbox, 4=StreetBrawl, 5=ExploreNyc
 */
export function classifyMatchMode(matchMode, gameMode) {
    const mmStr = String(matchMode ?? '').trim().toLowerCase();
    const gmStr = String(gameMode ?? '').trim().toLowerCase();
    const mmNum = typeof matchMode === 'number' ? matchMode : /^\d+$/.test(mmStr) ? Number(mmStr) : null;
    const gmNum = typeof gameMode === 'number' ? gameMode : /^\d+$/.test(gmStr) ? Number(gmStr) : null;
    // Hard exclusions: PrivateLobby (2), CoopBot (3), Tutorial (6), HeroLabs (7), Invalid (0), ServerTest (5)
    const excludedMatchNums = new Set([0, 2, 3, 5, 6, 7, 9]);
    if (mmNum !== null && excludedMatchNums.has(mmNum)) {
        return null;
    }
    if (/private|coop|bot|tutorial|herolabs|hero_labs|invalid|servertest|server_test|devmm/.test(mmStr)) {
        return null;
    }
    // Hard exclusions by game_mode: Invalid (0), 1v1Test (2), Sandbox (3), ExploreNyc (5), Internal
    const excludedGameNums = new Set([0, 2, 3, 5, 6, 7]);
    if (gmNum !== null && excludedGameNums.has(gmNum)) {
        return null;
    }
    if (/invalid|1v1|sandbox|explore|internal/.test(gmStr)) {
        return null;
    }
    // Street Brawl (4v4): game_mode = 4 / "StreetBrawl" / "street_brawl" / "KECitadelGameModeStreetBrawl"
    if (gmNum === 4 || /street_?brawl/.test(gmStr)) {
        return 'StreetBrawl';
    }
    // Ranked (6v6): match_mode = 4 / "Ranked"
    if (mmNum === 4 || mmStr === 'ranked') {
        return 'Ranked';
    }
    // Unranked (6v6): match_mode = 1 / "Unranked" / NewPlayerPlacement (8) with Normal game mode
    if (mmNum === 1 ||
        mmStr === 'unranked' ||
        mmNum === 8 ||
        mmStr === 'newplayerplacement' ||
        mmStr === 'new_player_placement') {
        if (gmNum === null || gmNum === 1 || /normal/.test(gmStr) || gmStr === '') {
            return 'Unranked';
        }
    }
    return null;
}
/**
 * Extracts rank badge & tier (Math.floor(badge / 10)).
 * Deadlock API deprecated average_badge_team0/team1 in favor of average_badge in 2026,
 * so we check average_badge first, then fall back to average_badge_team0 / average_badge_team1.
 */
export function extractMatchBadge(raw) {
    const avg = Number(raw.average_badge ?? 0);
    if (Number.isFinite(avg) && avg > 0) {
        const b = Math.round(avg);
        return { badge: b, tier: Math.floor(b / 10) };
    }
    const t0 = Number(raw.average_badge_team0 ?? 0);
    const t1 = Number(raw.average_badge_team1 ?? 0);
    const validT0 = Number.isFinite(t0) && t0 > 0 ? t0 : 0;
    const validT1 = Number.isFinite(t1) && t1 > 0 ? t1 : 0;
    let badge = 0;
    if (validT0 > 0 && validT1 > 0) {
        badge = Math.round((validT0 + validT1) / 2);
    }
    else if (validT0 > 0) {
        badge = Math.round(validT0);
    }
    else if (validT1 > 0) {
        badge = Math.round(validT1);
    }
    return { badge, tier: badge > 0 ? Math.floor(badge / 10) : 0 };
}
export function normalizeRegion(rawRegion, fallbackCountryCode) {
    if (rawRegion != null && rawRegion !== '') {
        if (typeof rawRegion === 'number') {
            // RegionMode enum from Deadlock API ActiveMatch:
            // 0=row(NA), 1=europe, 2=se_asia, 3=s_america, 4=russia(CIS), 5=oceania
            const numMap = {
                0: 'NA',
                1: 'Europe',
                2: 'Asia',
                3: 'SA',
                4: 'CIS',
                5: 'Oceania',
            };
            if (numMap[rawRegion])
                return numMap[rawRegion];
        }
        const s = String(rawRegion).trim().toLowerCase();
        if (s) {
            if (ALL_REGIONS.some((r) => r.toLowerCase() === s)) {
                return ALL_REGIONS.find((r) => r.toLowerCase() === s);
            }
            if (/russia|cis|moscow|spb|ekb/.test(s))
                return 'CIS';
            if (/europe|eu_|frankfurt|stockholm|warsaw|amsterdam|london|madrid|vienna|paris/.test(s)) {
                return 'Europe';
            }
            if (/s_america|south_america|sa$|chile|peru|argentina|brazil|sao_paulo|santiago|lima/.test(s)) {
                return 'SA';
            }
            if (/se_asia|asia|singapore|japan|tokyo|hong_kong|seoul|korea|india|mumbai/.test(s)) {
                return 'Asia';
            }
            if (/oceania|australia|sydney|melbourne|nz/.test(s))
                return 'Oceania';
            if (/^row$|north_america|^na$|^us_|usa|canada|chicago|dallas|atlanta|seattle|virginia|sterling|los_angeles/.test(s)) {
                return 'NA';
            }
        }
    }
    return countryCodeToRegion(fallbackCountryCode);
}
export function parseTeamNumber(val) {
    if (val === 0 || val === '0' || val === 'Team0' || val === 'team0')
        return 0;
    if (val === 1 || val === '1' || val === 'Team1' || val === 'team1')
        return 1;
    return null;
}
export function computeMatchEndTimeMs(startTimeSec, durationS) {
    return (startTimeSec + durationS) * 1000;
}
export function computeMatchAgeMinutes(startTimeSec, durationS, nowMs = Date.now()) {
    const endMs = computeMatchEndTimeMs(startTimeSec, durationS);
    return Math.max(0, (nowMs - endMs) / 60_000);
}
export function passesMatchFilters(match, cfg, nowMs = Date.now()) {
    const endMs = computeMatchEndTimeMs(match.startTimeSec, match.durationS);
    const rawAgeMin = (nowMs - endMs) / 60_000;
    const ageMin = Math.max(0, rawAgeMin);
    if (!match.mode) {
        return { ok: false, reason: 'excluded_mode', ageMin };
    }
    if (!cfg.modes[match.mode]) {
        return { ok: false, reason: `mode_disabled:${match.mode}`, ageMin };
    }
    // Allow tiny clock skew up to 5 minutes into the future, reject corrupted far-future or stale matches
    if (rawAgeMin < -5) {
        return { ok: false, reason: 'future_timestamp', ageMin };
    }
    if (ageMin > cfg.maxMatchAgeMinutes) {
        return { ok: false, reason: `stale:${ageMin.toFixed(1)}m>${cfg.maxMatchAgeMinutes}m`, ageMin };
    }
    if (match.rankTier > 0) {
        if (match.rankTier < cfg.minRankTier || match.rankTier > cfg.maxRankTier) {
            return {
                ok: false,
                reason: `rank_out_of_range:${match.rankTier} not in [${cfg.minRankTier},${cfg.maxRankTier}]`,
                ageMin,
            };
        }
    }
    else if (!cfg.includeUnrankedBadge) {
        return { ok: false, reason: 'unranked_badge_excluded', ageMin };
    }
    if (match.region !== 'Unknown') {
        if (!cfg.regions[match.region]) {
            return { ok: false, reason: `region_disabled:${match.region}`, ageMin };
        }
    }
    else if (!cfg.includeUnknownRegion) {
        return { ok: false, reason: 'unknown_region_excluded', ageMin };
    }
    return { ok: true, ageMin };
}
export function parseNormalizedMatch(rawInput) {
    // Handle single-match metadata wrapper { match_info: { ... } }
    const raw = rawInput.match_info && typeof rawInput.match_info === 'object'
        ? rawInput.match_info
        : rawInput;
    const matchId = Number(raw.match_id ?? 0);
    if (!Number.isFinite(matchId) || matchId <= 0)
        return null;
    const startTimeSec = parseUnixTimestampSec(raw.start_time);
    const durationS = Math.max(0, Number(raw.duration_s ?? raw.match_duration_s ?? 0) || 0);
    const endTimeMs = computeMatchEndTimeMs(startTimeSec, durationS);
    const rawMatchMode = raw.match_mode_parsed ?? raw.match_mode;
    const rawGameMode = raw.game_mode_parsed ?? raw.game_mode;
    const mode = classifyMatchMode(rawMatchMode, rawGameMode);
    const { badge, tier: rankTier } = extractMatchBadge({
        average_badge: raw.average_badge,
        average_badge_team0: raw.average_badge_team0,
        average_badge_team1: raw.average_badge_team1,
    });
    const region = normalizeRegion(raw.region_mode_parsed ?? raw.region_mode ?? raw.region);
    const winningTeam = parseTeamNumber(raw.winning_team_parsed ?? raw.winning_team);
    const rawPlayers = Array.isArray(raw.players) ? raw.players : [];
    const players = [];
    let detailedCount = 0;
    for (let i = 0; i < rawPlayers.length; i++) {
        const p = rawPlayers[i];
        const accountId = Number(p.account_id ?? 0);
        if (!Number.isFinite(accountId) || accountId <= 0)
            continue;
        const team = parseTeamNumber(p.team_parsed ?? p.team ?? p.player_team) ?? (i < rawPlayers.length / 2 ? 0 : 1);
        const heroId = Number(p.hero_id ?? 0) || 0;
        const hasKda = p.kills != null || p.deaths != null || p.assists != null;
        const hasTeam = parseTeamNumber(p.team_parsed ?? p.team ?? p.player_team) !== null;
        const hasDetailedStats = heroId > 0 && hasKda && hasTeam;
        if (hasDetailedStats)
            detailedCount++;
        players.push({
            accountId,
            team,
            heroId,
            kills: Number(p.kills ?? p.player_kills ?? 0) || 0,
            deaths: Number(p.deaths ?? p.player_deaths ?? 0) || 0,
            assists: Number(p.assists ?? p.player_assists ?? 0) || 0,
            party: p.party != null ? Number(p.party) : p.party_id != null ? Number(p.party_id) : null,
            netWorth: p.net_worth != null ? Number(p.net_worth) : undefined,
            hasDetailedStats,
        });
    }
    const expectedMinPlayers = mode === 'StreetBrawl' ? 6 : 8;
    const needsEnrichment = players.length < expectedMinPlayers || detailedCount < Math.ceil(players.length * 0.5);
    return {
        matchId,
        startTimeSec,
        durationS,
        endTimeMs,
        mode,
        rawMatchMode,
        rawGameMode,
        badge,
        rankTier,
        region,
        winningTeam,
        players,
        needsEnrichment,
    };
}
export class DeadlockProducer {
    db;
    steamClient;
    valuationEngine;
    proxyPool;
    eventBus;
    heroesMap = new Map();
    ranksMap = new Map(DEFAULT_RANKS.map((r) => [r.tier, r]));
    assetsLoadedAt = 0;
    seenMatches = new Map();
    trackedActiveMatches = new Map();
    finishedActiveQueue = [];
    retryAfterUntil = 0;
    streamTimer = null;
    activeTimer = null;
    pollingStream = false;
    pollingActive = false;
    lastStreamPollAt = null;
    constructor(db, steamClient, valuationEngine, proxyPool, eventBus) {
        this.db = db;
        this.steamClient = steamClient;
        this.valuationEngine = valuationEngine;
        this.proxyPool = proxyPool;
        this.eventBus = eventBus;
        this.seenMatches = this.db.loadRecentSeenMatches(MATCH_DEDUP_TTL_MS);
    }
    async initAssets() {
        await this.ensureAssetsFresh(true);
    }
    getHeroesList() {
        return Array.from(this.heroesMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    }
    getRanksList() {
        return Array.from(this.ranksMap.values()).sort((a, b) => a.tier - b.tier);
    }
    getHero(heroId) {
        return this.heroesMap.get(heroId) ?? { id: heroId, name: heroId > 0 ? `Hero #${heroId}` : 'Unknown' };
    }
    getRank(tier) {
        return this.ranksMap.get(tier) ?? DEFAULT_RANKS[tier] ?? DEFAULT_RANKS[0];
    }
    getStatusSnapshot() {
        return {
            matchStreamActive: this.streamTimer !== null,
            activeMatchesPolling: this.activeTimer !== null,
            heroesCached: this.heroesMap.size,
            ranksCached: this.ranksMap.size,
            lastStreamPollAt: this.lastStreamPollAt,
            retryAfterUntil: this.retryAfterUntil > Date.now() ? this.retryAfterUntil : null,
            dedupCacheSize: this.seenMatches.size,
        };
    }
    applySettings(settings) {
        if (settings.matchStreamEnabled) {
            this.startStreamLoop(settings.pollIntervalSec);
        }
        else {
            this.stopStreamLoop();
        }
        if (settings.matchStreamEnabled && settings.activeMatchesPollingEnabled) {
            this.startActiveLoop();
        }
        else {
            this.stopActiveLoop();
        }
    }
    startStreamLoop(intervalSec) {
        this.stopStreamLoop();
        const ms = Math.min(15_000, Math.max(5_000, Math.round(intervalSec * 1000)));
        this.eventBus.log('info', 'stream', `Запущен поток свежих матчей Deadlock (интервал ${ms / 1000}с)`);
        void this.pollRecentlyFetched();
        this.streamTimer = setInterval(() => {
            void this.pollRecentlyFetched();
        }, ms);
    }
    stopStreamLoop() {
        if (this.streamTimer) {
            clearInterval(this.streamTimer);
            this.streamTimer = null;
        }
    }
    startActiveLoop() {
        if (this.activeTimer)
            return;
        this.eventBus.log('info', 'stream', 'Включён опрос активных матчей (/v1/matches/active, 30с)');
        void this.pollActiveMatches();
        this.activeTimer = setInterval(() => {
            void this.pollActiveMatches();
        }, ACTIVE_POLL_INTERVAL_MS);
    }
    stopActiveLoop() {
        if (this.activeTimer) {
            clearInterval(this.activeTimer);
            this.activeTimer = null;
        }
    }
    stop() {
        this.stopStreamLoop();
        this.stopActiveLoop();
    }
    // ---- Deadlock API HTTP helper with Retry-After enforcement ----
    async deadlockFetchJson(pathAndQuery, useProxy = false) {
        const now = Date.now();
        if (this.retryAfterUntil > now) {
            return null;
        }
        const url = `${DEADLOCK_API_BASE}${pathAndQuery}`;
        const headers = {
            Accept: 'application/json',
            'User-Agent': 'DeadlockMatchAnalytics/1.0',
        };
        try {
            let response;
            if (useProxy && this.proxyPool.size() > 0) {
                response = (await this.proxyPool.fetchWithProxy(url, { headers, timeoutMs: 14_000 })).response;
            }
            else {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 14_000);
                try {
                    response = await undiciFetch(url, { headers, signal: controller.signal });
                }
                finally {
                    clearTimeout(timer);
                }
            }
            if (response.status === 429 || response.status === 504) {
                const waitMs = parseRetryAfterMs(response.headers.get('retry-after'), 12_000);
                this.retryAfterUntil = Date.now() + waitMs;
                this.eventBus.log('warn', 'stream', `Deadlock API HTTP ${response.status} на ${pathAndQuery} — пауза ${Math.ceil(waitMs / 1000)}с по Retry-After`);
                return null;
            }
            if (!response.ok) {
                this.eventBus.log('warn', 'stream', `Deadlock API HTTP ${response.status} на ${pathAndQuery}`);
                return null;
            }
            return (await response.json());
        }
        catch (err) {
            this.eventBus.log('error', 'stream', `Сетевая ошибка Deadlock API (${pathAndQuery}): ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }
    async ensureAssetsFresh(forceLoadFromCache = false) {
        const now = Date.now();
        if (!forceLoadFromCache && this.assetsLoadedAt > 0 && now - this.assetsLoadedAt < ASSET_CACHE_TTL_MS) {
            return;
        }
        // Check SQLite 24h cache first
        const cachedHeroes = this.db.getAssetCache('deadlock_heroes', ASSET_CACHE_TTL_MS);
        const cachedRanks = this.db.getAssetCache('deadlock_ranks', ASSET_CACHE_TTL_MS);
        if (cachedHeroes && cachedHeroes.length > 0) {
            this.heroesMap = new Map(cachedHeroes.map((h) => [h.id, h]));
        }
        else {
            const rawHeroes = await this.deadlockFetchJson('/v1/assets/heroes');
            if (Array.isArray(rawHeroes) && rawHeroes.length > 0) {
                const parsed = [];
                for (const h of rawHeroes) {
                    const id = Number(h.id ?? 0);
                    if (!id)
                        continue;
                    const images = (h.images ?? {});
                    parsed.push({
                        id,
                        name: String(h.name ?? `Hero #${id}`),
                        className: typeof h.class_name === 'string' ? h.class_name : undefined,
                        icon: images.icon_image_small_webp ??
                            images.icon_image_small ??
                            images.icon_hero_card_webp ??
                            images.icon_hero_card ??
                            undefined,
                    });
                }
                this.heroesMap = new Map(parsed.map((h) => [h.id, h]));
                this.db.setAssetCache('deadlock_heroes', parsed);
                this.eventBus.log('info', 'system', `Загружен справочник героев Deadlock: ${parsed.length} шт. (кэш 24ч)`);
            }
        }
        if (cachedRanks && cachedRanks.length > 0) {
            this.ranksMap = new Map(cachedRanks.map((r) => [r.tier, r]));
        }
        else {
            const rawRanks = await this.deadlockFetchJson('/v1/assets/ranks');
            if (Array.isArray(rawRanks) && rawRanks.length > 0) {
                const parsed = [];
                for (const r of rawRanks) {
                    const tier = Number(r.tier ?? -1);
                    if (tier < 0)
                        continue;
                    const images = (r.images ?? {});
                    parsed.push({
                        tier,
                        name: String(r.name ?? DEFAULT_RANKS[tier]?.name ?? `Tier ${tier}`),
                        color: String(r.color ?? DEFAULT_RANKS[tier]?.color ?? '#64748b'),
                        image: images.large_webp ?? images.large ?? images.small_webp ?? images.small ?? undefined,
                    });
                }
                if (parsed.length > 0) {
                    this.ranksMap = new Map(parsed.map((r) => [r.tier, r]));
                    this.db.setAssetCache('deadlock_ranks', parsed);
                    this.eventBus.log('info', 'system', `Загружен справочник рангов Deadlock: ${parsed.length} тиров (кэш 24ч)`);
                }
            }
        }
        this.assetsLoadedAt = now;
    }
    // ---- Active Matches Tracker ----
    async pollActiveMatches() {
        if (this.pollingActive)
            return;
        if (this.retryAfterUntil > Date.now())
            return;
        this.pollingActive = true;
        try {
            const activeList = await this.deadlockFetchJson('/v1/matches/active');
            if (!Array.isArray(activeList))
                return;
            const currentIds = new Set();
            for (const item of activeList) {
                const matchId = Number(item.match_id ?? 0);
                if (!matchId)
                    continue;
                currentIds.add(matchId);
                if (!this.trackedActiveMatches.has(matchId)) {
                    this.trackedActiveMatches.set(matchId, {
                        region: normalizeRegion(item.region_mode_parsed ?? item.region_mode),
                        mode: classifyMatchMode(item.match_mode_parsed ?? item.match_mode, item.game_mode_parsed ?? item.game_mode),
                        firstSeenAt: Date.now(),
                    });
                }
            }
            // Detect matches that disappeared from /v1/matches/active -> likely just finished
            let newlyFinished = 0;
            for (const [matchId, meta] of this.trackedActiveMatches.entries()) {
                if (!currentIds.has(matchId)) {
                    this.trackedActiveMatches.delete(matchId);
                    if (!this.isMatchSeen(matchId)) {
                        this.finishedActiveQueue.push({ matchId, region: meta.region });
                        newlyFinished++;
                    }
                }
            }
            if (newlyFinished > 0) {
                this.eventBus.log('info', 'stream', `Активные матчи: зафиксировано завершение ${newlyFinished} матчей (в очереди метаданных: ${this.finishedActiveQueue.length})`);
            }
        }
        finally {
            this.pollingActive = false;
        }
    }
    // ---- Recently-Fetched Main Polling Cycle ----
    async pollRecentlyFetched() {
        if (this.pollingStream)
            return { matchesProcessed: 0, cardsEmitted: 0 };
        if (this.retryAfterUntil > Date.now())
            return { matchesProcessed: 0, cardsEmitted: 0 };
        this.pollingStream = true;
        this.lastStreamPollAt = Date.now();
        let matchesProcessed = 0;
        let cardsEmitted = 0;
        try {
            await this.ensureAssetsFresh();
            this.pruneDedupCache();
            const settings = this.db.getSettings();
            const rawRecent = await this.deadlockFetchJson('/v1/matches/recently-fetched');
            if (!Array.isArray(rawRecent)) {
                return { matchesProcessed: 0, cardsEmitted: 0 };
            }
            const nowMs = Date.now();
            const candidates = [];
            let skippedDedup = 0;
            let skippedFilter = 0;
            for (const item of rawRecent) {
                const parsed = parseNormalizedMatch(item);
                if (!parsed)
                    continue;
                if (this.isMatchSeen(parsed.matchId)) {
                    skippedDedup++;
                    continue;
                }
                // Carry region from active tracker if known
                const activeMeta = this.trackedActiveMatches.get(parsed.matchId);
                if (parsed.region === 'Unknown' && activeMeta && activeMeta.region !== 'Unknown') {
                    parsed.region = activeMeta.region;
                }
                const check = passesMatchFilters(parsed, settings, nowMs);
                if (!check.ok) {
                    skippedFilter++;
                    continue;
                }
                candidates.push(parsed);
                // Cap per-poll batch so we stay responsive and respectful to APIs
                if (candidates.length >= 12)
                    break;
            }
            // Also pull up to 4 newly-finished matches detected via /v1/matches/active
            const finishedFromActive = [];
            while (finishedFromActive.length < 4 && this.finishedActiveQueue.length > 0) {
                const next = this.finishedActiveQueue.shift();
                if (!this.isMatchSeen(next.matchId) && !candidates.some((c) => c.matchId === next.matchId)) {
                    finishedFromActive.push(next);
                }
            }
            if (candidates.length === 0 && finishedFromActive.length === 0) {
                this.eventBus.log('info', 'stream', `Опрос recently-fetched: получено ${rawRecent.length} матчей (дубли: ${skippedDedup}, отсеяно фильтрами: ${skippedFilter})`);
                return { matchesProcessed: 0, cardsEmitted: 0 };
            }
            // Enrich candidates needing metadata (heroes, K/D/A, teams, parties) in batch
            const needBatchIds = [
                ...candidates.filter((c) => c.needsEnrichment).map((c) => c.matchId),
                ...finishedFromActive.map((f) => f.matchId),
            ];
            const enrichedMap = new Map();
            if (needBatchIds.length > 0) {
                const batchMatches = await this.fetchBatchMetadata(needBatchIds);
                for (const m of batchMatches) {
                    enrichedMap.set(m.matchId, m);
                }
                // Fallback to single match metadata for up to 3 missing/incomplete matches
                const missingIds = needBatchIds.filter((id) => !enrichedMap.has(id) || enrichedMap.get(id).needsEnrichment);
                for (const mid of missingIds.slice(0, 3)) {
                    const single = await this.fetchSingleMatchMetadata(mid);
                    if (single)
                        enrichedMap.set(mid, single);
                }
            }
            // Merge enriched matches and re-verify filters
            const readyMatches = [];
            for (const c of candidates) {
                const enriched = enrichedMap.get(c.matchId);
                const merged = enriched ? this.mergeMatchData(c, enriched) : c;
                readyMatches.push(merged);
            }
            for (const f of finishedFromActive) {
                const enriched = enrichedMap.get(f.matchId);
                if (!enriched)
                    continue;
                if (enriched.region === 'Unknown' && f.region !== 'Unknown') {
                    enriched.region = f.region;
                }
                const check = passesMatchFilters(enriched, settings, nowMs);
                if (check.ok)
                    readyMatches.push(enriched);
            }
            for (const match of readyMatches) {
                this.markMatchSeen(match.matchId);
                if (match.mode) {
                    this.db.recordAnalytics('match_seen', match.mode, 'match_stream', 1);
                }
            }
            matchesProcessed = readyMatches.length;
            if (matchesProcessed === 0)
                return { matchesProcessed: 0, cardsEmitted: 0 };
            // Collect all participants across ready matches for a single batched Steam GetPlayerSummaries call (chunks of 100)
            const allSteamIds = [];
            const accountToSteam = new Map();
            for (const match of readyMatches) {
                for (const p of match.players) {
                    try {
                        const sid = accountIdToSteamId64(p.accountId);
                        accountToSteam.set(p.accountId, sid);
                        allSteamIds.push(sid);
                    }
                    catch {
                        // Invalid account_id
                    }
                }
            }
            let summaries = new Map();
            if (settings.steamApiKey.trim()) {
                try {
                    summaries = await this.steamClient.getPlayerSummaries(allSteamIds, settings.steamApiKey);
                }
                catch (err) {
                    this.eventBus.log('error', 'steam', `Ошибка Steam GetPlayerSummaries: ${err instanceof Error ? err.message : String(err)}`);
                }
            }
            else {
                this.eventBus.log('warn', 'steam', 'Steam Web API ключ не указан — игроки сохранены в radar_pool без Steam-профилей и оценки инвентаря');
            }
            for (const match of readyMatches) {
                if (!match.mode)
                    continue;
                const roster = this.buildRoster(match, summaries);
                let publicCount = 0;
                let passedCount = 0;
                for (const player of match.players) {
                    const steamId64 = accountToSteam.get(player.accountId);
                    if (!steamId64)
                        continue;
                    const summary = summaries.get(steamId64);
                    // Resolve effective region (match-level or Steam country fallback)
                    const playerRegion = match.region !== 'Unknown'
                        ? match.region
                        : normalizeRegion(null, summary?.loccountrycode);
                    // Region filter check once Steam loccountrycode is available
                    if (playerRegion !== 'Unknown' && !settings.regions[playerRegion]) {
                        continue;
                    }
                    const teammateIds = match.players
                        .filter((other) => other.team === player.team && other.accountId !== player.accountId)
                        .map((other) => other.accountId);
                    // Save every eligible player into radar_pool regardless of privacy so pool stays rich
                    this.db.upsertRadarPlayer({
                        accountId: player.accountId,
                        steamId64,
                        personaName: summary?.personaname,
                        avatarFull: summary?.avatarfull,
                        rankTier: match.rankTier,
                        lastMode: match.mode,
                        region: playerRegion,
                        lastMatchId: match.matchId,
                        lastTeammatesJson: JSON.stringify(teammateIds),
                        lastGameId: summary?.gameid ?? null,
                        personaState: summary?.personastate ?? 0,
                        locCountryCode: summary?.loccountrycode ?? null,
                        source: 'match_stream',
                    });
                    // Skip private Steam profiles (communityvisibilitystate !== 3)
                    if (!summary || !isPublicSteamProfile(summary)) {
                        continue;
                    }
                    publicCount++;
                    // Evaluate inventory if Lolz tokens or proxies/Steam fallback are available
                    const valuation = await this.valuationEngine.evaluateProfile(steamId64, settings);
                    this.db.recordAnalytics('player_checked', match.mode, 'match_stream', 1);
                    const thresholdRes = evaluateInventoryThreshold(valuation, settings.thresholds);
                    this.db.upsertRadarPlayer({
                        accountId: player.accountId,
                        steamId64,
                        totalUsd: valuation.totalUsd,
                        cs2Usd: valuation.cs2Usd,
                        dotaUsd: valuation.dotaUsd,
                        rustUsd: valuation.rustUsd,
                        passedThreshold: thresholdRes.passed,
                        valuationStatus: valuation.status,
                        inventoryCheckedAt: valuation.checkedAt,
                    });
                    if (thresholdRes.passed) {
                        passedCount++;
                        this.db.recordAnalytics('player_passed', match.mode, 'match_stream', 1);
                        this.db.recordAnalytics('card_emitted', match.mode, 'match_stream', 1);
                        const rankInfo = this.getRank(match.rankTier);
                        const heroInfo = this.getHero(player.heroId);
                        const card = this.db.insertFeedCard({
                            accountId: player.accountId,
                            steamId64,
                            personaName: summary.personaname,
                            avatarFull: summary.avatarfull,
                            profileUrl: summary.profileurl,
                            personaState: summary.personastate,
                            gameId: summary.gameid,
                            locCountryCode: summary.loccountrycode,
                            source: 'match_stream',
                            radarEvent: null,
                            matchId: match.matchId,
                            matchMode: match.mode,
                            matchEndTimeMs: match.endTimeMs,
                            matchDurationS: match.durationS,
                            rankBadge: match.badge,
                            rankTier: match.rankTier,
                            rankName: rankInfo.name,
                            rankColor: rankInfo.color,
                            rankImage: rankInfo.image,
                            region: playerRegion,
                            heroId: player.heroId,
                            heroName: heroInfo.name,
                            heroIcon: heroInfo.icon,
                            kills: player.kills,
                            deaths: player.deaths,
                            assists: player.assists,
                            team: player.team,
                            winningTeam: match.winningTeam,
                            cs2Usd: valuation.cs2Usd,
                            dotaUsd: valuation.dotaUsd,
                            rustUsd: valuation.rustUsd,
                            totalUsd: valuation.totalUsd,
                            valuationProvider: valuation.provider,
                            roster,
                            note: '',
                            createdAt: Date.now(),
                        });
                        cardsEmitted++;
                        this.eventBus.broadcast('feed_card', card);
                        this.eventBus.log('success', 'valuation', `Найден профиль ${summary.personaname} ($${valuation.totalUsd.toFixed(0)} | ${match.mode} | ${heroInfo.name} ${player.kills}/${player.deaths}/${player.assists})`, { steamId64, matchId: match.matchId, totalUsd: valuation.totalUsd });
                    }
                }
                this.eventBus.log('info', 'stream', `Матч #${match.matchId} (${match.mode}, ${this.getRank(match.rankTier).name}): игроков ${match.players.length}, публичных ${publicCount}, прошли порог ${passedCount}`);
            }
            this.eventBus.broadcast('pool_stats', this.db.getRadarPoolStats());
            this.eventBus.broadcast('analytics', this.db.getAnalyticsSnapshot(this.getRanksList()));
            return { matchesProcessed, cardsEmitted };
        }
        finally {
            this.pollingStream = false;
        }
    }
    // ---- Metadata & Player History Endpoints ----
    async fetchBatchMetadata(matchIds) {
        const cleanIds = Array.from(new Set(matchIds.filter((id) => id > 0)));
        if (cleanIds.length === 0)
            return [];
        const results = [];
        for (let i = 0; i < cleanIds.length; i += 25) {
            const slice = cleanIds.slice(i, i + 25);
            const q = `/v1/matches/metadata?match_ids=${slice.join(',')}&include_info=true&include_more_info=true&include_player_info=true&include_player_kda=true`;
            const raw = await this.deadlockFetchJson(q);
            if (!Array.isArray(raw))
                continue;
            for (const item of raw) {
                const parsed = parseNormalizedMatch(item);
                if (parsed)
                    results.push(parsed);
            }
        }
        return results;
    }
    async fetchSingleMatchMetadata(matchId) {
        if (!matchId || matchId <= 0)
            return null;
        const raw = await this.deadlockFetchJson(`/v1/matches/${matchId}/metadata`);
        if (!raw)
            return null;
        return parseNormalizedMatch(raw);
    }
    async fetchPlayerMatchHistory(accountId) {
        const raw = await this.deadlockFetchJson(`/v1/players/${accountId}/match-history`);
        if (!Array.isArray(raw))
            return [];
        const items = [];
        for (const r of raw) {
            const matchId = Number(r.match_id ?? 0);
            if (!matchId)
                continue;
            const badge = Number(r.ranked_display_badge ?? r.average_badge ?? 0) || 0;
            items.push({
                accountId: Number(r.account_id ?? accountId),
                matchId,
                heroId: Number(r.hero_id ?? 0) || 0,
                startTimeSec: parseUnixTimestampSec(r.start_time),
                durationS: Number(r.match_duration_s ?? r.duration_s ?? 0) || 0,
                mode: classifyMatchMode(r.match_mode, r.game_mode),
                team: parseTeamNumber(r.player_team ?? r.team) ?? 0,
                kills: Number(r.player_kills ?? r.kills ?? 0) || 0,
                deaths: Number(r.player_deaths ?? r.deaths ?? 0) || 0,
                assists: Number(r.player_assists ?? r.assists ?? 0) || 0,
                badge,
                rankTier: badge > 0 ? Math.floor(badge / 10) : 0,
                outcome: Number(r.player_match_outcome ?? 0) || 0,
            });
        }
        return items;
    }
    async fetchPlayerMateStats(accountId) {
        const raw = await this.deadlockFetchJson(`/v1/players/${accountId}/mate-stats?min_matches_played=2`);
        if (!Array.isArray(raw))
            return [];
        const items = [];
        for (const r of raw) {
            const mateId = Number(r.mate_id ?? 0);
            if (!mateId)
                continue;
            items.push({
                mateId,
                wins: Number(r.wins ?? 0) || 0,
                matchesPlayed: Number(r.matches_played ?? 0) || 0,
                matches: Array.isArray(r.matches) ? r.matches.map((m) => Number(m)).filter(Boolean) : [],
            });
        }
        return items;
    }
    buildRoster(match, summaries) {
        return match.players.map((p) => {
            let steamId64 = '';
            try {
                steamId64 = accountIdToSteamId64(p.accountId);
            }
            catch {
                steamId64 = '';
            }
            const summary = steamId64 ? summaries.get(steamId64) : undefined;
            const hero = this.getHero(p.heroId);
            return {
                accountId: p.accountId,
                steamId64,
                personaName: summary?.personaname ?? `ID ${p.accountId}`,
                avatar: summary?.avatarfull,
                team: p.team,
                heroId: p.heroId,
                heroName: hero.name,
                heroIcon: hero.icon,
                kills: p.kills,
                deaths: p.deaths,
                assists: p.assists,
                party: p.party,
                netWorth: p.netWorth,
            };
        });
    }
    mergeMatchData(base, enriched) {
        return {
            ...base,
            startTimeSec: enriched.startTimeSec || base.startTimeSec,
            durationS: enriched.durationS || base.durationS,
            endTimeMs: enriched.endTimeMs || base.endTimeMs,
            mode: enriched.mode ?? base.mode,
            badge: enriched.badge > 0 ? enriched.badge : base.badge,
            rankTier: enriched.rankTier > 0 ? enriched.rankTier : base.rankTier,
            region: enriched.region !== 'Unknown' ? enriched.region : base.region,
            winningTeam: enriched.winningTeam ?? base.winningTeam,
            players: enriched.players.length > 0 ? enriched.players : base.players,
            needsEnrichment: enriched.needsEnrichment,
        };
    }
    isMatchSeen(matchId) {
        const ts = this.seenMatches.get(matchId);
        if (!ts)
            return false;
        if (Date.now() - ts > MATCH_DEDUP_TTL_MS) {
            this.seenMatches.delete(matchId);
            return false;
        }
        return true;
    }
    markMatchSeen(matchId) {
        const now = Date.now();
        this.seenMatches.set(matchId, now);
        this.db.markMatchSeen(matchId, now);
    }
    pruneDedupCache() {
        const cutoff = Date.now() - MATCH_DEDUP_TTL_MS;
        for (const [id, ts] of this.seenMatches.entries()) {
            if (ts < cutoff)
                this.seenMatches.delete(id);
        }
        this.db.pruneSeenMatches(MATCH_DEDUP_TTL_MS);
    }
}
