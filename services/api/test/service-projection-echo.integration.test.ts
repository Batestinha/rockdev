import {createHash,randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {canonicalJson} from "@topomare/rockdev-contracts";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {prepareActiveMerginLedgerFixture,finalizeMerginLedgerFixture}
  from "./mergin-provisioning-ledger-fixture.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {CollaborationService} from "../src/rockdev/collaboration-service.js";
import {MerginServiceProjectionPublisher} from "../src/rockdev/mergin-service-projection-publisher.js";
import {ServiceProjectionSnapshotV6Schema,serviceProjectionMarkerBytes,serviceProjectionMarkerPath}
  from "../src/rockdev/service-projection-v6.js";
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("v6 service projection native echo against PostGIS",()=>{
  it("retains the native receipt and advances the cursor without a second field edit",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),project="rockdev-field-v5",upstream=randomUUID();
      await owner.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,
        'isolated-service-echo',$2::uuid) WHERE NOT EXISTS
        (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actor]);
      await owner.query("SET LOCAL ROLE rockdev_operator");
      const provisioning=await prepareActiveMerginLedgerFixture(pool,{providerNamespace:"mergin-primary",
        workspaceName:"topomare",actorUserId:actor,
        accounts:[{userId:actor,upstreamUserId:101,credentialSecretRef:`secret://fixture/${actor}`}],
        projects:[{projectId:project,upstreamProjectId:upstream,projectPath:`topomare/${project}`,
          fieldSchemaVersion:project,creatorUpstreamUserId:101,
          memberships:[{userId:actor,upstreamUserId:101,role:"writer"}]}]});
      await owner.query("SELECT rockdev.apply_mergin_account_projection($1,'mergin-primary',101,$2,$1,$3)",
        [actor,`secret://fixture/${actor}`,provisioning.accountCreateOperations.get(actor)]);
      await owner.query("SELECT rockdev.register_mergin_project($1,'mergin-primary',$2,$3,$1,$4,$5,false)",
        [project,upstream,`topomare/${project}`,actor,provisioning.projectCreateOperations.get(project)]);
      await owner.query("SELECT rockdev.apply_mergin_project_membership($1,$2,101,'writer',$2,$3)",
        [project,actor,provisioning.membershipGrantOperations.get(`${project}:${actor}`)]);
      await owner.query("SELECT rockdev.activate_mergin_project($1,$2)",[project,actor]);
      await finalizeMerginLedgerFixture(pool,provisioning.runId,actor);
      await owner.query("SELECT rockdev.record_field_project_route($1,$2,$2,true,$3,'Isolated service echo')",
        [randomUUID(),project,actor]);
      await owner.query("RESET ROLE");
      const nativeAuthor=(await owner.query<{mergin_username:string}>(`
        SELECT mergin_username FROM rockdev.mergin_account_projections WHERE user_id=$1`,
      [actor])).rows[0]!.mergin_username;
      for(const version of [0,1,2]){
        const source=version?{fieldSchemaVersion:project,sourceGeoPackagePath:"rockdev.gpkg",
          sourceGeoPackageSize:2048,sourceGeoPackageSha1:'1'.repeat(40),
          sourceGeoPackageSha256:'2'.repeat(64),sourceChangeKind:version===1?"ADDED":"UNCHANGED",
          nativeChangesetSha256:null}:{};
        const payload={schemaVersion:1,provenanceKind:version?"MERGIN_NATIVE_GPKG_V1":"MERGIN_NATIVE_EMPTY_V0",
          providerNamespace:"mergin-primary",upstreamProjectId:upstream,projectPath:`topomare/${project}`,
          projectVersion:version,versionManifestSha256:String(version+1).repeat(64),
          merginAuthor:nativeAuthor,...source,changes:[]};
        const digest=createHash("sha256").update(canonicalJson(payload)).digest("hex");
        await owner.query(`INSERT INTO rockdev.intake_batches(project_id,project_version,
          field_schema_version,changeset_sha256,version_manifest_sha256,source_geopackage_path,
          source_geopackage_size,source_geopackage_sha1,source_geopackage_sha256,source_change_kind,
          native_changeset_sha256,mergin_author,actor_user_id,payload,outcome,provenance_kind,
          change_count,applied_count,quarantined_count,finalized_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,'APPLIED',$15,0,0,0,
            clock_timestamp())`,[project,version,project,digest,payload.versionManifestSha256,
          version?"rockdev.gpkg":null,version?2048:null,version?'1'.repeat(40):null,
          version?'2'.repeat(64):null,version===1?"ADDED":version===2?"UNCHANGED":null,
          null,nativeAuthor,actor,JSON.stringify(payload),payload.provenanceKind]);
      }
      expect((await owner.query<{last_reconciled_version:string}>(`SELECT last_reconciled_version
        FROM rockdev.mergin_projects WHERE id=$1`,[project])).rows[0]!.last_reconciled_version).toBe('2');
      const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as never;
      const place=(await new RockdevPlaceService(pool,access).createBoulder(actor,{
        mutationId:randomUUID(),name:"Before native echo",parentPlaceId:null,
        expectedParentAggregateRevision:null,featureKind:"BOULDER",
        location:{type:"Point",coordinates:[-8.5,40]},positionSource:"MANUAL",
      })).place;
      const collaboration=new CollaborationService(pool);
      const target={recordKind:"PLACE" as const,recordId:place.placeId,fieldKey:"NAME"};
      const lease=await collaboration.acquire(actor,target,{}),mutationId=randomUUID();
      await collaboration.mutate(actor,target,{mutationId,leaseId:lease.leaseId,
        expectedFieldRevision:lease.fieldRevision,value:"After native echo"});
      const ledger=(await owner.query<{snapshot:unknown;snapshot_sha256:string;marker_sha256:string}>(`
        SELECT snapshot,snapshot_sha256,marker_sha256 FROM rockdev.service_projection_ledger_v6
        WHERE mutation_id=$1`,[mutationId])).rows[0]!;
      const snapshot=ServiceProjectionSnapshotV6Schema.parse(ledger.snapshot);
      const bytes=serviceProjectionMarkerBytes(snapshot);
      const marker={kind:"SERVICE_PROJECTION_V6",ledgerId:mutationId,
        path:serviceProjectionMarkerPath(mutationId),size:bytes.length,
        sha1:createHash("sha1").update(bytes).digest("hex"),sha256:ledger.marker_sha256};
      const author=`tm-${actor.replaceAll("-","")}`;
      const receipt={schemaVersion:6,contract:"topomare.rockdev.service-projection-receipt.v6",
        mutationId,projectId:project,projectVersion:3,nativeServiceAuthor:author,
        humanActorUserId:actor,snapshotSha256:ledger.snapshot_sha256,
        markerSha256:ledger.marker_sha256};
      await owner.query(`UPDATE rockdev.service_projection_ledger_v6 SET state='VERIFIED',
        native_service_author=$2,native_version=3,native_receipt=$3::jsonb,
        verified_at=clock_timestamp() WHERE mutation_id=$1`,[mutationId,author,JSON.stringify(receipt)]);
      const before=(await owner.query<{aggregate_revision:string}>(
        "SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1",[place.placeId])).rows[0]!;
      let corruptNativeMarker=true;
      const verify=vi.fn(async()=>({projectVersion:3,prunedMarkers:[],
        markers:[corruptNativeMarker?{...marker,sha256:'0'.repeat(64)}:marker],merginAuthor:author,
        versionManifestSha256:'d'.repeat(64),sourceGeoPackageSize:2048,
        sourceGeoPackageSha1:'e'.repeat(40),sourceGeoPackageSha256:'f'.repeat(64)}));
      const publisher=new MerginServiceProjectionPublisher(pool as never,
        {lease:async()=>({login:author,password:'fixture-secret',expiresAt:new Date(Date.now()+60_000).toISOString()})} as never,
        {verifyNativeServiceProjectionBatch:verify} as never,"fixture-publisher");
      await owner.query("SET LOCAL ROLE rockdev_mergin_worker");
      await expect(publisher.runOnce()).rejects.toThrow("native evidence differs from ledger");
      expect((await owner.query(`SELECT count(*)::int AS count FROM rockdev.intake_batches
        WHERE project_id=$1 AND project_version=3`,[project])).rows[0]!.count).toBe(0);
      corruptNativeMarker=false;
      expect(await publisher.runOnce()).toMatchObject({status:"ECHO_VERIFIED",mutationId,
        projectVersion:3});
      await owner.query("RESET ROLE");
      expect(verify).toHaveBeenCalledTimes(2);
      expect((await owner.query<{last_reconciled_version:string}>(`SELECT last_reconciled_version
        FROM rockdev.mergin_projects WHERE id=$1`,[project])).rows[0]!.last_reconciled_version).toBe('3');
      expect((await owner.query(`SELECT provenance_kind,change_count,applied_count,
        actor_user_id FROM rockdev.intake_batches WHERE project_id=$1 AND project_version=3`,
      [project])).rows).toEqual([{provenance_kind:"ROCKDEV_SERVICE_PROJECTION_NATIVE_V6",
        change_count:0,applied_count:0,actor_user_id:actor}]);
      expect((await owner.query<{aggregate_revision:string}>(
        "SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1",[place.placeId]))
        .rows[0]!.aggregate_revision).toBe(before.aggregate_revision);
      expect((await collaboration.read(target)).value).toBe("After native echo");
      expect((await owner.query(`SELECT count(*)::int AS count FROM rockdev.collaboration_events
        WHERE record_id=$1 AND event_kind='COMMIT'`,[place.placeId])).rows[0]!.count).toBe(1);
      // A later owner event arrives through the disposable replica. The native
      // publisher uses it even without a human HTTP client or a legacy row.
      const region=randomUUID(),change={sequence:'100',actor:'service:rockingest',decisionId:'isolated-source-approval',
        mutationId:randomUUID(),occurredAt:new Date().toISOString()};
      const record=ClimbingRecordSchema.parse({id:region,revision:1,kind:'REGION',name:'Owner-only region',description:'',parentId:null,
        visibility:'MEMBERS',stage:'DEVELOPMENT_ADVANCED',generated:false,spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
        sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
      await owner.query('UPDATE rockdev.service_projection_dirty_v6 SET processed_at=clock_timestamp() WHERE actor_user_id=$1',[actor]);
      await owner.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
      await owner.query(`INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record,owner_provenance) VALUES($1,1,true,$2,$3,$4)`,
        [region,[region],JSON.stringify(record),JSON.stringify(change)]);
      expect((await owner.query('SELECT actor_user_id FROM rockdev.service_projection_dirty_v6 WHERE record_id=$1',[region])).rows[0].actor_user_id).toBeNull();
      await owner.query('SET LOCAL ROLE rockdev_mergin_worker');
      expect(await new CollaborationService(pool).enqueueNextStructuralProjection()).toBe(true);
      const sourceRow=(await owner.query('SELECT mutation_id,snapshot,snapshot_sha256,marker_sha256 FROM rockdev.service_projection_ledger_v6 WHERE record_id=$1',[region])).rows[0]!;
      const sourceSnapshot=ServiceProjectionSnapshotV6Schema.parse(sourceRow.snapshot);
      expect(sourceSnapshot).toMatchObject({actorUserId:null,ownerChange:change,record:{name:'Owner-only region',source_feature_id:region}});
      const sourceBytes=serviceProjectionMarkerBytes(sourceSnapshot),sourceMarker={kind:'SERVICE_PROJECTION_V6',ledgerId:sourceRow.mutation_id,
        path:serviceProjectionMarkerPath(sourceRow.mutation_id),size:sourceBytes.length,sha1:createHash('sha1').update(sourceBytes).digest('hex'),sha256:sourceRow.marker_sha256};
      const sourcePublisher=new MerginServiceProjectionPublisher(pool as never,
        {lease:async()=>({login:author,password:'fixture-secret',expiresAt:new Date(Date.now()+60_000).toISOString()})} as never,
        {publishServiceProjectionBatch:async()=>({status:"PUBLISHED",projectVersion:4,author,pruned:[],absent:[]}),
          verifyNativeServiceProjectionBatch:async()=>({projectVersion:4,prunedMarkers:[],
          markers:[sourceMarker],merginAuthor:author,versionManifestSha256:'1'.repeat(64),sourceGeoPackageSize:2048,
          sourceGeoPackageSha1:'2'.repeat(40),sourceGeoPackageSha256:'3'.repeat(64)})} as never,'owner-fixture-publisher');
      expect(await sourcePublisher.runOnce()).toMatchObject({status:'VERIFIED',mutationId:sourceRow.mutation_id});
      expect(await sourcePublisher.runOnce()).toMatchObject({status:'ECHO_VERIFIED',mutationId:sourceRow.mutation_id});
      expect((await owner.query('SELECT actor_user_id FROM rockdev.intake_batches WHERE project_id=$1 AND project_version=4',[project])).rows[0].actor_user_id).toBeNull();
      await owner.query('RESET ROLE');
    });
  },30_000);
  it("publishes only the latest pending snapshot of a record and marks the earlier ones superseded",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),project="rockdev-field-v5",upstream=randomUUID();
      await owner.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,
        'isolated-service-supersession',$2::uuid) WHERE NOT EXISTS
        (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actor]);
      await owner.query("SET LOCAL ROLE rockdev_operator");
      const provisioning=await prepareActiveMerginLedgerFixture(pool,{providerNamespace:"mergin-primary",
        workspaceName:"topomare",actorUserId:actor,
        accounts:[{userId:actor,upstreamUserId:101,credentialSecretRef:`secret://fixture/${actor}`}],
        projects:[{projectId:project,upstreamProjectId:upstream,projectPath:`topomare/${project}`,
          fieldSchemaVersion:project,creatorUpstreamUserId:101,
          memberships:[{userId:actor,upstreamUserId:101,role:"writer"}]}]});
      await owner.query("SELECT rockdev.apply_mergin_account_projection($1,'mergin-primary',101,$2,$1,$3)",
        [actor,`secret://fixture/${actor}`,provisioning.accountCreateOperations.get(actor)]);
      await owner.query("SELECT rockdev.register_mergin_project($1,'mergin-primary',$2,$3,$1,$4,$5,false)",
        [project,upstream,`topomare/${project}`,actor,provisioning.projectCreateOperations.get(project)]);
      await owner.query("SELECT rockdev.apply_mergin_project_membership($1,$2,101,'writer',$2,$3)",
        [project,actor,provisioning.membershipGrantOperations.get(`${project}:${actor}`)]);
      await owner.query("SELECT rockdev.activate_mergin_project($1,$2)",[project,actor]);
      await finalizeMerginLedgerFixture(pool,provisioning.runId,actor);
      await owner.query("SELECT rockdev.record_field_project_route($1,$2,$2,true,$3,'Isolated supersession')",
        [randomUUID(),project,actor]);
      await owner.query("RESET ROLE");
      const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as never;
      const place=(await new RockdevPlaceService(pool,access).createBoulder(actor,{
        mutationId:randomUUID(),name:"First name",parentPlaceId:null,
        expectedParentAggregateRevision:null,featureKind:"BOULDER",
        location:{type:"Point",coordinates:[-8.5,40]},positionSource:"MANUAL",
      })).place;
      const collaboration=new CollaborationService(pool);
      const target={recordKind:"PLACE" as const,recordId:place.placeId,fieldKey:"NAME"};
      const mutations:string[]=[],lease=await collaboration.acquire(actor,target,{});
      for(const value of ["Second name","Third name"]){
        const mutationId=randomUUID();
        await collaboration.mutate(actor,target,{mutationId,leaseId:lease.leaseId,
          expectedFieldRevision:(await collaboration.read(target)).fieldRevision,value});
        mutations.push(mutationId);
      }
      const states=async()=>(await owner.query<{mutation_id:string;state:string;failure_code:string|null}>(
        `SELECT mutation_id,state,failure_code FROM rockdev.service_projection_ledger_v6
         WHERE record_id=$1 ORDER BY enqueue_order`,[place.placeId])).rows;
      expect((await states()).map(row=>row.state)).toEqual(["PENDING","PENDING"]);
      // The creation's structural marker would otherwise enqueue a third, newer snapshot.
      await owner.query('UPDATE rockdev.service_projection_dirty_v6 SET processed_at=clock_timestamp() WHERE processed_at IS NULL');
      const author=`tm-${actor.replaceAll("-","")}`;
      const publish=vi.fn(async()=>({status:"PUBLISHED",projectVersion:3,author,pruned:[],absent:[]}));
      const publisher=new MerginServiceProjectionPublisher(pool as never,
        {lease:async()=>({login:author,password:'fixture-secret',expiresAt:new Date(Date.now()+60_000).toISOString()})} as never,
        {publishServiceProjectionBatch:publish} as never,"fixture-publisher");
      await owner.query("SET LOCAL ROLE rockdev_mergin_worker");
      expect(await publisher.runOnce()).toMatchObject({status:"VERIFIED",mutationId:mutations[1],projectVersion:3});
      await owner.query("RESET ROLE");
      expect(publish).toHaveBeenCalledTimes(1);
      expect(await states()).toEqual([
        {mutation_id:mutations[0],state:"SUPERSEDED",failure_code:"superseded_by_later_snapshot"},
        {mutation_id:mutations[1],state:"VERIFIED",failure_code:null},
      ]);
      // A superseded row no longer blocks the record's chain, and nothing is left to claim.
      await owner.query("SET LOCAL ROLE rockdev_mergin_worker");
      expect(await publisher.runOnce()).toMatchObject({status:"IDLE"});
      await owner.query("RESET ROLE");
      // An owner problem without a boulder cannot enter the field package: its
      // marker is consumed without a snapshot instead of failing every cycle.
      const orphan=randomUUID(),change={sequence:'101',actor:'service:rockingest',decisionId:'isolated-orphan',
        mutationId:randomUUID(),occurredAt:new Date().toISOString()};
      const record=ClimbingRecordSchema.parse({id:orphan,revision:1,kind:'PROBLEM',name:'Problem without a boulder',description:'',parentId:null,
        visibility:'MEMBERS',stage:'DEVELOPMENT_ADVANCED',generated:false,spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
        sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
      await owner.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
      await owner.query(`INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record,owner_provenance) VALUES($1,1,true,$2,$3,$4)`,
        [orphan,[orphan],JSON.stringify(record),JSON.stringify(change)]);
      // The marker predates the loss of the parent, as after an owner repair.
      await owner.query(`INSERT INTO rockdev.service_projection_dirty_v6(record_kind,record_id,place_id,actor_user_id,aggregate_revision)
        VALUES('PROBLEM',$1,$1,$2,1) ON CONFLICT(record_kind,record_id) DO UPDATE SET processed_at=NULL`,[orphan,actor]);
      await owner.query('SET LOCAL ROLE rockdev_mergin_worker');
      expect(await collaboration.enqueueNextStructuralProjection()).toBe(true);
      await owner.query('RESET ROLE');
      expect((await owner.query('SELECT processed_at FROM rockdev.service_projection_dirty_v6 WHERE record_id=$1',[orphan])).rows[0].processed_at).not.toBeNull();
      expect((await owner.query('SELECT count(*)::int n FROM rockdev.service_projection_ledger_v6 WHERE record_id=$1',[orphan])).rows[0].n).toBe(0);
      // An owner problem on a boulder without a drawn topo line takes an R### field code from the topo-line
      // allocator, never its UUID (the field-v5 GeoPackage rejects anything else), and keeps it.
      const undrawn=randomUUID();
      const undrawnRecord=ClimbingRecordSchema.parse({...record,id:undrawn,name:'Undrawn owner problem',parentId:place.placeId});
      await owner.query(`INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record,owner_provenance) VALUES($1,1,true,$2,$3,$4)`,
        [undrawn,[undrawn],JSON.stringify(undrawnRecord),JSON.stringify({...change,mutationId:randomUUID()})]);
      const projectUndrawn=async()=>{
        await owner.query(`INSERT INTO rockdev.service_projection_dirty_v6(record_kind,record_id,place_id,actor_user_id,aggregate_revision)
          VALUES('PROBLEM',$1,$2,$3,1) ON CONFLICT(record_kind,record_id) DO UPDATE SET processed_at=NULL`,[undrawn,place.placeId,actor]);
        await owner.query('SET LOCAL ROLE rockdev_mergin_worker');
        while(await collaboration.enqueueNextStructuralProjection()){/* drain */}
        await owner.query('RESET ROLE');
        return (await owner.query<{code:string}>(`SELECT snapshot#>>'{record,stable_code}' code FROM rockdev.service_projection_ledger_v6
          WHERE record_id=$1 ORDER BY enqueue_order`,[undrawn])).rows.map(row=>row.code);
      };
      const [code]=await projectUndrawn();
      expect(code).toMatch(/^R[0-9]{3,}$/u);
      expect((await owner.query('SELECT stable_code FROM rockdev.field_problem_codes WHERE problem_id=$1',[undrawn])).rows).toEqual([{stable_code:code}]);
      await owner.query(`UPDATE rockdev.climbing_cache SET revision=2,record=jsonb_set(record,'{revision}','2') WHERE id=$1`,[undrawn]);
      expect(await projectUndrawn()).toEqual([code,code]);
      // A landmark the owner keeps (kind PLACE) is listed, not published: its marker is consumed without a snapshot.
      const landmark=randomUUID();
      const landmarkRecord=ClimbingRecordSchema.parse({...record,id:landmark,kind:'PLACE',name:'Hotel da Penha',parentId:null});
      await owner.query(`INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record,owner_provenance) VALUES($1,1,true,$2,$3,$4)`,
        [landmark,[landmark],JSON.stringify(landmarkRecord),JSON.stringify({...change,mutationId:randomUUID()})]);
      await owner.query(`INSERT INTO rockdev.service_projection_dirty_v6(record_kind,record_id,place_id,actor_user_id,aggregate_revision)
        VALUES('PLACE',$1,$1,$2,1) ON CONFLICT(record_kind,record_id) DO UPDATE SET processed_at=NULL`,[landmark,actor]);
      await owner.query('SET LOCAL ROLE rockdev_mergin_worker');
      expect(await collaboration.enqueueNextStructuralProjection()).toBe(true);
      await owner.query('RESET ROLE');
      expect((await owner.query('SELECT processed_at FROM rockdev.service_projection_dirty_v6 WHERE record_id=$1',[landmark])).rows[0].processed_at).not.toBeNull();
      expect((await owner.query('SELECT count(*)::int n FROM rockdev.service_projection_ledger_v6 WHERE record_id=$1',[landmark])).rows[0].n).toBe(0);
    });
  });

});
