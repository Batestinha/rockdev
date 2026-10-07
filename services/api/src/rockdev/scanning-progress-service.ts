import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {z} from 'zod';
import {
  ScanningCountsSchema,ScanningNotificationsSchema,ScanningResumeRequestSchema,ScanningSkipRequestSchema,ScanningManualRequestSchema,ScanningManualOrderRequestSchema,
} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';
import {captureScanningInputs,policyMaskForCell,scanningInputs,scanningLock} from './scanning-plan-service.js';

type Control={execution_id:string|null;revision:string;paused:boolean;pause_generation:string};
type Stage={stage_id:string;name:string;kind:'GROUP'|'STAGE';ancestors:string[];state:string;pause_after_completion:boolean;total:number;resolved:number;
  scanned:number;skipped:number;unavailable:number;blocked:number;partial:number;excluded_square_metres:number;unresolved:number};
function counts(row:Stage){
  return ScanningCountsSchema.parse({total:row.total,resolved:row.resolved,scanned:row.scanned,skipped:row.skipped,
    unavailable:row.unavailable,blocked:row.blocked,partial:row.partial,excludedSquareMetres:row.excluded_square_metres});
}
type Completion={stageId:string|null;manualRequestId:string|null;name:string;counts:ReturnType<typeof counts>;pause:boolean};

/** The control row serializes this transition with every claim and edit. */
export async function reconcileScanningProgress(db:DiscoveryDatabase,limit=64){
  await scanningLock(db);
  const control=(await db.query<Control>('SELECT * FROM rockdev.scanning_control')).rows[0]!;
  const dirty=(await db.query<{cell_x:number;cell_y:number}>(`SELECT cell_x,cell_y FROM rockdev.scanning_dirty_cells
    ORDER BY changed_at,cell_x,cell_y FOR UPDATE SKIP LOCKED LIMIT $1`,[Math.min(256,Math.max(1,limit))])).rows;
  for(const cell of dirty){
    if(control.execution_id)await db.query(`WITH desired AS MATERIALIZED (
      SELECT p.execution_id,p.cell_x,p.cell_y,rockdev.scanning_cell_resolution(p.cell_x,p.cell_y,r.inputs,c.mask,p.execution_id) detail
      FROM rockdev.scanning_cell_progress p JOIN rockdev.scanning_executions e ON e.id=p.execution_id
      JOIN rockdev.scanning_plan_revisions r ON r.revision=e.revision JOIN rockdev.scanning_plan_cells c
        ON c.revision=r.revision AND c.cell_x=p.cell_x AND c.cell_y=p.cell_y
      WHERE p.execution_id=$1 AND p.cell_x=$2 AND p.cell_y=$3 AND p.state IN ('PENDING','BLOCKED'))
      UPDATE rockdev.scanning_cell_progress p SET state=d.detail->>'state',reason=d.detail->>'reason',detail=d.detail,updated_at=clock_timestamp()
      FROM desired d WHERE p.execution_id=d.execution_id AND p.cell_x=d.cell_x AND p.cell_y=d.cell_y`,
      [control.execution_id,cell.cell_x,cell.cell_y]);
    await db.query(`WITH desired AS MATERIALIZED (
      SELECT m.request_id,rockdev.scanning_cell_resolution(m.cell_x,m.cell_y,b.inputs,m.mask) detail
      FROM rockdev.scanning_manual_cells m JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
      WHERE m.cell_x=$1 AND m.cell_y=$2 AND m.state IN ('PENDING','BLOCKED'))
      UPDATE rockdev.scanning_manual_cells m SET state=d.detail->>'state',reason=d.detail->>'reason',detail=d.detail
      FROM desired d WHERE m.request_id=d.request_id AND m.cell_x=$1 AND m.cell_y=$2`,[cell.cell_x,cell.cell_y]);
    await db.query('DELETE FROM rockdev.scanning_dirty_cells WHERE cell_x=$1 AND cell_y=$2',[cell.cell_x,cell.cell_y]);
  }
  const events:Completion[]=[];
  // Completing one batch unlocks the next. Re-read in a bounded loop so
  // overlapping selections with already satisfied cells each retain their own
  // completion receipt in the same reconciliation pass.
  for(let completedManual=0;completedManual<100;completedManual++){
  const manual=(await db.query<{id:string;legacy_request_id:string|null;pause_after_completion:boolean;counts:ReturnType<typeof counts>}>(`SELECT b.id,b.legacy_request_id,b.pause_after_completion,
    jsonb_build_object('total',count(*),'resolved',count(*) FILTER(WHERE m.state IN ('SCANNED','SKIPPED','UNAVAILABLE')),
      'scanned',count(*) FILTER(WHERE m.state='SCANNED'),'skipped',count(*) FILTER(WHERE m.state='SKIPPED'),
      'unavailable',count(*) FILTER(WHERE m.state='UNAVAILABLE'),'blocked',count(*) FILTER(WHERE m.state='BLOCKED'),
      'partial',count(*) FILTER(WHERE (m.mask->>'excludedCoreSquareMetres')::float>0 AND NOT (m.mask->>'fullyExcluded')::boolean),
      'excludedSquareMetres',coalesce(sum((m.mask->>'excludedCoreSquareMetres')::float),0)) counts
    FROM rockdev.scanning_manual_batches b JOIN rockdev.scanning_manual_progress p ON p.request_id=b.id
    JOIN rockdev.scanning_manual_cells m ON m.request_id=b.id WHERE p.completed_at IS NULL AND rockdev.scanning_manual_ready(b.id)
    GROUP BY b.id HAVING bool_and(m.state IN ('SCANNED','SKIPPED','UNAVAILABLE')) ORDER BY min(b.created_at),b.id LIMIT 100`)).rows;
  if(!manual.length)break;
  for(const batch of manual){
    await db.query('UPDATE rockdev.scanning_manual_progress SET completed_at=clock_timestamp() WHERE request_id=$1',[batch.id]);
    events.push({stageId:null,manualRequestId:batch.id,name:batch.legacy_request_id?'Continued manual selection':'Manual selection',counts:ScanningCountsSchema.parse(batch.counts),pause:batch.pause_after_completion});
  }
  }
  if(control.execution_id){
    const stages=(await db.query<Stage>(`SELECT p.*,s.name,s.kind,s.ancestors,s.pause_after_completion FROM rockdev.scanning_stage_progress p
      JOIN rockdev.scanning_plan_stages s ON s.revision=$2 AND s.id=p.stage_id
      WHERE p.execution_id=$1 ORDER BY s.ordinal`,[control.execution_id,control.revision])).rows;
    let completedAncestors:string[]=[];
    for(const stage of stages){
      if(stage.state==='COMPLETED')continue;
      if(!(await db.query<{allowed:boolean}>('SELECT rockdev.scanning_stage_allowed($1) allowed',[stage.stage_id])).rows[0]!.allowed)break;
      const pausing=control.paused||events.some(e=>e.pause);
      if(stage.state==='WAITING'&&pausing&&!(stage.kind==='GROUP'&&completedAncestors.includes(stage.stage_id)&&stage.total===stage.resolved))break;
      if(stage.state==='WAITING'){
        await db.query("UPDATE rockdev.scanning_stage_progress SET state='ACTIVE' WHERE execution_id=$1 AND stage_id=$2",[control.execution_id,stage.stage_id]);
        stage.state='ACTIVE';
      }
      if(stage.total!==stage.resolved||stage.unresolved>0)break;
      await db.query("UPDATE rockdev.scanning_stage_progress SET state='COMPLETED',completed_at=clock_timestamp() WHERE execution_id=$1 AND stage_id=$2",[control.execution_id,stage.stage_id]);
      events.push({stageId:stage.stage_id,manualRequestId:null,name:stage.name,counts:counts(stage),pause:stage.pause_after_completion});
      completedAncestors=stage.ancestors;
    }
  }
  const shouldPause=events.some(e=>e.pause),generation=Number(control.pause_generation)+Number(shouldPause);
  if(shouldPause)await db.query('UPDATE rockdev.scanning_control SET paused=true,pause_generation=$1,updated_at=clock_timestamp()',[generation]);
  for(const event of events)await db.query(`INSERT INTO rockdev.scanning_completion_events
    (id,execution_id,stage_id,manual_request_id,name,counts,paused,pause_generation) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
    [randomUUID(),event.stageId?control.execution_id:null,event.stageId,event.manualRequestId,event.name,JSON.stringify(event.counts),control.paused||shouldPause,generation]);
  return {reconciled:dirty.length,completed:events.length};
}

async function retainedCommand(db:DiscoveryDatabase,id:string,sha:string){
  const prior=(await db.query<{request_sha256:string;response:unknown}>('SELECT request_sha256,response FROM rockdev.scanning_commands WHERE id=$1',[id])).rows[0];
  if(prior&&prior.request_sha256!==sha)discoveryFail('scanning_command_conflict','This request ID identifies a different scanning command');
  return prior;
}
export async function resumeScanningPlan(pool:DatabasePool,actor:string|null,raw:unknown){
  const request=ScanningResumeRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async db=>{
    await scanningLock(db);const prior=await retainedCommand(db,request.requestId,sha);if(prior)return prior.response;
    // Process committed lifecycle events before validating the administrator's
    // pause token. An older tab cannot clear a newly completed manual batch.
    await reconcileScanningProgress(db);
    const control=(await db.query<Control>('SELECT * FROM rockdev.scanning_control')).rows[0]!;
    if(Number(control.pause_generation)!==request.expectedGeneration)discoveryFail('pause_generation_conflict','Another completion changed the pause; refresh before resuming');
    await db.query('UPDATE rockdev.scanning_control SET paused=false,updated_at=clock_timestamp()');
    const response={resumed:true,pauseGeneration:Number(control.pause_generation)};
    await db.query("INSERT INTO rockdev.scanning_commands(id,kind,actor_user_id,request_sha256,response) VALUES($1,'RESUME',$2,$3,$4)",
      [request.requestId,actor,sha,JSON.stringify(response)]);
    await reconcileScanningProgress(db);return response;
  });
}
export async function skipScanningCells(pool:DatabasePool,actor:string,raw:unknown){
  const request=ScanningSkipRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  if(new Set(request.cells.map(c=>c.x+':'+c.y)).size!==request.cells.length)discoveryFail('scan_cells_duplicate','Select each cell once');
  return discoveryTransaction(pool,async db=>{
    await scanningLock(db);const prior=await retainedCommand(db,request.requestId,sha);if(prior)return prior.response;
    if(request.executionId&&!(await db.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id=$1',[request.executionId])).rowCount)
      discoveryFail('plan_revision_conflict','Only the current execution can be administratively skipped');
    const response={skipped:request.cells.length};
    await db.query("INSERT INTO rockdev.scanning_commands(id,kind,actor_user_id,request_sha256,response) VALUES($1,'SKIP',$2,$3,$4)",[request.requestId,actor,sha,JSON.stringify(response)]);
    for(const cell of request.cells){
      if(request.manualRequestId){
        const changed=await db.query(`UPDATE rockdev.scanning_manual_cells SET state='SKIPPED',reason=$4,detail=jsonb_build_object('administrative',true,'commandId',$5::text)
          WHERE request_id=$1 AND cell_x=$2 AND cell_y=$3 AND state IN ('PENDING','BLOCKED')`,[request.manualRequestId,cell.x,cell.y,request.reason,request.requestId]);
        if(!changed.rowCount)discoveryFail('manual_cell_resolved','Choose unresolved cells from this manual batch');
        await db.query('INSERT INTO rockdev.scanning_manual_administrative_skips(command_id,request_id,cell_x,cell_y,reason) VALUES($1,$2,$3,$4,$5)',
          [request.requestId,request.manualRequestId,cell.x,cell.y,request.reason]);
        continue;
      }
      if(!(await db.query('SELECT 1 FROM rockdev.scanning_cell_progress WHERE execution_id=$1 AND cell_x=$2 AND cell_y=$3',
        [request.executionId,cell.x,cell.y])).rowCount)discoveryFail('plan_cell_unassigned','The selected cell is outside this automatic execution');
      await db.query('INSERT INTO rockdev.scanning_administrative_skips(request_id,execution_id,cell_x,cell_y,reason) VALUES($1,$2,$3,$4,$5)',
        [request.requestId,request.executionId,cell.x,cell.y,request.reason]);
      await db.query('INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y) VALUES($1,$2) ON CONFLICT DO NOTHING',[cell.x,cell.y]);
    }
    await reconcileScanningProgress(db,100);return response;
  });
}
export async function requestScanningManualBatch(pool:DatabasePool,actor:string,raw:unknown,client?:PoolClient){
  const request=ScanningManualRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  if(new Set(request.cells.map(c=>c.x+':'+c.y)).size!==request.cells.length)discoveryFail('scan_cells_duplicate','Select each cell once');
  return discoveryTransaction(pool,async db=>{
    await scanningLock(db);
    const previous=(await db.query<{request_sha256:string}>('SELECT request_sha256 FROM rockdev.scanning_manual_batches WHERE id=$1',[request.requestId])).rows[0];
    if(previous){if(previous.request_sha256!==sha)discoveryFail('scan_request_conflict','This request ID identifies another manual batch');return {requestId:request.requestId,requested:request.cells.length};}
    const outstanding=Number((await db.query<{n:string}>(`SELECT count(*) n FROM rockdev.scanning_manual_cells m WHERE state IN ('PENDING','BLOCKED')`)).rows[0]!.n);
    if(outstanding+request.cells.length>100)discoveryFail('manual_queue_bound','At most 100 manual batch cells may remain pending');
    const inputs=await scanningInputs(db);
    if(!inputs)discoveryFail('scanning_plan_inactive','Apply a scanning plan before submitting a versioned manual batch');
    if(request.afterStageId)await validateManualStage(db,request.afterStageId);
    const defaultPause=(await db.query(`SELECT (r.plan->'manual'->>'pauseAfterCompletion')::boolean value
      FROM rockdev.scanning_control c JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision`)).rows[0]!.value as boolean;
    await db.query('INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,pause_after_completion,inputs) VALUES($1,$2,$3,$4,$5)',
      [request.requestId,actor,sha,request.pauseAfterCompletion??defaultPause,JSON.stringify(inputs)]);
    await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[request.requestId]);
    if(request.afterStageId!==undefined)await db.query('UPDATE rockdev.scanning_manual_order SET follows_default=false,after_stage_id=$2 WHERE request_id=$1',
      [request.requestId,request.afterStageId]);
    for(const cell of request.cells){
      const mask=await policyMaskForCell(db,[cell.x*512,cell.y*512,(cell.x+1)*512,(cell.y+1)*512],'EPSG:3763',256,inputs);
      await db.query('INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask) VALUES($1,$2,$3,$4)',[request.requestId,cell.x,cell.y,JSON.stringify(mask)]);
      await db.query('INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y) VALUES($1,$2) ON CONFLICT DO NOTHING',[cell.x,cell.y]);
    }
    await reconcileScanningProgress(db,100);return {requestId:request.requestId,requested:request.cells.length};
  },client);
}

async function validateManualStage(db:DiscoveryDatabase,id:string){
  if(!(await db.query(`SELECT 1 FROM rockdev.scanning_control c JOIN rockdev.scanning_plan_stages s ON s.revision=c.revision
    WHERE s.id=$1 AND s.parent_id IS NULL`,[id])).rowCount)
    discoveryFail('manual_order_stage','Choose a top-level stage or group from the current plan');
}
/** Continue a falsely completed, unregistered batch without rewriting its
 * immutable request or completion receipt. Operator-only, explicitly audited. */
export async function recoverUnregisteredManualBatch(pool:DatabasePool,actor:string,raw:unknown){
  const request=z.object({requestId:z.string().uuid(),originalRequestId:z.string().uuid(),
    reason:z.string().min(16).max(500)}).strict().parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async db=>{
    await scanningLock(db);
    const prior=await retainedCommand(db,request.requestId,sha);if(prior)return prior.response;
    if((await db.query(`SELECT id FROM rockdev.scanning_commands WHERE kind='MANUAL_REGISTRATION_RECOVERY'
      AND response->>'originalRequestId'=$1 LIMIT 1`,[request.originalRequestId])).rowCount)
      discoveryFail('manual_recovery_exists','This original selection already has a recovery continuation');
    const original=(await db.query<{inputs:unknown;pause_after_completion:boolean;completed_at:Date|null}>(`SELECT b.inputs,b.pause_after_completion,p.completed_at
      FROM rockdev.scanning_manual_batches b JOIN rockdev.scanning_manual_progress p ON p.request_id=b.id WHERE b.id=$1`,[request.originalRequestId])).rows[0];
    if(!original?.completed_at)discoveryFail('manual_recovery_ineligible','Choose a completed selection with a false no-data verdict');
    const cells=(await db.query<{cell_x:number;cell_y:number;mask:unknown;state:string;reason:string|null;detail:{requiredScans?:number};current:{state:string;reason:string}}>(`SELECT m.*,
      rockdev.scanning_cell_resolution(m.cell_x,m.cell_y,$2::jsonb,m.mask) current
      FROM rockdev.scanning_manual_cells m WHERE m.request_id=$1 ORDER BY cell_x,cell_y`,
      [request.originalRequestId,JSON.stringify(original.inputs)])).rows;
    if(!cells.length||cells.some(c=>c.state!=='UNAVAILABLE'||c.reason!=='VERIFIED_NO_USABLE_DATA'||c.detail.requiredScans!==0
      ||c.current.state!=='PENDING'||c.current.reason!=='REQUIRED_INPUT_UNRESOLVED'))
      discoveryFail('manual_recovery_ineligible','Every recovered cell must have an unverified no-data verdict and still need source registration');
    const outstanding=Number((await db.query(`SELECT count(*) n FROM rockdev.scanning_manual_cells WHERE state IN ('PENDING','BLOCKED')`)).rows[0]!.n);
    if(outstanding+cells.length>100)discoveryFail('manual_queue_bound','At most 100 manual batch cells may remain pending');
    await db.query(`INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,pause_after_completion,inputs)
      VALUES($1,$2,$3,$4,$5)`,[request.requestId,actor,sha,original.pause_after_completion,JSON.stringify(original.inputs)]);
    await db.query('INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES($1)',[request.requestId]);
    await db.query(`UPDATE rockdev.scanning_manual_order next SET position=original.position,
      after_stage_id=original.after_stage_id,follows_default=original.follows_default
      FROM rockdev.scanning_manual_order original WHERE next.request_id=$1 AND original.request_id=$2`,
      [request.requestId,request.originalRequestId]);
    for(const cell of cells){
      await db.query('INSERT INTO rockdev.scanning_manual_cells(request_id,cell_x,cell_y,mask) VALUES($1,$2,$3,$4)',
        [request.requestId,cell.cell_x,cell.cell_y,JSON.stringify(cell.mask)]);
      await db.query('INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y) VALUES($1,$2) ON CONFLICT DO NOTHING',[cell.cell_x,cell.cell_y]);
    }
    const response={requestId:request.requestId,originalRequestId:request.originalRequestId,requested:cells.length,
      reason:request.reason,originalCompletedAt:original.completed_at.toISOString(),preservedOriginal:true};
    await db.query(`INSERT INTO rockdev.scanning_commands(id,kind,actor_user_id,request_sha256,response)
      VALUES($1,'MANUAL_REGISTRATION_RECOVERY',$2,$3,$4)`,[request.requestId,actor,sha,JSON.stringify(response)]);
    await reconcileScanningProgress(db,100);
    return response;
  });
}
/** Ordering changes admission only. Running leases, frozen inputs and receipts
 * are never cancelled, rewritten or replayed by a queue edit. */
export async function orderScanningManualBatches(pool:DatabasePool,actor:string,raw:unknown){
  const request=ScanningManualOrderRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async db=>{
    await scanningLock(db);
    const prior=await retainedCommand(db,request.requestId,sha);if(prior)return prior.response;
    const control=(await db.query<{revision:string;manual_order_generation:string}>('SELECT revision,manual_order_generation FROM rockdev.scanning_control')).rows[0]!;
    if(Number(control.revision)!==request.expectedRevision||Number(control.manual_order_generation)!==request.expectedGeneration)
      discoveryFail('manual_order_conflict','The plan or manual queue changed. Refresh before reordering.');
    const pending=(await db.query<{request_id:string}>('SELECT request_id FROM rockdev.scanning_manual_progress WHERE completed_at IS NULL')).rows;
    if(pending.length!==request.order.length||pending.some(p=>!request.order.some(item=>item.manualRequestId===p.request_id)))
      discoveryFail('manual_order_conflict','A batch was added or completed. Refresh before reordering.');
    for(const stage of new Set(request.order.map(item=>item.afterStageId).filter((id):id is string=>id!==null)))await validateManualStage(db,stage);
    for(const [position,item] of request.order.entries())await db.query(`UPDATE rockdev.scanning_manual_order
      SET after_stage_id=$2,position=$3,follows_default=false WHERE request_id=$1`,[item.manualRequestId,item.afterStageId,position]);
    const generation=Number(control.manual_order_generation)+1;
    await db.query('UPDATE rockdev.scanning_control SET manual_order_generation=$1,updated_at=clock_timestamp()',[generation]);
    const response={manualOrderGeneration:generation,order:request.order};
    await db.query("INSERT INTO rockdev.scanning_commands(id,kind,actor_user_id,request_sha256,response) VALUES($1,'MANUAL_ORDER',$2,$3,$4)",
      [request.requestId,actor,sha,JSON.stringify(response)]);
    await reconcileScanningProgress(db);return response;
  });
}

export async function scanningNotifications(db:DiscoveryDatabase,actor:string,raw:unknown){
  const query=z.object({before:z.coerce.number().int().positive().optional(),limit:z.coerce.number().int().min(1).max(50).default(30)}).strict().parse(raw);
  const summary=(await db.query<{high_water:string;unread:string}>(`SELECT (SELECT coalesce(max(sequence),0) FROM rockdev.scanning_completion_events) high_water,
    (SELECT count(*) FROM rockdev.scanning_completion_events e WHERE sequence>coalesce((SELECT sequence FROM rockdev.scanning_notification_watermarks WHERE actor_user_id=$1),0)
      AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_notification_reads r WHERE r.actor_user_id=$1 AND r.event_id=e.id)) unread`,[actor])).rows[0]!;
  const rows=(await db.query(`SELECT sequence::int,id,execution_id "executionId",stage_id "stageId",manual_request_id "manualRequestId",
    name,completed_at "completedAt",counts,paused,pause_generation::int "pauseGeneration",
    (sequence<=coalesce((SELECT sequence FROM rockdev.scanning_notification_watermarks WHERE actor_user_id=$1),0)
      OR EXISTS(SELECT 1 FROM rockdev.scanning_notification_reads r WHERE r.actor_user_id=$1 AND r.event_id=e.id)) read
    FROM rockdev.scanning_completion_events e WHERE ($2::bigint IS NULL OR sequence<$2) ORDER BY sequence DESC LIMIT $3`,
    [actor,query.before??null,query.limit+1])).rows;
  const more=rows.length>query.limit,items=rows.slice(0,query.limit).map(row=>({...row,
    completedAt:(row.completedAt as Date).toISOString(),href:row.stageId?`/?view=map&panel=discovery&scanningStage=${row.stageId}`:`/?view=map&panel=discovery&manualRequest=${row.manualRequestId}`}));
  return ScanningNotificationsSchema.parse({items,unread:Number(summary.unread),highWater:Number(summary.high_water),
    nextBefore:more?items.at(-1)!.sequence:null});
}
export async function readScanningNotifications(db:DiscoveryDatabase,actor:string,raw:unknown){
  const request=z.union([z.object({ids:z.array(z.string().uuid()).min(1).max(50)}).strict(),
    z.object({throughSequence:z.number().int().nonnegative()}).strict()]).parse(raw);
  if('ids' in request)await db.query(`INSERT INTO rockdev.scanning_notification_reads(actor_user_id,event_id)
    SELECT $1,id FROM rockdev.scanning_completion_events WHERE id=ANY($2::uuid[]) ON CONFLICT DO NOTHING`,[actor,request.ids]);
  else await db.query(`INSERT INTO rockdev.scanning_notification_watermarks(actor_user_id,sequence)
    SELECT $1,least($2,coalesce(max(sequence),0)) FROM rockdev.scanning_completion_events
    ON CONFLICT(actor_user_id) DO UPDATE SET sequence=greatest(rockdev.scanning_notification_watermarks.sequence,excluded.sequence),read_at=clock_timestamp()`,
    [actor,request.throughSequence]);
  return {recorded:true};
}
