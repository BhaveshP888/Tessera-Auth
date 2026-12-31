import React, { useState, useEffect, useRef } from 'react';
import { X, Lock, KeyRound, AlertTriangle, ShieldAlert, ShieldCheck, Loader2 } from 'lucide-react';
import type { VaultConfig } from '@tessera/schemas';
import {
  formatVaultKdfLabel,
  getVaultUnlockMode,
  isValidPin,
  isValidVaultPassword,
} from '@tessera/core';

import { useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { VaultPasswordInput } from './VaultSecretUI.js';

export interface VaultPinModalProps {
  isOpen?: boolean;
  onClose?: () => void;
  vaultConfig?: VaultConfig;
  onUnlock?: (secret: string) =>
    | { success: boolean; error?: string; remainingAttempts?: number; wiped?: boolean }
    | Promise<{ success: boolean; error?: string; remainingAttempts?: number; wiped?: boolean }>;
  failedAttempts?: number;
  wipeAfterAttempts?: number;
}

export const VaultPinModal: React.FC<VaultPinModalProps> = (props) => {
  const storeIsOpen = useUIStore((s) => s.activeModal === 'vault-pin');
  const storeCloseModal = useUIStore((s) => s.closeModal);

  const storeUnlockVault = useLibraryStore((s) => s.unlockVault);
  const storeVaultConfig = useLibraryStore((s) => s.vaultConfig);

  const isOpen = props.isOpen !== undefined ? props.isOpen : storeIsOpen;
  const onClose = props.onClose || storeCloseModal;
  const onUnlock = props.onUnlock || storeUnlockVault;
  const vaultConfig = props.vaultConfig || storeVaultConfig;
  const failedAttempts =
    props.failedAttempts !== undefined ? props.failedAttempts : vaultConfig.failedAttempts;
  const wipeAfterAttempts =
    props.wipeAfterAttempts !== undefined ? props.wipeAfterAttempts : vaultConfig.wipeAfterAttempts;

  const unlockMode = getVaultUnlockMode(vaultConfig);
  const isPasswordMode = unlockMode === 'password';
  const kdfLabel = formatVaultKdfLabel(vaultConfig);

  const [pinDigits, setPinDigits] = useState<string[]>(Array(7).fill(''));
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isWiped, setIsWiped] = useState(false);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const isUnlockingRef = useRef(false);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setPinDigits(Array(7).fill(''));
      setPassword('');
      setErrorMessage(null);
      setIsWiped(false);
      setIsUnlocking(false);
      isUnlockingRef.current = false;
      setTimeout(() => {
        if (isPasswordMode) {
          passwordInputRef.current?.focus();
        } else {
          inputRefs.current[0]?.focus();
        }
      }, 50);
    }
  }, [isOpen, isPasswordMode]);

  if (!isOpen) return null;

  const handleAttemptUnlock = async (secret: string) => {
    if (isUnlockingRef.current) return;
    if (isPasswordMode) {
      if (!isValidVaultPassword(secret)) {
        setErrorMessage('Vault password must be at least 12 characters and not purely numeric.');
        return;
      }
    } else if (!isValidPin(secret)) {
      setErrorMessage('PIN must be exactly 7 numeric digits.');
      return;
    }

    isUnlockingRef.current = true;
    setIsUnlocking(true);
    setErrorMessage(null);
    // Yield one macrotask so the loading spinner paints before Argon2id runs.
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      const res = await onUnlock(secret);
      if (res.success) {
        onClose();
      } else {
        if (res.wiped) {
          setIsWiped(true);
        }
        setErrorMessage(
          res.error || (isPasswordMode ? 'Incorrect Vault password.' : 'Incorrect 7-digit PIN.'),
        );
        if (isPasswordMode) {
          setPassword('');
          setTimeout(() => passwordInputRef.current?.focus(), 60);
        } else {
          setPinDigits(Array(7).fill(''));
          setTimeout(() => inputRefs.current[0]?.focus(), 100);
        }
      }
    } finally {
      isUnlockingRef.current = false;
      setIsUnlocking(false);
    }
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void handleAttemptUnlock(password);
  };

  const handleDigitChange = (index: number, val: string) => {
    if (isUnlockingRef.current) return;
    const numeric = val.replace(/\D/g, '');
    if (!numeric) {
      const copy = [...pinDigits];
      copy[index] = '';
      setPinDigits(copy);
      return;
    }

    if (numeric.length >= 7) {
      const fullPin = numeric.slice(0, 7).split('');
      setPinDigits(fullPin);
      inputRefs.current[6]?.focus();
      void handleAttemptUnlock(fullPin.join(''));
      return;
    }

    const copy = [...pinDigits];
    copy[index] = numeric[numeric.length - 1]!;
    setPinDigits(copy);

    if (index < 6) {
      inputRefs.current[index + 1]?.focus();
    }

    const full = copy.join('');
    if (full.length === 7) {
      void handleAttemptUnlock(full);
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !pinDigits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handleNumpadClick = (num: number) => {
    if (isUnlockingRef.current) return;
    const emptyIndex = pinDigits.findIndex((d) => d === '');
    if (emptyIndex !== -1) {
      handleDigitChange(emptyIndex, num.toString());
    }
  };

  const remaining = wipeAfterAttempts > 0 ? Math.max(0, wipeAfterAttempts - failedAttempts) : null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(5, 9, 18, 0.85)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 60,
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
          maxWidth: '400px',
          maxHeight: 'calc(100vh - 48px)',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden',
          textAlign: 'center',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Lock size={15} style={{ color: isPasswordMode ? 'var(--green)' : 'var(--amber)' }} />
            <span style={{ fontSize: '14px', fontWeight: 600 }}>Private Vault</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close vault unlock dialog"
            style={{ color: 'var(--text-muted)', padding: '4px' }}
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: '22px 18px', overflowY: 'auto', flex: 1 }}>
          {isWiped ? (
            <div style={{ padding: '16px 0' }}>
              <div
                style={{
                  width: '48px',
                  height: '48px',
                  borderRadius: '50%',
                  background: 'var(--rose-dim)',
                  color: 'var(--rose)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 14px',
                }}
              >
                <ShieldAlert size={24} />
              </div>
              <h3 style={{ fontSize: '16px', fontWeight: 700, color: 'var(--rose)', marginBottom: '6px' }}>
                Vault Purged &amp; Sanitized
              </h3>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.45, marginBottom: '18px' }}>
                Maximum failed attempts reached. Local vault items and keys have been cleared on this device.
              </p>
              <button
                type="button"
                onClick={onClose}
                style={{
                  padding: '8px 20px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                  fontSize: '12.5px',
                  fontWeight: 500,
                }}
              >
                Close
              </button>
            </div>
          ) : (
            <>
              <div
                style={{
                  width: '42px',
                  height: '42px',
                  borderRadius: '50%',
                  background: isPasswordMode ? 'var(--green-dim)' : 'var(--amber-dim)',
                  color: isPasswordMode ? 'var(--green)' : 'var(--amber)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 10px',
                }}
              >
                {isPasswordMode ? <ShieldCheck size={20} /> : <KeyRound size={20} />}
              </div>

              <h3 style={{ fontSize: '15px', fontWeight: 600, marginBottom: '4px' }}>
                {isPasswordMode ? 'Enter Vault Password' : 'Enter 7-Digit PIN'}
              </h3>
              <p style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginBottom: '18px' }}>
                End-to-end encrypted with {kdfLabel}
              </p>

              {remaining !== null && remaining <= 3 && (
                <div
                  role="status"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    padding: '7px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--rose-dim)',
                    color: 'var(--rose)',
                    fontSize: '11px',
                    fontWeight: 500,
                    marginBottom: '14px',
                  }}
                >
                  <AlertTriangle size={13} />
                  <span>Warning: {remaining} attempt(s) left before local vault purge!</span>
                </div>
              )}

              {isPasswordMode ? (
                <form
                  onSubmit={handlePasswordSubmit}
                  style={{ display: 'flex', flexDirection: 'column', gap: '12px', textAlign: 'left' }}
                >
                  <VaultPasswordInput
                    inputRef={passwordInputRef}
                    value={password}
                    onChange={setPassword}
                    disabled={isUnlocking}
                    required
                    autoComplete="current-password"
                    ariaLabel="Vault password"
                    placeholder="Enter your Vault password or passphrase"
                  />

                  {errorMessage && (
                    <p role="alert" style={{ fontSize: '11.5px', color: 'var(--rose)', fontWeight: 500, margin: 0, textAlign: 'center' }}>
                      {errorMessage}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={isUnlocking || password.trim().length < 12}
                    style={{
                      width: '100%',
                      padding: '9px 14px',
                      borderRadius: 'var(--radius-sm)',
                      background:
                        isUnlocking || password.trim().length < 12
                          ? 'var(--surface)'
                          : 'var(--green)',
                      color:
                        isUnlocking || password.trim().length < 12
                          ? 'var(--text-muted)'
                          : '#030712',
                      border: '1px solid transparent',
                      fontSize: '12.5px',
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                      cursor: isUnlocking || password.trim().length < 12 ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {isUnlocking ? (
                      <>
                        <Loader2 size={14} className="animate-spin" />
                        <span>Unlocking...</span>
                      </>
                    ) : (
                      <>
                        <Lock size={14} />
                        <span>Unlock Vault</span>
                      </>
                    )}
                  </button>
                </form>
              ) : (
                <>
                  {/* 7-Digit Inputs */}
                  <div style={{ display: 'flex', justifyContent: 'center', gap: '6px', marginBottom: '18px' }}>
                    {pinDigits.map((digit, idx) => (
                      <input
                        key={idx}
                        ref={(el) => {
                          inputRefs.current[idx] = el;
                        }}
                        type="password"
                        inputMode="numeric"
                        maxLength={1}
                        disabled={isUnlocking}
                        aria-label={`PIN digit ${idx + 1}`}
                        value={digit}
                        onChange={(e) => handleDigitChange(idx, e.target.value)}
                        onKeyDown={(e) => handleKeyDown(idx, e)}
                        style={{
                          width: '36px',
                          height: '44px',
                          textAlign: 'center',
                          fontSize: '18px',
                          fontWeight: 700,
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--surface)',
                          border: digit ? '1.5px solid var(--amber)' : '1px solid var(--border)',
                          color: 'var(--text-primary)',
                          outline: 'none',
                        }}
                      />
                    ))}
                  </div>

                  {isUnlocking && (
                    <div
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        fontSize: '11.5px',
                        color: 'var(--amber)',
                        marginBottom: '12px',
                      }}
                    >
                      <Loader2 size={13} className="animate-spin" />
                      <span>Verifying PIN...</span>
                    </div>
                  )}

                  {errorMessage && (
                    <p role="alert" style={{ fontSize: '11.5px', color: 'var(--rose)', marginBottom: '14px', fontWeight: 500 }}>
                      {errorMessage}
                    </p>
                  )}

                  {/* Numpad */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, 1fr)',
                      gap: '6px',
                      maxWidth: '220px',
                      margin: '0 auto',
                    }}
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
                      <button
                        key={num}
                        type="button"
                        disabled={isUnlocking}
                        onClick={() => handleNumpadClick(num)}
                        style={{
                          padding: '10px 0',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--surface)',
                          border: '1px solid var(--border)',
                          fontSize: '15px',
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                        }}
                      >
                        {num}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={isUnlocking}
                      onClick={() => setPinDigits(Array(7).fill(''))}
                      style={{
                        padding: '10px 0',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        fontSize: '10.5px',
                        fontWeight: 600,
                        color: 'var(--text-muted)',
                      }}
                    >
                      CLR
                    </button>
                    <button
                      type="button"
                      disabled={isUnlocking}
                      onClick={() => handleNumpadClick(0)}
                      style={{
                        padding: '10px 0',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        fontSize: '15px',
                        fontWeight: 600,
                        color: 'var(--text-primary)',
                      }}
                    >
                      0
                    </button>
                    <button
                      type="button"
                      disabled={isUnlocking}
                      aria-label="Delete last digit"
                      onClick={() => {
                        const lastIdx = pinDigits.findLastIndex((d) => d !== '');
                        if (lastIdx !== -1) {
                          const copy = [...pinDigits];
                          copy[lastIdx] = '';
                          setPinDigits(copy);
                          inputRefs.current[lastIdx]?.focus();
                        }
                      }}
                      style={{
                        padding: '10px 0',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        fontSize: '11px',
                        fontWeight: 600,
                        color: 'var(--text-muted)',
                      }}
                    >
                      ⌫
                    </button>
                  </div>

                  <p
                    style={{
                      fontSize: '10.5px',
                      color: 'var(--text-muted)',
                      lineHeight: 1.4,
                      marginTop: '14px',
                      marginBottom: 0,
                    }}
                  >
                    7-digit PIN offers convenience only, not offline brute-force protection. You can
                    switch to a strong password in Vault Settings.
                  </p>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
