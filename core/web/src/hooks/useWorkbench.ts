import { studioLayout } from '../../../schema/appearance.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MoldMutationHandler, MoldOperation } from '../../../molds/types.js';
import type { WorkbenchNotificationAlertEvent } from '../../../notifications/types.js';
import type { BentoCardPlacement, CardSize, ColorMode } from '../../../schema/layout.js';
import { applyKanbanStatusToggle, type ChecklistPayload } from '../../../schema/molds.js';
import type { WorkbenchSnapshot } from '../../../schema/workbench.js';
import type { V2SseCounters } from '../types/v2.js';

export interface LanInterfaceInfo {
  name: string;
  address: string;
  url: string;
  qrSvg?: string;
}

export interface LanInfoResponse {
  port: number;
  preferredUrl: string | null;
  qrSvg: string | null;
  qrDataUrl: string | null;
  interfaces: LanInterfaceInfo[];
  fallbackHint?: string | null;
  troubleshootingHints: string[];
}

export interface ProfileOnboardingPatch {
  completed?: boolean;
  cleanStartApplied?: boolean;
  autoLaunchZeroBarrier?: boolean;
  zeroBarrierCompleted?: boolean;
  zeroBarrierDismissedAt?: string | null;
  completedSteps?: string[];
  dismissedAt?: string | null;
}

export interface ProfilePatchPayload {
  nickname?: string;
  greeting?: string;
  todayInsight?: string;
  bio?: string;
  lifeTags?: string[];
  crossPackConstraints?: Record<string, unknown>;
  onboarding?: ProfileOnboardingPatch;
}

export interface LayoutPatchPayload {
  activeTheme?: string;
  colorMode?: ColorMode;
  enabledPacks?: string[];
  enablePacks?: string[];
  disablePacks?: string[];
  seedMode?: 'empty' | 'defaults';
  bentoCards?: BentoCardPlacement[];
  updateCard?: {
    packId: string;
    cardId: string;
    size?: CardSize;
    order?: number;
    hidden?: boolean;
  };
  packOverrides?: Record<string, { customTitle?: string; accentOverride?: string }>;
  profilePatch?: ProfilePatchPayload;
}

export interface SpaceResetOptions {
  mode?: 'clean-start' | 'clear-kb';
  clearKb?: boolean;
  clearChatSessions?: boolean;
  clearConnectors?: boolean;
  keepPacks?: string[];
  nickname?: string;
}

export interface SpaceResetResponse {
  ok: boolean;
  mode?: 'clean-start' | 'clear-kb';
  backupDir?: string;
  enabledPacks?: string[];
  clearedKb?: boolean;
  clearedChatSessions?: boolean;
  clearedConnectors?: boolean;
}

export interface UseWorkbenchResult {
  snapshot: WorkbenchSnapshot | null;
  loading: boolean;
  error: string | null;
  liveConnected: boolean;
  v2Events: V2SseCounters;
  latestNotificationAlert: WorkbenchNotificationAlertEvent | null;
  refresh: () => Promise<void>;
  toggleChecklistItem: (
    packId: string,
    cardId: string,
    itemId: string,
    checked?: boolean
  ) => Promise<void>;
  upsertCardData: MoldMutationHandler;
  updateLayout: (patch: LayoutPatchPayload) => Promise<void>;
  resetSpace: (opts?: SpaceResetOptions) => Promise<SpaceResetResponse>;
  fetchLanInfo: () => Promise<LanInfoResponse>;
}

async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${fallback} (${res.status})`;
    try {
      const json = JSON.parse(text) as { message?: unknown; error?: unknown };
      if (typeof json.message === 'string' && json.message.trim()) {
        return `${fallback}: ${json.message}`;
      }
      if (typeof json.error === 'string' && json.error.trim()) {
        return `${fallback}: ${json.error}`;
      }
      if (
        json.error &&
        typeof json.error === 'object' &&
        'message' in json.error &&
        typeof (json.error as { message?: unknown }).message === 'string' &&
        (json.error as { message: string }).message.trim()
      ) {
        return `${fallback}: ${(json.error as { message: string }).message}`;
      }
    } catch {
      // plain text fallback
    }
    return `${fallback} (${res.status}): ${text.slice(0, 200)}`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

export function useWorkbench(): UseWorkbenchResult {
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [liveConnected, setLiveConnected] = useState<boolean>(false);
  const [latestNotificationAlert, setLatestNotificationAlert] =
    useState<WorkbenchNotificationAlertEvent | null>(null);
  const [v2Events, setV2Events] = useState<V2SseCounters>({
    connectors: 0,
    kb: 0,
    scheduler: 0,
    plugins: 0,
    sync: 0,
    chat: 0,
    vault: 0,
    agents: 0,
    updater: 0,
    notifications: 0,
    weather: 0,
    deskPreferences: 0
  });
  const liveConnectedRef = useRef<boolean>(false);
  const lastResyncAtRef = useRef<number>(0);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/workbench', {
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`加载工作台失败 (${res.status}): ${text}`);
      }
      const data = (await res.json()) as WorkbenchSnapshot;
      // A running pre-upgrade server can still send a fallback notice for a retired theme.
      const layout = studioLayout(data.layout);
      const warnings = layout.activeTheme === data.layout.activeTheme ? data.warnings :
        data.warnings.filter(w => !w.startsWith('Configured activeTheme "' + data.layout.activeTheme + '" was not found;'));
      setSnapshot({ ...data, layout, warnings });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const triggerFullResync = useCallback(() => {
    const now = Date.now();
    if (now - lastResyncAtRef.current < 1200) {
      return;
    }
    lastResyncAtRef.current = now;
    void refresh();
    setV2Events((prev) => ({
      connectors: prev.connectors + 1,
      kb: prev.kb + 1,
      scheduler: prev.scheduler + 1,
      plugins: (prev.plugins ?? 0) + 1,
      sync: (prev.sync ?? 0) + 1,
      chat: (prev.chat ?? 0) + 1,
      vault: (prev.vault ?? 0) + 1,
      agents: (prev.agents ?? 0) + 1,
      updater: (prev.updater ?? 0) + 1,
      notifications: (prev.notifications ?? 0) + 1,
      weather: (prev.weather ?? 0) + 1,
      deskPreferences: (prev.deskPreferences ?? 0) + 1,
      obsidian: (prev.obsidian ?? 0) + 1,
      energy: (prev.energy ?? 0) + 1
    }));
  }, [refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (typeof EventSource === 'undefined') {
      return;
    }

    let disposed = false;
    let hasOpenedOnce = false;
    let lastActivityAt = Date.now();
    let eventSource: EventSource | null = null;

    const markActivity = () => {
      lastActivityAt = Date.now();
    };

    const handleUpdate = () => {
      markActivity();
      void refresh();
    };
    const handleConnectorUpdated = () => {
      markActivity();
      setV2Events((prev) => ({ ...prev, connectors: prev.connectors + 1 }));
    };
    const handleConnectorSynced = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        connectors: prev.connectors + 1,
        kb: prev.kb + 1
      }));
    };
    const handleKbUpdated = () => {
      markActivity();
      setV2Events((prev) => ({ ...prev, kb: prev.kb + 1 }));
    };
    const handleKbSemanticUpdated = (ev: Event) => {
      markActivity();
      if (typeof window !== 'undefined') {
        let detail: unknown = undefined;
        try {
          const msg = ev as MessageEvent<string>;
          if (typeof msg.data === 'string' && msg.data) {
            detail = JSON.parse(msg.data);
          }
        } catch {
          // ignore malformed event payload
        }
        window.dispatchEvent(new CustomEvent('czero:kb-semantic-updated', { detail }));
      }
    };
    const handleSchedulerEvent = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        scheduler: prev.scheduler + 1,
        connectors: prev.connectors + 1
      }));
    };
    const handlePluginUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        plugins: (prev.plugins ?? 0) + 1
      }));
      void refresh();
    };
    const handleFeishuSyncUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        sync: (prev.sync ?? 0) + 1
      }));
    };
    const handleChatUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        chat: (prev.chat ?? 0) + 1
      }));
    };
    const handleVaultUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        vault: (prev.vault ?? 0) + 1
      }));
    };
    const handleAgentUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        agents: (prev.agents ?? 0) + 1
      }));
    };
    const handleUpdaterUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        updater: (prev.updater ?? 0) + 1
      }));
    };
    const handleNotificationsUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        notifications: (prev.notifications ?? 0) + 1
      }));
    };
    const handleNotificationAlert = (event: MessageEvent) => {
      markActivity();
      try {
        const parsed = JSON.parse(String(event.data ?? '')) as WorkbenchNotificationAlertEvent;
        if (parsed && typeof parsed.id === 'string' && typeof parsed.title === 'string') {
          setLatestNotificationAlert(parsed);
        }
      } catch {
        // Ignore malformed notification alert frame
      }
      setV2Events((prev) => ({
        ...prev,
        notifications: (prev.notifications ?? 0) + 1
      }));
    };
    const handleWeatherUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        weather: (prev.weather ?? 0) + 1
      }));
    };
    const handleDeskPreferencesUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        deskPreferences: (prev.deskPreferences ?? 0) + 1
      }));
    };
    const handleObsidianUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        obsidian: (prev.obsidian ?? 0) + 1
      }));
    };
    const handleEnergyUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        energy: (prev.energy ?? 0) + 1
      }));
    };
    const handleMemberUpdated = () => {
      markActivity();
      setV2Events((prev) => ({
        ...prev,
        member: (prev.member ?? 0) + 1
      }));
    };
    const handleHeartbeat = () => {
      markActivity();
      if (!liveConnectedRef.current) {
        liveConnectedRef.current = true;
        setLiveConnected(true);
      }
    };

    const closeStream = () => {
      if (!eventSource) return;
      eventSource.removeEventListener('workbench-update', handleUpdate);
      eventSource.removeEventListener('connector-updated', handleConnectorUpdated);
      eventSource.removeEventListener('connector-synced', handleConnectorSynced);
      eventSource.removeEventListener('kb-updated', handleKbUpdated);
      eventSource.removeEventListener('kb-semantic-updated', handleKbSemanticUpdated);
      eventSource.removeEventListener('scheduler-event', handleSchedulerEvent);
      eventSource.removeEventListener('plugin-updated', handlePluginUpdated);
      eventSource.removeEventListener('feishu-sync-updated', handleFeishuSyncUpdated);
      eventSource.removeEventListener('chat-updated', handleChatUpdated);
      eventSource.removeEventListener('vault-updated', handleVaultUpdated);
      eventSource.removeEventListener('agent-updated', handleAgentUpdated);
      eventSource.removeEventListener('updater-updated', handleUpdaterUpdated);
      eventSource.removeEventListener('member-updated', handleMemberUpdated);
      eventSource.removeEventListener('notifications-updated', handleNotificationsUpdated);
      eventSource.removeEventListener('notification-alert', handleNotificationAlert);
      eventSource.removeEventListener('weather-updated', handleWeatherUpdated);
      eventSource.removeEventListener('desk-preferences-updated', handleDeskPreferencesUpdated);
      eventSource.removeEventListener('obsidian-updated', handleObsidianUpdated);
      eventSource.removeEventListener('energy-updated', handleEnergyUpdated);
      eventSource.removeEventListener('heartbeat', handleHeartbeat);
      eventSource.close();
      eventSource = null;
    };

    const connectStream = () => {
      if (disposed) return;
      closeStream();
      const next = new EventSource('/api/events');
      eventSource = next;
      next.onopen = () => {
        markActivity();
        liveConnectedRef.current = true;
        setLiveConnected(true);
        if (hasOpenedOnce) {
          // Reconnected after mobile sleep or Wi-Fi drop: catch up any missed updates
          triggerFullResync();
        }
        hasOpenedOnce = true;
      };
      next.onerror = () => {
        liveConnectedRef.current = false;
        setLiveConnected(false);
      };
      next.addEventListener('workbench-update', handleUpdate);
      next.addEventListener('connector-updated', handleConnectorUpdated);
      next.addEventListener('connector-synced', handleConnectorSynced);
      next.addEventListener('kb-updated', handleKbUpdated);
      next.addEventListener('kb-semantic-updated', handleKbSemanticUpdated);
      next.addEventListener('scheduler-event', handleSchedulerEvent);
      next.addEventListener('plugin-updated', handlePluginUpdated);
      next.addEventListener('feishu-sync-updated', handleFeishuSyncUpdated);
      next.addEventListener('chat-updated', handleChatUpdated);
      next.addEventListener('vault-updated', handleVaultUpdated);
      next.addEventListener('agent-updated', handleAgentUpdated);
      next.addEventListener('updater-updated', handleUpdaterUpdated);
      next.addEventListener('member-updated', handleMemberUpdated);
      next.addEventListener('notifications-updated', handleNotificationsUpdated);
      next.addEventListener('notification-alert', handleNotificationAlert);
      next.addEventListener('weather-updated', handleWeatherUpdated);
      next.addEventListener('desk-preferences-updated', handleDeskPreferencesUpdated);
      next.addEventListener('obsidian-updated', handleObsidianUpdated);
      next.addEventListener('energy-updated', handleEnergyUpdated);
      next.addEventListener('heartbeat', handleHeartbeat);
    };

    connectStream();

    const handleResumeSync = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      triggerFullResync();
      // iOS Safari / WeChat WebView can leave backgrounded EventSource sockets half-open
      const isClosed = !eventSource || eventSource.readyState === 2;
      const isStale = Date.now() - lastActivityAt > 40_000;
      if (isClosed || isStale) {
        connectStream();
      }
    };

    const handleOnline = () => {
      if (disposed) return;
      triggerFullResync();
      connectStream();
    };

    document.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('focus', handleResumeSync);
    window.addEventListener('pageshow', handleResumeSync);
    window.addEventListener('online', handleOnline);

    // Gentle fallback sync only while SSE is disconnected and tab is visible
    const fallbackTimer = window.setInterval(() => {
      if (disposed || liveConnectedRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      triggerFullResync();
    }, 8_000);

    return () => {
      disposed = true;
      window.clearInterval(fallbackTimer);
      document.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('focus', handleResumeSync);
      window.removeEventListener('pageshow', handleResumeSync);
      window.removeEventListener('online', handleOnline);
      closeStream();
      liveConnectedRef.current = false;
      setLiveConnected(false);
    };
  }, [refresh, triggerFullResync]);

  const toggleChecklistItem = useCallback(
    async (packId: string, cardId: string, itemId: string, checked?: boolean) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          packs: prev.packs.map((pack) => {
            if (pack.manifest.id !== packId) return pack;
            return {
              ...pack,
              cards: pack.cards.map((card) => {
                if (card.id !== cardId || card.mold !== 'checklist-card' || !card.data) {
                  return card;
                }
                const payload = card.data as ChecklistPayload;
                const toggled = applyKanbanStatusToggle(payload.groups, itemId, checked);
                return {
                  ...card,
                  data: {
                    ...payload,
                    groups: toggled.groups
                  }
                };
              })
            };
          })
        };
      });

      const res = await fetch('/api/checklist/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packId, cardId, itemId, checked })
      });

      if (!res.ok) {
        await refresh();
        throw new Error(await readApiError(res, '勾选保存失败'));
      }

      await refresh();
    },
    [refresh]
  );

  const upsertCardData = useCallback<MoldMutationHandler>(
    async (
      packId: string,
      cardId: string,
      operation: MoldOperation,
      payload: unknown
    ) => {
      const res = await fetch('/api/cards/upsert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packId, cardId, operation, payload })
      });

      if (!res.ok) {
        throw new Error(await readApiError(res, '保存卡片数据失败'));
      }

      let nextCardData: unknown = undefined;
      try {
        const result = (await res.json()) as { ok?: boolean; data?: unknown };
        nextCardData = result.data;
      } catch {
        // Response body may be empty in minimal mocks
      }

      if (nextCardData !== undefined) {
        setSnapshot((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            packs: prev.packs.map((pack) => {
              if (pack.manifest.id !== packId) return pack;
              return {
                ...pack,
                cards: pack.cards.map((card) =>
                  card.id === cardId
                    ? ({ ...card, data: nextCardData, error: undefined } as typeof card)
                    : card
                )
              };
            })
          };
        });
      }

      await refresh();
    },
    [refresh]
  );

  const updateLayout = useCallback(
    async (patch: LayoutPatchPayload) => {
      // Optimistically apply bentoCards reorder/resize so drag-and-drop never flickers
      if (patch.bentoCards) {
        const nextCards = patch.bentoCards;
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                layout: {
                  ...prev.layout,
                  bentoCards: nextCards
                }
              }
            : prev
        );
      }

      const res = await fetch('/api/layout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      if (!res.ok) {
        await refresh();
        throw new Error(await readApiError(res, '更新布局失败'));
      }
      await refresh();
    },
    [refresh]
  );

  const resetSpace = useCallback(
    async (opts?: SpaceResetOptions): Promise<SpaceResetResponse> => {
      const res = await fetch('/api/space/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts ?? { mode: 'clean-start', clearKb: true, clearChatSessions: true })
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, '清空空间失败'));
      }
      const data = (await res.json()) as SpaceResetResponse;
      await refresh();
      return {
        ok: Boolean(data.ok),
        mode: data.mode,
        backupDir: data.backupDir,
        enabledPacks: data.enabledPacks,
        clearedKb: data.clearedKb,
        clearedChatSessions: data.clearedChatSessions,
        clearedConnectors: data.clearedConnectors
      };
    },
    [refresh]
  );

  const fetchLanInfo = useCallback(async (): Promise<LanInfoResponse> => {
    const res = await fetch('/api/lan-info', {
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) {
      throw new Error(await readApiError(res, '获取局域网扫码信息失败'));
    }
    return (await res.json()) as LanInfoResponse;
  }, []);

  return {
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
  };
}
