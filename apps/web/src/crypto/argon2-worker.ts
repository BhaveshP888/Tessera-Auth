import { deriveVaultKekArgon2id } from '@tessera/core';
import type { VaultArgon2Params, VaultUnlockMode } from '@tessera/schemas';

interface WorkerRequest {
  id: number;
  secret: string;
  salt: Uint8Array;
  mode: VaultUnlockMode;
  params: VaultArgon2Params;
}

interface WorkerResponse {
  id: number;
  key?: Uint8Array;
  error?: string;
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const { id, secret, salt, mode, params } = event.data;
  try {
    const key = deriveVaultKekArgon2id(secret, salt, mode, params);
    const response: WorkerResponse = { id, key };
    (self as unknown as Worker).postMessage(response, [key.buffer]);
  } catch (err) {
    const response: WorkerResponse = {
      id,
      error: err instanceof Error ? err.message : 'Argon2id worker failed',
    };
    (self as unknown as Worker).postMessage(response);
  }
};
