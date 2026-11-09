import {StorageScratchAuthorizationSchema,StorageScratchQueueSchema,StorageRemovalReceiptSchema} from '@topomare/rockdev-contracts';
import {z} from 'zod';
import {DiscoveryArtifactSchema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryUuid,discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';

// A COMPLETED receipt has completed=true; NO_DATA has its own partial index. Neither branch has to
// de-TOAST a receipt, which made this admission probe read every receipt (~0.9 s).
const eligible=`(j.state IN ('COMPLETED','NO_DATA') AND (EXISTS(SELECT 1 FROM rockdev.discovery_receipts r WHERE r.job_id=j.id AND r.completed)
      OR EXISTS(SELECT 1 FROM rockdev.discovery_receipts r WHERE r.job_id=j.id AND r.receipt->>'status'='NO_DATA'))
    OR j.kind='PUBLISH_MAP_LAYERS' AND j.state='CANCELLED' AND j.failure_code='RASTER_MAPS_RETIRED'
    OR j.state='CANCELLED' AND EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements retired WHERE retired.kind='SCAN' AND retired.job_id=j.id)
    -- A duplicate cancelled because another scan covers its cell, or a scan of a withdrawn scanner
    -- revision, never resumes: its checkpoint and partitions are dead weight (1.5 GB on 2026-11-09).
    OR j.kind='SCAN' AND j.state='CANCELLED' AND j.failure_code IN ('covered_by_cell_scan','SCANNER_REVISION_WITHDRAWN')) AND j.lease_id IS NULL
  AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_storage_retention_events e WHERE e.scope='DISCOVERY_SCRATCH'
    AND e.object_key='discovery/jobs/'||j.job_key AND e.action='REMOVED')`;
export async function pendingScratchRetention(db:DiscoveryDatabase) {
  return Boolean((await db.query(`SELECT 1 FROM rockdev.discovery_jobs j WHERE ${eligible} LIMIT 1`)).rowCount);
}
export async function scratchRetentionWork(db:DiscoveryDatabase,raw:unknown) {
  const input=z.object({jobId:z.string().uuid().optional()}).strict().parse(raw);
  const rows=(await db.query(`SELECT j.id "jobId",j.job_key "jobKey",
    (SELECT jsonb_build_object('operationId',e.operation_id,'manifest',e.evidence->'manifest')
      FROM rockdev.discovery_storage_retention_events e WHERE e.scope='DISCOVERY_SCRATCH'
        AND e.object_key='discovery/jobs/'||j.job_key AND e.action='AUTHORIZED'
      ORDER BY e.recorded_at DESC LIMIT 1) authorized
    FROM rockdev.discovery_jobs j WHERE ${eligible} AND ($1::uuid IS NULL OR j.id=$1)
    ORDER BY j.completed_at,j.id LIMIT 16`,[input.jobId??null])).rows;
  return StorageScratchQueueSchema.parse({jobs:rows});
}
export async function authorizeScratchRetention(pool:DatabasePool,raw:unknown) {
  const input=StorageScratchAuthorizationSchema.parse(raw);
  if(new Set(input.manifest.files.map(f=>f.path)).size!==input.manifest.files.length||new Set(input.manifest.directories).size!==input.manifest.directories.length)
    discoveryFail('retention_manifest','Scratch manifest contains duplicate paths');
  return discoveryTransaction(pool,async c=>{
    const job=(await c.query(`SELECT j.job_key FROM rockdev.discovery_jobs j WHERE j.id=$1 AND ${eligible} FOR UPDATE`,[input.jobId])).rows[0];
    if(!job)discoveryFail('retention_pinned','Only acknowledged completed work can release its scratch directory');
    const objectKey=`discovery/jobs/${job.job_key}`,evidence={policy:'COMPLETED_SCRATCH_V1',manifest:input.manifest};
    const sha=discoveryDigest(evidence),id=discoveryUuid(`${objectKey}:${sha}`);
    await c.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,job_id,evidence,evidence_sha256)
      VALUES($1,'AUTHORIZED','DISCOVERY_SCRATCH',$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[id,objectKey,input.jobId,evidence,sha]);
    return {operationId:id};
  });
}
export async function recordScratchRemoval(pool:DatabasePool,raw:unknown) {
  const input=StorageRemovalReceiptSchema.parse(raw);
  return discoveryTransaction(pool,async c=>{
    const authorization=(await c.query(`SELECT * FROM rockdev.discovery_storage_retention_events
      WHERE operation_id=$1 AND action='AUTHORIZED' AND scope='DISCOVERY_SCRATCH'`,[input.operationId])).rows[0];
    if(!authorization)discoveryFail('retention_authorization','Scratch removal has no recorded authorization');
    const manifest=authorization.evidence.manifest;
    if(input.removedFiles+input.missingFiles!==manifest.files.length||input.reclaimedBytes>manifest.files.reduce((n:number,f:{blocks:number})=>n+f.blocks*512,0))
      discoveryFail('retention_receipt','Removal differs from the authorized manifest');
    // A lost acknowledgement can be retried after the entire directory is gone.
    // Preserve the first successful receipt rather than replacing its byte counts.
    await c.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,job_id,evidence,evidence_sha256)
      VALUES($1,'REMOVED','DISCOVERY_SCRATCH',$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [input.operationId,authorization.object_key,authorization.job_id,input,discoveryDigest(input)]);
    return {recorded:true};
  });
}

// Byte retirement never mutates the original receipts. Full analysis rasters
// referenced by historical scenes/snapshots remain required learning evidence.
const disposableArtifacts=`WITH candidates AS (
  -- Completed receipts' artifacts are rows (migration 393); never expand every receipt's JSON here.
  SELECT a.artifact,j.id job_id,'scan:'||a.receipt_id publication_id,a.published_at
    FROM rockdev.discovery_receipt_artifacts a JOIN rockdev.discovery_jobs j ON j.id=a.job_id
    WHERE a.media_type='image/tiff' AND j.kind='SCAN' AND j.state IN ('COMPLETED','NO_DATA')
  UNION ALL SELECT product->'display',p.job_id,'map:'||p.revision,p.created_at FROM rockdev.discovery_map_publications p
    CROSS JOIN LATERAL jsonb_array_elements(p.receipt->'products') product WHERE p.modality='LIDAR'
  UNION ALL SELECT product->'values',p.job_id,'map:'||p.revision,p.created_at FROM rockdev.discovery_map_publications p
    CROSS JOIN LATERAL jsonb_array_elements(p.receipt->'products') product WHERE p.modality='LIDAR' AND product ? 'values'
), eligible AS (
 SELECT DISTINCT ON (artifact->>'key') artifact,job_id,publication_id FROM candidates a
 WHERE artifact IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM rockdev.discovery_storage_retention_events e WHERE e.scope='TEMPORARY_SCAN_ARTIFACT'
    AND e.object_key=a.artifact->>'key' AND e.action='REMOVED' AND e.recorded_at>=a.published_at)
 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_scenes s WHERE s.registration#>>'{scene,raster,sha256}'=a.artifact->>'sha256')
 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_training_snapshots s WHERE position((a.artifact->>'sha256') in s.snapshot::text)>0)
 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE j.state IN ('QUEUED','RUNNING') AND (
   position((a.artifact->>'sha256') in j.payload::text)>0 OR j.checkpoint->>'sha256'=a.artifact->>'sha256' OR
   EXISTS(SELECT 1 FROM rockdev.discovery_receipts r WHERE r.job_id=j.id AND
     r.receipt->'artifacts' @> jsonb_build_array(jsonb_build_object('sha256',a.artifact->>'sha256')))))
 AND NOT EXISTS(SELECT 1 FROM rockdev.national_map_pack_work w WHERE w.state IN ('QUEUED','BUILDING'))
 ORDER BY artifact->>'key',published_at DESC,publication_id DESC,job_id
) `;
export async function pendingTemporaryArtifacts(db:DiscoveryDatabase){
 return Boolean((await db.query(disposableArtifacts+'SELECT 1 FROM eligible LIMIT 1')).rowCount);
}
export async function temporaryArtifactWork(db:DiscoveryDatabase){
 const rows=(await db.query(disposableArtifacts+'SELECT artifact,job_id FROM eligible LIMIT 16')).rows;
 return {objects:rows.map(r=>({artifact:DiscoveryArtifactSchema.parse(r.artifact),jobId:r.job_id}))};
}
export async function authorizeTemporaryArtifact(pool:DatabasePool,raw:unknown){
 const input=z.object({artifact:DiscoveryArtifactSchema}).strict().parse(raw),key=input.artifact.key;
 return discoveryTransaction(pool,async c=>{
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key]);
  const row=(await c.query(disposableArtifacts+"SELECT * FROM eligible WHERE artifact->>'key'=$1",[key])).rows[0];
  if(!row||discoveryDigest(row.artifact)!==discoveryDigest(input.artifact))discoveryFail('retention_pinned','Raster remains needed by active work or learning evidence');
  // Retry the same unfinished operation (including pre-generation authorizations).
  // A newer publication after REMOVED represents regenerated bytes and needs
  // fresh deletion authority, while all earlier receipts remain immutable.
  const pending=(await c.query(`SELECT a.operation_id,a.evidence FROM rockdev.discovery_storage_retention_events a
    WHERE a.scope='TEMPORARY_SCAN_ARTIFACT' AND a.object_key=$1 AND a.action='AUTHORIZED'
      AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_storage_retention_events r
        WHERE r.operation_id=a.operation_id AND r.action='REMOVED')
    ORDER BY a.recorded_at DESC LIMIT 1`,[key])).rows[0];
  if(pending){
    if(discoveryDigest(pending.evidence.artifact)!==discoveryDigest(input.artifact))discoveryFail('retention_authorization','Pending removal identifies a different artifact');
    return {operationId:pending.operation_id as string};
  }
  const evidence={policy:'TEMPORARY_LIDAR_INPUTS_V1',artifact:input.artifact,publicationId:row.publication_id};
  const sha=discoveryDigest(evidence),id=discoveryUuid(key+':'+sha);
  await c.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,job_id,evidence,evidence_sha256)
   VALUES($1,'AUTHORIZED','TEMPORARY_SCAN_ARTIFACT',$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[id,key,row.job_id,evidence,sha]);
  return {operationId:id};
 });
}
export async function recordTemporaryArtifactRemoval(pool:DatabasePool,raw:unknown){
 const input=z.object({operationId:z.string().uuid(),artifact:DiscoveryArtifactSchema,missing:z.boolean()}).strict().parse(raw);
 return discoveryTransaction(pool,async c=>{
  const a=(await c.query(`SELECT * FROM rockdev.discovery_storage_retention_events WHERE operation_id=$1
    AND scope='TEMPORARY_SCAN_ARTIFACT' AND action='AUTHORIZED'`,[input.operationId])).rows[0];
  if(!a||discoveryDigest(a.evidence.artifact)!==discoveryDigest(input.artifact))discoveryFail('retention_authorization','Removal differs from its authorized artifact');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[a.object_key]);
  await c.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,job_id,evidence,evidence_sha256)
   VALUES($1,'REMOVED','TEMPORARY_SCAN_ARTIFACT',$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
   [input.operationId,a.object_key,a.job_id,input,discoveryDigest(input)]);
  return {recorded:true};
 });
}
