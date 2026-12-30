export type TesseraThemeId =
  | 'system'
  | 'catppuccin-mocha'
  | 'catppuccin-latte'
  | 'tokyo-night'
  | 'nord'
  | 'gruvbox-dark'
  | 'dracula'
  | 'chartreuse-dark';

export interface TesseraThemeOption {
  id: TesseraThemeId;
  name: string;
  description: string;
  previewBg: string;
  previewSurface: string;
  previewAccent: string;
}

export const TESSERA_THEMES: readonly TesseraThemeOption[] = [
  {
    id: 'system',
    name: 'Noir / System',
    description: 'Default monochrome Noir (adapts to OS light/dark)',
    previewBg: '#000000',
    previewSurface: '#121215',
    previewAccent: '#ffffff',
  },
  {
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    description: 'Soothing pastel dark palette',
    previewBg: '#1e1e2e',
    previewSurface: '#26273a',
    previewAccent: '#cba6f7',
  },
  {
    id: 'catppuccin-latte',
    name: 'Catppuccin Latte',
    description: 'Warm, soft pastel light theme',
    previewBg: '#eff1f5',
    previewSurface: '#e6e9ef',
    previewAccent: '#8839ef',
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    description: 'Deep indigo night with crisp blue accents',
    previewBg: '#1a1b26',
    previewSurface: '#24283b',
    previewAccent: '#7aa2f7',
  },
  {
    id: 'nord',
    name: 'Nord',
    description: 'Arctic slate and frost blue',
    previewBg: '#2e3440',
    previewSurface: '#3b4252',
    previewAccent: '#88c0d0',
  },
  {
    id: 'gruvbox-dark',
    name: 'Gruvbox Dark',
    description: 'Retro warm espresso & amber tones',
    previewBg: '#282828',
    previewSurface: '#32302f',
    previewAccent: '#fabd2f',
  },
  {
    id: 'dracula',
    name: 'Dracula',
    description: 'Classic dark violet & pink accents',
    previewBg: '#282a36',
    previewSurface: '#313442',
    previewAccent: '#bd93f9',
  },
  {
    id: 'chartreuse-dark',
    name: 'Chartreuse Dark',
    description: 'Charcoal dark theme with vivid chartreuse accents',
    previewBg: '#272822',
    previewSurface: '#32332c',
    previewAccent: '#a6e22e',
  },
];

export const TESSERA_THEME_STORAGE_KEY = 'tessera_theme';
const VALID_THEME_IDS = new Set<string>(TESSERA_THEMES.map((t) => t.id));

export function isTesseraThemeId(value: unknown): value is TesseraThemeId {
  return typeof value === 'string' && VALID_THEME_IDS.has(value);
}

export function getStoredTheme(): TesseraThemeId {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = localStorage.getItem(TESSERA_THEME_STORAGE_KEY);
    if (isTesseraThemeId(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage access errors in restricted modes.
  }
  return 'system';
}

export function applyTheme(themeId: TesseraThemeId): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (themeId === 'system') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', themeId);
  }
  try {
    localStorage.setItem(TESSERA_THEME_STORAGE_KEY, themeId);
  } catch {
    // Ignore storage access errors.
  }
}
