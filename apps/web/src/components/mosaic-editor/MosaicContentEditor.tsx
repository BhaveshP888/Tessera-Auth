import React, { useState } from 'react';
import { confirmChoice } from '../ConfirmDialog.js';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderPlus,
  Link as LinkIcon,
  Plus,
  Star,
  Trash2,
} from 'lucide-react';
import type { MosaicLayout } from '@tessera/schemas';
import {
  makeEmptyLinkBlock,
  makeEmptyMarkdownBlock,
  makeEmptySection,
  type MosaicDraftBlock,
  type MosaicDraftSection,
} from './types.js';

export interface MosaicContentEditorProps {
  sections: MosaicDraftSection[];
  onChange: (next: MosaicDraftSection[]) => void;
  defaultLayout: MosaicLayout;
  showBookmarkNotesControl?: boolean;
  includeAllNotes?: boolean;
  hasAnyOriginalNotes?: boolean;
  onToggleAllNotes?: (checked: boolean) => void;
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

const iconBtnStyle: React.CSSProperties = {
  padding: '4px',
  borderRadius: 'var(--radius-sm)',
  color: 'var(--text-muted)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

const LAYOUT_HINT: Record<MosaicLayout, string> = {
  list: 'Full notes visible.',
  grid: 'Notes clamp to 2 lines (still saved in payload).',
  compact: 'Notes hidden in compact rows (still saved in payload).',
};

export const MosaicContentEditor: React.FC<MosaicContentEditorProps> = ({
  sections,
  onChange,
  defaultLayout,
  showBookmarkNotesControl = false,
  includeAllNotes = false,
  hasAnyOriginalNotes = false,
  onToggleAllNotes,
}) => {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const updateSection = (id: string, patch: Partial<MosaicDraftSection>) => {
    onChange(sections.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const moveSection = (idx: number, delta: -1 | 1) => {
    const dest = idx + delta;
    if (dest < 0 || dest >= sections.length) return;
    const next = [...sections];
    const current = next[idx];
    const swap = next[dest];
    if (!current || !swap) return;
    next[idx] = swap;
    next[dest] = current;
    onChange(next);
  };

  const removeSection = (idx: number) => {
    const target = sections[idx];
    if (!target || sections.length <= 1) return;
    if (target.items.length > 0) {
      void (async () => {
        const choice = await confirmChoice({
          title: 'Delete Section',
          message: `"${target.heading || 'This section'}" has ${target.items.length} tile${
            target.items.length === 1 ? '' : 's'
          }. Move them into the adjacent section or delete them?`,
          primaryLabel: 'Move Tiles',
          secondaryLabel: 'Delete Tiles',
          destructiveSecondary: true,
        });
        if (choice === 'cancel') return;
        if (choice === 'primary') {
          const destIdx = idx > 0 ? idx - 1 : 1;
          const dest = sections[destIdx];
          if (!dest) return;
          const moved = target.items.map((item) => ({ ...item, sectionId: dest.id }));
          onChange(
            sections
              .map((s, i) => (i === destIdx ? { ...s, items: [...s.items, ...moved] } : s))
              .filter((_, i) => i !== idx),
          );
          return;
        }
        onChange(sections.filter((_, i) => i !== idx));
      })();
      return;
    }
    onChange(sections.filter((_, i) => i !== idx));
  };

  const updateBlock = (
    sectionId: string,
    blockId: string,
    patch: Partial<MosaicDraftBlock>,
  ) => {
    onChange(
      sections.map((s) =>
        s.id === sectionId
          ? { ...s, items: s.items.map((b) => (b.id === blockId ? { ...b, ...patch } : b)) }
          : s,
      ),
    );
  };

  const moveBlock = (sectionId: string, idx: number, delta: -1 | 1) => {
    onChange(
      sections.map((s) => {
        if (s.id !== sectionId) return s;
        const dest = idx + delta;
        if (dest < 0 || dest >= s.items.length) return s;
        const nextItems = [...s.items];
        const current = nextItems[idx];
        const swap = nextItems[dest];
        if (!current || !swap) return s;
        nextItems[idx] = swap;
        nextItems[dest] = current;
        return { ...s, items: nextItems };
      }),
    );
  };

  const removeBlock = (sectionId: string, blockId: string) => {
    onChange(
      sections.map((s) =>
        s.id === sectionId
          ? { ...s, items: s.items.filter((b) => b.id !== blockId) }
          : s,
      ),
    );
  };

  const addBlock = (sectionId: string, type: 'link' | 'markdown') => {
    const newBlock =
      type === 'link' ? makeEmptyLinkBlock(sectionId) : makeEmptyMarkdownBlock(sectionId);
    onChange(
      sections.map((s) =>
        s.id === sectionId ? { ...s, items: [...s.items, newBlock] } : s,
      ),
    );
  };

  const totalTiles = sections.reduce((sum, s) => sum + s.items.length, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Top toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px',
        }}
      >
        <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
          {sections.length} {sections.length === 1 ? 'section' : 'sections'} · {totalTiles}{' '}
          {totalTiles === 1 ? 'tile' : 'tiles'}
        </span>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {showBookmarkNotesControl && onToggleAllNotes && (
            <label
              title={
                hasAnyOriginalNotes
                  ? 'Copy saved bookmark notes into tiles'
                  : 'None of these bookmarks have saved notes'
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                fontSize: '11.5px',
                color: hasAnyOriginalNotes ? 'var(--text-secondary)' : 'var(--text-muted)',
                cursor: hasAnyOriginalNotes ? 'pointer' : 'not-allowed',
                opacity: hasAnyOriginalNotes ? 1 : 0.65,
              }}
            >
              <input
                type="checkbox"
                disabled={!hasAnyOriginalNotes}
                checked={includeAllNotes}
                onChange={(e) => onToggleAllNotes(e.target.checked)}
              />
              Include bookmark notes
            </label>
          )}
          <button
            type="button"
            onClick={() => onChange([...sections, makeEmptySection('')])}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '11.5px',
              padding: '4px 9px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface-active)',
              border: '1px solid var(--border)',
              color: 'var(--text-primary)',
            }}
          >
            <FolderPlus size={12} /> Add section
          </button>
        </div>
      </div>

      {/* Section groups */}
      {sections.map((section, sIdx) => {
        const isCollapsed = collapsed.has(section.id);
        const effectiveLayout = section.layout ?? defaultLayout;
        return (
          <div
            key={section.id}
            style={{
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border)',
              overflow: 'hidden',
            }}
          >
            {/* Section Header */}
            <div
              style={{
                padding: '9px 12px',
                borderBottom: isCollapsed ? undefined : '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                background: 'var(--surface)',
              }}
            >
              <button
                type="button"
                onClick={() => toggleCollapse(section.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '12px',
                  fontWeight: 650,
                  color: 'var(--text-primary)',
                  minWidth: 0,
                }}
              >
                {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {section.heading.trim() || `Section ${sIdx + 1}`}
                </span>
                <span style={{ fontSize: '11px', fontWeight: 400, color: 'var(--text-muted)' }}>
                  ({section.items.length})
                </span>
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                <button
                  type="button"
                  disabled={sIdx === 0}
                  onClick={() => moveSection(sIdx, -1)}
                  aria-label="Move section up"
                  style={{ ...iconBtnStyle, opacity: sIdx === 0 ? 0.3 : 1 }}
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  type="button"
                  disabled={sIdx === sections.length - 1}
                  onClick={() => moveSection(sIdx, 1)}
                  aria-label="Move section down"
                  style={{ ...iconBtnStyle, opacity: sIdx === sections.length - 1 ? 0.3 : 1 }}
                >
                  <ArrowDown size={13} />
                </button>
                {sections.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeSection(sIdx)}
                    aria-label="Delete section"
                    style={iconBtnStyle}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>

            {!isCollapsed && (
              <div style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {/* Section metadata & layout override */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  <input
                    type="text"
                    value={section.heading}
                    maxLength={120}
                    onChange={(e) => updateSection(section.id, { heading: e.target.value })}
                    placeholder="Section heading (optional)"
                    style={fieldStyle}
                  />
                  <input
                    type="text"
                    value={section.description}
                    maxLength={240}
                    onChange={(e) => updateSection(section.id, { description: e.target.value })}
                    placeholder="One-line description (optional)"
                    style={fieldStyle}
                  />
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                      Layout
                      <select
                        value={section.layout ?? ''}
                        onChange={(e) => {
                          const v = e.target.value;
                          updateSection(section.id, {
                            layout:
                              v === 'list' || v === 'grid' || v === 'compact' ? v : undefined,
                          });
                        }}
                        style={{
                          padding: '3px 7px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--surface)',
                          border: '1px solid var(--border)',
                          color: 'var(--text-primary)',
                          fontSize: '11.5px',
                        }}
                      >
                        <option value="">Default ({defaultLayout})</option>
                        <option value="list">List</option>
                        <option value="grid">Grid</option>
                        <option value="compact">Compact</option>
                      </select>
                    </label>

                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={section.numbered}
                        onChange={(e) => updateSection(section.id, { numbered: e.target.checked })}
                      />
                      Numbered
                    </label>
                  </div>

                  <span style={{ fontSize: '10.5px', color: 'var(--text-muted)' }}>
                    {LAYOUT_HINT[effectiveLayout]}
                  </span>
                </div>

                {/* Tiles in section */}
                {section.items.map((block, bIdx) => (
                  <div
                    key={block.id}
                    style={{
                      padding: '10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '7px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          fontSize: '10.5px',
                          fontFamily: 'var(--font-mono)',
                          color: 'var(--text-muted)',
                          textTransform: 'uppercase',
                        }}
                      >
                        {block.type === 'link' ? <LinkIcon size={11} /> : <FileText size={11} />}
                        {block.type} #{bIdx + 1}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                        {block.type === 'link' && block.originalNote && (
                          <label
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              fontSize: '10.5px',
                              color: 'var(--text-secondary)',
                              cursor: 'pointer',
                              marginRight: '4px',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={block.note === block.originalNote}
                              onChange={(e) =>
                                updateBlock(section.id, block.id, {
                                  note: e.target.checked ? block.originalNote ?? '' : '',
                                })
                              }
                            />
                            Keep note
                          </label>
                        )}
                        {block.type === 'link' && (
                          <button
                            type="button"
                            onClick={() =>
                              updateBlock(section.id, block.id, { featured: !block.featured })
                            }
                            title="Feature tile (spans 2 columns in grid / accent bar in list)"
                            style={{
                              ...iconBtnStyle,
                              color: block.featured ? '#f59e0b' : 'var(--text-muted)',
                            }}
                          >
                            <Star size={12} fill={block.featured ? '#f59e0b' : 'none'} />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={bIdx === 0}
                          onClick={() => moveBlock(section.id, bIdx, -1)}
                          aria-label="Move up"
                          style={{ ...iconBtnStyle, opacity: bIdx === 0 ? 0.3 : 1 }}
                        >
                          <ArrowUp size={12} />
                        </button>
                        <button
                          type="button"
                          disabled={bIdx === section.items.length - 1}
                          onClick={() => moveBlock(section.id, bIdx, 1)}
                          aria-label="Move down"
                          style={{ ...iconBtnStyle, opacity: bIdx === section.items.length - 1 ? 0.3 : 1 }}
                        >
                          <ArrowDown size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeBlock(section.id, block.id)}
                          aria-label="Remove tile"
                          style={iconBtnStyle}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>

                    {block.type === 'link' ? (
                      <>
                        <div style={{ display: 'grid', gridTemplateColumns: '64px 1fr 120px', gap: '6px' }}>
                          <input
                            type="text"
                            value={block.icon}
                            maxLength={16}
                            onChange={(e) =>
                              updateBlock(section.id, block.id, { icon: e.target.value })
                            }
                            placeholder="Icon"
                            title="Optional emoji or 1–2 letters overriding hostname monogram"
                            style={{ ...fieldStyle, textAlign: 'center' }}
                          />
                          <input
                            type="text"
                            value={block.title}
                            maxLength={240}
                            onChange={(e) =>
                              updateBlock(section.id, block.id, { title: e.target.value })
                            }
                            placeholder="Title"
                            style={fieldStyle}
                          />
                          <input
                            type="text"
                            value={block.badge}
                            maxLength={24}
                            onChange={(e) =>
                              updateBlock(section.id, block.id, { badge: e.target.value })
                            }
                            placeholder="Badge (TOP)"
                            title="Short chip shown uppercase (e.g. TOP PICK, FREE, #1)"
                            style={{ ...fieldStyle, fontSize: '11.5px', textTransform: 'uppercase' }}
                          />
                        </div>
                        <input
                          type="url"
                          value={block.url}
                          onChange={(e) =>
                            updateBlock(section.id, block.id, { url: e.target.value })
                          }
                          placeholder="https://example.com"
                          style={{ ...fieldStyle, fontFamily: 'var(--font-mono)', fontSize: '11.5px' }}
                        />
                        <input
                          type="text"
                          value={block.note}
                          maxLength={1000}
                          onChange={(e) =>
                            updateBlock(section.id, block.id, { note: e.target.value })
                          }
                          placeholder="Optional note"
                          style={fieldStyle}
                        />
                      </>
                    ) : (
                      <textarea
                        value={block.body}
                        maxLength={16000}
                        rows={3}
                        onChange={(e) =>
                          updateBlock(section.id, block.id, { body: e.target.value })
                        }
                        placeholder="Write Markdown commentary (headings, lists, bold, links)..."
                        style={{ ...fieldStyle, fontFamily: 'var(--font-mono)', fontSize: '11.5px', resize: 'vertical' }}
                      />
                    )}
                  </div>
                ))}

                {/* Per-section add tile row */}
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="button"
                    onClick={() => addBlock(section.id, 'link')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      fontSize: '11.5px',
                      padding: '4px 9px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <Plus size={12} /> Link
                  </button>
                  <button
                    type="button"
                    onClick={() => addBlock(section.id, 'markdown')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      fontSize: '11.5px',
                      padding: '4px 9px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <Plus size={12} /> Markdown
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
