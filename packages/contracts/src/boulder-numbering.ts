import {z} from 'zod';
import {UuidSchema} from './common.js';

export const BoulderNumberingContextSchema=z.object({boulderId:UuidSchema,
  revision:z.number().int().positive().safe(),offset:z.number().int().min(0).max(1_000_000)}).strict();
export type BoulderNumberingContext=z.infer<typeof BoulderNumberingContextSchema>;
export const BoulderPhotoOrderMutationSchema=z.object({mutationId:UuidSchema,
  expectedRevision:z.number().int().positive().safe(),photoIds:z.array(UuidSchema).max(1000)})
  .strict().refine(value=>new Set(value.photoIds).size===value.photoIds.length,'Photo IDs must be unique');
export const BoulderPhotoOrderSchema=z.object({schemaVersion:z.literal(1),boulderId:UuidSchema,
  revision:z.number().int().positive().safe(),photoIds:z.array(UuidSchema).max(1000),
  numberingRevision:z.number().int().nonnegative().safe(),numberingPending:z.boolean(),
  canReorder:z.boolean()}).strict();
export type BoulderPhotoOrder=z.infer<typeof BoulderPhotoOrderSchema>;
