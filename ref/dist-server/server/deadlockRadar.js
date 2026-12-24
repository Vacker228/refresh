import { DEADLOCK_APP_ID, } from '../shared/types.js';
import { computeMatchEndTimeMs, normalizeRegion, } from './deadlockProducer.js';
import { accountIdToSteamId64, isPublicSteamProfile, parseSteamOrAccountIdentifiers, } from './steamClient.js';
import { evaluateInventoryThreshold } from './valuationEngine.js';
const RADAR_TRIGGER_COOLDOWN_MS = 12 * 60 * 60 * 1000; // 12 hours
const VALUATION_WORKER_INTERVAL_MS = 15_000;
const ENRICH_WORKER_INTERVAL_MS = 45_000;
export function detectOnlineRadarTransition(prevGameId, currGameId, currPersonaState) {
    // Exited Deadlock (1422450) -> still online in Steam (personastate !== 0)
    if (prevGameId === DEADLOCK_APP_ID && currGameId !== DEADLOCK_APP_ID && currPersonaState !== 0) {
        return 'exited_deadlock';
    }
    // Entered Deadlock (1422450)
    if (prevGameId !== DEADLOCK_APP_ID && currGameId === DEADLOCK_APP_ID) {
        return 'entered_deadlock';
    }
    return null;
}
export function isRadarCooldownActive(lastTriggerAt, nowMs = Date.now(), cooldownMs = RADAR_TRIGGER_COOLDOWN_MS) {
    if (!lastTriggerAt)
        return false;
    return nowMs - lastTriggerAt < cooldownMs;
}
export class DeadlockRadar {
    db;
    producer;
    steamClient;
    valuationEngine;
    eventBus;
    monitorTimer = null;
    valuationWorkerTimer = null;
    enrichWorkerTimer = null;
    monitoringInProgress = false;
    evaluatingInProgress = false;
    enrichingInProgress = false;
    lastRadarPollAt = null;
    constructor(db, producer, steamClient, valuationEngine, eventBus) {
        this.db = db;
        this.producer = producer;
        this.steamClient = steamClient;
        this.valuationEngine = valuationEngine;
        this.eventBus = eventBus;
    }
    getStatusSnapshot() {
        return {
            onlineRadarActive: this.monitorTimer !== null,
            radarEnrichActive: this.enrichWorkerTimer !== null,
            lastRadarPollAt: this.lastRadarPollAt,
        };
    }
    applySettings(settings) {
        // Always keep gentle background valuation worker active when tokens/proxies/API key exist
        this.startValuationWorker();
        if (settings.onlineRadarEnabled) {
            this.startOnlineMonitor(settings.onlineRadarIntervalSec);
        }
        else {
            this.stopOnlineMonitor();
        }
        if (settings.radarEnrichEnabled) {
            this.startEnrichWorker();
        }
        else {
            this.stopEnrichWorker();
        }
    }
    stop() {
        this.stopOnlineMonitor();
        this.stopEnrichWorker();
        if (this.valuationWorkerTimer) {
            clearInterval(this.valuationWorkerTimer);
            this.valuationWorkerTimer = null;
        }
    }
    // ---- Import list of account_id / steamId64 into radar_pool ----
    async importIdentifiers(rawText, options = {}) {
        const parsed = parseSteamOrAccountIdentifiers(rawText);
        if (parsed.length === 0) {
            return { imported: 0, resolvedSteam: 0, enrichedMates: 0 };
        }
        const settings = this.db.getSettings();
        let summaries = new Map();
        if (settings.steamApiKey.trim()) {
            try {
                summaries = await this.steamClient.getPlayerSummaries(parsed.map((p) => p.steamId64), settings.steamApiKey);
            }
            catch (err) {
                this.eventBus.log('warn', 'radar', `Импорт: не удалось запросить Steam summaries: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        for (const item of parsed) {
            const s = summaries.get(item.steamId64);
            this.db.upsertRadarPlayer({
                accountId: item.accountId,
                steamId64: item.steamId64,
                personaName: s?.personaname,
                avatarFull: s?.avatarfull,
                region: normalizeRegion(null, s?.loccountrycode),
                lastGameId: s?.gameid ?? null,
                personaState: s?.personastate ?? 0,
                locCountryCode: s?.loccountrycode ?? null,
                source: 'manual_import',
            });
        }
        let enrichedMates = 0;
        if (options.enrich) {
            for (const item of parsed.slice(0, 10)) {
                const added = await this.enrichSinglePlayer(item.accountId);
                enrichedMates += added;
            }
        }
        this.eventBus.log('success', 'radar', `Импортировано в radar_pool: ${parsed.length} профилей (Steam: ${summaries.size}${enrichedMates > 0 ? `, найдено тиммейтов: ${enrichedMates}` : ''})`);
        this.eventBus.broadcast('pool_stats', this.db.getRadarPoolStats());
        return {
            imported: parsed.length,
            resolvedSteam: summaries.size,
            enrichedMates,
        };
    }
    // ---- Background Valuation Worker for unchecked radar_pool profiles ----
    startValuationWorker() {
        if (this.valuationWorkerTimer)
            return;
        this.valuationWorkerTimer = setInterval(() => {
            void this.runValuationWorkerBatch();
        }, VALUATION_WORKER_INTERVAL_MS);
    }
    async runValuationWorkerBatch(maxProfiles = 4) {
        if (this.evaluatingInProgress)
            return 0;
        const settings = this.db.getSettings();
        if (!settings.matchStreamEnabled && !settings.onlineRadarEnabled && !settings.radarEnrichEnabled) {
            return 0;
        }
        this.evaluatingInProgress = true;
        let evaluated = 0;
        try {
            const staleBeforeMs = Date.now() - settings.valuedCacheHours * 60 * 60 * 1000;
            const batch = this.db.getUncheckedRadarPlayers(maxProfiles, staleBeforeMs);
            if (batch.length === 0)
                return 0;
            // Resolve Steam summaries first if personaName is missing & API key is set
            let summaries = new Map();
            if (settings.steamApiKey.trim()) {
                const needSteam = batch.filter((b) => !b.personaName).map((b) => b.steamId64);
                if (needSteam.length > 0) {
                    try {
                        summaries = await this.steamClient.getPlayerSummaries(needSteam, settings.steamApiKey);
                    }
                    catch {
                        // Best-effort
                    }
                }
            }
            for (const player of batch) {
                const s = summaries.get(player.steamId64);
                if (s && !isPublicSteamProfile(s)) {
                    this.db.upsertRadarPlayer({
                        accountId: player.accountId,
                        steamId64: player.steamId64,
                        personaName: s.personaname,
                        avatarFull: s.avatarfull,
                        passedThreshold: false,
                        valuationStatus: 'private',
                        inventoryCheckedAt: Date.now(),
                    });
                    continue;
                }
                const val = await this.valuationEngine.evaluateProfile(player.steamId64, settings);
                const thresh = evaluateInventoryThreshold(val, settings.thresholds);
                this.db.upsertRadarPlayer({
                    accountId: player.accountId,
                    steamId64: player.steamId64,
                    personaName: s?.personaname,
                    avatarFull: s?.avatarfull,
                    totalUsd: val.totalUsd,
                    cs2Usd: val.cs2Usd,
                    dotaUsd: val.dotaUsd,
                    rustUsd: val.rustUsd,
                    passedThreshold: thresh.passed,
                    valuationStatus: val.status,
                    inventoryCheckedAt: val.checkedAt,
                });
                this.db.recordAnalytics('player_checked', player.lastMode || 'Unranked', 'online_radar', 1);
                if (thresh.passed) {
                    this.db.recordAnalytics('player_passed', player.lastMode || 'Unranked', 'online_radar', 1);
                }
                evaluated++;
            }
            if (evaluated > 0) {
                this.eventBus.broadcast('pool_stats', this.db.getRadarPoolStats());
            }
            return evaluated;
        }
        finally {
            this.evaluatingInProgress = false;
        }
    }
    // ---- Optional Pool Enrichment via /match-history & /mate-stats ----
    startEnrichWorker() {
        if (this.enrichWorkerTimer)
            return;
        this.eventBus.log('info', 'radar', 'Запущено фоновое пополнение radar_pool (match-history + mate-stats)');
        this.enrichWorkerTimer = setInterval(() => {
            void this.runEnrichWorkerBatch();
        }, ENRICH_WORKER_INTERVAL_MS);
    }
    stopEnrichWorker() {
        if (this.enrichWorkerTimer) {
            clearInterval(this.enrichWorkerTimer);
            this.enrichWorkerTimer = null;
        }
    }
    async runEnrichWorkerBatch() {
        if (this.enrichingInProgress)
            return 0;
        this.enrichingInProgress = true;
        let totalAdded = 0;
        try {
            const targets = this.db.getPlayersForEnrichment(3);
            for (const target of targets) {
                totalAdded += await this.enrichSinglePlayer(target.accountId);
            }
            if (totalAdded > 0) {
                this.eventBus.log('info', 'radar', `Фоновое пополнение: добавлено ${totalAdded} тиммейтов в radar_pool`);
                this.eventBus.broadcast('pool_stats', this.db.getRadarPoolStats());
            }
            return totalAdded;
        }
        finally {
            this.enrichingInProgress = false;
        }
    }
    async enrichSinglePlayer(accountId) {
        let addedMates = 0;
        try {
            const [history, mates] = await Promise.all([
                this.producer.fetchPlayerMatchHistory(accountId),
                this.producer.fetchPlayerMateStats(accountId),
            ]);
            const latest = history[0];
            const topMateIds = mates
                .sort((a, b) => b.matchesPlayed - a.matchesPlayed)
                .slice(0, 10)
                .map((m) => m.mateId);
            const steamId64 = accountIdToSteamId64(accountId);
            this.db.upsertRadarPlayer({
                accountId,
                steamId64,
                lastMatchId: latest?.matchId ?? null,
                lastMode: latest?.mode ?? undefined,
                rankTier: latest?.rankTier ?? undefined,
                lastTeammatesJson: JSON.stringify(topMateIds),
            });
            for (const mateId of topMateIds) {
                try {
                    const mateSteam = accountIdToSteamId64(mateId);
                    if (!this.db.getRadarPlayerByAccountId(mateId)) {
                        this.db.upsertRadarPlayer({
                            accountId: mateId,
                            steamId64: mateSteam,
                            rankTier: latest?.rankTier ?? 0,
                            lastMode: latest?.mode ?? 'Unranked',
                            source: 'mate_enrich',
                        });
                        addedMates++;
                    }
                }
                catch {
                    // Invalid mate id
                }
            }
        }
        catch {
            // Best-effort enrichment
        }
        return addedMates;
    }
    // ---- Online Radar Polling (45-60s, batches of 100 via GetPlayerSummaries) ----
    startOnlineMonitor(intervalSec) {
        this.stopOnlineMonitor();
        const ms = Math.min(120_000, Math.max(45_000, Math.round(intervalSec * 1000)));
        this.eventBus.log('info', 'radar', `Запущен Онлайн-радар Steam (интервал ${ms / 1000}с)`);
        void this.pollOnlineRadar();
        this.monitorTimer = setInterval(() => {
            void this.pollOnlineRadar();
        }, ms);
    }
    stopOnlineMonitor() {
        if (this.monitorTimer) {
            clearInterval(this.monitorTimer);
            this.monitorTimer = null;
        }
    }
    async pollOnlineRadar() {
        if (this.monitoringInProgress)
            return { polled: 0, triggers: 0 };
        const settings = this.db.getSettings();
        if (!settings.steamApiKey.trim()) {
            this.eventBus.log('warn', 'radar', 'Онлайн-радар требует Steam Web API ключ в Настройках');
            return { polled: 0, triggers: 0 };
        }
        this.monitoringInProgress = true;
        this.lastRadarPollAt = Date.now();
        let triggers = 0;
        try {
            const poolPlayers = this.db.getEligibleRadarMonitorPlayers(settings, 300);
            if (poolPlayers.length === 0) {
                this.eventBus.log('info', 'radar', 'Онлайн-радар: нет подходящих игроков в radar_pool (нужны игроки, прошедшие порог $)');
                return { polled: 0, triggers: 0 };
            }
            const steamIds = poolPlayers.map((p) => p.steamId64);
            const summaries = await this.steamClient.getPlayerSummaries(steamIds, settings.steamApiKey);
            const nowMs = Date.now();
            for (const player of poolPlayers) {
                const s = summaries.get(player.steamId64);
                if (!s)
                    continue;
                const prevGameId = player.lastGameId;
                const currGameId = s.gameid;
                const currPersonaState = s.personastate;
                const eventType = detectOnlineRadarTransition(prevGameId, currGameId, currPersonaState);
                // Always update latest live Steam state in radar_pool
                this.db.updateRadarPlayerOnlineState(player.accountId, currGameId, currPersonaState, s.personaname, s.avatarfull, s.loccountrycode);
                if (!eventType)
                    continue;
                if (isRadarCooldownActive(player.lastTriggerAt, nowMs))
                    continue;
                await this.handleRadarTrigger(player, s, eventType);
                triggers++;
            }
            this.eventBus.log('info', 'radar', `Онлайн-радар: проверено ${summaries.size}/${poolPlayers.length} игроков из radar_pool, срабатываний: ${triggers}`);
            this.eventBus.broadcast('pool_stats', this.db.getRadarPoolStats());
            if (triggers > 0) {
                this.eventBus.broadcast('analytics', this.db.getAnalyticsSnapshot(this.producer.getRanksList()));
            }
            return { polled: summaries.size, triggers };
        }
        catch (err) {
            this.eventBus.log('error', 'radar', `Ошибка Онлайн-радара: ${err instanceof Error ? err.message : String(err)}`);
            return { polled: 0, triggers: 0 };
        }
        finally {
            this.monitoringInProgress = false;
        }
    }
    async handleRadarTrigger(player, summary, eventType) {
        const settings = this.db.getSettings();
        const history = await this.producer.fetchPlayerMatchHistory(player.accountId);
        const latest = history[0];
        let roster = [];
        let matchId = latest?.matchId ?? player.lastMatchId ?? 0;
        let matchMode = (latest?.mode ?? player.lastMode) || 'Unranked';
        let matchEndTimeMs = latest
            ? computeMatchEndTimeMs(latest.startTimeSec, latest.durationS)
            : Date.now();
        let matchDurationS = latest?.durationS ?? 0;
        let rankBadge = latest?.badge ?? player.rankTier * 10;
        let rankTier = latest?.rankTier || player.rankTier;
        let heroId = latest?.heroId ?? 0;
        let kills = latest?.kills ?? 0;
        let deaths = latest?.deaths ?? 0;
        let assists = latest?.assists ?? 0;
        let team = latest?.team ?? 0;
        let winningTeam = null;
        let region = normalizeRegion(player.region, summary.loccountrycode);
        if (matchId > 0) {
            const enriched = await this.producer.fetchSingleMatchMetadata(matchId);
            if (enriched) {
                const matchSteamIds = enriched.players
                    .map((p) => {
                    try {
                        return accountIdToSteamId64(p.accountId);
                    }
                    catch {
                        return '';
                    }
                })
                    .filter(Boolean);
                const matchSummaries = settings.steamApiKey.trim()
                    ? await this.steamClient.getPlayerSummaries(matchSteamIds, settings.steamApiKey).catch(() => new Map())
                    : new Map();
                roster = this.producer.buildRoster(enriched, matchSummaries);
                winningTeam = enriched.winningTeam;
                if (enriched.mode)
                    matchMode = enriched.mode;
                if (enriched.rankTier > 0) {
                    rankTier = enriched.rankTier;
                    rankBadge = enriched.badge;
                }
                if (enriched.region !== 'Unknown')
                    region = enriched.region;
                if (enriched.endTimeMs > 0)
                    matchEndTimeMs = enriched.endTimeMs;
                if (enriched.durationS > 0)
                    matchDurationS = enriched.durationS;
                const selfEntry = enriched.players.find((p) => p.accountId === player.accountId);
                if (selfEntry) {
                    heroId = selfEntry.heroId;
                    kills = selfEntry.kills;
                    deaths = selfEntry.deaths;
                    assists = selfEntry.assists;
                    team = selfEntry.team;
                }
            }
        }
        const rankInfo = this.producer.getRank(rankTier);
        const heroInfo = this.producer.getHero(heroId);
        const nowMs = Date.now();
        this.db.markRadarTriggered(player.accountId, matchId || null, nowMs);
        this.db.recordAnalytics('card_emitted', matchMode, 'online_radar', 1, nowMs);
        const card = this.db.insertFeedCard({
            accountId: player.accountId,
            steamId64: player.steamId64,
            personaName: summary.personaname,
            avatarFull: summary.avatarfull,
            profileUrl: summary.profileurl,
            personaState: summary.personastate,
            gameId: summary.gameid,
            locCountryCode: summary.loccountrycode,
            source: 'online_radar',
            radarEvent: eventType,
            matchId,
            matchMode,
            matchEndTimeMs,
            matchDurationS,
            rankBadge,
            rankTier,
            rankName: rankInfo.name,
            rankColor: rankInfo.color,
            rankImage: rankInfo.image,
            region,
            heroId,
            heroName: heroInfo.name,
            heroIcon: heroInfo.icon,
            kills,
            deaths,
            assists,
            team,
            winningTeam,
            cs2Usd: player.cs2Usd,
            dotaUsd: player.dotaUsd,
            rustUsd: player.rustUsd,
            totalUsd: player.totalUsd,
            valuationProvider: 'radar_pool',
            roster,
            note: '',
            createdAt: nowMs,
        });
        const eventLabel = eventType === 'exited_deadlock'
            ? 'вышел из Deadlock (онлайн в Steam)'
            : 'вошёл в Deadlock';
        this.eventBus.broadcast('feed_card', card);
        this.eventBus.broadcast('online_event', {
            accountId: player.accountId,
            steamId64: player.steamId64,
            personaName: summary.personaname,
            eventType,
            totalUsd: player.totalUsd,
            timestamp: nowMs,
        });
        this.eventBus.log('success', 'radar', `📡 Онлайн-радар: ${summary.personaname} ${eventLabel} ($${player.totalUsd.toFixed(0)})`, { steamId64: player.steamId64, eventType, matchId });
    }
}
