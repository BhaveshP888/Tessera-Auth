import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkCard } from './BookmarkCard.js';
import type { Bookmark, Collection } from '@tessera/schemas';
import {
  bookmarkNeedsMetadataBackfill,
  buildCollectionTree,
  findDuplicateGroups,
  getCollectionSelectPrefix,
  type CollectionTreeNode,
} from '@tessera/core';
import {
  Archive,
  Bookmark as BookmarkIcon,
  Check,
  Copy,
  ImagePlus,
  Pin,
  Plus,
  RotateCcw,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useFilteredBookmarks, useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';

export interface BookmarkListProps {
  bookmarks?: Bookmark[];
  collections?: Collection[];
  onToggleFavorite?: (id: string) => void;
  onTogglePin?: (id: string) => void;
  onToggleArchive?: (id: string) => void;
  onDelete?: (id: string) => void;
  onRestore?: (id: string) => void;
  onPurge?: (id: string) => void;
  onSelectTag?: (tag: string) => void;
  onEditBookmark?: (bookmark: Bookmark) => void;
  searchQuery?: string;
  viewLayout?: 'grid' | 'list';
  onOpenAddModal?: () => void;
}

const RENDER_CHUNK = 60;

const toolbarButtonStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  padding: '5px 9px',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  color: 'var(--text-secondary)',
  fontSize: '11.5px',
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

export const BookmarkList: React.FC<BookmarkListProps> = (props) => {
  const storeFilteredBookmarks = useFilteredBookmarks();
  const storeSearchQuery = useLibraryStore((s) => s.searchQuery);
  const storeViewLayout = useUIStore((s) => s.viewLayout);
  const storeOpenAddBookmarkModal = useUIStore((s) => s.openAddBookmarkModal);
  const storeOpenModal = useUIStore((s) => s.openModal);
  const storeViewFilter = useLibraryStore((s) => s.viewFilter);
  const storeSelectedCollectionId = useLibraryStore((s) => s.selectedCollectionId);
  const storeSelectedTag = useLibraryStore((s) => s.selectedTag);
  const storeCollections = useLibraryStore((s) => s.collections);
  const storeBookmarks = useLibraryStore((s) => s.bookmarks);
  const storeIsVaultUnlocked = useLibraryStore((s) => s.isVaultUnlocked);

  const bulkUpdateBookmarks = useLibraryStore((s) => s.bulkUpdateBookmarks);
  const bulkDeleteBookmarks = useLibraryStore((s) => s.bulkDeleteBookmarks);
  const bulkRestoreBookmarks = useLibraryStore((s) => s.bulkRestoreBookmarks);
  const bulkPurgeBookmarks = useLibraryStore((s) => s.bulkPurgeBookmarks);

  const items = props.bookmarks !== undefined ? props.bookmarks : storeFilteredBookmarks;
  const searchQuery = props.searchQuery !== undefined ? props.searchQuery : storeSearchQuery;
  const viewLayout = props.viewLayout || storeViewLayout;
  const onOpenAddModal = props.onOpenAddModal || (() => storeOpenAddBookmarkModal(null));
  const collections = props.collections || storeCollections;
  const isTrashView =
    props.bookmarks === undefined
      ? storeViewFilter === 'trash'
      : items.length > 0 && items.every((b) => Boolean(b.deletedAt));

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [visibleCount, setVisibleCount] = useState(RENDER_CHUNK);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const [moveCollectionId, setMoveCollectionId] = useState('');

  useEffect(() => {
    setSelectedIds(new Set());
    setVisibleCount(RENDER_CHUNK);
  }, [
    storeViewFilter,
    storeSelectedCollectionId,
    storeSelectedTag,
    searchQuery,
    props.bookmarks,
  ]);

  // Drop stale selections when bookmarks leave the current result set.
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const present = new Set(items.map((b) => b.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (present.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [items]);

  const visibleItems = useMemo(
    () => items.slice(0, visibleCount),
    [items, visibleCount],
  );

  const missingPreviewCount = useMemo(
    () => (isTrashView ? 0 : items.filter(bookmarkNeedsMetadataBackfill).length),
    [isTrashView, items],
  );

  const duplicateGroupCount = useMemo(
    () =>
      isTrashView
        ? 0
        : findDuplicateGroups(storeBookmarks, { isVaultUnlocked: storeIsVaultUnlocked }).length,
    [isTrashView, storeBookmarks, storeIsVaultUnlocked],
  );

  // Incrementally expand the rendered window as the sentinel approaches the viewport.
  useEffect(() => {
    if (visibleCount >= items.length) return;
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((count) => Math.min(items.length, count + RENDER_CHUNK));
        }
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visibleCount, items.length]);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectedArray = useMemo(() => Array.from(selectedIds), [selectedIds]);
  const allSelected = items.length > 0 && selectedArray.length === items.length;

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(items.map((b) => b.id)));
    }
  };

  const clearSelection = () => setSelectedIds(new Set());

  const handleBulkFavorite = () => {
    bulkUpdateBookmarks(selectedArray, { isFavorite: true });
    clearSelection();
  };

  const handleBulkPin = () => {
    bulkUpdateBookmarks(selectedArray, { isPinned: true });
    clearSelection();
  };

  const handleBulkArchive = () => {
    bulkUpdateBookmarks(selectedArray, { isArchived: true });
    clearSelection();
  };

  const handleBulkMove = (collectionId: string) => {
    setMoveCollectionId(collectionId);
    if (!collectionId) return;
    bulkUpdateBookmarks(selectedArray, { collectionId });
    setMoveCollectionId('');
    clearSelection();
  };

  const handleBulkDelete = () => {
    bulkDeleteBookmarks(selectedArray);
    clearSelection();
  };

  const handleBulkRestore = () => {
    bulkRestoreBookmarks(selectedArray);
    clearSelection();
  };

  const handleBulkPurge = () => {
    if (
      !window.confirm(
        `Permanently delete ${selectedArray.length} item${
          selectedArray.length === 1 ? '' : 's'
        }? This cannot be undone.`,
      )
    ) {
      return;
    }
    bulkPurgeBookmarks(selectedArray);
    clearSelection();
  };

  if (items.length === 0) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '80px 20px',
          textAlign: 'center',
        }}
      >
        <div
          style={{
            width: '48px',
            height: '48px',
            borderRadius: '12px',
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-muted)',
            marginBottom: '16px',
          }}
        >
          {isTrashView ? <Trash2 size={22} /> : <BookmarkIcon size={22} />}
        </div>
        <h3 style={{ fontSize: '15px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '6px' }}>
          {searchQuery
            ? `No results for "${searchQuery}"`
            : isTrashView
              ? 'Trash is empty'
              : 'No bookmarks in this view'}
        </h3>
        <p style={{ fontSize: '12.5px', color: 'var(--text-muted)', maxWidth: '320px', lineHeight: 1.45, marginBottom: '18px' }}>
          {searchQuery
            ? 'Try adjusting your search terms or clearing the active tag filter.'
            : isTrashView
              ? 'Deleted bookmarks appear here so you can restore them or remove them permanently.'
              : 'Save articles, docs, and links with zero-knowledge end-to-end encryption.'}
        </p>
        {onOpenAddModal && !searchQuery && !isTrashView && (
          <button
            onClick={onOpenAddModal}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '7px 14px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              color: 'var(--text-primary)',
              fontSize: '12.5px',
              fontWeight: 500,
            }}
          >
            <Plus size={14} />
            <span>Add Bookmark</span>
          </button>
        )}
      </div>
    );
  }

  const renderCard = (bookmark: Bookmark, isCompact: boolean) => (
    <div key={bookmark.id} className="bookmark-window-item">
      <BookmarkCard
        bookmark={bookmark}
        collections={props.collections}
        onToggleFavorite={props.onToggleFavorite}
        onTogglePin={props.onTogglePin}
        onToggleArchive={props.onToggleArchive}
        onDelete={props.onDelete}
        onRestore={props.onRestore}
        onPurge={props.onPurge}
        onSelectTag={props.onSelectTag}
        onEdit={props.onEditBookmark}
        isCompact={isCompact}
        isSelected={selectedIds.has(bookmark.id)}
        onToggleSelect={toggleSelect}
      />
    </div>
  );

  const selectionToolbar = (
    <div
      className="bookmark-bulk-toolbar"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        flexWrap: 'wrap',
        padding: '10px 28px 0 28px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <button
          type="button"
          role="checkbox"
          aria-checked={allSelected}
          aria-label="Select all bookmarks"
          onClick={toggleSelectAll}
          style={toolbarButtonStyle}
        >
          <span
            style={{
              width: '14px',
              height: '14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: '3px',
              border: `1px solid ${allSelected ? 'var(--accent)' : 'var(--border-hover)'}`,
              background: allSelected ? 'var(--accent)' : 'transparent',
              color: allSelected ? 'var(--accent-contrast)' : 'transparent',
            }}
          >
            <Check size={10} strokeWidth={3} />
          </span>
          <span>{allSelected ? 'Clear selection' : 'Select all'}</span>
        </button>
        {!isTrashView && duplicateGroupCount > 0 && (
          <button
            type="button"
            onClick={() => storeOpenModal('duplicates')}
            style={toolbarButtonStyle}
            title="Review duplicate bookmarks and deletion suggestions"
          >
            <Copy size={12} />
            <span>Duplicates ({duplicateGroupCount})</span>
          </button>
        )}
        {!isTrashView && missingPreviewCount > 0 && (
          <button
            type="button"
            onClick={() => storeOpenModal('refresh-previews')}
            style={toolbarButtonStyle}
            title="Fetch missing descriptions, preview images, and icons locally in your browser"
          >
            <ImagePlus size={12} />
            <span>Refresh previews ({missingPreviewCount})</span>
          </button>
        )}
        {selectedArray.length > 0 && (
          <span style={{ fontSize: '11.5px', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
            {selectedArray.length} selected
          </span>
        )}
      </div>

      {selectedArray.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          {isTrashView ? (
            <>
              <button type="button" onClick={handleBulkRestore} style={toolbarButtonStyle}>
                <RotateCcw size={12} />
                <span>Restore</span>
              </button>
              <button
                type="button"
                onClick={handleBulkPurge}
                style={{ ...toolbarButtonStyle, color: '#f87171' }}
              >
                <Trash2 size={12} />
                <span>Delete forever</span>
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={handleBulkFavorite} style={toolbarButtonStyle}>
                <Star size={12} />
                <span>Favorite</span>
              </button>
              <button type="button" onClick={handleBulkPin} style={toolbarButtonStyle}>
                <Pin size={12} />
                <span>Pin</span>
              </button>
              <button type="button" onClick={handleBulkArchive} style={toolbarButtonStyle}>
                <Archive size={12} />
                <span>Archive</span>
              </button>
              <select
                aria-label="Move selected bookmarks to collection"
                value={moveCollectionId}
                onChange={(e) => handleBulkMove(e.target.value)}
                style={{
                  ...toolbarButtonStyle,
                  padding: '5px 8px',
                  color: 'var(--text-secondary)',
                }}
              >
                <option value="">Move to…</option>
                {(() => {
                  const flat: CollectionTreeNode[] = [];
                  const visit = (nodes: CollectionTreeNode[]) => {
                    for (const node of nodes) {
                      flat.push(node);
                      visit(node.children);
                    }
                  };
                  visit(buildCollectionTree(collections || []));
                  return flat.map(({ collection: col, depth }) => (
                    <option key={col.id} value={col.id}>
                      {`${'\u00A0\u00A0'.repeat(depth)}${depth > 0 ? '↳ ' : ''}${getCollectionSelectPrefix(col.icon)}${col.name}`}
                    </option>
                  ));
                })()}
              </select>
              <button
                type="button"
                onClick={handleBulkDelete}
                style={{ ...toolbarButtonStyle, color: '#f87171' }}
              >
                <Trash2 size={12} />
                <span>Trash</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={clearSelection}
            title="Clear selection"
            style={{ ...toolbarButtonStyle, padding: '5px 7px' }}
          >
            <X size={12} />
          </button>
        </div>
      )}
    </div>
  );

  const renderSentinel = () =>
    visibleCount < items.length ? (
      <div
        ref={sentinelRef}
        style={{
          display: 'flex',
          justifyContent: 'center',
          padding: '16px 0',
        }}
      >
        <button
          type="button"
          onClick={() =>
            setVisibleCount((count) => Math.min(items.length, count + RENDER_CHUNK))
          }
          style={toolbarButtonStyle}
        >
          Show more ({items.length - visibleCount} remaining)
        </button>
      </div>
    ) : null;

  // Compact List Mode
  if (viewLayout === 'list') {
    return (
      <div className="bookmark-list-wrapper">
        {selectionToolbar}
        <div
          className="bookmark-list-container"
          style={{ padding: '12px 28px 16px 28px', display: 'flex', flexDirection: 'column', gap: '4px' }}
        >
          {visibleItems.map((bookmark) => renderCard(bookmark, true))}
          {renderSentinel()}
        </div>
      </div>
    );
  }

  // Masonry Column Grid Mode (avoids forced equal-height row gaps)
  return (
    <div className="bookmark-list-wrapper">
      {selectionToolbar}
      <div
        className="bookmark-grid-container"
        style={{
          padding: '12px 28px 6px 28px',
          columnWidth: '320px',
          columnGap: '14px',
        }}
      >
        {visibleItems.map((bookmark) => (
          <div
            key={bookmark.id}
            style={{
              breakInside: 'avoid',
              pageBreakInside: 'avoid',
              marginBottom: '14px',
            }}
          >
            <BookmarkCard
              bookmark={bookmark}
              collections={props.collections}
              onToggleFavorite={props.onToggleFavorite}
              onTogglePin={props.onTogglePin}
              onToggleArchive={props.onToggleArchive}
              onDelete={props.onDelete}
              onRestore={props.onRestore}
              onPurge={props.onPurge}
              onSelectTag={props.onSelectTag}
              onEdit={props.onEditBookmark}
              isCompact={false}
              isSelected={selectedIds.has(bookmark.id)}
              onToggleSelect={toggleSelect}
            />
          </div>
        ))}
      </div>
      {visibleCount < items.length && (
        <div style={{ padding: '0 28px 20px 28px' }}>{renderSentinel()}</div>
      )}
    </div>
  );
};
