import React, { useState } from 'react';
import { GripVertical } from 'lucide-react';
import type { Bookmark } from '@tessera/schemas';
import { startBookmarkDrag } from '../utils/bookmark-drag.js';

export interface BookmarkDragHandleProps {
  bookmark: Bookmark;
  onDragStateChange?: (isDragging: boolean) => void;
  overlay?: boolean;
  style?: React.CSSProperties;
}

/**
 * Corner drag handle for moving a bookmark into a sidebar folder, tag, or section.
 * Keeps `cursor: grab` scoped strictly to the handle instead of the entire bookmark card.
 */
export const BookmarkDragHandle: React.FC<BookmarkDragHandleProps> = ({
  bookmark,
  onDragStateChange,
  overlay = false,
  style,
}) => {
  const [isHovered, setIsHovered] = useState(false);

  return (
    <span
      draggable
      role="button"
      tabIndex={-1}
      title="Drag to move to a folder or tag"
      aria-label={`Drag "${bookmark.title}"`}
      onDragStart={(e) => {
        e.stopPropagation();
        startBookmarkDrag(e, bookmark);
        const dragItem = e.currentTarget.closest<HTMLElement>('[data-bookmark-drag-item]');
        if (dragItem && typeof e.dataTransfer.setDragImage === 'function') {
          const rect = dragItem.getBoundingClientRect();
          const offsetX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
          const offsetY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
          e.dataTransfer.setDragImage(dragItem, offsetX, offsetY);
        }
        onDragStateChange?.(true);
      }}
      onDragEnd={(e) => {
        e.stopPropagation();
        onDragStateChange?.(false);
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: overlay ? '20px' : '16px',
        height: overlay ? '20px' : '18px',
        borderRadius: '4px',
        cursor: 'grab',
        flexShrink: 0,
        userSelect: 'none',
        touchAction: 'none',
        color: overlay
          ? '#f8fafc'
          : isHovered
            ? 'var(--text-primary)'
            : 'var(--text-muted)',
        background: overlay
          ? isHovered
            ? 'rgba(15, 23, 42, 0.85)'
            : 'rgba(15, 23, 42, 0.62)'
          : isHovered
            ? 'var(--surface-hover)'
            : 'transparent',
        opacity: overlay ? (isHovered ? 1 : 0.78) : isHovered ? 1 : 0.55,
        transition: 'opacity 0.12s ease, background-color 0.12s ease, color 0.12s ease',
        ...style,
      }}
    >
      <GripVertical size={13} />
    </span>
  );
};
