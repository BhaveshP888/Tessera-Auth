import React, { useState, useRef } from 'react';
import { X, Puzzle, Play, CheckCircle, AlertTriangle, ShieldCheck, Download, Upload, FileCode } from 'lucide-react';
import type { ExtensionManifest, Bookmark, Tag, Collection } from '@tessera/schemas';
import {
  detectBookmarkFormat,
  exportToNetscapeHtml,
  parseBookmarkFile,
  type BookmarkImportFormat,
} from '@tessera/extension-html-import';

import { useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';

export interface ExtensionManagerModalProps {
  isOpen?: boolean;
  onClose?: () => void;
  embedded?: boolean;
  installedExtensions?: ExtensionManifest[];
  bookmarks?: Bookmark[];
  tags?: Tag[];
  collections?: Collection[];
  onAddBookmark?: (bookmark: any) => void;
  onAddTag?: (name: string) => void;
  onAddCollection?: (
    name: string,
    color?: string,
    parentId?: string | null,
    description?: string,
    icon?: string,
  ) => Collection | undefined;
  onLogAudit?: (
    type: any,
    status: any,
    details?: Record<string, unknown>,
    errorMessage?: string,
  ) => void;
}

export const ExtensionManagerModal: React.FC<ExtensionManagerModalProps> = (props) => {
  const storeIsOpen = useUIStore((s) => s.activeModal === 'extension');
  const storeCloseModal = useUIStore((s) => s.closeModal);

  const storeInstalledExtensions = useLibraryStore((s) => s.installedExtensions);
  const storeBookmarks = useLibraryStore((s) => s.bookmarks);
  const storeTags = useLibraryStore((s) => s.tags);
  const storeCollections = useLibraryStore((s) => s.collections);
  const storeAddBookmark = useLibraryStore((s) => s.addBookmark);
  const storeAddTag = useLibraryStore((s) => s.addTag);
  const storeAddCollection = useLibraryStore((s) => s.addCollection);
  const storeLogAudit = useLibraryStore((s) => s.logAudit);
  const exportFullBackup = useLibraryStore((s) => s.exportFullBackup);
  const restoreFullBackup = useLibraryStore((s) => s.restoreFullBackup);

  const isOpen = props.embedded ? true : props.isOpen !== undefined ? props.isOpen : storeIsOpen;
  const onClose = props.onClose || storeCloseModal;
  const installedExtensions = props.installedExtensions || storeInstalledExtensions;
  const bookmarks = props.bookmarks || storeBookmarks;
  const tags = props.tags || storeTags;
  const collections = props.collections || storeCollections;
  const onAddBookmark = props.onAddBookmark || storeAddBookmark;
  const onAddTag = props.onAddTag || storeAddTag;
  const onAddCollection = props.onAddCollection || storeAddCollection;
  const onLogAudit = props.onLogAudit || storeLogAudit;

  const [runningExtId, setRunningExtId] = useState<string | null>(null);
  const [executionOutput, setExecutionOutput] = useState<string | null>(null);
  const [importInput, setImportInput] = useState('');
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [isRestoringBackup, setIsRestoringBackup] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const backupFileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const formatLabels: Record<BookmarkImportFormat, string> = {
    netscape: 'Netscape HTML',
    chrome: 'Chrome HTML',
    'pocket-html': 'Pocket HTML',
    'pocket-csv': 'Pocket CSV',
    'raindrop-csv': 'Raindrop.io CSV',
  };

  const normalizeComparableUrl = (raw: string): string => {
    try {
      const parsed = new URL(raw.trim());
      parsed.hash = '';
      const pathname = parsed.pathname.replace(/\/+$/, '');
      return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${pathname}${parsed.search}`;
    } catch {
      return raw.trim().toLowerCase();
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadedFileName(file.name);
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (content) {
        setImportInput(content);
        const detected = detectBookmarkFormat(content, file.name);
        setExecutionOutput(
          `Loaded ${file.name} (${Math.round(file.size / 1024)} KB). Detected format: ${formatLabels[detected]}. Click "Run Import" to preview and import.`,
        );
      }
    };
    reader.readAsText(file);
  };

  const handleExportFullBackup = () => {
    try {
      const payload = exportFullBackup();
      const json = JSON.stringify(payload, null, 2);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tessera-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);

      onLogAudit('export_data', 'success', {
        format: 'tessera_json',
        bookmarks: payload.bookmarks.length,
        collections: payload.collections.length,
      });
      setExecutionOutput(
        `Exported full Tessera backup (${payload.bookmarks.length} bookmark(s), ${payload.collections.length} collection(s), ${payload.tags.length} tag(s)). Preserves pinned, favorites, notes, empty subcollections, icons, colors, and sealed Vault items.`,
      );
    } catch (err) {
      const msg = (err as Error).message;
      setExecutionOutput(`Backup Export Error: ${msg}`);
      onLogAudit('export_data', 'error', { format: 'tessera_json' }, msg);
    }
  };

  const handleRestoreFullBackupFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setIsRestoringBackup(true);
    setExecutionOutput(null);

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const raw = String(event.target?.result ?? '');
        const parsed = JSON.parse(raw) as unknown;
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          !Array.isArray((parsed as { bookmarks?: unknown }).bookmarks)
        ) {
          throw new Error('Invalid Tessera backup JSON file.');
        }
        const res = await restoreFullBackup(parsed as ReturnType<typeof exportFullBackup>);
        if (!res.success) {
          setExecutionOutput(`Restore Error: ${res.error || 'Failed to restore backup.'}`);
        } else {
          setExecutionOutput(
            `Restored ${res.restoredCount} bookmark(s) with full fidelity (pinned, favorites, notes, collections, icons, tags, and Vault items).`,
          );
        }
      } catch (err) {
        setExecutionOutput(`Restore Error: ${(err as Error).message}`);
      } finally {
        setIsRestoringBackup(false);
      }
    };
    reader.readAsText(file);
  };

  const handleExportHtml = () => {
    try {
      const htmlContent = exportToNetscapeHtml(bookmarks, collections);
      const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tessera_bookmarks_${new Date().toISOString().slice(0, 10)}.html`;
      a.click();
      URL.revokeObjectURL(url);

      onLogAudit('export_data', 'success', { format: 'netscape_html', count: bookmarks.length });
      setExecutionOutput(`Successfully exported ${bookmarks.length} bookmark(s) to Netscape HTML format!`);
    } catch (err) {
      const msg = (err as Error).message;
      setExecutionOutput(`Export Error: ${msg}`);
      onLogAudit('export_data', 'error', { format: 'netscape_html' }, msg);
    }
  };

  const handleRunExtension = async (ext: ExtensionManifest) => {
    setRunningExtId(ext.id);
    setExecutionOutput(null);

    try {
      if (ext.id === 'html-import') {
        if (!importInput.trim()) {
          setExecutionOutput(
            'Please upload a Chrome/Firefox/Safari HTML, Raindrop CSV, or Pocket export file—or paste its contents into the box below.',
          );
          setRunningExtId(null);
          return;
        }

        const { format, bookmarks: parsedItems, folderPaths } = parseBookmarkFile(importInput, {
          fileName: uploadedFileName ?? undefined,
        });
        if ((!parsedItems || parsedItems.length === 0) && (!folderPaths || folderPaths.length === 0)) {
          throw new Error(
            'No valid bookmarks found. Supported formats: Netscape/Chrome HTML, Raindrop.io CSV, and Pocket HTML/CSV exports.',
          );
        }

        let importedCount = 0;
        let skippedCount = 0;
        let createdCollectionsCount = 0;
        const collectionCache = new Map<string, string>();
        const seenUrls = new Set<string>();

        for (const b of bookmarks || []) {
          if (b.url && !b.deletedAt) {
            seenUrls.add(normalizeComparableUrl(b.url));
          }
        }

        for (const c of collections) {
          const key = `${c.parentId || 'root'}::${c.name.toLowerCase()}`;
          if (!collectionCache.has(key)) collectionCache.set(key, c.id);
          // Backwards-compatible flat lookup for root-level collections.
          if (!c.parentId && !collectionCache.has(c.name.toLowerCase())) {
            collectionCache.set(c.name.toLowerCase(), c.id);
          }
        }

        const ensureCollectionPath = (path: string[]): string | null => {
          let parentId: string | null = null;
          let lastId: string | null = null;
          for (const rawSegment of path) {
            const cleanCol = rawSegment.trim();
            if (!cleanCol) continue;
            const lowerCol = cleanCol.toLowerCase();
            const key = `${parentId || 'root'}::${lowerCol}`;
            let colId = collectionCache.get(key);
            if (!colId && parentId === null) {
              colId = collectionCache.get(lowerCol);
            }
            if (!colId && onAddCollection) {
              const newCol: Collection | undefined = onAddCollection(cleanCol, undefined, parentId);
              if (newCol && newCol.id) {
                colId = newCol.id;
                collectionCache.set(key, colId);
                collectionCache.set(lowerCol, colId);
                createdCollectionsCount++;
              }
            }
            if (!colId) break;
            lastId = colId;
            parentId = colId;
          }
          return lastId;
        };

        // Recreate all folder paths first so empty subcollections are preserved on import.
        for (const path of folderPaths || []) {
          ensureCollectionPath(path);
        }

        for (const item of parsedItems) {
          const itemUrl = item.url ?? '';
          const comparableUrl = itemUrl ? normalizeComparableUrl(itemUrl) : '';
          if (comparableUrl) {
            if (seenUrls.has(comparableUrl)) {
              skippedCount++;
              continue;
            }
            seenUrls.add(comparableUrl);
          }

          const folderPath =
            item.collectionPath && item.collectionPath.length > 0
              ? item.collectionPath
              : item.collectionName && item.collectionName.trim()
                ? [item.collectionName.trim()]
                : [];
          const colId = folderPath.length > 0 ? ensureCollectionPath(folderPath) : null;

          for (const t of item.tags || []) {
            onAddTag(t);
          }

          onAddBookmark({
            url: itemUrl,
            title: item.title,
            description: item.description || '',
            notes: item.notes || '',
            tags: item.tags || [],
            collectionId: colId,
            faviconUrl: item.faviconUrl || '',
            previewImageUrl: item.previewImageUrl || '',
            isFavorite: item.isFavorite || false,
            isPinned: item.isPinned || false,
            isArchived: item.isArchived || false,
            isVault: false,
            ...(item.createdAt ? { createdAt: item.createdAt } : {}),
          });
          importedCount++;
        }

        onLogAudit('extension_rpc_executed', 'success', {
          extensionId: ext.id,
          format,
          importedCount,
          skippedCount,
          createdCollectionsCount,
        });

        setExecutionOutput(
          `Imported ${importedCount} bookmark(s) from ${formatLabels[format]}${
            createdCollectionsCount > 0 ? ` into ${createdCollectionsCount} new nested collection(s)` : ''
          }${skippedCount > 0 ? ` • Skipped ${skippedCount} duplicate(s)` : ''}.`,
        );
        setImportInput('');
        setUploadedFileName(null);
      } else if (ext.id === 'markdown-export') {
        const exportable = (bookmarks || []).filter(
          (b) => !b.deletedAt && !b.isArchived && !b.isVault && /^https?:\/\//i.test((b.url || '').trim()),
        );
        const lines: string[] = [
          `# Tessera Bookmark Library Export`,
          `*Exported on ${new Date().toLocaleString()}*`,
          '',
        ];

        const escapeMd = (value: string) => value.replace(/[\r\n]+/g, ' ').replace(/([\\[\]])/g, '\\$1');
        for (const b of exportable) {
          const tagStr = (b.tags || []).map((t) => `#${escapeMd(t)}`).join(' ');
          const safeUrl = b.url.trim().replace(/[()<>]/g, encodeURIComponent);
          lines.push(`- [${escapeMd(b.title)}](${safeUrl}) ${tagStr}`);
          if (b.description) lines.push(`  > ${escapeMd(b.description)}`);
          if (b.notes) {
            const safeNotes = b.notes.replace(/`{3,}/g, "'''");
            lines.push(`  \`\`\`notes\n  ${safeNotes}\n  \`\`\``);
          }
        }

        const mdContent = lines.join('\n');
        const blob = new Blob([mdContent], { type: 'text/markdown' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `tessera-export-${new Date().toISOString().slice(0, 10)}.md`;
        a.click();
        URL.revokeObjectURL(url);

        onLogAudit('export_data', 'success', { format: 'markdown', count: exportable.length });
        setExecutionOutput(`Successfully exported ${exportable.length} bookmarks to Markdown!`);
      }
    } catch (err) {
      const msg = (err as Error).message;
      setExecutionOutput(`Execution Error: ${msg}`);
      onLogAudit('extension_rpc_denied', 'error', { extensionId: ext.id }, msg);
    } finally {
      setRunningExtId(null);
    }
  };

  const content = (
    <div
      style={
        props.embedded
          ? { display: 'flex', flexDirection: 'column', gap: '14px' }
          : {
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
              overflowY: 'auto',
              flex: 1,
            }
      }
    >
      {/* Primary Full-Fidelity Tessera Backup Card */}
          <div
            style={{
              padding: '14px 16px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface)',
              border: '1px solid var(--accent)',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: '200px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <ShieldCheck size={14} style={{ color: 'var(--accent)' }} />
                  <span style={{ fontSize: '13.5px', fontWeight: 600, color: 'var(--text-primary)' }}>
                    Tessera Full Backup (JSON)
                  </span>
                  <span
                    style={{
                      fontSize: '10px',
                      fontWeight: 600,
                      padding: '1px 6px',
                      borderRadius: '999px',
                      background: 'var(--accent-dim)',
                      color: 'var(--accent-text)',
                    }}
                  >
                    Recommended
                  </span>
                </div>
                <p style={{ fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: '3px', lineHeight: 1.4 }}>
                  Lossless Tessera-to-Tessera backup: preserves pinned, favorites, archived, notes,
                  empty subcollections, icons, colors, highlights, and sealed Private Vault items.
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                <input
                  type="file"
                  ref={backupFileInputRef}
                  accept=".json,application/json"
                  onChange={handleRestoreFullBackupFile}
                  style={{ display: 'none' }}
                />
                <button
                  type="button"
                  onClick={() => backupFileInputRef.current?.click()}
                  disabled={isRestoringBackup}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '6px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface-active)',
                    border: '1px solid var(--border)',
                    fontSize: '11.5px',
                    fontWeight: 500,
                    color: 'var(--text-primary)',
                    cursor: isRestoringBackup ? 'not-allowed' : 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Upload size={12} />
                  <span>{isRestoringBackup ? 'Restoring...' : 'Restore JSON'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportFullBackup}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '6px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--accent-dim)',
                    border: '1px solid var(--accent)',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    color: 'var(--accent-text)',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Download size={12} />
                  <span>Export JSON</span>
                </button>
              </div>
            </div>
          </div>

          {/* Extension Cards */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {installedExtensions.map((ext) => (
              <div
                key={ext.id}
                style={{
                  padding: '14px 16px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '14px' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span style={{ fontSize: '13.5px', fontWeight: 600, color: 'var(--text-primary)' }}>
                        {ext.name}
                      </span>
                      <span style={{ fontSize: '10.5px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                        v{ext.version}
                      </span>
                    </div>
                    <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px', lineHeight: 1.4 }}>
                      {ext.id === 'html-import'
                        ? 'Browser compatibility (partial): transfers links, nested folders (including empty ones), tags, and descriptions. Use Tessera Full Backup JSON above to keep pinned, favorites, notes, and Vault items.'
                        : ext.description}
                    </p>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                    {ext.id === 'html-import' && (
                      <button
                        onClick={handleExportHtml}
                        title="Export library to standard Netscape HTML format"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          padding: '6px 12px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--surface-active)',
                          border: '1px solid var(--border)',
                          fontSize: '11.5px',
                          fontWeight: 500,
                          color: 'var(--text-primary)',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.borderColor = 'var(--accent)')}
                        onMouseLeave={(e) => (e.currentTarget.style.borderColor = 'var(--border)')}
                      >
                        <Download size={12} />
                        <span>Export HTML</span>
                      </button>
                    )}

                    {ext.id !== 'html-import' && (
                      <button
                        onClick={() => handleRunExtension(ext)}
                        disabled={runningExtId === ext.id}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          padding: '6px 14px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--accent-dim)',
                          border: '1px solid var(--accent)',
                          fontSize: '12px',
                          fontWeight: 600,
                          color: 'var(--accent-text)',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <Play size={12} />
                        <span>Run</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Permissions / Capabilities pills */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '3px', fontSize: '10.5px', color: 'var(--text-muted)' }}>
                    <ShieldCheck size={12} style={{ color: 'var(--green)' }} />
                    <span>Permissions:</span>
                  </div>
                  {(ext.permissions || (ext as any).capabilities || []).map((perm: string) => (
                    <span
                      key={perm}
                      style={{
                        fontSize: '10px',
                        fontFamily: 'var(--font-mono)',
                        padding: '1px 5px',
                        borderRadius: '3px',
                        background: 'var(--surface-active)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {perm}
                    </span>
                  ))}
                </div>

                {/* Browser HTML Input & File Upload */}
                {ext.id === 'html-import' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '2px' }}>
                    <input
                      type="file"
                      ref={fileInputRef}
                      accept=".html,.htm,.csv,.txt"
                      onChange={handleFileUpload}
                      style={{ display: 'none' }}
                    />
                    
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '6px 12px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--surface-hover)',
                            border: '1px solid var(--border)',
                            fontSize: '11.5px',
                            fontWeight: 500,
                            color: 'var(--text-primary)',
                            cursor: 'pointer',
                          }}
                        >
                          <FileCode size={13} />
                          <span>{uploadedFileName ? `File: ${uploadedFileName}` : 'Select bookmarks file...'}</span>
                        </button>

                        <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                          Chrome/Firefox HTML, Raindrop CSV, or Pocket export—or paste below:
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleRunExtension(ext)}
                        disabled={runningExtId === ext.id}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '6px 14px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--accent-dim)',
                          border: '1px solid var(--accent)',
                          fontSize: '12px',
                          fontWeight: 600,
                          color: 'var(--accent-text)',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <Upload size={12} />
                        <span>Run Import</span>
                      </button>
                    </div>

                    <textarea
                      rows={3}
                      value={importInput}
                      onChange={(e) => setImportInput(e.target.value)}
                      placeholder='Paste Chrome/Firefox/Safari HTML (<!DOCTYPE NETSCAPE-Bookmark-file-1>...), Raindrop.io CSV, or Pocket HTML/CSV export here...'
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                        fontSize: '11px',
                        fontFamily: 'var(--font-mono)',
                        outline: 'none',
                        resize: 'none',
                      }}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Output feedback */}
          {executionOutput && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--accent)',
                color: 'var(--accent-text)',
                fontSize: '12px',
                fontFamily: 'var(--font-mono)',
                lineHeight: 1.4,
              }}
            >
              {executionOutput}
            </div>
          )}
    </div>
  );

  if (props.embedded) {
    return content;
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(5, 9, 18, 0.75)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 50,
        padding: '20px',
      }}
      onClick={onClose}
    >
      <div
        className="animate-modal"
        style={{
          background: 'var(--surface-elevated)',
          border: '1px solid var(--border-hover)',
          borderRadius: 'var(--radius-lg)',
          width: '100%',
          maxWidth: '680px',
          maxHeight: '85vh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Puzzle size={16} style={{ color: 'var(--accent)' }} />
            <div>
              <h3 style={{ fontSize: '14.5px', fontWeight: 600 }}>Data & Storage</h3>
              <p style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                Backup, restore, and native import/export plugins
              </p>
            </div>
          </div>
          <button onClick={onClose} style={{ color: 'var(--text-muted)', padding: '4px' }}>
            <X size={16} />
          </button>
        </div>
        {content}
      </div>
    </div>
  );
};
