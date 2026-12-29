import React, { useMemo, useState } from 'react';
import {
  X,
  Plus,
  ArrowUp,
  ArrowDown,
  Trash2,
  Link as LinkIcon,
  FileText,
  Copy,
  Check,
  ExternalLink,
  ShieldCheck,
  Share2,
} from 'lucide-react';
import {
  buildMosaicUrl,
  sealMosaic,
  sealMosaicOwnerMeta,
} from '@tessera/core';
import {
  isSafeMosaicUrl,
  type MosaicBlock,
  type MosaicExpiryOption,
} from '@tessera/schemas';
import { useUIStore } from '../store/useUIStore.js';
import { getEngine, useLibraryStore } from '../store/useLibraryStore.js';
import { useAuthStore } from '../store/useAuthStore.js';
import { publishMosaic } from '../mosaics/api.js';
import { getMosaicOwnerMetaKey } from '../mosaics/owner-key.js';

interface DraftBlock {
  id: string;
  type: 'link' | 'markdown';
  url: string;
  title: string;
  note: string;
  body: string;
  originalNote?: string;
}

const makeId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 12)
    : Math.random().toString(36).slice(2, 14);

const fieldStyle: React.CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border)',
  color: 'var(--text-primary)',
  fontSize: '13px',
  outline: 'none',
};

const iconBtnStyle: React.CSSProperties = {
  padding: '4px',
  borderRadius: 'var(--radius-sm)',
  color: 'var(--text-muted)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

export const CreateMosaicModal: React.FC = () => {
  const closeModal = useUIStore((s) => s.closeModal);
  const openModal = useUIStore((s) => s.openModal);
  const sourceCollectionId = useUIStore((s) => s.mosaicSourceCollectionId);
  const sourceBookmarkIds = useUIStore((s) => s.mosaicSourceBookmarkIds);

  const bookmarks = useLibraryStore((s) => s.bookmarks);
  const collections = useLibraryStore((s) => s.collections);
  const syncServerUrl = useLibraryStore((s) => s.syncServerUrl);
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const sourceCollection = useMemo(
    () => collections.find((c) => c.id === sourceCollectionId) ?? null,
    [collections, sourceCollectionId],
  );

  const initialBlocks = useMemo<DraftBlock[]>(() => {
    if (sourceBookmarkIds.length > 0) {
      const idSet = new Set(sourceBookmarkIds);
      const matching = bookmarks.filter(
        (b) =>
          idSet.has(b.id) &&
          !b.deletedAt &&
          !b.isVault &&
          isSafeMosaicUrl(b.url),
      );
      if (matching.length > 0) {
        return matching.map((b) => ({
          id: makeId(),
          type: 'link',
          url: b.url,
          title: b.title || b.url,
          note: '',
          body: '',
          originalNote: b.notes?.trim() || undefined,
        }));
      }
    }

    if (!sourceCollectionId) {
      return [
        {
          id: makeId(),
          type: 'link',
          url: '',
          title: '',
          note: '',
          body: '',
        },
      ];
    }

    const matching = bookmarks.filter(
      (b) =>
        b.collectionId === sourceCollectionId &&
        !b.deletedAt &&
        !b.isVault &&
        isSafeMosaicUrl(b.url),
    );
    if (matching.length === 0) {
      return [{ id: makeId(), type: 'link', url: '', title: '', note: '', body: '' }];
    }
    return matching.map((b) => ({
      id: makeId(),
      type: 'link',
      url: b.url,
      title: b.title || b.url,
      note: '', // Notes are opt-in per item (excluded by default)
      body: '',
      originalNote: b.notes?.trim() || undefined,
    }));
  }, [sourceCollectionId, sourceBookmarkIds, bookmarks]);

  const [title, setTitle] = useState(() => sourceCollection?.name || '');
  const [intro, setIntro] = useState(() => sourceCollection?.description || '');
  const [blocks, setBlocks] = useState<DraftBlock[]>(initialBlocks);
  const [showAuthorName, setShowAuthorName] = useState(false);
  const [displayName, setDisplayName] = useState(() =>
    user?.username ? `@${user.username}` : '',
  );
  const [expiry, setExpiry] = useState<MosaicExpiryOption>('never');
  const [includeAllNotes, setIncludeAllNotes] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [error, setError] = useState('');
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const hasAnyOriginalNotes = blocks.some((b) => Boolean(b.originalNote));

  const handleToggleAllNotes = (checked: boolean) => {
    setIncludeAllNotes(checked);
    setBlocks((prev) =>
      prev.map((b) =>
        b.type === 'link' && b.originalNote
          ? { ...b, note: checked ? b.originalNote : '' }
          : b,
      ),
    );
  };

  const updateBlock = (id: string, patch: Partial<DraftBlock>) => {
    setBlocks((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  const moveBlock = (idx: number, delta: -1 | 1) => {
    setBlocks((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const current = next[idx];
      const swap = next[target];
      if (!current || !swap) return prev;
      next[idx] = swap;
      next[target] = current;
      return next;
    });
  };

  const removeBlock = (id: string) => {
    setBlocks((prev) => prev.filter((b) => b.id !== id));
  };

  const addBlock = (type: 'link' | 'markdown') => {
    setBlocks((prev) => [
      ...prev,
      { id: makeId(), type, url: '', title: '', note: '', body: '' },
    ]);
  };

  const handleCopy = async () => {
    if (!publishedUrl) return;
    try {
      await navigator.clipboard.writeText(publishedUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Could not copy automatically. Please select and copy the URL.');
    }
  };

  const handlePublish = async () => {
    setError('');
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Give your Mosaic a title before publishing.');
      return;
    }

    const token = getEngine().getAuthToken();
    const masterKeyBase64 = getEngine().getMasterKeyBase64();
    if (!isAuthenticated || !token || !masterKeyBase64) {
      setError('Sign in first to publish an unlisted Mosaic.');
      return;
    }

    const cleanBlocks: MosaicBlock[] = [];
    for (const block of blocks) {
      if (block.type === 'link') {
        const url = block.url.trim();
        const blockTitle = block.title.trim();
        if (!url && !blockTitle) continue;
        if (!isSafeMosaicUrl(url)) {
          setError(`Invalid link URL: "${url || '(empty)'}". Use http:// or https://.`);
          return;
        }
        cleanBlocks.push({
          id: block.id,
          type: 'link',
          url,
          title: blockTitle || url,
          ...(block.note.trim() ? { note: block.note.trim() } : {}),
        });
      } else {
        const body = block.body.trim();
        if (!body) continue;
        cleanBlocks.push({ id: block.id, type: 'markdown', body });
      }
    }

    if (cleanBlocks.length === 0) {
      setError('Add at least one link or Markdown block.');
      return;
    }

    const authorDisplayName =
      showAuthorName && displayName.trim() ? displayName.trim().slice(0, 64) : undefined;

    const sealed = sealMosaic({
      version: 1,
      title: trimmedTitle,
      ...(intro.trim() ? { intro: intro.trim() } : {}),
      ...(authorDisplayName ? { authorDisplayName } : {}),
      createdAt: new Date().toISOString(),
      blocks: cleanBlocks,
    });

    if (!sealed.success) {
      setError(sealed.error);
      return;
    }

    setIsPublishing(true);
    try {
      const ownerKey = getMosaicOwnerMetaKey(masterKeyBase64);
      const ownerMeta = sealMosaicOwnerMeta(ownerKey, sealed.data.id, {
        version: 1,
        title: trimmedTitle,
        shareKey: sealed.data.shareKey,
        isAnonymous: !authorDisplayName,
        blockCount: cleanBlocks.length,
      });

      const res = await publishMosaic(syncServerUrl, token, {
        id: sealed.data.id,
        ciphertext: sealed.data.ciphertext,
        nonce: sealed.data.nonce,
        ownerMetaCiphertext: ownerMeta.ciphertext,
        ownerMetaNonce: ownerMeta.nonce,
        expiry,
      });

      if (!res.success) {
        setError(res.error);
        return;
      }

      const url = buildMosaicUrl(
        window.location.origin,
        sealed.data.id,
        sealed.data.shareKey,
      );
      setPublishedUrl(url);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to publish Mosaic.');
    } finally {
      setIsPublishing(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        background: 'rgba(0, 0, 0, 0.6)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
      onClick={closeModal}
    >
      <div
        className="animate-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Create a Mosaic"
        style={{
          width: '100%',
          maxWidth: '640px',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 'var(--radius-lg)',
          background: 'var(--surface)',
          border: '1px solid var(--border)',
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
            padding: '16px 20px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Share2 size={16} style={{ color: 'var(--text-primary)' }} />
            <div>
              <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
                {sourceCollection ? `Share "${sourceCollection.name}" as Mosaic` : 'New Mosaic'}
              </div>
              <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                Frozen snapshot · E2EE unlisted link · Not indexed by search engines
              </div>
            </div>
          </div>
          <button type="button" onClick={closeModal} aria-label="Close" style={iconBtnStyle}>
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '18px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          {publishedUrl ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div
                style={{
                  padding: '16px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '13.5px', fontWeight: 650 }}>
                  <ShieldCheck size={16} />
                  <span>Your Mosaic is live</span>
                </div>
                <p style={{ fontSize: '12.5px', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                  Anyone with the link can view this Mosaic. End-to-end encrypted — Tessera
                  can&apos;t read it. Not indexed by search engines.{' '}
                  {showAuthorName && displayName.trim()
                    ? `You'll appear as ${displayName.trim()}.`
                    : "You'll appear as Anonymous."}
                </p>

                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <input
                    type="text"
                    readOnly
                    value={publishedUrl}
                    aria-label="Shareable Mosaic URL"
                    style={{
                      ...fieldStyle,
                      fontFamily: 'var(--font-mono)',
                      fontSize: '12px',
                    }}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <button
                    type="button"
                    onClick={handleCopy}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '8px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--accent)',
                      color: 'var(--accent-contrast)',
                      fontSize: '12.5px',
                      fontWeight: 600,
                      flexShrink: 0,
                    }}
                  >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>

                <div style={{ display: 'flex', gap: '12px', fontSize: '12px' }}>
                  <a
                    href={publishedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      color: 'var(--text-secondary)',
                      textDecoration: 'underline',
                      textUnderlineOffset: '2px',
                    }}
                  >
                    <ExternalLink size={12} />
                    Open preview
                  </a>
                  <span style={{ color: 'var(--text-muted)' }}>
                    Manage or revoke anytime in Settings → My Mosaics.
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <>
              {!isAuthenticated && (
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border)',
                    fontSize: '12.5px',
                    color: 'var(--text-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                  }}
                >
                  <span>Sign in to publish and manage Mosaics.</span>
                  <button
                    type="button"
                    onClick={() => openModal('auth')}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--accent)',
                      color: 'var(--accent-contrast)',
                      fontSize: '12px',
                      fontWeight: 600,
                    }}
                  >
                    Sign in
                  </button>
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                  Title
                </label>
                <input
                  type="text"
                  value={title}
                  maxLength={160}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Top 10 AI Tools for 2026"
                  style={fieldStyle}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                  Intro <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(optional Markdown)</span>
                </label>
                <textarea
                  value={intro}
                  maxLength={4000}
                  rows={2}
                  onChange={(e) => setIntro(e.target.value)}
                  placeholder="Short context or commentary..."
                  style={{ ...fieldStyle, resize: 'vertical', lineHeight: 1.5 }}
                />
              </div>

              {/* Tiles / Blocks */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                  <span style={{ fontSize: '12px', fontWeight: 600 }}>
                    Tiles ({blocks.length})
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    {hasAnyOriginalNotes && (
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={includeAllNotes}
                          onChange={(e) => handleToggleAllNotes(e.target.checked)}
                        />
                        Include bookmark notes
                      </label>
                    )}
                    <button
                      type="button"
                      onClick={() => addBlock('link')}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        fontSize: '11.5px',
                        padding: '4px 8px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-active)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Plus size={12} /> Link
                    </button>
                    <button
                      type="button"
                      onClick={() => addBlock('markdown')}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        fontSize: '11.5px',
                        padding: '4px 8px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-active)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <Plus size={12} /> Markdown
                    </button>
                  </div>
                </div>

                {blocks.map((block, idx) => (
                  <div
                    key={block.id}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-secondary)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '7px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          fontSize: '11px',
                          fontFamily: 'var(--font-mono)',
                          color: 'var(--text-muted)',
                          textTransform: 'uppercase',
                        }}
                      >
                        {block.type === 'link' ? <LinkIcon size={11} /> : <FileText size={11} />}
                        {block.type} #{idx + 1}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveBlock(idx, -1)}
                          aria-label="Move up"
                          style={{ ...iconBtnStyle, opacity: idx === 0 ? 0.35 : 1 }}
                        >
                          <ArrowUp size={13} />
                        </button>
                        <button
                          type="button"
                          disabled={idx === blocks.length - 1}
                          onClick={() => moveBlock(idx, 1)}
                          aria-label="Move down"
                          style={{ ...iconBtnStyle, opacity: idx === blocks.length - 1 ? 0.35 : 1 }}
                        >
                          <ArrowDown size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeBlock(block.id)}
                          aria-label="Remove tile"
                          style={iconBtnStyle}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {block.type === 'link' ? (
                      <>
                        <input
                          type="text"
                          value={block.title}
                          maxLength={240}
                          onChange={(e) => updateBlock(block.id, { title: e.target.value })}
                          placeholder="Title"
                          style={fieldStyle}
                        />
                        <input
                          type="url"
                          value={block.url}
                          onChange={(e) => updateBlock(block.id, { url: e.target.value })}
                          placeholder="https://example.com"
                          style={{ ...fieldStyle, fontFamily: 'var(--font-mono)', fontSize: '12px' }}
                        />
                        <input
                          type="text"
                          value={block.note}
                          maxLength={1000}
                          onChange={(e) => updateBlock(block.id, { note: e.target.value })}
                          placeholder="Optional note (excluded from bookmarks unless added)"
                          style={fieldStyle}
                        />
                      </>
                    ) : (
                      <textarea
                        value={block.body}
                        maxLength={16000}
                        rows={3}
                        onChange={(e) => updateBlock(block.id, { body: e.target.value })}
                        placeholder="Write Markdown commentary (headings, lists, bold, links)..."
                        style={{ ...fieldStyle, fontFamily: 'var(--font-mono)', fontSize: '12px', resize: 'vertical' }}
                      />
                    )}
                  </div>
                ))}
              </div>

              {/* Privacy & Expiry */}
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={showAuthorName}
                    onChange={(e) => setShowAuthorName(e.target.checked)}
                  />
                  <span>Show my display name (Anonymous by default)</span>
                </label>

                {showAuthorName && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', paddingLeft: '22px' }}>
                    <input
                      type="text"
                      value={displayName}
                      maxLength={64}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="@handle or display name"
                      style={fieldStyle}
                    />
                    <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      Showing a name allows viewers to correlate Mosaics published under that name.
                    </span>
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                  <span style={{ fontSize: '12.5px', color: 'var(--text-secondary)' }}>Expiration</span>
                  <select
                    value={expiry}
                    onChange={(e) => setExpiry(e.target.value as MosaicExpiryOption)}
                    style={{
                      padding: '5px 9px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                      fontSize: '12px',
                    }}
                  >
                    <option value="never">Never</option>
                    <option value="30d">30 days</option>
                    <option value="90d">90 days</option>
                  </select>
                </div>
              </div>

              {error && (
                <div style={{ fontSize: '12.5px', color: 'var(--rose)', padding: '2px 0' }}>
                  {error}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            padding: '14px 20px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg-secondary)',
          }}
        >
          <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
            Vault items are never included.
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={closeModal}
              style={{
                padding: '7px 14px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                color: 'var(--text-primary)',
                fontSize: '12.5px',
                fontWeight: 500,
              }}
            >
              {publishedUrl ? 'Done' : 'Cancel'}
            </button>
            {!publishedUrl && (
              <button
                type="button"
                disabled={isPublishing || !isAuthenticated}
                onClick={handlePublish}
                style={{
                  padding: '7px 16px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  opacity: isPublishing || !isAuthenticated ? 0.5 : 1,
                }}
              >
                {isPublishing ? 'Encrypting...' : 'Publish Mosaic'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
