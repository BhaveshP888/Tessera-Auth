import type { SyncDelta } from '@tessera/schemas';

export interface DbUser {
  id: string;
  email: string;
  auth_key_hash: string;
  auth_key_salt: string;
  wrapped_master_key: string;
  wrapped_master_key_nonce: string;
  totp_secret: string | null;
  totp_enabled: number | boolean;
  backup_codes: string | null;
  storage_quota_bytes?: number;
  storage_used_bytes?: number;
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

export interface PushDeltasResult {
  startSeq: number | null;
  endSeq: number | null;
  latestSeq: number;
  accepted: number;
  duplicates: number;
  nextCursor: number;
  count: number;
}

export interface PullDeltasResult {
  deltas: SyncDelta[];
  nextCursor: number;
  hasMore: boolean;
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
      status: 'reused';
      userId: string;
    }
  | {
      status: 'invalid' | 'expired';
    };

export interface ITesseraDatabase {
  initTables(): Promise<void>;
  ping(): Promise<boolean>;

  // Users
  createUser(user: {
    id: string;
    email: string;
    authKeyHash: string;
    authKeySalt: string;
    wrappedMasterKey: string;
    wrappedMasterKeyNonce: string;
  }): Promise<DbUser>;
  getUserByEmail(email: string): Promise<DbUser | null>;
  getUserById(id: string): Promise<DbUser | null>;
  updateUser(
    id: string,
    updates: {
      auth_key_hash?: string;
      auth_key_salt?: string;
      wrapped_master_key?: string;
      wrapped_master_key_nonce?: string;
      totp_secret?: string | null;
      totp_enabled?: number | boolean;
      backup_codes?: string | null;
    },
  ): Promise<void>;
  deleteUser(id: string): Promise<void>;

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

  // Per-user Sync Changelog
  appendUserDeltas(userId: string, deltas: SyncDelta[]): Promise<PushDeltasResult>;
  getUserDeltasSince(
    userId: string,
    sinceCursor: number,
    limit?: number,
  ): Promise<PullDeltasResult>;

  // Email OTP Verification (DB fallback when Redis is absent)
  upsertEmailOtp(email: string, otpCodeHash: string, expiresAt: string): Promise<void>;
  getEmailOtp(email: string): Promise<DbEmailOtp | null>;
  incrementOtpAttempts(email: string): Promise<number>;
  deleteEmailOtp(email: string): Promise<void>;

  wipeAllData(): Promise<void>;
  close(): Promise<void> | void;
}
