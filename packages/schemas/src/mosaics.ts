import { z } from 'zod';

export const MOSAIC_ID_REGEX = /^[A-Za-z0-9_-]{16,32}$/;
export const MOSAIC_KEY_REGEX = /^[A-Za-z0-9_-]{43}$/;
export const MAX_MOSAIC_CIPHERTEXT_BYTES = 262_144; // 256 KiB
export const MAX_MOSAIC_OWNER_META_BYTES = 4_096; // 4 KiB
export const MAX_MOSAIC_BLOCKS = 500;
export const MAX_MOSAIC_SECTIONS = 50;
export const MAX_ACTIVE_MOSAICS_PER_USER = 50;

export const isSafeMosaicUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

export const isSafeMarkdownHref = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'mailto:'
    );
  } catch {
    return false;
  }
};

export const MosaicIdSchema = z.string().regex(MOSAIC_ID_REGEX, 'Invalid Mosaic ID');

export const MosaicLinkBlockSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.literal('link'),
  url: z
    .string()
    .min(1)
    .max(2_048)
    .refine(isSafeMosaicUrl, 'Link URL must use http or https'),
  title: z.string().min(1).max(240),
  note: z.string().max(1_000).optional(),
  sectionId: z.string().min(1).max(64).optional(),
  badge: z.string().max(24).optional(),
  icon: z.string().max(16).optional(),
  featured: z.boolean().optional(),
});

export const MosaicMarkdownBlockSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.literal('markdown'),
  body: z.string().min(1).max(16_000),
  sectionId: z.string().min(1).max(64).optional(),
});

export const MosaicBlockSchema = z.discriminatedUnion('type', [
  MosaicLinkBlockSchema,
  MosaicMarkdownBlockSchema,
]);

// Short strings (not strict enums) so adding future themes, accents, or layouts
// never breaks an older cached viewer's Zod parse.
export const MosaicSectionSchema = z.object({
  id: z.string().min(1).max(64),
  heading: z.string().max(120).optional(),
  description: z.string().max(240).optional(),
  layout: z.string().max(24).optional(),
  numbered: z.boolean().optional(),
});

export const MosaicLookSchema = z.object({
  theme: z.string().max(32).optional(),
  accent: z.string().max(32).optional(),
});

export const MosaicPayloadV1Schema = z.object({
  version: z.literal(1),
  title: z.string().min(1).max(160),
  kicker: z.string().max(64).optional(),
  intro: z.string().max(4_000).optional(),
  footerNote: z.string().max(320).optional(),
  layout: z.string().max(24).optional(),
  look: MosaicLookSchema.optional(),
  sections: z.array(MosaicSectionSchema).max(MAX_MOSAIC_SECTIONS).optional(),
  authorDisplayName: z.string().min(1).max(64).optional(),
  createdAt: z.string().datetime(),
  blocks: z.array(MosaicBlockSchema).min(1).max(MAX_MOSAIC_BLOCKS),
});

export const MosaicOwnerMetaV1Schema = z.object({
  version: z.literal(1),
  title: z.string().min(1).max(160),
  shareKey: z.string().regex(MOSAIC_KEY_REGEX, 'Invalid Mosaic share key'),
  isAnonymous: z.boolean(),
  blockCount: z.number().int().min(1).max(MAX_MOSAIC_BLOCKS),
});

export const MosaicExpiryOptionSchema = z.enum(['never', '30d', '90d']);
export const MosaicVisibilitySchema = z.enum(['private', 'public']);

export const CreateMosaicRequestSchema = z.object({
  id: MosaicIdSchema,
  ciphertext: z.string().min(1).max(400_000),
  nonce: z.string().min(16).max(64),
  ownerMetaCiphertext: z.string().min(1).max(8_192),
  ownerMetaNonce: z.string().min(16).max(64),
  expiry: MosaicExpiryOptionSchema.default('never'),
  visibility: MosaicVisibilitySchema.default('private'),
});

export const UpdateMosaicRequestSchema = z.object({
  ciphertext: z.string().min(1).max(400_000).optional(),
  nonce: z.string().min(16).max(64).optional(),
  ownerMetaCiphertext: z.string().min(1).max(8_192).optional(),
  ownerMetaNonce: z.string().min(16).max(64).optional(),
  visibility: MosaicVisibilitySchema.optional(),
  expiry: MosaicExpiryOptionSchema.optional(),
});

export const UpdateMosaicResponseSchema = z.object({
  id: MosaicIdSchema,
  byteLength: z.number().int().positive(),
  visibility: MosaicVisibilitySchema,
  expiresAt: z.string().nullable(),
});

export const CreateMosaicResponseSchema = z.object({
  id: MosaicIdSchema,
  byteLength: z.number().int().positive(),
  visibility: MosaicVisibilitySchema,
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
});

export const MosaicListItemSchema = z.object({
  id: MosaicIdSchema,
  byteLength: z.number().int().nonnegative(),
  visibility: MosaicVisibilitySchema,
  ownerMetaCiphertext: z.string().nullable(),
  ownerMetaNonce: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});

export const MosaicListResponseSchema = z.object({
  mosaics: z.array(MosaicListItemSchema),
});

export const PublicMosaicResponseSchema = z.object({
  version: z.literal(1),
  id: MosaicIdSchema,
  visibility: MosaicVisibilitySchema,
  ciphertext: z.string().min(1),
  nonce: z.string().min(16).max(64),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
});

export const MosaicGoneResponseSchema = z.object({
  error: z.literal('gone'),
  reason: z.enum(['revoked', 'expired']),
});

export type MosaicLinkBlock = z.infer<typeof MosaicLinkBlockSchema>;
export type MosaicMarkdownBlock = z.infer<typeof MosaicMarkdownBlockSchema>;
export type MosaicBlock = z.infer<typeof MosaicBlockSchema>;
export type MosaicSection = z.infer<typeof MosaicSectionSchema>;
export type MosaicLook = z.infer<typeof MosaicLookSchema>;
export type MosaicLayout = 'list' | 'grid' | 'compact';
export type MosaicPayloadV1 = z.infer<typeof MosaicPayloadV1Schema>;
export type MosaicOwnerMetaV1 = z.infer<typeof MosaicOwnerMetaV1Schema>;
export type MosaicExpiryOption = z.infer<typeof MosaicExpiryOptionSchema>;
export type MosaicVisibility = z.infer<typeof MosaicVisibilitySchema>;
export type CreateMosaicRequest = z.infer<typeof CreateMosaicRequestSchema>;
export type UpdateMosaicRequest = z.infer<typeof UpdateMosaicRequestSchema>;
export type UpdateMosaicResponse = z.infer<typeof UpdateMosaicResponseSchema>;
export type CreateMosaicResponse = z.infer<typeof CreateMosaicResponseSchema>;
export type MosaicListItem = z.infer<typeof MosaicListItemSchema>;
export type MosaicListResponse = z.infer<typeof MosaicListResponseSchema>;
export type PublicMosaicResponse = z.infer<typeof PublicMosaicResponseSchema>;
export type MosaicGoneResponse = z.infer<typeof MosaicGoneResponseSchema>;
