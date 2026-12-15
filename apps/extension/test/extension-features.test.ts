import { describe, expect, it } from 'bun:test';
import {
  OPEN_SIDE_PANEL_COMMAND,
  SAVE_PAGE_COMMAND,
  handleOmniboxInputChanged,
} from '../src/background.js';

describe('Extension store-readiness and navigation features', () => {
  it('ships a store-ready manifest with shortcuts, omnibox, and existing icons', async () => {
    const manifest = (await Bun.file(
      new URL('../public/manifest.json', import.meta.url),
    ).json()) as {
      manifest_version: number;
      short_name?: string;
      description?: string;
      minimum_chrome_version?: string;
      commands?: Record<string, unknown>;
      omnibox?: { keyword?: string };
      icons?: Record<string, string>;
      action?: { default_popup?: string; default_icon?: Record<string, string> };
      permissions?: string[];
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.short_name).toBe('Tessera');
    expect(manifest.description?.length).toBeLessThanOrEqual(132);
    expect(manifest.minimum_chrome_version).toBe('116');
    expect(manifest.omnibox?.keyword).toBe('tessera');
    expect(manifest.commands).toBeDefined();
    expect(manifest.commands?.['_execute_action']).toBeDefined();
    expect(manifest.commands?.[SAVE_PAGE_COMMAND]).toBeDefined();
    expect(manifest.commands?.[OPEN_SIDE_PANEL_COMMAND]).toBeDefined();
    expect(manifest.commands?.[SAVE_PAGE_COMMAND]).toMatchObject({
      suggested_key: { default: 'Alt+Shift+T' },
    });
    expect(manifest.permissions).toContain('contextMenus');
    expect(manifest.permissions).toContain('sidePanel');

    const iconEntries = new Set([
      ...Object.values(manifest.icons ?? {}),
      ...Object.values(manifest.action?.default_icon ?? {}),
    ]);
    expect(iconEntries.size).toBeGreaterThanOrEqual(4);
    for (const iconPath of iconEntries) {
      const exists = await Bun.file(new URL(`../public/${iconPath}`, import.meta.url)).exists();
      expect(exists).toBe(true);
    }
    expect(
      await Bun.file(new URL('../popup.html', import.meta.url)).exists(),
    ).toBe(true);
    expect(
      await Bun.file(new URL('../sidepanel.html', import.meta.url)).exists(),
    ).toBe(true);
  });

  it('suggests saving URLs and opening Tessera from the omnibox', () => {
    let suggestions: Array<{ content: string; description: string }> = [];

    handleOmniboxInputChanged('https://example.com/article', (items) => {
      suggestions = items;
    });
    expect(suggestions.length).toBe(1);
    expect(suggestions[0]?.content).toBe('https://example.com/article');
    expect(suggestions[0]?.description).toContain('Save');

    handleOmniboxInputChanged('example.org/docs', (items) => {
      suggestions = items;
    });
    expect(suggestions[0]?.content).toBe('https://example.org/docs');

    handleOmniboxInputChanged('privacy bookmarks', (items) => {
      suggestions = items;
    });
    expect(suggestions[0]?.content).toBe('privacy bookmarks');
    expect(suggestions[0]?.description).toContain('Open Tessera');

    handleOmniboxInputChanged('   ', (items) => {
      suggestions = items;
    });
    expect(suggestions).toEqual([]);
  });

  it('escapes omnibox suggestion XML markup', () => {
    let suggestions: Array<{ content: string; description: string }> = [];
    handleOmniboxInputChanged('<script>&test', (items) => {
      suggestions = items;
    });
    expect(suggestions[0]?.description).toContain('&lt;script&gt;&amp;test');
  });
});
