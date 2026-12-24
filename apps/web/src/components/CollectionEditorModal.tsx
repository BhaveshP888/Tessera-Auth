import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Trash2, Check, Search, Shuffle, Loader2 } from 'lucide-react';
import type { Collection } from '@tessera/schemas';
import {
  COLLECTION_EMOJI_CATEGORIES,
  COLLECTION_PALETTE,
  buildCollectionTree,
  formatLucideCollectionIcon,
  getCollectionColor,
  getCollectionDescendantIds,
  getCollectionSelectPrefix,
  normalizeHexColor,
  parseCollectionIcon,
  searchCollectionEmojis,
  type CollectionEmojiCategory,
  type CollectionTreeNode,
} from '@tessera/core';
import { CollectionIcon } from './CollectionIcon.js';
import {
  getCachedLucideCatalog,
  loadFullLucideCatalog,
  searchLucideCatalog,
  type LucideCatalog,
} from './lucide-catalog.js';

const ICONS_PAGE_SIZE = 96;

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
    iconColor: string | null;
  }) => void;
  onDelete?: (id: string) => void;
}

const pickRandomPaletteColor = (current: string): string => {
  const candidates = COLLECTION_PALETTE.filter(
    (swatch) => swatch.toLowerCase() !== current.toLowerCase(),
  );
  if (candidates.length === 0) return COLLECTION_PALETTE[0]!;
  return candidates[Math.floor(Math.random() * candidates.length)]!;
};

interface ColorControlsProps {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  onShuffle: () => void;
  extraAction?: React.ReactNode;
}

const ColorControls: React.FC<ColorControlsProps> = ({
  label,
  value,
  onChange,
  onShuffle,
  extraAction,
}) => {
  const [hexDraft, setHexDraft] = useState(value);

  useEffect(() => {
    setHexDraft(value);
  }, [value]);

  const handleHexInput = (raw: string) => {
    setHexDraft(raw);
    const normalized = normalizeHexColor(raw.startsWith('#') ? raw : `#${raw}`);
    if (normalized) {
      onChange(normalized);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <span style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)' }}>
          {label}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          {extraAction}
          <button
            type="button"
            onClick={onShuffle}
            title="Pick a random color"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '10.5px',
              color: 'var(--text-muted)',
              padding: '2px 6px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              cursor: 'pointer',
            }}
          >
            <Shuffle size={10} />
            <span>Random</span>
          </button>
          <label
            title="Pick any custom color"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 6px 2px 3px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              cursor: 'pointer',
            }}
          >
            <input
              type="color"
              value={normalizeHexColor(value) || '#38bdf8'}
              onChange={(e) => onChange(e.target.value)}
              aria-label={`Custom ${label.toLowerCase()} picker`}
              style={{
                width: '18px',
                height: '18px',
                padding: 0,
                border: 'none',
                borderRadius: '3px',
                background: 'transparent',
                cursor: 'pointer',
              }}
            />
            <input
              type="text"
              value={hexDraft}
              onChange={(e) => handleHexInput(e.target.value)}
              aria-label={`${label} hex value`}
              maxLength={7}
              style={{
                width: '60px',
                border: 'none',
                background: 'transparent',
                color: 'var(--text-primary)',
                fontSize: '11px',
                fontFamily: 'var(--font-mono)',
                outline: 'none',
              }}
            />
          </label>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
        {COLLECTION_PALETTE.map((swatch) => {
          const isActive = value.toLowerCase() === swatch.toLowerCase();
          return (
            <button
              key={swatch}
              type="button"
              aria-label={`Select ${label.toLowerCase()} ${swatch}`}
              onClick={() => onChange(swatch)}
              style={{
                width: '20px',
                height: '20px',
                borderRadius: '50%',
                background: swatch,
                border: isActive ? '2px solid var(--text-primary)' : '1px solid rgba(255,255,255,0.12)',
                boxShadow: isActive ? '0 0 0 1px var(--bg-secondary) inset' : 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              {isActive && <Check size={10} color="#030712" strokeWidth={3} />}
            </button>
          );
        })}
      </div>
    </div>
  );
};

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
  const [customIconColor, setCustomIconColor] = useState<string>('');
  const [parentId, setParentId] = useState<string | null>(null);
  const [icon, setIcon] = useState<string>('');
  const [customEmoji, setCustomEmoji] = useState('');
  const [iconTab, setIconTab] = useState<'icons' | 'emoji'>('icons');
  const [iconQuery, setIconQuery] = useState('');
  const [iconPageLimit, setIconPageLimit] = useState(ICONS_PAGE_SIZE);
  const [emojiQuery, setEmojiQuery] = useState('');
  const [emojiCategory, setEmojiCategory] = useState<CollectionEmojiCategory | 'All'>('All');
  const [lucideCatalog, setLucideCatalog] = useState<LucideCatalog | null>(() =>
    getCachedLucideCatalog(),
  );
  const [isLoadingIcons, setIsLoadingIcons] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    if (mode === 'edit' && collection) {
      setName(collection.name);
      setDescription(collection.description || '');
      setColor(getCollectionColor(collection.name, collection.color));
      setCustomIconColor(collection.iconColor || '');
      setParentId(collection.parentId || null);
      setIcon(collection.icon || '');
      const parsed = parseCollectionIcon(collection.icon);
      setIconTab(parsed?.kind === 'emoji' ? 'emoji' : 'icons');
      setCustomEmoji(parsed?.kind === 'emoji' ? parsed.value : '');
    } else {
      setName('');
      setDescription('');
      setColor(pickRandomPaletteColor(''));
      setCustomIconColor('');
      setParentId(initialParentId || null);
      setIcon('');
      setIconTab('icons');
      setCustomEmoji('');
    }
    setIconQuery('');
    setIconPageLimit(ICONS_PAGE_SIZE);
    setEmojiQuery('');
    setEmojiCategory('All');
    setError('');
  }, [isOpen, mode, collection, initialParentId]);

  useEffect(() => {
    if (!isOpen || iconTab !== 'icons' || lucideCatalog) return;
    let isMounted = true;
    setIsLoadingIcons(true);
    void loadFullLucideCatalog()
      .then((catalog) => {
        if (isMounted) setLucideCatalog(catalog);
      })
      .finally(() => {
        if (isMounted) setIsLoadingIcons(false);
      });
    return () => {
      isMounted = false;
    };
  }, [isOpen, iconTab, lucideCatalog]);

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

  const matchingIcons = useMemo(() => {
    if (!lucideCatalog) return [];
    return searchLucideCatalog(lucideCatalog, iconQuery);
  }, [lucideCatalog, iconQuery]);

  const visibleIcons = useMemo(
    () => matchingIcons.slice(0, iconPageLimit),
    [matchingIcons, iconPageLimit],
  );

  const matchingEmojis = useMemo(
    () => searchCollectionEmojis(emojiQuery, emojiCategory),
    [emojiQuery, emojiCategory],
  );

  if (!isOpen || typeof document === 'undefined') return null;

  const effectiveIconColor = normalizeHexColor(customIconColor) || color;
  const parsedCurrentIcon = parseCollectionIcon(icon);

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

    const normalizedCustomIconColor = normalizeHexColor(customIconColor) || null;
    onSave({
      name: trimmedName,
      description: description.trim() || undefined,
      color,
      parentId,
      icon: icon.trim() ? icon.trim() : null,
      iconColor: normalizedCustomIconColor,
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
          maxWidth: '540px',
          maxHeight: '92vh',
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
                width: '32px',
                height: '32px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: `1px solid ${color}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <CollectionIcon
                icon={icon}
                color={effectiveIconColor}
                size={18}
                dotSize={9}
                fallback="folder"
              />
            </div>
            <div style={{ minWidth: 0 }}>
              <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
                {mode === 'edit' ? 'Edit Collection' : 'New Collection'}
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
                {name.trim() || 'Search 1,550+ icons, 180+ emojis, or pick any custom color'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close collection editor"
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
          {/* Name & Parent */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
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
                placeholder="e.g. Engineering..."
                style={{
                  width: '100%',
                  padding: '7px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                  fontSize: '13px',
                  outline: 'none',
                }}
              />
            </div>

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
                <option value="">Top level</option>
                {validParentOptions.map(({ collection: opt, depth }) => (
                  <option key={opt.id} value={opt.id}>
                    {`${'\u00A0\u00A0'.repeat(depth)}${depth > 0 ? '↳ ' : ''}${getCollectionSelectPrefix(opt.icon)}${opt.name}`}
                  </option>
                ))}
              </select>
            </div>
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

          {/* Folder Color + Independent Icon Color */}
          <ColorControls
            label="Folder Color"
            value={color}
            onChange={setColor}
            onShuffle={() => setColor(pickRandomPaletteColor(color))}
          />

          {parsedCurrentIcon?.kind !== 'emoji' && (
            <ColorControls
              label="Icon Color"
              value={effectiveIconColor}
              onChange={setCustomIconColor}
              onShuffle={() => setCustomIconColor(pickRandomPaletteColor(effectiveIconColor))}
              extraAction={
                customIconColor ? (
                  <button
                    type="button"
                    onClick={() => setCustomIconColor('')}
                    style={{
                      fontSize: '10.5px',
                      color: 'var(--text-muted)',
                      padding: '2px 6px',
                      cursor: 'pointer',
                    }}
                  >
                    Match folder
                  </button>
                ) : null
              }
            />
          )}

          {/* Icon & Emoji Picker */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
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
                  onClick={() => setIconTab('icons')}
                  style={{
                    padding: '4px 12px',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    borderRadius: '3px',
                    background: iconTab === 'icons' ? 'var(--surface-hover)' : 'transparent',
                    color: iconTab === 'icons' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  Icons {lucideCatalog ? `(${lucideCatalog.entries.length})` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => setIconTab('emoji')}
                  style={{
                    padding: '4px 12px',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    borderRadius: '3px',
                    background: iconTab === 'emoji' ? 'var(--surface-hover)' : 'transparent',
                    color: iconTab === 'emoji' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  Emoji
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

            {iconTab === 'icons' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Search
                    size={13}
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      left: '9px',
                      color: 'var(--text-muted)',
                      pointerEvents: 'none',
                    }}
                  />
                  <input
                    type="search"
                    value={iconQuery}
                    onChange={(e) => {
                      setIconQuery(e.target.value);
                      setIconPageLimit(ICONS_PAGE_SIZE);
                    }}
                    placeholder="Search icons (e.g. rocket, shield, music, chart, code)..."
                    aria-label="Search icons"
                    style={{
                      width: '100%',
                      padding: '7px 10px 7px 29px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                      fontSize: '12px',
                      outline: 'none',
                    }}
                  />
                </div>

                <div
                  style={{
                    maxHeight: '220px',
                    overflowY: 'auto',
                    padding: '6px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                  }}
                >
                  {isLoadingIcons ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '8px',
                        padding: '28px 0',
                        fontSize: '12px',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <Loader2 size={14} className="animate-spin" />
                      <span>Loading full icon library...</span>
                    </div>
                  ) : visibleIcons.length === 0 ? (
                    <div
                      style={{
                        padding: '24px 0',
                        textAlign: 'center',
                        fontSize: '12px',
                        color: 'var(--text-muted)',
                      }}
                    >
                      No icons match "{iconQuery}".
                    </div>
                  ) : (
                    <>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(10, minmax(0, 1fr))',
                          gap: '4px',
                        }}
                      >
                        {visibleIcons.map(({ key, label, icon: IconComponent }) => {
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
                              title={label}
                              aria-label={`Use ${label} icon`}
                              style={{
                                height: '32px',
                                borderRadius: 'var(--radius-sm)',
                                background: isSelected ? 'var(--surface-hover)' : 'transparent',
                                border: isSelected
                                  ? `1px solid ${effectiveIconColor}`
                                  : '1px solid transparent',
                                color: isSelected ? effectiveIconColor : 'var(--text-secondary)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                              }}
                            >
                              <IconComponent size={16} strokeWidth={1.9} aria-hidden="true" />
                            </button>
                          );
                        })}
                      </div>

                      {matchingIcons.length > visibleIcons.length && (
                        <button
                          type="button"
                          onClick={() => setIconPageLimit((prev) => prev + ICONS_PAGE_SIZE)}
                          style={{
                            width: '100%',
                            marginTop: '8px',
                            padding: '6px 10px',
                            borderRadius: 'var(--radius-sm)',
                            border: '1px solid var(--border)',
                            background: 'var(--bg-secondary)',
                            color: 'var(--text-secondary)',
                            fontSize: '11.5px',
                            cursor: 'pointer',
                          }}
                        >
                          Show more ({matchingIcons.length - visibleIcons.length} remaining)
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Search
                    size={13}
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      left: '9px',
                      color: 'var(--text-muted)',
                      pointerEvents: 'none',
                    }}
                  />
                  <input
                    type="search"
                    value={emojiQuery}
                    onChange={(e) => setEmojiQuery(e.target.value)}
                    placeholder="Search emojis (e.g. code, travel, coffee, game, book)..."
                    aria-label="Search emojis"
                    style={{
                      width: '100%',
                      padding: '7px 10px 7px 29px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                      fontSize: '12px',
                      outline: 'none',
                    }}
                  />
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                  {(['All', ...COLLECTION_EMOJI_CATEGORIES] as const).map((cat) => {
                    const active = emojiCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setEmojiCategory(cat)}
                        style={{
                          padding: '3px 8px',
                          fontSize: '10.5px',
                          borderRadius: '999px',
                          border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                          background: active ? 'var(--surface-hover)' : 'transparent',
                          color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                          cursor: 'pointer',
                        }}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>

                <div
                  style={{
                    maxHeight: '190px',
                    overflowY: 'auto',
                    padding: '6px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                  }}
                >
                  {matchingEmojis.length === 0 ? (
                    <div
                      style={{
                        padding: '20px 0',
                        textAlign: 'center',
                        fontSize: '12px',
                        color: 'var(--text-muted)',
                      }}
                    >
                      No emojis match "{emojiQuery}". Try pasting any emoji below.
                    </div>
                  ) : (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(10, minmax(0, 1fr))',
                        gap: '4px',
                      }}
                    >
                      {matchingEmojis.map((entry) => {
                        const isSelected = icon === entry.emoji;
                        return (
                          <button
                            key={`${entry.category}-${entry.emoji}`}
                            type="button"
                            title={entry.name}
                            onClick={() => {
                              setIcon(entry.emoji);
                              setCustomEmoji(entry.emoji);
                              setError('');
                            }}
                            aria-label={`Use emoji ${entry.name}`}
                            style={{
                              height: '32px',
                              fontSize: '16px',
                              borderRadius: 'var(--radius-sm)',
                              background: isSelected ? 'var(--surface-hover)' : 'transparent',
                              border: isSelected
                                ? '1px solid var(--accent)'
                                : '1px solid transparent',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                            }}
                          >
                            {entry.emoji}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div>
                  <input
                    type="text"
                    value={customEmoji}
                    onChange={(e) => handleCustomEmojiChange(e.target.value)}
                    placeholder="Or paste any Unicode emoji (press Win + . or Cmd + Ctrl + Space)"
                    maxLength={64}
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
                  if (
                    window.confirm(
                      `Delete collection "${collection.name}"? Subcollections move up one level and bookmarks remain in your library.`,
                    )
                  ) {
                    onDelete(collection.id);
                    onClose();
                  }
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
                {mode === 'edit' ? 'Save Changes' : 'Create Collection'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
