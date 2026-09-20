import {z} from 'zod';
import {RockdevGeoJsonAreaSchema} from './rockdev-map.js';
export const GeologyUnitOutlineRequestSchema=z.object({unitId:z.string().min(1).max(200),sourceId:z.string().min(1).max(200),
  sourceSha256:z.string().regex(/^[a-f0-9]{64}$/u),releaseId:z.string().uuid().optional()}).strict();
export const GeologyUnitOutlineSchema=z.object({geometry:RockdevGeoJsonAreaSchema,name:z.string().max(4000)}).strict();
export const GeologyContextRequestSchema=z.object({coordinates:z.array(z.tuple([
  z.number().min(-180).max(180),z.number().min(-90).max(90)])).min(1).max(100)}).strict();
export const GeologyContextUnitSchema=z.object({unitId:z.string().min(1).max(200),name:z.string().max(4000),lithology:z.string().max(4000).nullable(),
  age:z.string().max(4000).nullable(),scaleDenominator:z.number().int().positive(),sourceId:z.string().min(1).max(200),
  sourceSha256:z.string().regex(/^[a-f0-9]{64}$/u),boundary:z.boolean(),
  interpretation:z.enum(['VERIFIED','PROVISIONAL','UNKNOWN','CONFLICT']).optional(),
  sheetCode:z.string().max(40).optional(),legendSymbol:z.string().max(80).nullable().optional(),
  uncertaintyMetres:z.number().nonnegative().optional(),releaseId:z.string().uuid().optional(),
}).strict();
export type GeologyContextUnit=z.infer<typeof GeologyContextUnitSchema>;
export const GeologyContextResponseSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.geology-context.v1'),
  geologyRevision:z.string().regex(/^[0-9]{1,18}$/u).optional(),
  samples:z.array(z.object({coordinate:z.tuple([z.number(),z.number()]),
    status:z.enum(['MAPPED','AMBIGUOUS','MISSING']),degradedFallback:z.boolean(),boundaryUncertain:z.boolean(),
    interpretation:z.enum(['VERIFIED','PROVISIONAL','UNKNOWN','CONFLICT']).optional(),
    units:z.array(GeologyContextUnitSchema).max(8),referenceUnits:z.array(GeologyContextUnitSchema).max(8).optional(),
  }).strict()).min(1).max(100)}).strict();
export type GeologyContextResponse=z.infer<typeof GeologyContextResponseSchema>;

/** Identical precedence online and in a frozen bundle. Printed interpretations
 * never replace a verified unit at the same or finer scale. */
export function selectGeologyContext(hits:GeologyContextUnit[]){
  const verified=hits.filter(h=>!h.interpretation||h.interpretation==='VERIFIED');
  const fine=verified.filter(h=>h.scaleDenominator<=50000);
  const printed=hits.filter(h=>h.interpretation&&h.interpretation!=='VERIFIED'&&h.scaleDenominator===50000);
  const candidates=fine.length?fine:printed.length?printed:verified;
  if(!candidates.length)return {status:'MISSING' as const,units:[],referenceUnits:[],degradedFallback:false,boundaryUncertain:false,interpretation:'UNKNOWN' as const};
  const scale=Math.min(...candidates.map(h=>h.scaleDenominator));
  const selected=candidates.filter(h=>h.scaleDenominator===scale).sort((a,b)=>a.unitId.localeCompare(b.unitId)||a.sourceId.localeCompare(b.sourceId));
  const units=selected.slice(0,8),unverified=units.some(u=>u.interpretation&&u.interpretation!=='VERIFIED');
  const coarse=verified.filter(u=>u.scaleDenominator>scale),coarseScale=Math.min(...coarse.map(u=>u.scaleDenominator));
  const referenceUnits=unverified?coarse.filter(u=>u.scaleDenominator===coarseScale).slice(0,8):[];
  const interpretation=units.some(u=>u.interpretation==='CONFLICT')?'CONFLICT' as const:
    units.every(u=>u.interpretation==='UNKNOWN')?'UNKNOWN' as const:unverified?'PROVISIONAL' as const:'VERIFIED' as const;
  return {status:interpretation==='UNKNOWN'?'MISSING' as const:selected.length>1||interpretation==='CONFLICT'?'AMBIGUOUS' as const:'MAPPED' as const,
    units,referenceUnits,interpretation,degradedFallback:scale>50000,boundaryUncertain:selected.some(u=>u.boundary)};
}
