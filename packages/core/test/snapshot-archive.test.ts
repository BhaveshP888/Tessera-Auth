import { describe, expect, it } from 'bun:test';
import { BookmarkSchema, FullArchiveMetaSchema, MAX_BLOB_UPLOAD_BYTES } from '@tessera/schemas';
import {
  FULL_ARCHIVE_LIMITS,
  LocalStoreEngine,
  MemoryArchiveBlobStore,
  MemoryStorageAdapter,
  SNAPSHOT_VIEWER_CSP,
  decryptFullArchiveHtml,
  encryptFullArchiveHtml,
  formatArchiveBytes,
  generateMasterKey,
  inlineCssAssetUrls,
  sanitizeArchivedHtml,
} from '../src/index.js';

describe('Full-Page Archive Serializer & Security', () => {
  it('strips scripts, active frames, inline handlers, base/refresh tags, and dangerous URIs', () => {
    const dirty = `<!DOCTYPE html>
<html>
<head>
  <meta http-equiv="Content-Security-Policy" content="default-src *">
  <meta http-equiv="refresh" content="0;url=https://evil.example">
  <base href="https://evil.example/">
  <link rel="preload" as="script" href="https://cdn.example/track.js">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="stylesheet" href="https://cdn.example/styles.css">
  <style>
    body { background: #111; color: #fff; }
    .evil { background-image: url(javascript:alert(1)); width: expression(alert(2)); }
  </style>
  <script src="https://evil.example/xss.js"></script>
</head>
<body onload="alert(1)">
  <h1 onclick="steal()">Hello World</h1>
  <img src="data:image/png;base64,iVBORw0KGgo=" onerror="alert(2)">
  <a href="javascript:alert(3)" ping="https://track.example">Bad link</a>
  <a href="data:text/html,<script>alert(4)</script>">Bad data URI</a>
  <a href="https://example.com/article">Good link</a>
  <iframe src="https://evil.example/embed"></iframe>
  <object data="https://evil.example/flash.swf"></object>
  <embed src="https://evil.example/plugin">
  <noscript><img src="https://pixel.example/t.gif"></noscript>
</body>
</html>`;

    const res = sanitizeArchivedHtml(dirty, { title: 'Test Snapshot' });
    expect(res.truncated).toBe(false);
    expect(res.html).toContain(SNAPSHOT_VIEWER_CSP);
    expect(res.html).toContain('Hello World');
    expect(res.html).toContain('data:image/png;base64,iVBORw0KGgo=');
    expect(res.html).toContain('background: #111');
    expect(res.html).toContain('https://example.com/article');

    expect(res.html).not.toMatch(/<script\b/i);
    expect(res.html).not.toMatch(/<iframe\b/i);
    expect(res.html).not.toMatch(/<object\b/i);
    expect(res.html).not.toMatch(/<embed\b/i);
    expect(res.html).not.toMatch(/<noscript\b/i);
    expect(res.html).not.toMatch(/<base\b/i);
    expect(res.html).not.toMatch(/http-equiv="refresh"/i);
    expect(res.html).not.toMatch(/default-src \*/i);
    expect(res.html).not.toMatch(/onclick=/i);
    expect(res.html).not.toMatch(/onload=/i);
    expect(res.html).not.toMatch(/onerror=/i);
    expect(res.html).not.toMatch(/ping=/i);
    expect(res.html).not.toMatch(/javascript:/i);
    expect(res.html).not.toMatch(/data:text\/html/i);
    expect(res.html).not.toMatch(/expression\(/i);
    expect(res.html).not.toMatch(/cdn\.example\/styles\.css/i);
    expect(res.html).not.toMatch(/fonts\.googleapis\.com/i);
  });

  it('wraps bare HTML fragments with doctype, CSP meta, and fallback title', () => {
    const res = sanitizeArchivedHtml('<article><p>Saved note</p></article>', { title: 'My <Title>' });
    expect(res.html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(res.html).toContain(SNAPSHOT_VIEWER_CSP);
    expect(res.html).toContain('<title>My &lt;Title&gt;</title>');
    expect(res.html).toContain('Saved note');
  });

  it('rejects snapshots exceeding MAX_HTML_BYTES', () => {
    const oversized = '<p>' + 'a'.repeat(FULL_ARCHIVE_LIMITS.MAX_HTML_BYTES + 100) + '</p>';
    const res = sanitizeArchivedHtml(oversized);
    expect(res.truncated).toBe(true);
    expect(res.html).toBe('');
  });

  it('inlines CSS url() assets while skipping private IPs and oversized fonts', async () => {
    const css = `
      .ok { background: url("/img/bg.png"); }
      .bigfont { src: url("https://cdn.example/huge.woff2"); }
      .priv { background: url("http://127.0.0.1/secret.png"); }
    `;
    const stats = { truncatedAssets: 0, inlinedBytes: 0 };
    const fetchedUrls: string[] = [];

    const out = await inlineCssAssetUrls(
      css,
      'https://example.com/blog/post',
      async (url, maxBytes) => {
        fetchedUrls.push(url);
        if (url.endsWith('.woff2')) {
          expect(maxBytes).toBe(FULL_ARCHIVE_LIMITS.MAX_FONT_BYTES);
          return { ok: false };
        }
        expect(maxBytes).toBe(FULL_ARCHIVE_LIMITS.MAX_ASSET_BYTES);
        return {
          ok: true,
          dataUrl: 'data:image/png;base64,AAAA',
          byteLength: 100,
        };
      },
      stats,
    );

    expect(out).toContain('url("data:image/png;base64,AAAA")');
    expect(fetchedUrls).toContain('https://example.com/img/bg.png');
    expect(fetchedUrls).toContain('https://cdn.example/huge.woff2');
    expect(fetchedUrls.some((u) => u.includes('127.0.0.1'))).toBe(false);
    expect(stats.truncatedAssets).toBe(1);
  });
});

describe('Full-Page Archive Binary Codec', () => {
  it('gzips, encrypts, verifies SHA-256, and decrypts HTML with AAD & key isolation', async () => {
    const masterKey = generateMasterKey();
    const vaultKey = generateMasterKey();
    const sample = sanitizeArchivedHtml(
      `<html><head><title>Archive</title></head><body>${'<p>Repeated archive text for gzip savings!</p>'.repeat(40)}</body></html>`,
    ).html;

    const encrypted = await encryptFullArchiveHtml(sample, masterKey, 'bm-1', {
      finalUrl: 'https://example.com/article',
      title: 'Archive',
      source: 'upload',
      storage: 'local',
      truncatedAssets: 2,
    });
    expect(encrypted.success).toBe(true);
    if (!encrypted.success) return;

    const parsedMeta = FullArchiveMetaSchema.parse(encrypted.meta);
    expect(parsedMeta.byteLength).toBe(encrypted.ciphertextBytes.byteLength);
    expect(parsedMeta.truncatedAssets).toBe(2);
    expect(parsedMeta.byteLength).toBeLessThan(parsedMeta.uncompressedBytes);

    // Bookmark schema accepts optional fullArchive metadata.
    const parsedBookmark = BookmarkSchema.parse({
      id: 'bm-1',
      url: 'https://example.com/article',
      title: 'Archive',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      fullArchive: parsedMeta,
    });
    expect(parsedBookmark.fullArchive?.sha256).toBe(parsedMeta.sha256);
    expect(MAX_BLOB_UPLOAD_BYTES).toBe(8 * 1024 * 1024);

    // Decrypt succeeds with matching key + bookmarkId.
    const decrypted = await decryptFullArchiveHtml(
      encrypted.ciphertextBytes,
      masterKey,
      'bm-1',
      parsedMeta,
    );
    expect(decrypted.success).toBe(true);
    if (decrypted.success) {
      expect(decrypted.html).toBe(sample);
    }

    // Wrong key (e.g. Vault isolation) fails cleanly.
    const wrongKey = await decryptFullArchiveHtml(
      encrypted.ciphertextBytes,
      vaultKey,
      'bm-1',
      parsedMeta,
    );
    expect(wrongKey.success).toBe(false);

    // Wrong bookmarkId (AAD mismatch) fails cleanly.
    const wrongId = await decryptFullArchiveHtml(
      encrypted.ciphertextBytes,
      masterKey,
      'bm-2',
      parsedMeta,
    );
    expect(wrongId.success).toBe(false);

    // Tampered ciphertext fails SHA-256 check immediately.
    const tampered = new Uint8Array(encrypted.ciphertextBytes);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    const tamperedRes = await decryptFullArchiveHtml(tampered, masterKey, 'bm-1', parsedMeta);
    expect(tamperedRes.success).toBe(false);
    if (!tamperedRes.success) {
      expect(tamperedRes.error).toContain('SHA-256');
    }

    expect(formatArchiveBytes(512)).toBe('512 B');
    expect(formatArchiveBytes(2048)).toBe('2.0 KB');
    expect(formatArchiveBytes(2 * 1024 * 1024)).toBe('2.00 MB');
  });

  it('saves, loads, deletes, and isolates full archives in LocalStoreEngine', async () => {
    const archiveBlobStore = new MemoryArchiveBlobStore();
    const engine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'archive-test-device',
      archiveBlobStore,
    });

    const bm = engine.addBookmark({
      url: 'https://example.com/essay',
      title: 'Great Essay',
    });

    const saveRes = await engine.saveFullArchiveHtml(
      bm.id,
      '<html><head><script>alert(1)</script></head><body><h1>Archived Essay</h1></body></html>',
      { source: 'upload', preferCloud: false },
    );
    expect(saveRes.success).toBe(true);
    expect(saveRes.meta?.storage).toBe('local');
    expect(saveRes.meta?.source).toBe('upload');

    const storedBytes = await archiveBlobStore.get(bm.id);
    expect(storedBytes).not.toBeNull();
    // Raw plaintext must never sit in the binary store.
    expect(new TextDecoder().decode(storedBytes!)).not.toContain('Archived Essay');

    const loaded = await engine.loadFullArchiveHtml(bm.id);
    expect(loaded.success).toBe(true);
    expect(loaded.html).toContain('Archived Essay');
    expect(loaded.html).toContain(SNAPSHOT_VIEWER_CSP);
    expect(loaded.html).not.toContain('<script>');

    // Delete removes binary and metadata.
    const del = await engine.deleteFullArchive(bm.id);
    expect(del.success).toBe(true);
    expect(await archiveBlobStore.get(bm.id)).toBeNull();
    expect(engine.getBookmarks().find((b) => b.id === bm.id)?.fullArchive).toBeUndefined();

    // Private Vault isolation: encrypted with Vault key, unreadable while locked.
    engine.setupVault('strong-vault-passphrase-2027', 5, 15, { unlockMode: 'password' });
    const vaultBm = engine.addBookmark({
      url: 'https://secret.example/page',
      title: 'Secret Page',
      isVault: true,
    });
    const vaultSave = await engine.saveFullArchiveHtml(
      vaultBm.id,
      '<html><body><p>Top Secret Content</p></body></html>',
      { source: 'extension', preferCloud: false },
    );
    expect(vaultSave.success).toBe(true);

    engine.lockVault();
    const lockedLoad = await engine.loadFullArchiveHtml(vaultBm.id);
    expect(lockedLoad.success).toBe(false);
    expect(lockedLoad.error).toContain('Unlock Private Vault');

    engine.unlockVault('strong-vault-passphrase-2027');
    const unlockedLoad = await engine.loadFullArchiveHtml(vaultBm.id);
    expect(unlockedLoad.success).toBe(true);
    expect(unlockedLoad.html).toContain('Top Secret Content');
  });
});
