import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Trash2, Check } from 'lucide-react';
import type { Collection, CollectionFolderKind } from '@tessera/schemas';
import { RSS_ENABLED } from '../config/features.js';
import {
  COLLECTION_EMOJI_PRESETS,
  COLLECTION_LUCIDE_ICON_KEYS,
  COLLECTION_PALETTE,
  buildCollectionTree,
  formatLucideCollectionIcon,
  getCollectionColor,
  getCollectionDescendantIds,
  getCollectionSelectPrefix,
  parseCollectionIcon,
  type CollectionTreeNode,
} from '@tessera/core';
import { CollectionIcon, renderLucideCollectionIcon } from './CollectionIcon.js';
import { confirmAction } from './ConfirmDialog.js';

export interface CollectionEditorModalProps {
  isOpen: boolean;
  mode: 'create' | 'edit';
  collection?: Collection | null;
  initialParentId?: string | null;
  collections: Collection[];
  onClose: () => void;
  onSave: (payload: {
    name: string;
    description?: string;
    color: string;
    parentId: string | null;
    icon: string | null;
    folderKind?: CollectionFolderKind;
  }) => void;
  onDelete?: (id: string) => void;
}

export const CollectionEditorModal: React.FC<CollectionEditorModalProps> = ({
  isOpen,
  mode,
  collection,
  initialParentId = null,
  collections,
  onClose,
  onSave,
  onDelete,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState<string>(COLLECTION_PALETTE[0]!);
  const [parentId, setParentId] = useState<string | null>(null);
  const [icon, setIcon] = useState<string>('');
  const [folderKind, setFolderKind] = useState<CollectionFolderKind>('bookmarks');
  const [customEmoji, setCustomEmoji] = useState('');
  const [iconTab, setIconTab] = useState<'emoji' | 'icons'>('emoji');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    if (mode === 'edit' && collection) {
      setName(collection.name);
      setDescription(collection.description || '');
      setColor(getCollectionColor(collection.name, collection.color));
      setParentId(collection.parentId || null);
      setIcon(collection.icon || '');
      setFolderKind(collection.folderKind ?? 'bookmarks');
      const parsed = parseCollectionIcon(collection.icon);
      setIconTab(parsed?.kind === 'lucide' ? 'icons' : 'emoji');
      setCustomEmoji(parsed?.kind === 'emoji' ? parsed.value : '');
    } else {
      setName('');
      setDescription('');
      setColor(COLLECTION_PALETTE[0]!);
      setParentId(initialParentId || null);
      setIcon('');
      setFolderKind('bookmarks');
      setIconTab('emoji');
      setCustomEmoji('');
    }
    setError('');
  }, [isOpen, mode, collection, initialParentId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const validParentOptions = useMemo(() => {
    const blocked = new Set<string>();
    if (mode === 'edit' && collection) {
      blocked.add(collection.id);
      for (const descendantId of getCollectionDescendantIds(collections, collection.id)) {
        blocked.add(descendantId);
      }
    }

    const flat: CollectionTreeNode[] = [];
    const visit = (nodes: CollectionTreeNode[]) => {
      for (const node of nodes) {
        if (blocked.has(node.collection.id)) continue;
        flat.push(node);
        visit(node.children);
      }
    };
    visit(buildCollectionTree(collections));
    return flat;
  }, [collections, collection, mode]);

  if (!isOpen || typeof document === 'undefined') return null;

  const handleCustomEmojiChange = (value: string) => {
    setCustomEmoji(value);
    const trimmed = value.trim();
    if (!trimmed) {
      setIcon('');
      setError('');
      return;
    }
    const parsed = parseCollectionIcon(trimmed);
    if (parsed?.kind === 'emoji') {
      setIcon(parsed.value);
      setError('');
    } else {
      setError('Enter a native emoji character (external URLs and text names are not allowed).');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Collection name is required.');
      return;
    }
    const normalizedCustom = customEmoji.trim();
    if (iconTab === 'emoji' && normalizedCustom && !parseCollectionIcon(normalizedCustom)) {
      setError('Please pick a valid emoji or clear the custom emoji field.');
      return;
    }

    onSave({
      name: trimmedName,
      description: description.trim() || undefined,
      color,
      parentId,
      icon: icon.trim() ? icon.trim() : null,
      ...(RSS_ENABLED ? { folderKind } : {}),
    });
    onClose();
  };

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'edit' ? 'Edit Collection' : 'New Collection'}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(3, 7, 18, 0.72)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '460px',
          maxHeight: '90vh',
          overflowY: 'auto',
          borderRadius: 'var(--radius-md)',
          background: 'var(--bg-secondary)',
          border: '1px solid var(--border)',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.5)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
            <div
              style={{
                width: '30px',
                height: '30px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <CollectionIcon icon={icon} color={color} size={17} dotSize={9} fallback="folder" />
            </div>
            <div style={{ minWidth: 0 }}>
              <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
                {mode === 'edit' ? 'Edit Folder' : 'New Folder'}
              </h3>
              <p
                style={{
                  fontSize: '11px',
                  color: 'var(--text-muted)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {name.trim() || 'Pick a name, parent folder, color, and icon'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close folder editor"
            style={{
              padding: '4px',
              color: 'var(--text-muted)',
              borderRadius: 'var(--radius-sm)',
            }}
          >
            <X size={16} />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: '14px' }}
        >
          {/* Name & Description */}
          <div>
            <label
              htmlFor="collection-editor-name"
              style={{
                display: 'block',
                fontSize: '11.5px',
                fontWeight: 600,
                color: 'var(--text-secondary)',
                marginBottom: '5px',
              }}
            >
              Name *
            </label>
            <input
              id="collection-editor-name"
              type="text"
              autoFocus
              maxLength={128}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Engineering, Reading List..."
              style={{
                width: '100%',
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                color: 'var(--text-primary)',
                fontSize: '13px',
                outline: 'none',
              }}
            />
          </div>

          {RSS_ENABLED && (
            <div>
              <span
                style={{
                  display: 'block',
                  fontSize: '11.5px',
                  fontWeight: 600,
                  color: 'var(--text-secondary)',
                  marginBottom: '5px',
                }}
              >
                Folder Type
              </span>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                {(
                  [
                    { id: 'bookmarks', label: 'Bookmarks + Feeds' },
                    { id: 'feed', label: 'RSS Feed Folder' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={folderKind === opt.id}
                    onClick={() => {
                      setFolderKind(opt.id);
                      if (opt.id === 'feed' && !icon) {
                        setIcon(formatLucideCollectionIcon('rss'));
                      }
                    }}
                    style={{
                      padding: '7px 10px',
                      borderRadius: 'var(--radius-sm)',
                      border: `1px solid ${folderKind === opt.id ? 'var(--accent)' : 'var(--border)'}`,
                      background: folderKind === opt.id ? 'var(--accent-dim)' : 'var(--surface)',
                      color: folderKind === opt.id ? 'var(--accent-text)' : 'var(--text-secondary)',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '10px' }}>
            <div>
              <label
                htmlFor="collection-editor-parent"
                style={{
                  display: 'block',
                  fontSize: '11.5px',
                  fontWeight: 600,
                  color: 'var(--text-secondary)',
                  marginBottom: '5px',
                }}
              >
                Parent Folder
              </label>
              <select
                id="collection-editor-parent"
                value={parentId || ''}
                onChange={(e) => setParentId(e.target.value || null)}
                style={{
                  width: '100%',
                  padding: '7px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                  fontSize: '12.5px',
                  outline: 'none',
                }}
              >
                <option value="">Top level (No parent)</option>
                {validParentOptions.map(({ collection: opt, depth }) => (
                  <option key={opt.id} value={opt.id}>
                    {`${'\u00A0\u00A0'.repeat(depth)}${depth > 0 ? '↳ ' : ''}${getCollectionSelectPrefix(opt.icon)}${opt.name}`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="collection-editor-description"
                style={{
                  display: 'block',
                  fontSize: '11.5px',
                  fontWeight: 600,
                  color: 'var(--text-secondary)',
                  marginBottom: '5px',
                }}
              >
                Description
              </label>
              <input
                id="collection-editor-description"
                type="text"
                maxLength={512}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional note or tooltip..."
                style={{
                  width: '100%',
                  padding: '7px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                  fontSize: '12.5px',
                  outline: 'none',
                }}
              />
            </div>
          </div>

          {/* Color Palette */}
          <div>
            <span
              style={{
                display: 'block',
                fontSize: '11.5px',
                fontWeight: 600,
                color: 'var(--text-secondary)',
                marginBottom: '6px',
              }}
            >
              Accent Color
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px' }}>
              {COLLECTION_PALETTE.map((swatch) => {
                const isActive = color.toLowerCase() === swatch.toLowerCase();
                return (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={`Select color ${swatch}`}
                    onClick={() => setColor(swatch)}
                    style={{
                      width: '22px',
                      height: '22px',
                      borderRadius: '50%',
                      background: swatch,
                      border: isActive ? '2px solid var(--text-primary)' : '2px solid transparent',
                      boxShadow: isActive ? '0 0 0 1px var(--bg-secondary) inset' : 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    {isActive && <Check size={11} color="#030712" strokeWidth={3} />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Icon Picker */}
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: '8px',
              }}
            >
              <div
                style={{
                  display: 'inline-flex',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  padding: '2px',
                  gap: '2px',
                }}
              >
                <button
                  type="button"
                  onClick={() => setIconTab('emoji')}
                  style={{
                    padding: '4px 10px',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    borderRadius: '3px',
                    background: iconTab === 'emoji' ? 'var(--surface-hover)' : 'transparent',
                    color: iconTab === 'emoji' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  Emoji
                </button>
                <button
                  type="button"
                  onClick={() => setIconTab('icons')}
                  style={{
                    padding: '4px 10px',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    borderRadius: '3px',
                    background: iconTab === 'icons' ? 'var(--surface-hover)' : 'transparent',
                    color: iconTab === 'icons' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  Icons
                </button>
              </div>

              {icon && (
                <button
                  type="button"
                  onClick={() => {
                    setIcon('');
                    setCustomEmoji('');
                    setError('');
                  }}
                  style={{
                    fontSize: '11px',
                    color: 'var(--text-muted)',
                    padding: '3px 6px',
                  }}
                >
                  Clear icon
                </button>
              )}
            </div>

            {iconTab === 'emoji' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
                    gap: '4px',
                    padding: '6px',
                    maxHeight: '216px',
                    overflowY: 'auto',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                  }}
                >
                  {COLLECTION_EMOJI_PRESETS.map((emoji) => {
                    const isSelected = icon === emoji;
                    return (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          setIcon(emoji);
                          setCustomEmoji(emoji);
                          setError('');
                        }}
                        aria-label={`Use emoji ${emoji}`}
                        style={{
                          height: '32px',
                          fontSize: '16px',
                          borderRadius: 'var(--radius-sm)',
                          background: isSelected ? 'var(--surface-hover)' : 'transparent',
                          border: isSelected ? '1px solid var(--accent)' : '1px solid transparent',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        {emoji}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="text"
                  value={customEmoji}
                  onChange={(e) => handleCustomEmojiChange(e.target.value)}
                  placeholder="Or paste any custom emoji (e.g. 🎯, 🧬, 🪐)"
                  maxLength={32}
                  style={{
                    width: '100%',
                    padding: '6px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-primary)',
                    fontSize: '12px',
                    outline: 'none',
                  }}
                />
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
                  gap: '4px',
                  padding: '6px',
                  maxHeight: '216px',
                  overflowY: 'auto',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                }}
              >
                {COLLECTION_LUCIDE_ICON_KEYS.map((key) => {
                  const formatted = formatLucideCollectionIcon(key);
                  const isSelected = icon === formatted;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setIcon(formatted);
                        setCustomEmoji('');
                        setError('');
                      }}
                      title={key.replace(/-/g, ' ')}
                      aria-label={`Use ${key.replace(/-/g, ' ')} icon`}
                      style={{
                        height: '32px',
                        borderRadius: 'var(--radius-sm)',
                        background: isSelected ? 'var(--surface-hover)' : 'transparent',
                        border: isSelected ? '1px solid var(--accent)' : '1px solid transparent',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      {renderLucideCollectionIcon(key, 15, color)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {error && (
            <p style={{ fontSize: '11.5px', color: 'var(--rose)', margin: 0 }}>{error}</p>
          )}

          {/* Footer Actions */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: mode === 'edit' && onDelete && collection ? 'space-between' : 'flex-end',
              gap: '8px',
              paddingTop: '6px',
              borderTop: '1px solid var(--border)',
            }}
          >
            {mode === 'edit' && onDelete && collection && (
              <button
                type="button"
                onClick={() => {
                  void (async () => {
                    const ok = await confirmAction({
                      title: 'Delete Folder',
                      message: `Delete folder "${collection.name}"? Subfolders move up one level and bookmarks remain in your library.`,
                      confirmLabel: 'Delete Folder',
                      destructive: true,
                    });
                    if (ok) {
                      onDelete(collection.id);
                      onClose();
                    }
                  })();
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '7px 10px',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--rose)',
                  fontSize: '12px',
                  fontWeight: 500,
                }}
              >
                <Trash2 size={13} />
                <span>Delete</span>
              </button>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                onClick={onClose}
                style={{
                  padding: '7px 12px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-secondary)',
                  fontSize: '12px',
                  fontWeight: 500,
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                style={{
                  padding: '7px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast, #030712)',
                  fontSize: '12px',
                  fontWeight: 600,
                }}
              >
                {mode === 'edit' ? 'Save Changes' : 'Create Folder'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
