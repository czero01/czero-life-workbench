import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WEATHER_REFRESH_INTERVAL_MS,
  mergeSavedWeatherCities,
  normalizeCitySearchQuery,
  parseOpenMeteoForecast,
  removeSavedWeatherCityFromList,
  type City,
  type DeskWeatherState
} from '../core/schema/weather.js';
import { DeskWeather } from '../core/web/src/components/DeskWeather.js';
import { DeskScene } from '../core/web/src/components/DeskScene.js';
import { useDeskWeather } from '../core/web/src/hooks/useDeskWeather.js';
import { condition, getWeather } from '../core/web/src/utils/weather.js';

const city = { name: '杭州', latitude: 30.29365, longitude: 120.16142 };
const roundedCity = { name: '杭州', latitude: 30.29, longitude: 120.16 };
const legacyKey = 'czero.desk.weather';

function forecast(code = 63) {
  const date = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  return {
    utc_offset_seconds: 28800,
    current: { time: date + 'T10:15', temperature_2m: 12.4, weather_code: code, is_day: 1, wind_speed_10m: 15 },
    daily: { time: [date], weather_code: [65], temperature_2m_min: [8.1], temperature_2m_max: [16.9] }
  };
}

function createHostWeatherFetch(options?: {
  initialState?: Partial<DeskWeatherState>;
  reverseGeocodeName?: string | Error;
  searchResults?: Array<City & { admin1?: string; admin2?: string; country?: string }>;
  onForecast?: (city: City, callIndex: number) => Promise<unknown> | unknown;
}) {
  const initialCity = options?.initialState?.city ?? null;
  let state: DeskWeatherState = {
    mode: options?.initialState?.mode ?? null,
    city: initialCity,
    savedCities: mergeSavedWeatherCities(
      options?.initialState?.savedCities ?? [],
      initialCity
    ),
    weather: options?.initialState?.weather ?? null,
    updatedAt: options?.initialState?.updatedAt ?? null
  };
  let forecastCalls = 0;

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input.toString();
    const url = new URL(rawUrl, 'http://127.0.0.1:4310');
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url.pathname === '/api/weather' && method === 'GET') {
      if (state.mode && state.city) {
        const nowMs = Date.now();
        const fresh =
          state.weather &&
          nowMs < state.weather.midnight &&
          nowMs - state.weather.fetchedAt < WEATHER_REFRESH_INTERVAL_MS;
        if (!fresh) {
          const data = options?.onForecast
            ? await options.onForecast(state.city, forecastCalls++)
            : forecast();
          state = {
            ...state,
            weather: parseOpenMeteoForecast(state.city, data, Date.now()),
            updatedAt: new Date().toISOString()
          };
        }
      }
      return Response.json({ ok: true, ...state });
    }

    if (url.pathname === '/api/weather' && method === 'PUT') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { mode: 'auto' | 'city'; city: City };
      try {
        const data = options?.onForecast
          ? await options.onForecast(body.city, forecastCalls++)
          : forecast();
        const snapshot = parseOpenMeteoForecast(body.city, data, Date.now());
        state = {
          mode: body.mode,
          city: snapshot.city,
          savedCities: mergeSavedWeatherCities(state.savedCities, snapshot.city),
          weather: snapshot,
          updatedAt: new Date().toISOString()
        };
        return Response.json({ ok: true, ...state });
      } catch {
        const normalizedCity = {
          name: body.city.name.trim(),
          latitude: +body.city.latitude.toFixed(2),
          longitude: +body.city.longitude.toFixed(2)
        };
        state = {
          mode: body.mode,
          city: normalizedCity,
          savedCities: mergeSavedWeatherCities(state.savedCities, normalizedCity),
          weather: null,
          updatedAt: new Date().toISOString()
        };
        return Response.json({
          ok: true,
          ...state,
          stale: true,
          refreshError: '已记住该地点，但天气暂时拉取失败，稍后会自动重试。'
        });
      }
    }

    if (url.pathname === '/api/weather/refresh' && method === 'POST') {
      if (!state.mode || !state.city) {
        return Response.json({ ok: false, error: { code: 'WEATHER_NOT_CONFIGURED', message: '未配置' } }, { status: 400 });
      }
      const data = options?.onForecast
        ? await options.onForecast(state.city, forecastCalls++)
        : forecast();
      const snapshot = parseOpenMeteoForecast(state.city, data, Date.now());
      state = {
        ...state,
        savedCities: mergeSavedWeatherCities(state.savedCities, snapshot.city),
        weather: snapshot,
        updatedAt: new Date().toISOString()
      };
      return Response.json({ ok: true, ...state });
    }

    if (url.pathname === '/api/weather' && method === 'DELETE') {
      state = {
        mode: null,
        city: null,
        savedCities: state.savedCities,
        weather: null,
        updatedAt: new Date().toISOString()
      };
      return Response.json({ ok: true, ...state });
    }

    if (url.pathname === '/api/weather/cities' && method === 'DELETE') {
      const target: City = {
        name: url.searchParams.get('name') ?? '',
        latitude: Number(url.searchParams.get('latitude')),
        longitude: Number(url.searchParams.get('longitude'))
      };
      state = {
        ...state,
        savedCities: removeSavedWeatherCityFromList(state.savedCities, target),
        updatedAt: new Date().toISOString()
      };
      return Response.json({ ok: true, ...state });
    }

    if (url.pathname === '/api/weather/reverse-geocode' && method === 'GET') {
      if (options?.reverseGeocodeName instanceof Error) {
        throw options.reverseGeocodeName;
      }
      return Response.json({
        ok: true,
        name: options?.reverseGeocodeName ?? '杭州市',
        latitude: Number(url.searchParams.get('latitude')),
        longitude: Number(url.searchParams.get('longitude'))
      });
    }

    if (url.pathname === '/api/weather/search' && method === 'GET') {
      const q = normalizeCitySearchQuery(url.searchParams.get('q') ?? '');
      return Response.json({
        ok: true,
        query: q,
        results: options?.searchResults ?? [{ ...roundedCity, admin1: '浙江' }]
      });
    }

    return Response.json({ ok: false }, { status: 404 });
  });

  return {
    fetch: mockFetch,
    getState: () => state,
    getForecastCalls: () => forecastCalls
  };
}

function Desk({ weatherTick = 0 }: { weatherTick?: number }) {
  const state = useDeskWeather(true, weatherTick);
  return (
    <>
      <DeskWeather {...state} />
      <DeskScene completed={0} enabled={[]} sky={state.weather?.sky} />
    </>
  );
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const scene = () => screen.getByRole('group', { name: '板块快捷入口' });
const position = (success: PositionCallback) => success({ coords: city } as unknown as GeolocationPosition);

afterEach(() => {
  cleanup();
  localStorage.removeItem(legacyKey);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('工作台天气', () => {
  it('maps WMO conditions and prioritizes precipitation over wind', () => {
    expect([0, 2, 45, 57, 66, 77, 82, 86, 95, 97, 99].map(code => condition(code).sky))
      .toEqual(['sun', 'cloud', 'fog', 'rain', 'rain', 'snow', 'rain', 'snow', 'storm', 'storm', 'storm']);
    expect(condition(0, false).sky).toBe('night');
    expect(condition(3, true, 42).sky).toBe('wind');
    expect(condition(75, true, 42).sky).toBe('snow');
    expect(condition(999).sky).toBeUndefined();
  });

  it('requires opt-in, looks up the city, persists to host server and clears cleanly', async () => {
    const getCurrentPosition = vi.fn(position);
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
    const host = createHostWeatherFetch({ reverseGeocodeName: '杭州市' });
    vi.stubGlobal('fetch', host.fetch);

    render(<Desk />);
    await waitFor(() => expect(host.fetch).toHaveBeenCalledTimes(1));
    click('今日天气');
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(host.getForecastCalls()).toBe(0);

    click('使用当前位置');
    expect((await screen.findByText('12°C · 中雨')).nextElementSibling?.textContent).toContain('今日大雨');
    expect(screen.getByText(/8° \/ 17°/)).toBeTruthy();
    expect(scene().dataset.sky).toBe('rain');
    expect(host.getState().mode).toBe('auto');
    expect(host.getState().city).toEqual({ name: '杭州市', latitude: 30.29, longitude: 120.16 });
    expect(localStorage.getItem(legacyKey)).toBeNull();

    click('清除选择并停用天气');
    await waitFor(() => expect(host.getState().mode).toBeNull());
    expect(scene().dataset.sky).toBeUndefined();
  });

  it('never falls back to IP on denial and lets the user choose a city via host search', async () => {
    vi.stubGlobal('navigator', {
      geolocation: { getCurrentPosition: (_: unknown, fail: Function) => fail({ code: 1 }) }
    });
    const host = createHostWeatherFetch({
      searchResults: [{ ...roundedCity, admin1: '浙江' }],
      onForecast: () => forecast(75)
    });
    vi.stubGlobal('fetch', host.fetch);

    render(<Desk />);
    await waitFor(() => expect(host.fetch).toHaveBeenCalledTimes(1));
    click('今日天气');
    click('使用当前位置');
    expect((await screen.findByRole('alert')).textContent).toContain('未获授权');
    expect(host.getForecastCalls()).toBe(0);

    fireEvent.change(screen.getByLabelText('城市名称'), { target: { value: '杭州市' } });
    click('搜索城市');
    fireEvent.click(await screen.findByRole('button', { name: '杭州 浙江' }));
    await waitFor(() => expect(scene().dataset.sky).toBe('snow'));
    expect(host.getState().mode).toBe('city');
    expect(host.getState().city).toEqual(roundedCity);
    expect(host.getForecastCalls()).toBe(1);
    fireEvent.keyDown(screen.getByLabelText('城市名称'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not request browser location on reload if a prior legacy permission expired', async () => {
    localStorage.setItem(legacyKey, 'auto');
    const getCurrentPosition = vi.fn(position);
    const query = vi.fn().mockResolvedValue({ state: 'prompt' });
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition }, permissions: { query } });
    const host = createHostWeatherFetch();
    vi.stubGlobal('fetch', host.fetch);

    await act(async () => {
      render(<Desk />);
    });
    expect(query).toHaveBeenCalledWith({ name: 'geolocation' });
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(host.getForecastCalls()).toBe(0);
  });

  it('automatically migrates a legacy localStorage city to the host server', async () => {
    localStorage.setItem(legacyKey, JSON.stringify(city));
    const host = createHostWeatherFetch({ onForecast: () => forecast(0) });
    vi.stubGlobal('fetch', host.fetch);

    render(<Desk />);
    await waitFor(() => expect(scene().dataset.sky).toBe('sun'));
    expect(host.getState().mode).toBe('city');
    expect(host.getState().city).toEqual(roundedCity);
    expect(localStorage.getItem(legacyKey)).toBeNull();
  });

  it('displays host-synced weather on LAN HTTP clients without browser geolocation and shows clear hint on locate', async () => {
    vi.stubGlobal('isSecureContext', false);
    vi.stubGlobal('navigator', {});
    const initialWeather = parseOpenMeteoForecast(
      { name: '杭州市', latitude: 30.29, longitude: 120.16 },
      forecast(63),
      Date.now()
    );
    const host = createHostWeatherFetch({
      initialState: {
        mode: 'auto',
        city: initialWeather.city,
        weather: initialWeather,
        updatedAt: new Date().toISOString()
      },
      onForecast: () => forecast(0)
    });
    vi.stubGlobal('fetch', host.fetch);

    render(<Desk />);
    await waitFor(() => expect(scene().dataset.sky).toBe('rain'));
    expect(screen.getByRole('button', { name: /杭州市/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /杭州市/ }));
    click('刷新天气');
    await waitFor(() => expect(scene().dataset.sky).toBe('sun'));

    click('重新定位');
    expect((await screen.findByRole('alert')).textContent).toContain('局域网 HTTP');
  });

  it('still renders the local forecast when reverse geocoding is unavailable', async () => {
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: position } });
    const host = createHostWeatherFetch({
      reverseGeocodeName: new Error('offline'),
      onForecast: () => forecast(95)
    });
    vi.stubGlobal('fetch', host.fetch);

    render(<Desk />);
    await waitFor(() => expect(host.fetch).toHaveBeenCalledTimes(1));
    click('今日天气');
    click('使用当前位置');
    await waitFor(() => expect(scene().dataset.sky).toBe('storm'));
    expect(screen.getAllByText('当前位置').length).toBeGreaterThan(0);
  });

  it('respects city midnight, refreshes after 1 hour, and does not revive a cleared forecast', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T15:59:15Z'));
    let finish!: (value: unknown) => void;
    const host = createHostWeatherFetch({
      initialState: {
        mode: 'city',
        city: roundedCity,
        weather: null,
        updatedAt: new Date().toISOString()
      },
      onForecast: (_c, idx) => {
        if (idx === 0) return forecast(0);
        if (idx === 1) return forecast(2);
        return new Promise((resolve) => {
          finish = resolve;
        });
      }
    });
    vi.stubGlobal('fetch', host.fetch);

    await act(async () => {
      render(<Desk />);
    });
    expect(scene().dataset.sky).toBe('sun');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(scene().dataset.sky).toBe('cloud');

    // Should stay fresh at 30 minutes and only pull again after 1 full hour
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60_000);
    });
    expect(host.getForecastCalls()).toBe(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60_000);
    });
    expect(host.getForecastCalls()).toBe(3);

    fireEvent.click(screen.getByRole('button', { name: /杭州/ }));
    click('清除选择并停用天气');
    await act(async () => {
      finish(forecast());
    });
    expect(scene().dataset.sky).toBeUndefined();
  });

  it('remembers previously set cities for one-click switching, keeps them after disabling, and allows removal', async () => {
    const getCurrentPosition = vi.fn(position);
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
    const shanghai = { name: '上海', latitude: 31.23, longitude: 121.47, admin1: '上海' };
    const host = createHostWeatherFetch({
      reverseGeocodeName: '杭州市',
      searchResults: [shanghai],
      onForecast: (target) => (target.name.includes('上海') ? forecast(0) : forecast(63))
    });
    vi.stubGlobal('fetch', host.fetch);

    render(<Desk />);
    await waitFor(() => expect(host.fetch).toHaveBeenCalledTimes(1));

    click('今日天气');
    click('使用当前位置');
    await waitFor(() => expect(scene().dataset.sky).toBe('rain'));

    // Search and switch to Shanghai -> both Shanghai and Hangzhou are remembered
    fireEvent.change(screen.getByLabelText('城市名称'), { target: { value: '上海' } });
    click('搜索城市');
    fireEvent.click(await screen.findByRole('button', { name: '上海 上海' }));
    await waitFor(() => expect(scene().dataset.sky).toBe('sun'));
    expect(host.getState().savedCities.map((c) => c.name)).toEqual(['上海', '杭州市']);

    // One-click switch back to Hangzhou from saved cities without re-searching
    click('杭州市');
    await waitFor(() => expect(scene().dataset.sky).toBe('rain'));
    expect(host.getState().city?.name).toBe('杭州市');

    // Remove non-active saved city Shanghai
    click('移除已记录城市 上海');
    await waitFor(() =>
      expect(host.getState().savedCities.map((c) => c.name)).toEqual(['杭州市'])
    );

    // Clear active weather -> remembered city stays available for 1-click re-enable
    click('清除选择并停用天气');
    await waitFor(() => expect(host.getState().mode).toBeNull());
    expect(screen.getByRole('button', { name: '杭州市' })).toBeTruthy();
  });

  it('keeps the selected city visible even when the initial forecast fetch temporarily fails', async () => {
    const shanghai = { name: '上海', latitude: 31.23, longitude: 121.47, admin1: '上海' };
    let failFirst = true;
    const host = createHostWeatherFetch({
      searchResults: [shanghai],
      onForecast: () => {
        if (failFirst) {
          failFirst = false;
          throw new Error('temporary outage');
        }
        return forecast(0);
      }
    });
    vi.stubGlobal('fetch', host.fetch);

    render(<Desk />);
    await waitFor(() => expect(host.fetch).toHaveBeenCalledTimes(1));

    click('今日天气');
    fireEvent.change(screen.getByLabelText('城市名称'), { target: { value: '上海' } });
    click('搜索城市');
    fireEvent.click(await screen.findByRole('button', { name: '上海 上海' }));

    expect((await screen.findByRole('alert')).textContent).toContain('已记住该地点');
    expect(host.getState().city?.name).toBe('上海');
    expect(host.getState().savedCities.map((c) => c.name)).toEqual(['上海']);

    // Manual refresh later succeeds using the already remembered city
    click('刷新天气');
    await waitFor(() => expect(scene().dataset.sky).toBe('sun'));
  });

  it('does not silently display missing values or expired weather as today', async () => {
    const invalid = forecast();
    invalid.daily.time = ['2000-01-01'];
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(invalid))
        .mockResolvedValueOnce(Response.json({ ...forecast(), current: { temperature_2m: null } }))
    );
    const signal = new AbortController().signal;
    await expect(getWeather(city, signal)).rejects.toThrow('预报已过期');
    await expect(getWeather(city, signal)).rejects.toThrow();
  });
});
