import { Pool } from 'pg';
import type { SyncDelta } from '@tessera/schemas';
import type {
  ApplyCheckpointResult,
  CreateArchiveJobDbResult,
  CreateMosaicDbResult,
  CreatePendingBlobResult,
  DbArchiveJob,
  DbDevice,
  DbEmailOtp,
  DbMosaic,
  DbSession,
  DbUser,
  DbUserBlob,
  ITesseraDatabase,
  PullDeltasResult,
  PushDeltasResult,
  RotateSessionResult,
} from './types.js';

const DEFAULT_GRACE_WINDOW_MS = 60_000;
const DEFAULT_MAX_SESSIONS_PER_USER = 20;

function toIsoString(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function mapUserRow(row: Record<string, unknown>): DbUser {
  return {
    id: String(row['id']),
    email: String(row['email']),
    username: row['username'] != null ? String(row['username']) : null,
    avatar_url: row['avatar_url'] != null ? String(row['avatar_url']) : null,
    kdf_salt: row['kdf_salt'] != null ? String(row['kdf_salt']) : null,
    kdf_version: row['kdf_version'] !== undefined ? Number(row['kdf_version']) : 1,
    auth_key_hash: String(row['auth_key_hash']),
    auth_key_salt: String(row['auth_key_salt'] ?? ''),
    wrapped_master_key: String(row['wrapped_master_key']),
    wrapped_master_key_nonce: String(row['wrapped_master_key_nonce']),
    totp_secret: row['totp_secret'] != null ? String(row['totp_secret']) : null,
    totp_enabled: Boolean(row['totp_enabled']) ? 1 : 0,
    backup_codes: row['backup_codes'] != null ? String(row['backup_codes']) : null,
    recovery_email: row['recovery_email'] != null ? String(row['recovery_email']) : null,
    recovery_email_verified: Boolean(row['recovery_email_verified']),
    recovery_wrapped_master_key:
      row['recovery_wrapped_master_key'] != null
        ? String(row['recovery_wrapped_master_key'])
        : null,
    recovery_wrapped_master_key_nonce:
      row['recovery_wrapped_master_key_nonce'] != null
        ? String(row['recovery_wrapped_master_key_nonce'])
        : null,
    recovery_key_hash:
      row['recovery_key_hash'] != null ? String(row['recovery_key_hash']) : null,
    recovery_updated_at:
      row['recovery_updated_at'] != null ? toIsoString(row['recovery_updated_at']) : null,
    storage_quota_bytes:
      row['storage_quota_bytes'] !== undefined ? Number(row['storage_quota_bytes']) : undefined,
    storage_used_bytes:
      row['storage_used_bytes'] !== undefined ? Number(row['storage_used_bytes']) : undefined,
    token_version: row['token_version'] !== undefined ? Number(row['token_version']) : 0,
    created_at: toIsoString(row['created_at']),
    updated_at: toIsoString(row['updated_at']),
  };
}

function mapSessionRow(row: Record<string, unknown>): DbSession {
  return {
    id: String(row['id']),
    user_id: String(row['user_id']),
    device_id: String(row['device_id']),
    refresh_token_hash: String(row['refresh_token_hash']),
    previous_token_hash:
      row['previous_token_hash'] != null ? String(row['previous_token_hash']) : null,
    rotated_at: row['rotated_at'] != null ? toIsoString(row['rotated_at']) : null,
    grace_refresh_token:
      row['grace_refresh_token'] != null ? String(row['grace_refresh_token']) : null,
    grace_expires_at:
      row['grace_expires_at'] != null ? toIsoString(row['grace_expires_at']) : null,
    expires_at: toIsoString(row['expires_at']),
    revoked_at: row['revoked_at'] != null ? toIsoString(row['revoked_at']) : null,
    created_at: toIsoString(row['created_at']),
  };
}

/**
 * Adjusts the PostgreSQL connection string so SSL certificates are strictly
 * checked in production (preventing fake-server attacks). Local non-SSL
 * connections can still opt out by including `sslmode=disable`.
 */
function normalizePgConnection(url: string): {
  connectionString: string;
  ssl: false | { rejectUnauthorized: true };
} {
  if (/[?&]sslmode=disable(?:&|$)/i.test(url)) {
    return { connectionString: url, ssl: false };
  }
  const urlWithStrictSsl = url.replace(
    /([?&]sslmode=)(?:prefer|require|verify-ca)(?=&|$)/i,
    '$1verify-full',
  );
  return { connectionString: urlWithStrictSsl, ssl: { rejectUnauthorized: true } };
}

function mapBlobRow(row: Record<string, unknown>): DbUserBlob {
  return {
    blob_key: String(row['blob_key']),
    user_id: row['user_id'] != null ? String(row['user_id']) : '',
    sha256: String(row['sha256']),
    byte_length: Number(row['byte_length']),
    status: String(row['status']) as DbUserBlob['status'],
    created_at: toIsoString(row['created_at']),
    deleted_at: row['deleted_at'] != null ? toIsoString(row['deleted_at']) : null,
  };
}

/**
 * PostgreSQL database wrapper used in production (for example, on Neon).
 * Uses a small connection pool so multiple requests share open connections
 * instead of opening a brand-new network connection on every query.
 */
export class PostgresDatabase implements ITesseraDatabase {
  private readonly pool: Pool;
  private schemaReadyCached = false;

  constructor(connectionString?: string) {
    const url = connectionString || process.env['DATABASE_URL'];
    if (!url) {
      throw new Error('DATABASE_URL is required for PostgresDatabase.');
    }

    const pgConn = normalizePgConnection(url);
    const statementTimeoutMs = Number(process.env['PG_STATEMENT_TIMEOUT_MS'] || 10_000);
    this.pool = new Pool({
      connectionString: pgConn.connectionString,
      max: Number(process.env['PG_POOL_MAX'] || 5),
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: 10_000,
      keepAlive: true,
      statement_timeout: Number.isFinite(statementTimeoutMs) && statementTimeoutMs > 0 ? statementTimeoutMs : 10_000,
      ssl: pgConn.ssl,
    });

    this.pool.on('error', (err) => {
      console.error('[PostgresDatabase Pool Error]:', err.message);
    });
  }

  public async initTables(): Promise<void> {
    // Migrations are executed explicitly via `db:migrate` before boot.
    await this.ping();
  }

  public async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  public async isSchemaReady(): Promise<boolean> {
    if (this.schemaReadyCached) return true;
    try {
      const required = [
        '001_init.sql',
        '002_blobs.sql',
        '003_hardening.sql',
        '004_blob_deletion.sql',
        '005_account_profile_and_recovery.sql',
        '006_mosaics.sql',
        '007_mosaics_visibility.sql',
        '008_archive_jobs.sql',
        '009_user_avatar.sql',
        '010_perf_indexes_and_changelog_bytes.sql',
      ];
      const res = await this.pool.query(
        `SELECT version FROM schema_migrations WHERE version = ANY($1::text[])`,
        [required],
      );
      if (res.rows.length >= required.length) {
        this.schemaReadyCached = true;
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  // --- Users ---

  public async createUser(user: {
    id: string;
    email: string;
    username?: string | null;
    kdfSalt?: string | null;
    kdfVersion?: number;
    authKeyHash: string;
    authKeySalt: string;
    wrappedMasterKey: string;
    wrappedMasterKeyNonce: string;
  }): Promise<DbUser> {
    const res = await this.pool.query(
      `
        INSERT INTO users (
          id, email, username, kdf_salt, kdf_version,
          auth_key_hash, auth_key_salt,
          wrapped_master_key, wrapped_master_key_nonce
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING *
      `,
      [
        user.id,
        user.email.toLowerCase().trim(),
        user.username ? user.username.toLowerCase().trim() : null,
        user.kdfSalt ?? null,
        user.kdfVersion ?? 1,
        user.authKeyHash,
        user.authKeySalt,
        user.wrappedMasterKey,
        user.wrappedMasterKeyNonce,
      ],
    );
    return mapUserRow(res.rows[0]!);
  }

  public async getUserByEmail(email: string): Promise<DbUser | null> {
    const res = await this.pool.query(`SELECT * FROM users WHERE lower(email) = $1`, [
      email.toLowerCase().trim(),
    ]);
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  public async getUserByUsername(username: string): Promise<DbUser | null> {
    const res = await this.pool.query(`SELECT * FROM users WHERE lower(username) = $1`, [
      username.toLowerCase().trim(),
    ]);
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  public async getUserByIdentifier(identifier: string): Promise<DbUser | null> {
    const normalized = identifier.toLowerCase().trim();
    if (!normalized) return null;
    return normalized.includes('@')
      ? this.getUserByEmail(normalized)
      : this.getUserByUsername(normalized);
  }

  public async getUserByRecoveryEmail(email: string): Promise<DbUser | null> {
    const res = await this.pool.query(
      `SELECT * FROM users WHERE lower(recovery_email) = $1 AND recovery_email_verified = TRUE LIMIT 1`,
      [email.toLowerCase().trim()],
    );
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  public async getUserById(id: string): Promise<DbUser | null> {
    const res = await this.pool.query(`SELECT * FROM users WHERE id = $1`, [id]);
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  public async getUserTokenVersion(id: string): Promise<number | null> {
    const res = await this.pool.query(
      `SELECT token_version FROM users WHERE id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return Number(res.rows[0]?.['token_version'] ?? 0);
  }

  public async updateUser(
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
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let idx = 1;

    const push = (col: string, val: unknown) => {
      sets.push(`${col} = $${idx++}`);
      params.push(val);
    };

    if (updates.email !== undefined) push('email', updates.email.toLowerCase().trim());
    if (updates.username !== undefined) {
      push('username', updates.username ? updates.username.toLowerCase().trim() : null);
    }
    if (updates.avatar_url !== undefined) {
      push('avatar_url', updates.avatar_url);
    }
    if (updates.kdf_salt !== undefined) push('kdf_salt', updates.kdf_salt);
    if (updates.kdf_version !== undefined) push('kdf_version', updates.kdf_version);
    if (updates.auth_key_hash !== undefined) push('auth_key_hash', updates.auth_key_hash);
    if (updates.auth_key_salt !== undefined) push('auth_key_salt', updates.auth_key_salt);
    if (updates.wrapped_master_key !== undefined) push('wrapped_master_key', updates.wrapped_master_key);
    if (updates.wrapped_master_key_nonce !== undefined) {
      push('wrapped_master_key_nonce', updates.wrapped_master_key_nonce);
    }
    if (updates.totp_secret !== undefined) push('totp_secret', updates.totp_secret);
    if (updates.totp_enabled !== undefined) push('totp_enabled', Boolean(updates.totp_enabled));
    if (updates.backup_codes !== undefined) push('backup_codes', updates.backup_codes);
    if (updates.recovery_email !== undefined) {
      push('recovery_email', updates.recovery_email ? updates.recovery_email.toLowerCase().trim() : null);
    }
    if (updates.recovery_email_verified !== undefined) {
      push('recovery_email_verified', Boolean(updates.recovery_email_verified));
    }
    if (updates.recovery_wrapped_master_key !== undefined) {
      push('recovery_wrapped_master_key', updates.recovery_wrapped_master_key);
    }
    if (updates.recovery_wrapped_master_key_nonce !== undefined) {
      push('recovery_wrapped_master_key_nonce', updates.recovery_wrapped_master_key_nonce);
    }
    if (updates.recovery_key_hash !== undefined) push('recovery_key_hash', updates.recovery_key_hash);
    if (updates.recovery_updated_at !== undefined) push('recovery_updated_at', updates.recovery_updated_at);

    if (sets.length === 0) return;
    sets.push('updated_at = NOW()');
    params.push(id);

    await this.pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $${idx}`, params);
  }

  public async resetUserVault(id: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM sync_changelog WHERE user_id = $1`, [id]);
      await client.query(`DELETE FROM user_sync_state WHERE user_id = $1`, [id]);
      await client.query(`DELETE FROM sessions WHERE user_id = $1`, [id]);
      await client.query(
        `UPDATE user_blobs SET status = 'deleted', deleted_at = NOW(), user_id = NULL WHERE user_id = $1`,
        [id],
      );
      await client.query(`UPDATE users SET storage_used_bytes = 0, updated_at = NOW() WHERE id = $1`, [id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async deleteUser(id: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Soft-delete blob rows and detach them from the user so R2 GC can remove
      // orphaned objects after the user row is gone.
      await client.query(
        `UPDATE user_blobs SET status = 'deleted', deleted_at = NOW(), user_id = NULL WHERE user_id = $1`,
        [id],
      );
      await client.query(`DELETE FROM users WHERE id = $1`, [id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async incrementTokenVersion(id: string): Promise<number> {
    const res = await this.pool.query(
      `UPDATE users SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1 RETURNING token_version`,
      [id],
    );
    return res.rows[0] ? Number(res.rows[0]['token_version']) : 0;
  }

  // --- Sessions ---

  public async createSession(session: {
    id: string;
    userId: string;
    deviceId: string;
    refreshTokenHash: string;
    expiresAt: string;
    maxActivePerUser?: number;
  }): Promise<DbSession> {
    const maxActive = session.maxActivePerUser ?? DEFAULT_MAX_SESSIONS_PER_USER;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        `
          INSERT INTO sessions (id, user_id, device_id, refresh_token_hash, expires_at)
          VALUES ($1, $2, $3, $4, $5)
          RETURNING *
        `,
        [
          session.id,
          session.userId,
          session.deviceId,
          session.refreshTokenHash,
          session.expiresAt,
        ],
      );

      // Cap active sessions per user, evicting oldest beyond limit
      await client.query(
        `
          DELETE FROM sessions
          WHERE id IN (
            SELECT id FROM sessions
            WHERE user_id = $1 AND revoked_at IS NULL
            ORDER BY created_at DESC
            OFFSET $2
          )
        `,
        [session.userId, maxActive],
      );

      await client.query('COMMIT');
      return mapSessionRow(inserted.rows[0]!);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async getSessionByTokenHash(tokenHash: string): Promise<DbSession | null> {
    const res = await this.pool.query(
      `SELECT * FROM sessions WHERE refresh_token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash],
    );
    return res.rows[0] ? mapSessionRow(res.rows[0]) : null;
  }

  public async rotateSession(params: {
    presentedTokenHash: string;
    newRefreshTokenHash: string;
    newExpiresAt: string;
    graceRefreshTokenEnc?: string | null;
    graceWindowMs?: number;
  }): Promise<RotateSessionResult> {
    const graceWindowMs = params.graceWindowMs ?? DEFAULT_GRACE_WINDOW_MS;
    const graceExpiresAt = new Date(Date.now() + Math.max(0, graceWindowMs)).toISOString();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Check active token match
      const activeRes = await client.query(
        `SELECT * FROM sessions WHERE refresh_token_hash = $1 FOR UPDATE`,
        [params.presentedTokenHash],
      );

      if (activeRes.rows[0]) {
        const session = mapSessionRow(activeRes.rows[0]);
        if (session.revoked_at) {
          await client.query('COMMIT');
          return { status: 'invalid' };
        }
        if (new Date(session.expires_at).getTime() < Date.now()) {
          await client.query(`DELETE FROM sessions WHERE id = $1`, [session.id]);
          await client.query('COMMIT');
          return { status: 'expired' };
        }

        await client.query(
          `
            INSERT INTO session_token_history (token_hash, session_id, user_id)
            VALUES ($1, $2, $3)
            ON CONFLICT (token_hash) DO NOTHING
          `,
          [params.presentedTokenHash, session.id, session.user_id],
        );
        await client.query(
          `
            UPDATE sessions
            SET previous_token_hash = refresh_token_hash,
                refresh_token_hash = $1,
                rotated_at = NOW(),
                expires_at = $2,
                grace_refresh_token = $3,
                grace_expires_at = $4
            WHERE id = $5
          `,
          [
            params.newRefreshTokenHash,
            params.newExpiresAt,
            params.graceRefreshTokenEnc ?? null,
            graceExpiresAt,
            session.id,
          ],
        );
        await client.query('COMMIT');
        return {
          status: 'rotated',
          userId: session.user_id,
          deviceId: session.device_id,
          withinGraceWindow: false,
        };
      }

      // 2. Check previous_token_hash for concurrent same-origin race vs replay theft
      const prevRes = await client.query(
        `SELECT * FROM sessions WHERE previous_token_hash = $1 FOR UPDATE`,
        [params.presentedTokenHash],
      );
      if (prevRes.rows[0]) {
        const prevSession = mapSessionRow(prevRes.rows[0]);
        const rotatedAtMs = prevSession.rotated_at ? new Date(prevSession.rotated_at).getTime() : 0;
        const withinGrace =
          graceWindowMs > 0 && rotatedAtMs > 0 && Date.now() - rotatedAtMs <= graceWindowMs;

        if (withinGrace && !prevSession.revoked_at) {
          await client.query('COMMIT');
          return {
            status: 'grace',
            userId: prevSession.user_id,
            deviceId: prevSession.device_id,
            ...(prevSession.grace_refresh_token
              ? { graceRefreshTokenEnc: prevSession.grace_refresh_token }
              : {}),
          };
        }

        // Replay outside grace window -> revoke ONLY this session so other devices stay logged in.
        await client.query(
          `UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL`,
          [prevSession.id],
        );
        await client.query('COMMIT');
        return { status: 'reused', userId: prevSession.user_id };
      }

      // 3. Older historical token replay -> revoke ONLY the owning session.
      const historyRes = await client.query(
        `SELECT session_id, user_id FROM session_token_history WHERE token_hash = $1`,
        [params.presentedTokenHash],
      );
      if (historyRes.rows[0]) {
        const sessionId = String(historyRes.rows[0]['session_id']);
        const userId = String(historyRes.rows[0]['user_id']);
        await client.query(
          `UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL`,
          [sessionId],
        );
        await client.query('COMMIT');
        return { status: 'reused', userId };
      }

      await client.query('COMMIT');
      return { status: 'invalid' };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM sessions WHERE refresh_token_hash = $1 OR previous_token_hash = $1`,
      [tokenHash],
    );
  }

  public async deleteSessionForDevice(userId: string, deviceId: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM sessions WHERE user_id = $1 AND device_id = $2`,
      [userId, deviceId],
    );
  }

  public async deleteSessionsForUser(userId: string): Promise<void> {
    await this.pool.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
  }

  public async pruneExpiredSessions(): Promise<number> {
    await this.pool.query(
      `UPDATE sessions
       SET grace_refresh_token = NULL, grace_expires_at = NULL
       WHERE grace_expires_at IS NOT NULL AND grace_expires_at < NOW() - INTERVAL '1 day'`,
    );
    await this.pool.query(
      `DELETE FROM session_token_history WHERE rotated_at < NOW() - INTERVAL '30 days'`,
    );
    const res = await this.pool.query(
      `DELETE FROM sessions WHERE expires_at < NOW() - INTERVAL '1 day' OR revoked_at < NOW() - INTERVAL '1 day'`,
    );
    return res.rowCount ?? 0;
  }

  // --- Devices ---

  public async upsertDevice(device: {
    id: string;
    userId: string;
    name: string;
    publicKeyHex?: string | null;
  }): Promise<void> {
    await this.pool.query(
      `
        INSERT INTO devices (user_id, id, name, public_key_hex, last_seen_at)
        VALUES ($1, $2, $3, $4, NOW())
        ON CONFLICT (user_id, id) DO UPDATE SET
          name = EXCLUDED.name,
          public_key_hex = COALESCE(EXCLUDED.public_key_hex, devices.public_key_hex),
          last_seen_at = NOW()
      `,
      [device.userId, device.id, device.name, device.publicKeyHex || null],
    );
  }

  public async listDevicesForUser(userId: string): Promise<DbDevice[]> {
    const res = await this.pool.query(
      `SELECT * FROM devices WHERE user_id = $1 ORDER BY last_seen_at DESC`,
      [userId],
    );
    return res.rows.map((row) => ({
      id: String(row['id']),
      user_id: String(row['user_id']),
      name: String(row['name']),
      public_key_hex: row['public_key_hex'] != null ? String(row['public_key_hex']) : null,
      last_seen_at: toIsoString(row['last_seen_at']),
      created_at: toIsoString(row['created_at']),
    }));
  }

  public async deleteDevice(userId: string, deviceId: string): Promise<void> {
    await this.pool.query(`DELETE FROM devices WHERE user_id = $1 AND id = $2`, [
      userId,
      deviceId,
    ]);
  }

  // --- Atomic Per-User Sync Changelog ---

  public async appendUserDeltas(
    userId: string,
    deltas: SyncDelta[],
  ): Promise<PushDeltasResult> {
    if (deltas.length === 0) {
      return {
        startSeq: null,
        endSeq: null,
        latestSeq: 0,
        accepted: 0,
        duplicates: 0,
        nextCursor: 0,
        count: 0,
      };
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `
          INSERT INTO user_sync_state (user_id, latest_seq)
          VALUES ($1, 0)
          ON CONFLICT (user_id) DO NOTHING
        `,
        [userId],
      );

      const stateRes = await client.query(
        `SELECT latest_seq, changelog_used_bytes FROM user_sync_state WHERE user_id = $1 FOR UPDATE`,
        [userId],
      );
      const currentLatestSeq = Number(stateRes.rows[0]?.['latest_seq'] ?? 0);
      const usedBytes = Number(stateRes.rows[0]?.['changelog_used_bytes'] ?? 0);

      // Deduplicate within batch and against existing delta_ids for this user
      const uniqueBatch: SyncDelta[] = [];
      const seenBatchIds = new Set<string>();
      for (const d of deltas) {
        if (seenBatchIds.has(d.id)) continue;
        seenBatchIds.add(d.id);
        uniqueBatch.push(d);
      }

      const existingRes = await client.query(
        `SELECT delta_id FROM sync_changelog WHERE user_id = $1 AND delta_id = ANY($2::text[])`,
        [userId, uniqueBatch.map((d) => d.id)],
      );
      const existingIds = new Set(existingRes.rows.map((r) => String(r['delta_id'])));

      const newDeltas = uniqueBatch.filter((d) => !existingIds.has(d.id));
      const duplicates = deltas.length - newDeltas.length;

      if (newDeltas.length === 0) {
        await client.query('COMMIT');
        return {
          startSeq: null,
          endSeq: null,
          latestSeq: currentLatestSeq,
          accepted: 0,
          duplicates,
          nextCursor: currentLatestSeq,
          count: 0,
        };
      }

      const startSeq = currentLatestSeq + 1;
      const endSeq = currentLatestSeq + newDeltas.length;

      const seqs: number[] = [];
      const deltaIds: string[] = [];
      const deviceIds: string[] = [];
      const payloads: Buffer[] = [];
      const byteLengths: number[] = [];

      for (let i = 0; i < newDeltas.length; i++) {
        const delta = newDeltas[i]!;
        const buf = Buffer.from(JSON.stringify(delta), 'utf-8');
        seqs.push(startSeq + i);
        deltaIds.push(delta.id);
        deviceIds.push(delta.deviceId);
        payloads.push(buf);
        byteLengths.push(buf.byteLength);
      }

      // Enforce a per-user changelog storage quota using the denormalized counter
      // (avoids an O(N) SUM(byte_length) heap scan while holding the row lock).
      const quotaBytes = Number(process.env['SYNC_CHANGELOG_QUOTA_BYTES'] || 50 * 1024 * 1024);
      const incomingBytes = byteLengths.reduce((sum, n) => sum + n, 0);
      if (usedBytes + incomingBytes > quotaBytes) {
        await client.query('ROLLBACK');
        return {
          startSeq: null,
          endSeq: null,
          latestSeq: currentLatestSeq,
          accepted: 0,
          duplicates,
          nextCursor: currentLatestSeq,
          count: 0,
          quotaExceeded: true,
          quotaBytes,
          usedBytes,
        };
      }

      await client.query(
        `
          INSERT INTO sync_changelog (user_id, seq, delta_id, device_id, payload, byte_length)
          SELECT $1, u.seq, u.delta_id, u.device_id, u.payload, u.byte_length
          FROM UNNEST($2::bigint[], $3::text[], $4::text[], $5::bytea[], $6::int[])
            AS u(seq, delta_id, device_id, payload, byte_length)
          ON CONFLICT (user_id, delta_id) DO NOTHING
        `,
        [userId, seqs, deltaIds, deviceIds, payloads, byteLengths],
      );

      await client.query(
        `
          UPDATE user_sync_state
          SET latest_seq = $2,
              changelog_used_bytes = changelog_used_bytes + $3,
              updated_at = NOW()
          WHERE user_id = $1
        `,
        [userId, endSeq, incomingBytes],
      );

      await client.query('COMMIT');
      return {
        startSeq,
        endSeq,
        latestSeq: endSeq,
        accepted: newDeltas.length,
        duplicates,
        nextCursor: endSeq,
        count: newDeltas.length,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async getUserDeltasSince(
    userId: string,
    sinceCursor: number,
    limit = 100,
  ): Promise<PullDeltasResult> {
    const stateRes = await this.pool.query(
      `SELECT latest_seq, min_retained_seq, snapshot_key, snapshot_seq FROM user_sync_state WHERE user_id = $1`,
      [userId],
    );
    const stateRow = stateRes.rows[0];
    const latestSeq = Number(stateRow?.['latest_seq'] ?? 0);
    if (stateRow) {
      const minRetainedSeq = Number(stateRow['min_retained_seq'] ?? 0);
      if (minRetainedSeq > 1 && sinceCursor < minRetainedSeq - 1) {
        return {
          deltas: [],
          nextCursor: Number(stateRow['snapshot_seq'] ?? minRetainedSeq),
          hasMore: false,
          latestSeq,
          resetRequired: true,
          ...(stateRow['snapshot_key'] != null
            ? { snapshotKey: String(stateRow['snapshot_key']) }
            : {}),
          snapshotSeq: Number(stateRow['snapshot_seq'] ?? minRetainedSeq),
        };
      }
    }

    if (!stateRow || sinceCursor >= latestSeq) {
      return {
        deltas: [],
        nextCursor: sinceCursor,
        hasMore: false,
        latestSeq,
      };
    }

    const res = await this.pool.query(
      `
        SELECT seq, payload FROM sync_changelog
        WHERE user_id = $1 AND seq > $2
        ORDER BY seq ASC
        LIMIT $3
      `,
      [userId, sinceCursor, limit + 1],
    );

    const hasMore = res.rows.length > limit;
    const sliced = res.rows.slice(0, limit);
    const nextCursor =
      sliced.length > 0 ? Number(sliced[sliced.length - 1]!['seq']) : sinceCursor;

    const deltas = sliced.map((row) => {
      const buf = row['payload'] as Buffer;
      return JSON.parse(buf.toString('utf-8')) as SyncDelta;
    });

    return {
      deltas,
      nextCursor,
      hasMore,
      latestSeq,
    };
  }

  public async applySyncCheckpoint(params: {
    userId: string;
    snapshotKey: string;
    snapshotSeq: number;
    keepTail?: number;
  }): Promise<ApplyCheckpointResult> {
    const keepTail = Math.max(0, params.keepTail ?? 200);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const stateRes = await client.query(
        `SELECT latest_seq, min_retained_seq, snapshot_seq, snapshot_key FROM user_sync_state WHERE user_id = $1 FOR UPDATE`,
        [params.userId],
      );
      const latestSeq = Number(stateRes.rows[0]?.['latest_seq'] ?? 0);
      const currentSnapshotSeq = Number(stateRes.rows[0]?.['snapshot_seq'] ?? 0);
      const previousSnapshotKey =
        stateRes.rows[0]?.['snapshot_key'] != null
          ? String(stateRes.rows[0]['snapshot_key'])
          : null;
      if (params.snapshotSeq > latestSeq) {
        await client.query('ROLLBACK');
        return { ok: false, error: 'snapshotSeq exceeds latest_seq' };
      }
      if (params.snapshotSeq < currentSnapshotSeq) {
        await client.query('ROLLBACK');
        return { ok: false, error: 'snapshotSeq is older than the current checkpoint' };
      }

      const minRetainedSeq = Math.max(
        Number(stateRes.rows[0]?.['min_retained_seq'] ?? 0),
        Math.max(0, params.snapshotSeq - keepTail),
      );
      await client.query(
        `
          UPDATE user_sync_state
          SET snapshot_key = $2,
              snapshot_seq = $3,
              min_retained_seq = $4,
              updated_at = NOW()
          WHERE user_id = $1
        `,
        [params.userId, params.snapshotKey, params.snapshotSeq, minRetainedSeq],
      );

      // Mark superseded snapshot deleted with a 24h GC grace window so in-flight
      // downloads referencing the previous snapshot finish cleanly.
      if (previousSnapshotKey && previousSnapshotKey !== params.snapshotKey) {
        await client.query(
          `
            UPDATE user_blobs
            SET status = 'deleted', deleted_at = NOW()
            WHERE user_id = $1 AND blob_key = $2 AND status != 'deleted'
          `,
          [params.userId, previousSnapshotKey],
        );
      }

      const delRes = await client.query(
        `WITH deleted AS (
           DELETE FROM sync_changelog WHERE user_id = $1 AND seq < $2 RETURNING byte_length
         )
         SELECT COUNT(*)::int AS cnt, COALESCE(SUM(byte_length), 0)::bigint AS freed FROM deleted`,
        [params.userId, minRetainedSeq],
      );
      const prunedCount = Number(delRes.rows[0]?.['cnt'] ?? 0);
      const freedBytes = Number(delRes.rows[0]?.['freed'] ?? 0);
      if (freedBytes > 0) {
        await client.query(
          `UPDATE user_sync_state
           SET changelog_used_bytes = GREATEST(0, changelog_used_bytes - $2)
           WHERE user_id = $1`,
          [params.userId, freedBytes],
        );
      }

      await client.query('COMMIT');
      return {
        ok: true,
        minRetainedSeq,
        prunedCount,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // --- Encrypted Blob Tracking & Quotas ---

  public async createPendingBlob(params: {
    blobKey: string;
    userId: string;
    sha256: string;
    byteLength: number;
  }): Promise<CreatePendingBlobResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const userRes = await client.query(
        `SELECT storage_quota_bytes, storage_used_bytes FROM users WHERE id = $1 FOR UPDATE`,
        [params.userId],
      );
      if (!userRes.rows[0]) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'user_not_found' };
      }
      const quotaBytes = Number(userRes.rows[0]['storage_quota_bytes'] ?? 10_485_760);
      const usedBytes = Number(userRes.rows[0]['storage_used_bytes'] ?? 0);

      const pendingRes = await client.query(
        `SELECT COALESCE(SUM(byte_length), 0) AS pending_bytes FROM user_blobs WHERE user_id = $1 AND status = 'pending'`,
        [params.userId],
      );
      const pendingBytes = Number(pendingRes.rows[0]?.['pending_bytes'] ?? 0);

      if (usedBytes + pendingBytes + params.byteLength > quotaBytes) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          reason: 'quota_exceeded',
          quotaBytes,
          usedBytes: usedBytes + pendingBytes,
        };
      }

      await client.query(
        `
          INSERT INTO user_blobs (blob_key, user_id, sha256, byte_length, status)
          VALUES ($1, $2, $3, $4, 'pending')
        `,
        [params.blobKey, params.userId, params.sha256, params.byteLength],
      );
      await client.query('COMMIT');
      return { ok: true };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async commitBlobs(userId: string, blobKeys: string[]): Promise<number> {
    if (blobKeys.length === 0) return 0;
    const uniqueKeys = Array.from(new Set(blobKeys));
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query(
        `
          UPDATE user_blobs
          SET status = 'committed'
          WHERE user_id = $1 AND blob_key = ANY($2::text[]) AND status = 'pending'
          RETURNING byte_length
        `,
        [userId, uniqueKeys],
      );
      let addedBytes = 0;
      for (const row of updated.rows) {
        addedBytes += Number(row['byte_length'] ?? 0);
      }
      if (addedBytes > 0) {
        await client.query(
          `UPDATE users SET storage_used_bytes = storage_used_bytes + $2, updated_at = NOW() WHERE id = $1`,
          [userId, addedBytes],
        );
      }
      await client.query('COMMIT');
      return updated.rowCount ?? 0;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async verifyOwnedBlobs(userId: string, blobKeys: string[]): Promise<string[]> {
    if (blobKeys.length === 0) return [];
    const uniqueKeys = Array.from(new Set(blobKeys));
    const res = await this.pool.query(
      `
        SELECT blob_key FROM user_blobs
        WHERE user_id = $1 AND blob_key = ANY($2::text[]) AND status IN ('committed', 'pending')
      `,
      [userId, uniqueKeys],
    );
    return res.rows.map((r) => String(r['blob_key']));
  }

  public async getBlobsByKeys(userId: string, blobKeys: string[]): Promise<DbUserBlob[]> {
    if (blobKeys.length === 0) return [];
    const uniqueKeys = Array.from(new Set(blobKeys));
    const res = await this.pool.query(
      `SELECT * FROM user_blobs WHERE user_id = $1 AND blob_key = ANY($2::text[])`,
      [userId, uniqueKeys],
    );
    return res.rows.map(mapBlobRow);
  }

  public async markBlobsDeleted(userId: string, blobKeys: string[]): Promise<number> {
    if (blobKeys.length === 0) return 0;
    const uniqueKeys = Array.from(new Set(blobKeys));
    const res = await this.pool.query(
      `
        UPDATE user_blobs
        SET status = 'deleted', deleted_at = NOW()
        WHERE user_id = $1 AND blob_key = ANY($2::text[]) AND status != 'deleted'
      `,
      [userId, uniqueKeys],
    );
    return res.rowCount ?? 0;
  }

  public async listExpiredOrDeletedBlobs(
    pendingCutoffIso: string,
    deletedCutoffIso: string,
    limit = 100,
  ): Promise<DbUserBlob[]> {
    const res = await this.pool.query(
      `
        SELECT * FROM user_blobs
        WHERE (status = 'pending' AND created_at < $1)
           OR (status = 'deleted' AND deleted_at < $2)
        ORDER BY created_at ASC
        LIMIT $3
      `,
      [pendingCutoffIso, deletedCutoffIso, limit],
    );
    return res.rows.map(mapBlobRow);
  }

  public async finalizeBlobGc(blobKeys: string[]): Promise<number> {
    if (blobKeys.length === 0) return 0;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const deleted = await client.query(
        `
          DELETE FROM user_blobs
          WHERE blob_key = ANY($1::text[])
            AND status IN ('pending', 'deleted')
          RETURNING user_id, byte_length, status
        `,
        [blobKeys],
      );
      const decrements = new Map<string, number>();
      for (const row of deleted.rows) {
        if (row['status'] === 'committed' || row['status'] === 'deleted') {
          const uid = row['user_id'] != null ? String(row['user_id']) : '';
          if (!uid) continue;
          decrements.set(uid, (decrements.get(uid) ?? 0) + Number(row['byte_length'] ?? 0));
        }
      }
      for (const [uid, bytes] of decrements.entries()) {
        if (bytes > 0) {
          await client.query(
            `UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes - $2) WHERE id = $1`,
            [uid, bytes],
          );
        }
      }
      await client.query('COMMIT');
      return deleted.rowCount ?? 0;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // --- Email OTP Verification ---

  public async upsertEmailOtp(email: string, otpCodeHash: string, expiresAt: string): Promise<void> {
    const normalized = email.toLowerCase().trim();
    await this.pool.query(
      `
        INSERT INTO email_verifications (email, otp_code_hash, attempts, expires_at, last_sent_at)
        VALUES ($1, $2, 0, $3, NOW())
        ON CONFLICT (email) DO UPDATE SET
          otp_code_hash = EXCLUDED.otp_code_hash,
          attempts = 0,
          expires_at = EXCLUDED.expires_at,
          last_sent_at = NOW()
      `,
      [normalized, otpCodeHash, expiresAt],
    );
  }

  public async getEmailOtp(email: string): Promise<DbEmailOtp | null> {
    const res = await this.pool.query(`SELECT * FROM email_verifications WHERE email = $1`, [
      email.toLowerCase().trim(),
    ]);
    if (!res.rows[0]) return null;
    const r = res.rows[0];
    return {
      email: String(r['email']),
      otp_code_hash: String(r['otp_code_hash']),
      attempts: Number(r['attempts']),
      expires_at: toIsoString(r['expires_at']),
      last_sent_at: toIsoString(r['last_sent_at']),
      created_at: toIsoString(r['created_at']),
    };
  }

  public async incrementOtpAttempts(email: string): Promise<number> {
    const res = await this.pool.query(
      `UPDATE email_verifications SET attempts = attempts + 1 WHERE email = $1 RETURNING attempts`,
      [email.toLowerCase().trim()],
    );
    return res.rows[0] ? Number(res.rows[0]['attempts']) : 0;
  }

  public async deleteEmailOtp(email: string): Promise<void> {
    await this.pool.query(`DELETE FROM email_verifications WHERE email = $1`, [
      email.toLowerCase().trim(),
    ]);
  }

  public async createMosaic(params: {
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
  }): Promise<CreateMosaicDbResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const userRes = await client.query(
        `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
        [params.userId],
      );
      if (userRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'user_not_found' };
      }

      const activeRes = await client.query(
        `
          SELECT COUNT(*)::int AS active_count
          FROM mosaics
          WHERE user_id = $1
            AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > NOW())
        `,
        [params.userId],
      );
      const activeCount = Number(activeRes.rows[0]?.['active_count'] ?? 0);
      if (activeCount >= params.maxActivePerUser) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'limit_exceeded' };
      }

      const existing = await client.query(`SELECT 1 FROM mosaics WHERE id = $1`, [params.id]);
      if (existing.rows.length > 0) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'id_conflict' };
      }

      const inserted = await client.query(
        `
          INSERT INTO mosaics (
            id, user_id, visibility, ciphertext, nonce,
            owner_meta_ciphertext, owner_meta_nonce,
            byte_length, expires_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          RETURNING *
        `,
        [
          params.id,
          params.userId,
          params.visibility,
          params.ciphertext,
          params.nonce,
          params.ownerMetaCiphertext,
          params.ownerMetaNonce,
          params.byteLength,
          params.expiresAt,
        ],
      );
      await client.query('COMMIT');
      const r = inserted.rows[0]!;
      return {
        ok: true,
        mosaic: {
          id: String(r['id']),
          user_id: String(r['user_id']),
          visibility: r['visibility'] === 'public' ? 'public' : 'private',
          ciphertext: r['ciphertext'] != null ? String(r['ciphertext']) : null,
          nonce: r['nonce'] != null ? String(r['nonce']) : null,
          owner_meta_ciphertext:
            r['owner_meta_ciphertext'] != null ? String(r['owner_meta_ciphertext']) : null,
          owner_meta_nonce:
            r['owner_meta_nonce'] != null ? String(r['owner_meta_nonce']) : null,
          byte_length: Number(r['byte_length']),
          blob_key: r['blob_key'] != null ? String(r['blob_key']) : null,
          expires_at: r['expires_at'] != null ? toIsoString(r['expires_at']) : null,
          revoked_at: r['revoked_at'] != null ? toIsoString(r['revoked_at']) : null,
          created_at: toIsoString(r['created_at']),
        },
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  public async listMosaicsForUser(userId: string, limit = 100): Promise<DbMosaic[]> {
    const safeLimit = Math.max(1, Math.min(limit, 200));
    const res = await this.pool.query(
      `
        SELECT id, user_id, visibility, owner_meta_ciphertext, owner_meta_nonce,
               byte_length, blob_key, expires_at, revoked_at, created_at
        FROM mosaics
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT $2
      `,
      [userId, safeLimit],
    );
    return res.rows.map((r) => ({
      id: String(r['id']),
      user_id: String(r['user_id']),
      visibility: r['visibility'] === 'public' ? 'public' : 'private',
      ciphertext: null,
      nonce: null,
      owner_meta_ciphertext:
        r['owner_meta_ciphertext'] != null ? String(r['owner_meta_ciphertext']) : null,
      owner_meta_nonce:
        r['owner_meta_nonce'] != null ? String(r['owner_meta_nonce']) : null,
      byte_length: Number(r['byte_length']),
      blob_key: r['blob_key'] != null ? String(r['blob_key']) : null,
      expires_at: r['expires_at'] != null ? toIsoString(r['expires_at']) : null,
      revoked_at: r['revoked_at'] != null ? toIsoString(r['revoked_at']) : null,
      created_at: toIsoString(r['created_at']),
    }));
  }

  public async getMosaicById(id: string): Promise<DbMosaic | null> {
    const res = await this.pool.query(`SELECT * FROM mosaics WHERE id = $1`, [id]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r['id']),
      user_id: String(r['user_id']),
      visibility: r['visibility'] === 'public' ? 'public' : 'private',
      ciphertext: r['ciphertext'] != null ? String(r['ciphertext']) : null,
      nonce: r['nonce'] != null ? String(r['nonce']) : null,
      owner_meta_ciphertext:
        r['owner_meta_ciphertext'] != null ? String(r['owner_meta_ciphertext']) : null,
      owner_meta_nonce:
        r['owner_meta_nonce'] != null ? String(r['owner_meta_nonce']) : null,
      byte_length: Number(r['byte_length']),
      blob_key: r['blob_key'] != null ? String(r['blob_key']) : null,
      expires_at: r['expires_at'] != null ? toIsoString(r['expires_at']) : null,
      revoked_at: r['revoked_at'] != null ? toIsoString(r['revoked_at']) : null,
      created_at: toIsoString(r['created_at']),
    };
  }

  public async updateMosaic(params: {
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
  > {
    const existing = await this.pool.query(
      `SELECT revoked_at, expires_at, byte_length, visibility, ciphertext, nonce, owner_meta_ciphertext, owner_meta_nonce FROM mosaics WHERE id = $1 AND user_id = $2`,
      [params.id, params.userId],
    );
    const row = existing.rows[0];
    if (!row) return { ok: false, reason: 'not_found' };
    if (
      row['revoked_at'] != null ||
      (row['expires_at'] != null && Date.parse(toIsoString(row['expires_at'])) <= Date.now())
    ) {
      return { ok: false, reason: 'gone' };
    }
    const nextCiphertext = params.ciphertext ?? row['ciphertext'];
    const nextNonce = params.nonce ?? row['nonce'];
    const nextOwnerMeta = params.ownerMetaCiphertext ?? row['owner_meta_ciphertext'];
    const nextOwnerNonce = params.ownerMetaNonce ?? row['owner_meta_nonce'];
    const nextByteLength = params.byteLength ?? Number(row['byte_length']);
    const nextVisibility: 'private' | 'public' =
      params.visibility ?? (row['visibility'] === 'public' ? 'public' : 'private');
    const nextExpiresAt =
      params.expiresAt !== undefined
        ? params.expiresAt
        : row['expires_at'] != null
          ? toIsoString(row['expires_at'])
          : null;

    const updated = await this.pool.query(
      `
        UPDATE mosaics
        SET ciphertext = $1,
            nonce = $2,
            owner_meta_ciphertext = $3,
            owner_meta_nonce = $4,
            byte_length = $5,
            visibility = $6,
            expires_at = $7
        WHERE id = $8 AND user_id = $9 AND revoked_at IS NULL
        RETURNING byte_length, visibility, expires_at
      `,
      [
        nextCiphertext,
        nextNonce,
        nextOwnerMeta,
        nextOwnerNonce,
        nextByteLength,
        nextVisibility,
        nextExpiresAt,
        params.id,
        params.userId,
      ],
    );
    if (updated.rows.length === 0) return { ok: false, reason: 'gone' };
    const u = updated.rows[0]!;
    return {
      ok: true,
      byteLength: Number(u['byte_length']),
      visibility: u['visibility'] === 'public' ? 'public' : 'private',
      expiresAt: u['expires_at'] != null ? toIsoString(u['expires_at']) : null,
    };
  }

  public async revokeMosaic(
    userId: string,
    id: string,
  ): Promise<{ revoked: boolean; blobKey: string | null }> {
    const res = await this.pool.query(
      `
        UPDATE mosaics
        SET ciphertext = NULL,
            nonce = NULL,
            owner_meta_ciphertext = NULL,
            owner_meta_nonce = NULL,
            revoked_at = COALESCE(revoked_at, NOW())
        WHERE id = $1 AND user_id = $2
        RETURNING blob_key
      `,
      [id, userId],
    );
    if (res.rows.length === 0) {
      return { revoked: false, blobKey: null };
    }
    const blobKey = res.rows[0]?.['blob_key'];
    return { revoked: true, blobKey: blobKey != null ? String(blobKey) : null };
  }

  private mapArchiveJobRow(row: Record<string, unknown>): DbArchiveJob {
    return {
      id: String(row['id']),
      user_id: String(row['user_id']),
      bookmark_id: String(row['bookmark_id']),
      url: String(row['url'] ?? ''),
      recipient_public_key_hex: String(row['recipient_public_key_hex']),
      status: String(row['status']) as DbArchiveJob['status'],
      attempts: Number(row['attempts'] ?? 0),
      blob_key: row['blob_key'] != null ? String(row['blob_key']) : null,
      sha256: row['sha256'] != null ? String(row['sha256']) : null,
      nonce: row['nonce'] != null ? String(row['nonce']) : null,
      worker_public_key_hex:
        row['worker_public_key_hex'] != null ? String(row['worker_public_key_hex']) : null,
      byte_length: row['byte_length'] != null ? Number(row['byte_length']) : null,
      uncompressed_bytes:
        row['uncompressed_bytes'] != null ? Number(row['uncompressed_bytes']) : null,
      title: row['title'] != null ? String(row['title']) : null,
      final_url: row['final_url'] != null ? String(row['final_url']) : null,
      compression:
        row['compression'] === 'gzip' || row['compression'] === 'none'
          ? row['compression']
          : null,
      truncated_assets: Number(row['truncated_assets'] ?? 0),
      error_message: row['error_message'] != null ? String(row['error_message']) : null,
      created_at: toIsoString(row['created_at']),
      updated_at: toIsoString(row['updated_at']),
      completed_at: row['completed_at'] != null ? toIsoString(row['completed_at']) : null,
    };
  }

  public async createArchiveJob(params: {
    id: string;
    userId: string;
    bookmarkId: string;
    url: string;
    recipientPublicKeyHex: string;
    maxActivePerUser: number;
  }): Promise<CreateArchiveJobDbResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const userCheck = await client.query(`SELECT id FROM users WHERE id = $1`, [params.userId]);
      if (userCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'user_not_found' };
      }
      const activeCount = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM archive_jobs WHERE user_id = $1 AND status IN ('queued', 'processing')`,
        [params.userId],
      );
      if (Number(activeCount.rows[0]?.['cnt'] ?? 0) >= params.maxActivePerUser) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'limit_exceeded' };
      }
      const inserted = await client.query(
        `
          INSERT INTO archive_jobs (
            id, user_id, bookmark_id, url, recipient_public_key_hex,
            status, attempts, truncated_assets, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, 'queued', 0, 0, NOW(), NOW())
          ON CONFLICT (id) DO NOTHING
          RETURNING *
        `,
        [params.id, params.userId, params.bookmarkId, params.url, params.recipientPublicKeyHex],
      );
      if (inserted.rows.length === 0) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'id_conflict' };
      }
      await client.query('COMMIT');
      return { ok: true, job: this.mapArchiveJobRow(inserted.rows[0] as Record<string, unknown>) };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async listArchiveJobsForUser(userId: string, limit = 50): Promise<DbArchiveJob[]> {
    const res = await this.pool.query(
      `
        SELECT * FROM archive_jobs
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT $2
      `,
      [userId, Math.max(1, Math.min(100, limit))],
    );
    return res.rows.map((r) => this.mapArchiveJobRow(r as Record<string, unknown>));
  }

  public async getArchiveJobById(id: string): Promise<DbArchiveJob | null> {
    const res = await this.pool.query(`SELECT * FROM archive_jobs WHERE id = $1`, [id]);
    if (res.rows.length === 0) return null;
    return this.mapArchiveJobRow(res.rows[0] as Record<string, unknown>);
  }

  public async claimNextArchiveJob(): Promise<DbArchiveJob | null> {
    const res = await this.pool.query(`
      UPDATE archive_jobs
      SET status = 'processing', attempts = attempts + 1, updated_at = NOW()
      WHERE id = (
        SELECT id FROM archive_jobs
        WHERE status = 'queued'
        ORDER BY created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING *
    `);
    if (res.rows.length === 0) return null;
    return this.mapArchiveJobRow(res.rows[0] as Record<string, unknown>);
  }

  public async completeArchiveJob(params: {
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
  }): Promise<boolean> {
    const res = await this.pool.query(
      `
        UPDATE archive_jobs
        SET status = 'completed',
            url = '',
            blob_key = $2,
            sha256 = $3,
            nonce = $4,
            worker_public_key_hex = $5,
            byte_length = $6,
            uncompressed_bytes = $7,
            title = $8,
            final_url = $9,
            compression = $10,
            truncated_assets = $11,
            error_message = NULL,
            updated_at = NOW(),
            completed_at = NOW()
        WHERE id = $1 AND status = 'processing'
      `,
      [
        params.id,
        params.blobKey,
        params.sha256,
        params.nonce,
        params.workerPublicKeyHex,
        params.byteLength,
        params.uncompressedBytes,
        params.title,
        params.finalUrl,
        params.compression,
        params.truncatedAssets,
      ],
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async failArchiveJob(params: {
    id: string;
    errorMessage: string;
    retryable: boolean;
    maxAttempts: number;
  }): Promise<boolean> {
    const existing = await this.getArchiveJobById(params.id);
    if (!existing || existing.status !== 'processing') return false;
    const shouldRetry = params.retryable && existing.attempts < params.maxAttempts;
    const res = await this.pool.query(
      `
        UPDATE archive_jobs
        SET status = $2,
            url = CASE WHEN $2 = 'queued' THEN url ELSE '' END,
            error_message = $3,
            updated_at = NOW()
        WHERE id = $1 AND status = 'processing'
      `,
      [params.id, shouldRetry ? 'queued' : 'failed', params.errorMessage.slice(0, 256)],
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async deleteArchiveJob(
    userId: string,
    id: string,
  ): Promise<{ deleted: boolean; blobKey: string | null }> {
    const res = await this.pool.query(
      `DELETE FROM archive_jobs WHERE id = $1 AND user_id = $2 RETURNING blob_key`,
      [id, userId],
    );
    if (res.rows.length === 0) return { deleted: false, blobKey: null };
    const blobKey = res.rows[0]?.['blob_key'];
    return { deleted: true, blobKey: blobKey != null ? String(blobKey) : null };
  }

  public async wipeAllData(): Promise<void> {
    await this.pool.query(
      `TRUNCATE TABLE email_verifications, archive_jobs, mosaics, user_blobs, sync_changelog, user_sync_state, devices, session_token_history, sessions, users CASCADE`,
    );
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }
}
