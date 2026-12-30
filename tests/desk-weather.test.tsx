import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeskWeather } from '../core/web/src/components/DeskWeather.js';
import { DeskScene } from '../core/web/src/components/DeskScene.js';
import { useDeskWeather } from '../core/web/src/hooks/useDeskWeather.js';
import { condition, getWeather } from '../core/web/src/utils/weather.js';

const city = { name: '杭州', latitude: 30.29365, longitude: 120.16142 };
const preference = 'czero.desk.weather';

function forecast(code = 63) {
  const date = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  return {
    utc_offset_seconds: 28800,
    current: { time: date + 'T10:15', temperature_2m: 12.4, weather_code: code, is_day: 1, wind_speed_10m: 15 },
    daily: { time: [date], weather_code: [65], temperature_2m_min: [8.1], temperature_2m_max: [16.9] }
  };
}

function Desk() {
  const state = useDeskWeather(true);
  return <><DeskWeather {...state} /><DeskScene completed={0} enabled={[]} sky={state.weather?.sky} /></>;
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const scene = () => screen.getByRole('group', { name: '板块快捷入口' });
const position = (success: PositionCallback) => success({ coords: city } as unknown as GeolocationPosition);

afterEach(() => {
  cleanup();
  localStorage.removeItem(preference);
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

  it('requires opt-in, looks up the city and only saves the automatic mode', async () => {
    const getCurrentPosition = vi.fn(position);
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ city: '杭州市' }))
      .mockResolvedValueOnce(Response.json(forecast()));
    vi.stubGlobal('fetch', fetch);
    render(<Desk />);
    click('今日天气');
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    click('使用当前位置');
    expect((await screen.findByText('12°C · 中雨')).nextElementSibling?.textContent).toContain('今日大雨');
    expect(screen.getByText(/8° \/ 17°/)).toBeTruthy();
    expect(scene().dataset.sky).toBe('rain');
    expect(localStorage.getItem(preference)).toBe('auto');
    expect(fetch.mock.calls[0][0]).toContain('reverse-geocode-client');
    const url = new URL(fetch.mock.calls[1][0]);
    expect(url.searchParams.get('latitude')).toBe('30.29');
    expect(url.searchParams.get('longitude')).toBe('120.16');
    expect(url.searchParams.get('timezone')).toBe('auto');
    expect(url.searchParams.get('forecast_days')).toBe('1');
    click('清除选择并停用天气');
    expect(localStorage.getItem(preference)).toBeNull();
    expect(scene().dataset.sky).toBeUndefined();
  });

  it('never falls back to IP on denial and lets the user choose a city instead', async () => {
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: (_: unknown, fail: Function) => fail({ code: 1 }) } });
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ results: [{ ...city, admin1: '浙江' }] }))
      .mockResolvedValueOnce(Response.json(forecast(75)));
    vi.stubGlobal('fetch', fetch);
    render(<Desk />);
    click('今日天气');
    click('使用当前位置');
    expect((await screen.findByRole('alert')).textContent).toContain('未获授权');
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('城市名称'), { target: { value: '杭州市' } });
    click('搜索城市');
    fireEvent.click(await screen.findByRole('button', { name: '杭州 浙江' }));
    await waitFor(() => expect(scene().dataset.sky).toBe('snow'));
    expect(JSON.parse(localStorage.getItem(preference)!)).toEqual(city);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('name')).toBe('杭州');
    fireEvent.keyDown(screen.getByLabelText('城市名称'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not request browser location on reload if a prior permission expired', async () => {
    localStorage.setItem(preference, 'auto');
    const getCurrentPosition = vi.fn(position);
    const query = vi.fn().mockResolvedValue({ state: 'prompt' });
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition }, permissions: { query } });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await act(async () => { render(<Desk />); });
    expect(query).toHaveBeenCalledWith({ name: 'geolocation' });
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('still renders the local forecast when reverse geocoding is unavailable', async () => {
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: position } });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json(forecast(95))));
    render(<Desk />);
    click('今日天气');
    click('使用当前位置');
    await waitFor(() => expect(scene().dataset.sky).toBe('storm'));
    expect(screen.getAllByText('当前位置').length).toBeGreaterThan(0);
  });

  it('respects city midnight, refreshes after 30 minutes, and does not revive a cleared forecast', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T15:59:15Z'));
    localStorage.setItem(preference, JSON.stringify(city));
    let finish!: (value: Response) => void;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(forecast(0)))
      .mockImplementationOnce(async () => Response.json(forecast(2)))
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
    vi.stubGlobal('fetch', fetch);
    await act(async () => { render(<Desk />); });
    expect(scene().dataset.sky).toBe('sun');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(scene().dataset.sky).toBe('cloud');
    await act(async () => { await vi.advanceTimersByTimeAsync(30 * 60_000); });
    expect(fetch).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: /杭州/ }));
    click('清除选择并停用天气');
    await act(async () => finish(Response.json(forecast())));
    expect(scene().dataset.sky).toBeUndefined();
  });

  it('does not silently display missing values or expired weather as today', async () => {
    const invalid = forecast();
    invalid.daily.time = ['2000-01-01'];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(invalid))
      .mockResolvedValueOnce(Response.json({ ...forecast(), current: { temperature_2m: null } })));
    const signal = new AbortController().signal;
    await expect(getWeather(city, signal)).rejects.toThrow('预报已过期');
    await expect(getWeather(city, signal)).rejects.toThrow();
  });
});
