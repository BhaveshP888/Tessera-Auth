import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Highlighter,
  Lock,
  Pencil,
  Pin,
  Star,
  Trash2,
} from 'lucide-react';
import { getCollectionColor, getOriginFaviconUrl, sanitizeFaviconUrl } from '@tessera/core';
import type { Bookmark, Collection } from '@tessera/schemas';
import { CollectionIcon } from './CollectionIcon.js';

import { validateHttpUrl } from '../shared/url-match.js';

export interface BookmarkCardProps {
  bookmark: Bookmark;
  collection?: Collection | null;
  onOpen?: (url: string) => void;
  onOpenReader?: (id: string) => void;
  onCopy?: (url: string) => void;
  onToggleFavorite?: (id: string) => void;
  onTogglePin?: (id: string) => void;
  onToggleArchive?: (id: string) => void;
  onEdit?: (bookmark: Bookmark) => void;
  onDelete?: (id: string) => void;
  onSelectTag?: (tag: string) => void;
  searchSnippet?: string | null;
  searchMatchedIn?: readonly string[];
  isCompact?: boolean;
}

const MAX_FAILED_FAVICONS = 500;
const failedFaviconUrls = new Set<string>();

function rememberFailedFavicon(url: string): void {
  if (failedFaviconUrls.has(url)) return;
  if (failedFaviconUrls.size >= MAX_FAILED_FAVICONS) {
    const oldest = failedFaviconUrls.values().next().value;
    if (oldest) failedFaviconUrls.delete(oldest);
  }
  failedFaviconUrls.add(url);
}

function getHostnameFromValidUrl(validUrl: string | null): string {
  if (!validUrl) return 'Invalid URL';
  try {
    return new URL(validUrl).hostname.replace(/^www\./, '');
  } catch {
    return 'Invalid URL';
  }
}

const BookmarkCardComponent: React.FC<BookmarkCardProps> = ({
  bookmark,
  collection = null,
  onOpen,
  onOpenReader,
  onCopy,
  onToggleFavorite,
  onTogglePin,
  onToggleArchive,
  onEdit,
  onDelete,
  onSelectTag,
  searchSnippet = null,
  searchMatchedIn = [],
  isCompact = false,
}) => {
  const [copied, setCopied] = useState(false);
  const [failedFaviconUrl, setFailedFaviconUrl] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const safeUrl = validateHttpUrl(bookmark.url);
  const domain = getHostnameFromValidUrl(safeUrl);

  const rawFavicon = sanitizeFaviconUrl(bookmark.faviconUrl, bookmark.url);
  const explicitFavicon = rawFavicon ? validateHttpUrl(rawFavicon) : null;
  const originFavicon =
    !bookmark.isVault && safeUrl && domain !== 'Invalid URL'
      ? validateHttpUrl(getOriginFaviconUrl(safeUrl))
      : null;
  const safeFavicon = explicitFavicon ?? originFavicon;
  const faviconFailed =
    !safeFavicon || failedFaviconUrl === safeFavicon || failedFaviconUrls.has(safeFavicon);

  const hasReaderContent = Boolean(bookmark.readerContent);
  const highlightCount = bookmark.highlights?.length ?? 0;
  const hasArchiveSnapshot = Boolean(bookmark.archiveSnapshot);
  const linkHealth = bookmark.linkHealth;
  const isLinkBroken = linkHealth?.status === 'broken' || linkHealth?.status === 'unreachable';
  const hasContentIndicators =
    hasReaderContent || highlightCount > 0 || hasArchiveSnapshot || isLinkBroken;
  const matchedSavedPage = searchMatchedIn.some((field) =>
    [
      'readerTitle',
      'readerExcerpt',
      'readerText',
      'highlights',
      'archiveTitle',
      'archiveText',
    ].includes(field),
  );

  const handleOpenLink = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!safeUrl) {
      e.preventDefault();
      return;
    }
    if (onOpen) {
      e.preventDefault();
      onOpen(safeUrl);
      return;
    }
    if (typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function') {
      e.preventDefault();
      void chrome.tabs.create({ url: safeUrl });
    }
  };

  const handleCopyUrl = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!safeUrl) return;
    try {
      await navigator.clipboard.writeText(safeUrl);
      setCopied(true);
      onCopy?.(safeUrl);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    } catch {
      // Clipboard write unavailable in non-focused context
    }
  };

  return (
    <article
      className="tessera-card tessera-card-interactive animate-fade"
      style={{
        padding: isCompact ? '9px 11px' : '11px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: isCompact ? '6px' : '8px',
        borderColor: bookmark.isPinned ? 'var(--border-hover)' : undefined,
      }}
    >
      {/* Top Row: Domain, Badges & Action Buttons */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flex: 1 }}>
          {safeFavicon && !faviconFailed ? (
            <img
              src={safeFavicon}
              alt=""
              decoding="async"
              referrerPolicy="no-referrer"
              style={{ width: '14px', height: '14px', borderRadius: '3px', flexShrink: 0 }}
              onError={() => {
                rememberFailedFavicon(safeFavicon);
                setFailedFaviconUrl(safeFavicon);
              }}
            />
          ) : bookmark.isVault ? (
            <Lock size={13} style={{ color: 'var(--amber)', flexShrink: 0 }} />
          ) : (
            <Globe size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          )}

          <span
            style={{
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
              color: safeUrl ? 'var(--text-muted)' : 'var(--danger-text)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {domain}
          </span>

          {bookmark.isPinned && (
            <span className="tessera-badge" style={{ fontSize: '9px', padding: '1px 5px' }}>
              PINNED
            </span>
          )}

          {bookmark.isVault && (
            <span
              className="tessera-badge"
              style={{
                fontSize: '9px',
                padding: '1px 5px',
                background: 'var(--amber-dim)',
                color: 'var(--amber)',
              }}
            >
              <Lock size={9} />
              <span>VAULT</span>
            </span>
          )}
        </div>

        {/* Action Buttons */}
        <div className="bookmark-card-actions">
          <button
            type="button"
            disabled={!safeUrl}
            onClick={(e) => void handleCopyUrl(e)}
            aria-label={copied ? 'Copied URL' : 'Copy URL'}
            title={copied ? 'Copied' : 'Copy URL'}
            className="tessera-btn-icon"
            style={{ color: copied ? 'var(--success-text)' : undefined }}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>

          {onOpenReader && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenReader(bookmark.id);
              }}
              aria-label="Open reader mode, highlights, and archive"
              title="Reader mode, highlights & archive"
              className="tessera-btn-icon"
            >
              <BookOpen size={13} />
            </button>
          )}

          {onEdit && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEdit(bookmark);
              }}
              aria-label="Edit bookmark"
              title="Edit bookmark"
              className="tessera-btn-icon"
            >
              <Pencil size={13} />
            </button>
          )}

          {onTogglePin && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onTogglePin(bookmark.id);
              }}
              aria-label={bookmark.isPinned ? 'Unpin bookmark' : 'Pin bookmark'}
              aria-pressed={bookmark.isPinned}
              title={bookmark.isPinned ? 'Unpin' : 'Pin'}
              className="tessera-btn-icon"
              style={{ color: bookmark.isPinned ? 'var(--text-primary)' : undefined }}
            >
              <Pin size={13} fill={bookmark.isPinned ? 'currentColor' : 'none'} />
            </button>
          )}

          {onToggleFavorite && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleFavorite(bookmark.id);
              }}
              aria-label={bookmark.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
              aria-pressed={bookmark.isFavorite}
              title={bookmark.isFavorite ? 'Unfavorite' : 'Favorite'}
              className="tessera-btn-icon"
              style={{ color: bookmark.isFavorite ? 'var(--text-primary)' : undefined }}
            >
              <Star size={13} fill={bookmark.isFavorite ? 'currentColor' : 'none'} />
            </button>
          )}

          {onToggleArchive && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleArchive(bookmark.id);
              }}
              aria-label={bookmark.isArchived ? 'Unarchive bookmark' : 'Archive bookmark'}
              aria-pressed={bookmark.isArchived}
              title={bookmark.isArchived ? 'Unarchive' : 'Archive'}
              className="tessera-btn-icon"
              style={{ color: bookmark.isArchived ? 'var(--text-primary)' : undefined }}
            >
              <Archive size={13} />
            </button>
          )}

          {onDelete && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDelete(bookmark.id);
              }}
              aria-label="Delete bookmark"
              title="Delete bookmark"
              className="tessera-btn-icon"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Title & Description */}
      <div>
        {safeUrl ? (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleOpenLink}
            style={{
              fontSize: isCompact ? '13px' : '13.5px',
              fontWeight: 600,
              color: 'var(--text-primary)',
              textDecoration: 'none',
              lineHeight: 1.35,
              display: 'inline-flex',
              alignItems: 'baseline',
              gap: '5px',
              wordBreak: 'break-word',
            }}
          >
            <span>{bookmark.title}</span>
            <ExternalLink size={11} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
          </a>
        ) : (
          <span
            style={{
              fontSize: isCompact ? '13px' : '13.5px',
              fontWeight: 600,
              color: 'var(--text-muted)',
              lineHeight: 1.35,
              wordBreak: 'break-word',
            }}
          >
            {bookmark.title}
          </span>
        )}

        {!isCompact && bookmark.description && (
          <p
            style={{
              fontSize: '12px',
              color: 'var(--text-secondary)',
              lineHeight: 1.45,
              marginTop: '3px',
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

      {/* Reader / Archive / Link Health indicators and local content search snippet */}
      {(hasContentIndicators || searchSnippet) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
          {hasContentIndicators && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '5px' }}>
              {hasReaderContent && (
                <span
                  className="tessera-badge"
                  title={`Reader mode saved · ${bookmark.readerContent!.wordCount} words`}
                  style={{ fontSize: '9px', padding: '1px 5px' }}
                >
                  <BookOpen size={9} />
                  <span>Reader</span>
                </span>
              )}
              {hasArchiveSnapshot && (
                <span
                  className="tessera-badge"
                  title="Offline archive snapshot saved"
                  style={{ fontSize: '9px', padding: '1px 5px' }}
                >
                  <Archive size={9} />
                  <span>Offline</span>
                </span>
              )}
              {highlightCount > 0 && (
                <span
                  className="tessera-badge"
                  title={`${highlightCount} highlight${highlightCount === 1 ? '' : 's'}`}
                  style={{ fontSize: '9px', padding: '1px 5px' }}
                >
                  <Highlighter size={9} />
                  <span>{highlightCount}</span>
                </span>
              )}
              {isLinkBroken && linkHealth && (
                <span
                  className="tessera-badge"
                  title={`Link ${linkHealth.status}${linkHealth.statusCode !== undefined ? ` (${linkHealth.statusCode})` : ''}`}
                  style={{
                    fontSize: '9px',
                    padding: '1px 5px',
                    background: 'var(--danger-bg)',
                    borderColor: 'var(--danger-border)',
                    color: 'var(--danger-text)',
                  }}
                >
                  <AlertTriangle size={9} />
                  <span>{linkHealth.status === 'broken' ? 'Broken link' : 'Unreachable'}</span>
                </span>
              )}
            </div>
          )}
          {searchSnippet && (
            <div
              style={{
                padding: '5px 8px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface-elevated)',
                borderLeft: '2px solid var(--accent)',
              }}
            >
              <div style={{ fontSize: '9.5px', color: 'var(--text-muted)', marginBottom: '2px' }}>
                {matchedSavedPage ? 'Match in saved page content' : 'Search match'}
              </div>
              <p style={{ fontSize: '11px', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                {searchSnippet}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Private Notes */}
      {bookmark.notes && (
        <div
          style={{
            padding: '6px 9px',
            background: 'var(--surface-elevated)',
            borderRadius: 'var(--radius-sm)',
            fontSize: '11.5px',
            color: 'var(--text-secondary)',
            fontFamily: 'var(--font-mono)',
            whiteSpace: 'pre-wrap',
            lineHeight: 1.4,
            borderLeft: '2px solid var(--accent)',
            wordBreak: 'break-word',
          }}
        >
          {bookmark.notes}
        </div>
      )}

      {/* Footer: Tags & Collection Pill */}
      {(bookmark.tags.length > 0 || collection) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '6px',
            paddingTop: '2px',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
            {bookmark.tags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => onSelectTag?.(tag)}
                className="tessera-tag-pill"
              >
                #{tag}
              </button>
            ))}
          </div>

          {collection && (
            <span
              className="tessera-badge"
              style={{
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border)',
                color: 'var(--text-secondary)',
                fontFamily: 'var(--font-sans)',
                fontWeight: 500,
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
            </span>
          )}
        </div>
      )}
    </article>
  );
};

export const BookmarkCard = React.memo(BookmarkCardComponent);
