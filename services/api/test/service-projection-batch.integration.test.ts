import {createHash,randomUUID} from "node:crypto";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import type {PoolClient} from "pg";
import {describe,expect,it} from "vitest";
import {canonicalJson} from "@topomare/rockdev-contracts";
import type {DatabasePool} from "../src/database.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {prepareActiveMerginLedgerFixture,finalizeMerginLedgerFixture} from "./mergin-provisioning-ledger-fixture.js";
import {MerginCeOfflinePublisherTransport} from "../src/rockdev/mergin-offline-publisher.js";
import {MerginServiceProjectionPublisher} from "../src/rockdev/mergin-service-projection-publisher.js";
import {ServiceProjectionSnapshotV6Schema,serviceProjectionMarkerBytes} from "../src/rockdev/service-projection-v6.js";
import {fakeMerginProject,fieldV5GeoPackage} from "./mergin-service-projection-fake.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const project="rockdev-field-v5",observedAt="2026-11-09T12:00:00.000Z";
const sha256=(value:string|Uint8Array)=>createHash("sha256").update(value).digest("hex");

/** A registered field-v5 project whose intake cursor is at v2, a Mergin fake at v2 and a publisher. */
async function fieldProject(owner:PoolClient,pool:DatabasePool){
  const actor=randomUUID(),upstream=randomUUID();
  await owner.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-service-batch',$2::uuid)
    WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actor]);
  await owner.query("SET LOCAL ROLE rockdev_operator");
  const provisioning=await prepareActiveMerginLedgerFixture(pool,{providerNamespace:"mergin-primary",
    workspaceName:"topomare",actorUserId:actor,
    accounts:[{userId:actor,upstreamUserId:101,credentialSecretRef:`secret://fixture/${actor}`}],
    projects:[{projectId:project,upstreamProjectId:upstream,projectPath:`topomare/${project}`,
      fieldSchemaVersion:project,creatorUpstreamUserId:101,memberships:[{userId:actor,upstreamUserId:101,role:"writer"}]}]});
  await owner.query("SELECT rockdev.apply_mergin_account_projection($1,'mergin-primary',101,$2,$1,$3)",
    [actor,`secret://fixture/${actor}`,provisioning.accountCreateOperations.get(actor)]);
  await owner.query("SELECT rockdev.register_mergin_project($1,'mergin-primary',$2,$3,$1,$4,$5,false)",
    [project,upstream,`topomare/${project}`,actor,provisioning.projectCreateOperations.get(project)]);
  await owner.query("SELECT rockdev.apply_mergin_project_membership($1,$2,101,'writer',$2,$3)",
    [project,actor,provisioning.membershipGrantOperations.get(`${project}:${actor}`)]);
  await owner.query("SELECT rockdev.activate_mergin_project($1,$2)",[project,actor]);
  await finalizeMerginLedgerFixture(pool,provisioning.runId,actor);
  await owner.query("SELECT rockdev.record_field_project_route($1,$2,$2,true,$3,'Isolated service batch')",
    [randomUUID(),project,actor]);
  await owner.query("RESET ROLE");
  const human=(await owner.query<{mergin_username:string}>(
    "SELECT mergin_username FROM rockdev.mergin_account_projections WHERE user_id=$1",[actor])).rows[0]!.mergin_username;
  for(const version of [0,1,2]){
    const source=version?{fieldSchemaVersion:project,sourceGeoPackagePath:"rockdev.gpkg",sourceGeoPackageSize:2048,
      sourceGeoPackageSha1:'1'.repeat(40),sourceGeoPackageSha256:'2'.repeat(64),
      sourceChangeKind:version===1?"ADDED":"UNCHANGED",nativeChangesetSha256:null}:{};
    const payload={schemaVersion:1,provenanceKind:version?"MERGIN_NATIVE_GPKG_V1":"MERGIN_NATIVE_EMPTY_V0",
      providerNamespace:"mergin-primary",upstreamProjectId:upstream,projectPath:`topomare/${project}`,
      projectVersion:version,versionManifestSha256:String(version+1).repeat(64),merginAuthor:human,...source,changes:[]};
    await owner.query(`INSERT INTO rockdev.intake_batches(project_id,project_version,field_schema_version,changeset_sha256,
      version_manifest_sha256,source_geopackage_path,source_geopackage_size,source_geopackage_sha1,source_geopackage_sha256,
      source_change_kind,native_changeset_sha256,mergin_author,actor_user_id,payload,outcome,provenance_kind,
      change_count,applied_count,quarantined_count,finalized_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,'APPLIED',$15,0,0,0,clock_timestamp())`,
    [project,version,project,sha256(canonicalJson(payload)),payload.versionManifestSha256,version?"rockdev.gpkg":null,
      version?2048:null,version?'1'.repeat(40):null,version?'2'.repeat(64):null,
      version===1?"ADDED":version===2?"UNCHANGED":null,null,human,actor,JSON.stringify(payload),payload.provenanceKind]);
  }
  // Run the provisioning fixture's deferred checks as the owner, not in the worker's first commit.
  await owner.query("SET CONSTRAINTS ALL IMMEDIATE");await owner.query("SET CONSTRAINTS ALL DEFERRED");
  const author="rockdev-projection-writer";
  const mergin=fakeMerginProject({projectId:upstream,namespace:"topomare",name:project,author,gpkg:fieldV5GeoPackage()});
  const transport=new MerginCeOfflinePublisherTransport("https://mergin.example.test",1000,mergin.fetcher);
  const leases={lease:async()=>({login:author,password:"fixture-secret",expiresAt:new Date(Date.now()+60_000).toISOString()})};
  const publisherOn=(database:DatabasePool)=>new MerginServiceProjectionPublisher(database as never,leases as never,
    transport,"batch-fixture-publisher");
  const publisher=publisherOn(pool);
  const run=async(using=publisher)=>{await owner.query("SET LOCAL ROLE rockdev_mergin_worker");
    try{return await using.runOnce();}finally{await owner.query("RESET ROLE");}};
  // A value read from the field GeoPackage of a native version.
  const fieldRow=(version:number,sql:string,...values:string[])=>{
    const directory=mkdtempSync(join(tmpdir(),"rockdev-field-read-"));
    try{
      writeFileSync(join(directory,"rockdev.gpkg"),mergin.file("rockdev.gpkg",version)!);
      const database=new DatabaseSync(join(directory,"rockdev.gpkg"));
      try{return database.prepare(sql).get(...values);}finally{database.close();}
    }finally{rmSync(directory,{recursive:true,force:true});}
  };
  const snapshot=(kind:"REGION"|"BOULDER"|"PROBLEM",recordId:string,name:string,revision=1,parent:string|null=null)=>{
    const mutationId=randomUUID(),base={schemaVersion:6,contract:"topomare.rockdev.service-projection.v6",mutationId,
      recordId,fieldKey:"STRUCTURAL",fieldRevision:revision,actorUserId:actor,characteristics:[]};
    return kind==="PROBLEM"?{...base,recordKind:"PROBLEM",placeId:parent!,subjectKind:"TOPO_LINE",record:{id:recordId,
      stable_code:"R001",problem_name:name,grade_system:null,grade_value:null,description:null,metadata_revision:revision,
      boulder_source_feature_id:parent!,updated_at:observedAt}}:
      {...base,recordKind:"PLACE",placeId:recordId,subjectKind:kind==="REGION"?"CONTAINER_PLACE":"BOULDER",
        record:{id:recordId,parent_feature_id:parent,name,...(kind==="REGION"?{kind:"REGION",lifecycle:"DEVELOPMENT_ADVANCED",
          location:{type:"Point",coordinates:[-8.5,40]}}:{feature_kind:"BOULDER",lifecycle:"DEVELOPMENT_STARTED",location:null}),
        aggregate_revision:revision,geometry_revision:1,source_feature_id:recordId,updated_at:observedAt}};
  };
  // Retain a snapshot in the ledger as the API does; `target` null is addressed by the field route.
  const enqueue=async(value:ReturnType<typeof snapshot>,options:{origin?:string;target?:string|null;
    nextAttemptAt?:string;state?:string}={})=>{
    const normalized=ServiceProjectionSnapshotV6Schema.parse(value);
    await owner.query(`INSERT INTO rockdev.service_projection_ledger_v6(mutation_id,record_kind,record_id,place_id,
      target_project_id,aggregate_revision,actor_user_id,origin,snapshot,snapshot_sha256,marker,marker_sha256,state,
      next_attempt_at,failure_code)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,coalesce($14::timestamptz,clock_timestamp()),$15)`,
    [normalized.mutationId,normalized.recordKind,normalized.recordId,normalized.placeId,
      options.target===undefined?project:options.target,value.fieldRevision,actor,options.origin??"STRUCTURAL",
      JSON.stringify(normalized),sha256(canonicalJson(normalized)),`rockdev-v6:${normalized.mutationId}`,
      sha256(serviceProjectionMarkerBytes(normalized)),options.state??"PENDING",options.nextAttemptAt??null,
      options.state==="FAILED"?"fixture_failed":null]);
    return normalized.mutationId;
  };
  const rows=async()=>(await owner.query<{mutation_id:string;state:string;native_version:string|null;
    publication_batch_id:string|null;publication_batch_ordinal:number|null;attempt_count:number;failure_code:string|null}>(
    `SELECT mutation_id,state,native_version,publication_batch_id,publication_batch_ordinal,attempt_count,failure_code
     FROM rockdev.service_projection_ledger_v6 WHERE actor_user_id=$1 ORDER BY enqueue_order`,[actor])).rows;
  const cursor=async()=>Number((await owner.query<{last_reconciled_version:string}>(
    "SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1",[project])).rows[0]!.last_reconciled_version);
  return {actor,mergin,publisherOn,run,snapshot,enqueue,rows,cursor,fieldRow};
}

describe.skipIf(!file)("v6 service projection batches against PostGIS",()=>{
  it("publishes a burst of records in one version and echoes every member as a unit",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await fieldProject(owner,pool);
      const regionId=randomUUID(),boulderId=randomUUID(),otherId=randomUUID(),problemId=randomUUID();
      // Enqueued child-first: the version still applies parents before children.
      const problem=await f.enqueue(f.snapshot("PROBLEM",problemId,"Problem",1,boulderId),{origin:"FIELD_MUTATION"});
      const boulder=await f.enqueue(f.snapshot("BOULDER",boulderId,"Boulder",1,regionId));
      const other=await f.enqueue(f.snapshot("BOULDER",otherId,"Other boulder",1,null),{origin:"FIELD_MUTATION"});
      const region=await f.enqueue(f.snapshot("REGION",regionId,"Region"));
      expect(await f.run()).toEqual({status:"VERIFIED",mutationId:region,projectVersion:3,batchSize:4});
      expect(f.mergin.state.pushes).toBe(1);
      const verified=await f.rows();
      expect(new Set(verified.map(row=>row.state))).toEqual(new Set(["VERIFIED"]));
      expect(new Set(verified.map(row=>row.native_version))).toEqual(new Set(["3"]));
      expect(new Set(verified.map(row=>row.publication_batch_id)).size).toBe(1);
      expect(Object.fromEntries(verified.map(row=>[row.mutation_id,row.publication_batch_ordinal])))
        .toEqual({[region]:0,[boulder]:1,[problem]:2,[other]:3});
      // The cursor trigger refuses a batched echo whose markers leave out an entry of its version.
      const dropping={query:pool.query,connect:async()=>{
        const client=await pool.connect();
        return {release:()=>client.release(),query:(sql:string,values?:unknown[])=>client.query(sql,
          sql.includes("INSERT INTO rockdev.intake_batches")?values!.map((value,index)=>{
            if(index!==9)return value;
            const payload=JSON.parse(String(value)) as {publicationMarkers:unknown[]};
            return JSON.stringify({...payload,publicationMarkers:payload.publicationMarkers.slice(1)});
          }):values)};
      }} as unknown as DatabasePool;
      await expect(f.run(f.publisherOn(dropping))).rejects.toThrow(/unverified service projection batch echo/u);
      expect(await f.cursor()).toBe(2);
      expect(await f.run()).toEqual({status:"ECHO_VERIFIED",mutationId:region,projectVersion:3,batchSize:4});
      expect(await f.cursor()).toBe(3);
      const intake=(await owner.query(`SELECT provenance_kind,actor_user_id,jsonb_array_length(payload->'publicationMarkers') markers
        FROM rockdev.intake_batches WHERE project_id=$1 AND project_version=3`,[project])).rows;
      expect(intake).toEqual([{provenance_kind:"ROCKDEV_SERVICE_PROJECTION_BATCH_NATIVE_V6",actor_user_id:null,markers:4}]);
      expect((await owner.query(`SELECT count(*)::int n FROM rockdev.audit_events
        WHERE action='rockdev.service_projection.native_echo_verified' AND target_id=ANY($1)`,
      [[region,boulder,problem,other]])).rows[0].n).toBe(4);
      expect(await f.run()).toEqual({status:"IDLE"});
      expect(f.fieldRow(3,"SELECT problem_name,boulder_id FROM development_problems WHERE id=?",problemId))
        .toEqual({problem_name:"Problem",boulder_id:boulderId});
      expect(f.fieldRow(3,"SELECT parent_id FROM development_places WHERE id=?",boulderId)).toEqual({parent_id:regionId});
    });
  },60_000);

  it("applies two snapshots of one record in enqueue order and stops at an earlier unpublished one",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await fieldProject(owner,pool);
      const x=randomUUID(),y=randomUUID(),z=randomUUID(),w=randomUUID();
      // Route-addressed then project-addressed: both stay pending (no supersession across them).
      const x1=await f.enqueue(f.snapshot("BOULDER",x,"X first",1),{origin:"FIELD_MUTATION",target:null});
      const x2=await f.enqueue(f.snapshot("BOULDER",x,"X second",2));
      const yOnly=await f.enqueue(f.snapshot("BOULDER",y,"Y",1));
      // An earlier entry of Z that is backing off holds back its later entry. W's failed entry is terminal:
      // its later snapshot is the complete state and publishes.
      const z1=await f.enqueue(f.snapshot("BOULDER",z,"Z first",1),{origin:"FIELD_MUTATION",target:null,
        nextAttemptAt:new Date(Date.now()+3_600_000).toISOString()});
      const z2=await f.enqueue(f.snapshot("BOULDER",z,"Z second",2));
      const w1=await f.enqueue(f.snapshot("BOULDER",w,"W first",1),{origin:"FIELD_MUTATION",target:null,state:"FAILED"});
      const w2=await f.enqueue(f.snapshot("BOULDER",w,"W second",2));
      expect(await f.run()).toEqual({status:"VERIFIED",mutationId:yOnly,projectVersion:3,batchSize:4});
      const state=Object.fromEntries((await f.rows()).map(row=>[row.mutation_id,[row.state,row.publication_batch_ordinal]]));
      // Y (structural) first; X's field entry before X's later structural entry, as one-at-a-time would.
      // W's later entry is structural like Y and is claimed directly, ahead of X's chained pair.
      expect(state).toEqual({[x1]:["VERIFIED",2],[x2]:["VERIFIED",3],[yOnly]:["VERIFIED",0],
        [z1]:["PENDING",null],[z2]:["PENDING",null],[w1]:["FAILED",null],[w2]:["VERIFIED",1]});
      // The version holds X's later snapshot, and its echo replays Y, X first, X second.
      expect(f.fieldRow(3,"SELECT name,aggregate_revision FROM development_places WHERE id=?",x))
        .toEqual({name:"X second",aggregate_revision:2});
      expect(await f.run()).toEqual({status:"ECHO_VERIFIED",mutationId:yOnly,projectVersion:3,batchSize:4});
    });
  },60_000);

  it("leaves every member verified and unechoed when the native version does not prove them",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await fieldProject(owner,pool);
      const a=await f.enqueue(f.snapshot("BOULDER",randomUUID(),"A"));
      const b=await f.enqueue(f.snapshot("BOULDER",randomUUID(),"B"));
      expect(await f.run()).toMatchObject({status:"VERIFIED",projectVersion:3,batchSize:2});
      // Mergin shows only one of the two markers in v3: nothing may be echoed.
      f.mergin.state.detail=(version,changes)=>version===3?{...changes,added:changes.added.slice(0,1)}:changes;
      await expect(f.run()).rejects.toThrow(/unrelated changes/u);
      // The version's GeoPackage is not exactly the members applied to v2.
      f.mergin.state.detail=undefined;
      const published=f.mergin.file("rockdev.gpkg",3)!;
      f.mergin.replaceFile(3,"rockdev.gpkg",Buffer.concat([published,Buffer.from([0])]));
      const later=await f.enqueue(f.snapshot("BOULDER",randomUUID(),"Later"));
      await expect(f.run()).rejects.toThrow(/byte change/u);
      expect(await f.cursor()).toBe(2);
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.intake_batches WHERE project_id=$1 AND project_version=3",
        [project])).rows[0].n).toBe(0);
      expect(Object.fromEntries((await f.rows()).map(row=>[row.mutation_id,row.state])))
        .toEqual({[a]:"VERIFIED",[b]:"VERIFIED",[later]:"PENDING"});
      f.mergin.replaceFile(3,"rockdev.gpkg",published);
      expect(await f.run()).toMatchObject({status:"ECHO_VERIFIED",mutationId:a,projectVersion:3,batchSize:2});
      expect(await f.cursor()).toBe(3);
      expect(await f.run()).toEqual({status:"VERIFIED",mutationId:later,projectVersion:4});
    });
  },60_000);

  it("publishes a single edit at once, alone and with the one-entry echo",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await fieldProject(owner,pool);
      const only=await f.enqueue(f.snapshot("BOULDER",randomUUID(),"Only edit"),{origin:"FIELD_MUTATION"});
      expect(await f.run()).toEqual({status:"VERIFIED",mutationId:only,projectVersion:3});
      // The first attempt reads the latest version, never the whole listing.
      expect(f.mergin.state.listings).toBe(0);
      expect(await f.run()).toEqual({status:"ECHO_VERIFIED",mutationId:only,projectVersion:3});
      expect((await owner.query(`SELECT provenance_kind,actor_user_id FROM rockdev.intake_batches
        WHERE project_id=$1 AND project_version=3`,[project])).rows)
        .toEqual([{provenance_kind:"ROCKDEV_SERVICE_PROJECTION_NATIVE_V6",actor_user_id:f.actor}]);
    });
  },60_000);

  it("wakes a rejected child only after the parent version commits",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await fieldProject(owner,pool);
      const boulderId=randomUUID();
      const orphan=await f.enqueue(f.snapshot("PROBLEM",randomUUID(),"Waiting for its boulder",1,boulderId));
      expect(await f.run()).toMatchObject({status:"FAILED",mutationId:orphan,failureCode:"field_schema_rejected"});
      const parent=await f.enqueue(f.snapshot("BOULDER",boulderId,"Boulder"));
      expect(await f.run()).toMatchObject({status:"VERIFIED",mutationId:parent});
      expect((await f.rows()).find(row=>row.mutation_id===orphan)?.state).toBe("PENDING");
      expect(await f.run()).toMatchObject({status:"ECHO_VERIFIED"});
      expect(await f.run()).toMatchObject({status:"VERIFIED",mutationId:orphan});
    });
  },60_000);

  it("releases the rest of a batch when one member cannot be applied",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await fieldProject(owner,pool);
      const good=await f.enqueue(f.snapshot("BOULDER",randomUUID(),"Good"));
      const orphan=await f.enqueue(f.snapshot("PROBLEM",randomUUID(),"No boulder",1,randomUUID()));
      const also=await f.enqueue(f.snapshot("BOULDER",randomUUID(),"Also good"));
      // A problem whose boulder the field package does not hold is refused by its foreign key on
      // every attempt: it fails for good and the rest of the batch publishes.
      expect(await f.run()).toMatchObject({status:"FAILED",mutationId:orphan,batchSize:3,failureCode:"field_schema_rejected"});
      expect(f.mergin.state.pushes).toBe(0);
      const state=Object.fromEntries((await f.rows()).map(row=>[row.mutation_id,[row.state,row.attempt_count,row.failure_code]]));
      expect(state[good]).toEqual(["PENDING",0,"batch_member_released"]);
      expect(state[also]).toEqual(["PENDING",0,"batch_member_released"]);
      expect(state[orphan]).toEqual(["FAILED",1,"field_schema_rejected"]);
      expect(await f.run()).toEqual({status:"VERIFIED",mutationId:good,projectVersion:3,batchSize:2});
    });
  },60_000);

  it("caps a version at 200 entries and prunes by markers kept, not by versions",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await fieldProject(owner,pool);
      const burst:string[]=[];
      for(let index=0;index<300;index++)burst.push(await f.enqueue(f.snapshot("BOULDER",randomUUID(),`Boulder ${index}`)));
      expect(await f.run()).toEqual({status:"VERIFIED",mutationId:burst[0],projectVersion:3,batchSize:200});
      expect(await f.run()).toEqual({status:"ECHO_VERIFIED",mutationId:burst[0],projectVersion:3,batchSize:200});
      expect(await f.run()).toEqual({status:"VERIFIED",mutationId:burst[200],projectVersion:4,batchSize:100});
      expect(await f.run()).toMatchObject({status:"ECHO_VERIFIED",projectVersion:4,batchSize:100});
      // The newest 100 markers are all in v4, so v3's 200 markers leave the project with the next push.
      const next=await f.enqueue(f.snapshot("BOULDER",randomUUID(),"After the burst"));
      expect(await f.run()).toEqual({status:"VERIFIED",mutationId:next,projectVersion:5});
      expect(f.mergin.version(5)!.changes.removed).toHaveLength(200);
      expect((await owner.query(`SELECT count(*)::int n,min(pruned_in_version)::int v FROM rockdev.service_projection_marker_prunes
        WHERE pruned_by_mutation_id=$1`,[next])).rows[0]).toEqual({n:200,v:5});
      expect(await f.run()).toEqual({status:"ECHO_VERIFIED",mutationId:next,projectVersion:5});
      expect(f.mergin.version(5)!.files.size).toBe(1+100+1);
    });
  },120_000);

  it("retries an uncertain push as its own batch and records the exact version it committed",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const f=await fieldProject(owner,pool);
      const recordA=randomUUID();
      const a=await f.enqueue(f.snapshot("BOULDER",recordA,"A"));
      const b=await f.enqueue(f.snapshot("BOULDER",randomUUID(),"B"));
      f.mergin.state.failNextFinishAfterCommit=true;
      expect(await f.run()).toEqual({status:"RETRY",mutationId:a,failureCode:"publication_commit_uncertain",batchSize:2});
      expect(f.mergin.head).toBe(3);
      // Meanwhile: another writer's version, a later snapshot of A and an unrelated new entry.
      f.mergin.commitOther();
      const a2=await f.enqueue(f.snapshot("BOULDER",recordA,"A again",2));
      const c=await f.enqueue(f.snapshot("BOULDER",randomUUID(),"C"));
      expect(await f.run()).toMatchObject({status:"IDLE"});
      await owner.query(`UPDATE rockdev.service_projection_ledger_v6 SET lease_expires_at=clock_timestamp()-interval '1 second'
        WHERE state='PUBLISHING'`);
      expect(await f.run()).toEqual({status:"VERIFIED",mutationId:a,projectVersion:3,batchSize:2});
      expect(f.mergin.state.pushes).toBe(1);
      const state=Object.fromEntries((await f.rows()).map(row=>[row.mutation_id,[row.state,row.native_version]]));
      expect(state).toEqual({[a]:["VERIFIED","3"],[b]:["VERIFIED","3"],[a2]:["PENDING",null],[c]:["PENDING",null]});
      expect(await f.run()).toMatchObject({status:"ECHO_VERIFIED",projectVersion:3,batchSize:2});
    });
  },60_000);
});
