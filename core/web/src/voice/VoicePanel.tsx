import React, { useEffect, useRef } from 'react';
import { Keyboard, Mic, MicOff, PhoneOff, Square } from 'lucide-react';
import type { VoiceView } from './voiceSession.js';

type Props = {
  view: VoiceView;
  stop: () => void;
  action: () => void;
  transfer: () => void;
  retrieving: boolean;
};
export function VoicePanel({ view, stop, action, transfer, retrieving }: Props) {
  const { phase, caption, energy } = view;
  const thinking = phase === 'thinking';
  const muted = phase === 'muted';
  const busy = thinking || phase === 'speaking';
  const meter = useRef<HTMLSpanElement>(null);
  const subtitle = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const line = subtitle.current;
    if (line) line.scrollTop = phase === 'listening' ? line.scrollHeight : 0;
  }, [caption, phase]);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const bars = Array.from(meter.current?.children ?? []) as HTMLElement[];
    let frame = 0;
    const draw = (now: number) => {
      const beat = energy.syllable ? Math.exp(-(now - energy.syllable) / 200) : 0;
      const level = phase === 'thinking' ? 0.32 : Math.max(energy.level, 0.75 * beat);
      bars.forEach((bar, i) => {
        const h =
          0.14 +
          (1 - Math.abs(i - 5) * 0.12) *
            (0.16 + level * 0.83) *
            (0.73 + 0.27 * Math.sin(i * 1.4 + now * 0.013));
        bar.style.transform = 'scaleY(' + h + ')';
      });
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [energy, phase]);
  const label = {
    connecting: '正在连接',
    listening: '我在听',
    muted: '麦克风已静音',
    thinking: retrieving ? '正在查找资料' : '正在思考',
    speaking: '正在回答'
  }[phase];
  return (
    <section className="j-call" aria-label="实时语音对话">
      <div key={phase} className="j-call-state" role="status">
        {muted ? (
          <MicOff size={17} />
        ) : (
          <span className="j-meter" ref={meter} aria-hidden="true">
            {Array.from({ length: 11 }, (_, i) => (
              <i key={i} />
            ))}
          </span>
        )}
        {label}
      </div>
      <p ref={subtitle} className="j-call-caption" data-placeholder={!caption || phase === 'connecting'}>
        {caption || (muted ? '取消静音后继续对话' : '直接说话，停顿后我会回答。')}
      </p>
      <div className="j-call-controls">
        <button
          type="button"
          onClick={action}
          disabled={phase === 'connecting'}
          aria-label={busy ? '打断回答' : muted ? '取消静音' : '静音'}
        >
          {busy ? (
            <Square size={16} fill="currentColor" />
          ) : muted ? (
            <MicOff size={20} />
          ) : (
            <Mic size={21} />
          )}
          <span>{busy ? '打断' : muted ? '取消静音' : '静音'}</span>
        </button>
        <button type="button" className="j-hangup" aria-label="结束语音对话" onClick={stop} autoFocus>
          <PhoneOff size={23} />
          <span>结束</span>
        </button>
        <button type="button" onClick={transfer} aria-label="返回文字对话">
          <Keyboard size={22} />
          <span>转文字</span>
        </button>
      </div>
    </section>
  );
}
