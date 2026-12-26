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

const SPRING = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 34,
  mass: 0.9,
};

export function IslandApp() {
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

  useInteractiveRects(shellRef, [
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

  useEffect(() => {
    if (!expanded || activeTab !== 'notes') {
      setFocusable(false);
    }
  }, [expanded, activeTab, setFocusable]);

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
                <AnimatePresence mode="wait">
                  <motion.div
                    key={activeTab}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.14 }}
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
                        onNotesChange={(updater) => setNotes(updater)}
                        onFocusChange={setFocusable}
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
                </AnimatePresence>
              </div>
            </>
          )}
        </motion.div>
      </div>
    </MotionConfig>
  );
}
