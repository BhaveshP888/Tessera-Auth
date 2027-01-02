import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Palette,
  Database,
  RefreshCw,
  RotateCcw,
  Keyboard,
  LayoutGrid,
  Image as ImageIcon,
  List as ListIcon,
  Table2,
  Shield,
  Check,
  Trash2,
  Search,
  Share2,
  Key,
  Info,
} from 'lucide-react';
import { TESSERA_THEMES } from '../styles/themes.js';
import {
  TESSERA_MONO_FONTS,
  TESSERA_UI_FONTS,
  preloadAllFontPreviews,
} from '../styles/fonts.js';
import { useUIStore } from '../store/useUIStore.js';
import { useLibraryStore } from '../store/useLibraryStore.js';
import { DEMO_BOOKMARK_PREFIX } from '../store/demo-data.js';
import { useIsMobile } from '../hooks/useIsMobile.js';
const ExtensionManagerModal = lazy(() =>
  import('./ExtensionManagerModal.js').then((m) => ({ default: m.ExtensionManagerModal })),
);
import { MyMosaicsPanel } from './MyMosaicsPanel.js';
import { MOSAICS_ENABLED, RSS_ENABLED, UNFURL_PROXY_ENABLED } from '../config/features.js';

type SettingsTab = 'appearance' | 'sync' | 'data' | 'mosaics' | 'shortcuts' | 'about';

const sectionLabelStyle: React.CSSProperties = {
  fontSize: '10.5px',
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-muted)',
  marginBottom: '8px',
};

const cardStyle: React.CSSProperties = {
  borderRadius: 'var(--radius-md)',
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  overflow: 'hidden',
};

const cardBodyStyle: React.CSSProperties = {
  padding: '14px 16px',
  display: 'flex',
  flexDirection: 'column',
  gap: '12px',
};

const secondaryBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '6px 12px',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--surface-hover)',
  border: '1px solid var(--border)',
  color: 'var(--text-primary)',
  fontSize: '12px',
  fontWeight: 500,
  cursor: 'pointer',
};

const TAB_META: Array<{
  id: SettingsTab;
  label: string;
  subtitle: string;
  icon: React.ReactNode;
  keywords: string;
}> = [
  {
    id: 'appearance',
    label: 'Appearance',
    subtitle: 'Themes, typography, layout, and card display preferences.',
    icon: <Palette size={15} />,
    keywords: 'theme font monospace layout grid gallery list table preview images proxy unfurl privacy metadata dark light',
  },
  {
    id: 'sync',
    label: 'Sync & Devices',
    subtitle: 'Sync status, resync controls, and device identity.',
    icon: <RefreshCw size={15} />,
    keywords: 'sync status device resync repull cursor demo bookmarks',
  },
  {
    id: 'data',
    label: 'Data & Storage',
    subtitle: 'Backups, browser HTML/CSV imports, Markdown export, master key, and local audit log.',
    icon: <Database size={15} />,
    keywords: 'data storage backup json restore import export html csv markdown raindrop pocket extension audit log master encryption key security',
  },
  {
    id: 'mosaics',
    label: 'My Mosaics',
    subtitle: 'Unlisted end-to-end encrypted pages you have shared.',
    icon: <Share2 size={15} />,
    keywords: 'mosaic share unlisted public link anonymous revoke expire',
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    subtitle: 'Keyboard shortcuts for faster navigation and search.',
    icon: <Keyboard size={15} />,
    keywords: 'keyboard shortcuts hotkeys command palette search escape',
  },
  {
    id: 'about',
    label: 'About',
    subtitle: 'Application details and end-to-end encryption architecture.',
    icon: <Info size={15} />,
    keywords: 'about version e2ee encryption privacy theme credits attribution',
  },
];

export const SettingsModal: React.FC = () => {
  const isOpen = useUIStore((s) => s.activeModal === 'settings');
  const closeModal = useUIStore((s) => s.closeModal);
  const openModal = useUIStore((s) => s.openModal);
  const theme = useUIStore((s) => s.theme);
  const setTheme = useUIStore((s) => s.setTheme);
  const uiFont = useUIStore((s) => s.uiFont);
  const setUiFont = useUIStore((s) => s.setUiFont);
  const monoFont = useUIStore((s) => s.monoFont);
  const setMonoFont = useUIStore((s) => s.setMonoFont);
  const viewLayout = useUIStore((s) => s.viewLayout);
  const setViewLayout = useUIStore((s) => s.setViewLayout);
  const showPreviewImages = useUIStore((s) => s.showPreviewImages);
  const setShowPreviewImages = useUIStore((s) => s.setShowPreviewImages);
  const usePreviewProxy = useUIStore((s) => s.usePreviewProxy);
  const setUsePreviewProxy = useUIStore((s) => s.setUsePreviewProxy);
  const useRssProxy = useUIStore((s) => s.useRssProxy);
  const setUseRssProxy = useUIStore((s) => s.setUseRssProxy);

  const performSync = useLibraryStore((s) => s.performSync);
  const fullRepullFromServer = useLibraryStore((s) => s.fullRepullFromServer);
  const isSyncing = useLibraryStore((s) => s.isSyncing);
  const deviceId = useLibraryStore((s) => s.deviceId);
  const syncCursor = useLibraryStore((s) => s.syncCursor);
  const serverLatestSeq = useLibraryStore((s) => s.serverLatestSeq);
  const lastSyncedAt = useLibraryStore((s) => s.lastSyncedAt);
  const isRealtimeConnected = useLibraryStore((s) => s.isRealtimeConnected);
  const pendingDeltasCount = useLibraryStore((s) => s.pendingDeltasCount);
  const deferredDeltasCount = useLibraryStore((s) => s.deferredDeltasCount);
  const deadLetterCount = useLibraryStore((s) => s.deadLetterCount);
  const bookmarkCount = useLibraryStore((s) => s.bookmarks.length);
  const collectionCount = useLibraryStore((s) => s.collections.length);
  const tagCount = useLibraryStore((s) => s.tags.length);
  const hasDemoBookmarks = useLibraryStore((s) =>
    s.bookmarks.some((b) => b.id.startsWith(DEMO_BOOKMARK_PREFIX)),
  );
  const clearDemoData = useLibraryStore((s) => s.clearDemoData);

  const isMobile = useIsMobile();
  const [tab, setTab] = useState<SettingsTab>('appearance');
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSearchQuery('');
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeModal();
      } else if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeModal]);

  useEffect(() => {
    if (!isOpen || tab !== 'appearance') return;
    preloadAllFontPreviews();
  }, [isOpen, tab]);

  const filteredTabs = useMemo(() => {
    const enabledTabs = MOSAICS_ENABLED
      ? TAB_META
      : TAB_META.filter((t) => t.id !== 'mosaics');
    const q = searchQuery.trim().toLowerCase();
    if (!q) return enabledTabs;
    return enabledTabs.filter(
      (t) =>
        t.label.toLowerCase().includes(q) ||
        t.subtitle.toLowerCase().includes(q) ||
        t.keywords.includes(q),
    );
  }, [searchQuery]);

  useEffect(() => {
    if (filteredTabs.length > 0 && !filteredTabs.some((t) => t.id === tab)) {
      setTab(filteredTabs[0]!.id);
    }
  }, [filteredTabs, tab]);

  if (!isOpen) return null;

  const activeMeta = TAB_META.find((t) => t.id === tab) ?? TAB_META[0]!;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onClick={closeModal}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'rgba(0, 0, 0, 0.72)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: isMobile ? 0 : '16px',
      }}
    >
      <div
        className="animate-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: isMobile ? '100%' : '920px',
          height: isMobile ? '100dvh' : 'min(680px, 88vh)',
          display: 'flex',
          flexDirection: isMobile ? 'column' : 'row',
          borderRadius: isMobile ? 0 : 'var(--radius-lg)',
          background: 'var(--bg-secondary)',
          border: isMobile ? 'none' : '1px solid var(--border-hover)',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden',
        }}
      >
        {/* Navigation Sidebar (desktop) / Top Tab Strip (mobile) */}
        <aside
          style={{
            width: isMobile ? '100%' : '232px',
            flexShrink: 0,
            background: 'var(--bg)',
            borderRight: isMobile ? 'none' : '1px solid var(--border)',
            borderBottom: isMobile ? '1px solid var(--border)' : 'none',
            display: 'flex',
            flexDirection: 'column',
            padding: isMobile ? '12px 12px 10px' : '18px 12px 14px',
            gap: isMobile ? '10px' : '14px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <h2
              style={{
                fontSize: isMobile ? '16px' : '18px',
                fontWeight: 700,
                color: 'var(--text-primary)',
                padding: isMobile ? '0 2px' : '0 8px',
                letterSpacing: '-0.02em',
              }}
            >
              Settings
            </h2>
            {isMobile && (
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close Settings"
                style={{ padding: '4px', color: 'var(--text-muted)', cursor: 'pointer', flexShrink: 0 }}
              >
                <X size={18} />
              </button>
            )}
          </div>

          <div
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            <Search
              size={14}
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: '10px',
                color: 'var(--text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search settings"
              aria-label="Search settings"
              style={{
                width: '100%',
                padding: isMobile ? '7px 12px 7px 31px' : '7px 28px 7px 31px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                color: 'var(--text-primary)',
                fontSize: '12.5px',
                outline: 'none',
              }}
            />
            {!isMobile && (
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  right: '8px',
                  fontSize: '10.5px',
                  color: 'var(--text-muted)',
                  padding: '1px 5px',
                  borderRadius: '4px',
                  border: '1px solid var(--border)',
                  background: 'var(--bg-secondary)',
                  pointerEvents: 'none',
                }}
              >
                /
              </span>
            )}
          </div>

          <nav
            aria-label="Settings sections"
            style={{
              display: 'flex',
              flexDirection: isMobile ? 'row' : 'column',
              gap: isMobile ? '6px' : '2px',
              flex: isMobile ? 'none' : 1,
              overflowX: isMobile ? 'auto' : 'visible',
              overflowY: isMobile ? 'hidden' : 'auto',
              paddingBottom: isMobile ? '2px' : 0,
              WebkitOverflowScrolling: 'touch',
            }}
          >
            {filteredTabs.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: isMobile ? '6px' : '10px',
                    width: isMobile ? 'auto' : '100%',
                    flexShrink: isMobile ? 0 : undefined,
                    whiteSpace: isMobile ? 'nowrap' : undefined,
                    padding: isMobile ? '7px 11px' : '9px 11px',
                    borderRadius: 'var(--radius-sm)',
                    border: isMobile
                      ? `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`
                      : 'none',
                    background: active ? 'var(--surface-active)' : isMobile ? 'var(--surface)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    fontSize: isMobile ? '12.5px' : '13px',
                    fontWeight: active ? 600 : 500,
                    textAlign: 'left',
                    cursor: 'pointer',
                    transition: 'background 120ms ease, color 120ms ease',
                  }}
                >
                  <span style={{ color: active ? 'var(--accent)' : 'var(--text-muted)', display: 'flex' }}>
                    {t.icon}
                  </span>
                  <span>{t.label}</span>
                </button>
              );
            })}
            {filteredTabs.length === 0 && (
              <div style={{ padding: '12px 10px', fontSize: '12px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                No matching sections.
              </div>
            )}
          </nav>

          {!isMobile && (
            <div
              style={{
                padding: '8px 10px 0',
                borderTop: '1px solid var(--border)',
                fontSize: '11px',
                color: 'var(--text-muted)',
                fontFamily: 'var(--font-mono)',
              }}
            >
              Tessera Web · E2EE
            </div>
          )}
        </aside>

        {/* Right / Bottom Content Pane */}
        <div
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <header
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: '12px',
              padding: isMobile ? '12px 14px 10px' : '18px 24px 14px',
              borderBottom: '1px solid var(--border)',
              flexShrink: 0,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <h3 style={{ fontSize: isMobile ? '15px' : '16.5px', fontWeight: 700, color: 'var(--text-primary)' }}>
                {activeMeta.label}
              </h3>
              <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
                {activeMeta.subtitle}
              </p>
            </div>
            {!isMobile && (
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close Settings"
                style={{ padding: '5px', color: 'var(--text-muted)', cursor: 'pointer', flexShrink: 0 }}
              >
                <X size={18} />
              </button>
            )}
          </header>

          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: isMobile ? '14px 14px 28px' : '20px 24px 28px',
              display: 'flex',
              flexDirection: 'column',
              gap: isMobile ? '16px' : '22px',
            }}
          >
            {tab === 'appearance' && (
              <>
                <section>
                  <div style={sectionLabelStyle}>Theme</div>
                  <div style={cardStyle}>
                    <div style={cardBodyStyle}>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))',
                          gap: '8px',
                        }}
                      >
                        {TESSERA_THEMES.map((option) => {
                          const selected = theme === option.id;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => setTheme(option.id)}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '10px',
                                padding: '9px 10px',
                                borderRadius: 'var(--radius-sm)',
                                background: selected ? 'var(--surface-active)' : 'var(--bg-secondary)',
                                border: `1px solid ${selected ? 'var(--accent)' : 'var(--border)'}`,
                                textAlign: 'left',
                                cursor: 'pointer',
                              }}
                            >
                              <div
                                aria-hidden="true"
                                style={{
                                  width: '28px',
                                  height: '28px',
                                  borderRadius: '6px',
                                  background: option.previewBg,
                                  border: '1px solid rgba(128,128,128,0.28)',
                                  display: 'flex',
                                  alignItems: 'flex-end',
                                  justifyContent: 'flex-end',
                                  padding: '4px',
                                  flexShrink: 0,
                                }}
                              >
                                <span
                                  style={{
                                    width: '10px',
                                    height: '10px',
                                    borderRadius: '50%',
                                    background: option.previewAccent,
                                  }}
                                />
                              </div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
                                  {option.name}
                                </div>
                                <div
                                  style={{
                                    fontSize: '10.5px',
                                    color: 'var(--text-muted)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {option.description}
                                </div>
                              </div>
                              {selected && <Check size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </section>

                <section>
                  <div style={sectionLabelStyle}>Typography</div>
                  <div style={cardStyle}>
                    <div style={cardBodyStyle}>
                      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' }}>
                        <div style={{ fontSize: '12.5px', fontWeight: 600 }}>Interface Font</div>
                        <div style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>
                          Self-hosted & offline-ready
                        </div>
                      </div>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))',
                          gap: '8px',
                        }}
                      >
                        {TESSERA_UI_FONTS.map((option) => {
                          const selected = uiFont === option.id;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => setUiFont(option.id)}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '8px',
                                padding: '9px 10px',
                                borderRadius: 'var(--radius-sm)',
                                background: selected ? 'var(--surface-active)' : 'var(--bg-secondary)',
                                border: `1px solid ${selected ? 'var(--accent)' : 'var(--border)'}`,
                                textAlign: 'left',
                                cursor: 'pointer',
                              }}
                            >
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div
                                  style={{
                                    fontSize: '13px',
                                    fontWeight: 600,
                                    color: 'var(--text-primary)',
                                    fontFamily: option.cssFamily,
                                  }}
                                >
                                  {option.name}
                                </div>
                                <div
                                  style={{
                                    fontSize: '10.5px',
                                    color: 'var(--text-muted)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {option.description}
                                </div>
                              </div>
                              {selected && <Check size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />}
                            </button>
                          );
                        })}
                      </div>

                      <div style={{ height: '1px', background: 'var(--border)' }} />

                      <div style={{ fontSize: '12px', fontWeight: 600 }}>Monospace Font</div>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'repeat(3, minmax(0, 1fr))',
                          gap: '6px',
                        }}
                      >
                        {TESSERA_MONO_FONTS.map((option) => {
                          const selected = monoFont === option.id;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => setMonoFont(option.id)}
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'flex-start',
                                gap: '2px',
                                padding: '8px 9px',
                                borderRadius: 'var(--radius-sm)',
                                background: selected ? 'var(--surface-active)' : 'var(--bg-secondary)',
                                border: `1px solid ${selected ? 'var(--accent)' : 'var(--border)'}`,
                                textAlign: 'left',
                                cursor: 'pointer',
                              }}
                            >
                              <span
                                style={{
                                  fontSize: '11.5px',
                                  fontWeight: 600,
                                  color: 'var(--text-primary)',
                                  fontFamily: option.cssFamily,
                                }}
                              >
                                {option.name}
                              </span>
                              <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>
                                {option.id === 'system-mono' ? '0 KB' : 'bundled'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </section>

                <section>
                  <div style={sectionLabelStyle}>Layout & Display</div>
                  <div style={cardStyle}>
                    <div
                      style={{
                        padding: '14px 16px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '13px', fontWeight: 600 }}>Default Layout</div>
                        <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                          Choose how bookmarks are displayed across views.
                        </div>
                      </div>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))',
                          gap: '6px',
                        }}
                      >
                        {(
                          [
                            { id: 'grid', label: 'Grid', icon: <LayoutGrid size={13} /> },
                            { id: 'gallery', label: 'Gallery', icon: <ImageIcon size={13} /> },
                            { id: 'list', label: 'List', icon: <ListIcon size={13} /> },
                            { id: 'table', label: 'Table', icon: <Table2 size={13} /> },
                          ] as const
                        ).map((mode) => (
                          <button
                            key={mode.id}
                            type="button"
                            aria-pressed={viewLayout === mode.id}
                            onClick={() => setViewLayout(mode.id)}
                            style={{
                              ...secondaryBtnStyle,
                              background: viewLayout === mode.id ? 'var(--accent)' : 'var(--bg-secondary)',
                              color: viewLayout === mode.id ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                            }}
                          >
                            {mode.icon}
                            <span>{mode.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '14px 16px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '16px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '13px', fontWeight: 600 }}>Preview Images</div>
                        <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                          Show Open Graph cover images on bookmark cards.
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={showPreviewImages}
                        aria-label="Toggle preview images"
                        onClick={() => setShowPreviewImages(!showPreviewImages)}
                        style={{
                          width: '40px',
                          height: '22px',
                          borderRadius: '999px',
                          background: showPreviewImages ? 'var(--accent)' : 'var(--bg-secondary)',
                          border: `1px solid ${showPreviewImages ? 'var(--accent)' : 'var(--border-hover)'}`,
                          position: 'relative',
                          flexShrink: 0,
                          cursor: 'pointer',
                          transition: 'background 150ms ease, border-color 150ms ease',
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            position: 'absolute',
                            top: '2px',
                            left: showPreviewImages ? '20px' : '2px',
                            width: '16px',
                            height: '16px',
                            borderRadius: '50%',
                            background: showPreviewImages ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                            transition: 'left 150ms ease',
                          }}
                        />
                      </button>
                    </div>

                    {UNFURL_PROXY_ENABLED && (
                      <div
                        style={{
                          padding: '14px 16px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '16px',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: '13px', fontWeight: 600 }}>
                            Preview Fetch Proxy (Opt-in)
                          </div>
                          <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', lineHeight: 1.45 }}>
                            Fallback when a site blocks direct browser fetch (CORS). Stateless, zero-logging, SSRF-hardened — never used for Private Vault items.
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={usePreviewProxy}
                          aria-label="Toggle opt-in preview fetch proxy"
                          onClick={() => setUsePreviewProxy(!usePreviewProxy)}
                          style={{
                            width: '40px',
                            height: '22px',
                            borderRadius: '999px',
                            background: usePreviewProxy ? 'var(--accent)' : 'var(--bg-secondary)',
                            border: `1px solid ${usePreviewProxy ? 'var(--accent)' : 'var(--border-hover)'}`,
                            position: 'relative',
                            flexShrink: 0,
                            cursor: 'pointer',
                            transition: 'background 150ms ease, border-color 150ms ease',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              position: 'absolute',
                              top: '2px',
                              left: usePreviewProxy ? '20px' : '2px',
                              width: '16px',
                              height: '16px',
                              borderRadius: '50%',
                              background: usePreviewProxy ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                              transition: 'left 150ms ease',
                            }}
                          />
                        </button>
                      </div>
                    )}
                    {RSS_ENABLED && (
                      <div
                        style={{
                          padding: '14px 16px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '16px',
                          borderTop: '1px solid var(--border)',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: '13px', fontWeight: 600 }}>
                            RSS Fetch Proxy (Opt-in)
                          </div>
                          <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', lineHeight: 1.45 }}>
                            Fallback when an RSS/Atom feed blocks browser CORS. Stateless, zero-logging, SSRF-hardened, 15-min hashed cache — never stores feed items.
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={useRssProxy}
                          aria-label="Toggle opt-in RSS fetch proxy"
                          onClick={() => setUseRssProxy(!useRssProxy)}
                          style={{
                            width: '40px',
                            height: '22px',
                            borderRadius: '999px',
                            background: useRssProxy ? 'var(--accent)' : 'var(--bg-secondary)',
                            border: `1px solid ${useRssProxy ? 'var(--accent)' : 'var(--border-hover)'}`,
                            position: 'relative',
                            flexShrink: 0,
                            cursor: 'pointer',
                            transition: 'background 150ms ease, border-color 150ms ease',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              position: 'absolute',
                              top: '2px',
                              left: useRssProxy ? '20px' : '2px',
                              width: '16px',
                              height: '16px',
                              borderRadius: '50%',
                              background: useRssProxy ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                              transition: 'left 150ms ease',
                            }}
                          />
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              </>
            )}

            {tab === 'sync' && (
              <>
                <section>
                  <div style={sectionLabelStyle}>Sync Status & Diagnostics</div>
                  <div style={cardStyle}>
                    <div
                      style={{
                        padding: '12px 16px',
                        display: 'grid',
                        gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4, minmax(0, 1fr))',
                        gap: '12px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>Realtime</div>
                        <div
                          style={{
                            marginTop: '2px',
                            fontSize: '12px',
                            fontWeight: 600,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            color: isRealtimeConnected ? 'var(--green)' : 'var(--text-secondary)',
                          }}
                        >
                          <span
                            style={{
                              width: '7px',
                              height: '7px',
                              borderRadius: '50%',
                              background: isRealtimeConnected ? 'var(--green)' : '#f59e0b',
                            }}
                          />
                          <span>{isRealtimeConnected ? 'Connected' : 'Polling'}</span>
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>Cursor / Server</div>
                        <div
                          style={{
                            marginTop: '2px',
                            fontSize: '12px',
                            fontFamily: 'var(--font-mono)',
                            fontWeight: 600,
                            color:
                              serverLatestSeq !== null && syncCursor !== serverLatestSeq
                                ? '#f59e0b'
                                : 'var(--text-primary)',
                          }}
                        >
                          {syncCursor} / {serverLatestSeq ?? '—'}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>Queues (P / D / S)</div>
                        <div
                          style={{
                            marginTop: '2px',
                            fontSize: '12px',
                            fontFamily: 'var(--font-mono)',
                            fontWeight: 600,
                            color:
                              deferredDeltasCount > 0 || deadLetterCount > 0
                                ? '#f59e0b'
                                : 'var(--text-primary)',
                          }}
                        >
                          {pendingDeltasCount} / {deferredDeltasCount} / {deadLetterCount}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>Last synced</div>
                        <div
                          style={{
                            marginTop: '2px',
                            fontSize: '12px',
                            color: 'var(--text-secondary)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {lastSyncedAt ? new Date(lastSyncedAt).toLocaleTimeString() : 'Never'}
                        </div>
                      </div>
                    </div>
                    <div
                      style={{
                        padding: '8px 16px',
                        fontSize: '11px',
                        color: 'var(--text-muted)',
                      }}
                    >
                      Queues: Pending upload / Deferred (waiting on Vault unlock or base record) / Skipped.
                    </div>
                  </div>
                </section>

                <section>
                  <div style={sectionLabelStyle}>Actions & Device</div>
                  <div style={cardStyle}>
                    <div
                      style={{
                        padding: '14px 16px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '12px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '13px', fontWeight: 600 }}>Force Full Resync</div>
                        <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                          Re-push all local bookmarks, folders, tags, and purged tombstones to the relay.
                        </div>
                      </div>
                      <button
                        type="button"
                        style={secondaryBtnStyle}
                        disabled={isSyncing}
                        onClick={() => void performSync(true)}
                      >
                        <RefreshCw size={12} />
                        <span>{isSyncing ? 'Syncing...' : 'Resync'}</span>
                      </button>
                    </div>

                    <div
                      style={{
                        padding: '14px 16px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '12px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '13px', fontWeight: 600 }}>Full Re-pull from Server</div>
                        <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                          Reset local cursor to 0 and replay all remote deltas without losing newer local edits.
                        </div>
                      </div>
                      <button
                        type="button"
                        style={secondaryBtnStyle}
                        disabled={isSyncing}
                        onClick={() => void fullRepullFromServer()}
                      >
                        <RotateCcw size={12} />
                        <span>{isSyncing ? 'Pulling...' : 'Re-pull'}</span>
                      </button>
                    </div>

                    <div
                      style={{
                        padding: '14px 16px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '12px',
                        borderBottom: hasDemoBookmarks ? '1px solid var(--border)' : undefined,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '13px', fontWeight: 600 }}>Device ID</div>
                        <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                          Identifier stamped into Hybrid Logical Clocks on this browser.
                        </div>
                      </div>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          fontFamily: 'var(--font-mono)',
                          fontSize: '12px',
                          color: 'var(--text-secondary)',
                          wordBreak: 'break-all',
                        }}
                      >
                        <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: 'var(--green)' }} />
                        <span>{deviceId}</span>
                      </span>
                    </div>

                    {hasDemoBookmarks && (
                      <div
                        style={{
                          padding: '14px 16px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '12px',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: '13px', fontWeight: 600 }}>Demo Bookmarks</div>
                          <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                            Remove sample bookmarks without affecting your real library.
                          </div>
                        </div>
                        <button
                          type="button"
                          style={{ ...secondaryBtnStyle, color: '#f87171' }}
                          onClick={clearDemoData}
                        >
                          <Trash2 size={12} />
                          <span>Clear</span>
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              </>
            )}

            {tab === 'data' && (
              <>
                <section>
                  <div style={sectionLabelStyle}>Backups, Import & Export</div>
                  <Suspense fallback={<div style={{ padding: '16px', fontSize: '12.5px', color: 'var(--text-muted)' }}>Loading backup tools…</div>}>
                    <ExtensionManagerModal embedded />
                  </Suspense>
                </section>

                <section>
                  <div style={sectionLabelStyle}>Security & Audit</div>
                  <div style={cardStyle}>
                    <div
                      style={{
                        padding: '14px 16px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '12px',
                        borderBottom: '1px solid var(--border)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '13px', fontWeight: 600 }}>Local Audit Log</div>
                        <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                          Inspect sync, backup, export, and key-management events on this device.
                        </div>
                      </div>
                      <button type="button" style={secondaryBtnStyle} onClick={() => openModal('audit')}>
                        <Shield size={13} />
                        <span>Open Log</span>
                      </button>
                    </div>

                    <div
                      style={{
                        padding: '14px 16px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '12px',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '13px', fontWeight: 600 }}>Master Encryption Key</div>
                        <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                          View, back up, or import the 256-bit key that encrypts your library.
                        </div>
                      </div>
                      <button type="button" style={secondaryBtnStyle} onClick={() => openModal('key')}>
                        <Key size={13} />
                        <span>Manage Key</span>
                      </button>
                    </div>
                  </div>
                </section>
              </>
            )}

            {MOSAICS_ENABLED && tab === 'mosaics' && (
              <section>
                <div style={sectionLabelStyle}>Shared Mosaics</div>
                <MyMosaicsPanel />
              </section>
            )}

            {tab === 'shortcuts' && (
              <section>
                <div style={sectionLabelStyle}>Navigation</div>
                <div style={cardStyle}>
                  {[
                    { key: '/', desc: 'Focus bookmark search (or settings search)' },
                    { key: '⌘K / Ctrl+K', desc: 'Open Command Palette' },
                    { key: 'Esc', desc: 'Close active modal or dialog' },
                  ].map((s, idx, arr) => (
                    <div
                      key={s.key}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '8px',
                        padding: '13px 16px',
                        borderBottom: idx < arr.length - 1 ? '1px solid var(--border)' : undefined,
                        fontSize: '12.5px',
                      }}
                    >
                      <span style={{ color: 'var(--text-secondary)' }}>{s.desc}</span>
                      <kbd>{s.key}</kbd>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {tab === 'about' && (
              <>
                <section>
                  <div style={sectionLabelStyle}>Library Summary</div>
                  <div style={cardStyle}>
                    <div
                      style={{
                        padding: '14px 16px',
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                        gap: '12px',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '20px', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {bookmarkCount}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Bookmarks</div>
                      </div>
                      <div>
                        <div style={{ fontSize: '20px', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {collectionCount}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Folders</div>
                      </div>
                      <div>
                        <div style={{ fontSize: '20px', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {tagCount}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Tags</div>
                      </div>
                    </div>
                  </div>
                </section>

                <section>
                  <div style={sectionLabelStyle}>Theme Credits</div>
                  <div style={cardStyle}>
                    {[
                      { name: 'Catppuccin Mocha & Latte (MIT)', url: 'https://github.com/catppuccin/catppuccin', label: 'github.com/catppuccin/catppuccin' },
                      { name: 'Tokyo Night (MIT)', url: 'https://github.com/tokyo-night/tokyo-night-vscode-theme', label: 'github.com/tokyo-night/tokyo-night-vscode-theme' },
                      { name: 'Nord (MIT)', url: 'https://www.nordtheme.com', label: 'nordtheme.com' },
                      { name: 'Gruvbox Dark (MIT)', url: 'https://github.com/morhetz/gruvbox', label: 'github.com/morhetz/gruvbox' },
                      { name: 'Dracula (MIT)', url: 'https://draculatheme.com', label: 'draculatheme.com' },
                    ].map((themeCredit) => (
                      <div
                        key={themeCredit.name}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: '8px',
                          padding: '11px 16px',
                          borderBottom: '1px solid var(--border)',
                          fontSize: '12.5px',
                        }}
                      >
                        <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                          {themeCredit.name}
                        </span>
                        <a
                          href={themeCredit.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            color: 'var(--text-secondary)',
                            fontSize: '11.5px',
                            textDecoration: 'underline',
                            textUnderlineOffset: '2px',
                          }}
                        >
                          {themeCredit.label}
                        </a>
                      </div>
                    ))}
                    <div
                      style={{
                        padding: '10px 16px',
                        fontSize: '11px',
                        color: 'var(--text-muted)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '8px',
                      }}
                    >
                      <span>
                        Tessera is not affiliated with or endorsed by the authors of these themes.
                      </span>
                      <a
                        href="/THIRD_PARTY_NOTICES.md"
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          color: 'var(--text-secondary)',
                          fontSize: '11.5px',
                          textDecoration: 'underline',
                          textUnderlineOffset: '2px',
                        }}
                      >
                        Third-Party Notices (Fonts, Icons &amp; Themes)
                      </a>
                    </div>
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
