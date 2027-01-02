import { sha256 } from '@noble/hashes/sha256';
import { uint8ArrayToHex } from '../crypto/index.js';

const encoder = new TextEncoder();

/**
 * Derives a deterministic, device-independent tag ID from the normalized tag name.
 * Preserves the legacy `t-<8hex>` format while eliminating duplicate tag IDs across devices.
 */
export function deriveTagId(name: string): string {
  const normalized = name.trim().toLowerCase();
  const digest = sha256(encoder.encode(`tessera-tag:${normalized}`));
  return `t-${uint8ArrayToHex(digest).slice(0, 8)}`;
}

/**
 * Derives a deterministic, device-independent collection ID from parent + normalized name.
 * Preserves the legacy `c-<8hex>` format so tombstone routing and phantom-folder guards stay valid.
 */
export function deriveCollectionId(name: string, parentId: string | null = null): string {
  const normalized = name.trim().toLowerCase();
  const parent = parentId || '';
  const digest = sha256(encoder.encode(`tessera-col:${parent}\0${normalized}`));
  return `c-${uint8ArrayToHex(digest).slice(0, 8)}`;
}

/**
 * Derives a deterministic UUID-formatted bookmark ID from a caller-supplied idempotency key.
 */
export function deriveBookmarkIdFromKey(idempotencyKey: string): string {
  const digest = sha256(encoder.encode(`tessera-bm:${idempotencyKey.trim()}`));
  const hex = uint8ArrayToHex(digest).slice(0, 32);
  // Stamp RFC 4122-compatible version (5) and variant (8) nibbles.
  const variantNibble = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variantNibble}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Derives a deterministic, device-independent feed source ID from the normalized feed URL.
 * Uses the `fs-` prefix so tombstone routing never collides with `t-`, `c-`, or bookmark UUIDs.
 */
export function deriveFeedSourceId(url: string): string {
  const normalized = url.trim().toLowerCase();
  const digest = sha256(encoder.encode(`tessera-feed:${normalized}`));
  return `fs-${uint8ArrayToHex(digest).slice(0, 12)}`;
}

/**
 * Computes a keyed deterministic delta ID so repeated `forceFullPush` / Resync runs on
 * unchanged records deduplicate cleanly via `(user_id, delta_id)` on the server without
 * exposing key material or entity contents.
 */
export function deriveIdempotentDeltaId(
  domain: string,
  keyBytes: Uint8Array,
  statePayload: string,
): string {
  const domainBytes = encoder.encode(`tessera-ffp:${domain}\0`);
  const payloadBytes = encoder.encode(statePayload);
  const sep = new Uint8Array([0]);
  const combined = new Uint8Array(
    domainBytes.byteLength + keyBytes.byteLength + sep.byteLength + payloadBytes.byteLength,
  );
  let offset = 0;
  combined.set(domainBytes, offset);
  offset += domainBytes.byteLength;
  combined.set(keyBytes, offset);
  offset += keyBytes.byteLength;
  combined.set(sep, offset);
  offset += sep.byteLength;
  combined.set(payloadBytes, offset);
  return `ffp-${uint8ArrayToHex(sha256(combined)).slice(0, 32)}`;
}
