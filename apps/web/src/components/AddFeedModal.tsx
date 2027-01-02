import React, { useEffect, useState } from 'react';
import { Rss, Trash2, X } from 'lucide-react';
import type {
  Collection,
  FeedMaxItems,
  FeedRetentionDays,
  FeedSource,
} from '@tessera/schemas';
import { useLibraryStore } from '../store/useLibraryStore.js';

export interface AddFeedModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultFolderId?: string | null;
  feedToEdit?: FeedSource | null;
  onSaved?: (feed: FeedSource) => void;
}

const RETENTION_OPTIONS: FeedRetentionDays[] = [7, 15, 30];
const MAX_ITEMS_OPTIONS: FeedMaxItems[] = [50, 100, 250];

export const AddFeedModal: React.FC<AddFeedModalProps> = ({
  isOpen,
  onClose,
  defaultFolderId = null,
  feedToEdit = null,
  onSaved,
}) => {
  const collections = useLibraryStore((s) => s.collections);
  const addFeedSource = useLibraryStore((s) => s.addFeedSource);
  const updateFeedSource = useLibraryStore((s) => s.updateFeedSource);
  const deleteFeedSource = useLibraryStore((s) => s.deleteFeedSource);

  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [folderId, setFolderId] = useState<string>(defaultFolderId ?? '');
  const [retentionDays, setRetentionDays] = useState<FeedRetentionDays>(30);
  const [maxItems, setMaxItems] = useState<FeedMaxItems>(100);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (feedToEdit) {
      setUrl(feedToEdit.url);
      setTitle(feedToEdit.title);
      setFolderId(feedToEdit.folderId ?? '');
      setRetentionDays(feedToEdit.retentionDays);
      setMaxItems(feedToEdit.maxItems);
      setEnabled(feedToEdit.enabled);
    } else {
      setUrl('');
      setTitle('');
      setFolderId(defaultFolderId ?? '');
      setRetentionDays(30);
      setMaxItems(100);
      setEnabled(true);
    }
    setError(null);
  }, [isOpen, feedToEdit, defaultFolderId]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = url.trim();
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setError('Feed URL must start with http:// or https://');
        return;
      }
    } catch {
      setError('Enter a valid RSS or Atom feed URL.');
      return;
    }

    if (feedToEdit) {
      const updated = updateFeedSource(feedToEdit.id, {
        url: trimmedUrl,
        title: title.trim() || feedToEdit.title,
        folderId: folderId || null,
        retentionDays,
        maxItems,
        enabled,
      });
      if (updated) onSaved?.(updated);
    } else {
      const created = addFeedSource({
        url: trimmedUrl,
        ...(title.trim() ? { title: title.trim() } : {}),
        folderId: folderId || null,
        retentionDays,
        maxItems,
        enabled,
      });
      onSaved?.(created);
    }
    onClose();
  };

  const handleDelete = () => {
    if (!feedToEdit) return;
    deleteFeedSource(feedToEdit.id);
    onClose();
  };

  const fieldStyle: React.CSSProperties = {
    width: '100%',
    padding: '8px 10px',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--surface)',
    border: '1px solid var(--border)',
    color: 'var(--text-primary)',
    fontSize: '13px',
    outline: 'none',
  };

  const labelStyle: React.CSSProperties = {
    fontSize: '11.5px',
    fontWeight: 600,
    color: 'var(--text-secondary)',
    marginBottom: '4px',
    display: 'block',
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-feed-title"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        backgroundColor: 'rgba(5, 7, 12, 0.78)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '460px',
          background: 'var(--surface-elevated)',
          border: '1px solid var(--border-hover)',
          borderRadius: 'var(--radius-lg)',
          padding: '20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          boxShadow: 'var(--shadow-lg)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Rss size={16} style={{ color: 'var(--accent)' }} />
            <h2 id="add-feed-title" style={{ margin: 0, fontSize: '15px', fontWeight: 650 }}>
              {feedToEdit ? 'Edit RSS Feed' : 'Add RSS / Atom Feed'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{ color: 'var(--text-muted)', cursor: 'pointer', padding: '4px' }}
          >
            <X size={16} />
          </button>
        </div>

        <p style={{ margin: 0, fontSize: '11.5px', color: 'var(--text-muted)', lineHeight: 1.45 }}>
          Feed subscriptions are end-to-end encrypted. Articles are cached locally and automatically
          expire — click <strong>Keep</strong> on any post to save it as a permanent bookmark.
        </p>

        <div>
          <label htmlFor="rss-url-input" style={labelStyle}>
            Feed URL *
          </label>
          <input
            id="rss-url-input"
            type="url"
            autoFocus
            required
            placeholder="https://example.com/feed.xml"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setError(null);
            }}
            style={fieldStyle}
          />
        </div>

        <div>
          <label htmlFor="rss-title-input" style={labelStyle}>
            Display Name (optional)
          </label>
          <input
            id="rss-title-input"
            type="text"
            maxLength={128}
            placeholder="Auto-derived from domain if empty"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            style={fieldStyle}
          />
        </div>

        <div>
          <label htmlFor="rss-folder-select" style={labelStyle}>
            Folder
          </label>
          <select
            id="rss-folder-select"
            value={folderId}
            onChange={(e) => setFolderId(e.target.value)}
            style={fieldStyle}
          >
            <option value="">Unfiled</option>
            {collections.map((c: Collection) => (
              <option key={c.id} value={c.id}>
                {c.folderKind === 'feed' ? `RSS · ${c.name}` : c.name}
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
          <div>
            <label htmlFor="rss-retention-select" style={labelStyle}>
              Auto-Delete After
            </label>
            <select
              id="rss-retention-select"
              value={retentionDays}
              onChange={(e) => setRetentionDays(Number(e.target.value) as FeedRetentionDays)}
              style={fieldStyle}
            >
              {RETENTION_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  {days} days
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="rss-max-select" style={labelStyle}>
              Max Cached Posts
            </label>
            <select
              id="rss-max-select"
              value={maxItems}
              onChange={(e) => setMaxItems(Number(e.target.value) as FeedMaxItems)}
              style={fieldStyle}
            >
              {MAX_ITEMS_OPTIONS.map((max) => (
                <option key={max} value={max}>
                  {max} posts
                </option>
              ))}
            </select>
          </div>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <span>Enabled (fetch updates when opening this folder)</span>
        </label>

        {error && (
          <div style={{ fontSize: '12px', color: '#f87171', padding: '6px 10px', borderRadius: 'var(--radius-sm)', background: 'rgba(248,113,113,0.1)' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginTop: '4px' }}>
          {feedToEdit ? (
            <button
              type="button"
              onClick={handleDelete}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '7px 10px',
                borderRadius: 'var(--radius-sm)',
                color: '#f87171',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Trash2 size={13} />
              <span>Remove</span>
            </button>
          ) : (
            <span />
          )}

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '7px 12px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border)',
                color: 'var(--text-secondary)',
                fontSize: '12.5px',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              style={{
                padding: '7px 14px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--accent)',
                color: 'var(--accent-contrast)',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {feedToEdit ? 'Save Feed' : 'Add Feed'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
