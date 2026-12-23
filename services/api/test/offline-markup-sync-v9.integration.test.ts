import {numberedPresentation} from './numbered-presentation-fixture.js';
import {createHash,randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {RockdevOfflineSyncBatchV9Schema,DrawingRevisionResultSchema} from "@topomare/rockdev-contracts";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {RockdevPhotoService,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevTopoWorkflowService} from "../src/rockdev/topo-workflow-service.js";
import {RockdevOfflineSyncV9Service} from "../src/rockdev/offline-sync-v9-service.js";
import {RockdevOfflineMarkupSyncV9} from "../src/rockdev/offline-markup-sync-v9.js";
import {RockdevOfflinePhotoSyncV9} from "../src/rockdev/offline-photo-sync-v9.js";
import {assertDrawpileWorkerDatabaseContract} from "../src/rockdev/drawpile-worker-database-contract.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {CollaborationService} from "../src/rockdev/collaboration-service.js";
import {DrawpileOutboxWorker} from "../src/rockdev/drawpile-outbox-worker.js";
import {DrawingRevisionWorker} from "../src/rockdev/drawing-revision-worker.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("offline markup journal and native receipt boundary",()=>{
  it("retains a new recording without legacy batches and recovers only a verified numbered revision",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),boulder=randomUUID(),sha="a".repeat(64),pixel="b".repeat(64);
      let granted=true;
      const access={check:async()=>({allowed:granted})} as never;
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-markup-journal-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,'Markup fixture','DIRECT',$2,2,
        ST_SetSRID(ST_Point(-9,38),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,[boulder,actor]);
      const gateway:RockdevMediaGateway={
        authorizeUpload:async()=>({uploadUrl:"https://media.example/upload",uploadMethod:"PUT",requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/aa/${sha}`,sha256:sha,byteSize:2048,mimeType:"image/png",width:100,height:100,
          canonicalPixelSha256:pixel,pixelDecoderSha256:"c".repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:"https://media.example/photo",expiresAt:new Date(Date.now()+120000).toISOString()}),
        uploadStatus:async({uploadId})=>({schemaVersion:1,contract:"topomare.rockdev.protected-upload.v1",uploadId,
          chunkByteSize:1048576,totalByteSize:2048,staged:true,received:[]}),
        resumeUpload:async()=>{throw new Error("Unexpected fixture upload renewal");},
      };
      const photos=new RockdevPhotoService(pool,access,gateway);
      const photoRequest={mutationId:randomUUID(),fileName:"fixture.png",byteSize:2048,
        mimeType:"image/png" as const,sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()};
      const upload=await photos.createUploadIntent(actor,boulder,photoRequest);
      const photo=await photos.completeUpload(actor,upload.uploadId,{});
      const topos=new RockdevTopoWorkflowService(pool,photos,gateway);
      const unavailableDrawing=randomUUID();
      const blockedPayload={drawingDocumentId:unavailableDrawing,requestedBy:actor,
        reason:"OFFLINE_MARKUP_BASE",idempotencyKey:`drawing-revision:${unavailableDrawing}:pending`};
      const blockedOutbox=(await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        VALUES('drawing.revision.reconcile',$1,$2::jsonb) RETURNING id::text`,
      [unavailableDrawing,JSON.stringify(blockedPayload)])).rows[0].id;
      const sync=new RockdevOfflineSyncV9Service(pool,access,new RockdevPlaceService(pool,access),new CollaborationService(pool),
        topos,new RockdevOfflinePhotoSyncV9(photos,gateway),new RockdevOfflineMarkupSyncV9(topos));
      const {mutationId:photoOperationId,...photoDeclaration}=photoRequest,localPhotoId=randomUUID();
      const sourceBatch=RockdevOfflineSyncBatchV9Schema.parse({schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",
        batchId:randomUUID(),deviceId:randomUUID(),createdAt:photoRequest.capturedAt,operations:[{
          kind:"PHOTO_ADD",operationId:photoOperationId,localPhotoId,observedAt:photoRequest.capturedAt,
          boulder:{referenceKind:"PLACE",placeId:boulder},photo:photoDeclaration}]});
      expect((await sync.submit(actor,sourceBatch)).stage).toBe("COMMITTED");
      const operation={kind:"TOPO_MARKUP",operationId:randomUUID(),localProblemId:randomUUID(),observedAt:new Date().toISOString(),
        provisionalNumber:1,photo:{referenceKind:"JOURNAL_PHOTO",batchId:sourceBatch.batchId,operationId:photoOperationId,localPhotoId},
        markup:{schemaVersion:1,contract:"topomare.rockdev.offline-markup.v1",image:{sha256:sha,width:100,height:100},
          strokes:[{colour:"RED",widthFraction:0.01,points:[{x:0.25,y:0.5},{x:0.75,y:1}]}]},
        problem:{problemName:"Field line",description:"Sit start and top out.",characteristics:[]}};
      const batch=RockdevOfflineSyncBatchV9Schema.parse({schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",
        batchId:randomUUID(),deviceId:randomUUID(),createdAt:operation.observedAt,operations:[operation]});
      const session="01j5a7b8c9d0e1f2g3h4jkmnpq";
      const agent={
        provisionDocument:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
          payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,sessionAlias:r.bootstrapContract.sessionAlias,
          drawpileSessionUlid:session,photoLayerId:1,bootstrapContractSha256:r.bootstrapContractSha256,
          backgroundBlobSha256:r.bootstrapContract.backgroundBlobSha256,backgroundPixelSha256:r.bootstrapContract.backgroundPixelSha256,
          adminDescriptionSha256:r.bootstrapContract.adminDescriptionSha256,resetThreshold:0,verification:{serverRelease:"2.3.0",protocolVersion:"25.1",
            sessionHosted:true,photoLayerName:"PHOTO",photoLayerBottom:true,photoLayerLocked:true,photoLayerWritePolicy:"OPERATOR_ONLY",
            routeLayerPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",automaticHistoryReset:false}}),
        createRouteLayer:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
          payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,
          lineId:r.lineId,semanticLayerId:r.semanticLayerId,stableCode:r.stableCode,layerName:r.layerName,drawpileLayerId:257,
          verification:{serverRelease:"2.3.0",protocolVersion:"25.1",layerIdUnique:true,photoLayerUnchanged:true,
            brushPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",structuralWritesOperatorOnly:true,automaticHistoryReset:false}}),
        replayTopoContribution:vi.fn(async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,
          idempotencyKey:r.idempotencyKey,payloadSha256:r.payloadSha256,contributionId:r.contributionId,
          drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,lineId:r.lineId,
          actorUserId:r.actorUserId,recordingSha256:r.recordingSha256,layerName:r.layerName,drawpileLayerId:513,
          replayedMessageCount:72,verification:{serverRelease:"2.3.0",protocolVersion:"25.1",recordingDigestVerified:true,
            baseSessionAndResetMatched:true,laterLiveHistoryAccepted:true,brushMessagesOnly:true,contributionLayerImmutable:true,
            durableSynchronized:true}})),
      };
      const reads={authorizeRead:async(r:any)=>({...r,url:"https://media.example/read",expiresAt:new Date(Date.now()+120000).toISOString()})};
      const worker=new DrawpileOutboxWorker(pool as never,agent as never,reads,reads,{workerInstanceId:"markup-journal-test",
        recoveryAfterSeconds:30,maxAttempts:3,retryBaseSeconds:1,retryMaxSeconds:10,minimumReadAuthorizationLifetimeMs:5000});
      let revisionNumber=0;
      const producer={reconcile:vi.fn(async(request:any)=>{
        const {numbering,...identity}=request;
        const pngSha=createHash("sha256").update(`fixture revision ${++revisionNumber}`).digest("hex");
        return DrawingRevisionResultSchema.parse({...identity,cutResetStartId:7,cutHistoryPosition:20+revisionNumber,
          recordingPrefixSha256:"d".repeat(64),renderedObjectKey:`sha256/${pngSha.slice(0,2)}/${pngSha}`,
          renderedPngSha256:pngSha,renderedPngByteSize:2048,verificationResult:{...numberedPresentation(request),exactPrefixVerified:true,
            ...(request.attributedContributions?{attributedContributions:request.attributedContributions}:{})},verifiedAt:new Date().toISOString()});
      })};
      const revisions=new DrawingRevisionWorker(pool,producer,0);
      expect((await sync.submit(actor,batch)).results[0]).toMatchObject({status:"DEFERRED",reason:"native_provisioning_pending"});
      expect(await revisions.processNext()).toMatchObject({status:"IDLE"});
      expect(producer.reconcile).not.toHaveBeenCalled();
      const collision={...batch,batchId:randomUUID(),operations:[{...operation,markup:{...operation.markup,
        strokes:[{...operation.markup.strokes[0],points:[{x:0.1,y:0.1}]}]}}]};
      await expect(sync.submit(actor,collision)).rejects.toMatchObject({code:"idempotency_conflict"});
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.document.provision"});
      expect(await revisions.processNext()).toMatchObject({status:"IDLE"});
      expect(producer.reconcile).not.toHaveBeenCalled();
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.route_layer.create"});
      expect((await sync.submit(actor,batch)).results[0]).toMatchObject({status:"DEFERRED",reason:"verified_drawing_base_pending"});
      expect(await revisions.processNext()).toMatchObject({status:"SUCCEEDED"});
      expect((await owner.query("SELECT payload,delivered_at,attempts FROM rockdev.outbox WHERE id=$1",[blockedOutbox])).rows[0])
        .toMatchObject({payload:blockedPayload,delivered_at:null,attempts:0});
      expect((await sync.submit(actor,batch)).results[0]).toMatchObject({status:"DEFERRED",reason:"native_replay_pending"});
      const retained=(await owner.query("SELECT * FROM rockdev.offline_markup_recordings_v9 WHERE operation_id=$1",[operation.operationId])).rows[0];
      expect(retained.sha256).toBe(createHash("sha256").update(retained.bytes).digest("hex"));
      await owner.query("SAVEPOINT retained_recording_guard");
      await expect(owner.query("UPDATE rockdev.offline_markup_recordings_v9 SET bytes=$1 WHERE operation_id=$2",
        [Buffer.from("rewritten"),operation.operationId])).rejects.toThrow(/immutable/);
      await owner.query("ROLLBACK TO SAVEPOINT retained_recording_guard");
      await owner.query("RELEASE SAVEPOINT retained_recording_guard");
      await owner.query("SET LOCAL ROLE rockdev_drawpile_worker");
      await assertDrawpileWorkerDatabaseContract(pool as never);
      await owner.query("RESET ROLE");
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.offline_sync_batches")).rows[0].n).toBe(0);
      expect((await owner.query("SELECT bytes FROM rockdev.recording_provider_objects WHERE contribution_id=$1",[retained.contribution_id])).rows[0].bytes).toEqual(retained.bytes);
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.topo_contribution.replay"});
      expect((await owner.query("SELECT freeze_state FROM rockdev.protected_photos WHERE id=$1",[photo.photoId])).rows[0].freeze_state).toBe("AVAILABLE");
      expect((await sync.submit(actor,batch)).results[0]).toMatchObject({status:"DEFERRED",reason:"drawing_revision_pending"});
      expect(await revisions.processNext()).toMatchObject({status:"SUCCEEDED"});
      expect(producer.reconcile.mock.calls.at(-1)?.[0].attributedContributions).toMatchObject([{contributionId:retained.contribution_id,
        actorUserId:actor,recordingSha256:retained.sha256,drawpileLayerId:513}]);
      await owner.query("SAVEPOINT lost_receipt_fixture");
      await owner.query(`CREATE FUNCTION rockdev.test_markup_receipt_loss() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        RAISE EXCEPTION 'injected markup receipt loss'; END $$`);
      await owner.query(`CREATE TRIGGER test_markup_receipt_loss BEFORE INSERT ON rockdev.offline_sync_operation_receipts_v9
        FOR EACH ROW EXECUTE FUNCTION rockdev.test_markup_receipt_loss()`);
      await expect(sync.submit(actor,batch)).rejects.toThrow("injected markup receipt loss");
      await owner.query("ROLLBACK TO SAVEPOINT lost_receipt_fixture");
      granted=false;
      const committed=await sync.submit(actor,batch);
      expect(committed).toMatchObject({stage:"COMMITTED",results:[{status:"APPLIED",localProblemId:operation.localProblemId,
        assignedNumber:1,recordId:retained.line_id,stableCode:expect.stringMatching(/^R[0-9]+$/),drawingRevisionId:expect.any(String),
        renderedPngSha256:expect.stringMatching(/^[a-f0-9]{64}$/)}]});
      expect((await sync.submit(actor,batch)).replayed).toBe(true);
      expect(agent.replayTopoContribution).toHaveBeenCalledOnce();
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.topo_line_contributions")).rows[0].n).toBe(1);
      expect(await sync.status(randomUUID(),batch.batchId)).toBeUndefined();
    });
  },30000);
});
