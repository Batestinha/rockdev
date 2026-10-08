import {requestScanningManualBatch} from './scanning-progress-service.js';
import {scanningLock} from './scanning-plan-service.js';
import {z} from 'zod';
import {PriorityCellsRequestSchema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';
import {previewPrioritySelection} from './discovery-selection-service.js';

export const pendingPriorityCells="m.state IN ('WAITING_DATA','QUEUED','RUNNING','WAITING_PUBLICATION','PUBLISHING','NEEDS_ATTENTION')";
const outstanding=`SELECT m.cell_x,m.cell_y,m.request_id,j.id
  FROM rockdev.discovery_manual_scan_cells m
  CROSS JOIN LATERAL rockdev.discovery_cell_work(m.cell_x,m.cell_y) j
  WHERE NOT rockdev.scanning_manual_only() AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) AND ${pendingPriorityCells} AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_work w
    WHERE w.request_id=m.request_id AND w.job_id=j.id) LIMIT 200`;

export async function pendingManualDiscoveryScans(db:DiscoveryDatabase) {
  return (await db.query<{pending:boolean}>(`SELECT EXISTS(${outstanding}) pending`)).rows[0]!.pending;
}
export async function queueManualDiscoveryScans(db:DiscoveryDatabase) {
  // Attach existing current work, including completed scans with retained rasters.
  // Prioritisation never creates an implicit rescan or changes immutable payloads.
  const rows=await db.query(outstanding);
  for(const row of rows.rows)await db.query(`INSERT INTO rockdev.discovery_manual_scan_work(request_id,cell_x,cell_y,job_id)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[row.request_id,row.cell_x,row.cell_y,row.id]);
  await refreshManualDiscoveryCells(db);return rows.rowCount??0;
}
export async function refreshManualDiscoveryCells(db:DiscoveryDatabase) {
  await db.query(`WITH desired AS MATERIALIZED (SELECT m.cell_x,m.cell_y,
    rockdev.discovery_cell_status(m.cell_x,m.cell_y,m.request_id) s FROM rockdev.discovery_manual_scan_cells m
    WHERE NOT rockdev.scanning_manual_only() AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) AND ${pendingPriorityCells}) UPDATE rockdev.discovery_manual_scan_cells m
    SET state=d.s->>'state',reason=d.s->>'reason',updated_at=clock_timestamp() FROM desired d
    WHERE m.cell_x=d.cell_x AND m.cell_y=d.cell_y AND (m.state,m.reason) IS DISTINCT FROM (d.s->>'state',d.s->>'reason')`);
}

export async function requestManualDiscoveryScans(pool:DatabasePool,actor:string,raw:unknown) {
  if((await pool.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL')).rowCount)return requestScanningManualBatch(pool,actor,raw);
  const request=PriorityCellsRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  if(new Set(request.cells.map(c=>`${c.x}:${c.y}`)).size!==request.cells.length)discoveryFail('scan_cells_duplicate','Select each scan cell once');
  return discoveryTransaction(pool,async c=>{
    await scanningLock(c);
    if((await c.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL')).rowCount)return requestScanningManualBatch(pool,actor,raw,c);
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('discovery-manual-scan-commands',0))");
    const old=(await c.query<{request_sha256:string;response:unknown}>('SELECT request_sha256,response FROM rockdev.discovery_manual_scan_commands WHERE id=$1',[request.requestId])).rows[0];
    if(old){if(old.request_sha256!==sha)discoveryFail('scan_request_conflict','This request ID already identifies another selection');return old.response;}
    const preview=await previewPrioritySelection(c,request.cells);
    if(!preview.canSubmit)discoveryFail('manual_queue_bound','At most 100 priority cells may be pending. Remove cells or wait for publication to finish.');
    const prepared=preview.cells.map(cell=>({...cell,state:cell.status.state,reason:cell.status.reason}));
    const response={requestId:request.requestId,requested:prepared.length,skipped:prepared.filter(c=>c.state==='SKIPPED').length};
    await c.query(`INSERT INTO rockdev.discovery_manual_scan_commands(id,actor_user_id,request_sha256,request,response) VALUES($1,$2,$3,$4,$5)`,
      [request.requestId,actor,sha,JSON.stringify(request),JSON.stringify(response)]);
    for(const cell of prepared)await c.query(`INSERT INTO rockdev.discovery_manual_scan_cells(cell_x,cell_y,request_id,state,reason) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(cell_x,cell_y) DO UPDATE SET request_id=excluded.request_id,state=excluded.state,reason=excluded.reason,
        requested_at=clock_timestamp(),updated_at=clock_timestamp() WHERE rockdev.discovery_manual_scan_cells.state NOT IN ('WAITING_DATA','QUEUED','RUNNING','WAITING_PUBLICATION','PUBLISHING','NEEDS_ATTENTION')`,
      [cell.x,cell.y,request.requestId,cell.state,cell.reason]);
    for(const cell of prepared)await c.query(`INSERT INTO rockdev.discovery_manual_scan_work(request_id,cell_x,cell_y,job_id)
      SELECT m.request_id,m.cell_x,m.cell_y,j.id FROM rockdev.discovery_manual_scan_cells m
      CROSS JOIN LATERAL rockdev.discovery_cell_work(m.cell_x,m.cell_y) j
      WHERE m.cell_x=$1 AND m.cell_y=$2 ON CONFLICT DO NOTHING`,[cell.x,cell.y]);
    await queueManualDiscoveryScans(c);return response;
  });
}

export async function controlDiscoveryScans(pool:DatabasePool,actor:string,raw:unknown) {
  const input=z.object({paused:z.boolean().optional(),automaticScanning:z.boolean().optional()}).strict()
    .refine(v=>v.paused!==undefined||v.automaticScanning!==undefined,'Choose a scanning control').parse(raw);
  if(input.automaticScanning===true)discoveryFail('scanning_plan_retired','Automatic expansion is retired; queue a manual selection');
  return discoveryTransaction(pool,async c=>{
    if(input.paused!==undefined)await c.query("UPDATE rockdev.national_processing_control SET paused=$1,updated_by=$2,updated_at=clock_timestamp() WHERE territory='MAINLAND'",[input.paused,actor]);
    if(input.automaticScanning!==undefined)await c.query("UPDATE rockdev.discovery_scan_control SET automatic_scanning=$1,updated_by=$2,updated_at=clock_timestamp() WHERE territory='MAINLAND'",[input.automaticScanning,actor]);
    await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
      VALUES($1,'rockdev.discovery.scanning.controlled','rockdev.discovery','MAINLAND',$2)`,[actor,JSON.stringify(input)]);
    return {recorded:true};
  });
}
