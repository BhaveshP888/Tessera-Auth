import { describe, expect, it } from 'bun:test';
import {
  buildChromeManifest,
  buildFirefoxManifest,
  parseAllowedBridgeOrigins,
  validateChromeManifest,
  validateFirefoxManifest,
} from '../scripts/manifest.js';

async function loadBaseManifest(): Promise<Record<string, unknown>> {
  return (await Bun.file(new URL('../public/manifest.json', import.meta.url)).json()) as Record<
    string,
    unknown
  >;
}

describe('Extension release manifests', () => {
  it('moves localhost host permissions to optional permissions for Chrome', async () => {
    const base = await loadBaseManifest();
    const chrome = buildChromeManifest(base);
    validateChromeManifest(chrome);

    expect(chrome['host_permissions']).not.toContain('http://localhost/*');
    expect(chrome['host_permissions']).not.toContain('http://127.0.0.1/*');
    expect(chrome['optional_host_permissions']).toEqual(
      expect.arrayContaining(['http://localhost/*', 'http://127.0.0.1/*']),
    );
    expect(chrome['side_panel']).toBeDefined();
    expect((chrome['background'] as { service_worker?: string }).service_worker).toBe(
      'background.js',
    );
    expect(chrome['browser_specific_settings']).toBeUndefined();
  });

  it('builds a valid Firefox MV3 manifest with sidebar_action and event page background', async () => {
    const base = await loadBaseManifest();
    const firefox = buildFirefoxManifest(base);
    validateFirefoxManifest(firefox);

    expect(firefox['side_panel']).toBeUndefined();
    expect(firefox['minimum_chrome_version']).toBeUndefined();
    expect(firefox['permissions']).not.toContain('sidePanel');
    expect(firefox['sidebar_action']).toBeDefined();
    const background = firefox['background'] as { scripts?: string[]; service_worker?: string };
    expect(background.scripts).toEqual(['background.js']);
    expect(background.service_worker).toBeUndefined();
    expect(
      (firefox['browser_specific_settings'] as { gecko?: { id?: string } }).gecko?.id,
    ).toBe('tessera@bookmarks.local');
  });

  it('keeps localhost content-script matches in both release manifests', async () => {
    const base = await loadBaseManifest();
    for (const manifest of [buildChromeManifest(base), buildFirefoxManifest(base)]) {
      const scripts = manifest['content_scripts'] as Array<{ matches: string[] }>;
      expect(scripts[0]?.matches).toEqual(
        expect.arrayContaining(['http://localhost/*', 'http://127.0.0.1/*']),
      );
    }
  });

  it('rejects invalid release manifests', async () => {
    const base = await loadBaseManifest();
    const chrome = buildChromeManifest(base);
    expect(() =>
      validateChromeManifest({ ...chrome, host_permissions: ['http://localhost/*'] }),
    ).toThrow();

    const firefox = buildFirefoxManifest(base);
    expect(() =>
      validateFirefoxManifest({ ...firefox, permissions: ['sidePanel'] }),
    ).toThrow();
    expect(() =>
      validateFirefoxManifest({ ...firefox, browser_specific_settings: undefined }),
    ).toThrow();
  });

  it('resolves allowed HTTPS bridge origins from config or defaults', () => {
    expect(parseAllowedBridgeOrigins(undefined)).toEqual([
      'https://tesserabm.pages.dev',
      'https://tesserabm.vercel.app',
      'https://tessera-auth.vercel.app',
    ]);
    expect(
      parseAllowedBridgeOrigins(
        'https://selfhosted.example.com, http://insecure.example.com, https://selfhosted.example.com/',
      ),
    ).toEqual(['https://selfhosted.example.com']);
  });
});
