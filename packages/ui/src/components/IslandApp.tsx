import type { ConflictPolicy, DeviceEdge } from '@islandbridge/shared';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useInteractiveRects } from '../hooks/useInteractiveRects';
import { useIslandBridge } from '../hooks/useIslandBridge';
import '../styles/island.css';
import { CompactPill } from './CompactPill';
import { DevicesSettingsTab } from './DevicesSettingsTab';
import { DropsTab } from './DropsTab';
import { EdgeGlow } from './EdgeGlow';
import {
  IconChevronUp,
  IconDevices,
  IconDrop,
  IconMusic,
  IconNote,
} from './Icons';
import { MediaTab } from './MediaTab';
import { NotesTab } from './NotesTab';
import { TransferOfferCard } from './TransferOfferCard';

type IslandTab = 'drops' | 'media' | 'notes' | 'settings';

export const IDLE_COLLAPSE_MS = 20_000;

export interface IslandAppProps {
  idleCollapseMs?: number;
}

const SPRING = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 34,
  mass: 0.9,
};

export function IslandApp({ idleCollapseMs = IDLE_COLLAPSE_MS }: IslandAppProps = {}) {
  const {
    bridge,
    transfers,
    devices,
    media,
    notes,
    notesConfig,
    pairing,
    diagnostics,
    favorites,
    fullscreenHide,
    setTransfers,
    setDevices,
    setNotes,
    setNotesConfig,
    setFavorites,
    setPairing,
    refreshPairingAndDiagnostics,
    toggleFullscreenHide,
  } = useIslandBridge();

  const [expanded, setExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<IslandTab>('drops');
  const shellRef = useRef<HTMLDivElement | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const idlePollRef = useRef<number | null>(null);
  const lastActivityRef = useRef<number>(Date.now());

  const incomingOffer = transfers.find((t) => t.status === 'WAITING_DEST') ?? null;
  const activeTransfer =
    transfers.find(
      (t) => t.status === 'TRANSFERRING' || t.status === 'ACCEPTED' || t.status === 'VERIFYING',
    ) ?? null;
  const pendingCount = transfers.filter(
    (t) =>
      t.status === 'WAITING_DEST' ||
      t.status === 'ACCEPTED' ||
      t.status === 'TRANSFERRING' ||
      t.status === 'VERIFYING',
  ).length;

  const glowTransfer = incomingOffer ?? activeTransfer;
  const glowPct =
    !incomingOffer && activeTransfer && activeTransfer.totalBytes > 0
      ? (activeTransfer.bytesReceived / activeTransfer.totalBytes) * 100
      : undefined;

  const notesHasAlert = Boolean(
    notesConfig &&
      (notesConfig.conflictCount > 0 ||
        (notesConfig.externalDir && !notesConfig.externalAvailable)),
  );

  const syncInteractiveRects = useInteractiveRects(shellRef, [
    expanded,
    activeTab,
    Boolean(incomingOffer),
    Boolean(activeTransfer),
    media.playing,
    media.title,
    transfers.length,
  ]);

  const setFocusable = useCallback(
    (focusable: boolean) => {
      void bridge?.setFocusable(focusable);
    },
    [bridge],
  );

  // Keep the window focusable whenever expanded or showing an incoming offer
  // so tab clicks, chevron collapse, Notes title rename, and typing all work on
  // the first click without fighting Win32 WS_EX_NOACTIVATE.
  useEffect(() => {
    setFocusable(expanded || Boolean(incomingOffer));
  }, [expanded, incomingOffer, setFocusable]);

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (idlePollRef.current !== null) {
      window.clearInterval(idlePollRef.current);
      idlePollRef.current = null;
    }
  }, []);

  const resetIdleTimer = useCallback(() => {
    lastActivityRef.current = Date.now();
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (!expanded || incomingOffer || idleCollapseMs <= 0) {
      if (idlePollRef.current !== null) {
        window.clearInterval(idlePollRef.current);
        idlePollRef.current = null;
      }
      return;
    }
    idleTimerRef.current = window.setTimeout(() => {
      clearIdleTimer();
      setExpanded(false);
    }, idleCollapseMs);
    if (idlePollRef.current === null) {
      idlePollRef.current = window.setInterval(() => {
        if (Date.now() - lastActivityRef.current >= idleCollapseMs) {
          clearIdleTimer();
          setExpanded(false);
        }
      }, 1000);
    }
  }, [clearIdleTimer, expanded, incomingOffer, idleCollapseMs]);

  useEffect(() => {
    resetIdleTimer();
    return clearIdleTimer;
  }, [resetIdleTimer, clearIdleTimer, activeTab]);

  const handleOpenTab = (tab: IslandTab): void => {
    setActiveTab(tab);
    setExpanded(true);
    if (tab === 'settings') {
      void refreshPairingAndDiagnostics();
    }
  };

  const handleAccept = async (
    transferId: string,
    destDir: string,
    policy: ConflictPolicy,
  ): Promise<void> => {
    if (!bridge) return;
    const updated = await bridge.acceptTransfer(transferId, destDir, policy);
    setTransfers((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
  };

  const handleCancel = async (transferId: string): Promise<void> => {
    if (!bridge) return;
    await bridge.cancelTransfer(transferId);
    setTransfers((prev) =>
      prev.map((t) => (t.id === transferId ? { ...t, status: 'CANCELLED' } : t)),
    );
  };

  const handlePause = async (transferId: string): Promise<void> => {
    if (!bridge) return;
    await bridge.pauseTransfer(transferId);
    setTransfers((prev) =>
      prev.map((t) => (t.id === transferId ? { ...t, status: 'PAUSED' } : t)),
    );
  };

  const handleResume = async (transferId: string): Promise<void> => {
    if (!bridge) return;
    const updated = await bridge.resumeTransfer(transferId);
    setTransfers((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
  };

  const handleDismiss = async (transferId: string): Promise<void> => {
    if (!bridge) return;
    await bridge.dismissTransfer(transferId);
    setTransfers((prev) => prev.filter((t) => t.id !== transferId));
  };

  const handleUpdateEdge = async (deviceId: string, edge: DeviceEdge): Promise<void> => {
    if (!bridge) return;
    const updated = await bridge.updateDeviceEdge(deviceId, edge);
    setDevices((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
  };

  const handleUnpair = async (deviceId: string): Promise<void> => {
    if (!bridge) return;
    await bridge.unpairDevice(deviceId);
    setDevices((prev) => prev.filter((d) => d.id !== deviceId));
  };

  const handleRotatePin = async (): Promise<void> => {
    if (!bridge) return;
    const pin = await bridge.rotatePairingPin();
    setPairing((prev) => (prev ? { ...prev, pairingPin: pin } : prev));
    void refreshPairingAndDiagnostics();
  };

  const handleAddFavorite = async (): Promise<void> => {
    if (!bridge) return;
    const picked = await bridge.pickDestinationFolder();
    if (!picked || favorites.includes(picked)) return;
    const updated = await bridge.setFavoriteFolders([...favorites, picked]);
    setFavorites(updated);
  };

  const handleRemoveFavorite = async (dir: string): Promise<void> => {
    if (!bridge) return;
    const updated = await bridge.setFavoriteFolders(favorites.filter((f) => f !== dir));
    setFavorites(updated);
  };

  const handleChooseExternalNotes = async (): Promise<void> => {
    if (!bridge) return;
    const cfg = await bridge.chooseExternalNotesFolder();
    if (cfg) setNotesConfig(cfg);
  };

  const shellClass = expanded
    ? 'ib-shell ib-shell--expanded'
    : incomingOffer
      ? 'ib-shell ib-shell--offer'
      : 'ib-shell ib-shell--compact';

  if (!bridge) {
    return (
      <div className="ib-stage">
        <div
          className="ib-shell ib-shell--offer"
          style={{ padding: '18px 20px', gap: 8, textAlign: 'center' }}
        >
          <strong style={{ fontSize: 14 }}>Open the floating IslandBridge desktop window</strong>
          <span className="ib-muted">
            This browser address (<code>localhost:5173</code>) is only Electron&rsquo;s internal UI
            dev server. Regular browser tabs cannot access your laptop&rsquo;s Notes, media
            controls, or LAN transfer server.
          </span>
        </div>
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="ib-stage">
        <AnimatePresence>
          {glowTransfer && (
            <EdgeGlow
              key={`glow-${glowTransfer.id}-${glowTransfer.edge}`}
              edge={glowTransfer.edge}
              deviceName={glowTransfer.deviceName}
              progressPct={glowPct}
            />
          )}
        </AnimatePresence>

        <motion.div
          ref={shellRef}
          layout
          transition={SPRING}
          className={shellClass}
          onLayoutAnimationComplete={syncInteractiveRects}
          onPointerMove={resetIdleTimer}
          onPointerDown={resetIdleTimer}
          onClick={resetIdleTimer}
          onWheel={resetIdleTimer}
          onKeyDown={resetIdleTimer}
          onInput={resetIdleTimer}
          onFocusCapture={resetIdleTimer}
        >
          {!expanded ? (
            <>
              <CompactPill
                media={media}
                activeOffer={incomingOffer}
                activeTransfer={activeTransfer}
                expanded={expanded}
                onToggleExpand={() => {
                  setExpanded(true);
                  if (incomingOffer) setActiveTab('drops');
                }}
                onMediaCommand={(cmd) => {
                  void bridge?.mediaCommand(cmd);
                }}
                onOpenDrops={() => handleOpenTab('drops')}
              />

              <AnimatePresence>
                {incomingOffer && (
                  <motion.div
                    key={`offer-${incomingOffer.id}`}
                    className="ib-offer-wrap"
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.2 }}
                  >
                    <TransferOfferCard
                      transfer={incomingOffer}
                      favorites={favorites}
                      onPickFolder={() =>
                        bridge ? bridge.pickDestinationFolder() : Promise.resolve(null)
                      }
                      onGetFreeSpace={(dir) =>
                        bridge ? bridge.getDriveFreeSpace(dir) : Promise.resolve(0)
                      }
                      onAccept={handleAccept}
                      onCancel={handleCancel}
                    />
                  </motion.div>
                )}
              </AnimatePresence>
            </>
          ) : (
            <>
              <div className="ib-header">
                <div className="ib-tablist" role="tablist" aria-label="IslandBridge sections">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'drops'}
                    className="ib-tab"
                    onClick={() => handleOpenTab('drops')}
                  >
                    <IconDrop size={13} />
                    <span>Drops</span>
                    {pendingCount > 0 && <span className="ib-tab__count">{pendingCount}</span>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'media'}
                    className="ib-tab"
                    onClick={() => handleOpenTab('media')}
                  >
                    <IconMusic size={13} />
                    <span>Media</span>
                    {media.playing && (
                      <span className="ib-dot ib-dot--success" style={{ width: 6, height: 6 }} />
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'notes'}
                    className="ib-tab"
                    onClick={() => handleOpenTab('notes')}
                  >
                    <IconNote size={13} />
                    <span>Notes</span>
                    {notesHasAlert && (
                      <span className="ib-dot ib-dot--warning" style={{ width: 6, height: 6 }} />
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'settings'}
                    className="ib-tab"
                    onClick={() => handleOpenTab('settings')}
                  >
                    <IconDevices size={13} />
                    <span>Devices</span>
                  </button>
                </div>

                <button
                  type="button"
                  className="ib-icon-btn"
                  aria-label="Collapse island"
                  onClick={() => setExpanded(false)}
                >
                  <IconChevronUp size={15} />
                </button>
              </div>

              <div className="ib-body">
                <motion.div
                  key={activeTab}
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.12 }}
                >
                  {activeTab === 'drops' && (
                    <DropsTab
                      transfers={transfers}
                      favorites={favorites}
                      onPickFolder={() =>
                        bridge ? bridge.pickDestinationFolder() : Promise.resolve(null)
                      }
                      onGetFreeSpace={(dir) =>
                        bridge ? bridge.getDriveFreeSpace(dir) : Promise.resolve(0)
                      }
                      onAccept={handleAccept}
                      onCancel={handleCancel}
                      onPause={handlePause}
                      onResume={handleResume}
                      onOpenExplorer={(targetPath) =>
                        bridge ? bridge.openInExplorer(targetPath) : Promise.resolve()
                      }
                      onStartDragOut={(filePath) =>
                        bridge
                          ? bridge.startDragOut(filePath)
                          : Promise.resolve({ ok: false, error: 'Bridge unavailable' })
                      }
                      onDismiss={handleDismiss}
                    />
                  )}

                  {activeTab === 'media' && (
                    <MediaTab
                      media={media}
                      onCommand={(cmd, posMs) =>
                        bridge ? bridge.mediaCommand(cmd, posMs) : Promise.resolve()
                      }
                    />
                  )}

                  {activeTab === 'notes' && (
                    <NotesTab
                      bridge={bridge}
                      notes={notes}
                      notesConfig={notesConfig}
                      onNotesChange={setNotes}
                      onFocusChange={(focused) => {
                        if (focused) {
                          setFocusable(true);
                          resetIdleTimer();
                        }
                      }}
                    />
                  )}

                  {activeTab === 'settings' && (
                    <DevicesSettingsTab
                      pairing={pairing}
                      devices={devices}
                      diagnostics={diagnostics}
                      favorites={favorites}
                      notesConfig={notesConfig}
                      fullscreenHide={fullscreenHide}
                      onRotatePin={handleRotatePin}
                      onUpdateEdge={handleUpdateEdge}
                      onUnpair={handleUnpair}
                      onAddFavorite={handleAddFavorite}
                      onRemoveFavorite={handleRemoveFavorite}
                      onChooseExternalNotes={handleChooseExternalNotes}
                      onOpenNotesFolder={() =>
                        bridge ? bridge.openNotesFolder() : Promise.resolve()
                      }
                      onToggleFullscreenHide={toggleFullscreenHide}
                    />
                  )}
                </motion.div>
              </div>
            </>
          )}
        </motion.div>
      </div>
    </MotionConfig>
  );
}
