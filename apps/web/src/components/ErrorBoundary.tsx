import React from 'react';

const CHUNK_RELOAD_STORAGE_KEY = 'tessera_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    /dynamically imported module/i.test(message) ||
    /importing a module script failed/i.test(message) ||
    /ChunkLoadError/i.test(message) ||
    /Failed to load module script/i.test(message) ||
    /Expected a JavaScript/i.test(message)
  );
}

/**
 * Performs a single guarded reload when a lazy-loaded JS chunk fails due to a new deployment.
 * Returns true if a reload was initiated, or false if recently attempted / offline.
 */
export function attemptChunkReloadOnce(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const lastAttempt = raw ? Number.parseInt(raw, 10) : 0;
    if (Number.isFinite(lastAttempt) && Date.now() - lastAttempt < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(Date.now()));
  } catch {
    // Proceed without cooldown guard if sessionStorage is unavailable.
  }
  window.location.reload();
  return true;
}

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: string;
  variant?: 'app' | 'modal';
  onDismiss?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isChunkError: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    isChunkError: false,
  };

  public static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const isChunkError = isChunkLoadError(error);
    const errorMessage = error instanceof Error ? error.message : 'Unexpected interface error';
    return {
      hasError: true,
      errorMessage,
      isChunkError,
    };
  }

  public componentDidCatch(error: unknown): void {
    if (isChunkLoadError(error)) {
      attemptChunkReloadOnce();
    }
  }

  public componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && this.props.resetKey !== prevProps.resetKey) {
      this.setState({ hasError: false, errorMessage: '', isChunkError: false });
    }
  }

  private handleReload = () => {
    try {
      window.sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
    } catch {
      // Ignore restricted storage errors.
    }
    window.location.reload();
  };

  private handleDismiss = () => {
    this.setState({ hasError: false, errorMessage: '', isChunkError: false });
    this.props.onDismiss?.();
  };

  public render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isModal = this.props.variant === 'modal';
    const title = this.state.isChunkError
      ? 'Tessera was updated'
      : 'Something went wrong';
    const description = this.state.isChunkError
      ? 'A newer version was deployed while this tab was open. Reload to open this option.'
      : this.state.errorMessage || 'An unexpected error prevented this view from rendering.';

    return (
      <div
        role="alert"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 200,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '20px',
          background: isModal ? 'rgba(0, 0, 0, 0.55)' : 'var(--bg, #0d1117)',
          color: 'var(--text-primary, #f1f5f9)',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: '400px',
            padding: '20px',
            borderRadius: '12px',
            background: 'var(--surface-elevated, #161b22)',
            border: '1px solid var(--border-hover, #30363d)',
            boxShadow: '0 20px 50px rgba(0, 0, 0, 0.45)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ fontSize: '15px', fontWeight: 700 }}>{title}</div>
          <div style={{ fontSize: '12.5px', lineHeight: 1.5, color: 'var(--text-secondary, #94a3b8)' }}>
            {description}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
            {isModal && (
              <button
                type="button"
                onClick={this.handleDismiss}
                style={{
                  padding: '7px 14px',
                  borderRadius: '8px',
                  border: '1px solid var(--border, #30363d)',
                  background: 'transparent',
                  color: 'var(--text-primary, #f1f5f9)',
                  fontSize: '12.5px',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                Close
              </button>
            )}
            <button
              type="button"
              onClick={this.handleReload}
              style={{
                padding: '7px 14px',
                borderRadius: '8px',
                border: 'none',
                background: 'var(--accent, #6366f1)',
                color: 'var(--accent-contrast, #ffffff)',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Reload App
            </button>
          </div>
        </div>
      </div>
    );
  }
}
