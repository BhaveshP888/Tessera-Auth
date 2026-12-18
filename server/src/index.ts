import { buildServer } from './app.js';
import { createDatabase } from './db/index.js';
import { createCacheStore } from './cache/redis.js';
import { createBlobStorage, runBlobGarbageCollection } from './storage/r2.js';

const PORT = parseInt(process.env['PORT'] || '8787', 10);
const HOST = process.env['HOST'] || '0.0.0.0';
const SESSION_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

const start = async () => {
  const db = createDatabase();
  const cache = createCacheStore();
  const blobStorage = createBlobStorage();
  let pruneTimer: ReturnType<typeof setInterval> | null = null;
  let isShuttingDown = false;

  try {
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
      try {
        await app.close();
        await db.close();
      } catch (err) {
        console.error('[Tessera] Shutdown error:', err);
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
