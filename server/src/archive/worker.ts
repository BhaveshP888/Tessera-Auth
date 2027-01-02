import {
  isPrivateOrLocalTarget,
  sanitizeArchivedHtml,
  sealArchiveJobHtml,
} from '@tessera/core';

export interface CapturedPageOutput {
  html: string;
  title: string;
  finalUrl: string;
  truncatedAssets?: number;
}

export type PageCaptureFn = (url: string) => Promise<CapturedPageOutput>;

export interface ArchiveWorkerConfig {
  apiBaseUrl: string;
  workerSecret: string;
  capturePage?: PageCaptureFn;
  fetchFn?: typeof fetch;
}

interface ClaimedJob {
  id: string;
  userId: string;
  bookmarkId: string;
  url: string;
  recipientPublicKeyHex: string;
  attempts: number;
}

/**
 * Optional Apache-2.0 Playwright capture adapter.
 * Dynamically imports `playwright` so the core API server has zero Chromium
 * dependency when running on lightweight hosts like Render Free.
 *
 * To run a dedicated worker container:
 *   npm install playwright && npx playwright install chromium
 *   API_BASE_URL=https://... ARCHIVE_WORKER_SECRET=... bun run server/src/archive/worker.ts
 */
export async function capturePageWithPlaywright(url: string): Promise<CapturedPageOutput> {
  if (isPrivateOrLocalTarget(url)) {
    throw new Error('Refusing to capture private or loopback URL.');
  }

  let playwrightMod: {
    chromium: {
      launch: (opts: { headless: boolean }) => Promise<{
        newPage: () => Promise<{
          route: (pattern: string, handler: (route: { request: () => { url: () => string }; abort: () => Promise<void>; continue: () => Promise<void> }) => Promise<void>) => Promise<void>;
          goto: (target: string, opts: { waitUntil: string; timeout: number }) => Promise<unknown>;
          content: () => Promise<string>;
          title: () => Promise<string>;
          url: () => string;
          close: () => Promise<void>;
        }>;
        close: () => Promise<void>;
      }>;
    };
  };

  try {
    // Dynamic string import keeps tsc/bundlers happy when playwright isn't installed.
    const moduleName = 'playwright';
    playwrightMod = (await import(moduleName)) as typeof playwrightMod;
  } catch {
    throw new Error(
      'Playwright is not installed on this worker. Install `playwright` (Apache-2.0) and Chromium to run full-page cloud archiving.',
    );
  }

  const browser = await playwrightMod.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    // SSRF defense: abort any sub-request targeting private/loopback networks.
    await page.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (/^https?:\/\//i.test(reqUrl) && isPrivateOrLocalTarget(reqUrl)) {
        await route.abort();
        return;
      }
      await route.continue();
    });

    await page.goto(url, { waitUntil: 'networkidle', timeout: 25_000 });
    const finalUrl = page.url();
    if (isPrivateOrLocalTarget(finalUrl)) {
      throw new Error('Redirect to private or loopback URL blocked.');
    }
    const [html, title] = await Promise.all([page.content(), page.title()]);
    await page.close();
    return { html, title, finalUrl };
  } finally {
    await browser.close();
  }
}

/**
 * Processes a single queued archive job:
 *   claim -> capture -> sanitize -> X25519 seal -> presign PUT to R2 -> complete
 * Plaintext HTML is never persisted on the worker or API server.
 */
export async function runOneArchiveJob(config: ArchiveWorkerConfig): Promise<{
  processed: boolean;
  jobId?: string;
  status?: 'completed' | 'failed';
  error?: string;
}> {
  const fetchFn = config.fetchFn ?? globalThis.fetch;
  const capturePage = config.capturePage ?? capturePageWithPlaywright;
  const baseUrl = config.apiBaseUrl.replace(/\/+$/, '');
  const headers = {
    'Content-Type': 'application/json',
    'X-Archive-Worker-Secret': config.workerSecret,
  };

  const claimRes = await fetchFn(`${baseUrl}/api/archive/worker/claim`, {
    method: 'POST',
    headers,
    body: '{}',
  });
  if (!claimRes.ok) {
    throw new Error(`Claim failed with HTTP ${claimRes.status}`);
  }
  const claimBody = (await claimRes.json()) as { job: ClaimedJob | null };
  const job = claimBody.job;
  if (!job) {
    return { processed: false };
  }

  const reportFailure = async (errorMessage: string, retryable: boolean): Promise<void> => {
    await fetchFn(`${baseUrl}/api/archive/worker/${encodeURIComponent(job.id)}/fail`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ error: errorMessage.slice(0, 256), retryable }),
    }).catch(() => {});
  };

  try {
    if (isPrivateOrLocalTarget(job.url)) {
      await reportFailure('Private or loopback URL blocked.', false);
      return { processed: true, jobId: job.id, status: 'failed', error: 'SSRF blocked' };
    }

    const captured = await capturePage(job.url);
    const sanitized = sanitizeArchivedHtml(captured.html, { title: captured.title });
    if (sanitized.truncated) {
      await reportFailure('Captured page exceeds 12 MB uncompressed limit.', false);
      return { processed: true, jobId: job.id, status: 'failed', error: 'Oversized HTML' };
    }

    const sealed = await sealArchiveJobHtml(sanitized.html, job.recipientPublicKeyHex, job.id);
    if (!sealed.success) {
      await reportFailure(sealed.error, false);
      return { processed: true, jobId: job.id, status: 'failed', error: sealed.error };
    }

    const presignRes = await fetchFn(
      `${baseUrl}/api/archive/worker/${encodeURIComponent(job.id)}/presign-upload`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sha256: sealed.sha256,
          byteLength: sealed.byteLength,
        }),
      },
    );
    if (!presignRes.ok) {
      const msg = `Presign upload failed (${presignRes.status})`;
      await reportFailure(msg, presignRes.status >= 500);
      return { processed: true, jobId: job.id, status: 'failed', error: msg };
    }
    const presignData = (await presignRes.json()) as {
      blobKey: string;
      uploadUrl: string;
      requiredHeaders?: Record<string, string>;
    };

    const putBody = new Uint8Array(sealed.ciphertextBytes.byteLength);
    putBody.set(sealed.ciphertextBytes);
    const putRes = await fetchFn(presignData.uploadUrl, {
      method: 'PUT',
      headers: {
        ...(presignData.requiredHeaders ?? {}),
        'Content-Type': 'application/octet-stream',
      },
      body: putBody,
    });
    if (!putRes.ok) {
      const msg = `R2 upload failed (${putRes.status})`;
      await reportFailure(msg, putRes.status >= 500);
      return { processed: true, jobId: job.id, status: 'failed', error: msg };
    }

    const completeRes = await fetchFn(
      `${baseUrl}/api/archive/worker/${encodeURIComponent(job.id)}/complete`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          blobKey: presignData.blobKey,
          sha256: sealed.sha256,
          nonce: sealed.nonce,
          workerPublicKeyHex: sealed.workerPublicKeyHex,
          byteLength: sealed.byteLength,
          uncompressedBytes: sealed.uncompressedBytes,
          title: captured.title.slice(0, 512),
          finalUrl: captured.finalUrl,
          compression: sealed.compression,
          truncatedAssets: captured.truncatedAssets ?? 0,
        }),
      },
    );
    if (!completeRes.ok) {
      const msg = `Complete call failed (${completeRes.status})`;
      await reportFailure(msg, completeRes.status >= 500);
      return { processed: true, jobId: job.id, status: 'failed', error: msg };
    }

    return { processed: true, jobId: job.id, status: 'completed' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Archive worker error';
    await reportFailure(message, true);
    return { processed: true, jobId: job.id, status: 'failed', error: message };
  }
}

// Allow direct execution: API_BASE_URL=... ARCHIVE_WORKER_SECRET=... bun run server/src/archive/worker.ts
const isMain =
  typeof process !== 'undefined' &&
  process.argv[1]?.replace(/\\/g, '/').endsWith('server/src/archive/worker.ts');

if (isMain) {
  const apiBaseUrl = process.env['API_BASE_URL'] ?? '';
  const workerSecret = process.env['ARCHIVE_WORKER_SECRET'] ?? '';
  if (!apiBaseUrl || workerSecret.length < 16) {
    console.error('[archive-worker] Set API_BASE_URL and ARCHIVE_WORKER_SECRET (>=16 chars).');
    process.exit(1);
  }
  const pollMs = Math.max(2_000, Number.parseInt(process.env['ARCHIVE_POLL_INTERVAL_MS'] ?? '5000', 10) || 5_000);
  let stopping = false;
  process.on('SIGTERM', () => {
    stopping = true;
  });
  process.on('SIGINT', () => {
    stopping = true;
  });

  void (async () => {
    console.log(`[archive-worker] Started polling ${apiBaseUrl} every ${pollMs}ms`);
    while (!stopping) {
      try {
        const res = await runOneArchiveJob({ apiBaseUrl, workerSecret });
        if (res.processed) {
          console.log(`[archive-worker] Job ${res.jobId}: ${res.status}${res.error ? ` (${res.error})` : ''}`);
          continue; // Immediately drain next queued job.
        }
      } catch (err) {
        console.error('[archive-worker] Poll error:', err instanceof Error ? err.message : err);
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    console.log('[archive-worker] Stopped cleanly.');
  })();
}
