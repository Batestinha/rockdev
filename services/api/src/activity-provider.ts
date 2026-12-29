import type { Pool } from 'pg';
import type { ActivityQuery } from './activity-contract.js';
import { readSqlActivity } from './activity-sql.js';

// Child work remains available by stable ID without adding to request totals.
// History keeps immutable completed work and persisted retirements.
// Expand request progress once and keep large job payloads out of telemetry
// materialization/JSON. Detail and worker reads retain the complete records.
// Background queues people could not see from the apps (2026-11-09): topo drawing
// revisions rendered by the revision producer, offline-map (Mergin) publication and
// delivery to RockDB. One aggregate task per queue, present only while it has work;
// each reads only its pending partial index.
// Outbox work that gave up for good (migration 400: settlement FAILED_TERMINAL) is
// surfaced while its drawing is still in use: one attention task per row, with the
// failure code and a link to the photo. Rows whose drawing or photo is archived, and
// topics nobody reads (ABANDONED_TARGET_ARCHIVED, NO_CONSUMER), stay quiet. A failed
// render stops asking once a later render of the same drawing was delivered.
// A terminal outbox receipt needs attention for one day. Older receipts
// remain failed in history and exact lookups. A live lease never ages out here.
export const ROCKDEV_SETTLED_FAILURES_SQL=`SELECT 'outbox-failure','topo-drawings',jsonb_build_object('id',o.id::text,
  'executor',CASE WHEN o.topic='drawing.revision.reconcile' THEN 'rockdev-drawing-revisions' ELSE 'rockdev-drawpile-worker' END,
  'title','Topo drawing · '||CASE o.topic WHEN 'drawing.revision.reconcile' THEN 'render gave up'
    WHEN 'drawpile.document.provision' THEN 'Drawpile session could not be created'
    WHEN 'drawpile.route_layer.create' THEN 'problem layer could not be created'
    WHEN 'drawpile.route_layer.rename' THEN 'problem layer could not be renamed'
    WHEN 'drawpile.topo_contribution.replay' THEN 'offline drawing could not be replayed'
    ELSE 'command failed' END||coalesce(' · '||nullif(left(s.boulder_name,80),''),''),
  'state',CASE WHEN o.settled_at<now()-interval '24 hours' THEN 'failed' ELSE 'blocked' END,
  'completed_at',o.settled_at,'failure_code',CASE WHEN o.topic='drawing.revision.reconcile' THEN 'drawing_render_attempts_exhausted'
    WHEN o.settlement_reason ~ '^[a-z][a-z0-9_]{0,127}$' THEN o.settlement_reason ELSE 'drawpile_command_failed' END,
  'created_at',o.created_at,'updated_at',o.settled_at,'attempts',o.attempts,
  'drawing_document_id',d.id,'outbox_topic',o.topic,'settlement_reason',o.settlement_reason,
  'path',CASE WHEN p.id IS NULL THEN '/' ELSE '/?view=browse'||coalesce('&boulder='||s.boulder_id::text,'')||'&photo='||p.id::text END) j
 FROM (SELECT * FROM rockdev.outbox WHERE settlement='FAILED_TERMINAL' ORDER BY settled_at DESC LIMIT 200) o
 LEFT JOIN rockdev.drawing_documents d ON d.id=CASE WHEN o.topic LIKE 'drawpile.%'
   AND o.payload->>'drawingDocumentId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   THEN (o.payload->>'drawingDocumentId')::uuid ELSE o.aggregate_id END
 LEFT JOIN rockdev.protected_photos p ON p.id=d.photo_id
 LEFT JOIN LATERAL(SELECT submission.boulder_id,submission.archived_at,boulder.name boulder_name FROM rockdev.photo_submissions submission
   LEFT JOIN rockdev.boulders boulder ON boulder.id=submission.boulder_id WHERE submission.id=p.submission_id) s ON true
 WHERE (o.topic='drawing.revision.reconcile' OR o.topic LIKE 'drawpile.%')
  AND (d.id IS NULL OR (d.archived_at IS NULL AND d.state::text<>'ARCHIVED'))
  AND (p.id IS NULL OR (p.deleted_at IS NULL AND p.publication_state::text<>'CANCELLED_REPLACEMENT'))
  AND s.archived_at IS NULL
  AND (o.topic<>'drawing.revision.reconcile' OR NOT EXISTS(SELECT 1 FROM rockdev.outbox later
    WHERE later.topic='drawing.revision.reconcile' AND later.aggregate_id=o.aggregate_id AND later.id>o.id
      AND later.delivered_at IS NOT NULL))`;
export const ROCKDEV_BACKGROUND_QUEUES_SQL=`SELECT 'queue' kind,'topo-drawings' activity,jsonb_build_object('id','drawing-revisions',
  'executor','rockdev-drawing-revisions','title','Topo drawings · '||q.pending||CASE WHEN q.pending=1 THEN ' revision' ELSE ' revisions' END||' to render',
  'state',CASE WHEN q.started IS NOT NULL THEN 'running' WHEN q.fresh>0 THEN 'waiting' ELSE 'retrying' END,'failure_code',CASE WHEN q.started IS NULL AND q.fresh=0 THEN 'drawing_render_retrying' END,
  'created_at',q.oldest,'started_at',q.started,'updated_at',now(),'attempts',q.attempts,'path','/') j
 FROM (SELECT count(*) FILTER(WHERE attempts<=8) pending,count(*) FILTER(WHERE attempts=0) fresh,coalesce(max(attempts) FILTER(WHERE attempts<=8),0) attempts,
   min(o.created_at) FILTER(WHERE attempts<=8) oldest,
   min(a.updated_at) FILTER(WHERE attempts<=8 AND a.state='PROCESSING' AND a.lease_expires_at>now()) started
   FROM rockdev.outbox o LEFT JOIN rockdev.drawing_revision_attempts a ON a.outbox_id=o.id WHERE delivered_at IS NULL AND settled_at IS NULL AND topic='drawing.revision.reconcile') q WHERE q.pending>0
 UNION ALL SELECT 'queue','topo-drawings',jsonb_build_object('id','drawing-revisions-failing','executor','rockdev-drawing-revisions',
  'title','Topo drawings · '||q.failing||CASE WHEN q.failing=1 THEN ' revision keeps' ELSE ' revisions keep' END||' failing',
  'state','blocked','failure_code','drawing_render_failing','created_at',q.oldest,'updated_at',now(),'attempts',q.attempts,'path','/') j
 FROM (SELECT count(*) failing,coalesce(max(attempts),0) attempts,min(created_at) oldest
   FROM rockdev.outbox WHERE delivered_at IS NULL AND settled_at IS NULL AND topic='drawing.revision.reconcile' AND attempts>8) q WHERE q.failing>0
 UNION ALL ${ROCKDEV_SETTLED_FAILURES_SQL}
 UNION ALL SELECT 'queue','offline-maps',jsonb_build_object('id','mergin-publication','executor','rockdev-mergin-publisher',
  'title','Offline maps (Mergin) · '||CASE WHEN q.pending>0 THEN q.pending||' to prepare · ' ELSE '' END||l.pending||' to publish',
  'state',CASE WHEN l.live THEN 'running' WHEN q.pending=0 AND l.retry>now() THEN 'retrying' ELSE 'waiting' END,
  'created_at',least(q.oldest,l.oldest),'updated_at',now(),'attempts',l.attempts,'retry_after',CASE WHEN NOT l.live AND q.pending=0 THEN l.retry END,'path','/')
 FROM (SELECT count(*) pending,min(changed_at) oldest FROM rockdev.service_projection_dirty_v6 WHERE processed_at IS NULL) q
 CROSS JOIN (SELECT count(*) pending,min(created_at) oldest,coalesce(bool_or(state='PUBLISHING' AND lease_expires_at>now()),false) live,
   min(next_attempt_at) FILTER(WHERE state='PENDING') retry,coalesce(max(attempt_count),0) attempts
   FROM rockdev.service_projection_ledger_v6 WHERE state IN ('PUBLISHING','PENDING')) l WHERE q.pending>0 OR l.pending>0
 UNION ALL SELECT 'queue','offline-maps',jsonb_build_object('id','mergin-rejected-'||md5(coalesce(f.failure_code,'')),'executor','rockdev-mergin-publisher',
  'title','Offline maps (Mergin) · '||count(*)||' rejected changes','state','blocked',
  'created_at',min(greatest(f.created_at,f.next_attempt_at)),'updated_at',max(greatest(f.created_at,f.next_attempt_at)),'failure_code',f.failure_code,'attempts',max(f.attempt_count),'path','/')
 FROM rockdev.service_projection_ledger_v6 f WHERE f.state='FAILED'
  -- Count recent rejected attempts, including an older record tried again.
  -- Keep immutable failures in the ledger without refreshing them on every poll.
  AND greatest(f.created_at,f.next_attempt_at)>=now()-interval '24 hours'
  AND NOT EXISTS(
  SELECT 1 FROM rockdev.service_projection_ledger_v6 later WHERE later.record_kind=f.record_kind AND later.record_id=f.record_id
   AND later.enqueue_order>f.enqueue_order AND later.state IN ('PENDING','PUBLISHING','VERIFIED','FAILED'))
 GROUP BY f.failure_code
 UNION ALL SELECT 'queue','rockdb-publication',jsonb_build_object('id','rockdb-delivery','executor','rockdev-rockdb-delivery',
  'title','RockDB · '||q.pending||CASE WHEN q.pending=1 THEN ' update' ELSE ' updates' END||' to deliver',
  'state',CASE WHEN q.attempts>0 AND q.next_attempt>now() THEN 'retrying' ELSE 'waiting' END,
  'failure_code',CASE WHEN q.attempts>0 AND q.next_attempt>now() THEN 'rockdb_delivery_retrying' END,'retry_after',q.next_attempt,
  'created_at',coalesce(q.first_attempt,now()),'updated_at',now(),'attempts',q.attempts,'path','/')
 FROM (SELECT count(*) pending,coalesce(max(attempts),0) attempts,min(next_attempt_at) next_attempt,min(next_attempt_at) first_attempt
   FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NULL AND superseded_at IS NULL) q WHERE q.pending>0`;
export const ROCKDEV_ACTIVITY_SQL=`WITH requests AS MATERIALIZED(SELECT * FROM rockdev.scanning_request_progress),
request_jobs AS MATERIALIZED(
 SELECT DISTINCT s.id selection_id,j.id job_id FROM requests s
 JOIN rockdev.scanning_selection_cells m ON m.selection_id=s.id
 JOIN rockdev.discovery_scan_revision_bindings revision ON revision.revision_id=s.scanner_revision
 JOIN rockdev.discovery_jobs j ON j.id=revision.job_id AND j.kind='SCAN'
  AND m.cell_x=floor(((coalesce(j.payload->'terrain',j.payload->'imagery')#>>'{cell,bounds,0}')::float)/512)::int
  AND m.cell_y=floor(((coalesce(j.payload->'terrain',j.payload->'imagery')#>>'{cell,bounds,1}')::float)/512)::int
),
request_acquisitions AS MATERIALIZED(
 SELECT DISTINCT s.id selection_id,a.job_id FROM requests s
 JOIN rockdev.scanning_manual_batches b ON b.id=s.batch_id
 JOIN rockdev.scanning_selection_cells m ON m.selection_id=s.id
 JOIN rockdev.dgt_acquisition_origins a ON a.plan_id::text=b.inputs->>'acquisitionPlanId'
  AND a.cell_x*8000<(m.cell_x+1)*512+256 AND (a.cell_x+1)*8000>m.cell_x*512-256
  AND a.cell_y*8000<(m.cell_y+1)*512+256 AND (a.cell_y+1)*8000>m.cell_y*512-256
),
scan_jobs AS MATERIALIZED(
 SELECT j.id,j.kind,j.territory,j.state,j.lease_id,j.lease_until,j.attempts,j.retry_after,j.failure_code,
  j.queued_at,j.completed_at,j.finished_at,j.runtime_progress,j.progress_at,j.payload->>'sourceId' source_id,
  retired.reason retired_reason,retired.retired_at,
  j.state='RUNNING' AND j.lease_until>now() live
 FROM rockdev.discovery_jobs j LEFT JOIN rockdev.scanning_work_retirements retired ON retired.kind='SCAN' AND retired.job_id=j.id
), acquisitions AS MATERIALIZED(
 SELECT j.*,event.state,event.failure_code,event.occurred_at,claim.id claim_id,
  claim.claimed_at,greatest(coalesce(heartbeat.occurred_at,claim.claimed_at),recovery.admitted_at) heartbeat_at,
  coalesce(rockdev.dgt_claim_live(claim.id),false) OR coalesce(recovery.live,false) live,
  recovery.selections recovery_selections,retired.reason retired_reason,retired.retired_at,
  receipt.completed_at,cell.retry_after,cell.failure_code cell_failure,
  EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_origins a WHERE a.job_id=j.id) national
 FROM rockdev.dgt_acquisition_jobs j
 LEFT JOIN LATERAL(SELECT state,occurred_at,failure_code FROM rockdev.dgt_acquisition_job_events
   WHERE job_id=j.id ORDER BY occurred_at DESC,recorded_at DESC,id DESC LIMIT 1)event ON true
 LEFT JOIN LATERAL(SELECT * FROM rockdev.dgt_acquisition_claims WHERE job_id=j.id ORDER BY claimed_at DESC,id DESC LIMIT 1)claim ON true
 LEFT JOIN LATERAL(SELECT occurred_at FROM rockdev.dgt_acquisition_claim_heartbeats WHERE claim_id=claim.id ORDER BY occurred_at DESC,id DESC LIMIT 1)heartbeat ON true
 LEFT JOIN LATERAL(SELECT bool_or(true) live,max(admission.admitted_at) admitted_at,
   jsonb_agg(admission.selection_id) selections FROM rockdev.national_raw_cache raw
   LEFT JOIN rockdev.scanning_raw_claim_requests admission ON admission.operation_id=raw.reacquisition_id AND admission.lease_until=raw.lease_until
   WHERE raw.acquisition_job_id=j.id AND raw.reacquisition_id IS NOT NULL AND raw.lease_until>now())recovery ON true
 LEFT JOIN rockdev.scanning_work_retirements retired ON retired.kind='ACQUISITION' AND retired.job_id=j.id
 LEFT JOIN rockdev.dgt_acquisition_receipts receipt ON receipt.job_id=j.id
 LEFT JOIN rockdev.national_acquisition_cells cell ON cell.acquisition_job_id=j.id
), raw_tasks AS(
 SELECT 'scan-request' kind,'terrain-analysis' activity,jsonb_build_object(
  'id',s.id,'title',s.name,'actor_user_id',s.actor_user_id,'executor','rockdev-detector',
  'created_at',s.created_at,'updated_at',greatest(s.updated_at,jobs.updated_at,downloads.updated_at),
  'completed_at',s.completed_at,'heartbeat_at',greatest(jobs.heartbeat_at,downloads.heartbeat_at),
  'state',CASE WHEN s.state IN('COMPLETED','CANCELLED') THEN s.state
    WHEN jobs.live OR downloads.live THEN 'running' WHEN s.queue_paused THEN 'paused'
    WHEN s.blocked>0 OR downloads.failed THEN 'blocked' WHEN greatest(jobs.retry_at,downloads.retry_at)>now() THEN 'retrying' ELSE 'waiting' END,
  'failure_code',CASE WHEN s.queue_paused THEN 'scan_queue_paused' WHEN downloads.failed THEN 'source_acquisition_failed'
    WHEN s.blocked>0 THEN 'scan_cells_blocked' WHEN NOT s.prepared THEN 'scan_preparing' ELSE NULL END,
  'retry_after',greatest(jobs.retry_at,downloads.retry_at),
  'runtime_progress',jsonb_build_object('completedSteps',s.resolved,'totalSteps',s.total,'unit','cells'),
  'scan_request',jsonb_build_object('selectionId',s.id,'queuePosition',s.queue_position,'scannerRevision',s.scanner_revision,
    'cells',jsonb_build_object('total',s.total,'resolved',s.resolved,'scanned',s.scanned,'skipped',s.skipped,'unavailable',s.unavailable,'blocked',s.blocked),
    'jobIds',coalesce(jobs.ids,'[]'::jsonb)||coalesce(downloads.ids,'[]'::jsonb)),
  'path','/?view=map&panel=discovery&discoveryView=scans&scanRequest='||s.id) j
 FROM requests s
 LEFT JOIN LATERAL(SELECT bool_or(j.live AND EXISTS(SELECT 1 FROM rockdev.scanning_claim_requests admission WHERE admission.kind='SCAN' AND admission.claim_id=j.lease_id AND admission.selection_id=s.id)) live,max(j.progress_at) heartbeat_at,
   greatest(max(j.progress_at),max(j.completed_at),max(j.queued_at)) updated_at,
   min(j.retry_after) FILTER(WHERE j.state IN('QUEUED','RUNNING')) retry_at,
   jsonb_agg('rockdev:discovery:'||j.id ORDER BY j.queued_at,j.id) ids
   FROM request_jobs link JOIN scan_jobs j ON j.id=link.job_id WHERE link.selection_id=s.id)jobs ON true
 LEFT JOIN LATERAL(SELECT bool_or(a.live AND (a.recovery_selections ? s.id::text OR EXISTS(SELECT 1 FROM rockdev.scanning_claim_requests admission WHERE admission.kind='ACQUISITION' AND admission.claim_id=a.claim_id AND admission.selection_id=s.id AND rockdev.dgt_claim_live(admission.claim_id)))) live,max(a.heartbeat_at) heartbeat_at,
   greatest(max(a.occurred_at),max(a.heartbeat_at)) updated_at,min(a.retry_after) retry_at,
   bool_or(a.state IN('FAILED','QUARANTINED') AND a.retired_reason IS NULL) failed,
   jsonb_agg('rockdev:acquisition:'||a.id ORDER BY a.queued_at,a.id) ids
   FROM request_acquisitions link JOIN acquisitions a ON a.id=link.job_id WHERE link.selection_id=s.id)downloads ON true
 WHERE s.state<>'DRAFT'
 UNION ALL SELECT 'discovery',CASE WHEN j.kind='SCAN' THEN 'terrain-analysis' ELSE 'discovery-maintenance' END,to_jsonb(j)||jsonb_build_object(
  'executor','rockdev-detector','title',replace(j.kind,'_',' ')||' · '||j.territory||' · '||coalesce(j.source_id,left(j.id::text,8)),
  'state',CASE WHEN j.live THEN 'running' WHEN j.retired_reason IS NOT NULL THEN 'superseded'
   WHEN j.state IN('QUEUED','RUNNING') AND (p.paused OR j.kind='SCAN' AND (SELECT paused FROM rockdev.scanning_selection_control)) THEN 'paused'
   WHEN j.state='RUNNING' THEN 'waiting' ELSE j.state::text END,
  'updated_at',coalesce(j.retired_at,j.progress_at,j.completed_at,j.queued_at),'failure_code',coalesce(j.retired_reason,lower(j.failure_code)),
  'service_class',CASE WHEN rockdev.discovery_manual_job(base_job) THEN 'foreground' ELSE 'background' END,'path','/?panel=discovery&discoveryView=activity')
 FROM scan_jobs j JOIN rockdev.discovery_jobs base_job ON base_job.id=j.id LEFT JOIN rockdev.national_processing_control p ON p.territory=j.territory
 -- A Hub detail query used to classify every retained discovery job before
  -- applying its ID filter, even for an unrelated offline map or drawing.
 WHERE ($2::text IS NULL OR $2='rockdev:discovery:'||j.id)
  AND ($2 IS NOT NULL OR NOT EXISTS(SELECT 1 FROM request_jobs link
   JOIN rockdev.scanning_selections s ON s.id=link.selection_id WHERE link.job_id=j.id AND s.state<>'DRAFT'))
  -- Apply the same history horizon before expensive per-job classification.
  -- Exact-ID reads still expose every retained child and historical record.
  AND ($2 IS NOT NULL OR j.live OR j.retired_reason IS NULL AND j.state NOT IN('COMPLETED','FAILED','CANCELLED')
    OR coalesce(j.completed_at,j.finished_at,j.retired_at,j.progress_at,j.queued_at)>=$6::timestamptz)
 UNION ALL SELECT 'acquisition','source-updates',to_jsonb(a)||jsonb_build_object('executor','rockdev-acquisition',
  'id',a.id,'created_at',a.queued_at,'updated_at',greatest(a.occurred_at,a.heartbeat_at,a.retired_at,a.queued_at),
  'started_at',a.claimed_at,'title','Source acquisition · '||left(a.id::text,8),'path','/?panel=discovery&discoveryView=activity',
  'state',CASE WHEN a.live THEN 'running' WHEN a.completed_at IS NOT NULL THEN 'completed'
   WHEN a.retired_reason IS NOT NULL THEN 'superseded' WHEN a.state IN('FAILED','CANCELLED','QUARANTINED') THEN a.state::text
   WHEN a.national AND (SELECT paused FROM rockdev.scanning_selection_control) THEN 'paused'
   WHEN a.retry_after>now() THEN 'retrying' ELSE 'waiting' END,
  'failure_code',CASE WHEN a.retired_reason IS NOT NULL THEN a.retired_reason
    WHEN a.national AND (SELECT paused FROM rockdev.scanning_selection_control) THEN 'scan_queue_paused'
    WHEN NOT a.live AND a.claim_id IS NOT NULL AND a.state IN('DOWNLOADING','VALIDATING','PUBLISHING') THEN 'worker_claim_ended'
    ELSE lower(coalesce(a.failure_code,a.cell_failure)) END)
 FROM acquisitions a WHERE ($2::text IS NULL OR $2='rockdev:acquisition:'||a.id)
  AND ($2 IS NOT NULL OR NOT EXISTS(
  SELECT 1 FROM request_acquisitions link JOIN rockdev.scanning_selections s ON s.id=link.selection_id
  WHERE link.job_id=a.id AND s.state<>'DRAFT' AND a.retired_reason IS NULL))
 UNION ALL SELECT 'map-pack','map-packs',to_jsonb(w)||jsonb_build_object('executor','rockdev-map-pack','id',r.id,'title','Map preparation · '||left(r.id::text,8),'created_at',r.requested_at,'actor_user_id',r.actor_user_id,'path','/')
 FROM rockdev.national_map_pack_requests r JOIN rockdev.national_map_pack_work w ON w.pack_id=r.id
 UNION ALL SELECT 'export','exports',to_jsonb(j)||jsonb_build_object('executor','rockdev-export','actor_user_id',j.requested_by,'title','Drawing export · '||left(j.drawing_document_id::text,8),'path','/') FROM rockdev.drawing_export_jobs j
 UNION ALL ${ROCKDEV_BACKGROUND_QUEUES_SQL}
) SELECT * FROM raw_tasks`;

// The projection walks every scan request, job and acquisition (~0.3 s), and each Hub
// refresh asks for several views of it at once: ~3 runs of ~1 s every 15 s, a quarter of
// a database core with one user (2026-11-08). List and summary views now share one run of
// the projection for up to SHARED_PROJECTION_MS; an exact task lookup always reads live.
export const SHARED_PROJECTION_MS=10_000;
const SHARED_ROWS_SQL=`SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'activity',activity,'j',j)),'[]'::jsonb) AS rows
 FROM (${ROCKDEV_ACTIVITY_SQL.replaceAll('$2','NULL::text').replaceAll('$6','$1::timestamptz')}) projection`;
export const SHARED_ACTIVITY_SQL=`SELECT r.kind,r.activity,r.j FROM jsonb_to_recordset($11::jsonb) AS r(kind text,activity text,j jsonb)
 WHERE r.kind<>'outbox-failure' OR $7 IN ('history','all') OR r.j->>'state'<>'failed'`;
type Shared={at:number;horizon:number;rows:Promise<string>};
let shared:Shared|undefined;
export function resetSharedActivity(){shared=undefined;}
async function sharedRows(pool:Pool,horizon:number,now:number){
  // A projection taken with an older history horizon holds every row a newer one would.
  if(shared&&now-shared.at<SHARED_PROJECTION_MS&&shared.horizon<=horizon)return shared.rows;
  const at=now,start=now-86_400_000,since=Math.min(horizon,start);
  const rows=(async()=>{
    const client=await pool.connect();
    try{
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout='3000ms'");
      await client.query('SET LOCAL jit=off');
      const result=await client.query(SHARED_ROWS_SQL,[new Date(since).toISOString()]);
      return JSON.stringify(result.rows[0].rows);
    }finally{
      try{await client.query('ROLLBACK');}finally{client.release();}
    }
  })();
  const entry={at,horizon:since,rows};
  shared=entry;
  rows.catch(()=>{if(shared===entry)shared=undefined;});
  return rows;
}
export const readRockdevActivity=async(pool:Pool,query:ActivityQuery,now=Date.now())=>{
  if(query.id)return readSqlActivity(pool,'rockdev',ROCKDEV_ACTIVITY_SQL,query);
  const horizon=query.since?Date.parse(query.since):now-86_400_000;
  const rows=await sharedRows(pool,horizon,now);
  return readSqlActivity(pool,'rockdev',SHARED_ACTIVITY_SQL,query,[rows]);
};
