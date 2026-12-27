import { base64ToUint8Array } from '@tessera/core';
import type { PasskeyUnlockConfig } from '@tessera/schemas';

export interface PasskeyCredentialApi {
  create?: (options: CredentialCreationOptions) => Promise<Credential | null>;
  get?: (options: CredentialRequestOptions) => Promise<Credential | null>;
}

export interface PasskeyEnvironment {
  credentials: PasskeyCredentialApi;
  rpId?: string;
}

export interface PasskeyRegistrationResult {
  success: boolean;
  credentialId?: string;
  prfOutput?: Uint8Array;
  prfSalt?: string;
  rpId?: string;
  error?: string;
}

export interface PasskeyAuthenticationResult {
  success: boolean;
  prfOutput?: Uint8Array;
  error?: string;
}

interface PrfExtensionResults {
  prf?: {
    enabled?: boolean;
    results?: {
      first?: unknown;
      second?: unknown;
    };
  };
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const base64 =
    typeof globalThis.btoa === 'function'
      ? globalThis.btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return base64ToUint8Array(padded);
}

function toUint8Array(value: unknown): Uint8Array | null {
  if (!value) return null;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (Array.isArray(value)) return new Uint8Array(value as number[]);
  return null;
}

function readPrfOutput(credential: unknown): Uint8Array | null {
  const results = (credential as { clientExtensionResults?: () => unknown })
    ?.clientExtensionResults?.() as PrfExtensionResults | undefined;
  return toUint8Array(
    results?.prf?.results?.first ?? results?.prf?.results?.second,
  );
}

function resolveRpId(explicitRpId?: string): string | undefined {
  if (explicitRpId && explicitRpId.trim()) return explicitRpId.trim();
  try {
    const location = globalThis.location;
    if (!location) return undefined;
    // Chrome extension origins cannot use a web RP ID; omitting rp.id lets the
    // browser apply the effective origin domain.
    if (location.protocol === 'chrome-extension:' || location.protocol === 'moz-extension:') {
      return undefined;
    }
    return location.hostname || undefined;
  } catch {
    return undefined;
  }
}

function resolveEnvironment(env?: PasskeyEnvironment): PasskeyEnvironment | null {
  if (env) return env;
  if (
    typeof navigator === 'undefined' ||
    !navigator.credentials ||
    typeof navigator.credentials.create !== 'function' ||
    typeof navigator.credentials.get !== 'function'
  ) {
    return null;
  }
  return {
    credentials: navigator.credentials as PasskeyCredentialApi,
    rpId: resolveRpId(),
  };
}

export function isPasskeyUnlockSupported(): boolean {
  return resolveEnvironment() !== null;
}

function formatPasskeyError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'NotAllowedError') {
      return 'Passkey prompt was cancelled or timed out.';
    }
    if (err.name === 'InvalidStateError') {
      return 'A passkey is already registered for this device. Try unlocking with it or remove it first.';
    }
    if (err.name === 'SecurityError') {
      return 'Passkeys are not available for this extension origin.';
    }
    if (err.name === 'NotSupportedError') {
      return 'This browser or authenticator does not support passkeys.';
    }
    return err.message || 'Passkey operation failed.';
  }
  return 'Passkey operation failed.';
}

function buildPrfInputs(salt: Uint8Array): AuthenticationExtensionsClientInputs {
  return { prf: { eval: { first: salt } } } as unknown as AuthenticationExtensionsClientInputs;
}

function prfOutputsEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Registers a platform passkey and obtains its WebAuthn PRF output. The PRF
 * output is only used to wrap the Vault Master Key locally and is never sent
 * anywhere. If the authenticator does not support PRF, passkey unlock is not
 * enabled.
 */
export async function registerVaultPasskey(
  label = 'Tessera Vault',
  env?: PasskeyEnvironment,
): Promise<PasskeyRegistrationResult> {
  const resolvedEnv = resolveEnvironment(env);
  if (!resolvedEnv || typeof resolvedEnv.credentials.create !== 'function') {
    return { success: false, error: 'Passkeys are not supported in this browser.' };
  }

  try {
    const rpId = resolvedEnv.rpId;
    const challenge = randomBytes(32);
    const userId = randomBytes(16);
    const salt = randomBytes(32);
    const displayName = (label || 'Tessera Vault').trim().slice(0, 64);

    const creationOptions = {
      publicKey: {
        challenge,
        rp: { name: 'Tessera', ...(rpId ? { id: rpId } : {}) },
        user: {
          id: userId,
          name: displayName,
          displayName,
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          residentKey: 'preferred',
          userVerification: 'required',
        },
        timeout: 60_000,
        attestation: 'none',
        extensions: buildPrfInputs(salt),
      },
    } as unknown as CredentialCreationOptions;

    const credential = await resolvedEnv.credentials.create(creationOptions);
    if (!credential) {
      return { success: false, error: 'Passkey creation was cancelled.' };
    }
    const credentialWithRawId = credential as PublicKeyCredential;
    const rawIdBytes = toUint8Array(credentialWithRawId.rawId);
    const credentialId = rawIdBytes
      ? bytesToBase64Url(rawIdBytes)
      : credentialWithRawId.id;

    let prfOutput = readPrfOutput(credential);
    if (!prfOutput && typeof resolvedEnv.credentials.get === 'function') {
      // Some authenticators only return PRF output during assertion.
      const assertionOptions = {
        publicKey: {
          challenge: randomBytes(32),
          ...(rpId ? { rpId } : {}),
          allowCredentials: [
            {
              type: 'public-key',
              id: rawIdBytes ?? base64UrlToBytes(credentialId),
            },
          ],
          userVerification: 'required',
          timeout: 60_000,
          extensions: buildPrfInputs(salt),
        },
      } as unknown as CredentialRequestOptions;
      const assertion = await resolvedEnv.credentials.get(assertionOptions);
      prfOutput = assertion ? readPrfOutput(assertion) : null;
    }

    if (!prfOutput) {
      return {
        success: false,
        error:
          'This authenticator did not return a WebAuthn PRF secret, so passkey unlock cannot be enabled.',
      };
    }

    return {
      success: true,
      credentialId,
      prfOutput,
      prfSalt: bytesToBase64Url(salt),
      ...(rpId ? { rpId } : {}),
    };
  } catch (err) {
    return { success: false, error: formatPasskeyError(err) };
  }
}

/**
 * Authenticates with the enrolled passkey and retrieves the WebAuthn PRF
 * output used to unwrap the Vault Master Key locally.
 */
export async function authenticateVaultPasskey(
  config: PasskeyUnlockConfig,
  env?: PasskeyEnvironment,
): Promise<PasskeyAuthenticationResult> {
  const resolvedEnv = resolveEnvironment(env);
  if (!resolvedEnv || typeof resolvedEnv.credentials.get !== 'function') {
    return { success: false, error: 'Passkeys are not supported in this browser.' };
  }

  try {
    let salt: Uint8Array;
    let credentialIdBytes: Uint8Array;
    try {
      salt = config.prfSalt
        ? base64UrlToBytes(config.prfSalt)
        : base64ToUint8Array(config.salt);
      credentialIdBytes = base64UrlToBytes(config.credentialId);
    } catch {
      return { success: false, error: 'Passkey configuration is invalid.' };
    }
    if (salt.byteLength < 16 || credentialIdBytes.byteLength === 0) {
      return { success: false, error: 'Passkey configuration is invalid.' };
    }

    const rpId = config.rpId || resolvedEnv.rpId;
    const requestOptions = {
      publicKey: {
        challenge: randomBytes(32),
        ...(rpId ? { rpId } : {}),
        allowCredentials: [
          {
            type: 'public-key',
            id: credentialIdBytes,
          },
        ],
        userVerification: 'required',
        timeout: 60_000,
        extensions: buildPrfInputs(salt),
      },
    } as unknown as CredentialRequestOptions;

    const assertion = await resolvedEnv.credentials.get(requestOptions);
    if (!assertion) {
      return { success: false, error: 'Passkey verification was cancelled.' };
    }

    const prfOutput = readPrfOutput(assertion);
    if (!prfOutput) {
      return {
        success: false,
        error: 'Authenticator did not return a WebAuthn PRF secret.',
      };
    }

    // The PRF output is a deterministic secret; keep a defensive copy only.
    return { success: true, prfOutput: new Uint8Array(prfOutput) };
  } catch (err) {
    return { success: false, error: formatPasskeyError(err) };
  }
}

export const passkeyTestHelpers = {
  readPrfOutput,
  prfOutputsEqual,
};
