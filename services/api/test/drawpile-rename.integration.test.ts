import {deriveTopoLayerLabel} from "@topomare/rockdev-contracts";
import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {RockdevPhotoService, type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {DrawpileOutboxWorker} from "../src/rockdev/drawpile-outbox-worker.js";
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("native rename command lifecycle against PostgreSQL",()=>{
 it("orders creation, fences stale claims, retains receipts and exports the acknowledged title",async()=>{
  await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(), boulder=randomUUID(), sha="a".repeat(64), pixel="b".repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-topo-safety-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,'Fixture boulder','DIRECT',$2,2,
        ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','DEVELOPMENT_ADVANCED','BOULDER')`,[boulder,actor]);
      const gateway:RockdevMediaGateway={
        authorizeUpload:async()=>({uploadUrl:"https://media.example/upload",uploadMethod:"PUT",requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/aa/${sha}`,sha256:sha,byteSize:2048,mimeType:"image/jpeg",width:100,height:100,
          canonicalPixelSha256:pixel,pixelDecoderSha256:"c".repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:"https://media.example/photo",expiresAt:new Date(Date.now()+60000).toISOString()}),
      };
      const service=new RockdevPhotoService(pool,{check:async()=>({allowed:true})} as never,gateway);
      await owner.query("SET LOCAL ROLE rockdev_api");
      const upload=await service.createUploadIntent(actor,boulder,{mutationId:randomUUID(),fileName:"fixture.jpg",byteSize:2048,
        mimeType:"image/jpeg",sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()});
      const photo=await service.completeUpload(actor,upload.uploadId,{});
      const drawing=await service.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:pixel});
      const created=await service.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:"Fixture problem",
        description:"Sit start; top out.",safety:{fallZone:2,crashpadCount:null,sitpadCount:null}});

      await service.updateLine(actor,created.lineId,{mutationId:randomUUID(),expectedRevision:1,problemName:"New title",
       gradeValue:null,description:"Updated description",safety:{fallZone:2,crashpadCount:null,sitpadCount:null}});
      await owner.query("RESET ROLE");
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
      };
      const media={authorizeRead:async(r:any)=>({...r,url:"https://media.example/read",expiresAt:new Date(Date.now()+120000).toISOString()})};
      const worker=new DrawpileOutboxWorker(pool as never,agent as never,media,{} as never,{workerInstanceId:"rename-test",
       recoveryAfterSeconds:30,maxAttempts:3,retryBaseSeconds:1,retryMaxSeconds:10,minimumReadAuthorizationLifetimeMs:5000});
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.document.provision"});
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.route_layer.create"});
      const creationReceipt=(await owner.query("SELECT result_payload FROM rockdev.adapter_command_executions WHERE idempotency_key=$1",[`drawpile-layer:${created.lineId}`])).rows[0].result_payload;
      const first=(await owner.query("SELECT * FROM rockdev.claim_next_drawpile_command('rename-test',30,3,1,10)")).rows[0];
      expect(first.command_topic).toBe("drawpile.route_layer.rename");
      expect((await owner.query("SELECT label,pending_rename_id FROM rockdev.topo_lines WHERE id=$1",[created.lineId])).rows[0]).toMatchObject({label:"Fixture problem",pending_rename_id:first.payload.renameId});
      const edit={mutationId:randomUUID(),expectedRevision:2,problemName:"New title",gradeValue:null,description:"Concurrent descriptive edit",
        safety:{fallZone:3 as const,crashpadCount:4,sitpadCount:null}};
      await owner.query("SET LOCAL ROLE rockdev_api");await service.updateLine(actor,created.lineId,edit);await owner.query("RESET ROLE");
      const receipt={schemaVersion:1,status:"succeeded",commandTopic:first.command_topic,idempotencyKey:first.idempotency_key,
       payloadSha256:first.payload_sha256,drawingDocumentId:drawing.drawingDocumentId,drawpileSessionUlid:session,
       lineId:created.lineId,renameId:first.payload.renameId,semanticLayerId:first.payload.semanticLayerId,
       stableCode:first.payload.stableCode,layerName:first.payload.layerName,newLayerName:first.payload.newLayerName,drawpileLayerId:257,
       verification:{serverRelease:"2.3.0",protocolVersion:"25.1",layerIdentityUnchanged:true,artworkUnchanged:true,accessPolicyUnchanged:true,durableSynchronized:true}};
      const complete=(claim:any,result=receipt)=>owner.query("SELECT * FROM rockdev.complete_drawpile_route_layer_rename($1,$2,$3,$4,'rename-test',$5,$6,$7,$8,$9)",
       [claim.outbox_id,claim.idempotency_key,claim.payload_sha256,claim.attempt,claim.claim_token,claim.payload.renameId,result.drawpileSessionUlid,result.drawpileLayerId,result]);
      await owner.query("SAVEPOINT rejected_export");
      await expect(owner.query("SELECT * FROM rockdev.request_drawpile_export($1,$2)",[drawing.drawingDocumentId,actor])).rejects.toMatchObject({code:"23514"});
      await owner.query("ROLLBACK TO SAVEPOINT rejected_export");
      for(const mismatch of [{drawpileLayerId:258},{drawpileSessionUlid:"01j5a7b8c9d0e1f2g3h4jkmnpr"}]){
        await owner.query("SAVEPOINT wrong_identity");
        expect((await complete(first,{...receipt,...mismatch})).rows[0].completion_outcome).toBe("ORPHANED");
        await owner.query("ROLLBACK TO SAVEPOINT wrong_identity");
      }
      await owner.query("SAVEPOINT wrong_title");
      await expect(complete(first,{...receipt,newLayerName:"R000001 Wrong"})).rejects.toThrow(/result contract mismatch/);
      await owner.query("ROLLBACK TO SAVEPOINT wrong_title");
      await owner.query("UPDATE rockdev.adapter_command_executions SET last_attempted_at=clock_timestamp()-interval '31 seconds' WHERE idempotency_key=$1",[first.idempotency_key]);
      const recovered=(await owner.query("SELECT * FROM rockdev.claim_next_drawpile_command('rename-test',30,3,1,10)")).rows[0];
      expect(recovered.claim_token).not.toBe(first.claim_token);
      expect((await complete(first)).rows[0].completion_outcome).toBe("STALE");
      expect((await complete(recovered)).rows[0].completion_outcome).toBe("APPLIED");
      expect((await complete(recovered)).rows[0].completion_outcome).toBe("STALE");
      expect((await owner.query("SELECT label,pending_rename_id,description FROM rockdev.topo_lines WHERE id=$1",[created.lineId])).rows[0]).toEqual({label:"New title",pending_rename_id:null,description:edit.description});
      expect((await owner.query("SELECT result_payload FROM rockdev.adapter_command_executions WHERE idempotency_key=$1",[`drawpile-layer:${created.lineId}`])).rows[0].result_payload).toEqual(creationReceipt);
      for(const sql of ["UPDATE rockdev.topo_line_rename_jobs SET requested_label='Changed' WHERE id=$1","UPDATE rockdev.topo_line_rename_jobs SET receipt='{}'::jsonb WHERE id=$1"]){
        await owner.query("SAVEPOINT immutable_receipt");await expect(owner.query(sql,[first.payload.renameId])).rejects.toThrow(/immutable/);await owner.query("ROLLBACK TO SAVEPOINT immutable_receipt");
      }
      const originalClaim=(await owner.query("SELECT * FROM rockdev.adapter_command_executions execution JOIN rockdev.drawpile_command_controls control USING(idempotency_key) WHERE idempotency_key=$1",[`drawpile-layer:${created.lineId}`])).rows[0];
      expect((await owner.query("SELECT * FROM rockdev.complete_drawpile_route_layer($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
       [originalClaim.outbox_id,originalClaim.idempotency_key,originalClaim.payload_sha256,originalClaim.attempts,originalClaim.current_worker_instance_id,
        originalClaim.current_claim_token,created.lineId,session,257,creationReceipt])).rows[0].completion_outcome).toBe("STALE");
      await owner.query("SET LOCAL ROLE rockdev_api");
      const longName="F".repeat(117)+" 😀 final title";
      for(const name of [longName,"X".repeat(119)+"😀 tail","X".repeat(119)+"\u00a0tail","X".repeat(118)+"\ufeff tail"]){
       expect((await owner.query("SELECT rockdev.drawpile_route_label($1) AS label",[name])).rows[0].label).toBe(deriveTopoLayerLabel(name));
      }
      await service.updateLine(actor,created.lineId,{...edit,mutationId:randomUUID(),expectedRevision:3,problemName:longName});
      await owner.query("RESET ROLE");
      let renameRequest:any;
      (agent as any).renameRouteLayer=async(r:any)=>{
        renameRequest=r;
        const {label:_,newLabel:__,...identity}=r;
        return {...identity,status:"succeeded",verification:receipt.verification};
      };
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.route_layer.rename"});
      expect(renameRequest).toMatchObject({drawpileLayerId:257,drawpileSessionUlid:session,label:"New title",newLabel:deriveTopoLayerLabel(longName)});
      expect((await complete(recovered)).rows[0].completion_outcome).toBe("STALE");
      const exported=(await owner.query("SELECT * FROM rockdev.request_drawpile_export($1,$2)",[drawing.drawingDocumentId,actor])).rows[0];
      expect((await owner.query("SELECT layer_name FROM rockdev.drawing_export_job_lines WHERE export_job_id=$1",[exported.export_job_id])).rows[0].layer_name).toBe(renameRequest.newLayerName);
      expect((await owner.query("SELECT * FROM rockdev.claim_next_drawpile_command('rename-test',30,3,1,10)")).rows).toEqual([]);
  });
 },30000);
});
