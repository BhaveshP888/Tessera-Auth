import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

  const pool = new Pool({
    connectionString: url,
    max: 1,
    connectionTimeoutMillis: 15_000,
    ssl: url.includes('sslmode=disable') ? false : { rejectUnauthorized: false },
  });

  const applied: string[] = [];
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const migrationsDir = path.resolve(__dirname, 'migrations');
    if (!fs.existsSync(migrationsDir)) {
      return applied;
    }

    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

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
    client.release();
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
