import type { Bookmark } from '@tessera/schemas';
import { calculateMatchScorePrepared, extractTrigrams } from '../search/trigram.js';

export interface BookmarkSearchMatch {
  bookmark: Bookmark;
  score: number;
  matchedIn: string[];
  snippet: string | null;
}

const SNIPPET_LENGTH = 220;

function scoreText(
  q: string,
  tokens: string[],
  trigrams: Set<string> | null,
  text: string,
): number {
  if (!text) return 0;
  return calculateMatchScorePrepared(q, tokens, trigrams, text);
}

function scoreContentText(
  q: string,
  tokens: string[],
  text: string,
): number {
  if (!text) return 0;
  const lower = text.toLowerCase();
  if (lower === q) return 1;
  const index = lower.indexOf(q);
  if (index >= 0) {
    const lengthPenalty = Math.min(0.12, (q.length / Math.max(lower.length, 1)) * 0.12);
    const positionPenalty = Math.min(0.12, (index / Math.max(lower.length, 1)) * 0.12);
    return Math.max(0.55, 0.82 - lengthPenalty - positionPenalty);
  }
  if (tokens.length > 1 && tokens.every((token) => lower.includes(token))) {
    return 0.68;
  }
  return 0;
}

export function extractContentSnippet(
  text: string,
  query: string,
  maxLength: number = SNIPPET_LENGTH,
): string | null {
  const trimmed = query.trim();
  if (!trimmed || !text) return null;
  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  let index = lowerText.indexOf(lowerQuery);
  if (index < 0) {
    const firstToken = trimmed
      .toLowerCase()
      .split(/\s+/)
      .find((token) => token && lowerText.includes(token));
    if (firstToken) index = lowerText.indexOf(firstToken);
  }
  if (index < 0) return null;

  const halfWindow = Math.floor((maxLength - trimmed.length) / 2);
  const start = Math.max(0, index - Math.max(0, halfWindow));
  const end = Math.min(text.length, start + maxLength);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}

const readableTextCache = new WeakMap<object, string>();

function getReadableText(content: { text?: string; paragraphs?: string[] }): string {
  const cached = readableTextCache.get(content);
  if (cached !== undefined) return cached;
  const resolved =
    content.text && content.text.length > 0
      ? content.text
      : (content.paragraphs?.join('\n\n') ?? '');
  readableTextCache.set(content, resolved);
  return resolved;
}

/**
 * Builds a local-only searchable text representation for a bookmark,
 * including captured reader content, highlights, and archive snapshots.
 */
export function buildBookmarkSearchText(bookmark: Bookmark): string {
  const parts: string[] = [
    bookmark.title,
    bookmark.url,
    bookmark.description ?? '',
    bookmark.tags.join(' '),
    bookmark.notes ?? '',
  ];

  if (bookmark.readerContent) {
    parts.push(
      bookmark.readerContent.title,
      bookmark.readerContent.excerpt,
      bookmark.readerContent.byline ?? '',
      getReadableText(bookmark.readerContent),
    );
  }
  if (bookmark.highlights?.length) {
    for (const highlight of bookmark.highlights) {
      parts.push(highlight.text, highlight.note ?? '');
    }
  }
  if (bookmark.archiveSnapshot) {
    parts.push(
      bookmark.archiveSnapshot.title,
      bookmark.archiveSnapshot.excerpt,
      getReadableText(bookmark.archiveSnapshot),
    );
  }
  return parts.filter((part) => Boolean(part)).join(' ');
}

/**
 * Local fuzzy/trigram search across standard bookmark fields plus saved
 * reader/archive page content and highlights. No network or server calls.
 */
export function searchBookmarksWithContent(
  bookmarks: readonly Bookmark[],
  query: string,
  minThreshold = 0.1,
): BookmarkSearchMatch[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return bookmarks.map((bookmark) => ({
      bookmark,
      score: 1,
      matchedIn: [],
      snippet: null,
    }));
  }

  const q = trimmed.toLowerCase();
  const tokens = q.split(/\s+/).filter(Boolean);
  const trigrams = q.length >= 3 ? extractTrigrams(q) : null;

  const results: BookmarkSearchMatch[] = [];

  for (const bookmark of bookmarks) {
    const matchedIn: string[] = [];
    let bestScore = 0;

    const consider = (field: string, score: number) => {
      if (score > 0) {
        matchedIn.push(field);
        if (score > bestScore) bestScore = score;
      }
    };

    consider('title', scoreText(q, tokens, trigrams, bookmark.title) * 1.0);
    consider('url', scoreText(q, tokens, trigrams, bookmark.url) * 0.9);
    consider('description', scoreText(q, tokens, trigrams, bookmark.description ?? '') * 0.85);
    consider('tags', scoreText(q, tokens, trigrams, bookmark.tags.join(' ')) * 0.8);
    consider('notes', scoreText(q, tokens, trigrams, bookmark.notes ?? '') * 0.8);

    let contentSnippetSource = '';
    let contentSnippetField = '';

    if (bookmark.readerContent) {
      consider(
        'readerTitle',
        scoreText(q, tokens, trigrams, bookmark.readerContent.title) * 0.8,
      );
      consider(
        'readerExcerpt',
        scoreText(q, tokens, trigrams, bookmark.readerContent.excerpt) * 0.78,
      );
      const readerText = getReadableText(bookmark.readerContent);
      const readerScore = scoreContentText(q, tokens, readerText) * 0.85;
      if (readerScore > 0) {
        contentSnippetSource = readerText;
        contentSnippetField = 'readerText';
      }
      consider('readerText', readerScore);
    }

    if (bookmark.highlights?.length) {
      const highlightText = bookmark.highlights
        .map((highlight) => `${highlight.text} ${highlight.note ?? ''}`)
        .join(' ');
      consider('highlights', scoreText(q, tokens, trigrams, highlightText) * 0.82);
    }

    if (bookmark.archiveSnapshot) {
      consider(
        'archiveTitle',
        scoreText(q, tokens, trigrams, bookmark.archiveSnapshot.title) * 0.72,
      );
      const archiveText = getReadableText(bookmark.archiveSnapshot);
      const archiveScore =
        scoreContentText(q, tokens, archiveText) * 0.75;
      if (archiveScore > 0 && !contentSnippetSource) {
        contentSnippetSource = archiveText;
        contentSnippetField = 'archiveText';
      }
      consider('archiveText', archiveScore);
    }

    if (bestScore < minThreshold) continue;

    let snippet: string | null = null;
    if (contentSnippetSource) {
      snippet = extractContentSnippet(contentSnippetSource, trimmed);
    } else if (matchedIn.includes('notes') && bookmark.notes) {
      snippet = extractContentSnippet(bookmark.notes, trimmed);
    } else if (matchedIn.includes('description') && bookmark.description) {
      snippet = extractContentSnippet(bookmark.description, trimmed);
    }

    results.push({
      bookmark,
      score: bestScore,
      matchedIn,
      snippet,
    });
  }

  return results.sort((a, b) => b.score - a.score);
}

export interface ContentPassageMatch {
  index: number;
  text: string;
}

/**
 * Finds matching paragraphs for in-reader search. Local-only.
 */
export function searchPassages(
  paragraphs: readonly string[],
  query: string,
): ContentPassageMatch[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return paragraphs.map((text, index) => ({ index, text }));
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const matches: ContentPassageMatch[] = [];
  paragraphs.forEach((text, index) => {
    const lower = text.toLowerCase();
    if (lower.includes(trimmed) || tokens.every((token) => lower.includes(token))) {
      matches.push({ index, text });
    }
  });
  return matches;
}
