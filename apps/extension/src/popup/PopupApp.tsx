import React, { useEffect, useState } from 'react';
import {
  BookmarkCheck,
  CheckCircle2,
  Loader2,
  PanelRightOpen,
  Pencil,
  RefreshCw,
  User as UserIcon,
  X,
} from 'lucide-react';
import type { Bookmark } from '@tessera/schemas';

import { AccountMenu } from '../components/AccountMenu.js';
import { AuthPanel } from '../components/AuthPanel.js';
import { BookmarkForm } from '../components/BookmarkForm.js';
import { VaultGate } from '../components/VaultGate.js';
import { parseRuntimeMessage } from '../shared/bridge-protocol.js';
import { captureActiveTabMetadata } from '../shared/dom-metadata.js';
import { findDuplicateBookmark, validateHttpUrl } from '../shared/url-match.js';
import { initExtensionStore, useExtensionStore } from '../shared/useExtensionStore.js';
import {
  VAULT_SESSION_STORAGE_KEY,
  consumePendingClip,
  type PendingClipDraft,
} from '../shared/vault-bridge.js';

interface ActiveTabInfo {
  url: string;
  title: string;
  description: string;
  faviconUrl: string;
  previewImageUrl: string;
  selectedText: string;
  windowId: number | undefined;
}

let inFlightPendingClip: Promise<PendingClipDraft | null> | null = null;

function consumePendingClipOnce(): Promise<PendingClipDraft | null> {
  if (!inFlightPendingClip) {
    inFlightPendingClip = consumePendingClip();
  }
  return inFlightPendingClip;
}

export const PopupApp: React.FC = () => {
  const isInitialized = useExtensionStore((s) => s.isInitialized);
  const isAuthenticated = useExtensionStore((s) => s.isAuthenticated);
  const isSyncing = useExtensionStore((s) => s.isSyncing);
  const pendingDeltasCount = useExtensionStore((s) => s.pendingDeltasCount);
  const bookmarks = useExtensionStore((s) => s.bookmarks);
  const isVaultUnlocked = useExtensionStore((s) => s.isVaultUnlocked);
  const reloadFromExternalStorage = useExtensionStore((s) => s.reloadFromExternalStorage);

  const [activeTab, setActiveTab] = useState<ActiveTabInfo>({
    url: '',
    title: '',
    description: '',
    faviconUrl: '',
    previewImageUrl: '',
    selectedText: '',
    windowId: undefined,
  });
  const [isTabReady, setIsTabReady] = useState<boolean>(
    () => typeof chrome === 'undefined' || !chrome.tabs?.query,
  );
  const [pendingClip, setPendingClip] = useState<PendingClipDraft | null>(null);
  const [isClipReady, setIsClipReady] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showVaultGate, setShowVaultGate] = useState(false);
  const [isEditingDuplicate, setIsEditingDuplicate] = useState(false);
  const [savedBookmark, setSavedBookmark] = useState<Bookmark | null>(null);

  useEffect(() => {
    void initExtensionStore().then(() => {
      void useExtensionStore.getState().checkSession();
    });

    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = tabs[0];
        if (!tab) {
          setIsTabReady(true);
          return;
        }
        const validated = tab.url ? validateHttpUrl(tab.url) : null;
        if (!validated) {
          setActiveTab({
            url: '',
            title: tab.title ?? '',
            description: '',
            faviconUrl: '',
            previewImageUrl: '',
            selectedText: '',
            windowId: tab.windowId,
          });
          setIsTabReady(true);
          return;
        }
        void captureActiveTabMetadata(tab.id, validated, tab.title ?? '').then((meta) => {
          setActiveTab({
            url: meta.url,
            title: meta.title,
            description: meta.description,
            faviconUrl: meta.faviconUrl,
            previewImageUrl: meta.previewImageUrl,
            selectedText: meta.selectedText,
            windowId: tab.windowId,
          });
          setIsTabReady(true);
        });
      });
    } else {
      setIsTabReady(true);
    }

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ): void => {
      if (areaName !== 'local' && areaName !== 'session') return;
      const hasRelevantKey = Object.keys(changes).some((key) => {
        if (
          key === 'tessera_v1_lastHlc' ||
          key === 'tessera_v1_recentPushedIds' ||
          key === 'tessera_v1_syncCursor'
        ) {
          return false;
        }
        return (
          key.startsWith('tessera_v1_') ||
          key.startsWith('tessera_ext_') ||
          key === VAULT_SESSION_STORAGE_KEY
        );
      });
      if (hasRelevantKey) {
        void reloadFromExternalStorage();
      }
    };

    const handleRuntimeMessage = (message: unknown): void => {
      const parsed = parseRuntimeMessage(message);
      if (!parsed) return;
      if (parsed.type === 'TESSERA_VAULT_LOCKED' || parsed.type === 'TESSERA_VAULT_UNLOCKED') {
        void reloadFromExternalStorage();
      }
    };

    if (typeof chrome !== 'undefined') {
      chrome.storage?.onChanged?.addListener(handleStorageChanged);
      chrome.runtime?.onMessage?.addListener(handleRuntimeMessage);
    }

    return () => {
      if (typeof chrome !== 'undefined') {
        chrome.storage?.onChanged?.removeListener(handleStorageChanged);
        chrome.runtime?.onMessage?.removeListener(handleRuntimeMessage);
      }
    };
  }, [reloadFromExternalStorage]);

  useEffect(() => {
    if (!isAuthenticated) {
      inFlightPendingClip = null;
      setPendingClip(null);
      setIsClipReady(false);
      setSavedBookmark(null);
      setShowVaultGate(false);
      setIsEditingDuplicate(false);
      setShowAccountMenu(false);
      return;
    }

    let cancelled = false;
    void consumePendingClipOnce()
      .then((clip) => {
        if (!cancelled && clip) {
          setPendingClip(clip);
        }
      })
      .catch(() => {
        // Ignore pending clip read failures
      })
      .finally(() => {
        if (!cancelled) {
          setIsClipReady(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  const handleOpenSidePanel = (): void => {
    if (typeof chrome === 'undefined') return;

    const windowId = activeTab.windowId;
    if (chrome.sidePanel?.open && windowId !== undefined) {
      void chrome.sidePanel.open({ windowId }).catch(() => {
        if (chrome.tabs?.create && chrome.runtime?.getURL) {
          void chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') });
        }
      });
      return;
    }

    if (chrome.runtime?.sendMessage) {
      void chrome.runtime
        .sendMessage({
          type: 'TESSERA_OPEN_SIDE_PANEL',
          ...(windowId !== undefined ? { windowId } : {}),
        })
        .catch(() => {
          if (chrome.tabs?.create && chrome.runtime?.getURL) {
            void chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') });
          }
        });
      return;
    }

    if (chrome.tabs?.create && chrome.runtime?.getURL) {
      void chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') });
    }
  };

  const initialUrl = pendingClip?.url || activeTab.url;
  const initialTitle = pendingClip?.title || activeTab.title;
  const initialDescription = pendingClip ? '' : activeTab.description;
  const initialFaviconUrl = pendingClip ? '' : activeTab.faviconUrl;
  const initialPreviewImageUrl = pendingClip ? '' : activeTab.previewImageUrl;
  const initialNotes =
    pendingClip?.notes || (activeTab.selectedText ? `"${activeTab.selectedText}"` : '');

  const duplicateBookmark = React.useMemo(
    () =>
      isAuthenticated && initialUrl
        ? findDuplicateBookmark(bookmarks, initialUrl, isVaultUnlocked)
        : null,
    [isAuthenticated, initialUrl, bookmarks, isVaultUnlocked],
  );

  const syncLabel = isSyncing
    ? 'Syncing'
    : pendingDeltasCount > 0
      ? 'Pending'
      : 'Synced';

  if (!isInitialized) {
    return (
      <main
        className="tessera-popup-shell"
        style={{
          width: '380px',
          minHeight: '240px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg)',
          color: 'var(--text-secondary)',
          padding: '24px',
        }}
      >
        <Loader2 size={20} className="animate-spin" />
      </main>
    );
  }

  return (
    <main
      className="tessera-popup-shell"
      style={{
        width: '380px',
        minHeight: '320px',
        background: 'var(--bg)',
        color: 'var(--text-primary)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 14px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--bg-secondary)',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '2px 8px',
              borderRadius: '999px',
              fontSize: '12px',
              fontWeight: 700,
              letterSpacing: '0.02em',
              background: 'var(--surface)',
              color: 'var(--accent)',
            }}
          >
            Tessera
          </span>
          {isAuthenticated && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                fontSize: '11px',
                color: 'var(--text-muted)',
              }}
            >
              <RefreshCw size={11} />
              {syncLabel}
            </span>
          )}
        </div>

        {isAuthenticated && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <button
              type="button"
              onClick={handleOpenSidePanel}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '4px 8px',
                borderRadius: '6px',
                border: '1px solid var(--border)',
                background: 'var(--bg)',
                color: 'var(--text-primary)',
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              <PanelRightOpen size={13} />
              Side Panel
            </button>
            <button
              type="button"
              aria-label="Account menu"
              onClick={() => setShowAccountMenu((prev) => !prev)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '28px',
                height: '28px',
                borderRadius: '6px',
                border: '1px solid var(--border)',
                background: showAccountMenu ? 'var(--bg-secondary)' : 'var(--bg)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
              }}
            >
              {showAccountMenu ? <X size={14} /> : <UserIcon size={14} />}
            </button>
          </div>
        )}
      </header>

      <section style={{ padding: '14px', flex: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {!isAuthenticated ? (
          <AuthPanel />
        ) : showAccountMenu ? (
          <AccountMenu onSignedOut={() => setShowAccountMenu(false)} />
        ) : savedBookmark ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
              padding: '16px',
              borderRadius: '10px',
              border: '1px solid var(--border)',
              background: 'var(--bg-secondary)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--success-text)' }}>
              <CheckCircle2 size={18} />
              <strong style={{ fontSize: '14px' }}>
                {savedBookmark.isVault ? 'Saved to Private Vault' : 'Saved to Library'}
              </strong>
            </div>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
              {savedBookmark.title || savedBookmark.url}
            </p>
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={handleOpenSidePanel}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '6px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--border)',
                  background: 'var(--bg)',
                  color: 'var(--text-primary)',
                  fontSize: '12px',
                  cursor: 'pointer',
                }}
              >
                <PanelRightOpen size={13} />
                Open Side Panel
              </button>
              <button
                type="button"
                onClick={() => window.close()}
                style={{
                  padding: '6px 14px',
                  borderRadius: '6px',
                  border: 'none',
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <>
            {showVaultGate && (
              <VaultGate
                onUnlocked={() => setShowVaultGate(false)}
                onCancel={() => setShowVaultGate(false)}
              />
            )}

            <div style={{ display: showVaultGate ? 'none' : 'flex', flexDirection: 'column', gap: '12px' }}>
              {duplicateBookmark && !isEditingDuplicate && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    background: 'var(--bg-secondary)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 600 }}>
                    <BookmarkCheck size={15} />
                    <span>
                      {duplicateBookmark.isVault ? 'Already in Unlocked Vault' : 'Already in Library'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      onClick={() => setIsEditingDuplicate(true)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '4px 10px',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                        background: 'var(--bg)',
                        color: 'var(--text-primary)',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      <Pencil size={12} />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenSidePanel}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '4px 10px',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                        background: 'var(--bg)',
                        color: 'var(--text-primary)',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      <PanelRightOpen size={12} />
                      Open in Side Panel
                    </button>
                  </div>
                </div>
              )}

              {isTabReady && isClipReady ? (
                <BookmarkForm
                  initialUrl={initialUrl}
                  initialTitle={initialTitle}
                  initialDescription={initialDescription}
                  initialFaviconUrl={initialFaviconUrl}
                  initialPreviewImageUrl={initialPreviewImageUrl}
                  initialNotes={initialNotes}
                  editingBookmark={isEditingDuplicate ? duplicateBookmark : null}
                  onSaved={(bookmark) => {
                    setSavedBookmark(bookmark);
                    setIsEditingDuplicate(false);
                  }}
                  onCancel={isEditingDuplicate ? () => setIsEditingDuplicate(false) : undefined}
                  onRequestVaultUnlock={() => setShowVaultGate(true)}
                />
              ) : (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '16px', color: 'var(--text-secondary)' }}>
                  <Loader2 size={18} className="animate-spin" />
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </main>
  );
};
