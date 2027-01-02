import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  User as UserIcon,
  Shield,
  Laptop,
  AlertTriangle,
  Key,
  Lock,
  Mail,
  Eye,
  EyeOff,
  CheckCircle2,
  Copy,
  Check,
  Download,
  LogOut,
  ShieldCheck,
  Trash2,
  AtSign,
  Upload,
} from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore.js';
import { useLibraryStore } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { isSafeAvatarDataUrl, processAvatarImageFile } from '../utils/avatar-image.js';

type AccountTab = 'profile' | 'security' | 'devices' | 'danger';

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  color: 'var(--text-primary)',
  fontSize: '12.5px',
  outline: 'none',
};

const cardStyle: React.CSSProperties = {
  padding: '14px',
  borderRadius: 'var(--radius-md)',
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
};

const primaryBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '7px 14px',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--accent)',
  color: 'var(--accent-contrast)',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer',
};

const secondaryBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '6px 11px',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--surface-hover)',
  border: '1px solid var(--border)',
  color: 'var(--text-primary)',
  fontSize: '12px',
  fontWeight: 500,
  cursor: 'pointer',
};

interface PasswordInputProps {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  id?: string;
}

const PasswordInput: React.FC<PasswordInputProps> = ({ value, onChange, placeholder, id }) => {
  const [visible, setVisible] = useState(false);
  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        style={{ ...inputStyle, paddingRight: '58px' }}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        style={{
          position: 'absolute',
          right: '6px',
          display: 'inline-flex',
          alignItems: 'center',
          gap: '3px',
          padding: '3px 6px',
          fontSize: '11px',
          color: 'var(--text-muted)',
        }}
      >
        {visible ? <EyeOff size={12} /> : <Eye size={12} />}
        <span>{visible ? 'Hide' : 'Show'}</span>
      </button>
    </div>
  );
};

export const ManageAccountModal: React.FC = () => {
  const isOpen = useUIStore((s) => s.activeModal === 'manage-account');
  const closeModal = useUIStore((s) => s.closeModal);
  const openModal = useUIStore((s) => s.openModal);

  const deviceId = useLibraryStore((s) => s.deviceId);
  const bookmarks = useLibraryStore((s) => s.bookmarks);
  const bookmarksCount = useMemo(
    () => bookmarks.reduce((count, b) => count + (b.deletedAt ? 0 : 1), 0),
    [bookmarks],
  );
  const collectionsCount = useLibraryStore((s) => s.collections.length);

  const user = useAuthStore((s) => s.user);
  const setUsername = useAuthStore((s) => s.setUsername);
  const sendEmailChangeOtp = useAuthStore((s) => s.sendEmailChangeOtp);
  const changeEmail = useAuthStore((s) => s.changeEmail);
  const changePassword = useAuthStore((s) => s.changePassword);
  const sendRecoveryEmailOtp = useAuthStore((s) => s.sendRecoveryEmailOtp);
  const verifyRecoveryEmail = useAuthStore((s) => s.verifyRecoveryEmail);
  const removeRecoveryEmail = useAuthStore((s) => s.removeRecoveryEmail);
  const generateAndSaveRecoveryKey = useAuthStore((s) => s.generateAndSaveRecoveryKey);
  const listDevices = useAuthStore((s) => s.listDevices);
  const logoutAllDevices = useAuthStore((s) => s.logoutAllDevices);
  const deleteAccount = useAuthStore((s) => s.deleteAccount);

  const [tab, setTab] = useState<AccountTab>('profile');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  // Username editor
  const [showUsernameForm, setShowUsernameForm] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [usernamePassword, setUsernamePassword] = useState('');

  // Email change dialog state
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [emailStep, setEmailStep] = useState<'form' | 'otp'>('form');
  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailOtp, setEmailOtp] = useState('');

  // Password change state
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // Recovery email state
  const [showRecoveryEmailForm, setShowRecoveryEmailForm] = useState(false);
  const [recoveryEmailStep, setRecoveryEmailStep] = useState<'form' | 'otp' | 'remove'>('form');
  const [recoveryEmailInput, setRecoveryEmailInput] = useState('');
  const [recoveryEmailOtp, setRecoveryEmailOtp] = useState('');
  const [recoveryEmailPassword, setRecoveryEmailPassword] = useState('');

  // Recovery key state
  const [showRecoveryKeyForm, setShowRecoveryKeyForm] = useState(false);
  const [recoveryKeyPassword, setRecoveryKeyPassword] = useState('');
  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [generatedKitText, setGeneratedKitText] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  // Devices state
  const [devices, setDevices] = useState<
    Array<{ id: string; name: string; last_seen_at: string; created_at: string }>
  >([]);
  const [isLoadingDevices, setIsLoadingDevices] = useState(false);

  // Delete account state
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteTotp, setDeleteTotp] = useState('');
  const [deleteConfirmText, setDeleteConfirmText] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setStatusMessage(null);
    setErrorMessage(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeModal]);

  useEffect(() => {
    if (!isOpen || tab !== 'devices') return;
    let mounted = true;
    setIsLoadingDevices(true);
    void listDevices()
      .then((res) => {
        if (mounted && res.success && res.devices) {
          setDevices(res.devices);
        }
      })
      .finally(() => {
        if (mounted) setIsLoadingDevices(false);
      });
    return () => {
      mounted = false;
    };
  }, [isOpen, tab, listDevices]);

  if (!isOpen || !user) return null;

  const clearFeedback = () => {
    setStatusMessage(null);
    setErrorMessage(null);
  };

  const handleSaveUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!usernamePassword) {
      setErrorMessage('Enter your current password to update your username.');
      return;
    }
    setIsBusy(true);
    try {
      const res = await setUsername(newUsername.trim() || null, usernamePassword);
      if (!res.success) {
        setErrorMessage(res.error || 'Could not update username.');
      } else {
        setStatusMessage(
          newUsername.trim() ? `Username set to @${newUsername.trim().toLowerCase()}.` : 'Username removed.',
        );
        setShowUsernameForm(false);
        setUsernamePassword('');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleSendEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!newEmail.trim() || !emailPassword) {
      setErrorMessage('Enter your new email and current password.');
      return;
    }
    setIsBusy(true);
    try {
      const res = await sendEmailChangeOtp(newEmail, emailPassword);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to send verification code.');
      } else {
        setEmailStep('otp');
        setStatusMessage(`Verification code sent to ${newEmail.trim().toLowerCase()}.`);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setIsBusy(true);
    try {
      const res = await changeEmail(newEmail, emailOtp, emailPassword);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to verify and change email.');
      } else {
        setStatusMessage(`Primary email updated to ${newEmail.trim().toLowerCase()}.`);
        setShowEmailForm(false);
        setEmailStep('form');
        setNewEmail('');
        setEmailPassword('');
        setEmailOtp('');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (newPassword.length < 8) {
      setErrorMessage('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMessage('New passwords do not match.');
      return;
    }
    setIsBusy(true);
    try {
      const res = await changePassword(oldPassword, newPassword);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to change password.');
      } else {
        closeModal();
        openModal('auth');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleSendRecoveryEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!recoveryEmailPassword) {
      setErrorMessage('Enter your current password to update your backup recovery email.');
      return;
    }
    setIsBusy(true);
    try {
      const res = await sendRecoveryEmailOtp(recoveryEmailInput, recoveryEmailPassword);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to send code.');
      } else {
        setRecoveryEmailStep('otp');
        setStatusMessage(`Verification code sent to ${recoveryEmailInput.trim().toLowerCase()}.`);
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleVerifyRecoveryEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!recoveryEmailPassword) {
      setErrorMessage('Enter your current password to verify your backup recovery email.');
      return;
    }
    setIsBusy(true);
    try {
      const res = await verifyRecoveryEmail(
        recoveryEmailInput,
        recoveryEmailOtp,
        recoveryEmailPassword,
      );
      if (!res.success) {
        setErrorMessage(res.error || 'Invalid code.');
      } else {
        setStatusMessage('Backup recovery email verified.');
        setShowRecoveryEmailForm(false);
        setRecoveryEmailStep('form');
        setRecoveryEmailInput('');
        setRecoveryEmailOtp('');
        setRecoveryEmailPassword('');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleRemoveRecoveryEmail = async () => {
    clearFeedback();
    if (!recoveryEmailPassword) {
      setShowRecoveryEmailForm(true);
      setRecoveryEmailStep('remove');
      setErrorMessage('Enter your current password to remove your backup recovery email.');
      return;
    }
    setIsBusy(true);
    try {
      const res = await removeRecoveryEmail(recoveryEmailPassword);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to remove backup email.');
      } else {
        setStatusMessage('Backup recovery email removed.');
        setShowRecoveryEmailForm(false);
        setRecoveryEmailStep('form');
        setRecoveryEmailPassword('');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleGenerateRecoveryKey = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!recoveryKeyPassword) {
      setErrorMessage('Enter your current password to generate a Recovery Key.');
      return;
    }
    setIsBusy(true);
    try {
      const res = await generateAndSaveRecoveryKey(recoveryKeyPassword);
      if (!res.success || !res.recoveryKey) {
        setErrorMessage(res.error || 'Failed to generate Recovery Key.');
      } else {
        setGeneratedKey(res.recoveryKey);
        setGeneratedKitText(res.emergencyKitText || null);
        setRecoveryKeyPassword('');
        setStatusMessage('New Account Recovery Key generated. Save it safely offline now.');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleDownloadKit = () => {
    if (!generatedKitText) return;
    const blob = new Blob([generatedKitText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tessera-emergency-kit-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
      setErrorMessage('Type DELETE to confirm permanent account deletion.');
      return;
    }
    setIsBusy(true);
    try {
      const res = await deleteAccount(deletePassword, user.totpEnabled ? deleteTotp : undefined);
      if (!res.success) {
        setErrorMessage(res.error || 'Failed to delete account.');
      } else {
        closeModal();
      }
    } finally {
      setIsBusy(false);
    }
  };

  const tabs: Array<{ id: AccountTab; label: string; icon: React.ReactNode }> = [
    { id: 'profile', label: 'Profile', icon: <UserIcon size={13} /> },
    { id: 'security', label: 'Security & Recovery', icon: <Shield size={13} /> },
    { id: 'devices', label: 'Devices', icon: <Laptop size={13} /> },
    { id: 'danger', label: 'Danger Zone', icon: <AlertTriangle size={13} /> },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Manage Account"
      onClick={closeModal}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'rgba(0, 0, 0, 0.72)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        className="animate-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '620px',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 'var(--radius-lg)',
          background: 'var(--bg-secondary)',
          border: '1px solid var(--border-hover)',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <div>
            <h2 style={{ fontSize: '15.5px', fontWeight: 700, color: 'var(--text-primary)' }}>
              Manage Account
            </h2>
            <p style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
              Identity, zero-knowledge encryption keys, recovery, and active devices
            </p>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="Close Manage Account"
            style={{ padding: '5px', color: 'var(--text-muted)' }}
          >
            <X size={17} />
          </button>
        </div>

        {/* Tabs */}
        <div
          style={{
            display: 'flex',
            gap: '4px',
            padding: '8px 20px',
            borderBottom: '1px solid var(--border)',
            overflowX: 'auto',
          }}
        >
          {tabs.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  clearFeedback();
                  setTab(t.id);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 11px',
                  borderRadius: 'var(--radius-sm)',
                  background: active ? 'var(--surface-active)' : 'transparent',
                  color:
                    t.id === 'danger' && active
                      ? '#f87171'
                      : active
                        ? 'var(--text-primary)'
                        : 'var(--text-secondary)',
                  fontSize: '12px',
                  fontWeight: active ? 600 : 500,
                  whiteSpace: 'nowrap',
                }}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div
          style={{
            padding: '18px 20px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          {statusMessage && (
            <div
              role="status"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '9px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--green-dim)',
                border: '1px solid var(--border)',
                color: 'var(--green)',
                fontSize: '12px',
              }}
            >
              <CheckCircle2 size={14} />
              <span>{statusMessage}</span>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              style={{
                padding: '9px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(239, 68, 68, 0.12)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                color: '#fca5a5',
                fontSize: '12px',
              }}
            >
              {errorMessage}
            </div>
          )}

          {/* PROFILE TAB */}
          {tab === 'profile' && (
            <>
              <div style={{ ...cardStyle, flexDirection: 'row', alignItems: 'center', gap: '14px' }}>
                <div
                  style={{
                    width: '48px',
                    height: '48px',
                    borderRadius: '50%',
                    background: 'var(--accent)',
                    color: 'var(--accent-contrast)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '18px',
                    fontWeight: 700,
                    flexShrink: 0,
                    overflow: 'hidden',
                    border: '1px solid var(--border)',
                  }}
                >
                  {isSafeAvatarDataUrl(user.avatarUrl) ? (
                    <img
                      src={user.avatarUrl}
                      alt={user.username ? user.username : 'User avatar'}
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : (
                    (user.username || user.email).charAt(0).toUpperCase()
                  )}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
                    {user.username ? user.username : user.email}
                  </div>
                  <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                    {bookmarksCount} bookmarks · {collectionsCount} folders · Joined{' '}
                    {new Date(user.createdAt).toLocaleDateString()}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px', flexWrap: 'wrap' }}>
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '3px 8px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-elevated)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-primary)',
                        fontSize: '11px',
                        fontWeight: 500,
                        cursor: isBusy ? 'wait' : 'pointer',
                      }}
                    >
                      <Upload size={11} />
                      <span>{user.avatarUrl ? 'Change Photo' : 'Upload Photo'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        disabled={isBusy}
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (!file) return;
                          void (async () => {
                            setErrorMessage(null);
                            setStatusMessage(null);
                            setIsBusy(true);
                            try {
                              const processed = await processAvatarImageFile(file);
                              if (!processed.success) {
                                setErrorMessage(processed.error);
                                return;
                              }
                              const res = await useAuthStore.getState().updateAvatar(processed.dataUrl);
                              if (!res.success) {
                                setErrorMessage(res.error || 'Could not save avatar.');
                              } else {
                                setStatusMessage('Avatar updated (EXIF metadata stripped).');
                              }
                            } finally {
                              setIsBusy(false);
                            }
                          })();
                        }}
                      />
                    </label>
                    {user.avatarUrl && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          void (async () => {
                            setErrorMessage(null);
                            setStatusMessage(null);
                            setIsBusy(true);
                            try {
                              const res = await useAuthStore.getState().updateAvatar(null);
                              if (!res.success) {
                                setErrorMessage(res.error || 'Could not remove avatar.');
                              } else {
                                setStatusMessage('Avatar removed.');
                              }
                            } finally {
                              setIsBusy(false);
                            }
                          })();
                        }}
                        style={{
                          padding: '3px 8px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'transparent',
                          border: '1px solid var(--border)',
                          color: 'var(--text-muted)',
                          fontSize: '11px',
                          cursor: 'pointer',
                        }}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
                <span
                  style={{
                    fontSize: '10px',
                    fontFamily: 'var(--font-mono)',
                    padding: '3px 7px',
                    borderRadius: '999px',
                    background: 'var(--accent-dim)',
                    color: 'var(--accent-text)',
                  }}
                >
                  {user.kdfVersion === 2 ? 'E2EE v2' : 'E2EE v1'}
                </span>
              </div>

              {/* Username Row */}
              <div style={cardStyle}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600 }}>
                      <AtSign size={13} style={{ color: 'var(--text-muted)' }} />
                      <span>Username</span>
                    </div>
                    <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                      {user.username ? user.username : 'Not set — hides your email on the homepage and lets you log in with a username.'}
                    </div>
                  </div>
                  <button
                    type="button"
                    style={secondaryBtnStyle}
                    onClick={() => {
                      clearFeedback();
                      setNewUsername(user.username || '');
                      setUsernamePassword('');
                      setShowUsernameForm((v) => !v);
                    }}
                  >
                    {user.username ? 'Change' : 'Set Username'}
                  </button>
                </div>

                {showUsernameForm && (
                  <form onSubmit={(e) => void handleSaveUsername(e)} style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border)' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>
                        Username (leave blank to remove)
                      </label>
                      <input
                        type="text"
                        value={newUsername}
                        onChange={(e) => setNewUsername(e.target.value)}
                        placeholder="e.g. plbhavesh"
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>
                        Current password
                      </label>
                      <PasswordInput
                        value={usernamePassword}
                        onChange={setUsernamePassword}
                        placeholder="Confirm your password"
                      />
                    </div>
                    <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                      <button type="button" style={secondaryBtnStyle} onClick={() => setShowUsernameForm(false)}>
                        Cancel
                      </button>
                      <button type="submit" disabled={isBusy} style={primaryBtnStyle}>
                        {isBusy ? 'Saving...' : 'Save Username'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Primary Email Row */}
              <div style={cardStyle}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600 }}>
                      <Mail size={13} style={{ color: 'var(--text-muted)' }} />
                      <span>Email</span>
                    </div>
                    <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                      {user.email}
                    </div>
                  </div>
                  <button
                    type="button"
                    style={secondaryBtnStyle}
                    onClick={() => {
                      clearFeedback();
                      setShowEmailForm((v) => !v);
                      setEmailStep('form');
                      setNewEmail('');
                      setEmailPassword('');
                      setEmailOtp('');
                    }}
                  >
                    Change
                  </button>
                </div>

                {showEmailForm &&
                  (emailStep === 'form' ? (
                    <form onSubmit={(e) => void handleSendEmailChange(e)} style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border)' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>
                          New email
                        </label>
                        <input
                          type="email"
                          required
                          value={newEmail}
                          onChange={(e) => setNewEmail(e.target.value)}
                          placeholder="new-address@example.com"
                          style={inputStyle}
                        />
                        <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>
                          You will receive a 6-digit verification code at this new address before the change takes effect.
                        </p>
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>
                          Current password
                        </label>
                        <PasswordInput
                          value={emailPassword}
                          onChange={setEmailPassword}
                          placeholder="Enter current password"
                        />
                      </div>
                      <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                        <button type="button" style={secondaryBtnStyle} onClick={() => setShowEmailForm(false)}>
                          Cancel
                        </button>
                        <button type="submit" disabled={isBusy} style={primaryBtnStyle}>
                          {isBusy ? 'Sending...' : 'Save & Send Code'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <form onSubmit={(e) => void handleConfirmEmailChange(e)} style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border)' }}>
                      <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)' }}>
                        Enter the 6-digit code sent to <strong>{newEmail}</strong>
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={6}
                        value={emailOtp}
                        onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, ''))}
                        placeholder="000000"
                        style={{ ...inputStyle, letterSpacing: '4px', fontFamily: 'var(--font-mono)' }}
                      />
                      <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                        <button type="button" style={secondaryBtnStyle} onClick={() => setEmailStep('form')}>
                          Back
                        </button>
                        <button type="submit" disabled={isBusy || emailOtp.length !== 6} style={primaryBtnStyle}>
                          {isBusy ? 'Verifying...' : 'Confirm Email Change'}
                        </button>
                      </div>
                    </form>
                  ))}
              </div>
            </>
          )}

          {/* SECURITY & RECOVERY TAB */}
          {tab === 'security' && (
            <>
              {/* Account Recovery Key */}
              <div style={cardStyle}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600 }}>
                      <Key size={13} style={{ color: 'var(--accent)' }} />
                      <span>Account Recovery Key</span>
                      <span
                        style={{
                          fontSize: '10px',
                          padding: '1px 6px',
                          borderRadius: '999px',
                          background: user.hasRecoveryKey ? 'var(--green-dim)' : 'var(--amber-dim)',
                          color: user.hasRecoveryKey ? 'var(--green)' : 'var(--amber)',
                        }}
                      >
                        {user.hasRecoveryKey ? 'Active' : 'Not set'}
                      </span>
                    </div>
                    <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginTop: '2px' }}>
                      Lets you reset a forgotten password without losing any encrypted bookmarks.
                    </div>
                  </div>
                  <button
                    type="button"
                    style={secondaryBtnStyle}
                    onClick={() => {
                      clearFeedback();
                      setGeneratedKey(null);
                      setShowRecoveryKeyForm((v) => !v);
                    }}
                  >
                    {user.hasRecoveryKey ? 'Rotate Key' : 'Generate Key'}
                  </button>
                </div>

                {showRecoveryKeyForm && !generatedKey && (
                  <form onSubmit={(e) => void handleGenerateRecoveryKey(e)} style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border)' }}>
                    <PasswordInput
                      value={recoveryKeyPassword}
                      onChange={setRecoveryKeyPassword}
                      placeholder="Confirm current password"
                    />
                    <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                      <button type="button" style={secondaryBtnStyle} onClick={() => setShowRecoveryKeyForm(false)}>
                        Cancel
                      </button>
                      <button type="submit" disabled={isBusy} style={primaryBtnStyle}>
                        {isBusy ? 'Generating...' : 'Generate Recovery Key'}
                      </button>
                    </div>
                  </form>
                )}

                {generatedKey && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border)' }}>
                    <div
                      style={{
                        padding: '10px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg)',
                        border: '1px solid var(--border-hover)',
                        fontFamily: 'var(--font-mono)',
                        fontSize: '11.5px',
                        wordBreak: 'break-all',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {generatedKey}
                    </div>
                    <p style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      This key is shown once. Save it in a password manager or download your Emergency Kit.
                    </p>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        style={secondaryBtnStyle}
                        onClick={() => {
                          void navigator.clipboard.writeText(generatedKey);
                          setCopiedKey(true);
                          setTimeout(() => setCopiedKey(false), 1600);
                        }}
                      >
                        {copiedKey ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copiedKey ? 'Copied' : 'Copy Key'}</span>
                      </button>
                      {generatedKitText && (
                        <button type="button" style={primaryBtnStyle} onClick={handleDownloadKit}>
                          <Download size={12} />
                          <span>Download Emergency Kit</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Backup Recovery Email */}
              <div style={cardStyle}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600 }}>
                      <Mail size={13} style={{ color: 'var(--text-muted)' }} />
                      <span>Backup Recovery Email</span>
                    </div>
                    <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginTop: '2px' }}>
                      {user.recoveryEmail && user.recoveryEmailVerified
                        ? `Verified: ${user.recoveryEmail}`
                        : 'Add a secondary email for recovery OTPs if you lose access to your primary inbox.'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    {user.recoveryEmail && (
                      <button
                        type="button"
                        style={secondaryBtnStyle}
                        onClick={() => void handleRemoveRecoveryEmail()}
                      >
                        Remove
                      </button>
                    )}
                    <button
                      type="button"
                      style={secondaryBtnStyle}
                      onClick={() => {
                        clearFeedback();
                        setRecoveryEmailStep('form');
                        setRecoveryEmailInput(user.recoveryEmail || '');
                        setShowRecoveryEmailForm((v) => !v);
                      }}
                    >
                      {user.recoveryEmail ? 'Change' : 'Add'}
                    </button>
                  </div>
                </div>

                {showRecoveryEmailForm &&
                  (recoveryEmailStep === 'remove' ? (
                    <div style={{ display: 'flex', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border)' }}>
                      <PasswordInput
                        value={recoveryEmailPassword}
                        onChange={setRecoveryEmailPassword}
                        placeholder="Current password to confirm removal"
                      />
                      <button
                        type="button"
                        disabled={isBusy || !recoveryEmailPassword}
                        onClick={() => void handleRemoveRecoveryEmail()}
                        style={{ ...primaryBtnStyle, whiteSpace: 'nowrap' }}
                      >
                        {isBusy ? 'Removing...' : 'Confirm'}
                      </button>
                    </div>
                  ) : recoveryEmailStep === 'form' ? (
                    <form onSubmit={(e) => void handleSendRecoveryEmail(e)} style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border)' }}>
                      <input
                        type="email"
                        required
                        value={recoveryEmailInput}
                        onChange={(e) => setRecoveryEmailInput(e.target.value)}
                        placeholder="backup@example.org"
                        style={inputStyle}
                      />
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <PasswordInput
                          value={recoveryEmailPassword}
                          onChange={setRecoveryEmailPassword}
                          placeholder="Current password"
                        />
                        <button type="submit" disabled={isBusy || !recoveryEmailPassword} style={{ ...primaryBtnStyle, whiteSpace: 'nowrap' }}>
                          {isBusy ? 'Sending...' : 'Send Code'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <form onSubmit={(e) => void handleVerifyRecoveryEmail(e)} style={{ display: 'flex', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--border)' }}>
                      <input
                        type="text"
                        required
                        maxLength={6}
                        value={recoveryEmailOtp}
                        onChange={(e) => setRecoveryEmailOtp(e.target.value.replace(/\D/g, ''))}
                        placeholder="6-digit code"
                        style={{ ...inputStyle, fontFamily: 'var(--font-mono)', letterSpacing: '3px' }}
                      />
                      <button type="submit" disabled={isBusy || recoveryEmailOtp.length !== 6} style={{ ...primaryBtnStyle, whiteSpace: 'nowrap' }}>
                        Verify
                      </button>
                    </form>
                  ))}
              </div>

              {/* Change Password */}
              <div style={cardStyle}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600 }}>
                  <Lock size={13} style={{ color: 'var(--text-muted)' }} />
                  <span>Change Password</span>
                </div>
                <form onSubmit={(e) => void handleChangePassword(e)} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <PasswordInput value={oldPassword} onChange={setOldPassword} placeholder="Current password" />
                  <PasswordInput value={newPassword} onChange={setNewPassword} placeholder="New password (min 8 chars)" />
                  <PasswordInput value={confirmNewPassword} onChange={setConfirmNewPassword} placeholder="Confirm new password" />
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button type="submit" disabled={isBusy} style={primaryBtnStyle}>
                      {isBusy ? 'Updating...' : 'Update Password'}
                    </button>
                  </div>
                </form>
              </div>

              {/* Links to Existing Security Modals */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
                <button type="button" style={{ ...secondaryBtnStyle, flexDirection: 'column', padding: '10px', gap: '4px' }} onClick={() => openModal('2fa-settings')}>
                  <ShieldCheck size={15} style={{ color: user.totpEnabled ? 'var(--green)' : 'var(--text-muted)' }} />
                  <span>2FA ({user.totpEnabled ? 'On' : 'Off'})</span>
                </button>
                <button type="button" style={{ ...secondaryBtnStyle, flexDirection: 'column', padding: '10px', gap: '4px' }} onClick={() => openModal('key')}>
                  <Key size={15} style={{ color: 'var(--text-muted)' }} />
                  <span>Master Key & Backup</span>
                </button>
                <button type="button" style={{ ...secondaryBtnStyle, flexDirection: 'column', padding: '10px', gap: '4px' }} onClick={() => openModal('vault-settings')}>
                  <Lock size={15} style={{ color: 'var(--text-muted)' }} />
                  <span>Private Vault</span>
                </button>
              </div>
            </>
          )}

          {/* DEVICES TAB */}
          {tab === 'devices' && (
            <div style={cardStyle}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: '13px', fontWeight: 600 }}>Connected Devices</div>
                  <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                    Devices currently registered to sync your encrypted library
                  </div>
                </div>
                <button
                  type="button"
                  style={{ ...secondaryBtnStyle, color: '#f87171' }}
                  onClick={async () => {
                    await logoutAllDevices();
                    closeModal();
                  }}
                >
                  <LogOut size={12} />
                  <span>Sign Out All Devices</span>
                </button>
              </div>

              {isLoadingDevices ? (
                <div style={{ fontSize: '12px', color: 'var(--text-muted)', padding: '12px 0' }}>
                  Loading devices...
                </div>
              ) : devices.length === 0 ? (
                <div style={{ fontSize: '12px', color: 'var(--text-muted)', padding: '12px 0' }}>
                  No devices reported yet.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {devices.map((d) => {
                    const isCurrent = d.id === deviceId;
                    return (
                      <div
                        key={d.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '9px 11px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-secondary)',
                          border: '1px solid var(--border)',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--text-primary)' }}>
                            {d.name || 'Device'}{' '}
                            {isCurrent && (
                              <span style={{ fontSize: '10px', color: 'var(--green)', fontWeight: 500 }}>
                                (This device)
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: '10.5px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                            {d.id} · Last seen {new Date(d.last_seen_at).toLocaleString()}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* DANGER ZONE TAB */}
          {tab === 'danger' && (
            <div style={{ ...cardStyle, borderColor: 'rgba(239, 68, 68, 0.35)' }}>
              <div style={{ fontSize: '13px', fontWeight: 600, color: '#f87171' }}>
                Permanently Delete Account
              </div>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                This permanently deletes your account, sessions, devices, and all synced encrypted cloud data. Export a JSON backup first if you want to keep your bookmarks.
              </p>
              <form onSubmit={(e) => void handleDeleteAccount(e)} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <PasswordInput value={deletePassword} onChange={setDeletePassword} placeholder="Current password" />
                {user.totpEnabled && (
                  <input
                    type="text"
                    value={deleteTotp}
                    onChange={(e) => setDeleteTotp(e.target.value)}
                    placeholder="6-digit 2FA or backup code"
                    style={inputStyle}
                  />
                )}
                <input
                  type="text"
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder="Type DELETE to confirm"
                  style={inputStyle}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="submit"
                    disabled={isBusy}
                    style={{
                      ...primaryBtnStyle,
                      background: '#dc2626',
                      color: '#ffffff',
                    }}
                  >
                    <Trash2 size={13} />
                    <span>{isBusy ? 'Deleting...' : 'Delete Account Permanently'}</span>
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
