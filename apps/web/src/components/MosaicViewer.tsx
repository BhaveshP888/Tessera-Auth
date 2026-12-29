import React, { useEffect, useState } from 'react';
import { Lock, ShieldCheck, AlertCircle } from 'lucide-react';
import { unsealMosaic } from '@tessera/core';
import type { MosaicPayloadV1, MosaicVisibility } from '@tessera/schemas';
import { fetchPublicMosaic, readStoredAuthTokenForViewer } from '../mosaics/api.js';
import { resolveMosaicTheme } from '../mosaics/themes.js';
import { MosaicDocument } from './MosaicDocument.js';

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

export const MosaicViewer: React.FC<MosaicViewerProps> = ({ mosaicId }) => {
  const [state, setState] = useState<ViewerState>({ kind: 'loading' });

  useEffect(() => {
    document.title = 'Shared Mosaic — Tessera';
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow, noarchive';
    document.head.appendChild(meta);
    return () => {
      document.head.removeChild(meta);
    };
  }, []);

  useEffect(() => {
    if (state.kind === 'ready' && state.payload.title) {
      document.title = `${state.payload.title} — Tessera Mosaic`;
    }
  }, [state]);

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

  const theme =
    state.kind === 'ready' ? resolveMosaicTheme(state.payload.look?.theme) : null;
  const pageVars = (theme?.vars ?? {}) as React.CSSProperties;

  return (
    <div
      style={{
        ...pageVars,
        minHeight: '100vh',
        background: 'var(--bg)',
        color: 'var(--text-primary)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <header
        className="mosaic-viewer-chrome"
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

      <main style={{ flex: 1 }}>
        {state.kind === 'loading' && (
          <div
            style={{
              padding: '72px 20px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: '13.5px',
            }}
          >
            Decrypting Mosaic locally in your browser...
          </div>
        )}

        {state.kind === 'error' && (
          <div style={{ maxWidth: '760px', margin: '0 auto', padding: '48px 20px' }}>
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
          </div>
        )}

        {state.kind === 'ready' && (
          <MosaicDocument payload={state.payload} expiresAt={state.expiresAt} />
        )}
      </main>

      <footer
        className="mosaic-viewer-chrome"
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
