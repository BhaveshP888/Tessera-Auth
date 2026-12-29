import { describe, expect, test } from 'bun:test';
import { buildServer } from '../src/app.js';
import { TesseraDatabase } from '../src/db/sqlite.js';
import { signAccessToken } from '../src/auth/jwt.js';
import {
  isBlockedIpAddress,
  resolveOEmbedEndpoint,
  safeDnsLookup,
  validatePublicTargetUrl,
} from '../src/unfurl/routes.js';

async function createAuthedTestApp(
  unfurlFetchOverride?: (
    url: string,
  ) => Promise<{ finalUrl: string; contentType: string; html: string; statusCode: number }>,
) {
  const db = new TesseraDatabase(':memory:');
  await db.initTables();
  const userId = 'u-unfurl-1';
  await db.createUser({
    id: userId,
    email: 'unfurl@example.com',
    authKeyHash: 'hash',
    authKeySalt: 'salt',
    wrappedMasterKey: 'wmk',
    wrappedMasterKeyNonce: 'nonce',
  });
  const token = signAccessToken(userId, 'unfurl@example.com', 'dev-1', 0);
  const app = await buildServer({ db, unfurlFetchOverride });
  return { app, token, db };
}

describe('Stateless /api/unfurl preview proxy', () => {
  test('blocks private, loopback, link-local, metadata, and IPv4-mapped IPv6 targets', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.5',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '::1',
      '::',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
    ]) {
      expect(isBlockedIpAddress(ip)).toBe(true);
    }
    expect(isBlockedIpAddress('93.184.216.34')).toBe(false);
    expect(validatePublicTargetUrl('http://localhost:3000/test')).toBeNull();
    expect(validatePublicTargetUrl('http://169.254.169.254/latest/meta-data')).toBeNull();
    expect(validatePublicTargetUrl('https://user:pass@example.com')).toBeNull();
    expect(validatePublicTargetUrl('file:///etc/passwd')).toBeNull();
    expect(validatePublicTargetUrl('https://example.com/article')?.toString()).toBe(
      'https://example.com/article',
    );
  });

  test('requires auth, rejects non-public URLs, and returns extracted metadata with no-store headers', async () => {
    const { app, token } = await createAuthedTestApp(async (url) => ({
      finalUrl: url,
      contentType: 'text/html; charset=utf-8',
      statusCode: 200,
      html: `
        <html><head>
          <meta property="og:title" content="Tessera Preview">
          <meta property="og:description" content="Zero-knowledge bookmarks">
          <meta property="og:image" content="/cover.webp">
          <link rel="icon" type="image/svg+xml" href="/icon.svg">
        </head></html>
      `,
    }));

    const unauth = await app.inject({
      method: 'POST',
      url: '/api/unfurl',
      payload: { url: 'https://example.com' },
    });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers['cache-control']).toBe('no-store');

    const ssrf = await app.inject({
      method: 'POST',
      url: '/api/unfurl',
      headers: { Authorization: `Bearer ${token}` },
      payload: { url: 'http://169.254.169.254/latest/meta-data' },
    });
    expect(ssrf.statusCode).toBe(400);

    const ok = await app.inject({
      method: 'POST',
      url: '/api/unfurl',
      headers: { Authorization: `Bearer ${token}` },
      payload: { url: 'https://example.com/post' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.headers['referrer-policy']).toBe('no-referrer');
    expect(ok.headers['x-robots-tag']).toBe('noindex, nofollow, noarchive');
    const body = ok.json() as { metadata: { title: string; description: string; previewImageUrl: string; faviconUrl: string } };
    expect(body.metadata.title).toBe('Tessera Preview');
    expect(body.metadata.description).toBe('Zero-knowledge bookmarks');
    expect(body.metadata.previewImageUrl).toBe('https://example.com/cover.webp');
    expect(body.metadata.faviconUrl).toBe('https://example.com/icon.svg');

    await app.close();
  });

  test('safeDnsLookup honors options.all array contract and blocks loopback IPs', async () => {
    const blockedAll = await new Promise<{ err: Error | null; addr: unknown }>((resolve) => {
      safeDnsLookup('127.0.0.1', { all: true }, (err, addr) => resolve({ err, addr }));
    });
    expect(blockedAll.err).toBeTruthy();

    const publicAll = await new Promise<{ err: Error | null; addr: unknown }>((resolve) => {
      safeDnsLookup('93.184.216.34', { all: true }, (err, addr) => resolve({ err, addr }));
    });
    expect(publicAll.err).toBeNull();
    expect(Array.isArray(publicAll.addr)).toBe(true);
    expect(publicAll.addr).toEqual([{ address: '93.184.216.34', family: 4 }]);

    const publicSingle = await new Promise<{ err: Error | null; addr: unknown; family?: number }>(
      (resolve) => {
        safeDnsLookup('93.184.216.34', { all: false }, (err, addr, family) =>
          resolve({ err, addr, family }),
        );
      },
    );
    expect(publicSingle.err).toBeNull();
    expect(publicSingle.addr).toBe('93.184.216.34');
    expect(publicSingle.family).toBe(4);
  });

  test('returns detectedKind for application/pdf and image/* without requiring HTML body', async () => {
    const pdfApp = await createAuthedTestApp(async (url) => ({
      finalUrl: url,
      contentType: 'application/pdf',
      statusCode: 200,
      html: '',
    }));
    const pdfRes = await pdfApp.app.inject({
      method: 'POST',
      url: '/api/unfurl',
      headers: { Authorization: `Bearer ${pdfApp.token}` },
      payload: { url: 'https://example.com/papers/zero-knowledge.pdf' },
    });
    expect(pdfRes.statusCode).toBe(200);
    const pdfBody = pdfRes.json() as {
      detectedKind: string;
      contentType: string;
      metadata: { title: string; previewImageUrl: string };
    };
    expect(pdfBody.detectedKind).toBe('pdf');
    expect(pdfBody.contentType).toBe('application/pdf');
    expect(pdfBody.metadata.title).toBe('zero knowledge');
    expect(pdfBody.metadata.previewImageUrl).toBe('');
    await pdfApp.app.close();

    const imgApp = await createAuthedTestApp(async (url) => ({
      finalUrl: url,
      contentType: 'image/webp; charset=binary',
      statusCode: 200,
      html: '',
    }));
    const imgRes = await imgApp.app.inject({
      method: 'POST',
      url: '/api/unfurl',
      headers: { Authorization: `Bearer ${imgApp.token}` },
      payload: { url: 'https://example.com/assets/diagram.webp' },
    });
    expect(imgRes.statusCode).toBe(200);
    const imgBody = imgRes.json() as {
      detectedKind: string;
      contentType: string;
      metadata: { title: string; previewImageUrl: string };
    };
    expect(imgBody.detectedKind).toBe('image');
    expect(imgBody.contentType).toBe('image/webp');
    expect(imgBody.metadata.title).toBe('diagram');
    expect(imgBody.metadata.previewImageUrl).toBe('https://example.com/assets/diagram.webp');
    await imgApp.app.close();
  });

  test('resolves public oEmbed endpoints for YouTube, Vimeo, Spotify, and SoundCloud', () => {
    expect(resolveOEmbedEndpoint('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.hostname).toBe(
      'www.youtube.com',
    );
    expect(resolveOEmbedEndpoint('https://youtu.be/dQw4w9WgXcQ')?.pathname).toBe('/oembed');
    expect(resolveOEmbedEndpoint('https://vimeo.com/123456789')?.hostname).toBe('vimeo.com');
    expect(resolveOEmbedEndpoint('https://open.spotify.com/track/abc')?.hostname).toBe(
      'open.spotify.com',
    );
    expect(resolveOEmbedEndpoint('https://soundcloud.com/artist/track')?.hostname).toBe(
      'soundcloud.com',
    );
    expect(resolveOEmbedEndpoint('https://example.com/article')).toBeNull();
  });
});
