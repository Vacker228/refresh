import { ProxyAgent, fetch as undiciFetch } from 'undici';
const PORT_MIN = 1;
const PORT_MAX = 65535;
/**
 * Parses a single proxy line supporting formats:
 * - http://user:pass@host:port
 * - https://user:pass@host:port
 * - http://host:port
 * - user:pass@host:port
 * - host:port:user:pass
 * - host:port
 */
export function parseProxyLine(rawLine) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
        return null;
    }
    // Case 1: Explicit protocol http:// or https://
    if (/^https?:\/\//i.test(trimmed)) {
        try {
            const u = new URL(trimmed);
            const protocol = u.protocol.replace(':', '').toLowerCase();
            if (protocol !== 'http' && protocol !== 'https')
                return null;
            const port = Number(u.port || (protocol === 'https' ? 443 : 80));
            if (!u.hostname || !Number.isInteger(port) || port < PORT_MIN || port > PORT_MAX) {
                return null;
            }
            const username = u.username ? decodeURIComponent(u.username) : undefined;
            const password = u.password ? decodeURIComponent(u.password) : undefined;
            const authPart = username
                ? `${encodeURIComponent(username)}:${encodeURIComponent(password ?? '')}@`
                : '';
            const normalizedUrl = `${protocol}://${authPart}${u.hostname}:${port}`;
            return {
                raw: trimmed,
                url: normalizedUrl,
                host: u.hostname,
                port,
                protocol,
                username,
                password,
                display: `${u.hostname}:${port}${username ? ` (${username})` : ''}`,
            };
        }
        catch {
            return null;
        }
    }
    // Case 2: user:pass@host:port (only if right side of '@' is a valid host:port and not host:port:user:p@ss)
    if (trimmed.includes('@')) {
        const atIdx = trimmed.lastIndexOf('@');
        const auth = trimmed.slice(0, atIdx);
        const hostPort = trimmed.slice(atIdx + 1);
        const authParts = auth.split(':');
        const looksLikeHostPortPrefix = authParts.length >= 3 &&
            /^\d{1,5}$/.test(authParts[1]) &&
            Number(authParts[1]) >= PORT_MIN &&
            Number(authParts[1]) <= PORT_MAX;
        if (!looksLikeHostPortPrefix) {
            const colonHostIdx = hostPort.lastIndexOf(':');
            if (colonHostIdx > 0) {
                const host = hostPort.slice(0, colonHostIdx).trim();
                const portStr = hostPort.slice(colonHostIdx + 1).trim();
                const port = /^\d{1,5}$/.test(portStr) ? Number(portStr) : NaN;
                if (host && Number.isInteger(port) && port >= PORT_MIN && port <= PORT_MAX) {
                    const authColon = auth.indexOf(':');
                    const username = authColon >= 0 ? auth.slice(0, authColon) : auth;
                    const password = authColon >= 0 ? auth.slice(authColon + 1) : '';
                    const normalizedUrl = `http://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}`;
                    return {
                        raw: trimmed,
                        url: normalizedUrl,
                        host,
                        port,
                        protocol: 'http',
                        username: username || undefined,
                        password: password || undefined,
                        display: `${host}:${port}${username ? ` (${username})` : ''}`,
                    };
                }
            }
        }
    }
    // Case 3: host:port or host:port:user:pass
    const parts = trimmed.split(':');
    if (parts.length === 2) {
        const [host, portStr] = parts;
        const port = Number(portStr);
        if (!host || !Number.isInteger(port) || port < PORT_MIN || port > PORT_MAX)
            return null;
        return {
            raw: trimmed,
            url: `http://${host}:${port}`,
            host,
            port,
            protocol: 'http',
            display: `${host}:${port}`,
        };
    }
    if (parts.length >= 4) {
        const host = parts[0];
        const port = Number(parts[1]);
        const username = parts[2];
        const password = parts.slice(3).join(':');
        if (!host || !Number.isInteger(port) || port < PORT_MIN || port > PORT_MAX)
            return null;
        const normalizedUrl = `http://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}`;
        return {
            raw: trimmed,
            url: normalizedUrl,
            host,
            port,
            protocol: 'http',
            username: username || undefined,
            password: password || undefined,
            display: `${host}:${port}${username ? ` (${username})` : ''}`,
        };
    }
    return null;
}
export function parseProxyList(multilineText) {
    const lines = multilineText.split(/\r?\n/);
    const seen = new Set();
    const result = [];
    for (const line of lines) {
        const parsed = parseProxyLine(line);
        if (!parsed)
            continue;
        if (seen.has(parsed.url))
            continue;
        seen.add(parsed.url);
        result.push(parsed);
    }
    return result;
}
export class HttpProxyPool {
    states = [];
    cursor = 0;
    constructor(initialText = '') {
        this.updateProxies(initialText);
    }
    updateProxies(multilineText) {
        const entries = parseProxyList(multilineText);
        const oldByUrl = new Map(this.states.map((s) => [s.entry.url, s]));
        const nextStates = [];
        for (const entry of entries) {
            const existing = oldByUrl.get(entry.url);
            if (existing) {
                existing.entry = entry;
                nextStates.push(existing);
                oldByUrl.delete(entry.url);
            }
            else {
                nextStates.push({
                    entry,
                    agent: new ProxyAgent(entry.url),
                    cooldownUntil: 0,
                    consecutiveFailures: 0,
                });
            }
        }
        // Close removed proxy agents
        for (const stale of oldByUrl.values()) {
            void stale.agent.close().catch(() => { });
        }
        this.states = nextStates;
        this.cursor = 0;
        return entries;
    }
    size() {
        return this.states.length;
    }
    getEntries() {
        return this.states.map((s) => s.entry);
    }
    nextDispatcher() {
        if (this.states.length === 0)
            return null;
        const now = Date.now();
        for (let i = 0; i < this.states.length; i++) {
            const idx = (this.cursor + i) % this.states.length;
            const st = this.states[idx];
            if (st.cooldownUntil <= now) {
                this.cursor = (idx + 1) % this.states.length;
                return { entry: st.entry, dispatcher: st.agent };
            }
        }
        // All proxies in cooldown: pick the one with earliest cooldown expiry
        let best = this.states[0];
        for (const st of this.states) {
            if (st.cooldownUntil < best.cooldownUntil)
                best = st;
        }
        return { entry: best.entry, dispatcher: best.agent };
    }
    reportSuccess(proxyUrl) {
        const st = this.states.find((s) => s.entry.url === proxyUrl);
        if (!st)
            return;
        st.consecutiveFailures = 0;
        st.cooldownUntil = 0;
    }
    reportFailure(proxyUrl, cooldownMs = 60_000) {
        const st = this.states.find((s) => s.entry.url === proxyUrl);
        if (!st)
            return;
        st.consecutiveFailures += 1;
        const backoff = Math.min(cooldownMs * st.consecutiveFailures, 10 * 60_000);
        st.cooldownUntil = Date.now() + backoff;
    }
    async fetchWithProxy(url, init = {}) {
        const picked = this.nextDispatcher();
        const timeoutMs = init.timeoutMs ?? 12_000;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await undiciFetch(url, {
                headers: init.headers,
                dispatcher: picked?.dispatcher,
                signal: controller.signal,
            });
            if (picked) {
                if (response.status === 429 || response.status >= 500) {
                    this.reportFailure(picked.entry.url, 30_000);
                }
                else {
                    this.reportSuccess(picked.entry.url);
                }
            }
            return { response, proxyUsed: picked?.entry.display ?? null };
        }
        catch (err) {
            if (picked) {
                this.reportFailure(picked.entry.url, 60_000);
            }
            throw err;
        }
        finally {
            clearTimeout(timer);
        }
    }
    async testProxy(entry, timeoutMs = 8000) {
        const agent = new ProxyAgent(entry.url);
        const start = performance.now();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await undiciFetch('https://api.ipify.org?format=json', {
                dispatcher: agent,
                signal: controller.signal,
                headers: { 'user-agent': 'DeadlockAnalyticsProxyCheck/1.0' },
            });
            const latencyMs = Math.round(performance.now() - start);
            let exitIp;
            try {
                const body = (await res.json());
                exitIp = body.ip;
            }
            catch {
                // Ignore non-JSON response
            }
            return {
                proxy: entry.display,
                ok: res.ok,
                latencyMs,
                statusCode: res.status,
                exitIp,
                error: res.ok ? undefined : `HTTP ${res.status}`,
            };
        }
        catch (err) {
            return {
                proxy: entry.display,
                ok: false,
                latencyMs: null,
                error: err instanceof Error ? err.message : String(err),
            };
        }
        finally {
            clearTimeout(timer);
            await agent.close().catch(() => { });
        }
    }
    async testProxyList(multilineText, concurrency = 6) {
        const entries = parseProxyList(multilineText);
        if (entries.length === 0)
            return [];
        const results = new Array(entries.length);
        let idx = 0;
        const worker = async () => {
            while (idx < entries.length) {
                const current = idx++;
                results[current] = await this.testProxy(entries[current]);
            }
        };
        const workers = Array.from({ length: Math.min(concurrency, entries.length) }, () => worker());
        await Promise.all(workers);
        return results;
    }
    async close() {
        await Promise.all(this.states.map((s) => s.agent.close().catch(() => { })));
        this.states = [];
    }
}
