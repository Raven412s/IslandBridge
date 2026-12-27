import type {
  MediaCommand,
  MediaState,
  PairedDevice,
  TransferRecord,
} from '@islandbridge/shared';
import { useEffect, useRef, useState } from 'react';
import { edgeArrow, formatBytes } from '../utils/format';
import {
  IconDevices,
  IconDrop,
  IconNext,
  IconPause,
  IconPlay,
  IconPrev,
} from './Icons';

export type PillMode = 'upload' | 'media' | 'device';

export interface CompactPillProps {
  media: MediaState;
  activeOffer: TransferRecord | null;
  activeTransfer: TransferRecord | null;
  connectedDevice?: PairedDevice | null;
  expanded: boolean;
  onToggleExpand: () => void;
  onMediaCommand: (cmd: MediaCommand) => void;
  onOpenDrops: () => void;
  onMoveBy?: (deltaX: number, deltaY: number) => void;
  onResetPosition?: () => void;
}

const DRAG_THRESHOLD_PX = 5;

export function CompactPill({
  media,
  activeOffer,
  activeTransfer,
  connectedDevice = null,
  expanded,
  onToggleExpand,
  onMediaCommand,
  onOpenDrops,
  onMoveBy,
  onResetPosition,
}: CompactPillProps) {
  const [manualSelection, setManualSelection] = useState<{
    mode: PillMode;
    forUploadId: string | null;
  } | null>(null);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);

  const pillRef = useRef<HTMLDivElement | null>(null);
  const uploadItem = activeOffer ?? activeTransfer;
  const uploadId = uploadItem?.id ?? null;

  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const hasUpload = Boolean(uploadItem);
  const hasMedia = Boolean(media.playing && media.title);
  const hasDevice = Boolean(connectedDevice);

  const availableModes: PillMode[] = [];
  if (hasUpload) availableModes.push('upload');
  if (hasMedia) availableModes.push('media');
  if (hasDevice) availableModes.push('device');

  // Strict default priority: Uploads > Media > Connected Device.
  // Any newly arriving uploadId automatically preempts manual selection on frame 1
  // with zero post-paint useEffect race.
  const activeManualMode =
    manualSelection &&
    availableModes.includes(manualSelection.mode) &&
    (uploadId === null || manualSelection.forUploadId === uploadId)
      ? manualSelection.mode
      : null;

  const effectiveMode: PillMode | 'idle' = activeManualMode ?? availableModes[0] ?? 'idle';

  const cycleMode = (direction: 1 | -1): void => {
    if (availableModes.length <= 1) return;
    const currentIdx = Math.max(0, availableModes.indexOf(effectiveMode as PillMode));
    const nextIdx = (currentIdx + direction + availableModes.length) % availableModes.length;
    setManualSelection({ mode: availableModes[nextIdx]!, forUploadId: uploadId });
  };

  // Keep latest cycleMode/modes accessible to the non-passive wheel listener so
  // preventDefault() works cleanly in Chromium/Electron without passive warnings.
  const wheelStateRef = useRef({ count: availableModes.length, cycle: cycleMode });
  wheelStateRef.current = { count: availableModes.length, cycle: cycleMode };

  useEffect(() => {
    const el = pillRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent): void => {
      if (wheelStateRef.current.count <= 1) return;
      if (Math.abs(e.deltaY) < 4) return;
      e.preventDefault();
      e.stopPropagation();
      wheelStateRef.current.cycle(e.deltaY > 0 ? 1 : -1);
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || !onMoveBy) return;
    const target = e.target as HTMLElement;
    if (target.closest('button')) return;
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.screenX,
      startY: e.screenY,
      lastX: e.screenX,
      lastY: e.screenY,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== e.pointerId || !onMoveBy) return;
    const totalDx = e.screenX - state.startX;
    const totalDy = e.screenY - state.startY;
    if (!state.moved && Math.hypot(totalDx, totalDy) >= DRAG_THRESHOLD_PX) {
      state.moved = true;
      setDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure in synthetic/jsdom events.
      }
    }
    if (state.moved) {
      const stepX = e.screenX - state.lastX;
      const stepY = e.screenY - state.lastY;
      state.lastX = e.screenX;
      state.lastY = e.screenY;
      if (stepX !== 0 || stepY !== 0) {
        onMoveBy(stepX, stepY);
      }
    }
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>): void => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    if (state.moved) {
      suppressClickRef.current = true;
      setDragging(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release failure.
      }
    }
    dragStateRef.current = null;
  };

  const handleClick = (): void => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onToggleExpand();
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (!onResetPosition) return;
    const target = e.target as HTMLElement;
    if (target.closest('button')) return;
    e.stopPropagation();
    suppressClickRef.current = true;
    onResetPosition();
  };

  const pct =
    activeTransfer && activeTransfer.totalBytes > 0
      ? Math.min(100, Math.round((activeTransfer.bytesReceived / activeTransfer.totalBytes) * 100))
      : 0;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onToggleExpand();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      if (availableModes.length > 1) {
        e.preventDefault();
        cycleMode(1);
      }
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      if (availableModes.length > 1) {
        e.preventDefault();
        cycleMode(-1);
      }
    }
  };

  return (
    <div
      ref={pillRef}
      data-testid="compact-pill"
      data-mode={effectiveMode}
      data-idle={effectiveMode === 'idle'}
      data-hovered={hovered}
      data-dragging={dragging}
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      aria-label="IslandBridge"
      className="ib-pill"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        dragStateRef.current = null;
        setDragging(false);
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
    >
      <div key={effectiveMode} className="ib-pill__left ib-pill__fade">
        {effectiveMode === 'upload' && activeOffer ? (
          <>
            <span className="ib-dot ib-dot--warning" />
            <IconDrop size={13} />
            <span className="ib-pill__title">
              {edgeArrow(activeOffer.edge)} {activeOffer.deviceName}
            </span>
            <span className="ib-pill__badge">{formatBytes(activeOffer.totalBytes)}</span>
          </>
        ) : effectiveMode === 'upload' && activeTransfer ? (
          <>
            <span className="ib-dot" />
            <span className="ib-pill__title">{activeTransfer.deviceName}</span>
            <div className="ib-mini-progress" aria-label="Transfer progress">
              <div style={{ width: `${pct}%` }} />
            </div>
            <span className="ib-pill__badge">{pct}%</span>
          </>
        ) : effectiveMode === 'media' ? (
          <>
            {media.thumbnailDataUrl ? (
              <img className="ib-pill__art" src={media.thumbnailDataUrl} alt="" />
            ) : (
              <span className="ib-dot ib-dot--success" />
            )}
            <span className="ib-pill__title">{media.title}</span>
          </>
        ) : effectiveMode === 'device' && connectedDevice ? (
          <>
            <span className="ib-dot ib-dot--success" />
            <IconDevices size={13} />
            <span className="ib-pill__title">{connectedDevice.name}</span>
          </>
        ) : (
          <>
            <span className={`ib-dot ${media.title ? 'ib-dot--muted' : ''}`} />
            <span className="ib-pill__brand">IslandBridge</span>
          </>
        )}
      </div>

      <div className="ib-pill__right">
        {effectiveMode === 'upload' && activeOffer && (
          <button
            type="button"
            className="ib-btn ib-btn--sm ib-btn--primary"
            onClick={(e) => {
              e.stopPropagation();
              onOpenDrops();
            }}
          >
            Review
          </button>
        )}

        {effectiveMode === 'media' && hasMedia && !hovered && (
          <div className="ib-eq" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        )}

        {effectiveMode === 'media' && hasMedia && hovered && (
          <div className="ib-pill__quick">
            <button
              type="button"
              className="ib-icon-btn ib-icon-btn--pill"
              aria-label="Previous track"
              onClick={(e) => {
                e.stopPropagation();
                onMediaCommand('prev');
              }}
            >
              <IconPrev size={11} />
            </button>
            <button
              type="button"
              className="ib-icon-btn ib-icon-btn--pill"
              aria-label={media.playing ? 'Pause' : 'Play'}
              onClick={(e) => {
                e.stopPropagation();
                onMediaCommand('toggle');
              }}
            >
              {media.playing ? <IconPause size={11} /> : <IconPlay size={11} />}
            </button>
            <button
              type="button"
              className="ib-icon-btn ib-icon-btn--pill"
              aria-label="Next track"
              onClick={(e) => {
                e.stopPropagation();
                onMediaCommand('next');
              }}
            >
              <IconNext size={11} />
            </button>
          </div>
        )}

        {availableModes.length > 1 && (
          <div className="ib-pill__dots" aria-hidden="true">
            {availableModes.map((mode) => (
              <span
                key={mode}
                className="ib-pill__mode-dot"
                data-active={effectiveMode === mode}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
