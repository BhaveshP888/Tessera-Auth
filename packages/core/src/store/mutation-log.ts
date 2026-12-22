import type {
  Bookmark,
  Collection,
  HlcTimestamp,
  SyncDelta,
  Tag,
  TagClockEntry,
  VaultConfig,
} from '@tessera/schemas';
import { deriveRecordKey, sealRecord, unsealRecord } from '../crypto/index.js';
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
import { getCollectionColor } from './engine.js';

export const VAULT_CONFIG_ENTITY_ID = 'vault-config';

export interface ReconcileParams {
  deltas: SyncDelta[];
  localBookmarks: Bookmark[];
  localCollections: Collection[];
  localTags: Tag[];
  localVaultConfigUpdatedAt?: string;
  localVaultConfigHlc?: HlcTimestamp;
  masterKey: Uint8Array;
  vaultMasterKey: Uint8Array | null;
  deviceId: string;
}

export interface ReconcileResult {
  updatedBookmarks: Bookmark[];
  updatedCollections: Collection[];
  updatedTags: Tag[];
  updatedVaultConfig?: VaultConfig;
  vaultConfigUpdatedAt?: string;
  vaultConfigHlc?: HlcTimestamp;
  deferredVaultDeltas: SyncDelta[];
  pulledCount: number;
}

/**
 * MutationLog is a deep module that encapsulates Hybrid Logical Clocks (HLC),
 * vector clock causality, per-field LWW metadata, tag LWW-Element-Set tracking,
 * AEAD encryption/sealing, tombstone tracking, and conflict resolution.
 */
export class MutationLog {
  private tombstones: Record<string, string> = {};
  private tombstoneClocks = new Map<string, HlcTimestamp>();
  private hlc: HlcTimestamp;

  constructor(
    initialTombstones: Record<string, string> = {},
    initialHlc?: HlcTimestamp,
    deviceId = 'local',
  ) {
    this.tombstones = { ...initialTombstones };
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

  public setTombstones(tombstones: Record<string, string>): void {
    this.tombstones = { ...tombstones };
  }

  public recordTombstone(
    entityId: string,
    timestamp: string = new Date().toISOString(),
    hlc?: HlcTimestamp,
  ): void {
    this.tombstones[entityId] = timestamp;
    if (hlc) {
      const existing = this.tombstoneClocks.get(entityId);
      if (!existing || compareHlc(hlc, existing) > 0) {
        this.tombstoneClocks.set(entityId, hlc);
      }
    }
  }

  public clearTombstone(entityId: string): void {
    delete this.tombstones[entityId];
    this.tombstoneClocks.delete(entityId);
  }

  public isDeleted(
    entityId: string,
    itemTimestamp?: string,
    itemHlc?: HlcTimestamp,
  ): boolean {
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
  }): { delta: SyncDelta; updatedBookmark: Bookmark } {
    const { bookmark, previousBookmark, key, deviceId, isDeleted = false } = params;
    const hlc = this.nextHlc(deviceId);
    const now = new Date(hlc.physical).toISOString();
    const clock = incrementVectorClock(bookmark.versionClock || {}, deviceId);

    const nextFieldClocks: Record<string, HlcTimestamp> = {
      ...(bookmark.fieldClocks ?? {}),
    };

    const effectiveDeletedAt = isDeleted
      ? now
      : previousBookmark && previousBookmark.deletedAt && !bookmark.deletedAt
        ? null
        : bookmark.deletedAt ?? null;

    if (previousBookmark) {
      for (const field of MERGEABLE_BOOKMARK_FIELDS) {
        const prevVal = field === 'deletedAt' ? previousBookmark.deletedAt ?? null : previousBookmark[field];
        const nextVal = field === 'deletedAt' ? effectiveDeletedAt : bookmark[field];
        if (JSON.stringify(prevVal) !== JSON.stringify(nextVal)) {
          nextFieldClocks[field] = hlc;
        }
      }
      if (isDeleted) {
        nextFieldClocks['deletedAt'] = hlc;
      }
    } else {
      for (const field of MERGEABLE_BOOKMARK_FIELDS) {
        if (field === 'deletedAt' || bookmark[field] !== undefined) {
          nextFieldClocks[field] = hlc;
        }
      }
    }

    const nextTagClocks: Record<string, TagClockEntry> = {
      ...(previousBookmark?.tagClocks ?? {}),
      ...(bookmark.tagClocks ?? {}),
    };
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

    const updatedBookmark: Bookmark = {
      ...bookmark,
      updatedAt: now,
      deletedAt: effectiveDeletedAt,
      versionClock: clock,
      fieldClocks: nextFieldClocks,
      tagClocks: nextTagClocks,
    };

    if (isDeleted) {
      this.recordTombstone(bookmark.id, now, hlc);
    }

    const recordKey = deriveRecordKey(key, bookmark.id);
    const sealed = sealRecord(recordKey, updatedBookmark);

    const delta: SyncDelta = {
      id: crypto.randomUUID(),
      entityType: isDeleted ? 'tombstone' : 'bookmark',
      entityId: bookmark.id,
      deviceId,
      lamportTs: clock[deviceId] || 1,
      vectorClock: clock,
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: now,
    };

    return { delta, updatedBookmark };
  }

  /**
   * Records a local collection mutation and produces a sealed SyncDelta with HLC causality.
   */
  public recordCollectionMutation(params: {
    collection: Collection;
    masterKey: Uint8Array;
    deviceId: string;
    isDeleted?: boolean;
  }): SyncDelta {
    const { collection, masterKey, deviceId, isDeleted = false } = params;
    const hlc = this.nextHlc(deviceId);
    const now = new Date(hlc.physical).toISOString();

    if (isDeleted) {
      this.recordTombstone(collection.id, now);
    }

    const stampedCollection: Collection = {
      ...collection,
      updatedAt: now,
      hlc,
    };

    const colKey = deriveRecordKey(masterKey, collection.id);
    const sealed = sealRecord(colKey, stampedCollection);

    return {
      id: crypto.randomUUID(),
      entityType: isDeleted ? 'tombstone' : 'collection',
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
   * Records a local tag mutation and produces a sealed SyncDelta with HLC causality.
   */
  public recordTagMutation(params: {
    tag: Tag;
    masterKey: Uint8Array;
    deviceId: string;
    isDeleted?: boolean;
  }): SyncDelta {
    const { tag, masterKey, deviceId, isDeleted = false } = params;
    const hlc = this.nextHlc(deviceId);
    const now = new Date(hlc.physical).toISOString();

    if (isDeleted) {
      this.recordTombstone(tag.id, now);
    }

    const stampedTag: Tag = {
      ...tag,
      updatedAt: now,
      hlc,
    };

    const tagKey = deriveRecordKey(masterKey, tag.id);
    const sealed = sealRecord(tagKey, stampedTag);

    return {
      id: crypto.randomUUID(),
      entityType: isDeleted ? 'tombstone' : 'tag',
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
  }): SyncDelta {
    const { vaultConfig, masterKey, deviceId } = params;
    const hlc = this.nextHlc(deviceId);
    const now = new Date(hlc.physical).toISOString();
    const payload: VaultConfig = {
      ...vaultConfig,
      failedAttempts: 0,
      updatedAt: now,
      hlc,
    };

    const configKey = deriveRecordKey(masterKey, VAULT_CONFIG_ENTITY_ID);
    const sealed = sealRecord(configKey, payload);

    return {
      id: crypto.randomUUID(),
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
   * Reconciles remote SyncDeltas against local bookmarks, collections, tags, and vault config.
   */
  public reconcileRemoteDeltas(params: ReconcileParams): ReconcileResult {
    const {
      deltas,
      localBookmarks,
      localCollections,
      localTags,
      localVaultConfigUpdatedAt,
      localVaultConfigHlc,
      masterKey,
      vaultMasterKey,
      deviceId,
    } = params;

    let bookmarks = [...localBookmarks];
    let collections = [...localCollections];
    let tags = [...localTags];
    let updatedVaultConfig: VaultConfig | undefined;
    let vaultConfigUpdatedAt = localVaultConfigUpdatedAt;
    let vaultConfigHlc = localVaultConfigHlc;
    const deferredVaultDeltas: SyncDelta[] = [];
    let pulledCount = 0;

    const findOrAddCollection = (nameOrId: string): Collection => {
      const match = collections.find(
        (c) => c.id === nameOrId || c.name.toLowerCase() === nameOrId.toLowerCase(),
      );
      if (match) return match;

      const newCol: Collection = {
        id: `c-${crypto.randomUUID().slice(0, 8)}`,
        name: nameOrId,
        color: getCollectionColor(nameOrId),
        parentId: null,
        sortOrder: collections.length,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      collections = [...collections, newCol];
      return newCol;
    };

    const ensureTagRegistered = (tagName: string) => {
      const clean = tagName.trim().toLowerCase();
      if (clean && !tags.some((t) => t.name.toLowerCase() === clean)) {
        tags.push({
          id: `t-${crypto.randomUUID().slice(0, 8)}`,
          name: clean,
          color: '#0891b2',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
    };

    for (const delta of deltas) {
      if (delta.deviceId === deviceId) continue;

      // 0. Handle Private Vault configuration deltas (HLC LWW)
      if (delta.entityType === 'vault_config') {
        try {
          const configRecordKey = deriveRecordKey(masterKey, VAULT_CONFIG_ENTITY_ID);
          const unsealedConfig = unsealRecord<VaultConfig>(
            configRecordKey,
            delta.ciphertext,
            delta.nonce,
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

            if (!currentHlc || compareHlc(incomingHlc, currentHlc) >= 0) {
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
          );
          if (unsealedTag.data) {
            const incomingTag = unsealedTag.data;
            const isDeleted =
              delta.entityType === 'tombstone' || Boolean((incomingTag as { deletedAt?: string | null }).deletedAt);

            if (isDeleted) {
              this.recordTombstone(delta.entityId, delta.createdAt);
              const lowerName = incomingTag.name?.toLowerCase();
              tags = tags.filter(
                (t) =>
                  t.id !== delta.entityId &&
                  (!lowerName || t.name.toLowerCase() !== lowerName),
              );
              if (lowerName) {
                bookmarks = bookmarks.map((b) =>
                  b.tags.some((name) => name.toLowerCase() === lowerName)
                    ? { ...b, tags: b.tags.filter((name) => name.toLowerCase() !== lowerName) }
                    : b,
                );
              }
              pulledCount++;
            } else {
              if (this.isDeleted(delta.entityId, incomingTag.updatedAt || delta.createdAt)) {
                continue;
              }
              pulledCount++;
              const existingIdx = tags.findIndex(
                (t) =>
                  t.id === incomingTag.id ||
                  t.name.toLowerCase() === incomingTag.name.toLowerCase(),
              );
              const incomingHlc =
                incomingTag.hlc ??
                hlcFromLegacyTimestamp(incomingTag.updatedAt || delta.createdAt, delta.deviceId, delta.lamportTs);
              this.hlc = receiveHlc(this.hlc, incomingHlc);
              if (existingIdx >= 0) {
                const existing = tags[existingIdx]!;
                const existingHlc =
                  existing.hlc ?? hlcFromLegacyTimestamp(existing.updatedAt, deviceId, 0);
                if (compareHlc(incomingHlc, existingHlc) >= 0) {
                  tags[existingIdx] = { ...incomingTag, hlc: incomingHlc };
                }
              } else {
                tags = [...tags, { ...incomingTag, hlc: incomingHlc }];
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
          );
          if (unsealedCol.data) {
            const incomingCol = unsealedCol.data;
            const isDeleted =
              delta.entityType === 'tombstone' || Boolean((incomingCol as any).deletedAt);

            if (isDeleted) {
              this.recordTombstone(delta.entityId, delta.createdAt);
              collections = collections.filter(
                (c) =>
                  c.id !== delta.entityId &&
                  c.name.toLowerCase() !== incomingCol.name?.toLowerCase(),
              );
            } else {
              pulledCount++;
              const existingIdx = collections.findIndex(
                (c) =>
                  c.id === incomingCol.id ||
                  c.name.toLowerCase() === incomingCol.name.toLowerCase(),
              );
              const incomingHlc =
                incomingCol.hlc ??
                hlcFromLegacyTimestamp(incomingCol.updatedAt || delta.createdAt, delta.deviceId, delta.lamportTs);
              this.hlc = receiveHlc(this.hlc, incomingHlc);
              if (existingIdx >= 0) {
                const existing = collections[existingIdx]!;
                const existingHlc =
                  existing.hlc ?? hlcFromLegacyTimestamp(existing.updatedAt, deviceId, 0);
                if (compareHlc(incomingHlc, existingHlc) >= 0) {
                  collections[existingIdx] = { ...incomingCol, hlc: incomingHlc };
                }
              } else {
                collections = [...collections, { ...incomingCol, hlc: incomingHlc }];
              }
            }
          }
        } catch (err) {
          console.warn('[MutationLog] Failed to unseal collection delta:', err);
        }
        continue;
      }

      // 2. Handle Bookmark deltas
      const recordKey = deriveRecordKey(masterKey, delta.entityId);
      let unsealed = unsealRecord<Bookmark>(recordKey, delta.ciphertext, delta.nonce);

      // Try Vault Master Key if Master Key failed
      if (!unsealed.data && vaultMasterKey) {
        const vRecordKey = deriveRecordKey(vaultMasterKey, delta.entityId);
        unsealed = unsealRecord<Bookmark>(vRecordKey, delta.ciphertext, delta.nonce);
      }

      if (unsealed.data) {
        const incoming = unsealed.data;
        const isDeleted = delta.entityType === 'tombstone' || Boolean(incoming.deletedAt);

        if (isDeleted) {
          const delTime = incoming.deletedAt || delta.createdAt || new Date().toISOString();
          const delHlc =
            incoming.fieldClocks?.['deletedAt'] ??
            hlcFromLegacyTimestamp(delTime, delta.deviceId, delta.lamportTs);
          this.recordTombstone(delta.entityId, delTime, delHlc);
          bookmarks = bookmarks.filter((b) => b.id !== delta.entityId);
          pulledCount++;
        } else {
          const restoreHlc =
            incoming.deletedAt === null ? incoming.fieldClocks?.['deletedAt'] : undefined;
          if (this.isDeleted(delta.entityId, incoming.updatedAt || delta.createdAt, restoreHlc)) {
            continue;
          }
          if (this.tombstones[delta.entityId]) {
            this.clearTombstone(delta.entityId);
          }

          // Map collection name/id to registered collection
          const candidateCol = incoming.collectionId || (incoming as any).collection;
          if (candidateCol) {
            const matched = findOrAddCollection(candidateCol);
            incoming.collectionId = matched.id;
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
          const existingIndex = bookmarks.findIndex((b) => b.id === incoming.id);
          if (existingIndex >= 0) {
            const reconciled = reconcileBookmark(
              bookmarks[existingIndex]!,
              incoming,
              deviceId,
              delta.deviceId,
              delta.lamportTs,
            );
            bookmarks[existingIndex] = reconciled;
          } else {
            bookmarks = [incoming, ...bookmarks];
          }
        }
      } else {
        // Could not unseal with Master Key or active Vault Key (e.g. vault is locked or
        // not yet configured on this device). Retain so it replays automatically on unlock.
        deferredVaultDeltas.push(delta);
      }
    }

    return {
      updatedBookmarks: bookmarks,
      updatedCollections: collections,
      updatedTags: tags,
      ...(updatedVaultConfig ? { updatedVaultConfig, vaultConfigUpdatedAt, vaultConfigHlc } : {}),
      deferredVaultDeltas,
      pulledCount,
    };
  }
}
