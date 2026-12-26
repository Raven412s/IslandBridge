import type { MediaCommand, MediaState, TransferRecord } from '@islandbridge/shared';
import { formatBytes } from '../utils/format';
import {
  IconChevronDown,
  IconChevronUp,
  IconDrop,
  IconNext,
  IconPause,
  IconPlay,
  IconPrev,
} from './Icons';

export interface CompactPillProps {
  media: MediaState;
  activeOffer: TransferRecord | null;
  activeTransfer: TransferRecord | null;
  expanded: boolean;
  onToggleExpand: () => void;
  onMediaCommand: (cmd: MediaCommand) => void;
  onOpenDrops: () => void;
}

export function CompactPill({
  media,
  activeOffer,
  activeTransfer,
  expanded,
  onToggleExpand,
  onMediaCommand,
  onOpenDrops,
}: CompactPillProps) {
  const pct =
    activeTransfer && activeTransfer.totalBytes > 0
      ? Math.min(100, Math.round((activeTransfer.bytesReceived / activeTransfer.totalBytes) * 100))
      : 0;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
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
        {activeOffer ? (
          <>
            <span className="ib-dot ib-dot--warning" />
            <IconDrop size={14} />
            <span className="ib-pill__title">{activeOffer.deviceName}</span>
            <span className="ib-pill__badge">{formatBytes(activeOffer.totalBytes)}</span>
          </>
        ) : activeTransfer ? (
          <>
            <span className="ib-dot" />
            <IconDrop size={14} />
            <div className="ib-mini-progress" aria-label="Transfer progress">
              <div style={{ width: `${pct}%` }} />
            </div>
            <span className="ib-pill__badge">{pct}%</span>
          </>
        ) : media.playing && media.title ? (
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
        ) : (
          <>
            <span className={`ib-dot ${media.title ? 'ib-dot--muted' : ''}`} />
            <span className="ib-pill__brand">IslandBridge</span>
          </>
        )}
      </div>

      <div className="ib-pill__right">
        {activeOffer && (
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

        {!activeOffer && media.playing && media.title && (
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
