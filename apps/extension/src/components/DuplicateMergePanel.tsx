import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Copy, Loader2, X } from 'lucide-react';
import type { DuplicateGroup } from '@tessera/core';
import type { Bookmark } from '@tessera/schemas';

export interface DuplicateMergePanelProps {
  groups: readonly DuplicateGroup[];
  onMerge: (
    primaryId: string,
    duplicateIds: string[],
  ) => Promise<{ success: boolean; error?: string }>;
  onClose?: () => void;
}

function pickDefaultPrimaryId(group: DuplicateGroup): string {
  const sorted = [...group.bookmarks].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  return sorted[0]?.id ?? group.bookmarks[0]?.id ?? '';
}

function summarizeBookmark(bookmark: Bookmark): string {
  const parts: string[] = [];
  if (bookmark.tags.length > 0) parts.push(`${bookmark.tags.length} tag${bookmark.tags.length === 1 ? '' : 's'}`);
  if (bookmark.notes) parts.push('notes');
  if (bookmark.readerContent) parts.push('reader');
  if (bookmark.highlights?.length) {
    parts.push(`${bookmark.highlights.length} highlight${bookmark.highlights.length === 1 ? '' : 's'}`);
  }
  if (bookmark.archiveSnapshot) parts.push('snapshot');
  if (bookmark.isPinned) parts.push('pinned');
  if (bookmark.isFavorite) parts.push('favorite');
  return parts.length > 0 ? parts.join(' · ') : 'No extra details';
}

function safeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

export const DuplicateMergePanel: React.FC<DuplicateMergePanelProps> = ({
  groups,
  onMerge,
  onClose,
}) => {
  const [selectedPrimary, setSelectedPrimary] = useState<Record<string, string>>({});
  const [busyGroupKey, setBusyGroupKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const handleMergeGroup = async (group: DuplicateGroup): Promise<void> => {
    if (busyGroupKey) return;
    const primaryId =
      selectedPrimary[group.key] &&
      group.bookmarks.some((item) => item.id === selectedPrimary[group.key])
        ? selectedPrimary[group.key]!
        : pickDefaultPrimaryId(group);
    const duplicateIds = group.bookmarks
      .filter((item) => item.id !== primaryId)
      .map((item) => item.id);
    if (!primaryId || duplicateIds.length === 0) return;

    setError(null);
    setMessage(null);
    setBusyGroupKey(group.key);
    try {
      const res = await onMerge(primaryId, duplicateIds);
      if (!res.success) {
        setError(res.error ?? 'Failed to merge duplicate bookmarks.');
        return;
      }
      setMessage(
        `Merged ${duplicateIds.length} duplicate${duplicateIds.length === 1 ? '' : 's'} into the selected bookmark.`,
      );
    } finally {
      setBusyGroupKey(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Copy size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
            <strong style={{ fontSize: '13px' }}>Duplicate Bookmarks</strong>
          </div>
          <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '3px', lineHeight: 1.45 }}>
            Choose the primary record for each group. Notes, tags, highlights, reader content, and
            snapshots are combined; merged duplicates move to Trash.
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            className="tessera-btn-icon"
            aria-label="Close duplicate merge"
            title="Close"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        )}
      </div>

      {(error || message) && (
        <div
          role={error ? 'alert' : 'status'}
          className={`tessera-alert ${error ? 'tessera-alert-danger' : 'tessera-alert-success'}`}
          style={{ padding: '7px 9px', fontSize: '11.5px' }}
        >
          {error ? (
            <AlertCircle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
          ) : (
            <CheckCircle2 size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
          )}
          <span>{error ?? message}</span>
        </div>
      )}

      {groups.length === 0 ? (
        <p style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
          No active duplicate bookmarks were found.
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {groups.map((group, groupIndex) => {
            const selectedId = selectedPrimary[group.key];
            const primaryId =
              selectedId && group.bookmarks.some((item) => item.id === selectedId)
                ? selectedId
                : pickDefaultPrimaryId(group);
            const isBusy = busyGroupKey === group.key;
            return (
              <div
                key={group.key}
                role="group"
                aria-label={`Duplicate group ${groupIndex + 1}`}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '8px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  background: 'var(--surface)',
                }}
              >
                <div style={{ fontSize: '10.5px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                  {safeHostname(group.bookmarks[0]?.url ?? '')}
                </div>
                {group.bookmarks.map((bookmark) => {
                  const isPrimary = bookmark.id === primaryId;
                  return (
                    <label
                      key={bookmark.id}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '7px',
                        padding: '6px 7px',
                        borderRadius: 'var(--radius-sm)',
                        border: `1px solid ${isPrimary ? 'var(--accent)' : 'var(--border)'}`,
                        background: isPrimary ? 'var(--surface-elevated)' : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="radio"
                        name={`duplicate-primary-${groupIndex}`}
                        value={bookmark.id}
                        checked={isPrimary}
                        onChange={() =>
                          setSelectedPrimary((previous) => ({
                            ...previous,
                            [group.key]: bookmark.id,
                          }))
                        }
                        style={{ marginTop: '3px' }}
                      />
                      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <span style={{ fontSize: '12px', fontWeight: 600, wordBreak: 'break-word' }}>
                          {bookmark.title}
                        </span>
                        <span
                          style={{
                            fontSize: '10.5px',
                            color: 'var(--text-muted)',
                            wordBreak: 'break-all',
                          }}
                        >
                          {bookmark.url}
                        </span>
                        <span style={{ fontSize: '10.5px', color: 'var(--text-secondary)' }}>
                          {isPrimary ? 'Primary · ' : ''}
                          {summarizeBookmark(bookmark)}
                        </span>
                      </span>
                    </label>
                  );
                })}
                <button
                  type="button"
                  className="tessera-btn tessera-btn-primary tessera-btn-compact"
                  style={{ alignSelf: 'flex-start' }}
                  disabled={Boolean(busyGroupKey)}
                  onClick={() => void handleMergeGroup(group)}
                >
                  {isBusy ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Copy size={12} />
                  )}
                  <span>
                    {isBusy
                      ? 'Merging...'
                      : `Merge ${group.bookmarks.length - 1} duplicate${group.bookmarks.length - 1 === 1 ? '' : 's'}`}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
