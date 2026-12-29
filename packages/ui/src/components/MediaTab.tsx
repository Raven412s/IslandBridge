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
      <div className="ib-media-empty">
        <div className="ib-media-empty__rings" aria-hidden="true">
          <span />
          <span />
          <div className="ib-media-empty__icon">
            <IconMusic size={22} />
          </div>
        </div>
        <strong style={{ color: 'var(--ib-text)', fontSize: 14 }}>Nothing playing</strong>
        <span className="ib-muted" style={{ maxWidth: 320 }}>
          Play anything in Spotify, Opera, Chrome, Edge, or VLC to control it right from the island.
        </span>
      </div>
    );
  }

  const maxMs = Math.max(media.durationMs, 1);
  const clampedPos = Math.min(livePosMs, maxMs);
  const pct = media.durationMs > 0 ? Math.min(100, Math.max(0, (clampedPos / maxMs) * 100)) : 0;

  return (
    <div className="ib-media-card">
      {media.thumbnailDataUrl ? (
        <div
          className="ib-media-card__backdrop"
          aria-hidden="true"
          style={{ backgroundImage: `url("${media.thumbnailDataUrl}")` }}
        />
      ) : (
        <div className="ib-media-card__backdrop ib-media-card__backdrop--fallback" aria-hidden="true" />
      )}
      <div className="ib-media-card__scrim" aria-hidden="true" />

      <div className="ib-media-card__content">
        <div className="ib-media-card__top">
          <span className="ib-media-source">
            <span className={`ib-dot ${media.playing ? 'ib-dot--success' : 'ib-dot--muted'}`} style={{ width: 6, height: 6 }} />
            <span>{media.sourceApp || 'Media'}</span>
          </span>

          <span className="ib-media-status">
            {media.playing && (
              <span className="ib-eq" aria-hidden="true" style={{ height: 10 }}>
                <span />
                <span />
                <span />
              </span>
            )}
            <span>{media.playing ? 'Now playing' : 'Paused'}</span>
          </span>
        </div>

        <div className="ib-media-card__hero">
          <div className="ib-media-art">
            {media.thumbnailDataUrl ? (
              <img src={media.thumbnailDataUrl} alt={media.album || media.title} />
            ) : (
              <IconMusic size={34} />
            )}
          </div>

          <div className="ib-media-meta">
            <h2 className="ib-media-meta__title" title={media.title}>
              {media.title}
            </h2>
            <p className="ib-media-meta__artist" title={media.artist}>
              {[media.artist, media.album].filter(Boolean).join(' · ') || 'Unknown artist'}
            </p>

            <div className="ib-media-progress">
              <input
                type="range"
                className="ib-media-seek"
                aria-label="Seek position"
                min={0}
                max={maxMs}
                value={clampedPos}
                disabled={!media.canSeek}
                style={{
                  background: `linear-gradient(90deg, #38bdf8 0%, #818cf8 ${pct}%, rgba(255,255,255,0.16) ${pct}%)`,
                }}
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
          </div>
        </div>

        <div className="ib-media-transport">
          <button
            type="button"
            className="ib-media-ctrl"
            aria-label="Previous track"
            onClick={() => void onCommand('prev')}
          >
            <IconPrev size={16} />
          </button>
          <button
            type="button"
            className="ib-media-play"
            aria-label={media.playing ? 'Pause' : 'Play'}
            onClick={() => void onCommand('toggle')}
          >
            {media.playing ? <IconPause size={18} /> : <IconPlay size={18} />}
          </button>
          <button
            type="button"
            className="ib-media-ctrl"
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
