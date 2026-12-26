// The detection schedule. Activating a dataset with detectors is all it takes: the schedule reads the geographic
// catalogue, binds each detector to the edition in use (a plan), lists the region's processing cells the edition has
// data in, and works through them in the background. A new edition makes a new plan in which only cells whose own
// input changed are processed again. People may raise the priority of ground they care about; that reorders waiting
// cells and does nothing else. Administrators pause, cancel, limit and explicitly reprocess.
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {cellRing,detector as definitionOf,detectorEligibility,parseCellKey,projector,resolveCoordinateSystem,CoordinateSystemSchema,ProcessingGridSchema,
  type CoordinateSystem,type DatasetCapability,type ProcessingGrid,type Projector} from '@topomare/geography-contracts';
import {DETECTION_CONTRACT,DetectionControlsRequestSchema,DetectionCoverageQuerySchema,DetectionOverviewRequestSchema,DetectionPlanActionSchema,DetectionPriorityRequestSchema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryTransaction,discoveryUuid} from './discovery-support.js';
import {LeadError,assessLeads,leadFail,reconcileEvidence,refreshLeads} from './lead-reconciliation.js';

type Db=Pick<PoolClient,'query'>;
export interface GeographyCalls{call(operation:string,args?:unknown[]):Promise<unknown>}
export interface PlanRow{id:string;region_id:string;region_title:string;dataset_id:string;dataset_key:string;dataset_title:string;dataset_kind:string;edition_id:string;detector_key:string;
  detector_version:string;settings:Record<string,unknown>;grid:ProcessingGrid;coordinate_systems:CoordinateSystem[];resolution_metres:number|null;binding_sha256:string;extent:'CELL'|'EDITION';
  runner:'BUILT_IN'|'LEGACY_SCANNER'|'UNAVAILABLE';state:'ACTIVE'|'PAUSED'|'SUPERSEDED'|'CANCELLED';supersedes:string|null}
/** Something a detector or importer found, in longitude and latitude. */
export interface DetectedThing{sourceKey:string;kind:'DETECTION'|'IMPORT';target:'BOULDER'|'CLIFF';scope:'OBJECT'|'AREA';
  geometry:{type:'Point'|'Polygon'|'MultiPolygon';coordinates:unknown};uncertaintyMetres:number|null;score:number|null;summary:Record<string,unknown>}
/** Something a detector read that proposes nothing itself and informs the assessment of leads inside it. */
export interface ContextUnit{kind:'GEOLOGY_UNIT';sourceKey:string;name:string|null;suitability:string|null;properties:Record<string,unknown>;geometry:{type:'Polygon'|'MultiPolygon';coordinates:unknown}}
export interface DetectorResult{outcome:'COMPLETED'|'EMPTY'|'NO_DATA';things:DetectedThing[];context?:ContextUnit[];statistics:Record<string,number|string|null>;
  /** Present when more of the same piece of work remains; the cell goes back to the queue and continues from here. */
  continueFrom?:Record<string,unknown>}
export interface DetectorJob{plan:PlanRow;cellKey:string;progress:Record<string,unknown>|null;grid:ProcessingGrid;project:Projector;geography:GeographyCalls}
export interface DetectorRunner{
  key:string;version:string;
  /** Whether this implementation can read the edition. A detector whose only implementation cannot is listed, not run. */
  accepts(edition:{format:string;capabilities:readonly string[]}):boolean;
  run(job:DetectorJob):Promise<DetectorResult>;
}
/** A refusal that trying again will not change. */
export class DetectionRefusal extends Error{constructor(readonly code:string,message:string){super(message);}}

const Region=z.object({id:z.string(),revision:z.string(),state:z.string(),title:z.string(),bounds:z.tuple([z.number(),z.number(),z.number(),z.number()]),grid:ProcessingGridSchema,
  coordinateSystems:z.array(CoordinateSystemSchema).default([]),detectors:z.array(z.object({key:z.string(),enabled:z.boolean(),settings:z.record(z.unknown()).default({})})).default([])}).passthrough();
const Catalogue=z.object({regions:z.array(Region)}).passthrough();
const Dataset=z.object({id:z.string().uuid(),key:z.string(),kind:z.string(),title:z.string(),state:z.string(),detectors:z.array(z.string()),
  edition:z.object({editionId:z.string().uuid(),format:z.string(),resolutionMetres:z.number().nullable(),capabilities:z.array(z.string()),
    processing:z.object({eligible:z.boolean(),reasons:z.array(z.string())}).passthrough()}).passthrough().nullable()}).passthrough();
const Datasets=z.object({datasets:z.array(Dataset)}).passthrough();
const Cells=z.object({total:z.number().int(),next:z.number().int().nullable(),cells:z.array(z.object({key:z.string(),input:z.string()}))}).passthrough();
type Snapshot={at:number;regions:(z.infer<typeof Region>&{datasets:z.infer<typeof Dataset>[]})[]};
type Wanted={sha:string;region:z.infer<typeof Region>;dataset:z.infer<typeof Dataset>;detectorKey:string;version:string;settings:Record<string,unknown>;model:unknown;extent:'CELL'|'EDITION';runner:PlanRow['runner']};
type Claimed={cellId:string;cellKey:string;generation:number;progress:Record<string,unknown>|null;startedAt:Date;plan:PlanRow};
const STATES=['WAITING','RUNNING','COMPLETED','FAILED','SUPERSEDED','CANCELLED'] as const;
const PLAN_COLUMNS=`p.id,p.region_id,p.region_title,p.dataset_id,p.dataset_key,p.dataset_title,p.dataset_kind,p.edition_id,p.detector_key,p.detector_version,p.settings,p.grid,p.coordinate_systems,
  p.resolution_metres,p.binding_sha256,p.extent,p.runner,p.state,p.supersedes`;
const event=(c:Db,kind:string,planId:string|null,actor:string,detail:object,mutationId:string|null=null)=>
  c.query('INSERT INTO rockdev.detection_events(kind,plan_id,actor_id,mutation_id,detail) VALUES($1,$2,$3,$4,$5)',[kind,planId,actor,mutationId,JSON.stringify(detail)]);
const SCHEDULE='service:detection-schedule';
/** How a catalogue dataset is named as a source of evidence: by region and key, which stay the same from edition to edition. */
export function datasetSource(plan:Pick<PlanRow,'region_id'|'dataset_key'|'dataset_id'>){
  const readable=`DATASET:${plan.region_id}:${plan.dataset_key}`;
  return /^[A-Za-z][A-Za-z0-9_.:-]{1,80}$/u.test(readable)?readable:'DATASET:'+plan.dataset_id;
}

export class DetectionSchedule{
  private snapshot:Snapshot|undefined;
  constructor(private readonly pool:DatabasePool,private readonly geography:GeographyCalls|undefined,private readonly runners:readonly DetectorRunner[]=[],private readonly worker='rockdev-api'){}
  private runner(key:string){return this.runners.find(runner=>runner.key===key);}
  private calls():GeographyCalls{return this.geography??leadFail(503,'geography_unavailable','The geographic catalogue is not available.');}

  /** The catalogue as the schedule last read it; read again when older than the given age. */
  private async catalogue(maximumAgeMilliseconds:number):Promise<Snapshot>{
    if(this.snapshot&&Date.now()-this.snapshot.at<=maximumAgeMilliseconds)return this.snapshot;
    const geography=this.calls(),regions:Snapshot['regions']=[];
    for(const region of Catalogue.parse(await geography.call('catalogue.regions')).regions){
      if(region.state!=='ACTIVE')continue;
      regions.push({...region,datasets:Datasets.parse(await geography.call('catalogue.datasets',[region.id])).datasets});
    }
    return this.snapshot={at:Date.now(),regions};
  }
  private eligibility(definitionKey:string,dataset:z.infer<typeof Dataset>){
    const definition=definitionOf(definitionKey)!,edition=dataset.edition!;
    return detectorEligibility(definition,{capabilities:edition.capabilities as DatasetCapability[],processing:edition.processing as never,declaration:{resolutionMetres:edition.resolutionMetres}});
  }

  /**
   * Bring the plans in line with the catalogue. Idempotent: running it again with nothing changed writes nothing.
   * A dataset that left the catalogue, was paused or no longer names a detector stops that plan; an identical plan
   * returning later continues where it stopped, unless an administrator cancelled it.
   */
  async sync():Promise<{created:number;superseded:number;stopped:number;resumed:number}>{
    const catalogue=await this.catalogue(0),wanted=new Map<string,Wanted>();
    for(const region of catalogue.regions)for(const dataset of region.datasets){
      if(dataset.state!=='ACTIVE'||!dataset.edition)continue;
      for(const key of dataset.detectors){
        const definition=definitionOf(key),configured=region.detectors.find(entry=>entry.key===key);
        if(!definition||definition.extent==='NONE'||!configured?.enabled||!this.eligibility(key,dataset).eligible)continue;
        const own=this.runner(key),runner:PlanRow['runner']=dataset.edition.format==='PROVIDER'?'LEGACY_SCANNER':own?.accepts(dataset.edition)?'BUILT_IN':'UNAVAILABLE';
        const version=runner==='BUILT_IN'?own!.version:definition.version;
        const sha=discoveryDigest({region:region.id,grid:region.grid,systems:region.coordinateSystems,dataset:dataset.id,edition:dataset.edition.editionId,detector:key,version,model:definition.model,settings:configured.settings});
        wanted.set(dataset.id+'|'+key,{sha,region,dataset,detectorKey:key,version,settings:configured.settings,model:definition.model,extent:definition.extent,runner});
      }
    }
    return discoveryTransaction(this.pool,async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('detection-schedule',0))");
      const result={created:0,superseded:0,stopped:0,resumed:0};
      const live=(await c.query<{id:string;dataset_id:string;detector_key:string;binding_sha256:string;state:string}>(
        "SELECT id,dataset_id,detector_key,binding_sha256,state FROM rockdev.detection_plans WHERE state IN ('ACTIVE','PAUSED') ORDER BY created_at FOR UPDATE")).rows;
      const retire=async(planId:string,state:'SUPERSEDED'|'CANCELLED',cells:'SUPERSEDED'|'CANCELLED')=>{
        await c.query("UPDATE rockdev.detection_plans SET state=$2,stopped_by=CASE WHEN $2='CANCELLED' THEN 'SCHEDULE' END,updated_at=clock_timestamp() WHERE id=$1",[planId,state]);
        await c.query("UPDATE rockdev.detection_cells SET state=$2,leased_by=NULL,leased_until=NULL WHERE plan_id=$1 AND state IN ('WAITING','FAILED')",[planId,cells]);
        // Leads its context units informed are assessed again without them, in the background.
        await c.query(`UPDATE rockdev.leads l SET assessment_stale=true WHERE l.state<>'MERGED' AND EXISTS(SELECT 1 FROM rockdev.detection_context x WHERE x.plan_id=$1 AND ST_Intersects(x.geometry,l.location))`,[planId]);
      };
      for(const plan of live)if(!wanted.has(plan.dataset_id+'|'+plan.detector_key)){
        await retire(plan.id,'CANCELLED','CANCELLED');await event(c,'PLAN_STOPPED',plan.id,SCHEDULE,{reason:'NOT_IN_CATALOGUE'});result.stopped++;
      }
      for(const want of wanted.values()){
        const current=live.find(plan=>plan.dataset_id===want.dataset.id&&plan.detector_key===want.detectorKey);
        if(current?.binding_sha256===want.sha)continue;
        const known=(await c.query<{id:string;state:string;stopped_by:string|null}>('SELECT id,state,stopped_by FROM rockdev.detection_plans WHERE binding_sha256=$1 FOR UPDATE',[want.sha])).rows[0];
        if(current){await retire(current.id,'SUPERSEDED','SUPERSEDED');await event(c,'PLAN_SUPERSEDED',current.id,SCHEDULE,{by:want.sha});result.superseded++;}
        const state=current?.state==='PAUSED'?'PAUSED':'ACTIVE';
        if(known){
          // What an administrator cancelled stays cancelled until an administrator resumes it.
          if(known.state==='CANCELLED'&&known.stopped_by==='ADMINISTRATOR')continue;
          await c.query("UPDATE rockdev.detection_plans SET state=$2,stopped_by=NULL,updated_at=clock_timestamp() WHERE id=$1",[known.id,state]);
          await c.query("UPDATE rockdev.detection_cells SET state='WAITING',queued_at=clock_timestamp() WHERE plan_id=$1 AND state IN ('CANCELLED','SUPERSEDED') AND receipt_id IS NULL",[known.id]);
          await event(c,'PLAN_RESUMED',known.id,SCHEDULE,{reason:'IN_CATALOGUE_AGAIN'});result.resumed++;continue;
        }
        const id=discoveryUuid('detection-plan:'+want.sha);
        await c.query(`INSERT INTO rockdev.detection_plans(id,region_id,region_revision,region_title,dataset_id,dataset_key,dataset_title,dataset_kind,edition_id,detector_key,detector_version,model,settings,grid,
            coordinate_systems,resolution_metres,binding_sha256,extent,runner,state,supersedes,listed)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
          [id,want.region.id,want.region.revision,want.region.title,want.dataset.id,want.dataset.key,want.dataset.title,want.dataset.kind,want.dataset.edition!.editionId,want.detectorKey,want.version,
            want.model?JSON.stringify(want.model):null,JSON.stringify(want.settings),JSON.stringify(want.region.grid),JSON.stringify(want.region.coordinateSystems),want.dataset.edition!.resolutionMetres,
            want.sha,want.extent,want.runner,state,current?.id??null,want.runner!=='BUILT_IN']);
        await event(c,'PLAN_CREATED',id,SCHEDULE,{dataset:want.dataset.key,detector:want.detectorKey,edition:want.dataset.edition!.editionId,runner:want.runner});result.created++;
      }
      return result;
    });
  }

  /**
   * List the cells of one plan that is not fully listed yet, a page at a time. A cell the plan before this one
   * finished with the same input is carried over as finished: only changed or newly covered ground is processed.
   */
  async list():Promise<{planId:string;listed:number;carried:number;complete:boolean}|undefined>{
    const plan=(await this.pool.query<PlanRow&{cells_listed:number;method:string|null}>(`SELECT ${PLAN_COLUMNS},p.cells_listed,
        (SELECT md5(concat_ws('|',o.detector_key,o.detector_version,o.model::text,o.settings::text,o.grid::text,o.region_id)) FROM rockdev.detection_plans o WHERE o.id=p.supersedes) method
      FROM rockdev.detection_plans p WHERE p.state IN ('ACTIVE','PAUSED') AND NOT p.listed AND p.runner='BUILT_IN' ORDER BY p.created_at,p.id LIMIT 1`)).rows[0];
    if(!plan)return undefined;
    const own=(await this.pool.query<{method:string}>(`SELECT md5(concat_ws('|',detector_key,detector_version,model::text,settings::text,grid::text,region_id)) method FROM rockdev.detection_plans WHERE id=$1`,[plan.id])).rows[0]!;
    const carry=plan.supersedes!==null&&plan.method===own.method;
    let keys:string[],inputs:string[],footprints:(string|null)[],total:number,complete:boolean;
    try{
      if(plan.extent==='EDITION'){keys=['EDITION'];inputs=[plan.edition_id];footprints=[null];total=1;complete=true;}
      else{
        const page=Cells.parse(await this.calls().call('catalogue.edition.cells',[plan.edition_id,plan.cells_listed,2000]));
        const system=resolveCoordinateSystem(plan.grid.crs,plan.coordinate_systems)??(()=>{throw new DetectionRefusal('grid_unresolved','The processing grid uses a coordinate system this installation cannot resolve.');})();
        const project=projector(system);
        keys=page.cells.map(cell=>cell.key);inputs=page.cells.map(cell=>cell.input);total=page.total;complete=page.next===null;
        footprints=page.cells.map(cell=>JSON.stringify({type:'Polygon',coordinates:[cellRing(plan.grid,project,parseCellKey(cell.key)).map(([x,y])=>[Math.round(x*1e7)/1e7,Math.round(y*1e7)/1e7])]}));
      }
    }catch(error){
      await this.pool.query('UPDATE rockdev.detection_plans SET listing_failure=$2,updated_at=clock_timestamp() WHERE id=$1',[plan.id,String(error instanceof Error?error.message:error).slice(0,400)]);
      throw error;
    }
    return discoveryTransaction(this.pool,async c=>{
      const locked=(await c.query<{cells_listed:number;listed:boolean}>('SELECT cells_listed,listed FROM rockdev.detection_plans WHERE id=$1 FOR UPDATE',[plan.id])).rows[0]!;
      // Someone else listed this page meanwhile.
      if(locked.listed||locked.cells_listed!==plan.cells_listed)return {planId:plan.id,listed:0,carried:0,complete:locked.listed};
      const written=(await c.query<{carried:boolean}>(`INSERT INTO rockdev.detection_cells(plan_id,cell_key,input_sha256,footprint,state,carried_from,receipt_id,finished_at)
        SELECT $1,t.key,t.input,CASE WHEN t.footprint IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON(t.footprint),4326) END,
          CASE WHEN prior.id IS NULL THEN 'WAITING' ELSE 'COMPLETED' END,prior.id,prior.receipt_id,prior.finished_at
        FROM unnest($2::text[],$3::text[],$4::text[]) t(key,input,footprint)
        LEFT JOIN LATERAL (SELECT o.id,o.receipt_id,o.finished_at FROM rockdev.detection_cells o
          WHERE $6 AND o.plan_id=$5 AND o.cell_key=t.key AND o.input_sha256=t.input AND o.state='COMPLETED' AND o.receipt_id IS NOT NULL LIMIT 1) prior ON true
        ON CONFLICT(plan_id,cell_key) DO NOTHING RETURNING carried_from IS NOT NULL carried`,[plan.id,keys,inputs,footprints,plan.supersedes,carry])).rows;
      await c.query('UPDATE rockdev.detection_plans SET cells_listed=cells_listed+$2,cells_total=$3,listed=$4,listing_failure=NULL,updated_at=clock_timestamp() WHERE id=$1',[plan.id,keys.length,total,complete]);
      return {planId:plan.id,listed:written.length,carried:written.filter(row=>row.carried).length,complete};
    });
  }

  private async controls(c:Db){
    return (await c.query<{paused:boolean;cells_per_hour:number;attempts:number;revision:number}>('SELECT paused,cells_per_hour,attempts,revision FROM rockdev.detection_controls')).rows[0]!;
  }
  /** Take the next waiting cell: highest priority first, then oldest. Respects the pause and the hourly limit. */
  private async claim():Promise<Claimed|undefined>{
    const keys=this.runners.map(runner=>runner.key);
    if(!keys.length)return undefined;
    return discoveryTransaction(this.pool,async c=>{
      const controls=await this.controls(c);
      // Work whose holder went away returns to the queue, or fails once it has been tried often enough.
      await c.query(`UPDATE rockdev.detection_cells SET state=CASE WHEN attempts>=$1 THEN 'FAILED' ELSE 'WAITING' END,
          failure=CASE WHEN attempts>=$1 THEN 'The work stopped without finishing, several times.' END,finished_at=CASE WHEN attempts>=$1 THEN clock_timestamp() END,leased_by=NULL,leased_until=NULL
        WHERE state='RUNNING' AND leased_until<clock_timestamp()`,[controls.attempts]);
      if(controls.paused)return undefined;
      const recent=Number((await c.query<{n:string}>("SELECT count(*) n FROM rockdev.detection_cells WHERE finished_at>clock_timestamp()-interval '1 hour' AND carried_from IS NULL AND state IN ('COMPLETED','FAILED')")).rows[0]!.n);
      if(recent>=controls.cells_per_hour)return undefined;
      const row=(await c.query<{id:string;cell_key:string;generation:number;progress:Record<string,unknown>|null;started_at:Date;plan_id:string}>(`
        UPDATE rockdev.detection_cells c SET state='RUNNING',attempts=c.attempts+1,leased_by=$1,leased_until=clock_timestamp()+interval '15 minutes',started_at=coalesce(c.started_at,clock_timestamp()),failure=NULL
        WHERE c.id=(SELECT q.id FROM rockdev.detection_cells q JOIN rockdev.detection_plans p ON p.id=q.plan_id
          WHERE q.state='WAITING' AND p.state='ACTIVE' AND p.runner='BUILT_IN' AND p.detector_key=ANY($2::text[]) ORDER BY q.priority DESC,q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED)
        RETURNING c.id,c.cell_key,c.generation,c.progress,c.started_at,c.plan_id`,[this.worker,keys])).rows[0];
      if(!row)return undefined;
      const plan=(await c.query<PlanRow>(`SELECT ${PLAN_COLUMNS} FROM rockdev.detection_plans p WHERE p.id=$1`,[row.plan_id])).rows[0]!;
      return {cellId:row.id,cellKey:row.cell_key,generation:row.generation,progress:row.progress,startedAt:row.started_at,plan};
    });
  }
  /** Process one cell, if any is waiting. */
  async runOne():Promise<'IDLE'|'DONE'|'CONTINUES'|'FAILED'>{
    const job=await this.claim();
    if(!job)return 'IDLE';
    try{
      const runner=this.runner(job.plan.detector_key)!;
      const system=resolveCoordinateSystem(job.plan.grid.crs,job.plan.coordinate_systems)??(()=>{throw new DetectionRefusal('grid_unresolved','The processing grid uses a coordinate system this installation cannot resolve.');})();
      const result=await runner.run({plan:job.plan,cellKey:job.cellKey,progress:(job.progress?.continueFrom as Record<string,unknown>|undefined)??null,grid:job.plan.grid,project:projector(system),geography:this.calls()});
      await this.finish(job,result);
      return result.continueFrom?'CONTINUES':'DONE';
    }catch(error){
      const final=error instanceof DetectionRefusal||(error instanceof LeadError&&error.status<500)||(typeof (error as {status?:unknown}).status==='number'&&(error as {status:number}).status>=400&&(error as {status:number}).status<500);
      const text=String((error as {detail?:unknown}).detail??(error instanceof Error?error.message:error)).slice(0,400);
      await this.pool.query(`UPDATE rockdev.detection_cells c SET state=CASE WHEN $3 OR c.attempts>=(SELECT attempts FROM rockdev.detection_controls) THEN 'FAILED' ELSE 'WAITING' END,failure=$2,
          finished_at=CASE WHEN $3 OR c.attempts>=(SELECT attempts FROM rockdev.detection_controls) THEN clock_timestamp() END,leased_by=NULL,leased_until=NULL
        WHERE c.id=$1 AND c.state='RUNNING' AND c.leased_by=$4 AND c.generation=$5`,[job.cellId,text,final,this.worker,job.generation]);
      return 'FAILED';
    }
  }
  private async finish(job:Claimed,result:DetectorResult){
    const {plan}=job,source=datasetSource(plan),detector=`${plan.detector_key}@${plan.detector_version}`;
    await discoveryTransaction(this.pool,async c=>{
      const held=(await c.query('SELECT 1 FROM rockdev.detection_cells WHERE id=$1 AND state=$2 AND leased_by=$3 AND generation=$4 FOR UPDATE',[job.cellId,'RUNNING',this.worker,job.generation])).rowCount;
      // The lease was lost (the cell was cancelled, superseded or handed to someone else): this result is dropped.
      if(!held)return;
      const before=(job.progress??{}) as {evidenceIds?:string[];leadIds?:string[];statistics?:Record<string,number>};
      const evidenceIds=new Set(before.evidenceIds??[]),leadIds=new Set(before.leadIds??[]);
      let created=0,attached=0,suppressed=0,undecided=0,invalid=0;
      for(const thing of result.things){
        let geometry=thing.geometry;
        if(geometry.type!=='Point'){
          // An outline traced from pixels may touch itself; the database repairs it or it is left out.
          const made=(await c.query<{shape:string|null}>(`SELECT CASE WHEN ST_IsEmpty(g) THEN NULL ELSE ST_AsGeoJSON(g,7) END shape
            FROM (SELECT ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($1),4326)),3) g) x`,[JSON.stringify(geometry)])).rows[0]!.shape;
          if(!made){invalid++;continue;}
          geometry=JSON.parse(made) as DetectedThing['geometry'];
        }
        const binding={edition:plan.edition_id,planId:plan.id,bindingSha256:plan.binding_sha256,cellKey:job.cellKey,regionId:plan.region_id,datasetId:plan.dataset_id,detector};
        try{
          const reconciled=await reconcileEvidence(c,{id:discoveryUuid(`detection:${plan.binding_sha256}:${job.cellKey}:${thing.sourceKey}`),kind:thing.kind,source,detector,
            sourceKey:`dataset:${plan.dataset_id}:${thing.sourceKey}`.slice(0,600),contentSha256:discoveryDigest({thing,binding}),binding,target:thing.target,scope:thing.scope,geometry,
            uncertaintyMetres:thing.uncertaintyMetres,score:thing.score,summary:{...thing.summary,dataset:plan.dataset_title,region:plan.region_title},payload:null,actorId:SCHEDULE,
            recordedAt:new Date().toISOString(),regionId:plan.region_id});
          evidenceIds.add(reconciled.evidenceId);leadIds.add(reconciled.leadId);
          if(reconciled.outcome==='CREATED')created++;else if(reconciled.outcome==='SUPPRESSED')suppressed++;else if(reconciled.outcome==='ATTACHED')attached++;
        }catch(error){
          // Too crowded to decide automatically: counted and left for the next edition or a person, not a reason to fail the cell.
          if(error instanceof LeadError&&error.code==='lead_reconciliation_too_dense'){undecided++;continue;}
          throw error;
        }
      }
      // Context units are kept with the plan that read them; the leads inside them are assessed again with what they say.
      let units=0,informed=0;
      for(const unit of result.context??[]){
        const kept=(await c.query<{id:string}>(`INSERT INTO rockdev.detection_context(id,plan_id,region_id,kind,source_key,name,suitability,properties,geometry)
          SELECT $1,$2,$3,$4,$5,$6,$7,$8,ST_Multi(g) FROM (SELECT ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($9),4326)),3) g) x WHERE NOT ST_IsEmpty(g)
          ON CONFLICT(plan_id,source_key) DO NOTHING RETURNING id`,[discoveryUuid(`detection-context:${plan.id}:${unit.sourceKey}`),plan.id,plan.region_id,unit.kind,unit.sourceKey.slice(0,600),
          unit.name?.slice(0,240)??null,unit.suitability,JSON.stringify(unit.properties),JSON.stringify(unit.geometry)])).rows[0];
        if(!kept)continue;
        units++;
        const inside=(await c.query<{id:string}>(`UPDATE rockdev.leads l SET assessment_stale=true FROM rockdev.detection_context x
          WHERE x.id=$1 AND l.state<>'MERGED' AND ST_Intersects(x.geometry,l.location) RETURNING l.id`,[kept.id])).rows.map(row=>row.id);
        // A unit the size of a country holds more leads than one step should assess: the rest stay marked and follow in the background.
        informed+=await assessLeads(c,inside.slice(0,2000));
      }
      const sum=(key:string,value:number)=>(before.statistics?.[key]??0)+value;
      const statistics={...result.statistics,found:sum('found',result.things.length),created:sum('created',created),attached:sum('attached',attached),suppressed:sum('suppressed',suppressed),
        undecided:sum('undecided',undecided),invalid:sum('invalid',invalid),...(result.context?{units:sum('units',units),leadsInformed:sum('leadsInformed',informed)}:{})};
      if(result.continueFrom){
        await c.query(`UPDATE rockdev.detection_cells SET state='WAITING',attempts=greatest(0,attempts-1),leased_by=NULL,leased_until=NULL,progress=$2 WHERE id=$1`,
          [job.cellId,JSON.stringify({continueFrom:result.continueFrom,evidenceIds:[...evidenceIds].slice(0,5000),leadIds:[...leadIds].slice(0,5000),statistics})]);
        return;
      }
      // What an earlier plan found in this cell and this one did not find again is history, no longer evidence in use.
      const stale=(await c.query<{lead_id:string}>(`UPDATE rockdev.lead_evidence_links k SET currency='SUPERSEDED' FROM rockdev.lead_evidence e
        WHERE k.evidence_id=e.id AND k.currency='CURRENT' AND e.binding->>'regionId'=$1 AND e.binding->>'cellKey'=$2 AND e.source=$3 AND e.detector LIKE $4 AND e.binding->>'planId'<>$5
        RETURNING k.lead_id`,[plan.region_id,job.cellKey,source,plan.detector_key+'@%',plan.id])).rows.map(row=>row.lead_id);
      if(stale.length)await refreshLeads(c,[...new Set(stale)]);
      const receiptId=discoveryUuid(`detection-receipt:${job.cellId}:${job.generation}`),outcome=result.outcome==='NO_DATA'?'NO_DATA':evidenceIds.size||Number(statistics.units??0)>0?'COMPLETED':'EMPTY';
      await c.query(`INSERT INTO rockdev.detection_receipts(id,cell_id,plan_id,binding_sha256,cell_key,input_sha256,generation,outcome,statistics,evidence_ids,lead_ids,worker,started_at)
        SELECT $1,c.id,c.plan_id,$2,c.cell_key,c.input_sha256,c.generation,$3,$4,$5,$6,$7,$8 FROM rockdev.detection_cells c WHERE c.id=$9`,
        [receiptId,plan.binding_sha256,outcome,JSON.stringify({...statistics,superseded:stale.length}),[...evidenceIds].slice(0,5000),[...leadIds].slice(0,5000),this.worker,job.startedAt,job.cellId]);
      await c.query("UPDATE rockdev.detection_cells SET state='COMPLETED',receipt_id=$2,finished_at=clock_timestamp(),leased_by=NULL,leased_until=NULL,progress=NULL,failure=NULL WHERE id=$1",[job.cellId,receiptId]);
    });
  }

  /** One round of background work: read the catalogue now and then, list a page of cells, process cells for a while. */
  async tick(options:{sync?:boolean;budgetMilliseconds?:number}={}){
    if(options.sync)await this.sync();
    const listed=await this.list();
    const until=Date.now()+(options.budgetMilliseconds??5000);let done=0;
    for(;;){
      const outcome=await this.runOne();
      if(outcome==='IDLE')break;
      done++;
      if(Date.now()>=until)break;
    }
    return {listed:listed?.listed??0,processed:done};
  }

  // ── What people see ───────────────────────────────────────────────────────────────────────────────────────────
  /** Cells in view for the map: one shape per cell of ground, with how the work on it stands across detectors. */
  async coverage(raw:unknown){
    const q=DetectionCoverageQuerySchema.parse(raw);
    const rows=(await this.pool.query<{region_id:string;cell_key:string;waiting:number;running:number;completed:number;failed:number;prioritised:boolean;footprint:string}>(`
      SELECT p.region_id,c.cell_key,count(*) FILTER (WHERE c.state='WAITING')::int waiting,count(*) FILTER (WHERE c.state='RUNNING')::int running,
        count(*) FILTER (WHERE c.state='COMPLETED')::int completed,count(*) FILTER (WHERE c.state='FAILED')::int failed,bool_or(c.priority>0 AND c.state='WAITING') prioritised,
        ST_AsGeoJSON(min(c.footprint::text)::public.geometry,6) footprint
      FROM rockdev.detection_cells c JOIN rockdev.detection_plans p ON p.id=c.plan_id
      WHERE p.state IN ('ACTIVE','PAUSED') AND c.footprint && ST_MakeEnvelope($1,$2,$3,$4,4326) AND c.state IN ('WAITING','RUNNING','COMPLETED','FAILED')
      GROUP BY p.region_id,c.cell_key ORDER BY p.region_id,c.cell_key LIMIT $5`,[q.west,q.south,q.east,q.north,q.limit+1])).rows;
    return {contract:DETECTION_CONTRACT,limited:rows.length>q.limit,cells:rows.slice(0,q.limit).map(row=>({regionId:row.region_id,key:row.cell_key,
      state:row.running?'RUNNING':row.waiting?'WAITING':row.failed?'FAILED':'COMPLETED',detectors:row.waiting+row.running+row.completed+row.failed,completed:row.completed,failed:row.failed,
      prioritised:row.prioritised,geometry:JSON.parse(row.footprint) as unknown}))};
  }
  private async planCounts(c:Db,where:string,values:unknown[]){
    return (await c.query<PlanRow&{listed:boolean;cells_total:number|null;listing_failure:string|null;stopped_by:string|null;created_at:Date;counts:Record<string,number>;seconds:number|null;last_failure:string|null}>(`
      SELECT ${PLAN_COLUMNS},p.listed,p.cells_total,p.listing_failure,p.stopped_by,p.created_at,
        coalesce((SELECT jsonb_object_agg(s.state,s.n) FROM (SELECT c.state,count(*) n FROM rockdev.detection_cells c WHERE c.plan_id=p.id ${where} GROUP BY c.state) s),'{}'::jsonb) counts,
        (SELECT avg(extract(epoch FROM r.finished_at-r.started_at)) FROM (SELECT finished_at,started_at FROM rockdev.detection_receipts WHERE plan_id=p.id ORDER BY finished_at DESC LIMIT 50) r) seconds,
        (SELECT c.failure FROM rockdev.detection_cells c WHERE c.plan_id=p.id AND c.state='FAILED' ORDER BY c.finished_at DESC NULLS LAST LIMIT 1) last_failure
      FROM rockdev.detection_plans p WHERE p.state IN ('ACTIVE','PAUSED') OR (p.state='CANCELLED' AND p.stopped_by='ADMINISTRATOR') ORDER BY p.region_id,p.dataset_title,p.detector_key`,values)).rows;
  }
  private planView(row:Awaited<ReturnType<DetectionSchedule['planCounts']>>[number]){
    const counts=Object.fromEntries(STATES.map(state=>[state.toLowerCase(),Number(row.counts[state]??0)])) as Record<Lowercase<typeof STATES[number]>,number>;
    const definition=definitionOf(row.detector_key),each=row.seconds??definition?.resources.typicalCellSeconds??null;
    return {id:row.id,regionId:row.region_id,regionTitle:row.region_title,datasetId:row.dataset_id,datasetTitle:row.dataset_title,datasetKind:row.dataset_kind,editionId:row.edition_id,
      /** The name this plan's evidence carries on a lead (`sources`), so a list of leads can be narrowed to it. The
       * national scanner's leads carry its own pipeline name; a plan nothing here can run produces none. */
      ...(row.runner==='BUILT_IN'?{source:datasetSource(row)}:row.runner==='LEGACY_SCANNER'?{source:'LIDAR_SCANNER'}:{}),
      detector:{key:row.detector_key,version:row.detector_version,title:definition?.title??row.detector_key},runner:row.runner,state:row.state,stoppedBy:row.stopped_by,extent:row.extent,
      resolutionMetres:row.resolution_metres,listed:row.listed,cellsTotal:row.cells_total,listingFailure:row.listing_failure,cells:counts,
      /** Seconds one cell takes: measured from this plan's own receipts when it has any, otherwise what the detector declares. */
      secondsPerCell:each===null?null:Math.round(each*10)/10,measured:row.seconds!==null,remainingSeconds:each===null?null:Math.round((counts.waiting+counts.running)*each),
      lastFailure:row.last_failure,createdAt:row.created_at.toISOString()};
  }
  /** Every plan in use, with its progress, and what the whole schedule is set to. For Administration and Activity. */
  async plans(){
    return discoveryTransaction(this.pool,async c=>{
      const controls=await this.controls(c),rows=await this.planCounts(c,'',[]);
      const legacy=rows.some(row=>row.runner==='LEGACY_SCANNER')?(await c.query<{state:string;n:string}>('SELECT state,count(*) n FROM rockdev.lead_processing_history GROUP BY state')).rows:[];
      const hour=Number((await c.query<{n:string}>("SELECT count(*) n FROM rockdev.detection_cells WHERE finished_at>clock_timestamp()-interval '1 hour' AND carried_from IS NULL AND state IN ('COMPLETED','FAILED')")).rows[0]!.n);
      return {contract:DETECTION_CONTRACT,controls:{paused:controls.paused,cellsPerHour:controls.cells_per_hour,attempts:controls.attempts,revision:controls.revision,processedLastHour:hour},
        runners:this.runners.map(runner=>({key:runner.key,version:runner.version})),plans:rows.map(row=>this.planView(row)),
        /** The national scanner keeps its own queue; this is its history in the same words. */
        legacyScanner:Object.fromEntries(legacy.map(row=>[row.state,Number(row.n)]))};
    });
  }
  /**
   * What can be analysed on a piece of ground and how far that has come: per detector, the datasets that qualify and
   * those that do not (and why), cells finished and remaining, and an estimate of the remaining work.
   */
  async overview(raw:unknown){
    const {geometry}=DetectionOverviewRequestSchema.parse(raw),shape=JSON.stringify(geometry);
    const box=(await this.pool.query<{w:number;s:number;e:number;n:number;valid:boolean;area:number}>(`SELECT ST_XMin(g) w,ST_YMin(g) s,ST_XMax(g) e,ST_YMax(g) n,ST_IsValid(g) valid,ST_Area(g::geography) area
      FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) g) x`,[shape])).rows[0]!;
    if(!box.valid)leadFail(400,'detection_area_invalid','The outline crosses itself or is otherwise not valid.');
    const catalogue=await this.catalogue(60_000),regions=catalogue.regions.filter(region=>!(region.bounds[2]<box.w||region.bounds[0]>box.e||region.bounds[3]<box.s||region.bounds[1]>box.n));
    return discoveryTransaction(this.pool,async c=>{
      const controls=await this.controls(c);
      const plans=(await this.planCounts(c,'AND (c.footprint IS NULL OR ST_Intersects(c.footprint,ST_SetSRID(ST_GeomFromGeoJSON($1),4326)))',[shape])).map(row=>this.planView(row));
      const detectors:{key:string;title:string;maximumResolutionMetres:number|null;regionId:string;regionTitle:string;state:string;
        datasets:{datasetId:string;title:string;kind:string;resolutionMetres:number|null;eligible:boolean;reason:string|null;selected:boolean;plan:ReturnType<DetectionSchedule['planView']>|null}[]}[]=[];
      for(const region of regions)for(const configured of region.detectors){
        const definition=definitionOf(configured.key);
        if(!definition||definition.extent==='NONE'||!configured.enabled)continue;
        const datasets=region.datasets.filter(dataset=>dataset.state==='ACTIVE'&&dataset.edition).map(dataset=>{
          const eligibility=this.eligibility(configured.key,dataset),plan=plans.find(item=>item.datasetId===dataset.id&&item.detector.key===configured.key)??null;
          return {datasetId:dataset.id,title:dataset.title,kind:dataset.kind,resolutionMetres:dataset.edition!.resolutionMetres,eligible:eligibility.eligible,reason:eligibility.reason??null,selected:dataset.detectors.includes(configured.key),plan};
        }).filter(dataset=>dataset.eligible||dataset.reason==='TOO_COARSE'||dataset.reason==='UNKNOWN_RESOLUTION'||dataset.reason==='NOT_PROCESSABLE');
        const active=datasets.flatMap(dataset=>dataset.plan&&dataset.plan.state!=='CANCELLED'?[dataset.plan]:[]),cells=active.reduce((sum,plan)=>({waiting:sum.waiting+plan.cells.waiting,running:sum.running+plan.cells.running,
          completed:sum.completed+plan.cells.completed,failed:sum.failed+plan.cells.failed}),{waiting:0,running:0,completed:0,failed:0});
        // Nothing of the right kind at all, or only data too poor for this detector: the two reasons there is no work to do.
        const usable=datasets.filter(dataset=>dataset.eligible&&dataset.selected),own=usable.filter(dataset=>dataset.plan?.runner==='BUILT_IN');
        const state=!datasets.some(dataset=>dataset.eligible)?(datasets.length?'INSUFFICIENT_QUALITY':'UNAVAILABLE_DATA')
          // Data that qualifies but that nothing here works on: say which of the two it is instead of showing a queue that never moves.
          :!own.length&&usable.some(dataset=>dataset.plan?.runner==='LEGACY_SCANNER')?'EXTERNAL':!own.length&&usable.some(dataset=>dataset.plan?.runner==='UNAVAILABLE')?'NOT_RUNNABLE'
          :cells.running?'RUNNING':cells.waiting?'WAITING':cells.failed&&!cells.completed?'FAILED':cells.completed?'COMPLETED':'WAITING';
        detectors.push({key:configured.key,title:definition.title,maximumResolutionMetres:definition.maximumResolutionMetres,regionId:region.id,regionTitle:region.title,state,datasets});
      }
      const inArea=detectors.flatMap(item=>item.datasets.flatMap(dataset=>dataset.plan&&dataset.plan.state!=='CANCELLED'?[dataset.plan]:[]));
      const remaining=inArea.reduce((sum,plan)=>sum+plan.cells.waiting+plan.cells.running,0),seconds=inArea.reduce((sum,plan)=>sum+(plan.remainingSeconds??0),0);
      const queue=(await c.query<{waiting:string;running:string;ahead:string}>(`SELECT count(*) FILTER (WHERE c.state='WAITING') waiting,count(*) FILTER (WHERE c.state='RUNNING') running,
          count(*) FILTER (WHERE c.state='WAITING' AND c.priority>0 AND NOT (c.footprint IS NOT NULL AND ST_Intersects(c.footprint,ST_SetSRID(ST_GeomFromGeoJSON($1),4326)))) ahead
        FROM rockdev.detection_cells c JOIN rockdev.detection_plans p ON p.id=c.plan_id WHERE p.state='ACTIVE' AND p.runner='BUILT_IN' AND c.state IN ('WAITING','RUNNING')`,[shape])).rows[0]!;
      return {contract:DETECTION_CONTRACT,areaSquareMetres:Math.round(box.area),regions:regions.map(region=>({id:region.id,title:region.title})),
        controls:{paused:controls.paused,cellsPerHour:controls.cells_per_hour},detectors,
        remaining:{cells:remaining,seconds,completed:inArea.reduce((sum,plan)=>sum+plan.cells.completed,0),failed:inArea.reduce((sum,plan)=>sum+plan.cells.failed,0)},
        queue:{waiting:Number(queue.waiting),running:Number(queue.running),prioritisedElsewhere:Number(queue.ahead)}};
    });
  }

  /**
   * Put the waiting cells of an area ahead of ordinary background work. Requests are served in the order they were
   * made. Nothing is created, nothing finished is repeated, and the pause and hourly limit still apply.
   */
  async prioritise(actor:string,raw:unknown){
    const request=DetectionPriorityRequestSchema.parse(raw),actorId='user:'+actor,sha=discoveryDigest(request),shape=JSON.stringify(request.geometry);
    return discoveryTransaction(this.pool,async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['detection-priority:'+request.mutationId]);
      const prior=(await c.query<{request_sha256:string;actor_id:string;response:Record<string,unknown>}>('SELECT request_sha256,actor_id,response FROM rockdev.detection_priority_requests WHERE mutation_id=$1',[request.mutationId])).rows[0];
      if(prior){
        if(prior.request_sha256!==sha||prior.actor_id!==actorId)leadFail(409,'detection_mutation_reused','This mutation identifier was already used for a different request.');
        return {...prior.response,replayed:true};
      }
      const area=(await c.query<{valid:boolean;area:number}>('SELECT ST_IsValid(g) valid,ST_Area(g::geography) area FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) g) x',[shape])).rows[0]!;
      if(!area.valid)leadFail(400,'detection_area_invalid','The outline crosses itself or is otherwise not valid.');
      if(area.area>2_500_000_000)leadFail(422,'detection_area_too_large','An area to prioritise may cover at most 2,500 km². Select a smaller area.');
      const id=discoveryUuid('detection-priority:'+request.mutationId);
      // Earlier requests keep their place: each new request ranks just below the ones before it.
      const rank=(await c.query<{rank:number}>('SELECT greatest(1,1000000-count(*))::int rank FROM rockdev.detection_priority_requests')).rows[0]!.rank;
      const raised=(await c.query(`UPDATE rockdev.detection_cells c SET priority=$2,priority_request_id=$3 FROM rockdev.detection_plans p
        WHERE p.id=c.plan_id AND p.state IN ('ACTIVE','PAUSED') AND c.state='WAITING' AND c.priority<$2 AND c.footprint IS NOT NULL AND ST_Intersects(c.footprint,ST_SetSRID(ST_GeomFromGeoJSON($1),4326))`,
        [shape,rank,id])).rowCount??0;
      const counts=(await c.query<{state:string;n:string;ahead:string}>(`SELECT c.state,count(*) n,count(*) FILTER (WHERE c.priority>$2) ahead FROM rockdev.detection_cells c JOIN rockdev.detection_plans p ON p.id=c.plan_id
        WHERE p.state IN ('ACTIVE','PAUSED') AND c.footprint IS NOT NULL AND ST_Intersects(c.footprint,ST_SetSRID(ST_GeomFromGeoJSON($1),4326)) GROUP BY c.state`,[shape,rank])).rows;
      const of=(state:string)=>Number(counts.find(row=>row.state===state)?.n??0);
      const response={contract:DETECTION_CONTRACT,requestId:id,raised,alreadyAhead:Number(counts.find(row=>row.state==='WAITING')?.ahead??0),running:of('RUNNING'),completed:of('COMPLETED'),failed:of('FAILED'),
        waiting:of('WAITING'),replayed:false};
      await c.query(`INSERT INTO rockdev.detection_priority_requests(id,mutation_id,request_sha256,actor_id,geometry,note,response)
        VALUES($1,$2,$3,$4,ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($5),4326)),$6,$7)`,[id,request.mutationId,sha,actorId,shape,request.note||null,JSON.stringify(response)]);
      await event(c,'PRIORITY_RAISED',null,actorId,{requestId:id,raised});
      return response;
    });
  }

  // ── What administrators decide ────────────────────────────────────────────────────────────────────────────────
  async planAction(actor:string,planId:string,raw:unknown){
    const request=DetectionPlanActionSchema.parse(raw),actorId='user:'+actor;
    await discoveryTransaction(this.pool,async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['detection-mutation:'+request.mutationId]);
      if((await c.query('SELECT 1 FROM rockdev.detection_events WHERE mutation_id=$1',[request.mutationId])).rowCount)return;
      const plan=(await c.query<{state:string;runner:string;stopped_by:string|null;dataset_id:string;detector_key:string}>('SELECT state,runner,stopped_by,dataset_id,detector_key FROM rockdev.detection_plans WHERE id=$1 FOR UPDATE',[planId])).rows[0];
      if(!plan)leadFail(404,'detection_plan_not_found','This plan does not exist.');
      if(plan!.runner==='LEGACY_SCANNER')leadFail(409,'detection_plan_legacy','This dataset is processed by the national scanner, which has its own controls.');
      const refuse=()=>leadFail(409,'detection_plan_state',`A plan that is ${plan!.state.toLowerCase()} cannot take this step.`);
      if(request.action==='PAUSE'){
        if(plan!.state!=='ACTIVE')refuse();
        await c.query("UPDATE rockdev.detection_plans SET state='PAUSED',updated_at=clock_timestamp() WHERE id=$1",[planId]);
        await event(c,'PLAN_PAUSED',planId,actorId,{},request.mutationId);
      }else if(request.action==='RESUME'){
        if(plan!.state==='PAUSED')await c.query("UPDATE rockdev.detection_plans SET state='ACTIVE',updated_at=clock_timestamp() WHERE id=$1",[planId]);
        else if(plan!.state==='CANCELLED'&&plan!.stopped_by==='ADMINISTRATOR'){
          if((await c.query("SELECT 1 FROM rockdev.detection_plans WHERE dataset_id=$1 AND detector_key=$2 AND state IN ('ACTIVE','PAUSED')",[plan!.dataset_id,plan!.detector_key])).rowCount)
            leadFail(409,'detection_plan_replaced','A newer plan for this dataset and detector is in use.');
          await c.query("UPDATE rockdev.detection_plans SET state='ACTIVE',stopped_by=NULL,updated_at=clock_timestamp() WHERE id=$1",[planId]);
          await c.query("UPDATE rockdev.detection_cells SET state='WAITING',queued_at=clock_timestamp() WHERE plan_id=$1 AND state='CANCELLED'",[planId]);
        }else refuse();
        await event(c,'PLAN_RESUMED',planId,actorId,{},request.mutationId);
      }else if(request.action==='CANCEL'){
        if(plan!.state!=='ACTIVE'&&plan!.state!=='PAUSED')refuse();
        await c.query("UPDATE rockdev.detection_plans SET state='CANCELLED',stopped_by='ADMINISTRATOR',updated_at=clock_timestamp() WHERE id=$1",[planId]);
        // Running work loses its lease and its result is dropped; finished work and its receipts stay.
        const cells=(await c.query("UPDATE rockdev.detection_cells SET state='CANCELLED',leased_by=NULL,leased_until=NULL WHERE plan_id=$1 AND state IN ('WAITING','RUNNING','FAILED')",[planId])).rowCount;
        await event(c,'PLAN_CANCELLED',planId,actorId,{cells},request.mutationId);
      }else{
        if(plan!.state!=='ACTIVE'&&plan!.state!=='PAUSED')refuse();
        // Explicit reprocessing is the only thing that sets finished work aside. Its receipts remain as history.
        const cells=(await c.query(`UPDATE rockdev.detection_cells SET state='WAITING',generation=generation+1,attempts=0,receipt_id=NULL,carried_from=NULL,failure=NULL,progress=NULL,
          started_at=NULL,finished_at=NULL,queued_at=clock_timestamp() WHERE plan_id=$1 AND state IN ('COMPLETED','FAILED')`,[planId])).rowCount;
        await event(c,'PLAN_REPROCESS',planId,actorId,{cells},request.mutationId);
      }
    });
    return this.plans();
  }
  async setControls(actor:string,raw:unknown){
    const request=DetectionControlsRequestSchema.parse(raw);
    await discoveryTransaction(this.pool,async c=>{
      const changed=(await c.query(`UPDATE rockdev.detection_controls SET paused=$2,cells_per_hour=$3,revision=revision+1,updated_by=$4,updated_at=clock_timestamp() WHERE revision=$1`,
        [request.expectedRevision,request.paused,request.cellsPerHour,'user:'+actor])).rowCount;
      if(!changed)leadFail(409,'detection_controls_changed','Someone else changed these settings. Reload them and apply your change again.');
      await event(c,'CONTROLS_CHANGED',null,'user:'+actor,{paused:request.paused,cellsPerHour:request.cellsPerHour});
    });
    return this.plans();
  }
}

/** Keep the schedule working in the background. Returns how to stop it. */
export function startDetectionSchedule(schedule:DetectionSchedule,onError:(error:unknown)=>void,options:{idleMilliseconds?:number;syncMilliseconds?:number}={}):()=>Promise<void>{
  let stopped=false,lastSync=0,timer:NodeJS.Timeout|undefined,wake:(()=>void)|undefined;
  const loop=(async()=>{
    while(!stopped){
      let busy=false;
      try{
        const sync=Date.now()-lastSync>=(options.syncMilliseconds??300_000);
        if(sync)lastSync=Date.now();
        const round=await schedule.tick({sync});busy=round.listed>0||round.processed>0;
      }catch(error){onError(error);}
      if(stopped)break;
      await new Promise<void>(done=>{wake=done;timer=setTimeout(done,busy?250:options.idleMilliseconds??15_000);timer.unref();});
    }
  })();
  return async()=>{stopped=true;clearTimeout(timer);wake?.();await loop;};
}
