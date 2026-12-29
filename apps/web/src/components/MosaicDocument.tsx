import React, { useMemo } from 'react';
import { ArrowUpRight, Clock } from 'lucide-react';
import {
  formatMosaicOrdinal,
  getMosaicHostname,
  getMosaicMonogramGlyph,
  groupBlocksIntoSections,
  parseSafeMarkdown,
  type ResolvedMosaicBlock,
  type SafeBlockNode,
  type SafeInlineNode,
} from '@tessera/core';
import type { MosaicLayout, MosaicPayloadV1 } from '@tessera/schemas';
import {
  getMonogramColors,
  resolveMosaicAccent,
  resolveMosaicTheme,
  type MosaicAccentSwatch,
  type MosaicThemePreset,
} from '../mosaics/themes.js';

export interface MosaicDocumentProps {
  payload: MosaicPayloadV1;
  expiresAt?: string | null;
  preview?: boolean;
}

const formatDate = (iso: string): string => {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '';
  return new Date(parsed).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

const renderInline = (
  nodes: SafeInlineNode[],
  keyPrefix: string,
  accent: MosaicAccentSwatch,
): React.ReactNode[] =>
  nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      case 'bold':
        return (
          <strong key={key} style={{ fontWeight: 650, color: 'var(--text-primary)' }}>
            {renderInline(node.children, key, accent)}
          </strong>
        );
      case 'italic':
        return <em key={key}>{renderInline(node.children, key, accent)}</em>;
      case 'code':
        return (
          <code
            key={key}
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: '0.88em',
              padding: '1px 5px',
              borderRadius: '4px',
              background: 'var(--surface-active)',
              color: 'var(--text-primary)',
            }}
          >
            {node.code}
          </code>
        );
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer nofollow ugc"
            referrerPolicy="no-referrer"
            style={{
              color: 'var(--mosaic-accent-text)',
              textDecoration: 'underline',
              textUnderlineOffset: '2px',
            }}
          >
            {node.label}
          </a>
        );
    }
  });

const SafeMarkdown: React.FC<{
  source: string;
  accent: MosaicAccentSwatch;
  theme: MosaicThemePreset;
}> = ({ source, accent, theme }) => {
  const blocks = useMemo<SafeBlockNode[]>(() => parseSafeMarkdown(source), [source]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {blocks.map((block, idx) => {
        const key = `md-${idx}`;
        switch (block.type) {
          case 'heading': {
            const size = block.level === 1 ? '20px' : block.level === 2 ? '17px' : '15px';
            return (
              <div
                key={key}
                role="heading"
                aria-level={block.level + 1}
                style={{
                  fontSize: size,
                  fontFamily: theme.fontHeading,
                  fontWeight: 700,
                  letterSpacing: '-0.02em',
                  color: 'var(--text-primary)',
                  marginTop: idx > 0 ? '4px' : 0,
                }}
              >
                {renderInline(block.children, key, accent)}
              </div>
            );
          }
          case 'paragraph':
            return (
              <p
                key={key}
                style={{
                  fontSize: '14.5px',
                  lineHeight: 1.65,
                  color: 'var(--text-secondary)',
                }}
              >
                {renderInline(block.children, key, accent)}
              </p>
            );
          case 'blockquote':
            return (
              <blockquote
                key={key}
                style={{
                  borderLeft: `2px solid ${accent.color}`,
                  paddingLeft: '12px',
                  fontSize: '14px',
                  lineHeight: 1.6,
                  color: 'var(--text-secondary)',
                  fontStyle: 'italic',
                }}
              >
                {renderInline(block.children, key, accent)}
              </blockquote>
            );
          case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul';
            return (
              <Tag
                key={key}
                style={{
                  paddingLeft: '20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  fontSize: '14.5px',
                  lineHeight: 1.6,
                  color: 'var(--text-secondary)',
                }}
              >
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-${itemIdx}`}>
                    {renderInline(item, `${key}-${itemIdx}`, accent)}
                  </li>
                ))}
              </Tag>
            );
          }
          case 'codeblock':
            return (
              <pre
                key={key}
                style={{
                  padding: '12px 14px',
                  borderRadius: theme.radiusSm,
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  overflowX: 'auto',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '12.5px',
                  lineHeight: 1.55,
                  color: 'var(--text-primary)',
                }}
              >
                <code>{block.code}</code>
              </pre>
            );
          case 'hr':
            return (
              <hr
                key={key}
                style={{
                  border: 'none',
                  borderTop: '1px solid var(--border)',
                  margin: '4px 0',
                }}
              />
            );
        }
      })}
    </div>
  );
};

const renderLinkTile = (
  item: ResolvedMosaicBlock,
  layout: MosaicLayout,
  theme: MosaicThemePreset,
  accent: MosaicAccentSwatch,
  preview?: boolean,
) => {
  const { block, ordinal, isFeatured } = item;
  if (block.type !== 'link') return null;

  const host = getMosaicHostname(block.url);
  const glyph = getMosaicMonogramGlyph(host, block.title, block.icon);
  const monogramColors = getMonogramColors(theme, host);
  const badgeText = block.badge?.trim();

  const sharedLinkProps = preview
    ? { onClick: (e: React.MouseEvent) => e.preventDefault() }
    : {
        target: '_blank' as const,
        rel: 'noopener noreferrer nofollow ugc',
        referrerPolicy: 'no-referrer' as const,
      };

  // Compact layout: crisp one-line directory rows (notes intentionally hidden).
  if (layout === 'compact') {
    return (
      <a
        key={block.id}
        href={block.url}
        className="mosaic-tile"
        {...sharedLinkProps}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          padding: '9px 12px',
          borderRadius: theme.radiusSm,
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderLeft: isFeatured ? `3px solid ${accent.color}` : '1px solid var(--border)',
          textDecoration: 'none',
          color: 'inherit',
          minWidth: 0,
        }}
      >
        {ordinal !== null ? (
          <span
            style={{
              width: '24px',
              textAlign: 'center',
              fontSize: '11.5px',
              fontWeight: 700,
              fontFamily: 'var(--font-mono)',
              color: 'var(--mosaic-accent-text)',
              flexShrink: 0,
            }}
          >
            {formatMosaicOrdinal(ordinal)}
          </span>
        ) : (
          <span
            aria-hidden="true"
            style={{
              width: '24px',
              height: '24px',
              borderRadius: '5px',
              background: monogramColors.bg,
              color: monogramColors.fg,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '11.5px',
              fontWeight: 700,
              fontFamily: 'var(--font-mono)',
              flexShrink: 0,
            }}
          >
            {glyph}
          </span>
        )}
        <span
          style={{
            fontSize: '13.5px',
            fontWeight: 600,
            color: 'var(--text-primary)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            flex: 1,
            minWidth: 0,
          }}
        >
          {block.title}
        </span>
        {badgeText && (
          <span
            style={{
              fontSize: '9.5px',
              fontWeight: 700,
              fontFamily: 'var(--font-mono)',
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              padding: '2px 6px',
              borderRadius: '999px',
              background: 'var(--mosaic-accent-dim)',
              color: 'var(--mosaic-accent-text)',
              flexShrink: 0,
            }}
          >
            {badgeText}
          </span>
        )}
        <span
          style={{
            fontSize: '11.5px',
            fontFamily: 'var(--font-mono)',
            color: 'var(--text-muted)',
            flexShrink: 0,
            maxWidth: '160px',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {host}
        </span>
        <ArrowUpRight size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
      </a>
    );
  }

  // Grid layout: composed card mosaic with featured 2-col span and 2-line note clamp.
  if (layout === 'grid') {
    return (
      <a
        key={block.id}
        href={block.url}
        className={`mosaic-tile ${isFeatured ? 'mosaic-grid-featured' : ''}`}
        {...sharedLinkProps}
        style={{
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          padding: isFeatured ? '18px' : '15px',
          borderRadius: theme.radiusMd,
          background: 'var(--surface)',
          border: `1px solid ${isFeatured ? accent.color : 'var(--border)'}`,
          boxShadow: isFeatured ? `0 0 0 1px ${accent.dim}` : 'none',
          textDecoration: 'none',
          color: 'inherit',
          minWidth: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
            <div
              aria-hidden="true"
              style={{
                width: isFeatured ? '38px' : '32px',
                height: isFeatured ? '38px' : '32px',
                borderRadius: theme.radiusSm,
                background: monogramColors.bg,
                color: monogramColors.fg,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: isFeatured ? '16px' : '14px',
                fontWeight: 700,
                fontFamily: 'var(--font-mono)',
                flexShrink: 0,
              }}
            >
              {glyph}
            </div>
            {ordinal !== null && (
              <span
                style={{
                  fontSize: '10.5px',
                  fontWeight: 700,
                  fontFamily: 'var(--font-mono)',
                  padding: '2px 6px',
                  borderRadius: '4px',
                  background: 'var(--surface-active)',
                  color: 'var(--mosaic-accent-text)',
                  flexShrink: 0,
                }}
              >
                {formatMosaicOrdinal(ordinal)}
              </span>
            )}
            {badgeText && (
              <span
                style={{
                  fontSize: '9.5px',
                  fontWeight: 700,
                  fontFamily: 'var(--font-mono)',
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                  padding: '2px 7px',
                  borderRadius: '999px',
                  background: 'var(--mosaic-accent-dim)',
                  color: 'var(--mosaic-accent-text)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {badgeText}
              </span>
            )}
          </div>
          <ArrowUpRight size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
          <span
            style={{
              fontSize: isFeatured ? '17px' : '14.5px',
              fontFamily: isFeatured ? theme.fontHeading : theme.fontBody,
              fontWeight: 650,
              lineHeight: 1.32,
              color: 'var(--text-primary)',
              overflowWrap: 'anywhere',
            }}
          >
            {block.title}
          </span>
          <span
            style={{
              fontSize: '11.5px',
              fontFamily: 'var(--font-mono)',
              color: 'var(--text-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {host}
          </span>
        </div>

        {block.note && (
          <p
            style={{
              fontSize: '13px',
              lineHeight: 1.5,
              color: 'var(--text-secondary)',
              display: '-webkit-box',
              WebkitLineClamp: isFeatured ? 3 : 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            {block.note}
          </p>
        )}
      </a>
    );
  }

  // Default: editorial List layout.
  return (
    <a
      key={block.id}
      href={block.url}
      className="mosaic-tile"
      {...sharedLinkProps}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: '14px',
        padding: '16px',
        borderRadius: theme.radiusMd,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderLeft: isFeatured ? `3px solid ${accent.color}` : '1px solid var(--border)',
        textDecoration: 'none',
        color: 'inherit',
      }}
    >
      {ordinal !== null ? (
        <div
          aria-hidden="true"
          style={{
            width: '38px',
            height: '38px',
            borderRadius: theme.radiusSm,
            background: 'var(--mosaic-accent-dim)',
            color: 'var(--mosaic-accent-text)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '14px',
            fontWeight: 700,
            fontFamily: 'var(--font-mono)',
            flexShrink: 0,
          }}
        >
          {formatMosaicOrdinal(ordinal)}
        </div>
      ) : (
        <div
          aria-hidden="true"
          style={{
            width: '38px',
            height: '38px',
            borderRadius: theme.radiusSm,
            background: monogramColors.bg,
            color: monogramColors.fg,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '15px',
            fontWeight: 700,
            fontFamily: 'var(--font-mono)',
            flexShrink: 0,
          }}
        >
          {glyph}
        </div>
      )}

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 }}>
            <span
              style={{
                fontSize: isFeatured ? '16px' : '15px',
                fontWeight: 650,
                color: 'var(--text-primary)',
                lineHeight: 1.35,
                overflowWrap: 'anywhere',
              }}
            >
              {block.title}
            </span>
            {badgeText && (
              <span
                style={{
                  fontSize: '9.5px',
                  fontWeight: 700,
                  fontFamily: 'var(--font-mono)',
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                  padding: '2px 7px',
                  borderRadius: '999px',
                  background: 'var(--mosaic-accent-dim)',
                  color: 'var(--mosaic-accent-text)',
                  flexShrink: 0,
                }}
              >
                {badgeText}
              </span>
            )}
          </div>
          <ArrowUpRight size={15} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        </div>

        <span
          style={{
            fontSize: '12px',
            fontFamily: 'var(--font-mono)',
            color: 'var(--text-muted)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {host}
        </span>

        {block.note && (
          <p
            style={{
              marginTop: '4px',
              fontSize: '13.5px',
              lineHeight: 1.55,
              color: 'var(--text-secondary)',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
            }}
          >
            {block.note}
          </p>
        )}
      </div>
    </a>
  );
};

export const MosaicDocument: React.FC<MosaicDocumentProps> = ({
  payload,
  expiresAt,
  preview = false,
}) => {
  const theme = useMemo(() => resolveMosaicTheme(payload.look?.theme), [payload.look?.theme]);
  const accent = useMemo(
    () => resolveMosaicAccent(theme, payload.look?.accent),
    [theme, payload.look?.accent],
  );
  const sections = useMemo(
    () =>
      groupBlocksIntoSections({
        blocks: payload.blocks,
        sections: payload.sections,
        layout: payload.layout,
      }),
    [payload.blocks, payload.sections, payload.layout],
  );

  const linkCount = useMemo(
    () => payload.blocks.filter((b) => b.type === 'link').length,
    [payload.blocks],
  );

  const docStyle = {
    ...(theme.vars as Record<string, string>),
    '--mosaic-accent': accent.color,
    '--mosaic-accent-dim': accent.dim,
    '--mosaic-accent-light': accent.textLight,
    '--mosaic-accent-dark': accent.textDark,
    background: 'var(--bg)',
    color: 'var(--text-primary)',
    fontFamily: theme.fontBody,
    borderRadius: preview ? theme.radiusMd : 0,
    overflow: preview ? 'hidden' : undefined,
  } as React.CSSProperties;

  return (
    <div
      className="mosaic-document"
      data-mosaic-theme={theme.id}
      style={docStyle}
    >
      {/* Subtle CSS-only accent header band */}
      <div
        aria-hidden="true"
        style={{
          height: '4px',
          background: `linear-gradient(90deg, ${accent.color} 0%, ${accent.dim} 75%, transparent 100%)`,
        }}
      />

      <article
        style={{
          maxWidth: '760px',
          margin: '0 auto',
          padding: preview ? '28px 24px 36px' : '36px 20px 56px',
          display: 'flex',
          flexDirection: 'column',
          gap: '26px',
        }}
      >
        <header style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {payload.kicker?.trim() && (
            <div
              style={{
                fontSize: '11px',
                fontWeight: 700,
                fontFamily: 'var(--font-mono)',
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                color: 'var(--mosaic-accent-text)',
              }}
            >
              {payload.kicker.trim()}
            </div>
          )}

          <h1
            style={{
              fontSize: 'clamp(26px, 4.2vw, 38px)',
              fontFamily: theme.fontHeading,
              fontWeight: theme.id === 'paper' ? 700 : 750,
              letterSpacing: '-0.03em',
              lineHeight: 1.15,
              color: 'var(--text-primary)',
              overflowWrap: 'anywhere',
            }}
          >
            {payload.title}
          </h1>

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '8px',
              fontSize: '12.5px',
              color: 'var(--text-muted)',
            }}
          >
            <span>
              By{' '}
              <strong style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                {payload.authorDisplayName || 'Anonymous'}
              </strong>
            </span>
            <span>·</span>
            <span>{formatDate(payload.createdAt)}</span>
            <span>·</span>
            <span>
              {linkCount} {linkCount === 1 ? 'link' : 'links'}
            </span>
            {expiresAt && (
              <>
                <span>·</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <Clock size={12} />
                  Expires {formatDate(expiresAt)}
                </span>
              </>
            )}
          </div>

          {payload.intro?.trim() && (
            <div
              style={{
                marginTop: '6px',
                paddingBottom: '18px',
                borderBottom: '1px solid var(--border)',
              }}
            >
              <SafeMarkdown source={payload.intro} accent={accent} theme={theme} />
            </div>
          )}
        </header>

        {/* Sections */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '28px' }}>
          {sections.map((section) => (
            <section
              key={section.id}
              className="mosaic-section"
              style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
            >
              {(section.heading || section.description) && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '3px',
                    paddingBottom: '6px',
                    borderBottom: '1px solid var(--border)',
                  }}
                >
                  {section.heading && (
                    <h2
                      style={{
                        fontSize: theme.id === 'paper' ? '20px' : '16.5px',
                        fontFamily: theme.fontHeading,
                        fontWeight: 700,
                        letterSpacing: '-0.02em',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {section.heading}
                    </h2>
                  )}
                  {section.description && (
                    <p style={{ fontSize: '13px', color: 'var(--text-muted)', lineHeight: 1.45 }}>
                      {section.description}
                    </p>
                  )}
                </div>
              )}

              <div
                className={
                  section.layout === 'grid'
                    ? 'mosaic-grid-layout'
                    : section.layout === 'compact'
                      ? 'mosaic-compact-layout'
                      : 'mosaic-list-layout'
                }
              >
                {section.items.map((item) => {
                  if (item.block.type === 'markdown') {
                    return (
                      <div
                        key={item.block.id}
                        style={{ gridColumn: section.layout === 'grid' ? '1 / -1' : undefined }}
                      >
                        <SafeMarkdown source={item.block.body} accent={accent} theme={theme} />
                      </div>
                    );
                  }
                  return renderLinkTile(item, section.layout, theme, accent, preview);
                })}
              </div>
            </section>
          ))}
        </div>

        {payload.footerNote?.trim() && (
          <footer
            style={{
              marginTop: '8px',
              paddingTop: '16px',
              borderTop: '1px solid var(--border)',
              fontSize: '13px',
              fontStyle: 'italic',
              color: 'var(--text-muted)',
              lineHeight: 1.55,
            }}
          >
            {payload.footerNote.trim()}
          </footer>
        )}
      </article>
    </div>
  );
};
