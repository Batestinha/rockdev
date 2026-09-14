import {NationalRawAssetsService} from "./national-raw-assets-service.js";
import {randomUUID} from "node:crypto";
import {NationalAcquisitionStartSchema,NationalAcquisitionWorkSchema,NationalDetectorSourceSchema,NationalDetectorProfileSchema,
  type NationalAcquisitionWork,type RockdevDgtPreview,type NationalDetectorSource} from "@topomare/rockdev-contracts";
import {z} from "zod";
import type {DatabasePool} from "../database.js";
import {RockdevDgtAcquisitionService} from "./dgt-acquisition-service.js";
import {NationalDetectorService,NationalDetectorError,nationalDigest,nationalUuid} from "./national-detector-service.js";

export class NationalAcquisitionService {
  constructor(private readonly pool:DatabasePool,private readonly dgt=new RockdevDgtAcquisitionService(pool)) {}
  async start(actor:string,input:unknown) {
    const request=NationalAcquisitionStartSchema.parse(input),sha=nationalDigest({actor,request}),id=nationalUuid(`national-acquisition:${sha}`);
    const c=await this.pool.connect();try{await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('national-acquisition-plans',0))");
      if(!(await c.query("SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries WHERE id=$1",[request.boundaryId])).rowCount)
        throw new NationalDetectorError("boundary_missing","install the reviewed national mainland boundary first");
      const count=Number((await c.query(`SELECT count(*) n FROM rockdev.national_acquisition_cells WHERE state NOT IN ('COMPLETED','EMPTY')`)).rows[0]!.n);
      const exists=Boolean((await c.query("SELECT id FROM rockdev.national_acquisition_plans WHERE id=$1",[id])).rowCount);
      if(count>0&&!exists)throw new NationalDetectorError("acquisition_plan_active","finish or pause the current national acquisition plan before creating another");
      await c.query(`INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [id,request.boundaryId,actor,sha,JSON.stringify(request.configuration)]);
      const cells=await c.query<{x:number;y:number}>(`SELECT grid.i x,grid.j y FROM rockdev.dgt_reviewed_mainland_boundaries b
        CROSS JOIN LATERAL ST_SquareGrid(8000,ST_Transform(b.boundary,3763)) grid
        WHERE b.id=$1 AND ST_Intersects(grid.geom,ST_Transform(b.boundary,3763)) ORDER BY grid.i,grid.j LIMIT 10001`,[request.boundaryId]);
      if(cells.rows.length>10000)throw new NationalDetectorError("acquisition_extent","reviewed mainland grid exceeds its bound");
      for(const cell of cells.rows)await c.query(`INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [nationalUuid(`${id}:${cell.x}:${cell.y}`),id,cell.x,cell.y]);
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
    return (await this.pool.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells c
      JOIN rockdev.national_acquisition_plans plan ON plan.id=c.plan_id
      JOIN rockdev.national_processing_control p ON p.territory='MAINLAND' WHERE NOT p.paused AND c.retry_after<=clock_timestamp()
      AND (c.lease_until IS NULL OR c.lease_until<clock_timestamp()) AND ${bridge?"c.state='REGISTER'":`(c.state IN ('PREVIEW','DOWNLOAD') OR
        (c.state='QUEUED' AND NOT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE a.state IN ('PREVIEW','DOWNLOAD','REGISTER'))
          AND (SELECT count(*) FROM rockdev.national_detector_jobs j WHERE j.territory='MAINLAND' AND j.stage<>'COMPLETED')
            <(plan.configuration->>'maximumQueuedCells')::integer))`}) pending`)).rows[0]!.pending;
  }
  async retry(actor:string,planId:string) {
    // Explicit retry retains failed download jobs, inventories and events. The next
    // attempt receives a fresh preview identity and the same authorized plan.
    const c=await this.pool.connect();try{await c.query('BEGIN');
      const rows=await c.query<{id:string}>(`UPDATE rockdev.national_acquisition_cells SET state='QUEUED',preview_id=NULL,acquisition_job_id=NULL,
        lease_id=NULL,lease_until=NULL,retry_after='epoch',failure_code=NULL,updated_at=clock_timestamp()
        WHERE plan_id=$1 AND state='FAILED' RETURNING id`,[planId]);
      for(const row of rows.rows)await this.event(row.id,'EXPLICIT_RETRY',{actor,planId},c);
      await c.query('COMMIT');return {queued:rows.rowCount??0};
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  }
  private async event(cellId:string,event:string,evidence:unknown,c:Pick<DatabasePool,'query'>=this.pool) {
    await c.query(`INSERT INTO rockdev.national_acquisition_events(id,cell_id,event,evidence,evidence_sha256) VALUES($1,$2,$3,$4,$5)`,
      [randomUUID(),cellId,event,JSON.stringify(evidence),nationalDigest(evidence)]);
  }
  // Called by the authenticated existing DGT worker, once per admitted work cycle.
  // Ordinary preview/confirmation records still bind catalog, rights, agent image and credentials.
  async advance() {
    const c=await this.pool.connect();let locked=false;
    try {
      locked=(await c.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended('national-acquisition-advance',0)) locked")).rows[0]!.locked;
      if(!locked)return;
      const row=(await c.query<{id:string;cell_x:number;cell_y:number;state:string;preview_id:string|null;acquisition_job_id:string|null;
        actor_user_id:string;attempts:number;configuration:NationalAcquisitionWork["configuration"]}>(`SELECT cell.*,p.actor_user_id,p.configuration
        FROM rockdev.national_acquisition_cells cell JOIN rockdev.national_acquisition_plans p ON p.id=cell.plan_id
        JOIN rockdev.national_processing_control control ON control.territory='MAINLAND'
        WHERE NOT control.paused AND cell.state IN ('QUEUED','PREVIEW','DOWNLOAD') AND cell.retry_after<=clock_timestamp()
        ORDER BY CASE WHEN cell.state<>'QUEUED' THEN 0 ELSE 1 END,
          -- Bootstrap adjacency, then a stable expanding mainland sweep.
          (cell.cell_x+10)^2+(cell.cell_y+17)^2,cell.id LIMIT 1`)).rows[0];
      if(!row)return;
      try {
        if(row.state==='DOWNLOAD') {
          const receipt=(await c.query<{receipt_sha256:string}>("SELECT receipt_sha256 FROM rockdev.dgt_acquisition_receipts WHERE job_id=$1",[row.acquisition_job_id])).rows[0];
          if(receipt){await c.query("UPDATE rockdev.national_acquisition_cells SET state='REGISTER',updated_at=clock_timestamp(),failure_code=NULL WHERE id=$1",[row.id]);return;}
          const job=await this.dgt.readJob(row.actor_user_id,row.acquisition_job_id!);
          if(['FAILED','QUARANTINED','CANCELLED'].includes(job.state)) {
            await c.query("UPDATE rockdev.national_acquisition_cells SET state='FAILED',failure_code=$2,updated_at=clock_timestamp() WHERE id=$1",[row.id,`dgt_${job.state.toLowerCase()}`]);
            await this.event(row.id,'DOWNLOAD_STOPPED',{jobId:row.acquisition_job_id,state:job.state});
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
          if(preview.estimatedBytes>row.configuration.maximumDownloadBytes)throw new NationalDetectorError("download_budget","provider cell exceeds the authorized byte budget");
          const result=await this.dgt.confirm(row.actor_user_id,preview.previewId,{mutationId:nationalUuid(`national-confirm:${row.id}:${preview.previewId}`),inventorySha256:preview.inventorySha256});
          await c.query("UPDATE rockdev.national_acquisition_cells SET state='DOWNLOAD',acquisition_job_id=$2,updated_at=clock_timestamp() WHERE id=$1",[row.id,result.job.jobId]);
          await this.event(row.id,'DOWNLOAD_QUEUED',{jobId:result.job.jobId,previewId:preview.previewId,inventorySha256:preview.inventorySha256});return;
        }
        // One acquisition/registration cell at a time, and a small detector backlog.
        const backlog=(await c.query<{active:number;queued:number}>(`SELECT
          (SELECT count(*)::int FROM rockdev.national_acquisition_cells WHERE state IN ('PREVIEW','DOWNLOAD','REGISTER')) active,
          (SELECT count(*)::int FROM rockdev.national_detector_jobs WHERE territory='MAINLAND' AND stage<>'COMPLETED') queued`)).rows[0]!;
        if(backlog.active>0||backlog.queued>=row.configuration.maximumQueuedCells)return;
        const geometry=(await c.query<{geometry:RockdevDgtPreview["geometry"]}>(`SELECT ST_AsGeoJSON(ST_Envelope(ST_Transform(ST_Segmentize(
          ST_MakeEnvelope($1*8000-512,$2*8000-512,($1+1)*8000+512,($2+1)*8000+512,3763),1000),4326)))::jsonb geometry`,[row.cell_x,row.cell_y])).rows[0]!.geometry;
        const preview=await this.dgt.requestPreview(row.actor_user_id,{mutationId:nationalUuid(`national-preview:${row.id}:${row.attempts}`),geometry,collections:['MDT_50CM']},{x:row.cell_x,y:row.cell_y});
        await c.query("UPDATE rockdev.national_acquisition_cells SET state='PREVIEW',preview_id=$2,attempts=attempts+1,updated_at=clock_timestamp(),failure_code=NULL WHERE id=$1",[row.id,preview.previewId]);
        await this.event(row.id,'PREVIEW_REQUESTED',{previewId:preview.previewId});
      } catch(e) {
        const code=e instanceof NationalDetectorError?e.code:'provider_setup_or_work_unavailable';
        await c.query("UPDATE rockdev.national_acquisition_cells SET failure_code=$2,retry_after=clock_timestamp()+interval '15 minutes',updated_at=clock_timestamp() WHERE id=$1",[row.id,code]);
        await this.event(row.id,'RETRY_SCHEDULED',{code});
      }
    }finally{if(locked)await c.query("SELECT pg_advisory_unlock(hashtextextended('national-acquisition-advance',0))");c.release();}
  }
  async claim() {
    const c=await this.pool.connect();try{await c.query("BEGIN");
      const row=(await c.query<{id:string}>(`SELECT cell.id FROM rockdev.national_acquisition_cells cell
        JOIN rockdev.national_processing_control control ON control.territory='MAINLAND'
        WHERE NOT control.paused AND cell.state='REGISTER' AND cell.retry_after<=clock_timestamp()
          AND (cell.lease_until IS NULL OR cell.lease_until<clock_timestamp())
        ORDER BY cell.updated_at,cell.id FOR UPDATE OF cell SKIP LOCKED LIMIT 1`)).rows[0];
      if(!row){await c.query("COMMIT");return;}
      const lease=randomUUID();await c.query("UPDATE rockdev.national_acquisition_cells SET lease_id=$2,lease_until=clock_timestamp()+interval '30 minutes' WHERE id=$1",[row.id,lease]);
      const work=await this.work(row.id,c);await c.query("COMMIT");return work;
    }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
  }
  private async work(id:string,c:Pick<DatabasePool,'query'>=this.pool) {
    const row=(await c.query<{cellId:string;leaseId:string;cellX:number;cellY:number;geography:unknown;coverage:unknown;configuration:unknown;receipt:unknown}>(`
      SELECT cell.id "cellId",cell.lease_id "leaseId",cell.cell_x "cellX",cell.cell_y "cellY",p.configuration,r.receipt,
        ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(cell.cell_x*8000,cell.cell_y*8000,(cell.cell_x+1)*8000,(cell.cell_y+1)*8000,3763),4326))::jsonb geography,
        ST_AsGeoJSON(preview.geometry)::jsonb coverage
      FROM rockdev.national_acquisition_cells cell JOIN rockdev.national_acquisition_plans p ON p.id=cell.plan_id
      JOIN rockdev.dgt_acquisition_previews preview ON preview.id=cell.preview_id
      JOIN rockdev.dgt_acquisition_receipts r ON r.job_id=cell.acquisition_job_id WHERE cell.id=$1`,[id])).rows[0];
    return NationalAcquisitionWorkSchema.parse(row);
  }
  async publish(input:unknown) {
    const b=z.object({cellId:z.string().uuid(),leaseId:z.string().uuid(),source:NationalDetectorSourceSchema,profile:NationalDetectorProfileSchema}).strict().parse(input);
    const c=await this.pool.connect();try{await c.query("BEGIN");
    await c.query("SELECT id FROM rockdev.national_acquisition_cells WHERE id=$1 FOR UPDATE",[b.cellId]);
    const retained=(await c.query<{source_manifest_sha256:string}>("SELECT source_manifest_sha256 FROM rockdev.national_source_acquisitions WHERE cell_id=$1",[b.cellId])).rows[0];
    if(retained){if(retained.source_manifest_sha256!==nationalDigest(b.source))throw new NationalDetectorError("source_conflict","cell already has different source evidence");await new NationalRawAssetsService(this.pool).register(retained.source_manifest_sha256,c);await c.query("COMMIT");return {replayed:true};}
    const work=await this.work(b.cellId,c);
    if(work.leaseId!==b.leaseId||!(await c.query("SELECT id FROM rockdev.national_acquisition_cells WHERE id=$1 AND lease_until>clock_timestamp() AND state='REGISTER' AND EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND NOT paused)",[b.cellId])).rowCount)
      throw new NationalDetectorError("lease_conflict","acquisition registration lease expired");
    const expected=work.receipt.objects.filter(a=>a.gdalProfile==='DGT_MDT_50CM_GEOTIFF_V1').map(a=>`${a.sha256}:${a.byteSize}`).sort();
    if(nationalDigest(b.source.assets.map(a=>`${a.sha256}:${a.byteSize}`).sort())!==nationalDigest([...new Set(expected)]))
      throw new NationalDetectorError("source_binding","native assets differ from the verified DGT receipt");
    if(b.source.assets.some(a=>a.acquisitionObjectKey!==`sha256/${a.sha256.slice(0,2)}/${a.sha256}`||a.downloadUrl!==null))
      throw new NationalDetectorError("source_binding","native inputs must use their exact retained content-addressed DGT objects");
    if(b.source.nativeCrs!=='EPSG:3763'||b.source.territory!=='MAINLAND'||b.source.resolutionMetres!==.5||b.source.verticalDatum!=='Cascais height datum'||
      b.source.license!=='CC BY 4.0'||b.profile.algorithmSha256!==work.configuration.algorithmSha256||
      nationalDigest(b.profile.configuration)!==nationalDigest(work.configuration.configuration)||nationalDigest(b.profile.geography)!==nationalDigest(work.geography)||
      nationalDigest(b.source.coverage)!==nationalDigest(work.coverage))throw new NationalDetectorError("source_binding","source geography, algorithm or native references differ from the plan");
    const result=await new NationalDetectorService(this.pool).register(b.source,b.profile,null,c);
      await c.query(`INSERT INTO rockdev.national_source_acquisitions(source_manifest_sha256,acquisition_job_id,cell_id,receipt_sha256)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[result.sourceManifestSha256,work.receipt.jobId,b.cellId,work.receipt.receiptSha256]);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='COMPLETED',source_manifest_sha256=$2,lease_id=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE id=$1 AND state<>'COMPLETED'",[b.cellId,result.sourceManifestSha256]);
      await new NationalRawAssetsService(this.pool).register(result.sourceManifestSha256,c);
      await c.query("COMMIT");return {...result,replayed:false};
    }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
  }
  async failed(id:string,lease:string) {
    await this.pool.query("UPDATE rockdev.national_acquisition_cells SET lease_id=NULL,lease_until=NULL,retry_after=clock_timestamp()+interval '15 minutes',failure_code='source_preparation_failed',updated_at=clock_timestamp() WHERE id=$1 AND lease_id=$2 AND state='REGISTER'",[id,lease]);
  }
}
