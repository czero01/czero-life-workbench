import {
  BookOpen, Check, ChevronDown, Copy, FileText, Link2, ListChecks,
  MessageCircle, Pencil, RotateCcw, Send, Sparkles, Terminal, X
} from 'lucide-react';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  HANDOFF_PRESETS, buildExternalAgentHandoffPrompt, type HandoffPresetId
} from '../../../prompts/jarvis-handoff-prompt.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import { copyTextToClipboard, fetchMcpConfigs, linkLocalAgent } from '../hooks/useV2Api.js';
import type {
  AttachedKbSnippet, ChatMessage, CliAdapterId, DetectedAgentInfo, LocalAgentId, McpClientCard
} from '../types/v2.js';
import { JarvisMarkdownPreview, splitReply } from './JarvisReply.js';
import { OnboardingAgentIcon } from './OnboardingAgentIcon.js';

type Target = Exclude<LocalAgentId, 'custom'>;
const AGENTS: Record<Target, string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
  workbuddy: 'WorkBuddy',
  opencode: 'OpenCode',
  gemini: 'Gemini CLI',
  'claude-desktop': 'Claude Desktop',
  'deepseek-harness': 'DeepSeek Harness'
};
const TARGETS = Object.keys(AGENTS) as Target[];
const ICONS = {
  continue: MessageCircle,
  'new-module': Sparkles,
  'manage-todos': ListChecks,
  'kb-briefing': BookOpen
};

interface Props {
  open: boolean;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  agents: DetectedAgentInfo[];
  adapter: CliAdapterId;
  draft: string;
  messages: ChatMessage[];
  snippets: AttachedKbSnippet[];
  packs: ResolvedPack[];
  nickname?: string;
  onLinked: () => Promise<void>;
}

type Config = Pick<McpClientCard, 'format' | 'copyContent' | 'cliCommand' | 'targetPath' | 'setupHint'>;

function isMcpReady(agent?: DetectedAgentInfo): boolean {
  return Boolean(agent?.mcpLinked && agent.mcpLinkStatus !== 'needs-update');
}

function mcpStatusLabel(agent?: DetectedAgentInfo): string {
  if (isMcpReady(agent)) return '已接入 MCP';
  if (agent?.mcpLinkStatus === 'needs-update') return '更新 MCP 配置';
  if (agent?.available) return '未接入 MCP';
  return '未检测到应用';
}

async function readConfig(target: Target): Promise<Config> {
  // The linker also supports clients outside the static MCP config catalog.
  if (target === 'gemini' || target === 'claude-desktop') {
    const info = await linkLocalAgent({ agentId: target, dryRun: true });
    if (info.agentId !== target || !info.configSnippet) throw new Error('未获取到配置');
    return {
      format: info.format ?? 'json',
      copyContent: info.configSnippet,
      targetPath: info.configPath ?? '',
      setupHint: '将配置合并到客户端设置，保留其他服务，然后重新启动客户端。'
    };
  }
  const { clients } = await fetchMcpConfigs(target);
  const config = clients.find((c) => c.id === target);
  if (!config) throw new Error('未获取到配置');
  return config;
}

// Mounted only on demand, keyed by target so switching clients cannot reuse stale settings.
function McpSettings({ target, agent, onLinked }: {
  target: Target;
  agent?: DetectedAgentInfo;
  onLinked: Props['onLinked'];
}) {
  const [config, setConfig] = useState<Config>();
  const [loadingError, setLoadingError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [linking, setLinking] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoadingError('');
    readConfig(target).then((result) => {
      if (!cancelled) setConfig(result);
    }).catch((error) => {
      if (!cancelled) setLoadingError(error instanceof Error ? error.message : '获取配置失败');
    });
    return () => { cancelled = true; };
  }, [target, attempt]);

  const needsUpdate = agent?.mcpLinkStatus === 'needs-update';
  const ready = isMcpReady(agent);

  async function link() {
    setLinking(true);
    setFeedback('');
    try {
      const result = await linkLocalAgent({ agentId: target });
      setFeedback(result.message);
      if (result.linked) await onLinked();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '接入失败，请重试');
    } finally {
      setLinking(false);
    }
  }

  return (
    <div className="j-handoff-mcp">
      <div className="j-handoff-mcp-actions">
        {agent?.canAutoLinkMcp && !ready && (
          <button type="button" disabled={linking} onClick={() => void link()}>
            <Link2 size={14} aria-hidden="true" />
            {linking ? (needsUpdate ? '正在更新…' : '正在接入…') : needsUpdate ? '一键更新 MCP' : '一键接入 MCP'}
          </button>
        )}
        {config?.cliCommand && (
          <button type="button" onClick={async () => {
            const ok = await copyTextToClipboard(config.cliCommand!);
            setFeedback(ok ? '已复制 CLI 命令' : '复制失败，请展开下方配置手动复制。');
          }}>
            <Terminal size={14} aria-hidden="true" />复制 CLI 命令
          </button>
        )}
        {config && (
          <button type="button" onClick={async () => {
            const ok = await copyTextToClipboard(config.copyContent);
            setFeedback(ok ? `已复制 ${config.format.toUpperCase()} 配置` : '复制失败，请选中下方配置手动复制。');
          }}>
            <Copy size={14} aria-hidden="true" />复制 {config.format.toUpperCase()} 配置
          </button>
        )}
        {loadingError && <button type="button" onClick={() => setAttempt(attempt + 1)}>重试</button>}
      </div>
      {feedback && <p role="status">{feedback}</p>}
      {loadingError ? <p role="alert">{loadingError}</p> : config ? (
        <>
          <span className="j-handoff-mcp-hint">{config.setupHint}</span>
          <details>
            <summary>查看配置</summary>
            {config.targetPath && <code className="j-handoff-mcp-path">{config.targetPath}</code>}
            {config.cliCommand && (
              <>
                <div className="j-handoff-mcp-label">CLI 命令</div>
                <pre>{config.cliCommand}</pre>
                <div className="j-handoff-mcp-label">{config.format.toUpperCase()} 配置</div>
              </>
            )}
            <pre>{config.copyContent}</pre>
          </details>
        </>
      ) : <span>正在获取配置…</span>}
    </div>
  );
}

export function JarvisHandoff({
  open, triggerRef, onClose, agents, adapter, draft, messages, snippets, packs, nickname, onLinked
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const startedInside = useRef(false);
  const [chosen, setChosen] = useState<Target>();
  const [preset, setPreset] = useState<HandoffPresetId>('continue');
  const [showConfig, setShowConfig] = useState(false);
  const [editing, setEditing] = useState(false);
  const [edits, setEdits] = useState<Record<string, { original: string; text: string }>>({});
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    if (el.showModal && !el.open) el.showModal();
    else if (!el.open) el.open = true;
    const trigger = triggerRef.current;
    return () => {
      if (el.open) el.close?.();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open, triggerRef]);

  useEffect(() => {
    setChosen(undefined);
  }, [adapter]);

  useEffect(() => {
    if (open) return;
    setShowConfig(false);
    setEditing(false);
    setCopyState('idle');
    startedInside.current = false;
  }, [open]);

  useEffect(() => {
    if (copyState !== 'copied') return;
    const timer = window.setTimeout(() => setCopyState('idle'), 2400);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  useLayoutEffect(() => {
    if (editing) editor.current?.focus({ preventScroll: true });
  }, [editing]);

  if (!open) return null;
  const byId = new Map(agents.map((a) => [a.id, a]));
  const available = TARGETS.filter((id) => byId.get(id)?.available);
  const current = adapter !== 'custom' && byId.get(adapter)?.available ? adapter : undefined;
  const target = chosen ??
    (current && isMcpReady(byId.get(current)) ? current : undefined) ??
    available.find((id) => isMcpReady(byId.get(id))) ??
    TARGETS.find((id) => isMcpReady(byId.get(id))) ??
    current ??
    available[0] ??
    (adapter === 'custom' ? 'codex' : adapter);
  const agent = byId.get(target);
  const name = AGENTS[target];
  const ordered = [...available, ...TARGETS.filter((id) => !available.includes(id))];
  const visible = (available.length ? available : TARGETS).slice(0, 3);
  if (!visible.includes(target)) visible[Math.min(visible.length, 2)] = target;

  const generated = buildExternalAgentHandoffPrompt({
    preset,
    targetClientName: name,
    draftText: draft,
    recentTurns: messages.slice(-4).map(({ role, content }) => ({
      role, content: role === 'assistant' ? splitReply(content).body : content
    })),
    attachedDocRefs: snippets.map(({ docId, title, sourceLabel }) => ({ docId, title, sourceLabel })),
    enabledPackNames: packs.map((p) => p.customTitle || p.manifest.name),
    nickname
  });
  const slot = `${target}:${preset}`;
  const prompt = edits[slot]?.original === generated ? edits[slot].text : generated;

  function selectTarget(id: Target) {
    if (id === target) return;
    setChosen(id);
    setShowConfig(false);
    setCopyState('idle');
    setEditing(false);
  }
  function changeText(value: string) {
    setCopyState('idle');
    setEdits((prev) => {
      if (value === generated) {
        if (!(slot in prev)) return prev;
        const next = { ...prev };
        delete next[slot];
        return next;
      }
      return { ...prev, [slot]: { original: generated, text: value } };
    });
  }
  async function copyPrompt() {
    const copied = await copyTextToClipboard(prompt);
    setCopyState(copied ? 'copied' : 'failed');
    if (!copied) {
      setEditing(true);
      requestAnimationFrame(() => editor.current?.select());
    }
  }

  return (
    <dialog
      ref={dialog}
      className="j-handoff"
      aria-modal="true"
      aria-labelledby="j-handoff-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onPointerDown={(event) => { startedInside.current = event.target !== event.currentTarget; }}
      onClick={(event) => {
        const fromOutside = !startedInside.current;
        startedInside.current = false;
        if (event.target === event.currentTarget && fromOutside) onClose();
      }}
    >
      <div className="j-handoff-panel">
        <header className="j-handoff-head">
          <h2 id="j-handoff-title"><Send size={20} aria-hidden="true" />发给本地 Agent</h2>
          <button type="button" className="j-handoff-close" aria-label="关闭本地 Agent 弹窗" onClick={onClose}>
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        <div className="j-handoff-body">
          <div className="j-handoff-row">
            <span>接收方</span>
            <button
              type="button"
              className="j-handoff-status"
              aria-expanded={showConfig}
              data-linked={isMcpReady(agent)}
              onClick={() => setShowConfig(!showConfig)}
            >
              <i aria-hidden="true" />
              {mcpStatusLabel(agent)}
              <ChevronDown size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="j-handoff-targets" role="group" aria-label="接收方">
            {visible.map((id) => {
              const info = byId.get(id);
              const dotState = isMcpReady(info)
                ? 'linked'
                : info?.mcpLinkStatus === 'needs-update'
                  ? 'needs-update'
                  : undefined;
              return (
                <button
                  type="button"
                  key={id}
                  aria-pressed={target === id}
                  title={`${AGENTS[id]} · ${mcpStatusLabel(info)}`}
                  onClick={() => selectTarget(id)}
                >
                  <OnboardingAgentIcon id={id} />
                  <span>{AGENTS[id]}</span>
                  {dotState && <i className="j-handoff-dot" data-state={dotState} aria-hidden="true" />}
                </button>
              );
            })}
            <label className="j-handoff-more">
              更多 <ChevronDown size={14} aria-hidden="true" />
              <select aria-label="选择本地 Agent" value={target}
                onChange={(event) => selectTarget(event.target.value as Target)}>
                {ordered.map((id) => {
                  const info = byId.get(id);
                  const suffix = isMcpReady(info)
                    ? ' · 已接入 MCP'
                    : info?.mcpLinkStatus === 'needs-update'
                      ? ' · 需更新 MCP'
                      : info?.available
                        ? ' · 本机已安装'
                        : '';
                  return (
                    <option value={id} key={id}>
                      {AGENTS[id]}{suffix}
                    </option>
                  );
                })}
              </select>
            </label>
          </div>
          {showConfig && <McpSettings key={target} target={target} agent={agent} onLinked={onLinked} />}
          <div className="j-handoff-presets" role="group" aria-label="选择接力场景">
            {HANDOFF_PRESETS.map(({ id, shortLabel, description }) => {
              const Icon = ICONS[id];
              return (
                <button type="button" key={id} title={description} aria-pressed={preset === id}
                  onClick={() => { setPreset(id); setEditing(false); setCopyState('idle'); }}>
                  <Icon size={15} aria-hidden="true" />{shortLabel}
                </button>
              );
            })}
          </div>
          <div className="j-handoff-prompt">
            <div className="j-handoff-row">
              <span><FileText size={14} aria-hidden="true" />{editing ? '编辑提示词' : '提示词预览'}</span>
              {prompt !== generated && (
                <button type="button" onClick={() => changeText(generated)}>
                  <RotateCcw size={13} aria-hidden="true" />还原
                </button>
              )}
              <button type="button" onClick={() => setEditing(!editing)}>
                {editing ? <Check size={14} aria-hidden="true" /> : <Pencil size={13} aria-hidden="true" />}
                {editing ? '完成' : '编辑'}
              </button>
            </div>
            {editing ? (
              <textarea ref={editor} className="j-handoff-text" aria-label="编辑接力提示词"
                value={prompt} onChange={(event) => changeText(event.target.value)} />
            ) : (
              <div className="j-handoff-text" key={slot} tabIndex={0} aria-label="接力提示词预览">
                <JarvisMarkdownPreview content={prompt} />
              </div>
            )}
          </div>
        </div>
        <footer className="j-handoff-foot">
          <span role="status">
            {copyState === 'failed'
              ? '复制失败，请手动复制选中的提示词。'
              : copyState === 'copied'
                ? <>已复制，请粘贴到 <b>{name}</b> 发送</>
                : <>复制后粘贴到 <b>{name}</b> 发送</>}
          </span>
          <button type="button" className="j-handoff-primary" disabled={!prompt.trim()} onClick={() => void copyPrompt()}>
            {copyState === 'copied'
              ? <><Check size={16} aria-hidden="true" />已复制</>
              : <><Copy size={16} aria-hidden="true" />复制提示词</>}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
