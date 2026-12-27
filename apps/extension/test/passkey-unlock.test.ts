import { describe, expect, it } from 'bun:test';

import {
  authenticateVaultPasskey,
  base64UrlToBytes,
  bytesToBase64Url,
  registerVaultPasskey,
  type PasskeyCredentialApi,
  type PasskeyEnvironment,
} from '../src/shared/passkey-unlock.js';

const PRF_BYTES = new Uint8Array(32).fill(7);

function makeCredential(options: {
  idBytes?: Uint8Array;
  prfOutput?: Uint8Array | null;
  prfField?: 'first' | 'second';
}) {
  const idBytes = options.idBytes ?? new Uint8Array([1, 2, 3, 4]);
  const prfOutput = options.prfOutput === undefined ? PRF_BYTES : options.prfOutput;
  return {
    id: bytesToBase64Url(idBytes),
    rawId: idBytes.buffer.slice(
      idBytes.byteOffset,
      idBytes.byteOffset + idBytes.byteLength,
    ),
    clientExtensionResults: () => ({
      prf: {
        enabled: true,
        results:
          prfOutput === null
            ? {}
            : {
                [options.prfField ?? 'first']: prfOutput.buffer.slice(
                  prfOutput.byteOffset,
                  prfOutput.byteOffset + prfOutput.byteLength,
                ),
              },
      },
    }),
  } as unknown as Credential;
}

function makeEnv(credentials: PasskeyCredentialApi, rpId?: string): PasskeyEnvironment {
  return { credentials, ...(rpId ? { rpId } : {}) };
}

describe('Passkey unlock WebAuthn helpers', () => {
  it('registers a passkey with PRF evaluation and returns its credential id and PRF output', async () => {
    const idBytes = new Uint8Array([10, 20, 30, 40]);
    let observedOptions: CredentialCreationOptions | undefined;
    const env = makeEnv(
      {
        async create(options) {
          observedOptions = options;
          return makeCredential({ idBytes, prfOutput: PRF_BYTES });
        },
      },
      'vault.example',
    );

    const result = await registerVaultPasskey('Tessera Test Vault', env);

    expect(result.success).toBe(true);
    expect(result.credentialId).toBe(bytesToBase64Url(idBytes));
    expect(result.rpId).toBe('vault.example');
    expect(result.prfOutput).toEqual(PRF_BYTES);
    expect(result.prfSalt).toBeDefined();

    const publicKey = (observedOptions as { publicKey: PublicKeyCredentialCreationOptions })
      .publicKey;
    expect(publicKey.rp.id).toBe('vault.example');
    expect(publicKey.attestation).toBe('none');
    expect(publicKey.authenticatorSelection?.residentKey).toBe('preferred');
    expect(publicKey.authenticatorSelection?.userVerification).toBe('required');
    const prf = (publicKey.extensions as unknown as {
      prf: { eval: { first: Uint8Array } };
    }).prf;
    expect(prf.eval.first).toBeInstanceOf(Uint8Array);
    expect(prf.eval.first.byteLength).toBe(32);
    expect(result.prfSalt).toBe(bytesToBase64Url(prf.eval.first));
  });

  it('falls back to a WebAuthn assertion when PRF output is only returned during get()', async () => {
    const calls: string[] = [];
    let creationSalt: Uint8Array | undefined;
    let assertionSalt: Uint8Array | undefined;
    const env = makeEnv(
      {
        async create(options) {
          calls.push('create');
          creationSalt = (
            options as unknown as {
              publicKey: { extensions: { prf: { eval: { first: Uint8Array } } } };
            }
          ).publicKey.extensions.prf.eval.first;
          return makeCredential({ prfOutput: null });
        },
        async get(options) {
          calls.push('get');
          assertionSalt = (
            options as unknown as {
              publicKey: { extensions: { prf: { eval: { first: Uint8Array } } } };
            }
          ).publicKey.extensions.prf.eval.first;
          return makeCredential({ prfOutput: PRF_BYTES, prfField: 'second' });
        },
      },
      'vault.example',
    );

    const result = await registerVaultPasskey('Vault', env);

    expect(calls).toEqual(['create', 'get']);
    expect(result.success).toBe(true);
    expect(result.prfOutput).toEqual(PRF_BYTES);
    expect(creationSalt).toEqual(assertionSalt);
  });

  it('fails closed when the authenticator does not provide a PRF secret', async () => {
    let getCalls = 0;
    const env = makeEnv({
      async create() {
        return makeCredential({ prfOutput: null });
      },
      async get() {
        getCalls += 1;
        return makeCredential({ prfOutput: null });
      },
    });

    const result = await registerVaultPasskey('Vault', env);

    expect(getCalls).toBe(1);
    expect(result.success).toBe(false);
    expect(result.prfOutput).toBeUndefined();
    expect(result.error).toContain('PRF');
  });

  it('authenticates with the enrolled credential and returns a defensive PRF output copy', async () => {
    const salt = new Uint8Array(16).fill(3);
    const prfSalt = new Uint8Array(32).fill(9);
    const credentialIdBytes = new Uint8Array([9, 8, 7, 6]);
    const config = {
      credentialId: bytesToBase64Url(credentialIdBytes),
      rpId: 'vault.example',
      salt: Buffer.from(salt).toString('base64'),
      prfSalt: bytesToBase64Url(prfSalt),
      wrappedVaultKey: 'ciphertext',
      wrappedVaultKeyNonce: 'nonce',
      createdAt: '2026-12-15T00:00:00.000Z',
    };
    let observedOptions: CredentialRequestOptions | undefined;
    const env = makeEnv({
      async get(options) {
        observedOptions = options;
        return makeCredential({ prfOutput: PRF_BYTES });
      },
    });

    const result = await authenticateVaultPasskey(config, env);

    expect(result.success).toBe(true);
    expect(result.prfOutput).toEqual(PRF_BYTES);
    expect(result.prfOutput).not.toBe(PRF_BYTES);

    const publicKey = (observedOptions as { publicKey: PublicKeyCredentialRequestOptions })
      .publicKey;
    expect(publicKey.rpId).toBe('vault.example');
    expect(publicKey.userVerification).toBe('required');
    expect(publicKey.allowCredentials?.[0]?.id).toEqual(credentialIdBytes);
    expect(
      (publicKey.extensions as unknown as { prf: { eval: { first: Uint8Array } } }).prf.eval
        .first,
    ).toEqual(prfSalt);

    result.prfOutput?.fill(0);
    expect(PRF_BYTES[0]).toBe(7);
  });

  it('rejects malformed passkey configs and maps cancellation errors', async () => {
    let getCalls = 0;
    const env = makeEnv({
      async get() {
        getCalls += 1;
        throw Object.assign(new Error('cancelled'), { name: 'NotAllowedError' });
      },
    });

    const invalid = await authenticateVaultPasskey(
      {
        credentialId: bytesToBase64Url(new Uint8Array([1])),
        salt: 'not-valid-base64!!',
        wrappedVaultKey: 'ciphertext',
        wrappedVaultKeyNonce: 'nonce',
        createdAt: '2026-12-15T00:00:00.000Z',
      },
      env,
    );
    expect(invalid.success).toBe(false);
    expect(invalid.error).toContain('invalid');
    expect(getCalls).toBe(0);

    const cancelled = await authenticateVaultPasskey(
      {
        credentialId: bytesToBase64Url(new Uint8Array([1, 2])),
        salt: Buffer.from(new Uint8Array(16).fill(1)).toString('base64'),
        wrappedVaultKey: 'ciphertext',
        wrappedVaultKeyNonce: 'nonce',
        createdAt: '2026-12-15T00:00:00.000Z',
      },
      env,
    );
    expect(cancelled.success).toBe(false);
    expect(cancelled.error).toContain('cancelled');
    expect(getCalls).toBe(1);
  });

  it('round-trips base64url helper encoding', () => {
    const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255]);
    expect(base64UrlToBytes(bytesToBase64Url(bytes))).toEqual(bytes);
  });
});
