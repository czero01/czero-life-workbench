import { STUDIO_THEME_ID } from '../../schema/appearance.js';
import type { ColorMode } from '../../schema/layout.js';
import type { ChecklistPayload } from '../../schema/molds.js';
import { generateSafeId, type MoldActionContext } from '../../molds/types.js';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ThemeProvider } from '../../theme-runtime/index.js';
import { AutopilotMcpHub } from './components/AutopilotMcpHub.js';
import { BentoGrid } from './components/BentoGrid.js';
import { cabinOrigin, transitionCabin, type CabinOrigin } from './components/cabinMotion.js';
import { ConnectorsHub } from './components/ConnectorsHub.js';
import { DeepCabinDrawer } from './components/DeepCabinDrawer.js';
import { BeginnerQuickStartStrip } from './components/DeskScene.js';
import { FirstRunTourModal } from './components/FirstRunTourModal.js';
import { HobbyOnboardingModal } from './components/HobbyOnboardingModal.js';
import { JarvisChatDrawer } from './components/JarvisChatDrawer.js';
import { KbDocReaderDrawer } from './components/KbDocReaderDrawer.js';
import { KnowledgeExplorer } from './components/KnowledgeExplorer.js';
import { LanQrModal } from './components/LanQrModal.js';
import { PackManagerDrawer } from './components/PackManagerDrawer.js';
import { PluginWorkspaceHost } from './components/PluginWorkspaceHost.js';
import {
  CleanStartModal,
  ProfileAppearanceModal,
  TopBar
} from './components/TopBar.js';
import type { FeishuSyncBadgeSummary } from './components/FeishuSyncPanel.js';
import { VaultCabin, type VaultCabinSection } from './components/VaultCabin.js';
import { ZeroBarrierOnboardingModal } from './components/ZeroBarrierOnboardingModal.js';
import {
  fetchFeishuSyncStatus,
  type FeishuSyncStatusSnapshot
} from './hooks/useFeishuSyncApi.js';
import {
  fetchConnectors,
  fetchKbStats
} from './hooks/useV2Api.js';
import { useMobileLayout } from './hooks/useMobileLayout.js';
import {
  useWorkbench,
  type SpaceResetOptions
} from './hooks/useWorkbench.js';
import {
  extractPluginIdFromCabin,
  type AttachedKbSnippet,
  type CabinId,
  type CliAdapterId
} from './types/v2.js';

export const App: React.FC = () => {
  const {
    snapshot,
    loading,
    error,
    liveConnected,
    v2Events,
    refresh,
    toggleChecklistItem,
    upsertCardData,
    updateLayout,
    createCustomPack,
    resetSpace,
    fetchLanInfo
  } = useWorkbench();

  // Cabin Navigation (including strictly local-only AI-isolated Vault cabin & dynamic plugin cabins)
  const [activeCabin, setActiveCabin] = useState<CabinId>(() => {
    if (window.location.hash === '#vault') return 'vault';
    if (window.location.hash === '#autopilot' || window.location.hash === '#feishu-sync') {
      return 'autopilot';
    }
    if (window.location.hash.startsWith('#plugin/')) {
      const pid = window.location.hash.slice('#plugin/'.length).trim();
      if (pid) return `plugin:${pid}`;
    }
    return 'desk';
  });
  const [feishuSyncSummary, setFeishuSyncSummary] = useState<FeishuSyncBadgeSummary | null>(null);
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
        // Silently ignore on LAN mobile devices (loopback-only endpoint) or demo mode
      });
    return () => {
      cancelled = true;
    };
  }, [v2Events.sync, toFeishuBadgeSummary]);
  // In-memory only vault session token (NEVER persisted to storage; vault secrets remain 100% AI-isolated)
  const [vaultSessionToken, setVaultSessionToken] = useState<string | null>(null);
  const [vaultInitialSection, setVaultInitialSection] = useState<VaultCabinSection | null>(null);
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
    (cabin: CabinId, source?: HTMLElement) => {
      const origin = !mobile && source && cabin !== activeCabin ? cabinOrigin(source) : undefined;
      transitionCabin(origin, 'navigate', () => {
        if (window.scrollY) window.scrollTo({ top: 0, behavior: 'instant' });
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
  } | null>(null);

  function openCabin(packId: string, cardId?: string, source?: HTMLElement) {
    // If clicking a primary-nav external plugin from Bento, jump straight to its full workspace cabin
    const matchedPlugin = snapshot?.plugins?.find(
      (p) => p.id === packId && p.enabled
    );
    if (
      !selectedCabin &&
      matchedPlugin &&
      matchedPlugin.effectiveNav === 'primary' &&
      matchedPlugin.workspaceSrc &&
      matchedPlugin.effectiveWorkspace?.kind !== 'molds'
    ) {
      navigate(`plugin:${matchedPlugin.id}`, source);
      return;
    }

    if (selectedCabin?.packId === packId && selectedCabin.cardId === cardId) return;
    const rawOrigin = source && cabinOrigin(source);
    if (selectedCabin) {
      const origin = rawOrigin && selectedCabin.origin
        ? { ...rawOrigin, gutter: selectedCabin.origin.gutter }
        : rawOrigin ?? selectedCabin.origin;
      setSelectedCabin({ packId, cardId, origin });
      return;
    }
    transitionCabin(rawOrigin, 'open', () => setSelectedCabin({ packId, cardId, origin: rawOrigin }));
  }

  const [lanModalOpen, setLanModalOpen] = useState(false);
  const [packManager, setPackManager] = useState<{ targetId?: string } | null>(null);
  const [hobbyModalOpen, setHobbyModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [resetModalOpen, setResetModalOpen] = useState(false);

  // v2 Onboarding Tour, Zero-Barrier AI Onboarding Studio, Chat Drawer, Doc Reader & Cross-Cabin handoffs
  const [tourOpen, setTourOpen] = useState(() => window.location.hash === '#tour');
  const [onboardingOpen, setOnboardingOpen] = useState(
    () =>
      window.location.hash === '#onboarding' ||
      new URLSearchParams(window.location.search).get('onboarding') === '1'
  );
  const [onboardingStep, setOnboardingStep] = useState<1 | 2 | 3>(1);
  const zeroBarrierAutoLaunchedRef = useRef(false);
  const [chatOpen, setChatOpen] = useState(() => window.location.hash === '#jarvis');
  const [preferredChatAdapter, setPreferredChatAdapter] = useState<CliAdapterId | null>(null);
  const [attachedSnippets, setAttachedSnippets] = useState<AttachedKbSnippet[]>([]);
  const [activeKbDocId, setActiveKbDocId] = useState<string | null>(null);
  const [initialWizardConnectorId, setInitialWizardConnectorId] = useState<string | null>(null);
  const [externalKbQuery, setExternalKbQuery] = useState<string | null>(null);

  // Shared cross-cabin navigation states
  const [knowledgeConnectorFilter, setKnowledgeConnectorFilter] = useState<string | null>(null);
  const [pendingConnectorId, setPendingConnectorId] = useState<string | null>(null);

  // Shell status & briefing state
  const [briefingBusy, setBriefingBusy] = useState(false);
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

  // Live v2 summary badges (deduplicated so briefing/SSE bursts don't spam /api/kb/stats)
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
          setConnectorsConfiguredCount(connRes.value.healthSummary.configuredCount);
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

  // The tour, onboarding studio, vault link, and chat are opt-in, including when opened by a direct link.
  useEffect(() => {
    const openFromLink = () => {
      setChatOpen(window.location.hash === '#jarvis');
      setTourOpen(window.location.hash === '#tour');
      if (window.location.hash === '#vault') {
        setSelectedCabin(null);
        setActiveCabin('vault');
      } else if (
        window.location.hash === '#autopilot' ||
        window.location.hash === '#feishu-sync'
      ) {
        setSelectedCabin(null);
        setActiveCabin('autopilot');
      } else if (window.location.hash.startsWith('#plugin/')) {
        const pid = window.location.hash.slice('#plugin/'.length).trim();
        if (pid) {
          setSelectedCabin(null);
          setActiveCabin(`plugin:${pid}`);
        }
      }
      if (window.location.hash === '#onboarding') {
        setOnboardingStep(1);
        setOnboardingOpen(true);
      } else {
        setOnboardingOpen(false);
      }
    };
    window.addEventListener('hashchange', openFromLink);
    return () => window.removeEventListener('hashchange', openFromLink);
  }, []);

  useEffect(() => {
    const hash = window.location.hash;
    if (
      (!chatOpen && hash === '#jarvis') ||
      (!tourOpen && hash === '#tour') ||
      (!onboardingOpen && hash === '#onboarding')
    ) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
  }, [chatOpen, tourOpen, onboardingOpen]);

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
      opts?: { connectorId?: string; section?: 'profile' | 'briefing' | 'reset' }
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

  const handleSaveProfile = useCallback(
    async (patch: { nickname?: string; greeting?: string; bio?: string }) => {
      await updateLayout({ profilePatch: patch });
      showShellToast('个人资料已保存');
    },
    [updateLayout, showShellToast]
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
        setSelectedCabin(null);
        setAttachedSnippets([]);
        setActiveKbDocId(null);
        setKnowledgeConnectorFilter(null);
        setLocalV2Revision((n) => n + 1);
        showShellToast(
          result.backupDir
            ? `已备份至 ${result.backupDir.split('/').slice(-2).join('/')}，空间已焕新`
            : '已备份并清空示例数据，工作台已焕新'
        );
        return result;
      } catch (err) {
        zeroBarrierAutoLaunchedRef.current = prevAutoLaunchGuard;
        throw err;
      }
    },
    [resetSpace, showShellToast]
  );

  const handleTriggerBriefing = useCallback(
    async (mode: 'auto' | 'local' = 'auto'): Promise<string> => {
      if (briefingBusy) return '正在生成今日晨报，请稍候…';
      setBriefingBusy(true);
      try {
        const res = await fetch('/api/scheduler/briefing', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ mode, force: true })
        });
        if (!res.ok) {
          const text = await res.text();
          throw new Error(`触发晨报失败 (${res.status}): ${text.slice(0, 160)}`);
        }
        const data = (await res.json()) as {
          ok?: boolean;
          engine?: 'ai' | 'local';
          summary?: string;
          outcome?: { summary?: string; status?: string };
        };
        await refresh();
        const message =
          data.summary ||
          data.outcome?.summary ||
          (data.engine === 'local'
            ? '已基于当前待办与灵感生成本地晨报（0 额度）'
            : '今日跨源晨报已更新');
        showShellToast(message);
        return message;
      } finally {
        setBriefingBusy(false);
      }
    },
    [briefingBusy, refresh, showShellToast]
  );

  const handleFocusCardInput = useCallback(
    (packId: string, cardId: string) => {
      if (snapshot && !snapshot.layout.enabledPacks.includes(packId)) {
        setPackManager({ targetId: packId });
        showShellToast('该板块当前未开启，可在「板块管理」中重新开启');
        return;
      }
      const selector = `[data-card-key="${packId}:${cardId}"] .cz-mold-quickinput`;
      const input = document.querySelector<HTMLInputElement>(selector);
      if (input) {
        input.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        input.focus();
        return;
      }
      openCabin(packId, cardId);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedCabin, snapshot, showShellToast]
  );

  const handleDismissQuickStart = useCallback(
    async (payload: { completed: boolean; completedSteps: string[] }) => {
      const currentOnboarding = snapshot?.profile.onboarding;
      await updateLayout({
        profilePatch: {
          onboarding: {
            ...(currentOnboarding ?? {}),
            completed: payload.completed,
            completedSteps: payload.completedSteps,
            dismissedAt: new Date().toISOString()
          }
        }
      });
    },
    [snapshot?.profile.onboarding, updateLayout]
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
          : `已写入「今日主焦」（可在板块管理中开启该板块查看）`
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
      onTriggerBriefing: async (mode) => {
        await handleTriggerBriefing(mode ?? 'auto');
      },
      connectorSummary: {
        configuredCount: connectorsConfiguredCount ?? 0,
        totalDocs: kbDocCount ?? 0,
        briefingBusy
      },
      onTriggerWeeklyReview: handleTriggerWeeklyReview,
      reviewBusy,
      onSplitToFocus: handleSplitToFocus,
      onAddMissingIngredientsToGrocery: handleAddMissingIngredientsToGrocery,
      profileConstraints: snapshot?.profile.crossPackConstraints,
      enabledPackIds: snapshot?.layout.enabledPacks
    }),
    [
      navigateToTab,
      handleTriggerBriefing,
      connectorsConfiguredCount,
      kbDocCount,
      briefingBusy,
      handleTriggerWeeklyReview,
      reviewBusy,
      handleSplitToFocus,
      handleAddMissingIngredientsToGrocery,
      snapshot?.profile.crossPackConstraints,
      snapshot?.layout.enabledPacks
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

  const selectedPack = useMemo(() => {
    if (!snapshot || !selectedCabin) return null;
    return (
      snapshot.packs.find((p) => p.manifest.id === selectedCabin.packId) ?? null
    );
  }, [snapshot, selectedCabin]);

  const plugins = snapshot?.plugins ?? [];
  const selectedPackPlugin = useMemo(() => {
    if (!selectedPack) return null;
    return plugins.find((p) => p.id === selectedPack.manifest.id) ?? null;
  }, [plugins, selectedPack]);

  const activePluginId = extractPluginIdFromCabin(activeCabin);
  const activePlugin = useMemo(() => {
    if (!activePluginId) return null;
    return plugins.find((p) => p.id === activePluginId) ?? null;
  }, [plugins, activePluginId]);
  const activePluginPack = useMemo(() => {
    if (!activePluginId || !snapshot) return null;
    return snapshot.packs.find((p) => p.manifest.id === activePluginId) ?? null;
  }, [snapshot, activePluginId]);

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
        <TopBar
          profile={snapshot.profile}
          isDemoFallback={snapshot.isDemoFallback}
          liveConnected={liveConnected}
          attachedCount={attachedSnippets.length}
          packs={snapshot.packs}
          plugins={plugins}
          enabledPackIds={snapshot.layout.enabledPacks}
          activeCabin={activeCabin}
          kbDocCount={kbDocCount}
          connectorsConfiguredCount={connectorsConfiguredCount}
          vaultUnlocked={Boolean(vaultSessionToken)}
          feishuSyncSummary={feishuSyncSummary}
          onOpenFeishuSync={() => {
            navigate('autopilot');
            window.setTimeout(() => {
              document
                .getElementById('feishu-sync')
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 80);
          }}
          mobile={mobile}
          onChangeCabin={navigate}
          onSelectPack={openCabin}
          onSelectPlugin={(pluginId, source) => navigate(`plugin:${pluginId}`, source)}
          onOpenHobbyStudio={() => setHobbyModalOpen(true)}
          onOpenZeroBarrierOnboarding={openZeroBarrierOnboarding}
          onOpenFirstRunTour={() => setTourOpen(true)}
          onOpenJarvisChat={() => setChatOpen(true)}
          onOpenLanQr={() => setLanModalOpen(true)}
          onOpenPackManager={() => setPackManager({})}
          onOpenProfileAppearance={() => setProfileModalOpen(true)}
          onOpenCleanStart={() => setResetModalOpen(true)}
        />

        <div className="cz-desk-canvas">
          {snapshot.warnings.length > 0 && (
            <div className="cz-demo-banner cz-warning-banner" role="status">
              部分文件存在告警：{snapshot.warnings.join('；')}
            </div>
          )}

          {/* Cabin 1: Bento Desk */}
          {activeCabin === 'desk' && (
            <>
              <BeginnerQuickStartStrip
                profile={snapshot.profile}
                packs={snapshot.packs}
                configuredConnectorsCount={connectorsConfiguredCount ?? 0}
                onFocusCardInput={handleFocusCardInput}
                onOpenConnectors={() => handleOpenConnectors()}
                onOpenZeroBarrierOnboarding={openZeroBarrierOnboarding}
                onDismiss={handleDismissQuickStart}
              />
              <BentoGrid
                onAskJarvis={mobile ? () => setChatOpen(true) : undefined}
                attachedCount={attachedSnippets.length}
                layout={snapshot.layout}
                packs={snapshot.packs}
                synergyHints={snapshot.crossPackSynergyHints}
                onSelectPack={openCabin}
                onToggleItem={(packId, cardId, itemId, nextChecked) =>
                  toggleChecklistItem(packId, cardId, itemId, nextChecked)
                }
                onMutateCard={upsertCardData}
                actionContext={moldActionContext}
                onUpdateLayout={updateLayout}
                onOpenPackManager={() => setPackManager({})}
                onOpenHobbyStudio={() => setHobbyModalOpen(true)}
              />
            </>
          )}

          {/* Cabin 2: Connectors Hub */}
          {activeCabin === 'connectors' && (
            <ConnectorsHub
              sseTick={effectiveConnectorTick}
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
                setVaultInitialSection('bills');
                navigate('vault');
              }}
            />
          )}

          {/* Cabin 3: Knowledge Explorer */}
          {activeCabin === 'knowledge' && (
            <KnowledgeExplorer
              sseTick={effectiveKbTick}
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
          )}

          {/* Cabin 4: Encrypted Local-Only Key Vault (AI Physically Isolated) + Shared-Password Encrypted Bills */}
          {activeCabin === 'vault' && (
            <VaultCabin
              sessionToken={vaultSessionToken}
              onSessionTokenChange={setVaultSessionToken}
              initialSection={vaultInitialSection}
              onConsumeInitialSection={() => setVaultInitialSection(null)}
              onBillsPolicySync={setBillsAiSummary}
            />
          )}

          {/* Cabin 5: Autopilot & MCP Hub */}
          {activeCabin === 'autopilot' && (
            <AutopilotMcpHub
              sseTick={effectiveSchedulerTick}
              syncTick={v2Events.sync ?? 0}
              vaultUnlocked={Boolean(vaultSessionToken)}
              onFeishuSyncStatusChange={handleFeishuSyncSnapshot}
              onOpenChatWithAdapter={(adapterId) => {
                setPreferredChatAdapter(adapterId);
                setChatOpen(true);
              }}
              onWorkbenchMutated={handleV2DataMutated}
              profile={snapshot.profile}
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
              onSaveProfile={handleSaveProfile}
              onChangeTheme={handleChangeTheme}
              onResetSpace={handleResetSpace}
              onOpenConnectors={handleOpenConnectors}
              onOpenZeroBarrierOnboarding={openZeroBarrierOnboarding}
            />
          )}

          {/* Dynamic Plugin Workspace Cabin */}
          {activePluginId && (
            activePlugin && activePlugin.enabled ? (
              <PluginWorkspaceHost
                plugin={activePlugin}
                pack={activePluginPack}
                variant="cabin"
                onOpenPluginManager={() => setPackManager({ targetId: activePlugin.id })}
                onToggleItem={(packId, cardId, itemId, nextChecked) =>
                  toggleChecklistItem(packId, cardId, itemId, nextChecked)
                }
                onMutateCard={upsertCardData}
                actionContext={moldActionContext}
              />
            ) : (
              <div className="cz-plugin-offline-card" role="status">
                <h3>板块「{activePluginId}」未开启或不存在</h3>
                <p className="cz-plugin-offline-msg">
                  可在「板块管理」中重新开启或接入该板块。
                </p>
                <div className="cz-plugin-offline-actions">
                  <button
                    type="button"
                    className="cz-btn is-primary"
                    onClick={() => navigate('desk')}
                  >
                    返回工作台
                  </button>
                  <button
                    type="button"
                    className="cz-btn"
                    onClick={() => setPackManager({ targetId: activePluginId })}
                  >
                    板块管理
                  </button>
                </div>
              </div>
            )
          )}

          <footer className="studio-footer">
            <span>C-Zero LifeOS</span>
            <button type="button" onClick={() => openZeroBarrierOnboarding(1)}>AI 一键开箱</button>
            <button type="button" onClick={() => setTourOpen(true)}>新手引导</button>
          </footer>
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
          onOpenManualHobbyStudio={() => setHobbyModalOpen(true)}
          onOpenConnectors={() => handleOpenConnectors()}
        />

        {tourOpen && (
          <FirstRunTourModal
            mobile={mobile}
            activeCabin={activeCabin}
            kbDocCount={kbDocCount ?? 0}
            onClose={() => setTourOpen(false)}
            onSeededDemo={handleV2DataMutated}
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
          nickname={snapshot.profile.nickname}
          readerOpen={!!activeKbDocId}
          kbDocCount={kbDocCount}
          packs={snapshot.packs.filter(pack=>snapshot.layout.enabledPacks.includes(pack.manifest.id))}
          onOpenKnowledge={() => { setChatOpen(false); navigate('knowledge'); }}
          onOpenConnectors={handleOpenConnectors}
          onClose={() => setChatOpen(false)}
          attachedSnippets={attachedSnippets}
          onRemoveSnippet={handleRemoveSnippet}
          onClearSnippets={handleClearSnippets}
          onOpenKbDoc={(docId) => setActiveKbDocId(docId)}
          onGoToMcpHub={() => navigate('autopilot')}
          preferredAdapterId={preferredChatAdapter}
          onWorkbenchMutated={handleV2DataMutated}
          vaultSessionToken={vaultSessionToken}
          billsAiSummary={billsAiSummary}
          onOpenVaultBills={() => {
            setChatOpen(false);
            setVaultInitialSection('bills');
            navigate('vault');
          }}
        />

        {/* Shared KB Document Detail Reader Slide-Over */}
        <KbDocReaderDrawer
          docId={activeKbDocId}
          onClose={() => setActiveKbDocId(null)}
          onAskInChat={handleAttachSnippetAndOpenChat}
        />

        {/* Existing v1 Modals & Drawers + Shell Profile/Reset Modals */}
        <HobbyOnboardingModal
          open={hobbyModalOpen}
          isFirstVisit={false}
          isCleanStart={isCleanStart}
          profile={snapshot.profile}
          enabledPacks={snapshot.layout.enabledPacks}
          allPacks={snapshot.packs}
          onClose={() => setHobbyModalOpen(false)}
          onCreateCustomPack={createCustomPack}
          onApplyLayout={updateLayout}
        />

        <DeepCabinDrawer
          pack={selectedPack}
          plugin={selectedPackPlugin}
          allPacks={snapshot.packs}
          initialCardId={selectedCabin?.cardId}
          origin={selectedCabin?.origin}
          onClose={() => setSelectedCabin(null)}
          onSwitchPack={packId => setSelectedCabin({ packId, origin: selectedCabin?.origin })}
          onOpenPluginCabin={(pluginId) => navigate(`plugin:${pluginId}`)}
          onOpenPluginManager={() => {
            setSelectedCabin(null);
            setPackManager({ targetId: selectedPackPlugin?.id });
          }}
          onToggleItem={(packId, cardId, itemId, nextChecked) =>
            toggleChecklistItem(packId, cardId, itemId, nextChecked)
          }
          onMutateCard={upsertCardData}
          actionContext={moldActionContext}
          onTriggerBriefing={handleTriggerBriefing}
          onTriggerWeeklyReview={handleTriggerWeeklyReview}
          onSaveConstraints={handleSaveConstraints}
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
          isCleanStart={isCleanStart}
          profileConstraints={snapshot.profile.crossPackConstraints}
          onClose={() => setPackManager(null)}
          onUpdateLayout={updateLayout}
          onRefreshWorkbench={refresh}
          onOpenPluginWorkspace={(pluginId) => navigate(`plugin:${pluginId}`)}
        />

        <ProfileAppearanceModal
          open={profileModalOpen}
          profile={snapshot.profile}
          themes={snapshot.themes}
          activeTheme={snapshot.layout.activeTheme}
          colorMode={snapshot.layout.colorMode}
          onClose={() => setProfileModalOpen(false)}
          onSaveProfile={handleSaveProfile}
          onChangeTheme={handleChangeTheme}
        />

        <CleanStartModal
          open={resetModalOpen}
          profile={snapshot.profile}
          onClose={() => setResetModalOpen(false)}
          onResetSpace={handleResetSpace}
        />

        {shellToast && (
          <div className="cz-shell-toast" role="status" aria-live="polite">
            {shellToast}
          </div>
        )}
      </div>
    </ThemeProvider>
  );
};
