import React, { useState } from 'react';
import { AlertTriangle, Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react';
import type { VaultUnlockMode } from '@tessera/schemas';
import { evaluateVaultPasswordStrength } from '@tessera/core';

const STRENGTH_COLORS: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'var(--border)',
  1: 'var(--rose)',
  2: 'var(--amber)',
  3: 'var(--accent)',
  4: 'var(--green)',
};

export interface VaultModeSelectorProps {
  value: VaultUnlockMode;
  onChange: (mode: VaultUnlockMode) => void;
  disabled?: boolean;
  label?: string;
}

export const VaultModeSelector: React.FC<VaultModeSelectorProps> = ({
  value,
  onChange,
  disabled = false,
  label = 'Unlock Method',
}) => {
  return (
    <div>
      <span
        style={{
          display: 'block',
          fontSize: '11px',
          fontWeight: 600,
          color: 'var(--text-secondary)',
          marginBottom: '6px',
        }}
      >
        {label}
      </span>
      <div
        role="radiogroup"
        aria-label={label}
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '8px',
        }}
      >
        <button
          type="button"
          role="radio"
          aria-checked={value === 'password'}
          disabled={disabled}
          onClick={() => onChange('password')}
          style={{
            textAlign: 'left',
            padding: '10px 11px',
            borderRadius: 'var(--radius-sm)',
            background:
              value === 'password' ? 'rgba(16, 185, 129, 0.08)' : 'var(--surface)',
            border:
              value === 'password'
                ? '1.5px solid var(--green)'
                : '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            cursor: disabled ? 'not-allowed' : 'pointer',
            transition: 'border-color 140ms ease, background 140ms ease',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
              <ShieldCheck size={13} style={{ color: value === 'password' ? 'var(--green)' : 'var(--text-muted)' }} />
              Strong Password
            </span>
          </div>
          <span style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--green)', letterSpacing: '0.03em' }}>
            RECOMMENDED
          </span>
          <span style={{ fontSize: '10.5px', color: 'var(--text-muted)', lineHeight: 1.35 }}>
            Protects against offline brute-force attacks.
          </span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={value === 'pin'}
          disabled={disabled}
          onClick={() => onChange('pin')}
          style={{
            textAlign: 'left',
            padding: '10px 11px',
            borderRadius: 'var(--radius-sm)',
            background:
              value === 'pin' ? 'var(--amber-dim)' : 'var(--surface)',
            border:
              value === 'pin'
                ? '1.5px solid var(--amber)'
                : '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            cursor: disabled ? 'not-allowed' : 'pointer',
            transition: 'border-color 140ms ease, background 140ms ease',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
              <KeyRound size={13} style={{ color: value === 'pin' ? 'var(--amber)' : 'var(--text-muted)' }} />
              7-Digit PIN
            </span>
          </div>
          <span style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text-muted)', letterSpacing: '0.03em' }}>
            CONVENIENCE ONLY
          </span>
          <span style={{ fontSize: '10.5px', color: 'var(--text-muted)', lineHeight: 1.35 }}>
            Faster to type, weaker offline protection.
          </span>
        </button>
      </div>
    </div>
  );
};

export const VaultPinWarning: React.FC<{ compact?: boolean }> = ({ compact = false }) => (
  <div
    role="note"
    style={{
      display: 'flex',
      alignItems: 'flex-start',
      gap: '8px',
      padding: compact ? '8px 10px' : '10px 12px',
      borderRadius: 'var(--radius-sm)',
      background: 'rgba(245, 158, 11, 0.1)',
      border: '1px solid rgba(245, 158, 11, 0.35)',
      color: 'var(--text-secondary)',
      fontSize: compact ? '10.5px' : '11.5px',
      lineHeight: 1.45,
      textAlign: 'left',
    }}
  >
    <AlertTriangle
      size={compact ? 13 : 15}
      style={{ color: 'var(--amber)', flexShrink: 0, marginTop: '1px' }}
    />
    <div>
      <strong style={{ color: 'var(--amber)', fontWeight: 600 }}>
        {compact ? 'Limited brute-force protection: ' : 'Limited brute-force protection'}
      </strong>
      {!compact && <br />}
      <span>
        A 7-digit PIN has only 10 million combinations and cannot protect against offline
        brute-force attacks if someone gains access to your device, backup, or account key. For
        stronger security, choose a password or passphrase with a mix of uppercase/lowercase
        letters, numbers, and symbols (12+ characters).
      </span>
    </div>
  </div>
);

export interface VaultPasswordInputProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  autoFocus?: boolean;
  autoComplete?: string;
  ariaLabel?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

export const VaultPasswordInput: React.FC<VaultPasswordInputProps> = ({
  id,
  value,
  onChange,
  placeholder = 'Enter 12+ character password or passphrase',
  disabled = false,
  required = false,
  autoFocus = false,
  autoComplete = 'new-password',
  ariaLabel,
  inputRef,
}) => {
  const [visible, setVisible] = useState(false);

  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <input
        ref={inputRef}
        id={id}
        type={visible ? 'text' : 'password'}
        required={required}
        disabled={disabled}
        autoFocus={autoFocus}
        autoComplete={autoComplete}
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        style={{
          width: '100%',
          padding: '8px 34px 8px 10px',
          borderRadius: 'var(--radius-sm)',
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          color: 'var(--text-primary)',
          fontSize: '12.5px',
          outline: 'none',
        }}
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        disabled={disabled}
        aria-label={visible ? 'Hide password' : 'Show password'}
        style={{
          position: 'absolute',
          right: '6px',
          padding: '4px',
          color: 'var(--text-muted)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: disabled ? 'not-allowed' : 'pointer',
        }}
      >
        {visible ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
    </div>
  );
};

export interface VaultPasswordStrengthMeterProps {
  password: string;
}

export const VaultPasswordStrengthMeter: React.FC<VaultPasswordStrengthMeterProps> = ({
  password,
}) => {
  const strength = evaluateVaultPasswordStrength(password);
  const activeColor = STRENGTH_COLORS[strength.score];
  const hasInput = password.trim().length > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '4px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <div
          aria-hidden="true"
          style={{
            flex: 1,
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: '4px',
          }}
        >
          {[1, 2, 3, 4].map((segment) => (
            <div
              key={segment}
              style={{
                height: '4px',
                borderRadius: '999px',
                background:
                  hasInput && strength.score >= segment ? activeColor : 'var(--border)',
                transition: 'background 150ms ease',
              }}
            />
          ))}
        </div>
        <span
          style={{
            fontSize: '10.5px',
            fontWeight: 600,
            color: hasInput ? activeColor : 'var(--text-muted)',
            minWidth: '66px',
            textAlign: 'right',
          }}
        >
          {hasInput ? strength.label : 'Min 12 chars'}
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 10px', fontSize: '10.5px' }}>
        <span style={{ color: strength.checks.minLength ? 'var(--green)' : 'var(--text-muted)' }}>
          {strength.checks.minLength ? '✓' : '○'} 12+ chars
        </span>
        <span style={{ color: strength.checks.notNumericOnly ? 'var(--green)' : 'var(--text-muted)' }}>
          {strength.checks.notNumericOnly ? '✓' : '○'} Not numbers only
        </span>
        <span style={{ color: strength.checks.mixedCase ? 'var(--green)' : 'var(--text-muted)' }}>
          {strength.checks.mixedCase ? '✓' : '○'} Upper &amp; lower
        </span>
        <span style={{ color: strength.checks.hasNumberOrSymbol ? 'var(--green)' : 'var(--text-muted)' }}>
          {strength.checks.hasNumberOrSymbol ? '✓' : '○'} Number / symbol
        </span>
      </div>

      <p style={{ fontSize: '10.5px', color: 'var(--text-muted)', lineHeight: 1.35, margin: 0 }}>
        Tip: use a password manager or 4+ random words — length beats forced symbols.
      </p>
    </div>
  );
};
