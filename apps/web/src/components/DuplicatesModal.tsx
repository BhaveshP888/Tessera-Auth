import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Layers,
  Lock,
  Trash2,
  X,
} from 'lucide-react';
import { findDuplicateGroups, type DuplicateGroup } from '@tessera/core';
import type { Bookmark } from '@tessera/schemas';

import { useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';

function scoreKeepCandidate(bookmark: Bookmark): number {
  let score = 0;
  if (bookmark.notes.trim()) score += 40;
  if (bookmark.readerContent) score += 35;
  if (bookmark.archiveSnapshot) score += 30;
  if (bookmark.highlights?.length) score += 25 + bookmark.highlights.length * 2;
  if (bookmark.previewImageUrl.trim()) score += 15;
  if (bookmark.description.trim()) score += 10;
  if (bookmark.collectionId) score += 10;
  if (bookmark.tags.length > 0) score += Math.min(20, bookmark.tags.length * 4);
  if (bookmark.isPinned) score += 8;
  if (bookmark.isFavorite) score += 6;
  return score;
}

function pickSuggestedPrimaryId(group: DuplicateGroup): string {
  const ranked = [...group.bookmarks].sort((a, b) => {
    const scoreDiff = scoreKeepCandidate(b) - scoreKeepCandidate(a);
    if (scoreDiff !== 0) return scoreDiff;
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
  return ranked[0]?.id ?? group.bookmarks[0]?.id ?? '';
}

function summarizeDetails(bookmark: Bookmark): string {
  const parts: string[] = [];
  if (bookmark.tags.length > 0) parts.push(`${bookmark.tags.length} tag${bookmark.tags.length === 1 ? '' : 's'}`);
  if (bookmark.notes.trim()) parts.push('notes');
  if (bookmark.description.trim()) parts.push('description');
  if (bookmark.previewImageUrl.trim()) parts.push('preview');
  if (bookmark.readerContent) parts.push('reader');
  if (bookmark.highlights?.length) {
    parts.push(`${bookmark.highlights.length} highlight${bookmark.highlights.length === 1 ? '' : 's'}`);
  }
  if (bookmark.archiveSnapshot) parts.push('snapshot');
  if (bookmark.isPinned) parts.push('pinned');
  if (bookmark.isFavorite) parts.push('favorite');
  return parts.length > 0 ? parts.join(' · ') : 'Minimal details';
}

function safeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

export const DuplicatesModal: React.FC = () => {
  const closeModal = useUIStore((s) => s.closeModal);
  const bookmarks = useLibraryStore((s) => s.bookmarks);
  const collections = useLibraryStore((s) => s.collections);
  const isVaultUnlocked = useLibraryStore((s) => s.isVaultUnlocked);
  const mergeDuplicateBookmarks = useLibraryStore((s) => s.mergeDuplicateBookmarks);
  const deleteBookmark = useLibraryStore((s) => s.deleteBookmark);

  const groups = useMemo(
    () => findDuplicateGroups(bookmarks, { isVaultUnlocked }),
    [bookmarks, isVaultUnlocked],
  );

  const collectionNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const col of collections) {
      map.set(col.id, col.name);
    }
    return map;
  }, [collections]);

  const totalExtraCopies = useMemo(
    () => groups.reduce((sum, g) => sum + Math.max(0, g.bookmarks.length - 1), 0),
    [groups],
  );

  const [selectedPrimary, setSelectedPrimary] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        closeModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [closeModal]);

  const resolvePrimaryId = (group: DuplicateGroup): string => {
    const chosen = selectedPrimary[group.key];
    if (chosen && group.bookmarks.some((b) => b.id === chosen)) {
      return chosen;
    }
    return pickSuggestedPrimaryId(group);
  };

  const handleMergeGroup = (group: DuplicateGroup): void => {
    setError(null);
    setMessage(null);
    const primaryId = resolvePrimaryId(group);
    const duplicateIds = group.bookmarks
      .filter((item) => item.id !== primaryId)
      .map((item) => item.id);
    if (!primaryId || duplicateIds.length === 0) return;

    const res = mergeDuplicateBookmarks(primaryId, duplicateIds);
    if (!res.success) {
      setError(res.error ?? 'Failed to merge duplicate bookmarks.');
      return;
    }
    setMessage(
      `Merged group and moved ${duplicateIds.length} duplicate${duplicateIds.length === 1 ? '' : 's'} to Trash.`,
    );
  };

  const handleMergeAll = (): void => {
    setError(null);
    setMessage(null);
    let mergedGroups = 0;
    let trashedCount = 0;
    for (const group of groups) {
      const primaryId = resolvePrimaryId(group);
      const duplicateIds = group.bookmarks
        .filter((item) => item.id !== primaryId)
        .map((item) => item.id);
      if (!primaryId || duplicateIds.length === 0) continue;
      const res = mergeDuplicateBookmarks(primaryId, duplicateIds);
      if (!res.success) {
        setError(res.error ?? 'Failed while merging duplicate groups.');
        return;
      }
      mergedGroups += 1;
      trashedCount += duplicateIds.length;
    }
    if (mergedGroups > 0) {
      setMessage(
        `Merged ${mergedGroups} group${mergedGroups === 1 ? '' : 's'} — moved ${trashedCount} duplicate${trashedCount === 1 ? '' : 's'} to Trash.`,
      );
    }
  };

  const handleDeleteSingle = (bookmark: Bookmark): void => {
    setError(null);
    setMessage(null);
    const ok = deleteBookmark(bookmark.id);
    if (!ok) {
      setError('Could not move bookmark to Trash.');
      return;
    }
    setMessage(`Moved "${bookmark.title}" to Trash.`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="duplicates-modal-title"
      onClick={closeModal}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        background: 'rgba(0, 0, 0, 0.72)',
        backdropFilter: 'blur(4px)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '640px',
          maxHeight: '85vh',
          background: 'var(--bg-secondary)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '12px',
            padding: '18px 20px 14px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Copy size={17} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
              <h2
                id="duplicates-modal-title"
                style={{ fontSize: '16px', fontWeight: 600, color: 'var(--text-primary)' }}
              >
                Duplicate Bookmarks
              </h2>
            </div>
            <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px', lineHeight: 1.45 }}>
              Detected by normalized URL (ignoring tracking params like <code>utm_*</code>). Tessera
              suggests keeping the richest copy and moving extras to Trash — notes, tags, highlights,
              and snapshots are combined when merging.
            </p>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="Close modal"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '28px',
              height: '28px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid transparent',
              background: 'transparent',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '14px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          {error && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '9px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(239, 68, 68, 0.12)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                color: '#fca5a5',
                fontSize: '12px',
              }}
            >
              <AlertCircle size={14} style={{ flexShrink: 0 }} />
              <span>{error}</span>
            </div>
          )}

          {message && (
            <div
              role="status"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '9px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(16, 185, 129, 0.1)',
                border: '1px solid rgba(16, 185, 129, 0.25)',
                color: '#6ee7b7',
                fontSize: '12px',
              }}
            >
              <CheckCircle2 size={14} style={{ flexShrink: 0 }} />
              <span>{message}</span>
            </div>
          )}

          {groups.length === 0 ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                padding: '32px 16px',
                textAlign: 'center',
                color: 'var(--text-muted)',
              }}
            >
              <CheckCircle2 size={24} style={{ color: '#6ee7b7' }} />
              <strong style={{ fontSize: '13.5px', color: 'var(--text-primary)' }}>
                No duplicate bookmarks found
              </strong>
              <p style={{ fontSize: '12px', maxWidth: '320px', lineHeight: 1.45 }}>
                All active bookmarks in your visible library have unique URLs.
              </p>
            </div>
          ) : (
            groups.map((group) => {
              const primaryId = resolvePrimaryId(group);
              const suggestedId = pickSuggestedPrimaryId(group);
              const sampleUrl = group.bookmarks[0]?.url ?? '';
              const isVaultGroup = Boolean(group.bookmarks[0]?.isVault);

              return (
                <div
                  key={group.key}
                  style={{
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-md)',
                    padding: '12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                      {isVaultGroup && (
                        <Lock size={12} style={{ color: 'var(--amber)', flexShrink: 0 }} />
                      )}
                      <span
                        style={{
                          fontSize: '11.5px',
                          fontFamily: 'var(--font-mono)',
                          color: 'var(--text-secondary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={sampleUrl}
                      >
                        {safeHostname(sampleUrl)} · {group.bookmarks.length} copies
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleMergeGroup(group)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        padding: '5px 10px',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid transparent',
                        background: 'var(--accent)',
                        color: 'var(--accent-contrast)',
                        fontSize: '11.5px',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      <Layers size={12} />
                      <span>Merge & Trash ({group.bookmarks.length - 1})</span>
                    </button>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {group.bookmarks.map((bookmark) => {
                      const isPrimary = bookmark.id === primaryId;
                      const isSuggestedKeep = bookmark.id === suggestedId;
                      const collectionLabel = bookmark.collectionId
                        ? collectionNames.get(bookmark.collectionId)
                        : null;

                      return (
                        <div
                          key={bookmark.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '10px',
                            padding: '8px 10px',
                            borderRadius: 'var(--radius-sm)',
                            border: `1px solid ${isPrimary ? 'var(--border-hover)' : 'var(--border)'}`,
                            background: isPrimary ? 'var(--surface-hover)' : 'var(--bg-secondary)',
                          }}
                        >
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: '8px',
                              flex: 1,
                              minWidth: 0,
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="radio"
                              name={`primary-${group.key}`}
                              checked={isPrimary}
                              onChange={() =>
                                setSelectedPrimary((prev) => ({ ...prev, [group.key]: bookmark.id }))
                              }
                              style={{ marginTop: '3px', flexShrink: 0 }}
                            />
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  flexWrap: 'wrap',
                                }}
                              >
                                <span
                                  style={{
                                    fontSize: '12.5px',
                                    fontWeight: 600,
                                    color: 'var(--text-primary)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                    maxWidth: '340px',
                                  }}
                                >
                                  {bookmark.title}
                                </span>
                                {isPrimary ? (
                                  <span
                                    style={{
                                      fontSize: '9.5px',
                                      fontFamily: 'var(--font-mono)',
                                      padding: '1px 5px',
                                      borderRadius: '4px',
                                      background: 'rgba(16, 185, 129, 0.14)',
                                      color: '#6ee7b7',
                                      fontWeight: 600,
                                    }}
                                  >
                                    {isSuggestedKeep ? 'KEEP · SUGGESTED' : 'KEEP'}
                                  </span>
                                ) : (
                                  <span
                                    style={{
                                      fontSize: '9.5px',
                                      fontFamily: 'var(--font-mono)',
                                      padding: '1px 5px',
                                      borderRadius: '4px',
                                      background: 'rgba(245, 158, 11, 0.14)',
                                      color: '#fcd34d',
                                      fontWeight: 600,
                                    }}
                                  >
                                    SUGGESTED DELETE
                                  </span>
                                )}
                              </div>
                              <div
                                style={{
                                  fontSize: '11px',
                                  color: 'var(--text-muted)',
                                  marginTop: '2px',
                                }}
                              >
                                {summarizeDetails(bookmark)}
                                {collectionLabel ? ` · ${collectionLabel}` : ''}
                                {` · ${new Date(bookmark.createdAt).toLocaleDateString()}`}
                              </div>
                            </div>
                          </label>

                          <button
                            type="button"
                            onClick={() => handleDeleteSingle(bookmark)}
                            title="Move just this copy to Trash"
                            aria-label={`Move duplicate ${bookmark.title} to Trash`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              padding: '5px',
                              borderRadius: 'var(--radius-sm)',
                              border: '1px solid var(--border)',
                              background: 'transparent',
                              color: 'var(--text-muted)',
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            padding: '12px 20px',
            borderTop: '1px solid var(--border)',
          }}
        >
          <span style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
            {groups.length > 0
              ? `${groups.length} group${groups.length === 1 ? '' : 's'} · ${totalExtraCopies} duplicate${totalExtraCopies === 1 ? '' : 's'} suggested for deletion`
              : 'Library is clean'}
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              onClick={closeModal}
              style={{
                padding: '6px 12px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--text-secondary)',
                fontSize: '12px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              Close
            </button>
            {groups.length > 1 && (
              <button
                type="button"
                onClick={handleMergeAll}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 13px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid transparent',
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <Layers size={13} />
                <span>Merge All ({totalExtraCopies})</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
