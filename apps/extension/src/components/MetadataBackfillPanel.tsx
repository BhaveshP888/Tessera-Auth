import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ImagePlus, Loader2, Square, X } from 'lucide-react';
import type { Bookmark, UpdateBookmarkInput } from '@tessera/schemas';

import {
  runMetadataBackfill,
  type BackfillProgress,
} from '../shared/metadata-backfill.js';

export interface MetadataBackfillPanelProps {
  candidates: readonly Bookmark[];
  onApplyPatch: (
    bookmark: Bookmark,
    patch: UpdateBookmarkInput,
  ) => Promise<{ success: boolean; error?: string }>;
  onComplete?: (summary: BackfillProgress) => Promise<void> | void;
  onClose?: () => void;
}

export const MetadataBackfillPanel: React.FC<MetadataBackfillPanelProps> = ({
  candidates,
  onApplyPatch,
  onComplete,
  onClose,
}) => {
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState<BackfillProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const snapshotCandidatesRef = useRef<readonly Bookmark[]>([]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleStart = async (): Promise<void> => {
    if (isRunning || candidates.length === 0) return;

    const snapshot = [...candidates];
    snapshotCandidatesRef.current = snapshot;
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
      currentHost: '',
      isStopped: false,
    });

    try {
      const summary = await runMetadataBackfill(snapshot, {
        signal: controller.signal,
        applyPatch: onApplyPatch,
        onProgress: (next) => setProgress(next),
      });
      setProgress(summary);
      await onComplete?.(summary);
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <ImagePlus size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
            <strong style={{ fontSize: '13px' }}>Refresh Missing Previews</strong>
          </div>
          <p
            style={{
              fontSize: '11px',
              color: 'var(--text-muted)',
              marginTop: '3px',
              lineHeight: 1.45,
            }}
          >
            Fetches page HTML directly from this browser with cookies omitted (no server proxy,
            skips local/LAN addresses). Only missing descriptions, preview images, and icons are
            filled.
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            className="tessera-btn-icon"
            aria-label="Close refresh missing previews"
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
          >
            <X size={15} />
          </button>
        )}
      </div>

      {candidates.length === 0 && !isFinished ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            fontSize: '12px',
            color: 'var(--success-text)',
          }}
        >
          <CheckCircle2 size={14} aria-hidden="true" />
          <span>Every bookmark in this view already has preview metadata.</span>
        </div>
      ) : (
        <>
          {progress && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div
                style={{
                  width: '100%',
                  height: '6px',
                  borderRadius: '999px',
                  background: 'var(--surface-active)',
                  overflow: 'hidden',
                }}
                role="progressbar"
                aria-valuenow={processed}
                aria-valuemin={0}
                aria-valuemax={total}
                aria-label="Metadata backfill progress"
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
                  fontSize: '11px',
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
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {progress.updated} updated · {progress.skipped} unchanged · {progress.failed}{' '}
                  failed
                </span>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {isRunning ? (
              <button
                type="button"
                className="tessera-btn tessera-btn-secondary tessera-btn-compact"
                onClick={handleStop}
              >
                <Square size={12} />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="button"
                className="tessera-btn tessera-btn-primary tessera-btn-compact"
                onClick={() => void handleStart()}
                disabled={candidates.length === 0}
              >
                <ImagePlus size={13} />
                <span>
                  {isFinished ? 'Run Again' : `Refresh ${candidates.length} Bookmark${candidates.length === 1 ? '' : 's'}`}
                </span>
              </button>
            )}
            {isRunning && (
              <Loader2 size={13} className="animate-spin" style={{ color: 'var(--text-muted)' }} />
            )}
          </div>
        </>
      )}
    </div>
  );
};
