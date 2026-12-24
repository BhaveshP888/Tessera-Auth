import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FolderPlus,
  Globe,
  Loader2,
  Lock,
  Pin,
  Plus,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import {
  buildCollectionTree,
  getCollectionSelectPrefix,
  getOriginFaviconUrl,
  sanitizeFaviconUrl,
  type CollectionTreeNode,
} from '@tessera/core';
import type { Bookmark, CreateBookmarkInput } from '@tessera/schemas';

import { CollectionIconPicker } from './CollectionIcon.js';

import {
  deriveLocalPageMetadata,
  shouldApplyAutofillTitle,
  validateHttpUrl,
} from '../shared/url-match.js';
import { useExtensionStore } from '../shared/useExtensionStore.js';

export interface BookmarkFormProps {
  initialUrl?: string;
  initialTitle?: string;
  initialDescription?: string;
  initialFaviconUrl?: string;
  initialPreviewImageUrl?: string;
  initialNotes?: string;
  editingBookmark?: Bookmark | null;
  defaultIsVault?: boolean;
  onSaved?: (bookmark: Bookmark) => void;
  onCancel?: () => void;
  onRequestVaultUnlock?: () => void;
}

function parseTagTokens(raw: string, existing: readonly string[]): string[] {
  const next = [...existing];
  const parts = raw.split(/[\s,]+/);
  for (const part of parts) {
    const cleaned = part
      .trim()
      .toLowerCase()
      .replace(/^#+/, '')
      .replace(/[^a-z0-9-_]/g, '');
    if (cleaned && !next.includes(cleaned)) {
      next.push(cleaned);
    }
  }
  return next;
}

export const BookmarkForm: React.FC<BookmarkFormProps> = ({
  initialUrl = '',
  initialTitle = '',
  initialDescription = '',
  initialFaviconUrl = '',
  initialPreviewImageUrl = '',
  initialNotes = '',
  editingBookmark = null,
  defaultIsVault = false,
  onSaved,
  onCancel,
  onRequestVaultUnlock,
}) => {
  const collections = useExtensionStore((s) => s.collections);
  const libraryTags = useExtensionStore((s) => s.tags);
  const isVaultUnlocked = useExtensionStore((s) => s.isVaultUnlocked);
  const addBookmark = useExtensionStore((s) => s.addBookmark);
  const updateBookmark = useExtensionStore((s) => s.updateBookmark);
  const addCollection = useExtensionStore((s) => s.addCollection);

  const [url, setUrl] = useState(editingBookmark?.url ?? initialUrl);
  const [title, setTitle] = useState(editingBookmark?.title ?? initialTitle);
  const [isTitleEdited, setIsTitleEdited] = useState(false);
  const lastAutofillTitleRef = useRef<string | null>(null);
  const [description, setDescription] = useState(
    editingBookmark?.description ?? initialDescription,
  );
  const [isDescriptionOpen, setIsDescriptionOpen] = useState(
    Boolean(editingBookmark?.description || initialDescription),
  );
  const [notes, setNotes] = useState(editingBookmark?.notes ?? initialNotes);
  const [faviconUrl, setFaviconUrl] = useState(
    editingBookmark?.faviconUrl ?? initialFaviconUrl,
  );
  const [previewImageUrl, setPreviewImageUrl] = useState(
    editingBookmark?.previewImageUrl ?? initialPreviewImageUrl,
  );
  const [collectionId, setCollectionId] = useState<string | null>(
    editingBookmark?.collectionId ?? null,
  );
  const [selectedTags, setSelectedTags] = useState<string[]>(editingBookmark?.tags ?? []);
  const [tagInput, setTagInput] = useState('');
  const [isFavorite, setIsFavorite] = useState(Boolean(editingBookmark?.isFavorite));
  const [isPinned, setIsPinned] = useState(Boolean(editingBookmark?.isPinned));

  const [isCreatingCollection, setIsCreatingCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [newCollectionParentId, setNewCollectionParentId] = useState('');
  const [newCollectionIcon, setNewCollectionIcon] = useState('');
  const [newCollectionColor, setNewCollectionColor] = useState('#38bdf8');
  const [isSavingCollection, setIsSavingCollection] = useState(false);

  const flatCollectionOptions = useMemo(() => {
    const flat: CollectionTreeNode[] = [];
    const visit = (nodes: CollectionTreeNode[]) => {
      for (const node of nodes) {
        flat.push(node);
        visit(node.children);
      }
    };
    visit(buildCollectionTree(collections));
    return flat;
  }, [collections]);

  const [metadataMessage, setMetadataMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const urlId = useId();
  const titleId = useId();
  const descriptionId = useId();
  const collectionIdInput = useId();
  const newCollectionId = useId();
  const tagsId = useId();
  const notesId = useId();

  useEffect(() => {
    if (editingBookmark) {
      setUrl(editingBookmark.url);
      setTitle(editingBookmark.title);
      setDescription(editingBookmark.description);
      setIsDescriptionOpen(Boolean(editingBookmark.description));
      setNotes(editingBookmark.notes);
      setFaviconUrl(sanitizeFaviconUrl(editingBookmark.faviconUrl, editingBookmark.url));
      setPreviewImageUrl(editingBookmark.previewImageUrl);
      setCollectionId(editingBookmark.collectionId);
      setSelectedTags(editingBookmark.tags);
      setIsFavorite(editingBookmark.isFavorite);
      setIsPinned(editingBookmark.isPinned);
    } else {
      setUrl(initialUrl);
      setTitle(initialTitle);
      setDescription(initialDescription);
      setIsDescriptionOpen(Boolean(initialDescription));
      setNotes(initialNotes);
      setFaviconUrl(sanitizeFaviconUrl(initialFaviconUrl, initialUrl));
      setPreviewImageUrl(initialPreviewImageUrl);
      setCollectionId(null);
      setSelectedTags([]);
      setIsFavorite(false);
      setIsPinned(false);
    }
    setIsTitleEdited(false);
    lastAutofillTitleRef.current = null;
    setTagInput('');
    setErrorMessage(null);
    setMetadataMessage(null);
  }, [
    editingBookmark,
    initialUrl,
    initialTitle,
    initialDescription,
    initialFaviconUrl,
    initialPreviewImageUrl,
    initialNotes,
  ]);

  const sanitizedFavicon = sanitizeFaviconUrl(faviconUrl, url);
  const safeFaviconPreview = sanitizedFavicon ? validateHttpUrl(sanitizedFavicon) : null;

  const handleAutofillFromUrl = () => {
    setErrorMessage(null);
    setMetadataMessage(null);

    const res = deriveLocalPageMetadata(url);
    if (!res.success || !res.metadata) {
      setErrorMessage(res.error ?? 'Enter a valid http:// or https:// URL before autofilling.');
      return;
    }

    const currentSafeUrl = validateHttpUrl(url);
    const initialSafeUrl = validateHttpUrl(initialUrl);
    const urlChanged =
      (currentSafeUrl ?? url.trim()) !== (initialSafeUrl ?? initialUrl.trim());
    const nextTitle = res.metadata.title;

    setUrl(res.metadata.url);
    if (
      nextTitle &&
      shouldApplyAutofillTitle({
        currentTitle: title,
        initialTitle,
        lastAutofillTitle: lastAutofillTitleRef.current,
        urlChanged,
        titleEdited: isTitleEdited,
      })
    ) {
      setTitle(nextTitle);
      lastAutofillTitleRef.current = nextTitle;
    }
    if (!faviconUrl.trim() && res.metadata.faviconUrl) {
      setFaviconUrl(res.metadata.faviconUrl);
    }
    setMetadataMessage('Filled locally from URL.');
  };

  const handleCreateCollection = async () => {
    if (isSavingCollection) return;
    setErrorMessage(null);
    const trimmed = newCollectionName.trim();
    if (!trimmed) {
      setErrorMessage('Collection name cannot be empty.');
      return;
    }

    setIsSavingCollection(true);
    try {
      const res = await addCollection(
        trimmed,
        newCollectionColor,
        newCollectionParentId || null,
        undefined,
        newCollectionIcon || undefined,
        newCollectionColor,
      );
      if (res.success && res.collection) {
        setCollectionId(res.collection.id);
        setNewCollectionName('');
        setNewCollectionParentId('');
        setNewCollectionIcon('');
        setIsCreatingCollection(false);
      } else {
        setErrorMessage(res.error ?? 'Failed to create collection.');
      }
    } finally {
      setIsSavingCollection(false);
    }
  };

  const handleTagInputChange = (value: string) => {
    if (value.includes(',')) {
      const segments = value.split(',');
      const trailing = segments.pop() ?? '';
      const completed = segments.join(',');
      if (completed.trim()) {
        setSelectedTags((prev) => parseTagTokens(completed, prev));
      }
      setTagInput(trailing);
      return;
    }
    setTagInput(value);
  };

  const commitPendingTag = () => {
    if (!tagInput.trim()) return;
    setSelectedTags((prev) => parseTagTokens(tagInput, prev));
    setTagInput('');
  };

  const removeTag = (tagToRemove: string) => {
    setSelectedTags((prev) => prev.filter((t) => t !== tagToRemove));
  };

  const toggleSuggestedTag = (tagName: string) => {
    setSelectedTags((prev) =>
      prev.includes(tagName) ? prev.filter((t) => t !== tagName) : [...prev, tagName],
    );
  };

  const saveBookmark = async (targetVault: boolean) => {
    if (isSubmitting) return;
    setErrorMessage(null);

    if (targetVault && !isVaultUnlocked) {
      if (onRequestVaultUnlock) {
        onRequestVaultUnlock();
      } else {
        setErrorMessage('Unlock Private Vault before saving to Vault.');
      }
      return;
    }

    const safeUrl = validateHttpUrl(url);
    if (!safeUrl) {
      setErrorMessage('Please enter a valid http:// or https:// URL.');
      return;
    }

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setErrorMessage('Title is required.');
      return;
    }

    const finalTags = tagInput.trim() ? parseTagTokens(tagInput, selectedTags) : selectedTags;
    const sanitizedFaviconValue = sanitizeFaviconUrl(faviconUrl, safeUrl);
    const safeFavicon = sanitizedFaviconValue
      ? (validateHttpUrl(sanitizedFaviconValue) ?? getOriginFaviconUrl(safeUrl))
      : getOriginFaviconUrl(safeUrl);
    const safePreview = previewImageUrl.trim() ? (validateHttpUrl(previewImageUrl) ?? '') : '';

    const payload: CreateBookmarkInput = {
      url: safeUrl,
      title: trimmedTitle,
      description: description.trim(),
      notes: notes.trim(),
      tags: finalTags,
      collectionId: collectionId ?? null,
      isVault: targetVault,
      isFavorite,
      isPinned,
      faviconUrl: safeFavicon,
      previewImageUrl: safePreview,
    };

    setIsSubmitting(true);
    try {
      const res = editingBookmark
        ? await updateBookmark(editingBookmark.id, payload)
        : await addBookmark(payload);

      if (res.success && res.bookmark) {
        setTagInput('');
        onSaved?.(res.bookmark);
      } else {
        setErrorMessage(res.error ?? 'Failed to save bookmark.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const targetVault = editingBookmark ? editingBookmark.isVault : defaultIsVault;
    void saveBookmark(targetVault);
  };

  const suggestedTags = libraryTags
    .map((t) => t.name)
    .filter((name) => !selectedTags.includes(name))
    .slice(0, 8);

  return (
    <form
      onSubmit={handleFormSubmit}
      className="animate-fade"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        width: '100%',
      }}
    >
      {errorMessage && (
        <div role="alert" className="tessera-alert tessera-alert-danger">
          <AlertCircle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* URL + local autofill */}
      <div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '5px',
          }}
        >
          <label htmlFor={urlId} className="tessera-label" style={{ marginBottom: 0 }}>
            URL *
          </label>
          {metadataMessage && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                fontSize: '10.5px',
                color: 'var(--success-text)',
              }}
            >
              <CheckCircle2 size={11} />
              <span>{metadataMessage}</span>
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: '6px' }}>
          <input
            id={urlId}
            type="text"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/article"
            className="tessera-input"
            style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: '12px' }}
          />
          <button
            type="button"
            onClick={handleAutofillFromUrl}
            disabled={isSubmitting || !url.trim()}
            className="tessera-btn tessera-btn-secondary"
            style={{ padding: '7px 9px', fontSize: '11.5px', flexShrink: 0 }}
            title="Derive title and favicon locally from the URL (no network request)"
          >
            <Sparkles size={12} />
            <span>Autofill from URL</span>
          </button>
        </div>
      </div>

      {/* Title */}
      <div>
        <label htmlFor={titleId} className="tessera-label">
          Title *
        </label>
        <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
          <div
            style={{
              width: '26px',
              height: '26px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            {safeFaviconPreview ? (
              <img
                src={safeFaviconPreview}
                alt=""
                style={{ width: '14px', height: '14px', borderRadius: '2px' }}
                onError={() => setFaviconUrl('')}
              />
            ) : (
              <Globe size={13} style={{ color: 'var(--text-muted)' }} />
            )}
          </div>
          <input
            id={titleId}
            type="text"
            required
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setIsTitleEdited(true);
            }}
            placeholder="Bookmark title"
            className="tessera-input"
          />
        </div>
      </div>

      {/* Expandable Description */}
      <div>
        <button
          type="button"
          onClick={() => setIsDescriptionOpen((prev) => !prev)}
          aria-expanded={isDescriptionOpen}
          className="tessera-btn tessera-btn-ghost"
          style={{
            padding: '3px 6px',
            fontSize: '11px',
            color: 'var(--text-secondary)',
            marginLeft: '-6px',
          }}
        >
          {isDescriptionOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          <span>{isDescriptionOpen ? 'Hide Description' : 'Add Description'}</span>
        </button>

        {isDescriptionOpen && (
          <div style={{ marginTop: '5px' }}>
            <label htmlFor={descriptionId} className="tessera-label">
              Description
            </label>
            <textarea
              id={descriptionId}
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Page summary or excerpt..."
              className="tessera-textarea"
            />
          </div>
        )}
      </div>

      {/* Collection + Inline New Collection */}
      <div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '5px',
          }}
        >
          <label htmlFor={collectionIdInput} className="tessera-label" style={{ marginBottom: 0 }}>
            Collection
          </label>
          {!isCreatingCollection && (
            <button
              type="button"
              onClick={() => setIsCreatingCollection(true)}
              className="tessera-btn tessera-btn-ghost"
              style={{ padding: '2px 6px', fontSize: '11px', color: 'var(--text-secondary)' }}
            >
              <FolderPlus size={11} />
              <span>+ New Collection</span>
            </button>
          )}
        </div>

        <select
          id={collectionIdInput}
          value={collectionId ?? ''}
          onChange={(e) => setCollectionId(e.target.value || null)}
          className="tessera-select"
        >
          <option value="">No Collection</option>
          {flatCollectionOptions.map(({ collection: c, depth }) => (
            <option key={c.id} value={c.id}>
              {`${'\u00A0\u00A0'.repeat(depth)}${depth > 0 ? '↳ ' : ''}${getCollectionSelectPrefix(c.icon)}${c.name}`}
            </option>
          ))}
        </select>

        {isCreatingCollection && (
          <div
            className="animate-fade"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              marginTop: '6px',
            }}
          >
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              <label htmlFor={newCollectionId} className="tessera-label" style={{ position: 'absolute', left: '-9999px' }}>
                New collection name
              </label>
              <input
                id={newCollectionId}
                type="text"
                autoFocus
                value={newCollectionName}
                onChange={(e) => setNewCollectionName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleCreateCollection();
                  }
                }}
                placeholder={newCollectionParentId ? 'New subcollection name...' : 'New collection name...'}
                className="tessera-input"
                style={{ flex: 1, minWidth: 0 }}
              />
              <button
                type="button"
                disabled={isSavingCollection}
                onClick={() => void handleCreateCollection()}
                className="tessera-btn tessera-btn-primary"
                style={{ padding: '7px 10px', fontSize: '11.5px' }}
              >
                {isSavingCollection ? '...' : 'Create'}
              </button>
              <button
                type="button"
                disabled={isSavingCollection}
                onClick={() => {
                  setIsCreatingCollection(false);
                  setNewCollectionName('');
                  setNewCollectionParentId('');
                  setNewCollectionIcon('');
                }}
                className="tessera-btn tessera-btn-ghost"
                style={{ padding: '7px 8px', fontSize: '11.5px' }}
              >
                Cancel
              </button>
            </div>
            <select
              aria-label="Parent collection"
              value={newCollectionParentId}
              onChange={(e) => setNewCollectionParentId(e.target.value)}
              className="tessera-select"
            >
              <option value="">Top-level collection</option>
              {flatCollectionOptions.map(({ collection: c, depth }) => (
                <option key={c.id} value={c.id}>
                  {`${'\u00A0\u00A0'.repeat(depth)}${depth > 0 ? '↳ ' : ''}${getCollectionSelectPrefix(c.icon)}${c.name}`}
                </option>
              ))}
            </select>
            <CollectionIconPicker
              value={newCollectionIcon}
              onChange={setNewCollectionIcon}
              color={newCollectionColor}
              onColorChange={setNewCollectionColor}
            />
          </div>
        )}
      </div>

      {/* Tags */}
      <div>
        <label htmlFor={tagsId} className="tessera-label">
          Tags
        </label>

        {selectedTags.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginBottom: '6px' }}>
            {selectedTags.map((tag) => (
              <span
                key={tag}
                className="tessera-tag-pill"
                style={{
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                }}
              >
                <span>#{tag}</span>
                <button
                  type="button"
                  onClick={() => removeTag(tag)}
                  aria-label={`Remove tag ${tag}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'inherit',
                  }}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', gap: '6px' }}>
          <input
            id={tagsId}
            type="text"
            value={tagInput}
            onChange={(e) => handleTagInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitPendingTag();
              }
            }}
            placeholder="Comma or Enter to add tags..."
            className="tessera-input"
            style={{ flex: 1, minWidth: 0 }}
          />
          <button
            type="button"
            onClick={commitPendingTag}
            disabled={!tagInput.trim()}
            aria-label="Add tag"
            className="tessera-btn tessera-btn-secondary"
            style={{ padding: '7px 10px' }}
          >
            <Plus size={13} />
          </button>
        </div>

        {suggestedTags.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '6px' }}>
            {suggestedTags.map((tagName) => (
              <button
                key={tagName}
                type="button"
                onClick={() => toggleSuggestedTag(tagName)}
                className="tessera-tag-pill"
              >
                #{tagName}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Private Notes */}
      <div>
        <label htmlFor={notesId} className="tessera-label">
          Encrypted Notes
        </label>
        <textarea
          id={notesId}
          rows={2}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Personal encrypted notes..."
          className="tessera-textarea"
          style={{ fontFamily: 'var(--font-mono)', fontSize: '12px' }}
        />
      </div>

      {/* Favorite & Pin Toggles */}
      <div style={{ display: 'flex', gap: '8px' }}>
        <button
          type="button"
          aria-pressed={isFavorite}
          onClick={() => setIsFavorite((prev) => !prev)}
          className="tessera-btn tessera-btn-secondary"
          style={{
            flex: 1,
            padding: '7px 10px',
            fontSize: '12px',
            borderColor: isFavorite ? 'var(--border-hover)' : 'var(--border)',
            background: isFavorite ? 'var(--accent-dim)' : 'var(--surface)',
          }}
        >
          <Star size={13} fill={isFavorite ? 'currentColor' : 'none'} />
          <span>Favorite</span>
        </button>

        <button
          type="button"
          aria-pressed={isPinned}
          onClick={() => setIsPinned((prev) => !prev)}
          className="tessera-btn tessera-btn-secondary"
          style={{
            flex: 1,
            padding: '7px 10px',
            fontSize: '12px',
            borderColor: isPinned ? 'var(--border-hover)' : 'var(--border)',
            background: isPinned ? 'var(--accent-dim)' : 'var(--surface)',
          }}
        >
          <Pin size={13} fill={isPinned ? 'currentColor' : 'none'} />
          <span>Pin</span>
        </button>
      </div>

      {/* Footer Submit Actions */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px',
          paddingTop: '8px',
          borderTop: '1px solid var(--border)',
        }}
      >
        {onCancel && (
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onCancel}
            className="tessera-btn tessera-btn-ghost"
          >
            Cancel
          </button>
        )}

        {editingBookmark ? (
          <button
            type="submit"
            disabled={isSubmitting}
            className="tessera-btn tessera-btn-primary"
            style={{ flex: 1 }}
          >
            {isSubmitting && <Loader2 size={13} className="animate-spin" />}
            <span>Save Changes</span>
          </button>
        ) : (
          <button
            type={defaultIsVault ? 'button' : 'submit'}
            disabled={isSubmitting}
            onClick={defaultIsVault ? () => void saveBookmark(false) : undefined}
            className={defaultIsVault ? 'tessera-btn tessera-btn-secondary' : 'tessera-btn tessera-btn-primary'}
            style={{ flex: 1 }}
          >
            {isSubmitting && !defaultIsVault && <Loader2 size={13} className="animate-spin" />}
            <span>Save to Library</span>
          </button>
        )}

        {(!editingBookmark || !editingBookmark.isVault) && (
          <button
            type={!editingBookmark && defaultIsVault ? 'submit' : 'button'}
            disabled={isSubmitting}
            onClick={!editingBookmark && defaultIsVault ? undefined : () => void saveBookmark(true)}
            className={!editingBookmark && defaultIsVault ? 'tessera-btn tessera-btn-primary' : 'tessera-btn tessera-btn-secondary'}
            style={{ flex: 1 }}
          >
            {isSubmitting && !editingBookmark && defaultIsVault ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Lock size={13} />
            )}
            <span>Save to Vault</span>
          </button>
        )}
      </div>
    </form>
  );
};
