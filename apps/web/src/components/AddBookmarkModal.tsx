import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X,
  Globe,
  Sparkles,
  Pin,
  Star,
  Lock,
  CheckCircle,
  Pencil,
  ChevronDown,
  ChevronRight,
  Loader2,
} from 'lucide-react';
import type { Bookmark, Collection, Tag } from '@tessera/schemas';
import {
  buildCollectionTree,
  getCollectionSelectPrefix,
  getOriginFaviconUrl,
  isPrivateOrLocalHost,
  sanitizeFaviconUrl,
  type CollectionTreeNode,
} from '@tessera/core';

import { getEngine, useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { fetchMetadataHybrid } from '../utils/metadata-proxy.js';

export interface AddBookmarkModalProps {
  isOpen?: boolean;
  onClose?: () => void;
  onAdd?: (bookmark: {
    url: string;
    title: string;
    description?: string;
    notes?: string;
    tags?: string[];
    collectionId?: string | null;
    isVault?: boolean;
    isFavorite?: boolean;
    isPinned?: boolean;
    faviconUrl?: string;
    previewImageUrl?: string;
  }) => void;
  onUpdate?: (id: string, updates: {
    url: string;
    title: string;
    description?: string;
    notes?: string;
    tags?: string[];
    collectionId?: string | null;
    isVault?: boolean;
    isFavorite?: boolean;
    isPinned?: boolean;
    faviconUrl?: string;
    previewImageUrl?: string;
  }) => void;
  bookmarkToEdit?: Bookmark | null;
  collections?: Collection[];
  tags?: Tag[];
  isVaultUnlocked?: boolean;
  defaultIsVault?: boolean;
}

function deriveReadableTitleFromUrl(parsed: URL): string {
  const host = parsed.hostname.replace(/^www\./, '');
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length >= 2 && host === 'github.com') {
    return `${segments[0]}/${segments[1]}`;
  }
  const last = segments[segments.length - 1];
  if (last && !/\.(html?|php|aspx?|jsp)$/i.test(last) && last.length >= 3 && last.length <= 64) {
    const cleaned = decodeURIComponent(last)
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned && /[a-z]/i.test(cleaned)) {
      return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase());
    }
  }
  const hostParts = host.split('.');
  return hostParts[0] ? hostParts[0].charAt(0).toUpperCase() + hostParts[0].slice(1) : host;
}

export const AddBookmarkModal: React.FC<AddBookmarkModalProps> = (props) => {
  const storeIsOpen = useUIStore((s) => s.activeModal === 'add');
  const storeCloseModal = useUIStore((s) => s.closeModal);
  const storeBookmarkToEdit = useUIStore((s) => s.editingBookmark);
  const shareDraft = useUIStore((s) => s.shareDraft);
  const setShareDraft = useUIStore((s) => s.setShareDraft);

  const storeAddBookmark = useLibraryStore((s) => s.addBookmark);
  const storeUpdateBookmark = useLibraryStore((s) => s.updateBookmark);
  const storeCollections = useLibraryStore((s) => s.collections);
  const storeTags = useLibraryStore((s) => s.tags);
  const storeIsVaultUnlocked = useLibraryStore((s) => s.isVaultUnlocked);
  const storeActiveSection = useLibraryStore((s) => s.activeSection);
  const usePreviewProxy = useUIStore((s) => s.usePreviewProxy);

  const isOpen = props.isOpen !== undefined ? props.isOpen : storeIsOpen;
  const rawOnClose = props.onClose || storeCloseModal;
  const onClose = () => {
    setShareDraft(null);
    rawOnClose();
  };
  const bookmarkToEdit =
    props.bookmarkToEdit !== undefined ? props.bookmarkToEdit : storeBookmarkToEdit;
  const onAdd = props.onAdd || storeAddBookmark;
  const onUpdate = props.onUpdate || storeUpdateBookmark;
  const collections = props.collections || storeCollections;
  const tags = props.tags || storeTags;
  const isVaultUnlocked =
    props.isVaultUnlocked !== undefined ? props.isVaultUnlocked : storeIsVaultUnlocked;
  const defaultIsVault =
    props.defaultIsVault !== undefined ? props.defaultIsVault : storeActiveSection === 'vault';

  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [faviconUrl, setFaviconUrl] = useState('');
  const [previewImageUrl, setPreviewImageUrl] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [newTagInput, setNewTagInput] = useState('');
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [isVault, setIsVault] = useState(defaultIsVault);
  const [isFavorite, setIsFavorite] = useState(false);
  const [isPinned, setIsPinned] = useState(false);
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(Boolean(bookmarkToEdit));
  const [isFetchingPreview, setIsFetchingPreview] = useState(false);
  const [autofillStatus, setAutofillStatus] = useState<string | null>(null);
  const lastFetchedUrlRef = useRef<string>('');
  const [failedPreviewImg, setFailedPreviewImg] = useState<string | null>(null);

  const isEditingVaultLocked = Boolean(bookmarkToEdit?.isVault) && !isVaultUnlocked;
  const isVaultToggleLocked = !isVaultUnlocked && !isVault;

  useEffect(() => {
    if (!isOpen) return;
    if (isEditingVaultLocked) {
      // Immediately clear decrypted vault content from React state & close if auto-lock fires.
      setUrl('');
      setTitle('');
      setDescription('');
      setNotes('');
      setFaviconUrl('');
      setPreviewImageUrl('');
      setSelectedTags([]);
      setNewTagInput('');
      setCollectionId(null);
      setIsVault(false);
      setIsFavorite(false);
      setIsPinned(false);
      setAutofillStatus(null);
      onClose();
      return;
    }
    if (bookmarkToEdit) {
      setUrl(bookmarkToEdit.url || '');
      setTitle(bookmarkToEdit.title || '');
      setDescription(bookmarkToEdit.description || '');
      setNotes(bookmarkToEdit.notes || '');
      setFaviconUrl(sanitizeFaviconUrl(bookmarkToEdit.faviconUrl, bookmarkToEdit.url));
      setPreviewImageUrl(bookmarkToEdit.previewImageUrl || '');
      setSelectedTags(bookmarkToEdit.tags || []);
      setCollectionId(bookmarkToEdit.collectionId || null);
      setIsVault(Boolean(bookmarkToEdit.isVault));
      setIsFavorite(Boolean(bookmarkToEdit.isFavorite));
      setIsPinned(Boolean(bookmarkToEdit.isPinned));
      setIsAdvancedOpen(true);
    } else if (shareDraft && (shareDraft.url || shareDraft.title || shareDraft.text)) {
      setUrl(shareDraft.url || '');
      setTitle(shareDraft.title || '');
      setDescription(shareDraft.text || '');
      setNotes('');
      setFaviconUrl('');
      setPreviewImageUrl('');
      setSelectedTags([]);
      setCollectionId(null);
      setIsVault(isVaultUnlocked ? defaultIsVault : false);
      setIsFavorite(false);
      setIsPinned(false);
      setIsAdvancedOpen(Boolean(shareDraft.title || shareDraft.text));
    } else {
      setUrl('');
      setTitle('');
      setDescription('');
      setNotes('');
      setFaviconUrl('');
      setPreviewImageUrl('');
      setSelectedTags([]);
      setCollectionId(null);
      setIsVault(isVaultUnlocked ? defaultIsVault : false);
      setIsFavorite(false);
      setIsPinned(false);
      setIsAdvancedOpen(false);
    }
    setAutofillStatus(null);
    setIsFetchingPreview(false);
    setFailedPreviewImg(null);
    lastFetchedUrlRef.current = '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, bookmarkToEdit, defaultIsVault, shareDraft, isVaultUnlocked, isEditingVaultLocked]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const collectionOptions = useMemo(() => {
    const flat: Array<{ collection: Collection; depth: number }> = [];
    const visit = (nodes: CollectionTreeNode[]) => {
      for (const node of nodes) {
        flat.push({ collection: node.collection, depth: node.depth });
        visit(node.children);
      }
    };
    visit(buildCollectionTree(collections || []));
    return flat;
  }, [collections]);

  if (!isOpen) return null;

  const normalizeUrlString = (raw: string): string => {
    let u = raw.trim();
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) {
      u = `https://${u}`;
    }
    return u;
  };

  const handleAutofillFromUrl = async (targetUrl?: string) => {
    const rawToFill = targetUrl || url;
    if (!rawToFill.trim()) return;

    const normalized = normalizeUrlString(rawToFill);
    setUrl(normalized);

    let parsed: URL;
    try {
      parsed = new URL(normalized);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setAutofillStatus(null);
        return;
      }
    } catch {
      setAutofillStatus(null);
      return;
    }

    const hadTitle = Boolean(title.trim());
    const hadDescription = Boolean(description.trim());
    const hadFavicon = Boolean(faviconUrl.trim());
    const hadPreview = Boolean(previewImageUrl.trim());

    if (!hadTitle) {
      setTitle(deriveReadableTitleFromUrl(parsed));
    }
    if (!hadFavicon) {
      setFaviconUrl(getOriginFaviconUrl(normalized));
    }

    if (isPrivateOrLocalHost(normalized)) {
      lastFetchedUrlRef.current = normalized;
      setAutofillStatus('Filled locally from URL');
      setTimeout(() => setAutofillStatus(null), 2500);
      return;
    }

    lastFetchedUrlRef.current = normalized;
    setIsFetchingPreview(true);
    const engine = getEngine();
    const canProxy = !isVault && usePreviewProxy && Boolean(engine.getAuthToken());
    setAutofillStatus(
      canProxy ? 'Fetching preview (direct, proxy fallback)…' : 'Fetching preview directly from site…',
    );
    const result = await fetchMetadataHybrid(normalized, {
      isVault,
      useProxy: canProxy,
      serverUrl: engine.getSyncServerUrl(),
      authToken: engine.getAuthToken(),
      timeoutMs: 4500,
    });
    setIsFetchingPreview(false);
    if (result.status === 'skipped') {
      setAutofillStatus('Filled locally from URL');
      setTimeout(() => setAutofillStatus(null), 2500);
      return;
    }
    if (result.status === 'failed') {
      setAutofillStatus(
        result.isCorsOrNetwork
          ? canProxy
            ? 'Filled from URL (site blocked preview fetch — save via extension for full metadata)'
            : 'Site blocks direct fetch — enable Preview Fetch Proxy in Settings or use the extension'
          : 'Filled from URL — use the extension to capture full metadata on this site',
      );
      setTimeout(() => setAutofillStatus(null), 5000);
      return;
    }

    const extracted = result.metadata;
    if (extracted.title && !hadTitle) {
      setTitle(extracted.title.slice(0, 512));
    }
    if (extracted.description && !hadDescription) {
      setDescription(extracted.description);
    }
    if (extracted.faviconUrl) {
      setFaviconUrl(extracted.faviconUrl);
    }
    if (extracted.previewImageUrl && !hadPreview) {
      setPreviewImageUrl(extracted.previewImageUrl);
      setFailedPreviewImg(null);
    }
    setAutofillStatus(
      result.source === 'proxy'
        ? 'Preview captured via stateless proxy'
        : 'Preview captured directly from site',
    );
    setTimeout(() => setAutofillStatus(null), 3000);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const finalUrl = normalizeUrlString(url);
      if (!finalUrl) return;
      let resolvedTitle = title.trim();
      if (!resolvedTitle) {
        try {
          resolvedTitle = deriveReadableTitleFromUrl(new URL(finalUrl));
        } catch {
          resolvedTitle = finalUrl;
        }
      }
      if (!resolvedTitle) return;
      if (isVault && !isVaultUnlocked) {
        setAutofillStatus('Unlock Private Vault before saving Vault items.');
        return;
      }

      const sanitizedFavicon = sanitizeFaviconUrl(faviconUrl, finalUrl);
      const safeFavicon = sanitizedFavicon || getOriginFaviconUrl(finalUrl);

      // Collect any uncommitted tags in newTagInput
      const finalTags = [...selectedTags];
      if (newTagInput.trim()) {
        const rawParts = newTagInput.split(/[\s,]+/);
        for (const part of rawParts) {
          const clean = part.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
          if (clean && !finalTags.includes(clean)) {
            finalTags.push(clean);
          }
        }
      }

      const payload = {
        url: finalUrl,
        title: resolvedTitle,
        description: description.trim(),
        notes: notes.trim(),
        tags: finalTags,
        collectionId: collectionId || null,
        isVault: Boolean(isVault),
        isFavorite: Boolean(isFavorite),
        isPinned: Boolean(isPinned),
        faviconUrl: safeFavicon,
        previewImageUrl: previewImageUrl.trim(),
      };

      if (bookmarkToEdit && onUpdate) {
        onUpdate(bookmarkToEdit.id, payload);
      } else {
        onAdd(payload);
      }

      onClose();
    } catch (err) {
      console.error('[AddBookmarkModal] Submit error:', err);
    }
  };

  const handleAddCustomTag = () => {
    const rawParts = newTagInput.split(/[\s,]+/);
    const newTags: string[] = [];
    for (const part of rawParts) {
      const clean = part.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
      if (clean && !selectedTags.includes(clean) && !newTags.includes(clean)) {
        newTags.push(clean);
      }
    }
    if (newTags.length > 0) {
      setSelectedTags([...selectedTags, ...newTags]);
      setNewTagInput('');
    }
  };

  const toggleTag = (tagName: string) => {
    if (selectedTags.includes(tagName)) {
      setSelectedTags(selectedTags.filter((t) => t !== tagName));
    } else {
      setSelectedTags([...selectedTags, tagName]);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(5, 7, 12, 0.8)',
        backdropFilter: 'blur(8px)',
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
          maxWidth: '520px',
          maxHeight: 'calc(100vh - 48px)',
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
            {bookmarkToEdit ? (
              <Pencil size={16} style={{ color: 'var(--accent)' }} />
            ) : (
              <Globe size={16} style={{ color: 'var(--accent)' }} />
            )}
            <span style={{ fontSize: '14.5px', fontWeight: 600 }}>
              {bookmarkToEdit ? 'Edit Bookmark' : 'Add Bookmark'}
            </span>
          </div>
          <button onClick={onClose} style={{ color: 'var(--text-muted)', padding: '4px' }}>
            <X size={16} />
          </button>
        </div>

        {/* Form Body */}
        <form
          onSubmit={handleSubmit}
          style={{
            padding: '18px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            overflowY: 'auto',
            minHeight: 0,
            flex: 1,
          }}
        >
          {/* Primary quick-add URL box */}
          <div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <input
                type="text"
                required
                autoFocus
                aria-label="Bookmark URL"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  if (!e.target.value.trim()) {
                    lastFetchedUrlRef.current = '';
                  }
                }}
                onPaste={(e) => {
                  const pasted = e.clipboardData?.getData('text')?.trim();
                  if (!pasted || bookmarkToEdit) return;
                  const normalized = normalizeUrlString(pasted);
                  if (normalized !== lastFetchedUrlRef.current && /^https?:\/\/.+\..+/i.test(normalized)) {
                    setTimeout(() => void handleAutofillFromUrl(normalized), 0);
                  }
                }}
                onBlur={() => {
                  const normalized = normalizeUrlString(url);
                  if (
                    url.trim() &&
                    normalized !== lastFetchedUrlRef.current &&
                    !bookmarkToEdit
                  ) {
                    void handleAutofillFromUrl(normalized);
                  }
                }}
                placeholder="Paste a URL (e.g. github.com/facebook/react)…"
                style={{
                  flex: 1,
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border-hover)',
                  fontSize: '13.5px',
                  color: 'var(--text-primary)',
                  outline: 'none',
                }}
              />
              <button
                type="button"
                onClick={() => void handleAutofillFromUrl()}
                disabled={!url.trim() || isFetchingPreview}
                title="Fetch title, description & preview directly from site (no proxy, zero-knowledge)"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  fontSize: '12px',
                  fontWeight: 500,
                  color: 'var(--text-secondary)',
                  cursor: !url.trim() || isFetchingPreview ? 'not-allowed' : 'pointer',
                  flexShrink: 0,
                }}
              >
                {isFetchingPreview ? (
                  <Loader2 size={13} className="animate-spin" style={{ color: 'var(--accent)' }} />
                ) : (
                  <Sparkles size={13} style={{ color: 'var(--accent)' }} />
                )}
                <span>{isFetchingPreview ? 'Fetching' : 'Fetch'}</span>
              </button>
            </div>
            {autofillStatus && (
              <div
                style={{
                  marginTop: '6px',
                  fontSize: '11px',
                  color: 'var(--text-muted)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                <CheckCircle size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <span>{autofillStatus}</span>
              </div>
            )}
          </div>

          {/* Compact live preview strip when metadata is available */}
          {!isAdvancedOpen && (title.trim() || description.trim() || previewImageUrl.trim()) && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
              }}
            >
              {previewImageUrl.trim() && failedPreviewImg !== previewImageUrl.trim() && !isVault && (
                <img
                  src={previewImageUrl.trim()}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={() => setFailedPreviewImg(previewImageUrl.trim())}
                  style={{
                    width: '68px',
                    height: '44px',
                    objectFit: 'cover',
                    borderRadius: '4px',
                    flexShrink: 0,
                    background: 'var(--bg-secondary)',
                  }}
                />
              )}
              <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: '2px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                  {faviconUrl && sanitizeFaviconUrl(faviconUrl, url) && !isVault && (
                    <img
                      src={sanitizeFaviconUrl(faviconUrl, url)}
                      alt=""
                      style={{ width: '13px', height: '13px', borderRadius: '2px', flexShrink: 0 }}
                      onError={() => setFaviconUrl('')}
                    />
                  )}
                  <span
                    style={{
                      fontSize: '12.5px',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {title.trim() || url.trim()}
                  </span>
                </div>
                {description.trim() && (
                  <p
                    style={{
                      margin: 0,
                      fontSize: '11.5px',
                      color: 'var(--text-secondary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {description.trim()}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Collapsible Advanced dropdown */}
          {(() => {
            const extraCount =
              (collectionId ? 1 : 0) +
              selectedTags.length +
              (notes.trim() ? 1 : 0) +
              (isPinned ? 1 : 0) +
              (isFavorite ? 1 : 0) +
              (isVault ? 1 : 0);
            return (
              <div
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-sm)',
                  background: isAdvancedOpen ? 'transparent' : 'var(--bg-secondary)',
                  overflow: 'hidden',
                  flexShrink: 0,
                }}
              >
                <button
                  type="button"
                  aria-expanded={isAdvancedOpen}
                  onClick={() => setIsAdvancedOpen((prev) => !prev)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 12px',
                    background: 'transparent',
                    color: 'var(--text-secondary)',
                    fontSize: '12px',
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    {isAdvancedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <span>Advanced options</span>
                    <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 400 }}>
                      (title, notes, collection, tags, vault)
                    </span>
                  </span>
                  {extraCount > 0 && (
                    <span
                      style={{
                        fontSize: '10.5px',
                        fontFamily: 'var(--font-mono)',
                        padding: '1px 6px',
                        borderRadius: '999px',
                        background: 'var(--accent-dim)',
                        color: 'var(--accent-text)',
                        fontWeight: 600,
                      }}
                    >
                      {extraCount}
                    </span>
                  )}
                </button>

                {isAdvancedOpen && (
                  <div
                    style={{
                      padding: '12px',
                      borderTop: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px',
                    }}
                  >
          {/* Title */}
          <div>
            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
              Title
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {faviconUrl && sanitizeFaviconUrl(faviconUrl, url) && (
                <img
                  src={sanitizeFaviconUrl(faviconUrl, url)}
                  alt=""
                  style={{ width: '16px', height: '16px', borderRadius: '3px', flexShrink: 0 }}
                  onError={() => setFaviconUrl('')}
                />
              )}
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Auto-filled from page or URL..."
                style={{
                  flex: 1,
                  padding: '8px 12px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  fontSize: '13px',
                  outline: 'none',
                }}
              />
            </div>
          </div>

          {/* Description */}
          <div>
            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
              Description
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Summary or excerpt..."
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                fontSize: '12.5px',
                resize: 'none',
                outline: 'none',
              }}
            />
          </div>

          {/* Private Notes */}
          <div>
            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
              Encrypted Private Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Personal notes (end-to-end encrypted)..."
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                fontSize: '12px',
                resize: 'none',
                outline: 'none',
                fontFamily: 'var(--font-mono)',
              }}
            />
          </div>

          {/* Collection & Flags Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
                Collection
              </label>
              <select
                value={collectionId || ''}
                onChange={(e) => setCollectionId(e.target.value || null)}
                style={{
                  width: '100%',
                  padding: '7px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  fontSize: '12.5px',
                  outline: 'none',
                }}
              >
                <option value="">No Collection</option>
                {collectionOptions.map(({ collection: c, depth }) => (
                  <option key={c.id} value={c.id}>
                    {`${'\u00A0\u00A0'.repeat(depth)}${depth > 0 ? '↳ ' : ''}${getCollectionSelectPrefix(c.icon)}${c.name}`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
                Flags & Vault
              </label>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  onClick={() => setIsPinned(!isPinned)}
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '4px',
                    padding: '7px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border)',
                    background: isPinned ? 'var(--amber-dim)' : 'var(--surface)',
                    color: isPinned ? 'var(--amber)' : 'var(--text-muted)',
                    fontSize: '11.5px',
                    fontWeight: 500,
                  }}
                >
                  <Pin size={12} fill={isPinned ? 'var(--amber)' : 'none'} />
                  <span>Pin</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsFavorite(!isFavorite)}
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '4px',
                    padding: '7px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border)',
                    background: isFavorite ? 'var(--rose-dim)' : 'var(--surface)',
                    color: isFavorite ? 'var(--rose)' : 'var(--text-muted)',
                    fontSize: '11.5px',
                    fontWeight: 500,
                  }}
                >
                  <Star size={12} fill={isFavorite ? 'var(--rose)' : 'none'} />
                  <span>Fav</span>
                </button>
                <button
                  type="button"
                  disabled={isVaultToggleLocked}
                  onClick={() => {
                    if (!isVaultUnlocked && !isVault) return;
                    setIsVault(!isVault);
                  }}
                  title={
                    isVaultToggleLocked
                      ? 'Unlock Private Vault first to store Vault items'
                      : 'Store in Private Vault'
                  }
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '4px',
                    padding: '7px',
                    borderRadius: 'var(--radius-sm)',
                    border: isVault ? '1px solid var(--amber)' : '1px solid var(--border)',
                    background: isVault ? 'var(--amber-dim)' : 'var(--surface)',
                    color: isVault ? 'var(--amber)' : 'var(--text-muted)',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    opacity: isVaultToggleLocked ? 0.5 : 1,
                    cursor: isVaultToggleLocked ? 'not-allowed' : 'pointer',
                  }}
                >
                  <Lock size={12} />
                  <span>Vault</span>
                </button>
              </div>
            </div>
          </div>

          {/* Tags */}
          <div>
            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
              Tags
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '8px' }}>
              {Array.from(new Set([...(tags || []).map((t) => t.name), ...(selectedTags || [])])).map((tagName) => {
                const isSelected = (selectedTags || []).includes(tagName);
                return (
                  <button
                    key={tagName}
                    type="button"
                    onClick={() => toggleTag(tagName)}
                    style={{
                      fontSize: '11px',
                      fontFamily: 'var(--font-mono)',
                      padding: '2px 7px',
                      borderRadius: 'var(--radius-sm)',
                      background: isSelected ? 'var(--accent)' : 'var(--surface)',
                      color: isSelected ? '#030712' : 'var(--text-secondary)',
                      border: isSelected ? '1px solid var(--accent)' : '1px solid var(--border)',
                      cursor: 'pointer',
                    }}
                  >
                    {tagName}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: '6px' }}>
              <input
                type="text"
                value={newTagInput}
                onChange={(e) => setNewTagInput(e.target.value)}
                placeholder="Add custom tag (e.g. tools, react)..."
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCustomTag();
                  }
                }}
                style={{
                  flex: 1,
                  padding: '6px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  fontSize: '12px',
                  outline: 'none',
                }}
              />
              <button
                type="button"
                onClick={handleAddCustomTag}
                style={{
                  padding: '6px 12px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  fontSize: '12px',
                  color: 'var(--text-secondary)',
                }}
              >
                Add
              </button>
            </div>
          </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Footer Actions */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: '8px',
              marginTop: '4px',
              paddingTop: '14px',
              borderTop: '1px solid var(--border)',
            }}
          >
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '7px 14px',
                borderRadius: 'var(--radius-sm)',
                color: 'var(--text-secondary)',
                fontSize: '13px',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              style={{
                padding: '7px 18px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--accent)',
                color: '#030712',
                fontSize: '13px',
                fontWeight: 600,
              }}
            >
              {bookmarkToEdit ? 'Save Changes' : 'Save Bookmark'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
