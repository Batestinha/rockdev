import {createHash} from 'node:crypto';
import {canonicalJson,ROCKDEV_OFFLINE_SYNC_V10_CONTRACT,isRockdevOfflineApproachOperation,
  RockdevOfflineOperationReceiptV10Schema,RockdevOfflineOperationV10Schema,RockdevOfflineSyncBatchV10Schema,RockdevOfflineSyncReceiptV10Schema,
  type RockdevOfflineOperationV10,type RockdevOfflineOperationReceiptV10,type RockdevOfflineSyncBatchV10,
  type RockdevOfflineSyncReceiptV10} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {PoolClient} from 'pg';
import type {RockdbRequestCredential} from './catalog-proposal-boundary.js';
import {RockdevOfflineSyncV9Service} from './offline-sync-v9-service.js';
import {RockdevOfflineApproachSyncV10} from './offline-approach-sync-v10.js';
export class RockdevOfflineSyncV10Error extends Error{
  constructor(readonly code:'idempotency_conflict'|'batch_not_found',message:string){super(message);}
}

type BatchRow={actor_user_id:string;request_sha256:string;accepted_at:Date};
type ReceiptRow={receipt:unknown};

/** A batch identity is registered once; each domain mutation and receipt can be retried by that identity. */
export class RockdevOfflineSyncV10Service{
  // One operation holds a receipt lock while the owning domain service uses a
  // second connection. Keep spare pool slots for those writes and other reads.
  private active=0;
  private readonly waiting:Array<()=>void>=[];
  constructor(private readonly pool:DatabasePool,private readonly legacy:RockdevOfflineSyncV9Service,
    private readonly approaches:RockdevOfflineApproachSyncV10){}

  private async operationSlot():Promise<()=>void>{
    if(this.active<2)this.active++;
    else await new Promise<void>(resolve=>this.waiting.push(resolve));
    let released=false;
    return ()=>{if(released)return;released=true;
      const next=this.waiting.shift();if(next)next();else this.active--;};
  }

  async submit(actorUserId:string,raw:unknown,credential?:RockdbRequestCredential):Promise<RockdevOfflineSyncReceiptV10>{
    const batch=RockdevOfflineSyncBatchV10Schema.parse(raw);
    const digest=createHash("sha256").update(canonicalJson(batch)).digest("hex");
    const registration=await this.register(actorUserId,batch,digest);
    const committed=await this.committed(actorUserId,batch.batchId);
    if(committed)return {...committed,replayed:true};
    const results:RockdevOfflineOperationReceiptV10[]=[];
    for(const [ordinal,operation] of batch.operations.entries()){
      const dependencies=(operation.dependsOn??[]).map(id=>results.find(result=>result.operationId===id)!);
      if(isRockdevOfflineApproachOperation(operation))for(const reference of operation.journalDependencies??[]){
        const row=(await this.pool.query<{actor_user_id:string;device_id:string;request:unknown;receipt:unknown|null}>(`
          SELECT batch.actor_user_id,batch.device_id,identity.request,receipt.receipt
          FROM rockdev.offline_sync_batches_v9 batch
          JOIN rockdev.offline_sync_operation_identities_v9 identity ON identity.batch_id=batch.batch_id
          LEFT JOIN rockdev.offline_sync_operation_receipts_v9 receipt
            ON receipt.batch_id=batch.batch_id AND receipt.operation_id=identity.operation_id
          WHERE batch.batch_id=$1 AND identity.operation_id=$2 AND identity.actor_user_id=$3 AND batch.schema_version=10`,
          [reference.batchId,reference.operationId,actorUserId])).rows[0];
        if(!row){dependencies.push({operationId:reference.operationId,status:'DEFERRED',reason:'dependency_pending'});continue;}
        if(row.actor_user_id!==actorUserId||row.device_id!==batch.deviceId||
          !RockdevOfflineOperationV10Schema.safeParse(row.request).success){
          dependencies.push({operationId:reference.operationId,status:'REJECTED',reason:'invalid_journal_dependency'});continue;}
        dependencies.push(row.receipt?RockdevOfflineOperationReceiptV10Schema.parse(row.receipt):
          {operationId:reference.operationId,status:'DEFERRED',reason:'dependency_pending'});
      }
      const blocked=dependencies.some(result=>result.status==="DEFERRED")?"DEFERRED":
        dependencies.some(result=>result.status!=="APPLIED")?"REJECTED":undefined;
      results.push(await this.process(actorUserId,batch.batchId,ordinal,operation,blocked,credential));
    }
    const stage=results.some(result=>result.status==="DEFERRED")?"RETRY_PENDING":
      results.every(result=>result.status==="APPLIED")?"COMMITTED":"NEEDS_REVIEW";
    const receipt=RockdevOfflineSyncReceiptV10Schema.parse({schemaVersion:10,
      contract:ROCKDEV_OFFLINE_SYNC_V10_CONTRACT,batchId:batch.batchId,stage,
      replayed:registration.existed,acceptedAt:registration.acceptedAt,results});
    if(stage==="RETRY_PENDING")return receipt;
    return this.commit(actorUserId,receipt);
  }

  async status(actorUserId:string,batchId:string):Promise<RockdevOfflineSyncReceiptV10|undefined>{
    const committed=await this.committed(actorUserId,batchId);
    if(committed)return committed;
    const row=(await this.pool.query<{actor_user_id:string;payload:unknown;accepted_at:Date}>(`
      SELECT actor_user_id,payload,accepted_at FROM rockdev.offline_sync_batches_v9 WHERE batch_id=$1 AND schema_version=10`,[batchId])).rows[0];
    if(!row||row.actor_user_id!==actorUserId)return undefined;
    const batch=RockdevOfflineSyncBatchV10Schema.parse(row.payload);
    const retained=(await this.pool.query<ReceiptRow>(`
      SELECT receipt FROM rockdev.offline_sync_operation_receipts_v9 WHERE batch_id=$1 ORDER BY ordinal`,[batchId])).rows
      .map(result=>RockdevOfflineOperationReceiptV10Schema.parse(result.receipt));
    const results=batch.operations.map(operation=>retained.find(result=>result.operationId===operation.operationId)??{
      operationId:operation.operationId,status:"DEFERRED" as const,reason:"awaiting_retry"});
    return RockdevOfflineSyncReceiptV10Schema.parse({schemaVersion:10,contract:ROCKDEV_OFFLINE_SYNC_V10_CONTRACT,
      batchId,stage:"RETRY_PENDING",replayed:true,acceptedAt:new Date(row.accepted_at).toISOString(),results});
  }

  private async register(actorUserId:string,batch:RockdevOfflineSyncBatchV10,digest:string):Promise<{acceptedAt:string;existed:boolean}>{
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const inserted=await client.query<{accepted_at:Date}>(`
        INSERT INTO rockdev.offline_sync_batches_v9
          (batch_id,actor_user_id,device_id,request_sha256,payload,created_at,schema_version)
        VALUES($1,$2,$3,$4,$5::jsonb,$6::timestamptz,10)
        ON CONFLICT (batch_id) DO NOTHING RETURNING accepted_at`,
      [batch.batchId,actorUserId,batch.deviceId,digest,JSON.stringify(batch),batch.createdAt]);
      const row=(await client.query<BatchRow>(`
        SELECT actor_user_id,request_sha256,accepted_at FROM rockdev.offline_sync_batches_v9
        WHERE batch_id=$1`,[batch.batchId])).rows[0];
      if(!row||row.actor_user_id!==actorUserId||row.request_sha256!==digest)
        throw new RockdevOfflineSyncV10Error("idempotency_conflict","Batch ID was already used for different work");
      for(const operation of batch.operations){
        await client.query(`INSERT INTO rockdev.offline_sync_operation_identities_v9(actor_user_id,operation_id,batch_id,request)
          VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(actor_user_id,operation_id) DO NOTHING`,
        [actorUserId,operation.operationId,batch.batchId,canonicalJson(operation)]);
        const identity=(await client.query<{batch_id:string;request:unknown}>(`
          SELECT batch_id,request FROM rockdev.offline_sync_operation_identities_v9 WHERE actor_user_id=$1 AND operation_id=$2`,
        [actorUserId,operation.operationId])).rows[0];
        if(!identity||identity.batch_id!==batch.batchId||canonicalJson(identity.request)!==canonicalJson(operation))
          throw new RockdevOfflineSyncV10Error("idempotency_conflict","Operation ID already belongs to another original journal request");
        if(isRockdevOfflineApproachOperation(operation)){
          const segments='segments' in operation?operation.segments:'newSegments' in operation?operation.newSegments:
            operation.kind==='APPROACH_SEGMENT'?[{sections:operation.sections}]:[];
          for(const segment of segments)for(const section of segment.sections)if(section.mode==='FOLLOW'){
            const retained=await client.query(`INSERT INTO rockdev.offline_approach_network_references(batch_id,release_id,manifest_sha256)
              SELECT $1,release_id,manifest_sha256 FROM rockdev.approach_network_releases WHERE release_id=$2 AND manifest_sha256=$3
              ON CONFLICT(batch_id,release_id) DO NOTHING`,[batch.batchId,section.network.releaseId,section.network.manifestSha256]);
            if(!retained.rowCount&&!(await client.query(`SELECT 1 FROM rockdev.offline_approach_network_references
              WHERE batch_id=$1 AND release_id=$2 AND manifest_sha256=$3`,
              [batch.batchId,section.network.releaseId,section.network.manifestSha256])).rowCount)
              throw new RockdevOfflineSyncV10Error('idempotency_conflict','The saved Follow release is not available with its original digest');
          }
        }
      }
      await client.query("COMMIT");
      return {acceptedAt:new Date(row.accepted_at).toISOString(),existed:inserted.rowCount===0};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  private async committed(actorUserId:string,batchId:string):Promise<RockdevOfflineSyncReceiptV10|undefined>{
    const row=(await this.pool.query<{actor_user_id:string;receipt:unknown}>(`
      SELECT batch.actor_user_id,commit.receipt FROM rockdev.offline_sync_commits_v9 commit
      JOIN rockdev.offline_sync_batches_v9 batch ON batch.batch_id=commit.batch_id
      WHERE commit.batch_id=$1 AND batch.schema_version=10`,[batchId])).rows[0];
    if(!row)return undefined;
    if(row.actor_user_id!==actorUserId)return undefined;
    return RockdevOfflineSyncReceiptV10Schema.parse(row.receipt);
  }

  private async process(actorUserId:string,batchId:string,ordinal:number,
    operation:RockdevOfflineOperationV10,blocked?:"DEFERRED"|"REJECTED",credential?:RockdbRequestCredential):Promise<RockdevOfflineOperationReceiptV10>{
    const releaseSlot=await this.operationSlot();
    let client:PoolClient;
    try{client=await this.pool.connect();}
    catch(error){releaseSlot();throw error;}
    try{
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`rockdev:offline-v10:${actorUserId}:${operation.operationId}`]);
      const prior=(await client.query<ReceiptRow>(`
        SELECT receipt FROM rockdev.offline_sync_operation_receipts_v9
        WHERE batch_id=$1 AND operation_id=$2`,[batchId,operation.operationId])).rows[0];
      if(prior){await client.query("COMMIT");return RockdevOfflineOperationReceiptV10Schema.parse(prior.receipt);}
      const receipt=blocked?{operationId:operation.operationId,status:blocked,
        reason:blocked==="DEFERRED"?"dependency_pending":"dependency_failed"}:
        await this.recover(client,actorUserId,operation)??await this.apply(actorUserId,operation,client,batchId,credential);
      // A held field lease is temporary. Keep the original operation identity
      // and retry it after the lease expires instead of finalizing its receipt.
      if(receipt.status!=="DEFERRED")await client.query(`
        INSERT INTO rockdev.offline_sync_operation_receipts_v9
          (batch_id,operation_id,ordinal,status,receipt)
        VALUES($1,$2,$3,$4,$5::jsonb)`,
      [batchId,operation.operationId,ordinal,receipt.status,JSON.stringify(receipt)]);
      await client.query("COMMIT");return receipt;
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();releaseSlot();}
  }

  private recover(client:PoolClient,actor:string,operation:RockdevOfflineOperationV10){
    return isRockdevOfflineApproachOperation(operation)?this.approaches.recover(client,actor,operation):
      this.legacy.recoverApplied(client,actor,operation);
  }
  private apply(actor:string,operation:RockdevOfflineOperationV10,client:PoolClient,batchId:string,credential?:RockdbRequestCredential){
    return isRockdevOfflineApproachOperation(operation)?this.approaches.apply(actor,operation):
      this.legacy.apply(actor,operation,client,batchId,credential);
  }

  private async commit(actorUserId:string,receipt:RockdevOfflineSyncReceiptV10):Promise<RockdevOfflineSyncReceiptV10>{
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const inserted=await client.query(`
        INSERT INTO rockdev.offline_sync_commits_v9(batch_id,stage,receipt)
        VALUES($1,$2,$3::jsonb) ON CONFLICT (batch_id) DO NOTHING`,
      [receipt.batchId,receipt.stage,JSON.stringify({...receipt,replayed:false})]);
      if(inserted.rowCount===1)await client.query(`
        INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.offline.sync_v10_committed','rockdev.offline_sync_batch',$2,$3::jsonb)`,
      [actorUserId,receipt.batchId,JSON.stringify({stage:receipt.stage,operationCount:receipt.results.length})]);
      const row=(await client.query<ReceiptRow>(`
        SELECT receipt FROM rockdev.offline_sync_commits_v9 WHERE batch_id=$1`,[receipt.batchId])).rows[0];
      if(!row)throw new Error("Offline batch commit receipt was not retained");
      await client.query("COMMIT");
      const committed=RockdevOfflineSyncReceiptV10Schema.parse(row.receipt);
      return {...committed,replayed:receipt.replayed||inserted.rowCount===0};
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }
}
