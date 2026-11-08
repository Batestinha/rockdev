import type {DatabasePool} from '../database.js';
import type {DiscoverySourceRegistrationSchema} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import {discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';
import {advanceScanningPreview,scanningLock} from './scanning-plan-service.js';
import {reconcileScanningProgress} from './scanning-progress-service.js';
import {DiscoveryService} from './discovery-service.js';
import {prepareScanningSelectionBatch} from './scanning-selection-service.js';
import {reconcileScanningLifecycle} from './scanning-work-lifecycle.js';

type Registration=z.input<typeof DiscoverySourceRegistrationSchema>;
/** Shared acquired data is revisited at each stage, but registration admits only
 * that stage's cells. A broad acquisition never grants permission to later scans. */
export async function queueScanningRegistration(db:DiscoveryDatabase,register:(input:Registration)=>Promise<unknown>){
  await scanningLock(db);
  const manual=(await db.query<{id:string;manifest_sha256:string;manifest:Registration['source'];modality:Registration['modality'];geography:Registration['geography']}>(`
    SELECT b.id,s.manifest_sha256,s.manifest,s.modality,ST_AsGeoJSON(s.geography)::jsonb geography
    FROM rockdev.scanning_manual_batches b JOIN rockdev.scanning_manual_progress p ON p.request_id=b.id
    JOIN rockdev.discovery_sources s ON s.territory='MAINLAND' AND s.modality='LIDAR' WHERE p.completed_at IS NULL AND rockdev.scanning_manual_ready(b.id)
      AND NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
      AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_manual_registration_passes done WHERE done.request_id=b.id AND done.source_sha256=s.manifest_sha256)
      AND (s.manifest_sha256 IN (SELECT jsonb_array_elements_text(b.inputs->'sourceManifestSha256s'))
        OR EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions a JOIN rockdev.national_acquisition_cells ac ON ac.id=a.cell_id
          WHERE a.manifest_sha256=s.manifest_sha256 AND ac.plan_id=(b.inputs->>'acquisitionPlanId')::uuid))
      AND EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells cell WHERE cell.request_id=b.id AND cell.state IN ('PENDING','BLOCKED')
        AND CASE WHEN ST_IsValid(s.geography) THEN
          ST_Intersects(s.geography,ST_Transform(ST_MakeEnvelope(cell.cell_x*512,cell.cell_y*512,(cell.cell_x+1)*512,(cell.cell_y+1)*512,3763),4326))
          ELSE false END)
    ORDER BY b.created_at,b.id,s.manifest_sha256 LIMIT 1`)).rows[0];
  if(manual){
  await register({source:manual.manifest,modality:manual.modality,territory:'MAINLAND',geography:manual.geography,priority:100});
  await db.query('INSERT INTO rockdev.scanning_manual_registration_passes(request_id,source_sha256) VALUES($1,$2) ON CONFLICT DO NOTHING',
    [manual.id,manual.manifest_sha256]);return true;
  }
  const row=(await db.query<{execution_id:string;stage_id:string;manifest_sha256:string;manifest:Registration['source'];modality:Registration['modality'];geography:Registration['geography']}>(`
    SELECT c.execution_id,p.stage_id,s.manifest_sha256,s.manifest,s.modality,ST_AsGeoJSON(s.geography)::jsonb geography
    FROM rockdev.scanning_control c JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
    JOIN rockdev.scanning_stage_progress p ON p.execution_id=c.execution_id AND p.state='ACTIVE'
    JOIN rockdev.discovery_sources s ON s.territory='MAINLAND' AND s.modality='LIDAR'
    WHERE NOT c.paused AND rockdev.discovery_automatic_scanning() AND rockdev.scanning_stage_allowed(p.stage_id)
      AND NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
      AND (s.manifest_sha256 IN (SELECT jsonb_array_elements_text(r.inputs->'sourceManifestSha256s'))
        OR EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions a JOIN rockdev.national_acquisition_cells ac ON ac.id=a.cell_id
          WHERE a.manifest_sha256=s.manifest_sha256 AND ac.plan_id=(r.inputs->>'acquisitionPlanId')::uuid))
      AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_registration_passes done WHERE done.execution_id=c.execution_id AND done.stage_id=p.stage_id AND done.source_sha256=s.manifest_sha256)
      AND EXISTS(SELECT 1 FROM rockdev.scanning_plan_cells cell
        WHERE cell.revision=c.revision AND cell.stage_id=p.stage_id
          AND cell.cell_x BETWEEN floor(ST_XMin(ST_Transform(s.geography,3763))/512)::int AND floor(ST_XMax(ST_Transform(s.geography,3763))/512)::int
          AND cell.cell_y BETWEEN floor(ST_YMin(ST_Transform(s.geography,3763))/512)::int AND floor(ST_YMax(ST_Transform(s.geography,3763))/512)::int AND NOT (cell.mask->>'fullyExcluded')::boolean
          AND CASE WHEN ST_IsValid(s.geography) THEN
            ST_Intersects(s.geography,ST_Transform(ST_MakeEnvelope(cell.cell_x*512,cell.cell_y*512,(cell.cell_x+1)*512,(cell.cell_y+1)*512,3763),4326))
            ELSE false END)
    ORDER BY s.manifest_sha256 LIMIT 1`)).rows[0];
  if(row){
    await register({source:row.manifest,modality:row.modality,territory:'MAINLAND',geography:row.geography,priority:0});
    await db.query('INSERT INTO rockdev.scanning_registration_passes(execution_id,stage_id,source_sha256) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [row.execution_id,row.stage_id,row.manifest_sha256]);return true;
  }
  return false;
}

/** Retirement must commit independently of potentially expensive mask work.
 * Pausing scanning also pauses preparation, while stale work still retires. */
export async function maintainScanningQueue(pool:DatabasePool){
  const lifecycle=await discoveryTransaction(pool,async c=>{
    if(!(await c.query<{locked:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('scanning-maintenance',0)) locked")).rows[0]!.locked)
      return {retired:0,paused:true};
    await c.query("SET LOCAL statement_timeout='10s'");await c.query('SET LOCAL jit=off');
    const retired=await reconcileScanningLifecycle(c);
    const paused=(await c.query<{paused:boolean}>(`SELECT
      EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
      OR rockdev.scanning_manual_only() AND EXISTS(SELECT 1 FROM rockdev.scanning_selection_control WHERE paused) paused`)).rows[0]!.paused;
    return {retired,paused};
  });
  if(lifecycle.paused)return {busy:lifecycle.retired>0,paused:true};
  // Preparation commits on its own. Each prepared cell reconciles candidate coverage, which is slow where
  // the earlier scanner left many candidates; a page that times out is retried smaller next pass, and
  // never stops progress or the registration of cells that are already ready (2026-11-08: one slow
  // selection stalled every scan, the LiDAR canaries included).
  let prepared=0,preparationError:unknown;
  try{
    prepared=await discoveryTransaction(pool,async c=>{
      if(!(await c.query<{locked:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('scanning-maintenance',0)) locked")).rows[0]!.locked)return 0;
      await c.query("SET LOCAL statement_timeout='10s'");await c.query('SET LOCAL jit=off');
      return prepareScanningSelectionBatch(c,preparationPage.size);
    });
    preparationPage.size=Math.min(PREPARATION_PAGE,preparationPage.size*2);
  }catch(error){preparationPage.size=Math.max(1,Math.floor(preparationPage.size/2));preparationError=error;}
  const scheduled=await discoveryTransaction(pool,async c=>{
    if(!(await c.query<{locked:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('scanning-maintenance',0)) locked")).rows[0]!.locked)return false;
    await c.query("SET LOCAL statement_timeout='10s'");await c.query('SET LOCAL jit=off');
    const result=await reconcileScanningProgress(c);
    return result.reconciled>0||result.completed>0;
  });
  return {busy:lifecycle.retired>0||prepared>0||scheduled,paused:false,...(preparationError?{preparationError}:{})};
}
/** Cells prepared per transaction: halved after a timeout, doubled back after a success. */
export const PREPARATION_PAGE=64;
export const preparationPage={size:PREPARATION_PAGE};

export function startScanningMaintenance(pool:DatabasePool,report:(error:unknown)=>void){
  const service=new DiscoveryService(pool);let stopped=false;let failures=0;let timer:ReturnType<typeof setTimeout>|undefined;let pending:Promise<void>|undefined;
  const pass=async()=>{
    let busy=false;
    try{
      const queue=await maintainScanningQueue(pool);busy=queue.busy;
      if(queue.paused){failures=0;return;}
      if(queue.preparationError)report(queue.preparationError);
      let compiling:string|undefined;
      try{
        const compiled=await discoveryTransaction(pool,async c=>{
          await c.query("SET LOCAL statement_timeout='20s'");
          const build=(await c.query<{revision:string;failures:number}>(`SELECT revision,failures FROM rockdev.scanning_plan_builds
            WHERE state='BUILDING' AND NOT rockdev.scanning_manual_only() ORDER BY revision FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];
          if(!build)return false;compiling=build.revision;
          return advanceScanningPreview(c,Math.max(8,Math.floor(64/2**build.failures)));
        });busy=busy||compiled;
      }catch(error){
        if(compiling)await pool.query(`UPDATE rockdev.scanning_plan_builds SET failures=failures+1,
          state=CASE WHEN failures>=2 THEN 'FAILED' ELSE state END,failure=$2,updated_at=clock_timestamp()
          WHERE revision=$1 AND state='BUILDING'`,[compiling,String(error).slice(0,2000)]);
        throw error;
      }
      const registered=await discoveryTransaction(pool,c=>queueScanningRegistration(c,input=>service.register(input,null,c)));
      const ready=await service.registerReadyCells();
      busy=busy||registered||ready>0;
      failures=0;
    }catch(error){failures=Math.min(6,failures+1);report(error);}
    finally{if(!stopped){
      const delay=failures?Math.min(300_000,5000*2**failures):busy?250:5000;
      timer=setTimeout(()=>{pending=pass();},delay);timer.unref();
    }}
  };
  timer=setTimeout(()=>{pending=pass();},1000);timer.unref();
  return async()=>{stopped=true;if(timer)clearTimeout(timer);await pending;};
}
