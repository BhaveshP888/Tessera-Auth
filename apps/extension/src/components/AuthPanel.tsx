import React, { useEffect, useId, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  RotateCcw,
  Shield,
  Smartphone,
} from 'lucide-react';

import { DEFAULT_SERVER_URL } from '../shared/storage-adapter.js';
import { validateServerUrl } from '../shared/url-match.js';
import { useExtensionStore } from '../shared/useExtensionStore.js';

export interface AuthPanelProps {
  defaultMode?: 'login' | 'register';
  onAuthenticated?: () => void;
}

interface PasswordStrength {
  label: string;
  color: string;
  score: number;
}

function calculatePasswordStrength(pwd: string): PasswordStrength {
  if (!pwd) {
    return { label: 'Empty', color: 'var(--text-muted)', score: 0 };
  }
  let score = 0;
  if (pwd.length >= 8) score += 1;
  if (pwd.length >= 12) score += 1;
  if (/[A-Z]/.test(pwd) && /[a-z]/.test(pwd)) score += 1;
  if (/[0-9]/.test(pwd)) score += 1;
  if (/[^A-Za-z0-9]/.test(pwd)) score += 1;

  if (score <= 2) return { label: 'Weak', color: '#ef4444', score: 25 };
  if (score <= 3) return { label: 'Fair', color: '#f59e0b', score: 50 };
  if (score <= 4) return { label: 'Good', color: '#3b82f6', score: 75 };
  return { label: 'Strong', color: '#10b981', score: 100 };
}

export const AuthPanel: React.FC<AuthPanelProps> = ({
  defaultMode = 'login',
  onAuthenticated,
}) => {
  const login = useExtensionStore((s) => s.login);
  const sendRegistrationOtp = useExtensionStore((s) => s.sendRegistrationOtp);
  const register = useExtensionStore((s) => s.register);
  const verify2FA = useExtensionStore((s) => s.verify2FA);
  const resetTwoFactorChallenge = useExtensionStore((s) => s.resetTwoFactorChallenge);
  const requires2FA = useExtensionStore((s) => s.requires2FA);
  const isLoading = useExtensionStore((s) => s.isLoading);
  const error = useExtensionStore((s) => s.error);
  const clearError = useExtensionStore((s) => s.clearError);
  const serverUrl = useExtensionStore((s) => s.serverUrl);
  const setServerUrl = useExtensionStore((s) => s.setServerUrl);

  const [mode, setMode] = useState<'login' | 'register'>(defaultMode);
  const [registerStep, setRegisterStep] = useState<'form' | 'otp'>('form');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [emailOtp, setEmailOtp] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [localValidation, setLocalValidation] = useState<string | null>(null);

  const [isServerOpen, setIsServerOpen] = useState(false);
  const [draftServerUrl, setDraftServerUrl] = useState(serverUrl);
  const [serverError, setServerError] = useState<string | null>(null);
  const [serverSavedMsg, setServerSavedMsg] = useState<string | null>(null);
  const [isSavingServer, setIsSavingServer] = useState(false);

  const emailId = useId();
  const passwordId = useId();
  const confirmPasswordId = useId();
  const deviceNameId = useId();
  const otpId = useId();
  const totpId = useId();
  const serverUrlId = useId();

  useEffect(() => {
    setDraftServerUrl(serverUrl);
  }, [serverUrl]);

  useEffect(() => {
    if (resendCooldown <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  const strength = calculatePasswordStrength(password);

  const wipeLocalSecrets = () => {
    setPassword('');
    setConfirmPassword('');
    setEmailOtp('');
    setTwoFactorCode('');
  };

  const handleSaveServerUrl = async () => {
    setServerError(null);
    setServerSavedMsg(null);
    const normalized = validateServerUrl(draftServerUrl);
    if (!normalized) {
      setServerError('Invalid server URL. Only http:// and https:// URLs are supported.');
      return;
    }
    setIsSavingServer(true);
    try {
      const res = await setServerUrl(normalized);
      if (res.success) {
        setServerSavedMsg('Server URL updated.');
        setIsServerOpen(false);
      } else {
        setServerError(res.error ?? 'Failed to update server URL.');
      }
    } finally {
      setIsSavingServer(false);
    }
  };

  const handleSendOtp = async () => {
    clearError();
    setLocalValidation(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setLocalValidation('Please enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setLocalValidation('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setLocalValidation('Passwords do not match.');
      return;
    }

    const res = await sendRegistrationOtp(trimmedEmail);
    if (res.success) {
      setRegisterStep('otp');
      setResendCooldown(60);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearError();
    setLocalValidation(null);

    if (requires2FA) {
      const cleanedCode = twoFactorCode.trim();
      if (!cleanedCode) {
        setLocalValidation('Please enter your 6-digit 2FA code or recovery code.');
        return;
      }
      const res = await verify2FA(cleanedCode);
      if (res.success) {
        wipeLocalSecrets();
        onAuthenticated?.();
      }
      return;
    }

    if (mode === 'register') {
      if (registerStep === 'form') {
        await handleSendOtp();
        return;
      }
      const trimmedOtp = emailOtp.trim();
      if (trimmedOtp.length !== 6) {
        setLocalValidation('Please enter the 6-digit verification code sent to your email.');
        return;
      }
      const res = await register(
        email.trim(),
        password,
        trimmedOtp,
        deviceName.trim() || undefined,
      );
      if (res.success) {
        wipeLocalSecrets();
        onAuthenticated?.();
      }
      return;
    }

    const trimmedIdentifier = email.trim();
    if (!trimmedIdentifier) {
      setLocalValidation('Please enter your email or username.');
      return;
    }
    if (password.length < 8) {
      setLocalValidation('Password must be at least 8 characters long.');
      return;
    }

    const res = await login(trimmedIdentifier, password, deviceName.trim() || undefined);
    if (res.success && !res.requires2FA) {
      wipeLocalSecrets();
      onAuthenticated?.();
    }
  };

  const switchMode = (nextMode: 'login' | 'register') => {
    setMode(nextMode);
    setRegisterStep('form');
    clearError();
    setLocalValidation(null);
  };

  const activeError = localValidation ?? error;

  const headingTitle = requires2FA
    ? 'Two-Factor Authentication'
    : mode === 'login'
      ? 'Sign In to Tessera'
      : registerStep === 'otp'
        ? 'Verify Your Email'
        : 'Create Account';

  return (
    <div
      className="animate-fade"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '14px',
        width: '100%',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <div
            style={{
              width: '26px',
              height: '26px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--accent)',
              flexShrink: 0,
            }}
          >
            <Shield size={14} />
          </div>
          <h2
            style={{
              fontSize: '14px',
              fontWeight: 600,
              color: 'var(--text-primary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {headingTitle}
          </h2>
        </div>

        <button
          type="button"
          onClick={() => {
            setIsServerOpen((prev) => !prev);
            setServerError(null);
            setServerSavedMsg(null);
          }}
          aria-expanded={isServerOpen}
          className="tessera-btn tessera-btn-ghost"
          style={{ padding: '4px 8px', fontSize: '11px', color: 'var(--text-secondary)' }}
        >
          <Globe size={12} />
          <span>Server</span>
          {isServerOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
      </div>

      {/* Collapsible Server URL Selector */}
      {isServerOpen && (
        <div
          className="tessera-card animate-fade"
          style={{
            padding: '10px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            background: 'var(--surface-elevated)',
          }}
        >
          <label htmlFor={serverUrlId} className="tessera-label" style={{ marginBottom: 0 }}>
            Tessera Sync Server URL
          </label>
          <input
            id={serverUrlId}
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
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
            <button
              type="button"
              onClick={() => {
                setDraftServerUrl(DEFAULT_SERVER_URL);
                setServerError(null);
              }}
              className="tessera-btn tessera-btn-ghost"
              style={{ padding: '5px 8px', fontSize: '11px' }}
            >
              Reset Default
            </button>
            <button
              type="button"
              disabled={isSavingServer}
              onClick={handleSaveServerUrl}
              className="tessera-btn tessera-btn-secondary"
              style={{ padding: '5px 10px', fontSize: '11.5px' }}
            >
              {isSavingServer ? 'Saving...' : 'Save Server'}
            </button>
          </div>
        </div>
      )}

      {serverSavedMsg && !isServerOpen && (
        <div className="tessera-alert tessera-alert-success" style={{ padding: '6px 10px', fontSize: '11.5px' }}>
          <CheckCircle2 size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
          <span>{serverSavedMsg}</span>
        </div>
      )}

      {/* Mode Tabs */}
      {!requires2FA && registerStep !== 'otp' && (
        <div
          role="tablist"
          aria-label="Authentication mode"
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '4px',
            padding: '3px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--surface)',
            border: '1px solid var(--border)',
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => switchMode('login')}
            style={{
              padding: '7px 10px',
              borderRadius: '4px',
              fontSize: '12px',
              fontWeight: mode === 'login' ? 600 : 500,
              color: mode === 'login' ? 'var(--accent-contrast)' : 'var(--text-secondary)',
              background: mode === 'login' ? 'var(--accent)' : 'transparent',
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            onClick={() => switchMode('register')}
            style={{
              padding: '7px 10px',
              borderRadius: '4px',
              fontSize: '12px',
              fontWeight: mode === 'register' ? 600 : 500,
              color: mode === 'register' ? 'var(--accent-contrast)' : 'var(--text-secondary)',
              background: mode === 'register' ? 'var(--accent)' : 'transparent',
            }}
          >
            Create Account
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '11px' }}>
        {activeError && (
          <div role="alert" className="tessera-alert tessera-alert-danger">
            <AlertCircle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
            <span>{activeError}</span>
          </div>
        )}

        {requires2FA ? (
          <>
            <div
              className="tessera-card"
              style={{
                padding: '10px 12px',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                background: 'var(--surface-elevated)',
              }}
            >
              <div
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--amber-dim)',
                  color: 'var(--amber)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <KeyRound size={16} />
              </div>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                Enter the 6-digit code from your authenticator app or a recovery backup code.
              </p>
            </div>

            <div>
              <label htmlFor={totpId} className="tessera-label">
                Authentication / Recovery Code
              </label>
              <input
                id={totpId}
                type="text"
                autoFocus
                autoComplete="one-time-code"
                value={twoFactorCode}
                onChange={(e) => setTwoFactorCode(e.target.value.replace(/[^a-zA-Z0-9-]/g, ''))}
                placeholder="123456"
                maxLength={16}
                className="tessera-input"
                style={{
                  fontSize: '17px',
                  letterSpacing: '4px',
                  textAlign: 'center',
                  fontFamily: 'var(--font-mono)',
                }}
              />
            </div>

            <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
              <button
                type="button"
                disabled={isLoading}
                onClick={() => {
                  setTwoFactorCode('');
                  setLocalValidation(null);
                  resetTwoFactorChallenge();
                }}
                className="tessera-btn tessera-btn-secondary"
                style={{ flex: 1 }}
              >
                Back
              </button>
              <button
                type="submit"
                disabled={isLoading}
                className="tessera-btn tessera-btn-primary"
                style={{ flex: 2 }}
              >
                {isLoading && <RefreshCw size={13} className="animate-spin" />}
                <span>{isLoading ? 'Verifying...' : 'Verify & Unlock'}</span>
              </button>
            </div>
          </>
        ) : mode === 'register' && registerStep === 'otp' ? (
          <>
            <div
              className="tessera-card"
              style={{
                padding: '10px 12px',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                background: 'var(--surface-elevated)',
              }}
            >
              <div
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--accent-dim)',
                  color: 'var(--accent)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Mail size={16} />
              </div>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                Enter the 6-digit code sent to <strong style={{ color: 'var(--text-primary)' }}>{email}</strong>.
              </p>
            </div>

            <div>
              <label htmlFor={otpId} className="tessera-label">
                6-Digit Verification Code
              </label>
              <input
                id={otpId}
                type="text"
                inputMode="numeric"
                autoFocus
                autoComplete="one-time-code"
                value={emailOtp}
                onChange={(e) => setEmailOtp(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="000000"
                maxLength={6}
                className="tessera-input"
                style={{
                  fontSize: '18px',
                  letterSpacing: '6px',
                  textAlign: 'center',
                  fontFamily: 'var(--font-mono)',
                }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <button
                type="button"
                disabled={isLoading}
                onClick={() => {
                  setRegisterStep('form');
                  setEmailOtp('');
                  setLocalValidation(null);
                  clearError();
                }}
                className="tessera-btn tessera-btn-ghost"
                style={{ padding: '4px 6px', fontSize: '11.5px', textDecoration: 'underline' }}
              >
                Change Email
              </button>

              <button
                type="button"
                disabled={resendCooldown > 0 || isLoading}
                onClick={handleSendOtp}
                className="tessera-btn tessera-btn-ghost"
                style={{
                  padding: '4px 6px',
                  fontSize: '11.5px',
                  color: resendCooldown > 0 ? 'var(--text-muted)' : 'var(--accent)',
                }}
              >
                <RotateCcw size={12} />
                <span>{resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}</span>
              </button>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="tessera-btn tessera-btn-primary"
              style={{ width: '100%', padding: '9px 14px' }}
            >
              {isLoading ? <RefreshCw size={13} className="animate-spin" /> : <ArrowRight size={13} />}
              <span>{isLoading ? 'Creating Account...' : 'Verify & Create Account'}</span>
            </button>
          </>
        ) : (
          <>
            <div>
              <label htmlFor={emailId} className="tessera-label">
                {mode === 'login' ? 'Email or Username' : 'Email Address'}
              </label>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <Mail
                  size={13}
                  style={{
                    position: 'absolute',
                    left: '10px',
                    color: 'var(--text-muted)',
                    pointerEvents: 'none',
                  }}
                />
                <input
                  id={emailId}
                  type={mode === 'login' ? 'text' : 'email'}
                  required
                  autoComplete={mode === 'login' ? 'username' : 'email'}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={mode === 'login' ? 'you@domain.com or username' : 'you@domain.com'}
                  className="tessera-input"
                  style={{ paddingLeft: '30px' }}
                />
              </div>
            </div>

            <div>
              <label htmlFor={passwordId} className="tessera-label">
                Password
              </label>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <Lock
                  size={13}
                  style={{
                    position: 'absolute',
                    left: '10px',
                    color: 'var(--text-muted)',
                    pointerEvents: 'none',
                  }}
                />
                <input
                  id={passwordId}
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="tessera-input"
                  style={{ paddingLeft: '30px', paddingRight: '34px' }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="tessera-btn-icon"
                  style={{ position: 'absolute', right: '4px' }}
                >
                  {showPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>

              {mode === 'register' && password && (
                <div style={{ marginTop: '6px' }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '10.5px',
                      marginBottom: '3px',
                    }}
                  >
                    <span style={{ color: 'var(--text-muted)' }}>Strength</span>
                    <span style={{ color: strength.color, fontWeight: 600 }}>{strength.label}</span>
                  </div>
                  <div
                    style={{
                      height: '3px',
                      background: 'var(--surface-active)',
                      borderRadius: '2px',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        height: '100%',
                        width: `${strength.score}%`,
                        background: strength.color,
                        transition: 'all 0.2s ease',
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            {mode === 'register' && (
              <div>
                <label htmlFor={confirmPasswordId} className="tessera-label">
                  Confirm Password
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Lock
                    size={13}
                    style={{
                      position: 'absolute',
                      left: '10px',
                      color: 'var(--text-muted)',
                      pointerEvents: 'none',
                    }}
                  />
                  <input
                    id={confirmPasswordId}
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="tessera-input"
                    style={{ paddingLeft: '30px' }}
                  />
                </div>
              </div>
            )}

            <div>
              <label htmlFor={deviceNameId} className="tessera-label">
                Device Name (Optional)
              </label>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <Smartphone
                  size={13}
                  style={{
                    position: 'absolute',
                    left: '10px',
                    color: 'var(--text-muted)',
                    pointerEvents: 'none',
                  }}
                />
                <input
                  id={deviceNameId}
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="e.g. Work Chrome"
                  className="tessera-input"
                  style={{ paddingLeft: '30px' }}
                />
              </div>
            </div>

            <div
              className="tessera-card"
              style={{
                padding: '9px 10px',
                display: 'flex',
                alignItems: 'flex-start',
                gap: '8px',
                fontSize: '11px',
                color: 'var(--text-muted)',
                lineHeight: 1.4,
                background: 'var(--bg-secondary)',
              }}
            >
              <CheckCircle2 size={13} style={{ color: 'var(--green)', flexShrink: 0, marginTop: '2px' }} />
              <span>
                Zero-knowledge E2E encryption: keys are derived locally and never sent to the server.
              </span>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="tessera-btn tessera-btn-primary"
              style={{ width: '100%', padding: '9px 14px' }}
            >
              {isLoading ? <RefreshCw size={13} className="animate-spin" /> : <ArrowRight size={13} />}
              <span>
                {isLoading
                  ? 'Connecting...'
                  : mode === 'login'
                    ? 'Sign In & Decrypt'
                    : 'Continue & Verify Email'}
              </span>
            </button>
          </>
        )}
      </form>
    </div>
  );
};
