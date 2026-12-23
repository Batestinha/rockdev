import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {RockdevPhotoService, type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevTopoWorkflowService} from "../src/rockdev/topo-workflow-service.js";
import {RockdevCharacteristicService} from "../src/rockdev/characteristic-service.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("problem metadata against PostgreSQL",()=>{
  it("persists editable metadata, replays exactly, checks revisions and protects export completeness",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(), boulder=randomUUID(), sha="a".repeat(64), pixel="b".repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-topo-safety-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,actor]);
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
        description:"Sit start; top out.",observedAt:new Date().toISOString(),characteristics:[
          {key:"LANDING",valueSchemaVersion:1,value:{stars:2}}]});
      const before=(await pool.query<{aggregate_revision:string}>("SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1",[boulder])).rows[0]!;
      const edit={mutationId:randomUUID(),expectedRevision:1,problemName:"Fixture problem",gradeValue:"6A",
        description:"Start sitting on the left edge; top out above."};
      expect(await service.updateLine(actor,created.lineId,edit)).toMatchObject({metadataRevision:2,renamePending:false,replayed:false});
      expect(await service.updateLine(actor,created.lineId,edit)).toMatchObject({metadataRevision:2,replayed:true});
      await expect(service.updateLine(actor,created.lineId,{...edit,description:"different"})).rejects.toMatchObject({code:"idempotency_conflict"});
      await expect(service.updateLine(actor,created.lineId,{...edit,mutationId:randomUUID()})).rejects.toMatchObject({code:"metadata_revision_conflict"});
      const media=await service.listPlaceMedia(actor,boulder);
      expect(media.boulders[0]!.photos[0]!.drawing!.lines[0]).toMatchObject({problemName:"Fixture problem",description:edit.description,
        characteristics:[expect.objectContaining({key:"LANDING",value:{stars:2}})],
        gradeSystem:"Font",gradeValue:"6A",metadataRevision:2});
      expect(Number((await pool.query<{aggregate_revision:string}>("SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1",[boulder])).rows[0]!.aggregate_revision)).toBeGreaterThan(Number(before.aggregate_revision));
      await owner.query("RESET ROLE");
      await owner.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),
        drawpile_session_ulid='01j5a7b8c9d0e1f2g3h4jkmnpq',drawpile_photo_layer_id=1 WHERE id=$1`,[drawing.drawingDocumentId]);
      await owner.query("UPDATE rockdev.topo_lines SET drawpile_layer_id=NULL WHERE id=$1",[created.lineId]);
      await owner.query("SET LOCAL ROLE rockdev_api");
      // Call inside a service transaction savepoint so the expected SQL failure does not abort the fixture.
      const tx=await pool.connect();await tx.query("BEGIN");
      await expect(tx.query("SELECT * FROM rockdev.request_drawpile_export($1,$2)",[drawing.drawingDocumentId,actor])).rejects.toMatchObject({code:"23514"});
      await tx.query("ROLLBACK");tx.release();
      expect((await service.listPlaceMedia(actor,boulder)).boulders[0]!.photos[0]!.drawing!.canRequestExport).toBe(false);
      await owner.query("UPDATE rockdev.topo_lines SET drawpile_layer_id=257 WHERE id=$1",[created.lineId]);
      await service.updateLine(actor,created.lineId,{...edit,mutationId:randomUUID(),expectedRevision:2,problemName:"Renamed problem"});
      const pending=(await service.listPlaceMedia(actor,boulder)).boulders[0]!.photos[0]!.drawing!;
      expect(pending.lines[0]).toMatchObject({problemName:"Renamed problem",label:created.stableCode,renamePending:false,metadataRevision:3});
      expect(pending.canRequestExport).toBe(true);
      await expect(service.updateLine(actor,created.lineId,{...edit,mutationId:randomUUID(),expectedRevision:3,problemName:"Second name"}))
        .resolves.toMatchObject({metadataRevision:4,renamePending:false});
      const workflows=new RockdevTopoWorkflowService(pool,service,gateway,"https://rockdevdraw.topomare.de");
      const launchRequest={mutationId:randomUUID()};
      const editor={userId:actor,displayName:"Fixture editor"};
      const launch=await workflows.launchEditor(editor,created.lineId,launchRequest);
      expect(launch).toMatchObject({problemId:created.lineId,drawingDocumentId:drawing.drawingDocumentId});
      expect(launch.editorUrl).toContain("https://rockdevdraw.topomare.de/");
      expect(await workflows.launchEditor(editor,created.lineId,launchRequest)).toEqual(launch);
      expect(await workflows.editorStatus(created.lineId)).toMatchObject({state:"PENDING",
        editorDisplayName:"Fixture editor"});
      expect(await workflows.editorPresentation(actor,launch.launchId)).toMatchObject({
        targetProblemId:created.lineId,layers:[{problemId:created.lineId,layerId:257}]});
      await expect(workflows.launchEditor({userId:randomUUID(),displayName:"Second editor"},
        created.lineId,{mutationId:randomUUID()})).rejects.toMatchObject({code:"editor_conflict"});
      expect(await workflows.done(actor,created.lineId,{launchId:launch.launchId}))
        .toMatchObject({released:true,revisionRequested:true});
      expect(await workflows.done(actor,created.lineId,{launchId:launch.launchId}))
        .toMatchObject({released:true,revisionRequested:false});
      expect(await workflows.editorStatus(created.lineId)).toMatchObject({state:"RECONCILING"});
      const authenticatedBeforeSnapshot=await workflows.launchEditor(editor,created.lineId,
        {mutationId:randomUUID()});
      await owner.query("RESET ROLE");
      await owner.query(`UPDATE rockdev.topo_editor_launches SET consumed_at=clock_timestamp()
        WHERE id=$1`,[authenticatedBeforeSnapshot.launchId]);
      await owner.query("SET LOCAL ROLE rockdev_api");
      expect(await workflows.done(actor,created.lineId,{launchId:authenticatedBeforeSnapshot.launchId}))
        .toMatchObject({released:true,revisionRequested:true});
      const consumedDone=(await pool.query<{consumed_at:Date;cancelled_at:Date|null}>(`
        SELECT consumed_at,cancelled_at FROM rockdev.topo_editor_launches WHERE id=$1`,
        [authenticatedBeforeSnapshot.launchId])).rows[0]!;
      expect(consumedDone.consumed_at).toBeInstanceOf(Date);
      expect(consumedDone.cancelled_at).toBeNull();
      const connected=await workflows.launchEditor(editor,created.lineId,{mutationId:randomUUID()});
      const lease=(await pool.query<{id:string}>(`SELECT id FROM rockdev.topo_editor_leases
        WHERE launch_id=$1`,[connected.launchId])).rows[0]!;
      await owner.query("RESET ROLE");
      await owner.query(`UPDATE rockdev.topo_editor_launches SET consumed_at=clock_timestamp()
        WHERE id=$1`,[connected.launchId]);
      await owner.query("SET LOCAL ROLE rockdev_api");
      const active=[{connectionId:"fixture-native-socket",launchId:connected.launchId,
        leaseId:lease.id,drawingDocumentId:drawing.drawingDocumentId,
        problemId:created.lineId,sequence:1}];
      expect(await workflows.reconcileEditorActivity(active)).toMatchObject({connected:1,released:0});
      expect(await workflows.editorStatus(created.lineId)).toMatchObject({state:"ACTIVE"});
      expect(await workflows.done(actor,created.lineId,{launchId:connected.launchId}))
        .toMatchObject({released:false,revisionRequested:false});
      expect(await workflows.reconcileEditorActivity([])).toMatchObject({connected:0,released:1});
      expect(await workflows.editorStatus(created.lineId)).toMatchObject({state:"RECONCILING"});
      const revisionsBeforeDone=(await pool.query("SELECT count(*)::int n FROM rockdev.outbox WHERE aggregate_id=$1 AND topic='drawing.revision.reconcile'",
        [drawing.drawingDocumentId])).rows[0]!.n;
      expect(await workflows.done(actor,created.lineId,{launchId:connected.launchId}))
        .toMatchObject({released:true,revisionRequested:false});
      expect(await workflows.done(actor,created.lineId,{launchId:connected.launchId}))
        .toMatchObject({released:true,revisionRequested:false});
      expect((await pool.query("SELECT count(*)::int n FROM rockdev.outbox WHERE aggregate_id=$1 AND topic='drawing.revision.reconcile'",
        [drawing.drawingDocumentId])).rows[0]!.n).toBe(revisionsBeforeDone);
      await expect(workflows.done(randomUUID(),created.lineId,{launchId:connected.launchId}))
        .rejects.toMatchObject({code:'editor_launch_expired'});
      await expect(workflows.done(actor,randomUUID(),{launchId:connected.launchId}))
        .rejects.toMatchObject({code:'editor_launch_expired'});
    });
  },30_000);
  it("keeps export labels and creation identity when current metadata changes after freezing starts",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(), boulder=randomUUID(), sha="a".repeat(64), pixel="b".repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-topo-safety-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,actor]);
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

      await owner.query("RESET ROLE");
      await owner.query(`UPDATE rockdev.drawing_documents SET state='ACTIVE',provisioned_at=clock_timestamp(),
        drawpile_session_ulid='01j5a7b8c9d0e1f2g3h4jkmnpq',drawpile_photo_layer_id=1 WHERE id=$1`,[drawing.drawingDocumentId]);
      await owner.query("UPDATE rockdev.topo_lines SET drawpile_layer_id=257 WHERE id=$1",[created.lineId]);
      await owner.query("SET LOCAL ROLE rockdev_api");
      const identity=(await pool.query("SELECT mutation_id,request_sha256,semantic_layer_id,drawpile_layer_id FROM rockdev.topo_lines WHERE id=$1",[created.lineId])).rows[0];
      const job=(await pool.query("SELECT * FROM rockdev.request_drawpile_export($1,$2)",[drawing.drawingDocumentId,actor])).rows[0]!;
      const frozen=(await pool.query("SELECT layer_name FROM rockdev.drawing_export_job_lines WHERE export_job_id=$1",[job.export_job_id])).rows[0];
      expect(await service.updateLine(actor,created.lineId,{mutationId:randomUUID(),expectedRevision:1,problemName:"Current published name",
        gradeValue:"6B",description:"Updated constraints after export."})).toMatchObject({metadataRevision:2,renamePending:false});
      const current=(await service.listPlaceMedia(actor,boulder)).boulders[0]!.photos[0]!.drawing!.lines[0]!;
      expect(current).toMatchObject({problemName:"Current published name",label:created.stableCode,gradeValue:"6B",
        description:"Updated constraints after export.",characteristics:[]});
      expect((await pool.query("SELECT layer_name FROM rockdev.drawing_export_job_lines WHERE export_job_id=$1",[job.export_job_id])).rows[0]).toEqual(frozen);
      expect((await pool.query("SELECT mutation_id,request_sha256,semantic_layer_id,drawpile_layer_id FROM rockdev.topo_lines WHERE id=$1",[created.lineId])).rows[0]).toEqual(identity);
      expect((await pool.query("SELECT count(*)::int n FROM rockdev.topo_line_rename_jobs WHERE line_id=$1",[created.lineId])).rows[0]!.n).toBe(0);
      const boulderRevision=Number((await pool.query<{aggregate_revision:string}>(
        "SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1",[boulder])).rows[0]!.aggregate_revision);
      const characteristicService=new RockdevCharacteristicService(pool,{check:async()=>({allowed:false})} as never);
      expect(await characteristicService.patchProblem(actor,created.lineId,{mutationId:randomUUID(),expectedRevision:2,
        observedAt:new Date().toISOString(),upsert:[{key:"LANDING",valueSchemaVersion:1,value:{stars:3}}],remove:[]}))
        .toMatchObject({resultingRevision:3,replayed:false,characteristics:[expect.objectContaining({key:"LANDING",value:{stars:3}})]});
      expect((await pool.query("SELECT count(*)::int n FROM rockdev.drawing_export_jobs WHERE drawing_document_id=$1",
        [drawing.drawingDocumentId])).rows[0]!.n).toBe(1);
      expect(Number((await pool.query<{aggregate_revision:string}>(
        "SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1",[boulder])).rows[0]!.aggregate_revision))
        .toBe(boulderRevision+1);
    });
  },30_000);
});
