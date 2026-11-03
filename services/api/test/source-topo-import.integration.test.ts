import {numberedPresentation} from './numbered-presentation-fixture.js';
import {createHash,randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {DrawingRevisionResultSchema} from "@topomare/rockdev-contracts";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {RockdevPhotoService,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevTopoWorkflowService} from "../src/rockdev/topo-workflow-service.js";
import {DrawpileOutboxWorker} from "../src/rockdev/drawpile-outbox-worker.js";
import {DrawingRevisionWorker} from "../src/rockdev/drawing-revision-worker.js";
import {SOURCE_IMPORT_ACTOR,SourceTopoImporter,sourceImportAccess} from "../src/rockdev/source-topo-importer.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("source topo import",()=>{
  it("draws source lines on ordinary route layers and keeps people out until it finishes",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const person=randomUUID(),boulder=randomUUID(),image=Buffer.from("fixture topo photo"),sha=createHash("sha256").update(image).digest("hex"),pixel="b".repeat(64);
      const deny={check:vi.fn(async()=>({allowed:false}))};
      const access=sourceImportAccess(deny) as never;
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-source-topo-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,person]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,'Bloco fixture','DIRECT',$2,2,
        ST_SetSRID(ST_Point(-8,41),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,[boulder,person]);
      const problems=[randomUUID(),randomUUID()];
      for(const [index,id] of problems.entries())await owner.query(`INSERT INTO rockdev.undrawn_problems(id,boulder_id,name,description,grade,created_by)
        VALUES($1,$2,$3,'',NULL,$4)`,[id,boulder,`Bloco ${"XY"[index]}`,person]);
      const gateway:RockdevMediaGateway={
        authorizeUpload:async()=>({uploadUrl:"https://media.example/v1/uploads/x/content?cap=abc",uploadMethod:"PUT",requiredHeaders:{"x-test":"1"}}),
        finalizeUpload:async()=>({objectKey:`sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:image.length,mimeType:"image/jpeg",width:747,height:528,
          canonicalPixelSha256:pixel,pixelDecoderSha256:"c".repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:"https://media.example/photo",expiresAt:new Date(Date.now()+120000).toISOString()}),
        uploadStatus:async({uploadId})=>({schemaVersion:1,contract:"topomare.rockdev.protected-upload.v1",uploadId,chunkByteSize:1048576,totalByteSize:image.length,staged:true,received:[]}),
        resumeUpload:async()=>{throw new Error("Unexpected fixture upload renewal");},
      };
      const put=vi.spyOn(globalThis,"fetch").mockResolvedValue(new Response(null,{status:204}));
      const photos=new RockdevPhotoService(pool,access,gateway);
      const topos=new RockdevTopoWorkflowService(pool,photos,gateway);
      const importer=new SourceTopoImporter(pool,photos,topos,{controlOrigin:"http://media-gateway:59090",rockdevOrigin:"https://rockdev.example"});
      const importId=randomUUID(),operations=[randomUUID(),randomUUID()];
      await owner.query(`INSERT INTO rockdev.source_topo_imports(id,boulder_id,source_id,source_page,citation,image_sha256,image_mime_type,image_width,image_height,image_bytes,batch_id,upload_mutation_id)
        VALUES($1,$2,'penoita',7,'Guia Penoita, p. 7',$3,'image/jpeg',747,528,$4,$5,$6)`,[importId,boulder,sha,image,randomUUID(),randomUUID()]);
      for(const [index,operation] of operations.entries())await owner.query(`INSERT INTO rockdev.source_topo_import_lines(import_id,operation_id,source_problem_id,source_label,markup)
        VALUES($1,$2,$3,$4,$5::jsonb)`,[importId,operation,problems[index],String(19+index),JSON.stringify({schemaVersion:1,contract:"topomare.rockdev.offline-markup.v1",
        image:{sha256:sha,width:747,height:528},strokes:[{colour:"YELLOW",widthFraction:0.019,points:[{x:0.2+index/4,y:0.9},{x:0.3+index/4,y:0.1}]}]})]);

      const session="01j5a7b8c9d0e1f2g3h4jkmnpq",layers=[257,513];let layer=0;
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
          lineId:r.lineId,semanticLayerId:r.semanticLayerId,stableCode:r.stableCode,layerName:r.layerName,drawpileLayerId:layers[layer++],
          verification:{serverRelease:"2.3.0",protocolVersion:"25.1",layerIdUnique:true,photoLayerUnchanged:true,
            brushPolicy:"AUTHENTICATED_ROUTE_BRUSH_ONLY",structuralWritesOperatorOnly:true,automaticHistoryReset:false}}),
        replayTopoContribution:vi.fn(async(r:any)=>({schemaVersion:1,status:"succeeded",commandTopic:r.commandTopic,
          idempotencyKey:r.idempotencyKey,payloadSha256:r.payloadSha256,contributionId:r.contributionId,
          drawingDocumentId:r.drawingDocumentId,drawpileSessionUlid:r.drawpileSessionUlid,lineId:r.lineId,
          actorUserId:r.actorUserId,recordingSha256:r.recordingSha256,layerName:r.layerName,drawpileLayerId:r.targetRouteLayerId,
          replayedMessageCount:72,verification:{serverRelease:"2.3.0",protocolVersion:"25.1",recordingDigestVerified:true,
            baseSessionAndResetMatched:true,laterLiveHistoryAccepted:true,brushMessagesOnly:true,contributionLayerImmutable:true,
            durableSynchronized:true}})),
      };
      const reads={authorizeRead:async(r:any)=>({...r,url:"https://media.example/read",expiresAt:new Date(Date.now()+120000).toISOString()})};
      const worker=new DrawpileOutboxWorker(pool as never,agent as never,reads,reads,{workerInstanceId:"source-topo-test",
        recoveryAfterSeconds:30,maxAttempts:3,retryBaseSeconds:1,retryMaxSeconds:10,minimumReadAuthorizationLifetimeMs:5000});
      const step=async()=>{const result=await worker.runOnce();if(result.status!=="SUCCEEDED")throw new Error(JSON.stringify(result));return result;};
      let revisionNumber=0;
      const producer={reconcile:vi.fn(async(request:any)=>{
        const {numbering,...identity}=request;
        const pngSha=createHash("sha256").update(`fixture revision ${++revisionNumber}`).digest("hex");
        return DrawingRevisionResultSchema.parse({...identity,cutResetStartId:7,cutHistoryPosition:20+revisionNumber,
          recordingPrefixSha256:"d".repeat(64),renderedObjectKey:`sha256/${pngSha.slice(0,2)}/${pngSha}`,
          renderedPngSha256:pngSha,renderedPngByteSize:2048,verificationResult:{...numberedPresentation(request),exactPrefixVerified:true,
            ...(request.attributedContributions?{attributedContributions:request.attributedContributions}:{})},verifiedAt:new Date().toISOString()});
      })};
      const revisions=new DrawingRevisionWorker(pool,producer);

      await importer.tick();
      expect(JSON.stringify((await owner.query("SELECT state,failure_code FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0])).toBe(JSON.stringify({state:"PENDING",failure_code:null}));
      expect(put.mock.calls[0]?.[0]).toBe("http://media-gateway:59090/v1/uploads/x/content?cap=abc");
      const photo=(await owner.query("SELECT uploader_user_id FROM rockdev.protected_photos photo JOIN rockdev.source_topo_imports i ON i.photo_id=photo.id WHERE i.id=$1",[importId])).rows[0];
      expect(photo.uploader_user_id).toBe(SOURCE_IMPORT_ACTOR);
      const lines=(await owner.query("SELECT line.id,line.created_by,line.problem_name FROM rockdev.source_topo_import_lines l JOIN rockdev.topo_lines line ON line.id=l.line_id WHERE l.import_id=$1 ORDER BY l.source_label",[importId])).rows;
      expect(lines.map(line=>[line.problem_name,line.created_by])).toEqual([["Bloco X",SOURCE_IMPORT_ACTOR],["Bloco Y",SOURCE_IMPORT_ACTOR]]);

      // One photo, one drawing, two layers.
      expect((await owner.query("SELECT count(DISTINCT drawing_document_id)::int n FROM rockdev.topo_lines WHERE id=ANY($1::uuid[])",[lines.map(line=>line.id)])).rows[0].n).toBe(1);

      expect(await step()).toMatchObject({commandTopic:"drawpile.document.provision"});
      expect(await step()).toMatchObject({commandTopic:"drawpile.route_layer.create"});
      expect(await step()).toMatchObject({commandTopic:"drawpile.route_layer.create"});
      await importer.tick();
      expect(agent.replayTopoContribution).not.toHaveBeenCalled();
      expect(await revisions.processNext()).toMatchObject({status:"SUCCEEDED"});

      // A person cannot open the layer while the import is still writing to it.
      const editing=new RockdevTopoWorkflowService(pool,photos,gateway,"https://draw.example");
      await expect(editing.launchEditor({userId:person,displayName:"Person"},lines[0].id,{mutationId:randomUUID()})).rejects.toMatchObject({code:"drawing_unavailable"});

      await importer.tick();
      expect(await step()).toMatchObject({commandTopic:"drawpile.topo_contribution.replay"});
      expect(await step()).toMatchObject({commandTopic:"drawpile.topo_contribution.replay"});
      const calls=agent.replayTopoContribution.mock.calls.map(call=>call[0] as any).sort((a,b)=>a.targetRouteLayerId-b.targetRouteLayerId);
      expect(calls.map(call=>[call.replayPolicy,call.targetRouteLayerId,call.actorUserId])).toEqual([
        ["SOURCE_IMPORT_ROUTE_LAYER_V1",257,SOURCE_IMPORT_ACTOR],["SOURCE_IMPORT_ROUTE_LAYER_V1",513,SOURCE_IMPORT_ACTOR]]);

      await importer.tick();
      expect(await revisions.processNext()).toMatchObject({status:"SUCCEEDED"});
      while((await revisions.processNext()).status!=="IDLE");
      // Source ink must not be presented to Drawpile as a locked branch.
      expect(producer.reconcile.mock.calls.at(-1)?.[0].attributedContributions).toBeUndefined();
      await importer.tick();
      expect((await owner.query("SELECT state,failure_code FROM rockdev.source_topo_imports WHERE id=$1",[importId])).rows[0]).toEqual({state:"APPLIED",failure_code:null});

      // Only the system actor skips Platform.
      await expect(photos.createUploadIntent(person,boulder,{mutationId:randomUUID(),fileName:"x.jpg",byteSize:1,mimeType:"image/jpeg",sha256:sha,width:1,height:1,capturedAt:new Date().toISOString()}))
        .rejects.toMatchObject({code:"permission_denied"});
      expect(deny.check).toHaveBeenCalled();
      put.mockRestore();
    });
  });
});
