import {createHash} from 'node:crypto';
import * as C from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {AccessService} from '../access-service.js';
import {RockdevTrailService} from './trail-service.js';

type Receipt=C.RockdevOfflineOperationReceiptV12;
const sha=(value:unknown)=>createHash('sha256').update(C.canonicalJson(value)).digest('hex');
export class RockdevOfflineTrailSync{
  constructor(private readonly pool:DatabasePool,private readonly access:AccessService,private readonly trails:RockdevTrailService){}
  async submit(actor:string,raw:unknown){
    const batch=C.RockdevOfflineSyncBatchV12Schema.parse(raw),registration=await this.register(actor,batch);
    const committed=await this.status(actor,batch.batchId);
    if(committed&&committed.stage!=='RETRY_PENDING')return {...committed,replayed:true};
    const results:Receipt[]=[];
    for(const [ordinal,operation] of batch.operations.entries()){
      const dependencies=(operation.dependsOn??[]).map(id=>results.find(result=>result.operationId===id)!);
      for(const reference of operation.journalDependencies??[]){
        const row=(await this.pool.query<{device_id:string;receipt:unknown|null;request:unknown}>(`SELECT batch.device_id,receipt.receipt,identity.request
          FROM rockdev.offline_sync_batches_v9 batch JOIN rockdev.offline_sync_operation_identities_v9 identity ON identity.batch_id=batch.batch_id
          LEFT JOIN rockdev.offline_sync_operation_receipts_v9 receipt ON receipt.batch_id=batch.batch_id AND receipt.operation_id=identity.operation_id
          WHERE batch.actor_user_id=$1 AND batch.batch_id=$2 AND identity.operation_id=$3 AND batch.schema_version=12`,
          [actor,reference.batchId,reference.operationId])).rows[0];
        const checked=C.RockdevOfflineTrailOperationSchema.safeParse(row?.request);
        dependencies.push(!row?{operationId:reference.operationId,status:'DEFERRED',reason:'dependency_pending'}:
          row.device_id!==batch.deviceId||!checked.success||checked.data.trailId!==operation.trailId?
            {operationId:reference.operationId,status:'REJECTED',reason:'invalid_journal_dependency'}:
            row.receipt?C.RockdevOfflineOperationReceiptV12Schema.parse(row.receipt):{operationId:reference.operationId,status:'DEFERRED',reason:'dependency_pending'});
      }
      const blocked=dependencies.some(result=>result.status==='DEFERRED')?'DEFERRED':dependencies.some(result=>result.status!=='APPLIED')?'REJECTED':undefined;
      results.push(await this.process(actor,batch.batchId,ordinal,operation,blocked));
    }
    const receipt=C.RockdevOfflineSyncReceiptV12Schema.parse({schemaVersion:12,contract:C.ROCKDEV_OFFLINE_SYNC_V12_CONTRACT,batchId:batch.batchId,
      acceptedAt:registration.acceptedAt,replayed:registration.replayed,
      stage:results.some(r=>r.status==='DEFERRED')?'RETRY_PENDING':results.every(r=>r.status==='APPLIED')?'COMMITTED':'NEEDS_REVIEW',results});
    if(receipt.stage==='RETRY_PENDING')return receipt;
    await this.pool.query(`INSERT INTO rockdev.offline_sync_commits_v9(batch_id,stage,receipt) VALUES($1,$2,$3::jsonb) ON CONFLICT(batch_id) DO NOTHING`,
      [batch.batchId,receipt.stage,C.canonicalJson({...receipt,replayed:false})]);
    return {...(await this.status(actor,batch.batchId))!,replayed:registration.replayed};
  }
  async status(actor:string,batchId:string):Promise<C.RockdevOfflineSyncReceiptV12|undefined>{
    const row=(await this.pool.query<{payload:unknown;accepted_at:Date;receipt:unknown|null}>(`SELECT batch.payload,batch.accepted_at,commit.receipt
      FROM rockdev.offline_sync_batches_v9 batch LEFT JOIN rockdev.offline_sync_commits_v9 commit ON commit.batch_id=batch.batch_id
      WHERE batch.batch_id=$1 AND batch.actor_user_id=$2 AND batch.schema_version=12`,[batchId,actor])).rows[0];
    if(!row)return;if(row.receipt)return C.RockdevOfflineSyncReceiptV12Schema.parse(row.receipt);
    const batch=C.RockdevOfflineSyncBatchV12Schema.parse(row.payload),results=(await this.pool.query<{receipt:unknown}>(`
      SELECT receipt FROM rockdev.offline_sync_operation_receipts_v9 WHERE batch_id=$1 ORDER BY ordinal`,[batchId])).rows
      .map(item=>C.RockdevOfflineOperationReceiptV12Schema.parse(item.receipt));
    return C.RockdevOfflineSyncReceiptV12Schema.parse({schemaVersion:12,contract:C.ROCKDEV_OFFLINE_SYNC_V12_CONTRACT,batchId,
      acceptedAt:new Date(row.accepted_at).toISOString(),replayed:true,stage:'RETRY_PENDING',results:batch.operations.map(operation=>
        results.find(result=>result.operationId===operation.operationId)??{operationId:operation.operationId,status:'DEFERRED',reason:'awaiting_retry'})});
  }
  private async register(actor:string,batch:C.RockdevOfflineSyncBatchV12){const client=await this.pool.connect();
    try{await client.query('BEGIN');const hash=sha(batch),inserted=await client.query(`INSERT INTO rockdev.offline_sync_batches_v9
        (batch_id,actor_user_id,device_id,request_sha256,payload,created_at,schema_version) VALUES($1,$2,$3,$4,$5::jsonb,$6,12)
        ON CONFLICT(batch_id) DO NOTHING`,[batch.batchId,actor,batch.deviceId,hash,C.canonicalJson(batch),batch.createdAt]);
      const row=(await client.query<{actor_user_id:string;request_sha256:string;accepted_at:Date}>(`
        SELECT actor_user_id,request_sha256,accepted_at FROM rockdev.offline_sync_batches_v9 WHERE batch_id=$1`,[batch.batchId])).rows[0];
      if(!row||row.actor_user_id!==actor||row.request_sha256!==hash)throw new C.RockdevTrailError('idempotency_conflict','Batch identity was reused for different work.');
      for(const operation of batch.operations){await client.query(`INSERT INTO rockdev.offline_sync_operation_identities_v9
          (actor_user_id,operation_id,batch_id,request) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(actor_user_id,operation_id) DO NOTHING`,
          [actor,operation.operationId,batch.batchId,C.canonicalJson(operation)]);
        const identity=(await client.query<{batch_id:string;request:unknown}>(`SELECT batch_id,request FROM rockdev.offline_sync_operation_identities_v9
          WHERE actor_user_id=$1 AND operation_id=$2`,[actor,operation.operationId])).rows[0];
        if(!identity||identity.batch_id!==batch.batchId||C.canonicalJson(identity.request)!==C.canonicalJson(operation))
          throw new C.RockdevTrailError('idempotency_conflict','Operation identity already belongs to another saved request.');}
      await client.query('COMMIT');return {acceptedAt:new Date(row.accepted_at).toISOString(),replayed:inserted.rowCount===0};
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
  private async process(actor:string,batchId:string,ordinal:number,operation:C.RockdevOfflineTrailOperation,blocked?:'DEFERRED'|'REJECTED'):Promise<Receipt>{
    const client=await this.pool.connect();try{await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:trail-sync:${actor}:${operation.operationId}`]);
      const prior=(await client.query<{receipt:unknown}>(`SELECT receipt FROM rockdev.offline_sync_operation_receipts_v9 WHERE batch_id=$1 AND operation_id=$2`,
        [batchId,operation.operationId])).rows[0];
      if(prior){await client.query('COMMIT');return C.RockdevOfflineOperationReceiptV12Schema.parse(prior.receipt);}
      let result:Receipt;
      if(blocked)result={operationId:operation.operationId,status:blocked,reason:blocked==='DEFERRED'?'dependency_pending':'dependency_failed'};
      else{
        try{
          // Recover an already committed mutation even if its sync receipt was
          // interrupted. The service verifies the exact original request hash.
          const priorMutation=(await client.query(`SELECT 1 FROM rockdev.authored_trail_mutations WHERE actor_user_id=$1 AND mutation_id=$2`,[actor,operation.operationId])).rowCount;
          if(!priorMutation&&!(await this.access.check({userId:actor,applicationKey:'rockdev',permissionKey:'rockdev.curate'},{fresh:true})).allowed)
            result={operationId:operation.operationId,status:'REVOKED',reason:'grant_revoked',draftValue:operation};
          else{const request=C.trailOperationRequest(operation),response=operation.kind==='TRAIL_CREATE'?await this.trails.create(actor,request,client):
              operation.kind==='TRAIL_UPDATE'?await this.trails.update(actor,operation.trailId,request,client):await this.trails.retire(actor,operation.trailId,request,client);
            result={operationId:operation.operationId,status:'APPLIED',recordId:response.record.trailId,aggregateRevision:response.record.revision,trailMutation:response};}
        }catch(error){if(!(error instanceof C.RockdevTrailError))throw error;
          result={operationId:operation.operationId,status:error.code==='revision_conflict'||error.code==='trail_retired'?'STALE':'REJECTED',
            reason:error.code,draftValue:operation,...(error.current?{currentValue:error.current}:{})};}
      }
      result=C.RockdevOfflineOperationReceiptV12Schema.parse(result);
      if(result.status!=='DEFERRED')await client.query(`INSERT INTO rockdev.offline_sync_operation_receipts_v9(batch_id,operation_id,ordinal,status,receipt)
        VALUES($1,$2,$3,$4,$5::jsonb)`,[batchId,operation.operationId,ordinal,result.status,C.canonicalJson(result)]);
      await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
}
