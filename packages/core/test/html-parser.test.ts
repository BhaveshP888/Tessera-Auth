import { describe, expect, test } from 'bun:test';
import { parseHtmlMetadata } from '../src/metadata/html-parser.js';

describe('parseHtmlMetadata (pure worker/server HTML parser)', () => {
  test('extracts Open Graph title, description, preview image, and best favicon', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Fallback Title</title>
          <meta name="description" content="Fallback &amp; desc">
          <meta content="OG &ldquo;Title&rdquo; &#39;Test&#39;" property="og:title">
          <meta property="og:description" content="Rich summary &mdash; fast &amp; private">
          <meta property="og:image" content="/assets/cover.png">
          <link rel="icon" href="/favicon-16.png" sizes="16x16">
          <link rel="icon" type="image/svg+xml" href="/favicon.svg">
        </head>
        <body></body>
      </html>
    `;
    const meta = parseHtmlMetadata(html, 'https://example.com/posts/hello');
    expect(meta.title).toBe("OG “Title” 'Test'");
    expect(meta.description).toBe('Rich summary — fast & private');
    expect(meta.previewImageUrl).toBe('https://example.com/assets/cover.png');
    expect(meta.faviconUrl).toBe('https://example.com/favicon.svg');
  });

  test('ignores comments/scripts and strips private or non-http URLs', () => {
    const html = `
      <html><head>
        <!-- <meta property="og:title" content="Evil Comment Title"> -->
        <script>const x = '<meta property="og:image" content="https://bad.example/x.png">';</script>
        <title>  Clean   Title  </title>
        <meta property="og:image" content="http://127.0.0.1/secret.png">
        <link rel="icon" href="javascript:alert(1)">
      </head></html>
    `;
    const meta = parseHtmlMetadata(html, 'https://docs.example.org/');
    expect(meta.title).toBe('Clean Title');
    expect(meta.previewImageUrl).toBe('');
    expect(meta.faviconUrl).toBe('');
  });
});
