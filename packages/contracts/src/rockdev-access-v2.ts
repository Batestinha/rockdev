import {z} from 'zod';
import {IsoDateTimeSchema,UuidSchema} from './common.js';
import {ApproachCoordinateSchema,ApproachNetworkBindingSchema,ApproachSectionSchema,
  approachLength,joinApproachCoordinates} from './approach-network.js';
import {CharacteristicFilterQuerySchema,CharacteristicStarsSchema,approachDistanceCharacteristic} from './characteristics.js';
import {RockdevParkingRecordSchema,RockdevSectorAccessPointRecordSchema,RockdevParkingCreateRequestSchema,
  RockdevParkingUpdateRequestSchema,RockdevSectorAccessPointCreateRequestSchema,RockdevSectorAccessPointUpdateRequestSchema,
  RockdevAccessRetireRequestSchema,RockdevApproachRouteRecordSchema} from './rockdev-access.js';

export const ROCKDEV_ACCESS_V2_CONTRACT='topomare.rockdev.access.v2' as const;
const Revision=z.number().int().positive().safe();
const Name=z.string().trim().min(1).max(240),Notes=z.string().max(10_000);
const UniqueIds=z.array(UuidSchema).min(1).max(128).refine(ids=>new Set(ids).size===ids.length,'References must be unique');
export const ApproachAuthoredCharacteristicSchema=z.object({key:z.enum(['APPROACH_STEEPNESS','APPROACH_SAFETY']),
  valueSchemaVersion:z.literal(1),value:z.object({stars:CharacteristicStarsSchema}).strict()}).strict();
const Characteristics=z.array(ApproachAuthoredCharacteristicSchema).max(2)
  .refine(values=>new Set(values.map(v=>v.key)).size===values.length,'Characteristic keys must be unique');
export const ApproachSegmentInputSchema=z.object({segmentId:UuidSchema,sections:z.array(ApproachSectionSchema).min(1).max(128)}).strict()
  .superRefine((s,ctx)=>{try{const coordinates=joinApproachCoordinates(s.sections.map(x=>x.coordinates));
    if(approachLength(coordinates)<=0)throw Error('A segment needs visible geometry');
  }catch(e){ctx.addIssue({code:'custom',message:e instanceof Error?e.message:String(e)});}});
export const ApproachSegmentRecordSchema=ApproachSegmentInputSchema.innerType().extend({revision:Revision,
  retiredAt:IsoDateTimeSchema.optional()}).strict();
export const ApproachPathInputSchema=z.object({pathId:UuidSchema,entryPointId:UuidSchema,segmentIds:UniqueIds,
  notes:Notes.default(''),characteristics:Characteristics.default([])}).strict();
export const ApproachPathRecordSchema=ApproachPathInputSchema.omit({characteristics:true}).extend({
  geometryRevision:Revision,notesRevision:Revision,characteristicsRevision:Revision,
  coordinates:z.array(ApproachCoordinateSchema).min(2).max(65_536),distanceMetres:z.number().finite().positive().max(100_000),
  characteristics:z.array(ApproachAuthoredCharacteristicSchema.extend({geometryRevision:Revision,
    status:z.enum(['ACTIVE','NEEDS_REVIEW']),observedAt:IsoDateTimeSchema,actorUserId:UuidSchema}).strict()).max(2),
  retiredAt:IsoDateTimeSchema.optional(),
}).strict();
export type ApproachPathRecord=z.infer<typeof ApproachPathRecordSchema>;
export const SectorApproachSchema=z.object({sectorId:UuidSchema,approachId:UuidSchema,pathId:UuidSchema,
  membershipRevision:Revision,preferenceTier:z.number().int().positive().safe().nullable(),
  preferenceRevision:Revision,preferred:z.boolean(),retiredAt:IsoDateTimeSchema.optional()}).strict();
export const ApproachRecordSchema=z.object({approachId:UuidSchema,name:Name,parkingId:UuidSchema,
  identityRevision:Revision,membershipRevision:Revision,
  segments:z.array(ApproachSegmentRecordSchema).min(1).max(2048),paths:z.array(ApproachPathRecordSchema).min(1).max(128),
  owners:z.array(SectorApproachSchema).min(1).max(128),retiredAt:IsoDateTimeSchema.optional()}).strict().superRefine((a,ctx)=>{
    const segments=new Map(a.segments.map(s=>[s.segmentId,s])),paths=new Map(a.paths.map(p=>[p.pathId,p]));
    if(segments.size!==a.segments.length||paths.size!==a.paths.length||new Set(a.owners.map(o=>o.sectorId)).size!==a.owners.length||
      new Set(a.owners.map(o=>o.pathId)).size!==a.owners.length||paths.size!==a.owners.length)
      ctx.addIssue({code:'custom',message:'An approach must have unique components and one complete path per owning sector'});
    for(const owner of a.owners)if(owner.approachId!==a.approachId||!paths.has(owner.pathId))ctx.addIssue({code:'custom',message:'Owner must reference this approach and one of its paths'});
    for(const path of a.paths)try{
      const geometry=joinApproachCoordinates(path.segmentIds.map(id=>{const segment=segments.get(id);
        if(!segment||segment.retiredAt)throw Error('Path references an unavailable segment');return joinApproachCoordinates(segment.sections.map(s=>s.coordinates));}));
      if(geometry.length!==path.coordinates.length||geometry.some((p,i)=>p[0]!==path.coordinates[i]![0]||p[1]!==path.coordinates[i]![1])||
        Math.abs(approachLength(geometry)-path.distanceMetres)>0.01)throw Error('Resolved path geometry and distance must match its ordered segment references');
      if(path.characteristics.some(c=>c.status!==(c.geometryRevision===path.geometryRevision?'ACTIVE':'NEEDS_REVIEW')))throw Error('Characteristic review status must bind the complete path geometry revision');
    }catch(e){ctx.addIssue({code:'custom',message:e instanceof Error?e.message:String(e)});}
  });
export type ApproachRecord=z.infer<typeof ApproachRecordSchema>;
export const ApproachOwnerContextSchema=z.object({sectorId:UuidSchema,approachId:UuidSchema,pathId:UuidSchema,
  geometryRevision:Revision,membershipRevision:Revision,preferenceRevision:Revision}).strict();
const Common={mutationId:UuidSchema,observedAt:IsoDateTimeSchema};
const Contexts=z.array(ApproachOwnerContextSchema).max(128).refine(c=>new Set(c.map(x=>`${x.sectorId}:${x.approachId}`)).size===c.length,'Owner contexts must be unique');
export const RockdevParkingCreateRequestV2Schema=RockdevParkingCreateRequestSchema.innerType().extend({parkingId:UuidSchema}).strict()
  .refine(p=>new Set(p.placeIds).size===p.placeIds.length,'Parking place references must be unique');
export const RockdevEntryCreateRequestV2Schema=RockdevSectorAccessPointCreateRequestSchema.extend({entryPointId:UuidSchema}).strict();
export const RockdevParkingUpdateRequestV2Schema=RockdevParkingUpdateRequestSchema.innerType().extend({ownerContext:Contexts}).strict()
  .refine(p=>new Set(p.placeIds).size===p.placeIds.length,'Parking place references must be unique');
export const RockdevEntryUpdateRequestV2Schema=RockdevSectorAccessPointUpdateRequestSchema.extend({ownerContext:Contexts}).strict();
export const RockdevAccessRetireRequestV2Schema=RockdevAccessRetireRequestSchema.extend({ownerContext:Contexts}).strict();
export const ApproachCreateRequestSchema=z.object({...Common,approachId:UuidSchema,name:Name,parkingId:UuidSchema,
  legacyRoute:z.object({routeId:UuidSchema,expectedRevision:Revision}).strict().optional(),
  segments:z.array(ApproachSegmentInputSchema).min(1).max(2048),paths:z.array(ApproachPathInputSchema).min(1).max(128),
  owners:z.array(z.object({sectorId:UuidSchema,pathId:UuidSchema}).strict()).min(1).max(128)}).strict().superRefine((a,ctx)=>{
    if(new Set(a.owners.map(o=>o.sectorId)).size!==a.owners.length||new Set(a.owners.map(o=>o.pathId)).size!==a.owners.length||
      new Set(a.segments.map(s=>s.segmentId)).size!==a.segments.length||new Set(a.paths.map(p=>p.pathId)).size!==a.paths.length||a.paths.length!==a.owners.length||
      a.owners.some(o=>!a.paths.some(p=>p.pathId===o.pathId))||a.paths.some(p=>p.segmentIds.some(id=>!a.segments.some(s=>s.segmentId===id))))
      ctx.addIssue({code:'custom',message:'Creation requires unique references and a complete path for every sector owner'});
    if(a.legacyRoute&&(a.approachId!==a.legacyRoute.routeId||a.owners.length!==1))
      ctx.addIssue({code:'custom',message:'Historical reassignment retains its approach identity and requires one explicit Sector'});
  });
export const ApproachIdentityPatchSchema=z.object({...Common,expectedIdentityRevision:Revision,
  name:Name.optional(),parkingId:UuidSchema.optional(),ownerContext:Contexts}).strict()
  .refine(p=>p.name!==undefined||p.parkingId!==undefined,'Choose an identity field to change');
export const ApproachSegmentPatchSchema=z.object({...Common,expectedSegmentRevision:Revision,
  selectedPathIds:UniqueIds,sections:z.array(ApproachSectionSchema).min(1).max(128),ownerContext:Contexts}).strict();
export const ApproachPathPatchSchema=z.object({...Common,ownerContext:Contexts,
  geometry:z.object({expectedRevision:Revision,entryPointId:UuidSchema,segmentIds:UniqueIds}).strict().optional(),
  notes:z.object({expectedRevision:Revision,value:Notes}).strict().optional(),
  characteristics:z.object({expectedRevision:Revision,expectedGeometryRevision:Revision,value:Characteristics}).strict().optional(),
}).strict().refine(p=>Boolean(p.geometry||p.notes||p.characteristics),'Choose a path component to change');
export const ApproachMembershipPatchSchema=z.object({...Common,expectedMembershipRevision:Revision,
  owners:z.array(z.object({sectorId:UuidSchema,pathId:UuidSchema}).strict()).min(1).max(128),ownerContext:Contexts,
  newSegments:z.array(ApproachSegmentInputSchema).max(2048).default([]),newPaths:z.array(ApproachPathInputSchema).max(128).default([]),
  sharedSegmentRevisions:z.array(z.object({segmentId:UuidSchema,expectedRevision:Revision}).strict()).max(128)
    .refine(rows=>new Set(rows.map(r=>r.segmentId)).size===rows.length,'Shared segment revisions must be unique').optional(),
}).strict().refine(p=>new Set(p.owners.map(o=>o.sectorId)).size===p.owners.length&&new Set(p.owners.map(o=>o.pathId)).size===p.owners.length,'Sector owners must be unique');
export const SectorApproachPreferencesSchema=z.object({...Common,expectedRevision:Revision,
  preferences:z.array(z.object({approachId:UuidSchema,tier:z.number().int().positive().safe().nullable()}).strict()).max(128)
}).strict().refine(p=>new Set(p.preferences.map(x=>x.approachId)).size===p.preferences.length,'Preference references must be unique');
export const ApproachRetireSchema=z.object({...Common,expectedIdentityRevision:Revision,expectedMembershipRevision:Revision,
  reason:z.string().trim().min(1).max(2000),ownerContext:Contexts}).strict();
export const ApproachMutationResponseSchema=z.object({schemaVersion:z.literal(2),contract:z.literal(ROCKDEV_ACCESS_V2_CONTRACT),
  mutationId:UuidSchema,resourceKind:z.enum(['APPROACH','SEGMENT','PATH','OWNERS','PREFERENCES','PARKING','ENTRY_POINT']),
  resourceId:UuidSchema,revisions:z.record(z.string().min(1).max(100),Revision),replayed:z.boolean(),
  forkedSegmentId:UuidSchema.optional()}).strict();
export const RockdevHistoricalApproachSchema=z.object({route:RockdevApproachRouteRecordSchema,
  disposition:z.enum(['SECTOR_REASSIGNMENT_REQUIRED','NEEDS_REPAIR','RETIRED_HISTORY']),
  reassignedApproachId:UuidSchema.optional()}).strict();
export type RockdevHistoricalApproach=z.infer<typeof RockdevHistoricalApproachSchema>;
export const RockdevAccessPlaceResponseV2Schema=z.object({schemaVersion:z.literal(2),contract:z.literal(ROCKDEV_ACCESS_V2_CONTRACT),
  placeId:UuidSchema,placeKind:z.enum(['REGION','AREA','SECTOR','BOULDER','SEARCH_AREA']),
  parkings:z.array(RockdevParkingRecordSchema).max(1000),accessPoints:z.array(RockdevSectorAccessPointRecordSchema).max(1000),
  approaches:z.array(ApproachRecordSchema).max(1000),ownerContext:Contexts,
  historicalRoutes:z.array(RockdevHistoricalApproachSchema).max(2000).optional(),
  network:ApproachNetworkBindingSchema.nullable(),snapRadiusMetres:z.number().finite().min(1).max(100),
  preferenceRevision:Revision.nullable(),
}).strict().refine(p=>p.placeKind==='SECTOR'||p.approaches.length===0&&p.ownerContext.length===0,
  'Only Sectors receive approaches, ownership or preference')
  .refine(p=>p.placeKind==='SECTOR'?p.preferenceRevision!==null:p.preferenceRevision===null,
    'Only Sectors have preference revisions');
export type RockdevAccessPlaceResponseV2=z.infer<typeof RockdevAccessPlaceResponseV2Schema>;
export const RockdevAccessEndpointContextV2Schema=z.object({schemaVersion:z.literal(2),contract:z.literal(ROCKDEV_ACCESS_V2_CONTRACT),
  endpointKind:z.enum(['PARKING','ENTRY_POINT']),endpointId:UuidSchema,endpointRevision:Revision,
  ownerContext:Contexts,sectorNames:z.array(z.object({sectorId:UuidSchema,name:Name}).strict()).max(128),
}).strict().refine(c=>new Set(c.sectorNames.map(s=>s.sectorId)).size===c.sectorNames.length&&
  c.ownerContext.every(o=>c.sectorNames.some(s=>s.sectorId===o.sectorId)), 'Every affected owner needs a Sector label');
export const ApproachQueryV2Schema=z.object({characteristicFilters:CharacteristicFilterQuerySchema}).strict()
  .refine(q=>q.characteristicFilters.every(f=>['APPROACH_DISTANCE','APPROACH_STEEPNESS','APPROACH_SAFETY'].includes(f.key)),
    'Only complete approach path characteristics apply to this query');
export function matchesApproachPathFilters(path:ApproachPathRecord,filters:z.infer<typeof CharacteristicFilterQuerySchema>):boolean{
  return filters.every(f=>{
    const value=f.key==='APPROACH_DISTANCE'?approachDistanceCharacteristic(path.distanceMetres):
      path.characteristics.find(c=>c.key===f.key&&c.status==='ACTIVE'&&c.geometryRevision===path.geometryRevision)?.value;
    return value!==undefined&&(!('acceptedStars' in f)||!f.acceptedStars||f.acceptedStars.includes(value.stars));
  });
}
