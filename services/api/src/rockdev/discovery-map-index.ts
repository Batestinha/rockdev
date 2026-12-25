import type {PoolClient} from 'pg';
import {candidateArtwork} from '@topomare/rockexplorer/map/place-artwork';
import {locateAdministrativeAreas} from '@topomare/rockexplorer/map/administrative-areas';
import {DiscoveryMapSummaryQuerySchema,DiscoveryMapSummarySchema,type DiscoveryMapSummary,type DiscoveryMapMarker} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryTransaction,DiscoveryError} from './discovery-support.js';

/** A summary that cannot be served yet (the index's first snapshot is still loading, or failed under database contention)
 * is a retryable 503, never a 500 (11-20: after a restart under CPU starvation the cold snapshot read hit the statement
 * timeout and five map requests got HTTP 500; the backoff's own "temporarily unavailable" error also surfaced as 500). */
const COUNTS_UNAVAILABLE='Opportunity counts are temporarily unavailable. Please retry shortly.';
const TRANSIENT_DATABASE=new Set(['57014','55P03','53300','57P01','40001','40P01']);
function countsUnavailable(error:unknown):unknown{
  if(error instanceof DiscoveryError)return error;
  const code=error&&typeof error==='object'&&'code' in error?String((error as {code:unknown}).code):'';
  return TRANSIENT_DATABASE.has(code)?new DiscoveryError('opportunity_counts_unavailable',COUNTS_UNAVAILABLE):error;
}
import {budgetMapRead,tryBudgetBackgroundMapRead} from './map-read-budget.js';
import {VISIBLE_MAP_CANDIDATES,markerSourceKeys} from './discovery-service.js';
import {importCountryAllowed} from './import-country-scope.js';

/**
 * Opportunity counts for the map (user, 2026-11-13: opportunities group like every other marker). Far zooms collapse
 * them into countries and regions and dense views into groups, so the map needs whole-area totals and counts, never the
 * first few thousand records of a view.
 *
 * The map read fuses each object's evidence (discovery_effective_candidate_read), about 2 ms per object: far too slow
 * for 40,000 objects per camera move. This index keeps one compact entry per visible object in memory:
 * - The identity read (VISIBLE_MAP_CANDIDATES, about 1 s for Portugal) says which objects are on the map. It runs when a
 *   summary is asked for and the last one is over IDENTITY_TTL_MS old, and is the only blocking read (once, at start).
 * - New or changed objects first count by their own rows, then a background pass fuses them in small chunks, exactly as
 *   the map read does, so counts converge to what the markers show (`exact`).
 * - Every object is fused again after FULL_REFINE_MS, for changes that leave the identities alone (a recorded absence).
 */
export const IDENTITY_TTL_MS=120_000,FULL_REFINE_MS=6*3600_000,REFINE_CHUNK=300,REFINE_PAUSE_MS=200;
/** The identity read scans every candidate row (about 236 MB on 11-21 for 42,667 visible of 157,000 rows; shared_buffers
 * 128 MB), so it re-read the whole table every IDENTITY_TTL_MS while anyone looked at the map. It now runs only when the
 * tables it reads changed: their write counters plus the active scanner revision (IDENTITY_TABLES; a test keeps the list
 * in step with VISIBLE_MAP_CANDIDATES). A change nobody counts (a TRUNCATE) is still read within IDENTITY_MAX_AGE_MS.
 * Nothing assumes the token is instant: another process's counters flush after its commit (PG17 pending stats), so a
 * write may show one period later; any difference, a drop after a stats reset included, means read (e7, 11-21). */
export const IDENTITY_MAX_AGE_MS=30*60_000;
export const IDENTITY_TABLES=['discovery_candidates','candidate_import_activations','candidate_pipelines','discovery_boulder_links',
  'discovery_canary_cells','discovery_candidate_removals','discovery_objects','discovery_scan_revision_bindings','opportunity_consumptions','opportunity_outcomes',
  // rockdev.discovery_reviewed_objects reads these:
  'cliff_candidate_reviews','discovery_place_match_retirements','discovery_place_matches','discovery_place_reviews'] as const;
export const IDENTITY_TOKEN_SQL=`SELECT coalesce((SELECT sum(n_tup_ins+n_tup_upd+n_tup_del) FROM pg_stat_user_tables
  WHERE schemaname='rockdev' AND relname=ANY($1::text[])),0)::text||':'||coalesce(rockdev.discovery_current_scanner_revision(),'') token`;
/** A view holding at most this many opportunities loads them one by one, if the map read accepts its bounds (at most
 * 5° a side, as the web map asks); a larger one gets counts. */
export const INDIVIDUAL_LIMIT=800,INDIVIDUAL_MAX_SPAN_DEGREES=5;
/** Counts are gathered on a grid this many CSS pixels wide at the view's zoom, well under the 33 px a marker covers. */
export const SUMMARY_CELL_PIXELS=12;
export const RETRY_BASE_MS=5_000,RETRY_MAX_MS=120_000,INVALIDATION_COALESCE_MS=5_000;
type RetryState={failures:number;notBefore:number};
const retryState=():RetryState=>({failures:0,notBefore:0});
const failed=(state:RetryState,now:number)=>{state.notBefore=now+Math.min(RETRY_MAX_MS,RETRY_BASE_MS*2**Math.min(state.failures++,10));};
const succeeded=(state:RetryState)=>{state.failures=0;state.notBefore=0;};

type Point=[number,number];
export type MapIndexEntry={objectId:string;signature:string;kind:string;areaType:string|null;point:Point;sources:string[];
  score:number;excluded:boolean;status?:string;present:boolean;exact:boolean;country:string|null;region:string|null};
export type AreaLocator=(points:ReadonlyMap<string,Point>)=>Promise<ReadonlyMap<string,{country:string;region:string|null}>>;
type IdentityRow={id:string;object_id:string;kind:string;x:number;y:number;score:number;excluded:boolean;pipeline?:string;payload:Record<string,unknown>};
type FusedRow=IdentityRow;

async function withActiveRevision<T>(client:PoolClient,read:()=>Promise<T>):Promise<T>{
  await client.query('SET LOCAL statement_timeout=8000');
  const active=(await client.query<{revision:string|null}>('SELECT rockdev.discovery_current_scanner_revision() revision')).rows[0]!.revision;
  if(active)await client.query("SELECT set_config('rockdev.scanner_revisions',$1,true)",[JSON.stringify([active])]);
  return read();
}
const entryFields=(row:IdentityRow|FusedRow)=>({kind:row.kind,areaType:typeof row.payload.areaType==='string'?row.payload.areaType:null,
  point:[Number(row.x),Number(row.y)] as Point,sources:markerSourceKeys({...row.payload,...(row.pipeline?{pipeline:row.pipeline}:{})}),score:Number(row.score),excluded:row.excluded,status:row.payload.consumptionOutcome==='BUSTED'?'BUSTED':'UNREVIEWED',present:true});

export class DiscoveryMapIndex {
  private entries=new Map<string,MapIndexEntry>();
  private rawSignatures=new Map<string,string>();
  private consumptionVersion='';
  private identityToken:string|undefined;private identitiesReadAt=0;
  private identitiesAt=0;private hasSnapshot=false;private identitiesDirty=true;private refinedAt=0;private revision=0;private invalidation=0;
  private identityRetry=retryState();private refineRetry=retryState();
  private detailCache=new Map<string,{at:number;markers:DiscoveryMapMarker[]}>();
  private identities?:Promise<void>|undefined;private refining=false;private queue=new Set<string>();
  constructor(private readonly pool:DatabasePool,private readonly locate:AreaLocator,private readonly now=()=>Date.now(),
    private readonly sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))){}

  /** Which objects are on the map, by their own rows. Unchanged objects keep their fused state. */
  private async loadIdentities(){
    const invalidation=this.invalidation;
    // Taken before the read: a write landing during it changes the next token, so it is read again, never missed.
    const token=await this.changeToken();
    const query=()=>discoveryTransaction(this.pool,client=>withActiveRevision(client,async()=>
      (await client.query<IdentityRow>(`SELECT id,object_id,kind,pipeline,ST_X(location) x,ST_Y(location) y,score,excluded,
          jsonb_build_object('pipeline',payload->'pipeline','importPipelines',payload->'importPipelines','areaType',payload->'areaType','consumptionOutcome',(SELECT outcome FROM rockdev.opportunity_outcomes WHERE object_id=discovery_candidates.object_id)) payload
        FROM rockdev.discovery_candidates WHERE ${VISIBLE_MAP_CANDIDATES} ORDER BY object_id,id`)).rows));
    const read=this.hasSnapshot?await tryBudgetBackgroundMapRead(this.pool,query):{admitted:true as const,value:await budgetMapRead(this.pool,query)};
    if(!read.admitted)return false;
    const rows=read.value;
    const byObject=new Map<string,IdentityRow[]>();
    for(const row of rows){const list=byObject.get(row.object_id)??[];list.push(row);byObject.set(row.object_id,list);}
    const fresh=new Map<string,Point>();
    const signatures=new Map<string,string>();
    for(const [objectId,list] of byObject){
      const rawSignature=JSON.stringify(list.map(row=>[row.id,row.kind,row.pipeline,row.x,row.y,row.score,row.excluded,row.payload]));
      signatures.set(objectId,rawSignature);
      if(this.rawSignatures.get(objectId)!==rawSignature)fresh.set(objectId,entryFields(list.find(r=>!r.excluded)??list[0]!).point);
    }
    const areas=fresh.size?await this.locate(fresh):new Map<string,{country:string;region:string|null}>();
    // A write during the read invalidates this snapshot. The next request refreshes it.
    if(invalidation!==this.invalidation)return false;
    const next=new Map<string,MapIndexEntry>();let changed=byObject.size!==this.entries.size;
    for(const [objectId,list] of byObject){
      const signature=list.map(row=>row.id).join(','),known=this.entries.get(objectId);
      const rawSignature=signatures.get(objectId)!;
      if(known?.signature===signature&&this.rawSignatures.get(objectId)===rawSignature){next.set(objectId,known);continue;}
      changed=true;this.rawSignatures.set(objectId,rawSignature);
      // Until fused, an object counts by its first row that is not excluded on its own.
      const row=list.find(r=>!r.excluded)??list[0]!;
      const area=areas.get(objectId);
      const entry:MapIndexEntry={objectId,signature,...entryFields(row),exact:false,country:area?.country??null,region:area?.region??null};
      next.set(objectId,entry);this.queue.add(objectId);
    }
    for(const id of this.rawSignatures.keys())if(!next.has(id))this.rawSignatures.delete(id);
    this.entries=next;this.identitiesAt=this.now();this.identitiesReadAt=this.identitiesAt;this.identityToken=token;this.hasSnapshot=true;this.identitiesDirty=false;
    if(changed)this.revision++;
    return true;
  }
  /** The write counters of the tables the identity read reads, and the active scanner revision; undefined if unreadable. */
  private async changeToken():Promise<string|undefined>{
    try{return (await this.pool.query<{token:string}>(IDENTITY_TOKEN_SQL,[IDENTITY_TABLES])).rows[0]?.token;}catch{return undefined;}
  }
  /** Fuse queued objects in small chunks, as the map read does, between other map reads. */
  private async refine(){
    if(this.refining)return;this.refining=true;
    try{
      while(this.queue.size){
        const queued=[...this.queue].slice(0,REFINE_CHUNK);
        for(const id of queued)if(!this.entries.has(id))this.queue.delete(id);
        const chunk=queued.filter(id=>this.entries.has(id));if(!chunk.length)continue;
        const snapshots=new Map(chunk.map(id=>[id,this.entries.get(id)!]));
        const candidateIds=chunk.flatMap(id=>this.entries.get(id)!.signature.split(','));
        const read=await tryBudgetBackgroundMapRead(this.pool,()=>discoveryTransaction(this.pool,client=>withActiveRevision(client,async()=>
          (await client.query<FusedRow>(`SELECT c.id,c.object_id,c.kind,ST_X(c.location) x,ST_Y(c.location) y,c.score,c.excluded,
              jsonb_build_object('pipeline',c.payload->'pipeline','importPipelines',c.payload->'importPipelines','areaType',c.payload->'areaType','consumptionOutcome',(SELECT outcome FROM rockdev.opportunity_outcomes WHERE object_id=c.object_id)) payload
            FROM rockdev.discovery_effective_candidate_read($1::uuid[]) c WHERE c.id=ANY($2::uuid[]) AND EXISTS(SELECT 1 FROM rockdev.discovery_candidates WHERE id=c.id AND ${VISIBLE_MAP_CANDIDATES})`,[chunk,candidateIds])).rows)));
        if(!read.admitted)return;
        const fused=new Map(read.value.map(row=>[row.object_id,row]));let changed=false;
        const updates=new Map<string,MapIndexEntry>();
        const moved=new Map<string,Point>();
        for(const id of chunk){
          const entry=this.entries.get(id);if(!entry||entry!==snapshots.get(id))continue;
          const row=fused.get(id);
          // An object the fused read leaves out is not on the map.
          const next=row?{...entry,...entryFields(row),exact:true}:{...entry,present:false,exact:true};
          if(next.point[0]!==entry.point[0]||next.point[1]!==entry.point[1])moved.set(id,next.point);
          changed||=next.exact!==entry.exact||next.present!==entry.present||next.excluded!==entry.excluded||next.kind!==entry.kind||next.areaType!==entry.areaType||next.score!==entry.score||next.sources.join()!==entry.sources.join()||moved.has(id);
          updates.set(id,next);
        }
        const areas=moved.size?await this.locate(moved):undefined;
        for(const [id,next] of updates){
          if(this.entries.get(id)!==snapshots.get(id))continue;
          if(moved.has(id)){const area=areas?.get(id);next.country=area?.country??null;next.region=area?.region??null;}
          this.entries.set(id,next);this.queue.delete(id);
        }
        succeeded(this.refineRetry);
        if(changed)this.revision++;
        if(this.queue.size)await this.sleep(REFINE_PAUSE_MS);
      }
      if(![...this.entries.values()].some(entry=>!entry.exact))this.refinedAt=this.now();
    }catch{failed(this.refineRetry,this.now());}finally{this.refining=false;}
  }
  /** Only a cold read blocks. Failures back off independently; cached counts stay visibly provisional. */
  private async ready(){
    const now=this.now();
    const consumption=(await this.pool.query('SELECT decided_at::text version FROM rockdev.opportunity_outcomes ORDER BY decided_at DESC LIMIT 1')).rows[0]?.version??'';
    const consumptionChanged=consumption!==this.consumptionVersion;
    if(consumptionChanged){this.consumptionVersion=consumption;this.invalidateIdentities();this.identitiesAt=now-IDENTITY_TTL_MS-1;}
    if(this.refinedAt&&now-this.refinedAt>FULL_REFINE_MS){this.refinedAt=0;this.invalidateAll();}
    let due=!this.hasSnapshot||now-this.identitiesAt>IDENTITY_TTL_MS||this.identitiesDirty&&now-this.identitiesAt>=INVALIDATION_COALESCE_MS;
    // Only the periodic check is skipped when nothing it reads changed; a cold start, a write here and the max age always read.
    if(due&&this.hasSnapshot&&!this.identitiesDirty&&!this.identities&&now-this.identitiesReadAt<IDENTITY_MAX_AGE_MS&&this.identityToken!==undefined){
      const token=await this.changeToken();
      if(token!==undefined&&token===this.identityToken){this.identitiesAt=now;due=false;}
    }
    if(due){
      if(now>=this.identityRetry.notBefore){
        this.identities??=this.loadIdentities().then(loaded=>{if(loaded)succeeded(this.identityRetry);}).catch(error=>{failed(this.identityRetry,this.now());throw error;}).finally(()=>{this.identities=undefined;});
        if(!this.hasSnapshot||consumptionChanged)await this.identities;else void this.identities.catch(()=>undefined);
      }else if(!this.hasSnapshot)throw new DiscoveryError('opportunity_counts_unavailable',COUNTS_UNAVAILABLE);
    }
    if(this.queue.size&&now>=this.refineRetry.notBefore)void this.refine();
  }
  /** Targeted evidence changes coalesce in a set and preserve the last valid identity snapshot. */
  invalidate(ids:readonly string[]=[]){
    this.invalidation++;this.revision++;this.detailCache.clear();
    const changed=new Set(ids);let matched=false;
    for(const [id,entry] of this.entries)if(changed.has(id)||entry.signature.split(',').some(candidate=>changed.has(candidate))){
      matched=true;this.entries.set(id,{...entry,exact:false});this.queue.add(id);
    }
    if(!matched)this.identitiesDirty=true;
  }
  invalidateIdentities(){this.identitiesDirty=true;this.invalidation++;this.revision++;this.detailCache.clear();}
  invalidateAll(){for(const [id,entry] of this.entries){this.entries.set(id,{...entry,exact:false});this.queue.add(id);}this.revision++;this.detailCache.clear();}

  private async details(ids:readonly string[],includeExcluded:boolean,footprints:boolean,read:(ids:readonly string[],includeExcluded:boolean,footprints:boolean,signal?:AbortSignal)=>Promise<DiscoveryMapMarker[]>,signal?:AbortSignal){
    const key=JSON.stringify([this.revision,ids,includeExcluded,footprints]),cached=this.detailCache.get(key);
    if(cached&&this.now()-cached.at<IDENTITY_TTL_MS)return cached.markers;
    const markers=await read(ids,includeExcluded,footprints,signal);signal?.throwIfAborted();
    if(!this.detailCache.has(key)&&this.detailCache.size>=2)this.detailCache.delete(this.detailCache.keys().next().value!);
    this.detailCache.set(key,{at:this.now(),markers});return markers;
  }

  async summary(raw:unknown,details?:(ids:readonly string[],includeExcluded:boolean,footprints:boolean,signal?:AbortSignal)=>Promise<DiscoveryMapMarker[]>,signal?:AbortSignal):Promise<DiscoveryMapSummary>{
    const q=DiscoveryMapSummaryQuerySchema.parse(raw);
    try{await this.ready();}catch(error){throw countsUnavailable(error);}
    const artworks=q.artworks?new Set(q.artworks):undefined,kinds=q.candidateKinds?new Set(q.candidateKinds):undefined,sources=q.sources;
    const matches:MapIndexEntry[]=[];
    for(const entry of this.entries.values()){
      if(!entry.present||entry.status==='BUSTED'&&!q.includeBusted)continue;
      if(!entry.sources.some(source=>importCountryAllowed(source,entry.country)))continue;
      if(entry.excluded&&!q.includeExcluded||entry.score<q.minimumScore)continue;
      if(kinds&&!kinds.has(entry.kind))continue;
      if(artworks&&!artworks.has(candidateArtwork({candidateKind:entry.kind as never,areaType:(entry.areaType??undefined) as never})))continue;
      if(sources&&!entry.sources.some(source=>sources.includes(source)))continue;
      matches.push(entry);
    }
    const inView=matches.filter(e=>e.point[0]>=q.west&&e.point[0]<=q.east&&e.point[1]>=q.south&&e.point[1]<=q.north);
    // Include all populated regions: country opening must not change as the camera pans or filters individual cells.
    const totals=new Map<string,{count:number;country:string}>();
    for(const e of matches)for(const id of [e.country,e.region])if(id&&e.country){const previous=totals.get(id);totals.set(id,{count:(previous?.count??0)+1,country:e.country});}
    const oneByOne=inView.length<=INDIVIDUAL_LIMIT&&q.east-q.west<=INDIVIDUAL_MAX_SPAN_DEGREES&&q.north-q.south<=INDIVIDUAL_MAX_SPAN_DEGREES;
    signal?.throwIfAborted();
    const candidates=oneByOne&&details?(await this.details(inView.map(e=>e.objectId),q.includeExcluded,q.east-q.west<=.04,details,signal)).filter(c=>
      (c.status!=='BUSTED'||q.includeBusted)&&c.score>=q.minimumScore&&(!kinds||kinds.has(c.candidateKind))&&(!artworks||artworks.has(candidateArtwork(c)))&&
      (!sources||c.sourceSummaries?.some(source=>sources.includes(source.key)))):null;
    const cells=candidates===null?summaryCells(inView,q.zoom):null;
    return DiscoveryMapSummarySchema.parse({schemaVersion:1,contract:'topomare.rockdev.discovery-map-summary.v1',
      revision:String(this.revision),exact:this.hasSnapshot&&!this.identitiesDirty&&!this.identityRetry.failures&&[...this.entries.values()].every(e=>e.exact),total:candidates?.length??inView.length,
      areas:[...totals].sort((a,b)=>a[0].localeCompare(b[0])).map(([id,value])=>({id,...value})),cells,candidates});
  }
}

function mercator(point:Point,zoom:number):Point{
  const size=512*2**zoom,lat=Math.max(-85.05112878,Math.min(85.05112878,point[1]))*Math.PI/180;
  return [(point[0]+180)/360*size,(1-Math.log(Math.tan(lat)+1/Math.cos(lat))/Math.PI)/2*size];
}
/** Counts on a SUMMARY_CELL_PIXELS grid at the view's zoom, never across a region boundary, each at its members' mean. */
export function summaryCells(entries:readonly MapIndexEntry[],zoom:number){
  const cells=new Map<string,{key:string;count:number;x:number;y:number;bounds:[number,number,number,number];country:string|null;region:string|null}>();
  for(const e of entries){
    const [x,y]=mercator(e.point,zoom),key=`${e.region??e.country??'-'}|${Math.floor(x/SUMMARY_CELL_PIXELS)}|${Math.floor(y/SUMMARY_CELL_PIXELS)}`;
    const cell=cells.get(key)??{key,count:0,x:0,y:0,bounds:[e.point[0],e.point[1],e.point[0],e.point[1]],country:e.country,region:e.region};
    cell.count++;cell.x+=e.point[0];cell.y+=e.point[1];
    cell.bounds=[Math.min(cell.bounds[0],e.point[0]),Math.min(cell.bounds[1],e.point[1]),Math.max(cell.bounds[2],e.point[0]),Math.max(cell.bounds[3],e.point[1])];
    cells.set(key,cell);
  }
  return [...cells.values()].map(c=>({key:c.key,point:[c.x/c.count,c.y/c.count] as [number,number],bounds:c.bounds,count:c.count,country:c.country,region:c.region}));
}

let locateFailure=false;
/** Countries and regions from the same data and rule the web map uses for places. A missing dataset fails the read. */
export const locateMapAreas:AreaLocator=async points=>{
  try{
    const found=await locateAdministrativeAreas(points);
    return new Map([...found].map(([id,area])=>[id,{country:area.country.id,region:area.region?.id??null}]));
  }catch(error){
    if(!locateFailure){locateFailure=true;console.warn(JSON.stringify({event:'discovery_map_areas_unavailable',error:error instanceof Error?error.message:String(error)}));}
    throw error;
  }
};
