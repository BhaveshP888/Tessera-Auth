import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Fingerprint,
  KeyRound,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { isValidSyncPassphrase } from '@tessera/core';

import {
  isPasskeyUnlockSupported,
  registerVaultPasskey,
} from '../shared/passkey-unlock.js';
import { useExtensionStore } from '../shared/useExtensionStore.js';

export interface VaultSecurityPanelProps {
  onClose?: () => void;
}

export const VaultSecurityPanel: React.FC<VaultSecurityPanelProps> = ({ onClose }) => {
  const vaultConfig = useExtensionStore((s) => s.vaultConfig);
  const enablePasskeyUnlock = useExtensionStore((s) => s.enablePasskeyUnlock);
  const disablePasskeyUnlock = useExtensionStore((s) => s.disablePasskeyUnlock);
  const exportRecoveryKit = useExtensionStore((s) => s.exportRecoveryKit);

  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [recoveryPassphrase, setRecoveryPassphrase] = useState('');
  const [recoveryConfirm, setRecoveryConfirm] = useState('');
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryKit, setRecoveryKit] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const passkeySupported = isPasskeyUnlockSupported();
  const passkeyEnrolled = Boolean(vaultConfig.passkeyUnlock?.credentialId);

  const handleEnablePasskey = async () => {
    if (passkeyBusy) return;
    setError(null);
    setMessage(null);
    setPasskeyBusy(true);
    try {
      const registration = await registerVaultPasskey('Tessera Vault');
      if (!registration.success || !registration.credentialId || !registration.prfOutput) {
        setError(registration.error ?? 'Could not register passkey.');
        return;
      }
      try {
        const res = await enablePasskeyUnlock({
          credentialId: registration.credentialId,
          prfOutput: registration.prfOutput,
          prfSalt: registration.prfSalt,
          rpId: registration.rpId,
          label: 'Tessera Vault passkey',
        });
        if (!res.success) {
          setError(res.error ?? 'Could not enable passkey unlock.');
        } else {
          setMessage('Passkey unlock enabled. The PRF secret stays on this device.');
        }
      } finally {
        registration.prfOutput.fill(0);
      }
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleDisablePasskey = async (): Promise<void> => {
    if (passkeyBusy) return;
    setError(null);
    setMessage(null);
    setPasskeyBusy(true);
    try {
      await disablePasskeyUnlock();
      setMessage('Passkey unlock removed. Your Vault password or PIN still works.');
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleCreateRecoveryKit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (recoveryBusy) return;
    setError(null);
    setMessage(null);

    if (!isValidSyncPassphrase(recoveryPassphrase)) {
      setError('Recovery passphrase must be at least 12 characters and not purely numeric.');
      return;
    }
    if (recoveryPassphrase !== recoveryConfirm) {
      setError('Recovery passphrase confirmation does not match.');
      return;
    }

    setRecoveryBusy(true);
    try {
      const res = await exportRecoveryKit(recoveryPassphrase);
      if (!res.success || !res.kit) {
        setError(res.error ?? 'Failed to create recovery kit.');
        return;
      }
      setRecoveryKit(res.kit);
      setRecoveryPassphrase('');
      setRecoveryConfirm('');
      setCopied(false);
      setMessage('Recovery kit created. Store it offline with its passphrase.');
    } finally {
      setRecoveryBusy(false);
    }
  };

  const handleCopyKit = async (): Promise<void> => {
    if (!recoveryKit) return;
    try {
      await navigator.clipboard.writeText(recoveryKit);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setError('Clipboard is unavailable. Select the kit text and copy it manually.');
    }
  };

  const handleDownloadKit = (): void => {
    if (!recoveryKit) return;
    const blob = new Blob([recoveryKit], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'tessera-vault-recovery-kit.json';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      aria-label="Vault security"
      className="tessera-card animate-fade"
      style={{
        margin: '8px 12px',
        padding: '12px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
          <ShieldCheck size={15} style={{ color: 'var(--amber)' }} />
          <strong style={{ fontSize: '12.5px' }}>Vault Security</strong>
        </div>
        {onClose && (
          <button type="button" className="tessera-btn-icon" aria-label="Close vault security" onClick={onClose}>
            <X size={14} />
          </button>
        )}
      </div>

      {(error || message) && (
        <div
          role={error ? 'alert' : 'status'}
          className={`tessera-alert ${error ? 'tessera-alert-danger' : ''}`}
          style={{ padding: '7px 9px', fontSize: '11.5px' }}
        >
          {error ? (
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
          ) : (
            <Check size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
          )}
          <span>{error ?? message}</span>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 600 }}>
          <Fingerprint size={13} />
          <span>Passkey Unlock</span>
        </div>
        <p style={{ fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.45 }}>
          Uses a WebAuthn passkey PRF secret to wrap your Vault key locally. The secret never leaves
          this device and does not replace your Vault password or PIN.
        </p>
        {passkeyEnrolled ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <span style={{ fontSize: '11px', color: 'var(--success-text)' }}>
              Passkey unlock enrolled
              {vaultConfig.passkeyUnlock?.label ? ` (${vaultConfig.passkeyUnlock.label})` : ''}
            </span>
            <button
              type="button"
              className="tessera-btn tessera-btn-secondary tessera-btn-compact"
              disabled={passkeyBusy}
              onClick={() => void handleDisablePasskey()}
            >
              {passkeyBusy ? <Loader2 size={12} className="animate-spin" /> : <KeyRound size={12} />}
              <span>Remove</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="tessera-btn tessera-btn-secondary tessera-btn-compact"
            disabled={passkeyBusy || !passkeySupported}
            title={!passkeySupported ? 'Passkeys are not supported in this browser.' : undefined}
            onClick={() => void handleEnablePasskey()}
          >
            {passkeyBusy ? <Loader2 size={12} className="animate-spin" /> : <Fingerprint size={12} />}
            <span>
              {!passkeySupported
                ? 'Passkeys unavailable in this browser'
                : passkeyBusy
                  ? 'Waiting for passkey...'
                  : 'Enable Passkey Unlock'}
            </span>
          </button>
        )}
      </div>

      <div
        style={{
          borderTop: '1px solid var(--border)',
          paddingTop: '10px',
          display: 'flex',
          flexDirection: 'column',
          gap: '7px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 600 }}>
          <KeyRound size={13} />
          <span>Recovery Kit</span>
        </div>
        <p style={{ fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.45 }}>
          Creates a passphrase-encrypted backup kit to restore Vault access if you forget your
          password or PIN. The kit contains only ciphertext; keep it and its passphrase separate
          from this device.
        </p>

        {recoveryKit ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <textarea
              readOnly
              aria-label="Vault recovery kit"
              value={recoveryKit}
              rows={5}
              className="tessera-textarea"
              style={{ fontFamily: 'var(--font-mono)', fontSize: '10.5px' }}
            />
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="tessera-btn tessera-btn-secondary tessera-btn-compact"
                onClick={() => void handleCopyKit()}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? 'Copied' : 'Copy Kit'}</span>
              </button>
              <button
                type="button"
                className="tessera-btn tessera-btn-secondary tessera-btn-compact"
                onClick={handleDownloadKit}
              >
                <Download size={12} />
                <span>Download</span>
              </button>
              <button
                type="button"
                className="tessera-btn tessera-btn-ghost tessera-btn-compact"
                onClick={() => setRecoveryKit(null)}
              >
                <X size={12} />
                <span>Hide</span>
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => void handleCreateRecoveryKit(e)}
            style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}
          >
            <input
              type="password"
              autoComplete="new-password"
              className="tessera-input"
              placeholder="Recovery passphrase (12+ chars)"
              aria-label="Recovery kit passphrase"
              value={recoveryPassphrase}
              onChange={(e) => setRecoveryPassphrase(e.target.value)}
            />
            <input
              type="password"
              autoComplete="new-password"
              className="tessera-input"
              placeholder="Confirm recovery passphrase"
              aria-label="Confirm recovery kit passphrase"
              value={recoveryConfirm}
              onChange={(e) => setRecoveryConfirm(e.target.value)}
            />
            <button
              type="submit"
              disabled={recoveryBusy}
              className="tessera-btn tessera-btn-secondary tessera-btn-compact"
              style={{ alignSelf: 'flex-start' }}
            >
              {recoveryBusy ? <Loader2 size={12} className="animate-spin" /> : <KeyRound size={12} />}
              <span>{recoveryBusy ? 'Creating...' : 'Create Recovery Kit'}</span>
            </button>
          </form>
        )}
      </div>
    </section>
  );
};
