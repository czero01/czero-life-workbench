import {
  ArrowRight,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  FolderOpen,
  Link2,
  Palette,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Terminal,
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
  OnboardingPromptId
} from '../types/v2.js';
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

const STEP_META: Array<{ step: 1 | 2 | 3; title: string; subtitle: string }> = [
  { step: 1, title: '关联本地 AI 智能体', subtitle: '自动探测 · 一键关联 MCP · 设默认模型' },
  { step: 2, title: '对话式接入知识库', subtitle: '笔记、Agent 对话记录、外部资讯源' },
  { step: 3, title: '定制爱好 & 现场捏模块', subtitle: '对话开启官方板块或实时创造专属模块' }
];

const KNOWLEDGE_QUICK_INTENTS: Array<{ id: string; label: string; prompt: string }> = [
  {
    id: 'obsidian',
    label: '接入我的 Obsidian 笔记库',
    prompt: '请先调用 connector_discover 查看我本机发现的 Obsidian 笔记库路径，帮我把笔记库通过 connector_configure 接入 local-docs 并立即 connector_sync 同步入库。'
  },
  {
    id: 'agent-logs',
    label: '接入本地 Agent 对话记录',
    prompt: '请帮我自动扫描本机 Codex、Claude Code、OpenCode、Antigravity 等本地 AI Agent 的历史对话记录目录，通过 connector_configure 接入 agent-logs 并立即同步到知识库。'
  },
  {
    id: 'external-feeds',
    label: '配置 AI/行业外部信息源',
    prompt: '请基于 connector_discover 中的推荐外部资讯订阅源，帮我配置 industry-radar 连接器并立刻完成首次同步，让我每天能看到高价值 AI 与行业动态。'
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

function formatKindLabel(kind: DetectedAgentInfo['kind']): string {
  if (kind === 'cli') return '命令行引擎';
  if (kind === 'hybrid') return '桌面端 + 命令行';
  return '桌面端 / IDE';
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
        } else {
          onClose({ completed: false });
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, streamingStep, onClose]);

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
    const fallbackDirect = detectedAgents.find((a) => a.canDirectChat);
    if (fallbackDirect) {
      return (fallbackDirect.cliAdapterId ?? fallbackDirect.id) as CliAdapterId;
    }
    return null;
  }, [activeAgent, detectedAgents]);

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

  const step1Done = useMemo(
    () =>
      agents.some((a) => a.mcpLinked) || (agentPrefs.linkedAgents?.length ?? 0) > 0,
    [agents, agentPrefs.linkedAgents]
  );
  const step2Done = connectorsConfiguredCount > 0 || kbDocCount > 0;
  const step3Done =
    newlyAddedPackIds.length > 0 ||
    hobbyTurns.some((t) => t.role === 'assistant' && !t.isError && !t.statusText);

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2200);
    }
  };

  const handleLinkAgent = async (agent: DetectedAgentInfo) => {
    setLinkingAgentId(agent.id);
    setSelectedAgentId(agent.id);
    setLinkResult(null);
    setPrefMessage(null);
    const chosenModel = (
      modelDrafts[agent.id] ??
      agentPrefs.defaultModels?.[agent.id] ??
      agent.defaultModelHint ??
      ''
    ).trim();

    try {
      const result = await linkLocalAgent({
        agentId: agent.id,
        setAsDefault: agent.canDirectChat || !agentPrefs.defaultAdapter,
        ...(chosenModel ? { defaultModel: chosenModel } : {})
      });
      setLinkResult(result);
      // Refresh agent status so MCP badge & saved preferences stay 100% live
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
        instructions: ['请检查本地配置权限，或复制下方配置手动完成关联。'],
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
      extras.push(`我优先想接入以下已发现的来源：${selectedSources.join('、')}`);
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
      fullUserMessage = `${trimmed}\n\n（已勾选本机发现的候选源：${selectedSources.join('、')}）`;
    }
    if (targetStep === 3 && selectedHobbies.length > 0) {
      fullUserMessage = `${trimmed}\n\n（已选兴趣标签：${selectedHobbies.join('、')}）`;
    }

    const activeModel =
      agentPrefs.defaultModels?.[adapterId] ?? modelDrafts[adapterId] ?? undefined;

    setTurns((prev) => [
      ...prev,
      { id: userTurnId, role: 'user', text: fullUserMessage },
      {
        id: assistantTurnId,
        role: 'assistant',
        text: '',
        statusText: `正在调度 ${activeAgent?.name ?? adapterId}${activeModel ? ` (${activeModel})` : ''} 执行…`,
        toolTraces: []
      }
    ]);
    if (targetStep === 2) setKnowledgeInput('');
    else setHobbyInput('');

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
        isError: !isAbort
      });
    } finally {
      abortRef.current = null;
      setStreamingStep(null);
    }
  };

  if (!open) return null;

  const renderAgentCard = (agent: DetectedAgentInfo) => {
    const isSelected = activeAgent?.id === agent.id;
    const isDefaultAdapter = agentPrefs.defaultAdapter === agent.id;
    const savedModel = agentPrefs.defaultModels?.[agent.id] ?? '';
    const draftModel = modelDrafts[agent.id] ?? savedModel;
    const isLinking = linkingAgentId === agent.id;
    const showModelPicker = isSelected || agent.mcpLinked || agent.available;

    return (
      <article
        key={agent.id}
        className={`cz-onboard-agent-card${agent.available ? ' is-available' : ''}${
          agent.mcpLinked ? ' is-linked' : ''
        }${isSelected ? ' is-selected' : ''}`}
      >
        <div className="cz-onboard-agent-top">
          <div className="cz-onboard-agent-name">
            <strong>
              {agent.canDirectChat ? <Terminal size={15} aria-hidden="true" /> : <Bot size={15} aria-hidden="true" />}
              <span>{agent.name}</span>
            </strong>
            <small>
              {formatKindLabel(agent.kind)}
              {agent.version ? ` · ${agent.version}` : ''}
            </small>
          </div>

          <span
            className={`cz-onboard-pill${
              agent.mcpLinked
                ? ' is-ready'
                : agent.available
                  ? ' is-accent'
                  : ''
            }`}
          >
            {agent.mcpLinked
              ? '✓ MCP 已关联'
              : agent.available
                ? '已在本机发现'
                : '未检测到'}
          </span>
        </div>

        <div className="cz-onboard-pills">
          {agent.canDirectChat && (
            <span className="cz-onboard-pill is-indigo">工作台直连对话</span>
          )}
          {agent.canAutoLinkMcp ? (
            <span className="cz-onboard-pill">支持一键关联 MCP</span>
          ) : (
            <span className="cz-onboard-pill">支持一键复制 MCP 配置</span>
          )}
          {isDefaultAdapter && <span className="cz-onboard-pill is-accent">默认引擎</span>}
          {savedModel && (
            <span className="cz-onboard-pill cz-mono-num">模型: {savedModel}</span>
          )}
        </div>

        {!agent.available && agent.installHint && (
          <p className="cz-muted-text" style={{ margin: 0, fontSize: '0.78rem' }}>
            安装参考：<code>{agent.installHint}</code>
          </p>
        )}

        <div className="cz-onboard-agent-actions">
          <button
            type="button"
            className={`cz-btn cz-btn-compact${
              agent.available && !agent.mcpLinked ? ' is-primary' : ''
            }`}
            disabled={isLinking}
            onClick={() => void handleLinkAgent(agent)}
          >
            <Link2 size={14} aria-hidden="true" />
            <span>
              {isLinking
                ? '正在关联…'
                : agent.mcpLinked
                  ? '重新检测 / 同步关联'
                  : agent.canAutoLinkMcp
                    ? '一键关联'
                    : '获取一键配置指引'}
            </span>
          </button>

          {agent.available && !isSelected && (
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => setSelectedAgentId(agent.id)}
            >
              用它进行引导
            </button>
          )}
        </div>

        {showModelPicker && (agent.recommendedModels.length > 0 || agent.supportsFreeformModel) && (
          <div className="cz-onboard-model-box" aria-label={`${agent.name} 默认模型设置`}>
            <div className="cz-onboard-model-head">
              <span>
                <Cpu size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} aria-hidden="true" />
                默认模型选择
              </span>
              {savingPrefFor === agent.id && <span>保存中…</span>}
            </div>

            {agent.recommendedModels.length > 0 && (
              <div className="cz-onboard-model-chips">
                <button
                  type="button"
                  className={`cz-onboard-model-chip${!savedModel ? ' is-active' : ''}`}
                  disabled={savingPrefFor === agent.id}
                  onClick={() => void handleSaveModelPreference(agent.id, null)}
                >
                  跟随官方默认
                </button>
                {agent.recommendedModels.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`cz-onboard-model-chip${savedModel === m.id ? ' is-active' : ''}`}
                    title={m.description || m.id}
                    disabled={savingPrefFor === agent.id}
                    onClick={() =>
                      void handleSaveModelPreference(
                        agent.id,
                        m.id,
                        agent.canDirectChat && !agentPrefs.defaultAdapter
                      )
                    }
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            )}

            {agent.supportsFreeformModel && (
              <div className="cz-onboard-model-custom-row">
                <input
                  type="text"
                  className="cz-input cz-input-compact cz-mono-num"
                  aria-label={`${agent.name} 自定义默认模型`}
                  placeholder={
                    agent.defaultModelHint
                      ? `自定义模型名（如 ${agent.defaultModelHint}）`
                      : '自定义模型名（留空跟随官方默认）'
                  }
                  value={draftModel}
                  onChange={(e) =>
                    setModelDrafts((prev) => ({ ...prev, [agent.id]: e.target.value }))
                  }
                />
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  disabled={savingPrefFor === agent.id}
                  onClick={() =>
                    void handleSaveModelPreference(
                      agent.id,
                      draftModel.trim() || null,
                      agent.canDirectChat && !agentPrefs.defaultAdapter
                    )
                  }
                >
                  保存模型
                </button>
              </div>
            )}
          </div>
        )}
      </article>
    );
  };

  const renderInlineTurns = (turns: InlineTurn[]) => {
    if (turns.length === 0) return null;
    return (
      <div className="cz-onboard-stream-log" role="log" aria-label="AI 引导实时对话记录">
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

  return (
    <div
      className="cz-onboard-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="AI 零门槛开箱引导"
      onClick={() => {
        if (streamingStep === null) onClose({ completed: false });
      }}
    >
      <div className="cz-onboard-modal" onClick={(e) => e.stopPropagation()}>
        <header className="cz-onboard-header">
          <div className="cz-onboard-header-top">
            <div>
              <div className="cz-onboard-eyebrow">
                <Sparkles size={13} aria-hidden="true" />
                <span>ZERO-BARRIER AI ONBOARDING</span>
              </div>
              <h2 className="cz-onboard-title">AI 零门槛开箱引导</h2>
              <p className="cz-onboard-subtitle">
                不用手改配置或写 JSON：关联你的本地 AI Agent，剩下的知识库接入和桌面模块全交给它对话完成。
              </p>
            </div>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              aria-label="关闭 AI 零门槛开箱引导"
              onClick={() => onClose({ completed: false })}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <nav className="cz-onboard-stepper" role="tablist" aria-label="零门槛开箱三步引导">
            {STEP_META.map((item) => {
              const isDone =
                item.step === 1 ? step1Done : item.step === 2 ? step2Done : step3Done;
              const isActive = step === item.step;
              return (
                <button
                  key={item.step}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`cz-onboard-step-tab${isActive ? ' is-active' : ''}${
                    isDone ? ' is-done' : ''
                  }`}
                  onClick={() => setStep(item.step)}
                >
                  <span className="cz-onboard-step-num" aria-hidden="true">
                    {isDone ? <Check size={14} /> : item.step}
                  </span>
                  <span className="cz-onboard-step-copy">
                    <strong>{item.title}</strong>
                    <small>{item.subtitle}</small>
                  </span>
                </button>
              );
            })}
          </nav>
        </header>

        <div className="cz-onboard-body">
          {loadError && (
            <div className="cz-onboard-banner is-error" role="alert">
              <span>{loadError}</span>
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={() => void loadBootstrap()}
              >
                重试探测
              </button>
            </div>
          )}

          {/* ===================== STEP 1 ===================== */}
          {step === 1 && (
            <>
              <div className="cz-onboard-section-head">
                <div>
                  <h3>1. 自动探测本机 AI 智能体 & 一键关联 MCP</h3>
                  <p>
                    点击「一键关联」自动写入 MCP 配置（修改前自动备份原文件，绝不触碰密钥），并可就地设定默认模型。
                  </p>
                </div>
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  disabled={loading}
                  onClick={() => void loadBootstrap()}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  <span>{loading ? '正在探测…' : '重新探测本机 Agent'}</span>
                </button>
              </div>

              {prefMessage && (
                <div className="cz-onboard-banner is-ok" role="status">
                  <span>{prefMessage}</span>
                </div>
              )}

              {linkResult && (
                <div
                  className={`cz-onboard-banner ${
                    linkResult.linked ? 'is-ok' : linkResult.mode === 'manual' ? 'is-warn' : 'is-error'
                  }`}
                  role="status"
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                    <strong>{linkResult.message}</strong>
                    {linkResult.configPath && (
                      <span className="cz-mono-num" style={{ fontSize: '0.78rem' }}>
                        配置文件：{linkResult.configPath}
                        {linkResult.backupPath ? `（已自动备份：${linkResult.backupPath}）` : ''}
                      </span>
                    )}
                    {linkResult.instructions.length > 0 && !linkResult.linked && (
                      <div className="cz-onboard-manual-box">
                        <ol>
                          {linkResult.instructions.map((ins, i) => (
                            <li key={i}>{ins}</li>
                          ))}
                        </ol>
                        {linkResult.fallbackCommand && (
                          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                            <code style={{ flex: 1, fontSize: '0.76rem' }}>
                              {linkResult.fallbackCommand}
                            </code>
                            <button
                              type="button"
                              className="cz-btn cz-btn-compact"
                              onClick={() =>
                                void handleCopy('link-cmd', linkResult.fallbackCommand!)
                              }
                            >
                              <Copy size={13} />
                              <span>{copiedKey === 'link-cmd' ? '已复制命令' : '复制命令'}</span>
                            </button>
                          </div>
                        )}
                        {linkResult.configSnippet && (
                          <>
                            <pre className="cz-onboard-code-pre">{linkResult.configSnippet}</pre>
                            <div>
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact is-primary"
                                onClick={() =>
                                  void handleCopy('link-snippet', linkResult.configSnippet!)
                                }
                              >
                                <Copy size={13} />
                                <span>
                                  {copiedKey === 'link-snippet' ? '✓ 已复制 MCP 配置' : '一键复制 MCP 配置'}
                                </span>
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {loading && agents.length === 0 ? (
                <div className="cz-onboard-agent-grid">
                  <div className="cz-skeleton-card" style={{ height: 150 }} />
                  <div className="cz-skeleton-card" style={{ height: 150 }} />
                </div>
              ) : (
                <>
                  {detectedAgents.length > 0 ? (
                    <>
                      <div className="cz-onboard-group-label">
                        <CheckCircle2 size={14} aria-hidden="true" />
                        <span>已在本机发现（{detectedAgents.length} 个）</span>
                      </div>
                      <div className="cz-onboard-agent-grid">
                        {detectedAgents.map(renderAgentCard)}
                      </div>
                    </>
                  ) : (
                    <div className="cz-onboard-banner is-warn">
                      <span>
                        暂未在本机自动探测到已安装的 AI Agent。你仍可在下方查看支持的本地 Agent 并一键复制 MCP 配置，或直接跳过进入后续步骤。
                      </span>
                    </div>
                  )}

                  {undetectedAgents.length > 0 && (
                    <details open={detectedAgents.length === 0}>
                      <summary
                        className="cz-onboard-group-label"
                        style={{ cursor: 'pointer', padding: '4px 0' }}
                      >
                        <span>更多支持的本地 Agent（{undetectedAgents.length} 个）</span>
                      </summary>
                      <div className="cz-onboard-agent-grid" style={{ marginTop: 10 }}>
                        {undetectedAgents.map(renderAgentCard)}
                      </div>
                    </details>
                  )}
                </>
              )}
            </>
          )}

          {/* ===================== STEP 2 ===================== */}
          {step === 2 && (
            <>
              <div className="cz-onboard-section-head">
                <div>
                  <h3>2. 对话式接入知识库 & 外部信息源</h3>
                  <p>
                    点选本机自动发现的来源，或直接用自然语言告诉 AI Agent 你把笔记、对话、资讯存在哪，完全不用填配置表单。
                  </p>
                </div>
                <span
                  className={`cz-onboard-pill cz-mono-num${
                    knowledgeUpdatedLive ? ' is-ready' : ''
                  }`}
                >
                  <BookOpen size={13} aria-hidden="true" />
                  <span>
                    知识库 {kbDocCount} 篇 · 数据源 {connectorsConfiguredCount} 个
                  </span>
                </span>
              </div>

              {/* Discovered Local Knowledge Sources */}
              {discovery && (
                <div className="cz-onboard-discovery-grid" aria-label="自动发现的本机知识源">
                  <div className="cz-onboard-discovery-card">
                    <div className="cz-onboard-discovery-title">
                      <span>Obsidian 笔记库 & 本地文档</span>
                      <span className="cz-muted-text cz-mono-num">
                        {discovery.discovery.obsidianVaults.length +
                          discovery.discovery.localDocsFolders.length}{' '}
                        项
                      </span>
                    </div>
                    <div className="cz-onboard-source-chips">
                      {discovery.discovery.obsidianVaults.map((v, idx) => {
                        const tag = `Obsidian:${v.displayPath || v.path || v.name}`;
                        const active = selectedSources.includes(tag);
                        return (
                          <button
                            key={v.id ?? `obs-${idx}`}
                            type="button"
                            className={`cz-onboard-source-chip${active ? ' is-selected' : ''}`}
                            aria-pressed={active}
                            onClick={() => toggleSourceTag(tag)}
                          >
                            <FolderOpen size={13} aria-hidden="true" />
                            <span>{v.name}</span>
                            {v.displayPath && <small>{v.displayPath}</small>}
                            {typeof v.estimatedMarkdownFiles === 'number' &&
                              v.estimatedMarkdownFiles > 0 && (
                                <small>· 约 {v.estimatedMarkdownFiles} 篇</small>
                              )}
                          </button>
                        );
                      })}
                      {discovery.discovery.localDocsFolders.map((d, idx) => {
                        const tag = `文档目录:${d.displayPath || d.path || d.name}`;
                        const active = selectedSources.includes(tag);
                        return (
                          <button
                            key={d.id ?? `doc-${idx}`}
                            type="button"
                            className={`cz-onboard-source-chip${active ? ' is-selected' : ''}`}
                            aria-pressed={active}
                            onClick={() => toggleSourceTag(tag)}
                          >
                            <FolderOpen size={13} aria-hidden="true" />
                            <span>{d.name}</span>
                            {d.displayPath && <small>{d.displayPath}</small>}
                          </button>
                        );
                      })}
                      {discovery.discovery.obsidianVaults.length === 0 &&
                        discovery.discovery.localDocsFolders.length === 0 && (
                          <span className="cz-muted-text" style={{ fontSize: '0.78rem' }}>
                            未探测到默认笔记目录，可直接告诉 Agent 你的笔记文件夹路径。
                          </span>
                        )}
                    </div>
                  </div>

                  <div className="cz-onboard-discovery-card">
                    <div className="cz-onboard-discovery-title">
                      <span>本地 Agent 对话记录 & 外部信息源</span>
                      <span className="cz-muted-text cz-mono-num">
                        {discovery.discovery.agentLogSources.length +
                          discovery.discovery.externalFeedPresets.length}{' '}
                        项
                      </span>
                    </div>
                    <div className="cz-onboard-source-chips">
                      {discovery.discovery.agentLogSources.map((src, idx) => {
                        const tag = `Agent日志:${src.agentName} (${src.displayPath})`;
                        const active = selectedSources.includes(tag);
                        return (
                          <button
                            key={src.id ?? `log-${idx}`}
                            type="button"
                            className={`cz-onboard-source-chip${active ? ' is-selected' : ''}`}
                            aria-pressed={active}
                            onClick={() => toggleSourceTag(tag)}
                          >
                            <Bot size={13} aria-hidden="true" />
                            <span>{src.agentName}</span>
                            {typeof src.estimatedSessions === 'number' &&
                              src.estimatedSessions > 0 && (
                                <small>{src.estimatedSessions} 会话</small>
                              )}
                          </button>
                        );
                      })}
                      {discovery.discovery.externalFeedPresets.map((feed) => {
                        const tag = `外部资讯:${feed.name}[${feed.id}]`;
                        const active = selectedSources.includes(tag);
                        return (
                          <button
                            key={feed.id}
                            type="button"
                            className={`cz-onboard-source-chip${active ? ' is-selected' : ''}`}
                            aria-pressed={active}
                            onClick={() => toggleSourceTag(tag)}
                          >
                            <Sparkles size={13} aria-hidden="true" />
                            <span>{feed.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* Conversational Execution Panel */}
              <div className="cz-onboard-chat-box">
                <div className="cz-onboard-chat-head">
                  <strong style={{ fontSize: '0.88rem' }}>
                    当前执勤 Agent：{activeAgent?.name ?? '本地 AI Agent'}
                    {activeCliAdapter && agentPrefs.defaultModels?.[activeCliAdapter]
                      ? ` · ${agentPrefs.defaultModels[activeCliAdapter]}`
                      : ''}
                  </strong>
                  <div className="cz-onboard-mode-switch" role="group" aria-label="切换执行方式">
                    {activeCliAdapter && (
                      <button
                        type="button"
                        className={`cz-onboard-mode-btn${
                          knowledgeDeliveryMode === 'cli' ? ' is-active' : ''
                        }`}
                        onClick={() => setKnowledgeModeOverride('cli')}
                      >
                        工作台内直连对话
                      </button>
                    )}
                    <button
                      type="button"
                      className={`cz-onboard-mode-btn${
                        knowledgeDeliveryMode === 'gui' ? ' is-active' : ''
                      }`}
                      onClick={() => setKnowledgeModeOverride('gui')}
                    >
                      复制给桌面端 Agent 执行
                    </button>
                  </div>
                </div>

                {knowledgeDeliveryMode === 'cli' && activeCliAdapter ? (
                  <>
                    <div className="cz-onboard-quick-intents" aria-label="知识库快捷指令">
                      {KNOWLEDGE_QUICK_INTENTS.map((intent) => (
                        <button
                          key={intent.id}
                          type="button"
                          className="cz-onboard-intent-pill"
                          disabled={streamingStep !== null}
                          onClick={() => void runEmbeddedAgentTurn(2, intent.prompt)}
                        >
                          <Sparkles size={13} aria-hidden="true" />
                          <span>{intent.label}</span>
                        </button>
                      ))}
                    </div>

                    {renderInlineTurns(knowledgeTurns)}

                    <div className="cz-onboard-composer">
                      <textarea
                        className="cz-textarea"
                        aria-label="告诉 Agent 你想接入哪些知识库或外部信息源"
                        placeholder="告诉 Agent 你平时把笔记、对话、资讯存在哪（如：我的 Obsidian 在 ~/Documents/Notes，另外帮我订阅 AI 前沿资讯）…"
                        value={knowledgeInput}
                        disabled={streamingStep !== null}
                        onChange={(e) => setKnowledgeInput(e.target.value)}
                      />
                      {streamingStep === 2 ? (
                        <button
                          type="button"
                          className="cz-btn"
                          onClick={() => abortRef.current?.abort()}
                        >
                          <Square size={14} />
                          <span>停止</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="cz-btn is-primary"
                          disabled={!knowledgeInput.trim() || streamingStep !== null}
                          onClick={() => void runEmbeddedAgentTurn(2, knowledgeInput)}
                        >
                          <Send size={14} />
                          <span>交给 Agent 接入</span>
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="cz-onboard-gui-panel">
                    <textarea
                      className="cz-textarea"
                      rows={2}
                      aria-label="补充你想接入的本地笔记或信息源说明"
                      placeholder="可选补充说明（如：我的笔记在 ~/Documents/Obsidian，还想订阅 AI 产品资讯）…"
                      value={knowledgeInput}
                      onChange={(e) => setKnowledgeInput(e.target.value)}
                    />
                    <pre className="cz-onboard-code-pre">{composeKnowledgeGuiPrompt}</pre>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="cz-btn is-primary"
                        onClick={() =>
                          void handleCopy('gui-kb-prompt', composeKnowledgeGuiPrompt)
                        }
                      >
                        <Copy size={14} />
                        <span>
                          {copiedKey === 'gui-kb-prompt'
                            ? `✓ 已复制，粘贴给 ${activeAgent?.name ?? '本地 Agent'} 即可`
                            : `一键复制给 ${activeAgent?.name ?? '本地 Agent'} 执行`}
                        </span>
                      </button>
                      {onOpenConnectors && (
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact"
                          onClick={() => {
                            onClose({ completed: false });
                            onOpenConnectors();
                          }}
                        >
                          打开数据源手动向导 →
                        </button>
                      )}
                    </div>
                    <div
                      className={`cz-onboard-sse-watch${
                        knowledgeUpdatedLive ? ' is-updated' : ''
                      }`}
                      role="status"
                    >
                      <span className="cz-onboard-pulse-dot" aria-hidden="true" />
                      <span>
                        {knowledgeUpdatedLive
                          ? `已自动检测到知识库更新！新增 ${Math.max(0, kbDelta)} 篇文档 / ${Math.max(0, connDelta)} 个数据源，可以进入下一步。`
                          : `等待 ${activeAgent?.name ?? 'Agent'} 通过 MCP 完成接入，完成后此处自动亮灯刷新…`}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ===================== STEP 3 ===================== */}
          {step === 3 && (
            <>
              <div className="cz-onboard-section-head">
                <div>
                  <h3>3. 你平时有哪些热爱、习惯或正在推进的目标？</h3>
                  <p>
                    官方已有模板直接按需启用；现有模板没有的小众爱好，AI Agent 会遵循统一审美现场为你捏一个独立模块直接放上桌面。
                  </p>
                </div>
                {onOpenManualHobbyStudio && (
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    onClick={() => {
                      onClose({ completed: false });
                      onOpenManualHobbyStudio();
                    }}
                  >
                    <Palette size={14} aria-hidden="true" />
                    <span>打开手动爱好挑选</span>
                  </button>
                )}
              </div>

              {/* Inspiration Tags */}
              <div className="cz-onboard-discovery-grid">
                <div className="cz-onboard-discovery-card">
                  <div className="cz-onboard-discovery-title">
                    <span>官方精选生活模块（按需开启）</span>
                  </div>
                  <div className="cz-onboard-source-chips">
                    {OFFICIAL_HOBBY_INSPIRATIONS.map((tag) => {
                      const active = selectedHobbies.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          className={`cz-onboard-source-chip${active ? ' is-selected' : ''}`}
                          aria-pressed={active}
                          onClick={() => toggleHobbyTag(tag)}
                        >
                          {tag}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="cz-onboard-discovery-card">
                  <div className="cz-onboard-discovery-title">
                    <span>小众热爱灵感（AI 现场捏独立模块）</span>
                  </div>
                  <div className="cz-onboard-source-chips">
                    {NICHE_HOBBY_INSPIRATIONS.map((tag) => {
                      const active = selectedHobbies.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          className={`cz-onboard-source-chip${active ? ' is-selected' : ''}`}
                          aria-pressed={active}
                          onClick={() => toggleHobbyTag(tag)}
                        >
                          <Sparkles size={12} aria-hidden="true" />
                          <span>{tag}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Conversational Hobby & Module Crafting Box */}
              <div className="cz-onboard-chat-box">
                <div className="cz-onboard-chat-head">
                  <strong style={{ fontSize: '0.88rem' }}>
                    对话定制桌面模块 · {activeAgent?.name ?? '本地 AI Agent'}
                  </strong>
                  <div className="cz-onboard-mode-switch" role="group" aria-label="切换定制执行方式">
                    {activeCliAdapter && (
                      <button
                        type="button"
                        className={`cz-onboard-mode-btn${
                          hobbyDeliveryMode === 'cli' ? ' is-active' : ''
                        }`}
                        onClick={() => setHobbyModeOverride('cli')}
                      >
                        工作台内直连定制
                      </button>
                    )}
                    <button
                      type="button"
                      className={`cz-onboard-mode-btn${
                        hobbyDeliveryMode === 'gui' ? ' is-active' : ''
                      }`}
                      onClick={() => setHobbyModeOverride('gui')}
                    >
                      复制给桌面端 Agent 定制
                    </button>
                  </div>
                </div>

                {hobbyDeliveryMode === 'cli' && activeCliAdapter ? (
                  <>
                    {renderInlineTurns(hobbyTurns)}

                    <div className="cz-onboard-composer">
                      <textarea
                        className="cz-textarea"
                        aria-label="描述你的爱好或想让 AI 现场捏的专属模块"
                        placeholder="告诉我你的热爱或目标（例如：帮我开启健身板块，再现场捏一个「胶片摄影暗房」专属模块放到桌面）…"
                        value={hobbyInput}
                        disabled={streamingStep !== null}
                        onChange={(e) => setHobbyInput(e.target.value)}
                      />
                      {streamingStep === 3 ? (
                        <button
                          type="button"
                          className="cz-btn"
                          onClick={() => abortRef.current?.abort()}
                        >
                          <Square size={14} />
                          <span>停止</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="cz-btn is-primary"
                          disabled={
                            (!hobbyInput.trim() && selectedHobbies.length === 0) ||
                            streamingStep !== null
                          }
                          onClick={() =>
                            void runEmbeddedAgentTurn(
                              3,
                              hobbyInput.trim() ||
                                `请根据我勾选的兴趣（${selectedHobbies.join('、')}）为我定制个人桌面：已有官方模板直接启用，没有覆盖的请通过 workbench_create_custom_pack 现场捏成审美统一的独立模块并放上桌面。`
                            )
                          }
                        >
                          <Sparkles size={14} />
                          <span>让 Agent 现场定制</span>
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="cz-onboard-gui-panel">
                    <textarea
                      className="cz-textarea"
                      rows={2}
                      aria-label="补充你的爱好或定制想法"
                      placeholder="说说你平时喜欢什么、想追踪什么习惯或项目（上方标签可直接点击勾选）…"
                      value={hobbyInput}
                      onChange={(e) => setHobbyInput(e.target.value)}
                    />
                    <pre className="cz-onboard-code-pre">{composeHobbyGuiPrompt}</pre>
                    <div>
                      <button
                        type="button"
                        className="cz-btn is-primary"
                        onClick={() => void handleCopy('gui-hobby-prompt', composeHobbyGuiPrompt)}
                      >
                        <Copy size={14} />
                        <span>
                          {copiedKey === 'gui-hobby-prompt'
                            ? `✓ 已复制，粘贴给 ${activeAgent?.name ?? '本地 Agent'} 即可`
                            : `一键复制给 ${activeAgent?.name ?? '本地 Agent'} 现场定制`}
                        </span>
                      </button>
                    </div>
                    <div
                      className={`cz-onboard-sse-watch${
                        newlyAddedPackIds.length > 0 ? ' is-updated' : ''
                      }`}
                      role="status"
                    >
                      <span className="cz-onboard-pulse-dot" aria-hidden="true" />
                      <span>
                        {newlyAddedPackIds.length > 0
                          ? `已实时收到 ${newlyAddedPackIds.length} 个新模块并自动放上桌面！`
                          : `等待 ${activeAgent?.name ?? 'Agent'} 通过 MCP 启用或现场创建模块，完成后此处自动亮灯刷新…`}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Live Enabled / Newly Crafted Packs Preview */}
              <div className="cz-onboard-packs-strip" aria-label="当前桌面已启用模块预览">
                <div className="cz-onboard-discovery-title">
                  <span>当前桌面模块（SSE 实时同步）</span>
                  <span className="cz-muted-text cz-mono-num">{enabledPacks.length} 个板块</span>
                </div>
                <div className="cz-onboard-pack-chips">
                  {enabledPacks.map((pack) => {
                    const isNew = newlyAddedPackIds.includes(pack.manifest.id);
                    const token = pack.accentOverride ?? pack.manifest.accentToken;
                    return (
                      <span
                        key={pack.manifest.id}
                        className={`cz-onboard-pack-chip${isNew ? ' is-new' : ''}`}
                      >
                        <span
                          className="cz-onboard-pack-dot"
                          style={{ background: `var(--cz-pack-${token})` }}
                          aria-hidden="true"
                        />
                        <span>{pack.customTitle || pack.manifest.name}</span>
                        {pack.manifest.category === 'custom' && (
                          <small className="cz-muted-text">专属定制</small>
                        )}
                        {isNew && <small style={{ color: '#15803d' }}>新上桌</small>}
                      </span>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>

        <footer className="cz-onboard-footer">
          <div className="cz-onboard-footer-group">
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => onClose({ completed: false })}
            >
              稍后再配，先逛工作台
            </button>
          </div>
          <div className="cz-onboard-footer-group">
            {step > 1 && (
              <button
                type="button"
                className="cz-btn"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              >
                上一步
              </button>
            )}
            {step < 3 ? (
              <button
                type="button"
                className="cz-btn is-primary"
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
              >
                <span>下一步</span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="cz-btn is-primary"
                onClick={() => onClose({ completed: true })}
              >
                <Check size={15} aria-hidden="true" />
                <span>完成，回到我的桌面</span>
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
};
