import {StorageScratchAuthorizationSchema,StorageScratchQueueSchema,StorageRemovalReceiptSchema} from '@topomare/rockdev-contracts';
import {z} from 'zod';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryUuid,discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';

const eligible=`j.state IN ('COMPLETED','NO_DATA') AND j.lease_id IS NULL
  AND EXISTS(SELECT 1 FROM rockdev.discovery_receipts r WHERE r.job_id=j.id AND r.completed)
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
