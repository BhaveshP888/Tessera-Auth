import {
  MAX_MOSAIC_CIPHERTEXT_BYTES,
  MOSAIC_ID_REGEX,
  MOSAIC_KEY_REGEX,
  MosaicOwnerMetaV1Schema,
  MosaicPayloadV1Schema,
  type MosaicOwnerMetaV1,
  type MosaicPayloadV1,
} from '@tessera/schemas';
import {
  base64ToUint8Array,
  sealRecord,
  uint8ArrayToBase64,
  unsealRecord,
} from '../crypto/index.js';

const MOSAIC_ID_BYTE_LENGTH = 16;
const MOSAIC_KEY_BYTE_LENGTH = 32;

const encoder = new TextEncoder();

export const uint8ArrayToBase64Url = (bytes: Uint8Array): string =>
  uint8ArrayToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

export const base64UrlToUint8Array = (value: string): Uint8Array => {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return base64ToUint8Array(padded + '='.repeat(padLen));
};

export const buildMosaicAad = (id: string): Uint8Array =>
  encoder.encode(`tessera-mosaic-v1:${id}`);

export const buildMosaicOwnerAad = (id: string): Uint8Array =>
  encoder.encode(`tessera-mosaic-owner-v1:${id}`);

export const generateMosaicId = (): string => {
  const bytes = new Uint8Array(MOSAIC_ID_BYTE_LENGTH);
  crypto.getRandomValues(bytes);
  return uint8ArrayToBase64Url(bytes);
};

export const generateMosaicKey = (): Uint8Array => {
  const bytes = new Uint8Array(MOSAIC_KEY_BYTE_LENGTH);
  crypto.getRandomValues(bytes);
  return bytes;
};

export const buildMosaicUrl = (origin: string, id: string, shareKey: string): string => {
  const cleanOrigin = origin.replace(/\/+$/g, '');
  return `${cleanOrigin}/s/${encodeURIComponent(id)}#${encodeURIComponent(shareKey)}`;
};

export const parseMosaicUrlPath = (pathname: string): string | null => {
  const match = /^\/s\/([A-Za-z0-9_-]{16,32})\/?$/.exec(pathname);
  return match?.[1] ?? null;
};

export const estimateBase64ByteLength = (b64: string): number => {
  const clean = b64.replace(/\s+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
};

export interface SealedMosaic {
  id: string;
  shareKey: string;
  ciphertext: string;
  nonce: string;
  byteLength: number;
}

export type SealMosaicResult =
  | { success: true; data: SealedMosaic }
  | { success: false; error: string };

export const sealMosaic = (payload: MosaicPayloadV1): SealMosaicResult => {
  const parsed = MosaicPayloadV1Schema.safeParse(payload);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'Invalid Mosaic payload',
    };
  }

  const id = generateMosaicId();
  const key = generateMosaicKey();
  const shareKey = uint8ArrayToBase64Url(key);
  const { ciphertext, nonce } = sealRecord(key, parsed.data, buildMosaicAad(id));
  const byteLength = estimateBase64ByteLength(ciphertext);

  if (byteLength > MAX_MOSAIC_CIPHERTEXT_BYTES) {
    return {
      success: false,
      error: `Mosaic exceeds the ${Math.floor(MAX_MOSAIC_CIPHERTEXT_BYTES / 1024)} KiB limit.`,
    };
  }

  return {
    success: true,
    data: { id, shareKey, ciphertext, nonce, byteLength },
  };
};

export const resealMosaicWithKey = (
  id: string,
  shareKey: string,
  payload: MosaicPayloadV1,
): SealMosaicResult => {
  if (!MOSAIC_ID_REGEX.test(id)) {
    return { success: false, error: 'Invalid Mosaic ID.' };
  }
  const cleanKey = decodeURIComponent(shareKey.replace(/^#/, '').trim());
  if (!MOSAIC_KEY_REGEX.test(cleanKey)) {
    return { success: false, error: 'Invalid Mosaic share key.' };
  }
  const parsed = MosaicPayloadV1Schema.safeParse(payload);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || 'Invalid Mosaic payload',
    };
  }
  const keyBytes = base64UrlToUint8Array(cleanKey);
  if (keyBytes.byteLength !== MOSAIC_KEY_BYTE_LENGTH) {
    return { success: false, error: 'Invalid decryption key length.' };
  }
  const { ciphertext, nonce } = sealRecord(keyBytes, parsed.data, buildMosaicAad(id));
  const byteLength = estimateBase64ByteLength(ciphertext);
  if (byteLength > MAX_MOSAIC_CIPHERTEXT_BYTES) {
    return {
      success: false,
      error: `Mosaic exceeds the ${Math.floor(MAX_MOSAIC_CIPHERTEXT_BYTES / 1024)} KiB limit.`,
    };
  }
  return {
    success: true,
    data: { id, shareKey: cleanKey, ciphertext, nonce, byteLength },
  };
};

export type UnsealMosaicResult =
  | { success: true; data: MosaicPayloadV1 }
  | { success: false; error: string };

export const unsealMosaic = (
  id: string,
  shareKey: string,
  ciphertext: string,
  nonce: string,
): UnsealMosaicResult => {
  if (!MOSAIC_ID_REGEX.test(id)) {
    return { success: false, error: 'Invalid Mosaic link ID.' };
  }
  const cleanKey = decodeURIComponent(shareKey.replace(/^#/, '').trim());
  if (!MOSAIC_KEY_REGEX.test(cleanKey)) {
    return { success: false, error: 'Missing or invalid decryption key in link.' };
  }

  let keyBytes: Uint8Array;
  try {
    keyBytes = base64UrlToUint8Array(cleanKey);
  } catch {
    return { success: false, error: 'Malformed decryption key.' };
  }

  if (keyBytes.byteLength !== MOSAIC_KEY_BYTE_LENGTH) {
    return { success: false, error: 'Invalid decryption key length.' };
  }

  const unsealed = unsealRecord<unknown>(keyBytes, ciphertext, nonce, buildMosaicAad(id));
  if (unsealed.error || !unsealed.data) {
    return {
      success: false,
      error: 'Could not decrypt this Mosaic. Check that you opened the full link.',
    };
  }

  const parsed = MosaicPayloadV1Schema.safeParse(unsealed.data);
  if (!parsed.success) {
    return {
      success: false,
      error: 'Mosaic payload format is invalid or unsupported.',
    };
  }

  return { success: true, data: parsed.data };
};

export const sealMosaicOwnerMeta = (
  recordKey: Uint8Array,
  id: string,
  meta: MosaicOwnerMetaV1,
): { ciphertext: string; nonce: string } => {
  const validated = MosaicOwnerMetaV1Schema.parse(meta);
  return sealRecord(recordKey, validated, buildMosaicOwnerAad(id));
};

export const unsealMosaicOwnerMeta = (
  recordKey: Uint8Array,
  id: string,
  ciphertext: string,
  nonce: string,
): { success: true; data: MosaicOwnerMetaV1 } | { success: false; error: string } => {
  const unsealed = unsealRecord<unknown>(
    recordKey,
    ciphertext,
    nonce,
    buildMosaicOwnerAad(id),
  );
  if (unsealed.error || !unsealed.data) {
    return { success: false, error: unsealed.error || 'Failed to decrypt Mosaic metadata' };
  }
  const parsed = MosaicOwnerMetaV1Schema.safeParse(unsealed.data);
  if (!parsed.success) {
    return { success: false, error: 'Invalid Mosaic metadata format' };
  }
  return { success: true, data: parsed.data };
};
