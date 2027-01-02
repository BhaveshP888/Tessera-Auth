import React, { useEffect, Suspense, lazy } from 'react';
import { useLibraryStore, useFilteredBookmarks } from './store/useLibraryStore.js';
import { useUIStore } from './store/useUIStore.js';
import { useAuthStore } from './store/useAuthStore.js';
import { Header } from './components/Header.js';
import { Sidebar } from './components/Sidebar.js';
import { BookmarkList } from './components/BookmarkList.js';
import { Lock, Shield, KeyRound, Trash2, X } from 'lucide-react';
import { getCollectionColor } from '@tessera/core';
import { CollectionIcon } from './components/CollectionIcon.js';
import type { SortOption } from './store/useLibraryStore.js';
import { DEMO_BOOKMARK_PREFIX } from './store/demo-data.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { ConfirmDialogHost, confirmAction } from './components/ConfirmDialog.js';
import { ARCHIVE_ENABLED, MOSAICS_ENABLED } from './config/features.js';

// Lazy-loaded modals and secondary panels for fast initial page load and true on-demand code splitting
const ManageAccountModal = lazy(() => import('./components/ManageAccountModal.js').then((m) => ({ default: m.ManageAccountModal })));
const SettingsModal = lazy(() => import('./components/SettingsModal.js').then((m) => ({ default: m.SettingsModal })));
const RefreshPreviewsModal = lazy(() => import('./components/RefreshPreviewsModal.js').then((m) => ({ default: m.RefreshPreviewsModal })));
const DuplicatesModal = lazy(() => import('./components/DuplicatesModal.js').then((m) => ({ default: m.DuplicatesModal })));
const MyMosaicsPanel = lazy(() => import('./components/MyMosaicsPanel.js').then((m) => ({ default: m.MyMosaicsPanel })));
const AddBookmarkModal = lazy(() => import('./components/AddBookmarkModal.js').then((m) => ({ default: m.AddBookmarkModal })));
const KeyManagementModal = lazy(() => import('./components/KeyManagementModal.js').then((m) => ({ default: m.KeyManagementModal })));
const AuditLogModal = lazy(() => import('./components/AuditLogModal.js').then((m) => ({ default: m.AuditLogModal })));
const ExtensionManagerModal = lazy(() => import('./components/ExtensionManagerModal.js').then((m) => ({ default: m.ExtensionManagerModal })));
const VaultPinModal = lazy(() => import('./components/VaultPinModal.js').then((m) => ({ default: m.VaultPinModal })));
const VaultSettingsModal = lazy(() => import('./components/VaultSettingsModal.js').then((m) => ({ default: m.VaultSettingsModal })));
const CommandPalette = lazy(() => import('./components/CommandPalette.js').then((m) => ({ default: m.CommandPalette })));
const AuthModal = lazy(() => import('./components/AuthModal.js').then((m) => ({ default: m.AuthModal })));
const TwoFactorSettingsModal = lazy(() => import('./components/TwoFactorSettingsModal.js').then((m) => ({ default: m.TwoFactorSettingsModal })));
const CreateMosaicModal = lazy(() => import('./components/CreateMosaicModal.js').then((m) => ({ default: m.CreateMosaicModal })));
const AddToMosaicModal = lazy(() => import('./components/AddToMosaicModal.js').then((m) => ({ default: m.AddToMosaicModal })));
const ItemViewerModal = lazy(() => import('./components/ItemViewerModal.js').then((m) => ({ default: m.ItemViewerModal })));
const SnapshotViewerModal = lazy(() => import('./components/SnapshotViewerModal.js').then((m) => ({ default: m.SnapshotViewerModal })));

const TRASH_TOAST_DURATION_MS = 20_000;

export const App: React.FC = () => {
  const activeSection = useLibraryStore((s) => s.activeSection);
  const isVaultConfigured = useLibraryStore((s) => s.vaultConfig.isConfigured);
  const isVaultUnlocked = useLibraryStore((s) => s.isVaultUnlocked);
  const lockVault = useLibraryStore((s) => s.lockVault);
  const selectedTag = useLibraryStore((s) => s.selectedTag);
  const selectedCollectionId = useLibraryStore((s) => s.selectedCollectionId);
  const setSelectedCollectionId = useLibraryStore((s) => s.setSelectedCollectionId);
  const collections = useLibraryStore((s) => s.collections);
  const viewFilter = useLibraryStore((s) => s.viewFilter);
  const sortBy = useLibraryStore((s) => s.sortBy);
  const setSortBy = useLibraryStore((s) => s.setSortBy);
  const emptyTrash = useLibraryStore((s) => s.emptyTrash);
  const trashToast = useLibraryStore((s) => s.trashToast);
  const storageWriteError = useLibraryStore((s) => s.storageWriteError);
  const dismissStorageWriteError = useLibraryStore((s) => s.dismissStorageWriteError);
  const syncError = useLibraryStore((s) => s.syncError);
  const deadLetterCount = useLibraryStore((s) => s.deadLetterCount);
  const deferredDeltasCount = useLibraryStore((s) => s.deferredDeltasCount);
  const dismissSyncError = useLibraryStore((s) => s.dismissSyncError);
  const performSync = useLibraryStore((s) => s.performSync);
  const isSyncing = useLibraryStore((s) => s.isSyncing);
  const dismissTrashToast = useLibraryStore((s) => s.dismissTrashToast);
  const undoDelete = useLibraryStore((s) => s.undoDelete);
  const searchQuery = useLibraryStore((s) => s.searchQuery);

  const activeModal = useUIStore((s) => s.activeModal);
  const openModal = useUIStore((s) => s.openModal);
  const closeModal = useUIStore((s) => s.closeModal);
  const checkSession = useAuthStore((s) => s.checkSession);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const allBookmarks = useLibraryStore((s) => s.bookmarks);
  const clearDemoData = useLibraryStore((s) => s.clearDemoData);
  const hasDemoBookmarks =
    !isAuthenticated && allBookmarks.some((b) => b.id.startsWith(DEMO_BOOKMARK_PREFIX));

  // Restore authenticated session on mount if token exists
  useEffect(() => {
    checkSession().catch(() => {});
  }, [checkSession]);

  // Auto-dismiss undo toast after 20s; resets whenever a new trashToast appears
  useEffect(() => {
    if (!trashToast) return;
    const timer = window.setTimeout(dismissTrashToast, TRASH_TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [trashToast, dismissTrashToast]);

  // Handle PWA Web Share Target launches and app shortcuts
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const isShareTarget = window.location.pathname === '/share-target';
    const action = params.get('action');
    const query = params.get('q')?.trim() || '';

    if (isShareTarget) {
      const rawUrl = params.get('url')?.trim() || '';
      const rawText = params.get('text')?.trim() || '';
      const rawTitle = params.get('title')?.trim() || '';
      let resolvedUrl = rawUrl;
      if (!resolvedUrl && rawText) {
        const match = rawText.match(/https?:\/\/[^\s]+/i);
        resolvedUrl = match?.[0] || '';
      }
      if (rawUrl || rawText || rawTitle) {
        const ui = useUIStore.getState();
        ui.setShareDraft({
          url: resolvedUrl,
          title: rawTitle,
          text: rawText && rawText !== resolvedUrl ? rawText : '',
        });
        ui.openAddBookmarkModal(null);
      }
      window.history.replaceState({}, '', '/');
    } else if (action === 'add') {
      useUIStore.getState().openAddBookmarkModal(null);
      window.history.replaceState({}, '', '/');
    } else if (query) {
      useLibraryStore.getState().setSearchQuery(query);
      window.history.replaceState({}, '', '/');
    }
  }, []);

  const filteredBookmarks = useFilteredBookmarks();
  const isViewingVault = activeSection === 'vault';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', background: 'var(--bg)' }}>
      <Header />

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <Sidebar />

        <main style={{ flex: 1, overflowY: 'auto', scrollbarGutter: 'stable', maxHeight: 'calc(100vh - 57px)', width: '100%', minWidth: 0 }}>
          {storageWriteError && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                margin: '12px 24px 0',
                padding: '10px 14px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(239, 68, 68, 0.14)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                color: '#fca5a5',
                fontSize: '12px',
                lineHeight: 1.4,
              }}
            >
              <span>
                <strong>Local save failed:</strong> {storageWriteError} Changes may be lost on
                reload — export a backup from Settings before closing this tab.
              </span>
              <button
                type="button"
                onClick={dismissStorageWriteError}
                aria-label="Dismiss storage warning"
                style={{ color: 'inherit', padding: '2px', flexShrink: 0, cursor: 'pointer' }}
              >
                <X size={14} />
              </button>
            </div>
          )}
          {syncError && (
            <div
              role="status"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                margin: '12px 24px 0',
                padding: '9px 14px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                color: 'var(--amber)',
                fontSize: '12px',
                lineHeight: 1.4,
              }}
            >
              <span>
                <strong>Sync issue:</strong> {syncError}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                {(deadLetterCount > 0 || deferredDeltasCount > 0) && (
                  <button
                    type="button"
                    onClick={() => void performSync(true)}
                    disabled={isSyncing}
                    style={{
                      color: 'inherit',
                      fontSize: '11px',
                      fontWeight: 600,
                      padding: '2px 8px',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid rgba(245, 158, 11, 0.45)',
                      background: 'rgba(245, 158, 11, 0.16)',
                      cursor: isSyncing ? 'default' : 'pointer',
                      opacity: isSyncing ? 0.6 : 1,
                    }}
                  >
                    {isSyncing ? 'Syncing…' : 'Force Sync'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void performSync()}
                  disabled={isSyncing}
                  style={{
                    color: 'inherit',
                    fontSize: '11px',
                    fontWeight: 600,
                    padding: '2px 8px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid rgba(245, 158, 11, 0.45)',
                    cursor: isSyncing ? 'default' : 'pointer',
                    opacity: isSyncing ? 0.6 : 1,
                  }}
                >
                  {isSyncing ? 'Retrying…' : 'Retry'}
                </button>
                <button
                  type="button"
                  onClick={dismissSyncError}
                  aria-label="Dismiss sync issue"
                  style={{ color: 'inherit', padding: '2px', cursor: 'pointer' }}
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}
          {/* Mosaics Tab View */}
          {MOSAICS_ENABLED && activeSection === 'mosaics' ? (
            <div
              className="animate-fade"
              style={{
                maxWidth: '900px',
                margin: '0 auto',
                padding: '24px',
                display: 'flex',
                flexDirection: 'column',
                gap: '16px',
              }}
            >
              <div>
                <h1
                  style={{
                    fontSize: '20px',
                    fontWeight: 700,
                    letterSpacing: '-0.02em',
                    color: 'var(--text-primary)',
                  }}
                >
                  Mosaics
                </h1>
                <p style={{ fontSize: '12.5px', color: 'var(--text-muted)', marginTop: '2px' }}>
                  Unlisted, end-to-end encrypted pages of links and Markdown you can share anywhere.
                </p>
              </div>
            <Suspense fallback={<div style={{ padding: '24px', color: 'var(--text-muted)', fontSize: '13px' }}>Loading Mosaics…</div>}>
              <MyMosaicsPanel />
            </Suspense>
            </div>
          ) : /* Vault locked hero state */
          isViewingVault && !isVaultUnlocked ? (
            <div
              className="animate-fade"
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '90px 20px',
                textAlign: 'center',
              }}
            >
              <div
                style={{
                  width: '56px',
                  height: '56px',
                  borderRadius: 'var(--radius-lg)',
                  background: 'var(--surface-elevated)',
                  border: '1px solid var(--border-hover)',
                  color: 'var(--amber)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginBottom: '18px',
                  boxShadow: 'var(--shadow-md)',
                }}
              >
                <Lock size={26} />
              </div>
              <h2 style={{ fontSize: '18px', fontWeight: 700, marginBottom: '6px', letterSpacing: '-0.3px' }}>
                {isVaultConfigured ? 'Private Vault is Locked' : 'Private Vault Not Configured'}
              </h2>
              <p style={{ fontSize: '13px', color: 'var(--text-muted)', maxWidth: '380px', lineHeight: 1.45, marginBottom: '22px' }}>
                {isVaultConfigured
                  ? 'Enter your 7-digit PIN to decrypt isolated vault bookmarks and notes.'
                  : 'Configure a 7-digit PIN with wipe-after-N protection to store sensitive items.'}
              </p>
              <div>
                {isVaultConfigured ? (
                  <button
                    onClick={() => openModal('vault-pin')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '8px 20px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--amber)',
                      color: '#030712',
                      fontSize: '13px',
                      fontWeight: 600,
                    }}
                  >
                    <KeyRound size={15} />
                    <span>Enter 7-Digit PIN</span>
                  </button>
                ) : (
                  <button
                    onClick={() => openModal('vault-settings')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '8px 20px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--accent)',
                      color: '#030712',
                      fontSize: '13px',
                      fontWeight: 600,
                    }}
                  >
                    <Shield size={15} />
                    <span>Configure Vault</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* View summary header */}
              <div
                className="view-summary-header"
                style={{
                  padding: '16px 28px 4px 28px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  {!isViewingVault && !selectedTag && selectedCollectionId && (() => {
                    const colById = new Map(collections.map((c) => [c.id, c]));
                    const trail: typeof collections = [];
                    const visited = new Set<string>();
                    let cursorId: string | null = selectedCollectionId;
                    while (cursorId && !visited.has(cursorId)) {
                      visited.add(cursorId);
                      const found = colById.get(cursorId);
                      if (!found) break;
                      trail.unshift(found);
                      cursorId = found.parentId || null;
                    }
                    if (trail.length === 0) return null;
                    return (
                      <nav
                        aria-label="Folder path"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '4px',
                          marginBottom: '4px',
                          fontSize: '11.5px',
                          color: 'var(--text-muted)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedCollectionId(null)}
                          style={{
                            color: 'var(--text-muted)',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          Library
                        </button>
                        {trail.map((crumb, idx) => {
                          const isCurrent = idx === trail.length - 1;
                          return (
                            <React.Fragment key={crumb.id}>
                              <span aria-hidden="true">/</span>
                              <button
                                type="button"
                                onClick={() => setSelectedCollectionId(crumb.id)}
                                style={{
                                  color: isCurrent ? 'var(--text-primary)' : 'var(--text-muted)',
                                  fontWeight: isCurrent ? 500 : 400,
                                  cursor: 'pointer',
                                  padding: 0,
                                }}
                              >
                                {crumb.name}
                              </button>
                            </React.Fragment>
                          );
                        })}
                      </nav>
                    );
                  })()}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {!isViewingVault && !selectedTag && selectedCollectionId && (() => {
                      const activeCol = collections.find((c) => c.id === selectedCollectionId);
                      if (!activeCol) return null;
                      return (
                        <CollectionIcon
                          icon={activeCol.icon}
                          color={getCollectionColor(activeCol.name, activeCol.color)}
                          size={16}
                          dotSize={9}
                          fallback="dot"
                        />
                      );
                    })()}
                    <h2 style={{ fontSize: '16px', fontWeight: 600, letterSpacing: '-0.3px', color: 'var(--text-primary)' }}>
                      {isViewingVault
                        ? 'Private Vault'
                        : selectedTag
                          ? selectedTag
                          : selectedCollectionId
                            ? collections.find((c) => c.id === selectedCollectionId)?.name || 'Folder'
                            : viewFilter === 'trash'
                              ? 'Trash'
                              : viewFilter === 'archived'
                                ? 'Archive'
                                : 'All Bookmarks'}
                    </h2>
                    {isViewingVault && (
                      <span
                        style={{
                          fontSize: '9.5px',
                          fontFamily: 'var(--font-mono)',
                          padding: '1px 5px',
                          borderRadius: '3px',
                          background: 'var(--green-dim)',
                          color: 'var(--green)',
                          fontWeight: 600,
                        }}
                      >
                        DECRYPTED
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                    {filteredBookmarks.length} {filteredBookmarks.length === 1 ? 'item' : 'items'}
                    {searchQuery && ` matching "${searchQuery}"`}
                  </span>
                </div>

                {isViewingVault ? (
                  <button
                    onClick={lockVault}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '5px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-secondary)',
                      fontSize: '12px',
                    }}
                  >
                    <Lock size={12} />
                    <span>Lock Vault</span>
                  </button>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', color: 'var(--text-muted)' }}>
                      <span>Sort</span>
                      <select
                        aria-label="Sort bookmarks"
                        value={sortBy}
                        onChange={(e) => setSortBy(e.target.value as SortOption)}
                        style={{
                          padding: '5px 8px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--surface)',
                          border: '1px solid var(--border)',
                          color: 'var(--text-secondary)',
                          fontSize: '12px',
                          outline: 'none',
                        }}
                      >
                        <option value="newest">Newest first</option>
                        <option value="oldest">Oldest first</option>
                        <option value="updated">Recently updated</option>
                        <option value="title_asc">Title A–Z</option>
                        <option value="title_desc">Title Z–A</option>
                        <option value="domain">Domain</option>
                      </select>
                    </label>

                    {viewFilter === 'trash' && filteredBookmarks.length > 0 && (
                      <button
                        onClick={() => {
                          void (async () => {
                            const ok = await confirmAction({
                              title: 'Empty Trash',
                              message: `Permanently delete ${filteredBookmarks.length} item${
                                filteredBookmarks.length === 1 ? '' : 's'
                              } from Trash? This cannot be undone.`,
                              confirmLabel: 'Empty Trash',
                              destructive: true,
                            });
                            if (ok) emptyTrash();
                          })();
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '5px',
                          padding: '5px 10px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--surface)',
                          border: '1px solid var(--border)',
                          color: '#f87171',
                          fontSize: '12px',
                        }}
                      >
                        <Trash2 size={12} />
                        <span>Empty Trash</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {!isViewingVault && !selectedTag && selectedCollectionId && (() => {
                const childFolders = collections
                  .filter((c) => (c.parentId || null) === selectedCollectionId)
                  .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name));
                if (childFolders.length === 0) return null;
                return (
                  <div
                    aria-label="Subfolders"
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '8px',
                      padding: '8px 28px 2px 28px',
                    }}
                  >
                    {childFolders.map((folder) => {
                      const directCount = allBookmarks.filter(
                        (b) => !b.deletedAt && !b.isVault && !b.isArchived && b.collectionId === folder.id,
                      ).length;
                      return (
                        <button
                          key={folder.id}
                          type="button"
                          onClick={() => setSelectedCollectionId(folder.id)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '7px',
                            padding: '6px 11px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            color: 'var(--text-primary)',
                            fontSize: '12.5px',
                            fontWeight: 500,
                            cursor: 'pointer',
                          }}
                        >
                          <CollectionIcon
                            icon={folder.icon}
                            color={getCollectionColor(folder.name, folder.color)}
                            size={14}
                            dotSize={8}
                            fallback="folder"
                          />
                          <span>{folder.name}</span>
                          {directCount > 0 && (
                            <span
                              style={{
                                fontSize: '11px',
                                color: 'var(--text-muted)',
                                fontFamily: 'var(--font-mono)',
                              }}
                            >
                              {directCount}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })()}

              {hasDemoBookmarks && !isViewingVault && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    flexWrap: 'wrap',
                    padding: '10px 14px',
                    margin: '0 24px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface)',
                    border: '1px solid var(--border-hover)',
                    fontSize: '12px',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span>
                    Previewing <strong>demo bookmarks</strong> locally. Sign in to sync your own encrypted library.
                  </span>
                  <button
                    type="button"
                    onClick={() => clearDemoData()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '4px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface-hover)',
                      border: '1px solid var(--border-hover)',
                      color: 'var(--text-primary)',
                      fontSize: '11.5px',
                      fontWeight: 500,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <Trash2 size={12} />
                    <span>Clear Demo</span>
                  </button>
                </div>
              )}

              <BookmarkList />
            </>
          )}
        </main>
      </div>

      {/* All modals load strictly on demand inside ErrorBoundary + Suspense */}
      <ErrorBoundary variant="modal" resetKey={activeModal ?? ''} onDismiss={closeModal}>
        <Suspense fallback={null}>
          {activeModal === 'manage-account' && <ManageAccountModal />}
          {activeModal === 'settings' && <SettingsModal />}
          {activeModal === 'refresh-previews' && <RefreshPreviewsModal />}
          {activeModal === 'duplicates' && <DuplicatesModal />}
          {activeModal === 'command-palette' && <CommandPalette />}
          {activeModal === 'add' && <AddBookmarkModal />}
          {activeModal === 'key' && <KeyManagementModal />}
          {activeModal === 'audit' && <AuditLogModal />}
          {activeModal === 'extension' && <ExtensionManagerModal />}
          {activeModal === 'vault-pin' && <VaultPinModal />}
          {activeModal === 'vault-settings' && <VaultSettingsModal />}
          {activeModal === 'auth' && <AuthModal />}
          {activeModal === '2fa-settings' && <TwoFactorSettingsModal />}
          {MOSAICS_ENABLED && activeModal === 'create-mosaic' && <CreateMosaicModal />}
          {MOSAICS_ENABLED && activeModal === 'add-to-mosaic' && <AddToMosaicModal />}
          {activeModal === 'viewer' && <ItemViewerModal />}
          {ARCHIVE_ENABLED && activeModal === 'snapshot-viewer' && <SnapshotViewerModal />}
        </Suspense>
      </ErrorBoundary>

      {/* Undo toast for soft-deleted bookmarks */}
      {trashToast && (
        <div
          role="status"
          style={{
            position: 'fixed',
            bottom: '20px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 120,
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            padding: '10px 14px',
            borderRadius: 'var(--radius-md)',
            background: 'var(--surface-elevated)',
            border: '1px solid var(--border-hover)',
            boxShadow: 'var(--shadow-lg)',
            color: 'var(--text-primary)',
            fontSize: '12.5px',
          }}
        >
          <span>{trashToast.message}</span>
          <button
            type="button"
            onClick={undoDelete}
            style={{
              padding: '4px 10px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--accent)',
              color: 'var(--accent-contrast)',
              fontSize: '12px',
              fontWeight: 600,
            }}
          >
            Undo
          </button>
          <button
            type="button"
            onClick={dismissTrashToast}
            title="Dismiss"
            style={{ color: 'var(--text-muted)', display: 'flex', alignItems: 'center' }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <ConfirmDialogHost />
    </div>
  );
};
