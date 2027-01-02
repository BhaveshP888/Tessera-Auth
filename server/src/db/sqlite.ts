import { createClient as createWebClient, type Client } from '@libsql/client/web';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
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

export type { DbDevice, DbEmailOtp, DbSession, DbUser };

const require = createRequire(import.meta.url);
const DEFAULT_GRACE_WINDOW_MS = 60_000;
const DEFAULT_MAX_SESSIONS_PER_USER = 20;

export interface StoredUserDeltaEntry {
  cursor: number;
  userId: string;
  delta: SyncDelta;
  receivedAt: string;
}

export class TesseraDatabase implements ITesseraDatabase {
  private client: Client;
  private initPromise: Promise<void> | null = null;
  private appendDeltaChain: Promise<unknown> = Promise.resolve();

  constructor(connectionUrlOrPath?: string, authToken?: string) {
    let url = connectionUrlOrPath;
    const token = authToken || process.env['TURSO_AUTH_TOKEN'];

    if (!url) {
      if (process.env['TURSO_DATABASE_URL']) {
        url = process.env['TURSO_DATABASE_URL'];
      } else {
        const dataDir =
          process.env['DATA_DIR'] ||
          (process.env['VERCEL']
            ? path.join(os.tmpdir(), 'tessera-data')
            : path.resolve(process.cwd(), 'data'));
        if (!fs.existsSync(dataDir)) {
          try {
            fs.mkdirSync(dataDir, { recursive: true });
          } catch {}
        }
        url = `file:${path.join(dataDir, 'tessera.sqlite3')}`;
      }
    } else if (url === ':memory:') {
      url = ':memory:';
    } else if (
      !url.startsWith('file:') &&
      !url.startsWith('libsql:') &&
      !url.startsWith('http:') &&
      !url.startsWith('https:')
    ) {
      url = `file:${path.resolve(url)}`;
    }

    if (url.startsWith('libsql:') || url.startsWith('http:') || url.startsWith('https:')) {
      this.client = createWebClient({
        url,
        authToken: token,
      }) as unknown as Client;
    } else {
      try {
        const { createClient } = require('@libsql/client');
        this.client = createClient({
          url,
          authToken: token,
        });
      } catch (err) {
        console.warn('[Tessera DB Warning] Local sqlite initialization failed (expected on Vercel without TURSO_DATABASE_URL):', (err as Error).message);
        this.client = createWebClient({
          url: 'https://placeholder.turso.io',
          authToken: 'placeholder',
        }) as unknown as Client;
      }
    }
  }

  public async initTables(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        // Enforce foreign key constraints
        try {
          await this.client.execute('PRAGMA foreign_keys = ON;');
        } catch {}

        await this.client.execute(`
          CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            username TEXT,
            avatar_url TEXT,
            kdf_salt TEXT,
            kdf_version INTEGER NOT NULL DEFAULT 1,
            auth_key_hash TEXT NOT NULL,
            auth_key_salt TEXT NOT NULL,
            wrapped_master_key TEXT NOT NULL,
            wrapped_master_key_nonce TEXT NOT NULL,
            totp_secret TEXT,
            totp_enabled INTEGER NOT NULL DEFAULT 0,
            backup_codes TEXT,
            recovery_email TEXT,
            recovery_email_verified INTEGER NOT NULL DEFAULT 0,
            recovery_wrapped_master_key TEXT,
            recovery_wrapped_master_key_nonce TEXT,
            recovery_key_hash TEXT,
            recovery_updated_at TEXT,
            storage_quota_bytes INTEGER NOT NULL DEFAULT 10485760,
            storage_used_bytes INTEGER NOT NULL DEFAULT 0,
            token_version INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `);

        // Best-effort upgrades for pre-existing local SQLite databases.
        const ensureColumn = async (table: string, column: string, definition: string) => {
          try {
            await this.client.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
          } catch {
            // Column already exists
          }
        };
        await ensureColumn('users', 'token_version', 'INTEGER NOT NULL DEFAULT 0');
        await ensureColumn('users', 'username', 'TEXT');
        await ensureColumn('users', 'avatar_url', 'TEXT');
        await ensureColumn('users', 'kdf_salt', 'TEXT');
        await ensureColumn('users', 'kdf_version', 'INTEGER NOT NULL DEFAULT 1');
        await ensureColumn('users', 'recovery_email', 'TEXT');
        await ensureColumn('users', 'recovery_email_verified', 'INTEGER NOT NULL DEFAULT 0');
        await ensureColumn('users', 'recovery_wrapped_master_key', 'TEXT');
        await ensureColumn('users', 'recovery_wrapped_master_key_nonce', 'TEXT');
        await ensureColumn('users', 'recovery_key_hash', 'TEXT');
        await ensureColumn('users', 'recovery_updated_at', 'TEXT');
        await ensureColumn('sessions', 'grace_refresh_token', 'TEXT');
        await ensureColumn('sessions', 'grace_expires_at', 'TEXT');
        await ensureColumn('sync_changelog', 'byte_length', 'INTEGER NOT NULL DEFAULT 0');

        await this.client.execute(`CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);`);
        await this.client.execute(
          `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users(lower(username)) WHERE username IS NOT NULL;`,
        );

        await this.client.execute(`
          CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            device_id TEXT NOT NULL,
            refresh_token_hash TEXT NOT NULL UNIQUE,
            previous_token_hash TEXT,
            rotated_at TEXT,
            grace_refresh_token TEXT,
            grace_expires_at TEXT,
            expires_at TEXT NOT NULL,
            revoked_at TEXT,
            created_at TEXT NOT NULL
          );
        `);

        await this.client.execute(`CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(refresh_token_hash);`);
        await this.client.execute(`CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);`);

        await this.client.execute(`
          CREATE TABLE IF NOT EXISTS session_token_history (
            token_hash TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            rotated_at TEXT NOT NULL
          );
        `);
        await this.client.execute(
          `CREATE INDEX IF NOT EXISTS idx_session_token_history_user ON session_token_history(user_id);`,
        );
        await this.client.execute(
          `CREATE INDEX IF NOT EXISTS idx_session_token_history_session ON session_token_history(session_id);`,
        );

        await this.client.execute(`
          CREATE TABLE IF NOT EXISTS devices (
            id TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            public_key_hex TEXT,
            last_seen_at TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY (user_id, id)
          );
        `);

        await this.client.execute(`
          CREATE TABLE IF NOT EXISTS user_sync_state (
            user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            latest_seq INTEGER NOT NULL DEFAULT 0,
            min_retained_seq INTEGER NOT NULL DEFAULT 0,
            snapshot_key TEXT,
            snapshot_seq INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
          );
        `);

        await this.client.execute(`
          CREATE TABLE IF NOT EXISTS sync_changelog (
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            seq INTEGER NOT NULL,
            delta_id TEXT NOT NULL,
            device_id TEXT NOT NULL,
            delta TEXT NOT NULL,
            byte_length INTEGER NOT NULL DEFAULT 0,
            received_at TEXT NOT NULL,
            PRIMARY KEY (user_id, seq),
            UNIQUE (user_id, delta_id)
          );
        `);

        await this.client.execute(`
          CREATE TABLE IF NOT EXISTS email_verifications (
            email TEXT PRIMARY KEY,
            otp_code_hash TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            expires_at TEXT NOT NULL,
            last_sent_at TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
        `);

        await this.client.execute(
          `CREATE INDEX IF NOT EXISTS idx_email_verifications_expiry ON email_verifications(expires_at);`,
        );

        await this.client.execute(`
          CREATE TABLE IF NOT EXISTS user_blobs (
            blob_key TEXT PRIMARY KEY,
            user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
            sha256 TEXT NOT NULL,
            byte_length INTEGER NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('pending', 'committed', 'deleted')),
            created_at TEXT NOT NULL,
            deleted_at TEXT
          );
        `);

        await this.client.execute(`
          CREATE TABLE IF NOT EXISTS mosaics (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            visibility TEXT NOT NULL DEFAULT 'private',
            ciphertext TEXT,
            nonce TEXT,
            owner_meta_ciphertext TEXT,
            owner_meta_nonce TEXT,
            byte_length INTEGER NOT NULL,
            blob_key TEXT,
            expires_at TEXT,
            revoked_at TEXT,
            created_at TEXT NOT NULL
          );
        `);

        try {
          await this.client.execute(
            `ALTER TABLE mosaics ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';`,
          );
        } catch {
          // Column already exists on fresh tables and migrated DBs.
        }

        await this.client.execute(
          `CREATE INDEX IF NOT EXISTS idx_mosaics_user_created ON mosaics(user_id, created_at DESC);`,
        );

        await this.client.execute(`
          CREATE TABLE IF NOT EXISTS archive_jobs (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            bookmark_id TEXT NOT NULL,
            url TEXT NOT NULL,
            recipient_public_key_hex TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued',
            attempts INTEGER NOT NULL DEFAULT 0,
            blob_key TEXT,
            sha256 TEXT,
            nonce TEXT,
            worker_public_key_hex TEXT,
            byte_length INTEGER,
            uncompressed_bytes INTEGER,
            title TEXT,
            final_url TEXT,
            compression TEXT,
            truncated_assets INTEGER NOT NULL DEFAULT 0,
            error_message TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            completed_at TEXT
          );
        `);

        await this.client.execute(
          `CREATE INDEX IF NOT EXISTS idx_archive_jobs_status_created ON archive_jobs(status, created_at ASC);`,
        );
        await this.client.execute(
          `CREATE INDEX IF NOT EXISTS idx_archive_jobs_user_created ON archive_jobs(user_id, created_at DESC);`,
        );
      })();
    }
    return this.initPromise;
  }

  public async ping(): Promise<boolean> {
    try {
      await this.initTables();
      await this.client.execute('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  public async isSchemaReady(): Promise<boolean> {
    try {
      await this.initTables();
      const res = await this.client.execute({
        sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          'users',
          'sessions',
          'session_token_history',
          'devices',
          'user_sync_state',
          'sync_changelog',
          'email_verifications',
          'user_blobs',
          'mosaics',
        ],
      });
      return res.rows.length >= 9;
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
    await this.initTables();
    const now = new Date().toISOString();
    await this.client.execute({
      sql: `
        INSERT INTO users (
          id, email, username, kdf_salt, kdf_version,
          auth_key_hash, auth_key_salt, wrapped_master_key,
          wrapped_master_key_nonce, totp_secret, totp_enabled, backup_codes,
          created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, ?, ?
        )
      `,
      args: [
        user.id,
        user.email.toLowerCase().trim(),
        user.username ? user.username.toLowerCase().trim() : null,
        user.kdfSalt ?? null,
        user.kdfVersion ?? 1,
        user.authKeyHash,
        user.authKeySalt,
        user.wrappedMasterKey,
        user.wrappedMasterKeyNonce,
        now,
        now,
      ],
    });

    const created = await this.getUserById(user.id);
    return created!;
  }

  public async getUserByEmail(email: string): Promise<DbUser | null> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `SELECT * FROM users WHERE lower(email) = ?`,
      args: [email.toLowerCase().trim()],
    });
    if (res.rows.length === 0) return null;
    return res.rows[0] as unknown as DbUser;
  }

  public async getUserByUsername(username: string): Promise<DbUser | null> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `SELECT * FROM users WHERE lower(username) = ?`,
      args: [username.toLowerCase().trim()],
    });
    if (res.rows.length === 0) return null;
    return res.rows[0] as unknown as DbUser;
  }

  public async getUserByIdentifier(identifier: string): Promise<DbUser | null> {
    const normalized = identifier.toLowerCase().trim();
    if (!normalized) return null;
    return normalized.includes('@')
      ? this.getUserByEmail(normalized)
      : this.getUserByUsername(normalized);
  }

  public async getUserByRecoveryEmail(email: string): Promise<DbUser | null> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `SELECT * FROM users WHERE lower(recovery_email) = ? AND recovery_email_verified = 1 LIMIT 1`,
      args: [email.toLowerCase().trim()],
    });
    if (res.rows.length === 0) return null;
    return res.rows[0] as unknown as DbUser;
  }

  public async getUserById(id: string): Promise<DbUser | null> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `SELECT * FROM users WHERE id = ?`,
      args: [id],
    });
    if (res.rows.length === 0) return null;
    return res.rows[0] as unknown as DbUser;
  }

  public async getUserTokenVersion(id: string): Promise<number | null> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `SELECT token_version FROM users WHERE id = ?`,
      args: [id],
    });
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
    await this.initTables();
    const fields: string[] = [];
    const args: Array<string | number | null> = [];

    if (updates.email !== undefined) {
      fields.push('email = ?');
      args.push(updates.email.toLowerCase().trim());
    }
    if (updates.username !== undefined) {
      fields.push('username = ?');
      args.push(updates.username ? updates.username.toLowerCase().trim() : null);
    }
    if (updates.avatar_url !== undefined) {
      fields.push('avatar_url = ?');
      args.push(updates.avatar_url);
    }
    if (updates.kdf_salt !== undefined) {
      fields.push('kdf_salt = ?');
      args.push(updates.kdf_salt);
    }
    if (updates.kdf_version !== undefined) {
      fields.push('kdf_version = ?');
      args.push(updates.kdf_version);
    }
    if (updates.auth_key_hash !== undefined) {
      fields.push('auth_key_hash = ?');
      args.push(updates.auth_key_hash);
    }
    if (updates.auth_key_salt !== undefined) {
      fields.push('auth_key_salt = ?');
      args.push(updates.auth_key_salt);
    }
    if (updates.wrapped_master_key !== undefined) {
      fields.push('wrapped_master_key = ?');
      args.push(updates.wrapped_master_key);
    }
    if (updates.wrapped_master_key_nonce !== undefined) {
      fields.push('wrapped_master_key_nonce = ?');
      args.push(updates.wrapped_master_key_nonce);
    }
    if (updates.totp_secret !== undefined) {
      fields.push('totp_secret = ?');
      args.push(updates.totp_secret);
    }
    if (updates.totp_enabled !== undefined) {
      fields.push('totp_enabled = ?');
      args.push(Number(Boolean(updates.totp_enabled)));
    }
    if (updates.backup_codes !== undefined) {
      fields.push('backup_codes = ?');
      args.push(updates.backup_codes);
    }
    if (updates.recovery_email !== undefined) {
      fields.push('recovery_email = ?');
      args.push(updates.recovery_email ? updates.recovery_email.toLowerCase().trim() : null);
    }
    if (updates.recovery_email_verified !== undefined) {
      fields.push('recovery_email_verified = ?');
      args.push(Number(Boolean(updates.recovery_email_verified)));
    }
    if (updates.recovery_wrapped_master_key !== undefined) {
      fields.push('recovery_wrapped_master_key = ?');
      args.push(updates.recovery_wrapped_master_key);
    }
    if (updates.recovery_wrapped_master_key_nonce !== undefined) {
      fields.push('recovery_wrapped_master_key_nonce = ?');
      args.push(updates.recovery_wrapped_master_key_nonce);
    }
    if (updates.recovery_key_hash !== undefined) {
      fields.push('recovery_key_hash = ?');
      args.push(updates.recovery_key_hash);
    }
    if (updates.recovery_updated_at !== undefined) {
      fields.push('recovery_updated_at = ?');
      args.push(updates.recovery_updated_at);
    }
    if (fields.length === 0) return;

    fields.push('updated_at = ?');
    args.push(new Date().toISOString());
    args.push(id);

    await this.client.execute({
      sql: `UPDATE users SET ${fields.join(', ')} WHERE id = ?`,
      args,
    });
  }

  public async resetUserVault(id: string): Promise<void> {
    await this.initTables();
    const tx = await this.client.transaction('write');
    try {
      await tx.execute({ sql: `DELETE FROM sync_changelog WHERE user_id = ?`, args: [id] });
      await tx.execute({ sql: `DELETE FROM user_sync_state WHERE user_id = ?`, args: [id] });
      await tx.execute({ sql: `DELETE FROM sessions WHERE user_id = ?`, args: [id] });
      await tx.execute({
        sql: `UPDATE users SET storage_used_bytes = 0 WHERE id = ?`,
        args: [id],
      });
      await tx.execute({
        sql: `UPDATE user_blobs SET status = 'deleted', deleted_at = ?, user_id = NULL WHERE user_id = ?`,
        args: [new Date().toISOString(), id],
      });
      await tx.commit();
    } catch {
      await tx.rollback();
      // Fallback for older schemas where user_blobs.user_id is NOT NULL.
      await this.client.execute({ sql: `DELETE FROM sync_changelog WHERE user_id = ?`, args: [id] });
      await this.client.execute({ sql: `DELETE FROM user_sync_state WHERE user_id = ?`, args: [id] });
      await this.client.execute({ sql: `DELETE FROM sessions WHERE user_id = ?`, args: [id] });
      await this.client.execute({ sql: `UPDATE users SET storage_used_bytes = 0 WHERE id = ?`, args: [id] });
      await this.client.execute({ sql: `DELETE FROM user_blobs WHERE user_id = ?`, args: [id] });
    }
  }

  public async deleteUser(id: string): Promise<void> {
    await this.initTables();
    try {
      // Soft-delete blobs and detach from the user so R2 GC can remove orphaned objects.
      await this.client.execute({
        sql: `UPDATE user_blobs SET status = 'deleted', deleted_at = ?, user_id = NULL WHERE user_id = ?`,
        args: [new Date().toISOString(), id],
      });
    } catch {
      // Older SQLite schemas may have NOT NULL user_id; fall back to cascade delete.
    }
    await this.client.execute({
      sql: `DELETE FROM users WHERE id = ?`,
      args: [id],
    });
  }

  public async incrementTokenVersion(id: string): Promise<number> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ? RETURNING token_version`,
      args: [new Date().toISOString(), id],
    });
    if (res.rows.length === 0) return 0;
    return Number(res.rows[0]!['token_version'] || 0);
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
    await this.initTables();
    const maxActive = session.maxActivePerUser ?? DEFAULT_MAX_SESSIONS_PER_USER;
    const now = new Date().toISOString();
    await this.client.execute({
      sql: `
        INSERT INTO sessions (
          id, user_id, device_id, refresh_token_hash, expires_at, created_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?
        )
      `,
      args: [
        session.id,
        session.userId,
        session.deviceId,
        session.refreshTokenHash,
        session.expiresAt,
        now,
      ],
    });

    await this.client.execute({
      sql: `
        DELETE FROM sessions
        WHERE id IN (
          SELECT id FROM sessions
          WHERE user_id = ? AND revoked_at IS NULL
          ORDER BY created_at DESC
          LIMIT -1 OFFSET ?
        )
      `,
      args: [session.userId, maxActive],
    });

    return {
      id: session.id,
      user_id: session.userId,
      device_id: session.deviceId,
      refresh_token_hash: session.refreshTokenHash,
      expires_at: session.expiresAt,
      created_at: now,
    };
  }

  public async getSessionByTokenHash(tokenHash: string): Promise<DbSession | null> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `SELECT * FROM sessions WHERE refresh_token_hash = ? AND revoked_at IS NULL`,
      args: [tokenHash],
    });
    if (res.rows.length === 0) return null;
    return res.rows[0] as unknown as DbSession;
  }

  public async rotateSession(params: {
    presentedTokenHash: string;
    newRefreshTokenHash: string;
    newExpiresAt: string;
    graceRefreshTokenEnc?: string | null;
    graceWindowMs?: number;
  }): Promise<RotateSessionResult> {
    await this.initTables();
    const graceWindowMs = params.graceWindowMs ?? DEFAULT_GRACE_WINDOW_MS;
    const nowIso = new Date().toISOString();
    const graceExpiresAt = new Date(Date.now() + Math.max(0, graceWindowMs)).toISOString();

    const activeRes = await this.client.execute({
      sql: `SELECT * FROM sessions WHERE refresh_token_hash = ?`,
      args: [params.presentedTokenHash],
    });

    if (activeRes.rows.length > 0) {
      const session = activeRes.rows[0] as unknown as DbSession;
      if (session.revoked_at) {
        return { status: 'invalid' };
      }
      if (new Date(session.expires_at).getTime() < Date.now()) {
        await this.client.execute({ sql: `DELETE FROM sessions WHERE id = ?`, args: [session.id] });
        return { status: 'expired' };
      }

      await this.client.execute({
        sql: `
          INSERT INTO session_token_history (token_hash, session_id, user_id, rotated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(token_hash) DO NOTHING
        `,
        args: [params.presentedTokenHash, session.id, session.user_id, nowIso],
      });
      await this.client.execute({
        sql: `
          UPDATE sessions
          SET previous_token_hash = refresh_token_hash,
              refresh_token_hash = ?,
              rotated_at = ?,
              expires_at = ?,
              grace_refresh_token = ?,
              grace_expires_at = ?
          WHERE id = ?
        `,
        args: [
          params.newRefreshTokenHash,
          nowIso,
          params.newExpiresAt,
          params.graceRefreshTokenEnc ?? null,
          graceExpiresAt,
          session.id,
        ],
      });

      return {
        status: 'rotated',
        userId: session.user_id,
        deviceId: session.device_id,
        withinGraceWindow: false,
      };
    }

    const prevRes = await this.client.execute({
      sql: `SELECT * FROM sessions WHERE previous_token_hash = ?`,
      args: [params.presentedTokenHash],
    });
    if (prevRes.rows.length > 0) {
      const prevSession = prevRes.rows[0] as unknown as DbSession;
      const rotatedAtMs = prevSession.rotated_at ? new Date(prevSession.rotated_at).getTime() : 0;
      const withinGrace =
        graceWindowMs > 0 && rotatedAtMs > 0 && Date.now() - rotatedAtMs <= graceWindowMs;

      if (withinGrace && !prevSession.revoked_at) {
        return {
          status: 'grace',
          userId: prevSession.user_id,
          deviceId: prevSession.device_id,
          ...(prevSession.grace_refresh_token
            ? { graceRefreshTokenEnc: prevSession.grace_refresh_token }
            : {}),
        };
      }

      await this.client.execute({
        sql: `UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
        args: [nowIso, prevSession.id],
      });
      return { status: 'reused', userId: prevSession.user_id };
    }

    // Older historical token replay -> revoke ONLY the owning session.
    const historyRes = await this.client.execute({
      sql: `SELECT session_id, user_id FROM session_token_history WHERE token_hash = ?`,
      args: [params.presentedTokenHash],
    });
    if (historyRes.rows.length > 0) {
      const sessionId = String(historyRes.rows[0]!['session_id']);
      const userId = String(historyRes.rows[0]!['user_id']);
      await this.client.execute({
        sql: `UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
        args: [nowIso, sessionId],
      });
      return { status: 'reused', userId };
    }

    return { status: 'invalid' };
  }

  public async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    await this.initTables();
    await this.client.execute({
      sql: `DELETE FROM sessions WHERE refresh_token_hash = ? OR previous_token_hash = ?`,
      args: [tokenHash, tokenHash],
    });
  }

  public async deleteSessionForDevice(userId: string, deviceId: string): Promise<void> {
    await this.initTables();
    await this.client.execute({
      sql: `DELETE FROM sessions WHERE user_id = ? AND device_id = ?`,
      args: [userId, deviceId],
    });
  }

  public async deleteSessionsForUser(userId: string): Promise<void> {
    await this.initTables();
    await this.client.execute({
      sql: `DELETE FROM sessions WHERE user_id = ?`,
      args: [userId],
    });
  }

  public async pruneExpiredSessions(): Promise<number> {
    await this.initTables();
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const historyCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    await this.client.execute({
      sql: `UPDATE sessions SET grace_refresh_token = NULL, grace_expires_at = NULL WHERE grace_expires_at IS NOT NULL AND grace_expires_at < ?`,
      args: [cutoff],
    });
    await this.client.execute({
      sql: `DELETE FROM session_token_history WHERE rotated_at < ?`,
      args: [historyCutoff],
    });
    const res = await this.client.execute({
      sql: `DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)`,
      args: [cutoff, cutoff],
    });
    return res.rowsAffected ?? 0;
  }

  // --- Devices ---

  public async upsertDevice(device: {
    id: string;
    userId: string;
    name: string;
    publicKeyHex?: string | null;
  }): Promise<void> {
    await this.initTables();
    const now = new Date().toISOString();
    await this.client.execute({
      sql: `
        INSERT INTO devices (id, user_id, name, public_key_hex, last_seen_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, id) DO UPDATE SET
          name = excluded.name,
          last_seen_at = excluded.last_seen_at
      `,
      args: [
        device.id,
        device.userId,
        device.name,
        device.publicKeyHex || null,
        now,
        now,
      ],
    });
  }

  public async listDevicesForUser(userId: string): Promise<DbDevice[]> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `SELECT * FROM devices WHERE user_id = ? ORDER BY last_seen_at DESC`,
      args: [userId],
    });
    return res.rows as unknown as DbDevice[];
  }

  public async deleteDevice(userId: string, deviceId: string): Promise<void> {
    await this.initTables();
    await this.client.execute({
      sql: `DELETE FROM devices WHERE user_id = ? AND id = ?`,
      args: [userId, deviceId],
    });
  }

  // --- User-Scoped Sync Changelog (Per-User Monotonic seq + delta_id Idempotency) ---

  public async appendUserDeltas(
    userId: string,
    deltas: SyncDelta[],
  ): Promise<PushDeltasResult> {
    const run = this.appendDeltaChain.then(() =>
      this.appendUserDeltasSerialized(userId, deltas),
    );
    this.appendDeltaChain = run.catch(() => {});
    return run;
  }

  private async appendUserDeltasSerialized(
    userId: string,
    deltas: SyncDelta[],
  ): Promise<PushDeltasResult> {
    await this.initTables();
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

    const now = new Date().toISOString();
    const tx = await this.client.transaction('write');
    try {
      await tx.execute({
        sql: `
          INSERT INTO user_sync_state (user_id, latest_seq, updated_at)
          VALUES (?, 0, ?)
          ON CONFLICT(user_id) DO NOTHING
        `,
        args: [userId, now],
      });

      const stateRes = await tx.execute({
        sql: `SELECT latest_seq FROM user_sync_state WHERE user_id = ?`,
        args: [userId],
      });
      const currentLatestSeq = Number(stateRes.rows[0]?.['latest_seq'] ?? 0);

      const uniqueBatch: SyncDelta[] = [];
      const seenBatchIds = new Set<string>();
      for (const d of deltas) {
        if (seenBatchIds.has(d.id)) continue;
        seenBatchIds.add(d.id);
        uniqueBatch.push(d);
      }

      const placeholders = uniqueBatch.map(() => '?').join(', ');
      const existingRes = await tx.execute({
        sql: `SELECT delta_id FROM sync_changelog WHERE user_id = ? AND delta_id IN (${placeholders})`,
        args: [userId, ...uniqueBatch.map((d) => d.id)],
      });
      const existingIds = new Set(existingRes.rows.map((r) => String(r['delta_id'])));

      const newDeltas = uniqueBatch.filter((d) => !existingIds.has(d.id));
      const duplicates = deltas.length - newDeltas.length;

      if (newDeltas.length === 0) {
        await tx.commit();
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

      const serialized = newDeltas.map((d) => JSON.stringify(d));
      const quotaBytes = Number(process.env['SYNC_CHANGELOG_QUOTA_BYTES'] || 50 * 1024 * 1024);
      const usageRes = await tx.execute({
        sql: `SELECT COALESCE(SUM(byte_length), 0) AS used FROM sync_changelog WHERE user_id = ?`,
        args: [userId],
      });
      const usedBytes = Number(usageRes.rows[0]?.['used'] ?? 0);
      const incomingBytes = serialized.reduce((sum, s) => sum + Buffer.byteLength(s, 'utf8'), 0);
      if (usedBytes + incomingBytes > quotaBytes) {
        await tx.rollback();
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

      for (let idx = 0; idx < newDeltas.length; idx++) {
        const d = newDeltas[idx]!;
        await tx.execute({
          sql: `INSERT INTO sync_changelog (user_id, seq, delta_id, device_id, delta, byte_length, received_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, delta_id) DO NOTHING`,
          args: [
            userId,
            startSeq + idx,
            d.id,
            d.deviceId,
            serialized[idx]!,
            Buffer.byteLength(serialized[idx]!, 'utf8'),
            now,
          ],
        });
      }
      await tx.execute({
        sql: `UPDATE user_sync_state SET latest_seq = ?, updated_at = ? WHERE user_id = ?`,
        args: [endSeq, now, userId],
      });

      await tx.commit();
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
      await tx.rollback();
      throw err;
    }
  }

  public async getUserDeltasSince(
    userId: string,
    sinceCursor: number,
    limit = 100,
  ): Promise<PullDeltasResult> {
    await this.initTables();
    const stateRes = await this.client.execute({
      sql: `SELECT latest_seq, min_retained_seq, snapshot_key, snapshot_seq FROM user_sync_state WHERE user_id = ?`,
      args: [userId],
    });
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

    const res = await this.client.execute({
      sql: `
        SELECT seq, delta FROM sync_changelog
        WHERE user_id = ? AND seq > ?
        ORDER BY seq ASC
        LIMIT ?
      `,
      args: [userId, sinceCursor, limit + 1],
    });

    const rows = res.rows as unknown as Array<{ seq: number; delta: string }>;
    const hasMore = rows.length > limit;
    const sliced = rows.slice(0, limit);
    const nextCursor = sliced.length > 0 ? Number(sliced[sliced.length - 1]!.seq) : sinceCursor;

    const parsedDeltas = sliced.map((row) => JSON.parse(row.delta) as SyncDelta);

    return {
      deltas: parsedDeltas,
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
    await this.initTables();
    const keepTail = Math.max(0, params.keepTail ?? 200);
    const tx = await this.client.transaction('write');
    try {
      const stateRes = await tx.execute({
        sql: `SELECT latest_seq, min_retained_seq, snapshot_seq, snapshot_key FROM user_sync_state WHERE user_id = ?`,
        args: [params.userId],
      });
      if (!stateRes.rows[0]) {
        await tx.rollback();
        return { ok: false, error: 'Sync state not initialized for user' };
      }
      const latestSeq = Number(stateRes.rows[0]['latest_seq'] ?? 0);
      const currentSnapshotSeq = Number(stateRes.rows[0]['snapshot_seq'] ?? 0);
      const previousSnapshotKey =
        stateRes.rows[0]['snapshot_key'] != null
          ? String(stateRes.rows[0]['snapshot_key'])
          : null;
      if (params.snapshotSeq > latestSeq) {
        await tx.rollback();
        return { ok: false, error: 'snapshotSeq exceeds latest_seq' };
      }
      if (params.snapshotSeq < currentSnapshotSeq) {
        await tx.rollback();
        return { ok: false, error: 'snapshotSeq is older than the current checkpoint' };
      }

      const prevMin = Number(stateRes.rows[0]['min_retained_seq'] ?? 0);
      const minRetainedSeq = Math.max(prevMin, Math.max(0, params.snapshotSeq - keepTail));
      const now = new Date().toISOString();

      await tx.execute({
        sql: `
          UPDATE user_sync_state
          SET snapshot_key = ?,
              snapshot_seq = ?,
              min_retained_seq = ?,
              updated_at = ?
          WHERE user_id = ?
        `,
        args: [params.snapshotKey, params.snapshotSeq, minRetainedSeq, now, params.userId],
      });

      // Mark superseded snapshot deleted with a 24h GC grace window so in-flight
      // downloads referencing the previous snapshot finish cleanly.
      if (previousSnapshotKey && previousSnapshotKey !== params.snapshotKey) {
        await tx.execute({
          sql: `
            UPDATE user_blobs
            SET status = 'deleted', deleted_at = ?
            WHERE user_id = ? AND blob_key = ? AND status = 'committed'
          `,
          args: [now, params.userId, previousSnapshotKey],
        });
      }

      const delRes = await tx.execute({
        sql: `DELETE FROM sync_changelog WHERE user_id = ? AND seq < ?`,
        args: [params.userId, minRetainedSeq],
      });

      await tx.commit();
      return {
        ok: true,
        minRetainedSeq,
        prunedCount: delRes.rowsAffected ?? 0,
      };
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  }

  // --- Encrypted Blob Tracking & Quotas ---

  public async createPendingBlob(params: {
    blobKey: string;
    userId: string;
    sha256: string;
    byteLength: number;
  }): Promise<CreatePendingBlobResult> {
    await this.initTables();
    const userRes = await this.client.execute({
      sql: `SELECT storage_quota_bytes, storage_used_bytes FROM users WHERE id = ?`,
      args: [params.userId],
    });
    if (userRes.rows.length === 0) {
      return { ok: false, reason: 'user_not_found' };
    }
    const quotaBytes = Number(userRes.rows[0]!['storage_quota_bytes'] ?? 10_485_760);
    const usedBytes = Number(userRes.rows[0]!['storage_used_bytes'] ?? 0);

    const pendingRes = await this.client.execute({
      sql: `SELECT COALESCE(SUM(byte_length), 0) AS pending_bytes FROM user_blobs WHERE user_id = ? AND status = 'pending'`,
      args: [params.userId],
    });
    const pendingBytes = Number(pendingRes.rows[0]?.['pending_bytes'] ?? 0);

    if (usedBytes + pendingBytes + params.byteLength > quotaBytes) {
      return {
        ok: false,
        reason: 'quota_exceeded',
        quotaBytes,
        usedBytes: usedBytes + pendingBytes,
      };
    }

    await this.client.execute({
      sql: `
        INSERT INTO user_blobs (blob_key, user_id, sha256, byte_length, status, created_at)
        VALUES (?, ?, ?, ?, 'pending', ?)
      `,
      args: [params.blobKey, params.userId, params.sha256, params.byteLength, new Date().toISOString()],
    });
    return { ok: true };
  }

  public async commitBlobs(userId: string, blobKeys: string[]): Promise<number> {
    await this.initTables();
    if (blobKeys.length === 0) return 0;
    const uniqueKeys = Array.from(new Set(blobKeys));
    const placeholders = uniqueKeys.map(() => '?').join(', ');
    const pendingRes = await this.client.execute({
      sql: `SELECT blob_key, byte_length FROM user_blobs WHERE user_id = ? AND blob_key IN (${placeholders}) AND status = 'pending'`,
      args: [userId, ...uniqueKeys],
    });
    if (pendingRes.rows.length === 0) return 0;

    let addedBytes = 0;
    for (const row of pendingRes.rows) {
      addedBytes += Number(row['byte_length'] ?? 0);
    }

    await this.client.execute({
      sql: `UPDATE user_blobs SET status = 'committed' WHERE user_id = ? AND blob_key IN (${placeholders}) AND status = 'pending'`,
      args: [userId, ...uniqueKeys],
    });

    if (addedBytes > 0) {
      await this.client.execute({
        sql: `UPDATE users SET storage_used_bytes = storage_used_bytes + ? WHERE id = ?`,
        args: [addedBytes, userId],
      });
    }
    return pendingRes.rows.length;
  }

  public async verifyOwnedBlobs(userId: string, blobKeys: string[]): Promise<string[]> {
    await this.initTables();
    if (blobKeys.length === 0) return [];
    const uniqueKeys = Array.from(new Set(blobKeys));
    const placeholders = uniqueKeys.map(() => '?').join(', ');
    const res = await this.client.execute({
      sql: `SELECT blob_key FROM user_blobs WHERE user_id = ? AND blob_key IN (${placeholders}) AND status IN ('committed', 'pending')`,
      args: [userId, ...uniqueKeys],
    });
    return res.rows.map((r) => String(r['blob_key']));
  }

  public async getBlobsByKeys(userId: string, blobKeys: string[]): Promise<DbUserBlob[]> {
    await this.initTables();
    if (blobKeys.length === 0) return [];
    const uniqueKeys = Array.from(new Set(blobKeys));
    const placeholders = uniqueKeys.map(() => '?').join(', ');
    const res = await this.client.execute({
      sql: `SELECT * FROM user_blobs WHERE user_id = ? AND blob_key IN (${placeholders})`,
      args: [userId, ...uniqueKeys],
    });
    return res.rows.map((r) => ({
      blob_key: String(r['blob_key']),
      user_id: r['user_id'] != null ? String(r['user_id']) : '',
      sha256: String(r['sha256']),
      byte_length: Number(r['byte_length']),
      status: String(r['status']) as DbUserBlob['status'],
      created_at: String(r['created_at']),
      deleted_at: r['deleted_at'] != null ? String(r['deleted_at']) : null,
    }));
  }

  public async markBlobsDeleted(userId: string, blobKeys: string[]): Promise<number> {
    await this.initTables();
    if (blobKeys.length === 0) return 0;
    const uniqueKeys = Array.from(new Set(blobKeys));
    const placeholders = uniqueKeys.map(() => '?').join(', ');
    const res = await this.client.execute({
      sql: `UPDATE user_blobs SET status = 'deleted', deleted_at = ? WHERE user_id = ? AND blob_key IN (${placeholders}) AND status = 'committed'`,
      args: [new Date().toISOString(), userId, ...uniqueKeys],
    });
    return res.rowsAffected ?? 0;
  }

  public async listExpiredOrDeletedBlobs(
    pendingCutoffIso: string,
    deletedCutoffIso: string,
    limit = 100,
  ): Promise<DbUserBlob[]> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `
        SELECT * FROM user_blobs
        WHERE (status = 'pending' AND created_at < ?)
           OR (status = 'deleted' AND deleted_at < ?)
        ORDER BY created_at ASC
        LIMIT ?
      `,
      args: [pendingCutoffIso, deletedCutoffIso, limit],
    });
    return res.rows.map((r) => ({
      blob_key: String(r['blob_key']),
      user_id: r['user_id'] != null ? String(r['user_id']) : '',
      sha256: String(r['sha256']),
      byte_length: Number(r['byte_length']),
      status: String(r['status']) as DbUserBlob['status'],
      created_at: String(r['created_at']),
      deleted_at: r['deleted_at'] != null ? String(r['deleted_at']) : null,
    }));
  }

  public async finalizeBlobGc(blobKeys: string[]): Promise<number> {
    await this.initTables();
    if (blobKeys.length === 0) return 0;
    const uniqueKeys = Array.from(new Set(blobKeys));
    const placeholders = uniqueKeys.map(() => '?').join(', ');
    const rowsRes = await this.client.execute({
      sql: `SELECT user_id, byte_length, status FROM user_blobs WHERE blob_key IN (${placeholders}) AND status IN ('pending', 'deleted')`,
      args: uniqueKeys,
    });
    const decrements = new Map<string, number>();
    for (const row of rowsRes.rows) {
      if (row['status'] === 'deleted') {
        const uid = row['user_id'] != null ? String(row['user_id']) : '';
        if (!uid) continue;
        decrements.set(uid, (decrements.get(uid) ?? 0) + Number(row['byte_length'] ?? 0));
      }
    }
    const delRes = await this.client.execute({
      sql: `DELETE FROM user_blobs WHERE blob_key IN (${placeholders}) AND status IN ('pending', 'deleted')`,
      args: uniqueKeys,
    });
    for (const [uid, bytes] of decrements.entries()) {
      if (bytes > 0) {
        await this.client.execute({
          sql: `UPDATE users SET storage_used_bytes = MAX(0, storage_used_bytes - ?) WHERE id = ?`,
          args: [bytes, uid],
        });
      }
    }
    return delRes.rowsAffected ?? 0;
  }

  // --- Email OTP Verification ---

  public async upsertEmailOtp(email: string, otpCodeHash: string, expiresAt: string): Promise<void> {
    await this.initTables();
    const now = new Date().toISOString();
    const normalized = email.toLowerCase().trim();
    await this.client.execute({
      sql: `
        INSERT INTO email_verifications (email, otp_code_hash, attempts, expires_at, last_sent_at, created_at)
        VALUES (?, ?, 0, ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET
          otp_code_hash = excluded.otp_code_hash,
          attempts = 0,
          expires_at = excluded.expires_at,
          last_sent_at = excluded.last_sent_at
      `,
      args: [normalized, otpCodeHash, expiresAt, now, now],
    });
  }

  public async getEmailOtp(email: string): Promise<DbEmailOtp | null> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `SELECT * FROM email_verifications WHERE email = ?`,
      args: [email.toLowerCase().trim()],
    });
    if (res.rows.length === 0) return null;
    return res.rows[0] as unknown as DbEmailOtp;
  }

  public async incrementOtpAttempts(email: string): Promise<number> {
    await this.initTables();
    const normalized = email.toLowerCase().trim();
    const res = await this.client.execute({
      sql: `UPDATE email_verifications SET attempts = attempts + 1 WHERE email = ? RETURNING attempts`,
      args: [normalized],
    });
    if (res.rows.length === 0) return 0;
    return Number(res.rows[0]!['attempts'] || 0);
  }

  public async deleteEmailOtp(email: string): Promise<void> {
    await this.initTables();
    await this.client.execute({
      sql: `DELETE FROM email_verifications WHERE email = ?`,
      args: [email.toLowerCase().trim()],
    });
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
    await this.initTables();
    const nowIso = new Date().toISOString();
    const tx = await this.client.transaction('write');
    try {
      const userRes = await tx.execute({
        sql: `SELECT id FROM users WHERE id = ?`,
        args: [params.userId],
      });
      if (userRes.rows.length === 0) {
        await tx.rollback();
        return { ok: false, reason: 'user_not_found' };
      }

      const activeRes = await tx.execute({
        sql: `
          SELECT COUNT(*) AS active_count
          FROM mosaics
          WHERE user_id = ?
            AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > ?)
        `,
        args: [params.userId, nowIso],
      });
      const activeCount = Number(activeRes.rows[0]?.['active_count'] ?? 0);
      if (activeCount >= params.maxActivePerUser) {
        await tx.rollback();
        return { ok: false, reason: 'limit_exceeded' };
      }

      const existing = await tx.execute({
        sql: `SELECT 1 FROM mosaics WHERE id = ?`,
        args: [params.id],
      });
      if (existing.rows.length > 0) {
        await tx.rollback();
        return { ok: false, reason: 'id_conflict' };
      }

      await tx.execute({
        sql: `
          INSERT INTO mosaics (
            id, user_id, visibility, ciphertext, nonce,
            owner_meta_ciphertext, owner_meta_nonce,
            byte_length, blob_key, expires_at, revoked_at, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)
        `,
        args: [
          params.id,
          params.userId,
          params.visibility,
          params.ciphertext,
          params.nonce,
          params.ownerMetaCiphertext,
          params.ownerMetaNonce,
          params.byteLength,
          params.expiresAt,
          nowIso,
        ],
      });
      await tx.commit();

      return {
        ok: true,
        mosaic: {
          id: params.id,
          user_id: params.userId,
          visibility: params.visibility,
          ciphertext: params.ciphertext,
          nonce: params.nonce,
          owner_meta_ciphertext: params.ownerMetaCiphertext,
          owner_meta_nonce: params.ownerMetaNonce,
          byte_length: params.byteLength,
          blob_key: null,
          expires_at: params.expiresAt,
          revoked_at: null,
          created_at: nowIso,
        },
      };
    } catch (err) {
      await tx.rollback().catch(() => undefined);
      throw err;
    }
  }

  public async listMosaicsForUser(userId: string, limit = 100): Promise<DbMosaic[]> {
    await this.initTables();
    const safeLimit = Math.max(1, Math.min(limit, 200));
    const res = await this.client.execute({
      sql: `
        SELECT id, user_id, visibility, owner_meta_ciphertext, owner_meta_nonce,
               byte_length, blob_key, expires_at, revoked_at, created_at
        FROM mosaics
        WHERE user_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `,
      args: [userId, safeLimit],
    });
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
      expires_at: r['expires_at'] != null ? String(r['expires_at']) : null,
      revoked_at: r['revoked_at'] != null ? String(r['revoked_at']) : null,
      created_at: String(r['created_at']),
    }));
  }

  public async getMosaicById(id: string): Promise<DbMosaic | null> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `SELECT * FROM mosaics WHERE id = ?`,
      args: [id],
    });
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
      expires_at: r['expires_at'] != null ? String(r['expires_at']) : null,
      revoked_at: r['revoked_at'] != null ? String(r['revoked_at']) : null,
      created_at: String(r['created_at']),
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
    await this.initTables();
    const existing = await this.client.execute({
      sql: `SELECT revoked_at, expires_at, byte_length, visibility, ciphertext, nonce, owner_meta_ciphertext, owner_meta_nonce FROM mosaics WHERE id = ? AND user_id = ?`,
      args: [params.id, params.userId],
    });
    const row = existing.rows[0];
    if (!row) return { ok: false, reason: 'not_found' };
    if (
      row['revoked_at'] != null ||
      (row['expires_at'] != null && Date.parse(String(row['expires_at'])) <= Date.now())
    ) {
      return { ok: false, reason: 'gone' };
    }
    const nextCiphertext = params.ciphertext ?? (row['ciphertext'] != null ? String(row['ciphertext']) : null);
    const nextNonce = params.nonce ?? (row['nonce'] != null ? String(row['nonce']) : null);
    const nextOwnerMeta =
      params.ownerMetaCiphertext ??
      (row['owner_meta_ciphertext'] != null ? String(row['owner_meta_ciphertext']) : null);
    const nextOwnerNonce =
      params.ownerMetaNonce ??
      (row['owner_meta_nonce'] != null ? String(row['owner_meta_nonce']) : null);
    const nextByteLength = params.byteLength ?? Number(row['byte_length']);
    const nextVisibility: 'private' | 'public' =
      params.visibility ?? (row['visibility'] === 'public' ? 'public' : 'private');
    const nextExpiresAt =
      params.expiresAt !== undefined
        ? params.expiresAt
        : row['expires_at'] != null
          ? String(row['expires_at'])
          : null;

    const res = await this.client.execute({
      sql: `
        UPDATE mosaics
        SET ciphertext = ?,
            nonce = ?,
            owner_meta_ciphertext = ?,
            owner_meta_nonce = ?,
            byte_length = ?,
            visibility = ?,
            expires_at = ?
        WHERE id = ? AND user_id = ? AND revoked_at IS NULL
      `,
      args: [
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
    });
    if ((res.rowsAffected ?? 0) === 0) return { ok: false, reason: 'gone' };
    return {
      ok: true,
      byteLength: nextByteLength,
      visibility: nextVisibility,
      expiresAt: nextExpiresAt,
    };
  }

  public async revokeMosaic(
    userId: string,
    id: string,
  ): Promise<{ revoked: boolean; blobKey: string | null }> {
    await this.initTables();
    const existing = await this.client.execute({
      sql: `SELECT blob_key FROM mosaics WHERE id = ? AND user_id = ?`,
      args: [id, userId],
    });
    if (existing.rows.length === 0) {
      return { revoked: false, blobKey: null };
    }
    const blobKey = existing.rows[0]?.['blob_key'];
    await this.client.execute({
      sql: `
        UPDATE mosaics
        SET ciphertext = NULL,
            nonce = NULL,
            owner_meta_ciphertext = NULL,
            owner_meta_nonce = NULL,
            revoked_at = COALESCE(revoked_at, ?)
        WHERE id = ? AND user_id = ?
      `,
      args: [new Date().toISOString(), id, userId],
    });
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
      created_at: String(row['created_at']),
      updated_at: String(row['updated_at']),
      completed_at: row['completed_at'] != null ? String(row['completed_at']) : null,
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
    await this.initTables();
    const userCheck = await this.client.execute({
      sql: `SELECT id FROM users WHERE id = ?`,
      args: [params.userId],
    });
    if (userCheck.rows.length === 0) return { ok: false, reason: 'user_not_found' };

    const activeCount = await this.client.execute({
      sql: `SELECT COUNT(*) AS cnt FROM archive_jobs WHERE user_id = ? AND status IN ('queued', 'processing')`,
      args: [params.userId],
    });
    if (Number(activeCount.rows[0]?.['cnt'] ?? 0) >= params.maxActivePerUser) {
      return { ok: false, reason: 'limit_exceeded' };
    }

    const exists = await this.client.execute({
      sql: `SELECT id FROM archive_jobs WHERE id = ?`,
      args: [params.id],
    });
    if (exists.rows.length > 0) return { ok: false, reason: 'id_conflict' };

    const now = new Date().toISOString();
    await this.client.execute({
      sql: `
        INSERT INTO archive_jobs (
          id, user_id, bookmark_id, url, recipient_public_key_hex,
          status, attempts, truncated_assets, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'queued', 0, 0, ?, ?)
      `,
      args: [
        params.id,
        params.userId,
        params.bookmarkId,
        params.url,
        params.recipientPublicKeyHex,
        now,
        now,
      ],
    });

    const row = await this.getArchiveJobById(params.id);
    if (!row) return { ok: false, reason: 'id_conflict' };
    return { ok: true, job: row };
  }

  public async listArchiveJobsForUser(userId: string, limit = 50): Promise<DbArchiveJob[]> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `
        SELECT * FROM archive_jobs
        WHERE user_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `,
      args: [userId, Math.max(1, Math.min(100, limit))],
    });
    return res.rows.map((r) => this.mapArchiveJobRow(r as unknown as Record<string, unknown>));
  }

  public async getArchiveJobById(id: string): Promise<DbArchiveJob | null> {
    await this.initTables();
    const res = await this.client.execute({
      sql: `SELECT * FROM archive_jobs WHERE id = ?`,
      args: [id],
    });
    if (res.rows.length === 0) return null;
    return this.mapArchiveJobRow(res.rows[0] as unknown as Record<string, unknown>);
  }

  public async claimNextArchiveJob(): Promise<DbArchiveJob | null> {
    await this.initTables();
    const tx = await this.client.transaction('write');
    try {
      const next = await tx.execute({
        sql: `
          SELECT id FROM archive_jobs
          WHERE status = 'queued'
          ORDER BY created_at ASC
          LIMIT 1
        `,
        args: [],
      });
      const id = next.rows[0]?.['id'];
      if (!id) {
        await tx.rollback();
        return null;
      }
      const now = new Date().toISOString();
      await tx.execute({
        sql: `
          UPDATE archive_jobs
          SET status = 'processing', attempts = attempts + 1, updated_at = ?
          WHERE id = ? AND status = 'queued'
        `,
        args: [now, String(id)],
      });
      const claimed = await tx.execute({
        sql: `SELECT * FROM archive_jobs WHERE id = ?`,
        args: [String(id)],
      });
      await tx.commit();
      if (claimed.rows.length === 0) return null;
      return this.mapArchiveJobRow(claimed.rows[0] as unknown as Record<string, unknown>);
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    }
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
    await this.initTables();
    const now = new Date().toISOString();
    // Clear raw URL immediately upon completion for privacy hygiene.
    const res = await this.client.execute({
      sql: `
        UPDATE archive_jobs
        SET status = 'completed',
            url = '',
            blob_key = ?,
            sha256 = ?,
            nonce = ?,
            worker_public_key_hex = ?,
            byte_length = ?,
            uncompressed_bytes = ?,
            title = ?,
            final_url = ?,
            compression = ?,
            truncated_assets = ?,
            error_message = NULL,
            updated_at = ?,
            completed_at = ?
        WHERE id = ? AND status = 'processing'
      `,
      args: [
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
        now,
        now,
        params.id,
      ],
    });
    return (res.rowsAffected ?? 0) > 0;
  }

  public async failArchiveJob(params: {
    id: string;
    errorMessage: string;
    retryable: boolean;
    maxAttempts: number;
  }): Promise<boolean> {
    await this.initTables();
    const existing = await this.getArchiveJobById(params.id);
    if (!existing || existing.status !== 'processing') return false;
    const shouldRetry = params.retryable && existing.attempts < params.maxAttempts;
    const now = new Date().toISOString();
    const res = await this.client.execute({
      sql: `
        UPDATE archive_jobs
        SET status = ?,
            url = ?,
            error_message = ?,
            updated_at = ?
        WHERE id = ? AND status = 'processing'
      `,
      args: [
        shouldRetry ? 'queued' : 'failed',
        shouldRetry ? existing.url : '',
        params.errorMessage.slice(0, 256),
        now,
        params.id,
      ],
    });
    return (res.rowsAffected ?? 0) > 0;
  }

  public async deleteArchiveJob(
    userId: string,
    id: string,
  ): Promise<{ deleted: boolean; blobKey: string | null }> {
    await this.initTables();
    const existing = await this.client.execute({
      sql: `SELECT blob_key FROM archive_jobs WHERE id = ? AND user_id = ?`,
      args: [id, userId],
    });
    if (existing.rows.length === 0) return { deleted: false, blobKey: null };
    const blobKey = existing.rows[0]?.['blob_key'];
    await this.client.execute({
      sql: `DELETE FROM archive_jobs WHERE id = ? AND user_id = ?`,
      args: [id, userId],
    });
    return { deleted: true, blobKey: blobKey != null ? String(blobKey) : null };
  }

  public async wipeAllData(): Promise<void> {
    await this.initTables();
    await this.client.batch(
      [
        'DELETE FROM email_verifications;',
        'DELETE FROM archive_jobs;',
        'DELETE FROM mosaics;',
        'DELETE FROM user_blobs;',
        'DELETE FROM sync_changelog;',
        'DELETE FROM user_sync_state;',
        'DELETE FROM devices;',
        'DELETE FROM session_token_history;',
        'DELETE FROM sessions;',
        'DELETE FROM users;',
      ],
      'write',
    );
  }

  public close(): void {
    this.client.close();
  }
}
