import { buildServer } from './app.js';
import { createDatabase } from './db/index.js';
import { createCacheStore } from './cache/redis.js';
import { createBlobStorage, runBlobGarbageCollection } from './storage/r2.js';
import { getJwtSecret } from './auth/jwt.js';
import { hashAuthKey } from './auth/hash.js';
import { encryptDatabaseSecret } from './auth/secret-crypto.js';

const PORT = parseInt(process.env['PORT'] || '8787', 10);
const HOST = process.env['HOST'] || '0.0.0.0';
const SESSION_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

function validateProductionConfig(): void {
  if (process.env['NODE_ENV'] !== 'production') return;
  // Fail fast at boot when required production secrets are missing or weak.
  getJwtSecret();
  hashAuthKey('startup-validation');
  encryptDatabaseSecret('startup-validation');
  if (!process.env['BREVO_API_KEY'] && !process.env['RESEND_API_KEY'] && !process.env['SMTP_HOST']) {
    console.warn(
      '[Tessera] No email provider configured (BREVO_API_KEY/RESEND_API_KEY/SMTP_HOST); OTP delivery will fail in production.',
    );
  }
  if (!process.env['UPSTASH_REDIS_REST_URL'] || !process.env['UPSTASH_REDIS_REST_TOKEN']) {
    console.warn(
      '[Tessera] Upstash Redis is not configured; rate limiting will fail closed in production.',
    );
  }
}

const start = async () => {
  validateProductionConfig();
  const db = createDatabase();
  const cache = createCacheStore();
  const blobStorage = createBlobStorage();
  let pruneTimer: ReturnType<typeof setInterval> | null = null;
  let isShuttingDown = false;

  try {
    process.on('unhandledRejection', (reason: unknown) => {
      console.error('[Tessera UnhandledRejection]', reason instanceof Error ? reason.stack ?? reason.message : reason);
    });
    process.on('uncaughtException', (err: Error) => {
      console.error('[Tessera UncaughtException]', err.stack ?? err.message);
      process.exit(1);
    });

    const app = await buildServer({ db, cache, blobStorage });
    await app.listen({ port: PORT, host: HOST });
    console.info(`Tessera Sync Relay server listening at http://${HOST}:${PORT}`);

    pruneTimer = setInterval(() => {
      void db.pruneExpiredSessions().catch((err) => {
        console.warn('[Session Prune Warning]:', (err as Error).message);
      });
      void runBlobGarbageCollection(db, blobStorage).catch((err) => {
        console.warn('[Blob GC Warning]:', (err as Error).message);
      });
    }, SESSION_PRUNE_INTERVAL_MS);
    pruneTimer.unref?.();

    const shutdown = async (signal: string) => {
      if (isShuttingDown) return;
      isShuttingDown = true;
      console.info(`[Tessera] Received ${signal}, draining connections...`);
      if (pruneTimer) clearInterval(pruneTimer);
      const forceExitTimer = setTimeout(() => {
        console.error('[Tessera] Shutdown timed out after 8s, forcing exit.');
        process.exit(1);
      }, 8_000);
      forceExitTimer.unref?.();
      try {
        await app.close();
        await db.close();
      } catch (err) {
        console.error('[Tessera] Shutdown error:', err);
      } finally {
        clearTimeout(forceExitTimer);
      }
      process.exit(0);
    };

    process.on('SIGTERM', () => {
      void shutdown('SIGTERM');
    });
    process.on('SIGINT', () => {
      void shutdown('SIGINT');
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    await db.close();
    process.exit(1);
  }
};

if (import.meta.main || process.argv[1]?.endsWith('src/index.ts')) {
  void start();
}
