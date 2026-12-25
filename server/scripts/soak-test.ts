import { performance } from 'node:perf_hooks';
import type { SyncDelta } from '@tessera/schemas';

import { buildServer } from '../src/app.js';
import { signAccessToken } from '../src/auth/jwt.js';
import { MemoryCacheStore } from '../src/cache/redis.js';
import { TesseraDatabase } from '../src/db/sqlite.js';
import { InMemorySyncNotifier, MAX_SSE_CONNECTIONS_PER_USER } from '../src/sync/notifier.js';

interface LatencyStats {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

function summarize(samples: number[]): LatencyStats {
  if (samples.length === 0) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  return {
    count: sorted.length,
    p50: Number(pick(0.5).toFixed(2)),
    p95: Number(pick(0.95).toFixed(2)),
    p99: Number(pick(0.99).toFixed(2)),
    max: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
  };
}

function makeDelta(id: string, deviceId: string, entityId: string, lamportTs: number): SyncDelta {
  return {
    id,
    entityType: 'bookmark',
    entityId,
    deviceId,
    lamportTs,
    vectorClock: { [deviceId]: lamportTs },
    ciphertext: Buffer.from(`encrypted-payload-${id}-${'x'.repeat(256)}`).toString('base64'),
    nonce: 'bm9uY2UxMjM0NTY3ODkwMTI=',
    createdAt: new Date().toISOString(),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runSoak(): Promise<void> {
  process.env['NODE_ENV'] = 'test';
  process.env['AUTH_SECRET'] = process.env['AUTH_SECRET'] || 'soak-test-jwt-secret-at-least-32-chars-long';

  const db = new TesseraDatabase(':memory:');
  const cache = new MemoryCacheStore();
  const notifier = new InMemorySyncNotifier();
  const app = await buildServer({
    db,
    cache,
    blobStorage: {
      isConfigured: true,
      presignPut: ({ key }) => ({
        url: `https://r2.invalid/${key}`,
        requiredHeaders: {},
      }),
      presignGet: ({ key }) => `https://r2.invalid/${key}`,
      headObject: async () => ({ exists: false }),
      deleteObject: async () => {},
    },
    syncNotifier: notifier,
  });

  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const baseUrl = address.replace('[::1]', '127.0.0.1');

  const users = [
    { id: '11111111-1111-4111-8111-111111111111', email: 'u1@example.com' },
    { id: '22222222-2222-4222-8222-222222222222', email: 'u2@example.com' },
    { id: '33333333-3333-4333-8333-333333333333', email: 'u3@example.com' },
    { id: '44444444-4444-4444-8444-444444444444', email: 'u4@example.com' },
  ];

  const tokens = new Map<string, string>();
  for (const user of users) {
    await db.createUser({
      id: user.id,
      email: user.email,
      authKeyHash: 'a'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });
    const token = signAccessToken(user.id, user.email, 'soak-dev', 0);
    tokens.set(user.id, token);
  }

  // Event loop lag monitor
  let maxEventLoopLagMs = 0;
  let lastTick = performance.now();
  const lagTimer = setInterval(() => {
    const now = performance.now();
    const drift = now - lastTick - 10;
    if (drift > maxEventLoopLagMs) maxEventLoopLagMs = drift;
    lastTick = now;
  }, 10);

  const memStart = process.memoryUsage();
  const pushLatencies: number[] = [];
  const pullLatencies: number[] = [];
  const findings: string[] = [];

  try {
    // 1. Multi-device concurrent push/pull storm + duplicate idempotency
    console.log('\n[1/5] Multi-device concurrent sync storm (4 users x 4 devices)...');
    const devicesPerUser = 4;
    const waves = 15;
    const stormStart = performance.now();

    const tasks: Array<Promise<void>> = [];
    for (const user of users) {
      const token = tokens.get(user.id)!;
      for (let d = 0; d < devicesPerUser; d += 1) {
        const deviceId = `${user.id.slice(0, 4)}-dev-${d}`;
        tasks.push(
          (async () => {
            let cursor = 0;
            for (let w = 1; w <= waves; w += 1) {
              const delta = makeDelta(`${deviceId}-w${w}`, deviceId, `bm-${deviceId}-${w}`, w);
              // Include a duplicate on every 5th wave to verify server idempotency under concurrency
              const deltas = w % 5 === 0 ? [delta, delta] : [delta];

              const t0 = performance.now();
              const pushRes = await fetch(`${baseUrl}/api/sync/push`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ deviceId, deltas, clientCursor: cursor }),
              });
              pushLatencies.push(performance.now() - t0);
              if (pushRes.status !== 200) {
                findings.push(`FAIL: push returned ${pushRes.status} for ${deviceId} wave ${w}`);
              }

              const t1 = performance.now();
              const pullRes = await fetch(`${baseUrl}/api/sync/pull`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ deviceId, sinceCursor: cursor, limit: 100 }),
              });
              pullLatencies.push(performance.now() - t1);
              if (pullRes.status !== 200) {
                findings.push(`FAIL: pull returned ${pullRes.status} for ${deviceId} wave ${w}`);
              } else {
                const body = (await pullRes.json()) as { nextCursor: number; deltas: SyncDelta[] };
                cursor = Math.max(cursor, body.nextCursor);
              }
            }
          })(),
        );
      }
    }

    await Promise.all(tasks);
    const stormDurationMs = performance.now() - stormStart;

    // Verify exact expected delta count & zero cross-user leakage (paginated with limit=100)
    for (const user of users) {
      const token = tokens.get(user.id)!;
      const collected: SyncDelta[] = [];
      let cursor = 0;
      while (true) {
        const pullRes = await fetch(`${baseUrl}/api/sync/pull`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ deviceId: 'verify-dev', sinceCursor: cursor, limit: 100 }),
        });
        if (pullRes.status !== 200) {
          findings.push(`FAIL: verify pull returned ${pullRes.status} for ${user.email}`);
          break;
        }
        const body = (await pullRes.json()) as {
          deltas: SyncDelta[];
          nextCursor: number;
          hasMore: boolean;
        };
        collected.push(...body.deltas);
        cursor = body.nextCursor;
        if (!body.hasMore || body.deltas.length === 0) break;
      }
      const expected = devicesPerUser * waves;
      const wrongTenant = collected.filter((d) => !d.deviceId.startsWith(user.id.slice(0, 4)));
      if (collected.length !== expected) {
        findings.push(
          `FAIL: user ${user.email} expected ${expected} unique deltas, got ${collected.length}`,
        );
      }
      if (wrongTenant.length > 0) {
        findings.push(`CRITICAL: cross-tenant delta leak detected for ${user.email}!`);
      }
    }

    console.log(
      `  Done in ${stormDurationMs.toFixed(0)}ms | throughput=${(((pushLatencies.length + pullLatencies.length) / stormDurationMs) * 1000).toFixed(1)} req/s`,
    );

    // 2. SSE connection cap, live fan-out, and disconnect cleanup leak check
    console.log('\n[2/5] SSE connection cap, live fan-out, and cleanup check...');
    const u1 = users[0]!;
    const u1Token = tokens.get(u1.id)!;
    const sseControllers: AbortController[] = [];
    const sseReceived = new Map<number, number>();
    const sseReaders: Array<Promise<void>> = [];

    for (let i = 0; i < MAX_SSE_CONNECTIONS_PER_USER; i += 1) {
      const ac = new AbortController();
      sseControllers.push(ac);
      const res = await fetch(`${baseUrl}/api/sync/events`, {
        headers: { Authorization: `Bearer ${u1Token}` },
        signal: ac.signal,
      });
      if (res.status !== 200 || !res.body) {
        findings.push(`FAIL: SSE stream #${i + 1} failed with status ${res.status}`);
        continue;
      }
      const reader = res.body.getReader();
      sseReaders.push(
        (async () => {
          const decoder = new TextDecoder();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done || !value) break;
              const chunk = decoder.decode(value, { stream: true });
              if (chunk.includes('data:')) {
                sseReceived.set(i, (sseReceived.get(i) ?? 0) + 1);
              }
            }
          } catch {
            // Expected on abort
          }
        })(),
      );
    }

    // 21st connection must be rejected with 429
    const overflowRes = await fetch(`${baseUrl}/api/sync/events`, {
      headers: { Authorization: `Bearer ${u1Token}` },
    });
    if (overflowRes.status !== 429) {
      findings.push(
        `FAIL: 21st SSE stream returned ${overflowRes.status}, expected 429`,
      );
    }

    // Trigger push and verify fan-out
    await fetch(`${baseUrl}/api/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u1Token}` },
      body: JSON.stringify({
        deviceId: '1111-dev-0',
        deltas: [makeDelta('sse-fanout-1', '1111-dev-0', 'bm-sse-1', 99)],
        clientCursor: 0,
      }),
    });
    await sleep(150);
    const deliveredCount = sseReceived.size;
    console.log(
      `  Active SSE=${notifier.getActiveConnectionCount(u1.id)} | 21st=${overflowRes.status} | fanout=${deliveredCount}/${MAX_SSE_CONNECTIONS_PER_USER}`,
    );
    if (deliveredCount < MAX_SSE_CONNECTIONS_PER_USER) {
      findings.push(
        `FAIL: SSE fan-out only reached ${deliveredCount}/${MAX_SSE_CONNECTIONS_PER_USER} sockets`,
      );
    }

    for (const ac of sseControllers) ac.abort();
    await Promise.allSettled(sseReaders);
    await sleep(200);
    const leakedSse = notifier.getActiveConnectionCount(u1.id);
    if (leakedSse > 0) {
      findings.push(`LEAK: ${leakedSse} SSE listeners remained active after aborting all clients`);
    } else {
      console.log('  SSE cleanup verified: 0 leaked listeners.');
    }

    // 3. Loophole probe: Push delta referencing a missing/unverified blob
    console.log('\n[3/5] Loophole probe: unverified blob delta commit...');
    const u2 = users[1]!;
    const u2Token = tokens.get(u2.id)!;
    const bogusBlobKey = `users/${u2.id}/blobs/does-not-exist-soak`;
    const bogusDelta: SyncDelta = {
      ...makeDelta('bogus-blob-delta-1', '2222-dev-0', 'bm-bogus-1', 100),
      blobKeys: [bogusBlobKey],
    };
    const bogusPush = await fetch(`${baseUrl}/api/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2Token}` },
      body: JSON.stringify({
        deviceId: '2222-dev-0',
        deltas: [bogusDelta],
        clientCursor: 0,
      }),
    });
    const u2PullAfter = await fetch(`${baseUrl}/api/sync/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2Token}` },
      body: JSON.stringify({ deviceId: '2222-dev-0', sinceCursor: 0, limit: 100 }),
    });
    const u2Body = (await u2PullAfter.json()) as { deltas?: SyncDelta[] };
    const leakedBogus = (u2Body.deltas ?? []).some((d) => d.id === 'bogus-blob-delta-1');
    console.log(`  push status=${bogusPush.status} | dangling delta persisted=${leakedBogus}`);
    if (leakedBogus) {
      findings.push(
        'HIGH LOOPHOLE: /api/sync/push committed a delta with an unverified/missing blob BEFORE verifyUploadedBlobs() rejected it with 400.',
      );
    }

    // 4. Loophole probe: Cross-user blob & snapshot IDOR
    console.log('\n[4/5] Loophole probe: cross-user IDOR on blobs & checkpoint...');
    const u1BlobKey = `users/${u1.id}/blobs/private-file`;
    const idorDownload = await fetch(`${baseUrl}/api/blobs/presign-download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2Token}` },
      body: JSON.stringify({ blobKeys: [u1BlobKey] }),
    });
    const idorCheckpoint = await fetch(`${baseUrl}/api/sync/checkpoint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2Token}` },
      body: JSON.stringify({
        snapshotKey: `users/${u1.id}/snapshots/1-abc`,
        snapshotSeq: 1,
      }),
    });
    const idorPush = await fetch(`${baseUrl}/api/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2Token}` },
      body: JSON.stringify({
        deviceId: '2222-dev-0',
        deltas: [
          {
            ...makeDelta('idor-blob-push-1', '2222-dev-0', 'bm-idor-1', 101),
            blobKeys: [u1BlobKey],
          },
        ],
        clientCursor: 0,
      }),
    });
    console.log(
      `  blob push IDOR=${idorPush.status} | blob download IDOR=${idorDownload.status} | checkpoint IDOR=${idorCheckpoint.status}`,
    );
    if (idorPush.status !== 403) {
      findings.push(`CRITICAL: blob push IDOR returned ${idorPush.status}, expected 403`);
    }
    if (idorDownload.status !== 403) {
      findings.push(`CRITICAL: blob download IDOR returned ${idorDownload.status}, expected 403`);
    }
    if (idorCheckpoint.status !== 403) {
      findings.push(`CRITICAL: checkpoint IDOR returned ${idorCheckpoint.status}, expected 403`);
    }

    // 5. Loophole probe: Rate limiting on /api/sync/pull burst
    console.log('\n[5/5] Loophole probe: burst rate limiting on /api/sync/pull (80 reqs)...');
    const burstStatuses = await Promise.all(
      Array.from({ length: 80 }, () =>
        fetch(`${baseUrl}/api/sync/pull`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u1Token}` },
          body: JSON.stringify({ deviceId: 'burst-dev', sinceCursor: 0, limit: 1 }),
        }).then((r) => r.status),
      ),
    );
    const rateLimitedCount = burstStatuses.filter((s) => s === 429).length;
    console.log(`  80 rapid pulls -> ${rateLimitedCount} returned 429`);
    if (rateLimitedCount === 0) {
      findings.push(
        'MEDIUM/HIGH GAP: /api/sync/pull (and /api/sync/push, /api/blobs/*) has no rate limiting — 80 concurrent bursts all returned 200.',
      );
    }

    await sleep(50);
    const memEnd = process.memoryUsage();
    console.log('\n=== METRICS SUMMARY ===');
    console.log('Push latency (ms):', summarize(pushLatencies));
    console.log('Pull latency (ms):', summarize(pullLatencies));
    console.log(`Max event-loop lag: ${maxEventLoopLagMs.toFixed(2)}ms`);
    console.log(
      `RSS: ${(memStart.rss / 1024 / 1024).toFixed(1)} MB -> ${(memEnd.rss / 1024 / 1024).toFixed(1)} MB | HeapUsed: ${(memStart.heapUsed / 1024 / 1024).toFixed(1)} MB -> ${(memEnd.heapUsed / 1024 / 1024).toFixed(1)} MB`,
    );
    console.log('\n=== FINDINGS ===');
    if (findings.length === 0) {
      console.log('Zero failures or loopholes detected.');
    } else {
      for (const f of findings) {
        console.log(`- ${f}`);
      }
    }
  } finally {
    clearInterval(lagTimer);
    await app.close();
    await db.close();
  }
}

await runSoak();
