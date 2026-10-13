import { z } from 'zod';

const integer = z.string().regex(/^[0-9]+$/u).max(30);
const sha = z.string().regex(/^[a-f0-9]{64}$/u);
export const RawFileIdentitySchema = z.object({
  device: integer, inode: integer, size: integer, mtimeNs: integer, ctimeNs: integer,
  uid: z.number().int().nonnegative(), mode: z.number().int().nonnegative(),
}).strict();
export const VerifiedRawFileSchema = z.object({
  contract: z.literal('topomare.rockdev.verified-raw-file.v1'),
  sha256: sha, byteSize: z.number().int().positive().max(64 * 1024 ** 3),
  identity: RawFileIdentitySchema,
  chunkBytes: z.literal(64 * 1024 ** 2), chunks: z.array(sha).min(1).max(1024),
  verifiedAt: z.string().datetime(),
  native: z.object({profile: z.string().max(80), metadataSha256: sha,
    pointCount: z.number().int().positive().max(50_000_000),
    metricBounds: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]),
    nativeCrs: z.literal('EPSG:3763'), pointFormat: z.literal(8), lasVersion: z.literal('1.4'),
    compressed: z.literal(true),
  }).strict().optional(),
}).strict().refine(v => v.chunks.length === Math.ceil(v.byteSize / v.chunkBytes));
export type RawFileIdentity = z.infer<typeof RawFileIdentitySchema>;
export type VerifiedRawFile = z.infer<typeof VerifiedRawFileSchema>;
