import { STUDIO_THEME_ID } from '../../schema/appearance.js';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ThemeProvider } from '../../theme-runtime/index.js';
import { AutopilotMcpHub } from './components/AutopilotMcpHub.js';
import { BentoGrid } from './components/BentoGrid.js';
import { cabinOrigin, transitionCabin, type CabinOrigin } from './components/cabinMotion.js';
import { ConnectorsHub } from './components/ConnectorsHub.js';
import { DeepCabinDrawer } from './components/DeepCabinDrawer.js';
import { FirstRunTourModal } from './components/FirstRunTourModal.js';
import { HobbyOnboardingModal } from './components/HobbyOnboardingModal.js';
import { JarvisChatDrawer } from './components/JarvisChatDrawer.js';
import { KbDocReaderDrawer } from './components/KbDocReaderDrawer.js';
import { KnowledgeExplorer } from './components/KnowledgeExplorer.js';
import { LanQrModal } from './components/LanQrModal.js';
import { PackManagerDrawer } from './components/PackManagerDrawer.js';
import { TopBar } from './components/TopBar.js';
import {
  fetchConnectors,
  fetchKbStats
} from './hooks/useV2Api.js';
import { useMobileLayout } from './hooks/useMobileLayout.js';
import { useWorkbench } from './hooks/useWorkbench.js';
import type { AttachedKbSnippet, CabinId, CliAdapterId } from './types/v2.js';

export const App: React.FC = () => {
  const {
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
  } = useWorkbench();

  // Four-Cabin Navigation
  const [activeCabin, setActiveCabin] = useState<CabinId>('desk');
  const mobile = useMobileLayout();

  function navigate(cabin: CabinId, source?: HTMLElement) {
    const origin = !mobile && source && cabin !== activeCabin ? cabinOrigin(source) : undefined;
    transitionCabin(origin, 'navigate', () => {
      if (window.scrollY) window.scrollTo({ top: 0, behavior: 'instant' });
      setSelectedCabin(null);
      setActiveCabin(cabin);
    });
  }

  // Existing v1 drawers & modals
  const [selectedCabin, setSelectedCabin] = useState<{
    packId: string;
    cardId?: string;
    origin?: CabinOrigin;
  } | null>(null);

  function openCabin(packId: string, cardId?: string, source?: HTMLElement) {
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
  const [packManagerOpen, setPackManagerOpen] = useState(false);
  const [hobbyModalOpen, setHobbyModalOpen] = useState(false);

  // v2 Onboarding Tour, Chat Drawer, Doc Reader & Cross-Cabin handoffs
  const [tourOpen, setTourOpen] = useState(() => window.location.hash === '#tour');
  const [chatOpen, setChatOpen] = useState(() => window.location.hash === '#jarvis');
  const [preferredChatAdapter, setPreferredChatAdapter] = useState<CliAdapterId | null>(null);
  const [attachedSnippets, setAttachedSnippets] = useState<AttachedKbSnippet[]>([]);
  const [activeKbDocId, setActiveKbDocId] = useState<string | null>(null);
  const [initialWizardConnectorId, setInitialWizardConnectorId] = useState<string | null>(null);
  const [externalKbQuery, setExternalKbQuery] = useState<string | null>(null);

  // Live v2 summary badges (reacts automatically to SSE events)
  const [kbDocCount, setKbDocCount] = useState<number | undefined>(undefined);
  const [connectorsConfiguredCount, setConnectorsConfiguredCount] = useState<number | undefined>(
    undefined
  );
  const [localV2Revision, setLocalV2Revision] = useState(0);
  // Fetch compact KB & Connector counts for navigation
  const refreshV2Badges = useCallback(async () => {
    const [kbRes, connRes] = await Promise.allSettled([
      fetchKbStats(),
      fetchConnectors()
    ]);
    if (kbRes.status === 'fulfilled') {
      setKbDocCount(kbRes.value.totalDocuments);
    }
    if (connRes.status === 'fulfilled') {
      setConnectorsConfiguredCount(connRes.value.healthSummary.configuredCount);
    }
  }, []);

  useEffect(() => {
    if (!snapshot) return;
    let cancelled = false;
    Promise.allSettled([fetchKbStats(), fetchConnectors()]).then(([kbRes, connRes]) => {
      if (cancelled) return;
      if (kbRes.status === 'fulfilled') {
        setKbDocCount(kbRes.value.totalDocuments);
      }
      if (connRes.status === 'fulfilled') {
        setConnectorsConfiguredCount(connRes.value.healthSummary.configuredCount);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [snapshot, v2Events.kb, v2Events.connectors, localV2Revision]);

  // The tour and chat are opt-in, including when opened by a direct link.
  useEffect(() => {
    const openFromLink = () => {
      setChatOpen(window.location.hash === '#jarvis');
      setTourOpen(window.location.hash === '#tour');
    };
    window.addEventListener('hashchange', openFromLink);
    return () => window.removeEventListener('hashchange', openFromLink);
  }, []);

  useEffect(() => {
    const hash = window.location.hash;
    if ((!chatOpen && hash === '#jarvis') || (!tourOpen && hash === '#tour')) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
  }, [chatOpen, tourOpen]);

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
    void refreshV2Badges();
    void refresh();
  }, [refresh, refreshV2Badges]);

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

  return (
    <ThemeProvider
      theme={snapshot.themes.find(t => t.manifest.id === STUDIO_THEME_ID)}
      colorMode="light"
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
          enabledPackIds={snapshot.layout.enabledPacks}
          activeCabin={activeCabin}
          kbDocCount={kbDocCount}
          connectorsConfiguredCount={connectorsConfiguredCount}
          mobile={mobile}
          onChangeCabin={navigate}
          onSelectPack={openCabin}
          onOpenHobbyStudio={() => setHobbyModalOpen(true)}
          onOpenFirstRunTour={() => setTourOpen(true)}
          onOpenJarvisChat={() => setChatOpen(true)}
          onOpenLanQr={() => setLanModalOpen(true)}
          onOpenPackManager={() => setPackManagerOpen(true)}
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
                onUpdateLayout={updateLayout}
                onOpenPackManager={() => setPackManagerOpen(true)}
                onOpenHobbyStudio={() => setHobbyModalOpen(true)}
              />
            </>
          )}

          {/* Cabin 2: Connectors Hub */}
          {activeCabin === 'connectors' && (
            <ConnectorsHub
              sseTick={effectiveConnectorTick}
              initialWizardConnectorId={initialWizardConnectorId}
              onClearInitialWizard={() => setInitialWizardConnectorId(null)}
              onDataMutated={handleV2DataMutated}
              onGoToKnowledge={(q) => {
                if (q) setExternalKbQuery(q);
                navigate('knowledge');
              }}
            />
          )}

          {/* Cabin 3: Knowledge Explorer */}
          {activeCabin === 'knowledge' && (
            <KnowledgeExplorer
              sseTick={effectiveKbTick}
              externalQuery={externalKbQuery}
              onConsumeExternalQuery={() => setExternalKbQuery(null)}
              onOpenDoc={(docId) => setActiveKbDocId(docId)}
              onAskInChat={handleAttachSnippetAndOpenChat}
              onGoToConnectors={() => navigate('connectors')}
              onDataMutated={handleV2DataMutated}
            />
          )}

          {/* Cabin 4: Autopilot & MCP Hub */}
          {activeCabin === 'autopilot' && (
            <AutopilotMcpHub
              sseTick={effectiveSchedulerTick}
              onOpenChatWithAdapter={(adapterId) => {
                setPreferredChatAdapter(adapterId);
                setChatOpen(true);
              }}
              onWorkbenchMutated={handleV2DataMutated}
            />
          )}

          <footer className="studio-footer">
            <span>C-Zero LifeOS</span>
            <button type="button" onClick={() => setTourOpen(true)}>新手引导</button>
          </footer>
        </div>

        {tourOpen && (
          <FirstRunTourModal
            mobile={mobile}
            activeCabin={activeCabin}
            kbDocCount={kbDocCount ?? 0}
            onClose={() => setTourOpen(false)}
            onSeededDemo={handleV2DataMutated}
            onOpenConnectorWizard={(connectorId) => {
              setInitialWizardConnectorId(connectorId);
              navigate('connectors');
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
          onClose={() => setChatOpen(false)}
          attachedSnippets={attachedSnippets}
          onRemoveSnippet={handleRemoveSnippet}
          onClearSnippets={handleClearSnippets}
          onOpenKbDoc={(docId) => setActiveKbDocId(docId)}
          onGoToMcpHub={() => navigate('autopilot')}
          preferredAdapterId={preferredChatAdapter}
          onWorkbenchMutated={handleV2DataMutated}
        />

        {/* Shared KB Document Detail Reader Slide-Over */}
        <KbDocReaderDrawer
          docId={activeKbDocId}
          onClose={() => setActiveKbDocId(null)}
          onAskInChat={handleAttachSnippetAndOpenChat}
        />

        {/* Existing v1 Modals & Drawers (100% preserved) */}
        <HobbyOnboardingModal
          open={hobbyModalOpen}
          isFirstVisit={false}
          profile={snapshot.profile}
          enabledPacks={snapshot.layout.enabledPacks}
          allPacks={snapshot.packs}
          onClose={() => setHobbyModalOpen(false)}
          onCreateCustomPack={createCustomPack}
          onApplyLayout={updateLayout}
        />

        <DeepCabinDrawer
          pack={selectedPack}
          allPacks={snapshot.packs}
          initialCardId={selectedCabin?.cardId}
          origin={selectedCabin?.origin}
          onClose={() => setSelectedCabin(null)}
          onSwitchPack={packId => setSelectedCabin({ packId, origin: selectedCabin?.origin })}
          onToggleItem={(packId, cardId, itemId, nextChecked) =>
            toggleChecklistItem(packId, cardId, itemId, nextChecked)
          }
        />

        <LanQrModal
          open={lanModalOpen}
          onClose={() => setLanModalOpen(false)}
          fetchLanInfo={fetchLanInfo}
        />

        <PackManagerDrawer
          open={packManagerOpen}
          layout={snapshot.layout}
          packs={snapshot.packs}
          onClose={() => setPackManagerOpen(false)}
          onUpdateLayout={updateLayout}
        />
      </div>
    </ThemeProvider>
  );
};
