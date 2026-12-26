import React, { useEffect, useState } from 'react';
import {
  X,
  Palette,
  Download,
  RefreshCw,
  Keyboard,
  LayoutGrid,
  Image as ImageIcon,
  List as ListIcon,
  Table2,
  Shield,
  Check,
  Trash2,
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

type SettingsTab = 'appearance' | 'data' | 'sync' | 'shortcuts';

const cardStyle: React.CSSProperties = {
  padding: '14px',
  borderRadius: 'var(--radius-md)',
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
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

  const syncServerUrl = useLibraryStore((s) => s.syncServerUrl);
  const setSyncServerUrl = useLibraryStore((s) => s.setSyncServerUrl);
  const performSync = useLibraryStore((s) => s.performSync);
  const isSyncing = useLibraryStore((s) => s.isSyncing);
  const deviceId = useLibraryStore((s) => s.deviceId);
  const hasDemoBookmarks = useLibraryStore((s) =>
    s.bookmarks.some((b) => b.id.startsWith(DEMO_BOOKMARK_PREFIX)),
  );
  const clearDemoData = useLibraryStore((s) => s.clearDemoData);

  const [tab, setTab] = useState<SettingsTab>('appearance');
  const [serverDraft, setServerDraft] = useState(syncServerUrl);
  const [savedServerNote, setSavedServerNote] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setServerDraft(syncServerUrl);
    setSavedServerNote('');
    preloadAllFontPreviews();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, syncServerUrl, closeModal]);

  if (!isOpen) return null;

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'appearance', label: 'Appearance', icon: <Palette size={13} /> },
    { id: 'data', label: 'Import / Export', icon: <Download size={13} /> },
    { id: 'sync', label: 'Sync & Server', icon: <RefreshCw size={13} /> },
    { id: 'shortcuts', label: 'Shortcuts', icon: <Keyboard size={13} /> },
  ];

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
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        className="animate-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '580px',
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 'var(--radius-lg)',
          background: 'var(--bg-secondary)',
          border: '1px solid var(--border-hover)',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <div>
            <h2 style={{ fontSize: '15.5px', fontWeight: 700, color: 'var(--text-primary)' }}>
              Settings
            </h2>
            <p style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
              Appearance, themes, imports/exports, and local preferences
            </p>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="Close Settings"
            style={{ padding: '5px', color: 'var(--text-muted)' }}
          >
            <X size={17} />
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            gap: '4px',
            padding: '8px 20px',
            borderBottom: '1px solid var(--border)',
            overflowX: 'auto',
          }}
        >
          {tabs.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 11px',
                  borderRadius: 'var(--radius-sm)',
                  background: active ? 'var(--surface-active)' : 'transparent',
                  color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  fontSize: '12px',
                  fontWeight: active ? 600 : 500,
                  whiteSpace: 'nowrap',
                }}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div
          style={{
            padding: '18px 20px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          {tab === 'appearance' && (
            <>
              <div style={cardStyle}>
                <div style={{ fontSize: '12.5px', fontWeight: 600 }}>Theme</div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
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

              <div style={cardStyle}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' }}>
                  <div style={{ fontSize: '12.5px', fontWeight: 600 }}>Font</div>
                  <div style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>
                    Self-hosted & offline-ready
                  </div>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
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

                <div
                  style={{
                    height: '1px',
                    background: 'var(--border)',
                    margin: '2px 0',
                  }}
                />

                <div style={{ fontSize: '12px', fontWeight: 600 }}>Monospace Font</div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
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

              <div style={cardStyle}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div>
                    <div style={{ fontSize: '12.5px', fontWeight: 600 }}>Default Layout</div>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      Choose how bookmarks are displayed across views
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '6px' }}>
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
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingTop: '10px',
                    borderTop: '1px solid var(--border)',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '12.5px', fontWeight: 600 }}>Preview Images</div>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      Show Open Graph cover images on bookmark cards
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={showPreviewImages}
                    onClick={() => setShowPreviewImages(!showPreviewImages)}
                    style={{
                      ...secondaryBtnStyle,
                      background: showPreviewImages ? 'var(--accent)' : 'var(--bg-secondary)',
                      color: showPreviewImages ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                    }}
                  >
                    {showPreviewImages ? 'Shown' : 'Hidden'}
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === 'data' && (
            <div style={cardStyle}>
              <div style={{ fontSize: '12.5px', fontWeight: 600 }}>Import & Export Bookmarks</div>
              <p style={{ fontSize: '11.5px', color: 'var(--text-muted)', lineHeight: 1.45 }}>
                Import nested HTML bookmarks (Chrome, Firefox, Safari, Arc, Edge), Raindrop.io CSV, or Pocket exports — or export your library to HTML or Markdown.
              </p>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  style={{
                    ...secondaryBtnStyle,
                    background: 'var(--accent)',
                    color: 'var(--accent-contrast)',
                  }}
                  onClick={() => openModal('extension')}
                >
                  <Download size={13} />
                  <span>Open Importer / Exporter</span>
                </button>
                <button type="button" style={secondaryBtnStyle} onClick={() => openModal('audit')}>
                  <Shield size={13} />
                  <span>View Local Audit Log</span>
                </button>
              </div>
            </div>
          )}

          {tab === 'sync' && (
            <div style={cardStyle}>
              <div style={{ fontSize: '12.5px', fontWeight: 600 }}>Zero-Knowledge Sync Relay</div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="url"
                  value={serverDraft}
                  onChange={(e) => setServerDraft(e.target.value)}
                  placeholder="https://tessera-auth.onrender.com"
                  style={{
                    flex: 1,
                    padding: '7px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-primary)',
                    fontSize: '12px',
                    fontFamily: 'var(--font-mono)',
                  }}
                />
                <button
                  type="button"
                  style={secondaryBtnStyle}
                  onClick={() => {
                    setSyncServerUrl(serverDraft.trim());
                    setSavedServerNote('Saved relay URL.');
                  }}
                >
                  Save
                </button>
              </div>
              {savedServerNote && (
                <div style={{ fontSize: '11px', color: 'var(--green)' }}>{savedServerNote}</div>
              )}
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', paddingTop: '6px' }}>
                <button
                  type="button"
                  style={secondaryBtnStyle}
                  disabled={isSyncing}
                  onClick={() => void performSync(true)}
                >
                  <RefreshCw size={12} />
                  <span>{isSyncing ? 'Syncing...' : 'Force Full Resync'}</span>
                </button>
                {hasDemoBookmarks && (
                  <button
                    type="button"
                    style={{ ...secondaryBtnStyle, color: '#f87171' }}
                    onClick={clearDemoData}
                  >
                    <Trash2 size={12} />
                    <span>Clear Demo Bookmarks</span>
                  </button>
                )}
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  paddingTop: '10px',
                  marginTop: '4px',
                  borderTop: '1px solid var(--border)',
                  fontSize: '11.5px',
                  color: 'var(--text-muted)',
                }}
              >
                <span>Device ID</span>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontFamily: 'var(--font-mono)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--green)' }} />
                  <span>{deviceId}</span>
                </span>
              </div>
            </div>
          )}

          {tab === 'shortcuts' && (
            <div style={cardStyle}>
              <div style={{ fontSize: '12.5px', fontWeight: 600 }}>Keyboard Shortcuts</div>
              {[
                { key: '/', desc: 'Focus bookmark search' },
                { key: '⌘K / Ctrl+K', desc: 'Open Command Palette' },
                { key: 'Esc', desc: 'Close active modal or dialog' },
              ].map((s) => (
                <div
                  key={s.key}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '6px 0',
                    borderBottom: '1px solid var(--border)',
                    fontSize: '12px',
                  }}
                >
                  <span style={{ color: 'var(--text-secondary)' }}>{s.desc}</span>
                  <kbd>{s.key}</kbd>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
