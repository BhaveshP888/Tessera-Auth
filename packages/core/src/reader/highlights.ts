import type { Highlight } from '@tessera/schemas';

const DEFAULT_HIGHLIGHT_COLOR = '#fde68a';
const HIGHLIGHT_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

export interface AddHighlightInput {
  text: string;
  note?: string;
  color?: string;
  startOffset?: number;
  endOffset?: number;
  paragraphIndex?: number;
}

export interface UpdateHighlightInput {
  text?: string;
  note?: string;
  color?: string;
  startOffset?: number;
  endOffset?: number;
  paragraphIndex?: number;
}

function sanitizeNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

function sanitizeText(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}

export function createHighlightRecord(
  input: AddHighlightInput,
  now: Date = new Date(),
  id?: string,
): Highlight | null {
  const text = sanitizeText(input.text || '', 16_384);
  if (!text) return null;
  const timestamp = now.toISOString();
  const note = input.note !== undefined ? input.note.trim().slice(0, 4096) : undefined;
  const color =
    input.color && HIGHLIGHT_COLOR_REGEX.test(input.color)
      ? input.color
      : DEFAULT_HIGHLIGHT_COLOR;
  const startOffset = sanitizeNonNegativeInt(input.startOffset);
  const endOffset = sanitizeNonNegativeInt(input.endOffset);
  const paragraphIndex = sanitizeNonNegativeInt(input.paragraphIndex);

  return {
    id: id ?? crypto.randomUUID(),
    text,
    ...(note ? { note } : {}),
    color,
    ...(startOffset !== undefined ? { startOffset } : {}),
    ...(endOffset !== undefined ? { endOffset } : {}),
    ...(paragraphIndex !== undefined ? { paragraphIndex } : {}),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function addHighlightToList(
  highlights: readonly Highlight[] | undefined,
  input: AddHighlightInput,
  now: Date = new Date(),
): Highlight[] {
  const current = [...(highlights ?? [])];
  const record = createHighlightRecord(input, now);
  if (!record) return current;

  const isDuplicate = current.some(
    (existing) =>
      existing.text.trim().toLowerCase() === record.text.toLowerCase() &&
      existing.startOffset === record.startOffset &&
      existing.endOffset === record.endOffset &&
      existing.paragraphIndex === record.paragraphIndex,
  );
  if (isDuplicate) return current;
  return [...current, record];
}

export function updateHighlightInList(
  highlights: readonly Highlight[] | undefined,
  highlightId: string,
  updates: UpdateHighlightInput,
  now: Date = new Date(),
): Highlight[] {
  const current = [...(highlights ?? [])];
  const index = current.findIndex((item) => item.id === highlightId);
  if (index < 0) return current;

  const existing = current[index]!;
  const nextText =
    updates.text !== undefined
      ? sanitizeText(updates.text, 16_384)
      : existing.text;
  if (!nextText) return current;

  const next: Highlight = {
    ...existing,
    text: nextText,
    updatedAt: now.toISOString(),
  };

  if (updates.note !== undefined) {
    const note = updates.note.trim().slice(0, 4096);
    if (note) {
      next.note = note;
    } else {
      delete next.note;
    }
  }
  if (updates.color !== undefined && HIGHLIGHT_COLOR_REGEX.test(updates.color)) {
    next.color = updates.color;
  }
  if (updates.startOffset !== undefined) {
    const startOffset = sanitizeNonNegativeInt(updates.startOffset);
    if (startOffset !== undefined) next.startOffset = startOffset;
  }
  if (updates.endOffset !== undefined) {
    const endOffset = sanitizeNonNegativeInt(updates.endOffset);
    if (endOffset !== undefined) next.endOffset = endOffset;
  }
  if (updates.paragraphIndex !== undefined) {
    const paragraphIndex = sanitizeNonNegativeInt(updates.paragraphIndex);
    if (paragraphIndex !== undefined) next.paragraphIndex = paragraphIndex;
  }

  current[index] = next;
  return current;
}

export function removeHighlightFromList(
  highlights: readonly Highlight[] | undefined,
  highlightId: string,
): Highlight[] {
  return [...(highlights ?? [])].filter((item) => item.id !== highlightId);
}
