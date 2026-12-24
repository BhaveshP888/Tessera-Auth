export const COLLECTION_LUCIDE_ICON_PREFIX = 'lucide:' as const;

export const COLLECTION_LUCIDE_ICON_KEYS = [
  'folder',
  'book',
  'code',
  'terminal',
  'globe',
  'shield',
  'lock',
  'key',
  'briefcase',
  'graduation-cap',
  'sparkles',
  'star',
  'heart',
  'bookmark',
  'palette',
  'camera',
  'music',
  'gamepad-2',
  'film',
  'newspaper',
  'wrench',
  'cpu',
  'database',
  'cloud',
  'compass',
  'map-pin',
  'shopping-bag',
  'wallet',
  'utensils',
  'plane',
  'home',
  'lightbulb',
] as const;

export type CollectionLucideIconKey = (typeof COLLECTION_LUCIDE_ICON_KEYS)[number];

const LUCIDE_ICON_KEY_SET: ReadonlySet<string> = new Set(COLLECTION_LUCIDE_ICON_KEYS);

export const COLLECTION_EMOJI_PRESETS: readonly string[] = [
  '📚',
  '🧠',
  '💻',
  '🛠️',
  '🌐',
  '🎨',
  '🎬',
  '🎵',
  '🎮',
  '📸',
  '📝',
  '💼',
  '🎓',
  '🔒',
  '🛡️',
  '🔑',
  '✈️',
  '🏠',
  '🍳',
  '💰',
  '🛒',
  '⭐',
  '❤️',
  '🔥',
  '⚡',
  '🧭',
  '🚀',
  '🧪',
  '📰',
  '🎧',
  '🏆',
  '🌱',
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
