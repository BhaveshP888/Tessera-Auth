import type { Bookmark, HlcTimestamp, TagClockEntry } from '@tessera/schemas';
import { compareHlc, hlcFromLegacyTimestamp, maxHlc } from './hlc.js';
import { mergeVectorClocks } from './vector-clock.js';

export interface FieldMetadata {
  lamportTs: number;
  deviceId: string;
}

export type EntityFieldClocks<T> = {
  [K in keyof T]?: FieldMetadata;
};

/**
 * Mutable bookmark fields governed independently by per-field HLC Last-Write-Wins registers.
 */
export const MERGEABLE_BOOKMARK_FIELDS = [
  'url',
  'title',
  'description',
  'notes',
  'faviconUrl',
  'previewImageUrl',
  'collectionId',
  'isVault',
  'isArchived',
  'isFavorite',
  'isPinned',
  'deletedAt',
  'readerContent',
  'highlights',
  'archiveSnapshot',
  'linkHealth',
  'readerBlob',
  'archiveBlob',
  'kind',
  'textFormat',
  'noteBody',
  'embeddedImage',
  'mimeType',
] as const satisfies ReadonlyArray<keyof Bookmark>;

export type MergeableBookmarkField = (typeof MERGEABLE_BOOKMARK_FIELDS)[number];

/**
 * Resolves a field-level conflict using Last-Write-Wins (LWW) with deterministic tie-breaking.
 */
export const resolveFieldLWW = <T>(
  currentValue: T,
  currentMeta: FieldMetadata | undefined,
  incomingValue: T,
  incomingMeta: FieldMetadata,
): { value: T; meta: FieldMetadata; changed: boolean } => {
  if (!currentMeta) {
    return { value: incomingValue, meta: incomingMeta, changed: true };
  }

  // 1. Higher Lamport Timestamp wins
  if (incomingMeta.lamportTs > currentMeta.lamportTs) {
    return { value: incomingValue, meta: incomingMeta, changed: true };
  }

  // 2. Tie-breaker: Lexicographical Device ID comparison
  if (
    incomingMeta.lamportTs === currentMeta.lamportTs &&
    incomingMeta.deviceId > currentMeta.deviceId
  ) {
    return { value: incomingValue, meta: incomingMeta, changed: true };
  }

  return { value: currentValue, meta: currentMeta, changed: false };
};

function mergeTagElementSets(
  local: Bookmark,
  incoming: Bookmark,
  localFallback: HlcTimestamp,
  incomingFallback: HlcTimestamp,
): { tags: string[]; tagClocks: Record<string, TagClockEntry> } {
  const mergedClocks: Record<string, TagClockEntry> = {};

  const applyEntry = (rawTag: string, entry: TagClockEntry) => {
    const key = rawTag.trim();
    if (!key) return;
    const normalizedKey = key.toLowerCase();
    const existing = mergedClocks[normalizedKey];
    if (!existing || compareHlc(entry.clock, existing.clock) > 0) {
      mergedClocks[normalizedKey] = entry;
    }
  };

  if (local.tagClocks) {
    for (const [tag, entry] of Object.entries(local.tagClocks)) {
      applyEntry(tag, entry);
    }
  }
  for (const tag of local.tags) {
    const normalizedKey = tag.trim().toLowerCase();
    if (!mergedClocks[normalizedKey]) {
      applyEntry(tag, { active: true, clock: localFallback });
    }
  }

  const incomingNormalizedTagClocks = new Set<string>();
  if (incoming.tagClocks) {
    for (const [tag, entry] of Object.entries(incoming.tagClocks)) {
      incomingNormalizedTagClocks.add(tag.trim().toLowerCase());
      applyEntry(tag, entry);
    }
  }
  for (const tag of incoming.tags) {
    const normalizedKey = tag.trim().toLowerCase();
    if (!incomingNormalizedTagClocks.has(normalizedKey)) {
      applyEntry(tag, { active: true, clock: incomingFallback });
    }
  }

  // Preserve casing from incoming/local tags where available; derive active set deterministically.
  const displayName = new Map<string, string>();
  for (const tag of local.tags) {
    displayName.set(tag.trim().toLowerCase(), tag.trim());
  }
  for (const tag of incoming.tags) {
    displayName.set(tag.trim().toLowerCase(), tag.trim());
  }

  const tags: string[] = [];
  for (const [normalizedKey, entry] of Object.entries(mergedClocks)) {
    if (entry.active) {
      tags.push(displayName.get(normalizedKey) ?? normalizedKey);
    }
  }

  return { tags, tagClocks: mergedClocks };
}

/**
 * Reconciles two Bookmark records using per-field HLC Last-Write-Wins registers,
 * an LWW-Element-Set for tags (so removals survive sync), and merged vector clocks.
 * Backward-compatible with legacy records lacking fieldClocks / tagClocks.
 */
export const reconcileBookmark = (
  local: Bookmark,
  incoming: Bookmark,
  localDeviceId: string,
  incomingDeviceId: string,
  incomingTs: number,
): Bookmark => {
  const mergedClock = mergeVectorClocks(local.versionClock, incoming.versionClock);
  const localFallback = hlcFromLegacyTimestamp(
    local.updatedAt,
    localDeviceId,
    local.versionClock?.[localDeviceId] ?? 0,
  );
  const incomingFallback = hlcFromLegacyTimestamp(
    incoming.updatedAt,
    incomingDeviceId,
    incomingTs,
  );

  const nextFieldClocks: Record<string, HlcTimestamp> = {
    ...(local.fieldClocks ?? {}),
  };
  const selected: Record<string, unknown> = { ...local };
  let latestHlc = maxHlc(localFallback, incomingFallback);

  for (const field of MERGEABLE_BOOKMARK_FIELDS) {
    const incomingValue = incoming[field];
    const explicitIncomingClock = incoming.fieldClocks?.[field];

    // Skip optional fields absent on legacy incoming records so we never wipe local data.
    if (incomingValue === undefined && !explicitIncomingClock) {
      continue;
    }

    const localFieldClock = local.fieldClocks?.[field] ?? localFallback;
    const incomingFieldClock = explicitIncomingClock ?? incomingFallback;
    if (compareHlc(incomingFieldClock, localFieldClock) > 0) {
      selected[field] = incomingValue;
      nextFieldClocks[field] = incomingFieldClock;
      latestHlc = maxHlc(latestHlc, incomingFieldClock);
    } else if (nextFieldClocks[field] === undefined && local.fieldClocks?.[field]) {
      nextFieldClocks[field] = local.fieldClocks[field]!;
      latestHlc = maxHlc(latestHlc, local.fieldClocks[field]!);
    } else {
      latestHlc = maxHlc(latestHlc, localFieldClock);
    }
  }

  const { tags, tagClocks } = mergeTagElementSets(local, incoming, localFallback, incomingFallback);
  for (const entry of Object.values(tagClocks)) {
    latestHlc = maxHlc(latestHlc, entry.clock);
  }

  const derivedUpdatedAt =
    latestHlc.physical > 0 ? new Date(latestHlc.physical).toISOString() : incoming.updatedAt || local.updatedAt;

  return {
    ...(selected as Bookmark),
    tags,
    tagClocks,
    fieldClocks: nextFieldClocks,
    updatedAt: derivedUpdatedAt,
    versionClock: mergedClock,
  };
};
