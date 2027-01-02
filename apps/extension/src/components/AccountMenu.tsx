import React, { useEffect, useId, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  Globe,
  Lock,
  LogOut,
  Pencil,
  RefreshCw,
  Shield,
  User as UserIcon,
} from 'lucide-react';

import {
  TESSERA_THEMES,
  applyTheme,
  getStoredTheme,
  type TesseraThemeId,
} from '@tessera/core';
import { validateHttpUrl, validateServerUrl } from '../shared/url-match.js';
import { DEFAULT_SERVER_URL } from '../shared/storage-adapter.js';
import { useExtensionStore } from '../shared/useExtensionStore.js';

const CANONICAL_WEB_APP_URL = 'https://tesserabm.pages.dev';

export interface AccountMenuProps {
  onSignedOut?: () => void;
  onOpenVaultSettings?: () => void;
}

interface LogoutConfirmationState {
  pendingCount: number;
  hasLocalOnlyVault: boolean;
  error?: string;
}

function formatSyncTimestamp(iso: string | null): string {
  if (!iso) return 'Not synced in this session';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Recently synced';
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export const AccountMenu: React.FC<AccountMenuProps> = ({
  onSignedOut,
  onOpenVaultSettings,
}) => {
  const user = useExtensionStore((s) => s.user);
  const serverUrl = useExtensionStore((s) => s.serverUrl);
  const setServerUrl = useExtensionStore((s) => s.setServerUrl);
  const isSyncing = useExtensionStore((s) => s.isSyncing);
  const syncError = useExtensionStore((s) => s.syncError);
  const lastSyncedAt = useExtensionStore((s) => s.lastSyncedAt);
  const pendingDeltasCount = useExtensionStore((s) => s.pendingDeltasCount);
  const performSync = useExtensionStore((s) => s.performSync);
  const vaultConfig = useExtensionStore((s) => s.vaultConfig);
  const isVaultUnlocked = useExtensionStore((s) => s.isVaultUnlocked);
  const lockVault = useExtensionStore((s) => s.lockVault);
  const logout = useExtensionStore((s) => s.logout);

  const [isEditingServer, setIsEditingServer] = useState(false);
  const [draftServerUrl, setDraftServerUrl] = useState(serverUrl);
  const [serverError, setServerError] = useState<string | null>(null);
  const [serverSaved, setServerSaved] = useState(false);
  const [isSavingServer, setIsSavingServer] = useState(false);

  const [isSigningOut, setIsSigningOut] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState<LogoutConfirmationState | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeTheme, setActiveTheme] = useState<TesseraThemeId>(() => getStoredTheme());

  const serverInputId = useId();

  useEffect(() => {
    setDraftServerUrl(serverUrl);
  }, [serverUrl]);

  const safeWebAppUrl = validateHttpUrl(CANONICAL_WEB_APP_URL) ?? validateHttpUrl(serverUrl);

  const handleSelectTheme = (themeId: TesseraThemeId) => {
    applyTheme(themeId);
    setActiveTheme(themeId);
  };

  const handleSaveServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);
    setServerSaved(false);
    const normalized = validateServerUrl(draftServerUrl);
    if (!normalized) {
      setServerError('Invalid server URL. Only http:// and https:// URLs are supported.');
      return;
    }

    setIsSavingServer(true);
    try {
      const res = await setServerUrl(normalized);
      if (res.success) {
        setIsEditingServer(false);
        setServerSaved(true);
      } else {
        setServerError(res.error ?? 'Failed to update server URL.');
      }
    } finally {
      setIsSavingServer(false);
    }
  };

  const handleSyncNow = async () => {
    setActionError(null);
    await performSync(false);
  };

  const handleOpenWebApp = () => {
    setActionError(null);
    if (!safeWebAppUrl) {
      setActionError('Configure a valid http:// or https:// server URL first.');
      return;
    }
    if (typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function') {
      void chrome.tabs.create({ url: safeWebAppUrl });
      return;
    }
    window.open(safeWebAppUrl, '_blank', 'noopener,noreferrer');
  };

  const handleInitialSignOut = async () => {
    if (isSigningOut) return;
    setActionError(null);
    setIsSigningOut(true);
    try {
      const res = await logout({ force: false });
      if (res.success) {
        setConfirmLogout(null);
        onSignedOut?.();
        return;
      }
      if (res.requiresConfirmation) {
        setConfirmLogout({
          pendingCount: res.pendingCount ?? 0,
          hasLocalOnlyVault: Boolean(res.hasLocalOnlyVault),
          error: res.error,
        });
        return;
      }
      setActionError(res.error ?? 'Failed to sign out.');
    } finally {
      setIsSigningOut(false);
    }
  };

  const handleConfirmSyncAndSignOut = async () => {
    if (isSigningOut || !confirmLogout) return;
    setIsSigningOut(true);
    try {
      const res = await logout({ syncFirst: true });
      if (res.success) {
        setConfirmLogout(null);
        onSignedOut?.();
        return;
      }
      setConfirmLogout({
        pendingCount: res.pendingCount ?? confirmLogout.pendingCount,
        hasLocalOnlyVault: Boolean(res.hasLocalOnlyVault ?? confirmLogout.hasLocalOnlyVault),
        error: res.error ?? 'Failed to sync before sign out.',
      });
    } finally {
      setIsSigningOut(false);
    }
  };

  const handleConfirmWipeAndSignOut = async () => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    try {
      const res = await logout({ force: true });
      if (res.success) {
        setConfirmLogout(null);
        onSignedOut?.();
      } else {
        setConfirmLogout((prev) =>
          prev ? { ...prev, error: res.error ?? 'Failed to sign out.' } : null,
        );
      }
    } finally {
      setIsSigningOut(false);
    }
  };

  return (
    <div
      className="animate-fade"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        padding: '12px',
        width: '100%',
      }}
    >
      {/* Signed-in Identity */}
      <div
        className="tessera-card"
        style={{
          padding: '10px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0 }}>
          <div
            style={{
              width: '28px',
              height: '28px',
              borderRadius: '50%',
              background: 'var(--accent-dim)',
              color: 'var(--accent)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              overflow: 'hidden',
            }}
          >
            {user?.avatarUrl && /^data:image\/(?:webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/.test(user.avatarUrl) ? (
              <img
                src={user.avatarUrl}
                alt={user.username ? `@${user.username}` : 'User avatar'}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : (
              <UserIcon size={14} />
            )}
          </div>
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontSize: '12.5px',
                fontWeight: 600,
                color: 'var(--text-primary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {user?.username ? `@${user.username}` : (user?.email ?? 'Signed in')}
            </div>
            <div style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>
              {user?.username ? user.email : 'Zero-Knowledge Account'}
            </div>
          </div>
        </div>

        {user?.totpEnabled && (
          <span className="tessera-badge" title="Two-Factor Authentication enabled">
            <Shield size={10} />
            <span>2FA</span>
          </span>
        )}
      </div>

      {/* Sync Status & Sync Now */}
      <div
        className="tessera-card"
        style={{
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
              {isSyncing
                ? 'Syncing encrypted deltas...'
                : pendingDeltasCount > 0
                  ? `${pendingDeltasCount} pending change${pendingDeltasCount === 1 ? '' : 's'}`
                  : 'All changes synced'}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
              Last sync: {formatSyncTimestamp(lastSyncedAt)}
            </div>
          </div>

          <button
            type="button"
            onClick={handleSyncNow}
            disabled={isSyncing || isSigningOut}
            className="tessera-btn tessera-btn-secondary"
            style={{ padding: '6px 10px', fontSize: '11.5px' }}
          >
            <RefreshCw size={12} className={isSyncing ? 'animate-spin' : undefined} />
            <span>{isSyncing ? 'Syncing...' : 'Sync Now'}</span>
          </button>
        </div>

        {syncError && (
          <div role="alert" className="tessera-alert tessera-alert-danger" style={{ padding: '7px 9px', fontSize: '11.5px' }}>
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
            <span>{syncError}</span>
          </div>
        )}
      </div>

      {/* Server URL Quick Edit */}
      <div
        className="tessera-card"
        style={{
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
            <Globe size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
            <span
              style={{
                fontSize: '11.5px',
                fontFamily: 'var(--font-mono)',
                color: 'var(--text-secondary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {serverUrl}
            </span>
          </div>
          {!isEditingServer && (
            <button
              type="button"
              onClick={() => {
                setIsEditingServer(true);
                setServerError(null);
                setServerSaved(false);
              }}
              aria-label="Edit server URL"
              className="tessera-btn-icon"
            >
              <Pencil size={12} />
            </button>
          )}
        </div>

        {isEditingServer && (
          <form onSubmit={handleSaveServer} style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
            <label htmlFor={serverInputId} className="tessera-label" style={{ marginBottom: 0 }}>
              Server URL
            </label>
            <input
              id={serverInputId}
              type="url"
              value={draftServerUrl}
              onChange={(e) => setDraftServerUrl(e.target.value)}
              placeholder={DEFAULT_SERVER_URL}
              className="tessera-input"
              style={{ fontFamily: 'var(--font-mono)', fontSize: '11.5px' }}
            />
            {serverError && (
              <div role="alert" style={{ fontSize: '11px', color: 'var(--danger-text)' }}>
                {serverError}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px' }}>
              <button
                type="button"
                disabled={isSavingServer}
                onClick={() => {
                  setIsEditingServer(false);
                  setDraftServerUrl(serverUrl);
                  setServerError(null);
                }}
                className="tessera-btn tessera-btn-ghost"
                style={{ padding: '5px 9px', fontSize: '11.5px' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSavingServer}
                className="tessera-btn tessera-btn-primary"
                style={{ padding: '5px 10px', fontSize: '11.5px' }}
              >
                <Check size={12} />
                <span>{isSavingServer ? 'Saving...' : 'Save'}</span>
              </button>
            </div>
          </form>
        )}

        {serverSaved && !isEditingServer && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11px', color: 'var(--success-text)' }}>
            <CheckCircle2 size={12} />
            <span>Server URL updated</span>
          </div>
        )}
      </div>

      {/* Vault Status */}
      {vaultConfig.isConfigured && (
        <div
          className="tessera-card"
          style={{
            padding: '10px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0 }}>
            <Lock size={13} style={{ color: 'var(--amber)', flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: '12px', fontWeight: 600 }}>
                Vault {isVaultUnlocked ? 'Unlocked' : 'Locked'}
              </div>
              <div style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>
                {vaultConfig.isSyncEnabled ? 'Cloud Sync enabled' : 'Local-only (no cloud sync)'}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {isVaultUnlocked && (
              <button
                type="button"
                onClick={() => void lockVault()}
                className="tessera-btn tessera-btn-secondary"
                style={{ padding: '5px 9px', fontSize: '11px' }}
              >
                Lock
              </button>
            )}
            {onOpenVaultSettings && (
              <button
                type="button"
                onClick={onOpenVaultSettings}
                className="tessera-btn tessera-btn-ghost"
                style={{ padding: '5px 8px', fontSize: '11px' }}
              >
                Settings
              </button>
            )}
          </div>
        </div>
      )}

      {actionError && (
        <div role="alert" className="tessera-alert tessera-alert-danger">
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
          <span>{actionError}</span>
        </div>
      )}

      {/* Theme Switcher */}
      <div
        className="tessera-card"
        style={{
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '7px',
        }}
      >
        <div style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--text-primary)' }}>
          Theme
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            gap: '5px',
          }}
        >
          {TESSERA_THEMES.map((option) => {
            const selected = activeTheme === option.id;
            return (
              <button
                key={option.id}
                type="button"
                title={option.name}
                aria-label={`Use ${option.name} theme`}
                onClick={() => handleSelectTheme(option.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '5px 6px',
                  borderRadius: 'var(--radius-sm)',
                  border: `1px solid ${selected ? 'var(--accent)' : 'var(--border)'}`,
                  background: selected ? 'var(--surface-active)' : 'var(--bg-secondary)',
                  color: 'var(--text-primary)',
                  fontSize: '10px',
                  cursor: 'pointer',
                  minWidth: 0,
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: '10px',
                    height: '10px',
                    borderRadius: '50%',
                    background: option.previewAccent,
                    border: '1px solid rgba(128,128,128,0.4)',
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {option.name.split(' ')[0]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Primary Footer Actions */}
      <div style={{ display: 'flex', gap: '8px' }}>
        <button
          type="button"
          onClick={handleOpenWebApp}
          disabled={!safeWebAppUrl}
          title="Manage Account, Recovery, Import/Export, and Settings on the web app"
          className="tessera-btn tessera-btn-secondary"
          style={{ flex: 1 }}
        >
          <ExternalLink size={13} />
          <span>Manage Account & Web</span>
        </button>

        <button
          type="button"
          onClick={handleInitialSignOut}
          disabled={isSigningOut || isSyncing}
          className="tessera-btn tessera-btn-danger"
        >
          <LogOut size={13} />
          <span>{isSigningOut && !confirmLogout ? 'Signing out...' : 'Sign Out'}</span>
        </button>
      </div>

      {/* Explicit Inline Sign Out Confirmation Panel */}
      {confirmLogout && (
        <div
          role="region"
          aria-label="Confirm sign out"
          className="tessera-card animate-fade"
          style={{
            padding: '12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '9px',
            borderColor: 'var(--danger-border)',
            background: 'var(--surface-elevated)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
            <AlertTriangle size={15} style={{ color: 'var(--warning-text)', flexShrink: 0, marginTop: '1px' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
              <strong style={{ color: 'var(--text-primary)' }}>Confirm Sign Out</strong>
              {confirmLogout.pendingCount > 0 && (
                <p style={{ color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                  You have {confirmLogout.pendingCount} unsynced local change
                  {confirmLogout.pendingCount === 1 ? '' : 's'} that will be lost unless synced first.
                </p>
              )}
              {confirmLogout.hasLocalOnlyVault && (
                <p style={{ color: 'var(--danger-text)', lineHeight: 1.4, fontWeight: 500 }}>
                  Warning: Your Private Vault is local-only (without a cloud sync passphrase) and will be permanently wiped when you sign out.
                </p>
              )}
            </div>
          </div>

          {confirmLogout.error && (
            <div role="alert" className="tessera-alert tessera-alert-danger" style={{ padding: '7px 9px', fontSize: '11.5px' }}>
              <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
              <span>{confirmLogout.error}</span>
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'flex-end' }}>
            <button
              type="button"
              disabled={isSigningOut}
              onClick={() => setConfirmLogout(null)}
              className="tessera-btn tessera-btn-secondary"
              style={{ padding: '6px 10px', fontSize: '11.5px' }}
            >
              Cancel
            </button>

            {confirmLogout.pendingCount > 0 && (
              <button
                type="button"
                disabled={isSigningOut}
                onClick={handleConfirmSyncAndSignOut}
                className="tessera-btn tessera-btn-primary"
                style={{ padding: '6px 10px', fontSize: '11.5px' }}
              >
                <RefreshCw size={12} className={isSigningOut ? 'animate-spin' : undefined} />
                <span>{isSigningOut ? 'Syncing...' : 'Sync & Sign Out'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={isSigningOut}
              onClick={handleConfirmWipeAndSignOut}
              className="tessera-btn tessera-btn-danger"
              style={{ padding: '6px 10px', fontSize: '11.5px' }}
            >
              <LogOut size={12} />
              <span>{isSigningOut ? 'Wiping...' : 'Wipe & Sign Out'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
