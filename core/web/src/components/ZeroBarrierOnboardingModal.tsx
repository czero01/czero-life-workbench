import {
  AgentModelPicker,
  AgentThinkingDepthPicker,
  THINKING_DEPTH_OPTIONS
} from './AgentModelPicker.js';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  MessageSquare,
  RefreshCw,
  Rss,
  Settings2,
  Square,
  Wrench,
  X
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ResolvedPack } from '../../../schema/workbench.js';
import {
  copyTextToClipboard,
  fetchAgentsStatus,
  fetchOnboardingDiscovery,
  fetchOnboardingPrompts,
  linkLocalAgent,
  streamChatTurn,
  updateAgentPreferences
} from '../hooks/useV2Api.js';
import type {
  AgentPreferences,
  AgentsStatusResponse,
  BuiltOnboardingPrompt,
  ChatToolTrace,
  CliAdapterId,
  DetectedAgentInfo,
  LinkAgentResponse,
  LocalAgentId,
  OnboardingDiscoveryResponse,
  OnboardingPromptId,
  ThinkingDepth
} from '../types/v2.js';
import { OnboardingAgentIcon } from './OnboardingAgentIcon.js';
import '../styles/onboarding.css';

export interface ZeroBarrierOnboardingModalProps {
  open: boolean;
  initialStep?: 1 | 2 | 3;
  packs: ResolvedPack[];
  enabledPackIds: string[];
  kbDocCount: number;
  connectorsConfiguredCount: number;
  onClose: (meta?: { completed?: boolean }) => void;
  onWorkbenchMutated: () => void;
  onOpenManualHobbyStudio?: () => void;
  onOpenConnectors?: () => void;
}

interface InlineTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  statusText?: string;
  toolTraces?: ChatToolTrace[];
  isError?: boolean;
}

const STEP_META = [
  { step: 1, title: '连接 AI', heading: '选择你的 AI 助手', hint: '连接后，助手就能帮你整理资料、定制工作台。' },
  { step: 2, title: '接入知识库', heading: '想让 AI 了解哪些资料？', hint: '勾选要接入的来源，或直接告诉助手资料放在哪里。' },
  { step: 3, title: '定制桌面', heading: '你想在桌面上看到什么？', hint: '选几个感兴趣的主题，助手会为你添加相应的模块。' }
] as const;

const KNOWLEDGE_QUICK_INTENTS: Array<{ id: string; label: string; prompt: string }> = [
  {
    id: 'obsidian',
    label: '接入我的 Obsidian 笔记库',
    prompt: '请查找本机的 Obsidian 笔记库，将笔记同步到知识库。'
  },
  {
    id: 'agent-logs',
    label: '接入 AI 对话记录',
    prompt: '请查找本机 AI 助手的历史对话记录，并同步到知识库。'
  },
  {
    id: 'external-feeds',
    label: '订阅 AI 与行业资讯',
    prompt: '请帮我订阅推荐的 AI 与行业资讯，完成首次同步。'
  },
  {
    id: 'auto-all',
    label: '帮我全自动扫描并接入',
    prompt: '请全自动帮我扫描本机可安全接入的知识源（Obsidian 笔记、常用文档目录、本地 Agent 对话记录和精选外部信息源），逐一配置非密钥数据源并执行首次同步，最后汇报入库结果。'
  }
];

const OFFICIAL_HOBBY_INSPIRATIONS = [
  '健身减脂',
  '每日私厨与清库存',
  '学习与阅读',
  '旅行户外与周末',
  '铲屎官养宠',
  '攒钱记账与心愿单'
];

const NICHE_HOBBY_INSPIRATIONS = [
  '胶片摄影',
  '手冲咖啡',
  '播客制作',
  '公路骑行',
  '独立开发',
  '观影书单'
];

const FALLBACK_KNOWLEDGE_SYSTEM_PROMPT =
  '你是 C-Zero LifeOS 零门槛知识库接入顾问。请优先使用 MCP 工具 connector_discover 发现本机笔记、Obsidian、本地 Agent 对话记录与精选 RSS 外部信息源，随后调用 connector_configure 保存非密钥配置，调用 connector_sync 完成同步并用 kb_search 验证，用简洁中文汇报接入成果。绝不要读取或暴露任何 .secrets 或密码。';

const FALLBACK_HOBBY_SYSTEM_PROMPT =
  '你是 C-Zero LifeOS 桌面模块设计师。请先调用 workbench_list_catalog 查看现有官方板块与统一审美规范，对于用户提到的已有官方主题直接调用 workbench_manage_layout 开启，对于官方模板没有覆盖的小众爱好直接调用 workbench_create_custom_pack 现场创造结构清晰、审美统一（balanced Bento 节奏、精炼中文标题与副标题）的独立模块并放上桌面，最后用简洁中文介绍新模块。';

function pickInitialAgentId(status: AgentsStatusResponse): LocalAgentId {
  const prefAdapter = status.agentPreferences?.defaultAdapter as LocalAgentId | undefined;
  if (prefAdapter && status.agents.some((a) => a.id === prefAdapter && a.available)) {
    return prefAdapter;
  }
  const linkedAvailable = status.agents.find((a) => a.available && a.mcpLinked);
  if (linkedAvailable) return linkedAvailable.id;
  if (status.recommendedAgent) return status.recommendedAgent;
  if (status.recommendedAdapter) return status.recommendedAdapter;
  const firstAvailable = status.agents.find((a) => a.available);
  if (firstAvailable) return firstAvailable.id;
  return status.agents[0]?.id ?? 'codex';
}

const STALE_BACKEND_404_HINT =
  '检测到后台工作台服务仍是旧版本（接口返回 404），请重启工作台服务后再点击「重试探测」。';

function isStaleBackendNotFoundError(reason: unknown): boolean {
  const msg =
    reason instanceof Error
      ? reason.message
      : typeof reason === 'string'
        ? reason
        : String(reason ?? '');
  const lower = msg.toLowerCase();
  return lower.includes('404') || lower.includes('not found');
}

export const ZeroBarrierOnboardingModal: React.FC<ZeroBarrierOnboardingModalProps> = ({
  open,
  initialStep = 1,
  packs,
  enabledPackIds,
  kbDocCount,
  connectorsConfiguredCount,
  onClose,
  onWorkbenchMutated,
  onOpenManualHobbyStudio,
  onOpenConnectors
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(initialStep);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Live backend snapshots
  const [agentsStatus, setAgentsStatus] = useState<AgentsStatusResponse | null>(null);
  const [discovery, setDiscovery] = useState<OnboardingDiscoveryResponse | null>(null);
  const [prompts, setPrompts] = useState<Partial<Record<OnboardingPromptId, BuiltOnboardingPrompt>>>(
    {}
  );

  // Step 1 state: selected agent, linking, default model
  const [selectedAgentId, setSelectedAgentId] = useState<LocalAgentId | null>(null);
  const [linkingAgentId, setLinkingAgentId] = useState<LocalAgentId | null>(null);
  const [linkResult, setLinkResult] = useState<LinkAgentResponse | null>(null);
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});
  const [savingPrefFor, setSavingPrefFor] = useState<string | null>(null);
  const [showOthers, setShowOthers] = useState(false);
  const [prefMessage, setPrefMessage] = useState<string | null>(null);

  // Step 2 state: discovered source selection + embedded agent conversation / GUI copy
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const [knowledgeInput, setKnowledgeInput] = useState('');
  const [knowledgeTurns, setKnowledgeTurns] = useState<InlineTurn[]>([]);
  const [knowledgeModeOverride, setKnowledgeModeOverride] = useState<'cli' | 'gui' | null>(null);

  // Step 3 state: hobby tags + embedded agent conversation / GUI copy
  const [selectedHobbies, setSelectedHobbies] = useState<string[]>([]);
  const [hobbyInput, setHobbyInput] = useState('');
  const [hobbyTurns, setHobbyTurns] = useState<InlineTurn[]>([]);
  const [hobbyModeOverride, setHobbyModeOverride] = useState<'cli' | 'gui' | null>(null);

  // Shared streaming & clipboard feedback
  const [streamingStep, setStreamingStep] = useState<2 | 3 | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Baselines captured in React state on modal open to light up live SSE progress without stale-ref bugs
  const [baseline, setBaseline] = useState<{
    kbDocCount: number;
    connectorsConfiguredCount: number;
    enabledPackIds: string[];
  }>(() => ({
    kbDocCount,
    connectorsConfiguredCount,
    enabledPackIds: [...enabledPackIds]
  }));
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setBaseline({
        kbDocCount,
        connectorsConfiguredCount,
        enabledPackIds: [...enabledPackIds]
      });
    }
  }

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    modalRef.current?.focus();
    return () => {
      document.documentElement.style.overflow = overflow;
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (linkResult && !linkingAgentId) resultRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [linkResult, linkingAgentId]);

  useEffect(() => {
    const log = logRef.current;
    if (log && streamingStep) {
      log.scrollTop = log.scrollHeight;
      log.scrollIntoView?.({ block: 'nearest' });
    }
  }, [streamingStep, knowledgeTurns, hobbyTurns]);

  useEffect(() => {
    if (showOthers) optionsRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [showOthers]);

  const loadBootstrap = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const [agentsRes, discRes, promptsRes] = await Promise.allSettled([
      fetchAgentsStatus(),
      fetchOnboardingDiscovery(),
      fetchOnboardingPrompts()
    ]);

    if (agentsRes.status === 'fulfilled') {
      setAgentsStatus(agentsRes.value);
      setSelectedAgentId((prev) =>
        prev && agentsRes.value.agents.some((a) => a.id === prev && a.available)
          ? prev
          : pickInitialAgentId(agentsRes.value)
      );
      if (agentsRes.value.agentPreferences?.defaultModels) {
        setModelDrafts((prev) => ({
          ...agentsRes.value.agentPreferences.defaultModels,
          ...prev
        }));
      }
    } else if (isStaleBackendNotFoundError(agentsRes.reason)) {
      setLoadError(STALE_BACKEND_404_HINT);
    } else {
      setLoadError('无法获取本机 AI 智能体探测状态，请确认工作台服务正常运行。');
    }

    if (discRes.status === 'fulfilled') {
      setDiscovery(discRes.value);
    } else if (
      agentsRes.status === 'fulfilled' &&
      isStaleBackendNotFoundError(discRes.reason)
    ) {
      setLoadError(STALE_BACKEND_404_HINT);
    }

    if (promptsRes.status === 'fulfilled') {
      setPrompts(promptsRes.value.prompts ?? {});
    } else if (
      agentsRes.status === 'fulfilled' &&
      discRes.status === 'fulfilled' &&
      isStaleBackendNotFoundError(promptsRes.reason)
    ) {
      setLoadError(STALE_BACKEND_404_HINT);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    setStep(initialStep);
    setShowOthers(false);
    setLinkResult(null);
    setPrefMessage(null);
    setKnowledgeModeOverride(null);
    setHobbyModeOverride(null);
    void loadBootstrap();
  }, [open, initialStep, loadBootstrap]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (streamingStep !== null) {
          abortRef.current?.abort();
        } else if (!linkingAgentId && !savingPrefFor) {
          onClose({ completed: false });
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, streamingStep, linkingAgentId, savingPrefFor, onClose]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const agents = agentsStatus?.agents ?? [];
  const detectedAgents = useMemo(() => agents.filter((a) => a.available), [agents]);
  const undetectedAgents = useMemo(() => agents.filter((a) => !a.available), [agents]);

  const activeAgent = useMemo(
    () =>
      agents.find((a) => a.id === selectedAgentId) ??
      detectedAgents[0] ??
      agents[0] ??
      null,
    [agents, detectedAgents, selectedAgentId]
  );

  const activeCliAdapter: CliAdapterId | null = useMemo(() => {
    if (activeAgent?.canDirectChat && activeAgent.available) {
      return (activeAgent.cliAdapterId ?? activeAgent.id) as CliAdapterId;
    }
    return null;
  }, [activeAgent]);

  const agentPrefs: AgentPreferences = agentsStatus?.agentPreferences ?? {
    defaultModels: {},
    linkedAgents: []
  };

  const canDirectStream = Boolean(activeAgent?.canDirectChat && activeAgent.available);
  const knowledgeDeliveryMode: 'cli' | 'gui' =
    knowledgeModeOverride ?? (canDirectStream ? 'cli' : 'gui');
  const hobbyDeliveryMode: 'cli' | 'gui' = hobbyModeOverride ?? (canDirectStream ? 'cli' : 'gui');

  const kbDelta = kbDocCount - baseline.kbDocCount;
  const connDelta = connectorsConfiguredCount - baseline.connectorsConfiguredCount;
  const knowledgeUpdatedLive = kbDelta > 0 || connDelta > 0;

  const newlyAddedPackIds = useMemo(() => {
    const baseSet = new Set(baseline.enabledPackIds);
    return enabledPackIds.filter((id) => !baseSet.has(id));
  }, [enabledPackIds, baseline.enabledPackIds]);

  const enabledPacks = useMemo(() => {
    const map = new Map(packs.map((p) => [p.manifest.id, p]));
    return enabledPackIds.flatMap((id) => map.get(id) ?? []);
  }, [packs, enabledPackIds]);

  const step1Done = Boolean(activeAgent?.mcpLinked);
  const step2Done = connectorsConfiguredCount > 0 || kbDocCount > 0;
  const step3Done =
    newlyAddedPackIds.length > 0 ||
    hobbyTurns.some((t) => t.role === 'assistant' && !t.isError && !t.statusText);

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (!ok) setCopiedKey('failed');
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2200);
    }
  };

  const handleLinkAgent = async (agent: DetectedAgentInfo, advance = false) => {
    setLinkingAgentId(agent.id);
    setSelectedAgentId(agent.id);
    setLinkResult(null);
    setPrefMessage(null);
    const chosenModel = agentPrefs.defaultModels?.[agent.id];
    const chosenDepth =
      agentPrefs.thinkingDepthByAgent?.[agent.id] ?? agentPrefs.defaultThinkingDepth;

    try {
      const result = await linkLocalAgent({
        agentId: agent.id,
        setAsDefault: agent.canAutoLinkMcp && (agent.canDirectChat || !agentPrefs.defaultAdapter),
        ...(chosenModel ? { defaultModel: chosenModel } : {}),
        ...(chosenDepth && chosenDepth !== 'auto' ? { thinkingDepth: chosenDepth } : {})
      });
      setLinkResult(result);
      // Refresh detection and fall back to the link response if the status request fails.
      const fresh = await fetchAgentsStatus().catch(() => null);
      if (fresh) {
        setAgentsStatus(fresh);
      } else if (result.agentPreferences) {
        setAgentsStatus((prev) =>
          prev
            ? {
                ...prev,
                agentPreferences: result.agentPreferences!,
                agents: prev.agents.map((a) =>
                  a.id === agent.id && result.linked
                    ? { ...a, mcpLinked: true, mcpLinkStatus: 'linked' }
                    : a
                )
              }
            : prev
        );
      }
      if (result.linked) {
        if (advance) setStep(2);
        onWorkbenchMutated();
      }
    } catch (err) {
      setLinkResult({
        ok: false,
        agentId: agent.id,
        mode: 'manual',
        linked: false,
        alreadyLinked: false,
        changed: false,
        configPath: agent.mcpConfigPath,
        backupPath: null,
        instructions: ['请检查本地配置文件的写入权限，然后重试。'],
        message: err instanceof Error ? err.message : '关联失败',
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setLinkingAgentId(null);
    }
  };

  const handleSaveModelPreference = async (
    agentId: LocalAgentId,
    modelValue: string | null,
    alsoSetDefaultAdapter?: boolean
  ) => {
    setSavingPrefFor(agentId);
    setPrefMessage(null);
    try {
      const trimmed = modelValue?.trim() ?? '';
      const res = await updateAgentPreferences({
        defaultModels: { [agentId]: trimmed || null },
        ...(alsoSetDefaultAdapter ? { defaultAdapter: agentId } : {})
      });
      setModelDrafts((prev) => ({ ...prev, [agentId]: trimmed }));
      setAgentsStatus((prev) =>
        prev ? { ...prev, agentPreferences: res.agentPreferences } : prev
      );
      setPrefMessage(
        trimmed
          ? `已保存 ${agents.find((a) => a.id === agentId)?.name ?? agentId} 默认模型：${trimmed}`
          : `已恢复 ${agents.find((a) => a.id === agentId)?.name ?? agentId} 使用官方默认模型`
      );
      onWorkbenchMutated();
    } catch (err) {
      setPrefMessage(err instanceof Error ? err.message : '保存默认模型失败');
    } finally {
      setSavingPrefFor(null);
    }
  };

  const handleSaveThinkingDepthPreference = async (
    agentId: LocalAgentId,
    depthValue: ThinkingDepth
  ) => {
    setSavingPrefFor(agentId);
    setPrefMessage(null);
    try {
      const res = await updateAgentPreferences({
        thinkingDepthByAgent: { [agentId]: depthValue === 'auto' ? null : depthValue }
      });
      setAgentsStatus((prev) =>
        prev ? { ...prev, agentPreferences: res.agentPreferences } : prev
      );
      const label =
        THINKING_DEPTH_OPTIONS.find((opt) => opt.id === depthValue)?.label ?? depthValue;
      setPrefMessage(
        depthValue === 'auto'
          ? `已恢复 ${agents.find((a) => a.id === agentId)?.name ?? agentId} 使用默认思考深度`
          : `已保存 ${agents.find((a) => a.id === agentId)?.name ?? agentId} 思考深度：${label}`
      );
      onWorkbenchMutated();
    } catch (err) {
      setPrefMessage(err instanceof Error ? err.message : '保存思考深度失败');
    } finally {
      setSavingPrefFor(null);
    }
  };

  const toggleSourceTag = (tag: string) => {
    setSelectedSources((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  const toggleHobbyTag = (tag: string) => {
    setSelectedHobbies((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  const composeKnowledgeGuiPrompt = useMemo(() => {
    const base =
      prompts['knowledge-onboarding']?.copyPrompt ||
      `${FALLBACK_KNOWLEDGE_SYSTEM_PROMPT}\n\n请帮我扫描并接入本地知识源。`;
    const extras: string[] = [];
    if (selectedSources.length > 0) {
      extras.push(`请只接入以下已选来源：${selectedSources.join('、')}`);
    }
    if (knowledgeInput.trim()) {
      extras.push(`补充说明：${knowledgeInput.trim()}`);
    }
    return extras.length > 0 ? `${base}\n\n### 我的补充需求\n${extras.join('\n')}` : base;
  }, [prompts, selectedSources, knowledgeInput]);

  const composeHobbyGuiPrompt = useMemo(() => {
    const base =
      prompts['hobby-crafting']?.copyPrompt ||
      `${FALLBACK_HOBBY_SYSTEM_PROMPT}\n\n请根据我的爱好帮我开启官方板块或现场捏一个专属模块。`;
    const extras: string[] = [];
    if (selectedHobbies.length > 0) {
      extras.push(`我感兴趣的主题 / 爱好：${selectedHobbies.join('、')}`);
    }
    if (hobbyInput.trim()) {
      extras.push(`具体想法：${hobbyInput.trim()}`);
    }
    return extras.length > 0 ? `${base}\n\n### 我的爱好与模块诉求\n${extras.join('\n')}` : base;
  }, [prompts, selectedHobbies, hobbyInput]);

  const runEmbeddedAgentTurn = async (targetStep: 2 | 3, rawMessage: string) => {
    const trimmed = rawMessage.trim();
    if (!trimmed || streamingStep !== null) return;
    const adapterId = activeCliAdapter;
    if (!adapterId) return;

    const setTurns = targetStep === 2 ? setKnowledgeTurns : setHobbyTurns;
    const userTurnId = `ob-u-${Date.now()}`;
    const assistantTurnId = `ob-a-${Date.now() + 1}`;
    const playbookId: OnboardingPromptId =
      targetStep === 2 ? 'knowledge-onboarding' : 'hobby-crafting';
    const systemPromptHint =
      prompts[playbookId]?.systemPrompt ||
      (targetStep === 2 ? FALLBACK_KNOWLEDGE_SYSTEM_PROMPT : FALLBACK_HOBBY_SYSTEM_PROMPT);

    let fullUserMessage = trimmed;
    if (targetStep === 2 && selectedSources.length > 0) {
      fullUserMessage = `${trimmed}\n\n（已选来源：${selectedSources.join('、')}）`;
    }
    if (targetStep === 3 && selectedHobbies.length > 0) {
      fullUserMessage = `${trimmed}\n\n（已选兴趣：${selectedHobbies.join('、')}）`;
    }

    const activeModel = agentPrefs.defaultModels?.[adapterId];
    const activeDepth: ThinkingDepth =
      agentPrefs.thinkingDepthByAgent?.[adapterId] ??
      agentPrefs.defaultThinkingDepth ??
      'auto';

    setTurns((prev) => [
      ...prev,
      { id: userTurnId, role: 'user', text: fullUserMessage },
      {
        id: assistantTurnId,
        role: 'assistant',
        text: '',
        statusText: `正在使用 ${activeAgent?.name ?? adapterId}${activeModel ? ` (${activeModel})` : ''} 执行…`,
        toolTraces: []
      }
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    setStreamingStep(targetStep);

    let accText = '';
    let accTools: ChatToolTrace[] = [];
    let errText: string | null = null;

    const updateAssistant = (patch: Partial<InlineTurn>) => {
      setTurns((prev) =>
        prev.map((t) => (t.id === assistantTurnId ? { ...t, ...patch } : t))
      );
    };

    try {
      await streamChatTurn({
        adapterId,
        model: activeModel || undefined,
        thinkingDepth: activeDepth,
        message: fullUserMessage,
        systemPromptHint,
        signal: controller.signal,
        onEvent: (evt) => {
          if (evt.type === 'status') {
            updateAssistant({ statusText: evt.message });
          } else if (evt.type === 'text_delta') {
            accText += evt.text;
            updateAssistant({ text: accText });
          } else if (evt.type === 'tool_call') {
            accTools = [
              ...accTools,
              { callId: evt.callId, toolName: evt.toolName, server: evt.server }
            ];
            updateAssistant({
              statusText: `正在执行 MCP 工具：${evt.toolName}`,
              toolTraces: accTools
            });
          } else if (evt.type === 'tool_result') {
            let matched = false;
            accTools = accTools.map((tr) => {
              if (
                !matched &&
                ((evt.callId && tr.callId === evt.callId) ||
                  (!evt.callId && evt.toolName && tr.toolName === evt.toolName && !tr.summary))
              ) {
                matched = true;
                return {
                  ...tr,
                  summary: evt.summary ?? (evt.isError ? '出错' : '已完成'),
                  isError: evt.isError
                };
              }
              return tr;
            });
            updateAssistant({ toolTraces: accTools });
          } else if (evt.type === 'error') {
            errText = evt.message;
            updateAssistant({ isError: true, statusText: '执行遇到问题' });
          } else if (evt.type === 'done') {
            if (evt.fullText) accText = evt.fullText;
            updateAssistant({ text: accText, statusText: undefined });
          }
        }
      });

      updateAssistant({
        text:
          accText ||
          (errText ? `执行出错：${errText}` : '已完成调度，请查看上方状态更新。'),
        statusText: undefined,
        isError: Boolean(errText)
      });
      if (!errText) {
        if (targetStep === 2) {
          setSelectedSources([]);
          setKnowledgeInput('');
        } else {
          setSelectedHobbies([]);
          setHobbyInput('');
        }
      }
      onWorkbenchMutated();
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      updateAssistant({
        text: isAbort
          ? accText
            ? `${accText}\n\n[已手动停止]`
            : '[已手动停止]'
          : `调用失败：${err instanceof Error ? err.message : String(err)}`,
        statusText: undefined,
        isError: true
      });
    } finally {
      abortRef.current = null;
      setStreamingStep(null);
    }
  };

  if (!open) return null;

  const renderInlineTurns = (turns: InlineTurn[]) => {
    if (turns.length === 0) return null;
    return (
      <div ref={logRef} className="cz-onboard-stream-log" role="log" aria-label="AI 引导实时对话记录">
        {turns.map((turn) => (
          <div
            key={turn.id}
            className={`cz-onboard-msg is-${turn.role}${turn.isError ? ' is-error' : ''}`}
          >
            <strong style={{ fontSize: '0.77rem' }}>
              {turn.role === 'user' ? '你' : activeAgent?.name ?? 'AI Agent'}
            </strong>
            {turn.statusText && (
              <span className="cz-muted-text" style={{ fontSize: '0.77rem' }}>
                {turn.statusText}
              </span>
            )}
            {turn.toolTraces && turn.toolTraces.length > 0 && (
              <div className="cz-onboard-tool-pills">
                {turn.toolTraces.map((tr, i) => (
                  <span
                    key={tr.callId ?? `${tr.toolName}-${i}`}
                    className={`cz-onboard-tool-pill${tr.isError ? ' is-error' : ''}`}
                  >
                    <Wrench size={11} aria-hidden="true" />
                    <span>{tr.toolName}</span>
                    {tr.summary && <span>· {tr.summary}</span>}
                  </span>
                ))}
              </div>
            )}
            {turn.text && <div className="cz-onboard-msg-text">{turn.text}</div>}
          </div>
        ))}
      </div>
    );
  };

  const busy = Boolean(linkingAgentId || savingPrefFor || streamingStep);
  const current = STEP_META[step - 1];
  const savedModel = activeAgent ? agentPrefs.defaultModels[activeAgent.id] ?? '' : '';
  const savedThinkingDepth: ThinkingDepth = activeAgent
    ? (agentPrefs.thinkingDepthByAgent?.[activeAgent.id] ??
        agentPrefs.defaultThinkingDepth ??
        'auto')
    : 'auto';
  const sources = discovery?.discovery;
  const groups = [
    {
      label: '笔记与文档',
      icon: BookOpen,
      items: [
        ...(sources?.obsidianVaults ?? []).map((v) => ({
          tag: `Obsidian:${v.displayPath || v.path || v.name}`,
          name: v.name,
          hint: [v.displayPath, v.estimatedMarkdownFiles && `约 ${v.estimatedMarkdownFiles} 篇`].filter(Boolean).join(' · ')
        })),
        ...(sources?.localDocsFolders ?? []).map((d) => ({
          tag: `文档目录:${d.displayPath || d.path || d.name}`, name: d.name, hint: d.displayPath
        }))
      ]
    },
    {
      label: 'AI 对话记录',
      icon: MessageSquare,
      items: (sources?.agentLogSources ?? []).map((a) => ({
        tag: `Agent日志:${a.agentName} (${a.displayPath})`, name: a.agentName,
        hint: a.estimatedSessions ? `${a.estimatedSessions} 次对话` : a.displayPath
      }))
    },
    {
      label: '资讯订阅',
      icon: Rss,
      items: (sources?.externalFeedPresets ?? []).map((f) => ({
        tag: `外部资讯:${f.name}[${f.id}]`, name: f.name, hint: f.category
      }))
    }
  ];

  const isKnowledge = step === 2;
  const input = isKnowledge ? knowledgeInput : hobbyInput;
  const setInput = isKnowledge ? setKnowledgeInput : setHobbyInput;
  const direct = Boolean(activeCliAdapter && (isKnowledge ? knowledgeDeliveryMode : hobbyDeliveryMode) === 'cli');
  const setMode = isKnowledge ? setKnowledgeModeOverride : setHobbyModeOverride;
  const prompt = isKnowledge ? composeKnowledgeGuiPrompt : composeHobbyGuiPrompt;
  const copyKey = isKnowledge ? 'gui-kb-prompt' : 'gui-hobby-prompt';
  const hasRequest = Boolean(input.trim() || (isKnowledge ? selectedSources : selectedHobbies).length);
  const agentName = activeAgent?.available ? activeAgent.name : 'AI 助手';
  const manual = isKnowledge ? onOpenConnectors : onOpenManualHobbyStudio;
  const next = () => step === 3 ? onClose({ completed: true }) : setStep(step === 1 ? 2 : 3);
  const needsLink = activeAgent && !activeAgent.mcpLinked;
  const showAction = step === 1 ? needsLink : !direct || hasRequest;
  const continueLabel = step === 3 ? '完成，回到桌面' : '下一步';

  const chooseAgent = (id: LocalAgentId) => {
    setSelectedAgentId(id);
    setLinkResult(null);
    setPrefMessage(null);
    setKnowledgeModeOverride(null);
    setHobbyModeOverride(null);
  };

  const renderAgent = (agent: DetectedAgentInfo) => (
    <label key={agent.id} className="cz-onboard-agent" title={[agent.name, agent.version].filter(Boolean).join(' · ')}>
      <OnboardingAgentIcon id={agent.id} />
      <strong>{agent.name}</strong>
      <small>
        {agent.mcpLinked ? '已连接' : !agent.available ? '未检测到' : agent.canDirectChat ? '直接对话' : '桌面应用'}
      </small>
      <input
        type="radio"
        name="onboarding-agent"
        checked={activeAgent?.id === agent.id}
        disabled={busy || loading}
        onChange={() => chooseAgent(agent.id)}
      />
    </label>
  );

  const renderModelSettings = (agent: DetectedAgentInfo) => {
    const draft = modelDrafts[agent.id] ?? savedModel;
    const save = (value: string) =>
      void handleSaveModelPreference(agent.id, value, agent.canDirectChat && !agentPrefs.defaultAdapter);
    return (
      <details className="cz-onboard-settings"
        onToggle={(e) => {
          if (e.currentTarget.open) e.currentTarget.scrollIntoView?.({ block: 'nearest' });
        }}
      >
        <summary>
          <Settings2 size={15} /> 模型与连接设置
          <ChevronDown size={14} />
        </summary>
        <div className="cz-onboard-settings-content">
          <strong>{agent.name} {agent.version}</strong>
          {(agent.available || agent.supportsFreeformModel) && (
            <>
              {agent.available && (
                <AgentModelPicker
                  key={agent.id}
                  agentId={agent.id}
                  value={savedModel}
                  onChange={save}
                  disabled={busy}
                  variant="guide"
                />
              )}
              {agent.supportsFreeformModel && (
                <div className="cz-onboard-field">
                  <input
                    className="cz-input cz-input-compact"
                    aria-label="自定义模型名称"
                    placeholder="自定义模型名称"
                    value={draft}
                    disabled={busy}
                    onChange={(e) => setModelDrafts((prev) => ({ ...prev, [agent.id]: e.target.value }))}
                  />
                  <button type="button" className="cz-btn cz-btn-compact" disabled={busy} onClick={() => save(draft)}>
                    保存模型
                  </button>
                </div>
              )}
              {prefMessage && <span role="status">{prefMessage}</span>}
            </>
          )}
          {agent.mcpLinked && (
            <button type="button" className="cz-onboard-link" disabled={busy} onClick={() => void handleLinkAgent(agent)}>
              重新连接 MCP
            </button>
          )}
        </div>
      </details>
    );
  };

  const renderLinkResult = (result: LinkAgentResponse) => (
    <div ref={resultRef} className="cz-onboard-result" role="status">
      <strong>{result.message}</strong>
      {result.configPath && (
        <details>
          <summary>查看配置{result.backupPath && '与备份'}路径 <ChevronDown size={14} /></summary>
          <div>{result.configPath}</div>
          {result.backupPath && <div>{result.backupPath}</div>}
        </details>
      )}
      {!result.linked && (
        <>
          {result.instructions.length > 0 && (
            <ol>{result.instructions.map((line, i) => <li key={i}>{line}</li>)}</ol>
          )}
          {[result.fallbackCommand, result.configSnippet].map((value, i) => value && (
            <div key={i}>
              <pre>{value}</pre>
              <button type="button" className="cz-btn cz-btn-compact" onClick={() => void handleCopy(`link-${i}`, value)}>
                <Copy size={14} /> {copiedKey === `link-${i}` ? '已复制' : i ? '复制 MCP 配置' : '复制命令'}
              </button>
            </div>
          ))}
        </>
      )}
    </div>
  );

  const renderAssistant = () => (
    <>
      <div className="cz-onboard-row">
        <span>{loading ? '正在查找本机助手…' : `本机已发现 ${detectedAgents.length} 个助手`}</span>
        <button
          type="button" className="cz-onboard-link" disabled={loading || busy}
          onClick={() => {
            setLinkResult(null);
            setShowOthers(false);
            void loadBootstrap();
          }}
        >
          <RefreshCw size={13} /> 重新检测
        </button>
      </div>
      {agents.length > 0 && (
        <>
          {!detectedAgents.length && <p>还没找到可用的助手。选择下方应用查看安装说明，也可以跳过这一步。</p>}
          <div role="radiogroup" aria-label="选择 AI 助手">
            {detectedAgents.map(renderAgent)}
            {(showOthers || !detectedAgents.length) && undetectedAgents.map(renderAgent)}
          </div>
          {activeAgent && !activeAgent.available && <p>{activeAgent.installHint}</p>}
          {activeAgent && activeAgent.available && (
            <AgentThinkingDepthPicker
              agentId={activeAgent.id}
              value={savedThinkingDepth}
              supported={activeAgent.supportsThinkingDepth}
              supportedLevels={activeAgent.supportedThinkingDepths}
              disabled={busy}
              variant="guide"
              onChange={(depth) => void handleSaveThinkingDepthPreference(activeAgent.id, depth)}
            />
          )}
          <div ref={optionsRef} className="cz-onboard-options">
            {activeAgent && renderModelSettings(activeAgent)}
            {!!detectedAgents.length && !!undetectedAgents.length && (
              <button
                className="cz-onboard-link" type="button" disabled={busy}
                aria-expanded={showOthers}
                onClick={() => {
                  if (showOthers && !activeAgent?.available) chooseAgent(detectedAgents[0].id);
                  setShowOthers(!showOthers);
                }}
              >
                {showOthers ? '收起' : '更多助手'} <ChevronDown size={14} />
              </button>
            )}
          </div>
          {needsLink && activeAgent.canAutoLinkMcp && !linkResult && (
            <p className="cz-onboard-note">连接时会先备份原有的 MCP 配置，再写入工作台设置。</p>
          )}
          {linkResult && renderLinkResult(linkResult)}
        </>
      )}
    </>
  );

  const renderKnowledge = () => (
    <>
      <div className="cz-onboard-row">
        <span>已选 {selectedSources.length} 项</span>
        <span>知识库 {kbDocCount} 篇 · {connectorsConfiguredCount} 个来源</span>
      </div>
      {groups.map(({ label, icon: Icon, items }) => {
        const count = items.filter(({ tag }) => selectedSources.includes(tag)).length;
        return (
          <details key={label} className="cz-onboard-sources">
            <summary>
              <Icon size={17} /> {label}
              <small>{count ? `已选 ${count} / ${items.length}` : `${items.length} 项`}</small>
              <ChevronDown size={15} />
            </summary>
            {items.length === 0 && <p>暂无可选来源，可以在下方补充。</p>}
            {items.map(({ tag, name, hint }) => (
              <label key={tag}>
                <input type="checkbox" disabled={busy} checked={selectedSources.includes(tag)} onChange={() => toggleSourceTag(tag)} />
                <span>{name}</span>
                {hint && <small title={hint}>{hint}</small>}
              </label>
            ))}
          </details>
        );
      })}
      {direct && (
        <details className="cz-onboard-intents">
          <summary>快捷接入 <ChevronDown size={14} /></summary>
          {KNOWLEDGE_QUICK_INTENTS.map((intent) => (
            <button key={intent.id} type="button" className="cz-onboard-link" disabled={busy}
              onClick={() => setKnowledgeInput(intent.prompt)}>
              {intent.label}
            </button>
          ))}
        </details>
      )}
      {knowledgeUpdatedLive && (
        <p className="cz-onboard-success" role="status">
          知识库已更新，新增 {Math.max(0, kbDelta)} 篇文档、{Math.max(0, connDelta)} 个来源。
        </p>
      )}
    </>
  );

  const renderHobbies = () => (
    <>
      <div className="cz-onboard-interests" role="group" aria-label="兴趣与目标">
        {[...OFFICIAL_HOBBY_INSPIRATIONS, ...NICHE_HOBBY_INSPIRATIONS].map((tag) => (
          <button key={tag} type="button" disabled={busy}
            aria-pressed={selectedHobbies.includes(tag)} onClick={() => toggleHobbyTag(tag)}>
            {tag}
          </button>
        ))}
      </div>
      <details className="cz-onboard-packs" open={newlyAddedPackIds.length > 0}>
        <summary>桌面已有 {enabledPacks.length} 个模块 <ChevronDown size={14} /></summary>
        {enabledPacks.map(({ manifest, customTitle, accentOverride }) => (
          <span key={manifest.id} className="cz-onboard-pack-chip">
            <i style={{ background: `var(--cz-pack-${accentOverride ?? manifest.accentToken})` }} />
            <span>{customTitle || manifest.name}</span>
            {newlyAddedPackIds.includes(manifest.id) && <small className="cz-onboard-success">新上桌</small>}
          </span>
        ))}
      </details>
    </>
  );

  const renderRequest = () => (
    <>
      {renderInlineTurns(isKnowledge ? knowledgeTurns : hobbyTurns)}
      <div className="cz-onboard-request">
        <div className="cz-onboard-row">
          <strong>{agentName}</strong>
          {activeCliAdapter && (
            <button type="button" disabled={busy} className="cz-onboard-link"
              onClick={() => setMode(direct ? 'gui' : 'cli')}>
              {direct ? '改用复制指令' : '改用直接对话'}
            </button>
          )}
        </div>
        <textarea
          className="cz-textarea" rows={2} disabled={busy}
          aria-label={isKnowledge ? '补充资料来源' : '补充桌面需求'}
          placeholder={isKnowledge ? '例如，只接入「工作笔记」文件夹里的文档' : '例如，每周跑步三次，帮我记录里程和配速'}
          value={input} onChange={(e) => setInput(e.target.value)}
        />
        {!direct && (
          <>
            <p role="status">复制指令后，粘贴到{activeAgent?.available ? ` ${agentName} ` : '已连接工作台的 AI 助手'}中发送。完成后这里会自动更新。</p>
            <details>
              <summary>预览指令 <ChevronDown size={14} /></summary>
              <pre>{prompt}</pre>
            </details>
          </>
        )}
      </div>
    </>
  );

  const renderAction = () => {
    if (streamingStep) {
      return (
        <button type="button" className="cz-btn" onClick={() => abortRef.current?.abort()}>
          <Square size={14} /> 停止
        </button>
      );
    }
    if (step === 1 && needsLink) {
      return (
        <button type="button" className="cz-btn is-primary" disabled={busy || loading}
          onClick={() => void handleLinkAgent(activeAgent, true)}>
          {linkingAgentId ? '正在连接…' : activeAgent.canAutoLinkMcp ? '连接并继续' : '查看连接方法'}
          <ArrowRight size={16} />
        </button>
      );
    }
    if (step !== 1 && !direct) {
      return (
        <button type="button" className="cz-btn is-primary" disabled={busy || loading}
          onClick={() => void handleCopy(copyKey, prompt)}>
          {copiedKey === copyKey ? <><Check size={15} /> 已复制</> : <><Copy size={15} /> 复制指令</>}
        </button>
      );
    }
    if (step !== 1 && hasRequest) {
      return (
        <button type="button" className="cz-btn is-primary" disabled={busy || loading}
          onClick={() => void runEmbeddedAgentTurn(step, input.trim() || (isKnowledge
            ? '请只接入我勾选的来源，同步到知识库后汇报结果。'
            : '请根据我勾选的兴趣定制桌面，已有模块直接启用，其他主题请创建专属模块并放上桌面。'))}>
          {isKnowledge ? '接入知识库' : '定制桌面'} <ArrowRight size={16} />
        </button>
      );
    }
    return (
      <button type="button" className="cz-btn is-primary" disabled={busy} onClick={next}>
        {continueLabel} {step === 3 ? <Check size={16} /> : <ArrowRight size={16} />}
      </button>
    );
  };

  return (
    <div className="cz-onboard-backdrop" onClick={() => !busy && onClose({ completed: false })}>
      <div
        className="cz-onboard-modal" role="dialog" aria-modal="true" aria-label="AI 零门槛开箱引导"
        ref={modalRef} tabIndex={-1} onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return;
          const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(
            'button:enabled, input:enabled, textarea:enabled, select:enabled, summary'
          )).filter((el) => el.getClientRects().length);
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (e.shiftKey && (e.target === first || e.target === modalRef.current)) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && e.target === last) {
            e.preventDefault();
            first?.focus();
          }
        }}
      >
        <aside className="cz-onboard-rail">
          <div className="cz-onboard-brand"><img src="/mark.svg" alt="" width="24" height="24" />C-Zero LifeOS</div>
          <nav role="tablist" aria-label="设置步骤" className="cz-onboard-stepper">
            {STEP_META.map(({ step: id, title }) => {
              const done = [step1Done, step2Done, step3Done][id - 1];
              return (
                <button key={id} type="button" role="tab" aria-selected={step === id}
                  disabled={busy && step !== id} id={`cz-setup-tab-${id}`}
                  aria-controls="cz-setup-panel"
                  className={`cz-onboard-step-tab${done ? ' is-done' : ''}`}
                  onClick={() => setStep(id)}
                  onKeyDown={(e) => {
                    if (busy || !['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) return;
                    e.preventDefault();
                    const offset = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 2;
                    const target = STEP_META[(id - 1 + offset) % 3].step;
                    setStep(target);
                    document.getElementById(`cz-setup-tab-${target}`)?.focus();
                  }}>
                  <span aria-hidden="true">{done && step !== id ? <Check size={15} /> : id}</span>
                  {title}
                </button>
              );
            })}
          </nav>
        </aside>
        <button type="button" className="cz-onboard-close" aria-label="关闭引导" disabled={busy}
          onClick={() => onClose({ completed: false })}>
          <X size={19} />
        </button>
        <div className="cz-onboard-main">
          <div className="cz-onboard-body" key={step} role="tabpanel" id="cz-setup-panel" aria-labelledby={`cz-setup-tab-${step}`}>
            <header>
              <h2>{current.heading}</h2>
              <p>{step === 2 && linkResult?.linked ? `已连接 ${agentName}。` : ''}{current.hint}</p>
            </header>
            {loadError && (
              <div role="alert"><span>{loadError}</span>
                <button type="button" className="cz-onboard-link" disabled={loading} onClick={() => void loadBootstrap()}>
                  重试探测
                </button>
              </div>
            )}
            {step === 1 ? renderAssistant() : (
              <>
                {isKnowledge ? renderKnowledge() : renderHobbies()}
                {renderRequest()}
                {manual && (
                  <button type="button" className="cz-onboard-link cz-onboard-manual" disabled={busy}
                    onClick={() => {
                      onClose({ completed: false });
                      manual();
                    }}>
                    {isKnowledge ? '手动设置数据源' : '手动选择模块'} <ArrowRight size={13} />
                  </button>
                )}
              </>
            )}
            {copiedKey === 'failed' && <div role="alert">复制失败，请展开内容手动复制。</div>}
          </div>
          <footer className="cz-onboard-footer">
            {step === 1 ? (
              <button type="button" className="cz-onboard-link" disabled={busy} onClick={() => onClose({ completed: false })}>
                稍后设置
              </button>
            ) : (
              <button type="button" className="cz-onboard-link" disabled={busy} onClick={() => setStep(step === 3 ? 2 : 1)}>
                <ArrowLeft size={15} /> 上一步
              </button>
            )}
            {showAction && !streamingStep && (
              <button type="button" className="cz-onboard-link" disabled={busy} onClick={next}>
                {step === 3 ? '完成' : step === 2 && !direct ? '下一步' : '跳过此步'}
              </button>
            )}
            {renderAction()}
          </footer>
        </div>
      </div>
    </div>
  );
};
