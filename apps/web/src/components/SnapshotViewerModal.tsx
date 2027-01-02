import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Download,
  ExternalLink,
  Layers,
  Loader2,
  CloudUpload,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  base64ToUint8Array,
  deriveArchiveJobKeypair,
  formatArchiveBytes,
  getEffectiveBookmarkKind,
  safeHttpUrl,
} from '@tessera/core';
import { createArchiveJobApi } from '../archive/jobs-api.js';
import { confirmAction } from './ConfirmDialog.js';
import { useAuthStore } from '../store/useAuthStore.js';
import { getEngine, useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';

export const SnapshotViewerModal: React.FC = () => {
  const isOpen = useUIStore((s) => s.activeModal === 'snapshot-viewer');
  const viewingBookmark = useUIStore((s) => s.viewingBookmark);
  const closeModal = useUIStore((s) => s.closeModal);

  const bookmarks = useLibraryStore((s) => s.bookmarks);
  const isVaultUnlocked = useLibraryStore((s) => s.isVaultUnlocked);
  const masterKeyBase64 = useLibraryStore((s) => s.masterKeyBase64);
  const syncServerUrl = useLibraryStore((s) => s.syncServerUrl);
  const saveFullArchiveHtml = useLibraryStore((s) => s.saveFullArchiveHtml);
  const loadFullArchiveHtml = useLibraryStore((s) => s.loadFullArchiveHtml);
  const deleteFullArchive = useLibraryStore((s) => s.deleteFullArchive);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  // Always read the live bookmark record so newly saved/deleted metadata reflects immediately.
  const bookmark = useMemo(
    () =>
      viewingBookmark
        ? bookmarks.find((b) => b.id === viewingBookmark.id) ?? viewingBookmark
        : null,
    [bookmarks, viewingBookmark],
  );

  const [viewMode, setViewMode] = useState<'snapshot' | 'text'>('snapshot');
  const [snapshotHtml, setSnapshotHtml] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const [queueMessage, setQueueMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const meta = bookmark?.fullArchive;
  const textParagraphs = useMemo(() => {
    if (!bookmark) return [];
    if (bookmark.readerContent?.paragraphs?.length) return bookmark.readerContent.paragraphs;
    if (bookmark.archiveSnapshot?.paragraphs?.length) return bookmark.archiveSnapshot.paragraphs;
    if (bookmark.readerContent?.text) return [bookmark.readerContent.text];
    if (bookmark.archiveSnapshot?.text) return [bookmark.archiveSnapshot.text];
    return [];
  }, [bookmark]);
  const hasTextFallback = textParagraphs.length > 0;

  useEffect(() => {
    if (!isOpen || !bookmark) {
      setSnapshotHtml(null);
      setError(null);
      setLoading(false);
      setViewMode('snapshot');
      return;
    }
    if (bookmark.isVault && !isVaultUnlocked) {
      setSnapshotHtml(null);
      setError('Unlock Private Vault to view or save this archive.');
      setLoading(false);
      return;
    }
    if (!meta) {
      setSnapshotHtml(null);
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      const res = await loadFullArchiveHtml(bookmark.id);
      if (cancelled) return;
      if (res.success && res.html) {
        setSnapshotHtml(res.html);
        setViewMode('snapshot');
      } else {
        setSnapshotHtml(null);
        setError(res.error ?? 'Failed to load archived snapshot.');
      }
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, bookmark?.id, bookmark?.isVault, isVaultUnlocked, meta?.sha256, loadFullArchiveHtml]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeModal]);

  if (!isOpen || !bookmark) return null;

  const safeUrl = bookmark.url ? safeHttpUrl(bookmark.url) : null;
  const isLinkBookmark = getEffectiveBookmarkKind(bookmark) === 'link' || Boolean(safeUrl);

  const handleImportFile = async (file: File) => {
    if (!file || uploading) return;
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.html') && !lowerName.endsWith('.htm') && !file.type.includes('html')) {
      setError('Please choose an .html or .htm snapshot file (e.g., from SingleFile or Save As).');
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      setError('File exceeds the 12 MB uncompressed HTML snapshot limit.');
      return;
    }

    setUploading(true);
    setError(null);
    try {
      const rawHtml = await file.text();
      const res = await saveFullArchiveHtml(bookmark.id, rawHtml, {
        source: 'upload',
        finalUrl: safeUrl ?? '',
        title: bookmark.title,
      });
      if (!res.success) {
        setError(res.error ?? 'Failed to save archive snapshot.');
      }
    } catch {
      setError('Could not read the selected HTML file.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDownloadHtml = () => {
    if (!snapshotHtml) return;
    const slug = bookmark.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'snapshot';
    const blob = new Blob([snapshotHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleQueueCloudArchive = async () => {
    if (!safeUrl || bookmark.isVault || queueing) return;
    if (!isAuthenticated) {
      setError('Sign in to queue a cloud archive.');
      return;
    }
    const token = getEngine().getAuthToken();
    if (!token || !syncServerUrl || !masterKeyBase64) {
      setError('Cloud session or encryption key unavailable.');
      return;
    }

    setQueueing(true);
    setError(null);
    setQueueMessage(null);
    try {
      const jobId = `arch-${crypto.randomUUID().replace(/-/g, '')}`;
      const masterKey = base64ToUint8Array(masterKeyBase64);
      const keypair = deriveArchiveJobKeypair(masterKey, bookmark.id, jobId);
      try {
        const res = await createArchiveJobApi(syncServerUrl, token, {
          jobId,
          bookmarkId: bookmark.id,
          url: safeUrl,
          recipientPublicKeyHex: keypair.publicKeyHex,
        });
        if (!res.success) {
          setError(
            res.statusCode === 404
              ? 'Cloud archive queue is not enabled on the server yet (waiting for R2 + worker).'
              : res.error ?? 'Failed to queue cloud archive.',
          );
          return;
        }
        setQueueMessage('Queued for cloud archiving — output will be sealed to your encryption key.');
      } finally {
        keypair.privateKey.fill(0);
      }
    } finally {
      setQueueing(false);
    }
  };

  const handleDeleteArchive = async () => {
    const ok = await confirmAction({
      title: 'Delete Full-Page Snapshot',
      message: 'Remove the saved offline HTML snapshot for this bookmark? The bookmark itself stays intact.',
      confirmLabel: 'Delete Snapshot',
      destructive: true,
    });
    if (!ok) return;
    await deleteFullArchive(bookmark.id);
    setSnapshotHtml(null);
    setError(null);
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 70,
        backgroundColor: 'rgba(5, 9, 18, 0.8)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
      onClick={closeModal}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Web Snapshot: ${bookmark.title}`}
        className="animate-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '1120px',
          height: 'min(90vh, 920px)',
          background: 'var(--surface-elevated)',
          border: '1px solid var(--border-hover)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Hidden file input for upload/replace */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".html,.htm,text/html"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleImportFile(file);
          }}
        />

        {/* Header Toolbar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            padding: '12px 16px',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
            <Layers size={16} style={{ color: meta ? 'var(--green)' : 'var(--accent)', flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: '13.5px',
                  fontWeight: 600,
                  color: 'var(--text-primary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {bookmark.title}
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {meta ? (
                  <>
                    <span>Saved {new Date(meta.archivedAt).toLocaleDateString()}</span>
                    <span>&middot;</span>
                    <span>
                      {formatArchiveBytes(meta.byteLength)} &middot;{' '}
                      {meta.storage === 'r2' ? 'Cloud (R2)' : 'Local'}
                    </span>
                    {meta.truncatedAssets ? (
                      <>
                        <span>&middot;</span>
                        <span style={{ color: 'var(--amber)' }}>
                          {meta.truncatedAssets} large asset(s) skipped
                        </span>
                      </>
                    ) : null}
                  </>
                ) : (
                  <span>No offline snapshot saved yet</span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {meta && hasTextFallback && (
              <div
                style={{
                  display: 'inline-flex',
                  padding: '2px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setViewMode('snapshot')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '4px 8px',
                    borderRadius: 'calc(var(--radius-sm) - 2px)',
                    background: viewMode === 'snapshot' ? 'var(--surface-active)' : 'transparent',
                    color: viewMode === 'snapshot' ? 'var(--text-primary)' : 'var(--text-muted)',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Layers size={12} />
                  <span>Snapshot</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('text')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '4px 8px',
                    borderRadius: 'calc(var(--radius-sm) - 2px)',
                    background: viewMode === 'text' ? 'var(--surface-active)' : 'transparent',
                    color: viewMode === 'text' ? 'var(--text-primary)' : 'var(--text-muted)',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <BookOpen size={12} />
                  <span>Text</span>
                </button>
              </div>
            )}

            {!(bookmark.isVault && !isVaultUnlocked) && (
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                title="Upload or replace with an .html / SingleFile snapshot"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '6px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                  fontSize: '11.5px',
                  fontWeight: 500,
                  cursor: uploading ? 'wait' : 'pointer',
                }}
              >
                {uploading ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                <span>{meta ? 'Replace .html' : 'Upload .html'}</span>
              </button>
            )}

            {snapshotHtml && (
              <button
                type="button"
                onClick={handleDownloadHtml}
                title="Download sanitized offline HTML copy"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '6px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                  fontSize: '11.5px',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <Download size={12} />
                <span>Download</span>
              </button>
            )}

            {isLinkBookmark && safeUrl && (
              <a
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer nofollow ugc"
                referrerPolicy="no-referrer"
                title="Open original live URL"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '6px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                  fontSize: '11.5px',
                  fontWeight: 500,
                  textDecoration: 'none',
                }}
              >
                <ExternalLink size={12} />
                <span>Original</span>
              </a>
            )}

            {meta && !(bookmark.isVault && !isVaultUnlocked) && (
              <button
                type="button"
                onClick={() => void handleDeleteArchive()}
                aria-label="Delete saved snapshot"
                title="Delete saved snapshot"
                style={{
                  padding: '6px 8px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--rose-dim)',
                  border: '1px solid var(--rose)',
                  color: 'var(--rose)',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                <Trash2 size={13} />
              </button>
            )}

            <button
              type="button"
              onClick={closeModal}
              aria-label="Close snapshot viewer"
              style={{
                padding: '6px',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Main Viewport */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            position: 'relative',
            background: 'var(--bg)',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {loading ? (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '10px',
                color: 'var(--text-secondary)',
                fontSize: '13px',
              }}
            >
              <Loader2 size={22} className="animate-spin" style={{ color: 'var(--accent)' }} />
              <span>Decrypting archived snapshot...</span>
            </div>
          ) : error ? (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '12px',
                padding: '24px',
                textAlign: 'center',
              }}
            >
              <AlertTriangle size={26} style={{ color: 'var(--amber)' }} />
              <p style={{ fontSize: '13.5px', color: 'var(--text-primary)', maxWidth: '420px', margin: 0 }}>
                {error}
              </p>
              {hasTextFallback && (
                <button
                  type="button"
                  onClick={() => setViewMode('text')}
                  style={{
                    padding: '7px 14px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-primary)',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Open Saved Text Copy
                </button>
              )}
            </div>
          ) : viewMode === 'text' && hasTextFallback ? (
            <div style={{ flex: 1, overflowY: 'auto', padding: '28px 32px' }}>
              <article style={{ maxWidth: '720px', margin: '0 auto', lineHeight: 1.7, color: 'var(--text-primary)' }}>
                <h1 style={{ fontSize: '22px', fontWeight: 700, marginBottom: '16px' }}>{bookmark.title}</h1>
                {textParagraphs.map((paragraph, idx) => (
                  <p key={idx} style={{ fontSize: '14.5px', marginBottom: '14px', color: 'var(--text-secondary)' }}>
                    {paragraph}
                  </p>
                ))}
              </article>
            </div>
          ) : snapshotHtml ? (
            <iframe
              sandbox=""
              srcDoc={snapshotHtml}
              referrerPolicy="no-referrer"
              title={`Archived snapshot of ${bookmark.title}`}
              style={{
                flex: 1,
                width: '100%',
                height: '100%',
                border: 'none',
                background: '#ffffff',
              }}
            />
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragOver(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void handleImportFile(file);
              }}
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '32px',
                margin: '24px',
                borderRadius: 'var(--radius-lg)',
                border: `1.5px dashed ${isDragOver ? 'var(--accent)' : 'var(--border-hover)'}`,
                background: isDragOver ? 'var(--surface-hover)' : 'var(--surface)',
                textAlign: 'center',
                gap: '12px',
              }}
            >
              <Layers size={28} style={{ color: 'var(--text-muted)' }} />
              <div style={{ maxWidth: '420px' }}>
                <h3 style={{ fontSize: '15px', fontWeight: 600, margin: '0 0 6px' }}>
                  Save an Offline Full-Page Snapshot
                </h3>
                <p style={{ fontSize: '12.5px', color: 'var(--text-secondary)', lineHeight: 1.5, margin: 0 }}>
                  Drop a saved <strong>.html</strong> or SingleFile snapshot here, or capture live
                  pages with one click from the Tessera browser extension. Scripts and trackers are
                  stripped, then everything is gzipped and end-to-end encrypted.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '4px' }}>
                <button
                  type="button"
                  disabled={uploading || queueing}
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '7px',
                    padding: '9px 16px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--accent)',
                    color: 'var(--accent-contrast, #ffffff)',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    cursor: uploading ? 'wait' : 'pointer',
                  }}
                >
                  {uploading ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                  <span>{uploading ? 'Encrypting...' : 'Choose .html File'}</span>
                </button>
                {!bookmark.isVault && isAuthenticated && safeUrl && (
                  <button
                    type="button"
                    disabled={uploading || queueing}
                    onClick={() => void handleQueueCloudArchive()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '7px',
                      padding: '9px 16px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface-elevated)',
                      border: '1px solid var(--border-hover)',
                      color: 'var(--text-primary)',
                      fontSize: '12.5px',
                      fontWeight: 600,
                      cursor: queueing ? 'wait' : 'pointer',
                    }}
                  >
                    {queueing ? <Loader2 size={14} className="animate-spin" /> : <CloudUpload size={14} />}
                    <span>{queueing ? 'Queuing...' : 'Queue Cloud Archive'}</span>
                  </button>
                )}
              </div>
              {queueMessage && (
                <p style={{ fontSize: '12px', color: 'var(--green)', margin: '2px 0 0', fontWeight: 500 }}>
                  {queueMessage}
                </p>
              )}
              <p style={{ fontSize: '11px', color: 'var(--text-muted)', margin: '4px 0 0' }}>
                Stored in encrypted local browser storage (syncs across devices automatically when R2 is configured).
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
