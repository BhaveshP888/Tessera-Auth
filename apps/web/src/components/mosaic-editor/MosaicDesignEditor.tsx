import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { MosaicLayout, MosaicPayloadV1 } from '@tessera/schemas';
import {
  MOSAIC_THEMES,
  resolveMosaicAccent,
  resolveMosaicTheme,
} from '../../mosaics/themes.js';
import { MosaicDocument } from '../MosaicDocument.js';

export interface MosaicDesignEditorProps {
  theme: string;
  accent: string;
  layout: MosaicLayout;
  kicker: string;
  footerNote: string;
  onChangeTheme: (themeId: string, defaultAccent: string) => void;
  onChangeAccent: (accentId: string) => void;
  onChangeLayout: (layout: MosaicLayout) => void;
  onChangeKicker: (kicker: string) => void;
  onChangeFooterNote: (footerNote: string) => void;
  previewPayload: MosaicPayloadV1;
  openPreviewUrl?: string | null;
}

const fieldStyle: React.CSSProperties = {
  width: '100%',
  padding: '7px 9px',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border)',
  color: 'var(--text-primary)',
  fontSize: '12.5px',
  outline: 'none',
};

const LAYOUT_OPTIONS: Array<{ id: MosaicLayout; label: string; hint: string }> = [
  { id: 'list', label: 'List', hint: 'Full notes visible' },
  { id: 'grid', label: 'Grid', hint: 'Notes clamp to 2 lines' },
  { id: 'compact', label: 'Compact', hint: 'Notes hidden (saved)' },
];

export const MosaicDesignEditor: React.FC<MosaicDesignEditorProps> = ({
  theme,
  accent,
  layout,
  kicker,
  footerNote,
  onChangeTheme,
  onChangeAccent,
  onChangeLayout,
  onChangeKicker,
  onChangeFooterNote,
  previewPayload,
  openPreviewUrl,
}) => {
  const activeTheme = resolveMosaicTheme(theme);
  const activeAccent = resolveMosaicAccent(activeTheme, accent);

  const previewWrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);

  // Measure preview container so we render the TRUE 760px desktop document scaled uniformly.
  useEffect(() => {
    const el = previewWrapRef.current;
    if (!el) return;
    const update = () => {
      const width = el.clientWidth;
      if (width > 0) {
        setScale(Math.min(1, width / 760));
      }
    };
    update();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Theme presets */}
      <div>
        <div
          style={{
            fontSize: '11px',
            fontWeight: 700,
            letterSpacing: '0.07em',
            textTransform: 'uppercase',
            color: 'var(--text-muted)',
            marginBottom: '8px',
          }}
        >
          Theme
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
          {MOSAIC_THEMES.map((preset) => {
            const isSelected = activeTheme.id === preset.id;
            const bg = preset.vars['--bg'] ?? 'var(--bg-secondary)';
            const surface = preset.vars['--surface'] ?? 'var(--surface)';
            const ink = preset.vars['--text-primary'] ?? 'var(--text-primary)';
            const swatch = preset.accents[0]?.color ?? '#8b5cf6';
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onChangeTheme(preset.id, preset.defaultAccent)}
                style={{
                  padding: '8px',
                  borderRadius: 'var(--radius-sm)',
                  border: `1.5px solid ${isSelected ? activeAccent.color : 'var(--border)'}`,
                  background: 'var(--bg-secondary)',
                  textAlign: 'left',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  cursor: 'pointer',
                }}
              >
                {/* Mini theme thumbnail */}
                <div
                  aria-hidden="true"
                  style={{
                    height: '42px',
                    borderRadius: '5px',
                    background: bg,
                    border: '1px solid var(--border)',
                    padding: '6px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <span style={{ width: '10px', height: '3px', borderRadius: '2px', background: swatch }} />
                    <span style={{ width: '24px', height: '4px', borderRadius: '2px', background: ink, opacity: 0.75 }} />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px' }}>
                    <span style={{ height: '14px', borderRadius: '3px', background: surface, border: '1px solid var(--border)' }} />
                    <span style={{ height: '14px', borderRadius: '3px', background: surface, border: '1px solid var(--border)' }} />
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: '12px', fontWeight: 650, color: 'var(--text-primary)' }}>
                    {preset.label}
                  </span>
                  <span style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                    {preset.modeLabel}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Accent swatches */}
      <div>
        <div
          style={{
            fontSize: '11px',
            fontWeight: 700,
            letterSpacing: '0.07em',
            textTransform: 'uppercase',
            color: 'var(--text-muted)',
            marginBottom: '8px',
          }}
        >
          Accent
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          {activeTheme.accents.map((swatch) => {
            const isSelected = activeAccent.id === swatch.id;
            return (
              <button
                key={swatch.id}
                type="button"
                onClick={() => onChangeAccent(swatch.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '5px 10px',
                  borderRadius: '999px',
                  background: isSelected ? 'var(--surface-active)' : 'var(--bg-secondary)',
                  border: `1.5px solid ${isSelected ? swatch.color : 'var(--border)'}`,
                  color: 'var(--text-primary)',
                  fontSize: '11.5px',
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: '12px',
                    height: '12px',
                    borderRadius: '50%',
                    background: swatch.color,
                  }}
                />
                {swatch.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Default layout */}
      <div>
        <div
          style={{
            fontSize: '11px',
            fontWeight: 700,
            letterSpacing: '0.07em',
            textTransform: 'uppercase',
            color: 'var(--text-muted)',
            marginBottom: '8px',
          }}
        >
          Default Layout
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
          {LAYOUT_OPTIONS.map((opt) => {
            const isSelected = layout === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeLayout(opt.id)}
                style={{
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-sm)',
                  border: `1.5px solid ${isSelected ? activeAccent.color : 'var(--border)'}`,
                  background: isSelected ? 'var(--surface-active)' : 'var(--bg-secondary)',
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <div style={{ fontSize: '12px', fontWeight: 650, color: 'var(--text-primary)' }}>
                  {opt.label}
                </div>
                <div style={{ fontSize: '10.5px', color: 'var(--text-muted)', marginTop: '2px' }}>
                  {opt.hint}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Kicker & Footer Note */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
        <div>
          <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, marginBottom: '4px' }}>
            Kicker <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(eyebrow)</span>
          </label>
          <input
            type="text"
            value={kicker}
            maxLength={64}
            onChange={(e) => onChangeKicker(e.target.value)}
            placeholder="TOP 10 · AI TOOLS 2026"
            style={fieldStyle}
          />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, marginBottom: '4px' }}>
            Footer note <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(optional)</span>
          </label>
          <input
            type="text"
            value={footerNote}
            maxLength={320}
            onChange={(e) => onChangeFooterNote(e.target.value)}
            placeholder="Updated quarterly."
            style={fieldStyle}
          />
        </div>
      </div>

      {/* Truthful scaled 760px live preview */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span
            style={{
              fontSize: '11px',
              fontWeight: 700,
              letterSpacing: '0.07em',
              textTransform: 'uppercase',
              color: 'var(--text-muted)',
            }}
          >
            Live Desktop Preview (760px scaled)
          </span>
          {openPreviewUrl && (
            <a
              href={openPreviewUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                fontSize: '11.5px',
                color: 'var(--text-secondary)',
                textDecoration: 'underline',
                textUnderlineOffset: '2px',
              }}
            >
              <ExternalLink size={11} /> Open full preview
            </a>
          )}
        </div>

        <div
          ref={previewWrapRef}
          style={{
            width: '100%',
            height: '320px',
            overflow: 'auto',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border)',
            background: activeTheme.vars['--bg'] ?? 'var(--bg)',
          }}
        >
          <div
            style={{
              width: '760px',
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
          >
            <MosaicDocument payload={previewPayload} preview />
          </div>
        </div>
      </div>
    </div>
  );
};
