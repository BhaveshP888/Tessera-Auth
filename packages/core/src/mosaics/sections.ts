import type {
  MosaicBlock,
  MosaicLayout,
  MosaicPayloadV1,
  MosaicSection,
} from '@tessera/schemas';

export const normalizeMosaicLayout = (value: string | undefined | null): MosaicLayout => {
  if (value === 'grid' || value === 'compact' || value === 'list') {
    return value;
  }
  return 'list';
};

export const getMosaicHostname = (rawUrl: string): string => {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
};

/**
 * Deterministic 32-bit FNV-1a hash of a hostname for theme-safe monogram tinting.
 */
export const hashMosaicHostname = (hostname: string): number => {
  const input = hostname.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

/**
 * Returns a short display glyph for a link tile:
 * prefers the user-supplied `icon` (up to 2 grapheme units) and falls back
 * to the first character of the hostname or title.
 */
export const getMosaicMonogramGlyph = (
  hostname: string,
  title: string,
  customIcon?: string,
): string => {
  const trimmed = customIcon?.trim();
  if (trimmed) {
    // Use Intl.Segmenter when available so emoji sequences stay intact.
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      const parts: string[] = [];
      for (const seg of segmenter.segment(trimmed)) {
        parts.push(seg.segment);
        if (parts.length >= 2) break;
      }
      if (parts.length > 0) return parts.join('');
    }
    return Array.from(trimmed).slice(0, 2).join('');
  }
  const source = (hostname || title || '?').trim();
  return (source[0] || '?').toUpperCase();
};

export const formatMosaicOrdinal = (index1Based: number): string =>
  index1Based < 10 ? `0${index1Based}` : String(index1Based);

export interface ResolvedMosaicBlock {
  block: MosaicBlock;
  /** Zero-based link-only ordinal when the section is numbered; null for markdown or unnumbered. */
  ordinal: number | null;
  /** True only for the first featured link tile in a section. */
  isFeatured: boolean;
}

export interface ResolvedMosaicSection {
  id: string;
  heading?: string;
  description?: string;
  layout: MosaicLayout;
  numbered: boolean;
  items: ResolvedMosaicBlock[];
}

/**
 * Turns a flat v1 Mosaic payload (blocks + optional sections + per-block sectionId)
 * into contiguous, ready-to-render sections. Preserves exact compatibility with
 * legacy flat payloads that have no `sections` or `sectionId`.
 */
export const groupBlocksIntoSections = (
  payload: Pick<MosaicPayloadV1, 'blocks' | 'sections' | 'layout'>,
): ResolvedMosaicSection[] => {
  const defaultLayout = normalizeMosaicLayout(payload.layout);
  const declaredSections = payload.sections ?? [];
  const sectionMap = new Map<string, MosaicSection>();
  for (const s of declaredSections) {
    sectionMap.set(s.id, s);
  }

  const buckets = new Map<string, MosaicBlock[]>();
  const leadBlocks: MosaicBlock[] = [];

  for (const block of payload.blocks) {
    const sid = block.sectionId;
    if (sid && sectionMap.has(sid)) {
      const list = buckets.get(sid);
      if (list) list.push(block);
      else buckets.set(sid, [block]);
    } else {
      leadBlocks.push(block);
    }
  }

  const resolveItems = (blocks: MosaicBlock[], numbered: boolean): ResolvedMosaicBlock[] => {
    let linkCounter = 0;
    let featuredUsed = false;
    return blocks.map((block) => {
      if (block.type !== 'link') {
        return { block, ordinal: null, isFeatured: false };
      }
      linkCounter += 1;
      let isFeatured = false;
      if (block.featured && !featuredUsed) {
        isFeatured = true;
        featuredUsed = true;
      }
      return {
        block,
        ordinal: numbered ? linkCounter : null,
        isFeatured,
      };
    });
  };

  const result: ResolvedMosaicSection[] = [];

  if (leadBlocks.length > 0) {
    result.push({
      id: '__lead__',
      layout: defaultLayout,
      numbered: false,
      items: resolveItems(leadBlocks, false),
    });
  }

  for (const sec of declaredSections) {
    const items = buckets.get(sec.id);
    if (!items || items.length === 0) continue;
    const numbered = Boolean(sec.numbered);
    result.push({
      id: sec.id,
      ...(sec.heading?.trim() ? { heading: sec.heading.trim() } : {}),
      ...(sec.description?.trim() ? { description: sec.description.trim() } : {}),
      layout: sec.layout ? normalizeMosaicLayout(sec.layout) : defaultLayout,
      numbered,
      items: resolveItems(items, numbered),
    });
  }

  return result;
};

export interface EditorSectionGroup<TBlock extends { sectionId?: string }> {
  id: string;
  heading: string;
  description: string;
  layout?: MosaicLayout;
  numbered: boolean;
  items: TBlock[];
}

/**
 * Flattens editor section groups back into the v1-compatible flat wire shape.
 * When there is only a single unlabeled section with no overrides, omits
 * `sections` and `sectionId` so untouched legacy Mosaics keep their minimal shape.
 */
export const flattenEditorSections = <TBlock extends { sectionId?: string }>(
  groups: EditorSectionGroup<TBlock>[],
): { sections?: MosaicSection[]; blocks: TBlock[] } => {
  const nonEmptyGroups = groups.filter((g) => g.items.length > 0);
  if (nonEmptyGroups.length === 0) {
    return { blocks: [] };
  }

  const single = nonEmptyGroups.length === 1 ? nonEmptyGroups[0] : undefined;
  const isDefaultSingle =
    single !== undefined &&
    !single.heading.trim() &&
    !single.description.trim() &&
    !single.layout &&
    !single.numbered;

  if (isDefaultSingle && single) {
    return {
      blocks: single.items.map((item) => {
        const copy = { ...item };
        delete copy.sectionId;
        return copy;
      }),
    };
  }

  const sections: MosaicSection[] = [];
  const blocks: TBlock[] = [];
  for (const group of nonEmptyGroups) {
    const sec: MosaicSection = {
      id: group.id,
      ...(group.heading.trim() ? { heading: group.heading.trim() } : {}),
      ...(group.description.trim() ? { description: group.description.trim() } : {}),
      ...(group.layout ? { layout: group.layout } : {}),
      ...(group.numbered ? { numbered: true } : {}),
    };
    sections.push(sec);
    for (const item of group.items) {
      blocks.push({ ...item, sectionId: group.id });
    }
  }

  return { sections, blocks };
};
