import React, { useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Fingerprint,
  KeyRound,
  Link,
  Lock,
  PlusCircle,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { isValidPin, isValidSyncPassphrase } from '@tessera/core';

import { authenticateVaultPasskey } from '../shared/passkey-unlock.js';
import { useExtensionStore } from '../shared/useExtensionStore.js';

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

  const [setupTab, setSetupTab] = useState<'create' | 'restore'>('create');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [wipeThreshold, setWipeThreshold] = useState<number>(vaultConfig.wipeAfterAttempts || 5);
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(
    vaultConfig.autoLockTimeoutMinutes || 5,
  );

  const [unlockPin, setUnlockPin] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPasskeySubmitting, setIsPasskeySubmitting] = useState(false);
  const [isWiped, setIsWiped] = useState(false);
  const [showRecoveryForm, setShowRecoveryForm] = useState(false);
  const [recoveryKitText, setRecoveryKitText] = useState('');
  const [recoveryKitPassphrase, setRecoveryKitPassphrase] = useState('');
  const [recoveryPin, setRecoveryPin] = useState('');
  const [recoveryConfirmPin, setRecoveryConfirmPin] = useState('');

  const unlockInputRef = useRef<HTMLInputElement | null>(null);

  const unlockPinId = useId();
  const setupPinId = useId();
  const setupConfirmPinId = useId();
  const restorePassphraseId = useId();
  const wipeSelectId = useId();
  const autoLockSelectId = useId();
  const recoveryKitId = useId();
  const recoveryKitPassphraseId = useId();
  const recoveryPinId = useId();
  const recoveryConfirmPinId = useId();

  useEffect(() => {
    setErrorMessage(null);
    setPin('');
    setConfirmPin('');
    setRestorePassphrase('');
    setUnlockPin('');
    setShowRecoveryForm(false);
    setRecoveryKitText('');
    setRecoveryKitPassphrase('');
    setRecoveryPin('');
    setRecoveryConfirmPin('');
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

  const trimmedRestorePass = restorePassphrase.trim();
  const isPassLengthValid = trimmedRestorePass.length >= 12;
  const isPassNonNumericValid = trimmedRestorePass.length > 0 && !/^\d+$/.test(trimmedRestorePass);

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || isPasskeySubmitting) return;
    setErrorMessage(null);

    if (!isValidPin(unlockPin)) {
      setErrorMessage('PIN must be exactly 7 numeric digits.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await unlockVault(unlockPin);
      setUnlockPin('');
      if (res.success) {
        onUnlocked?.();
      } else {
        if (res.wiped) {
          setIsWiped(true);
        }
        setErrorMessage(res.error || 'Incorrect PIN.');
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
    if (!isValidPin(recoveryPin)) {
      setErrorMessage('New PIN must be exactly 7 numeric digits (0-9).');
      return;
    }
    if (recoveryPin !== recoveryConfirmPin) {
      setErrorMessage('PIN confirmation does not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await restoreVaultFromRecoveryKit(
        recoveryKitText.trim(),
        recoveryKitPassphrase,
        recoveryPin,
        vaultConfig.wipeAfterAttempts,
        vaultConfig.autoLockTimeoutMinutes,
      );
      if (res.success) {
        setRecoveryKitText('');
        setRecoveryKitPassphrase('');
        setRecoveryPin('');
        setRecoveryConfirmPin('');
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

    if (!isValidPin(pin)) {
      setErrorMessage('PIN must be exactly 7 numeric digits (0-9).');
      return;
    }
    if (pin !== confirmPin) {
      setErrorMessage('PIN confirmation does not match.');
      return;
    }

    if (setupTab === 'restore' && !isValidSyncPassphrase(restorePassphrase)) {
      setErrorMessage('Sync passphrase must be at least 12 characters and not purely numeric.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res =
        setupTab === 'restore'
          ? await restoreVaultFromSync(restorePassphrase, pin, wipeThreshold, autoLockMinutes)
          : await setupVault(pin, wipeThreshold, autoLockMinutes);

      if (res.success) {
        setPin('');
        setConfirmPin('');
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
          Vault Purged & Sanitized
        </h3>
        <p style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
          Maximum failed attempts reached. All local Vault items and cryptographic keys have been permanently wiped.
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
              7-digit PIN &middot; PBKDF2-SHA256 &middot; Auto-wipe protection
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
            <span>Create Local PIN</span>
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
            <span>Restore via Passphrase</span>
          </button>
        </div>

        <form onSubmit={handleSetupSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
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
              <div style={{ display: 'flex', gap: '10px', marginTop: '5px', fontSize: '10.5px' }}>
                <span style={{ color: isPassLengthValid ? 'var(--success-text)' : 'var(--text-muted)' }}>
                  {isPassLengthValid ? '✓' : '○'} Min 12 chars
                </span>
                <span style={{ color: isPassNonNumericValid ? 'var(--success-text)' : 'var(--text-muted)' }}>
                  {isPassNonNumericValid ? '✓' : '○'} Non-numeric
                </span>
              </div>
            </div>
          )}

          <div className="tessera-grid-2">
            <div>
              <label htmlFor={setupPinId} className="tessera-label">
                7-Digit PIN *
              </label>
              <input
                id={setupPinId}
                type="password"
                inputMode="numeric"
                maxLength={7}
                required
                autoComplete="off"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 7))}
                placeholder="•••••••"
                className="tessera-input"
                style={{ fontFamily: 'var(--font-mono)', letterSpacing: '3px', textAlign: 'center' }}
              />
            </div>

            <div>
              <label htmlFor={setupConfirmPinId} className="tessera-label">
                Confirm PIN *
              </label>
              <input
                id={setupConfirmPinId}
                type="password"
                inputMode="numeric"
                maxLength={7}
                required
                autoComplete="off"
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 7))}
                placeholder="•••••••"
                className="tessera-input"
                style={{ fontFamily: 'var(--font-mono)', letterSpacing: '3px', textAlign: 'center' }}
              />
            </div>
          </div>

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
            background: 'var(--amber-dim)',
            color: 'var(--amber)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <KeyRound size={18} />
        </div>
        <h2 style={{ fontSize: '14.5px', fontWeight: 600 }}>Unlock Private Vault</h2>
        <p style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
          {showRecoveryForm
            ? 'Restore your Vault key from a Recovery Kit · Set a new 7-digit PIN'
            : 'Enter your 7-digit PIN · PBKDF2-SHA256 (100k rounds)'}
        </p>
      </div>

      {remainingAttempts !== null &&
        !showRecoveryForm &&
        (remainingAttempts <= 3 || vaultConfig.failedAttempts > 0) && (
        <div role="status" className="tessera-alert tessera-alert-danger" style={{ justifyContent: 'center' }}>
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
          <span>
            {remainingAttempts} attempt(s) remaining before Vault purge.
          </span>
        </div>
      )}

      {errorMessage && (
        <div role="alert" className="tessera-alert tessera-alert-danger">
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
          <span>{errorMessage}</span>
        </div>
      )}

      {showRecoveryForm ? (
        <form onSubmit={handleRecoverySubmit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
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

          <div className="tessera-grid-2">
            <div>
              <label htmlFor={recoveryPinId} className="tessera-label">
                New 7-Digit PIN *
              </label>
              <input
                id={recoveryPinId}
                type="password"
                inputMode="numeric"
                maxLength={7}
                required
                autoComplete="off"
                value={recoveryPin}
                onChange={(e) => setRecoveryPin(e.target.value.replace(/\D/g, '').slice(0, 7))}
                placeholder="•••••••"
                className="tessera-input"
                style={{ fontFamily: 'var(--font-mono)', letterSpacing: '3px', textAlign: 'center' }}
              />
            </div>
            <div>
              <label htmlFor={recoveryConfirmPinId} className="tessera-label">
                Confirm New PIN *
              </label>
              <input
                id={recoveryConfirmPinId}
                type="password"
                inputMode="numeric"
                maxLength={7}
                required
                autoComplete="off"
                value={recoveryConfirmPin}
                onChange={(e) =>
                  setRecoveryConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 7))
                }
                placeholder="•••••••"
                className="tessera-input"
                style={{ fontFamily: 'var(--font-mono)', letterSpacing: '3px', textAlign: 'center' }}
              />
            </div>
          </div>

          <p style={{ fontSize: '10.5px', color: 'var(--text-muted)', lineHeight: 1.4 }}>
            Restoring re-wraps your existing Vault key with the new PIN. The kit contains only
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
              Back to PIN
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="tessera-btn tessera-btn-primary"
              style={{ flex: 2, padding: '9px 14px' }}
            >
              {isSubmitting ? (
                <RefreshCw size={13} className="animate-spin" />
              ) : (
                <KeyRound size={13} />
              )}
              <span>{isSubmitting ? 'Restoring...' : 'Restore & Unlock Vault'}</span>
            </button>
          </div>
        </form>
      ) : (
        <>
          <form onSubmit={handleUnlockSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div>
              <label htmlFor={unlockPinId} className="tessera-label">
                7-Digit Vault PIN
              </label>
              <input
                ref={unlockInputRef}
                id={unlockPinId}
                type="password"
                inputMode="numeric"
                maxLength={7}
                required
                autoComplete="off"
                value={unlockPin}
                onChange={(e) => setUnlockPin(e.target.value.replace(/\D/g, '').slice(0, 7))}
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
                disabled={isSubmitting || isPasskeySubmitting || unlockPin.length !== 7}
                className="tessera-btn tessera-btn-primary"
                style={{ flex: 2, padding: '9px 14px' }}
              >
                {isSubmitting ? <RefreshCw size={13} className="animate-spin" /> : <Lock size={13} />}
                <span>{isSubmitting ? 'Unlocking...' : 'Unlock Vault'}</span>
              </button>
            </div>
          </form>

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
