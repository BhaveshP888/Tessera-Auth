import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, ImagePlus, Loader2, Square, X } from 'lucide-react';
import {
  bookmarkNeedsMetadataBackfill,
  runMetadataBackfill,
  type BackfillProgress,
} from '@tessera/core';
import type { Bookmark, UpdateBookmarkInput } from '@tessera/schemas';

import { getEngine, useFilteredBookmarks, useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { fetchMetadataHybrid } from '../utils/metadata-proxy.js';

export const RefreshPreviewsModal: React.FC = () => {
  const closeModal = useUIStore((s) => s.closeModal);
  const usePreviewProxy = useUIStore((s) => s.usePreviewProxy);
  const setUsePreviewProxy = useUIStore((s) => s.setUsePreviewProxy);
  const filteredBookmarks = useFilteredBookmarks();
  const updateBookmark = useLibraryStore((s) => s.updateBookmark);

  const candidates = useMemo(
    () => filteredBookmarks.filter(bookmarkNeedsMetadataBackfill),
    [filteredBookmarks],
  );

  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState<BackfillProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        abortRef.current?.abort();
        closeModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      abortRef.current?.abort();
    };
  }, [closeModal]);

  const handleClose = (): void => {
    abortRef.current?.abort();
    closeModal();
  };

  const handleStart = async (overrideUseProxy?: boolean): Promise<void> => {
    if (isRunning || candidates.length === 0) return;
    const effectiveProxy = overrideUseProxy ?? usePreviewProxy;
    const snapshot = [...candidates];
    const controller = new AbortController();
    abortRef.current = controller;

    setIsRunning(true);
    setProgress({
      processed: 0,
      total: snapshot.length,
      updated: 0,
      skipped: 0,
      failed: 0,
      corsOrNetworkFailed: 0,
      failureCounts: {},
      currentHost: '',
      isStopped: false,
    });

    try {
      const engine = getEngine();
      let refreshPromise: Promise<string | null> | null = null;
      const refreshAuth = async (): Promise<string | null> => {
        if (!refreshPromise) {
          refreshPromise = engine
            .checkAuthSession()
            .then((res) => (res.success ? engine.getAuthToken() : null))
            .catch(() => null)
            .finally(() => {
              refreshPromise = null;
            });
        }
        return refreshPromise;
      };
      const summary = await runMetadataBackfill(snapshot, {
        signal: controller.signal,
        ...(effectiveProxy && engine.getAuthToken()
          ? {
              fetchMetadata: (targetUrl, fetchOpts) =>
                fetchMetadataHybrid(targetUrl, {
                  isVault: Boolean(fetchOpts.skipCacheWrite),
                  useProxy: !fetchOpts.skipCacheWrite && effectiveProxy,
                  serverUrl: engine.getSyncServerUrl(),
                  authToken: engine.getAuthToken(),
                  refreshAuth,
                  timeoutMs: fetchOpts.timeoutMs,
                  signal: fetchOpts.signal,
                }),
            }
          : {}),
        applyPatch: async (bookmark: Bookmark, patch: UpdateBookmarkInput) => {
          const updated = updateBookmark(bookmark.id, patch);
          return updated ? { success: true } : { success: false, error: 'Bookmark not found' };
        },
        onProgress: (next) => setProgress(next),
      });
      setProgress(summary);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setIsRunning(false);
    }
  };

  const handleStop = (): void => {
    abortRef.current?.abort();
  };

  const total = progress?.total ?? candidates.length;
  const processed = progress?.processed ?? 0;
  const percent = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;
  const isFinished = !isRunning && progress !== null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="refresh-previews-title"
      onClick={handleClose}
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
          maxWidth: '460px',
          background: 'var(--bg-secondary)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-lg)',
          padding: '20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ImagePlus size={18} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
            <h2
              id="refresh-previews-title"
              style={{ fontSize: '16px', fontWeight: 600, color: 'var(--text-primary)' }}
            >
              Refresh Missing Previews
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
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
            }}
          >
            <X size={16} />
          </button>
        </div>

        <p style={{ fontSize: '12.5px', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
          {usePreviewProxy
            ? 'Tries direct browser fetch first, then falls back to the opt-in stateless proxy when a site blocks CORS (zero logging; Private Vault items never use the proxy).'
            : 'Fetches page HTML directly from your browser with cookies omitted (zero server proxy, skips local/LAN links).'}{' '}
          Only missing descriptions, preview images, and icons are filled — your custom titles and
          notes are never overwritten.
        </p>

        {candidates.length === 0 && !isFinished ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              padding: '10px 12px',
              borderRadius: 'var(--radius-sm)',
              background: 'rgba(16, 185, 129, 0.1)',
              border: '1px solid rgba(16, 185, 129, 0.25)',
              color: '#6ee7b7',
              fontSize: '12.5px',
            }}
          >
            <CheckCircle2 size={15} aria-hidden="true" />
            <span>Every bookmark in this view already has preview metadata.</span>
          </div>
        ) : (
          <>
            {progress && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div
                  role="progressbar"
                  aria-valuenow={processed}
                  aria-valuemin={0}
                  aria-valuemax={total}
                  aria-label="Metadata backfill progress"
                  style={{
                    width: '100%',
                    height: '7px',
                    borderRadius: '999px',
                    background: 'var(--surface-active)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${percent}%`,
                      height: '100%',
                      background: isRunning ? '#22c55e' : 'var(--accent)',
                      transition: 'width 150ms ease',
                    }}
                  />
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    fontSize: '12px',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span>
                    {isRunning
                      ? `Checking ${progress.currentHost || '...'} (${processed}/${total})`
                      : progress.isStopped
                        ? `Stopped at ${processed}/${total}`
                        : `Finished ${processed}/${total}`}
                  </span>
                  <span style={{ fontVariantNumeric: 'tabular-nums', fontFamily: 'var(--font-mono)', fontSize: '11.5px' }}>
                    {progress.updated} updated · {progress.skipped} unchanged · {progress.failed} failed
                  </span>
                </div>
              </div>
            )}

            {progress && progress.failed > 0 && !isRunning && (() => {
              const deadPattern = /HTTP 404|HTTP 410|ESERVFAIL|ENOTFOUND|ConnectionRefused|dns_failed/i;
              const entries = Object.entries(progress.failureCounts ?? {}).sort((a, b) => b[1] - a[1]);
              const deadEntries = entries.filter(([k]) => deadPattern.test(k));
              const blockedEntries = entries.filter(([k]) => !deadPattern.test(k));
              const deadCount = deadEntries.reduce((sum, [, v]) => sum + v, 0);
              const blockedCount = blockedEntries.reduce((sum, [, v]) => sum + v, 0);

              return (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'rgba(245, 158, 11, 0.1)',
                    border: '1px solid rgba(245, 158, 11, 0.28)',
                    color: '#fcd34d',
                    fontSize: '12px',
                    lineHeight: 1.45,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                    <AlertCircle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      {progress.corsOrNetworkFailed > 0 && !usePreviewProxy ? (
                        <span>
                          {progress.corsOrNetworkFailed} site
                          {progress.corsOrNetworkFailed === 1 ? '' : 's'} blocked direct browser
                          requests (CORS/network). Enable the stateless proxy or run{' '}
                          <strong>Previews</strong> in the Tessera browser extension.
                        </span>
                      ) : (
                        <>
                          {blockedCount > 0 && (
                            <span>
                              Blocked / transient ({blockedCount}):{' '}
                              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11.5px' }}>
                                {blockedEntries.map(([k, v]) => `${k} ×${v}`).join(' · ')}
                              </span>
                              . Run <strong>Previews</strong> in the Tessera browser extension to fetch
                              firewall-blocked (403) and legacy TLS sites locally.
                            </span>
                          )}
                          {deadCount > 0 && (
                            <span style={{ opacity: 0.9 }}>
                              Dead / unreachable ({deadCount}):{' '}
                              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11.5px' }}>
                                {deadEntries.map(([k, v]) => `${k} ×${v}`).join(' · ')}
                              </span>
                            </span>
                          )}
                          {entries.length === 0 && <span>{progress.failed} failed</span>}
                        </>
                      )}
                    </div>
                  </div>
                  {progress.corsOrNetworkFailed > 0 && !usePreviewProxy && getEngine().getAuthToken() && (
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          setUsePreviewProxy(true);
                          void handleStart(true);
                        }}
                        style={{
                          padding: '5px 10px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--accent)',
                          color: 'var(--accent-contrast)',
                          fontSize: '11.5px',
                          fontWeight: 600,
                          border: 'none',
                          cursor: 'pointer',
                        }}
                      >
                        Enable Stateless Proxy &amp; Retry
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </>
        )}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: '8px',
            paddingTop: '12px',
            borderTop: '1px solid var(--border)',
          }}
        >
          <button
            type="button"
            onClick={handleClose}
            style={{
              padding: '7px 12px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              color: 'var(--text-secondary)',
              fontSize: '12.5px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            Close
          </button>

          {isRunning ? (
            <button
              type="button"
              onClick={handleStop}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '7px 14px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-hover)',
                background: 'var(--surface-hover)',
                color: 'var(--text-primary)',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <Square size={12} />
              <span>Stop</span>
              <Loader2 size={13} className="animate-spin" />
            </button>
          ) : (
            <button
              type="button"
              disabled={candidates.length === 0}
              onClick={() => void handleStart()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '7px 14px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid transparent',
                background: candidates.length === 0 ? 'var(--surface-active)' : 'var(--accent)',
                color: candidates.length === 0 ? 'var(--text-muted)' : 'var(--accent-contrast)',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: candidates.length === 0 ? 'not-allowed' : 'pointer',
              }}
            >
              <ImagePlus size={14} />
              <span>
                {isFinished
                  ? 'Run Again'
                  : `Refresh ${candidates.length} Bookmark${candidates.length === 1 ? '' : 's'}`}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
