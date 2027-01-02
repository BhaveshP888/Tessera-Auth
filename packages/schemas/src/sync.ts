import { z } from 'zod';
import { HlcTimestampSchema, VectorClockSchema } from './bookmarks.js';

/**
 * Supported sync entity types.
 */
export const SyncEntityTypeSchema = z.enum([
  'bookmark',
  'bookmark_patch',
  'tag',
  'collection',
  'feed_source',
  'tombstone',
  'vault_config',
  'user_prefs',
]);
export type SyncEntityType = z.infer<typeof SyncEntityTypeSchema>;

/**
 * End-to-end encrypted user UI/behavior preferences synced across authenticated devices.
 * Never readable by the relay server.
 */
export const UserPreferencesSchema = z.object({
  theme: z.string().min(1).max(64).optional(),
  uiFont: z.string().min(1).max(64).optional(),
  monoFont: z.string().min(1).max(64).optional(),
  viewLayout: z.enum(['grid', 'gallery', 'list', 'table']).optional(),
  showPreviewImages: z.boolean().optional(),
  usePreviewProxy: z.boolean().optional(),
  useRssProxy: z.boolean().optional(),
  updatedAt: z.string().datetime().optional(),
  hlc: HlcTimestampSchema.optional(),
});
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

/**
 * Opaque encrypted sync delta passed to the server relay.
 * Server cannot inspect the ciphertext or record key.
 */
export const SyncDeltaSchema = z.object({
  id: z.string().min(1).max(128),
  entityType: SyncEntityTypeSchema,
  entityId: z.string().min(1).max(128),
  deviceId: z.string().min(1).max(128),
  lamportTs: z.number().int().nonnegative(),
  vectorClock: VectorClockSchema,
  ciphertext: z.string().min(1).max(524_288), // Base64-encoded encrypted payload
  nonce: z.string().min(1).max(128),       // Base64-encoded nonce (24 bytes for XChaCha20)
  authTag: z.string().max(128).optional(), // If not bundled in ciphertext
  blobKeys: z.array(z.string().min(1).max(256)).max(10).optional(),
  createdAt: z.string().datetime(),
});
export type SyncDelta = z.infer<typeof SyncDeltaSchema>;

/**
 * Sync batch push payload from client to relay.
 */
export const SyncPushRequestSchema = z.object({
  deviceId: z.string().min(1).max(128),
  deltas: z.array(SyncDeltaSchema).min(1).max(500),
  clientCursor: z.number().int().nonnegative(),
});
export type SyncPushRequest = z.infer<typeof SyncPushRequestSchema>;

/**
 * Sync batch push response from relay.
 */
export const SyncPushResponseSchema = z.object({
  startSeq: z.number().int().nonnegative().nullable().optional(),
  endSeq: z.number().int().nonnegative().nullable().optional(),
  latestSeq: z.number().int().nonnegative().optional(),
  accepted: z.number().int().nonnegative().optional(),
  duplicates: z.number().int().nonnegative().optional(),
  nextCursor: z.number().int().nonnegative().optional(),
  count: z.number().int().nonnegative().optional(),
});
export type SyncPushResponse = z.infer<typeof SyncPushResponseSchema>;

/**
 * Sync pull request by cursor.
 */
export const SyncPullRequestSchema = z.object({
  deviceId: z.string().min(1).max(128),
  sinceCursor: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(1000).default(100),
  bypassCache: z.boolean().optional(),
});
export type SyncPullRequest = z.infer<typeof SyncPullRequestSchema>;

/**
 * Sync pull response from relay.
 */
export const SyncPullResponseSchema = z.object({
  deltas: z.array(SyncDeltaSchema),
  nextCursor: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  resetRequired: z.boolean().optional(),
  snapshotKey: z.string().min(1).optional(),
  snapshotSeq: z.number().int().nonnegative().optional(),
});
export type SyncPullResponse = z.infer<typeof SyncPullResponseSchema>;

/**
 * Device registration in the zero-knowledge device registry.
 */
export const RegisteredDeviceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(100),
  publicKey: z.string().min(1), // Base64 X25519 public key
  createdAt: z.string().datetime(),
  lastSeenAt: z.string().datetime(),
  isRevoked: z.boolean().default(false),
});
export type RegisteredDevice = z.infer<typeof RegisteredDeviceSchema>;

export const MAX_BLOB_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB per encrypted blob (supports full-page gzipped HTML archives)
export const MAX_SNAPSHOT_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB per encrypted compacted snapshot

export const PresignUploadRequestSchema = z
  .object({
    kind: z.enum(['blob', 'snapshot']).default('blob'),
    sha256: z.string().regex(/^[0-9a-f]{64}$/i, 'sha256 must be a 64-char hex digest'),
    byteLength: z.number().int().positive().max(MAX_SNAPSHOT_UPLOAD_BYTES),
    seq: z.number().int().nonnegative().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kind !== 'snapshot' && data.byteLength > MAX_BLOB_UPLOAD_BYTES) {
      ctx.addIssue({
        code: 'too_big',
        maximum: MAX_BLOB_UPLOAD_BYTES,
        origin: 'number',
        inclusive: true,
        path: ['byteLength'],
        message: `Blob upload must be <= ${MAX_BLOB_UPLOAD_BYTES} bytes`,
      });
    }
  });
export type PresignUploadRequest = z.infer<typeof PresignUploadRequestSchema>;

export const PresignDownloadRequestSchema = z.object({
  blobKeys: z.array(z.string().min(1).max(256)).min(1).max(50),
});
export type PresignDownloadRequest = z.infer<typeof PresignDownloadRequestSchema>;

export const SyncCheckpointRequestSchema = z.object({
  snapshotKey: z.string().min(1).max(256),
  snapshotSeq: z.number().int().nonnegative(),
});
export type SyncCheckpointRequest = z.infer<typeof SyncCheckpointRequestSchema>;
