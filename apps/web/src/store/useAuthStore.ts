import { create } from 'zustand';
import { defaultMetadataCache, type User } from '@tessera/core';
import { STORAGE_PREFIX } from './engine-runtime.js';
import {
  DEFAULT_BOOKMARK_FILTERS,
  getEngine,
  useLibraryStore,
} from './useLibraryStore.js';
import { useUIStore } from './useUIStore.js';

export interface TwoFactorSetupData {
  secret: string;
  otpauthUri: string;
  backupCodes: string[];
}

export interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;

  // 2FA Challenge State
  requires2FA: boolean;
  challengeToken: string | null;
  tempEmail: string | null;
  tempPassword: string | null;
  tempKdfSalt: string | null;
  tempKdfVersion: 1 | 2 | null;

  // 2FA Setup State
  twoFactorSetupData: TwoFactorSetupData | null;

  // Actions
  sendRegistrationOtp: (
    email: string,
  ) => Promise<{ success: boolean; message?: string; devOtp?: string; error?: string }>;
  register: (
    email: string,
    password: string,
    otpCode: string,
    deviceName?: string,
  ) => Promise<{ success: boolean; error?: string }>;
  login: (
    identifier: string,
    password: string,
    deviceName?: string,
  ) => Promise<{ success: boolean; requires2FA?: boolean; error?: string }>;
  verify2FA: (code: string) => Promise<{ success: boolean; error?: string }>;
  setup2FA: () => Promise<{ success: boolean; data?: TwoFactorSetupData; error?: string }>;
  enable2FA: (
    secret: string,
    code: string,
    backupCodes: string[],
    currentPassword: string,
  ) => Promise<{ success: boolean; error?: string }>;
  disable2FA: (code: string) => Promise<{ success: boolean; error?: string }>;
  setUsername: (
    username: string | null,
    currentPassword: string,
  ) => Promise<{ success: boolean; error?: string }>;
  updateAvatar: (
    avatarUrl: string | null,
  ) => Promise<{ success: boolean; error?: string }>;
  sendEmailChangeOtp: (
    newEmail: string,
    currentPassword: string,
  ) => Promise<{ success: boolean; message?: string; devOtp?: string; error?: string }>;
  changeEmail: (
    newEmail: string,
    otpCode: string,
    currentPassword: string,
  ) => Promise<{ success: boolean; error?: string }>;
  changePassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<{ success: boolean; error?: string }>;
  sendRecoveryEmailOtp: (
    recoveryEmail: string,
    currentPassword: string,
  ) => Promise<{ success: boolean; message?: string; devOtp?: string; error?: string }>;
  verifyRecoveryEmail: (
    recoveryEmail: string,
    otpCode: string,
    currentPassword: string,
  ) => Promise<{ success: boolean; error?: string }>;
  removeRecoveryEmail: (
    currentPassword: string,
  ) => Promise<{ success: boolean; error?: string }>;
  generateAndSaveRecoveryKey: (
    currentPassword: string,
  ) => Promise<{
    success: boolean;
    recoveryKey?: string;
    emergencyKitText?: string;
    error?: string;
  }>;
  startAccountRecovery: (
    email: string,
  ) => Promise<{ success: boolean; message?: string; devOtp?: string; error?: string }>;
  completeAccountRecovery: (
    email: string,
    otpCode: string,
    recoveryKey: string,
    newPassword: string,
  ) => Promise<{ success: boolean; error?: string }>;
  resetAccountVault: (
    email: string,
    otpCode: string,
    newPassword: string,
  ) => Promise<{ success: boolean; error?: string }>;
  listDevices: () => Promise<{
    success: boolean;
    devices?: Array<{ id: string; name: string; last_seen_at: string; created_at: string }>;
    error?: string;
  }>;
  logoutAllDevices: () => Promise<void>;
  deleteAccount: (
    currentPassword: string,
    totpCode?: string,
  ) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  checkSession: () => Promise<void>;
  clearError: () => void;
  resetTwoFactorChallenge: () => void;
}

const syncLibraryStateWithEngine = () => {
  const engine = getEngine();
  useLibraryStore.setState({
    bookmarks: [...engine.getBookmarks(), ...engine.getTrashedBookmarks()],
    tags: engine.getTags(),
    collections: engine.getCollections(),
    pendingDeltasCount: engine.getPendingDeltasCount(),
    deadLetterCount: engine.getDeadLetterDeltasCount(),
    deferredDeltasCount: engine.getDeferredDeltasCount(),
    masterKeyBase64: engine.getMasterKeyBase64(),
    isSyncing: engine.getIsSyncing(),
    hasCompletedInitialPull: engine.getHasCompletedInitialPull(),
    isVaultUnlocked: engine.isVaultUnlocked(),
    vaultConfig: engine.getVaultConfig(),
    gistConfig: engine.getGistConfig(),
  });
};

const clearWebAccountCaches = () => {
  try {
    localStorage.removeItem(`${STORAGE_PREFIX}auditLogs`);
  } catch {
    // Ignore restricted storage errors.
  }
  defaultMetadataCache.clear();
  void getEngine().clearLocalFeedCache();
  if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
    void caches.delete('tessera-media-v1').catch(() => {});
  }
  useLibraryStore.setState({
    searchQuery: '',
    selectedTag: null,
    selectedCollectionId: null,
    viewFilter: 'all',
    activeFilters: { ...DEFAULT_BOOKMARK_FILTERS },
    activeSection: 'library',
    trashToast: null,
    syncError: null,
    auditLogs: [],
  });
  useUIStore.setState({
    editingBookmark: null,
    shareDraft: null,
    activeModal: null,
  });
};

export const useAuthStore = create<AuthState>()((set, get) => {
  const engine = getEngine();
  const initialUser = engine.getAuthUser();

  return {
    user: initialUser,
    isAuthenticated: Boolean(initialUser && engine.getAuthToken()),
    isLoading: false,
    error: null,
    requires2FA: false,
    challengeToken: null,
    tempEmail: null,
    tempPassword: null,
    tempKdfSalt: null,
    tempKdfVersion: null,
    twoFactorSetupData: null,

    sendRegistrationOtp: async (email: string) => {
      set({ isLoading: true, error: null });
      try {
        const result = await engine.sendRegistrationOtp(email);
        set({ isLoading: false, error: result.error || null });
        return result;
      } catch (err) {
        const message = (err as Error).message || 'Failed to send verification code';
        set({ isLoading: false, error: message });
        return { success: false, error: message };
      }
    },

    register: async (email: string, password: string, otpCode: string, deviceName?: string) => {
      set({ isLoading: true, error: null });
      try {
        const result = await engine.registerAccount(email, password, otpCode, deviceName);
        if (!result.success || !result.user) {
          set({ isLoading: false, error: result.error || 'Registration failed' });
          return { success: false, error: result.error || 'Registration failed' };
        }

        set({
          user: result.user,
          isAuthenticated: true,
          isLoading: false,
          error: null,
        });

        syncLibraryStateWithEngine();
        if (result.initialSyncError) {
          useLibraryStore.setState({ syncError: result.initialSyncError });
          useLibraryStore.getState().logAudit(
            'sync_pull',
            'error',
            { phase: 'initial_register_sync' },
            result.initialSyncError,
          );
        }
        useLibraryStore.getState().logAudit('auth_register', 'success', {
          email: result.user.email,
        });

        return { success: true };
      } catch (err) {
        const message = (err as Error).message || 'Registration failed';
        set({ isLoading: false, error: message });
        return { success: false, error: message };
      }
    },

    login: async (email: string, password: string, deviceName?: string) => {
      set({ isLoading: true, error: null });
      try {
        const result = await engine.loginAccount(email, password, deviceName);
        if (!result.success) {
          set({ isLoading: false, error: result.error || 'Invalid email or password' });
          return { success: false, error: result.error || 'Invalid email or password' };
        }

        if (result.requires2FA && result.challengeToken) {
          set({
            isLoading: false,
            requires2FA: true,
            challengeToken: result.challengeToken,
            tempEmail: email,
            tempPassword: password,
            tempKdfSalt: result.kdfSalt || null,
            tempKdfVersion: result.kdfVersion || null,
            error: null,
          });
          return { success: true, requires2FA: true };
        }

        if (result.user) {
          set({
            user: result.user,
            isAuthenticated: true,
            isLoading: false,
            error: null,
            requires2FA: false,
            challengeToken: null,
            tempEmail: null,
            tempPassword: null,
            tempKdfSalt: null,
            tempKdfVersion: null,
          });

          syncLibraryStateWithEngine();
          if (result.initialSyncError) {
            useLibraryStore.setState({ syncError: result.initialSyncError });
            useLibraryStore.getState().logAudit(
              'sync_pull',
              'error',
              { phase: 'initial_login_sync' },
              result.initialSyncError,
            );
          }
          useLibraryStore.getState().logAudit('auth_login', 'success', {
            email: result.user.email,
          });

          return { success: true };
        }

        set({ isLoading: false, error: 'Unexpected login response' });
        return { success: false, error: 'Unexpected login response' };
      } catch (err) {
        const message = (err as Error).message || 'Login failed';
        set({ isLoading: false, error: message });
        return { success: false, error: message };
      }
    },

    verify2FA: async (code: string) => {
      const { challengeToken, tempEmail, tempPassword, tempKdfSalt, tempKdfVersion } = get();
      if (!challengeToken || !tempEmail || !tempPassword) {
        set({ error: '2FA session expired. Please enter your credentials again.' });
        return { success: false, error: '2FA session expired. Please enter your credentials again.' };
      }

      set({ isLoading: true, error: null });
      try {
        const result = await engine.verify2FALogin(
          challengeToken,
          code,
          tempEmail,
          tempPassword,
          undefined,
          tempKdfSalt && tempKdfVersion ? { kdfSalt: tempKdfSalt, kdfVersion: tempKdfVersion } : undefined,
        );

        if (!result.success || !result.user) {
          set({ isLoading: false, error: result.error || 'Invalid authentication code' });
          return { success: false, error: result.error || 'Invalid authentication code' };
        }

        set({
          user: result.user,
          isAuthenticated: true,
          isLoading: false,
          error: null,
          requires2FA: false,
          challengeToken: null,
          tempEmail: null,
          tempPassword: null,
          tempKdfSalt: null,
          tempKdfVersion: null,
        });

        syncLibraryStateWithEngine();
        if (result.initialSyncError) {
          useLibraryStore.setState({ syncError: result.initialSyncError });
          useLibraryStore.getState().logAudit(
            'sync_pull',
            'error',
            { phase: 'initial_2fa_sync' },
            result.initialSyncError,
          );
        }
        useLibraryStore.getState().logAudit('auth_login', 'success', {
          action: '2fa_verified',
          email: result.user.email,
        });

        return { success: true };
      } catch (err) {
        const message = (err as Error).message || 'Verification failed';
        set({ isLoading: false, error: message });
        return { success: false, error: message };
      }
    },

    setup2FA: async () => {
      set({ isLoading: true, error: null });
      try {
        const result = await engine.setup2FA();
        if (!result.success || !result.data) {
          set({ isLoading: false, error: result.error || 'Failed to initialize 2FA setup' });
          return { success: false, error: result.error || 'Failed to initialize 2FA setup' };
        }

        set({
          isLoading: false,
          twoFactorSetupData: result.data,
          error: null,
        });
        return { success: true, data: result.data };
      } catch (err) {
        const message = (err as Error).message || 'Failed to setup 2FA';
        set({ isLoading: false, error: message });
        return { success: false, error: message };
      }
    },

    enable2FA: async (
      secret: string,
      code: string,
      backupCodes: string[],
      currentPassword: string,
    ) => {
      set({ isLoading: true, error: null });
      try {
        const result = await engine.enable2FA(secret, code, backupCodes, currentPassword);
        if (!result.success) {
          set({ isLoading: false, error: result.error || 'Failed to enable 2FA' });
          return { success: false, error: result.error || 'Failed to enable 2FA' };
        }

        const currentUser = get().user;
        if (currentUser) {
          set({ user: { ...currentUser, totpEnabled: true } });
        }

        set({
          isLoading: false,
          twoFactorSetupData: null,
          error: null,
        });

        useLibraryStore.getState().logAudit('auth_2fa_enabled', 'success', {});

        return { success: true };
      } catch (err) {
        const message = (err as Error).message || 'Failed to enable 2FA';
        set({ isLoading: false, error: message });
        return { success: false, error: message };
      }
    },

    disable2FA: async (code: string) => {
      set({ isLoading: true, error: null });
      try {
        const result = await engine.disable2FA(code);
        if (!result.success) {
          set({ isLoading: false, error: result.error || 'Failed to disable 2FA' });
          return { success: false, error: result.error || 'Failed to disable 2FA' };
        }

        const currentUser = get().user;
        if (currentUser) {
          set({ user: { ...currentUser, totpEnabled: false } });
        }

        set({ isLoading: false, error: null });

        useLibraryStore.getState().logAudit('auth_2fa_disabled', 'success', {});

        return { success: true };
      } catch (err) {
        const message = (err as Error).message || 'Failed to disable 2FA';
        set({ isLoading: false, error: message });
        return { success: false, error: message };
      }
    },

    setUsername: async (username, currentPassword) => {
      const res = await engine.setUsername(username, currentPassword);
      if (res.success && res.user) {
        set({ user: res.user });
      }
      return { success: res.success, error: res.error };
    },

    updateAvatar: async (avatarUrl) => {
      const token = engine.getAuthToken();
      const baseUrl = engine.getSyncServerUrl().replace(/\/+$/, '');
      if (!token || !baseUrl) {
        return { success: false, error: 'Sign in to update your avatar.' };
      }
      try {
        const res = await fetch(`${baseUrl}/api/auth/avatar`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ avatarUrl }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          user?: User;
          error?: string;
        };
        if (!res.ok || !body.user) {
          return { success: false, error: body.error ?? `Avatar update failed (${res.status}).` };
        }
        set({ user: body.user });
        return { success: true };
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : 'Network error updating avatar.',
        };
      }
    },

    sendEmailChangeOtp: async (newEmail, currentPassword) => {
      return engine.sendEmailChangeOtp(newEmail, currentPassword);
    },

    changeEmail: async (newEmail, otpCode, currentPassword) => {
      const res = await engine.changeEmail(newEmail, otpCode, currentPassword);
      if (res.success && res.user) {
        set({ user: res.user });
      }
      return { success: res.success, error: res.error };
    },

    changePassword: async (currentPassword, newPassword) => {
      const res = await engine.changePassword(currentPassword, newPassword);
      if (res.success) {
        // Server invalidates all sessions after password change; prompt clean sign-in.
        await get().logout();
      }
      return res;
    },

    sendRecoveryEmailOtp: async (recoveryEmail, currentPassword) => {
      return engine.sendRecoveryEmailOtp(recoveryEmail, currentPassword);
    },

    verifyRecoveryEmail: async (recoveryEmail, otpCode, currentPassword) => {
      const res = await engine.verifyRecoveryEmail(recoveryEmail, otpCode, currentPassword);
      if (res.success && res.user) {
        set({ user: res.user });
      }
      return { success: res.success, error: res.error };
    },

    removeRecoveryEmail: async (currentPassword) => {
      const res = await engine.removeRecoveryEmail(currentPassword);
      if (res.success && res.user) {
        set({ user: res.user });
      }
      return { success: res.success, error: res.error };
    },

    generateAndSaveRecoveryKey: async (currentPassword) => {
      const res = await engine.generateAndSaveRecoveryKey(currentPassword);
      if (res.success && res.user) {
        set({ user: res.user });
      }
      return {
        success: res.success,
        recoveryKey: res.recoveryKey,
        emergencyKitText: res.emergencyKitText,
        error: res.error,
      };
    },

    startAccountRecovery: async (email) => {
      return engine.startAccountRecovery(email);
    },

    completeAccountRecovery: async (email, otpCode, recoveryKey, newPassword) => {
      return engine.completeAccountRecovery(email, otpCode, recoveryKey, newPassword);
    },

    resetAccountVault: async (email, otpCode, newPassword) => {
      return engine.resetAccountVault(email, otpCode, newPassword);
    },

    listDevices: async () => {
      return engine.listDevices();
    },

    logoutAllDevices: async () => {
      await engine.logoutAllDevices();
      set({
        user: null,
        isAuthenticated: false,
        requires2FA: false,
        challengeToken: null,
        tempEmail: null,
        tempPassword: null,
        tempKdfSalt: null,
        tempKdfVersion: null,
        twoFactorSetupData: null,
      });
      clearWebAccountCaches();
      syncLibraryStateWithEngine();
    },

    deleteAccount: async (currentPassword, totpCode) => {
      const res = await engine.deleteAccount(currentPassword, totpCode);
      if (res.success) {
        set({
          user: null,
          isAuthenticated: false,
          requires2FA: false,
          challengeToken: null,
          tempEmail: null,
          tempPassword: null,
          tempKdfSalt: null,
          tempKdfVersion: null,
          twoFactorSetupData: null,
        });
        clearWebAccountCaches();
        syncLibraryStateWithEngine();
      }
      return res;
    },

    logout: async () => {
      set({ isLoading: true });
      try {
        await engine.logoutAccount();
      } finally {
        set({
          user: null,
          isAuthenticated: false,
          isLoading: false,
          error: null,
          requires2FA: false,
          challengeToken: null,
          tempEmail: null,
          tempPassword: null,
          tempKdfSalt: null,
          tempKdfVersion: null,
          twoFactorSetupData: null,
        });
        clearWebAccountCaches();
        syncLibraryStateWithEngine();
      }
    },

    checkSession: async () => {
      if (!engine.getAuthToken()) {
        set({ isAuthenticated: false, user: null });
        return;
      }

      const result = await engine.checkAuthSession();
      if (result.success && result.user) {
        set({ user: result.user, isAuthenticated: true });
      } else if (!engine.getAuthToken()) {
        // Only clear UI session if the core engine confirmed revocation/expiry.
        set({ user: null, isAuthenticated: false });
      }
    },

    clearError: () => set({ error: null }),

    resetTwoFactorChallenge: () =>
      set({
        requires2FA: false,
        challengeToken: null,
        tempEmail: null,
        tempPassword: null,
        tempKdfSalt: null,
        tempKdfVersion: null,
        error: null,
      }),
  };
});
