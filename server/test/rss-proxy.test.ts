import { describe, expect, test } from 'bun:test';
import { buildServer } from '../src/app.js';
import { TesseraDatabase } from '../src/db/sqlite.js';
import { MemoryCacheStore } from '../src/cache/redis.js';
import { signAccessToken } from '../src/auth/jwt.js';

const SAMPLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Test Feed</title><link>https://example.org</link>
<item><title>Hello</title><link>https://example.org/hello</link></item></channel></rss>`;

async function createAuthedServer(options: { enableRssProxy: boolean; rssFetchOverride?: any }) {
  process.env['JWT_SECRET'] = 'test-jwt-secret-rss-proxy-1234567890abcdef';
  const db = new TesseraDatabase(':memory:');
  const user = await db.createUser({
    id: 'user-rss-1',
    email: 'rss-test@example.com',
    authKeyHash: 'hash',
    authKeySalt: 'salt',
    wrappedMasterKey: 'wrapped',
    wrappedMasterKeyNonce: 'nonce',
  });
  const token = signAccessToken(user.id, user.email, 'dev-rss');
  const app = await buildServer({
    db,
    cache: new MemoryCacheStore(),
    blobStorage: null,
    enableRssProxy: options.enableRssProxy,
    rssFetchOverride: options.rssFetchOverride,
  });
  return { app, db, token };
}

describe('RSS fetch proxy (/api/rss/fetch)', () => {
  test('returns 404 when ENABLE_RSS_PROXY is false', async () => {
    const { app, token } = await createAuthedServer({ enableRssProxy: false });
    const res = await app.inject({
      method: 'POST',
      url: '/api/rss/fetch',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'https://example.org/rss.xml' },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  test('enforces auth, SSRF block, 415 non-XML, 413 oversize, 304 passthrough, and cache', async () => {
    let calls = 0;
    const { app, token } = await createAuthedServer({
      enableRssProxy: true,
      rssFetchOverride: async (url: string) => {
        calls++;
        if (url.includes('html-page')) {
          return { finalUrl: url, contentType: 'text/html', html: '<html><body>hi</body></html>', statusCode: 200 };
        }
        if (url.includes('huge')) {
          return { finalUrl: url, contentType: 'application/xml', html: 'x'.repeat(1_600_000), statusCode: 200 };
        }
        if (url.includes('unchanged')) {
          return { finalUrl: url, contentType: 'application/rss+xml', html: '', statusCode: 304, etag: '"v1"' };
        }
        return {
          finalUrl: url,
          contentType: 'application/rss+xml',
          html: SAMPLE_RSS,
          statusCode: 200,
          etag: '"abc"',
        };
      },
    });

    // Unauthenticated
    const unauth = await app.inject({
      method: 'POST',
      url: '/api/rss/fetch',
      payload: { url: 'https://example.org/rss.xml' },
    });
    expect(unauth.statusCode).toBe(401);

    // SSRF private IP blocked
    const ssrf = await app.inject({
      method: 'POST',
      url: '/api/rss/fetch',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'http://127.0.0.1/secret.xml' },
    });
    expect(ssrf.statusCode).toBe(400);

    // Non-XML rejected with 415
    const html = await app.inject({
      method: 'POST',
      url: '/api/rss/fetch',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'https://example.org/html-page' },
    });
    expect(html.statusCode).toBe(415);

    // Oversize rejected with strict 413 (no silent truncation)
    const huge = await app.inject({
      method: 'POST',
      url: '/api/rss/fetch',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'https://example.org/huge.xml' },
    });
    expect(huge.statusCode).toBe(413);

    // Conditional 304 passthrough
    const notMod = await app.inject({
      method: 'POST',
      url: '/api/rss/fetch',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'https://example.org/unchanged.xml', etag: '"v1"' },
    });
    expect(notMod.statusCode).toBe(200);
    expect(notMod.json().notModified).toBe(true);

    // Fresh fetch + in-memory cache hit
    const callsBefore = calls;
    const first = await app.inject({
      method: 'POST',
      url: '/api/rss/fetch',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'https://example.org/feed.xml' },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().xml).toContain('Test Feed');
    const second = await app.inject({
      method: 'POST',
      url: '/api/rss/fetch',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'https://example.org/feed.xml' },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().cached).toBe(true);
    expect(calls).toBe(callsBefore + 1);

    await app.close();
  });
});
