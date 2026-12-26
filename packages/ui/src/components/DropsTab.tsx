import type { ConflictPolicy, TransferRecord } from '@islandbridge/shared';
import { useState } from 'react';
import { edgeArrow, fileNameFromPath, formatBytes } from '../utils/format';
import {
  IconCheck,
  IconClose,
  IconDrag,
  IconDrop,
  IconFolder,
  IconPause,
  IconPlay,
  IconRefresh,
  IconWarning,
} from './Icons';
import { TransferOfferCard } from './TransferOfferCard';

export interface DropsTabProps {
  transfers: TransferRecord[];
  favorites: string[];
  onPickFolder: () => Promise<string | null>;
  onGetFreeSpace: (dir: string) => Promise<number>;
  onAccept: (transferId: string, destDir: string, policy: ConflictPolicy) => Promise<void>;
  onCancel: (transferId: string) => Promise<void>;
  onPause: (transferId: string) => Promise<void>;
  onResume: (transferId: string) => Promise<void>;
  onOpenExplorer: (targetPath: string) => Promise<void>;
  onStartDragOut: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
  onDismiss: (transferId: string) => Promise<void>;
}

const ACTIVE_STATUSES = new Set(['ACCEPTED', 'TRANSFERRING', 'PAUSED', 'VERIFYING']);

export function DropsTab({
  transfers,
  favorites,
  onPickFolder,
  onGetFreeSpace,
  onAccept,
  onCancel,
  onPause,
  onResume,
  onOpenExplorer,
  onStartDragOut,
  onDismiss,
}: DropsTabProps) {
  const [dragError, setDragError] = useState<string | null>(null);

  const waiting = transfers.filter((t) => t.status === 'WAITING_DEST');
  const active = transfers.filter((t) => ACTIVE_STATUSES.has(t.status));
  const finished = transfers.filter(
    (t) => t.status === 'COMPLETED' || t.status === 'FAILED' || t.status === 'CANCELLED',
  );

  const handleDragStart = (e: React.DragEvent<HTMLElement>, filePath: string): void => {
    e.preventDefault();
    setDragError(null);
    void onStartDragOut(filePath).then((res) => {
      if (!res.ok) setDragError(res.error ?? 'Drag-out failed.');
    });
  };

  if (transfers.length === 0) {
    return (
      <div className="ib-empty">
        <IconDrop size={24} style={{ opacity: 0.55 }} />
        <strong style={{ color: 'var(--ib-text)' }}>No transfers yet</strong>
        <span>Send files from your paired device or open the /send page from Devices.</span>
      </div>
    );
  }

  return (
    <div className="ib-stack">
      {dragError && (
        <div className="ib-card ib-card--warning ib-row" style={{ padding: '6px 9px', fontSize: 11.5 }}>
          <IconWarning size={13} />
          <span>{dragError}</span>
        </div>
      )}

      {waiting.map((offer) => (
        <TransferOfferCard
          key={offer.id}
          transfer={offer}
          favorites={favorites}
          onPickFolder={onPickFolder}
          onGetFreeSpace={onGetFreeSpace}
          onAccept={onAccept}
          onCancel={onCancel}
        />
      ))}

      {active.length > 0 && (
        <div className="ib-stack" style={{ gap: 8 }}>
          <h3 className="ib-section-title" style={{ marginBottom: 0 }}>
            Active
          </h3>
          {active.map((t) => {
            const pct =
              t.totalBytes > 0
                ? Math.min(100, Math.round((t.bytesReceived / t.totalBytes) * 100))
                : 0;
            const isPaused = t.status === 'PAUSED';
            return (
              <div key={t.id} className="ib-card ib-stack" style={{ gap: 7 }}>
                <div className="ib-row ib-row--between">
                  <div className="ib-row">
                    <span className="ib-chip ib-chip--accent">
                      {edgeArrow(t.edge)} {t.deviceName}
                    </span>
                    <span className="ib-muted">{t.status === 'VERIFYING' ? 'Verifying…' : isPaused ? 'Paused' : `${pct}%`}</span>
                  </div>
                  <span className="ib-subtle">
                    {formatBytes(t.bytesReceived)} / {formatBytes(t.totalBytes)}
                  </span>
                </div>

                <div className="ib-progress">
                  <div className="ib-progress__fill" style={{ width: `${pct}%` }} />
                </div>

                {t.files.length === 1 && (
                  <div className="ib-file-list__name ib-subtle">
                    {fileNameFromPath(t.files[0]!.relativePath)}
                  </div>
                )}

                {t.files.length > 1 && (
                  <div className="ib-file-list">
                    {t.files.slice(0, 4).map((f) => {
                      const fpct =
                        f.sizeBytes > 0
                          ? Math.min(100, Math.round((f.bytesReceived / f.sizeBytes) * 100))
                          : 0;
                      return (
                        <div key={f.fileId} className="ib-stack" style={{ gap: 2 }}>
                          <div className="ib-file-list__item">
                            <span className="ib-file-list__name">{fileNameFromPath(f.relativePath)}</span>
                            <span className="ib-subtle">{fpct}%</span>
                          </div>
                          <div className="ib-progress ib-progress--sm">
                            <div className="ib-progress__fill" style={{ width: `${fpct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="ib-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="ib-btn ib-btn--sm"
                    onClick={() => void (isPaused ? onResume(t.id) : onPause(t.id))}
                  >
                    {isPaused ? <IconPlay size={11} /> : <IconPause size={11} />}
                    {isPaused ? 'Resume' : 'Pause'}
                  </button>
                  <button
                    type="button"
                    className="ib-btn ib-btn--sm ib-btn--danger"
                    onClick={() => void onCancel(t.id)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {finished.length > 0 && (
        <div className="ib-stack" style={{ gap: 8 }}>
          <h3 className="ib-section-title" style={{ marginBottom: 0 }}>
            Recent
          </h3>
          {finished.map((t) => {
            const ok = t.status === 'COMPLETED';
            const firstFinalPath = t.files.find((f) => f.finalPath)?.finalPath;
            const openTarget = t.destDir ?? firstFinalPath;
            return (
              <div
                key={t.id}
                className={`ib-card ib-stack ${ok ? '' : 'ib-card--danger'}`}
                style={{ gap: 7 }}
              >
                <div className="ib-row ib-row--between">
                  <div className="ib-row" style={{ minWidth: 0 }}>
                    {ok ? (
                      <span className="ib-chip ib-chip--success">
                        <IconCheck size={11} /> Done
                      </span>
                    ) : (
                      <span className="ib-chip ib-chip--warning">
                        <IconWarning size={11} /> {t.status === 'CANCELLED' ? 'Cancelled' : 'Failed'}
                      </span>
                    )}
                    <span className="ib-muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {t.deviceName} · {t.files.length} {t.files.length === 1 ? 'file' : 'files'} · {formatBytes(t.totalBytes)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ib-icon-btn"
                    aria-label="Dismiss"
                    onClick={() => void onDismiss(t.id)}
                  >
                    <IconClose size={13} />
                  </button>
                </div>

                {t.error && <span style={{ fontSize: 11.5, color: '#fecdd3' }}>{t.error}</span>}

                <div className="ib-row ib-row--wrap" style={{ gap: 6 }}>
                  {ok && openTarget && (
                    <button
                      type="button"
                      className="ib-btn ib-btn--sm"
                      onClick={() => void onOpenExplorer(openTarget)}
                    >
                      <IconFolder size={12} />
                      Open folder
                    </button>
                  )}

                  {ok && firstFinalPath && t.files.length === 1 && (
                    <button
                      type="button"
                      className="ib-btn ib-btn--sm ib-drag-chip"
                      draggable
                      onDragStart={(e) => handleDragStart(e, firstFinalPath)}
                    >
                      <IconDrag size={12} />
                      Drag out
                    </button>
                  )}

                  {ok && t.files.length > 1 && (
                    t.files
                      .filter((f) => Boolean(f.finalPath))
                      .slice(0, 3)
                      .map((f) => (
                        <button
                          key={f.fileId}
                          type="button"
                          className="ib-btn ib-btn--sm ib-drag-chip"
                          draggable
                          title={f.finalPath}
                          onDragStart={(e) => handleDragStart(e, f.finalPath!)}
                        >
                          <IconDrag size={11} />
                          {fileNameFromPath(f.relativePath)}
                        </button>
                      ))
                  )}

                  {!ok && t.status === 'FAILED' && (
                    <button
                      type="button"
                      className="ib-btn ib-btn--sm"
                      onClick={() => void onResume(t.id)}
                    >
                      <IconRefresh size={12} />
                      Retry
                    </button>
                  )}

                  <button
                    type="button"
                    className="ib-btn ib-btn--sm"
                    onClick={() => void onDismiss(t.id)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
