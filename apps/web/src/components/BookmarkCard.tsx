import React, { useState } from 'react';
import {
  ExternalLink,
  Star,
  Pin,
  Archive,
  Trash2,
  Copy,
  Check,
  Lock,
  Pencil,
  RotateCcw,
  Globe,
  FileText,
  Image as ImageIcon,
  Layers,
  StickyNote,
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
import { GifPreviewImage } from './GifPreviewImage.js';

import { useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { BookmarkDragHandle } from './DragHandle.js';
import { ARCHIVE_ENABLED } from '../config/features.js';

export interface BookmarkCardProps {
  bookmark: Bookmark;
  collections?: Collection[];
  onToggleFavorite?: (id: string) => void;
  onTogglePin?: (id: string) => void;
  onToggleArchive?: (id: string) => void;
  onDelete?: (id: string) => void;
  onSelectTag?: (tag: string) => void;
  onEdit?: (bookmark: Bookmark) => void;
  onRestore?: (id: string) => void;
  onPurge?: (id: string) => void;
  isCompact?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (id: string) => void;
}

const failedFaviconUrls = new Set<string>();
const failedPreviewUrls = new Set<string>();

const getFallbackFavicon = (urlStr: string): string => {
  try {
    if (isPrivateOrLocalHost(urlStr)) return '';
    return new URL('/favicon.ico', urlStr).toString();
  } catch {
    return '';
  }
};

const SelectionCheckbox: React.FC<{
  checked: boolean;
  onToggle: () => void;
  label: string;
}> = ({ checked, onToggle, label }) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={checked}
    aria-label={label}
    onClick={(e) => {
      e.stopPropagation();
      onToggle();
    }}
    style={{
      width: '16px',
      height: '16px',
      flexShrink: 0,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: '4px',
      border: `1px solid ${checked ? 'var(--accent)' : 'var(--border-hover)'}`,
      background: checked ? 'var(--accent)' : 'transparent',
      color: checked ? 'var(--accent-contrast)' : 'transparent',
      cursor: 'pointer',
      padding: 0,
    }}
  >
    <Check size={11} strokeWidth={3} />
  </button>
);

const BookmarkCardComponent: React.FC<BookmarkCardProps> = (props) => {
  const storeCollections = useLibraryStore((s) => s.collections);
  const storeToggleFavorite = useLibraryStore((s) => s.toggleFavorite);
  const storeTogglePin = useLibraryStore((s) => s.togglePin);
  const storeToggleArchive = useLibraryStore((s) => s.toggleArchive);
  const storeDelete = useLibraryStore((s) => s.deleteBookmark);
  const storeRestore = useLibraryStore((s) => s.restoreBookmark);
  const storePurge = useLibraryStore((s) => s.purgeBookmark);
  const storeSetSelectedTag = useLibraryStore((s) => s.setSelectedTag);
  const storeOpenAddBookmarkModal = useUIStore((s) => s.openAddBookmarkModal);
  const openViewerModal = useUIStore((s) => s.openViewerModal);
  const showPreviewImages = useUIStore((s) => s.showPreviewImages);

  const { bookmark, isCompact = false, isSelected = false, onToggleSelect } = props;
  const collections = props.collections || storeCollections;
  const onToggleFavorite = props.onToggleFavorite || storeToggleFavorite;
  const onTogglePin = props.onTogglePin || storeTogglePin;
  const onToggleArchive = props.onToggleArchive || storeToggleArchive;
  const onDelete = props.onDelete || storeDelete;
  const onRestore = props.onRestore || storeRestore;
  const onPurge = props.onPurge || storePurge;
  const onSelectTag = props.onSelectTag || storeSetSelectedTag;
  const onEdit = props.onEdit || storeOpenAddBookmarkModal;
  const isTrashed = Boolean(bookmark.deletedAt);

  const [copied, setCopied] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  const [failedFaviconUrl, setFailedFaviconUrl] = useState<string | null>(null);

  const collection = (collections || []).find((c) => c && c.id === bookmark.collectionId);

  const getHostname = (urlStr: string): string => {
    try {
      return new URL(urlStr).hostname.replace(/^www\./, '');
    } catch {
      return urlStr;
    }
  };

  const kind = getEffectiveBookmarkKind(bookmark);
  const isRichViewable = kind === 'note' || kind === 'image' || kind === 'pdf';
  const safeEmbeddedImage = isSafeEmbeddedImageDataUri(bookmark.embeddedImage);

  const handleCopy = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const copyValue = kind === 'note' ? bookmark.noteBody || bookmark.notes || '' : bookmark.url;
    if (!copyValue) return;
    navigator.clipboard.writeText(copyValue);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const domain = kind === 'note' ? (bookmark.textFormat === 'markdown' ? 'Markdown note' : 'Text note') : getHostname(bookmark.url) || (safeEmbeddedImage ? 'E2EE Image' : '');
  const isVaultItem = Boolean(bookmark.isVault);
  const safeHref = safeHttpUrl(bookmark.url) || '#';
  const storedFavicon = isVaultItem || kind === 'note' ? '' : sanitizeFaviconUrl(bookmark.faviconUrl, bookmark.url);
  const favicon = isVaultItem || kind === 'note' || !bookmark.url ? '' : storedFavicon || getFallbackFavicon(bookmark.url);
  const showFavicon = Boolean(
    favicon && failedFaviconUrl !== favicon && !failedFaviconUrls.has(favicon),
  );
  const handleFaviconError = () => {
    if (favicon) {
      failedFaviconUrls.add(favicon);
      setFailedFaviconUrl(favicon);
    }
  };
  const safePreviewImage = (() => {
    if (safeEmbeddedImage && (!isVaultItem || showPreviewImages)) return safeEmbeddedImage;
    if (!showPreviewImages || isVaultItem) return '';
    const rawCandidate = (bookmark.previewImageUrl || (kind === 'image' ? bookmark.url : '')).trim();
    const candidate = isGifUrl(rawCandidate, bookmark.mimeType)
      ? resolveGifDirectUrl(rawCandidate) || rawCandidate
      : rawCandidate;
    if (!candidate || failedPreviewUrl === candidate || failedPreviewUrls.has(candidate)) return '';
    try {
      const parsed = new URL(candidate);
      const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
      if (parsed.protocol !== 'https:' && (isHttpsPage || parsed.protocol !== 'http:')) {
        return '';
      }
      if (isPrivateOrLocalHost(candidate)) return '';
      const normalized = parsed.toString();
      if (failedPreviewUrl === normalized || failedPreviewUrls.has(normalized)) return '';
      return normalized;
    } catch {
      return '';
    }
  })();

  const isGifPreview = Boolean(
    safePreviewImage &&
      (isGifUrl(safePreviewImage, bookmark.mimeType) ||
        (kind === 'image' && isGifUrl(bookmark.url, bookmark.mimeType))),
  );

  const kindBadgeLabel =
    kind === 'note'
      ? bookmark.textFormat === 'markdown'
        ? 'MD'
        : 'NOTE'
      : kind === 'pdf'
        ? 'PDF'
        : kind === 'image'
          ? safeEmbeddedImage
            ? isGifPreview
              ? 'GIF · E2EE'
              : 'IMG · E2EE'
            : isGifPreview
              ? 'GIF'
              : 'IMAGE'
          : null;

  // Compact Row Layout
  if (isCompact) {
    return (
      <div
        data-bookmark-drag-item
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        style={{
          display: 'flex',
          flexDirection: 'column',
          padding: '8px 14px',
          opacity: isDragging ? 0.55 : 1,
          background: isSelected
            ? 'var(--surface-active)'
            : isHovered
              ? 'var(--surface-hover)'
              : 'var(--surface)',
          border: `1px solid ${
            isSelected
              ? 'var(--accent)'
              : isTrashed
                ? 'rgba(248, 113, 113, 0.25)'
                : bookmark.isPinned
                  ? 'rgba(56, 189, 248, 0.3)'
                  : isHovered
                    ? 'var(--border-hover)'
                    : 'var(--border)'
          }`,
          borderRadius: 'var(--radius-sm)',
          gap: '6px',
          transition: 'background-color 0.12s ease, border-color 0.12s ease',
        }}
      >
        <div className="bookmark-compact-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1, minWidth: 0 }}>
            <BookmarkDragHandle
              bookmark={bookmark}
              parentHovered={isHovered || isDragging}
              onDragStateChange={setIsDragging}
            />
            {onToggleSelect && (
              <SelectionCheckbox
                checked={isSelected}
                onToggle={() => onToggleSelect(bookmark.id)}
                label={`Select ${bookmark.title}`}
              />
            )}
            <span
              style={{
                width: '16px',
                height: '16px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {kind === 'note' ? (
                <StickyNote size={13} aria-hidden="true" style={{ color: 'var(--amber)' }} />
              ) : kind === 'pdf' ? (
                <FileText size={13} aria-hidden="true" style={{ color: '#f87171' }} />
              ) : kind === 'image' && !showFavicon ? (
                <ImageIcon size={13} aria-hidden="true" style={{ color: 'var(--accent)' }} />
              ) : showFavicon ? (
                <img
                  src={favicon}
                  alt=""
                  width={16}
                  height={16}
                  decoding="async"
                  referrerPolicy="no-referrer"
                  style={{ width: '16px', height: '16px', borderRadius: '3px', display: 'block' }}
                  onError={handleFaviconError}
                />
              ) : (
                <Globe size={13} aria-hidden="true" style={{ color: 'var(--text-muted)', opacity: 0.7 }} />
              )}
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
              {isTrashed && (
                <span
                  style={{
                    fontSize: '9px',
                    fontFamily: 'var(--font-mono)',
                    padding: '1px 5px',
                    borderRadius: '3px',
                    background: 'rgba(248, 113, 113, 0.14)',
                    color: '#f87171',
                    fontWeight: 600,
                    flexShrink: 0,
                  }}
                >
                  TRASH
                </span>
              )}
              {bookmark.isVault && <Lock size={12} style={{ color: 'var(--amber)', flexShrink: 0 }} />}
              {bookmark.isPinned && <Pin size={12} fill="var(--amber)" style={{ color: 'var(--amber)', flexShrink: 0 }} />}
              {kindBadgeLabel && (
                <span
                  style={{
                    fontSize: '9px',
                    fontFamily: 'var(--font-mono)',
                    padding: '1px 5px',
                    borderRadius: '3px',
                    background: kind === 'pdf' ? 'rgba(248, 113, 113, 0.14)' : kind === 'note' ? 'var(--amber-dim)' : 'var(--accent-dim)',
                    color: kind === 'pdf' ? '#f87171' : kind === 'note' ? 'var(--amber)' : 'var(--accent-text)',
                    fontWeight: 600,
                    flexShrink: 0,
                  }}
                >
                  {kindBadgeLabel}
                </span>
              )}
              {isRichViewable ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openViewerModal(bookmark);
                  }}
                  className="bookmark-compact-title"
                  style={{
                    fontSize: '13px',
                    fontWeight: 500,
                    color: 'var(--text-primary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    minWidth: 0,
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--accent)')}
                  onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
                >
                  {bookmark.title}
                </button>
              ) : (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                draggable={false}
                className="bookmark-compact-title"
                style={{
                  fontSize: '13px',
                  fontWeight: 500,
                  color: 'var(--text-primary)',
                  textDecoration: 'none',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  minWidth: 0,
                }}
                onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--accent)')}
                onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
              >
                {bookmark.title}
              </a>
              )}
              <span
                className="hide-on-mobile"
                style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', flexShrink: 0 }}
              >
                {domain}
              </span>
            </div>
          </div>

          {/* Tags & Actions */}
          <div className="bookmark-compact-meta">
            <div className="bookmark-compact-tags">
              <span
                className="show-on-mobile bookmark-compact-mobile-domain"
                style={{
                  fontSize: '10.5px',
                  color: 'var(--text-muted)',
                  fontFamily: 'var(--font-mono)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {domain}
              </span>
              {(bookmark.tags || []).slice(0, 2).map((tag) => (
                <button
                  key={tag}
                  onClick={() => onSelectTag(tag)}
                  style={{
                    fontSize: '10.5px',
                    fontFamily: 'var(--font-mono)',
                    padding: '2px 6px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--accent-dim)',
                    color: 'var(--accent-text)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {tag}
                </button>
              ))}
            </div>

            {/* Quick Actions (Hover) */}
            <div className="bookmark-card-actions" style={{ display: 'flex', alignItems: 'center', gap: '2px', opacity: isHovered ? 1 : 0.75, transition: 'opacity 0.15s ease', zIndex: 5, flexShrink: 0 }}>
            {isTrashed ? (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRestore(bookmark.id);
                  }}
                  title="Restore bookmark"
                  style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 6px', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '11px' }}
                >
                  <RotateCcw size={12} />
                  <span>Restore</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onPurge(bookmark.id);
                  }}
                  title="Delete forever"
                  style={{ padding: '4px', color: '#f87171', cursor: 'pointer' }}
                >
                  <Trash2 size={13} />
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCopy();
                  }}
                  title="Copy URL"
                  style={{ padding: '4px', color: copied ? 'var(--green)' : 'var(--text-muted)', cursor: 'pointer' }}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                </button>
                {onEdit && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onEdit(bookmark);
                    }}
                    title="Edit Bookmark"
                    style={{ padding: '4px', color: 'var(--text-muted)', cursor: 'pointer' }}
                    onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
                    onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
                  >
                    <Pencil size={13} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePin(bookmark.id);
                  }}
                  title={bookmark.isPinned ? 'Unpin' : 'Pin to top'}
                  style={{
                    padding: '4px',
                    color: bookmark.isPinned ? '#38bdf8' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  <Pin size={13} fill={bookmark.isPinned ? '#38bdf8' : 'none'} />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleFavorite(bookmark.id);
                  }}
                  title={bookmark.isFavorite ? 'Remove Favorite' : 'Add to Favorites'}
                  style={{
                    padding: '4px',
                    color: bookmark.isFavorite ? '#fbbf24' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  <Star size={13} fill={bookmark.isFavorite ? '#fbbf24' : 'none'} />
                </button>
                {ARCHIVE_ENABLED && Boolean(bookmark.url) && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      useUIStore.getState().openSnapshotViewerModal(bookmark);
                    }}
                    title={
                      bookmark.fullArchive
                        ? 'Open saved offline web snapshot'
                        : 'Save or upload full-page web snapshot'
                    }
                    aria-label={
                      bookmark.fullArchive
                        ? 'Open saved offline web snapshot'
                        : 'Save or upload full-page web snapshot'
                    }
                    style={{
                      padding: '4px',
                      color: bookmark.fullArchive ? 'var(--green)' : 'var(--text-muted)',
                      cursor: 'pointer',
                    }}
                  >
                    <Layers size={13} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleArchive(bookmark.id);
                  }}
                  title={bookmark.isArchived ? 'Unarchive (Move to Library)' : 'Archive'}
                  style={{
                    padding: '4px',
                    color: bookmark.isArchived ? '#c084fc' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  <Archive size={13} />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(bookmark.id);
                  }}
                  title="Move to Trash"
                  style={{ padding: '4px', color: 'var(--text-muted)', cursor: 'pointer' }}
                  onMouseEnter={(e) => (e.currentTarget.style.color = '#f87171')}
                  onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
                >
                  <Trash2 size={13} />
                </button>
              </>
            )}
          </div>
        </div>
      </div>

        {/* Notes in compact row */}
        {bookmark.notes && (
          <div
            style={{
              padding: '5px 10px',
              background: 'var(--surface-elevated)',
              borderRadius: 'var(--radius-sm)',
              fontSize: '11px',
              color: 'var(--text-secondary)',
              fontFamily: 'var(--font-mono)',
              whiteSpace: 'pre-wrap',
              lineHeight: 1.4,
              borderLeft: '2px solid var(--accent)',
              wordBreak: 'break-word',
              marginLeft: '26px',
            }}
          >
            {bookmark.notes}
          </div>
        )}
      </div>
    );
  }

  // Grid Card Layout
  return (
    <div
      data-bookmark-drag-item
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      style={{
        opacity: isDragging ? 0.55 : 1,
        background: isSelected ? 'var(--surface-active)' : 'var(--surface)',
        border: `1px solid ${
          isSelected
            ? 'var(--accent)'
            : isTrashed
              ? 'rgba(248, 113, 113, 0.25)'
              : bookmark.isPinned
                ? 'rgba(56, 189, 248, 0.3)'
                : isHovered
                  ? 'var(--border-hover)'
                  : 'var(--border)'
        }`,
        borderRadius: 'var(--radius-md)',
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '9px',
        position: 'relative',
        boxShadow: isHovered ? 'var(--shadow-md)' : 'var(--shadow-sm)',
        transition: 'background-color 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease',
      }}
    >
      {/* Header: domain, badge, action bar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
          <BookmarkDragHandle
              bookmark={bookmark}
              parentHovered={isHovered || isDragging}
              onDragStateChange={setIsDragging}
            />
          {onToggleSelect && (
            <SelectionCheckbox
              checked={isSelected}
              onToggle={() => onToggleSelect(bookmark.id)}
              label={`Select ${bookmark.title}`}
            />
          )}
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
                style={{ width: '15px', height: '15px', borderRadius: '3px', display: 'block' }}
                onError={handleFaviconError}
              />
            ) : (
              <Globe size={12} aria-hidden="true" style={{ color: 'var(--text-muted)', opacity: 0.7 }} />
            )}
          </span>
          <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '140px' }}>
            {domain}
          </span>
          {isTrashed && (
            <span
              style={{
                fontSize: '9px',
                fontFamily: 'var(--font-mono)',
                padding: '1px 5px',
                borderRadius: '3px',
                background: 'rgba(248, 113, 113, 0.14)',
                color: '#f87171',
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              TRASH
            </span>
          )}
          {bookmark.isPinned && (
            <span
              style={{
                fontSize: '9px',
                fontFamily: 'var(--font-mono)',
                padding: '1px 5px',
                borderRadius: '3px',
                background: 'rgba(56, 189, 248, 0.15)',
                color: '#38bdf8',
                fontWeight: 600,
              }}
            >
              PINNED
            </span>
          )}
          {bookmark.isVault && (
            <span
              style={{
                fontSize: '9px',
                fontFamily: 'var(--font-mono)',
                padding: '1px 5px',
                borderRadius: '3px',
                background: 'var(--amber-dim)',
                color: 'var(--amber)',
                fontWeight: 600,
              }}
            >
              VAULT
            </span>
          )}
          {kindBadgeLabel && (
            <span
              style={{
                fontSize: '9px',
                fontFamily: 'var(--font-mono)',
                padding: '1px 5px',
                borderRadius: '3px',
                background: kind === 'pdf' ? 'rgba(248, 113, 113, 0.14)' : kind === 'note' ? 'var(--amber-dim)' : 'var(--accent-dim)',
                color: kind === 'pdf' ? '#f87171' : kind === 'note' ? 'var(--amber)' : 'var(--accent-text)',
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              {kindBadgeLabel}
            </span>
          )}
        </div>

          {/* Action icons */}
        <div className="bookmark-card-actions" style={{ display: 'flex', alignItems: 'center', gap: '2px', opacity: isHovered ? 1 : 0.85, transition: 'opacity 0.15s ease', zIndex: 5, flexShrink: 0 }}>
          {isTrashed ? (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRestore(bookmark.id);
                }}
                title="Restore bookmark"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '3px 6px',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  fontSize: '11px',
                }}
              >
                <RotateCcw size={12} />
                <span>Restore</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onPurge(bookmark.id);
                }}
                title="Delete forever"
                style={{
                  padding: '3px',
                  borderRadius: 'var(--radius-sm)',
                  color: '#f87171',
                  cursor: 'pointer',
                }}
              >
                <Trash2 size={12} />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCopy(e);
                }}
                title="Copy URL"
                style={{
                  padding: '3px',
                  borderRadius: 'var(--radius-sm)',
                  color: copied ? 'var(--green)' : 'var(--text-muted)',
                  cursor: 'pointer',
                }}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
              </button>
              {onEdit && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit(bookmark);
                  }}
                  title="Edit Bookmark"
                  style={{
                    padding: '3px',
                    borderRadius: 'var(--radius-sm)',
                    color: 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
                  onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
                >
                  <Pencil size={12} />
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePin(bookmark.id);
                }}
                title={bookmark.isPinned ? 'Unpin' : 'Pin to top'}
                style={{
                  padding: '3px',
                  borderRadius: 'var(--radius-sm)',
                  color: bookmark.isPinned ? '#38bdf8' : 'var(--text-muted)',
                  cursor: 'pointer',
                }}
              >
                <Pin size={12} fill={bookmark.isPinned ? '#38bdf8' : 'none'} />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFavorite(bookmark.id);
                }}
                title={bookmark.isFavorite ? 'Remove Favorite' : 'Add to Favorites'}
                style={{
                  padding: '3px',
                  borderRadius: 'var(--radius-sm)',
                  color: bookmark.isFavorite ? '#fbbf24' : 'var(--text-muted)',
                  cursor: 'pointer',
                }}
              >
                <Star size={12} fill={bookmark.isFavorite ? '#fbbf24' : 'none'} />
              </button>
              {ARCHIVE_ENABLED && Boolean(bookmark.url) && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    useUIStore.getState().openSnapshotViewerModal(bookmark);
                  }}
                  title={
                    bookmark.fullArchive
                      ? 'Open saved offline web snapshot'
                      : 'Save or upload full-page web snapshot'
                  }
                  aria-label={
                    bookmark.fullArchive
                      ? 'Open saved offline web snapshot'
                      : 'Save or upload full-page web snapshot'
                  }
                  style={{
                    padding: '3px',
                    borderRadius: 'var(--radius-sm)',
                    color: bookmark.fullArchive ? 'var(--green)' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  <Layers size={12} />
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleArchive(bookmark.id);
                }}
                title={bookmark.isArchived ? 'Unarchive (Move to Library)' : 'Archive'}
                style={{
                  padding: '3px',
                  borderRadius: 'var(--radius-sm)',
                  color: bookmark.isArchived ? '#c084fc' : 'var(--text-muted)',
                  cursor: 'pointer',
                }}
              >
                <Archive size={12} />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(bookmark.id);
                }}
                title="Move to Trash"
                style={{
                  padding: '3px',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                }}
                onMouseEnter={(e) => (e.currentTarget.style.color = '#f87171')}
                onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
              >
                <Trash2 size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Title & External Link / Rich Viewer */}
      <div>
        {safePreviewImage && (
          isRichViewable ? (
            <button
              type="button"
              onClick={() => openViewerModal(bookmark)}
              style={{
                display: 'block',
                width: '100%',
                marginBottom: '10px',
                padding: 0,
                borderRadius: 'var(--radius-sm)',
                overflow: 'hidden',
                border: '1px solid var(--border)',
                cursor: 'pointer',
                background: 'var(--bg)',
              }}
            >
              {isGifPreview ? (
                <GifPreviewImage
                  src={safePreviewImage}
                  alt={bookmark.title}
                  onError={() => {
                    if (!safeEmbeddedImage) {
                      failedPreviewUrls.add(safePreviewImage);
                      setFailedPreviewUrl(safePreviewImage);
                    }
                  }}
                  style={{
                    width: '100%',
                    aspectRatio: kind === 'image' ? 'auto' : '16 / 9',
                    maxHeight: kind === 'image' ? '260px' : '160px',
                    objectFit: 'cover',
                    background: 'var(--bg)',
                  }}
                />
              ) : (
                <img
                  src={safePreviewImage}
                  alt={bookmark.title}
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  referrerPolicy="no-referrer"
                  onError={() => {
                    if (!safeEmbeddedImage) {
                      failedPreviewUrls.add(safePreviewImage);
                      setFailedPreviewUrl(safePreviewImage);
                    }
                  }}
                  style={{
                    display: 'block',
                    width: '100%',
                    aspectRatio: kind === 'image' ? 'auto' : '16 / 9',
                    maxHeight: kind === 'image' ? '260px' : '160px',
                    objectFit: 'cover',
                    background: 'var(--bg)',
                  }}
                />
              )}
            </button>
          ) : (
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              draggable={false}
              style={{ display: 'block', marginBottom: '10px', borderRadius: 'var(--radius-sm)', overflow: 'hidden', border: '1px solid var(--border)' }}
            >
              {isGifPreview ? (
                <GifPreviewImage
                  src={safePreviewImage}
                  alt={bookmark.title}
                  onError={() => {
                    failedPreviewUrls.add(safePreviewImage);
                    setFailedPreviewUrl(safePreviewImage);
                  }}
                  style={{
                    width: '100%',
                    aspectRatio: '16 / 9',
                    maxHeight: '160px',
                    objectFit: 'cover',
                    background: 'var(--bg)',
                  }}
                />
              ) : (
                <img
                  src={safePreviewImage}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  referrerPolicy="no-referrer"
                  onError={() => {
                    failedPreviewUrls.add(safePreviewImage);
                    setFailedPreviewUrl(safePreviewImage);
                  }}
                  style={{
                    display: 'block',
                    width: '100%',
                    aspectRatio: '16 / 9',
                    maxHeight: '160px',
                    objectFit: 'cover',
                    background: 'var(--bg)',
                  }}
                />
              )}
            </a>
          )
        )}
        {isRichViewable ? (
          <button
            type="button"
            onClick={() => openViewerModal(bookmark)}
            style={{
              fontSize: '14px',
              fontWeight: 600,
              color: 'var(--text-primary)',
              lineHeight: 1.35,
              display: 'inline-flex',
              alignItems: 'baseline',
              gap: '5px',
              textAlign: 'left',
              cursor: 'pointer',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--accent)')}
            onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
          >
            <span>{bookmark.title}</span>
          </button>
        ) : (
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            draggable={false}
            style={{
              fontSize: '14px',
              fontWeight: 600,
              color: 'var(--text-primary)',
              textDecoration: 'none',
              lineHeight: 1.35,
              display: 'inline-flex',
              alignItems: 'baseline',
              gap: '5px',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--accent)')}
            onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
          >
            <span>{bookmark.title}</span>
            <ExternalLink size={11} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          </a>
        )}

        {kind === 'note' && bookmark.noteBody?.trim() && (
          <div
            onClick={() => openViewerModal(bookmark)}
            style={{
              fontSize: '12px',
              color: 'var(--text-secondary)',
              lineHeight: 1.5,
              marginTop: '6px',
              display: '-webkit-box',
              WebkitLineClamp: 4,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              whiteSpace: 'pre-wrap',
              fontFamily: bookmark.textFormat === 'markdown' ? 'var(--font-mono)' : 'var(--font-sans)',
              cursor: 'pointer',
            }}
          >
            {bookmark.noteBody}
          </div>
        )}

        {bookmark.description && (
          <p
            style={{
              fontSize: '12px',
              color: 'var(--text-secondary)',
              lineHeight: 1.45,
              marginTop: '4px',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            {bookmark.description}
          </p>
        )}
      </div>

      {/* Always Visible Notes */}
      {bookmark.notes && (
        <div
          style={{
            marginTop: '2px',
            padding: '7px 10px',
            background: 'var(--surface-elevated)',
            borderRadius: 'var(--radius-sm)',
            fontSize: '11.5px',
            color: 'var(--text-secondary)',
            fontFamily: 'var(--font-mono)',
            whiteSpace: 'pre-wrap',
            lineHeight: 1.45,
            borderLeft: '2px solid var(--accent)',
            wordBreak: 'break-word',
          }}
        >
          {bookmark.notes}
        </div>
      )}

      {/* Bottom: Tags & Collection */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '6px',
          marginTop: 'auto',
          paddingTop: '2px',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
          {(bookmark.tags || []).map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => onSelectTag(tag)}
              style={{
                fontSize: '10.5px',
                fontFamily: 'var(--font-mono)',
                padding: '2px 6px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--accent-dim)',
                color: 'var(--accent-text)',
                fontWeight: 500,
              }}
            >
              {tag}
            </button>
          ))}
        </div>

        {collection && (
          <div
            style={{
              fontSize: '10.5px',
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              color: 'var(--text-muted)',
            }}
          >
            <CollectionIcon
              icon={collection.icon}
              color={getCollectionColor(collection.name, collection.color)}
              size={11}
              dotSize={6}
              fallback="dot"
            />
            <span>{collection.name}</span>
          </div>
        )}
      </div>
    </div>
  );
};

export const BookmarkCard = React.memo(BookmarkCardComponent);
