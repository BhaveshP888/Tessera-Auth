import { base64ToUint8Array, deriveRecordKey } from '@tessera/core';

export const getMosaicOwnerMetaKey = (masterKeyBase64: string): Uint8Array => {
  const masterKey = base64ToUint8Array(masterKeyBase64);
  return deriveRecordKey(masterKey, 'mosaics-owner-meta');
};
