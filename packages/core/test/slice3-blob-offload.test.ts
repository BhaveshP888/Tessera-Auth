import { describe, expect, it } from 'bun:test';

import { buildDeltaAad, deriveRecordKey, unsealRecord } from '../src/crypto/index.js';
import { LocalStoreEngine, type IStorageAdapter } from '../src/store/engine.js';
import { MutationLog } from '../src/store/mutation-log.js';

import type { Bookmark, ReaderContent } from '@tessera/schemas';

class MemoryStorage implements IStorageAdapter {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

describe('Slice 3 — R2 blob offload for readerContent & archiveSnapshot', () => {
  it('strips inline readerContent/archiveSnapshot on sync deltas when blob refs exist and attaches blobKeys', () => {
    const masterKey = new Uint8Array(32).fill(9);
    const log = new MutationLog({}, undefined, 'dev-1');
    const now = new Date().toISOString();
    const bigText = 'lorem ipsum '.repeat(15_000);
    const readerContent: ReaderContent = {
      title: 'Huge Article',
      excerpt: 'Summary',
      text: bigText,
      paragraphs: [bigText],
      wordCount: 30_000,
      readingMinutes: 150,
      capturedAt: now,
    };
    const readerBlob = {
      blobKey: 'users/u1/blobs/reader-123',
      sha256: 'a'.repeat(64),
      byteLength: 200_000,
      nonce: 'bm9uY2U=',
    };
    const bookmark: Bookmark = {
      id: 'bm-big',
      url: 'https://long.example/article',
      title: 'Huge Article',
      description: '',
      notes: '',
      faviconUrl: '',
      previewImageUrl: '',
      tags: [],
      collectionId: null,
      isVault: false,
      isArchived: false,
      isFavorite: false,
      isPinned: false,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      versionClock: {},
      readerContent,
      readerBlob,
    };

    const { delta, updatedBookmark } = log.recordBookmarkMutation({
      bookmark,
      key: masterKey,
      deviceId: 'dev-1',
    });

    expect(updatedBookmark.readerContent?.title).toBe('Huge Article');
    expect(delta.blobKeys).toEqual([readerBlob.blobKey]);
    expect(delta.ciphertext.length).toBeLessThan(10_000);

    const recordKey = deriveRecordKey(masterKey, bookmark.id);
    const unsealed = unsealRecord<Bookmark>(
      recordKey,
      delta.ciphertext,
      delta.nonce,
      buildDeltaAad('bookmark', bookmark.id),
    );
    expect(unsealed.data?.readerBlob).toEqual(readerBlob);
    expect(unsealed.data?.readerContent).toBeUndefined();
  });

  it('offloads large readerContent via presignUpload on capture and hydrates via ensureBookmarkReaderLoaded', async () => {
    const storage = new MemoryStorage();
    const uploadedBlobs = new Map<string, string>();

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/blobs/presign-upload')) {
        const blobKey = 'users/u1/blobs/offloaded-reader-1';
        return new Response(
          JSON.stringify({
            blobKey,
            uploadUrl: `https://r2.example.com/upload/${blobKey}`,
            requiredHeaders: { 'Content-Type': 'application/json' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://r2.example.com/upload/')) {
        const key = url.replace('https://r2.example.com/upload/', '');
        uploadedBlobs.set(key, String(init?.body ?? ''));
        return new Response('', { status: 200 });
      }
      if (url.endsWith('/api/blobs/presign-download')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { blobKeys: string[] };
        const urls: Record<string, string> = {};
        for (const k of body.blobKeys) urls[k] = `https://r2.example.com/download/${k}`;
        return new Response(JSON.stringify({ urls }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('https://r2.example.com/download/')) {
        const key = url.replace('https://r2.example.com/download/', '');
        return new Response(uploadedBlobs.get(key) ?? '', { status: 200 });
      }
      return new Response('', { status: 404 });
    };

    const engine = new LocalStoreEngine({
      storage,
      syncServerUrl: 'https://api.example.com',
      fetchFn: mockFetch,
    });
    engine.setAuthToken('fake-token');

    const bm = engine.addBookmark({ url: 'https://essay.example/long', title: 'Long Essay' });
    const hugeParagraph = 'Deep systems engineering prose. '.repeat(5_000);
    const html = `<html><head><title>Long Essay</title></head><body><article><p>${hugeParagraph}</p></article></body></html>`;

    const captureRes = await engine.captureBookmarkReader(bm.id, {
      fetchFn: async () =>
        new Response(html, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    });

    expect(captureRes.success).toBe(true);
    expect(captureRes.bookmark?.readerBlob?.blobKey).toBe('users/u1/blobs/offloaded-reader-1');
    expect(uploadedBlobs.has('users/u1/blobs/offloaded-reader-1')).toBe(true);

    // Strip local readerContent to simulate another device that only received the slim delta.
    const saved = engine.getBookmarks().find((b) => b.id === bm.id)!;
    const { readerContent: _drop, ...slim } = saved;
    storage.setItem('tessera_v1_bookmarks', JSON.stringify([slim]));

    const peer = new LocalStoreEngine({
      storage,
      syncServerUrl: 'https://api.example.com',
      fetchFn: mockFetch,
    });
    peer.setAuthToken('fake-token');
    const beforeLoad = peer.getBookmarks().find((b) => b.id === bm.id);
    expect(beforeLoad?.readerContent).toBeUndefined();
    expect(beforeLoad?.readerBlob?.blobKey).toBe('users/u1/blobs/offloaded-reader-1');

    const hydrated = await peer.ensureBookmarkReaderLoaded(bm.id);
    expect(hydrated?.readerContent?.text).toContain('Deep systems engineering prose.');
  });
});
