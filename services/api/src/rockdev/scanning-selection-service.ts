import {randomUUID} from 'node:crypto';
import {mainlandSelectionCellCtes} from './scanning-selection-geometry.js';
import {z} from 'zod';
import {
  ScanPolicyMaskSchema,ScanningSelectionCellPageSchema,ScanningSelectionCommandSchema,ScanningSelectionListSchema,
  ScanningSelectionMutationResponseSchema,ScanningSelectionOrderRequestSchema,ScanningSelectionQueueControlRequestSchema,
  ScanningSelectionSchema,ScanningSourceConfigureRequestSchema,ScanningSourceFeatureListSchema,ScanningSourceListSchema,
  ScanningSourceRefreshCompleteRequestSchema,ScanningSourceRefreshFailRequestSchema,ScanningSourceRefreshRequestSchema,
  type ScanningSelection,type ScanningSelectionCommand,type IcnfOverlayDefinition,
} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {captureScanningInputs,readScanningInputs,scanningLock,type ScanningInputs} from './scanning-plan-service.js';
import {discoveryDigest,discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';
import {reconcileScanningProgress} from './scanning-progress-service.js';
import {scanningSourceCapabilities,validateScanningSourceAdapter} from './scanning-source-adapters.js';
import {verifyStagedSource} from './scanning-source-staging.js';
import {resolveOverlayObjects,overlayRequestedCells} from './overlay-service.js';

type SelectionRow={id:string;actor_user_id:string;name:string;kind:'FRESH'|'MAINTENANCE';
  state:'DRAFT'|'QUEUED'|'PAUSED'|'CANCELLED'|'COMPLETED';geology_filter:boolean;settlement_filter:boolean;
  pause_after_completion:boolean;revision:string;queue_position:string|null;created_at:Date;updated_at:Date;completed_at:Date|null};

async function retained(db:DiscoveryDatabase,id:string,sha:string){
  const prior=(await db.query<{request_sha256:string;response:unknown}>(
    'SELECT request_sha256,response FROM rockdev.scanning_selection_commands WHERE request_id=$1',[id])).rows[0];
  if(prior&&prior.request_sha256!==sha)discoveryFail('scanning_selection_command_conflict','This request ID identifies another command');
  return prior?.response;
}
async function record(db:DiscoveryDatabase,id:string,selectionId:string|null,actor:string,kind:string,sha:string,response:unknown){
  await db.query(`INSERT INTO rockdev.scanning_selection_commands(request_id,selection_id,actor_user_id,kind,request_sha256,response)
    VALUES($1,$2,$3,$4,$5,$6)`,[id,selectionId,actor,kind,sha,JSON.stringify(response)]);
}
async function queueLock(db:DiscoveryDatabase){
  await scanningLock(db);
  return (await db.query<{queue_generation:string;paused:boolean}>(
    'SELECT queue_generation,paused FROM rockdev.scanning_selection_control FOR UPDATE')).rows[0]!;
}

function sourceState(row:{enabled:boolean;active_snapshot_id:string|null;last_complete_at:Date|null;next_refresh_at:Date|null;
  pending:boolean;latest_state:string|null}){
  if(row.pending)return 'PENDING' as const;
  if(row.latest_state==='FAILED')return 'FAILED' as const;
  if(!row.active_snapshot_id)return 'NEVER' as const;
  if(row.enabled&&row.next_refresh_at&&row.next_refresh_at.getTime()<=Date.now())return 'DUE' as const;
  return 'CURRENT' as const;
}
async function sourcePackages(db:DiscoveryDatabase){
  const rows=(await db.query(`SELECT p.*,
    (SELECT s.id FROM rockdev.scanning_source_snapshots s WHERE s.source_id=p.id AND s.state='PENDING') pending_snapshot_id,
    EXISTS(SELECT 1 FROM rockdev.scanning_source_snapshots s WHERE s.source_id=p.id AND s.state='PENDING') pending,
    (SELECT s.state FROM rockdev.scanning_source_snapshots s WHERE s.source_id=p.id ORDER BY s.created_at DESC,s.id DESC LIMIT 1) latest_state
    FROM rockdev.scanning_source_packages p ORDER BY lower(p.label),p.id`)).rows;
  return ScanningSourceListSchema.parse({schemaVersion:1,adapters:scanningSourceCapabilities,sources:rows.map(row=>({
    id:row.id,key:row.key,label:row.label,adapter:{key:row.adapter_key,kind:row.adapter_kind,config:row.adapter_config},
    refreshDays:row.refresh_days,enabled:row.enabled,revision:Number(row.revision),activeSnapshotId:row.active_snapshot_id,
    lastCompleteAt:row.last_complete_at?.toISOString()??null,nextRefreshAt:row.next_refresh_at?.toISOString()??null,
    refreshState:sourceState(row),pendingSnapshotId:row.pending_snapshot_id,
  }))});
}
export async function listScanningSources(db:DiscoveryDatabase){return sourcePackages(db);}

export async function configureScanningSource(pool:DatabasePool,actor:string,raw:unknown){
  const request=ScanningSourceConfigureRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  if(JSON.stringify(request.adapter.config).length>64*1024)discoveryFail('scanning_source_config_bound','Adapter configuration exceeds 64 KiB');
  validateScanningSourceAdapter(request.adapter);
  return discoveryTransaction(pool,async db=>{
    await queueLock(db);const prior=await retained(db,request.requestId,sha);if(prior)return prior;
    const current=(await db.query<{revision:string}>('SELECT revision FROM rockdev.scanning_source_packages WHERE id=$1 FOR UPDATE',[request.id])).rows[0];
    if(Number(current?.revision??0)!==request.expectedRevision)discoveryFail('scanning_source_revision_conflict','The source package changed; refresh before saving');
    const overlay=(await db.query<{definition:IcnfOverlayDefinition}>('SELECT definition FROM rockdev.overlay_sources WHERE source_id=$1',[request.id])).rows[0]?.definition;
    if(overlay?.key.startsWith('icnf.')){
      const adapter={key:'arcgis-feature-service',kind:'LIVE_SERVICE',config:{url:overlay.url,idProperty:overlay.idProperty,
        nameProperty:overlay.nameProperty,readMetadata:true,...(overlay.queryMode?{queryMode:overlay.queryMode}:{})}};
      if(request.key!==overlay.key||discoveryDigest(request.adapter)!==discoveryDigest(adapter))
        discoveryFail('overlay_source_configuration','The registered ICNF service and feature identity are fixed. Create a separate source package for another service.');
    }
    if(current)await db.query(`UPDATE rockdev.scanning_source_packages SET key=$2,label=$3,adapter_key=$4,adapter_kind=$5,
      adapter_config=$6,refresh_days=$7,enabled=$8,revision=revision+1,
      next_refresh_at=CASE WHEN (adapter_key,adapter_kind,adapter_config) IS DISTINCT FROM ($4,$5,$6::jsonb) THEN clock_timestamp()
        WHEN last_complete_at IS NULL THEN NULL ELSE last_complete_at+make_interval(days=>$7) END,updated_at=clock_timestamp()
      WHERE id=$1`,[request.id,request.key,request.label,request.adapter.key,request.adapter.kind,JSON.stringify(request.adapter.config),request.refreshDays,request.enabled]);
    else await db.query(`INSERT INTO rockdev.scanning_source_packages(id,key,label,adapter_key,adapter_kind,adapter_config,refresh_days,enabled,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[request.id,request.key,request.label,request.adapter.key,request.adapter.kind,
      JSON.stringify(request.adapter.config),request.refreshDays,request.enabled,actor]);
    const response=await sourcePackages(db);await record(db,request.requestId,null,actor,'SOURCE_CONFIGURE',sha,response);return response;
  });
}

export async function requestScanningSourceRefresh(pool:DatabasePool,actor:string,raw:unknown){
  const request=ScanningSourceRefreshRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async db=>{
    await queueLock(db);const prior=await retained(db,request.requestId,sha);if(prior)return prior;
    const source=(await db.query<{revision:string;enabled:boolean}>('SELECT revision,enabled FROM rockdev.scanning_source_packages WHERE id=$1 FOR UPDATE',[request.sourceId])).rows[0];
    if(!source)discoveryFail('scanning_source_missing','Choose an existing source package');
    if(Number(source.revision)!==request.expectedRevision)discoveryFail('scanning_source_revision_conflict','The source package changed; refresh before requesting an update');
    if(!source.enabled)discoveryFail('scanning_source_disabled','Enable this source before refreshing it');
    if((await db.query(`SELECT 1 FROM rockdev.scanning_source_snapshots WHERE source_id=$1 AND state='PENDING'`,[request.sourceId])).rowCount)
      discoveryFail('scanning_source_refresh_pending','This source already has a refresh pending');
    await db.query(`INSERT INTO rockdev.scanning_source_snapshots(id,source_id,state,reason,acquired_at,requested_by)
      VALUES($1,$2,'PENDING',$3,clock_timestamp(),$4)`,[request.requestId,request.sourceId,request.reason,actor]);
    const response={snapshotId:request.requestId,sourceId:request.sourceId,state:'PENDING'};
    await record(db,request.requestId,null,actor,'SOURCE_REFRESH_REQUEST',sha,response);return response;
  });
}

/** Scheduler creates bounded, claimable attempts. Adapter workers remain
 * replaceable and dataset-agnostic; they complete attempts through the same
 * immutable snapshot boundary as uploaded structured files. */
export async function scheduleDueScanningSourceRefreshes(db:DiscoveryDatabase,limit=8){
  const result=await db.query<{id:string}>(`WITH due AS (
    SELECT p.id FROM rockdev.scanning_source_packages p WHERE p.enabled
      AND (p.next_refresh_at IS NULL OR p.next_refresh_at<=clock_timestamp())
      AND (p.adapter_kind='LIVE_SERVICE' OR p.adapter_config ? 'url')
      AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_source_snapshots s WHERE s.source_id=p.id AND s.state='PENDING')
    ORDER BY p.next_refresh_at NULLS FIRST,p.id FOR UPDATE SKIP LOCKED LIMIT $1)
    INSERT INTO rockdev.scanning_source_snapshots(id,source_id,state,reason,acquired_at)
    SELECT gen_random_uuid(),id,'PENDING','SCHEDULED',clock_timestamp() FROM due RETURNING id`,[Math.min(32,Math.max(1,limit))]);
  return result.rows.map(row=>row.id);
}

export async function pendingScanningSourceRefreshes(db:DiscoveryDatabase,raw:unknown){
  const query=z.object({limit:z.coerce.number().int().min(1).max(32).default(8)}).strict().parse(raw);
  const rows=(await db.query(`SELECT s.id "snapshotId",s.source_id "sourceId",s.reason,s.acquired_at "acquiredAt",
    p.key "sourceKey",p.label,s.adapter->>'key' "adapterKey",s.adapter->>'kind' "adapterKind",s.adapter->'config' "adapterConfig"
    FROM rockdev.scanning_source_snapshots s JOIN rockdev.scanning_source_packages p ON p.id=s.source_id
    WHERE s.state='PENDING' AND s.claim_token IS NULL AND p.enabled ORDER BY s.created_at,s.id LIMIT $1`,[query.limit])).rows;
  return {schemaVersion:1,items:rows.map(row=>({...row,acquiredAt:row.acquiredAt.toISOString()}))};
}

export type ScanningSourceClaim={snapshotId:string;claimToken:string;attempt:number;
  adapter:z.infer<typeof ScanningSourceConfigureRequestSchema>['adapter']};
export async function claimScanningSourceRefresh(pool:DatabasePool,adapterKeys:readonly string[]):Promise<ScanningSourceClaim|undefined>{
  return discoveryTransaction(pool,async db=>{
    const claimToken=randomUUID();
    const row=(await db.query<{id:string;adapter:ScanningSourceClaim['adapter'];claim_attempts:number}>(`WITH candidate AS (
      SELECT s.id FROM rockdev.scanning_source_snapshots s JOIN rockdev.scanning_source_packages p ON p.id=s.source_id
      WHERE s.state='PENDING' AND p.enabled AND s.adapter->>'key'=ANY($1::text[])
        AND (s.claim_until IS NULL OR s.claim_until<=clock_timestamp())
      ORDER BY s.created_at,s.id FOR UPDATE OF s SKIP LOCKED LIMIT 1)
      UPDATE rockdev.scanning_source_snapshots s SET claim_token=$2,claim_until=clock_timestamp()+interval '10 minutes',
        claim_attempts=claim_attempts+1 FROM candidate WHERE s.id=candidate.id RETURNING s.id,s.adapter,s.claim_attempts`,
      [adapterKeys,claimToken])).rows[0];
    if(row)await db.query('DELETE FROM rockdev.scanning_source_staged_features WHERE snapshot_id=$1',[row.id]);
    return row?{snapshotId:row.id,claimToken,adapter:row.adapter,attempt:row.claim_attempts}:undefined;
  });
}
export async function releaseScanningSourceClaim(db:DiscoveryDatabase,claim:ScanningSourceClaim){
  await db.query('DELETE FROM rockdev.scanning_source_staged_features WHERE snapshot_id=$1 AND claim_token=$2',[claim.snapshotId,claim.claimToken]);
  await db.query(`UPDATE rockdev.scanning_source_snapshots SET claim_token=NULL,claim_until=NULL,claim_attempts=greatest(0,claim_attempts-1)
    WHERE id=$1 AND state='PENDING' AND claim_token=$2`,[claim.snapshotId,claim.claimToken]);
}
type SnapshotRow={source_id:string;state:string;claim_token:string|null;claim_current:boolean};
function checkSourceClaim(snapshot:SnapshotRow,token:string|undefined){
  if(snapshot.claim_token!==null&&(snapshot.claim_token!==token||!snapshot.claim_current)||snapshot.claim_token===null&&token!==undefined)
    discoveryFail('scanning_source_claim_conflict','This refresh is owned by another worker or its claim expired');
}

export async function completeScanningSourceRefresh(pool:DatabasePool,actor:string,raw:unknown){
  const request=ScanningSourceRefreshCompleteRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  if(JSON.stringify(request.features).length>64*1024**2)discoveryFail('scanning_source_snapshot_bound','Source snapshot exceeds 64 MiB');
  return discoveryTransaction(pool,async db=>{
    await db.query('SET LOCAL statement_timeout=120000');
    await queueLock(db);const prior=await retained(db,request.requestId,sha);if(prior)return prior;
    const snapshot=(await db.query<SnapshotRow>(
      'SELECT source_id,state,claim_token,claim_until>clock_timestamp() claim_current FROM rockdev.scanning_source_snapshots WHERE id=$1 FOR UPDATE',[request.snapshotId])).rows[0];
    if(!snapshot)discoveryFail('scanning_source_snapshot_missing','Choose a pending source refresh');
    if(snapshot.state!=='PENDING')discoveryFail('scanning_source_snapshot_terminal','This source refresh is already complete');
    checkSourceClaim(snapshot,request.claimToken);
    const count=request.staged?.featureCount??request.features.length;
    if(request.staged)await verifyStagedSource(db,{snapshotId:request.snapshotId,claimToken:request.claimToken!},request.staged);
    const inserted=await db.query(`WITH input AS (
      SELECT item FROM jsonb_array_elements($2::jsonb) item WHERE NOT $4
      UNION ALL SELECT packet FROM rockdev.scanning_source_staged_features WHERE snapshot_id=$1 AND claim_token=$3 AND $4
    ), normalized AS (
      SELECT item,ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(item->'geometry'),4326)) geometry FROM input
    ) INSERT INTO rockdev.scanning_source_features(snapshot_id,feature_key,name,properties,geometry)
      SELECT $1,item->>'id',item->>'name',coalesce(item->'properties','{}'),
        CASE WHEN GeometryType(geometry)='POINT' THEN geometry ELSE ST_Multi(ST_CollectionExtract(geometry,3)) END
      FROM normalized WHERE NOT ST_IsEmpty(geometry) AND (GeometryType(geometry)='POINT' OR NOT ST_IsEmpty(ST_CollectionExtract(geometry,3)))`,
      [request.snapshotId,JSON.stringify(request.features),request.claimToken??null,Boolean(request.staged)]);
    if(inserted.rowCount!==count)discoveryFail('scanning_source_geometry','Every source feature must contain a non-empty polygon or point');
    // Build small indexed display pieces, while retaining complete exact geometry.
    await db.query(`INSERT INTO rockdev.overlay_feature_parts(snapshot_id,feature_key,part,geometry)
      SELECT f.snapshot_id,f.feature_key,row_number() OVER(PARTITION BY f.feature_key)::int,p.geometry
      FROM rockdev.scanning_source_features f CROSS JOIN LATERAL
        ST_Subdivide(ST_Transform(ST_Intersection(f.geometry,ST_MakeEnvelope(-180,-85,180,85,4326)),3857),256) p(geometry)
      WHERE f.snapshot_id=$1 AND NOT ST_IsEmpty(p.geometry)`,[request.snapshotId]);
    await db.query(`UPDATE rockdev.scanning_source_snapshots SET state='COMPLETE',acquired_at=$2,completed_at=clock_timestamp(),
      sha256=$3,source_version=$4,feature_count=$5,acquisition=$6,normalized_sha256=$7 WHERE id=$1`,
      [request.snapshotId,request.acquiredAt,request.sha256,request.sourceVersion,count,JSON.stringify(request.acquisition),request.staged?.normalizedSha256??discoveryDigest(request.features)]);
    await db.query(`UPDATE rockdev.scanning_source_packages p SET active_snapshot_id=$2,last_complete_at=clock_timestamp(),
      next_refresh_at=clock_timestamp()+make_interval(days=>p.refresh_days),updated_at=clock_timestamp()
      WHERE p.id=$1 AND p.revision=(SELECT source_revision FROM rockdev.scanning_source_snapshots WHERE id=$2)
        AND (p.active_snapshot_id IS NULL OR
        (SELECT created_at FROM rockdev.scanning_source_snapshots WHERE id=p.active_snapshot_id)
          <=(SELECT created_at FROM rockdev.scanning_source_snapshots WHERE id=$2))`,[snapshot.source_id,request.snapshotId]);
    await db.query('DELETE FROM rockdev.scanning_source_staged_features WHERE snapshot_id=$1',[request.snapshotId]);
    const response={snapshotId:request.snapshotId,sourceId:snapshot.source_id,state:'COMPLETE',featureCount:count};
    await record(db,request.requestId,null,actor,'SOURCE_REFRESH_COMPLETE',sha,response);return response;
  });
}

export async function failScanningSourceRefresh(pool:DatabasePool,actor:string,raw:unknown){
  const request=ScanningSourceRefreshFailRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async db=>{
    await queueLock(db);const prior=await retained(db,request.requestId,sha);if(prior)return prior;
    const snapshot=(await db.query<SnapshotRow>(
      'SELECT source_id,state,claim_token,claim_until>clock_timestamp() claim_current FROM rockdev.scanning_source_snapshots WHERE id=$1 FOR UPDATE',[request.snapshotId])).rows[0];
    if(!snapshot)discoveryFail('scanning_source_snapshot_missing','Choose a pending source refresh');
    if(snapshot.state!=='PENDING')discoveryFail('scanning_source_snapshot_terminal','This source refresh is already complete');
    checkSourceClaim(snapshot,request.claimToken);
    await db.query(`UPDATE rockdev.scanning_source_snapshots SET state='FAILED',completed_at=clock_timestamp(),failure=$2 WHERE id=$1`,
      [request.snapshotId,request.failure]);
    await db.query('DELETE FROM rockdev.scanning_source_staged_features WHERE snapshot_id=$1',[request.snapshotId]);
    // The active complete snapshot is deliberately untouched.
    await db.query(`UPDATE rockdev.scanning_source_packages SET next_refresh_at=clock_timestamp()+interval '1 day',updated_at=clock_timestamp()
      WHERE id=$1 AND revision=(SELECT source_revision FROM rockdev.scanning_source_snapshots WHERE id=$2)`,[snapshot.source_id,request.snapshotId]);
    const response={snapshotId:request.snapshotId,sourceId:snapshot.source_id,state:'FAILED',preservedActiveSnapshot:true};
    await record(db,request.requestId,null,actor,'SOURCE_REFRESH_FAILED',sha,response);return response;
  });
}

export async function scanningSourceFeatures(db:DiscoveryDatabase,raw:unknown){
  const query=z.object({snapshotId:z.string().uuid(),cursor:z.string().max(500).optional(),limit:z.coerce.number().int().min(1).max(500).default(100)}).strict().parse(raw);
  const snapshot=(await db.query(`SELECT id,source_id "sourceId",state,acquired_at "acquiredAt",completed_at "completedAt",sha256,
    source_version "sourceVersion",feature_count::int "featureCount",failure,source_revision::int "sourceRevision",adapter,
    acquisition,normalized_sha256 "normalizedSha256" FROM rockdev.scanning_source_snapshots WHERE id=$1`,[query.snapshotId])).rows[0];
  if(!snapshot)discoveryFail('scanning_source_snapshot_missing','Choose an existing source snapshot');
  const rows=(await db.query(`SELECT feature_key key,name,properties FROM rockdev.scanning_source_features
    WHERE snapshot_id=$1 AND ($2::text IS NULL OR feature_key>$2) ORDER BY feature_key LIMIT $3`,[query.snapshotId,query.cursor??null,query.limit+1])).rows;
  const more=rows.length>query.limit,items=rows.slice(0,query.limit);
  return ScanningSourceFeatureListSchema.parse({schemaVersion:1,snapshot:{...snapshot,
    acquiredAt:snapshot.acquiredAt.toISOString(),completedAt:snapshot.completedAt?.toISOString()??null},items,nextCursor:more?items.at(-1)!.key:null});
}

async function selection(db:DiscoveryDatabase,id:string,lock=false):Promise<SelectionRow>{
  const row=(await db.query<SelectionRow>(`SELECT * FROM rockdev.scanning_selections WHERE id=$1${lock?' FOR UPDATE':''}`,[id])).rows[0];
  if(!row)discoveryFail('scanning_selection_missing','Choose an existing manual selection');return row;
}
async function selectionView(db:DiscoveryDatabase,id:string):Promise<ScanningSelection>{
  const row=(await db.query(`SELECT s.*,
    (SELECT count(*)::int FROM rockdev.scanning_selection_cells c WHERE c.selection_id=s.id) cell_count,
    (SELECT count(*)::int FROM rockdev.scanning_selection_sources source WHERE source.selection_id=s.id) source_count,
    (SELECT count(*)::int FROM rockdev.scanning_selection_source_features feature WHERE feature.selection_id=s.id) feature_count,
    (SELECT count(*)::int FROM rockdev.scanning_selection_batches link JOIN rockdev.scanning_manual_cells cell ON cell.request_id=link.batch_id
      WHERE link.selection_id=s.id AND (link.active OR (s.state='COMPLETED' AND link.batch_id=s.id))
        AND cell.state IN ('SCANNED','SKIPPED','UNAVAILABLE')) resolved_count,
    (SELECT count(*)::int FROM rockdev.scanning_selection_batches link JOIN rockdev.scanning_manual_cells cell ON cell.request_id=link.batch_id
      WHERE link.selection_id=s.id AND link.active) prepared_count,
    EXISTS(SELECT 1 FROM rockdev.scanning_selection_batches link WHERE link.selection_id=s.id AND link.active AND NOT link.prepared) preparing,
    (SELECT batch_id FROM rockdev.scanning_selection_batches link WHERE link.selection_id=s.id AND link.active) active_batch_id
    FROM rockdev.scanning_selections s WHERE s.id=$1`,[id])).rows[0];
  if(!row)discoveryFail('scanning_selection_missing','Choose an existing manual selection');
  return ScanningSelectionSchema.parse({id:row.id,name:row.name,kind:row.kind,state:row.state,
    filters:{geology:row.geology_filter,settlements:row.settlement_filter},pauseAfterCompletion:row.pause_after_completion,
    revision:Number(row.revision),queuePosition:row.queue_position===null?null:Number(row.queue_position),
    cellCount:row.cell_count,resolvedCount:row.state==='COMPLETED'?row.cell_count:(row.resolved_count??0),sourceCount:row.source_count,featureCount:row.feature_count,
    preparedCount:row.prepared_count??0,preparing:row.preparing,
    createdAt:row.created_at.toISOString(),updatedAt:row.updated_at.toISOString(),completedAt:row.completed_at?.toISOString()??null,
    activeBatchId:row.active_batch_id??null});
}

export async function listScanningSelections(db:DiscoveryDatabase,raw:unknown){
  const query=z.object({cursor:z.string().uuid().optional(),limit:z.coerce.number().int().min(1).max(200).default(50),
    state:z.enum(['DRAFT','QUEUED','PAUSED','CANCELLED','COMPLETED']).optional()}).strict().parse(raw);
  const control=(await db.query<{queue_generation:string;paused:boolean}>('SELECT queue_generation,paused FROM rockdev.scanning_selection_control')).rows[0]!;
  const ids=(await db.query<{id:string}>(`WITH ordered AS (
    SELECT id,state,CASE WHEN state IN ('QUEUED','PAUSED') THEN 0 WHEN state='DRAFT' THEN 1 ELSE 2 END section,
      CASE kind WHEN 'FRESH' THEN 0 ELSE 1 END precedence,coalesce(queue_position,2147483647) position
    FROM rockdev.scanning_selections)
    SELECT id FROM ordered WHERE ($1::uuid IS NULL OR (section,precedence,position,id)>
      (SELECT section,precedence,position,id FROM ordered WHERE id=$1))
    AND ($2::text IS NULL OR state=$2) ORDER BY section,precedence,position,id LIMIT $3`,[query.cursor??null,query.state??null,query.limit+1])).rows;
  const more=ids.length>query.limit,shown=ids.slice(0,query.limit),items=[];
  for(const row of shown)items.push(await selectionView(db,row.id));
  return ScanningSelectionListSchema.parse({schemaVersion:2,queueGeneration:Number(control.queue_generation),queuePaused:control.paused,
    items,nextCursor:more?shown.at(-1)!.id:null});
}

async function audit(db:DiscoveryDatabase,row:SelectionRow,actor:string,action:string,detail:unknown){
  await db.query(`INSERT INTO rockdev.scanning_selection_audit(selection_id,revision,actor_user_id,action,detail)
    VALUES($1,$2,$3,$4,$5)`,[row.id,Number(row.revision)+1,actor,action,JSON.stringify(detail)]);
  await db.query('UPDATE rockdev.scanning_selections SET revision=revision+1,updated_at=clock_timestamp() WHERE id=$1',[row.id]);
  row.revision=String(Number(row.revision)+1);
}
async function retireBatch(db:DiscoveryDatabase,selectionId:string){
  const prior=(await db.query<{batch_id:string}>(`UPDATE rockdev.scanning_selection_batches SET active=false
    WHERE selection_id=$1 AND active RETURNING batch_id`,[selectionId])).rows[0];
  if(prior)await db.query('UPDATE rockdev.scanning_manual_progress SET completed_at=coalesce(completed_at,clock_timestamp()) WHERE request_id=$1',[prior.batch_id]);
}
async function materializeBatch(db:DiscoveryDatabase,row:SelectionRow,actor:string){
  const total=Number((await db.query<{count:string}>('SELECT count(*) FROM rockdev.scanning_selection_cells WHERE selection_id=$1',[row.id])).rows[0]!.count);
  if(!total)discoveryFail('scanning_selection_empty','Add at least one mainland cell before queueing');
  await retireBatch(db,row.id);
  const batchId=randomUUID(),inputs=await captureScanningInputs(db,['LIDAR']);
  const batchSha=discoveryDigest({selectionId:row.id,revision:Number(row.revision),inputs});
  await db.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,pause_after_completion,inputs)
    VALUES($1,$2,$3,$4,$5)`,[batchId,actor,batchSha,row.pause_after_completion,JSON.stringify(inputs)]);
  await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[batchId]);
  await db.query(`UPDATE rockdev.scanning_manual_order SET follows_default=false,after_stage_id=NULL,position=$2 WHERE request_id=$1`,
    [batchId,Number(row.queue_position??0)]);
  await db.query('INSERT INTO rockdev.scanning_selection_batches(selection_id,batch_id,active,prepared,selection_revision) VALUES($1,$2,true,false,$3)',
    [row.id,batchId,Number(row.revision)]);
  if(row.kind==='FRESH')await db.query(`INSERT INTO rockdev.scanning_selected_cell_lineage(cell_x,cell_y,first_selection_id,origin)
    SELECT cell_x,cell_y,$1,'MANUAL' FROM rockdev.scanning_selection_cells WHERE selection_id=$1
    ON CONFLICT(cell_x,cell_y) DO NOTHING`,[row.id]);
  return batchId;
}

/** Unbounded selection size does not mean an unbounded request transaction.
 * Prepare immutable masks in bounded pages before the queue may admit a batch. */
export async function prepareScanningSelectionBatch(db:DiscoveryDatabase,limit=64){
  await scanningLock(db);
  const obsolete=(await db.query<{selection_id:string;batch_id:string}>(`SELECT link.selection_id,link.batch_id
    FROM rockdev.scanning_selection_batches link JOIN rockdev.scanning_manual_batches b ON b.id=link.batch_id
    JOIN rockdev.scanning_selections s ON s.id=link.selection_id
    WHERE link.active AND s.state IN ('QUEUED','PAUSED') AND (b.inputs->>'engine' IS DISTINCT FROM 'POINT_CLOUD_V1'
      OR b.inputs#>>'{configuration,coverageVersion}' IS DISTINCT FROM 'native-point-coverage-v1'
      OR b.inputs#>>'{configuration,scannerRevision}' IS DISTINCT FROM rockdev.discovery_current_scanner_revision())
      AND EXISTS(SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1')
    ORDER BY s.queue_position,s.id LIMIT 1 FOR UPDATE OF link`)).rows[0];
  if(obsolete){
    const current=await selection(db,obsolete.selection_id,true);
    const replacement=await materializeBatch(db,current,current.actor_user_id);
    // Completed evidence remains byte-for-byte unchanged. New masks are issued
    // only for outstanding cells, and the old batch remains in the audit trail.
    await db.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask,state,reason,detail)
      SELECT $1,cell_x,cell_y,mask,state,reason,detail||jsonb_build_object('preservedFromBatch',$2::text)
      FROM rockdev.scanning_manual_cells WHERE request_id=$2::uuid AND state IN ('SCANNED','SKIPPED','UNAVAILABLE')`,[replacement,obsolete.batch_id]);
  }
  const next=(await db.query<{selection_id:string;batch_id:string;inputs:unknown}>(`SELECT link.selection_id,link.batch_id,b.inputs
    FROM rockdev.scanning_selection_batches link JOIN rockdev.scanning_selections s ON s.id=link.selection_id
    JOIN rockdev.scanning_manual_batches b ON b.id=link.batch_id WHERE link.active AND NOT link.prepared
    ORDER BY CASE s.kind WHEN 'FRESH' THEN 0 ELSE 1 END,s.queue_position,s.id LIMIT 1 FOR UPDATE OF link`)).rows[0];
  if(!next)return 0;
  const inputs=readScanningInputs(next.inputs);
  const page=await db.query<{cell_x:number;cell_y:number;raw:unknown}>(`WITH page AS MATERIALIZED (
    SELECT cell.cell_x,cell.cell_y FROM rockdev.scanning_selection_cells cell WHERE cell.selection_id=$1
      AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m WHERE m.request_id=$5 AND m.cell_x=cell.cell_x AND m.cell_y=cell.cell_y)
    ORDER BY cell.cell_x,cell.cell_y LIMIT $6)
    SELECT cell.cell_x,cell.cell_y,rockdev.discovery_policy_mask(
      jsonb_build_array(cell.cell_x*512,cell.cell_y*512,(cell.cell_x+1)*512,(cell.cell_y+1)*512),3763,256,
      $2::text[],$3::text,$4::uuid${inputs.engine==='POINT_CLOUD_V1'?',$7::text':''}) raw
    FROM page cell`,
    [next.selection_id,inputs.geologySnapshotIds,inputs.settlementSnapshotId,inputs.mainlandBoundaryId,next.batch_id,Math.min(256,Math.max(1,limit)),...(inputs.engine==='POINT_CLOUD_V1'?[inputs.waterSnapshotId]:[])]);
  const masks=page.rows.map(({cell_x,cell_y,raw})=>{
    if(JSON.stringify(raw).length>2_000_000)discoveryFail('mask_size','Exclusion mask exceeds the bounded preparation size; simplify the source in a new release');
    return {cell_x,cell_y,mask:ScanPolicyMaskSchema.parse({...raw as object,sha256:discoveryDigest(raw)})};
  });
  await db.query(`WITH inserted AS (INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask)
    SELECT $1,cell_x,cell_y,mask FROM jsonb_to_recordset($2::jsonb) m(cell_x int,cell_y int,mask jsonb) RETURNING cell_x,cell_y)
    INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y) SELECT cell_x,cell_y FROM inserted ON CONFLICT DO NOTHING`,
    [next.batch_id,JSON.stringify(masks)]);
  await db.query(`UPDATE rockdev.scanning_selection_batches link SET prepared=true WHERE link.batch_id=$1 AND NOT EXISTS(
    SELECT 1 FROM rockdev.scanning_selection_cells c WHERE c.selection_id=link.selection_id AND NOT EXISTS(
      SELECT 1 FROM rockdev.scanning_manual_cells m WHERE m.request_id=link.batch_id AND m.cell_x=c.cell_x AND m.cell_y=c.cell_y))`,[next.batch_id]);
  return masks.length;
}

async function insertCells(db:DiscoveryDatabase,row:SelectionRow,cells:{x:number;y:number}[],origin:'FREE'|'GEOMETRY'|'SOURCE'){
  if(new Set(cells.map(cell=>`${cell.x}:${cell.y}`)).size!==cells.length)discoveryFail('scan_cells_duplicate','Select each cell once per command');
  const result=await db.query(`WITH requested AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS cell(x integer,y integer)),
    land AS MATERIALIZED (SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1)
    INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin)
    SELECT $1,cell.x,cell.y,$3 FROM requested cell,land
    WHERE EXISTS(SELECT 1 FROM rockdev.scanning_mainland_fragments f WHERE f.boundary_id=land.id
      AND f.geometry && ST_MakeEnvelope(cell.x*512,cell.y*512,(cell.x+1)*512,(cell.y+1)*512,3763)
      AND ST_Relate(ST_MakeEnvelope(cell.x*512,cell.y*512,(cell.x+1)*512,(cell.y+1)*512,3763),f.geometry,'T********'))
      AND ($4='FRESH' OR EXISTS(SELECT 1 FROM rockdev.scanning_selected_cell_lineage lineage WHERE lineage.cell_x=cell.x AND lineage.cell_y=cell.y))
    ON CONFLICT DO NOTHING`,[row.id,JSON.stringify(cells),origin,row.kind]);
  return result.rowCount;
}
async function insertGeometry(db:DiscoveryDatabase,row:SelectionRow,geometry:unknown){
  const result=await db.query(`WITH requested AS MATERIALIZED (
      SELECT ST_Transform(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($2),4326)),3),3763) geometry
    ),${mainlandSelectionCellCtes}
    INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin)
    SELECT $1,cell.cell_x,cell.cell_y,'GEOMETRY' FROM cells cell
      WHERE ($3='FRESH' OR EXISTS(SELECT 1 FROM rockdev.scanning_selected_cell_lineage lineage
        WHERE lineage.cell_x=cell.cell_x AND lineage.cell_y=cell.cell_y)) ON CONFLICT DO NOTHING`,
    [row.id,JSON.stringify(geometry),row.kind]);
  return result.rowCount;
}
async function insertSource(db:DiscoveryDatabase,row:SelectionRow,snapshotId:string,featureIds:string[]|undefined){
  const snapshot=(await db.query<{state:string;allowed:boolean}>(`SELECT s.state,p.enabled AND coalesce(o.publication_allowed,true) allowed
    FROM rockdev.scanning_source_snapshots s JOIN rockdev.scanning_source_packages p ON p.id=s.source_id
    LEFT JOIN rockdev.overlay_sources o ON o.source_id=p.id WHERE s.id=$1`,[snapshotId])).rows[0];
  if(snapshot?.state!=='COMPLETE')discoveryFail('scanning_source_snapshot_incomplete','Choose a complete source snapshot');
  if(!snapshot.allowed)discoveryFail('overlay_object_unavailable','The retained dataset is unavailable or its publication is restricted');
  if((await db.query(`SELECT 1 FROM rockdev.scanning_source_features WHERE snapshot_id=$1
    AND ($2::text[] IS NULL OR feature_key=ANY($2)) AND ST_Dimension(geometry)<>2 LIMIT 1`,[snapshotId,featureIds??null])).rowCount)
    discoveryFail('scanning_source_not_polygon','Only polygon objects can select scan cells');
  if(featureIds&&new Set(featureIds).size!==featureIds.length)discoveryFail('scanning_source_features_duplicate','Choose each source feature once');
  await db.query(`INSERT INTO rockdev.scanning_selection_sources(selection_id,snapshot_id,whole_dataset) VALUES($1,$2,$3)
    ON CONFLICT(selection_id,snapshot_id) DO UPDATE SET whole_dataset=rockdev.scanning_selection_sources.whole_dataset OR excluded.whole_dataset`,
    [row.id,snapshotId,!featureIds]);
  if(featureIds) {
    const available=Number((await db.query<{count:string}>(`SELECT count(*) FROM rockdev.scanning_source_features
      WHERE snapshot_id=$1 AND feature_key=ANY($2::text[])`,[snapshotId,featureIds])).rows[0]!.count);
    if(available!==featureIds.length)discoveryFail('scanning_source_feature_missing','One or more named source features do not exist');
    const inserted=await db.query(`INSERT INTO rockdev.scanning_selection_source_features(selection_id,snapshot_id,feature_key)
      SELECT $1,$2,feature_key FROM rockdev.scanning_source_features WHERE snapshot_id=$2 AND feature_key=ANY($3::text[])
      ON CONFLICT DO NOTHING`,[row.id,snapshotId,featureIds]);
    void inserted;
  }
  const result=await db.query(`WITH requested AS MATERIALIZED (
      SELECT ST_Transform(geometry,3763) geometry FROM rockdev.scanning_source_features
      WHERE snapshot_id=$2 AND ($3::text[] IS NULL OR feature_key=ANY($3))
    ),${mainlandSelectionCellCtes}
    INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin)
    SELECT $1,cell.cell_x,cell.cell_y,'SOURCE' FROM cells cell
      WHERE ($4='FRESH' OR EXISTS(SELECT 1 FROM rockdev.scanning_selected_cell_lineage lineage
        WHERE lineage.cell_x=cell.cell_x AND lineage.cell_y=cell.cell_y)) ON CONFLICT DO NOTHING`,
    [row.id,snapshotId,featureIds??null,row.kind]);
  return result.rowCount;
}

export async function commandScanningSelection(pool:DatabasePool,actor:string,raw:unknown){
  const request=ScanningSelectionCommandSchema.parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async db=>{
    const control=await queueLock(db);const prior=await retained(db,request.requestId,sha);if(prior)return prior;
    if(request.action==='CREATE'){
      if((await db.query('SELECT 1 FROM rockdev.scanning_selections WHERE id=$1',[request.selectionId])).rowCount)
        discoveryFail('scanning_selection_exists','This selection ID already exists');
      await db.query(`INSERT INTO rockdev.scanning_selections(id,actor_user_id,name,kind,state,geology_filter,settlement_filter,pause_after_completion)
        VALUES($1,$2,$3,$4,'DRAFT',$5,$6,$7)`,[request.selectionId,actor,request.name,request.kind,request.filters.geology,
        request.filters.settlements,request.pauseAfterCompletion]);
      await db.query(`INSERT INTO rockdev.scanning_selection_audit(selection_id,revision,actor_user_id,action,detail)
        VALUES($1,1,$2,'CREATE',$3)`,[request.selectionId,actor,JSON.stringify(request)]);
      await db.query('UPDATE rockdev.scanning_selection_control SET queue_generation=queue_generation+1,updated_at=clock_timestamp()');
      const response=ScanningSelectionMutationResponseSchema.parse({selection:await selectionView(db,request.selectionId),queueGeneration:Number(control.queue_generation)+1});
      await record(db,request.requestId,request.selectionId,actor,request.action,sha,response);return response;
    }
    const row=await selection(db,request.selectionId,true);
    if(Number(row.revision)!==request.expectedRevision)discoveryFail('scanning_selection_revision_conflict','The selection changed; refresh before saving');
    if(['CANCELLED','COMPLETED'].includes(row.state))discoveryFail('scanning_selection_terminal','Completed and cancelled selections are retained as history');
    let rebuild=false,detail:unknown=request;
    switch(request.action){
      case 'UPDATE': {
        const nextFilters=request.filters??{geology:row.geology_filter,settlements:row.settlement_filter};
        rebuild=row.state!=='DRAFT'&&(nextFilters.geology!==row.geology_filter||nextFilters.settlements!==row.settlement_filter
          ||request.pauseAfterCompletion!==undefined&&request.pauseAfterCompletion!==row.pause_after_completion);
        await db.query(`UPDATE rockdev.scanning_selections SET name=coalesce($2,name),geology_filter=$3,settlement_filter=$4,
          pause_after_completion=coalesce($5,pause_after_completion) WHERE id=$1`,[row.id,request.name??null,nextFilters.geology,nextFilters.settlements,
          request.pauseAfterCompletion??null]);
        row.geology_filter=nextFilters.geology;row.settlement_filter=nextFilters.settlements;
        if(request.name!==undefined)row.name=request.name;if(request.pauseAfterCompletion!==undefined)row.pause_after_completion=request.pauseAfterCompletion;
        break;
      }
      case 'ADD_CELLS': detail={...request,added:await insertCells(db,row,request.cells,'FREE')};rebuild=row.state!=='DRAFT';break;
      case 'REPLACE_CELLS': {
        if(request.name!==undefined)row.name=request.name;
        if(request.filters){row.geology_filter=request.filters.geology;row.settlement_filter=request.filters.settlements;}
        if(request.pauseAfterCompletion!==undefined)row.pause_after_completion=request.pauseAfterCompletion;
        await db.query(`UPDATE rockdev.scanning_selections SET name=$2,geology_filter=$3,settlement_filter=$4,pause_after_completion=$5 WHERE id=$1`,
          [row.id,row.name,row.geology_filter,row.settlement_filter,row.pause_after_completion]);
        await db.query('DELETE FROM rockdev.scanning_selection_cells WHERE selection_id=$1',[row.id]);
        detail={...request,added:request.cells.length?await insertCells(db,row,request.cells,'FREE'):0};rebuild=row.state!=='DRAFT';break;
      }
      case 'REMOVE_CELLS': {
        const removed=await db.query(`DELETE FROM rockdev.scanning_selection_cells cell USING jsonb_to_recordset($2::jsonb) chosen(x int,y int)
          WHERE cell.selection_id=$1 AND cell.cell_x=chosen.x AND cell.cell_y=chosen.y`,[row.id,JSON.stringify(request.cells)]);
        detail={...request,removed:removed.rowCount};rebuild=row.state!=='DRAFT';break;
      }
      case 'ADD_GEOMETRY': detail={...request,added:await insertGeometry(db,row,request.geometry)};rebuild=row.state!=='DRAFT';break;
      case 'ADD_SOURCE': detail={...request,added:await insertSource(db,row,request.snapshotId,request.featureIds)};rebuild=row.state!=='DRAFT';break;
      case 'ADD_OBJECTS': {
        if(row.state!=='DRAFT')discoveryFail('overlay_selection_not_draft','Add objects to a draft before queueing');
        const objects=await resolveOverlayObjects(db,request.objects,true);
        for(const object of objects){
          const ref=object.detail.ref;
          await db.query(`INSERT INTO rockdev.scanning_selection_objects(selection_id,reference_sha256,reference,name,geometry_sha256)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[row.id,discoveryDigest(ref),JSON.stringify(ref),object.detail.name,object.detail.geometrySha256]);
          if(ref.kind==='SOURCE'){
            await db.query(`INSERT INTO rockdev.scanning_selection_sources(selection_id,snapshot_id,whole_dataset)
              VALUES($1,$2,false) ON CONFLICT DO NOTHING`,[row.id,ref.snapshotId]);
            await db.query(`INSERT INTO rockdev.scanning_selection_source_features(selection_id,snapshot_id,feature_key)
              VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[row.id,ref.snapshotId,ref.featureId]);
          }
        }
        const added=await db.query(`WITH ${overlayRequestedCells}
          INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin)
          SELECT $2,cell_x,cell_y,'SOURCE' FROM cells WHERE $3='FRESH' OR EXISTS(
            SELECT 1 FROM rockdev.scanning_selected_cell_lineage l WHERE l.cell_x=cells.cell_x AND l.cell_y=cells.cell_y)
          ON CONFLICT DO NOTHING`,[JSON.stringify(objects.map(o=>o.geometry.toString('hex'))),row.id,row.kind]);
        detail={...request,added:added.rowCount,objects:objects.map(o=>({ref:o.detail.ref,name:o.detail.name,geometrySha256:o.detail.geometrySha256}))};break;
      }
      case 'REMOVE_SOURCE':
        await db.query('DELETE FROM rockdev.scanning_selection_source_features WHERE selection_id=$1 AND snapshot_id=$2',[row.id,request.snapshotId]);
        await db.query('DELETE FROM rockdev.scanning_selection_sources WHERE selection_id=$1 AND snapshot_id=$2',[row.id,request.snapshotId]);
        // Materialized cells intentionally remain so a source refresh/removal
        // cannot silently enlarge or shrink a reviewed selection.
        break;
      case 'QUEUE':
        if(row.state!=='DRAFT')discoveryFail('scanning_selection_state','Only a draft selection can be queued');
        row.queue_position=String(Number((await db.query<{position:string}>(
          `SELECT coalesce(max(queue_position),-1)+1 position FROM rockdev.scanning_selections WHERE state IN ('QUEUED','PAUSED')`)).rows[0]!.position));
        row.state='QUEUED';
        await db.query(`UPDATE rockdev.scanning_selections SET state='QUEUED',queue_position=$2 WHERE id=$1`,[row.id,row.queue_position]);break;
      case 'PAUSE':
        if(row.state!=='QUEUED')discoveryFail('scanning_selection_state','Only a queued selection can be paused');
        row.state='PAUSED';await db.query("UPDATE rockdev.scanning_selections SET state='PAUSED' WHERE id=$1",[row.id]);break;
      case 'RESUME':
        if(row.state!=='PAUSED')discoveryFail('scanning_selection_state','Only a paused selection can be resumed');
        row.state='QUEUED';await db.query("UPDATE rockdev.scanning_selections SET state='QUEUED' WHERE id=$1",[row.id]);break;
      case 'CANCEL':
        await retireBatch(db,row.id);row.state='CANCELLED';row.queue_position=null;
        await db.query("UPDATE rockdev.scanning_selections SET state='CANCELLED',queue_position=NULL WHERE id=$1",[row.id]);break;
    }
    await audit(db,row,actor,request.action,detail);
    if(request.action==='QUEUE'||rebuild)await materializeBatch(db,row,actor);
    await db.query('UPDATE rockdev.scanning_selection_control SET queue_generation=queue_generation+1,updated_at=clock_timestamp()');
    await reconcileScanningProgress(db);
    control.queue_generation=(await db.query<{queue_generation:string}>('SELECT queue_generation FROM rockdev.scanning_selection_control')).rows[0]!.queue_generation;
    const response=ScanningSelectionMutationResponseSchema.parse({selection:await selectionView(db,row.id),queueGeneration:Number(control.queue_generation)});
    await record(db,request.requestId,row.id,actor,request.action,sha,response);return response;
  });
}

export async function orderScanningSelections(pool:DatabasePool,actor:string,raw:unknown){
  const request=ScanningSelectionOrderRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async db=>{
    const control=await queueLock(db),prior=await retained(db,request.requestId,sha);if(prior)return prior;
    if(Number(control.queue_generation)!==request.expectedGeneration)discoveryFail('scanning_selection_queue_conflict','The queue changed; refresh before reordering');
    const queued=(await db.query<{id:string}>(`SELECT id FROM rockdev.scanning_selections WHERE state IN ('QUEUED','PAUSED') ORDER BY id FOR UPDATE`)).rows;
    if(queued.length!==request.selectionIds.length||queued.some(row=>!request.selectionIds.includes(row.id)))
      discoveryFail('scanning_selection_queue_conflict','Include every queued or paused selection once');
    for(const [position,id] of request.selectionIds.entries()){
      const row=await selection(db,id,true);await db.query('UPDATE rockdev.scanning_selections SET queue_position=$2 WHERE id=$1',[id,position]);
      await audit(db,row,actor,'REORDER',{requestId:request.requestId,position});
      await db.query(`UPDATE rockdev.scanning_manual_order legacy SET position=$2 FROM rockdev.scanning_selection_batches link
        WHERE link.selection_id=$1 AND link.active AND legacy.request_id=link.batch_id`,[id,position]);
    }
    const generation=Number(control.queue_generation)+1;
    await db.query('UPDATE rockdev.scanning_selection_control SET queue_generation=$1,updated_at=clock_timestamp()',[generation]);
    const response={queueGeneration:generation,selectionIds:request.selectionIds};
    await record(db,request.requestId,null,actor,'REORDER',sha,response);return response;
  });
}

export async function controlScanningSelectionQueue(pool:DatabasePool,actor:string,raw:unknown){
  const request=ScanningSelectionQueueControlRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async db=>{
    const control=await queueLock(db),prior=await retained(db,request.requestId,sha);if(prior)return prior;
    if(Number(control.queue_generation)!==request.expectedGeneration)discoveryFail('scanning_selection_queue_conflict','The queue changed; refresh before changing its pause state');
    const generation=Number(control.queue_generation)+1;
    await db.query('UPDATE rockdev.scanning_selection_control SET paused=$1,queue_generation=$2,updated_at=clock_timestamp()',[request.paused,generation]);
    const response={queueGeneration:generation,paused:request.paused};
    await record(db,request.requestId,null,actor,'QUEUE_CONTROL',sha,response);return response;
  });
}

export async function scanningSelectionCells(db:DiscoveryDatabase,raw:unknown){
  const query=z.object({selectionId:z.string().uuid(),cursor:z.string().regex(/^-?\d+:-?\d+$/u).optional(),
    limit:z.coerce.number().int().min(1).max(1000).default(250)}).strict().parse(raw);
  const row=await selection(db,query.selectionId),cursor=query.cursor?.split(':').map(Number) as [number,number]|undefined;
  const rows=(await db.query(`SELECT cell.cell_x x,cell.cell_y y,coalesce(manual.state,'DRAFT') state,
    ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(cell.cell_x*512,cell.cell_y*512,(cell.cell_x+1)*512,(cell.cell_y+1)*512,3763),4326))::jsonb geometry
    FROM rockdev.scanning_selection_cells cell LEFT JOIN rockdev.scanning_selection_batches link ON link.selection_id=cell.selection_id AND link.active
    LEFT JOIN rockdev.scanning_manual_cells manual ON manual.request_id=link.batch_id AND manual.cell_x=cell.cell_x AND manual.cell_y=cell.cell_y
    WHERE cell.selection_id=$1 AND ($2::int IS NULL OR (cell.cell_x,cell.cell_y)>($2,$3)) ORDER BY cell.cell_x,cell.cell_y LIMIT $4`,
    [row.id,cursor?.[0]??null,cursor?.[1]??null,query.limit+1])).rows;
  const total=Number((await db.query<{count:string}>('SELECT count(*) FROM rockdev.scanning_selection_cells WHERE selection_id=$1',[row.id])).rows[0]!.count);
  const more=rows.length>query.limit,items=rows.slice(0,query.limit),last=items.at(-1);
  return ScanningSelectionCellPageSchema.parse({schemaVersion:2,selectionId:row.id,revision:Number(row.revision),total,items,
    nextCursor:more?`${last.x}:${last.y}`:null});
}
