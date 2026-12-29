import React, { useEffect, useMemo, useState } from 'react';
import { X, Lock, Globe, RefreshCw, Copy, Check, ExternalLink } from 'lucide-react';
import {
  buildMosaicUrl,
  normalizeMosaicLayout,
  resealMosaicWithKey,
  sealMosaicOwnerMeta,
  unsealMosaic,
} from '@tessera/core';
import type {
  MosaicExpiryOption,
  MosaicLayout,
  MosaicPayloadV1,
  MosaicVisibility,
} from '@tessera/schemas';
import { getEngine, useLibraryStore } from '../store/useLibraryStore.js';
import { useAuthStore } from '../store/useAuthStore.js';
import { fetchPublicMosaic, updateMosaicApi } from '../mosaics/api.js';
import { getMosaicOwnerMetaKey } from '../mosaics/owner-key.js';
import { MosaicContentEditor } from './mosaic-editor/MosaicContentEditor.js';
import { MosaicDesignEditor } from './mosaic-editor/MosaicDesignEditor.js';
import {
  buildPayloadFromDraft,
  buildPreviewPayload,
  payloadToDraftSections,
  type MosaicDraftSection,
} from './mosaic-editor/types.js';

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

type EditTab = 'content' | 'design' | 'sharing';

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

export const EditMosaicModal: React.FC<EditMosaicModalProps> = ({
  target,
  onClose,
  onSaved,
}) => {
  const syncServerUrl = useLibraryStore((s) => s.syncServerUrl);
  const user = useAuthStore((s) => s.user);

  const [tab, setTab] = useState<EditTab>('content');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const [createdAt, setCreatedAt] = useState(() => new Date().toISOString());
  const [title, setTitle] = useState(target.initialTitle);
  const [kicker, setKicker] = useState('');
  const [intro, setIntro] = useState('');
  const [footerNote, setFooterNote] = useState('');
  const [theme, setTheme] = useState('tessera');
  const [accent, setAccent] = useState('violet');
  const [defaultLayout, setDefaultLayout] = useState<MosaicLayout>('list');
  const [sections, setSections] = useState<MosaicDraftSection[]>([]);
  const [showAuthorName, setShowAuthorName] = useState(false);
  const [displayName, setDisplayName] = useState(() =>
    user?.username ? `@${user.username}` : '',
  );
  const [visibility, setVisibility] = useState<MosaicVisibility>(target.initialVisibility);
  const [expiryChange, setExpiryChange] = useState<'keep' | MosaicExpiryOption>('keep');

  const shareUrl = useMemo(
    () => buildMosaicUrl(window.location.origin, target.id, target.shareKey),
    [target.id, target.shareKey],
  );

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
        const data = unsealed.data;
        setCreatedAt(data.createdAt);
        setTitle(data.title);
        setKicker(data.kicker ?? '');
        setIntro(data.intro ?? '');
        setFooterNote(data.footerNote ?? '');
        setTheme(data.look?.theme ?? 'tessera');
        setAccent(data.look?.accent ?? 'violet');
        setDefaultLayout(normalizeMosaicLayout(data.layout));
        setVisibility(fetched.data.visibility);
        setSections(payloadToDraftSections(data));
        if (data.authorDisplayName) {
          setShowAuthorName(true);
          setDisplayName(data.authorDisplayName);
        } else {
          setShowAuthorName(false);
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [target.id, target.shareKey, syncServerUrl]);

  const authorDisplayName =
    showAuthorName && displayName.trim() ? displayName.trim().slice(0, 64) : undefined;

  const previewPayload = useMemo<MosaicPayloadV1>(
    () =>
      buildPreviewPayload({
        title,
        kicker,
        intro,
        footerNote,
        defaultLayout,
        theme,
        accent,
        authorDisplayName,
        createdAt,
        sections,
      }),
    [title, kicker, intro, footerNote, defaultLayout, theme, accent, authorDisplayName, createdAt, sections],
  );

  const handleSave = async () => {
    setError('');
    const built = buildPayloadFromDraft({
      title,
      kicker,
      intro,
      footerNote,
      defaultLayout,
      theme,
      accent,
      authorDisplayName,
      createdAt,
      sections,
    });
    if (!built.success) {
      setError(built.error);
      return;
    }

    const token = getEngine().getAuthToken();
    const masterKeyBase64 = getEngine().getMasterKeyBase64();
    if (!token || !masterKeyBase64) {
      setError('Sign in first to save changes.');
      return;
    }

    const resealed = resealMosaicWithKey(target.id, target.shareKey, built.payload);
    if (!resealed.success) {
      setError(resealed.error);
      return;
    }

    setIsSaving(true);
    try {
      const ownerKey = getMosaicOwnerMetaKey(masterKeyBase64);
      const ownerMeta = sealMosaicOwnerMeta(ownerKey, target.id, {
        version: 1,
        title: built.payload.title,
        shareKey: target.shareKey,
        isAnonymous: !authorDisplayName,
        blockCount: built.payload.blocks.length,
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

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setError('Could not copy automatically.');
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
          maxWidth: tab === 'design' ? '820px' : '680px',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 'var(--radius-lg)',
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 20px',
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
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{ padding: '4px', color: 'var(--text-muted)', cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            gap: '4px',
            padding: '8px 20px 0 20px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-secondary)',
          }}
        >
          {(
            [
              { id: 'content', label: 'Content' },
              { id: 'design', label: 'Design' },
              { id: 'sharing', label: 'Sharing' },
            ] as const
          ).map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                style={{
                  padding: '7px 14px',
                  fontSize: '12.5px',
                  fontWeight: active ? 650 : 500,
                  color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                  borderBottom: `2px solid ${active ? 'var(--accent)' : 'transparent'}`,
                  marginBottom: '-1px',
                  cursor: 'pointer',
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>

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
                padding: '48px 16px',
                color: 'var(--text-muted)',
                fontSize: '13px',
              }}
            >
              <RefreshCw size={14} /> Decrypting Mosaic...
            </div>
          ) : tab === 'content' ? (
            <>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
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
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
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

              <MosaicContentEditor
                sections={sections}
                onChange={setSections}
                defaultLayout={defaultLayout}
              />
            </>
          ) : tab === 'design' ? (
            <MosaicDesignEditor
              theme={theme}
              accent={accent}
              layout={defaultLayout}
              kicker={kicker}
              footerNote={footerNote}
              onChangeTheme={(nextTheme, nextAccent) => {
                setTheme(nextTheme);
                setAccent(nextAccent);
              }}
              onChangeAccent={setAccent}
              onChangeLayout={setDefaultLayout}
              onChangeKicker={setKicker}
              onChangeFooterNote={setFooterNote}
              previewPayload={previewPayload}
              openPreviewUrl={shareUrl}
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    type="text"
                    readOnly
                    value={shareUrl}
                    aria-label="Mosaic URL"
                    style={{ ...fieldStyle, fontFamily: 'var(--font-mono)', fontSize: '12px' }}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '6px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface-active)',
                      border: '1px solid var(--border)',
                      fontSize: '12px',
                      fontWeight: 600,
                      flexShrink: 0,
                    }}
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <a
                  href={shareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '12px',
                    color: 'var(--text-secondary)',
                    textDecoration: 'underline',
                    textUnderlineOffset: '2px',
                  }}
                >
                  <ExternalLink size={12} /> Open live Mosaic
                </a>
              </div>

              <div
                style={{
                  padding: '14px',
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
                      padding: '9px 10px',
                      borderRadius: 'var(--radius-sm)',
                      border: `1.5px solid ${visibility === 'private' ? 'var(--accent)' : 'var(--border)'}`,
                      background: visibility === 'private' ? 'var(--surface-active)' : 'var(--surface)',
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
                      padding: '9px 10px',
                      borderRadius: 'var(--radius-sm)',
                      border: `1.5px solid ${visibility === 'public' ? 'var(--accent)' : 'var(--border)'}`,
                      background: visibility === 'public' ? 'var(--surface-active)' : 'var(--surface)',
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
            </div>
          )}
        </div>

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

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: '8px',
            padding: '13px 20px',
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
