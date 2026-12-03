import {createHash,randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {DrawingRevisionResultSchema} from "@topomare/rockdev-contracts";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {RockdevPhotoService,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevTopoWorkflowService} from "../src/rockdev/topo-workflow-service.js";
import {DrawpileCommandAgentRejectedError} from "../src/rockdev/drawpile-command-agent.js";
import {DrawpileOutboxWorker} from "../src/rockdev/drawpile-outbox-worker.js";
import {DrawingRevisionWorker} from "../src/rockdev/drawing-revision-worker.js";
import {SOURCE_IMPORT_ACTOR,SourceTopoFeed,SourceTopoImporter,sourceImportAccess} from "../src/rockdev/source-topo-importer.js";
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingNative} from '../src/rockdev/climbing-native.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("source topo session-reset recovery",()=>{
  it.each(["new reset","stored reset","occupied cut","editor lease","changed background","occupied after cut","second reset"])(
    "handles a rejected native reset on a source-owned route (%s)",async(scenario)=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const person=randomUUID(),boulder=randomUUID(),image=Buffer.from("fixture topo photo"),sha=createHash("sha256").update(image).digest("hex"),pixel="b".repeat(64);
      const access=sourceImportAccess({check:async()=>({allowed:false})}) as never;
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'source-reset-fixture',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,person]);
      await owner.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
      const sourceId=randomUUID(),subjects=["source-route-1","source-route-2"];
      const place=ropedCreationRecord(boulder,'CLIFF',randomUUID(),'Fixture cliff');
      const climbs=subjects.map(subjectId=>({...ropedCreationRecord(randomUUID(),'ROUTE',boulder,'Fixture route'),sources:[{sourceId,subjectId}]}));
      for(const record of [place,...climbs])await owner.query(
        'INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,1,true,$2,$3)',
        [record.id,[record.id],JSON.stringify(record)]);
      const gateway:RockdevMediaGateway={
        authorizeUpload:async()=>({uploadUrl:"https://media.example/v1/uploads/x/content?cap=abc",uploadMethod:"PUT",requiredHeaders:{"x-test":"1"}}),
        finalizeUpload:async()=>({objectKey:`sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:image.length,mimeType:"image/jpeg",width:747,height:528,
          canonicalPixelSha256:pixel,pixelDecoderSha256:"c".repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:"https://media.example/photo",expiresAt:new Date(Date.now()+120000).toISOString()}),
        uploadStatus:async({uploadId})=>({schemaVersion:1,contract:"topomare.rockdev.protected-upload.v1",uploadId,chunkByteSize:1048576,totalByteSize:image.length,staged:true,received:[]}),
        resumeUpload:async()=>{throw new Error("Unexpected fixture upload renewal");},
      };
      const sourceLines=subjects.map((sourceSubjectId,index)=>({sourceSubjectId,label:String(index+1),points:[{x:0.2+index/4,y:0.9},{x:0.3+index/4,y:0.1}]}));
      await owner.query(`INSERT INTO rockdev.source_topo_inbox(sequence,source_id,source_document_id,image_sha256,width,height,page,citation,lines,image_bytes)
        VALUES(1,$1,$2,$3,747,528,7,'Fixture publisher p7',$4,$5)`,[sourceId,randomUUID(),sha,JSON.stringify(sourceLines),image]);
      const photos=new RockdevPhotoService(pool,access,gateway,undefined,new ClimbingNative(pool,{} as ClimbingClient,undefined,SOURCE_IMPORT_ACTOR));
      const topos=new RockdevTopoWorkflowService(pool,photos,gateway);
      const importer=new SourceTopoImporter(pool,photos,topos,{controlOrigin:"https://media.example",rockdevOrigin:"https://rockdev.example"});
      const tick=async()=>{
        await owner.query('SET LOCAL ROLE rockdev_api');
        try{await importer.tick();}finally{await owner.query('RESET ROLE');}
      };
      await new SourceTopoFeed(pool,"https://fixture.invalid","fixture").admit();
      const importId=(await owner.query("SELECT id FROM rockdev.source_topo_imports")).rows[0].id;
      const sessions=["01j5a7b8c9d0e1f2g3h4jkmnpq","01j5a7b8c9d0e1f2g3h4jkmnpr"],layers=[257,513];let layer=0,provisions=0;
      let nativeReset=7,painted=false;
      const agent={
        provisionDocument:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
          payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,sessionAlias:r.bootstrapContract.sessionAlias,
          drawpileSessionUlid:sessions[provisions++],photoLayerId:1,bootstrapContractSha256:r.bootstrapContractSha256,
          backgroundBlobSha256:r.bootstrapContract.backgroundBlobSha256,backgroundPixelSha256:r.bootstrapContract.backgroundPixelSha256,
          adminDescriptionSha256:r.bootstrapContract.adminDescriptionSha256,resetThreshold:0,verification:{serverRelease:"2.3.0",protocolVersion:"25.1",
            sessionHosted:true,photoLayerName:"PHOTO",photoLayerBottom:true,photoLayerLocked:true,photoLayerWritePolicy:"OPERATOR_ONLY",
            routeLayerPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",automaticHistoryReset:false}}),
        createRouteLayer:async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
          payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,
          lineId:r.lineId,semanticLayerId:r.semanticLayerId,stableCode:r.stableCode,layerName:r.layerName,drawpileLayerId:layers[layer++],
          verification:{serverRelease:"2.3.0",protocolVersion:"25.1",layerIdUnique:true,photoLayerUnchanged:true,
            brushPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",structuralWritesOperatorOnly:true,automaticHistoryReset:false}}),
        replayTopoContribution:vi.fn(async(r:any)=>{
          if(r.baseResetStartId!==nativeReset)throw new DrawpileCommandAgentRejectedError("session_reset_conflict");
          if(scenario==="occupied after cut"&&r.replayPolicy==="SOURCE_IMPORT_EMPTY_ROUTE_LAYER_V1")
            throw new DrawpileCommandAgentRejectedError("contribution_identity_conflict");
          painted=true;
          return {schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,idempotencyKey:r.idempotencyKey,
            payloadSha256:r.payloadSha256,drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,lineId:r.lineId,
            contributionId:r.contributionId,actorUserId:r.actorUserId,recordingSha256:r.recordingSha256,
            layerName:r.layerName,drawpileLayerId:r.targetRouteLayerId,replayedMessageCount:72,
            verification:{serverRelease:"2.3.0",protocolVersion:"25.1",recordingDigestVerified:true,
              baseSessionAndResetMatched:true,laterLiveHistoryAccepted:true,brushMessagesOnly:true,contributionLayerImmutable:true,
              durableSynchronized:true}};
        }),
      };
      const reads={authorizeRead:async(r:any)=>({...r,url:"https://media.example/read",expiresAt:new Date(Date.now()+120000).toISOString()})};
      const worker=new DrawpileOutboxWorker(pool as never,agent as never,reads,reads,{workerInstanceId:"source-topo-test",
        recoveryAfterSeconds:30,maxAttempts:3,retryBaseSeconds:1,retryMaxSeconds:10,minimumReadAuthorizationLifetimeMs:5000});
      const run=async()=>{
        await owner.query('SET LOCAL ROLE rockdev_drawpile_worker');
        try{return await worker.runOnce();}finally{await owner.query('RESET ROLE');}
      };
      const step=async()=>{const result=await run();if(result.status!=="SUCCEEDED")throw new Error(JSON.stringify(result));return result;};
      let revisionNumber=0;
      const producer={reconcile:vi.fn(async(request:any)=>{
        const {numbering,...identity}=request;
        const pngSha=createHash("sha256").update(`fixture revision ${++revisionNumber}`).digest("hex");
        const counts=Object.fromEntries(request.activeLines.map((line:{problemId:string})=>[line.problemId,
          painted||nativeReset!==7&&scenario==="occupied cut"?5:0]));
        return DrawingRevisionResultSchema.parse({...identity,cutResetStartId:nativeReset,cutHistoryPosition:20+revisionNumber,
          recordingPrefixSha256:"d".repeat(64),renderedObjectKey:`sha256/${pngSha.slice(0,2)}/${pngSha}`,
          renderedPngSha256:pngSha,renderedPngByteSize:2048,verificationResult:{exactPrefixVerified:true,
            activeLineMappingVerified:true,photoLayerBottomVerified:true,routeBrushPolicyVerified:true,activeLinePixelCounts:counts,
            background:{blobSha256:sha,canonicalPixelSha256:nativeReset!==7&&scenario==="changed background"?"9".repeat(64):pixel,photoLayerId:1},
            presentation:{schemaVersion:6,policy:"ROCKSUITE_TOPO_V2",palette:["#ff00e3"],defaultColor:"#ff00e3",
              ...(numbering?{numbering}:{}),routes:request.activeLines.map((line:{problemId:string},index:number)=>({
                lineId:line.problemId,number:index+1,labelColor:"#ff00e3",labelDrawn:Boolean(counts[line.problemId]),
                startPosition:counts[line.problemId]?[index*10,90]:null
              }))},
            ...(request.attributedContributions?{attributedContributions:request.attributedContributions}:{})},verifiedAt:new Date().toISOString()});
      })};
      const revisions=new DrawingRevisionWorker(pool,producer,0);
      const captureCut=async()=>{
        const result=await revisions.processNext();
        if(result.status==="FAILED"){
          const row=(await owner.query("SELECT last_error FROM rockdev.outbox WHERE id=$1",[result.outboxId])).rows[0];
          throw new Error(`Fixture revision failed: ${row?.last_error ?? "no retained failure"}`);
        }
        return result;
      };

      const put=vi.spyOn(globalThis,"fetch").mockResolvedValue(new Response(null,{status:204}));
      try{await tick();}finally{put.mockRestore();}
      expect(JSON.stringify((await owner.query("SELECT state,failure_code FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0])).toBe(JSON.stringify({state:"PENDING",failure_code:null}));
      const lines=(await owner.query(`SELECT line.id,line.created_by FROM rockdev.source_topo_import_lines input
        JOIN rockdev.topo_lines line ON line.id=input.line_id WHERE input.import_id=$1 ORDER BY input.source_label`,[importId])).rows;
      expect(lines.map(line=>line.created_by)).toEqual([SOURCE_IMPORT_ACTOR,SOURCE_IMPORT_ACTOR]);
      expect(await step()).toMatchObject({commandTopic:"drawpile.document.provision"});
      expect(await step()).toMatchObject({commandTopic:"drawpile.route_layer.create"});
      expect(await step()).toMatchObject({commandTopic:"drawpile.route_layer.create"});
      await tick();
      expect(agent.replayTopoContribution).not.toHaveBeenCalled();
      expect(await captureCut()).toMatchObject({status:"SUCCEEDED"});

      // A person cannot open the layer while the import is still writing to it.
      const editing=new RockdevTopoWorkflowService(pool,photos,gateway,"https://draw.example");
      await expect(editing.launchEditor({userId:SOURCE_IMPORT_ACTOR,displayName:"Editor"},lines[0].id,{mutationId:randomUUID()})).rejects.toMatchObject({code:"drawing_unavailable"});

      await tick();
      {
        const originals=(await owner.query("SELECT * FROM rockdev.offline_markup_recordings_v9 ORDER BY operation_id")).rows;
        const document=(await owner.query("SELECT id FROM rockdev.drawing_documents")).rows[0].id;
        const rejected=async(code:string)=>expect(await run()).toMatchObject({status:"FAILED",failureCode:code,retryable:false});
        nativeReset=8;
        for(const _ of originals)await rejected("agent_rejected_session_reset_conflict");
        expect(painted).toBe(false);
        const view=importer as unknown as {lines(importId:string):Promise<unknown[]>};
        const beforeRecovery=await view.lines(importId);
        const prior=(await owner.query("SELECT * FROM rockdev.adapter_command_executions WHERE command_topic='drawpile.topo_contribution.replay' ORDER BY idempotency_key")).rows;
        const state=async()=> (await owner.query("SELECT state,failure_code FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0];
        if(scenario==="editor lease"){
          // A user admitted after the original failure may have edited and
          // erased a line. Its retained lease rules out an automatic recovery.
          for(const line of lines){
            const launch=await editing.launchEditor({userId:SOURCE_IMPORT_ACTOR,displayName:"Editor"},line.id,{mutationId:randomUUID()});
            await owner.query("UPDATE rockdev.topo_editor_leases SET released_at=clock_timestamp(),release_reason='DONE' WHERE launch_id=$1",
              [launch.launchId]);
          }
        }
        if(scenario==="new reset"){
          await owner.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
            VALUES('drawing.revision.reconcile',$1,jsonb_build_object('drawingDocumentId',$1::uuid,
              'requestedBy',$2::uuid,'reason','OFFLINE_MARKUP_BASE','idempotencyKey','fixture-reset'))`,[document,SOURCE_IMPORT_ACTOR]);
          expect(await captureCut()).toMatchObject({status:"SUCCEEDED"});
        }else{
          await tick();await tick();
          expect(await state()).toEqual({state:"FAILED",failure_code:"agent_rejected_session_reset_conflict"});
          if(scenario!=="editor lease")expect(await captureCut()).toMatchObject({status:"SUCCEEDED"});
        }
        await tick();await tick();
        if(["occupied cut","editor lease","changed background"].includes(scenario)){
          expect(await run()).toEqual({status:"IDLE"});
          expect(await state()).toEqual({state:"FAILED",failure_code:"agent_rejected_session_reset_conflict"});
          expect((await owner.query("SELECT count(*)::int n FROM rockdev.topo_line_contributions")).rows[0].n).toBe(originals.length);
          expect((await owner.query("SELECT count(*)::int n FROM rockdev.audit_events WHERE action='source_topo_import.reset_replay_held'")).rows[0].n)
            .toBe(originals.length);
        }else{
          expect(await state()).toEqual({state:"PENDING",failure_code:null});
          if(scenario==="new reset"){
            // A second tick can have read the rejected row before the recovery
            // transaction swapped the source line's contribution pointer.
            const stale=vi.spyOn(view,"lines").mockResolvedValueOnce(beforeRecovery);
            try{await tick();}finally{stale.mockRestore();}
            expect(await state()).toEqual({state:"PENDING",failure_code:null});
          }
          const reads=(await owner.query("SELECT contribution_id,bytes FROM rockdev.recording_provider_objects")).rows;
          expect(reads).toHaveLength(originals.length);
          for(const recording of reads)
            expect(originals.some(original=>original.contribution_id!==recording.contribution_id&&original.bytes.equals(recording.bytes))).toBe(true);
          await expect(editing.launchEditor({userId:SOURCE_IMPORT_ACTOR,displayName:"Editor"},lines[0].id,{mutationId:randomUUID()}))
            .rejects.toMatchObject({code:"drawing_unavailable"});
          if(scenario==="second reset")nativeReset=9;
          for(const _ of originals){
            if(scenario==="occupied after cut")await rejected("agent_rejected_contribution_identity_conflict");
            else if(scenario==="second reset")await rejected("agent_rejected_session_reset_conflict");
            else expect(await step()).toMatchObject({commandTopic:"drawpile.topo_contribution.replay"});
          }
          expect(await run()).toEqual({status:"IDLE"});
          const replays=agent.replayTopoContribution.mock.calls.slice(originals.length).map(([call])=>call);
          for(const replay of replays){
            const original=agent.replayTopoContribution.mock.calls.slice(0,originals.length).map(([call])=>call)
              .find(call=>call.lineId===replay.lineId);
            expect(replay).toMatchObject({replayPolicy:"SOURCE_IMPORT_EMPTY_ROUTE_LAYER_V1",baseResetStartId:8,
              drawpileSessionUlid:sessions[0],backgroundPixelSha256:pixel,recordingSha256:original.recordingSha256,
              targetRouteLayerId:original.targetRouteLayerId});
            expect(replay.baseHistoryPosition).toBeGreaterThan(original.baseHistoryPosition);
            expect(replay.idempotencyKey).not.toBe(original.idempotencyKey);
          }
          await tick();
          while((await captureCut()).status!=="IDLE");
          await tick();
          expect((await owner.query("SELECT count(*)::int n FROM rockdev.topo_line_contributions")).rows[0].n).toBe(originals.length*2);
          expect((await state()).state).toBe(["occupied after cut","second reset"].includes(scenario)?"FAILED":"APPLIED");
        }
        expect((await owner.query("SELECT * FROM rockdev.offline_markup_recordings_v9 ORDER BY operation_id")).rows).toEqual(originals);
        expect((await owner.query("SELECT * FROM rockdev.adapter_command_executions WHERE idempotency_key=ANY($1::text[]) ORDER BY idempotency_key",
          [prior.map(command=>command.idempotency_key)])).rows).toEqual(prior);
      }
    });
  });
});
