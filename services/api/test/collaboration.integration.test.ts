import {createHash,randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {RockdevPhotoService,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevTopoWorkflowService} from "../src/rockdev/topo-workflow-service.js";
import {CollaborationError,CollaborationService} from "../src/rockdev/collaboration-service.js";
import type {AccessService} from "../src/access-service.js";
import {canonicalJson} from "@topomare/rockdev-contracts";
import {ServiceProjectionSnapshotV6Schema,serviceProjectionMarkerBytes}
  from "../src/rockdev/service-projection-v6.js";
import {prepareActiveMerginLedgerFixture,finalizeMerginLedgerFixture}
  from "./mergin-provisioning-ledger-fixture.js";
import {ownerFixture} from './climbing-owner-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("field collaboration against PostGIS",()=>{
  it("saves independent fields, blocks another editor, replays and rejects stale offline work",async()=>{
    await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const creator=randomUUID(),other=randomUUID();
      await client.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,
        'isolated-collaboration-fixture',$2::uuid) WHERE NOT EXISTS
        (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),creator]);
      const access={currentActor:()=>({topomareUserId:creator}),check:async()=>({allowed:true})} as unknown as AccessService;
      const places=new RockdevPlaceService(pool,access);
      const place=(await places.createBoulder(creator,{
        mutationId:randomUUID(),name:"Collaborative Boulder",parentPlaceId:null,
        expectedParentAggregateRevision:null,featureKind:"BOULDER",
        location:{type:"Point",coordinates:[-8.5,40]},positionSource:"MANUAL",
      })).place;
      const structural=(await client.query<{actor_user_id:string;aggregate_revision:string}>(`
        SELECT actor_user_id,aggregate_revision FROM rockdev.service_projection_dirty_v6
        WHERE record_kind='PLACE' AND record_id=$1`,[place.placeId])).rows[0]!;
      expect(structural.actor_user_id).toBe(creator);
      expect(Number(structural.aggregate_revision)).toBe(place.aggregateRevision);
      const collaboration=new CollaborationService(pool);
      const name={recordKind:"PLACE" as const,recordId:place.placeId,fieldKey:"NAME"};
      const tide={...name,fieldKey:"CHARACTERISTIC_TIDE_DEPENDENT"};
      const first=await collaboration.acquire(creator,name,{});
      const independent=await collaboration.acquire(other,tide,{});
      await expect(collaboration.acquire(other,name,{})).rejects.toMatchObject({code:"field_locked"});
      const mutationId=randomUUID(),request={mutationId,leaseId:first.leaseId,
        expectedFieldRevision:first.fieldRevision,value:"Shared Boulder"};
      const saved=await collaboration.mutate(creator,name,request);
      expect(Number((await client.query<{aggregate_revision:string}>(`
        SELECT aggregate_revision FROM rockdev.service_projection_dirty_v6
        WHERE record_kind='PLACE' AND record_id=$1`,[place.placeId])).rows[0]!.aggregate_revision))
        .toBe(place.aggregateRevision);
      const retained=(await client.query<{snapshot:unknown;snapshot_sha256:string;marker_sha256:string}>(
        "SELECT snapshot,snapshot_sha256,marker_sha256 FROM rockdev.service_projection_ledger_v6 WHERE mutation_id=$1",
        [mutationId])).rows[0]!;
      const projected=ServiceProjectionSnapshotV6Schema.parse(retained.snapshot);
      expect(projected.recordKind).toBe("PLACE");
      if(projected.recordKind==="PLACE")expect(projected.record.name).toBe("Shared Boulder");
      expect(canonicalJson(projected)).toBe(canonicalJson(retained.snapshot));
      expect(createHash("sha256").update(canonicalJson(projected)).digest("hex")).toBe(retained.snapshot_sha256);
      expect(createHash("sha256").update(serviceProjectionMarkerBytes(projected)).digest("hex"))
        .toBe(retained.marker_sha256);
      await client.query("SAVEPOINT immutable_projection_test");
      await expect(client.query(`UPDATE rockdev.service_projection_ledger_v6
        SET actor_user_id=$2 WHERE mutation_id=$1`,[mutationId,other]))
        .rejects.toThrow("service projection commitment is immutable");
      await client.query("ROLLBACK TO SAVEPOINT immutable_projection_test");
      expect(saved.fieldRevision).toBe(first.fieldRevision+1);
      expect(await collaboration.mutate(creator,name,request)).toMatchObject({replayed:true,
        fieldRevision:saved.fieldRevision});
      expect(await collaboration.mutateOffline(creator,{...name,mutationId,
        expectedFieldRevision:first.fieldRevision,value:"Shared Boulder",
        observedAt:new Date().toISOString()})).toMatchObject({replayed:true,
          fieldRevision:saved.fieldRevision});
      const tideSaved=await collaboration.mutate(other,tide,{mutationId:randomUUID(),
        leaseId:independent.leaseId,expectedFieldRevision:independent.fieldRevision,
        value:{key:"TIDE_DEPENDENT",valueSchemaVersion:1,value:{}}});
      expect(tideSaved.fieldRevision).toBe(independent.fieldRevision+1);
      await collaboration.release(creator,name,first.leaseId);
      await expect(collaboration.mutateOffline(other,{...name,mutationId:randomUUID(),
        expectedFieldRevision:first.fieldRevision,value:"Old draft"})).rejects.toMatchObject({
          code:"field_stale",current:{fieldRevision:saved.fieldRevision,value:"Shared Boulder"},
        } satisfies Partial<CollaborationError>);
      await client.query(`UPDATE rockdev.collaboration_field_leases
        SET acquired_at=clock_timestamp()-interval '46 seconds',
          expires_at=clock_timestamp()-interval '1 second' WHERE record_id=$1 AND field_key=$2`,
      [place.placeId,tide.fieldKey]);
      expect((await collaboration.acquire(creator,tide,{})).leaseId).not.toBe(independent.leaseId);
      await expect(places.delete(creator,place.placeId,{mutationId:randomUUID(),
        expectedAggregateRevision:place.aggregateRevision})).rejects.toMatchObject({code:"field_locked"});
      const secondInstance=new CollaborationService(pool);
      const events=await secondInstance.events(place.placeId,0);
      expect(events.map(event=>Number(event.sequence))).toEqual(events.map((_,index)=>index+1));
      expect(events.filter(event=>event.event_kind==="COMMIT")).toHaveLength(2);
      const resumed=await secondInstance.events(place.placeId,Number(events[1]!.sequence));
      expect(resumed).toEqual(events.slice(2));
      expect((await secondInstance.snapshot(place.placeId)).activity.some(event=>
        event.event_kind==="COMMIT"&&event.field_key==="NAME")).toBe(true);
      const presenceId=randomUUID();
      await secondInstance.joinPresence(place.placeId,other,presenceId);
      expect((await collaboration.snapshot(place.placeId)).presence).toContainEqual({actor_user_id:other});
      expect(await collaboration.touchPresence(place.placeId,presenceId)).toBe(true);
      await secondInstance.leavePresence(presenceId);
      expect((await collaboration.snapshot(place.placeId)).presence).toEqual([]);
      expect((await collaboration.events(place.placeId,Number(events.at(-1)!.sequence)))
        .filter(event=>event.event_kind==="PRESENCE")).toHaveLength(2);
      expect(await collaboration.read(name)).toMatchObject({value:"Shared Boulder",projection:"PENDING"});
    });
  },30_000);
  it("captures structural edits under the human actor and enqueues current service projections",async()=>{
    await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const actor=randomUUID(),project="rockdev-field-v5",provider="collaboration-fixture",upstream=randomUUID();
      await client.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,
        'isolated-collaboration-structure',$2::uuid) WHERE NOT EXISTS
        (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actor]);
      await client.query("SET LOCAL ROLE rockdev_operator");
      const ledger=await prepareActiveMerginLedgerFixture(pool,{providerNamespace:provider,
        workspaceName:"topomare",actorUserId:actor,
        accounts:[{userId:actor,upstreamUserId:101,credentialSecretRef:`secret://fixture/${actor}`}],
        projects:[{projectId:project,upstreamProjectId:upstream,projectPath:`topomare/${project}`,
          fieldSchemaVersion:project,creatorUpstreamUserId:101,
          memberships:[{userId:actor,upstreamUserId:101,role:"writer"}]}]});
      await client.query("SELECT rockdev.apply_mergin_account_projection($1,$2,101,$3,$1,$4)",
        [actor,provider,`secret://fixture/${actor}`,ledger.accountCreateOperations.get(actor)]);
      await client.query("SELECT rockdev.register_mergin_project($1,$2,$3,$4,$1,$5,$6,false)",
        [project,provider,upstream,
          `topomare/${project}`,actor,ledger.projectCreateOperations.get(project)]);
      await client.query("SELECT rockdev.apply_mergin_project_membership($1,$2,101,'writer',$2,$3)",
        [project,actor,ledger.membershipGrantOperations.get(`${project}:${actor}`)]);
      await client.query("SELECT rockdev.activate_mergin_project($1,$2)",[project,actor]);
      await finalizeMerginLedgerFixture(pool,ledger.runId,actor);
      await client.query("SELECT rockdev.record_field_project_route($1,$2,$2,true,$3,'Isolated service projection')",
        [randomUUID(),project,actor]);
      await client.query("RESET ROLE");
      const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as unknown as AccessService;
      const place=(await new RockdevPlaceService(pool,access).createBoulder(actor,{
        mutationId:randomUUID(),name:"Structural Boulder",parentPlaceId:null,
        expectedParentAggregateRevision:null,featureKind:"BOULDER",
        location:{type:"Point",coordinates:[-8.5,40]},positionSource:"MANUAL",
      })).place;
      const service=new CollaborationService(pool);
      for(let index=0;index<20&&await service.enqueueNextStructuralProjection();index++);
      const dirty=(await client.query<{processed_at:Date|null}>(`SELECT processed_at
        FROM rockdev.service_projection_dirty_v6 WHERE record_id=$1`,[place.placeId])).rows[0]!;
      expect(dirty.processed_at).not.toBeNull();
      const projection=(await client.query<{origin:string;actor_user_id:string;snapshot:unknown;
        snapshot_sha256:string}>(`
        SELECT origin,actor_user_id,snapshot,snapshot_sha256 FROM rockdev.service_projection_ledger_v6
        WHERE record_kind='PLACE' AND record_id=$1 ORDER BY enqueue_order DESC LIMIT 1`,[place.placeId])).rows[0]!;
      expect(projection.origin).toBe("STRUCTURAL");
      expect(projection.actor_user_id).toBe(actor);
      expect(ServiceProjectionSnapshotV6Schema.parse(projection.snapshot).record.aggregate_revision)
        .toBe(place.aggregateRevision);
      expect(createHash("sha256").update(canonicalJson(ServiceProjectionSnapshotV6Schema.parse(
        projection.snapshot))).digest("hex")).toBe(projection.snapshot_sha256);
      const name={recordKind:"PLACE" as const,recordId:place.placeId,fieldKey:"NAME"};
      const before=await service.read(name);
      await client.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actor]);
      await client.query(`UPDATE rockdev.boulders SET name='Derived name',
        aggregate_revision=aggregate_revision+1 WHERE id=$1`,[place.placeId]);
      const after=await service.read(name);
      expect(after.fieldRevision).toBe(before.fieldRevision+1);
      expect(after.value).toBe("Derived name");
      expect((await service.events(place.placeId,0)).some(event=>
        event.event_kind==="STRUCTURAL"&&event.field_key==="NAME"&&
        Number(event.revision)===after.fieldRevision)).toBe(true);
      const nativePlaceId=randomUUID();
      await client.query("SET LOCAL ROLE rockdev_mergin_worker");
      await client.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,source_project_id,
        source_feature_id,current_source_version,created_by,place_epoch,parent_place_id,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind)
        VALUES($1,NULL,'Native collaboration Boulder','MERGIN',$2,$3,0,$4,2,NULL,
          ST_SetSRID(ST_Point(-8.52,40),4326),'MERGIN','MERGIN','POTENTIAL_UNVISITED','BOULDER')`,
      [nativePlaceId,project,randomUUID(),actor]);
      await client.query("RESET ROLE");
      const placeService=new RockdevPlaceService(pool,access);
      const detail=await placeService.detail(actor,nativePlaceId);
      expect(detail.capabilities.lifecycle.transport).toBe("DIRECT");
      const transitioned=await placeService.transition(actor,nativePlaceId,{
        mutationId:randomUUID(),expectedAggregateRevision:detail.place.aggregateRevision,
        lifecycle:"BUSTED"});
      expect("place" in transitioned&&transitioned.place.lifecycle).toBe("BUSTED");
      const nativeDirty=(await client.query<{actor_user_id:string;aggregate_revision:string}>(`
        SELECT actor_user_id,aggregate_revision FROM rockdev.service_projection_dirty_v6
        WHERE record_kind='PLACE' AND record_id=$1`,[nativePlaceId])).rows[0]!;
      expect(nativeDirty.actor_user_id).toBe(actor);
      expect(Number(nativeDirty.aggregate_revision)).toBe("place" in transitioned?
        transitioned.place.aggregateRevision:0);
    });
  },30_000);
  it.each([false,true])("projects the parent Boulder revision in the same transaction as a problem field (owner=%s)",async(owned)=>{
    await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const actor=randomUUID();
      await client.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,
        'isolated-problem-collaboration',$2::uuid) WHERE NOT EXISTS
        (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actor]);
      const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as unknown as AccessService;
      const boulder=(await new RockdevPlaceService(pool,access).createBoulder(actor,{
        mutationId:randomUUID(),name:"Problem parent",parentPlaceId:null,
        expectedParentAggregateRevision:null,featureKind:"BOULDER",
        location:{type:"Point",coordinates:[-8.5,40]},positionSource:"MANUAL",
      })).place;
      const gateway:RockdevMediaGateway={
        authorizeUpload:async()=>({uploadUrl:"https://media.example/upload",uploadMethod:"PUT",requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),
          byteSize:2048,mimeType:"image/jpeg",width:100,height:100,
          canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),
          verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:"https://media.example/photo",
          expiresAt:new Date(Date.now()+60_000).toISOString()}),
      };
      const photos=new RockdevPhotoService(pool,access,gateway);
      await client.query("SET LOCAL ROLE rockdev_api");
      const upload=await photos.createUploadIntent(actor,boulder.placeId,{mutationId:randomUUID(),
        fileName:"fixture.jpg",byteSize:2048,mimeType:"image/jpeg",sha256:'a'.repeat(64),
        width:100,height:100,capturedAt:new Date().toISOString()});
      const saved=await photos.completeUpload(actor,upload.uploadId,{});
      const drawing=await photos.startTopo(actor,saved.photoId,{expectedBackgroundPixelSha256:'b'.repeat(64)});
      const problem=await photos.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),
        problemName:"Fixture problem",description:"Original",observedAt:new Date().toISOString(),characteristics:[]});
      const launchId=randomUUID();
      await client.query(`INSERT INTO rockdev.topo_editor_launches(id,actor_user_id,actor_display_name,
        drawing_document_id,topo_line_id,mutation_id,allowed_operation,preset,expires_at)
        VALUES($1,$2,'Fixture editor',$3,$4,$5,'ROUTE_GESTURE_V1','{}',clock_timestamp()+interval '90 seconds')`,
        [launchId,actor,drawing.drawingDocumentId,problem.lineId,randomUUID()]);
      const topoLease=(await client.query<{id:string}>(`INSERT INTO rockdev.topo_editor_leases
        (launch_id,drawing_document_id,topo_line_id,actor_user_id,actor_display_name)
        VALUES($1,$2,$3,$4,'Fixture editor') RETURNING id`,
        [launchId,drawing.drawingDocumentId,problem.lineId,actor])).rows[0]!.id;
      await client.query(`UPDATE rockdev.topo_editor_leases SET released_at=clock_timestamp(),release_reason='DONE' WHERE id=$1`,
        [topoLease]);
      expect((await client.query(`SELECT event_kind FROM rockdev.collaboration_events
        WHERE place_id=$1 AND record_id=$2 AND event_kind='TOPO_STATUS' ORDER BY sequence`,
        [boulder.placeId,problem.lineId])).rows).toEqual([{event_kind:'TOPO_STATUS'},{event_kind:'TOPO_STATUS'}]);
      const owner=owned?ownerFixture(problem.lineId,'Fixture problem',{kind:'PROBLEM',parentId:boulder.placeId,description:'Original'}):undefined;
      if(owner)await owner.replicate(client);
      const service=new CollaborationService(pool,owner?.client);
      const target={recordKind:"PROBLEM" as const,recordId:problem.lineId,fieldKey:"DESCRIPTION"};
      const lease=await service.acquire(actor,target,{},'browser');
      const workflows=new RockdevTopoWorkflowService(pool,photos);
      await expect(workflows.archiveProblem(actor,problem.lineId,{mutationId:randomUUID(),
        reason:"Wait for editor"})).rejects.toMatchObject({code:"field_locked"});
      await expect(workflows.archiveTopo(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),
        reason:"Wait for editor"})).rejects.toMatchObject({code:"field_locked"});
      const mutationId=randomUUID();
      await service.mutate(actor,target,{mutationId,leaseId:lease.leaseId,
        expectedFieldRevision:lease.fieldRevision,value:"Updated description"},'browser');
      const parentRevision=(await client.query<{aggregate_revision:string}>(
        "SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1",[boulder.placeId])).rows[0]!.aggregate_revision;
      const retained=(await client.query<{record_kind:string;aggregate_revision:string;origin:string}>(`
        SELECT record_kind,aggregate_revision,origin FROM rockdev.service_projection_ledger_v6
        WHERE record_id=$1 AND aggregate_revision=$2`,[boulder.placeId,parentRevision])).rows;
      // The owner projects its own parent revisions. Only native edits advance the local Boulder.
      expect(retained).toEqual(owner?[]:[{record_kind:"PLACE",aggregate_revision:parentRevision,origin:"STRUCTURAL"}]);
      expect((await client.query(`SELECT 1 FROM rockdev.service_projection_ledger_v6
        WHERE mutation_id=$1 AND record_kind='PROBLEM'`,[mutationId])).rowCount).toBe(1);
      await service.release(actor,target,lease.leaseId);
      if(owner){
        owner.sourceEdit({grade:{system:'Hueco',value:'V2'}});
        await owner.replicate(client);
        const grade={...target,fieldKey:'GRADE_VALUE'},focus=await service.acquire(actor,grade,{},'browser');
        expect(await service.read(grade,'browser')).toMatchObject({value:'V2'});
        await service.mutate(actor,grade,{mutationId:randomUUID(),leaseId:focus.leaseId,expectedFieldRevision:focus.fieldRevision,value:'V3'},'browser');
        expect(owner.record.grade).toEqual({system:'Hueco',value:'V3'});
        await owner.replicate(client);
        expect((await client.query('SELECT grade_system,grade_value FROM rockdev.topo_lines WHERE id=$1',[problem.lineId])).rows[0])
          .toEqual({grade_system:'Hueco',grade_value:'V3'});
      }
    });
  },30_000);
});
