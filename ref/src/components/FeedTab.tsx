import React, { useMemo, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Filter,
  Radio,
  RefreshCw,
  Save,
  Shield,
  SlidersHorizontal,
  StickyNote,
  Terminal,
  Trash2,
  Users,
  Zap,
} from 'lucide-react';
import {
  ALL_MODES,
  ALL_REGIONS,
  type AllowedMatchMode,
  type AppSettings,
  type CheckLogEntry,
  type FeedCard,
  type RankTierInfo,
  type RegionKey,
  type RuntimeStatus,
} from '@shared/types';
import {
  formatMatchAge,
  formatModeLabel,
  formatSteamPresence,
  formatTimeClock,
  formatUsd,
} from '../api';

interface FeedTabProps {
  settings: AppSettings;
  status: RuntimeStatus;
  feed: FeedCard[];
  logs: CheckLogEntry[];
  ranks: RankTierInfo[];
  onPatchSettings: (patch: Partial<AppSettings>) => void;
  onPollStreamNow: () => Promise<void>;
  onPollRadarNow: () => Promise<void>;
  onSaveNote: (cardId: number, note: string) => Promise<void>;
  onClearFeed: () => Promise<void>;
  onClearLogs: () => Promise<void>;
}

const LOG_LEVEL_STYLE: Record<CheckLogEntry['level'], string> = {
  info: 'text-secondary-theme',
  success: 'text-[var(--success)]',
  warn: 'text-[var(--warn)]',
  error: 'text-[var(--danger)]',
};

const CATEGORY_LABELS: Record<CheckLogEntry['category'], string> = {
  stream: 'ПОТОК',
  radar: 'РАДАР',
  valuation: 'ОЦЕНКА',
  steam: 'STEAM',
  proxy: 'ПРОКСИ',
  system: 'СИСТЕМА',
};

function TogglePill({
  active,
  label,
  icon,
  onClick,
}: {
  active: boolean;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-2.5 rounded-full px-4 py-2 text-sm font-medium transition-all border ${
        active
          ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--text-primary)] shadow-sm'
          : 'glass-btn text-secondary-theme'
      }`}
    >
      <span className={active ? 'text-[var(--accent-strong)]' : 'text-muted-theme'}>{icon}</span>
      <span>{label}</span>
      <span
        className={`ml-1 inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
          active ? 'bg-[var(--accent)]' : 'bg-[var(--glass-border)]'
        }`}
      >
        <span
          className={`h-3 w-3 rounded-full bg-white transition-transform ${
            active ? 'translate-x-3' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  );
}

function FeedPlayerCard({
  card,
  onSaveNote,
}: {
  card: FeedCard;
  onSaveNote: (cardId: number, note: string) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [noteDraft, setNoteDraft] = useState(card.note ?? '');
  const [savingNote, setSavingNote] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);

  const presence = formatSteamPresence(card.personaState, card.gameId);
  const isRadar = card.source === 'online_radar';

  const teammates = useMemo(
    () => card.roster.filter((p) => p.team === card.team),
    [card.roster, card.team],
  );
  const enemies = useMemo(
    () => card.roster.filter((p) => p.team !== card.team),
    [card.roster, card.team],
  );

  const handleSave = async () => {
    setSavingNote(true);
    try {
      await onSaveNote(card.id, noteDraft);
      setSavedFlag(true);
      setTimeout(() => setSavedFlag(false), 1800);
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <article className="glass-card rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5">
      {/* Header Row: Avatar, Identity, Source Badge, Total USD */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative shrink-0">
            {card.avatarFull ? (
              <img
                src={card.avatarFull}
                alt={card.personaName}
                className="h-12 w-12 rounded-xl object-cover border border-[var(--glass-border)]"
              />
            ) : (
              <div className="h-12 w-12 rounded-xl glass-subtle flex items-center justify-center text-sm font-semibold text-secondary-theme">
                {card.personaName.slice(0, 2).toUpperCase()}
              </div>
            )}
            <span
              title={presence.label}
              className="absolute -bottom-1 -right-1 h-3.5 w-3.5 rounded-full border-2 border-[var(--bg-base)]"
              style={{ backgroundColor: presence.dotColor }}
            />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <a
                href={card.profileUrl || `https://steamcommunity.com/profiles/${card.steamId64}/`}
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-base text-primary-theme hover:text-[var(--accent-strong)] transition-colors truncate flex items-center gap-1.5"
              >
                <span className="truncate max-w-[200px] sm:max-w-[260px]">{card.personaName}</span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-70" />
              </a>

              {isRadar ? (
                <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium bg-[var(--accent-soft)] text-[var(--accent-strong)] border border-[var(--accent-border)]">
                  📡 Онлайн-радар
                  {card.radarEvent === 'exited_deadlock'
                    ? ' · Вышел'
                    : card.radarEvent === 'entered_deadlock'
                      ? ' · Вошёл'
                      : ''}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium glass-subtle text-secondary-theme">
                  <Zap className="h-3 w-3 text-[var(--accent-strong)]" />
                  Поток матчей
                </span>
              )}
            </div>

            <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-theme font-mono flex-wrap">
              <span>{card.steamId64}</span>
              <span>·</span>
              <span>{presence.label}</span>
              {card.locCountryCode && (
                <>
                  <span>·</span>
                  <span>{card.locCountryCode}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Total Inventory Highlight */}
        <div className="text-right shrink-0">
          <div className="text-xl font-bold tracking-tight text-[var(--success)] font-mono">
            {formatUsd(card.totalUsd)}
          </div>
          <div className="text-[11px] text-muted-theme">
            Инвентарь ({card.valuationProvider})
          </div>
        </div>
      </div>

      {/* Match & Performance Chips */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {/* Hero & K/D/A */}
        <div className="glass-subtle rounded-xl px-3 py-2 flex items-center gap-2.5">
          {card.heroIcon ? (
            <img
              src={card.heroIcon}
              alt={card.heroName}
              className="h-8 w-8 rounded-lg object-cover shrink-0 bg-black/20"
            />
          ) : (
            <div className="h-8 w-8 rounded-lg bg-[var(--accent-soft)] flex items-center justify-center text-xs font-semibold text-[var(--accent-strong)] shrink-0">
              {card.heroName.slice(0, 2)}
            </div>
          )}
          <div className="min-w-0">
            <div className="text-xs font-medium text-primary-theme truncate">{card.heroName}</div>
            <div className="text-xs font-mono text-secondary-theme">
              <span className="text-[var(--success)]">{card.kills}</span>/
              <span className="text-[var(--danger)]">{card.deaths}</span>/
              <span>{card.assists}</span>
            </div>
          </div>
        </div>

        {/* Rank */}
        <div className="glass-subtle rounded-xl px-3 py-2 flex items-center gap-2.5">
          {card.rankImage ? (
            <img
              src={card.rankImage}
              alt={card.rankName}
              className="h-7 w-7 object-contain shrink-0"
            />
          ) : (
            <Shield className="h-5 w-5 shrink-0" style={{ color: card.rankColor }} />
          )}
          <div className="min-w-0">
            <div className="text-xs font-semibold truncate" style={{ color: card.rankColor }}>
              {card.rankName}
            </div>
            <div className="text-[11px] text-muted-theme">
              {card.rankBadge > 0 ? `Badge ${card.rankBadge}` : 'Без ранга'}
            </div>
          </div>
        </div>

        {/* Mode & Region */}
        <div className="glass-subtle rounded-xl px-3 py-2 flex flex-col justify-center">
          <div className="text-xs font-medium text-primary-theme truncate">
            {formatModeLabel(card.matchMode)}
          </div>
          <div className="text-[11px] text-muted-theme truncate">
            Регион: {card.region}
          </div>
        </div>

        {/* Match Age */}
        <div className="glass-subtle rounded-xl px-3 py-2 flex flex-col justify-center">
          <div className="text-xs font-medium text-primary-theme flex items-center gap-1">
            <Clock className="h-3.5 w-3.5 text-[var(--accent-strong)] shrink-0" />
            <span>{formatMatchAge(card.matchEndTimeMs)}</span>
          </div>
          <div className="text-[11px] text-muted-theme font-mono truncate">
            #{card.matchId || '—'}
          </div>
        </div>
      </div>

      {/* Inventory Breakdown Row */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-lg px-2.5 py-1 glass-subtle font-mono">
          <span className="text-muted-theme mr-1.5">CS2</span>
          <span className={card.cs2Usd > 0 ? 'text-primary-theme font-semibold' : 'text-muted-theme'}>
            {formatUsd(card.cs2Usd)}
          </span>
        </span>
        <span className="rounded-lg px-2.5 py-1 glass-subtle font-mono">
          <span className="text-muted-theme mr-1.5">Dota 2</span>
          <span className={card.dotaUsd > 0 ? 'text-primary-theme font-semibold' : 'text-muted-theme'}>
            {formatUsd(card.dotaUsd)}
          </span>
        </span>
        <span className="rounded-lg px-2.5 py-1 glass-subtle font-mono">
          <span className="text-muted-theme mr-1.5">Rust</span>
          <span className={card.rustUsd > 0 ? 'text-primary-theme font-semibold' : 'text-muted-theme'}>
            {formatUsd(card.rustUsd)}
          </span>
        </span>

        {card.roster.length > 0 && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 glass-btn text-xs font-medium text-secondary-theme"
          >
            <Users className="h-3.5 w-3.5" />
            <span>Состав матча ({card.roster.length})</span>
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>

      {/* Expandable Match Roster (Teammates vs Enemies) */}
      {expanded && card.roster.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          {[
            { title: 'Тиммейты', list: teammates, accent: 'var(--success)' },
            { title: 'Соперники', list: enemies, accent: 'var(--danger)' },
          ].map((group) => (
            <div key={group.title} className="glass-subtle rounded-xl p-3">
              <div
                className="text-[11px] font-semibold uppercase tracking-wider mb-2"
                style={{ color: group.accent }}
              >
                {group.title} ({group.list.length})
              </div>
              <div className="flex flex-col gap-1.5">
                {group.list.map((p) => {
                  const isSelf = p.accountId === card.accountId;
                  return (
                    <div
                      key={p.accountId}
                      className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs ${
                        isSelf ? 'bg-[var(--accent-soft)] border border-[var(--accent-border)]' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {p.heroIcon ? (
                          <img
                            src={p.heroIcon}
                            alt={p.heroName}
                            className="h-5 w-5 rounded object-cover shrink-0"
                          />
                        ) : (
                          <span className="h-5 w-5 rounded bg-white/10 inline-flex items-center justify-center text-[10px]">
                            ?
                          </span>
                        )}
                        <a
                          href={`https://steamcommunity.com/profiles/${p.steamId64}/`}
                          target="_blank"
                          rel="noreferrer"
                          className="truncate text-primary-theme hover:text-[var(--accent-strong)]"
                        >
                          {p.personaName || `ID ${p.accountId}`}
                        </a>
                        {p.party != null && p.party > 0 && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-white/10 text-muted-theme">
                            P{p.party}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0 font-mono text-[11px]">
                        <span className="text-muted-theme hidden sm:inline">{p.heroName}</span>
                        <span className="text-secondary-theme">
                          {p.kills}/{p.deaths}/{p.assists}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Note Row */}
      <div className="flex items-center gap-2 pt-1 border-t border-[var(--divider)]">
        <StickyNote className="h-3.5 w-3.5 text-muted-theme shrink-0" />
        <input
          type="text"
          value={noteDraft}
          onChange={(e) => setNoteDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleSave();
          }}
          placeholder="Добавить заметку по игроку..."
          className="glass-input rounded-lg px-2.5 py-1 text-xs flex-1 min-w-0"
        />
        <button
          type="button"
          disabled={savingNote || noteDraft === (card.note ?? '')}
          onClick={() => void handleSave()}
          className="glass-btn rounded-lg px-2.5 py-1 text-xs flex items-center gap-1 shrink-0"
        >
          <Save className="h-3 w-3" />
          <span>{savedFlag ? 'Сохранено' : 'Сохранить'}</span>
        </button>
      </div>
    </article>
  );
}

export const FeedTab: React.FC<FeedTabProps> = ({
  settings,
  status,
  feed,
  logs,
  ranks,
  onPatchSettings,
  onPollStreamNow,
  onPollRadarNow,
  onSaveNote,
  onClearFeed,
  onClearLogs,
}) => {
  const [filtersExpanded, setFiltersExpanded] = useState(true);
  const [pollingNow, setPollingNow] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<'all' | 'match_stream' | 'online_radar'>('all');
  const [logCategoryFilter, setLogCategoryFilter] = useState<string>('all');

  const selectableRanks = useMemo(() => ranks.filter((r) => r.tier >= 1 && r.tier <= 11), [ranks]);

  const filteredFeed = useMemo(() => {
    if (sourceFilter === 'all') return feed;
    return feed.filter((c) => c.source === sourceFilter);
  }, [feed, sourceFilter]);

  const filteredLogs = useMemo(() => {
    if (logCategoryFilter === 'all') return logs;
    return logs.filter((l) => l.category === logCategoryFilter);
  }, [logs, logCategoryFilter]);

  const handleToggleMode = (mode: AllowedMatchMode) => {
    onPatchSettings({
      modes: { ...settings.modes, [mode]: !settings.modes[mode] },
    });
  };

  const handleToggleRegion = (region: RegionKey) => {
    onPatchSettings({
      regions: { ...settings.regions, [region]: !settings.regions[region] },
    });
  };

  const handleManualPoll = async () => {
    setPollingNow(true);
    try {
      await onPollStreamNow();
    } finally {
      setPollingNow(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Control & Filter Glass Bar */}
      <section className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col gap-4">
        {/* Top Control Row: Stream & Online Radar Toggles */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <TogglePill
              active={settings.matchStreamEnabled}
              label="Поток матчей"
              icon={<Activity className="h-4 w-4" />}
              onClick={() =>
                onPatchSettings({ matchStreamEnabled: !settings.matchStreamEnabled })
              }
            />
            <TogglePill
              active={settings.onlineRadarEnabled}
              label="Онлайн-радар"
              icon={<Radio className="h-4 w-4" />}
              onClick={() =>
                onPatchSettings({ onlineRadarEnabled: !settings.onlineRadarEnabled })
              }
            />

            <button
              type="button"
              disabled={pollingNow}
              onClick={() => void handleManualPoll()}
              className="glass-btn rounded-full px-3.5 py-2 text-xs font-medium flex items-center gap-1.5"
              title="Разово опросить /v1/matches/recently-fetched"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${pollingNow ? 'animate-spin' : ''}`} />
              <span>Опросить сейчас</span>
            </button>

            <button
              type="button"
              onClick={() => void onPollRadarNow()}
              className="glass-btn rounded-full px-3.5 py-2 text-xs font-medium flex items-center gap-1.5"
              title="Разово проверить онлайн игроков в radar_pool"
            >
              <Radio className="h-3.5 w-3.5" />
              <span>Скан радара</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {!status.steamApiConfigured && (
              <span className="rounded-full px-3 py-1 text-xs bg-[var(--warn-soft)] text-[var(--warn)]">
                Укажите Steam API ключ в Настройках
              </span>
            )}
            <button
              type="button"
              onClick={() => setFiltersExpanded((v) => !v)}
              className="glass-btn rounded-xl px-3 py-1.5 text-xs font-medium flex items-center gap-1.5"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Фильтры</span>
              {filtersExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Collapsible Filter Controls */}
        {filtersExpanded && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-3 border-t border-[var(--divider)]">
            {/* Modes & Regions */}
            <div className="lg:col-span-4 flex flex-col gap-3">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-theme mb-1.5">
                  Режимы игры
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ALL_MODES.map((mode) => {
                    const active = settings.modes[mode];
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => handleToggleMode(mode)}
                        className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-all border ${
                          active
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-primary-theme'
                            : 'glass-subtle text-muted-theme'
                        }`}
                      >
                        {formatModeLabel(mode)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-theme mb-1.5">
                  Регионы
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ALL_REGIONS.map((reg) => {
                    const active = settings.regions[reg];
                    return (
                      <button
                        key={reg}
                        type="button"
                        onClick={() => handleToggleRegion(reg)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-all border ${
                          active
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-primary-theme'
                            : 'glass-subtle text-muted-theme'
                        }`}
                      >
                        {reg}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Ranks & Freshness */}
            <div className="lg:col-span-4 flex flex-col gap-3">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-theme mb-1.5">
                  Диапазон рангов (Initiate — Eternus)
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={settings.minRankTier}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onPatchSettings({
                        minRankTier: val,
                        maxRankTier: Math.max(val, settings.maxRankTier),
                      });
                    }}
                    className="glass-input rounded-xl px-3 py-1.5 text-xs"
                  >
                    {selectableRanks.map((r) => (
                      <option key={r.tier} value={r.tier}>
                        От: {r.name} ({r.tier})
                      </option>
                    ))}
                  </select>
                  <select
                    value={settings.maxRankTier}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onPatchSettings({
                        maxRankTier: val,
                        minRankTier: Math.min(val, settings.minRankTier),
                      });
                    }}
                    className="glass-input rounded-xl px-3 py-1.5 text-xs"
                  >
                    {selectableRanks.map((r) => (
                      <option key={r.tier} value={r.tier}>
                        До: {r.name} ({r.tier})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-theme mb-1.5">
                  <span>Макс. возраст матча</span>
                  <span className="font-mono text-primary-theme">{settings.maxMatchAgeMinutes} мин</span>
                </div>
                <input
                  type="range"
                  min={3}
                  max={60}
                  step={1}
                  value={settings.maxMatchAgeMinutes}
                  onChange={(e) =>
                    onPatchSettings({ maxMatchAgeMinutes: Number(e.target.value) })
                  }
                  className="w-full accent-[var(--accent)]"
                />
                <div className="flex justify-between text-[10px] text-muted-theme mt-0.5">
                  <span>3 мин</span>
                  <span>10 мин</span>
                  <span>30 мин</span>
                  <span>60 мин</span>
                </div>
              </div>
            </div>

            {/* Inventory Thresholds */}
            <div className="lg:col-span-4 flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-theme">
                  Пороги инвентаря ($)
                </span>
                <div className="inline-flex rounded-lg p-0.5 glass-subtle text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      onPatchSettings({
                        thresholds: { ...settings.thresholds, mode: 'BY_GAME_OR' },
                      })
                    }
                    className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                      settings.thresholds.mode === 'BY_GAME_OR'
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'text-secondary-theme'
                    }`}
                  >
                    ПО ИГРАМ (ИЛИ)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onPatchSettings({
                        thresholds: { ...settings.thresholds, mode: 'TOTAL_USD' },
                      })
                    }
                    className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                      settings.thresholds.mode === 'TOTAL_USD'
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'text-secondary-theme'
                    }`}
                  >
                    ОБЩАЯ СУММА $
                  </button>
                </div>
              </div>

              {settings.thresholds.mode === 'TOTAL_USD' ? (
                <div className="glass-subtle rounded-xl p-3 flex items-center justify-between gap-3">
                  <span className="text-xs text-secondary-theme">Минимальная общая сумма</span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-muted-theme">$</span>
                    <input
                      type="number"
                      min={0}
                      step={5}
                      value={settings.thresholds.minTotalUsd}
                      onChange={(e) =>
                        onPatchSettings({
                          thresholds: {
                            ...settings.thresholds,
                            minTotalUsd: Math.max(0, Number(e.target.value) || 0),
                          },
                        })
                      }
                      className="glass-input rounded-lg px-2.5 py-1 text-xs font-mono w-24 text-right"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { key: 'cs2', label: 'CS2', enKey: 'cs2Enabled', valKey: 'cs2MinUsd' },
                      { key: 'dota', label: 'Dota 2', enKey: 'dotaEnabled', valKey: 'dotaMinUsd' },
                      { key: 'rust', label: 'Rust', enKey: 'rustEnabled', valKey: 'rustMinUsd' },
                    ] as const
                  ).map((g) => {
                    const enabled = settings.thresholds[g.enKey];
                    return (
                      <div key={g.key} className="glass-subtle rounded-xl p-2 flex flex-col gap-1.5">
                        <label className="flex items-center gap-1.5 text-xs font-medium cursor-pointer">
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={() =>
                              onPatchSettings({
                                thresholds: {
                                  ...settings.thresholds,
                                  [g.enKey]: !enabled,
                                },
                              })
                            }
                            className="accent-[var(--accent)] rounded"
                          />
                          <span className={enabled ? 'text-primary-theme' : 'text-muted-theme'}>
                            {g.label}
                          </span>
                        </label>
                        <div className="flex items-center gap-1">
                          <span className="text-[11px] text-muted-theme">$</span>
                          <input
                            type="number"
                            min={0}
                            step={5}
                            disabled={!enabled}
                            value={settings.thresholds[g.valKey]}
                            onChange={(e) =>
                              onPatchSettings({
                                thresholds: {
                                  ...settings.thresholds,
                                  [g.valKey]: Math.max(0, Number(e.target.value) || 0),
                                },
                              })
                            }
                            className="glass-input rounded-lg px-2 py-1 text-xs font-mono w-full text-right disabled:opacity-40"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Main Split: Cards Feed (Left) + Live Check Log (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Player Cards */}
        <div className="xl:col-span-8 flex flex-col gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-muted-theme" />
              <span className="text-sm font-semibold text-primary-theme">
                Найденные профили ({filteredFeed.length})
              </span>
              <div className="inline-flex rounded-xl p-0.5 glass-subtle text-xs ml-2">
                {(
                  [
                    { id: 'all', label: 'Все' },
                    { id: 'match_stream', label: 'Поток матчей' },
                    { id: 'online_radar', label: '📡 Радар' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSourceFilter(tab.id)}
                    className={`rounded-lg px-2.5 py-1 transition-colors ${
                      sourceFilter === tab.id
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)] font-medium'
                        : 'text-secondary-theme'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {feed.length > 0 && (
              <button
                type="button"
                onClick={() => void onClearFeed()}
                className="glass-btn rounded-lg px-2.5 py-1 text-xs text-muted-theme hover:text-[var(--danger)] flex items-center gap-1"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Очистить ленту</span>
              </button>
            )}
          </div>

          {filteredFeed.length === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center flex flex-col items-center gap-3">
              <div className="h-12 w-12 rounded-2xl bg-[var(--accent-soft)] flex items-center justify-center text-[var(--accent-strong)]">
                <Activity className="h-6 w-6" />
              </div>
              <div className="text-base font-semibold text-primary-theme">
                Лента пока пуста
              </div>
              <p className="text-sm text-secondary-theme max-w-md">
                Укажите Steam Web API ключ и токены Lolz API (или HTTP-прокси) во вкладке
                «Настройки», затем включите «Поток матчей» или «Онлайн-радар».
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5">
              {filteredFeed.map((card) => (
                <FeedPlayerCard key={card.id} card={card} onSaveNote={onSaveNote} />
              ))}
            </div>
          )}
        </div>

        {/* Right Sticky Column: Live Check Log */}
        <aside className="xl:col-span-4 glass-panel rounded-2xl p-4 flex flex-col gap-3 xl:sticky xl:top-20 max-h-[78vh]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-[var(--accent-strong)]" />
              <h2 className="text-sm font-semibold text-primary-theme">Лог проверок</h2>
              <span className="text-[11px] font-mono text-muted-theme">({filteredLogs.length})</span>
            </div>
            <button
              type="button"
              onClick={() => void onClearLogs()}
              className="glass-btn rounded-lg p-1.5 text-muted-theme hover:text-[var(--danger)]"
              title="Очистить лог"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Category Filter Chips */}
          <div className="flex flex-wrap gap-1">
            {(['all', 'stream', 'radar', 'valuation', 'steam', 'proxy'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setLogCategoryFilter(cat)}
                className={`rounded-lg px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  logCategoryFilter === cat
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)] border border-[var(--accent-border)]'
                    : 'glass-subtle text-muted-theme'
                }`}
              >
                {cat === 'all' ? 'Все' : CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-1.5 min-h-[260px]">
            {filteredLogs.length === 0 ? (
              <div className="text-xs text-muted-theme text-center py-8">
                События проверок появятся здесь в реальном времени через SSE
              </div>
            ) : (
              filteredLogs.map((entry) => (
                <div
                  key={entry.id}
                  className="glass-subtle rounded-xl px-2.5 py-2 text-xs leading-relaxed flex flex-col gap-0.5"
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-muted-theme">
                    <span className="uppercase tracking-wider">
                      {CATEGORY_LABELS[entry.category] ?? entry.category}
                    </span>
                    <span>{formatTimeClock(entry.timestamp)}</span>
                  </div>
                  <div className={LOG_LEVEL_STYLE[entry.level]}>{entry.message}</div>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
