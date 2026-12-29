import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Plus,
  Share2,
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import {
  buildMosaicUrl,
  resealMosaicWithKey,
  sealMosaicOwnerMeta,
  unsealMosaic,
  unsealMosaicOwnerMeta,
} from '@tessera/core';
import { isSafeMosaicUrl, type MosaicBlock, type MosaicSection } from '@tessera/schemas';
import { useUIStore } from '../store/useUIStore.js';
import { getEngine, useLibraryStore } from '../store/useLibraryStore.js';
import { useAuthStore } from '../store/useAuthStore.js';
import {
  fetchPublicMosaic,
  listMyMosaics,
  updateMosaicApi,
} from '../mosaics/api.js';
import { getMosaicOwnerMetaKey } from '../mosaics/owner-key.js';

interface ActiveMosaicOption {
  id: string;
  title: string;
  shareKey: string;
  isAnonymous: boolean;
  blockCount: number;
  sections?: MosaicSection[];
}

const makeId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 12)
    : Math.random().toString(36).slice(2, 14);

export const AddToMosaicModal: React.FC = () => {
  const closeModal = useUIStore((s) => s.closeModal);
  const openModal = useUIStore((s) => s.openModal);
  const openCreateMosaicModal = useUIStore((s) => s.openCreateMosaicModal);
  const sourceBookmarkIds = useUIStore((s) => s.mosaicSourceBookmarkIds);

  const bookmarks = useLibraryStore((s) => s.bookmarks);
  const syncServerUrl = useLibraryStore((s) => s.syncServerUrl);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const selectedBookmarks = useMemo(() => {
    const idSet = new Set(sourceBookmarkIds);
    return bookmarks.filter(
      (b) =>
        idSet.has(b.id) &&
        !b.deletedAt &&
        !b.isVault &&
        isSafeMosaicUrl(b.url),
    );
  }, [bookmarks, sourceBookmarkIds]);

  const skippedCount = Math.max(0, sourceBookmarkIds.length - selectedBookmarks.length);

  const [mosaics, setMosaics] = useState<ActiveMosaicOption[]>([]);
  const [sectionChoice, setSectionChoice] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{
    title: string;
    url: string;
    addedCount: number;
    duplicateCount: number;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const token = getEngine().getAuthToken();
      const masterKeyBase64 = getEngine().getMasterKeyBase64();
      if (!isAuthenticated || !token || !masterKeyBase64) return;

      setIsLoading(true);
      setError('');
      try {
        const res = await listMyMosaics(syncServerUrl, token);
        if (cancelled) return;
        if (!res.success) {
          setError(res.error);
          return;
        }
        const ownerKey = getMosaicOwnerMetaKey(masterKeyBase64);
        const now = Date.now();
        const active: ActiveMosaicOption[] = [];
        for (const raw of res.data) {
          if (raw.revokedAt) continue;
          if (raw.expiresAt && Date.parse(raw.expiresAt) <= now) continue;
          if (!raw.ownerMetaCiphertext || !raw.ownerMetaNonce) continue;
          const meta = unsealMosaicOwnerMeta(
            ownerKey,
            raw.id,
            raw.ownerMetaCiphertext,
            raw.ownerMetaNonce,
          );
          if (!meta.success) continue;
          active.push({
            id: raw.id,
            title: meta.data.title,
            shareKey: meta.data.shareKey,
            isAnonymous: meta.data.isAnonymous,
            blockCount: meta.data.blockCount,
          });
        }
        // Best-effort prefetch section lists for active Mosaics (so the section picker works when present).
        await Promise.all(
          active.map(async (item) => {
            try {
              const pub = await fetchPublicMosaic(item.id, syncServerUrl, token);
              if (pub.status !== 'ok') return;
              const dec = unsealMosaic(item.id, item.shareKey, pub.data.ciphertext, pub.data.nonce);
              if (dec.success && dec.data.sections && dec.data.sections.length > 0) {
                item.sections = dec.data.sections;
              }
            } catch {
              // Ignore prefetch errors.
            }
          }),
        );
        if (cancelled) return;
        setMosaics(active);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, syncServerUrl]);

  const handleAppendToExisting = async (target: ActiveMosaicOption) => {
    const token = getEngine().getAuthToken();
    const masterKeyBase64 = getEngine().getMasterKeyBase64();
    if (!token || !masterKeyBase64) {
      setError('Sign in first to update a Mosaic.');
      return;
    }
    if (selectedBookmarks.length === 0) {
      setError('No eligible non-vault bookmarks selected.');
      return;
    }

    setSavingId(target.id);
    setError('');
    try {
      const fetched = await fetchPublicMosaic(target.id, syncServerUrl, token);
      if (fetched.status !== 'ok') {
        setError('Could not load existing Mosaic content. It may have expired or been revoked.');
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

      const targetSections = unsealed.data.sections ?? [];
      const chosenSectionId =
        sectionChoice[target.id] ||
        targetSections[targetSections.length - 1]?.id ||
        undefined;

      const existingUrls = new Set(
        unsealed.data.blocks
          .filter((b): b is Extract<MosaicBlock, { type: 'link' }> => b.type === 'link')
          .map((b) => b.url.trim().toLowerCase()),
      );

      const additions: MosaicBlock[] = [];
      let duplicateCount = 0;
      for (const b of selectedBookmarks) {
        const key = b.url.trim().toLowerCase();
        if (existingUrls.has(key)) {
          duplicateCount += 1;
          continue;
        }
        existingUrls.add(key);
        additions.push({
          id: makeId(),
          type: 'link',
          url: b.url,
          title: b.title || b.url,
          ...(includeNotes && b.notes?.trim() ? { note: b.notes.trim() } : {}),
          ...(chosenSectionId ? { sectionId: chosenSectionId } : {}),
        });
      }

      if (additions.length === 0) {
        setError('All selected bookmarks are already in this Mosaic.');
        return;
      }

      const nextBlocks = [...unsealed.data.blocks, ...additions];
      const resealed = resealMosaicWithKey(target.id, target.shareKey, {
        ...unsealed.data,
        blocks: nextBlocks,
      });
      if (!resealed.success) {
        setError(resealed.error);
        return;
      }

      const ownerKey = getMosaicOwnerMetaKey(masterKeyBase64);
      const ownerMeta = sealMosaicOwnerMeta(ownerKey, target.id, {
        version: 1,
        title: unsealed.data.title,
        shareKey: target.shareKey,
        isAnonymous: !unsealed.data.authorDisplayName,
        blockCount: nextBlocks.length,
      });

      const updated = await updateMosaicApi(syncServerUrl, token, target.id, {
        ciphertext: resealed.data.ciphertext,
        nonce: resealed.data.nonce,
        ownerMetaCiphertext: ownerMeta.ciphertext,
        ownerMetaNonce: ownerMeta.nonce,
      });

      if (!updated.success) {
        setError(updated.error);
        return;
      }

      setResult({
        title: unsealed.data.title,
        url: buildMosaicUrl(window.location.origin, target.id, target.shareKey),
        addedCount: additions.length,
        duplicateCount,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update Mosaic.');
    } finally {
      setSavingId(null);
    }
  };

  const handleCopy = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.url);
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
      onClick={closeModal}
    >
      <div
        className="animate-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Add bookmarks to Mosaic"
        style={{
          width: '100%',
          maxWidth: '480px',
          maxHeight: '85vh',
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
            padding: '15px 18px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Share2 size={15} />
            <div>
              <div style={{ fontSize: '14.5px', fontWeight: 700, color: 'var(--text-primary)' }}>
                Add to Mosaic
              </div>
              <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                {selectedBookmarks.length} bookmark{selectedBookmarks.length === 1 ? '' : 's'} selected
                {skippedCount > 0 ? ` (${skippedCount} vault/unsupported skipped)` : ''}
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

        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '16px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          {result ? (
            <div
              style={{
                padding: '14px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <div style={{ fontSize: '13.5px', fontWeight: 650, color: 'var(--text-primary)' }}>
                Added {result.addedCount} {result.addedCount === 1 ? 'link' : 'links'} to &ldquo;{result.title}&rdquo;
              </div>
              {result.duplicateCount > 0 && (
                <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                  Skipped {result.duplicateCount} duplicate{result.duplicateCount === 1 ? '' : 's'} already in the Mosaic.
                </div>
              )}
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                The share link stayed the same.
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '6px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--accent)',
                    color: 'var(--accent-contrast)',
                    fontSize: '12px',
                    fontWeight: 600,
                  }}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  {copied ? 'Copied' : 'Copy link'}
                </button>
                <a
                  href={result.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '6px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface-active)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-primary)',
                    fontSize: '12px',
                    textDecoration: 'none',
                  }}
                >
                  <ExternalLink size={12} /> Open
                </a>
              </div>
            </div>
          ) : (
            <>
              <button
                type="button"
                disabled={selectedBookmarks.length === 0}
                onClick={() =>
                  openCreateMosaicModal(
                    null,
                    selectedBookmarks.map((b) => b.id),
                  )
                }
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--surface-active)',
                  border: '1px solid var(--border-hover)',
                  color: 'var(--text-primary)',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  opacity: selectedBookmarks.length === 0 ? 0.5 : 1,
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  <Plus size={15} />
                  Create a new Mosaic
                </span>
                <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 500 }}>
                  Fresh link &amp; key
                </span>
              </button>

              {selectedBookmarks.some((b) => Boolean(b.notes?.trim())) && (
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '12px',
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={includeNotes}
                    onChange={(e) => setIncludeNotes(e.target.checked)}
                  />
                  Include bookmark notes when appending
                </label>
              )}

              <div
                style={{
                  fontSize: '10.5px',
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  color: 'var(--text-muted)',
                  marginTop: '4px',
                }}
              >
                Or append to an existing Mosaic
              </div>

              {!isAuthenticated ? (
                <div
                  style={{
                    padding: '14px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    fontSize: '12.5px',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span>Sign in to view your existing Mosaics.</span>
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
              ) : isLoading ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', color: 'var(--text-muted)', padding: '12px 0' }}>
                  <RefreshCw size={13} /> Loading your Mosaics...
                </div>
              ) : mosaics.length === 0 ? (
                <div style={{ fontSize: '12.5px', color: 'var(--text-muted)', padding: '8px 0' }}>
                  No active Mosaics yet. Create a new one above.
                </div>
              ) : (
                <div
                  style={{
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border)',
                    overflow: 'hidden',
                  }}
                >
                  {mosaics.map((m, idx) => (
                    <div
                      key={m.id}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        padding: '11px 14px',
                        background: 'var(--bg-secondary)',
                        borderBottom: idx < mosaics.length - 1 ? '1px solid var(--border)' : undefined,
                      }}
                    >
                      <button
                        type="button"
                        disabled={savingId !== null || selectedBookmarks.length === 0}
                        onClick={() => void handleAppendToExisting(m)}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                          textAlign: 'left',
                          cursor: savingId !== null ? 'default' : 'pointer',
                          opacity: savingId !== null && savingId !== m.id ? 0.5 : 1,
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontSize: '13px',
                              fontWeight: 600,
                              color: 'var(--text-primary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {m.title}
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                            {m.blockCount} tiles · {m.isAnonymous ? 'Anonymous' : 'Named'}
                            {m.sections && m.sections.length > 0 ? ` · ${m.sections.length} sections` : ''}
                          </div>
                        </div>
                        <span
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 600,
                            color: 'var(--text-primary)',
                            flexShrink: 0,
                          }}
                        >
                          {savingId === m.id ? 'Adding…' : 'Append'}
                        </span>
                      </button>

                      {m.sections && m.sections.length > 1 && (
                        <select
                          aria-label={`Target section for ${m.title}`}
                          value={sectionChoice[m.id] ?? m.sections[m.sections.length - 1]?.id ?? ''}
                          onChange={(e) =>
                            setSectionChoice((prev) => ({ ...prev, [m.id]: e.target.value }))
                          }
                          style={{
                            padding: '4px 8px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            color: 'var(--text-secondary)',
                            fontSize: '11.5px',
                            alignSelf: 'flex-start',
                          }}
                        >
                          {m.sections.map((sec, sIdx) => (
                            <option key={sec.id} value={sec.id}>
                              Into: {sec.heading?.trim() || `Section ${sIdx + 1}`}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {error && (
                <div style={{ fontSize: '12px', color: 'var(--rose)' }}>{error}</div>
              )}
            </>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            padding: '12px 18px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg-secondary)',
          }}
        >
          <button
            type="button"
            onClick={closeModal}
            style={{
              padding: '6px 14px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              color: 'var(--text-primary)',
              fontSize: '12.5px',
              fontWeight: 500,
            }}
          >
            {result ? 'Done' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
};
