import type {
  Bookmark,
  Collection,
  FeedSource,
  HlcTimestamp,
  SyncDelta,
  Tag,
  TagClockEntry,
  UserPreferences,
  VaultConfig,
} from '@tessera/schemas';
import { FEED_SOURCE_ID_PREFIX } from '@tessera/schemas';
import { buildDeltaAad, deriveRecordKey, sealRecord, unsealRecord } from '../crypto/index.js';
import {
  MERGEABLE_BOOKMARK_FIELDS,
  compareHlc,
  createHlc,
  hlcFromLegacyTimestamp,
  incrementVectorClock,
  receiveHlc,
  reconcileBookmark,
  tickHlc,
} from '../sync/index.js';
import { capReadEntryKeys } from '../rss/retention.js';
import { getCollectionColor } from './engine.js';
import { deriveCollectionId, deriveTagId } from './entity-ids.js';

function collectBookmarkBlobKeys(bookmark: {
  readerBlob?: { blobKey: string } | undefined;
  archiveBlob?: { blobKey: string } | undefined;
}): string[] {
  const keys: string[] = [];
  if (bookmark.readerBlob?.blobKey) keys.push(bookmark.readerBlob.blobKey);
  if (bookmark.archiveBlob?.blobKey) keys.push(bookmark.archiveBlob.blobKey);
  return keys;
}

function stripOffloadedFieldsForSync(bookmark: Bookmark): Bookmark {
  let out: Bookmark = bookmark;
  if (bookmark.readerBlob && bookmark.readerContent) {
    const { readerContent: _omitted, ...rest } = out;
    out = rest;
  }
  if (bookmark.archiveBlob && out.archiveSnapshot) {
    const { archiveSnapshot: _omitted, ...rest } = out;
    out = rest;
  }
  return out;
}

type WireBookmarkPayload = Bookmark & {
  defaultFieldClock?: HlcTimestamp;
  purged?: boolean;
  vaulted?: boolean;
};

/**
 * Deduplicates repeated HLC timestamps in `fieldClocks` on the wire by hoisting the
 * most frequent clock into `defaultFieldClock` (~2.5-2.8x smaller new bookmark deltas).
 * Backward-compatible via `expandWireBookmark`.
 */
export function compactWireBookmark(bookmark: Bookmark): WireBookmarkPayload {
  const clocks = bookmark.fieldClocks;
  if (!clocks) return bookmark;
  const entries = Object.entries(clocks);
  if (entries.length < 2) return bookmark;

  const counts = new Map<string, { clock: HlcTimestamp; count: number }>();
  for (const [, clock] of entries) {
    if (!clock) continue;
    const key = `${clock.physical}:${clock.logical}:${clock.deviceId}`;
    const existing = counts.get(key);
    if (existing) {
      existing.count++;
    } else {
      counts.set(key, { clock, count: 1 });
    }
  }

  let bestKey = '';
  let bestCount = 0;
  let bestClock: HlcTimestamp | null = null;
  for (const [key, entry] of counts.entries()) {
    if (entry.count > bestCount) {
      bestKey = key;
      bestCount = entry.count;
      bestClock = entry.clock;
    }
  }

  if (!bestClock || bestCount < 2) return bookmark;

  const overrides: Record<string, HlcTimestamp> = {};
  for (const [field, clock] of entries) {
    if (!clock) continue;
    const key = `${clock.physical}:${clock.logical}:${clock.deviceId}`;
    if (key !== bestKey) {
      overrides[field] = clock;
    }
  }

  const { fieldClocks: _dropped, ...rest } = bookmark;
  return {
    ...rest,
    defaultFieldClock: bestClock,
    ...(Object.keys(overrides).length > 0 ? { fieldClocks: overrides } : {}),
  };
}

/**
 * Expands `defaultFieldClock` back into a full `fieldClocks` map on receive.
 * Legacy payloads without `defaultFieldClock` pass through untouched.
 */
export function expandWireBookmark(raw: WireBookmarkPayload): WireBookmarkPayload {
  const defaultClock = raw.defaultFieldClock;
  if (
    !defaultClock ||
    typeof defaultClock.physical !== 'number' ||
    typeof defaultClock.logical !== 'number' ||
    typeof defaultClock.deviceId !== 'string'
  ) {
    return raw;
  }

  const expanded: Record<string, HlcTimestamp> = {};
  for (const field of MERGEABLE_BOOKMARK_FIELDS) {
    if (field === 'deletedAt' || raw[field] !== undefined) {
      expanded[field] = defaultClock;
    }
  }
  if (raw.fieldClocks) {
    for (const [field, clock] of Object.entries(raw.fieldClocks)) {
      if (clock) expanded[field] = clock;
    }
  }

  const { defaultFieldClock: _removed, ...rest } = raw;
  return { ...rest, fieldClocks: expanded };
}

export interface BookmarkPatchPayload {
  kind: 'patch';
  id: string;
  fields: Partial<Bookmark>;
  clearedFields?: string[];
  fieldClocks: Record<string, HlcTimestamp>;
  tagClocks?: Record<string, TagClockEntry>;
  tagDisplayNames?: Record<string, string>;
  updatedAt: string;
  versionClock: Record<string, number>;
}

export const VAULT_CONFIG_ENTITY_ID = 'vault-config';
export const USER_PREFS_ENTITY_ID = 'user-prefs';

export interface ReconcileParams {
  deltas: SyncDelta[];
  localBookmarks: Bookmark[];
  localCollections: Collection[];
  localTags: Tag[];
  localFeedSources?: FeedSource[];
  localVaultConfigUpdatedAt?: string;
  localVaultConfigHlc?: HlcTimestamp;
  allowSelfVaultRestore?: boolean;
  localUserPrefsUpdatedAt?: string;
  localUserPrefsHlc?: HlcTimestamp;
  allowSelfPrefsRestore?: boolean;
  evictUndecryptable?: boolean;
  masterKey: Uint8Array;
  vaultMasterKey: Uint8Array | null;
  deviceId: string;
}

export interface ReconcileResult {
  updatedBookmarks: Bookmark[];
  updatedCollections: Collection[];
  updatedTags: Tag[];
  updatedFeedSources: FeedSource[];
  deletedFeedSourceIds: string[];
  updatedVaultConfig?: VaultConfig;
  vaultConfigUpdatedAt?: string;
  vaultConfigHlc?: HlcTimestamp;
  updatedUserPreferences?: UserPreferences;
  userPrefsUpdatedAt?: string;
  userPrefsHlc?: HlcTimestamp;
  deferredVaultDeltas: SyncDelta[];
  pulledCount: number;
  changedBookmarkIds?: string[];
}

/**
 * MutationLog is a deep module that encapsulates Hybrid Logical Clocks (HLC),
 * vector clock causality, per-field LWW metadata, tag LWW-Element-Set tracking,
 * AEAD encryption/sealing, tombstone tracking, and conflict resolution.
 */
export class MutationLog {
  private tombstones: Record<string, string> = {};
  private tombstoneClocks = new Map<string, HlcTimestamp>();
  private purgedClocks = new Map<string, HlcTimestamp>();
  private hlc: HlcTimestamp;

  constructor(
    initialTombstones: Record<string, string> = {},
    initialHlc?: HlcTimestamp,
    deviceId = 'local',
    initialTombstoneClocks: Record<string, HlcTimestamp> = {},
    initialPurgedClocks: Record<string, HlcTimestamp> = {},
  ) {
    this.tombstones = { ...initialTombstones };
    for (const [id, clock] of Object.entries(initialTombstoneClocks)) {
      if (
        clock &&
        typeof clock.physical === 'number' &&
        typeof clock.logical === 'number' &&
        typeof clock.deviceId === 'string'
      ) {
        this.tombstoneClocks.set(id, { ...clock });
      }
    }
    for (const [id, clock] of Object.entries(initialPurgedClocks)) {
      if (
        clock &&
        typeof clock.physical === 'number' &&
        typeof clock.logical === 'number' &&
        typeof clock.deviceId === 'string'
      ) {
        this.purgedClocks.set(id, { ...clock });
      }
    }
    this.hlc = initialHlc ? { ...initialHlc } : createHlc(deviceId);
  }

  public getHlc(): HlcTimestamp {
    return { ...this.hlc };
  }

  public setHlc(hlc: HlcTimestamp): void {
    if (compareHlc(hlc, this.hlc) > 0) {
      this.hlc = { ...hlc };
    }
  }

  public nextHlc(deviceId: string): HlcTimestamp {
    if (this.hlc.deviceId !== deviceId) {
      this.hlc = { ...this.hlc, deviceId };
    }
    this.hlc = tickHlc(this.hlc);
    return { ...this.hlc };
  }

  public getTombstones(): Record<string, string> {
    return { ...this.tombstones };
  }

  public getTombstoneClocks(): Record<string, HlcTimestamp> {
    const record: Record<string, HlcTimestamp> = {};
    for (const [id, clock] of this.tombstoneClocks.entries()) {
      record[id] = { ...clock };
    }
    return record;
  }

  public setTombstones(tombstones: Record<string, string>): void {
    this.tombstones = { ...tombstones };
  }

  public setTombstoneClocks(clocks: Record<string, HlcTimestamp>): void {
    this.tombstoneClocks.clear();
    for (const [id, clock] of Object.entries(clocks)) {
      if (clock) this.tombstoneClocks.set(id, { ...clock });
    }
  }

  public recordTombstone(
    entityId: string,
    timestamp: string = new Date().toISOString(),
    hlc?: HlcTimestamp,
  ): void {
    if (hlc) {
      const existing = this.tombstoneClocks.get(entityId);
      if (!existing || compareHlc(hlc, existing) > 0) {
        this.tombstoneClocks.set(entityId, hlc);
        this.tombstones[entityId] = timestamp;
      }
      return;
    }
    this.tombstones[entityId] = timestamp;
  }

  public clearTombstone(entityId: string): void {
    delete this.tombstones[entityId];
    this.tombstoneClocks.delete(entityId);
  }

  public getPurgedClocks(): Record<string, HlcTimestamp> {
    const record: Record<string, HlcTimestamp> = {};
    for (const [id, clock] of this.purgedClocks.entries()) {
      record[id] = { ...clock };
    }
    return record;
  }

  public setPurgedClocks(clocks: Record<string, HlcTimestamp>): void {
    this.purgedClocks.clear();
    for (const [id, clock] of Object.entries(clocks)) {
      if (clock) this.purgedClocks.set(id, { ...clock });
    }
  }

  public recordPurge(entityId: string, hlc: HlcTimestamp): void {
    const existing = this.purgedClocks.get(entityId);
    if (!existing || compareHlc(hlc, existing) > 0) {
      this.purgedClocks.set(entityId, { ...hlc });
    }
  }

  public isPurged(entityId: string): boolean {
    return this.purgedClocks.has(entityId);
  }

  public isDeleted(
    entityId: string,
    itemTimestamp?: string,
    itemHlc?: HlcTimestamp,
  ): boolean {
    if (this.purgedClocks.has(entityId)) return true;
    const tombstoneTime = this.tombstones[entityId];
    if (!tombstoneTime) return false;
    const tombstoneClock = this.tombstoneClocks.get(entityId);
    if (tombstoneClock && itemHlc) {
      return compareHlc(itemHlc, tombstoneClock) <= 0;
    }
    if (!itemTimestamp) return true;
    return new Date(itemTimestamp).getTime() <= new Date(tombstoneTime).getTime();
  }

  /**
   * Records a local bookmark mutation, advancing both the HLC and vector clock,
   * stamping per-field clocks + tag LWW-Element-Set entries, and sealing the delta.
   */
  public recordBookmarkMutation(params: {
    bookmark: Bookmark;
    previousBookmark?: Bookmark;
    key: Uint8Array;
    deviceId: string;
    isDeleted?: boolean;
    isPurged?: boolean;
    deltaIdOverride?: string;
    preserveClock?: boolean;
  }): { delta: SyncDelta; updatedBookmark: Bookmark } {
    const {
      bookmark,
      previousBookmark,
      key,
      deviceId,
      isDeleted = false,
      isPurged = false,
      deltaIdOverride,
      preserveClock = false,
    } = params;
    const usePreserved = preserveClock && !isDeleted && !isPurged;
    const hlc = usePreserved
      ? bookmark.fieldClocks?.['updatedAt'] ??
        hlcFromLegacyTimestamp(bookmark.updatedAt, deviceId, bookmark.versionClock?.[deviceId] ?? 0)
      : this.nextHlc(deviceId);
    const now = usePreserved
      ? bookmark.updatedAt || new Date(hlc.physical).toISOString()
      : new Date(hlc.physical).toISOString();
    const clock = usePreserved
      ? { ...(bookmark.versionClock || {}) }
      : incrementVectorClock(bookmark.versionClock || {}, deviceId);

    const nextFieldClocks: Record<string, HlcTimestamp> = {
      ...(bookmark.fieldClocks ?? {}),
    };

    const effectiveDeletedAt = isDeleted || isPurged
      ? now
      : previousBookmark && previousBookmark.deletedAt && !bookmark.deletedAt
        ? null
        : bookmark.deletedAt ?? null;

    if (!usePreserved) {
      if (previousBookmark) {
        for (const field of MERGEABLE_BOOKMARK_FIELDS) {
          const prevVal = field === 'deletedAt' ? previousBookmark.deletedAt ?? null : previousBookmark[field];
          const nextVal = field === 'deletedAt' ? effectiveDeletedAt : bookmark[field];
          if (prevVal === nextVal) continue;
          if (JSON.stringify(prevVal) !== JSON.stringify(nextVal)) {
            nextFieldClocks[field] = hlc;
          }
        }
        if (isDeleted || isPurged) {
          nextFieldClocks['deletedAt'] = hlc;
        }
      } else {
        for (const field of MERGEABLE_BOOKMARK_FIELDS) {
          if (field === 'deletedAt' || bookmark[field] !== undefined) {
            nextFieldClocks[field] = hlc;
          }
        }
      }
    }

    const nextTagClocks: Record<string, TagClockEntry> = {
      ...(previousBookmark?.tagClocks ?? {}),
      ...(bookmark.tagClocks ?? {}),
    };
    if (!usePreserved) {
      const nextTagSet = new Set(bookmark.tags.map((t) => t.trim().toLowerCase()).filter(Boolean));
      const prevTagSet = new Set<string>(
        (previousBookmark?.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
      );
      for (const [k, entry] of Object.entries(nextTagClocks)) {
        if (entry.active) prevTagSet.add(k.toLowerCase());
      }

      for (const tagKey of nextTagSet) {
        const existing = nextTagClocks[tagKey];
        if (!existing || !existing.active || !previousBookmark) {
          nextTagClocks[tagKey] = { active: true, clock: hlc };
        }
      }
      for (const oldTagKey of prevTagSet) {
        if (!nextTagSet.has(oldTagKey)) {
          nextTagClocks[oldTagKey] = { active: false, clock: hlc };
        }
      }
    }

    const updatedBookmark: Bookmark = {
      ...bookmark,
      updatedAt: now,
      deletedAt: effectiveDeletedAt,
      versionClock: clock,
      fieldClocks: nextFieldClocks,
      tagClocks: nextTagClocks,
    };

    if (isDeleted || isPurged) {
      this.recordTombstone(bookmark.id, now, hlc);
    }
    if (isPurged) {
      this.recordPurge(bookmark.id, hlc);
    }

    const entityType = isDeleted || isPurged ? 'tombstone' : 'bookmark';
    const recordKey = deriveRecordKey(key, bookmark.id);
    const wireBookmark = compactWireBookmark(stripOffloadedFieldsForSync(updatedBookmark));
    const wirePayload = isPurged ? { ...wireBookmark, purged: true } : wireBookmark;
    const sealed = sealRecord(recordKey, wirePayload, buildDeltaAad(entityType, bookmark.id));
    const blobKeys = isPurged ? [] : collectBookmarkBlobKeys(updatedBookmark);

    const delta: SyncDelta = {
      id: deltaIdOverride || crypto.randomUUID(),
      entityType,
      entityId: bookmark.id,
      deviceId,
      lamportTs: clock[deviceId] || 1,
      vectorClock: clock,
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      ...(blobKeys.length > 0 ? { blobKeys } : {}),
      createdAt: now,
    };

    return { delta, updatedBookmark };
  }

  /**
   * Records a tiny field-level encrypted patch delta for updates so toggling a flag
   * (like isPinned) on a bookmark with large reader/archive content sends ~200 bytes
   * instead of re-encrypting and uploading the entire record.
   */
  public recordBookmarkPatchMutation(params: {
    previousBookmark: Bookmark;
    bookmark: Bookmark;
    key: Uint8Array;
    deviceId: string;
  }): { delta: SyncDelta; updatedBookmark: Bookmark } {
    const { previousBookmark, bookmark, key, deviceId } = params;
    const hlc = this.nextHlc(deviceId);
    const now = new Date(hlc.physical).toISOString();
    const clock = incrementVectorClock(bookmark.versionClock || {}, deviceId);

    const changedFields: Partial<Bookmark> = {};
    const clearedFields: string[] = [];
    const changedFieldClocks: Record<string, HlcTimestamp> = {};
    const nextFieldClocks: Record<string, HlcTimestamp> = {
      ...(bookmark.fieldClocks ?? {}),
    };

    for (const field of MERGEABLE_BOOKMARK_FIELDS) {
      const prevVal = previousBookmark[field];
      const nextVal = bookmark[field];
      if (prevVal === nextVal) continue;
      if (JSON.stringify(prevVal) !== JSON.stringify(nextVal)) {
        if (nextVal === undefined) {
          clearedFields.push(field);
        } else {
          (changedFields as Record<string, unknown>)[field] = nextVal;
        }
        changedFieldClocks[field] = hlc;
        nextFieldClocks[field] = hlc;
      }
    }

    const nextTagClocks: Record<string, TagClockEntry> = {
      ...(previousBookmark.tagClocks ?? {}),
      ...(bookmark.tagClocks ?? {}),
    };
    const changedTagClocks: Record<string, TagClockEntry> = {};
    const tagDisplayNames: Record<string, string> = {};

    const prevTagMap = new Map<string, string>();
    for (const t of previousBookmark.tags) {
      const clean = t.trim();
      if (clean) prevTagMap.set(clean.toLowerCase(), clean);
    }
    const nextTagMap = new Map<string, string>();
    for (const t of bookmark.tags) {
      const clean = t.trim();
      if (clean) nextTagMap.set(clean.toLowerCase(), clean);
    }

    for (const [tagKey, display] of nextTagMap) {
      const existing = nextTagClocks[tagKey];
      if (!prevTagMap.has(tagKey) || !existing || !existing.active) {
        const entry: TagClockEntry = { active: true, clock: hlc };
        nextTagClocks[tagKey] = entry;
        changedTagClocks[tagKey] = entry;
        tagDisplayNames[tagKey] = display;
      }
    }
    for (const [tagKey, display] of prevTagMap) {
      if (!nextTagMap.has(tagKey)) {
        const entry: TagClockEntry = { active: false, clock: hlc };
        nextTagClocks[tagKey] = entry;
        changedTagClocks[tagKey] = entry;
        tagDisplayNames[tagKey] = display;
      }
    }

    const updatedBookmark: Bookmark = {
      ...bookmark,
      updatedAt: now,
      versionClock: clock,
      fieldClocks: nextFieldClocks,
      tagClocks: nextTagClocks,
    };

    const patchFields: Partial<Bookmark> = { ...changedFields };
    if (bookmark.readerBlob) delete patchFields.readerContent;
    if (bookmark.archiveBlob) delete patchFields.archiveSnapshot;

    const patchPayload: BookmarkPatchPayload = {
      kind: 'patch',
      id: bookmark.id,
      fields: patchFields,
      ...(clearedFields.length > 0 ? { clearedFields } : {}),
      fieldClocks: changedFieldClocks,
      ...(Object.keys(changedTagClocks).length > 0 ? { tagClocks: changedTagClocks, tagDisplayNames } : {}),
      updatedAt: now,
      versionClock: clock,
    };

    const recordKey = deriveRecordKey(key, bookmark.id);
    const sealed = sealRecord(
      recordKey,
      patchPayload,
      buildDeltaAad('bookmark_patch', bookmark.id),
    );
    const blobKeys = collectBookmarkBlobKeys({
      readerBlob: changedFields.readerBlob,
      archiveBlob: changedFields.archiveBlob,
    });

    const delta: SyncDelta = {
      id: crypto.randomUUID(),
      entityType: 'bookmark_patch',
      entityId: bookmark.id,
      deviceId,
      lamportTs: clock[deviceId] || 1,
      vectorClock: clock,
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      ...(blobKeys.length > 0 ? { blobKeys } : {}),
      createdAt: now,
    };

    return { delta, updatedBookmark };
  }

  /**
   * Produces a masterKey-sealed removal marker when a bookmark moves into the
   * Private Vault (isVault: false -> true) so locked peers immediately drop
   * the plaintext copy without blocking the vault-key-sealed bookmark itself.
   */
  public recordVaultRedirectMutation(params: {
    entityId: string;
    masterKey: Uint8Array;
    deviceId: string;
    hlc: HlcTimestamp;
    vectorClock?: Record<string, number>;
  }): SyncDelta {
    const { entityId, masterKey, deviceId, hlc, vectorClock } = params;
    const now = new Date(hlc.physical).toISOString();
    const payload = {
      id: entityId,
      deletedAt: now,
      vaulted: true,
      fieldClocks: { deletedAt: hlc },
    };
    const recordKey = deriveRecordKey(masterKey, entityId);
    const sealed = sealRecord(recordKey, payload, buildDeltaAad('tombstone', entityId));
    return {
      id: crypto.randomUUID(),
      entityType: 'tombstone',
      entityId,
      deviceId,
      lamportTs: (vectorClock && vectorClock[deviceId]) || hlc.logical || 1,
      vectorClock: vectorClock ?? { [deviceId]: hlc.logical || 1 },
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: now,
    };
  }

  /**
   * Records a local collection mutation and produces a sealed SyncDelta with HLC causality.
   */
  public recordCollectionMutation(params: {
    collection: Collection;
    masterKey: Uint8Array;
    deviceId: string;
    isDeleted?: boolean;
    deltaIdOverride?: string;
    preserveClock?: boolean;
  }): SyncDelta {
    const {
      collection,
      masterKey,
      deviceId,
      isDeleted = false,
      deltaIdOverride,
      preserveClock = false,
    } = params;
    const usePreserved = preserveClock && !isDeleted;
    const hlc = usePreserved
      ? collection.hlc ?? hlcFromLegacyTimestamp(collection.updatedAt, deviceId, 0)
      : this.nextHlc(deviceId);
    const now = usePreserved
      ? collection.updatedAt || new Date(hlc.physical).toISOString()
      : new Date(hlc.physical).toISOString();

    if (isDeleted) {
      this.recordTombstone(collection.id, now, hlc);
    }

    const stampedCollection: Collection = {
      ...collection,
      updatedAt: now,
      hlc,
    };

    const entityType = isDeleted ? 'tombstone' : 'collection';
    const colKey = deriveRecordKey(masterKey, collection.id);
    const sealed = sealRecord(colKey, stampedCollection, buildDeltaAad(entityType, collection.id));

    return {
      id: deltaIdOverride || crypto.randomUUID(),
      entityType,
      entityId: collection.id,
      deviceId,
      lamportTs: hlc.logical,
      vectorClock: { [deviceId]: hlc.logical || 1 },
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: now,
    };
  }

  /**
   * Records a local FeedSource mutation (or deletion tombstone) as an E2EE SyncDelta.
   * Caps `readEntryKeys` before sealing so deltas stay small forever.
   */
  public recordFeedSourceMutation(params: {
    feedSource: FeedSource;
    masterKey: Uint8Array;
    deviceId: string;
    isDeleted?: boolean;
    deltaIdOverride?: string;
    preserveClock?: boolean;
  }): SyncDelta {
    const {
      feedSource,
      masterKey,
      deviceId,
      isDeleted = false,
      deltaIdOverride,
      preserveClock = false,
    } = params;
    const usePreserved = preserveClock && !isDeleted;
    const hlc = usePreserved
      ? feedSource.hlc ?? hlcFromLegacyTimestamp(feedSource.updatedAt, deviceId, 0)
      : this.nextHlc(deviceId);
    const now = usePreserved
      ? feedSource.updatedAt || new Date(hlc.physical).toISOString()
      : new Date(hlc.physical).toISOString();

    if (isDeleted) {
      this.recordTombstone(feedSource.id, now, hlc);
    }

    const stampedFeed: FeedSource & { deletedAt?: string } = {
      ...feedSource,
      readEntryKeys: capReadEntryKeys(feedSource.readEntryKeys ?? []),
      updatedAt: now,
      hlc,
      ...(isDeleted ? { deletedAt: now } : {}),
    };

    const entityType = isDeleted ? 'tombstone' : 'feed_source';
    const feedKey = deriveRecordKey(masterKey, feedSource.id);
    const sealed = sealRecord(feedKey, stampedFeed, buildDeltaAad(entityType, feedSource.id));

    return {
      id: deltaIdOverride || crypto.randomUUID(),
      entityType,
      entityId: feedSource.id,
      deviceId,
      lamportTs: hlc.logical,
      vectorClock: { [deviceId]: hlc.logical || 1 },
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: now,
    };
  }

  /**
   * Records a local tag mutation and produces a sealed SyncDelta with HLC causality.
   */
  public recordTagMutation(params: {
    tag: Tag;
    masterKey: Uint8Array;
    deviceId: string;
    isDeleted?: boolean;
    deltaIdOverride?: string;
    preserveClock?: boolean;
  }): SyncDelta {
    const {
      tag,
      masterKey,
      deviceId,
      isDeleted = false,
      deltaIdOverride,
      preserveClock = false,
    } = params;
    const usePreserved = preserveClock && !isDeleted;
    const hlc = usePreserved
      ? tag.hlc ?? hlcFromLegacyTimestamp(tag.updatedAt, deviceId, 0)
      : this.nextHlc(deviceId);
    const now = usePreserved
      ? tag.updatedAt || new Date(hlc.physical).toISOString()
      : new Date(hlc.physical).toISOString();

    if (isDeleted) {
      this.recordTombstone(tag.id, now, hlc);
    }

    const stampedTag: Tag = {
      ...tag,
      updatedAt: now,
      hlc,
    };

    const entityType = isDeleted ? 'tombstone' : 'tag';
    const tagKey = deriveRecordKey(masterKey, tag.id);
    const sealed = sealRecord(tagKey, stampedTag, buildDeltaAad(entityType, tag.id));

    return {
      id: deltaIdOverride || crypto.randomUUID(),
      entityType,
      entityId: tag.id,
      deviceId,
      lamportTs: hlc.logical,
      vectorClock: { [deviceId]: hlc.logical || 1 },
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: now,
    };
  }

  /**
   * Records a local Private Vault configuration mutation (PIN/passphrase/passkey/sync/wipe)
   * sealed with the account Master Key so all authenticated devices stay in sync.
   * Transient failedAttempts stay local to each device.
   */
  public recordVaultConfigMutation(params: {
    vaultConfig: VaultConfig;
    masterKey: Uint8Array;
    deviceId: string;
    deltaIdOverride?: string;
    preserveClock?: boolean;
  }): SyncDelta {
    const {
      vaultConfig,
      masterKey,
      deviceId,
      deltaIdOverride,
      preserveClock = false,
    } = params;
    const hlc = preserveClock
      ? vaultConfig.hlc ?? hlcFromLegacyTimestamp(vaultConfig.updatedAt, deviceId, 0)
      : this.nextHlc(deviceId);
    const now = preserveClock
      ? vaultConfig.updatedAt || new Date(hlc.physical).toISOString()
      : new Date(hlc.physical).toISOString();
    const payload: VaultConfig = {
      ...vaultConfig,
      failedAttempts: 0,
      updatedAt: now,
      hlc,
    };

    const configKey = deriveRecordKey(masterKey, VAULT_CONFIG_ENTITY_ID);
    const sealed = sealRecord(
      configKey,
      payload,
      buildDeltaAad('vault_config', VAULT_CONFIG_ENTITY_ID),
    );

    return {
      id: deltaIdOverride || crypto.randomUUID(),
      entityType: 'vault_config',
      entityId: VAULT_CONFIG_ENTITY_ID,
      deviceId,
      lamportTs: hlc.logical,
      vectorClock: { [deviceId]: hlc.logical || 1 },
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: now,
    };
  }

  /**
   * Creates an encrypted HLC-stamped delta for synced user UI preferences.
   */
  public recordUserPreferencesMutation(params: {
    preferences: UserPreferences;
    masterKey: Uint8Array;
    deviceId: string;
    deltaIdOverride?: string;
    preserveClock?: boolean;
  }): SyncDelta {
    const {
      preferences,
      masterKey,
      deviceId,
      deltaIdOverride,
      preserveClock = false,
    } = params;
    const hlc = preserveClock
      ? preferences.hlc ?? hlcFromLegacyTimestamp(preferences.updatedAt, deviceId, 0)
      : this.nextHlc(deviceId);
    const now = preserveClock
      ? preferences.updatedAt || new Date(hlc.physical).toISOString()
      : new Date(hlc.physical).toISOString();
    const payload: UserPreferences = {
      ...preferences,
      updatedAt: now,
      hlc,
    };

    const prefsKey = deriveRecordKey(masterKey, USER_PREFS_ENTITY_ID);
    const sealed = sealRecord(
      prefsKey,
      payload,
      buildDeltaAad('user_prefs', USER_PREFS_ENTITY_ID),
    );

    return {
      id: deltaIdOverride || crypto.randomUUID(),
      entityType: 'user_prefs',
      entityId: USER_PREFS_ENTITY_ID,
      deviceId,
      lamportTs: hlc.logical,
      vectorClock: { [deviceId]: hlc.logical || 1 },
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: now,
    };
  }

  /**
   * Reconciles remote SyncDeltas against local bookmarks, collections, tags, and vault config.
   */
  public reconcileRemoteDeltas(params: ReconcileParams): ReconcileResult {
    const {
      deltas,
      localBookmarks,
      localCollections,
      localTags,
      localFeedSources = [],
      localVaultConfigUpdatedAt,
      localVaultConfigHlc,
      evictUndecryptable = false,
      masterKey,
      vaultMasterKey,
      deviceId,
    } = params;

    const bookmarks = [...localBookmarks];
    const bookmarkIndexById = new Map<string, number>();
    for (let i = 0; i < bookmarks.length; i++) {
      bookmarkIndexById.set(bookmarks[i]!.id, i);
    }
    const changedBookmarkIdSet = new Set<string>();
    const removeBookmarkById = (id: string): boolean => {
      const idx = bookmarkIndexById.get(id);
      if (idx === undefined) return false;
      const lastIdx = bookmarks.length - 1;
      if (idx !== lastIdx) {
        const moved = bookmarks[lastIdx]!;
        bookmarks[idx] = moved;
        bookmarkIndexById.set(moved.id, idx);
      }
      bookmarks.pop();
      bookmarkIndexById.delete(id);
      return true;
    };

    let collections = [...localCollections];
    const colById = new Map<string, Collection>();
    const colByLowerName = new Map<string, Collection>();
    const rebuildCollectionMaps = () => {
      colById.clear();
      colByLowerName.clear();
      for (const c of collections) {
        colById.set(c.id, c);
        const lower = c.name.toLowerCase();
        if (!colByLowerName.has(lower)) colByLowerName.set(lower, c);
      }
    };
    rebuildCollectionMaps();

    let tags = [...localTags];
    const tagNamesLower = new Set<string>();
    for (const t of tags) {
      tagNamesLower.add(t.name.toLowerCase());
    }
    const rebuildTagSet = () => {
      tagNamesLower.clear();
      for (const t of tags) {
        tagNamesLower.add(t.name.toLowerCase());
      }
    };

    let feedSources = [...localFeedSources];
    const deletedFeedSourceIdSet = new Set<string>();

    let updatedVaultConfig: VaultConfig | undefined;
    let vaultConfigUpdatedAt = localVaultConfigUpdatedAt;
    let vaultConfigHlc = localVaultConfigHlc;
    let updatedUserPreferences: UserPreferences | undefined;
    let userPrefsUpdatedAt = params.localUserPrefsUpdatedAt;
    let userPrefsHlc = params.localUserPrefsHlc;
    const deferredVaultDeltas: SyncDelta[] = [];
    let pulledCount = 0;

    const findOrAddCollection = (nameOrId: string): Collection | null => {
      const match =
        colById.get(nameOrId) ?? colByLowerName.get(nameOrId.toLowerCase());
      if (match) return match;
      // Never mint phantom folders literally named after collection IDs (e.g. "c-12345678")
      // or tombstoned collection IDs when a bookmark references an unarrived/deleted collection.
      if (/^c-[0-9a-f]{8}$/i.test(nameOrId) || Boolean(this.tombstones[nameOrId])) {
        return null;
      }

      const newCol: Collection = {
        id: deriveCollectionId(nameOrId, null),
        name: nameOrId,
        color: getCollectionColor(nameOrId),
        parentId: null,
        sortOrder: collections.length,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      collections.push(newCol);
      colById.set(newCol.id, newCol);
      const lower = newCol.name.toLowerCase();
      if (!colByLowerName.has(lower)) colByLowerName.set(lower, newCol);
      return newCol;
    };

    const ensureTagRegistered = (tagName: string) => {
      const clean = tagName.trim().toLowerCase();
      if (clean && !tagNamesLower.has(clean)) {
        tags.push({
          id: deriveTagId(clean),
          name: clean,
          color: '#0891b2',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        tagNamesLower.add(clean);
      }
    };

    const wouldCreateCollectionCycle = (colId: string, candidateParentId: string | null): boolean => {
      if (!candidateParentId) return false;
      if (candidateParentId === colId) return true;
      const visited = new Set<string>([colId]);
      let current: string | null = candidateParentId;
      while (current) {
        if (visited.has(current)) return true;
        visited.add(current);
        const parent = colById.get(current);
        current = parent?.parentId ?? null;
      }
      return false;
    };

    const allowSelfVaultRestore =
      params.allowSelfVaultRestore ?? (!localVaultConfigUpdatedAt && !localVaultConfigHlc);
    const allowSelfPrefsRestore =
      params.allowSelfPrefsRestore ?? (!userPrefsUpdatedAt && !userPrefsHlc);

    for (const delta of deltas) {
      if (
        delta.deviceId === deviceId &&
        !(allowSelfVaultRestore && delta.entityType === 'vault_config') &&
        !(allowSelfPrefsRestore && delta.entityType === 'user_prefs')
      ) {
        continue;
      }

      // 0. Handle Private Vault configuration deltas (HLC LWW)
      if (delta.entityType === 'vault_config') {
        try {
          const configRecordKey = deriveRecordKey(masterKey, VAULT_CONFIG_ENTITY_ID);
          const unsealedConfig = unsealRecord<VaultConfig>(
            configRecordKey,
            delta.ciphertext,
            delta.nonce,
            buildDeltaAad(delta.entityType, delta.entityId),
          );
          if (unsealedConfig.data) {
            const incomingConfig = unsealedConfig.data;
            const incomingTs = incomingConfig.updatedAt || delta.createdAt;
            const incomingHlc =
              incomingConfig.hlc ?? hlcFromLegacyTimestamp(incomingTs, delta.deviceId, delta.lamportTs);
            this.hlc = receiveHlc(this.hlc, incomingHlc);

            const currentHlc =
              vaultConfigHlc ??
              (vaultConfigUpdatedAt
                ? hlcFromLegacyTimestamp(vaultConfigUpdatedAt, deviceId, 0)
                : undefined);

            if (!currentHlc || compareHlc(incomingHlc, currentHlc) > 0) {
              updatedVaultConfig = {
                ...incomingConfig,
                failedAttempts: 0,
                updatedAt: incomingTs,
                hlc: incomingHlc,
              };
              vaultConfigUpdatedAt = incomingTs;
              vaultConfigHlc = incomingHlc;
              pulledCount++;
            }
          }
        } catch (err) {
          console.warn('[MutationLog] Failed to unseal vault_config delta:', err);
        }
        continue;
      }

      // 0.25. Handle E2EE User Preferences deltas (HLC LWW)
      if (delta.entityType === 'user_prefs') {
        try {
          const prefsKey = deriveRecordKey(masterKey, USER_PREFS_ENTITY_ID);
          const unsealedPrefs = unsealRecord<UserPreferences>(
            prefsKey,
            delta.ciphertext,
            delta.nonce,
            buildDeltaAad(delta.entityType, delta.entityId),
          );
          if (unsealedPrefs.data) {
            const incomingPrefs = unsealedPrefs.data;
            const incomingTs = incomingPrefs.updatedAt || delta.createdAt;
            const incomingHlc =
              incomingPrefs.hlc ?? hlcFromLegacyTimestamp(incomingTs, delta.deviceId, delta.lamportTs);
            this.hlc = receiveHlc(this.hlc, incomingHlc);

            const currentHlc =
              userPrefsHlc ??
              (userPrefsUpdatedAt
                ? hlcFromLegacyTimestamp(userPrefsUpdatedAt, deviceId, 0)
                : undefined);

            if (!currentHlc || compareHlc(incomingHlc, currentHlc) > 0) {
              updatedUserPreferences = {
                ...incomingPrefs,
                updatedAt: incomingTs,
                hlc: incomingHlc,
              };
              userPrefsUpdatedAt = incomingTs;
              userPrefsHlc = incomingHlc;
              pulledCount++;
            }
          }
        } catch (err) {
          console.warn('[MutationLog] Failed to unseal user_prefs delta:', err);
        }
        continue;
      }

      // 0.5. Handle Tag deltas
      if (
        delta.entityType === 'tag' ||
        (delta.entityType === 'tombstone' && delta.entityId.startsWith('t-'))
      ) {
        try {
          const tagRecordKey = deriveRecordKey(masterKey, delta.entityId);
          const unsealedTag = unsealRecord<Tag>(
            tagRecordKey,
            delta.ciphertext,
            delta.nonce,
            buildDeltaAad(delta.entityType, delta.entityId),
          );
          if (unsealedTag.data) {
            const incomingTag = unsealedTag.data;
            const isDeleted =
              delta.entityType === 'tombstone' || Boolean((incomingTag as { deletedAt?: string | null }).deletedAt);

            if (isDeleted) {
              const delTime =
                (incomingTag as { deletedAt?: string }).deletedAt ||
                incomingTag.updatedAt ||
                delta.createdAt;
              const delHlc =
                incomingTag.hlc ??
                hlcFromLegacyTimestamp(delTime, delta.deviceId, delta.lamportTs);
              this.hlc = receiveHlc(this.hlc, delHlc);

              const existingTag = tags.find((t) => t.id === delta.entityId);
              const existingTagHlc = existingTag
                ? existingTag.hlc ?? hlcFromLegacyTimestamp(existingTag.updatedAt, deviceId, 0)
                : undefined;
              if (existingTagHlc && compareHlc(delHlc, existingTagHlc) < 0) {
                continue;
              }
              const existingTombstoneClock = this.tombstoneClocks.get(delta.entityId);
              if (existingTombstoneClock && compareHlc(delHlc, existingTombstoneClock) < 0) {
                continue;
              }

              this.recordTombstone(delta.entityId, delTime, delHlc);
              const lowerName = incomingTag.name?.toLowerCase();
              tags = tags.filter((t) => t.id !== delta.entityId);
              rebuildTagSet();
              if (lowerName) {
                for (let i = 0; i < bookmarks.length; i++) {
                  const b = bookmarks[i]!;
                  const hasTag = b.tags.some((name) => name.toLowerCase() === lowerName);
                  const existingTagClock = b.tagClocks?.[lowerName];
                  if (!hasTag && !existingTagClock?.active) continue;
                  if (existingTagClock && compareHlc(delHlc, existingTagClock.clock) < 0) continue;
                  bookmarks[i] = {
                    ...b,
                    tags: b.tags.filter((name) => name.toLowerCase() !== lowerName),
                    tagClocks: {
                      ...(b.tagClocks ?? {}),
                      [lowerName]: { active: false, clock: delHlc },
                    },
                  };
                  changedBookmarkIdSet.add(b.id);
                }
              }
              pulledCount++;
            } else {
              const incomingHlc =
                incomingTag.hlc ??
                hlcFromLegacyTimestamp(incomingTag.updatedAt || delta.createdAt, delta.deviceId, delta.lamportTs);
              if (this.isDeleted(delta.entityId, incomingTag.updatedAt || delta.createdAt, incomingHlc)) {
                continue;
              }
              pulledCount++;
              const existingIdx = tags.findIndex(
                (t) =>
                  t.id === incomingTag.id ||
                  t.name.toLowerCase() === incomingTag.name.toLowerCase(),
              );
              this.hlc = receiveHlc(this.hlc, incomingHlc);
              if (existingIdx >= 0) {
                const existing = tags[existingIdx]!;
                const existingHlc =
                  existing.hlc ?? hlcFromLegacyTimestamp(existing.updatedAt, deviceId, 0);
                if (compareHlc(incomingHlc, existingHlc) > 0) {
                  tags[existingIdx] = { ...incomingTag, hlc: incomingHlc };
                  rebuildTagSet();
                }
              } else {
                tags.push({ ...incomingTag, hlc: incomingHlc });
                tagNamesLower.add(incomingTag.name.toLowerCase());
              }
            }
          }
        } catch (err) {
          console.warn('[MutationLog] Failed to unseal tag delta:', err);
        }
        continue;
      }

      // 1. Handle Collection deltas
      if (
        delta.entityType === 'collection' ||
        (delta.entityType === 'tombstone' && delta.entityId.startsWith('c-'))
      ) {
        try {
          const colRecordKey = deriveRecordKey(masterKey, delta.entityId);
          const unsealedCol = unsealRecord<Collection>(
            colRecordKey,
            delta.ciphertext,
            delta.nonce,
            buildDeltaAad(delta.entityType, delta.entityId),
          );
          if (unsealedCol.data) {
            const incomingCol = unsealedCol.data;
            const isDeleted =
              delta.entityType === 'tombstone' || Boolean((incomingCol as any).deletedAt);

            if (isDeleted) {
              const delTime =
                (incomingCol as { deletedAt?: string }).deletedAt ||
                incomingCol.updatedAt ||
                delta.createdAt;
              const delHlc =
                incomingCol.hlc ??
                hlcFromLegacyTimestamp(delTime, delta.deviceId, delta.lamportTs);
              this.hlc = receiveHlc(this.hlc, delHlc);

              const existingCol = collections.find((c) => c.id === delta.entityId);
              const existingColHlc = existingCol
                ? existingCol.hlc ??
                  hlcFromLegacyTimestamp(existingCol.updatedAt, deviceId, 0)
                : undefined;
              const existingTombstoneClock = this.tombstoneClocks.get(delta.entityId);
              const existingTombstoneAt = this.tombstones[delta.entityId];
              const isStaleColDelete =
                (existingColHlc !== undefined && compareHlc(delHlc, existingColHlc) < 0) ||
                (existingTombstoneClock !== undefined
                  ? compareHlc(delHlc, existingTombstoneClock) < 0
                  : Boolean(
                      existingTombstoneAt &&
                        new Date(delTime).getTime() <
                          new Date(existingTombstoneAt).getTime(),
                    ));

              if (isStaleColDelete) {
                continue;
              }

              this.recordTombstone(delta.entityId, delTime, delHlc);
              collections = collections.filter((c) => c.id !== delta.entityId);
              rebuildCollectionMaps();
              for (let i = 0; i < bookmarks.length; i++) {
                const b = bookmarks[i]!;
                if (b.collectionId === delta.entityId) {
                  bookmarks[i] = { ...b, collectionId: null };
                  changedBookmarkIdSet.add(b.id);
                }
              }
              feedSources = feedSources.map((fs) =>
                fs.folderId === delta.entityId ? { ...fs, folderId: null } : fs,
              );
              pulledCount++;
            } else {
              const incomingHlc =
                incomingCol.hlc ??
                hlcFromLegacyTimestamp(incomingCol.updatedAt || delta.createdAt, delta.deviceId, delta.lamportTs);
              // Prevent delayed older collection deltas from resurrecting a deleted collection.
              if (this.isDeleted(delta.entityId, incomingCol.updatedAt || delta.createdAt, incomingHlc)) {
                continue;
              }
              if (this.tombstones[delta.entityId]) {
                this.clearTombstone(delta.entityId);
              }
              pulledCount++;
              const rawParentId = incomingCol.parentId || null;
              const incomingParentId = wouldCreateCollectionCycle(incomingCol.id, rawParentId)
                ? null
                : rawParentId;
              const existingIdx = collections.findIndex(
                (c) =>
                  c.id === incomingCol.id ||
                  (c.name.toLowerCase() === incomingCol.name.toLowerCase() &&
                    (c.parentId || null) === incomingParentId),
              );
              this.hlc = receiveHlc(this.hlc, incomingHlc);
              if (existingIdx >= 0) {
                const existing = collections[existingIdx]!;
                const existingHlc =
                  existing.hlc ?? hlcFromLegacyTimestamp(existing.updatedAt, deviceId, 0);
                if (compareHlc(incomingHlc, existingHlc) > 0) {
                  const oldId = existing.id;
                  const newId = incomingCol.id;
                  collections[existingIdx] = {
                    ...incomingCol,
                    parentId: incomingParentId,
                    hlc: incomingHlc,
                  };
                  if (oldId !== newId) {
                    for (let i = 0; i < bookmarks.length; i++) {
                      const b = bookmarks[i]!;
                      if (b.collectionId === oldId) {
                        bookmarks[i] = { ...b, collectionId: newId };
                        changedBookmarkIdSet.add(b.id);
                      }
                    }
                    collections = collections.map((c) =>
                      c.parentId === oldId ? { ...c, parentId: newId } : c,
                    );
                  }
                  rebuildCollectionMaps();
                }
              } else {
                const added = { ...incomingCol, parentId: incomingParentId, hlc: incomingHlc };
                collections.push(added);
                colById.set(added.id, added);
                const lower = added.name.toLowerCase();
                if (!colByLowerName.has(lower)) colByLowerName.set(lower, added);
              }
            }
          }
        } catch (err) {
          console.warn('[MutationLog] Failed to unseal collection delta:', err);
        }
        continue;
      }

      // 2. Handle field-level Bookmark Patch deltas (~200 bytes for metadata edits)
      if (delta.entityType === 'bookmark_patch') {
        const aad = buildDeltaAad(delta.entityType, delta.entityId);
        const recordKey = deriveRecordKey(masterKey, delta.entityId);
        let unsealedPatch = unsealRecord<BookmarkPatchPayload>(recordKey, delta.ciphertext, delta.nonce, aad);
        if (!unsealedPatch.data && vaultMasterKey) {
          const vRecordKey = deriveRecordKey(vaultMasterKey, delta.entityId);
          unsealedPatch = unsealRecord<BookmarkPatchPayload>(vRecordKey, delta.ciphertext, delta.nonce, aad);
        }

        if (!unsealedPatch.data || unsealedPatch.data.kind !== 'patch') {
          if (!evictUndecryptable) {
            deferredVaultDeltas.push(delta);
          }
          continue;
        }

        const patch = unsealedPatch.data;
        if (this.isPurged(patch.id)) {
          continue;
        }
        const existingIndex = bookmarkIndexById.get(patch.id) ?? -1;
        if (existingIndex < 0) {
          // Base bookmark hasn't arrived or vault was wiped; keep patch if deleted tombstone absent.
          if (!this.tombstones[patch.id] && !this.isPurged(patch.id)) {
            deferredVaultDeltas.push(delta);
          }
          continue;
        }

        const local = bookmarks[existingIndex]!;
        const localFallback = hlcFromLegacyTimestamp(
          local.updatedAt,
          deviceId,
          local.versionClock?.[deviceId] ?? 0,
        );
        const nextFieldClocks: Record<string, HlcTimestamp> = {
          ...(local.fieldClocks ?? {}),
        };
        const mergedRecord: Record<string, unknown> = { ...local };
        let latestPhysical = new Date(local.updatedAt).getTime() || 0;
        let deletedAtWonLww = false;

        for (const [field, incomingVal] of Object.entries(patch.fields)) {
          const incomingClock =
            patch.fieldClocks?.[field] ??
            hlcFromLegacyTimestamp(patch.updatedAt || delta.createdAt, delta.deviceId, delta.lamportTs);
          this.hlc = receiveHlc(this.hlc, incomingClock);
          const localClock = local.fieldClocks?.[field] ?? localFallback;
          if (compareHlc(incomingClock, localClock) > 0) {
            mergedRecord[field] = incomingVal;
            nextFieldClocks[field] = incomingClock;
            if (field === 'deletedAt') {
              deletedAtWonLww = true;
            }
            if (incomingClock.physical > latestPhysical) {
              latestPhysical = incomingClock.physical;
            }
          }
        }

        if (patch.clearedFields?.length) {
          for (const field of patch.clearedFields) {
            const incomingClock =
              patch.fieldClocks?.[field] ??
              hlcFromLegacyTimestamp(patch.updatedAt || delta.createdAt, delta.deviceId, delta.lamportTs);
            this.hlc = receiveHlc(this.hlc, incomingClock);
            const localClock = local.fieldClocks?.[field] ?? localFallback;
            if (compareHlc(incomingClock, localClock) > 0) {
              delete mergedRecord[field];
              nextFieldClocks[field] = incomingClock;
              if (incomingClock.physical > latestPhysical) {
                latestPhysical = incomingClock.physical;
              }
            }
          }
        }

        const mergedTagClocks: Record<string, TagClockEntry> = {
          ...(local.tagClocks ?? {}),
        };
        const displayNames = new Map<string, string>();
        for (const t of local.tags) {
          const clean = t.trim();
          if (clean) {
            const k = clean.toLowerCase();
            displayNames.set(k, clean);
            if (!mergedTagClocks[k]) {
              mergedTagClocks[k] = { active: true, clock: localFallback };
            }
          }
        }
        if (patch.tagClocks) {
          for (const [rawKey, entry] of Object.entries(patch.tagClocks)) {
            const k = rawKey.trim().toLowerCase();
            this.hlc = receiveHlc(this.hlc, entry.clock);
            const existing = mergedTagClocks[k];
            if (!existing || compareHlc(entry.clock, existing.clock) > 0) {
              mergedTagClocks[k] = entry;
              if (entry.clock.physical > latestPhysical) {
                latestPhysical = entry.clock.physical;
              }
              const display = patch.tagDisplayNames?.[rawKey] ?? patch.tagDisplayNames?.[k];
              if (display) {
                displayNames.set(k, display);
                if (entry.active) {
                  ensureTagRegistered(display);
                }
              }
            }
          }
        }

        const nextTags: string[] = [];
        for (const [k, entry] of Object.entries(mergedTagClocks)) {
          if (entry.active) {
            nextTags.push(displayNames.get(k) ?? k);
          }
        }

        const candidateCol = (mergedRecord['collectionId'] as string | null | undefined);
        if (candidateCol) {
          const matched = findOrAddCollection(candidateCol);
          if (matched) {
            mergedRecord['collectionId'] = matched.id;
          } else if (this.tombstones[candidateCol]) {
            mergedRecord['collectionId'] = null;
          }
        }

        const mergedVersionClock: Record<string, number> = { ...(local.versionClock ?? {}) };
        for (const [dev, count] of Object.entries(patch.versionClock ?? {})) {
          mergedVersionClock[dev] = Math.max(mergedVersionClock[dev] ?? 0, count);
        }

        const updatedBookmark: Bookmark = {
          ...(mergedRecord as Bookmark),
          tags: nextTags,
          tagClocks: mergedTagClocks,
          fieldClocks: nextFieldClocks,
          updatedAt: latestPhysical > 0 ? new Date(latestPhysical).toISOString() : patch.updatedAt,
          versionClock: mergedVersionClock,
        };

        // Honor soft-delete/restore patches on the tombstone map only when deletedAt actually won LWW.
        if (deletedAtWonLww) {
          const delClock = patch.fieldClocks?.['deletedAt'];
          if (updatedBookmark.deletedAt) {
            this.recordTombstone(patch.id, updatedBookmark.deletedAt, delClock);
            bookmarks[existingIndex] = updatedBookmark;
          } else {
            this.clearTombstone(patch.id);
            bookmarks[existingIndex] = updatedBookmark;
          }
        } else {
          bookmarks[existingIndex] = updatedBookmark;
        }
        changedBookmarkIdSet.add(patch.id);
        pulledCount++;
        continue;
      }

      // 1.5. Handle FeedSource deltas & fs- tombstones
      if (
        delta.entityType === 'feed_source' ||
        (delta.entityType === 'tombstone' && delta.entityId.startsWith(FEED_SOURCE_ID_PREFIX))
      ) {
        try {
          const feedKey = deriveRecordKey(masterKey, delta.entityId);
          const unsealedFeed = unsealRecord<FeedSource & { deletedAt?: string | null }>(
            feedKey,
            delta.ciphertext,
            delta.nonce,
            buildDeltaAad(delta.entityType, delta.entityId),
          );
          if (unsealedFeed.data) {
            const incomingFeed = unsealedFeed.data;
            const isDeleted =
              delta.entityType === 'tombstone' || Boolean(incomingFeed.deletedAt);

            if (isDeleted) {
              const delTime =
                incomingFeed.deletedAt || incomingFeed.updatedAt || delta.createdAt;
              const delHlc =
                incomingFeed.hlc ??
                hlcFromLegacyTimestamp(delTime, delta.deviceId, delta.lamportTs);
              this.hlc = receiveHlc(this.hlc, delHlc);

              const existingFeed = feedSources.find((f) => f.id === delta.entityId);
              const existingFeedHlc = existingFeed
                ? existingFeed.hlc ?? hlcFromLegacyTimestamp(existingFeed.updatedAt, deviceId, 0)
                : undefined;
              const existingTombstoneClock = this.tombstoneClocks.get(delta.entityId);
              if (
                (existingFeedHlc && compareHlc(delHlc, existingFeedHlc) < 0) ||
                (existingTombstoneClock && compareHlc(delHlc, existingTombstoneClock) < 0)
              ) {
                continue;
              }

              this.recordTombstone(delta.entityId, delTime, delHlc);
              feedSources = feedSources.filter((f) => f.id !== delta.entityId);
              deletedFeedSourceIdSet.add(delta.entityId);
              pulledCount++;
            } else {
              const incomingHlc =
                incomingFeed.hlc ??
                hlcFromLegacyTimestamp(
                  incomingFeed.updatedAt || delta.createdAt,
                  delta.deviceId,
                  delta.lamportTs,
                );
              if (
                this.isDeleted(
                  delta.entityId,
                  incomingFeed.updatedAt || delta.createdAt,
                  incomingHlc,
                )
              ) {
                continue;
              }
              this.hlc = receiveHlc(this.hlc, incomingHlc);
              const { deletedAt: _ignoredDel, ...cleanFeed } = incomingFeed;
              const normalizedFeed: FeedSource = {
                ...cleanFeed,
                readEntryKeys: capReadEntryKeys(cleanFeed.readEntryKeys ?? []),
                hlc: incomingHlc,
              };
              const existingIdx = feedSources.findIndex((f) => f.id === normalizedFeed.id);
              if (existingIdx >= 0) {
                const existing = feedSources[existingIdx]!;
                const existingHlc =
                  existing.hlc ?? hlcFromLegacyTimestamp(existing.updatedAt, deviceId, 0);
                if (compareHlc(incomingHlc, existingHlc) > 0) {
                  // Merge readEntryKeys union so concurrent read marks on two devices don't clobber each other.
                  feedSources[existingIdx] = {
                    ...normalizedFeed,
                    readEntryKeys: capReadEntryKeys([
                      ...(existing.readEntryKeys ?? []),
                      ...(normalizedFeed.readEntryKeys ?? []),
                    ]),
                  };
                  deletedFeedSourceIdSet.delete(normalizedFeed.id);
                  pulledCount++;
                }
              } else {
                feedSources.push(normalizedFeed);
                deletedFeedSourceIdSet.delete(normalizedFeed.id);
                pulledCount++;
              }
            }
          }
        } catch (err) {
          console.warn('[MutationLog] Failed to unseal feed_source delta:', err);
        }
        continue;
      }

      // Guard: never fall through unknown entity types into the bookmark branch.
      if (delta.entityType !== 'bookmark' && delta.entityType !== 'tombstone') {
        continue;
      }

      // 3. Handle full Bookmark deltas
      const aad = buildDeltaAad(delta.entityType, delta.entityId);
      const recordKey = deriveRecordKey(masterKey, delta.entityId);
      let unsealed = unsealRecord<Bookmark>(recordKey, delta.ciphertext, delta.nonce, aad);

      // Try Vault Master Key if Master Key failed
      let unsealedWithVaultKey = false;
      if (!unsealed.data && vaultMasterKey) {
        const vRecordKey = deriveRecordKey(vaultMasterKey, delta.entityId);
        unsealed = unsealRecord<Bookmark>(vRecordKey, delta.ciphertext, delta.nonce, aad);
        if (unsealed.data) {
          unsealedWithVaultKey = true;
        }
      }

      if (unsealed.data) {
        const incoming = expandWireBookmark(unsealed.data as WireBookmarkPayload);
        const isPurged =
          delta.entityType === 'tombstone' &&
          Boolean(incoming.purged);
        const isVaultRedirect =
          delta.entityType === 'tombstone' &&
          Boolean(incoming.vaulted);
        const isDeleted = delta.entityType === 'tombstone' || Boolean(incoming.deletedAt);

        if (isVaultRedirect) {
          const delTime = incoming.deletedAt || delta.createdAt || new Date().toISOString();
          const delHlc =
            incoming.fieldClocks?.['deletedAt'] ??
            hlcFromLegacyTimestamp(delTime, delta.deviceId, delta.lamportTs);
          this.hlc = receiveHlc(this.hlc, delHlc);
          const existingIndex = bookmarkIndexById.get(delta.entityId) ?? -1;
          if (existingIndex >= 0 && !bookmarks[existingIndex]!.isVault) {
            removeBookmarkById(delta.entityId);
            changedBookmarkIdSet.add(delta.entityId);
            pulledCount++;
          }
          continue;
        }

        if (isDeleted) {
          const delTime = incoming.deletedAt || delta.createdAt || new Date().toISOString();
          const delHlc =
            incoming.fieldClocks?.['deletedAt'] ??
            hlcFromLegacyTimestamp(delTime, delta.deviceId, delta.lamportTs);
          this.hlc = receiveHlc(this.hlc, delHlc);

          const existingTombstoneClock = this.tombstoneClocks.get(delta.entityId);
          const existingTombstoneAt = this.tombstones[delta.entityId];
          const isStaleDelete = existingTombstoneClock
            ? compareHlc(delHlc, existingTombstoneClock) < 0
            : Boolean(
                existingTombstoneAt &&
                  new Date(delTime).getTime() < new Date(existingTombstoneAt).getTime(),
              );

          const hasBookmarkPayload = Boolean(incoming.id && incoming.url);
          const existingIndex = bookmarkIndexById.get(delta.entityId) ?? -1;

          if (isPurged) {
            const localDelClock =
              existingIndex >= 0 ? bookmarks[existingIndex]!.fieldClocks?.['deletedAt'] : undefined;
            const shouldApplyPurge =
              !localDelClock || compareHlc(delHlc, localDelClock) >= 0;
            if (shouldApplyPurge && !isStaleDelete) {
              this.recordTombstone(delta.entityId, delTime, delHlc);
              this.recordPurge(delta.entityId, delHlc);
              if (existingIndex >= 0) {
                removeBookmarkById(delta.entityId);
                changedBookmarkIdSet.add(delta.entityId);
              }
              pulledCount++;
            }
            continue;
          }

          // Permanently purged items must never be re-inserted into Trash by older/replayed tombstones.
          if (this.isPurged(delta.entityId)) {
            continue;
          }

          if (existingIndex >= 0) {
            const local = bookmarks[existingIndex]!;
            const localDelClock = local.fieldClocks?.['deletedAt'];
            const shouldApplyDelete =
              !localDelClock || compareHlc(delHlc, localDelClock) >= 0;

            if (shouldApplyDelete && !isStaleDelete) {
              this.recordTombstone(delta.entityId, delTime, delHlc);
              if (hasBookmarkPayload) {
                const reconciled = reconcileBookmark(
                  local,
                  { ...incoming, deletedAt: delTime },
                  deviceId,
                  delta.deviceId,
                  delta.lamportTs,
                );
                bookmarks[existingIndex] = {
                  ...reconciled,
                  deletedAt: delTime,
                  fieldClocks: {
                    ...(reconciled.fieldClocks ?? {}),
                    deletedAt: delHlc,
                  },
                };
              } else {
                bookmarks[existingIndex] = {
                  ...local,
                  deletedAt: delTime,
                  updatedAt: delTime,
                  fieldClocks: {
                    ...(local.fieldClocks ?? {}),
                    deletedAt: delHlc,
                  },
                };
              }
              changedBookmarkIdSet.add(delta.entityId);
              pulledCount++;
            }
          } else if (!isStaleDelete) {
            this.recordTombstone(delta.entityId, delTime, delHlc);
            if (hasBookmarkPayload) {
              const inserted: Bookmark = {
                ...incoming,
                deletedAt: delTime,
                fieldClocks: {
                  ...(incoming.fieldClocks ?? {}),
                  deletedAt: delHlc,
                },
              };
              bookmarks.push(inserted);
              bookmarkIndexById.set(inserted.id, bookmarks.length - 1);
              changedBookmarkIdSet.add(inserted.id);
            }
            pulledCount++;
          }
        } else {
          const restoreHlc =
            incoming.deletedAt === null ? incoming.fieldClocks?.['deletedAt'] : undefined;
          if (this.isPurged(delta.entityId)) {
            continue;
          }
          if (
            !unsealedWithVaultKey &&
            this.isDeleted(delta.entityId, incoming.updatedAt || delta.createdAt, restoreHlc)
          ) {
            continue;
          }
          if (this.tombstones[delta.entityId]) {
            this.clearTombstone(delta.entityId);
          }

          // Map collection name/id to registered collection
          const candidateCol = incoming.collectionId || (incoming as any).collection;
          if (candidateCol) {
            const matched = findOrAddCollection(candidateCol);
            if (matched) {
              incoming.collectionId = matched.id;
            } else if (this.tombstones[candidateCol]) {
              incoming.collectionId = null;
            }
          }

          // Auto-register any new tags
          if (Array.isArray(incoming.tags)) {
            for (const t of incoming.tags) {
              ensureTagRegistered(t);
            }
          }

          pulledCount++;
          const remoteHlc =
            incoming.fieldClocks?.['updatedAt'] ??
            hlcFromLegacyTimestamp(incoming.updatedAt || delta.createdAt, delta.deviceId, delta.lamportTs);
          this.hlc = receiveHlc(this.hlc, remoteHlc);
          const existingIndex = bookmarkIndexById.get(incoming.id) ?? -1;
          if (existingIndex >= 0) {
            const local = bookmarks[existingIndex]!;
            // Replace locked placeholder directly when unvaulting (isVault: true -> false)
            // so empty placeholder fields never beat incoming real data via LWW.
            const isLockedPlaceholder =
              Boolean(local.isVault) &&
              !local.url &&
              local.title === 'Locked Vault Item' &&
              !local.fieldClocks;
            if (isLockedPlaceholder) {
              bookmarks[existingIndex] = { ...incoming };
            } else {
              const reconciled = reconcileBookmark(
                local,
                incoming,
                deviceId,
                delta.deviceId,
                delta.lamportTs,
              );
              bookmarks[existingIndex] = reconciled;
            }
            changedBookmarkIdSet.add(incoming.id);
          } else {
            bookmarks.push(incoming);
            bookmarkIndexById.set(incoming.id, bookmarks.length - 1);
            changedBookmarkIdSet.add(incoming.id);
          }
        }
      } else if (!evictUndecryptable) {
        // Could not unseal with Master Key or active Vault Key (e.g. vault is locked or
        // not yet configured on this device). Retain so it replays automatically on unlock.
        deferredVaultDeltas.push(delta);
      }
    }

    return {
      updatedBookmarks: bookmarks,
      updatedCollections: collections,
      updatedTags: tags,
      updatedFeedSources: feedSources,
      deletedFeedSourceIds: Array.from(deletedFeedSourceIdSet),
      ...(updatedVaultConfig ? { updatedVaultConfig, vaultConfigUpdatedAt, vaultConfigHlc } : {}),
      ...(updatedUserPreferences
        ? { updatedUserPreferences, userPrefsUpdatedAt, userPrefsHlc }
        : {}),
      deferredVaultDeltas,
      pulledCount,
      changedBookmarkIds: Array.from(changedBookmarkIdSet),
    };
  }
}
