import React, { useState } from 'react';
import { GripVertical } from 'lucide-react';
import type { Bookmark } from '@tessera/schemas';
import { startBookmarkDrag } from '../utils/bookmark-drag.js';

export interface BookmarkDragHandleProps {
  bookmark: Bookmark;
  parentHovered?: boolean;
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
  parentHovered,
  onDragStateChange,
  overlay = false,
  style,
}) => {
  const [isHovered, setIsHovered] = useState(false);
  const isVisible = parentHovered === undefined || parentHovered || isHovered;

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
        width: overlay ? '26px' : '24px',
        height: overlay ? '26px' : '24px',
        margin: overlay ? undefined : '-3px -2px -3px -4px',
        borderRadius: '5px',
        cursor: 'grab',
        flexShrink: 0,
        userSelect: 'none',
        touchAction: 'none',
        color: overlay
          ? '#f8fafc'
          : isHovered
            ? 'var(--text-primary)'
            : 'var(--text-secondary)',
        background: overlay
          ? isHovered
            ? 'rgba(15, 23, 42, 0.9)'
            : 'rgba(15, 23, 42, 0.68)'
          : isHovered
            ? 'var(--surface-hover)'
            : 'transparent',
        opacity: isVisible ? (overlay ? (isHovered ? 1 : 0.88) : isHovered ? 1 : 0.72) : 0,
        pointerEvents: isVisible ? 'auto' : 'none',
        transition: 'opacity 0.14s ease, background-color 0.12s ease, color 0.12s ease',
        ...style,
      }}
    >
      <GripVertical size={15} />
    </span>
  );
};
