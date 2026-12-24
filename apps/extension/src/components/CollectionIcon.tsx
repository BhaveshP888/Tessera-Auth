import React, { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Atom,
  BarChart3,
  Bike,
  Book,
  BookOpen,
  Bookmark,
  Bot,
  Brain,
  Briefcase,
  Bug,
  Building2,
  Calendar,
  Camera,
  Car,
  Clock,
  Cloud,
  Code,
  Coffee,
  Compass,
  Cpu,
  CreditCard,
  Database,
  Droplet,
  Dumbbell,
  Eye,
  FileText,
  Film,
  Fingerprint,
  Flame,
  FlaskConical,
  Folder,
  Gamepad2,
  Gift,
  GitBranch,
  Globe,
  GraduationCap,
  Headphones,
  Heart,
  Home,
  Image,
  Inbox,
  Key,
  Layers,
  LayoutGrid,
  Leaf,
  Library,
  Lightbulb,
  Lock,
  Mail,
  Map,
  MapPin,
  Megaphone,
  Mic,
  Moon,
  Music,
  Newspaper,
  Orbit,
  Palette,
  PartyPopper,
  PawPrint,
  PenTool,
  Pin,
  Pizza,
  Plane,
  Rocket,
  Rss,
  Scale,
  Server,
  Settings,
  Shield,
  Ship,
  Shirt,
  ShoppingBag,
  Skull,
  Sparkles,
  Sprout,
  Star,
  Sun,
  Tags,
  Target,
  Terminal,
  Ticket,
  TrainFront,
  TrendingUp,
  Trophy,
  Tv,
  Users,
  Utensils,
  Video,
  Wallet,
  Wifi,
  Wine,
  Wrench,
  Zap,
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
  bookmark: Bookmark,
  archive: Archive,
  inbox: Inbox,
  layers: Layers,
  'layout-grid': LayoutGrid,
  'file-text': FileText,
  library: Library,
  tags: Tags,
  pin: Pin,
  clock: Clock,
  calendar: Calendar,
  code: Code,
  terminal: Terminal,
  'git-branch': GitBranch,
  bug: Bug,
  cpu: Cpu,
  database: Database,
  server: Server,
  cloud: Cloud,
  wifi: Wifi,
  globe: Globe,
  bot: Bot,
  brain: Brain,
  atom: Atom,
  'flask-conical': FlaskConical,
  wrench: Wrench,
  settings: Settings,
  shield: Shield,
  lock: Lock,
  key: Key,
  eye: Eye,
  fingerprint: Fingerprint,
  scale: Scale,
  'alert-triangle': AlertTriangle,
  flame: Flame,
  briefcase: Briefcase,
  'building-2': Building2,
  'bar-chart-3': BarChart3,
  'trending-up': TrendingUp,
  target: Target,
  rocket: Rocket,
  mail: Mail,
  megaphone: Megaphone,
  wallet: Wallet,
  'credit-card': CreditCard,
  'shopping-bag': ShoppingBag,
  ticket: Ticket,
  book: Book,
  'book-open': BookOpen,
  'graduation-cap': GraduationCap,
  newspaper: Newspaper,
  rss: Rss,
  'pen-tool': PenTool,
  palette: Palette,
  image: Image,
  camera: Camera,
  video: Video,
  film: Film,
  music: Music,
  headphones: Headphones,
  mic: Mic,
  tv: Tv,
  'gamepad-2': Gamepad2,
  home: Home,
  plane: Plane,
  car: Car,
  bike: Bike,
  'train-front': TrainFront,
  ship: Ship,
  map: Map,
  'map-pin': MapPin,
  compass: Compass,
  utensils: Utensils,
  coffee: Coffee,
  pizza: Pizza,
  wine: Wine,
  dumbbell: Dumbbell,
  heart: Heart,
  shirt: Shirt,
  leaf: Leaf,
  sprout: Sprout,
  sun: Sun,
  moon: Moon,
  orbit: Orbit,
  droplet: Droplet,
  zap: Zap,
  'paw-print': PawPrint,
  users: Users,
  gift: Gift,
  'party-popper': PartyPopper,
  trophy: Trophy,
  star: Star,
  sparkles: Sparkles,
  lightbulb: Lightbulb,
  skull: Skull,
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
          maxHeight: '132px',
          overflowY: 'auto',
        }}
      >
        {tab === 'emoji'
          ? COLLECTION_EMOJI_PRESETS.map((emoji) => {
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
          : COLLECTION_LUCIDE_ICON_KEYS.map((key) => {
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
