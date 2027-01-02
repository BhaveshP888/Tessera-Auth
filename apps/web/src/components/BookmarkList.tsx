import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkCard } from './BookmarkCard.js';
import { confirmAction } from './ConfirmDialog.js';
import { MOSAICS_ENABLED, RSS_ENABLED } from '../config/features.js';
import { FeedPanel } from './FeedPanel.js';
import { BookmarkGalleryCard, BookmarkTableView } from './BookmarkViews.js';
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
  CheckSquare,
  Copy,
  FileText,
  FolderX,
  Image as ImageIcon,
  ImageOff,
  ImagePlus,
  Pin,
  Plus,
  RotateCcw,
  Rss,
  Share2,
  SlidersHorizontal,
  Star,
  StickyNote,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  useFilteredBookmarks,
  useLibraryStore,
  type BookmarkFilters,
  type SortOption,
} from '../store/useLibraryStore.js';
import { useUIStore, type ViewLayout } from '../store/useUIStore.js';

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
  viewLayout?: ViewLayout;
  onOpenAddModal?: () => void;
}

const SORT_LABELS: Record<SortOption, string> = {
  newest: 'Newest',
  oldest: 'Oldest',
  updated: 'Updated',
  title_asc: 'Title A–Z',
  title_desc: 'Title Z–A',
  domain: 'Domain',
};

function safeHostname(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, '');
  } catch {
    return urlStr;
  }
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

const FILTER_OPTIONS: ReadonlyArray<{
  key: keyof BookmarkFilters;
  label: string;
  renderIcon: () => React.ReactNode;
}> = [
  { key: 'pinned', label: 'Pinned', renderIcon: () => <Pin size={12} /> },
  { key: 'favorites', label: 'Favorites', renderIcon: () => <Star size={12} /> },
  { key: 'hasNotes', label: 'Has notes', renderIcon: () => <StickyNote size={12} /> },
  { key: 'hasPreview', label: 'Has preview', renderIcon: () => <ImageIcon size={12} /> },
  { key: 'missingPreview', label: 'Missing preview', renderIcon: () => <ImageOff size={12} /> },
  { key: 'untagged', label: 'Untagged', renderIcon: () => <Tag size={12} /> },
  { key: 'uncategorized', label: 'No folder', renderIcon: () => <FolderX size={12} /> },
  { key: 'onlyNotes', label: 'Notes', renderIcon: () => <StickyNote size={12} /> },
  { key: 'onlyImages', label: 'Images', renderIcon: () => <ImageIcon size={12} /> },
  { key: 'onlyPdfs', label: 'PDFs', renderIcon: () => <FileText size={12} /> },
];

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
  const storeFeedSources = useLibraryStore((s) => s.feedSources);
  const storeBookmarks = useLibraryStore((s) => s.bookmarks);
  const storeIsVaultUnlocked = useLibraryStore((s) => s.isVaultUnlocked);
  const activeSection = useLibraryStore((s) => s.activeSection);
  const activeFilters = useLibraryStore((s) => s.activeFilters);
  const toggleBookmarkFilter = useLibraryStore((s) => s.toggleBookmarkFilter);
  const clearBookmarkFilters = useLibraryStore((s) => s.clearBookmarkFilters);
  const sortBy = useLibraryStore((s) => s.sortBy);
  const setSortBy = useLibraryStore((s) => s.setSortBy);
  const setViewFilter = useLibraryStore((s) => s.setViewFilter);
  const setSelectedCollectionId = useLibraryStore((s) => s.setSelectedCollectionId);
  const setSelectedTag = useLibraryStore((s) => s.setSelectedTag);
  const setSearchQuery = useLibraryStore((s) => s.setSearchQuery);
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite);
  const togglePin = useLibraryStore((s) => s.togglePin);
  const toggleArchive = useLibraryStore((s) => s.toggleArchive);
  const deleteBookmark = useLibraryStore((s) => s.deleteBookmark);
  const restoreBookmark = useLibraryStore((s) => s.restoreBookmark);
  const purgeBookmark = useLibraryStore((s) => s.purgeBookmark);
  const openAddBookmarkModal = useUIStore((s) => s.openAddBookmarkModal);

  const bulkUpdateBookmarks = useLibraryStore((s) => s.bulkUpdateBookmarks);
  const bulkDeleteBookmarks = useLibraryStore((s) => s.bulkDeleteBookmarks);
  const bulkRestoreBookmarks = useLibraryStore((s) => s.bulkRestoreBookmarks);
  const bulkPurgeBookmarks = useLibraryStore((s) => s.bulkPurgeBookmarks);

  const items = props.bookmarks !== undefined ? props.bookmarks : storeFilteredBookmarks;
  const searchQuery = props.searchQuery !== undefined ? props.searchQuery : storeSearchQuery;
  const viewLayout = props.viewLayout || storeViewLayout;
  const onOpenAddModal = props.onOpenAddModal || (() => storeOpenAddBookmarkModal(null));
  const collections = props.collections || storeCollections;
  const [folderTab, setFolderTab] = useState<'bookmarks' | 'feeds'>('bookmarks');

  useEffect(() => {
    setFolderTab('bookmarks');
  }, [storeSelectedCollectionId]);

  const activeFolder = useMemo(
    () =>
      storeSelectedCollectionId && activeSection !== 'vault' && props.bookmarks === undefined
        ? collections.find((c) => c.id === storeSelectedCollectionId) ?? null
        : null,
    [storeSelectedCollectionId, activeSection, props.bookmarks, collections],
  );
  const activeFolderFeeds = useMemo(
    () =>
      activeFolder && RSS_ENABLED
        ? storeFeedSources.filter((f) => f.folderId === activeFolder.id)
        : [],
    [activeFolder, storeFeedSources],
  );
  const isFeedOnlyFolder = Boolean(RSS_ENABLED && activeFolder?.folderKind === 'feed');
  const folderSwitchBar =
    RSS_ENABLED && activeFolder && !isFeedOnlyFolder ? (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 28px 0 28px',
          gap: '10px',
        }}
      >
        <div
          role="tablist"
          aria-label="Folder view"
          style={{
            display: 'inline-flex',
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)',
            padding: '2px',
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={folderTab === 'bookmarks'}
            onClick={() => setFolderTab('bookmarks')}
            style={{
              padding: '4px 10px',
              borderRadius: '4px',
              fontSize: '12px',
              fontWeight: 500,
              background: folderTab === 'bookmarks' ? 'var(--surface-active)' : 'transparent',
              color: folderTab === 'bookmarks' ? 'var(--text-primary)' : 'var(--text-muted)',
              cursor: 'pointer',
            }}
          >
            Bookmarks ({items.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={folderTab === 'feeds'}
            onClick={() => setFolderTab('feeds')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '4px 10px',
              borderRadius: '4px',
              fontSize: '12px',
              fontWeight: 500,
              background: folderTab === 'feeds' ? 'var(--surface-active)' : 'transparent',
              color: folderTab === 'feeds' ? 'var(--text-primary)' : 'var(--text-muted)',
              cursor: 'pointer',
            }}
          >
            <Rss size={11} style={{ color: 'var(--accent)' }} />
            <span>Feeds ({activeFolderFeeds.length})</span>
          </button>
        </div>
      </div>
    ) : null;
  const isTrashView =
    props.bookmarks === undefined
      ? storeViewFilter === 'trash'
      : items.length > 0 && items.every((b) => Boolean(b.deletedAt));

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [visibleCount, setVisibleCount] = useState(RENDER_CHUNK);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const [moveCollectionId, setMoveCollectionId] = useState('');
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);
  const filtersMenuRef = useRef<HTMLDivElement | null>(null);
  const masonryContainerRef = useRef<HTMLDivElement | null>(null);
  const [masonryColumns, setMasonryColumns] = useState<number>(2);

  const isMasonryActive =
    viewLayout === 'grid' &&
    !(activeFolder && (isFeedOnlyFolder || folderTab === 'feeds')) &&
    items.length > 0;

  useEffect(() => {
    if (!isMasonryActive) return;
    const el = masonryContainerRef.current;
    if (!el) return;

    const computeColumns = (contentWidth: number): number =>
      // Matches columnWidth: 320px + columnGap: 14px
      Math.max(1, Math.floor((contentWidth + 14) / 334));

    const updateFromWidth = (contentWidth: number) => {
      if (contentWidth <= 0) return;
      const next = computeColumns(contentWidth);
      setMasonryColumns((prev) => (prev === next ? prev : next));
    };

    const styles = window.getComputedStyle(el);
    const padX =
      (Number.parseFloat(styles.paddingLeft) || 0) +
      (Number.parseFloat(styles.paddingRight) || 0);
    updateFromWidth(el.clientWidth - padX);

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateFromWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isMasonryActive]);

  const activeFilterKeys = useMemo(
    () => FILTER_OPTIONS.filter((opt) => activeFilters[opt.key]),
    [activeFilters],
  );

  useEffect(() => {
    if (!isFiltersOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (filtersMenuRef.current && !filtersMenuRef.current.contains(e.target as Node)) {
        setIsFiltersOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFiltersOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [isFiltersOpen]);

  useEffect(() => {
    setSelectedIds(new Set());
    setIsSelectMode(false);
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

  const clearSelection = () => {
    setSelectedIds(new Set());
    setIsSelectMode(false);
  };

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
    void (async () => {
      const ok = await confirmAction({
        title: 'Delete Permanently',
        message: `Permanently delete ${selectedArray.length} item${
          selectedArray.length === 1 ? '' : 's'
        }? This cannot be undone.`,
        confirmLabel: 'Delete Permanently',
        destructive: true,
      });
      if (!ok) return;
      bulkPurgeBookmarks(selectedArray);
      clearSelection();
    })();
  };

  if (activeFolder && (isFeedOnlyFolder || folderTab === 'feeds')) {
    return (
      <div className="bookmark-list-wrapper">
        {folderSwitchBar}
        <FeedPanel folderId={activeFolder.id} />
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="bookmark-list-wrapper">
        {folderSwitchBar}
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
            : activeFilterKeys.length > 0
              ? 'No bookmarks match these filters'
              : isTrashView
                ? 'Trash is empty'
                : 'No bookmarks in this view'}
        </h3>
        <p style={{ fontSize: '12.5px', color: 'var(--text-muted)', maxWidth: '320px', lineHeight: 1.45, marginBottom: '18px' }}>
          {searchQuery
            ? 'Try adjusting your search terms or clearing the active tag filter.'
            : activeFilterKeys.length > 0
              ? `Active: ${activeFilterKeys.map((f) => f.label).join(', ')}`
              : isTrashView
                ? 'Deleted bookmarks appear here so you can restore them or remove them permanently.'
                : 'Save articles, docs, and links with zero-knowledge end-to-end encryption.'}
        </p>
        {activeFilterKeys.length > 0 && (
          <button
            type="button"
            onClick={clearBookmarkFilters}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '7px 14px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface)',
              border: '1px solid var(--border-hover)',
              color: 'var(--text-primary)',
              fontSize: '12.5px',
              fontWeight: 500,
              cursor: 'pointer',
              marginBottom: !searchQuery && !isTrashView ? '8px' : 0,
            }}
          >
            <X size={13} />
            <span>Clear filters</span>
          </button>
        )}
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
        onToggleSelect={isSelectMode ? toggleSelect : undefined}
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
        {isSelectMode ? (
          <>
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
            <button
              type="button"
              onClick={() => {
                setSelectedIds(new Set());
                setIsSelectMode(false);
              }}
              style={toolbarButtonStyle}
            >
              <X size={12} />
              <span>Done</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setIsSelectMode(true)}
            style={toolbarButtonStyle}
            title="Select bookmarks for bulk actions"
          >
            <CheckSquare size={12} />
            <span>Select</span>
          </button>
        )}
        {!isTrashView && (
          <div style={{ position: 'relative' }} ref={filtersMenuRef}>
            <button
              type="button"
              onClick={() => setIsFiltersOpen((prev) => !prev)}
              aria-expanded={isFiltersOpen}
              aria-haspopup="menu"
              style={{
                ...toolbarButtonStyle,
                background:
                  isFiltersOpen || activeFilterKeys.length > 0
                    ? 'var(--surface-active)'
                    : 'var(--surface)',
                borderColor:
                  activeFilterKeys.length > 0 ? 'var(--border-hover)' : 'var(--border)',
                color:
                  activeFilterKeys.length > 0 ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
              title="Filter bookmarks by Pinned, Favorites, Notes, Preview, Tags, or Folder"
            >
              <SlidersHorizontal size={12} />
              <span>
                Filters{activeFilterKeys.length > 0 ? ` (${activeFilterKeys.length})` : ''}
              </span>
            </button>

            {isFiltersOpen && (
              <div
                role="menu"
                aria-label="Bookmark filters"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  minWidth: '210px',
                  background: 'var(--surface-elevated)',
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-md)',
                  boxShadow: 'var(--shadow-lg)',
                  padding: '6px',
                  zIndex: 55,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '2px',
                }}
              >
                {FILTER_OPTIONS.map((opt) => {
                  const isOn = activeFilters[opt.key];
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={isOn}
                      onClick={() => toggleBookmarkFilter(opt.key)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        width: '100%',
                        padding: '7px 9px',
                        borderRadius: 'var(--radius-sm)',
                        border: 'none',
                        background: isOn ? 'var(--surface-active)' : 'transparent',
                        color: isOn ? 'var(--text-primary)' : 'var(--text-secondary)',
                        fontSize: '12px',
                        fontWeight: isOn ? 600 : 500,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                      onMouseEnter={(e) => {
                        if (!isOn) e.currentTarget.style.background = 'var(--surface-hover)';
                      }}
                      onMouseLeave={(e) => {
                        if (!isOn) e.currentTarget.style.background = 'transparent';
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                        {opt.renderIcon()}
                        <span>{opt.label}</span>
                      </span>
                      {isOn && <Check size={12} style={{ color: 'var(--accent)' }} />}
                    </button>
                  );
                })}
                {activeFilterKeys.length > 0 && (
                  <>
                    <div
                      style={{
                        height: '1px',
                        background: 'var(--border)',
                        margin: '4px 2px',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        clearBookmarkFilters();
                        setIsFiltersOpen(false);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '5px',
                        width: '100%',
                        padding: '6px 9px',
                        borderRadius: 'var(--radius-sm)',
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--text-muted)',
                        fontSize: '11.5px',
                        cursor: 'pointer',
                      }}
                    >
                      <X size={11} />
                      <span>Clear all filters</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
        {!isTrashView &&
          activeFilterKeys.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => toggleBookmarkFilter(opt.key)}
              title={`Remove ${opt.label} filter`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '4px 8px',
                borderRadius: '999px',
                background: 'var(--surface-active)',
                border: '1px solid var(--border-hover)',
                color: 'var(--text-primary)',
                fontSize: '11px',
                fontWeight: 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {opt.renderIcon()}
              <span>{opt.label}</span>
              <X size={10} style={{ color: 'var(--text-muted)' }} />
            </button>
          ))}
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
        {/* Active Sort & Filter Context Chips (visible across all view modes) */}
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            padding: '3px 8px',
            borderRadius: '999px',
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border)',
            color: 'var(--text-muted)',
            fontSize: '10.5px',
            fontFamily: 'var(--font-mono)',
            whiteSpace: 'nowrap',
          }}
          title="Current sort order"
        >
          <span>Sort: {SORT_LABELS[sortBy]}</span>
        </span>
        {props.bookmarks === undefined && storeViewFilter !== 'all' && (
          <button
            type="button"
            onClick={() => setViewFilter('all')}
            title="Clear view filter"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '3px 8px',
              borderRadius: '999px',
              background: 'var(--surface-active)',
              border: '1px solid var(--border-hover)',
              color: 'var(--text-primary)',
              fontSize: '10.5px',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <span>
              {storeViewFilter === 'archived' ? 'Archive' : 'Trash'}
            </span>
            <X size={10} style={{ color: 'var(--text-muted)' }} />
          </button>
        )}
        {props.bookmarks === undefined && storeSelectedCollectionId && (
          <button
            type="button"
            onClick={() => setSelectedCollectionId(null)}
            title="Clear folder filter"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '3px 8px',
              borderRadius: '999px',
              background: 'var(--surface-active)',
              border: '1px solid var(--border-hover)',
              color: 'var(--text-primary)',
              fontSize: '10.5px',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <span>
              {collections.find((c) => c.id === storeSelectedCollectionId)?.name ?? 'Folder'}
            </span>
            <X size={10} style={{ color: 'var(--text-muted)' }} />
          </button>
        )}
        {props.bookmarks === undefined && storeSelectedTag && (
          <button
            type="button"
            onClick={() => setSelectedTag(null)}
            title="Clear tag filter"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '3px 8px',
              borderRadius: '999px',
              background: 'var(--surface-active)',
              border: '1px solid var(--border-hover)',
              color: 'var(--text-primary)',
              fontSize: '10.5px',
              fontFamily: 'var(--font-mono)',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <span>{storeSelectedTag}</span>
            <X size={10} style={{ color: 'var(--text-muted)' }} />
          </button>
        )}
        {props.bookmarks === undefined && searchQuery.trim() && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            title="Clear search query"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '3px 8px',
              borderRadius: '999px',
              background: 'var(--surface-active)',
              border: '1px solid var(--border-hover)',
              color: 'var(--text-primary)',
              fontSize: '10.5px',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <span>&ldquo;{searchQuery.trim()}&rdquo;</span>
            <X size={10} style={{ color: 'var(--text-muted)' }} />
          </button>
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
              {MOSAICS_ENABLED && activeSection !== 'vault' && (
                <button
                  type="button"
                  onClick={() => useUIStore.getState().openAddToMosaicModal(selectedArray)}
                  style={toolbarButtonStyle}
                  title="Add selected bookmarks to a new or existing Mosaic"
                >
                  <Share2 size={12} />
                  <span>Add to Mosaic</span>
                </button>
              )}
              <select
                aria-label="Move selected bookmarks to folder"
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

  // Table Data View (sortable columns + exact row order)
  if (viewLayout === 'table') {
    return (
      <div className="bookmark-list-wrapper">
        {selectionToolbar}
        <BookmarkTableView
          bookmarks={visibleItems}
          collections={collections}
          isTrashView={isTrashView}
          sortBy={sortBy}
          onChangeSort={setSortBy}
          selectedIds={selectedIds}
          allSelected={allSelected}
          onToggleSelect={isSelectMode ? toggleSelect : undefined}
          onToggleSelectAll={isSelectMode ? toggleSelectAll : undefined}
          onToggleFavorite={props.onToggleFavorite || toggleFavorite}
          onTogglePin={props.onTogglePin || togglePin}
          onToggleArchive={props.onToggleArchive || toggleArchive}
          onEdit={props.onEditBookmark || ((b) => openAddBookmarkModal(b))}
          onDelete={props.onDelete || deleteBookmark}
          onRestore={props.onRestore || restoreBookmark}
          onPurge={props.onPurge || purgeBookmark}
          onSelectTag={props.onSelectTag || setSelectedTag}
        />
        {visibleCount < items.length && (
          <div style={{ padding: '0 28px 20px 28px' }}>{renderSentinel()}</div>
        )}
      </div>
    );
  }

  // Gallery Grid View (strict left-to-right row order matching active sort)
  if (viewLayout === 'gallery') {
    return (
      <div className="bookmark-list-wrapper">
        {selectionToolbar}
        <div
          className="bookmark-gallery-container"
          style={{
            padding: '12px 28px 16px 28px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
            gap: '14px',
          }}
        >
          {visibleItems.map((bookmark) => (
            <BookmarkGalleryCard
              key={bookmark.id}
              bookmark={bookmark}
              collections={collections}
              isTrashView={isTrashView}
              isSelected={selectedIds.has(bookmark.id)}
              onToggleSelect={isSelectMode ? toggleSelect : undefined}
              onToggleFavorite={props.onToggleFavorite || toggleFavorite}
              onTogglePin={props.onTogglePin || togglePin}
              onToggleArchive={props.onToggleArchive || toggleArchive}
              onEdit={props.onEditBookmark || ((b) => openAddBookmarkModal(b))}
              onDelete={props.onDelete || deleteBookmark}
              onRestore={props.onRestore || restoreBookmark}
              onPurge={props.onPurge || purgeBookmark}
              onSelectTag={props.onSelectTag || setSelectedTag}
            />
          ))}
        </div>
        {visibleCount < items.length && (
          <div style={{ padding: '0 28px 20px 28px' }}>{renderSentinel()}</div>
        )}
      </div>
    );
  }

  // Compact List Mode (groups cleanly by domain when sorted by Domain)
  if (viewLayout === 'list') {
    let lastDomain = '';
    return (
      <div className="bookmark-list-wrapper">
        {selectionToolbar}
        <div
          className="bookmark-list-container"
          style={{ padding: '12px 28px 16px 28px', display: 'flex', flexDirection: 'column', gap: '4px' }}
        >
          {visibleItems.map((bookmark) => {
            const domain = safeHostname(bookmark.url);
            const isFirstDomainHeader = !lastDomain;
            const showDomainHeader = sortBy === 'domain' && domain !== lastDomain;
            if (showDomainHeader) lastDomain = domain;
            return (
              <React.Fragment key={bookmark.id}>
                {showDomainHeader && (
                  <div
                    style={{
                      fontSize: '10.5px',
                      fontWeight: 600,
                      fontFamily: 'var(--font-mono)',
                      color: 'var(--text-muted)',
                      textTransform: 'lowercase',
                      padding: isFirstDomainHeader ? '2px 4px' : '10px 4px 2px 4px',
                      letterSpacing: '0.02em',
                    }}
                  >
                    {domain}
                  </div>
                )}
                {renderCard(bookmark, true)}
              </React.Fragment>
            );
          })}
          {renderSentinel()}
        </div>
      </div>
    );
  }

  // Balanced Row-Major Masonry Grid Mode: places the first row strictly
  // left-to-right (1 | 2 | 3), then assigns each subsequent card to the
  // shortest estimated column so tall preview cards never pile into one lane.
  const estimateCardHeight = (b: Bookmark): number => {
    let h = 112;
    if (b.previewImageUrl && /^https?:\/\//i.test(b.previewImageUrl.trim())) h += 188;
    if (b.title && b.title.length > 44) h += Math.min(44, Math.ceil((b.title.length - 44) / 40) * 22);
    if (b.description) h += Math.min(66, Math.ceil(b.description.length / 56) * 20);
    if (b.tags && b.tags.length > 0) h += 28;
    if (b.notes) h += 20;
    return h + 14;
  };

  const columns: Bookmark[][] = Array.from({ length: masonryColumns }, () => []);
  const columnHeights: number[] = Array.from({ length: masonryColumns }, () => 0);
  for (let i = 0; i < visibleItems.length; i++) {
    const bookmark = visibleItems[i]!;
    let targetCol = 0;
    if (i < masonryColumns) {
      targetCol = i;
    } else {
      let minHeight = columnHeights[0]!;
      for (let c = 1; c < masonryColumns; c++) {
        if (columnHeights[c]! < minHeight) {
          minHeight = columnHeights[c]!;
          targetCol = c;
        }
      }
    }
    columns[targetCol]!.push(bookmark);
    columnHeights[targetCol] = columnHeights[targetCol]! + estimateCardHeight(bookmark);
  }

  return (
    <div className="bookmark-list-wrapper">
      {folderSwitchBar}
      {selectionToolbar}
      <div
        ref={masonryContainerRef}
        className="bookmark-grid-container"
        style={{
          padding: '12px 28px 6px 28px',
          display: 'flex',
          alignItems: 'flex-start',
          gap: '14px',
        }}
      >
        {columns.map((columnItems, colIndex) => (
          <div
            key={colIndex}
            style={{
              flex: '1 1 0',
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
          >
            {columnItems.map((bookmark) => (
              <div key={bookmark.id}>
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
                  onToggleSelect={isSelectMode ? toggleSelect : undefined}
                />
              </div>
            ))}
          </div>
        ))}
      </div>
      {visibleCount < items.length && (
        <div style={{ padding: '0 28px 20px 28px' }}>{renderSentinel()}</div>
      )}
    </div>
  );
};
