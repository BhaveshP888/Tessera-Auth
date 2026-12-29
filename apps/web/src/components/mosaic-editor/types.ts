import {
  flattenEditorSections,
  groupBlocksIntoSections,
  normalizeMosaicLayout,
  type EditorSectionGroup,
} from '@tessera/core';
import {
  isSafeMosaicUrl,
  type MosaicBlock,
  type MosaicLayout,
  type MosaicPayloadV1,
} from '@tessera/schemas';

export interface MosaicDraftBlock {
  id: string;
  type: 'link' | 'markdown';
  url: string;
  title: string;
  note: string;
  body: string;
  badge: string;
  icon: string;
  featured: boolean;
  sectionId?: string;
  originalNote?: string;
}

export type MosaicDraftSection = EditorSectionGroup<MosaicDraftBlock>;

export const makeMosaicElementId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 12)
    : Math.random().toString(36).slice(2, 14);

export const makeEmptyLinkBlock = (sectionId?: string): MosaicDraftBlock => ({
  id: makeMosaicElementId(),
  type: 'link',
  url: '',
  title: '',
  note: '',
  body: '',
  badge: '',
  icon: '',
  featured: false,
  sectionId,
});

export const makeEmptyMarkdownBlock = (sectionId?: string): MosaicDraftBlock => ({
  id: makeMosaicElementId(),
  type: 'markdown',
  url: '',
  title: '',
  note: '',
  body: '',
  badge: '',
  icon: '',
  featured: false,
  sectionId,
});

export const makeEmptySection = (
  heading = '',
  overrides?: { layout?: MosaicLayout; numbered?: boolean; items?: MosaicDraftBlock[] },
): MosaicDraftSection => {
  const id = `sec-${makeMosaicElementId()}`;
  return {
    id,
    heading,
    description: '',
    layout: overrides?.layout,
    numbered: Boolean(overrides?.numbered),
    items: (overrides?.items ?? []).map((item) => ({ ...item, sectionId: id })),
  };
};

export const payloadToDraftSections = (payload: MosaicPayloadV1): MosaicDraftSection[] => {
  const grouped = groupBlocksIntoSections({
    blocks: payload.blocks,
    sections: payload.sections,
    layout: payload.layout,
  });
  if (grouped.length === 0) {
    return [makeEmptySection('', { items: [makeEmptyLinkBlock()] })];
  }

  return grouped.map((sec) => {
    const id = sec.id === '__lead__' ? `sec-${makeMosaicElementId()}` : sec.id;
    const rawSec = (payload.sections ?? []).find((s) => s.id === sec.id);
    return {
      id,
      heading: rawSec?.heading ?? '',
      description: rawSec?.description ?? '',
      layout: rawSec?.layout ? normalizeMosaicLayout(rawSec.layout) : undefined,
      numbered: Boolean(rawSec?.numbered),
      items: sec.items.map(({ block }) =>
        block.type === 'link'
          ? {
              id: block.id,
              type: 'link',
              url: block.url,
              title: block.title,
              note: block.note ?? '',
              body: '',
              badge: block.badge ?? '',
              icon: block.icon ?? '',
              featured: Boolean(block.featured),
              sectionId: id,
            }
          : {
              id: block.id,
              type: 'markdown',
              url: '',
              title: '',
              note: '',
              body: block.body,
              badge: '',
              icon: '',
              featured: false,
              sectionId: id,
            },
      ),
    };
  });
};

export interface BuildPayloadInput {
  title: string;
  kicker: string;
  intro: string;
  footerNote: string;
  defaultLayout: MosaicLayout;
  theme: string;
  accent: string;
  authorDisplayName?: string;
  createdAt: string;
  sections: MosaicDraftSection[];
}

export type BuildPayloadResult =
  | { success: true; payload: MosaicPayloadV1 }
  | { success: false; error: string };

export const buildPayloadFromDraft = (input: BuildPayloadInput): BuildPayloadResult => {
  const trimmedTitle = input.title.trim();
  if (!trimmedTitle) {
    return { success: false, error: 'Give your Mosaic a title.' };
  }

  const cleanedGroups: EditorSectionGroup<MosaicBlock>[] = [];
  for (const section of input.sections) {
    const items: MosaicBlock[] = [];
    for (const block of section.items) {
      if (block.type === 'link') {
        const url = block.url.trim();
        const blockTitle = block.title.trim();
        if (!url && !blockTitle) continue;
        if (!isSafeMosaicUrl(url)) {
          return {
            success: false,
            error: `Invalid link URL: "${url || '(empty)'}". Use http:// or https://.`,
          };
        }
        items.push({
          id: block.id,
          type: 'link',
          url,
          title: blockTitle || url,
          ...(block.note.trim() ? { note: block.note.trim() } : {}),
          ...(block.badge.trim() ? { badge: block.badge.trim().slice(0, 24) } : {}),
          ...(block.icon.trim() ? { icon: block.icon.trim().slice(0, 16) } : {}),
          ...(block.featured ? { featured: true } : {}),
          sectionId: section.id,
        });
      } else {
        const body = block.body.trim();
        if (!body) continue;
        items.push({
          id: block.id,
          type: 'markdown',
          body,
          sectionId: section.id,
        });
      }
    }
    if (items.length > 0) {
      cleanedGroups.push({
        id: section.id,
        heading: section.heading,
        description: section.description,
        layout: section.layout,
        numbered: section.numbered,
        items,
      });
    }
  }

  const flattened = flattenEditorSections(cleanedGroups);
  if (flattened.blocks.length === 0) {
    return { success: false, error: 'Add at least one link or Markdown tile.' };
  }

  const useLook = input.theme !== 'tessera' || input.accent !== 'violet';
  const payload: MosaicPayloadV1 = {
    version: 1,
    title: trimmedTitle,
    ...(input.kicker.trim() ? { kicker: input.kicker.trim().slice(0, 64) } : {}),
    ...(input.intro.trim() ? { intro: input.intro.trim().slice(0, 4000) } : {}),
    ...(input.footerNote.trim()
      ? { footerNote: input.footerNote.trim().slice(0, 320) }
      : {}),
    ...(input.defaultLayout !== 'list' ? { layout: input.defaultLayout } : {}),
    ...(useLook ? { look: { theme: input.theme, accent: input.accent } } : {}),
    ...(flattened.sections ? { sections: flattened.sections } : {}),
    ...(input.authorDisplayName?.trim()
      ? { authorDisplayName: input.authorDisplayName.trim().slice(0, 64) }
      : {}),
    createdAt: input.createdAt,
    blocks: flattened.blocks,
  };

  return { success: true, payload };
};

/** Builds a safe preview payload even while drafts contain empty rows. */
export const buildPreviewPayload = (input: BuildPayloadInput): MosaicPayloadV1 => {
  const cleanedGroups: EditorSectionGroup<MosaicBlock>[] = [];
  for (const section of input.sections) {
    const items: MosaicBlock[] = [];
    for (const block of section.items) {
      if (block.type === 'link') {
        const url = block.url.trim();
        const title = block.title.trim();
        if (!url && !title) continue;
        items.push({
          id: block.id,
          type: 'link',
          url: isSafeMosaicUrl(url) ? url : 'https://example.com',
          title: title || url,
          ...(block.note.trim() ? { note: block.note.trim() } : {}),
          ...(block.badge.trim() ? { badge: block.badge.trim().slice(0, 24) } : {}),
          ...(block.icon.trim() ? { icon: block.icon.trim().slice(0, 16) } : {}),
          ...(block.featured ? { featured: true } : {}),
          sectionId: section.id,
        });
      } else {
        const body = block.body.trim();
        if (!body) continue;
        items.push({ id: block.id, type: 'markdown', body, sectionId: section.id });
      }
    }
    if (items.length > 0) {
      cleanedGroups.push({
        id: section.id,
        heading: section.heading,
        description: section.description,
        layout: section.layout,
        numbered: section.numbered,
        items,
      });
    }
  }

  const flattened = flattenEditorSections(cleanedGroups);
  const blocks: MosaicBlock[] =
    flattened.blocks.length > 0
      ? flattened.blocks
      : [
          {
            id: 'preview-placeholder',
            type: 'link',
            url: 'https://example.com',
            title: 'Your first link tile',
            note: 'Add links in the Content tab to see your Mosaic come alive.',
            badge: 'SAMPLE',
          },
        ];

  return {
    version: 1,
    title: input.title.trim() || 'Untitled Mosaic',
    ...(input.kicker.trim() ? { kicker: input.kicker.trim() } : {}),
    ...(input.intro.trim() ? { intro: input.intro.trim() } : {}),
    ...(input.footerNote.trim() ? { footerNote: input.footerNote.trim() } : {}),
    layout: input.defaultLayout,
    look: { theme: input.theme, accent: input.accent },
    ...(flattened.sections ? { sections: flattened.sections } : {}),
    ...(input.authorDisplayName?.trim()
      ? { authorDisplayName: input.authorDisplayName.trim() }
      : {}),
    createdAt: input.createdAt,
    blocks,
  };
};
