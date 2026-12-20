import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIGRATION_LOCK_KEY = 918273645;

export function resolveMigrationsDir(): string {
  const candidates = [
    path.resolve(__dirname, 'migrations'),
    path.resolve(__dirname, '../src/db/migrations'),
    path.resolve(process.cwd(), 'server/src/db/migrations'),
    path.resolve(process.cwd(), 'src/db/migrations'),
  ];
  const found = candidates.find((dir) => fs.existsSync(dir));
  if (!found) {
    throw new Error(
      `Migrations directory not found. Looked in: ${candidates.join(', ')}`,
    );
  }
  return found;
}

export async function runPostgresMigrations(connectionString?: string): Promise<string[]> {
  const url =
    connectionString ||
    process.env['DATABASE_URL_UNPOOLED'] ||
    process.env['DIRECT_DATABASE_URL'] ||
    process.env['DATABASE_URL'];

  if (!url) {
    throw new Error(
      'DATABASE_URL_UNPOOLED, DIRECT_DATABASE_URL, or DATABASE_URL is required to run migrations.',
    );
  }

  const isSslDisabled = /[?&]sslmode=disable(?:&|$)/i.test(url);
  const normalizedUrl = isSslDisabled
    ? url
    : url.replace(/([?&]sslmode=)(?:prefer|require|verify-ca)(?=&|$)/i, '$1verify-full');

  const pool = new Pool({
    connectionString: normalizedUrl,
    max: 1,
    connectionTimeoutMillis: 15_000,
    ssl: isSslDisabled ? false : { rejectUnauthorized: true },
  });

  const applied: string[] = [];
  try {
    const client = await pool.connect();
    let lockAcquired = false;
    try {
      await client.query(`SELECT pg_advisory_lock($1)`, [MIGRATION_LOCK_KEY]);
      lockAcquired = true;

      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      const migrationsDir = resolveMigrationsDir();
      const files = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();

      if (files.length === 0) {
        throw new Error(`No migration .sql files found in ${migrationsDir}`);
      }

      for (const file of files) {
        const existing = await client.query(
          `SELECT 1 FROM schema_migrations WHERE version = $1`,
          [file],
        );
        if (existing.rowCount && existing.rowCount > 0) {
          continue;
        }

        const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query(`INSERT INTO schema_migrations (version) VALUES ($1)`, [file]);
          await client.query('COMMIT');
          applied.push(file);
          console.info(`[db:migrate] Applied ${file}`);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    } finally {
      if (lockAcquired) {
        try {
          await client.query(`SELECT pg_advisory_unlock($1)`, [MIGRATION_LOCK_KEY]);
        } catch (err) {
          console.warn('[db:migrate] Failed to release advisory lock:', (err as Error).message);
        }
      }
      client.release();
    }
  } finally {
    await pool.end();
  }

  return applied;
}

if (import.meta.main || process.argv[1]?.endsWith('migrate.ts')) {
  runPostgresMigrations()
    .then((applied) => {
      console.info(
        applied.length > 0
          ? `[db:migrate] Complete (${applied.length} migration(s) applied).`
          : '[db:migrate] Schema is already up to date.',
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error('[db:migrate] Migration failed:', err);
      process.exit(1);
    });
}
