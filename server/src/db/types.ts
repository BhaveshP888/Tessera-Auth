import type { SyncDelta } from '@tessera/schemas';

export interface DbUser {
  id: string;
  email: string;
  username?: string | null;
  avatar_url?: string | null;
  kdf_salt?: string | null;
  kdf_version?: number;
  auth_key_hash: string;
  auth_key_salt: string;
  wrapped_master_key: string;
  wrapped_master_key_nonce: string;
  totp_secret: string | null;
  totp_enabled: number | boolean;
  backup_codes: string | null;
  recovery_email?: string | null;
  recovery_email_verified?: number | boolean;
  recovery_wrapped_master_key?: string | null;
  recovery_wrapped_master_key_nonce?: string | null;
  recovery_key_hash?: string | null;
  recovery_updated_at?: string | null;
  storage_quota_bytes?: number;
  storage_used_bytes?: number;
  token_version?: number;
  created_at: string;
  updated_at: string;
}

export interface DbSession {
  id: string;
  user_id: string;
  device_id: string;
  refresh_token_hash: string;
  previous_token_hash?: string | null;
  rotated_at?: string | null;
  grace_refresh_token?: string | null;
  grace_expires_at?: string | null;
  expires_at: string;
  revoked_at?: string | null;
  created_at: string;
}

export interface DbDevice {
  id: string;
  user_id: string;
  name: string;
  public_key_hex: string | null;
  last_seen_at: string;
  created_at: string;
}

export interface DbEmailOtp {
  email: string;
  otp_code_hash: string;
  attempts: number;
  expires_at: string;
  last_sent_at: string;
  created_at: string;
}

export interface DbUserBlob {
  blob_key: string;
  user_id: string;
  sha256: string;
  byte_length: number;
  status: 'pending' | 'committed' | 'deleted';
  created_at: string;
  deleted_at: string | null;
}

export interface DbMosaic {
  id: string;
  user_id: string;
  visibility: 'private' | 'public';
  ciphertext: string | null;
  nonce: string | null;
  owner_meta_ciphertext: string | null;
  owner_meta_nonce: string | null;
  byte_length: number;
  blob_key: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface DbArchiveJob {
  id: string;
  user_id: string;
  bookmark_id: string;
  url: string;
  recipient_public_key_hex: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  attempts: number;
  blob_key: string | null;
  sha256: string | null;
  nonce: string | null;
  worker_public_key_hex: string | null;
  byte_length: number | null;
  uncompressed_bytes: number | null;
  title: string | null;
  final_url: string | null;
  compression: 'gzip' | 'none' | null;
  truncated_assets: number;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export type CreateArchiveJobDbResult =
  | { ok: true; job: DbArchiveJob }
  | { ok: false; reason: 'id_conflict' | 'limit_exceeded' | 'user_not_found' };

export type CreateMosaicDbResult =
  | { ok: true; mosaic: DbMosaic }
  | { ok: false; reason: 'id_conflict' | 'limit_exceeded' | 'user_not_found' };

export type CreatePendingBlobResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'quota_exceeded' | 'user_not_found';
      quotaBytes?: number;
      usedBytes?: number;
    };

export type ApplyCheckpointResult =
  | { ok: true; minRetainedSeq: number; prunedCount: number }
  | { ok: false; error: string };

export interface PushDeltasResult {
  startSeq: number | null;
  endSeq: number | null;
  latestSeq: number;
  accepted: number;
  duplicates: number;
  nextCursor: number;
  count: number;
  quotaExceeded?: boolean;
  quotaBytes?: number;
  usedBytes?: number;
}

export interface PullDeltasResult {
  deltas: SyncDelta[];
  nextCursor: number;
  hasMore: boolean;
  latestSeq?: number;
  resetRequired?: boolean;
  snapshotKey?: string;
  snapshotSeq?: number;
}

export type RotateSessionResult =
  | {
      status: 'rotated';
      userId: string;
      deviceId: string;
      withinGraceWindow: boolean;
    }
  | {
      status: 'grace';
      userId: string;
      deviceId: string;
      graceRefreshTokenEnc?: string | null;
    }
  | {
      status: 'reused';
      userId: string;
    }
  | {
      status: 'invalid' | 'expired';
    };

export interface ITesseraDatabase {
  initTables(): Promise<void>;
  ping(): Promise<boolean>;
  isSchemaReady(): Promise<boolean>;

  // Users
  createUser(user: {
    id: string;
    email: string;
    username?: string | null;
    kdfSalt?: string | null;
    kdfVersion?: number;
    authKeyHash: string;
    authKeySalt: string;
    wrappedMasterKey: string;
    wrappedMasterKeyNonce: string;
  }): Promise<DbUser>;
  getUserByEmail(email: string): Promise<DbUser | null>;
  getUserByUsername(username: string): Promise<DbUser | null>;
  getUserByIdentifier(identifier: string): Promise<DbUser | null>;
  getUserByRecoveryEmail(email: string): Promise<DbUser | null>;
  getUserById(id: string): Promise<DbUser | null>;
  getUserTokenVersion(id: string): Promise<number | null>;
  updateUser(
    id: string,
    updates: {
      email?: string;
      username?: string | null;
      avatar_url?: string | null;
      kdf_salt?: string | null;
      kdf_version?: number;
      auth_key_hash?: string;
      auth_key_salt?: string;
      wrapped_master_key?: string;
      wrapped_master_key_nonce?: string;
      totp_secret?: string | null;
      totp_enabled?: number | boolean;
      backup_codes?: string | null;
      recovery_email?: string | null;
      recovery_email_verified?: number | boolean;
      recovery_wrapped_master_key?: string | null;
      recovery_wrapped_master_key_nonce?: string | null;
      recovery_key_hash?: string | null;
      recovery_updated_at?: string | null;
    },
  ): Promise<void>;
  resetUserVault(id: string): Promise<void>;
  deleteUser(id: string): Promise<void>;
  incrementTokenVersion(id: string): Promise<number>;

  // Sessions
  createSession(session: {
    id: string;
    userId: string;
    deviceId: string;
    refreshTokenHash: string;
    expiresAt: string;
    maxActivePerUser?: number;
  }): Promise<DbSession>;
  getSessionByTokenHash(tokenHash: string): Promise<DbSession | null>;
  rotateSession(params: {
    presentedTokenHash: string;
    newRefreshTokenHash: string;
    newExpiresAt: string;
    graceRefreshTokenEnc?: string | null;
    graceWindowMs?: number;
  }): Promise<RotateSessionResult>;
  deleteSessionByTokenHash(tokenHash: string): Promise<void>;
  deleteSessionForDevice(userId: string, deviceId: string): Promise<void>;
  deleteSessionsForUser(userId: string): Promise<void>;
  pruneExpiredSessions(): Promise<number>;

  // Devices
  upsertDevice(device: {
    id: string;
    userId: string;
    name: string;
    publicKeyHex?: string | null;
  }): Promise<void>;
  listDevicesForUser(userId: string): Promise<DbDevice[]>;
  deleteDevice(userId: string, deviceId: string): Promise<void>;

  // Per-user Sync Changelog & Compaction
  appendUserDeltas(userId: string, deltas: SyncDelta[]): Promise<PushDeltasResult>;
  getUserDeltasSince(
    userId: string,
    sinceCursor: number,
    limit?: number,
  ): Promise<PullDeltasResult>;
  applySyncCheckpoint(params: {
    userId: string;
    snapshotKey: string;
    snapshotSeq: number;
    keepTail?: number;
  }): Promise<ApplyCheckpointResult>;

  // Encrypted Blob Tracking & Quotas (Phase 3)
  createPendingBlob(params: {
    blobKey: string;
    userId: string;
    sha256: string;
    byteLength: number;
  }): Promise<CreatePendingBlobResult>;
  commitBlobs(userId: string, blobKeys: string[]): Promise<number>;
  verifyOwnedBlobs(userId: string, blobKeys: string[]): Promise<string[]>;
  getBlobsByKeys(userId: string, blobKeys: string[]): Promise<DbUserBlob[]>;
  markBlobsDeleted(userId: string, blobKeys: string[]): Promise<number>;
  listExpiredOrDeletedBlobs(
    pendingCutoffIso: string,
    deletedCutoffIso: string,
    limit?: number,
  ): Promise<DbUserBlob[]>;
  finalizeBlobGc(blobKeys: string[]): Promise<number>;

  // Email OTP Verification (DB fallback when Redis is absent)
  upsertEmailOtp(email: string, otpCodeHash: string, expiresAt: string): Promise<void>;
  getEmailOtp(email: string): Promise<DbEmailOtp | null>;
  incrementOtpAttempts(email: string): Promise<number>;
  deleteEmailOtp(email: string): Promise<void>;

  // Mosaics (Unlisted E2EE shareable snapshots)
  createMosaic(params: {
    id: string;
    userId: string;
    visibility: 'private' | 'public';
    ciphertext: string;
    nonce: string;
    ownerMetaCiphertext: string;
    ownerMetaNonce: string;
    byteLength: number;
    expiresAt: string | null;
    maxActivePerUser: number;
  }): Promise<CreateMosaicDbResult>;
  listMosaicsForUser(userId: string, limit?: number): Promise<DbMosaic[]>;
  getMosaicById(id: string): Promise<DbMosaic | null>;
  updateMosaic(params: {
    userId: string;
    id: string;
    ciphertext?: string;
    nonce?: string;
    ownerMetaCiphertext?: string;
    ownerMetaNonce?: string;
    byteLength?: number;
    visibility?: 'private' | 'public';
    expiresAt?: string | null;
  }): Promise<
    | { ok: true; byteLength: number; visibility: 'private' | 'public'; expiresAt: string | null }
    | { ok: false; reason: 'not_found' | 'gone' }
  >;
  revokeMosaic(
    userId: string,
    id: string,
  ): Promise<{ revoked: boolean; blobKey: string | null }>;

  // Full-Page Archive Jobs (Phase 2 — zero-knowledge sealed worker handoff)
  createArchiveJob(params: {
    id: string;
    userId: string;
    bookmarkId: string;
    url: string;
    recipientPublicKeyHex: string;
    maxActivePerUser: number;
  }): Promise<CreateArchiveJobDbResult>;
  listArchiveJobsForUser(userId: string, limit?: number): Promise<DbArchiveJob[]>;
  getArchiveJobById(id: string): Promise<DbArchiveJob | null>;
  claimNextArchiveJob(): Promise<DbArchiveJob | null>;
  completeArchiveJob(params: {
    id: string;
    blobKey: string;
    sha256: string;
    nonce: string;
    workerPublicKeyHex: string;
    byteLength: number;
    uncompressedBytes: number;
    title: string;
    finalUrl: string;
    compression: 'gzip' | 'none';
    truncatedAssets: number;
  }): Promise<boolean>;
  failArchiveJob(params: {
    id: string;
    errorMessage: string;
    retryable: boolean;
    maxAttempts: number;
  }): Promise<boolean>;
  deleteArchiveJob(userId: string, id: string): Promise<{ deleted: boolean; blobKey: string | null }>;

  wipeAllData(): Promise<void>;
  close(): Promise<void> | void;
}
