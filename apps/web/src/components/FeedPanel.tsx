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
  const sortBy = useLibraryStore((s) => s.sortBy);
  const showPreviewImages = useUIStore((s) => s.showPreviewImages);
  const viewLayout = useUIStore((s) => s.viewLayout);

  const folderFeeds = useMemo(
    () => allFeedSources.filter((f) => f.folderId === folderId),
    [allFeedSources, folderId],
  );

  const [filter, setFilter] = useState<FeedFilter>('all');
  const [selectedFeedId, setSelectedFeedId] = useState<string | null>(null);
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
    setSelectedFeedId(null);
    void loadAndRefresh(false);
  }, [folderId, folderFeeds.length]);

  useEffect(() => {
    if (selectedFeedId && !folderFeeds.some((f) => f.id === selectedFeedId)) {
      setSelectedFeedId(null);
    }
  }, [folderFeeds, selectedFeedId]);

  const feedById = useMemo(
    () => new Map(folderFeeds.map((f) => [f.id, f])),
    [folderFeeds],
  );

  const combinedItems = useMemo(() => {
    const list: Array<{ item: CachedFeedItem; feed: FeedSource; isRead: boolean; isKept: boolean }> = [];
    for (const feed of folderFeeds) {
      if (selectedFeedId && feed.id !== selectedFeedId) continue;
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
    return list.sort((a, b) => {
      switch (sortBy) {
        case 'oldest':
          return Date.parse(a.item.publishedAt) - Date.parse(b.item.publishedAt);
        case 'title_asc':
          return a.item.title.localeCompare(b.item.title);
        case 'title_desc':
          return b.item.title.localeCompare(a.item.title);
        case 'domain': {
          const getHost = (raw: string) => {
            try {
              return new URL(raw).hostname.replace(/^www\./, '').toLowerCase();
            } catch {
              return raw.toLowerCase();
            }
          };
          const hostCmp = getHost(a.item.url).localeCompare(getHost(b.item.url));
          return hostCmp !== 0
            ? hostCmp
            : Date.parse(b.item.publishedAt) - Date.parse(a.item.publishedAt);
        }
        case 'newest':
        case 'updated':
        default:
          return Date.parse(b.item.publishedAt) - Date.parse(a.item.publishedAt);
      }
    });
  }, [folderFeeds, itemsByFeed, savedUrlSet, filter, sortBy, selectedFeedId]);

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

  const markImageFailed = (url: string) => {
    setFailedImages((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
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

  const renderActionButtons = (
    item: CachedFeedItem,
    feed: FeedSource,
    isRead: boolean,
    isKept: boolean,
    compact = false,
  ) => (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
      <button
        type="button"
        onClick={() => setFeedEntryRead(feed.id, item.entryKey, !isRead)}
        title={isRead ? 'Mark as unread' : 'Mark as read'}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          padding: compact ? '3px 6px' : '3px 8px',
          borderRadius: 'var(--radius-sm)',
          border: '1px solid var(--border)',
          color: 'var(--text-muted)',
          fontSize: '11px',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        <Check size={11} />
        {!compact && <span>{isRead ? 'Unread' : 'Mark read'}</span>}
      </button>

      <button
        type="button"
        disabled={isKept}
        onClick={() => handleKeep(item, feed)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          padding: compact ? '3px 7px' : '3px 9px',
          borderRadius: 'var(--radius-sm)',
          border: `1px solid ${isKept ? 'rgba(34, 197, 94, 0.35)' : 'var(--accent)'}`,
          background: isKept ? 'rgba(34, 197, 94, 0.12)' : 'var(--accent-dim)',
          color: isKept ? 'var(--green)' : 'var(--accent-text)',
          fontSize: '11px',
          fontWeight: 600,
          cursor: isKept ? 'default' : 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        {isKept ? <BookmarkCheck size={12} /> : <BookmarkPlus size={12} />}
        <span>{isKept ? 'Kept' : 'Keep'}</span>
      </button>
    </div>
  );

  const errors = folderFeeds
    .map((f) => ({ feed: f, err: metaByFeed[f.id]?.lastError }))
    .filter((x): x is { feed: FeedSource; err: string } => Boolean(x.err));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', padding: '16px 28px 28px 28px' }}>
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
              {folderFeeds.length} {folderFeeds.length === 1 ? 'feed' : 'feeds'} · {combinedItems.length} posts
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

      {/* Feed filter pills (click pill to filter, settings icon to edit) */}
      {folderFeeds.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
          {folderFeeds.length > 1 && (
            <button
              type="button"
              aria-pressed={selectedFeedId === null}
              onClick={() => setSelectedFeedId(null)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '4px 10px',
                borderRadius: '999px',
                background: selectedFeedId === null ? 'var(--accent-dim)' : 'var(--surface)',
                border: `1px solid ${selectedFeedId === null ? 'var(--accent)' : 'var(--border)'}`,
                color: selectedFeedId === null ? 'var(--accent-text)' : 'var(--text-secondary)',
                fontSize: '11.5px',
                fontWeight: selectedFeedId === null ? 600 : 500,
                cursor: 'pointer',
              }}
            >
              All feeds
            </button>
          )}
          {folderFeeds.map((feed) => {
            const isActive = selectedFeedId === feed.id;
            return (
              <div
                key={feed.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  borderRadius: '999px',
                  background: isActive ? 'var(--accent-dim)' : 'var(--surface)',
                  border: `1px solid ${isActive ? 'var(--accent)' : 'var(--border)'}`,
                  opacity: feed.enabled ? 1 : 0.6,
                  overflow: 'hidden',
                }}
              >
                <button
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setSelectedFeedId((prev) => (prev === feed.id ? null : feed.id))}
                  title={`Filter posts from ${feed.title} (click again to show all)`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '4px 6px 4px 10px',
                    color: isActive
                      ? 'var(--accent-text)'
                      : feed.enabled
                        ? 'var(--text-secondary)'
                        : 'var(--text-muted)',
                    fontSize: '11.5px',
                    fontWeight: isActive ? 600 : 500,
                    cursor: 'pointer',
                  }}
                >
                  <Rss size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  <span>{feed.title}</span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: 'var(--text-muted)' }}>
                    {feed.retentionDays}d·{feed.maxItems}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Edit ${feed.title} settings`}
                  title={`Edit ${feed.title} (${feed.url})`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditingFeed(feed);
                    setIsModalOpen(true);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '4px 8px 4px 4px',
                    color: isActive ? 'var(--accent-text)' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  <Settings2 size={11} />
                </button>
              </div>
            );
          })}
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

      {/* Empty states */}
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
      ) : viewLayout === 'table' ? (
        /* TABLE VIEW */
        <div
          style={{
            width: '100%',
            overflowX: 'auto',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-md)',
            background: 'var(--surface)',
          }}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
            <thead>
              <tr
                style={{
                  borderBottom: '1px solid var(--border)',
                  textAlign: 'left',
                  fontSize: '11px',
                  fontFamily: 'var(--font-mono)',
                  color: 'var(--text-muted)',
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                }}
              >
                <th style={{ padding: '9px 12px' }}>Article</th>
                <th style={{ padding: '9px 12px', width: '160px' }}>Source</th>
                <th style={{ padding: '9px 12px', width: '96px' }}>Published</th>
                <th style={{ padding: '9px 12px', width: '130px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {combinedItems.map(({ item, feed, isRead, isKept }) => {
                const href = safeHttpUrl(item.url) || '#';
                const coverUrl = getSafeCoverUrl(item.imageUrl);
                const resolvedFeed = feedById.get(feed.id) ?? feed;
                return (
                  <tr
                    key={`${feed.id}:${item.entryKey}`}
                    style={{
                      borderBottom: '1px solid var(--border)',
                      opacity: isRead ? 0.68 : 1,
                    }}
                  >
                    <td style={{ padding: '8px 12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: '240px' }}>
                        {coverUrl && (
                          <img
                            src={coverUrl}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            onError={() => markImageFailed(coverUrl)}
                            style={{
                              width: '44px',
                              height: '28px',
                              borderRadius: '4px',
                              objectFit: 'cover',
                              flexShrink: 0,
                              background: 'var(--bg-secondary)',
                            }}
                          />
                        )}
                        {!isRead && (
                          <Circle
                            size={6}
                            fill="var(--accent)"
                            style={{ color: 'var(--accent)', flexShrink: 0 }}
                          />
                        )}
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          referrerPolicy="no-referrer"
                          onClick={() => {
                            if (!isRead) setFeedEntryRead(resolvedFeed.id, item.entryKey, true);
                          }}
                          style={{
                            color: 'var(--text-primary)',
                            textDecoration: 'none',
                            fontWeight: 500,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.title}
                        </a>
                      </div>
                    </td>
                    <td style={{ padding: '8px 12px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                      {resolvedFeed.title}
                    </td>
                    <td style={{ padding: '8px 12px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: '11px', whiteSpace: 'nowrap' }}>
                      {formatRelativeTime(item.publishedAt)}
                    </td>
                    <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                      {renderActionButtons(item, resolvedFeed, isRead, isKept, true)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : viewLayout === 'grid' || viewLayout === 'gallery' ? (
        /* GRID & GALLERY VIEWS */
        <div
          style={{
            display: 'grid',
            gridTemplateColumns:
              viewLayout === 'gallery'
                ? 'repeat(auto-fill, minmax(250px, 1fr))'
                : 'repeat(auto-fill, minmax(290px, 1fr))',
            gap: '14px',
          }}
        >
          {combinedItems.map(({ item, feed, isRead, isKept }) => {
            const href = safeHttpUrl(item.url) || '#';
            const coverUrl = getSafeCoverUrl(item.imageUrl);
            const resolvedFeed = feedById.get(feed.id) ?? feed;
            const isGallery = viewLayout === 'gallery';
            return (
              <article
                key={`${feed.id}:${item.entryKey}`}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  overflow: 'hidden',
                  opacity: isRead ? 0.72 : 1,
                }}
              >
                {(coverUrl || isGallery) && (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    onClick={() => {
                      if (!isRead) setFeedEntryRead(resolvedFeed.id, item.entryKey, true);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: '100%',
                      aspectRatio: '16 / 9',
                      background: 'var(--bg-secondary)',
                      borderBottom: '1px solid var(--border)',
                      overflow: 'hidden',
                      textDecoration: 'none',
                    }}
                  >
                    {coverUrl ? (
                      <img
                        src={coverUrl}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={() => markImageFailed(coverUrl)}
                        style={{
                          display: 'block',
                          width: '100%',
                          height: '100%',
                          objectFit: 'cover',
                        }}
                      />
                    ) : (
                      <Rss size={24} style={{ color: 'var(--text-muted)', opacity: 0.4 }} />
                    )}
                  </a>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px 14px', flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '10.5px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                    {!isRead && <Circle size={7} fill="var(--accent)" style={{ color: 'var(--accent)', flexShrink: 0 }} />}
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {resolvedFeed.title}
                    </span>
                    <span>·</span>
                    <span style={{ flexShrink: 0 }}>{formatRelativeTime(item.publishedAt)}</span>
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
                      fontSize: '13.5px',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      textDecoration: 'none',
                      lineHeight: 1.35,
                      display: '-webkit-box',
                      WebkitLineClamp: isGallery ? 2 : 3,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {item.title}
                  </a>

                  {!isGallery && item.excerpt && (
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

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto', paddingTop: '4px' }}>
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      referrerPolicy="no-referrer"
                      aria-label="Open article"
                      onClick={() => {
                        if (!isRead) setFeedEntryRead(resolvedFeed.id, item.entryKey, true);
                      }}
                      style={{ color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', textDecoration: 'none' }}
                    >
                      <ExternalLink size={11} />
                      <span>Open</span>
                    </a>
                    {renderActionButtons(item, resolvedFeed, isRead, isKept, isGallery)}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        /* LIST VIEW — Thumbnail on LEFT side */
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
                  gap: '14px',
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  opacity: isRead ? 0.72 : 1,
                }}
              >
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
                      width: '136px',
                      height: '88px',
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
                      onError={() => markImageFailed(coverUrl)}
                      style={{
                        display: 'block',
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                      }}
                    />
                  </a>
                )}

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

                    {renderActionButtons(item, resolvedFeed, isRead, isKept)}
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
