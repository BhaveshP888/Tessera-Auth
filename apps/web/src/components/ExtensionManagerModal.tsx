import React, { useState, useRef } from 'react';
import { X, Puzzle, Play, CheckCircle, AlertTriangle, ShieldCheck, Download, Upload, FileCode, Lock } from 'lucide-react';
import type { ExtensionManifest, Bookmark, Tag, Collection } from '@tessera/schemas';
import {
  decryptFullBackup,
  encryptFullBackup,
  isEncryptedTesseraBackup,
} from '@tessera/core';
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
  const [showEncryptPanel, setShowEncryptPanel] = useState(false);
  const [encryptPassphrase, setEncryptPassphrase] = useState('');
  const [encryptPassphraseConfirm, setEncryptPassphraseConfirm] = useState('');
  const [isEncryptingBackup, setIsEncryptingBackup] = useState(false);
  const [showPlainExportPanel, setShowPlainExportPanel] = useState(false);
  const [includeSealedVaultInPlain, setIncludeSealedVaultInPlain] = useState(false);
  const [pendingEncryptedRaw, setPendingEncryptedRaw] = useState<string | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState('');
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

  const triggerFileDownload = (content: string, filename: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportEncryptedBackup = async () => {
    if (encryptPassphrase !== encryptPassphraseConfirm) {
      setExecutionOutput('Backup Export Error: Passphrases do not match.');
      return;
    }
    setIsEncryptingBackup(true);
    setExecutionOutput(null);
    try {
      const payload = exportFullBackup({ includeSecretsAndVault: true });
      const encrypted = await encryptFullBackup(payload, encryptPassphrase);
      if (!encrypted.success) {
        setExecutionOutput(`Backup Export Error: ${encrypted.error}`);
        return;
      }
      const dateStr = new Date().toISOString().slice(0, 10);
      triggerFileDownload(
        JSON.stringify(encrypted.envelope),
        `tessera-backup-${dateStr}.tessera`,
        'application/octet-stream',
      );
      const rawKb = Math.max(1, Math.round(encrypted.rawBytes / 1024));
      const encKb = Math.max(1, Math.round(encrypted.encryptedBytes / 1024));
      onLogAudit('export_data', 'success', {
        format: 'tessera_encrypted',
        compression: encrypted.envelope.compression,
        bookmarks: payload.bookmarks.length,
        collections: payload.collections.length,
      });
      setEncryptPassphrase('');
      setEncryptPassphraseConfirm('');
      setShowEncryptPanel(false);
      setExecutionOutput(
        `Exported encrypted .tessera backup (${encKb} KB encrypted from ${rawKb} KB JSON, ${encrypted.envelope.compression}). Includes Library, notes, preferences, Master Key, and sealed Private Vault.`,
      );
    } catch (err) {
      const msg = (err as Error).message;
      setExecutionOutput(`Backup Export Error: ${msg}`);
      onLogAudit('export_data', 'error', { format: 'tessera_encrypted' }, msg);
    } finally {
      setIsEncryptingBackup(false);
    }
  };

  const handleExportPlainJsonBackup = () => {
    try {
      const payload = exportFullBackup({
        includeSecretsAndVault: false,
        includeVault: includeSealedVaultInPlain,
      });
      const json = JSON.stringify(payload, null, 2);
      triggerFileDownload(
        json,
        `tessera-export-${new Date().toISOString().slice(0, 10)}.json`,
        'application/json;charset=utf-8',
      );
      setShowPlainExportPanel(false);
      onLogAudit('export_data', 'success', {
        format: 'tessera_json_plain',
        includeVault: includeSealedVaultInPlain,
        bookmarks: payload.bookmarks.length,
        collections: payload.collections.length,
      });
      setExecutionOutput(
        `Exported unencrypted JSON (${payload.bookmarks.length} bookmark(s), ${payload.collections.length} collection(s)). Master Key and vaultConfig omitted${includeSealedVaultInPlain ? '; sealed Vault items included' : '; Private Vault excluded'}.`,
      );
    } catch (err) {
      const msg = (err as Error).message;
      setExecutionOutput(`Backup Export Error: ${msg}`);
      onLogAudit('export_data', 'error', { format: 'tessera_json_plain' }, msg);
    }
  };

  const applyRestoredPayload = async (
    payload: ReturnType<typeof exportFullBackup>,
    formatLabel: string,
  ) => {
    const res = await restoreFullBackup(payload);
    if (!res.success) {
      setExecutionOutput(`Restore Error: ${res.error || 'Failed to restore backup.'}`);
    } else {
      setExecutionOutput(
        `Restored ${res.restoredCount} bookmark(s) from ${formatLabel} with full fidelity (pinned, favorites, notes, collections, icons, tags, and Vault items if included).`,
      );
    }
  };

  const handleDecryptAndRestore = async () => {
    if (!pendingEncryptedRaw) return;
    setIsRestoringBackup(true);
    setExecutionOutput(null);
    try {
      const dec = await decryptFullBackup(pendingEncryptedRaw, restorePassphrase);
      if (!dec.success) {
        setExecutionOutput(`Restore Error: ${dec.error}`);
        return;
      }
      setPendingEncryptedRaw(null);
      setRestorePassphrase('');
      await applyRestoredPayload(dec.payload, 'encrypted .tessera backup');
    } catch (err) {
      setExecutionOutput(`Restore Error: ${(err as Error).message}`);
    } finally {
      setIsRestoringBackup(false);
    }
  };

  const handleRestoreFullBackupFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setIsRestoringBackup(true);
    setPendingEncryptedRaw(null);
    setRestorePassphrase('');
    setExecutionOutput(null);

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const raw = String(event.target?.result ?? '');
        const parsed = JSON.parse(raw) as unknown;
        if (isEncryptedTesseraBackup(parsed)) {
          setPendingEncryptedRaw(raw);
          setExecutionOutput(
            `Detected encrypted .tessera backup (${file.name}). Enter your backup passphrase below to decrypt and restore.`,
          );
          return;
        }
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          !Array.isArray((parsed as { bookmarks?: unknown }).bookmarks)
        ) {
          throw new Error('Invalid Tessera backup file (.tessera or .json).');
        }
        await applyRestoredPayload(parsed as ReturnType<typeof exportFullBackup>, 'JSON backup');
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
                  Compressed, Argon2id + XChaCha20-Poly1305 encrypted <code>.tessera</code> backup
                  (includes everything including sealed Private Vault &amp; Master Key), or portable
                  unencrypted JSON (omits Master Key &amp; Private Vault by default).
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flexShrink: 0 }}>
                <input
                  type="file"
                  ref={backupFileInputRef}
                  accept=".tessera,.json,application/json"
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
                  <span>{isRestoringBackup ? 'Restoring...' : 'Restore'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPlainExportPanel(false);
                    setShowEncryptPanel((v) => !v);
                  }}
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
                  <Lock size={12} />
                  <span>Export Encrypted</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowEncryptPanel(false);
                    setShowPlainExportPanel((v) => !v);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '6px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface-hover)',
                    border: '1px solid var(--border)',
                    fontSize: '11.5px',
                    fontWeight: 500,
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Download size={12} />
                  <span>Plain JSON</span>
                </button>
              </div>
            </div>

            {showEncryptPanel && (
              <div
                style={{
                  marginTop: '12px',
                  paddingTop: '12px',
                  borderTop: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                  Choose a backup passphrase (min 12 chars, not purely numeric). Without it, this file cannot be decrypted.
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder="Backup passphrase"
                    value={encryptPassphrase}
                    onChange={(e) => setEncryptPassphrase(e.target.value)}
                    style={{
                      flex: 1,
                      minWidth: '160px',
                      padding: '6px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-secondary)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                      fontSize: '12px',
                    }}
                  />
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder="Confirm passphrase"
                    value={encryptPassphraseConfirm}
                    onChange={(e) => setEncryptPassphraseConfirm(e.target.value)}
                    style={{
                      flex: 1,
                      minWidth: '160px',
                      padding: '6px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-secondary)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                      fontSize: '12px',
                    }}
                  />
                  <button
                    type="button"
                    disabled={isEncryptingBackup || !encryptPassphrase}
                    onClick={() => void handleExportEncryptedBackup()}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--accent)',
                      color: 'var(--accent-contrast)',
                      fontSize: '12px',
                      fontWeight: 600,
                      border: 'none',
                      cursor: isEncryptingBackup ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {isEncryptingBackup ? 'Encrypting...' : 'Download .tessera'}
                  </button>
                </div>
              </div>
            )}

            {showPlainExportPanel && (
              <div
                style={{
                  marginTop: '12px',
                  paddingTop: '12px',
                  borderTop: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <div style={{ fontSize: '11.5px', color: '#fcd34d' }}>
                  Unencrypted JSON is readable by anyone with the file. Your Master Key and vaultConfig are always omitted.
                </div>
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '7px',
                    fontSize: '12px',
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={includeSealedVaultInPlain}
                    onChange={(e) => setIncludeSealedVaultInPlain(e.target.checked)}
                  />
                  <span>Include sealed Private Vault items (ciphertext only)</span>
                </label>
                <div>
                  <button
                    type="button"
                    onClick={handleExportPlainJsonBackup}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface-active)',
                      border: '1px solid var(--border-hover)',
                      color: 'var(--text-primary)',
                      fontSize: '12px',
                      fontWeight: 500,
                      cursor: 'pointer',
                    }}
                  >
                    Download Unencrypted JSON
                  </button>
                </div>
              </div>
            )}

            {pendingEncryptedRaw && (
              <div
                style={{
                  marginTop: '12px',
                  paddingTop: '12px',
                  borderTop: '1px solid var(--border)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                <input
                  type="password"
                  autoComplete="current-password"
                  placeholder="Enter backup passphrase to restore"
                  value={restorePassphrase}
                  onChange={(e) => setRestorePassphrase(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && restorePassphrase) void handleDecryptAndRestore();
                  }}
                  style={{
                    flex: 1,
                    minWidth: '180px',
                    padding: '6px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-primary)',
                    fontSize: '12px',
                  }}
                />
                <button
                  type="button"
                  disabled={isRestoringBackup || !restorePassphrase}
                  onClick={() => void handleDecryptAndRestore()}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--accent)',
                    color: 'var(--accent-contrast)',
                    fontSize: '12px',
                    fontWeight: 600,
                    border: 'none',
                    cursor: isRestoringBackup ? 'not-allowed' : 'pointer',
                  }}
                >
                  {isRestoringBackup ? 'Decrypting...' : 'Decrypt & Restore'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingEncryptedRaw(null);
                    setRestorePassphrase('');
                  }}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 'var(--radius-sm)',
                    color: 'var(--text-muted)',
                    fontSize: '12px',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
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
