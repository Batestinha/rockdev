import {createHash,randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import pg from "pg";
import {describe,expect,it,vi} from "vitest";
import {ROCKDEV_PROTECTED_UPLOAD_CONTRACT,ROCKDEV_UPLOAD_CHUNK_BYTES,
  RockdevOfflineSyncBatchV9Schema} from "@topomare/rockdev-contracts";
import type {AccessService} from "../src/access-service.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {CollaborationService} from "../src/rockdev/collaboration-service.js";
import {RockdevPhotoService,RockdevMediaGatewayRejection,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevOfflinePhotoSyncV9} from "../src/rockdev/offline-photo-sync-v9.js";
import {RockdevOfflineSyncV9Service} from "../src/rockdev/offline-sync-v9-service.js";

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)("v9 photo journal PostgreSQL recovery",()=>{
  it("renews immutable attempts, resolves a lost domain acknowledgement, and blocks revoked or failed dependencies",async()=>{
    const url=new URL((await readFile(file!,"utf8")).trim());
    if(url.hostname!=="127.0.0.1"||!["55487","55488",process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_PORT].includes(url.port)||url.pathname!=="/rockdev")
      throw new Error("Dedicated isolated PostgreSQL fixture required");
    const pool=new pg.Pool({connectionString:url.toString(),max:4});
    let clock=new Date(),granted=true,denyBoulder=false;
    const actor=randomUUID(),access={check:vi.fn(async(request:{permissionKey:string})=>({
      allowed:granted&&(!denyBoulder||request.permissionKey!=="rockdev.boulder.add")}))} as unknown as AccessService;
    type Transfer={declaration:Parameters<RockdevMediaGateway["authorizeUpload"]>[0];partial:boolean;staged:boolean;finalized:boolean};
    const transfers=new Map<string,Transfer>();
    const bytes=Buffer.alloc(ROCKDEV_UPLOAD_CHUNK_BYTES+100,7),sha=createHash("sha256").update(bytes).digest("hex");
    const gateway:RockdevMediaGateway={
      authorizeUpload:async declaration=>{
        if(transfers.get(declaration.uploadId)?.finalized)throw new RockdevMediaGatewayRejection("upload_terminal",409);
        if(!transfers.has(declaration.uploadId))transfers.set(declaration.uploadId,{declaration,partial:false,staged:false,finalized:false});
        return {uploadUrl:`https://media.example/v1/uploads/${declaration.uploadId}/content?cap=fixture`,uploadMethod:"PUT",
          requiredHeaders:{"content-type":declaration.expectedMimeType,"x-topomare-content-sha256":declaration.expectedSha256,
            "x-topomare-upload-id":declaration.uploadId}};
      },
      uploadStatus:async({uploadId})=>{
        const transfer=transfers.get(uploadId)!;
        return {schemaVersion:1,contract:ROCKDEV_PROTECTED_UPLOAD_CONTRACT,uploadId,chunkByteSize:ROCKDEV_UPLOAD_CHUNK_BYTES,
          totalByteSize:transfer.declaration.expectedByteSize,staged:transfer.staged||transfer.finalized,
          received:transfer.partial?[{index:0,byteSize:ROCKDEV_UPLOAD_CHUNK_BYTES,
            sha256:createHash("sha256").update(bytes.subarray(0,ROCKDEV_UPLOAD_CHUNK_BYTES)).digest("hex")}]:[]};
      },
      resumeUpload:vi.fn(async({uploadId,sourceUploadId})=>{
        const source=transfers.get(sourceUploadId)!,target=transfers.get(uploadId)!;
        expect(source.declaration.expectedSha256).toBe(target.declaration.expectedSha256);
        target.partial=source.partial;target.staged=source.staged;
        return gateway.uploadStatus!({uploadId});
      }),
      finalizeUpload:vi.fn(async({uploadId})=>{
        const transfer=transfers.get(uploadId)!;
        if(new Date(transfer.declaration.expiresAt).getTime()<=clock.getTime())
          throw new RockdevMediaGatewayRejection("upload_not_finalizable",409);
        if(!transfer.staged)throw new Error("The journal tried to finalize an incomplete transfer");
        transfer.finalized=true;
        return {objectKey:`sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:bytes.length,mimeType:"image/png",
          width:100,height:100,canonicalPixelSha256:"b".repeat(64),pixelDecoderSha256:"c".repeat(64),verifiedAt:clock.toISOString()};
      }),
      authorizeRead:async()=>({url:"https://media.example/photo",expiresAt:new Date(clock.getTime()+60000).toISOString()}),
    };
    const places=new RockdevPlaceService(pool,access),photos=new RockdevPhotoService(pool,access,gateway,()=>clock);
    const sync=new RockdevOfflineSyncV9Service(pool,access,places,new CollaborationService(pool),undefined,
      new RockdevOfflinePhotoSyncV9(photos,gateway,()=>clock));
    const photo=(boulder:unknown,dependsOn?:string[])=>({kind:"PHOTO_ADD",operationId:randomUUID(),localPhotoId:randomUUID(),
      observedAt:clock.toISOString(),boulder,...(dependsOn?{dependsOn}:{}),photo:{fileName:"journal-test.png",
        byteSize:bytes.length,mimeType:"image/png",sha256:sha,width:100,height:100,capturedAt:clock.toISOString()}});
    const batch=(operations:unknown[])=>RockdevOfflineSyncBatchV9Schema.parse({schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",
      batchId:randomUUID(),deviceId:randomUUID(),createdAt:clock.toISOString(),operations});
    try{
      const localPlaceId=randomUUID(),creationId=randomUUID();
      const request=batch([{kind:"BOULDER_CREATE",operationId:creationId,localPlaceId,observedAt:clock.toISOString(),
        name:"Isolated photo journal Boulder",featureKind:"BOULDER",location:{type:"Point",coordinates:[-9,38]},positionSource:"MANUAL"},
        photo({referenceKind:"LOCAL_PLACE",localPlaceId},[creationId])]);
      const first=await sync.submit(actor,request),original=first.results[1]!.uploadIntent!;
      expect(first).toMatchObject({stage:"RETRY_PENDING",results:[{status:"APPLIED"},{status:"DEFERRED",reason:"photo_upload_pending"}]});
      expect((await sync.status(actor,request.batchId))?.results[1]).toMatchObject({status:"DEFERRED",reason:"awaiting_retry"});
      transfers.get(original.uploadId)!.partial=true;
      clock=new Date(clock.getTime()+16*60*1000);
      const second=await sync.submit(actor,request),renewed=second.results[1]!.uploadIntent!;
      expect(renewed.uploadId).not.toBe(original.uploadId);expect(gateway.resumeUpload).toHaveBeenCalledOnce();
      expect(transfers.get(renewed.uploadId)?.partial).toBe(true);
      const attempts=(await pool.query(`SELECT attempt_number,intent.id,intent.state,intent.expires_at
        FROM rockdev.offline_photo_upload_attempts_v9 attempt JOIN rockdev.photo_upload_intents intent ON intent.id=attempt.upload_id
        WHERE attempt.operation_id=$1 ORDER BY attempt_number`,[request.operations[1]!.operationId])).rows;
      expect(attempts.map(row=>[row.attempt_number,row.state])).toEqual([[1,"EXPIRED"],[2,"PENDING"]]);
      expect(attempts[0]!.expires_at.toISOString()).toBe(original.expiresAt);
      transfers.get(renewed.uploadId)!.staged=true;
      await pool.query(`CREATE FUNCTION rockdev.test_reject_photo_domain_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        RAISE EXCEPTION 'injected domain connection loss'; END $$`);
      await pool.query(`CREATE TRIGGER test_reject_photo_domain_commit BEFORE INSERT ON rockdev.photo_submissions
        FOR EACH ROW EXECUTE FUNCTION rockdev.test_reject_photo_domain_commit()`);
      await expect(sync.submit(actor,request)).rejects.toThrow("injected domain connection loss");
      expect(transfers.get(renewed.uploadId)?.finalized).toBe(true);
      await pool.query("DROP TRIGGER test_reject_photo_domain_commit ON rockdev.photo_submissions");
      await pool.query(`CREATE FUNCTION rockdev.test_reject_photo_journal_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.operation_id='${request.operations[1]!.operationId}'::uuid AND NEW.status='APPLIED' THEN RAISE EXCEPTION 'injected receipt connection loss'; END IF;
        RETURN NEW; END $$`);
      await pool.query(`CREATE TRIGGER test_reject_photo_journal_receipt BEFORE INSERT ON rockdev.offline_sync_operation_receipts_v9
        FOR EACH ROW EXECUTE FUNCTION rockdev.test_reject_photo_journal_receipt()`);
      await expect(sync.submit(actor,request)).rejects.toThrow("injected receipt connection loss");
      await pool.query("DROP TRIGGER test_reject_photo_journal_receipt ON rockdev.offline_sync_operation_receipts_v9");
      granted=false;
      const resolved=await sync.submit(actor,request);
      expect(resolved.stage).toBe("COMMITTED");expect(resolved.results[1]).toMatchObject({status:"APPLIED",blobSha256:sha});
      expect(resolved.results[1]?.uploadIntent).toBeUndefined();
      expect((await sync.submit(actor,request)).replayed).toBe(true);
      expect((await pool.query("SELECT count(*) count FROM rockdev.photo_submissions WHERE upload_intent_id=ANY($1::uuid[])",
        [[original.uploadId,renewed.uploadId]])).rows[0]!.count).toBe("1");
      expect(await sync.status(randomUUID(),request.batchId)).toBeUndefined();
      await expect(sync.submit(randomUUID(),request)).rejects.toMatchObject({code:"idempotency_conflict"});

      granted=true;
      const revoked=batch([photo({referenceKind:"PLACE",placeId:first.results[0]!.recordId})]);
      expect((await sync.submit(actor,revoked)).results[0]?.status).toBe("DEFERRED");
      granted=false;
      expect((await sync.submit(actor,revoked)).results[0]?.status).toBe("REVOKED");
      expect((await pool.query("SELECT count(*) count FROM rockdev.photo_submissions submission JOIN rockdev.offline_photo_upload_attempts_v9 attempt ON attempt.upload_id=submission.upload_intent_id WHERE attempt.batch_id=$1",[revoked.batchId])).rows[0]!.count).toBe("0");
      granted=true;denyBoulder=true;
      const blockedId=randomUUID(),blockedCreation=randomUUID(),blocked=batch([{...request.operations[0],
        operationId:blockedCreation,localPlaceId:blockedId},photo({referenceKind:"LOCAL_PLACE",localPlaceId:blockedId},[blockedCreation])]);
      expect((await sync.submit(actor,blocked)).results).toMatchObject([{status:"REVOKED"},{status:"REJECTED",reason:"dependency_failed"}]);
      expect((await pool.query("SELECT count(*) count FROM rockdev.offline_photo_upload_attempts_v9 WHERE batch_id=$1",[blocked.batchId])).rows[0]!.count).toBe("0");
    }finally{await pool.end();}
  },30_000);
});
