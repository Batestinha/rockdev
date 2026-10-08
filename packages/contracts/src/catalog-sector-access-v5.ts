import {z} from 'zod';
import {GeoJsonPointSchema,UuidSchema} from './common.js';
import {CatalogRetainedApproachV5Schema} from './catalog-access-v5.js';
const Version=z.number().int().positive().safe();
const Parking=z.object({entityId:UuidSchema,version:Version,name:z.string().min(1).max(240),geometry:GeoJsonPointSchema,
  notes:z.string().max(10_000).nullable()}).strict();
const PreferredPath=z.object({approachId:UuidSchema,sectorId:UuidSchema,pathId:UuidSchema}).strict();
export const CatalogSharedApproachReadV5Schema=z.object({entityId:UuidSchema,version:Version,
  approach:CatalogRetainedApproachV5Schema,parking:Parking,preferredPaths:z.array(PreferredPath).max(4096)}).strict().superRefine((record,ctx)=>{
    const approach=record.approach;
    const ownerKeys=new Set(approach.owners.map(owner=>owner.sector.kind==='CATALOG'?`${owner.sector.catalogEntityId}:${owner.pathId}`:''));
    if(approach.parking.kind!=='CATALOG'||approach.parking.catalogEntityId!==record.parking.entityId||
      approach.owners.some(owner=>owner.sector.kind!=='CATALOG')||
      new Set(record.preferredPaths.map(path=>`${path.approachId}:${path.sectorId}:${path.pathId}`)).size!==record.preferredPaths.length||
      record.preferredPaths.some(path=>path.approachId!==approach.approachId||!ownerKeys.has(`${path.sectorId}:${path.pathId}`)))
      ctx.addIssue({code:'custom',message:'Canonical shared access must resolve its parking and every Sector/path association'});
  });
export type CatalogSharedApproachReadV5=z.infer<typeof CatalogSharedApproachReadV5Schema>;
export const CatalogSectorAccessV5Schema=z.object({schemaVersion:z.literal(5),contract:z.literal('topomare.rockdb.sector-access.v5'),
  sectorId:UuidSchema,approaches:z.array(CatalogSharedApproachReadV5Schema).max(128)}).strict();
export type CatalogSectorAccessV5=z.infer<typeof CatalogSectorAccessV5Schema>;
