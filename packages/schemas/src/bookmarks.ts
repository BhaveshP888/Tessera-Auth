import { z } from 'zod';

/**
 * Represents the vector clock for multi-device sync.
 * Mapping of deviceId -> lamport counter.
 */
export const VectorClockSchema = z.record(z.string(), z.number().int().nonnegative());
export type VectorClock = z.infer<typeof VectorClockSchema>;

/**
 * Hybrid Logical Clock (HLC) stamp providing a deterministic total order across
 * devices even when wall clocks drift or multiple edits happen in the same ms.
 */
export const HlcTimestampSchema = z.object({
  physical: z.number().int().nonnegative(),
  logical: z.number().int().nonnegative(),
  deviceId: z.string().min(1),
});
export type HlcTimestamp = z.infer<typeof HlcTimestampSchema>;

/**
 * LWW-Element-Set entry for a single bookmark tag so tag removals survive sync.
 */
export const TagClockEntrySchema = z.object({
  active: z.boolean(),
  clock: HlcTimestampSchema,
});
export type TagClockEntry = z.infer<typeof TagClockEntrySchema>;

/**
 * Tag model schema.
 */
export const TagSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(64),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#0891b2'),
  icon: z.string().max(32).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  hlc: HlcTimestampSchema.optional(),
});
export type Tag = z.infer<typeof TagSchema>;

export const CollectionFolderKindSchema = z.enum(['bookmarks', 'feed']);
export type CollectionFolderKind = z.infer<typeof CollectionFolderKindSchema>;

/**
 * Collection / Folder model schema.
 */
export const CollectionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(128),
  description: z.string().max(512).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#1e3a5f'),
  icon: z.string().max(32).optional(),
  folderKind: CollectionFolderKindSchema.optional(),
  parentId: z.string().min(1).nullable().default(null),
  sortOrder: z.number().int().default(0),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  hlc: HlcTimestampSchema.optional(),
});
export type Collection = z.infer<typeof CollectionSchema>;

/**
 * Locally extracted reader-mode content stored with a bookmark.
 * This is captured on demand directly from the page origin and never via a
 * server-side reader proxy.
 */
export const ReaderContentSchema = z.object({
  title: z.string().max(512).default(''),
  excerpt: z.string().max(4096).default(''),
  byline: z.string().max(512).optional(),
  siteName: z.string().max(512).optional(),
  text: z.string().max(200_000).default(''),
  paragraphs: z.array(z.string().max(16_384)).max(2_000).default([]),
  wordCount: z.number().int().nonnegative().default(0),
  readingMinutes: z.number().int().nonnegative().default(0),
  capturedAt: z.string().datetime(),
});
export type ReaderContent = z.infer<typeof ReaderContentSchema>;

/**
 * A user highlight stored with a bookmark. Offsets are optional character
 * offsets within the saved reader text so highlights survive re-rendering.
 */
export const HighlightSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1).max(16_384),
  note: z.string().max(4096).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  startOffset: z.number().int().nonnegative().optional(),
  endOffset: z.number().int().nonnegative().optional(),
  paragraphIndex: z.number().int().nonnegative().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Highlight = z.infer<typeof HighlightSchema>;

const HttpUrlSchema = z
  .string()
  .url()
  .refine((val) => {
    try {
      const protocol = new URL(val).protocol;
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }, 'URL must use http:// or https://');

export const OptionalHttpUrlSchema = HttpUrlSchema.or(z.string().length(0));

/**
 * Offline archive snapshot of a bookmark's readable page content.
 */
export const ArchiveSnapshotSchema = z.object({
  archivedAt: z.string().datetime(),
  finalUrl: OptionalHttpUrlSchema.default(''),
  statusCode: z.number().int().optional(),
  contentType: z.string().max(256).optional(),
  title: z.string().max(512).default(''),
  excerpt: z.string().max(4096).default(''),
  text: z.string().max(200_000).default(''),
  paragraphs: z.array(z.string().max(16_384)).max(2_000).default([]),
  wordCount: z.number().int().nonnegative().default(0),
  readingMinutes: z.number().int().nonnegative().default(0),
});
export type ArchiveSnapshot = z.infer<typeof ArchiveSnapshotSchema>;

export const LinkHealthStatusSchema = z.enum([
  'unknown',
  'ok',
  'redirect',
  'broken',
  'unreachable',
]);
export type LinkHealthStatus = z.infer<typeof LinkHealthStatusSchema>;

/**
 * Result of a local link-health check.
 */
export const LinkHealthSchema = z.object({
  status: LinkHealthStatusSchema.default('unknown'),
  statusCode: z.number().int().optional(),
  finalUrl: z.string().optional(),
  checkedAt: z.string().datetime(),
  error: z.string().max(512).optional(),
  consecutiveFailures: z.number().int().nonnegative().default(0),
});
export type LinkHealth = z.infer<typeof LinkHealthSchema>;

/**
 * Pointer to an encrypted reader/archive blob stored in R2/S3 object storage.
 */
export const EncryptedBlobRefSchema = z.object({
  blobKey: z.string().min(1).max(256),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  byteLength: z.number().int().positive(),
  nonce: z.string().min(1).max(128),
});
export type EncryptedBlobRef = z.infer<typeof EncryptedBlobRefSchema>;

/**
 * Metadata for an encrypted SingleFile-like full-page HTML archive snapshot.
 * The encrypted binary payload lives in local IndexedDB ('tessera_archives_v1')
 * or R2 object storage, never inline inside CRDT sync deltas.
 */
export const FullArchiveMetaSchema = z.object({
  archivedAt: z.string().datetime(),
  finalUrl: OptionalHttpUrlSchema.default(''),
  title: z.string().max(512).default(''),
  byteLength: z.number().int().positive(),
  uncompressedBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  nonce: z.string().min(1).max(128),
  storage: z.enum(['local', 'r2']),
  blobKey: z.string().min(1).max(256).optional(),
  truncatedAssets: z.number().int().nonnegative().optional(),
  source: z.enum(['extension', 'upload', 'worker']),
  compression: z.enum(['gzip', 'none']),
});
export type FullArchiveMeta = z.infer<typeof FullArchiveMetaSchema>;

export const BookmarkKindSchema = z.enum(['link', 'image', 'pdf', 'note']);
export type BookmarkKind = z.infer<typeof BookmarkKindSchema>;

export const NoteTextFormatSchema = z.enum(['plain', 'markdown']);
export type NoteTextFormat = z.infer<typeof NoteTextFormatSchema>;

export const MAX_EMBEDDED_IMAGE_DATA_URI_LENGTH = 400_000;

export const SafeEmbeddedImageDataUriSchema = z
  .string()
  .max(MAX_EMBEDDED_IMAGE_DATA_URI_LENGTH)
  .regex(
    /^data:image\/(?:webp|jpeg|jpg|png|gif);base64,[A-Za-z0-9+/=]+$/,
    'Embedded image must be a base64 raster data URI (webp, jpeg, png, or gif)',
  );

/**
 * Core Bookmark entity object schema (without cross-field refinements so
 * Create/Update schemas can safely derive omit/partial shapes).
 */
const BookmarkObjectSchema = z.object({
  id: z.string().min(1),
  url: OptionalHttpUrlSchema.default(''),
  title: z.string().min(1).max(512),
  description: z.string().max(4096).default(''),
  notes: z.string().max(65536).default(''),
  faviconUrl: OptionalHttpUrlSchema.default(''),
  previewImageUrl: OptionalHttpUrlSchema.default(''),
  tags: z.array(z.string().min(1)).default([]),
  collectionId: z.string().min(1).nullable().default(null),
  isVault: z.boolean().default(false),
  isArchived: z.boolean().default(false),
  isFavorite: z.boolean().default(false),
  isPinned: z.boolean().default(false),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  deletedAt: z.string().datetime().nullable().default(null),
  versionClock: VectorClockSchema.default({}),
  fieldClocks: z.record(z.string(), HlcTimestampSchema).optional(),
  tagClocks: z.record(z.string(), TagClockEntrySchema).optional(),
  readerContent: ReaderContentSchema.optional(),
  highlights: z.array(HighlightSchema).optional(),
  archiveSnapshot: ArchiveSnapshotSchema.optional(),
  linkHealth: LinkHealthSchema.optional(),
  readerBlob: EncryptedBlobRefSchema.optional(),
  archiveBlob: EncryptedBlobRefSchema.optional(),
  fullArchive: FullArchiveMetaSchema.optional(),
  /** Optional rich bookmark subtype; omitted defaults to 'link' for full backward compatibility. */
  kind: BookmarkKindSchema.optional(),
  /** Note rendering format when kind === 'note'. */
  textFormat: NoteTextFormatSchema.optional(),
  /** Plain text or Markdown body when kind === 'note' (encrypted inside the sync delta). */
  noteBody: z.string().max(65_536).optional(),
  /** Compressed raster data URI for clipboard-pasted/uploaded images (E2EE inside sync delta). */
  embeddedImage: SafeEmbeddedImageDataUriSchema.optional(),
  /** Optional MIME type hint (e.g., image/webp, application/pdf). */
  mimeType: z.string().max(128).optional(),
});

/**
 * Core Bookmark entity schema with kind-aware URL validation.
 */
export const BookmarkSchema = BookmarkObjectSchema.superRefine((bookmark, ctx) => {
  const kind = bookmark.kind ?? 'link';
  if ((kind === 'link' || kind === 'pdf') && !bookmark.url) {
    ctx.addIssue({
      code: 'custom',
      path: ['url'],
      message: 'URL is required for link and PDF bookmarks',
    });
  }
  if (kind === 'image' && !bookmark.url && !bookmark.embeddedImage) {
    ctx.addIssue({
      code: 'custom',
      path: ['url'],
      message: 'Image bookmarks require an image URL or pasted image',
    });
  }
});
export type Bookmark = z.infer<typeof BookmarkSchema>;

/**
 * Payload schema for creating a new bookmark.
 */
export const CreateBookmarkInputSchema = BookmarkObjectSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  versionClock: true,
}).partial({
  url: true,
  description: true,
  notes: true,
  faviconUrl: true,
  previewImageUrl: true,
  tags: true,
  collectionId: true,
  isVault: true,
  isArchived: true,
  isFavorite: true,
  isPinned: true,
  readerContent: true,
  highlights: true,
  archiveSnapshot: true,
  linkHealth: true,
  kind: true,
  textFormat: true,
  noteBody: true,
  embeddedImage: true,
  mimeType: true,
});
export type CreateBookmarkInput = z.infer<typeof CreateBookmarkInputSchema>;

/**
 * Payload schema for updating an existing bookmark.
 */
export const UpdateBookmarkInputSchema = CreateBookmarkInputSchema.partial();
export type UpdateBookmarkInput = z.infer<typeof UpdateBookmarkInputSchema>;
