import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  ExternalLink,
  Layers3,
  Loader2,
  Plug,
  RefreshCw,
  RotateCw,
  Settings2,
  WifiOff
} from 'lucide-react';
import { evaluateMemberEntitlementFromStatus } from '../../../member/entitlement.js';
import type { MemberAccountStatusSnapshot } from '../../../member/types.js';
import {
  MoldRenderer,
  type MoldActionContext,
  type MoldMutationHandler,
  type MoldToggleHandler
} from '../../../molds/index.js';
import {
  type PluginAccessTier,
  isEncryptedLocalPlugin,
  isMemberPluginId,
  resolvePluginAccessTier,
  type PluginHealthResult,
  type ResolvedPlugin
} from '../../../schema/plugin.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import {
  checkPluginHealthApi,
  restartPluginServiceApi,
  updatePluginApi,
  wakePluginServiceApi
} from '../hooks/usePluginApi.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import type { AttachedKbSnippet } from '../types/v2.js';
import {
  PLUGIN_HOST_BRIDGE_PROTOCOL,
  type PluginBridgeRequestMessage,
  buildPluginBridgeInitPayload,
  handlePluginBridgeRequest,
  isLanLoopbackRemoteMismatch,
  readHostThemeSnapshot
} from '../utils/pluginHostBridge.js';
import {
  type NormalizedJarvisTriggerPayload,
  triggerJarvis
} from '../utils/jarvisTrigger.js';
import { subscribePluginQuickAction } from '../utils/pluginQuickAction.js';
import { PluginAiActionBar } from './PluginAiActionBar.js';
import { PluginRenderBoundary, PluginRepairButton } from './PluginRepair.js';
import { PackMark } from './PackMark.js';
import { VaultCabin } from './VaultCabin.js';
import '../styles/plugins.css';

const LazyObsidianWorkspace = React.lazy(() => import('./obsidian/ObsidianWorkspace.js'));
const LazyPomodoroWorkspace = React.lazy(() => import('./pomodoro/PomodoroWorkspace.js'));
const LazyEnergyLabWorkspace = React.lazy(() => import('./energy/EnergyLabWorkspace.js'));
const LazyMemoWorkspace = React.lazy(() => import('./memo/MemoWorkspace.js'));
const LazyLedgerCabin = React.lazy(() => import('./ledger/LedgerCabin.js'));

export interface PluginQuickPromptPayload {
  packId: string;
  packName: string;
  promptId: string;
  label: string;
  prompt: string;
}

export interface PluginWorkspaceHostProps {
  plugin: ResolvedPlugin;
  pack?: ResolvedPack | null;
  variant?: 'cabin' | 'drawer';
  isActive?: boolean;
  toolsPopoverId?: string;
  obsidianTick?: number;
  energyTick?: number;
  vaultSessionToken?: string | null;
  vaultTick?: number;
  onVaultSessionTokenChange?: (token: string | null) => void;
  onBillsPolicySync?: (summary: { billsCount: number; allowAiRead: boolean }) => void;
  onOpenPluginManager?: () => void;
  onOpenNotifications?: () => void;
  onAskInChat?: (snippet: AttachedKbSnippet) => void;
  onOpenConnectors?: (connectorId?: string) => void;
  onDataMutated?: () => void;
  onToggleItem?: MoldToggleHandler;
  onMutateCard?: MoldMutationHandler;
  onTriggerQuickPrompt?: (payload: PluginQuickPromptPayload) => void;
  actionContext?: MoldActionContext;
  memberStatus?: MemberAccountStatusSnapshot | null;
  memberAccessTier?: PluginAccessTier;
  onOpenMemberAccess?: (opts: {
    mode: 'login' | 'upgrade' | 'account';
    targetPlugin?: { id: string; name: string; accessTier: PluginAccessTier };
  }) => void;
}

function buildSandboxAttribute(plugin: ResolvedPlugin): string {
  const ws = plugin.effectiveWorkspace;
  if (!ws || ws.kind === 'molds') {
    return 'allow-scripts';
  }
  const tokens = ['allow-scripts'];

  // CRITICAL SECURITY ISOLATION:
  // Only grant allow-same-origin for cross-origin remote-url embeds so the external web app
  // can access ITS OWN origin storage/cookies while remaining strictly isolated from the
  // workbench origin (which holds Vault sessions & loopback admin APIs).
  // local-bundle and proxy-routed frames share the workbench origin, so keep them opaque!
  if (ws.kind === 'remote-url' && !ws.useProxy && ws.url) {
    let isCrossOrigin = true;
    try {
      const targetOrigin = new URL(ws.url).origin;
      if (typeof window !== 'undefined' && window.location?.origin === targetOrigin) {
        isCrossOrigin = false;
      }
    } catch {
      isCrossOrigin = false;
    }
    if (isCrossOrigin) {
      tokens.push('allow-same-origin');
    }
  }

  if (ws.allowForms !== false) tokens.push('allow-forms');
  if (ws.allowPopups !== false) tokens.push('allow-popups');
  if (ws.allowDownloads !== false) tokens.push('allow-downloads');
  return tokens.join(' ');
}

function modeBadgeLabel(plugin: ResolvedPlugin): string {
  const kind = plugin.effectiveWorkspace?.kind;
  if (kind === 'builtin') {
    return '核心工作区';
  }
  if (kind === 'remote-url') {
    return plugin.effectiveWorkspace?.useProxy ? '外部服务 · 代理通道' : '外部服务';
  }
  if (kind === 'local-bundle') {
    return '本地扩展包';
  }
  return '同步卡片';
}

export const PluginWorkspaceHost: React.FC<PluginWorkspaceHostProps> = props => (
  <PluginRenderBoundary key={props.plugin.id} plugin={props.plugin} cards={props.pack?.cards}>
    <WorkspaceContent {...props} />
  </PluginRenderBoundary>
);

const WorkspaceContent: React.FC<PluginWorkspaceHostProps> = ({
  plugin,
  pack,
  variant = 'cabin',
  isActive = true,
  toolsPopoverId,
  obsidianTick = 0,
  energyTick = 0,
  vaultSessionToken = null,
  vaultTick = 0,
  onVaultSessionTokenChange,
  onBillsPolicySync,
  onOpenPluginManager,
  onOpenNotifications,
  onAskInChat,
  onOpenConnectors,
  onDataMutated,
  onToggleItem,
  onMutateCard,
  onTriggerQuickPrompt,
  actionContext,
  memberStatus = null,
  memberAccessTier,
  onOpenMemberAccess
}) => {
  const [health, setHealth] = useState<PluginHealthResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [iframeKey, setIframeKey] = useState(0);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [bridgeFailed, setBridgeFailed] = useState(false);
  const [forceEmbed, setForceEmbed] = useState(false);
  const [activeTab, setActiveTab] = useState<'workspace' | 'cards'>('workspace');
  const [enablingProxy, setEnablingProxy] = useState(false);
  const [proxyEnableError, setProxyEnableError] = useState<string | null>(null);
  const [localProxyActive, setLocalProxyActive] = useState(false);
  const [copiedStartCmd, setCopiedStartCmd] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [waking, setWaking] = useState(false);
  const [restartFeedback, setRestartFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const autoWakeAttemptedRef = useRef(false);
  const visitSeqRef = useRef(0);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const wasActiveRef = useRef(isActive);

  const isBuiltinWorkspace = Boolean(
    plugin.effectiveWorkspace?.kind === 'builtin' &&
      plugin.effectiveWorkspace.builtinKey
  );
  const isMemberPlugin = isMemberPluginId(plugin.id);
  const effectiveMemberTier: PluginAccessTier = isMemberPlugin
    ? memberAccessTier === 'trial_or_paid' || memberAccessTier === 'paid_only'
      ? memberAccessTier
      : resolvePluginAccessTier(plugin.manifest)
    : 'free';
  const memberEntitlement = useMemo(() => {
    if (!isMemberPlugin) return null;
    return evaluateMemberEntitlementFromStatus(
      plugin.id,
      effectiveMemberTier,
      memberStatus ?? { authenticated: false, user: null }
    );
  }, [isMemberPlugin, plugin.id, effectiveMemberTier, memberStatus]);
  const isMemberReadOnly = Boolean(memberEntitlement?.readOnly);
  const isLocalBundleWorkspace = plugin.effectiveWorkspace?.kind === 'local-bundle';
  const isRemoteUrlWorkspace = plugin.effectiveWorkspace?.kind === 'remote-url';
  const canRestartService = Boolean(
    plugin.canRestartService &&
      isRemoteUrlWorkspace &&
      (!isMemberPlugin || !isMemberReadOnly)
  );
  const effectiveUseProxy = Boolean(plugin.effectiveWorkspace?.useProxy || localProxyActive);
  const resolvedWorkspaceSrc =
    localProxyActive && plugin.effectiveWorkspace?.kind === 'remote-url'
      ? `/api/plugins/${encodeURIComponent(plugin.id)}/proxy/`
      : plugin.workspaceSrc;
  const hasExternalWorkspace = Boolean(
    !isBuiltinWorkspace &&
      resolvedWorkspaceSrc &&
      plugin.effectiveWorkspace &&
      plugin.effectiveWorkspace.kind !== 'molds'
  );
  const hasDedicatedWorkspace = isBuiltinWorkspace || hasExternalWorkspace;
  const hasCards = Boolean(pack && pack.cards.length > 0);
  const hideSummaryCardsView = Boolean(
    isBuiltinWorkspace &&
      plugin.effectiveWorkspace?.builtinKey === 'obsidian-notes'
  );
  const canShowSummaryCards = hasDedicatedWorkspace && hasCards && !hideSummaryCardsView;
  const sandboxAttr = useMemo(() => {
    if (localProxyActive && plugin.effectiveWorkspace?.kind === 'remote-url') {
      return buildSandboxAttribute({
        ...plugin,
        effectiveWorkspace: { ...plugin.effectiveWorkspace, useProxy: true }
      });
    }
    return buildSandboxAttribute(plugin);
  }, [plugin, localProxyActive]);

  const lanLoopbackMismatch = useMemo(() => {
    if (plugin.effectiveWorkspace?.kind !== 'remote-url') return false;
    const pageHost =
      typeof window !== 'undefined' ? window.location?.hostname : undefined;
    return isLanLoopbackRemoteMismatch(pageHost, plugin.externalUrl, effectiveUseProxy);
  }, [plugin.effectiveWorkspace?.kind, plugin.externalUrl, effectiveUseProxy]);

  const openExternalHref = useMemo(() => {
    if (!plugin.externalUrl) return null;
    const pageHost =
      typeof window !== 'undefined' ? window.location?.hostname : undefined;
    if (
      effectiveUseProxy &&
      resolvedWorkspaceSrc &&
      isLanLoopbackRemoteMismatch(pageHost, plugin.externalUrl, false)
    ) {
      return resolvedWorkspaceSrc;
    }
    return plugin.externalUrl;
  }, [plugin.externalUrl, effectiveUseProxy, resolvedWorkspaceSrc]);

  const canAutoStartService = Boolean(
    plugin.canAutoStartService &&
      canRestartService &&
      plugin.effectiveWorkspace?.autoStart !== false &&
      !lanLoopbackMismatch &&
      (!isMemberPlugin || Boolean(memberEntitlement?.allowed && !memberEntitlement.readOnly))
  );

  const runHealthCheck = useCallback(async () => {
    const seq = visitSeqRef.current;
    setChecking(true);
    try {
      const res = await checkPluginHealthApi(plugin.id);
      if (visitSeqRef.current !== seq) return;
      setHealth(res);
    } catch (err) {
      if (visitSeqRef.current !== seq) return;
      setHealth({
        ok: false,
        pluginId: plugin.id,
        online: false,
        kind: plugin.effectiveWorkspace?.kind ?? 'molds',
        latencyMs: 0,
        checkedAt: new Date().toISOString(),
        message: err instanceof Error ? err.message : '健康检查失败'
      });
    } finally {
      if (visitSeqRef.current === seq) {
        setChecking(false);
      }
    }
  }, [plugin.id, plugin.effectiveWorkspace?.kind]);

  useEffect(() => {
    setLocalProxyActive(false);
    setProxyEnableError(null);
  }, [plugin.id]);

  useEffect(() => {
    if (plugin.effectiveWorkspace?.useProxy && localProxyActive) {
      setLocalProxyActive(false);
    }
  }, [plugin.effectiveWorkspace?.useProxy, localProxyActive]);

  useEffect(() => {
    visitSeqRef.current += 1;
    autoWakeAttemptedRef.current = false;
    setHealth(null);
    setForceEmbed(false);
    setIframeLoaded(false);
    setBridgeFailed(false);
    setProxyEnableError(null);
    setCopiedStartCmd(false);
    setRestarting(false);
    setWaking(false);
    setRestartFeedback(null);
    if (restartTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    setActiveTab(hasDedicatedWorkspace ? 'workspace' : 'cards');
    if (isBuiltinWorkspace) {
      setHealth({
        ok: true,
        pluginId: plugin.id,
        online: true,
        kind: 'builtin',
        latencyMs: 0,
        checkedAt: new Date().toISOString(),
        message: '内置核心工作区就绪'
      });
      setChecking(false);
    } else {
      void runHealthCheck();
    }
  }, [plugin.id, resolvedWorkspaceSrc, hasDedicatedWorkspace, isBuiltinWorkspace, runHealthCheck]);

  // If an external service was offline when the user switched away, gently re-probe
  // upon returning. When already online/loaded, leave the live iframe completely untouched.
  useEffect(() => {
    const prevActive = wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (
      !prevActive &&
      isActive &&
      hasExternalWorkspace &&
      health !== null &&
      !health.online &&
      !forceEmbed &&
      !checking &&
      !restarting &&
      !waking
    ) {
      autoWakeAttemptedRef.current = false;
      void runHealthCheck();
    }
  }, [
    isActive,
    hasExternalWorkspace,
    health,
    forceEmbed,
    checking,
    restarting,
    waking,
    runHealthCheck
  ]);

  // Automatic one-shot local service wake-up on plugin open:
  // Only triggers when the loopback remote-url service is offline AND its target TCP port
  // is confirmed idle (so we never kill an unrelated process or loop-restart a broken server).
  useEffect(() => {
    if (
      !canAutoStartService ||
      checking ||
      waking ||
      restarting ||
      forceEmbed ||
      autoWakeAttemptedRef.current ||
      !health ||
      health.online ||
      health.portIdle !== true
    ) {
      return;
    }

    autoWakeAttemptedRef.current = true;
    const seq = visitSeqRef.current;
    setWaking(true);
    setRestartFeedback(null);

    void wakePluginServiceApi(plugin.id)
      .then((res) => {
        if (visitSeqRef.current !== seq) return;
        setHealth(res.health);
        if (res.health.online) {
          setForceEmbed(false);
          setBridgeFailed(false);
          setIframeLoaded(false);
          setIframeKey((k) => k + 1);
          if (res.woken && res.message) {
            setRestartFeedback({
              kind: 'success',
              text: res.message
            });
            if (typeof window !== 'undefined') {
              if (restartTimerRef.current !== null) {
                window.clearTimeout(restartTimerRef.current);
              }
              restartTimerRef.current = window.setTimeout(() => {
                setRestartFeedback((prev) => (prev?.kind === 'success' ? null : prev));
                restartTimerRef.current = null;
              }, 4500);
            }
          }
        } else if (res.action === 'skipped-port-occupied') {
          setRestartFeedback({
            kind: 'error',
            text: res.message
          });
        }
      })
      .catch((err) => {
        if (visitSeqRef.current !== seq) return;
        setRestartFeedback({
          kind: 'error',
          text: err instanceof Error ? err.message : '自动唤起插件本地服务失败'
        });
      })
      .finally(() => {
        if (visitSeqRef.current === seq) {
          setWaking(false);
        }
      });
  }, [
    canAutoStartService,
    checking,
    waking,
    restarting,
    forceEmbed,
    health,
    plugin.id
  ]);

  // Sandboxed `postMessage` Host Bridge:
  // - `local-bundle`: full scoped bridge (`theme.get`, `self.cards.*`, `kb.*`, `bus.*`, `jarvis.trigger`)
  // - `remote-url`: UI-only safe subset (`theme.get`, `jarvis.trigger`) so external web apps
  //   can trigger the unified Jarvis foundation without exposing any cards/KB/bus bridge surface.
  useEffect(() => {
    if ((!isLocalBundleWorkspace && !isRemoteUrlWorkspace) || typeof window === 'undefined') {
      return;
    }

    const remoteAllowedActions = new Set<PluginBridgeRequestMessage['action']>([
      'theme.get',
      'jarvis.trigger'
    ]);

    const handleBridgeJarvisTrigger = (payload: NormalizedJarvisTriggerPayload) => {
      if (!isActiveRef.current) return;
      if (onTriggerQuickPrompt) {
        onTriggerQuickPrompt({
          packId: payload.packId ?? plugin.id,
          packName: payload.packName ?? plugin.manifest.name,
          promptId: payload.promptId ?? 'bridge-jarvis',
          label: payload.label ?? '插件快捷触发',
          prompt: payload.prompt
        });
      } else {
        triggerJarvis(payload);
      }
    };

    const postToFrame = (payload: unknown) => {
      try {
        iframeRef.current?.contentWindow?.postMessage(payload, '*');
      } catch {
        // ignore detached iframe errors
      }
    };

    const onMessage = (event: MessageEvent) => {
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || event.source !== frameWin) return;
      const msg = event.data as Record<string, unknown> | null;
      if (!msg || typeof msg !== 'object' || msg.protocol !== PLUGIN_HOST_BRIDGE_PROTOCOL) {
        return;
      }
      if (msg.type === 'bridge:ready') {
        postToFrame(buildPluginBridgeInitPayload(plugin, pack, memberEntitlement));
        return;
      }
      if (
        msg.type === 'bridge:request' &&
        typeof msg.requestId === 'string' &&
        typeof msg.action === 'string'
      ) {
        void handlePluginBridgeRequest({
          plugin,
          pack,
          request: msg as unknown as PluginBridgeRequestMessage,
          memberEntitlement,
          onMutateCard: isMemberReadOnly ? undefined : onMutateCard,
          onTriggerJarvis: handleBridgeJarvisTrigger,
          ...(isRemoteUrlWorkspace ? { allowedActions: remoteAllowedActions } : {})
        }).then((reply) => {
          if (!reply.ok && isLocalBundleWorkspace) setBridgeFailed(true);
          postToFrame(reply);
        });
      }
    };

    window.addEventListener('message', onMessage);

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      observer = new MutationObserver(() => {
        postToFrame({
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:theme-changed',
          theme: readHostThemeSnapshot(plugin.manifest.accentToken)
        });
      });
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'data-color-mode']
      });
    }

    return () => {
      window.removeEventListener('message', onMessage);
      observer?.disconnect();
    };
  }, [
    isLocalBundleWorkspace,
    isRemoteUrlWorkspace,
    plugin,
    pack,
    memberEntitlement,
    isMemberReadOnly,
    onMutateCard,
    onTriggerQuickPrompt
  ]);

  useEffect(() => {
    if (!isLocalBundleWorkspace || !isMemberPlugin || !memberEntitlement) return;
    try {
      iframeRef.current?.contentWindow?.postMessage(
        {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:membership-changed',
          membership: {
            isMemberPlugin: true,
            accessTier: memberEntitlement.accessTier,
            entitled: memberEntitlement.allowed,
            readOnly: memberEntitlement.readOnly,
            reasonCode: memberEntitlement.reasonCode,
            message: memberEntitlement.message
          }
        },
        '*'
      );
    } catch {
      // ignore detached iframe
    }
  }, [isLocalBundleWorkspace, isMemberPlugin, memberEntitlement]);

  const handleEnableLanProxy = async () => {
    setEnablingProxy(true);
    setProxyEnableError(null);
    try {
      await updatePluginApi(plugin.id, { useProxy: true });
      setLocalProxyActive(true);
      setIframeLoaded(false);
      setIframeKey((k) => k + 1);
      onDataMutated?.();
    } catch (err) {
      setProxyEnableError(err instanceof Error ? err.message : '开启代理失败');
    } finally {
      setEnablingProxy(false);
    }
  };

  const handleCopyStartCommand = async () => {
    const cmd = plugin.effectiveWorkspace?.startCommandHint?.trim();
    if (!cmd) return;
    if (await copyTextToClipboard(cmd)) {
      setCopiedStartCmd(true);
      window.setTimeout(() => setCopiedStartCmd(false), 2000);
    }
  };

  const handleReloadFrame = useCallback(() => {
    setIframeLoaded(false);
    setIframeKey((k) => k + 1);
    setBridgeFailed(false);
    void runHealthCheck();
  }, [runHealthCheck]);

  useEffect(() => {
    return () => {
      if (restartTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
    };
  }, []);

  const handleRestartService = useCallback(async () => {
    if (restarting || waking || !canRestartService) return;
    autoWakeAttemptedRef.current = true;
    setRestarting(true);
    setRestartFeedback(null);
    try {
      const res = await restartPluginServiceApi(plugin.id);
      setHealth(res.health);
      setForceEmbed(false);
      setBridgeFailed(false);
      setIframeLoaded(false);
      setIframeKey((k) => k + 1);
      setRestartFeedback({
        kind: 'success',
        text: res.message || `「${plugin.manifest.name}」服务已重启`
      });
      if (typeof window !== 'undefined') {
        if (restartTimerRef.current !== null) {
          window.clearTimeout(restartTimerRef.current);
        }
        restartTimerRef.current = window.setTimeout(() => {
          setRestartFeedback((prev) => (prev?.kind === 'success' ? null : prev));
          restartTimerRef.current = null;
        }, 4500);
      }
    } catch (err) {
      setRestartFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : '重启插件本地服务失败'
      });
      void runHealthCheck();
    } finally {
      setRestarting(false);
    }
  }, [restarting, waking, canRestartService, plugin.id, plugin.manifest.name, runHealthCheck]);

  useEffect(() => {
    if (variant !== 'cabin') return;
    return subscribePluginQuickAction(
      plugin.id,
      (event) => {
        if (event.actionId === 'workspace:reload') {
          setActiveTab('workspace');
          handleReloadFrame();
        } else if (event.actionId === 'workspace:restart') {
          setActiveTab('workspace');
          void handleRestartService();
        } else if (event.actionId === 'workspace:toggle-cards' && canShowSummaryCards) {
          setActiveTab((prev) => (prev === 'cards' ? 'workspace' : 'cards'));
        } else if (event.actionId === 'workspace:show-workspace') {
          setActiveTab('workspace');
        }
      },
      { match: (actionId) => actionId.startsWith('workspace:') }
    );
  }, [
    variant,
    plugin.id,
    canShowSummaryCards,
    handleReloadFrame,
    handleRestartService
  ]);

  const isPendingAutoWake = Boolean(
    hasExternalWorkspace &&
      canAutoStartService &&
      !forceEmbed &&
      (waking ||
        (checking && health === null) ||
        (health !== null &&
          !health.online &&
          health.portIdle === true &&
          !autoWakeAttemptedRef.current))
  );

  const isOffline =
    hasExternalWorkspace &&
    !isPendingAutoWake &&
    health !== null &&
    !health.online &&
    !forceEmbed;

  const hasWorkspaceError = Boolean(
    !isPendingAutoWake &&
      (bridgeFailed ||
        health?.online === false ||
        health?.ok === false ||
        pack?.cards.some((card) => Boolean(card.error)) ||
        plugin.busDiagnostics?.webhookFailed)
  );

  const accentStyle = {
    '--cz-plugin-accent': `var(--cz-pack-${plugin.manifest.accentToken})`
  } as React.CSSProperties;
  const closeTools = toolsPopoverId
    ? { popoverTarget: toolsPopoverId, popoverTargetAction: 'hide' as const }
    : undefined;
  const isFullHeightWorkspace = Boolean(
    variant === 'cabin' &&
      toolsPopoverId &&
      activeTab === 'workspace' &&
      (hasExternalWorkspace ||
        (isBuiltinWorkspace && plugin.effectiveWorkspace?.builtinKey === 'obsidian-notes'))
  );

  return (
    <section
      className={`cz-plugin-host is-${variant}${toolsPopoverId && variant === 'cabin' ? ' is-embedded' : ''}${isFullHeightWorkspace ? ' is-full-height' : ''}`}
      style={accentStyle}
      aria-label={`${plugin.manifest.name}板块工作区`}
    >
      <div
        id={toolsPopoverId}
        popover={toolsPopoverId ? 'auto' : undefined}
        className={toolsPopoverId ? 'cz-plugin-tools' : 'cz-plugin-host-header'}
      >
        <div className="cz-plugin-host-identity">
          <PackMark
            id={plugin.id}
            icon={plugin.manifest.icon}
            iconAsset={plugin.manifest.iconAsset}
            name={plugin.manifest.name}
            description={plugin.manifest.description}
            size={variant === 'drawer' ? 'sm' : 'md'}
          />
          <div className="cz-plugin-host-titles">
            <div className="cz-plugin-host-title-row">
              {variant === 'cabin' ? (
                <h2>{plugin.manifest.name}</h2>
              ) : (
                <strong>{plugin.manifest.name}</strong>
              )}
              <span className="cz-plugin-mode-badge">{modeBadgeLabel(plugin)}</span>
              <span
                className={`cz-plugin-status-pill${
                  waking || checking
                    ? ' is-checking'
                    : health?.online
                      ? ' is-online'
                      : health
                        ? ' is-offline'
                        : ''
                }`}
                role="status"
              >
                {waking ? (
                  <>
                    <Loader2 size={12} className="cz-spin" aria-hidden="true" />
                    <span>唤起中</span>
                  </>
                ) : checking ? (
                  <>
                    <Loader2 size={12} className="cz-spin" aria-hidden="true" />
                    <span>探测中</span>
                  </>
                ) : health?.online ? (
                  <>
                    <CheckCircle2 size={12} aria-hidden="true" />
                    <span>
                      在线
                      {health.latencyMs > 0 ? ` · ${health.latencyMs}ms` : ''}
                    </span>
                  </>
                ) : health ? (
                  <>
                    <WifiOff size={12} aria-hidden="true" />
                    <span>离线</span>
                  </>
                ) : (
                  <>
                    <Plug size={12} aria-hidden="true" />
                    <span>待探测</span>
                  </>
                )}
              </span>
            </div>
            {(variant === 'cabin' || toolsPopoverId) && (
              <p className="cz-plugin-host-desc">
                {plugin.manifest.description}
                {plugin.lastIngestAt && (
                  <span className="cz-plugin-last-ingest">
                    · 最近同步 {new Date(plugin.lastIngestAt).toLocaleString('zh-CN')}
                  </span>
                )}
              </p>
            )}
          </div>
        </div>

        <div className="cz-plugin-host-actions">
          {!toolsPopoverId && restartFeedback && (
            <span
              className={`cz-plugin-restart-feedback is-${restartFeedback.kind}`}
              role={restartFeedback.kind === 'error' ? 'alert' : 'status'}
            >
              {restartFeedback.text}
            </span>
          )}
          {variant === 'cabin' && canShowSummaryCards && (
            <div className="cz-plugin-view-switch" role="tablist" aria-label="板块视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'workspace'}
                {...closeTools}
                className={`cz-btn cz-btn-compact${activeTab === 'workspace' ? ' is-active' : ''}`}
                onClick={() => setActiveTab('workspace')}
              >
                {isBuiltinWorkspace ? '核心工作区' : '外部系统'}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'cards'}
                {...closeTools}
                className={`cz-btn cz-btn-compact${activeTab === 'cards' ? ' is-active' : ''}`}
                onClick={() => setActiveTab('cards')}
              >
                <Layers3 size={13} aria-hidden="true" />
                <span>摘要卡片 ({pack?.cards.length ?? 0})</span>
              </button>
            </div>
          )}

          {hasExternalWorkspace && (
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={handleReloadFrame}
              {...closeTools}
              disabled={checking || restarting || waking}
              title="重新探测外部服务并刷新页面"
            >
              <RefreshCw size={13} className={checking ? 'cz-spin' : undefined} aria-hidden="true" />
              <span>刷新</span>
            </button>
          )}

          {canRestartService && (
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => void handleRestartService()}
              {...closeTools}
              disabled={restarting || waking}
              title={`重新启动「${plugin.manifest.name}」本地服务并刷新页面`}
            >
              {restarting || waking ? (
                <Loader2 size={13} className="cz-spin" aria-hidden="true" />
              ) : (
                <RotateCw size={13} aria-hidden="true" />
              )}
              <span>
                {waking
                  ? '自动唤起中…'
                  : restarting
                    ? '正在重启…'
                    : health?.online === false
                      ? '启动服务'
                      : '重新启动'}
              </span>
            </button>
          )}

          {openExternalHref && (
            <a
              className="cz-btn cz-btn-compact"
              href={openExternalHref}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink size={13} aria-hidden="true" />
              <span>{plugin.effectiveWorkspace?.openExternalLabel || '新窗口打开'}</span>
            </a>
          )}

          {!isOffline && !lanLoopbackMismatch && hasWorkspaceError && (
            <PluginRepairButton plugin={plugin} cards={pack?.cards} health={health}
              failure={bridgeFailed ? 'BRIDGE_FAILED' : health?.ok === false ? 'HEALTH_CHECK_FAILED' : undefined} />
          )}
          {onOpenPluginManager && (
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={onOpenPluginManager}
              {...closeTools}
              title="管理板块配置与数据推送 Token"
            >
              <Settings2 size={13} aria-hidden="true" />
              <span>板块设置</span>
            </button>
          )}

          {variant !== 'drawer' &&
            !isEncryptedLocalPlugin(plugin) &&
            (hasExternalWorkspace || activeTab === 'cards' || !hasDedicatedWorkspace) && (
            <PluginAiActionBar
              plugin={plugin}
              pack={pack}
              variant="toolbar"
              onTriggerQuickPrompt={onTriggerQuickPrompt}
            />
          )}
        </div>
      </div>

      {variant === 'cabin' && toolsPopoverId && restartFeedback && (
        <div
          className={`cz-plugin-restart-feedback cz-plugin-restart-toast is-${restartFeedback.kind}`}
          role={restartFeedback.kind === 'error' ? 'alert' : 'status'}
        >
          {restartFeedback.text}
        </div>
      )}

      {variant === 'cabin' &&
        toolsPopoverId &&
        activeTab === 'cards' &&
        hasDedicatedWorkspace && (
          <div className="cz-plugin-cabin-topbar">
            <button
              type="button"
              className="cz-btn cz-btn-compact cz-plugin-back"
              onClick={() => setActiveTab('workspace')}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              返回{plugin.effectiveNavLabel}
            </button>
          </div>
        )}
      {isMemberReadOnly && memberEntitlement && (
        <div className="cz-member-readonly-banner" role="status">
          <div className="cz-member-readonly-copy">
            <Crown size={15} aria-hidden="true" />
            <span>
              <strong>当前为只读查看模式</strong> · {memberEntitlement.message}（历史记录已完整保留，续费或登录后可恢复全部交互与云端能力）
            </span>
          </div>
          {onOpenMemberAccess && (
            <button
              type="button"
              className="cz-btn cz-btn-compact is-primary"
              onClick={() =>
                onOpenMemberAccess({
                  mode: memberEntitlement.reasonCode === 'LOGIN_REQUIRED' ? 'login' : 'upgrade',
                  targetPlugin: {
                    id: plugin.id,
                    name: plugin.manifest.name,
                    accessTier: effectiveMemberTier
                  }
                })
              }
            >
              {memberEntitlement.reasonCode === 'LOGIN_REQUIRED'
                ? '登录会员账号'
                : '续费 / 领 3 天体验'}
            </button>
          )}
        </div>
      )}

      {activeTab === 'cards' && pack && !hideSummaryCardsView && (
        <div className="cz-plugin-cards-view">
          {pack.cards.map((card) => (
            <section key={card.id} className="cz-plugin-summary-card">
              <div className="cz-plugin-summary-card-head">
                <h3>{card.title}</h3>
                {card.subtitle && <p>{card.subtitle}</p>}
              </div>
              <MoldRenderer
                packId={pack.manifest.id}
                card={card}
                compact={false}
                onToggleItem={isMemberReadOnly ? undefined : onToggleItem}
                onMutateCard={isMemberReadOnly ? undefined : onMutateCard}
                actionContext={actionContext}
              />
            </section>
          ))}
        </div>
      )}

      {hasDedicatedWorkspace ? (
        <div
          className={`cz-plugin-workspace-layer${
            activeTab === 'workspace' ? ' is-active' : ' is-inactive'
          }`}
          aria-hidden={activeTab !== 'workspace' || undefined}
          inert={activeTab !== 'workspace' || undefined}
          style={activeTab === 'workspace' ? undefined : { visibility: 'hidden' }}
        >
          {isBuiltinWorkspace && plugin.effectiveWorkspace?.builtinKey === 'obsidian-notes' ? (
            <Suspense
              fallback={
                <div className="cz-plugin-stage">
                  <div className="cz-plugin-frame-loading" aria-live="polite">
                    <Loader2 size={18} className="cz-spin" aria-hidden="true" />
                    <span>正在唤醒 Obsidian 笔记工作区…</span>
                  </div>
                </div>
              }
            >
              <LazyObsidianWorkspace
                plugin={plugin}
                variant={variant}
                isActive={isActive && activeTab === 'workspace'}
                sseTick={obsidianTick}
                onAskInChat={onAskInChat}
                onTriggerQuickPrompt={onTriggerQuickPrompt}
                onOpenConnectors={onOpenConnectors}
                onOpenPluginManager={onOpenPluginManager}
                onDataMutated={onDataMutated}
              />
            </Suspense>
          ) : isBuiltinWorkspace && plugin.effectiveWorkspace?.builtinKey === 'pomodoro-timer' ? (
            <Suspense
              fallback={
                <div className="cz-plugin-stage">
                  <div className="cz-plugin-frame-loading" aria-live="polite">
                    <Loader2 size={18} className="cz-spin" aria-hidden="true" />
                    <span>正在加载番茄专注工作区…</span>
                  </div>
                </div>
              }
            >
              <LazyPomodoroWorkspace
                plugin={plugin}
                pack={pack}
                variant={variant}
                onMutateCard={onMutateCard}
                onOpenNotifications={onOpenNotifications}
                onTriggerQuickPrompt={onTriggerQuickPrompt}
              />
            </Suspense>
          ) : isBuiltinWorkspace && plugin.effectiveWorkspace?.builtinKey === 'energy-lab' ? (
            <Suspense
              fallback={
                <div className="cz-plugin-stage">
                  <div className="cz-plugin-frame-loading" aria-live="polite">
                    <Loader2 size={18} className="cz-spin" aria-hidden="true" />
                    <span>正在加载健康与精力运动打卡工作区…</span>
                  </div>
                </div>
              }
            >
              <LazyEnergyLabWorkspace
                plugin={plugin}
                pack={pack}
                variant={variant}
                energyTick={energyTick}
                onDataMutated={onDataMutated}
                onTriggerQuickPrompt={onTriggerQuickPrompt}
              />
            </Suspense>
          ) : isBuiltinWorkspace && plugin.effectiveWorkspace?.builtinKey === 'memo-board' ? (
            <Suspense
              fallback={
                <div className="cz-plugin-stage">
                  <div className="cz-plugin-frame-loading" aria-live="polite">
                    <Loader2 size={18} className="cz-spin" aria-hidden="true" />
                    <span>正在加载备忘录工作区…</span>
                  </div>
                </div>
              }
            >
              <LazyMemoWorkspace
                plugin={plugin}
                pack={pack}
                variant={variant}
                isActive={isActive && activeTab === 'workspace'}
                onMutateCard={onMutateCard}
                onOpenNotifications={onOpenNotifications}
                onTriggerQuickPrompt={onTriggerQuickPrompt}
                actionContext={actionContext}
              />
            </Suspense>
          ) : isBuiltinWorkspace && plugin.effectiveWorkspace?.builtinKey === 'local-vault' ? (
            <VaultCabin
              sessionToken={vaultSessionToken}
              vaultTick={vaultTick}
              variant={variant}
              isActive={isActive && activeTab === 'workspace'}
              onSessionTokenChange={onVaultSessionTokenChange ?? (() => undefined)}
            />
          ) : isBuiltinWorkspace && plugin.effectiveWorkspace?.builtinKey === 'local-ledger' ? (
            <Suspense
              fallback={
                <div className="cz-plugin-stage">
                  <div className="cz-plugin-frame-loading" aria-live="polite">
                    <Loader2 size={18} className="cz-spin" aria-hidden="true" />
                    <span>正在加载加密记账本工作区…</span>
                  </div>
                </div>
              }
            >
              <LazyLedgerCabin
                sessionToken={vaultSessionToken}
                vaultTick={vaultTick}
                variant={variant}
                onSessionTokenChange={onVaultSessionTokenChange ?? (() => undefined)}
                onBillsPolicySync={onBillsPolicySync}
              />
            </Suspense>
          ) : hasExternalWorkspace && resolvedWorkspaceSrc ? (
            <div className="cz-plugin-stage">
              {lanLoopbackMismatch && !forceEmbed ? (
                <div className="cz-plugin-offline-card" role="status">
                  <div className="cz-plugin-offline-icon" aria-hidden="true">
                    <Plug size={26} />
                  </div>
                  <h3>局域网访问需开启同源代理</h3>
                  <p className="cz-plugin-offline-msg">
                    当前正通过局域网打开工作台，该插件地址指向电脑本机（<code>{plugin.externalUrl}</code>），手机或其他设备直接访问会被拦截。开启工作台同源代理即可在当前设备正常加载。
                  </p>
                  {proxyEnableError && (
                    <p className="cz-plugin-offline-hint">{proxyEnableError}</p>
                  )}
                  <div className="cz-plugin-offline-actions">
                    <PluginRepairButton plugin={plugin} cards={pack?.cards} health={health} failure="LAN_PROXY" />
                    <button
                      type="button"
                      className="cz-btn is-primary"
                      onClick={() => void handleEnableLanProxy()}
                      disabled={enablingProxy}
                    >
                      {enablingProxy ? (
                        <Loader2 size={14} className="cz-spin" aria-hidden="true" />
                      ) : (
                        <Plug size={14} aria-hidden="true" />
                      )}
                      <span>{enablingProxy ? '正在开启代理…' : '开启局域网代理并加载'}</span>
                    </button>
                    {hasCards && variant === 'cabin' && (
                      <button
                        type="button"
                        className="cz-btn"
                        onClick={() => setActiveTab('cards')}
                      >
                        查看已同步的摘要卡片
                      </button>
                    )}
                  </div>
                </div>
              ) : isPendingAutoWake ? (
                <div className="cz-plugin-offline-card cz-plugin-waking-card" role="status" aria-live="polite">
                  <div className="cz-plugin-offline-icon is-waking" aria-hidden="true">
                    <Loader2 size={26} className="cz-spin" />
                  </div>
                  <h3>
                    {waking
                      ? `正在自动唤起「${plugin.manifest.name}」…`
                      : `正在探测「${plugin.manifest.name}」连接状态…`}
                  </h3>
                  <p className="cz-plugin-offline-msg">
                    {waking
                      ? `检测到本地端口${health?.port ? ` ${health.port} ` : ' '}空闲，正在自动启动外部工作台并在就绪后自动加载。`
                      : '正在确认本地服务状态，如未启动且端口空闲将自动唤起。'}
                  </p>
                  {plugin.externalUrl && (
                    <code className="cz-plugin-offline-url">{plugin.externalUrl}</code>
                  )}
                </div>
              ) : isOffline ? (
                <div className="cz-plugin-offline-card" role="status">
                  <div className="cz-plugin-offline-icon" aria-hidden="true">
                    <AlertTriangle size={26} />
                  </div>
                  <h3>{isLocalBundleWorkspace ? '本地插件入口不可用' : '外部服务当前未启动或不可达'}</h3>
                  <p className="cz-plugin-offline-msg">
                    {health?.message || '无法连接到外部服务'}
                  </p>
                  {!restartFeedback &&
                    canAutoStartService &&
                    health?.portIdle === false &&
                    health?.port && (
                      <p className="cz-plugin-offline-hint">
                        检测到端口 {health.port} 当前已被占用，已跳过自动唤起以免影响现有进程；如确认需要重启，请手动点击「重新启动」。
                      </p>
                    )}
                  {plugin.effectiveWorkspace?.offlineHint && (
                    <p className="cz-plugin-offline-hint">
                      提示：{plugin.effectiveWorkspace.offlineHint}
                    </p>
                  )}
                  {plugin.effectiveWorkspace?.startCommandHint && (
                    <div className="cz-plugin-offline-start-cmd">
                      <code className="cz-plugin-offline-url">
                        {plugin.effectiveWorkspace.startCommandHint}
                      </code>
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact"
                        onClick={() => void handleCopyStartCommand()}
                      >
                        {copiedStartCmd ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                        <span>{copiedStartCmd ? '已复制启动命令' : '复制启动命令'}</span>
                      </button>
                    </div>
                  )}
                  {plugin.externalUrl && !plugin.effectiveWorkspace?.startCommandHint && (
                    <code className="cz-plugin-offline-url">{plugin.externalUrl}</code>
                  )}
                  {restartFeedback?.kind === 'error' && (
                    <p className="cz-plugin-offline-hint is-error" role="alert">
                      {restartFeedback.text}
                    </p>
                  )}
                  <div className="cz-plugin-offline-actions">
                    {canRestartService && (
                      <button
                        type="button"
                        className="cz-btn is-primary"
                        onClick={() => void handleRestartService()}
                        disabled={restarting}
                      >
                        {restarting ? (
                          <Loader2 size={14} className="cz-spin" aria-hidden="true" />
                        ) : (
                          <RotateCw size={14} aria-hidden="true" />
                        )}
                        <span>{restarting ? '正在启动服务…' : '一键启动服务'}</span>
                      </button>
                    )}
                    <PluginRepairButton plugin={plugin} cards={pack?.cards} health={health} />
                    <button
                      type="button"
                      className={canRestartService ? 'cz-btn' : 'cz-btn is-primary'}
                      onClick={() => void runHealthCheck()}
                      disabled={checking || restarting}
                    >
                      {checking ? (
                        <Loader2 size={14} className="cz-spin" aria-hidden="true" />
                      ) : (
                        <RefreshCw size={14} aria-hidden="true" />
                      )}
                      <span>重新探测连接</span>
                    </button>
                    <button
                      type="button"
                      className="cz-btn"
                      onClick={() => setForceEmbed(true)}
                    >
                      仍然尝试加载页面
                    </button>
                    {hasCards && variant === 'cabin' && (
                      <button
                        type="button"
                        className="cz-btn"
                        onClick={() => setActiveTab('cards')}
                      >
                        查看已同步的摘要卡片
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  {!iframeLoaded && (
                    <div className="cz-plugin-frame-loading" aria-live="polite">
                      <Loader2 size={18} className="cz-spin" aria-hidden="true" />
                      <span>正在加载「{plugin.manifest.name}」工作区…</span>
                    </div>
                  )}
                  <iframe
                    ref={iframeRef}
                    key={`${plugin.id}:${resolvedWorkspaceSrc}:${iframeKey}`}
                    className={`cz-plugin-iframe${iframeLoaded ? ' is-loaded' : ''}`}
                    src={resolvedWorkspaceSrc}
                    title={`${plugin.manifest.name} 外部工作区`}
                    sandbox={sandboxAttr}
                    referrerPolicy="no-referrer"
                    onLoad={() => {
                      setIframeLoaded(true);
                      if (isLocalBundleWorkspace) {
                        try {
                          iframeRef.current?.contentWindow?.postMessage(
                            buildPluginBridgeInitPayload(plugin, pack),
                            '*'
                          );
                        } catch {
                          // ignore
                        }
                      }
                    }}
                  />
                </>
              )}
            </div>
          ) : null}
        </div>
      ) : (
        !(activeTab === 'cards' && pack && !hideSummaryCardsView) && (
          <div className="cz-plugin-offline-card">
            <p>该板块当前未配置独立外部工作区页面，请在「摘要卡片」或工作台首页查看同步数据。</p>
          </div>
        )
      )}
    </section>
  );
};
