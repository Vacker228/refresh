import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  Key,
  Moon,
  Save,
  Server,
  Sun,
  Wifi,
  XCircle,
} from 'lucide-react';
import type { AppSettings, ProxyTestResult, RuntimeStatus, ThemeMode } from '@shared/types';
import { api } from '../api';

interface SettingsTabProps {
  settings: AppSettings;
  status: RuntimeStatus;
  onSaveSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onNotify: (msg: string) => void;
}

export const SettingsTab: React.FC<SettingsTabProps> = ({
  settings,
  status,
  onSaveSettings,
  onNotify,
}) => {
  const [steamKey, setSteamKey] = useState(settings.steamApiKey);
  const [showSteamKey, setShowSteamKey] = useState(false);
  const [lolzTokens, setLolzTokens] = useState(settings.lolzApiTokens);
  const [httpProxies, setHttpProxies] = useState(settings.httpProxies);

  const [pollIntervalSec, setPollIntervalSec] = useState(settings.pollIntervalSec);
  const [onlineRadarIntervalSec, setOnlineRadarIntervalSec] = useState(settings.onlineRadarIntervalSec);
  const [activeMatchesPollingEnabled, setActiveMatchesPollingEnabled] = useState(
    settings.activeMatchesPollingEnabled,
  );
  const [radarEnrichEnabled, setRadarEnrichEnabled] = useState(settings.radarEnrichEnabled);
  const [includeUnrankedBadge, setIncludeUnrankedBadge] = useState(settings.includeUnrankedBadge);
  const [includeUnknownRegion, setIncludeUnknownRegion] = useState(settings.includeUnknownRegion);
  const [valuedCacheHours, setValuedCacheHours] = useState(settings.valuedCacheHours);
  const [emptyPrivateCacheHours, setEmptyPrivateCacheHours] = useState(
    settings.emptyPrivateCacheHours,
  );

  const [saving, setSaving] = useState(false);
  const [testingSteam, setTestingSteam] = useState(false);
  const [steamCheckResult, setSteamCheckResult] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  const [testingProxies, setTestingProxies] = useState(false);
  const [proxyResults, setProxyResults] = useState<ProxyTestResult[]>([]);

  const tokenLineCount = useMemo(
    () =>
      lolzTokens
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#')).length,
    [lolzTokens],
  );

  const proxyLineCount = useMemo(
    () =>
      httpProxies
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#') && !l.startsWith('//')).length,
    [httpProxies],
  );

  const handleSaveAll = async () => {
    setSaving(true);
    try {
      await onSaveSettings({
        steamApiKey: steamKey.trim(),
        lolzApiTokens: lolzTokens,
        httpProxies,
        pollIntervalSec,
        onlineRadarIntervalSec,
        activeMatchesPollingEnabled,
        radarEnrichEnabled,
        includeUnrankedBadge,
        includeUnknownRegion,
        valuedCacheHours,
        emptyPrivateCacheHours,
      });
      onNotify('Настройки сохранены и применены');
    } catch (err) {
      onNotify(`Ошибка сохранения: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleTestSteam = async () => {
    setTestingSteam(true);
    setSteamCheckResult(null);
    try {
      const res = await api.testSteamKey(steamKey);
      if (res.ok) {
        setSteamCheckResult({ ok: true, text: `Ключ активен (${res.sampleName ?? 'OK'})` });
      } else {
        setSteamCheckResult({ ok: false, text: res.error ?? 'Не удалось проверить ключ' });
      }
    } catch (err) {
      setSteamCheckResult({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingSteam(false);
    }
  };

  const handleTestProxies = async () => {
    setTestingProxies(true);
    try {
      const res = await api.testProxies(httpProxies);
      setProxyResults(res.results);
      onNotify(`Прокси проверены: ${res.okCount} из ${res.total} доступны`);
    } catch (err) {
      onNotify(`Ошибка проверки прокси: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTestingProxies(false);
    }
  };

  const handleSelectTheme = async (theme: ThemeMode) => {
    await onSaveSettings({ theme });
  };

  return (
    <div className="flex flex-col gap-5 max-w-5xl mx-auto">
      {/* API Keys Section */}
      <section className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Key className="h-4 w-4 text-[var(--accent-strong)]" />
            <h2 className="text-sm font-semibold text-primary-theme">API-ключи и токены</h2>
          </div>
          <span className="text-[11px] font-mono text-muted-theme">
            SQLite: {status.dbDriver} (WAL)
          </span>
        </div>

        {/* Steam Web API Key */}
        <div className="flex flex-col gap-2">
          <label className="text-xs font-medium text-secondary-theme">
            Steam Web API Key (`ISteamUser/GetPlayerSummaries/v0002`)
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[260px]">
              <input
                type={showSteamKey ? 'text' : 'password'}
                value={steamKey}
                onChange={(e) => setSteamKey(e.target.value)}
                placeholder="XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
                className="glass-input rounded-xl pl-3.5 pr-10 py-2 text-xs font-mono w-full"
              />
              <button
                type="button"
                onClick={() => setShowSteamKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-theme hover:text-primary-theme"
              >
                {showSteamKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <button
              type="button"
              disabled={testingSteam || !steamKey.trim()}
              onClick={() => void handleTestSteam()}
              className="glass-btn rounded-xl px-3.5 py-2 text-xs font-medium flex items-center gap-1.5"
            >
              <Wifi className="h-3.5 w-3.5" />
              <span>{testingSteam ? 'Проверка...' : 'Проверить ключ'}</span>
            </button>
          </div>
          {steamCheckResult && (
            <div
              className={`text-xs flex items-center gap-1.5 ${
                steamCheckResult.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'
              }`}
            >
              {steamCheckResult.ok ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : (
                <XCircle className="h-3.5 w-3.5" />
              )}
              <span>{steamCheckResult.text}</span>
            </div>
          )}
        </div>

        {/* Lolz Market API Tokens */}
        <div className="flex flex-col gap-2 pt-2 border-t border-[var(--divider)]">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-secondary-theme">
              Токены Lolz Market API (по одному на строку, адаптивная ротация очереди)
            </label>
            <span className="text-[11px] font-mono text-[var(--accent-strong)]">
              Токенов: {tokenLineCount}
            </span>
          </div>
          <textarea
            rows={4}
            value={lolzTokens}
            onChange={(e) => setLolzTokens(e.target.value)}
            placeholder={'eyJ0eXAiOiJKV1QiLCJhbGci...\n# Можно добавить несколько токенов построчно'}
            className="glass-input rounded-xl p-3 text-xs font-mono w-full"
          />
          <p className="text-[11px] text-muted-theme">
            Запросы идут на <code className="font-mono">prod-api.lzt.market/steam-value</code>. При
            отсутствии токенов или ошибке автоматически используется прямой фолбэк Steam Inventory
            через HTTP-прокси + кэш цен market.csgo.com / market.dota2.net / rust.tm.
          </p>
        </div>
      </section>

      {/* HTTP Proxy Pool Section */}
      <section className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-[var(--accent-strong)]" />
            <h2 className="text-sm font-semibold text-primary-theme">
              Список HTTP-прокси (построчно)
            </h2>
            <span className="text-[11px] font-mono text-muted-theme">
              ({proxyLineCount} шт.)
            </span>
          </div>

          <button
            type="button"
            disabled={testingProxies || proxyLineCount === 0}
            onClick={() => void handleTestProxies()}
            className="glass-btn rounded-xl px-3.5 py-1.5 text-xs font-medium flex items-center gap-1.5"
          >
            <Server className={`h-3.5 w-3.5 ${testingProxies ? 'animate-pulse' : ''}`} />
            <span>{testingProxies ? 'Проверка доступности...' : 'Проверить прокси и пинг'}</span>
          </button>
        </div>

        <textarea
          rows={5}
          value={httpProxies}
          onChange={(e) => setHttpProxies(e.target.value)}
          placeholder={
            'http://user:pass@198.51.100.10:8080\n203.0.113.25:3128\n203.0.113.26:8000:login:password'
          }
          className="glass-input rounded-xl p-3 text-xs font-mono w-full"
        />

        {proxyResults.length > 0 && (
          <div className="glass-subtle rounded-xl overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--divider)] text-[11px] uppercase text-muted-theme">
                  <th className="px-3 py-2 font-medium">Прокси</th>
                  <th className="px-3 py-2 font-medium">Статус</th>
                  <th className="px-3 py-2 font-medium">Пинг</th>
                  <th className="px-3 py-2 font-medium">Выходной IP / Ошибка</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--divider)] font-mono">
                {proxyResults.map((res, idx) => (
                  <tr key={`${res.proxy}-${idx}`}>
                    <td className="px-3 py-2 text-primary-theme">{res.proxy}</td>
                    <td className="px-3 py-2">
                      {res.ok ? (
                        <span className="inline-flex items-center gap-1 text-[var(--success)]">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Доступен
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[var(--danger)]">
                          <XCircle className="h-3.5 w-3.5" /> Ошибка
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-secondary-theme">
                      {res.latencyMs != null ? `${res.latencyMs} ms` : '—'}
                    </td>
                    <td className="px-3 py-2 text-muted-theme truncate max-w-[260px]">
                      {res.ok ? res.exitIp || `HTTP ${res.statusCode}` : res.error}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Polling, Radar & Cache Parameters */}
      <section className="glass-panel rounded-2xl p-5 flex flex-col gap-4">
        <h2 className="text-sm font-semibold text-primary-theme">
          Параметры опроса, кэша и фильтрации
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <label className="glass-subtle rounded-xl p-3 flex flex-col gap-1.5">
            <span className="text-[11px] text-muted-theme">Интервал потока (5–8 сек)</span>
            <input
              type="number"
              min={5}
              max={15}
              value={pollIntervalSec}
              onChange={(e) => setPollIntervalSec(Number(e.target.value) || 6)}
              className="glass-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
            />
          </label>

          <label className="glass-subtle rounded-xl p-3 flex flex-col gap-1.5">
            <span className="text-[11px] text-muted-theme">Интервал радара (45–60 сек)</span>
            <input
              type="number"
              min={45}
              max={120}
              value={onlineRadarIntervalSec}
              onChange={(e) => setOnlineRadarIntervalSec(Number(e.target.value) || 50)}
              className="glass-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
            />
          </label>

          <label className="glass-subtle rounded-xl p-3 flex flex-col gap-1.5">
            <span className="text-[11px] text-muted-theme">Кэш оценённых (3–6 ч)</span>
            <input
              type="number"
              min={3}
              max={6}
              value={valuedCacheHours}
              onChange={(e) => setValuedCacheHours(Number(e.target.value) || 4)}
              className="glass-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
            />
          </label>

          <label className="glass-subtle rounded-xl p-3 flex flex-col gap-1.5">
            <span className="text-[11px] text-muted-theme">Кэш приватных/пустых (ч)</span>
            <input
              type="number"
              min={6}
              max={48}
              value={emptyPrivateCacheHours}
              onChange={(e) => setEmptyPrivateCacheHours(Number(e.target.value) || 18)}
              className="glass-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <label className="glass-subtle rounded-xl p-3 flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={activeMatchesPollingEnabled}
              onChange={(e) => setActiveMatchesPollingEnabled(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span className="text-secondary-theme">
              Опционально опрашивать <code className="font-mono">/v1/matches/active</code> (каждые 30с) для трекинга завершившихся матчей
            </span>
          </label>

          <label className="glass-subtle rounded-xl p-3 flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={radarEnrichEnabled}
              onChange={(e) => setRadarEnrichEnabled(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span className="text-secondary-theme">
              Фоновое пополнение <code className="font-mono">radar_pool</code> через match-history и mate-stats
            </span>
          </label>

          <label className="glass-subtle rounded-xl p-3 flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={includeUnrankedBadge}
              onChange={(e) => setIncludeUnrankedBadge(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span className="text-secondary-theme">
              Пропускать матчи без ранга (badge = 0, например Unranked / Street Brawl)
            </span>
          </label>

          <label className="glass-subtle rounded-xl p-3 flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={includeUnknownRegion}
              onChange={(e) => setIncludeUnknownRegion(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span className="text-secondary-theme">
              Пропускать матчи до определения региона (уточняется по стране Steam)
            </span>
          </label>
        </div>
      </section>

      {/* Theme Selector */}
      <section className="glass-panel rounded-2xl p-5 flex flex-col gap-3">
        <h2 className="text-sm font-semibold text-primary-theme">Тема оформления</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => void handleSelectTheme('dark')}
            className={`rounded-2xl p-4 text-left border transition-all flex items-center gap-3.5 ${
              settings.theme === 'dark'
                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                : 'glass-subtle'
            }`}
          >
            <div className="h-11 w-11 rounded-xl bg-[#070b14] border border-blue-400/40 flex items-center justify-center text-blue-400 shrink-0">
              <Moon className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-primary-theme">
                Тёмная Liquid Glass
              </div>
              <div className="text-xs text-muted-theme">
                Чёрный фон с синими и белыми акцентами
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => void handleSelectTheme('light')}
            className={`rounded-2xl p-4 text-left border transition-all flex items-center gap-3.5 ${
              settings.theme === 'light'
                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                : 'glass-subtle'
            }`}
          >
            <div className="h-11 w-11 rounded-xl bg-[#efe7d8] border border-emerald-700/35 flex items-center justify-center text-emerald-800 shrink-0">
              <Sun className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-primary-theme">
                Светлая Бежево-Зелёная
              </div>
              <div className="text-xs text-muted-theme">
                Тёплый беж с мягким стеклом и изумрудными акцентами
              </div>
            </div>
          </button>
        </div>
      </section>

      {/* Sticky Save Action */}
      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSaveAll()}
          className="glass-btn-primary rounded-2xl px-6 py-2.5 text-sm font-semibold flex items-center gap-2"
        >
          <Save className="h-4 w-4" />
          <span>{saving ? 'Сохранение...' : 'Сохранить настройки'}</span>
        </button>
      </div>
    </div>
  );
};
