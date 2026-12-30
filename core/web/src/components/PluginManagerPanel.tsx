import React, { useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Plug,
  Plus,
  Sparkles,
  Trash2
} from 'lucide-react';
import type { AccentToken } from '../../../schema/ids.js';
import type {
  PluginHealthResult,
  PluginNavSlot,
  ResolvedPlugin
} from '../../../schema/plugin.js';
import {
  buildPluginIngestCurlExample,
  checkPluginHealthApi,
  deletePluginApi,
  registerPluginApi,
  rotatePluginTokenApi,
  updatePluginApi,
  type PluginCardRegistrationInput
} from '../hooks/usePluginApi.js';
import { PackMark } from './PackMark.js';
import '../styles/plugins.css';

export interface PluginManagerPanelProps {
  plugins: ResolvedPlugin[];
  onRefreshWorkbench: () => Promise<void> | void;
  onOpenPluginWorkspace?: (pluginId: string) => void;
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

function navSlotLabel(slot: PluginNavSlot): string {
  if (slot === 'primary') return '一级导航工作舱';
  if (slot === 'pack') return '我的板块分舱';
  return '仅首页卡片';
}

export const PluginManagerPanel: React.FC<PluginManagerPanelProps> = ({
  plugins,
  onRefreshWorkbench,
  onOpenPluginWorkspace
}) => {
  const [formOpen, setFormOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Registration form fields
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

  // Newly revealed one-time token banner
  const [revealedToken, setRevealedToken] = useState<{
    plugin: ResolvedPlugin;
    token: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Per-plugin UI states
  const [expandedIngestId, setExpandedIngestId] = useState<string | null>(null);
  const [healthMap, setHealthMap] = useState<Record<string, PluginHealthResult>>({});
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      setErrorMsg('复制失败，请手动选中复制');
    }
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
    setErrorMsg(null);
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);

    const cleanId = pluginId.trim().toLowerCase();
    const cleanName = name.trim();
    const cleanUrl = url.trim();
    if (!cleanId || !cleanName || !cleanUrl) {
      setErrorMsg('请填写插件 ID、显示名称和外部服务地址。');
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
        description: description.trim() || `${cleanName}外部工作台插件`,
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

      setRevealedToken({ plugin: res.plugin, token: res.ingestToken });
      setExpandedIngestId(res.plugin.id);
      setFormOpen(false);
      setNoticeMsg(`已接入插件「${res.plugin.manifest.name}」，可直接使用下方专属 Token 推送数据。`);
      await onRefreshWorkbench();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '注册插件失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleEnabled = async (plugin: ResolvedPlugin) => {
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    try {
      await updatePluginApi(plugin.id, { enabled: !plugin.enabled });
      await onRefreshWorkbench();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '切换插件状态失败');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleChangeNavSlot = async (plugin: ResolvedPlugin, nextNav: PluginNavSlot) => {
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    try {
      await updatePluginApi(plugin.id, { nav: nextNav });
      setNoticeMsg(`已将「${plugin.manifest.name}」调整为${navSlotLabel(nextNav)}`);
      await onRefreshWorkbench();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '切换槽位失败');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleToggleProxy = async (plugin: ResolvedPlugin) => {
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    const nextUseProxy = !Boolean(plugin.effectiveWorkspace?.useProxy);
    try {
      await updatePluginApi(plugin.id, { useProxy: nextUseProxy });
      setNoticeMsg(
        nextUseProxy
          ? `已为「${plugin.manifest.name}」开启后端同源代理通道`
          : `已为「${plugin.manifest.name}」切回直连外部地址`
      );
      await onRefreshWorkbench();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新代理配置失败');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleRotateToken = async (plugin: ResolvedPlugin) => {
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    try {
      const res = await rotatePluginTokenApi(plugin.id);
      setRevealedToken({ plugin: res.plugin, token: res.ingestToken });
      setExpandedIngestId(plugin.id);
      await onRefreshWorkbench();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成 Token 失败');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleCheckHealth = async (plugin: ResolvedPlugin) => {
    setCheckingId(plugin.id);
    setErrorMsg(null);
    try {
      const res = await checkPluginHealthApi(plugin.id);
      setHealthMap((prev) => ({ ...prev, [plugin.id]: res }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '连接探测失败');
    } finally {
      setCheckingId(null);
    }
  };

  const handleDelete = async (plugin: ResolvedPlugin) => {
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    try {
      await deletePluginApi(plugin.id);
      setConfirmDeleteId(null);
      if (revealedToken?.plugin.id === plugin.id) {
        setRevealedToken(null);
      }
      setNoticeMsg(`已移除外部插件「${plugin.manifest.name}」`);
      await onRefreshWorkbench();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '移除插件失败');
    } finally {
      setBusyPluginId(null);
    }
  };

  return (
    <div className="cz-plugin-manager">
      <div className="cz-plugin-manager-bar">
        <p>
          支持将本地独立服务、远程 Web 应用或 <code>plugins/installed/</code> 静态包挂载到工作台槽位，并通过专属 Token 推送首页摘要卡与知识库文档。
        </p>
        <button
          type="button"
          className="cz-btn cz-btn-compact is-primary"
          onClick={() => {
            setFormOpen((v) => !v);
            setErrorMsg(null);
          }}
        >
          <Plus size={14} aria-hidden="true" />
          <span>{formOpen ? '收起表单' : '接入外部系统'}</span>
        </button>
      </div>

      {errorMsg && (
        <div className="cz-pack-upload-note is-error" role="alert">
          {errorMsg}
        </div>
      )}

      {noticeMsg && (
        <div className="cz-pack-upload-note" role="status">
          {noticeMsg}
        </div>
      )}

      {revealedToken && (
        <div className="cz-plugin-token-banner" role="status">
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
              onClick={() => setRevealedToken(null)}
            >
              我已保存
            </button>
          </div>
        </div>
      )}

      {formOpen && (
        <form className="cz-plugin-form" onSubmit={(e) => void handleRegisterSubmit(e)}>
          <div className="cz-plugin-form-head">
            <h3>接入外部系统插件</h3>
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
              <span>插件 ID（小写字母/数字/短横线）</span>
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
                placeholder="说明该外部系统的用途与联动内容"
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
              onClick={() => setFormOpen(false)}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-btn cz-btn-compact is-primary"
              disabled={submitting}
            >
              {submitting ? <Loader2 size={13} className="cz-spin" /> : <Plug size={13} />}
              <span>{submitting ? '正在接入…' : '保存并启用插件'}</span>
            </button>
          </div>
        </form>
      )}

      {plugins.length === 0 ? (
        <div className="cz-empty-state">
          当前还没有接入外部插件。点击上方「接入外部系统」挂载你的本地服务，或把插件目录放入{' '}
          <code>plugins/installed/&lt;id&gt;/</code>。
        </div>
      ) : (
        plugins.map((plugin) => {
          const isBusy = busyPluginId === plugin.id;
          const health = healthMap[plugin.id];
          const isIngestOpen = expandedIngestId === plugin.id;
          const isRemote = plugin.effectiveWorkspace?.kind === 'remote-url';

          return (
            <section
              key={plugin.id}
              className={`cz-pack-manager-item${plugin.enabled ? ' is-enabled' : ''}`}
              style={
                {
                  '--cz-card-accent': `var(--cz-pack-${plugin.manifest.accentToken})`
                } as React.CSSProperties
              }
            >
              <div className="cz-pack-manager-row">
                <div className="cz-pack-manager-info">
                  <div className="bento-card-pack-tag">
                    <span className="bento-card-icon-badge" aria-hidden="true">
                      <PackMark
                        id={plugin.id}
                        icon={plugin.manifest.icon}
                        iconAsset={plugin.manifest.iconAsset}
                        name={plugin.manifest.name}
                        description={plugin.manifest.description}
                      />
                    </span>
                    <span className="bento-card-pack-name">{plugin.manifest.name}</span>
                    <span className="cz-badge">
                      {plugin.effectiveWorkspace?.kind === 'local-bundle'
                        ? '本地扩展包'
                        : isRemote
                          ? '外部服务'
                          : '卡片插件'}
                    </span>
                    <span className="cz-badge">{navSlotLabel(plugin.effectiveNav)}</span>
                  </div>
                  <div className="cz-muted-text">{plugin.manifest.description}</div>
                  <div className="cz-plugin-meta-pills">
                    {plugin.externalUrl && (
                      <code className="cz-plugin-offline-url">{plugin.externalUrl}</code>
                    )}
                    {plugin.cardCount > 0 && (
                      <span className="cz-badge">首页卡片 {plugin.cardCount} 张</span>
                    )}
                    {plugin.lastIngestAt && (
                      <span className="cz-badge">
                        已同步 · 卡片 {plugin.lastIngestStats?.cardsUpdated ?? 0} / 知识库 +
                        {(plugin.lastIngestStats?.kbAdded ?? 0) +
                          (plugin.lastIngestStats?.kbUpdated ?? 0)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="cz-pack-manager-actions">
                  {plugin.enabled && onOpenPluginWorkspace && plugin.workspaceSrc && (
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={() => onOpenPluginWorkspace(plugin.id)}
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                      <span>进入</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className={`cz-btn${plugin.enabled ? ' is-primary' : ''}`}
                    disabled={isBusy}
                    onClick={() => void handleToggleEnabled(plugin)}
                  >
                    {plugin.enabled ? '已启用' : '已停用'}
                  </button>
                </div>
              </div>

              <div className="cz-plugin-slot-select">
                <div className="cz-control-group">
                  <label>
                    <span className="cz-sr-only">{plugin.manifest.name}挂载槽位</span>
                    <select
                      aria-label={`${plugin.manifest.name}挂载槽位`}
                      className="cz-select cz-select-compact"
                      disabled={isBusy}
                      value={plugin.effectiveNav}
                      onChange={(e) =>
                        void handleChangeNavSlot(plugin, e.target.value as PluginNavSlot)
                      }
                    >
                      <option value="primary">一级导航工作舱</option>
                      <option value="pack">我的板块分舱</option>
                      <option value="hidden">仅首页卡片</option>
                    </select>
                  </label>

                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    disabled={checkingId === plugin.id}
                    onClick={() => void handleCheckHealth(plugin)}
                  >
                    {checkingId === plugin.id ? (
                      <Loader2 size={13} className="cz-spin" />
                    ) : (
                      <Activity size={13} />
                    )}
                    <span>探测连接</span>
                  </button>

                  <button
                    type="button"
                    className={`cz-btn cz-btn-compact${isIngestOpen ? ' is-active' : ''}`}
                    onClick={() =>
                      setExpandedIngestId(isIngestOpen ? null : plugin.id)
                    }
                  >
                    <KeyRound size={13} />
                    <span>数据推送与 Token</span>
                  </button>
                </div>

                {plugin.editable && (
                  <div className="cz-control-group">
                    {confirmDeleteId === plugin.id ? (
                      <>
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact is-danger"
                          disabled={isBusy}
                          onClick={() => void handleDelete(plugin)}
                        >
                          确认移除
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact"
                        aria-label={`移除插件 ${plugin.manifest.name}`}
                        onClick={() => setConfirmDeleteId(plugin.id)}
                      >
                        <Trash2 size={13} />
                        <span>移除</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {health && (
                <div
                  className={`cz-pack-upload-note${health.online ? '' : ' is-error'}`}
                  role="status"
                >
                  {health.message}
                </div>
              )}

              {isIngestOpen && (
                <div className="cz-plugin-ingest-box">
                  <div className="cz-plugin-ingest-meta">
                    <span>
                      推送接口：<code>POST {plugin.ingestEndpoint}</code>
                    </span>
                    <span>
                      当前 Token：
                      <code>
                        {plugin.hasIngestToken
                          ? plugin.ingestTokenPreview || '已配置'
                          : '尚未生成'}
                      </code>
                    </span>
                  </div>

                  <div className="cz-control-group">
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      disabled={isBusy}
                      onClick={() => void handleRotateToken(plugin)}
                    >
                      <KeyRound size={13} />
                      <span>{plugin.hasIngestToken ? '轮换 Token' : '生成 Token'}</span>
                    </button>

                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={() =>
                        void copyText(
                          `curl:${plugin.id}`,
                          buildPluginIngestCurlExample(plugin)
                        )
                      }
                    >
                      {copiedKey === `curl:${plugin.id}` ? (
                        <Check size={13} />
                      ) : (
                        <Copy size={13} />
                      )}
                      <span>
                        {copiedKey === `curl:${plugin.id}` ? '已复制' : '复制推送示例'}
                      </span>
                    </button>

                    {isRemote && (
                      <button
                        type="button"
                        className={`cz-btn cz-btn-compact${
                          plugin.effectiveWorkspace?.useProxy ? ' is-active' : ''
                        }`}
                        disabled={isBusy}
                        onClick={() => void handleToggleProxy(plugin)}
                      >
                        {plugin.effectiveWorkspace?.useProxy
                          ? '代理通道：已开启'
                          : '代理通道：直连'}
                      </button>
                    )}
                  </div>

                  <pre className="cz-plugin-ingest-pre">
                    {buildPluginIngestCurlExample(plugin)}
                  </pre>
                </div>
              )}
            </section>
          );
        })
      )}
    </div>
  );
};
