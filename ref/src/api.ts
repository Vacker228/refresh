import type {
  AnalyticsSnapshot,
  AppSettings,
  CheckLogEntry,
  FeedCard,
  HeroAsset,
  ProxyTestResult,
  RadarPoolRow,
  RadarPoolStats,
  RankTierInfo,
  RuntimeStatus,
} from '@shared/types';

export interface BootstrapPayload {
  settings: AppSettings;
  status: RuntimeStatus;
  feed: FeedCard[];
  logs: CheckLogEntry[];
  analytics: AnalyticsSnapshot;
  heroes: HeroAsset[];
  ranks: RankTierInfo[];
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export const api = {
  bootstrap: () => apiJson<BootstrapPayload>('/api/bootstrap'),
  saveSettings: (patch: Partial<AppSettings>) =>
    apiJson<{ settings: AppSettings; status: RuntimeStatus }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  pollStreamNow: () =>
    apiJson<{ matchesProcessed: number; cardsEmitted: number }>('/api/stream/poll-now', {
      method: 'POST',
    }),
  pollRadarNow: () =>
    apiJson<{ polled: number; triggers: number }>('/api/radar/poll-now', {
      method: 'POST',
    }),
  updateCardNote: (id: number, note: string) =>
    apiJson<FeedCard>(`/api/feed/${id}/note`, {
      method: 'PATCH',
      body: JSON.stringify({ note }),
    }),
  clearFeed: () => apiJson<{ ok: boolean }>('/api/feed', { method: 'DELETE' }),
  clearLogs: () => apiJson<{ ok: boolean }>('/api/logs', { method: 'DELETE' }),
  queryRadarPool: (params: {
    search?: string;
    rankTier?: number | null;
    mode?: string;
    region?: string;
    minUsd?: number | null;
    passedOnly?: boolean;
    limit?: number;
    offset?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params.search) sp.set('search', params.search);
    if (params.rankTier && params.rankTier > 0) sp.set('rankTier', String(params.rankTier));
    if (params.mode && params.mode !== 'ALL') sp.set('mode', params.mode);
    if (params.region && params.region !== 'ALL') sp.set('region', params.region);
    if (params.minUsd && params.minUsd > 0) sp.set('minUsd', String(params.minUsd));
    if (params.passedOnly) sp.set('passedOnly', 'true');
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.offset) sp.set('offset', String(params.offset));
    return apiJson<{ items: RadarPoolRow[]; total: number; stats: RadarPoolStats }>(
      `/api/radar/pool?${sp.toString()}`,
    );
  },
  importRadarIds: (text: string, enrich: boolean) =>
    apiJson<{
      imported: number;
      resolvedSteam: number;
      enrichedMates: number;
      stats: RadarPoolStats;
    }>('/api/radar/import', {
      method: 'POST',
      body: JSON.stringify({ text, enrich }),
    }),
  evaluateRadarNow: (payload: { steamId64?: string; accountId?: number; maxProfiles?: number } = {}) =>
    apiJson<{ evaluated: number; stats?: RadarPoolStats }>('/api/radar/evaluate-now', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getAnalytics: () => apiJson<AnalyticsSnapshot>('/api/analytics'),
  testProxies: (proxies: string) =>
    apiJson<{ results: ProxyTestResult[]; okCount: number; total: number }>('/api/proxies/test', {
      method: 'POST',
      body: JSON.stringify({ proxies }),
    }),
  testSteamKey: (apiKey: string) =>
    apiJson<{ ok: boolean; sampleName?: string; error?: string }>('/api/steam/test', {
      method: 'POST',
      body: JSON.stringify({ apiKey }),
    }),
};

export function formatUsd(amount: number): string {
  const n = Number(amount) || 0;
  if (n >= 1000) {
    return `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  }
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: n > 0 && n < 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

export function formatMatchAge(endTimeMs: number, nowMs = Date.now()): string {
  if (!endTimeMs) return '—';
  const diffMin = Math.max(0, Math.round((nowMs - endTimeMs) / 60_000));
  if (diffMin < 1) return 'только что';
  if (diffMin < 60) return `${diffMin} мин назад`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return `${hrs} ч назад`;
  return `${Math.floor(hrs / 24)} д назад`;
}

export function formatTimeClock(ts: number): string {
  return new Date(ts).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatSteamPresence(personaState: number, gameId: string | null): {
  label: string;
  dotColor: string;
} {
  if (gameId === '1422450') {
    return { label: 'В Deadlock', dotColor: '#34d399' };
  }
  if (gameId) {
    return { label: `В игре #${gameId}`, dotColor: '#60a5fa' };
  }
  if (personaState === 1) return { label: 'Онлайн', dotColor: '#3b82f6' };
  if (personaState === 3 || personaState === 4) return { label: 'Отошёл', dotColor: '#fbbf24' };
  if (personaState === 2) return { label: 'Занят', dotColor: '#f87171' };
  return { label: 'Оффлайн', dotColor: '#64748b' };
}

export function formatModeLabel(mode: string): string {
  if (mode === 'StreetBrawl') return 'Street Brawl 4×4';
  if (mode === 'Ranked') return 'Ranked 6×6';
  if (mode === 'Unranked') return 'Unranked 6×6';
  return mode;
}
