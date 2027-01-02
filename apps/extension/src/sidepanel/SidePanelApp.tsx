import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Bookmark as BookmarkIcon,
  Copy,
  FolderPlus,
  ImagePlus,
  Loader2,
  Lock,
  Pencil,
  Pin,
  Plus,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  Unlock,
  User as UserIcon,
  X,
} from 'lucide-react';
import {
  SyncEventStream,
  buildCollectionTree,
  findDuplicateGroups,
  getCollectionDescendantIds,
  getCollectionSelectPrefix,
  searchBookmarksWithContent,
  type CollectionTreeNode,
} from '@tessera/core';
import type { Bookmark, Collection, UpdateBookmarkInput } from '@tessera/schemas';

import { AccountMenu } from '../components/AccountMenu.js';
import { AuthPanel } from '../components/AuthPanel.js';
import { BookmarkCard } from '../components/BookmarkCard.js';
import { BookmarkForm } from '../components/BookmarkForm.js';
import { CollectionIconPicker } from '../components/CollectionIcon.js';
import { DuplicateMergePanel } from '../components/DuplicateMergePanel.js';
import { MetadataBackfillPanel } from '../components/MetadataBackfillPanel.js';
import { ReaderPanel } from '../components/ReaderPanel.js';
import { VaultGate } from '../components/VaultGate.js';
import { VaultSecurityPanel } from '../components/VaultSecurityPanel.js';
import { parseRuntimeMessage } from '../shared/bridge-protocol.js';
import {
  bookmarkNeedsMetadataBackfill,
  type BackfillProgress,
} from '../shared/metadata-backfill.js';
import { validateHttpUrl } from '../shared/url-match.js';
import {
  getExtensionAuthToken,
  getExtensionSyncCursor,
  initExtensionStore,
  useExtensionStore,
} from '../shared/useExtensionStore.js';
import { VAULT_SESSION_STORAGE_KEY } from '../shared/vault-bridge.js';

type LibrarySection = 'all' | 'favorites' | 'pinned' | 'archived' | 'vault';

interface DrawerState {
  mode: 'create' | 'edit';
  initialUrl?: string;
  initialTitle?: string;
  editingBookmark?: Bookmark | null;
}

const SECTION_TABS: ReadonlyArray<{
  id: LibrarySection;
  label: string;
}> = [
  { id: 'all', label: 'All' },
  { id: 'favorites', label: 'Favorites' },
  { id: 'pinned', label: 'Pinned' },
  { id: 'archived', label: 'Archived' },
  { id: 'vault', label: 'Vault' },
];

export const SidePanelApp: React.FC = () => {
  const isInitialized = useExtensionStore((s) => s.isInitialized);
  const isAuthenticated = useExtensionStore((s) => s.isAuthenticated);
  const isLoading = useExtensionStore((s) => s.isLoading);
  const isSyncing = useExtensionStore((s) => s.isSyncing);
  const syncError = useExtensionStore((s) => s.syncError);
  const storeError = useExtensionStore((s) => s.error);
  const pendingDeltasCount = useExtensionStore((s) => s.pendingDeltasCount);
  const bookmarks = useExtensionStore((s) => s.bookmarks);
  const collections = useExtensionStore((s) => s.collections);
  const tags = useExtensionStore((s) => s.tags);
  const isVaultUnlocked = useExtensionStore((s) => s.isVaultUnlocked);

  const checkSession = useExtensionStore((s) => s.checkSession);
  const performSync = useExtensionStore((s) => s.performSync);
  const reloadFromExternalStorage = useExtensionStore((s) => s.reloadFromExternalStorage);
  const toggleFavorite = useExtensionStore((s) => s.toggleFavorite);
  const togglePin = useExtensionStore((s) => s.togglePin);
  const toggleArchive = useExtensionStore((s) => s.toggleArchive);
  const updateBookmark = useExtensionStore((s) => s.updateBookmark);
  const deleteBookmark = useExtensionStore((s) => s.deleteBookmark);
  const addCollection = useExtensionStore((s) => s.addCollection);
  const updateCollection = useExtensionStore((s) => s.updateCollection);
  const deleteCollection = useExtensionStore((s) => s.deleteCollection);
  const mergeDuplicateBookmarks = useExtensionStore((s) => s.mergeDuplicateBookmarks);
  const lockVault = useExtensionStore((s) => s.lockVault);

  const [activeSection, setActiveSection] = useState<LibrarySection>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCollectionId, setSelectedCollectionId] = useState<string>('');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [drawer, setDrawer] = useState<DrawerState | null>(null);
  const [showNewCollectionForm, setShowNewCollectionForm] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [newCollectionParentId, setNewCollectionParentId] = useState('');
  const [newCollectionIcon, setNewCollectionIcon] = useState('');
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [showEditCollectionForm, setShowEditCollectionForm] = useState(false);
  const [editCollectionName, setEditCollectionName] = useState('');
  const [editCollectionParentId, setEditCollectionParentId] = useState('');
  const [editCollectionIcon, setEditCollectionIcon] = useState('');
  const [editCollectionError, setEditCollectionError] = useState<string | null>(null);
  const [confirmDeleteCollection, setConfirmDeleteCollection] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [readerBookmarkId, setReaderBookmarkId] = useState<string | null>(null);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [showBackfill, setShowBackfill] = useState(false);
  const [showVaultSecurity, setShowVaultSecurity] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(60);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const serverUrl = useExtensionStore((s) => s.serverUrl);

  // Realtime SSE invalidations while the side panel is open and authenticated.
  useEffect(() => {
    if (!isInitialized || !isAuthenticated) return;

    const stream = new SyncEventStream({
      getServerUrl: () => serverUrl,
      getAuthToken: () => getExtensionAuthToken(),
      getCursor: () => getExtensionSyncCursor(),
      onSeqAdvanced: () => {
        void performSync();
      },
    });
    stream.start();

    const handleReconnect = (): void => {
      if (document.visibilityState === 'visible') {
        void performSync();
        stream.reconnectNow();
      }
    };

    window.addEventListener('online', handleReconnect);
    document.addEventListener('visibilitychange', handleReconnect);

    return () => {
      window.removeEventListener('online', handleReconnect);
      document.removeEventListener('visibilitychange', handleReconnect);
      stream.stop();
    };
  }, [isAuthenticated, isInitialized, performSync, serverUrl]);

  useEffect(() => {
    let isMounted = true;

    const bootstrap = async (): Promise<void> => {
      await initExtensionStore();
      if (!isMounted) return;
      const sessionResult = await checkSession();
      if (!isMounted) return;
      if (sessionResult.success) {
        await performSync();
      }
    };

    void bootstrap();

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
      isMounted = false;
      if (typeof chrome !== 'undefined') {
        chrome.storage?.onChanged?.removeListener(handleStorageChanged);
        chrome.runtime?.onMessage?.removeListener(handleRuntimeMessage);
      }
    };
  }, [checkSession, performSync, reloadFromExternalStorage]);

  useEffect(() => {
    if (!isAuthenticated) {
      setDrawer(null);
      setShowAccountMenu(false);
      setShowNewCollectionForm(false);
      setNewCollectionName('');
      setNewCollectionParentId('');
      setNewCollectionIcon('');
      setCollectionError(null);
      setShowEditCollectionForm(false);
      setEditCollectionName('');
      setEditCollectionParentId('');
      setEditCollectionIcon('');
      setEditCollectionError(null);
      setConfirmDeleteCollection(false);
      setActionError(null);
      setReaderBookmarkId(null);
      setShowDuplicates(false);
      setShowBackfill(false);
      setShowVaultSecurity(false);
      return;
    }

    if (!isVaultUnlocked && (drawer?.editingBookmark?.isVault || activeSection === 'vault')) {
      setDrawer(null);
    }
    if (!isVaultUnlocked || activeSection !== 'vault') {
      setShowVaultSecurity(false);
    }
    if (readerBookmarkId) {
      const readerTarget = bookmarks.find((item) => item.id === readerBookmarkId);
      if (!readerTarget || (readerTarget.isVault && !isVaultUnlocked)) {
        setReaderBookmarkId(null);
      }
    }
  }, [activeSection, bookmarks, drawer, isAuthenticated, isVaultUnlocked, readerBookmarkId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable);

      if (event.key === '/' && !isEditable && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (event.key === 'Escape') {
        if (drawer) {
          setDrawer(null);
        } else if (showAccountMenu) {
          setShowAccountMenu(false);
        } else if (showNewCollectionForm) {
          setShowNewCollectionForm(false);
          setNewCollectionName('');
          setNewCollectionParentId('');
          setNewCollectionIcon('');
          setCollectionError(null);
        } else if (showEditCollectionForm) {
          setShowEditCollectionForm(false);
          setEditCollectionName('');
          setEditCollectionParentId('');
          setEditCollectionIcon('');
          setEditCollectionError(null);
          setConfirmDeleteCollection(false);
        } else if (readerBookmarkId) {
          setReaderBookmarkId(null);
        } else if (showVaultSecurity) {
          setShowVaultSecurity(false);
        } else if (showDuplicates) {
          setShowDuplicates(false);
        } else if (showBackfill) {
          setShowBackfill(false);
        } else if (searchQuery) {
          setSearchQuery('');
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    drawer,
    readerBookmarkId,
    searchQuery,
    showAccountMenu,
    showDuplicates,
    showNewCollectionForm,
    showVaultSecurity,
  ]);

  const collectionById = useMemo(() => {
    const map = new Map<string, Collection>();
    for (const col of collections) {
      map.set(col.id, col);
    }
    return map;
  }, [collections]);

  const flatCollectionOptions = useMemo(() => {
    const flat: CollectionTreeNode[] = [];
    const visit = (nodes: CollectionTreeNode[]) => {
      for (const node of nodes) {
        flat.push(node);
        visit(node.children);
      }
    };
    visit(buildCollectionTree(collections));
    return flat;
  }, [collections]);

  const availableTags = useMemo(() => {
    const tagSet = new Set<string>();
    for (const t of tags) {
      if (t.name) tagSet.add(t.name);
    }
    for (const b of bookmarks) {
      if (b.isVault && !isVaultUnlocked) continue;
      for (const tag of b.tags) {
        if (tag) tagSet.add(tag);
      }
    }
    return Array.from(tagSet).sort((a, b) => a.localeCompare(b));
  }, [bookmarks, isVaultUnlocked, tags]);

  const visibleMatches = useMemo(() => {
    if (activeSection === 'vault' && !isVaultUnlocked) {
      return [];
    }

    const sectionFiltered = bookmarks.filter((bookmark) => {
      if (activeSection === 'vault') {
        return bookmark.isVault;
      }
      if (bookmark.isVault) {
        return false;
      }
      switch (activeSection) {
        case 'favorites':
          return bookmark.isFavorite && !bookmark.isArchived;
        case 'pinned':
          return bookmark.isPinned && !bookmark.isArchived;
        case 'archived':
          return bookmark.isArchived;
        case 'all':
        default:
          return !bookmark.isArchived;
      }
    });

    const facetFiltered = sectionFiltered.filter((bookmark) => {
      if (selectedCollectionId && bookmark.collectionId !== selectedCollectionId) {
        return false;
      }
      if (selectedTag && !bookmark.tags.includes(selectedTag)) {
        return false;
      }
      return true;
    });

    const trimmedQuery = searchQuery.trim();
    if (!trimmedQuery) {
      return [...facetFiltered]
        .sort((a, b) => {
          if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
          return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
        })
        .map((bookmark) => ({
          bookmark,
          snippet: null as string | null,
          matchedIn: [] as string[],
        }));
    }

    return searchBookmarksWithContent(facetFiltered, trimmedQuery).map((match) => ({
      bookmark: match.bookmark,
      snippet: match.snippet,
      matchedIn: match.matchedIn,
    }));
  }, [
    activeSection,
    bookmarks,
    isVaultUnlocked,
    searchQuery,
    selectedCollectionId,
    selectedTag,
  ]);

  useEffect(() => {
    setVisibleLimit(60);
  }, [activeSection, selectedCollectionId, selectedTag, searchQuery]);

  const duplicateGroups = useMemo(
    () => (showDuplicates ? findDuplicateGroups(bookmarks, { isVaultUnlocked }) : []),
    [bookmarks, isVaultUnlocked, showDuplicates],
  );

  const backfillCandidates = useMemo(
    () => visibleMatches.map((m) => m.bookmark).filter(bookmarkNeedsMetadataBackfill),
    [visibleMatches],
  );

  const readerBookmark = useMemo(() => {
    if (!readerBookmarkId) return null;
    const target = bookmarks.find((bookmark) => bookmark.id === readerBookmarkId) ?? null;
    if (!target) return null;
    if (target.isVault && !isVaultUnlocked) return null;
    return target;
  }, [bookmarks, isVaultUnlocked, readerBookmarkId]);

  const handleOpenBookmark = useCallback((rawUrl: string): void => {
    const safeUrl = validateHttpUrl(rawUrl);
    if (!safeUrl) {
      setActionError('Blocked unsafe or invalid bookmark URL.');
      return;
    }
    setActionError(null);
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      chrome.tabs.create({ url: safeUrl });
    } else {
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
    }
  }, []);

  const handleSaveCurrentTab = useCallback((): void => {
    setActionError(null);
    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = tabs[0];
        const safeUrl = tab?.url ? validateHttpUrl(tab.url) : null;
        setDrawer({
          mode: 'create',
          initialUrl: safeUrl ?? '',
          initialTitle: tab?.title ?? '',
          editingBookmark: null,
        });
      });
    } else {
      setDrawer({
        mode: 'create',
        initialUrl: '',
        initialTitle: '',
        editingBookmark: null,
      });
    }
  }, []);

  const handleCreateCollection = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = newCollectionName.trim();
    if (!trimmed) {
      setCollectionError('Folder name is required.');
      return;
    }
    setCollectionError(null);
    const result = await addCollection(
      trimmed,
      undefined,
      newCollectionParentId || null,
      undefined,
      newCollectionIcon || undefined,
    );
    if (!result.success) {
      setCollectionError(result.error ?? 'Failed to create collection.');
      return;
    }
    if (result.collection) {
      setSelectedCollectionId(result.collection.id);
    }
    setNewCollectionName('');
    setNewCollectionParentId('');
    setNewCollectionIcon('');
    setShowNewCollectionForm(false);
  };

  const selectedCollection = useMemo(
    () => (selectedCollectionId ? collections.find((c) => c.id === selectedCollectionId) ?? null : null),
    [collections, selectedCollectionId],
  );

  const editParentOptions = useMemo(() => {
    if (!selectedCollectionId) return flatCollectionOptions;
    const blocked = new Set(getCollectionDescendantIds(collections, selectedCollectionId));
    blocked.add(selectedCollectionId);
    return flatCollectionOptions.filter(({ collection: col }) => !blocked.has(col.id));
  }, [collections, flatCollectionOptions, selectedCollectionId]);

  const handleOpenEditCollection = (): void => {
    if (!selectedCollection) return;
    if (showEditCollectionForm) {
      setShowEditCollectionForm(false);
      setEditCollectionError(null);
      setConfirmDeleteCollection(false);
      return;
    }
    setShowNewCollectionForm(false);
    setEditCollectionName(selectedCollection.name);
    setEditCollectionParentId(selectedCollection.parentId ?? '');
    setEditCollectionIcon(selectedCollection.icon ?? '');
    setEditCollectionError(null);
    setConfirmDeleteCollection(false);
    setShowEditCollectionForm(true);
  };

  const handleSaveEditCollection = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!selectedCollection) return;
    const trimmed = editCollectionName.trim();
    if (!trimmed) {
      setEditCollectionError('Folder name is required.');
      return;
    }
    setEditCollectionError(null);
    const result = await updateCollection(selectedCollection.id, {
      name: trimmed,
      parentId: editCollectionParentId || null,
      icon: editCollectionIcon || null,
    });
    if (!result.success) {
      setEditCollectionError(result.error ?? 'Failed to update collection.');
      return;
    }
    setShowEditCollectionForm(false);
    setConfirmDeleteCollection(false);
  };

  const handleDeleteSelectedCollection = async (): Promise<void> => {
    if (!selectedCollection) return;
    if (!confirmDeleteCollection) {
      setConfirmDeleteCollection(true);
      return;
    }
    const result = await deleteCollection(selectedCollection.id);
    if (!result.success) {
      setEditCollectionError(result.error ?? 'Failed to delete folder.');
      setConfirmDeleteCollection(false);
      return;
    }
    setSelectedCollectionId('');
    setShowEditCollectionForm(false);
    setConfirmDeleteCollection(false);
    setEditCollectionError(null);
  };

  const handleToggleFavorite = useCallback(
    async (id: string): Promise<void> => {
      const res = await toggleFavorite(id);
      if (!res.success) {
        setActionError(res.error ?? 'Failed to update favorite status.');
      } else {
        setActionError(null);
      }
    },
    [toggleFavorite],
  );

  const handleTogglePin = useCallback(
    async (id: string): Promise<void> => {
      const res = await togglePin(id);
      if (!res.success) {
        setActionError(res.error ?? 'Failed to update pin status.');
      } else {
        setActionError(null);
      }
    },
    [togglePin],
  );

  const handleToggleArchive = useCallback(
    async (id: string): Promise<void> => {
      const res = await toggleArchive(id);
      if (!res.success) {
        setActionError(res.error ?? 'Failed to update archive status.');
      } else {
        setActionError(null);
      }
    },
    [toggleArchive],
  );

  const handleDeleteBookmark = useCallback(
    async (id: string): Promise<void> => {
      const res = await deleteBookmark(id);
      if (!res.success) {
        setActionError(res.error ?? 'Failed to delete bookmark.');
      } else {
        setActionError(null);
      }
    },
    [deleteBookmark],
  );

  const handleMergeDuplicates = useCallback(
    async (
      primaryId: string,
      duplicateIds: string[],
    ): Promise<{ success: boolean; error?: string }> => {
      const res = await mergeDuplicateBookmarks(primaryId, duplicateIds);
      if (!res.success) {
        return { success: false, error: res.error ?? 'Failed to merge duplicate bookmarks.' };
      }
      setActionError(null);
      return { success: true };
    },
    [mergeDuplicateBookmarks],
  );

  const handleApplyBackfillPatch = useCallback(
    async (
      bookmark: Bookmark,
      patch: UpdateBookmarkInput,
    ): Promise<{ success: boolean; error?: string }> => {
      const res = await updateBookmark(bookmark.id, patch, { skipSync: true });
      if (!res.success) {
        return { success: false, error: res.error ?? 'Failed to update bookmark metadata.' };
      }
      return { success: true };
    },
    [updateBookmark],
  );

  const handleBackfillComplete = useCallback(
    async (summary: BackfillProgress): Promise<void> => {
      if (summary.updated > 0 && isAuthenticated) {
        await performSync(false);
      }
    },
    [isAuthenticated, performSync],
  );

  if (!isInitialized) {
    return (
      <main className="tessera-panel-shell tessera-sidepanel-centered">
        <Loader2 className="animate-spin" size={24} aria-hidden="true" />
        <p className="tessera-sidepanel-muted">Loading Tessera Library...</p>
      </main>
    );
  }

  if (!isAuthenticated) {
    return (
      <main className="tessera-panel-shell">
        <AuthPanel />
      </main>
    );
  }

  const isVaultLockedView = activeSection === 'vault' && !isVaultUnlocked;
  const hasActiveFilters = Boolean(selectedCollectionId || selectedTag || searchQuery.trim());
  const displayError = actionError ?? syncError ?? storeError;
  const canRenderDrawer =
    drawer !== null &&
    (isVaultUnlocked || (!drawer.editingBookmark?.isVault && activeSection !== 'vault'));

  return (
    <main className="tessera-panel-shell">
      <header className="tessera-sidepanel-topbar">
        <div className="tessera-sidepanel-search-wrap">
          <Search size={15} className="tessera-sidepanel-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="tessera-input tessera-sidepanel-search-input"
            placeholder="Search library... (/)"
            aria-label="Search bookmarks"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="tessera-btn-icon tessera-sidepanel-search-clear"
              aria-label="Clear search"
              onClick={() => setSearchQuery('')}
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="tessera-sidepanel-topbar-actions">
          <button
            type="button"
            className="tessera-btn tessera-btn-secondary tessera-btn-compact"
            onClick={() => void performSync()}
            disabled={isSyncing}
            aria-label="Sync bookmarks"
            title={
              isSyncing
                ? 'Syncing with server...'
                : pendingDeltasCount > 0
                  ? `${pendingDeltasCount} pending changes — click to sync`
                  : 'Sync with server'
            }
          >
            <span
              aria-hidden="true"
              className={isSyncing ? 'sync-indicator-dot is-active' : 'sync-indicator-dot'}
              style={{
                background: isSyncing
                  ? '#22c55e'
                  : pendingDeltasCount > 0
                    ? '#f59e0b'
                    : 'var(--text-muted)',
                boxShadow: isSyncing ? '0 0 8px rgba(34, 197, 94, 0.75)' : 'none',
              }}
            />
            <span>Sync</span>
            {pendingDeltasCount > 0 && (
              <span className="tessera-badge" aria-label={`${pendingDeltasCount} pending changes`}>
                {pendingDeltasCount}
              </span>
            )}
          </button>

          <button
            type="button"
            className="tessera-btn tessera-btn-primary tessera-btn-compact"
            onClick={handleSaveCurrentTab}
            disabled={activeSection === 'vault' && !isVaultUnlocked}
            title={
              activeSection === 'vault' && !isVaultUnlocked
                ? 'Unlock Vault to save into Vault'
                : 'Save current tab'
            }
          >
            <Plus size={14} />
            <span>Save Tab</span>
          </button>

          <button
            type="button"
            className="tessera-btn-icon"
            aria-label="Account menu"
            aria-expanded={showAccountMenu}
            onClick={() => setShowAccountMenu((prev) => !prev)}
          >
            <UserIcon size={16} />
          </button>
        </div>
      </header>

      {showAccountMenu && (
        <div className="tessera-sidepanel-popover">
          <AccountMenu onSignedOut={() => setShowAccountMenu(false)} />
        </div>
      )}

      <nav className="tessera-sidepanel-tabs" aria-label="Library sections">
        {SECTION_TABS.map((tab) => {
          const isActive = activeSection === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              className={`tessera-sidepanel-tab ${isActive ? 'is-active' : ''}`}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => setActiveSection(tab.id)}
            >
              {tab.id === 'favorites' && <Star size={13} aria-hidden="true" />}
              {tab.id === 'pinned' && <Pin size={13} aria-hidden="true" />}
              {tab.id === 'archived' && <Archive size={13} aria-hidden="true" />}
              {tab.id === 'vault' &&
                (isVaultUnlocked ? (
                  <Unlock size={13} aria-hidden="true" />
                ) : (
                  <Lock size={13} aria-hidden="true" />
                ))}
              <span>{tab.label}</span>
            </button>
          );
        })}

        {activeSection === 'vault' && isVaultUnlocked && (
          <>
            <button
              type="button"
              className="tessera-btn tessera-btn-secondary tessera-btn-compact tessera-sidepanel-lock-btn"
              aria-expanded={showVaultSecurity}
              onClick={() => setShowVaultSecurity((prev) => !prev)}
              title="Passkey unlock and recovery kit"
            >
              <ShieldCheck size={12} />
              <span>Security</span>
            </button>
            <button
              type="button"
              className="tessera-btn tessera-btn-secondary tessera-btn-compact tessera-sidepanel-lock-btn"
              onClick={() => {
                setShowVaultSecurity(false);
                setReaderBookmarkId(null);
                void lockVault();
              }}
            >
              <Lock size={12} />
              <span>Lock</span>
            </button>
          </>
        )}
      </nav>

      {!isVaultLockedView && (
        <section className="tessera-sidepanel-filters" aria-label="Filters">
          <div className="tessera-sidepanel-filter-row">
            <select
              className="tessera-select"
              aria-label="Filter by collection"
              value={selectedCollectionId}
              onChange={(e) => {
                setSelectedCollectionId(e.target.value);
                setShowEditCollectionForm(false);
                setConfirmDeleteCollection(false);
                setEditCollectionError(null);
              }}
            >
              <option value="">All Folders</option>
              {flatCollectionOptions.map(({ collection: col, depth }) => (
                <option key={col.id} value={col.id}>
                  {`${'\u00A0\u00A0'.repeat(depth)}${depth > 0 ? '↳ ' : ''}${getCollectionSelectPrefix(col.icon)}${col.name}`}
                </option>
              ))}
            </select>

            {selectedCollection && (
              <button
                type="button"
                className="tessera-btn tessera-btn-secondary tessera-btn-compact"
                aria-label={`Edit folder ${selectedCollection.name}`}
                aria-expanded={showEditCollectionForm}
                title="Edit folder (rename, icon, parent, delete)"
                onClick={handleOpenEditCollection}
              >
                <Pencil size={13} />
              </button>
            )}

            <button
              type="button"
              className="tessera-btn tessera-btn-secondary tessera-btn-compact"
              onClick={() => {
                setShowEditCollectionForm(false);
                setConfirmDeleteCollection(false);
                setShowNewCollectionForm((prev) => {
                  const next = !prev;
                  if (next) {
                    setNewCollectionParentId(selectedCollectionId);
                  }
                  return next;
                });
                setCollectionError(null);
              }}
            >
              <FolderPlus size={13} />
              <span>+ Collection</span>
            </button>

            <button
              type="button"
              className="tessera-btn tessera-btn-secondary tessera-btn-compact"
              aria-expanded={showDuplicates}
              onClick={() => {
                setShowBackfill(false);
                setShowDuplicates((prev) => !prev);
              }}
              title="Find and merge duplicate bookmarks"
            >
              <Copy size={13} />
              <span>
                Duplicates
                {duplicateGroups.length > 0 ? ` (${duplicateGroups.length})` : ''}
              </span>
            </button>

            <button
              type="button"
              className="tessera-btn tessera-btn-secondary tessera-btn-compact"
              aria-expanded={showBackfill}
              onClick={() => {
                setShowDuplicates(false);
                setShowBackfill((prev) => !prev);
              }}
              title="Refresh missing descriptions, preview images, and icons locally"
            >
              <ImagePlus size={13} />
              <span>
                Previews
                {backfillCandidates.length > 0 ? ` (${backfillCandidates.length})` : ''}
              </span>
            </button>

            {hasActiveFilters && (
              <button
                type="button"
                className="tessera-btn tessera-btn-ghost tessera-btn-compact"
                onClick={() => {
                  setSelectedCollectionId('');
                  setSelectedTag('');
                  setSearchQuery('');
                }}
              >
                <X size={12} />
                <span>Clear</span>
              </button>
            )}
          </div>

          {showEditCollectionForm && selectedCollection && (
            <form
              className="tessera-sidepanel-inline-form"
              style={{ flexDirection: 'column', alignItems: 'stretch', gap: '6px' }}
              onSubmit={(e) => void handleSaveEditCollection(e)}
            >
              <div style={{ display: 'flex', gap: '6px' }}>
                <input
                  type="text"
                  className="tessera-input"
                  placeholder="Folder name"
                  aria-label="Edit folder name"
                  value={editCollectionName}
                  onChange={(e) => setEditCollectionName(e.target.value)}
                  autoFocus
                />
                <button type="submit" className="tessera-btn tessera-btn-primary tessera-btn-compact">
                  Save
                </button>
                <button
                  type="button"
                  className="tessera-btn tessera-btn-ghost tessera-btn-compact"
                  onClick={() => {
                    setShowEditCollectionForm(false);
                    setEditCollectionError(null);
                    setConfirmDeleteCollection(false);
                  }}
                >
                  Cancel
                </button>
              </div>
              <select
                className="tessera-select"
                aria-label="Edit parent folder"
                value={editCollectionParentId}
                onChange={(e) => setEditCollectionParentId(e.target.value)}
              >
                <option value="">Top-level folder</option>
                {editParentOptions.map(({ collection: col, depth }) => (
                  <option key={col.id} value={col.id}>
                    {`${'\u00A0\u00A0'.repeat(depth)}${depth > 0 ? '↳ ' : ''}${getCollectionSelectPrefix(col.icon)}${col.name}`}
                  </option>
                ))}
              </select>
              <CollectionIconPicker
                value={editCollectionIcon}
                onChange={setEditCollectionIcon}
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                <button
                  type="button"
                  className="tessera-btn tessera-btn-ghost tessera-btn-compact"
                  style={{ color: 'var(--danger-text)' }}
                  onClick={() => void handleDeleteSelectedCollection()}
                >
                  <Trash2 size={12} />
                  <span>{confirmDeleteCollection ? 'Confirm Delete' : 'Delete Folder'}</span>
                </button>
                {confirmDeleteCollection && (
                  <button
                    type="button"
                    className="tessera-btn tessera-btn-ghost tessera-btn-compact"
                    onClick={() => setConfirmDeleteCollection(false)}
                  >
                    Keep
                  </button>
                )}
              </div>
              {editCollectionError && (
                <div className="tessera-alert tessera-alert-danger" role="alert">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{editCollectionError}</span>
                </div>
              )}
            </form>
          )}

          {showNewCollectionForm && (
            <form
              className="tessera-sidepanel-inline-form"
              style={{ flexDirection: 'column', alignItems: 'stretch', gap: '6px' }}
              onSubmit={(e) => void handleCreateCollection(e)}
            >
              <div style={{ display: 'flex', gap: '6px' }}>
                <input
                  type="text"
                  className="tessera-input"
                  placeholder={newCollectionParentId ? 'New subfolder name' : 'New folder name'}
                  aria-label="New folder name"
                  value={newCollectionName}
                  onChange={(e) => setNewCollectionName(e.target.value)}
                  autoFocus
                />
                <button type="submit" className="tessera-btn tessera-btn-primary tessera-btn-compact">
                  Add
                </button>
                <button
                  type="button"
                  className="tessera-btn tessera-btn-ghost tessera-btn-compact"
                  onClick={() => {
                    setShowNewCollectionForm(false);
                    setNewCollectionName('');
                    setNewCollectionParentId('');
                    setNewCollectionIcon('');
                    setCollectionError(null);
                  }}
                >
                  Cancel
                </button>
              </div>
              <select
                className="tessera-select"
                aria-label="Parent folder"
                value={newCollectionParentId}
                onChange={(e) => setNewCollectionParentId(e.target.value)}
              >
                <option value="">Top-level folder</option>
                {flatCollectionOptions.map(({ collection: col, depth }) => (
                  <option key={col.id} value={col.id}>
                    {`${'\u00A0\u00A0'.repeat(depth)}${depth > 0 ? '↳ ' : ''}${getCollectionSelectPrefix(col.icon)}${col.name}`}
                  </option>
                ))}
              </select>
              <CollectionIconPicker
                value={newCollectionIcon}
                onChange={setNewCollectionIcon}
              />
              {collectionError && (
                <div className="tessera-alert tessera-alert-danger" role="alert">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{collectionError}</span>
                </div>
              )}
            </form>
          )}

          {availableTags.length > 0 && (
            <div className="tessera-sidepanel-tag-pills" role="list" aria-label="Filter by tag">
              {availableTags.map((tag) => {
                const isSelected = selectedTag === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    role="listitem"
                    className={`tessera-tag-pill ${isSelected ? 'is-active' : ''}`}
                    onClick={() => setSelectedTag(isSelected ? '' : tag)}
                  >
                    #{tag}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {displayError && (
        <div className="tessera-sidepanel-alert-wrap">
          <div className="tessera-alert tessera-alert-danger" role="alert">
            <AlertCircle size={15} aria-hidden="true" />
            <span>{displayError}</span>
          </div>
        </div>
      )}

      {activeSection === 'vault' && isVaultUnlocked && showVaultSecurity && (
        <VaultSecurityPanel onClose={() => setShowVaultSecurity(false)} />
      )}

      {showDuplicates && !isVaultLockedView && (
        <section className="tessera-sidepanel-drawer" aria-label="Duplicate bookmarks">
          <DuplicateMergePanel
            groups={duplicateGroups}
            onMerge={handleMergeDuplicates}
            onClose={() => setShowDuplicates(false)}
          />
        </section>
      )}

      {showBackfill && !isVaultLockedView && (
        <section className="tessera-sidepanel-drawer" aria-label="Refresh missing previews">
          <MetadataBackfillPanel
            candidates={backfillCandidates}
            onApplyPatch={handleApplyBackfillPatch}
            onComplete={handleBackfillComplete}
            onClose={() => setShowBackfill(false)}
          />
        </section>
      )}

      {readerBookmark && (
        <section
          className="tessera-sidepanel-drawer"
          style={{ padding: 0 }}
          aria-label="Reader mode"
        >
          <ReaderPanel bookmark={readerBookmark} onClose={() => setReaderBookmarkId(null)} />
        </section>
      )}

      {canRenderDrawer && (
        <section
          className="tessera-sidepanel-drawer"
          aria-label={drawer.mode === 'edit' ? 'Edit bookmark' : 'Save bookmark'}
        >
          <div className="tessera-sidepanel-drawer-header">
            <h2>{drawer.mode === 'edit' ? 'Edit Bookmark' : 'Save Current Tab'}</h2>
            <button
              type="button"
              className="tessera-btn-icon"
              aria-label="Close drawer"
              onClick={() => setDrawer(null)}
            >
              <X size={16} />
            </button>
          </div>
          <BookmarkForm
            initialUrl={drawer.initialUrl}
            initialTitle={drawer.initialTitle}
            editingBookmark={drawer.editingBookmark ?? null}
            defaultIsVault={activeSection === 'vault'}
            onSaved={() => setDrawer(null)}
            onCancel={() => setDrawer(null)}
            onRequestVaultUnlock={() => {
              setDrawer(null);
              setActiveSection('vault');
            }}
          />
        </section>
      )}

      <section className="tessera-sidepanel-content" aria-label="Bookmark list">
        {isVaultLockedView ? (
          <VaultGate />
        ) : isLoading && visibleMatches.length === 0 ? (
          <div className="tessera-sidepanel-empty">
            <Loader2 className="animate-spin" size={22} aria-hidden="true" />
            <p className="tessera-sidepanel-muted">Loading bookmarks...</p>
          </div>
        ) : visibleMatches.length === 0 ? (
          <div className="tessera-sidepanel-empty">
            <BookmarkIcon size={24} aria-hidden="true" />
            <p className="tessera-sidepanel-muted">
              {hasActiveFilters
                ? 'No bookmarks match your current filters.'
                : activeSection === 'vault'
                  ? 'Your Private Vault is empty.'
                  : 'No bookmarks in this section yet.'}
            </p>
          </div>
        ) : (
          <div className="tessera-sidepanel-list">
            {visibleMatches.slice(0, visibleLimit).map(({ bookmark, snippet, matchedIn }) => (
              <BookmarkCard
                key={bookmark.id}
                bookmark={bookmark}
                collection={
                  bookmark.collectionId
                    ? (collectionById.get(bookmark.collectionId) ?? null)
                    : null
                }
                onOpen={handleOpenBookmark}
                onOpenReader={(id) => setReaderBookmarkId(id)}
                onToggleFavorite={(id) => void handleToggleFavorite(id)}
                onTogglePin={(id) => void handleTogglePin(id)}
                onToggleArchive={(id) => void handleToggleArchive(id)}
                onEdit={(item) =>
                  setDrawer({
                    mode: 'edit',
                    editingBookmark: item,
                  })
                }
                onDelete={(id) => void handleDeleteBookmark(id)}
                onSelectTag={(tag) => setSelectedTag((prev) => (prev === tag ? '' : tag))}
                searchSnippet={snippet}
                searchMatchedIn={matchedIn}
              />
            ))}
            {visibleMatches.length > visibleLimit && (
              <button
                type="button"
                className="tessera-ext-btn tessera-ext-btn-secondary"
                style={{ width: '100%', justifyContent: 'center', marginTop: '4px' }}
                onClick={() => setVisibleLimit((prev) => prev + 60)}
              >
                Load more ({visibleMatches.length - visibleLimit} remaining)
              </button>
            )}
          </div>
        )}
      </section>
    </main>
  );
};
