/**
 * One-way data migration from the legacy SQLite/LibSQL database to PostgreSQL.
 *
 * Usage:
 *   bun scripts/migrate-sqlite-to-postgres.ts --sqlite ./data/tessera.sqlite3
 *   SQLITE_DATABASE_URL=file:./data/tessera.sqlite3 DATABASE_URL_UNPOOLED=postgresql://... \
 *     bun scripts/migrate-sqlite-to-postgres.ts
 *
 * Run `bun run db:migrate` against the target database first. The copy runs in
 * a single transaction and uses ON CONFLICT DO NOTHING so it is safe to retry.
 */
import { createClient } from '@libsql/client';
import { Pool } from 'pg';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return undefined;
}

function sqliteUrl(): string {
  const explicit = argValue('--sqlite') || process.env['SQLITE_DATABASE_URL'];
  if (explicit) {
    if (explicit.startsWith('file:') || explicit.startsWith('libsql:')) return explicit;
    return `file:${explicit}`;
  }
  const dataDir = process.env['DATA_DIR'] || './data';
  return `file:${dataDir.replace(/[\\/]+$/, '')}/tessera.sqlite3`;
}

function requireUuid(value: unknown, table: string, column: string): string {
  const str = String(value ?? '');
  if (!UUID_RE.test(str)) {
    throw new Error(`Cannot migrate ${table}.${column}: "${str}" is not a valid UUID.`);
  }
  return str;
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

async function tableExists(
  client: ReturnType<typeof createClient>,
  table: string,
): Promise<boolean> {
  const res = await client.execute({
    sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    args: [table],
  });
  return res.rows.length > 0;
}

async function main(): Promise<void> {
  const targetUrl =
    process.env['DATABASE_URL_UNPOOLED'] ||
    process.env['DIRECT_DATABASE_URL'] ||
    process.env['DATABASE_URL'];
  if (!targetUrl) {
    throw new Error('DATABASE_URL_UNPOOLED, DIRECT_DATABASE_URL, or DATABASE_URL is required.');
  }

  const sourceUrl = sqliteUrl();
  console.info(`[migrate] Source: ${sourceUrl}`);
  console.info('[migrate] Target: PostgreSQL (connection string hidden)');

  const sqlite = createClient({ url: sourceUrl });
  const isSslDisabled = /[?&]sslmode=disable(?:&|$)/i.test(targetUrl);
  const pgUrl = isSslDisabled
    ? targetUrl
    : targetUrl.replace(/([?&]sslmode=)(?:prefer|require|verify-ca)(?=&|$)/i, '$1verify-full');
  const pool = new Pool({
    connectionString: pgUrl,
    max: 1,
    ssl: isSslDisabled ? false : { rejectUnauthorized: true },
  });

  const counts: Record<string, number> = {};
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Users
    if (await tableExists(sqlite, 'users')) {
      const rows = (await sqlite.execute('SELECT * FROM users')).rows;
      for (const row of rows) {
        await client.query(
          `INSERT INTO users (
             id, email, username, kdf_salt, kdf_version,
             auth_key_hash, auth_key_salt,
             wrapped_master_key, wrapped_master_key_nonce,
             totp_secret, totp_enabled, backup_codes,
             recovery_email, recovery_email_verified,
             recovery_wrapped_master_key, recovery_wrapped_master_key_nonce,
             recovery_key_hash, recovery_updated_at,
             storage_quota_bytes, storage_used_bytes, token_version,
             created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
           ON CONFLICT (id) DO NOTHING`,
          [
            requireUuid(row['id'], 'users', 'id'),
            String(row['email']).toLowerCase().trim(),
            row['username'] != null ? String(row['username']).toLowerCase().trim() : null,
            row['kdf_salt'] != null ? String(row['kdf_salt']) : null,
            Number(row['kdf_version'] ?? 1) === 2 ? 2 : 1,
            String(row['auth_key_hash']),
            String(row['auth_key_salt'] ?? ''),
            String(row['wrapped_master_key']),
            String(row['wrapped_master_key_nonce']),
            row['totp_secret'] ?? null,
            Boolean(Number(row['totp_enabled'] ?? 0)),
            row['backup_codes'] ?? null,
            row['recovery_email'] != null ? String(row['recovery_email']).toLowerCase().trim() : null,
            Boolean(Number(row['recovery_email_verified'] ?? 0)),
            row['recovery_wrapped_master_key'] ?? null,
            row['recovery_wrapped_master_key_nonce'] ?? null,
            row['recovery_key_hash'] ?? null,
            toIso(row['recovery_updated_at']),
            Number(row['storage_quota_bytes'] ?? 10485760),
            Number(row['storage_used_bytes'] ?? 0),
            Number(row['token_version'] ?? 0),
            toIso(row['created_at']) ?? new Date().toISOString(),
            toIso(row['updated_at']) ?? new Date().toISOString(),
          ],
        );
      }
      counts['users'] = rows.length;
    }

    // Sessions
    if (await tableExists(sqlite, 'sessions')) {
      const rows = (await sqlite.execute('SELECT * FROM sessions')).rows;
      for (const row of rows) {
        await client.query(
          `INSERT INTO sessions (
             id, user_id, device_id, refresh_token_hash, previous_token_hash,
             rotated_at, grace_refresh_token, grace_expires_at,
             expires_at, revoked_at, created_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (id) DO NOTHING`,
          [
            requireUuid(row['id'], 'sessions', 'id'),
            requireUuid(row['user_id'], 'sessions', 'user_id'),
            String(row['device_id']),
            String(row['refresh_token_hash']),
            row['previous_token_hash'] ?? null,
            toIso(row['rotated_at']),
            row['grace_refresh_token'] ?? null,
            toIso(row['grace_expires_at']),
            toIso(row['expires_at']) ?? new Date().toISOString(),
            toIso(row['revoked_at']),
            toIso(row['created_at']) ?? new Date().toISOString(),
          ],
        );
      }
      counts['sessions'] = rows.length;
    }

    // Refresh token history
    if (await tableExists(sqlite, 'session_token_history')) {
      const rows = (await sqlite.execute('SELECT * FROM session_token_history')).rows;
      for (const row of rows) {
        await client.query(
          `INSERT INTO session_token_history (token_hash, session_id, user_id, rotated_at)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (token_hash) DO NOTHING`,
          [
            String(row['token_hash']),
            requireUuid(row['session_id'], 'session_token_history', 'session_id'),
            requireUuid(row['user_id'], 'session_token_history', 'user_id'),
            toIso(row['rotated_at']) ?? new Date().toISOString(),
          ],
        );
      }
      counts['session_token_history'] = rows.length;
    }

    // Devices
    if (await tableExists(sqlite, 'devices')) {
      const rows = (await sqlite.execute('SELECT * FROM devices')).rows;
      for (const row of rows) {
        await client.query(
          `INSERT INTO devices (user_id, id, name, public_key_hex, last_seen_at, created_at)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (user_id, id) DO NOTHING`,
          [
            requireUuid(row['user_id'], 'devices', 'user_id'),
            String(row['id']),
            String(row['name']),
            row['public_key_hex'] ?? null,
            toIso(row['last_seen_at']) ?? new Date().toISOString(),
            toIso(row['created_at']) ?? new Date().toISOString(),
          ],
        );
      }
      counts['devices'] = rows.length;
    }

    // Sync state
    if (await tableExists(sqlite, 'user_sync_state')) {
      const rows = (await sqlite.execute('SELECT * FROM user_sync_state')).rows;
      for (const row of rows) {
        await client.query(
          `INSERT INTO user_sync_state (
             user_id, latest_seq, min_retained_seq, snapshot_key, snapshot_seq, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (user_id) DO UPDATE SET
             latest_seq = GREATEST(user_sync_state.latest_seq, EXCLUDED.latest_seq),
             min_retained_seq = GREATEST(user_sync_state.min_retained_seq, EXCLUDED.min_retained_seq),
             snapshot_key = COALESCE(EXCLUDED.snapshot_key, user_sync_state.snapshot_key),
             snapshot_seq = GREATEST(user_sync_state.snapshot_seq, EXCLUDED.snapshot_seq),
             updated_at = EXCLUDED.updated_at`,
          [
            requireUuid(row['user_id'], 'user_sync_state', 'user_id'),
            Number(row['latest_seq'] ?? 0),
            Number(row['min_retained_seq'] ?? 0),
            row['snapshot_key'] ?? null,
            Number(row['snapshot_seq'] ?? 0),
            toIso(row['updated_at']) ?? new Date().toISOString(),
          ],
        );
      }
      counts['user_sync_state'] = rows.length;
    }

    // Sync changelog
    if (await tableExists(sqlite, 'sync_changelog')) {
      const rows = (await sqlite.execute('SELECT * FROM sync_changelog')).rows;
      for (const row of rows) {
        const payload = Buffer.from(String(row['delta']), 'utf8');
        await client.query(
          `INSERT INTO sync_changelog (
             user_id, seq, delta_id, device_id, payload, byte_length, created_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (user_id, delta_id) DO NOTHING`,
          [
            requireUuid(row['user_id'], 'sync_changelog', 'user_id'),
            Number(row['seq']),
            String(row['delta_id']),
            String(row['device_id']),
            payload,
            Number(row['byte_length'] ?? payload.byteLength),
            toIso(row['received_at']) ?? new Date().toISOString(),
          ],
        );
      }
      counts['sync_changelog'] = rows.length;
    }

    // Email verifications
    if (await tableExists(sqlite, 'email_verifications')) {
      const rows = (await sqlite.execute('SELECT * FROM email_verifications')).rows;
      for (const row of rows) {
        await client.query(
          `INSERT INTO email_verifications (
             email, otp_code_hash, attempts, expires_at, last_sent_at, created_at
           ) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (email) DO NOTHING`,
          [
            String(row['email']).toLowerCase().trim(),
            String(row['otp_code_hash']),
            Number(row['attempts'] ?? 0),
            toIso(row['expires_at']) ?? new Date().toISOString(),
            toIso(row['last_sent_at']) ?? new Date().toISOString(),
            toIso(row['created_at']) ?? new Date().toISOString(),
          ],
        );
      }
      counts['email_verifications'] = rows.length;
    }

    // Blob metadata
    if (await tableExists(sqlite, 'user_blobs')) {
      const rows = (await sqlite.execute('SELECT * FROM user_blobs')).rows;
      for (const row of rows) {
        const userId = row['user_id'] == null ? null : requireUuid(row['user_id'], 'user_blobs', 'user_id');
        await client.query(
          `INSERT INTO user_blobs (
             blob_key, user_id, sha256, byte_length, status, created_at, deleted_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (blob_key) DO NOTHING`,
          [
            String(row['blob_key']),
            userId,
            String(row['sha256']),
            Number(row['byte_length']),
            String(row['status']),
            toIso(row['created_at']) ?? new Date().toISOString(),
            toIso(row['deleted_at']),
          ],
        );
      }
      counts['user_blobs'] = rows.length;
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
    sqlite.close();
  }

  for (const [table, count] of Object.entries(counts)) {
    console.info(`[migrate] ${table}: ${count} source row(s) processed`);
  }
  console.info('[migrate] SQLite -> PostgreSQL migration complete.');
}

main().catch((err) => {
  console.error('[migrate] Failed:', err);
  process.exit(1);
});
