import { z } from 'zod';
import { isTauriDesktop } from './desktopBridge.js';
import {
  type City,
  type CitySearchResult,
  type DeskWeatherState,
  type Sky,
  type WeatherMode,
  type WeatherSnapshot,
  WEATHER_REFRESH_INTERVAL_MS,
  citySchema,
  citySearchResultSchema,
  condition,
  deskWeatherStateSchema,
  isSameWeatherCity,
  mergeSavedWeatherCities,
  parseOpenMeteoForecast,
  removeSavedWeatherCityFromList,
  roundWeatherCoordinate,
  weatherCoordinateSchema
} from '../../../schema/weather.js';

export {
  WEATHER_REFRESH_INTERVAL_MS,
  citySchema,
  condition,
  isSameWeatherCity,
  mergeSavedWeatherCities,
  removeSavedWeatherCityFromList,
  type City,
  type CitySearchResult,
  type DeskWeatherState,
  type Sky,
  type WeatherMode
};

export type Weather = WeatherSnapshot;

export interface DeskWeatherApiResponse extends DeskWeatherState {
  stale?: boolean;
  refreshError?: string;
}

const deskWeatherApiResponseSchema = deskWeatherStateSchema.extend({
  ok: z.boolean().optional(),
  stale: z.boolean().optional(),
  refreshError: z.string().optional()
});

const citySearchApiResponseSchema = z.object({
  ok: z.boolean().optional(),
  results: z.array(citySearchResultSchema).default([])
});

const reverseGeocodeApiResponseSchema = z.object({
  ok: z.boolean().optional(),
  name: z.string().trim().min(1).max(120)
});

async function getJson(
  endpoint: string,
  params: Record<string, string>,
  signal: AbortSignal
): Promise<unknown> {
  const response = await fetch(endpoint + '?' + new URLSearchParams(params), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store'
  });
  if (!response.ok) throw new Error('天气服务暂不可用');
  return response.json();
}

async function readHostApiError(response: Response, fallback: string): Promise<string> {
  try {
    const json = (await response.json()) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof json.error === 'string' && json.error.trim()) return json.error;
    if (json.error && typeof json.error === 'object' && json.error.message) {
      return json.error.message;
    }
    if (typeof json.message === 'string' && json.message.trim()) return json.message;
  } catch {
    // ignore non-JSON error body
  }
  return fallback;
}

function isInsecureLanContext(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext === false;
}

export async function fetchHostWeather(
  signal?: AbortSignal
): Promise<DeskWeatherApiResponse | null> {
  const response = await fetch('/api/weather', {
    ...(signal ? { signal } : {}),
    cache: 'no-store',
    headers: { Accept: 'application/json' }
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(await readHostApiError(response, '天气更新失败，请检查网络后重试。'));
  }
  return deskWeatherApiResponseSchema.parse(await response.json());
}

export async function saveHostWeather(
  mode: WeatherMode,
  city: City,
  signal: AbortSignal
): Promise<DeskWeatherApiResponse> {
  const response = await fetch('/api/weather', {
    method: 'PUT',
    signal,
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      mode,
      city: {
        name: city.name.trim(),
        latitude: roundWeatherCoordinate(city.latitude),
        longitude: roundWeatherCoordinate(city.longitude)
      }
    })
  });
  if (!response.ok) {
    throw new Error(await readHostApiError(response, '天气更新失败，请检查网络后重试。'));
  }
  return deskWeatherApiResponseSchema.parse(await response.json());
}

export async function refreshHostWeather(
  signal: AbortSignal,
  city?: City
): Promise<DeskWeatherApiResponse> {
  const response = await fetch('/api/weather/refresh', {
    method: 'POST',
    signal,
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(
      city
        ? {
            city: {
              name: city.name.trim(),
              latitude: roundWeatherCoordinate(city.latitude),
              longitude: roundWeatherCoordinate(city.longitude)
            }
          }
        : {}
    )
  });
  if (!response.ok) {
    throw new Error(await readHostApiError(response, '天气更新失败，请检查网络后重试。'));
  }
  return deskWeatherApiResponseSchema.parse(await response.json());
}

export async function clearHostWeather(): Promise<DeskWeatherApiResponse | null> {
  const response = await fetch('/api/weather', {
    method: 'DELETE',
    cache: 'no-store',
    headers: { Accept: 'application/json' }
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(await readHostApiError(response, '清除天气设置失败。'));
  }
  return deskWeatherApiResponseSchema.parse(await response.json());
}

export async function removeSavedHostWeatherCity(
  city: City
): Promise<DeskWeatherApiResponse> {
  const response = await fetch(
    '/api/weather/cities?' +
      new URLSearchParams({
        name: city.name.trim(),
        latitude: String(roundWeatherCoordinate(city.latitude)),
        longitude: String(roundWeatherCoordinate(city.longitude))
      }),
    {
      method: 'DELETE',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    }
  );
  if (!response.ok) {
    throw new Error(await readHostApiError(response, '移除已记录城市失败。'));
  }
  return deskWeatherApiResponseSchema.parse(await response.json());
}

export async function searchCities(
  name: string,
  signal: AbortSignal
): Promise<CitySearchResult[]> {
  const response = await fetch(
    '/api/weather/search?' + new URLSearchParams({ q: name.trim() }),
    {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    }
  );
  if (!response.ok) {
    throw new Error(await readHostApiError(response, '搜索失败，请稍后重试。'));
  }
  return citySearchApiResponseSchema.parse(await response.json()).results;
}

const locateByHostResponseSchema = z.object({
  ok: z.boolean().optional(),
  name: z.string().trim().min(1).max(120),
  latitude: z.number(),
  longitude: z.number()
});

async function locateCityViaDesktopFallback(signal: AbortSignal): Promise<City> {
  const response = await fetch('/api/weather/locate', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    cache: 'no-store',
    headers: { Accept: 'application/json' }
  });
  if (!response.ok) {
    throw new Error(
      await readHostApiError(
        response,
        '暂时无法自动定位当前城市，请检查网络或手动选城市。'
      )
    );
  }
  const parsed = locateByHostResponseSchema.parse(await response.json());
  const coords = weatherCoordinateSchema.parse({
    latitude: parsed.latitude,
    longitude: parsed.longitude
  });
  return {
    name: parsed.name,
    latitude: roundWeatherCoordinate(coords.latitude),
    longitude: roundWeatherCoordinate(coords.longitude)
  };
}

export async function locateCity(signal: AbortSignal): Promise<City> {
  const inDesktop = isTauriDesktop();
  if (!navigator.geolocation) {
    if (inDesktop) {
      return locateCityViaDesktopFallback(signal);
    }
    throw new Error(
      isInsecureLanContext()
        ? '当前为局域网 HTTP 访问，浏览器限制直接定位；请在电脑端定位（会自动同步到此设备）或手动选城市。'
        : '此环境不支持定位，请使用 HTTPS、localhost 或手动选城市。'
    );
  }
  let coords: GeolocationCoordinates;
  try {
    const position = await new Promise<GeolocationPosition>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        resolve,
        (error) => {
          if (error.code === 1 && isInsecureLanContext()) {
            reject(
              new Error(
                '当前为局域网 HTTP 访问，浏览器限制直接定位；请在电脑端定位（会自动同步到此设备）或手动选城市。'
              )
            );
            return;
          }
          reject(
            new Error(
              error.code === 1
                ? inDesktop
                  ? '系统定位未获授权，请在「系统设置 → 隐私与安全性 → 定位服务」允许 C-Zero LifeOS，或手动选城市。'
                  : '定位未获授权，可在浏览器设置中允许定位，或手动选城市。'
                : '暂时无法定位，请重试或手动选城市。'
            )
          );
        },
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 }
      );
    });
    coords = position.coords;
  } catch (err) {
    signal.throwIfAborted();
    if (inDesktop) {
      // macOS WKWebView over http://127.0.0.1 lacks a browser location prompt; fall back cleanly to approximate city lookup.
      return locateCityViaDesktopFallback(signal);
    }
    throw err;
  }
  signal.throwIfAborted();

  // Only resolve a live browser position. Never send saved or manually selected cities here.
  const point = weatherCoordinateSchema.parse(coords);
  const latitude = roundWeatherCoordinate(point.latitude);
  const longitude = roundWeatherCoordinate(point.longitude);
  let name = '当前位置';
  try {
    const response = await fetch(
      '/api/weather/reverse-geocode?' +
        new URLSearchParams({
          latitude: String(latitude),
          longitude: String(longitude)
        }),
      {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      }
    );
    if (response.ok) {
      const parsed = reverseGeocodeApiResponseSchema.parse(await response.json());
      name = parsed.name || name;
    }
  } catch {
    signal.throwIfAborted(); // City lookup is optional when the forecast is available.
  }
  return { name, latitude, longitude };
}

export async function getWeather(city: City, signal: AbortSignal): Promise<Weather> {
  const data = await getJson(
    'https://api.open-meteo.com/v1/forecast',
    {
      latitude: city.latitude.toFixed(2),
      longitude: city.longitude.toFixed(2),
      current: 'temperature_2m,weather_code,is_day,wind_speed_10m',
      daily: 'temperature_2m_max,temperature_2m_min,weather_code',
      timezone: 'auto',
      forecast_days: '1'
    },
    signal
  );
  return parseOpenMeteoForecast(city, data);
}
