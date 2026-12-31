import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Cloud, CloudFog, CloudLightning, CloudRain, LocateFixed, MapPin,
  Moon, RefreshCw, Search, Snowflake, Sun, Wind, X } from 'lucide-react';
import type { useDeskWeather } from '../hooks/useDeskWeather.js';
import { isSameWeatherCity, searchCities } from '../utils/weather.js';
import '../styles/weather.css';

const icons = { sun: Sun, night: Moon, cloud: Cloud, fog: CloudFog,
  rain: CloudRain, storm: CloudLightning, snow: Snowflake, wind: Wind };

type Controls = ReturnType<typeof useDeskWeather>;

function CitySearch({ select }: Pick<Controls, 'select'>) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Awaited<ReturnType<typeof searchCities>>>([]);
  const [message, setMessage] = useState('');
  const search = useRef<AbortController | null>(null);
  useEffect(() => () => search.current?.abort(), []);

  function reset() {
    search.current?.abort();
    setResults([]);
    setMessage('');
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    reset();
    if (query.trim().length < 2) return setMessage('请至少输入两个字。');
    const controller = new AbortController();
    search.current = controller;
    setMessage('正在搜索…');
    try {
      const cities = await searchCities(query.trim(), controller.signal);
      if (controller.signal.aborted) return;
      setResults(cities);
      setMessage(cities.length ? '' : '未找到城市，试试其他名称或拼音。');
    } catch {
      if (!controller.signal.aborted) setMessage('搜索失败，请稍后重试。');
    }
  }
  return <>
    <form className="weather-search" onSubmit={submit}>
      <input aria-label="城市名称" placeholder="输入城市名或拼音" value={query} maxLength={80}
        onChange={event => { reset(); setQuery(event.target.value); }} />
      <button type="submit" aria-label="搜索城市"><Search size={16} /></button>
    </form>
    {message && <div role="status">{message}</div>}
    {results.length > 0 && <div className="weather-cities">
      {results.map((city, i) => <button type="button" key={i}
        onClick={() => { reset(); setQuery(''); void select(city); }}>
        {city.name}<small>{[...new Set([city.admin2, city.admin1, city.country].filter(Boolean))].join(' · ')}</small>
      </button>)}
    </div>}
  </>;
}

export function DeskWeather({
  weather,
  activeCity,
  savedCities,
  busy,
  error,
  preference,
  select,
  clear,
  refresh,
  removeSavedCity
}: Controls) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const Icon = weather ? icons[weather.sky ?? 'cloud'] : MapPin;
  const displayCityName = weather?.city.name ?? activeCity?.name;
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  return <div className="desk-weather" ref={root} onKeyDown={e => {
    if (open && e.key === 'Escape') { e.stopPropagation(); close(); }
  }} onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
  }}>
    <button className="weather-trigger" type="button" ref={trigger} aria-expanded={open} aria-haspopup="dialog"
      data-sky={weather?.sky} onClick={() => setOpen(!open)}>
      <Icon size={16} />
      {weather ? <>
        <span>{weather.city.name}</span><b>{weather.temp}°</b>{weather.label}
      </> : busy ? (
        activeCity ? <><span>{activeCity.name}</span>获取中…</> : '获取天气中…'
      ) : error ? (
        activeCity ? <><span>{activeCity.name}</span>天气未更新</> : '天气未更新'
      ) : activeCity ? (
        <><span>{activeCity.name}</span>今日天气</>
      ) : '今日天气'}
      {error && weather && <em aria-label="更新失败">!</em>}
      <ChevronDown size={13} />
    </button>
    {open && <div className="weather-panel" role="dialog" aria-label="今日天气">
      <div className="weather-head">
        <strong>{displayCityName ?? '今日天气'}</strong>
        {preference && <button type="button" aria-label="刷新天气" disabled={busy}
          onClick={() => void refresh()}><RefreshCw size={15} /></button>}
        <button type="button" aria-label="关闭天气" onClick={close}><X size={17} /></button>
      </div>
      {weather && <div className="weather-reading" data-sky={weather.sky}>
        <Icon size={31} strokeWidth={1.8} />
        <div><strong>{weather.temp}°C · {weather.label}</strong>
          <span>今日{weather.today}　{weather.min}° / {weather.max}°</span></div>
        <time>{weather.time}</time>
      </div>}
      {busy && <div role="status">正在获取天气…</div>}
      {error && <div role="alert">{error}</div>}
      <button className="weather-locate" type="button" disabled={busy} onClick={() => void select('auto')}>
        <LocateFixed size={16} />{preference === 'auto' ? '重新定位' : '使用当前位置'}
      </button>
      {savedCities.length > 0 && <div className="weather-saved" aria-label="已记录城市">
        <span className="weather-saved-title">已记录城市</span>
        <div className="weather-saved-list">
          {savedCities.map((saved) => {
            const isActive = Boolean(activeCity && isSameWeatherCity(saved, activeCity));
            return (
              <span
                className="weather-saved-chip"
                data-active={isActive || undefined}
                key={`${saved.name}:${saved.latitude},${saved.longitude}`}
              >
                <button
                  type="button"
                  className="weather-saved-pick"
                  disabled={busy}
                  aria-pressed={isActive}
                  onClick={() => void (isActive ? refresh() : select(saved))}
                >
                  <MapPin size={12} />
                  <span>{saved.name}</span>
                </button>
                {!isActive && (
                  <button
                    type="button"
                    className="weather-saved-remove"
                    aria-label={`移除已记录城市 ${saved.name}`}
                    disabled={busy}
                    onClick={() => void removeSavedCity(saved)}
                  >
                    <X size={12} />
                  </button>
                )}
              </span>
            );
          })}
        </div>
      </div>}
      <CitySearch select={select} />
      <small>定位或选定城市后会自动记录并同步到局域网设备，后台每小时自动更新一次；<a href="https://www.bigdatacloud.com/free-api/free-reverse-geocode-to-city-api"
        target="_blank" rel="noreferrer">BigDataCloud</a> 用近似坐标识别城市，<a href="https://open-meteo.com/"
        target="_blank" rel="noreferrer">Open-Meteo</a> 提供天气。</small>
      {preference && <button type="button" className="weather-clear" onClick={clear}>清除选择并停用天气</button>}
    </div>}
  </div>;
}
