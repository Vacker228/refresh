import { fetch as undiciFetch } from 'undici';
import {
  VALUATION_APP_IDS,
  type AppSettings,
  type InventoryValuation,
  type ThresholdConfig,
} from '../shared/types.js';
import type { AppDatabase } from './db.js';
import type { RealtimeEventBus } from './eventBus.js';
import type { HttpProxyPool } from './httpProxyPool.js';

export interface ThresholdEvaluationResult {
  passed: boolean;
  matchedGames: Array<'cs2' | 'dota' | 'rust'>;
  effectiveTotalUsd: number;
  reason: string;
}

export function evaluateInventoryThreshold(
  valuation: Pick<InventoryValuation, 'cs2Usd' | 'dotaUsd' | 'rustUsd' | 'totalUsd'>,
  cfg: ThresholdConfig,
): ThresholdEvaluationResult {
  const cs2 = Math.max(0, Number(valuation.cs2Usd) || 0);
  const dota = Math.max(0, Number(valuation.dotaUsd) || 0);
  const rust = Math.max(0, Number(valuation.rustUsd) || 0);

  if (cfg.mode === 'TOTAL_USD') {
    const anySelected = cfg.cs2Enabled || cfg.dotaEnabled || cfg.rustEnabled;
    const effectiveTotal = anySelected
      ? (cfg.cs2Enabled ? cs2 : 0) + (cfg.dotaEnabled ? dota : 0) + (cfg.rustEnabled ? rust : 0)
      : cs2 + dota + rust;

    const minTotal = Math.max(0, Number(cfg.minTotalUsd) || 0);
    const passed = effectiveTotal >= minTotal;
    const matchedGames: Array<'cs2' | 'dota' | 'rust'> = [];
    if (passed) {
      if (cs2 > 0 && (!anySelected || cfg.cs2Enabled)) matchedGames.push('cs2');
      if (dota > 0 && (!anySelected || cfg.dotaEnabled)) matchedGames.push('dota');
      if (rust > 0 && (!anySelected || cfg.rustEnabled)) matchedGames.push('rust');
    }
    return {
      passed,
      matchedGames,
      effectiveTotalUsd: roundUsd(effectiveTotal),
      reason: passed
        ? `Total $${roundUsd(effectiveTotal)} >= $${minTotal}`
        : `Total $${roundUsd(effectiveTotal)} < $${minTotal}`,
    };
  }

  // BY_GAME_OR mode: passes if ANY enabled game meets its threshold
  const matchedGames: Array<'cs2' | 'dota' | 'rust'> = [];
  let enabledCount = 0;

  if (cfg.cs2Enabled) {
    enabledCount++;
    if (cs2 >= Math.max(0, Number(cfg.cs2MinUsd) || 0)) matchedGames.push('cs2');
  }
  if (cfg.dotaEnabled) {
    enabledCount++;
    if (dota >= Math.max(0, Number(cfg.dotaMinUsd) || 0)) matchedGames.push('dota');
  }
  if (cfg.rustEnabled) {
    enabledCount++;
    if (rust >= Math.max(0, Number(cfg.rustMinUsd) || 0)) matchedGames.push('rust');
  }

  const effectiveTotal = cs2 + dota + rust;
  if (enabledCount === 0) {
    return {
      passed: false,
      matchedGames: [],
      effectiveTotalUsd: roundUsd(effectiveTotal),
      reason: 'No games enabled in BY_GAME_OR mode',
    };
  }

  const passed = matchedGames.length > 0;
  return {
    passed,
    matchedGames,
    effectiveTotalUsd: roundUsd(effectiveTotal),
    reason: passed
      ? `Matched game threshold: ${matchedGames.join(', ').toUpperCase()}`
      : `Below per-game thresholds (CS2 $${roundUsd(cs2)}, Dota $${roundUsd(dota)}, Rust $${roundUsd(rust)})`,
  };
}

export function parseLolzTokens(multilineText: string): string[] {
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const line of multilineText.split(/\r?\n/)) {
    const clean = line.trim().replace(/^Bearer\s+/i, '').trim();
    if (!clean || clean.startsWith('#')) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      tokens.push(clean);
    }
  }
  return tokens;
}

export function computeValuationCacheTtlMs(
  status: InventoryValuation['status'],
  settings: Pick<AppSettings, 'valuedCacheHours' | 'emptyPrivateCacheHours'>,
): number {
  if (status === 'private' || status === 'empty') {
    const hours = Math.min(48, Math.max(6, Number(settings.emptyPrivateCacheHours) || 18));
    return hours * 60 * 60 * 1000;
  }
  if (status === 'ok') {
    const hours = Math.min(6, Math.max(3, Number(settings.valuedCacheHours) || 4));
    return hours * 60 * 60 * 1000;
  }
  // Short retry cache for transient errors
  return 5 * 60 * 1000;
}

export function roundUsd(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

interface LolzTokenSlot {
  token: string;
  label: string;
  nextAllowedAt: number;
  spacingMs: number;
  consecutive429: number;
}

const PRICE_FEED_URLS: Record<number, string> = {
  [VALUATION_APP_IDS.cs2]: 'https://market.csgo.com/api/v2/prices/USD.json',
  [VALUATION_APP_IDS.dota]: 'https://market.dota2.net/api/v2/prices/USD.json',
  [VALUATION_APP_IDS.rust]: 'https://rust.tm/api/v2/prices/USD.json',
};

const PRICE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryHeaderSeconds(val: string | null): number | null {
  if (!val) return null;
  const trimmed = val.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const ts = Date.parse(trimmed);
  if (!Number.isNaN(ts)) {
    return Math.max(1, Math.ceil((ts - Date.now()) / 1000));
  }
  return null;
}

export class ValuationEngine {
  private tokenSlots: LolzTokenSlot[] = [];
  private tokenCursor = 0;
  private priceMaps = new Map<number, { fetchedAt: number; prices: Record<string, number> }>();
  private inFlight = new Map<string, Promise<InventoryValuation>>();
  private activeQueueCount = 0;

  constructor(
    private db: AppDatabase,
    private proxyPool: HttpProxyPool,
    private eventBus: RealtimeEventBus,
  ) {}

  syncTokens(multilineTokens: string): number {
    const parsed = parseLolzTokens(multilineTokens);
    const oldMap = new Map(this.tokenSlots.map((s) => [s.token, s]));
    this.tokenSlots = parsed.map((token, i) => {
      const existing = oldMap.get(token);
      if (existing) return existing;
      return {
        token,
        label: `token#${i + 1}`,
        nextAllowedAt: 0,
        spacingMs: 2200, // adaptive per-token spacing (~2.2s base)
        consecutive429: 0,
      };
    });
    this.tokenCursor = 0;
    return this.tokenSlots.length;
  }

  getTokenCount(): number {
    return this.tokenSlots.length;
  }

  getQueueDepth(): number {
    return this.activeQueueCount;
  }

  async evaluateProfile(
    steamId64: string,
    settings: AppSettings,
    options: { forceRefresh?: boolean } = {},
  ): Promise<InventoryValuation> {
    if (!options.forceRefresh) {
      const cached = this.db.getCachedValuation(steamId64);
      if (cached) return cached;
    }

    const existing = this.inFlight.get(steamId64);
    if (existing) return existing;

    this.activeQueueCount++;
    const promise = this.evaluateInternal(steamId64, settings).finally(() => {
      this.inFlight.delete(steamId64);
      this.activeQueueCount = Math.max(0, this.activeQueueCount - 1);
    });
    this.inFlight.set(steamId64, promise);
    return promise;
  }

  private async evaluateInternal(
    steamId64: string,
    settings: AppSettings,
  ): Promise<InventoryValuation> {
    const gamesToCheck = this.getEnabledGames(settings.thresholds);
    let cs2Usd = 0;
    let dotaUsd = 0;
    let rustUsd = 0;
    let sawPrivate = false;
    let sawSuccess = false;
    let usedProvider: InventoryValuation['provider'] = 'none';
    let lastError: string | undefined;

    for (const game of gamesToCheck) {
      const appId = VALUATION_APP_IDS[game];
      const res = await this.evaluateSingleGame(steamId64, appId);

      if (res.status === 'private') {
        sawPrivate = true;
        usedProvider = res.provider;
        break; // Steam inventory privacy covers all apps
      }

      if (res.status === 'ok' || res.status === 'empty') {
        sawSuccess = true;
        usedProvider = res.provider;
        if (game === 'cs2') cs2Usd = res.usd;
        if (game === 'dota') dotaUsd = res.usd;
        if (game === 'rust') rustUsd = res.usd;
      } else {
        lastError = res.error;
      }
    }

    const totalUsd = roundUsd(cs2Usd + dotaUsd + rustUsd);
    let status: InventoryValuation['status'];
    if (sawPrivate) {
      status = 'private';
    } else if (!sawSuccess && lastError) {
      status = 'error';
    } else if (totalUsd <= 0) {
      status = 'empty';
    } else {
      status = 'ok';
    }

    const valuation: InventoryValuation = {
      steamId64,
      cs2Usd: roundUsd(cs2Usd),
      dotaUsd: roundUsd(dotaUsd),
      rustUsd: roundUsd(rustUsd),
      totalUsd,
      status,
      provider: usedProvider,
      checkedAt: Date.now(),
      error: lastError,
    };

    // Persist cache (18h private/empty, 3-6h valued; do not long-cache hard errors)
    if (status !== 'error') {
      const ttlMs = computeValuationCacheTtlMs(status, settings);
      this.db.setCachedValuation(valuation, ttlMs);
    }

    return valuation;
  }

  private getEnabledGames(cfg: ThresholdConfig): Array<'cs2' | 'dota' | 'rust'> {
    const games: Array<'cs2' | 'dota' | 'rust'> = [];
    if (cfg.cs2Enabled) games.push('cs2');
    if (cfg.dotaEnabled) games.push('dota');
    if (cfg.rustEnabled) games.push('rust');
    return games.length > 0 ? games : ['cs2', 'dota', 'rust'];
  }

  private async evaluateSingleGame(
    steamId64: string,
    appId: number,
  ): Promise<{
    usd: number;
    status: 'ok' | 'private' | 'empty' | 'error';
    provider: InventoryValuation['provider'];
    error?: string;
  }> {
    // Primary: Lolz Market Steam-Value API if tokens are configured
    if (this.tokenSlots.length > 0) {
      const lolzRes = await this.fetchViaLolz(steamId64, appId);
      if (lolzRes.status !== 'error') {
        return { ...lolzRes, provider: 'lolz' };
      }
      this.eventBus.log(
        'warn',
        'valuation',
        `Lolz API ошибка для ${steamId64} (app ${appId}): ${lolzRes.error} — пробуем Steam фолбэк`,
      );
    }

    // Fallback: Direct public Steam Inventory via proxy pool + market prices
    const steamRes = await this.fetchViaSteamInventory(steamId64, appId);
    return { ...steamRes, provider: 'steam_proxy' };
  }

  private async acquireLolzSlot(): Promise<LolzTokenSlot | null> {
    if (this.tokenSlots.length === 0) return null;
    const now = Date.now();

    // Pick slot with earliest nextAllowedAt starting from round-robin cursor
    let best = this.tokenSlots[this.tokenCursor % this.tokenSlots.length];
    let bestIdx = this.tokenCursor % this.tokenSlots.length;
    for (let i = 0; i < this.tokenSlots.length; i++) {
      const idx = (this.tokenCursor + i) % this.tokenSlots.length;
      const slot = this.tokenSlots[idx];
      if (slot.nextAllowedAt <= now) {
        best = slot;
        bestIdx = idx;
        break;
      }
      if (slot.nextAllowedAt < best.nextAllowedAt) {
        best = slot;
        bestIdx = idx;
      }
    }

    this.tokenCursor = (bestIdx + 1) % this.tokenSlots.length;
    const waitMs = Math.max(0, best.nextAllowedAt - Date.now());
    // Reserve the slot immediately so concurrent callers stagger cleanly
    best.nextAllowedAt = Math.max(Date.now(), best.nextAllowedAt) + best.spacingMs;
    if (waitMs > 0) {
      await sleep(Math.min(waitMs, 15_000));
    }
    return best;
  }

  private async fetchViaLolz(
    steamId64: string,
    appId: number,
  ): Promise<{ usd: number; status: 'ok' | 'private' | 'empty' | 'error'; error?: string }> {
    const slot = await this.acquireLolzSlot();
    if (!slot) {
      return { usd: 0, status: 'error', error: 'No Lolz tokens configured' };
    }

    const url = `https://prod-api.lzt.market/steam-value?link=${encodeURIComponent(steamId64)}&app_id=${appId}&currency=usd`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${slot.token}`,
      Accept: 'application/json',
      'User-Agent': 'DeadlockAnalytics/1.0',
    };

    try {
      let response: Awaited<ReturnType<typeof undiciFetch>>;
      if (this.proxyPool.size() > 0) {
        response = (await this.proxyPool.fetchWithProxy(url, { headers, timeoutMs: 14_000 })).response;
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 14_000);
        try {
          response = await undiciFetch(url, { headers, signal: controller.signal });
        } finally {
          clearTimeout(timer);
        }
      }

      if (response.status === 429 || response.status === 504) {
        slot.consecutive429 += 1;
        const retrySec = parseRetryHeaderSeconds(response.headers.get('retry-after')) ?? 10;
        slot.spacingMs = Math.min(12_000, Math.round(slot.spacingMs * 1.4));
        slot.nextAllowedAt = Date.now() + retrySec * 1000;
        return { usd: 0, status: 'error', error: `Lolz HTTP ${response.status} (retry ${retrySec}s)` };
      }

      const rawText = await response.text();
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        return { usd: 0, status: 'error', error: `Lolz invalid JSON (HTTP ${response.status})` };
      }

      // Check error payload for private/closed inventory messages
      const errorsField = payload.errors ?? payload.error ?? payload.message;
      const errStr = Array.isArray(errorsField)
        ? errorsField.join('; ')
        : typeof errorsField === 'string'
          ? errorsField
          : '';
      if (/private|hidden|closed|приват|скрыт/i.test(errStr)) {
        slot.consecutive429 = 0;
        return { usd: 0, status: 'private' };
      }

      if (!response.ok) {
        return { usd: 0, status: 'error', error: errStr || `Lolz HTTP ${response.status}` };
      }

      // Adaptive recovery on success
      slot.consecutive429 = 0;
      slot.spacingMs = Math.max(1800, Math.round(slot.spacingMs * 0.9));

      const dataObj = (payload.data && typeof payload.data === 'object'
        ? payload.data
        : payload) as Record<string, unknown>;

      // Defensive parsing of Lolz Market Steam-Value response fields
      const directVal =
        dataObj.totalValue ??
        dataObj.total_value ??
        dataObj.value ??
        payload.totalValue ??
        payload.total_value;

      if (directVal != null && Number.isFinite(Number(directVal))) {
        const usd = roundUsd(Number(directVal));
        return { usd, status: usd > 0 ? 'ok' : 'empty' };
      }

      // Fallback: sum item values if array is returned
      const items = (dataObj.items ?? payload.items) as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(items)) {
        let sum = 0;
        for (const item of items) {
          const price = Number(item.price ?? item.value ?? 0);
          const count = Number(item.count ?? item.amount ?? 1);
          if (Number.isFinite(price) && price > 0) {
            sum += price * (Number.isFinite(count) && count > 0 ? count : 1);
          }
        }
        const usd = roundUsd(sum);
        return { usd, status: usd > 0 ? 'ok' : 'empty' };
      }

      return { usd: 0, status: 'empty' };
    } catch (err) {
      return {
        usd: 0,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async fetchViaSteamInventory(
    steamId64: string,
    appId: number,
  ): Promise<{ usd: number; status: 'ok' | 'private' | 'empty' | 'error'; error?: string }> {
    const url = `https://steamcommunity.com/inventory/${steamId64}/${appId}/2?l=english&count=2000`;
    const headers = {
      Accept: 'application/json,text/plain,*/*',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };

    try {
      const { response } = await this.proxyPool.fetchWithProxy(url, {
        headers,
        timeoutMs: 14_000,
      });

      if (response.status === 403) {
        return { usd: 0, status: 'private' };
      }
      if (response.status === 404) {
        return { usd: 0, status: 'empty' };
      }
      if (response.status === 429) {
        return { usd: 0, status: 'error', error: 'Steam Inventory HTTP 429 rate-limited' };
      }
      if (!response.ok) {
        return { usd: 0, status: 'error', error: `Steam Inventory HTTP ${response.status}` };
      }

      const body = (await response.json()) as {
        success?: number | boolean;
        total_inventory_count?: number;
        assets?: Array<{ classid: string; instanceid?: string; amount?: string }>;
        descriptions?: Array<{
          classid: string;
          instanceid?: string;
          market_hash_name?: string;
          marketable?: number;
        }>;
      };

      if (!body || body.total_inventory_count === 0 || !Array.isArray(body.assets) || body.assets.length === 0) {
        return { usd: 0, status: 'empty' };
      }

      const prices = await this.getMarketPrices(appId);
      const descMap = new Map<string, { marketHashName: string; marketable: boolean }>();

      for (const desc of body.descriptions ?? []) {
        const key = `${desc.classid}_${desc.instanceid ?? '0'}`;
        if (desc.market_hash_name) {
          descMap.set(key, {
            marketHashName: desc.market_hash_name,
            marketable: desc.marketable !== 0,
          });
        }
      }

      let total = 0;
      for (const asset of body.assets) {
        const key = `${asset.classid}_${asset.instanceid ?? '0'}`;
        const desc = descMap.get(key) ?? descMap.get(`${asset.classid}_0`);
        if (!desc || !desc.marketable) continue;
        const unitPrice = prices[desc.marketHashName];
        if (!unitPrice || unitPrice <= 0) continue;
        const qty = Math.max(1, Number(asset.amount ?? 1) || 1);
        total += unitPrice * qty;
      }

      const usd = roundUsd(total);
      return { usd, status: usd > 0 ? 'ok' : 'empty' };
    } catch (err) {
      return {
        usd: 0,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getMarketPrices(appId: number): Promise<Record<string, number>> {
    const inMem = this.priceMaps.get(appId);
    if (inMem && Date.now() - inMem.fetchedAt < PRICE_CACHE_TTL_MS) {
      return inMem.prices;
    }

    const fromDb = this.db.getPriceCache(appId, PRICE_CACHE_TTL_MS);
    if (fromDb) {
      this.priceMaps.set(appId, { fetchedAt: Date.now(), prices: fromDb });
      return fromDb;
    }

    const url = PRICE_FEED_URLS[appId];
    if (!url) return {};

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      let response: Awaited<ReturnType<typeof undiciFetch>>;
      try {
        response = await undiciFetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json', 'User-Agent': 'DeadlockAnalytics/1.0' },
        });
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        throw new Error(`Price feed HTTP ${response.status}`);
      }

      const json = (await response.json()) as {
        items?: Array<{ market_hash_name?: string; price?: string | number }> | Record<string, { price?: string | number }>;
      };

      const prices: Record<string, number> = {};
      if (Array.isArray(json.items)) {
        for (const item of json.items) {
          if (!item?.market_hash_name) continue;
          const p = Number(item.price);
          if (Number.isFinite(p) && p > 0) prices[item.market_hash_name] = p;
        }
      } else if (json.items && typeof json.items === 'object') {
        for (const [name, entry] of Object.entries(json.items)) {
          const p = Number(entry?.price);
          if (Number.isFinite(p) && p > 0) prices[name] = p;
        }
      }

      this.priceMaps.set(appId, { fetchedAt: Date.now(), prices });
      if (Object.keys(prices).length > 0) {
        this.db.setPriceCache(appId, prices);
        this.eventBus.log(
          'info',
          'valuation',
          `Обновлён кэш цен для app ${appId}: ${Object.keys(prices).length} предметов`,
        );
      }
      return prices;
    } catch (err) {
      this.eventBus.log(
        'warn',
        'valuation',
        `Не удалось загрузить цены для app ${appId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return inMem?.prices ?? {};
    }
  }
}
