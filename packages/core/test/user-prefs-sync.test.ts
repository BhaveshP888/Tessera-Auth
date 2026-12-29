import { describe, expect, test } from 'bun:test';
import { generateMasterKey } from '../src/crypto/index.js';
import { MutationLog } from '../src/store/mutation-log.js';

describe('E2EE user_prefs sync', () => {
  test('seals preferences without exposing plaintext and reconciles via HLC LWW', () => {
    const masterKey = generateMasterKey();
    const deviceA = new MutationLog({}, undefined, 'device-a');
    const deviceB = new MutationLog({}, undefined, 'device-b');

    const deltaOld = deviceA.recordUserPreferencesMutation({
      preferences: {
        usePreviewProxy: true,
        showPreviewImages: true,
        viewLayout: 'gallery',
        theme: 'obsidian',
      },
      masterKey,
      deviceId: 'device-a',
    });

    expect(deltaOld.entityType).toBe('user_prefs');
    expect(deltaOld.ciphertext).not.toContain('usePreviewProxy');
    expect(deltaOld.ciphertext).not.toContain('obsidian');

    // Device B (fresh login) restores preferences even from self-device or peer device.
    const firstPull = deviceB.reconcileRemoteDeltas({
      deltas: [deltaOld],
      localBookmarks: [],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'device-b',
    });

    expect(firstPull.updatedUserPreferences?.usePreviewProxy).toBe(true);
    expect(firstPull.updatedUserPreferences?.viewLayout).toBe('gallery');
    expect(firstPull.updatedUserPreferences?.theme).toBe('obsidian');

    // Newer change on Device B wins over older Device A delta.
    const deltaNew = deviceB.recordUserPreferencesMutation({
      preferences: {
        usePreviewProxy: false,
        showPreviewImages: true,
        viewLayout: 'table',
        theme: 'paper',
      },
      masterKey,
      deviceId: 'device-b',
    });

    const staleReplay = deviceB.reconcileRemoteDeltas({
      deltas: [deltaOld],
      localBookmarks: [],
      localCollections: [],
      localTags: [],
      localUserPrefsUpdatedAt: deltaNew.createdAt,
      localUserPrefsHlc: deviceB.getHlc(),
      masterKey,
      vaultMasterKey: null,
      deviceId: 'device-a',
    });
    expect(staleReplay.updatedUserPreferences).toBeUndefined();

    // Fresh Device A receives Device B's newer update cleanly.
    const secondPull = deviceA.reconcileRemoteDeltas({
      deltas: [deltaNew],
      localBookmarks: [],
      localCollections: [],
      localTags: [],
      localUserPrefsUpdatedAt: deltaOld.createdAt,
      localUserPrefsHlc: deviceA.getHlc(),
      masterKey,
      vaultMasterKey: null,
      deviceId: 'device-a',
    });
    expect(secondPull.updatedUserPreferences?.usePreviewProxy).toBe(false);
    expect(secondPull.updatedUserPreferences?.viewLayout).toBe('table');
    expect(secondPull.updatedUserPreferences?.theme).toBe('paper');
  });
});
