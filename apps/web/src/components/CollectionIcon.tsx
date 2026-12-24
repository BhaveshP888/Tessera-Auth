import React, { useEffect, useState } from 'react';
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
  parseCollectionIcon,
  type FeaturedCollectionLucideIconKey,
} from '@tessera/core';
import { getCachedLucideCatalog, loadFullLucideCatalog } from './lucide-catalog.js';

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
  const cached = getCachedLucideCatalog();
  return cached?.byKey.get(key) || null;
}

export function renderLucideCollectionIcon(
  key: string,
  size: number,
  color: string,
): React.ReactNode {
  const Icon = resolveLucideIconSync(key) || Folder;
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
        <Icon
          size={size}
          strokeWidth={1.9}
          aria-hidden="true"
          style={{ color, flexShrink: 0 }}
        />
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
