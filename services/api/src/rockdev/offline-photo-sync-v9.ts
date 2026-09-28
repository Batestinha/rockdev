import {createHash} from "node:crypto";
import {canonicalJson,type RockdevOfflineOperationV9,type RockdevOfflineOperationReceiptV9,
  type RockdevPhotoUploadIntentResponse} from "@topomare/rockdev-contracts";
import type {PoolClient} from "pg";
import {RockdevPhotoService,RockdevPhotoPolicyError,RockdevMediaGatewayRejection,
  type RockdevMediaGateway} from "./photo-service.js";

type PhotoOperation=Extract<RockdevOfflineOperationV9,{kind:"PHOTO_ADD"|"PHOTO_REPLACEMENT"}>;
type Attempt={request_sha256:string;attempt_number:number;upload_id:string;mutation_id:string;
  state:string;expires_at:Date};
const operationDigest=(operation:PhotoOperation)=>createHash("sha256").update(canonicalJson(operation)).digest("hex");
function mutationId(actor:string,operationId:string,attempt:number){
  if(attempt===1)return operationId;
  const bytes=createHash("sha256").update(`rockdev:photo:v9:${actor}:${operationId}:${attempt}`).digest().subarray(0,16);
  bytes[6]=(bytes[6]!&15)|64;bytes[8]=(bytes[8]!&63)|128;
  const value=bytes.toString("hex");return `${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20)}`;
}

/** Runs under the journal's operation lock. Upload attempts are immutable;
 * expired capabilities never get a new lifetime. Only current grants enter apply. */
export class RockdevOfflinePhotoSyncV9{
  constructor(private readonly photos:RockdevPhotoService,private readonly gateway?:RockdevMediaGateway,
    private readonly now:()=>Date=()=>new Date()){}

  private async latest(client:PoolClient,actor:string,operation:PhotoOperation){
    const row=(await client.query<Attempt>(`SELECT attempt.request_sha256,attempt.attempt_number,
      attempt.upload_id,attempt.mutation_id,intent.state,intent.expires_at
      FROM rockdev.offline_photo_upload_attempts_v9 attempt
      JOIN rockdev.photo_upload_intents intent ON intent.id=attempt.upload_id
      WHERE attempt.actor_user_id=$1 AND attempt.operation_id=$2 ORDER BY attempt.attempt_number DESC LIMIT 1`,
    [actor,operation.operationId])).rows[0];
    if(row&&row.request_sha256!==operationDigest(operation))throw new RockdevPhotoPolicyError(
      "idempotency_conflict","This photo operation already identifies another saved request");
    return row;
  }

  async recover(client:PoolClient,actor:string,operation:PhotoOperation):Promise<RockdevOfflineOperationReceiptV9|undefined>{
    await this.latest(client,actor,operation);
    const row=(await client.query<{photo_id:string;sha256:string}>(`SELECT photo.id photo_id,blob.sha256
      FROM rockdev.offline_photo_upload_attempts_v9 attempt
      JOIN rockdev.photo_upload_intents intent ON intent.id=attempt.upload_id AND intent.state='COMPLETED'
      JOIN rockdev.photo_submissions submission ON submission.upload_intent_id=intent.id
      JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id
      JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
      WHERE attempt.actor_user_id=$1 AND attempt.operation_id=$2 ORDER BY attempt.attempt_number LIMIT 1`,
    [actor,operation.operationId])).rows[0];
    if(!row)return undefined;
    if(row.sha256!==operation.photo.sha256)throw new RockdevPhotoPolicyError("idempotency_conflict","Photo receipt digest differs");
    return {operationId:operation.operationId,status:"APPLIED",localPhotoId:operation.localPhotoId,
      recordId:row.photo_id,blobSha256:row.sha256};
  }

  private async boulder(client:PoolClient,batchId:string,operation:PhotoOperation){
    if(operation.boulder.referenceKind==="PLACE")return operation.boulder.placeId;
    const row=(await client.query<{record_id:string}>(`SELECT receipt->>'recordId' record_id
      FROM rockdev.offline_sync_operation_receipts_v9 WHERE batch_id=$1 AND status='APPLIED'
        AND receipt->>'localPlaceId'=$2 LIMIT 1`,[batchId,operation.boulder.localPlaceId])).rows[0];
    if(!row)throw new RockdevPhotoPolicyError("boulder_not_found","The saved Boulder creation has no applied receipt");
    return row.record_id;
  }

  private async complete(actor:string,operation:PhotoOperation,uploadId:string){
    const result=await this.photos.completeUpload(actor,uploadId,{});
    if(result.blobSha256!==operation.photo.sha256)throw new RockdevPhotoPolicyError("upload_verification_failed","Photo completion digest differs");
    return {operationId:operation.operationId,status:"APPLIED" as const,localPhotoId:operation.localPhotoId,
      recordId:result.photoId,blobSha256:result.blobSha256};
  }

  private async completeStaged(actor:string,operation:PhotoOperation,uploadId:string){
    try{
      const status=await this.gateway!.uploadStatus!({uploadId});
      if(status.totalByteSize!==operation.photo.byteSize)
        throw new RockdevPhotoPolicyError("upload_verification_failed","Upload byte declaration differs");
      if(status.staged)return this.complete(actor,operation,uploadId);
    }catch(error){
      // An ordinary intent may have committed before gateway authorization.
      // Replaying that intent supplies authorization without allocating an ID.
      if(!(error instanceof RockdevMediaGatewayRejection)||error.gatewayCode!=="storage_not_found")throw error;
    }
    return undefined;
  }

  async apply(client:PoolClient,actor:string,batchId:string,operation:PhotoOperation,replacementId?:string):Promise<RockdevOfflineOperationReceiptV9>{
    if(!this.gateway?.uploadStatus||!this.gateway.resumeUpload)
      throw new RockdevPhotoPolicyError("media_gateway_unavailable","Protected upload resumption is unavailable");
    const boulderId=await this.boulder(client,batchId,operation),prior=await this.latest(client,actor,operation);
    const request=(attempt:number)=>({mutationId:mutationId(actor,operation.operationId,attempt),...operation.photo});
    let intent:RockdevPhotoUploadIntentResponse|undefined,previousUploadId=prior?.upload_id;
    if(prior?.state==="PENDING"){
      if(new Date(prior.expires_at).getTime()<=this.now().getTime()){
        // Finalization might have succeeded just before expiry and lost its
        // database acknowledgement. Resolve that exact intent before renewal.
        try{return await this.complete(actor,operation,prior.upload_id);}
        catch(error){if(!(error instanceof RockdevPhotoPolicyError)||
          !["upload_expired","upload_terminal"].includes(error.code))throw error;}
      }else {
        const completed=await this.completeStaged(actor,operation,prior.upload_id);
        if(completed)return completed;
        intent=await this.photos.createUploadIntent(actor,boulderId,request(prior.attempt_number),replacementId);
      }
    }else if(prior&&prior.state!=="EXPIRED")
      throw new RockdevPhotoPolicyError("upload_terminal","The retained photo transfer was rejected");
    if(!intent){
      let attempt=(prior?.attempt_number??0)+1;
      for(;;){
        if(attempt>10000)throw new RockdevPhotoPolicyError("upload_terminal","Photo transfer retry limit reached");
        const declaration=request(attempt);
        // Recover the gap between the ordinary intent commit and this journal
        // link. An HTTP or database failure cannot allocate a new identity.
        const existing=(await client.query<{id:string;state:string;request_sha256:string}>(`SELECT id,state,request_sha256 FROM rockdev.photo_upload_intents
          WHERE uploader_user_id=$1 AND mutation_id=$2`,[actor,declaration.mutationId])).rows[0];
        if(existing){
          const expected=createHash("sha256").update(canonicalJson({schemaVersion:1,kind:"PHOTO_UPLOAD_INTENT_CREATED",
            body:{boulderId,...(replacementId?{replacementId}:{}),...declaration}})).digest("hex");
          if(existing.request_sha256!==expected)throw new RockdevPhotoPolicyError("idempotency_conflict","Upload intent belongs to different photo work");
          await this.link(client,actor,batchId,operation,attempt,declaration.mutationId,existing.id);
          const recovered=await this.recover(client,actor,operation);if(recovered)return recovered;
          if(existing.state==="EXPIRED"){previousUploadId=existing.id;attempt++;continue;}
          if(existing.state!=="PENDING")throw new RockdevPhotoPolicyError("upload_terminal","The retained photo transfer was rejected");
          const completed=await this.completeStaged(actor,operation,existing.id);
          if(completed)return completed;
        }
        try{intent=await this.photos.createUploadIntent(actor,boulderId,declaration,replacementId);}
        catch(error){if(error instanceof RockdevPhotoPolicyError&&error.code==="upload_expired"){
          const expired=(await client.query<{id:string}>(`SELECT id FROM rockdev.photo_upload_intents WHERE uploader_user_id=$1 AND mutation_id=$2`,
            [actor,declaration.mutationId])).rows[0];
          if(expired){await this.link(client,actor,batchId,operation,attempt,declaration.mutationId,expired.id);previousUploadId=expired.id;}
          attempt++;continue;
        }throw error;}
        await this.link(client,actor,batchId,operation,attempt,declaration.mutationId,intent.uploadId);
        if(previousUploadId&&previousUploadId!==intent.uploadId){
          try{await this.gateway.resumeUpload({uploadId:intent.uploadId,sourceUploadId:previousUploadId});}
          catch(error){if(!(error instanceof RockdevMediaGatewayRejection)||error.gatewayCode!=="storage_not_found")throw error;}
        }
        break;
      }
    }
    const status=await this.gateway.uploadStatus({uploadId:intent.uploadId});
    if(status.totalByteSize!==operation.photo.byteSize)throw new RockdevPhotoPolicyError("upload_verification_failed","Upload byte declaration differs");
    if(status.staged)return this.complete(actor,operation,intent.uploadId);
    return {operationId:operation.operationId,status:"DEFERRED",reason:"photo_upload_pending",
      localPhotoId:operation.localPhotoId,uploadIntent:intent};
  }

  private async link(client:PoolClient,actor:string,batchId:string,operation:PhotoOperation,
    attempt:number,mutationId:string,uploadId:string){
    await client.query(`INSERT INTO rockdev.offline_photo_upload_attempts_v9
      (batch_id,operation_id,actor_user_id,request_sha256,attempt_number,mutation_id,upload_id)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(actor_user_id,operation_id,attempt_number) DO NOTHING`,
    [batchId,operation.operationId,actor,operationDigest(operation),attempt,mutationId,uploadId]);
    const latest=await this.latest(client,actor,operation);
    if(!latest||latest.attempt_number!==attempt||latest.upload_id!==uploadId)
      throw new RockdevPhotoPolicyError("idempotency_conflict","Photo transfer attempt identity differs");
  }
}
