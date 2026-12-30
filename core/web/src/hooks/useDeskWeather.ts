import { useCallback, useEffect, useRef, useState } from 'react';
import { citySchema, getWeather, locateCity, type City, type Weather } from '../utils/weather.js';

const preferenceKey = 'czero.desk.weather';
type Preference = City | 'auto' | null;

function readPreference(): Preference {
  try {
    const saved = localStorage.getItem(preferenceKey);
    if (saved === 'auto') return 'auto';
    return saved ? citySchema.parse(JSON.parse(saved)) : null;
  } catch { return null; }
}

function savePreference(value: Preference) {
  try {
    if (!value) localStorage.removeItem(preferenceKey);
    else localStorage.setItem(preferenceKey, value === 'auto' ? value : JSON.stringify(citySchema.parse(value)));
  } catch { /* Storage may be disabled. Keep working for this session. */ }
}

export function useDeskWeather(active: boolean) {
  const [weather, setWeather] = useState<Weather>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preference, setPreference] = useState(readPreference);
  const request = useRef<AbortController | null>(null);
  const nextUpdate = useRef(0);

  const load = useCallback(async (source: City | 'auto', remember = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    let locating = source === 'auto';
    try {
      const city = source === 'auto' ? await locateCity(signal) : source;
      signal.throwIfAborted();
      locating = false;
      const result = await getWeather(city, signal);
      if (signal.aborted) return;
      if (remember) {
        setPreference(source);
        savePreference(source);
      }
      setWeather(result);
      nextUpdate.current = Math.min(Date.now() + 30 * 60_000, result.midnight);
    } catch (err) {
      if (signal.aborted) return;
      setError(locating && err instanceof Error ? err.message : '天气更新失败，请检查网络后重试。');
      nextUpdate.current = Date.now() + 5 * 60_000;
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!active || !preference || busy) return;
    let disposed = false;
    const refresh = async () => {
      if (document.hidden) return;
      const expired = weather && Date.now() >= weather.midnight;
      if (expired) setWeather(undefined);
      if (Date.now() < nextUpdate.current) return;
      if (preference === 'auto') {
        // A saved preference is not permission to prompt again.
        const permission = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
        if (disposed) return;
        if (permission?.state === 'denied') {
          setWeather(undefined);
          setError('定位未获授权，请重新定位或手动选城市。');
          return;
        }
        if (!weather && permission?.state !== 'granted') return;
      }
      if (!disposed) void load(weather?.city ?? preference);
    };
    void refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, preference, busy, weather, load]);

  function clear() {
    request.current?.abort();
    savePreference(null);
    setPreference(null);
    setWeather(undefined);
    setBusy(false);
    setError('');
    nextUpdate.current = 0;
  }

  return { weather, error, busy, preference, clear,
    select: (source: City | 'auto') => load(source, true),
    refresh: () => preference && load(weather?.city ?? preference)
  };
}
