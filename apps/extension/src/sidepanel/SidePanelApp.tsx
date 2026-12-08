import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Bookmark as BookmarkIcon,
  FolderPlus,
  Loader2,
  Lock,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Star,
  Unlock,
  User as UserIcon,
  X,
} from 'lucide-react';
import { fuzzyRankItems } from '@tessera/core';
import type { Bookmark, Collection } from '@tessera/schemas';

import { AccountMenu } from '../components/AccountMenu.js';
import { AuthPanel } from '../components/AuthPanel.js';
import { BookmarkCard } from '../components/BookmarkCard.js';
import { BookmarkForm } from '../components/BookmarkForm.js';
import { VaultGate } from '../components/VaultGate.js';
import { parseRuntimeMessage } from '../shared/bridge-protocol.js';
import { validateHttpUrl } from '../shared/url-match.js';
import { initExtensionStore, useExtensionStore } from '../shared/useExtensionStore.js';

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
  const deleteBookmark = useExtensionStore((s) => s.deleteBookmark);
  const addCollection = useExtensionStore((s) => s.addCollection);
  const lockVault = useExtensionStore((s) => s.lockVault);

  const [activeSection, setActiveSection] = useState<LibrarySection>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCollectionId, setSelectedCollectionId] = useState<string>('');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [drawer, setDrawer] = useState<DrawerState | null>(null);
  const [showNewCollectionForm, setShowNewCollectionForm] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);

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

    const handleStorageChanged = (): void => {
      void reloadFromExternalStorage();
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
          setCollectionError(null);
        } else if (searchQuery) {
          setSearchQuery('');
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [drawer, searchQuery, showAccountMenu, showNewCollectionForm]);

  const collectionById = useMemo(() => {
    const map = new Map<string, Collection>();
    for (const col of collections) {
      map.set(col.id, col);
    }
    return map;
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

  const visibleBookmarks = useMemo(() => {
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
      return [...facetFiltered].sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });
    }

    return fuzzyRankItems(facetFiltered, trimmedQuery, (item) =>
      [
        item.title,
        item.url,
        item.description ?? '',
        item.tags.join(' '),
        item.notes ?? '',
      ].join(' '),
    ).map((match) => match.item);
  }, [
    activeSection,
    bookmarks,
    isVaultUnlocked,
    searchQuery,
    selectedCollectionId,
    selectedTag,
  ]);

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

  const handleCopyUrl = useCallback((rawUrl: string): void => {
    const safeUrl = validateHttpUrl(rawUrl);
    if (!safeUrl) return;
    void navigator.clipboard?.writeText(safeUrl);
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
      setCollectionError('Collection name is required.');
      return;
    }
    setCollectionError(null);
    const result = await addCollection(trimmed);
    if (!result.success) {
      setCollectionError(result.error ?? 'Failed to create collection.');
      return;
    }
    if (result.collection) {
      setSelectedCollectionId(result.collection.id);
    }
    setNewCollectionName('');
    setShowNewCollectionForm(false);
  };

  if (!isInitialized) {
    return (
      <main className="sidepanel-shell sidepanel-centered">
        <Loader2 className="animate-spin" size={24} aria-hidden="true" />
        <p className="muted-text">Loading Tessera Library...</p>
      </main>
    );
  }

  if (!isAuthenticated) {
    return (
      <main className="sidepanel-shell">
        <AuthPanel />
      </main>
    );
  }

  const isVaultLockedView = activeSection === 'vault' && !isVaultUnlocked;
  const hasActiveFilters = Boolean(selectedCollectionId || selectedTag || searchQuery.trim());
  const displayError = actionError ?? syncError ?? storeError;

  return (
    <main className="sidepanel-shell">
      <header className="sidepanel-topbar">
        <div className="sidepanel-search-wrap">
          <Search size={15} className="sidepanel-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="sidepanel-search-input"
            placeholder="Search library... (/)"
            aria-label="Search bookmarks"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Clear search"
              onClick={() => setSearchQuery('')}
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="sidepanel-topbar-actions">
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => void performSync()}
            disabled={isSyncing}
            aria-label="Sync bookmarks"
            title="Sync with server"
          >
            <RefreshCw size={14} className={isSyncing ? 'animate-spin' : undefined} />
            <span>Sync</span>
            {pendingDeltasCount > 0 && (
              <span className="badge-count" aria-label={`${pendingDeltasCount} pending changes`}>
                {pendingDeltasCount}
              </span>
            )}
          </button>

          <button
            type="button"
            className="btn-primary btn-compact"
            onClick={handleSaveCurrentTab}
          >
            <Plus size={14} />
            <span>Save Tab</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            aria-label="Account menu"
            aria-expanded={showAccountMenu}
            onClick={() => setShowAccountMenu((prev) => !prev)}
          >
            <UserIcon size={16} />
          </button>
        </div>
      </header>

      {showAccountMenu && (
        <div className="sidepanel-popover">
          <AccountMenu />
        </div>
      )}

      <nav className="sidepanel-tabs" aria-label="Library sections">
        {SECTION_TABS.map((tab) => {
          const isActive = activeSection === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              className={`sidepanel-tab ${isActive ? 'is-active' : ''}`}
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
          <button
            type="button"
            className="btn-secondary btn-compact sidepanel-lock-btn"
            onClick={() => void lockVault()}
          >
            <Lock size={12} />
            <span>Lock</span>
          </button>
        )}
      </nav>

      {!isVaultLockedView && (
        <section className="sidepanel-filters" aria-label="Filters">
          <div className="sidepanel-filter-row">
            <select
              className="sidepanel-select"
              aria-label="Filter by collection"
              value={selectedCollectionId}
              onChange={(e) => setSelectedCollectionId(e.target.value)}
            >
              <option value="">All Collections</option>
              {collections.map((col) => (
                <option key={col.id} value={col.id}>
                  {col.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => {
                setShowNewCollectionForm((prev) => !prev);
                setCollectionError(null);
              }}
            >
              <FolderPlus size={13} />
              <span>+ Collection</span>
            </button>

            {hasActiveFilters && (
              <button
                type="button"
                className="btn-ghost btn-compact"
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

          {showNewCollectionForm && (
            <form className="sidepanel-inline-form" onSubmit={(e) => void handleCreateCollection(e)}>
              <input
                type="text"
                className="input-field"
                placeholder="New collection name"
                aria-label="New collection name"
                value={newCollectionName}
                onChange={(e) => setNewCollectionName(e.target.value)}
                autoFocus
              />
              <button type="submit" className="btn-primary btn-compact">
                Add
              </button>
              <button
                type="button"
                className="btn-ghost btn-compact"
                onClick={() => {
                  setShowNewCollectionForm(false);
                  setNewCollectionName('');
                  setCollectionError(null);
                }}
              >
                Cancel
              </button>
              {collectionError && <p className="error-text">{collectionError}</p>}
            </form>
          )}

          {availableTags.length > 0 && (
            <div className="sidepanel-tag-pills" role="list" aria-label="Filter by tag">
              {availableTags.map((tag) => {
                const isSelected = selectedTag === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    role="listitem"
                    className={`tag-pill ${isSelected ? 'is-active' : ''}`}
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
        <div className="banner-error" role="alert">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{displayError}</span>
        </div>
      )}

      {drawer && (
        <section className="sidepanel-drawer" aria-label={drawer.mode === 'edit' ? 'Edit bookmark' : 'Save bookmark'}>
          <div className="sidepanel-drawer-header">
            <h2>{drawer.mode === 'edit' ? 'Edit Bookmark' : 'Save Current Tab'}</h2>
            <button
              type="button"
              className="icon-btn"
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

      <section className="sidepanel-content" aria-label="Bookmark list">
        {isVaultLockedView ? (
          <VaultGate />
        ) : isLoading && visibleBookmarks.length === 0 ? (
          <div className="sidepanel-empty">
            <Loader2 className="animate-spin" size={22} aria-hidden="true" />
            <p className="muted-text">Loading bookmarks...</p>
          </div>
        ) : visibleBookmarks.length === 0 ? (
          <div className="sidepanel-empty">
            <BookmarkIcon size={24} aria-hidden="true" />
            <p className="muted-text">
              {hasActiveFilters
                ? 'No bookmarks match your current filters.'
                : activeSection === 'vault'
                  ? 'Your Private Vault is empty.'
                  : 'No bookmarks in this section yet.'}
            </p>
          </div>
        ) : (
          <div className="sidepanel-list">
            {visibleBookmarks.map((bookmark) => (
              <BookmarkCard
                key={bookmark.id}
                bookmark={bookmark}
                collection={
                  bookmark.collectionId
                    ? (collectionById.get(bookmark.collectionId) ?? null)
                    : null
                }
                onOpen={handleOpenBookmark}
                onCopy={handleCopyUrl}
                onToggleFavorite={(id) => void toggleFavorite(id)}
                onTogglePin={(id) => void togglePin(id)}
                onToggleArchive={(id) => void toggleArchive(id)}
                onEdit={(item) =>
                  setDrawer({
                    mode: 'edit',
                    editingBookmark: item,
                  })
                }
                onDelete={(id) => void deleteBookmark(id)}
                onSelectTag={(tag) => setSelectedTag((prev) => (prev === tag ? '' : tag))}
              />
            ))}
          </div>
        )}
      </section>
    </main>
  );
};
