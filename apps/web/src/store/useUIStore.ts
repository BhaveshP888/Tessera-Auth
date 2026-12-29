import { create } from 'zustand';
import type { Bookmark } from '@tessera/schemas';
import { applyTheme, getStoredTheme, type TesseraThemeId } from '../styles/themes.js';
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
  | 'viewer';

export interface ShareDraft {
  url: string;
  title: string;
  text: string;
}

export type ViewLayout = 'grid' | 'gallery' | 'list' | 'table';

const PREVIEW_IMAGES_KEY = 'tessera_show_previews';
const PREVIEW_PROXY_KEY = 'tessera_use_preview_proxy';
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

  // Actions
  toggleSidebar: () => void;
  setSidebarOpen: (isOpen: boolean) => void;
  setViewLayout: (layout: ViewLayout) => void;
  openModal: (modal: ModalType) => void;
  openAddBookmarkModal: (bookmark?: Bookmark | null) => void;
  openViewerModal: (bookmark: Bookmark) => void;
  openCreateMosaicModal: (collectionId?: string | null, bookmarkIds?: string[]) => void;
  openAddToMosaicModal: (bookmarkIds: string[]) => void;
  closeModal: () => void;
  setShareDraft: (draft: ShareDraft | null) => void;
  setTheme: (theme: TesseraThemeId) => void;
  setUiFont: (font: TesseraUiFontId) => void;
  setMonoFont: (font: TesseraMonoFontId) => void;
  setShowPreviewImages: (show: boolean) => void;
  setUsePreviewProxy: (enabled: boolean) => void;
}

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

  toggleSidebar: () => set((state) => ({ isSidebarOpen: !state.isSidebarOpen })),
  setSidebarOpen: (isSidebarOpen) => set({ isSidebarOpen }),
  setViewLayout: (viewLayout) => {
    try {
      localStorage.setItem(VIEW_LAYOUT_KEY, viewLayout);
    } catch {
      // Ignore storage access errors.
    }
    set({ viewLayout });
  },
  openModal: (activeModal) => set({ activeModal, editingBookmark: null }),
  openAddBookmarkModal: (bookmark = null) =>
    set({ activeModal: 'add', editingBookmark: bookmark }),
  openViewerModal: (bookmark) =>
    set({ activeModal: 'viewer', viewingBookmark: bookmark, editingBookmark: null }),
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
  },
  setUiFont: (uiFont) => {
    applyUiFont(uiFont);
    set({ uiFont });
  },
  setMonoFont: (monoFont) => {
    applyMonoFont(monoFont);
    set({ monoFont });
  },
  setShowPreviewImages: (showPreviewImages) => {
    try {
      localStorage.setItem(PREVIEW_IMAGES_KEY, showPreviewImages ? '1' : '0');
    } catch {
      // Ignore storage access errors.
    }
    set({ showPreviewImages });
  },
  setUsePreviewProxy: (usePreviewProxy) => {
    try {
      localStorage.setItem(PREVIEW_PROXY_KEY, usePreviewProxy ? '1' : '0');
    } catch {
      // Ignore storage access errors.
    }
    set({ usePreviewProxy });
  },
}));
