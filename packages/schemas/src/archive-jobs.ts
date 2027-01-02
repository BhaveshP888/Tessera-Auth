import { z } from 'zod';
import { OptionalHttpUrlSchema } from './bookmarks.js';

export const ArchiveJobStatusSchema = z.enum(['queued', 'processing', 'completed', 'failed']);
export type ArchiveJobStatus = z.infer<typeof ArchiveJobStatusSchema>;

const HexKey32Schema = z.string().regex(/^[0-9a-f]{64}$/i, 'Must be a 64-char hex string');
const SafeJobIdSchema = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid archive job ID');

export const MAX_ACTIVE_ARCHIVE_JOBS_PER_USER = 25;
export const MAX_ARCHIVE_JOB_ATTEMPTS = 3;

export const CreateArchiveJobRequestSchema = z.object({
  jobId: SafeJobIdSchema,
  bookmarkId: z.string().min(1).max(128),
  url: z
    .string()
    .url()
    .max(2048)
    .refine(
      (val) => /^https?:\/\//i.test(val),
      'Only http:// and https:// URLs can be queued for archiving',
    ),
  recipientPublicKeyHex: HexKey32Schema,
});
export type CreateArchiveJobRequest = z.infer<typeof CreateArchiveJobRequestSchema>;

export const CompleteArchiveJobRequestSchema = z.object({
  blobKey: z.string().min(1).max(256),
  sha256: HexKey32Schema,
  nonce: z.string().min(1).max(128),
  workerPublicKeyHex: HexKey32Schema,
  byteLength: z.number().int().positive(),
  uncompressedBytes: z.number().int().positive(),
  title: z.string().max(512).default(''),
  finalUrl: OptionalHttpUrlSchema.default(''),
  compression: z.enum(['gzip', 'none']),
  truncatedAssets: z.number().int().nonnegative().default(0),
});
export type CompleteArchiveJobRequest = z.infer<typeof CompleteArchiveJobRequestSchema>;

export const FailArchiveJobRequestSchema = z.object({
  error: z.string().min(1).max(256),
  retryable: z.boolean().default(false),
});
export type FailArchiveJobRequest = z.infer<typeof FailArchiveJobRequestSchema>;

export const ArchiveJobRecordSchema = z.object({
  id: SafeJobIdSchema,
  bookmarkId: z.string().min(1).max(128),
  status: ArchiveJobStatusSchema,
  attempts: z.number().int().nonnegative(),
  blobKey: z.string().nullable().optional(),
  sha256: z.string().nullable().optional(),
  nonce: z.string().nullable().optional(),
  workerPublicKeyHex: z.string().nullable().optional(),
  byteLength: z.number().int().nullable().optional(),
  uncompressedBytes: z.number().int().nullable().optional(),
  title: z.string().nullable().optional(),
  finalUrl: z.string().nullable().optional(),
  compression: z.enum(['gzip', 'none']).nullable().optional(),
  truncatedAssets: z.number().int().nonnegative().optional(),
  errorMessage: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable().optional(),
});
export type ArchiveJobRecord = z.infer<typeof ArchiveJobRecordSchema>;
