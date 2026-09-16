import {z} from 'zod';
import {UuidSchema,DiscoveryScanPayloadSchema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryFail,discoveryTransaction,discoveryUuid,type DiscoveryDatabase} from './discovery-support.js';
import {discoveryScanConfiguration} from './discovery-scan-policy.js';

const Cell=z.object({x:z.number().int().min(-4000).max(4000),y:z.number().int().min(-4000).max(4000)}).strict();
const ManualRequest=z.object({requestId:UuidSchema,cells:z.array(Cell).min(1).max(100)}).strict();
const active="m.state IN ('WAITING_DATA','QUEUED','RUNNING')";
const matches=`j.kind='SCAN' AND j.territory='MAINLAND'
  AND (coalesce(j.payload->'terrain',j.payload->'imagery')->'cell'->'bounds'->>0)::float=m.cell_x*512
  AND (coalesce(j.payload->'terrain',j.payload->'imagery')->'cell'->'bounds'->>1)::float=m.cell_y*512`;
const outstanding=`SELECT DISTINCT ON(m.cell_x,m.cell_y,CASE WHEN j.payload ? 'terrain' THEN 'LIDAR' ELSE 'VISUAL' END)
  m.cell_x,m.cell_y,m.request_id,j.id,j.state,j.payload FROM rockdev.discovery_manual_scan_cells m JOIN rockdev.discovery_jobs j ON ${matches}
  WHERE ${active} AND j.state<>'CANCELLED' AND NOT (j.payload->'configuration' ? 'manualRequestId')
    AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_jobs n WHERE n.kind='SCAN'
      AND n.state<>'CANCELLED' AND EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_work w WHERE w.job_id=n.id AND w.request_id=m.request_id AND w.cell_x=m.cell_x AND w.cell_y=m.cell_y)
      AND coalesce(n.payload->'terrain',n.payload->'imagery')->'cell'->'bounds'=coalesce(j.payload->'terrain',j.payload->'imagery')->'cell'->'bounds'
      AND (n.payload ? 'terrain')=(j.payload ? 'terrain'))
  ORDER BY m.cell_x,m.cell_y,CASE WHEN j.payload ? 'terrain' THEN 'LIDAR' ELSE 'VISUAL' END,j.queued_at DESC,j.id DESC LIMIT 200`;

export async function pendingManualDiscoveryScans(db:DiscoveryDatabase) {
  return (await db.query<{pending:boolean}>(`SELECT EXISTS(${outstanding}) pending`)).rows[0]!.pending;
}
export async function queueManualDiscoveryScans(db:DiscoveryDatabase) {
  const rows=await db.query<{cell_x:number;cell_y:number;request_id:string;id:string;state:string;payload:unknown}>(outstanding);
  for(const row of rows.rows) {
    let jobId=row.id;
    // Promote queued work in place. A deliberate request for an already scanned
    // cell gets a new immutable run; known empty/blocked input is not retried.
    if(row.state==='COMPLETED') {
      const base=DiscoveryScanPayloadSchema.parse(row.payload);
      const configuration:typeof base.configuration={...base.configuration,...discoveryScanConfiguration,manualRequestId:row.request_id};
      delete configuration.humanFindBoulderId;delete configuration.humanFindGeometryRevision;
      const payload={...base,configuration};
      const hash=discoveryDigest({kind:'SCAN',payload});jobId=discoveryUuid(hash);
      await db.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
        VALUES($1,$2,'SCAN',$3,$2,'MAINLAND',100) ON CONFLICT DO NOTHING`,[jobId,hash,JSON.stringify(payload)]);
    }
    await db.query(`INSERT INTO rockdev.discovery_manual_scan_work(request_id,cell_x,cell_y,job_id)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[row.request_id,row.cell_x,row.cell_y,jobId]);
  }
  await refreshManualDiscoveryCells(db);
  return rows.rowCount??0;
}
export async function refreshManualDiscoveryCells(db:DiscoveryDatabase) {
  await db.query(`WITH status AS (
    SELECT m.cell_x,m.cell_y,
      (SELECT count(*) FROM rockdev.discovery_jobs j WHERE ${matches} AND EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_work w WHERE w.job_id=j.id AND w.request_id=m.request_id AND w.cell_x=m.cell_x AND w.cell_y=m.cell_y) AND j.state<>'CANCELLED') total,
      (SELECT count(*) FROM rockdev.discovery_jobs j WHERE ${matches} AND EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_work w WHERE w.job_id=j.id AND w.request_id=m.request_id AND w.cell_x=m.cell_x AND w.cell_y=m.cell_y) AND j.state IN ('QUEUED','RUNNING')) pending,
      EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE ${matches} AND EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_work w WHERE w.job_id=j.id AND w.request_id=m.request_id AND w.cell_x=m.cell_x AND w.cell_y=m.cell_y) AND j.state='RUNNING') running,
      EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE ${matches} AND EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_work w WHERE w.job_id=j.id AND w.request_id=m.request_id AND w.cell_x=m.cell_x AND w.cell_y=m.cell_y) AND j.state='COMPLETED') completed,
      EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE ${matches} AND EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_work w WHERE w.job_id=j.id AND w.request_id=m.request_id AND w.cell_x=m.cell_x AND w.cell_y=m.cell_y) AND j.state='SKIPPED') skipped,
      (SELECT min(j.failure_code) FROM rockdev.discovery_jobs j WHERE ${matches} AND EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_work w WHERE w.job_id=j.id AND w.request_id=m.request_id AND w.cell_x=m.cell_x AND w.cell_y=m.cell_y) AND j.state='SKIPPED') skip_reason,
      EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells c WHERE m.cell_x*512<(c.cell_x+1)*8000 AND (m.cell_x+1)*512>c.cell_x*8000
        AND m.cell_y*512<(c.cell_y+1)*8000 AND (m.cell_y+1)*512>c.cell_y*8000
        AND c.state<>'EMPTY' AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions a WHERE a.cell_id=c.id)) waiting,
      EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells c WHERE m.cell_x*512<(c.cell_x+1)*8000 AND (m.cell_x+1)*512>c.cell_x*8000
        AND m.cell_y*512<(c.cell_y+1)*8000 AND (m.cell_y+1)*512>c.cell_y*8000 AND c.state='FAILED') failed
    FROM rockdev.discovery_manual_scan_cells m WHERE ${active}
  ), desired AS (SELECT *,CASE WHEN running THEN 'RUNNING' WHEN pending>0 THEN 'QUEUED'
    WHEN skipped THEN 'SKIPPED' WHEN failed THEN 'NEEDS_ATTENTION' WHEN waiting THEN 'WAITING_DATA'
    WHEN completed THEN 'COMPLETED' ELSE 'NO_DATA' END next_state FROM status)
  UPDATE rockdev.discovery_manual_scan_cells m SET state=s.next_state,
    reason=CASE WHEN s.next_state='SKIPPED' THEN s.skip_reason WHEN s.next_state='NO_DATA' THEN 'NO_VALID_SOURCE_PIXELS'
      WHEN s.next_state='NEEDS_ATTENTION' THEN 'SOURCE_ACQUISITION_FAILED' END,updated_at=clock_timestamp()
    FROM desired s WHERE m.cell_x=s.cell_x AND m.cell_y=s.cell_y AND m.state IS DISTINCT FROM s.next_state`);
}

export async function requestManualDiscoveryScans(pool:DatabasePool,actor:string,raw:unknown) {
  const request=ManualRequest.parse(raw),sha=discoveryDigest({actor,request});
  if(new Set(request.cells.map(c=>`${c.x}:${c.y}`)).size!==request.cells.length)discoveryFail('scan_cells_duplicate','Select each scan cell once');
  return discoveryTransaction(pool,async c=>{
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('discovery-manual-scan-commands',0))");
    const old=(await c.query<{request_sha256:string;response:unknown}>('SELECT request_sha256,response FROM rockdev.discovery_manual_scan_commands WHERE id=$1',[request.requestId])).rows[0];
    if(old){if(old.request_sha256!==sha)discoveryFail('scan_request_conflict','This request ID already identifies another selection');return old.response;}
    const pending=Number((await c.query(`SELECT count(*) n FROM rockdev.discovery_manual_scan_cells m WHERE ${active}`)).rows[0]!.n);
    if(pending+request.cells.length>100)discoveryFail('manual_queue_bound','At most 100 manual cells may be pending; let the current selection finish first');
    const prepared=[];
    for(const cell of request.cells) {
      const plan=await c.query(`SELECT 1 FROM rockdev.national_acquisition_cells c WHERE $1*512<(c.cell_x+1)*8000 AND ($1+1)*512>c.cell_x*8000
        AND $2*512<(c.cell_y+1)*8000 AND ($2+1)*512>c.cell_y*8000 LIMIT 1`,[cell.x,cell.y]);
      if(!plan.rowCount)discoveryFail('scan_cell_outside_survey','Choose cells within the mainland survey');
      const payload={terrain:{source:{nativeCrs:'EPSG:3763'},cell:{bounds:[cell.x*512,cell.y*512,(cell.x+1)*512,(cell.y+1)*512]}}};
      const gate=(await c.query<{gate:{decision:string;reason:string}}>("SELECT rockdev.discovery_scan_gate($1,'MAINLAND') gate",[JSON.stringify(payload)])).rows[0]!.gate;
      prepared.push({...cell,state:gate.decision==='SKIP'?'SKIPPED':'WAITING_DATA',reason:gate.decision==='SKIP'?gate.reason:null});
    }
    const response={requestId:request.requestId,requested:prepared.length,skipped:prepared.filter(c=>c.state==='SKIPPED').length};
    await c.query(`INSERT INTO rockdev.discovery_manual_scan_commands(id,actor_user_id,request_sha256,request,response) VALUES($1,$2,$3,$4,$5)`,
      [request.requestId,actor,sha,JSON.stringify(request),JSON.stringify(response)]);
    for(const cell of prepared)await c.query(`INSERT INTO rockdev.discovery_manual_scan_cells(cell_x,cell_y,request_id,state,reason) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(cell_x,cell_y) DO UPDATE SET request_id=excluded.request_id,state=excluded.state,reason=excluded.reason,
        requested_at=clock_timestamp(),updated_at=clock_timestamp() WHERE rockdev.discovery_manual_scan_cells.state NOT IN ('WAITING_DATA','QUEUED','RUNNING')`,
      [cell.x,cell.y,request.requestId,cell.state,cell.reason]);
    await queueManualDiscoveryScans(c);return response;
  });
}

export async function controlDiscoveryScans(pool:DatabasePool,actor:string,raw:unknown) {
  const input=z.object({paused:z.boolean().optional(),automaticScanning:z.boolean().optional()}).strict()
    .refine(v=>v.paused!==undefined||v.automaticScanning!==undefined,'Choose a scanning control').parse(raw);
  return discoveryTransaction(pool,async c=>{
    if(input.paused!==undefined)await c.query("UPDATE rockdev.national_processing_control SET paused=$1,updated_by=$2,updated_at=clock_timestamp() WHERE territory='MAINLAND'",[input.paused,actor]);
    if(input.automaticScanning!==undefined)await c.query("UPDATE rockdev.discovery_scan_control SET automatic_scanning=$1,updated_by=$2,updated_at=clock_timestamp() WHERE territory='MAINLAND'",[input.automaticScanning,actor]);
    await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
      VALUES($1,'rockdev.discovery.scanning.controlled','rockdev.discovery','MAINLAND',$2)`,[actor,JSON.stringify(input)]);
    return {recorded:true};
  });
}
