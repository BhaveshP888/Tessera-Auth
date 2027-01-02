import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Image as ImageIcon,
  Lock,
  Pencil,
  Pin,
  RotateCcw,
  Star,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type { Bookmark, Collection } from '@tessera/schemas';
import {
  getCollectionColor,
  getEffectiveBookmarkKind,
  isGifUrl,
  isPrivateOrLocalHost,
  isSafeEmbeddedImageDataUri,
  resolveGifDirectUrl,
  safeHttpUrl,
  sanitizeFaviconUrl,
} from '@tessera/core';

import { CollectionIcon } from './CollectionIcon.js';
import { BookmarkDragHandle } from './DragHandle.js';
import { GifPreviewImage } from './GifPreviewImage.js';
import type { SortOption } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { useIsMobile } from '../hooks/useIsMobile.js';

const failedViewFaviconUrls = new Set<string>();
const failedViewPreviewUrls = new Set<string>();

function getDomain(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, '');
  } catch {
    return urlStr;
  }
}

function getFallbackFavicon(urlStr: string): string {
  try {
    if (isPrivateOrLocalHost(urlStr)) return '';
    return new URL('/favicon.ico', urlStr).toString();
  } catch {
    return '';
  }
}

function resolveSafePreview(
  rawUrl: string | undefined,
  enabled: boolean,
  isVaultItem = false,
): string {
  if (!enabled || isVaultItem) return '';
  const raw = (rawUrl || '').trim();
  if (!raw || failedViewPreviewUrls.has(raw)) return '';
  try {
    const parsed = new URL(raw);
    const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
    if (parsed.protocol !== 'https:' && (isHttpsPage || parsed.protocol !== 'http:')) {
      return '';
    }
    if (isPrivateOrLocalHost(raw)) return '';
    const normalized = parsed.toString();
    return failedViewPreviewUrls.has(normalized) ? '' : normalized;
  } catch {
    return '';
  }
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export interface BookmarkViewActionsProps {
  collections: readonly Collection[];
  isTrashView: boolean;
  selectedIds: ReadonlySet<string>;
  onToggleSelect?: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onTogglePin: (id: string) => void;
  onToggleArchive: (id: string) => void;
  onEdit: (bookmark: Bookmark) => void;
  onDelete: (id: string) => void;
  onRestore: (id: string) => void;
  onPurge: (id: string) => void;
  onSelectTag: (tag: string) => void;
}

const iconActionStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '26px',
  height: '26px',
  borderRadius: 'var(--radius-sm)',
  border: '1px solid transparent',
  background: 'transparent',
  color: 'var(--text-muted)',
  cursor: 'pointer',
  padding: 0,
};

export interface BookmarkGalleryCardProps extends Omit<BookmarkViewActionsProps, 'selectedIds'> {
  bookmark: Bookmark;
  isSelected: boolean;
}

export const BookmarkGalleryCard: React.FC<BookmarkGalleryCardProps> = React.memo(({
  bookmark,
  collections,
  isTrashView,
  isSelected,
  onToggleSelect,
  onToggleFavorite,
  onTogglePin,
  onToggleArchive,
  onEdit,
  onDelete,
  onRestore,
  onPurge,
  onSelectTag,
}) => {
  const showPreviewImages = useUIStore((s) => s.showPreviewImages);
  const openViewerModal = useUIStore((s) => s.openViewerModal);
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  const [failedFaviconUrl, setFailedFaviconUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isHovered, setIsHovered] = useState(false);

  const kind = getEffectiveBookmarkKind(bookmark);
  const isRichViewable = kind === 'note' || kind === 'image' || kind === 'pdf';
  const safeEmbedded = isSafeEmbeddedImageDataUri(bookmark.embeddedImage);
  const domain =
    kind === 'note'
      ? bookmark.textFormat === 'markdown'
        ? 'Markdown note'
        : 'Text note'
      : getDomain(bookmark.url) || (safeEmbedded ? 'E2EE Image' : '');
  const collection = collections.find((c) => c.id === bookmark.collectionId);
  const isVaultItem = Boolean(bookmark.isVault);
  const favicon =
    isVaultItem || kind === 'note' || !bookmark.url
      ? ''
      : sanitizeFaviconUrl(bookmark.faviconUrl, bookmark.url) || getFallbackFavicon(bookmark.url);
  const showFavicon = Boolean(
    favicon && failedFaviconUrl !== favicon && !failedViewFaviconUrls.has(favicon),
  );
  const rawPreviewCandidate = bookmark.previewImageUrl || (kind === 'image' ? bookmark.url : undefined);
  const resolvedPreviewCandidate =
    rawPreviewCandidate && isGifUrl(rawPreviewCandidate, bookmark.mimeType)
      ? resolveGifDirectUrl(rawPreviewCandidate) || rawPreviewCandidate
      : rawPreviewCandidate;
  const previewUrl =
    safeEmbedded && (!isVaultItem || showPreviewImages)
      ? safeEmbedded
      : resolveSafePreview(
          resolvedPreviewCandidate,
          showPreviewImages,
          isVaultItem,
        );
  const isGifPreview = Boolean(
    previewUrl &&
      (isGifUrl(previewUrl, bookmark.mimeType) ||
        (kind === 'image' && isGifUrl(bookmark.url, bookmark.mimeType))),
  );
  const showPreview = Boolean(previewUrl && failedPreviewUrl !== previewUrl);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    const val = kind === 'note' ? bookmark.noteBody || bookmark.notes || '' : bookmark.url;
    if (!val) return;
    void navigator.clipboard?.writeText(val);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <article
      data-bookmark-drag-item
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        opacity: isDragging ? 0.55 : 1,
        borderRadius: 'var(--radius-md)',
        background: isSelected ? 'var(--surface-active)' : 'var(--surface)',
        border: `1px solid ${
          isSelected
            ? 'var(--accent)'
            : bookmark.isPinned
              ? 'var(--border-hover)'
              : 'var(--border)'
        }`,
        overflow: 'hidden',
        transition: 'border-color 0.14s ease, background-color 0.14s ease',
      }}
    >
      {/* Visual 16:9 Cover Frame */}
      <a
        href={isRichViewable ? undefined : safeHttpUrl(bookmark.url) || '#'}
        target={isRichViewable ? undefined : '_blank'}
        rel={isRichViewable ? undefined : 'noopener noreferrer'}
        draggable={false}
        onClick={
          isRichViewable
            ? (e) => {
                e.preventDefault();
                openViewerModal(bookmark);
              }
            : undefined
        }
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
          aspectRatio: '16 / 9',
          background: 'var(--bg-secondary)',
          borderBottom: '1px solid var(--border)',
          overflow: 'hidden',
          textDecoration: 'none',
          cursor: 'pointer',
        }}
      >
        {showPreview ? (
          isGifPreview ? (
            <GifPreviewImage
              src={previewUrl}
              alt={bookmark.title}
              onError={() => {
                if (!safeEmbedded) {
                  failedViewPreviewUrls.add(previewUrl);
                  setFailedPreviewUrl(previewUrl);
                }
              }}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
              }}
            />
          ) : (
            <img
              src={previewUrl}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              referrerPolicy="no-referrer"
              onError={() => {
                if (!safeEmbedded) {
                  failedViewPreviewUrls.add(previewUrl);
                  setFailedPreviewUrl(previewUrl);
                }
              }}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                display: 'block',
              }}
            />
          )
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              padding: '16px',
              color: 'var(--text-muted)',
              textAlign: 'center',
            }}
          >
            {kind === 'note' ? (
              <StickyNote size={24} style={{ color: 'var(--amber)', opacity: 0.85 }} />
            ) : kind === 'pdf' ? (
              <FileText size={24} style={{ color: '#f87171', opacity: 0.85 }} />
            ) : kind === 'image' ? (
              <ImageIcon size={24} style={{ color: 'var(--accent)', opacity: 0.85 }} />
            ) : showFavicon ? (
              <img
                src={favicon}
                alt=""
                width={28}
                height={28}
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => {
                  failedViewFaviconUrls.add(favicon);
                  setFailedFaviconUrl(favicon);
                }}
                style={{ width: '28px', height: '28px', borderRadius: '6px', opacity: 0.9 }}
              />
            ) : (
              <Globe size={24} style={{ opacity: 0.45 }} />
            )}
            <span
              style={{
                fontSize: '11px',
                fontFamily: 'var(--font-mono)',
                maxWidth: '90%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {kind === 'pdf' ? 'PDF Document' : kind === 'note' ? (bookmark.textFormat === 'markdown' ? 'Markdown Note' : 'Text Note') : domain}
            </span>
          </div>
        )}

        {/* Corner drag handle */}
        <BookmarkDragHandle
          bookmark={bookmark}
          parentHovered={isHovered || isDragging}
          onDragStateChange={setIsDragging}
          overlay
          style={{
            position: 'absolute',
            top: '8px',
            left: onToggleSelect ? '34px' : '8px',
            zIndex: 2,
          }}
        />

        {/* Overlay checkbox (only in Select mode) */}
        {onToggleSelect && (
          <button
            type="button"
            role="checkbox"
            aria-checked={isSelected}
            aria-label={`Select ${bookmark.title}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onToggleSelect(bookmark.id);
            }}
            style={{
              position: 'absolute',
              top: '8px',
              left: '8px',
              width: '18px',
              height: '18px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: '4px',
              border: `1px solid ${isSelected ? 'var(--accent)' : 'rgba(255,255,255,0.35)'}`,
              background: isSelected ? 'var(--accent)' : 'rgba(0,0,0,0.55)',
              color: isSelected ? 'var(--accent-contrast)' : 'transparent',
              cursor: 'pointer',
              padding: 0,
            }}
          >
            <Check size={11} strokeWidth={3} />
          </button>
        )}

        {/* Status Badges */}
        {(bookmark.isPinned || bookmark.isVault || bookmark.isFavorite) && (
          <div
            style={{
              position: 'absolute',
              top: '8px',
              right: '8px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
            }}
          >
            {bookmark.isVault && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '20px',
                  height: '20px',
                  borderRadius: '4px',
                  background: 'rgba(0,0,0,0.65)',
                  color: 'var(--amber)',
                }}
                title="Private Vault"
              >
                <Lock size={11} />
              </span>
            )}
            {bookmark.isPinned && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '20px',
                  height: '20px',
                  borderRadius: '4px',
                  background: 'rgba(0,0,0,0.65)',
                  color: 'var(--accent)',
                }}
                title="Pinned"
              >
                <Pin size={11} fill="currentColor" />
              </span>
            )}
            {bookmark.isFavorite && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '20px',
                  height: '20px',
                  borderRadius: '4px',
                  background: 'rgba(0,0,0,0.65)',
                  color: '#facc15',
                }}
                title="Favorite"
              >
                <Star size={11} fill="currentColor" />
              </span>
            )}
          </div>
        )}
      </a>

      {/* Body */}
      <div
        style={{
          padding: '11px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          flex: 1,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
          <span
            style={{
              width: '14px',
              height: '14px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            {showFavicon ? (
              <img
                src={favicon}
                alt=""
                width={14}
                height={14}
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => {
                  failedViewFaviconUrls.add(favicon);
                  setFailedFaviconUrl(favicon);
                }}
                style={{ width: '14px', height: '14px', borderRadius: '3px', display: 'block' }}
              />
            ) : (
              <Globe size={12} style={{ color: 'var(--text-muted)' }} />
            )}
          </span>
          <span
            style={{
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
              color: 'var(--text-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: 1,
            }}
          >
            {domain}
          </span>
        </div>

        {isRichViewable ? (
          <button
            type="button"
            onClick={() => openViewerModal(bookmark)}
            style={{
              fontSize: '13.5px',
              fontWeight: 600,
              lineHeight: 1.35,
              color: 'var(--text-primary)',
              textAlign: 'left',
              cursor: 'pointer',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            {bookmark.title}
          </button>
        ) : (
        <a
          href={safeHttpUrl(bookmark.url) || '#'}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            fontSize: '13.5px',
            fontWeight: 600,
            lineHeight: 1.35,
            color: 'var(--text-primary)',
            textDecoration: 'none',
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
        >
          {bookmark.title}
        </a>
        )}

        {bookmark.description?.trim() && (
          <p
            style={{
              fontSize: '11.5px',
              color: 'var(--text-secondary)',
              lineHeight: 1.4,
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              margin: 0,
            }}
          >
            {bookmark.description}
          </p>
        )}

        <div
          style={{
            marginTop: 'auto',
            paddingTop: '8px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '6px',
            borderTop: '1px solid var(--border)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', minWidth: 0, overflow: 'hidden' }}>
            {collection && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '10.5px',
                  color: 'var(--text-secondary)',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                <CollectionIcon
                  icon={collection.icon}
                  color={getCollectionColor(collection.name, collection.color)}
                  size={11}
                  dotSize={7}
                  fallback="dot"
                />
                <span>{collection.name}</span>
              </span>
            )}
            {bookmark.tags.slice(0, 2).map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => onSelectTag(tag)}
                style={{
                  fontSize: '10px',
                  fontFamily: 'var(--font-mono)',
                  padding: '1px 5px',
                  borderRadius: '4px',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {tag}
              </button>
            ))}
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '1px', flexShrink: 0 }}>
            {isTrashView ? (
              <>
                <button
                  type="button"
                  onClick={() => onRestore(bookmark.id)}
                  title="Restore"
                  aria-label={`Restore ${bookmark.title}`}
                  style={iconActionStyle}
                >
                  <RotateCcw size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => onPurge(bookmark.id)}
                  title="Delete forever"
                  aria-label={`Delete ${bookmark.title} forever`}
                  style={{ ...iconActionStyle, color: '#f87171' }}
                >
                  <Trash2 size={12} />
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleCopy}
                  title={copied ? 'Copied' : 'Copy URL'}
                  aria-label="Copy URL"
                  style={iconActionStyle}
                >
                  {copied ? <Check size={12} style={{ color: '#6ee7b7' }} /> : <Copy size={12} />}
                </button>
                <button
                  type="button"
                  onClick={() => onEdit(bookmark)}
                  title="Edit"
                  aria-label={`Edit ${bookmark.title}`}
                  style={iconActionStyle}
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => onToggleFavorite(bookmark.id)}
                  title={bookmark.isFavorite ? 'Unfavorite' : 'Favorite'}
                  aria-label={bookmark.isFavorite ? 'Unfavorite' : 'Favorite'}
                  style={{
                    ...iconActionStyle,
                    color: bookmark.isFavorite ? '#facc15' : 'var(--text-muted)',
                  }}
                >
                  <Star size={12} fill={bookmark.isFavorite ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  onClick={() => onTogglePin(bookmark.id)}
                  title={bookmark.isPinned ? 'Unpin' : 'Pin'}
                  aria-label={bookmark.isPinned ? 'Unpin' : 'Pin'}
                  style={{
                    ...iconActionStyle,
                    color: bookmark.isPinned ? 'var(--accent)' : 'var(--text-muted)',
                  }}
                >
                  <Pin size={12} fill={bookmark.isPinned ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  onClick={() => onToggleArchive(bookmark.id)}
                  title={bookmark.isArchived ? 'Unarchive' : 'Archive'}
                  aria-label={bookmark.isArchived ? 'Unarchive' : 'Archive'}
                  style={iconActionStyle}
                >
                  <Archive size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(bookmark.id)}
                  title="Move to Trash"
                  aria-label={`Move ${bookmark.title} to Trash`}
                  style={iconActionStyle}
                >
                  <Trash2 size={12} />
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </article>
  );
});

export interface BookmarkTableViewProps extends BookmarkViewActionsProps {
  bookmarks: readonly Bookmark[];
  sortBy: SortOption;
  onChangeSort: (sort: SortOption) => void;
  allSelected: boolean;
  onToggleSelectAll?: () => void;
}

export const BookmarkTableView: React.FC<BookmarkTableViewProps> = React.memo(({
  bookmarks,
  collections,
  isTrashView,
  sortBy,
  onChangeSort,
  selectedIds,
  allSelected,
  onToggleSelect,
  onToggleSelectAll,
  onToggleFavorite,
  onTogglePin,
  onToggleArchive,
  onEdit,
  onDelete,
  onRestore,
  onPurge,
  onSelectTag,
}) => {
  const [failedFavicons, setFailedFavicons] = useState<Set<string>>(() => new Set());
  const openViewerModal = useUIStore((s) => s.openViewerModal);
  const isMobile = useIsMobile();
  const collectionMap = useMemo(
    () => new Map(collections.map((c) => [c.id, c])),
    [collections],
  );

  const toggleTitleSort = () => {
    onChangeSort(sortBy === 'title_asc' ? 'title_desc' : 'title_asc');
  };

  const toggleDateSort = () => {
    if (sortBy === 'newest') onChangeSort('oldest');
    else if (sortBy === 'oldest') onChangeSort('updated');
    else onChangeSort('newest');
  };

  const renderSortArrow = (asc: boolean) =>
    asc ? <ArrowUp size={11} aria-hidden="true" /> : <ArrowDown size={11} aria-hidden="true" />;

  const headerBtnStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    border: 'none',
    background: 'transparent',
    padding: 0,
    fontSize: '11px',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    cursor: 'pointer',
  };

  if (isMobile) {
    const mobileSortPill = (
      label: string,
      isActive: boolean,
      asc: boolean,
      onClick: () => void,
    ) => (
      <button
        type="button"
        onClick={onClick}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '3px',
          padding: '4px 8px',
          borderRadius: 'var(--radius-sm)',
          border: `1px solid ${isActive ? 'var(--border-hover)' : 'var(--border)'}`,
          background: isActive ? 'var(--surface-active)' : 'var(--bg-secondary)',
          color: isActive ? 'var(--text-primary)' : 'var(--text-muted)',
          fontSize: '10.5px',
          fontWeight: 600,
          textTransform: 'uppercase',
          letterSpacing: '0.03em',
          cursor: 'pointer',
        }}
      >
        <span>{label}</span>
        {isActive && renderSortArrow(asc)}
      </button>
    );

    return (
      <div className="bookmark-table-container" style={{ padding: '10px 14px 16px 14px' }}>
        <div
          style={{
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-md)',
            background: 'var(--surface)',
            overflow: 'hidden',
          }}
        >
          {/* Mobile Sortable Header */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '8px 10px',
              background: 'var(--bg-secondary)',
              borderBottom: '1px solid var(--border)',
              flexWrap: 'wrap',
            }}
          >
            {onToggleSelectAll ? (
              <button
                type="button"
                role="checkbox"
                aria-checked={allSelected}
                aria-label="Select all rows"
                onClick={onToggleSelectAll}
                style={{
                  width: '16px',
                  height: '16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: '3px',
                  border: `1px solid ${allSelected ? 'var(--accent)' : 'var(--border-hover)'}`,
                  background: allSelected ? 'var(--accent)' : 'transparent',
                  color: allSelected ? 'var(--accent-contrast)' : 'transparent',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                <Check size={10} strokeWidth={3} />
              </button>
            ) : (
              <span
                style={{
                  fontSize: '10.5px',
                  fontWeight: 600,
                  textTransform: 'uppercase',
                  letterSpacing: '0.03em',
                  color: 'var(--text-muted)',
                }}
              >
                Sort
              </span>
            )}
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
              {mobileSortPill(
                'Title',
                sortBy === 'title_asc' || sortBy === 'title_desc',
                sortBy === 'title_asc',
                toggleTitleSort,
              )}
              {mobileSortPill(
                'Domain',
                sortBy === 'domain',
                true,
                () => onChangeSort('domain'),
              )}
              {mobileSortPill(
                isTrashView ? 'Deleted' : sortBy === 'updated' ? 'Updated' : 'Added',
                sortBy === 'newest' || sortBy === 'oldest' || sortBy === 'updated',
                sortBy === 'oldest',
                toggleDateSort,
              )}
            </div>
          </div>

          {/* Mobile Stacked Rows */}
          {bookmarks.map((bookmark, index) => {
            const isSelected = selectedIds.has(bookmark.id);
            const kind = getEffectiveBookmarkKind(bookmark);
            const isRichViewable = kind === 'note' || kind === 'image' || kind === 'pdf';
            const safeEmbedded = isSafeEmbeddedImageDataUri(bookmark.embeddedImage);
            const domain =
              kind === 'note'
                ? bookmark.textFormat === 'markdown'
                  ? 'Markdown note'
                  : 'Text note'
                : getDomain(bookmark.url) || (safeEmbedded ? 'E2EE Image' : '');
            const favicon =
              bookmark.isVault || kind === 'note' || !bookmark.url
                ? ''
                : sanitizeFaviconUrl(bookmark.faviconUrl, bookmark.url) ||
                  getFallbackFavicon(bookmark.url);
            const showFavicon = Boolean(
              favicon &&
                !failedFavicons.has(favicon) &&
                !failedViewFaviconUrls.has(favicon),
            );
            const badgeLabel =
              kind === 'note'
                ? bookmark.textFormat === 'markdown'
                  ? 'MD'
                  : 'NOTE'
                : kind === 'image'
                  ? 'IMG'
                  : kind === 'pdf'
                    ? 'PDF'
                    : null;
            const collection = bookmark.collectionId
              ? collectionMap.get(bookmark.collectionId)
              : undefined;
            const dateIso = isTrashView
              ? bookmark.deletedAt || bookmark.createdAt
              : sortBy === 'updated'
                ? bookmark.updatedAt || bookmark.createdAt
                : bookmark.createdAt;
            const isLast = index === bookmarks.length - 1;

            return (
              <div
                key={bookmark.id}
                data-bookmark-drag-item
                style={{
                  padding: '10px 10px 8px 10px',
                  borderBottom: isLast ? 'none' : '1px solid var(--border)',
                  background: isSelected ? 'var(--surface-active)' : 'transparent',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', minWidth: 0 }}>
                  <BookmarkDragHandle bookmark={bookmark} style={{ marginTop: '1px' }} />
                  {onToggleSelect && (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={`Select ${bookmark.title}`}
                      onClick={() => onToggleSelect(bookmark.id)}
                      style={{
                        width: '16px',
                        height: '16px',
                        marginTop: '2px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: '3px',
                        border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--border-hover)'}`,
                        background: isSelected ? 'var(--accent)' : 'transparent',
                        color: isSelected ? 'var(--accent-contrast)' : 'transparent',
                        cursor: 'pointer',
                        padding: 0,
                        flexShrink: 0,
                      }}
                    >
                      <Check size={10} strokeWidth={3} />
                    </button>
                  )}
                  <span
                    style={{
                      width: '15px',
                      height: '15px',
                      marginTop: '2px',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {showFavicon ? (
                      <img
                        src={favicon}
                        alt=""
                        width={15}
                        height={15}
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={() => {
                          failedViewFaviconUrls.add(favicon);
                          setFailedFavicons((prev) => new Set(prev).add(favicon));
                        }}
                        style={{ width: '15px', height: '15px', borderRadius: '3px', display: 'block' }}
                      />
                    ) : kind === 'note' ? (
                      <StickyNote size={12} style={{ color: 'var(--amber)' }} />
                    ) : kind === 'pdf' ? (
                      <FileText size={12} style={{ color: '#f87171' }} />
                    ) : kind === 'image' ? (
                      <ImageIcon size={12} style={{ color: 'var(--accent)' }} />
                    ) : (
                      <Globe size={12} style={{ color: 'var(--text-muted)' }} />
                    )}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px', minWidth: 0 }}>
                      {bookmark.isVault && (
                        <Lock size={11} style={{ color: 'var(--amber)', flexShrink: 0 }} />
                      )}
                      {bookmark.isPinned && (
                        <Pin
                          size={11}
                          fill="currentColor"
                          style={{ color: 'var(--accent)', flexShrink: 0 }}
                        />
                      )}
                      {isRichViewable ? (
                        <button
                          type="button"
                          onClick={() => openViewerModal(bookmark)}
                          style={{
                            fontSize: '13px',
                            fontWeight: 500,
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            textAlign: 'left',
                            cursor: 'pointer',
                            background: 'transparent',
                            border: 'none',
                            padding: 0,
                            fontFamily: 'inherit',
                          }}
                        >
                          {bookmark.title}
                        </button>
                      ) : (
                      <a
                        href={safeHttpUrl(bookmark.url) || '#'}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          fontSize: '13px',
                          fontWeight: 500,
                          color: 'var(--text-primary)',
                          textDecoration: 'none',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {bookmark.title}
                      </a>
                      )}
                      {badgeLabel && (
                        <span
                          style={{
                            fontSize: '9.5px',
                            fontFamily: 'var(--font-mono)',
                            fontWeight: 600,
                            padding: '1px 4px',
                            borderRadius: '4px',
                            border: '1px solid var(--border)',
                            background: 'var(--bg-secondary)',
                            color: kind === 'pdf' ? '#f87171' : kind === 'note' ? 'var(--amber)' : 'var(--accent-text)',
                            flexShrink: 0,
                          }}
                        >
                          {badgeLabel}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        flexWrap: 'wrap',
                        marginTop: '2px',
                        fontSize: '11px',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <span style={{ fontFamily: 'var(--font-mono)' }}>{domain}</span>
                      {collection && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <span>·</span>
                          <CollectionIcon
                            icon={collection.icon}
                            color={getCollectionColor(collection.name, collection.color)}
                            size={10}
                            dotSize={6}
                            fallback="dot"
                          />
                          <span>{collection.name}</span>
                        </span>
                      )}
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10.5px' }}>
                        · {formatShortDate(dateIso)}
                      </span>
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '6px',
                    paddingLeft: '24px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                    {bookmark.tags.slice(0, 3).map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => onSelectTag(tag)}
                        style={{
                          fontSize: '10px',
                          fontFamily: 'var(--font-mono)',
                          padding: '1px 5px',
                          borderRadius: '4px',
                          background: 'var(--bg-secondary)',
                          border: '1px solid var(--border)',
                          color: 'var(--text-muted)',
                          cursor: 'pointer',
                        }}
                      >
                        {tag}
                      </button>
                    ))}
                  </div>

                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '1px', marginLeft: 'auto' }}>
                    {isTrashView ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onRestore(bookmark.id)}
                          title="Restore"
                          aria-label={`Restore ${bookmark.title}`}
                          style={iconActionStyle}
                        >
                          <RotateCcw size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onPurge(bookmark.id)}
                          title="Delete forever"
                          aria-label={`Delete ${bookmark.title} forever`}
                          style={{ ...iconActionStyle, color: '#f87171' }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onToggleFavorite(bookmark.id)}
                          title={bookmark.isFavorite ? 'Unfavorite' : 'Favorite'}
                          aria-label={bookmark.isFavorite ? 'Unfavorite' : 'Favorite'}
                          style={{
                            ...iconActionStyle,
                            color: bookmark.isFavorite ? '#facc15' : 'var(--text-muted)',
                          }}
                        >
                          <Star size={13} fill={bookmark.isFavorite ? 'currentColor' : 'none'} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onTogglePin(bookmark.id)}
                          title={bookmark.isPinned ? 'Unpin' : 'Pin'}
                          aria-label={bookmark.isPinned ? 'Unpin' : 'Pin'}
                          style={{
                            ...iconActionStyle,
                            color: bookmark.isPinned ? 'var(--accent)' : 'var(--text-muted)',
                          }}
                        >
                          <Pin size={13} fill={bookmark.isPinned ? 'currentColor' : 'none'} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onEdit(bookmark)}
                          title="Edit"
                          aria-label={`Edit ${bookmark.title}`}
                          style={iconActionStyle}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleArchive(bookmark.id)}
                          title={bookmark.isArchived ? 'Unarchive' : 'Archive'}
                          aria-label={bookmark.isArchived ? 'Unarchive' : 'Archive'}
                          style={iconActionStyle}
                        >
                          <Archive size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(bookmark.id)}
                          title="Move to Trash"
                          aria-label={`Move ${bookmark.title} to Trash`}
                          style={iconActionStyle}
                        >
                          <Trash2 size={13} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="bookmark-table-container" style={{ padding: '12px 28px 16px 28px', overflowX: 'auto' }}>
      <table
        style={{
          width: '100%',
          minWidth: '720px',
          borderCollapse: 'separate',
          borderSpacing: 0,
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-md)',
          overflow: 'hidden',
        }}
      >
        <thead>
          <tr style={{ background: 'var(--bg-secondary)', textAlign: 'left' }}>
            {onToggleSelect && (
              <th style={{ width: '36px', padding: '9px 10px', borderBottom: '1px solid var(--border)' }}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={allSelected}
                  aria-label="Select all rows"
                  onClick={onToggleSelectAll}
                  style={{
                    width: '15px',
                    height: '15px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: '3px',
                    border: `1px solid ${allSelected ? 'var(--accent)' : 'var(--border-hover)'}`,
                    background: allSelected ? 'var(--accent)' : 'transparent',
                    color: allSelected ? 'var(--accent-contrast)' : 'transparent',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  <Check size={10} strokeWidth={3} />
                </button>
              </th>
            )}
            <th style={{ padding: '9px 10px', borderBottom: '1px solid var(--border)' }}>
              <button
                type="button"
                onClick={toggleTitleSort}
                style={{
                  ...headerBtnStyle,
                  color:
                    sortBy === 'title_asc' || sortBy === 'title_desc'
                      ? 'var(--text-primary)'
                      : 'var(--text-muted)',
                }}
              >
                <span>Title</span>
                {(sortBy === 'title_asc' || sortBy === 'title_desc') &&
                  renderSortArrow(sortBy === 'title_asc')}
              </button>
            </th>
            <th style={{ width: '160px', padding: '9px 10px', borderBottom: '1px solid var(--border)' }}>
              <button
                type="button"
                onClick={() => onChangeSort('domain')}
                style={{
                  ...headerBtnStyle,
                  color: sortBy === 'domain' ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                <span>Domain</span>
                {sortBy === 'domain' && renderSortArrow(true)}
              </button>
            </th>
            <th
              style={{
                width: '130px',
                padding: '9px 10px',
                borderBottom: '1px solid var(--border)',
                fontSize: '11px',
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
                color: 'var(--text-muted)',
              }}
            >
              Collection
            </th>
            <th
              style={{
                width: '150px',
                padding: '9px 10px',
                borderBottom: '1px solid var(--border)',
                fontSize: '11px',
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
                color: 'var(--text-muted)',
              }}
            >
              Tags
            </th>
            <th style={{ width: '118px', padding: '9px 10px', borderBottom: '1px solid var(--border)' }}>
              <button
                type="button"
                onClick={toggleDateSort}
                style={{
                  ...headerBtnStyle,
                  color:
                    sortBy === 'newest' || sortBy === 'oldest' || sortBy === 'updated'
                      ? 'var(--text-primary)'
                      : 'var(--text-muted)',
                }}
                title="Cycle sort: Newest → Oldest → Recently updated"
              >
                <span>
                  {isTrashView
                    ? 'Deleted'
                    : sortBy === 'updated'
                      ? 'Updated'
                      : 'Added'}
                </span>
                {(sortBy === 'newest' || sortBy === 'oldest' || sortBy === 'updated') &&
                  renderSortArrow(sortBy === 'oldest')}
              </button>
            </th>
            <th
              style={{
                width: isTrashView ? '76px' : '156px',
                padding: '9px 10px',
                borderBottom: '1px solid var(--border)',
                fontSize: '11px',
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
                color: 'var(--text-muted)',
                textAlign: 'right',
              }}
            >
              Actions
            </th>
          </tr>
        </thead>
        <tbody>
          {bookmarks.map((bookmark, index) => {
            const isSelected = selectedIds.has(bookmark.id);
            const kind = getEffectiveBookmarkKind(bookmark);
            const isRichViewable = kind === 'note' || kind === 'image' || kind === 'pdf';
            const safeEmbedded = isSafeEmbeddedImageDataUri(bookmark.embeddedImage);
            const domain =
              kind === 'note'
                ? bookmark.textFormat === 'markdown'
                  ? 'Markdown note'
                  : 'Text note'
                : getDomain(bookmark.url) || (safeEmbedded ? 'E2EE Image' : '');
            const favicon =
              bookmark.isVault || kind === 'note' || !bookmark.url
                ? ''
                : sanitizeFaviconUrl(bookmark.faviconUrl, bookmark.url) ||
                  getFallbackFavicon(bookmark.url);
            const showFavicon = Boolean(
              favicon &&
                !failedFavicons.has(favicon) &&
                !failedViewFaviconUrls.has(favicon),
            );
            const badgeLabel =
              kind === 'note'
                ? bookmark.textFormat === 'markdown'
                  ? 'MD'
                  : 'NOTE'
                : kind === 'image'
                  ? 'IMG'
                  : kind === 'pdf'
                    ? 'PDF'
                    : null;
            const openableUrl = safeHttpUrl(bookmark.url);
            const collection = bookmark.collectionId
              ? collectionMap.get(bookmark.collectionId)
              : undefined;
            const dateIso = isTrashView
              ? bookmark.deletedAt || bookmark.createdAt
              : sortBy === 'updated'
                ? bookmark.updatedAt || bookmark.createdAt
                : bookmark.createdAt;
            const rowBorder =
              index === bookmarks.length - 1 ? 'none' : '1px solid var(--border)';

            return (
              <tr
                key={bookmark.id}
                data-bookmark-drag-item
                style={{
                  background: isSelected ? 'var(--surface-active)' : 'transparent',
                }}
              >
                {onToggleSelect && (
                  <td style={{ padding: '8px 10px', borderBottom: rowBorder }}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={`Select ${bookmark.title}`}
                      onClick={() => onToggleSelect(bookmark.id)}
                      style={{
                        width: '15px',
                        height: '15px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: '3px',
                        border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--border-hover)'}`,
                        background: isSelected ? 'var(--accent)' : 'transparent',
                        color: isSelected ? 'var(--accent-contrast)' : 'transparent',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      <Check size={10} strokeWidth={3} />
                    </button>
                  </td>
                )}
                <td style={{ padding: '8px 10px', borderBottom: rowBorder, maxWidth: '340px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                    <BookmarkDragHandle bookmark={bookmark} />
                    <span
                      style={{
                        width: '15px',
                        height: '15px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {showFavicon ? (
                        <img
                          src={favicon}
                          alt=""
                          width={15}
                          height={15}
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onError={() => {
                            failedViewFaviconUrls.add(favicon);
                            setFailedFavicons((prev) => new Set(prev).add(favicon));
                          }}
                          style={{ width: '15px', height: '15px', borderRadius: '3px', display: 'block' }}
                        />
                      ) : kind === 'note' ? (
                        <StickyNote size={12} style={{ color: 'var(--amber)' }} />
                      ) : kind === 'pdf' ? (
                        <FileText size={12} style={{ color: '#f87171' }} />
                      ) : kind === 'image' ? (
                        <ImageIcon size={12} style={{ color: 'var(--accent)' }} />
                      ) : (
                        <Globe size={12} style={{ color: 'var(--text-muted)' }} />
                      )}
                    </span>
                    {bookmark.isVault && (
                      <Lock size={12} style={{ color: 'var(--amber)', flexShrink: 0 }} />
                    )}
                    {bookmark.isPinned && (
                      <Pin
                        size={11}
                        fill="currentColor"
                        style={{ color: 'var(--accent)', flexShrink: 0 }}
                      />
                    )}
                    {isRichViewable ? (
                      <button
                        type="button"
                        onClick={() => openViewerModal(bookmark)}
                        style={{
                          fontSize: '12.5px',
                          fontWeight: 500,
                          color: 'var(--text-primary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          textAlign: 'left',
                          cursor: 'pointer',
                          background: 'transparent',
                          border: 'none',
                          padding: 0,
                          fontFamily: 'inherit',
                        }}
                        title={bookmark.title}
                      >
                        {bookmark.title}
                      </button>
                    ) : (
                    <a
                      href={openableUrl || '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        fontSize: '12.5px',
                        fontWeight: 500,
                        color: 'var(--text-primary)',
                        textDecoration: 'none',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={bookmark.title}
                    >
                      {bookmark.title}
                    </a>
                    )}
                    {badgeLabel && (
                      <span
                        style={{
                          fontSize: '9.5px',
                          fontFamily: 'var(--font-mono)',
                          fontWeight: 600,
                          padding: '1px 4px',
                          borderRadius: '4px',
                          border: '1px solid var(--border)',
                          background: 'var(--bg-secondary)',
                          color: kind === 'pdf' ? '#f87171' : kind === 'note' ? 'var(--amber)' : 'var(--accent-text)',
                          flexShrink: 0,
                        }}
                      >
                        {badgeLabel}
                      </span>
                    )}
                  </div>
                </td>
                <td
                  style={{
                    padding: '8px 10px',
                    borderBottom: rowBorder,
                    fontSize: '11.5px',
                    fontFamily: 'var(--font-mono)',
                    color: 'var(--text-muted)',
                    maxWidth: '160px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {domain}
                </td>
                <td style={{ padding: '8px 10px', borderBottom: rowBorder, fontSize: '11.5px' }}>
                  {collection ? (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        color: 'var(--text-secondary)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <CollectionIcon
                        icon={collection.icon}
                        color={getCollectionColor(collection.name, collection.color)}
                        size={12}
                        dotSize={7}
                        fallback="dot"
                      />
                      <span>{collection.name}</span>
                    </span>
                  ) : (
                    <span style={{ color: 'var(--text-muted)' }}>—</span>
                  )}
                </td>
                <td style={{ padding: '8px 10px', borderBottom: rowBorder }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                    {bookmark.tags.slice(0, 2).map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => onSelectTag(tag)}
                        style={{
                          fontSize: '10px',
                          fontFamily: 'var(--font-mono)',
                          padding: '1px 5px',
                          borderRadius: '4px',
                          background: 'var(--bg-secondary)',
                          border: '1px solid var(--border)',
                          color: 'var(--text-muted)',
                          cursor: 'pointer',
                        }}
                      >
                        {tag}
                      </button>
                    ))}
                    {bookmark.tags.length > 2 && (
                      <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>
                        +{bookmark.tags.length - 2}
                      </span>
                    )}
                  </div>
                </td>
                <td
                  style={{
                    padding: '8px 10px',
                    borderBottom: rowBorder,
                    fontSize: '11px',
                    fontFamily: 'var(--font-mono)',
                    color: 'var(--text-muted)',
                    whiteSpace: 'nowrap',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {formatShortDate(dateIso)}
                </td>
                <td style={{ padding: '6px 10px', borderBottom: rowBorder, textAlign: 'right' }}>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '1px' }}>
                    {isTrashView ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onRestore(bookmark.id)}
                          title="Restore"
                          aria-label={`Restore ${bookmark.title}`}
                          style={iconActionStyle}
                        >
                          <RotateCcw size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onPurge(bookmark.id)}
                          title="Delete forever"
                          aria-label={`Delete ${bookmark.title} forever`}
                          style={{ ...iconActionStyle, color: '#f87171' }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </>
                    ) : (
                      <>
                        {openableUrl && (
                          <a
                            href={openableUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Open link"
                            aria-label={`Open ${bookmark.title}`}
                            style={iconActionStyle}
                          >
                            <ExternalLink size={12} />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => onToggleFavorite(bookmark.id)}
                          title={bookmark.isFavorite ? 'Unfavorite' : 'Favorite'}
                          aria-label={bookmark.isFavorite ? 'Unfavorite' : 'Favorite'}
                          style={{
                            ...iconActionStyle,
                            color: bookmark.isFavorite ? '#facc15' : 'var(--text-muted)',
                          }}
                        >
                          <Star size={12} fill={bookmark.isFavorite ? 'currentColor' : 'none'} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onTogglePin(bookmark.id)}
                          title={bookmark.isPinned ? 'Unpin' : 'Pin'}
                          aria-label={bookmark.isPinned ? 'Unpin' : 'Pin'}
                          style={{
                            ...iconActionStyle,
                            color: bookmark.isPinned ? 'var(--accent)' : 'var(--text-muted)',
                          }}
                        >
                          <Pin size={12} fill={bookmark.isPinned ? 'currentColor' : 'none'} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onEdit(bookmark)}
                          title="Edit"
                          aria-label={`Edit ${bookmark.title}`}
                          style={iconActionStyle}
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleArchive(bookmark.id)}
                          title={bookmark.isArchived ? 'Unarchive' : 'Archive'}
                          aria-label={bookmark.isArchived ? 'Unarchive' : 'Archive'}
                          style={iconActionStyle}
                        >
                          <Archive size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(bookmark.id)}
                          title="Move to Trash"
                          aria-label={`Move ${bookmark.title} to Trash`}
                          style={iconActionStyle}
                        >
                          <Trash2 size={12} />
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
});
