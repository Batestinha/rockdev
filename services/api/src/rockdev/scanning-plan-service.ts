import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {
  ScanningPlanStatusSchema,ScanningCellPreviewSchema,ScanningPlanSchema,ScanningPlanPreviewRequestSchema,ScanningPlanApplyRequestSchema,ScanPolicyMaskSchema,
  scanningLeaves,DiscoveryModelArtifactSchema,ScannerDetectorSelectionV1Schema, type ScanningPlan,type ScanPolicyMask,type ScanningStage,
} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';
import {discoveryScanConfiguration,discoveryPointPolicy} from './discovery-scan-policy.js';
import {reconcileScanningProgress} from './scanning-progress-service.js';
import {activeDetectorSelection} from './scanner-detector-service.js';

const InputSchema=z.object({
  detectors:ScannerDetectorSelectionV1Schema.optional(),
  engine:z.enum(['LEGACY','POINT_CLOUD_V1']).optional(),waterSnapshotId:z.string().nullable().optional(),
  geologySnapshotIds:z.array(z.string()).max(32),settlementSnapshotId:z.string().nullable(),mainlandBoundaryId:z.string().uuid(),
  geologyRankingSnapshotIds:z.array(z.string()).max(32).optional(),
  boundarySnapshotIds:z.array(z.string().uuid()).max(10000).optional(),
  sourceManifestSha256s:z.array(z.string()).max(100000),acquisitionPlanId:z.string().uuid().nullable(),
  models:z.object({LIDAR:z.object({lidar:DiscoveryModelArtifactSchema.optional()}).strict(),VISUAL:z.object({visual:DiscoveryModelArtifactSchema.optional()}).strict()}).strict(),
  configuration:z.record(z.union([z.string(),z.number(),z.boolean()])),
  modelRevisions:z.object({LIDAR:z.string(),VISUAL:z.string()}).strict().optional(),
  requiredModalities:z.array(z.enum(['LIDAR','VISUAL'])),frozenAt:z.string(),
}).strict();
export type ScanningInputs=z.infer<typeof InputSchema>;
export function readScanningInputs(raw:unknown):ScanningInputs {
  const inputs=InputSchema.parse(raw);
  const configuration={...inputs.configuration};
  if(inputs.engine==='POINT_CLOUD_V1'&&!inputs.waterSnapshotId)discoveryFail('water_snapshot_required','Import and verify inland-water coverage before preparing this scan');
  for(const key of ["visualWindowPixels","visualWindowOverlapPixels","visualScoreThreshold","bootstrapPolicy","objectExtentPolicy"])delete configuration[key];
  return {...inputs,configuration,requiredModalities:["LIDAR"]};
}
export async function scanningLock(db:DiscoveryDatabase){
  await db.query('SELECT singleton FROM rockdev.scanning_control FOR UPDATE');
}
async function continueLegacyManualRequests(db:DiscoveryDatabase,inputs:ScanningInputs,pause:boolean){
  const rows=(await db.query<{id:string;actor_user_id:string;request_sha256:string;created_at:Date;cell_x:number;cell_y:number}>(`
    SELECT c.id,c.actor_user_id,c.request_sha256,c.created_at,m.cell_x,m.cell_y
    FROM rockdev.discovery_manual_scan_cells m JOIN rockdev.discovery_manual_scan_commands c ON c.id=m.request_id
    WHERE m.state IN ('WAITING_DATA','QUEUED','RUNNING','WAITING_PUBLICATION','PUBLISHING','NEEDS_ATTENTION')
    ORDER BY c.created_at,c.id,m.cell_x,m.cell_y`)).rows;
  const requests=new Set<string>();
  for(const row of rows){
    if(!requests.has(row.id)){
      await db.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,pause_after_completion,inputs,created_at,legacy_request_id)
        VALUES($1,$2,$3,$4,$5,$6,$1)`,[row.id,row.actor_user_id,row.request_sha256,pause,JSON.stringify(inputs),row.created_at]);
      await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[row.id]);requests.add(row.id);
    }
    const mask=await policyMaskForCell(db,[row.cell_x*512,row.cell_y*512,(row.cell_x+1)*512,(row.cell_y+1)*512],'EPSG:3763',256,inputs);
    await db.query('INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask) VALUES($1,$2,$3,$4)',[row.id,row.cell_x,row.cell_y,JSON.stringify(mask)]);
    await db.query('INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y) VALUES($1,$2) ON CONFLICT DO NOTHING',[row.cell_x,row.cell_y]);
  }
}
export async function scanningInputs(db:DiscoveryDatabase):Promise<ScanningInputs|null>{
  const row=(await db.query<{inputs:unknown}>(`SELECT b.inputs FROM rockdev.scanning_manual_batches b
    WHERE rockdev.scanning_manual_ready(b.id) ORDER BY b.created_at,b.id LIMIT 1`)).rows[0];
  return row?readScanningInputs(row.inputs):null;
}
export async function captureScanningInputs(db:DiscoveryDatabase,modalities:ScanningInputs['requiredModalities']):Promise<ScanningInputs>{
  if(modalities.length!==1||modalities[0]!=="LIDAR")discoveryFail('scanner_retired','Only LiDAR scanning is available');
  const row=(await db.query<{inputs:unknown}>(`SELECT jsonb_build_object(
    'engine',(SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton),
    'waterSnapshotId',(SELECT w.snapshot_id FROM rockdev.discovery_water_snapshots w JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
      WHERE s.active AND s.coverage->>'state'='READY' AND 'MAINLAND'=ANY(w.territories) AND w.source_sha256=s.source_sha256 LIMIT 1),
    'geologySnapshotIds',coalesce((SELECT jsonb_agg(snapshot_id ORDER BY snapshot_id) FROM rockdev.geology_snapshots WHERE active AND metadata->>'exclusionAllowed' IS DISTINCT FROM 'false'),'[]'),
    'geologyRankingSnapshotIds',coalesce((SELECT jsonb_agg(snapshot_id ORDER BY snapshot_id) FROM rockdev.geology_snapshots WHERE active AND metadata->>'rankingAllowed' IS DISTINCT FROM 'false'),'[]'),
    'boundarySnapshotIds',coalesce((SELECT jsonb_agg(id ORDER BY id) FROM rockdev.discovery_boundary_snapshots),'[]'),
    'settlementSnapshotId',(SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active LIMIT 1),
    'mainlandBoundaryId',(SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1),
    'sourceManifestSha256s',coalesce((SELECT jsonb_agg(manifest_sha256 ORDER BY manifest_sha256) FROM rockdev.discovery_sources WHERE territory='MAINLAND' AND modality='LIDAR'
      AND ((SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton)<>'POINT_CLOUD_V1' OR manifest->>'format'='LAS_LAZ')),'[]'),
    'acquisitionPlanId',(SELECT id FROM rockdev.national_acquisition_plans ORDER BY created_at DESC,id LIMIT 1),
    'models',jsonb_build_object('LIDAR',coalesce((SELECT jsonb_build_object('lidar',m.artifact) FROM (SELECT * FROM rockdev.discovery_model_activations WHERE modality='LIDAR' ORDER BY created_at DESC,id DESC LIMIT 1) a
      JOIN rockdev.discovery_models m ON m.model_sha256=a.model_sha256),'{}'),
      'VISUAL','{}'::jsonb),
    'modelRevisions',jsonb_build_object('LIDAR',coalesce((SELECT id::text FROM rockdev.discovery_model_activations WHERE modality='LIDAR' ORDER BY created_at DESC,id DESC LIMIT 1),'bootstrap'),'VISUAL','retired'),
    'frozenAt',clock_timestamp()) inputs`)).rows[0]!;
  const inputs=InputSchema.parse({...row.inputs as object,configuration:discoveryScanConfiguration,requiredModalities:modalities});
  if(inputs.engine==='POINT_CLOUD_V1'){
    if(!inputs.waterSnapshotId)discoveryFail('water_snapshot_required','Import and verify inland-water coverage before queueing scans');
    const revision=(await db.query<{generation:string;scanner:string}>("SELECT nextval('rockdev.discovery_result_generation') generation,rockdev.discovery_current_scanner_revision() scanner")).rows[0]!;
    if(!revision.scanner)discoveryFail('scanner_revision_required','Activate a retained scanner revision before preparing scans');
    const generation=Number(revision.generation);
    const detectors=await activeDetectorSelection(db);
    return {...inputs,...(detectors?{detectors}:{}),models:{LIDAR:{},VISUAL:{}},modelRevisions:{LIDAR:'point-cloud-v1',VISUAL:'retired'},configuration:{...inputs.configuration,policyVersion:'point-cloud-v1',pointPolicy:detectors?.policy??discoveryPointPolicy,engine:'POINT_CLOUD_V1',coverageVersion:'native-point-coverage-v1',resultGeneration:generation,scannerRevision:revision.scanner}};
  }
  return inputs;
}
export type ScanPolicyInputs={geologySnapshotIds:string[];settlementSnapshotId:string|null;mainlandBoundaryId:string|null;engine?:'LEGACY'|'POINT_CLOUD_V1'|undefined;waterSnapshotId?:string|null|undefined};
export async function captureScanPolicyInputs(db:DiscoveryDatabase):Promise<ScanPolicyInputs>{
  const row=(await db.query<{inputs:unknown}>(`SELECT jsonb_build_object(
    'engine',(SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton),
    'waterSnapshotId',(SELECT w.snapshot_id FROM rockdev.discovery_water_snapshots w JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
      WHERE s.active AND s.coverage->>'state'='READY' AND 'MAINLAND'=ANY(w.territories) AND w.source_sha256=s.source_sha256 LIMIT 1),
    'geologySnapshotIds',coalesce((SELECT jsonb_agg(snapshot_id ORDER BY snapshot_id) FROM rockdev.geology_snapshots WHERE active AND metadata->>'exclusionAllowed' IS DISTINCT FROM 'false'),'[]'),
    'settlementSnapshotId',(SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active LIMIT 1),
    'mainlandBoundaryId',(SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1)) inputs`)).rows[0]!;
  return z.object({geologySnapshotIds:z.array(z.string()).max(32),settlementSnapshotId:z.string().nullable(),mainlandBoundaryId:z.string().uuid().nullable(),engine:z.enum(['LEGACY','POINT_CLOUD_V1']),waterSnapshotId:z.string().nullable()}).strict().parse(row.inputs);
}
export async function policyMaskForCell(db:DiscoveryDatabase,bounds:readonly number[],crs:string,halo:number,inputs:ScanPolicyInputs):Promise<ScanPolicyMask>{
  const mandatory=inputs.engine==='POINT_CLOUD_V1';
  if(mandatory&&!inputs.waterSnapshotId)discoveryFail('water_snapshot_required','Import and verify inland-water coverage before processing');
  const value=(await db.query<{mask:unknown}>(`SELECT rockdev.discovery_policy_mask($1,$2,$3,$4,$5,$6${mandatory?',$7':''}) mask`,
    [JSON.stringify(bounds),Number(crs.slice(5)),halo,inputs.geologySnapshotIds,inputs.settlementSnapshotId,inputs.mainlandBoundaryId,...(mandatory?[inputs.waterSnapshotId]:[])])).rows[0]!.mask;
  if(JSON.stringify(value).length>2_000_000)discoveryFail('mask_size','Exclusion mask exceeds the bounded preparation size; simplify the source in a new release');
  return ScanPolicyMaskSchema.parse({...value as object,sha256:discoveryDigest(value)});
}
function unassignedPolicyMask(inputs:ScanningInputs):ScanPolicyMask{
  const value={version:'partial-exclusion-v1' as const,geologySnapshotIds:inputs.geologySnapshotIds,
    settlementSnapshotId:inputs.settlementSnapshotId,components:[
      {kind:'URBAN' as const,coreSquareMetres:0,sourceIds:inputs.settlementSnapshotId?[inputs.settlementSnapshotId]:[]},
      {kind:'GEOLOGY' as const,coreSquareMetres:0,sourceIds:inputs.geologySnapshotIds},
    ],coreSquareMetres:0,excludedCoreSquareMetres:0,fullyExcluded:false,diagnostics:['UNASSIGNED_AUTOMATIC_PLAN']};
  return ScanPolicyMaskSchema.parse({...value,sha256:discoveryDigest(value)});
}
export async function scanningCellPreparations(db:DiscoveryDatabase,x:number,y:number,modality:'LIDAR'|'VISUAL',sourceSha256:string):Promise<{mask:ScanPolicyMask;inputs:ScanningInputs}[]>{
  const rows=(await db.query<{mask:unknown;inputs:unknown}>(`SELECT mask,inputs FROM (
    SELECT m.mask,b.inputs,0 precedence,b.created_at FROM rockdev.scanning_manual_cells m JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
      WHERE rockdev.scanning_manual_ready(m.request_id) AND m.cell_x=$1 AND m.cell_y=$2 AND m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean
    UNION ALL SELECT p.mask,r.inputs,1,r.created_at FROM rockdev.scanning_control c
      JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision JOIN rockdev.scanning_plan_cells p ON p.revision=c.revision
      JOIN rockdev.scanning_cell_progress cp ON cp.execution_id=c.execution_id AND cp.cell_x=p.cell_x AND cp.cell_y=p.cell_y
      JOIN rockdev.scanning_stage_progress s ON s.execution_id=c.execution_id AND s.stage_id=p.stage_id
      WHERE p.cell_x=$1 AND p.cell_y=$2 AND cp.state IN ('PENDING','BLOCKED') AND s.state='ACTIVE' AND rockdev.scanning_stage_allowed(s.stage_id)
        AND NOT c.paused AND rockdev.discovery_automatic_scanning() AND NOT (p.mask->>'fullyExcluded')::boolean
    ) options WHERE $3='LIDAR' AND rockdev.scanning_source_selected($4,inputs)
      AND rockdev.scanning_cell_allowed($1,$2) ORDER BY precedence,created_at LIMIT 101`,[x,y,modality,sourceSha256])).rows;
  return rows.map(row=>({mask:ScanPolicyMaskSchema.parse(row.mask),inputs:readScanningInputs(row.inputs)}));
}

type CompiledStage=ScanningStage&{ordinal:number;ancestors:string[];effectiveEnabled:boolean;effectiveOutward:boolean};
export function orderedScanningStages(plan:ScanningPlan):CompiledStage[]{
  const rows:CompiledStage[]=[];
  const walk=(parent:string|null,ancestors:string[],enabled:boolean,outward:boolean)=>{
    for(const stage of plan.stages.filter(s=>s.parentId===parent)){
      const effectiveEnabled=enabled&&stage.enabled,effectiveOutward=outward||stage.outward;
      walk(stage.id,[...ancestors,stage.id],effectiveEnabled,effectiveOutward);
      rows.push({...stage,ancestors,ordinal:rows.length,effectiveEnabled,effectiveOutward});
    }
  };
  walk(null,[],true,false);return rows;
}

export async function seedScanningPlan(db:DiscoveryDatabase):Promise<ScanningPlan>{
  void db;
  return discoveryFail('scanning_plan_retired','Automatic scanning plans were retired; use persistent manual selections');
}

export async function previewScanningPlan(pool:DatabasePool,actor:string|null,raw:unknown){
  const request=ScanningPlanPreviewRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  if(request.plan.requiredModalities.length!==1||request.plan.requiredModalities[0]!=="LIDAR")discoveryFail('scanner_retired','Scanning plans require only LiDAR');
  return discoveryTransaction(pool,async db=>{
    await scanningLock(db);
    const prior=(await db.query<{revision:string;request_sha256:string}>('SELECT revision,request_sha256 FROM rockdev.scanning_plan_revisions WHERE request_id=$1',[request.requestId])).rows[0];
    if(prior){if(prior.request_sha256!==sha)discoveryFail('plan_request_conflict','This request ID belongs to a different preview');return {revision:Number(prior.revision)};}
    const current=Number((await db.query<{revision:string}>('SELECT revision FROM rockdev.scanning_control')).rows[0]!.revision);
    if(current!==request.expectedRevision)discoveryFail('plan_revision_conflict','The applied plan changed; reload before previewing');
    const pending=Number((await db.query<{count:string}>("SELECT count(*) FROM rockdev.scanning_plan_builds WHERE state='BUILDING'")).rows[0]!.count);
    if(pending>=3)discoveryFail('plan_preview_bound','Three previews are already compiling; wait for one to finish');
    const inputs=await captureScanningInputs(db,request.plan.requiredModalities);
    const revision=Number((await db.query<{revision:string}>(`INSERT INTO rockdev.scanning_plan_revisions
      (request_id,request_sha256,expected_revision,plan,inputs,actor_user_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING revision`,
      [request.requestId,sha,current,JSON.stringify(request.plan),JSON.stringify(inputs),actor])).rows[0]!.revision);
    for(const s of orderedScanningStages(request.plan))await db.query(`INSERT INTO rockdev.scanning_plan_stages
      (revision,id,parent_id,name,kind,ordinal,enabled,pause_after_completion,outward,ancestors,selector,rules)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[revision,s.id,s.parentId,s.name,s.kind,s.ordinal,s.effectiveEnabled,
      s.pauseAfterCompletion,s.effectiveOutward,s.ancestors,s.selector?JSON.stringify(s.selector):null,JSON.stringify(s.rules)]);
    await db.query('INSERT INTO rockdev.scanning_build_stage_counts(revision,stage_id) SELECT revision,id FROM rockdev.scanning_plan_stages WHERE revision=$1',[revision]);
    // Only dynamic selector facts are copied here; later preview pages never
    // consult mutable boulder locations, model activations or coverage state.
    const conditions=request.plan.stages.flatMap(s=>[...(s.selector?.kind==='CONDITIONS'?s.selector.conditions:[]),...s.rules.flatMap(r=>r.conditions)]);
    if(conditions.some(c=>c.kind==='DISTANCE'&&c.reference==='BOULDERS'))
      await db.query('INSERT INTO rockdev.scanning_plan_points(revision,id,location) SELECT $1,id,location FROM rockdev.boulders WHERE tombstoned_at IS NULL',[revision]);
    const coverage=conditions.some(c=>c.kind==='COVERAGE'),terrain=conditions.some(c=>c.kind==='TERRAIN');
    const grid=await db.query(`WITH measured AS MATERIALIZED(
      SELECT scan_job_id,cell_x,cell_y,valid_core_pixels,native_crs,'LIDAR'::text modality FROM rockdev.discovery_scan_metrics
      UNION ALL SELECT scan_job_id,cell_x,cell_y,valid_core_pixels,native_crs,modality FROM rockdev.discovery_map_publications
    ),published AS MATERIALIZED (
      SELECT cell_x,cell_y,bool_or(valid_core_pixels>0) usable FROM measured
      WHERE $2 AND native_crs=3763 AND modality='LIDAR' GROUP BY cell_x,cell_y)
      INSERT INTO rockdev.scanning_plan_grid(revision,cell_x,cell_y,facts)
      SELECT $1,g.cell_x,g.cell_y,jsonb_strip_nulls(jsonb_build_object(
        'published',CASE WHEN $2 THEN coalesce(p.usable,false) END,
        -- Coverage is a frozen lifecycle fact. Calling the legacy cell-status
        -- helper here would reevaluate geology over every mainland cell.
        'ready',CASE WHEN $2 THEN CASE WHEN p.usable THEN
          EXISTS(SELECT 1 FROM rockdev.discovery_cell_work(g.cell_x,g.cell_y) j JOIN measured output ON output.scan_job_id=j.id
            WHERE j.state='COMPLETED' AND output.valid_core_pixels>0)
          AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_cell_work(g.cell_x,g.cell_y) j WHERE j.state IN ('QUEUED','RUNNING')
            OR j.state IN ('COMPLETED','NO_DATA') AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_receipts r WHERE r.job_id=j.id AND r.receipt->>'status'=j.state))
          AND NOT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE a.plan_id=$5
            AND a.cell_x BETWEEN floor(g.cell_x*512.0/8000)::int AND ceil((g.cell_x+1)*512.0/8000)::int-1
            AND a.cell_y BETWEEN floor(g.cell_y*512.0/8000)::int AND ceil((g.cell_y+1)*512.0/8000)::int-1
            AND a.state<>'EMPTY' AND (a.state<>'COMPLETED' OR NOT EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions association WHERE association.cell_id=a.id)))
          ELSE false END END,
        'outdated',CASE WHEN $2 THEN CASE WHEN p.cell_x IS NOT NULL THEN
          EXISTS(SELECT 1 FROM rockdev.discovery_cell_work(g.cell_x,g.cell_y) j WHERE j.state IN ('QUEUED','RUNNING')) ELSE false END END,
        'slope',CASE WHEN $3 THEN (SELECT mean_slope_degrees FROM rockdev.discovery_priority_terrain_facts f WHERE f.cell_x=g.cell_x AND f.cell_y=g.cell_y ORDER BY created_at DESC LIMIT 1) END,
        'roughness',CASE WHEN $3 THEN (SELECT roughness_metres FROM rockdev.discovery_priority_terrain_facts f WHERE f.cell_x=g.cell_x AND f.cell_y=g.cell_y ORDER BY created_at DESC LIMIT 1) END))
      FROM rockdev.scanning_mainland_cells g JOIN rockdev.scanning_mainland_grid_snapshots complete USING(boundary_id)
      LEFT JOIN published p ON p.cell_x=g.cell_x AND p.cell_y=g.cell_y
      WHERE g.boundary_id=$4`,[revision,coverage,terrain,inputs.mainlandBoundaryId,inputs.acquisitionPlanId]);
    if(!grid.rowCount)discoveryFail('plan_grid_pending','Import the reviewed mainland grid before compiling a scanning plan');
    await db.query('INSERT INTO rockdev.scanning_plan_builds(revision,total) VALUES($1,$2)',[revision,grid.rowCount]);
    return {revision};
  });
}

/** Bounded work, called by the API maintenance loop without a browser or heavy worker. */
export async function advanceScanningPreview(db:DiscoveryDatabase,limit=64){
  const build=(await db.query<{revision:string;plan:unknown;inputs:unknown;cursor_x:number|null;cursor_y:number|null;total:number;request_sha256:string}>(`SELECT b.*,r.plan,r.inputs,r.request_sha256
    FROM rockdev.scanning_plan_builds b JOIN rockdev.scanning_plan_revisions r USING(revision)
    WHERE b.state='BUILDING' ORDER BY b.revision FOR UPDATE OF b SKIP LOCKED LIMIT 1`)).rows[0];
  if(!build)return false;
  const revision=Number(build.revision),plan=ScanningPlanSchema.parse(build.plan),inputs=readScanningInputs(build.inputs),leaves=scanningLeaves(plan);
  const rows=(await db.query<{cell_x:number;cell_y:number;distance:number}>(`SELECT cell_x,cell_y,
    ST_Distance(ST_SetSRID(ST_Point(cell_x*512+256,cell_y*512+256),3763),
      ST_Transform(ST_SetSRID(ST_Point($4,$5),4326),3763)) distance
    FROM rockdev.scanning_plan_grid WHERE revision=$1 AND ($2::int IS NULL OR (cell_x,cell_y)>($2,$3))
    ORDER BY cell_x,cell_y LIMIT $6`,[revision,build.cursor_x,build.cursor_y,...plan.origin,Math.min(256,Math.max(1,limit))])).rows;
  let assigned=0,overlaps=0,unresolved=0,partial=0,fullyExcluded=0,excludedArea=0;
  for(const cell of rows){
    const selectionRules=leaves.filter(s=>s.selector?.kind==='CONDITIONS').map(s=>({
      id:s.id,name:s.name,enabled:true,adjustment:1,match:s.selector!.kind==='CONDITIONS'?s.selector!.match:'ALL',
      conditions:s.selector!.kind==='CONDITIONS'?s.selector!.conditions:[],
    }));
    const matches=(await db.query<{result:{matchedRules:string[];unknownRules:string[]}}>(
      'SELECT rockdev.scanning_evaluate($1,$2,$3,$4) result',[cell.cell_x,cell.cell_y,JSON.stringify(selectionRules),revision])).rows[0]!.result;
    let owner:typeof leaves[number]|undefined;let unknownEarlier=false;const unresolvedStages:string[]=[];
    for(const stage of leaves){
      if(matches.unknownRules.includes(stage.id)){unknownEarlier=true;unresolvedStages.push(stage.id);}
      if(stage.selector?.kind==='REMAINING'||matches.matchedRules.includes(stage.id)){if(!unknownEarlier)owner=stage;break;}
    }
    const decision=owner?(await db.query<{result:{score:number;reasons:string[];unknownRules:string[];matchedRules:string[]}}>(
      'SELECT rockdev.scanning_evaluate($1,$2,$3,$4) result',[cell.cell_x,cell.cell_y,JSON.stringify(owner.rules),revision])).rows[0]!.result:
      {score:0,reasons:[],unknownRules:[],matchedRules:[]};
    if(owner&&decision.unknownRules.length)unresolvedStages.push(owner.id);
    if(unresolvedStages.length)await db.query(`UPDATE rockdev.scanning_build_stage_counts SET unresolved=unresolved+1
      WHERE revision=$1 AND stage_id IN(SELECT unnest(array_append(s.ancestors,s.id)) FROM rockdev.scanning_plan_stages s
        WHERE s.revision=$1 AND s.id=ANY($2::uuid[]))`,[revision,unresolvedStages]);
    // An unassigned cell cannot authorize work. Keep a deterministic receipt
    // for preview/history without paying to construct a scan mask that no
    // worker can consume. If later edits assign it, that revision calculates
    // and freezes the full partial-exclusion mask before it can become active.
    const mask=owner?await policyMaskForCell(db,[cell.cell_x*512,cell.cell_y*512,(cell.cell_x+1)*512,(cell.cell_y+1)*512],'EPSG:3763',256,inputs)
      :unassignedPolicyMask(inputs);
    await db.query(`INSERT INTO rockdev.scanning_plan_cells(revision,cell_x,cell_y,stage_id,band,distance_metres,score,matches,unknown_conditions,decision,mask)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[revision,cell.cell_x,cell.cell_y,owner?.id??null,
      owner?.outward?Math.floor(cell.distance/plan.bandMetres):0,cell.distance,decision.score,matches.matchedRules,
      JSON.stringify([...matches.unknownRules,...decision.unknownRules]),JSON.stringify(decision),JSON.stringify(mask)]);
    if(owner)await db.query(`UPDATE rockdev.scanning_build_stage_counts b SET total=total+1,partial=partial+$3,excluded_square_metres=excluded_square_metres+$4
      FROM rockdev.scanning_plan_stages s WHERE b.revision=$1 AND s.revision=$1 AND s.id=$2 AND (b.stage_id=s.id OR b.stage_id=ANY(s.ancestors))`,
      [revision,owner.id,Number(mask.excludedCoreSquareMetres>0&&!mask.fullyExcluded),mask.excludedCoreSquareMetres]);
    assigned+=Number(Boolean(owner));overlaps+=Number(matches.matchedRules.length>1);unresolved+=Number(matches.unknownRules.length>0||decision.unknownRules.length>0);
    partial+=Number(mask.excludedCoreSquareMetres>0&&!mask.fullyExcluded);fullyExcluded+=Number(mask.fullyExcluded);excludedArea+=mask.excludedCoreSquareMetres;
  }
  const last=rows.at(-1);
  if(last)await db.query(`UPDATE rockdev.scanning_plan_builds SET cursor_x=$2,cursor_y=$3,evaluated=evaluated+$4,
    assigned=assigned+$5,overlap_count=overlap_count+$6,unresolved=unresolved+$7,partial=partial+$8,fully_excluded=fully_excluded+$9,
    excluded_square_metres=excluded_square_metres+$10,updated_at=clock_timestamp() WHERE revision=$1`,
    [revision,last.cell_x,last.cell_y,rows.length,assigned,overlaps,unresolved,partial,fullyExcluded,excludedArea]);
  const remaining=(await db.query<{evaluated:number;total:number}>('SELECT evaluated,total FROM rockdev.scanning_plan_builds WHERE revision=$1',[revision])).rows[0]!;
  if(remaining.evaluated===remaining.total){
    await db.query(`INSERT INTO rockdev.scanning_acquisition_frontier(revision,stage_id,cell_x,cell_y,band,score,distance_metres)
      SELECT DISTINCT ON(revision,stage_id,ax,ay) revision,stage_id,ax,ay,band,score,distance_metres FROM rockdev.scanning_plan_cells p
      CROSS JOIN LATERAL generate_series(floor(p.cell_x*512.0/8000)::int,ceil((p.cell_x+1)*512.0/8000)::int-1) ax
      CROSS JOIN LATERAL generate_series(floor(p.cell_y*512.0/8000)::int,ceil((p.cell_y+1)*512.0/8000)::int-1) ay
      WHERE revision=$1 AND stage_id IS NOT NULL AND NOT (mask->>'fullyExcluded')::boolean ORDER BY revision,stage_id,ax,ay,band,score DESC,distance_metres,p.cell_x,p.cell_y`,[revision]);
    const digest=(await db.query<{hash:string}>(`SELECT md5(string_agg(cell_x||':'||cell_y||':'||coalesce(stage_id::text,'')||':'||(mask->>'sha256')||':'||band||':'||score||':'||distance_metres||':'||decision::text,',' ORDER BY cell_x,cell_y)) hash
      FROM rockdev.scanning_plan_cells WHERE revision=$1`,[revision])).rows[0]!.hash;
    await db.query("UPDATE rockdev.scanning_plan_builds SET state='READY',sha256=$2,updated_at=clock_timestamp() WHERE revision=$1",
      [revision,discoveryDigest({request:build.request_sha256,inputs,compiled:digest,total:remaining.total})]);
  }
  return true;
}

export async function scanningPlanStatus(db:DiscoveryDatabase,previewRevision?:number){
  const control=(await db.query(`SELECT execution_id "executionId",c.revision::int,paused,pause_generation::int "pauseGeneration",
    manual_order_generation::int "manualOrderGeneration",
    coalesce((r.plan->'manual'->>'pauseAfterCompletion')::boolean,true) "manualPauseAfterCompletion"
    FROM rockdev.scanning_control c LEFT JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision`)).rows[0]!;
  const revision=previewRevision??control.revision;
  const row=(await db.query('SELECT r.plan,b.* FROM rockdev.scanning_plan_revisions r JOIN rockdev.scanning_plan_builds b USING(revision) WHERE r.revision=$1',[revision])).rows[0];
  const stages=(await db.query(`SELECT s.id,s.name,s.kind,s.parent_id "parentId",s.enabled,s.pause_after_completion "pauseAfterCompletion",s.ordinal,
    coalesce(p.state,'WAITING') state,coalesce(p.total,c.total,0)::int total,coalesce(p.resolved,0)::int resolved,
    coalesce(p.scanned,0)::int scanned,coalesce(p.skipped,0)::int skipped,coalesce(p.unavailable,0)::int unavailable,
    coalesce(p.blocked,0)::int blocked,coalesce(p.partial,c.partial,0)::int partial,coalesce(p.unresolved,c.unresolved,0)::int unresolved,
    coalesce(p.excluded_square_metres,c.excluded_square_metres,0) "excludedSquareMetres",p.completed_at "completedAt"
    FROM rockdev.scanning_plan_stages s
    LEFT JOIN rockdev.scanning_stage_progress p ON p.execution_id=$2 AND p.stage_id=s.id AND $1::bigint=$3::bigint
    LEFT JOIN rockdev.scanning_build_stage_counts c ON c.revision=s.revision AND c.stage_id=s.id
    WHERE s.revision=$1 ORDER BY s.ordinal`,[revision,control.executionId,control.revision])).rows;
  const diagnostics=(await db.query(`SELECT id,dataset,status,required,reason,expected_features "expectedFeatures",
    imported_features "importedFeatures",source_url "sourceUrl",sha256 FROM rockdev.discovery_boundary_imports ORDER BY created_at DESC,id LIMIT 100`)).rows;
  const manualBatches=(await db.query(`WITH batches AS (SELECT b.*,p.completed_at FROM rockdev.scanning_manual_batches b
      JOIN rockdev.scanning_manual_progress p ON p.request_id=b.id ORDER BY (p.completed_at IS NULL) DESC,b.created_at DESC,b.id)
    SELECT b.id,b.created_at "createdAt",b.completed_at "completedAt",b.pause_after_completion "pauseAfterCompletion",
      rockdev.scanning_manual_after_stage(b.id) "afterStageId",o.position "queuePosition",
      a.withdrawn_at "withdrawnAt",a.replacement_request_id "replacementRequestId",
      jsonb_agg(jsonb_build_object('x',m.cell_x,'y',m.cell_y,'state',m.state,'reason',m.reason) ORDER BY m.cell_x,m.cell_y) cells,
      count(*)::int total,count(*) FILTER(WHERE m.state IN ('SCANNED','SKIPPED','UNAVAILABLE'))::int resolved,
      count(*) FILTER(WHERE m.state='SCANNED')::int scanned,count(*) FILTER(WHERE m.state='SKIPPED')::int skipped,
      count(*) FILTER(WHERE m.state='UNAVAILABLE')::int unavailable,count(*) FILTER(WHERE m.state='BLOCKED')::int blocked,
      count(*) FILTER(WHERE (m.mask->>'excludedCoreSquareMetres')::float>0 AND NOT (m.mask->>'fullyExcluded')::boolean)::int partial,
      sum((m.mask->>'excludedCoreSquareMetres')::float) "excludedSquareMetres"
    FROM batches b JOIN rockdev.scanning_manual_cells m ON m.request_id=b.id JOIN rockdev.scanning_manual_order o ON o.request_id=b.id
    LEFT JOIN rockdev.scanning_manual_amendments a ON a.request_id=b.id
    GROUP BY b.id,b.created_at,b.completed_at,b.pause_after_completion,o.position,a.withdrawn_at,a.replacement_request_id ORDER BY o.position,b.id`)).rows;
  return ScanningPlanStatusSchema.parse({schemaVersion:1,...control,preview:row?{
    revision:Number(row.revision),plan:{...row.plan as object,requiredModalities:['LIDAR']},state:row.state,total:row.total,evaluated:row.evaluated,assigned:row.assigned,
    overlaps:row.overlap_count,unresolved:row.unresolved,partial:row.partial,fullyExcluded:row.fully_excluded,
    excludedSquareMetres:row.excluded_square_metres,sha256:row.sha256,failure:row.failure,
  }:null,stages:stages.map(s=>({...s,completedAt:s.completedAt?.toISOString()??null})),diagnostics,
    manualBatches:manualBatches.map(b=>({...b,createdAt:b.createdAt.toISOString(),completedAt:b.completedAt?.toISOString()??null,withdrawnAt:b.withdrawnAt?.toISOString()??null}))});
}

export async function applyScanningPlan(pool:DatabasePool,actor:string|null,raw:unknown){
  const request=ScanningPlanApplyRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async db=>{
    await scanningLock(db);
    const previous=(await db.query<{request_sha256:string;response:unknown}>('SELECT request_sha256,response FROM rockdev.scanning_commands WHERE id=$1',[request.requestId])).rows[0];
    if(previous){if(previous.request_sha256!==sha)discoveryFail('plan_request_conflict','This request ID already identifies another command');return previous.response;}
    const control=(await db.query<{revision:string;execution_id:string|null}>('SELECT revision,execution_id FROM rockdev.scanning_control')).rows[0]!;
    if(Number(control.revision)!==request.expectedRevision)discoveryFail('plan_revision_conflict','The applied plan changed; reload the preview');
    const preview=(await db.query<{state:string;sha256:string;inputs:unknown}>(`SELECT b.state,b.sha256,r.inputs FROM rockdev.scanning_plan_builds b JOIN rockdev.scanning_plan_revisions r USING(revision) WHERE b.revision=$1`,[request.previewRevision])).rows[0];
    if(!preview||preview.state!=='READY'||preview.sha256!==request.previewSha256)discoveryFail('plan_preview_incomplete','Apply a completed, matching preview');
    const executionId=randomUUID(),revision=request.previewRevision;
    await db.query('INSERT INTO rockdev.scanning_executions(id,revision,applied_by) VALUES($1,$2,$3)',[executionId,revision,actor]);
    // The completed preview already counted these immutable assignments. Reuse
    // its totals without reading every cell's potentially large policy mask.
    await db.query(`INSERT INTO rockdev.scanning_stage_progress(execution_id,stage_id,total,partial,excluded_square_metres,unresolved)
      SELECT $1,s.id,b.total,b.partial,b.excluded_square_metres,b.unresolved
      FROM rockdev.scanning_plan_stages s JOIN rockdev.scanning_build_stage_counts b ON b.revision=s.revision AND b.stage_id=s.id
      WHERE s.revision=$2 AND s.enabled`,[executionId,revision]);
    await db.query(`INSERT INTO rockdev.scanning_cell_progress(execution_id,cell_x,cell_y,stage_id)
      SELECT $1,cell_x,cell_y,stage_id FROM rockdev.scanning_plan_cells WHERE revision=$2 AND stage_id IS NOT NULL`,[executionId,revision]);
    // Carry compatible satisfied work forward; completion events are never replayed.
    if(control.execution_id){
      await db.query(`UPDATE rockdev.scanning_cell_progress fresh SET state=old.state,reason=old.reason,detail=old.detail
        FROM rockdev.scanning_cell_progress old JOIN rockdev.scanning_executions e ON e.id=old.execution_id
        JOIN rockdev.scanning_plan_cells prior ON prior.revision=e.revision AND prior.cell_x=old.cell_x AND prior.cell_y=old.cell_y
        JOIN rockdev.scanning_plan_cells next ON next.revision=$2 AND next.cell_x=prior.cell_x AND next.cell_y=prior.cell_y
        JOIN rockdev.scanning_plan_revisions r ON r.revision=e.revision
        WHERE fresh.execution_id=$1 AND old.execution_id=$3 AND fresh.cell_x=old.cell_x AND fresh.cell_y=old.cell_y
          AND old.state IN ('SCANNED','SKIPPED','UNAVAILABLE') AND prior.mask=next.mask
          AND r.inputs->'models'=$4::jsonb->'models' AND r.inputs->'configuration'=$4::jsonb->'configuration'
          AND r.inputs->'requiredModalities'=$4::jsonb->'requiredModalities'
          AND r.inputs->'acquisitionPlanId'=$4::jsonb->'acquisitionPlanId'
          AND r.inputs->'sourceManifestSha256s'=$4::jsonb->'sourceManifestSha256s'`,[executionId,revision,control.execution_id,JSON.stringify(preview.inputs)]);
      await db.query(`UPDATE rockdev.scanning_stage_progress fresh SET state='COMPLETED',completed_at=old.completed_at
        FROM rockdev.scanning_stage_progress old WHERE fresh.execution_id=$1 AND old.execution_id=$2 AND old.stage_id=fresh.stage_id
          AND old.state='COMPLETED' AND fresh.resolved=fresh.total AND fresh.unresolved=0`,[executionId,control.execution_id]);
    }
    // The same lock serializes claims, completion and plan changes. Leased jobs
    // keep their preparation and can finish publication under their prior decision.
    await db.query(`INSERT INTO rockdev.scanning_job_decisions(job_id,execution_id,stage_id,manual_request_ids,decision)
      SELECT id,$1,NULL,'{}','{"reason":"LEASED_BEFORE_PLAN_APPLY"}' FROM rockdev.discovery_jobs
      WHERE state='RUNNING' AND lease_until>clock_timestamp() ON CONFLICT DO NOTHING`,[control.execution_id]);
    if(!control.execution_id){
      const plan=(await db.query<{plan:ScanningPlan}>('SELECT plan FROM rockdev.scanning_plan_revisions WHERE revision=$1',[revision])).rows[0]!.plan;
      await continueLegacyManualRequests(db,InputSchema.parse(preview.inputs),plan.manual.pauseAfterCompletion);
    }
    await db.query('UPDATE rockdev.scanning_control SET execution_id=$1,revision=$2,updated_at=clock_timestamp()',[executionId,revision]);
    await db.query(`INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y) SELECT cell_x,cell_y FROM rockdev.scanning_plan_cells WHERE revision=$1 AND stage_id IS NOT NULL ON CONFLICT DO NOTHING`,[revision]);
    // Establish the first eligible stage, including any empty-stage completion
    // and its pause, in the same transaction as activation.
    await reconcileScanningProgress(db,1);
    const response={executionId,revision};
    await db.query("INSERT INTO rockdev.scanning_commands(id,kind,actor_user_id,request_sha256,response) VALUES($1,'APPLY',$2,$3,$4)",
      [request.requestId,actor,sha,JSON.stringify(response)]);
    return response;
  });
}

export async function scanningPreviewCells(db:DiscoveryDatabase,raw:unknown){
  const query=z.object({revision:z.coerce.number().int().positive(),west:z.coerce.number().min(-32).max(-6),south:z.coerce.number().min(29).max(43),
    east:z.coerce.number().min(-32).max(-6),north:z.coerce.number().min(29).max(43)}).strict().parse(raw);
  if(query.east<=query.west||query.north<=query.south)discoveryFail('plan_map_bounds','Choose valid preview bounds');
  const rows=(await db.query(`WITH area AS (SELECT ST_Transform(ST_MakeEnvelope($2,$3,$4,$5,4326),3763) g)
    SELECT cell_x x,cell_y y,stage_id "stageId",matches,unknown_conditions unknown,band,distance_metres "distanceMetres",score,mask,
      ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(cell_x*512,cell_y*512,(cell_x+1)*512,(cell_y+1)*512,3763),4326))::jsonb geometry,
      ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point(cell_x*512+256,cell_y*512+256),3763),4326))::jsonb->'coordinates' center
    FROM rockdev.scanning_plan_cells p CROSS JOIN area WHERE revision=$1
      AND p.cell_x BETWEEN floor(ST_XMin(area.g)/512)::int AND floor(ST_XMax(area.g)/512)::int
      AND p.cell_y BETWEEN floor(ST_YMin(area.g)/512)::int AND floor(ST_YMax(area.g)/512)::int
    ORDER BY p.cell_x,p.cell_y LIMIT 201`,[query.revision,query.west,query.south,query.east,query.north])).rows;
  if(JSON.stringify(rows).length>8*1024**2)discoveryFail('plan_preview_size','Zoom in to inspect these detailed policy masks');
  return ScanningCellPreviewSchema.parse({revision:query.revision,truncated:rows.length>200,cells:rows.slice(0,200)});
}
