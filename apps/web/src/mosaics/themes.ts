import type { MosaicLayout } from '@tessera/schemas';
import { hashMosaicHostname } from '@tessera/core';

export type MosaicThemeId = 'tessera' | 'paper' | 'midnight';

export interface MosaicAccentSwatch {
  id: string;
  label: string;
  /** Primary accent color (used for borders, highlights, dots). */
  color: string;
  /** Soft translucent wash for badges and hover accents. */
  dim: string;
  /** Accessible foreground color (>= 4.5:1) on light surfaces. */
  textLight: string;
  /** Accessible foreground color (>= 4.5:1) on dark surfaces. */
  textDark: string;
}

export interface MosaicThemePreset {
  id: MosaicThemeId;
  label: string;
  modeLabel: 'Auto' | 'Light' | 'Dark';
  description: string;
  defaultAccent: string;
  fontHeading: string;
  fontBody: string;
  radiusSm: string;
  radiusMd: string;
  /** CSS variables for the document canvas (undefined = inherit app tokens). */
  vars: Record<string, string>;
  /** Deterministic theme-safe monogram chip palettes [bg, fg]. */
  monograms: ReadonlyArray<readonly [string, string]>;
  accents: ReadonlyArray<MosaicAccentSwatch>;
}

export const MOSAIC_THEMES: ReadonlyArray<MosaicThemePreset> = [
  {
    id: 'tessera',
    label: 'Tessera',
    modeLabel: 'Auto',
    description: 'Clean default look that follows system light or dark mode.',
    defaultAccent: 'violet',
    fontHeading: 'var(--font-sans)',
    fontBody: 'var(--font-sans)',
    radiusSm: '6px',
    radiusMd: '10px',
    vars: {},
    monograms: [
      ['rgba(124, 58, 237, 0.14)', '#7c3aed'],
      ['rgba(14, 165, 233, 0.14)', '#0284c7'],
      ['rgba(16, 185, 129, 0.14)', '#059669'],
      ['rgba(245, 158, 11, 0.16)', '#b45309'],
      ['rgba(244, 63, 94, 0.14)', '#e11d48'],
      ['rgba(99, 102, 241, 0.14)', '#4f46e5'],
    ],
    accents: [
      { id: 'violet', label: 'Violet', color: '#8b5cf6', dim: 'rgba(139, 92, 246, 0.14)', textLight: '#6d28d9', textDark: '#c4b5fd' },
      { id: 'blue', label: 'Blue', color: '#3b82f6', dim: 'rgba(59, 130, 246, 0.14)', textLight: '#1d4ed8', textDark: '#93c5fd' },
      { id: 'emerald', label: 'Emerald', color: '#10b981', dim: 'rgba(16, 185, 129, 0.14)', textLight: '#047857', textDark: '#6ee7b7' },
      { id: 'coral', label: 'Coral', color: '#f97316', dim: 'rgba(249, 115, 22, 0.14)', textLight: '#c2410c', textDark: '#fdba74' },
      { id: 'rose', label: 'Rose', color: '#f43f5e', dim: 'rgba(244, 63, 94, 0.14)', textLight: '#be123c', textDark: '#fda4af' },
    ],
  },
  {
    id: 'paper',
    label: 'Paper',
    modeLabel: 'Light',
    description: 'Warm ivory editorial look with serif display headings.',
    defaultAccent: 'terracotta',
    fontHeading: 'Iowan Old Style, Palatino Linotype, Palatino, Georgia, Cambria, Times New Roman, serif',
    fontBody: 'system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif',
    radiusSm: '5px',
    radiusMd: '8px',
    vars: {
      '--bg': '#f7f3eb',
      '--bg-secondary': '#efe9dc',
      '--surface': '#fffdf8',
      '--surface-hover': '#f5efe2',
      '--surface-active': '#e9e0cc',
      '--border': 'rgba(42, 34, 24, 0.13)',
      '--border-hover': 'rgba(42, 34, 24, 0.28)',
      '--text-primary': '#211c15',
      '--text-secondary': '#544a3c',
      '--text-muted': '#7a6f5f',
    },
    monograms: [
      ['#efe0d4', '#8c3d1e'],
      ['#dce8df', '#23593a'],
      ['#dde4ef', '#26446e'],
      ['#ede3cb', '#705012'],
      ['#eddce2', '#7d2845'],
      ['#e2e0ec', '#443b73'],
    ],
    accents: [
      { id: 'terracotta', label: 'Terracotta', color: '#c25934', dim: 'rgba(194, 89, 52, 0.13)', textLight: '#9e4120', textDark: '#9e4120' },
      { id: 'forest', label: 'Forest', color: '#2e6f4c', dim: 'rgba(46, 111, 76, 0.13)', textLight: '#215439', textDark: '#215439' },
      { id: 'cobalt', label: 'Cobalt', color: '#2c5282', dim: 'rgba(44, 82, 130, 0.13)', textLight: '#214068', textDark: '#214068' },
      { id: 'ochre', label: 'Ochre', color: '#a66e14', dim: 'rgba(166, 110, 20, 0.14)', textLight: '#7d520b', textDark: '#7d520b' },
      { id: 'burgundy', label: 'Burgundy', color: '#8c2d4a', dim: 'rgba(140, 45, 74, 0.13)', textLight: '#6e2139', textDark: '#6e2139' },
    ],
  },
  {
    id: 'midnight',
    label: 'Midnight',
    modeLabel: 'Dark',
    description: 'Deep navy showcase canvas with elevated cards and crisp accents.',
    defaultAccent: 'sky',
    fontHeading: 'var(--font-sans)',
    fontBody: 'var(--font-sans)',
    radiusSm: '7px',
    radiusMd: '12px',
    vars: {
      '--bg': '#070b14',
      '--bg-secondary': '#0d1424',
      '--surface': '#121b2e',
      '--surface-hover': '#19253e',
      '--surface-active': '#22314f',
      '--border': 'rgba(148, 163, 184, 0.16)',
      '--border-hover': 'rgba(148, 163, 184, 0.30)',
      '--text-primary': '#f1f5f9',
      '--text-secondary': '#b6c3d6',
      '--text-muted': '#8091ab',
    },
    monograms: [
      ['rgba(56, 189, 248, 0.16)', '#7dd3fc'],
      ['rgba(167, 139, 250, 0.16)', '#c4b5fd'],
      ['rgba(52, 211, 153, 0.16)', '#6ee7b7'],
      ['rgba(251, 191, 36, 0.16)', '#fcd34d'],
      ['rgba(251, 113, 133, 0.16)', '#fda4af'],
      ['rgba(129, 140, 248, 0.16)', '#a5b4fc'],
    ],
    accents: [
      { id: 'sky', label: 'Sky', color: '#38bdf8', dim: 'rgba(56, 189, 248, 0.16)', textLight: '#0369a1', textDark: '#7dd3fc' },
      { id: 'lavender', label: 'Lavender', color: '#a78bfa', dim: 'rgba(167, 139, 250, 0.16)', textLight: '#6d28d9', textDark: '#c4b5fd' },
      { id: 'mint', label: 'Mint', color: '#34d399', dim: 'rgba(52, 211, 153, 0.16)', textLight: '#047857', textDark: '#6ee7b7' },
      { id: 'gold', label: 'Gold', color: '#fbbf24', dim: 'rgba(251, 191, 36, 0.16)', textLight: '#92400e', textDark: '#fcd34d' },
      { id: 'coral', label: 'Coral', color: '#fb7185', dim: 'rgba(251, 113, 133, 0.16)', textLight: '#be123c', textDark: '#fda4af' },
    ],
  },
];

export const resolveMosaicTheme = (themeId?: string | null): MosaicThemePreset => {
  const found = MOSAIC_THEMES.find((t) => t.id === themeId);
  return found ?? MOSAIC_THEMES[0]!;
};

export const resolveMosaicAccent = (
  theme: MosaicThemePreset,
  accentId?: string | null,
): MosaicAccentSwatch => {
  const found = theme.accents.find((a) => a.id === accentId);
  return found ?? theme.accents[0]!;
};

export const getMonogramColors = (
  theme: MosaicThemePreset,
  hostname: string,
): { bg: string; fg: string } => {
  const idx = hashMosaicHostname(hostname) % theme.monograms.length;
  const pair = theme.monograms[idx] ?? theme.monograms[0]!;
  return { bg: pair[0], fg: pair[1] };
};

export interface MosaicStarterTemplate {
  id: string;
  label: string;
  description: string;
  theme: MosaicThemeId;
  accent: string;
  layout: MosaicLayout;
  numbered: boolean;
  kickerHint: string;
  includeNotesHint: boolean;
}

export const MOSAIC_TEMPLATES: ReadonlyArray<MosaicStarterTemplate> = [
  {
    id: 'blank',
    label: 'Blank',
    description: 'Default Tessera list',
    theme: 'tessera',
    accent: 'violet',
    layout: 'list',
    numbered: false,
    kickerHint: '',
    includeNotesHint: false,
  },
  {
    id: 'top-10',
    label: 'Top 10',
    description: 'Numbered grid · Midnight',
    theme: 'midnight',
    accent: 'sky',
    layout: 'grid',
    numbered: true,
    kickerHint: 'TOP 10 · ',
    includeNotesHint: false,
  },
  {
    id: 'reading-list',
    label: 'Reading List',
    description: 'Editorial list · Paper',
    theme: 'paper',
    accent: 'terracotta',
    layout: 'list',
    numbered: false,
    kickerHint: 'READING LIST',
    includeNotesHint: true,
  },
  {
    id: 'directory',
    label: 'Directory',
    description: 'Compact rows · Tessera',
    theme: 'tessera',
    accent: 'emerald',
    layout: 'compact',
    numbered: false,
    kickerHint: 'DIRECTORY',
    includeNotesHint: false,
  },
];
