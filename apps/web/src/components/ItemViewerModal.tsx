import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Pencil,
  StickyNote,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  getEffectiveBookmarkKind,
  isGifUrl,
  isSafeEmbeddedImageDataUri,
  parseSafeMarkdown,
  resolveGifDirectUrl,
  resolvePdfViewerTarget,
  safeHttpUrl,
  type SafeBlockNode,
  type SafeInlineNode,
} from '@tessera/core';
import { useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';

const renderInline = (nodes: SafeInlineNode[], keyPrefix: string): React.ReactNode[] =>
  nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      case 'bold':
        return (
          <strong key={key} style={{ fontWeight: 650, color: 'var(--text-primary)' }}>
            {renderInline(node.children, key)}
          </strong>
        );
      case 'italic':
        return <em key={key}>{renderInline(node.children, key)}</em>;
      case 'code':
        return (
          <code
            key={key}
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: '0.88em',
              padding: '1px 5px',
              borderRadius: '4px',
              background: 'var(--surface-active)',
              color: 'var(--text-primary)',
            }}
          >
            {node.code}
          </code>
        );
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer nofollow ugc"
            referrerPolicy="no-referrer"
            style={{
              color: 'var(--accent-text)',
              textDecoration: 'underline',
              textUnderlineOffset: '2px',
            }}
          >
            {node.label}
          </a>
        );
    }
  });

export const SafeMarkdownView: React.FC<{ source: string }> = ({ source }) => {
  const blocks = useMemo<SafeBlockNode[]>(() => parseSafeMarkdown(source), [source]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', color: 'var(--text-primary)', lineHeight: 1.65 }}>
      {blocks.map((block, idx) => {
        const key = `md-${idx}`;
        switch (block.type) {
          case 'heading': {
            const size = block.level === 1 ? '22px' : block.level === 2 ? '18px' : '15.5px';
            return (
              <div
                key={key}
                style={{
                  fontSize: size,
                  fontWeight: 700,
                  letterSpacing: '-0.015em',
                  marginTop: idx === 0 ? 0 : '6px',
                  lineHeight: 1.3,
                }}
              >
                {renderInline(block.children, key)}
              </div>
            );
          }
          case 'paragraph':
            return (
              <p key={key} style={{ margin: 0, fontSize: '14px', color: 'var(--text-secondary)' }}>
                {renderInline(block.children, key)}
              </p>
            );
          case 'blockquote':
            return (
              <blockquote
                key={key}
                style={{
                  margin: 0,
                  padding: '8px 14px',
                  borderLeft: '3px solid var(--accent)',
                  background: 'var(--surface)',
                  borderRadius: '0 var(--radius-sm) var(--radius-sm) 0',
                  fontSize: '13.5px',
                  color: 'var(--text-secondary)',
                }}
              >
                {renderInline(block.children, key)}
              </blockquote>
            );
          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul';
            return (
              <ListTag
                key={key}
                style={{
                  margin: 0,
                  paddingLeft: '22px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '5px',
                  fontSize: '14px',
                  color: 'var(--text-secondary)',
                }}
              >
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-${itemIdx}`}>{renderInline(item, `${key}-${itemIdx}`)}</li>
                ))}
              </ListTag>
            );
          }
          case 'codeblock':
            return (
              <pre
                key={key}
                style={{
                  margin: 0,
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  overflowX: 'auto',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '12.5px',
                  lineHeight: 1.55,
                  color: 'var(--text-primary)',
                }}
              >
                <code>{block.code}</code>
              </pre>
            );
          case 'hr':
            return <hr key={key} style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '6px 0' }} />;
        }
      })}
    </div>
  );
};

export const ItemViewerModal: React.FC = () => {
  const isOpen = useUIStore((s) => s.activeModal === 'viewer');
  const viewingBookmark = useUIStore((s) => s.viewingBookmark);
  const closeModal = useUIStore((s) => s.closeModal);
  const openAddBookmarkModal = useUIStore((s) => s.openAddBookmarkModal);
  const isVaultUnlocked = useLibraryStore((s) => s.isVaultUnlocked);
  const allBookmarks = useLibraryStore((s) => s.bookmarks);

  // Keep viewer synced with live edits / lock transitions
  const bookmark = useMemo(() => {
    if (!viewingBookmark) return null;
    return allBookmarks.find((b) => b.id === viewingBookmark.id) ?? viewingBookmark;
  }, [allBookmarks, viewingBookmark]);

  const kind = bookmark ? getEffectiveBookmarkKind(bookmark) : 'link';
  const [noteViewMode, setNoteViewMode] = useState<'rendered' | 'raw'>('rendered');
  const [isZoomed, setIsZoomed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen || !bookmark) return;
    setNoteViewMode(bookmark.textFormat === 'plain' ? 'raw' : 'rendered');
    setIsZoomed(false);
    setCopied(false);
  }, [isOpen, bookmark?.id, bookmark?.textFormat]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeModal]);

  if (!isOpen || !bookmark) return null;
  if (bookmark.isVault && !isVaultUnlocked) {
    closeModal();
    return null;
  }

  const safeEmbedded = isSafeEmbeddedImageDataUri(bookmark.embeddedImage);
  const safeUrl = safeHttpUrl(bookmark.url);
  const rawImageCandidate = safeHttpUrl(bookmark.previewImageUrl) || safeUrl;
  const resolvedGifSrc =
    rawImageCandidate && isGifUrl(rawImageCandidate, bookmark.mimeType)
      ? resolveGifDirectUrl(rawImageCandidate)
      : '';
  const imageSrc = safeEmbedded || (kind === 'image' ? resolvedGifSrc || rawImageCandidate : '');
  const isGifItem = isGifUrl(imageSrc, bookmark.mimeType) || isGifUrl(safeUrl, bookmark.mimeType);
  const pdfTarget = kind === 'pdf' && safeUrl ? resolvePdfViewerTarget(safeUrl) : null;
  const noteText = bookmark.noteBody ?? bookmark.notes ?? '';
  const wordCount = noteText.trim() ? noteText.trim().split(/\s+/).length : 0;

  const handleCopy = () => {
    const content =
      kind === 'note'
        ? noteText
        : safeUrl || (safeEmbedded ? '[Encrypted image stored in Tessera]' : '');
    if (!content) return;
    void navigator.clipboard?.writeText(content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const handleDownload = () => {
    if (kind === 'image' && imageSrc) {
      const link = document.createElement('a');
      link.href = imageSrc;
      const ext = isGifItem ? 'gif' : bookmark.mimeType?.split('/')[1] || 'webp';
      link.download = `${bookmark.title.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase() || 'image'}.${ext}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.click();
      return;
    }
    if (kind === 'pdf' && pdfTarget?.downloadUrl) {
      window.open(pdfTarget.downloadUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const icon =
    kind === 'image' ? (
      <ImageIcon size={16} style={{ color: 'var(--accent)' }} />
    ) : kind === 'pdf' ? (
      <FileText size={16} style={{ color: '#f87171' }} />
    ) : (
      <StickyNote size={16} style={{ color: 'var(--amber)' }} />
    );

  const actionBtnStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: '5px 10px',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--surface)',
    border: '1px solid var(--border)',
    color: 'var(--text-secondary)',
    fontSize: '12px',
    fontWeight: 500,
    cursor: 'pointer',
    textDecoration: 'none',
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="item-viewer-title"
      onClick={closeModal}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 70,
        backgroundColor: 'rgba(5, 7, 12, 0.84)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '18px',
      }}
    >
      <div
        className="animate-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: kind === 'pdf' || kind === 'image' ? '1040px' : '760px',
          height: kind === 'pdf' ? 'min(88vh, 880px)' : 'auto',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--surface-elevated)',
          border: '1px solid var(--border-hover)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            padding: '14px 18px',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0, flex: 1 }}>
            {icon}
            <div style={{ minWidth: 0 }}>
              <h2
                id="item-viewer-title"
                style={{
                  margin: 0,
                  fontSize: '14.5px',
                  fontWeight: 650,
                  color: 'var(--text-primary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {bookmark.title}
              </h2>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                {kind === 'note' &&
                  `${bookmark.textFormat === 'markdown' ? 'Markdown' : 'Plain text'} · ${wordCount} words · ${noteText.length} chars`}
                {kind === 'image' &&
                  (safeEmbedded
                    ? `E2EE embedded ${isGifItem ? 'GIF' : 'image'} · ${bookmark.mimeType || (isGifItem ? 'image/gif' : 'image/webp')}`
                    : isGifItem
                      ? `GIF · ${safeUrl}`
                      : safeUrl)}
                {kind === 'pdf' && (pdfTarget?.label || 'PDF')}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {kind === 'note' && (
              <div
                role="group"
                aria-label="Note view mode"
                style={{
                  display: 'inline-flex',
                  padding: '2px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                }}
              >
                {(['rendered', 'raw'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={noteViewMode === mode}
                    onClick={() => setNoteViewMode(mode)}
                    style={{
                      padding: '4px 9px',
                      borderRadius: '4px',
                      fontSize: '11.5px',
                      fontWeight: 500,
                      background: noteViewMode === mode ? 'var(--surface-active)' : 'transparent',
                      color: noteViewMode === mode ? 'var(--text-primary)' : 'var(--text-muted)',
                      cursor: 'pointer',
                    }}
                  >
                    {mode === 'rendered' ? 'Markdown' : 'Plain Text'}
                  </button>
                ))}
              </div>
            )}

            {kind === 'image' && (
              <button
                type="button"
                onClick={() => setIsZoomed((z) => !z)}
                style={actionBtnStyle}
                title={isZoomed ? 'Fit image to screen' : 'Zoom to full size'}
              >
                {isZoomed ? <ZoomOut size={13} /> : <ZoomIn size={13} />}
                <span>{isZoomed ? 'Fit' : 'Zoom'}</span>
              </button>
            )}

            {(kind === 'note' || safeUrl) && (
              <button type="button" onClick={handleCopy} style={actionBtnStyle}>
                {copied ? <Check size={13} style={{ color: 'var(--green)' }} /> : <Copy size={13} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            )}

            {((kind === 'image' && imageSrc) || (kind === 'pdf' && pdfTarget?.downloadUrl)) && (
              <button type="button" onClick={handleDownload} style={actionBtnStyle}>
                <Download size={13} />
                <span>Download</span>
              </button>
            )}

            {safeUrl && (
              <a
                href={pdfTarget?.openUrl || safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                style={actionBtnStyle}
              >
                <ExternalLink size={13} />
                <span>Open</span>
              </a>
            )}

            <button
              type="button"
              onClick={() => openAddBookmarkModal(bookmark)}
              style={actionBtnStyle}
            >
              <Pencil size={13} />
              <span>Edit</span>
            </button>

            <button
              type="button"
              onClick={closeModal}
              aria-label="Close viewer"
              style={{ color: 'var(--text-muted)', padding: '5px', cursor: 'pointer' }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Body */}
        {kind === 'note' && (
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '22px 24px' }}>
            {!noteText.trim() ? (
              <p style={{ color: 'var(--text-muted)', fontSize: '13px', margin: 0 }}>
                This note is empty. Click Edit to add plain text or Markdown.
              </p>
            ) : noteViewMode === 'rendered' ? (
              <SafeMarkdownView source={noteText} />
            ) : (
              <pre
                style={{
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily:
                    bookmark.textFormat === 'markdown' ? 'var(--font-mono)' : 'var(--font-sans)',
                  fontSize: bookmark.textFormat === 'markdown' ? '13px' : '14px',
                  lineHeight: 1.65,
                  color: 'var(--text-primary)',
                }}
              >
                {noteText}
              </pre>
            )}
          </div>
        )}

        {kind === 'image' && (
          <div
            style={{
              flex: 1,
              minHeight: '260px',
              overflow: 'auto',
              display: 'flex',
              alignItems: isZoomed ? 'flex-start' : 'center',
              justifyContent: isZoomed ? 'flex-start' : 'center',
              background: 'var(--bg)',
              padding: '16px',
            }}
          >
            {imageSrc ? (
              <img
                src={imageSrc}
                alt={bookmark.title}
                referrerPolicy="no-referrer"
                onClick={() => setIsZoomed((z) => !z)}
                style={{
                  maxWidth: isZoomed ? 'none' : '100%',
                  maxHeight: isZoomed ? 'none' : '72vh',
                  objectFit: 'contain',
                  borderRadius: 'var(--radius-sm)',
                  cursor: isZoomed ? 'zoom-out' : 'zoom-in',
                }}
              />
            ) : (
              <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
                Image preview could not be loaded.
              </p>
            )}
          </div>
        )}

        {kind === 'pdf' && pdfTarget && (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg)' }}>
            <div
              style={{
                padding: '7px 16px',
                fontSize: '11.5px',
                color: 'var(--text-muted)',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                flexShrink: 0,
              }}
            >
              <span>
                Loaded directly in your browser (never proxied). If the host blocks inline framing, use Open.
              </span>
              <a
                href={pdfTarget.openUrl}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                style={{ color: 'var(--accent-text)', fontWeight: 600, whiteSpace: 'nowrap' }}
              >
                Open PDF ↗
              </a>
            </div>
            <iframe
              title={bookmark.title}
              src={pdfTarget.embedUrl}
              referrerPolicy="no-referrer"
              sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups"
              style={{ flex: 1, width: '100%', border: 'none', background: '#111827' }}
            />
          </div>
        )}
      </div>
    </div>
  );
};
