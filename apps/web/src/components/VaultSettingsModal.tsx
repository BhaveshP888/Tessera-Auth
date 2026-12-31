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
  ChevronDown,
  ChevronUp,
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

  const [setupTab, setSetupTab] = useState<'create' | 'restore'>('create');
  const [manageTab, setManageTab] = useState<'security' | 'sync'>('security');
  const [isChangeFormOpen, setIsChangeFormOpen] = useState(false);

  const [selectedMode, setSelectedMode] = useState<VaultUnlockMode>('password');
  const [currentSecret, setCurrentSecret] = useState('');
  const [secret, setSecret] = useState('');
  const [confirmSecret, setConfirmSecret] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [wipeThreshold, setWipeThreshold] = useState<number>(vaultConfig.wipeAfterAttempts ?? 5);
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(vaultConfig.autoLockTimeoutMinutes || 5);
  const [syncPassphrase, setSyncPassphrase] = useState('');
  const [syncAuthSecret, setSyncAuthSecret] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setManageTab('security');
      setIsChangeFormOpen(false);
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

    if (!vaultConfig.isConfigured && setupTab === 'create' && isWaitingForInitialCloudSync) {
      setErrorMessage(
        'Still checking your account for an existing cloud vault. Wait for initial sync to finish first.',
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
              ? 'Vault updated to Strong Password (Argon2id). All items preserved.'
              : 'Vault updated to 7-digit PIN (Argon2id). All items preserved.',
          );
          setCurrentSecret('');
          setSecret('');
          setConfirmSecret('');
          setIsChangeFormOpen(false);
        } else {
          setErrorMessage(res.error || 'Failed to update Vault unlock method.');
        }
        return;
      }

      if (setupTab === 'restore') {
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
            ? 'Vault created with Strong Password (Argon2id).'
            : 'Vault created with 7-digit PIN (Argon2id).',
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
      setSuccessMessage('Vault policies updated.');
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
      setSuccessMessage('Vault Cloud Sync disabled. Your vault is now local only.');
      return;
    }

    if (!isValidSyncPassphrase(syncPassphrase)) {
      setErrorMessage('Sync passphrase must be at least 12 characters and not purely numeric.');
      return;
    }
    if (!isCurrentModeValid(syncAuthSecret, currentUnlockMode)) {
      setErrorMessage(
        currentUnlockMode === 'password'
          ? 'Enter your current Vault password to enable sync.'
          : 'Enter your current 7-digit PIN to enable sync.',
      );
      return;
    }

    setIsSubmitting(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      const res = onEnableSync(syncPassphrase, syncAuthSecret);
      if (res.success) {
        setSuccessMessage('Vault Cloud Sync enabled.');
        setSyncPassphrase('');
        setSyncAuthSecret('');
      } else {
        setErrorMessage(res.error || 'Failed to enable sync');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const isPassValid = isValidSyncPassphrase(syncPassphrase);
  const isSyncAuthValid = isCurrentModeValid(syncAuthSecret, currentUnlockMode);
  const canEnableSync = !isSubmitting && isPassValid && isSyncAuthValid;
  const policiesChanged =
    vaultConfig.isConfigured &&
    (wipeThreshold !== vaultConfig.wipeAfterAttempts ||
      autoLockMinutes !== vaultConfig.autoLockTimeoutMinutes);

  const changeButtonLabel =
    selectedMode === currentUnlockMode
      ? selectedMode === 'password'
        ? 'Update Password'
        : 'Update PIN'
      : selectedMode === 'password'
        ? 'Switch to Password'
        : 'Switch to PIN';

  const selectStyle: React.CSSProperties = {
    width: '100%',
    padding: '8px 10px',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--surface)',
    border: '1px solid var(--border)',
    color: 'var(--text-primary)',
    fontSize: '12.5px',
    outline: 'none',
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: '12px',
    fontWeight: 500,
    color: 'var(--text-secondary)',
    marginBottom: '5px',
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(5, 9, 18, 0.72)',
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
          maxWidth: '500px',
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
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <Shield size={17} style={{ color: 'var(--amber)' }} />
            <div>
              <h3 style={{ fontSize: '15px', fontWeight: 600, margin: 0 }}>Private Vault</h3>
              <p style={{ fontSize: '11.5px', color: 'var(--text-muted)', margin: '2px 0 0' }}>
                End-to-end encrypted local vault
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close vault settings"
            style={{ color: 'var(--text-secondary)', padding: '5px', cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Clean Tab Bar */}
        <div
          style={{
            padding: '12px 20px 0',
            flexShrink: 0,
          }}
        >
          <div
            role="tablist"
            aria-label="Vault settings sections"
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '4px',
              background: 'var(--surface)',
              padding: '3px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border)',
            }}
          >
            {vaultConfig.isConfigured ? (
              <>
                <button
                  type="button"
                  role="tab"
                  aria-selected={manageTab === 'security'}
                  onClick={() => {
                    setManageTab('security');
                    setErrorMessage(null);
                    setSuccessMessage(null);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    padding: '7px 10px',
                    borderRadius: 'calc(var(--radius-sm) - 2px)',
                    background: manageTab === 'security' ? 'var(--surface-elevated)' : 'transparent',
                    color: manageTab === 'security' ? 'var(--text-primary)' : 'var(--text-secondary)',
                    border: manageTab === 'security' ? '1px solid var(--border)' : '1px solid transparent',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <ShieldCheck size={14} />
                  <span>Security</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={manageTab === 'sync'}
                  onClick={() => {
                    setManageTab('sync');
                    setErrorMessage(null);
                    setSuccessMessage(null);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    padding: '7px 10px',
                    borderRadius: 'calc(var(--radius-sm) - 2px)',
                    background: manageTab === 'sync' ? 'var(--surface-elevated)' : 'transparent',
                    color: manageTab === 'sync' ? 'var(--text-primary)' : 'var(--text-secondary)',
                    border: manageTab === 'sync' ? '1px solid var(--border)' : '1px solid transparent',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Cloud size={14} />
                  <span>Cloud Sync</span>
                  <span
                    style={{
                      fontSize: '9.5px',
                      fontFamily: 'var(--font-mono)',
                      padding: '1px 5px',
                      borderRadius: '3px',
                      background: vaultConfig.isSyncEnabled ? 'var(--green-dim)' : 'var(--surface)',
                      color: vaultConfig.isSyncEnabled ? 'var(--green)' : 'var(--text-muted)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    {vaultConfig.isSyncEnabled ? 'ON' : 'OFF'}
                  </span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  role="tab"
                  aria-selected={setupTab === 'create'}
                  onClick={() => {
                    setSetupTab('create');
                    setErrorMessage(null);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    padding: '7px 10px',
                    borderRadius: 'calc(var(--radius-sm) - 2px)',
                    background: setupTab === 'create' ? 'var(--surface-elevated)' : 'transparent',
                    color: setupTab === 'create' ? 'var(--text-primary)' : 'var(--text-secondary)',
                    border: setupTab === 'create' ? '1px solid var(--border)' : '1px solid transparent',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <PlusCircle size={14} />
                  <span>Create New</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={setupTab === 'restore'}
                  onClick={() => {
                    setSetupTab('restore');
                    setErrorMessage(null);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    padding: '7px 10px',
                    borderRadius: 'calc(var(--radius-sm) - 2px)',
                    background: setupTab === 'restore' ? 'var(--surface-elevated)' : 'transparent',
                    color: setupTab === 'restore' ? 'var(--text-primary)' : 'var(--text-secondary)',
                    border: setupTab === 'restore' ? '1px solid var(--border)' : '1px solid transparent',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Link size={14} />
                  <span>Restore Sync</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Body */}
        <div style={{ padding: '18px 20px 20px', display: 'flex', flexDirection: 'column', gap: '16px', overflowY: 'auto' }}>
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

          {/* CONFIGURED — SECURITY TAB */}
          {vaultConfig.isConfigured && manageTab === 'security' && (
            <>
              {/* Current status card */}
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  {currentUnlockMode === 'password' && !isLegacyKdf ? (
                    <ShieldCheck size={18} style={{ color: 'var(--green)', flexShrink: 0 }} />
                  ) : (
                    <AlertTriangle size={18} style={{ color: 'var(--amber)', flexShrink: 0 }} />
                  )}
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>
                      {currentUnlockMode === 'password' ? 'Strong Password' : '7-Digit PIN'}
                    </div>
                    <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: '1px' }}>
                      {kdfLabel}
                    </div>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: '10px',
                    fontFamily: 'var(--font-mono)',
                    padding: '3px 7px',
                    borderRadius: '4px',
                    background:
                      currentUnlockMode === 'password' && !isLegacyKdf
                        ? 'var(--green-dim)'
                        : 'var(--amber-dim)',
                    color:
                      currentUnlockMode === 'password' && !isLegacyKdf
                        ? 'var(--green)'
                        : 'var(--amber)',
                    fontWeight: 600,
                    letterSpacing: '0.03em',
                  }}
                >
                  {currentUnlockMode === 'password' && !isLegacyKdf
                    ? 'HARDENED'
                    : isLegacyKdf
                      ? 'LEGACY'
                      : 'PIN ONLY'}
                </span>
              </div>

              {(currentUnlockMode === 'pin' || isLegacyKdf) && !isChangeFormOpen && (
                <div
                  role="note"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'rgba(245, 158, 11, 0.1)',
                    border: '1px solid rgba(245, 158, 11, 0.35)',
                    fontSize: '11.5px',
                    color: 'var(--text-secondary)',
                    lineHeight: 1.4,
                  }}
                >
                  <span>
                    {currentUnlockMode === 'pin'
                      ? '7-digit PINs cannot stop offline brute-force attacks.'
                      : 'Upgrade to Argon2id v2 for stronger key derivation.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMode('password');
                      setIsChangeFormOpen(true);
                    }}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--amber)',
                      color: '#030712',
                      fontSize: '11.5px',
                      fontWeight: 600,
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                    }}
                  >
                    Upgrade
                  </button>
                </div>
              )}

              {/* Lock & Wipe Policies */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={labelStyle}>Auto-Lock Timeout</label>
                    <select
                      value={autoLockMinutes}
                      onChange={(e) => setAutoLockMinutes(parseInt(e.target.value, 10))}
                      style={selectStyle}
                    >
                      <option value={1}>1 Minute</option>
                      <option value={5}>5 Minutes</option>
                      <option value={15}>15 Minutes</option>
                      <option value={30}>30 Minutes</option>
                    </select>
                  </div>
                  <div>
                    <label style={labelStyle}>Wipe After Failed Attempts</label>
                    <select
                      value={wipeThreshold}
                      onChange={(e) => setWipeThreshold(parseInt(e.target.value, 10))}
                      style={selectStyle}
                    >
                      <option value={3}>3 Attempts</option>
                      <option value={5}>5 Attempts (Default)</option>
                      <option value={10}>10 Attempts</option>
                      <option value={0}>Disabled</option>
                    </select>
                  </div>
                </div>
                {policiesChanged && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      onClick={handleSavePolicies}
                      style={{
                        padding: '7px 14px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--accent)',
                        color: 'var(--accent-contrast, #ffffff)',
                        fontSize: '12px',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Save Policies
                    </button>
                  </div>
                )}
              </div>

              {/* Collapsible Change Credentials Section */}
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: '14px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setIsChangeFormOpen((prev) => !prev);
                    setErrorMessage(null);
                  }}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '9px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-primary)',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                    <KeyRound size={14} style={{ color: 'var(--amber)' }} />
                    <span>Change Password or Unlock Method</span>
                  </span>
                  {isChangeFormOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>

                {isChangeFormOpen && (
                  <form
                    onSubmit={(e) => void handleSetupOrUpdateSubmit(e)}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px',
                      marginTop: '14px',
                    }}
                  >
                    <div>
                      <label style={labelStyle}>
                        {currentUnlockMode === 'password'
                          ? 'Current Vault Password'
                          : 'Current 7-Digit PIN'}
                      </label>
                      {currentUnlockMode === 'password' ? (
                        <VaultPasswordInput
                          value={currentSecret}
                          onChange={setCurrentSecret}
                          required
                          autoComplete="current-password"
                          placeholder="Enter current Vault password"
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
                            ...selectStyle,
                            fontFamily: 'var(--font-mono)',
                            letterSpacing: '3px',
                          }}
                        />
                      )}
                    </div>

                    <VaultModeSelector
                      value={selectedMode}
                      onChange={(nextMode) => {
                        setSelectedMode(nextMode);
                        setSecret('');
                        setConfirmSecret('');
                        setErrorMessage(null);
                      }}
                      disabled={isSubmitting}
                      label="New Unlock Method"
                    />

                    {selectedMode === 'pin' && <VaultPinWarning compact />}

                    {selectedMode === 'password' ? (
                      <>
                        <div>
                          <label style={labelStyle}>New Vault Password</label>
                          <VaultPasswordInput
                            value={secret}
                            onChange={setSecret}
                            required
                            disabled={isSubmitting}
                            placeholder="12+ chars or 4+ random words"
                          />
                          <VaultPasswordStrengthMeter password={secret} />
                        </div>
                        <div>
                          <label style={labelStyle}>Confirm New Password</label>
                          <VaultPasswordInput
                            value={confirmSecret}
                            onChange={setConfirmSecret}
                            required
                            disabled={isSubmitting}
                            placeholder="Re-enter new password"
                          />
                        </div>
                      </>
                    ) : (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                        <div>
                          <label style={labelStyle}>New 7-Digit PIN</label>
                          <input
                            type="password"
                            inputMode="numeric"
                            maxLength={7}
                            required
                            disabled={isSubmitting}
                            value={secret}
                            onChange={(e) => setSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                            placeholder="•••••••"
                            style={{ ...selectStyle, fontFamily: 'var(--font-mono)', letterSpacing: '3px' }}
                          />
                        </div>
                        <div>
                          <label style={labelStyle}>Confirm PIN</label>
                          <input
                            type="password"
                            inputMode="numeric"
                            maxLength={7}
                            required
                            disabled={isSubmitting}
                            value={confirmSecret}
                            onChange={(e) => setConfirmSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                            placeholder="•••••••"
                            style={{ ...selectStyle, fontFamily: 'var(--font-mono)', letterSpacing: '3px' }}
                          />
                        </div>
                      </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => setIsChangeFormOpen(false)}
                        style={{
                          padding: '8px 14px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--surface)',
                          border: '1px solid var(--border)',
                          color: 'var(--text-primary)',
                          fontSize: '12px',
                          fontWeight: 500,
                          cursor: 'pointer',
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={isSubmitting}
                        style={{
                          padding: '8px 14px',
                          borderRadius: 'var(--radius-sm)',
                          background: selectedMode === 'password' ? 'var(--green)' : 'var(--amber)',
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
                        <span>{isSubmitting ? 'Updating...' : changeButtonLabel}</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Quiet Danger Zone */}
              <div
                style={{
                  borderTop: '1px solid var(--border)',
                  paddingTop: '14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                }}
              >
                <div>
                  <div style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--rose)' }}>
                    Wipe Vault
                  </div>
                  <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                    Permanently delete all vault items and keys.
                  </div>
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
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '6px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--rose-dim)',
                    border: '1px solid var(--rose)',
                    color: 'var(--rose)',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Trash2 size={13} />
                  <span>Wipe</span>
                </button>
              </div>
            </>
          )}

          {/* CONFIGURED — CLOUD SYNC TAB */}
          {vaultConfig.isConfigured && manageTab === 'sync' && (
            <>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <Cloud
                    size={18}
                    style={{ color: vaultConfig.isSyncEnabled ? 'var(--green)' : 'var(--text-muted)', flexShrink: 0 }}
                  />
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>
                      {vaultConfig.isSyncEnabled ? 'Cloud Sync Active' : 'Local-Only Vault'}
                    </div>
                    <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: '1px' }}>
                      {vaultConfig.isSyncEnabled
                        ? `Encrypted with ${kdfLabel}.`
                        : 'Items stay on this device until you enable sync.'}
                    </div>
                  </div>
                </div>
                {vaultConfig.isSyncEnabled && (
                  <button
                    type="button"
                    onClick={(e) => void handleToggleSync(e)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--rose-dim)',
                      border: '1px solid var(--rose)',
                      color: 'var(--rose)',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Disable
                  </button>
                )}
              </div>

              {!vaultConfig.isSyncEnabled && (
                <form
                  onSubmit={(e) => void handleToggleSync(e)}
                  style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
                >
                  <div>
                    <label style={labelStyle}>Sync Passphrase</label>
                    <VaultPasswordInput
                      value={syncPassphrase}
                      onChange={setSyncPassphrase}
                      disabled={isSubmitting}
                      placeholder="Enter a 12+ character sync passphrase"
                    />
                    <VaultPasswordStrengthMeter password={syncPassphrase} />
                  </div>

                  <div>
                    <label style={labelStyle}>
                      {currentUnlockMode === 'password'
                        ? 'Confirm Current Vault Password'
                        : 'Confirm Current 7-Digit PIN'}
                    </label>
                    {currentUnlockMode === 'password' ? (
                      <VaultPasswordInput
                        value={syncAuthSecret}
                        onChange={setSyncAuthSecret}
                        disabled={isSubmitting}
                        autoComplete="current-password"
                        ariaLabel="Current Vault password"
                        placeholder="Enter current Vault password"
                      />
                    ) : (
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={7}
                        disabled={isSubmitting}
                        value={syncAuthSecret}
                        onChange={(e) => setSyncAuthSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                        placeholder="•••••••"
                        aria-label="Current 7-digit Vault PIN"
                        style={{
                          ...selectStyle,
                          fontFamily: 'var(--font-mono)',
                          letterSpacing: '3px',
                        }}
                      />
                    )}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: '2px' }}>
                    <button
                      type="submit"
                      disabled={!canEnableSync}
                      style={{
                        padding: '8px 16px',
                        borderRadius: 'var(--radius-sm)',
                        background: canEnableSync ? 'var(--accent)' : 'var(--surface)',
                        border: canEnableSync ? '1px solid transparent' : '1px solid var(--border)',
                        color: canEnableSync ? '#ffffff' : 'var(--text-muted)',
                        fontSize: '12.5px',
                        fontWeight: 600,
                        cursor: canEnableSync ? 'pointer' : 'not-allowed',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                    >
                      {isSubmitting && <Loader2 size={13} className="animate-spin" />}
                      <span>{isSubmitting ? 'Enabling...' : 'Enable Cloud Sync'}</span>
                    </button>
                  </div>
                </form>
              )}
            </>
          )}

          {/* INITIAL SETUP (NOT CONFIGURED) */}
          {!vaultConfig.isConfigured && (
            <>
              {isWaitingForInitialCloudSync && setupTab === 'create' && (
                <div
                  role="alert"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'rgba(245, 158, 11, 0.1)',
                    border: '1px solid rgba(245, 158, 11, 0.35)',
                    color: 'var(--text-primary)',
                    fontSize: '12px',
                    lineHeight: 1.45,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    flexWrap: 'wrap',
                  }}
                >
                  <span>Checking your account for an existing cloud vault…</span>
                  <button
                    type="button"
                    onClick={() => void performSync(false)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--amber)',
                      background: 'transparent',
                      color: 'var(--text-primary)',
                      fontSize: '11.5px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Retry Sync
                  </button>
                </div>
              )}

              <form
                onSubmit={(e) => void handleSetupOrUpdateSubmit(e)}
                style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
              >
                {setupTab === 'restore' && (
                  <div>
                    <label style={labelStyle}>Sync Passphrase</label>
                    <VaultPasswordInput
                      value={restorePassphrase}
                      onChange={setRestorePassphrase}
                      required
                      autoComplete="off"
                      placeholder="Enter your 12+ character sync passphrase"
                    />
                    <VaultPasswordStrengthMeter password={restorePassphrase} />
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
                  label={setupTab === 'restore' ? 'Local Unlock Method' : 'Unlock Method'}
                />

                {selectedMode === 'pin' && <VaultPinWarning compact />}

                {selectedMode === 'password' ? (
                  <>
                    <div>
                      <label style={labelStyle}>Vault Password</label>
                      <VaultPasswordInput
                        value={secret}
                        onChange={setSecret}
                        required
                        disabled={isSubmitting}
                        placeholder="12+ chars or 4+ random words"
                      />
                      <VaultPasswordStrengthMeter password={secret} />
                    </div>
                    <div>
                      <label style={labelStyle}>Confirm Password</label>
                      <VaultPasswordInput
                        value={confirmSecret}
                        onChange={setConfirmSecret}
                        required
                        disabled={isSubmitting}
                        placeholder="Re-enter your password"
                      />
                    </div>
                  </>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                    <div>
                      <label style={labelStyle}>7-Digit PIN</label>
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={7}
                        required
                        disabled={isSubmitting}
                        value={secret}
                        onChange={(e) => setSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                        placeholder="•••••••"
                        style={{ ...selectStyle, fontFamily: 'var(--font-mono)', letterSpacing: '3px' }}
                      />
                    </div>
                    <div>
                      <label style={labelStyle}>Confirm PIN</label>
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={7}
                        required
                        disabled={isSubmitting}
                        value={confirmSecret}
                        onChange={(e) => setConfirmSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                        placeholder="•••••••"
                        style={{ ...selectStyle, fontFamily: 'var(--font-mono)', letterSpacing: '3px' }}
                      />
                    </div>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={labelStyle}>Auto-Lock Timeout</label>
                    <select
                      value={autoLockMinutes}
                      onChange={(e) => setAutoLockMinutes(parseInt(e.target.value, 10))}
                      style={selectStyle}
                    >
                      <option value={1}>1 Minute</option>
                      <option value={5}>5 Minutes</option>
                      <option value={15}>15 Minutes</option>
                      <option value={30}>30 Minutes</option>
                    </select>
                  </div>
                  <div>
                    <label style={labelStyle}>Wipe After Fails</label>
                    <select
                      value={wipeThreshold}
                      onChange={(e) => setWipeThreshold(parseInt(e.target.value, 10))}
                      style={selectStyle}
                    >
                      <option value={3}>3 Attempts</option>
                      <option value={5}>5 Attempts (Default)</option>
                      <option value={10}>10 Attempts</option>
                      <option value={0}>Disabled</option>
                    </select>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '2px' }}>
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    style={{
                      padding: '8px 16px',
                      borderRadius: 'var(--radius-sm)',
                      background:
                        setupTab === 'restore'
                          ? 'var(--accent)'
                          : selectedMode === 'password'
                            ? 'var(--green)'
                            : 'var(--amber)',
                      color: setupTab === 'restore' ? '#ffffff' : '#030712',
                      fontSize: '12.5px',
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
                        : setupTab === 'restore'
                          ? 'Restore Vault'
                          : selectedMode === 'password'
                            ? 'Create Vault'
                            : 'Create with PIN'}
                    </span>
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
