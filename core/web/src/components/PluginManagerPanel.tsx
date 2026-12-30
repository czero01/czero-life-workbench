import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  Loader2,
  Plug,
  Sparkles
} from 'lucide-react';
import { buildPackCreationPrompt } from '../../../prompts/jarvis-handoff-prompt.js';
import type { AccentToken } from '../../../schema/ids.js';
import type {
  PluginNavSlot,
  ResolvedPlugin
} from '../../../schema/plugin.js';
import {
  buildPluginIngestCurlExample,
  registerPluginApi,
  type PluginCardRegistrationInput
} from '../hooks/usePluginApi.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import '../styles/plugins.css';

export type AddBoardMode = 'agent' | 'remote-url';

export interface PluginManagerPanelProps {
  formOpen: boolean;
  initialMode?: AddBoardMode;
  onCloseForm: () => void;
  revealedToken: {
    plugin: ResolvedPlugin;
    token: string;
  } | null;
  onRevealToken: (next: { plugin: ResolvedPlugin; token: string } | null) => void;
  onExpandIngest?: (pluginId: string) => void;
  onNotice?: (msg: string | null) => void;
  onError?: (msg: string | null) => void;
  onRefreshWorkbench: () => Promise<void> | void;
  children?: React.ReactNode;
}

type PresetSummaryKind = 'none' | 'creator' | 'tasks-only';

const ACCENT_OPTIONS: Array<{ value: AccentToken; label: string }> = [
  { value: 'coral', label: '珊瑚橙' },
  { value: 'indigo', label: '靛蓝' },
  { value: 'teal', label: '青绿' },
  { value: 'amber', label: '琥珀金' },
  { value: 'sage', label: '鼠尾草绿' },
  { value: 'plum', label: '梅紫' },
  { value: 'slate', label: '石板灰' }
];

const ICON_OPTIONS = [
  { value: 'cinema', label: '影视 / 自媒体' },
  { value: 'analytics', label: '数据分析' },
  { value: 'coding', label: '工程 / 系统' },
  { value: 'writing', label: '内容写作' },
  { value: 'podcast', label: '播客 / 音视频' },
  { value: 'calendar', label: '排期日历' },
  { value: 'craft', label: '工具箱' },
  { value: 'module', label: '通用模块' }
];

function buildPresetCards(kind: PresetSummaryKind): PluginCardRegistrationInput[] {
  if (kind === 'creator') {
    return [
      {
        id: 'publish-queue',
        title: '本周发布排期',
        subtitle: '由自媒体系统推送同步',
        mold: 'checklist-card',
        defaultSize: '2x1',
        homeFeatured: true
      },
      {
        id: 'views-trend',
        title: '近 7 天内容趋势',
        subtitle: '阅读 / 播放量变化',
        mold: 'metric-trend',
        defaultSize: '1x1',
        homeFeatured: true
      }
    ];
  }
  if (kind === 'tasks-only') {
    return [
      {
        id: 'sync-tasks',
        title: '待办摘要',
        subtitle: '外部系统同步任务',
        mold: 'checklist-card',
        defaultSize: '2x1',
        homeFeatured: true
      }
    ];
  }
  return [];
}

export function navSlotLabel(slot: PluginNavSlot): string {
  if (slot === 'primary') return '一级导航工作舱';
  if (slot === 'pack') return '我的板块分舱';
  return '仅首页卡片';
}

export const PluginManagerPanel: React.FC<PluginManagerPanelProps> = ({
  formOpen,
  initialMode = 'agent',
  onCloseForm,
  revealedToken,
  onRevealToken,
  onExpandIngest,
  onNotice,
  onError,
  onRefreshWorkbench,
  children
}) => {
  const [mode, setMode] = useState<AddBoardMode>(initialMode);
  const [agentDraft, setAgentDraft] = useState('');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const [lastPromptText, setLastPromptText] = useState(() => buildPackCreationPrompt());

  const [submitting, setSubmitting] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // External URL Registration form fields
  const [pluginId, setPluginId] = useState('');
  const [name, setName] = useState('');
  const [navLabel, setNavLabel] = useState('');
  const [description, setDescription] = useState('');
  const [url, setUrl] = useState('http://127.0.0.1:5200');
  const [healthUrl, setHealthUrl] = useState('/health');
  const [navSlot, setNavSlot] = useState<PluginNavSlot>('primary');
  const [icon, setIcon] = useState('cinema');
  const [accentToken, setAccentToken] = useState<AccentToken>('coral');
  const [useProxy, setUseProxy] = useState(false);
  const [offlineHint, setOfflineHint] = useState('');
  const [summaryPreset, setSummaryPreset] = useState<PresetSummaryKind>('creator');
  const [kbTags, setKbTags] = useState('自媒体');

  const tokenBanner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (revealedToken) tokenBanner.current?.scrollIntoView?.({ block: 'nearest' });
  }, [revealedToken]);

  useEffect(() => {
    if (formOpen) {
      setMode(initialMode);
      setCopyState('idle');
    }
  }, [formOpen, initialMode]);

  useEffect(() => {
    if (copyState !== 'copied') return;
    const timer = window.setTimeout(() => setCopyState('idle'), 5000);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const copyText = async (key: string, text: string) => {
    if (await copyTextToClipboard(text)) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } else {
      onError?.('复制失败，请手动选中复制');
    }
  };

  const handleCopyAgentPrompt = async () => {
    const prompt = buildPackCreationPrompt(agentDraft);
    setLastPromptText(prompt);
    const copied = await copyTextToClipboard(prompt);
    setCopyState(copied ? 'copied' : 'manual');
  };

  const applyCreatorPreset = () => {
    setPluginId('creator-studio');
    setName('自媒体运营台');
    setNavLabel('自媒体运营');
    setDescription('挂载本地自媒体运营系统，并把发布排期与内容表现同步到工作台首页与知识库。');
    setUrl('http://127.0.0.1:5200');
    setHealthUrl('/health');
    setNavSlot('primary');
    setIcon('cinema');
    setAccentToken('coral');
    setUseProxy(false);
    setOfflineHint('请先启动本地自媒体运营服务（默认 http://127.0.0.1:5200）。');
    setSummaryPreset('creator');
    setKbTags('自媒体, 内容运营');
    onError?.(null);
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    onError?.(null);
    onNotice?.(null);

    const cleanId = pluginId.trim().toLowerCase();
    const cleanName = name.trim();
    const cleanUrl = url.trim();
    if (!cleanId || !cleanName || !cleanUrl) {
      onError?.('请填写板块 ID、显示名称和外部服务地址。');
      return;
    }

    const parsedTags = kbTags
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    setSubmitting(true);
    try {
      const res = await registerPluginApi({
        id: cleanId,
        name: cleanName,
        icon,
        accentToken,
        description: description.trim() || `${cleanName}外部板块`,
        slots: {
          nav: navSlot,
          ...(navLabel.trim() ? { navLabel: navLabel.trim() } : {}),
          navOrder: 50,
          workspace: {
            kind: 'remote-url',
            url: cleanUrl,
            ...(healthUrl.trim() ? { healthUrl: healthUrl.trim() } : {}),
            useProxy,
            ...(offlineHint.trim() ? { offlineHint: offlineHint.trim() } : {})
          },
          bentoCards: buildPresetCards(summaryPreset),
          kb: {
            enabled: true,
            defaultSourceType: `${cleanId}-doc`,
            defaultTags: parsedTags
          }
        },
        enabled: true,
        autoPlaceOnBento: true
      });

      onRevealToken({ plugin: res.plugin, token: res.ingestToken });
      onExpandIngest?.(res.plugin.id);
      onCloseForm();
      onNotice?.(`已添加板块「${res.plugin.manifest.name}」，可使用下方专属 Token 推送数据。`);
      await onRefreshWorkbench();
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '添加板块失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      {revealedToken && (
        <div ref={tokenBanner} className="cz-plugin-token-banner" role="status">
          <strong>
            「{revealedToken.plugin.manifest.name}」专属 Ingest Token 已生成（仅展示这一次，请及时保存）
          </strong>
          <div className="cz-plugin-token-row">
            <code className="cz-plugin-token-code">{revealedToken.token}</code>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => void copyText('token', revealedToken.token)}
            >
              {copiedKey === 'token' ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedKey === 'token' ? '已复制' : '复制 Token'}</span>
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() =>
                void copyText(
                  'curl-new',
                  buildPluginIngestCurlExample(revealedToken.plugin, revealedToken.token)
                )
              }
            >
              {copiedKey === 'curl-new' ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedKey === 'curl-new' ? '已复制示例' : '复制推送命令'}</span>
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => onRevealToken(null)}
            >
              我已保存
            </button>
          </div>
        </div>
      )}

      {formOpen && (
        <div className="cz-plugin-form" aria-label="添加新板块">
          <div className="cz-plugin-form-head">
            <h3>添加新板块（统一插件规范）</h3>
            <div className="cz-plugin-mode-switch" role="group" aria-label="添加方式">
              <button
                type="button"
                className={`cz-btn cz-btn-compact${mode === 'agent' ? ' is-active' : ''}`}
                aria-pressed={mode === 'agent'}
                onClick={() => setMode('agent')}
              >
                <Bot size={13} aria-hidden="true" />
                <span>AI Agent 创建</span>
              </button>
              <button
                type="button"
                className={`cz-btn cz-btn-compact${mode === 'remote-url' ? ' is-active' : ''}`}
                aria-pressed={mode === 'remote-url'}
                onClick={() => setMode('remote-url')}
              >
                <Plug size={13} aria-hidden="true" />
                <span>挂载外部系统 URL</span>
              </button>
            </div>
          </div>

          {mode === 'agent' ? (
            <div className="cz-plugin-agent-box">
              <label className="cz-plugin-form-field is-full">
                <span>想添加什么板块？（选填，留空则由 Agent 先询问你）</span>
                <input
                  type="text"
                  placeholder="例如：手冲咖啡豆单、阅读进度看板，或接入本地端口的外部服务…"
                  value={agentDraft}
                  onChange={(e) => setAgentDraft(e.target.value)}
                />
              </label>

              <div className="cz-pack-creation-actions">
                <button
                  type="button"
                  className="cz-btn cz-btn-compact is-primary"
                  title="复制新建板块插件提示词"
                  onClick={() => void handleCopyAgentPrompt()}
                >
                  {copyState === 'copied' ? <Check size={15} /> : <Copy size={15} />}
                  <span>{copyState === 'copied' ? '提示词已复制' : '让 Agent 添加板块'}</span>
                </button>
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={onCloseForm}
                >
                  收起
                </button>
              </div>

              <p className="cz-plugin-agent-hint" role="status">
                {copyState === 'manual'
                  ? '自动复制失败，请手动复制下方提示词。'
                  : copyState === 'copied'
                    ? '粘贴到 WorkBuddy / Claude Code / Codex 等本地 Agent，将自动在 my-space/plugins/ 下生成标准板块插件并上桌。'
                    : '无论日常卡片记录板块还是打通外部系统，Agent 均按同一套 Plugin v2 规范生成，数据独立保存在 my-space/data/ 中。'}
              </p>

              {copyState === 'manual' && (
                <textarea
                  className="cz-plugin-prompt-fallback"
                  aria-label="新建板块提示词"
                  readOnly
                  rows={4}
                  value={lastPromptText}
                  onFocus={(event) => event.currentTarget.select()}
                />
              )}
            </div>
          ) : (
            <form className="cz-plugin-remote-subform" onSubmit={(e) => void handleRegisterSubmit(e)}>
              <div className="cz-plugin-subform-toolbar">
                <span className="cz-muted-text">
                  直接将本机或远程 Web 系统挂载为板块插件，并开通卡片与知识库推送通道。
                </span>
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={applyCreatorPreset}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>一键预填：自媒体运营</span>
                </button>
              </div>

              <div className="cz-plugin-form-grid">
                <label className="cz-plugin-form-field">
                  <span>板块 ID（小写字母/数字/短横线）</span>
                  <input
                    type="text"
                    required
                    placeholder="例如：creator-studio"
                    value={pluginId}
                    onChange={(e) => setPluginId(e.target.value)}
                  />
                </label>

                <label className="cz-plugin-form-field">
                  <span>显示名称</span>
                  <input
                    type="text"
                    required
                    placeholder="例如：自媒体运营台"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>

                <label className="cz-plugin-form-field is-full">
                  <span>外部系统地址（本地端口或远程 URL）</span>
                  <input
                    type="url"
                    required
                    placeholder="http://127.0.0.1:5200"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </label>

                <label className="cz-plugin-form-field">
                  <span>健康探测路径（可选）</span>
                  <input
                    type="text"
                    placeholder="/health 或留空探测首页"
                    value={healthUrl}
                    onChange={(e) => setHealthUrl(e.target.value)}
                  />
                </label>

                <label className="cz-plugin-form-field">
                  <span>挂载槽位</span>
                  <select
                    value={navSlot}
                    onChange={(e) => setNavSlot(e.target.value as PluginNavSlot)}
                  >
                    <option value="primary">一级导航工作舱（推荐：完整子系统）</option>
                    <option value="pack">我的板块分舱（侧栏板块抽屉）</option>
                    <option value="hidden">仅首页摘要卡片（无独立导航）</option>
                  </select>
                </label>

                <label className="cz-plugin-form-field">
                  <span>导航简称（可选）</span>
                  <input
                    type="text"
                    placeholder="默认使用显示名称"
                    value={navLabel}
                    onChange={(e) => setNavLabel(e.target.value)}
                  />
                </label>

                <label className="cz-plugin-form-field">
                  <span>首页摘要卡片模板</span>
                  <select
                    value={summaryPreset}
                    onChange={(e) => setSummaryPreset(e.target.value as PresetSummaryKind)}
                  >
                    <option value="creator">自媒体默认（发布排期清单 + 7天数据趋势）</option>
                    <option value="tasks-only">单张待办摘要卡</option>
                    <option value="none">暂不生成首页摘要卡</option>
                  </select>
                </label>

                <label className="cz-plugin-form-field">
                  <span>图标</span>
                  <select value={icon} onChange={(e) => setIcon(e.target.value)}>
                    {ICON_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="cz-plugin-form-field">
                  <span>主题强调色</span>
                  <select
                    value={accentToken}
                    onChange={(e) => setAccentToken(e.target.value as AccentToken)}
                  >
                    {ACCENT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="cz-plugin-form-field is-full">
                  <span>一句话简介</span>
                  <input
                    type="text"
                    placeholder="说明该板块的用途与联动内容"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </label>

                <label className="cz-plugin-form-field">
                  <span>知识库默认标签（逗号分隔）</span>
                  <input
                    type="text"
                    placeholder="自媒体, 选题"
                    value={kbTags}
                    onChange={(e) => setKbTags(e.target.value)}
                  />
                </label>

                <label className="cz-plugin-form-field">
                  <span>服务离线提示（可选）</span>
                  <input
                    type="text"
                    placeholder="例如：请先在终端启动本地服务"
                    value={offlineHint}
                    onChange={(e) => setOfflineHint(e.target.value)}
                  />
                </label>

                <label className="cz-plugin-form-check is-full">
                  <input
                    type="checkbox"
                    checked={useProxy}
                    onChange={(e) => setUseProxy(e.target.checked)}
                  />
                  <span>通过工作台后端代理转发页面（方便手机/局域网访问本机服务，且绕过 X-Frame-Options 限制）</span>
                </label>
              </div>

              <div className="cz-plugin-form-footer">
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={onCloseForm}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="cz-btn cz-btn-compact is-primary"
                  disabled={submitting}
                >
                  {submitting ? <Loader2 size={13} className="cz-spin" /> : <Plug size={13} />}
                  <span>{submitting ? '正在接入…' : '保存并开启板块'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {children}
    </>
  );
};
