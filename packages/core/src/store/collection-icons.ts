export const COLLECTION_LUCIDE_ICON_PREFIX = 'lucide:' as const;

/**
 * Curated 96-icon set (under 100) inspired by Zen Browser workspaces, Arc Spaces,
 * and Raindrop collections — covering organization, dev/AI, security, work/finance,
 * learning/media, travel/lifestyle, and nature/symbols with zero lazy-chunk bloat.
 */
export const COLLECTION_LUCIDE_ICON_KEYS = [
  // Core & Organization (12)
  'folder',
  'bookmark',
  'archive',
  'inbox',
  'layers',
  'layout-grid',
  'file-text',
  'library',
  'tags',
  'pin',
  'clock',
  'calendar',
  // Dev, Tech & AI (16)
  'code',
  'terminal',
  'git-branch',
  'bug',
  'cpu',
  'database',
  'server',
  'cloud',
  'wifi',
  'globe',
  'bot',
  'brain',
  'atom',
  'flask-conical',
  'wrench',
  'settings',
  // Security & Privacy (8)
  'shield',
  'lock',
  'key',
  'eye',
  'fingerprint',
  'scale',
  'alert-triangle',
  'flame',
  // Work, Business & Finance (12)
  'briefcase',
  'building-2',
  'bar-chart-3',
  'trending-up',
  'target',
  'rocket',
  'mail',
  'megaphone',
  'wallet',
  'credit-card',
  'shopping-bag',
  'ticket',
  // Learning & Media (16)
  'book',
  'book-open',
  'graduation-cap',
  'newspaper',
  'rss',
  'pen-tool',
  'palette',
  'image',
  'camera',
  'video',
  'film',
  'music',
  'headphones',
  'mic',
  'tv',
  'gamepad-2',
  // Lifestyle, Travel & Food (16)
  'home',
  'plane',
  'car',
  'bike',
  'train-front',
  'ship',
  'map',
  'map-pin',
  'compass',
  'utensils',
  'coffee',
  'pizza',
  'wine',
  'dumbbell',
  'heart',
  'shirt',
  // Nature, Fun & Symbols (16)
  'leaf',
  'sprout',
  'sun',
  'moon',
  'orbit',
  'droplet',
  'zap',
  'paw-print',
  'users',
  'gift',
  'party-popper',
  'trophy',
  'star',
  'sparkles',
  'lightbulb',
  'skull',
] as const;

export type CollectionLucideIconKey = (typeof COLLECTION_LUCIDE_ICON_KEYS)[number];

const LUCIDE_ICON_KEY_SET: ReadonlySet<string> = new Set(COLLECTION_LUCIDE_ICON_KEYS);

export const COLLECTION_EMOJI_PRESETS: readonly string[] = [
  // Core, Work & Dev
  '📁', '🔖', '📌', '🗂️', '📅', '⏰', '📊', '📈',
  '💼', '🏢', '🎯', '🚀', '💻', '🖥️', '🛠️', '⚙️',
  '🧠', '🤖', '🧪', '⚛️', '🌐', '☁️', '📡', '📦',
  // Security, Finance & Shopping
  '🔒', '🛡️', '🔑', '⚖️', '💰', '💳', '🛒', '🛍️',
  // Learning, Creative & Media
  '📚', '📖', '📝', '🎓', '📰', '🎨', '📸', '🎬',
  '📺', '🎵', '🎧', '🎙️', '🎮', '🎲', '♟️', '🧩',
  // Travel, Food & Lifestyle
  '🏠', '✈️', '🚗', '🚲', '🗺️', '🧭', '🏖️', '🏔️',
  '🍳', '☕', '🍕', '💪', '❤️', '🐾', '🌱', '⭐',
];

export type ParsedCollectionIcon =
  | { kind: 'lucide'; name: CollectionLucideIconKey }
  | { kind: 'emoji'; value: string };

const MAX_COLLECTION_ICON_LENGTH = 32;
const DISALLOWED_ICON_PATTERN = /(https?:|data:|javascript:|file:|[/\\<>])/i;

export function isCollectionLucideIconKey(value: string): value is CollectionLucideIconKey {
  return LUCIDE_ICON_KEY_SET.has(value);
}

export function formatLucideCollectionIcon(key: CollectionLucideIconKey): string {
  return `${COLLECTION_LUCIDE_ICON_PREFIX}${key}`;
}

/**
 * Validates and normalizes a collection icon value for storage and sync.
 * Only curated `lucide:<key>` identifiers and short native Unicode emoji
 * strings are allowed — external URLs and markup are always rejected so
 * collection icons remain strictly local and zero-knowledge.
 */
export function normalizeCollectionIcon(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_COLLECTION_ICON_LENGTH) {
    return undefined;
  }

  if (trimmed.startsWith(COLLECTION_LUCIDE_ICON_PREFIX)) {
    const key = trimmed.slice(COLLECTION_LUCIDE_ICON_PREFIX.length).trim().toLowerCase();
    if (!isCollectionLucideIconKey(key)) return undefined;
    return `${COLLECTION_LUCIDE_ICON_PREFIX}${key}`;
  }

  if (DISALLOWED_ICON_PATTERN.test(trimmed)) {
    return undefined;
  }

  // Reject plain ASCII words/identifiers so only emoji or prefixed Lucide keys are stored.
  if (/^[a-z0-9_.:-]+$/i.test(trimmed)) {
    return undefined;
  }

  return trimmed;
}

export function parseCollectionIcon(raw?: string | null): ParsedCollectionIcon | null {
  const normalized = normalizeCollectionIcon(raw);
  if (!normalized) return null;

  if (normalized.startsWith(COLLECTION_LUCIDE_ICON_PREFIX)) {
    const key = normalized.slice(COLLECTION_LUCIDE_ICON_PREFIX.length);
    if (isCollectionLucideIconKey(key)) {
      return { kind: 'lucide', name: key };
    }
    return null;
  }

  return { kind: 'emoji', value: normalized };
}

/**
 * Returns a plain-text prefix suitable for native `<select><option>` labels.
 * Native options cannot render inline SVG components, so only emoji icons are prefixed.
 */
export function getCollectionSelectPrefix(raw?: string | null): string {
  const parsed = parseCollectionIcon(raw);
  return parsed?.kind === 'emoji' ? `${parsed.value} ` : '';
}
