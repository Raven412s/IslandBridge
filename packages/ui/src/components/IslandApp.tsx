import type { ConflictPolicy, DeviceEdge, PairedDevice } from '@islandbridge/shared';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useInteractiveRects } from '../hooks/useInteractiveRects';
import { useIslandBridge } from '../hooks/useIslandBridge';
import '../styles/island.css';
import { copyToClipboard } from '../utils/format';
import { CompactPill } from './CompactPill';
import { DevicesSettingsTab } from './DevicesSettingsTab';
import { DropsTab } from './DropsTab';
import { EdgeGlow } from './EdgeGlow';
import {
  IconCheck,
  IconChevronUp,
  IconClose,
  IconCopy,
  IconDevices,
  IconDrag,
  IconDrop,
  IconMusic,
  IconNote,
  IconRefresh,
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
    lastPairedEvent,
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
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrPairedDevice, setQrPairedDevice] = useState<PairedDevice | null>(null);
  const [copiedQrPin, setCopiedQrPin] = useState(false);
  const [copiedQrFp, setCopiedQrFp] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const idlePollRef = useRef<number | null>(null);
  const qrCloseTimerRef = useRef<number | null>(null);
  const lastSeenPairSeqRef = useRef<number>(0);
  const lastActivityRef = useRef<number>(Date.now());
  const headerDragRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
  } | null>(null);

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
  const connectedDevice =
    devices.length > 0
      ? [...devices].sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''))[0]!
      : null;

  const notesHasAlert = Boolean(
    notesConfig &&
      (notesConfig.conflictCount > 0 ||
        (notesConfig.externalDir && !notesConfig.externalAvailable)),
  );

  const syncInteractiveRects = useInteractiveRects(shellRef, [
    expanded,
    activeTab,
    qrModalOpen,
    Boolean(qrPairedDevice),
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
    if (!expanded || incomingOffer || qrModalOpen || idleCollapseMs <= 0) {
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
  }, [clearIdleTimer, expanded, incomingOffer, qrModalOpen, idleCollapseMs]);

  useEffect(() => {
    resetIdleTimer();
    return clearIdleTimer;
  }, [resetIdleTimer, clearIdleTimer, activeTab, qrModalOpen]);

  const clearQrCloseTimer = useCallback(() => {
    if (qrCloseTimerRef.current !== null) {
      window.clearTimeout(qrCloseTimerRef.current);
      qrCloseTimerRef.current = null;
    }
  }, []);

  const closeQrModal = useCallback(() => {
    clearQrCloseTimer();
    setQrModalOpen(false);
    setQrPairedDevice(null);
  }, [clearQrCloseTimer]);

  const openQrModal = useCallback(() => {
    clearQrCloseTimer();
    lastSeenPairSeqRef.current = lastPairedEvent?.seq ?? 0;
    setQrPairedDevice(null);
    setQrModalOpen(true);
    void refreshPairingAndDiagnostics();
  }, [clearQrCloseTimer, lastPairedEvent?.seq, refreshPairingAndDiagnostics]);

  useEffect(() => {
    if (!qrModalOpen || !lastPairedEvent) return;
    if (lastPairedEvent.seq <= lastSeenPairSeqRef.current) return;
    lastSeenPairSeqRef.current = lastPairedEvent.seq;
    setQrPairedDevice(lastPairedEvent.device);
    clearQrCloseTimer();
    qrCloseTimerRef.current = window.setTimeout(() => {
      qrCloseTimerRef.current = null;
      setQrModalOpen(false);
      setQrPairedDevice(null);
    }, 1200);
  }, [clearQrCloseTimer, lastPairedEvent, qrModalOpen]);

  useEffect(() => {
    if (!qrModalOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeQrModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeQrModal, qrModalOpen]);

  useEffect(() => {
    return clearQrCloseTimer;
  }, [clearQrCloseTimer]);

  const handleMoveBy = useCallback(
    (dx: number, dy: number) => {
      void bridge?.moveWindowBy(dx, dy);
    },
    [bridge],
  );

  const handleResetPosition = useCallback(() => {
    void bridge?.resetWindowPosition();
  }, [bridge]);

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || !bridge) return;
    const target = e.target as HTMLElement;
    if (target.closest('button')) return;
    headerDragRef.current = {
      pointerId: e.pointerId,
      lastX: e.screenX,
      lastY: e.screenY,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture error in synthetic events.
    }
  };

  const handleHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const state = headerDragRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    const dx = e.screenX - state.lastX;
    const dy = e.screenY - state.lastY;
    state.lastX = e.screenX;
    state.lastY = e.screenY;
    if (dx !== 0 || dy !== 0) {
      handleMoveBy(dx, dy);
    }
  };

  const handleHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    const state = headerDragRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    headerDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore release error.
    }
  };

  const handleCopyQrField = (text: string, which: 'pin' | 'fp'): void => {
    void copyToClipboard(text).then((ok) => {
      if (!ok) return;
      if (which === 'pin') {
        setCopiedQrPin(true);
        window.setTimeout(() => setCopiedQrPin(false), 1500);
      } else {
        setCopiedQrFp(true);
        window.setTimeout(() => setCopiedQrFp(false), 1500);
      }
    });
  };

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

  const shellClass = qrModalOpen
    ? 'ib-shell ib-shell--qr'
    : expanded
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
          <AnimatePresence>
            {glowTransfer && (
              <EdgeGlow
                key={`glow-${glowTransfer.id}-${glowTransfer.edge}`}
                edge={glowTransfer.edge}
              />
            )}
          </AnimatePresence>

          {qrModalOpen ? (
            <div
              className="ib-qr-dialog"
              role="dialog"
              aria-modal="true"
              aria-label="Pair device QR code"
            >
              <div className="ib-qr-dialog__head">
                <div className="ib-row" style={{ gap: 7 }}>
                  <span className={`ib-dot ${qrPairedDevice ? 'ib-dot--success' : ''}`} />
                  <strong style={{ fontSize: 13.5 }}>
                    {qrPairedDevice
                      ? `Paired with ${qrPairedDevice.name}`
                      : 'Scan to pair device'}
                  </strong>
                </div>
                <button
                  type="button"
                  className="ib-icon-btn"
                  aria-label="Close QR popup"
                  onClick={closeQrModal}
                >
                  <IconClose size={15} />
                </button>
              </div>

              {qrPairedDevice ? (
                <div className="ib-qr-dialog__paired">
                  <div className="ib-qr-dialog__check">
                    <IconCheck size={32} />
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 650 }}>
                    {qrPairedDevice.name} connected
                  </div>
                  <span className="ib-muted">Closing popup…</span>
                </div>
              ) : (
                <>
                  <div className="ib-qr-dialog__frame">
                    {pairing?.qrDataUrl ? (
                      <img
                        className="ib-qr-dialog__img"
                        src={pairing.qrDataUrl}
                        alt="Large pairing QR code"
                      />
                    ) : (
                      <span className="ib-muted">QR unavailable</span>
                    )}
                  </div>

                  <div className="ib-qr-dialog__meta">
                    <div className="ib-row ib-row--between" style={{ gap: 8 }}>
                      <div>
                        <div className="ib-subtle">
                          {pairing?.hostCandidates.length
                            ? `${pairing.hostCandidates.join(', ')}:${pairing.port}`
                            : 'Waiting for network…'}
                        </div>
                        <div className="ib-pin" style={{ fontSize: 22 }}>
                          {pairing?.pairingPin ?? '------'}
                        </div>
                      </div>
                      <div className="ib-row" style={{ gap: 6 }}>
                        {pairing?.pairingPin && (
                          <button
                            type="button"
                            className="ib-btn ib-btn--sm"
                            onClick={() => handleCopyQrField(pairing.pairingPin, 'pin')}
                          >
                            {copiedQrPin ? <IconCheck size={11} /> : <IconCopy size={11} />}
                            {copiedQrPin ? 'Copied' : 'PIN'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="ib-btn ib-btn--sm"
                          onClick={() => void handleRotatePin()}
                        >
                          <IconRefresh size={11} />
                          Rotate
                        </button>
                      </div>
                    </div>

                    {pairing?.certFingerprintSha256 && (
                      <div className="ib-code-box">
                        <code title={pairing.certFingerprintSha256}>
                          SHA-256: {pairing.certFingerprintSha256}
                        </code>
                        <button
                          type="button"
                          className="ib-btn ib-btn--sm"
                          onClick={() => handleCopyQrField(pairing.certFingerprintSha256, 'fp')}
                        >
                          {copiedQrFp ? <IconCheck size={11} /> : <IconCopy size={11} />}
                          {copiedQrFp ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                    )}

                    <span className="ib-subtle" style={{ textAlign: 'center' }}>
                      Stays open until a device scans and pairs (or press Esc).
                    </span>
                  </div>
                </>
              )}
            </div>
          ) : !expanded ? (
            <>
              <CompactPill
                media={media}
                activeOffer={incomingOffer}
                activeTransfer={activeTransfer}
                connectedDevice={connectedDevice}
                expanded={expanded}
                onToggleExpand={() => {
                  setExpanded(true);
                  if (incomingOffer) setActiveTab('drops');
                }}
                onMediaCommand={(cmd) => {
                  void bridge?.mediaCommand(cmd);
                }}
                onOpenDrops={() => handleOpenTab('drops')}
                onMoveBy={handleMoveBy}
                onResetPosition={handleResetPosition}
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
              <div
                className="ib-header ib-header--draggable"
                title="Drag to move • Double-click to reset position"
                onPointerDown={handleHeaderPointerDown}
                onPointerMove={handleHeaderPointerMove}
                onPointerUp={handleHeaderPointerUp}
                onPointerCancel={handleHeaderPointerUp}
                onDoubleClick={(e) => {
                  if ((e.target as HTMLElement).closest('button')) return;
                  handleResetPosition();
                }}
              >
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

                <div className="ib-row" style={{ gap: 2 }}>
                  <span className="ib-header-grip" aria-hidden="true">
                    <IconDrag size={13} />
                  </span>
                  <button
                    type="button"
                    className="ib-icon-btn"
                    aria-label="Collapse island"
                    onClick={() => setExpanded(false)}
                  >
                    <IconChevronUp size={15} />
                  </button>
                </div>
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
                      onOpenQrModal={openQrModal}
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
