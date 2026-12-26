import type { MediaCommand, MediaState } from '@islandbridge/shared';
import { useEffect, useState } from 'react';
import { formatDuration } from '../utils/format';
import { IconMusic, IconNext, IconPause, IconPlay, IconPrev } from './Icons';

export interface MediaTabProps {
  media: MediaState;
  onCommand: (cmd: MediaCommand, positionMs?: number) => Promise<void>;
}

export function MediaTab({ media, onCommand }: MediaTabProps) {
  const [livePosMs, setLivePosMs] = useState(media.positionMs);

  useEffect(() => {
    setLivePosMs(media.positionMs);
    if (!media.playing) return;
    const baseTime = Date.now();
    const basePos = media.positionMs;
    const timer = window.setInterval(() => {
      const elapsed = Date.now() - baseTime;
      const next = Math.min(media.durationMs || Number.MAX_SAFE_INTEGER, basePos + elapsed);
      setLivePosMs(next);
    }, 500);
    return () => window.clearInterval(timer);
  }, [media.playing, media.positionMs, media.durationMs, media.updatedAt]);

  if (!media.title) {
    return (
      <div className="ib-empty">
        <IconMusic size={26} style={{ opacity: 0.55 }} />
        <strong style={{ color: 'var(--ib-text)' }}>Nothing playing</strong>
        <span>Start playback in Spotify, Opera, Chrome, Edge, or VLC to control it from here.</span>
      </div>
    );
  }

  const maxMs = Math.max(media.durationMs, 1);
  const clampedPos = Math.min(livePosMs, maxMs);

  return (
    <div className="ib-media">
      <div className="ib-media__art">
        {media.thumbnailDataUrl ? (
          <img
            src={media.thumbnailDataUrl}
            alt={media.album || media.title}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <IconMusic size={34} />
        )}
      </div>

      <div style={{ minWidth: 0 }}>
        <div className="ib-row ib-row--between" style={{ marginBottom: 4 }}>
          {media.sourceApp && <span className="ib-chip">{media.sourceApp}</span>}
          {media.playing && <span className="ib-subtle">Playing</span>}
        </div>
        <h2 className="ib-media__title" title={media.title}>
          {media.title}
        </h2>
        <p className="ib-media__artist" title={media.artist}>
          {[media.artist, media.album].filter(Boolean).join(' · ') || 'Unknown artist'}
        </p>

        <div className="ib-stack" style={{ gap: 4, marginTop: 12 }}>
          <input
            type="range"
            className="ib-range"
            aria-label="Seek position"
            min={0}
            max={maxMs}
            value={clampedPos}
            disabled={!media.canSeek}
            onChange={(e) => {
              const targetMs = Number(e.target.value);
              setLivePosMs(targetMs);
              void onCommand('seek', targetMs);
            }}
          />
          <div className="ib-row ib-row--between">
            <span className="ib-subtle ib-mono">{formatDuration(clampedPos)}</span>
            <span className="ib-subtle ib-mono">{formatDuration(media.durationMs)}</span>
          </div>
        </div>

        <div className="ib-media__controls">
          <button
            type="button"
            className="ib-icon-btn"
            aria-label="Previous track"
            onClick={() => void onCommand('prev')}
          >
            <IconPrev size={16} />
          </button>
          <button
            type="button"
            className="ib-media__play"
            aria-label={media.playing ? 'Pause' : 'Play'}
            onClick={() => void onCommand('toggle')}
          >
            {media.playing ? <IconPause size={16} /> : <IconPlay size={16} />}
          </button>
          <button
            type="button"
            className="ib-icon-btn"
            aria-label="Next track"
            onClick={() => void onCommand('next')}
          >
            <IconNext size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}
