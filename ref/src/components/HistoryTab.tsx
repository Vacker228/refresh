import React, { useCallback, useEffect, useState } from 'react';
import {
  Database,
  Download,
  ExternalLink,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  ALL_MODES,
  ALL_REGIONS,
  type RadarPoolRow,
  type RadarPoolStats,
  type RankTierInfo,
} from '@shared/types';
import { api, formatModeLabel, formatSteamPresence, formatUsd } from '../api';

interface HistoryTabProps {
  ranks: RankTierInfo[];
  poolStats: RadarPoolStats;
  onNotify: (msg: string) => void;
}

export const HistoryTab: React.FC<HistoryTabProps> = ({ ranks, poolStats, onNotify }) => {
  const [search, setSearch] = useState('');
  const [rankTier, setRankTier] = useState<number>(0);
  const [mode, setMode] = useState<string>('ALL');
  const [region, setRegion] = useState<string>('ALL');
  const [minUsd, setMinUsd] = useState<string>('');
  const [passedOnly, setPassedOnly] = useState(false);

  const [items, setItems] = useState<RadarPoolRow[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<RadarPoolStats>(poolStats);
  const [loading, setLoading] = useState(false);
  const [evaluatingBatch, setEvaluatingBatch] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importEnrich, setImportEnrich] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    setStats(poolStats);
  }, [poolStats]);

  const loadPool = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.queryRadarPool({
        search: search.trim() || undefined,
        rankTier: rankTier > 0 ? rankTier : null,
        mode,
        region,
        minUsd: minUsd ? Number(minUsd) : null,
        passedOnly,
        limit: 120,
        offset: 0,
      });
      setItems(res.items);
      setTotal(res.total);
      setStats(res.stats);
    } finally {
      setLoading(false);
    }
  }, [search, rankTier, mode, region, minUsd, passedOnly]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadPool();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadPool]);

  const handleImport = async () => {
    if (!importText.trim()) return;
    setImporting(true);
    try {
      const res = await api.importRadarIds(importText, importEnrich);
      onNotify(
        `Импортировано ${res.imported} профилей (Steam: ${res.resolvedSteam}${res.enrichedMates ? `, тиммейтов: +${res.enrichedMates}` : ''})`,
      );
      setImportText('');
      setImportOpen(false);
      await loadPool();
    } catch (err) {
      onNotify(`Ошибка импорта: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImporting(false);
    }
  };

  const handleEvaluateBatch = async () => {
    setEvaluatingBatch(true);
    try {
      const res = await api.evaluateRadarNow({ maxProfiles: 6 });
      onNotify(`Оценено профилей из radar_pool: ${res.evaluated}`);
      await loadPool();
    } finally {
      setEvaluatingBatch(false);
    }
  };

  const handleEvaluateSingle = async (row: RadarPoolRow) => {
    try {
      await api.evaluateRadarNow({ accountId: row.accountId, steamId64: row.steamId64 });
      onNotify(`Обновлена оценка для ${row.personaName || row.steamId64}`);
      await loadPool();
    } catch (err) {
      onNotify(`Ошибка оценки: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const rankMap = new Map(ranks.map((r) => [r.tier, r]));

  return (
    <div className="flex flex-col gap-5">
      {/* Radar Pool KPI Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Всего в radar_pool', value: stats.total, tone: 'text-primary-theme' },
          { label: 'Оценено', value: stats.evaluated, tone: 'text-[var(--accent-strong)]' },
          { label: 'Не проверено', value: stats.unchecked, tone: 'text-secondary-theme' },
          { label: 'Прошли порог $', value: stats.passedThreshold, tone: 'text-[var(--success)]' },
          { label: 'В Deadlock сейчас', value: stats.inDeadlockNow, tone: 'text-[var(--success)]' },
          { label: 'Онлайн в Steam', value: stats.onlineNow, tone: 'text-[var(--accent-strong)]' },
        ].map((tile) => (
          <div key={tile.label} className="glass-panel rounded-2xl p-4 flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-theme">{tile.label}</span>
            <span className={`text-2xl font-bold font-mono ${tile.tone}`}>
              {tile.value.toLocaleString('ru-RU')}
            </span>
          </div>
        ))}
      </section>

      {/* Search, Filters & Actions Bar */}
      <section className="glass-panel rounded-2xl p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="h-4 w-4 text-muted-theme absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск по нику, SteamID64 или AccountID..."
              className="glass-input rounded-xl pl-9 pr-3 py-2 text-xs w-full"
            />
          </div>

          <select
            value={rankTier}
            onChange={(e) => setRankTier(Number(e.target.value))}
            className="glass-input rounded-xl px-3 py-2 text-xs"
          >
            <option value={0}>Все ранги</option>
            {ranks
              .filter((r) => r.tier >= 1)
              .map((r) => (
                <option key={r.tier} value={r.tier}>
                  {r.name} ({r.tier})
                </option>
              ))}
          </select>

          <select
            value={mode}
            onChange={(e) => setMode(e.target.value)}
            className="glass-input rounded-xl px-3 py-2 text-xs"
          >
            <option value="ALL">Все режимы</option>
            {ALL_MODES.map((m) => (
              <option key={m} value={m}>
                {formatModeLabel(m)}
              </option>
            ))}
          </select>

          <select
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            className="glass-input rounded-xl px-3 py-2 text-xs"
          >
            <option value="ALL">Все регионы</option>
            {ALL_REGIONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>

          <input
            type="number"
            min={0}
            value={minUsd}
            onChange={(e) => setMinUsd(e.target.value)}
            placeholder="Мин. $"
            className="glass-input rounded-xl px-3 py-2 text-xs font-mono w-24"
          />

          <label className="flex items-center gap-1.5 text-xs text-secondary-theme cursor-pointer px-2">
            <input
              type="checkbox"
              checked={passedOnly}
              onChange={(e) => setPassedOnly(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>Только прошедшие $</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--divider)]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setImportOpen((v) => !v)}
              className="glass-btn-primary rounded-xl px-3.5 py-1.5 text-xs font-medium flex items-center gap-1.5"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Импорт ID в radar_pool</span>
            </button>

            <button
              type="button"
              disabled={evaluatingBatch}
              onClick={() => void handleEvaluateBatch()}
              className="glass-btn rounded-xl px-3.5 py-1.5 text-xs font-medium flex items-center gap-1.5"
            >
              <Sparkles className={`h-3.5 w-3.5 ${evaluatingBatch ? 'animate-pulse' : ''}`} />
              <span>Оценить непроверенных</span>
            </button>

            <button
              type="button"
              onClick={() => void loadPool()}
              className="glass-btn rounded-xl px-3 py-1.5 text-xs flex items-center gap-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Обновить</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <a
              href={`/api/radar/export?format=csv${passedOnly ? '&passedOnly=true' : ''}`}
              className="glass-btn rounded-xl px-3 py-1.5 text-xs font-medium flex items-center gap-1.5"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Экспорт CSV</span>
            </a>
            <a
              href={`/api/radar/export?format=json${passedOnly ? '&passedOnly=true' : ''}`}
              className="glass-btn rounded-xl px-3 py-1.5 text-xs font-medium flex items-center gap-1.5"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Экспорт JSON</span>
            </a>
          </div>
        </div>

        {/* Inline Import Drawer */}
        {importOpen && (
          <div className="glass-subtle rounded-xl p-4 flex flex-col gap-3 mt-1">
            <div className="text-xs font-semibold text-primary-theme">
              Импорт account_id (32-bit), SteamID64 или ссылок steamcommunity.com/profiles/...
            </div>
            <textarea
              rows={4}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={'76561198012345678\n355439333\nhttps://steamcommunity.com/profiles/76561198315705061'}
              className="glass-input rounded-xl p-3 text-xs font-mono w-full"
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-secondary-theme cursor-pointer">
                <input
                  type="checkbox"
                  checked={importEnrich}
                  onChange={(e) => setImportEnrich(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>Дополнительно подтянуть match-history и тиммейтов (mate-stats)</span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  className="glass-btn rounded-xl px-3 py-1.5 text-xs"
                >
                  Отмена
                </button>
                <button
                  type="button"
                  disabled={importing || !importText.trim()}
                  onClick={() => void handleImport()}
                  className="glass-btn-primary rounded-xl px-4 py-1.5 text-xs font-medium"
                >
                  {importing ? 'Импорт...' : 'Добавить в базу'}
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Data Table */}
      <section className="glass-panel rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--divider)] flex items-center justify-between text-xs text-secondary-theme">
          <span className="flex items-center gap-1.5 font-medium text-primary-theme">
            <Database className="h-4 w-4 text-[var(--accent-strong)]" />
            <span>База radar_pool</span>
          </span>
          <span className="font-mono">
            Показано {items.length} из {total}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--divider)] text-[11px] uppercase tracking-wider text-muted-theme">
                <th className="px-4 py-3 font-medium">Игрок</th>
                <th className="px-3 py-3 font-medium">Ранг / Режим</th>
                <th className="px-3 py-3 font-medium">Регион</th>
                <th className="px-3 py-3 font-medium text-right">CS2</th>
                <th className="px-3 py-3 font-medium text-right">Dota 2</th>
                <th className="px-3 py-3 font-medium text-right">Rust</th>
                <th className="px-3 py-3 font-medium text-right">Итого $</th>
                <th className="px-3 py-3 font-medium">Статус Steam</th>
                <th className="px-4 py-3 font-medium text-right">Действие</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--divider)]">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-muted-theme">
                    Записей по заданным фильтрам пока нет
                  </td>
                </tr>
              ) : (
                items.map((row) => {
                  const rankInfo = rankMap.get(row.rankTier);
                  const presence = formatSteamPresence(row.personaState, row.lastGameId);
                  return (
                    <tr key={row.accountId} className="hover:bg-[var(--glass-bg-subtle)] transition-colors">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          {row.avatarFull ? (
                            <img
                              src={row.avatarFull}
                              alt=""
                              className="h-8 w-8 rounded-lg object-cover border border-[var(--glass-border)] shrink-0"
                            />
                          ) : (
                            <div className="h-8 w-8 rounded-lg glass-subtle flex items-center justify-center text-[10px] font-mono text-muted-theme shrink-0">
                              ID
                            </div>
                          )}
                          <div className="min-w-0">
                            <a
                              href={`https://steamcommunity.com/profiles/${row.steamId64}/`}
                              target="_blank"
                              rel="noreferrer"
                              className="font-medium text-primary-theme hover:text-[var(--accent-strong)] flex items-center gap-1"
                            >
                              <span className="truncate max-w-[160px]">
                                {row.personaName || `Account #${row.accountId}`}
                              </span>
                              <ExternalLink className="h-3 w-3 opacity-60 shrink-0" />
                            </a>
                            <div className="text-[10px] font-mono text-muted-theme">
                              {row.steamId64}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-3">
                        <div
                          className="font-medium"
                          style={{ color: rankInfo?.color ?? 'var(--text-secondary)' }}
                        >
                          {rankInfo?.name ?? (row.rankTier > 0 ? `Tier ${row.rankTier}` : 'Без ранга')}
                        </div>
                        <div className="text-[11px] text-muted-theme">{row.lastMode}</div>
                      </td>

                      <td className="px-3 py-3 text-secondary-theme">{row.region}</td>

                      <td className="px-3 py-3 text-right font-mono text-secondary-theme">
                        {formatUsd(row.cs2Usd)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-secondary-theme">
                        {formatUsd(row.dotaUsd)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-secondary-theme">
                        {formatUsd(row.rustUsd)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-semibold">
                        <span
                          className={
                            row.passedThreshold ? 'text-[var(--success)]' : 'text-primary-theme'
                          }
                        >
                          {formatUsd(row.totalUsd)}
                        </span>
                      </td>

                      <td className="px-3 py-3">
                        <span className="inline-flex items-center gap-1.5 text-secondary-theme">
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{ backgroundColor: presence.dotColor }}
                          />
                          <span>{presence.label}</span>
                        </span>
                      </td>

                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => void handleEvaluateSingle(row)}
                          className="glass-btn rounded-lg px-2.5 py-1 text-[11px]"
                        >
                          Оценить
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
