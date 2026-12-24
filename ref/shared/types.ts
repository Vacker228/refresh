export const DEADLOCK_APP_ID = '1422450';
export const STEAM_ID64_BASE = 76561197960265728n;

export const VALUATION_APP_IDS = {
  cs2: 730,
  dota: 570,
  rust: 252490,
} as const;

export type AllowedMatchMode = 'Unranked' | 'Ranked' | 'StreetBrawl';

export type RegionKey = 'Europe' | 'CIS' | 'NA' | 'SA' | 'Asia' | 'Oceania';

export const ALL_REGIONS: RegionKey[] = ['Europe', 'CIS', 'NA', 'SA', 'Asia', 'Oceania'];

export const ALL_MODES: AllowedMatchMode[] = ['Unranked', 'Ranked', 'StreetBrawl'];

export type ThresholdMode = 'BY_GAME_OR' | 'TOTAL_USD';

export type FeedSource = 'match_stream' | 'online_radar';

export type OnlineRadarEventType = 'exited_deadlock' | 'entered_deadlock';

export type ThemeMode = 'dark' | 'light';

export interface RankTierInfo {
  tier: number;
  name: string;
  color: string;
  image?: string;
}

export const DEFAULT_RANKS: RankTierInfo[] = [
  { tier: 0, name: 'Obscurus', color: '#64748b' },
  { tier: 1, name: 'Initiate', color: '#9c6644' },
  { tier: 2, name: 'Seeker', color: '#b53d74' },
  { tier: 3, name: 'Acolyte', color: '#6b7fd7' },
  { tier: 4, name: 'Sentinel', color: '#719c47' },
  { tier: 5, name: 'Mystic', color: '#dda326' },
  { tier: 6, name: 'Ritualist', color: '#ee4f57' },
  { tier: 7, name: 'Emissary', color: '#b47feb' },
  { tier: 8, name: 'Oracle', color: '#c46d4e' },
  { tier: 9, name: 'Phantom', color: '#9ca3af' },
  { tier: 10, name: 'Ascendant', color: '#d4a853' },
  { tier: 11, name: 'Eternus', color: '#5ce9a9' },
];

export interface HeroAsset {
  id: number;
  name: string;
  className?: string;
  icon?: string;
}

export interface ThresholdConfig {
  mode: ThresholdMode;
  minTotalUsd: number;
  cs2Enabled: boolean;
  cs2MinUsd: number;
  dotaEnabled: boolean;
  dotaMinUsd: number;
  rustEnabled: boolean;
  rustMinUsd: number;
}

export interface AppSettings {
  steamApiKey: string;
  lolzApiTokens: string; // newline separated
  httpProxies: string; // newline separated
  matchStreamEnabled: boolean;
  activeMatchesPollingEnabled: boolean;
  onlineRadarEnabled: boolean;
  radarEnrichEnabled: boolean;
  pollIntervalSec: number; // 5-8s
  onlineRadarIntervalSec: number; // 45-60s
  maxMatchAgeMinutes: number; // 3-60, default 10
  modes: Record<AllowedMatchMode, boolean>;
  minRankTier: number; // 1 (Initiate) .. 11 (Eternus)
  maxRankTier: number; // 1 .. 11
  includeUnrankedBadge: boolean; // allow badge=0 when Unranked/StreetBrawl has no average_badge
  regions: Record<RegionKey, boolean>;
  includeUnknownRegion: boolean;
  thresholds: ThresholdConfig;
  valuedCacheHours: number; // 3-6h
  emptyPrivateCacheHours: number; // 18h
  theme: ThemeMode;
}

export const DEFAULT_SETTINGS: AppSettings = {
  steamApiKey: '',
  lolzApiTokens: '',
  httpProxies: '',
  matchStreamEnabled: false,
  activeMatchesPollingEnabled: false,
  onlineRadarEnabled: false,
  radarEnrichEnabled: false,
  pollIntervalSec: 6,
  onlineRadarIntervalSec: 50,
  maxMatchAgeMinutes: 10,
  modes: {
    Unranked: true,
    Ranked: true,
    StreetBrawl: true,
  },
  minRankTier: 1,
  maxRankTier: 11,
  includeUnrankedBadge: true,
  regions: {
    Europe: true,
    CIS: true,
    NA: true,
    SA: true,
    Asia: true,
    Oceania: true,
  },
  includeUnknownRegion: true,
  thresholds: {
    mode: 'BY_GAME_OR',
    minTotalUsd: 50,
    cs2Enabled: true,
    cs2MinUsd: 50,
    dotaEnabled: true,
    dotaMinUsd: 50,
    rustEnabled: true,
    rustMinUsd: 30,
  },
  valuedCacheHours: 4,
  emptyPrivateCacheHours: 18,
  theme: 'dark',
};

export interface RosterPlayer {
  accountId: number;
  steamId64: string;
  personaName?: string;
  avatar?: string;
  team: 0 | 1;
  heroId: number;
  heroName: string;
  heroIcon?: string;
  kills: number;
  deaths: number;
  assists: number;
  party?: number | null;
  netWorth?: number;
}

export interface InventoryValuation {
  steamId64: string;
  cs2Usd: number;
  dotaUsd: number;
  rustUsd: number;
  totalUsd: number;
  status: 'ok' | 'private' | 'empty' | 'error';
  provider: 'lolz' | 'steam_proxy' | 'cache' | 'none';
  checkedAt: number;
  error?: string;
}

export interface FeedCard {
  id: number;
  accountId: number;
  steamId64: string;
  personaName: string;
  avatarFull: string;
  profileUrl: string;
  personaState: number;
  gameId: string | null;
  locCountryCode: string | null;
  source: FeedSource;
  radarEvent?: OnlineRadarEventType | null;
  matchId: number;
  matchMode: AllowedMatchMode;
  matchEndTimeMs: number;
  matchDurationS: number;
  rankBadge: number;
  rankTier: number;
  rankName: string;
  rankColor: string;
  rankImage?: string;
  region: RegionKey | 'Unknown';
  heroId: number;
  heroName: string;
  heroIcon?: string;
  kills: number;
  deaths: number;
  assists: number;
  team: 0 | 1;
  winningTeam: 0 | 1 | null;
  cs2Usd: number;
  dotaUsd: number;
  rustUsd: number;
  totalUsd: number;
  valuationProvider: string;
  roster: RosterPlayer[];
  note: string;
  createdAt: number;
}

export interface RadarPoolRow {
  accountId: number;
  steamId64: string;
  personaName: string;
  avatarFull: string;
  rankTier: number;
  lastMode: string;
  region: string;
  totalUsd: number;
  cs2Usd: number;
  dotaUsd: number;
  rustUsd: number;
  lastMatchId: number | null;
  lastTeammatesJson: string;
  lastGameId: string | null;
  personaState: number;
  locCountryCode: string | null;
  passedThreshold: boolean;
  valuationStatus: string;
  inventoryCheckedAt: number | null;
  lastTriggerAt: number | null;
  source: string;
  updatedAt: number;
}

export interface RadarPoolStats {
  total: number;
  evaluated: number;
  unchecked: number;
  passedThreshold: number;
  privateOrEmpty: number;
  inDeadlockNow: number;
  onlineNow: number;
  triggeredLast24h: number;
}

export interface CheckLogEntry {
  id: number;
  timestamp: number;
  level: 'info' | 'success' | 'warn' | 'error';
  category: 'stream' | 'radar' | 'valuation' | 'steam' | 'proxy' | 'system';
  message: string;
  meta?: Record<string, unknown>;
}

export interface FunnelMetrics {
  matchesSeen: number;
  playersChecked: number;
  playersPassed: number;
}

export interface AnalyticsSnapshot {
  last24h: FunnelMetrics;
  allTime: FunnelMetrics;
  byMode24h: Record<AllowedMatchMode, FunnelMetrics>;
  byModeAllTime: Record<AllowedMatchMode, FunnelMetrics>;
  bySource24h: Record<FeedSource, { checked: number; passed: number; cards: number }>;
  bySourceAllTime: Record<FeedSource, { checked: number; passed: number; cards: number }>;
  rankDistribution: Array<{ tier: number; name: string; color: string; count: number; passed: number }>;
  poolStats: RadarPoolStats;
}

export interface ProxyEntry {
  raw: string;
  url: string;
  host: string;
  port: number;
  protocol: 'http' | 'https';
  username?: string;
  password?: string;
  display: string;
}

export interface ProxyTestResult {
  proxy: string;
  ok: boolean;
  latencyMs: number | null;
  statusCode?: number;
  exitIp?: string;
  error?: string;
}

export interface RuntimeStatus {
  matchStreamActive: boolean;
  onlineRadarActive: boolean;
  activeMatchesPolling: boolean;
  radarEnrichActive: boolean;
  dbDriver: 'node:sqlite' | 'better-sqlite3';
  heroesCached: number;
  ranksCached: number;
  proxyCount: number;
  lolzTokenCount: number;
  steamApiConfigured: boolean;
  lastStreamPollAt: number | null;
  lastRadarPollAt: number | null;
  retryAfterUntil: number | null;
  dedupCacheSize: number;
  valuationQueueDepth: number;
  sseClients: number;
}

export interface SseEventEnvelope {
  type:
    | 'connected'
    | 'feed_card'
    | 'feed_updated'
    | 'log'
    | 'status'
    | 'online_event'
    | 'pool_stats'
    | 'analytics';
  payload: unknown;
  ts: number;
}
