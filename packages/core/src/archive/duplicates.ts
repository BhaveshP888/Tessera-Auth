import type {
  ArchiveSnapshot,
  Bookmark,
  Highlight,
  LinkHealth,
  ReaderContent,
} from '@tessera/schemas';

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'yclid',
  '_hsenc',
  '_hsmi',
  'ref_src',
]);

/**
 * Normalizes an absolute HTTP(S) URL for duplicate grouping. Invalid URLs
 * return an empty string.
 */
export function normalizeDuplicateUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const keysToDelete: string[] = [];
    for (const key of parsed.searchParams.keys()) {
      const lowerKey = key.toLowerCase();
      if (lowerKey.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lowerKey)) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      parsed.searchParams.delete(key);
    }
    parsed.searchParams.sort();
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const search = parsed.searchParams.toString();
    return `${parsed.origin}${cleanPath}${search ? `?${search}` : ''}${parsed.hash}`;
  } catch {
    return '';
  }
}

export interface DuplicateGroup {
  key: string;
  bookmarks: Bookmark[];
}

export interface FindDuplicateGroupsOptions {
  isVaultUnlocked?: boolean;
}

/**
 * Groups active, visible bookmarks that share the same normalized URL.
 * Locked Vault items are never inspected or grouped.
 */
export function findDuplicateGroups(
  bookmarks: readonly Bookmark[],
  options: FindDuplicateGroupsOptions = {},
): DuplicateGroup[] {
  const isVaultUnlocked = Boolean(options.isVaultUnlocked);
  const groups = new Map<string, Bookmark[]>();

  for (const bookmark of bookmarks) {
    if (bookmark.deletedAt) continue;
    if (typeof bookmark.url !== 'string' || !bookmark.url.trim()) continue;
    if (bookmark.isVault && !isVaultUnlocked) continue;

    const normalizedUrl = normalizeDuplicateUrl(bookmark.url);
    if (!normalizedUrl) continue;
    // Never mix Vault and library bookmarks in the same duplicate group.
    const key = `${bookmark.isVault ? 'vault' : 'library'}:${normalizedUrl}`;
    const list = groups.get(key) ?? [];
    list.push(bookmark);
    groups.set(key, list);
  }

  return [...groups.entries()]
    .filter(([, items]) => items.length > 1)
    .map(([key, items]) => ({ key, bookmarks: items }))
    .sort((a, b) => b.bookmarks.length - a.bookmarks.length || a.key.localeCompare(b.key));
}

function mergeUniqueText(parts: ReadonlyArray<string | undefined>): string {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const part of parts) {
    const trimmed = (part ?? '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(trimmed);
  }
  return unique.join('\n\n');
}

function mergeUniqueTags(bookmarks: readonly Bookmark[]): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const bookmark of bookmarks) {
    for (const tag of bookmark.tags ?? []) {
      const clean = tag.trim().toLowerCase();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      tags.push(clean);
    }
  }
  return tags;
}

function mergeHighlights(bookmarks: readonly Bookmark[]): Highlight[] {
  const byId = new Map<string, Highlight>();
  const order: string[] = [];

  for (const bookmark of bookmarks) {
    for (const highlight of bookmark.highlights ?? []) {
      const existing = byId.get(highlight.id);
      if (!existing) {
        byId.set(highlight.id, highlight);
        order.push(highlight.id);
      } else if (new Date(highlight.updatedAt).getTime() > new Date(existing.updatedAt).getTime()) {
        byId.set(highlight.id, highlight);
      }
    }
  }

  const seenContent = new Set<string>();
  const merged: Highlight[] = [];
  for (const id of order) {
    const highlight = byId.get(id)!;
    const contentKey = [
      highlight.text.trim().toLowerCase(),
      highlight.startOffset ?? '',
      highlight.endOffset ?? '',
      highlight.paragraphIndex ?? '',
    ].join('|');
    if (seenContent.has(contentKey)) continue;
    seenContent.add(contentKey);
    merged.push(highlight);
  }
  return merged;
}

function pickReaderContent(bookmarks: readonly Bookmark[]): ReaderContent | undefined {
  const primary = bookmarks[0]?.readerContent;
  if (primary) return primary;
  const withContent = bookmarks
    .map((bookmark) => bookmark.readerContent)
    .filter((content): content is ReaderContent => Boolean(content))
    .sort(
      (a, b) => new Date(b.capturedAt).getTime() - new Date(a.capturedAt).getTime(),
    );
  return withContent[0];
}

function pickArchiveSnapshot(bookmarks: readonly Bookmark[]): ArchiveSnapshot | undefined {
  const snapshots = bookmarks
    .map((bookmark) => bookmark.archiveSnapshot)
    .filter((snapshot): snapshot is ArchiveSnapshot => Boolean(snapshot))
    .sort(
      (a, b) => new Date(b.archivedAt).getTime() - new Date(a.archivedAt).getTime(),
    );
  return snapshots[0];
}

function pickLinkHealth(bookmarks: readonly Bookmark[]): LinkHealth | undefined {
  const healthEntries = bookmarks
    .map((bookmark) => bookmark.linkHealth)
    .filter((health): health is LinkHealth => Boolean(health))
    .sort(
      (a, b) => new Date(b.checkedAt).getTime() - new Date(a.checkedAt).getTime(),
    );
  return healthEntries[0];
}

export interface MergedBookmarkFields {
  description: string;
  notes: string;
  tags: string[];
  collectionId: string | null;
  isFavorite: boolean;
  isPinned: boolean;
  isArchived: boolean;
  readerContent?: ReaderContent;
  highlights?: Highlight[];
  archiveSnapshot?: ArchiveSnapshot;
  linkHealth?: LinkHealth;
}

/**
 * Pure merge planner for duplicate bookmarks. The primary record keeps its
 * identity, URL, title, vault flag, and creation timestamp; supporting fields
 * are combined conservatively.
 */
export function mergeDuplicateBookmarkRecords(
  primary: Bookmark,
  duplicates: readonly Bookmark[],
): MergedBookmarkFields {
  const all = [primary, ...duplicates];
  const readerContent = pickReaderContent(all);
  const archiveSnapshot = pickArchiveSnapshot(all);
  const linkHealth = pickLinkHealth(all);
  const highlights = mergeHighlights(all);

  const collectionId =
    primary.collectionId ??
    duplicates.find((item) => item.collectionId)?.collectionId ??
    null;

  return {
    description: mergeUniqueText(all.map((item) => item.description)),
    notes: mergeUniqueText(all.map((item) => item.notes)),
    tags: mergeUniqueTags(all),
    collectionId,
    isFavorite: all.some((item) => item.isFavorite),
    isPinned: all.some((item) => item.isPinned),
    isArchived: primary.isArchived,
    ...(readerContent ? { readerContent } : {}),
    ...(highlights.length > 0 ? { highlights } : {}),
    ...(archiveSnapshot ? { archiveSnapshot } : {}),
    ...(linkHealth ? { linkHealth } : {}),
  };
}
