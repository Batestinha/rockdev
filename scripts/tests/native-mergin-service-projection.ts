/** Isolated CE v1 template -> Rockdev v6 receipt -> native echo gate. */
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {writeFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {canonicalJson} from "@topomare/rockdev-contracts";
import {discoveryDatabaseFixture} from "../../services/api/test/discovery-database-fixture.js";
import {prepareActiveMerginLedgerFixture,finalizeMerginLedgerFixture}
  from "../../services/api/test/mergin-provisioning-ledger-fixture.js";
import {RockdevPlaceService} from "../../services/api/src/rockdev/place-service.js";
import {CollaborationService} from "../../services/api/src/rockdev/collaboration-service.js";
import {MerginServiceProjectionPublisher}
  from "../../services/api/src/rockdev/mergin-service-projection-publisher.js";
import {MerginCeOfflinePublisherTransport}
  from "../../services/api/src/rockdev/mergin-offline-publisher.js";
import {fieldV5TemplateFiles,MerginFieldTemplateTransport} from "../lib/mergin-field-template.js";

const origin=process.env.MERGIN_ACCEPTANCE_URL;
const databaseFile=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const reportPath=process.env.ROCKDEV_MERGIN_NATIVE_PROJECTION_REPORT;
const actor=process.env.ROCKDEV_MERGIN_NATIVE_ACTOR;
const login=process.env.ROCKDEV_MERGIN_NATIVE_LOGIN;
const password=process.env.ROCKDEV_MERGIN_NATIVE_PASSWORD;
if(!origin||!databaseFile||!reportPath||!login||!password||
   !actor||login!==`tm-${actor.replaceAll("-","")}`||
   new URL(origin).hostname!=="127.0.0.1"||!reportPath.startsWith("/tmp/")){
  throw new Error("isolated Mergin projection gate requires loopback CE, database, and /tmp report");
}
const project="rockdev-field-v5",path=`topomare/${project}`;
const auth=await fetch(`${origin}/v1/auth/login`,{method:"POST",
  headers:{"content-type":"application/json"},body:JSON.stringify({login,password})});
assert.equal(auth.status,200);
const session=await auth.json() as {username:string;session:{token:string}};
assert.equal(session.username,login);
const created=await fetch(`${origin}/v1/project/topomare`,{method:"POST",
  headers:{authorization:`Bearer ${session.session.token}`,"content-type":"application/json"},
  body:JSON.stringify({name:project,public:false})});
assert.ok(created.ok,`native field project creation failed (${created.status})`);
const snapshot=async(version?:number)=>{
  const response=await fetch(`${origin}/v1/project/topomare/${project}${version===undefined?"":`?version=v${version}`}`,
    {headers:{authorization:`Bearer ${session.session.token}`}});
  assert.equal(response.status,200);
  return response.json() as Promise<{id:string;version:string;files:Array<{path:string;size:number;checksum:string}>}>;
};
const empty=await snapshot(0);
assert.equal(empty.version,"v0");
assert.deepEqual(empty.files,[]);
const template=new MerginFieldTemplateTransport(origin);
const files=await fieldV5TemplateFiles(fileURLToPath(new URL("../../ops/mergin-project-v5/",import.meta.url)));
const initialization=await template.initialize({upstreamProjectId:empty.id,projectPath:path,
  credential:{login,password},files});
assert.equal(initialization.nativeVersion,1);
const nativeV1=await snapshot(1);
assert.equal(nativeV1.version,"v1");
const gpkg=nativeV1.files.find(file=>file.path==="rockdev.gpkg");
assert(gpkg);
const localGpkg=files.find(file=>file.path==="rockdev.gpkg");
assert(localGpkg);
assert.equal(gpkg.size,localGpkg.bytes.length);
const digest=(value:Uint8Array|string)=>createHash("sha256").update(value).digest("hex");
// Publish a real metadata-only v2. Rockdev routes new service projection work
// only after the national field project has reconciled v0, v1, and v2.
const fixturePath="topomare/native-v6-fixture-v2.json";
const fixtureBytes=Buffer.from(JSON.stringify({schemaVersion:1,kind:"native-v6-gate"}));
const fixtureChunk=randomUUID();
const authorized={authorization:`Bearer ${session.session.token}`};
const started=await fetch(`${origin}/v1/project/push/topomare/${project}`,{method:"POST",
  headers:{...authorized,"content-type":"application/json"},
  body:JSON.stringify({version:"v1",changes:{added:[{path:fixturePath,size:fixtureBytes.length,
    checksum:createHash("sha1").update(fixtureBytes).digest("hex"),chunks:[fixtureChunk]}],
    updated:[],removed:[]}})});
assert.equal(started.status,200);
const transaction=(await started.json() as {transaction:string}).transaction;
assert.match(transaction,/^[0-9a-f-]{36}$/u);
const chunk=await fetch(`${origin}/v1/project/push/chunk/${transaction}/${fixtureChunk}`,{
  method:"POST",headers:{...authorized,"content-type":"application/octet-stream"},body:fixtureBytes});
assert.equal(chunk.status,200);
const finished=await fetch(`${origin}/v1/project/push/finish/${transaction}`,{
  method:"POST",headers:authorized});
assert.equal(finished.status,200);
const nativeV2=await snapshot(2);
assert.equal(nativeV2.version,"v2");
const gpkgV2=nativeV2.files.find(file=>file.path==="rockdev.gpkg");
assert.equal(gpkgV2?.size,gpkg.size);
assert.equal(gpkgV2?.checksum,gpkg.checksum);
const manifest=(value:Awaited<ReturnType<typeof snapshot>>)=>digest(canonicalJson({
  id:value.id,namespace:"topomare",name:project,version:value.version,
  files:value.files.map(file=>({path:file.path,size:file.size,checksum:file.checksum}))
    .sort((a,b)=>a.path.localeCompare(b.path))}));
let report:Record<string,unknown>={};
await discoveryDatabaseFixture(databaseFile,async(owner,pool)=>{
  await owner.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,
    'isolated-native-v6-echo',$2::uuid) WHERE NOT EXISTS
    (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,
    ['a'.repeat(64),actor]);
  await owner.query("SET LOCAL ROLE rockdev_operator");
  const provisioning=await prepareActiveMerginLedgerFixture(pool,{
    providerNamespace:"mergin-primary",workspaceName:"topomare",actorUserId:actor,
    accounts:[{userId:actor,upstreamUserId:101,credentialSecretRef:`secret://fixture/${actor}`}],
    projects:[{projectId:project,upstreamProjectId:empty.id,projectPath:path,
      fieldSchemaVersion:project,creatorUpstreamUserId:101,
      memberships:[{userId:actor,upstreamUserId:101,role:"writer"}]}]});
  await owner.query("SELECT rockdev.apply_mergin_account_projection($1,'mergin-primary',101,$2,$1,$3)",
    [actor,`secret://fixture/${actor}`,provisioning.accountCreateOperations.get(actor)]);
  await owner.query("SELECT rockdev.register_mergin_project($1,'mergin-primary',$2,$3,$1,$4,$5,false)",
    [project,empty.id,path,actor,provisioning.projectCreateOperations.get(project)]);
  await owner.query("SELECT rockdev.apply_mergin_project_membership($1,$2,101,'writer',$2,$3)",
    [project,actor,provisioning.membershipGrantOperations.get(`${project}:${actor}`)]);
  await owner.query("SELECT rockdev.activate_mergin_project($1,$2)",[project,actor]);
  await finalizeMerginLedgerFixture(pool,provisioning.runId,actor);
  await owner.query("RESET ROLE");
  for(const version of [0,1,2]){
    const source=version>0?{fieldSchemaVersion:project,sourceGeoPackagePath:"rockdev.gpkg",
      sourceGeoPackageSize:gpkg.size,sourceGeoPackageSha1:gpkg.checksum,
      sourceGeoPackageSha256:digest(localGpkg.bytes),sourceChangeKind:version===1?"ADDED":"UNCHANGED",
      nativeChangesetSha256:null}:{};
    const payload={schemaVersion:1,provenanceKind:version?"MERGIN_NATIVE_GPKG_V1":"MERGIN_NATIVE_EMPTY_V0",
      providerNamespace:"mergin-primary",upstreamProjectId:empty.id,projectPath:path,
      projectVersion:version,versionManifestSha256:manifest([empty,nativeV1,nativeV2][version]!),
      merginAuthor:login,...source,changes:[]};
    await owner.query(`INSERT INTO rockdev.intake_batches(project_id,project_version,
      field_schema_version,changeset_sha256,version_manifest_sha256,source_geopackage_path,
      source_geopackage_size,source_geopackage_sha1,source_geopackage_sha256,source_change_kind,
      native_changeset_sha256,mergin_author,actor_user_id,payload,outcome,provenance_kind,
      change_count,applied_count,quarantined_count,finalized_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,'APPLIED',$15,0,0,0,
        clock_timestamp())`,[project,version,project,digest(canonicalJson(payload)),
      payload.versionManifestSha256,version?"rockdev.gpkg":null,version?gpkg.size:null,
      version?gpkg.checksum:null,version?digest(localGpkg.bytes):null,
      version===1?"ADDED":version===2?"UNCHANGED":null,null,login,actor,
      JSON.stringify(payload),payload.provenanceKind]);
  }
  await owner.query("SELECT rockdev.record_field_project_route($1,$2,$2,true,$3,'Native v6 echo fixture')",
    [randomUUID(),project,actor]);
  const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as never;
  const place=(await new RockdevPlaceService(pool,access).createBoulder(actor,{
    mutationId:randomUUID(),name:"Before native projection",parentPlaceId:null,
    expectedParentAggregateRevision:null,featureKind:"BOULDER",
    location:{type:"Point",coordinates:[-8.5,40]},positionSource:"MANUAL",
  })).place;
  const collaboration=new CollaborationService(pool);
  const writer={lease:async()=>({login,password,
    expiresAt:new Date(Date.now()+300_000).toISOString()})} as never;
  const transport=new MerginCeOfflinePublisherTransport(origin,30_000);
  const publish=transport.publishServiceProjectionBatch.bind(transport);
  transport.publishServiceProjectionBatch=async input=>{
    try{return await publish(input);}catch(error){
      process.stderr.write(`native v6 publication: ${error instanceof Error?error.message:String(error)}\n`);
      throw error;
    }
  };
  const publisher=new MerginServiceProjectionPublisher(pool as never,writer,
    transport,"native-v6-gate");
  const structural:string[]=[];
  await owner.query("SET LOCAL ROLE rockdev_mergin_worker");
  for(let index=0;index<32;index++){
    const result=await publisher.runOnce();
    if(result.status==="IDLE")break;
    assert.ok(result.status==="VERIFIED"||result.status==="ECHO_VERIFIED",
      `structural projection ${result.status}: ${"failureCode" in result?result.failureCode:""}`);
    structural.push(result.status);
    assert.ok(index<31,"structural projection did not drain");
  }
  await owner.query("RESET ROLE");
  const target={recordKind:"PLACE" as const,recordId:place.placeId,fieldKey:"NAME"};
  const lease=await collaboration.acquire(actor,target,{}),mutationId=randomUUID();
  await collaboration.mutate(actor,target,{mutationId,leaseId:lease.leaseId,
    expectedFieldRevision:lease.fieldRevision,value:"After native projection"});
  const before=(await owner.query<{aggregate_revision:string}>(
    "SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1",[place.placeId]))
    .rows[0]!.aggregate_revision;
  const expectedVersion=Number((await owner.query<{last_reconciled_version:string}>(
    "SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1",[project]))
    .rows[0]!.last_reconciled_version)+1;
  await owner.query("SET LOCAL ROLE rockdev_mergin_worker");
  const published=await publisher.runOnce();
  assert.deepEqual(published,{status:"VERIFIED",mutationId,projectVersion:expectedVersion});
  const echoed=await publisher.runOnce();
  assert.deepEqual(echoed,{status:"ECHO_VERIFIED",mutationId,projectVersion:expectedVersion});
  await owner.query("RESET ROLE");
  const ledger=(await owner.query<{native_receipt:Record<string,unknown>;state:string;
    marker_sha256:string}>(`SELECT native_receipt,state,marker_sha256
      FROM rockdev.service_projection_ledger_v6 WHERE mutation_id=$1`,[mutationId])).rows[0]!;
  assert.equal(ledger.state,"VERIFIED");
  assert.equal(ledger.native_receipt.nativeServiceAuthor,login);
  assert.equal(ledger.native_receipt.projectVersion,expectedVersion);
  assert.equal((await snapshot()).version,`v${expectedVersion}`);
  assert.equal((await owner.query<{last_reconciled_version:string}>(
    "SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1",[project]))
    .rows[0]!.last_reconciled_version,String(expectedVersion));
  assert.equal((await owner.query<{aggregate_revision:string}>(
    "SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1",[place.placeId]))
    .rows[0]!.aggregate_revision,before);
  assert.equal((await collaboration.read(target)).value,"After native projection");
  assert.equal((await owner.query<{count:number}>(`SELECT count(*)::int AS count
    FROM rockdev.collaboration_events WHERE record_id=$1 AND event_kind='COMMIT'`,
    [place.placeId])).rows[0]!.count,1);
  assert.equal((await owner.query<{count:number}>(`SELECT count(*)::int AS count
    FROM rockdev.intake_batches WHERE project_id=$1 AND project_version=$2
      AND provenance_kind='ROCKDEV_SERVICE_PROJECTION_NATIVE_V6' AND change_count=0`,
    [project,expectedVersion])).rows[0]!.count,1);
  await collaboration.release(actor,target,lease.leaseId);
  // Several ready entries of one project go out as one native version, and its echo
  // replays them as one batch against the real CE GeoPackage bytes: rename every place
  // the field project already holds, each its own record.
  const batchPlaces=(await owner.query<{record_id:string}>(`SELECT DISTINCT record_id
    FROM rockdev.service_projection_ledger_v6 WHERE target_project_id=$1 AND record_kind='PLACE'
      AND state='VERIFIED' ORDER BY record_id`,[project])).rows.map(row=>row.record_id);
  assert.ok(batchPlaces.length>=2,`only ${batchPlaces.length} projected places to batch`);
  for(const [index,recordId] of batchPlaces.entries()){
    const batchTarget={recordKind:"PLACE" as const,recordId,fieldKey:"NAME"};
    const batchLease=await collaboration.acquire(actor,batchTarget,{});
    await collaboration.mutate(actor,batchTarget,{mutationId:randomUUID(),leaseId:batchLease.leaseId,
      expectedFieldRevision:batchLease.fieldRevision,value:`Native batch ${index+1}`});
    await collaboration.release(actor,batchTarget,batchLease.leaseId);
  }
  const batchNames=batchPlaces;
  const batchVersion=expectedVersion+1;
  await owner.query("SET LOCAL ROLE rockdev_mergin_worker");
  const batchPublished=await publisher.runOnce() as {status:string;projectVersion?:number;batchSize?:number};
  assert.equal(batchPublished.status,"VERIFIED",JSON.stringify({batchPublished,ledger:(await owner.query(`SELECT
    record_id,state,failure_code,next_attempt_at>clock_timestamp() AS deferred FROM rockdev.service_projection_ledger_v6
    WHERE state<>'VERIFIED' ORDER BY enqueue_order DESC LIMIT 8`)).rows}));
  assert.equal(batchPublished.projectVersion,batchVersion);
  assert.equal(batchPublished.batchSize,batchNames.length);
  const batchEchoed=await publisher.runOnce() as {status:string;projectVersion?:number;batchSize?:number};
  assert.equal(batchEchoed.status,"ECHO_VERIFIED");
  assert.equal(batchEchoed.projectVersion,batchVersion);
  assert.equal(batchEchoed.batchSize,batchNames.length);
  assert.equal((await publisher.runOnce()).status,"IDLE");
  await owner.query("RESET ROLE");
  const batchRows=(await owner.query<{entries:number;versions:number;batches:number;ordinals:number}>(`
    SELECT count(*)::int entries,count(DISTINCT native_version)::int versions,
      count(DISTINCT publication_batch_id)::int batches,count(DISTINCT publication_batch_ordinal)::int ordinals
    FROM rockdev.service_projection_ledger_v6 WHERE target_project_id=$1 AND native_version=$2 AND state='VERIFIED'`,
  [project,batchVersion])).rows[0]!;
  assert.deepEqual(batchRows,{entries:batchNames.length,versions:1,batches:1,ordinals:batchNames.length});
  const batchSnapshot=await snapshot(batchVersion);
  assert.equal(batchSnapshot.version,`v${batchVersion}`);
  assert.equal((await owner.query<{last_reconciled_version:string}>(
    "SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1",[project]))
    .rows[0]!.last_reconciled_version,String(batchVersion));
  // A version the echo can never verify gets an explicit disposition (never VERIFIED), and the
  // cursor moves past it with its own audit event; the record cannot change afterwards.
  const unverifiable=batchVersion+1;
  const dispositionAudit=(await owner.query<{id:string}>(`SELECT rockdev.record_mergin_echo_dispositions(
    $1,$2,$3::jsonb,'gate: a synthetic version past the native head',$4,'native-v6-gate') AS id`,
  [project,unverifiable,JSON.stringify([{version:unverifiable,disposition:"EXPIRED_UNVERIFIABLE",
    evidence:{gate:true}}]),"a".repeat(64)])).rows[0]!.id;
  assert.deepEqual((await owner.query(`SELECT disposition,audit_event_id::text AS audit
    FROM rockdev.mergin_echo_dispositions WHERE project_id=$1 AND project_version=$2`,[project,unverifiable])).rows,
  [{disposition:"EXPIRED_UNVERIFIABLE",audit:String(dispositionAudit)}]);
  assert.equal((await owner.query<{last_reconciled_version:string}>(
    "SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1",[project]))
    .rows[0]!.last_reconciled_version,String(unverifiable));
  await owner.query("SAVEPOINT disposition_immutable");
  await assert.rejects(owner.query("UPDATE rockdev.mergin_echo_dispositions SET reason='changed'"),/append-only/);
  await owner.query("ROLLBACK TO SAVEPOINT disposition_immutable");
  await owner.query("SAVEPOINT disposition_gap");
  await assert.rejects(owner.query(`SELECT rockdev.record_mergin_echo_dispositions($1,$2,$3::jsonb,'gap',$4,'native-v6-gate')`,
    [project,unverifiable+2,JSON.stringify([{version:unverifiable+2,disposition:"EXPIRED_UNVERIFIABLE",evidence:{}}]),
      "a".repeat(64)]),/cover exactly/);
  await owner.query("ROLLBACK TO SAVEPOINT disposition_gap");
  report={passed:true,nativeProjectId:empty.id,nativeVersion:expectedVersion,mutationId,
    receipt:ledger.native_receipt,markerSha256:ledger.marker_sha256,
    structuralProjectionSteps:structural,duplicateFieldEdits:0,echoIntakeCount:1,
    batch:{nativeVersion:batchVersion,entries:batchRows.entries}};
});
await writeFile(reportPath,JSON.stringify(report,null,2)+"\n",{flag:"wx",mode:0o600});
process.stdout.write(JSON.stringify({passed:true,nativeVersion:report.nativeVersion,
  duplicateFieldEdits:0,echoIntakeCount:1})+"\n");
