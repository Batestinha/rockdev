import {freezeAcquisitionPriority} from './discovery-priority-service.js';
import {randomUUID} from "node:crypto";
import {DiscoveryAcquisitionStartSchema,DiscoverySourceWorkPayloadSchema,RockdevDgtAcquisitionReceiptSchema,
  type RockdevDgtPreview} from "@topomare/rockdev-contracts";
import {z} from "zod";
import type {DatabasePool} from "../database.js";
import {RockdevDgtAcquisitionService} from "./dgt-acquisition-service.js";
import {NationalRawAssetsService} from './national-raw-assets-service.js';
import {DiscoveryError,discoveryDigest,discoveryUuid} from "./discovery-support.js";

// Completed acquisitions from earlier scanners retain their original provenance.
// The current scanner records a separate association instead of rewriting those cells.
import {refreshManualDiscoveryCells} from "./discovery-scan-controls.js";
import {scanningEligibleAcquisitionIdsCtes} from './scanning-acquisition-frontier.js';

const needsRegistration=`cell.state IN ('REGISTER','COMPLETED')
  AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_jobs j WHERE j.id=cell.acquisition_job_id
    AND (SELECT count(*) FROM rockdev.dgt_raw_publications p WHERE p.job_id=j.id)=
      (SELECT count(*) FROM rockdev.dgt_acquisition_inventory i WHERE i.preview_id=j.preview_id))
  AND EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_receipts r WHERE r.job_id=cell.acquisition_job_id
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(r.receipt->'objects') o WHERE o->>'gdalProfile' IN ('DGT_MDT_50CM_GEOTIFF_V1','DGT_LAZ_14_V1')))
  AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions a WHERE a.cell_id=cell.id)
  AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE j.kind='REGISTER_SOURCE'
    AND j.payload->>'cellId'=cell.id::text AND j.state<>'CANCELLED')
  AND (cell.state='REGISTER' OR rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y) OR (SELECT count(*) FROM rockdev.discovery_jobs j
    WHERE rockdev.scanning_job_selected(j) AND j.territory='MAINLAND' AND j.state IN ('QUEUED','RUNNING'))<(plan.configuration->>'maximumQueuedCells')::integer
    OR rockdev.discovery_acquisition_advances_geography(cell))`;
const needsInputPreparation=`j.kind='REGISTER_SOURCE' AND j.state='QUEUED'
  AND rockdev.scanning_job_selected(j)
  AND NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory=j.territory AND paused)
  AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_registration_input_preparations p WHERE p.job_id=j.id)`;

// advance() changes a DOWNLOAD cell only when its job was retired, already has a receipt, is
// missing, or stopped (FAILED/CANCELLED). While the files are still being fetched, or a native
// job waits for the detector's next file frontier, that work belongs to the DGT network probe.
// Counting every DOWNLOAD cell re-admitted a no-op acquisition run every ~6 s (2026-11-09).
const downloadNeedsAdvance=(cell:string)=>`(${cell}.state='DOWNLOAD' AND (
  NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_jobs job WHERE job.id=${cell}.acquisition_job_id)
  OR EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements retired WHERE retired.kind='ACQUISITION' AND retired.job_id=${cell}.acquisition_job_id)
  OR EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_receipts receipt WHERE receipt.job_id=${cell}.acquisition_job_id)
  OR (SELECT event.state FROM rockdev.dgt_acquisition_job_events event WHERE event.job_id=${cell}.acquisition_job_id
    ORDER BY event.occurred_at DESC,event.recorded_at DESC,event.id DESC LIMIT 1) IN ('FAILED','CANCELLED')))`;

export class NationalAcquisitionService {
  constructor(private readonly pool:DatabasePool,private readonly dgt=new RockdevDgtAcquisitionService(pool)) {}
  async start(actor:string,input:unknown) {
    const request=DiscoveryAcquisitionStartSchema.parse(input),sha=discoveryDigest({actor,request}),id=discoveryUuid(`national-acquisition:${sha}`);
    const c=await this.pool.connect();try{await c.query("BEGIN");
      await c.query('SELECT singleton FROM rockdev.scanning_control FOR UPDATE');
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('national-acquisition-plans',0))");
      if(!(await c.query("SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries WHERE id=$1",[request.boundaryId])).rowCount)
        throw new DiscoveryError("boundary_missing","install the reviewed national mainland boundary first");
      const count=Number((await c.query(`SELECT count(*) n FROM rockdev.national_acquisition_cells WHERE state NOT IN ('COMPLETED','EMPTY')`)).rows[0]!.n);
      const exists=Boolean((await c.query("SELECT id FROM rockdev.national_acquisition_plans WHERE id=$1",[id])).rowCount);
      if(count>0&&!exists)throw new DiscoveryError("acquisition_plan_active","finish or pause the current national acquisition plan before creating another");
      await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [id,request.boundaryId,actor,sha,JSON.stringify(request.configuration)]);
      const cells=await c.query<{x:number;y:number}>(`WITH land AS MATERIALIZED(
        SELECT ST_Transform(boundary,3763) g FROM rockdev.dgt_reviewed_mainland_boundaries WHERE id=$1)
        SELECT grid.i x,grid.j y FROM land CROSS JOIN LATERAL ST_SquareGrid(8000,land.g) grid
        WHERE ST_Intersects(grid.geom,land.g) ORDER BY grid.i,grid.j LIMIT 10001`,[request.boundaryId]);
      if(cells.rows.length>10000)throw new DiscoveryError("acquisition_extent","reviewed mainland grid exceeds its bound");
      for(const cell of cells.rows)await c.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [discoveryUuid(`${id}:${cell.x}:${cell.y}`),id,cell.x,cell.y]);
      await c.query("COMMIT");return {planId:id,cells:cells.rows.length,replayed:exists};
    }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
  }
  async status() {
    return {plans:(await this.pool.query(`SELECT p.id "planId",p.created_at "createdAt",count(c.id)::int cells,
      count(c.id) FILTER(WHERE c.state='COMPLETED')::int completed,count(c.id) FILTER(WHERE c.state='EMPTY')::int unavailable,
      count(c.id) FILTER(WHERE c.state IN ('PREVIEW','DOWNLOAD','REGISTER'))::int active,
      count(c.id) FILTER(WHERE c.failure_code IS NOT NULL)::int failed
      FROM rockdev.national_acquisition_plans p JOIN rockdev.national_acquisition_cells c ON c.plan_id=p.id
      GROUP BY p.id ORDER BY p.created_at DESC LIMIT 10`)).rows};
  }
  async pending(bridge=false) {
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query('SET LOCAL jit=off');
      const pending=await this.pendingWith(client,bridge);
      await client.query('COMMIT');
      return pending;
    } catch(error) {
      await client.query('ROLLBACK').catch(()=>undefined);
      throw error;
    } finally {client.release();}
  }
  private async pendingWith(db:Pick<DatabasePool,'query'>,bridge:boolean) {
    // A provider job can recover after a transient quarantine. The immutable
    // receipt is authoritative, so wake the acquisition worker to reconcile a
    // parent cell that observed the quarantine before the late completion.
    if(!bridge&&(await db.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1
      FROM rockdev.national_acquisition_cells cell
      JOIN rockdev.dgt_acquisition_receipts receipt ON receipt.job_id=cell.acquisition_job_id
      WHERE cell.state='FAILED'
        AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions association WHERE association.cell_id=cell.id)
        AND NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control control WHERE control.territory='MAINLAND' AND control.paused)) pending`)).rows[0]!.pending)return true;
    if(bridge&&(await db.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.discovery_jobs j
      WHERE ${needsInputPreparation}) pending`)).rows[0]!.pending)return true;
    // Selection readiness is a batch property. In manual-only mode, compile
    // eligible acquisition IDs before looking at queue states; probing every
    // national cell repeats the same progress aggregation thousands of times.
    // In-flight registration still blocks new downloads and belongs to the
    // discovery bridge. Leases, retries, paused selections and native halos
    // remain governed by the same frontier used by acquisition claims.
    if(!bridge&&(await db.query<{manual_only:boolean}>('SELECT rockdev.scanning_manual_only() manual_only')).rows[0]?.manual_only){
      return (await db.query<{pending:boolean}>(`${scanningEligibleAcquisitionIdsCtes}
        SELECT EXISTS(SELECT 1 FROM eligible_ids eligible JOIN rockdev.national_acquisition_cells cell ON cell.id=eligible.id
          WHERE cell.retry_after<=clock_timestamp() AND (cell.lease_until IS NULL OR cell.lease_until<clock_timestamp())
            AND (cell.state='PREVIEW' OR ${downloadNeedsAdvance('cell')} OR (cell.state='QUEUED' AND NOT EXISTS (
              SELECT 1 FROM eligible_ids active_eligible JOIN rockdev.national_acquisition_cells active ON active.id=active_eligible.id
              WHERE active.state IN ('PREVIEW','DOWNLOAD','REGISTER'))))) pending`)).rows[0]!.pending;
    }
    const geographicPlan=(await db.query<{plan_id:string|null}>(
      'SELECT plan_id FROM rockdev.discovery_geographic_control WHERE singleton')).rows[0]?.plan_id;
    if(geographicPlan&&!bridge){
      // A national plan can cover hundreds of thousands of geographic cells.
      // Probe in-flight states first; the ordered frontier below decides which
      // queued automatic cell can advance after the backlog check.
      const active=(await db.query<{state:'PREVIEW'|'DOWNLOAD'|'REGISTER';needs:boolean}>(`SELECT cell.state,
          (cell.state='PREVIEW' OR ${downloadNeedsAdvance('cell')}) needs FROM rockdev.national_acquisition_cells cell
        JOIN rockdev.national_processing_control p ON p.territory='MAINLAND'
        WHERE cell.state IN ('PREVIEW','DOWNLOAD','REGISTER') AND NOT p.paused
          AND cell.retry_after<=clock_timestamp() AND (cell.lease_until IS NULL OR cell.lease_until<clock_timestamp())
          AND rockdev.scanning_acquisition_allowed(cell.cell_x,cell.cell_y,cell.plan_id)
        ORDER BY (cell.state='REGISTER'),cell.updated_at,cell.id LIMIT 1`)).rows[0];
      // PREVIEW/DOWNLOAD belongs to this worker. REGISTER is deliberately
      // advertised by pending(true) to the discovery worker, which queues the
      // registration job. Returning here also avoids evaluating the much
      // larger queued frontier while an active registration blocks it.
      if(active)return active.state!=='REGISTER'&&Boolean(active.needs);
      const manualWork=(await db.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_cells
        WHERE state IN ('WAITING_DATA','QUEUED','RUNNING')) OR EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells
        WHERE state IN ('PENDING','BLOCKED')) pending`)).rows[0]!.pending;
      if(manualWork){
        const manual=(await db.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells cell
          JOIN rockdev.national_processing_control p ON p.territory='MAINLAND'
          WHERE cell.state='QUEUED' AND NOT p.paused AND cell.retry_after<=clock_timestamp()
            AND (cell.lease_until IS NULL OR cell.lease_until<clock_timestamp())
            AND rockdev.scanning_acquisition_allowed(cell.cell_x,cell.cell_y,cell.plan_id)
            AND rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y)
            AND NOT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a
              WHERE a.state IN ('PREVIEW','DOWNLOAD','REGISTER')
                AND rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y,a.plan_id))) pending`)).rows[0]!.pending;
        if(manual)return true;
      }
    } else {
      const ordinary=(await db.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells cell
      JOIN rockdev.national_acquisition_plans plan ON plan.id=cell.plan_id
      JOIN rockdev.national_processing_control p ON p.territory='MAINLAND' WHERE rockdev.scanning_acquisition_allowed(cell.cell_x,cell.cell_y,cell.plan_id) AND NOT p.paused AND cell.retry_after<=clock_timestamp()
      AND (rockdev.discovery_automatic_scanning() OR rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y) OR cell.state IN ('PREVIEW','DOWNLOAD','REGISTER'))
      AND (cell.lease_until IS NULL OR cell.lease_until<clock_timestamp()) AND ${bridge?needsRegistration:`(cell.state='PREVIEW' OR ${downloadNeedsAdvance('cell')} OR
        (cell.state='QUEUED' AND NOT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y,a.plan_id) AND a.state IN ('PREVIEW','DOWNLOAD','REGISTER'))
          AND ((SELECT count(*) FROM rockdev.discovery_jobs j WHERE rockdev.scanning_job_selected(j) AND j.territory='MAINLAND' AND j.state IN ('QUEUED','RUNNING'))
            <(plan.configuration->>'maximumQueuedCells')::integer OR rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y))))`}) pending`)).rows[0]!.pending;
      if(ordinary||bridge)return ordinary;
    }
    if((await db.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL OR rockdev.scanning_manual_only()')).rowCount){
      // Reduce the national grid to the compiled active frontier before reading
      // queue state. Calling scanning_acquisition_allowed for every national cell
      // repeatedly evaluates manual-stage gates and exceeds the host admission
      // probe deadline once a versioned plan is active.
      return (await db.query<{pending:boolean}>(`${scanningEligibleAcquisitionIdsCtes},next AS MATERIALIZED (
        SELECT cell FROM eligible_ids eligible JOIN rockdev.national_acquisition_cells cell ON cell.id=eligible.id
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
          AND cell.state='QUEUED' AND cell.retry_after<=clock_timestamp()
          AND (cell.lease_until IS NULL OR cell.lease_until<clock_timestamp())
          AND NOT EXISTS(SELECT 1 FROM eligible_ids active_eligible
            JOIN rockdev.national_acquisition_cells active ON active.id=active_eligible.id
            WHERE active.state IN ('PREVIEW','DOWNLOAD','REGISTER'))
        LIMIT 1)
        SELECT coalesce((SELECT rockdev.discovery_acquisition_advances_geography(cell) FROM next),false) pending`)).rows[0]!.pending;
    }
    // Compare the backlog only once, for the earliest eligible geographic area.
    // Repeating that comparison for every mainland area exceeds the host probe's
    // read deadline when an earlier scan/publication prevents new downloads.
    return (await db.query<{pending:boolean}>(`WITH next AS MATERIALIZED (
      SELECT cell FROM rockdev.national_acquisition_cells cell
      JOIN rockdev.discovery_geographic_control active ON active.plan_id IS NOT NULL
      JOIN rockdev.discovery_geographic_acquisitions g ON g.plan_id=active.plan_id AND g.cell_x=cell.cell_x AND g.cell_y=cell.cell_y
      JOIN rockdev.national_processing_control p ON p.territory='MAINLAND'
      LEFT JOIN LATERAL (SELECT decision->'geographic' ordering FROM rockdev.discovery_priority_acquisition_cells frozen
        WHERE frozen.acquisition_cell_id=cell.id AND frozen.decision->'geographic' ? 'planId'
        ORDER BY (decision->'geographic'->>'phase')::int,(decision->'geographic'->>'band')::int LIMIT 1) frozen ON true
      WHERE NOT p.paused AND rockdev.discovery_automatic_scanning() AND cell.state='QUEUED' AND cell.retry_after<=clock_timestamp()
        AND (cell.lease_until IS NULL OR cell.lease_until<clock_timestamp())
        AND NOT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE a.state IN ('PREVIEW','DOWNLOAD','REGISTER'))
      ORDER BY (coalesce(frozen.ordering,g.ordering)->>'phase')::int,(coalesce(frozen.ordering,g.ordering)->>'band')::int,cell.id LIMIT 1)
      SELECT coalesce((SELECT rockdev.discovery_acquisition_advances_geography(cell) FROM next),false) pending`)).rows[0]!.pending;
  }
  async retry(actor:string|{kind:'RELEASE_OPERATOR';releaseId:string},planId:string) {
    // Explicit retry retains failed download jobs, inventories and events. The next
    // attempt receives a fresh preview identity and the same authorized plan.
    const c=await this.pool.connect();try{await c.query('BEGIN');
      const rows=await c.query<{id:string}>(`UPDATE rockdev.national_acquisition_cells SET state='QUEUED',preview_id=NULL,acquisition_job_id=NULL,
        lease_id=NULL,lease_until=NULL,retry_after='epoch',failure_code=NULL,updated_at=clock_timestamp()
        WHERE plan_id=$1 AND state='FAILED' RETURNING id`,[planId]);
      for(const row of rows.rows)await this.event(row.id,'EXPLICIT_RETRY',{actor,planId},c);
      await c.query(`UPDATE rockdev.discovery_manual_scan_cells m SET state='WAITING_DATA',reason=NULL,updated_at=clock_timestamp()
        WHERE m.state='NEEDS_ATTENTION' AND EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE a.plan_id=$1
          AND m.cell_x*512<(a.cell_x+1)*8000 AND (m.cell_x+1)*512>a.cell_x*8000 AND m.cell_y*512<(a.cell_y+1)*8000 AND (m.cell_y+1)*512>a.cell_y*8000)`,[planId]);
      await c.query('COMMIT');return {queued:rows.rowCount??0};
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  }
  private async event(cellId:string,event:string,evidence:unknown,c:Pick<DatabasePool,'query'>=this.pool) {
    await c.query(`INSERT INTO rockdev.national_acquisition_events(id,cell_id,event,evidence,evidence_sha256) VALUES($1,$2,$3,$4,$5)`,
      [randomUUID(),cellId,event,JSON.stringify(evidence),discoveryDigest(evidence)]);
  }
  // Called by the authenticated existing DGT worker, once per admitted work cycle.
  // Ordinary preview/confirmation records still bind catalog, rights, agent image and credentials.
  async advance() {
    const c=await this.pool.connect();let locked=false;
    try {
      locked=(await c.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended('national-acquisition-advance',0)) locked")).rows[0]!.locked;
      if(!locked)return;
      const recovered=(await c.query<{id:string;job_id:string}>(`WITH candidate AS MATERIALIZED (
        SELECT cell.id,cell.acquisition_job_id job_id
        FROM rockdev.national_acquisition_cells cell
        JOIN rockdev.dgt_acquisition_receipts receipt ON receipt.job_id=cell.acquisition_job_id
        WHERE cell.state='FAILED'
          AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions association WHERE association.cell_id=cell.id)
          AND NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control control WHERE control.territory='MAINLAND' AND control.paused)
        ORDER BY cell.updated_at,cell.id LIMIT 1
      ) UPDATE rockdev.national_acquisition_cells cell
        SET state='REGISTER',failure_code=NULL,lease_id=NULL,lease_until=NULL,retry_after='epoch',updated_at=clock_timestamp()
        FROM candidate WHERE cell.id=candidate.id RETURNING cell.id,candidate.job_id`)).rows[0];
      if(recovered){
        await this.event(recovered.id,'LATE_DOWNLOAD_COMPLETION_RECOVERED',{jobId:recovered.job_id},c);
        return;
      }
      const row=(await c.query<{id:string;cell_x:number;cell_y:number;state:string;preview_id:string|null;acquisition_job_id:string|null;
        actor_user_id:string;attempts:number;manual:boolean;maximum_download_bytes:string;budget_receipt_sha256:string|null;configuration:{maximumQueuedCells:number;maximumDownloadBytes:number}}>(`${scanningEligibleAcquisitionIdsCtes}
        SELECT cell.*,p.actor_user_id,p.configuration,rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y) manual,
          coalesce(budget.maximum_download_bytes,(p.configuration->>'maximumDownloadBytes')::bigint)::text maximum_download_bytes,
          budget.receipt_sha256 budget_receipt_sha256
        FROM eligible_ids eligible JOIN rockdev.national_acquisition_cells cell ON cell.id=eligible.id
        JOIN rockdev.national_acquisition_plans p ON p.id=cell.plan_id
        LEFT JOIN LATERAL (SELECT maximum_download_bytes,receipt_sha256 FROM rockdev.national_acquisition_budget_amendments
          WHERE plan_id=p.id AND p.configuration->>'engine'='POINT_CLOUD_V1' ORDER BY id DESC LIMIT 1) budget ON true
        JOIN rockdev.national_processing_control control ON control.territory='MAINLAND'
        WHERE NOT control.paused AND (rockdev.discovery_automatic_scanning() OR rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y) OR cell.state IN ('PREVIEW','DOWNLOAD')) AND cell.state IN ('QUEUED','PREVIEW','DOWNLOAD') AND cell.retry_after<=clock_timestamp()
        ORDER BY CASE WHEN cell.state<>'QUEUED' THEN 0 ELSE 1 END,manual DESC,rockdev.discovery_acquisition_request_at(cell) ASC NULLS LAST,
          CASE WHEN rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y) THEN 0 ELSE (rockdev.discovery_geographic_acquisition_order(cell)->>'phase')::int END,
          CASE WHEN rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y) THEN 0 ELSE (rockdev.discovery_geographic_acquisition_order(cell)->>'band')::int END,
          CASE WHEN EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN (rockdev.discovery_geographic_acquisition_order(cell)->>'score')::int ELSE (rockdev.discovery_acquisition_priority(cell)->>'score')::int END DESC,
          coalesce((rockdev.discovery_geographic_acquisition_order(cell)->>'distance')::float,0),
          -- Sample a 64 km lattice across the mainland, then fill each offset.
          -- This reaches northern and inland areas before filling every adjacent cell.
          mod(mod(cell.cell_x,8)+8,8)+8*mod(mod(cell.cell_y,8)+8,8),cell.cell_y DESC,cell.cell_x,cell.id LIMIT 1`)).rows[0];
      if(!row)return;
      try {
        if(row.state==='DOWNLOAD') {
          if((await c.query("SELECT 1 FROM rockdev.scanning_work_retirements WHERE kind='ACQUISITION' AND job_id=$1",[row.acquisition_job_id])).rowCount){
            await c.query("UPDATE rockdev.national_acquisition_cells SET state='QUEUED',acquisition_job_id=NULL,preview_id=NULL,retry_after='epoch',failure_code=NULL,updated_at=clock_timestamp() WHERE id=$1",[row.id]);
            await this.event(row.id,'RETIRED_ACQUISITION_REPLACED',{previousJobId:row.acquisition_job_id},c);return;
          }
          const receipt=(await c.query<{receipt_sha256:string}>("SELECT receipt_sha256 FROM rockdev.dgt_acquisition_receipts WHERE job_id=$1",[row.acquisition_job_id])).rows[0];
          if(receipt){await c.query("UPDATE rockdev.national_acquisition_cells SET state='REGISTER',updated_at=clock_timestamp(),failure_code=NULL WHERE id=$1",[row.id]);return;}
          const job=await this.dgt.readJob(row.actor_user_id,row.acquisition_job_id!);
          if(['FAILED','CANCELLED'].includes(job.state)) {
            await c.query("UPDATE rockdev.national_acquisition_cells SET state='FAILED',failure_code=$2,updated_at=clock_timestamp() WHERE id=$1",[row.id,job.failureCode??`dgt_${job.state.toLowerCase()}`]);
            await this.event(row.id,'DOWNLOAD_STOPPED',{jobId:row.acquisition_job_id,state:job.state,failureCode:job.failureCode??null});
          }
          return;
        }
        if(row.state==='PREVIEW') {
          const preview=await this.dgt.preview(row.actor_user_id,row.preview_id!);
          if(!('inventory' in preview))return;
          if(preview.inventory.length===0){await c.query("UPDATE rockdev.national_acquisition_cells SET state='EMPTY',updated_at=clock_timestamp() WHERE id=$1",[row.id]);await this.event(row.id,'NO_PROVIDER_COVERAGE',{previewId:row.preview_id,inventorySha256:preview.inventorySha256});return;}
          if(Date.parse(preview.expiresAt)<=Date.now()) {
            await c.query("UPDATE rockdev.national_acquisition_cells SET state='QUEUED',preview_id=NULL,updated_at=clock_timestamp() WHERE id=$1",[row.id]);return;
          }
          const maximumDownloadBytes=Number(row.maximum_download_bytes);
          if(preview.estimatedBytes>maximumDownloadBytes){
            // An unchanged inventory cannot recover by retrying every fifteen
            // minutes. Retain the estimate and make operator intervention clear.
            await c.query("UPDATE rockdev.national_acquisition_cells SET state='FAILED',failure_code='download_budget',retry_after='epoch',updated_at=clock_timestamp() WHERE id=$1",[row.id]);
            await this.event(row.id,'DOWNLOAD_BUDGET_EXCEEDED',{previewId:preview.previewId,inventorySha256:preview.inventorySha256,
              estimatedBytes:preview.estimatedBytes,maximumDownloadBytes,budgetReceiptSha256:row.budget_receipt_sha256});return;
          }
          const result=await this.dgt.confirm(row.actor_user_id,preview.previewId,{mutationId:discoveryUuid(`national-confirm:${row.id}:${preview.previewId}`),inventorySha256:preview.inventorySha256});
          await c.query("UPDATE rockdev.national_acquisition_cells SET state='DOWNLOAD',acquisition_job_id=$2,updated_at=clock_timestamp() WHERE id=$1",[row.id,result.job.jobId]);
          await this.event(row.id,'DOWNLOAD_QUEUED',{jobId:result.job.jobId,previewId:preview.previewId,inventorySha256:preview.inventorySha256,
            estimatedBytes:preview.estimatedBytes,maximumDownloadBytes,budgetReceiptSha256:row.budget_receipt_sha256});return;
        }
        // One acquisition/registration cell at a time, and a small detector backlog.
        const backlog=(await c.query<{active:number;queued:number}>(`SELECT
          (SELECT count(*)::int FROM rockdev.national_acquisition_cells a WHERE rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y,a.plan_id) AND state IN ('PREVIEW','DOWNLOAD','REGISTER')) active,
          (SELECT count(*)::int FROM rockdev.discovery_jobs j WHERE rockdev.scanning_job_selected(j) AND territory='MAINLAND' AND state IN ('QUEUED','RUNNING')) queued`)).rows[0]!;
        if(backlog.active>0)return;
        if(!row.manual&&backlog.queued>=row.configuration.maximumQueuedCells&&
          !(await c.query('SELECT rockdev.discovery_acquisition_advances_geography(a) urgent FROM rockdev.national_acquisition_cells a WHERE id=$1',[row.id])).rows[0]?.urgent)return;
        await freezeAcquisitionPriority(c,row.id);
        const geometry=(await c.query<{geometry:RockdevDgtPreview["geometry"]}>(`SELECT ST_AsGeoJSON(ST_Envelope(ST_Transform(ST_Segmentize(
          ST_MakeEnvelope($1*8000-512,$2*8000-512,($1+1)*8000+512,($2+1)*8000+512,3763),1000),4326)))::jsonb geometry`,[row.cell_x,row.cell_y])).rows[0]!.geometry;
        const engine=(await c.query<{engine:string}>('SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton')).rows[0]?.engine;
        const preview=await this.dgt.requestPreview(row.actor_user_id,{mutationId:discoveryUuid(`national-lidar-preview:${row.id}:${row.attempts}`),geometry,collections:[engine==='POINT_CLOUD_V1'?'LIDAR_LAZ':'MDT_50CM']},{x:row.cell_x,y:row.cell_y});
        await c.query("UPDATE rockdev.national_acquisition_cells SET state='PREVIEW',preview_id=$2,attempts=attempts+1,updated_at=clock_timestamp(),failure_code=NULL WHERE id=$1",[row.id,preview.previewId]);
        await this.event(row.id,'PREVIEW_REQUESTED',{previewId:preview.previewId});
      } catch(e) {
        const code=e instanceof DiscoveryError?e.code:'provider_setup_or_work_unavailable';
        await c.query("UPDATE rockdev.national_acquisition_cells SET failure_code=$2,retry_after=clock_timestamp()+interval '15 minutes',updated_at=clock_timestamp() WHERE id=$1",[row.id,code]);
        await this.event(row.id,'RETRY_SCHEDULED',{code});
      }
    }finally{try{if(locked){try{await refreshManualDiscoveryCells(c);}finally{await c.query("SELECT pg_advisory_unlock(hashtextextended('national-acquisition-advance',0))");}}}finally{c.release();}}
  }
  async queueRegistration() {
    const c=await this.pool.connect();try{await c.query("BEGIN");
      await c.query('SELECT singleton FROM rockdev.scanning_control FOR UPDATE');
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('discovery-acquisition-registration',0))");
      // New native acquisitions have already published immutable file metadata.
      // Their complete-area receipt closes acquisition, without another file pass.
      const closed=(await c.query<{id:string;acquisition_job_id:string}>(`UPDATE rockdev.national_acquisition_cells cell
        SET state='COMPLETED',updated_at=clock_timestamp() WHERE cell.state='REGISTER'
        AND EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_receipts r WHERE r.job_id=cell.acquisition_job_id)
        AND EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_jobs j WHERE j.id=cell.acquisition_job_id
          AND (SELECT count(*) FROM rockdev.dgt_raw_publications p WHERE p.job_id=j.id)>0
          AND (SELECT count(*) FROM rockdev.dgt_raw_publications p WHERE p.job_id=j.id)=
            (SELECT count(*) FROM rockdev.dgt_acquisition_inventory i WHERE i.preview_id=j.preview_id))
        RETURNING cell.id,cell.acquisition_job_id`)).rows;
      for(const cell of closed){const evidence={contract:'topomare.rockdev.incremental-registration.v1',acquisitionJobId:cell.acquisition_job_id};
        await c.query(`INSERT INTO rockdev.national_acquisition_events(id,cell_id,event,evidence,evidence_sha256)
          VALUES($1,$2,'FILE_METADATA_REGISTERED',$3,$4)`,[randomUUID(),cell.id,JSON.stringify(evidence),discoveryDigest(evidence)]);}
      // Upgrade already queued/retrying registration work through the same
      // preflight as new work, without rewriting its payload or attempt history.
      const existing=await c.query<{id:string;payload:unknown}>(`SELECT j.id,j.payload FROM rockdev.discovery_jobs j
        WHERE ${needsInputPreparation} ORDER BY rockdev.discovery_manual_job(j) DESC,j.queued_at,j.id LIMIT 1`);
      for(const job of existing.rows)await new NationalRawAssetsService(this.pool).prepareRegistration(job.id,job.payload,c);
      const rows=await c.query<{id:string;geography:unknown;receipt:unknown}>(`SELECT cell.id,r.receipt,
        ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(cell.cell_x*8000,cell.cell_y*8000,(cell.cell_x+1)*8000,(cell.cell_y+1)*8000,3763),4326))::jsonb geography
        FROM rockdev.national_acquisition_cells cell JOIN rockdev.dgt_acquisition_receipts r ON r.job_id=cell.acquisition_job_id
        JOIN rockdev.national_acquisition_plans plan ON plan.id=cell.plan_id
        JOIN rockdev.national_processing_control p ON p.territory='MAINLAND'
        WHERE rockdev.scanning_acquisition_allowed(cell.cell_x,cell.cell_y,cell.plan_id) AND NOT p.paused AND cell.retry_after<=clock_timestamp() AND (rockdev.discovery_automatic_scanning() OR rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y) OR cell.state='REGISTER') AND ${needsRegistration}
        ORDER BY rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y) DESC,rockdev.discovery_acquisition_request_at(cell) ASC NULLS LAST,CASE WHEN rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y) THEN 0 ELSE (rockdev.discovery_geographic_acquisition_order(cell)->>'phase')::int END,
          CASE WHEN rockdev.discovery_manual_acquisition(cell.cell_x,cell.cell_y) THEN 0 ELSE (rockdev.discovery_geographic_acquisition_order(cell)->>'band')::int END,
          CASE WHEN EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN (rockdev.discovery_geographic_acquisition_order(cell)->>'score')::int ELSE (rockdev.discovery_acquisition_priority(cell)->>'score')::int END DESC,
          coalesce((rockdev.discovery_geographic_acquisition_order(cell)->>'distance')::float,0),(cell.state='REGISTER') DESC,cell.updated_at,cell.id LIMIT 1`);
      for(const row of rows.rows) {
        const receipt=RockdevDgtAcquisitionReceiptSchema.parse(row.receipt);
        const payload=DiscoverySourceWorkPayloadSchema.parse({cellId:row.id,geography:row.geography,
          receipt:{jobId:receipt.jobId,receiptSha256:receipt.receiptSha256,completedAt:receipt.completedAt,
            objects:receipt.objects.map(o=>({objectKey:o.objectKey,sha256:o.sha256,byteSize:o.byteSize,gdalProfile:o.gdalProfile}))}});
        const sha=discoveryDigest({kind:'REGISTER_SOURCE',payload});
        const id=discoveryUuid(sha),inserted=await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
          VALUES($1,$2,'REGISTER_SOURCE',$3,$2,'MAINLAND',95) ON CONFLICT(job_key) DO NOTHING RETURNING id`,[id,sha,JSON.stringify(payload)]);
        if(inserted.rowCount)await new NationalRawAssetsService(this.pool).prepareRegistration(id,payload,c);
      }
      await c.query("COMMIT");return (rows.rowCount??0)+(existing.rowCount??0);
    }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
  }
}
