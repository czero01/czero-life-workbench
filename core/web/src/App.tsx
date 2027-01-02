import { STUDIO_THEME_ID } from '../../schema/appearance.js';
import type { ColorMode } from '../../schema/layout.js';
import type { ChecklistPayload } from '../../schema/molds.js';
import { evaluateMemberEntitlementFromStatus } from '../../member/entitlement.js';
import {
  hasDedicatedPluginWorkspace,
  isMemberPluginId,
  resolvePluginAccessTier,
  type PluginNavSlot,
  type ResolvedPlugin
} from '../../schema/plugin.js';
import type { ResolvedPack } from '../../schema/workbench.js';
import {
  resolvePrimaryPluginAiWritePrompt,
  resolvePrimaryPluginQuickPrompt
} from '../../prompts/plugin-ai-prompts.js';
import { generateSafeId, type MoldActionContext } from '../../molds/types.js';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ThemeProvider } from '../../theme-runtime/index.js';
import { AutopilotMcpHub } from './components/AutopilotMcpHub.js';
import { BentoGrid } from './components/BentoGrid.js';
import { cabinOrigin, transitionCabin, type CabinOrigin } from './components/cabinMotion.js';
import { ConnectorsHub } from './components/ConnectorsHub.js';
import { isConnectorTemporarilyDelisted } from './components/connectorVisibility.js';
import { DeepCabinDrawer } from './components/DeepCabinDrawer.js';
import { FirstRunTourModal } from './components/FirstRunTourModal.js';
import { JarvisChatDrawer } from './components/JarvisChatDrawer.js';
import { KbDocReaderDrawer } from './components/KbDocReaderDrawer.js';
import { KnowledgeExplorer } from './components/KnowledgeExplorer.js';
import { LanQrModal } from './components/LanQrModal.js';
import {
  MemberAccessModal,
  type MemberModalMode,
  type MemberModalTargetPlugin
} from './components/MemberAccessModal.js';
import { PackManagerDrawer } from './components/PackManagerDrawer.js';
import {
  PluginContextMenu,
  type PluginContextMenuTarget
} from './components/PluginContextMenu.js';
import { PluginWorkspaceHost } from './components/PluginWorkspaceHost.js';
import {
  NicknameEditModal,
  ProfileAppearanceModal,
  TopBar
} from './components/TopBar.js';
import type { FeishuSyncBadgeSummary } from './components/FeishuSyncPanel.js';
import { NotificationToastHost } from './components/NotificationToastHost.js';
import {
  installDesktopExternalLinkInterceptor,
  startClientActivityHeartbeat
} from './utils/desktopBridge.js';
import { UpdateNoticeBanner } from './components/UpdateNoticeBanner.js';
import { ZeroBarrierOnboardingModal } from './components/ZeroBarrierOnboardingModal.js';
import {
  restartPluginServiceApi,
  updatePluginApi
} from './hooks/usePluginApi.js';
import {
  fetchFeishuSyncStatus,
  type FeishuSyncStatusSnapshot
} from './hooks/useFeishuSyncApi.js';
import {
  fetchMemberStatus,
  type MemberStatusResponse
} from './hooks/useMemberApi.js';
import {
  fetchUpdaterStatus,
  type UpdaterStatusResponse
} from './hooks/useUpdaterApi.js';
import {
  copyTextToClipboard,
  fetchConnectors,
  fetchKbStats
} from './hooks/useV2Api.js';
import { lockVault } from './hooks/useVaultApi.js';
import { useMobileLayout } from './hooks/useMobileLayout.js';
import {
  useWorkbench,
  type SpaceResetOptions
} from './hooks/useWorkbench.js';
import {
  CORE_LEDGER_PLUGIN_ID,
  CORE_VAULT_PLUGIN_ID,
  LEDGER_PLUGIN_CABIN_ID,
  extractPluginIdFromCabin,
  type AttachedKbSnippet,
  type CabinId,
  type CliAdapterId
} from './types/v2.js';
import {
  isKnownHashRoute,
  parseHashRoute,
  readCurrentHashRoute,
  serializeHashRoute,
  writeWindowHash,
  type HashSettingsAnchor
} from './utils/hashRoute.js';
import {
  type NormalizedJarvisTriggerPayload,
  type PendingJarvisPrompt,
  normalizeJarvisTriggerPayload,
  subscribeJarvisTrigger
} from './utils/jarvisTrigger.js';
import { dispatchPluginQuickAction } from './utils/pluginQuickAction.js';

export const App: React.FC = () => {
  const {
    snapshot,
    loading,
    error,
    liveConnected,
    v2Events,
    latestNotificationAlert,
    refresh,
    toggleChecklistItem,
    upsertCardData,
    updateLayout,
    resetSpace,
    fetchLanInfo
  } = useWorkbench();

  const initialRoute = useMemo(() => readCurrentHashRoute(), []);
  const hashSyncModeRef = useRef<'push' | 'replace'>('replace');

  // Cabin Navigation (including decoupled local-only Vault & Ledger plugins and dynamic plugin cabins)
  const [activeCabin, setActiveCabin] = useState<CabinId>(() => initialRoute.cabin);
  // Append-only keep-alive cache of visited top-level cabins (never reordered so iframes never reload).
  const [visitedCabins, setVisitedCabins] = useState<CabinId[]>(() => [initialRoute.cabin]);
  const [cacheEpoch, setCacheEpoch] = useState(0);
  const cabinScrollYRef = useRef<Map<CabinId, number>>(new Map());
  const activeCabinRef = useRef<CabinId>(activeCabin);
  activeCabinRef.current = activeCabin;
  const hasRestoredInitialScrollRef = useRef(false);
  const [settingsAnchor, setSettingsAnchor] = useState<HashSettingsAnchor | null>(
    () => initialRoute.settingsAnchor ?? null
  );
  const [feishuSyncSummary, setFeishuSyncSummary] = useState<FeishuSyncBadgeSummary | null>(null);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const lastCountedAlertIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!latestNotificationAlert || lastCountedAlertIdRef.current === latestNotificationAlert.id) {
      return;
    }
    lastCountedAlertIdRef.current = latestNotificationAlert.id;
    if (activeCabin !== 'autopilot' || settingsAnchor !== 'notifications') {
      setUnreadNotificationsCount((prev) => prev + 1);
    }
  }, [latestNotificationAlert, activeCabin, settingsAnchor]);
  const toFeishuBadgeSummary = useCallback((snap: FeishuSyncStatusSnapshot): FeishuSyncBadgeSummary => ({
    configured: snap.configured,
    authorized: snap.authorized,
    enabled: snap.config.enabled,
    inFlight: snap.inFlight,
    tokenState: snap.token.state,
    syncState: snap.sync.state,
    isDirty: snap.sync.isDirty,
    hasConflict: Boolean(snap.sync.conflict),
    syncedBytes: snap.storage.syncedBytes,
    lastSyncAt: snap.sync.lastSyncAt
  }), []);
  const handleFeishuSyncSnapshot = useCallback(
    (snap: FeishuSyncStatusSnapshot) => {
      setFeishuSyncSummary(toFeishuBadgeSummary(snap));
    },
    [toFeishuBadgeSummary]
  );

  useEffect(() => {
    let cancelled = false;
    void fetchFeishuSyncStatus()
      .then((snap) => {
        if (!cancelled) {
          setFeishuSyncSummary(toFeishuBadgeSummary(snap));
        }
      })
      .catch(() => {
        // Silently ignore when Feishu sync is unavailable or in demo mode
      });
    return () => {
      cancelled = true;
    };
  }, [v2Events.sync, toFeishuBadgeSummary]);

  const [updaterInfo, setUpdaterInfo] = useState<UpdaterStatusResponse | null>(null);
  useEffect(() => {
    return installDesktopExternalLinkInterceptor();
  }, []);
  useEffect(() => {
    return startClientActivityHeartbeat({
      isBusy: () => ({
        voiceActive: Boolean(
          (window as unknown as { __CZERO_VOICE_ACTIVE__?: boolean }).__CZERO_VOICE_ACTIVE__
        )
      })
    });
  }, []);
  useEffect(() => {
    let cancelled = false;
    void fetchUpdaterStatus().then((res) => {
      if (!cancelled && res) {
        setUpdaterInfo(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [v2Events.updater, v2Events.member]);

  const [memberInfo, setMemberInfo] = useState<MemberStatusResponse | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetchMemberStatus().then((res) => {
      if (!cancelled && res) {
        setMemberInfo(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [v2Events.member]);

  const [memberModal, setMemberModal] = useState<{
    open: boolean;
    mode: MemberModalMode;
    targetPlugin?: MemberModalTargetPlugin | null;
  }>({ open: false, mode: 'login', targetPlugin: null });
  const [pendingAutoInstallPluginId, setPendingAutoInstallPluginId] = useState<string | null>(null);

  const openMemberAccessModal = useCallback(
    (opts: { mode: MemberModalMode; targetPlugin?: MemberModalTargetPlugin }) => {
      setMemberModal({
        open: true,
        mode: opts.mode,
        targetPlugin: opts.targetPlugin ?? null
      });
    },
    []
  );
  // Shared in-memory-only master-password session token for core-vault & core-ledger (NEVER persisted)
  const [vaultSessionToken, setVaultSessionToken] = useState<string | null>(null);
  const [billsAiSummary, setBillsAiSummary] = useState<{
    billsCount: number;
    allowAiRead: boolean;
  }>({ billsCount: 0, allowAiRead: false });

  useEffect(() => {
    if (!vaultSessionToken) {
      setBillsAiSummary({ billsCount: 0, allowAiRead: false });
    }
  }, [vaultSessionToken]);
  const mobile = useMobileLayout();

  const navigate = useCallback(
    (
      target: CabinId | HashSettingsAnchor,
      source?: HTMLElement
    ) => {
      const isSettings = target === 'feishu-sync' || target === 'notifications' ||
        target === 'settings/agents' || target === 'settings/system';
      const cabin: CabinId = isSettings ? 'autopilot' : target;
      const nextAnchor = isSettings ? target : null;
      const origin = !mobile && source && cabin !== activeCabin ? cabinOrigin(source) : undefined;
      if (cabin !== activeCabin) {
        cabinScrollYRef.current.set(activeCabin, window.scrollY);
      }
      transitionCabin(origin, 'navigate', () => {
        hashSyncModeRef.current = 'push';
        setSettingsAnchor(nextAnchor);
        if (target === 'notifications') {
          setUnreadNotificationsCount(0);
        }
        setPackManager(null);
        setSelectedCabin(null);
        setActiveCabin(cabin);
      });
    },
    [activeCabin, mobile]
  );

  // Existing v1 drawers & modals
  const [selectedCabin, setSelectedCabin] = useState<{
    packId: string;
    cardId?: string;
    origin?: CabinOrigin;
  } | null>(() =>
    initialRoute.packDrawer
      ? {
          packId: initialRoute.packDrawer.packId,
          ...(initialRoute.packDrawer.cardId ? { cardId: initialRoute.packDrawer.cardId } : {})
        }
      : null
  );

  const selectedCabinOpenRef = useRef(Boolean(selectedCabin));
  selectedCabinOpenRef.current = Boolean(selectedCabin);

  // Continuously track window.scrollY for the active cabin (so Back/Forward also restores exact position).
  useEffect(() => {
    const onScroll = () => {
      if (selectedCabinOpenRef.current) return;
      cabinScrollYRef.current.set(activeCabinRef.current, window.scrollY);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Restore saved window.scrollY whenever switching between kept-alive cabins.
  useLayoutEffect(() => {
    if (!hasRestoredInitialScrollRef.current) {
      hasRestoredInitialScrollRef.current = true;
      return;
    }
    const savedY = cabinScrollYRef.current.get(activeCabin) ?? 0;
    if (window.scrollY !== savedY && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: savedY, behavior: 'instant' });
    }
  }, [activeCabin]);

  function openCabin(packId: string, cardId?: string, source?: HTMLElement) {
    // If clicking a primary-nav plugin (or a plugin already alive in full-screen cabin)
    // from Bento or sidebar, jump straight to its live full-screen workspace cabin.
    const matchedPlugin = snapshot?.plugins?.find(
      (p) => p.id === packId && p.enabled
    );
    const pluginCabinKey: CabinId = `plugin:${packId}`;
    const alreadyLiveFullScreen =
      Boolean(matchedPlugin && hasDedicatedPluginWorkspace(matchedPlugin)) &&
      visitedCabins.includes(pluginCabinKey);
    if (
      !selectedCabin &&
      matchedPlugin &&
      hasDedicatedPluginWorkspace(matchedPlugin) &&
      (matchedPlugin.effectiveNav === 'primary' || alreadyLiveFullScreen)
    ) {
      navigate(pluginCabinKey, source);
      return;
    }

    if (selectedCabin?.packId === packId && selectedCabin.cardId === cardId) return;
    const rawOrigin = source && cabinOrigin(source);
    if (selectedCabin) {
      const origin = rawOrigin && selectedCabin.origin
        ? { ...rawOrigin, gutter: selectedCabin.origin.gutter }
        : rawOrigin ?? selectedCabin.origin;
      hashSyncModeRef.current = 'push';
      setPackManager(null);
      setSelectedCabin({ packId, cardId, origin });
      return;
    }
    transitionCabin(rawOrigin, 'open', () => {
      hashSyncModeRef.current = 'push';
      setPackManager(null);
      setSelectedCabin({ packId, cardId, origin: rawOrigin });
    });
  }

  const [lanModalOpen, setLanModalOpen] = useState(false);
  const [packManager, setPackManager] = useState<{ targetId?: string } | null>(
    () => initialRoute.packManager ?? null
  );
  const openPackManager = useCallback((targetId?: string) => {
    hashSyncModeRef.current = 'push';
    setSelectedCabin(null);
    setPackManager(targetId ? { targetId } : {});
  }, []);
  const closePackManager = useCallback(() => {
    hashSyncModeRef.current = 'push';
    setPackManager(null);
  }, []);
  const closeSelectedCabin = useCallback(() => {
    hashSyncModeRef.current = 'push';
    setSelectedCabin(null);
  }, []);
  const [nicknameModalOpen, setNicknameModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);

  // v2 Onboarding Tour, Zero-Barrier AI Onboarding Studio, Chat Drawer, Doc Reader & Cross-Cabin handoffs
  const [tourOpen, setTourOpen] = useState(() => initialRoute.overlay === 'tour');
  const [onboardingOpen, setOnboardingOpen] = useState(
    () =>
      initialRoute.overlay === 'onboarding' ||
      new URLSearchParams(window.location.search).get('onboarding') === '1'
  );
  const [onboardingStep, setOnboardingStep] = useState<1 | 2 | 3>(1);
  const zeroBarrierAutoLaunchedRef = useRef(false);
  const quickPromptSeqRef = useRef(initialRoute.jarvisTrigger ? 1 : 0);
  const [chatOpen, setChatOpen] = useState(() => initialRoute.overlay === 'jarvis');
  const [pendingChatPrompt, setPendingChatPrompt] = useState<PendingJarvisPrompt | null>(() =>
    initialRoute.jarvisTrigger
      ? {
          id: 1,
          prompt: initialRoute.jarvisTrigger.prompt,
          label:
            initialRoute.jarvisTrigger.packName && initialRoute.jarvisTrigger.label
              ? `${initialRoute.jarvisTrigger.packName} · ${initialRoute.jarvisTrigger.label}`
              : initialRoute.jarvisTrigger.label ?? initialRoute.jarvisTrigger.packName,
          packId: initialRoute.jarvisTrigger.packId,
          packName: initialRoute.jarvisTrigger.packName,
          promptId: initialRoute.jarvisTrigger.promptId,
          mode: initialRoute.jarvisTrigger.mode,
          source: initialRoute.jarvisTrigger.source
        }
      : null
  );
  const [preferredChatAdapter, setPreferredChatAdapter] = useState<CliAdapterId | null>(null);
  const [attachedSnippets, setAttachedSnippets] = useState<AttachedKbSnippet[]>([]);
  const [activeKbDocId, setActiveKbDocId] = useState<string | null>(null);
  const [initialWizardConnectorId, setInitialWizardConnectorId] = useState<string | null>(null);
  const [externalKbQuery, setExternalKbQuery] = useState<string | null>(null);

  // Shared cross-cabin navigation states
  const [knowledgeConnectorFilter, setKnowledgeConnectorFilter] = useState<string | null>(null);
  const [pendingConnectorId, setPendingConnectorId] = useState<string | null>(null);

  // Shell status state
  const [reviewBusy, setReviewBusy] = useState(false);
  const [shellToast, setShellToast] = useState<string | null>(null);
  const shellToastTimerRef = useRef<number | null>(null);

  const showShellToast = useCallback((message: string) => {
    setShellToast(message);
    if (shellToastTimerRef.current !== null) {
      window.clearTimeout(shellToastTimerRef.current);
    }
    shellToastTimerRef.current = window.setTimeout(() => {
      setShellToast(null);
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (shellToastTimerRef.current !== null) {
        window.clearTimeout(shellToastTimerRef.current);
      }
    };
  }, []);

  // Live v2 summary badges (deduplicated so SSE bursts don't spam /api/kb/stats)
  const [kbDocCount, setKbDocCount] = useState<number | undefined>(undefined);
  const [connectorsConfiguredCount, setConnectorsConfiguredCount] = useState<number | undefined>(
    undefined
  );
  const [localV2Revision, setLocalV2Revision] = useState(0);
  const badgeFetchInFlightRef = useRef<Promise<void> | null>(null);

  const refreshV2Badges = useCallback(async () => {
    if (badgeFetchInFlightRef.current) {
      return badgeFetchInFlightRef.current;
    }
    const task = Promise.allSettled([fetchKbStats(), fetchConnectors()])
      .then(([kbRes, connRes]) => {
        if (kbRes.status === 'fulfilled') {
          setKbDocCount(kbRes.value.totalDocuments);
        }
        if (connRes.status === 'fulfilled') {
          const list = connRes.value.connectors;
          const visibleConfigured =
            Array.isArray(list) && list.length > 0
              ? list.filter((c) => !isConnectorTemporarilyDelisted(c.id) && c.configured).length
              : connRes.value.healthSummary.configuredCount;
          setConnectorsConfiguredCount(visibleConfigured);
        }
      })
      .finally(() => {
        badgeFetchInFlightRef.current = null;
      });
    badgeFetchInFlightRef.current = task;
    return task;
  }, []);

  const hasSnapshot = Boolean(snapshot);
  useEffect(() => {
    if (!hasSnapshot) return;
    void refreshV2Badges();
  }, [hasSnapshot, v2Events.kb, v2Events.connectors, localV2Revision, refreshV2Badges]);

  const openZeroBarrierOnboarding = useCallback((initialStep: 1 | 2 | 3 = 1) => {
    setTourOpen(false);
    setChatOpen(false);
    setOnboardingStep(initialStep);
    setOnboardingOpen(true);
  }, []);

  const shouldAutoLaunchZeroBarrier = Boolean(
    snapshot &&
      activeCabin === 'desk' &&
      snapshot.profile.onboarding?.autoLaunchZeroBarrier === true &&
      !snapshot.profile.onboarding?.zeroBarrierCompleted &&
      !snapshot.profile.onboarding?.zeroBarrierDismissedAt &&
      !snapshot.profile.onboarding?.completed &&
      !snapshot.profile.onboarding?.dismissedAt
  );

  useEffect(() => {
    if (!shouldAutoLaunchZeroBarrier) return;
    if (zeroBarrierAutoLaunchedRef.current) return;
    zeroBarrierAutoLaunchedRef.current = true;
    setTourOpen(false);
    setChatOpen(false);
    setOnboardingStep(1);
    setOnboardingOpen(true);
  }, [shouldAutoLaunchZeroBarrier]);

  const handleCloseZeroBarrierOnboarding = useCallback(
    (meta?: { completed?: boolean }) => {
      setOnboardingOpen(false);
      const currentOnboarding = snapshot?.profile.onboarding;
      const shouldPersist = Boolean(
        meta?.completed || currentOnboarding?.autoLaunchZeroBarrier
      );
      if (!shouldPersist) return;

      const nowIso = new Date().toISOString();
      void updateLayout({
        profilePatch: {
          onboarding: {
            ...(currentOnboarding ?? {}),
            autoLaunchZeroBarrier: false,
            zeroBarrierDismissedAt: nowIso,
            ...(meta?.completed ? { zeroBarrierCompleted: true } : {})
          }
        }
      }).catch(() => {
        // Gracefully ignore persistence failures so closing the modal never blocks UI
      });
    },
    [snapshot?.profile.onboarding, updateLayout]
  );

  const applyJarvisTrigger = useCallback((payload: NormalizedJarvisTriggerPayload) => {
    hashSyncModeRef.current = 'push';
    setSelectedCabin(null);
    setPackManager(null);
    setTourOpen(false);
    setOnboardingOpen(false);
    if (payload.snippets && payload.snippets.length > 0) {
      setAttachedSnippets((prev) => {
        const next = [...prev];
        for (const snippet of payload.snippets ?? []) {
          if (!next.some((s) => s.docId === snippet.docId)) {
            next.push(snippet);
          }
        }
        return next;
      });
      setActiveKbDocId(null);
    }
    const displayLabel =
      payload.packName && payload.label
        ? `${payload.packName} · ${payload.label}`
        : payload.label ?? payload.packName;
    setPendingChatPrompt({
      id: ++quickPromptSeqRef.current,
      prompt: payload.prompt,
      ...(displayLabel ? { label: displayLabel } : {}),
      ...(payload.packId ? { packId: payload.packId } : {}),
      ...(payload.packName ? { packName: payload.packName } : {}),
      ...(payload.promptId ? { promptId: payload.promptId } : {}),
      mode: payload.mode,
      source: payload.source
    });
    setChatOpen(true);
  }, []);

  // Subscribe to the unified Jarvis Trigger substrate (built-in plugins, custom cabins, iframe bridge, SDK)
  useEffect(() => subscribeJarvisTrigger(applyJarvisTrigger), [applyJarvisTrigger]);

  // Clean query params from initial `#jarvis?prompt=...` deep link after capture
  useEffect(() => {
    if (initialRoute.jarvisTrigger && window.location.hash.startsWith('#jarvis?')) {
      writeWindowHash('#jarvis', 'replace');
    }
  }, [initialRoute]);

  // Synchronize React route state with browser hash navigation (Back/Forward & direct links).
  useEffect(() => {
    const syncFromLocation = () => {
      const parsed = parseHashRoute(window.location.hash);
      if (!parsed.recognized) return;

      hashSyncModeRef.current = 'replace';
      if (parsed.jarvisTrigger) {
        applyJarvisTrigger(parsed.jarvisTrigger);
        if (window.location.hash.startsWith('#jarvis?')) {
          writeWindowHash('#jarvis', 'replace');
        }
        return;
      }

      setChatOpen(parsed.overlay === 'jarvis');
      setTourOpen(parsed.overlay === 'tour');
      if (parsed.overlay === 'onboarding') {
        setOnboardingStep(1);
        setOnboardingOpen(true);
      } else {
        setOnboardingOpen(false);
      }

      setPackManager(parsed.packManager ?? null);
      setSelectedCabin(
        parsed.packDrawer
          ? {
              packId: parsed.packDrawer.packId,
              ...(parsed.packDrawer.cardId ? { cardId: parsed.packDrawer.cardId } : {})
            }
          : null
      );

      if (parsed.hasExplicitCabin) {
        setActiveCabin(parsed.cabin);
        setSettingsAnchor(
          parsed.cabin === 'autopilot' ? (parsed.settingsAnchor ?? null) : null
        );
        if (parsed.settingsAnchor === 'notifications') setUnreadNotificationsCount(0);
      }
    };
    window.addEventListener('hashchange', syncFromLocation);
    window.addEventListener('popstate', syncFromLocation);
    return () => {
      window.removeEventListener('hashchange', syncFromLocation);
      window.removeEventListener('popstate', syncFromLocation);
    };
  }, [applyJarvisTrigger]);

  const [enablingPluginId, setEnablingPluginId] = useState<string | null>(null);
  const handleQuickEnablePlugin = useCallback(
    async (pluginId: string) => {
      setEnablingPluginId(pluginId);
      try {
        await updatePluginApi(pluginId, { enabled: true });
        await refresh();
      } catch (err) {
        showShellToast(err instanceof Error ? err.message : '开启插件失败，请到插件管理重试');
      } finally {
        setEnablingPluginId(null);
      }
    },
    [refresh, showShellToast]
  );

  // Reflect the active page/cabin/drawer into window.location.hash so refreshes stay on the current view.
  useLayoutEffect(() => {
    const currentHash = window.location.hash;
    const isJarvisHash = currentHash === '#jarvis' || currentHash.startsWith('#jarvis?');

    // Preserve active opt-in direct-link overlay hashes (#jarvis, #tour, #onboarding)
    if (
      (chatOpen && isJarvisHash) ||
      (tourOpen && currentHash === '#tour') ||
      (onboardingOpen && currentHash === '#onboarding')
    ) {
      hashSyncModeRef.current = 'replace';
      return;
    }

    const dismissedOverlayHash =
      (!chatOpen && isJarvisHash) ||
      (!tourOpen && currentHash === '#tour') ||
      (!onboardingOpen && currentHash === '#onboarding');

    const targetHash = serializeHashRoute({
      activeCabin,
      settingsAnchor,
      packDrawer: selectedCabin
        ? { packId: selectedCabin.packId, cardId: selectedCabin.cardId }
        : null,
      packManager
    });

    const mode: 'push' | 'replace' = dismissedOverlayHash
      ? 'replace'
      : hashSyncModeRef.current;
    hashSyncModeRef.current = 'replace';

    // Avoid clobbering unknown in-page anchors during passive/initial sync
    if (
      mode === 'replace' &&
      currentHash &&
      !dismissedOverlayHash &&
      !isKnownHashRoute(currentHash)
    ) {
      return;
    }

    if (currentHash === targetHash) return;
    writeWindowHash(targetHash, mode);
  }, [
    activeCabin,
    settingsAnchor,
    selectedCabin,
    packManager,
    chatOpen,
    tourOpen,
    onboardingOpen
  ]);

  // Global Cmd/Ctrl + K shortcut to toggle Jarvis Chat Drawer from any cabin
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setTourOpen(false);
        setChatOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  const handleV2DataMutated = useCallback(() => {
    setLocalV2Revision((n) => n + 1);
    void refresh();
  }, [refresh]);

  const navigateToTab = useCallback(
    (
      tab: CabinId,
      opts?: { connectorId?: string; section?: 'profile' | 'reset' }
    ) => {
      setChatOpen(false);
      setSelectedCabin(null);
      if (tab === 'connectors' && opts?.connectorId) {
        setInitialWizardConnectorId(opts.connectorId);
        setPendingConnectorId(opts.connectorId);
      }
      if (tab === 'knowledge' && opts?.connectorId) {
        setKnowledgeConnectorFilter(opts.connectorId);
      }
      navigate(tab);
    },
    [navigate]
  );

  const handleOpenConnectors = useCallback(
    (connectorId?: string) => {
      navigateToTab('connectors', connectorId ? { connectorId } : undefined);
    },
    [navigateToTab]
  );

  const handleOpenKnowledgeWithConnector = useCallback(
    (connectorId?: string) => {
      navigateToTab('knowledge', connectorId ? { connectorId } : undefined);
    },
    [navigateToTab]
  );

  const handleSaveNickname = useCallback(
    async (nextNickname: string) => {
      const trimmed = nextNickname.trim().slice(0, 40);
      if (!trimmed) return;
      const oldNickname = (snapshot?.profile.nickname ?? '').trim();
      const rawGreeting = snapshot?.profile.greeting ?? '';
      let nextGreeting: string | undefined;
      if (oldNickname && rawGreeting) {
        const escapedOld = oldNickname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const salutationPattern = new RegExp(
          `^((?:早安|早上好|上午好|中午好|下午好|晚上好|晚安|夜深了|你好|嗨)[，,]\\s*)${escapedOld}(?=$|\\s*[·，,！!。])`
        );
        if (salutationPattern.test(rawGreeting)) {
          nextGreeting = rawGreeting.replace(
            salutationPattern,
            (_match, prefix: string) => `${prefix}${trimmed}`
          );
        }
      }
      await updateLayout({
        profilePatch: {
          nickname: trimmed,
          ...(nextGreeting !== undefined ? { greeting: nextGreeting } : {})
        }
      });
      showShellToast('昵称已更新');
    },
    [snapshot?.profile.nickname, snapshot?.profile.greeting, updateLayout, showShellToast]
  );

  const handleChangeTheme = useCallback(
    async (patch: { activeTheme?: string; colorMode?: ColorMode }) => {
      await updateLayout(patch);
      showShellToast('主题外观已更新');
    },
    [updateLayout, showShellToast]
  );

  const handleResetSpace = useCallback(
    async (opts?: SpaceResetOptions) => {
      const isCleanStartReset = (opts?.mode ?? 'clean-start') === 'clean-start';
      const prevAutoLaunchGuard = zeroBarrierAutoLaunchedRef.current;
      if (isCleanStartReset) {
        zeroBarrierAutoLaunchedRef.current = false;
      }
      try {
        const result = await resetSpace(opts);
        hashSyncModeRef.current = 'replace';
        cabinScrollYRef.current.clear();
        setVisitedCabins([activeCabinRef.current]);
        setCacheEpoch((n) => n + 1);
        setSelectedCabin(null);
        setPackManager(null);
        setAttachedSnippets([]);
        setActiveKbDocId(null);
        setKnowledgeConnectorFilter(null);
        setLocalV2Revision((n) => n + 1);
        showShellToast(
          result.backupDir
            ? `已备份至 ${result.backupDir.split('/').slice(-2).join('/')}，工作台已重置为空白`
            : '已自动备份并重置为空白工作台'
        );
        return result;
      } catch (err) {
        zeroBarrierAutoLaunchedRef.current = prevAutoLaunchGuard;
        throw err;
      }
    },
    [resetSpace, showShellToast]
  );

  const handleTriggerWeeklyReview = useCallback(
    async (opts?: { syncActivityToday?: boolean; syncOnly?: boolean }): Promise<string> => {
      if (reviewBusy) return '正在汇总复盘，请稍候…';
      setReviewBusy(true);
      try {
        const res = await fetch('/api/review/weekly-draft', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            syncActivityToday: opts?.syncActivityToday ?? !opts?.syncOnly,
            syncOnly: Boolean(opts?.syncOnly)
          })
        });
        if (!res.ok) {
          const text = await res.text();
          throw new Error(`汇总复盘失败 (${res.status}): ${text.slice(0, 160)}`);
        }
        const data = (await res.json()) as {
          ok?: boolean;
          mode?: 'draft' | 'sync-only';
          summary?: string;
        };
        await refresh();
        const message =
          data.summary ||
          (opts?.syncOnly
            ? '今日活跃度已同步'
            : '本周复盘草稿已汇总写入');
        showShellToast(message);
        return message;
      } finally {
        setReviewBusy(false);
      }
    },
    [reviewBusy, refresh, showShellToast]
  );

  const handleSplitToFocus = useCallback(
    async (item: { title: string; subtitle?: string }): Promise<void> => {
      const cleanTitle = item.title.trim().slice(0, 160);
      if (!cleanTitle) return;

      const focusPack = snapshot?.packs.find((p) => p.manifest.id === 'core-focus');
      const top3Card = focusPack?.cards.find((c) => c.id === 'today-top3');
      const existing = top3Card?.data as ChecklistPayload | null | undefined;

      const baseGroups =
        existing && existing.groups.length > 0
          ? existing.groups.map((g) => ({
              ...g,
              items: g.items.map((it) => ({ ...it }))
            }))
          : [{ id: 'default', label: '今日待办', items: [] }];

      baseGroups[0].items.push({
        id: generateSafeId('focus'),
        text: `25 分钟专注：${cleanTitle}`.slice(0, 200),
        checked: false,
        meta: (item.subtitle?.trim() || '阅读学习联动').slice(0, 60),
        priority: 'normal'
      });

      const nextData: ChecklistPayload = {
        title: existing?.title ?? top3Card?.title ?? '今日三件要事',
        ...(existing?.subtitle ? { subtitle: existing.subtitle } : {}),
        showProgress: existing?.showProgress ?? true,
        groups: baseGroups
      };

      await upsertCardData('core-focus', 'today-top3', 'replace', nextData);
      const focusEnabled = snapshot?.layout.enabledPacks.includes('core-focus') ?? true;
      showShellToast(
        focusEnabled
          ? `已将「25 分钟专注：${cleanTitle}」加入今日三件要事`
          : `已写入「今日主焦」（可在插件管理中开启该板块查看）`
      );
    },
    [snapshot?.packs, upsertCardData, showShellToast]
  );

  const handleAddMissingIngredientsToGrocery = useCallback(
    async (items: Array<{ name: string; amount?: string }>): Promise<number> => {
      const chefPack = snapshot?.packs.find((p) => p.manifest.id === 'pack-chef');
      const groceryCard = chefPack?.cards.find((c) => c.id === 'grocery-list');
      const existing = groceryCard?.data as ChecklistPayload | null | undefined;

      const baseGroups =
        existing && existing.groups.length > 0
          ? existing.groups.map((g) => ({
              ...g,
              items: g.items.map((it) => ({ ...it }))
            }))
          : [
              { id: 'fresh', label: '生鲜蔬菜', items: [] },
              { id: 'pantry', label: '蛋白与调味', items: [] }
            ];

      const existingTexts = baseGroups.flatMap((g) =>
        g.items.map((it) => it.text.trim().toLowerCase())
      );
      const seenBatch = new Set<string>();
      const newItems: ChecklistPayload['groups'][number]['items'] = [];

      for (const ing of items) {
        const cleanName = ing.name.trim();
        if (!cleanName) continue;
        const lower = cleanName.toLowerCase();
        if (seenBatch.has(lower)) continue;
        const alreadyPresent = existingTexts.some(
          (t) =>
            t === lower ||
            t.startsWith(`${lower} `) ||
            t.startsWith(`${lower}·`) ||
            t.startsWith(`${lower}（`) ||
            t.startsWith(`${lower}(`)
        );
        if (alreadyPresent) continue;

        seenBatch.add(lower);
        const amountText = ing.amount?.trim();
        newItems.push({
          id: generateSafeId('grocery'),
          text: cleanName.slice(0, 200),
          checked: false,
          ...(amountText ? { meta: amountText.slice(0, 60) } : {}),
          priority: 'normal'
        });
      }

      if (newItems.length === 0) {
        showShellToast('买菜清单里已有这些缺料');
        return 0;
      }

      baseGroups[0].items.push(...newItems);

      const nextData: ChecklistPayload = {
        title: existing?.title ?? groceryCard?.title ?? '顺路买菜采购单',
        ...(existing?.subtitle ? { subtitle: existing.subtitle } : {}),
        showProgress: existing?.showProgress ?? true,
        groups: baseGroups
      };

      await upsertCardData('pack-chef', 'grocery-list', 'replace', nextData);
      showShellToast(`已将 ${newItems.length} 项缺料加入买菜清单`);
      return newItems.length;
    },
    [snapshot?.packs, upsertCardData, showShellToast]
  );

  const handleSaveConstraints = useCallback(
    async (
      patch: Partial<NonNullable<MoldActionContext['profileConstraints']>>
    ): Promise<void> => {
      const merged = {
        ...(snapshot?.profile.crossPackConstraints ?? {}),
        ...patch
      };
      await updateLayout({
        profilePatch: {
          crossPackConstraints: merged
        }
      });
      showShellToast('跨板块联动设置已保存');
    },
    [snapshot?.profile.crossPackConstraints, updateLayout, showShellToast]
  );

  const moldActionContext = useMemo<MoldActionContext>(
    () => ({
      onNavigateTab: (tab, opts) => navigateToTab(tab, opts),
      connectorSummary: {
        configuredCount: connectorsConfiguredCount ?? 0,
        totalDocs: kbDocCount ?? 0
      },
      onTriggerWeeklyReview: handleTriggerWeeklyReview,
      reviewBusy,
      onSplitToFocus: handleSplitToFocus,
      onAddMissingIngredientsToGrocery: handleAddMissingIngredientsToGrocery,
      profileConstraints: snapshot?.profile.crossPackConstraints,
      enabledPackIds: snapshot?.layout.enabledPacks,
      vaultSessionToken,
      vaultTick: v2Events.vault ?? 0,
      onVaultSessionTokenChange: setVaultSessionToken,
      onBillsPolicySync: setBillsAiSummary,
      onOpenLedgerCabin: () => navigate(LEDGER_PLUGIN_CABIN_ID)
    }),
    [
      navigateToTab,
      connectorsConfiguredCount,
      kbDocCount,
      handleTriggerWeeklyReview,
      reviewBusy,
      handleSplitToFocus,
      handleAddMissingIngredientsToGrocery,
      snapshot?.profile.crossPackConstraints,
      snapshot?.layout.enabledPacks,
      vaultSessionToken,
      v2Events.vault,
      navigate
    ]
  );

  const handleAttachSnippetAndOpenChat = useCallback((snippet: AttachedKbSnippet) => {
    setAttachedSnippets((prev) => {
      if (prev.some((s) => s.docId === snippet.docId)) {
        return prev;
      }
      return [...prev, snippet];
    });
    setActiveKbDocId(null);
    setChatOpen(true);
  }, []);

  const handleRemoveSnippet = useCallback((docId: string) => {
    setAttachedSnippets((prev) => prev.filter((s) => s.docId !== docId));
  }, []);

  const handleClearSnippets = useCallback(() => {
    setAttachedSnippets([]);
  }, []);

  const handleTriggerQuickPrompt = useCallback(
    (item: {
      packId: string;
      packName: string;
      promptId: string;
      label: string;
      prompt: string;
      mode?: 'prefill' | 'send';
    }) => {
      const normalized = normalizeJarvisTriggerPayload(
        {
          packId: item.packId,
          packName: item.packName,
          promptId: item.promptId,
          label: item.label,
          prompt: item.prompt,
          mode: item.mode ?? 'prefill',
          source: 'plugin-action-bar'
        },
        { defaultSource: 'plugin-action-bar' }
      );
      if (normalized) {
        applyJarvisTrigger(normalized);
      }
    },
    [applyJarvisTrigger]
  );

  const enabledPacks = useMemo(() => {
    const ids = new Set(snapshot?.layout.enabledPacks);
    return snapshot?.packs.filter((pack) => ids.has(pack.manifest.id)) ?? [];
  }, [snapshot]);
  const selectedPack = enabledPacks.find((p) => p.manifest.id === selectedCabin?.packId) ?? null;
  useEffect(() => {
    if (snapshot && selectedCabin && !selectedPack) {
      hashSyncModeRef.current = 'replace';
      setSelectedCabin(null);
    }
  }, [snapshot, selectedCabin, selectedPack]);

  const plugins = snapshot?.plugins ?? [];
  const vaultPlugin = useMemo(
    () => plugins.find((p) => p.id === CORE_VAULT_PLUGIN_ID) ?? null,
    [plugins]
  );
  const ledgerPlugin = useMemo(
    () => plugins.find((p) => p.id === CORE_LEDGER_PLUGIN_ID) ?? null,
    [plugins]
  );
  const isVaultPluginEnabled = vaultPlugin ? vaultPlugin.enabled : true;
  const isLedgerPluginEnabled = ledgerPlugin ? ledgerPlugin.enabled : true;
  const hasAnyEncryptedPluginEnabled = isVaultPluginEnabled || isLedgerPluginEnabled;

  useEffect(() => {
    if (!isVaultPluginEnabled && !isLedgerPluginEnabled && vaultSessionToken) {
      setVaultSessionToken(null);
    }
  }, [isVaultPluginEnabled, isLedgerPluginEnabled, vaultSessionToken]);

  useEffect(() => {
    if (!isLedgerPluginEnabled) {
      setBillsAiSummary({ billsCount: 0, allowAiRead: false });
    }
  }, [isLedgerPluginEnabled]);

  const selectedPackPlugin = useMemo(() => {
    if (!selectedPack) return null;
    return plugins.find((p) => p.id === selectedPack.manifest.id) ?? null;
  }, [plugins, selectedPack]);

  const activePluginId = extractPluginIdFromCabin(activeCabin);
  const activePlugin = useMemo(() => {
    if (!activePluginId) return null;
    return plugins.find((p) => p.id === activePluginId) ?? null;
  }, [plugins, activePluginId]);

  const pluginById = useMemo(
    () => new Map(plugins.map((p) => [p.id, p])),
    [plugins]
  );
  const packById = useMemo(
    () => new Map((snapshot?.packs ?? []).map((p) => [p.manifest.id, p])),
    [snapshot?.packs]
  );

  const isCabinMountable = useCallback(
    (cabin: CabinId): boolean => {
      const pid = extractPluginIdFromCabin(cabin);
      if (!pid) return true;
      const matched = pluginById.get(pid);
      if (!matched || !matched.enabled) return false;
      // Avoid dual-mounting the exact same plugin simultaneously in cabin & drawer.
      if (selectedCabin?.packId === pid && activeCabin !== cabin) return false;
      return true;
    },
    [pluginById, selectedCabin?.packId, activeCabin]
  );

  // Sync append-only keep-alive cabin list: append newly visited mountable cabins at the end,
  // and cleanly evict disabled/removed plugin cabins (never reorder existing items).
  useEffect(() => {
    if (!snapshot) return;
    setVisitedCabins((prev) => {
      const next = prev.filter((cabin) => isCabinMountable(cabin));
      if (isCabinMountable(activeCabin) && !next.includes(activeCabin)) {
        next.push(activeCabin);
      }
      if (next.length === prev.length && next.every((c, idx) => c === prev[idx])) {
        return prev;
      }
      return next;
    });
  }, [snapshot, activeCabin, isCabinMountable]);

  const mountedCabins = useMemo<CabinId[]>(() => {
    if (!snapshot) return [];
    const list = visitedCabins.filter((cabin) => isCabinMountable(cabin));
    if (isCabinMountable(activeCabin) && !list.includes(activeCabin)) {
      list.push(activeCabin);
    }
    return list;
  }, [snapshot, visitedCabins, activeCabin, isCabinMountable]);

  const resolvePluginToolsId = useCallback(
    (targetPlugin: ResolvedPlugin | null | undefined): string | undefined => {
      if (!targetPlugin?.enabled) return undefined;
      const hasEmbeddedChrome =
        (targetPlugin.workspaceSrc &&
          (targetPlugin.effectiveWorkspace?.kind === 'remote-url' ||
            targetPlugin.effectiveWorkspace?.kind === 'local-bundle')) ||
        (targetPlugin.effectiveWorkspace?.kind === 'builtin' &&
          Boolean(targetPlugin.effectiveWorkspace.builtinKey));
      return hasEmbeddedChrome ? `plugin-tools-${targetPlugin.id}` : undefined;
    },
    []
  );

  // Full-page remote, local-bundle, and builtin workspaces use the same edge-to-edge layout regardless of nav slot.
  const pluginToolsId = resolvePluginToolsId(activePlugin);

  const [pluginContextMenu, setPluginContextMenu] = useState<PluginContextMenuTarget | null>(null);
  const [restartingPluginId, setRestartingPluginId] = useState<string | null>(null);

  const handleOpenPluginContextMenu = useCallback(
    (pluginId: string, event: React.MouseEvent<HTMLElement>) => {
      const matchedPlugin = plugins.find((p) => p.id === pluginId);
      if (!matchedPlugin) return;
      const matchedPack = snapshot?.packs.find((p) => p.manifest.id === pluginId) ?? null;
      setPluginContextMenu({
        plugin: matchedPlugin,
        pack: matchedPack,
        x: event.clientX,
        y: event.clientY
      });
    },
    [plugins, snapshot?.packs]
  );

  const handleDispatchPluginQuickAction = useCallback(
    (
      plugin: ResolvedPlugin,
      actionId: string,
      opts?: {
        openMode?: 'none' | 'auto' | 'fullscreen' | 'drawer';
        payload?: Record<string, unknown>;
      }
    ) => {
      const mode = opts?.openMode ?? 'auto';
      const targetCabin: CabinId = `plugin:${plugin.id}`;
      const isAlreadyFullScreen = activeCabin === targetCabin && !selectedCabin;
      const hasPack = Boolean(snapshot?.packs.some((p) => p.manifest.id === plugin.id));

      if (mode === 'fullscreen') {
        if (!isAlreadyFullScreen) {
          navigate(targetCabin);
        }
      } else if (mode === 'drawer') {
        if (hasPack) {
          if (selectedCabin?.packId !== plugin.id) {
            setPackManager(null);
            hashSyncModeRef.current = 'push';
            setSelectedCabin({ packId: plugin.id });
          }
        } else if (!isAlreadyFullScreen) {
          navigate(targetCabin);
        }
      } else if (mode === 'auto') {
        if (!isAlreadyFullScreen) {
          if (plugin.effectiveNav === 'primary' || !hasPack) {
            navigate(targetCabin);
          } else if (selectedCabin?.packId !== plugin.id) {
            setPackManager(null);
            hashSyncModeRef.current = 'push';
            setSelectedCabin({ packId: plugin.id });
          }
        }
      }

      dispatchPluginQuickAction(plugin.id, actionId, opts?.payload);
    },
    [activeCabin, selectedCabin, snapshot?.packs, navigate]
  );

  const handleContextRestartService = useCallback(
    async (plugin: ResolvedPlugin) => {
      if (restartingPluginId) return;
      setRestartingPluginId(plugin.id);
      showShellToast(`正在重启「${plugin.manifest.name}」服务…`);
      try {
        const res = await restartPluginServiceApi(plugin.id);
        showShellToast(res.message || `「${plugin.manifest.name}」服务已重启`);
        dispatchPluginQuickAction(plugin.id, 'workspace:reload');
      } catch (err) {
        showShellToast(err instanceof Error ? err.message : '重启插件本地服务失败');
      } finally {
        setRestartingPluginId(null);
      }
    },
    [restartingPluginId, showShellToast]
  );

  const handleContextLockEncryptedSession = useCallback(async () => {
    try {
      await lockVault(vaultSessionToken);
    } catch {
      // Always clear client session state even if server already timed out
    } finally {
      setVaultSessionToken(null);
      showShellToast('已立即锁定密钥库与记账本');
    }
  }, [vaultSessionToken, showShellToast]);

  const handleContextCopyAiPrompt = useCallback(
    async (plugin: ResolvedPlugin, pack?: ResolvedPack | null) => {
      const prompt = resolvePrimaryPluginAiWritePrompt({ plugin, pack });
      if (!prompt) return;
      const name = pack?.customTitle || plugin.effectiveNavLabel || plugin.manifest.name;
      const ok = await copyTextToClipboard(prompt.prompt);
      showShellToast(
        ok ? `已复制「${name}」AI 提示词` : '自动复制受限，请进入板块手动复制'
      );
    },
    [showShellToast]
  );

  const handleContextAskJarvis = useCallback(
    (plugin: ResolvedPlugin, pack?: ResolvedPack | null) => {
      const quickPrompt = resolvePrimaryPluginQuickPrompt({ plugin, pack });
      if (!quickPrompt) return;
      const name = pack?.customTitle || plugin.effectiveNavLabel || plugin.manifest.name;
      handleTriggerQuickPrompt({
        packId: plugin.id,
        packName: name,
        promptId: quickPrompt.id,
        label: quickPrompt.label,
        prompt: quickPrompt.prompt
      });
    },
    [handleTriggerQuickPrompt]
  );

  const handleContextChangeNavSlot = useCallback(
    async (plugin: ResolvedPlugin, nextNav: PluginNavSlot) => {
      try {
        await updatePluginApi(plugin.id, { nav: nextNav });
        await refresh();
        showShellToast(
          nextNav === 'primary'
            ? `已将「${plugin.effectiveNavLabel}」固定到左侧主导航`
            : `已将「${plugin.effectiveNavLabel}」移入「我的板块」`
        );
      } catch (err) {
        showShellToast(err instanceof Error ? err.message : '调整导航位置失败');
      }
    },
    [refresh, showShellToast]
  );

  if (loading && !snapshot) {
    return (
      <div className="cz-app-shell">
        <div className="cz-loading-shell" role="status" aria-live="polite">
          <div className="cz-loading-orb" aria-hidden="true" />
          <div className="cz-loading-title">正在唤醒 C-Zero LifeOS 个人工作台...</div>
          <div className="cz-loading-skeleton-grid" aria-hidden="true">
            <div className="cz-skeleton-card is-wide" />
            <div className="cz-skeleton-card" />
            <div className="cz-skeleton-card" />
          </div>
        </div>
      </div>
    );
  }

  if (error && !snapshot) {
    return (
      <div className="cz-app-shell">
        <div className="cz-card-error" role="alert">
          <p>{error}</p>
          <button type="button" className="cz-btn is-primary" onClick={() => void refresh()}>
            重试加载
          </button>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return null;
  }

  const effectiveConnectorTick = v2Events.connectors + localV2Revision;
  const effectiveKbTick = v2Events.kb + localV2Revision;
  const effectiveSchedulerTick = v2Events.scheduler + localV2Revision;
  const isCleanStart = Boolean(snapshot.profile.onboarding?.cleanStartApplied);
  const resolvedActiveTheme =
    snapshot.activeTheme ??
    snapshot.themes.find((t) => t.manifest.id === snapshot.layout.activeTheme) ??
    snapshot.themes.find((t) => t.manifest.id === STUDIO_THEME_ID);

  return (
    <ThemeProvider
      theme={resolvedActiveTheme}
      colorMode={snapshot.layout.colorMode}
    >
      <div className="cz-app-shell cz-desk-layout" data-cabin={activeCabin}
        style={selectedPack && selectedCabin?.origin
          ? { '--cabin-gutter': selectedCabin.origin.gutter + 'px' } as React.CSSProperties
          : undefined}>
        <NotificationToastHost
          latestAlert={latestNotificationAlert}
          onOpenSettings={() => navigate('notifications')}
        />

        <TopBar
          profile={snapshot.profile}
          workbenchVersion={
            updaterInfo?.status.displayVersion ||
            snapshot.workbenchDisplayVersion ||
            updaterInfo?.status.currentVersion ||
            snapshot.workbenchVersion
          }
          workbenchVersionDetail={
            updaterInfo?.status.devVersionHint ?? snapshot.workbenchVersionDetail ?? null
          }
          updateAvailable={Boolean(updaterInfo?.status.updateAvailable)}
          latestVersion={updaterInfo?.status.latestRelease?.version ?? null}
          liveConnected={liveConnected}
          attachedCount={attachedSnippets.length}
          packs={snapshot.packs}
          plugins={plugins}
          enabledPackIds={snapshot.layout.enabledPacks}
          activeCabin={activeCabin}
          kbDocCount={kbDocCount}
          connectorsConfiguredCount={connectorsConfiguredCount}
          vaultUnlocked={Boolean(vaultSessionToken)}
          weatherTick={v2Events.weather ?? 0}
          deskPreferencesTick={v2Events.deskPreferences ?? 0}
          feishuSyncSummary={feishuSyncSummary}
          onOpenFeishuSync={() => navigate('feishu-sync')}
          unreadNotificationsCount={unreadNotificationsCount}
          onOpenNotifications={() => navigate('notifications')}
          mobile={mobile}
          onChangeCabin={navigate}
          onSelectPack={openCabin}
          onSelectPlugin={(pluginId, source) => navigate(`plugin:${pluginId}`, source)}
          onPluginContextMenu={handleOpenPluginContextMenu}
          onOpenZeroBarrierOnboarding={openZeroBarrierOnboarding}
          onOpenFirstRunTour={() => setTourOpen(true)}
          onOpenJarvisChat={() => setChatOpen(true)}
          onOpenLanQr={() => setLanModalOpen(true)}
          onOpenPackManager={() => openPackManager()}
          onOpenEditNickname={() => setNicknameModalOpen(true)}
          onOpenProfileAppearance={() => setProfileModalOpen(true)}
        />

        <div className="cz-desk-canvas">
          {snapshot.warnings.length > 0 && (
            <div className="cz-demo-banner cz-warning-banner" role="status">
              部分文件存在告警：{snapshot.warnings.join('；')}
            </div>
          )}

          <UpdateNoticeBanner
            status={updaterInfo?.status ?? null}
            canMutate={updaterInfo?.canMutate ?? false}
            onStatusUpdated={(nextStatus) =>
              setUpdaterInfo((prev) =>
                prev ? { ...prev, status: nextStatus } : { ok: true, canMutate: true, status: nextStatus }
              )
            }
            onRefreshWorkbench={refresh}
            onOpenPluginManager={() => openPackManager()}
          />

          {/* Kept-alive Cabins (lazy-mounted on first visit, preserved across switches with zero reload) */}
          {mountedCabins.map((cabinKey) => {
            const isCabinActive = cabinKey === activeCabin;
            const isInteractive = isCabinActive && !selectedCabin;
            const cabinPluginId = extractPluginIdFromCabin(cabinKey);
            let cabinContent: React.ReactNode = null;

            if (cabinKey === 'desk') {
              cabinContent = (
                <BentoGrid
                  onAskJarvis={mobile ? () => setChatOpen(true) : undefined}
                  attachedCount={attachedSnippets.length}
                  layout={snapshot.layout}
                  packs={snapshot.packs}
                  synergyHints={snapshot.crossPackSynergyHints}
                  onSelectPack={openCabin}
                  onToggleItem={(packId, cardId, itemId, nextChecked) => {
                    if (isMemberPluginId(packId)) {
                      const target = plugins.find((p) => p.id === packId);
                      const tier =
                        updaterInfo?.status.memberCatalogPlugins?.find((p) => p.id === packId)?.accessTier ??
                        (target ? resolvePluginAccessTier(target.manifest) : 'paid_only');
                      const ent = evaluateMemberEntitlementFromStatus(
                        packId,
                        tier,
                        memberInfo?.status ?? { authenticated: false, user: null }
                      );
                      if (!ent.allowed) {
                        openMemberAccessModal({
                          mode: ent.reasonCode === 'LOGIN_REQUIRED' ? 'login' : 'upgrade',
                          targetPlugin: {
                            id: packId,
                            name: target?.manifest.name ?? packId,
                            accessTier: tier
                          }
                        });
                        return;
                      }
                    }
                    return toggleChecklistItem(packId, cardId, itemId, nextChecked);
                  }}
                  onMutateCard={async (packId, cardId, operation, payload) => {
                    if (isMemberPluginId(packId)) {
                      const target = plugins.find((p) => p.id === packId);
                      const tier =
                        updaterInfo?.status.memberCatalogPlugins?.find((p) => p.id === packId)?.accessTier ??
                        (target ? resolvePluginAccessTier(target.manifest) : 'paid_only');
                      const ent = evaluateMemberEntitlementFromStatus(
                        packId,
                        tier,
                        memberInfo?.status ?? { authenticated: false, user: null }
                      );
                      if (!ent.allowed) {
                        openMemberAccessModal({
                          mode: ent.reasonCode === 'LOGIN_REQUIRED' ? 'login' : 'upgrade',
                          targetPlugin: {
                            id: packId,
                            name: target?.manifest.name ?? packId,
                            accessTier: tier
                          }
                        });
                        return;
                      }
                    }
                    return upsertCardData(packId, cardId, operation, payload);
                  }}
                  actionContext={moldActionContext}
                  onUpdateLayout={updateLayout}
                  onOpenPackManager={() => openPackManager()}
                />
              );
            } else if (cabinKey === 'connectors') {
              cabinContent = (
                <ConnectorsHub
                  sseTick={effectiveConnectorTick}
                  isActive={isInteractive}
                  initialWizardConnectorId={initialWizardConnectorId}
                  onClearInitialWizard={() => {
                    setInitialWizardConnectorId(null);
                    setPendingConnectorId(null);
                  }}
                  initialConnectorId={pendingConnectorId}
                  onClearInitialConnector={() => setPendingConnectorId(null)}
                  onDataMutated={handleV2DataMutated}
                  onGoToKnowledge={(q) => {
                    if (q) setExternalKbQuery(q);
                    navigate('knowledge');
                  }}
                  onOpenKnowledge={handleOpenKnowledgeWithConnector}
                  vaultSessionToken={vaultSessionToken}
                  onVaultSessionTokenChange={setVaultSessionToken}
                  onBillsPolicySync={setBillsAiSummary}
                  onOpenVaultBills={() => {
                    navigate(LEDGER_PLUGIN_CABIN_ID);
                  }}
                />
              );
            } else if (cabinKey === 'knowledge') {
              cabinContent = (
                <KnowledgeExplorer
                  sseTick={effectiveKbTick}
                  isActive={isInteractive}
                  externalQuery={externalKbQuery}
                  onConsumeExternalQuery={() => setExternalKbQuery(null)}
                  externalConnectorId={knowledgeConnectorFilter}
                  onClearExternalConnector={() => setKnowledgeConnectorFilter(null)}
                  onOpenDoc={(docId) => setActiveKbDocId(docId)}
                  onAskInChat={handleAttachSnippetAndOpenChat}
                  onGoToConnectors={() => handleOpenConnectors()}
                  onOpenConnectors={handleOpenConnectors}
                  onDataMutated={handleV2DataMutated}
                />
              );
            } else if (cabinKey === 'autopilot') {
              cabinContent = (
                <AutopilotMcpHub
                  sseTick={effectiveSchedulerTick}
                  settingsAnchor={settingsAnchor}
                  onSelectSection={(anchor) => navigate(anchor ?? 'autopilot')}
                  liveConnected={liveConnected}
                  syncTick={v2Events.sync ?? 0}
                  vaultTick={v2Events.vault ?? 0}
                  agentTick={v2Events.agents ?? 0}
                  updaterTick={v2Events.updater ?? 0}
                  notificationTick={v2Events.notifications ?? 0}
                  vaultUnlocked={Boolean(vaultSessionToken)}
                  vaultPluginEnabled={hasAnyEncryptedPluginEnabled}
                  onFeishuSyncStatusChange={handleFeishuSyncSnapshot}
                  onOpenChatWithAdapter={(adapterId) => {
                    setPreferredChatAdapter(adapterId);
                    setChatOpen(true);
                  }}
                  onWorkbenchMutated={handleV2DataMutated}
                  themes={snapshot.themes.map((t) => ({
                    id: t.manifest.id,
                    name: t.manifest.name,
                    description: t.manifest.description,
                    supportsDark:
                      t.manifest.dimensions.palette.light.bgCanvas !==
                      t.manifest.dimensions.palette.dark.bgCanvas
                  }))}
                  activeTheme={snapshot.layout.activeTheme}
                  colorMode={snapshot.layout.colorMode}
                  onChangeTheme={handleChangeTheme}
                  onResetSpace={handleResetSpace}
                  onOpenConnectors={handleOpenConnectors}
                  onOpenZeroBarrierOnboarding={openZeroBarrierOnboarding}
                />
              );
            } else if (cabinPluginId) {
              const cabinPlugin = pluginById.get(cabinPluginId) ?? null;
              if (!cabinPlugin || !cabinPlugin.enabled) return null;
              const cabinPack = packById.get(cabinPluginId) ?? null;
              cabinContent = (
                <PluginWorkspaceHost
                  plugin={cabinPlugin}
                  pack={cabinPack}
                  variant="cabin"
                  isActive={isInteractive}
                  toolsPopoverId={resolvePluginToolsId(cabinPlugin)}
                  obsidianTick={v2Events.obsidian ?? 0}
                  energyTick={v2Events.energy ?? 0}
                  vaultSessionToken={vaultSessionToken}
                  vaultTick={v2Events.vault ?? 0}
                  onVaultSessionTokenChange={setVaultSessionToken}
                  onBillsPolicySync={setBillsAiSummary}
                  onOpenPluginManager={() => openPackManager(cabinPlugin.id)}
                  onOpenNotifications={() => navigate('notifications')}
                  onAskInChat={handleAttachSnippetAndOpenChat}
                  onOpenConnectors={handleOpenConnectors}
                  onDataMutated={handleV2DataMutated}
                  onToggleItem={(packId, cardId, itemId, nextChecked) =>
                    toggleChecklistItem(packId, cardId, itemId, nextChecked)
                  }
                  onMutateCard={upsertCardData}
                  onTriggerQuickPrompt={handleTriggerQuickPrompt}
                  actionContext={moldActionContext}
                  memberStatus={memberInfo?.status ?? null}
                  memberAccessTier={
                    updaterInfo?.status.memberCatalogPlugins?.find((p) => p.id === cabinPlugin.id)
                      ?.accessTier
                  }
                  onOpenMemberAccess={openMemberAccessModal}
                />
              );
            }

            if (!cabinContent) return null;
            return (
              <div
                key={cabinKey}
                className={`cz-cabin-keepalive${isCabinActive ? ' is-active' : ' is-inactive'}`}
                data-keepalive-cabin={cabinKey}
                aria-hidden={!isCabinActive || undefined}
                inert={!isCabinActive || undefined}
                style={isCabinActive ? undefined : { visibility: 'hidden' }}
              >
                {cabinContent}
              </div>
            );
          })}

          {/* Disabled / Missing Plugin Cabin Recovery View */}
          {activePluginId && (!activePlugin || !activePlugin.enabled) && (
            <div className="cz-plugin-offline-card" role="status">
              <h3>板块「{activePlugin?.manifest.name ?? activePluginId}」未开启或不存在</h3>
              <p className="cz-plugin-offline-msg">
                {activePlugin
                  ? '该插件当前已关闭，本地数据均已保留。可立即重新开启或在「插件管理」中调整。'
                  : '可在「插件管理」中重新开启或接入该板块。'}
              </p>
              <div className="cz-plugin-offline-actions">
                {activePlugin && !activePlugin.enabled && (
                  <button
                    type="button"
                    className="cz-btn is-primary"
                    disabled={enablingPluginId === activePlugin.id}
                    onClick={() => void handleQuickEnablePlugin(activePlugin.id)}
                  >
                    {enablingPluginId === activePlugin.id
                      ? '开启中…'
                      : `立即开启「${activePlugin.manifest.name}」`}
                  </button>
                )}
                <button
                  type="button"
                  className={activePlugin && !activePlugin.enabled ? 'cz-btn' : 'cz-btn is-primary'}
                  onClick={() => navigate('desk')}
                >
                  返回工作台
                </button>
                <button
                  type="button"
                  className="cz-btn"
                  onClick={() => openPackManager(activePluginId)}
                >
                  插件管理
                </button>
              </div>
            </div>
          )}

          {mobile && pluginToolsId && (
            <footer className="studio-footer cz-plugin-tools-footer">
              <button type="button" popoverTarget={pluginToolsId} className="cz-plugin-tools-trigger">
                插件操作
              </button>
            </footer>
          )}
        </div>

        <ZeroBarrierOnboardingModal
          open={onboardingOpen}
          initialStep={onboardingStep}
          packs={snapshot.packs}
          enabledPackIds={snapshot.layout.enabledPacks}
          kbDocCount={kbDocCount ?? 0}
          connectorsConfiguredCount={connectorsConfiguredCount ?? 0}
          onClose={handleCloseZeroBarrierOnboarding}
          onWorkbenchMutated={handleV2DataMutated}
          onOpenPackManager={() => openPackManager()}
          onOpenConnectors={() => handleOpenConnectors()}
        />

        {tourOpen && (
          <FirstRunTourModal
            mobile={mobile}
            activeCabin={activeCabin}
            kbDocCount={kbDocCount ?? 0}
            onClose={() => setTourOpen(false)}
            onSeededDemo={handleV2DataMutated}
            onConfigureSearch={() => openZeroBarrierOnboarding(2)}
            onOpenConnectorWizard={(connectorId) => {
              handleOpenConnectors(connectorId);
            }}
            onTryKnowledgeSearch={(query) => {
              setExternalKbQuery(query);
              navigate('knowledge');
            }}
          />
        )}

        {/* Full-screen Jarvis workspace */}
        <JarvisChatDrawer
          open={chatOpen}
          chatTick={v2Events.chat ?? 0}
          nickname={snapshot.profile.nickname}
          readerOpen={!!activeKbDocId}
          kbDocCount={kbDocCount}
          packs={enabledPacks}
          onOpenKnowledge={() => { setChatOpen(false); navigate('knowledge'); }}
          onOpenConnectors={handleOpenConnectors}
          onClose={() => setChatOpen(false)}
          attachedSnippets={attachedSnippets}
          onRemoveSnippet={handleRemoveSnippet}
          onClearSnippets={handleClearSnippets}
          onOpenKbDoc={(docId) => setActiveKbDocId(docId)}
          onGoToMcpHub={() => navigate('settings/agents')}
          preferredAdapterId={preferredChatAdapter}
          onWorkbenchMutated={handleV2DataMutated}
          vaultSessionToken={vaultSessionToken}
          billsAiSummary={billsAiSummary}
          onOpenVaultBills={() => {
            setChatOpen(false);
            navigate(LEDGER_PLUGIN_CABIN_ID);
          }}
          pendingPrompt={pendingChatPrompt}
          onConsumePendingPrompt={() => setPendingChatPrompt(null)}
        />

        {/* Shared KB Document Detail Reader Slide-Over */}
        <KbDocReaderDrawer
          docId={activeKbDocId}
          onClose={() => setActiveKbDocId(null)}
          onAskInChat={handleAttachSnippetAndOpenChat}
        />

        {/* Existing v1 Modals & Drawers + Shell Profile/Reset Modals */}
        <DeepCabinDrawer
          pack={selectedPack}
          plugin={selectedPackPlugin}
          allPacks={enabledPacks}
          allPlugins={plugins}
          activeFullScreenPluginId={activePluginId && activePlugin?.enabled ? activePluginId : null}
          cacheEpoch={cacheEpoch}
          initialCardId={selectedCabin?.cardId}
          origin={selectedCabin?.origin}
          energyTick={v2Events.energy ?? 0}
          vaultSessionToken={vaultSessionToken}
          vaultTick={v2Events.vault ?? 0}
          onVaultSessionTokenChange={setVaultSessionToken}
          onBillsPolicySync={setBillsAiSummary}
          onClose={closeSelectedCabin}
          onSwitchPack={packId => {
            hashSyncModeRef.current = 'push';
            setSelectedCabin({ packId, origin: selectedCabin?.origin });
          }}
          onOpenPluginCabin={(pluginId) => navigate(`plugin:${pluginId}`)}
          onOpenPluginManager={() => openPackManager(selectedPackPlugin?.id)}
          onOpenNotifications={() => {
            closeSelectedCabin();
            navigate('notifications');
          }}
          onDataMutated={handleV2DataMutated}
          onToggleItem={(packId, cardId, itemId, nextChecked) =>
            toggleChecklistItem(packId, cardId, itemId, nextChecked)
          }
          onMutateCard={upsertCardData}
          actionContext={moldActionContext}
          onTriggerWeeklyReview={handleTriggerWeeklyReview}
          onSaveConstraints={handleSaveConstraints}
          onTriggerQuickPrompt={handleTriggerQuickPrompt}
          memberStatus={memberInfo?.status ?? null}
          memberAccessTier={
            selectedPackPlugin
              ? updaterInfo?.status.memberCatalogPlugins?.find((p) => p.id === selectedPackPlugin.id)
                  ?.accessTier
              : undefined
          }
          resolveMemberAccessTier={(pluginId) =>
            updaterInfo?.status.memberCatalogPlugins?.find((p) => p.id === pluginId)?.accessTier
          }
          onOpenMemberAccess={openMemberAccessModal}
        />

        <LanQrModal
          open={lanModalOpen}
          onClose={() => setLanModalOpen(false)}
          fetchLanInfo={fetchLanInfo}
        />

        <PackManagerDrawer
          open={packManager !== null}
          targetId={packManager?.targetId}
          layout={snapshot.layout}
          packs={snapshot.packs}
          plugins={plugins}
          pluginIssues={snapshot.pluginIssues}
          workbenchVersion={snapshot.workbenchVersion}
          isCleanStart={isCleanStart}
          profileConstraints={snapshot.profile.crossPackConstraints}
          onClose={closePackManager}
          onUpdateLayout={updateLayout}
          onRefreshWorkbench={refresh}
          onOpenPluginWorkspace={(pluginId) => navigate(`plugin:${pluginId}`)}
          updaterStatus={updaterInfo?.status ?? null}
          canMutateUpdater={updaterInfo?.canMutate ?? false}
          onUpdaterStatusChange={(nextStatus, nextCanMutate) =>
            setUpdaterInfo((prev) => ({
              ok: true,
              canMutate: nextCanMutate ?? prev?.canMutate ?? true,
              status: nextStatus
            }))
          }
          memberStatus={memberInfo?.status ?? null}
          canMutateMember={memberInfo?.canMutate ?? true}
          onOpenMemberAccess={openMemberAccessModal}
          pendingAutoInstallPluginId={pendingAutoInstallPluginId}
          onAutoInstallHandled={() => setPendingAutoInstallPluginId(null)}
        />

        <MemberAccessModal
          open={memberModal.open}
          initialMode={memberModal.mode}
          targetPlugin={memberModal.targetPlugin ?? null}
          memberStatus={memberInfo?.status ?? null}
          onClose={() => setMemberModal((prev) => ({ ...prev, open: false }))}
          onMemberStatusChange={(nextMemberStatus, nextUpdaterStatus) => {
            setMemberInfo((prev) => ({
              ok: true,
              canMutate: prev?.canMutate ?? true,
              status: nextMemberStatus
            }));
            if (nextUpdaterStatus) {
              setUpdaterInfo((prev) => ({
                ok: true,
                canMutate: prev?.canMutate ?? true,
                status: nextUpdaterStatus
              }));
            }
          }}
          onEntitledReady={(plugin) => {
            setPendingAutoInstallPluginId(plugin.id);
          }}
        />

        <NicknameEditModal
          open={nicknameModalOpen}
          nickname={snapshot.profile.nickname}
          onClose={() => setNicknameModalOpen(false)}
          onSaveNickname={handleSaveNickname}
        />

        <ProfileAppearanceModal
          open={profileModalOpen}
          themes={snapshot.themes}
          activeTheme={snapshot.layout.activeTheme}
          colorMode={snapshot.layout.colorMode}
          onClose={() => setProfileModalOpen(false)}
          onChangeTheme={handleChangeTheme}
        />

        {pluginContextMenu &&
          typeof document !== 'undefined' &&
          createPortal(
            <PluginContextMenu
              target={pluginContextMenu}
              activeCabin={activeCabin}
              vaultUnlocked={Boolean(vaultSessionToken)}
              restartingPluginId={restartingPluginId}
              onClose={() => setPluginContextMenu(null)}
              onOpenPluginFullScreen={(pluginId) => navigate(`plugin:${pluginId}`)}
              onOpenPackDrawer={(packId) => {
                const pluginCabinKey: CabinId = `plugin:${packId}`;
                if (activeCabin === pluginCabinKey) {
                  setActiveCabin('desk');
                }
                setVisitedCabins((prev) => prev.filter((c) => c !== pluginCabinKey));
                hashSyncModeRef.current = 'push';
                setPackManager(null);
                setSelectedCabin({ packId });
              }}
              onDispatchQuickAction={handleDispatchPluginQuickAction}
              onRestartService={(plugin) => void handleContextRestartService(plugin)}
              onLockEncryptedSession={() => void handleContextLockEncryptedSession()}
              onCopyAiPrompt={(plugin, pack) => void handleContextCopyAiPrompt(plugin, pack)}
              onAskJarvis={handleContextAskJarvis}
              onChangeNavSlot={(plugin, nextNav) => void handleContextChangeNavSlot(plugin, nextNav)}
              onOpenPluginManager={(pluginId) => openPackManager(pluginId)}
              onOpenNotifications={() => navigate('notifications')}
            />,
            document.body
          )}

        {shellToast && (
          <div className="cz-shell-toast" role="status" aria-live="polite">
            {shellToast}
          </div>
        )}
      </div>
    </ThemeProvider>
  );
};
