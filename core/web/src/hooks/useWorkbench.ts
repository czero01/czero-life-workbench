import { studioLayout } from '../../../schema/appearance.js';
import { useCallback, useEffect, useState } from 'react';
import type { AccentToken } from '../../../schema/ids.js';
import type { BentoCardPlacement, CardSize, ColorMode } from '../../../schema/layout.js';
import type { ChecklistPayload, MoldId } from '../../../schema/molds.js';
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

export interface ProfilePatchPayload {
  nickname?: string;
  greeting?: string;
  todayInsight?: string;
  bio?: string;
  lifeTags?: string[];
  crossPackConstraints?: Record<string, unknown>;
}

export interface LayoutPatchPayload {
  activeTheme?: string;
  colorMode?: ColorMode;
  enabledPacks?: string[];
  enablePacks?: string[];
  disablePacks?: string[];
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

export interface CustomPackCardCreateInput {
  id: string;
  title: string;
  subtitle?: string;
  mold: MoldId;
  dataFile?: string;
  defaultSize?: CardSize;
  homeFeatured?: boolean;
  description?: string;
  initialData: unknown;
}

export interface CustomPackCreatePayload {
  id: string;
  name: string;
  icon: string;
  accentToken?: AccentToken;
  description: string;
  crossPackLinks?: Array<{ targetPackId: string; relation: string }>;
  cards: CustomPackCardCreateInput[];
  enableImmediately?: boolean;
}

export interface UseWorkbenchResult {
  snapshot: WorkbenchSnapshot | null;
  loading: boolean;
  error: string | null;
  liveConnected: boolean;
  v2Events: V2SseCounters;
  refresh: () => Promise<void>;
  toggleChecklistItem: (
    packId: string,
    cardId: string,
    itemId: string,
    checked?: boolean
  ) => Promise<void>;
  updateLayout: (patch: LayoutPatchPayload) => Promise<void>;
  createCustomPack: (payload: CustomPackCreatePayload) => Promise<void>;
  fetchLanInfo: () => Promise<LanInfoResponse>;
}

export function useWorkbench(): UseWorkbenchResult {
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [liveConnected, setLiveConnected] = useState<boolean>(false);
  const [v2Events, setV2Events] = useState<V2SseCounters>({
    connectors: 0,
    kb: 0,
    scheduler: 0
  });

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/workbench', {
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

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (typeof EventSource === 'undefined') {
      return;
    }

    const eventSource = new EventSource('/api/events');
    eventSource.onopen = () => setLiveConnected(true);
    eventSource.onerror = () => setLiveConnected(false);

    const handleUpdate = () => {
      void refresh();
    };
    const handleConnectorUpdated = () => {
      setV2Events((prev) => ({ ...prev, connectors: prev.connectors + 1 }));
    };
    const handleConnectorSynced = () => {
      setV2Events((prev) => ({
        ...prev,
        connectors: prev.connectors + 1,
        kb: prev.kb + 1
      }));
    };
    const handleKbUpdated = () => {
      setV2Events((prev) => ({ ...prev, kb: prev.kb + 1 }));
    };
    const handleSchedulerEvent = () => {
      setV2Events((prev) => ({
        ...prev,
        scheduler: prev.scheduler + 1,
        connectors: prev.connectors + 1
      }));
    };

    eventSource.addEventListener('workbench-update', handleUpdate);
    eventSource.addEventListener('connector-updated', handleConnectorUpdated);
    eventSource.addEventListener('connector-synced', handleConnectorSynced);
    eventSource.addEventListener('kb-updated', handleKbUpdated);
    eventSource.addEventListener('scheduler-event', handleSchedulerEvent);

    return () => {
      eventSource.removeEventListener('workbench-update', handleUpdate);
      eventSource.removeEventListener('connector-updated', handleConnectorUpdated);
      eventSource.removeEventListener('connector-synced', handleConnectorSynced);
      eventSource.removeEventListener('kb-updated', handleKbUpdated);
      eventSource.removeEventListener('scheduler-event', handleSchedulerEvent);
      eventSource.close();
      setLiveConnected(false);
    };
  }, [refresh]);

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
                return {
                  ...card,
                  data: {
                    ...payload,
                    groups: payload.groups.map((group) => ({
                      ...group,
                      items: group.items.map((item) =>
                        item.id === itemId
                          ? {
                              ...item,
                              checked: checked !== undefined ? checked : !item.checked
                            }
                          : item
                      )
                    }))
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
        const body = await res.text();
        throw new Error(`勾选保存失败 (${res.status}): ${body}`);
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
        const body = await res.text();
        throw new Error(`更新布局失败 (${res.status}): ${body}`);
      }
      await refresh();
    },
    [refresh]
  );

  const createCustomPack = useCallback(
    async (payload: CustomPackCreatePayload) => {
      const res = await fetch('/api/custom-packs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`创建自定义爱好板块失败 (${res.status}): ${body}`);
      }
      await refresh();
    },
    [refresh]
  );

  const fetchLanInfo = useCallback(async (): Promise<LanInfoResponse> => {
    const res = await fetch('/api/lan-info', {
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`获取局域网扫码信息失败 (${res.status}): ${body}`);
    }
    return (await res.json()) as LanInfoResponse;
  }, []);

  return {
    snapshot,
    loading,
    error,
    liveConnected,
    v2Events,
    refresh,
    toggleChecklistItem,
    updateLayout,
    createCustomPack,
    fetchLanInfo
  };
}
