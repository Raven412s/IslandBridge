import type { TransferEvent, TransferRecord } from '@islandbridge/shared';

export function stripTransferForLan(record: TransferRecord): Record<string, unknown> {
  const { destDir: _destDir, files, ...rest } = record;
  return {
    ...rest,
    files: files.map((file) => {
      const { finalPath: _finalPath, ...safeFile } = file;
      return safeFile;
    }),
  };
}

/**
 * Strips laptop-local filesystem paths (`destDir`, `finalPath`) from transfer events
 * and resolves the owning `deviceId` so LAN WSS updates are never broadcast across devices.
 */
export function sanitizeTransferEventForLan(
  event: TransferEvent,
  resolveDeviceId: (transferId: string) => string | undefined,
): { deviceId: string; payload: Record<string, unknown> } | null {
  switch (event.type) {
    case 'offer':
    case 'accepted':
    case 'completed':
      return {
        deviceId: event.transfer.deviceId,
        payload: {
          type: event.type,
          transfer: stripTransferForLan(event.transfer),
        },
      };
    case 'status': {
      const deviceId = event.transfer?.deviceId ?? resolveDeviceId(event.transferId);
      if (!deviceId) {
        return null;
      }
      return {
        deviceId,
        payload: {
          type: event.type,
          transferId: event.transferId,
          status: event.status,
          ...(event.error !== undefined ? { error: event.error } : {}),
          ...(event.transfer !== undefined
            ? { transfer: stripTransferForLan(event.transfer) }
            : {}),
        },
      };
    }
    case 'failed': {
      const deviceId = event.transfer?.deviceId ?? resolveDeviceId(event.transferId);
      if (!deviceId) {
        return null;
      }
      return {
        deviceId,
        payload: {
          type: event.type,
          transferId: event.transferId,
          error: event.error,
          ...(event.transfer !== undefined
            ? { transfer: stripTransferForLan(event.transfer) }
            : {}),
        },
      };
    }
    case 'progress': {
      const deviceId = resolveDeviceId(event.transferId);
      if (!deviceId) {
        return null;
      }
      return {
        deviceId,
        payload: {
          type: event.type,
          transferId: event.transferId,
          fileId: event.fileId,
          fileBytesReceived: event.fileBytesReceived,
          totalBytesReceived: event.totalBytesReceived,
          totalBytes: event.totalBytes,
        },
      };
    }
    case 'dismissed':
      return null;
  }
}
