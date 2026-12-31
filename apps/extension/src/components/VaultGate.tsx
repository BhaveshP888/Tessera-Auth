import React, { useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Link,
  Lock,
  PlusCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { VaultUnlockMode } from '@tessera/schemas';
import {
  evaluateVaultPasswordStrength,
  formatVaultKdfLabel,
  getVaultUnlockMode,
  isValidPin,
  isValidSyncPassphrase,
  isValidVaultPassword,
} from '@tessera/core';

import { authenticateVaultPasskey } from '../shared/passkey-unlock.js';
import { useExtensionStore } from '../shared/useExtensionStore.js';

const STRENGTH_COLORS: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'var(--border)',
  1: 'var(--danger-text)',
  2: 'var(--amber)',
  3: 'var(--accent)',
  4: 'var(--success-text)',
};

const ExtensionPasswordStrength: React.FC<{ password: string }> = ({ password }) => {
  const strength = evaluateVaultPasswordStrength(password);
  const color = STRENGTH_COLORS[strength.score];
  const hasInput = password.trim().length > 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '4px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <div style={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '3px' }}>
          {[1, 2, 3, 4].map((seg) => (
            <div
              key={seg}
              style={{
                height: '3px',
                borderRadius: '999px',
                background: hasInput && strength.score >= seg ? color : 'var(--border)',
              }}
            />
          ))}
        </div>
        <span style={{ fontSize: '10px', fontWeight: 600, color: hasInput ? color : 'var(--text-muted)' }}>
          {hasInput ? strength.label : 'Min 12 chars'}
        </span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '10px' }}>
        <span style={{ color: strength.checks.minLength ? 'var(--success-text)' : 'var(--text-muted)' }}>
          {strength.checks.minLength ? '✓' : '○'} 12+ chars
        </span>
        <span style={{ color: strength.checks.notNumericOnly ? 'var(--success-text)' : 'var(--text-muted)' }}>
          {strength.checks.notNumericOnly ? '✓' : '○'} Non-numeric
        </span>
      </div>
    </div>
  );
};

const ExtensionPinWarning: React.FC = () => (
  <div
    role="note"
    style={{
      display: 'flex',
      alignItems: 'flex-start',
      gap: '7px',
      padding: '8px 9px',
      borderRadius: 'var(--radius-sm)',
      background: 'rgba(245, 158, 11, 0.1)',
      border: '1px solid rgba(245, 158, 11, 0.35)',
      fontSize: '10.5px',
      lineHeight: 1.4,
      color: 'var(--text-secondary)',
    }}
  >
    <AlertTriangle size={13} style={{ color: 'var(--amber)', flexShrink: 0, marginTop: '1px' }} />
    <span>
      <strong style={{ color: 'var(--amber)' }}>Limited brute-force protection:</strong> A 7-digit
      PIN cannot stop offline brute-force attacks if someone gains access to your device, backup,
      or account key. A 12+ character password with mixed letters, numbers, and symbols is safer.
    </span>
  </div>
);

export interface VaultGateProps {
  mode?: 'unlock' | 'setup';
  onUnlocked?: () => void;
  onCancel?: () => void;
}

export const VaultGate: React.FC<VaultGateProps> = ({
  mode,
  onUnlocked,
  onCancel,
}) => {
  const vaultConfig = useExtensionStore((s) => s.vaultConfig);
  const setupVault = useExtensionStore((s) => s.setupVault);
  const restoreVaultFromSync = useExtensionStore((s) => s.restoreVaultFromSync);
  const unlockVault = useExtensionStore((s) => s.unlockVault);
  const unlockVaultWithPasskey = useExtensionStore((s) => s.unlockVaultWithPasskey);
  const restoreVaultFromRecoveryKit = useExtensionStore((s) => s.restoreVaultFromRecoveryKit);

  const isSetupMode = mode === 'setup' || !vaultConfig.isConfigured;
  const activeUnlockMode = getVaultUnlockMode(vaultConfig);
  const isPasswordUnlock = activeUnlockMode === 'password';
  const kdfLabel = formatVaultKdfLabel(vaultConfig);

  const [setupTab, setSetupTab] = useState<'create' | 'restore'>('create');
  const [setupMode, setSetupMode] = useState<VaultUnlockMode>('password');
  const [secret, setSecret] = useState('');
  const [confirmSecret, setConfirmSecret] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [wipeThreshold, setWipeThreshold] = useState<number>(vaultConfig.wipeAfterAttempts || 5);
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(
    vaultConfig.autoLockTimeoutMinutes || 5,
  );

  const [unlockSecret, setUnlockSecret] = useState('');
  const [showUnlockPassword, setShowUnlockPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPasskeySubmitting, setIsPasskeySubmitting] = useState(false);
  const [isWiped, setIsWiped] = useState(false);
  const [showRecoveryForm, setShowRecoveryForm] = useState(false);
  const [recoveryKitText, setRecoveryKitText] = useState('');
  const [recoveryKitPassphrase, setRecoveryKitPassphrase] = useState('');
  const [recoveryMode, setRecoveryMode] = useState<VaultUnlockMode>('password');
  const [recoverySecret, setRecoverySecret] = useState('');
  const [recoveryConfirmSecret, setRecoveryConfirmSecret] = useState('');

  const unlockInputRef = useRef<HTMLInputElement | null>(null);

  const unlockInputId = useId();
  const setupSecretId = useId();
  const setupConfirmSecretId = useId();
  const restorePassphraseId = useId();
  const wipeSelectId = useId();
  const autoLockSelectId = useId();
  const recoveryKitId = useId();
  const recoveryKitPassphraseId = useId();
  const recoverySecretId = useId();
  const recoveryConfirmSecretId = useId();

  useEffect(() => {
    setErrorMessage(null);
    setSecret('');
    setConfirmSecret('');
    setRestorePassphrase('');
    setUnlockSecret('');
    setShowUnlockPassword(false);
    setShowRecoveryForm(false);
    setRecoveryKitText('');
    setRecoveryKitPassphrase('');
    setRecoverySecret('');
    setRecoveryConfirmSecret('');
  }, [isSetupMode, vaultConfig.isConfigured]);

  useEffect(() => {
    if (!isSetupMode && !isWiped) {
      const timer = window.setTimeout(() => unlockInputRef.current?.focus(), 40);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [isSetupMode, isWiped]);

  const remainingAttempts =
    vaultConfig.wipeAfterAttempts > 0
      ? Math.max(0, vaultConfig.wipeAfterAttempts - vaultConfig.failedAttempts)
      : null;

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || isPasskeySubmitting) return;
    setErrorMessage(null);

    if (isPasswordUnlock) {
      if (!isValidVaultPassword(unlockSecret)) {
        setErrorMessage('Vault password must be at least 12 characters and not purely numeric.');
        return;
      }
    } else if (!isValidPin(unlockSecret)) {
      setErrorMessage('PIN must be exactly 7 numeric digits.');
      return;
    }

    setIsSubmitting(true);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    try {
      const res = await unlockVault(unlockSecret);
      setUnlockSecret('');
      if (res.success) {
        onUnlocked?.();
      } else {
        if (res.wiped) {
          setIsWiped(true);
        }
        setErrorMessage(
          res.error || (isPasswordUnlock ? 'Incorrect Vault password.' : 'Incorrect PIN.'),
        );
        window.setTimeout(() => unlockInputRef.current?.focus(), 50);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePasskeyUnlock = async (): Promise<void> => {
    if (isSubmitting || isPasskeySubmitting) return;
    const config = vaultConfig.passkeyUnlock;
    if (!config) {
      setErrorMessage('Passkey unlock is not configured on this device.');
      return;
    }
    setErrorMessage(null);
    setIsPasskeySubmitting(true);
    try {
      const auth = await authenticateVaultPasskey(config);
      if (!auth.success || !auth.prfOutput) {
        setErrorMessage(auth.error ?? 'Passkey verification failed.');
        return;
      }
      let res;
      try {
        res = await unlockVaultWithPasskey(auth.prfOutput);
      } finally {
        auth.prfOutput.fill(0);
      }
      if (res.success) {
        onUnlocked?.();
      } else {
        if (res.wiped) {
          setIsWiped(true);
        }
        setErrorMessage(res.error ?? 'Passkey verification failed.');
      }
    } finally {
      setIsPasskeySubmitting(false);
    }
  };

  const handleRecoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || isPasskeySubmitting) return;
    setErrorMessage(null);

    if (!recoveryKitText.trim()) {
      setErrorMessage('Paste your Vault Recovery Kit JSON.');
      return;
    }
    if (!recoveryKitPassphrase) {
      setErrorMessage('Recovery kit passphrase is required.');
      return;
    }
    if (recoveryMode === 'password') {
      if (!isValidVaultPassword(recoverySecret)) {
        setErrorMessage('New Vault password must be at least 12 characters and not purely numeric.');
        return;
      }
    } else if (!isValidPin(recoverySecret)) {
      setErrorMessage('New PIN must be exactly 7 numeric digits (0-9).');
      return;
    }
    if (recoverySecret !== recoveryConfirmSecret) {
      setErrorMessage('Confirmation does not match.');
      return;
    }

    setIsSubmitting(true);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    try {
      const res = await restoreVaultFromRecoveryKit(
        recoveryKitText.trim(),
        recoveryKitPassphrase,
        recoverySecret,
        vaultConfig.wipeAfterAttempts,
        vaultConfig.autoLockTimeoutMinutes,
        { unlockMode: recoveryMode },
      );
      if (res.success) {
        setRecoveryKitText('');
        setRecoveryKitPassphrase('');
        setRecoverySecret('');
        setRecoveryConfirmSecret('');
        setShowRecoveryForm(false);
        onUnlocked?.();
      } else {
        setErrorMessage(res.error ?? 'Failed to restore vault from recovery kit.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);

    if (setupMode === 'password') {
      if (!isValidVaultPassword(secret)) {
        setErrorMessage('Vault password must be at least 12 characters and not purely numeric.');
        return;
      }
    } else if (!isValidPin(secret)) {
      setErrorMessage('PIN must be exactly 7 numeric digits (0-9).');
      return;
    }
    if (secret !== confirmSecret) {
      setErrorMessage('Confirmation does not match.');
      return;
    }

    if (setupTab === 'restore' && !isValidSyncPassphrase(restorePassphrase)) {
      setErrorMessage('Sync passphrase must be at least 12 characters and not purely numeric.');
      return;
    }

    setIsSubmitting(true);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    try {
      const res =
        setupTab === 'restore'
          ? await restoreVaultFromSync(
              restorePassphrase,
              secret,
              wipeThreshold,
              autoLockMinutes,
              { unlockMode: setupMode },
            )
          : await setupVault(secret, wipeThreshold, autoLockMinutes, { unlockMode: setupMode });

      if (res.success) {
        setSecret('');
        setConfirmSecret('');
        setRestorePassphrase('');
        onUnlocked?.();
      } else {
        setErrorMessage(res.error ?? 'Failed to configure Private Vault.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isWiped) {
    return (
      <div
        className="animate-fade"
        style={{
          padding: '20px 16px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          gap: '12px',
        }}
      >
        <div
          style={{
            width: '44px',
            height: '44px',
            borderRadius: '50%',
            background: 'var(--danger-bg)',
            border: '1px solid var(--danger-border)',
            color: 'var(--danger-text)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ShieldAlert size={22} />
        </div>
        <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--danger-text)' }}>
          Vault Purged &amp; Sanitized
        </h3>
        <p style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
          Maximum failed attempts reached. Local Vault items and keys have been cleared on this
          device.
        </p>
        <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
          <button
            type="button"
            onClick={() => setIsWiped(false)}
            className="tessera-btn tessera-btn-primary"
          >
            Set Up New Vault
          </button>
          {onCancel && (
            <button
              type="button"
              onClick={() => {
                setIsWiped(false);
                onCancel();
              }}
              className="tessera-btn tessera-btn-secondary"
            >
              Close
            </button>
          )}
        </div>
      </div>
    );
  }

  if (isSetupMode) {
    return (
      <div
        className="animate-fade"
        style={{
          padding: '14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          width: '100%',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div
            style={{
              width: '26px',
              height: '26px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--amber-dim)',
              color: 'var(--amber)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Lock size={14} />
          </div>
          <div>
            <h2 style={{ fontSize: '14px', fontWeight: 600 }}>Configure Private Vault</h2>
            <p style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
              Argon2id (19 MiB, t=2) &middot; Auto-wipe protection
            </p>
          </div>
        </div>

        {/* Setup Tabs */}
        <div
          role="tablist"
          aria-label="Vault setup mode"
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
              gap: '5px',
              padding: '6px 8px',
              borderRadius: '4px',
              fontSize: '11.5px',
              fontWeight: 600,
              background: setupTab === 'create' ? 'var(--accent)' : 'transparent',
              color: setupTab === 'create' ? 'var(--accent-contrast)' : 'var(--text-secondary)',
            }}
          >
            <PlusCircle size={12} />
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
              gap: '5px',
              padding: '6px 8px',
              borderRadius: '4px',
              fontSize: '11.5px',
              fontWeight: 600,
              background: setupTab === 'restore' ? 'var(--accent)' : 'transparent',
              color: setupTab === 'restore' ? 'var(--accent-contrast)' : 'var(--text-secondary)',
            }}
          >
            <Link size={12} />
            <span>Restore Sync</span>
          </button>
        </div>

        <form onSubmit={(e) => void handleSetupSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {errorMessage && (
            <div role="alert" className="tessera-alert tessera-alert-danger">
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
              <span>{errorMessage}</span>
            </div>
          )}

          {setupTab === 'restore' && (
            <div>
              <label htmlFor={restorePassphraseId} className="tessera-label">
                Sync Passphrase *
              </label>
              <input
                id={restorePassphraseId}
                type="password"
                required
                autoComplete="off"
                value={restorePassphrase}
                onChange={(e) => setRestorePassphrase(e.target.value)}
                placeholder="Enter 12+ character sync passphrase"
                className="tessera-input"
              />
              <ExtensionPasswordStrength password={restorePassphrase} />
            </div>
          )}

          {/* Unlock method choice */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }} role="radiogroup" aria-label="Unlock method">
            <button
              type="button"
              role="radio"
              aria-checked={setupMode === 'password'}
              onClick={() => {
                setSetupMode('password');
                setSecret('');
                setConfirmSecret('');
                setErrorMessage(null);
              }}
              style={{
                padding: '7px 8px',
                borderRadius: 'var(--radius-sm)',
                border: setupMode === 'password' ? '1.5px solid var(--success-text)' : '1px solid var(--border)',
                background: setupMode === 'password' ? 'rgba(16, 185, 129, 0.08)' : 'var(--surface)',
                textAlign: 'left',
                fontSize: '11px',
                fontWeight: 600,
                display: 'flex',
                flexDirection: 'column',
                gap: '2px',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <ShieldCheck size={12} style={{ color: 'var(--success-text)' }} />
                Password
              </span>
              <span style={{ fontSize: '9.5px', color: 'var(--success-text)' }}>Recommended</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={setupMode === 'pin'}
              onClick={() => {
                setSetupMode('pin');
                setSecret('');
                setConfirmSecret('');
                setErrorMessage(null);
              }}
              style={{
                padding: '7px 8px',
                borderRadius: 'var(--radius-sm)',
                border: setupMode === 'pin' ? '1.5px solid var(--amber)' : '1px solid var(--border)',
                background: setupMode === 'pin' ? 'var(--amber-dim)' : 'var(--surface)',
                textAlign: 'left',
                fontSize: '11px',
                fontWeight: 600,
                display: 'flex',
                flexDirection: 'column',
                gap: '2px',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <KeyRound size={12} style={{ color: 'var(--amber)' }} />
                7-Digit PIN
              </span>
              <span style={{ fontSize: '9.5px', color: 'var(--text-muted)' }}>Less secure</span>
            </button>
          </div>

          {setupMode === 'pin' && <ExtensionPinWarning />}

          {setupMode === 'password' ? (
            <>
              <div>
                <label htmlFor={setupSecretId} className="tessera-label">
                  Vault Password *
                </label>
                <input
                  id={setupSecretId}
                  type="password"
                  required
                  autoComplete="new-password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="12+ chars or 4+ random words"
                  className="tessera-input"
                />
                <ExtensionPasswordStrength password={secret} />
              </div>

              <div>
                <label htmlFor={setupConfirmSecretId} className="tessera-label">
                  Confirm Password *
                </label>
                <input
                  id={setupConfirmSecretId}
                  type="password"
                  required
                  autoComplete="new-password"
                  value={confirmSecret}
                  onChange={(e) => setConfirmSecret(e.target.value)}
                  placeholder="Re-enter Vault password"
                  className="tessera-input"
                />
              </div>
            </>
          ) : (
            <div className="tessera-grid-2">
              <div>
                <label htmlFor={setupSecretId} className="tessera-label">
                  7-Digit PIN *
                </label>
                <input
                  id={setupSecretId}
                  type="password"
                  inputMode="numeric"
                  maxLength={7}
                  required
                  autoComplete="off"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                  placeholder="•••••••"
                  className="tessera-input"
                  style={{ fontFamily: 'var(--font-mono)', letterSpacing: '3px', textAlign: 'center' }}
                />
              </div>

              <div>
                <label htmlFor={setupConfirmSecretId} className="tessera-label">
                  Confirm PIN *
                </label>
                <input
                  id={setupConfirmSecretId}
                  type="password"
                  inputMode="numeric"
                  maxLength={7}
                  required
                  autoComplete="off"
                  value={confirmSecret}
                  onChange={(e) => setConfirmSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                  placeholder="•••••••"
                  className="tessera-input"
                  style={{ fontFamily: 'var(--font-mono)', letterSpacing: '3px', textAlign: 'center' }}
                />
              </div>
            </div>
          )}

          <div className="tessera-grid-2">
            <div>
              <label htmlFor={wipeSelectId} className="tessera-label">
                Wipe After Fails
              </label>
              <select
                id={wipeSelectId}
                value={wipeThreshold}
                onChange={(e) => setWipeThreshold(Number.parseInt(e.target.value, 10))}
                className="tessera-select"
              >
                <option value={3}>3 Attempts</option>
                <option value={5}>5 Attempts (Default)</option>
                <option value={10}>10 Attempts</option>
                <option value={0}>Disabled</option>
              </select>
            </div>

            <div>
              <label htmlFor={autoLockSelectId} className="tessera-label">
                Auto-Lock
              </label>
              <select
                id={autoLockSelectId}
                value={autoLockMinutes}
                onChange={(e) => setAutoLockMinutes(Number.parseInt(e.target.value, 10))}
                className="tessera-select"
              >
                <option value={1}>1 Minute</option>
                <option value={5}>5 Minutes</option>
                <option value={15}>15 Minutes</option>
                <option value={30}>30 Minutes</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
            {onCancel && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onCancel}
                className="tessera-btn tessera-btn-secondary"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={isSubmitting}
              className="tessera-btn tessera-btn-primary"
              style={{ flex: onCancel ? undefined : 1 }}
            >
              {isSubmitting ? <RefreshCw size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
              <span>
                {isSubmitting
                  ? 'Configuring...'
                  : setupTab === 'restore'
                    ? 'Restore & Unlock Vault'
                    : setupMode === 'password'
                      ? 'Save Password & Unlock'
                      : 'Save PIN & Unlock'}
              </span>
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div
      className="animate-fade"
      style={{
        padding: '16px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        width: '100%',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '6px' }}>
        <div
          style={{
            width: '38px',
            height: '38px',
            borderRadius: '50%',
            background: isPasswordUnlock ? 'rgba(16, 185, 129, 0.14)' : 'var(--amber-dim)',
            color: isPasswordUnlock ? 'var(--success-text)' : 'var(--amber)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {isPasswordUnlock ? <ShieldCheck size={18} /> : <KeyRound size={18} />}
        </div>
        <h2 style={{ fontSize: '14.5px', fontWeight: 600 }}>Unlock Private Vault</h2>
        <p style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
          {showRecoveryForm
            ? 'Restore your Vault key from a Recovery Kit'
            : `${isPasswordUnlock ? 'Enter your Vault password' : 'Enter your 7-digit PIN'} · ${kdfLabel}`}
        </p>
      </div>

      {remainingAttempts !== null &&
        !showRecoveryForm &&
        (remainingAttempts <= 3 || vaultConfig.failedAttempts > 0) && (
          <div role="status" className="tessera-alert tessera-alert-danger" style={{ justifyContent: 'center' }}>
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
            <span>{remainingAttempts} attempt(s) remaining before local Vault purge.</span>
          </div>
        )}

      {errorMessage && (
        <div role="alert" className="tessera-alert tessera-alert-danger">
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
          <span>{errorMessage}</span>
        </div>
      )}

      {showRecoveryForm ? (
        <form onSubmit={(e) => void handleRecoverySubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div>
            <label htmlFor={recoveryKitId} className="tessera-label">
              Vault Recovery Kit JSON
            </label>
            <textarea
              id={recoveryKitId}
              className="tessera-textarea"
              rows={4}
              required
              autoComplete="off"
              spellCheck={false}
              value={recoveryKitText}
              onChange={(e) => setRecoveryKitText(e.target.value)}
              placeholder="Paste the recovery kit contents here"
              style={{ fontFamily: 'var(--font-mono)', fontSize: '10.5px' }}
            />
          </div>

          <div>
            <label htmlFor={recoveryKitPassphraseId} className="tessera-label">
              Recovery Passphrase *
            </label>
            <input
              id={recoveryKitPassphraseId}
              type="password"
              required
              autoComplete="off"
              value={recoveryKitPassphrase}
              onChange={(e) => setRecoveryKitPassphrase(e.target.value)}
              placeholder="Passphrase used when creating the kit"
              className="tessera-input"
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
            <button
              type="button"
              onClick={() => {
                setRecoveryMode('password');
                setRecoverySecret('');
                setRecoveryConfirmSecret('');
              }}
              className={`tessera-btn tessera-btn-compact ${recoveryMode === 'password' ? 'tessera-btn-primary' : 'tessera-btn-secondary'}`}
            >
              New Password
            </button>
            <button
              type="button"
              onClick={() => {
                setRecoveryMode('pin');
                setRecoverySecret('');
                setRecoveryConfirmSecret('');
              }}
              className={`tessera-btn tessera-btn-compact ${recoveryMode === 'pin' ? 'tessera-btn-primary' : 'tessera-btn-secondary'}`}
            >
              New 7-Digit PIN
            </button>
          </div>

          {recoveryMode === 'pin' && <ExtensionPinWarning />}

          {recoveryMode === 'password' ? (
            <>
              <div>
                <label htmlFor={recoverySecretId} className="tessera-label">
                  New Vault Password *
                </label>
                <input
                  id={recoverySecretId}
                  type="password"
                  required
                  autoComplete="new-password"
                  value={recoverySecret}
                  onChange={(e) => setRecoverySecret(e.target.value)}
                  placeholder="12+ character password"
                  className="tessera-input"
                />
              </div>
              <div>
                <label htmlFor={recoveryConfirmSecretId} className="tessera-label">
                  Confirm New Password *
                </label>
                <input
                  id={recoveryConfirmSecretId}
                  type="password"
                  required
                  autoComplete="new-password"
                  value={recoveryConfirmSecret}
                  onChange={(e) => setRecoveryConfirmSecret(e.target.value)}
                  placeholder="Re-enter password"
                  className="tessera-input"
                />
              </div>
            </>
          ) : (
            <div className="tessera-grid-2">
              <div>
                <label htmlFor={recoverySecretId} className="tessera-label">
                  New 7-Digit PIN *
                </label>
                <input
                  id={recoverySecretId}
                  type="password"
                  inputMode="numeric"
                  maxLength={7}
                  required
                  autoComplete="off"
                  value={recoverySecret}
                  onChange={(e) => setRecoverySecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                  placeholder="•••••••"
                  className="tessera-input"
                  style={{ fontFamily: 'var(--font-mono)', letterSpacing: '3px', textAlign: 'center' }}
                />
              </div>
              <div>
                <label htmlFor={recoveryConfirmSecretId} className="tessera-label">
                  Confirm New PIN *
                </label>
                <input
                  id={recoveryConfirmSecretId}
                  type="password"
                  inputMode="numeric"
                  maxLength={7}
                  required
                  autoComplete="off"
                  value={recoveryConfirmSecret}
                  onChange={(e) =>
                    setRecoveryConfirmSecret(e.target.value.replace(/\D/g, '').slice(0, 7))
                  }
                  placeholder="•••••••"
                  className="tessera-input"
                  style={{ fontFamily: 'var(--font-mono)', letterSpacing: '3px', textAlign: 'center' }}
                />
              </div>
            </div>
          )}

          <p style={{ fontSize: '10.5px', color: 'var(--text-muted)', lineHeight: 1.4 }}>
            Restoring re-wraps your existing Vault key using Argon2id. The kit contains only
            ciphertext; it never reveals your Vault key or passphrase.
          </p>

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                setShowRecoveryForm(false);
                setErrorMessage(null);
              }}
              className="tessera-btn tessera-btn-secondary"
              style={{ flex: 1 }}
            >
              Back
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="tessera-btn tessera-btn-primary"
              style={{ flex: 2, padding: '9px 14px' }}
            >
              {isSubmitting ? <RefreshCw size={13} className="animate-spin" /> : <KeyRound size={13} />}
              <span>{isSubmitting ? 'Restoring...' : 'Restore & Unlock'}</span>
            </button>
          </div>
        </form>
      ) : (
        <>
          <form onSubmit={(e) => void handleUnlockSubmit(e)} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div>
              <label htmlFor={unlockInputId} className="tessera-label">
                {isPasswordUnlock ? 'Vault Password' : '7-Digit Vault PIN'}
              </label>
              {isPasswordUnlock ? (
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <input
                    ref={unlockInputRef}
                    id={unlockInputId}
                    type={showUnlockPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={unlockSecret}
                    onChange={(e) => setUnlockSecret(e.target.value)}
                    placeholder="Enter your Vault password"
                    className="tessera-input"
                    style={{ paddingRight: '34px' }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowUnlockPassword((prev) => !prev)}
                    aria-label={showUnlockPassword ? 'Hide password' : 'Show password'}
                    style={{
                      position: 'absolute',
                      right: '6px',
                      padding: '4px',
                      color: 'var(--text-muted)',
                      display: 'inline-flex',
                    }}
                  >
                    {showUnlockPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              ) : (
                <input
                  ref={unlockInputRef}
                  id={unlockInputId}
                  type="password"
                  inputMode="numeric"
                  maxLength={7}
                  required
                  autoComplete="off"
                  value={unlockSecret}
                  onChange={(e) => setUnlockSecret(e.target.value.replace(/\D/g, '').slice(0, 7))}
                  placeholder="•••••••"
                  className="tessera-input"
                  style={{
                    fontSize: '20px',
                    fontWeight: 700,
                    fontFamily: 'var(--font-mono)',
                    letterSpacing: '6px',
                    textAlign: 'center',
                    padding: '10px 12px',
                  }}
                />
              )}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: '11px',
                color: 'var(--text-muted)',
                padding: '2px 0',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <Clock size={11} />
                <span>Auto-locks after {vaultConfig.autoLockTimeoutMinutes} min</span>
              </span>
              <span>{vaultConfig.isSyncEnabled ? 'Cloud Sync Active' : 'Local-Only Vault'}</span>
            </div>

            <div style={{ display: 'flex', gap: '8px' }}>
              {onCancel && (
                <button
                  type="button"
                  disabled={isSubmitting || isPasskeySubmitting}
                  onClick={onCancel}
                  className="tessera-btn tessera-btn-secondary"
                  style={{ flex: 1 }}
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                disabled={
                  isSubmitting ||
                  isPasskeySubmitting ||
                  (isPasswordUnlock ? unlockSecret.trim().length < 12 : unlockSecret.length !== 7)
                }
                className="tessera-btn tessera-btn-primary"
                style={{ flex: 2, padding: '9px 14px' }}
              >
                {isSubmitting ? <RefreshCw size={13} className="animate-spin" /> : <Lock size={13} />}
                <span>{isSubmitting ? 'Unlocking...' : 'Unlock Vault'}</span>
              </button>
            </div>
          </form>

          {!isPasswordUnlock && (
            <p style={{ fontSize: '10px', color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.35, margin: 0 }}>
              7-digit PIN is a convenience lock only — switch to a strong password in the web app&apos;s Vault Settings for brute-force protection.
            </p>
          )}

          {vaultConfig.passkeyUnlock && (
            <button
              type="button"
              disabled={isSubmitting || isPasskeySubmitting}
              onClick={() => void handlePasskeyUnlock()}
              className="tessera-btn tessera-btn-secondary"
              style={{ width: '100%', padding: '9px 14px' }}
            >
              {isPasskeySubmitting ? (
                <RefreshCw size={13} className="animate-spin" />
              ) : (
                <Fingerprint size={14} />
              )}
              <span>{isPasskeySubmitting ? 'Verifying passkey...' : 'Unlock with Passkey'}</span>
            </button>
          )}

          <button
            type="button"
            disabled={isSubmitting || isPasskeySubmitting}
            onClick={() => {
              setShowRecoveryForm(true);
              setErrorMessage(null);
            }}
            className="tessera-btn tessera-btn-ghost tessera-btn-compact"
            style={{ alignSelf: 'center' }}
          >
            <KeyRound size={12} />
            <span>Use a Recovery Kit</span>
          </button>
        </>
      )}
    </div>
  );
};
