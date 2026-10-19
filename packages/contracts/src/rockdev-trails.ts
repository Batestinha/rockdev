import {z} from 'zod';
import {OptionalPathNameSchema,PatchPathNameSchema} from './path-name.js';
import {IsoDateTimeSchema,UuidSchema} from './common.js';
import {ApproachSectionSchema,approachLength,type ApproachSection} from './approach-network.js';
import {pathReadiness} from './path-evidence.js';
import {nearestPathPoint} from './path-endpoints.js';

export const MAXIMUM_TRAIL_VERTICES=16_384;
export const TrailCoordinateSchema=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-85).max(85)]);
export type TrailCoordinate=z.infer<typeof TrailCoordinateSchema>;
export const TrailDifficultySchema=z.enum(['T1','T2','T3','T4','T5','T6']);
const distinct=(points:readonly TrailCoordinate[])=>points.some(point=>point[0]!==points[0]![0]||point[1]!==points[0]![1]);
const TrailLineSchema=z.object({type:z.literal('LineString'),coordinates:z.array(TrailCoordinateSchema)
  .min(2).max(MAXIMUM_TRAIL_VERTICES)}).strict().refine(geometry=>distinct(geometry.coordinates),'Draw a trail with at least two different points.');
/** A branching trail: one line per continuous run of its sections, joined at shared points. */
const TrailBranchesSchema=z.object({type:z.literal('MultiLineString'),coordinates:z.array(z.array(TrailCoordinateSchema).min(2)).min(2).max(512)}).strict()
  .refine(geometry=>geometry.coordinates.every(distinct),'Every branch needs at least two different points.')
  .refine(geometry=>geometry.coordinates.reduce((n,line)=>n+line.length,0)<=MAXIMUM_TRAIL_VERTICES,'This trail has too many points.');
export const TrailGeometrySchema=z.union([TrailLineSchema,TrailBranchesSchema]);
export type TrailGeometry=z.infer<typeof TrailGeometrySchema>;
/** Each line of a trail: one for a simple trail, one per branch run otherwise. */
export function trailLines(geometry:TrailGeometry):TrailCoordinate[][]{return geometry.type==='LineString'?[geometry.coordinates]:geometry.coordinates;}
/** A representative point for naming: the middle of the first line. */
export function trailMidpoint(geometry:TrailGeometry):TrailCoordinate{const line=trailLines(geometry)[0]!;return line[Math.floor(line.length/2)]!;}
export function trailLength(geometry:TrailGeometry){return trailLines(geometry).reduce((n,line)=>n+approachLength(line),0);}
/** Consecutive sections that continue each other form one branch run. */
export function trailBranchRuns<T extends ApproachSection>(sections:readonly T[]):T[][]{
  const runs:T[][]=[];
  for(const section of sections){const end=runs.at(-1)?.at(-1)?.coordinates.at(-1),start=section.coordinates[0]!;
    if(end&&end[0]===start[0]&&end[1]===start[1])runs.at(-1)!.push(section);else runs.push([section]);}
  return runs;
}
/** Consecutive sections that continue each other form one line; a gap starts a new branch line. */
export function trailGeometryFromSections(sections:readonly ApproachSection[]):TrailGeometry{
  const lines=trailBranchRuns(sections).map(run=>run.flatMap((section,i)=>i?section.coordinates.slice(1):[...section.coordinates]));
  return lines.length===1?{type:'LineString',coordinates:lines[0]!}:{type:'MultiLineString',coordinates:lines};
}
/** Sections are one trail only when every one is reachable from the first through shared points. */
export function trailSectionsConnected(sections:readonly ApproachSection[]):boolean{
  if(sections.length<2)return true;
  const key=(p:readonly number[])=>`${p[0]},${p[1]}`,reached=new Set([0]),points=new Set(sections[0]!.coordinates.map(key));
  for(let grew=true;grew;){grew=false;
    sections.forEach((section,index)=>{if(reached.has(index)||!section.coordinates.some(p=>points.has(key(p))))return;
      reached.add(index);for(const p of section.coordinates)points.add(key(p));grew=true;});}
  return reached.size===sections.length;
}
/** Trails meet where one ends this close to another's line. */
export const TRAIL_JOIN_METRES=3;
type JunctionSection=Extract<ApproachSection,{mode:'FREE'}>;
/** Connect sections that touch without sharing a point: repeatedly attach the closest free end of one
 * group to the nearest point of another group's RockDev line by inserting that end as a shared vertex.
 * Mapped (OSM) and partial sections never receive a vertex. Returns the changed segment ids;
 * throws when a group stays further than `maximumMetres` from the rest. */
export function joinTrailSections(sections:ApproachSection[],maximumMetres=TRAIL_JOIN_METRES):string[]{
  const key=(p:readonly number[])=>`${p[0]},${p[1]}`,changed=new Set<string>();
  const groups=()=>{const parent=sections.map((_s,i)=>i),find=(i:number):number=>parent[i]===i?i:(parent[i]=find(parent[i]!));
    const owner=new Map<string,number>();
    sections.forEach((section,i)=>{for(const p of section.coordinates){const k=key(p),j=owner.get(k);if(j===undefined)owner.set(k,i);else parent[find(i)]=find(j);}});
    return sections.map((_s,i)=>find(i));};
  for(let group=groups();new Set(group).size>1;group=groups()){
    let best:{receiver:number;point:TrailCoordinate;nodeId:string;edge:number;fraction:number;distance:number}|undefined;
    sections.forEach((end,i)=>{if(end.mode!=='FREE'||!end.topology)return;
      for(const [index,point] of [[0,end.coordinates[0]!],[end.coordinates.length-1,end.coordinates.at(-1)!]] as const)
        sections.forEach((receiver,j)=>{if(group[i]===group[j]||receiver.mode!=='FREE'||!receiver.path||!receiver.topology||receiver.traversal||receiver.backing==='OSM')return;
          const hit=nearestPathPoint(receiver.coordinates,point);
          if(hit.distanceMetres<=maximumMetres&&(!best||hit.distanceMetres<best.distance))
            best={receiver:j,point:[...point] as TrailCoordinate,nodeId:end.topology!.nodeIds[index]!,edge:hit.edge,fraction:hit.fraction,distance:hit.distanceMetres};});});
    if(!best)throw new RockdevTrailError('trail_disconnected',`These trails do not meet. Trails can be joined where they touch, within ${maximumMetres} m.`);
    const receiver=sections[best.receiver] as JunctionSection,last=receiver.coordinates.length-1;
    // The end keeps its exact position; the receiving line gains it as a vertex (a kink of at most the join distance).
    const at=best.fraction===0&&best.edge===0?0:best.fraction===1&&best.edge===last-1?last+1:best.edge+1;
    const coordinates=[...receiver.coordinates],nodeIds=[...receiver.topology!.nodeIds];
    coordinates.splice(at,0,best.point);nodeIds.splice(at,0,best.nodeId);
    sections[best.receiver]={...receiver,coordinates,topology:{...receiver.topology!,nodeIds,
      ...(receiver.topology!.osm?{osm:{...receiver.topology!.osm,nodeIds:(()=>{const ids=[...receiver.topology!.osm!.nodeIds];ids.splice(at,0,null);return ids;})()}}:{})}};
    changed.add(receiver.path!.segmentId);
  }
  return [...changed];
}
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
  updatedAt:IsoDateTimeSchema,retiredAt:IsoDateTimeSchema.nullable(),
  /** Set when this trail was retired by merging it into another. */mergedInto:UuidSchema.optional()}).strict();
export type TrailRecord=z.infer<typeof TrailRecordSchema>;
const Mutation={mutationId:UuidSchema,observedAt:IsoDateTimeSchema};
export const TrailCreateRequestSchema=TrailFieldsSchema.extend({...Mutation,trailId:UuidSchema}).strict();
export const TrailUpdateRequestSchema=TrailFieldsSchema.extend({name:PatchPathNameSchema,...Mutation,expectedRevision:z.number().int().positive().safe()}).strict();
export const TrailRetireRequestSchema=z.object({...Mutation,expectedRevision:z.number().int().positive().safe()}).strict();
const Revision=z.number().int().positive().safe();
/** Join trails into the first one; the others are retired with `mergedInto`. */
export const TrailMergeRequestSchema=z.object({...Mutation,trails:z.array(z.object({trailId:UuidSchema,expectedRevision:Revision}).strict()).min(2).max(32)
  .refine(trails=>new Set(trails.map(t=>t.trailId)).size===trails.length,'Choose each trail once')}).strict();
/** Move some sections of a trail into a new trail of their own. */
export const TrailSplitRequestSchema=z.object({...Mutation,expectedRevision:Revision,newTrailId:UuidSchema,
  segmentIds:z.array(UuidSchema).min(1).max(128).refine(ids=>new Set(ids).size===ids.length,'Choose each section once')}).strict();
export const TrailMergeResponseSchema=z.object({mutationId:UuidSchema,record:TrailRecordSchema,retired:z.array(TrailRecordSchema).max(31)}).strict();
export const TrailSplitResponseSchema=z.object({mutationId:UuidSchema,record:TrailRecordSchema,created:TrailRecordSchema}).strict();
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
  constructor(readonly code:'trail_not_found'|'trail_retired'|'revision_conflict'|'idempotency_conflict'|'trail_limit'|'trail_disconnected'|'osm_owned_section',message:string,
    readonly current?:TrailRecord){super(message);}
}
export function createTrailRecord(actor:string,trailId:string,fields:TrailFields,at:string):TrailRecord{
  const value=TrailFieldsSchema.parse(trailFields(fields));
  return TrailRecordSchema.parse({...value,trailId,revision:1,distanceMetres:trailLength(value.geometry),
    createdBy:actor,updatedBy:actor,createdAt:at,updatedAt:at,retiredAt:null});
}
export function updateTrailRecord(current:TrailRecord,actor:string,revision:number,fields:TrailFields|null,at:string):TrailRecord{
  if(current.retiredAt)throw new RockdevTrailError('trail_retired','This trail has been retired. Your draft is preserved.',current);
  if(current.revision!==revision)throw new RockdevTrailError('revision_conflict','This trail changed. Compare your draft with the current trail before saving.',current);
  const value=TrailFieldsSchema.parse(trailFields(fields??current));
  return TrailRecordSchema.parse({...current,...value,revision:current.revision+1,updatedBy:actor,updatedAt:at,
    distanceMetres:trailLength(value.geometry),retiredAt:fields===null?at:null});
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
