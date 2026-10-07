import {ScanningManualAmendRequestSchema,ScanPolicyMaskSchema,type PriorityCell} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';
import {readScanningInputs,policyMaskForCell,scanningLock} from './scanning-plan-service.js';
import {reconcileScanningProgress} from './scanning-progress-service.js';

type Cell={cell_x:number;cell_y:number;mask:unknown;state:string;reason:string|null;detail:Record<string,unknown>};
export async function manualBatchForEdit(db:DiscoveryDatabase,id:string){
  const row=(await db.query<{inputs:unknown;pause_after_completion:boolean;withdrawn:boolean}>(`SELECT b.inputs,b.pause_after_completion,
    EXISTS(SELECT 1 FROM rockdev.scanning_manual_amendments a WHERE a.request_id=b.id) withdrawn
    FROM rockdev.scanning_manual_batches b WHERE b.id=$1`,[id])).rows[0];
  if(!row)discoveryFail('manual_batch_missing','This manual selection no longer exists. Refresh the plan.');
  if(row.withdrawn)discoveryFail('manual_edit_conflict','This selection was edited or removed. Refresh the plan.');
  const cells=(await db.query<Cell>('SELECT cell_x,cell_y,mask,state,reason,detail FROM rockdev.scanning_manual_cells WHERE request_id=$1 ORDER BY cell_x,cell_y LIMIT 100',[id])).rows;
  return {...row,inputs:readScanningInputs(row.inputs),cells};
}
export async function prepareManualEditCells(db:DiscoveryDatabase,batch:Awaited<ReturnType<typeof manualBatchForEdit>>,cells:PriorityCell[]){
  if(new Set(cells.map(c=>`${c.x}:${c.y}`)).size!==cells.length)discoveryFail('scan_cells_duplicate','Select each cell once');
  const result:Cell[]=[];
  for(const cell of cells){
    const old=batch.cells.find(c=>c.cell_x===cell.x&&c.cell_y===cell.y);
    const mask=old?ScanPolicyMaskSchema.parse(old.mask):await policyMaskForCell(db,[cell.x*512,cell.y*512,(cell.x+1)*512,(cell.y+1)*512],'EPSG:3763',256,batch.inputs);
    if(old&&!['PENDING','BLOCKED'].includes(old.state)){result.push(old);continue;}
    const detail=(await db.query<{detail:Record<string,unknown>}>('SELECT rockdev.scanning_cell_resolution($1,$2,$3,$4) detail',
      [cell.x,cell.y,JSON.stringify(batch.inputs),JSON.stringify(mask)])).rows[0]!.detail;
    result.push({cell_x:cell.x,cell_y:cell.y,mask,state:String(detail.state),reason:typeof detail.reason==='string'?detail.reason:null,detail});
  }
  return result;
}
/** Freeze a replacement in the same slot and append a withdrawal receipt.
 * No request, completed scan, publication or original completion event is deleted. */
export async function amendScanningManualBatch(pool:DatabasePool,actor:string,raw:unknown){
  const request=ScanningManualAmendRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async db=>{
    await scanningLock(db);
    const prior=(await db.query<{request_sha256:string;response:unknown}>('SELECT request_sha256,response FROM rockdev.scanning_commands WHERE id=$1',[request.requestId])).rows[0];
    if(prior){if(prior.request_sha256!==sha)discoveryFail('scanning_command_conflict','This request ID identifies a different scanning command');return prior.response;}
    const control=(await db.query<{revision:string;manual_order_generation:string}>('SELECT revision,manual_order_generation FROM rockdev.scanning_control')).rows[0]!;
    if(Number(control.revision)!==request.expectedRevision||Number(control.manual_order_generation)!==request.expectedGeneration)
      discoveryFail('manual_edit_conflict','The plan or manual queue changed. Refresh before editing. Your draft is retained.');
    const batch=await manualBatchForEdit(db,request.manualRequestId);
    const next=request.action==='EDIT'?await prepareManualEditCells(db,batch,request.cells):[];
    if(request.action==='EDIT'){
      const outstanding=Number((await db.query<{n:string}>(`SELECT count(*) n FROM rockdev.scanning_manual_cells
        WHERE request_id<>$1 AND state IN ('PENDING','BLOCKED')`,[request.manualRequestId])).rows[0]!.n);
      if(outstanding+next.filter(c=>['PENDING','BLOCKED'].includes(c.state)).length>100)
        discoveryFail('manual_queue_bound','At most 100 manual batch cells may remain pending');
      await db.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,pause_after_completion,inputs)
        VALUES($1,$2,$3,$4,$5)`,[request.requestId,actor,sha,request.pauseAfterCompletion??batch.pause_after_completion,JSON.stringify(batch.inputs)]);
      await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[request.requestId]);
      await db.query(`UPDATE rockdev.scanning_manual_order next SET position=old.position,after_stage_id=old.after_stage_id,follows_default=old.follows_default
        FROM rockdev.scanning_manual_order old WHERE next.request_id=$1 AND old.request_id=$2`,[request.requestId,request.manualRequestId]);
      for(const c of next)await db.query(`INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask,state,reason,detail)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,[request.requestId,c.cell_x,c.cell_y,JSON.stringify(c.mask),c.state,c.reason,JSON.stringify(c.detail)]);
    }else await db.query('UPDATE rockdev.scanning_control SET manual_order_generation=manual_order_generation+1,updated_at=clock_timestamp()');
    const response={action:request.action,manualRequestId:request.manualRequestId,replacementRequestId:request.action==='EDIT'?request.requestId:null,
      requested:next.length,previousCells:batch.cells.map(c=>({x:c.cell_x,y:c.cell_y,state:c.state,reason:c.reason})),preservedCompletedWork:true};
    await db.query(`INSERT INTO rockdev.scanning_commands(id,kind,actor_user_id,request_sha256,response) VALUES($1,$2,$3,$4,$5)`,
      [request.requestId,'MANUAL_'+request.action,actor,sha,JSON.stringify(response)]);
    await db.query('INSERT INTO rockdev.scanning_manual_amendments(request_id,command_id,replacement_request_id) VALUES($1,$2,$3)',
      [request.manualRequestId,request.requestId,response.replacementRequestId]);
    // SKIPPED here only withdraws this request's unresolved priority. Preserve its
    // exact prior resolution alongside the command, and do not synthesize success.
    await db.query(`UPDATE rockdev.scanning_manual_cells SET state='SKIPPED',reason='MANUAL_SELECTION_WITHDRAWN',
      detail=jsonb_build_object('withdrawn',true,'commandId',$2::text,'previousState',state,'previousReason',reason,'previousDetail',detail)
      WHERE request_id=$1 AND state IN ('PENDING','BLOCKED')`,[request.manualRequestId,request.requestId]);
    await db.query('UPDATE rockdev.scanning_manual_progress SET completed_at=coalesce(completed_at,clock_timestamp()) WHERE request_id=$1',[request.manualRequestId]);
    for(const c of [...batch.cells,...next])await db.query('INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y) VALUES($1,$2) ON CONFLICT DO NOTHING',[c.cell_x,c.cell_y]);
    await reconcileScanningProgress(db,100);
    return response;
  });
}
