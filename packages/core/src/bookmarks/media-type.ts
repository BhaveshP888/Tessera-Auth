import {
  MAX_EMBEDDED_IMAGE_DATA_URI_LENGTH,
  type Bookmark,
  type BookmarkKind,
  type NoteTextFormat,
} from '@tessera/schemas';

const SAFE_EMBEDDED_IMAGE_RE = /^data:image\/(?:webp|jpeg|jpg|png|gif);base64,[A-Za-z0-9+/=]+$/;
const SAFE_EMBEDDED_GIF_RE = /^data:image\/gif;base64,[A-Za-z0-9+/=]+$/;
const IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|webp|gif|gifv|avif|svg|bmp|ico)$/i;
const GIF_EXTENSION_RE = /\.(?:gif|gifv)$/i;
const PDF_EXTENSION_RE = /\.pdf$/i;

const MARKDOWN_SIGNAL_RE =
  /(?:^|\n)\s*(?:#{1,3}\s+\S|[-*]\s+\S|\d+\.\s+\S|>\s+\S|```)|\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^)]+\)/;

/**
 * Strictly validates an embedded raster image data URI (webp/jpeg/png/gif only).
 * Rejects SVG/HTML/arbitrary data URIs to eliminate script execution risks.
 */
export function isSafeEmbeddedImageDataUri(raw: string | undefined | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_EMBEDDED_IMAGE_DATA_URI_LENGTH) return '';
  return SAFE_EMBEDDED_IMAGE_RE.test(trimmed) ? trimmed : '';
}

function safeParseHttpUrl(rawUrl: string | undefined | null): URL | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Detects direct GIF URLs, GIF data URIs, image/gif MIME hints, and known GIF hosts
 * (Giphy, Tenor, Imgur .gifv).
 */
export function isGifUrl(
  rawUrl: string | undefined | null,
  mimeType?: string | null,
): boolean {
  if (mimeType && mimeType.trim().toLowerCase() === 'image/gif') return true;
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (SAFE_EMBEDDED_GIF_RE.test(trimmed)) return true;

  const parsed = safeParseHttpUrl(trimmed);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname.toLowerCase();

  if (GIF_EXTENSION_RE.test(path)) return true;

  const format = (parsed.searchParams.get('format') || parsed.searchParams.get('fm') || '').toLowerCase();
  if (format === 'gif') return true;

  if (
    host === 'media.giphy.com' ||
    host === 'i.giphy.com' ||
    /^media\d+\.giphy\.com$/.test(host) ||
    (host === 'giphy.com' && (path.startsWith('/gifs/') || path.startsWith('/embed/')))
  ) {
    return true;
  }

  if (
    host === 'media.tenor.com' ||
    host === 'c.tenor.com' ||
    /^media\d+\.tenor\.com$/.test(host)
  ) {
    return true;
  }

  return false;
}

/**
 * Resolves a GIF URL (direct .gif, data:image/gif, Giphy share/embed page,
 * or Imgur .gifv) into a directly playable GIF image src.
 */
export function resolveGifDirectUrl(rawUrl: string | undefined | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (SAFE_EMBEDDED_GIF_RE.test(trimmed)) {
    return isSafeEmbeddedImageDataUri(trimmed);
  }

  const parsed = safeParseHttpUrl(trimmed);
  if (!parsed) return '';
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname;

  // Giphy page URL: https://giphy.com/gifs/optional-slug-ID -> media.giphy.com/media/ID/giphy.gif
  if (host === 'giphy.com') {
    const embedMatch = /^\/embed\/([a-zA-Z0-9]+)\/?$/i.exec(path);
    if (embedMatch?.[1]) {
      return `https://media.giphy.com/media/${embedMatch[1]}/giphy.gif`;
    }
    const gifPageMatch = /^\/gifs\/([^/?#]+)\/?$/i.exec(path);
    if (gifPageMatch?.[1]) {
      const slug = gifPageMatch[1];
      const parts = slug.split('-');
      const candidateId = parts[parts.length - 1] ?? '';
      if (/^[a-zA-Z0-9]{4,}$/.test(candidateId)) {
        return `https://media.giphy.com/media/${candidateId}/giphy.gif`;
      }
    }
    return '';
  }

  // Imgur .gifv wrapper -> direct .gif
  if (host === 'i.imgur.com' && /\.gifv$/i.test(path)) {
    const direct = new URL(parsed.toString());
    direct.pathname = path.replace(/\.gifv$/i, '.gif');
    return direct.toString();
  }

  if (isGifUrl(trimmed)) return parsed.toString();
  return '';
}

/**
 * Detects direct image URLs and common image/GIF CDN URLs.
 */
export function isImageUrl(rawUrl: string | undefined | null): boolean {
  if (isGifUrl(rawUrl)) return true;
  const parsed = safeParseHttpUrl(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname.toLowerCase();

  if (IMAGE_EXTENSION_RE.test(path)) return true;

  const format = (parsed.searchParams.get('format') || parsed.searchParams.get('fm') || '').toLowerCase();
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'svg'].includes(format)) return true;

  if (
    host === 'images.unsplash.com' ||
    host === 'i.imgur.com' ||
    host === 'i.redd.it' ||
    (host === 'pbs.twimg.com' && path.startsWith('/media/'))
  ) {
    return true;
  }

  return false;
}

/**
 * Detects all common PDF link styles: direct .pdf paths, query-param PDFs,
 * arXiv, OpenReview, GitHub/GitLab blob PDFs, Dropbox raw PDFs, PMC PDFs, and
 * academic preprint servers.
 */
export function isPdfUrl(rawUrl: string | undefined | null): boolean {
  const parsed = safeParseHttpUrl(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname;
  const lowerPath = path.toLowerCase();

  if (PDF_EXTENSION_RE.test(lowerPath)) return true;

  const format = (
    parsed.searchParams.get('format') ||
    parsed.searchParams.get('type') ||
    parsed.searchParams.get('ext') ||
    ''
  ).toLowerCase();
  if (format === 'pdf') return true;

  for (const key of ['file', 'filename', 'download', 'attachment']) {
    const val = parsed.searchParams.get(key);
    if (val && PDF_EXTENSION_RE.test(val.toLowerCase())) return true;
  }

  if (host === 'arxiv.org' && (lowerPath.startsWith('/pdf/') || lowerPath.startsWith('/abs/'))) {
    return true;
  }
  if (host === 'openreview.net' && lowerPath === '/pdf' && parsed.searchParams.has('id')) {
    return true;
  }
  if (host === 'ncbi.nlm.nih.gov' && /^\/pmc\/articles\/pmc\d+\/pdf\b/i.test(path)) {
    return true;
  }
  if (host === 'aclanthology.org' && PDF_EXTENSION_RE.test(lowerPath)) return true;
  if (host === 'proceedings.mlr.press' && PDF_EXTENSION_RE.test(lowerPath)) return true;

  return false;
}

export interface ResolvedPdfTarget {
  openUrl: string;
  embedUrl: string;
  downloadUrl: string;
  label: string;
}

/**
 * Resolves any supported PDF URL (direct, arXiv, Google Drive, Dropbox, GitHub,
 * GitLab, OpenReview, etc.) into safe URLs for opening, inline embedding, and download.
 */
export function resolvePdfViewerTarget(rawUrl: string): ResolvedPdfTarget {
  const parsed = safeParseHttpUrl(rawUrl);
  if (!parsed) {
    return { openUrl: '', embedUrl: '', downloadUrl: '', label: 'PDF' };
  }
  const original = parsed.toString();
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname;

  // arXiv abstract or PDF URLs -> normalized PDF endpoint
  if (host === 'arxiv.org') {
    const absMatch = /^\/abs\/([^?#]+)/i.exec(path);
    const pdfMatch = /^\/pdf\/([^?#]+?)(?:\.pdf)?$/i.exec(path);
    const id = absMatch?.[1] ?? pdfMatch?.[1];
    if (id) {
      const pdfUrl = `https://arxiv.org/pdf/${id}.pdf`;
      return { openUrl: pdfUrl, embedUrl: pdfUrl, downloadUrl: pdfUrl, label: 'arXiv PDF' };
    }
  }

  // Google Drive file share links -> /preview for iframe embedding
  if (host === 'drive.google.com') {
    const fileMatch = /\/file\/d\/([a-zA-Z0-9_-]+)/.exec(path);
    const id = fileMatch?.[1] ?? parsed.searchParams.get('id');
    if (id && /^[a-zA-Z0-9_-]+$/.test(id)) {
      return {
        openUrl: original,
        embedUrl: `https://drive.google.com/file/d/${id}/preview`,
        downloadUrl: `https://drive.google.com/uc?export=download&id=${id}`,
        label: 'Google Drive PDF',
      };
    }
  }

  // Dropbox share links -> raw=1 for direct inline PDF rendering
  if (host === 'dropbox.com' && (path.startsWith('/s/') || path.startsWith('/scl/fi/'))) {
    const direct = new URL(original);
    direct.searchParams.delete('dl');
    direct.searchParams.set('raw', '1');
    const dl = new URL(original);
    dl.searchParams.delete('raw');
    dl.searchParams.set('dl', '1');
    return {
      openUrl: original,
      embedUrl: direct.toString(),
      downloadUrl: dl.toString(),
      label: 'Dropbox PDF',
    };
  }

  // GitHub blob PDF -> raw.githubusercontent.com for direct rendering
  if (host === 'github.com') {
    const ghMatch = /^\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+\.pdf)$/i.exec(path);
    if (ghMatch?.[1] && ghMatch[2] && ghMatch[3] && ghMatch[4]) {
      const rawUrl = `https://raw.githubusercontent.com/${ghMatch[1]}/${ghMatch[2]}/${ghMatch[3]}/${ghMatch[4]}`;
      return { openUrl: original, embedUrl: rawUrl, downloadUrl: rawUrl, label: 'GitHub PDF' };
    }
  }

  // GitLab blob PDF -> /raw/
  if (host === 'gitlab.com' && /\/-\/blob\/.+\.pdf$/i.test(path)) {
    const rawUrl = original.replace('/-/blob/', '/-/raw/');
    return { openUrl: original, embedUrl: rawUrl, downloadUrl: rawUrl, label: 'GitLab PDF' };
  }

  if (host === 'openreview.net' && path.toLowerCase() === '/pdf') {
    return { openUrl: original, embedUrl: original, downloadUrl: original, label: 'OpenReview PDF' };
  }

  return { openUrl: original, embedUrl: original, downloadUrl: original, label: 'PDF' };
}

/**
 * Infers a bookmark's effective kind cleanly even for legacy records lacking `kind`.
 */
export function getEffectiveBookmarkKind(
  bookmark: Pick<Bookmark, 'kind' | 'url' | 'embeddedImage' | 'noteBody' | 'mimeType'>,
): BookmarkKind {
  if (bookmark.kind) return bookmark.kind;
  if (isSafeEmbeddedImageDataUri(bookmark.embeddedImage)) return 'image';
  if (bookmark.mimeType?.toLowerCase().startsWith('image/')) return 'image';
  if (bookmark.mimeType?.toLowerCase() === 'application/pdf') return 'pdf';
  if (bookmark.noteBody && !bookmark.url) return 'note';
  if (isPdfUrl(bookmark.url)) return 'pdf';
  if (isImageUrl(bookmark.url)) return 'image';
  return 'link';
}

/**
 * Checks whether a single-line input looks like an HTTP(S) URL or bare domain.
 */
export function looksLikeUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return safeParseHttpUrl(trimmed) !== null;
  }
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s]*)?$/i.test(trimmed)) {
    return safeParseHttpUrl(`https://${trimmed}`) !== null;
  }
  return false;
}

/**
 * Detects whether raw quick-add text is a link, image URL, PDF URL, or plain/Markdown note.
 */
export function detectQuickAddKind(raw: string): {
  kind: BookmarkKind;
  normalizedUrl?: string;
  textFormat?: NoteTextFormat;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: 'link' };

  if (looksLikeUrl(trimmed)) {
    const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    if (isPdfUrl(normalizedUrl)) {
      return { kind: 'pdf', normalizedUrl };
    }
    if (isImageUrl(normalizedUrl)) {
      return { kind: 'image', normalizedUrl };
    }
    return { kind: 'link', normalizedUrl };
  }

  return {
    kind: 'note',
    textFormat: MARKDOWN_SIGNAL_RE.test(trimmed) ? 'markdown' : 'plain',
  };
}

/**
 * Derives a clean readable title from a filename-style URL path or note text.
 */
export function deriveFilenameOrNoteTitle(params: {
  kind: BookmarkKind;
  url?: string;
  noteBody?: string;
  fallback?: string;
}): string {
  if (params.kind === 'note') {
    const firstLine = (params.noteBody || '')
      .split(/\r?\n/)
      .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/^[-*]\s+/, '').trim())
      .find(Boolean);
    if (firstLine) {
      return firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
    }
    return params.fallback || 'Untitled Note';
  }

  if (params.url) {
    const parsed = safeParseHttpUrl(params.url);
    if (parsed) {
      const segs = parsed.pathname.split('/').filter(Boolean);
      const last = segs[segs.length - 1];
      if (last) {
        try {
          const decoded = decodeURIComponent(last).replace(/\.(?:pdf|png|jpe?g|webp|gifv?|avif|svg)$/i, '');
          const cleaned = decoded.replace(/[-_]+/g, ' ').trim();
          if (cleaned) return cleaned.slice(0, 120);
        } catch {
          return last.slice(0, 120);
        }
      }
      return parsed.hostname.replace(/^www\./, '');
    }
  }

  if (params.kind === 'image') return params.fallback || 'Saved Image';
  if (params.kind === 'pdf') return params.fallback || 'Saved PDF';
  return params.fallback || 'Untitled';
}
