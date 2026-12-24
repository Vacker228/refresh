export const DEADLOCK_APP_ID = '1422450';
export const STEAM_ID64_BASE = 76561197960265728n;
export const VALUATION_APP_IDS = {
    cs2: 730,
    dota: 570,
    rust: 252490,
};
export const ALL_REGIONS = ['Europe', 'CIS', 'NA', 'SA', 'Asia', 'Oceania'];
export const ALL_MODES = ['Unranked', 'Ranked', 'StreetBrawl'];
export const DEFAULT_RANKS = [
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
export const DEFAULT_SETTINGS = {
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
