import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from './common.js';

export const DATASET_REFRESH_POLICIES=[
  {key:'osm-portugal',title:'OpenStreetMap · Portugal',intervalDays:7},
  {key:'protomaps',title:'Protomaps background',intervalDays:7},
  {key:'routes-icnf',title:'Official routes · ICNF',intervalDays:7},
  {key:'routes-mirandela',title:'Official routes · Mirandela',intervalDays:7},
  {key:'routes-cantanhede',title:'Official routes · Cantanhede',intervalDays:7},
  {key:'orthophotos',title:'DGT orthophotos',intervalDays:30},
  {key:'lidar',title:'DGT LiDAR and terrain',intervalDays:30},
  {key:'geology',title:'LNEG geology',intervalDays:90},
] as const;
export const DatasetRefreshKeySchema=z.string().regex(/^[A-Za-z][A-Za-z0-9.-]{0,119}$/u);
export const DatasetRefreshStateSchema=z.enum(['CURRENT','DUE','CHECKING','QUEUED','BUILDING','READY','PUBLISHING','DEFERRED','FAILED','DISABLED','MANUAL']);
export const DatasetRefreshSourceSchema=z.object({key:DatasetRefreshKeySchema,title:z.string().max(200),enabled:z.boolean(),
  intervalDays:z.number().int().min(1).max(3650).nullable(),state:DatasetRefreshStateSchema,
  sourcePublishedAt:z.string().max(100).nullable(),lastCheckedAt:IsoDateTimeSchema.nullable(),lastImportedAt:IsoDateTimeSchema.nullable(),
  nextCheckAt:IsoDateTimeSchema.nullable(),activeVersion:z.string().max(240).nullable(),candidateVersion:UuidSchema.nullable(),
  failure:z.string().max(2000).nullable(),deferredReason:z.string().max(2000).nullable(),
}).strict();
export const DatasetRefreshStatusSchema=z.object({schemaVersion:z.literal(1),sources:z.array(DatasetRefreshSourceSchema).max(200)}).strict();
export type DatasetRefreshSource=z.infer<typeof DatasetRefreshSourceSchema>;
export const DatasetRefreshRequestSchema=z.object({requestId:UuidSchema}).strict();
export const DatasetObservationSchema=z.object({fingerprint:Sha256Schema,sourcePublishedAt:z.string().max(100).nullable(),
  evidence:z.record(z.unknown()),}).strict();
export type DatasetObservation=z.infer<typeof DatasetObservationSchema>;

/** Cadence starts at a successful provider check; transient failure never postpones it by a full period. */
export function nextDatasetCheck(at:Date,intervalDays:number,outcome:'SUCCESS'|'FAILED'|'DEFERRED'){
  if(!Number.isFinite(at.getTime())||!Number.isInteger(intervalDays)||intervalDays<1||intervalDays>3650)throw Error('Invalid dataset cadence');
  return new Date(at.getTime()+(outcome==='SUCCESS'?intervalDays*86400:outcome==='FAILED'?86400:900)*1000);
}
