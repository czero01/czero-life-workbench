import { z } from 'zod';

export type Sky = 'sun' | 'night' | 'cloud' | 'rain' | 'storm' | 'snow' | 'fog' | 'wind';

const conditions: Partial<Record<number, [string, Sky]>> = {
  0: ['晴', 'sun'], 1: ['晴间多云', 'sun'], 2: ['多云', 'cloud'], 3: ['阴', 'cloud'],
  45: ['雾', 'fog'], 48: ['雾凇', 'fog'],
  51: ['毛毛雨', 'rain'], 53: ['毛毛雨', 'rain'], 55: ['毛毛雨', 'rain'],
  56: ['冻毛毛雨', 'rain'], 57: ['冻毛毛雨', 'rain'],
  61: ['小雨', 'rain'], 63: ['中雨', 'rain'], 65: ['大雨', 'rain'],
  66: ['冻雨', 'rain'], 67: ['冻雨', 'rain'],
  71: ['小雪', 'snow'], 73: ['中雪', 'snow'], 75: ['大雪', 'snow'], 77: ['雪粒', 'snow'],
  80: ['阵雨', 'rain'], 81: ['阵雨', 'rain'], 82: ['强阵雨', 'rain'],
  85: ['阵雪', 'snow'], 86: ['强阵雪', 'snow'],
  95: ['雷雨', 'storm'], 96: ['雷雨伴冰雹', 'storm'], 97: ['强雷雨', 'storm'], 99: ['雷雨伴冰雹', 'storm']
};

export function condition(code: number, day = true, wind = 0) {
  const [label, sky] = conditions[code] ?? ['天气未知', undefined];
  if ((sky === 'sun' || sky === 'cloud') && wind >= 39) {
    return { label: label + ' · 大风', sky: 'wind' as const };
  }
  return { label, sky: sky === 'sun' && !day ? 'night' as const : sky };
}

const coordinate = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180)
});
export const citySchema = coordinate.extend({ name: z.string().trim().min(1).max(120) });
export type City = z.infer<typeof citySchema>;
const searchSchema = z.object({
  results: z.array(citySchema.extend({ admin1: z.string().optional(), admin2: z.string().optional(),
    country: z.string().optional() })).default([])
});
const forecastSchema = z.object({
  utc_offset_seconds: z.number(),
  current: z.object({
    temperature_2m: z.number(), weather_code: z.number().int(), is_day: z.union([z.literal(0), z.literal(1)]),
    wind_speed_10m: z.number(), time: z.string()
  }),
  daily: z.object({
    time: z.tuple([z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]), weather_code: z.tuple([z.number()]),
    temperature_2m_min: z.tuple([z.number()]), temperature_2m_max: z.tuple([z.number()])
  })
});

async function getJson(endpoint: string, params: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(endpoint + '?' + new URLSearchParams(params), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
  });
  if (!response.ok) throw new Error('天气服务暂不可用');
  return response.json();
}

export async function searchCities(name: string, signal: AbortSignal) {
  const data = await getJson('https://geocoding-api.open-meteo.com/v1/search',
    { name: name.replace(/^(\p{Script=Han}{2,})市$/u, '$1'), count: '5', language: 'zh' }, signal);
  return searchSchema.parse(data).results;
}

export async function locateCity(signal: AbortSignal): Promise<City> {
  if (!navigator.geolocation) throw new Error('此环境不支持定位，请使用 HTTPS、localhost 或手动选城市。');
  const { coords } = await new Promise<GeolocationPosition>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, error => reject(new Error(error.code === 1
      ? '定位未获授权，可在浏览器设置中允许定位，或手动选城市。'
      : '暂时无法定位，请重试或手动选城市。')),
    { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 });
  });
  signal.throwIfAborted();
  // Only resolve a live browser position. Never send saved or manually selected cities here.
  const point = coordinate.parse(coords);
  let name = '当前位置';
  try {
    const data = await getJson('https://api.bigdatacloud.net/data/reverse-geocode-client', {
      latitude: String(point.latitude), longitude: String(point.longitude), localityLanguage: 'zh'
    }, signal);
    const locality = z.object({ city: z.string().optional(), locality: z.string().optional() }).parse(data);
    name = locality.city?.trim() || locality.locality?.trim() || name;
  } catch {
    signal.throwIfAborted(); // City lookup is optional when the forecast is available.
  }
  return { name, latitude: +point.latitude.toFixed(2), longitude: +point.longitude.toFixed(2) };
}

export async function getWeather(city: City, signal: AbortSignal) {
  const data = await getJson('https://api.open-meteo.com/v1/forecast', {
    latitude: city.latitude.toFixed(2), longitude: city.longitude.toFixed(2),
    current: 'temperature_2m,weather_code,is_day,wind_speed_10m',
    daily: 'temperature_2m_max,temperature_2m_min,weather_code', timezone: 'auto', forecast_days: '1'
  }, signal);
  const { current, daily, utc_offset_seconds } = forecastSchema.parse(data);
  const midnight = Date.parse(daily.time[0] + 'T00:00:00Z') + 86_400_000 - utc_offset_seconds * 1000;
  if (!Number.isFinite(midnight) || midnight <= Date.now()) throw new Error('预报已过期');
  return {
    city, ...condition(current.weather_code, !!current.is_day, current.wind_speed_10m),
    temp: Math.round(current.temperature_2m),
    today: condition(daily.weather_code[0]).label,
    min: Math.round(daily.temperature_2m_min[0]), max: Math.round(daily.temperature_2m_max[0]),
    time: current.time.slice(11, 16), midnight
  };
}
export type Weather = Awaited<ReturnType<typeof getWeather>>;
