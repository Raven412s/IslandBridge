import type {
  MediaCommand,
  MediaState,
  PairedDevice,
  TransferRecord,
} from '@islandbridge/shared';
import { useEffect, useRef, useState } from 'react';
import { edgeArrow, formatBytes } from '../utils/format';
import {
  IconChevronDown,
  IconChevronUp,
  IconDevices,
  IconDrop,
  IconMusic,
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
}

export function CompactPill({
  media,
  activeOffer,
  activeTransfer,
  connectedDevice = null,
  expanded,
  onToggleExpand,
  onMediaCommand,
  onOpenDrops,
}: CompactPillProps) {
  const [manualMode, setManualMode] = useState<PillMode | null>(null);
  const uploadItem = activeOffer ?? activeTransfer;
  const uploadId = uploadItem?.id ?? null;
  const prevUploadIdRef = useRef<string | null>(uploadId);

  // Any newly arriving upload/offer always preempts manual selection (highest priority).
  useEffect(() => {
    if (uploadId && uploadId !== prevUploadIdRef.current) {
      setManualMode(null);
    }
    prevUploadIdRef.current = uploadId;
  }, [uploadId]);

  const hasUpload = Boolean(uploadItem);
  const hasMedia = Boolean(media.playing && media.title);
  const hasDevice = Boolean(connectedDevice);

  const availableModes: PillMode[] = [];
  if (hasUpload) availableModes.push('upload');
  if (hasMedia) availableModes.push('media');
  if (hasDevice) availableModes.push('device');

  // Strict default priority: Uploads > Media > Connected Device.
  const effectiveMode: PillMode | 'idle' =
    manualMode && availableModes.includes(manualMode)
      ? manualMode
      : availableModes[0] ?? 'idle';

  const pct =
    activeTransfer && activeTransfer.totalBytes > 0
      ? Math.min(100, Math.round((activeTransfer.bytesReceived / activeTransfer.totalBytes) * 100))
      : 0;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onToggleExpand();
    }
  };

  return (
    <div
      data-testid="compact-pill"
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      aria-label="IslandBridge"
      className="ib-pill"
      onClick={onToggleExpand}
      onKeyDown={handleKeyDown}
    >
      <div className="ib-pill__left">
        {effectiveMode === 'upload' && activeOffer ? (
          <>
            <span className="ib-dot ib-dot--warning" />
            <IconDrop size={14} />
            <span className="ib-pill__title">
              {edgeArrow(activeOffer.edge)} {activeOffer.deviceName}
            </span>
            <span className="ib-pill__badge">{formatBytes(activeOffer.totalBytes)}</span>
          </>
        ) : effectiveMode === 'upload' && activeTransfer ? (
          <>
            <span className="ib-dot" />
            <IconDrop size={14} />
            <span className="ib-pill__title">{activeTransfer.deviceName}</span>
            <div className="ib-mini-progress" aria-label="Transfer progress">
              <div style={{ width: `${pct}%` }} />
            </div>
            <span className="ib-pill__badge">{pct}%</span>
          </>
        ) : effectiveMode === 'media' ? (
          <>
            <div className="ib-eq" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            {media.thumbnailDataUrl && (
              <img className="ib-pill__art" src={media.thumbnailDataUrl} alt="" />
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
        {availableModes.length > 1 && (
          <div
            className="ib-pill__switcher"
            role="group"
            aria-label="Switch island view"
            onClick={(e) => e.stopPropagation()}
          >
            {hasUpload && (
              <button
                type="button"
                className="ib-pill__switch-btn"
                data-active={effectiveMode === 'upload'}
                aria-label="Show upload"
                title="Upload"
                onClick={() => setManualMode('upload')}
              >
                <IconDrop size={11} />
              </button>
            )}
            {hasMedia && (
              <button
                type="button"
                className="ib-pill__switch-btn"
                data-active={effectiveMode === 'media'}
                aria-label="Show playing media"
                title="Media"
                onClick={() => setManualMode('media')}
              >
                <IconMusic size={11} />
              </button>
            )}
            {hasDevice && (
              <button
                type="button"
                className="ib-pill__switch-btn"
                data-active={effectiveMode === 'device'}
                aria-label="Show connected device"
                title="Device"
                onClick={() => setManualMode('device')}
              >
                <IconDevices size={11} />
              </button>
            )}
          </div>
        )}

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

        {effectiveMode === 'media' && hasMedia && (
          <div className="ib-pill__quick">
            <button
              type="button"
              className="ib-icon-btn"
              aria-label="Previous track"
              onClick={(e) => {
                e.stopPropagation();
                onMediaCommand('prev');
              }}
            >
              <IconPrev size={12} />
            </button>
            <button
              type="button"
              className="ib-icon-btn"
              aria-label={media.playing ? 'Pause' : 'Play'}
              onClick={(e) => {
                e.stopPropagation();
                onMediaCommand('toggle');
              }}
            >
              {media.playing ? <IconPause size={12} /> : <IconPlay size={12} />}
            </button>
            <button
              type="button"
              className="ib-icon-btn"
              aria-label="Next track"
              onClick={(e) => {
                e.stopPropagation();
                onMediaCommand('next');
              }}
            >
              <IconNext size={12} />
            </button>
          </div>
        )}

        <span className="ib-subtle" style={{ display: 'inline-flex', alignItems: 'center' }}>
          {expanded ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
        </span>
      </div>
    </div>
  );
}
