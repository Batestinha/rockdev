import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {RockdevPhotoService,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {DrawpileOutboxWorker} from "../src/rockdev/drawpile-outbox-worker.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;

describe.skipIf(!file)("stable-code Drawpile layers against PostgreSQL",()=>{
  it("provisions once, keeps presentation edits out of native layer identity, and exports the stable title",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),boulder=randomUUID(),sha="a".repeat(64),pixel="b".repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-topo-stable-layer-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind) VALUES($1,NULL,'Fixture boulder','DIRECT',$2,2,
        ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,[boulder,actor]);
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
        description:"Sit start; top out.",observedAt:new Date().toISOString(),characteristics:[]});
      await service.updateLine(actor,created.lineId,{mutationId:randomUUID(),expectedRevision:1,problemName:"New title",
        gradeValue:null,description:"Updated description"});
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
      const worker=new DrawpileOutboxWorker(pool as never,agent as never,media,{} as never,{workerInstanceId:"stable-layer-test",
        recoveryAfterSeconds:30,maxAttempts:3,retryBaseSeconds:1,retryMaxSeconds:10,minimumReadAuthorizationLifetimeMs:5000});
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.document.provision"});
      expect(await worker.runOnce()).toMatchObject({status:"SUCCEEDED",commandTopic:"drawpile.route_layer.create"});
      const readyEvents=(await owner.query(`SELECT event_kind,record_id,actor_user_id FROM rockdev.collaboration_events
        WHERE place_id=$1 AND record_id=$2 AND event_kind='TOPO_STATUS' ORDER BY sequence`,[boulder,created.lineId])).rows;
      expect(readyEvents).toEqual([
        {event_kind:'TOPO_STATUS',record_id:created.lineId,actor_user_id:actor},
        {event_kind:'TOPO_STATUS',record_id:created.lineId,actor_user_id:actor},
      ]);
      expect(await worker.runOnce()).toEqual({status:'IDLE'});

      const line=(await owner.query("SELECT label,problem_name,pending_rename_id,drawpile_layer_id FROM rockdev.topo_lines WHERE id=$1",[created.lineId])).rows[0];
      expect(line).toEqual({label:created.stableCode,problem_name:"New title",pending_rename_id:null,drawpile_layer_id:"257"});
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.topo_line_rename_jobs WHERE line_id=$1",[created.lineId])).rows[0].n).toBe(0);
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.outbox WHERE topic='drawpile.route_layer.rename' AND aggregate_id=$1",[drawing.drawingDocumentId])).rows[0].n).toBe(0);

      await owner.query("SET LOCAL ROLE rockdev_api");
      await service.updateLine(actor,created.lineId,{mutationId:randomUUID(),expectedRevision:2,problemName:"Final public name",
        gradeValue:"6B",description:"Final descriptive constraints."});
      await owner.query("RESET ROLE");
      const exported=(await owner.query("SELECT * FROM rockdev.request_drawpile_export($1,$2)",[drawing.drawingDocumentId,actor])).rows[0];
      expect((await owner.query("SELECT layer_name FROM rockdev.drawing_export_job_lines WHERE export_job_id=$1",[exported.export_job_id])).rows[0].layer_name).toBe(created.stableCode);
      expect((await owner.query("SELECT * FROM rockdev.claim_next_drawpile_command('stable-layer-test',30,3,1,10)")).rows).toEqual([]);
    });
  },30000);
});
