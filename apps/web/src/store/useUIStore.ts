import { create } from 'zustand';
import type { Bookmark, UserPreferences } from '@tessera/schemas';
import { applyTheme, getStoredTheme, isTesseraThemeId, type TesseraThemeId } from '../styles/themes.js';
import {
  applyMonoFont,
  applyUiFont,
  getStoredMonoFont,
  getStoredUiFont,
  type TesseraMonoFontId,
  type TesseraUiFontId,
} from '../styles/fonts.js';

export type ModalType =
  | 'add'
  | 'key'
  | 'audit'
  | 'extension'
  | 'vault-pin'
  | 'vault-settings'
  | 'command-palette'
  | 'auth'
  | '2fa-settings'
  | 'manage-account'
  | 'settings'
  | 'refresh-previews'
  | 'duplicates'
  | 'create-mosaic'
  | 'add-to-mosaic'
  | 'viewer'
  | 'snapshot-viewer';

export interface ShareDraft {
  url: string;
  title: string;
  text: string;
}

export type ViewLayout = 'grid' | 'gallery' | 'list' | 'table';

const PREVIEW_IMAGES_KEY = 'tessera_show_previews';
const PREVIEW_PROXY_KEY = 'tessera_use_preview_proxy';
const RSS_PROXY_KEY = 'tessera_use_rss_proxy';
const VIEW_LAYOUT_KEY = 'tessera_view_layout';
const VALID_VIEW_LAYOUTS = new Set<ViewLayout>(['grid', 'gallery', 'list', 'table']);

const getInitialViewLayout = (): ViewLayout => {
  if (typeof window === 'undefined') return 'grid';
  try {
    const raw = localStorage.getItem(VIEW_LAYOUT_KEY) as ViewLayout | null;
    if (raw && VALID_VIEW_LAYOUTS.has(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage access errors.
  }
  return 'grid';
};

const getInitialShowPreviews = (): boolean => {
  if (typeof window === 'undefined') return true;
  try {
    return localStorage.getItem(PREVIEW_IMAGES_KEY) !== '0';
  } catch {
    return true;
  }
};

const getInitialUsePreviewProxy = (): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(PREVIEW_PROXY_KEY) === '1';
  } catch {
    return false;
  }
};

const getInitialUseRssProxy = (): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(RSS_PROXY_KEY) === '1';
  } catch {
    return false;
  }
};

export interface UIState {
  isSidebarOpen: boolean;
  viewLayout: ViewLayout;
  activeModal: ModalType | null;
  editingBookmark: Bookmark | null;
  viewingBookmark: Bookmark | null;
  mosaicSourceCollectionId: string | null;
  mosaicSourceBookmarkIds: string[];
  shareDraft: ShareDraft | null;
  theme: TesseraThemeId;
  uiFont: TesseraUiFontId;
  monoFont: TesseraMonoFontId;
  showPreviewImages: boolean;
  usePreviewProxy: boolean;
  useRssProxy: boolean;

  // Actions
  toggleSidebar: () => void;
  setSidebarOpen: (isOpen: boolean) => void;
  setViewLayout: (layout: ViewLayout) => void;
  openModal: (modal: ModalType) => void;
  openAddBookmarkModal: (bookmark?: Bookmark | null) => void;
  openViewerModal: (bookmark: Bookmark) => void;
  openSnapshotViewerModal: (bookmark: Bookmark) => void;
  openCreateMosaicModal: (collectionId?: string | null, bookmarkIds?: string[]) => void;
  openAddToMosaicModal: (bookmarkIds: string[]) => void;
  closeModal: () => void;
  setShareDraft: (draft: ShareDraft | null) => void;
  setTheme: (theme: TesseraThemeId) => void;
  setUiFont: (font: TesseraUiFontId) => void;
  setMonoFont: (font: TesseraMonoFontId) => void;
  setShowPreviewImages: (show: boolean) => void;
  setUsePreviewProxy: (enabled: boolean) => void;
  setUseRssProxy: (enabled: boolean) => void;
  hydrateFromSyncedPreferences: (prefs: UserPreferences) => void;
}

type PreferenceSyncListener = (patch: Omit<UserPreferences, 'updatedAt' | 'hlc'>) => void;
let preferenceSyncListener: PreferenceSyncListener | null = null;

export function registerPreferenceSyncListener(listener: PreferenceSyncListener | null): void {
  preferenceSyncListener = listener;
}

const VALID_UI_FONTS = new Set<string>(['inter', 'geist', 'ibm-plex-sans', 'plus-jakarta-sans', 'system']);
const VALID_MONO_FONTS = new Set<string>(['jetbrains-mono', 'geist-mono', 'system-mono']);

const initialTheme = getStoredTheme();
const initialUiFont = getStoredUiFont();
const initialMonoFont = getStoredMonoFont();
if (typeof document !== 'undefined') {
  applyTheme(initialTheme);
  applyUiFont(initialUiFont);
  applyMonoFont(initialMonoFont);
}

export const useUIStore = create<UIState>()((set) => ({
  isSidebarOpen: typeof window !== 'undefined' ? window.innerWidth > 720 : true,
  viewLayout: getInitialViewLayout(),
  activeModal: null,
  editingBookmark: null,
  viewingBookmark: null,
  mosaicSourceCollectionId: null,
  mosaicSourceBookmarkIds: [],
  shareDraft: null,
  theme: initialTheme,
  uiFont: initialUiFont,
  monoFont: initialMonoFont,
  showPreviewImages: getInitialShowPreviews(),
  usePreviewProxy: getInitialUsePreviewProxy(),
  useRssProxy: getInitialUseRssProxy(),

  toggleSidebar: () => set((state) => ({ isSidebarOpen: !state.isSidebarOpen })),
  setSidebarOpen: (isSidebarOpen) => set({ isSidebarOpen }),
  setViewLayout: (viewLayout) => {
    try {
      localStorage.setItem(VIEW_LAYOUT_KEY, viewLayout);
    } catch {
      // Ignore storage access errors.
    }
    set({ viewLayout });
    preferenceSyncListener?.({ viewLayout });
  },
  openModal: (activeModal) => set({ activeModal, editingBookmark: null }),
  openAddBookmarkModal: (bookmark = null) =>
    set({ activeModal: 'add', editingBookmark: bookmark }),
  openViewerModal: (bookmark) =>
    set({ activeModal: 'viewer', viewingBookmark: bookmark, editingBookmark: null }),
  openSnapshotViewerModal: (bookmark) =>
    set({ activeModal: 'snapshot-viewer', viewingBookmark: bookmark, editingBookmark: null }),
  openCreateMosaicModal: (collectionId = null, bookmarkIds = []) =>
    set({
      activeModal: 'create-mosaic',
      mosaicSourceCollectionId: collectionId,
      mosaicSourceBookmarkIds: bookmarkIds,
    }),
  openAddToMosaicModal: (bookmarkIds) =>
    set({
      activeModal: 'add-to-mosaic',
      mosaicSourceCollectionId: null,
      mosaicSourceBookmarkIds: bookmarkIds,
    }),
  closeModal: () =>
    set({
      activeModal: null,
      editingBookmark: null,
      viewingBookmark: null,
      mosaicSourceCollectionId: null,
      mosaicSourceBookmarkIds: [],
    }),
  setShareDraft: (shareDraft) => set({ shareDraft }),
  setTheme: (theme) => {
    applyTheme(theme);
    set({ theme });
    preferenceSyncListener?.({ theme });
  },
  setUiFont: (uiFont) => {
    applyUiFont(uiFont);
    set({ uiFont });
    preferenceSyncListener?.({ uiFont });
  },
  setMonoFont: (monoFont) => {
    applyMonoFont(monoFont);
    set({ monoFont });
    preferenceSyncListener?.({ monoFont });
  },
  setShowPreviewImages: (showPreviewImages) => {
    try {
      localStorage.setItem(PREVIEW_IMAGES_KEY, showPreviewImages ? '1' : '0');
    } catch {
      // Ignore storage access errors.
    }
    set({ showPreviewImages });
    preferenceSyncListener?.({ showPreviewImages });
  },
  setUsePreviewProxy: (usePreviewProxy) => {
    try {
      localStorage.setItem(PREVIEW_PROXY_KEY, usePreviewProxy ? '1' : '0');
    } catch {
      // Ignore storage access errors.
    }
    set({ usePreviewProxy });
    preferenceSyncListener?.({ usePreviewProxy });
  },
  setUseRssProxy: (useRssProxy) => {
    try {
      localStorage.setItem(RSS_PROXY_KEY, useRssProxy ? '1' : '0');
    } catch {
      // Ignore storage access errors.
    }
    set({ useRssProxy });
    preferenceSyncListener?.({ useRssProxy });
  },
  hydrateFromSyncedPreferences: (prefs) => {
    set((state) => {
      const next: Partial<UIState> = {};
      if (prefs.theme && isTesseraThemeId(prefs.theme) && prefs.theme !== state.theme) {
        applyTheme(prefs.theme);
        next.theme = prefs.theme;
      }
      if (prefs.uiFont && VALID_UI_FONTS.has(prefs.uiFont) && prefs.uiFont !== state.uiFont) {
        const uiFont = prefs.uiFont as TesseraUiFontId;
        applyUiFont(uiFont);
        next.uiFont = uiFont;
      }
      if (prefs.monoFont && VALID_MONO_FONTS.has(prefs.monoFont) && prefs.monoFont !== state.monoFont) {
        const monoFont = prefs.monoFont as TesseraMonoFontId;
        applyMonoFont(monoFont);
        next.monoFont = monoFont;
      }
      if (prefs.viewLayout && VALID_VIEW_LAYOUTS.has(prefs.viewLayout) && prefs.viewLayout !== state.viewLayout) {
        try {
          localStorage.setItem(VIEW_LAYOUT_KEY, prefs.viewLayout);
        } catch {
          // Ignore storage access errors.
        }
        next.viewLayout = prefs.viewLayout;
      }
      if (
        typeof prefs.showPreviewImages === 'boolean' &&
        prefs.showPreviewImages !== state.showPreviewImages
      ) {
        try {
          localStorage.setItem(PREVIEW_IMAGES_KEY, prefs.showPreviewImages ? '1' : '0');
        } catch {
          // Ignore storage access errors.
        }
        next.showPreviewImages = prefs.showPreviewImages;
      }
      if (
        typeof prefs.usePreviewProxy === 'boolean' &&
        prefs.usePreviewProxy !== state.usePreviewProxy
      ) {
        try {
          localStorage.setItem(PREVIEW_PROXY_KEY, prefs.usePreviewProxy ? '1' : '0');
        } catch {
          // Ignore storage access errors.
        }
        next.usePreviewProxy = prefs.usePreviewProxy;
      }
      if (
        typeof prefs.useRssProxy === 'boolean' &&
        prefs.useRssProxy !== state.useRssProxy
      ) {
        try {
          localStorage.setItem(RSS_PROXY_KEY, prefs.useRssProxy ? '1' : '0');
        } catch {
          // Ignore storage access errors.
        }
        next.useRssProxy = prefs.useRssProxy;
      }
      return Object.keys(next).length > 0 ? next : state;
    });
  },
}));
