import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {learningEligibility} from '@topomare/rockexplorer/climbing/learning';
import type {DatabasePool} from '../database.js';
import {discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';
import {commandScanningSelection} from './scanning-selection-service.js';
import {corePointInputs} from './discovery-core-learning.js';
import {pointFeedbackPartition,pointLearningEvidence} from './discovery-point-learning.js';

/** LiDAR pipeline health (2026-11-08): every stage says whether it is moving, canary cells
 * say whether the current scanner finds the boulders that are known to be there, and the
 * learning inputs say why each established place is or is not an example. Nothing here
 * starts work by itself; the one action queues the canary cells like any manual selection. */

export const CANARY_CELL_METRES=512;
/** A candidate matches a known boulder within this distance plus the boulder's own stated uncertainty. */
export const CANARY_MATCH_METRES=5;
/** A cell needs this many precisely placed boulders to be recommended as a canary. */
export const CANARY_MINIMUM_BOULDERS=15;
/** Cells below this are listed but not recommended; fewer known boulders make recall too noisy to compare. */
export const CANARY_LISTED_BOULDERS=5;
/** Recall may drop this much against the previous scanner revision before the cell fails. */
export const CANARY_RECALL_TOLERANCE=0.1;
/** A cell with no climbing boulders fails when a revision proposes more boulders than this there. */
export const CANARY_NEGATIVE_CEILING=40;
/** A cell with known boulders fails when the scanner finds fewer than this share of them (user decision 2026-11-09). */
export const CANARY_MINIMUM_RECALL=0.5;
const DAY=24*3600_000;

export type KnownBoulder={placeId:string;name?:string;x:number;y:number;uncertaintyMetres:number};
export type CandidatePoint={x:number;y:number};

/** How many known boulders have a candidate within reach: each candidate counts for at most one boulder,
 * the nearest pairs first, so two boulders cannot share one detection. */
export function canaryRecall(known:readonly KnownBoulder[],candidates:readonly CandidatePoint[],baseMetres=CANARY_MATCH_METRES){
  const pairs:{k:number;c:number;d:number}[]=[];
  known.forEach((boulder,k)=>candidates.forEach((candidate,c)=>{
    const d=Math.hypot(boulder.x-candidate.x,boulder.y-candidate.y);
    if(d<=baseMetres+Math.max(0,boulder.uncertaintyMetres))pairs.push({k,c,d});
  }));
  pairs.sort((a,b)=>a.d-b.d||a.k-b.k||a.c-b.c);
  const usedK=new Set<number>(),usedC=new Set<number>();
  for(const pair of pairs)if(!usedK.has(pair.k)&&!usedC.has(pair.c)){usedK.add(pair.k);usedC.add(pair.c);}
  return {known:known.length,matched:usedK.size,recall:known.length?usedK.size/known.length:null,
    missedPlaceIds:known.filter((_,k)=>!usedK.has(k)).map(b=>b.placeId).sort()};
}

/** Whether the scan found a known boulder, looked there and missed it, or never assessed the ground there. */
export type CanaryBoulderStatus='FOUND'|'MISSED'|'NOT_ASSESSED';
export type CanaryRun={scannerRevision:string;jobId:string;finishedAt:string;candidates:number;matched:number;known:number;recall:number|null;
  /** Share of the cell the scan could assess, and how many known boulders lie inside it; null for scans without recorded coverage. */
  assessedShare:number|null;assessedKnown:number|null;
  boulders?:{placeId:string;name:string|null;status:CanaryBoulderStatus}[]};
export type CanaryVerdict='PASS'|'FAIL'|'NOT_RUN';
/** The current revision's verdict for one cell, against the revision scanned before it. */
export function canaryVerdict(kind:'KNOWN_BOULDERS'|'NEGATIVE',current:CanaryRun|undefined,previous:CanaryRun|undefined):{verdict:CanaryVerdict;reason:string|null}{
  if(!current)return {verdict:'NOT_RUN',reason:'NOT_SCANNED_BY_CURRENT_REVISION'};
  if(kind==='NEGATIVE')return current.candidates>CANARY_NEGATIVE_CEILING?{verdict:'FAIL',reason:'TOO_MANY_CANDIDATES_WITHOUT_BOULDERS'}:{verdict:'PASS',reason:null};
  // A scan that never assessed the ground under most known boulders cannot say whether it would find them.
  if(current.known>0&&current.assessedKnown!=null&&current.assessedKnown<current.known*CANARY_MINIMUM_RECALL)return {verdict:'FAIL',reason:'NOT_ASSESSED'};
  if(current.known>0&&current.matched===0)return {verdict:'FAIL',reason:'NO_KNOWN_BOULDER_FOUND'};
  if(current.recall!=null&&current.recall<CANARY_MINIMUM_RECALL)return {verdict:'FAIL',reason:'LOW_RECALL'};
  if(previous?.recall!=null&&current.recall!=null&&current.recall<previous.recall-CANARY_RECALL_TOLERANCE)return {verdict:'FAIL',reason:'RECALL_DROPPED'};
  return {verdict:'PASS',reason:null};
}

export type PipelineFacts={queuePaused:boolean;queueChangedAt:string|null;pendingCells:number;readyBatches:number;
  scannerRevision:string|null;lastScanAt:string|null;runningScans:number;queuedScans:number;recentScanCandidates:number[]};
export type PipelineAlert={code:'QUEUE_PAUSED'|'NO_RECENT_SCAN'|'SCANS_FIND_NOTHING'|'NO_SCANNER_REVISION'|'CANARY_FAILED';severity:'error'|'warning';since:string|null};
/** What a person must look at. Waiting work only alarms once it has waited a day. */
export function pipelineAlerts(facts:PipelineFacts,now:Date,canaryFailures=0):PipelineAlert[]{
  const alerts:PipelineAlert[]=[];const old=(at:string|null)=>!at||now.getTime()-Date.parse(at)>DAY;
  if(!facts.scannerRevision)alerts.push({code:'NO_SCANNER_REVISION',severity:'error',since:null});
  if(facts.queuePaused&&facts.pendingCells>0&&old(facts.queueChangedAt))alerts.push({code:'QUEUE_PAUSED',severity:'error',since:facts.queueChangedAt});
  if(!facts.queuePaused&&facts.pendingCells>0&&facts.runningScans===0&&old(facts.lastScanAt))
    alerts.push({code:'NO_RECENT_SCAN',severity:'warning',since:facts.lastScanAt});
  if(facts.recentScanCandidates.length>=3&&facts.recentScanCandidates.every(n=>n===0))
    alerts.push({code:'SCANS_FIND_NOTHING',severity:'error',since:facts.lastScanAt});
  if(canaryFailures>0)alerts.push({code:'CANARY_FAILED',severity:'error',since:null});
  return alerts;
}

type PartitionCounts=Record<string,{positiveObjects:number;negativeObjects:number;geographicAreas:number}>;
/** What stops the ranker from training or from being accepted: the same thresholds as point learning
 * (train: 50 positives, 50 negatives, 3 areas; each held-out partition: 10, 10 and 2). */
export function learningBlockers(partitions:PartitionCounts){
  const need={TRAIN:[50,50,3],VALIDATION:[10,10,2],TEST:[10,10,2]} as const,blockers:{partition:string;measure:'POSITIVES'|'NEGATIVES'|'AREAS';have:number;need:number}[]=[];
  for(const [partition,[positives,negatives,areas]] of Object.entries(need)){
    const have=partitions[partition]??{positiveObjects:0,negativeObjects:0,geographicAreas:0};
    if(have.positiveObjects<positives)blockers.push({partition,measure:'POSITIVES',have:have.positiveObjects,need:positives});
    if(have.negativeObjects<negatives)blockers.push({partition,measure:'NEGATIVES',have:have.negativeObjects,need:negatives});
    if(have.geographicAreas<areas)blockers.push({partition,measure:'AREAS',have:have.geographicAreas,need:areas});
  }
  return blockers;
}
const withoutBoulders=({boulders:_,...run}:CanaryRun):CanaryRun=>run;
const cellOf=(x:number,y:number)=>({cellX:Math.floor(x/CANARY_CELL_METRES),cellY:Math.floor(y/CANARY_CELL_METRES)});
const iso=(value:Date|string|null)=>value===null?null:new Date(value).toISOString();

async function pipelineFacts(db:DiscoveryDatabase):Promise<PipelineFacts>{
  const row=(await db.query(`SELECT c.paused,c.updated_at,
      (SELECT count(*)::int FROM rockdev.scanning_manual_cells cell JOIN rockdev.scanning_selection_batches link ON link.batch_id=cell.request_id AND link.active
        WHERE cell.state='PENDING') pending_cells,
      (SELECT count(*)::int FROM rockdev.scanning_manual_batches b WHERE rockdev.scanning_manual_ready(b.id)) ready_batches,
      rockdev.discovery_current_scanner_revision() scanner,
      (SELECT max(finished_at) FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' AND payload#>>'{terrain,source,format}'='LAS_LAZ') last_scan,
      (SELECT count(*)::int FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='RUNNING') running,
      (SELECT count(*)::int FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='QUEUED') queued
    FROM rockdev.scanning_selection_control c WHERE c.singleton`)).rows[0];
  const recent=(await db.query<{n:number}>(`SELECT (SELECT count(*)::int FROM rockdev.discovery_candidates c WHERE c.job_id=j.id AND c.engine='POINT_CLOUD_V1') n
    FROM rockdev.discovery_jobs j WHERE j.kind='SCAN' AND j.state='COMPLETED' AND j.payload#>>'{terrain,source,format}'='LAS_LAZ'
    ORDER BY j.finished_at DESC LIMIT 5`)).rows.map(r=>Number(r.n));
  return {queuePaused:Boolean(row?.paused),queueChangedAt:iso(row?.updated_at??null),pendingCells:Number(row?.pending_cells??0),
    readyBatches:Number(row?.ready_batches??0),scannerRevision:row?.scanner??null,lastScanAt:iso(row?.last_scan??null),
    runningScans:Number(row?.running??0),queuedScans:Number(row?.queued??0),recentScanCandidates:recent};
}

/** Precisely placed, established climbing boulders: the same rule object learning uses. */
async function knownBoulders(db:DiscoveryDatabase){
  const rows=(await db.query<{id:string;record:unknown;name:string|null;x:number;y:number}>(`SELECT id,record,record->>'name' name,
      ST_X(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(record#>'{spatial,point}'),4326),3763)) x,
      ST_Y(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(record#>'{spatial,point}'),4326),3763)) y
    FROM rockdev.climbing_cache WHERE available AND record->>'kind' IN('BOULDER','LOW_CLIFF')
      AND record->>'stage'='DEVELOPMENT_ADVANCED' AND jsonb_typeof(record#>'{spatial,point}')='object'`)).rows;
  const reasons=new Map<string,number>();const known:KnownBoulder[]=[];
  for(const row of rows){
    const result=learningEligibility(row.record as Parameters<typeof learningEligibility>[0]);
    if(!result.eligible){reasons.set(result.reason,(reasons.get(result.reason)??0)+1);continue;}
    known.push({placeId:row.id,...(row.name?{name:row.name}:{}),x:Number(row.x),y:Number(row.y),uncertaintyMetres:Number(result.evidence.horizontalUncertaintyMetres??0)});
  }
  return {known,ineligible:Object.fromEntries([...reasons].sort())};
}

async function cellRuns(db:DiscoveryDatabase,cellX:number,cellY:number,known:readonly KnownBoulder[]):Promise<CanaryRun[]>{
  const bounds=[cellX*CANARY_CELL_METRES,cellY*CANARY_CELL_METRES,(cellX+1)*CANARY_CELL_METRES,(cellY+1)*CANARY_CELL_METRES];
  const jobs=(await db.query<{id:string;finished_at:Date;scanner:string|null}>(`SELECT DISTINCT ON(coalesce(payload#>>'{configuration,scannerRevision}',''))
      id,finished_at,payload#>>'{configuration,scannerRevision}' scanner FROM rockdev.discovery_jobs
    WHERE kind='SCAN' AND state='COMPLETED' AND payload#>>'{terrain,source,format}'='LAS_LAZ' AND payload#>'{terrain,cell,bounds}'=$1::jsonb
    ORDER BY coalesce(payload#>>'{configuration,scannerRevision}',''),finished_at DESC,id DESC`,[JSON.stringify(bounds)])).rows;
  const runs:CanaryRun[]=[];
  for(const job of jobs){
    const candidates=(await db.query<{x:number;y:number}>(`SELECT ST_X(ST_Transform(location,3763)) x,ST_Y(ST_Transform(location,3763)) y
      FROM rockdev.discovery_candidates WHERE job_id=$1 AND engine='POINT_CLOUD_V1' AND kind='BOULDER' AND NOT excluded`,[job.id])).rows
      .map(r=>({x:Number(r.x),y:Number(r.y)}));
    const recall=canaryRecall(known,candidates),missed=new Set(recall.missedPlaceIds);
    const coverage=(await db.query<{share:number|null;inside:boolean[]|null}>(`WITH resolution AS (SELECT s.assessed FROM rockdev.discovery_scan_resolutions s
        WHERE s.job_id=$1 AND s.kind='SCAN' AND rockdev.discovery_resolution_valid(s) LIMIT 1)
      SELECT (SELECT ST_Area(ST_Transform(assessed,3763))/$2 FROM resolution) share,
        (SELECT array_agg(coalesce(ST_Covers(r.assessed,ST_Transform(ST_SetSRID(ST_MakePoint(p.x,p.y),3763),4326)),false) ORDER BY p.i)
          FROM resolution r CROSS JOIN unnest($3::float8[],$4::float8[]) WITH ORDINALITY p(x,y,i)) inside`,
      [job.id,CANARY_CELL_METRES**2,known.map(k=>k.x),known.map(k=>k.y)])).rows[0];
    const share=coverage?.share==null?null:Math.min(1,Number(coverage.share)),inside=share==null?null:(coverage?.inside??known.map(()=>false));
    runs.push({scannerRevision:job.scanner??'unknown',jobId:job.id,finishedAt:job.finished_at.toISOString(),candidates:candidates.length,
      matched:recall.matched,known:recall.known,recall:recall.recall,assessedShare:share,assessedKnown:inside?inside.filter(Boolean).length:null,
      boulders:known.map((k,i)=>({placeId:k.placeId,name:k.name??null,
        status:!missed.has(k.placeId)?'FOUND' as const:inside&&!inside[i]?'NOT_ASSESSED' as const:'MISSED' as const}))});
  }
  return runs.sort((a,b)=>b.finishedAt.localeCompare(a.finishedAt));
}

export async function lidarPipelineHealth(db:DiscoveryDatabase,now=new Date()){
  const facts=await pipelineFacts(db);
  const {known,ineligible}=await knownBoulders(db);
  const byCell=new Map<string,KnownBoulder[]>();
  for(const boulder of known){const {cellX,cellY}=cellOf(boulder.x,boulder.y),key=cellX+':'+cellY;byCell.set(key,[...(byCell.get(key)??[]),boulder]);}
  const chosen=(await db.query<{cell_x:number;cell_y:number;kind:'KNOWN_BOULDERS'|'NEGATIVE';note:string;chosen_at:Date}>(
    'SELECT cell_x,cell_y,kind,note,chosen_at FROM rockdev.discovery_canary_cells ORDER BY cell_x,cell_y')).rows;
  const canaries=[];
  for(const cell of chosen){
    const cellKnown=byCell.get(cell.cell_x+':'+cell.cell_y)??[];
    const runs=await cellRuns(db,cell.cell_x,cell.cell_y,cellKnown);
    const current=runs.find(r=>r.scannerRevision===facts.scannerRevision),previous=runs.find(r=>r.scannerRevision!==facts.scannerRevision);
    canaries.push({cellX:cell.cell_x,cellY:cell.cell_y,kind:cell.kind,note:cell.note,chosenAt:cell.chosen_at.toISOString(),
      knownBoulders:cellKnown.length,group:pointFeedbackPartition((cell.cell_x+.5)*CANARY_CELL_METRES,(cell.cell_y+.5)*CANARY_CELL_METRES).group,
      current:current??null,previous:previous?withoutBoulders(previous):null,...canaryVerdict(cell.kind,current,previous),runs:runs.slice(0,6).map(withoutBoulders)});
  }
  const taken=new Set(chosen.map(c=>c.cell_x+':'+c.cell_y));
  const proposals=[...byCell].filter(([key,list])=>!taken.has(key)&&list.length>=CANARY_LISTED_BOULDERS)
    .map(([key,list])=>{const [cellX,cellY]=key.split(':').map(Number) as [number,number];
      return {cellX,cellY,knownBoulders:list.length,recommended:list.length>=CANARY_MINIMUM_BOULDERS,
        group:pointFeedbackPartition((cellX+.5)*CANARY_CELL_METRES,(cellY+.5)*CANARY_CELL_METRES).group};})
    .sort((a,b)=>b.knownBoulders-a.knownBoulders||a.cellX-b.cellX||a.cellY-b.cellY).slice(0,40);
  const core=await corePointInputs(db,'BOULDER',pointFeedbackPartition);
  const unmatched=Object.fromEntries(['MISSING_DETECTION','WAITING_SOURCE','AMBIGUOUS_MATCH'].map(s=>[s,core.unmatched.filter(u=>u.status===s).length]));
  const byPartition:Record<string,number>={};
  for(const item of [...core.examples,...core.unmatched])byPartition[item.partition]=(byPartition[item.partition]??0)+1;
  const canaryHeldOut=canaries.reduce((n,c)=>n+(c.kind==='KNOWN_BOULDERS'?c.knownBoulders:0),0);
  const readiness=(await pointLearningEvidence(db)).map(r=>({...r,blockers:learningBlockers(r.partitions)}));
  const area=(await db.query<{reason:string;n:number}>(`SELECT coalesce(support->>'reason',CASE WHEN active THEN 'ELIGIBLE' ELSE 'INACTIVE' END) reason,count(*)::int n
    FROM rockdev.discovery_area_learning_evidence WHERE owner='ROCKEXPLORER' GROUP BY 1 ORDER BY 1`)).rows;
  const failures=canaries.filter(c=>c.verdict==='FAIL').length;
  return {schemaVersion:1 as const,observedAt:now.toISOString(),
    pipeline:{...facts,alerts:pipelineAlerts(facts,now,failures)},
    canaries:{matchMetres:CANARY_MATCH_METRES,minimumBoulders:CANARY_MINIMUM_BOULDERS,recallTolerance:CANARY_RECALL_TOLERANCE,
      negativeCeiling:CANARY_NEGATIVE_CEILING,cells:canaries,proposals},
    learning:{objects:{eligiblePlaces:known.length,canaryHeldOut,learningPlaces:core.examples.length+core.unmatched.length,
        byPartition,matchedToCandidate:core.examples.length,unmatched,ineligible},readiness,
      areas:Object.fromEntries(area.map(r=>[r.reason,Number(r.n)]))}};
}

const CellSchema=z.object({x:z.number().int().min(-4000).max(4000),y:z.number().int().min(-4000).max(4000),
  kind:z.enum(['KNOWN_BOULDERS','NEGATIVE']),note:z.string().trim().max(500).default('')}).strict();
export const CanaryCellsRequestSchema=z.object({cells:z.array(CellSchema).max(40)}).strict()
  .refine(v=>new Set(v.cells.map(c=>c.x+':'+c.y)).size===v.cells.length,'Choose each cell once');

/** Replace the canary set. The whole set changes at once so the gate never compares half a selection. */
export async function setCanaryCells(pool:DatabasePool,actor:string,raw:unknown){
  const request=CanaryCellsRequestSchema.parse(raw);
  return discoveryTransaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:lidar-canaries',0))");
    await db.query('DELETE FROM rockdev.discovery_canary_cells');
    for(const cell of request.cells)await db.query('INSERT INTO rockdev.discovery_canary_cells(cell_x,cell_y,kind,note,chosen_by) VALUES($1,$2,$3,$4,$5)',
      [cell.x,cell.y,cell.kind,cell.note,actor]);
    return {cells:request.cells.length};
  });
}

/** Queue every canary cell through the ordinary selection commands: cells scanned before as a maintenance
 * (rescan) selection, never-scanned cells as a fresh one, since a maintenance selection only accepts known cells. */
export async function scanCanaryCells(pool:DatabasePool,actor:string){
  const rows=(await pool.query<{x:number;y:number;known:boolean}>(`SELECT c.cell_x x,c.cell_y y,EXISTS(SELECT 1 FROM rockdev.scanning_selected_cell_lineage l
      WHERE l.cell_x=c.cell_x AND l.cell_y=c.cell_y) known FROM rockdev.discovery_canary_cells c ORDER BY c.cell_x,c.cell_y`)).rows;
  if(!rows.length)discoveryFail('lidar_canaries_empty','Choose canary cells before scanning them');
  type Mutation={selection:{revision:number}};
  const day=new Date().toISOString().slice(0,10),queued:{selectionId:string;kind:'FRESH'|'MAINTENANCE';cells:number}[]=[];
  for(const kind of ['MAINTENANCE','FRESH'] as const){
    const cells=rows.filter(r=>r.known===(kind==='MAINTENANCE')).map(r=>({x:Number(r.x),y:Number(r.y)}));if(!cells.length)continue;
    const selectionId=randomUUID();
    let result=await commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId,
      name:`LiDAR canary cells · ${day}${kind==='FRESH'?' · first scan':''}`,kind}) as Mutation;
    result=await commandScanningSelection(pool,actor,{action:'REPLACE_CELLS',requestId:randomUUID(),selectionId,expectedRevision:result.selection.revision,cells}) as Mutation;
    await commandScanningSelection(pool,actor,{action:'QUEUE',requestId:randomUUID(),selectionId,expectedRevision:result.selection.revision});
    queued.push({selectionId,kind,cells:cells.length});
  }
  return {selections:queued,cells:rows.length};
}
