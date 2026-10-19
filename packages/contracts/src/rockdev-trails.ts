import {z} from 'zod';
import {OptionalPathNameSchema,PatchPathNameSchema} from './path-name.js';
import {IsoDateTimeSchema,UuidSchema} from './common.js';
import {ApproachSectionSchema,approachLength,type ApproachSection} from './approach-network.js';
import {pathReadiness} from './path-evidence.js';

export const MAXIMUM_TRAIL_VERTICES=16_384;
export const TrailCoordinateSchema=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-85).max(85)]);
export type TrailCoordinate=z.infer<typeof TrailCoordinateSchema>;
export const TrailDifficultySchema=z.enum(['T1','T2','T3','T4','T5','T6']);
export const TrailGeometrySchema=z.object({type:z.literal('LineString'),coordinates:z.array(TrailCoordinateSchema)
  .min(2).max(MAXIMUM_TRAIL_VERTICES)}).strict().refine(geometry=>geometry.coordinates.some(point=>
    point[0]!==geometry.coordinates[0]![0]||point[1]!==geometry.coordinates[0]![1]),'Draw a trail with at least two different points.');
export const TrailFieldsSchema=z.object({name:OptionalPathNameSchema,notes:z.string().max(10_000),
  sections:z.array(ApproachSectionSchema).min(1).max(128).optional(),difficulty:TrailDifficultySchema.nullable(),geometry:TrailGeometrySchema}).strict();
export type TrailFields=z.infer<typeof TrailFieldsSchema>;
export function trailFields(value:TrailFields):TrailFields{const {name,notes,difficulty,geometry,sections}=value;return {name,notes,difficulty,geometry,...(sections?{sections}:{})};}
/** Where a trail stands relative to OpenStreetMap. Derived when reading; never stored. */
export const TrailOsmStatusSchema=z.object({status:z.enum(['ROCKDEV','IN_CONTRIBUTION','AWAITING_REFRESH','OSM','MIXED']),
  ready:z.boolean(),missing:z.array(z.object({segmentId:UuidSchema,issues:z.array(z.string().max(300)).max(10)}).strict()).max(512),
  contributionIds:z.array(UuidSchema).max(32)}).strict();
export type TrailOsmStatus=z.infer<typeof TrailOsmStatusSchema>;
export const TrailRecordSchema=TrailFieldsSchema.extend({osm:TrailOsmStatusSchema.optional(),trailId:UuidSchema,revision:z.number().int().positive().safe(),
  distanceMetres:z.number().finite().positive(),createdBy:UuidSchema,updatedBy:UuidSchema,createdAt:IsoDateTimeSchema,
  updatedAt:IsoDateTimeSchema,retiredAt:IsoDateTimeSchema.nullable()}).strict();
export type TrailRecord=z.infer<typeof TrailRecordSchema>;
const Mutation={mutationId:UuidSchema,observedAt:IsoDateTimeSchema};
export const TrailCreateRequestSchema=TrailFieldsSchema.extend({...Mutation,trailId:UuidSchema}).strict();
export const TrailUpdateRequestSchema=TrailFieldsSchema.extend({name:PatchPathNameSchema,...Mutation,expectedRevision:z.number().int().positive().safe()}).strict();
export const TrailRetireRequestSchema=z.object({...Mutation,expectedRevision:z.number().int().positive().safe()}).strict();
export const TrailMutationResponseSchema=z.object({mutationId:UuidSchema,record:TrailRecordSchema}).strict();
export type TrailMutationResponse=z.infer<typeof TrailMutationResponseSchema>;
export const TrailBoundsSchema=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-85).max(85),
  z.number().finite().min(-180).max(180),z.number().finite().min(-85).max(85)]).refine(b=>b[0]<b[2]&&b[1]<b[3],'Invalid trail map bounds');
export const TrailQuerySchema=z.object({bbox:z.preprocess(value=>typeof value==='string'?value.split(',').map(Number):value,TrailBoundsSchema).optional(),
  search:z.string().trim().max(240).optional(),cursor:UuidSchema.optional(),limit:z.coerce.number().int().min(1).max(200).default(100)}).strict();
export const TrailListSchema=z.object({records:z.array(TrailRecordSchema).max(200),nextCursor:UuidSchema.nullable()}).strict();
export const OfflineTrailSelectionSchema=z.array(UuidSchema).max(500).refine(ids=>new Set(ids).size===ids.length,'Trail selections must be unique');
export const OfflineTrailContextSchema=z.object({selectedIds:OfflineTrailSelectionSchema,records:z.array(TrailRecordSchema).max(500)}).strict()
  .superRefine((context,ctx)=>{if(new Set(context.records.map(record=>record.trailId)).size!==context.records.length||
    context.selectedIds.length!==context.records.length||context.records.some(record=>!context.selectedIds.includes(record.trailId)))
      ctx.addIssue({code:'custom',message:'Every saved trail must have its complete retained record'});
    if(new TextEncoder().encode(JSON.stringify(context)).length>16_777_216)ctx.addIssue({code:'custom',message:'Save fewer trails in this workspace'});});
export type OfflineTrailContext=z.infer<typeof OfflineTrailContextSchema>;

export class RockdevTrailError extends Error{
  constructor(readonly code:'trail_not_found'|'trail_retired'|'revision_conflict'|'idempotency_conflict'|'trail_limit',message:string,
    readonly current?:TrailRecord){super(message);}
}
export function createTrailRecord(actor:string,trailId:string,fields:TrailFields,at:string):TrailRecord{
  const value=TrailFieldsSchema.parse(trailFields(fields));
  return TrailRecordSchema.parse({...value,trailId,revision:1,distanceMetres:approachLength(value.geometry.coordinates),
    createdBy:actor,updatedBy:actor,createdAt:at,updatedAt:at,retiredAt:null});
}
export function updateTrailRecord(current:TrailRecord,actor:string,revision:number,fields:TrailFields|null,at:string):TrailRecord{
  if(current.retiredAt)throw new RockdevTrailError('trail_retired','This trail has been retired. Your draft is preserved.',current);
  if(current.revision!==revision)throw new RockdevTrailError('revision_conflict','This trail changed. Compare your draft with the current trail before saving.',current);
  const value=TrailFieldsSchema.parse(trailFields(fields??current));
  return TrailRecordSchema.parse({...current,...value,revision:current.revision+1,updatedBy:actor,updatedAt:at,
    distanceMetres:approachLength(value.geometry.coordinates),retiredAt:fields===null?at:null});
}

/** Section-by-section OSM state of a trail: mapped (FOLLOW) and verified sections are OSM; the rest are RockDev's,
 * possibly awaiting a refresh after publication or included in an open contribution. */
export function trailOsmStatus(sections:readonly ApproachSection[]|undefined,openContributions:readonly {id:string;segmentIds:readonly string[]}[]):TrailOsmStatus{
  const states:TrailOsmStatus['status'][]=[],missing:TrailOsmStatus['missing']=[],contributionIds=new Set<string>();
  for(const section of sections??[]){
    if(section.mode==='FOLLOW'||section.backing==='OSM'){states.push('OSM');continue;}
    if(section.traversal||!section.path||section.path.classification==='OFF_PATH')continue;
    if(section.backing==='AWAITING_REFRESH'){states.push('AWAITING_REFRESH');continue;}
    const open=openContributions.filter(c=>c.segmentIds.includes(section.path!.segmentId));
    for(const c of open)contributionIds.add(c.id);
    states.push(open.length?'IN_CONTRIBUTION':'ROCKDEV');
    const issues=pathReadiness(section.path);if(issues.length)missing.push({segmentId:section.path.segmentId,issues:issues.slice(0,10)});
  }
  const unique=[...new Set(states)];
  return TrailOsmStatusSchema.parse({status:unique.length===1?unique[0]:unique.length?'MIXED':'ROCKDEV',ready:missing.length===0&&states.some(s=>s==='ROCKDEV'),
    missing,contributionIds:[...contributionIds].slice(0,32)});
}
