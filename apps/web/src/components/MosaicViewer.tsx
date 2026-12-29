import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Clock,
  Lock,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import {
  parseSafeMarkdown,
  unsealMosaic,
  type SafeBlockNode,
  type SafeInlineNode,
} from '@tessera/core';
import { fetchPublicMosaic, readStoredAuthTokenForViewer } from '../mosaics/api.js';
import type { MosaicBlock, MosaicPayloadV1, MosaicVisibility } from '@tessera/schemas';

export interface MosaicViewerProps {
  mosaicId: string;
}

type ViewerState =
  | { kind: 'loading' }
  | {
      kind: 'ready';
      payload: MosaicPayloadV1;
      visibility: MosaicVisibility;
      expiresAt: string | null;
    }
  | { kind: 'error'; title: string; detail: string; showSignIn?: boolean };

const getHostname = (rawUrl: string): string => {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
};

const getMonogram = (hostname: string, title: string): string => {
  const source = (hostname || title || '?').trim();
  return (source[0] || '?').toUpperCase();
};

const formatDate = (iso: string): string => {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '';
  return new Date(parsed).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

const renderInline = (nodes: SafeInlineNode[], keyPrefix: string): React.ReactNode[] =>
  nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      case 'bold':
        return (
          <strong key={key} style={{ fontWeight: 650, color: 'var(--text-primary)' }}>
            {renderInline(node.children, key)}
          </strong>
        );
      case 'italic':
        return <em key={key}>{renderInline(node.children, key)}</em>;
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
              color: 'var(--accent-text)',
              textDecoration: 'underline',
              textUnderlineOffset: '2px',
            }}
          >
            {node.label}
          </a>
        );
    }
  });

const SafeMarkdown: React.FC<{ source: string }> = ({ source }) => {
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
                  fontWeight: 700,
                  letterSpacing: '-0.02em',
                  color: 'var(--text-primary)',
                  marginTop: idx > 0 ? '4px' : 0,
                }}
              >
                {renderInline(block.children, key)}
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
                {renderInline(block.children, key)}
              </p>
            );
          case 'blockquote':
            return (
              <blockquote
                key={key}
                style={{
                  borderLeft: '2px solid var(--border-hover)',
                  paddingLeft: '12px',
                  fontSize: '14px',
                  lineHeight: 1.6,
                  color: 'var(--text-secondary)',
                  fontStyle: 'italic',
                }}
              >
                {renderInline(block.children, key)}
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
                  <li key={`${key}-${itemIdx}`}>{renderInline(item, `${key}-${itemIdx}`)}</li>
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
                  borderRadius: 'var(--radius-sm)',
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

const renderBlock = (block: MosaicBlock) => {
  if (block.type === 'markdown') {
    return (
      <section
        key={block.id}
        style={{
          padding: '4px 2px',
        }}
      >
        <SafeMarkdown source={block.body} />
      </section>
    );
  }

  const host = getHostname(block.url);
  const monogram = getMonogram(host, block.title);

  return (
    <a
      key={block.id}
      href={block.url}
      target="_blank"
      rel="noopener noreferrer nofollow ugc"
      referrerPolicy="no-referrer"
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: '14px',
        padding: '16px',
        borderRadius: 'var(--radius-md)',
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        textDecoration: 'none',
        color: 'inherit',
        transition: 'border-color 0.14s ease, background-color 0.14s ease',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = 'var(--border-hover)';
        e.currentTarget.style.background = 'var(--surface-hover)';
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = 'var(--border)';
        e.currentTarget.style.background = 'var(--surface)';
      }}
    >
      {/* Deterministic local monogram — zero remote favicon requests */}
      <div
        aria-hidden="true"
        style={{
          width: '38px',
          height: '38px',
          borderRadius: 'var(--radius-sm)',
          background: 'var(--surface-active)',
          border: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: '15px',
          fontWeight: 700,
          fontFamily: 'var(--font-mono)',
          color: 'var(--text-primary)',
          flexShrink: 0,
        }}
      >
        {monogram}
      </div>

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <span
            style={{
              fontSize: '15px',
              fontWeight: 600,
              color: 'var(--text-primary)',
              lineHeight: 1.35,
              overflowWrap: 'anywhere',
            }}
          >
            {block.title}
          </span>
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

export const MosaicViewer: React.FC<MosaicViewerProps> = ({ mosaicId }) => {
  const [state, setState] = useState<ViewerState>({ kind: 'loading' });

  useEffect(() => {
    document.title = 'Shared Mosaic — Tessera';
    // Inject noindex meta tag defensively even when served without custom headers.
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow, noarchive';
    document.head.appendChild(meta);
    return () => {
      document.head.removeChild(meta);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const hashKey = window.location.hash;
      if (!hashKey || hashKey === '#') {
        setState({
          kind: 'error',
          title: 'Missing decryption key',
          detail:
            'This link is incomplete. Ask the sender for the full Mosaic URL including the # fragment.',
        });
        return;
      }

      let result = await fetchPublicMosaic(mosaicId);
      if (cancelled) return;

      // Only touch local auth token if the server confirms this Mosaic is private.
      if (result.status === 'private') {
        const ownerToken = await readStoredAuthTokenForViewer();
        if (ownerToken) {
          result = await fetchPublicMosaic(mosaicId, undefined, ownerToken);
          if (cancelled) return;
        }
      }

      if (result.status === 'private') {
        setState({
          kind: 'error',
          title: 'Private Mosaic',
          detail:
            'Only the creator’s logged-in Tessera account can view this Mosaic. Sign in to the owner account on this browser and reload.',
          showSignIn: true,
        });
        return;
      }

      if (result.status === 'not_found') {
        setState({
          kind: 'error',
          title: 'Mosaic not found',
          detail: 'This link does not exist or may have been typed incorrectly.',
        });
        return;
      }
      if (result.status === 'gone') {
        setState({
          kind: 'error',
          title: result.reason === 'expired' ? 'This Mosaic has expired' : 'This Mosaic was revoked',
          detail:
            result.reason === 'expired'
              ? 'The creator set an expiration date and its encrypted data has been removed.'
              : 'The creator revoked this link and wiped its encrypted data from Tessera.',
        });
        return;
      }
      if (result.status === 'rate_limited') {
        setState({
          kind: 'error',
          title: 'Too many requests',
          detail: 'Please wait a minute and reload this page.',
        });
        return;
      }
      if (result.status === 'error') {
        setState({
          kind: 'error',
          title: 'Unable to load Mosaic',
          detail: result.message,
        });
        return;
      }

      const unsealed = unsealMosaic(
        result.data.id,
        hashKey,
        result.data.ciphertext,
        result.data.nonce,
      );
      if (!unsealed.success) {
        setState({
          kind: 'error',
          title: 'Could not decrypt Mosaic',
          detail: unsealed.error,
        });
        return;
      }

      setState({
        kind: 'ready',
        payload: unsealed.data,
        visibility: result.data.visibility,
        expiresAt: result.data.expiresAt,
      });
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [mosaicId]);

  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'var(--bg)',
        color: 'var(--text-primary)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Top minimal chrome */}
      <header
        style={{
          borderBottom: '1px solid var(--border)',
          background: 'var(--bg-secondary)',
          padding: '12px 20px',
        }}
      >
        <div
          style={{
            maxWidth: '760px',
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <a
            href="/"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              textDecoration: 'none',
              color: 'var(--text-primary)',
              fontWeight: 700,
              fontSize: '14px',
              letterSpacing: '-0.02em',
            }}
          >
            <img
              src="/favicon.svg"
              alt=""
              width={22}
              height={22}
              style={{ width: '22px', height: '22px', borderRadius: '5px', display: 'block' }}
            />
            <span>Tessera Mosaic</span>
          </a>

          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
              color: 'var(--text-muted)',
              padding: '3px 8px',
              borderRadius: '999px',
              background: 'var(--surface)',
              border: '1px solid var(--border)',
            }}
          >
            <Lock size={11} />
            <span>
              {state.kind === 'ready' && state.visibility === 'private'
                ? 'Private · Only You'
                : 'E2EE · Unlisted'}
            </span>
          </span>
        </div>
      </header>

      <main
        style={{
          flex: 1,
          width: '100%',
          maxWidth: '760px',
          margin: '0 auto',
          padding: '36px 20px 56px 20px',
        }}
      >
        {state.kind === 'loading' && (
          <div
            style={{
              padding: '48px 20px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: '13.5px',
            }}
          >
            Decrypting Mosaic locally in your browser...
          </div>
        )}

        {state.kind === 'error' && (
          <div
            style={{
              padding: '32px 24px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: '10px',
            }}
          >
            <AlertCircle size={28} style={{ color: 'var(--text-muted)' }} />
            <h1 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text-primary)' }}>
              {state.title}
            </h1>
            <p style={{ fontSize: '13.5px', color: 'var(--text-secondary)', maxWidth: '460px' }}>
              {state.detail}
            </p>
            {state.showSignIn && (
              <a
                href="/"
                style={{
                  marginTop: '6px',
                  padding: '7px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                Open Tessera to Sign In
              </a>
            )}
          </div>
        )}

        {state.kind === 'ready' && (
          <article style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <header style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <h1
                style={{
                  fontSize: 'clamp(26px, 4vw, 34px)',
                  fontWeight: 750,
                  letterSpacing: '-0.03em',
                  lineHeight: 1.18,
                  color: 'var(--text-primary)',
                  overflowWrap: 'anywhere',
                }}
              >
                {state.payload.title}
              </h1>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: '10px',
                  fontSize: '12.5px',
                  color: 'var(--text-muted)',
                }}
              >
                <span>
                  A Mosaic by{' '}
                  <strong style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                    {state.payload.authorDisplayName || 'Anonymous'}
                  </strong>
                </span>
                <span>·</span>
                <span>{formatDate(state.payload.createdAt)}</span>
                <span>·</span>
                <span>
                  {state.payload.blocks.length}{' '}
                  {state.payload.blocks.length === 1 ? 'tile' : 'tiles'}
                </span>
                {state.expiresAt && (
                  <>
                    <span>·</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <Clock size={12} />
                      Expires {formatDate(state.expiresAt)}
                    </span>
                  </>
                )}
              </div>

              {state.payload.intro && (
                <div
                  style={{
                    marginTop: '6px',
                    paddingBottom: '18px',
                    borderBottom: '1px solid var(--border)',
                  }}
                >
                  <SafeMarkdown source={state.payload.intro} />
                </div>
              )}
            </header>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {state.payload.blocks.map(renderBlock)}
            </div>
          </article>
        )}
      </main>

      <footer
        style={{
          borderTop: '1px solid var(--border)',
          padding: '20px',
          background: 'var(--bg-secondary)',
        }}
      >
        <div
          style={{
            maxWidth: '760px',
            margin: '0 auto',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            fontSize: '12px',
            color: 'var(--text-muted)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <ShieldCheck size={14} />
            Decrypted locally. No trackers, no remote favicons, not indexed by search engines.
          </span>
          <a
            href="/"
            style={{
              color: 'var(--text-secondary)',
              textDecoration: 'underline',
              textUnderlineOffset: '2px',
              fontWeight: 500,
            }}
          >
            Create your own Mosaic on Tessera
          </a>
        </div>
      </footer>
    </div>
  );
};
