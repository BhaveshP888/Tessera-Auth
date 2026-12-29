import type React from 'react';
import type { Bookmark } from '@tessera/schemas';

export const BOOKMARK_DRAG_MIME = 'application/x-tessera-bookmark-id';

/**
 * Transfers only the opaque bookmark ID during drag-and-drop so decrypted
 * Private Vault titles, URLs, and notes are never exposed to external apps.
 */
export function startBookmarkDrag(event: React.DragEvent, bookmark: Bookmark): void {
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData(BOOKMARK_DRAG_MIME, bookmark.id);
}

export function isBookmarkDragEvent(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes(BOOKMARK_DRAG_MIME);
}

export function getDraggedBookmarkId(dataTransfer: DataTransfer | null): string | null {
  if (!dataTransfer) return null;
  const id = dataTransfer.getData(BOOKMARK_DRAG_MIME).trim();
  return id || null;
}
