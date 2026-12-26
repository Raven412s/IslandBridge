import {
  type ConflictPolicy,
  MIN_FREE_SPACE_MARGIN_BYTES,
  type TransferRecord,
} from '@islandbridge/shared';
import { useEffect, useState } from 'react';
import { edgeArrow, folderBaseName, formatBytes } from '../utils/format';
import { IconDrop, IconFolder, IconWarning } from './Icons';

export interface TransferOfferCardProps {
  transfer: TransferRecord;
  favorites: string[];
  onPickFolder: () => Promise<string | null>;
  onGetFreeSpace: (dir: string) => Promise<number>;
  onAccept: (transferId: string, destDir: string, policy: ConflictPolicy) => Promise<void>;
  onCancel: (transferId: string) => Promise<void>;
}

const POLICIES: Array<{ id: ConflictPolicy; label: string }> = [
  { id: 'keep_both', label: 'Keep both' },
  { id: 'replace', label: 'Replace' },
  { id: 'skip', label: 'Skip' },
];

export function TransferOfferCard({
  transfer,
  favorites,
  onPickFolder,
  onGetFreeSpace,
  onAccept,
  onCancel,
}: TransferOfferCardProps) {
  const [policy, setPolicy] = useState<ConflictPolicy>(transfer.conflictPolicy ?? 'keep_both');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [freeSpaces, setFreeSpaces] = useState<Record<string, number>>({});

  useEffect(() => {
    let cancelled = false;
    const loadSpaces = async (): Promise<void> => {
      const entries = await Promise.all(
        favorites.map(async (dir) => {
          try {
            const free = await onGetFreeSpace(dir);
            return [dir, free] as const;
          } catch {
            return [dir, -1] as const;
          }
        }),
      );
      if (cancelled) return;
      const next: Record<string, number> = {};
      for (const [dir, free] of entries) {
        if (free >= 0) next[dir] = free;
      }
      setFreeSpaces(next);
    };
    if (favorites.length > 0) void loadSpaces();
    return () => {
      cancelled = true;
    };
  }, [favorites, onGetFreeSpace]);

  const acceptInto = async (destDir: string): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const requiredBytes = transfer.totalBytes + MIN_FREE_SPACE_MARGIN_BYTES;
      let freeBytes: number | undefined = freeSpaces[destDir];
      if (freeBytes === undefined) {
        try {
          freeBytes = await onGetFreeSpace(destDir);
        } catch {
          freeBytes = undefined;
        }
      }
      if (typeof freeBytes === 'number' && freeBytes < requiredBytes) {
        setError(
          `Not enough free space (${formatBytes(freeBytes)} free, need ${formatBytes(requiredBytes)}).`,
        );
        return;
      }
      await onAccept(transfer.id, destDir, policy);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not accept transfer.');
    } finally {
      setBusy(false);
    }
  };

  const handleChooseFolder = async (): Promise<void> => {
    const picked = await onPickFolder();
    if (!picked) return;
    await acceptInto(picked);
  };

  const previewFiles = transfer.files.slice(0, 4);
  const extraCount = Math.max(0, transfer.files.length - previewFiles.length);
  const fileWord = transfer.files.length === 1 ? 'file' : 'files';

  return (
    <div className="ib-card ib-card--accent ib-stack" data-testid="transfer-offer-card">
      <div className="ib-row ib-row--between">
        <div className="ib-row" style={{ minWidth: 0 }}>
          <IconDrop size={15} />
          <strong style={{ fontSize: 13 }}>Incoming drop</strong>
          <span className="ib-chip ib-chip--accent">
            {transfer.edge === 'right'
              ? `${transfer.deviceName} ${edgeArrow(transfer.edge)}`
              : `${edgeArrow(transfer.edge)} ${transfer.deviceName}`}
          </span>
        </div>
        <span className="ib-muted">
          {transfer.files.length} {fileWord} · {formatBytes(transfer.totalBytes)}
        </span>
      </div>

      {previewFiles.length > 0 && (
        <div className="ib-file-list">
          {previewFiles.map((file) => (
            <div className="ib-file-list__item" key={file.fileId}>
              <span className="ib-file-list__name" title={file.relativePath}>
                {file.relativePath}
              </span>
              <span className="ib-subtle">{formatBytes(file.sizeBytes)}</span>
            </div>
          ))}
          {extraCount > 0 && (
            <span className="ib-subtle">+{extraCount} more files</span>
          )}
        </div>
      )}

      <div className="ib-row ib-row--between ib-row--wrap">
        <span className="ib-subtle">If file exists:</span>
        <div className="ib-segmented" role="group" aria-label="Conflict policy">
          {POLICIES.map((opt) => (
            <button
              key={opt.id}
              type="button"
              data-active={policy === opt.id}
              onClick={() => setPolicy(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {favorites.length > 0 && (
        <div className="ib-row ib-row--wrap" style={{ gap: 6 }}>
          {favorites.map((dir) => {
            const free = freeSpaces[dir];
            const lowSpace =
              typeof free === 'number' && free < transfer.totalBytes + MIN_FREE_SPACE_MARGIN_BYTES;
            return (
              <button
                key={dir}
                type="button"
                className={`ib-chip ib-chip--btn ${lowSpace ? 'ib-chip--warning' : ''}`}
                disabled={busy}
                title={dir}
                onClick={() => void acceptInto(dir)}
              >
                <IconFolder size={12} />
                <span>{folderBaseName(dir)}</span>
                {typeof free === 'number' && (
                  <span className="ib-subtle">{formatBytes(free)} free</span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {error && (
        <div className="ib-row ib-card--warning" style={{ padding: '6px 9px', borderRadius: 8, fontSize: 11.5 }}>
          <IconWarning size={13} />
          <span>{error}</span>
        </div>
      )}

      <div className="ib-row ib-row--between">
        <button
          type="button"
          className="ib-btn ib-btn--sm"
          disabled={busy}
          onClick={() => void onCancel(transfer.id)}
        >
          Decline
        </button>
        <button
          type="button"
          className="ib-btn ib-btn--primary"
          disabled={busy}
          onClick={() => void handleChooseFolder()}
        >
          <IconFolder size={14} />
          Choose folder…
        </button>
      </div>
    </div>
  );
}
