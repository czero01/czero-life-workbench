import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, Move, Pause, Play, X } from 'lucide-react';
import type { ResolvedPack } from '../../../schema/workbench.js';
import type { FieldInput, JarvisPhase } from './jarvisField.js';
import { bindJarvisGesture } from './jarvisGesture.js';
import { jarvisBrief } from './jarvisBrief.js';
import type { VoiceView } from '../voice/voiceSession.js';

interface Props {
  voice: VoiceView | null;
  onVoiceAction: () => void;
  phase: JarvisPhase;
  sources: number;
  packs: ResolvedPack[];
  kbDocCount?: number;
  compact: boolean;
  retrieving?: boolean;
  nickname?: string;
  brief: number | null;
  onBrief: (index: number | null) => void;
  onTopic: (prompt: string, focus?: boolean) => void;
  onFocus: () => void;
}

type Scene = { redraw: () => void; destroy: () => void };
export function JarvisNetwork({
  voice,
  onVoiceAction,
  phase,
  sources,
  packs,
  kbDocCount,
  compact,
  retrieving,
  nickname,
  brief,
  onBrief,
  onTopic,
  onFocus
}: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const alternate = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene | null>(null);
  const [renderer, setRenderer] = useState<'loading' | 'webgl' | 'canvas' | 'poster'>('loading');
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const promptPage = useRef<number | null>(null);
  const input = useRef<FieldInput>({ phase, sources, active: -2, pulse: 0, lens: -1 });
  const items = useMemo(() => jarvisBrief(packs, kbDocCount), [packs, kbDocCount]);
  const current = compact || voice ? null : brief;
  const slide = current === null ? null : items[current];
  const expanded = !compact && !voice;
  const target = expanded && current === null ? hovered ?? focused : null;
  const lens = current ?? (target === preview ? preview : null);
  const metric = lens === null ? null : items[lens];
  const active = compact ? (retrieving ? 2 : -2) : (target ?? current ?? -2);

  // Light the path immediately, but only open the iris if the pointer settles.
  useEffect(() => {
    setPreview(null);
    if (target === null) return;
    const timer = window.setTimeout(() => setPreview(target), 150);
    return () => window.clearTimeout(timer);
  }, [target]);
  useEffect(() => {
    if (!expanded || current !== null) {
      setHovered(null);
      setFocused(null);
    }
  }, [expanded, current]);

  useEffect(() => {
    const state = input.current;
    if (sources > state.sources || phase !== state.phase || state.lens !== (lens ?? -1))
      state.pulse++;
    state.phase = phase;
    if (state.voice?.phase !== voice?.phase) state.pulse++;
    state.voice = voice;
    state.sources = sources;
    state.lens = lens ?? -1;
    state.active = active;
    scene.current?.redraw();
  }, [sources, phase, lens, active, voice]);

  // Follow a question staged by a node, but never create a draft during hands-free playback.
  useEffect(() => {
    if (current === null) promptPage.current = null;
    else if (promptPage.current !== null && current !== promptPage.current) {
      promptPage.current = current;
      onTopic(items[current].prompt, false);
    }
  }, [current, items, onTopic]);
  useEffect(() => {
    if (current === null) {
      setPlaying(false);
      return;
    }
    if (!playing) return;
    const timer = window.setTimeout(() => {
      if (current < items.length - 1) onBrief(current + 1);
      else setPlaying(false);
    }, 5400);
    return () => window.clearTimeout(timer);
  }, [current, playing, onBrief, items.length]);

  useEffect(() => {
    const root = stage.current,
      el = canvas.current,
      fallback = alternate.current;
    if (!root || !el || !fallback) return;
    let cancelled = false;
    const gesture = bindJarvisGesture(root, () => scene.current?.redraw());
    async function mount() {
      if (!root || !el || !fallback) return;
      if (window.WebGL2RenderingContext) {
        try {
          const { createJarvisField } = await import('./jarvisField.js');
          if (cancelled) return;
          scene.current = createJarvisField(el, () => input.current, gesture);
          setRenderer('webgl');
          return;
        } catch {
          /* The CPU renderer works when GPU acceleration is disabled. */
        }
      }
      if (window.CanvasRenderingContext2D) {
        try {
          const { createCanvasField } = await import('./jarvisCanvas.js');
          if (cancelled) return;
          scene.current = createCanvasField(fallback, () => input.current, gesture);
          setRenderer('canvas');
          return;
        } catch {
          /* Keep the controls active over a static poster. */
        }
      }
      if (!cancelled) setRenderer('poster');
    }
    const lost = () => setRenderer('poster');
    const restored = () => setRenderer('webgl');
    el.addEventListener('webglcontextlost', lost);
    el.addEventListener('webglcontextrestored', restored);
    void mount();
    return () => {
      cancelled = true;
      el.removeEventListener('webglcontextlost', lost);
      el.removeEventListener('webglcontextrestored', restored);
      scene.current?.destroy();
      gesture.destroy();
      scene.current = null;
    };
  }, []);

  function start() {
    onBrief(0);
    setPlaying(!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }
  function pick(index: number) {
    setPlaying(false);
    onBrief((index + items.length) % items.length);
  }
  const close = () => {
    setPlaying(false);
    onBrief(null);
  };
  const detail = slide?.detail ?? '';
  return (
    <>
      <div
        className="j-network"
        ref={stage}
        data-state={phase}
        data-ready={renderer !== 'poster' && renderer !== 'loading'}
        data-renderer={renderer}
        data-preview={lens ?? 'off'}
        data-expanded={expanded}
      >
        <div className="j-halo" aria-hidden="true" />
        <canvas ref={canvas} className="j-gl" aria-hidden="true" />
        <canvas ref={alternate} className="j-cpu" aria-hidden="true" />
        <button
          type="button"
          className="j-heart"
          disabled={voice?.phase === 'connecting'}
          aria-label={
            voice
              ? voice.phase === 'muted'
                ? '轻点球体取消静音'
                : voice.phase === 'listening'
                  ? '轻点球体静音'
                  : '轻点球体打断回答'
              : compact
                ? '聚焦贾维斯输入框'
                : slide
                  ? '收起实时简报'
                  : '打开实时简报'
          }
          aria-describedby={compact || slide || voice ? undefined : 'j-hint'}
          onClick={() => {
            input.current.pulse++;
            if (voice) onVoiceAction();
            else if (compact) onFocus();
            else if (slide) close();
            else start();
          }}
          onKeyDown={(e) => {
            if (!slide || current === null) return;
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              pick(current + (e.key === 'ArrowRight' ? 1 : -1));
            }
          }}
        >
          {metric && (
            <span key={lens} className="j-metric" aria-live={slide ? 'polite' : 'off'}>
              <metric.icon size={21} strokeWidth={1.65} />
              <span>{metric.label}</span>
              <strong>{metric.value}</strong>
              <small>{metric.unit}</small>
            </span>
          )}
        </button>
        {items.map(({ label, icon: Icon, prompt, summary }, i) => (
          <button
            key={i}
            type="button"
            className={'j-node j-node-' + i}
            disabled={compact || !!voice}
            aria-pressed={current === i}
            aria-label={'询问贾维斯 · ' + label}
            onPointerEnter={(event) => {
              if (event.pointerType !== 'touch' && !event.buttons && !slide) setHovered(i);
            }}
            onPointerMove={(event) => {
              if (event.pointerType !== 'mouse' || event.buttons) return;
              const node = event.currentTarget;
              const rect = node.getBoundingClientRect();
              const x = (event.clientX - rect.left) / rect.width - 0.5;
              const y = (event.clientY - rect.top) / rect.height - 0.5;
              node.style.setProperty('--pull-x', 14 * x + 'px');
              node.style.setProperty('--pull-y', 12 * y + 'px');
            }}
            onPointerLeave={() => setHovered(null)}
            onFocus={(event) => {
              if (event.currentTarget.matches(':focus-visible') && !slide) setFocused(i);
            }}
            onBlur={() => setFocused(null)}
            onClick={() => {
              input.current.pulse++;
              promptPage.current = i;
              pick(i);
              onTopic(prompt, false);
            }}
          >
            <span className="j-hub">
              <Icon size={18} strokeWidth={1.7} />
            </span>
            <span className="j-topic">
              <b>{label}</b>
              <small>{summary}</small>
            </span>
          </button>
        ))}
      </div>
      {!compact && !voice && (
        <div className="j-caption" data-brief={!!slide}>
          {slide && current !== null ? (
            <>
              <div className="j-brief-controls" aria-label="实时简报">
                <button type="button" aria-label="上一条简报" onClick={() => pick(current - 1)}>
                  <ChevronLeft />
                </button>
                <button
                  type="button"
                  className="j-play"
                  aria-label={playing ? '暂停简报' : '播放简报'}
                  onClick={() => {
                    if (!playing && current === items.length - 1) onBrief(0);
                    setPlaying(!playing);
                  }}
                >
                  {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                </button>
                <span className="j-steps">
                  {items.map((item, i) => (
                    <button
                      key={i}
                      type="button"
                      aria-label={'查看' + item.label + '简报'}
                      aria-current={current === i}
                      onClick={() => pick(i)}
                    >
                      <i data-running={current === i && playing} />
                    </button>
                  ))}
                </span>
                <button type="button" aria-label="下一条简报" onClick={() => pick(current + 1)}>
                  <ChevronRight />
                </button>
                <button type="button" className="j-end" aria-label="结束简报" onClick={close}>
                  <X />
                </button>
              </div>
              <div key={current} className="j-brief-detail" aria-live="polite">
                <span title={detail}>{detail}</span>
                <button
                  type="button"
                  onClick={() => {
                    onTopic(slide.prompt);
                    close();
                  }}
                >
                  继续问
                  <ArrowUpRight size={14} />
                </button>
              </div>
            </>
          ) : (
            <>
              <div id="j-hint" className="j-hint">
                <Move size={13} strokeWidth={1.6} />
                <span className="j-instruction">
                  拖动旋转<span className="j-zoom-hint"> · 滚轮缩放</span>
                  <span> · 长按聚拢</span>
                </span>
                <span className="j-holding">松开释放</span>
                <button type="button" onClick={start}>
                  <Play size={11} fill="currentColor" />
                  看今日简报
                </button>
              </div>
              <h2 className="j-greeting">{nickname ? nickname + '，' : ''}今天想聊点什么？</h2>
            </>
          )}
        </div>
      )}
    </>
  );
}
