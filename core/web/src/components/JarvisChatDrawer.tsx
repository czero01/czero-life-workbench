import {
  ArrowUp,
  ArrowUpRight,
  AudioLines,
  BookOpen,
  BriefcaseBusiness,
  ChevronDown,
  Compass,
  Cpu,
  FileText,
  History,
  Lightbulb,
  ListChecks,
  MessageCircle,
  Paperclip,
  Sparkles,
  Square,
  SquarePen,
  Trash2,
  X,
  Wrench,
  TriangleAlert
} from 'lucide-react';
import { JarvisNetwork } from './JarvisNetwork.js';
import { VoicePanel } from '../voice/VoicePanel.js';
import { useVoice } from '../voice/useVoice.js';
import type { VoiceTurn } from '../voice/voiceSession.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import { SourceIcon } from './SourceIcon.js';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  copyTextToClipboard,
  createChatSession,
  deleteChatSession,
  fetchAgentsStatus,
  fetchChatSessions,
  fetchLocalClis,
  fetchOnboardingPrompts,
  streamChatTurn,
  updateAgentPreferences
} from '../hooks/useV2Api.js';
import type {
  AgentPreferences,
  AgentsStatusResponse,
  AttachedKbSnippet,
  ChatMessage,
  ChatSession,
  ChatToolTrace,
  CitationRef,
  CliAdapterId,
  CliDetectionReport,
  OnboardingPromptId
} from '../types/v2.js';

export interface JarvisChatDrawerProps {
  open: boolean;
  nickname?: string;
  packs: ResolvedPack[];
  kbDocCount?: number;
  readerOpen?: boolean;
  onOpenKnowledge?: () => void;
  onOpenConnectors?: (connectorId?: string) => void;
  onClose: () => void;
  attachedSnippets: AttachedKbSnippet[];
  onRemoveSnippet: (docId: string) => void;
  onClearSnippets: () => void;
  onOpenKbDoc: (docId: string) => void;
  onGoToMcpHub: () => void;
  preferredAdapterId?: CliAdapterId | null;
  onWorkbenchMutated?: () => void;
}

interface StarterPromptItem {
  label: string;
  prompt: string;
  icon: React.ComponentType<{ size?: number }>;
  playbookId?: OnboardingPromptId;
  fallbackHint?: string;
}

const KB_STARTER_PROMPTS: StarterPromptItem[] = [
  {
    label: '梳理今日要事',
    prompt: '结合我的本地知识库，总结最近最紧急的 3 件跟进事项',
    icon: ListChecks
  },
  {
    label: '跟进项目',
    prompt: '帮我梳理最近与客户沟通的报价与项目进展，附上原文出处',
    icon: BriefcaseBusiness
  },
  {
    label: '寻找创作灵感',
    prompt: '对比我最近的行业资讯雷达和自媒体表现，给我 3 个爆款选题建议',
    icon: Lightbulb
  },
  {
    label: '现场捏一个专属模块',
    prompt: '我想给桌面新增一个专属兴趣模块，请先问我爱好并帮我现场捏成审美统一的独立板块放到桌面',
    icon: Sparkles,
    playbookId: 'craft-single-module',
    fallbackHint:
      '请先调用 workbench_list_catalog 了解规范，询问用户兴趣后调用 workbench_create_custom_pack 现场创造结构清晰、审美统一的独立模块并自动放上桌面。'
  }
];

const BEGINNER_STARTER_PROMPTS: StarterPromptItem[] = [
  {
    label: '排列今日待办',
    prompt: '帮我把今天的待办按优先级排一下',
    icon: ListChecks
  },
  {
    label: '整理灵感清单',
    prompt: '把我的灵感速记整理成行动清单',
    icon: Lightbulb
  },
  {
    label: '推荐接入数据源',
    prompt: '我该先接入哪些数据源？',
    icon: Compass
  },
  {
    label: '帮我接入知识库',
    prompt: '请先调用 connector_discover 扫描我本机的 Obsidian 笔记库、常用文档目录、本地 Agent 对话记录和精选外部信息源，帮我一步步对话式接入并完成同步',
    icon: BookOpen,
    playbookId: 'knowledge-onboarding',
    fallbackHint:
      '请调用 connector_discover 探测本机知识源，通过 connector_configure 保存非密钥配置并运行 connector_sync 同步入库，最后用简洁中文汇报。'
  },
  {
    label: '现场捏一个专属模块',
    prompt: '我想根据自己的爱好现场捏一个专属独立模块放到桌面，请先聊聊我平时喜欢什么，再通过 MCP 帮我实时创建出来',
    icon: Sparkles,
    playbookId: 'craft-single-module',
    fallbackHint:
      '请先调用 workbench_list_catalog 查看官方模板与统一审美规范，随后按需启用官方模板或调用 workbench_create_custom_pack 现场捏出审美统一的专属模块。'
  }
];

interface StreamingTurnState {
  statusText: string;
  content: string;
  toolTraces: ChatToolTrace[];
  citations: CitationRef[];
}

export const JarvisChatDrawer: React.FC<JarvisChatDrawerProps> = ({
  open,
  nickname,
  packs,
  kbDocCount,
  readerOpen,
  onOpenKnowledge,
  onOpenConnectors,
  onClose,
  attachedSnippets,
  onRemoveSnippet,
  onClearSnippets,
  onOpenKbDoc,
  onGoToMcpHub,
  preferredAdapterId,
  onWorkbenchMutated
}) => {
  const [cliReport, setCliReport] = useState<CliDetectionReport | null>(null);
  const [agentsStatus, setAgentsStatus] = useState<AgentsStatusResponse | null>(null);
  const [agentPreferences, setAgentPreferences] = useState<AgentPreferences>({
    defaultModels: {},
    linkedAgents: []
  });
  const [selectedAdapter, setSelectedAdapter] = useState<CliAdapterId>('codex');
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [pendingPlaybookHint, setPendingPlaybookHint] = useState<string | null>(null);
  const [customCommand, setCustomCommand] = useState('');
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  const [inputText, setInputText] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingTurn, setStreamingTurn] = useState<StreamingTurnState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedFallback, setCopiedFallback] = useState(false);

  const cliReportLoaded = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const previousPrompt = useRef('');
  const sessionRevision = useRef(0);
  const [brief, setBrief] = useState<number | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const loadedSessionIdRef = useRef<string | null>(null);
  const voice = useVoice(open, (turn) => handleSendMessage(turn), setErrorMsg);
  const inCall = !!voice.view;

  const loadBootstrap = useCallback(
    async (cancelled: () => boolean) => {
      const revision = sessionRevision.current;
      const [clisRes, sessionsRes, agentsRes] = await Promise.allSettled([
        fetchLocalClis(),
        fetchChatSessions(),
        fetchAgentsStatus()
      ]);

      if (cancelled()) return;

      const resolvedPrefs: AgentPreferences | undefined =
        agentsRes.status === 'fulfilled'
          ? agentsRes.value.agentPreferences
          : clisRes.status === 'fulfilled'
            ? clisRes.value.agentPreferences
            : undefined;

      if (agentsRes.status === 'fulfilled') {
        setAgentsStatus(agentsRes.value);
      }
      if (resolvedPrefs) {
        setAgentPreferences(resolvedPrefs);
      }

      const validCliIds = new Set<CliAdapterId>(['codex', 'claude', 'opencode', 'gemini', 'custom']);
      const savedAdapter =
        resolvedPrefs?.defaultAdapter && validCliIds.has(resolvedPrefs.defaultAdapter as CliAdapterId)
          ? (resolvedPrefs.defaultAdapter as CliAdapterId)
          : undefined;

      if (clisRes.status === 'fulfilled') {
        const report = clisRes.value;
        const initial = !cliReportLoaded.current;
        cliReportLoaded.current = true;
        setCliReport(report);
        if (preferredAdapterId) {
          setSelectedAdapter(preferredAdapterId);
        } else if (initial && !loadedSessionIdRef.current) {
          const savedAvailable =
            savedAdapter &&
            report.clis.some((c) => c.id === savedAdapter && (c.available || savedAdapter === 'custom'));
          if (savedAvailable && savedAdapter) {
            setSelectedAdapter(savedAdapter);
          } else if (report.recommendedAdapter) {
            setSelectedAdapter(report.recommendedAdapter);
          }
        }
      } else {
        setErrorMsg('暂时无法检测本机引擎，请检查工作台服务。');
      }

      if (sessionsRes.status === 'fulfilled' && revision === sessionRevision.current) {
        const list = sessionsRes.value;
        setSessions(list);
        setActiveSessionId((prev) => {
          if (prev && list.some((s) => s.id === prev)) return prev;
          return null;
        });
      }
    },
    [preferredAdapterId]
  );

  useEffect(() => {
    setSelectedModel(agentPreferences.defaultModels?.[selectedAdapter] ?? '');
  }, [selectedAdapter, agentPreferences.defaultModels]);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    void loadBootstrap(() => stale);
    return () => {
      stale = true;
    };
  }, [open, loadBootstrap]);

  useEffect(() => {
    if (preferredAdapterId) {
      setSelectedAdapter(preferredAdapterId);
    }
  }, [preferredAdapterId]);

  // Open with the network. Restore a conversation only when explicitly selected.
  useEffect(() => {
    if (!activeSessionId) {
      if (loadedSessionIdRef.current !== null) {
        loadedSessionIdRef.current = null;
        setMessages([]);
      }
      return;
    }
    if (loadedSessionIdRef.current === activeSessionId) {
      return;
    }
    const found = sessions.find((s) => s.id === activeSessionId);
    if (found) {
      loadedSessionIdRef.current = activeSessionId;
      setMessages(found.messages);
    }
  }, [activeSessionId, sessions]);

  useEffect(() => {
    // Only scroll this transcript, never the workbench behind the overlay.
    const feed = messagesEndRef.current?.closest('.j-feed');
    if (open && feed) feed.scrollTop = feed.scrollHeight;
  }, [open, inCall, messages.length, streamingTurn?.content, streamingTurn?.toolTraces.length]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [inputText, open, inCall]);

  useEffect(() => {
    if (!open) return;
    const last = document.activeElement as HTMLElement | null;
    if (!window.matchMedia?.('(pointer:coarse)').matches) {
      inputRef.current?.focus({ preventScroll: true });
    } else {
      dialogRef.current?.querySelector<HTMLButtonElement>('.j-exit')?.focus({ preventScroll: true });
    }
    return () => {
      setHistoryOpen(false);
      setBrief(null);
      last?.focus({ preventScroll: true });
    };
  }, [open]);

  // Mobile keyboards can shrink the visual viewport without changing CSS vh.
  useEffect(() => {
    const viewport = window.visualViewport;
    const dialog = dialogRef.current;
    if (!open || !viewport || !dialog) return;
    function fitKeyboard() {
      if (!viewport || !dialog || viewport.scale !== 1) return;
      const resized = window.innerHeight - viewport.height > 90;
      dialog.dataset.keyboard = String(resized);
      dialog.style.top = resized ? viewport.offsetTop + 'px' : '';
      dialog.style.height = resized ? viewport.height + 'px' : '';
    }
    fitKeyboard();
    viewport.addEventListener('resize', fitKeyboard);
    viewport.addEventListener('scroll', fitKeyboard);
    return () => {
      viewport.removeEventListener('resize', fitKeyboard);
      viewport.removeEventListener('scroll', fitKeyboard);
    };
  }, [open]);

  useEffect(() => {
    if (!open || readerOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.key === 'Escape' || e.key === 'Esc') && !e.isComposing) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (inCall) voice.stop();
        else if (historyOpen) setHistoryOpen(false);
        else if (brief !== null) setBrief(null);
        else onClose();
      }
      if (e.key === 'Tab') {
        const items = dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:enabled, select:enabled, textarea:enabled, input:enabled, summary'
        );
        const visible = items && Array.from(items).filter((el) => el.getClientRects().length);
        if (!visible?.length) return;
        const first = visible[0],
          last = visible[visible.length - 1];
        if (
          !dialogRef.current?.contains(document.activeElement) ||
          document.activeElement === (e.shiftKey ? first : last)
        ) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    };
    const outside = (event: PointerEvent) => {
      if (!historyRef.current?.contains(event.target as Node)) setHistoryOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('pointerdown', outside);
    };
  }, [open, onClose, readerOpen, historyOpen, brief, inCall, voice.stop]);

  // A closed overlay can continue a turn. Stop only when the parent unmounts.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  if (!open) return null;

  const hasAvailableCli = (cliReport?.availableCount ?? 0) > 0;
  const selectedAvailable = cliReport?.clis.find((c) => c.id === selectedAdapter)?.available;

  const handleCreateSession = async () => {
    setErrorMsg(null);
    setHistoryOpen(false);
    try {
      const created = await createChatSession({
        adapterId: selectedAdapter,
        title: '新对话'
      });
      sessionRevision.current++;
      inputRef.current?.focus({ preventScroll: true });
      setInputText('');
      setBrief(null);
      loadedSessionIdRef.current = created.id;
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(created.id);
      setMessages([]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteSession = async () => {
    if (!activeSessionId) return;
    setErrorMsg(null);
    try {
      await deleteChatSession(activeSessionId);
      sessionRevision.current++;
      setSessions((prev) => prev.filter((s) => s.id !== activeSessionId));
      setActiveSessionId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStopStream = () => {
    abortRef.current?.abort();
  };

  const handleCopyFallbackPrompt = async () => {
    const contextBlock =
      attachedSnippets.length > 0
        ? attachedSnippets
            .map(
              (s, i) =>
                `[参考片段 ${i + 1}] 《${s.title}》（${s.sourceLabel} / docId: ${s.docId}）\n${s.snippet}`
            )
            .join('\n\n')
        : '（未附加特定片段，请先调用 czero-workbench MCP 的 kb_search 检索本地知识库）';
    const userQuestion =
      inputText.trim() || '请结合我的 C-Zero 个人工作台与本地知识库，给出今天的重点待办与建议。';

    const composed = `请使用已挂载的 czero-workbench MCP 工具回答我的问题。\n\n### 附加知识库上下文\n${contextBlock}\n\n### 我的提问\n${userQuestion}`;
    const ok = await copyTextToClipboard(composed);
    if (ok) {
      setCopiedFallback(true);
      window.setTimeout(() => setCopiedFallback(false), 2200);
    }
  };

  async function handleSendMessage(spoken?: VoiceTurn): Promise<string> {
    const text = (spoken?.text ?? inputText).trim();
    if (!text || streaming || spoken?.signal.aborted) return '';
    setHistoryOpen(false);

    setErrorMsg(null);
    const contextToSend = [...attachedSnippets];
    const userMsg: ChatMessage = {
      id: `local-u-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
      adapterId: selectedAdapter,
      attachedContext: contextToSend.length > 0 ? contextToSend : undefined
    };

    setMessages((prev) => [...prev, userMsg]);
    if (!spoken) setInputText('');
    if (contextToSend.length > 0) {
      onClearSnippets();
    }

    const controller = new AbortController();
    const interrupt = () => controller.abort();
    spoken?.signal.addEventListener('abort', interrupt, { once: true });
    abortRef.current = controller;
    setBrief(null);
    setStreaming(true);

    let accumulatedText = '';
    let accumulatedTools: ChatToolTrace[] = [];
    let accumulatedCitations: CitationRef[] = [];
    let resolvedSessionId = activeSessionId;
    let encounteredError: string | null = null;

    setStreamingTurn({
      statusText: `正在唤醒本机 ${selectedAdapter} CLI...`,
      content: '',
      toolTraces: [],
      citations: []
    });

    const effectiveSystemHint = spoken
      ? '当前是实时语音对话。请用自然、简洁、适合朗读的中文回答。先说结论，通常只说一到三句，避免表格、网址和长篇清单。需要执行操作时先确认语音转写的意图。'
      : pendingPlaybookHint ?? undefined;
    if (!spoken && pendingPlaybookHint) {
      setPendingPlaybookHint(null);
    }

    try {
      await streamChatTurn({
        sessionId: activeSessionId ?? undefined,
        adapterId: selectedAdapter,
        model: selectedModel.trim() || undefined,
        message: text,
        systemPromptHint: effectiveSystemHint,
        attachedContext: contextToSend.length > 0 ? contextToSend : undefined,
        customCommand: selectedAdapter === 'custom' ? customCommand.trim() || undefined : undefined,
        signal: controller.signal,
        onEvent: (evt) => {
          if (evt.type === 'status') {
            setStreamingTurn((prev) => (prev ? { ...prev, statusText: evt.message } : prev));
          } else if (evt.type === 'text_delta') {
            accumulatedText += evt.text;
            spoken?.update(accumulatedText);
            setStreamingTurn((prev) => (prev ? { ...prev, content: accumulatedText } : prev));
          } else if (evt.type === 'tool_call') {
            accumulatedTools = [
              ...accumulatedTools,
              {
                callId: evt.callId,
                toolName: evt.toolName,
                server: evt.server,
                input: evt.input
              }
            ];
            setStreamingTurn((prev) =>
              prev
                ? {
                    ...prev,
                    statusText: `正在调用 MCP 工具：${evt.toolName}`,
                    toolTraces: accumulatedTools
                  }
                : prev
            );
          } else if (evt.type === 'tool_result') {
            let matched = false;
            accumulatedTools = accumulatedTools.map((trace) => {
              if (
                !matched &&
                ((evt.callId && trace.callId === evt.callId) ||
                  (!evt.callId && evt.toolName && trace.toolName === evt.toolName && !trace.summary))
              ) {
                matched = true;
                return {
                  ...trace,
                  output: evt.output,
                  summary: evt.summary ?? (evt.isError ? '调用返回错误' : '已完成'),
                  isError: evt.isError
                };
              }
              return trace;
            });
            if (!matched) {
              accumulatedTools = [
                ...accumulatedTools,
                {
                  callId: evt.callId,
                  toolName: evt.toolName ?? 'mcp-tool',
                  output: evt.output,
                  summary: evt.summary,
                  isError: evt.isError
                }
              ];
            }
            setStreamingTurn((prev) => (prev ? { ...prev, toolTraces: accumulatedTools } : prev));
          } else if (evt.type === 'citation') {
            if (!accumulatedCitations.some((c) => c.docId === evt.citation.docId)) {
              accumulatedCitations = [...accumulatedCitations, evt.citation];
              setStreamingTurn((prev) => (prev ? { ...prev, citations: accumulatedCitations } : prev));
            }
          } else if (evt.type === 'error') {
            encounteredError = evt.message;
            setErrorMsg(evt.message);
          } else if (evt.type === 'done') {
            resolvedSessionId = evt.sessionId || resolvedSessionId;
            if (evt.fullText) {
              accumulatedText = evt.fullText;
            }
            if (evt.citations && evt.citations.length > 0) {
              const merged = [...accumulatedCitations];
              for (const c of evt.citations) {
                if (!merged.some((x) => x.docId === c.docId)) merged.push(c);
              }
              accumulatedCitations = merged;
            }
          }
        }
      });

      const assistantMsg: ChatMessage = {
        id: `local-a-${Date.now()}`,
        role: 'assistant',
        content:
          accumulatedText ||
          (encounteredError ? `调用出错：${encounteredError}` : '（本轮未返回文本内容）'),
        createdAt: new Date().toISOString(),
        adapterId: selectedAdapter,
        toolTraces: accumulatedTools.length > 0 ? accumulatedTools : undefined,
        citations: accumulatedCitations.length > 0 ? accumulatedCitations : undefined,
        status: encounteredError ? 'error' : 'completed',
        errorMessage: encounteredError ?? undefined
      };

      setMessages((prev) => [...prev, assistantMsg]);

      // Keep local session cache in sync & refresh persisted sessions without clobbering active messages
      if (resolvedSessionId) {
        loadedSessionIdRef.current = resolvedSessionId;
        setActiveSessionId(resolvedSessionId);
        setSessions((prev) =>
          prev.map((s) =>
            s.id === resolvedSessionId
              ? {
                  ...s,
                  updatedAt: new Date().toISOString(),
                  messages: [...s.messages, userMsg, assistantMsg]
                }
              : s
          )
        );
      }
      const revision = ++sessionRevision.current;
      fetchChatSessions()
        .then((fresh) => {
          if (revision !== sessionRevision.current) return;
          setSessions((prev) => {
            if (!resolvedSessionId) return fresh;
            const localSession = prev.find((s) => s.id === resolvedSessionId);
            return fresh.map((s) =>
              s.id === resolvedSessionId &&
              localSession &&
              s.messages.length < localSession.messages.length
                ? { ...s, messages: localSession.messages }
                : s
            );
          });
          if (resolvedSessionId && fresh.some((s) => s.id === resolvedSessionId)) {
            loadedSessionIdRef.current = resolvedSessionId;
            setActiveSessionId(resolvedSessionId);
          }
        })
        .catch(() => undefined);

      if (accumulatedTools.some((t) => t.toolName.includes('workbench_'))) {
        onWorkbenchMutated?.();
      }
      if (encounteredError && spoken) throw new Error(encounteredError);
      return accumulatedText;
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (isAbort) {
        setMessages((prev) => [
          ...prev,
          {
            id: `local-abort-${Date.now()}`,
            role: 'assistant',
            content: accumulatedText ? `${accumulatedText}\n\n[已手动停止生成]` : '[已手动停止生成]',
            createdAt: new Date().toISOString(),
            adapterId: selectedAdapter,
            toolTraces: accumulatedTools.length > 0 ? accumulatedTools : undefined,
            citations: accumulatedCitations.length > 0 ? accumulatedCitations : undefined,
            status: 'aborted'
          }
        ]);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
      }
      if (spoken) throw err;
      return '';
    } finally {
      spoken?.signal.removeEventListener('abort', interrupt);
      abortRef.current = null;
      setStreaming(false);
      setStreamingTurn(null);
    }
  }

  const renderToolTraces = (traces?: ChatToolTrace[]) => {
    if (!traces || traces.length === 0) return null;
    return (
      <div className="cz-chat-tools-list" aria-label="MCP 工具调用轨迹">
        {traces.map((trace, idx) => (
          <details
            key={trace.callId ?? `${trace.toolName}-${idx}`}
            className={`cz-tool-trace${trace.isError ? ' is-error' : ''}`}
          >
            <summary className="cz-tool-trace-summary">
              <span className="cz-tool-trace-icon" aria-hidden="true">
                {trace.isError ? <TriangleAlert size={14} /> : <Wrench size={14} />}
              </span>
              <span className="cz-mono-num cz-tool-trace-name">{trace.toolName}</span>
              {trace.server && <span className="cz-muted-text cz-mono-num">@{trace.server}</span>}
              {trace.summary && <span className="cz-tool-trace-status">{trace.summary}</span>}
            </summary>
            <div className="cz-tool-trace-detail">
              {trace.input !== undefined && (
                <div>
                  <span className="cz-section-mini-label">入参</span>
                  <pre className="cz-tool-pre">
                    <code>{JSON.stringify(trace.input, null, 2)}</code>
                  </pre>
                </div>
              )}
              {trace.output !== undefined && (
                <div>
                  <span className="cz-section-mini-label">返回</span>
                  <pre className="cz-tool-pre">
                    <code>
                      {typeof trace.output === 'string'
                        ? trace.output.slice(0, 800)
                        : JSON.stringify(trace.output, null, 2).slice(0, 800)}
                    </code>
                  </pre>
                </div>
              )}
            </div>
          </details>
        ))}
      </div>
    );
  };

  const renderCitations = (citations?: CitationRef[]) => {
    if (!citations || citations.length === 0) return null;
    return (
      <div className="cz-chat-citations" aria-label="知识库引用出处">
        {citations.map((cit) => (
          <button
            key={cit.docId}
            type="button"
            className="cz-citation-pill"
            onClick={() => onOpenKbDoc(cit.docId)}
            title={`查看原文：${cit.title || cit.docId}`}
          >
            <span aria-hidden="true">
              <FileText size={15} />
            </span>
            <span>{cit.title || cit.docId}</span>
            {cit.sourceLabel && <span className="cz-citation-source">{cit.sourceLabel}</span>}
          </button>
        ))}
      </div>
    );
  };

  const compact = !inCall && (messages.length > 0 || !!streamingTurn);
  const phase = streamingTurn
    ? streamingTurn.toolTraces.some((trace) => !trace.summary && trace.output === undefined)
      ? 'tools'
      : streamingTurn.content
        ? 'answering'
        : 'thinking'
    : inputText.trim()
      ? 'composing'
      : 'idle';
  const sources =
    attachedSnippets.length +
    (streamingTurn?.citations.length ?? messages.at(-1)?.citations?.length ?? 0);
  const status = streamingTurn
    ? { tools: '正在调用工具', answering: '正在回答', thinking: '正在思考', idle: '', composing: '' }[
        phase
      ]
    : !cliReport
      ? errorMsg
        ? '连接异常'
        : '正在连接'
      : !hasAvailableCli
        ? '桌面端模式'
        : selectedAvailable
          ? '本机就绪'
          : '引擎未就绪';
  const options = cliReport?.clis ?? [
    { id: 'codex', name: 'OpenAI Codex', available: false },
    { id: 'claude', name: 'Claude Code', available: false },
    { id: 'opencode', name: 'OpenCode', available: false },
    { id: 'gemini', name: 'Gemini CLI', available: false }
  ];
  const adapterNames = {
    codex: 'Codex',
    claude: 'Claude Code',
    opencode: 'OpenCode',
    gemini: 'Gemini',
    custom: '自定义 CLI'
  };
  const focusInput = () => inputRef.current?.focus({ preventScroll: true });
  const currentAgentInfo =
    agentsStatus?.agents.find((a) => a.id === selectedAdapter || a.cliAdapterId === selectedAdapter) ??
    cliReport?.agents?.find((a) => a.id === selectedAdapter || a.cliAdapterId === selectedAdapter) ??
    null;
  const modelOptions = currentAgentInfo?.recommendedModels ?? [];

  const handleModelChange = async (nextModel: string) => {
    setSelectedModel(nextModel);
    try {
      const res = await updateAgentPreferences({
        defaultModels: { [selectedAdapter]: nextModel.trim() || null }
      });
      setAgentPreferences(res.agentPreferences);
    } catch {
      // Keep local selection even if preference persistence endpoint is unavailable in mocks
    }
  };

  const handleSelectStarterPrompt = (item: StarterPromptItem) => {
    insertPrompt(item.prompt);
    if (item.playbookId) {
      setPendingPlaybookHint(item.fallbackHint ?? null);
      void fetchOnboardingPrompts()
        .then((res) => {
          const built = res.prompts?.[item.playbookId!];
          if (built?.systemPrompt) {
            setPendingPlaybookHint(built.systemPrompt);
          }
        })
        .catch(() => undefined);
    } else {
      setPendingPlaybookHint(null);
    }
  };

  const insertPrompt = (prompt: string, focus = true) => {
    const previous = previousPrompt.current;
    setInputText((prev) => {
      if (prev === prompt || prev.endsWith('\n' + prompt)) return prev;
      if (!prev.trim() || prev === previous) return prompt;
      if (previous && prev.endsWith('\n' + previous)) return prev.slice(0, -previous.length) + prompt;
      return prev + '\n' + prompt;
    });
    previousPrompt.current = prompt;
    if (focus) {
      setBrief(null);
      focusInput();
    }
  };

  return (
    <div
      className="j-space"
      role="dialog"
      aria-modal="true"
      aria-label="贾维斯指挥对话舱"
      ref={dialogRef}
      data-compact={compact}
      data-voice={voice.view?.phase}
      data-state={phase}
    >
      <header className="j-top">
        <div className="j-brand">
          <svg
            viewBox="0 0 40 40"
            width="34"
            height="34"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.45"
            aria-hidden="true"
          >
            {Array.from({ length: 12 }, (_, i) => (
              <ellipse
                key={i}
                cx="20"
                cy="20"
                rx="7"
                ry="18"
                transform={'rotate(' + i * 15 + ' 20 20)'}
              />
            ))}
          </svg>
          <span>JARVIS</span>
          <small role="status">
            <i />
            {inCall ? '语音对话' : status}
          </small>
        </div>
        <div className="j-actions">
          {!inCall && (
            <>
              <div ref={historyRef} className="j-history">
                <button
                  type="button"
                  className="j-action"
                  aria-label="切换对话会话"
                  aria-expanded={historyOpen}
                  disabled={streaming}
                  onClick={() => setHistoryOpen((prev) => !prev)}
                  title="历史对话"
                >
                  <History size={17} />
                  <span>历史对话</span>
                </button>
                {historyOpen && (
                  <div className="j-history-menu">
                    <strong>历史对话</strong>
                    {!sessions.length && <p>暂无历史对话</p>}
                    {sessions.map((session) => (
                      <button
                        type="button"
                        key={session.id}
                        aria-current={session.id === activeSessionId}
                        onClick={() => {
                          sessionRevision.current++;
                          setErrorMsg(null);
                          setBrief(null);
                          setActiveSessionId(session.id);
                          setSelectedAdapter(session.adapterId);
                          setHistoryOpen(false);
                        }}
                      >
                        <MessageCircle size={16} />
                        <span>{session.title || '新对话'}</span>
                        <small>{session.messages.length} 条</small>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {activeSessionId && (
                <button
                  type="button"
                  className="j-action j-trash"
                  aria-label="删除当前会话"
                  title="删除当前会话"
                  disabled={streaming}
                  onClick={() => {
                    if (!messages.length || window.confirm('要删除当前对话和所有消息吗？'))
                      void handleDeleteSession();
                  }}
                >
                  <Trash2 size={16} />
                </button>
              )}
              <button
                className="j-action j-new"
                type="button"
                disabled={streaming}
                aria-label="新对话"
                title="新对话"
                onClick={() => void handleCreateSession()}
              >
                <SquarePen size={16} />
                <span>新对话</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="j-action j-exit"
            aria-label="关闭贾维斯对话舱"
            title="关闭 (Esc)"
            onClick={onClose}
          >
            <X size={19} />
          </button>
        </div>
      </header>

      <div className="j-main">
        <JarvisNetwork
          voice={voice.view}
          onVoiceAction={voice.action}
          nickname={nickname}
          brief={brief}
          onBrief={setBrief}
          phase={phase}
          sources={sources}
          packs={packs}
          kbDocCount={kbDocCount}
          compact={compact}
          retrieving={streamingTurn?.toolTraces.some((t) => t.toolName.includes('kb_') && !t.summary)}
          onTopic={insertPrompt}
          onFocus={focusInput}
        />
        {compact && (
          <div className="j-feed" role="log" aria-label="对话内容">
            <div className="j-feed-inner">
              {messages.map((msg) => (
                <article key={msg.id} className={`cz-chat-bubble is-${msg.role}`}>
                  <div className="cz-chat-bubble-meta">
                    <strong>{msg.role === 'user' ? '你' : '贾维斯'}</strong>
                    {msg.adapterId && msg.role === 'assistant' && (
                      <span className="cz-badge cz-mono-num">{msg.adapterId}</span>
                    )}
                  </div>

                  {msg.attachedContext && msg.attachedContext.length > 0 && (
                    <div className="cz-attached-chips-row">
                      {msg.attachedContext.map((ctx) => (
                        <button
                          key={ctx.docId}
                          type="button"
                          className="cz-context-chip is-readonly"
                          onClick={() => onOpenKbDoc(ctx.docId)}
                        >
                          <Paperclip size={14} />
                          <span>{ctx.title}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {renderToolTraces(msg.toolTraces)}

                  <div className="cz-chat-bubble-text">{msg.content}</div>

                  {renderCitations(msg.citations)}
                </article>
              ))}

              {streamingTurn && (
                <article className="cz-chat-bubble is-assistant is-streaming" aria-live="polite">
                  <div className="cz-chat-bubble-meta">
                    <strong>贾维斯</strong>
                    <span className="cz-stream-status-pill">
                      <span className="cz-status-dot" aria-hidden="true" />
                      {streamingTurn.statusText}
                    </span>
                  </div>

                  {renderToolTraces(streamingTurn.toolTraces)}

                  {streamingTurn.content && (
                    <div className="cz-chat-bubble-text">{streamingTurn.content}</div>
                  )}

                  {renderCitations(streamingTurn.citations)}
                </article>
              )}

              <div ref={messagesEndRef} />
            </div>
          </div>
        )}
        {voice.view ? (
          <VoicePanel
            view={voice.view}
            stop={voice.stop}
            action={voice.action}
            transfer={() => {
              voice.transfer();
              requestAnimationFrame(focusInput);
            }}
            retrieving={phase === 'tools'}
          />
        ) : (
          <div className="j-bottom">
            {errorMsg && (
              <div className="j-error" role="alert">
                <span>{errorMsg}</span>
                <button type="button" aria-label="关闭错误提示" onClick={() => setErrorMsg(null)}>
                  <X size={16} />
                </button>
              </div>
            )}
            {cliReport && !hasAvailableCli && (
              <section className="j-fallback" aria-label="桌面端 GUI Agent 优雅降级指引">
                <span>
                  未检测到本机命令行工具，可在{' '}
                  {(
                    cliReport.fallbackAdvice.supportedGuiClients ?? [
                      'WorkBuddy',
                      'DeepSeek Harness',
                      'Cursor'
                    ]
                  ).map((name, i) => (
                    <React.Fragment key={name}>
                      {i > 0 && '、'}
                      <b>{name}</b>
                    </React.Fragment>
                  ))}{' '}
                  中继续
                </span>
                <div>
                  <button type="button" onClick={() => void handleCopyFallbackPrompt()}>
                    {copiedFallback ? '已复制' : '复制上下文 + 提问'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onGoToMcpHub();
                    }}
                  >
                    前往 MCP 一键配置 <ArrowUpRight size={13} />
                  </button>
                </div>
              </section>
            )}
            <div className="j-composer">
              {attachedSnippets.length > 0 && (
                <div className="cz-attached-chips-bar" aria-label="已附加的知识库上下文片段">
                  {attachedSnippets.map((chip) => {
                    return (
                      <span key={chip.docId} className="cz-context-chip">
                        {chip.connectorId ? (
                          <SourceIcon id={chip.connectorId} small />
                        ) : (
                          <Paperclip size={14} />
                        )}
                        <span className="cz-context-chip-title">{chip.title}</span>
                        <button
                          type="button"
                          aria-label={`移除上下文 ${chip.title}`}
                          onClick={() => onRemoveSnippet(chip.docId)}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {selectedAdapter === 'custom' && (
                <input
                  className="j-custom"
                  type="text"
                  aria-label="自定义 CLI 模板"
                  placeholder="自定义 CLI 模板，例如 my-cli --prompt {{prompt}}"
                  value={customCommand}
                  onChange={(e) => setCustomCommand(e.target.value)}
                />
              )}
              <textarea
                ref={inputRef}
                rows={1}
                aria-label="输入给贾维斯的指令或问题"
                placeholder={
                  streaming
                    ? '贾维斯正在处理…'
                    : attachedSnippets.length
                      ? '想了解这些资料的哪些内容？'
                      : '告诉贾维斯你想做什么…'
                }
                value={inputText}
                disabled={streaming}
                onChange={(e) => {
                  setBrief(null);
                  setInputText(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    e.keyCode !== 229
                  ) {
                    e.preventDefault();
                    void handleSendMessage();
                  }
                }}
              />
              <div className="j-tools">
                <label className="j-engine">
                  <span className="j-engine-light" data-available={!!selectedAvailable} />
                  {adapterNames[selectedAdapter]}
                  <ChevronDown size={14} />
                  <select
                    aria-label="选择本机 AI CLI 引擎"
                    value={selectedAdapter}
                    disabled={streaming}
                    onChange={(e) => setSelectedAdapter(e.target.value as CliAdapterId)}
                  >
                    {options.map((cli) => (
                      <option key={cli.id} value={cli.id}>
                        {cli.name} {cli.available ? '· 已就绪' : '· 未检测到'}
                      </option>
                    ))}
                    {selectedAdapter === 'custom' && !options.some((c) => c.id === 'custom') && (
                      <option value="custom">自定义 CLI</option>
                    )}
                  </select>
                </label>
                {(modelOptions.length > 0 || selectedModel) && (
                  <label className="j-model-pill" title="切换当前引擎的默认模型">
                    <Cpu size={13} aria-hidden="true" />
                    <span>
                      {selectedModel
                        ? modelOptions.find((m) => m.id === selectedModel)?.label ?? selectedModel
                        : '默认模型'}
                    </span>
                    <ChevronDown size={12} aria-hidden="true" />
                    <select
                      aria-label="选择对话模型"
                      value={selectedModel}
                      disabled={streaming}
                      onChange={(e) => void handleModelChange(e.target.value)}
                    >
                      <option value="">默认模型</option>
                      {modelOptions.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                      {selectedModel && !modelOptions.some((m) => m.id === selectedModel) && (
                        <option value={selectedModel}>{selectedModel}</option>
                      )}
                    </select>
                  </label>
                )}
                {kbDocCount === 0 && (onOpenConnectors || onOpenKnowledge) ? (
                  <button
                    type="button"
                    className="j-attach j-attach-empty"
                    onClick={() => {
                      if (onOpenConnectors) {
                        onClose();
                        onOpenConnectors();
                      } else {
                        onOpenKnowledge?.();
                      }
                    }}
                    disabled={streaming}
                    title="前往数据源接入你的第一份笔记、邮件或文档"
                  >
                    <BookOpen size={16} />
                    <span>个人知识库 · 待接入</span>
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </button>
                ) : onOpenKnowledge ? (
                  <button
                    type="button"
                    className="j-attach"
                    onClick={onOpenKnowledge}
                    disabled={streaming}
                    title="打开知识库，选择资料带入对话"
                  >
                    <BookOpen size={16} />
                    知识库{kbDocCount ? <small>{kbDocCount}</small> : null}
                  </button>
                ) : null}
                {!streaming && (
                  <button
                    type="button"
                    className="j-start-voice"
                    aria-label="开启实时语音对话"
                    title="实时语音对话 · 在本机识别普通话"
                    onClick={() => {
                      if (
                        !selectedAvailable &&
                        !(selectedAdapter === 'custom' && customCommand.trim())
                      ) {
                        setErrorMsg('请先选择一个可用的对话引擎，再开启语音。');
                        return;
                      }
                      setBrief(null);
                      setErrorMsg(null);
                      setHistoryOpen(false);
                      voice.start();
                    }}
                  >
                    <AudioLines size={19} />
                    <span>语音对话</span>
                  </button>
                )}
                {streaming ? (
                  <button
                    type="button"
                    className="j-send"
                    aria-label="停止生成"
                    title="停止生成"
                    onClick={handleStopStream}
                  >
                    <Square size={14} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="j-send"
                    aria-label="发送"
                    title="发送 (Enter)"
                    disabled={!inputText.trim()}
                    onClick={() => void handleSendMessage()}
                  >
                    <ArrowUp size={22} strokeWidth={2.35} />
                  </button>
                )}
              </div>
            </div>
            {!compact && (
              <div className="j-suggestions" aria-label="推荐问题">
                {((kbDocCount ?? 0) > 0 ? KB_STARTER_PROMPTS : BEGINNER_STARTER_PROMPTS).map(
                  (item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        type="button"
                        key={item.prompt}
                        title={item.prompt}
                        onClick={() => handleSelectStarterPrompt(item)}
                      >
                        <Icon size={16} />
                        {item.label}
                      </button>
                    );
                  }
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
