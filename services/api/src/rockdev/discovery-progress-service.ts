import type {PoolClient} from "pg";
import {DiscoveryCoverageQuerySchema,DiscoveryScanCoverageSchema,DiscoveryProgressSchema,DiscoveryProgressQuerySchema,discoveryCoverageStage,
  type DiscoveryScanCoverageProperties as DiscoveryCoverageProperties} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryAcquisitionsSql as acquisitions,discoveryDownloadProgress} from './discovery-download-progress.js';
import {budgetMapRead} from './map-read-budget.js';

const counts=(filter='true')=>`jsonb_build_object('total',count(*) FILTER(WHERE ${filter}),
  'completed',count(*) FILTER(WHERE ${filter} AND state='COMPLETED'),
  'skipped',count(*) FILTER(WHERE ${filter} AND state='SKIPPED'),'unavailable',count(*) FILTER(WHERE ${filter} AND state='NO_DATA'),
  'running',count(*) FILTER(WHERE ${filter} AND running),
  'queued',count(*) FILTER(WHERE ${filter} AND state IN ('QUEUED','RUNNING') AND NOT running AND NOT retrying),
  'retrying',count(*) FILTER(WHERE ${filter} AND retrying AND NOT running))`;
const jobs=`SELECT j.*,p.paused,binding.revision_id scanner_revision,(j.state='RUNNING' AND j.lease_until>clock_timestamp() AND (NOT p.paused OR j.kind IN ('PUBLISH_MAP_LAYERS','REFRESH_PRIORITIES'))) running,
  (j.failure_code IS NOT NULL AND j.state IN ('QUEUED','RUNNING')) retrying,
  CASE WHEN j.payload ? 'terrain' THEN 'LIDAR' WHEN j.payload ? 'imagery' THEN 'VISUAL' ELSE j.payload->>'modality' END modality
  FROM rockdev.discovery_jobs j JOIN rockdev.national_processing_control p USING(territory)
  LEFT JOIN rockdev.discovery_scan_revision_bindings binding ON binding.job_id=coalesce((j.payload->>'scanJobId')::uuid,j.id)
  WHERE j.territory='MAINLAND' AND j.state<>'CANCELLED' AND j.kind<>'PUBLISH_IMAGERY_OVERVIEW' AND rockdev.discovery_scanner_job_active(j)
    AND (j.state NOT IN ('QUEUED','RUNNING') OR (j.state='RUNNING' AND j.lease_until>clock_timestamp())
      OR rockdev.scanning_job_selected(j) OR (j.kind='PUBLISH_MAP_LAYERS' AND EXISTS(
        SELECT 1 FROM rockdev.discovery_jobs parent WHERE parent.id::text=j.payload->>'scanJobId'
          AND rockdev.scanning_publication_allowed(parent))))`;
const work=`SELECT j.id,j.kind,j.modality,j.scanner_revision "scannerRevision",(SELECT CASE WHEN admission.batch_id IS NOT NULL OR rockdev.discovery_manual_job(original)
    THEN jsonb_build_object('source','MANUAL','score',0,'reasons',jsonb_build_array('Explicit manual selection'),
      'requestedAt',coalesce(admission.created_at,rockdev.discovery_job_request_at(original)),'frozen',admission.batch_id IS NOT NULL)
    ELSE jsonb_build_object('source','AUTOMATIC','score',0,'reasons',jsonb_build_array('Historical work; no current selection admission'),
      'requestedAt',NULL,'frozen',true) END FROM rockdev.discovery_jobs original
    LEFT JOIN LATERAL(SELECT batch_id,created_at FROM rockdev.scanning_selection_admissions WHERE job_id=original.id ORDER BY id DESC LIMIT 1) admission ON true
    WHERE original.id=j.id) priority,CASE WHEN j.kind='PUBLISH_MAP_LAYERS' THEN CASE WHEN j.running THEN 'PUBLISHING' ELSE 'WAITING_PUBLICATION' END WHEN j.kind='REGISTER_SOURCE' THEN 'PREPARING'
  WHEN j.state='SKIPPED' THEN 'SKIPPED' WHEN j.state='NO_DATA' THEN 'NO_COVERAGE' WHEN j.state='COMPLETED' THEN 'SCANNED' WHEN j.running THEN 'SCANNING' ELSE 'QUEUED' END stage,
  CASE WHEN f.geometry IS NOT NULL THEN jsonb_build_array(ST_X(ST_PointOnSurface(f.geometry)),ST_Y(ST_PointOnSurface(f.geometry)))
    WHEN a.geometry IS NOT NULL THEN jsonb_build_array(ST_X(ST_PointOnSurface(a.geometry)),ST_Y(ST_PointOnSurface(a.geometry))) ELSE NULL END center,
  coalesce(j.finished_at,j.completed_at) "completedAt",CASE WHEN j.retrying THEN j.retry_after ELSE NULL END "retryAt",j.failure_code "failureCode",j.attempts,j.paused,
  (SELECT max(created_at) FROM rockdev.discovery_receipts r WHERE r.job_id=j.id AND NOT r.completed) "checkpointAt",
  jsonb_build_object('progress',CASE WHEN j.running THEN j.runtime_progress ELSE NULL END,'reportedAt',j.progress_at,
    'sourceId',src.source->>'sourceId','files',coalesce(files.names,'[]'::jsonb),'filesTruncated',coalesce(files.total,0)>16) activity
  FROM jobs j LEFT JOIN rockdev.discovery_scan_footprints f ON f.job_id=coalesce((j.payload->>'scanJobId')::uuid,j.id)
  LEFT JOIN rockdev.discovery_acquisition_footprints a ON a.cell_id::text=j.payload->>'cellId'
  LEFT JOIN LATERAL (SELECT coalesce(j.payload->'terrain'->'source',j.payload->'imagery'->'source',j.payload->'preparation'->'source') source) src ON true
  LEFT JOIN LATERAL (SELECT jsonb_agg(name ORDER BY ordinal) FILTER(WHERE ordinal<=16) names,count(*) total FROM (
    SELECT asset->>'fileName' name,ordinal FROM jsonb_array_elements(coalesce(src.source->'assets','[]'::jsonb)) WITH ORDINALITY v(asset,ordinal)
    UNION ALL SELECT item_id,ordinal+1 FROM rockdev.dgt_acquisition_inventory i JOIN rockdev.dgt_acquisition_jobs d ON d.preview_id=i.preview_id
      WHERE j.kind='REGISTER_SOURCE' AND d.id::text=j.payload->'receipt'->>'jobId'
  ) names) files ON true`;

function iso(value:unknown):unknown {
  if(value instanceof Date)return value.toISOString();
  if(Array.isArray(value))return value.map(iso);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,iso(v)]));
  return value;
}
export async function discoveryProgress(pool:DatabasePool,input:unknown={}) {
  const detailed=DiscoveryProgressQuerySchema.parse(input).detailContract==='7';
  const c=await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await c.query('SET LOCAL statement_timeout=8000');
    // Capture once in the same snapshot as the counts. A rollout resets current
    // progress even before its first admission; evidence remains in history.
    const scannerRevision=(await c.query('SELECT rockdev.discovery_current_scanner_revision() id')).rows[0]!.id as string|null;
    const current="kind='SCAN' AND scanner_revision=$1";
    const summary=(await c.query(`WITH jobs AS (${jobs}) SELECT ${counts(current)} scans,
      ${counts(current+" AND modality='LIDAR'")} lidar,${counts(current+" AND modality='VISUAL'")} imagery,
      rockdev.discovery_automatic_scanning() "automaticScanning",
      (SELECT paused FROM rockdev.national_processing_control WHERE territory='MAINLAND') paused,
      false "automaticProgressionPaused",
      (SELECT priority FROM rockdev.national_processing_control WHERE territory='MAINLAND') priority,
      greatest((SELECT max(r.created_at) FROM rockdev.discovery_receipts r JOIN jobs j ON j.id=r.job_id
          WHERE j.kind NOT IN ('SCAN','PUBLISH_MAP_LAYERS') OR j.scanner_revision=$1),
        (SELECT max(recorded_at) FROM rockdev.national_acquisition_events)) "lastProgressAt",
      -- Invalidate candidate caches for either current or historical results,
      -- while the displayed progress above remains strictly revision-scoped.
      concat(coalesce($1::text,'unavailable'),':',count(*) FILTER(WHERE kind='SCAN' AND state='COMPLETED'),
        ':',max(completed_at) FILTER(WHERE kind='SCAN')) "resultsRevision"
      FROM jobs`,[scannerRevision])).rows[0]!;
    const acquisition=(await c.query(`WITH areas AS (${acquisitions}) SELECT count(*)::int total,
      count(*) FILTER(WHERE NOT registered AND state NOT IN ('EMPTY','REGISTER','FAILED','COMPLETED')
        AND download_phase NOT IN ('DOWNLOADING','VALIDATING'))::int awaiting,
      count(*) FILTER(WHERE download_phase='DOWNLOADING')::int downloading,
      count(*) FILTER(WHERE download_phase='VALIDATING')::int validating,
      count(*) FILTER(WHERE NOT registered AND download_phase IN ('REGISTERING','WAITING_FOR_REGISTRATION'))::int preparing,
      count(*) FILTER(WHERE registered)::int registered,count(*) FILTER(WHERE state='EMPTY')::int unavailable,
      count(*) FILTER(WHERE download_phase='RETRYING')::int retrying,
      count(*) FILTER(WHERE download_phase='NEEDS_ATTENTION')::int "needsAttention" FROM areas`)).rows[0]!;
    const downloads=await discoveryDownloadProgress(c);
    const active=(await c.query(`WITH jobs AS (${jobs}) ${work} WHERE j.running ORDER BY j.queued_at LIMIT 8`)).rows;
    const downloading=(await c.query(`WITH areas AS (${acquisitions}) SELECT id,'DOWNLOAD' kind,NULL modality,download_phase stage,
      jsonb_build_array(ST_X(ST_PointOnSurface(geometry)),ST_Y(ST_PointOnSurface(geometry))) center,NULL "completedAt",
      CASE WHEN failure_code IS NOT NULL THEN retry_after ELSE NULL END "retryAt",failure_code "failureCode",attempts,paused,NULL "checkpointAt"
      FROM areas WHERE download_phase IN ('DOWNLOADING','VALIDATING') LIMIT 1`)).rows;
    const recent=(await c.query(`WITH jobs AS (${jobs}) ${work} WHERE j.kind='SCAN' AND j.scanner_revision=$1 AND j.state IN ('COMPLETED','SKIPPED','NO_DATA') ORDER BY coalesce(j.finished_at,j.completed_at) DESC,j.id DESC LIMIT 20`,[scannerRevision])).rows;
    const problems=(await c.query(`WITH jobs AS (${jobs}) ${work} WHERE j.retrying AND NOT j.running
      AND (j.kind NOT IN ('SCAN','PUBLISH_MAP_LAYERS') OR j.scanner_revision=$1) ORDER BY j.retry_after,j.id LIMIT 20`,[scannerRevision])).rows;
    const history=detailed?{
      scans:(await c.query(`WITH jobs AS (${jobs}) SELECT ${counts("kind='SCAN' AND scanner_revision IS DISTINCT FROM $1")} scans FROM jobs`,[scannerRevision])).rows[0]!.scans,
      recent:(await c.query(`WITH jobs AS (${jobs}) ${work} WHERE j.kind='SCAN' AND j.scanner_revision IS DISTINCT FROM $1
        AND j.state IN ('COMPLETED','SKIPPED','NO_DATA') ORDER BY coalesce(j.finished_at,j.completed_at) DESC,j.id DESC LIMIT 20`,[scannerRevision])).rows,
    }:undefined;
    const acquisitionProblems=(await c.query(`WITH areas AS (${acquisitions}) SELECT id,'DOWNLOAD' kind,NULL modality,
      CASE WHEN state='REGISTER' OR state='COMPLETED' THEN 'PREPARING' ELSE 'AWAITING_DATA' END stage,
      jsonb_build_array(ST_X(ST_PointOnSurface(geometry)),ST_Y(ST_PointOnSurface(geometry))) center,NULL "completedAt",
      CASE WHEN state='FAILED' THEN NULL ELSE retry_after END "retryAt",failure_code "failureCode",attempts,paused,NULL "checkpointAt"
      FROM areas WHERE failure_code IS NOT NULL ORDER BY updated_at DESC LIMIT 20`)).rows;
    const plans=(await c.query(`SELECT plan_id id,count(*) FILTER(WHERE state='FAILED')::int failed FROM rockdev.national_acquisition_cells GROUP BY plan_id ORDER BY plan_id LIMIT 10`)).rows;
    // Persistent selections have their own paginated UI. Legacy cells are
    // historical receipts and must not appear as still-runnable manual work.
    const manualCells=(await c.query(`WITH selected AS MATERIALIZED(SELECT * FROM rockdev.discovery_manual_scan_cells WHERE NOT rockdev.scanning_manual_only()
      ORDER BY (state IN ('WAITING_DATA','QUEUED','RUNNING','WAITING_PUBLICATION','PUBLISHING','NEEDS_ATTENTION')) DESC,requested_at DESC,cell_x,cell_y LIMIT 100),
      details AS MATERIALIZED(SELECT selected.*,rockdev.discovery_cell_status(cell_x,cell_y,request_id) status FROM selected)
      SELECT cell_x x,cell_y y,status->>'state' state,status->>'reason' reason,status,
      jsonb_build_array(ST_X(p),ST_Y(p)) center FROM details
      CROSS JOIN LATERAL (SELECT ST_Transform(ST_SetSRID(ST_MakePoint(cell_x*512+256,cell_y*512+256),3763),4326) p) location
      ORDER BY (state IN ('WAITING_DATA','QUEUED','RUNNING','WAITING_PUBLICATION','PUBLISHING','NEEDS_ATTENTION')) DESC,requested_at DESC,cell_x,cell_y`)).rows;
    // Old clients have strict v6 readers. Both contracts use current counts;
    // only negotiated v7 adds history and marks older in-flight worker leases.
    const wireWork=(rows:Record<string,unknown>[])=>rows.map(({scannerRevision:revision,...row})=>
      detailed?{...row,scannerRevision:revision??null}:row);
    const response=DiscoveryProgressSchema.parse(iso({
      ...(detailed?{schemaVersion:7,contract:'topomare.rockdev.discovery-progress.v7',scannerRevision,history}
        :{schemaVersion:6,contract:'topomare.rockdev.discovery-progress.v6'}),generatedAt:new Date(),
      ...summary,manualCells,acquisition,downloads,active:wireWork([...active,...downloading].slice(0,8)),recent:wireWork(recent),problems:wireWork([...acquisitionProblems,...problems].slice(0,20)),plans}));
    await c.query('COMMIT');return response;
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}

// The display grid is the native scan lattice, independent of the viewport,
// source coastline and lifecycle state. Source footprints only decide membership.
const coverageRows=`WITH bounds AS (SELECT ST_MakeEnvelope($1,$2,$3,$4,4326) g),grid AS MATERIALIZED (
    SELECT grid.i,grid.j,ST_Transform(grid.geom,4326) geometry,
      ST_Transform(ST_Centroid(grid.geom),4326) center FROM bounds,
      LATERAL ST_SquareGrid($5,ST_Transform(bounds.g,3763)) grid
  ), envelope AS (SELECT ST_Envelope(ST_Collect(geometry)) g FROM grid),areas AS (${acquisitions}),
  purge AS (SELECT r.removed_at,b.geometry FROM rockdev.discovery_arrabida_purge_receipts r
    JOIN rockdev.discovery_boundary_snapshots b ON b.id=r.boundary_snapshot_id ORDER BY r.id DESC LIMIT 1),
  footprint_jobs AS MATERIALIZED (
    SELECT f.*,j.payload,j.state,j.lease_until,j.retry_after,j.failure_code,j.attempts,j.queued_at,j.completed_at,j.territory,
      binding.revision_id,coalesce(j.payload->'terrain',j.payload->'imagery')->'cell'->'bounds' core
    FROM rockdev.discovery_scan_footprints f JOIN rockdev.discovery_jobs j ON j.id=f.job_id
    LEFT JOIN rockdev.discovery_scan_revision_bindings binding ON binding.job_id=j.id,envelope b
    WHERE j.territory='MAINLAND' AND j.state<>'CANCELLED' AND j.payload ? 'terrain' AND NOT (j.payload ? 'imagery')
      AND f.geometry && b.g AND ST_Intersects(f.geometry,b.g)
  ), completed_versions AS (
    SELECT DISTINCT ON(cell_key,modality) cell_key,modality,completed_at
    FROM footprint_jobs WHERE state='COMPLETED' AND ($6::text IS NULL OR revision_id=$6)
    ORDER BY cell_key,modality,queued_at DESC,completed_at DESC,job_id DESC
  ), scan_versions AS MATERIALIZED (
    SELECT DISTINCT ON(f.cell_key,f.modality) f.job_id,f.cell_key,f.source_manifest_sha256,f.modality,f.geometry,
      f.state,f.lease_until,f.retry_after,f.failure_code,f.attempts,f.queued_at,f.completed_at,f.core,p.paused,
      old.completed_at last_completed_at,
      (f.state='RUNNING' AND f.lease_until>clock_timestamp() AND NOT p.paused) running,
      (f.state IN ('QUEUED','RUNNING') AND f.failure_code IS NOT NULL) retrying,
      (f.state IN ('QUEUED','RUNNING') AND old.completed_at IS NOT NULL) updating
    FROM footprint_jobs f
    JOIN rockdev.national_processing_control p USING(territory)
    LEFT JOIN completed_versions old USING(cell_key,modality)
    WHERE $6::text IS NULL OR f.revision_id=$6
    -- Filter the revision before selecting the latest job: old live leases and
    -- completions cannot own the current scanner's coverage.
    -- A later refresh can queue the same cell while its previous version still
    -- has a live worker lease. The live version owns the visible lifecycle until
    -- it finishes; otherwise the newer QUEUED row masks SCANNING on the map.
    ORDER BY f.cell_key,f.modality,
      (f.state='RUNNING' AND f.lease_until>clock_timestamp() AND NOT p.paused) DESC,
      f.queued_at DESC,f.job_id DESC
  ), inputs AS (
    SELECT g.i,g.j,'a:'||a.id id,NULL::text modality,a.state,
      false running,(a.failure_code IS NOT NULL AND a.state<>'FAILED') retrying,a.paused,false updating,
      NULL::timestamptz last_completed_at,a.retry_after,a.failure_code,
      (a.state='FAILED') attention,NOT a.registered AND a.state<>'EMPTY' awaiting,
      a.state='EMPTY' unavailable,a.download_phase='DOWNLOADING' downloading,a.download_phase='VALIDATING' validating,
      a.download_phase IN ('REGISTERING','WAITING_FOR_REGISTRATION') preparing,a.registered scan_ready
    FROM grid g JOIN areas a ON a.cell_x*8000<(g.i+1)*$5 AND (a.cell_x+1)*8000>g.i*$5
      AND a.cell_y*8000<(g.j+1)*$5 AND (a.cell_y+1)*8000>g.j*$5
      AND a.geometry && g.geometry AND ST_Relate(a.geometry,g.geometry,'T********')
    LEFT JOIN purge p ON true
    WHERE p.removed_at IS NULL OR a.updated_at>p.removed_at OR ST_Intersects(g.geometry,p.geometry)
    UNION ALL
    -- Assign each 512 m core by its native origin. Geographic boundary touches
    -- must not give a neighbouring cell a running/completed job it does not own.
    SELECT g.i,g.j,'s:'||s.job_id,s.modality,s.state,s.running,s.retrying,s.paused,s.updating,
      s.last_completed_at,s.retry_after,s.failure_code,false,false,s.state='NO_DATA',false,false,false,false
    FROM grid g JOIN scan_versions s ON floor((s.core->>0)::double precision/$5)=g.i
      AND floor((s.core->>1)::double precision/$5)=g.j
    UNION ALL
    -- Retain the old cell's footprint, without treating its evidence as a
    -- completion, queued work, or source measurement of the active scanner.
    SELECT DISTINCT g.i,g.j,'history',NULL::text,'NOT_SCANNED',false,false,false,false,
      NULL::timestamptz,NULL::timestamptz,NULL::text,false,false,false,false,false,false,true
    FROM grid g JOIN footprint_jobs s ON floor((s.core->>0)::double precision/$5)=g.i
      AND floor((s.core->>1)::double precision/$5)=g.j
    WHERE $6::text IS NOT NULL AND s.revision_id IS DISTINCT FROM $6
  ), grouped AS (
    SELECT i,j,jsonb_build_object('scans',${counts("modality IS NOT NULL")},'lidar',${counts("modality='LIDAR'")},
      'imagery',${counts("modality='VISUAL'")},'areas',count(*) FILTER(WHERE id LIKE 'a:%'),
      'awaitingData',bool_or(awaiting),
      'paused',bool_or(paused),'updating',bool_or(updating),'retrying',count(*) FILTER(WHERE retrying AND NOT running),
      'needsAttention',count(*) FILTER(WHERE attention),'lastCompletedAt',max(last_completed_at),
      'retryAt',min(retry_after) FILTER(WHERE retrying),'failureCode',min(failure_code) FILTER(WHERE retrying OR attention OR state IN ('NO_DATA','SKIPPED')),
      'stage',CASE WHEN bool_or(downloading) THEN 'DOWNLOADING' WHEN bool_or(validating) THEN 'VALIDATING'
        WHEN bool_or(running) THEN 'SCANNING'
        WHEN count(*) FILTER(WHERE modality IS NOT NULL AND last_completed_at IS NOT NULL)>0
          AND (bool_or(awaiting) OR bool_or(modality IS NOT NULL AND state IN ('QUEUED','RUNNING'))) THEN 'PARTIAL'
        WHEN count(*) FILTER(WHERE modality IS NOT NULL AND last_completed_at IS NOT NULL)>0 THEN 'SCANNED'
        WHEN count(*) FILTER(WHERE modality IS NOT NULL AND state IN ('QUEUED','RUNNING'))>0 THEN 'QUEUED'
        WHEN bool_or(preparing) THEN 'PREPARING'
        WHEN count(*) FILTER(WHERE state='SKIPPED')>0 AND NOT bool_or(awaiting) THEN 'SKIPPED'
        WHEN bool_or(awaiting) THEN 'AWAITING_DATA'
        WHEN count(*) FILTER(WHERE modality IS NOT NULL)>0 AND bool_and(unavailable) FILTER(WHERE modality IS NOT NULL) THEN 'NO_COVERAGE'
        WHEN bool_or(scan_ready) THEN 'NOT_SCANNED' ELSE 'NO_COVERAGE' END) properties
    FROM inputs GROUP BY i,j
  )
  SELECT i,j,properties,ST_AsGeoJSON(g.geometry,9)::jsonb geometry,
    jsonb_build_array(ST_X(g.center),ST_Y(g.center)) center
    FROM grouped JOIN grid g USING(i,j) ORDER BY i,j LIMIT 501`;

function aggregate(features:DiscoveryCoverageProperties[]):DiscoveryCoverageProperties|null {
  if(!features.length)return null;
  const sum=(key:'scans'|'lidar'|'imagery')=>({total:features.reduce((n,f)=>n+f[key].total,0),completed:features.reduce((n,f)=>n+f[key].completed,0),
    running:features.reduce((n,f)=>n+f[key].running,0),queued:features.reduce((n,f)=>n+f[key].queued,0),retrying:features.reduce((n,f)=>n+f[key].retrying,0),skipped:features.reduce((n,f)=>n+f[key].skipped,0),unavailable:features.reduce((n,f)=>n+f[key].unavailable,0)});
  const stages=features.map(f=>f.stage),scans=sum('scans');
  const stage=stages.includes('DOWNLOADING')?'DOWNLOADING':stages.includes('VALIDATING')?'VALIDATING':stages.includes('SCANNING')?'SCANNING':stages.includes('PREPARING')?'PREPARING':
    stages.every(s=>s==='READY'||s==='SCANNED')?'READY':stages.some(s=>s==='READY'||s==='SCANNED'||s==='PARTIAL')?'PARTIAL':stages.includes('QUEUED')?'QUEUED':stages.includes('AWAITING_DATA')?'AWAITING_DATA':stages.includes('SKIPPED')?'SKIPPED':stages.includes('NOT_SCANNED')?'NOT_SCANNED':'NO_COVERAGE';
  return {...features[0]!,id:'view',stage,scans,lidar:sum('lidar'),imagery:sum('imagery'),areas:features.reduce((n,f)=>n+f.areas,0),
    awaitingData:features.some(f=>f.awaitingData),
    paused:features.some(f=>f.paused),retrying:features.reduce((n,f)=>n+f.retrying,0),needsAttention:features.reduce((n,f)=>n+f.needsAttention,0),
    updating:features.some(f=>f.updating),cellAreaSquareMetres:features.reduce((n,f)=>n+f.cellAreaSquareMetres,0),
    lastCompletedAt:features.flatMap(f=>f.lastCompletedAt?[f.lastCompletedAt]:[]).sort().at(-1)??null,
    retryAt:features.flatMap(f=>f.retryAt?[f.retryAt]:[]).sort()[0]??null,
    publications:Object.fromEntries((['lidar','imagery'] as const).map(key=>[key,{pending:features.reduce((n,f)=>n+(f.publications?.[key].pending??0),0),running:features.reduce((n,f)=>n+(f.publications?.[key].running??0),0)}])) as DiscoveryCoverageProperties['publications'],
    sourceCoverage:Object.fromEntries((['lidar','imagery'] as const).map(key=>{
      const sources=features.map(f=>f.sourceCoverage[key]),revisions=[...new Set(sources.flatMap(s=>s.sourceRevisions))];
      const sumNullable=(field:'validAreaSquareMetres'|'processedAreaSquareMetres')=>sources.some(s=>s.measuredAreaSquareMetres>0&&s[field]===null)||sources.every(s=>s[field]===null)?null:sources.reduce((n,s)=>n+(s[field]??0),0);
      return [key,{measuredAreaSquareMetres:sources.reduce((n,s)=>n+s.measuredAreaSquareMetres,0),
        validAreaSquareMetres:sumNullable('validAreaSquareMetres'),processedAreaSquareMetres:sumNullable('processedAreaSquareMetres'),
        sourceRevisions:revisions.slice(0,32),sourcesTruncated:revisions.length>32||sources.some(s=>s.sourcesTruncated)}];
    })) as DiscoveryCoverageProperties['sourceCoverage']};
}
export async function discoveryScanCoverage(pool:DatabasePool,raw:unknown,client?:PoolClient,signal?:AbortSignal) {
  return budgetMapRead(pool,async()=>{
    const detailed=DiscoveryCoverageQuerySchema.parse(raw).detailContract==='8';
    const result=await readCoverage(pool,raw,client);
    if(detailed)return DiscoveryScanCoverageSchema.parse(result);
    // Existing clients and immutable map packs keep their original contract.
    const legacy=(area:DiscoveryCoverageProperties)=>({...area,stage:area.stage==='NOT_SCANNED'?'PREPARING':area.stage});
    const {scannerRevision:_,...body}=result;
    return DiscoveryScanCoverageSchema.parse({...body,schemaVersion:7,contract:'topomare.rockdev.discovery-coverage.v7',
      summary:result.summary?legacy(result.summary):null,
      features:result.features.map(f=>({...f,properties:legacy(f.properties)}))});
  },signal);
}
async function readCoverage(pool:DatabasePool,raw:unknown,client?:PoolClient) {
  const q=DiscoveryCoverageQuerySchema.parse(raw),c=client??await pool.connect();
  const version=8,contract='topomare.rockdev.discovery-coverage.v8',summaryScope='VISIBLE_CELLS';
  try {
    if(!client)await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await c.query('SET LOCAL statement_timeout=8000');
    await c.query('SET LOCAL jit=off');
    const scannerRevision=(await c.query('SELECT rockdev.discovery_current_scanner_revision() revision')).rows[0]!.revision as string|null;
    // Clip before building the grid. Wide camera views must not produce work outside the survey.
    const clipped=(await c.query(`SELECT ST_XMin(g) w,ST_YMin(g) s,ST_XMax(g) e,ST_YMax(g) n FROM
      (SELECT ST_Intersection(ST_MakeEnvelope($1,$2,$3,$4,4326),ST_MakeEnvelope(-9.6,36.9,-6.1,42.2,4326)) g) b`,[q.west,q.south,q.east,q.north])).rows[0]!;
    if(clipped.w==null||clipped.e<=clipped.w||clipped.n<=clipped.s){if(!client)await c.query('COMMIT');return {schemaVersion:version,contract,scannerRevision,generatedAt:new Date().toISOString(),cellSizeMetres:512,aggregated:false,summaryScope,summary:null,features:[]};}
    const extent=(await c.query(`SELECT ST_XMax(g)-ST_XMin(g) width,ST_YMax(g)-ST_YMin(g) height FROM (SELECT ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,4326),3763) g) b`,[clipped.w,clipped.s,clipped.e,clipped.n])).rows[0]!;
    // Every summary nests exactly in the 512 m scan lattice. Intermediate
    // levels avoid the previous jump straight from 512 m to 8 km.
    let size=q.zoom>=12?512:q.zoom>=10?2048:q.zoom>=8?8192:32768;
    while((Math.ceil(extent.width/size)+2)*(Math.ceil(extent.height/size)+2)>400)size*=2;
    const rows=(await c.query(coverageRows,[clipped.w,clipped.s,clipped.e,clipped.n,size,scannerRevision])).rows;
    if(rows.length>500)throw Error('Coverage aggregation exceeded its bound');
    const emptySource=()=>({measuredAreaSquareMetres:0,validAreaSquareMetres:null,processedAreaSquareMetres:null,sourceRevisions:[] as string[],sourcesTruncated:false});
    const publications=(await c.query(`WITH measured AS (
      SELECT scan_job_id,source_sha256,native_crs,cell_x,cell_y,native_resolution,valid_core_pixels,total_core_pixels,geography,
        'LIDAR'::text modality,recorded_at observed_at,measurement_kind FROM rockdev.discovery_scan_metrics
      UNION ALL SELECT scan_job_id,source_sha256,native_crs,cell_x,cell_y,native_resolution,valid_core_pixels,total_core_pixels,geography,
        modality,created_at observed_at,'PIXELS'::text measurement_kind FROM rockdev.discovery_map_publications
    ),selected AS (
      SELECT DISTINCT ON (p.native_crs,p.cell_x,p.cell_y,p.modality) p.*,j.state scan_state
      FROM measured p JOIN rockdev.discovery_jobs j ON j.id=p.scan_job_id
      LEFT JOIN rockdev.discovery_scan_revision_bindings binding ON binding.job_id=j.id
      JOIN rockdev.discovery_sources s ON s.manifest_sha256=p.source_sha256
      WHERE ($6::text IS NULL OR binding.revision_id=$6) AND j.state<>'CANCELLED'
        AND p.native_crs=3763 AND p.modality='LIDAR' AND p.geography && ST_Expand(ST_MakeEnvelope($1,$2,$3,$4,4326),$5/80000.0)
      ORDER BY p.native_crs,p.cell_x,p.cell_y,p.modality,p.native_resolution,
        (s.manifest->>'acquiredAt')::timestamptz DESC NULLS LAST,p.observed_at DESC)
      SELECT floor(cell_x*512.0/$5)::int i,floor(cell_y*512.0/$5)::int j,modality,
        count(*)*262144.0 measured,CASE WHEN bool_or(measurement_kind='POINTS') THEN NULL ELSE sum(valid_core_pixels*native_resolution*native_resolution) END valid,
        CASE WHEN bool_or(measurement_kind='POINTS') THEN NULL ELSE sum(CASE WHEN scan_state='COMPLETED' THEN valid_core_pixels*native_resolution*native_resolution ELSE 0 END) END processed,
        (array_agg(DISTINCT source_sha256))[1:32] revisions,count(DISTINCT source_sha256)>32 truncated
      FROM selected GROUP BY i,j,modality`,[clipped.w,clipped.s,clipped.e,clipped.n,size,scannerRevision])).rows;
    const publicationCounts=new Map<string,{pending:number;running:number}>();
    const byCell=new Map(publications.map(p=>[`${p.i}:${p.j}:${p.modality}`,p]));
    const features=rows.map(r=>{
      const source=(modality:string)=>{const p=byCell.get(`${r.i}:${r.j}:${modality}`);return p?{
        measuredAreaSquareMetres:Number(p.measured),validAreaSquareMetres:p.valid===null?null:Number(p.valid),processedAreaSquareMetres:p.processed===null?null:Number(p.processed),
        sourceRevisions:p.revisions as string[],sourcesTruncated:p.truncated as boolean}:emptySource();};
      const properties={...r.properties,id:`${size}:${r.i}:${r.j}`,center:r.center,cellAreaSquareMetres:size*size,
        sourceCoverage:{lidar:source('LIDAR'),imagery:source('VISUAL')},
        publications:{lidar:publicationCounts.get(`${r.i}:${r.j}:LIDAR`)??{pending:0,running:0},imagery:publicationCounts.get(`${r.i}:${r.j}:VISUAL`)??{pending:0,running:0}}} as DiscoveryCoverageProperties;
      properties.stage=discoveryCoverageStage(properties);
      return {type:'Feature' as const,id:properties.id,geometry:r.geometry,properties};
    });
    const summary=aggregate(features.map(f=>f.properties));
    if(summary) {
      // Count acquisition areas once across exactly the cells represented above.
      const distinct=(await c.query(`SELECT count(*)::int n FROM rockdev.discovery_acquisition_footprints f
        WHERE ST_Intersects(f.geometry,ST_GeomFromGeoJSON($1))`,
        [JSON.stringify({type:'GeometryCollection',geometries:features.map(f=>f.geometry)})])).rows[0];
      summary.areas=distinct?.n??0;summary.stage=discoveryCoverageStage(summary);
    }
    const response={schemaVersion:version,contract,scannerRevision,generatedAt:new Date().toISOString(),cellSizeMetres:size,aggregated:size>512,summaryScope,summary,features};
    if(!client)await c.query('COMMIT');return response;
  }catch(e){if(!client)await c.query('ROLLBACK');throw e;}finally{if(!client)c.release();}
}
