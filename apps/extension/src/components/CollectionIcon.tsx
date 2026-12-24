import React, { useEffect, useMemo, useState } from 'react';
import {
  Book,
  Bookmark,
  Briefcase,
  Camera,
  Cloud,
  Code,
  Compass,
  Cpu,
  Database,
  Film,
  Folder,
  Gamepad2,
  Globe,
  GraduationCap,
  Heart,
  Home,
  Key,
  Lightbulb,
  Loader2,
  Lock,
  MapPin,
  Music,
  Newspaper,
  Palette,
  Plane,
  Search,
  Shield,
  ShoppingBag,
  Shuffle,
  Sparkles,
  Star,
  Terminal,
  Utensils,
  Wallet,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import {
  COLLECTION_PALETTE,
  formatLucideCollectionIcon,
  normalizeHexColor,
  parseCollectionIcon,
  searchCollectionEmojis,
  type FeaturedCollectionLucideIconKey,
} from '@tessera/core';
import {
  getCachedLucideCatalog,
  loadFullLucideCatalog,
  searchLucideCatalog,
  type LucideCatalog,
} from './lucide-catalog.js';

const STARTER_LUCIDE_ICON_MAP: Record<FeaturedCollectionLucideIconKey, LucideIcon> = {
  folder: Folder,
  book: Book,
  code: Code,
  terminal: Terminal,
  globe: Globe,
  shield: Shield,
  lock: Lock,
  key: Key,
  briefcase: Briefcase,
  'graduation-cap': GraduationCap,
  sparkles: Sparkles,
  star: Star,
  heart: Heart,
  bookmark: Bookmark,
  palette: Palette,
  camera: Camera,
  music: Music,
  'gamepad-2': Gamepad2,
  film: Film,
  newspaper: Newspaper,
  wrench: Wrench,
  cpu: Cpu,
  database: Database,
  cloud: Cloud,
  compass: Compass,
  'map-pin': MapPin,
  'shopping-bag': ShoppingBag,
  wallet: Wallet,
  utensils: Utensils,
  plane: Plane,
  home: Home,
  lightbulb: Lightbulb,
};

function resolveLucideIconSync(key: string): LucideIcon | null {
  const starter = STARTER_LUCIDE_ICON_MAP[key as FeaturedCollectionLucideIconKey];
  if (starter) return starter;
  return getCachedLucideCatalog()?.byKey.get(key) || null;
}

export interface CollectionIconProps {
  icon?: string | null;
  color: string;
  size?: number;
  dotSize?: number;
  fallback?: 'dot' | 'folder';
}

export const CollectionIcon: React.FC<CollectionIconProps> = ({
  icon,
  color,
  size = 12,
  dotSize = 6,
  fallback = 'dot',
}) => {
  const parsed = parseCollectionIcon(icon);
  const [, setCatalogVersion] = useState(0);

  const needsFullCatalog =
    parsed?.kind === 'lucide' && !resolveLucideIconSync(parsed.name);

  useEffect(() => {
    if (!needsFullCatalog) return;
    let isMounted = true;
    void loadFullLucideCatalog().then(() => {
      if (isMounted) setCatalogVersion((v) => v + 1);
    });
    return () => {
      isMounted = false;
    };
  }, [needsFullCatalog]);

  if (parsed?.kind === 'lucide') {
    const Icon = resolveLucideIconSync(parsed.name) || Folder;
    return (
      <Icon
        size={size}
        strokeWidth={1.9}
        aria-hidden="true"
        style={{ color, flexShrink: 0 }}
      />
    );
  }

  if (parsed?.kind === 'emoji') {
    return (
      <span
        aria-hidden="true"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: `${size}px`,
          height: `${size}px`,
          fontSize: `${Math.max(size - 1, 10)}px`,
          lineHeight: 1,
          flexShrink: 0,
        }}
      >
        {parsed.value}
      </span>
    );
  }

  if (fallback === 'folder') {
    return (
      <Folder
        size={size}
        strokeWidth={1.9}
        aria-hidden="true"
        style={{ color, flexShrink: 0 }}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      style={{
        width: `${dotSize}px`,
        height: `${dotSize}px`,
        borderRadius: '50%',
        background: color,
        flexShrink: 0,
      }}
    />
  );
};

export interface CollectionIconPickerProps {
  value: string;
  onChange: (nextIcon: string) => void;
  color?: string;
  onColorChange?: (nextColor: string) => void;
}

const ICONS_PAGE_SIZE = 48;

export const CollectionIconPicker: React.FC<CollectionIconPickerProps> = ({
  value,
  onChange,
  color = '#38bdf8',
  onColorChange,
}) => {
  const [tab, setTab] = useState<'icons' | 'emoji'>('icons');
  const [query, setQuery] = useState('');
  const [iconLimit, setIconLimit] = useState(ICONS_PAGE_SIZE);
  const [customEmoji, setCustomEmoji] = useState('');
  const [lucideCatalog, setLucideCatalog] = useState<LucideCatalog | null>(() =>
    getCachedLucideCatalog(),
  );
  const [isLoadingIcons, setIsLoadingIcons] = useState(false);

  useEffect(() => {
    if (tab !== 'icons' || lucideCatalog) return;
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
  }, [tab, lucideCatalog]);

  const matchingIcons = useMemo(() => {
    if (!lucideCatalog) return [];
    return searchLucideCatalog(lucideCatalog, query);
  }, [lucideCatalog, query]);

  const visibleIcons = useMemo(
    () => matchingIcons.slice(0, iconLimit),
    [matchingIcons, iconLimit],
  );

  const matchingEmojis = useMemo(() => searchCollectionEmojis(query), [query]);

  const handleShuffleColor = () => {
    if (!onColorChange) return;
    const candidates = COLLECTION_PALETTE.filter(
      (swatch) => swatch.toLowerCase() !== color.toLowerCase(),
    );
    const next =
      candidates[Math.floor(Math.random() * candidates.length)] || COLLECTION_PALETTE[0]!;
    onColorChange(next);
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '6px',
        borderRadius: 'var(--radius-sm)',
        border: '1px solid var(--border)',
        background: 'var(--bg-secondary)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '6px',
        }}
      >
        <div style={{ display: 'inline-flex', gap: '4px' }}>
          <button
            type="button"
            className={`tessera-btn tessera-btn-compact ${tab === 'icons' ? 'tessera-btn-secondary' : 'tessera-btn-ghost'}`}
            onClick={() => {
              setTab('icons');
              setQuery('');
              setIconLimit(ICONS_PAGE_SIZE);
            }}
            style={{ fontSize: '11px', padding: '3px 8px' }}
          >
            Icons
          </button>
          <button
            type="button"
            className={`tessera-btn tessera-btn-compact ${tab === 'emoji' ? 'tessera-btn-secondary' : 'tessera-btn-ghost'}`}
            onClick={() => {
              setTab('emoji');
              setQuery('');
            }}
            style={{ fontSize: '11px', padding: '3px 8px' }}
          >
            Emoji
          </button>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
          {onColorChange && (
            <>
              <input
                type="color"
                value={normalizeHexColor(color) || '#38bdf8'}
                onChange={(e) => onColorChange(e.target.value)}
                aria-label="Pick icon color"
                title="Pick any icon color"
                style={{
                  width: '20px',
                  height: '20px',
                  padding: 0,
                  border: '1px solid var(--border)',
                  borderRadius: '4px',
                  background: 'transparent',
                  cursor: 'pointer',
                }}
              />
              <button
                type="button"
                className="tessera-btn tessera-btn-ghost tessera-btn-compact"
                onClick={handleShuffleColor}
                title="Random color"
                aria-label="Random color"
                style={{ padding: '2px 4px' }}
              >
                <Shuffle size={11} aria-hidden="true" />
              </button>
            </>
          )}
          {value && (
            <button
              type="button"
              className="tessera-btn tessera-btn-ghost tessera-btn-compact"
              onClick={() => {
                onChange('');
                setCustomEmoji('');
              }}
              style={{ fontSize: '10.5px', padding: '2px 6px' }}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
        <Search
          size={11}
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: '7px',
            color: 'var(--text-muted)',
            pointerEvents: 'none',
          }}
        />
        <input
          type="search"
          className="tessera-input"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIconLimit(ICONS_PAGE_SIZE);
          }}
          placeholder={tab === 'icons' ? 'Search 1,550+ icons...' : 'Search emojis...'}
          aria-label={tab === 'icons' ? 'Search icons' : 'Search emojis'}
          style={{ padding: '4px 8px 4px 23px', fontSize: '11px' }}
        />
      </div>

      <div style={{ maxHeight: '132px', overflowY: 'auto' }}>
        {tab === 'icons' ? (
          isLoadingIcons ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                padding: '16px 0',
                fontSize: '11px',
                color: 'var(--text-muted)',
              }}
            >
              <Loader2 size={12} className="animate-spin" />
              <span>Loading icons...</span>
            </div>
          ) : visibleIcons.length === 0 ? (
            <div
              style={{
                padding: '12px 0',
                textAlign: 'center',
                fontSize: '11px',
                color: 'var(--text-muted)',
              }}
            >
              No matching icons
            </div>
          ) : (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
                  gap: '3px',
                }}
              >
                {visibleIcons.map(({ key, label, icon: Icon }) => {
                  const formatted = formatLucideCollectionIcon(key);
                  const selected = value === formatted;
                  return (
                    <button
                      key={key}
                      type="button"
                      title={label}
                      aria-label={`Use ${label} icon`}
                      onClick={() => onChange(selected ? '' : formatted)}
                      style={{
                        height: '26px',
                        borderRadius: '4px',
                        border: selected ? `1px solid ${color}` : '1px solid transparent',
                        background: selected ? 'var(--surface-hover)' : 'transparent',
                        color: selected ? color : 'var(--text-secondary)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Icon size={13} strokeWidth={1.9} aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
              {matchingIcons.length > visibleIcons.length && (
                <button
                  type="button"
                  className="tessera-btn tessera-btn-ghost tessera-btn-compact"
                  onClick={() => setIconLimit((prev) => prev + ICONS_PAGE_SIZE)}
                  style={{ width: '100%', marginTop: '4px', fontSize: '10.5px' }}
                >
                  Show more ({matchingIcons.length - visibleIcons.length} left)
                </button>
              )}
            </>
          )
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
                gap: '3px',
              }}
            >
              {matchingEmojis.map((entry) => {
                const selected = value === entry.emoji;
                return (
                  <button
                    key={`${entry.category}-${entry.emoji}`}
                    type="button"
                    title={entry.name}
                    aria-label={`Use emoji ${entry.name}`}
                    onClick={() => {
                      onChange(selected ? '' : entry.emoji);
                      setCustomEmoji(selected ? '' : entry.emoji);
                    }}
                    style={{
                      height: '26px',
                      fontSize: '13px',
                      borderRadius: '4px',
                      border: selected ? '1px solid var(--accent)' : '1px solid transparent',
                      background: selected ? 'var(--surface-hover)' : 'transparent',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {entry.emoji}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              className="tessera-input"
              value={customEmoji}
              onChange={(e) => {
                const raw = e.target.value;
                setCustomEmoji(raw);
                const parsed = parseCollectionIcon(raw);
                if (!raw.trim()) onChange('');
                else if (parsed?.kind === 'emoji') onChange(parsed.value);
              }}
              placeholder="Or paste any emoji (Win + .)"
              aria-label="Custom emoji"
              style={{ padding: '4px 8px', fontSize: '11px' }}
            />
          </div>
        )}
      </div>
    </div>
  );
};
