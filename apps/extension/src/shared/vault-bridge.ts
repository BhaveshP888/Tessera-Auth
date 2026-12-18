import { base64ToUint8Array, uint8ArrayToBase64 } from '@tessera/core';
import { z } from 'zod';

import { validateHttpUrl } from './url-match.js';

export const VAULT_SESSION_STORAGE_KEY = 'tessera_session_vault_master_key';
export const PENDING_CLIP_STORAGE_KEY = 'tessera_session_pending_clip';

const VAULT_KEY_BYTE_LENGTH = 32;
const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

export interface PendingClipDraft {
  url: string;
  title: string;
  notes: string;
}

export interface ChromeSessionStorageLike {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  setAccessLevel?(accessOptions: {
    accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS';
  }): Promise<void>;
}

const StoredVaultSessionSchema = z
  .object({
    keyB64: z.string().regex(BASE64_REGEX),
    unlockedAt: z.number().finite().nonnegative(),
  })
  .strict();

const PendingClipDraftSchema = z
  .object({
    url: z.string().min(1),
    title: z.string(),
    notes: z.string(),
  })
  .strict();

function resolveSessionArea(
  sessionArea?: ChromeSessionStorageLike,
): ChromeSessionStorageLike | null {
  if (sessionArea) {
    return sessionArea;
  }
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    return chrome.storage.session;
  }
  return null;
}

/**
 * Restricts `chrome.storage.session` to `TRUSTED_CONTEXTS` so content scripts
 * can never read ephemeral Vault keys or pending clip drafts.
 */
export async function configureSessionStorageAccess(
  sessionArea?: ChromeSessionStorageLike,
): Promise<void> {
  const area = resolveSessionArea(sessionArea);
  if (!area || typeof area.setAccessLevel !== 'function') {
    return;
  }
  try {
    await area.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  } catch {
    // Ignore environments where setAccessLevel is unsupported or restricted.
  }
}

/**
 * Persists the unlocked 32-byte Vault Master Key strictly in memory-backed
 * `chrome.storage.session`. No-ops safely when session storage is unavailable.
 */
export async function persistVaultSessionKey(
  keyBytes: Uint8Array,
  sessionArea?: ChromeSessionStorageLike,
): Promise<void> {
  if (!(keyBytes instanceof Uint8Array) || keyBytes.byteLength !== VAULT_KEY_BYTE_LENGTH) {
    throw new Error(`Vault session key must be exactly ${VAULT_KEY_BYTE_LENGTH} bytes.`);
  }

  const area = resolveSessionArea(sessionArea);
  if (!area) {
    return;
  }

  await area.set({
    [VAULT_SESSION_STORAGE_KEY]: {
      keyB64: uint8ArrayToBase64(keyBytes),
      unlockedAt: Date.now(),
    },
  });
}

/**
 * Reads and validates the active 32-byte Vault Master Key from `chrome.storage.session`.
 * Returns `null` when absent, malformed, or session storage is unavailable.
 */
export async function readVaultSessionKey(
  sessionArea?: ChromeSessionStorageLike,
): Promise<Uint8Array | null> {
  const area = resolveSessionArea(sessionArea);
  if (!area) {
    return null;
  }

  const stored = await area.get(VAULT_SESSION_STORAGE_KEY);
  const parsed = StoredVaultSessionSchema.safeParse(stored[VAULT_SESSION_STORAGE_KEY]);
  if (!parsed.success) {
    return null;
  }

  try {
    const decoded = base64ToUint8Array(parsed.data.keyB64);
    if (decoded.byteLength !== VAULT_KEY_BYTE_LENGTH) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Clears the Vault Master Key from `chrome.storage.session`.
 */
export async function clearVaultSessionKey(
  sessionArea?: ChromeSessionStorageLike,
): Promise<void> {
  const area = resolveSessionArea(sessionArea);
  if (!area) {
    return;
  }
  await area.remove(VAULT_SESSION_STORAGE_KEY);
}

/**
 * Stores a transient context-menu clip draft in `chrome.storage.session` when the
 * user is signed out so the popup can prefill it immediately after login.
 */
export async function savePendingClip(
  draft: PendingClipDraft,
  sessionArea?: ChromeSessionStorageLike,
): Promise<void> {
  const parsed = PendingClipDraftSchema.safeParse(draft);
  if (!parsed.success) {
    throw new Error('Invalid pending clip draft.');
  }
  if (!validateHttpUrl(parsed.data.url)) {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  const area = resolveSessionArea(sessionArea);
  if (!area) {
    return;
  }

  await area.set({
    [PENDING_CLIP_STORAGE_KEY]: parsed.data,
  });
}

/**
 * Reads and immediately deletes any transient pending clip draft from `chrome.storage.session`.
 */
export async function consumePendingClip(
  sessionArea?: ChromeSessionStorageLike,
): Promise<PendingClipDraft | null> {
  const area = resolveSessionArea(sessionArea);
  if (!area) {
    return null;
  }

  const stored = await area.get(PENDING_CLIP_STORAGE_KEY);
  const raw = stored[PENDING_CLIP_STORAGE_KEY];
  if (raw === undefined) {
    return null;
  }

  await area.remove(PENDING_CLIP_STORAGE_KEY);

  const parsed = PendingClipDraftSchema.safeParse(raw);
  if (!parsed.success || !validateHttpUrl(parsed.data.url)) {
    return null;
  }

  return parsed.data;
}
