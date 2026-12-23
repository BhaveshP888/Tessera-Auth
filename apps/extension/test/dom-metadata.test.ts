import { afterEach, describe, expect, it } from 'bun:test';
import {
  captureActiveTabMetadata,
  normalizeCapturedPageMetadata,
} from '../src/shared/dom-metadata.js';

const originalChrome = (globalThis as { chrome?: unknown }).chrome;

afterEach(() => {
  if (originalChrome === undefined) {
    delete (globalThis as { chrome?: unknown }).chrome;
  } else {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
  }
});

describe('Local DOM metadata capture', () => {
  it('normalizes valid metadata and drops unsafe or private-network image/favicon URLs', () => {
    const valid = normalizeCapturedPageMetadata(
      {
        title: '  Rich Article  ',
        description: '  Detailed meta description.  ',
        faviconUrl: 'https://example.org/assets/icon.svg',
        previewImageUrl: 'https://example.org/og-cover.png',
        selectedText: '  Important excerpt  ',
      },
      'https://example.org/post',
      'Fallback Title',
    );
    expect(valid).toEqual({
      url: 'https://example.org/post',
      title: 'Rich Article',
      description: 'Detailed meta description.',
      faviconUrl: 'https://example.org/assets/icon.svg',
      previewImageUrl: 'https://example.org/og-cover.png',
      selectedText: 'Important excerpt',
    });

    const sanitized = normalizeCapturedPageMetadata(
      {
        faviconUrl: 'http://192.168.1.10/favicon.ico',
        previewImageUrl: 'javascript:alert(1)',
      },
      'https://example.org/post',
      'Fallback Title',
    );
    expect(sanitized.title).toBe('Fallback Title');
    expect(sanitized.faviconUrl).toBe('');
    expect(sanitized.previewImageUrl).toBe('');

    const localOg = normalizeCapturedPageMetadata(
      { previewImageUrl: 'http://localhost:3000/preview.png' },
      'https://example.org/post',
      'Fallback',
    );
    expect(localOg.previewImageUrl).toBe('');
  });

  it('captures metadata via chrome.scripting.executeScript and fails soft on restricted tabs', async () => {
    (globalThis as { chrome?: unknown }).chrome = {
      scripting: {
        executeScript: async () => [
          {
            result: {
              title: 'OG Title',
              description: 'OG Desc',
              faviconUrl: 'https://news.example/icon.png',
              previewImageUrl: 'https://news.example/hero.jpg',
              selectedText: 'Quoted line',
            },
          },
        ],
      },
    };

    const captured = await captureActiveTabMetadata(7, 'https://news.example/story', 'Tab Title');
    expect(captured.title).toBe('OG Title');
    expect(captured.description).toBe('OG Desc');
    expect(captured.faviconUrl).toBe('https://news.example/icon.png');
    expect(captured.previewImageUrl).toBe('https://news.example/hero.jpg');
    expect(captured.selectedText).toBe('Quoted line');

    // Restricted tab rejection returns safe fallback without throwing.
    (globalThis as { chrome?: unknown }).chrome = {
      scripting: {
        executeScript: async () => {
          throw new Error('Cannot access contents of url "chrome://settings"');
        },
      },
    };
    const fallback = await captureActiveTabMetadata(8, 'https://news.example/story', 'Tab Title');
    expect(fallback.title).toBe('Tab Title');
    expect(fallback.description).toBe('');
    expect(fallback.previewImageUrl).toBe('');
  });
});
