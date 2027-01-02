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
  Image as ImageIcon,
  FileText,
  StickyNote,
  Eye,
} from 'lucide-react';
import type { Bookmark, BookmarkKind, Collection, NoteTextFormat, Tag } from '@tessera/schemas';
import {
  buildCollectionTree,
  deriveFilenameOrNoteTitle,
  detectQuickAddKind,
  getCollectionSelectPrefix,
  getEffectiveBookmarkKind,
  getOriginFaviconUrl,
  isGifUrl,
  isPrivateOrLocalHost,
  isSafeEmbeddedImageDataUri,
  resolveGifDirectUrl,
  resolvePdfViewerTarget,
  sanitizeFaviconUrl,
  type CollectionTreeNode,
} from '@tessera/core';

import { getEngine, useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { fetchMetadataHybrid } from '../utils/metadata-proxy.js';
import { compressImageForE2ee } from '../utils/image-compress.js';
import { SafeMarkdownView } from './ItemViewerModal.js';
import { GifPreviewImage } from './GifPreviewImage.js';

export interface BookmarkFormPayload {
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
  kind?: BookmarkKind;
  textFormat?: NoteTextFormat;
  noteBody?: string;
  embeddedImage?: string;
  mimeType?: string;
  idempotencyKey?: string;
}

export interface AddBookmarkModalProps {
  isOpen?: boolean;
  onClose?: () => void;
  onAdd?: (bookmark: BookmarkFormPayload) => void;
  onUpdate?: (id: string, updates: BookmarkFormPayload) => void;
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

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${Math.round(bytes / 1024)} KB`;
}

export const AddBookmarkModal: React.FC<AddBookmarkModalProps> = (props) => {
  const storeIsOpen = useUIStore((s) => s.activeModal === 'add');
  const storeCloseModal = useUIStore((s) => s.closeModal);
  const storeBookmarkToEdit = useUIStore((s) => s.editingBookmark);
  const shareDraft = useUIStore((s) => s.shareDraft);
  const setShareDraft = useUIStore((s) => s.setShareDraft);
  const usePreviewProxy = useUIStore((s) => s.usePreviewProxy);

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

  const [kind, setKind] = useState<BookmarkKind>('link');
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [textFormat, setTextFormat] = useState<NoteTextFormat>('markdown');
  const [isNotePreview, setIsNotePreview] = useState(false);
  const [embeddedImage, setEmbeddedImage] = useState('');
  const [embeddedMeta, setEmbeddedMeta] = useState<{ mimeType: string; sizeLabel: string } | null>(null);
  const [isCompressingImage, setIsCompressingImage] = useState(false);
  const [mimeType, setMimeType] = useState('');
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
  const [formError, setFormError] = useState<string | null>(null);
  const lastFetchedUrlRef = useRef<string>('');
  const draftIdempotencyKeyRef = useRef<string>('');
  const isSubmittingRef = useRef<boolean>(false);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const [failedPreviewImg, setFailedPreviewImg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !isAdvancedOpen) return;
    const resize = (el: HTMLTextAreaElement | null, minPx: number, maxPx: number) => {
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${Math.min(maxPx, Math.max(minPx, el.scrollHeight + 2))}px`;
    };
    resize(descriptionRef.current, 84, 220);
    resize(notesRef.current, 84, 260);
  }, [isOpen, isAdvancedOpen, description, notes]);

  const isEditingVaultLocked = Boolean(bookmarkToEdit?.isVault) && !isVaultUnlocked;
  const isVaultToggleLocked = !isVaultUnlocked && !isVault;

  useEffect(() => {
    if (!isOpen) return;
    if (isEditingVaultLocked) {
      setKind('link');
      setUrl('');
      setTitle('');
      setDescription('');
      setNotes('');
      setNoteBody('');
      setEmbeddedImage('');
      setEmbeddedMeta(null);
      setMimeType('');
      setFaviconUrl('');
      setPreviewImageUrl('');
      setSelectedTags([]);
      setNewTagInput('');
      setCollectionId(null);
      setIsVault(false);
      setIsFavorite(false);
      setIsPinned(false);
      setAutofillStatus(null);
      setFormError(null);
      onClose();
      return;
    }
    if (bookmarkToEdit) {
      const effectiveKind = getEffectiveBookmarkKind(bookmarkToEdit);
      setKind(effectiveKind);
      setUrl(bookmarkToEdit.url || '');
      setTitle(bookmarkToEdit.title || '');
      setDescription(bookmarkToEdit.description || '');
      setNotes(bookmarkToEdit.notes || '');
      setNoteBody(bookmarkToEdit.noteBody || '');
      setTextFormat(bookmarkToEdit.textFormat || 'plain');
      setEmbeddedImage(isSafeEmbeddedImageDataUri(bookmarkToEdit.embeddedImage));
      setEmbeddedMeta(
        bookmarkToEdit.embeddedImage
          ? { mimeType: bookmarkToEdit.mimeType || 'image/webp', sizeLabel: 'Stored E2EE' }
          : null,
      );
      setMimeType(bookmarkToEdit.mimeType || '');
      setFaviconUrl(bookmarkToEdit.url ? sanitizeFaviconUrl(bookmarkToEdit.faviconUrl, bookmarkToEdit.url) : '');
      setPreviewImageUrl(bookmarkToEdit.previewImageUrl || '');
      setSelectedTags(bookmarkToEdit.tags || []);
      setCollectionId(bookmarkToEdit.collectionId || null);
      setIsVault(Boolean(bookmarkToEdit.isVault));
      setIsFavorite(Boolean(bookmarkToEdit.isFavorite));
      setIsPinned(Boolean(bookmarkToEdit.isPinned));
      setIsAdvancedOpen(true);
    } else if (shareDraft && (shareDraft.url || shareDraft.title || shareDraft.text)) {
      const detected = shareDraft.url ? detectQuickAddKind(shareDraft.url) : { kind: 'note' as const, textFormat: 'plain' as const };
      setKind(detected.kind);
      setUrl(shareDraft.url || '');
      setTitle(shareDraft.title || '');
      setDescription(shareDraft.url ? shareDraft.text || '' : '');
      setNotes('');
      setNoteBody(shareDraft.url ? '' : shareDraft.text || '');
      setTextFormat(detected.textFormat || 'markdown');
      setEmbeddedImage('');
      setEmbeddedMeta(null);
      setMimeType('');
      setFaviconUrl('');
      setPreviewImageUrl('');
      setSelectedTags([]);
      setCollectionId(null);
      setIsVault(isVaultUnlocked ? defaultIsVault : false);
      setIsFavorite(false);
      setIsPinned(false);
      setIsAdvancedOpen(Boolean(shareDraft.title || shareDraft.text));
    } else {
      setKind('link');
      setUrl('');
      setTitle('');
      setDescription('');
      setNotes('');
      setNoteBody('');
      setTextFormat('markdown');
      setEmbeddedImage('');
      setEmbeddedMeta(null);
      setMimeType('');
      setFaviconUrl('');
      setPreviewImageUrl('');
      setSelectedTags([]);
      setCollectionId(null);
      setIsVault(isVaultUnlocked ? defaultIsVault : false);
      setIsFavorite(false);
      setIsPinned(false);
      setIsAdvancedOpen(false);
    }
    setIsNotePreview(false);
    setAutofillStatus(null);
    setFormError(null);
    setIsFetchingPreview(false);
    setIsCompressingImage(false);
    setFailedPreviewImg(null);
    lastFetchedUrlRef.current = '';
    draftIdempotencyKeyRef.current = crypto.randomUUID();
    isSubmittingRef.current = false;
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

  const handleImageFile = async (file: File | Blob) => {
    setFormError(null);
    setIsCompressingImage(true);
    setAutofillStatus('Compressing image on-device for E2EE sync…');
    try {
      const compressed = await compressImageForE2ee(file);
      setKind('image');
      setEmbeddedImage(compressed.dataUri);
      setMimeType(compressed.mimeType);
      setEmbeddedMeta({
        mimeType: compressed.mimeType,
        sizeLabel: `${formatByteSize(compressed.approxBytes)} · ${compressed.width}×${compressed.height}`,
      });
      setFailedPreviewImg(null);
      if (!title.trim()) {
        const name = file instanceof File ? file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() : '';
        setTitle(name || `Image ${new Date().toLocaleDateString()}`);
      }
      setAutofillStatus('Image compressed locally (will be end-to-end encrypted)');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to process image';
      setFormError(msg);
      setAutofillStatus(null);
    } finally {
      setIsCompressingImage(false);
    }
  };

  const handleModalPaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (items) {
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void handleImageFile(blob);
            return;
          }
        }
      }
    }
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

    const detected = detectQuickAddKind(normalized);
    if (detected.kind === 'pdf') {
      setKind('pdf');
      setMimeType('application/pdf');
      if (!title.trim()) {
        setTitle(deriveFilenameOrNoteTitle({ kind: 'pdf', url: normalized }));
      }
      if (!faviconUrl.trim() && !isVault) {
        setFaviconUrl(getOriginFaviconUrl(normalized));
      }
      const pdfInfo = resolvePdfViewerTarget(normalized);
      setAutofillStatus(`${pdfInfo.label} detected — inline viewer ready`);
      return;
    }
    if (detected.kind === 'image') {
      const isGif = isGifUrl(normalized);
      const directPreview = isGif ? resolveGifDirectUrl(normalized) || normalized : normalized;
      setKind('image');
      if (isGif) setMimeType('image/gif');
      setPreviewImageUrl(directPreview);
      setFailedPreviewImg(null);
      if (!title.trim()) {
        setTitle(deriveFilenameOrNoteTitle({ kind: 'image', url: normalized }));
      }
      setAutofillStatus(isGif ? 'GIF link detected — auto-plays in viewport' : 'Image link detected');
      return;
    }

    const hadTitle = Boolean(title.trim());
    const hadDescription = Boolean(description.trim());
    const hadFavicon = Boolean(faviconUrl.trim());
    const hadPreview = Boolean(previewImageUrl.trim());

    if (!hadTitle) {
      setTitle(deriveReadableTitleFromUrl(parsed));
    }
    if (!hadFavicon && !isVault) {
      setFaviconUrl(getOriginFaviconUrl(normalized));
    }

    if (isPrivateOrLocalHost(normalized)) {
      lastFetchedUrlRef.current = normalized;
      setAutofillStatus('Filled locally from URL');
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
      return;
    }

    if (result.detectedKind === 'pdf') {
      setKind('pdf');
      setMimeType('application/pdf');
      if (result.metadata.title && !hadTitle) setTitle(result.metadata.title);
      setAutofillStatus('PDF document detected — inline viewer ready');
      return;
    }
    if (result.detectedKind === 'image') {
      const isGif =
        isGifUrl(normalized, result.contentType) ||
        isGifUrl(result.metadata.previewImageUrl, result.contentType);
      setKind('image');
      setMimeType(isGif ? 'image/gif' : result.contentType || 'image/*');
      setPreviewImageUrl(
        (isGif ? resolveGifDirectUrl(result.metadata.previewImageUrl || normalized) : '') ||
          result.metadata.previewImageUrl ||
          normalized,
      );
      setFailedPreviewImg(null);
      if (result.metadata.title && !hadTitle) setTitle(result.metadata.title);
      setAutofillStatus(isGif ? 'GIF link detected — auto-plays in viewport' : 'Image link detected');
      return;
    }

    const extracted = result.metadata;
    if (extracted.title && !hadTitle) setTitle(extracted.title.slice(0, 512));
    if (extracted.description && !hadDescription) setDescription(extracted.description);
    if (extracted.faviconUrl) setFaviconUrl(extracted.faviconUrl);
    if (extracted.previewImageUrl && !hadPreview) {
      setPreviewImageUrl(extracted.previewImageUrl);
      setFailedPreviewImg(null);
    }
    setAutofillStatus(
      result.source === 'proxy'
        ? 'Preview captured via stateless proxy'
        : 'Preview captured directly from site',
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    setFormError(null);

    if (isVault && !isVaultUnlocked) {
      setFormError('Unlock Private Vault before saving Vault items.');
      return;
    }

    let finalUrl = '';
    if (kind !== 'note') {
      finalUrl = url.trim() ? normalizeUrlString(url) : '';
      if ((kind === 'link' || kind === 'pdf') && !finalUrl) {
        setFormError(kind === 'pdf' ? 'Enter a valid PDF URL.' : 'Enter a valid URL.');
        return;
      }
      if (kind === 'image' && !finalUrl && !embeddedImage) {
        setFormError('Paste an image from your clipboard or enter an image URL.');
        return;
      }
      if (finalUrl) {
        try {
          const parsed = new URL(finalUrl);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            setFormError('Only http:// and https:// URLs are supported.');
            return;
          }
        } catch {
          setFormError('Please enter a valid http(s) URL.');
          return;
        }
      }
    } else if (!noteBody.trim() && !title.trim()) {
      setFormError('Write some text or Markdown to save a note.');
      return;
    }

    const resolvedTitle =
      title.trim() ||
      deriveFilenameOrNoteTitle({
        kind,
        url: finalUrl || undefined,
        noteBody: noteBody.trim() || undefined,
      });

    const sanitizedFavicon =
      kind === 'note' || !finalUrl
        ? ''
        : sanitizeFaviconUrl(faviconUrl, finalUrl) || getOriginFaviconUrl(finalUrl);

    const finalTags = [...selectedTags];
    if (newTagInput.trim()) {
      for (const part of newTagInput.split(/[\s,]+/)) {
        const clean = part.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
        if (clean && !finalTags.includes(clean)) finalTags.push(clean);
      }
    }

    const resolvedGifPreview =
      kind === 'image' && !embeddedImage && finalUrl && isGifUrl(finalUrl, mimeType)
        ? resolveGifDirectUrl(finalUrl) || finalUrl
        : '';
    const resolvedPreviewImageUrl =
      kind === 'image' && !embeddedImage
        ? resolvedGifPreview || finalUrl
        : previewImageUrl.trim();
    const resolvedImageMime =
      kind === 'image'
        ? isGifUrl(embeddedImage || finalUrl, mimeType)
          ? 'image/gif'
          : embeddedImage
            ? mimeType || 'image/webp'
            : mimeType || undefined
        : undefined;

    const payload: BookmarkFormPayload = {
      url: finalUrl,
      title: resolvedTitle,
      description: description.trim(),
      notes: notes.trim(),
      tags: finalTags,
      collectionId: collectionId || null,
      isVault: Boolean(isVault),
      isFavorite: Boolean(isFavorite),
      isPinned: Boolean(isPinned),
      faviconUrl: sanitizedFavicon,
      previewImageUrl: resolvedPreviewImageUrl,
      kind,
      ...(kind === 'note' ? { textFormat, noteBody } : {}),
      ...(kind === 'image' && embeddedImage ? { embeddedImage } : {}),
      ...(resolvedImageMime ? { mimeType: resolvedImageMime } : {}),
      ...(kind === 'pdf' ? { mimeType: 'application/pdf' } : {}),
    };

    isSubmittingRef.current = true;
    if (bookmarkToEdit && onUpdate) {
      onUpdate(bookmarkToEdit.id, payload);
    } else {
      onAdd({
        ...payload,
        idempotencyKey: draftIdempotencyKeyRef.current || crypto.randomUUID(),
      });
    }
    onClose();
  };

  const handleAddCustomTag = () => {
    const newTags: string[] = [];
    for (const part of newTagInput.split(/[\s,]+/)) {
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
    setSelectedTags(
      selectedTags.includes(tagName)
        ? selectedTags.filter((t) => t !== tagName)
        : [...selectedTags, tagName],
    );
  };

  const resolvedPdf = kind === 'pdf' && url.trim() ? resolvePdfViewerTarget(normalizeUrlString(url)) : null;
  const normalizedImageInput = kind === 'image' && url.trim() ? normalizeUrlString(url) : '';
  const activeImagePreview =
    embeddedImage ||
    (normalizedImageInput && isGifUrl(normalizedImageInput, mimeType)
      ? resolveGifDirectUrl(normalizedImageInput) || normalizedImageInput
      : normalizedImageInput);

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
        onPaste={handleModalPaste}
        style={{
          background: 'var(--surface-elevated)',
          border: '1px solid var(--border-hover)',
          borderRadius: 'var(--radius-lg)',
          width: '100%',
          maxWidth: '540px',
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
            padding: '15px 20px',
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
              {bookmarkToEdit ? 'Edit Item' : 'Add to Tessera'}
            </span>
          </div>
          <button type="button" onClick={onClose} style={{ color: 'var(--text-muted)', padding: '4px' }}>
            <X size={16} />
          </button>
        </div>

        {/* Form Body */}
        <form
          onSubmit={handleSubmit}
          style={{
            padding: '16px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            overflowY: 'auto',
            minHeight: 0,
            flex: 1,
          }}
        >
          {/* Compact type switcher */}
          <div
            role="tablist"
            aria-label="Item type"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              gap: '4px',
              padding: '3px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border)',
              flexShrink: 0,
            }}
          >
            {(
              [
                { id: 'link', label: 'Link', icon: <Globe size={13} /> },
                { id: 'note', label: 'Note', icon: <StickyNote size={13} /> },
                { id: 'image', label: 'Image', icon: <ImageIcon size={13} /> },
                { id: 'pdf', label: 'PDF', icon: <FileText size={13} /> },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={kind === opt.id}
                onClick={() => {
                  setKind(opt.id);
                  setFormError(null);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  padding: '6px 8px',
                  borderRadius: '4px',
                  fontSize: '12px',
                  fontWeight: 500,
                  background: kind === opt.id ? 'var(--surface-active)' : 'transparent',
                  color: kind === opt.id ? 'var(--text-primary)' : 'var(--text-muted)',
                  border: kind === opt.id ? '1px solid var(--border-hover)' : '1px solid transparent',
                  cursor: 'pointer',
                }}
              >
                {opt.icon}
                <span>{opt.label}</span>
              </button>
            ))}
          </div>

          {/* Link / PDF input */}
          {(kind === 'link' || kind === 'pdf') && (
            <div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <input
                  type="text"
                  autoFocus
                  aria-label={kind === 'pdf' ? 'PDF URL' : 'Bookmark URL'}
                  value={url}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setUrl(nextVal);
                    setFormError(null);
                    if (!nextVal.trim()) lastFetchedUrlRef.current = '';
                  }}
                  onPaste={(e) => {
                    if (bookmarkToEdit) return;
                    const pasted = e.clipboardData?.getData('text')?.trim();
                    if (!pasted) return;
                    const detected = detectQuickAddKind(pasted);
                    if (detected.kind === 'note') {
                      e.preventDefault();
                      setKind('note');
                      setNoteBody(pasted);
                      setTextFormat(detected.textFormat || 'plain');
                      setUrl('');
                      setAutofillStatus(
                        detected.textFormat === 'markdown'
                          ? 'Detected Markdown note'
                          : 'Detected text note',
                      );
                      return;
                    }
                    if (detected.normalizedUrl && detected.normalizedUrl !== lastFetchedUrlRef.current) {
                      setTimeout(() => void handleAutofillFromUrl(detected.normalizedUrl), 0);
                    }
                  }}
                  onBlur={() => {
                    const normalized = normalizeUrlString(url);
                    if (url.trim() && normalized !== lastFetchedUrlRef.current && !bookmarkToEdit) {
                      void handleAutofillFromUrl(normalized);
                    }
                  }}
                  placeholder={
                    kind === 'pdf'
                      ? 'Paste any PDF link (.pdf, arXiv, Drive, Dropbox, GitHub)…'
                      : 'Paste a URL, PDF, image/GIF link, write a note, or Ctrl+V an image…'
                  }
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
                {kind === 'link' && (
                  <button
                    type="button"
                    onClick={() => void handleAutofillFromUrl()}
                    disabled={!url.trim() || isFetchingPreview}
                    title="Fetch title, description & preview"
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
                )}
              </div>
              {resolvedPdf && (
                <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--accent-text)' }}>
                  {resolvedPdf.label} · Inline viewer ready
                </div>
              )}
            </div>
          )}

          {/* Note (Plain Text & Markdown) editor */}
          {kind === 'note' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flexShrink: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <div
                  role="group"
                  aria-label="Note format"
                  style={{
                    display: 'inline-flex',
                    padding: '2px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border)',
                  }}
                >
                  {(['plain', 'markdown'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      aria-pressed={textFormat === fmt}
                      onClick={() => {
                        setTextFormat(fmt);
                        if (fmt === 'plain') setIsNotePreview(false);
                      }}
                      style={{
                        padding: '3px 9px',
                        borderRadius: '4px',
                        fontSize: '11.5px',
                        fontWeight: 500,
                        background: textFormat === fmt ? 'var(--surface-active)' : 'transparent',
                        color: textFormat === fmt ? 'var(--text-primary)' : 'var(--text-muted)',
                        cursor: 'pointer',
                      }}
                    >
                      {fmt === 'plain' ? 'Plain Text' : 'Markdown'}
                    </button>
                  ))}
                </div>
                {textFormat === 'markdown' && (
                  <button
                    type="button"
                    onClick={() => setIsNotePreview((p) => !p)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '4px 9px',
                      borderRadius: 'var(--radius-sm)',
                      background: isNotePreview ? 'var(--accent-dim)' : 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: isNotePreview ? 'var(--accent-text)' : 'var(--text-secondary)',
                      fontSize: '11.5px',
                      cursor: 'pointer',
                    }}
                  >
                    <Eye size={12} />
                    <span>{isNotePreview ? 'Edit' : 'Preview'}</span>
                  </button>
                )}
              </div>

              {isNotePreview && textFormat === 'markdown' ? (
                <div
                  style={{
                    minHeight: '140px',
                    maxHeight: '280px',
                    overflowY: 'auto',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                  }}
                >
                  {noteBody.trim() ? (
                    <SafeMarkdownView source={noteBody} />
                  ) : (
                    <span style={{ color: 'var(--text-muted)', fontSize: '12.5px' }}>
                      Nothing to preview yet.
                    </span>
                  )}
                </div>
              ) : (
                <textarea
                  autoFocus
                  rows={6}
                  aria-label="Note content"
                  value={noteBody}
                  onChange={(e) => {
                    setNoteBody(e.target.value);
                    setFormError(null);
                  }}
                  placeholder={
                    textFormat === 'markdown'
                      ? '# Heading\n\nWrite Markdown notes (end-to-end encrypted)…'
                      : 'Write a note (end-to-end encrypted)…'
                  }
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface)',
                    border: '1px solid var(--border-hover)',
                    fontSize: '13px',
                    lineHeight: 1.55,
                    fontFamily: textFormat === 'markdown' ? 'var(--font-mono)' : 'var(--font-sans)',
                    color: 'var(--text-primary)',
                    resize: 'vertical',
                    outline: 'none',
                  }}
                />
              )}
            </div>
          )}

          {/* Image link / clipboard paste / drop zone */}
          {kind === 'image' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', flexShrink: 0 }}>
              <input
                type="text"
                aria-label="Image URL"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setFormError(null);
                }}
                placeholder="Paste an image or GIF URL (https://…/anim.gif, Giphy, Tenor) or Ctrl+V…"
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border-hover)',
                  fontSize: '13px',
                  color: 'var(--text-primary)',
                  outline: 'none',
                }}
              />

              <div
                style={{
                  padding: '14px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1.5px dashed var(--border-hover)',
                  background: 'var(--bg-secondary)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  textAlign: 'center',
                }}
              >
                {activeImagePreview && failedPreviewImg !== activeImagePreview ? (
                  isGifUrl(activeImagePreview, mimeType) ? (
                    <GifPreviewImage
                      src={activeImagePreview}
                      alt="Selected GIF preview"
                      forcePlay
                      onError={() => setFailedPreviewImg(activeImagePreview)}
                      containerStyle={{
                        width: 'auto',
                        height: 'auto',
                        maxWidth: '100%',
                        borderRadius: '4px',
                      }}
                      style={{
                        width: 'auto',
                        height: 'auto',
                        maxWidth: '100%',
                        maxHeight: '180px',
                        objectFit: 'contain',
                        borderRadius: '4px',
                      }}
                    />
                  ) : (
                    <img
                      src={activeImagePreview}
                      alt="Selected preview"
                      referrerPolicy="no-referrer"
                      onError={() => setFailedPreviewImg(activeImagePreview)}
                      style={{
                        maxWidth: '100%',
                        maxHeight: '180px',
                        objectFit: 'contain',
                        borderRadius: '4px',
                      }}
                    />
                  )
                ) : (
                  <ImageIcon size={18} style={{ color: 'var(--text-muted)' }} />
                )}
                <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                  {isCompressingImage
                    ? 'Compressing image locally…'
                    : embeddedMeta
                      ? `${embeddedMeta.mimeType} · ${embeddedMeta.sizeLabel} · E2EE`
                      : 'Press Ctrl+V to paste an image from your clipboard, or enter an image URL above'}
                </div>
                {embeddedImage && (
                  <button
                    type="button"
                    onClick={() => {
                      setEmbeddedImage('');
                      setEmbeddedMeta(null);
                    }}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 'var(--radius-sm)',
                      color: 'var(--text-muted)',
                      fontSize: '11.5px',
                      cursor: 'pointer',
                    }}
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Status & Error feedback */}
          {autofillStatus && !formError && (
            <div
              style={{
                fontSize: '11px',
                color: 'var(--text-muted)',
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                flexShrink: 0,
              }}
            >
              <CheckCircle size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <span>{autofillStatus}</span>
            </div>
          )}
          {formError && (
            <div
              role="alert"
              style={{
                padding: '7px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(239, 68, 68, 0.14)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                color: '#fca5a5',
                fontSize: '11.5px',
                flexShrink: 0,
              }}
            >
              {formError}
            </div>
          )}

          {/* Compact preview strip for link mode */}
          {kind === 'link' && !isAdvancedOpen && (title.trim() || description.trim() || previewImageUrl.trim()) && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                flexShrink: 0,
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
                  (title, notes, folder, tags, vault)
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
                <div>
                  <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
                    Title
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Auto-filled from content or URL..."
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      fontSize: '13px',
                      outline: 'none',
                    }}
                  />
                </div>

                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '5px' }}>
                    <label
                      htmlFor="bookmark-description-input"
                      style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)' }}
                    >
                      Description
                    </label>
                    {description.length > 0 && (
                      <span style={{ fontSize: '10.5px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                        {description.length} chars
                      </span>
                    )}
                  </div>
                  <textarea
                    ref={descriptionRef}
                    id="bookmark-description-input"
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Summary or excerpt..."
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      minHeight: '84px',
                      maxHeight: '220px',
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                      fontSize: '13px',
                      lineHeight: 1.55,
                      resize: 'vertical',
                      overflowY: 'auto',
                      outline: 'none',
                    }}
                  />
                </div>

                <div>
                  <label
                    htmlFor="bookmark-notes-input"
                    style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}
                  >
                    Encrypted Private Notes
                  </label>
                  <textarea
                    ref={notesRef}
                    id="bookmark-notes-input"
                    rows={3}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Personal notes (end-to-end encrypted)..."
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      minHeight: '84px',
                      maxHeight: '260px',
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                      fontSize: '12.5px',
                      lineHeight: 1.55,
                      resize: 'vertical',
                      overflowY: 'auto',
                      outline: 'none',
                      fontFamily: 'var(--font-mono)',
                    }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
                      Folder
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
                      <option value="">No Folder</option>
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

          {/* Footer Actions */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: '8px',
              marginTop: '4px',
              paddingTop: '12px',
              borderTop: '1px solid var(--border)',
              flexShrink: 0,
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
              disabled={isCompressingImage}
              style={{
                padding: '7px 18px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--accent)',
                color: '#030712',
                fontSize: '13px',
                fontWeight: 600,
                opacity: isCompressingImage ? 0.6 : 1,
              }}
            >
              {bookmarkToEdit ? 'Save Changes' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
