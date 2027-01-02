import { describe, expect, test } from 'bun:test';
import {
  FEED_MAX_READ_KEYS,
  type CachedFeedItem,
  type SyncDelta,
} from '@tessera/schemas';
import {
  LocalStoreEngine,
  MemoryFeedItemStore,
  MemoryStorageAdapter,
  capReadEntryKeys,
  parseFeedXml,
  pruneAllCachedFeedItems,
  pruneFeedItemsForSource,
} from '../src/index.js';

const NOW_ISO = '2027-01-02T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

describe('RSS parser (XXE-safe, zero-dep)', () => {
  test('parses RSS 2.0 with CDATA, HTML stripping, and blocks javascript: URLs', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
        <channel>
          <title><![CDATA[Tech &amp; Code]]></title>
          <link>https://example.com</link>
          <item>
            <title>Hello &lt;b&gt;World&lt;/b&gt;</title>
            <link>https://example.com/post-1</link>
            <guid>post-1</guid>
            <description><![CDATA[<script>alert(1)</script><p>Fast <b>news</b> item.</p>]]></description>
            <pubDate>Thu, 01 Jan 2027 10:00:00 GMT</pubDate>
            <author>Jane Doe</author>
          </item>
          <item>
            <title>Evil link</title>
            <link>javascript:alert(1)</link>
            <guid>evil</guid>
          </item>
        </channel>
      </rss>`;
    const parsed = parseFeedXml(xml, 'fs-test', { nowIso: NOW_ISO });
    expect(parsed.format).toBe('rss');
    expect(parsed.title).toBe('Tech & Code');
    expect(parsed.siteUrl).toBe('https://example.com/');
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.title).toBe('Hello World');
    expect(parsed.items[0]?.excerpt).toBe('Fast news item.');
    expect(parsed.items[0]?.author).toBe('Jane Doe');
  });

  test('parses Atom 1.0 feeds with alternate links and relative hrefs', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <title>Engineering Notes</title>
        <link href="https://eng.example.org" rel="alternate" />
        <entry>
          <id>tag:eng,2027:1</id>
          <title>Zero-Knowledge Sync</title>
          <link rel="self" href="https://eng.example.org/self" />
          <link rel="alternate" href="/articles/zk-sync" />
          <summary type="html">&lt;p&gt;How HLC works.&lt;/p&gt;</summary>
          <author><name>Alex</name></author>
          <published>2027-01-01T08:00:00Z</published>
        </entry>
      </feed>`;
    const parsed = parseFeedXml(xml, 'fs-atom', { nowIso: NOW_ISO });
    expect(parsed.format).toBe('atom');
    expect(parsed.title).toBe('Engineering Notes');
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.url).toBe('https://eng.example.org/articles/zk-sync');
    expect(parsed.items[0]?.excerpt).toBe('How HLC works.');
    expect(parsed.items[0]?.author).toBe('Alex');
  });

  test('parses RSS 1.0 / RDF feeds', () => {
    const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <channel><title>RDF Feed</title><link>https://rdf.example.org</link></channel>
      <item><title>RDF Post</title><link>https://rdf.example.org/1</link><description>Body text</description></item>
    </rdf:RDF>`;
    const parsed = parseFeedXml(xml, 'fs-rdf', { nowIso: NOW_ISO });
    expect(parsed.format).toBe('rdf');
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.title).toBe('RDF Post');
  });

  test('extracts thumbnails from media:content, media:thumbnail, enclosure, and HTML img while skipping trackers', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
        <channel>
          <title>NDTV Sample</title>
          <link>https://news.example.com</link>
          <item>
            <title>Media Content</title>
            <link>https://news.example.com/1</link>
            <media:content url="https://img.example.com/cover-1.jpg" medium="image" width="800" height="450" />
          </item>
          <item>
            <title>Media Thumbnail</title>
            <link>https://news.example.com/2</link>
            <media:thumbnail url="https://img.example.com/thumb-2.webp" />
          </item>
          <item>
            <title>Enclosure</title>
            <link>https://news.example.com/3</link>
            <enclosure url="https://img.example.com/enc-3.png" type="image/png" />
          </item>
          <item>
            <title>Inline HTML</title>
            <link>https://news.example.com/4</link>
            <description><![CDATA[<img src="https://img.example.com/pixel.gif" width="1" height="1"/><img src="/inline-4.jpg"/>Summary text.]]></description>
          </item>
          <item>
            <title>Unsafe Img</title>
            <link>https://news.example.com/5</link>
            <description><![CDATA[<img src="javascript:alert(1)"/>No cover.]]></description>
          </item>
        </channel>
      </rss>`;
    const parsed = parseFeedXml(xml, 'fs-img', { nowIso: NOW_ISO });
    expect(parsed.items[0]?.imageUrl).toBe('https://img.example.com/cover-1.jpg');
    expect(parsed.items[1]?.imageUrl).toBe('https://img.example.com/thumb-2.webp');
    expect(parsed.items[2]?.imageUrl).toBe('https://img.example.com/enc-3.png');
    expect(parsed.items[3]?.imageUrl).toBe('https://news.example.com/inline-4.jpg');
    expect(parsed.items[4]?.imageUrl).toBeUndefined();
  });

  test('rejects DTD / ENTITY declarations and oversized XML', () => {
    const xxe = `<!DOCTYPE lolz [<!ENTITY lol "lol">]><rss><channel><title>&lol;</title></channel></rss>`;
    expect(() => parseFeedXml(xxe, 'fs-xxe')).toThrow(/ENTITY/i);

    const oversized = `<rss><channel><title>${'a'.repeat(1_600_000)}</title></channel></rss>`;
    expect(() => parseFeedXml(oversized, 'fs-big')).toThrow(/1\.5 MB/i);
  });
});

describe('RSS retention and pruning rules', () => {
  const makeItem = (feedId: string, idx: number, daysAgo: number): CachedFeedItem => {
    const iso = new Date(NOW_MS - daysAgo * 86_400_000).toISOString();
    return {
      entryKey: `${feedId}-${idx}`,
      feedId,
      title: `Item ${idx}`,
      url: `https://example.com/${feedId}/${idx}`,
      excerpt: '',
      publishedAt: iso,
      fetchedAt: NOW_ISO,
    };
  };

  test('drops items older than retentionDays and caps at maxItems per feed', () => {
    const items = [
      makeItem('fs-1', 1, 1),
      makeItem('fs-1', 2, 5),
      makeItem('fs-1', 3, 10),
      makeItem('fs-1', 4, 20),
      makeItem('fs-1', 5, 40),
    ];
    const pruned15 = pruneFeedItemsForSource(items, { retentionDays: 15, maxItems: 50 }, NOW_MS);
    expect(pruned15.map((i) => i.entryKey)).toEqual(['fs-1-1', 'fs-1-2', 'fs-1-3']);

    const many = Array.from({ length: 120 }, (_, i) => makeItem('fs-1', i, 0.1 * i));
    const capped = pruneFeedItemsForSource(many, { retentionDays: 30, maxItems: 100 }, NOW_MS);
    expect(capped).toHaveLength(100);
    expect(capped[0]?.entryKey).toBe('fs-1-0');
  });

  test('enforces global ceiling across feeds without allowing noisy feed to starve quiet feed', () => {
    const noisy = Array.from({ length: 10 }, (_, i) => makeItem('fs-noisy', i, i * 0.2));
    const quiet = [makeItem('fs-quiet', 1, 2)];
    const result = pruneAllCachedFeedItems(
      [...noisy, ...quiet],
      [
        {
          id: 'fs-noisy',
          url: 'https://noisy.example/rss',
          title: 'Noisy',
          siteUrl: '',
          folderId: null,
          enabled: true,
          retentionDays: 30,
          maxItems: 5,
          readEntryKeys: [],
          createdAt: NOW_ISO,
          updatedAt: NOW_ISO,
        },
        {
          id: 'fs-quiet',
          url: 'https://quiet.example/rss',
          title: 'Quiet',
          siteUrl: '',
          folderId: null,
          enabled: true,
          retentionDays: 30,
          maxItems: 5,
          readEntryKeys: [],
          createdAt: NOW_ISO,
          updatedAt: NOW_ISO,
        },
      ],
      { nowMs: NOW_MS, globalMax: 10 },
    );
    expect(result.filter((i) => i.feedId === 'fs-noisy')).toHaveLength(5);
    expect(result.filter((i) => i.feedId === 'fs-quiet')).toHaveLength(1);
  });

  test('caps readEntryKeys to 250 unique newest entries', () => {
    const raw = Array.from({ length: 300 }, (_, i) => `k-${i}`);
    raw.push('k-299');
    const capped = capReadEntryKeys(raw);
    expect(capped).toHaveLength(FEED_MAX_READ_KEYS);
    expect(capped[capped.length - 1]).toBe('k-299');
    expect(capped[0]).toBe('k-50');
  });
});

describe('LocalStoreEngine FeedSource E2EE sync & lifecycle', () => {
  test('syncs feed_source across engines, deletes cached items on tombstone, unfiles on folder delete, and round-trips backup/snapshot', async () => {
    const storeA = new MemoryFeedItemStore();
    const storeB = new MemoryFeedItemStore();
    const engineA = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      feedItemStore: storeA,
      deviceId: 'dev-a',
    });
    const engineB = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      feedItemStore: storeB,
      deviceId: 'dev-b',
    });
    engineB.setMasterKey(engineA.getMasterKeyBase64());

    const folder = engineA.addCollection('Tech News', undefined, null, undefined, 'rss', 'feed');
    expect(folder.folderKind).toBe('feed');

    const feed = engineA.addFeedSource({
      url: 'https://example.com/rss.xml',
      title: 'Example RSS',
      folderId: folder.id,
      retentionDays: 15,
      maxItems: 50,
    });
    expect(feed.id.startsWith('fs-')).toBe(true);
    engineA.setFeedEntryRead(feed.id, 'entry-1', true);

    await storeB.replaceFeedItems(feed.id, [
      {
        entryKey: 'entry-1',
        feedId: feed.id,
        title: 'Cached item',
        url: 'https://example.com/1',
        excerpt: '',
        publishedAt: NOW_ISO,
        fetchedAt: NOW_ISO,
      },
    ]);

    // Sync A -> B via exportable encrypted snapshot round-trip
    const snap = engineA.exportEncryptedSnapshot();
    const applied = engineB.importEncryptedSnapshot(snap.ciphertext, snap.nonce, 5);
    expect(applied.success).toBe(true);
    expect(engineB.getFeedSources()).toHaveLength(1);
    expect(engineB.getFeedSources()[0]?.retentionDays).toBe(15);
    expect(engineB.getFeedSources()[0]?.readEntryKeys).toEqual(['entry-1']);

    // Backup export/restore preserves feedSources
    const backup = engineA.exportFullBackupPayload();
    expect(backup.feedSources).toHaveLength(1);
    const engineC = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      feedItemStore: new MemoryFeedItemStore(),
      deviceId: 'dev-c',
    });
    const restored = engineC.restoreFromPayload(backup);
    expect(restored.success).toBe(true);
    expect(engineC.getFeedSources()).toHaveLength(1);

    // Deleting a folder moves attached feeds to unfiled (folderId: null)
    engineA.deleteCollection(folder.id);
    expect(engineA.getFeedSources()[0]?.folderId).toBeNull();

    // Deleting a feed emits tombstone and removes cached items
    await storeA.replaceFeedItems(feed.id, [
      {
        entryKey: 'entry-1',
        feedId: feed.id,
        title: 'Cached',
        url: 'https://example.com/1',
        excerpt: '',
        publishedAt: NOW_ISO,
        fetchedAt: NOW_ISO,
      },
    ]);
    engineA.deleteFeedSource(feed.id);
    expect(engineA.getFeedSources()).toHaveLength(0);
    expect(await storeA.getItemsByFeed(feed.id)).toHaveLength(0);

    // Unknown entityType guard in MutationLog does not corrupt bookmarks
    const fakeDelta = {
      id: 'd-unknown',
      entityType: 'future_type',
      entityId: 'fut-1',
      deviceId: 'dev-a',
      lamportTs: 1,
      vectorClock: { 'dev-a': 1 },
      ciphertext: 'AAAA',
      nonce: 'BBBB',
      createdAt: NOW_ISO,
    } as unknown as SyncDelta;
    const res = engineB['mutationLog'].reconcileRemoteDeltas({
      deltas: [fakeDelta],
      localBookmarks: [],
      localCollections: [],
      localTags: [],
      localFeedSources: engineB.getFeedSources(),
      masterKey: engineB['masterKey'],
      vaultMasterKey: null,
      deviceId: 'dev-b',
    });
    expect(res.updatedBookmarks).toHaveLength(0);
    expect(res.deferredVaultDeltas).toHaveLength(0);
  });
});
