import React, { useEffect, useState } from 'react';
import { confirmAction } from './ConfirmDialog.js';
import {
  Bookmark as BookmarkIcon,
  Archive,
  Folder,
  Tag as TagIcon,
  Plus,
  Pencil,
  Lock,
  Unlock,
  Radio,
  Rss,
  ChevronDown,
  ChevronRight,
  Trash2,
  Share2,
  MoreHorizontal,
  X,
} from 'lucide-react';
import type { Bookmark, Collection, CollectionFolderKind, Tag } from '@tessera/schemas';
import {
  buildCollectionTree,
  getCollectionColor,
  type CollectionTreeNode,
} from '@tessera/core';
import { CollectionIcon } from './CollectionIcon.js';
import { CollectionEditorModal } from './CollectionEditorModal.js';
import { MOSAICS_ENABLED, RSS_ENABLED } from '../config/features.js';
import {
  useLibraryStore,
  useBookmarkCounts,
  type ViewFilter,
} from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { useIsMobile } from '../hooks/useIsMobile.js';
import { getDraggedBookmarkId, isBookmarkDragEvent } from '../utils/bookmark-drag.js';

type SidebarDropTarget =
  | { kind: 'library' }
  | { kind: 'vault' }
  | { kind: 'archive' }
  | { kind: 'trash' }
  | { kind: 'collection'; collectionId: string; name: string }
  | { kind: 'tag'; name: string };

interface PendingBookmarkDrop {
  bookmark: Bookmark;
  target: SidebarDropTarget;
}

export interface SidebarProps {
  viewFilter?: ViewFilter;
  onSelectView?: (view: ViewFilter) => void;
  collections?: Collection[];
  selectedCollectionId?: string | null;
  onSelectCollection?: (id: string | null) => void;
  onAddCollection?: (
    name: string,
    color?: string,
    parentId?: string | null,
    description?: string,
    icon?: string,
    folderKind?: CollectionFolderKind,
  ) => void;
  onUpdateCollection?: (
    id: string,
    updates: Partial<
      Pick<Collection, 'name' | 'color' | 'description' | 'parentId' | 'sortOrder' | 'folderKind'>
    > & { icon?: string | null },
  ) => void;
  onDeleteCollection?: (id: string) => void;
  tags?: Tag[];
  selectedTag?: string | null;
  onSelectTag?: (name: string | null) => void;
  onAddTag?: (name: string) => void;
  onDeleteTag?: (nameOrId: string) => void;
  allBookmarksCount?: number;
  vaultBookmarksCount?: number;
  activeSection?: 'library' | 'vault' | 'mosaics';
  onSelectSection?: (section: 'library' | 'vault' | 'mosaics') => void;
  isVaultConfigured?: boolean;
  isVaultUnlocked?: boolean;
  onOpenVaultPinModal?: () => void;
  onOpenVaultSettingsModal?: () => void;
  onLockVault?: () => void;
  deviceId?: string;
  isCollapsed?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = (props) => {
  const storeViewFilter = useLibraryStore((s) => s.viewFilter);
  const storeSetViewFilter = useLibraryStore((s) => s.setViewFilter);
  const storeCollections = useLibraryStore((s) => s.collections);
  const storeFeedSources = useLibraryStore((s) => s.feedSources);
  const storeSelectedCollectionId = useLibraryStore((s) => s.selectedCollectionId);
  const storeSetSelectedCollectionId = useLibraryStore((s) => s.setSelectedCollectionId);
  const storeAddCollection = useLibraryStore((s) => s.addCollection);
  const storeUpdateCollection = useLibraryStore((s) => s.updateCollection);
  const storeDeleteCollection = useLibraryStore((s) => s.deleteCollection);
  const storeBookmarks = useLibraryStore((s) => s.bookmarks);
  const storeUpdateBookmark = useLibraryStore((s) => s.updateBookmark);
  const storeDeleteBookmark = useLibraryStore((s) => s.deleteBookmark);
  const storeRestoreBookmark = useLibraryStore((s) => s.restoreBookmark);
  const storeTags = useLibraryStore((s) => s.tags);
  const storeSelectedTag = useLibraryStore((s) => s.selectedTag);
  const storeSetSelectedTag = useLibraryStore((s) => s.setSelectedTag);
  const storeAddTag = useLibraryStore((s) => s.addTag);
  const storeDeleteTag = useLibraryStore((s) => s.deleteTag);
  const {
    allBookmarksCount: storeAllCount,
    vaultBookmarksCount: storeVaultCount,
    trashedBookmarksCount: storeTrashCount,
  } = useBookmarkCounts();
  const storeActiveSection = useLibraryStore((s) => s.activeSection);
  const storeSetActiveSection = useLibraryStore((s) => s.setActiveSection);
  const storeIsVaultConfigured = useLibraryStore((s) => s.vaultConfig.isConfigured);
  const storeIsVaultUnlocked = useLibraryStore((s) => s.isVaultUnlocked);
  const storeLockVault = useLibraryStore((s) => s.lockVault);

  const storeIsSidebarOpen = useUIStore((s) => s.isSidebarOpen);
  const storeSetSidebarOpen = useUIStore((s) => s.setSidebarOpen);
  const storeOpenModal = useUIStore((s) => s.openModal);
  const openCreateMosaicModal = useUIStore((s) => s.openCreateMosaicModal);
  const isMobile = useIsMobile();

  const closeOnMobile = () => {
    if (isMobile) {
      storeSetSidebarOpen(false);
    }
  };

  // Fallbacks
  const isCollapsed =
    props.isCollapsed !== undefined ? props.isCollapsed : !storeIsSidebarOpen;
  const viewFilter = props.viewFilter || storeViewFilter;
  const onSelectView = props.onSelectView || storeSetViewFilter;
  const collections = props.collections || storeCollections;
  const selectedCollectionId =
    props.selectedCollectionId !== undefined
      ? props.selectedCollectionId
      : storeSelectedCollectionId;
  const onSelectCollection = props.onSelectCollection || storeSetSelectedCollectionId;
  const onAddCollection = props.onAddCollection || storeAddCollection;
  const onUpdateCollection = props.onUpdateCollection || storeUpdateCollection;
  const onDeleteCollection = props.onDeleteCollection || storeDeleteCollection;
  const tags = props.tags || storeTags;
  const selectedTag = props.selectedTag !== undefined ? props.selectedTag : storeSelectedTag;
  const onSelectTag = props.onSelectTag || storeSetSelectedTag;
  const onAddTag = props.onAddTag || storeAddTag;
  const onDeleteTag = props.onDeleteTag || storeDeleteTag;
  const allBookmarksCount =
    props.allBookmarksCount !== undefined ? props.allBookmarksCount : storeAllCount;
  const vaultBookmarksCount =
    props.vaultBookmarksCount !== undefined ? props.vaultBookmarksCount : storeVaultCount;
  const activeSection = props.activeSection || storeActiveSection;
  const onSelectSection = props.onSelectSection || storeSetActiveSection;
  const isVaultConfigured =
    props.isVaultConfigured !== undefined ? props.isVaultConfigured : storeIsVaultConfigured;
  const isVaultUnlocked =
    props.isVaultUnlocked !== undefined ? props.isVaultUnlocked : storeIsVaultUnlocked;
  const onOpenVaultPinModal =
    props.onOpenVaultPinModal || (() => storeOpenModal('vault-pin'));
  const onOpenVaultSettingsModal =
    props.onOpenVaultSettingsModal || (() => storeOpenModal('vault-settings'));
  const onLockVault = props.onLockVault || storeLockVault;

  const trashedBookmarksCount = storeTrashCount;
  const [isAddingCollection, setIsAddingCollection] = useState(false);
  const [newColParentId, setNewColParentId] = useState<string | null>(null);
  const [newColName, setNewColName] = useState('');
  const [isAddingTag, setIsAddingTag] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [collapsedCollections, setCollapsedCollections] = useState<Set<string>>(new Set());
  const [editingCollection, setEditingCollection] = useState<Collection | null>(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [createModalParentId, setCreateModalParentId] = useState<string | null>(null);
  const [openCollectionMenuId, setOpenCollectionMenuId] = useState<string | null>(null);
  const [activeDropKey, setActiveDropKey] = useState<string | null>(null);
  const [pendingDrop, setPendingDrop] = useState<PendingBookmarkDrop | null>(null);

  useEffect(() => {
    if (!openCollectionMenuId) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-collection-menu]')) return;
      setOpenCollectionMenuId(null);
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenCollectionMenuId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openCollectionMenuId]);

  useEffect(() => {
    if (!pendingDrop) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingDrop(null);
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [pendingDrop]);

  const getDropHighlightStyle = (key: string): React.CSSProperties =>
    activeDropKey === key
      ? {
          outline: '1.5px dashed var(--accent)',
          outlineOffset: '-1px',
          background: 'var(--accent-dim)',
        }
      : {};

  const getDropHandlers = (key: string, target: SidebarDropTarget) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!isBookmarkDragEvent(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (activeDropKey !== key) setActiveDropKey(key);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (activeDropKey !== key) return;
      const related = e.relatedTarget as Node | null;
      if (!related || !e.currentTarget.contains(related)) {
        setActiveDropKey(null);
      }
    },
    onDrop: (e: React.DragEvent) => {
      if (!isBookmarkDragEvent(e.dataTransfer)) return;
      e.preventDefault();
      setActiveDropKey(null);
      const bookmarkId = getDraggedBookmarkId(e.dataTransfer);
      if (!bookmarkId) return;
      const bookmark = storeBookmarks.find((b) => b.id === bookmarkId);
      if (!bookmark) return;
      setPendingDrop({ bookmark, target });
    },
  });

  const describePendingDrop = (drop: PendingBookmarkDrop): {
    title: string;
    message: string;
    confirmLabel: string;
    isDanger?: boolean;
    blockedAction?: 'setup-vault' | 'unlock-vault' | 'noop';
  } => {
    const { bookmark, target } = drop;
    const isLockedVaultItem = Boolean(bookmark.isVault) && !isVaultUnlocked;
    const safeTitle = isLockedVaultItem ? 'Locked Vault Item' : bookmark.title || 'this bookmark';
    const isTrashed = Boolean(bookmark.deletedAt);

    if (isLockedVaultItem) {
      return {
        title: 'Private Vault is locked',
        message: 'Unlock your Private Vault before moving or tagging this item.',
        confirmLabel: 'Unlock Vault',
        blockedAction: 'unlock-vault',
      };
    }

    switch (target.kind) {
      case 'library':
        if (!isTrashed && !bookmark.isArchived && !bookmark.isVault) {
          return {
            title: 'Already in Library',
            message: `"${safeTitle}" is already in your Library.`,
            confirmLabel: 'Close',
            blockedAction: 'noop',
          };
        }
        return {
          title: 'Move to Library',
          message: isTrashed
            ? `Restore "${safeTitle}" from Trash to your Library?`
            : bookmark.isVault
              ? `Move "${safeTitle}" out of Private Vault into your Library?`
              : `Unarchive "${safeTitle}" and move it to your Library?`,
          confirmLabel: isTrashed ? 'Restore to Library' : 'Move to Library',
        };
      case 'vault':
        if (!isVaultConfigured) {
          return {
            title: 'Set up Private Vault',
            message: `Set up your Private Vault before moving "${safeTitle}" into it.`,
            confirmLabel: 'Set Up Vault',
            blockedAction: 'setup-vault',
          };
        }
        if (!isVaultUnlocked) {
          return {
            title: 'Unlock Private Vault',
            message: `Unlock your Private Vault before moving "${safeTitle}" into it.`,
            confirmLabel: 'Unlock Vault',
            blockedAction: 'unlock-vault',
          };
        }
        if (!isTrashed && bookmark.isVault) {
          return {
            title: 'Already in Private Vault',
            message: `"${safeTitle}" is already stored in your Private Vault.`,
            confirmLabel: 'Close',
            blockedAction: 'noop',
          };
        }
        return {
          title: 'Move to Private Vault',
          message: `Encrypt and move "${safeTitle}" into your Private Vault?${isTrashed ? ' It will also be restored from Trash.' : ''}`,
          confirmLabel: 'Move to Vault',
        };
      case 'archive':
        if (!isTrashed && bookmark.isArchived) {
          return {
            title: 'Already archived',
            message: `"${safeTitle}" is already in Archive.`,
            confirmLabel: 'Close',
            blockedAction: 'noop',
          };
        }
        return {
          title: 'Move to Archive',
          message: isTrashed
            ? `Restore "${safeTitle}" from Trash and move it to Archive?`
            : `Move "${safeTitle}" to Archive?`,
          confirmLabel: 'Move to Archive',
        };
      case 'trash':
        if (isTrashed) {
          return {
            title: 'Already in Trash',
            message: `"${safeTitle}" is already in Trash.`,
            confirmLabel: 'Close',
            blockedAction: 'noop',
          };
        }
        return {
          title: 'Move to Trash',
          message: `Move "${safeTitle}" to Trash? You can restore it later.`,
          confirmLabel: 'Move to Trash',
          isDanger: true,
        };
      case 'collection':
        if (!isTrashed && bookmark.collectionId === target.collectionId) {
          return {
            title: 'Already in collection',
            message: `"${safeTitle}" is already in "${target.name}".`,
            confirmLabel: 'Close',
            blockedAction: 'noop',
          };
        }
        return {
          title: `Move to "${target.name}"`,
          message: isTrashed
            ? `Restore "${safeTitle}" from Trash and move it to "${target.name}"?`
            : `Move "${safeTitle}" into the "${target.name}" collection?`,
          confirmLabel: 'Move Bookmark',
        };
      case 'tag': {
        const lowerTag = target.name.toLowerCase();
        const hasTag = (bookmark.tags || []).some((t) => t.toLowerCase() === lowerTag);
        if (!isTrashed && hasTag) {
          return {
            title: 'Tag already applied',
            message: `"${safeTitle}" already has the tag "${target.name}".`,
            confirmLabel: 'Close',
            blockedAction: 'noop',
          };
        }
        return {
          title: `Add tag "${target.name}"`,
          message: isTrashed
            ? `Restore "${safeTitle}" from Trash and add the tag "${target.name}"?`
            : `Add the tag "${target.name}" to "${safeTitle}"?`,
          confirmLabel: 'Add Tag',
        };
      }
    }
  };

  const handleConfirmPendingDrop = () => {
    if (!pendingDrop) return;
    const { bookmark, target } = pendingDrop;
    const details = describePendingDrop(pendingDrop);
    setPendingDrop(null);

    if (details.blockedAction === 'setup-vault') {
      onOpenVaultSettingsModal();
      return;
    }
    if (details.blockedAction === 'unlock-vault') {
      onOpenVaultPinModal();
      return;
    }
    if (details.blockedAction === 'noop') {
      return;
    }

    const isTrashed = Boolean(bookmark.deletedAt);
    switch (target.kind) {
      case 'library':
        if (isTrashed) storeRestoreBookmark(bookmark.id);
        if (bookmark.isArchived || bookmark.isVault) {
          storeUpdateBookmark(bookmark.id, {
            ...(bookmark.isArchived ? { isArchived: false } : {}),
            ...(bookmark.isVault ? { isVault: false } : {}),
          });
        }
        break;
      case 'vault':
        if (isTrashed) storeRestoreBookmark(bookmark.id);
        storeUpdateBookmark(bookmark.id, { isVault: true });
        break;
      case 'archive':
        if (isTrashed) storeRestoreBookmark(bookmark.id);
        storeUpdateBookmark(bookmark.id, { isArchived: true });
        break;
      case 'trash':
        if (!isTrashed) storeDeleteBookmark(bookmark.id);
        break;
      case 'collection':
        if (isTrashed) storeRestoreBookmark(bookmark.id);
        storeUpdateBookmark(bookmark.id, { collectionId: target.collectionId });
        break;
      case 'tag': {
        if (isTrashed) storeRestoreBookmark(bookmark.id);
        const lower = target.name.toLowerCase();
        const existingTags = bookmark.tags || [];
        if (!existingTags.some((t) => t.toLowerCase() === lower)) {
          storeUpdateBookmark(bookmark.id, { tags: [...existingTags, target.name] });
        }
        break;
      }
    }
  };

  const renderDropConfirmDialog = () => {
    if (!pendingDrop) return null;
    const info = describePendingDrop(pendingDrop);
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sidebar-drop-confirm-title"
        onClick={() => setPendingDrop(null)}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 90,
          backgroundColor: 'rgba(5, 7, 12, 0.72)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '20px',
        }}
      >
        <div
          className="animate-modal"
          onClick={(e) => e.stopPropagation()}
          style={{
            width: '100%',
            maxWidth: '380px',
            background: 'var(--surface-elevated)',
            border: '1px solid var(--border-hover)',
            borderRadius: 'var(--radius-lg)',
            boxShadow: 'var(--shadow-lg)',
            padding: '18px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <h3
              id="sidebar-drop-confirm-title"
              style={{ margin: 0, fontSize: '14.5px', fontWeight: 600, color: 'var(--text-primary)' }}
            >
              {info.title}
            </h3>
            <button
              type="button"
              onClick={() => setPendingDrop(null)}
              aria-label="Cancel"
              style={{ color: 'var(--text-muted)', padding: '2px', cursor: 'pointer' }}
            >
              <X size={15} />
            </button>
          </div>
          <p style={{ margin: 0, fontSize: '12.5px', lineHeight: 1.5, color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
            {info.message}
          </p>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
            {info.blockedAction !== 'noop' && (
              <button
                type="button"
                onClick={() => setPendingDrop(null)}
                style={{
                  padding: '6px 12px',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--text-secondary)',
                  fontSize: '12.5px',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            )}
            <button
              type="button"
              autoFocus
              onClick={handleConfirmPendingDrop}
              style={{
                padding: '6px 14px',
                borderRadius: 'var(--radius-sm)',
                background: info.isDanger ? '#ef4444' : 'var(--accent)',
                color: info.isDanger ? '#fff' : '#030712',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {info.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    );
  };

  const collectionTree = React.useMemo(
    () => buildCollectionTree(collections || []),
    [collections],
  );

  // Direct bookmark counts only (file-manager semantics: excludes descendants, vault, archived, trashed).
  const collectionBookmarkCounts = React.useMemo(() => {
    const directCounts = new Map<string, number>();
    for (const b of storeBookmarks) {
      if (b.deletedAt || b.isVault || b.isArchived || !b.collectionId) continue;
      directCounts.set(b.collectionId, (directCounts.get(b.collectionId) || 0) + 1);
    }
    return directCounts;
  }, [storeBookmarks]);

  const flatCollectionNodes = React.useMemo(() => {
    const flat: CollectionTreeNode[] = [];
    const visit = (nodes: CollectionTreeNode[]) => {
      for (const node of nodes) {
        flat.push(node);
        visit(node.children);
      }
    };
    visit(collectionTree);
    return flat;
  }, [collectionTree]);

  const toggleCollectionCollapsed = (id: string) => {
    setCollapsedCollections((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openNewCollectionForm = (parentId: string | null) => {
    setNewColParentId(parentId);
    setNewColName('');
    setIsAddingCollection(true);
  };

  const handleCreateCollection = (e: React.FormEvent) => {
    e.preventDefault();
    if (newColName.trim()) {
      onAddCollection(newColName.trim(), undefined, newColParentId);
      setNewColName('');
      setNewColParentId(null);
      setIsAddingCollection(false);
    }
  };

  const handleCreateTag = (e: React.FormEvent) => {
    e.preventDefault();
    if (newTagName.trim()) {
      onAddTag(newTagName.trim());
      setNewTagName('');
      setIsAddingTag(false);
    }
  };

  const handleVaultClick = () => {
    onSelectSection('vault');
    onSelectView('all');
    onSelectCollection(null);
    onSelectTag(null);
    closeOnMobile();
    if (!isVaultConfigured) {
      onOpenVaultSettingsModal();
    } else if (!isVaultUnlocked) {
      onOpenVaultPinModal();
    }
  };

  const renderAddCollectionForm = (parentId: string | null) => (
    <form
      onSubmit={handleCreateCollection}
      style={{ padding: parentId ? '2px 4px 6px 20px' : '0 4px 6px 4px' }}
    >
      <input
        type="text"
        autoFocus
        value={newColName}
        onChange={(e) => setNewColName(e.target.value)}
        placeholder={parentId ? 'Subfolder name...' : 'Folder name...'}
        style={{
          width: '100%',
          padding: '5px 8px',
          fontSize: '12px',
          borderRadius: 'var(--radius-sm)',
          background: 'var(--surface)',
          border: '1px solid var(--accent)',
          color: 'var(--text-primary)',
          outline: 'none',
        }}
        onBlur={() => {
          setIsAddingCollection(false);
          setNewColParentId(null);
        }}
      />
    </form>
  );

  const renderCollectionNode = (node: CollectionTreeNode): React.ReactNode => {
    const col = node.collection;
    const hasChildren = node.children.length > 0;
    const isCollapsedNode = collapsedCollections.has(col.id);
    const isSelected = selectedCollectionId === col.id && activeSection === 'library';
    const colColor = getCollectionColor(col.name, col.color);
    const bookmarkCount = collectionBookmarkCounts.get(col.id) || 0;

    return (
      <React.Fragment key={col.id}>
        <div
          {...getDropHandlers(`col:${col.id}`, {
            kind: 'collection',
            collectionId: col.id,
            name: col.name,
          })}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderRadius: 'var(--radius-sm)',
            background: isSelected ? 'var(--surface-active)' : 'transparent',
            boxShadow: isSelected ? 'inset 0 0 0 1px var(--border)' : 'none',
            paddingRight: '4px',
            paddingLeft: `${Math.min(node.depth, 6) * 12}px`,
            position: 'relative',
            ...getDropHighlightStyle(`col:${col.id}`),
          }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleCollectionCollapsed(col.id);
              }}
              title={isCollapsedNode ? 'Expand subfolders' : 'Collapse subfolders'}
              style={{
                color: 'var(--text-muted)',
                padding: '2px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {isCollapsedNode ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
            </button>
          ) : (
            <span style={{ width: '15px', flexShrink: 0 }} />
          )}

          <button
            onClick={() => {
              onSelectSection('library');
              onSelectView('all');
              onSelectCollection(isSelected ? null : col.id);
              onSelectTag(null);
              closeOnMobile();
            }}
            title={col.description || col.name}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '7px',
              padding: '6px 6px',
              flex: 1,
              minWidth: 0,
              color: isSelected ? 'var(--text-primary)' : 'var(--text-secondary)',
              fontSize: '12.5px',
              textAlign: 'left',
            }}
          >
            <CollectionIcon icon={col.icon} color={colColor} size={14} dotSize={7} fallback="dot" />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {col.name}
            </span>
            {RSS_ENABLED &&
              col.folderKind !== 'feed' &&
              storeFeedSources.some((f) => f.folderId === col.id) && (
                <Rss
                  size={10}
                  aria-label="Has RSS feeds"
                  style={{ color: 'var(--accent)', flexShrink: 0, opacity: 0.85 }}
                />
              )}
          </button>

          {bookmarkCount > 0 && (
            <span
              style={{
                fontSize: '10.5px',
                color: 'var(--text-muted)',
                fontVariantNumeric: 'tabular-nums',
                padding: '0 4px',
                flexShrink: 0,
              }}
            >
              {bookmarkCount}
            </span>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpenCollectionMenuId(null);
              openNewCollectionForm(col.id);
            }}
            title={`New subfolder in "${col.name}"`}
            aria-label={`New subfolder in "${col.name}"`}
            style={{
              padding: '3px',
              color: 'var(--text-muted)',
              borderRadius: 'var(--radius-sm)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
            onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
          >
            <Plus size={12} />
          </button>

          <div data-collection-menu style={{ position: 'relative', flexShrink: 0 }}>
            <button
              type="button"
              aria-label={`More options for "${col.name}"`}
              aria-haspopup="menu"
              aria-expanded={openCollectionMenuId === col.id}
              onClick={(e) => {
                e.stopPropagation();
                setOpenCollectionMenuId((prev) => (prev === col.id ? null : col.id));
              }}
              style={{
                padding: '3px',
                color:
                  openCollectionMenuId === col.id ? 'var(--text-primary)' : 'var(--text-muted)',
                background:
                  openCollectionMenuId === col.id ? 'var(--surface-hover)' : 'transparent',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
              onMouseLeave={(e) => {
                if (openCollectionMenuId !== col.id) {
                  e.currentTarget.style.color = 'var(--text-muted)';
                }
              }}
            >
              <MoreHorizontal size={13} />
            </button>

            {openCollectionMenuId === col.id && (
              <div
                role="menu"
                className="animate-fade"
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 4px)',
                  right: 0,
                  minWidth: '164px',
                  background: 'var(--surface-elevated)',
                  border: '1px solid var(--border-hover)',
                  borderRadius: 'var(--radius-md)',
                  boxShadow: 'var(--shadow-lg)',
                  padding: '4px',
                  zIndex: 50,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1px',
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenCollectionMenuId(null);
                    openCreateMosaicModal(col.id);
                    closeOnMobile();
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '6px 9px',
                    borderRadius: 'var(--radius-sm)',
                    color: 'var(--text-primary)',
                    fontSize: '12px',
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-hover)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <Share2 size={12} style={{ color: 'var(--text-muted)' }} />
                  <span>Share as Mosaic</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenCollectionMenuId(null);
                    setEditingCollection(col);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '6px 9px',
                    borderRadius: 'var(--radius-sm)',
                    color: 'var(--text-primary)',
                    fontSize: '12px',
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-hover)')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                >
                  <Pencil size={12} style={{ color: 'var(--text-muted)' }} />
                  <span>Edit</span>
                </button>

                {onDeleteCollection && (
                  <>
                    <div style={{ height: '1px', background: 'var(--border)', margin: '3px 4px' }} />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenCollectionMenuId(null);
                        void (async () => {
                          const ok = await confirmAction({
                            title: 'Delete Folder',
                            message: `Delete folder "${col.name}"? Subfolders move up one level and bookmarks remain in your library.`,
                            confirmLabel: 'Delete Folder',
                            destructive: true,
                          });
                          if (ok) {
                            onDeleteCollection(col.id);
                            if (selectedCollectionId === col.id) {
                              onSelectCollection(null);
                            }
                          }
                        })();
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '6px 9px',
                        borderRadius: 'var(--radius-sm)',
                        color: 'var(--rose)',
                        fontSize: '12px',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-hover)')}
                      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                    >
                      <Trash2 size={12} />
                      <span>Delete</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {isAddingCollection && newColParentId === col.id && renderAddCollectionForm(col.id)}

        {hasChildren &&
          !isCollapsedNode &&
          node.children.map((child) => renderCollectionNode(child))}
      </React.Fragment>
    );
  };

  // On mobile devices, collapsed means completely hidden (null)
  if (isMobile && isCollapsed) {
    return null;
  }

  // Compact Icon-Only Sidebar Mode (Desktop / Tablet only)
  if (isCollapsed) {
    return (
      <>
      <aside
        style={{
          width: '56px',
          flexShrink: 0,
          borderRight: '1px solid var(--border)',
          background: 'var(--bg-secondary)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          height: 'calc(100vh - 57px)',
          overflowY: 'auto',
          padding: '14px 6px',
          userSelect: 'none',
          gap: '4px',
          contain: 'layout style',
        }}
      >
        {/* Library */}
        <button
          type="button"
          {...getDropHandlers('library', { kind: 'library' })}
          onClick={() => {
            onSelectSection('library');
            onSelectView('all');
            onSelectCollection(null);
            onSelectTag(null);
          }}
          title={`Library (${allBookmarksCount} bookmarks)`}
          style={{
            width: '38px',
            height: '38px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 'var(--radius-sm)',
            background:
              activeSection === 'library' && viewFilter === 'all' && !selectedCollectionId && !selectedTag
                ? 'var(--surface-active)'
                : 'transparent',
            boxShadow:
              activeSection === 'library' && viewFilter === 'all' && !selectedCollectionId && !selectedTag
                ? 'inset 0 0 0 1px var(--border)'
                : 'none',
            color:
              activeSection === 'library' && viewFilter === 'all' && !selectedCollectionId && !selectedTag
                ? 'var(--accent)'
                : 'var(--text-secondary)',
            cursor: 'pointer',
            ...getDropHighlightStyle('library'),
          }}
        >
          <BookmarkIcon size={17} style={{ color: 'var(--accent)' }} />
        </button>

        {/* Private Vault */}
        <button
          type="button"
          {...getDropHandlers('vault', { kind: 'vault' })}
          onClick={handleVaultClick}
          title={isVaultUnlocked ? 'Private Vault (Unlocked)' : isVaultConfigured ? 'Private Vault (Locked)' : 'Setup Private Vault'}
          style={{
            width: '38px',
            height: '38px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 'var(--radius-sm)',
            background: activeSection === 'vault' ? 'var(--surface-active)' : 'transparent',
            boxShadow: activeSection === 'vault' ? 'inset 0 0 0 1px var(--border)' : 'none',
            color: activeSection === 'vault' ? 'var(--text-primary)' : 'var(--text-secondary)',
            cursor: 'pointer',
            ...getDropHighlightStyle('vault'),
          }}
        >
          {isVaultUnlocked ? (
            <Unlock size={17} style={{ color: 'var(--green)' }} />
          ) : (
            <Lock size={17} style={{ color: 'var(--amber)' }} />
          )}
        </button>

        {/* Archive */}
        <button
          type="button"
          {...getDropHandlers('archive', { kind: 'archive' })}
          onClick={() => {
            onSelectSection('library');
            onSelectView('archived');
            onSelectCollection(null);
            onSelectTag(null);
          }}
          title="Archive"
          style={{
            width: '38px',
            height: '38px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 'var(--radius-sm)',
            background: activeSection === 'library' && viewFilter === 'archived' ? 'var(--surface-active)' : 'transparent',
            boxShadow: activeSection === 'library' && viewFilter === 'archived' ? 'inset 0 0 0 1px var(--border)' : 'none',
            color: activeSection === 'library' && viewFilter === 'archived' ? 'var(--text-primary)' : 'var(--text-secondary)',
            cursor: 'pointer',
            ...getDropHighlightStyle('archive'),
          }}
        >
          <Archive size={17} style={{ color: 'var(--text-muted)' }} />
        </button>

        {/* Trash */}
        <button
          type="button"
          {...getDropHandlers('trash', { kind: 'trash' })}
          onClick={() => {
            onSelectSection('library');
            onSelectView('trash');
            onSelectCollection(null);
            onSelectTag(null);
          }}
          title={`Trash (${trashedBookmarksCount})`}
          aria-label={`Trash (${trashedBookmarksCount})`}
          style={{
            position: 'relative',
            width: '38px',
            height: '38px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 'var(--radius-sm)',
            background:
              activeSection === 'library' && viewFilter === 'trash'
                ? 'var(--surface-active)'
                : 'transparent',
            boxShadow:
              activeSection === 'library' && viewFilter === 'trash'
                ? 'inset 0 0 0 1px var(--border)'
                : 'none',
            color:
              activeSection === 'library' && viewFilter === 'trash'
                ? 'var(--text-primary)'
                : 'var(--text-secondary)',
            cursor: 'pointer',
            ...getDropHighlightStyle('trash'),
          }}
        >
          <Trash2 size={17} style={{ color: 'var(--text-muted)' }} />
          {trashedBookmarksCount > 0 && (
            <span
              aria-hidden="true"
              style={{
                position: 'absolute',
                right: '2px',
                bottom: '2px',
                minWidth: '15px',
                height: '15px',
                padding: '0 3px',
                borderRadius: '999px',
                background: 'var(--surface-elevated)',
                border: '1px solid var(--border-hover)',
                color: 'var(--text-primary)',
                fontSize: '9px',
                fontWeight: 600,
                fontFamily: 'var(--font-mono)',
                lineHeight: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {trashedBookmarksCount > 99 ? '99+' : trashedBookmarksCount}
            </span>
          )}
        </button>

        {/* Mosaics */}
        {MOSAICS_ENABLED && (
          <button
            type="button"
            onClick={() => {
              onSelectSection('mosaics');
              onSelectCollection(null);
              onSelectTag(null);
            }}
            title="Mosaics"
            aria-label="Mosaics"
            style={{
              width: '38px',
              height: '38px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 'var(--radius-sm)',
              background: activeSection === 'mosaics' ? 'var(--surface-active)' : 'transparent',
              boxShadow: activeSection === 'mosaics' ? 'inset 0 0 0 1px var(--border)' : 'none',
              color: activeSection === 'mosaics' ? 'var(--text-primary)' : 'var(--text-secondary)',
              cursor: 'pointer',
            }}
          >
            <Share2 size={17} style={{ color: activeSection === 'mosaics' ? 'var(--accent)' : 'var(--text-muted)' }} />
          </button>
        )}

        {/* Divider */}
        {collections.length > 0 && (
          <div style={{ width: '24px', height: '1px', background: 'var(--border)', margin: '8px 0' }} />
        )}

        {/* Collections (Dots) */}
        {flatCollectionNodes.map(({ collection: col }) => {
          const isSelected = selectedCollectionId === col.id && activeSection === 'library';
          const colColor = getCollectionColor(col.name, col.color);
          return (
            <button
              key={col.id}
              type="button"
              {...getDropHandlers(`col:${col.id}`, {
                kind: 'collection',
                collectionId: col.id,
                name: col.name,
              })}
              onClick={() => {
                onSelectSection('library');
                onSelectView('all');
                onSelectCollection(isSelected ? null : col.id);
                onSelectTag(null);
              }}
              title={`Folder: ${col.name}`}
              style={{
                width: '34px',
                height: '34px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 'var(--radius-sm)',
                background: isSelected ? 'var(--surface-active)' : 'transparent',
                boxShadow: isSelected ? 'inset 0 0 0 1px var(--border)' : 'none',
                cursor: 'pointer',
                ...getDropHighlightStyle(`col:${col.id}`),
              }}
            >
              <CollectionIcon
                icon={col.icon}
                color={colColor}
                size={16}
                dotSize={isSelected ? 10 : 8}
                fallback="dot"
                ring={isSelected}
              />
            </button>
          );
        })}

        {/* Tags */}
        {tags.length > 0 && (
          <div style={{ width: '24px', height: '1px', background: 'var(--border)', margin: '8px 0' }} />
        )}
        {(tags || []).slice(0, 6).map((tag) => {
          const isSelected = selectedTag === tag.name && activeSection === 'library';
          return (
            <button
              key={tag.id}
              type="button"
              {...getDropHandlers(`tag:${tag.name}`, { kind: 'tag', name: tag.name })}
              onClick={() => {
                onSelectSection('library');
                onSelectTag(isSelected ? null : tag.name);
                onSelectCollection(null);
              }}
              title={`Tag: ${tag.name}`}
              style={{
                width: '34px',
                height: '26px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 'var(--radius-sm)',
                background: isSelected ? 'var(--accent)' : 'var(--surface)',
                color: isSelected ? '#030712' : 'var(--text-muted)',
                fontSize: '10px',
                fontFamily: 'var(--font-mono)',
                fontWeight: 600,
                border: '1px solid var(--border)',
                cursor: 'pointer',
                ...getDropHighlightStyle(`tag:${tag.name}`),
              }}
            >
              {tag.name.slice(0, 2)}
            </button>
          );
        })}
      </aside>
      {renderDropConfirmDialog()}
    </>
    );
  }

  const renderNavigationContent = () => (
    <>
      {/* Primary Navigation */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', marginBottom: '20px' }}>
        <button
          {...getDropHandlers('library', { kind: 'library' })}
          onClick={() => {
            onSelectSection('library');
            onSelectView('all');
            onSelectCollection(null);
            onSelectTag(null);
            closeOnMobile();
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '7px 10px',
            borderRadius: 'var(--radius-sm)',
            background:
              activeSection === 'library' && viewFilter === 'all' && !selectedCollectionId && !selectedTag
                ? 'var(--surface-active)'
                : 'transparent',
            boxShadow:
              activeSection === 'library' && viewFilter === 'all' && !selectedCollectionId && !selectedTag
                ? 'inset 0 0 0 1px var(--border)'
                : 'none',
            color:
              activeSection === 'library' && viewFilter === 'all' && !selectedCollectionId && !selectedTag
                ? 'var(--text-primary)'
                : 'var(--text-secondary)',
            fontSize: '13px',
            fontWeight: 500,
            ...getDropHighlightStyle('library'),
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <BookmarkIcon size={15} style={{ color: 'var(--accent)' }} />
            <span>Library</span>
          </div>
          <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
            {allBookmarksCount}
          </span>
        </button>

        {/* Private Vault Navigation Item */}
        <div
          {...getDropHandlers('vault', { kind: 'vault' })}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '7px 10px',
            borderRadius: 'var(--radius-sm)',
            background: activeSection === 'vault' ? 'var(--surface-active)' : 'transparent',
            boxShadow: activeSection === 'vault' ? 'inset 0 0 0 1px var(--border)' : 'none',
            color: activeSection === 'vault' ? 'var(--text-primary)' : 'var(--text-secondary)',
            ...getDropHighlightStyle('vault'),
          }}
        >
          <button
            onClick={handleVaultClick}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              flex: 1,
              fontSize: '13px',
              fontWeight: 500,
              textAlign: 'left',
              color: 'inherit',
            }}
          >
            {isVaultUnlocked ? (
              <Unlock size={15} style={{ color: 'var(--green)' }} />
            ) : (
              <Lock size={15} style={{ color: 'var(--amber)' }} />
            )}
            <span>Private Vault</span>
          </button>

          {isVaultConfigured ? (
            isVaultUnlocked ? (
              <button
                onClick={onLockVault}
                title="Lock Vault"
                style={{
                  fontSize: '10px',
                  fontFamily: 'var(--font-mono)',
                  padding: '1px 5px',
                  borderRadius: '3px',
                  background: 'var(--green-dim)',
                  color: 'var(--green)',
                  fontWeight: 600,
                }}
              >
                OPEN
              </button>
            ) : (
              <button
                onClick={onOpenVaultPinModal}
                title="Unlock Private Vault"
                style={{
                  fontSize: '10px',
                  fontFamily: 'var(--font-mono)',
                  padding: '1px 5px',
                  borderRadius: '3px',
                  background: 'var(--amber-dim)',
                  color: 'var(--amber)',
                  fontWeight: 600,
                }}
              >
                LOCK
              </button>
            )
          ) : (
            <button
              onClick={onOpenVaultSettingsModal}
              style={{
                fontSize: '10px',
                fontFamily: 'var(--font-mono)',
                padding: '1px 5px',
                borderRadius: '3px',
                background: 'var(--surface)',
                color: 'var(--text-muted)',
              }}
            >
              SETUP
            </button>
          )}
        </div>

        <button
          {...getDropHandlers('archive', { kind: 'archive' })}
          onClick={() => {
            onSelectSection('library');
            onSelectView('archived');
            onSelectCollection(null);
            onSelectTag(null);
            closeOnMobile();
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '7px 10px',
            borderRadius: 'var(--radius-sm)',
            background: activeSection === 'library' && viewFilter === 'archived' ? 'var(--surface-active)' : 'transparent',
            boxShadow: activeSection === 'library' && viewFilter === 'archived' ? 'inset 0 0 0 1px var(--border)' : 'none',
            color: activeSection === 'library' && viewFilter === 'archived' ? 'var(--text-primary)' : 'var(--text-secondary)',
            fontSize: '13px',
            fontWeight: 500,
            ...getDropHighlightStyle('archive'),
          }}
        >
          <Archive size={15} style={{ color: 'var(--text-muted)' }} />
          <span>Archive</span>
        </button>

        <button
          {...getDropHandlers('trash', { kind: 'trash' })}
          onClick={() => {
            onSelectSection('library');
            onSelectView('trash');
            onSelectCollection(null);
            onSelectTag(null);
            closeOnMobile();
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            padding: '7px 10px',
            borderRadius: 'var(--radius-sm)',
            background:
              activeSection === 'library' && viewFilter === 'trash'
                ? 'var(--surface-active)'
                : 'transparent',
            boxShadow:
              activeSection === 'library' && viewFilter === 'trash'
                ? 'inset 0 0 0 1px var(--border)'
                : 'none',
            color:
              activeSection === 'library' && viewFilter === 'trash'
                ? 'var(--text-primary)'
                : 'var(--text-secondary)',
            fontSize: '13px',
            fontWeight: 500,
            ...getDropHighlightStyle('trash'),
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Trash2 size={15} style={{ color: 'var(--text-muted)' }} />
            <span>Trash</span>
          </span>
          {trashedBookmarksCount > 0 && (
            <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
              {trashedBookmarksCount}
            </span>
          )}
        </button>

        {MOSAICS_ENABLED && (
          <button
            onClick={() => {
              onSelectSection('mosaics');
              onSelectCollection(null);
              onSelectTag(null);
              closeOnMobile();
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              padding: '7px 10px',
              borderRadius: 'var(--radius-sm)',
              background: activeSection === 'mosaics' ? 'var(--surface-active)' : 'transparent',
              boxShadow: activeSection === 'mosaics' ? 'inset 0 0 0 1px var(--border)' : 'none',
              color: activeSection === 'mosaics' ? 'var(--text-primary)' : 'var(--text-secondary)',
              fontSize: '13px',
              fontWeight: 500,
            }}
          >
            <Share2 size={15} style={{ color: activeSection === 'mosaics' ? 'var(--accent)' : 'var(--text-muted)' }} />
            <span>Mosaics</span>
          </button>
        )}
      </div>

      {/* Collections Section */}
      <div style={{ marginBottom: '20px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0 8px 6px 8px',
          }}
        >
          <span
            style={{
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
              textTransform: 'uppercase',
              color: 'var(--text-muted)',
              letterSpacing: '0.8px',
              fontWeight: 600,
            }}
          >
            Folders
          </span>
          <button
            onClick={() => {
              setCreateModalParentId(null);
              setIsCreateModalOpen(true);
            }}
            style={{ color: 'var(--text-muted)', padding: '2px' }}
            title="New Folder"
            aria-label="New Folder"
          >
            <Plus size={13} />
          </button>
        </div>

        <CollectionEditorModal
          isOpen={isCreateModalOpen || editingCollection !== null}
          mode={editingCollection ? 'edit' : 'create'}
          collection={editingCollection}
          initialParentId={createModalParentId}
          collections={collections || []}
          onClose={() => {
            setIsCreateModalOpen(false);
            setEditingCollection(null);
            setCreateModalParentId(null);
          }}
          onSave={(payload) => {
            if (editingCollection) {
              onUpdateCollection(editingCollection.id, {
                name: payload.name,
                description: payload.description,
                color: payload.color,
                parentId: payload.parentId,
                icon: payload.icon,
                ...(payload.folderKind ? { folderKind: payload.folderKind } : {}),
              });
            } else {
              onAddCollection(
                payload.name,
                payload.color,
                payload.parentId,
                payload.description,
                payload.icon || undefined,
                payload.folderKind,
              );
            }
          }}
          onDelete={
            onDeleteCollection
              ? (id) => {
                  onDeleteCollection(id);
                  if (selectedCollectionId === id) {
                    onSelectCollection(null);
                  }
                }
              : undefined
          }
        />

        {isAddingCollection && newColParentId === null && renderAddCollectionForm(null)}

        <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
          {collectionTree.map((node) => renderCollectionNode(node))}
        </div>
      </div>

      {/* Tags Section */}
      <div style={{ flex: 1, marginBottom: '16px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0 8px 6px 8px',
          }}
        >
          <span
            style={{
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
              textTransform: 'uppercase',
              color: 'var(--text-muted)',
              letterSpacing: '0.8px',
              fontWeight: 600,
            }}
          >
            Tags
          </span>
          <button
            onClick={() => setIsAddingTag(true)}
            style={{ color: 'var(--text-muted)', padding: '2px' }}
            title="New Tag"
          >
            <Plus size={13} />
          </button>
        </div>

        {isAddingTag && (
          <form onSubmit={handleCreateTag} style={{ padding: '0 4px 6px 4px' }}>
            <input
              type="text"
              autoFocus
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              placeholder="Tag name..."
              style={{
                width: '100%',
                padding: '5px 8px',
                fontSize: '12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--accent)',
                color: 'var(--text-primary)',
                outline: 'none',
              }}
              onBlur={() => setIsAddingTag(false)}
            />
          </form>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '0 4px' }}>
          {(tags || []).map((tag) => {
            const isSelected = selectedTag === tag.name && activeSection === 'library';
            return (
              <div
                key={tag.id}
                {...getDropHandlers(`tag:${tag.name}`, { kind: 'tag', name: tag.name })}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  borderRadius: 'var(--radius-sm)',
                  background: isSelected ? 'var(--accent)' : 'var(--surface)',
                  color: isSelected ? '#030712' : 'var(--text-secondary)',
                  border: '1px solid var(--border)',
                  fontSize: '11px',
                  fontFamily: 'var(--font-mono)',
                  fontWeight: 500,
                  overflow: 'hidden',
                  ...getDropHighlightStyle(`tag:${tag.name}`),
                }}
              >
                <button
                  onClick={() => {
                    onSelectSection('library');
                    onSelectView('all');
                    onSelectTag(isSelected ? null : tag.name);
                    onSelectCollection(null);
                    closeOnMobile();
                  }}
                  style={{
                    padding: '3px 6px',
                    color: 'inherit',
                    fontFamily: 'inherit',
                    fontSize: 'inherit',
                  }}
                >
                  {tag.name}
                </button>
                {onDeleteTag && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteTag(tag.name);
                      if (selectedTag === tag.name) {
                        onSelectTag(null);
                      }
                    }}
                    title={`Delete tag ${tag.name}`}
                    style={{
                      padding: '3px 4px',
                      color: isSelected ? '#030712' : 'var(--text-muted)',
                      display: 'flex',
                      alignItems: 'center',
                      borderLeft: `1px solid ${isSelected ? 'rgba(0,0,0,0.15)' : 'var(--border)'}`,
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--rose)')}
                    onMouseLeave={(e) => (e.currentTarget.style.color = isSelected ? '#030712' : 'var(--text-muted)')}
                  >
                    <X size={10} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );

  // Mobile Drawer Mode
  if (isMobile) {
    return (
      <>
        {/* Backdrop overlay */}
        <div
          className="mobile-sidebar-backdrop"
          onClick={() => storeSetSidebarOpen(false)}
        />
        <aside
          className="mobile-sidebar-drawer"
          style={{
            display: 'flex',
            flexDirection: 'column',
            padding: '16px 14px',
            userSelect: 'none',
            overflowY: 'auto',
          }}
        >
          {/* Mobile Drawer Header */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingBottom: '12px',
              marginBottom: '14px',
              borderBottom: '1px solid var(--border)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <img
                src="/favicon.svg"
                alt=""
                width={26}
                height={26}
                style={{
                  width: '26px',
                  height: '26px',
                  borderRadius: '6px',
                  display: 'block',
                  flexShrink: 0,
                }}
              />
              <span style={{ fontSize: '15px', fontWeight: 700, letterSpacing: '-0.3px', color: 'var(--text-primary)' }}>
                Tessera
              </span>
            </div>
            <button
              type="button"
              onClick={() => storeSetSidebarOpen(false)}
              title="Close sidebar"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '30px',
                height: '30px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                color: 'var(--text-muted)',
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
          </div>

          {renderNavigationContent()}
        </aside>
      </>
    );
  }

  // Full Expanded Sidebar Mode (Desktop / Tablet >= 721px)
  return (
    <>
      <aside
        style={{
          width: '240px',
          flexShrink: 0,
          borderRight: '1px solid var(--border)',
          background: 'var(--bg-secondary)',
          display: 'flex',
          flexDirection: 'column',
          height: 'calc(100vh - 57px)',
          overflowY: 'auto',
          padding: '16px 12px',
          userSelect: 'none',
          contain: 'layout style',
        }}
      >
        {renderNavigationContent()}
      </aside>
      {renderDropConfirmDialog()}
    </>
  );
};
