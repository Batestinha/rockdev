import type {PoolClient} from 'pg';

// Immutable transfer evidence and the current lease are both needed: a last
// DOWNLOADING event alone can outlive the worker that emitted it.
export const discoveryAcquisitionsSql=`SELECT a.*,CASE
  WHEN recovery_lease_until>clock_timestamp() THEN 'DOWNLOADING'
  WHEN registered THEN 'READY' WHEN state='EMPTY' THEN 'NO_DATA'
  WHEN state='FAILED' OR download_state IN ('FAILED','QUARANTINED','CANCELLED') THEN 'NEEDS_ATTENTION'
  WHEN failure_code IS NOT NULL OR (registration_failure IS NOT NULL AND NOT coalesce(registration_running,false)) THEN 'RETRYING'
  WHEN registration_running THEN 'REGISTERING'
  WHEN state='DOWNLOAD' AND download_lease_until>clock_timestamp() AND download_state='DOWNLOADING' THEN 'DOWNLOADING'
  WHEN state='DOWNLOAD' AND download_lease_until>clock_timestamp() AND download_state IN ('VALIDATING','PUBLISHING') THEN 'VALIDATING'
  WHEN paused THEN 'PAUSED'
  WHEN state IN ('REGISTER','COMPLETED') OR download_completed_at IS NOT NULL THEN 'WAITING_FOR_REGISTRATION'
  WHEN state='DOWNLOAD' THEN 'WAITING_FOR_WORKER'
  WHEN state='PREVIEW' THEN 'DISCOVERING' ELSE 'QUEUED' END download_phase
  FROM (SELECT c.*,(p.paused OR coalesce((SELECT paused FROM rockdev.scanning_selection_control),false)) paused,f.geometry,
    (EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions a WHERE a.cell_id=c.id) OR EXISTS(SELECT 1 FROM rockdev.national_acquisition_events e WHERE e.cell_id=c.id AND e.event='FILE_METADATA_REGISTERED')) registered,
    e.state download_state,coalesce(recovery.item_ordinal,e.item_ordinal) download_item_ordinal,e.occurred_at download_last_event,e.failure_code download_failure,
    greatest(CASE WHEN rockdev.dgt_claim_live(cl.id) THEN greatest(cl.lease_expires_at,h.lease_expires_at) END,recovery.lease_until) download_lease_until,
    recovery.lease_until recovery_lease_until,
    greatest(coalesce(h.occurred_at,cl.claimed_at),recovery.admitted_at) download_heartbeat_at,r.completed_at download_completed_at,
    registration.failure_code registration_failure,registration.retry_after registration_retry_at,
    (registration.state='RUNNING' AND registration.lease_until>clock_timestamp()) registration_running
    FROM rockdev.national_acquisition_cells c
    JOIN rockdev.discovery_acquisition_footprints f ON f.cell_id=c.id
    JOIN rockdev.national_processing_control p ON p.territory='MAINLAND'
    LEFT JOIN LATERAL (SELECT state,item_ordinal,occurred_at,failure_code FROM rockdev.dgt_acquisition_job_events
      WHERE job_id=c.acquisition_job_id ORDER BY occurred_at DESC,recorded_at DESC,id DESC LIMIT 1) e ON true
    LEFT JOIN LATERAL (SELECT id,claimed_at,lease_expires_at FROM rockdev.dgt_acquisition_claims
      WHERE job_id=c.acquisition_job_id ORDER BY claimed_at DESC,id DESC LIMIT 1) cl ON true
    LEFT JOIN LATERAL (SELECT occurred_at,lease_expires_at FROM rockdev.dgt_acquisition_claim_heartbeats
      WHERE claim_id=cl.id ORDER BY lease_expires_at DESC,id DESC LIMIT 1) h ON true
    LEFT JOIN rockdev.dgt_acquisition_receipts r ON r.job_id=c.acquisition_job_id
    LEFT JOIN LATERAL(SELECT raw.lease_until,admission.admitted_at,v.item_ordinal
      FROM rockdev.national_raw_cache raw JOIN rockdev.dgt_acquisition_item_validation_evidence v
       ON v.job_id=raw.acquisition_job_id AND v.content_sha256=raw.sha256
      LEFT JOIN rockdev.scanning_raw_claim_requests admission
       ON admission.operation_id=raw.reacquisition_id AND admission.lease_until=raw.lease_until
      WHERE raw.acquisition_job_id=c.acquisition_job_id AND raw.reacquisition_id IS NOT NULL AND raw.lease_until>clock_timestamp()
      ORDER BY admission.admitted_at DESC,raw.sha256 LIMIT 1)recovery ON true
    LEFT JOIN LATERAL (SELECT state,failure_code,retry_after,lease_until FROM rockdev.discovery_jobs
      WHERE kind='REGISTER_SOURCE' AND payload->>'cellId'=c.id::text AND state IN ('QUEUED','RUNNING')
      ORDER BY queued_at DESC,id DESC LIMIT 1) registration ON true
    WHERE (rockdev.dgt_claim_live(cl.id) OR recovery.lease_until>clock_timestamp() OR NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements retired WHERE retired.kind='ACQUISITION' AND retired.job_id=c.acquisition_job_id)) AND (NOT rockdev.scanning_manual_only() OR c.state='EMPTY'
      OR rockdev.dgt_acquisition_needed(c.acquisition_job_id)
      OR EXISTS(SELECT 1 FROM rockdev.scanning_selections selected
        JOIN rockdev.scanning_selection_batches link ON link.selection_id=selected.id AND link.active
        JOIN rockdev.scanning_manual_batches batch ON batch.id=link.batch_id AND batch.inputs->>'acquisitionPlanId'=c.plan_id::text
        JOIN rockdev.scanning_selection_cells m ON m.selection_id=selected.id
        LEFT JOIN rockdev.scanning_manual_cells prepared ON prepared.request_id=batch.id AND prepared.cell_x=m.cell_x AND prepared.cell_y=m.cell_y
        WHERE selected.state IN('QUEUED','PAUSED') AND coalesce(prepared.state,'PENDING') IN('PENDING','BLOCKED')
         AND NOT coalesce((prepared.mask->>'fullyExcluded')::boolean,false)
         AND c.cell_x*8000<(m.cell_x+1)*512+256 AND (c.cell_x+1)*8000>m.cell_x*512-256
         AND c.cell_y*8000<(m.cell_y+1)*512+256 AND (c.cell_y+1)*8000>m.cell_y*512-256)
      OR EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions admitted WHERE admitted.cell_id=c.id)
      OR rockdev.scanning_acquisition_allowed(c.cell_x,c.cell_y,c.plan_id)
      OR rockdev.dgt_claim_live(cl.id)
      OR recovery.lease_until>clock_timestamp()
      OR (registration.state='RUNNING' AND registration.lease_until>clock_timestamp()))) a`;

export async function discoveryDownloadProgress(c:PoolClient) {
  const summary=(await c.query(`WITH areas AS (${discoveryAcquisitionsSql}) SELECT
    count(*) FILTER(WHERE state='QUEUED' OR download_phase='WAITING_FOR_WORKER')::int "queuedAreas",
    (EXISTS(SELECT 1 FROM rockdev.scanning_selection_control WHERE paused) OR EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)) paused,
    count(*) FILTER(WHERE download_phase='DOWNLOADING')::int downloading,
    count(*) FILTER(WHERE download_phase='VALIDATING')::int validating,
    count(*) FILTER(WHERE download_phase='DISCOVERING')::int discovering,
    count(*) FILTER(WHERE download_phase IN ('REGISTERING','WAITING_FOR_REGISTRATION'))::int registering,
    coalesce(bool_or(registration_running),false) "registrationRunning",
    count(*) FILTER(WHERE download_phase='RETRYING')::int retrying,
    count(*) FILTER(WHERE download_phase='NEEDS_ATTENTION')::int "needsAttention",
    greatest(max(download_last_event),max(download_heartbeat_at),max(download_completed_at)) "lastActivityAt",
    (SELECT count(*)::int FROM rockdev.discovery_jobs j WHERE territory='MAINLAND' AND state IN ('QUEUED','RUNNING')
      AND (rockdev.scanning_job_selected(j) OR (j.state='RUNNING' AND j.lease_until>clock_timestamp()))) "processingBacklog",
    (SELECT min((configuration->>'maximumQueuedCells')::int) FROM rockdev.national_acquisition_plans) "backlogLimit",
    rockdev.discovery_automatic_scanning() automatic,
    EXISTS(SELECT 1 FROM areas WHERE state='QUEUED' AND rockdev.discovery_manual_acquisition(cell_x,cell_y)) manual
    FROM areas`)).rows[0]!;
  const recent=(await c.query(`WITH areas AS (${discoveryAcquisitionsSql}),recent AS (
    SELECT * FROM areas WHERE state<>'QUEUED' OR failure_code IS NOT NULL
    ORDER BY (download_phase IN ('DOWNLOADING','VALIDATING','DISCOVERING','REGISTERING')) DESC,
      greatest(download_last_event,download_heartbeat_at,download_completed_at,updated_at) DESC,id LIMIT 10)
    SELECT a.id "cellId",acquisition_job_id "jobId",download_phase phase,
      jsonb_build_array(ST_X(ST_PointOnSurface(geometry)),ST_Y(ST_PointOnSurface(geometry))) center,
      coalesce(inventory.files,0)::int "totalFiles",coalesce(inventory.bytes,0)::float8 "totalBytes",
      coalesce(validated.files,0)::int "validatedFiles",coalesce(validated.bytes,0)::float8 "validatedBytes",
      coalesce(published.files,0)::int "publishedFiles",
      (SELECT min(claimed_at) FROM rockdev.dgt_acquisition_claims WHERE job_id=a.acquisition_job_id) "startedAt",
      greatest(download_last_event,download_heartbeat_at,download_completed_at,updated_at) "lastActivityAt",
      download_completed_at "completedAt",download_heartbeat_at "heartbeatAt",
      coalesce(download_lease_until>clock_timestamp() AND download_phase IN ('DOWNLOADING','VALIDATING'),false) "workerAlive",
      CASE WHEN download_phase IN ('RETRYING','NEEDS_ATTENTION') THEN coalesce(download_failure,failure_code,registration_failure) ELSE NULL END "failureCode",
      CASE WHEN download_phase='RETRYING' THEN coalesce(registration_retry_at,retry_after) ELSE NULL END "retryAt",
      CASE WHEN download_phase IN ('DOWNLOADING','VALIDATING') AND item.ordinal IS NOT NULL THEN
        jsonb_build_object('ordinal',item.ordinal,'collection',item.collection_id,'name',item.item_id,
          'expectedBytes',item.estimated_bytes,'state',download_state) ELSE NULL END "currentFile"
    FROM recent a
    LEFT JOIN rockdev.dgt_acquisition_inventory item ON item.preview_id=a.preview_id AND item.ordinal=a.download_item_ordinal
    LEFT JOIN LATERAL (SELECT count(*) files,sum(estimated_bytes) bytes FROM rockdev.dgt_acquisition_inventory WHERE preview_id=a.preview_id) inventory ON true
    LEFT JOIN LATERAL (SELECT count(*) files,sum(byte_size) bytes FROM rockdev.dgt_acquisition_item_validation_evidence WHERE job_id=a.acquisition_job_id) validated ON true
    LEFT JOIN LATERAL (SELECT count(DISTINCT item_ordinal) files FROM rockdev.dgt_acquisition_job_events WHERE job_id=a.acquisition_job_id AND state='PUBLISHING') published ON true
    ORDER BY (download_phase IN ('DOWNLOADING','VALIDATING','DISCOVERING','REGISTERING')) DESC,
      greatest(download_last_event,download_heartbeat_at,download_completed_at,updated_at) DESC,a.id`)).rows;
  const status=summary.downloading?'DOWNLOADING':summary.validating?'VALIDATING':
    summary.discovering?'DISCOVERING':summary.registrationRunning?'REGISTERING':summary.paused?'PAUSED':
    summary.needsAttention?'NEEDS_ATTENTION':summary.retrying?'RETRYING':
    summary.registering?'WAITING_FOR_REGISTRATION':
    !summary.automatic&&!summary.manual?'DISABLED':summary.queuedAreas&&summary.backlogLimit!==null&&summary.processingBacklog>=summary.backlogLimit&&!summary.manual?'WAITING_FOR_PROCESSING':
    summary.queuedAreas?'QUEUED':'IDLE';
  return {status,queuedAreas:summary.queuedAreas,processingBacklog:summary.processingBacklog,backlogLimit:summary.backlogLimit,
    lastActivityAt:summary.lastActivityAt,recent};
}
