import React from 'react';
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

export function renderLucideCollectionIcon(
  key: CollectionLucideIconKey,
  size: number,
  color: string,
): React.ReactNode {
  const Icon = LUCIDE_ICON_MAP[key] || Folder;
  return (
    <Icon
      size={size}
      strokeWidth={1.9}
      aria-hidden="true"
      style={{ color, flexShrink: 0 }}
    />
  );
}

export interface CollectionIconProps {
  icon?: string | null;
  color: string;
  size?: number;
  dotSize?: number;
  fallback?: 'dot' | 'folder';
  ring?: boolean;
}

export const CollectionIcon: React.FC<CollectionIconProps> = ({
  icon,
  color,
  size = 14,
  dotSize = 7,
  fallback = 'dot',
  ring = false,
}) => {
  const parsed = parseCollectionIcon(icon);

  if (parsed?.kind === 'lucide') {
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: `${size}px`,
          height: `${size}px`,
          flexShrink: 0,
        }}
      >
        {renderLucideCollectionIcon(parsed.name, size, color)}
      </span>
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
        display: 'inline-block',
        width: `${dotSize}px`,
        height: `${dotSize}px`,
        borderRadius: '50%',
        background: color,
        border: ring ? '2px solid var(--text-primary)' : 'none',
        flexShrink: 0,
        transition: 'all 0.15s ease',
      }}
    />
  );
};
