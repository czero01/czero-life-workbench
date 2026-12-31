import fs from 'node:fs/promises';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../core/schema/index.js';
import { createWorkbenchServer, type WorkbenchServerHandle } from '../core/server/app.js';
import {
  assertLocalOrLanRequest,
  isLocalOrLanHostname,
  isPrivateLanIpv4,
  isPrivateLanRemoteAddress
} from '../core/server/http-utils.js';
import { VAULT_SESSION_HEADER } from '../core/server/vault-routes.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

async function makeTempSpace(prefix = 'czero-lan-sync-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Private LAN Access Boundary & Multi-Device Real-Time Sync', () => {
  it('validates RFC1918 / IPv6 ULA / .local accurately and rejects public IPs, proxy hops, and cross-site requests', () => {
    // Allowed RFC1918 ranges
    expect(isPrivateLanIpv4('192.168.1.152')).toBe(true);
    expect(isPrivateLanIpv4('10.0.0.12')).toBe(true);
    expect(isPrivateLanIpv4('172.16.0.1')).toBe(true);
    expect(isPrivateLanIpv4('172.31.255.254')).toBe(true);

    // Rejected non-private IPv4
    expect(isPrivateLanIpv4('172.15.255.255')).toBe(false);
    expect(isPrivateLanIpv4('172.32.0.1')).toBe(false);
    expect(isPrivateLanIpv4('8.8.8.8')).toBe(false);
    expect(isPrivateLanIpv4('203.0.113.5')).toBe(false);
    expect(isPrivateLanIpv4('100.64.0.1')).toBe(false);
    expect(isPrivateLanIpv4('192.168.01.1')).toBe(false);
    expect(isPrivateLanIpv4('192.168.1.999')).toBe(false);

    // IPv4-mapped IPv6, IPv6 ULA & link-local
    expect(isPrivateLanRemoteAddress('::ffff:192.168.1.152')).toBe(true);
    expect(isPrivateLanRemoteAddress('fd12:3456:789a::1')).toBe(true);
    expect(isPrivateLanRemoteAddress('fe80::1%en0')).toBe(true);
    expect(isPrivateLanRemoteAddress('2001:db8::1')).toBe(false);

    // Hostname validation
    expect(isLocalOrLanHostname('localhost')).toBe(true);
    expect(isLocalOrLanHostname('127.0.0.1')).toBe(true);
    expect(isLocalOrLanHostname('192.168.1.152')).toBe(true);
    expect(isLocalOrLanHostname('macbook-pro.local')).toBe(true);
    expect(isLocalOrLanHostname('evil.example.com')).toBe(false);

    // Request guard behavior
    const lanOk = assertLocalOrLanRequest({
      socket: { remoteAddress: '::ffff:192.168.1.88' },
      headers: {
        host: '192.168.1.152:4310',
        origin: 'http://192.168.1.152:4310',
        'sec-fetch-site': 'same-origin'
      }
    } as unknown as http.IncomingMessage);
    expect(lanOk).toEqual({ ok: true, isLoopback: false, isLan: true });

    const viteProxyFromPhone = assertLocalOrLanRequest({
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: '127.0.0.1:4310',
        origin: 'http://192.168.1.152:5173',
        'sec-fetch-site': 'same-origin'
      }
    } as unknown as http.IncomingMessage);
    expect(viteProxyFromPhone).toEqual({ ok: true, isLoopback: false, isLan: true });

    const publicRejected = assertLocalOrLanRequest({
      socket: { remoteAddress: '203.0.113.5' },
      headers: { host: '192.168.1.152:4310' }
    } as unknown as http.IncomingMessage);
    expect(publicRejected.ok).toBe(false);
    if (!publicRejected.ok) expect(publicRejected.code).toBe('LAN_ONLY');

    const proxyRejected = assertLocalOrLanRequest({
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '8.8.8.8, 127.0.0.1' }
    } as unknown as http.IncomingMessage);
    expect(proxyRejected.ok).toBe(false);
    if (!proxyRejected.ok) expect(proxyRejected.code).toBe('LAN_ONLY');

    const crossSiteRejected = assertLocalOrLanRequest({
      socket: { remoteAddress: '192.168.1.88' },
      headers: { 'sec-fetch-site': 'cross-site' }
    } as unknown as http.IncomingMessage);
    expect(crossSiteRejected.ok).toBe(false);
    if (!crossSiteRejected.ok) expect(crossSiteRejected.code).toBe('CROSS_SITE_FORBIDDEN');
  });

  it('syncs workbench, chat sessions, and multi-device vault changes between desktop and LAN phone with no-store headers and safe SSE', async () => {
    const spaceDir = await makeTempSpace();
    let simulatedRemoteIp = '127.0.0.1';

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      debounceMs: 25,
      resolveRemoteAddress: () => simulatedRemoteIp
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Attach SSE listener simulating desktop receiving updates from phone
    const sseChunks: string[] = [];
    const sseAbort = new AbortController();
    const ssePromise = fetch(`${baseUrl}/api/events`, { signal: sseAbort.signal })
      .then(async (res) => {
        const reader = res.body?.getReader();
        if (!reader) return;
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseChunks.push(decoder.decode(value, { stream: true }));
        }
      })
      .catch(() => undefined);

    await new Promise((r) => setTimeout(r, 50));

    // 1. Desktop initializes Vault & unlocks
    const initRes = await fetch(`${baseUrl}/api/vault/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'Sync-Test-Master!2026', autoLockMinutes: 10 })
    });
    expect(initRes.status).toBe(200);
    const { sessionToken: desktopToken } = (await initRes.json()) as { sessionToken: string };

    // 2. Phone on LAN unlocks concurrently, creates a Vault entry and a Chat session
    simulatedRemoteIp = '192.168.1.152';
    const phoneUnlock = await fetch(`${baseUrl}/api/vault/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'Sync-Test-Master!2026' })
    });
    expect(phoneUnlock.status).toBe(200);
    const { sessionToken: phoneToken } = (await phoneUnlock.json()) as { sessionToken: string };

    const phoneCreateVault = await fetch(`${baseUrl}/api/vault/entries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [VAULT_SESSION_HEADER]: phoneToken
      },
      body: JSON.stringify({
        title: 'Phone Added API Key',
        category: 'api-key',
        secretValue: 'sk-phone-sync-secret-4242'
      })
    });
    expect(phoneCreateVault.status).toBe(201);

    const phoneCreateChat = await fetch(`${baseUrl}/api/chat/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '手机端同步对话', adapterId: 'codex' })
    });
    expect(phoneCreateChat.status).toBe(200);

    // 3. Desktop immediately sees both the phone-created Vault entry and Chat session with Cache-Control: no-store
    simulatedRemoteIp = '127.0.0.1';
    const desktopVaultList = await fetch(`${baseUrl}/api/vault/entries`, {
      headers: { [VAULT_SESSION_HEADER]: desktopToken }
    });
    expect(desktopVaultList.status).toBe(200);
    const desktopVaultJson = (await desktopVaultList.json()) as {
      entries: Array<{ title: string }>;
    };
    expect(desktopVaultJson.entries.map((e) => e.title)).toContain('Phone Added API Key');

    const desktopChatList = await fetch(`${baseUrl}/api/chat/sessions`);
    expect(desktopChatList.status).toBe(200);
    expect(desktopChatList.headers.get('cache-control')).toContain('no-store');
    const desktopChatJson = (await desktopChatList.json()) as {
      sessions: Array<{ title: string }>;
    };
    expect(desktopChatJson.sessions.map((s) => s.title)).toContain('手机端同步对话');

    // Wait briefly and inspect SSE stream
    await new Promise((r) => setTimeout(r, 80));
    sseAbort.abort();
    await ssePromise;

    const sseText = sseChunks.join('');
    expect(sseText).toContain('event: vault-updated');
    expect(sseText).toContain('event: chat-updated');
    // Strictly zero secret/title/path leakage in SSE
    expect(sseText).not.toContain('Phone Added API Key');
    expect(sseText).not.toContain('sk-phone-sync-secret-4242');
    expect(sseText).not.toContain('.vault');
  });

  it('syncs desk weather, sidebar checklist pins, and host voice capability between desktop and LAN devices via host server and SSE', async () => {
    const spaceDir = await makeTempSpace('czero-lan-weather-');
    let simulatedRemoteIp = '127.0.0.1';
    let upstreamForecastCalls = 0;

    const makeOpenMeteoForecast = (weatherCode: number, temp: number) => {
      const date = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      return {
        utc_offset_seconds: 28800,
        current: {
          time: `${date}T10:30`,
          temperature_2m: temp,
          weather_code: weatherCode,
          is_day: 1,
          wind_speed_10m: 12
        },
        daily: {
          time: [date],
          weather_code: [weatherCode],
          temperature_2m_min: [temp - 4],
          temperature_2m_max: [temp + 5]
        }
      };
    };

    const weatherFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('geocoding-api.open-meteo.com')) {
        return Response.json({
          results: [
            { name: '上海', latitude: 31.23, longitude: 121.47, admin1: '上海', country: '中国' }
          ]
        });
      }
      if (url.includes('bigdatacloud.net')) {
        return Response.json({ city: '杭州市' });
      }
      if (url.includes('api.open-meteo.com/v1/forecast')) {
        upstreamForecastCalls += 1;
        if (url.includes('latitude=31.23')) {
          return Response.json(makeOpenMeteoForecast(0, 21.4));
        }
        return Response.json(makeOpenMeteoForecast(63, 12.6));
      }
      return new Response('not found', { status: 404 });
    };

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      debounceMs: 25,
      resolveRemoteAddress: () => simulatedRemoteIp,
      weatherFetch
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Subscribe to SSE from a LAN client
    simulatedRemoteIp = '192.168.1.88';
    const sseChunks: string[] = [];
    const sseAbort = new AbortController();
    const ssePromise = fetch(`${baseUrl}/api/events`, { signal: sseAbort.signal })
      .then(async (res) => {
        const reader = res.body?.getReader();
        if (!reader) return;
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseChunks.push(decoder.decode(value, { stream: true }));
        }
      })
      .catch(() => undefined);

    await new Promise((r) => setTimeout(r, 50));

    // 1. Desktop resolves auto location via host reverse-geocode and saves weather on host server
    simulatedRemoteIp = '127.0.0.1';
    const reverseRes = await fetch(
      `${baseUrl}/api/weather/reverse-geocode?latitude=30.2936&longitude=120.1614`
    );
    expect(reverseRes.status).toBe(200);
    const reverseJson = (await reverseRes.json()) as {
      ok: boolean;
      name: string;
      latitude: number;
      longitude: number;
    };
    expect(reverseJson).toEqual({
      ok: true,
      name: '杭州市',
      latitude: 30.29,
      longitude: 120.16
    });

    const putDesktopWeather = await fetch(`${baseUrl}/api/weather`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'auto',
        city: { name: reverseJson.name, latitude: reverseJson.latitude, longitude: reverseJson.longitude }
      })
    });
    expect(putDesktopWeather.status).toBe(200);
    expect(upstreamForecastCalls).toBe(1);

    // 2. LAN phone immediately gets host's weather from GET /api/weather without geolocation or extra upstream call
    simulatedRemoteIp = '192.168.1.88';
    const phoneWeatherRes = await fetch(`${baseUrl}/api/weather`);
    expect(phoneWeatherRes.status).toBe(200);
    expect(phoneWeatherRes.headers.get('cache-control')).toContain('no-store');
    const phoneWeatherJson = (await phoneWeatherRes.json()) as {
      mode: string;
      city: { name: string };
      weather: { sky: string; temp: number; label: string };
    };
    expect(phoneWeatherJson.mode).toBe('auto');
    expect(phoneWeatherJson.city.name).toBe('杭州市');
    expect(phoneWeatherJson.weather.sky).toBe('rain');
    expect(phoneWeatherJson.weather.temp).toBe(13);
    expect(upstreamForecastCalls).toBe(1); // served from host's fresh cache

    // 3. LAN phone searches cities through host and switches to Shanghai -> desktop immediately sees Shanghai
    const phoneSearchRes = await fetch(`${baseUrl}/api/weather/search?q=${encodeURIComponent('上海市')}`);
    expect(phoneSearchRes.status).toBe(200);
    const phoneSearchJson = (await phoneSearchRes.json()) as {
      results: Array<{ name: string; latitude: number; longitude: number }>;
    };
    expect(phoneSearchJson.results[0]?.name).toBe('上海');

    const phoneSwitchRes = await fetch(`${baseUrl}/api/weather`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'city', city: phoneSearchJson.results[0] })
    });
    expect(phoneSwitchRes.status).toBe(200);

    simulatedRemoteIp = '127.0.0.1';
    const desktopAfterSwitch = (await (await fetch(`${baseUrl}/api/weather`)).json()) as {
      mode: string;
      city: { name: string };
      weather: { sky: string; temp: number };
    };
    expect(desktopAfterSwitch.mode).toBe('city');
    expect(desktopAfterSwitch.city.name).toBe('上海');
    expect(desktopAfterSwitch.weather.sky).toBe('sun');
    expect(desktopAfterSwitch.weather.temp).toBe(21);

    // 4. Desktop updates sidebar checklist pins -> LAN phone sees exact same pins
    const patchPrefs = await fetch(`${baseUrl}/api/desk-preferences`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sidebarChecklists: ['core-focus:today-top3'] })
    });
    expect(patchPrefs.status).toBe(200);

    simulatedRemoteIp = '192.168.1.88';
    const phonePrefs = (await (await fetch(`${baseUrl}/api/desk-preferences`)).json()) as {
      sidebarChecklists: string[];
    };
    expect(phonePrefs.sidebarChecklists).toEqual(['core-focus:today-top3']);

    // 5. LAN phone sees host native voice synthesis capability
    const lanVoiceRes = await fetch(`${baseUrl}/api/voice`);
    expect(lanVoiceRes.status).toBe(200);
    expect(await lanVoiceRes.json()).toEqual({ native: process.platform === 'darwin' });

    // 6. LAN phone clears weather -> desktop also sees cleared weather
    const clearRes = await fetch(`${baseUrl}/api/weather`, { method: 'DELETE' });
    expect(clearRes.status).toBe(200);

    simulatedRemoteIp = '127.0.0.1';
    const desktopCleared = (await (await fetch(`${baseUrl}/api/weather`)).json()) as {
      mode: string | null;
      weather: unknown;
    };
    expect(desktopCleared.mode).toBeNull();
    expect(desktopCleared.weather).toBeNull();

    // 7. Public internet IPs remain strictly blocked on weather, desk-preferences, and voice
    simulatedRemoteIp = '203.0.113.99';
    expect((await fetch(`${baseUrl}/api/weather`)).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/weather/search?q=hangzhou`)).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/desk-preferences`)).status).toBe(403);
    expect(await (await fetch(`${baseUrl}/api/voice`)).json()).toEqual({ native: false });

    await new Promise((r) => setTimeout(r, 80));
    sseAbort.abort();
    await ssePromise;

    const sseText = sseChunks.join('');
    expect(sseText).toContain('event: weather-updated');
    expect(sseText).toContain('event: desk-preferences-updated');
  });

  it('persists remembered cities even on transient fetch error and automatically refreshes weather every hour in the background', async () => {
    const spaceDir = await makeTempSpace('czero-weather-hourly-');
    let currentNowMs = Date.parse('2026-06-15T02:00:00Z'); // 10:00 Asia/Shanghai
    let upstreamForecastCalls = 0;
    let currentTemp = 18;
    let failForecast = true;

    const weatherFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.open-meteo.com/v1/forecast')) {
        upstreamForecastCalls += 1;
        if (failForecast) {
          return new Response('upstream unavailable', { status: 503 });
        }
        const localDate = new Date(currentNowMs + 8 * 3600_000).toISOString().slice(0, 10);
        return Response.json({
          utc_offset_seconds: 28800,
          current: {
            time: `${localDate}T10:00`,
            temperature_2m: currentTemp,
            weather_code: 0,
            is_day: 1,
            wind_speed_10m: 8
          },
          daily: {
            time: [localDate],
            weather_code: [0],
            temperature_2m_min: [15],
            temperature_2m_max: [26]
          }
        });
      }
      return new Response('not found', { status: 404 });
    };

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      disableWeatherBackground: false,
      weatherNow: () => currentNowMs,
      weatherRefreshIntervalMs: 60 * 60_000,
      weatherBackgroundCheckIntervalMs: 25,
      debounceMs: 25,
      weatherFetch
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Attach SSE listener to confirm hourly background pushes reach clients
    const sseChunks: string[] = [];
    const sseAbort = new AbortController();
    const ssePromise = fetch(`${baseUrl}/api/events`, { signal: sseAbort.signal })
      .then(async (res) => {
        const reader = res.body?.getReader();
        if (!reader) return;
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseChunks.push(decoder.decode(value, { stream: true }));
        }
      })
      .catch(() => undefined);

    await new Promise((r) => setTimeout(r, 40));

    // 1. Even if upstream Open-Meteo fails during initial city selection, the city is still persisted and remembered
    const failedPutRes = await fetch(`${baseUrl}/api/weather`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'city',
        city: { name: '广州市', latitude: 23.28, longitude: 113.77 }
      })
    });
    expect(failedPutRes.status).toBe(200);
    const failedPutJson = (await failedPutRes.json()) as {
      stale?: boolean;
      city: { name: string };
      savedCities: Array<{ name: string }>;
      weather: unknown;
    };
    expect(failedPutJson.stale).toBe(true);
    expect(failedPutJson.city.name).toBe('广州市');
    expect(failedPutJson.savedCities.map((c) => c.name)).toEqual(['广州市']);
    expect(failedPutJson.weather).toBeNull();

    // 2. Upstream recovers -> add a second city (上海) -> both cities are remembered
    failForecast = false;
    const okPutRes = await fetch(`${baseUrl}/api/weather`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'city',
        city: { name: '上海', latitude: 31.23, longitude: 121.47 }
      })
    });
    expect(okPutRes.status).toBe(200);
    const okPutJson = (await okPutRes.json()) as {
      city: { name: string };
      savedCities: Array<{ name: string }>;
      weather: { temp: number };
    };
    expect(okPutJson.city.name).toBe('上海');
    expect(okPutJson.savedCities.map((c) => c.name)).toEqual(['上海', '广州市']);
    expect(okPutJson.weather.temp).toBe(18);
    const callsAfterPut = upstreamForecastCalls;

    // 3. Advance clock by 30 minutes -> background loop must NOT pull early (cadence is 1 hour)
    currentTemp = 23;
    currentNowMs += 30 * 60_000;
    await new Promise((r) => setTimeout(r, 80));
    expect(upstreamForecastCalls).toBe(callsAfterPut);

    // 4. Advance clock past 1 full hour -> background loop automatically pulls WITHOUT any GET /api/weather call
    currentNowMs += 31 * 60_000;
    await new Promise((r) => setTimeout(r, 120));
    expect(upstreamForecastCalls).toBe(callsAfterPut + 1);

    // Persisted file on disk reflects the background hourly refresh and saved cities
    const persisted = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'desk-weather.json'), 'utf-8')
    ) as {
      city: { name: string };
      savedCities: Array<{ name: string }>;
      weather: { temp: number };
    };
    expect(persisted.city.name).toBe('上海');
    expect(persisted.savedCities.map((c) => c.name)).toEqual(['上海', '广州市']);
    expect(persisted.weather.temp).toBe(23);

    // 5. Removing non-active saved city works cleanly; clearing active keeps remaining saved cities
    const removeRes = await fetch(
      `${baseUrl}/api/weather/cities?name=${encodeURIComponent('广州市')}&latitude=23.28&longitude=113.77`,
      { method: 'DELETE' }
    );
    expect(removeRes.status).toBe(200);
    const afterRemove = (await removeRes.json()) as { savedCities: Array<{ name: string }> };
    expect(afterRemove.savedCities.map((c) => c.name)).toEqual(['上海']);

    const clearRes = await fetch(`${baseUrl}/api/weather`, { method: 'DELETE' });
    expect(clearRes.status).toBe(200);
    const afterClear = (await clearRes.json()) as {
      mode: string | null;
      city: unknown;
      savedCities: Array<{ name: string }>;
    };
    expect(afterClear.mode).toBeNull();
    expect(afterClear.city).toBeNull();
    expect(afterClear.savedCities.map((c) => c.name)).toEqual(['上海']);

    await new Promise((r) => setTimeout(r, 50));
    sseAbort.abort();
    await ssePromise;

    const sseText = sseChunks.join('');
    expect(sseText).toContain('"temp":23');
  });
});
