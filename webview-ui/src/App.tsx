import { useCallback, useEffect, useRef, useState } from 'react';

import { toMajorMinor } from './changelogData.js';
import { BottomToolbar } from './components/BottomToolbar.js';
import { ChangelogModal } from './components/ChangelogModal.js';
import { DebugView } from './components/DebugView.js';
import { EditActionBar } from './components/EditActionBar.js';
import { MigrationNotice } from './components/MigrationNotice.js';
import { SettingsModal } from './components/SettingsModal.js';
import { Tooltip } from './components/Tooltip.js';
import { Modal } from './components/ui/Modal.js';
import { VersionIndicator } from './components/VersionIndicator.js';
import { ZoomControls } from './components/ZoomControls.js';
import { useEditorActions } from './hooks/useEditorActions.js';
import { useEditorKeyboard } from './hooks/useEditorKeyboard.js';
import { useExtensionMessages } from './hooks/useExtensionMessages.js';
import { AgentDeskFocus } from './mobile/AgentDeskFocus.js';
import { MobileAgentDock, MobileOfficeHeader, MobileRawActivity } from './mobile/MobileOfficeUI.js';
import type { LiveOracleAgent } from './mobile/useLiveOracleAgents.js';
import { useLiveOracleAgents } from './mobile/useLiveOracleAgents.js';
import { useMobileLayout } from './mobile/useMobileLayout.js';
import { fitVisibleOffice } from './mobile/viewport.js';
import { OfficeCanvas } from './office/components/OfficeCanvas.js';
import { ToolOverlay } from './office/components/ToolOverlay.js';
import { EditorState } from './office/editor/editorState.js';
import { EditorToolbar } from './office/editor/EditorToolbar.js';
import { OfficeState } from './office/engine/officeState.js';
import { isRotatable } from './office/layout/furnitureCatalog.js';
import { getPetCount } from './office/sprites/petSpriteData.js';
import { EditTool } from './office/types.js';
import { isBrowserRuntime, isE2E } from './runtime.js';
import { installTestHooks } from './testHooks.js';
import { transport } from './transport/index.js';

// Game state lives outside React — updated imperatively by message handlers
const officeStateRef = { current: null as OfficeState | null };
const editorState = new EditorState();

// Test-only observability hooks (message/sound logs, addAgent wrapper, selectAgent).
// Installed only under the e2e harness so they never patch prototypes or grow
// unbounded logs in a real user's session.
if (isE2E) installTestHooks(officeStateRef);

function getOfficeState(): OfficeState {
  if (!officeStateRef.current) {
    officeStateRef.current = new OfficeState();
  }
  return officeStateRef.current;
}

function App() {
  // Browser runtime (dev or static dist): dispatch mock messages after the
  // useExtensionMessages listener has been registered.
  useEffect(() => {
    // browserMock is for Vite dev mode only (UI prototyping without a server).
    // In standalone server mode, the server sends all state over WebSocket.
    // In VS Code mode, the extension sends all state via postMessage.
    if (isBrowserRuntime && import.meta.env.DEV) {
      void import('./browserMock.js').then(({ dispatchMockMessages }) => dispatchMockMessages());
    }
  }, []);

  const editor = useEditorActions(getOfficeState, editorState);
  // These are stable callbacks/refs from useEditorActions. Avoid depending on
  // its newly constructed return object each render.
  const editorZoomChange = editor.handleZoomChange;
  const editorPanRef = editor.panRef;
  const isMobile = useMobileLayout();
  const liveOracle = useLiveOracleAgents(isBrowserRuntime);
  const [autoFitEnabled, setAutoFitEnabled] = useState(true);
  const fitCameraRef = useRef({ zoom: 1, panX: 0, panY: 0 });
  const [mobileSelectedId, setMobileSelectedId] = useState<number | null>(null);
  const [deskFocusId, setDeskFocusId] = useState<number | null>(null);
  const [mobileEventsOpen, setMobileEventsOpen] = useState(false);

  const isEditDirty = useCallback(
    () => editor.isEditMode && editor.isDirty,
    [editor.isEditMode, editor.isDirty],
  );

  const {
    agents,
    selectedAgent,
    agentTools,
    agentStatuses,
    subagentTools,
    subagentCharacters,
    layoutReady,
    layoutWasReset,
    loadedAssets,
    workspaceFolders,
    externalAssetDirectories,
    lastSeenVersion,
    extensionVersion,
    watchAllSessions,
    setWatchAllSessions,
    alwaysShowLabels,
    hooksEnabled,
    setHooksEnabled,
    hooksInfoShown,
  } = useExtensionMessages(getOfficeState, editor.setLastSavedLayout, isEditDirty);

  // Show migration notice once layout reset is detected
  const [migrationNoticeDismissed, setMigrationNoticeDismissed] = useState(false);
  const showMigrationNotice = layoutWasReset && !migrationNoticeDismissed;

  const [isChangelogOpen, setIsChangelogOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isHooksInfoOpen, setIsHooksInfoOpen] = useState(false);
  const [hooksTooltipDismissed, setHooksTooltipDismissed] = useState(false);
  const [isDebugMode, setIsDebugMode] = useState(false);
  const [alwaysShowOverlay, setAlwaysShowOverlay] = useState(false);

  const currentMajorMinor = toMajorMinor(extensionVersion);

  const handleWhatsNewDismiss = useCallback(() => {
    transport.send({ type: 'setLastSeenVersion', version: currentMajorMinor });
  }, [currentMajorMinor]);

  const handleOpenChangelog = useCallback(() => {
    setIsChangelogOpen(true);
    transport.send({ type: 'setLastSeenVersion', version: currentMajorMinor });
  }, [currentMajorMinor]);

  // Sync alwaysShowOverlay from persisted settings
  useEffect(() => {
    setAlwaysShowOverlay(alwaysShowLabels);
  }, [alwaysShowLabels]);

  const handleToggleDebugMode = useCallback(() => setIsDebugMode((prev) => !prev), []);
  const handleToggleAlwaysShowOverlay = useCallback(() => {
    setAlwaysShowOverlay((prev) => {
      const newVal = !prev;
      transport.send({ type: 'setAlwaysShowLabels', enabled: newVal });
      return newVal;
    });
  }, []);

  const handleSelectAgent = useCallback((id: number) => {
    transport.send({ type: 'focusAgent', id });
  }, []);

  const containerRef = useRef<HTMLDivElement>(null);

  // Canvas drawing is measured in DEVICE pixels. A density-based desktop zoom
  // crops most of the office on iPhone: calculate a true scene fit instead.
  // ResizeObserver makes it responsive to Safari browser chrome, rotation,
  // and changes in the available area above the mobile agent dock.
  useEffect(() => {
    if (!isMobile || !layoutReady) return;
    const viewport = containerRef.current;
    if (!viewport) return;
    let delayedFit: ReturnType<typeof setTimeout> | null = null;
    const fit = () => {
      const rect = viewport.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return;
      const layout = getOfficeState().getLayout();
      const next = fitVisibleOffice(rect.width, rect.height, window.devicePixelRatio || 1, layout);
      fitCameraRef.current = next;
      if (autoFitEnabled) {
        editorZoomChange(next.zoom);
        editorPanRef.current = { x: next.panX, y: next.panY };
        getOfficeState().cameraFollowId = null;
      }
    };
    const schedule = () => {
      // WebKit can throttle/suspend requestAnimationFrame even while this view
      // is onscreen. Compute the layout immediately, then once more after
      // Safari's address-bar/rotation resize settles.
      fit();
      if (delayedFit !== null) window.clearTimeout(delayedFit);
      delayedFit = window.setTimeout(fit, 90);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(viewport);
    schedule();
    window.addEventListener('orientationchange', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      observer.disconnect();
      if (delayedFit !== null) window.clearTimeout(delayedFit);
      window.removeEventListener('orientationchange', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, [isMobile, layoutReady, autoFitEnabled, editorZoomChange, editorPanRef]);

  const handleMobileZoom = useCallback(
    (value: number) => {
      setAutoFitEnabled(false);
      editorZoomChange(value);
      getOfficeState().cameraFollowId = null;
    },
    [editorZoomChange],
  );

  const handleFitOffice = useCallback(() => {
    setDeskFocusId(null);
    getOfficeState().cameraFollowId = null;
    editorPanRef.current = { x: fitCameraRef.current.panX, y: fitCameraRef.current.panY };
    editorZoomChange(fitCameraRef.current.zoom);
    setAutoFitEnabled(true);
  }, [editorZoomChange, editorPanRef]);

  const handleMobileAgentSelect = useCallback((id: number) => {
    setMobileSelectedId(id);
    const state = getOfficeState();
    state.selectedAgentId = id;
    state.cameraFollowId = null;
    // Tap an agent card to enter their desk close-up. The office continues
    // animating underneath and the dock remains available to switch agents.
    setDeskFocusId(id);
  }, []);

  const [editorTickForKeyboard, setEditorTickForKeyboard] = useState(0);
  useEditorKeyboard(
    editor.isEditMode,
    editorState,
    editor.handleDeleteSelected,
    editor.handleRotateSelected,
    editor.handleToggleState,
    editor.handleUndo,
    editor.handleRedo,
    useCallback(() => setEditorTickForKeyboard((n) => n + 1), []),
    editor.handleToggleEditMode,
  );

  const handleCloseAgent = useCallback((id: number) => {
    transport.send({ type: 'closeAgent', id });
  }, []);

  const handleClick = useCallback(
    (agentId: number) => {
      const os = getOfficeState();
      const meta = os.subagentMeta.get(agentId);
      const focusId = meta ? meta.parentAgentId : agentId;
      if (liveOracle.connected && liveOracle.agents.some((agent) => agent.id === focusId)) {
        setMobileSelectedId(focusId);
        setDeskFocusId(focusId);
        os.cameraFollowId = null;
      } else {
        // Preserve the normal VS Code/Codex plugin focus behavior.
        transport.send({ type: 'focusAgent', id: focusId });
      }
    },
    [liveOracle.connected, liveOracle.agents],
  );

  const officeState = getOfficeState();

  // OfficeAdmin/CAO is authoritative on Oracle. Other standalone Pixel Agents
  // deployments can still use their upstream WebSocket agent list as fallback.
  const mobileAgents: LiveOracleAgent[] =
    liveOracle.agents.length > 0
      ? liveOracle.agents
      : agents.map((id) => ({
          id,
          key: `upstream:${id}`,
          name: officeState.characters.get(id)?.folderName || `Agent ${id}`,
          status: agentStatuses[id] === 'waiting' ? 'waiting' : 'unknown',
          caoStatus: 'unknown',
          provider: 'Agent',
          kind: 'session',
          hasFullTranscript: false,
        }));
  const workingMobileAgents = mobileAgents.filter((agent) => agent.status === 'active').length;
  const inspectedAgent =
    mobileAgents.find((agent) => agent.id === mobileSelectedId) || mobileAgents[0];
  const focusedAgent =
    deskFocusId === null ? null : mobileAgents.find((agent) => agent.id === deskFocusId) || null;
  const focusedCharacter = focusedAgent ? officeState.characters.get(focusedAgent.id) : null;
  const closeDeskFocus = () => {
    setDeskFocusId(null);
    officeState.selectedAgentId = null;
    officeState.cameraFollowId = null;
  };

  // Force dependency on editorTickForKeyboard to propagate keyboard-triggered re-renders
  void editorTickForKeyboard;

  // Show "Press R to rotate" hint when a rotatable item is selected or being placed
  const showRotateHint =
    editor.isEditMode &&
    (() => {
      if (editorState.selectedFurnitureUid) {
        const item = officeState
          .getLayout()
          .furniture.find((f) => f.uid === editorState.selectedFurnitureUid);
        if (item && isRotatable(item.type)) return true;
      }
      if (
        editorState.activeTool === EditTool.FURNITURE_PLACE &&
        isRotatable(editorState.selectedFurnitureType)
      ) {
        return true;
      }
      return false;
    })();

  if (!layoutReady) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-bg text-text" role="status">
        Loading Pixel Agents office…
      </div>
    );
  }

  return (
    <div
      className={isMobile ? 'mobile-office-shell' : 'w-full h-full relative overflow-hidden'}
      data-testid="agent-office-shell"
    >
      {isMobile && (
        <MobileOfficeHeader
          working={workingMobileAgents}
          connected={liveOracle.connected}
          zoom={editor.zoom}
          onFit={handleFitOffice}
          onZoomIn={() => handleMobileZoom(editor.zoom + 1)}
          onZoomOut={() => handleMobileZoom(editor.zoom - 1)}
          onSettings={() => setIsSettingsOpen((value) => !value)}
        />
      )}
      <div
        ref={containerRef}
        className={isMobile ? 'mobile-office-stage' : 'absolute inset-0 overflow-hidden'}
        data-testid="office-viewport"
      >
        <OfficeCanvas
          officeState={officeState}
          onClick={isMobile ? handleMobileAgentSelect : handleClick}
          isEditMode={editor.isEditMode}
          editorState={editorState}
          onEditorTileAction={editor.handleEditorTileAction}
          onEditorEraseAction={editor.handleEditorEraseAction}
          onEditorSelectionChange={editor.handleEditorSelectionChange}
          onDeleteSelected={editor.handleDeleteSelected}
          onRotateSelected={editor.handleRotateSelected}
          onDragMove={editor.handleDragMove}
          editorTick={editor.editorTick}
          zoom={editor.zoom}
          onZoomChange={editor.handleZoomChange}
          panRef={editor.panRef}
        />

        {!isDebugMode ? (
          <>
            {!isMobile && (
              <ZoomControls zoom={editor.zoom} onZoomChange={editor.handleZoomChange} />
            )}

            {/* Vignette overlay */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{ background: 'var(--vignette)' }}
            />

            {editor.isEditMode && editor.isDirty && (
              <EditActionBar editor={editor} editorState={editorState} />
            )}

            {showRotateHint && (
              <div
                className="absolute left-1/2 -translate-x-1/2 z-11 bg-accent-bright text-white text-sm py-3 px-8 rounded-none border-2 border-accent shadow-pixel pointer-events-none whitespace-nowrap"
                style={{ top: editor.isDirty ? 64 : 8 }}
              >
                Rotate (R)
              </div>
            )}

            {editor.isEditMode &&
              (() => {
                const selUid = editorState.selectedFurnitureUid;
                const selColor = selUid
                  ? (officeState.getLayout().furniture.find((f) => f.uid === selUid)?.color ?? null)
                  : null;
                return (
                  <EditorToolbar
                    activeTool={editorState.activeTool}
                    selectedTileType={editorState.selectedTileType}
                    selectedFurnitureType={editorState.selectedFurnitureType}
                    selectedFurnitureUid={selUid}
                    selectedFurnitureColor={selColor}
                    floorColor={editorState.floorColor}
                    wallColor={editorState.wallColor}
                    selectedWallSet={editorState.selectedWallSet}
                    onToolChange={editor.handleToolChange}
                    onTileTypeChange={editor.handleTileTypeChange}
                    onFloorColorChange={editor.handleFloorColorChange}
                    onWallColorChange={editor.handleWallColorChange}
                    onWallSetChange={editor.handleWallSetChange}
                    onSelectedFurnitureColorChange={editor.handleSelectedFurnitureColorChange}
                    onFurnitureTypeChange={editor.handleFurnitureTypeChange}
                    loadedAssets={loadedAssets}
                    activePetTypes={officeState.getActivePetTypes()}
                    petCount={getPetCount()}
                    onPetToggle={editor.handlePetToggle}
                  />
                );
              })()}

            <ToolOverlay
              officeState={officeState}
              agents={agents}
              agentTools={agentTools}
              subagentCharacters={subagentCharacters}
              containerRef={containerRef}
              zoom={editor.zoom}
              panRef={editor.panRef}
              onCloseAgent={handleCloseAgent}
              alwaysShowOverlay={!isMobile && alwaysShowOverlay}
            />
          </>
        ) : (
          <DebugView
            agents={agents}
            selectedAgent={selectedAgent}
            agentTools={agentTools}
            agentStatuses={agentStatuses}
            subagentTools={subagentTools}
            officeState={officeState}
            onSelectAgent={handleSelectAgent}
          />
        )}

        {focusedAgent && (
          <AgentDeskFocus
            key={focusedAgent.key}
            mobile={isMobile}
            agent={focusedAgent}
            palette={focusedCharacter?.palette ?? 0}
            hueShift={focusedCharacter?.hueShift ?? 0}
            onClose={closeDeskFocus}
            onRaw={() => {
              setMobileSelectedId(focusedAgent.id);
              setMobileEventsOpen(true);
            }}
          />
        )}
      </div>
      {isMobile && (
        <MobileAgentDock
          agents={mobileAgents}
          connected={liveOracle.connected}
          selectedAgentId={mobileSelectedId}
          onSelect={handleMobileAgentSelect}
          onEvents={() => {
            if (inspectedAgent) {
              handleMobileAgentSelect(inspectedAgent.id);
              setMobileEventsOpen(true);
            }
          }}
        />
      )}

      {/* Hooks first-run tooltip */}
      {!hooksInfoShown && !hooksTooltipDismissed && (
        <Tooltip
          title="Instant Detection Active"
          position="top-right"
          onDismiss={() => {
            setHooksTooltipDismissed(true);
            transport.send({ type: 'setHooksInfoShown' });
          }}
        >
          <span className="text-sm text-text leading-none">
            Your agents now respond in real-time.{' '}
            <span
              className="text-accent cursor-pointer underline"
              onClick={() => {
                setIsHooksInfoOpen(true);
                setHooksTooltipDismissed(true);
                transport.send({ type: 'setHooksInfoShown' });
              }}
            >
              View more
            </span>
          </span>
        </Tooltip>
      )}

      {/* Hooks info modal */}
      <Modal
        isOpen={isHooksInfoOpen}
        onClose={() => setIsHooksInfoOpen(false)}
        title="Instant Detection is ON"
        zIndex={52}
      >
        <div className="text-base text-text px-10" style={{ lineHeight: 1.4 }}>
          <p className="mb-8">Your Pixel Agents office now reacts in real-time:</p>
          <ul className="mb-8 pl-18 list-disc m-0">
            <li className="text-sm mb-2">Permission prompts appear instantly</li>
            <li className="text-sm mb-2">Turn completions detected the moment they happen</li>
            <li className="text-sm mb-2">Sound notifications play immediately</li>
          </ul>
          <p className="mb-12 text-text-muted">
            This works through Claude Code Hooks, small event listeners that notify Pixel Agents
            whenever something happens in your Claude sessions.
          </p>
          <div className="text-center">
            <button
              onClick={() => setIsHooksInfoOpen(false)}
              className="py-4 px-20 text-lg bg-accent text-white border-2 border-accent rounded-none cursor-pointer shadow-pixel"
            >
              Got it
            </button>
          </div>
          <p className="mt-8 text-xs text-text-muted text-center">
            To disable, go to Settings {'>'} Instant Detection
          </p>
        </div>
      </Modal>

      {!isMobile && (
        <BottomToolbar
          isEditMode={editor.isEditMode}
          onOpenClaude={editor.handleOpenClaude}
          onToggleEditMode={editor.handleToggleEditMode}
          isSettingsOpen={isSettingsOpen}
          onToggleSettings={() => setIsSettingsOpen((v) => !v)}
          workspaceFolders={workspaceFolders}
        />
      )}

      {!isMobile && (
        <VersionIndicator
          currentVersion={extensionVersion}
          lastSeenVersion={lastSeenVersion}
          onDismiss={handleWhatsNewDismiss}
          onOpenChangelog={handleOpenChangelog}
        />
      )}

      <ChangelogModal
        isOpen={isChangelogOpen}
        onClose={() => setIsChangelogOpen(false)}
        currentVersion={extensionVersion}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        isDebugMode={isDebugMode}
        onToggleDebugMode={handleToggleDebugMode}
        alwaysShowOverlay={alwaysShowOverlay}
        onToggleAlwaysShowOverlay={handleToggleAlwaysShowOverlay}
        externalAssetDirectories={externalAssetDirectories}
        watchAllSessions={watchAllSessions}
        onToggleWatchAllSessions={() => {
          const newVal = !watchAllSessions;
          setWatchAllSessions(newVal);
          transport.send({ type: 'setWatchAllSessions', enabled: newVal });
        }}
        hooksEnabled={hooksEnabled}
        readOnly={isMobile && isBrowserRuntime}
        onToggleHooksEnabled={() => {
          const newVal = !hooksEnabled;
          setHooksEnabled(newVal);
          transport.send({ type: 'setHooksEnabled', enabled: newVal });
        }}
      />

      {showMigrationNotice && (
        <MigrationNotice onDismiss={() => setMigrationNoticeDismissed(true)} />
      )}
      {mobileEventsOpen && inspectedAgent && (
        <MobileRawActivity
          key={inspectedAgent.id}
          agent={inspectedAgent}
          onClose={() => setMobileEventsOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
