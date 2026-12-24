import React, { useState } from 'react';
import { BarChart3, Layers, Radio, RefreshCw, TrendingUp, Zap } from 'lucide-react';
import {
  ALL_MODES,
  type AllowedMatchMode,
  type AnalyticsSnapshot,
  type FunnelMetrics,
} from '@shared/types';
import { formatModeLabel } from '../api';

interface AnalyticsTabProps {
  analytics: AnalyticsSnapshot;
  onRefresh: () => Promise<void>;
}

function pct(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.min(100, Math.round((part / whole) * 1000) / 10);
}

function FunnelCard({ title, subtitle, metrics }: { title: string; subtitle: string; metrics: FunnelMetrics }) {
  const checkedRate = pct(metrics.playersChecked, Math.max(1, metrics.matchesSeen * 10));
  const passRate = pct(metrics.playersPassed, metrics.playersChecked);

  const stages = [
    {
      label: 'Матчей обработано',
      value: metrics.matchesSeen,
      barPct: metrics.matchesSeen > 0 ? 100 : 0,
      color: 'var(--accent)',
      note: '100% вход',
    },
    {
      label: 'Профилей проверено',
      value: metrics.playersChecked,
      barPct: metrics.playersChecked > 0 ? Math.max(12, checkedRate) : 0,
      color: 'var(--accent-strong)',
      note: metrics.matchesSeen > 0 ? `~${(metrics.playersChecked / metrics.matchesSeen).toFixed(1)} / матч` : '—',
    },
    {
      label: 'Прошли порог $',
      value: metrics.playersPassed,
      barPct: metrics.playersPassed > 0 ? Math.max(8, passRate) : 0,
      color: 'var(--success)',
      note: `${passRate}% от проверенных`,
    },
  ];

  return (
    <div className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-primary-theme">{title}</h3>
          <p className="text-xs text-muted-theme mt-0.5">{subtitle}</p>
        </div>
        <span className="rounded-full px-2.5 py-1 text-xs font-mono bg-[var(--success-soft)] text-[var(--success)]">
          CR {passRate}%
        </span>
      </div>

      {/* Horizontal Funnel Summary */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="glass-subtle rounded-xl py-2.5 px-2">
          <div className="text-xl font-bold font-mono text-primary-theme">
            {metrics.matchesSeen.toLocaleString('ru-RU')}
          </div>
          <div className="text-[11px] text-muted-theme mt-0.5">Матчей</div>
        </div>
        <div className="glass-subtle rounded-xl py-2.5 px-2">
          <div className="text-xl font-bold font-mono text-[var(--accent-strong)]">
            {metrics.playersChecked.toLocaleString('ru-RU')}
          </div>
          <div className="text-[11px] text-muted-theme mt-0.5">Проверено</div>
        </div>
        <div className="glass-subtle rounded-xl py-2.5 px-2">
          <div className="text-xl font-bold font-mono text-[var(--success)]">
            {metrics.playersPassed.toLocaleString('ru-RU')}
          </div>
          <div className="text-[11px] text-muted-theme mt-0.5">Прошли $</div>
        </div>
      </div>

      {/* Funnel Bars */}
      <div className="flex flex-col gap-2.5">
        {stages.map((st) => (
          <div key={st.label} className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-secondary-theme">{st.label}</span>
              <span className="font-mono text-muted-theme">{st.note}</span>
            </div>
            <div className="h-2 rounded-full bg-[var(--glass-bg-subtle)] overflow-hidden border border-[var(--divider)]">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{ width: `${st.barPct}%`, backgroundColor: st.color }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export const AnalyticsTab: React.FC<AnalyticsTabProps> = ({ analytics, onRefresh }) => {
  const [period, setPeriod] = useState<'24h' | 'all'>('24h');
  const [refreshing, setRefreshing] = useState(false);

  const byMode = period === '24h' ? analytics.byMode24h : analytics.byModeAllTime;
  const bySource = period === '24h' ? analytics.bySource24h : analytics.bySourceAllTime;

  const totalSourceCards = bySource.match_stream.cards + bySource.online_radar.cards;
  const maxModeMatches = Math.max(
    1,
    ...ALL_MODES.map((m) => Math.max(byMode[m].matchesSeen, byMode[m].playersChecked)),
  );
  const maxRankCount = Math.max(1, ...analytics.rankDistribution.map((r) => r.count));

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-5 w-5 text-[var(--accent-strong)]" />
          <h2 className="text-base font-semibold text-primary-theme">
            Воронка и статистика аналитики
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl p-0.5 glass-panel text-xs">
            <button
              type="button"
              onClick={() => setPeriod('24h')}
              className={`rounded-lg px-3 py-1 font-medium transition-colors ${
                period === '24h'
                  ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                  : 'text-secondary-theme'
              }`}
            >
              За 24 часа
            </button>
            <button
              type="button"
              onClick={() => setPeriod('all')}
              className={`rounded-lg px-3 py-1 font-medium transition-colors ${
                period === 'all'
                  ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                  : 'text-secondary-theme'
              }`}
            >
              За всё время
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleRefresh()}
            className="glass-btn rounded-xl px-3 py-1.5 text-xs flex items-center gap-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Обновить</span>
          </button>
        </div>
      </div>

      {/* Side-by-Side 24h and All-Time Funnels */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <FunnelCard
          title="Воронка за 24 часа"
          subtitle="Матчей → Проверено → Прошли порог $"
          metrics={analytics.last24h}
        />
        <FunnelCard
          title="Воронка за всё время"
          subtitle="Накопительная статистика SQLite"
          metrics={analytics.allTime}
        />
      </section>

      {/* Breakdown by Mode & Source */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* By Mode */}
        <div className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-[var(--accent-strong)]" />
              <h3 className="text-sm font-semibold text-primary-theme">
                Разбивка по режимам ({period === '24h' ? '24ч' : 'Всё время'})
              </h3>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            {ALL_MODES.map((mode: AllowedMatchMode) => {
              const m = byMode[mode];
              const widthPct = Math.round((Math.max(m.matchesSeen, m.playersChecked) / maxModeMatches) * 100);
              const cr = pct(m.playersPassed, m.playersChecked);
              return (
                <div key={mode} className="glass-subtle rounded-xl p-3 flex flex-col gap-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-primary-theme">{formatModeLabel(mode)}</span>
                    <div className="flex items-center gap-3 font-mono">
                      <span className="text-muted-theme">Матчей: {m.matchesSeen}</span>
                      <span className="text-secondary-theme">Пров.: {m.playersChecked}</span>
                      <span className="text-[var(--success)] font-semibold">
                        Прошли: {m.playersPassed} ({cr}%)
                      </span>
                    </div>
                  </div>
                  <div className="h-2 rounded-full bg-black/15 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[var(--accent)] to-[var(--accent-strong)] transition-all duration-500"
                      style={{ width: `${m.matchesSeen > 0 || m.playersChecked > 0 ? Math.max(6, widthPct) : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* By Source */}
        <div className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-[var(--accent-strong)]" />
            <h3 className="text-sm font-semibold text-primary-theme">
              Поток матчей vs Онлайн-радар ({period === '24h' ? '24ч' : 'Всё время'})
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="glass-subtle rounded-xl p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary-theme">
                  <Zap className="h-4 w-4 text-[var(--accent-strong)]" />
                  Поток матчей
                </span>
                <span className="text-xs font-mono text-muted-theme">
                  {pct(bySource.match_stream.cards, totalSourceCards)}%
                </span>
              </div>
              <div className="text-2xl font-bold font-mono text-primary-theme">
                {bySource.match_stream.cards}
              </div>
              <div className="text-[11px] text-muted-theme flex justify-between font-mono">
                <span>Пров.: {bySource.match_stream.checked}</span>
                <span className="text-[var(--success)]">Прошли: {bySource.match_stream.passed}</span>
              </div>
            </div>

            <div className="glass-subtle rounded-xl p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary-theme">
                  <Radio className="h-4 w-4 text-[var(--success)]" />
                  Онлайн-радар
                </span>
                <span className="text-xs font-mono text-muted-theme">
                  {pct(bySource.online_radar.cards, totalSourceCards)}%
                </span>
              </div>
              <div className="text-2xl font-bold font-mono text-[var(--success)]">
                {bySource.online_radar.cards}
              </div>
              <div className="text-[11px] text-muted-theme flex justify-between font-mono">
                <span>Пров.: {bySource.online_radar.checked}</span>
                <span className="text-[var(--success)]">Прошли: {bySource.online_radar.passed}</span>
              </div>
            </div>
          </div>

          {/* Share Bar */}
          <div className="flex flex-col gap-1.5">
            <div className="flex justify-between text-[11px] text-muted-theme">
              <span>Доля карточек в ленте</span>
              <span className="font-mono">Всего: {totalSourceCards}</span>
            </div>
            <div className="h-3 rounded-full overflow-hidden glass-subtle flex">
              <div
                className="h-full bg-[var(--accent)] transition-all duration-500"
                style={{ width: `${pct(bySource.match_stream.cards, totalSourceCards)}%` }}
              />
              <div
                className="h-full bg-[var(--success)] transition-all duration-500"
                style={{ width: `${pct(bySource.online_radar.cards, totalSourceCards)}%` }}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Rank Distribution in radar_pool */}
      <section className="glass-panel rounded-2xl p-5 flex flex-col gap-3">
        <h3 className="text-sm font-semibold text-primary-theme">
          Распределение рангов в базе radar_pool
        </h3>
        {analytics.rankDistribution.length === 0 ? (
          <div className="text-xs text-muted-theme py-4">
            Данные появятся после первых обработанных матчей или импорта игроков.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {analytics.rankDistribution.map((r) => (
              <div key={r.tier} className="glass-subtle rounded-xl p-3 flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold" style={{ color: r.color }}>
                    {r.name}
                  </span>
                  <span className="font-mono text-secondary-theme">
                    {r.count} <span className="text-[var(--success)]">({r.passed} $)</span>
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-black/15 overflow-hidden">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.max(6, Math.round((r.count / maxRankCount) * 100))}%`,
                      backgroundColor: r.color,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
