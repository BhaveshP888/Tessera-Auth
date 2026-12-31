import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Check, ExternalLink, Trash2, Plus, RefreshCw, Lock, Globe, Pencil } from 'lucide-react';
import { buildMosaicUrl, unsealMosaicOwnerMeta } from '@tessera/core';
import type { MosaicListItem, MosaicVisibility } from '@tessera/schemas';
import { getEngine, useLibraryStore } from '../store/useLibraryStore.js';
import { useAuthStore } from '../store/useAuthStore.js';
import { useUIStore } from '../store/useUIStore.js';
import { listMyMosaics, revokeMosaicApi, updateMosaicApi } from '../mosaics/api.js';
import { getMosaicOwnerMetaKey } from '../mosaics/owner-key.js';
import { EditMosaicModal, type EditMosaicTarget } from './EditMosaicModal.js';
import { confirmAction } from './ConfirmDialog.js';

interface HydratedMosaicItem {
  raw: MosaicListItem;
  title: string;
  shareKey: string | null;
  shareUrl: string | null;
  blockCount: number | null;
  isAnonymous: boolean | null;
  status: 'active' | 'expired' | 'revoked';
}

const formatShortDate = (iso: string): string => {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
};

export const MyMosaicsPanel: React.FC = () => {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const syncServerUrl = useLibraryStore((s) => s.syncServerUrl);
  const openCreateMosaicModal = useUIStore((s) => s.openCreateMosaicModal);
  const openModal = useUIStore((s) => s.openModal);

  const [items, setItems] = useState<HydratedMosaicItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [editingTarget, setEditingTarget] = useState<EditMosaicTarget | null>(null);

  const loadMosaics = useCallback(async () => {
    const token = getEngine().getAuthToken();
    const masterKeyBase64 = getEngine().getMasterKeyBase64();
    if (!isAuthenticated || !token) return;

    setIsLoading(true);
    setError('');
    try {
      const res = await listMyMosaics(syncServerUrl, token);
      if (!res.success) {
        setError(res.error);
        return;
      }

      const ownerKey = masterKeyBase64 ? getMosaicOwnerMetaKey(masterKeyBase64) : null;
      const now = Date.now();
      const hydrated: HydratedMosaicItem[] = res.data.map((raw) => {
        const isRevoked = Boolean(raw.revokedAt);
        const isExpired = Boolean(raw.expiresAt && Date.parse(raw.expiresAt) <= now);
        const status: HydratedMosaicItem['status'] = isRevoked
          ? 'revoked'
          : isExpired
            ? 'expired'
            : 'active';

        let title = isRevoked ? 'Revoked Mosaic' : 'Untitled Mosaic';
        let shareKey: string | null = null;
        let shareUrl: string | null = null;
        let blockCount: number | null = null;
        let isAnonymous: boolean | null = null;

        if (ownerKey && raw.ownerMetaCiphertext && raw.ownerMetaNonce) {
          const meta = unsealMosaicOwnerMeta(
            ownerKey,
            raw.id,
            raw.ownerMetaCiphertext,
            raw.ownerMetaNonce,
          );
          if (meta.success) {
            title = meta.data.title;
            shareKey = meta.data.shareKey;
            blockCount = meta.data.blockCount;
            isAnonymous = meta.data.isAnonymous;
            if (status === 'active') {
              shareUrl = buildMosaicUrl(window.location.origin, raw.id, meta.data.shareKey);
            }
          }
        }

        return { raw, title, shareKey, shareUrl, blockCount, isAnonymous, status };
      });
      setItems(hydrated);
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated, syncServerUrl]);

  useEffect(() => {
    void loadMosaics();
  }, [loadMosaics]);

  const handleCopy = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      setError('Could not copy link to clipboard.');
    }
  };

  const handleToggleVisibility = async (id: string, current: MosaicVisibility) => {
    const token = getEngine().getAuthToken();
    if (!token) return;
    const next: MosaicVisibility = current === 'public' ? 'private' : 'public';
    setTogglingId(id);
    setError('');
    try {
      const res = await updateMosaicApi(syncServerUrl, token, id, { visibility: next });
      if (!res.success) {
        setError(res.error);
        return;
      }
      setItems((prev) =>
        prev.map((item) =>
          item.raw.id === id
            ? { ...item, raw: { ...item.raw, visibility: res.data.visibility } }
            : item,
        ),
      );
    } finally {
      setTogglingId(null);
    }
  };

  const handleRevoke = async (id: string, title: string) => {
    const ok = await confirmAction({
      title: 'Revoke Mosaic',
      message: `Revoke "${title}"? Its encrypted content will be permanently wiped.`,
      confirmLabel: 'Revoke',
      destructive: true,
    });
    if (!ok) {
      return;
    }
    const token = getEngine().getAuthToken();
    if (!token) return;

    setRevokingId(id);
    setError('');
    try {
      const res = await revokeMosaicApi(syncServerUrl, token, id);
      if (!res.success) {
        setError(res.error);
        return;
      }
      await loadMosaics();
    } finally {
      setRevokingId(null);
    }
  };

  if (!isAuthenticated) {
    return (
      <div
        style={{
          padding: '20px',
          borderRadius: 'var(--radius-md)',
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          fontSize: '13px',
          color: 'var(--text-secondary)',
        }}
      >
        <span>Sign in to create and manage unlisted Mosaics.</span>
        <button
          type="button"
          onClick={() => openModal('auth')}
          style={{
            padding: '6px 12px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--accent)',
            color: 'var(--accent-contrast)',
            fontSize: '12px',
            fontWeight: 600,
          }}
        >
          Sign in
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
          Encrypted unlisted pages — titles and keys stay encrypted on the server.
        </span>
        <div style={{ display: 'flex', gap: '6px' }}>
          <button
            type="button"
            onClick={() => void loadMosaics()}
            disabled={isLoading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '5px 10px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface-hover)',
              border: '1px solid var(--border)',
              color: 'var(--text-primary)',
              fontSize: '12px',
            }}
          >
            <RefreshCw size={12} /> Refresh
          </button>
          <button
            type="button"
            onClick={() => openCreateMosaicModal(null)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '5px 10px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--accent)',
              color: 'var(--accent-contrast)',
              fontSize: '12px',
              fontWeight: 600,
            }}
          >
            <Plus size={12} /> New Mosaic
          </button>
        </div>
      </div>

      {error && (
        <div style={{ fontSize: '12px', color: 'var(--rose)' }}>{error}</div>
      )}

      {isLoading && items.length === 0 ? (
        <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '12.5px' }}>
          Loading Mosaics...
        </div>
      ) : items.length === 0 ? (
        <div
          style={{
            padding: '28px 20px',
            borderRadius: 'var(--radius-md)',
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            textAlign: 'center',
            color: 'var(--text-muted)',
            fontSize: '13px',
          }}
        >
          No Mosaics yet. Share a collection from the sidebar or click New Mosaic above.
        </div>
      ) : (
        <div
          style={{
            borderRadius: 'var(--radius-md)',
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            overflow: 'hidden',
          }}
        >
          {items.map((item, idx) => (
            <div
              key={item.raw.id}
              style={{
                padding: '12px 14px',
                borderBottom: idx < items.length - 1 ? '1px solid var(--border)' : undefined,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span
                    style={{
                      fontSize: '13px',
                      fontWeight: 600,
                      color: item.status === 'active' ? 'var(--text-primary)' : 'var(--text-muted)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {item.title}
                  </span>
                  <span
                    style={{
                      fontSize: '10px',
                      fontFamily: 'var(--font-mono)',
                      textTransform: 'uppercase',
                      padding: '1px 6px',
                      borderRadius: '999px',
                      background: 'var(--surface-active)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {item.status === 'active'
                      ? item.raw.visibility === 'public'
                        ? 'public'
                        : 'private'
                      : item.status}
                  </span>
                </div>
                <div style={{ fontSize: '11.5px', color: 'var(--text-muted)', marginTop: '2px' }}>
                  Created {formatShortDate(item.raw.createdAt)}
                  {item.raw.expiresAt ? ` · Expires ${formatShortDate(item.raw.expiresAt)}` : ' · Never expires'}
                  {item.blockCount !== null ? ` · ${item.blockCount} tiles` : ''}
                  {item.isAnonymous === false ? ' · Named' : item.isAnonymous === true ? ' · Anonymous' : ''}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                {item.status === 'active' && item.shareKey && (
                  <button
                    type="button"
                    onClick={() =>
                      setEditingTarget({
                        id: item.raw.id,
                        shareKey: item.shareKey!,
                        initialTitle: item.title,
                        initialVisibility: item.raw.visibility,
                      })
                    }
                    title="Edit Mosaic"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '5px 9px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface-active)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                      fontSize: '11.5px',
                    }}
                  >
                    <Pencil size={12} />
                    Edit
                  </button>
                )}
                {item.status === 'active' && (
                  <button
                    type="button"
                    disabled={togglingId === item.raw.id}
                    onClick={() => void handleToggleVisibility(item.raw.id, item.raw.visibility)}
                    title={
                      item.raw.visibility === 'public'
                        ? 'Switch to Private (only your account)'
                        : 'Switch to Public (anyone with link)'
                    }
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '5px 9px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface-active)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                      fontSize: '11.5px',
                      opacity: togglingId === item.raw.id ? 0.5 : 1,
                    }}
                  >
                    {item.raw.visibility === 'public' ? <Lock size={12} /> : <Globe size={12} />}
                    {item.raw.visibility === 'public' ? 'Make Private' : 'Make Public'}
                  </button>
                )}
                {item.shareUrl && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleCopy(item.raw.id, item.shareUrl!)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '5px 9px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-active)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-primary)',
                        fontSize: '11.5px',
                      }}
                    >
                      {copiedId === item.raw.id ? <Check size={12} /> : <Copy size={12} />}
                      {copiedId === item.raw.id ? 'Copied' : 'Copy'}
                    </button>
                    <a
                      href={item.shareUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open Mosaic"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '5px 7px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-active)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <ExternalLink size={12} />
                    </a>
                  </>
                )}
                {item.status !== 'revoked' && (
                  <button
                    type="button"
                    disabled={revokingId === item.raw.id}
                    onClick={() => void handleRevoke(item.raw.id, item.title)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '5px 9px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--rose-dim)',
                      border: '1px solid var(--border)',
                      color: 'var(--rose)',
                      fontSize: '11.5px',
                      opacity: revokingId === item.raw.id ? 0.5 : 1,
                    }}
                  >
                    <Trash2 size={12} />
                    Revoke
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {editingTarget && (
        <EditMosaicModal
          target={editingTarget}
          onClose={() => setEditingTarget(null)}
          onSaved={() => void loadMosaics()}
        />
      )}
    </div>
  );
};
