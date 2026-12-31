import React, { useMemo, useState } from 'react';
import { confirmAction } from './ConfirmDialog.js';
import {
  X,
  Copy,
  Check,
  ExternalLink,
  Lock,
  Globe,
  Share2,
  ShieldCheck,
} from 'lucide-react';
import {
  buildMosaicUrl,
  resealMosaicWithKey,
  sealMosaic,
  sealMosaicOwnerMeta,
} from '@tessera/core';
import {
  isSafeMosaicUrl,
  type MosaicExpiryOption,
  type MosaicLayout,
  type MosaicPayloadV1,
  type MosaicVisibility,
} from '@tessera/schemas';
import { useUIStore } from '../store/useUIStore.js';
import { getEngine, useLibraryStore } from '../store/useLibraryStore.js';
import { useAuthStore } from '../store/useAuthStore.js';
import { publishMosaic, revokeMosaicApi, updateMosaicApi } from '../mosaics/api.js';
import { getMosaicOwnerMetaKey } from '../mosaics/owner-key.js';
import { MOSAIC_TEMPLATES, type MosaicStarterTemplate } from '../mosaics/themes.js';
import { MosaicContentEditor } from './mosaic-editor/MosaicContentEditor.js';
import { MosaicDesignEditor } from './mosaic-editor/MosaicDesignEditor.js';
import {
  buildPayloadFromDraft,
  buildPreviewPayload,
  makeEmptyLinkBlock,
  makeEmptySection,
  makeMosaicElementId,
  type MosaicDraftBlock,
  type MosaicDraftSection,
} from './mosaic-editor/types.js';

interface CreatedState {
  id: string;
  shareKey: string;
  url: string;
  createdAt: string;
  visibility: MosaicVisibility;
  expiry: MosaicExpiryOption;
}

type PostTab = 'content' | 'design' | 'sharing';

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

  const isFromSource = sourceCollectionId !== null || sourceBookmarkIds.length > 0;

  const sourceCollection = useMemo(
    () => collections.find((c) => c.id === sourceCollectionId) ?? null,
    [collections, sourceCollectionId],
  );

  const initialSections = useMemo<MosaicDraftSection[]>(() => {
    let sourceBookmarks = [] as typeof bookmarks;
    if (sourceBookmarkIds.length > 0) {
      const idSet = new Set(sourceBookmarkIds);
      sourceBookmarks = bookmarks.filter(
        (b) =>
          idSet.has(b.id) && !b.deletedAt && !b.isVault && isSafeMosaicUrl(b.url),
      );
    } else if (sourceCollectionId) {
      sourceBookmarks = bookmarks.filter(
        (b) =>
          b.collectionId === sourceCollectionId &&
          !b.deletedAt &&
          !b.isVault &&
          isSafeMosaicUrl(b.url),
      );
    }

    if (sourceBookmarks.length === 0) {
      return [makeEmptySection('', { items: [makeEmptyLinkBlock()] })];
    }

    const items: MosaicDraftBlock[] = sourceBookmarks.map((b) => ({
      id: makeMosaicElementId(),
      type: 'link',
      url: b.url,
      title: b.title || b.url,
      note: '',
      body: '',
      badge: '',
      icon: '',
      featured: false,
      originalNote: b.notes?.trim() || undefined,
    }));
    return [makeEmptySection('', { items })];
  }, [sourceCollectionId, sourceBookmarkIds, bookmarks]);

  const [selectedTemplateId, setSelectedTemplateId] = useState('blank');
  const [title, setTitle] = useState(() => sourceCollection?.name || '');
  const [kicker, setKicker] = useState('');
  const [intro, setIntro] = useState(() => sourceCollection?.description || '');
  const [footerNote, setFooterNote] = useState('');
  const [theme, setTheme] = useState('tessera');
  const [accent, setAccent] = useState('violet');
  const [defaultLayout, setDefaultLayout] = useState<MosaicLayout>('list');
  const [sections, setSections] = useState<MosaicDraftSection[]>(initialSections);
  const [includeAllNotes, setIncludeAllNotes] = useState(false);

  const [created, setCreated] = useState<CreatedState | null>(null);
  const [postTab, setPostTab] = useState<PostTab>('sharing');
  const [showAuthorName, setShowAuthorName] = useState(false);
  const [displayName, setDisplayName] = useState(() =>
    user?.username ? `@${user.username}` : '',
  );

  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const [copied, setCopied] = useState(false);

  const hasAnyOriginalNotes = sections.some((s) =>
    s.items.some((b) => Boolean(b.originalNote)),
  );

  const applyTemplate = (tpl: MosaicStarterTemplate) => {
    setSelectedTemplateId(tpl.id);
    setTheme(tpl.theme);
    setAccent(tpl.accent);
    setDefaultLayout(tpl.layout);
    setKicker(tpl.kickerHint);
    setSections((prev) =>
      prev.map((s, idx) => (idx === 0 ? { ...s, numbered: tpl.numbered } : s)),
    );
    if (tpl.includeNotesHint && hasAnyOriginalNotes) {
      handleToggleAllNotes(true);
    }
  };

  const handleToggleAllNotes = (checked: boolean) => {
    setIncludeAllNotes(checked);
    setSections((prev) =>
      prev.map((s) => ({
        ...s,
        items: s.items.map((b) =>
          b.type === 'link' && b.originalNote
            ? { ...b, note: checked ? b.originalNote : '' }
            : b,
        ),
      })),
    );
  };

  const authorDisplayName =
    showAuthorName && displayName.trim() ? displayName.trim().slice(0, 64) : undefined;

  const draftInput = {
    title,
    kicker,
    intro,
    footerNote,
    defaultLayout,
    theme,
    accent,
    authorDisplayName,
    createdAt: created?.createdAt ?? new Date().toISOString(),
    sections,
  };

  const previewPayload = useMemo<MosaicPayloadV1>(
    () => buildPreviewPayload(draftInput),
    [title, kicker, intro, footerNote, defaultLayout, theme, accent, authorDisplayName, created?.createdAt, sections],
  );

  const flashNotice = (msg: string) => {
    setSavedNotice(msg);
    window.setTimeout(() => setSavedNotice(''), 2000);
  };

  const handleCreate = async () => {
    setError('');
    const built = buildPayloadFromDraft({
      ...draftInput,
      authorDisplayName: undefined,
      createdAt: new Date().toISOString(),
    });
    if (!built.success) {
      setError(built.error);
      return;
    }

    const token = getEngine().getAuthToken();
    const masterKeyBase64 = getEngine().getMasterKeyBase64();
    if (!isAuthenticated || !token || !masterKeyBase64) {
      setError('Sign in first to create a Mosaic.');
      return;
    }

    const sealed = sealMosaic(built.payload);
    if (!sealed.success) {
      setError(sealed.error);
      return;
    }

    setIsBusy(true);
    try {
      const ownerKey = getMosaicOwnerMetaKey(masterKeyBase64);
      const ownerMeta = sealMosaicOwnerMeta(ownerKey, sealed.data.id, {
        version: 1,
        title: built.payload.title,
        shareKey: sealed.data.shareKey,
        isAnonymous: true,
        blockCount: built.payload.blocks.length,
      });

      const res = await publishMosaic(syncServerUrl, token, {
        id: sealed.data.id,
        ciphertext: sealed.data.ciphertext,
        nonce: sealed.data.nonce,
        ownerMetaCiphertext: ownerMeta.ciphertext,
        ownerMetaNonce: ownerMeta.nonce,
        expiry: 'never',
        visibility: 'private',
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
      setCreated({
        id: sealed.data.id,
        shareKey: sealed.data.shareKey,
        url,
        createdAt: built.payload.createdAt,
        visibility: 'private',
        expiry: 'never',
      });
      setPostTab('sharing');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create Mosaic.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSaveChanges = async (overrides?: {
    visibility?: MosaicVisibility;
    expiry?: MosaicExpiryOption;
    useAuthorName?: boolean;
  }) => {
    if (!created) return;
    setError('');
    const token = getEngine().getAuthToken();
    const masterKeyBase64 = getEngine().getMasterKeyBase64();
    if (!token || !masterKeyBase64) return;

    const nextUseName = overrides?.useAuthorName ?? showAuthorName;
    const built = buildPayloadFromDraft({
      ...draftInput,
      authorDisplayName:
        nextUseName && displayName.trim() ? displayName.trim().slice(0, 64) : undefined,
      createdAt: created.createdAt,
    });
    if (!built.success) {
      setError(built.error);
      return;
    }

    const resealed = resealMosaicWithKey(created.id, created.shareKey, built.payload);
    if (!resealed.success) {
      setError(resealed.error);
      return;
    }

    setIsBusy(true);
    try {
      const ownerKey = getMosaicOwnerMetaKey(masterKeyBase64);
      const ownerMeta = sealMosaicOwnerMeta(ownerKey, created.id, {
        version: 1,
        title: built.payload.title,
        shareKey: created.shareKey,
        isAnonymous: !built.payload.authorDisplayName,
        blockCount: built.payload.blocks.length,
      });

      const res = await updateMosaicApi(syncServerUrl, token, created.id, {
        ciphertext: resealed.data.ciphertext,
        nonce: resealed.data.nonce,
        ownerMetaCiphertext: ownerMeta.ciphertext,
        ownerMetaNonce: ownerMeta.nonce,
        ...(overrides?.visibility ? { visibility: overrides.visibility } : {}),
        ...(overrides?.expiry ? { expiry: overrides.expiry } : {}),
      });
      if (!res.success) {
        setError(res.error);
        return;
      }
      setCreated((prev) =>
        prev
          ? {
              ...prev,
              visibility: res.data.visibility,
              ...(overrides?.expiry ? { expiry: overrides.expiry } : {}),
            }
          : prev,
      );
      flashNotice('Saved');
    } finally {
      setIsBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Could not copy automatically. Please select and copy the URL.');
    }
  };

  const handleRevoke = async () => {
    if (!created) return;
    const ok = await confirmAction({
      title: 'Revoke Mosaic',
      message: 'Revoke this Mosaic? Its encrypted data will be permanently wiped.',
      confirmLabel: 'Revoke',
      destructive: true,
    });
    if (!ok) {
      return;
    }
    const token = getEngine().getAuthToken();
    if (!token) return;
    setIsBusy(true);
    try {
      const res = await revokeMosaicApi(syncServerUrl, token, created.id);
      if (!res.success) {
        setError(res.error);
        return;
      }
      closeModal();
    } finally {
      setIsBusy(false);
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
        aria-label={created ? 'Configure Mosaic' : 'Create a Mosaic'}
        style={{
          width: '100%',
          maxWidth: created && postTab === 'design' ? '820px' : '680px',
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
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 20px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Share2 size={16} />
            <div>
              <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
                {created
                  ? `"${title || 'Mosaic'}" created`
                  : sourceCollection
                    ? `Create Mosaic from "${sourceCollection.name}"`
                    : 'New Mosaic'}
              </div>
              <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                {created
                  ? 'Private by default · Customize design, structure, and visibility below.'
                  : 'Starts private — pick a look and visibility right after creating.'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="Close"
            style={{ padding: '4px', color: 'var(--text-muted)', cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Tabs shown after creation */}
        {created && (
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
                { id: 'sharing', label: 'Sharing' },
                { id: 'design', label: 'Design' },
                { id: 'content', label: 'Content' },
              ] as const
            ).map((t) => {
              const active = postTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setPostTab(t.id)}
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
        )}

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
          {!created ? (
            <>
              {!isAuthenticated && (
                <div
                  style={{
                    padding: '11px 14px',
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
                  <span>Sign in to create and manage Mosaics.</span>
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

              {/* Start-from templates (design starters, zero fake content) */}
              <div>
                <div
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    letterSpacing: '0.07em',
                    textTransform: 'uppercase',
                    color: 'var(--text-muted)',
                    marginBottom: '6px',
                  }}
                >
                  Start from
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '7px' }}>
                  {MOSAIC_TEMPLATES.map((tpl) => {
                    const active = selectedTemplateId === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => applyTemplate(tpl)}
                        style={{
                          padding: '8px 9px',
                          borderRadius: 'var(--radius-sm)',
                          background: active ? 'var(--surface-active)' : 'var(--bg-secondary)',
                          border: `1.5px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ fontSize: '12px', fontWeight: 650, color: 'var(--text-primary)' }}>
                          {tpl.label}
                        </div>
                        <div style={{ fontSize: '10.5px', color: 'var(--text-muted)', marginTop: '2px' }}>
                          {tpl.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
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
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>
                    Kicker <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={kicker}
                    maxLength={64}
                    onChange={(e) => setKicker(e.target.value)}
                    placeholder="TOP 10 · 2026"
                    style={fieldStyle}
                  />
                </div>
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
                showBookmarkNotesControl={isFromSource}
                includeAllNotes={includeAllNotes}
                hasAnyOriginalNotes={hasAnyOriginalNotes}
                onToggleAllNotes={handleToggleAllNotes}
              />
            </>
          ) : postTab === 'sharing' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '13px', fontWeight: 650 }}>
                  <ShieldCheck size={15} />
                  <span>Your Mosaic link</span>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <input
                    type="text"
                    readOnly
                    value={created.url}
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
                <div style={{ display: 'flex', gap: '14px', fontSize: '12px', alignItems: 'center' }}>
                  <a
                    href={created.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      color: 'var(--text-primary)',
                      textDecoration: 'underline',
                      textUnderlineOffset: '2px',
                    }}
                  >
                    <ExternalLink size={12} /> Open Mosaic
                  </a>
                  <span style={{ color: 'var(--text-muted)' }}>
                    End-to-end encrypted · key stays in the URL #fragment
                  </span>
                </div>
              </div>

              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ fontSize: '12px', fontWeight: 650 }}>Visibility</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleSaveChanges({ visibility: 'private' })}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      border: `1.5px solid ${created.visibility === 'private' ? 'var(--accent)' : 'var(--border)'}`,
                      background: created.visibility === 'private' ? 'var(--surface-active)' : 'var(--surface)',
                      textAlign: 'left',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px',
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 650 }}>
                      <Lock size={13} /> Private
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.4 }}>
                      Only your logged-in account can view this link.
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleSaveChanges({ visibility: 'public' })}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      border: `1.5px solid ${created.visibility === 'public' ? 'var(--accent)' : 'var(--border)'}`,
                      background: created.visibility === 'public' ? 'var(--surface-active)' : 'var(--surface)',
                      textAlign: 'left',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px',
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 650 }}>
                      <Globe size={13} /> Public (Unlisted)
                    </span>
                    <span style={{ fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.4 }}>
                      Anyone with the link can view. Not indexed by search engines.
                    </span>
                  </button>
                </div>
              </div>

              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    disabled={isBusy}
                    checked={showAuthorName}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setShowAuthorName(next);
                      void handleSaveChanges({ useAuthorName: next });
                    }}
                  />
                  <span>Show my display name (Anonymous by default)</span>
                </label>
                {showAuthorName && (
                  <div style={{ display: 'flex', gap: '8px', paddingLeft: '22px' }}>
                    <input
                      type="text"
                      value={displayName}
                      maxLength={64}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="@handle or display name"
                      style={fieldStyle}
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSaveChanges({ useAuthorName: true })}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-active)',
                        border: '1px solid var(--border)',
                        fontSize: '12px',
                        fontWeight: 600,
                      }}
                    >
                      Save
                    </button>
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                  <span style={{ fontSize: '12.5px', color: 'var(--text-secondary)' }}>Expiration</span>
                  <select
                    disabled={isBusy}
                    value={created.expiry}
                    onChange={(e) =>
                      void handleSaveChanges({ expiry: e.target.value as MosaicExpiryOption })
                    }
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
            </div>
          ) : postTab === 'design' ? (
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
              openPreviewUrl={created.url}
            />
          ) : (
            <MosaicContentEditor
              sections={sections}
              onChange={setSections}
              defaultLayout={defaultLayout}
              showBookmarkNotesControl={isFromSource}
              includeAllNotes={includeAllNotes}
              hasAnyOriginalNotes={hasAnyOriginalNotes}
              onToggleAllNotes={handleToggleAllNotes}
            />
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
            justifyContent: 'space-between',
            gap: '10px',
            padding: '13px 20px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg-secondary)',
          }}
        >
          {created ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleRevoke()}
                style={{
                  padding: '6px 11px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--rose-dim)',
                  border: '1px solid var(--border)',
                  color: 'var(--rose)',
                  fontSize: '12px',
                  fontWeight: 500,
                }}
              >
                Revoke
              </button>
              {savedNotice && (
                <span style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                  {savedNotice}
                </span>
              )}
            </div>
          ) : (
            <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
              Vault items are never included.
            </span>
          )}

          <div style={{ display: 'flex', gap: '8px' }}>
            {created && postTab !== 'sharing' && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleSaveChanges()}
                style={{
                  padding: '7px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  opacity: isBusy ? 0.5 : 1,
                }}
              >
                {isBusy ? 'Saving…' : 'Save Changes'}
              </button>
            )}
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
              {created ? 'Done' : 'Cancel'}
            </button>
            {!created && (
              <button
                type="button"
                disabled={isBusy || !isAuthenticated}
                onClick={() => void handleCreate()}
                style={{
                  padding: '7px 16px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  opacity: isBusy || !isAuthenticated ? 0.5 : 1,
                }}
              >
                {isBusy ? 'Creating…' : 'Create Mosaic'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
