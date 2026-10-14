import type {PoolClient} from 'pg';
import {pointDownloadPlan} from './incremental-source-service.js';
import {scanningEligibleAcquisitionIdsCtes} from './scanning-acquisition-frontier.js';

/** Pure, bounded plan shared by host admission and claims. No pins,
 * reservations, retries, credentials, or inventory reads from the filesystem. */
export async function acquisitionWorkPlan(db:Pick<PoolClient,'query'>){
 const frontier=await pointDownloadPlan(db);
 if((await db.query('SELECT 1 FROM rockdev.dgt_acquisition_claims WHERE rockdev.dgt_claim_live(id) LIMIT 1')).rowCount)
  return {jobs:[] as {id:string;native:boolean;state:string;complete:boolean}[],frontier:{...frontier,orders:new Map<string,number[]>(),missing:[]}};
 const rows=(await db.query<{id:string;native:boolean;state:string;complete:boolean}>(`${scanningEligibleAcquisitionIdsCtes}
  SELECT job.id,latest.state,
   EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a JOIN rockdev.national_acquisition_plans p ON p.id=a.plan_id
     WHERE a.acquisition_job_id=job.id AND p.configuration->>'engine'='POINT_CLOUD_V1') native,
   (SELECT count(*) FROM rockdev.dgt_raw_publications WHERE job_id=job.id)=
     (SELECT count(*) FROM rockdev.dgt_acquisition_inventory WHERE preview_id=job.preview_id) complete
  FROM rockdev.dgt_acquisition_jobs job
  JOIN LATERAL(SELECT state FROM rockdev.dgt_acquisition_job_events WHERE job_id=job.id
    ORDER BY occurred_at DESC,recorded_at DESC,id DESC LIMIT 1)latest ON true
  WHERE latest.state IN('QUEUED','DOWNLOADING','VALIDATING','PUBLISHING','CANCEL_REQUESTED')
   AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='ACQUISITION' AND r.job_id=job.id)
   AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_claims c WHERE c.job_id=job.id AND rockdev.dgt_claim_live(c.id))
   AND (latest.state='CANCEL_REQUESTED' OR rockdev.dgt_acquisition_needed(job.id) AND NOT EXISTS(
    SELECT 1 FROM rockdev.national_acquisition_cells a LEFT JOIN eligible_ids eligible ON eligible.id=a.id
    WHERE a.acquisition_job_id=job.id AND (eligible.id IS NULL OR a.retry_after>clock_timestamp())))
  ORDER BY (SELECT rockdev.discovery_acquisition_request_at(a) FROM rockdev.national_acquisition_cells a WHERE a.acquisition_job_id=job.id) NULLS LAST,
   job.queued_at,job.id LIMIT 64`)).rows;
 const jobs=rows.filter(r=>!r.native||r.state==='CANCEL_REQUESTED'||(frontier.orders.get(r.id)?.length??0)>0||r.complete);
 const missing=frontier.missing.length?(await db.query<{sha256:string}>(`SELECT wanted.sha256 FROM unnest($1::text[]) wanted(sha256)
  LEFT JOIN rockdev.national_raw_cache raw USING(sha256)
  WHERE raw.sha256 IS NULL OR raw.eviction_id IS NULL AND raw.retry_after<=clock_timestamp()
   AND (raw.lease_until IS NULL OR raw.lease_until<=clock_timestamp())`,[frontier.missing])).rows.map(r=>r.sha256):[];
 return {jobs,frontier:{...frontier,missing}};
}
