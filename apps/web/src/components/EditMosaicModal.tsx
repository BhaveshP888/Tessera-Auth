import React, { useEffect, useState } from 'react';
import {
  X,
  Plus,
  ArrowUp,
  ArrowDown,
  Trash2,
  Link as LinkIcon,
  FileText,
  Lock,
  Globe,
  RefreshCw,
} from 'lucide-react';
import {
  resealMosaicWithKey,
  sealMosaicOwnerMeta,
  unsealMosaic,
} from '@tessera/core';
import {
  isSafeMosaicUrl,
  type MosaicBlock,
  type MosaicExpiryOption,
  type MosaicPayloadV1,
  type MosaicVisibility,
} from '@tessera/schemas';
import { getEngine, useLibraryStore } from '../store/useLibraryStore.js';
import { useAuthStore } from '../store/useAuthStore.js';
import { fetchPublicMosaic, updateMosaicApi } from '../mosaics/api.js';
import { getMosaicOwnerMetaKey } from '../mosaics/owner-key.js';

export interface EditMosaicTarget {
  id: string;
  shareKey: string;
  initialTitle: string;
  initialVisibility: MosaicVisibility;
}

export interface EditMosaicModalProps {
  target: EditMosaicTarget;
  onClose: () => void;
  onSaved: () => void;
}

interface DraftBlock {
  id: string;
  type: 'link' | 'markdown';
  url: string;
  title: string;
  note: string;
  body: string;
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

export const EditMosaicModal: React.FC<EditMosaicModalProps> = ({
  target,
  onClose,
  onSaved,
}) => {
  const syncServerUrl = useLibraryStore((s) => s.syncServerUrl);
  const user = useAuthStore((s) => s.user);

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');

  const [createdAt, setCreatedAt] = useState('');
  const [title, setTitle] = useState(target.initialTitle);
  const [intro, setIntro] = useState('');
  const [blocks, setBlocks] = useState<DraftBlock[]>([]);
  const [showAuthorName, setShowAuthorName] = useState(false);
  const [displayName, setDisplayName] = useState(() =>
    user?.username ? `@${user.username}` : '',
  );
  const [visibility, setVisibility] = useState<MosaicVisibility>(target.initialVisibility);
  const [expiryChange, setExpiryChange] = useState<'keep' | MosaicExpiryOption>('keep');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const token = getEngine().getAuthToken();
      setIsLoading(true);
      setError('');
      try {
        const fetched = await fetchPublicMosaic(target.id, syncServerUrl, token);
        if (cancelled) return;
        if (fetched.status !== 'ok') {
          setError('Could not load this Mosaic for editing. It may have expired or been revoked.');
          return;
        }
        const unsealed = unsealMosaic(
          target.id,
          target.shareKey,
          fetched.data.ciphertext,
          fetched.data.nonce,
        );
        if (!unsealed.success) {
          setError(unsealed.error);
          return;
        }
        setCreatedAt(unsealed.data.createdAt);
        setTitle(unsealed.data.title);
        setIntro(unsealed.data.intro ?? '');
        setVisibility(fetched.data.visibility);
        if (unsealed.data.authorDisplayName) {
          setShowAuthorName(true);
          setDisplayName(unsealed.data.authorDisplayName);
        } else {
          setShowAuthorName(false);
        }
        setBlocks(
          unsealed.data.blocks.map((b) =>
            b.type === 'link'
              ? {
                  id: b.id,
                  type: 'link',
                  url: b.url,
                  title: b.title,
                  note: b.note ?? '',
                  body: '',
                }
              : {
                  id: b.id,
                  type: 'markdown',
                  url: '',
                  title: '',
                  note: '',
                  body: b.body,
                },
          ),
        );
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [target.id, target.shareKey, syncServerUrl]);

  const updateBlock = (id: string, patch: Partial<DraftBlock>) => {
    setBlocks((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  const moveBlock = (idx: number, delta: -1 | 1) => {
    setBlocks((prev) => {
      const dest = idx + delta;
      if (dest < 0 || dest >= prev.length) return prev;
      const next = [...prev];
      const current = next[idx];
      const swap = next[dest];
      if (!current || !swap) return prev;
      next[idx] = swap;
      next[dest] = current;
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

  const handleSave = async () => {
    setError('');
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Give your Mosaic a title.');
      return;
    }

    const token = getEngine().getAuthToken();
    const masterKeyBase64 = getEngine().getMasterKeyBase64();
    if (!token || !masterKeyBase64) {
      setError('Sign in first to save changes.');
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
      setError('Keep at least one link or Markdown tile.');
      return;
    }

    const authorDisplayName =
      showAuthorName && displayName.trim() ? displayName.trim().slice(0, 64) : undefined;

    const payload: MosaicPayloadV1 = {
      version: 1,
      title: trimmedTitle,
      ...(intro.trim() ? { intro: intro.trim() } : {}),
      ...(authorDisplayName ? { authorDisplayName } : {}),
      createdAt: createdAt || new Date().toISOString(),
      blocks: cleanBlocks,
    };

    const resealed = resealMosaicWithKey(target.id, target.shareKey, payload);
    if (!resealed.success) {
      setError(resealed.error);
      return;
    }

    setIsSaving(true);
    try {
      const ownerKey = getMosaicOwnerMetaKey(masterKeyBase64);
      const ownerMeta = sealMosaicOwnerMeta(ownerKey, target.id, {
        version: 1,
        title: trimmedTitle,
        shareKey: target.shareKey,
        isAnonymous: !authorDisplayName,
        blockCount: cleanBlocks.length,
      });

      const res = await updateMosaicApi(syncServerUrl, token, target.id, {
        ciphertext: resealed.data.ciphertext,
        nonce: resealed.data.nonce,
        ownerMetaCiphertext: ownerMeta.ciphertext,
        ownerMetaNonce: ownerMeta.nonce,
        visibility,
        ...(expiryChange !== 'keep' ? { expiry: expiryChange } : {}),
      });

      if (!res.success) {
        setError(res.error);
        return;
      }

      onSaved();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save Mosaic.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 85,
        background: 'rgba(0, 0, 0, 0.6)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        className="animate-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Edit Mosaic"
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
          <div>
            <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
              Edit Mosaic
            </div>
            <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
              Updates in place — the share link stays the same.
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" style={iconBtnStyle}>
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
          {isLoading ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                padding: '40px 16px',
                color: 'var(--text-muted)',
                fontSize: '13px',
              }}
            >
              <RefreshCw size={14} /> Decrypting Mosaic...
            </div>
          ) : (
            <>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '5px' }}>
                  Title
                </label>
                <input
                  type="text"
                  value={title}
                  maxLength={160}
                  onChange={(e) => setTitle(e.target.value)}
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

              {/* Visibility & Attribution */}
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
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  <button
                    type="button"
                    onClick={() => setVisibility('private')}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      border: `1px solid ${visibility === 'private' ? 'var(--accent)' : 'var(--border)'}`,
                      background: visibility === 'private' ? 'var(--surface-active)' : 'var(--surface)',
                      color: 'var(--text-primary)',
                      fontSize: '12px',
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                      cursor: 'pointer',
                    }}
                  >
                    <Lock size={12} /> Private
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibility('public')}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      border: `1px solid ${visibility === 'public' ? 'var(--accent)' : 'var(--border)'}`,
                      background: visibility === 'public' ? 'var(--surface-active)' : 'var(--surface)',
                      color: 'var(--text-primary)',
                      fontSize: '12px',
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                      cursor: 'pointer',
                    }}
                  >
                    <Globe size={12} /> Public (Unlisted)
                  </button>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={showAuthorName}
                    onChange={(e) => setShowAuthorName(e.target.checked)}
                  />
                  <span>Show my display name (Anonymous by default)</span>
                </label>

                {showAuthorName && (
                  <input
                    type="text"
                    value={displayName}
                    maxLength={64}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="@handle or display name"
                    style={fieldStyle}
                  />
                )}

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Expiration</span>
                  <select
                    value={expiryChange}
                    onChange={(e) => setExpiryChange(e.target.value as 'keep' | MosaicExpiryOption)}
                    style={{
                      padding: '5px 9px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                      fontSize: '12px',
                    }}
                  >
                    <option value="keep">Keep current</option>
                    <option value="never">Never</option>
                    <option value="30d">30 days from now</option>
                    <option value="90d">90 days from now</option>
                  </select>
                </div>
              </div>

              {/* Tiles */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <span style={{ fontSize: '12px', fontWeight: 600 }}>Tiles ({blocks.length})</span>
                  <div style={{ display: 'flex', gap: '8px' }}>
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
                          placeholder="Optional note"
                          style={fieldStyle}
                        />
                      </>
                    ) : (
                      <textarea
                        value={block.body}
                        maxLength={16000}
                        rows={3}
                        onChange={(e) => updateBlock(block.id, { body: e.target.value })}
                        placeholder="Write Markdown commentary..."
                        style={{ ...fieldStyle, fontFamily: 'var(--font-mono)', fontSize: '12px', resize: 'vertical' }}
                      />
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Always-visible error banner */}
        {error && (
          <div
            role="alert"
            style={{
              padding: '9px 20px',
              background: 'var(--rose-dim)',
              borderTop: '1px solid var(--border)',
              color: 'var(--rose)',
              fontSize: '12.5px',
              fontWeight: 500,
            }}
          >
            {error}
          </div>
        )}

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: '8px',
            padding: '14px 20px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg-secondary)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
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
            Cancel
          </button>
          <button
            type="button"
            disabled={isLoading || isSaving}
            onClick={() => void handleSave()}
            style={{
              padding: '7px 16px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--accent)',
              color: 'var(--accent-contrast)',
              fontSize: '12.5px',
              fontWeight: 600,
              opacity: isLoading || isSaving ? 0.5 : 1,
            }}
          >
            {isSaving ? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </div>
    </div>
  );
};
