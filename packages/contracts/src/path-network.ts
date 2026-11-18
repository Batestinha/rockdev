import {z} from 'zod';
import {UuidSchema,IsoDateTimeSchema} from './common.js';
import {PathSegmentRecordSchema,PathSectionMetadataSchema,type PathSectionMetadata} from './path-evidence.js';
import {PathTopologySchema,PathOsmOriginSchema,PATH_SAC_SCALES,type PathTopology} from './path-topology.js';
import {ApproachCoordinateSchema,approachLength,joinApproachCoordinates,traversePath,pathNodeIndex,type ApproachCoordinate,type ApproachSection} from './approach-network.js';
import {approachComponentIdentity} from './shared-approach-model.js';
import {canonicalJson} from './canonical-json.js';
import {nearestPathPoint} from './path-endpoints.js';

export const PathNetworkSectionSchema=PathSegmentRecordSchema.extend({topology:PathTopologySchema,
  promotion:z.enum(['LOCAL','AWAITING_REFRESH','OSM']).optional(),verifiedReleaseId:z.string().max(240).optional(),
}).strict().refine(v=>v.coordinates.length===v.topology.nodeIds.length&&(!v.topology.osm||v.topology.osm.nodeIds.length===v.coordinates.length),'Every path vertex must reference a node');
export type PathNetworkSection=z.infer<typeof PathNetworkSectionSchema>;
export const PathNetworkUpsertSchema=z.object({expectedRevision:z.number().int().nonnegative().safe(),
  metadata:PathSectionMetadataSchema,coordinates:z.array(ApproachCoordinateSchema).min(2).max(4096),topology:PathTopologySchema}).strict()
  .refine(v=>v.coordinates.length===v.topology.nodeIds.length&&(!v.topology.osm||v.topology.osm.nodeIds.length===v.coordinates.length),'Every path vertex must reference a node');
export const PathNetworkEditSchema=z.object({mutationId:UuidSchema,observedAt:IsoDateTimeSchema,
  upserts:z.array(PathNetworkUpsertSchema).max(128),
  replacements:z.array(z.object({segmentId:UuidSchema,expectedRevision:z.number().int().positive().safe(),
    children:z.array(UuidSchema).min(2).max(128)}).strict()).max(128),
}).strict().refine(v=>v.upserts.length>0&&new Set(v.upserts.map(s=>s.metadata.segmentId)).size===v.upserts.length,'Choose unique path sections');
export type PathNetworkEdit=z.infer<typeof PathNetworkEditSchema>;
/** A live trail or approach that uses a section, with its name or retained automatic name. Display only, never OSM name evidence. */
export const PathNetworkOwnerSchema=z.object({kind:z.enum(['TRAIL','APPROACH']),id:UuidSchema,name:z.string().max(240).nullable()}).strict();
export type PathNetworkOwner=z.infer<typeof PathNetworkOwnerSchema>;
export const PathNetworkOwnersSchema=z.record(UuidSchema,z.array(PathNetworkOwnerSchema).max(16));
export type PathNetworkOwners=z.infer<typeof PathNetworkOwnersSchema>;
export const PathNetworkPageSchema=z.object({sections:z.array(PathNetworkSectionSchema).max(200),owners:PathNetworkOwnersSchema.optional(),nextCursor:UuidSchema.nullable()}).strict();
/** Ground or OSM name first, then the first trail's name, then the first approach's; undefined when nothing names the section. */
export function pathSectionName(metadata:PathSectionMetadata,owners:readonly PathNetworkOwner[]=[]):string|undefined{
  const named=pathTags(metadata).name;if(named)return named;
  const owner=owners.find(o=>o.kind==='TRAIL'&&o.name)??owners.find(o=>o.name);
  if(!owner?.name)return undefined;
  const others=owners.filter(o=>o.name&&o!==owner).length;return others?`${owner.name} +${others}`:owner.name;
}
export const PathNetworkQuerySchema=z.object({bbox:z.preprocess(v=>typeof v==='string'?v.split(',').map(Number):v,
  z.tuple([z.number().min(-180).max(180),z.number().min(-85).max(85),z.number().min(-180).max(180),z.number().min(-85).max(85)]).optional()),
  search:z.string().max(240).optional(),cursor:UuidSchema.optional(),limit:z.coerce.number().int().min(1).max(200).default(100)}).strict();
export const PathNetworkImportSchema=z.object({mutationId:UuidSchema,observedAt:IsoDateTimeSchema,
  origin:PathOsmOriginSchema,wayId:z.number().int().positive().safe()}).strict();

export const PATH_ATTRIBUTE_TAGS={realName:'name',highway:'highway',surface:'surface',widthMetres:'width',trailVisibility:'trail_visibility',
  sacScale:'sac_scale',access:'access',foot:'foot',steps:'step_count'} as const;
export function pathTags(metadata:PathSectionMetadata):Record<string,string>{
  const tags={...metadata.attributes.tags};
  for(const [field,key] of Object.entries(PATH_ATTRIBUTE_TAGS)){
    const value=metadata.attributes[field as keyof typeof PATH_ATTRIBUTE_TAGS];if(value!==undefined)tags[key]=String(value);
  }return tags;
}
export function pathDifficulty(sections:readonly ApproachSection[]):{difficulty:'T1'|'T2'|'T3'|'T4'|'T5'|'T6'|null;scale:string|null;ungraded:number}{
  const values=sections.flatMap(s=>s.mode==='FREE'?[s.path?pathTags(s.path).sac_scale:undefined]:[undefined]);
  let maximum=-1,ungraded=0;
  for(const value of values){const rank=PATH_SAC_SCALES.indexOf(value as typeof PATH_SAC_SCALES[number]);if(rank<0)ungraded++;else maximum=Math.max(maximum,rank);}
  // `strolling` (index 0) is an OSM extension below T1; it is a known, easiest grade rather than unknown.
  return {difficulty:maximum<0?null:`T${Math.max(1,maximum)}` as 'T1',scale:maximum<0?null:PATH_SAC_SCALES[maximum]!,ungraded};
}
export function pathNodeIdentity(sectionId:string,index:number){return approachComponentIdentity(sectionId,`path-node:${index}`);}
export function osmPathIdentity(origin:string,kind:'way'|'node',id:number){
  return approachComponentIdentity('c7bca1e2-a1e4-4b2c-8734-924d06f3a996',`${origin}:${kind}:${id}`);
}
export function defaultPathTopology(id:string,coordinates:ApproachCoordinate[]):PathTopology{
  const nodeIds=coordinates.map((_p,i)=>pathNodeIdentity(id,i));
  if(coordinates.length>2&&canonicalJson(coordinates[0])===canonicalJson(coordinates.at(-1)))nodeIds[nodeIds.length-1]=nodeIds[0]!;
  return {nodeIds};
}
export function networkSectionTraversal(record:PathNetworkSection,from=0,to=record.coordinates.length-1):ApproachSection{
  if(from===to||!record.coordinates[from]||!record.coordinates[to])throw Error('Choose two different path points');
  const ids=record.topology.nodeIds;
  const traversal={fromNodeId:ids[from]!,toNodeId:ids[to]!,
    fromOccurrence:ids.slice(0,from).filter(id=>id===ids[from]).length,toOccurrence:ids.slice(0,to).filter(id=>id===ids[to]).length};
  const coordinates=traversePath(record.coordinates,traversal,record.topology.nodeIds);
  const slice=<T>(values:T[])=>from<to?values.slice(from,to+1):values.slice(to,from+1).reverse();
  return {mode:'FREE',path:record.metadata,coordinates,traversal,topology:{...record.topology,nodeIds:slice(ids),
    ...(record.topology.osm?{osm:{...record.topology.osm,nodeIds:slice(record.topology.osm.nodeIds)}}:{})}};
}
/** Resolve a saved traversal through a split without rerouting or percentage drift. */
export function resolvePathTraversal(saved:Extract<ApproachSection,{mode:'FREE'}>,leaves:PathNetworkSection[]):ApproachSection[]{
  if(!leaves.length)throw Error('This shared path is unavailable');
  const allIds=leaves.flatMap((s,i)=>i?s.topology.nodeIds.slice(1):s.topology.nodeIds);
  joinApproachCoordinates(leaves.map(s=>s.coordinates));
  for(let i=1;i<leaves.length;i++)if(leaves[i-1]!.topology.nodeIds.at(-1)!==leaves[i]!.topology.nodeIds[0])throw Error('Shared path sections lost their junction identity');
  const range=saved.traversal;
  let from=range&&'fromNodeId' in range?range.fromNodeId:saved.topology?.nodeIds[0]??allIds[0]!,
    to=range&&'toNodeId' in range?range.toNodeId:saved.topology?.nodeIds.at(-1)??allIds.at(-1)!;
  if(range&&'fromFraction' in range&&range.anchors){
    const joined=joinApproachCoordinates(leaves.map(s=>s.coordinates)),lengths=[0];
    for(let i=1;i<joined.length;i++)lengths.push(lengths[i-1]!+approachLength([joined[i-1]!,joined[i]!]));
    const distance=(anchor:NonNullable<typeof range.anchors>[number])=>{
      const a=allIds.indexOf(anchor.start),b=allIds.indexOf(anchor.end);
      if(a<0||b<=a||allIds.lastIndexOf(anchor.start)!==a||allIds.lastIndexOf(anchor.end)!==b)throw Error('Restore the recorded trail junctions before updating this traversal');
      return lengths[a]!+(lengths[b]!-lengths[a]!)*anchor.fraction;
    };
    const start=distance(range.anchors[0]),end=distance(range.anchors[1]),reverse=start>end;
    let offset=0;
    const parts:ApproachSection[]=[];
    for(const leaf of leaves){
      const span=approachLength(leaf.coordinates),lo=Math.max(offset,Math.min(start,end)),hi=Math.min(offset+span,Math.max(start,end));
      if(hi-lo>.001){
        const fromFraction=((reverse?hi:lo)-offset)/span,toFraction=((reverse?lo:hi)-offset)/span;
        const local=(f:number)=>{const at=f*span;let current=0;
          for(let i=1;i<leaf.coordinates.length;i++){const next=current+approachLength(leaf.coordinates.slice(i-1,i+1));
            if(next>current&&(next>=at-1e-7||i===leaf.coordinates.length-1))return {start:leaf.topology.nodeIds[i-1]!,end:leaf.topology.nodeIds[i]!,fraction:Math.max(0,Math.min(1,(at-current)/(next-current)))};
            current=next;}throw Error('Zero length trail section');};
        const traversal={fromFraction,toFraction,anchors:[local(fromFraction),local(toFraction)] as [NonNullable<typeof range.anchors>[number],NonNullable<typeof range.anchors>[number]]};
        parts.push({mode:'FREE',path:leaf.metadata,coordinates:traversePath(leaf.coordinates,traversal),traversal,backing:'ROCKDEV'});
      }
      offset+=span;
    }
    if(!parts.length)throw Error('A shared path lost its saved traversal');
    return reverse?parts.reverse():parts;
  }
  if(range&&'fromFraction' in range){
    // Legacy boundaries are retained exactly; migration never invents a match.
    const pointIds=(point:ApproachCoordinate)=>leaves.flatMap(s=>s.coordinates.flatMap((p,i)=>canonicalJson(p)===canonicalJson(point)?[s.topology.nodeIds[i]!]:[]));
    const a=pointIds(saved.coordinates[0]!),b=pointIds(saved.coordinates.at(-1)!);
    if(!a.length||!b.length)throw Error('Retained partial path needs its original entry and exit restored');from=a[0]!;to=b.at(-1)!;
  }
  let a=pathNodeIndex(allIds,from,range&&'fromNodeId' in range?range.fromOccurrence:undefined),
    b=range&&'fromNodeId' in range&&range.toOccurrence!==undefined?pathNodeIndex(allIds,to,range.toOccurrence):from===to?allIds.lastIndexOf(to):allIds.indexOf(to);
  // An owner using the whole section follows a new revision of its geometry, whose vertices have new identities.
  // An explicit partial traversal never guesses a new entry or exit.
  if(!range&&(a<0||b<0||a===b)){a=0;b=allIds.length-1;}
  if(a<0||b<0||a===b)throw Error('A shared path lost its entry or exit connection');
  const reverse=a>b;
  const result:ApproachSection[]=[];
  let offset=0;
  for(const record of leaves){
    const endOffset=offset+record.coordinates.length-1,start=Math.max(offset,Math.min(a,b))-offset,end=Math.min(endOffset,Math.max(a,b))-offset;
    if(start>=0&&end>start){const section=networkSectionTraversal(record,reverse?end:start,reverse?start:end);
      if(!saved.traversal&&!reverse&&start===0&&end===record.coordinates.length-1&&section.mode==='FREE')delete section.traversal;
      result.push(section);
    }
    offset=endOffset;
  }
  if(!result.length)throw Error('A shared path lost its saved traversal');return reverse?result.reverse():result;
}
export function splitPathSection(record:PathNetworkSection,vertex:number,mutationId:string):PathNetworkEdit{
  if(vertex<=0||vertex>=record.coordinates.length-1)throw Error('Choose an interior point to split');
  const children=[approachComponentIdentity(mutationId,'before'),approachComponentIdentity(mutationId,'after')];
  const upserts=children.map((segmentId,i)=>({expectedRevision:0,
    metadata:{...record.metadata,segmentId,revision:1,derivedFrom:[...record.metadata.derivedFrom,{segmentId:record.metadata.segmentId,revision:record.metadata.revision}]},
    coordinates:i?record.coordinates.slice(vertex):record.coordinates.slice(0,vertex+1),
    topology:{...record.topology,nodeIds:i?record.topology.nodeIds.slice(vertex):record.topology.nodeIds.slice(0,vertex+1),
      ...(record.topology.osm?{osm:{...record.topology.osm,nodeIds:i?record.topology.osm.nodeIds.slice(vertex):record.topology.osm.nodeIds.slice(0,vertex+1)}}:{})}}));
  return PathNetworkEditSchema.parse({mutationId,observedAt:new Date().toISOString(),upserts,replacements:[{segmentId:record.metadata.segmentId,expectedRevision:record.metadata.revision,children}]});
}
/** An explicit attachment adds a shared node without moving the selected path. */
export function insertPathJunction(record:PathNetworkSection,point:ApproachCoordinate,nodeId:string){
  UuidSchema.parse(nodeId);const hit=nearestPathPoint(record.coordinates,point);
  const vertex=hit.fraction===0?hit.edge:hit.fraction===1?hit.edge+1:undefined;
  if(vertex!==undefined)return {section:record,vertex,changed:false};
  const section=structuredClone(record),index=hit.edge+1;section.coordinates.splice(index,0,hit.coordinate);
  section.topology.nodeIds.splice(index,0,nodeId);section.topology.osm?.nodeIds.splice(index,0,null);
  section.metadata.revision++;return {section,vertex:index,changed:true};
}
export function validatePathReplacement(parent:PathNetworkSection,children:PathNetworkSection[]){
  const coordinates=joinApproachCoordinates(children.map(s=>s.coordinates)),ids=children.flatMap((s,i)=>i?s.topology.nodeIds.slice(1):s.topology.nodeIds);
  if(ids[0]!==parent.topology.nodeIds[0]||ids.at(-1)!==parent.topology.nodeIds.at(-1)||approachLength(coordinates)<=0)
    throw Error('A split must preserve both ends of the original shared path');
  let offset=0;for(const id of parent.topology.nodeIds){const i=ids.indexOf(id,offset);if(i<0)throw Error('Splitting must preserve original nodes in order');offset=i+1;}
}
