import {z} from 'zod';
export const GeologyContextRequestSchema=z.object({coordinates:z.array(z.tuple([
  z.number().min(-180).max(180),z.number().min(-90).max(90)])).min(1).max(100)}).strict();
export const GeologyContextResponseSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.geology-context.v1'),
  samples:z.array(z.object({coordinate:z.tuple([z.number(),z.number()]),
    status:z.enum(['MAPPED','AMBIGUOUS','MISSING']),degradedFallback:z.boolean(),boundaryUncertain:z.boolean(),
    units:z.array(z.object({unitId:z.string().min(1).max(200),name:z.string().max(4000),lithology:z.string().max(4000).nullable(),
      age:z.string().max(4000).nullable(),scaleDenominator:z.number().int().positive(),sourceId:z.string().min(1).max(200),
      sourceSha256:z.string().regex(/^[a-f0-9]{64}$/u),boundary:z.boolean()}).strict()).max(8)}).strict()).min(1).max(100)}).strict();
export type GeologyContextResponse=z.infer<typeof GeologyContextResponseSchema>;
