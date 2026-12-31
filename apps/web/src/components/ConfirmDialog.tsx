import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, X } from 'lucide-react';

export interface ConfirmActionOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

export interface ConfirmChoiceOptions {
  title: string;
  message: string;
  primaryLabel: string;
  secondaryLabel: string;
  cancelLabel?: string;
  destructivePrimary?: boolean;
  destructiveSecondary?: boolean;
}

type ActiveDialog =
  | {
      kind: 'confirm';
      options: ConfirmActionOptions;
      resolve: (confirmed: boolean) => void;
    }
  | {
      kind: 'choice';
      options: ConfirmChoiceOptions;
      resolve: (choice: 'primary' | 'secondary' | 'cancel') => void;
    };

type Listener = (dialog: ActiveDialog | null) => void;

const listeners = new Set<Listener>();
let activeDialog: ActiveDialog | null = null;

function setActiveDialog(next: ActiveDialog | null): void {
  activeDialog = next;
  for (const listener of listeners) {
    listener(activeDialog);
  }
}

export function confirmAction(options: ConfirmActionOptions): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (activeDialog) {
    if (activeDialog.kind === 'confirm') activeDialog.resolve(false);
    else activeDialog.resolve('cancel');
  }
  return new Promise<boolean>((resolve) => {
    setActiveDialog({ kind: 'confirm', options, resolve });
  });
}

export function confirmChoice(
  options: ConfirmChoiceOptions,
): Promise<'primary' | 'secondary' | 'cancel'> {
  if (typeof window === 'undefined') return Promise.resolve('cancel');
  if (activeDialog) {
    if (activeDialog.kind === 'confirm') activeDialog.resolve(false);
    else activeDialog.resolve('cancel');
  }
  return new Promise<'primary' | 'secondary' | 'cancel'>((resolve) => {
    setActiveDialog({ kind: 'choice', options, resolve });
  });
}

export const ConfirmDialogHost: React.FC = () => {
  const [dialog, setDialog] = useState<ActiveDialog | null>(activeDialog);

  useEffect(() => {
    listeners.add(setDialog);
    return () => {
      listeners.delete(setDialog);
    };
  }, []);

  useEffect(() => {
    if (!dialog) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (dialog.kind === 'confirm') dialog.resolve(false);
        else dialog.resolve('cancel');
        setActiveDialog(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [dialog]);

  if (!dialog) return null;

  const dismiss = () => {
    if (dialog.kind === 'confirm') dialog.resolve(false);
    else dialog.resolve('cancel');
    setActiveDialog(null);
  };

  const isDestructive =
    dialog.kind === 'confirm'
      ? Boolean(dialog.options.destructive)
      : Boolean(dialog.options.destructivePrimary || dialog.options.destructiveSecondary);

  const modalContent = (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="tessera-confirm-title"
      aria-describedby="tessera-confirm-message"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 300,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        background: 'rgba(0, 0, 0, 0.58)',
        backdropFilter: 'blur(3px)',
      }}
    >
      <div
        className="animate-fade"
        style={{
          width: '100%',
          maxWidth: '420px',
          borderRadius: 'var(--radius-md)',
          background: 'var(--surface-elevated)',
          border: '1px solid var(--border-hover)',
          boxShadow: 'var(--shadow-lg)',
          padding: '18px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0 }}>
            {isDestructive && (
              <AlertTriangle size={16} style={{ color: 'var(--rose)', flexShrink: 0 }} />
            )}
            <h3
              id="tessera-confirm-title"
              style={{
                fontSize: '14.5px',
                fontWeight: 600,
                color: 'var(--text-primary)',
                letterSpacing: '-0.2px',
              }}
            >
              {dialog.options.title}
            </h3>
          </div>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Close dialog"
            style={{
              padding: '3px',
              borderRadius: 'var(--radius-sm)',
              color: 'var(--text-muted)',
              display: 'flex',
              alignItems: 'center',
              cursor: 'pointer',
            }}
          >
            <X size={15} />
          </button>
        </div>

        <p
          id="tessera-confirm-message"
          style={{
            fontSize: '12.5px',
            lineHeight: 1.5,
            color: 'var(--text-secondary)',
            margin: 0,
            whiteSpace: 'pre-line',
          }}
        >
          {dialog.options.message}
        </p>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            flexWrap: 'wrap',
            gap: '8px',
            marginTop: '2px',
          }}
        >
          <button
            type="button"
            onClick={dismiss}
            style={{
              padding: '7px 13px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              color: 'var(--text-secondary)',
              fontSize: '12.5px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {dialog.options.cancelLabel ?? 'Cancel'}
          </button>

          {dialog.kind === 'choice' && (
            <button
              type="button"
              onClick={() => {
                dialog.resolve('secondary');
                setActiveDialog(null);
              }}
              style={{
                padding: '7px 13px',
                borderRadius: 'var(--radius-sm)',
                background: dialog.options.destructiveSecondary
                  ? 'rgba(239, 68, 68, 0.14)'
                  : 'var(--surface)',
                border: dialog.options.destructiveSecondary
                  ? '1px solid rgba(239, 68, 68, 0.45)'
                  : '1px solid var(--border-hover)',
                color: dialog.options.destructiveSecondary ? '#f87171' : 'var(--text-primary)',
                fontSize: '12.5px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {dialog.options.secondaryLabel}
            </button>
          )}

          <button
            type="button"
            autoFocus
            onClick={() => {
              if (dialog.kind === 'confirm') dialog.resolve(true);
              else dialog.resolve('primary');
              setActiveDialog(null);
            }}
            style={{
              padding: '7px 14px',
              borderRadius: 'var(--radius-sm)',
              border: 'none',
              background:
                (dialog.kind === 'confirm' && dialog.options.destructive) ||
                (dialog.kind === 'choice' && dialog.options.destructivePrimary)
                  ? '#ef4444'
                  : 'var(--accent)',
              color:
                (dialog.kind === 'confirm' && dialog.options.destructive) ||
                (dialog.kind === 'choice' && dialog.options.destructivePrimary)
                  ? '#ffffff'
                  : 'var(--accent-contrast)',
              fontSize: '12.5px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {dialog.kind === 'confirm'
              ? (dialog.options.confirmLabel ?? 'Confirm')
              : dialog.options.primaryLabel}
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
