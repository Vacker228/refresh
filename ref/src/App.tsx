import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Database,
  Moon,
  Radio,
  Settings as SettingsIcon,
  Sun,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  DEFAULT_RANKS,
  DEFAULT_SETTINGS,
  type AnalyticsSnapshot,
  type AppSettings,
  type CheckLogEntry,
  type FeedCard,
  type RadarPoolStats,
  type RankTierInfo,
  type RuntimeStatus,
  type SseEventEnvelope,
} from '@shared/types';
import { api } from './api';
import { AnalyticsTab } from './components/AnalyticsTab';
import { FeedTab } from './components/FeedTab';
import { HistoryTab } from './components/HistoryTab';
import { SettingsTab } from './components/SettingsTab';

type TabId = 'feed' | 'history' | 'analytics' | 'settings';

const EMPTY_POOL_STATS: RadarPoolStats = {
  total: 0,
  evaluated: 0,
  unchecked: 0,
  passedThreshold: 0,
  privateOrEmpty: 0,
  inDeadlockNow: 0,
  onlineNow: 0,
  triggeredLast24h: 0,
};

const EMPTY_ANALYTICS: AnalyticsSnapshot = {
  last24h: { matchesSeen: 0, playersChecked: 0, playersPassed: 0 },
  allTime: { matchesSeen: 0, playersChecked: 0, playersPassed: 0 },
  byMode24h: {
    Unranked: { matchesSeen: 0, playersChecked: 0, playersPassed: 0 },
    Ranked: { matchesSeen: 0, playersChecked: 0, playersPassed: 0 },
    StreetBrawl: { matchesSeen: 0, playersChecked: 0, playersPassed: 0 },
  },
  byModeAllTime: {
    Unranked: { matchesSeen: 0, playersChecked: 0, playersPassed: 0 },
    Ranked: { matchesSeen: 0, playersChecked: 0, playersPassed: 0 },
    StreetBrawl: { matchesSeen: 0, playersChecked: 0, playersPassed: 0 },
  },
  bySource24h: {
    match_stream: { checked: 0, passed: 0, cards: 0 },
    online_radar: { checked: 0, passed: 0, cards: 0 },
  },
  bySourceAllTime: {
    match_stream: { checked: 0, passed: 0, cards: 0 },
    online_radar: { checked: 0, passed: 0, cards: 0 },
  },
  rankDistribution: [],
  poolStats: EMPTY_POOL_STATS,
};

const EMPTY_STATUS: RuntimeStatus = {
  matchStreamActive: false,
  onlineRadarActive: false,
  activeMatchesPolling: false,
  radarEnrichActive: false,
  dbDriver: 'node:sqlite',
  heroesCached: 0,
  ranksCached: 0,
  proxyCount: 0,
  lolzTokenCount: 0,
  steamApiConfigured: false,
  lastStreamPollAt: null,
  lastRadarPollAt: null,
  retryAfterUntil: null,
  dedupCacheSize: 0,
  valuationQueueDepth: 0,
  sseClients: 0,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('feed');
  const [loading, setLoading] = useState(true);
  const [sseConnected, setSseConnected] = useState(false);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [status, setStatus] = useState<RuntimeStatus>(EMPTY_STATUS);
  const [feed, setFeed] = useState<FeedCard[]>([]);
  const [logs, setLogs] = useState<CheckLogEntry[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSnapshot>(EMPTY_ANALYTICS);
  const [ranks, setRanks] = useState<RankTierInfo[]>(DEFAULT_RANKS);
  const [toast, setToast] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const patchTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<Partial<AppSettings>>({});

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Apply theme attribute on <html>
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

  // Initial bootstrap load
  useEffect(() => {
    let mounted = true;
    api
      .bootstrap()
      .then((data) => {
        if (!mounted) return;
        setSettings(data.settings);
        setStatus(data.status);
        setFeed(data.feed);
        setLogs(data.logs);
        setAnalytics(data.analytics);
        if (data.ranks.length > 0) setRanks(data.ranks);
      })
      .catch((err) => {
        if (mounted) notify(`Ошибка загрузки: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [notify]);

  // SSE real-time subscription (/api/events)
  useEffect(() => {
    const source = new EventSource('/api/events');

    const parseEnvelope = <T,>(ev: MessageEvent): T | null => {
      try {
        const parsed = JSON.parse(ev.data) as SseEventEnvelope;
        return parsed.payload as T;
      } catch {
        return null;
      }
    };

    source.onopen = () => setSseConnected(true);
    source.onerror = () => setSseConnected(false);

    source.addEventListener('connected', () => setSseConnected(true));

    source.addEventListener('feed_card', (ev) => {
      const card = parseEnvelope<FeedCard>(ev as MessageEvent);
      if (!card) return;
      setFeed((prev) => [card, ...prev.filter((c) => c.id !== card.id)].slice(0, 200));
    });

    source.addEventListener('feed_updated', (ev) => {
      const card = parseEnvelope<FeedCard>(ev as MessageEvent);
      if (!card) return;
      setFeed((prev) => prev.map((c) => (c.id === card.id ? card : c)));
    });

    source.addEventListener('log', (ev) => {
      const entry = parseEnvelope<CheckLogEntry>(ev as MessageEvent);
      if (!entry) return;
      setLogs((prev) => [entry, ...prev.filter((l) => l.id !== entry.id)].slice(0, 250));
    });

    source.addEventListener('status', (ev) => {
      const next = parseEnvelope<RuntimeStatus>(ev as MessageEvent);
      if (next) setStatus(next);
    });

    source.addEventListener('pool_stats', (ev) => {
      const stats = parseEnvelope<RadarPoolStats>(ev as MessageEvent);
      if (stats) {
        setAnalytics((prev) => ({ ...prev, poolStats: stats }));
      }
    });

    source.addEventListener('analytics', (ev) => {
      const snap = parseEnvelope<AnalyticsSnapshot>(ev as MessageEvent);
      if (snap) setAnalytics(snap);
    });

    return () => {
      source.close();
    };
  }, []);

  // Immediate save (used by Settings tab & theme toggle)
  const saveSettingsNow = useCallback(async (patch: Partial<AppSettings>) => {
    setSettings((prev) => ({
      ...prev,
      ...patch,
      modes: patch.modes ? { ...prev.modes, ...patch.modes } : prev.modes,
      regions: patch.regions ? { ...prev.regions, ...patch.regions } : prev.regions,
      thresholds: patch.thresholds ? { ...prev.thresholds, ...patch.thresholds } : prev.thresholds,
    }));
    const res = await api.saveSettings(patch);
    setSettings(res.settings);
    setStatus(res.status);
  }, []);

  // Debounced filter patch (keeps sliders/toggles super responsive)
  const patchSettingsDebounced = useCallback(
    (patch: Partial<AppSettings>) => {
      setSettings((prev) => ({
        ...prev,
        ...patch,
        modes: patch.modes ? { ...prev.modes, ...patch.modes } : prev.modes,
        regions: patch.regions ? { ...prev.regions, ...patch.regions } : prev.regions,
        thresholds: patch.thresholds
          ? { ...prev.thresholds, ...patch.thresholds }
          : prev.thresholds,
      }));

      pendingPatchRef.current = {
        ...pendingPatchRef.current,
        ...patch,
        ...(patch.modes ? { modes: { ...(pendingPatchRef.current.modes ?? {}), ...patch.modes } as AppSettings['modes'] } : {}),
        ...(patch.regions ? { regions: { ...(pendingPatchRef.current.regions ?? {}), ...patch.regions } as AppSettings['regions'] } : {}),
        ...(patch.thresholds
          ? { thresholds: { ...(pendingPatchRef.current.thresholds ?? {}), ...patch.thresholds } as AppSettings['thresholds'] }
          : {}),
      };

      if (patchTimerRef.current) window.clearTimeout(patchTimerRef.current);
      patchTimerRef.current = window.setTimeout(async () => {
        const toSend = pendingPatchRef.current;
        pendingPatchRef.current = {};
        try {
          const res = await api.saveSettings(toSend);
          setSettings(res.settings);
          setStatus(res.status);
        } catch (err) {
          notify(`Ошибка сохранения фильтров: ${err instanceof Error ? err.message : String(err)}`);
        }
      }, 220);
    },
    [notify],
  );

  const handleToggleTheme = () => {
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark';
    void saveSettingsNow({ theme: nextTheme });
  };

  const handlePollStreamNow = async () => {
    try {
      const res = await api.pollStreamNow();
      notify(`Опрос выполнен: матчей ${res.matchesProcessed}, карточек +${res.cardsEmitted}`);
    } catch (err) {
      notify(`Ошибка опроса: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handlePollRadarNow = async () => {
    try {
      const res = await api.pollRadarNow();
      notify(`Онлайн-радар: проверено ${res.polled}, срабатываний ${res.triggers}`);
    } catch (err) {
      notify(`Ошибка радара: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveNote = async (cardId: number, note: string) => {
    const updated = await api.updateCardNote(cardId, note);
    setFeed((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  };

  const handleClearFeed = async () => {
    await api.clearFeed();
    setFeed([]);
    notify('Лента очищена');
  };

  const handleClearLogs = async () => {
    await api.clearLogs();
    setLogs([]);
  };

  const handleRefreshAnalytics = async () => {
    const snap = await api.getAnalytics();
    setAnalytics(snap);
  };

  const navTabs: Array<{ id: TabId; label: string; icon: React.ReactNode; badge?: number }> = [
    {
      id: 'feed',
      label: 'Лента Deadlock',
      icon: <Activity className="h-4 w-4" />,
      badge: feed.length > 0 ? feed.length : undefined,
    },
    {
      id: 'history',
      label: 'История / База',
      icon: <Database className="h-4 w-4" />,
      badge: analytics.poolStats.total > 0 ? analytics.poolStats.total : undefined,
    },
    {
      id: 'analytics',
      label: 'Аналитика',
      icon: <BarChart3 className="h-4 w-4" />,
    },
    {
      id: 'settings',
      label: 'Настройки',
      icon: <SettingsIcon className="h-4 w-4" />,
    },
  ];

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Sticky Liquid Glass Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--glass-border)] backdrop-blur-2xl bg-[var(--bg-base)]/75">
        <div className="max-w-[1480px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3 sm:gap-4">
          {/* Navigation Tabs */}
          <nav className="flex items-center gap-1 p-1 rounded-2xl glass-panel overflow-x-auto min-w-0">
            {navTabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 rounded-xl px-3 sm:px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-all ${
                    isActive
                      ? 'bg-[var(--accent)] text-[var(--accent-contrast)] shadow-sm'
                      : 'text-secondary-theme hover:text-primary-theme'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.badge != null && (
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-[10px] font-mono ${
                        isActive ? 'bg-white/20 text-white' : 'bg-[var(--pill-bg)] text-muted-theme'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right Live Status & Theme Switch */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden lg:flex items-center gap-2 rounded-full px-3 py-1.5 glass-subtle text-xs">
              <span
                className={`h-2 w-2 rounded-full ${
                  status.matchStreamActive ? 'bg-[var(--success)] animate-pulse' : 'bg-slate-500'
                }`}
              />
              <span className="text-secondary-theme">Поток</span>
              <span className="text-[var(--divider)]">|</span>
              <Radio
                className={`h-3.5 w-3.5 ${
                  status.onlineRadarActive ? 'text-[var(--accent-strong)] animate-pulse' : 'text-muted-theme'
                }`}
              />
              <span className="text-secondary-theme">Радар</span>
            </div>

            <div
              title={sseConnected ? 'SSE подключён' : 'SSE переподключение...'}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs border ${
                sseConnected
                  ? 'bg-[var(--success-soft)] border-[var(--success)]/30 text-[var(--success)]'
                  : 'bg-[var(--danger-soft)] border-[var(--danger)]/30 text-[var(--danger)]'
              }`}
            >
              {sseConnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline font-mono text-[11px]">SSE</span>
            </div>

            <button
              type="button"
              onClick={handleToggleTheme}
              title={
                settings.theme === 'dark'
                  ? 'Переключить на светлую бежево-зелёную тему'
                  : 'Переключить на тёмную тему Liquid Glass'
              }
              className="glass-btn rounded-xl p-2 text-primary-theme"
            >
              {settings.theme === 'dark' ? (
                <Sun className="h-4 w-4 text-amber-300" />
              ) : (
                <Moon className="h-4 w-4 text-emerald-800" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1480px] w-full mx-auto px-4 sm:px-6 py-5">
        {loading ? (
          <div className="glass-panel rounded-2xl p-12 text-center text-sm text-secondary-theme">
            Инициализация Refresher...
          </div>
        ) : activeTab === 'feed' ? (
          <FeedTab
            settings={settings}
            status={status}
            feed={feed}
            logs={logs}
            ranks={ranks}
            onPatchSettings={patchSettingsDebounced}
            onPollStreamNow={handlePollStreamNow}
            onPollRadarNow={handlePollRadarNow}
            onSaveNote={handleSaveNote}
            onClearFeed={handleClearFeed}
            onClearLogs={handleClearLogs}
          />
        ) : activeTab === 'history' ? (
          <HistoryTab
            ranks={ranks}
            poolStats={analytics.poolStats}
            onNotify={notify}
          />
        ) : activeTab === 'analytics' ? (
          <AnalyticsTab analytics={analytics} onRefresh={handleRefreshAnalytics} />
        ) : (
          <SettingsTab
            settings={settings}
            status={status}
            onSaveSettings={saveSettingsNow}
            onNotify={notify}
          />
        )}
      </main>

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 glass-panel rounded-2xl px-4 py-2.5 text-xs font-medium text-primary-theme border border-[var(--accent-border)] shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}
