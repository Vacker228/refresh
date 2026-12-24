import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { AppDatabase } from './db.js';
import { DeadlockProducer } from './deadlockProducer.js';
import { DeadlockRadar } from './deadlockRadar.js';
import { RealtimeEventBus } from './eventBus.js';
import { HttpProxyPool } from './httpProxyPool.js';
import { SteamWebApiClient } from './steamClient.js';
import { ValuationEngine, evaluateInventoryThreshold } from './valuationEngine.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
function escapeCsvCell(value) {
    const str = value == null ? '' : String(value);
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}
export async function createServer(options = {}) {
    const app = Fastify({ logger: false });
    await app.register(cors, { origin: true });
    const db = new AppDatabase(options.dbPath);
    const eventBus = new RealtimeEventBus();
    eventBus.setLogPersister((entry) => db.insertLog(entry));
    const initialSettings = db.getSettings();
    const proxyPool = new HttpProxyPool(initialSettings.httpProxies);
    const steamClient = new SteamWebApiClient(proxyPool);
    const valuationEngine = new ValuationEngine(db, proxyPool, eventBus);
    valuationEngine.syncTokens(initialSettings.lolzApiTokens);
    const producer = new DeadlockProducer(db, steamClient, valuationEngine, proxyPool, eventBus);
    const radar = new DeadlockRadar(db, producer, steamClient, valuationEngine, eventBus);
    const buildStatus = () => {
        const settings = db.getSettings();
        const prodStatus = producer.getStatusSnapshot();
        const radarStatus = radar.getStatusSnapshot();
        return {
            matchStreamActive: prodStatus.matchStreamActive,
            onlineRadarActive: radarStatus.onlineRadarActive,
            activeMatchesPolling: prodStatus.activeMatchesPolling,
            radarEnrichActive: radarStatus.radarEnrichActive,
            dbDriver: db.driver,
            heroesCached: prodStatus.heroesCached,
            ranksCached: prodStatus.ranksCached,
            proxyCount: proxyPool.size(),
            lolzTokenCount: valuationEngine.getTokenCount(),
            steamApiConfigured: settings.steamApiKey.trim().length > 0,
            lastStreamPollAt: prodStatus.lastStreamPollAt,
            lastRadarPollAt: radarStatus.lastRadarPollAt,
            retryAfterUntil: prodStatus.retryAfterUntil,
            dedupCacheSize: prodStatus.dedupCacheSize,
            valuationQueueDepth: valuationEngine.getQueueDepth(),
            sseClients: eventBus.getClientCount(),
        };
    };
    // Heartbeat + periodic status broadcast for SSE clients
    const heartbeatTimer = setInterval(() => {
        eventBus.sendHeartbeat();
        if (eventBus.getClientCount() > 0) {
            eventBus.broadcast('status', buildStatus());
        }
    }, 15_000);
    // ---- SSE Real-time Endpoint ----
    app.get('/api/events', async (req, reply) => {
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
            'Access-Control-Allow-Origin': '*',
        });
        res.flushHeaders?.();
        eventBus.addClient(res);
        eventBus.broadcast('status', buildStatus());
        req.raw.on('close', () => {
            eventBus.removeClient(res);
        });
    });
    // ---- Bootstrap ----
    app.get('/api/bootstrap', async () => {
        return {
            settings: db.getSettings(),
            status: buildStatus(),
            feed: db.getFeedCards(120, 0),
            logs: db.getRecentLogs(120),
            analytics: db.getAnalyticsSnapshot(producer.getRanksList()),
            heroes: producer.getHeroesList(),
            ranks: producer.getRanksList(),
        };
    });
    app.get('/api/status', async () => buildStatus());
    // ---- Settings ----
    app.get('/api/settings', async () => db.getSettings());
    app.put('/api/settings', async (req) => {
        const patch = req.body ?? {};
        const updated = db.saveSettings(patch);
        proxyPool.updateProxies(updated.httpProxies);
        valuationEngine.syncTokens(updated.lolzApiTokens);
        producer.applySettings(updated);
        radar.applySettings(updated);
        const status = buildStatus();
        eventBus.broadcast('status', status);
        return { settings: updated, status };
    });
    // ---- Feed ----
    app.get('/api/feed', async (req) => {
        const limit = Math.min(300, Math.max(1, Number(req.query.limit ?? 120) || 120));
        const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
        return { items: db.getFeedCards(limit, offset) };
    });
    app.patch('/api/feed/:id/note', async (req, reply) => {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0) {
            return reply.code(400).send({ error: 'Invalid feed card ID' });
        }
        const updated = db.updateFeedCardNote(id, String(req.body?.note ?? ''));
        if (!updated) {
            return reply.code(404).send({ error: 'Feed card not found' });
        }
        eventBus.broadcast('feed_updated', updated);
        return updated;
    });
    app.delete('/api/feed', async () => {
        db.clearFeedCards();
        eventBus.log('info', 'system', 'Лента карточек очищена');
        return { ok: true };
    });
    // ---- Logs ----
    app.get('/api/logs', async (req) => {
        const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 150) || 150));
        return { items: db.getRecentLogs(limit) };
    });
    app.delete('/api/logs', async () => {
        db.clearLogs();
        return { ok: true };
    });
    // ---- Manual Trigger Endpoints ----
    app.post('/api/stream/poll-now', async () => {
        const res = await producer.pollRecentlyFetched();
        eventBus.broadcast('status', buildStatus());
        return res;
    });
    app.post('/api/radar/poll-now', async () => {
        const res = await radar.pollOnlineRadar();
        eventBus.broadcast('status', buildStatus());
        return res;
    });
    // ---- Radar Pool & History ----
    app.get('/api/radar/pool', async (req) => {
        const q = req.query;
        const result = db.queryRadarPool({
            search: q.search,
            rankTier: q.rankTier ? Number(q.rankTier) : null,
            mode: q.mode,
            region: q.region,
            minUsd: q.minUsd ? Number(q.minUsd) : null,
            passedOnly: q.passedOnly === 'true' || q.passedOnly === '1',
            limit: q.limit ? Number(q.limit) : 100,
            offset: q.offset ? Number(q.offset) : 0,
        });
        return {
            ...result,
            stats: db.getRadarPoolStats(),
        };
    });
    app.post('/api/radar/import', async (req, reply) => {
        const text = String(req.body?.text ?? '').trim();
        if (!text) {
            return reply.code(400).send({ error: 'Список ID пуст' });
        }
        const result = await radar.importIdentifiers(text, { enrich: Boolean(req.body?.enrich) });
        return { ...result, stats: db.getRadarPoolStats() };
    });
    app.post('/api/radar/evaluate-now', async (req) => {
        const body = req.body ?? {};
        if (body.steamId64 && body.accountId) {
            const settings = db.getSettings();
            const val = await valuationEngine.evaluateProfile(body.steamId64, settings, { forceRefresh: true });
            const thresh = evaluateInventoryThreshold(val, settings.thresholds);
            db.upsertRadarPlayer({
                accountId: body.accountId,
                steamId64: body.steamId64,
                totalUsd: val.totalUsd,
                cs2Usd: val.cs2Usd,
                dotaUsd: val.dotaUsd,
                rustUsd: val.rustUsd,
                passedThreshold: thresh.passed,
                valuationStatus: val.status,
                inventoryCheckedAt: val.checkedAt,
            });
            eventBus.broadcast('pool_stats', db.getRadarPoolStats());
            return { evaluated: 1, valuation: val, passed: thresh.passed };
        }
        const evaluated = await radar.runValuationWorkerBatch(Math.min(10, Math.max(1, Number(body.maxProfiles ?? 5) || 5)));
        return { evaluated, stats: db.getRadarPoolStats() };
    });
    app.get('/api/radar/export', async (req, reply) => {
        const format = (req.query.format ?? 'json').toLowerCase();
        const passedOnly = req.query.passedOnly === 'true' || req.query.passedOnly === '1';
        const { items } = db.queryRadarPool({ passedOnly, limit: 5000, offset: 0 });
        const stamp = new Date().toISOString().slice(0, 10);
        if (format === 'csv') {
            const headers = [
                'account_id',
                'steam_id64',
                'persona_name',
                'profile_url',
                'rank_tier',
                'last_mode',
                'region',
                'total_usd',
                'cs2_usd',
                'dota_usd',
                'rust_usd',
                'passed_threshold',
                'valuation_status',
                'last_match_id',
                'last_game_id',
                'persona_state',
                'inventory_checked_at',
                'last_trigger_at',
            ];
            const lines = [
                headers.join(','),
                ...items.map((row) => [
                    row.accountId,
                    row.steamId64,
                    row.personaName,
                    `https://steamcommunity.com/profiles/${row.steamId64}/`,
                    row.rankTier,
                    row.lastMode,
                    row.region,
                    row.totalUsd.toFixed(2),
                    row.cs2Usd.toFixed(2),
                    row.dotaUsd.toFixed(2),
                    row.rustUsd.toFixed(2),
                    row.passedThreshold ? '1' : '0',
                    row.valuationStatus,
                    row.lastMatchId ?? '',
                    row.lastGameId ?? '',
                    row.personaState,
                    row.inventoryCheckedAt ? new Date(row.inventoryCheckedAt).toISOString() : '',
                    row.lastTriggerAt ? new Date(row.lastTriggerAt).toISOString() : '',
                ]
                    .map(escapeCsvCell)
                    .join(',')),
            ];
            reply.header('Content-Type', 'text/csv; charset=utf-8');
            reply.header('Content-Disposition', `attachment; filename="deadlock-radar-pool-${stamp}.csv"`);
            return `\uFEFF${lines.join('\r\n')}`;
        }
        reply.header('Content-Type', 'application/json; charset=utf-8');
        reply.header('Content-Disposition', `attachment; filename="deadlock-radar-pool-${stamp}.json"`);
        return JSON.stringify({ exportedAt: new Date().toISOString(), count: items.length, items }, null, 2);
    });
    // ---- Analytics ----
    app.get('/api/analytics', async () => db.getAnalyticsSnapshot(producer.getRanksList()));
    // ---- Proxy & Steam Diagnostics ----
    app.post('/api/proxies/test', async (req) => {
        const text = req.body?.proxies ?? db.getSettings().httpProxies;
        const results = await proxyPool.testProxyList(text);
        const okCount = results.filter((r) => r.ok).length;
        eventBus.log(okCount > 0 ? 'success' : 'warn', 'proxy', `Проверка HTTP-прокси завершена: доступно ${okCount}/${results.length}`);
        return { results, okCount, total: results.length };
    });
    app.post('/api/steam/test', async (req) => {
        const key = (req.body?.apiKey ?? db.getSettings().steamApiKey).trim();
        if (!key)
            return { ok: false, error: 'Ключ Steam Web API не указан' };
        const result = await steamClient.verifyApiKey(key);
        eventBus.log(result.ok ? 'success' : 'error', 'steam', result.ok
            ? `Steam Web API ключ валиден (пробный профиль: ${result.sampleName})`
            : `Проверка Steam Web API не прошла: ${result.error}`);
        return result;
    });
    // ---- Serve Built Frontend in Production ----
    const distDirCandidates = [
        path.resolve(process.cwd(), 'dist'),
        path.resolve(__dirname, '../../dist'),
    ];
    const distDir = distDirCandidates.find((d) => fs.existsSync(path.join(d, 'index.html')));
    if (distDir) {
        await app.register(fastifyStatic, {
            root: distDir,
            prefix: '/',
            wildcard: false,
        });
        app.setNotFoundHandler((req, reply) => {
            if (req.url.startsWith('/api/')) {
                return reply.code(404).send({ error: 'API route not found' });
            }
            return reply.sendFile('index.html');
        });
    }
    // Lifecycle startup & shutdown hooks
    if (!options.skipAssetInit) {
        void producer.initAssets().then(() => {
            producer.applySettings(initialSettings);
            radar.applySettings(initialSettings);
            eventBus.broadcast('status', buildStatus());
        });
    }
    app.addHook('onClose', async () => {
        clearInterval(heartbeatTimer);
        producer.stop();
        radar.stop();
        await proxyPool.close();
        db.close();
    });
    return { app, db, producer, radar, proxyPool, valuationEngine, eventBus };
}
// Direct entry point
const isMainModule = process.argv[1] &&
    path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMainModule) {
    const port = Number(process.env.PORT ?? 3001);
    const host = process.env.HOST ?? '0.0.0.0';
    createServer({ port, host })
        .then(async ({ app, db }) => {
        await app.listen({ port, host });
        console.log(`[Deadlock Analytics] Backend listening on http://127.0.0.1:${port} (SQLite: ${db.driver}, WAL mode)`);
        const shutdown = async () => {
            await app.close();
            process.exit(0);
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
    })
        .catch((err) => {
        console.error('Failed to start server:', err);
        process.exit(1);
    });
}
