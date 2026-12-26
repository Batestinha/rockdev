// Regional learning. Each region's detector learns from what people found where it pointed, and from the known
// places it did not point at. Nothing here reads an image, and nothing a detector, an import or another model said
// is ever taken for a label: only what a person determined counts.
import type {PoolClient} from 'pg';
import {detector as definitionOf,projector,resolveCoordinateSystem,type CoordinateSystem,type ProcessingGrid} from '@topomare/geography-contracts';
import {LEARNING_GATES,LEARNING_TRAINING_NEEDS,LearningCategorySchema,LearningControlSchema,LearningModelSchema,LearningRollbackSchema,LearningStatusSchema,REGIONAL_LEARNING_CONTRACT,
  evaluateLearningModel,learningCounts,learningPartition,learningReadiness,trainLearningModel,
  type LearningCategory,type LearningClass,type LearningExample,type LearningModel,type LearningScope} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryTransaction,discoveryUuid} from './discovery-support.js';
import {assessLeads,leadFail} from './lead-reconciliation.js';
export {activeLearningModels} from './learning-models.js';

type Db=Pick<PoolClient,'query'>;
type Scope={region_id:string;region_title:string;detector_key:string;detector_version:string;grid:ProcessingGrid;coordinate_systems:CoordinateSystem[]};
const name=(scope:Scope)=>`${scope.detector_key}@${scope.detector_version}`;
/** The classes a detector proposes single things of. Area proposals are searched by people, not judged one by one. */
const classesOf=(key:string):LearningClass[]=>{
  const outputs=definitionOf(key)?.outputs??[];
  return [...(outputs.includes('BOULDER_CANDIDATES')?['BOULDER' as const]:[]),...(outputs.includes('CLIFF_CANDIDATES')?['CLIFF' as const]:[])];
};
/** A known place this close to a detection may be the same thing or its neighbour: only a person can say. */
export const LEARNING_UNDECIDED_METRES=25;
// Determinations a person makes by looking at the thing, on the ground or on imagery and terrain.
const LOOKED=['FIELD','IMAGERY','TERRAIN'],HUMAN_BASIS=['EXPLICIT','CONVERSION','REVIEW','LINK','HUMAN_FIND','MATCH_DECIDED'];
const number=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:null;
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};

export class RegionalLearning{
  constructor(private readonly pool:DatabasePool,private readonly options:{enabled:boolean}={enabled:false}){}

  private async scopes(db:Db){
    const rows=(await db.query<Scope>(`SELECT DISTINCT ON(region_id,detector_key,detector_version) region_id,region_title,detector_key,detector_version,grid,coordinate_systems
      FROM rockdev.detection_plans WHERE runner='BUILT_IN' AND extent='CELL' AND state IN ('ACTIVE','PAUSED') ORDER BY region_id,detector_key,detector_version,created_at DESC`)).rows;
    return rows.filter(row=>classesOf(row.detector_key).length>0);
  }

  /** Everything people have determined about one detector's work in one region, one example per physical thing. */
  async examples(db:Db,scope:Scope):Promise<{examples:LearningExample[];undecided:number;buffered:number}>{
    const system=resolveCoordinateSystem(scope.grid.crs,scope.coordinate_systems);
    if(!system)return {examples:[],undecided:0,buffered:0};
    const project=projector(system),classes=classesOf(scope.detector_key),detector=name(scope);
    const place=(x:number,y:number)=>{const [px,py]=project.forward([x,y]);return learningPartition(scope.grid.crs,px,py);};
    const detected=(await db.query<{id:string;target:LearningClass;x:number;y:number;resolution:string;score:number|null;summary:unknown;source:string;
      findings:{determination:string;at:string;detail:unknown}[];decided:{resolution:string;basis:string;actor:string|null;at:string}|null}>(`
      WITH detected AS (
        SELECT DISTINCT ON(k.lead_id) k.lead_id,e.score,e.summary,e.source
        FROM rockdev.lead_evidence e JOIN rockdev.lead_evidence_links k ON k.evidence_id=e.id
        -- Only this detector's own detections in use. Imports, reports and the national pipeline's candidates are not its work.
        WHERE e.binding ? 'cellKey' AND e.binding->>'regionId'=$1 AND e.detector=$2 AND e.kind='DETECTION' AND e.legacy_candidate_id IS NULL
          AND k.currency='CURRENT' AND k.role='SUPPORTING'
        ORDER BY k.lead_id,e.score DESC NULLS LAST,e.id
      ) SELECT l.id,l.target,ST_X(l.location) x,ST_Y(l.location) y,l.resolution,d.score,d.summary,d.source,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('determination',f.determination,'at',f.observed_at,'detail',f.detail) ORDER BY f.observed_at DESC,f.recorded_at DESC,f.id DESC),'[]'::jsonb)
          FROM rockdev.lead_family(ARRAY[l.id]) m JOIN rockdev.lead_findings f ON f.lead_id=m.member_id
          WHERE f.method=ANY($3::text[]) AND f.determination IN ('PRESENT','ABSENT','WRONG_TARGET','UNSUITABLE')
            AND NOT EXISTS(SELECT 1 FROM rockdev.lead_finding_withdrawals w WHERE w.finding_id=f.id)) findings,
        (SELECT jsonb_build_object('resolution',r.resolution,'basis',r.basis,'actor',r.actor_id,'at',r.recorded_at)
          FROM rockdev.lead_resolutions r WHERE r.lead_id=l.id ORDER BY r.recorded_at DESC,r.id DESC LIMIT 1) decided
      FROM detected d JOIN rockdev.leads l ON l.id=d.lead_id WHERE l.scope='OBJECT' AND l.state='ACTIVE' AND l.target=ANY($4::text[]) ORDER BY l.id`,
      [scope.region_id,detector,LOOKED,classes])).rows;
    const examples:LearningExample[]=[];let buffered=0;
    const add=(example:Omit<LearningExample,'group'|'partition'>,x:number,y:number)=>{
      const where=place(x,y);
      if(where.partition==='BUFFER')buffered++;
      examples.push({...example,...where});
    };
    for(const row of detected){
      const labels:{at:number;category:LearningCategory;presence:boolean;correct?:string}[]=[];
      const finding=row.findings[0];
      if(finding)labels.push({at:Date.parse(finding.at),...(finding.determination==='PRESENT'?{category:'CONFIRMED' as const,presence:true}:finding.determination==='ABSENT'?{category:'FALSE_POSITIVE' as const,presence:false}
        :finding.determination==='UNSUITABLE'?{category:'UNSUITABLE' as const,presence:false}:{category:'WRONG_CLASS' as const,presence:false,correct:String(record(finding.detail).correctTarget??'')})});
      // What the lead was resolved to counts only while it stands, and only when a person resolved it. A place
      // that merely lies near, or a rule that closed the lead, says nothing about the thing itself.
      const decided=row.decided;
      if(decided&&decided.resolution===row.resolution&&decided.actor&&HUMAN_BASIS.includes(decided.basis)){
        if(['CONFIRMED','ALREADY_KNOWN'].includes(decided.resolution))labels.push({at:Date.parse(decided.at),category:'CONFIRMED',presence:true});
        if(decided.resolution==='BUSTED')labels.push({at:Date.parse(decided.at),category:'FALSE_POSITIVE',presence:false});
      }
      if(!labels.length)continue;
      const newest=[...labels].sort((a,b)=>b.at-a.at)[0]!;
      // A bust after "the rock is there and unclimbable" or "it is a cliff" keeps the more exact reason.
      const label=!newest.presence&&newest.category==='FALSE_POSITIVE'?labels.find(item=>!item.presence&&item.category!=='FALSE_POSITIVE')??newest:newest;
      const metrics=record(record(row.summary).metrics);
      add({id:`lead:${row.id}`,class:row.target,category:label.category,presence:label.presence,detected:true,score:row.score,heightMetres:number(metrics.heightMetres),
        slopeDegrees:number(metrics.faceSlopeDegrees),areaSquareMetres:number(metrics.areaSquareMetres),source:row.source},row.x,row.y);
      // The thing it really is was not proposed as such: a miss for that class, where this detector proposes that class.
      if(label.category==='WRONG_CLASS'&&label.correct&&label.correct!==row.target&&classes.includes(label.correct as LearningClass))
        add({id:`lead:${row.id}:as:${label.correct}`,class:label.correct as LearningClass,category:'WRONG_CLASS',presence:true,detected:false,score:null,heightMetres:null,slopeDegrees:null,areaSquareMetres:null,source:null},row.x,row.y);
    }
    // Known places with a surveyed position on ground this detector has finished, which it did not propose.
    const places=(await db.query<{id:string;kind:LearningClass;x:number;y:number;spoken:boolean;near:boolean}>(`
      WITH detected AS MATERIALIZED (
        SELECT DISTINCT k.lead_id FROM rockdev.lead_evidence e JOIN rockdev.lead_evidence_links k ON k.evidence_id=e.id
        WHERE e.binding ? 'cellKey' AND e.binding->>'regionId'=$1 AND e.detector=$2 AND e.kind='DETECTION' AND e.legacy_candidate_id IS NULL AND k.currency='CURRENT'
      ), analysed AS (
        SELECT DISTINCT p.id,p.kind,p.location FROM rockdev.detection_plans pl JOIN rockdev.detection_cells c ON c.plan_id=pl.id AND c.state='COMPLETED'
          JOIN rockdev.lead_known_places p ON ST_Intersects(c.footprint,p.location)
        WHERE pl.region_id=$1 AND pl.detector_key=$3 AND pl.detector_version=$4 AND pl.state IN ('ACTIVE','PAUSED') AND p.kind=ANY($5::text[])
      ) SELECT a.id,a.kind,ST_X(a.location) x,ST_Y(a.location) y,
        -- A lead of this detector already speaks for the place: it was confirmed as it, or the place came out of it.
        (EXISTS(SELECT 1 FROM rockdev.leads l JOIN detected d ON d.lead_id=l.id WHERE l.place_id=a.id)
          OR EXISTS(SELECT 1 FROM rockdev.lead_discoveries x JOIN detected d ON d.lead_id=x.lead_id WHERE x.place_id=a.id)) spoken,
        EXISTS(SELECT 1 FROM rockdev.leads l JOIN detected d ON d.lead_id=l.id WHERE l.state='ACTIVE' AND l.scope='OBJECT' AND ST_DWithin(l.location::geography,a.location::geography,$6)) near
      FROM analysed a JOIN rockdev.climbing_cache c ON c.id=a.id WHERE c.available AND c.record#>>'{spatial,precision}'='PRECISE' ORDER BY a.id`,
      [scope.region_id,detector,scope.detector_key,scope.detector_version,classes,LEARNING_UNDECIDED_METRES])).rows;
    let undecided=0;
    for(const row of places){
      if(row.spoken)continue;
      if(row.near){undecided++;continue;}
      add({id:`place:${row.id}`,class:row.kind,category:'MISSED',presence:true,detected:false,score:null,heightMetres:null,slopeDegrees:null,areaSquareMetres:null,source:null},row.x,row.y);
    }
    return {examples:examples.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0),undecided,buffered};
  }

  private async active(db:Db,scope:Scope){
    const row=(await db.query<{model_sha256:string|null;model:unknown;created_at:Date;reason:string}>(`SELECT a.model_sha256,m.model,a.created_at,a.reason FROM rockdev.regional_learning_activations a
      LEFT JOIN rockdev.regional_learning_models m ON m.model_sha256=a.model_sha256 WHERE a.region_id=$1 AND a.detector=$2 ORDER BY a.seq DESC LIMIT 1`,[scope.region_id,name(scope)])).rows[0];
    return row?{sha256:row.model_sha256,model:row.model_sha256?LearningModelSchema.parse(row.model):null,since:row.created_at,reason:row.reason}:null;
  }
  /** Leads carrying this detector's work in this region are read again with whatever is in use now. */
  private stale(c:Db,scope:Scope){
    return c.query(`UPDATE rockdev.leads l SET assessment_stale=true WHERE l.state<>'MERGED' AND EXISTS(SELECT 1 FROM rockdev.lead_evidence_links k JOIN rockdev.lead_evidence e ON e.id=k.evidence_id
      WHERE k.lead_id=l.id AND e.binding ? 'cellKey' AND e.binding->>'regionId'=$1 AND e.detector=$2)`,[scope.region_id,name(scope)]);
  }

  /**
   * One round: for every region's detector, freeze what people found, train, judge on test ground against what is
   * in use, and promote only what passes. Where evidence is thin, or a model does not pass, nothing changes: the
   * model in use stays, and without one the detector's own rules do.
   */
  async run():Promise<{regionId:string;detector:string;outcome:'PAUSED'|'UNCHANGED'|'NOT_READY'|'PROMOTED'|'REFUSED';reasonCodes?:string[];modelSha256?:string}[]>{
    const out:Awaited<ReturnType<RegionalLearning['run']>>=[];
    for(const scope of await this.scopes(this.pool))out.push(await discoveryTransaction(this.pool,async c=>{
      const detector=name(scope),result=(outcome:typeof out[number]['outcome'],more:Partial<typeof out[number]>={})=>({regionId:scope.region_id,detector,outcome,...more});
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`regional-learning:${scope.region_id}|${detector}`]);
      if((await c.query('SELECT 1 FROM rockdev.regional_learning_controls WHERE region_id=$1 AND detector=$2 AND paused',[scope.region_id,detector])).rowCount)return result('PAUSED');
      const {examples}=await this.examples(c,scope),snapshotSha=discoveryDigest(examples);
      if((await c.query('SELECT 1 FROM rockdev.regional_learning_snapshots WHERE region_id=$1 AND detector=$2 AND snapshot_sha256=$3',[scope.region_id,detector,snapshotSha])).rowCount)return result('UNCHANGED');
      const model=trainLearningModel({regionId:scope.region_id,detector,snapshotSha256:snapshotSha,examples});
      if(!model)return result('NOT_READY');
      const snapshotId=discoveryUuid(`regional-learning-snapshot:${scope.region_id}|${detector}|${snapshotSha}`),modelSha=discoveryDigest(model);
      await c.query('INSERT INTO rockdev.regional_learning_snapshots(id,region_id,detector,snapshot_sha256,examples,counts) VALUES($1,$2,$3,$4,$5,$6)',
        [snapshotId,scope.region_id,detector,snapshotSha,JSON.stringify(examples),JSON.stringify(learningCounts(examples))]);
      await c.query('INSERT INTO rockdev.regional_learning_models(model_sha256,region_id,detector,snapshot_id,model) VALUES($1,$2,$3,$4,$5) ON CONFLICT(model_sha256) DO NOTHING',
        [modelSha,scope.region_id,detector,snapshotId,JSON.stringify(model)]);
      const incumbent=await this.active(c,scope);
      const evaluation=evaluateLearningModel({model,baseline:incumbent?.model??null,examples}),evaluationId=discoveryUuid(`regional-learning-evaluation:${modelSha}:${snapshotSha}:${incumbent?.sha256??'rules'}`);
      await c.query(`INSERT INTO rockdev.regional_learning_evaluations(id,region_id,detector,model_sha256,snapshot_id,baseline_model_sha256,metrics,gate_passed,reason_codes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [evaluationId,scope.region_id,detector,modelSha,snapshotId,incumbent?.sha256??null,JSON.stringify(evaluation.metrics),evaluation.gatePassed,evaluation.reasonCodes]);
      if(!evaluation.gatePassed)return result('REFUSED',{reasonCodes:evaluation.reasonCodes,modelSha256:modelSha});
      await c.query(`INSERT INTO rockdev.regional_learning_activations(id,region_id,detector,model_sha256,evaluation_id,reason) VALUES($1,$2,$3,$4,$5,'AUTOMATIC_QUALITY_GATE_PASSED')`,
        [discoveryUuid(`regional-learning-activation:${evaluationId}`),scope.region_id,detector,modelSha,evaluationId]);
      await this.stale(c,scope);
      return result('PROMOTED',{modelSha256:modelSha});
    }));
    return out;
  }

  /** Read leads again that wait for it, a bounded number at a time. Returns how many it read. */
  async assessWaiting(limit=500){
    return discoveryTransaction(this.pool,async c=>{
      const ids=(await c.query<{id:string}>(`SELECT id FROM rockdev.leads WHERE assessment_stale AND state<>'MERGED' ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,[limit])).rows.map(row=>row.id);
      return assessLeads(c,ids);
    });
  }
  /** A round an administrator asks for now. Refused while learning is not switched on for this installation. */
  async round(){
    if(!this.options.enabled)leadFail(409,'learning_disabled','Regional learning is not switched on for this installation.');
    return {round:await this.run(),assessed:await this.assessWaiting(),...await this.status()};
  }

  /** Go back to what was in use before, and hold automatic promotion there until an administrator lets it run again. */
  async rollback(actor:string,body:unknown){
    const request=LearningRollbackSchema.parse(body);
    return discoveryTransaction(this.pool,async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`regional-learning:${request.regionId}|${request.detector}`]);
      const id=discoveryUuid(`regional-learning-rollback:${request.mutationId}`);
      const replay=(await c.query<{region_id:string;detector:string;model_sha256:string|null}>('SELECT region_id,detector,model_sha256 FROM rockdev.regional_learning_activations WHERE id=$1',[id])).rows[0];
      if(replay){
        if(replay.region_id!==request.regionId||replay.detector!==request.detector)leadFail(409,'learning_mutation_reused','This mutation identifier was already used for a different request.');
        return {regionId:request.regionId,detector:request.detector,activeModel:replay.model_sha256,paused:true,replayed:true};
      }
      const history=(await c.query<{model_sha256:string|null;reason:string}>('SELECT model_sha256,reason FROM rockdev.regional_learning_activations WHERE region_id=$1 AND detector=$2 ORDER BY seq',[request.regionId,request.detector])).rows;
      // Each promotion stands on the one before it; each rollback takes the top one off. Going back twice never returns to what was left.
      const stack:string[]=[];
      for(const row of history){if(row.reason==='HUMAN_ROLLBACK')stack.pop();else if(row.model_sha256)stack.push(row.model_sha256);}
      const current=stack.at(-1)??null;
      if(!current)leadFail(409,'learning_nothing_to_roll_back','No learned model is in use here: the detector already runs on its own rules.');
      const previous=stack.at(-2)??null;
      await c.query(`INSERT INTO rockdev.regional_learning_activations(id,region_id,detector,model_sha256,actor_id,reason) VALUES($1,$2,$3,$4,$5,'HUMAN_ROLLBACK')`,[id,request.regionId,request.detector,previous,actor]);
      await c.query(`INSERT INTO rockdev.regional_learning_controls(region_id,detector,paused,updated_by) VALUES($1,$2,true,$3)
        ON CONFLICT(region_id,detector) DO UPDATE SET paused=true,updated_by=excluded.updated_by,updated_at=clock_timestamp()`,[request.regionId,request.detector,actor]);
      await c.query("INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail) VALUES($1,'rockdev.regional-learning.rollback','rockdev.regional-learning',$2,$3)",
        [actor,id,JSON.stringify({regionId:request.regionId,detector:request.detector,from:current,to:previous})]);
      const [detectorKey,detectorVersion]=request.detector.split('@');
      await this.stale(c,{region_id:request.regionId,detector_key:detectorKey!,detector_version:detectorVersion??''} as Scope);
      return {regionId:request.regionId,detector:request.detector,activeModel:previous,paused:true,replayed:false};
    });
  }
  async control(actor:string,body:unknown){
    const request=LearningControlSchema.parse(body);
    await this.pool.query(`INSERT INTO rockdev.regional_learning_controls(region_id,detector,paused,updated_by) VALUES($1,$2,$3,$4)
      ON CONFLICT(region_id,detector) DO UPDATE SET paused=excluded.paused,updated_by=excluded.updated_by,updated_at=clock_timestamp()`,[request.regionId,request.detector,request.paused,actor]);
    return request;
  }

  /** What Administration shows: versions, evaluations, false positives, misses, performance by ground, and every activation. */
  async status(){
    const scopes:LearningScope[]=[];
    for(const scope of await this.scopes(this.pool)){
      const detector=name(scope),{examples,undecided,buffered}=await this.examples(this.pool,scope),active=await this.active(this.pool,scope);
      const paused=Boolean((await this.pool.query('SELECT 1 FROM rockdev.regional_learning_controls WHERE region_id=$1 AND detector=$2 AND paused',[scope.region_id,detector])).rowCount);
      const evaluations=(await this.pool.query<{id:string;model_sha256:string;baseline_model_sha256:string|null;created_at:Date;gate_passed:boolean;reason_codes:string[];metrics:unknown}>(
        'SELECT id,model_sha256,baseline_model_sha256,created_at,gate_passed,reason_codes,metrics FROM rockdev.regional_learning_evaluations WHERE region_id=$1 AND detector=$2 ORDER BY created_at DESC,id LIMIT 10',[scope.region_id,detector])).rows;
      const activations=(await this.pool.query<{id:string;created_at:Date;model_sha256:string|null;reason:string;actor_id:string|null}>(
        'SELECT id,created_at,model_sha256,reason,actor_id FROM rockdev.regional_learning_activations WHERE region_id=$1 AND detector=$2 ORDER BY seq DESC LIMIT 30',[scope.region_id,detector])).rows;
      scopes.push({regionId:scope.region_id,regionTitle:scope.region_title,detector,detectorKey:scope.detector_key,detectorVersion:scope.detector_version,paused,
        active:active?.model?{modelSha256:active.sha256!,since:active.since.toISOString(),reason:active.reason,datasetSources:active.model.datasetSources,
          thresholds:Object.fromEntries(Object.entries(active.model.classes).map(([kind,part])=>[kind,part!.threshold]))}:null,
        rulesSince:active&&!active.model?active.since.toISOString():null,
        classes:classesOf(scope.detector_key).map(kind=>{
          const own=examples.filter(item=>item.class===kind),readiness=learningReadiness(examples,kind);
          return {class:kind,partitions:Object.fromEntries((['TRAIN','VALIDATION','TEST'] as const).map(partition=>[partition,learningCounts(own.filter(item=>item.partition===partition))])) as never,
            categories:Object.fromEntries(LearningCategorySchema.options.map(category=>[category,own.filter(item=>item.category===category).length])) as never,ready:readiness.ready,missing:readiness.missing};
        }),undecided,buffered,
        evaluations:evaluations.map(row=>({id:row.id,modelSha256:row.model_sha256,baselineModelSha256:row.baseline_model_sha256,at:row.created_at.toISOString(),gatePassed:row.gate_passed,reasonCodes:row.reason_codes,metrics:row.metrics as never})),
        activations:activations.map(row=>({id:row.id,at:row.created_at.toISOString(),modelSha256:row.model_sha256,reason:row.reason,actor:row.actor_id}))});
    }
    return LearningStatusSchema.parse({contract:REGIONAL_LEARNING_CONTRACT,generatedAt:new Date().toISOString(),enabled:this.options.enabled,
      needs:{training:LEARNING_TRAINING_NEEDS,heldOut:{positives:LEARNING_GATES.heldOutPositives,areas:LEARNING_GATES.heldOutAreas,negatives:LEARNING_GATES.heldOutNegatives,
        negativeSpecificity:LEARNING_GATES.negativeSpecificity,recall:LEARNING_GATES.recall,precision:LEARNING_GATES.precision}},scopes});
  }
}

/** Rounds in the background: learning is slow work, so a round every ten minutes is plenty; waiting leads are read in between. */
export function startRegionalLearning(learning:RegionalLearning,onError:(error:unknown)=>void,options:{roundMilliseconds?:number;idleMilliseconds?:number}={}):()=>Promise<void>{
  let stopped=false,lastRound=0,timer:NodeJS.Timeout|undefined,wake:(()=>void)|undefined;
  const loop=(async()=>{
    while(!stopped){
      let busy=false;
      try{
        if(Date.now()-lastRound>=(options.roundMilliseconds??600_000)){lastRound=Date.now();await learning.run();}
        busy=await learning.assessWaiting()>0;
      }catch(error){onError(error);}
      if(stopped)break;
      await new Promise<void>(done=>{wake=done;timer=setTimeout(done,busy?500:options.idleMilliseconds??30_000);timer.unref();});
    }
  })();
  return async()=>{stopped=true;clearTimeout(timer);wake?.();await loop;};
}
