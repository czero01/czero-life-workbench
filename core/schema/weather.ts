import { z } from 'zod';

export const WeatherSkySchema = z.enum([
  'sun',
  'night',
  'cloud',
  'rain',
  'storm',
  'snow',
  'fog',
  'wind'
]);

export type Sky = z.infer<typeof WeatherSkySchema>;

const CONDITIONS: Partial<Record<number, [string, Sky]>> = {
  0: ['晴', 'sun'],
  1: ['晴间多云', 'sun'],
  2: ['多云', 'cloud'],
  3: ['阴', 'cloud'],
  45: ['雾', 'fog'],
  48: ['雾凇', 'fog'],
  51: ['毛毛雨', 'rain'],
  53: ['毛毛雨', 'rain'],
  55: ['毛毛雨', 'rain'],
  56: ['冻毛毛雨', 'rain'],
  57: ['冻毛毛雨', 'rain'],
  61: ['小雨', 'rain'],
  63: ['中雨', 'rain'],
  65: ['大雨', 'rain'],
  66: ['冻雨', 'rain'],
  67: ['冻雨', 'rain'],
  71: ['小雪', 'snow'],
  73: ['中雪', 'snow'],
  75: ['大雪', 'snow'],
  77: ['雪粒', 'snow'],
  80: ['阵雨', 'rain'],
  81: ['阵雨', 'rain'],
  82: ['强阵雨', 'rain'],
  85: ['阵雪', 'snow'],
  86: ['强阵雪', 'snow'],
  95: ['雷雨', 'storm'],
  96: ['雷雨伴冰雹', 'storm'],
  97: ['强雷雨', 'storm'],
  99: ['雷雨伴冰雹', 'storm']
};

export function condition(code: number, day = true, wind = 0) {
  const [label, sky] = CONDITIONS[code] ?? ['天气未知', undefined];
  if ((sky === 'sun' || sky === 'cloud') && wind >= 39) {
    return { label: label + ' · 大风', sky: 'wind' as const };
  }
  return { label, sky: sky === 'sun' && !day ? ('night' as const) : sky };
}

export const WEATHER_REFRESH_INTERVAL_MS = 60 * 60_000;
export const MAX_SAVED_WEATHER_CITIES = 8;

export function roundWeatherCoordinate(value: number): number {
  return +value.toFixed(2);
}

export function normalizeCitySearchQuery(name: string): string {
  return name.trim().replace(/^(\p{Script=Han}{2,})市$/u, '$1');
}

export const weatherCoordinateSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180)
});

export const citySchema = weatherCoordinateSchema.extend({
  name: z.string().trim().min(1).max(120)
});

export type City = z.infer<typeof citySchema>;

export function normalizeWeatherCity(city: City): City {
  return {
    name: city.name.trim(),
    latitude: roundWeatherCoordinate(city.latitude),
    longitude: roundWeatherCoordinate(city.longitude)
  };
}

export function isSameWeatherCity(a: City, b: City): boolean {
  const latA = roundWeatherCoordinate(a.latitude);
  const lonA = roundWeatherCoordinate(a.longitude);
  const latB = roundWeatherCoordinate(b.latitude);
  const lonB = roundWeatherCoordinate(b.longitude);
  if (Math.abs(latA - latB) < 0.005 && Math.abs(lonA - lonB) < 0.005) {
    return true;
  }
  const nameA = normalizeCitySearchQuery(a.name).toLowerCase();
  const nameB = normalizeCitySearchQuery(b.name).toLowerCase();
  if (nameA && nameA !== '当前位置' && nameA === nameB) {
    return true;
  }
  return false;
}

export function mergeSavedWeatherCities(
  existing: readonly City[],
  nextCity?: City | null
): City[] {
  const merged: City[] = [];
  const pushUnique = (candidate: City) => {
    const normalized = normalizeWeatherCity(candidate);
    if (!normalized.name) return;
    if (merged.some((item) => isSameWeatherCity(item, normalized))) return;
    merged.push(normalized);
  };

  if (nextCity) {
    pushUnique(nextCity);
  }
  for (const item of existing) {
    pushUnique(item);
    if (merged.length >= MAX_SAVED_WEATHER_CITIES) {
      break;
    }
  }
  return merged.slice(0, MAX_SAVED_WEATHER_CITIES);
}

export function removeSavedWeatherCityFromList(
  existing: readonly City[],
  target: City
): City[] {
  const normalizedTarget = normalizeWeatherCity(target);
  return existing
    .map(normalizeWeatherCity)
    .filter((item) => !isSameWeatherCity(item, normalizedTarget));
}

export const citySearchResultSchema = citySchema.extend({
  admin1: z.string().optional(),
  admin2: z.string().optional(),
  country: z.string().optional()
});

export type CitySearchResult = z.infer<typeof citySearchResultSchema>;

export const openMeteoSearchSchema = z.object({
  results: z.array(citySearchResultSchema).default([])
});

export const openMeteoForecastSchema = z.object({
  utc_offset_seconds: z.number().finite(),
  current: z.object({
    temperature_2m: z.number().finite(),
    weather_code: z.number().int(),
    is_day: z.union([z.literal(0), z.literal(1)]),
    wind_speed_10m: z.number().finite(),
    time: z.string().min(16)
  }),
  daily: z.object({
    time: z.tuple([z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]),
    weather_code: z.tuple([z.number()]),
    temperature_2m_min: z.tuple([z.number().finite()]),
    temperature_2m_max: z.tuple([z.number().finite()])
  })
});

export const weatherSnapshotSchema = z.object({
  city: citySchema,
  label: z.string().min(1).max(60),
  sky: WeatherSkySchema.optional(),
  temp: z.number().int(),
  today: z.string().min(1).max(60),
  min: z.number().int(),
  max: z.number().int(),
  time: z.string().min(4).max(16),
  midnight: z.number().finite(),
  fetchedAt: z.number().finite()
});

export type WeatherSnapshot = z.infer<typeof weatherSnapshotSchema>;

export const weatherModeSchema = z.enum(['auto', 'city']);
export type WeatherMode = z.infer<typeof weatherModeSchema>;

export const deskWeatherStateSchema = z.object({
  mode: weatherModeSchema.nullable().default(null),
  city: citySchema.nullable().default(null),
  savedCities: z.array(citySchema).max(MAX_SAVED_WEATHER_CITIES).default([]),
  weather: weatherSnapshotSchema.nullable().default(null),
  updatedAt: z.string().nullable().default(null)
});

export type DeskWeatherState = z.infer<typeof deskWeatherStateSchema>;

export const CAT_CURSOR_COATS = [
  'black',
  'orange',
  'tuxedo',
  'white',
  'gray',
  'ragdoll',
  'calico',
  'golden-shaded',
  'silver-shaded',
  'siamese',
  'abyssinian',
  'black-tabby'
] as const;

export const catCursorCoatSchema = z.enum(CAT_CURSOR_COATS);
export type CatCursorCoat = z.infer<typeof catCursorCoatSchema>;

export const CAT_CURSOR_POINTER_MODES = ['off', 'dot', 'laser'] as const;
export const catCursorPointerModeSchema = z.enum(CAT_CURSOR_POINTER_MODES);
export type CatCursorPointerMode = z.infer<typeof catCursorPointerModeSchema>;

export const DEFAULT_CAT_CURSOR_PREFERENCES = {
  enabled: true,
  coat: 'black' as CatCursorCoat,
  scale: 1,
  pointerMode: 'off' as CatCursorPointerMode,
  napWhileTyping: true,
  interactivePlay: true,
  synergyBubbles: true,
  soundEnabled: false,
  soundVolume: 0.6
} as const;

export const catCursorPreferencesSchema = z
  .object({
    enabled: z.boolean().default(DEFAULT_CAT_CURSOR_PREFERENCES.enabled),
    coat: catCursorCoatSchema.default(DEFAULT_CAT_CURSOR_PREFERENCES.coat),
    scale: z.number().finite().min(0.6).max(1.6).default(DEFAULT_CAT_CURSOR_PREFERENCES.scale),
    pointerMode: catCursorPointerModeSchema.default(DEFAULT_CAT_CURSOR_PREFERENCES.pointerMode),
    napWhileTyping: z.boolean().default(DEFAULT_CAT_CURSOR_PREFERENCES.napWhileTyping),
    interactivePlay: z.boolean().default(DEFAULT_CAT_CURSOR_PREFERENCES.interactivePlay),
    synergyBubbles: z.boolean().default(DEFAULT_CAT_CURSOR_PREFERENCES.synergyBubbles),
    soundEnabled: z.boolean().default(DEFAULT_CAT_CURSOR_PREFERENCES.soundEnabled),
    soundVolume: z
      .number()
      .finite()
      .min(0)
      .max(1)
      .default(DEFAULT_CAT_CURSOR_PREFERENCES.soundVolume)
  })
  .passthrough();

export type CatCursorPreferences = z.infer<typeof catCursorPreferencesSchema>;

export const catCursorPreferencesPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    coat: catCursorCoatSchema.optional(),
    scale: z.number().finite().min(0.6).max(1.6).optional(),
    pointerMode: catCursorPointerModeSchema.optional(),
    napWhileTyping: z.boolean().optional(),
    interactivePlay: z.boolean().optional(),
    synergyBubbles: z.boolean().optional(),
    soundEnabled: z.boolean().optional(),
    soundVolume: z.number().finite().min(0).max(1).optional()
  })
  .strict();

export type CatCursorPreferencesPatch = z.infer<typeof catCursorPreferencesPatchSchema>;

export const deskPreferencesSchema = z
  .object({
    sidebarChecklists: z
      .array(z.string().trim().min(1).max(160))
      .max(12)
      .nullable()
      .default(null),
    catCursor: catCursorPreferencesSchema.default({ ...DEFAULT_CAT_CURSOR_PREFERENCES }),
    updatedAt: z.string().nullable().default(null)
  })
  .passthrough();

export type DeskPreferences = z.infer<typeof deskPreferencesSchema>;

export function parseOpenMeteoForecast(
  city: City,
  rawData: unknown,
  nowMs: number = Date.now()
): WeatherSnapshot {
  const { current, daily, utc_offset_seconds } = openMeteoForecastSchema.parse(rawData);
  const midnight =
    Date.parse(daily.time[0] + 'T00:00:00Z') + 86_400_000 - utc_offset_seconds * 1000;
  if (!Number.isFinite(midnight) || midnight <= nowMs) {
    throw new Error('预报已过期');
  }
  const normalizedCity: City = {
    name: city.name.trim(),
    latitude: roundWeatherCoordinate(city.latitude),
    longitude: roundWeatherCoordinate(city.longitude)
  };
  return {
    city: normalizedCity,
    ...condition(current.weather_code, !!current.is_day, current.wind_speed_10m),
    temp: Math.round(current.temperature_2m),
    today: condition(daily.weather_code[0]).label,
    min: Math.round(daily.temperature_2m_min[0]),
    max: Math.round(daily.temperature_2m_max[0]),
    time: current.time.slice(11, 16),
    midnight,
    fetchedAt: nowMs
  };
}
