import assert from "node:assert/strict";
import { createHash,randomUUID } from "node:crypto";
import { canonicalJson } from "../../packages/contracts/src/index.ts";
import { prepareMerginAccessRetirementLedgerFixture,finalizeMerginLedgerFixture } from "../../services/api/test/mergin-provisioning-ledger-fixture.ts";
import { enqueue } from "./current-place-workflows-fixture.mjs";
import { MerginPlaceCommandPublisherService } from "../../services/api/src/rockdev/mergin-place-command-publisher.ts";
import { hasUnresolvedPlaceCommand } from "../../services/api/src/rockdev/mergin-publication-guards.ts";
import { merginProjectPublishLock,PublicationCommitUncertainError } from "../../services/api/src/rockdev/mergin-offline-publisher.ts";
import { placeCommandMarkerBytes } from "../../services/api/src/rockdev/mergin-place-command-transport.ts";

const hash=value=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const point={type:"Point",coordinates:[-9,38]},moved={type:"Point",coordinates:[-9.01,38.01]};
const polygon={type:"Polygon",coordinates:[[[-9.1,37.9],[-8.9,37.9],[-8.9,38.1],[-9.1,38.1],[-9.1,37.9]]]};
const poolFor=(client,intercept)=>({query:(...args)=>client.query(...args),connect:async()=>({query:(sql,args)=>intercept?.(sql,args)??client.query(sql,args),release(){}})});
async function seed(owner,base,operation="RENAME") {
  const f={...base,region:randomUUID(),area:randomUUID(),sector:randomUUID(),boulder:randomUUID()};
  for(const [key,kind,parent,depth] of [["region","REGION",null,0],["area","AREA",f.region,1],["sector","SECTOR",f.area,2]]) {
    await owner.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,
      source_kind,source_project_id,source_feature_id,created_by)
      VALUES($1,$2,$3,$4,$5,'SCOUTED',ST_GeomFromGeoJSON($6),ST_GeomFromGeoJSON($7),'CURATED','MERGIN',$8,$9,$10)`,
      [f[key],kind,parent,depth,`Publisher ${kind}`,point,polygon,f.project,randomUUID(),f.actor]);
  }
  await owner.query(`INSERT INTO rockdev.boulders(id,name,source_feature_id,current_source_version,created_by,source_project_id,source_kind,
    place_epoch,parent_place_id,location,position_source,creation_origin)
    VALUES($1,'Publisher Boulder',$2,0,$3,$4,'MERGIN',2,$5,ST_GeomFromGeoJSON($6),'MERGIN','MERGIN')`,[f.boulder,randomUUID(),f.actor,f.project,f.sector,point]);
  const fields=operation==="RENAME"?{name:"Published rename"}:operation==="LIFECYCLE"?{lifecycle:"ARCHIVED"}:
    operation==="CONTAINER_GEOMETRY"?{labelPoint:moved,footprint:polygon}:{location:moved,positionSource:"GPS",accuracyMetres:3.5};
  await owner.query("SET ROLE rockdev_api");
  try {f.command=await enqueue(owner,f,operation==="BOULDER_POSITION"?f.boulder:f.sector,operation,fields);}
  finally {await owner.query("RESET ROLE");}
  return f;
}
function authority(f,options={}) {
  const calls=[];
  return {calls,async authorizePublication(input,signal) {
    assert.equal(signal.aborted,false);calls.push(input);
    const expiresAt=new Date(Date.now()+90000).toISOString();
    const result={commandId:input.command.commandId,actorUserId:f.actor,projectId:f.project,requestSha256:input.command.requestSha256,basisSha256:input.basisSha256,
      decisionId:randomUUID(),issuedAt:new Date().toISOString(),expiresAt,permissions:{view:true,curate:true,transition:true,position:true,...options.permissions},
      credential:{leaseId:randomUUID(),actorUserId:f.actor,projectId:f.project,login:f.username,password:"fixture-native-credential-not-production-12345",expiresAt}};
    options.change?.(result);return result;
  }};
}
function nativeTransport(options={}) {
  const calls=[];
  return {calls,async publishCommand(input) {
    calls.push(input);assert.equal(input.command.status,"publishing");await options.before?.(input);
    if(options.uncertain)throw new PublicationCommitUncertainError("Isolated lost finish response",undefined);
    return {projectVersion:input.command.request.expectedSourceProjectVersion+1,author:input.credential.login,
      sourceGeoPackageSha256:hash("explicit fake native GeoPackage"),markerSha256:createHash("sha256").update(placeCommandMarkerBytes({
        command:input.command,basis:input.basis,basisSha256:input.basisSha256,result:input.result,parentFeatureId:input.parentFeatureId})).digest("hex"),
      observedState:input.result,recovered:options.recovered??false};
  }};
}
const status=async(owner,id)=>(await owner.query("SELECT * FROM rockdev.current_place_mergin_command_status WHERE command_id=$1",[id])).rows[0];
async function expiredClaim(owner,f) {
  const previous=await status(owner,f.command.id);
  await owner.query(`INSERT INTO rockdev.place_mergin_command_events(id,command_id,revision,previous_event_id,status,actor_service,lease_owner,
    recorded_at,lease_expires_at,detail,detail_sha256)
    VALUES($1,$2,2,$3,'publishing','mergin-command-publisher','expired-fixture',clock_timestamp()-interval '2 seconds',
      clock_timestamp()-interval '1 second','{}',rockdev.canonical_json_sha256('{}'))`,[randomUUID(),f.command.id,previous.id]);
}
// Explicit SQL fixture disposition between cases. This is not the production
// reconciler and must never be reported as verification of that pending handler.
async function settleNativeFixture(owner,f) {
  const expected=(await owner.query("SELECT rockdev.place_mergin_command_expected_result(c) AS result,rockdev.place_mergin_command_marker(c) AS marker FROM rockdev.place_mergin_commands c WHERE id=$1",[f.command.id])).rows[0];
  const bytes=Buffer.from(canonicalJson(expected.marker)),marker={kind:"PLACE_COMMAND",ledgerId:f.command.id,path:`place-commands/${f.command.id}.json`,
    size:bytes.length,sha1:createHash("sha1").update(bytes).digest("hex"),sha256:hash(expected.marker)};
  const version=Number(f.command.expected_source_project_version)+1,digest=hash("explicit fake native GeoPackage"),change={operation:"UPSERT",entityKind:"DEVELOPMENT_PLACE",
    featureId:f.command.source_feature_id,payload:expected.result};
  const payload={schemaVersion:1,provenanceKind:"MERGIN_NATIVE_GPKG_V1",providerNamespace:"workflow-test",upstreamProjectId:f.upstream,
    projectPath:"topomare/rockdev-field-v2",projectVersion:version,fieldSchemaVersion:"rockdev-field-v2",versionManifestSha256:digest,merginAuthor:f.username,
    sourceGeoPackagePath:"rockdev.gpkg",sourceGeoPackageSize:100,sourceGeoPackageSha1:"a".repeat(40),sourceGeoPackageSha256:digest,
    sourceChangeKind:"UPDATED",nativeChangesetSha256:digest,changes:[change],publicationMarkers:[marker]};
  await owner.query("BEGIN");
  try {
    let previous=await status(owner,f.command.id);
    const append=async(status,service,failure=null)=>{
      const id=randomUUID();await owner.query(`INSERT INTO rockdev.place_mergin_command_events(id,command_id,revision,previous_event_id,status,
        actor_service,source_project_version,failure_code,detail,detail_sha256)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'{}',rockdev.canonical_json_sha256('{}'))`,[id,f.command.id,Number(previous.revision)+1,previous.id,status,service,version,failure]);
      previous=await statusRow(id);return id;
    };
    const statusRow=async id=>(await owner.query("SELECT * FROM rockdev.place_mergin_command_events WHERE id=$1",[id])).rows[0];
    if(previous.status==="publishing") {
      const event=await append("committed","mergin-command-publisher");
      await owner.query(`INSERT INTO rockdev.place_mergin_command_receipts(id,command_id,event_id,stage,source_project_version,
        source_geopackage_sha256,marker_sha256,observed_state,observed_state_sha256) VALUES($1,$2,$3,'PUBLICATION',$4,$5,$6,$7,$8)`,
        [randomUUID(),f.command.id,event,version,digest,marker.sha256,expected.result,hash(expected.result)]);
    }
    const batchId=randomUUID();
    await owner.query(`INSERT INTO rockdev.intake_batches(id,project_id,project_version,field_schema_version,changeset_sha256,version_manifest_sha256,
      source_geopackage_path,source_geopackage_size,source_geopackage_sha1,source_geopackage_sha256,source_change_kind,native_changeset_sha256,
      mergin_author,actor_user_id,payload,outcome,provenance_kind,change_count,applied_count,quarantined_count)
      VALUES($1,$2,$3,'rockdev-field-v2',$4,$5,'rockdev.gpkg',100,$6,$5,'UPDATED',$5,$7,$8,$9,'APPLIED_WITH_QUARANTINE','MERGIN_NATIVE_GPKG_V1',1,0,1)`,
      [batchId,f.project,version,hash(payload),digest,"a".repeat(40),f.username,f.actor,payload]);
    await owner.query(`INSERT INTO rockdev.quarantined_changes(intake_batch_id,operation,entity_kind,feature_id,payload,reason_code,reason_detail)
      VALUES($1,'UPSERT','DEVELOPMENT_PLACE',$2,$3,'isolated_fixture_disposition','Fixture native result retained without canonical application')`,[batchId,f.command.source_feature_id,change]);
    const event=await append("quarantined","mergin-intake","isolated_fixture_disposition");
    await owner.query(`INSERT INTO rockdev.place_mergin_command_receipts(id,command_id,event_id,stage,source_project_version,intake_batch_id,
      source_geopackage_sha256,marker_sha256,observed_state,observed_state_sha256) VALUES($1,$2,$3,'RECONCILIATION',$4,$5,$6,$7,$8,$9)`,
      [randomUUID(),f.command.id,event,version,batchId,digest,marker.sha256,f.command.basis,hash(f.command.basis)]);
    await owner.query("UPDATE rockdev.intake_batches SET finalized_at=clock_timestamp() WHERE id=$1",[batchId]);await owner.query("COMMIT");
  } catch(error) {await owner.query("ROLLBACK");throw error;}
}
export async function verifyPlaceCommandPublisher(owner,base,checks,connect,{schemaAvailable=true}={}) {
  const worker=await connect();await worker.query("SET ROLE rockdev_mergin_worker");
  const service=(f,a=authority(f),t=nativeTransport(),pool=poolFor(worker))=>new MerginPlaceCommandPublisherService(pool,a,t,{workerInstanceId:"isolated-command-publisher"});
  if(!schemaAvailable) {
    const unavailable=service({},{authorizePublication(){throw new Error("Unexpected authority before 048");}},{publishCommand(){throw new Error("Unexpected native call before 048");}});
    assert.deepEqual(await unavailable.runOnce(),{status:"IDLE"});
    checks.push("the command publisher idles on phase 047 without touching absent ledgers or calling execution authority/native services");return;
  }
  for(const operation of ["RENAME","LIFECYCLE","BOULDER_POSITION","CONTAINER_GEOMETRY"]) {
    const f=await seed(owner,base,operation),a=authority(f),t=nativeTransport(),publisher=service(f,a,t);
    assert.equal((await publisher.runOnce(f.command.id)).status,"PUBLISHED");
    assert.equal((await status(owner,f.command.id)).status,"committed");assert.equal(t.calls.length,1);assert.equal(a.calls.length,1);
    assert.deepEqual((await owner.query("SELECT rockdev.place_mergin_command_basis($1,$2) AS basis",[f.command.container_place_id,f.command.boulder_id])).rows[0].basis,f.command.basis);
    const receipts=(await owner.query("SELECT * FROM rockdev.place_mergin_command_receipts WHERE command_id=$1",[f.command.id])).rows;
    assert.equal(receipts.length,1);assert.equal(receipts[0].stage,"PUBLICATION");assert.deepEqual(receipts[0].observed_state,t.calls[0].result);
    const events=(await owner.query("SELECT status,detail FROM rockdev.place_mergin_command_events WHERE command_id=$1 ORDER BY revision",[f.command.id])).rows;
    assert.deepEqual(events.map(row=>row.status),["queued","publishing","committed"]);
    assert.equal(events[1].detail.authorization.actorUserId,f.actor);assert.ok(events[1].detail.credentialLeaseId);
    assert.ok(!JSON.stringify(events).includes(t.calls[0].credential.password));
    assert.equal(await hasUnresolvedPlaceCommand(worker,f.project),true);
    assert.deepEqual(await publisher.runOnce(f.command.id),{status:"IDLE"});assert.equal(t.calls.length,1);
    await settleNativeFixture(owner,f);
  }
  checks.push("actual worker-role publication claims and receipts retain all four operations, exact native result/marker/actor authority, and preserve canonical places until intake; no credentials enter events");

  const denied=await seed(owner,base,"CONTAINER_GEOMETRY"),deniedNative=nativeTransport();
  assert.equal((await service(denied,authority(denied,{permissions:{curate:false}}),deniedNative).runOnce(denied.command.id)).status,"QUARANTINED");
  assert.equal(deniedNative.calls.length,0);assert.equal((await status(owner,denied.command.id)).failure_code,"permission_denied");
  const stale=await seed(owner,base),staleAuthority=authority(stale),staleNative=nativeTransport();
  await owner.query("UPDATE rockdev.development_place_containers SET name='Changed after admission',aggregate_revision=aggregate_revision+1 WHERE id=$1",[stale.sector]);
  assert.equal((await service(stale,staleAuthority,staleNative).runOnce(stale.command.id)).failureCode,"command_basis_stale");
  assert.equal(staleAuthority.calls.length,0);assert.equal(staleNative.calls.length,0);
  const coverage=await seed(owner,base,"CONTAINER_GEOMETRY"),coverageNative=nativeTransport();
  await owner.query("UPDATE rockdev.boulders SET location=ST_GeomFromGeoJSON($2),aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1",[coverage.boulder,{type:"Point",coordinates:[-10,39]}]);
  assert.equal((await service(coverage,authority(coverage),coverageNative).runOnce(coverage.command.id)).failureCode,"invalid_geometry");
  assert.equal(coverageNative.calls.length,0);
  checks.push("publisher preflight quarantines current permission denial, stale canonical basis and newly uncovered descendants before any native request");

  for(const isExpired of [false,true]) {
    const assigned=await seed(owner,base),transport=nativeTransport();
    await owner.query(`INSERT INTO rockdev.place_field_assignments_v2(id,container_place_id,project_id,source_feature_id,actor_user_id,assigned_by,assigned_at,expires_at)
      VALUES($1,$2,$3,$4,$5,$5,clock_timestamp()-interval '2 hours',CASE WHEN $6 THEN clock_timestamp()-interval '1 hour' ELSE clock_timestamp()+interval '1 hour' END)`,
      [randomUUID(),assigned.sector,assigned.project,assigned.command.source_feature_id,assigned.actor,isExpired]);
    const result=await service(assigned,authority(assigned,{permissions:{curate:false}}),transport).runOnce(assigned.command.id);
    assert.equal(result.status,isExpired?"QUARANTINED":"PUBLISHED");assert.equal(transport.calls.length,isExpired?0:1);
    if(!isExpired)await settleNativeFixture(owner,assigned);
  }
  checks.push("publication rechecks exact live assignments for non-curator renames and rejects expired assignments before native publication");

  const crossed=await seed(owner,base),crossedNative=nativeTransport();
  for(const change of [r=>{r.actorUserId=randomUUID();},r=>{r.credential.actorUserId=randomUUID();},r=>{r.credential.projectId="crossed-project";},
    r=>{r.credential.login="different-native-user";},r=>{r.requestSha256="0".repeat(64);},r=>{r.expiresAt="2020-01-01T00:00:00.000Z";}]) {
    assert.equal((await service(crossed,authority(crossed,{change}),crossedNative).runOnce(crossed.command.id)).status,"RETRY");
    assert.equal((await status(owner,crossed.command.id)).status,"queued");
  }
  assert.equal(crossedNative.calls.length,0);
  let authorityAborted=false;
  const stalled=new MerginPlaceCommandPublisherService(poolFor(worker),{authorizePublication(_input,signal){
    signal.addEventListener("abort",()=>{authorityAborted=true;},{once:true});return new Promise(()=>{});
  }},crossedNative,{workerInstanceId:"isolated-timeout",authorityTimeoutMs:250});
  assert.equal((await stalled.runOnce(crossed.command.id)).status,"RETRY");assert.equal(authorityAborted,true);
  assert.equal((await status(owner,crossed.command.id)).status,"queued");assert.equal(crossedNative.calls.length,0);
  checks.push("crossed, stale or timed-out execution authority, actor/project/request bindings and native login never create a publishing claim or invoke native transport");

  const concurrent=await seed(owner,base),second=await connect();await second.query("SET ROLE rockdev_mergin_worker");
  await second.query("SELECT pg_advisory_lock(hashtextextended($1::text,0))",[merginProjectPublishLock(concurrent.project)]);
  assert.deepEqual(await service(concurrent).runOnce(concurrent.command.id),{status:"IDLE"});
  await second.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",[merginProjectPublishLock(concurrent.project)]);
  let entered,release;const started=new Promise(resolve=>{entered=resolve;}),pause=new Promise(resolve=>{release=resolve;});
  const pendingTransport=nativeTransport({before:async()=>{entered();await pause;}}),firstRun=service(concurrent,authority(concurrent),pendingTransport).runOnce(concurrent.command.id);
  let deadline;
  try {await Promise.race([started,firstRun.then(()=>{throw new Error("Publisher completed before reaching the native transport");}),
    new Promise((_,reject)=>{deadline=setTimeout(()=>reject(new Error("Publisher did not reach native transport")),5000);})]);
    assert.deepEqual(await service(concurrent,authority(concurrent),nativeTransport(),poolFor(second)).runOnce(concurrent.command.id),{status:"IDLE"});
  } finally {clearTimeout(deadline);release();}
  assert.equal((await firstRun).status,"PUBLISHED");assert.equal(pendingTransport.calls.length,1);
  await settleNativeFixture(owner,concurrent);
  checks.push("independent worker connections respect the actual project lock and unexpired claim, so competing workers publish a command once");

  const uncertain=await seed(owner,base),uncertainTransport=nativeTransport({uncertain:true});
  assert.equal((await service(uncertain,authority(uncertain),uncertainTransport).runOnce(uncertain.command.id)).status,"RETRY");
  assert.equal((await status(owner,uncertain.command.id)).status,"publishing");
  assert.deepEqual(await service(uncertain).runOnce(uncertain.command.id),{status:"IDLE"});
  await settleNativeFixture(owner,uncertain);
  const expired=await seed(owner,base);await expiredClaim(owner,expired);
  assert.equal((await service(expired,authority(expired,{permissions:{view:false}})).runOnce(expired.command.id)).status,"RETRY");
  assert.equal((await status(owner,expired.command.id)).status,"publishing");assert.equal(Number((await status(owner,expired.command.id)).revision),2);
  assert.equal((await service(expired,authority(expired),nativeTransport({recovered:true})).runOnce(expired.command.id)).status,"PUBLISHED");
  assert.deepEqual((await owner.query("SELECT status FROM rockdev.place_mergin_command_events WHERE command_id=$1 ORDER BY revision",[expired.command.id])).rows.map(row=>row.status),
    ["queued","publishing","publishing","committed"]);
  await settleNativeFixture(owner,expired);
  checks.push("uncertain native completion retains its live claim; expired claims append recovery, and revoked authority cannot turn a possibly committed command into a false failure");

  const receiptFailure=await seed(owner,base),published=nativeTransport();
  const failingPool=poolFor(worker,(sql)=>sql.includes("INSERT INTO rockdev.place_mergin_command_receipts")?Promise.reject(new Error("Isolated receipt write failure")):undefined);
  assert.equal((await service(receiptFailure,authority(receiptFailure),published,failingPool).runOnce(receiptFailure.command.id)).status,"RETRY");
  assert.equal(published.calls.length,1);assert.equal((await status(owner,receiptFailure.command.id)).status,"publishing");
  for(const [table,predicate] of [["place_mergin_command_events","command_id=$1 AND status='committed'"],["place_mergin_command_receipts","command_id=$1"],
    ["audit_events","target_id=$1::text AND action='rockdev.place.mergin_command.committed'"],["outbox","aggregate_id=$1 AND topic='rockdev.place.mergin_command.committed'"]]) {
    assert.equal((await owner.query(`SELECT count(*)::int AS n FROM rockdev.${table} WHERE ${predicate}`,[receiptFailure.command.id])).rows[0].n,0);
  }
  checks.push("a publication receipt failure rolls back the committed event, receipt, audit and outbox together while preserving the uncertain publishing claim");
  await settleNativeFixture(owner,receiptFailure);
  const revoked=await seed(owner,base),revokedAuthority=authority(revoked),revokedTransport=nativeTransport();
  await owner.query("SET ROLE rockdev_operator");
  const membershipReason="Publisher fixture revocation",accountReason="Publisher fixture account retirement";
  const retirement=await prepareMerginAccessRetirementLedgerFixture(poolFor(owner),{providerNamespace:"workflow-test",workspaceName:"topomare",
    actorUserId:base.actor,userId:base.actor,upstreamUserId:101,credentialSecretRef:"secret://workflow-test/account",accountReason,
    projectId:base.project,projectName:"rockdev-field-v2",fieldSchemaVersion:"rockdev-field-v2",membershipRole:"writer",membershipReason,upstreamProjectId:base.upstream});
  await owner.query("SELECT rockdev.revoke_mergin_project_membership($1,$2,$2,$3,$4)",[base.project,base.actor,membershipReason,retirement.membershipRevokeOperationId]);
  await owner.query("RESET ROLE");
  const revokedResult=await service(revoked,revokedAuthority,revokedTransport).runOnce(revoked.command.id);
  assert.equal(revokedResult.status,"QUARANTINED");assert.equal(revokedResult.failureCode,"mergin_source_unavailable");
  assert.equal(revokedAuthority.calls.length,0);assert.equal(revokedTransport.calls.length,0);
  await owner.query("SET ROLE rockdev_operator");
  await owner.query("SELECT rockdev.disable_mergin_account_projection($1,$1,$2,$3)",[base.actor,accountReason,retirement.accountDisableOperationId]);
  await finalizeMerginLedgerFixture(poolFor(owner),retirement.runId,base.actor);await owner.query("RESET ROLE");
  checks.push("publisher rejects membership revoked through the actual audited provisioning/retirement ledger before requesting execution authority or native credentials");
}
