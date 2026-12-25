export const DEFAULT_PORT = 47821;
export const DISCOVERY_UDP_PORT = 47822;
export const MIN_FREE_SPACE_MARGIN_BYTES = 64 * 1024 * 1024;
export const PROTOCOL_VERSION = 1;
export const SCHEMA_VERSION = 1;

export type DeviceEdge = 'left' | 'right' | 'top' | 'bottom';

export type DeviceType = 'phone' | 'tablet' | 'other';

export type ConflictPolicy = 'keep_both' | 'replace' | 'skip';

export type TransferStatus =
  | 'WAITING_DEST'
  | 'ACCEPTED'
  | 'TRANSFERRING'
  | 'PAUSED'
  | 'VERIFYING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface PairedDevice {
  id: string;
  name: string;
  type: DeviceType;
  edge: DeviceEdge;
  pairedAt: string;
  lastSeenAt?: string;
}

export type DeviceEvent =
  | { type: 'paired'; device: PairedDevice }
  | { type: 'updated'; device: PairedDevice }
  | { type: 'unpaired'; deviceId: string }
  | { type: 'pin-rotated'; pairingPin: string };

export interface TransferFileMeta {
  fileId: string;
  relativePath: string;
  sizeBytes: number;
  mimeType: string;
  bytesReceived: number;
  sha256?: string;
  status: TransferStatus;
  finalPath?: string;
  error?: string;
}

export interface TransferRecord {
  id: string;
  deviceId: string;
  deviceName: string;
  edge: DeviceEdge;
  status: TransferStatus;
  destDir?: string;
  conflictPolicy: ConflictPolicy;
  files: TransferFileMeta[];
  totalBytes: number;
  bytesReceived: number;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export type TransferEvent =
  | { type: 'offer'; transfer: TransferRecord }
  | { type: 'accepted'; transfer: TransferRecord }
  | {
      type: 'progress';
      transferId: string;
      fileId: string;
      fileBytesReceived: number;
      totalBytesReceived: number;
      totalBytes: number;
    }
  | {
      type: 'status';
      transferId: string;
      status: TransferStatus;
      error?: string;
      transfer?: TransferRecord;
    }
  | { type: 'completed'; transfer: TransferRecord }
  | {
      type: 'failed';
      transferId: string;
      error: string;
      transfer?: TransferRecord;
    }
  | { type: 'dismissed'; transferId: string };

export interface MediaState {
  playing: boolean;
  title: string;
  artist: string;
  album: string;
  sourceApp: string;
  positionMs: number;
  durationMs: number;
  thumbnailDataUrl: string | null;
  canSeek: boolean;
  updatedAt: string;
}

export type MediaCommand = 'play' | 'pause' | 'toggle' | 'next' | 'prev' | 'seek';

export interface NoteFrontmatter {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  pinned: boolean;
  schemaVersion: number;
}

export interface NoteSummary {
  id: string;
  title: string;
  excerpt: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  fileName: string;
  trashed?: boolean;
  hasConflict?: boolean;
}

export interface NoteDocument extends NoteSummary {
  body: string;
  extraFrontmatter: Record<string, unknown>;
}

export interface NotesConfig {
  internalDir: string;
  externalDir: string | null;
  externalAvailable: boolean;
  lastSyncAt: string | null;
  conflictCount: number;
  trashCount: number;
}

export type NotesEvent =
  | { type: 'updated'; note: NoteSummary }
  | { type: 'deleted'; noteId: string }
  | { type: 'restored'; note: NoteSummary }
  | { type: 'conflict'; noteId: string; conflictFileName: string }
  | { type: 'external-status'; externalAvailable: boolean; externalDir: string | null };

export interface PairingInfo {
  laptopName: string;
  port: number;
  hostCandidates: string[];
  pairingPin: string;
  certFingerprintSha256: string;
  qrPayload: string;
  qrDataUrl: string | null;
  sendUrl: string | null;
}

export interface NetworkDiagnostics {
  hostCandidates: string[];
  vpnDetected: boolean;
  vpnInterfaces: string[];
  firewallCommand: string;
  recommendedHint: string | null;
}

export interface InteractiveRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayInfo {
  width: number;
  height: number;
  workAreaWidth: number;
  workAreaHeight: number;
  scaleFactor: number;
}

export interface TransferOfferFileRequest {
  fileId: string;
  relativePath: string;
  sizeBytes: number;
  mimeType: string;
  sha256?: string;
}

export interface TransferOfferRequest {
  transferId: string;
  clientCreatedAt: string;
  files: TransferOfferFileRequest[];
  totalBytes: number;
}

export interface TransferOfferResponse {
  transferId: string;
  status: 'WAITING_DEST' | 'ACCEPTED' | 'REJECTED';
  destFreeBytes?: number;
  resumeOffsets?: Record<string, number>;
  error?: string;
}

export interface TransferCompleteRequest {
  files: Array<{
    fileId: string;
    sha256: string;
  }>;
}
