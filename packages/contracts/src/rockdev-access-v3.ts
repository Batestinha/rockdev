import {z} from 'zod';
import {OptionalPathNameSchema,PatchPathNameSchema} from './path-name.js';
import {IsoDateTimeSchema,UuidSchema} from './common.js';
import {ApproachCoordinateSchema,ApproachNetworkBindingSchema,ApproachSectionSchema,approachLength,joinApproachCoordinates} from './approach-network.js';
import {CharacteristicFilterQuerySchema,CharacteristicStarsSchema,approachDistanceCharacteristic} from './characteristics.js';
import {RockdevParkingRecordSchema,RockdevParkingCreateRequestSchema,RockdevParkingUpdateRequestSchema,
  RockdevAccessRetireRequestSchema,RockdevApproachRouteRecordSchema} from './rockdev-access.js';
import {ApproachAuthoredCharacteristicSchema,ApproachSegmentInputSchema,ApproachSegmentRecordSchema} from './rockdev-access-v2.js';

export const ROCKDEV_ACCESS_V3_CONTRACT='topomare.rockdev.access.v3' as const;
const Revision=z.number().int().positive().safe();
const Name=z.string().trim().min(1).max(240),Notes=z.string().max(10_000);
const UniqueIds=z.array(UuidSchema).min(1).max(128).refine(ids=>new Set(ids).size===ids.length,'References must be unique');
const Characteristics=z.array(ApproachAuthoredCharacteristicSchema).max(2)
  .refine(values=>new Set(values.map(v=>v.key)).size===values.length,'Characteristic keys must be unique');
export const ApproachExposureRatingSchema=z.enum(['LOW','MODERATE','HIGH']);
export const ApproachExposureObservationSchema=z.object({rating:ApproachExposureRatingSchema,
  geometryRevision:Revision,observedAt:IsoDateTimeSchema,actorUserId:UuidSchema}).strict();
export const ApproachPathInputV3Schema=z.object({pathId:UuidSchema,segmentIds:UniqueIds,
  notes:Notes.default(''),characteristics:Characteristics.default([])}).strict();
export const ApproachPathRecordV3Schema=ApproachPathInputV3Schema.omit({characteristics:true}).extend({
  geometryRevision:Revision,notesRevision:Revision,characteristicsRevision:Revision,
  coordinates:z.array(ApproachCoordinateSchema).min(2).max(65_536),distanceMetres:z.number().finite().positive().max(100_000),
  characteristics:z.array(ApproachAuthoredCharacteristicSchema.extend({geometryRevision:Revision,
    status:z.enum(['ACTIVE','NEEDS_REVIEW']),observedAt:IsoDateTimeSchema,actorUserId:UuidSchema}).strict()).max(2),
  retiredAt:IsoDateTimeSchema.optional(),
  exposure:ApproachExposureObservationSchema.nullable().optional(),
  distanceRating:z.object({stars:CharacteristicStarsSchema,geometryRevision:Revision,observedAt:IsoDateTimeSchema,actorUserId:UuidSchema}).strict().nullable().optional(),
  sectorBindings:z.array(z.object({sectorId:UuidSchema,geometryRevision:Revision,coordinate:ApproachCoordinateSchema,
    status:z.enum(['BOUND','NEEDS_REVIEW'])}).strict()).max(4096).optional(),
}).strict();
export type ApproachPathRecordV3=z.infer<typeof ApproachPathRecordV3Schema>;
export const SectorApproachV3Schema=z.object({sectorId:UuidSchema,approachId:UuidSchema,pathId:UuidSchema,
  membershipRevision:Revision,preferenceTier:z.number().int().positive().safe().nullable(),
  preferenceRevision:Revision,preferred:z.boolean(),retiredAt:IsoDateTimeSchema.optional()}).strict();
export const ApproachRecordV3Schema=z.object({approachId:UuidSchema,name:OptionalPathNameSchema,parkingId:UuidSchema.nullable(),
  identityRevision:Revision,membershipRevision:Revision,segments:z.array(ApproachSegmentRecordSchema).min(1).max(2048),
  paths:z.array(ApproachPathRecordV3Schema).min(1).max(128),owners:z.array(SectorApproachV3Schema).min(1).max(4096),
  retiredAt:IsoDateTimeSchema.optional()}).strict().superRefine((a,ctx)=>{
    const segments=new Map(a.segments.map(s=>[s.segmentId,s])),paths=new Map(a.paths.map(p=>[p.pathId,p]));
    const ownerKeys=a.owners.map(o=>`${o.sectorId}:${o.pathId}`);
    if(segments.size!==a.segments.length||paths.size!==a.paths.length||new Set(ownerKeys).size!==ownerKeys.length||
      a.owners.some(o=>o.approachId!==a.approachId||!paths.has(o.pathId))||a.paths.some(p=>!a.owners.some(o=>o.pathId===p.pathId)))
      ctx.addIssue({code:'custom',message:'An approach needs unique components and unique Sector/path associations covering every path'});
    for(const path of a.paths)try{
      const geometry=joinApproachCoordinates(path.segmentIds.map(id=>{const segment=segments.get(id);
        if(!segment||segment.retiredAt)throw Error('Path references an unavailable segment');return joinApproachCoordinates(segment.sections.map(s=>s.coordinates));}));
      if(geometry.length!==path.coordinates.length||geometry.some((p,i)=>p[0]!==path.coordinates[i]![0]||p[1]!==path.coordinates[i]![1])||
        Math.abs(approachLength(geometry)-path.distanceMetres)>0.01)throw Error('Resolved path geometry and distance must match its ordered segment references');
      if(path.characteristics.some(c=>c.status!==(c.geometryRevision===path.geometryRevision?'ACTIVE':'NEEDS_REVIEW')))
        throw Error('Characteristic review status must bind the complete path geometry revision');
    }catch(error){ctx.addIssue({code:'custom',message:error instanceof Error?error.message:String(error)});}
  });
export type ApproachRecordV3=z.infer<typeof ApproachRecordV3Schema>;
export const ApproachOwnerContextV3Schema=z.object({sectorId:UuidSchema,approachId:UuidSchema,pathId:UuidSchema,
  geometryRevision:Revision,membershipRevision:Revision,preferenceRevision:Revision}).strict();
const Common={mutationId:UuidSchema,observedAt:IsoDateTimeSchema};
const Contexts=z.array(ApproachOwnerContextV3Schema).max(4096)
  .refine(rows=>new Set(rows.map(row=>`${row.sectorId}:${row.approachId}:${row.pathId}`)).size===rows.length,'Owner contexts must be unique');
const Associations=z.array(z.object({sectorId:UuidSchema,pathId:UuidSchema}).strict()).min(1).max(4096)
  .refine(rows=>new Set(rows.map(row=>`${row.sectorId}:${row.pathId}`)).size===rows.length,'Sector/path associations must be unique');
export const RockdevParkingCreateRequestV3Schema=RockdevParkingCreateRequestSchema.innerType().extend({parkingId:UuidSchema,name:OptionalPathNameSchema}).strict()
  .refine(p=>new Set(p.placeIds).size===p.placeIds.length,'Parking place references must be unique');
export const RockdevParkingUpdateRequestV3Schema=RockdevParkingUpdateRequestSchema.innerType().extend({ownerContext:Contexts,name:OptionalPathNameSchema}).strict()
  .refine(p=>new Set(p.placeIds).size===p.placeIds.length,'Parking place references must be unique');
export const RockdevParkingRetireRequestV3Schema=RockdevAccessRetireRequestSchema.extend({ownerContext:Contexts}).strict();
export const ApproachCreateRequestV3Schema=z.object({...Common,approachId:UuidSchema,name:OptionalPathNameSchema,parkingId:UuidSchema.nullable(),
  legacyRoute:z.object({routeId:UuidSchema,expectedRevision:Revision}).strict().optional(),
  segments:z.array(ApproachSegmentInputSchema).min(1).max(2048),paths:z.array(ApproachPathInputV3Schema).min(1).max(128),
  owners:Associations}).strict().superRefine((a,ctx)=>{
    if(new Set(a.segments.map(s=>s.segmentId)).size!==a.segments.length||new Set(a.paths.map(p=>p.pathId)).size!==a.paths.length||
      a.owners.some(o=>!a.paths.some(p=>p.pathId===o.pathId))||a.paths.some(p=>!a.owners.some(o=>o.pathId===p.pathId)||
        p.segmentIds.some(id=>!a.segments.some(s=>s.segmentId===id))))
      ctx.addIssue({code:'custom',message:'Creation requires unique components and a complete path for every Sector/path association'});
    if(a.legacyRoute&&(a.approachId!==a.legacyRoute.routeId||a.owners.length!==1))
      ctx.addIssue({code:'custom',message:'Historical reassignment retains its approach identity and requires one explicit Sector/path association'});
  });
export const ApproachIdentityPatchV3Schema=z.object({...Common,expectedIdentityRevision:Revision,
  name:PatchPathNameSchema,parkingId:UuidSchema.nullable().optional(),ownerContext:Contexts}).strict()
  .refine(p=>p.name!==undefined||p.parkingId!==undefined,'Choose an identity field to change');
export const ApproachSegmentPatchV3Schema=z.object({...Common,expectedSegmentRevision:Revision,selectedOwners:Associations,
  sections:z.array(ApproachSectionSchema).min(1).max(128),ownerContext:Contexts}).strict();
export const ApproachPathPatchV3Schema=z.object({...Common,selectedSectorIds:UniqueIds,ownerContext:Contexts,
  geometry:z.object({expectedRevision:Revision,segmentIds:UniqueIds}).strict().optional(),
  notes:z.object({expectedRevision:Revision,value:Notes}).strict().optional(),
  characteristics:z.object({expectedRevision:Revision,expectedGeometryRevision:Revision,value:Characteristics}).strict().optional(),
  distanceRating:z.object({expectedRevision:Revision,expectedGeometryRevision:Revision,value:CharacteristicStarsSchema.nullable()}).strict().optional(),
  exposure:z.object({expectedRevision:Revision,expectedGeometryRevision:Revision,value:ApproachExposureRatingSchema.nullable()}).strict().optional(),
}).strict().refine(p=>Boolean(p.geometry||p.notes||p.characteristics||p.exposure||p.distanceRating),'Choose a path component to change');
export const ApproachMembershipPatchV3Schema=z.object({...Common,expectedMembershipRevision:Revision,owners:Associations,ownerContext:Contexts,
  newSegments:z.array(ApproachSegmentInputSchema).max(2048).default([]),newPaths:z.array(ApproachPathInputV3Schema).max(128).default([]),
  sharedSegmentRevisions:z.array(z.object({segmentId:UuidSchema,expectedRevision:Revision}).strict()).max(128)
    .refine(rows=>new Set(rows.map(r=>r.segmentId)).size===rows.length,'Shared segment revisions must be unique').optional(),
}).strict();
export const SectorApproachPreferencesV3Schema=z.object({...Common,expectedRevision:Revision,
  preferences:z.array(z.object({approachId:UuidSchema,pathId:UuidSchema,tier:z.number().int().positive().safe().nullable()}).strict()).max(4096)
}).strict().refine(p=>new Set(p.preferences.map(x=>`${x.approachId}:${x.pathId}`)).size===p.preferences.length,'Preference keys must be unique');
export const ApproachRetireV3Schema=z.object({...Common,expectedIdentityRevision:Revision,expectedMembershipRevision:Revision,
  reason:z.string().trim().min(1).max(2000),ownerContext:Contexts}).strict();
export const ApproachMutationResponseV3Schema=z.object({schemaVersion:z.literal(3),contract:z.literal(ROCKDEV_ACCESS_V3_CONTRACT),
  mutationId:UuidSchema,resourceKind:z.enum(['APPROACH','SEGMENT','PATH','OWNERS','PREFERENCES','PARKING']),resourceId:UuidSchema,
  revisions:z.record(z.string().min(1).max(100),Revision),replayed:z.boolean(),forkedSegmentId:UuidSchema.optional(),
  forkedPathId:UuidSchema.optional(),forkedPathIds:z.array(UuidSchema).max(128).optional()}).strict();
export const RockdevHistoricalApproachV3Schema=z.object({route:RockdevApproachRouteRecordSchema,
  disposition:z.enum(['SECTOR_REASSIGNMENT_REQUIRED','NEEDS_REPAIR','RETIRED_HISTORY']),reassignedApproachId:UuidSchema.optional()}).strict();
export const RockdevAccessPlaceResponseV3Schema=z.object({schemaVersion:z.literal(3),contract:z.literal(ROCKDEV_ACCESS_V3_CONTRACT),
  placeId:UuidSchema,placeKind:z.enum(['REGION','AREA','SECTOR','BOULDER','SEARCH_AREA']),parkings:z.array(RockdevParkingRecordSchema).max(1000),
  approaches:z.array(ApproachRecordV3Schema).max(1000),ownerContext:Contexts,historicalRoutes:z.array(RockdevHistoricalApproachV3Schema).max(2000).optional(),
  network:ApproachNetworkBindingSchema.nullable(),snapRadiusMetres:z.number().finite().min(1).max(100),preferenceRevision:Revision.nullable(),
}).strict().refine(p=>p.placeKind==='SECTOR'||p.approaches.length===0&&p.ownerContext.length===0,'Only Sectors receive approach associations')
  .refine(p=>p.placeKind==='SECTOR'?p.preferenceRevision!==null:p.preferenceRevision===null,'Only Sectors have preference revisions');
export type RockdevAccessPlaceResponseV3=z.infer<typeof RockdevAccessPlaceResponseV3Schema>;
export const RockdevParkingContextV3Schema=z.object({schemaVersion:z.literal(3),contract:z.literal(ROCKDEV_ACCESS_V3_CONTRACT),
  parkingId:UuidSchema,parkingRevision:Revision,ownerContext:Contexts,sectorNames:z.array(z.object({sectorId:UuidSchema,name:Name}).strict()).max(4096),
}).strict();
export const ApproachQueryV3Schema=z.object({characteristicFilters:CharacteristicFilterQuerySchema}).strict()
  .refine(q=>q.characteristicFilters.every(f=>['APPROACH_DISTANCE','APPROACH_STEEPNESS','APPROACH_SAFETY'].includes(f.key)),
    'Only complete approach path characteristics apply to this query');
export function matchesApproachPathFiltersV3(path:ApproachPathRecordV3,filters:z.infer<typeof CharacteristicFilterQuerySchema>):boolean{
  return filters.every(f=>{const value=f.key==='APPROACH_DISTANCE'?(path.distanceRating?.geometryRevision===path.geometryRevision?{stars:path.distanceRating.stars}:approachDistanceCharacteristic(path.distanceMetres)):
    path.characteristics.find(c=>c.key===f.key&&c.status==='ACTIVE'&&c.geometryRevision===path.geometryRevision)?.value;
    return value!==undefined&&(!('acceptedStars' in f)||!f.acceptedStars||f.acceptedStars.includes(value.stars));});
}
