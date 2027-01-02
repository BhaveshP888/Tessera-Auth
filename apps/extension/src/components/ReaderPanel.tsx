import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Download,
  Highlighter,
  Layers,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { formatArchiveBytes, searchPassages } from '@tessera/core';
import type { Bookmark, Highlight } from '@tessera/schemas';

import { captureFullPageSnapshotForTab } from '../shared/tab-snapshot.js';
import { useExtensionStore } from '../shared/useExtensionStore.js';

export interface ReaderPanelProps {
  bookmark: Bookmark;
  onClose: () => void;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlightedText(
  text: string,
  highlights: readonly Highlight[] | undefined,
): React.ReactNode {
  const terms = Array.from(
    new Set(
      (highlights ?? [])
        .map((highlight) => highlight.text.trim())
        .filter((term) => term.length > 0 && text.toLowerCase().includes(term.toLowerCase())),
    ),
  ).sort((a, b) => b.length - a.length);
  if (terms.length === 0) return text;

  const pattern = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(pattern);
  return parts.map((part, index) => {
    if (index % 2 === 1) {
      return (
        <mark
          key={`${index}-${part.slice(0, 12)}`}
          style={{
            background: 'rgba(253, 230, 138, 0.30)',
            color: 'inherit',
            padding: '0 1px',
            borderRadius: '2px',
          }}
        >
          {part}
        </mark>
      );
    }
    return <React.Fragment key={`text-${index}`}>{part}</React.Fragment>;
  });
}

export const ReaderPanel: React.FC<ReaderPanelProps> = ({ bookmark, onClose }) => {
  const captureReader = useExtensionStore((s) => s.captureReader);
  const archiveBookmark = useExtensionStore((s) => s.archiveBookmark);
  const saveFullArchiveHtml = useExtensionStore((s) => s.saveFullArchiveHtml);
  const loadFullArchiveHtml = useExtensionStore((s) => s.loadFullArchiveHtml);
  const deleteFullArchive = useExtensionStore((s) => s.deleteFullArchive);
  const checkLinkHealth = useExtensionStore((s) => s.checkLinkHealth);
  const addHighlight = useExtensionStore((s) => s.addHighlight);
  const removeHighlight = useExtensionStore((s) => s.removeHighlight);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [contentQuery, setContentQuery] = useState('');
  const [selectedText, setSelectedText] = useState('');
  const [selectedParagraph, setSelectedParagraph] = useState<number | undefined>(undefined);
  const [highlightNote, setHighlightNote] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const readerContent = bookmark.readerContent;
  const archiveSnapshot = bookmark.archiveSnapshot;
  const paragraphs = useMemo(
    () =>
      readerContent?.paragraphs?.length
        ? readerContent.paragraphs
        : archiveSnapshot?.paragraphs?.length
          ? archiveSnapshot.paragraphs
          : readerContent?.text
            ? [readerContent.text]
            : archiveSnapshot?.text
              ? [archiveSnapshot.text]
              : [],
    [archiveSnapshot, readerContent],
  );

  const visiblePassages = useMemo(
    () => searchPassages(paragraphs, contentQuery),
    [contentQuery, paragraphs],
  );

  const highlights = bookmark.highlights ?? [];
  const linkHealth = bookmark.linkHealth;
  const linkBroken = linkHealth?.status === 'broken' || linkHealth?.status === 'unreachable';

  const runAction = async (
    action: string,
    fn: () => Promise<{ success: boolean; error?: string }>,
    successMessage: string,
  ): Promise<void> => {
    if (busyAction) return;
    setError(null);
    setStatusMessage(null);
    setBusyAction(action);
    try {
      const res = await fn();
      if (!res.success) {
        setError(res.error ?? 'Action failed.');
      } else {
        setStatusMessage(successMessage);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleCapture = () =>
    void runAction('capture', () => captureReader(bookmark.id), 'Reader content captured locally.');

  const handleArchive = () =>
    void runAction(
      'archive',
      () => archiveBookmark(bookmark.id),
      'Archive snapshot saved locally.',
    );

  const handleFullSnapshot = () =>
    void runAction(
      'full-snapshot',
      async () => {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const activeTab = tabs[0];
        if (!activeTab?.id || !activeTab.url || !/^https?:\/\//i.test(activeTab.url)) {
          return {
            success: false,
            error: 'Open this bookmark in the active tab to capture a full-page snapshot.',
          };
        }
        const captured = await captureFullPageSnapshotForTab(activeTab.id);
        if (!captured.success || !captured.html) {
          return { success: false, error: captured.error ?? 'Failed to capture active tab.' };
        }
        return saveFullArchiveHtml(bookmark.id, captured.html, {
          source: 'extension',
          finalUrl: captured.finalUrl,
          title: captured.title || bookmark.title,
          truncatedAssets: captured.truncatedAssets,
        });
      },
      'Full-page HTML snapshot encrypted & saved.',
    );

  const handleDownloadFullSnapshot = async () => {
    setError(null);
    const res = await loadFullArchiveHtml(bookmark.id);
    if (!res.success || !res.html) {
      setError(res.error ?? 'Could not load snapshot.');
      return;
    }
    const slug = bookmark.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'snapshot';
    const blob = new Blob([res.html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDeleteFullSnapshot = () =>
    void runAction(
      'delete-snapshot',
      () => deleteFullArchive(bookmark.id),
      'Full-page snapshot deleted.',
    );

  const handleCheckLink = () =>
    void runAction(
      'check',
      () => checkLinkHealth(bookmark.id),
      'Link health checked directly from this device.',
    );

  const handleAddHighlight = async () => {
    const text = selectedText.trim();
    if (!text || busyAction) return;
    setError(null);
    setStatusMessage(null);
    setBusyAction('highlight');
    try {
      const res = await addHighlight(bookmark.id, {
        text,
        note: highlightNote.trim() || undefined,
        ...(selectedParagraph !== undefined ? { paragraphIndex: selectedParagraph } : {}),
      });
      if (!res.success) {
        setError(res.error ?? 'Failed to add highlight.');
      } else {
        setSelectedText('');
        setHighlightNote('');
        setSelectedParagraph(undefined);
        setStatusMessage('Highlight saved with the bookmark.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveHighlight = async (highlightId: string): Promise<void> => {
    setError(null);
    const res = await removeHighlight(bookmark.id, highlightId);
    if (!res.success) setError(res.error ?? 'Failed to remove highlight.');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <BookOpen size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
            <strong style={{ fontSize: '13px', wordBreak: 'break-word' }}>
              {readerContent?.title || archiveSnapshot?.title || bookmark.title}
            </strong>
          </div>
          <div style={{ fontSize: '10.5px', color: 'var(--text-muted)', marginTop: '2px' }}>
            {readerContent
              ? `Reader mode · ${readerContent.wordCount} words · ${readerContent.readingMinutes} min`
              : archiveSnapshot
                ? `Archive snapshot · ${archiveSnapshot.wordCount} words`
                : 'No saved page content yet'}
          </div>
        </div>
        <button
          type="button"
          className="tessera-btn-icon"
          aria-label="Close reader mode"
          title="Close reader"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
        <button
          type="button"
          className="tessera-btn tessera-btn-secondary tessera-btn-compact"
          disabled={Boolean(busyAction)}
          onClick={handleCapture}
          title="Fetch the page directly from its origin and save readable text locally"
        >
          {busyAction === 'capture' ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <RefreshCw size={12} />
          )}
          <span>{readerContent ? 'Refresh Reader' : 'Capture Reader'}</span>
        </button>
        <button
          type="button"
          className="tessera-btn tessera-btn-secondary tessera-btn-compact"
          disabled={Boolean(busyAction)}
          onClick={handleArchive}
          title="Save an offline readable text snapshot locally"
        >
          {busyAction === 'archive' ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <Archive size={12} />
          )}
          <span>{archiveSnapshot ? 'Refresh Text' : 'Save Text'}</span>
        </button>
        <button
          type="button"
          className="tessera-btn tessera-btn-secondary tessera-btn-compact"
          disabled={Boolean(busyAction)}
          onClick={handleFullSnapshot}
          title="Capture the live active tab as a self-contained HTML snapshot (zero-AGPL, encrypted)"
        >
          {busyAction === 'full-snapshot' ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <Layers size={12} />
          )}
          <span>{bookmark.fullArchive ? 'Recapture HTML' : 'Full Snapshot'}</span>
        </button>
        {bookmark.fullArchive && (
          <>
            <button
              type="button"
              className="tessera-btn tessera-btn-secondary tessera-btn-compact"
              disabled={Boolean(busyAction)}
              onClick={() => void handleDownloadFullSnapshot()}
              title={`Download sanitized HTML snapshot (${formatArchiveBytes(bookmark.fullArchive.byteLength)})`}
            >
              <Download size={12} />
              <span>{formatArchiveBytes(bookmark.fullArchive.byteLength)}</span>
            </button>
            <button
              type="button"
              className="tessera-btn tessera-btn-secondary tessera-btn-compact"
              disabled={Boolean(busyAction)}
              onClick={handleDeleteFullSnapshot}
              title="Delete saved full-page HTML snapshot"
              aria-label="Delete saved full-page HTML snapshot"
            >
              <Trash2 size={12} />
            </button>
          </>
        )}
        <button
          type="button"
          className="tessera-btn tessera-btn-secondary tessera-btn-compact"
          disabled={Boolean(busyAction)}
          onClick={handleCheckLink}
          title="Check this link directly from this device"
        >
          {busyAction === 'check' ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <Link2 size={12} />
          )}
          <span>Check Link</span>
        </button>
      </div>

      {linkHealth && (
        <div
          style={{
            fontSize: '11px',
            color: linkBroken ? 'var(--danger-text)' : 'var(--text-secondary)',
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
            flexWrap: 'wrap',
          }}
        >
          <span>
            Link: {linkHealth.status}
            {linkHealth.statusCode !== undefined ? ` (${linkHealth.statusCode})` : ''}
            {' · '}
            checked {new Date(linkHealth.checkedAt).toLocaleString()}
          </span>
          {linkHealth.consecutiveFailures > 1 && (
            <span>· {linkHealth.consecutiveFailures} consecutive failures</span>
          )}
        </div>
      )}

      {(error || statusMessage) && (
        <div
          role={error ? 'alert' : 'status'}
          className={`tessera-alert ${error ? 'tessera-alert-danger' : ''}`}
          style={{ padding: '7px 9px', fontSize: '11.5px' }}
        >
          {error ? (
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
          ) : (
            <BookOpen size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
          )}
          <span>{error ?? statusMessage}</span>
        </div>
      )}

      {!readerContent && !archiveSnapshot ? (
        <div
          style={{
            padding: '16px 12px',
            border: '1px dashed var(--border)',
            borderRadius: 'var(--radius-sm)',
            textAlign: 'center',
            fontSize: '12px',
            color: 'var(--text-secondary)',
            lineHeight: 1.45,
          }}
        >
          Capture the page locally to read it without clutter, search saved page text, or keep an
          offline archive snapshot. Page content is fetched directly from the site only when you
          request it.
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center' }}>
              <Search
                size={12}
                style={{ position: 'absolute', left: '8px', color: 'var(--text-muted)' }}
                aria-hidden="true"
              />
              <input
                type="search"
                className="tessera-input"
                style={{ paddingLeft: '26px', fontSize: '11.5px', width: '100%' }}
                placeholder="Search saved page content..."
                aria-label="Search saved page content"
                value={contentQuery}
                onChange={(e) => setContentQuery(e.target.value)}
              />
            </div>
            {contentQuery.trim() && (
              <span style={{ fontSize: '10.5px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                {visiblePassages.length} of {paragraphs.length}
              </span>
            )}
          </div>

          <div style={{ maxHeight: '240px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {visiblePassages.length === 0 ? (
              <p style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                No saved passages match this search.
              </p>
            ) : (
              visiblePassages.map((passage) => (
                <p
                  key={passage.index}
                  onMouseUp={() => {
                    const selection = window.getSelection()?.toString().trim() ?? '';
                    if (selection && selection.length <= 16_384) {
                      setSelectedText(selection);
                      setSelectedParagraph(passage.index);
                    }
                  }}
                  style={{
                    fontSize: '12px',
                    lineHeight: 1.55,
                    color: 'var(--text-secondary)',
                    whiteSpace: 'pre-wrap',
                    userSelect: 'text',
                  }}
                >
                  {renderHighlightedText(passage.text, highlights)}
                </p>
              ))
            )}
          </div>

          {selectedText && (
            <div
              style={{
                padding: '8px',
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                Selected: “{selectedText.slice(0, 140)}
                {selectedText.length > 140 ? '…' : ''}”
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input
                  type="text"
                  className="tessera-input"
                  style={{ fontSize: '11.5px', flex: 1 }}
                  placeholder="Optional highlight note..."
                  aria-label="Highlight note"
                  value={highlightNote}
                  onChange={(e) => setHighlightNote(e.target.value)}
                />
                <button
                  type="button"
                  className="tessera-btn tessera-btn-primary tessera-btn-compact"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleAddHighlight()}
                >
                  <Highlighter size={12} />
                  <span>Highlight</span>
                </button>
                <button
                  type="button"
                  className="tessera-btn-icon"
                  aria-label="Clear selection"
                  onClick={() => {
                    setSelectedText('');
                    setSelectedParagraph(undefined);
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--text-secondary)' }}>
          Highlights ({highlights.length})
        </div>
        {highlights.length === 0 ? (
          <p style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
            Select text in the saved page content to add a highlight.
          </p>
        ) : (
          highlights.map((highlight) => (
            <div
              key={highlight.id}
              style={{
                padding: '6px 8px',
                borderLeft: '2px solid var(--accent)',
                background: 'var(--surface-elevated)',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: '8px',
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: '11.5px', color: 'var(--text-primary)', wordBreak: 'break-word' }}>
                  “{highlight.text}”
                </div>
                {highlight.note && (
                  <div style={{ fontSize: '10.5px', color: 'var(--text-muted)', marginTop: '2px' }}>
                    {highlight.note}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="tessera-btn-icon"
                aria-label="Remove highlight"
                title="Remove highlight"
                onClick={() => void handleRemoveHighlight(highlight.id)}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
