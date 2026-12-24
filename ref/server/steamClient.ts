import { fetch as undiciFetch } from 'undici';
import { STEAM_ID64_BASE, type RegionKey } from '../shared/types.js';
import type { HttpProxyPool } from './httpProxyPool.js';

const MAX_ACCOUNT_ID = 0xffffffffn;

export function accountIdToSteamId64(accountId: number | string | bigint): string {
  const num = typeof accountId === 'bigint' ? accountId : BigInt(String(accountId).trim());
  if (num <= 0n || num > MAX_ACCOUNT_ID) {
    throw new RangeError(`Invalid 32-bit Steam account_id: ${accountId}`);
  }
  return (num + STEAM_ID64_BASE).toString();
}

export function steamId64ToAccountId(steamId64: string | bigint): number {
  const num = typeof steamId64 === 'bigint' ? steamId64 : BigInt(String(steamId64).trim());
  if (num <= STEAM_ID64_BASE) {
    throw new RangeError(`Invalid 64-bit SteamID64: ${steamId64}`);
  }
  const acc = num - STEAM_ID64_BASE;
  if (acc <= 0n || acc > MAX_ACCOUNT_ID) {
    throw new RangeError(`SteamID64 out of valid 32-bit account range: ${steamId64}`);
  }
  return Number(acc);
}

export function parseSteamOrAccountIdentifiers(
  rawText: string,
): Array<{ accountId: number; steamId64: string }> {
  const tokens = rawText
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const seen = new Set<number>();
  const results: Array<{ accountId: number; steamId64: string }> = [];

  for (const token of tokens) {
    let candidate = token;
    const profileMatch = token.match(/steamcommunity\.com\/profiles\/(\d{17})/i);
    if (profileMatch) {
      candidate = profileMatch[1];
    }

    if (!/^\d+$/.test(candidate)) continue;

    try {
      const big = BigInt(candidate);
      let accountId: number;
      let steamId64: string;
      if (big > STEAM_ID64_BASE) {
        accountId = steamId64ToAccountId(big);
        steamId64 = big.toString();
      } else {
        accountId = Number(big);
        steamId64 = accountIdToSteamId64(big);
      }
      if (!seen.has(accountId)) {
        seen.add(accountId);
        results.push({ accountId, steamId64 });
      }
    } catch {
      // Ignore invalid IDs
    }
  }

  return results;
}

const CIS_COUNTRIES = new Set([
  'RU', 'UA', 'BY', 'KZ', 'UZ', 'KG', 'TJ', 'TM', 'AM', 'AZ', 'GE', 'MD',
]);

const EUROPE_COUNTRIES = new Set([
  'GB', 'IE', 'FR', 'DE', 'NL', 'BE', 'LU', 'CH', 'AT', 'IT', 'ES', 'PT',
  'PL', 'CZ', 'SK', 'HU', 'RO', 'BG', 'GR', 'HR', 'SI', 'RS', 'BA', 'ME',
  'MK', 'AL', 'SE', 'NO', 'FI', 'DK', 'IS', 'EE', 'LV', 'LT', 'TR', 'CY', 'MT',
]);

const NA_COUNTRIES = new Set(['US', 'CA', 'MX', 'PR', 'CR', 'PA', 'GT', 'DO', 'JM']);

const SA_COUNTRIES = new Set([
  'BR', 'AR', 'CL', 'PE', 'CO', 'VE', 'EC', 'UY', 'PY', 'BO', 'GY', 'SR',
]);

const ASIA_COUNTRIES = new Set([
  'CN', 'JP', 'KR', 'TW', 'HK', 'MO', 'SG', 'MY', 'TH', 'VN', 'PH', 'ID',
  'IN', 'PK', 'BD', 'LK', 'NP', 'MM', 'KH', 'LA', 'MN', 'IL', 'AE', 'SA', 'QA', 'KW',
]);

const OCEANIA_COUNTRIES = new Set(['AU', 'NZ', 'FJ', 'PG']);

export function countryCodeToRegion(code: string | null | undefined): RegionKey | 'Unknown' {
  if (!code) return 'Unknown';
  const upper = code.trim().toUpperCase();
  if (CIS_COUNTRIES.has(upper)) return 'CIS';
  if (EUROPE_COUNTRIES.has(upper)) return 'Europe';
  if (NA_COUNTRIES.has(upper)) return 'NA';
  if (SA_COUNTRIES.has(upper)) return 'SA';
  if (ASIA_COUNTRIES.has(upper)) return 'Asia';
  if (OCEANIA_COUNTRIES.has(upper)) return 'Oceania';
  return 'Unknown';
}

export interface SteamPlayerSummary {
  steamid: string;
  communityvisibilitystate: number;
  personaname: string;
  profileurl: string;
  avatarfull: string;
  personastate: number;
  gameid: string | null;
  loccountrycode: string | null;
}

export function isPublicSteamProfile(summary: Pick<SteamPlayerSummary, 'communityvisibilitystate'>): boolean {
  return summary.communityvisibilitystate === 3;
}

export class SteamWebApiClient {
  constructor(private proxyPool?: HttpProxyPool) {}

  async getPlayerSummaries(
    steamIds64: string[],
    apiKey: string,
    useProxy = false,
  ): Promise<Map<string, SteamPlayerSummary>> {
    const result = new Map<string, SteamPlayerSummary>();
    const cleanKey = apiKey.trim();
    if (!cleanKey || steamIds64.length === 0) return result;

    const uniqueIds = Array.from(new Set(steamIds64.filter((id) => /^\d{17}$/.test(id))));

    // Steam GetPlayerSummaries supports up to 100 steamids per request
    for (let i = 0; i < uniqueIds.length; i += 100) {
      const chunk = uniqueIds.slice(i, i + 100);
      const url = `https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v0002/?key=${encodeURIComponent(cleanKey)}&steamids=${chunk.join(',')}`;

      let response: Awaited<ReturnType<typeof undiciFetch>>;
      if (useProxy && this.proxyPool && this.proxyPool.size() > 0) {
        const res = await this.proxyPool.fetchWithProxy(url, { timeoutMs: 12_000 });
        response = res.response;
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12_000);
        try {
          response = await undiciFetch(url, { signal: controller.signal });
        } finally {
          clearTimeout(timer);
        }
      }

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        throw new Error(`Steam GetPlayerSummaries HTTP ${response.status}: ${bodyText.slice(0, 140)}`);
      }

      const data = (await response.json()) as {
        response?: { players?: Array<Record<string, unknown>> };
      };
      const players = data?.response?.players ?? [];
      for (const raw of players) {
        const steamid = typeof raw.steamid === 'string' ? raw.steamid : '';
        if (!steamid) continue;
        result.set(steamid, {
          steamid,
          communityvisibilitystate: Number(raw.communityvisibilitystate ?? 1),
          personaname: typeof raw.personaname === 'string' ? raw.personaname : `Player_${steamid.slice(-4)}`,
          profileurl:
            typeof raw.profileurl === 'string'
              ? raw.profileurl
              : `https://steamcommunity.com/profiles/${steamid}/`,
          avatarfull: typeof raw.avatarfull === 'string' ? raw.avatarfull : '',
          personastate: Number(raw.personastate ?? 0),
          gameid: raw.gameid != null && String(raw.gameid).trim() !== '' ? String(raw.gameid) : null,
          loccountrycode:
            typeof raw.loccountrycode === 'string' && raw.loccountrycode.trim() !== ''
              ? raw.loccountrycode.trim().toUpperCase()
              : null,
        });
      }
    }

    return result;
  }

  async verifyApiKey(apiKey: string): Promise<{ ok: boolean; sampleName?: string; error?: string }> {
    try {
      // Valve's Gabe Newell SteamID64 as well-known public smoke-check profile
      const map = await this.getPlayerSummaries(['76561197960287930'], apiKey, false);
      const sample = map.get('76561197960287930');
      if (!sample) {
        return { ok: false, error: 'Empty response from Steam API' };
      }
      return { ok: true, sampleName: sample.personaname };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
