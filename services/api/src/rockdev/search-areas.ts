// Search areas people created, with what exploring them has established so far. The areas belong to RockExplorer;
// this reads the copy RockDev already keeps and sends every change to the owner. Busted and completed areas are each
// asked for by name; neither comes back by default. Archived areas are not exploration and are never listed.
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z,ZodError} from 'zod';
import type {RockdevPermissionKey} from '@topomare/rockdev-contracts';
import {ClimbingRecordSchema,RecordIdSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {ExplorationCommandSchema} from '@topomare/rockexplorer/climbing/place-command';
import {explorationSummary} from '@topomare/rockexplorer/climbing/search-area-exploration';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingEditorPlaceMutationSchema} from '@topomare/rockexplorer/climbing/editor-places';
import type {DatabasePool} from '../database.js';
import type {RockdevActor} from '../platform-rockdev-authorization-provider.js';

export const SEARCH_AREAS_CONTRACT='topomare.rockdev.search-areas.v1' as const;
const Flag=z.enum(['true','false']).transform(value=>value==='true');
export const SearchAreaQuerySchema=z.object({
  west:z.coerce.number().min(-180).max(180).optional(),south:z.coerce.number().min(-90).max(90).optional(),
  east:z.coerce.number().min(-180).max(180).optional(),north:z.coerce.number().min(-90).max(90).optional(),
  busted:Flag.default('false'),completed:Flag.default('false'),
}).strict().refine(q=>[q.west,q.south,q.east,q.north].every(n=>n===undefined)||[q.west,q.south,q.east,q.north].every(n=>n!==undefined)&&q.south!<=q.north!,
  'Bounds are given completely or not at all');
/** One explicit step of exploring an area. A find is never one: the owner records discoveries itself. */
export const SearchAreaExplorationRequestSchema=z.object({
  mutationId:z.string().uuid(),expectedAggregateRevision:z.number().int().positive(),reason:z.string().trim().max(1000).optional(),
  action:ExplorationCommandSchema.shape.action,
}).strict();
export type SearchAreaState='OPEN'|'COMPLETED'|'BUSTED';
const SearchedPatch=z.object({id:z.string().uuid(),whole:z.boolean(),geometry:z.unknown().nullable(),actor:z.string(),searchedAt:z.string().nullable(),
  recordedAt:z.string(),explorationRevision:z.number().int().positive()}).strict();
export const SearchAreaSchema=z.object({
  id:z.string(),name:z.string(),revision:z.number().int().positive(),target:z.enum(['BOULDER','CLIFF']),
  /** COMPLETED also covers an area that an earlier version closed at its first find and that was not opened again. */
  state:z.enum(['OPEN','COMPLETED','BUSTED']),closedByFirstFind:z.boolean(),
  location:z.object({type:z.literal('Point'),coordinates:z.tuple([z.number(),z.number()])}).nullable(),
  footprint:z.object({type:z.enum(['Polygon','MultiPolygon']),coordinates:z.array(z.unknown())}).nullable(),
  exploration:z.object({
    revision:z.number().int().positive(),reopened:z.number().int().nonnegative(),
    /** Climbing places found inside the area. */
    discoveries:z.number().int().nonnegative(),placeIds:z.array(z.string()),
    /** Ground people recorded as searched. Share and area are null until someone records any: unknown, never zero. */
    searched:z.object({share:z.number().min(0).max(1).nullable(),squareMetres:z.number().nonnegative().nullable(),
      areaSquareMetres:z.number().nonnegative().nullable(),patches:z.number().int().nonnegative()}).strict(),
  }).strict(),
  searchedGround:z.array(SearchedPatch),
  updatedAt:z.string(),
}).strict();
export const SearchAreaPageSchema=z.object({contract:z.literal(SEARCH_AREAS_CONTRACT),areas:z.array(SearchAreaSchema),
  /** Areas in the copy that this version could not read. They are not lost; they are not shown. */
  unreadable:z.number().int().nonnegative()}).strict();
export type SearchArea=z.infer<typeof SearchAreaSchema>;

function bounds(record:ClimbingRecord):[number,number,number,number]|null{
  const points:number[][]=[];
  const walk=(value:unknown)=>{if(Array.isArray(value)){if(typeof value[0]==='number')points.push(value as number[]);else value.forEach(walk);}};
  walk(record.spatial.footprint?.coordinates);if(!points.length&&record.spatial.point)points.push(record.spatial.point.coordinates as number[]);
  if(!points.length)return null;
  return [Math.min(...points.map(p=>p[0]!)),Math.min(...points.map(p=>p[1]!)),Math.max(...points.map(p=>p[0]!)),Math.max(...points.map(p=>p[1]!))];
}
export function searchAreaOf(record:ClimbingRecord,updatedAt:string):SearchArea{
  const summary=explorationSummary(record),exploration=record.searchArea?.exploration;
  return SearchAreaSchema.parse({id:record.id,name:record.name,revision:record.revision,target:record.searchArea?.target??'BOULDER',
    state:summary.state==='BUSTED'?'BUSTED':summary.state==='OPEN'?'OPEN':'COMPLETED',closedByFirstFind:summary.state==='CLOSED_BY_FIRST_FIND',
    location:record.spatial.point,footprint:record.spatial.footprint,
    exploration:{revision:summary.revision,reopened:summary.reopened,discoveries:summary.discoveries,placeIds:summary.placeIds,
      searched:{share:summary.searched.share,squareMetres:summary.searched.searchedSquareMetres,areaSquareMetres:summary.searched.areaSquareMetres,patches:summary.searched.patches}},
    searchedGround:(exploration?.searched??[]).map(patch=>({id:patch.id,whole:patch.whole,geometry:patch.geometry,actor:patch.actorId,searchedAt:patch.searchedAt,
      recordedAt:patch.recordedAt,explorationRevision:patch.revision})),
    updatedAt});
}

export class SearchAreas{
  constructor(private readonly pool:DatabasePool,private readonly owner?:ClimbingClient){}
  async list(raw:unknown){
    const query=SearchAreaQuerySchema.parse(raw);
    const rows=(await this.pool.query<{record:unknown;updated_at:Date}>(`SELECT record,updated_at FROM rockdev.climbing_cache
      WHERE record->>'kind'='SEARCH_AREA' AND available AND record->>'stage'<>'ARCHIVED' ORDER BY id LIMIT 5000`)).rows;
    const areas:SearchArea[]=[];let unreadable=0;
    for(const row of rows){
      const record=ClimbingRecordSchema.safeParse(row.record);
      if(!record.success){unreadable++;continue;}
      const area=searchAreaOf(record.data,row.updated_at.toISOString());
      if(area.state==='BUSTED'&&!query.busted||area.state==='COMPLETED'&&!query.completed)continue;
      if(query.west!==undefined){
        const box=bounds(record.data);
        if(!box||box[3]<query.south!||box[1]>query.north!)continue;
        // A viewport across the antimeridian has its west edge east of its east edge.
        if(query.west<=query.east!?box[2]<query.west||box[0]>query.east!:box[2]<query.west&&box[0]>query.east!)continue;
      }
      areas.push(area);
    }
    return SearchAreaPageSchema.parse({contract:SEARCH_AREAS_CONTRACT,areas,unreadable});
  }
  /** Sent to the owner, which checks the exact permission and revision again and answers a repeated mutation the same way. */
  async explore(credential:string,id:string,raw:unknown){
    if(!this.owner)throw Object.assign(Error('Search areas are not connected to their owner'),{statusCode:503});
    const body=SearchAreaExplorationRequestSchema.parse(raw);
    const receipt=await this.owner.batch(credential,{mutationId:body.mutationId,...(body.reason?{reason:body.reason}:{}),commands:[
      {operation:'SEARCH_AREA_EXPLORATION',id:RecordIdSchema.parse(id),expectedRevision:body.expectedAggregateRevision,action:body.action}]});
    const record=receipt.records[0]!,detail=await this.owner.editorPlace(credential,record.id);
    return {...ClimbingEditorPlaceMutationSchema.parse({place:detail.place,replayed:receipt.replayed,sequence:receipt.sequence}),
      area:searchAreaOf(detail.place.record,detail.place.updatedAt)};
  }
}

type Authorized=<T>(request:FastifyRequest,reply:FastifyReply,permission:RockdevPermissionKey,operation:(actor:RockdevActor)=>Promise<T>)=>Promise<T|FastifyReply>;
export function registerSearchAreaRoutes(server:FastifyInstance,authorized:Authorized,areas:SearchAreas,credential:(request:FastifyRequest)=>string,
  domainError:(error:unknown,reply:FastifyReply)=>FastifyReply){
  server.get('/v1/rockdev/search-areas',async(request,reply)=>authorized(request,reply,'rockdev.view',async()=>{
    reply.header('cache-control','private, no-store');
    try{return await areas.list(request.query);}
    catch(error){if(error instanceof ZodError)return reply.code(400).send({error:'invalid_request',issues:error.issues});throw error;}
  }));
  // The owner asks for the permission each step needs: recording searched ground is a contribution, completing and
  // reopening change the area's stage.
  server.post('/v1/rockdev/search-areas/:id/exploration',{bodyLimit:512*1024},async(request,reply)=>authorized(request,reply,'rockdev.location.create',async()=>{
    reply.header('cache-control','private, no-store');
    try{return await areas.explore(credential(request),z.object({id:RecordIdSchema}).strict().parse(request.params).id,request.body);}
    catch(error){if(error instanceof ZodError)return reply.code(400).send({error:'invalid_request',issues:error.issues});return domainError(error,reply);}
  }));
}
