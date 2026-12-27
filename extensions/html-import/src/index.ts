import { defineExtension } from '@tessera/sdk';
import type { Bookmark, Collection, CreateBookmarkInput } from '@tessera/schemas';

export interface ParsedHtmlBookmark extends CreateBookmarkInput {
  collectionName?: string;
  collectionPath?: string[];
  createdAt?: string;
  /** Source format marker for import previews. */
  source?: string;
}

export type BookmarkImportFormat =
  | 'netscape'
  | 'chrome'
  | 'pocket-html'
  | 'pocket-csv'
  | 'raindrop-csv';

export interface BookmarkImportResult {
  format: BookmarkImportFormat;
  bookmarks: ParsedHtmlBookmark[];
  /** All nested folder paths encountered (including empty folders/subcollections). */
  folderPaths?: string[][];
}

export const manifest = defineExtension({
  id: 'html-import',
  name: 'Browser HTML Bookmarks',
  version: '2.0.0',
  description:
    'Import and export bookmarks, nested folders, and tags using Netscape HTML (Chrome, Firefox, Safari, Edge, Arc), Raindrop.io CSV, or Pocket HTML/CSV, and export faithful nested HTML.',
  author: 'tessera.community',
  permissions: ['bookmarks.read', 'bookmarks.write', 'tags.write'],
  ui: {
    commands: [
      'import-html-file',
      'export-html-file',
      'import-raindrop-csv',
      'import-pocket',
    ],
  },
});

const decodeHtmlEntities = (value: string): string => {
  if (!value) return '';
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(value, 'text/html');
      return doc.documentElement.textContent ?? value;
    } catch {
      // fall through to regex decoder
    }
  }
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
};

const parseImportDate = (raw?: string | null): string | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const ts = parseInt(trimmed, 10);
    // Handle second vs millisecond timestamps
    try {
      return new Date(ts > 1e11 ? ts : ts * 1000).toISOString();
    } catch {
      return undefined;
    }
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
};

const normalizeTags = (raw: string | null | undefined): string[] => {
  if (!raw) return [];
  return raw
    .split(/[,;]/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
};

const splitFolderPath = (raw: string | null | undefined): string[] => {
  if (!raw) return [];
  return raw
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean);
};

const makeParsedBookmark = (params: {
  url: string;
  title?: string | null;
  description?: string | null;
  notes?: string | null;
  tags?: string[];
  folderPath?: string[];
  faviconUrl?: string | null;
  previewImageUrl?: string | null;
  createdAt?: string;
  source?: string;
  isFavorite?: boolean;
  isArchived?: boolean;
}): ParsedHtmlBookmark => {
  const folderPath = (params.folderPath || []).filter(Boolean);
  const item: ParsedHtmlBookmark = {
    url: params.url,
    title: (params.title || '').trim() || params.url,
    description: (params.description || '').trim(),
    notes: (params.notes || '').trim(),
    tags: params.tags || [],
    faviconUrl: params.faviconUrl || '',
    isFavorite: params.isFavorite || false,
    isPinned: false,
    isArchived: params.isArchived || false,
  };

  if (params.previewImageUrl && /^https?:\/\//i.test(params.previewImageUrl)) {
    item.previewImageUrl = params.previewImageUrl;
  }
  if (folderPath.length > 0) {
    item.collectionName = folderPath[folderPath.length - 1];
    item.collectionPath = folderPath;
  }
  if (params.createdAt) {
    item.createdAt = params.createdAt;
  }
  if (params.source) {
    item.source = params.source;
  }

  return item;
};

/**
 * Parses a standard Netscape Bookmarks HTML export and returns both parsed
 * bookmarks and all encountered folder paths (including empty subcollections).
 */
export const parseNetscapeBookmarksHtmlWithFolders = (
  htmlContent: string,
): { bookmarks: ParsedHtmlBookmark[]; folderPaths: string[][] } => {
  if (!htmlContent || typeof htmlContent !== 'string') {
    throw new Error('Invalid HTML content: Expected non-empty string.');
  }

  const results: ParsedHtmlBookmark[] = [];
  const folderPaths: string[][] = [];
  const seenFolderKeys = new Set<string>();
  const recordFolderPath = (path: string[]): void => {
    const clean = path.map((p) => p.trim()).filter(Boolean);
    if (clean.length === 0) return;
    const key = clean.join('\u0000').toLowerCase();
    if (seenFolderKeys.has(key)) return;
    seenFolderKeys.add(key);
    folderPaths.push(clean);
  };

  const parseAnchorAttributes = (
    href: string,
    title: string,
    attrs: string,
    description: string,
    folderPath: string[],
  ) => {
    if (!href) return;
    if (!/^https?:\/\//i.test(href)) return;
    const tagsMatch = /\bTAGS=["']([^"']*)["']/i.exec(attrs);
    const iconMatch = /\b(?:ICON|ICON_URI)=["']([^"']*)["']/i.exec(attrs);
    const addDateMatch = /\b(?:ADD_DATE|LAST_MODIFIED)=["']([^"']*)["']/i.exec(attrs);
    const rawIcon = iconMatch?.[1] ? decodeHtmlEntities(iconMatch[1]).trim() : '';
    const safeIcon = /^https?:\/\//i.test(rawIcon) ? rawIcon : '';
    results.push(
      makeParsedBookmark({
        url: href,
        title: title || href,
        description,
        tags: normalizeTags(tagsMatch?.[1]),
        folderPath,
        faviconUrl: safeIcon,
        createdAt: parseImportDate(addDateMatch?.[1]),
        source: 'netscape',
      }),
    );
  };

  // Browser DOMParser environment
  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlContent, 'text/html');

      const getAnchorDescription = (anchor: Element): string => {
        const parentDt = anchor.closest('dt');
        const candidates = [
          parentDt?.querySelector(':scope > dd'),
          parentDt?.nextElementSibling?.tagName?.toUpperCase() === 'DD'
            ? parentDt.nextElementSibling
            : null,
          anchor.nextElementSibling?.tagName?.toUpperCase() === 'DD'
            ? anchor.nextElementSibling
            : null,
        ];
        for (const candidate of candidates) {
          if (candidate) {
            const text = candidate.textContent?.trim();
            if (text) return text;
          }
        }
        return '';
      };

      const findDirectAnchor = (dt: Element): Element | null => {
        for (const child of Array.from(dt.children)) {
          const tag = child.tagName.toUpperCase();
          if (tag === 'A') return child;
          if (tag === 'DL') break;
        }
        return null;
      };

      let sawStructure = false;

      const walk = (container: Element, path: string[]) => {
        let pendingFolder: string | null = null;
        for (const child of Array.from(container.children)) {
          const tag = child.tagName.toUpperCase();
          if (tag === 'DT') {
            const h3 = child.querySelector(':scope > h3') || (child.firstElementChild?.tagName?.toUpperCase() === 'H3' ? child.firstElementChild : null);
            const nestedDls = Array.from(child.children).filter(
              (c) => c.tagName.toUpperCase() === 'DL',
            );
            if (h3) {
              const folderName = h3.textContent?.trim() || null;
              const nextPath = folderName ? [...path, folderName] : path;
              recordFolderPath(nextPath);
              for (const dl of nestedDls) {
                sawStructure = true;
                walk(dl, nextPath);
              }
            } else {
              const anchor = findDirectAnchor(child);
              if (anchor) {
                sawStructure = true;
                const href = (anchor.getAttribute('href') || '').trim();
                const title = anchor.textContent?.trim() || href;
                const attrs = anchor.outerHTML.slice(0, anchor.outerHTML.indexOf('>') + 1);
                parseAnchorAttributes(
                  href,
                  title,
                  attrs,
                  getAnchorDescription(anchor),
                  path,
                );
              }
              for (const dl of nestedDls) {
                walk(dl, path);
              }
            }
          } else if (tag === 'H3') {
            const folderName = child.textContent?.trim();
            pendingFolder = folderName || null;
            if (pendingFolder) {
              recordFolderPath([...path, pendingFolder]);
            }
          } else if (tag === 'DL') {
            const nextPath = pendingFolder ? [...path, pendingFolder] : path;
            recordFolderPath(nextPath);
            pendingFolder = null;
            walk(child, nextPath);
          } else if (tag === 'A') {
            sawStructure = true;
            const href = (child.getAttribute('href') || '').trim();
            const title = child.textContent?.trim() || href;
            const attrs = child.outerHTML.slice(0, child.outerHTML.indexOf('>') + 1);
            parseAnchorAttributes(href, title, attrs, getAnchorDescription(child), path);
          } else if (tag === 'DD') {
            continue;
          } else if (child.children.length > 0) {
            walk(child, path);
          }
        }
      };

      const root = doc.body || doc.documentElement;
      if (root) {
        walk(root, []);
      }
      if (sawStructure && (results.length > 0 || folderPaths.length > 0)) {
        return { bookmarks: results, folderPaths };
      }
      // Browser DOM produces anchors even in malformed exports without <DL>;
      // if we found folderless anchors but no DL structure, still return them.
      if (results.length > 0 || folderPaths.length > 0) {
        return { bookmarks: results, folderPaths };
      }
    } catch {
      // Fallback to regex parsing if DOMParser fails
    }
  }

  // Regex-based universal parser (works in Node, Bun, and browser)
  const lines = htmlContent.split(/\r?\n/);
  const folderStack: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    // Handle one or multiple folder closes on this line
    const closeMatches = line.match(/<\/DL>/gi);
    if (closeMatches) {
      for (let c = 0; c < closeMatches.length; c++) {
        folderStack.pop();
      }
    }

    // Check for folder header <H3 ...>Folder Name</H3>
    const folderMatch = /<H3[^>]*>([\s\S]*?)<\/H3>/i.exec(line);
    if (folderMatch && folderMatch[1] !== undefined) {
      const folderName = decodeHtmlEntities(folderMatch[1]).trim();
      folderStack.push(folderName);
      recordFolderPath(folderStack);
      continue;
    }

    // Check for anchor link <A HREF="..." ...>Title</A> (may share a line with <DT>)
    const linkRegex = /<A\s+([^>]*?)>([\s\S]*?)<\/A>/gi;
    let linkMatch: RegExpExecArray | null;
    while ((linkMatch = linkRegex.exec(line)) !== null) {
      const fullAttrs = linkMatch[1] || '';
      const hrefMatch = /HREF=["']([^"']+)["']/i.exec(fullAttrs);
      if (!hrefMatch || !hrefMatch[1]) continue;
      const href = decodeHtmlEntities(hrefMatch[1].trim());
      if (!/^https?:\/\//i.test(href)) continue;
      const title = decodeHtmlEntities((linkMatch[2] || '').replace(/<[^>]+>/g, '')).trim() || href;

      const tagsMatch = /\bTAGS=["']([^"']*)["']/i.exec(fullAttrs);
      const iconMatch = /\b(?:ICON|ICON_URI)=["']([^"']*)["']/i.exec(fullAttrs);
      const addDateMatch = /\b(?:ADD_DATE|LAST_MODIFIED)=["']([^"']*)["']/i.exec(fullAttrs);

      let description = '';
      if (i + 1 < lines.length && /<DD>(.*)/i.test(lines[i + 1]!)) {
        description = decodeHtmlEntities(lines[i + 1]!.replace(/<\/?DD>/gi, '')).trim();
      }

      parseAnchorAttributes(
        href,
        title,
        fullAttrs,
        description,
        [...folderStack],
      );
    }
  }

  return { bookmarks: results, folderPaths };
};

/**
 * Parses a standard Netscape Bookmarks HTML export (Chrome, Firefox, Safari,
 * Edge, Arc) into Tessera bookmark inputs preserving the full nested folder path.
 */
export const parseNetscapeBookmarksHtml = (htmlContent: string): ParsedHtmlBookmark[] => {
  return parseNetscapeBookmarksHtmlWithFolders(htmlContent).bookmarks;
};

const parseCsvRows = (csvContent: string): string[][] => {
  const input = csvContent.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (inQuotes) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) {
        rows.push(row);
      }
      row = [];
    } else {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) {
      rows.push(row);
    }
  }

  return rows;
};

const buildHeaderIndex = (header: string[]): Map<string, number> => {
  const map = new Map<string, number>();
  header.forEach((cell, index) => {
    const key = cell.trim().toLowerCase().replace(/\s+/g, '_');
    if (key && !map.has(key)) map.set(key, index);
  });
  return map;
};

const readCell = (
  row: string[],
  index: Map<string, number>,
  ...names: string[]
): string => {
  for (const name of names) {
    const idx = index.get(name);
    if (idx !== undefined) {
      return (row[idx] || '').trim();
    }
  }
  return '';
};

/**
 * Parses a Raindrop.io CSV export. Handles quoted fields, multiline notes,
 * comma-separated tags, cover previews, and `Parent / Child` folder paths.
 */
export const parseRaindropCsv = (csvContent: string): ParsedHtmlBookmark[] => {
  if (!csvContent || typeof csvContent !== 'string') {
    throw new Error('Invalid CSV content: Expected non-empty string.');
  }
  const rows = parseCsvRows(csvContent);
  if (rows.length < 2) return [];

  const header = rows[0]!;
  const index = buildHeaderIndex(header);
  const results: ParsedHtmlBookmark[] = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!;
    const url = readCell(row, index, 'url', 'link');
    if (!/^https?:\/\//i.test(url)) continue;

    const folderRaw = readCell(row, index, 'folder', 'collection', 'collection_path');
    const folderPath = splitFolderPath(folderRaw);
    const tags = normalizeTags(readCell(row, index, 'tags', 'tag'));
    const favoriteRaw = readCell(row, index, 'favorite', 'is_favorite').toLowerCase();
    const note = readCell(row, index, 'note', 'notes');
    const excerpt = readCell(row, index, 'excerpt', 'description', 'summary');
    const cover = readCell(row, index, 'cover', 'preview', 'preview_image');
    const created = readCell(row, index, 'created', 'created_at', 'date', 'add_date', 'time_added');

    results.push(
      makeParsedBookmark({
        url,
        title: readCell(row, index, 'title', 'name'),
        description: excerpt,
        notes: note,
        tags,
        folderPath,
        previewImageUrl: cover,
        createdAt: parseImportDate(created),
        isFavorite: favoriteRaw === 'true' || favoriteRaw === '1' || favoriteRaw === 'yes',
        source: 'raindrop',
      }),
    );
  }

  return results;
};

/**
 * Parses a Pocket HTML export (`<li><a href="..." time_added="..." tags="...">`).
 */
export const parsePocketHtml = (htmlContent: string): ParsedHtmlBookmark[] => {
  if (!htmlContent || typeof htmlContent !== 'string') {
    throw new Error('Invalid HTML content: Expected non-empty string.');
  }

  const results: ParsedHtmlBookmark[] = [];

  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlContent, 'text/html');
      const anchors = Array.from(doc.querySelectorAll('a[href]'));
      for (const anchor of anchors) {
        const href = (anchor.getAttribute('href') || '').trim();
        if (!/^https?:\/\//i.test(href)) continue;
        const title = anchor.textContent?.trim() || href;
        const tags = normalizeTags(anchor.getAttribute('tags') || anchor.getAttribute('tag'));
        const timeAdded =
          anchor.getAttribute('time_added') ||
          anchor.getAttribute('add_date') ||
          anchor.getAttribute('time');
        results.push(
          makeParsedBookmark({
            url: href,
            title,
            tags,
            createdAt: parseImportDate(timeAdded),
            source: 'pocket',
          }),
        );
      }
      if (results.length > 0) return results;
    } catch {
      // Fall back to regex parser below
    }
  }

  const anchorRegex = /<a\s+([^>]*?)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(htmlContent)) !== null) {
    const attrs = match[1] || '';
    const hrefMatch = /href=["']([^"']+)["']/i.exec(attrs);
    if (!hrefMatch?.[1]) continue;
    const href = decodeHtmlEntities(hrefMatch[1].trim());
    if (!/^https?:\/\//i.test(href)) continue;
    const title =
      decodeHtmlEntities((match[2] || '').replace(/<[^>]+>/g, '')).trim() || href;
    const tagsMatch = /\btags?=["']([^"']*)["']/i.exec(attrs);
    const timeMatch = /\b(?:time_added|add_date|time)=["']([^"']*)["']/i.exec(attrs);
    results.push(
      makeParsedBookmark({
        url: href,
        title,
        tags: normalizeTags(tagsMatch?.[1]),
        createdAt: parseImportDate(timeMatch?.[1]),
        source: 'pocket',
      }),
    );
  }

  return results;
};

/**
 * Parses a Pocket CSV export (title,url,time_added,tags,status).
 */
export const parsePocketCsv = (csvContent: string): ParsedHtmlBookmark[] => {
  if (!csvContent || typeof csvContent !== 'string') {
    throw new Error('Invalid CSV content: Expected non-empty string.');
  }
  const rows = parseCsvRows(csvContent);
  if (rows.length < 2) return [];

  const index = buildHeaderIndex(rows[0]!);
  const results: ParsedHtmlBookmark[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!;
    const url = readCell(row, index, 'url', 'link');
    if (!/^https?:\/\//i.test(url)) continue;
    const tags = normalizeTags(readCell(row, index, 'tags', 'tag'));
    const status = readCell(row, index, 'status').toLowerCase();
    const created = readCell(row, index, 'time_added', 'created', 'created_at');
    results.push(
      makeParsedBookmark({
        url,
        title: readCell(row, index, 'title', 'name'),
        tags,
        createdAt: parseImportDate(created),
        isArchived: status === 'archive' || status === 'archived',
        source: 'pocket',
      }),
    );
  }
  return results;
};

/** Alias kept for callers that explicitly request the Chrome HTML importer. */
export const parseChromeBookmarksHtml = (htmlContent: string): ParsedHtmlBookmark[] =>
  parseNetscapeBookmarksHtml(htmlContent).map((item) => ({
    ...item,
    source: 'chrome',
  }));

export const detectBookmarkFormat = (
  content: string,
  fileName?: string,
): BookmarkImportFormat => {
  const lowerName = (fileName || '').toLowerCase();
  const trimmed = content.trimStart();

  if (lowerName.endsWith('.csv') || (!trimmed.startsWith('<') && trimmed.includes(','))) {
    const firstLine = trimmed.split(/\r?\n/, 1)[0]?.toLowerCase() || '';
    if (
      lowerName.includes('raindrop') ||
      (firstLine.includes('folder') && (firstLine.includes('excerpt') || firstLine.includes('note')))
    ) {
      return 'raindrop-csv';
    }
    if (lowerName.includes('pocket') || firstLine.includes('time_added')) {
      return 'pocket-csv';
    }
    if (firstLine.includes('folder')) return 'raindrop-csv';
    if (firstLine.includes('url')) return 'raindrop-csv';
    return 'raindrop-csv';
  }

  if (
    lowerName.includes('pocket') ||
    /pocket export/i.test(content.slice(0, 2048)) ||
    /<h1>\s*unread\s*<\/h1>/i.test(content.slice(0, 4096))
  ) {
    return 'pocket-html';
  }

  if (lowerName.includes('chrome')) return 'chrome';

  return 'netscape';
};

/**
 * Auto-detects and parses a bookmark export from Chrome/Firefox/Safari/Edge/Arc
 * HTML, Raindrop.io CSV, or Pocket HTML/CSV.
 */
export const parseBookmarkFile = (
  content: string,
  options: { format?: BookmarkImportFormat | 'auto'; fileName?: string } = {},
): BookmarkImportResult => {
  const requested = options.format && options.format !== 'auto'
    ? options.format
    : detectBookmarkFormat(content, options.fileName);

  let bookmarks: ParsedHtmlBookmark[];
  let folderPaths: string[][] | undefined;
  switch (requested) {
    case 'raindrop-csv':
      bookmarks = parseRaindropCsv(content);
      break;
    case 'pocket-csv':
      bookmarks = parsePocketCsv(content);
      break;
    case 'pocket-html':
      bookmarks = parsePocketHtml(content);
      break;
    case 'chrome': {
      const parsed = parseNetscapeBookmarksHtmlWithFolders(content);
      bookmarks = parsed.bookmarks.map((item) => ({ ...item, source: 'chrome' }));
      folderPaths = parsed.folderPaths;
      break;
    }
    case 'netscape':
    default: {
      const parsed = parseNetscapeBookmarksHtmlWithFolders(content);
      bookmarks = parsed.bookmarks;
      folderPaths = parsed.folderPaths;
      break;
    }
  }

  return folderPaths && folderPaths.length > 0
    ? { format: requested, bookmarks, folderPaths }
    : { format: requested, bookmarks };
};

/**
 * Exports a library of bookmarks and collections to a standard Netscape
 * Bookmarks HTML file preserving the nested folder hierarchy.
 */
export const exportToNetscapeHtml = (
  bookmarks: Bookmark[],
  collections: Collection[] = [],
): string => {
  const escapeHtml = (str: string): string => {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  };

  const collectionIds = new Set(collections.map((c) => c.id));
  const sortedCollections = [...collections].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name),
  );
  const childrenByParent = new Map<string | null, Collection[]>();
  for (const col of sortedCollections) {
    const parentId = col.parentId && collectionIds.has(col.parentId) ? col.parentId : null;
    const list = childrenByParent.get(parentId) || [];
    list.push(col);
    childrenByParent.set(parentId, list);
  }

  const bookmarksByCollection = new Map<string, Bookmark[]>();
  const unclassified: Bookmark[] = [];
  for (const b of bookmarks) {
    if (b.deletedAt || b.isVault) continue;
    if (!/^https?:\/\//i.test((b.url || '').trim())) continue;
    if (b.collectionId && collectionIds.has(b.collectionId)) {
      const list = bookmarksByCollection.get(b.collectionId) || [];
      list.push(b);
      bookmarksByCollection.set(b.collectionId, list);
    } else {
      unclassified.push(b);
    }
  }

  const renderBookmarkLine = (b: Bookmark, indent: string): string => {
    const addDate = Math.floor(new Date(b.createdAt || Date.now()).getTime() / 1000);
    const tagsAttr = b.tags && b.tags.length > 0 ? ` TAGS="${escapeHtml(b.tags.join(','))}"` : '';
    const safeIcon = b.faviconUrl && /^https?:\/\//i.test(b.faviconUrl.trim()) ? b.faviconUrl.trim() : '';
    const iconAttr = safeIcon ? ` ICON="${escapeHtml(safeIcon)}"` : '';
    const desc = b.description ? `\n${indent}    <DD>${escapeHtml(b.description)}` : '';
    return `${indent}<DT><A HREF="${escapeHtml(b.url)}" ADD_DATE="${addDate}"${iconAttr}${tagsAttr}>${escapeHtml(b.title || b.url)}</A>${desc}`;
  };

  let html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Tessera Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
`;

  const visited = new Set<string>();

  const renderFolder = (col: Collection, depth: number): void => {
    if (visited.has(col.id)) return;
    visited.add(col.id);
    const indent = '    '.repeat(depth + 1);
    const addTs = Math.floor(new Date(col.createdAt || Date.now()).getTime() / 1000);
    const modTs = Math.floor(new Date(col.updatedAt || col.createdAt || Date.now()).getTime() / 1000);
    html += `${indent}<DT><H3 ADD_DATE="${addTs}" LAST_MODIFIED="${modTs}">${escapeHtml(col.name)}</H3>\n`;
    html += `${indent}<DL><p>\n`;

    const childFolders = childrenByParent.get(col.id) || [];
    for (const child of childFolders) {
      renderFolder(child, depth + 1);
    }

    for (const b of bookmarksByCollection.get(col.id) || []) {
      html += `${renderBookmarkLine(b, `${indent}    `)}\n`;
    }

    html += `${indent}</DL><p>\n`;
  };

  for (const rootCol of childrenByParent.get(null) || []) {
    renderFolder(rootCol, 0);
  }

  // Collections caught in a parent cycle: still export them so nothing is lost.
  for (const col of sortedCollections) {
    if (!visited.has(col.id)) {
      renderFolder(col, 0);
    }
  }

  for (const b of unclassified) {
    html += `${renderBookmarkLine(b, '    ')}\n`;
  }

  html += `</DL><p>\n`;
  return html;
};
