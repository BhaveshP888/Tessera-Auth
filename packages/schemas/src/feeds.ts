import { z } from 'zod';
import { HlcTimestampSchema, OptionalHttpUrlSchema } from './bookmarks.js';

export const FEED_SOURCE_ID_PREFIX = 'fs-';
export const FEED_GLOBAL_MAX_CACHED_ITEMS = 5_000;
export const FEED_MAX_READ_KEYS = 250;
export const FEED_MAX_XML_BYTES = 1_500_000;
export const FEED_MAX_RAW_ITEMS_PER_PARSE = 500;
export const FEED_MAX_EXCERPT_LENGTH = 600;

export const FeedRetentionDaysSchema = z.union([z.literal(7), z.literal(15), z.literal(30)]);
export type FeedRetentionDays = z.infer<typeof FeedRetentionDaysSchema>;

export const FeedMaxItemsSchema = z.union([z.literal(50), z.literal(100), z.literal(250)]);
export type FeedMaxItems = z.infer<typeof FeedMaxItemsSchema>;

export const FeedHttpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .url()
  .refine((val) => {
    try {
      const protocol = new URL(val).protocol;
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Feed URL must use http:// or https://');

/**
 * E2EE-synced RSS/Atom feed subscription record.
 * NOTE: Polling metadata (`lastFetchedAt`, `etag`, `lastModified`, `lastError`)
 * is intentionally excluded so refreshes never generate sync deltas.
 */
export const FeedSourceSchema = z.object({
  id: z.string().min(1).max(128),
  url: FeedHttpUrlSchema,
  title: z.string().trim().min(1).max(128),
  siteUrl: OptionalHttpUrlSchema.default(''),
  folderId: z.string().min(1).nullable().default(null),
  enabled: z.boolean().default(true),
  retentionDays: FeedRetentionDaysSchema.default(30),
  maxItems: FeedMaxItemsSchema.default(100),
  readEntryKeys: z.array(z.string().min(1).max(64)).max(FEED_MAX_READ_KEYS).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  hlc: HlcTimestampSchema.optional(),
});
export type FeedSource = z.infer<typeof FeedSourceSchema>;

export const CreateFeedSourceInputSchema = z.object({
  url: FeedHttpUrlSchema,
  title: z.string().trim().min(1).max(128).optional(),
  siteUrl: OptionalHttpUrlSchema.optional(),
  folderId: z.string().min(1).nullable().optional(),
  enabled: z.boolean().optional(),
  retentionDays: FeedRetentionDaysSchema.optional(),
  maxItems: FeedMaxItemsSchema.optional(),
});
export type CreateFeedSourceInput = z.infer<typeof CreateFeedSourceInputSchema>;

/**
 * Local-only cached RSS/Atom article stored in IndexedDB (`tessera_rss_v1`).
 * Never stored in Postgres and never emitted in E2EE sync deltas.
 */
export const CachedFeedItemSchema = z.object({
  entryKey: z.string().min(1).max(64),
  feedId: z.string().min(1).max(128),
  title: z.string().min(1).max(512),
  url: FeedHttpUrlSchema,
  excerpt: z.string().max(FEED_MAX_EXCERPT_LENGTH).default(''),
  imageUrl: OptionalHttpUrlSchema.optional(),
  author: z.string().max(128).optional(),
  publishedAt: z.string().datetime(),
  fetchedAt: z.string().datetime(),
});
export type CachedFeedItem = z.infer<typeof CachedFeedItemSchema>;

/**
 * Local-only HTTP polling metadata stored in IndexedDB (`tessera_rss_v1` `meta` store).
 */
export const FeedFetchMetaSchema = z.object({
  feedId: z.string().min(1).max(128),
  lastFetchedAt: z.string().datetime().optional(),
  etag: z.string().max(512).optional(),
  lastModified: z.string().max(256).optional(),
  lastError: z.string().max(512).optional(),
});
export type FeedFetchMeta = z.infer<typeof FeedFetchMetaSchema>;

export const RssFetchProxyRequestSchema = z.object({
  url: FeedHttpUrlSchema,
  etag: z.string().max(512).optional(),
  lastModified: z.string().max(256).optional(),
});
export type RssFetchProxyRequest = z.infer<typeof RssFetchProxyRequestSchema>;
