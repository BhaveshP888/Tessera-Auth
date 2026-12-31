import React, { useState, useEffect } from 'react';
import { confirmAction } from './ConfirmDialog.js';
import {
  X,
  Shield,
  ShieldCheck,
  KeyRound,
  Trash2,
  CheckCircle,
  Cloud,
  Link,
  PlusCircle,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import type { VaultConfig, VaultUnlockMode } from '@tessera/schemas';
import {
  formatVaultKdfLabel,
  getVaultUnlockMode,
  isValidPin,
  isValidSyncPassphrase,
  isValidVaultPassword,
  isVaultArgon2Config,
} from '@tessera/core';

import { useLibraryStore } from '../store/useLibraryStore.js';
import { useAuthStore } from '../store/useAuthStore.js';
import { useUIStore } from '../store/useUIStore.js';
import {
  VaultModeSelector,
  VaultPasswordInput,
  VaultPasswordStrengthMeter,
  VaultPinWarning,
} from './VaultSecretUI.js';

export interface VaultSettingsModalProps {
  isOpen?: boolean;
  onClose?: () => void;
  vaultConfig?: VaultConfig;
  isVaultUnlocked?: boolean;
  onSetupVault?: (
    secret: string,
    wipeAfterAttempts?: number,
    autoLockMinutes?: number,
    options?: { unlockMode?: VaultUnlockMode },
  ) => { success: boolean; error?: string };
  onChangeUnlockSecret?: (
    currentSecret: string,
    newSecret: string,
    options?: {
      unlockMode?: VaultUnlockMode;
      wipeAfterAttempts?: number;
      autoLockMinutes?: number;
    },
  ) => { success: boolean; error?: string };
  onUpdateVaultPolicies?: (policies: {
    wipeAfterAttempts?: number;
    autoLockMinutes?: number;
  }) => { success: boolean; error?: string };
  onRestoreVaultFromSync?: (
    passphrase: string,
    localSecret: string,
    wipeAfterAttempts?: number,
    autoLockMinutes?: number,
    options?: { unlockMode?: VaultUnlockMode },
  ) => { success: boolean; error?: string };
  onEnableSync?: (passphrase: string, userSecret: string) => { success: boolean; error?: string };
  onDisableSync?: () => void;
  onWipeVault?: () => void;
}

export const VaultSettingsModal: React.FC<VaultSettingsModalProps> = (props) => {
  const storeIsOpen = useUIStore((s) => s.activeModal === 'vault-settings');
  const storeCloseModal = useUIStore((s) => s.closeModal);

  const storeVaultConfig = useLibraryStore((s) => s.vaultConfig);
  const hasCompletedInitialPull = useLibraryStore((s) => s.hasCompletedInitialPull);
  const performSync = useLibraryStore((s) => s.performSync);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const storeSetupVault = useLibraryStore((s) => s.setupVault);
  const storeChangeUnlockSecret = useLibraryStore((s) => s.changeVaultUnlockSecret);
  const storeUpdatePolicies = useLibraryStore((s) => s.updateVaultPolicies);
  const storeRestoreVaultFromSync = useLibraryStore((s) => s.restoreVaultFromSync);
  const storeEnableSync = useLibraryStore((s) => s.enableVaultSync);
  const storeDisableSync = useLibraryStore((s) => s.disableVaultSync);
  const storeWipeVault = useLibraryStore((s) => s.wipeVaultData);

  const isOpen = props.isOpen !== undefined ? props.isOpen : storeIsOpen;
  const onClose = props.onClose || storeCloseModal;
  const vaultConfig = props.vaultConfig || storeVaultConfig;
  const onSetupVault = props.onSetupVault || storeSetupVault;
  const onChangeUnlockSecret = props.onChangeUnlockSecret || storeChangeUnlockSecret;
  const onUpdateVaultPolicies = props.onUpdateVaultPolicies || storeUpdatePolicies;
  const onRestoreVaultFromSync = props.onRestoreVaultFromSync || storeRestoreVaultFromSync;
  const onEnableSync = props.onEnableSync || storeEnableSync;
  const onDisableSync = props.onDisableSync || storeDisableSync;
  const onWipeVault = props.onWipeVault || storeWipeVault;

  const currentUnlockMode = getVaultUnlockMode(vaultConfig);
  const isLegacyKdf = vaultConfig.isConfigured && !isVaultArgon2Config(vaultConfig);
  const kdfLabel = formatVaultKdfLabel(vaultConfig);

  const [activeTab, setActiveTab] = useState<'create' | 'restore'>('create');
  const [selectedMode, setSelectedMode] = useState<VaultUnlockMode>('password');
  const [currentSecret, setCurrentSecret] = useState('');
  const [secret, setSecret] = useState('');
  const [confirmSecret, setConfirmSecret] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [wipeThreshold, setWipeThreshold] = useState<number>(vaultConfig.wipeAfterAttempts || 5);
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(vaultConfig.autoLockTimeoutMinutes || 5);
  const [syncPassphrase, setSyncPassphrase] = useState('');
  const [syncAuthSecret, setSyncAuthSecret] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setSelectedMode('password');
      setCurrentSecret('');
      setSecret('');
      setConfirmSecret('');
      setRestorePassphrase('');
      setSyncPassphrase('');
      setSyncAuthSecret('');
      setWipeThreshold(vaultConfig.wipeAfterAttempts ?? 5);
      setAutoLockMinutes(vaultConfig.autoLockTimeoutMinutes || 5);
      setErrorMessage(null);
      setSuccessMessage(null);
      setIsSubmitting(false);
    }
  }, [isOpen, vaultConfig.wipeAfterAttempts, vaultConfig.autoLockTimeoutMinutes]);

  if (!isOpen) return null;

  const isWaitingForInitialCloudSync =
    isAuthenticated && !vaultConfig.isConfigured && !hasCompletedInitialPull;

  const isCurrentModeValid = (value: string, mode: VaultUnlockMode): boolean =>
    mode === 'password' ? isValidVaultPassword(value) : isValidPin(value);

  const handleSetupOrUpdateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!vaultConfig.isConfigured && activeTab === 'create' && isWaitingForInitialCloudSync) {
      setErrorMessage(
        'Still checking your account for an existing cloud vault. Wait for initial sync to complete before creating a new vault.',
      );
      return;
    }

    if (vaultConfig.isConfigured && !isCurrentModeValid(currentSecret, currentUnlockMode)) {
      setErrorMessage(
        currentUnlockMode === 'password'
          ? 'Enter your current Vault password (12+ characters).'
          : 'Enter your current 7-digit PIN.',
      );
      return;
    }

    if (selectedMode === 'password') {
      if (!isValidVaultPassword(secret)) {
        setErrorMessage('Vault password must be at least 12 characters and not purely numeric.');
        return;
      }
      if (secret !== confirmSecret) {
        setErrorMessage('Password confirmation does not match.');
        return;
      }
    } else {
      if (!isValidPin(secret)) {
        setErrorMessage('PIN must be exactly 7 numeric digits (0-9).');
        return;
      }
      if (secret !== confirmSecret) {
        setErrorMessage('PIN confirmation does not match.');
        return;
      }
    }

    setIsSubmitting(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      if (vaultConfig.isConfigured) {
        const res = onChangeUnlockSecret(currentSecret, secret, {
          unlockMode: selectedMode,
          wipeAfterAttempts: wipeThreshold,
          autoLockMinutes,
        });
        if (res.success) {
          setSuccessMessage(
            selectedMode === 'password'
              ? 'Vault upgraded to Strong Password (Argon2id). All items preserved.'
              : 'Vault updated to 7-digit PIN (Argon2id). All items preserved.',
          );
          setCurrentSecret('');
          setSecret('');
          setConfirmSecret('');
        } else {
          setErrorMessage(res.error || 'Failed to update Vault unlock method.');
        }
        return;
      }

      if (activeTab === 'restore') {
        if (!isValidSyncPassphrase(restorePassphrase)) {
          setErrorMessage('Sync passphrase must be at least 12 characters and not purely numeric.');
          return;
        }
        const res = onRestoreVaultFromSync(
          restorePassphrase,
          secret,
          wipeThreshold,
          autoLockMinutes,
          { unlockMode: selectedMode },
        );
        if (res.success) {
          setSuccessMessage('Vault restored & synchronized with Argon2id!');
          setSecret('');
          setConfirmSecret('');
          setRestorePassphrase('');
          setTimeout(() => onClose(), 900);
        } else {
          setErrorMessage(res.error || 'Failed to restore vault');
        }
        return;
      }

      const res = onSetupVault(secret, wipeThreshold, autoLockMinutes, {
        unlockMode: selectedMode,
      });
      if (res.success) {
        setSuccessMessage(
          selectedMode === 'password'
            ? 'Vault initialized with Strong Password (Argon2id)!'
            : 'Vault initialized with 7-digit PIN (Argon2id).',
        );
        setSecret('');
        setConfirmSecret('');
      } else {
        setErrorMessage(res.error || 'Failed to setup vault');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSavePolicies = () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    const res = onUpdateVaultPolicies({
      wipeAfterAttempts: wipeThreshold,
      autoLockMinutes,
    });
    if (res.success) {
      setSuccessMessage('Vault lock & wipe policies updated.');
    } else {
      setErrorMessage(res.error || 'Failed to update policies.');
    }
  };

  const handleToggleSync = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (vaultConfig.isSyncEnabled) {
      onDisableSync();
      setSuccessMessage('Vault Cloud Sync disabled. Vault is strictly local.');
      return;
    }

    if (!isValidSyncPassphrase(syncPassphrase)) {
      setErrorMessage('Sync passphrase must be at least 12 characters and not purely numeric.');
      return;
    }
    if (!isCurrentModeValid(syncAuthSecret, currentUnlockMode)) {
      setErrorMessage(
        currentUnlockMode === 'password'
          ? 'Your current Vault password is required to authorize cloud synchronization.'
          : 'Your current 7-digit PIN is required to authorize cloud synchronization.',
      );
      return;
    }

    setIsSubmitting(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      const res = onEnableSync(syncPassphrase, syncAuthSecret);
      if (res.success) {
        setSuccessMessage('Vault Cloud Sync enabled with Argon2id encryption!');
        setSyncPassphrase('');
        setSyncAuthSecret('');
      } else {
        setErrorMessage(res.error || 'Failed to enable sync');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const isPassLengthValid = syncPassphrase.trim().length >= 12;
  const isPassNonNumericValid = !/^\d+$/.test(syncPassphrase.trim()) && syncPassphrase.trim().length > 0;
  const isSyncAuthValid = isCurrentModeValid(syncAuthSecret, currentUnlockMode);
  const policiesChanged =
    vaultConfig.isConfigured &&
    (wipeThreshold !== vaultConfig.wipeAfterAttempts ||
      autoLockMinutes !== vaultConfig.autoLockTimeoutMinutes);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(5, 9, 18, 0.75)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 55,
        padding: '20px',
      }}
      onClick={onClose}
    >
      <div
        className="animate-modal"
        style={{
          background: 'var(--surface-elevated)',
          border: '1px solid var(--border-hover)',
          borderRadius: 'var(--radius-lg)',
          width: '100%',
          maxWidth: '560px',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Shield size={16} style={{ color: 'var(--amber)' }} />
            <div>
              <h3 style={{ fontSize: '14.5px', fontWeight: 600 }}>Private Vault Security &amp; Sync</h3>
              <p style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                Argon2id (19 MiB, t=2) &middot; XChaCha20-Poly1305 &middot; Auto-wipe protection
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close vault settings"
            style={{ color: 'var(--text-muted)', padding: '4px' }}
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '16px', overflowY: 'auto' }}>
          {errorMessage && (
            <div
              role="alert"
              style={{
                padding: '9px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--rose-dim)',
                color: 'var(--rose)',
                fontSize: '12px',
                fontWeight: 500,
              }}
            >
              {errorMessage}
            </div>
          )}

          {successMessage && (
            <div
              role="status"
              style={{
                padding: '9px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--green-dim)',
                color: 'var(--green)',
                fontSize: '12px',
                fontWeight: 500,
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <CheckCircle size={14} />
              <span>{successMessage}</span>
            </div>
          )}

          {/* Active Vault Security Banner when configured */}
          {vaultConfig.isConfigured && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {currentUnlockMode === 'password' ? (
                  <ShieldCheck size={15} style={{ color: 'var(--green)' }} />
                ) : (
                  <AlertTriangle size={15} style={{ color: 'var(--amber)' }} />
                )}
                <div>
                  <div style={{ fontSize: '12px', fontWeight: 600 }}>
                    {currentUnlockMode === 'password'
                      ? 'Strong Password Active'
                      : '7-Digit PIN Active'}
                  </div>
                  <div style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>
                    Key derivation: {kdfLabel}
                    {isLegacyKdf ? ' · Legacy format — re-save below to upgrade to Argon2id' : ''}
                  </div>
                </div>
              </div>
              <span
                style={{
                  fontSize: '9.5px',
                  fontFamily: 'var(--font-mono)',
                  padding: '2px 6px',
                  borderRadius: '3px',
                  background:
                    currentUnlockMode === 'password' && !isLegacyKdf
                      ? 'var(--green-dim)'
                      : 'var(--amber-dim)',
                  color:
                    currentUnlockMode === 'password' && !isLegacyKdf
                      ? 'var(--green)'
                      : 'var(--amber)',
                  fontWeight: 600,
                }}
              >
                {currentUnlockMode === 'password' && !isLegacyKdf
                  ? 'HARDENED'
                  : isLegacyKdf
                    ? 'UPGRADE RECOMMENDED'
                    : 'PIN ONLY'}
              </span>
            </div>
          )}

          {/* Setup waiting banner */}
          {!vaultConfig.isConfigured && isWaitingForInitialCloudSync && activeTab === 'create' && (
            <div
              role="alert"
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.32)',
                color: '#fcd34d',
                fontSize: '12px',
                lineHeight: 1.45,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                flexWrap: 'wrap',
              }}
            >
              <span>
                Checking your account for an existing cloud vault. Wait for initial sync to finish
                so you don&apos;t overwrite an existing vault.
              </span>
              <button
                type="button"
                onClick={() => void performSync(false)}
                style={{
                  padding: '4px 10px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid rgba(245, 158, 11, 0.45)',
                  background: 'transparent',
                  color: '#fcd34d',
                  fontSize: '11.5px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Retry Sync
              </button>
            </div>
          )}

          {/* Setup Tabs if not configured */}
          {!vaultConfig.isConfigured && (
            <div
              style={{
                display: 'flex',
                gap: '4px',
                background: 'var(--surface)',
                padding: '3px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border)',
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setActiveTab('create');
                  setErrorMessage(null);
                }}
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  padding: '7px',
                  borderRadius: 'var(--radius-sm)',
                  background: activeTab === 'create' ? 'var(--surface-hover)' : 'transparent',
                  color: activeTab === 'create' ? 'var(--amber)' : 'var(--text-secondary)',
                  fontSize: '12px',
                  fontWeight: 600,
                  border: activeTab === 'create' ? '1px solid var(--border)' : '1px solid transparent',
                }}
              >
                <PlusCircle size={13} />
                <span>Create New Vault</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('restore');
                  setErrorMessage(null);
                }}
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  padding: '7px',
                  borderRadius: 'var(--radius-sm)',
                  background: activeTab === 'restore' ? 'var(--surface-hover)' : 'transparent',
                  color: activeTab === 'restore' ? 'var(--accent)' : 'var(--text-secondary)',
                  fontSize: '12px',
                  fontWeight: 600,
                  border: activeTab === 'restore' ? '1px solid var(--border)' : '1px solid transparent',
                }}
              >
                <Link size={13} />
                <span>Connect Existing Cloud Vault</span>
              </button>
            </div>
          )}

          {/* Section 1: Unlock Setup / Change Method */}
          <form onSubmit={(e) => void handleSetupOrUpdateSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <KeyRound size={14} style={{ color: 'var(--amber)' }} />
              <span style={{ fontSize: '12.5px', fontWeight: 600 }}>
                {vaultConfig.isConfigured
                  ? 'Change Unlock Method & Credentials'
                  : activeTab === 'restore'
                    ? 'Restore Vault from Cloud Passphrase'
                    : 'Protect Your Private Vault'}
              </span>
            </div>

            {!vaultConfig.isConfigured && activeTab === 'restore' && (
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                  Sync Passphrase (from your other browser / device) *
                </label>
                <VaultPasswordInput
                  value={restorePassphrase}
                  onChange={setRestorePassphrase}
                  required
                  autoComplete="off"
                  placeholder="Enter your 12+ character sync passphrase..."
                />
                <VaultPasswordStrengthMeter password={restorePassphrase} />
              </div>
            )}

            {vaultConfig.isConfigured && (
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                  {currentUnlockMode === 'password'
                    ? 'Current Vault Password *'
                    : 'Current 7-Digit PIN *'}
                </label>
                {currentUnlockMode === 'password' ? (
                  <VaultPasswordInput
                    value={currentSecret}
                    onChange={setCurrentSecret}
                    required
                    autoComplete="current-password"
                    placeholder="Enter your current Vault password"
                  />
                ) : (
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={7}
                    required
                    autoComplete="off"
                    value={currentSecret}
                    onChange={(e) => setCurrentSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    placeholder="•••••••"
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      fontSize: '13px',
                      fontFamily: 'var(--font-mono)',
                      letterSpacing: '2px',
                      outline: 'none',
                    }}
                  />
                )}
              </div>
            )}

            <VaultModeSelector
              value={selectedMode}
              onChange={(nextMode) => {
                setSelectedMode(nextMode);
                setSecret('');
                setConfirmSecret('');
                setErrorMessage(null);
              }}
              disabled={isSubmitting}
              label={
                vaultConfig.isConfigured
                  ? 'New Unlock Method'
                  : activeTab === 'restore'
                    ? 'Local Unlock Method'
                    : 'Choose Unlock Method'
              }
            />

            {selectedMode === 'pin' && <VaultPinWarning />}

            {selectedMode === 'password' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    {vaultConfig.isConfigured ? 'New Vault Password *' : 'Vault Password / Passphrase *'}
                  </label>
                  <VaultPasswordInput
                    value={secret}
                    onChange={setSecret}
                    required
                    disabled={isSubmitting}
                    placeholder="e.g. 4+ random words or generated password"
                  />
                  <VaultPasswordStrengthMeter password={secret} />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    Confirm Password *
                  </label>
                  <VaultPasswordInput
                    value={confirmSecret}
                    onChange={setConfirmSecret}
                    required
                    disabled={isSubmitting}
                    placeholder="Re-enter your Vault password"
                  />
                </div>
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    {activeTab === 'restore' ? 'Local 7-Digit PIN *' : '7-Digit PIN *'}
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={7}
                    required
                    disabled={isSubmitting}
                    value={secret}
                    onChange={(e) => setSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    placeholder="e.g. 8492015"
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      fontSize: '13px',
                      fontFamily: 'var(--font-mono)',
                      letterSpacing: '2px',
                      outline: 'none',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    Confirm 7-Digit PIN *
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={7}
                    required
                    disabled={isSubmitting}
                    value={confirmSecret}
                    onChange={(e) => setConfirmSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    placeholder="e.g. 8492015"
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      fontSize: '13px',
                      fontFamily: 'var(--font-mono)',
                      letterSpacing: '2px',
                      outline: 'none',
                    }}
                  />
                </div>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                  Wipe After Failed Attempts
                </label>
                <select
                  value={wipeThreshold}
                  onChange={(e) => setWipeThreshold(parseInt(e.target.value, 10))}
                  style={{
                    width: '100%',
                    padding: '7px 8px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    fontSize: '12px',
                    outline: 'none',
                  }}
                >
                  <option value={3}>3 Failed Attempts</option>
                  <option value={5}>5 Failed Attempts (Default)</option>
                  <option value={10}>10 Failed Attempts</option>
                  <option value={0}>Disabled (No Wipe)</option>
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                  Auto-Lock Timeout
                </label>
                <select
                  value={autoLockMinutes}
                  onChange={(e) => setAutoLockMinutes(parseInt(e.target.value, 10))}
                  style={{
                    width: '100%',
                    padding: '7px 8px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    fontSize: '12px',
                    outline: 'none',
                  }}
                >
                  <option value={1}>1 Minute</option>
                  <option value={5}>5 Minutes</option>
                  <option value={15}>15 Minutes</option>
                  <option value={30}>30 Minutes</option>
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '2px' }}>
              {policiesChanged && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleSavePolicies}
                  style={{
                    padding: '7px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-primary)',
                    fontSize: '12px',
                    fontWeight: 500,
                  }}
                >
                  Save Policies Only
                </button>
              )}
              <button
                type="submit"
                disabled={isSubmitting}
                style={{
                  padding: '7px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background:
                    activeTab === 'restore'
                      ? 'var(--accent)'
                      : selectedMode === 'password'
                        ? 'var(--green)'
                        : 'var(--amber)',
                  color: '#030712',
                  fontSize: '12px',
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: isSubmitting ? 'wait' : 'pointer',
                }}
              >
                {isSubmitting && <Loader2 size={13} className="animate-spin" />}
                <span>
                  {isSubmitting
                    ? 'Encrypting...'
                    : vaultConfig.isConfigured
                      ? selectedMode === 'password'
                        ? 'Switch to Password'
                        : 'Update PIN & Upgrade'
                      : activeTab === 'restore'
                        ? 'Restore & Connect Vault'
                        : selectedMode === 'password'
                          ? 'Save Password & Initialize'
                          : 'Save PIN & Initialize'}
                </span>
              </button>
            </div>
          </form>

          {/* Section 2: Opt-In Passphrase Cloud Sync */}
          {vaultConfig.isConfigured && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Cloud size={15} style={{ color: 'var(--accent)' }} />
                  <div>
                    <span style={{ fontSize: '12.5px', fontWeight: 600 }}>Opt-In Vault Cloud Sync</span>
                    <p style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>
                      Enforces strong passphrase encryption when vault leaves device
                    </p>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: '9.5px',
                    fontFamily: 'var(--font-mono)',
                    padding: '2px 5px',
                    borderRadius: '3px',
                    background: vaultConfig.isSyncEnabled ? 'var(--green-dim)' : 'var(--surface)',
                    color: vaultConfig.isSyncEnabled ? 'var(--green)' : 'var(--text-muted)',
                    fontWeight: 600,
                  }}
                >
                  {vaultConfig.isSyncEnabled ? 'ACTIVE' : 'LOCAL'}
                </span>
              </div>

              {vaultConfig.isSyncEnabled ? (
                <div
                  style={{
                    padding: '10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                  }}
                >
                  <span style={{ fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                    Sync encrypted with {kdfLabel}.
                  </span>
                  <button
                    type="button"
                    onClick={(e) => void handleToggleSync(e)}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--rose-dim)',
                      color: 'var(--rose)',
                      fontSize: '11.5px',
                      fontWeight: 600,
                    }}
                  >
                    Disable
                  </button>
                </div>
              ) : (
                <form onSubmit={(e) => void handleToggleSync(e)} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <VaultPasswordInput
                    value={syncPassphrase}
                    onChange={setSyncPassphrase}
                    disabled={isSubmitting}
                    placeholder="Enter sync passphrase (min 12 characters)..."
                  />

                  <VaultPasswordStrengthMeter password={syncPassphrase} />

                  {currentUnlockMode === 'password' ? (
                    <VaultPasswordInput
                      value={syncAuthSecret}
                      onChange={setSyncAuthSecret}
                      disabled={isSubmitting}
                      autoComplete="current-password"
                      ariaLabel="Current Vault password"
                      placeholder="Confirm current Vault password"
                    />
                  ) : (
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={7}
                      disabled={isSubmitting}
                      value={syncAuthSecret}
                      onChange={(e) => setSyncAuthSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                      placeholder="Confirm current 7-digit Vault PIN"
                      aria-label="Current 7-digit Vault PIN"
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        fontSize: '12px',
                        outline: 'none',
                        fontFamily: 'var(--font-mono)',
                        letterSpacing: '0.14em',
                      }}
                    />
                  )}

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '10.5px', marginTop: '2px' }}>
                    <span style={{ color: isSyncAuthValid ? 'var(--green)' : 'var(--text-muted)' }}>
                      {isSyncAuthValid ? '✓' : '○'}{' '}
                      {currentUnlockMode === 'password' ? 'Current Vault password' : '7-digit PIN'}
                    </span>
                    <button
                      type="submit"
                      disabled={
                        isSubmitting ||
                        !isPassLengthValid ||
                        !isPassNonNumericValid ||
                        !isSyncAuthValid
                      }
                      style={{
                        padding: '6px 12px',
                        borderRadius: 'var(--radius-sm)',
                        background:
                          !isSubmitting &&
                          isPassLengthValid &&
                          isPassNonNumericValid &&
                          isSyncAuthValid
                            ? 'var(--accent)'
                            : 'var(--surface)',
                        color:
                          !isSubmitting &&
                          isPassLengthValid &&
                          isPassNonNumericValid &&
                          isSyncAuthValid
                            ? '#030712'
                            : 'var(--text-muted)',
                        fontSize: '11.5px',
                        fontWeight: 600,
                      }}
                    >
                      Enable Vault Sync
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* Section 3: Destructive Wipe */}
          {vaultConfig.isConfigured && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <span style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--rose)' }}>
                    Purge &amp; Wipe Vault
                  </span>
                  <p style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>
                    Permanently delete all vault items and keys
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void (async () => {
                      const ok = await confirmAction({
                        title: 'Wipe Private Vault',
                        message: 'Are you sure you want to permanently delete all vault items and wipe keys?',
                        confirmLabel: 'Wipe Vault',
                        destructive: true,
                      });
                      if (ok) {
                        onWipeVault();
                        onClose();
                      }
                    })();
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '6px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--rose-dim)',
                    border: '1px solid var(--rose)',
                    color: 'var(--rose)',
                    fontSize: '11.5px',
                    fontWeight: 600,
                  }}
                >
                  <Trash2 size={12} />
                  <span>Wipe</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
