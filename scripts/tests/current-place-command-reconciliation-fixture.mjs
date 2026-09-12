import assert from "node:assert/strict";
import { createHash,randomUUID } from "node:crypto";
import { mkdtemp,readFile,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join,dirname,resolve,basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { canonicalJson } from "../../packages/contracts/src/index.ts";
import { prepareMerginAccessRetirementLedgerFixture,finalizeMerginLedgerFixture } from "../../services/api/test/mergin-provisioning-ledger-fixture.ts";
import { MerginPlaceCommandPublisherService } from "../../services/api/src/rockdev/mergin-place-command-publisher.ts";
import { MerginReconciliationService } from "../../services/api/src/rockdev/mergin-reconciliation-service.ts";
import { MerginCe2025_7_3Adapter } from "../../services/api/src/rockdev/mergin-ce-2025-7-3-adapter.ts";
import { MerginCe2025_7_3HttpTransport } from "../../services/api/src/rockdev/mergin-ce-2025-7-3-http-transport.ts";
import { createRockdevFieldGeoPackageExtractor } from "../../services/api/src/rockdev/mergin-rockdev-field-extractor.ts";
import { MerginCePlaceCommandTransport } from "../../services/api/src/rockdev/mergin-place-command-transport.ts";
import { geoPackagePoint } from "../../services/api/src/rockdev/mergin-offline-publisher.ts";
import { seed } from "./current-place-command-publisher-fixture.mjs";

const hash=value=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const sha1=bytes=>createHash("sha1").update(bytes).digest("hex");
const instant="2026-09-11T18:00:00.000Z";
const point={type:"Point",coordinates:[-9,38]};
const poolFor=(client,intercept)=>({query:(sql,args)=>intercept?.(sql,args)??client.query(sql,args),
  connect:async()=>({query:(sql,args)=>intercept?.(sql,args)??client.query(sql,args),release(){}})});
const status=async(owner,id)=>(await owner.query("SELECT * FROM rockdev.current_place_mergin_command_status WHERE command_id=$1",[id])).rows[0];
const basis=async(owner,f)=>(await owner.query("SELECT rockdev.place_mergin_command_basis($1,$2) AS basis",[f.command.container_place_id,f.command.boulder_id])).rows[0].basis;

export function authority(f,options={}) {
  const calls={publication:[],application:[]};
  const decision=input=>({commandId:input.command.commandId,actorUserId:f.actor,projectId:f.project,
    requestSha256:input.command.requestSha256,basisSha256:input.basisSha256,decisionId:randomUUID(),issuedAt:new Date().toISOString(),
    expiresAt:new Date(Date.now()+90000).toISOString(),permissions:{view:true,curate:true,transition:true,position:true}});
  return {calls,async authorizePublication(input) {
    calls.publication.push(input);const result=decision(input);
    return {...result,credential:{leaseId:randomUUID(),actorUserId:f.actor,projectId:f.project,login:f.username,
      password:"isolated-command-native-password-12345",expiresAt:result.expiresAt}};
  },async authorizeReconciliation(input,signal) {
    calls.application.push(input);assert.equal(signal.aborted,false);
    if(options.stall)return new Promise(()=>{});
    const result={...decision(input.publication),intakeSha256:input.intakeSha256,sourceProjectVersion:input.sourceProjectVersion};
    Object.assign(result.permissions,options.permissions);options.change?.(result);return result;
  }};
}

/** Native HTTP and GeoDiff are simulated; all SQLite changes, extraction and proof use production code. */
export async function nativeFixture(owner,f,options={}) {
  const rows=(await owner.query(`SELECT id,source_feature_id,parent_id,name,kind::text,lifecycle::text,aggregate_revision,geometry_revision,
    ST_X(label_point) AS longitude,ST_Y(label_point) AS latitude,NULL::text AS notes
    FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[])
    UNION ALL SELECT id,source_feature_id,parent_place_id,name,'BOULDER','POTENTIAL_UNVISITED',aggregate_revision,geometry_revision,
      ST_X(location),ST_Y(location),notes FROM rockdev.boulders WHERE id=$2`,[[f.region,f.area,f.sector],f.boulder])).rows;
  const directory=await mkdtemp(join(tmpdir(),"rockdev-intake-fixture-")),path=join(directory,"source.gpkg");
  let bytes;
  try {
    const db=new DatabaseSync(path,{allowExtension:false});
    try {
      db.exec(await readFile("/tmp/workflows/field-v2.sql","utf8"));
      for(const id of [f.region,f.area,f.sector,f.boulder]) {
        const row=rows.find(row=>row.id===id),parent=rows.find(parent=>parent.id===row.parent_id);
        db.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,aggregate_revision,geometry_revision,notes,observed_at,geom)
          VALUES(?,?,?,?,?,?,?,?,?,?)`).run(row.source_feature_id,row.kind,parent?.source_feature_id??null,row.name,row.lifecycle,
          Number(row.aggregate_revision),Number(row.geometry_revision),row.notes,instant,
          row.longitude===null?null:geoPackagePoint(row.longitude,row.latitude));
      }
    } finally {db.close();}
    bytes=await readFile(path);
  } finally {
    const target=resolve(directory);assert.equal(dirname(target),resolve(tmpdir()));assert.ok(basename(target).startsWith("rockdev-intake-fixture-"));
    await rm(target,{recursive:true,force:true});
  }
  const initialVersion=Number(f.command.expected_source_project_version),projectPath="topomare/rockdev-field-v2";
  const versions=new Map([[initialVersion,{files:new Map([["rockdev.gpkg",bytes]]),metadata:{name:`v${initialVersion}`,namespace:"topomare",
    project_name:"rockdev-field-v2",author:f.username,created:instant,changes:{added:[],updated:[],removed:[]}}}]]);
  const state={head:initialVersion,pushes:0,dropFinish:options.dropFinish??false,revoked:false,requests:[]};
  const config=JSON.parse(await readFile("/tmp/workflows/mergin-config.json","utf8"));
  let transaction;const uploads=new Map();
  const json=value=>new Response(JSON.stringify(value),{status:200,headers:{"content-type":"application/json"}});
  const fetch=async(raw,init)=>{
    const url=new URL(String(raw)),method=init?.method??"GET";state.requests.push({path:url.pathname,method});
    if(url.pathname==="/config")return json(config);
    if(url.pathname==="/v1/auth/login") {
      const {login}=JSON.parse(String(init.body));state.requests.at(-1).login=login;
      if(state.revoked&&login!=="isolated-native-reader")return new Response(null,{status:403});
      return json({username:login,session:{token:"isolated-native-session",expire:new Date(Date.now()+90000).toISOString()}});
    }
    if(url.pathname===`/v1/project/${projectPath}`) {
      const number=url.searchParams.has("version")?Number(url.searchParams.get("version").slice(1)):state.head,item=versions.get(number);
      return item?json({id:f.upstream,namespace:"topomare",name:"rockdev-field-v2",version:`v${number}`,
        files:[...item.files].map(([path,bytes])=>({path,size:bytes.length,checksum:sha1(bytes)}))}):new Response(null,{status:404});
    }
    if(url.pathname.startsWith(`/v1/project/version/${f.upstream}/`)) {
      const item=versions.get(Number(url.pathname.split("/").at(-1).slice(1)));return item?json(item.metadata):new Response(null,{status:404});
    }
    if(url.pathname===`/v1/project/raw/${projectPath}`) {
      const bytes=versions.get(Number(url.searchParams.get("version").slice(1)))?.files.get(url.searchParams.get("file"));
      return bytes?new Response(new Uint8Array(bytes),{status:200,headers:{"content-type":"application/octet-stream","content-length":String(bytes.length)}}):new Response(null,{status:404});
    }
    if(url.pathname.startsWith(`/v1/resource/changesets/${projectPath}/`))return json(options.nativeChangeset??[{table:"development_places",type:"update",changes:[
      {column:1,name:"id",type:"text",old:f.command.source_feature_id,new:f.command.source_feature_id},
      {column:6,name:"aggregate_revision",type:"integer",old:Number(f.command.expected_aggregate_revision),new:Number(f.command.expected_aggregate_revision)+1}]}]);
    if(url.pathname===`/v1/project/push/${projectPath}`) {
      const request=JSON.parse(String(init.body));assert.equal(request.version,`v${state.head}`);state.pushes++;
      transaction={id:randomUUID(),changes:request.changes};return json({transaction:transaction.id});
    }
    if(transaction&&url.pathname.startsWith(`/v1/project/push/chunk/${transaction.id}/`)) {
      uploads.set(url.pathname.split("/").at(-1),Buffer.from(init.body));return json({ok:true});
    }
    if(transaction&&url.pathname===`/v1/project/push/finish/${transaction.id}`) {
      if(options.competingFinish) {
        const bytes=Buffer.from("A separate native upload consumed this version"),path="notes/other-work.txt";
        const files=new Map(versions.get(state.head).files);files.set(path,bytes);state.head++;
        versions.set(state.head,{files,metadata:{name:`v${state.head}`,namespace:"topomare",project_name:"rockdev-field-v2",
          author:options.competingAuthor??f.username,created:instant,changes:{added:[{path,size:bytes.length,checksum:sha1(bytes)}],updated:[],removed:[]}}});
        throw new Error("Isolated lost finish while a competing upload finalized the original N+1");
      }
      const files=new Map(versions.get(state.head).files);
      for(const file of [...transaction.changes.added,...transaction.changes.updated]) {
        const bytes=uploads.get(file.chunks[0]);assert.equal(bytes.length,file.size);assert.equal(sha1(bytes),file.checksum);files.set(file.path,bytes);
      }
      state.head++;versions.set(state.head,{files,metadata:{name:`v${state.head}`,namespace:"topomare",project_name:"rockdev-field-v2",
        author:f.username,created:instant,changes:transaction.changes}});
      if(state.dropFinish){state.dropFinish=false;throw new Error("Isolated lost finish response");}return json({ok:true});
    }
    throw new Error(`Unexpected isolated native request ${method} ${url.pathname}`);
  };
  const reader=new MerginCe2025_7_3HttpTransport({baseUrl:"https://native.example.test",providerNamespace:"workflow-test",fetch,
    readCredential:async()=>({login:"isolated-native-reader",password:"isolated-reader-password"}),extractGeoPackage:createRockdevFieldGeoPackageExtractor()});
  return {state,versions,reader,fetch,adapter:new MerginCe2025_7_3Adapter(reader),publisher:new MerginCePlaceCommandTransport("https://native.example.test",1000,fetch)};
}

async function rawIntake(client,version,actor,change={}) {
  const payload={...JSON.parse(version.canonicalPayload),...change};
  return client.query(`INSERT INTO rockdev.intake_batches(project_id,project_version,field_schema_version,changeset_sha256,version_manifest_sha256,
    source_geopackage_path,source_geopackage_size,source_geopackage_sha1,source_geopackage_sha256,source_change_kind,native_changeset_sha256,
    mergin_author,actor_user_id,payload,outcome,provenance_kind,change_count,applied_count,quarantined_count)
    VALUES('rockdev-field-v2',$1,'rockdev-field-v2',$2,$3,'rockdev.gpkg',$4,$5,$6,'UPDATED',$7,$8,$9,$10,'APPLIED_WITH_QUARANTINE','MERGIN_NATIVE_GPKG_V1',1,0,1) RETURNING id`,
    [payload.projectVersion,hash(payload),payload.versionManifestSha256,payload.sourceGeoPackageSize,payload.sourceGeoPackageSha1,
      payload.sourceGeoPackageSha256,payload.nativeChangesetSha256,payload.merginAuthor,actor,payload]);
}

export async function verifyPlaceCommandReconciliation(owner,base,checks,connect) {
  const worker=await connect();await worker.query("SET ROLE rockdev_mergin_worker");const pool=poolFor(worker);
  const cutoverGrants=(await worker.query(`SELECT has_column_privilege(current_user,'rockdev.hierarchy_epoch_cutovers','epoch','SELECT') AS epoch,
    has_column_privilege(current_user,'rockdev.hierarchy_epoch_cutovers','protected_backup_sha256','SELECT') AS backup,
    has_table_privilege(current_user,'rockdev.hierarchy_epoch_cutovers','UPDATE') AS mutation`)).rows[0];
  assert.deepEqual(cutoverGrants,{epoch:true,backup:false,mutation:false});
  const service=(native,a,testPool=pool,adapter=native.adapter)=>new MerginReconciliationService(testPool,adapter,{proofReader:native.reader,authority:a,authorityTimeoutMs:250});
  const publish=async(f,native,a)=>new MerginPlaceCommandPublisherService(pool,a,native.publisher,{workerInstanceId:"isolated-full-command-publisher"}).runOnce(f.command.id);
  for(const operation of ["RENAME","LIFECYCLE","BOULDER_POSITION","CONTAINER_GEOMETRY"]) {
    const f=await seed(owner,base,operation),native=await nativeFixture(owner,f),a=authority(f);
    assert.equal((await publish(f,native,a)).status,"PUBLISHED");assert.deepEqual(await basis(owner,f),f.command.basis);
    const applied=await service(native,a).reconcileNext(f.project);assert.equal(applied.status,"APPLIED");assert.equal(applied.appliedCount,1);
    assert.equal((await status(owner,f.command.id)).status,"applied");
    const expected=(await owner.query("SELECT rockdev.place_mergin_command_expected_result(c) AS result FROM rockdev.place_mergin_commands c WHERE id=$1",[f.command.id])).rows[0].result;
    assert.deepEqual(await basis(owner,f),expected);assert.equal(native.state.pushes,1);assert.equal(a.calls.application.length,1);
    const receipts=(await owner.query("SELECT stage,intake_batch_id FROM rockdev.place_mergin_command_receipts WHERE command_id=$1 ORDER BY stage",[f.command.id])).rows;
    assert.deepEqual(receipts.map(row=>row.stage),["PUBLICATION","RECONCILIATION"]);assert.equal(receipts[1].intake_batch_id,applied.batchId);
    const accepted=(await owner.query("SELECT actor_user_id,payload FROM rockdev.accepted_events WHERE intake_batch_id=$1",[applied.batchId])).rows;
    assert.equal(accepted.length,1);assert.equal(accepted[0].actor_user_id,f.actor);assert.equal(accepted[0].payload.change.featureId,f.command.source_feature_id);
    assert.equal((await service(native,a).reconcileNext(f.project)).status,"UP_TO_DATE");assert.equal(a.calls.application.length,1);
  }
  checks.push("all four commands run through actual worker publication, real SQLite materialization, native HTTP adapter/extractor/reader proof and atomic canonical intake with original actor and both receipts");

  const footprint={type:"Polygon",coordinates:[[[-9.2,37.8],[-8.8,37.8],[-8.8,38.2],[-9.2,38.2],[-9.2,37.8]]]};
  const geometry=await seed(owner,base,"CONTAINER_GEOMETRY",{fields:{labelPoint:point,footprint}}),geometryNative=await nativeFixture(owner,geometry),geometryAuthority=authority(geometry);
  await publish(geometry,geometryNative,geometryAuthority);await service(geometryNative,geometryAuthority).reconcileNext(base.project);
  assert.deepEqual((await basis(owner,geometry)).footprint,footprint);assert.equal((await basis(owner,geometry)).geometryRevision,2);
  const revisions=(await owner.query("SELECT basis FROM rockdev.place_geometry_revisions WHERE place_id=$1 AND geometry_revision=2",[geometry.sector])).rows;
  assert.equal(revisions.length,1);assert.equal(revisions[0].basis.commandId,geometry.command.id);
  checks.push("footprint-only container commands advance geometry once and retain their exact command/native basis even when the point-only field row location does not change");

  const precise=await seed(owner,base,"RENAME",{beforeEnqueue:async f=>owner.query(
    "UPDATE rockdev.development_place_containers SET label_point=ST_SetSRID(ST_Point(-9.00000000012,38.00000000012),4326),aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1",[f.sector])});
  const preciseNative=await nativeFixture(owner,precise),preciseAuthority=authority(precise);
  await publish(precise,preciseNative,preciseAuthority);await service(preciseNative,preciseAuthority).reconcileNext(base.project);
  assert.equal((await owner.query("SELECT ST_X(label_point) AS x FROM rockdev.development_place_containers WHERE id=$1",[precise.sector])).rows[0].x,-9.00000000012);
  checks.push("native rename preserves sub-nanodegree canonical geometry while accepted-event matching uses the declared nine-decimal serialization without rewriting evidence");

  const boulderRename=await seed(owner,base,"RENAME",{targetKind:"BOULDER",beforeEnqueue:async f=>owner.query(`UPDATE rockdev.boulders
    SET location=ST_SetSRID(ST_Point(-9.00000000012,38.00000000012),4326),position_source='GPS',notes='Preserved Boulder notes',
      aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1`,[f.boulder])});
  const boulderNative=await nativeFixture(owner,boulderRename),boulderAuthority=authority(boulderRename);
  await publish(boulderRename,boulderNative,boulderAuthority);const renamed=await service(boulderNative,boulderAuthority).reconcileNext(base.project);
  const retainedBoulder=(await owner.query(`SELECT notes,position_source,creation_origin,ST_X(location) AS x,
    aggregate_revision,geometry_revision,current_source_version FROM rockdev.boulders WHERE id=$1`,[boulderRename.boulder])).rows[0];
  assert.equal(retainedBoulder.position_source,"GPS");assert.equal(retainedBoulder.notes,"Preserved Boulder notes");assert.equal(retainedBoulder.creation_origin,"MERGIN");
  assert.equal(retainedBoulder.x,-9.00000000012);assert.equal(Number(retainedBoulder.aggregate_revision),boulderRename.command.basis.aggregateRevision+1);
  assert.equal(Number(retainedBoulder.geometry_revision),boulderRename.command.basis.geometryRevision);assert.equal(Number(retainedBoulder.current_source_version),renamed.projectVersion);
  checks.push("Boulder rename preserves GPS attribution, precise location, notes and creation origin while advancing aggregate/source provenance once; worker cutover access is limited to the epoch column");

  for(const scenario of ["permission","basis","coverage","assignment"]) {
    const operation=scenario==="coverage"?"CONTAINER_GEOMETRY":"RENAME",f=await seed(owner,base,operation),native=await nativeFixture(owner,f),a=authority(f);
    await publish(f,native,a);
    if(scenario==="basis")await owner.query("UPDATE rockdev.development_place_containers SET name='Newer canonical name',aggregate_revision=aggregate_revision+1 WHERE id=$1",[f.sector]);
    if(scenario==="coverage")await owner.query("UPDATE rockdev.boulders SET location=ST_SetSRID(ST_Point(-8,39),4326),aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1",[f.boulder]);
    const denied=scenario==="permission"?authority(f,{permissions:{view:false}}):scenario==="assignment"?authority(f,{permissions:{curate:false}}):a;
    const before=await basis(owner,f),result=await service(native,denied).reconcileNext(base.project);
    assert.equal(result.status,"APPLIED_WITH_QUARANTINE");assert.equal(result.appliedCount,0);assert.equal(result.quarantinedCount,1);
    assert.deepEqual(await basis(owner,f),before);assert.equal((await status(owner,f.command.id)).status,"quarantined");
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM rockdev.quarantined_changes WHERE intake_batch_id=$1",[result.batchId])).rows[0].n,1);
  }
  checks.push("fresh permission denial, stale canonical basis, newly uncovered descendants and missing live rename assignments quarantine proven native commands without overwriting current places");

  const uncertain=await seed(owner,base,"BOULDER_POSITION"),uncertainNative=await nativeFixture(owner,uncertain,{dropFinish:true}),uncertainAuthority=authority(uncertain);
  assert.equal((await publish(uncertain,uncertainNative,uncertainAuthority)).status,"RETRY");assert.equal((await status(owner,uncertain.command.id)).status,"publishing");
  const committedNative=uncertainNative.versions.get(uncertainNative.state.head);
  uncertainNative.state.head+=3;uncertainNative.versions.set(uncertainNative.state.head,{...committedNative,
    files:new Map([["rockdev.gpkg",Buffer.from("Later native fixture data that must never become this command's proof")]])});
  const cursorBefore=Number(uncertain.command.expected_source_project_version);
  for(const invalid of [authority(uncertain,{change:result=>{result.intakeSha256="0".repeat(64);}}),authority(uncertain,{stall:true})]) {
    await assert.rejects(service(uncertainNative,invalid).reconcileNext(base.project));
    assert.equal((await status(owner,uncertain.command.id)).status,"publishing");
    assert.equal(Number((await owner.query("SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1",[base.project])).rows[0].last_reconciled_version),cursorBefore);
  }
  const failing=poolFor(worker,(sql,args)=>sql.includes("INSERT INTO rockdev.place_mergin_command_receipts")&&args?.[3]==="RECONCILIATION"?
    Promise.reject(new Error("Isolated command receipt failure")):undefined);
  await assert.rejects(service(uncertainNative,uncertainAuthority,failing).reconcileNext(base.project),/receipt failure/u);
  assert.equal((await status(owner,uncertain.command.id)).status,"publishing");assert.deepEqual(await basis(owner,uncertain),uncertain.command.basis);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM rockdev.place_mergin_command_receipts WHERE command_id=$1",[uncertain.command.id])).rows[0].n,0);
  assert.equal(Number((await owner.query("SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1",[base.project])).rows[0].last_reconciled_version),cursorBefore);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM rockdev.accepted_events WHERE entity_id=$1",[uncertain.boulder])).rows[0].n,0);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM rockdev.audit_events WHERE target_id=$1::text AND action='rockdev.place.mergin_command.committed'",[uncertain.command.id])).rows[0].n,0);
  const recovered=await service(uncertainNative,uncertainAuthority).reconcileNext(base.project);assert.equal(recovered.status,"APPLIED");
  const events=(await owner.query("SELECT status,actor_service FROM rockdev.place_mergin_command_events WHERE command_id=$1 ORDER BY revision",[uncertain.command.id])).rows;
  assert.deepEqual(events.map(row=>row.status),["queued","publishing","committed","applied"]);assert.equal(events[2].actor_service,"mergin-intake");assert.equal(uncertainNative.state.pushes,1);
  checks.push("intake recovers the original uncertain native finish after the head advances, with its real service actor and both receipts; crossed/timed-out authority and a final receipt failure roll back cursor, canonical state, accepted/audit evidence and recovered publication together");

  const concurrent=await seed(owner,base),concurrentNative=await nativeFixture(owner,concurrent),concurrentAuthority=authority(concurrent);
  await publish(concurrent,concurrentNative,concurrentAuthority);
  const second=await connect();await second.query("SET ROLE rockdev_mergin_worker");
  let reads=0,release;const gate=new Promise(resolve=>{release=resolve;});
  const racingAdapter={async readFinalVersion(project) {
    const version=await concurrentNative.adapter.readFinalVersion(project);if(++reads===2)release();await gate;return version;
  }};
  const raced=await Promise.all([service(concurrentNative,concurrentAuthority,pool,racingAdapter).reconcileNext(base.project),
    service(concurrentNative,concurrentAuthority,poolFor(second),racingAdapter).reconcileNext(base.project)]);
  assert.deepEqual(raced.map(result=>result.status).sort(),["APPLIED","REPLAYED"]);assert.equal(concurrentAuthority.calls.application.length,1);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM rockdev.accepted_events WHERE entity_id=$1",[concurrent.sector])).rows[0].n,1);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM rockdev.place_mergin_command_receipts WHERE command_id=$1",[concurrent.command.id])).rows[0].n,2);
  await second.end();
  checks.push("two actual intake connections serialize the same proven native version into one canonical application and one exact replay, with one authorization decision and no duplicate receipts");

  const queued=await seed(owner,base),revoked=await seed(owner,base),revokedNative=await nativeFixture(owner,revoked),revokedAuthority=authority(revoked);
  await publish(revoked,revokedNative,revokedAuthority);
  const version=await revokedNative.adapter.readFinalVersion({id:base.project,providerNamespace:"workflow-test",upstreamProjectId:base.upstream,
    projectPath:"topomare/rockdev-field-v2",fieldSchemaVersion:"rockdev-field-v2",nextVersion:Number(revoked.command.expected_source_project_version)+1});
  await owner.query("SET ROLE rockdev_operator");
  const membershipReason="Command intake fixture revocation",accountReason="Command intake fixture account retirement";
  const retirement=await prepareMerginAccessRetirementLedgerFixture(poolFor(owner),{providerNamespace:"workflow-test",workspaceName:"topomare",actorUserId:base.actor,
    userId:base.actor,upstreamUserId:101,credentialSecretRef:"secret://workflow-test/account",accountReason,projectId:base.project,projectName:"rockdev-field-v2",
    fieldSchemaVersion:"rockdev-field-v2",membershipRole:"writer",membershipReason,upstreamProjectId:base.upstream});
  await owner.query("SELECT rockdev.revoke_mergin_project_membership($1,$2,$2,$3,$4)",[base.project,base.actor,membershipReason,retirement.membershipRevokeOperationId]);
  await owner.query("SELECT rockdev.disable_mergin_account_projection($1,$1,$2,$3)",[base.actor,accountReason,retirement.accountDisableOperationId]);
  await finalizeMerginLedgerFixture(poolFor(owner),retirement.runId,base.actor);
  await owner.query("RESET ROLE");revokedNative.state.revoked=true;
  for(const [actor,change] of [[base.otherActor,{}],[base.actor,{publicationMarkers:[]}],[base.actor,{sourceGeoPackageSha256:"0".repeat(64)}]]) {
    await worker.query("BEGIN");
    try {await assert.rejects(rawIntake(worker,version,actor,change),/no active project account/u);}
    finally {await worker.query("ROLLBACK");}
  }
  await worker.query("BEGIN");
  assert.equal((await worker.query("SELECT rockdev.lock_place_command_source($1,$2,$3) AS allowed",[base.project,base.actor,Number(revoked.command.expected_source_project_version)])).rows[0].allowed,false);
  const incomplete=(await rawIntake(worker,version,base.actor)).rows[0].id;
  await worker.query(`INSERT INTO rockdev.quarantined_changes(intake_batch_id,operation,entity_kind,feature_id,payload,reason_code,reason_detail)
    VALUES($1,'UPSERT','DEVELOPMENT_PLACE',$2,$3,'isolated_missing_receipt','Deliberately incomplete command disposition')`,
    [incomplete,revoked.command.source_feature_id,version.changes[0]]);
  await worker.query("UPDATE rockdev.intake_batches SET finalized_at=clock_timestamp() WHERE id=$1",[incomplete]);
  await assert.rejects(worker.query("COMMIT"),/atomic final reconciliation disposition/u);await worker.query("ROLLBACK");
  const nativeRequests=revokedNative.state.requests.length,revokedResult=await service(revokedNative,revokedAuthority).reconcileNext(base.project);
  assert.equal(revokedResult.status,"APPLIED_WITH_QUARANTINE");assert.equal(revokedAuthority.calls.application.length,0);
  assert.deepEqual(await basis(owner,revoked),revoked.command.basis);assert.equal((await status(owner,revoked.command.id)).failure_code,"mergin_source_unavailable");
  assert.ok(revokedNative.state.requests.slice(nativeRequests).every(request=>request.method==="GET"||request.login==="isolated-native-reader"));
  const neverAuthorized=authority(queued);let nativeCalled=false;
  const queuedResult=await new MerginPlaceCommandPublisherService(pool,neverAuthorized,{publishCommand:async()=>{nativeCalled=true;throw new Error("Unexpected native call");}},
    {workerInstanceId:"isolated-revoked-publisher"}).runOnce(queued.command.id);
  assert.equal(queuedResult.status,"QUARANTINED");assert.equal(neverAuthorized.calls.publication.length,0);assert.equal(nativeCalled,false);
  checks.push("audited membership and account retirement block queued publication and quarantine an already committed command through the independent reader while retaining the original actor; crossed or incomplete revoked-actor intake is rejected by actual SQL guards");
}
