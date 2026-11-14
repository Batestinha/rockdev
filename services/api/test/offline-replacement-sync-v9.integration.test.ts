import {numberedPresentation} from './numbered-presentation-fixture.js';
import {createHash,randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {RockdevOfflineSyncBatchV9Schema,DrawingRevisionResultSchema} from "@topomare/rockdev-contracts";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {RockdevPhotoService,RockdevMediaGatewayRejection,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevPhotoReplacementService} from "../src/rockdev/photo-replacement-service.js";
import {RockdevTopoWorkflowService} from "../src/rockdev/topo-workflow-service.js";
import {RockdevOfflineSyncV9Service} from "../src/rockdev/offline-sync-v9-service.js";
import {RockdevOfflineReplacementSyncV9} from "../src/rockdev/offline-replacement-sync-v9.js";
import {RockdevOfflineMarkupSyncV9} from "../src/rockdev/offline-markup-sync-v9.js";
import {RockdevOfflinePhotoSyncV9} from "../src/rockdev/offline-photo-sync-v9.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {CollaborationService} from "../src/rockdev/collaboration-service.js";
import {DrawpileOutboxWorker} from "../src/rockdev/drawpile-outbox-worker.js";
import {DrawingRevisionWorker} from "../src/rockdev/drawing-revision-worker.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("offline replacement journal PostgreSQL boundaries",()=>{
  it("retains carried identities, recovers lost receipts, and publishes only after verified native redraw",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),boulder=randomUUID(),sourceSha="1".repeat(64),candidateSha="2".repeat(64);
      let granted=true,staged=false,clock=new Date();
      const access={check:async()=>({allowed:granted})} as never;
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-replacement-journal',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sourceSha,actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,'Replacement journal','DIRECT',$2,2,
        ST_SetSRID(ST_Point(-9,38),4326),'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER')`,[boulder,actor]);
      const declarations=new Map<string,any>();
      const gateway:RockdevMediaGateway={
        authorizeUpload:async(request)=>{declarations.set(request.uploadId,request);return {uploadUrl:"https://media.example/upload",uploadMethod:"PUT",requiredHeaders:{}};},
        finalizeUpload:async({uploadId})=>{const declaration=declarations.get(uploadId);
          if(new Date(declaration.expiresAt).getTime()<=clock.getTime())throw new RockdevMediaGatewayRejection("upload_not_finalizable",409);
          return {
          objectKey:`sha256/${declaration.expectedSha256.slice(0,2)}/${declaration.expectedSha256}`,sha256:declaration.expectedSha256,
          byteSize:2048,mimeType:"image/png",width:100,height:100,canonicalPixelSha256:declaration.expectedSha256,
          pixelDecoderSha256:"c".repeat(64),verifiedAt:new Date().toISOString()};},
        authorizeRead:async()=>({url:"https://media.example/photo",expiresAt:new Date(Date.now()+120000).toISOString()}),
        uploadStatus:async({uploadId})=>({schemaVersion:1,contract:"topomare.rockdev.protected-upload.v1",uploadId,
          chunkByteSize:1048576,totalByteSize:2048,staged,received:[]}),
        resumeUpload:vi.fn(async({uploadId,sourceUploadId})=>{expect(declarations.get(sourceUploadId).expectedSha256).toBe(declarations.get(uploadId).expectedSha256);return gateway.uploadStatus!({uploadId});}),
      };
      const photos=new RockdevPhotoService(pool,access,gateway,()=>clock),topos=new RockdevTopoWorkflowService(pool,photos,gateway);
      const replacements=new RockdevPhotoReplacementService(pool,access,photos),photoSync=new RockdevOfflinePhotoSyncV9(photos,gateway,()=>clock);
      const sync=new RockdevOfflineSyncV9Service(pool,access,new RockdevPlaceService(pool,access),new CollaborationService(pool),
        topos,photoSync,new RockdevOfflineMarkupSyncV9(topos),new RockdevOfflineReplacementSyncV9(replacements,photoSync));
      const declaration={fileName:"replacement.png",byteSize:2048,mimeType:"image/png" as const,sha256:candidateSha,width:100,height:100,capturedAt:new Date().toISOString()};
      const initial=await photos.createUploadIntent(actor,boulder,{...declaration,mutationId:randomUUID(),sha256:sourceSha});
      const source=await photos.completeUpload(actor,initial.uploadId,{});
      const line=await topos.createProblemOnPhoto(actor,source.photoId,{mutationId:randomUUID(),observedAt:declaration.capturedAt,
        problemName:"Carried field problem",description:"Sit start and top out",gradeSystem:"Font",gradeValue:"6A",characteristics:[]});
      const sessions=new Map<string,string>();
      const sessionFor=(id:string)=>{if(!sessions.has(id))sessions.set(id,sessions.size?"01k5a7b8c9d0e1f2g3h4jkmnpq":"01j5a7b8c9d0e1f2g3h4jkmnpq");return sessions.get(id)!;};
      const agent={
        provisionDocument:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
          payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,sessionAlias:r.bootstrapContract.sessionAlias,
          drawpileSessionUlid:sessionFor(r.drawingDocumentId),photoLayerId:1,bootstrapContractSha256:r.bootstrapContractSha256,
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
          renderedPngSha256:pngSha,renderedPngByteSize:2048,verificationResult:{...numberedPresentation(request),exactPrefixVerified:true,activeLinePixelCounts:Object.fromEntries(request.activeLines.map((line:any)=>[line.problemId,request.attributedContributions?.some((branch:any)=>branch.lineId===line.problemId)?42:0])),
            ...(request.attributedContributions?{attributedContributions:request.attributedContributions}:{})},verifiedAt:new Date().toISOString()});
      })};
      const revisions=new DrawingRevisionWorker(pool,producer,0);
      const drainRevisions=async()=>{let completed=0;for(let i=0;i<12;i++){const result=await revisions.processNext();if(result.status==='IDLE')return completed;
        expect(result.status).toBe('SUCCEEDED');completed++;}throw Error('Revision queue did not drain');};
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.document.provision"});
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.route_layer.create"});
      const document=(await owner.query("SELECT drawing_document_id FROM rockdev.topo_lines WHERE id=$1",[line.problemId])).rows[0].drawing_document_id;
      await drainRevisions();
      const sourceRevision=(await owner.query('SELECT latest_verified_revision_id FROM rockdev.drawing_documents WHERE id=$1',[document])).rows[0].latest_verified_revision_id;
      const replacement={kind:"PHOTO_REPLACEMENT",operationId:randomUUID(),localPhotoId:randomUUID(),localReplacementId:randomUUID(),
        observedAt:declaration.capturedAt,boulder:{referenceKind:"PLACE",placeId:boulder},sourcePhotoId:source.photoId,sourceBlobSha256:sourceSha,
        sourceDrawing:{drawingDocumentId:document,lifecycleRevision:1,revisionId:sourceRevision},sourceProblems:[{problemId:line.problemId,
          boulderId:boulder,photoId:source.photoId,drawingDocumentId:document,stableCode:line.stableCode,name:"Carried field problem",
          description:"Sit start and top out",gradeValue:"6A",metadataRevision:1,lifecycleRevision:1,archiveState:"ACTIVE",characteristics:[]}],photo:declaration};
      const batch=(operations:unknown[])=>RockdevOfflineSyncBatchV9Schema.parse({schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",
        batchId:randomUUID(),deviceId:randomUUID(),createdAt:declaration.capturedAt,operations});
      const stale=batch([{...replacement,operationId:randomUUID(),sourceDrawing:{...replacement.sourceDrawing,lifecycleRevision:2}}]);
      expect((await sync.submit(actor,stale,{})).results[0]).toMatchObject({status:"STALE",reason:"archive_conflict"});
      const request=batch([replacement]),expired=await sync.submit(actor,request,{});
      clock=new Date(clock.getTime()+16*60*1000);
      const first=await sync.submit(actor,request,{});
      expect(first.results[0]!.uploadIntent!.uploadId).not.toBe(expired.results[0]!.uploadIntent!.uploadId);
      expect(gateway.resumeUpload).toHaveBeenCalledOnce();
      expect(first.results[0]).toMatchObject({status:"DEFERRED",uploadIntent:expect.any(Object),replacementId:expect.any(String)});
      staged=true;
      // Owning domain writes have committed, but their caller received no journal acknowledgement.
      await photos.completeUpload(actor,first.results[0]!.uploadIntent!.uploadId,{});
      await replacements.prepare(actor,first.results[0]!.replacementId!);
      granted=false;
      const saved=await sync.submit(actor,request,{}),candidate=saved.results[0]!.recordId!,replacementId=saved.results[0]!.replacementId!;
      expect(saved.stage).toBe("COMMITTED");expect(saved.results[0]).toMatchObject({localReplacementId:replacement.localReplacementId,status:"APPLIED"});
      granted=true;
      expect((await photos.listPlaceMedia(actor,boulder)).boulders[0]!.photos.map(photo=>photo.id)).toEqual([source.photoId]);
      granted=true;
      const prepared=await replacements.read(actor,replacementId),candidateLine=prepared.problems[0]!.candidateProblemId!;
      expect(candidateLine).not.toBe(line.problemId);expect(prepared.problems[0]!.stableCode).toBe(line.stableCode);
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.document.provision"});
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.route_layer.create"});
      const drawing=batch([{kind:"TOPO_MARKUP",operationId:randomUUID(),localProblemId:randomUUID(),observedAt:declaration.capturedAt,
        provisionalNumber:1,photo:{referenceKind:"JOURNAL_PHOTO",batchId:request.batchId,operationId:replacement.operationId,localPhotoId:replacement.localPhotoId},
        problemTarget:{referenceKind:"REPLACEMENT_PROBLEM",sourceProblemId:line.problemId},
        markup:{schemaVersion:1,contract:"topomare.rockdev.offline-markup.v1",image:{sha256:candidateSha,width:100,height:100},
          strokes:[{colour:"RED",widthFraction:0.01,points:[{x:0.25,y:0.5},{x:0.75,y:0.9}]}]},
        problem:{problemName:"Carried field problem",description:"Sit start and top out",gradeSystem:"Font",gradeValue:"6A",characteristics:[]}}]);
      const confirmation=batch([{kind:"PHOTO_REPLACEMENT_CONFIRM",operationId:randomUUID(),observedAt:declaration.capturedAt,
        replacement:{batchId:request.batchId,operationId:replacement.operationId,localReplacementId:replacement.localReplacementId}}]);
      expect((await sync.submit(actor,confirmation,{})).results[0]).toMatchObject({status:"DEFERRED",reason:"replacement_verified_redraw_pending"});
      expect((await sync.submit(actor,drawing,{})).results[0]).toMatchObject({status:"DEFERRED",reason:"verified_drawing_base_pending"});
      expect(await drainRevisions()).toBeGreaterThan(0);
      expect((await sync.submit(actor,drawing,{})).results[0]).toMatchObject({status:"DEFERRED",reason:"native_replay_pending"});
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.topo_contribution.replay"});
      expect(await drainRevisions()).toBeGreaterThan(0);
      expect((await sync.submit(actor,drawing,{})).results[0]).toMatchObject({status:"APPLIED",recordId:candidateLine,assignedNumber:1});
      const verified=(await owner.query(`SELECT revision.active_line_mapping FROM rockdev.drawing_revisions revision
        JOIN rockdev.drawing_documents document ON document.latest_verified_revision_id=revision.id
        WHERE document.photo_id=$1`,[candidate])).rows[0].active_line_mapping;
      expect(verified).toEqual(expect.arrayContaining([expect.objectContaining({problemId:candidateLine,lineColor:expect.stringMatching(/^#[a-f0-9]{6}$/u)})]));
      await replacements.confirm(actor,replacementId,{});
      granted=false;
      const completed=await sync.submit(actor,confirmation,{});
      expect(completed.results[0]).toMatchObject({status:"APPLIED",recordId:candidate,replacementId});
      granted=false;expect((await sync.submit(actor,confirmation,{})).replayed).toBe(true);
      expect((await owner.query("SELECT publication_state FROM rockdev.protected_photos WHERE id=$1",[candidate])).rows[0].publication_state).toBe("ACTIVE");
      expect((await owner.query("SELECT archived_at IS NOT NULL archived FROM rockdev.photo_submissions WHERE id=(SELECT submission_id FROM rockdev.protected_photos WHERE id=$1)",[source.photoId])).rows[0].archived).toBe(true);
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.offline_sync_batches")).rows[0].n).toBe(0);
      expect(agent.replayTopoContribution).toHaveBeenCalledOnce();
    });
  },60000);
});
