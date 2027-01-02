import { describe, expect, test } from 'bun:test';
import {
  BookmarkSchema,
  type Bookmark,
} from '@tessera/schemas';
import {
  deriveFilenameOrNoteTitle,
  detectQuickAddKind,
  getEffectiveBookmarkKind,
  isGifUrl,
  isImageUrl,
  isPdfUrl,
  isSafeEmbeddedImageDataUri,
  resolveGifDirectUrl,
  resolvePdfViewerTarget,
} from '../src/bookmarks/media-type.js';

describe('Rich bookmark media-type helpers', () => {
  test('validates safe raster embedded image data URIs and rejects svg/html', () => {
    const webp = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
    expect(isSafeEmbeddedImageDataUri(webp)).toBe(webp);
    expect(isSafeEmbeddedImageDataUri('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe('');
    expect(isSafeEmbeddedImageDataUri('data:text/html;base64,PGh0bWw+')).toBe('');
  });

  test('detects GIF URLs and resolves Giphy/Imgur share links to direct GIFs', () => {
    expect(isGifUrl('https://cdn.example.com/funny-cat.gif')).toBe(true);
    expect(isGifUrl('https://example.com/anim?format=gif')).toBe(true);
    expect(isGifUrl('https://media.tenor.com/abc123/wave.gif')).toBe(true);
    expect(isGifUrl('https://giphy.com/gifs/dancing-cat-xT9IgDEI1iZyb2wqo8')).toBe(true);
    expect(isGifUrl('https://i.imgur.com/abc123.gifv')).toBe(true);
    expect(isGifUrl('data:image/gif;base64,R0lGODlhAQABAAAAACw=')).toBe(true);
    expect(isGifUrl('https://example.com/asset', 'image/gif')).toBe(true);
    expect(isGifUrl('https://example.com/photo.png')).toBe(false);

    expect(isImageUrl('https://giphy.com/gifs/dancing-cat-xT9IgDEI1iZyb2wqo8')).toBe(true);
    expect(detectQuickAddKind('https://giphy.com/gifs/dancing-cat-xT9IgDEI1iZyb2wqo8').kind).toBe('image');
    expect(detectQuickAddKind('https://i.imgur.com/abc123.gifv').kind).toBe('image');

    expect(resolveGifDirectUrl('https://giphy.com/gifs/dancing-cat-xT9IgDEI1iZyb2wqo8')).toBe(
      'https://media.giphy.com/media/xT9IgDEI1iZyb2wqo8/giphy.gif',
    );
    expect(resolveGifDirectUrl('https://giphy.com/embed/xT9IgDEI1iZyb2wqo8')).toBe(
      'https://media.giphy.com/media/xT9IgDEI1iZyb2wqo8/giphy.gif',
    );
    expect(resolveGifDirectUrl('https://i.imgur.com/abc123.gifv')).toBe(
      'https://i.imgur.com/abc123.gif',
    );
    expect(resolveGifDirectUrl('https://cdn.example.com/loop.gif')).toBe(
      'https://cdn.example.com/loop.gif',
    );
    expect(resolveGifDirectUrl('https://example.com/photo.jpg')).toBe('');
  });

  test('detects image URLs, all PDF URL styles, and plain vs markdown notes', () => {
    expect(isImageUrl('https://cdn.example.com/photo.webp?w=1200')).toBe(true);
    expect(isImageUrl('https://images.unsplash.com/photo-123?auto=format')).toBe(true);
    expect(isImageUrl('https://example.com/article')).toBe(false);

    expect(isPdfUrl('https://example.com/report.pdf?download=1#page=2')).toBe(true);
    expect(isPdfUrl('https://example.com/doc?format=pdf')).toBe(true);
    expect(isPdfUrl('https://arxiv.org/abs/2401.12345')).toBe(true);
    expect(isPdfUrl('https://openreview.net/pdf?id=abc123')).toBe(true);
    expect(isPdfUrl('https://github.com/org/repo/blob/main/docs/spec.pdf')).toBe(true);
    expect(isPdfUrl('https://example.com/blog/post')).toBe(false);

    expect(detectQuickAddKind('https://arxiv.org/abs/2401.12345').kind).toBe('pdf');
    expect(detectQuickAddKind('https://i.imgur.com/abc.png').kind).toBe('image');
    expect(detectQuickAddKind('github.com/facebook/react').kind).toBe('link');
    expect(detectQuickAddKind('Just a plain reminder note')).toEqual({
      kind: 'note',
      textFormat: 'plain',
    });
    expect(detectQuickAddKind('# Heading\n\nSome **bold** text')).toEqual({
      kind: 'note',
      textFormat: 'markdown',
    });
  });

  test('resolves arXiv, Google Drive, Dropbox, GitHub, and GitLab PDF viewer targets', () => {
    expect(resolvePdfViewerTarget('https://arxiv.org/abs/2401.12345').embedUrl).toBe(
      'https://arxiv.org/pdf/2401.12345.pdf',
    );
    expect(
      resolvePdfViewerTarget('https://drive.google.com/file/d/AbC_123-xyz/view?usp=sharing').embedUrl,
    ).toBe('https://drive.google.com/file/d/AbC_123-xyz/preview');
    expect(
      resolvePdfViewerTarget('https://www.dropbox.com/s/abc/paper.pdf?dl=0').embedUrl,
    ).toContain('raw=1');
    expect(
      resolvePdfViewerTarget('https://github.com/org/repo/blob/main/paper.pdf').embedUrl,
    ).toBe('https://raw.githubusercontent.com/org/repo/main/paper.pdf');
    expect(
      resolvePdfViewerTarget('https://gitlab.com/org/repo/-/blob/main/paper.pdf').embedUrl,
    ).toBe('https://gitlab.com/org/repo/-/raw/main/paper.pdf');
  });

  test('infers legacy kinds and enforces kind-aware BookmarkSchema validation', () => {
    const now = new Date().toISOString();
    expect(
      BookmarkSchema.safeParse({
        id: 'n-1',
        url: '',
        kind: 'note',
        textFormat: 'markdown',
        noteBody: '# Hello',
        title: 'Hello',
        createdAt: now,
        updatedAt: now,
      }).success,
    ).toBe(true);

    expect(
      BookmarkSchema.safeParse({
        id: 'i-1',
        url: '',
        kind: 'image',
        embeddedImage: 'data:image/png;base64,iVBORw0KGgo=',
        title: 'Clip',
        createdAt: now,
        updatedAt: now,
      }).success,
    ).toBe(true);

    expect(
      BookmarkSchema.safeParse({
        id: 'l-bad',
        url: '',
        kind: 'link',
        title: 'Missing URL',
        createdAt: now,
        updatedAt: now,
      }).success,
    ).toBe(false);

    expect(
      getEffectiveBookmarkKind({
        url: 'https://arxiv.org/pdf/2401.12345.pdf',
      } as Bookmark),
    ).toBe('pdf');
    expect(
      deriveFilenameOrNoteTitle({
        kind: 'note',
        noteBody: '# Release Notes\nSecond line',
      }),
    ).toBe('Release Notes');
  });
});
