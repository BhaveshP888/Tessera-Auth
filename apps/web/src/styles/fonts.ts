export type TesseraUiFontId =
  | 'geist'
  | 'inter'
  | 'ibm-plex-sans'
  | 'plus-jakarta-sans'
  | 'system';

export type TesseraMonoFontId = 'jetbrains-mono' | 'geist-mono' | 'system-mono';

export interface TesseraFontOption<TId extends string> {
  id: TId;
  name: string;
  description: string;
  cssFamily: string;
  load?: () => Promise<unknown>;
}

const SYSTEM_SANS_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const SYSTEM_MONO_STACK =
  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace";

export const TESSERA_UI_FONTS: readonly TesseraFontOption<TesseraUiFontId>[] = [
  {
    id: 'geist',
    name: 'Geist',
    description: 'Sharp, minimal Noir match',
    cssFamily: `'Geist Variable', ${SYSTEM_SANS_STACK}`,
    load: () => import('@fontsource-variable/geist'),
  },
  {
    id: 'inter',
    name: 'Inter',
    description: 'Neutral, built for dense dark UIs',
    cssFamily: `'Inter Variable', ${SYSTEM_SANS_STACK}`,
    load: () => import('@fontsource-variable/inter'),
  },
  {
    id: 'ibm-plex-sans',
    name: 'IBM Plex Sans',
    description: 'Technical, archival precision',
    cssFamily: `'IBM Plex Sans Variable', ${SYSTEM_SANS_STACK}`,
    load: () => import('@fontsource-variable/ibm-plex-sans'),
  },
  {
    id: 'plus-jakarta-sans',
    name: 'Plus Jakarta Sans',
    description: 'Refined, warm geometric',
    cssFamily: `'Plus Jakarta Sans Variable', ${SYSTEM_SANS_STACK}`,
    load: () => import('@fontsource-variable/plus-jakarta-sans'),
  },
  {
    id: 'system',
    name: 'System Default',
    description: 'Native OS font (0 KB)',
    cssFamily: SYSTEM_SANS_STACK,
  },
];

export const TESSERA_MONO_FONTS: readonly TesseraFontOption<TesseraMonoFontId>[] = [
  {
    id: 'jetbrains-mono',
    name: 'JetBrains Mono',
    description: 'Crisp code & URL legibility',
    cssFamily: `'JetBrains Mono Variable', ${SYSTEM_MONO_STACK}`,
    load: () => import('@fontsource-variable/jetbrains-mono'),
  },
  {
    id: 'geist-mono',
    name: 'Geist Mono',
    description: 'Minimal geometric monospace',
    cssFamily: `'Geist Mono Variable', ${SYSTEM_MONO_STACK}`,
    load: () => import('@fontsource-variable/geist-mono'),
  },
  {
    id: 'system-mono',
    name: 'System Mono',
    description: 'Native OS monospace (0 KB)',
    cssFamily: SYSTEM_MONO_STACK,
  },
];

export const TESSERA_UI_FONT_STORAGE_KEY = 'tessera_font_sans';
export const TESSERA_MONO_FONT_STORAGE_KEY = 'tessera_font_mono';

const UI_FONT_MAP = new Map<string, TesseraFontOption<TesseraUiFontId>>(
  TESSERA_UI_FONTS.map((f) => [f.id, f]),
);
const MONO_FONT_MAP = new Map<string, TesseraFontOption<TesseraMonoFontId>>(
  TESSERA_MONO_FONTS.map((f) => [f.id, f]),
);
const loadedFontIds = new Set<string>();

function ensureFontLoaded<TId extends string>(option: TesseraFontOption<TId>): void {
  if (!option.load || loadedFontIds.has(option.id)) return;
  loadedFontIds.add(option.id);
  void option.load().catch(() => {
    loadedFontIds.delete(option.id);
  });
}

export function getStoredUiFont(): TesseraUiFontId {
  if (typeof window === 'undefined') return 'geist';
  try {
    const raw = localStorage.getItem(TESSERA_UI_FONT_STORAGE_KEY);
    if (raw && UI_FONT_MAP.has(raw)) {
      return raw as TesseraUiFontId;
    }
  } catch {
    // Ignore storage access errors.
  }
  return 'geist';
}

export function getStoredMonoFont(): TesseraMonoFontId {
  if (typeof window === 'undefined') return 'jetbrains-mono';
  try {
    const raw = localStorage.getItem(TESSERA_MONO_FONT_STORAGE_KEY);
    if (raw && MONO_FONT_MAP.has(raw)) {
      return raw as TesseraMonoFontId;
    }
  } catch {
    // Ignore storage access errors.
  }
  return 'jetbrains-mono';
}

export function applyUiFont(fontId: TesseraUiFontId): void {
  const option = UI_FONT_MAP.get(fontId) ?? TESSERA_UI_FONTS[0]!;
  ensureFontLoaded(option);
  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--font-sans', option.cssFamily);
  }
  try {
    localStorage.setItem(TESSERA_UI_FONT_STORAGE_KEY, option.id);
  } catch {
    // Ignore storage access errors.
  }
}

export function applyMonoFont(fontId: TesseraMonoFontId): void {
  const option = MONO_FONT_MAP.get(fontId) ?? TESSERA_MONO_FONTS[0]!;
  ensureFontLoaded(option);
  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--font-mono', option.cssFamily);
  }
  try {
    localStorage.setItem(TESSERA_MONO_FONT_STORAGE_KEY, option.id);
  } catch {
    // Ignore storage access errors.
  }
}

/**
 * Loads all self-hosted font CSS chunks on demand when the user opens Settings -> Appearance
 * so every font button renders an authentic live preview without bloating initial load.
 */
export function preloadAllFontPreviews(): void {
  for (const option of TESSERA_UI_FONTS) {
    ensureFontLoaded(option);
  }
  for (const option of TESSERA_MONO_FONTS) {
    ensureFontLoaded(option);
  }
}
