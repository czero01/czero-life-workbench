import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Crown,
  Download,
  ExternalLink,
  Gift,
  KeyRound,
  Loader2,
  Lock,
  PanelLeft,
  Puzzle,
  RefreshCw,
  Search,
  SearchX,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Trash2,
  X,
  Zap
} from 'lucide-react';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  evaluateMemberEntitlementFromStatus,
  formatRemainingMembershipLabel,
  memberAccessTierLabel
} from '../../../member/entitlement.js';
import type { MemberAccountStatusSnapshot } from '../../../member/types.js';
import type { CardSize, Layout } from '../../../schema/layout.js';
import { PACK_ICON_MAX_BYTES } from '../../../schema/pack-icons.js';
import {
  hasDedicatedPluginWorkspace,
  isLocalLedgerPlugin,
  isLocalVaultPlugin,
  isMemberPluginId,
  resolvePluginAccessTier,
  type PluginAccessTier,
  type PluginHealthResult,
  type PluginLoadIssue,
  type PluginNavSlot,
  type ResolvedPlugin,
  packManifestToPluginManifest,
  supportsPluginIngest
} from '../../../schema/plugin.js';
import type { CrossPackConstraints } from '../../../schema/profile.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import type {
  CatalogMemberPluginStatus,
  UpdaterStatusSnapshot
} from '../../../updater/types.js';
import {
  buildPluginIngestCurlExample,
  checkPluginHealthApi,
  deletePluginApi,
  revokePluginTokenApi,
  rotatePluginTokenApi,
  updatePluginApi
} from '../hooks/usePluginApi.js';
import {
  installOfficialCatalogPluginApi,
  triggerUpdaterCheck
} from '../hooks/useUpdaterApi.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import type { LayoutPatchPayload } from '../hooks/useWorkbench.js';
import { HomeCardChoices, homeSummary } from './HomeCardChoices.js';
import { packPlacements, setHomeChoice } from './homePlacements.js';
import '../styles/pack-manager.css';
import '../styles/member.css';
import { OfficialPluginCatalogSection } from './OfficialPluginCatalogSection.js';
import { PackMark } from './PackMark.js';
import { PluginManagerPanel, navSlotLabel, usePluginCreationPrompt } from './PluginManagerPanel.js';
import { ISSUE_LABELS, type RepairAction } from '../../../prompts/plugin-repair.js';
import { PluginRepairButton } from './PluginRepair.js';
import { SheetHandle } from './SheetHandle.js';

export interface PackManagerDrawerProps {
  open: boolean;
  targetId?: string;
  layout: Layout;
  packs: ResolvedPack[];
  plugins?: ResolvedPlugin[];
  pluginIssues?: PluginLoadIssue[];
  workbenchVersion?: string;
  isCleanStart?: boolean;
  profileConstraints?: Partial<CrossPackConstraints>;
  onClose: () => void;
  onUpdateLayout: (patch: LayoutPatchPayload) => Promise<void>;
  onRefreshWorkbench?: () => Promise<void> | void;
  onOpenPluginWorkspace?: (pluginId: string) => void;
  onPackIconUploaded?: () => Promise<void> | void;
  updaterStatus?: UpdaterStatusSnapshot | null;
  canMutateUpdater?: boolean;
  onUpdaterStatusChange?: (next: UpdaterStatusSnapshot, canMutate?: boolean) => void;
  memberStatus?: MemberAccountStatusSnapshot | null;
  canMutateMember?: boolean;
  onOpenMemberAccess?: (opts: {
    mode: 'login' | 'upgrade' | 'account';
    targetPlugin?: { id: string; name: string; accessTier: PluginAccessTier };
  }) => void;
  pendingAutoInstallPluginId?: string | null;
  onAutoInstallHandled?: () => void;
}

interface UnifiedBoardEntry {
  id: string;
  plugin: ResolvedPlugin;
  pack: ResolvedPack | null;
  isEnabled: boolean;
  backedByPluginApi: boolean;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('无法读取图标文件内容'));
        return;
      }
      resolve(reader.result);
    };
    reader.onerror = () => reject(new Error('读取图标文件失败'));
    reader.readAsDataURL(file);
  });
}

function synthesizePluginFromPack(
  pack: ResolvedPack,
  enabled: boolean
): ResolvedPlugin {
  const manifest = packManifestToPluginManifest(pack.manifest);
  const isCustom = pack.manifest.category === 'custom';
  return {
    id: pack.manifest.id,
    source: isCustom ? 'registered' : pack.source === 'installed' ? 'installed' : 'official',
    category: pack.manifest.category,
    enabled,
    manifest,
    effectiveNav: 'pack',
    effectiveNavLabel: pack.customTitle || pack.manifest.name,
    effectiveWorkspace: {
      kind: 'molds',
      useProxy: false,
      allowPopups: true,
      allowForms: true,
      allowDownloads: true
    },
    workspaceSrc: null,
    externalUrl: null,
    ingestEndpoint: `/api/plugins/${encodeURIComponent(pack.manifest.id)}/ingest`,
    healthEndpoint: `/api/plugins/${encodeURIComponent(pack.manifest.id)}/health`,
    hasIngestToken: false,
    cardCount: pack.cards.length,
    editable: isCustom
  };
}

function resolvePluginBadgeLabel(plugin: ResolvedPlugin): string {
  if (isMemberPluginId(plugin.id) || plugin.category === 'member' || plugin.manifest.category === 'member') {
    return '会员插件';
  }
  const wsKind = plugin.effectiveWorkspace?.kind;
  if (wsKind === 'builtin') return '核心插件';
  if (wsKind === 'local-bundle') return '本地扩展包';
  if (wsKind === 'remote-url') return '外部服务';
  if (plugin.category === 'core' || plugin.manifest.category === 'core') return '核心插件';
  if (plugin.source === 'official') return '官方插件';
  if (plugin.editable) return '自建插件';
  return '扩展插件';
}

type PluginCategoryGroup = 'core' | 'member' | 'custom';

function classifyPluginGroup(plugin: ResolvedPlugin): PluginCategoryGroup {
  if (
    isMemberPluginId(plugin.id) ||
    plugin.category === 'member' ||
    plugin.manifest.category === 'member'
  ) {
    return 'member';
  }
  if (
    plugin.effectiveWorkspace?.kind === 'builtin' ||
    plugin.category === 'core' ||
    plugin.manifest.category === 'core' ||
    plugin.source === 'official'
  ) {
    return 'core';
  }
  return 'custom';
}

export const PackManagerDrawer: React.FC<PackManagerDrawerProps> = ({
  open,
  targetId,
  layout,
  packs,
  plugins = [],
  pluginIssues = [],
  workbenchVersion,
  isCleanStart = false,
  profileConstraints,
  onClose,
  onUpdateLayout,
  onRefreshWorkbench,
  onOpenPluginWorkspace,
  onPackIconUploaded,
  updaterStatus = null,
  canMutateUpdater = false,
  onUpdaterStatusChange,
  memberStatus = null,
  canMutateMember = true,
  onOpenMemberAccess,
  pendingAutoInstallPluginId = null,
  onAutoInstallHandled
}) => {
  const [formOpen, setFormOpen] = useState(false);
  const creationPrompt = usePluginCreationPrompt();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [expandedId, setExpandedId] = useState<string | null>();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [categoryTab, setCategoryTab] = useState<'all' | 'core' | 'member' | 'custom'>('all');
  const [installingMemberId, setInstallingMemberId] = useState<string | null>(null);
  const [syncingCatalog, setSyncingCatalog] = useState(false);

  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ message: string; plugin?: ResolvedPlugin; action?: RepairAction }>();
  const errorMsg = failure?.message;
  const setErrorMsg = (message: string | null, plugin?: ResolvedPlugin, action?: RepairAction) =>
    setFailure(message ? { message, plugin, action } : undefined);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [revealedToken, setRevealedToken] = useState<{
    plugin: ResolvedPlugin;
    token: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [expandedIngestId, setExpandedIngestId] = useState<string | null>(null);
  const [healthMap, setHealthMap] = useState<Record<string, PluginHealthResult>>({});
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmRevokeTokenId, setConfirmRevokeTokenId] = useState<string | null>(null);

  const [uploadingPackId, setUploadingPackId] = useState<string | null>(null);
  const [uploadedAssets, setUploadedAssets] = useState<
    Record<string, { iconAsset: string; version: number }>
  >({});
  const [uploadNotice, setUploadNotice] = useState<{
    packId: string;
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useLayoutEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    setFormOpen(false);
    setExpandedId(targetId);
    setSearchQuery('');
    setStatusFilter('all');
    setCategoryTab('all');
    setExpandedIngestId(null);
    setRevealedToken(null);
    setUploadNotice(null);
    setErrorMsg(null);
    setNoticeMsg(null);
    setConfirmDeleteId(null);
    setConfirmRevokeTokenId(null);
    return () => dialog.close?.();
  }, [open, targetId]);

  useEffect(() => {
    if (open) titleRef.current?.focus({ preventScroll: true });
  }, [open, formOpen]);

  useEffect(() => {
    if (!open || formOpen) return;
    const id = expandedId === undefined ? targetId : expandedId;
    if (id) document.getElementById(`pack-settings-${id}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, expandedId, targetId, formOpen]);

  useEffect(() => {
    if (!noticeMsg) return;
    const timer = window.setTimeout(() => setNoticeMsg(null), 3200);
    return () => window.clearTimeout(timer);
  }, [noticeMsg]);

  const enabledPackSet = useMemo(() => new Set(layout.enabledPacks), [layout.enabledPacks]);

  const unifiedEntries = useMemo<UnifiedBoardEntry[]>(() => {
    const packsById = new Map(packs.map((p) => [p.manifest.id, p]));
    const seenIds = new Set<string>();
    const entries: UnifiedBoardEntry[] = [];

    // 1. Canonical plugins list (in live runtime includes core-focus, core-inbox, Agent plugins, and external plugins)
    for (const plugin of plugins) {
      seenIds.add(plugin.id);
      const pack = packsById.get(plugin.id) ?? null;
      const isBuiltin = plugin.effectiveWorkspace?.kind === 'builtin';
      const isEnabled = isBuiltin
        ? plugin.enabled
        : pack && plugin.cardCount > 0
          ? enabledPackSet.has(plugin.id) && plugin.enabled
          : plugin.enabled;
      entries.push({
        id: plugin.id,
        plugin,
        pack,
        isEnabled,
        backedByPluginApi: true
      });
    }

    // 2. Fallback synthesis if unit tests pass mock `packs` without corresponding `plugins` entries
    for (const pack of packs) {
      if (seenIds.has(pack.manifest.id)) continue;
      seenIds.add(pack.manifest.id);
      const isEnabled = enabledPackSet.has(pack.manifest.id);
      entries.push({
        id: pack.manifest.id,
        plugin: synthesizePluginFromPack(pack, isEnabled),
        pack,
        isEnabled,
        backedByPluginApi: false
      });
    }

    // Keep core boards first in natural navOrder when mixed with synthesized packs
    return entries.sort((a, b) => {
      const aCore =
        (a.plugin.category === 'core' || a.plugin.manifest.category === 'core') ? 0 : 1;
      const bCore =
        (b.plugin.category === 'core' || b.plugin.manifest.category === 'core') ? 0 : 1;
      if (aCore !== bCore) return aCore - bCore;
      const orderDiff =
        (a.plugin.manifest.slots.navOrder ?? 100) -
        (b.plugin.manifest.slots.navOrder ?? 100);
      if (orderDiff !== 0) return orderDiff;
      return 0;
    });
  }, [packs, plugins, enabledPackSet]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleEntries = useMemo(() => {
    return unifiedEntries.filter((entry) => {
      if (statusFilter === 'enabled' && !entry.isEnabled) return false;
      if (statusFilter === 'disabled' && entry.isEnabled) return false;
      if (!normalizedQuery) return true;
      const title = (entry.pack?.customTitle || entry.plugin.manifest.name).toLowerCase();
      const desc = entry.plugin.manifest.description.toLowerCase();
      const id = entry.id.toLowerCase();
      const badge = resolvePluginBadgeLabel(entry.plugin).toLowerCase();
      const cardTitles = (entry.pack?.cards ?? []).map((c) => c.title.toLowerCase());
      return (
        title.includes(normalizedQuery) ||
        desc.includes(normalizedQuery) ||
        id.includes(normalizedQuery) ||
        badge.includes(normalizedQuery) ||
        cardTitles.some((t) => t.includes(normalizedQuery))
      );
    });
  }, [unifiedEntries, statusFilter, normalizedQuery]);

  const memberCatalog = useMemo<CatalogMemberPluginStatus[]>(
    () => updaterStatus?.memberCatalogPlugins ?? [],
    [updaterStatus?.memberCatalogPlugins]
  );

  const memberCatalogById = useMemo(
    () => new Map(memberCatalog.map((item) => [item.id, item])),
    [memberCatalog]
  );

  const availableMemberPlugins = useMemo(() => {
    const installedIds = new Set(unifiedEntries.map((e) => e.id));
    return memberCatalog.filter((item) => !installedIds.has(item.id));
  }, [memberCatalog, unifiedEntries]);

  const remoteOnlyMemberPlugins = useMemo(() => {
    return availableMemberPlugins.filter((item) => {
      if (statusFilter === 'enabled') return false;
      if (!normalizedQuery) return true;
      return (
        item.name.toLowerCase().includes(normalizedQuery) ||
        item.description.toLowerCase().includes(normalizedQuery) ||
        item.id.toLowerCase().includes(normalizedQuery) ||
        '会员插件'.includes(normalizedQuery)
      );
    });
  }, [availableMemberPlugins, statusFilter, normalizedQuery]);

  const groupedVisibleEntries = useMemo(() => {
    const core: UnifiedBoardEntry[] = [];
    const member: UnifiedBoardEntry[] = [];
    const custom: UnifiedBoardEntry[] = [];
    for (const entry of visibleEntries) {
      const group = classifyPluginGroup(entry.plugin);
      if (group === 'core') core.push(entry);
      else if (group === 'member') member.push(entry);
      else custom.push(entry);
    }
    return { core, member, custom };
  }, [visibleEntries]);

  // Category totals stay stable while the user types or changes the status filter.
  const counts = useMemo(() => {
    const remoteCount = availableMemberPlugins.length;
    const totals = { all: unifiedEntries.length + remoteCount, core: 0, member: remoteCount, custom: 0 };
    const enabled = { all: 0, core: 0, member: 0, custom: 0 };
    for (const entry of unifiedEntries) {
      const group = classifyPluginGroup(entry.plugin);
      totals[group]++;
      if (entry.isEnabled) {
        enabled[group]++;
        enabled.all++;
      }
    }
    return { totals, enabled };
  }, [unifiedEntries, availableMemberPlugins]);

  const executeMemberPluginInstall = async (
    item: Pick<CatalogMemberPluginStatus, 'id' | 'name' | 'accessTier'>
  ) => {
    if (!canMutateUpdater || installingMemberId !== null) return;
    setInstallingMemberId(item.id);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const outcome = await installOfficialCatalogPluginApi(item.id, true);
      onUpdaterStatusChange?.(outcome.status, canMutateUpdater);
      setNoticeMsg(
        outcome.action === 'updated'
          ? `会员插件「${item.name}」已无损更新至 v${outcome.version}`
          : `会员插件「${item.name}」v${outcome.version} 已下载安装并开启`
      );
      await onRefreshWorkbench?.();
      setExpandedId(item.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `安装会员插件「${item.name}」失败`);
    } finally {
      setInstallingMemberId(null);
    }
  };

  const handleActivateRemoteMemberPlugin = async (item: CatalogMemberPluginStatus) => {
    if (!item.compatibleWithWorkbench) {
      setErrorMsg(item.incompatibilityReason || '当前工作台版本过低，请先更新主程序');
      return;
    }
    const entitlement = evaluateMemberEntitlementFromStatus(
      item.id,
      item.accessTier,
      memberStatus ?? { authenticated: false, user: null }
    );
    if (!entitlement.allowed) {
      onOpenMemberAccess?.({
        mode: entitlement.reasonCode === 'LOGIN_REQUIRED' ? 'login' : 'upgrade',
        targetPlugin: {
          id: item.id,
          name: item.name,
          accessTier: item.accessTier
        }
      });
      return;
    }
    await executeMemberPluginInstall(item);
  };

  const handleRefreshMemberCatalog = async () => {
    if (syncingCatalog) return;
    setSyncingCatalog(true);
    setErrorMsg(null);
    try {
      const res = await triggerUpdaterCheck();
      onUpdaterStatusChange?.(res.status, res.canMutate);
      setNoticeMsg('已同步最新会员与官方插件目录');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '拉取云端插件目录失败');
    } finally {
      setSyncingCatalog(false);
    }
  };

  useEffect(() => {
    if (!open || !pendingAutoInstallPluginId) return;
    const item = memberCatalogById.get(pendingAutoInstallPluginId);
    onAutoInstallHandled?.();
    if (!item) return;
    const ent = evaluateMemberEntitlementFromStatus(
      item.id,
      item.accessTier,
      memberStatus ?? { authenticated: false, user: null }
    );
    if (ent.allowed) {
      void executeMemberPluginInstall(item);
    }
  }, [open, pendingAutoInstallPluginId, memberCatalogById, memberStatus]);

  if (!open) return null;

  const { totals, enabled } = counts;
  const compactList = totals.all > 4;
  const currentId = expandedId === undefined
    ? targetId ?? (compactList ? undefined : unifiedEntries.find(entry => entry.isEnabled)?.id ?? unifiedEntries[0]?.id)
    : expandedId;
  const categoryCount = totals[categoryTab];
  const categoryEnabled = enabled[categoryTab];
  const showSearchToolbar = !formOpen && categoryCount > 0 &&
    (compactList || searchQuery !== '' || statusFilter !== 'all');
  const showCategoryTabs = !formOpen && (totals.member > 0 || updaterStatus !== null || totals.custom > 0);
  const visibleCount = (categoryTab === 'all' ? visibleEntries : groupedVisibleEntries[categoryTab]).length
    + (categoryTab === 'member' || categoryTab === 'all' ? remoteOnlyMemberPlugins.length : 0);
  const noMatches = categoryCount > 0 && visibleCount === 0;
  const memberUser = memberStatus?.authenticated ? memberStatus.user : null;

  const selectCategory = (category: typeof categoryTab) => {
    setCategoryTab(category);
    setSearchQuery('');
    setStatusFilter('all');
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  };

  const copyText = async (key: string, text: string) => {
    if (await copyTextToClipboard(text)) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } else {
      setErrorMsg('复制失败，请手动选中复制');
    }
  };

  const handleToggleEntry = async (entry: UnifiedBoardEntry) => {
    const { plugin, pack, isEnabled, backedByPluginApi } = entry;
    if (busyPluginId !== null) return;
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    setNoticeMsg(null);
    const nextEnabled = !isEnabled;
    const profilePatch = nextEnabled && plugin.id === 'pack-pet'
      ? { crossPackConstraints: { ...profileConstraints, hasPets: true } }
      : undefined;

    try {
      if (!backedByPluginApi || (pack && plugin.effectiveWorkspace?.kind === 'molds' && !onRefreshWorkbench)) {
        await onUpdateLayout({
          enabledPacks: isEnabled
            ? layout.enabledPacks.filter((id) => id !== plugin.id)
            : [...layout.enabledPacks, plugin.id],
          ...(nextEnabled && isCleanStart ? { seedMode: 'empty' as const } : {}),
          ...(profilePatch ? { profilePatch } : {})
        });
      } else {
        await updatePluginApi(plugin.id, { enabled: nextEnabled });
        if (profilePatch) await onUpdateLayout({ profilePatch });
        await onRefreshWorkbench?.();
      }
      if (nextEnabled) setExpandedId(plugin.id);
      else if (currentId === plugin.id) setExpandedId(null);
      setConfirmDeleteId(null);
      setConfirmRevokeTokenId(null);
      setExpandedIngestId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '切换插件状态失败', plugin, '切换插件状态');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleChangeNavSlot = async (plugin: ResolvedPlugin, nextNav: PluginNavSlot) => {
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    try {
      await updatePluginApi(plugin.id, { nav: nextNav });
      await onRefreshWorkbench?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新导航位置失败', plugin, '更新导航位置');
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
      await onRefreshWorkbench?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新代理配置失败', plugin, '更新代理配置');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleToggleAutoStart = async (plugin: ResolvedPlugin) => {
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    const nextAutoStart = plugin.effectiveWorkspace?.autoStart === false;
    try {
      await updatePluginApi(plugin.id, { autoStart: nextAutoStart });
      setNoticeMsg(
        nextAutoStart
          ? `已为「${plugin.manifest.name}」开启进入时自动唤起（端口空闲时自动启动）`
          : `已为「${plugin.manifest.name}」关闭进入时自动唤起`
      );
      await onRefreshWorkbench?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : '更新自动唤起配置失败',
        plugin,
        '更新自动唤起配置'
      );
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleRotateToken = async (plugin: ResolvedPlugin) => {
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    setNoticeMsg(null);
    setConfirmRevokeTokenId(null);
    try {
      const res = await rotatePluginTokenApi(plugin.id);
      setRevealedToken({ plugin: res.plugin, token: res.ingestToken });
      setExpandedIngestId(plugin.id);
      await onRefreshWorkbench?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成 Token 失败', plugin, '生成 Token');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleRevokeToken = async (plugin: ResolvedPlugin) => {
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await revokePluginTokenApi(plugin.id);
      setConfirmRevokeTokenId(null);
      if (revealedToken?.plugin.id === plugin.id) {
        setRevealedToken(null);
      }
      setNoticeMsg(`已关闭「${plugin.manifest.name}」的推送 Token，原 Token 已失效。`);
      await onRefreshWorkbench?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '关闭 Token 失败', plugin, '关闭 Token');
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
      setHealthMap(prev => ({ ...prev, [plugin.id]: {
        pluginId: plugin.id, online: false, ok: false, kind: plugin.effectiveWorkspace?.kind ?? 'molds',
        checkedAt: new Date().toISOString(), latencyMs: 0, message: '连接探测失败，请检查工作台服务。'
      } }));
    } finally {
      setCheckingId(null);
    }
  };

  const handleDelete = async (plugin: ResolvedPlugin) => {
    setBusyPluginId(plugin.id);
    setErrorMsg(null);
    try {
      await deletePluginApi(plugin.id, plugin.source);
      if (expandedIngestId === plugin.id) setExpandedIngestId(null);
      setConfirmDeleteId(null);
      setConfirmRevokeTokenId(null);
      if (revealedToken?.plugin.id === plugin.id) {
        setRevealedToken(null);
      }
      setNoticeMsg(`已删除插件「${plugin.manifest.name}」，本地卡片数据已保留。`);
      await onRefreshWorkbench?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '删除插件失败', plugin, '删除插件');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleUploadCustomIcon = async (packId: string, file: File) => {
    setUploadNotice(null);

    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!['webp', 'png', 'jpg', 'jpeg'].includes(ext)) {
      setUploadNotice({
        packId,
        kind: 'error',
        text: '仅支持 .webp、.png 或 .jpg 格式图标（不支持 SVG）'
      });
      return;
    }
    if (file.size > PACK_ICON_MAX_BYTES) {
      setUploadNotice({
        packId,
        kind: 'error',
        text: '图标文件不能超过 2 MB'
      });
      return;
    }

    setUploadingPackId(packId);
    try {
      const contentBase64 = await readFileAsBase64(file);
      const res = await fetch(`/api/pack-icons/${encodeURIComponent(packId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: `${packId}.${ext === 'jpeg' ? 'jpg' : ext}`,
          contentBase64,
          updateManifest: true
        })
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        iconAsset?: string;
        error?: { message?: string };
      };

      if (!res.ok || !data.ok || !data.iconAsset) {
        throw new Error(data.error?.message || `上传图标失败 (${res.status})`);
      }

      setUploadedAssets((prev) => ({
        ...prev,
        [packId]: { iconAsset: data.iconAsset!, version: Date.now() }
      }));
      setUploadNotice({
        packId,
        kind: 'ok',
        text: '自定义图标已更新并应用到看板'
      });
      await onPackIconUploaded?.();
      await onRefreshWorkbench?.();
    } catch (err) {
      setUploadNotice({
        packId,
        kind: 'error',
        text: err instanceof Error ? err.message : '上传图标失败'
      });
    } finally {
      setUploadingPackId(null);
      const inputEl = fileInputRefs.current[packId];
      if (inputEl) inputEl.value = '';
    }
  };

  const handleCardUpdate = async (pack: ResolvedPack, cardId: string, choice: CardSize | 'hidden') => {
    if (busyPluginId) return;
    setBusyPluginId(pack.manifest.id);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await onUpdateLayout({ bentoCards: setHomeChoice(layout.bentoCards, pack, cardId, choice) });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '首页布局保存失败，请重试',
        unifiedEntries.find(entry => entry.id === pack.manifest.id)?.plugin, '保存首页布局');
    } finally {
      setBusyPluginId(null);
    }
  };

  const showForm = (show: boolean) => {
    if (show) void creationPrompt.copy();
    setFormOpen(show);
    setConfirmDeleteId(null);
    setConfirmRevokeTokenId(null);
    setErrorMsg(null);
    setNoticeMsg(null);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  };

  return (
    <dialog
      ref={dialogRef}
      className="cz-backdrop rail-popup pm-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="插件管理"
      onCancel={event => {
        event.preventDefault();
        if (confirmDeleteId) setConfirmDeleteId(null);
        else if (confirmRevokeTokenId) setConfirmRevokeTokenId(null);
        else if (formOpen) showForm(false);
        else onClose();
      }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <aside className="cz-drawer pm-drawer">
        <SheetHandle onClose={onClose} />
        <header className="pm-heading">
          {formOpen && (
            <button type="button" className="pm-icon" aria-label="返回插件列表" onClick={() => showForm(false)}>
              <ArrowLeft size={19} />
            </button>
          )}
          <div className="pm-title">
            <h2 ref={titleRef} tabIndex={-1}>{formOpen ? 'AI创造插件' : '插件管理'}</h2>
            {!formOpen && (
              <span className="cz-section-mini-label">已开启 {enabled.all} / {unifiedEntries.length} 个插件</span>
            )}
          </div>
          {!formOpen && (
            <button type="button" className="cz-btn is-primary pm-add" onClick={() => showForm(true)}>
              <Sparkles size={16} aria-hidden />AI创造插件
            </button>
          )}
          <button type="button" className="pm-icon" aria-label="关闭插件管理" onClick={onClose}>
            <X size={19} />
          </button>
        </header>
        {errorMsg && (
          <div className="cz-pack-upload-note is-error" role="alert">
            {errorMsg}
            {failure?.plugin && <PluginRepairButton plugin={failure.plugin}
              failure="PLUGIN_UPDATE_FAILED" action={failure.action} />}
          </div>
        )}
        {noticeMsg && <div className="cz-pack-upload-note" role="status">{noticeMsg}</div>}
        {showCategoryTabs && (
          <div className="pm-category-tabs" role="group" aria-label="按插件类别筛选">
            {([
              { id: 'all' as const, label: '全部', count: totals.all },
              { id: 'core' as const, label: '核心插件', count: totals.core },
              { id: 'member' as const, label: '会员插件', count: totals.member },
              { id: 'custom' as const, label: '自建插件', count: totals.custom }
            ]).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={categoryTab === tab.id}
                className={`pm-category-tab${categoryTab === tab.id ? ' is-active' : ''}`}
                onClick={() => { if (tab.id !== categoryTab) selectCategory(tab.id); }}
              >
                {tab.id === 'member' && <Crown size={15} aria-hidden="true" />}
                <span>{tab.label}</span>
                <small>{tab.count}</small>
              </button>
            ))}
          </div>
        )}
        {showSearchToolbar && (
          <div className="pm-toolbar" role="region" aria-label="筛选插件">
            <label className="pm-search">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索插件、用途或卡片"
                aria-label="搜索插件"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="pm-search-clear"
                  aria-label="清空插件搜索"
                  onClick={() => setSearchQuery('')}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </label>
            <div className="pm-filter-pills" role="group" aria-label="按开启状态筛选">
              {([
                { id: 'all' as const, label: '全部', count: categoryCount },
                { id: 'enabled' as const, label: '已开启', count: categoryEnabled },
                { id: 'disabled' as const, label: '未开启', count: categoryCount - categoryEnabled }
              ]).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`pm-filter-pill${statusFilter === item.id ? ' is-active' : ''}`}
                  aria-pressed={statusFilter === item.id}
                  onClick={() => setStatusFilter(item.id)}
                >
                  <span>{item.label}</span>
                  <small>{item.count}</small>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="pm-body" ref={bodyRef}>
          <PluginManagerPanel
            formOpen={formOpen}
            creationPrompt={creationPrompt}
            revealedToken={revealedToken}
            onRevealToken={setRevealedToken}
            onError={setErrorMsg}
          >
            {!formOpen && pluginIssues.map((issue, index) => {
              const sharedFile = issue.code === 'INVALID_STATE' || issue.code === 'BUS_CURSOR_UNREADABLE';
              const affected = plugins.find(p => p.id === issue.id && (sharedFile || p.source === issue.source));
              return (
                <section className="pm-plugin-issue" key={`${issue.id}:${issue.code}:${index}`}>
                  <div>
                    <strong>{issue.id ?? '插件系统'} · {ISSUE_LABELS[issue.code]}</strong>
                    {issue.fields?.length ? issue.fields.join('、') : '请将诊断信息粘贴给本机 AI 助手。'}
                  </div>
                  <PluginRepairButton issue={issue} plugin={affected} workbenchVersion={workbenchVersion} />
                </section>
              );
            })}
            {!formOpen && categoryTab === 'all' && totals.all === 0 && !pluginIssues.length && (
              <p className="cz-empty-state">还没有插件。点击「AI创造插件」添加第一个板块。</p>
            )}
            {!formOpen && noMatches && (
              <div className="pm-empty-filter" role="status">
                <SearchX size={30} strokeWidth={1.5} aria-hidden />
                <strong>没有找到匹配的插件</strong>
                <button type="button" className="cz-btn cz-btn-compact" onClick={() => selectCategory('all')}>
                  显示全部插件
                </button>
              </div>
            )}
            {!formOpen && (() => {
              const renderInstalledEntry = (entry: UnifiedBoardEntry) => {
              const { plugin, pack, isEnabled, backedByPluginApi } = entry;
              const isBusy = busyPluginId !== null || installingMemberId !== null;
              const expanded = currentId === plugin.id;
              const accentToken = pack?.accentOverride ?? plugin.manifest.accentToken;
              const boardTitle = pack?.customTitle || plugin.manifest.name;
              const badge = resolvePluginBadgeLabel(plugin);
              const showBadge = !compactList || expanded || !['核心插件', '会员插件', '自建插件'].includes(badge);
              const canUploadIcon = plugin.editable;
              const canDelete = plugin.source === 'registered' || plugin.source === 'installed';
              const uploaded = uploadedAssets[plugin.id];
              const effectiveIconAsset =
                uploaded?.iconAsset ??
                pack?.manifest.iconAsset ??
                plugin.manifest.iconAsset;
              const isUploading = uploadingPackId === plugin.id;
              const packNotice =
                uploadNotice && uploadNotice.packId === plugin.id ? uploadNotice : null;

              const wsKind = plugin.effectiveWorkspace?.kind ?? 'molds';
              const isRemote = wsKind === 'remote-url';
              const isVaultPlugin = isLocalVaultPlugin(plugin);
              const isLedgerPlugin = isLocalLedgerPlugin(plugin);
              const isMemberEntry = isMemberPluginId(plugin.id);
              const remoteMemberMeta = isMemberEntry ? memberCatalogById.get(plugin.id) : undefined;
              const effectiveMemberTier: PluginAccessTier = isMemberEntry
                ? remoteMemberMeta?.accessTier ?? resolvePluginAccessTier(plugin.manifest)
                : 'free';
              const memberEntitlement = isMemberEntry
                ? evaluateMemberEntitlementFromStatus(
                    plugin.id,
                    effectiveMemberTier,
                    memberStatus ?? { authenticated: false, user: null }
                  )
                : null;
              const memberHasUpdate = Boolean(
                remoteMemberMeta && remoteMemberMeta.installState === 'update-available'
              );
              const canIngest = supportsPluginIngest(plugin);
              const hasExternalWorkspace =
                wsKind === 'remote-url' || wsKind === 'local-bundle' || wsKind === 'builtin';
              const health = healthMap[plugin.id];
              const isIngestOpen = canIngest && expandedIngestId === plugin.id;
              const hasCardError = Boolean(pack?.cards.some(c => Boolean(c.error)));
              const hasHealthError = health?.online === false || health?.ok === false;
              const hasWebhookError = Boolean(plugin.busDiagnostics?.webhookFailed);
              const hasPluginError = hasCardError || hasHealthError || hasWebhookError;
              const noEntry = expanded && isEnabled && plugin.effectiveNav === 'hidden' &&
                (!pack || !packPlacements(pack, layout.bentoCards).some(item => !item.hidden));

              const mark = (
                <PackMark
                  id={plugin.id}
                  icon={plugin.manifest.icon}
                  iconAsset={effectiveIconAsset}
                  name={boardTitle}
                  description={plugin.manifest.description}
                  category={pack?.manifest.category ?? plugin.category}
                  cacheBuster={uploaded?.version}
                />
              );

              return (
                <section
                  key={plugin.id}
                  id={`pack-settings-${plugin.id}`}
                  data-expanded={expanded}
                  className={`cz-pack-manager-item${isEnabled ? ' is-enabled' : ''}`}
                  style={
                    {
                      '--cz-card-accent': `var(--cz-pack-${accentToken})`
                    } as React.CSSProperties
                  }
                >
                  <div className="pm-row">
                    {canUploadIcon ? (
                      <>
                        <input
                          ref={(el) => {
                            fileInputRefs.current[plugin.id] = el;
                          }}
                          type="file"
                          accept="image/webp,image/png,image/jpeg"
                          hidden
                          aria-label={`为 ${boardTitle} 上传自定义图标`}
                          disabled={isUploading}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) {
                              void handleUploadCustomIcon(plugin.id, file);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="bento-card-icon-badge cz-pack-upload-btn"
                          aria-label={`更换${boardTitle}图标`}
                          title="更换图标（WebP、PNG 或 JPG，最大 2 MB）"
                          disabled={isUploading}
                          onClick={() => fileInputRefs.current[plugin.id]?.click()}
                        >
                          {isUploading ? (
                            <Loader2 size={14} className="cz-spin" />
                          ) : (
                            mark
                          )}
                        </button>
                      </>
                    ) : (
                      <span className="bento-card-icon-badge" aria-hidden="true">
                        {mark}
                      </span>
                    )}
                    <button type="button" className="pm-disclosure"
                      aria-expanded={expanded} aria-label={`${boardTitle}设置`}
                      onClick={() => {
                        setExpandedId(expanded ? null : plugin.id);
                        setConfirmDeleteId(null);
                        setConfirmRevokeTokenId(null);
                        setExpandedIngestId(null);
                      }}>
                      <span className="pm-name">
                        <strong>{boardTitle}</strong>
                        {showBadge && <span className="pm-type">{badge}</span>}
                        {isMemberEntry && (
                          <span
                            className={`pm-tier-pill ${
                              effectiveMemberTier === 'trial_or_paid' ? 'is-trial' : 'is-paid'
                            }`}
                          >
                            {memberAccessTierLabel(effectiveMemberTier)}
                          </span>
                        )}
                        {isMemberEntry && memberEntitlement?.readOnly && (
                          <span className="pm-tier-pill is-readonly">只读 · 需续费/登录</span>
                        )}
                        {memberHasUpdate && remoteMemberMeta && (
                          <span className="pm-tier-pill is-vip-ok">
                            可更新至 v{remoteMemberMeta.version}
                          </span>
                        )}
                        {hasPluginError &&
                          <span className="pm-type">需要检查</span>}
                      </span>
                      <span className="pm-summary">
                        {expanded || !isEnabled ? plugin.manifest.description : [
                          pack?.cards.length ? homeSummary(pack, layout.bentoCards) : '',
                          backedByPluginApi ? (plugin.effectiveNav === 'hidden' ? '导航已隐藏' : navSlotLabel(plugin.effectiveNav)) : ''
                        ].filter(Boolean).join('  ·  ') || plugin.manifest.description}
                      </span>
                      <ChevronDown className="pm-chevron" size={17} aria-hidden />
                    </button>
                    <button type="button" className="cz-plugin-switch" role="switch"
                      aria-label={boardTitle} aria-checked={isEnabled} aria-disabled={isBusy}
                      onClick={() => void handleToggleEntry(entry)}>
                      {isEnabled ? '已开启' : '已关闭'}<span aria-hidden="true" />
                    </button>
                  </div>

                  {packNotice && (
                    <div
                      className={`cz-pack-upload-note${packNotice.kind === 'error' ? ' is-error' : ''}`}
                      role="status"
                    >
                      {packNotice.text}
                    </div>
                  )}

                  {expanded && <div className="pm-details">
                    {isMemberEntry && memberEntitlement?.readOnly && onOpenMemberAccess && (
                      <div className="cz-member-readonly-banner" role="status">
                        <div className="cz-member-readonly-copy">
                          <Lock size={14} aria-hidden="true" />
                          <span>
                            {memberEntitlement.message}（本地历史记录保留只读查看）
                          </span>
                        </div>
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact is-primary"
                          onClick={() =>
                            onOpenMemberAccess({
                              mode:
                                memberEntitlement.reasonCode === 'LOGIN_REQUIRED'
                                  ? 'login'
                                  : 'upgrade',
                              targetPlugin: {
                                id: plugin.id,
                                name: boardTitle,
                                accessTier: effectiveMemberTier
                              }
                            })
                          }
                        >
                          {memberEntitlement.reasonCode === 'LOGIN_REQUIRED'
                            ? '立即登录'
                            : '续费 / 领 3 天体验'}
                        </button>
                      </div>
                    )}

                    {memberHasUpdate && remoteMemberMeta && canMutateUpdater && (
                      <div className="pm-tools">
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact is-primary"
                          disabled={installingMemberId !== null}
                          onClick={() => void handleActivateRemoteMemberPlugin(remoteMemberMeta)}
                        >
                          {installingMemberId === plugin.id ? (
                            <Loader2 size={13} className="cz-spin" aria-hidden="true" />
                          ) : (
                            <Download size={13} aria-hidden="true" />
                          )}
                          <span>
                            {installingMemberId === plugin.id
                              ? '正在更新…'
                              : `一键更新至 v${remoteMemberMeta.version}`}
                          </span>
                        </button>
                      </div>
                    )}

                    {isEnabled && pack && pack.cards.length > 0 && (
                      <HomeCardChoices pack={pack} placements={layout.bentoCards} busy={isBusy}
                        onChange={(cardId, choice) => void handleCardUpdate(pack, cardId, choice)} />
                    )}

                    {backedByPluginApi && (
                      <div className="pm-nav">
                        <h3><PanelLeft size={16} aria-hidden />导航位置</h3>
                        <div className="pm-segments" role="group" aria-label={`${boardTitle}导航位置`}>
                          {(['pack', 'primary', 'hidden'] as const).map(slot => (
                            <button type="button" key={slot} aria-pressed={plugin.effectiveNav === slot}
                              aria-disabled={isBusy} onClick={() => {
                                if (!isBusy && plugin.effectiveNav !== slot) void handleChangeNavSlot(plugin, slot);
                              }}>
                              {navSlotLabel(slot)}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {noEntry && (
                      <p className="pm-hint" role="status">
                        首页和导航都已隐藏。插件仍在运行，可随时在这里恢复入口。
                      </p>
                    )}

                    {(plugin.externalUrl || plugin.lastIngestAt) && (
                      <div className="pm-meta">
                        {plugin.externalUrl && <code>{plugin.externalUrl}</code>}
                        {plugin.lastIngestAt && <span>
                          已同步 · 卡片 {plugin.lastIngestStats?.cardsUpdated ?? 0} / 知识库 +
                          {(plugin.lastIngestStats?.kbAdded ?? 0) + (plugin.lastIngestStats?.kbUpdated ?? 0)}
                        </span>}
                      </div>
                    )}

                    {hasPluginError && (
                      <div className="pm-tools">
                        <PluginRepairButton plugin={plugin} cards={pack?.cards} health={health}
                          workbenchVersion={workbenchVersion} failure={health?.ok === false ? 'HEALTH_CHECK_FAILED' : undefined} />
                        {hasWebhookError && <span className="pm-hint">最近一次事件推送失败</span>}
                      </div>
                    )}

                    {isVaultPlugin && (
                      <p className="pm-hint" role="note">
                        本地 AES-256-GCM 加密物理隔离，与记账本共用统一主密码，不支持外部数据推送或 AI 读取；关闭后密钥条目不可访问，本机密文完整保留。
                      </p>
                    )}

                    {isLedgerPlugin && (
                      <p className="pm-hint" role="note">
                        本地 AES-256-GCM 加密保存个人账单，与密钥库共用统一主密码；默认对 AI 不可读，仅解锁后可按需临时授权 AI 解读。关闭后自动收回 AI 授权并完整保留本机密文。
                      </p>
                    )}

                    {backedByPluginApi && (
                      <div className="pm-tools">
                        <div className="cz-control-group">
                          {isEnabled && onOpenPluginWorkspace && hasDedicatedPluginWorkspace(plugin) && (
                            <button type="button" className="cz-btn cz-btn-compact"
                              onClick={() => { onClose(); onOpenPluginWorkspace(plugin.id); }}>
                              <ExternalLink size={14} aria-hidden />进入板块
                            </button>
                          )}
                          {hasExternalWorkspace && (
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
                          )}

                          {plugin.canRestartService && (
                            <button
                              type="button"
                              className={`cz-btn cz-btn-compact${
                                plugin.effectiveWorkspace?.autoStart !== false ? ' is-active' : ''
                              }`}
                              aria-pressed={plugin.effectiveWorkspace?.autoStart !== false}
                              disabled={isBusy}
                              title="进入该板块时，若本地服务未启动且端口空闲，自动唤起一次"
                              onClick={() => void handleToggleAutoStart(plugin)}
                            >
                              <Zap size={13} aria-hidden="true" />
                              <span>
                                {plugin.effectiveWorkspace?.autoStart !== false
                                  ? '自动唤起：开'
                                  : '自动唤起：关'}
                              </span>
                            </button>
                          )}

                          {canIngest && (
                            <button
                              type="button"
                              className={`cz-btn cz-btn-compact${isIngestOpen ? ' is-active' : ''}`}
                              aria-expanded={isIngestOpen}
                              onClick={() => {
                                setExpandedIngestId(isIngestOpen ? null : plugin.id);
                                if (isIngestOpen) setConfirmRevokeTokenId(null);
                              }}
                            >
                              <KeyRound size={13} />
                              <span>数据推送与 Token</span><ChevronDown size={13} aria-hidden />
                            </button>
                          )}
                        </div>

                        {canDelete && (
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact cz-btn-danger-outline"
                            aria-label={`删除插件 ${boardTitle}`}
                            aria-expanded={confirmDeleteId === plugin.id}
                            disabled={busyPluginId !== null}
                            onClick={() => {
                              setConfirmDeleteId(confirmDeleteId === plugin.id ? null : plugin.id);
                              setConfirmRevokeTokenId(null);
                            }}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            <span>删除</span>
                          </button>
                        )}
                      </div>
                    )}

                    {backedByPluginApi && canDelete && confirmDeleteId === plugin.id && (
                      <div className="cz-plugin-slot-select" role="group" aria-label={`确认删除 ${boardTitle}`}>
                        <span role="status">
                          确认删除「{boardTitle}」？卡片数据会保留，推送 Token 将失效。
                          {plugin.source === 'installed' && '插件文件将归档。'}
                        </span>
                        <div className="cz-control-group">
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact"
                            autoFocus
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact cz-btn-danger-solid"
                            disabled={busyPluginId !== null}
                            onClick={() => void handleDelete(plugin)}
                          >
                            确认删除
                          </button>
                        </div>
                      </div>
                    )}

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
                                : '未开启'}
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
                            <span>
                              {plugin.hasIngestToken ? '轮换 Token' : '生成 Token'}
                            </span>
                          </button>

                          {plugin.hasIngestToken && (
                            <button
                              type="button"
                              className="cz-btn cz-btn-compact cz-btn-danger-outline"
                              aria-expanded={confirmRevokeTokenId === plugin.id}
                              disabled={isBusy}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                setConfirmRevokeTokenId(
                                  confirmRevokeTokenId === plugin.id ? null : plugin.id
                                );
                              }}
                            >
                              <ShieldOff size={13} aria-hidden="true" />
                              <span>关闭 Token</span>
                            </button>
                          )}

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
                              {copiedKey === `curl:${plugin.id}`
                                ? '已复制'
                                : '复制推送示例'}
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

                        {plugin.hasIngestToken && confirmRevokeTokenId === plugin.id && (
                          <div
                            className="cz-plugin-slot-select"
                            role="group"
                            aria-label={`确认关闭 ${boardTitle} 推送 Token`}
                          >
                            <span role="status">
                              确认关闭「{boardTitle}」的推送 Token？关闭后原 Token 将立即失效，外部推送会被拒绝。
                            </span>
                            <div className="cz-control-group">
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact"
                                autoFocus
                                disabled={isBusy}
                                onClick={() => setConfirmRevokeTokenId(null)}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact cz-btn-danger-solid"
                                disabled={isBusy}
                                onClick={() => void handleRevokeToken(plugin)}
                              >
                                确认关闭
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>}
                </section>
              );
              };

              const showCore = categoryTab === 'all' || categoryTab === 'core';
              const showMember = categoryTab === 'all' || categoryTab === 'member';
              const showCustom = categoryTab === 'all' || categoryTab === 'custom';
              const hasAnyMemberVisible =
                groupedVisibleEntries.member.length > 0 || remoteOnlyMemberPlugins.length > 0;
              const renderMemberSection =
                showMember && (hasAnyMemberVisible || (categoryTab === 'member' && totals.member === 0));
              const refreshCatalog = canMutateUpdater && (
                <button type="button" className="cz-btn cz-btn-compact pm-refresh"
                  disabled={syncingCatalog} onClick={() => void handleRefreshMemberCatalog()}>
                  <RefreshCw size={14} className={syncingCatalog ? 'cz-spin' : undefined} aria-hidden />
                  {syncingCatalog ? '同步中…' : '刷新会员目录'}
                </button>
              );

              const memberHeading = hasAnyMemberVisible && (
                <div className="pm-group-header">
                  <h3 className="pm-group-title">
                    <Crown size={15} aria-hidden />
                    <span>{categoryTab === 'member' ? '插件目录' : '会员插件'}</span>
                    <span className="pm-group-count">
                      {groupedVisibleEntries.member.length + remoteOnlyMemberPlugins.length}
                    </span>
                  </h3>
                  {refreshCatalog}
                </div>
              );

              return (
                <>
                  {showCore && groupedVisibleEntries.core.length > 0 && (
                    <section className="pm-group-section" aria-label="核心插件">
                      {showCategoryTabs && categoryTab === 'all' && (
                        <div className="pm-group-header">
                          <h3 className="pm-group-title">
                            <span>核心插件</span>
                            <span className="pm-group-count">
                              {groupedVisibleEntries.core.length}
                            </span>
                          </h3>
                        </div>
                      )}
                      {groupedVisibleEntries.core.map(renderInstalledEntry)}
                    </section>
                  )}

                  {renderMemberSection && (
                    <section className="pm-group-section pm-member-section" aria-label="会员插件">
                      {categoryTab === 'all' && memberHeading}
                      {onOpenMemberAccess && (
                        <div className={categoryTab === 'member' ? 'pm-member-hero' : 'pm-member-account-strip'}>
                          <div className="pm-member-account-info">
                            {memberUser ? (
                              <>
                                <ShieldCheck size={18} aria-hidden />
                                <strong>{memberUser.maskedContact}</strong>
                                <span className={`pm-tier-pill ${
                                  memberUser.isAnnualVip ? 'is-vip-ok' : memberUser.isTrialVip ? 'is-trial' : 'is-readonly'
                                }`}>
                                  {formatRemainingMembershipLabel(memberUser)}
                                </span>
                              </>
                            ) : (
                              <>
                                {categoryTab === 'member' && <h3>探索会员插件</h3>}
                                <p>会员插件需登录知识库账号。<span>开源插件免费使用。</span></p>
                              </>
                            )}
                          </div>
                          {canMutateMember && (
                            <div className="pm-member-account-actions">
                              {memberUser ? (
                                <button type="button" className="cz-btn cz-btn-compact"
                                  onClick={() => onOpenMemberAccess({ mode: 'account' })}>
                                  账号管理
                                </button>
                              ) : (
                                <>
                                  <button type="button" className="cz-btn cz-btn-compact is-primary"
                                    onClick={() => onOpenMemberAccess({ mode: 'login' })}>
                                    登录会员账号 <ArrowRight size={15} aria-hidden />
                                  </button>
                                  <button type="button" className="cz-btn cz-btn-compact"
                                    onClick={() => onOpenMemberAccess({ mode: 'upgrade' })}>
                                    <Gift size={15} aria-hidden />领 3 天体验
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {categoryTab === 'member' && memberHeading}
                      {groupedVisibleEntries.member.map(renderInstalledEntry)}

                      {remoteOnlyMemberPlugins.map((item) => {
                        const busy = installingMemberId === item.id;
                        const ent = evaluateMemberEntitlementFromStatus(
                          item.id,
                          item.accessTier,
                          memberStatus ?? { authenticated: false, user: null }
                        );
                        return (
                          <div key={item.id} className="pm-member-remote-card">
                            <div className="pm-member-remote-main">
                              <div className="pm-member-remote-title">
                                <span>{item.name}</span>
                                <span className="pm-type">会员插件</span>
                                <span
                                  className={`pm-tier-pill ${
                                    item.accessTier === 'trial_or_paid' ? 'is-trial' : 'is-paid'
                                  }`}
                                >
                                  {memberAccessTierLabel(item.accessTier)}
                                </span>
                                <span className="cz-updater-pill cz-mono-num">v{item.version}</span>
                              </div>
                              <p className="pm-member-remote-desc">{item.description}</p>
                              {!item.compatibleWithWorkbench && item.incompatibilityReason && (
                                <p className="pm-member-remote-desc" style={{ color: '#b45309' }}>
                                  {item.incompatibilityReason}
                                </p>
                              )}
                            </div>
                            {canMutateUpdater && (
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact is-primary"
                                disabled={!item.compatibleWithWorkbench || busy || installingMemberId !== null}
                                onClick={() => void handleActivateRemoteMemberPlugin(item)}
                              >
                                {busy ? (
                                  <Loader2 size={13} className="cz-spin" aria-hidden="true" />
                                ) : ent.allowed ? (
                                  <Download size={13} aria-hidden="true" />
                                ) : (
                                  <Lock size={13} aria-hidden="true" />
                                )}
                                <span>
                                  {busy
                                    ? '下载安装中…'
                                    : ent.allowed
                                      ? '开启并安装'
                                      : ent.reasonCode === 'LOGIN_REQUIRED'
                                        ? '登录并开启'
                                        : '解锁并开启'}
                                </span>
                              </button>
                            )}
                          </div>
                        );
                      })}

                      {!hasAnyMemberVisible && (
                        <div className="pm-empty-filter pm-member-empty" role="status">
                          <div className="pm-empty-mark" aria-hidden><Puzzle size={25} strokeWidth={1.6} /></div>
                          <strong>暂无会员插件</strong>
                          <p>新插件上架后，会在这里显示。</p>
                          {refreshCatalog}
                        </div>
                      )}
                    </section>
                  )}

                  {showCustom && groupedVisibleEntries.custom.length > 0 && (
                    <section className="pm-group-section" aria-label="自建插件">
                      {showCategoryTabs && categoryTab === 'all' && (
                        <div className="pm-group-header">
                          <h3 className="pm-group-title">
                            <span>自建插件</span>
                            <span className="pm-group-count">
                              {groupedVisibleEntries.custom.length}
                            </span>
                          </h3>
                        </div>
                      )}
                      {groupedVisibleEntries.custom.map(renderInstalledEntry)}
                    </section>
                  )}

                  {categoryTab === 'custom' && totals.custom === 0 && (
                    <div className="pm-empty-filter" role="status">
                      <div className="pm-empty-mark" aria-hidden><Sparkles size={24} strokeWidth={1.6} /></div>
                      <strong>还没有自建插件</strong>
                      <p>点击「AI创造插件」，用自己的想法定制工作台。</p>
                    </div>
                  )}
                </>
              );
            })()}
            {!formOpen && !normalizedQuery && statusFilter === 'all' && updaterStatus && (categoryTab === 'all' || categoryTab === 'core') && (
              <OfficialPluginCatalogSection
                status={updaterStatus}
                canMutate={canMutateUpdater}
                onStatusUpdated={onUpdaterStatusChange}
                onPluginInstalledOrUpdated={onRefreshWorkbench}
                onError={setErrorMsg}
              />
            )}
          </PluginManagerPanel>
        </div>
        {!formOpen && <footer className="pm-footer">
          <div className="pm-retention">
            <ShieldCheck size={14} aria-hidden />
            <div>关闭插件会保留数据。{isCleanStart && <span>新开启的板块默认空白起步。</span>}</div>
          </div>
          <span aria-live="polite">
            {busyPluginId ? <><Loader2 size={14} className="cz-spin" />保存中</> :
              !errorMsg && <><Check size={15} />自动保存</>}
          </span>
        </footer>}
      </aside>
    </dialog>
  );
};
