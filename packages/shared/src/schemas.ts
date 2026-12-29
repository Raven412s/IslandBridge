import { z } from 'zod';
import { DEFAULT_PORT, SCHEMA_VERSION } from './types';

export const DeviceEdgeSchema = z.enum(['left', 'right', 'top', 'bottom']);

export const DeviceTypeSchema = z.enum(['phone', 'tablet', 'other']);

export const ConflictPolicySchema = z.enum(['keep_both', 'replace', 'skip']);

export const PairRequestSchema = z.object({
  pin: z.string().regex(/^\d{6}$/, 'PIN must be exactly 6 digits'),
  deviceName: z.string().trim().min(1).max(120),
  deviceType: DeviceTypeSchema.default('other'),
});

export const TransferOfferFileRequestSchema = z.object({
  fileId: z.string().min(1).max(128),
  relativePath: z.string().min(1).max(1024),
  sizeBytes: z.number().int().min(0),
  mimeType: z.string().max(255).default('application/octet-stream'),
  sha256: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/)
    .optional(),
});

export const TransferOfferRequestSchema = z.object({
  transferId: z.string().min(1).max(128),
  clientCreatedAt: z.string().min(1),
  files: z.array(TransferOfferFileRequestSchema).min(1),
  totalBytes: z.number().int().min(0),
});

export const TransferCompleteRequestSchema = z.object({
  files: z
    .array(
      z.object({
        fileId: z.string().min(1).max(128),
        sha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
      }),
    )
    .min(1),
});

export const NoteFrontmatterSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  pinned: z.boolean().default(false),
  schemaVersion: z.number().int().positive().default(SCHEMA_VERSION),
});

export const StoredPairedDeviceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: DeviceTypeSchema,
  edge: DeviceEdgeSchema,
  pairedAt: z.string().min(1),
  lastSeenAt: z.string().optional(),
  tokenHash: z.string().regex(/^[a-fA-F0-9]{64}$/),
});

export const ConfigFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(SCHEMA_VERSION),
  port: z.number().int().min(1).max(65535).default(DEFAULT_PORT),
  pairedDevices: z.array(StoredPairedDeviceSchema).default([]),
  favoriteFolders: z.array(z.string()).default([]),
  externalNotesFolder: z.string().nullable().default(null),
  fullscreenHide: z.boolean().default(false),
});

export type PairRequestInput = z.infer<typeof PairRequestSchema>;
export type StoredPairedDevice = z.infer<typeof StoredPairedDeviceSchema>;
export type ConfigFile = z.infer<typeof ConfigFileSchema>;
