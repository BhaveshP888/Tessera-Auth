import React, { useState } from 'react';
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
  Lock,
  MapPin,
  Music,
  Newspaper,
  Palette,
  Plane,
  Shield,
  ShoppingBag,
  Sparkles,
  Star,
  Terminal,
  Utensils,
  Wallet,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import {
  COLLECTION_EMOJI_PRESETS,
  COLLECTION_LUCIDE_ICON_KEYS,
  formatLucideCollectionIcon,
  parseCollectionIcon,
  type CollectionLucideIconKey,
} from '@tessera/core';

const LUCIDE_ICON_MAP: Record<CollectionLucideIconKey, LucideIcon> = {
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

  if (parsed?.kind === 'lucide') {
    const Icon = LUCIDE_ICON_MAP[parsed.name] || Folder;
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
}

export const CollectionIconPicker: React.FC<CollectionIconPickerProps> = ({
  value,
  onChange,
}) => {
  const [tab, setTab] = useState<'emoji' | 'icons'>('emoji');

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
            className={`tessera-btn tessera-btn-compact ${tab === 'emoji' ? 'tessera-btn-secondary' : 'tessera-btn-ghost'}`}
            onClick={() => setTab('emoji')}
            style={{ fontSize: '11px', padding: '3px 8px' }}
          >
            Emoji
          </button>
          <button
            type="button"
            className={`tessera-btn tessera-btn-compact ${tab === 'icons' ? 'tessera-btn-secondary' : 'tessera-btn-ghost'}`}
            onClick={() => setTab('icons')}
            style={{ fontSize: '11px', padding: '3px 8px' }}
          >
            Icons
          </button>
        </div>
        {value && (
          <button
            type="button"
            className="tessera-btn tessera-btn-ghost tessera-btn-compact"
            onClick={() => onChange('')}
            style={{ fontSize: '10.5px', padding: '2px 6px' }}
          >
            Clear
          </button>
        )}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
          gap: '3px',
        }}
      >
        {tab === 'emoji'
          ? COLLECTION_EMOJI_PRESETS.slice(0, 16).map((emoji) => {
              const selected = value === emoji;
              return (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`Use emoji ${emoji}`}
                  onClick={() => onChange(selected ? '' : emoji)}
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
                  {emoji}
                </button>
              );
            })
          : COLLECTION_LUCIDE_ICON_KEYS.slice(0, 16).map((key) => {
              const formatted = formatLucideCollectionIcon(key);
              const selected = value === formatted;
              const Icon = LUCIDE_ICON_MAP[key];
              return (
                <button
                  key={key}
                  type="button"
                  title={key.replace(/-/g, ' ')}
                  aria-label={`Use ${key.replace(/-/g, ' ')} icon`}
                  onClick={() => onChange(selected ? '' : formatted)}
                  style={{
                    height: '26px',
                    borderRadius: '4px',
                    border: selected ? '1px solid var(--accent)' : '1px solid transparent',
                    background: selected ? 'var(--surface-hover)' : 'transparent',
                    color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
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
    </div>
  );
};
