import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Bot, Check, CheckCircle2, Circle, Plug, Sparkles, X } from 'lucide-react';
import type { ChecklistPayload, MarkdownNotePayload } from '../../../schema/molds.js';
import type { Profile } from '../../../schema/profile.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import { fetchAgentsStatus } from '../hooks/useV2Api.js';
import type { AgentsStatusResponse } from '../types/v2.js';
import type { Sky } from '../utils/weather.js';
import { WeatherSky } from './WeatherSky.js';
import type { Studio } from './studio.js';

const characters = [
  { id: 'jarvis-chat', label: '问问贾维斯', x: 21, y: 63, kind: 'jarvis-chat' as const },
  { id: 'core-focus', label: '待办', x: 49, y: 52, kind: 'pack' as const },
  { id: 'core-inbox', label: '灵感记录', x: 76, y: 64, kind: 'pack' as const }
];

export function DeskScene({ onSelect, onOpenJarvisChat, enabled, completed, packs, sky }: {
  sky?: Sky;
  onSelect?: (id: string, source: HTMLElement) => void;
  onOpenJarvisChat?: () => void;
  enabled: string[];
  completed: number;
  packs?: ResolvedPack[];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Studio | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready) scene.current?.setSky(sky);
  }, [ready, sky]);
  const previous = useRef(completed);
  const packNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of packs ?? []) {
      const name = (p.customTitle || p.manifest.name || '').trim();
      if (name) map.set(p.manifest.id, name);
    }
    return map;
  }, [packs]);
  useEffect(() => {
    if (completed > previous.current) scene.current?.celebrate();
    previous.current = completed;
  }, [completed]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !window.WebGL2RenderingContext) return;
    let cancelled = false;
    const lost = () => setReady(false);
    const restored = () => setReady(true);
    element.addEventListener('webglcontextlost', lost);
    element.addEventListener('webglcontextrestored', restored);
    void import('./studio.js').then(({ createStudio }) => {
      if (cancelled) return;
      scene.current = createStudio(element);
      setReady(true);
    }).catch(() => {
      // The local poster and native buttons also work on devices without WebGL.
      if (!cancelled) setReady(false);
    });
    return () => {
      cancelled = true;
      element.removeEventListener('webglcontextlost', lost);
      element.removeEventListener('webglcontextrestored', restored);
      scene.current?.dispose();
      scene.current = null;
    };
  }, []);

  return <div className="desk-scene" role="group" aria-label="板块快捷入口" data-sky={sky}>
    {sky && <WeatherSky sky={sky} />}
    {!ready && <img src="/studio.webp" alt="" />}
    <canvas ref={canvas} aria-hidden="true" />
    {characters.map(({ id, label, x, y, kind }, i) => {
      if (kind === 'jarvis-chat') {
        return (
          <button key={id} type="button" className="scene-hit"
            style={{ left: x + '%', top: y + '%' }}
            aria-label={onOpenJarvisChat ? '打开' + label : '和小伙伴打招呼'}
            onPointerEnter={() => scene.current?.focus(i)} onPointerLeave={() => scene.current?.focus(-1)}
            onFocus={() => scene.current?.focus(i)} onBlur={() => scene.current?.focus(-1)}
            onClick={() => onOpenJarvisChat ? onOpenJarvisChat() : scene.current?.celebrate()}>
            <span>{onOpenJarvisChat ? label : '打个招呼'}</span>
          </button>
        );
      }
      const displayLabel = packNameById.get(id) ?? label;
      return (
        <button key={id} type="button" className="scene-hit"
          style={{ left: x + '%', top: y + '%' }}
          aria-label={enabled.includes(id) ? '打开' + displayLabel : '和小伙伴打招呼'}
          onPointerEnter={() => scene.current?.focus(i)} onPointerLeave={() => scene.current?.focus(-1)}
          onFocus={() => scene.current?.focus(i)} onBlur={() => scene.current?.focus(-1)}
          onClick={event => enabled.includes(id) ? onSelect?.(id, event.currentTarget) : scene.current?.celebrate()}>
          <span>{enabled.includes(id) ? displayLabel : '打个招呼'}</span>
        </button>
      );
    })}
  </div>;
}

export interface BeginnerQuickStartStripProps {
  profile: Profile;
  packs: ResolvedPack[];
  configuredConnectorsCount: number;
  onFocusCardInput: (packId: string, cardId: string) => void;
  onOpenConnectors: () => void;
  onOpenZeroBarrierOnboarding?: (step?: 1 | 2 | 3) => void;
  onDismiss: (payload: { completed: boolean; completedSteps: string[] }) => Promise<void>;
}

function hasRealMarkdownNoteContent(cardTitle: string, data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  const payload = data as MarkdownNotePayload;
  const trimmed = (payload.content ?? '').trim();
  if (!trimmed) return false;
  const effectiveTitle = (cardTitle || payload.title || '').trim();
  if (effectiveTitle && (trimmed === effectiveTitle || trimmed === `# ${effectiveTitle}`)) {
    return false;
  }
  return true;
}

export const BeginnerQuickStartStrip: React.FC<BeginnerQuickStartStripProps> = ({
  profile,
  packs,
  configuredConnectorsCount,
  onFocusCardInput,
  onOpenConnectors,
  onOpenZeroBarrierOnboarding,
  onDismiss
}) => {
  const [localDismissed, setLocalDismissed] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [agentStatus, setAgentStatus] = useState<AgentsStatusResponse | null>(null);

  useEffect(() => {
    if (!onOpenZeroBarrierOnboarding) return;
    let cancelled = false;
    void fetchAgentsStatus()
      .then((res) => {
        if (!cancelled && res && Array.isArray(res.agents)) {
          setAgentStatus(res);
        }
      })
      .catch(() => {
        // Gracefully ignore in minimal mocks or offline boot
      });
    return () => {
      cancelled = true;
    };
  }, [onOpenZeroBarrierOnboarding]);

  const steps = useMemo(() => {
    const focusCard = packs
      .find((p) => p.manifest.id === 'core-focus')
      ?.cards.find((c) => c.id === 'today-top3');
    const todoCount =
      focusCard && !focusCard.error && focusCard.data
        ? ((focusCard.data as ChecklistPayload).groups ?? []).flatMap((g) => g.items).length
        : 0;

    const inboxCard = packs
      .find((p) => p.manifest.id === 'core-inbox')
      ?.cards.find((c) => c.id === 'quick-inbox');
    const hasInboxNote = Boolean(
      inboxCard && !inboxCard.error && hasRealMarkdownNoteContent(inboxCard.title, inboxCard.data)
    );

    const hasConnector = configuredConnectorsCount >= 1;

    return [
      {
        id: 'first-todo',
        label: '写下第一条今日待办',
        done: todoCount >= 1,
        onClick: () => onFocusCardInput('core-focus', 'today-top3')
      },
      {
        id: 'first-note',
        label: '随手记一条灵感',
        done: hasInboxNote,
        onClick: () => onFocusCardInput('core-inbox', 'quick-inbox')
      },
      {
        id: 'first-connector',
        label: '接入第一个数据源',
        done: hasConnector,
        onClick: onOpenConnectors
      }
    ];
  }, [packs, configuredConnectorsCount, onFocusCardInput, onOpenConnectors]);

  const detectedAgents = useMemo(
    () => (agentStatus?.agents ?? []).filter((a) => a.available),
    [agentStatus]
  );
  const hasLinkedAgent = useMemo(
    () =>
      detectedAgents.some((a) => a.mcpLinked) ||
      (agentStatus?.agentPreferences?.linkedAgents?.length ?? 0) > 0,
    [detectedAgents, agentStatus]
  );

  const completedSteps = steps.filter((s) => s.done).map((s) => s.id);
  const doneCount = completedSteps.length;
  const allDone = doneCount === steps.length;
  const onboarding = profile.onboarding;

  // Hide once dismissed/completed, or if user already completed all 3 steps on a non-clean-start space
  if (
    localDismissed ||
    onboarding?.completed ||
    Boolean(onboarding?.dismissedAt) ||
    (allDone && !onboarding?.cleanStartApplied)
  ) {
    return null;
  }

  const handleDismiss = async () => {
    if (dismissing) return;
    setDismissing(true);
    setLocalDismissed(true);
    try {
      await onDismiss({ completed: allDone, completedSteps });
    } catch {
      // Even if offline, keep collapsed for this session
    } finally {
      setDismissing(false);
    }
  };

  return (
    <section className="cz-quickstart-strip" aria-label="新手快速上手清单">
      <div className="cz-quickstart-head">
        <span className="cz-quickstart-badge">
          {allDone ? <Check size={13} /> : <Sparkles size={13} />}
          <span>{allDone ? '入门三步已完成' : '快速上手'}</span>
        </span>
        <span className="cz-quickstart-progress cz-mono-num">
          {doneCount}/{steps.length}
        </span>
      </div>

      <div className="cz-quickstart-steps">
        {steps.map((step, index) => (
          <button
            key={step.id}
            type="button"
            className={`cz-quickstart-step${step.done ? ' is-done' : ''}`}
            onClick={step.onClick}
          >
            {step.done ? (
              <CheckCircle2 size={15} className="cz-quickstart-icon is-done" aria-hidden="true" />
            ) : step.id === 'first-connector' ? (
              <Plug size={14} className="cz-quickstart-icon" aria-hidden="true" />
            ) : (
              <Circle size={14} className="cz-quickstart-icon" aria-hidden="true" />
            )}
            <span>
              {index + 1}. {step.label}
            </span>
          </button>
        ))}
      </div>

      <button
        type="button"
        className="cz-quickstart-dismiss"
        disabled={dismissing}
        onClick={() => void handleDismiss()}
        aria-label="收起新手快速上手提示"
      >
        <span>{allDone ? '收起' : '不再提示'}</span>
        <X size={13} aria-hidden="true" />
      </button>

      {onOpenZeroBarrierOnboarding && (
        <div className="cz-quickstart-agent-row" aria-label="本地 AI 智能体一键开箱引导">
          <span className="cz-quickstart-agent-label">
            <Bot size={14} aria-hidden="true" />
            <span>
              {detectedAgents.length > 0
                ? `已自动发现本机 AI：${detectedAgents.length} 个`
                : 'AI 零门槛开箱：'}
            </span>
          </span>

          {detectedAgents.length > 0 && (
            <div className="cz-quickstart-agent-pills">
              {detectedAgents.slice(0, 5).map((agent) => (
                <span
                  key={agent.id}
                  className={`cz-quickstart-agent-pill${agent.mcpLinked ? ' is-linked' : ''}`}
                >
                  <span>{agent.name}</span>
                  {agent.mcpLinked && <small>✓ MCP</small>}
                </span>
              ))}
            </div>
          )}

          <div className="cz-quickstart-ai-actions">
            {hasLinkedAgent ? (
              <>
                <button
                  type="button"
                  className="cz-quickstart-ai-btn"
                  onClick={() => onOpenZeroBarrierOnboarding(2)}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>AI 对话接入知识库</span>
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="cz-quickstart-ai-subbtn"
                  onClick={() => onOpenZeroBarrierOnboarding(3)}
                >
                  现场定制爱好模块
                </button>
                <button
                  type="button"
                  className="cz-quickstart-ai-subbtn"
                  onClick={() => onOpenZeroBarrierOnboarding(1)}
                >
                  管理 Agent 关联
                </button>
              </>
            ) : (
              <button
                type="button"
                className="cz-quickstart-ai-btn"
                onClick={() => onOpenZeroBarrierOnboarding(1)}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>一键关联并开启 AI 零门槛编排</span>
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
