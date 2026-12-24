import React, { useState, useEffect, useMemo } from 'react';
import { X, Globe, Sparkles, Pin, Star, Lock, CheckCircle, Pencil } from 'lucide-react';
import type { Bookmark, Collection, Tag } from '@tessera/schemas';
import {
  buildCollectionTree,
  getCollectionSelectPrefix,
  getOriginFaviconUrl,
  isPrivateOrLocalHost,
  sanitizeFaviconUrl,
  type CollectionTreeNode,
} from '@tessera/core';

import { useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';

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

function parseDirectHtmlMetadata(
  html: string,
  baseUrl: string,
): { title: string; description: string; faviconUrl: string; previewImageUrl: string } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const getMeta = (selectors: string[]): string => {
    for (const sel of selectors) {
      const content = doc.querySelector(sel)?.getAttribute('content')?.trim();
      if (content) return content;
    }
    return '';
  };
  const resolveSafeHttp = (raw: string | null | undefined): string => {
    if (!raw) return '';
    try {
      const resolved = new URL(raw.trim(), baseUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
      if (isPrivateOrLocalHost(resolved.toString())) return '';
      return resolved.toString();
    } catch {
      return '';
    }
  };

  const title =
    getMeta(['meta[property="og:title"]', 'meta[name="twitter:title"]']) ||
    (doc.title || '').trim();
  const description = getMeta([
    'meta[property="og:description"]',
    'meta[name="twitter:description"]',
    'meta[name="description"]',
  ]).slice(0, 1000);
  const previewImageUrl = resolveSafeHttp(
    getMeta([
      'meta[property="og:image:secure_url"]',
      'meta[property="og:image"]',
      'meta[name="twitter:image:src"]',
      'meta[name="twitter:image"]',
    ]),
  );

  let faviconUrl = '';
  let bestScore = -1;
  const links = Array.from(
    doc.querySelectorAll(
      'link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]',
    ),
  );
  for (const link of links) {
    const href = resolveSafeHttp(link.getAttribute('href'));
    if (!href) continue;
    const rel = (link.getAttribute('rel') || '').toLowerCase();
    const type = (link.getAttribute('type') || '').toLowerCase();
    const sizes = (link.getAttribute('sizes') || '').toLowerCase();
    let score = 10;
    if (type.includes('svg') || /\.svg(\?|#|$)/i.test(href)) score = 500;
    else if (sizes === 'any') score = 400;
    else {
      for (const m of sizes.matchAll(/(\d+)x(\d+)/g)) {
        const area = Number(m[1]) * Number(m[2]);
        if (area > 0) score = Math.max(score, Math.min(399, Math.floor(Math.sqrt(area))));
      }
    }
    if (rel.includes('apple-touch-icon') && score < 120) score = 120;
    if (score > bestScore) {
      bestScore = score;
      faviconUrl = href;
    }
  }

  return { title, description, faviconUrl, previewImageUrl };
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
  const [autofillStatus, setAutofillStatus] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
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
      } else if (shareDraft && (shareDraft.url || shareDraft.title || shareDraft.text)) {
        setUrl(shareDraft.url || '');
        setTitle(shareDraft.title || '');
        setDescription(shareDraft.text || '');
        setNotes('');
        setFaviconUrl('');
        setPreviewImageUrl('');
        setSelectedTags([]);
        setCollectionId(null);
        setIsVault(defaultIsVault);
        setIsFavorite(false);
        setIsPinned(false);
      } else {
        setUrl('');
        setTitle('');
        setDescription('');
        setNotes('');
        setFaviconUrl('');
        setPreviewImageUrl('');
        setSelectedTags([]);
        setCollectionId(null);
        setIsVault(defaultIsVault);
        setIsFavorite(false);
        setIsPinned(false);
      }
      setAutofillStatus(null);
    }
  }, [isOpen, bookmarkToEdit, defaultIsVault, shareDraft]);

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
      setAutofillStatus('Filled locally from URL');
      setTimeout(() => setAutofillStatus(null), 2500);
      return;
    }

    setAutofillStatus('Fetching page metadata directly from site…');
    try {
      const response = await fetch(normalized, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) {
        setAutofillStatus('Filled from URL — use the extension to capture full metadata on this site');
        setTimeout(() => setAutofillStatus(null), 4000);
        return;
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/html')) {
        setAutofillStatus('Filled locally from URL');
        setTimeout(() => setAutofillStatus(null), 2500);
        return;
      }
      const html = (await response.text()).slice(0, 512 * 1024);
      const extracted = parseDirectHtmlMetadata(html, normalized);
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
      }
      setAutofillStatus('Captured page title, description & icon directly from site');
      setTimeout(() => setAutofillStatus(null), 3000);
    } catch {
      // Most websites block direct cross-origin browser fetch via CORS; extension bypasses CORS locally.
      setAutofillStatus(
        'Filled from URL (site blocks direct browser fetch — save via the extension for full metadata)',
      );
      setTimeout(() => setAutofillStatus(null), 4500);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const finalUrl = normalizeUrlString(url);
      if (!finalUrl || !title.trim()) return;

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
        title: title.trim(),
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
            padding: '20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            overflowY: 'auto',
            flex: 1,
          }}
        >
          {/* URL Input with Autofill button */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '5px' }}>
              <label style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)' }}>
                URL *
              </label>
              {autofillStatus && (
                <span style={{ fontSize: '11px', color: 'var(--accent)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <CheckCircle size={11} />
                  <span>{autofillStatus}</span>
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                type="text"
                required
                autoFocus
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onBlur={() => {
                  if (url && !title) handleAutofillFromUrl();
                }}
                placeholder="github.com/facebook/react or https://..."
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
              <button
                type="button"
                onClick={() => handleAutofillFromUrl()}
                disabled={!url.trim()}
                title="Derive title and favicon locally from the URL (no network request)"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '8px 12px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  fontSize: '12px',
                  fontWeight: 500,
                  color: 'var(--text-secondary)',
                  cursor: !url.trim() ? 'not-allowed' : 'pointer',
                }}
              >
                <Sparkles size={13} style={{ color: 'var(--accent)' }} />
                <span>Autofill from URL</span>
              </button>
            </div>
          </div>

          {/* Title */}
          <div>
            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
              Title *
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
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Title..."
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
                  onClick={() => setIsVault(!isVault)}
                  title="Store in Private Vault"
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
                    #{tagName}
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
