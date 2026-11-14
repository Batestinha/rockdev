import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import type {DiscoveryDatabase} from './discovery-support.js';
import {discoveryDigest} from './discovery-support.js';
import {stageLearningSql} from '@topomare/rockexplorer/climbing/learning';
import {weakAreaGradient,areaTrainingBags,type WeakAreaBag} from '@topomare/rockexplorer/climbing/weak-area-learning';
import {pointAreaBags} from './discovery-area-learning.js';
import {corePointInputs} from './discovery-core-learning.js';

const kinds=['BOULDER'] as const;
const Example=z.object({id:z.string().uuid(),object_id:z.string().uuid(),observation_id:z.string().uuid().optional(),
  physical_place_id:z.string().min(1).optional(),
  coreEvidence:z.object({placeId:z.string().min(1),recordRevision:z.number().int().nonnegative(),evidenceSha256:z.string().regex(/^[a-f0-9]{64}$/u),
    evidenceId:z.string().min(1),evidenceRevision:z.number().int().nonnegative(),scanJobId:z.string().uuid()}).strict().optional(),
  candidate_id:z.string().uuid(),feature_schema:z.enum(['point-measurements-v1','point-measurements-v2']),source_sha256:z.string().regex(/^[a-f0-9]{64}$/u),kind:z.enum(kinds),presence:z.boolean(),
  spatial_group:z.string(),partition:z.enum(['TRAIN','VALIDATION','TEST','BUFFER']),
  features:z.array(z.number().finite().min(0).max(1)).length(10),baseline_score:z.number().min(0).max(1)}).strict()
  .refine(row=>Boolean(row.observation_id)!==Boolean(row.coreEvidence),'An example needs exactly one retained evidence authority');
type Example=z.infer<typeof Example>;
const Model=z.object({contract:z.literal('topomare.rockdev.point-community-ranker.v1'),
  featureSchema:z.literal('point-measurements-v2'),weights:z.array(z.number().finite()).length(11),
  evaluationScope:z.literal('EXPLICIT_COMMUNITY_DECISIONS_ONLY'),accuracy:z.literal('AREA_PRECISION_RECALL_NOT_ESTABLISHED'),
  accepted:z.boolean(),metrics:z.record(z.object({positives:z.number(),negatives:z.number(),areas:z.number(),
    auc:z.number().nullable(),baselineAuc:z.number().nullable()}).strict()),reasonCodes:z.array(z.string())}).strict();

/** Geographic learning groups (2026-11-09). Known boulders cluster in a few crags: hashed 10 km groups
 * put all of them in three groups and none in TEST, so no ranker could ever be evaluated. 2 km groups in a
 * fixed five-colouring give every 10 km of ground TRAIN, VALIDATION and TEST groups, and no two
 * neighbouring groups (including diagonals) share a partition. */
export const POINT_LEARNING_GROUP_METRES=2_000;
/** A 100 m border on either side keeps 200 m between partitions. */
export const POINT_LEARNING_BORDER_METRES=100;
export function pointLearningGroup(x:number,y:number){
  const gx=Math.floor(x/POINT_LEARNING_GROUP_METRES),gy=Math.floor(y/POINT_LEARNING_GROUP_METRES);
  return {gx,gy,group:`EPSG:3763:2km:${gx}:${gy}`};
}
export function pointFeedbackPartition(x:number,y:number) {
  const {gx,gy,group}=pointLearningGroup(x,y),size=POINT_LEARNING_GROUP_METRES;
  const border=Math.min(x-gx*size,(gx+1)*size-x,y-gy*size,(gy+1)*size-y)<POINT_LEARNING_BORDER_METRES;
  const colour=((gx+2*gy)%5+5)%5;
  return {group,partition:border?'BUFFER' as const:colour===0?'TEST' as const:colour===1?'VALIDATION' as const:'TRAIN' as const};
}
/** Whether a bounded area lies inside one learning group, clear of its border. */
export function areaFitsPointLearningGroup(bounds:{west:number;south:number;east:number;north:number}){
  const {gx,gy}=pointLearningGroup((bounds.west+bounds.east)/2,(bounds.south+bounds.north)/2),size=POINT_LEARNING_GROUP_METRES,b=POINT_LEARNING_BORDER_METRES;
  return [bounds.west,bounds.south,bounds.east,bounds.north].every(Number.isFinite)&&bounds.west<=bounds.east&&bounds.south<=bounds.north&&
    bounds.west>=gx*size+b&&bounds.east<=(gx+1)*size-b&&bounds.south>=gy*size+b&&bounds.north<=(gy+1)*size-b;
}

/** Uses the existing ordinary-place observation queue for every contributor.
 * Predictions, passive views and incomplete windows cannot create labels. */
export async function capturePointFeedback(c:PoolClient,objectId:string,observationId:string,options:{missedDetections?:boolean}={}) {
  const found=(await c.query<{candidate_id:string;source_sha256:string;kind:'BOULDER';presence:boolean;
    features:number[];feature_schema:'point-measurements-v1'|'point-measurements-v2';baseline_score:number;x:number;y:number}>(`SELECT candidate.id candidate_id,candidate.source_sha256,
      CASE WHEN candidate.payload#>>'{measurementStatus,contract}'='topomare.rockdev.point-measurement-status.v2' THEN 'point-measurements-v2' ELSE 'point-measurements-v1' END feature_schema,
      rockdev.current_physical_kind(candidate.kind) kind,o.presence='PRESENT' presence,rockdev.discovery_point_features(candidate.payload) features,
      candidate.score baseline_score,ST_X(p.location) x,ST_Y(p.location) y
    FROM rockdev.discovery_effective_observations o
    JOIN LATERAL (SELECT * FROM rockdev.discovery_candidates a WHERE a.object_id=o.object_id
      AND a.engine='POINT_CLOUD_V1' AND rockdev.current_physical_kind(a.kind)=rockdev.current_physical_kind(o.observation->>'kind')
      AND EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE j.id=a.job_id AND j.state='COMPLETED' AND rockdev.discovery_scan_evidence_valid(j.payload))
      AND (ST_Covers(a.footprint,ST_GeomFromGeoJSON(o.observation->'location'))
        OR ST_DWithin(a.location::geography,ST_GeomFromGeoJSON(o.observation->'location')::geography,5))
      ORDER BY a.created_at DESC,a.id LIMIT 1) candidate ON true
    CROSS JOIN LATERAL(SELECT ST_Transform(candidate.location,3763) location) p
    WHERE o.id=$2 AND o.object_id=$1 AND o.presence IN ('PRESENT','ABSENT') AND ${stageLearningSql('o')}
      AND rockdev.current_physical_kind(candidate.kind) IN ('BOULDER')
      AND NOT rockdev.discovery_object_is_product_quarantined(o.object_id)`,[objectId,observationId])).rows[0];
  if(!found||!found.features)return options.missedDetections===false
    ?{state:'UNUSABLE',detail:'Imported lead has no co-located point-cloud scanner evidence'}
    :capturePointProposalFeedback(c,objectId,observationId);
  const {group,partition}=pointFeedbackPartition(found.x,found.y);
  const previous=(await c.query<{spatial_group:string}>('SELECT spatial_group FROM rockdev.discovery_point_examples WHERE object_id=$1 ORDER BY created_at,id LIMIT 1',[objectId])).rows[0];
  if(previous&&previous.spatial_group!==group)return {state:'UNUSABLE',detail:'Relocated object crosses a fixed geographic learning group'};
  const example=Example.parse({id:randomUUID(),object_id:objectId,observation_id:observationId,candidate_id:found.candidate_id,feature_schema:found.feature_schema,
    source_sha256:found.source_sha256,kind:found.kind,presence:found.presence,spatial_group:group,partition,
    features:found.features,baseline_score:found.baseline_score});
  await c.query(`INSERT INTO rockdev.discovery_point_examples
    (id,object_id,observation_id,candidate_id,feature_schema,source_sha256,kind,presence,spatial_group,partition,features,baseline_score)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(observation_id,candidate_id) DO NOTHING`,Object.values(example));
  return {state:partition==='TRAIN'?'APPLIED':'HELD_OUT',detail:partition==='BUFFER'?
    'Retained point feedback in the geographic separation buffer':`Partial point-cloud feedback retained for ${partition}`};
}

/** A miss cannot supply ranking features. Retain its independent positive and
 * exact source/scan binding for proposal evaluation, including sparse coverage.
 * A source footprint is not proof that the object was visible in those points. */
async function capturePointProposalFeedback(c:PoolClient,objectId:string,observationId:string){
  const row=(await c.query<{job_id:string;source_sha256:string;scanner_revision:string;kind:string;location:unknown;
    x:number;y:number;source_support:string;provenance:unknown}>(`WITH positive AS (
    SELECT o.*,ST_SetSRID(ST_GeomFromGeoJSON(o.observation->'location'),4326) location
    FROM rockdev.discovery_effective_observations o WHERE o.id=$2 AND o.object_id=$1 AND o.presence='PRESENT' AND ${stageLearningSql('o')}
      AND rockdev.current_physical_kind(o.observation->>'kind')='BOULDER' AND NOT rockdev.discovery_object_is_product_quarantined(o.object_id))
    SELECT j.id job_id,j.payload#>>'{terrain,sourceManifestSha256}' source_sha256,b.revision_id scanner_revision,
      rockdev.current_physical_kind(o.observation->>'kind') kind,ST_AsGeoJSON(o.location)::jsonb location,ST_X(p.point) x,ST_Y(p.point) y,
      CASE WHEN EXISTS(SELECT 1 FROM rockdev.discovery_scan_resolutions r WHERE r.job_id=j.id AND r.kind='SCAN' AND ST_Covers(r.assessed,o.location))
        THEN 'ASSESSED' ELSE 'SOURCE_AVAILABLE_SUPPORT_UNVERIFIED' END source_support,
      jsonb_build_object('source',j.payload#>'{terrain,source}','maskSha256',j.payload#>>'{terrain,scanPolicyMask,sha256}',
        'receiptSha256',receipt.receipt_sha256,'labelOrigin','INDEPENDENT_PLACE_OBSERVATION','predictionMissing',true) provenance
    FROM positive o CROSS JOIN LATERAL(SELECT ST_Transform(o.location,3763) point)p
    JOIN rockdev.discovery_scan_footprints f ON ST_Covers(f.geometry,o.location)
    JOIN rockdev.discovery_jobs j ON j.id=f.job_id AND j.kind='SCAN' AND j.state='COMPLETED'
      AND j.payload#>>'{terrain,source,format}'='LAS_LAZ'
    JOIN rockdev.discovery_scan_revision_bindings b ON b.job_id=j.id
    JOIN LATERAL(SELECT receipt_sha256 FROM rockdev.discovery_receipts r WHERE r.job_id=j.id AND r.completed ORDER BY r.created_at DESC LIMIT 1)receipt ON true
    ORDER BY j.completed_at DESC,j.id LIMIT 1`,[objectId,observationId])).rows[0];
  if(!row)return {state:'WAITING_SOURCE',detail:'Waiting for a retained point-cloud source at this object'};
  const {group,partition}=pointFeedbackPartition(row.x,row.y);
  await c.query(`INSERT INTO rockdev.discovery_point_proposal_examples
    (id,object_id,observation_id,scan_job_id,source_sha256,scanner_revision,kind,location,presence,spatial_group,partition,source_support,provenance)
    VALUES($1,$2,$3,$4,$5,$6,$7,ST_GeomFromGeoJSON($8),true,$9,$10,$11,$12) ON CONFLICT(observation_id,scan_job_id) DO NOTHING`,
    [randomUUID(),objectId,observationId,row.job_id,row.source_sha256,row.scanner_revision,row.kind,JSON.stringify(row.location),group,partition,row.source_support,JSON.stringify(row.provenance)]);
  return {state:'HELD_OUT',detail:'Independent positive retained for proposal evaluation; no candidate features or negative terrain labels inferred'};
}

async function examples(db:DiscoveryDatabase,kind:typeof kinds[number]) {
  // Stable object sampling bounds CPU and snapshot size. Corrections replace a
  // sample's observation; repeated visits never increase that object's weight.
  const rows=await db.query(`SELECT id,object_id,observation_id,candidate_id,feature_schema,source_sha256,rockdev.current_physical_kind(kind) kind,presence,
    spatial_group,partition,features,baseline_score,physical_place_id FROM (
      SELECT DISTINCT ON(coalesce(core.id,coalesce(link.place_id,boulder_link.boulder_id,physical.boulder_id,e.object_id)::text)) e.*,
        coalesce(core.id,coalesce(link.place_id,boulder_link.boulder_id,physical.boulder_id,e.object_id)::text) physical_place_id FROM rockdev.discovery_point_examples e
      JOIN rockdev.discovery_objects physical ON physical.id=e.object_id
      LEFT JOIN rockdev.discovery_reviewed_objects link ON link.object_id=e.object_id
      LEFT JOIN rockdev.discovery_boulder_links boulder_link ON boulder_link.object_id=e.object_id
      JOIN rockdev.discovery_effective_observations o ON o.id=e.observation_id
      CROSS JOIN rockdev.climbing_cache_state state
      LEFT JOIN rockdev.climbing_cache core ON coalesce(link.place_id,boulder_link.boulder_id,physical.boulder_id,e.object_id)::text=ANY(core.aliases)
      WHERE rockdev.current_physical_kind(e.kind)=$1 AND e.feature_schema='point-measurements-v2' AND ${stageLearningSql('o')} AND NOT rockdev.discovery_object_is_product_quarantined(e.object_id)
        AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidates canary WHERE canary.id=e.candidate_id AND rockdev.discovery_in_canary_cell(canary.location))
        AND (NOT state.configured OR rockdev.core_learning_ready() AND
          (o.method NOT IN('PLACE_STAGE','CATALOG_SOURCE') OR o.presence='ABSENT' AND core.record->>'stage'='BUSTED')
          AND (core.id IS NULL OR core.available AND core.record->>'stage'=CASE WHEN e.presence THEN 'DEVELOPMENT_ADVANCED' ELSE 'BUSTED' END))
      ORDER BY coalesce(core.id,coalesce(link.place_id,boulder_link.boulder_id,physical.boulder_id,e.object_id)::text),e.created_at DESC,e.id DESC) current ORDER BY object_id LIMIT 4096`,[kind]);
  const core=await corePointInputs(db,kind,pointFeedbackPartition),byObject=new Map<string,Example>();
  for(const row of [...rows.rows,...core.examples]){const value=Example.parse(row);byObject.set(value.object_id,value);}
  const byPlace=new Map<string,Example>();for(const row of byObject.values())byPlace.set(row.physical_place_id??row.object_id,row);
  return {rows:[...byPlace.values()].sort((a,b)=>a.object_id.localeCompare(b.object_id)).slice(0,4096),unmatched:core.unmatched};
}
function learningSnapshot(rows:Example[],areaBags:WeakAreaBag[],unmatched:Awaited<ReturnType<typeof corePointInputs>>['unmatched']){
  return {objectExamples:rows,areaBags,...(unmatched.length?{unmatchedCorePlaces:unmatched}:{})};
}
function counts(rows:Example[]) {return {positives:rows.filter(e=>e.presence).length,negatives:rows.filter(e=>!e.presence).length,
  areas:new Set(rows.map(e=>e.spatial_group)).size};}
function enough(rows:Example[]) {const n=counts(rows);return n.positives>=50&&n.negatives>=50&&n.areas>=3;}
function score(weights:number[],features:number[]) {
  let n=weights[0]!;for(let i=0;i<10;i++)n+=weights[i+1]!*features[i]!;
  return 1/(1+Math.exp(-Math.max(-30,Math.min(30,n))));
}
function adjusted(weights:number[],e:Example) {return Math.max(0,Math.min(1,e.baseline_score+.4*(score(weights,e.features)-.5)));}
function auc(rows:Example[],predict:(e:Example)=>number) {
  const n=counts(rows);if(!n.positives||!n.negatives)return null;
  const sorted=rows.map(e=>({positive:e.presence,score:predict(e)})).sort((a,b)=>a.score-b.score);
  let lowerNegatives=0,wins=0;
  for(let i=0;i<sorted.length;) {let end=i,pos=0,neg=0;while(end<sorted.length&&sorted[end]!.score===sorted[i]!.score){if(sorted[end]!.positive)pos++;else neg++;end++;}
    wins+=pos*(lowerNegatives+neg/2);lowerNegatives+=neg;i=end;}
  return wins/(n.positives*n.negatives);
}
function train(rows:Example[],areaBags:WeakAreaBag[]=[]) {
  const n=counts(rows),weights=Array<number>(11).fill(0);
  const weakBags=areaTrainingBags(areaBags);
  // Class-balanced object loss plus a bounded positive-area contribution.
  for(let step=0;step<300;step++) {
    const gradient=Array<number>(11).fill(0);
    for(const e of rows) {const error=(score(weights,e.features)-Number(e.presence))/(2*(e.presence?n.positives:n.negatives));
      gradient[0]!+=error;for(let j=0;j<10;j++)gradient[j+1]!+=error*e.features[j]!;}
    const weak=weakAreaGradient(weights,weakBags);
    for(let j=0;j<11;j++)weights[j]!-=.3*(gradient[j]!+weak[j]!+(j?weights[j]!*.005:0));
  }
  return weights;
}
export async function pointLearningStatus(db:DiscoveryDatabase) {
  const control=(await db.query<{paused:boolean}>('SELECT paused FROM rockdev.discovery_learning_control WHERE modality=\'LIDAR\'')).rows[0]!;
  const classes=[],all:Example[]=[];let changed=0,last:string|null=null;
  const retained=Number((await db.query('SELECT count(DISTINCT place_id) n FROM rockdev.discovery_area_learning_current')).rows[0].n);
  const areaEvidence={retainedPlaces:retained,coveredPlaces:0,trainingPlaces:0,emptyPlaces:0};
  for(const kind of kinds) {
    const {rows,unmatched}=await examples(db,kind),areaBags=await pointAreaBags(db,kind,pointFeedbackPartition,rows.map(e=>e.physical_place_id??e.object_id)),subset=rows.filter(e=>e.partition==='TRAIN'),n=counts(subset);all.push(...subset);
    areaEvidence.coveredPlaces+=areaBags.length;areaEvidence.trainingPlaces+=areaTrainingBags(areaBags).length;
    areaEvidence.emptyPlaces+=areaBags.filter(bag=>bag.candidates.length===0).length;
    classes.push({kind,positives:n.positives,negatives:n.negatives,trainingAreas:n.areas,ready:enough(subset)});
    const model=(await db.query<{snapshot_sha256:string;created_at:Date}>('SELECT snapshot_sha256,created_at FROM rockdev.discovery_point_rank_models WHERE rockdev.current_physical_kind(kind)=$1 ORDER BY created_at DESC,sha256 LIMIT 1',[kind])).rows[0];
    if(enough(subset)&&(!model||model.snapshot_sha256!==discoveryDigest(learningSnapshot(rows,areaBags,unmatched))))changed+=rows.length+areaBags.length+unmatched.length;
    if(model&&(!last||model.created_at.toISOString()>last))last=model.created_at.toISOString();
  }
  const active=(await db.query<{model_sha256:string}>('SELECT model_sha256 FROM rockdev.discovery_point_rank_active WHERE NOT invalidated AND rockdev.core_learning_ready() ORDER BY kind')).rows;
  return {modality:'LIDAR' as const,learningMode:'POINT_COMMUNITY' as const,paused:control.paused,positives:all.filter(e=>e.presence).length,negatives:all.filter(e=>!e.presence).length,
    trainingAreas:new Set(all.map(e=>e.spatial_group)).size,changedExamples:changed,ready:classes.some(c=>c.ready),classes,areaEvidence,
    activeModel:active.length?discoveryDigest(active.map(a=>a.model_sha256)):null,lastTrainingAt:last,pendingJobs:0,
    message:control.paused?'Community point-cloud learning is paused.':
      'Established places contribute precise object examples and bounded area evidence automatically. Area evidence does not label individual candidates. Updates must pass separate geographic validation; area precision and recall are not established.'};
}
export async function pointLearningEvidence(db:DiscoveryDatabase) {
  const result=[];
  for(const kind of kinds) {
    const {rows}=await examples(db,kind);
    const partitions=Object.fromEntries((['TRAIN','VALIDATION','TEST'] as const).map(part=>{
      const n=counts(rows.filter(e=>e.partition===part));return [part,{positiveObjects:n.positives,negativeObjects:n.negatives,geographicAreas:n.areas}];}));
    result.push({kind,partitions,ready:enough(rows.filter(e=>e.partition==='TRAIN'))});
  }
  return result;
}
export async function pointLearningPending(db:DiscoveryDatabase) {
  // Training needs 50 TRAIN negatives of a kind, and negatives only come from explicit decisions stored in
  // discovery_point_examples (core places are positives). Answer the usual "nothing can train" from that
  // small table before building the full status, which reads every place, area bag and candidate (~1.5 s).
  const trainable=(await db.query(`SELECT kind FROM rockdev.discovery_point_examples WHERE NOT presence AND partition='TRAIN'
    GROUP BY kind HAVING count(*)>=50 LIMIT 1`)).rowCount;
  if(!trainable)return false;
  const status=await pointLearningStatus(db);
  if(status.paused||!status.ready||!status.changedExamples)return false;
  const row=(await db.query<{minutes:number}>("SELECT (policy->>'trainingCooldownMinutes')::int minutes FROM rockdev.discovery_feedback_policy WHERE singleton")).rows[0]!;
  return !status.lastTrainingAt||Date.now()-Date.parse(status.lastTrainingAt)>=row.minutes*60_000;
}
export async function trainPointCommunity(c:PoolClient) {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0))");
  if(!await pointLearningPending(c))return;
  for(const kind of kinds) {
    const {rows,unmatched}=await examples(c,kind),areaBags=await pointAreaBags(c,kind,pointFeedbackPartition,rows.map(e=>e.physical_place_id??e.object_id)),training=rows.filter(e=>e.partition==='TRAIN');if(!enough(training))continue;
    const snapshot=learningSnapshot(rows,areaBags,unmatched),snapshotSha=discoveryDigest(snapshot);
    if((await c.query('SELECT 1 FROM rockdev.discovery_point_rank_models WHERE rockdev.current_physical_kind(kind)=$1 AND snapshot_sha256=$2',[kind,snapshotSha])).rowCount)continue;
    const weights=train(training,areaBags),metrics:Record<string,{positives:number;negatives:number;areas:number;auc:number|null;baselineAuc:number|null}>={},reasons=[];
    const prior=(await c.query<{model:unknown}>(`SELECT m.model FROM rockdev.discovery_point_rank_active a
      JOIN rockdev.discovery_point_rank_models m ON m.sha256=a.model_sha256 WHERE rockdev.current_physical_kind(a.kind)=$1 AND NOT a.invalidated`,[kind])).rows[0];
    const priorModel=Model.safeParse(prior?.model);const old=priorModel.success?priorModel.data:null;
    for(const partition of ['VALIDATION','TEST']) {
      const held=rows.filter(e=>e.partition===partition),n=counts(held);
      const current=auc(held,e=>adjusted(weights,e)),baseline=auc(held,e=>old?adjusted(old.weights,e):e.baseline_score);
      metrics[partition]={...n,auc:current,baselineAuc:baseline};
      if(n.positives<10||n.negatives<10||n.areas<2)reasons.push(`${partition}_FEEDBACK_INSUFFICIENT`);
      if(current===null||baseline===null||current<.75||current<baseline+.01)reasons.push(`${partition}_RANKING_NOT_IMPROVED`);
    }
    const model=Model.parse({contract:'topomare.rockdev.point-community-ranker.v1',featureSchema:'point-measurements-v2',weights,
      evaluationScope:'EXPLICIT_COMMUNITY_DECISIONS_ONLY',accuracy:'AREA_PRECISION_RECALL_NOT_ESTABLISHED',accepted:reasons.length===0,metrics,reasonCodes:reasons});
    const sha=discoveryDigest({kind,snapshotSha,model});
    await c.query('INSERT INTO rockdev.discovery_point_rank_models(sha256,kind,snapshot_sha256,snapshot,model) VALUES($1,$2,$3,$4,$5)',[sha,kind,snapshotSha,JSON.stringify(snapshot),JSON.stringify(model)]);
    await c.query(`INSERT INTO rockdev.discovery_point_rank_dependencies(model_sha256,object_id,observation_id)
      SELECT $1,x.object_id,x.observation_id FROM jsonb_to_recordset($2) x(object_id uuid,observation_id uuid)`,[sha,JSON.stringify(rows.filter(row=>row.observation_id))]);
    await c.query(`INSERT INTO rockdev.discovery_point_core_dependencies(model_sha256,place_id,evidence_sha256,candidate_id,scan_job_id)
      SELECT $1,x.place_id,x.evidence_sha256,x.candidate_id,x.scan_job_id FROM jsonb_to_recordset($2)
        x(place_id text,evidence_sha256 text,candidate_id uuid,scan_job_id uuid)`,[sha,JSON.stringify(rows.flatMap(row=>row.coreEvidence?[{
          place_id:row.coreEvidence.placeId,evidence_sha256:row.coreEvidence.evidenceSha256,candidate_id:row.candidate_id,scan_job_id:row.coreEvidence.scanJobId}]:[]))]);
    await c.query(`INSERT INTO rockdev.discovery_point_area_dependencies(model_sha256,place_id,evidence_key,evidence_sha256,scan_job_ids)
      SELECT $1,x."placeId",x."evidenceKey",x."evidenceSha256",x."scanJobIds" FROM jsonb_to_recordset($2)
        x("placeId" text,"evidenceKey" text,"evidenceSha256" text,"scanJobIds" uuid[])`,[sha,JSON.stringify(areaBags)]);
    if(model.accepted)await c.query(`INSERT INTO rockdev.discovery_point_rank_active(kind,model_sha256) VALUES($1,$2)
      ON CONFLICT(kind) DO UPDATE SET model_sha256=excluded.model_sha256,invalidated=false,activated_at=clock_timestamp()`,[kind,sha]);
  }
}
