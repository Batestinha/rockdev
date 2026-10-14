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

export const RawFileReadySchema=z.object({
  contract:z.literal('topomare.rockdev.raw-file-ready.v1'),
  jobId:z.string().uuid(),itemOrdinal:z.number().int().min(0).max(4999),
  publicationIntentId:z.string().uuid(),record:VerifiedRawFileSchema,
}).strict().refine(v=>Boolean(v.record.native),{message:'File readiness requires verified native metadata'});
export type RawFileReady=z.infer<typeof RawFileReadySchema>;
export const RawFileStatusRequestSchema=z.object({
  contract:z.literal('topomare.rockdev.acquisition-status.v1'),
  jobId:z.string().uuid(),claimId:z.string().uuid(),workerInstanceId:z.string().uuid(),
}).strict();
export const RawFileStatusSchema=z.object({
  contract:z.literal('topomare.rockdev.acquisition-status.v1'),
  state:z.enum(['CONTINUE','CANCEL','YIELD']),
}).strict();
export const RawStorageRequestSchema=z.object({
  contract:z.literal('topomare.rockdev.raw-storage.v1'),
  jobId:z.string().uuid(),itemOrdinal:z.number().int().min(0).max(4999),
}).strict();
export const RawStorageResponseSchema=z.object({
  contract:z.literal('topomare.rockdev.raw-storage.v1'),admitted:z.boolean(),
  accountedBytes:z.number().int().nonnegative().safe(),requiredBytes:z.number().int().nonnegative().max(64*1024**3),
}).strict();

export const RawScrubClaimSchema=z.object({contract:z.literal('topomare.rockdev.raw-scrub-claim.v1')}).strict();
export const RawScrubWorkSchema=z.object({contract:z.literal('topomare.rockdev.raw-scrub.v1'),
 leaseId:z.string().uuid(),record:VerifiedRawFileSchema,nextChunk:z.number().int().min(0).max(1023)}).strict();
export const RawScrubResultSchema=z.object({contract:z.literal('topomare.rockdev.raw-scrub-result.v1'),
 leaseId:z.string().uuid(),sha256:sha,nextChunk:z.number().int().min(0).max(1024),
 outcome:z.enum(['CHECKPOINT','VERIFIED','CORRUPT'])}).strict();
