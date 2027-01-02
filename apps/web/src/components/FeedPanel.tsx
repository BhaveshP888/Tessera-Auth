import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookmarkCheck,
  BookmarkPlus,
  Check,
  Circle,
  ExternalLink,
  Plus,
  RefreshCw,
  Rss,
  Settings2,
} from 'lucide-react';
import type { CachedFeedItem, FeedFetchMeta, FeedSource } from '@tessera/schemas';
import { isPrivateOrLocalHost, safeHttpUrl } from '@tessera/core';
import { useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { loadCachedFeedItems, refreshSingleFeed } from '../utils/rss-fetcher.js';
import { AddFeedModal } from './AddFeedModal.js';

export interface FeedPanelProps {
  folderId: string;
}

type FeedFilter = 'all' | 'unread' | 'kept';

function normalizeUrlForMatch(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = '';
    return u.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs) || diffMs < 0) return 'just now';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export const FeedPanel: React.FC<FeedPanelProps> = ({ folderId }) => {
  const allFeedSources = useLibraryStore((s) => s.feedSources);
  const bookmarks = useLibraryStore((s) => s.bookmarks);
  const addBookmark = useLibraryStore((s) => s.addBookmark);
  const setFeedEntryRead = useLibraryStore((s) => s.setFeedEntryRead);
  const showPreviewImages = useUIStore((s) => s.showPreviewImages);

  const folderFeeds = useMemo(
    () => allFeedSources.filter((f) => f.folderId === folderId),
    [allFeedSources, folderId],
  );

  const [filter, setFilter] = useState<FeedFilter>('all');
  const [itemsByFeed, setItemsByFeed] = useState<Record<string, CachedFeedItem[]>>({});
  const [metaByFeed, setMetaByFeed] = useState<Record<string, FeedFetchMeta>>({});
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingFeed, setEditingFeed] = useState<FeedSource | null>(null);
  const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set());

  const savedUrlSet = useMemo(() => {
    const set = new Set<string>();
    for (const b of bookmarks) {
      if (!b.deletedAt && b.url) set.add(normalizeUrlForMatch(b.url));
    }
    return set;
  }, [bookmarks]);

  const loadAndRefresh = useCallback(
    async (force: boolean) => {
      if (folderFeeds.length === 0) {
        setItemsByFeed({});
        setMetaByFeed({});
        return;
      }
      const cached = await loadCachedFeedItems(allFeedSources);
      setItemsByFeed(cached.itemsByFeed);
      setMetaByFeed(cached.metaByFeed);

      setIsRefreshing(true);
      try {
        const results = await Promise.all(
          folderFeeds.map((source) =>
            refreshSingleFeed(source, allFeedSources, { force }),
          ),
        );
        setItemsByFeed((prev) => {
          const next = { ...prev };
          for (const r of results) next[r.feedId] = r.items;
          return next;
        });
        setMetaByFeed((prev) => {
          const next = { ...prev };
          for (const r of results) next[r.feedId] = r.meta;
          return next;
        });
      } finally {
        setIsRefreshing(false);
      }
    },
    [folderFeeds, allFeedSources],
  );

  useEffect(() => {
    void loadAndRefresh(false);
  }, [folderId, folderFeeds.length]);

  const feedById = useMemo(
    () => new Map(folderFeeds.map((f) => [f.id, f])),
    [folderFeeds],
  );

  const combinedItems = useMemo(() => {
    const list: Array<{ item: CachedFeedItem; feed: FeedSource; isRead: boolean; isKept: boolean }> = [];
    for (const feed of folderFeeds) {
      const readSet = new Set(feed.readEntryKeys ?? []);
      const items = itemsByFeed[feed.id] ?? [];
      for (const item of items) {
        const isRead = readSet.has(item.entryKey);
        const isKept = savedUrlSet.has(normalizeUrlForMatch(item.url));
        if (filter === 'unread' && isRead) continue;
        if (filter === 'kept' && !isKept) continue;
        list.push({ item, feed, isRead, isKept });
      }
    }
    return list.sort(
      (a, b) => Date.parse(b.item.publishedAt) - Date.parse(a.item.publishedAt),
    );
  }, [folderFeeds, itemsByFeed, savedUrlSet, filter]);

  const getSafeCoverUrl = (raw?: string): string => {
    if (!showPreviewImages || !raw) return '';
    const safe = safeHttpUrl(raw);
    if (!safe || isPrivateOrLocalHost(safe) || failedImages.has(safe)) return '';
    try {
      const parsed = new URL(safe);
      const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
      if (isHttpsPage && parsed.protocol !== 'https:') return '';
      return parsed.toString();
    } catch {
      return '';
    }
  };

  const handleKeep = (item: CachedFeedItem, feed: FeedSource) => {
    if (savedUrlSet.has(normalizeUrlForMatch(item.url))) return;
    const safeCover = getSafeCoverUrl(item.imageUrl);
    addBookmark({
      url: item.url,
      title: item.title,
      description: item.excerpt,
      ...(safeCover ? { previewImageUrl: safeCover } : {}),
      collectionId: feed.folderId ?? null,
      isVault: false,
      idempotencyKey: `rss-${feed.id}-${item.entryKey}`,
      kind: 'link',
    });
    setFeedEntryRead(feed.id, item.entryKey, true);
  };

  const errors = folderFeeds
    .map((f) => ({ feed: f, err: metaByFeed[f.id]?.lastError }))
    .filter((x): x is { feed: FeedSource; err: string } => Boolean(x.err));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', padding: '16px 20px' }}>
      {/* Toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px',
        }}
      >
        <div
          role="tablist"
          aria-label="Feed filter"
          style={{
            display: 'inline-flex',
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)',
            padding: '2px',
          }}
        >
          {(['all', 'unread', 'kept'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={filter === tab}
              onClick={() => setFilter(tab)}
              style={{
                padding: '4px 10px',
                borderRadius: '4px',
                fontSize: '12px',
                fontWeight: 500,
                textTransform: 'capitalize',
                background: filter === tab ? 'var(--surface-active)' : 'transparent',
                color: filter === tab ? 'var(--text-primary)' : 'var(--text-muted)',
                cursor: 'pointer',
              }}
            >
              {tab}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {folderFeeds.length > 0 && (
            <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
              {folderFeeds.length} {folderFeeds.length === 1 ? 'feed' : 'feeds'} · auto-expire
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setEditingFeed(null);
              setIsModalOpen(true);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '5px 10px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              color: 'var(--text-primary)',
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            <Plus size={13} />
            <span>Add Feed</span>
          </button>
          {folderFeeds.length > 0 && (
            <button
              type="button"
              disabled={isRefreshing}
              onClick={() => void loadAndRefresh(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '5px 10px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--text-secondary)',
                fontSize: '12px',
                cursor: isRefreshing ? 'wait' : 'pointer',
              }}
            >
              <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : undefined} />
              <span>{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Feed pills for quick edit */}
      {folderFeeds.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
          {folderFeeds.map((feed) => (
            <button
              key={feed.id}
              type="button"
              onClick={() => {
                setEditingFeed(feed);
                setIsModalOpen(true);
              }}
              title={`${feed.url} · ${feed.retentionDays}d / max ${feed.maxItems}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 9px',
                borderRadius: '999px',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                color: feed.enabled ? 'var(--text-secondary)' : 'var(--text-muted)',
                fontSize: '11.5px',
                cursor: 'pointer',
                opacity: feed.enabled ? 1 : 0.6,
              }}
            >
              <Rss size={11} style={{ color: 'var(--accent)' }} />
              <span>{feed.title}</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: 'var(--text-muted)' }}>
                {feed.retentionDays}d·{feed.maxItems}
              </span>
              <Settings2 size={10} style={{ color: 'var(--text-muted)' }} />
            </button>
          ))}
        </div>
      )}

      {/* Non-fatal fetch errors */}
      {errors.length > 0 && (
        <div
          style={{
            padding: '8px 12px',
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(248, 113, 113, 0.08)',
            border: '1px solid rgba(248, 113, 113, 0.25)',
            fontSize: '11.5px',
            color: '#f87171',
            display: 'flex',
            flexDirection: 'column',
            gap: '3px',
          }}
        >
          {errors.map(({ feed, err }) => (
            <div key={feed.id}>
              <strong>{feed.title}:</strong> {err}
            </div>
          ))}
        </div>
      )}

      {/* Empty state */}
      {folderFeeds.length === 0 ? (
        <div
          style={{
            padding: '36px 20px',
            textAlign: 'center',
            borderRadius: 'var(--radius-md)',
            border: '1px dashed var(--border-hover)',
            color: 'var(--text-muted)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <Rss size={24} style={{ opacity: 0.55 }} />
          <div style={{ fontSize: '13.5px', color: 'var(--text-secondary)', fontWeight: 500 }}>
            No RSS feeds in this folder yet
          </div>
          <div style={{ fontSize: '12px', maxWidth: '380px', lineHeight: 1.5 }}>
            Add an RSS or Atom feed. Posts are cached locally with automatic expiry, and you can
            click <strong>Keep</strong> to save favorites permanently.
          </div>
        </div>
      ) : combinedItems.length === 0 ? (
        <div style={{ padding: '28px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '12.5px' }}>
          {isRefreshing ? 'Loading feed posts…' : `No ${filter === 'all' ? '' : `${filter} `}posts in local cache.`}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {combinedItems.map(({ item, feed, isRead, isKept }) => {
            const href = safeHttpUrl(item.url) || '#';
            const coverUrl = getSafeCoverUrl(item.imageUrl);
            const resolvedFeed = feedById.get(feed.id) ?? feed;
            return (
              <article
                key={`${feed.id}:${item.entryKey}`}
                style={{
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: '14px',
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  opacity: isRead ? 0.72 : 1,
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                      {!isRead && <Circle size={7} fill="var(--accent)" style={{ color: 'var(--accent)' }} />}
                      <span>{resolvedFeed.title}</span>
                      <span>·</span>
                      <span>{formatRelativeTime(item.publishedAt)}</span>
                      {item.author && (
                        <>
                          <span>·</span>
                          <span>{item.author}</span>
                        </>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <button
                        type="button"
                        onClick={() => setFeedEntryRead(resolvedFeed.id, item.entryKey, !isRead)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '3px 8px',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--border)',
                          color: 'var(--text-muted)',
                          fontSize: '11px',
                          cursor: 'pointer',
                        }}
                      >
                        <Check size={11} />
                        <span>{isRead ? 'Unread' : 'Mark read'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isKept}
                        onClick={() => handleKeep(item, resolvedFeed)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '3px 9px',
                          borderRadius: 'var(--radius-sm)',
                          border: `1px solid ${isKept ? 'rgba(34, 197, 94, 0.35)' : 'var(--accent)'}`,
                          background: isKept ? 'rgba(34, 197, 94, 0.12)' : 'var(--accent-dim)',
                          color: isKept ? 'var(--green)' : 'var(--accent-text)',
                          fontSize: '11px',
                          fontWeight: 600,
                          cursor: isKept ? 'default' : 'pointer',
                        }}
                      >
                        {isKept ? <BookmarkCheck size={12} /> : <BookmarkPlus size={12} />}
                        <span>{isKept ? 'Kept' : 'Keep'}</span>
                      </button>
                    </div>
                  </div>

                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    onClick={() => {
                      if (!isRead) setFeedEntryRead(resolvedFeed.id, item.entryKey, true);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'baseline',
                      gap: '6px',
                      fontSize: '14px',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      textDecoration: 'none',
                      lineHeight: 1.35,
                    }}
                  >
                    <span>{item.title}</span>
                    <ExternalLink size={11} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                  </a>

                  {item.excerpt && (
                    <p
                      style={{
                        margin: 0,
                        fontSize: '12px',
                        color: 'var(--text-secondary)',
                        lineHeight: 1.45,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {item.excerpt}
                    </p>
                  )}
                </div>

                {coverUrl && (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    onClick={() => {
                      if (!isRead) setFeedEntryRead(resolvedFeed.id, item.entryKey, true);
                    }}
                    style={{
                      display: 'block',
                      flexShrink: 0,
                      width: '132px',
                      height: '86px',
                      borderRadius: 'var(--radius-sm)',
                      overflow: 'hidden',
                      border: '1px solid var(--border)',
                      background: 'var(--bg-secondary)',
                      alignSelf: 'center',
                    }}
                  >
                    <img
                      src={coverUrl}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={() => {
                        setFailedImages((prev) => {
                          if (prev.has(coverUrl)) return prev;
                          const next = new Set(prev);
                          next.add(coverUrl);
                          return next;
                        });
                      }}
                      style={{
                        display: 'block',
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                      }}
                    />
                  </a>
                )}
              </article>
            );
          })}
        </div>
      )}

      <AddFeedModal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingFeed(null);
        }}
        defaultFolderId={folderId}
        feedToEdit={editingFeed}
      />
    </div>
  );
};
