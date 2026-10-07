import {createHash} from 'node:crypto';
import * as C from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import type {RockdbRequestCredential} from './catalog-proposal-boundary.js';
import {RockdevOfflineApproachSyncV11} from './offline-approach-sync-v11.js';
import {RockdevOfflineSyncV9Service} from './offline-sync-v9-service.js';

export class RockdevOfflineSyncV11Error extends Error{
  constructor(readonly code:'idempotency_conflict'|'batch_not_found',message:string){super(message);}
}
type BatchRow={actor_user_id:string;request_sha256:string;accepted_at:Date};
type ReceiptRow={receipt:unknown};
export class RockdevOfflineSyncV11Service{
  constructor(private readonly pool:DatabasePool,private readonly legacy:RockdevOfflineSyncV9Service,
    private readonly approaches:RockdevOfflineApproachSyncV11){}
  async submit(actor:string,raw:unknown,credential?:RockdbRequestCredential):Promise<C.RockdevOfflineSyncReceiptV11>{
    const batch=C.RockdevOfflineSyncBatchV11Schema.parse(raw),sha=createHash('sha256').update(C.canonicalJson(batch)).digest('hex');
    const registration=await this.register(actor,batch,sha),committed=await this.committed(actor,batch.batchId);
    if(committed)return {...committed,replayed:true};
    const results:C.RockdevOfflineOperationReceiptV11[]=[];
    for(const [ordinal,operation] of batch.operations.entries()){
      const dependencies=(operation.dependsOn??[]).map(id=>results.find(result=>result.operationId===id)!);
      if(C.isRockdevOfflineApproachOperationV11(operation))for(const reference of operation.journalDependencies??[]){
        const row=(await this.pool.query<{actor_user_id:string;device_id:string;request:unknown;receipt:unknown|null}>(`
          SELECT batch.actor_user_id,batch.device_id,identity.request,receipt.receipt
          FROM rockdev.offline_sync_batches_v9 batch JOIN rockdev.offline_sync_operation_identities_v9 identity ON identity.batch_id=batch.batch_id
          LEFT JOIN rockdev.offline_sync_operation_receipts_v9 receipt ON receipt.batch_id=batch.batch_id AND receipt.operation_id=identity.operation_id
          WHERE batch.batch_id=$1 AND identity.operation_id=$2 AND identity.actor_user_id=$3 AND batch.schema_version=11`,
          [reference.batchId,reference.operationId,actor])).rows[0];
        if(!row){dependencies.push({operationId:reference.operationId,status:'DEFERRED',reason:'dependency_pending'});continue;}
        if(row.actor_user_id!==actor||row.device_id!==batch.deviceId||!C.RockdevOfflineOperationV11Schema.safeParse(row.request).success){
          dependencies.push({operationId:reference.operationId,status:'REJECTED',reason:'invalid_journal_dependency'});continue;}
        dependencies.push(row.receipt?C.RockdevOfflineOperationReceiptV11Schema.parse(row.receipt):
          {operationId:reference.operationId,status:'DEFERRED',reason:'dependency_pending'});
      }
      if(C.isRockdevOfflineApproachOperationV11(operation)&&operation.legacyRecoveryOf){
        const reference=operation.legacyRecoveryOf,row=(await this.pool.query<{
          actor_user_id:string;device_id:string;request:unknown;receipt:unknown|null;
        }>(`SELECT batch.actor_user_id,batch.device_id,identity.request,receipt.receipt
          FROM rockdev.offline_sync_batches_v9 batch
          JOIN rockdev.offline_sync_operation_identities_v9 identity ON identity.batch_id=batch.batch_id
          LEFT JOIN rockdev.offline_sync_operation_receipts_v9 receipt
            ON receipt.batch_id=batch.batch_id AND receipt.operation_id=identity.operation_id
          WHERE batch.batch_id=$1 AND identity.operation_id=$2 AND identity.actor_user_id=$3 AND batch.schema_version=10`,
          [reference.batchId,reference.operationId,actor])).rows[0];
        // A never-submitted v10 journal exists only on the enrolled device. If
        // the server has seen it, the recovery link must match its exact bytes,
        // account/device and non-applied receipt.
        if(row){const legacy=C.RockdevOfflineOperationV10Schema.safeParse(row.request),receipt=row.receipt?
            C.RockdevOfflineOperationReceiptV10Schema.safeParse(row.receipt):undefined;
          if(row.actor_user_id!==actor||row.device_id!==batch.deviceId||!legacy.success||
            !C.isRockdevOfflineApproachOperation(legacy.data)||createHash('sha256').update(C.canonicalJson(row.request)).digest('hex')!==reference.operationSha256||
            receipt&&!receipt.success||receipt?.success&&receipt.data.status==='APPLIED')
            dependencies.push({operationId:reference.operationId,status:'REJECTED',reason:'invalid_legacy_recovery'});}
      }
      const blocked=dependencies.some(result=>result.status==='DEFERRED')?'DEFERRED' as const:
        dependencies.some(result=>result.status!=='APPLIED')?'REJECTED' as const:undefined;
      results.push(await this.process(actor,batch.batchId,ordinal,operation,blocked,credential));
    }
    const stage=results.some(result=>result.status==='DEFERRED')?'RETRY_PENDING':results.every(result=>result.status==='APPLIED')?'COMMITTED':'NEEDS_REVIEW';
    const receipt=C.RockdevOfflineSyncReceiptV11Schema.parse({schemaVersion:11,contract:C.ROCKDEV_OFFLINE_SYNC_V11_CONTRACT,
      batchId:batch.batchId,stage,replayed:registration.existed,acceptedAt:registration.acceptedAt,results});
    return stage==='RETRY_PENDING'?receipt:this.commit(actor,receipt);
  }
  async status(actor:string,batchId:string){const committed=await this.committed(actor,batchId);if(committed)return committed;
    const row=(await this.pool.query<{actor_user_id:string;payload:unknown;accepted_at:Date}>(`SELECT actor_user_id,payload,accepted_at
      FROM rockdev.offline_sync_batches_v9 WHERE batch_id=$1 AND schema_version=11`,[batchId])).rows[0];
    if(!row||row.actor_user_id!==actor)return undefined;
    const batch=C.RockdevOfflineSyncBatchV11Schema.parse(row.payload),retained=(await this.pool.query<ReceiptRow>(`SELECT receipt
      FROM rockdev.offline_sync_operation_receipts_v9 WHERE batch_id=$1 ORDER BY ordinal`,[batchId])).rows.map(value=>C.RockdevOfflineOperationReceiptV11Schema.parse(value.receipt));
    return C.RockdevOfflineSyncReceiptV11Schema.parse({schemaVersion:11,contract:C.ROCKDEV_OFFLINE_SYNC_V11_CONTRACT,batchId,
      stage:'RETRY_PENDING',replayed:true,acceptedAt:new Date(row.accepted_at).toISOString(),results:batch.operations.map(operation=>
        retained.find(result=>result.operationId===operation.operationId)??{operationId:operation.operationId,status:'DEFERRED',reason:'awaiting_retry'})});
  }
  private async register(actor:string,batch:C.RockdevOfflineSyncBatchV11,sha:string){const client=await this.pool.connect();
    try{await client.query('BEGIN');const inserted=await client.query<{accepted_at:Date}>(`INSERT INTO rockdev.offline_sync_batches_v9
        (batch_id,actor_user_id,device_id,request_sha256,payload,created_at,schema_version) VALUES($1,$2,$3,$4,$5::jsonb,$6,11)
        ON CONFLICT(batch_id) DO NOTHING RETURNING accepted_at`,[batch.batchId,actor,batch.deviceId,sha,C.canonicalJson(batch),batch.createdAt]);
      const row=(await client.query<BatchRow>(`SELECT actor_user_id,request_sha256,accepted_at FROM rockdev.offline_sync_batches_v9 WHERE batch_id=$1`,[batch.batchId])).rows[0];
      if(!row||row.actor_user_id!==actor||row.request_sha256!==sha)throw new RockdevOfflineSyncV11Error('idempotency_conflict','Batch ID was reused for different work');
      for(const operation of batch.operations){await client.query(`INSERT INTO rockdev.offline_sync_operation_identities_v9
          (actor_user_id,operation_id,batch_id,request) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(actor_user_id,operation_id) DO NOTHING`,
          [actor,operation.operationId,batch.batchId,C.canonicalJson(operation)]);
        const identity=(await client.query<{batch_id:string;request:unknown}>(`SELECT batch_id,request FROM rockdev.offline_sync_operation_identities_v9
          WHERE actor_user_id=$1 AND operation_id=$2`,[actor,operation.operationId])).rows[0];
        if(!identity||identity.batch_id!==batch.batchId||C.canonicalJson(identity.request)!==C.canonicalJson(operation))
          throw new RockdevOfflineSyncV11Error('idempotency_conflict','Operation ID already belongs to another original request');
        if(C.isRockdevOfflineApproachOperationV11(operation)){const segments='segments' in operation?operation.segments:
            'newSegments' in operation?operation.newSegments:operation.kind==='APPROACH_SEGMENT'?[{sections:operation.sections}]:[];
          for(const segment of segments)for(const section of segment.sections)if(section.mode==='FOLLOW'){
            const retained=await client.query(`INSERT INTO rockdev.offline_approach_network_references(batch_id,release_id,manifest_sha256)
              SELECT $1,release_id,manifest_sha256 FROM rockdev.approach_network_releases WHERE release_id=$2 AND manifest_sha256=$3
              ON CONFLICT(batch_id,release_id) DO NOTHING`,[batch.batchId,section.network.releaseId,section.network.manifestSha256]);
            if(!retained.rowCount&&!(await client.query(`SELECT 1 FROM rockdev.offline_approach_network_references
              WHERE batch_id=$1 AND release_id=$2 AND manifest_sha256=$3`,[batch.batchId,section.network.releaseId,section.network.manifestSha256])).rowCount)
              throw new RockdevOfflineSyncV11Error('idempotency_conflict','Saved Follow release is unavailable with its original digest');}}
      }
      await client.query('COMMIT');return {acceptedAt:new Date(row.accepted_at).toISOString(),existed:inserted.rowCount===0};
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}}
  private async committed(actor:string,batchId:string):Promise<C.RockdevOfflineSyncReceiptV11|undefined>{
    const row=(await this.pool.query<{actor_user_id:string;receipt:unknown}>(`SELECT batch.actor_user_id,commit.receipt
      FROM rockdev.offline_sync_commits_v9 commit JOIN rockdev.offline_sync_batches_v9 batch ON batch.batch_id=commit.batch_id
      WHERE commit.batch_id=$1 AND batch.schema_version=11`,[batchId])).rows[0];
    return !row||row.actor_user_id!==actor?undefined:C.RockdevOfflineSyncReceiptV11Schema.parse(row.receipt);
  }
  private async process(actor:string,batchId:string,ordinal:number,operation:C.RockdevOfflineOperationV11,
    blocked?:'DEFERRED'|'REJECTED',credential?:RockdbRequestCredential):Promise<C.RockdevOfflineOperationReceiptV11>{
    const client=await this.pool.connect();try{await client.query('BEGIN');await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,
      [`rockdev:offline-v11:${actor}:${operation.operationId}`]);const prior=(await client.query<ReceiptRow>(`SELECT receipt
        FROM rockdev.offline_sync_operation_receipts_v9 WHERE batch_id=$1 AND operation_id=$2`,[batchId,operation.operationId])).rows[0];
      if(prior){await client.query('COMMIT');return C.RockdevOfflineOperationReceiptV11Schema.parse(prior.receipt);}
      const receipt=blocked?{operationId:operation.operationId,status:blocked,reason:blocked==='DEFERRED'?'dependency_pending':'dependency_failed'}:
        await this.recover(client,actor,operation)??await this.apply(actor,operation,client,batchId,credential);
      if(receipt.status!=='DEFERRED')await client.query(`INSERT INTO rockdev.offline_sync_operation_receipts_v9
        (batch_id,operation_id,ordinal,status,receipt) VALUES($1,$2,$3,$4,$5::jsonb)`,[batchId,operation.operationId,ordinal,receipt.status,C.canonicalJson(receipt)]);
      await client.query('COMMIT');return C.RockdevOfflineOperationReceiptV11Schema.parse(receipt);
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}}
  private recover(client:PoolClient,actor:string,operation:C.RockdevOfflineOperationV11){return C.isRockdevOfflineApproachOperationV11(operation)?
    this.approaches.recover(client,actor,operation):this.legacy.recoverApplied(client,actor,operation);}
  private apply(actor:string,operation:C.RockdevOfflineOperationV11,client:PoolClient,batchId:string,credential?:RockdbRequestCredential){
    return C.isRockdevOfflineApproachOperationV11(operation)?this.approaches.apply(actor,operation):this.legacy.apply(actor,operation,client,batchId,credential);}
  private async commit(actor:string,receipt:C.RockdevOfflineSyncReceiptV11){const client=await this.pool.connect();
    try{await client.query('BEGIN');const inserted=await client.query(`INSERT INTO rockdev.offline_sync_commits_v9(batch_id,stage,receipt)
        VALUES($1,$2,$3::jsonb) ON CONFLICT(batch_id) DO NOTHING`,[receipt.batchId,receipt.stage,C.canonicalJson({...receipt,replayed:false})]);
      if(inserted.rowCount===1)await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.offline.sync_v11_committed','rockdev.offline_sync_batch',$2,$3::jsonb)`,[actor,receipt.batchId,
        C.canonicalJson({stage:receipt.stage,operationCount:receipt.results.length})]);
      const row=(await client.query<ReceiptRow>(`SELECT receipt FROM rockdev.offline_sync_commits_v9 WHERE batch_id=$1`,[receipt.batchId])).rows[0];
      if(!row)throw new Error('Offline batch commit receipt was not retained');await client.query('COMMIT');
      const committed=C.RockdevOfflineSyncReceiptV11Schema.parse(row.receipt);return {...committed,replayed:receipt.replayed||inserted.rowCount===0};
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}}
}
