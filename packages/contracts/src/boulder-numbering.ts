import {z} from 'zod';
import {UuidSchema} from './common.js';

/** The number a guide prints beside a problem ("1", "2'"), drawn in place of the counted one. */
/** Only what the renderer has strokes for: digits, then up to two primes. */
export const PrintedRouteLabelSchema=z.string().regex(/^[0-9]{1,4}'{0,2}$/u);
export const BoulderNumberingContextSchema=z.object({boulderId:UuidSchema,
  revision:z.number().int().positive().safe(),offset:z.number().int().min(0).max(1_000_000),
  /** Printed labels by line, present only when the owner numbers the whole boulder as its guide does. */
  labels:z.record(UuidSchema,PrintedRouteLabelSchema).optional()}).strict()
  .refine(value=>!value.labels||new Set(Object.values(value.labels)).size===Object.keys(value.labels).length,'Printed labels must be unique');
export type BoulderNumberingContext=z.infer<typeof BoulderNumberingContextSchema>;
export const BoulderPhotoOrderMutationSchema=z.object({mutationId:UuidSchema,
  expectedRevision:z.number().int().positive().safe(),photoIds:z.array(UuidSchema).max(1000)})
  .strict().refine(value=>new Set(value.photoIds).size===value.photoIds.length,'Photo IDs must be unique');
export const BoulderPhotoOrderSchema=z.object({schemaVersion:z.literal(1),boulderId:UuidSchema,
  revision:z.number().int().positive().safe(),photoIds:z.array(UuidSchema).max(1000),
  numberingRevision:z.number().int().nonnegative().safe(),numberingPending:z.boolean(),
  canReorder:z.boolean()}).strict();
export type BoulderPhotoOrder=z.infer<typeof BoulderPhotoOrderSchema>;
