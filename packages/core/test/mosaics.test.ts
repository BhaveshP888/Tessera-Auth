import { describe, expect, test } from 'bun:test';
import {
  buildMosaicUrl,
  deriveRecordKey,
  flattenEditorSections,
  formatMosaicOrdinal,
  generateMasterKey,
  getMosaicMonogramGlyph,
  groupBlocksIntoSections,
  hashMosaicHostname,
  normalizeMosaicLayout,
  parseMosaicUrlPath,
  parseSafeMarkdown,
  sealMosaic,
  sealMosaicOwnerMeta,
  unsealMosaic,
  unsealMosaicOwnerMeta,
} from '../src/index.js';
import { MosaicPayloadV1Schema } from '@tessera/schemas';

describe('Mosaics crypto & URL helpers', () => {
  test('round-trips a valid Mosaic payload with fragment key', () => {
    const payload = {
      version: 1 as const,
      title: 'Top AI Tools',
      intro: 'Curated links with **commentary**.',
      createdAt: '2026-12-29T07:00:00.000Z',
      blocks: [
        {
          id: 'b1',
          type: 'link' as const,
          url: 'https://example.com/tool',
          title: 'Example Tool',
          note: 'Great for local workflows.',
        },
        {
          id: 'b2',
          type: 'markdown' as const,
          body: 'Why this matters: *privacy first*.',
        },
      ],
    };

    const sealed = sealMosaic(payload);
    expect(sealed.success).toBe(true);
    if (!sealed.success) return;

    const url = buildMosaicUrl('https://tesserabm.pages.dev', sealed.data.id, sealed.data.shareKey);
    expect(url).toContain(`/s/${sealed.data.id}#${sealed.data.shareKey}`);
    expect(parseMosaicUrlPath(`/s/${sealed.data.id}`)).toBe(sealed.data.id);
    expect(parseMosaicUrlPath('/s/short')).toBeNull();

    const unsealed = unsealMosaic(
      sealed.data.id,
      `#${sealed.data.shareKey}`,
      sealed.data.ciphertext,
      sealed.data.nonce,
    );
    expect(unsealed.success).toBe(true);
    if (!unsealed.success) return;
    expect(unsealed.data).toEqual(payload);
  });

  test('rejects swapped share ID (AAD mismatch) and wrong key', () => {
    const payload = {
      version: 1 as const,
      title: 'Private List',
      createdAt: '2026-12-29T07:00:00.000Z',
      blocks: [
        { id: 'b1', type: 'link' as const, url: 'https://example.com', title: 'Example' },
      ],
    };

    const a = sealMosaic(payload);
    const b = sealMosaic(payload);
    expect(a.success && b.success).toBe(true);
    if (!a.success || !b.success) return;

    // Swapped ID fails AAD authentication
    expect(
      unsealMosaic(b.data.id, a.data.shareKey, a.data.ciphertext, a.data.nonce).success,
    ).toBe(false);

    // Wrong key fails authentication
    expect(
      unsealMosaic(a.data.id, b.data.shareKey, a.data.ciphertext, a.data.nonce).success,
    ).toBe(false);

    // Missing key fails cleanly
    expect(unsealMosaic(a.data.id, '', a.data.ciphertext, a.data.nonce).success).toBe(false);
  });

  test('rejects unsafe link schemes on seal', () => {
    const sealed = sealMosaic({
      version: 1,
      title: 'Bad Link',
      createdAt: '2026-12-29T07:00:00.000Z',
      blocks: [
        { id: 'b1', type: 'link', url: 'javascript:alert(1)', title: 'Oops' },
      ],
    });
    expect(sealed.success).toBe(false);
  });

  test('seals and unseals owner management metadata bound to Mosaic ID', () => {
    const masterKey = generateMasterKey();
    const recordKey = deriveRecordKey(masterKey, 'mosaics-owner-meta');
    const sealed = sealMosaic({
      version: 1,
      title: 'Reading List',
      createdAt: '2026-12-29T07:00:00.000Z',
      blocks: [{ id: '1', type: 'markdown', body: 'Hello world' }],
    });
    expect(sealed.success).toBe(true);
    if (!sealed.success) return;

    const meta = {
      version: 1 as const,
      title: 'Reading List',
      shareKey: sealed.data.shareKey,
      isAnonymous: true,
      blockCount: 1,
    };

    const ownerSealed = sealMosaicOwnerMeta(recordKey, sealed.data.id, meta);
    const ok = unsealMosaicOwnerMeta(
      recordKey,
      sealed.data.id,
      ownerSealed.ciphertext,
      ownerSealed.nonce,
    );
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.data).toEqual(meta);

    // AAD mismatch across different Mosaic IDs fails
    const bad = unsealMosaicOwnerMeta(
      recordKey,
      'AAAAAAAAAAAAAAAAAAAAAA',
      ownerSealed.ciphertext,
      ownerSealed.nonce,
    );
    expect(bad.success).toBe(false);
  });
});

describe('Mosaics safe Markdown parser', () => {
  test('parses headings, lists, emphasis, code, blockquotes, and safe links', () => {
    const ast = parseSafeMarkdown([
      '# Title',
      'A **bold** and *italic* `snippet` with [docs](https://example.com).',
      '> A thoughtful quote',
      '- First item',
      '- Second item',
      '---',
      '```',
      'const x = 1;',
      '```',
    ].join('\n'));

    expect(ast[0]?.type).toBe('heading');
    expect(ast[1]?.type).toBe('paragraph');
    expect(ast[2]?.type).toBe('blockquote');
    expect(ast[3]?.type).toBe('list');
    expect(ast[4]?.type).toBe('hr');
    expect(ast[5]?.type).toBe('codeblock');
  });

  test('neutralizes javascript links, raw HTML, and remote images', () => {
    const ast = parseSafeMarkdown(
      '<script>alert(1)</script> [click](javascript:alert(1)) ![tracker](https://evil.test/p.png)',
    );
    expect(ast).toHaveLength(1);
    const para = ast[0];
    expect(para?.type).toBe('paragraph');
    if (para?.type !== 'paragraph') return;

    // Zero link nodes produced for javascript: scheme, and zero image nodes produced
    expect(para.children.some((c) => c.type === 'link')).toBe(false);
    const flatText = para.children
      .map((c) => (c.type === 'text' ? c.text : ''))
      .join('');
    expect(flatText).toContain('<script>alert(1)</script>');
    expect(flatText).toContain('![tracker](https://evil.test/p.png)');
  });
});

describe('Mosaics 2.0 sections, layout, and compatibility', () => {
  test('groups flat blocks into sections, numbers links only, and allows one featured per section', () => {
    const grouped = groupBlocksIntoSections({
      layout: 'list',
      sections: [
        { id: 's1', heading: 'Top Tools', layout: 'grid', numbered: true },
        { id: 's2', heading: 'Reading' },
      ],
      blocks: [
        { id: 'lead', type: 'markdown', body: 'Lead intro' },
        { id: 'a', type: 'link', url: 'https://a.test', title: 'A', sectionId: 's1', featured: true, badge: 'TOP PICK' },
        { id: 'md1', type: 'markdown', body: 'Note between links', sectionId: 's1' },
        { id: 'b', type: 'link', url: 'https://b.test', title: 'B', sectionId: 's1', featured: true },
        { id: 'c', type: 'link', url: 'https://c.test', title: 'C', sectionId: 's2' },
      ],
    });

    expect(grouped).toHaveLength(3);
    expect(grouped[0]?.id).toBe('__lead__');
    expect(grouped[1]?.layout).toBe('grid');
    expect(grouped[1]?.items[0]?.ordinal).toBe(1);
    expect(grouped[1]?.items[0]?.isFeatured).toBe(true);
    // Markdown does not consume a number!
    expect(grouped[1]?.items[1]?.ordinal).toBeNull();
    expect(grouped[1]?.items[2]?.ordinal).toBe(2);
    // Only the first featured link per section wins.
    expect(grouped[1]?.items[2]?.isFeatured).toBe(false);
    expect(formatMosaicOrdinal(2)).toBe('02');
    expect(grouped[2]?.layout).toBe('list');
  });

  test('flattens a single default section without emitting sections metadata', () => {
    const out = flattenEditorSections([
      {
        id: 'sec-1',
        heading: '',
        description: '',
        numbered: false,
        items: [{ id: '1', type: 'link', sectionId: 'sec-1' }],
      },
    ]);
    expect(out.sections).toBeUndefined();
    expect(out.blocks[0]?.sectionId).toBeUndefined();
  });

  test('accepts unknown future theme/accent/layout strings and falls back cleanly', () => {
    const parsed = MosaicPayloadV1Schema.safeParse({
      version: 1,
      title: 'Future Theme',
      layout: 'bento-ultra',
      look: { theme: 'solarized-future', accent: 'magenta' },
      createdAt: '2026-12-29T07:00:00.000Z',
      blocks: [{ id: '1', type: 'link', url: 'https://example.com', title: 'Ex' }],
    });
    expect(parsed.success).toBe(true);
    expect(normalizeMosaicLayout('bento-ultra')).toBe('list');
    expect(hashMosaicHostname('github.com')).toBe(hashMosaicHostname('GITHUB.COM'));
    expect(getMosaicMonogramGlyph('github.com', 'Repo', '🚀')).toBe('🚀');
    expect(getMosaicMonogramGlyph('github.com', 'Repo')).toBe('G');
  });
});
