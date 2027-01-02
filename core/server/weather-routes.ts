import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { atomicWriteJson, resolveSafeChild, withSpaceLock } from '../schema/paths.js';
import {
  type City,
  type CitySearchResult,
  type DeskWeatherState,
  type WeatherSnapshot,
  WEATHER_REFRESH_INTERVAL_MS,
  citySchema,
  deskWeatherStateSchema,
  isSameWeatherCity,
  mergeSavedWeatherCities,
  normalizeCitySearchQuery,
  normalizeWeatherCity,
  openMeteoSearchSchema,
  parseOpenMeteoForecast,
  removeSavedWeatherCityFromList,
  roundWeatherCoordinate,
  weatherCoordinateSchema,
  weatherModeSchema
} from '../schema/weather.js';
import {
  assertLocalOrLanRequest,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';

export const DESK_WEATHER_FILENAME = 'desk-weather.json';
export const WEATHER_TTL_MS = WEATHER_REFRESH_INTERVAL_MS;
const WEATHER_FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_BACKGROUND_CHECK_INTERVAL_MS = 60_000;
const DEFAULT_BACKGROUND_RETRY_DELAY_MS = 5 * 60_000;

const PutWeatherBodySchema = z.object({
  mode: weatherModeSchema,
  city: citySchema
});

const RefreshWeatherBodySchema = z
  .object({
    city: citySchema.optional()
  })
  .optional();

const ReverseGeocodeSchema = z.object({
  city: z.string().optional(),
  locality: z.string().optional(),
  principalSubdivision: z.string().optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional()
});

export interface CreateWeatherRouteHandlerOptions {
  spaceDir: string;
  broadcastEvent: (eventName: string, data: unknown) => void;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  weatherFetch?: typeof fetch;
  now?: () => number;
  refreshIntervalMs?: number;
  backgroundCheckIntervalMs?: number;
  backgroundRetryDelayMs?: number;
}

export interface WeatherRouteHandler {
  handleRequest: (
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    pathname: string,
    searchParams: URLSearchParams
  ) => Promise<boolean>;
  refreshIfDue: () => Promise<DeskWeatherState | null>;
  startBackgroundRefresh: () => void;
  stopBackgroundRefresh: () => void;
}

const EMPTY_WEATHER_STATE: DeskWeatherState = {
  mode: null,
  city: null,
  savedCities: [],
  weather: null,
  updatedAt: null
};

async function readPersistedWeatherState(spaceDir: string): Promise<DeskWeatherState> {
  const filePath = resolveSafeChild(spaceDir, DESK_WEATHER_FILENAME);
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = deskWeatherStateSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return { ...EMPTY_WEATHER_STATE };
    }
    const normalizedCity = parsed.data.city ? normalizeWeatherCity(parsed.data.city) : null;
    const savedCities = mergeSavedWeatherCities(parsed.data.savedCities, normalizedCity);
    if (!parsed.data.mode || !normalizedCity) {
      return {
        mode: null,
        city: null,
        savedCities,
        weather: null,
        updatedAt: parsed.data.updatedAt
      };
    }
    return {
      mode: parsed.data.mode,
      city: normalizedCity,
      savedCities,
      weather: parsed.data.weather,
      updatedAt: parsed.data.updatedAt
    };
  } catch {
    return { ...EMPTY_WEATHER_STATE };
  }
}

async function writePersistedWeatherState(
  spaceDir: string,
  state: DeskWeatherState
): Promise<void> {
  const filePath = resolveSafeChild(spaceDir, DESK_WEATHER_FILENAME);
  await atomicWriteJson(filePath, state);
}

async function deletePersistedWeatherState(spaceDir: string): Promise<void> {
  const filePath = resolveSafeChild(spaceDir, DESK_WEATHER_FILENAME);
  await fs.rm(filePath, { force: true });
}

export function createWeatherRouteHandler(
  options: CreateWeatherRouteHandlerOptions
): WeatherRouteHandler {
  const { spaceDir, broadcastEvent, resolveRemoteAddress } = options;
  const getNow = options.now ?? (() => Date.now());
  const getFetch = () => options.weatherFetch ?? globalThis.fetch.bind(globalThis);
  const refreshIntervalMs = options.refreshIntervalMs ?? WEATHER_TTL_MS;
  const backgroundCheckIntervalMs =
    options.backgroundCheckIntervalMs ?? DEFAULT_BACKGROUND_CHECK_INTERVAL_MS;
  const backgroundRetryDelayMs =
    options.backgroundRetryDelayMs ?? DEFAULT_BACKGROUND_RETRY_DELAY_MS;

  let mutationGeneration = 0;
  let inFlightRefresh: {
    key: string;
    generation: number;
    promise: Promise<WeatherSnapshot>;
  } | null = null;
  let backgroundTimer: NodeJS.Timeout | null = null;
  let backgroundRunning = false;
  let nextBackgroundRetryAt = 0;

  function isFreshWeather(weather: WeatherSnapshot | null, nowMs: number): boolean {
    if (!weather) return false;
    if (nowMs >= weather.midnight) return false;
    return nowMs - weather.fetchedAt < refreshIntervalMs;
  }

  async function fetchUpstreamJson(
    endpoint: string,
    params: Record<string, string>
  ): Promise<unknown> {
    const fetcher = getFetch();
    const response = await fetcher(endpoint + '?' + new URLSearchParams(params), {
      signal: AbortSignal.timeout(WEATHER_FETCH_TIMEOUT_MS),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store'
    });
    if (!response.ok) {
      throw new Error('天气服务暂不可用');
    }
    return response.json();
  }

  async function fetchForecastFromUpstream(city: City): Promise<WeatherSnapshot> {
    const normalized = normalizeWeatherCity(city);
    const data = await fetchUpstreamJson('https://api.open-meteo.com/v1/forecast', {
      latitude: normalized.latitude.toFixed(2),
      longitude: normalized.longitude.toFixed(2),
      current: 'temperature_2m,weather_code,is_day,wind_speed_10m',
      daily: 'temperature_2m_max,temperature_2m_min,weather_code',
      timezone: 'auto',
      forecast_days: '1'
    });
    return parseOpenMeteoForecast(normalized, data, getNow());
  }

  async function searchCitiesFromUpstream(query: string): Promise<CitySearchResult[]> {
    const data = await fetchUpstreamJson('https://geocoding-api.open-meteo.com/v1/search', {
      name: normalizeCitySearchQuery(query),
      count: '5',
      language: 'zh'
    });
    return openMeteoSearchSchema.parse(data).results;
  }

  async function reverseGeocodeFromUpstream(
    latitude: number,
    longitude: number
  ): Promise<string> {
    try {
      const data = await fetchUpstreamJson(
        'https://api.bigdatacloud.net/data/reverse-geocode-client',
        {
          latitude: String(roundWeatherCoordinate(latitude)),
          longitude: String(roundWeatherCoordinate(longitude)),
          localityLanguage: 'zh'
        }
      );
      const parsed = ReverseGeocodeSchema.parse(data);
      return parsed.city?.trim() || parsed.locality?.trim() || '当前位置';
    } catch {
      return '当前位置';
    }
  }

  async function locateApproximateCityByIp(): Promise<City> {
    const data = await fetchUpstreamJson(
      'https://api.bigdatacloud.net/data/reverse-geocode-client',
      { localityLanguage: 'zh' }
    );
    const parsed = ReverseGeocodeSchema.parse(data);
    const coords = weatherCoordinateSchema.parse({
      latitude: parsed.latitude,
      longitude: parsed.longitude
    });
    const name =
      parsed.city?.trim() ||
      parsed.locality?.trim() ||
      parsed.principalSubdivision?.trim() ||
      '当前位置';
    return {
      name,
      latitude: roundWeatherCoordinate(coords.latitude),
      longitude: roundWeatherCoordinate(coords.longitude)
    };
  }

  async function refreshWeatherForState(
    current: DeskWeatherState,
    cityOverride?: City
  ): Promise<{ state: DeskWeatherState; updated: boolean }> {
    const targetCity = cityOverride ? normalizeWeatherCity(cityOverride) : current.city;
    if (!current.mode || !targetCity) {
      return { state: current, updated: false };
    }

    const gen = mutationGeneration;
    const key = `${targetCity.name}:${targetCity.latitude.toFixed(2)},${targetCity.longitude.toFixed(2)}`;
    let promise: Promise<WeatherSnapshot>;
    if (
      !cityOverride &&
      inFlightRefresh &&
      inFlightRefresh.generation === gen &&
      inFlightRefresh.key === key
    ) {
      promise = inFlightRefresh.promise;
    } else {
      promise = fetchForecastFromUpstream(targetCity);
      const tracked = { key, generation: gen, promise };
      inFlightRefresh = tracked;
      void promise.finally(() => {
        if (inFlightRefresh === tracked) {
          inFlightRefresh = null;
        }
      });
    }

    const snapshot = await promise;
    if (mutationGeneration !== gen) {
      const latest = await readPersistedWeatherState(spaceDir);
      return { state: latest, updated: false };
    }

    let persisted: DeskWeatherState | null = null;
    await withSpaceLock(spaceDir, async () => {
      if (mutationGeneration !== gen) {
        return;
      }
      const latestOnDisk = await readPersistedWeatherState(spaceDir);
      if (!latestOnDisk.mode || !latestOnDisk.city) {
        return;
      }
      const nextState: DeskWeatherState = {
        mode: latestOnDisk.mode,
        city: targetCity,
        savedCities: mergeSavedWeatherCities(latestOnDisk.savedCities, targetCity),
        weather: snapshot,
        updatedAt: new Date(getNow()).toISOString()
      };
      await writePersistedWeatherState(spaceDir, nextState);
      persisted = nextState;
    });

    if (persisted) {
      nextBackgroundRetryAt = 0;
      broadcastEvent('weather-updated', persisted);
      return { state: persisted, updated: true };
    }

    const latest = await readPersistedWeatherState(spaceDir);
    return { state: latest, updated: false };
  }

  async function refreshIfDue(): Promise<DeskWeatherState | null> {
    const stored = await readPersistedWeatherState(spaceDir);
    if (!stored.mode || !stored.city) {
      return null;
    }
    const nowMs = getNow();
    if (isFreshWeather(stored.weather, nowMs)) {
      return stored;
    }
    if (nextBackgroundRetryAt > nowMs) {
      return stored;
    }
    try {
      const { state } = await refreshWeatherForState(stored);
      return state;
    } catch {
      nextBackgroundRetryAt = getNow() + backgroundRetryDelayMs;
      return null;
    }
  }

  function runBackgroundTick(): void {
    if (backgroundRunning) return;
    backgroundRunning = true;
    void refreshIfDue()
      .catch(() => undefined)
      .finally(() => {
        backgroundRunning = false;
      });
  }

  function startBackgroundRefresh(): void {
    if (backgroundTimer) return;
    runBackgroundTick();
    backgroundTimer = setInterval(() => {
      runBackgroundTick();
    }, backgroundCheckIntervalMs);
    backgroundTimer.unref?.();
  }

  function stopBackgroundRefresh(): void {
    if (backgroundTimer) {
      clearInterval(backgroundTimer);
      backgroundTimer = null;
    }
  }

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    pathname: string,
    searchParams: URLSearchParams
  ): Promise<boolean> => {
    if (pathname !== '/api/weather' && !pathname.startsWith('/api/weather/')) {
      return false;
    }

    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }

    // GET /api/weather
    if (method === 'GET' && pathname === '/api/weather') {
      const stored = await readPersistedWeatherState(spaceDir);
      if (!stored.mode || !stored.city) {
        sendJson(res, 200, { ok: true, ...stored });
        return true;
      }

      const nowMs = getNow();
      if (isFreshWeather(stored.weather, nowMs)) {
        sendJson(res, 200, { ok: true, ...stored });
        return true;
      }

      try {
        const { state } = await refreshWeatherForState(stored);
        sendJson(res, 200, { ok: true, ...state });
      } catch {
        const expired = !stored.weather || nowMs >= stored.weather.midnight;
        sendJson(res, 200, {
          ok: true,
          mode: stored.mode,
          city: stored.city,
          savedCities: stored.savedCities,
          weather: expired ? null : stored.weather,
          updatedAt: stored.updatedAt,
          stale: true,
          refreshError: '天气更新失败，请检查网络后重试。'
        });
      }
      return true;
    }

    // PUT /api/weather
    if (method === 'PUT' && pathname === '/api/weather') {
      const body = await readJsonBody(req);
      const parsed = PutWeatherBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
          issues: parsed.error.issues
        });
        return true;
      }

      const normalizedCity = normalizeWeatherCity(parsed.data.city);
      const gen = ++mutationGeneration;
      inFlightRefresh = null;
      nextBackgroundRetryAt = 0;

      let snapshot: WeatherSnapshot | null = null;
      let fetchFailed = false;
      try {
        snapshot = await fetchForecastFromUpstream(normalizedCity);
      } catch {
        fetchFailed = true;
      }

      if (mutationGeneration !== gen) {
        const latest = await readPersistedWeatherState(spaceDir);
        sendJson(res, 200, { ok: true, ...latest });
        return true;
      }

      let saved: DeskWeatherState | null = null;
      const nowMs = getNow();
      await withSpaceLock(spaceDir, async () => {
        if (mutationGeneration !== gen) {
          return;
        }
        const existing = await readPersistedWeatherState(spaceDir);
        const savedCities = mergeSavedWeatherCities(existing.savedCities, normalizedCity);
        const reusableWeather =
          fetchFailed &&
          existing.weather &&
          existing.city &&
          isSameWeatherCity(existing.city, normalizedCity) &&
          nowMs < existing.weather.midnight
            ? existing.weather
            : null;
        const nextState: DeskWeatherState = {
          mode: parsed.data.mode,
          city: normalizedCity,
          savedCities,
          weather: snapshot ?? reusableWeather,
          updatedAt: new Date(nowMs).toISOString()
        };
        await writePersistedWeatherState(spaceDir, nextState);
        saved = nextState;
      });

      if (saved) {
        broadcastEvent('weather-updated', saved);
        if (fetchFailed) {
          nextBackgroundRetryAt = getNow() + backgroundRetryDelayMs;
          sendJson(res, 200, {
            ok: true,
            ...(saved as DeskWeatherState),
            stale: true,
            refreshError: '已记住该地点，但天气暂时拉取失败，稍后会自动重试。'
          });
        } else {
          sendJson(res, 200, { ok: true, ...(saved as DeskWeatherState) });
        }
      } else {
        const latest = await readPersistedWeatherState(spaceDir);
        sendJson(res, 200, { ok: true, ...latest });
      }
      return true;
    }

    // POST /api/weather/refresh
    if (method === 'POST' && pathname === '/api/weather/refresh') {
      const rawBody = await readJsonBody(req);
      const parsed = RefreshWeatherBodySchema.safeParse(
        rawBody && typeof rawBody === 'object' && Object.keys(rawBody).length > 0
          ? rawBody
          : undefined
      );
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
          issues: parsed.error.issues
        });
        return true;
      }

      const stored = await readPersistedWeatherState(spaceDir);
      if (!stored.mode || (!stored.city && !parsed.data?.city)) {
        sendError(res, 400, 'WEATHER_NOT_CONFIGURED', '尚未配置天气城市，请先定位或选择城市。');
        return true;
      }

      nextBackgroundRetryAt = 0;
      try {
        const { state } = await refreshWeatherForState(stored, parsed.data?.city);
        sendJson(res, 200, { ok: true, ...state });
      } catch {
        sendError(res, 502, 'WEATHER_UPSTREAM_ERROR', '天气更新失败，请检查网络后重试。');
      }
      return true;
    }

    // DELETE /api/weather
    if (method === 'DELETE' && pathname === '/api/weather') {
      mutationGeneration += 1;
      inFlightRefresh = null;
      nextBackgroundRetryAt = 0;

      let nextState: DeskWeatherState = { ...EMPTY_WEATHER_STATE };
      await withSpaceLock(spaceDir, async () => {
        const existing = await readPersistedWeatherState(spaceDir);
        const retainedCities = mergeSavedWeatherCities(existing.savedCities);
        if (retainedCities.length > 0) {
          nextState = {
            mode: null,
            city: null,
            savedCities: retainedCities,
            weather: null,
            updatedAt: new Date(getNow()).toISOString()
          };
          await writePersistedWeatherState(spaceDir, nextState);
        } else {
          await deletePersistedWeatherState(spaceDir);
        }
      });

      broadcastEvent('weather-updated', nextState);
      sendJson(res, 200, { ok: true, ...nextState });
      return true;
    }

    // DELETE /api/weather/cities?name=...&latitude=...&longitude=...
    if (method === 'DELETE' && pathname === '/api/weather/cities') {
      const rawName = (searchParams.get('name') ?? '').trim();
      const rawLat = searchParams.get('latitude');
      const rawLon = searchParams.get('longitude');
      const parsedCity = citySchema.safeParse({
        name: rawName,
        latitude: rawLat !== null && rawLat !== '' ? Number(rawLat) : Number.NaN,
        longitude: rawLon !== null && rawLon !== '' ? Number(rawLon) : Number.NaN
      });
      if (!parsedCity.success) {
        sendError(res, 400, 'VALIDATION_ERROR', '请提供有效的城市信息。', {
          issues: parsedCity.error.issues
        });
        return true;
      }

      const targetCity = normalizeWeatherCity(parsedCity.data);
      let nextState: DeskWeatherState = { ...EMPTY_WEATHER_STATE };
      await withSpaceLock(spaceDir, async () => {
        const existing = await readPersistedWeatherState(spaceDir);
        const isRemovingActive =
          existing.city !== null && isSameWeatherCity(existing.city, targetCity);
        if (isRemovingActive) {
          nextState = existing;
          return;
        }
        const nextSavedCities = removeSavedWeatherCityFromList(
          existing.savedCities,
          targetCity
        );
        if (!existing.mode && !existing.city && nextSavedCities.length === 0) {
          await deletePersistedWeatherState(spaceDir);
          nextState = { ...EMPTY_WEATHER_STATE };
          return;
        }
        nextState = {
          ...existing,
          savedCities: nextSavedCities,
          updatedAt: new Date(getNow()).toISOString()
        };
        await writePersistedWeatherState(spaceDir, nextState);
      });

      broadcastEvent('weather-updated', nextState);
      sendJson(res, 200, { ok: true, ...nextState });
      return true;
    }

    // GET /api/weather/search?q=<city>
    if (method === 'GET' && pathname === '/api/weather/search') {
      const query = (searchParams.get('q') ?? searchParams.get('name') ?? '').trim();
      if (query.length < 1 || query.length > 80) {
        sendError(res, 400, 'VALIDATION_ERROR', '请输入有效的城市名称。');
        return true;
      }

      try {
        const results = await searchCitiesFromUpstream(query);
        sendJson(res, 200, { ok: true, results });
      } catch {
        sendError(res, 502, 'WEATHER_SEARCH_ERROR', '搜索失败，请稍后重试。');
      }
      return true;
    }

    // GET /api/weather/reverse-geocode?latitude=...&longitude=...
    if (method === 'GET' && pathname === '/api/weather/reverse-geocode') {
      const rawLat = searchParams.get('latitude');
      const rawLon = searchParams.get('longitude');
      const coordCheck = weatherCoordinateSchema.safeParse({
        latitude: rawLat !== null && rawLat !== '' ? Number(rawLat) : Number.NaN,
        longitude: rawLon !== null && rawLon !== '' ? Number(rawLon) : Number.NaN
      });
      if (!coordCheck.success) {
        sendError(res, 400, 'VALIDATION_ERROR', '请提供有效的经纬度坐标。');
        return true;
      }

      const name = await reverseGeocodeFromUpstream(
        coordCheck.data.latitude,
        coordCheck.data.longitude
      );
      sendJson(res, 200, {
        ok: true,
        name,
        latitude: roundWeatherCoordinate(coordCheck.data.latitude),
        longitude: roundWeatherCoordinate(coordCheck.data.longitude)
      });
      return true;
    }

    // GET /api/weather/locate -> Desktop fallback approximate city lookup via BigDataCloud
    if (method === 'GET' && pathname === '/api/weather/locate') {
      try {
        const city = await locateApproximateCityByIp();
        sendJson(res, 200, {
          ok: true,
          ...city,
          source: 'ip'
        });
      } catch {
        sendError(
          res,
          502,
          'WEATHER_LOCATE_ERROR',
          '暂时无法自动定位当前城市，请检查网络或手动选城市。'
        );
      }
      return true;
    }

    sendError(res, 404, 'NOT_FOUND', `Weather endpoint ${method} ${pathname} not found.`);
    return true;
  };

  return {
    handleRequest,
    refreshIfDue,
    startBackgroundRefresh,
    stopBackgroundRefresh
  };
}
