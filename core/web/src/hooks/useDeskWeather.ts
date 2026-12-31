import { useCallback, useEffect, useRef, useState } from 'react';
import {
  WEATHER_REFRESH_INTERVAL_MS,
  citySchema,
  clearHostWeather,
  fetchHostWeather,
  isSameWeatherCity,
  locateCity,
  mergeSavedWeatherCities,
  refreshHostWeather,
  removeSavedHostWeatherCity,
  removeSavedWeatherCityFromList,
  saveHostWeather,
  type City,
  type DeskWeatherApiResponse,
  type Weather
} from '../utils/weather.js';

const legacyPreferenceKey = 'czero.desk.weather';
type Preference = City | 'auto' | null;

function readLegacyPreference(): Preference {
  try {
    const saved = localStorage.getItem(legacyPreferenceKey);
    if (saved === 'auto') return 'auto';
    return saved ? citySchema.parse(JSON.parse(saved)) : null;
  } catch {
    return null;
  }
}

function clearLegacyPreference(): void {
  try {
    localStorage.removeItem(legacyPreferenceKey);
  } catch {
    // Storage may be disabled.
  }
}

export function useDeskWeather(active: boolean, weatherTick = 0) {
  const [weather, setWeather] = useState<Weather>();
  const [activeCity, setActiveCity] = useState<City | null>(null);
  const [savedCities, setSavedCities] = useState<City[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preference, setPreference] = useState<Preference>(null);
  const request = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const nextUpdate = useRef(0);
  const legacyChecked = useRef(false);

  const applyServerState = useCallback((state: DeskWeatherApiResponse) => {
    const nextActiveCity = state.mode && state.city ? state.city : null;
    const nextPreference: Preference =
      state.mode === 'auto'
        ? 'auto'
        : state.mode === 'city' && state.city
          ? state.city
          : null;
    const nextSavedCities = mergeSavedWeatherCities(
      state.savedCities ?? [],
      nextActiveCity
    );
    const validWeather =
      state.weather && Date.now() < state.weather.midnight ? state.weather : undefined;

    setPreference(nextPreference);
    setActiveCity(nextActiveCity);
    setSavedCities(nextSavedCities);
    setWeather(validWeather);
    setError(state.refreshError ?? '');

    if (nextPreference !== null) {
      clearLegacyPreference();
    }

    if (validWeather && !state.stale) {
      nextUpdate.current = Math.min(
        validWeather.fetchedAt + WEATHER_REFRESH_INTERVAL_MS,
        validWeather.midnight
      );
    } else if (nextPreference !== null) {
      nextUpdate.current = Date.now() + 5 * 60_000;
    } else {
      nextUpdate.current = 0;
    }
  }, []);

  const syncFromHost = useCallback(
    async (options?: { allowLegacyMigration?: boolean }) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const { signal } = controller;
      const gen = ++generation.current;

      try {
        const state = await fetchHostWeather(signal);
        if (signal.aborted || generation.current !== gen || !state) return;

        if (state.mode === null && options?.allowLegacyMigration && !legacyChecked.current) {
          legacyChecked.current = true;
          const legacy = readLegacyPreference();
          if (legacy) {
            if (legacy === 'auto') {
              // A saved preference is not permission to prompt again on reload.
              const permission = await navigator.permissions
                ?.query({ name: 'geolocation' })
                .catch(() => null);
              if (signal.aborted || generation.current !== gen) return;
              if (permission?.state === 'denied') {
                setPreference(null);
                setWeather(undefined);
                setError('定位未获授权，请重新定位或手动选城市。');
                return;
              }
              if (permission?.state !== 'granted') {
                applyServerState(state);
                return;
              }
              setBusy(true);
              try {
                const city = await locateCity(signal);
                if (signal.aborted || generation.current !== gen) return;
                const migrated = await saveHostWeather('auto', city, signal);
                if (signal.aborted || generation.current !== gen) return;
                applyServerState(migrated);
                return;
              } catch (err) {
                if (signal.aborted || generation.current !== gen) return;
                setError(
                  err instanceof Error ? err.message : '天气更新失败，请检查网络后重试。'
                );
                return;
              } finally {
                if (!signal.aborted && generation.current === gen) setBusy(false);
              }
            } else {
              setBusy(true);
              try {
                const migrated = await saveHostWeather('city', legacy, signal);
                if (signal.aborted || generation.current !== gen) return;
                applyServerState(migrated);
                return;
              } catch {
                if (signal.aborted || generation.current !== gen) return;
                setError('天气更新失败，请检查网络后重试。');
                nextUpdate.current = Date.now() + 5 * 60_000;
                return;
              } finally {
                if (!signal.aborted && generation.current === gen) setBusy(false);
              }
            }
          }
        }

        if (state.mode !== null) {
          legacyChecked.current = true;
        }
        applyServerState(state);
      } catch {
        if (signal.aborted || generation.current !== gen) return;
        nextUpdate.current = Date.now() + 5 * 60_000;
      }
    },
    [applyServerState]
  );

  const select = useCallback(
    async (source: City | 'auto') => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const { signal } = controller;
      const gen = ++generation.current;
      setBusy(true);
      setError('');
      let locating = source === 'auto';
      try {
        const city = source === 'auto' ? await locateCity(signal) : source;
        signal.throwIfAborted();
        locating = false;
        const saved = await saveHostWeather(
          source === 'auto' ? 'auto' : 'city',
          city,
          signal
        );
        if (signal.aborted || generation.current !== gen) return;
        legacyChecked.current = true;
        applyServerState(saved);
      } catch (err) {
        if (signal.aborted || generation.current !== gen) return;
        setError(
          locating && err instanceof Error
            ? err.message
            : '天气更新失败，请检查网络后重试。'
        );
        nextUpdate.current = Date.now() + 5 * 60_000;
      } finally {
        if (!signal.aborted && generation.current === gen) setBusy(false);
      }
    },
    [applyServerState]
  );

  const refresh = useCallback(async () => {
    if (!preference) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const gen = ++generation.current;
    setBusy(true);
    setError('');
    try {
      const updated = await refreshHostWeather(signal);
      if (signal.aborted || generation.current !== gen) return;
      applyServerState(updated);
    } catch {
      if (signal.aborted || generation.current !== gen) return;
      setError('天气更新失败，请检查网络后重试。');
      nextUpdate.current = Date.now() + 5 * 60_000;
    } finally {
      if (!signal.aborted && generation.current === gen) setBusy(false);
    }
  }, [preference, applyServerState]);

  const clear = useCallback(() => {
    request.current?.abort();
    const gen = ++generation.current;
    legacyChecked.current = true;
    clearLegacyPreference();
    setPreference(null);
    setActiveCity(null);
    setWeather(undefined);
    setBusy(false);
    setError('');
    nextUpdate.current = 0;
    void clearHostWeather()
      .then((cleared) => {
        if (generation.current !== gen || !cleared) return;
        setSavedCities(mergeSavedWeatherCities(cleared.savedCities ?? []));
      })
      .catch(() => undefined);
  }, []);

  const removeSavedCity = useCallback(
    async (city: City) => {
      if (activeCity && isSameWeatherCity(activeCity, city)) return;
      const gen = generation.current;
      setSavedCities((prev) => removeSavedWeatherCityFromList(prev, city));
      try {
        const updated = await removeSavedHostWeatherCity(city);
        if (generation.current !== gen) return;
        setSavedCities(
          mergeSavedWeatherCities(
            updated.savedCities ?? [],
            updated.mode && updated.city ? updated.city : null
          )
        );
      } catch {
        if (generation.current !== gen) return;
        void syncFromHost({ allowLegacyMigration: false });
      }
    },
    [activeCity, syncFromHost]
  );

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!active) return;
    void syncFromHost({ allowLegacyMigration: weatherTick === 0 });
  }, [active, weatherTick, syncFromHost]);

  useEffect(() => {
    if (!active || !preference || busy) return;
    let disposed = false;
    const checkDue = () => {
      if (disposed || document.hidden) return;
      const expired = weather && Date.now() >= weather.midnight;
      if (expired) setWeather(undefined);
      if (Date.now() < nextUpdate.current) return;
      void syncFromHost({ allowLegacyMigration: false });
    };
    const timer = window.setInterval(checkDue, 60_000);
    document.addEventListener('visibilitychange', checkDue);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', checkDue);
    };
  }, [active, preference, busy, weather, syncFromHost]);

  return {
    weather,
    activeCity,
    savedCities,
    error,
    busy,
    preference,
    clear,
    select,
    refresh,
    removeSavedCity
  };
}
