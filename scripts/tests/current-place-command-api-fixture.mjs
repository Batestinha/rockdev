import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { AccessService } from "../../services/api/src/access-service.ts";
import { PlatformRockdevAuthorizationError } from "../../services/api/src/platform-rockdev-authorization-provider.ts";
import { RockdevPlaceCommandService } from "../../services/api/src/rockdev/place-command-service.ts";
import { RockdevPlaceService } from "../../services/api/src/rockdev/place-service.ts";
import { RockdevMapPackService } from "../../services/api/src/rockdev/map-pack-service.ts";
import currentMapDeployment from "./current-geospatial-fixture.json" with { type: "json" };
import { createServer } from "../../services/api/src/server.ts";
import { DrawpileExternalAuthService, DrawpileTokenSigner } from "../../services/api/src/drawpile-auth-service.ts";
import { canonicalJson, RockdevPlaceLifecycleSchema } from "../../packages/contracts/src/index.ts";

const point = {type:"Point",coordinates:[-9,38]};
const moved = {type:"Point",coordinates:[-9.01,38]};
const polygon = {type:"Polygon",coordinates:[[[-9.1,37.9],[-8.9,37.9],[-8.9,38.1],[-9.1,38.1],[-9.1,37.9]]]};
const hash = (value)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const poolFor = (client)=>({
  query:(...args)=>client.query(...args),
  connect:async()=>({query:(...args)=>client.query(...args),release(){}}),
});

/** Actual API, AccessService and SQL runtime grants; every identity/provider is a local fixture. */
export async function verifyPlaceCommandApi(owner, fixture, checks, connect, {schemaAvailable=true,assignmentsOnly=false}={}) {
  const api = await connect(); await api.query("SET ROLE rockdev_api");
  const pool = poolFor(api);
  if (schemaAvailable && (await owner.query(
    "SELECT 1 FROM rockdev.schema_migrations WHERE version='058_optional_map_geology.sql'",
  )).rowCount === 1) {
    const catalog = structuredClone(currentMapDeployment.catalog);
    catalog.sources = catalog.sources.filter(source => source.role !== "GEOLOGY_OVERLAY");
    const packs = new RockdevMapPackService(pool, catalog);
    const request = { requestId: randomUUID(), catalogVersion: catalog.catalogVersion,
      imagerySourceId: "arrabida-ortofotos-2025" };
    const created = await packs.createV2(fixture.actor, request);
    assert.equal(created.pack.state, "QUEUED");
    assert.equal(created.pack.geologySourceId, undefined);
    assert.equal((await packs.createV2(fixture.actor, request)).replayed, true);
    assert.deepEqual(await packs.readV2(fixture.actor, created.pack.packId), created.pack);
    await assert.rejects(packs.createV2(fixture.actor, { ...request, requestId: randomUUID(),
      geologySourceId: "arrabida-lneg-cgp50k-38b" }), error => error.code === "geology_source_not_found");
    const row = (await owner.query(`SELECT request.geology_source_id, work.payload
      FROM rockdev.map_pack_requests_v2 request JOIN rockdev.map_pack_outbox_work_v2 work
      ON work.pack_id=request.id WHERE request.id=$1`, [created.pack.packId])).rows[0];
    assert.equal(row.geology_source_id, null);
    assert.equal(row.payload.geology, undefined);
    await assert.rejects(owner.query(`INSERT INTO rockdev.map_pack_requests_v2
      (id,request_id,actor_user_id,catalog_version,imagery_source_id,imagery_source_version,
       imagery_sha256,imagery_byte_size,geology_source_id,bounds,request_sha256)
      SELECT $1,$2,actor_user_id,catalog_version,imagery_source_id,imagery_source_version,
       imagery_sha256,imagery_byte_size,'partial-geology',bounds,request_sha256
      FROM rockdev.map_pack_requests_v2 WHERE id=$3`, [randomUUID(),randomUUID(),created.pack.packId]),
    error => error.code === "23514");
    checks.push("current imagery-only portable request, retained retry and partial-geology SQL rejection");
  }
  const permissions = new Set(["rockdev.view","rockdev.curate","rockdev.location.transition","rockdev.boulder.add","rockdev.location.create","rockdev.admin"]);
  const decisions=[];
  const access = new AccessService({async authorize(input) {
    decisions.push({permission:input.permissionKey,path:input.path,method:input.method});
    if (!permissions.has(input.permissionKey)) throw new PlatformRockdevAuthorizationError("denied","fixture permission revoked","EXPLICIT_DENY");
    const token=input.credential.authorization;
    return {topomareUserId:token?.endsWith("other")?fixture.otherActor:fixture.actor,displayName:"Isolated actor",
      credentialKind:input.credential.kind==="BROWSER_SESSION"?"BROWSER_SESSION":token?.endsWith("machine")?"MACHINE_DELEGATION":"BEARER",providerDecisionId:randomUUID(),providerDecisionSha256:"a".repeat(64)};
  }});
  const commands = new RockdevPlaceCommandService(pool,access,{enabled:true});
  const photoReads=[];
  const serverOptions={pool,access,catalogProposals:{async submit(){throw new Error("fixture must not submit to Catalog");}},
    catalogEvidenceToken:"isolated-catalog-token-0000000000000001",
    drawpileExternalAuth:new DrawpileExternalAuthService(pool,new DrawpileTokenSigner(generateKeyPairSync("ed25519").privateKey,"fixture"),{group:"topomare",origin:"https://rockdev.example.test"}),
    rockdevMediaGateway:{async authorizeRead(input) {photoReads.push(input);return {url:`https://media.example.test/v1/objects/${input.sha256}?cap=fixture-ephemeral`,expiresAt:new Date(Date.now()+60_000).toISOString()};}},
    featureFlags:{spatialEpoch:true,dgtAcquisition:false,detectorGeneration:false,lnegExperiment:false,merginPlaceCommands:true}};
  const server=createServer(serverOptions);
  server.log.level="silent";
  let apiError;
  server.addHook("onError",async (_request,_reply,error)=>{apiError=error;});
  const url=(id,suffix="")=>`/v2/rockdev/places/${id}${suffix}`;
  const authorized=(callback,credential="user")=>access.runAuthorized({credential:{kind:"BEARER",authorization:`Bearer fixture-${credential}`},
    method:"POST",path:"/isolated-place-workflow",permissionKey:"rockdev.view"},()=>callback());
  async function http(method,path,payload,status,code,credential="user",targetServer=server) {
    const headers=credential==="browser"?{cookie:"platform_session=isolated-browser",origin:"https://rockdev.example.test","x-topomare-csrf":"isolated-browser-csrf"}
      :{authorization:`Bearer fixture-${credential}`};
    const response=await targetServer.inject({method,url:path,headers,...(payload===undefined?{}:{payload})});
    assert.equal(response.statusCode,status,`${method} ${path}: ${response.body}${response.statusCode>=500 ? `; ${apiError?.stack??""}` : ""}`);
    assert.equal(response.headers["cache-control"],"no-store");
    const body=response.json(); if(code) assert.equal(body.error,code); return body;
  }
  const version=Number((await owner.query("SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1",[fixture.project])).rows[0].last_reconciled_version);
  const request=(fields={})=>({mutationId:randomUUID(),expectedAggregateRevision:1,expectedGeometryRevision:1,
    expectedSourceProjectVersion:version,reason:"Verified isolated field correction",...fields});
  async function seed(source="MERGIN",lifecycle="SCOUTED") {
    const result={region:randomUUID(),area:randomUUID(),sector:randomUUID(),boulder:randomUUID()};
    for(const [key,kind,parent,depth] of [["region","REGION",null,0],["area","AREA",result.region,1],["sector","SECTOR",result.area,2]]) {
      await owner.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,
        footprint_mode,source_kind,source_project_id,source_feature_id,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,ST_GeomFromGeoJSON($7),ST_GeomFromGeoJSON($8),'CURATED',$9,$10,$11,$12)`,
        [result[key],kind,parent,depth,`API fixture ${kind}`,"SCOUTED",point,polygon,source,source==="MERGIN"?fixture.project:null,
          source==="MERGIN"?randomUUID():null,fixture.actor]);
    }
    await owner.query(`INSERT INTO rockdev.boulders(id,name,source_feature_id,current_source_version,created_by,
      source_project_id,source_kind,place_epoch,parent_place_id,location,position_source,creation_origin)
      VALUES ($1,'API fixture Boulder',$2,$3,$4,$5,$6::text::rockdev.boulder_source_kind,2,$7,ST_GeomFromGeoJSON($8),$9,$6::text)`,
      [result.boulder,source==="MERGIN"?randomUUID():null,source==="MERGIN"?version:null,fixture.actor,
        source==="MERGIN"?fixture.project:null,source,result.sector,point,source==="MERGIN"?"MERGIN":"MANUAL"]);
    if(lifecycle!=="SCOUTED") await owner.query("UPDATE rockdev.development_place_containers SET lifecycle=$2,aggregate_revision=aggregate_revision+1 WHERE id=ANY($1::uuid[])",
      [[result.region,result.area,result.sector],lifecycle]);
    return result;
  }
  async function fail(commandId) {
    await owner.query("BEGIN");
    try {
      await owner.query("SET LOCAL ROLE rockdev_mergin_worker");
      await owner.query(`INSERT INTO rockdev.place_mergin_command_events(id,command_id,revision,previous_event_id,status,actor_service,
        failure_code,detail,detail_sha256) SELECT $1,$2,revision+1,id,'failed','mergin-command-publisher','isolated_fixture_complete',
        '{}',rockdev.canonical_json_sha256('{}') FROM rockdev.current_place_mergin_command_status WHERE command_id=$2`,[randomUUID(),commandId]);
      await owner.query("COMMIT");
    } catch(error){await owner.query("ROLLBACK");throw error;}
  }
  async function commandInvariant(id,before,command) {
    assert.equal(command.status,"queued"); assert.equal(command.statusRevision,1);
    assert.deepEqual(command.actor,{kind:"PLATFORM_USER",subject:fixture.actor});
    assert.equal(command.requestSha256,hash(command.request));
    assert.deepEqual((await http("GET",url(id),undefined,200)).place,before);
    const detail=(await owner.query("SELECT detail,detail_sha256 FROM rockdev.place_action_details WHERE mergin_command_id=$1",[command.commandId])).rows[0];
    assert.equal(detail.detail.reason,command.request.reason); assert.equal(detail.detail_sha256,hash(detail.detail));
    for(const [table,column] of [["audit_events","target_id"],["outbox","aggregate_id"]]) {
      assert.equal((await owner.query(`SELECT count(*)::int AS count FROM rockdev.${table} WHERE ${column}=$1`,[command.commandId])).rows[0].count,1);
    }
  }
  try {
    if(!schemaAvailable) {
      const before=await http("GET",url(fixture.region),undefined,200);
      assert.deepEqual(before.capabilities.rename,{transport:"BLOCKED",reason:"command_workflows_unavailable"});
      await http("PATCH",url(fixture.region,"/name"),request({name:"Premature command"}),503,"command_workflows_unavailable");
      await http("GET",url(fixture.region,"/mergin-commands"),undefined,503,"command_workflows_unavailable");
      await http("GET",url(fixture.region,`/mergin-commands/${randomUUID()}`),undefined,503,"command_workflows_unavailable");
      assert.deepEqual((await http("GET",url(fixture.region),undefined,200)).place,before.place);
      checks.push("the new API reads existing places at phase 047 but refuses Mergin commands/status before 048 without falling back to direct canonical writes");
      return;
    }
    const identityPath="/v1/rockdev/drawpile-identities";
    await http("GET",identityPath,undefined,403,"browser_session_required");
    const identityPrefix=randomUUID().slice(0,8);
    const users=[identityPrefix+randomUUID().slice(8),identityPrefix+randomUUID().slice(8)];
    for(const user of users) {
      const created=await http("POST",`${identityPath}/${user}`,{},201,undefined,"browser");
      const recovered=await http("POST",`${identityPath}/${user}`,{},200,undefined,"browser");
      assert.equal(created.userId,user);assert.match(created.alias,/^[a-z0-9_-]{22}$/u);
      assert.deepEqual(recovered,{...created,replayed:true});
    }
    const identityPage=await http("GET",`${identityPath}?q=${identityPrefix}&limit=1`,undefined,200,undefined,"browser");
    const identityNext=await http("GET",`${identityPath}?q=${identityPrefix}&limit=1&beforeUserId=${identityPage.nextUserId}`,undefined,200,undefined,"browser");
    const identities=[...identityPage.identities,...identityNext.identities];
    assert.deepEqual(new Set(identities.map(row=>row.userId)),new Set(users));
    assert.ok(identities.every(row=>row.provisionedByUserId===fixture.actor&&/^[0-9]+$/u.test(row.provisioningAuditEventId)));
    for(const row of identities) {
      const retained=(await owner.query("SELECT actor_user_id,detail FROM rockdev.audit_events WHERE id=$1",[row.provisioningAuditEventId])).rows[0];
      assert.equal(retained.actor_user_id,fixture.actor);assert.equal(retained.detail.alias,row.alias);
    }
    assert.deepEqual((await http("GET",`${identityPath}?q=${identities[0].alias}`,undefined,200,undefined,"browser")).identities,[identities[0]]);
    await http("GET",`${identityPath}?q=${identities[0].userId}&beforeUserId=${identities[1].userId}`,undefined,400,"invalid_request","browser");
    await http("GET",`${identityPath}?limit=101`,undefined,400,undefined,"browser");
    await http("POST",`${identityPath}/${randomUUID()}`,{actorUserId:fixture.otherActor},400,undefined,"browser");
    permissions.delete("rockdev.admin");
    await http("GET",identityPath,undefined,403,undefined,"browser");
    await http("POST",`${identityPath}/${users[0]}`,{},403,undefined,"browser");
    permissions.add("rockdev.admin");
    const auditCount=(await owner.query("SELECT count(*)::int AS count FROM rockdev.audit_events WHERE action='drawpile.identity.provisioned' AND target_id=ANY($1::text[])",[users])).rows[0].count;
    assert.equal(auditCount,2);assert.doesNotMatch(JSON.stringify(identities),/token|secret|privateKey|credential/iu);
    assert.ok(decisions.filter(row=>row.path.startsWith(identityPath)).every(row=>row.permission==="rockdev.admin"));
    checks.push("Drawpile identity administration requires current browser/admin authority, preserves one permanent alias and provisioning audit through retries, and returns bounded filter-bound history without credentials");
    const archivePath="/v2/rockdev/legacy-archive", archive=fixture.archive;
    const overview=await http("GET",archivePath,undefined,200);
    assert.equal(overview.cutover.siteCount,2); assert.equal(overview.cutover.boulderCount,2);
    assert.ok(overview.detectorRetirement.manifestSha256); assert.ok(overview.clientRetirement.evidenceSha256);
    const page1=await http("GET",`${archivePath}/retirements?limit=2`,undefined,200);
    const page2=await http("GET",`${archivePath}/retirements?limit=2&beforeRetirementId=${page1.nextRetirementId}`,undefined,200);
    const retired=[...page1.retirements,...page2.retirements];
    assert.equal(new Set(retired.map(row=>row.retirementId)).size,4); assert.equal(page2.nextRetirementId,null);
    const site=retired.find(row=>row.kind==="SITE"&&row.siteId===archive.sites[0]);
    const otherSite=retired.find(row=>row.kind==="SITE"&&row.siteId===archive.sites[1]);
    const boulder=retired.find(row=>row.boulderId===archive.boulders[0]);
    assert.deepEqual(await http("GET",`${archivePath}/retirements/${site.retirementId}`,undefined,200),site);
    assert.equal(site.snapshot.potential,2); assert.ok(site.snapshot.archivedAt); assert.equal(boulder.snapshot.state,null);
    const stored=(await owner.query("SELECT aggregate_snapshot,aggregate_sha256 FROM rockdev.legacy_place_retirement_ledger WHERE id=$1",[site.retirementId])).rows[0];
    assert.equal(hash(stored.aggregate_snapshot),site.aggregateSha256);
    assert.deepEqual((await http("GET",`${archivePath}/retirements?q=Retired%20Site%200&kind=SITE`,undefined,200)).retirements,[site]);
    await http("GET",`${archivePath}/retirements?kind=BOULDER&beforeRetirementId=${site.retirementId}`,undefined,400,"invalid_cursor");
    await http("GET",`${archivePath}/retirements/${randomUUID()}`,undefined,404,"retirement_not_found");
    await http("GET",`${archivePath}/retirements?limit=101`,undefined,400);
    const evidence={};
    for(const category of ["TIMELINE","MERGIN","MEDIA","TOPO","DRAWPILE","PROMOTION","DETECTOR","AUDIT","OUTBOX"]) {
      evidence[category]=await http("GET",`${archivePath}/evidence?category=${category}&retirementId=${site.retirementId}`,undefined,200);
      const all=await http("GET",`${archivePath}/evidence?category=${category}`,undefined,200);
      for(const response of [evidence[category],all]) {
        assert.doesNotMatch(JSON.stringify(response),/archive-private-evidence-must-not-leave|secret:\/\/|objectKey|object_key|claim_token|cap=|bootstrapContract/u);
        assert.ok(response.records.every(row=>row.key===`${row.kind}:${row.id}`));
      }
      if(category==="DETECTOR") {
        assert.equal(all.records.filter(row=>row.kind==="DETECTOR_REVIEW_V4").length,2);
        assert.ok(all.records.some(row=>row.kind==="DETECTOR_RUN"&&row.id===archive.detectorRun&&row.fields.some(field=>field.label==="Model"&&field.value===null)));
        assert.ok(all.records.some(row=>row.fields.some(field=>field.label==="Potential"&&field.value===2)));
      }
      if(category==="AUDIT") assert.ok(all.records.some(row=>row.fields.some(field=>field.value==="rockdev.active_clients.retired")));
    }
    assert.equal(evidence.TIMELINE.records.length,2); assert.equal(evidence.MERGIN.records.length,1);
    assert.equal(evidence.MEDIA.records.length,2); assert.equal(evidence.DRAWPILE.records[0].id,archive.drawing);
    assert.ok(evidence.AUDIT.records.length); assert.ok(evidence.OUTBOX.records.length);
    const timeline=await http("GET",`${archivePath}/evidence?category=TIMELINE&retirementId=${site.retirementId}&limit=1`,undefined,200);
    const continued=await http("GET",`${archivePath}/evidence?category=TIMELINE&retirementId=${site.retirementId}&limit=1&beforeKey=${timeline.nextKey}`,undefined,200);
    assert.equal(continued.records.length,1); assert.notEqual(continued.records[0].key,timeline.records[0].key);
    await http("GET",`${archivePath}/evidence?category=TIMELINE&retirementId=${otherSite.retirementId}&beforeKey=${timeline.nextKey}`,undefined,400,"invalid_cursor");
    await http("GET",`${archivePath}/evidence?category=MEDIA&retirementId=${site.retirementId}&beforeKey=${timeline.nextKey}`,undefined,400,"invalid_cursor");
    checks.push("read-only archive exposes verified retirement snapshots and bounded scoped history across nine provenance categories, preserves historical potential and rejects crossed cursors without disclosing private evidence");
    const photoPath=(retirement,id)=>`${archivePath}/retirements/${retirement}/photos/${id}/read-authorization`;
    const available=archive.photos[0];
    assert.deepEqual(evidence.MEDIA.records.filter(row=>row.photoId!==null).map(row=>row.photoId),[available.id]);
    await http("GET",photoPath(otherSite.retirementId,available.id),undefined,404,"archive_photo_unavailable");
    for(const unavailable of archive.photos.slice(1)) await http("GET",photoPath(site.retirementId,unavailable.id),undefined,404,"archive_photo_unavailable");
    assert.equal(photoReads.length,0);
    const read=await http("GET",photoPath(boulder.retirementId,available.id),undefined,200);
    assert.equal(read.sha256,available.sha256);
    assert.deepEqual(photoReads,[{photoId:available.id,objectKey:available.objectKey,sha256:available.sha256}]);
    const readAudit=(await owner.query("SELECT actor_user_id,detail FROM rockdev.audit_events WHERE action='rockdev.legacy_archive.photo_read_authorized' AND target_id=$1",[available.id])).rows;
    assert.equal(readAudit.length,1);assert.equal(readAudit[0].actor_user_id,fixture.actor);
    assert.equal(readAudit[0].detail.retirementId,boulder.retirementId);assert.doesNotMatch(JSON.stringify(readAudit),/cap=|https:|objectKey/u);
    permissions.delete("rockdev.admin");
    for(const path of [archivePath,`${archivePath}/retirements`,`${archivePath}/retirements/${site.retirementId}`,
      `${archivePath}/evidence?category=MEDIA`,photoPath(site.retirementId,available.id)]) await http("GET",path,undefined,403);
    assert.equal(photoReads.length,1);permissions.add("rockdev.admin");
    assert.equal((await server.inject({method:"GET",url:archivePath})).statusCode,401);
    for(const path of [archivePath,`${archivePath}/retirements/${site.retirementId}`]) assert.equal((await server.inject({method:"POST",url:path,headers:{authorization:"Bearer fixture-user"},payload:{}})).statusCode,404);
    const archivedDecisions=decisions.filter(value=>value.path.startsWith(archivePath));
    assert.ok(archivedDecisions.every(value=>value.permission==="rockdev.admin"&&value.method==="GET"));
    const archiveDisabled=createServer({...serverOptions,featureFlags:{...serverOptions.featureFlags,spatialEpoch:false}});
    archiveDisabled.log.level="silent";
    try { await http("GET",archivePath,undefined,503,"spatial_epoch_disabled","user",archiveDisabled); }
    finally { await archiveDisabled.close(); }
    checks.push("every archive request reauthorizes admin access; protected photo reads bind the selected retirement and exact object digest, deny deleted/crossed objects, and audit without retaining capability URLs");
    const assignedPlaces=await seed();
    const assignmentPath="/v2/rockdev/place-field-assignments";
    const assignmentRequests=Object.values(assignedPlaces).map(placeId=>({assignmentId:randomUUID(),placeId,actorUserId:fixture.actor}));
    const firstAssignment=assignmentRequests[0];
    await http("POST",assignmentPath,{...firstAssignment,actorUserId:fixture.otherActor},503,"account_unavailable");
    await http("POST",assignmentPath,{...firstAssignment,expiresAt:"2020-01-01T00:00:00.000Z"},400,"invalid_assignment_expiry");
    for (const item of assignmentRequests) {
      const created=await http("POST",assignmentPath,item,201);
      assert.equal(created.assignment.placeId,item.placeId);assert.equal(created.assignment.actorUserId,fixture.actor);
      assert.equal((await http("POST",assignmentPath,item,200)).replayed,true);
    }
    await http("POST",assignmentPath,{...firstAssignment,actorUserId:fixture.otherActor},409,"idempotency_conflict");
    const firstPage=await http("GET",`${assignmentPath}?actorUserId=${fixture.actor}&limit=2`,undefined,200);
    const secondPage=await http("GET",`${assignmentPath}?actorUserId=${fixture.actor}&limit=2&beforeAssignmentId=${firstPage.nextAssignmentId}`,undefined,200);
    assert.deepEqual(new Set([...firstPage.assignments,...secondPage.assignments].map(row=>row.assignmentId)),new Set(assignmentRequests.map(row=>row.assignmentId)));
    assert.ok(firstPage.assignments.every(row=>row.status==="ACTIVE"&&row.assignedBy===fixture.actor&&row.revocation===null));
    await http("GET",`${assignmentPath}?placeId=${assignedPlaces.boulder}&beforeAssignmentId=${firstAssignment.assignmentId}`,undefined,400,"invalid_cursor");
    await http("GET",`${assignmentPath}?limit=101`,undefined,400);
    permissions.delete("rockdev.admin");
    await http("GET",assignmentPath,undefined,403);
    await http("POST",assignmentPath,{...firstAssignment,assignmentId:randomUUID()},403);
    permissions.add("rockdev.admin");
    const revokePath=`${assignmentPath}/${firstAssignment.assignmentId}/revoke`, revocation={reason:"Field work reassigned"};
    assert.equal((await http("POST",revokePath,revocation,200)).replayed,false);
    assert.equal((await http("POST",revokePath,revocation,200)).replayed,true);
    await http("POST",revokePath,{reason:"Changed revocation evidence"},409,"idempotency_conflict");
    await owner.query("SELECT rockdev.record_field_project_route($1,$2,'rockdev-field-v2',false,$3,'Isolated assignment recovery')",[randomUUID(),fixture.project,fixture.actor]);
    const recovered=await http("POST",assignmentPath,firstAssignment,200);
    assert.equal(recovered.replayed,true);assert.ok(recovered.assignment.revokedAt);
    await http("POST",assignmentPath,{...firstAssignment,assignmentId:randomUUID()},503,"project_unavailable");
    await owner.query("SELECT rockdev.record_field_project_route($1,$2,'rockdev-field-v2',true,$3,'Resume isolated field work')",[randomUUID(),fixture.project,fixture.actor]);
    const revokedList=await http("GET",`${assignmentPath}?placeId=${assignedPlaces.region}&status=REVOKED`,undefined,200);
    assert.equal(revokedList.assignments[0].revocation.reason,revocation.reason);
    const audit=(await owner.query("SELECT action,actor_user_id,actor_service,detail FROM rockdev.audit_events WHERE target_id=$1 ORDER BY action",[firstAssignment.assignmentId])).rows;
    assert.deepEqual(audit.map(row=>row.action),["rockdev.place_assignment.created","rockdev.place_assignment.revoked"]);
    assert.ok(audit.every(row=>row.actor_user_id===fixture.actor&&row.actor_service===null));
    assert.equal(audit[1].detail.reason,revocation.reason);
    for (const item of assignmentRequests.slice(1)) await http("POST",`${assignmentPath}/${item.assignmentId}/revoke`,revocation,200);
    const expiredId=randomUUID();
    await owner.query(`INSERT INTO rockdev.place_field_assignments_v2(id,container_place_id,project_id,source_feature_id,actor_user_id,assigned_by,assigned_at,expires_at)
      SELECT $1,id,source_project_id,source_feature_id,$2,$2,clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day'
      FROM rockdev.development_place_containers WHERE id=$3`,[expiredId,fixture.actor,assignedPlaces.region]);
    const expiredList=await http("GET",`${assignmentPath}?placeId=${assignedPlaces.region}&status=EXPIRED`,undefined,200);
    assert.deepEqual(expiredList.assignments.map(row=>row.assignmentId),[expiredId]);
    await http("POST",`${assignmentPath}/${expiredId}/revoke`,revocation,200);
    checks.push("assignment administration uses fresh admin authority, current field membership, bounded filtered cursor pages and retained expiry/revocation history; exact create/revoke retries survive project closure and append one authenticated audit each");
    {
    const browse=await seed("DIRECT"),prefix=`browse-${randomUUID()}`;
    await owner.query("UPDATE rockdev.development_place_containers SET name=$2||'-'||kind::text,aggregate_revision=aggregate_revision+1 WHERE id=ANY($1::uuid[])",[[browse.region,browse.area,browse.sector],prefix]);
    await owner.query("UPDATE rockdev.boulders SET name=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1",[browse.boulder,`${prefix}-Ｎｅｅｄｌｅ 100%`]);
    assert.ok((await http("GET","/v2/rockdev/places/children?limit=100",undefined,200)).places.some(row=>row.placeId===browse.region));
    const siblings=await http("GET",`/v2/rockdev/places/children?parentPlaceId=${browse.area}&limit=1`,undefined,200);
    assert.deepEqual(siblings.places.map(row=>row.placeId),[browse.sector]);assert.equal(siblings.places[0].hasChildren,true);
    const first=await http("GET",`/v2/rockdev/places/search?q=${prefix}&limit=2`,undefined,200);
    assert.equal(first.places.length,2);assert.ok(first.nextCursor);
    const second=await http("GET",`/v2/rockdev/places/search?q=${prefix}&limit=2&cursor=${first.nextCursor}`,undefined,200);
    assert.equal(second.places.length,2);assert.equal(second.nextCursor,null);
    assert.equal(new Set([...first.places,...second.places].map(row=>row.placeId)).size,4);
    assert.equal(JSON.stringify(first).includes('"footprint"'),false);
    const exact=await http("GET",`/v2/rockdev/places/search?q=${prefix}-needle%20100%25&kind=BOULDER`,undefined,200);
    assert.deepEqual(exact.places.map(row=>row.placeId),[browse.boulder]);assert.equal(exact.places[0].breadcrumbs.length,3);
    await http("GET",`/v2/rockdev/places/children?parentPlaceId=${browse.region}&cursor=${browse.boulder}`,undefined,409,"invalid_cursor");
    await http("GET","/v2/rockdev/places/search?limit=101",undefined,400);
    await http("GET","/v2/rockdev/places/search?includeArchived=no",undefined,400);
    await owner.query("UPDATE rockdev.development_place_containers SET lifecycle='ARCHIVED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[browse.region]);
    assert.equal((await http("GET",`/v2/rockdev/places/search?q=${prefix}&includeArchived=false`,undefined,200)).places.length,0);
    assert.equal((await http("GET",`/v2/rockdev/places/search?q=${prefix}&includeArchived=true`,undefined,200)).places.length,4);
    await http("GET",`/v2/rockdev/places/children?parentPlaceId=${browse.region}&includeArchived=false`,undefined,404,"place_not_found");
    assert.equal((await http("GET",`/v2/rockdev/places?rootPlaceId=${browse.area}&includeArchived=false&maximumDepth=32`,undefined,200)).places.length,0);
    const viewport="/v2/rockdev/places/viewport?west=-9.1&south=37.9&east=-8.9&north=38.1&zoom=19.79&limit=5000";
    assert.equal((await http("GET",`${viewport}&includeArchived=false`,undefined,200)).places.some(row=>row.placeId===browse.boulder),false);
    assert.equal((await http("GET",`${viewport}&includeArchived=true`,undefined,200)).places.some(row=>row.placeId===browse.boulder),true);
    assert.equal((await http("GET",url(browse.boulder),undefined,200)).place.placeId,browse.boulder);
    permissions.delete("rockdev.view");await http("GET",`/v2/rockdev/places/search?q=${prefix}`,undefined,403);permissions.add("rockdev.view");
    checks.push("current place search and immediate-child pages use compact scoped cursors; literal text, global pagination, ancestor archive visibility, independent detail and fresh authorization pass, including zoomed Boulder exclusion");
    }
    {
      const geometry=await seed("DIRECT");
      const scoped=await http("GET",`/v2/rockdev/places/search?ancestorPlaceId=${geometry.area}&kind=BOULDER`,undefined,200);
      assert.deepEqual(scoped.places.map(row=>row.placeId),[geometry.boulder]);
      await http("GET",`/v2/rockdev/places/search?ancestorPlaceId=${geometry.boulder}`,undefined,404,"place_not_found");
      const crossed={type:"Polygon",coordinates:[[[-9.1,37.9],[-8.9,38.1],[-8.9,37.9],[-9.1,38.1],[-9.1,37.9]]]};
      const regionRequest={mutationId:randomUUID(),name:"Reviewed boundary Region",labelPoint:point,footprint:polygon};
      await http("POST","/v2/rockdev/places/regions",{...regionRequest,footprint:crossed},400,"invalid_geometry");
      const region=await http("POST","/v2/rockdev/places/regions",regionRequest,201);
      assert.equal((await http("POST","/v2/rockdev/places/regions",regionRequest,200)).place.placeId,region.place.placeId);
      permissions.delete("rockdev.admin");await http("POST","/v2/rockdev/places/regions",{...regionRequest,mutationId:randomUUID()},403);permissions.add("rockdev.admin");
      const previewPath="/v2/rockdev/place-geometry-previews";
      const previewRequest={mutationId:randomUUID(),parentPlaceId:geometry.area,expectedParentAggregateRevision:1,
        kind:"SECTOR",name:"Reviewed provisional Sector",basis:{mode:"PROVISIONAL",labelPoint:point,footprint:polygon}};
      await http("POST",previewPath,{...previewRequest,basis:{...previewRequest.basis,labelPoint:{type:"Point",coordinates:[-8,38]}}},400,"invalid_geometry");
      const before=await http("POST",previewPath,previewRequest,201);
      assert.equal(before.requestSha256,hash(previewRequest));
      assert.deepEqual(await http("POST",previewPath,previewRequest,201),before);
      const confirmation={mutationId:randomUUID(),previewId:before.previewId,requestSha256:before.requestSha256};
      const realNow=Date.now;
      try {Date.now=()=>Date.parse(before.expiresAt)+1;await http("POST",`${previewPath}/${before.previewId}/confirmations`,confirmation,409,"preview_expired");}
      finally {Date.now=realNow;}
      await owner.query("UPDATE rockdev.development_place_containers SET aggregate_revision=aggregate_revision+1 WHERE id=$1",[geometry.area]);
      await http("POST",`${previewPath}/${before.previewId}/confirmations`,confirmation,409,"preview_drift");
      const fresh=await http("POST",previewPath,{...previewRequest,mutationId:randomUUID(),expectedParentAggregateRevision:2},201);
      const currentConfirmation={mutationId:randomUUID(),previewId:fresh.previewId,requestSha256:fresh.requestSha256};
      const provisional=await http("POST",`${previewPath}/${fresh.previewId}/confirmations`,currentConfirmation,201);
      assert.equal(provisional.place.footprintMode,"PROVISIONAL");
      try {Date.now=()=>Date.parse(fresh.expiresAt)+1;
        assert.equal((await http("POST",`${previewPath}/${fresh.previewId}/confirmations`,currentConfirmation,200)).place.placeId,provisional.place.placeId);
      } finally {Date.now=realNow;}
      const parent=(await http("GET",url(geometry.area),undefined,200)).place;
      const known=await http("POST",previewPath,{...previewRequest,mutationId:randomUUID(),expectedParentAggregateRevision:parent.aggregateRevision,
        name:"Reviewed known-Boulder Sector",basis:{mode:"KNOWN_BOULDERS",boulderPlaceIds:[geometry.boulder]}},201);
      assert.deepEqual(known.directSiblingSubtreeIds,[geometry.sector]);assert.equal(known.childRevisionBindings.length,2);
      const grouped=await http("POST",`${previewPath}/${known.previewId}/confirmations`,{mutationId:randomUUID(),previewId:known.previewId,requestSha256:known.requestSha256},201);
      assert.equal((await http("GET",url(geometry.sector),undefined,200)).place.parentPlaceId,grouped.place.placeId);
      const boulderRequest={mutationId:randomUUID(),parentPlaceId:grouped.place.placeId,expectedParentAggregateRevision:grouped.place.aggregateRevision,name:"Unlocated field Boulder"};
      const unlocated=await http("POST",url(grouped.place.placeId,"/boulders"),boulderRequest,201);
      assert.equal(unlocated.place.location,null);assert.equal(unlocated.place.positionSource,null);
      assert.equal((await http("POST",url(grouped.place.placeId,"/boulders"),boulderRequest,200)).place.placeId,unlocated.place.placeId);
      const current=(await http("GET",url(grouped.place.placeId),undefined,200)).place;
      const edit={mutationId:randomUUID(),expectedAggregateRevision:current.aggregateRevision,expectedGeometryRevision:current.geometryRevision,
        labelPoint:point,footprint:polygon,reason:"Reviewed descendant coverage"};
      await http("PATCH",url(current.placeId,"/geometry"),{...edit,footprint:crossed},400,"invalid_geometry");
      const edited=await http("PATCH",url(current.placeId,"/geometry"),edit,201);
      assert.equal(edited.place.footprintMode,"CURATED");
      assert.equal((await http("PATCH",url(current.placeId,"/geometry"),edit,200)).place.geometryRevision,edited.place.geometryRevision);
      checks.push("current boundary workflows create Regions, validate polygons/labels, scope Boulder search, retain preview/confirmation replay through expiry, reject parent drift, move reviewed sibling subtrees, create unlocated Boulders and apply reviewed direct geometry under fresh authority");
    }
    if (assignmentsOnly) return;
    const places=await seed();
    const cases=[{id:places.region,method:"PATCH",suffix:"/name",body:request({name:"Native corrected Region"}),operation:"RENAME"},
      {id:places.area,method:"POST",suffix:"/transitions",body:request({lifecycle:"ARCHIVED"}),operation:"LIFECYCLE"},
      {id:places.sector,method:"PATCH",suffix:"/geometry",body:request({labelPoint:moved,footprint:polygon}),operation:"CONTAINER_GEOMETRY"},
      {id:places.boulder,method:"POST",suffix:"/position",body:request({location:moved,positionSource:"GPS",accuracyMetres:4.25,observedAt:"2026-09-11T18:00:00.123Z"}),operation:"BOULDER_POSITION"}];
    for(const item of cases) {
      const before=(await http("GET",url(item.id),undefined,200)).place;
      const result=await http(item.method,url(item.id,item.suffix),item.body,202);
      assert.equal(result.replayed,false); assert.equal(result.command.request.operation,item.operation);
      assert.deepEqual(result.command.request,{...item.body,operation:item.operation});
      await commandInvariant(item.id,before,result.command);
      const replay=await http(item.method,url(item.id,item.suffix),item.body,202);
      assert.equal(replay.replayed,true); assert.deepEqual(replay.command,result.command);
      const changed={...item.body,reason:"Different evidence under the same UUID"};
      await http(item.method,url(item.id,item.suffix),changed,409,"idempotency_conflict");
      await http(item.method,url(item.id,item.suffix),{...item.body,mutationId:randomUUID()},409,"command_pending");
      assert.deepEqual(await http("GET",url(item.id,`/mergin-commands/${result.command.commandId}`),undefined,200),result.command);
      await http("GET",url(item.id===places.region?places.area:places.region,`/mergin-commands/${result.command.commandId}`),undefined,404,"command_not_found");
      const detail=await http("GET",url(item.id),undefined,200);
      const capability=detail.capabilities[{RENAME:"rename",LIFECYCLE:"lifecycle",CONTAINER_GEOMETRY:"geometry",BOULDER_POSITION:"position"}[item.operation]];
      assert.deepEqual(capability,{transport:"BLOCKED",reason:"command_pending",pendingCommandId:result.command.commandId});
      await fail(result.command.commandId);
      assert.equal((await http("GET",url(item.id,`/mergin-commands/${result.command.commandId}`),undefined,200)).status,"failed");
    }
    checks.push("actual HTTP mutations return 202 for all four Mergin operations, retain GPS/reason/actor/digests and atomic audit/outbox/detail, preserve canonical places and expose current status");

    const paused=createServer({...serverOptions,featureFlags:{...serverOptions.featureFlags,merginPlaceCommands:false}});
    paused.log.level="silent";
    try {
      const item=cases[0];
      const before=await http("GET",url(item.id),undefined,200);
      const pausedDetail=await http("GET",url(item.id),undefined,200,undefined,"user",paused);
      assert.deepEqual(pausedDetail.capabilities.rename,{transport:"BLOCKED",reason:"command_workflows_unavailable"});
      await http(item.method,url(item.id,item.suffix),{...item.body,mutationId:randomUUID()},503,"command_workflows_unavailable","user",paused);
      const replay=await http(item.method,url(item.id,item.suffix),item.body,202,undefined,"user",paused);
      assert.equal(replay.replayed,true);
      assert.equal(replay.command.status,"failed");
      await http(item.method,url(item.id,item.suffix),{...item.body,name:"Crossed paused retry"},409,"idempotency_conflict","user",paused);
      assert.deepEqual(await http("GET",url(item.id,`/mergin-commands/${replay.command.commandId}`),undefined,200,undefined,"user",paused),replay.command);
      assert.ok((await http("GET",url(item.id,"/mergin-commands"),undefined,200,undefined,"user",paused)).commands.some(c=>c.commandId===replay.command.commandId));
      assert.deepEqual((await http("GET",url(item.id),undefined,200)).place,before.place);
    } finally {await paused.close();}
    checks.push("disabled command admission advertises BLOCKED and rejects new work while retaining history, exact retry receipts and conflicting-retry rejection");

    const noChange=await http("GET",url(places.area),undefined,200);
    await http("POST",url(places.area,"/transitions"),request({lifecycle:noChange.place.lifecycle}),409,"no_change");
    await http("PATCH",url(places.region,"/name"),request({name:"API fixture REGION"}),409,"no_change");
    await http("PATCH",url(places.region,"/name"),request({name:"Stale",expectedAggregateRevision:2}),409,"revision_conflict");
    await http("PATCH",url(places.region,"/name"),request({name:"Stale",expectedGeometryRevision:2}),409,"revision_conflict");
    await http("PATCH",url(places.region,"/name"),request({name:"Stale",expectedSourceProjectVersion:version+1}),409,"mergin_source_unavailable");
    await http("PATCH",url(places.region,"/name"),{mutationId:randomUUID(),expectedAggregateRevision:1,name:"Missing source revision"},400,"command_preconditions_required");
    await http("POST",url(places.boulder,"/transitions"),request({lifecycle:"ARCHIVED"}),400,"invalid_place_kind");
    await http("PATCH",url(places.region,"/geometry"),request({labelPoint:{type:"Point",coordinates:[-8,38]},footprint:polygon}),400,"invalid_geometry");
    await http("PATCH",url(places.region,"/geometry"),request({labelPoint:point,footprint:{type:"Polygon",coordinates:[[[-9.1,37.9],[-8.9,38.1],[-8.9,37.9],[-9.1,38.1],[-9.1,37.9]]]}}),400,"invalid_geometry");
    await http("PATCH",url(places.region,"/name"),{...request({name:"Forged actor"}),actor:{kind:"PLATFORM_USER",subject:fixture.otherActor}},400,"invalid_request");
    await http("PATCH",url(places.region,"/name"),request({name:"Machine command"}),403,"permission_denied","machine");
    await http("PATCH",url(places.region,"/name"),request({name:"Unregistered actor"}),409,"mergin_source_unavailable","other");
    await assert.rejects(authorized(()=>commands.queue(fixture.otherActor,places.region,{...request({name:"Forged callback"}),operation:"RENAME"})),error=>error.code==="permission_denied");
    for(const invalid of [{accuracyMetres:-1},{observedAt:"infinity"},{observedAt:null}]) {
      await http("POST",url(places.boulder,"/position"),request({location:moved,positionSource:"GPS",...invalid}),400,"invalid_request");
    }
    checks.push("API rejects stale revisions/source, missing command preconditions, wrong kinds, invalid/non-covering geometry, machine or forged actors, absent membership and invalid GPS metadata");

    permissions.delete("rockdev.curate");
    assert.equal((await http("GET",url(places.region),undefined,200)).capabilities.rename.reason,"mergin_assignment_required");
    await http("PATCH",url(places.region,"/name"),request({name:"No assignment"}),403,"mergin_assignment_required");
    await http("POST",url(places.boulder,"/position"),request({location:moved,positionSource:"MANUAL"}),403,"relocation_requires_curator");
    const feature=(await owner.query("SELECT source_feature_id FROM rockdev.development_place_containers WHERE id=$1",[places.region])).rows[0].source_feature_id;
    const expired=randomUUID();
    await owner.query(`INSERT INTO rockdev.place_field_assignments_v2(id,container_place_id,project_id,source_feature_id,actor_user_id,assigned_by,assigned_at,expires_at)
      VALUES ($1,$2,$3,$4,$5,$5,clock_timestamp()-interval '2 hours',clock_timestamp()-interval '1 hour')`,[expired,places.region,fixture.project,feature,fixture.actor]);
    assert.equal((await http("GET",url(places.region),undefined,200)).capabilities.rename.reason,"mergin_assignment_required");
    await owner.query("UPDATE rockdev.place_field_assignments_v2 SET revoked_at=clock_timestamp(),revoked_by=$2,revocation_reason='Expired fixture' WHERE id=$1",[expired,fixture.actor]);
    const assignment=randomUUID();
    await owner.query(`INSERT INTO rockdev.place_field_assignments_v2(id,container_place_id,project_id,source_feature_id,actor_user_id,assigned_by)
      VALUES ($1,$2,$3,$4,$5,$5)`,[assignment,places.region,fixture.project,feature,fixture.actor]);
    assert.equal((await http("GET",url(places.region),undefined,200)).capabilities.rename.transport,"MERGIN_COMMAND");
    const assigned=await http("PATCH",url(places.region,"/name"),request({name:"Assigned correction"}),202); await fail(assigned.command.commandId);
    await owner.query("UPDATE rockdev.place_field_assignments_v2 SET revoked_at=clock_timestamp(),revoked_by=$2,revocation_reason='Revoked fixture' WHERE id=$1",[assignment,fixture.actor]);
    await http("PATCH",url(places.region,"/name"),request({name:"Revoked assignment"}),403,"mergin_assignment_required");
    permissions.add("rockdev.curate"); permissions.delete("rockdev.view");
    await http("GET",url(places.region),undefined,403,"permission_denied");
    await http("GET",url(places.region,"/mergin-commands"),undefined,403,"permission_denied");
    permissions.add("rockdev.view");
    checks.push("fresh Platform decisions and exact live assignments control capabilities/admission; expired or revoked assignments and viewer revocation are enforced on the next request");

    const list=await http("GET",url(places.region,"/mergin-commands?limit=1"),undefined,200);
    assert.equal(list.commands.length,1); assert.ok(list.nextCursor);
    const next=await http("GET",url(places.region,`/mergin-commands?limit=1&cursor=${list.nextCursor}`),undefined,200);
    assert.equal(next.commands.length,1); assert.notEqual(next.commands[0].commandId,list.commands[0].commandId); assert.equal(next.nextCursor,null);
    await http("GET",url(places.area,`/mergin-commands?cursor=${list.nextCursor}`),undefined,400,"invalid_cursor");
    await http("GET",url(places.region,"/mergin-commands?cursor=bad"),undefined,400,"invalid_cursor");
    await http("GET",url(places.region,"/mergin-commands?limit=101"),undefined,400,"invalid_request");
    checks.push("no-store detail/status/list routes use bounded keyset pages and reject malformed or cross-place cursors");

    const direct=await seed("DIRECT");
    const directBefore=(await http("GET",url(direct.region),undefined,200)).place;
    const directName={mutationId:randomUUID(),expectedAggregateRevision:1,name:"Direct corrected Region",reason:"Direct reason retained"};
    const renamed=await http("PATCH",url(direct.region,"/name"),directName,201);
    assert.equal(renamed.place.name,directName.name); assert.equal(renamed.place.aggregateRevision,2);
    assert.equal((await http("PATCH",url(direct.region,"/name"),directName,200)).replayed,true);
    assert.notDeepEqual(renamed.place,directBefore);
    const positioned=await http("POST",url(direct.boulder,"/position"),{mutationId:randomUUID(),expectedAggregateRevision:1,
      expectedGeometryRevision:1,location:moved,positionSource:"MANUAL",reason:"Direct position retained"},201);
    assert.deepEqual(positioned.place.location,moved);
    const geometry=await http("PATCH",url(direct.sector,"/geometry"),{mutationId:randomUUID(),expectedAggregateRevision:1,
      expectedGeometryRevision:1,labelPoint:moved,footprint:polygon,reason:"Direct geometry retained"},201);
    assert.deepEqual(geometry.place.labelPoint,moved);
    for(const target of [direct.region,direct.area,direct.sector]) for(const from of RockdevPlaceLifecycleSchema.options) {
      const current=(await http("GET",url(target),undefined,200)).place;
      if(current.lifecycle!==from) await http("POST",url(target,"/transitions"),{mutationId:randomUUID(),expectedAggregateRevision:current.aggregateRevision,lifecycle:from,reason:"Prepare lifecycle case"},201);
      for(const to of RockdevPlaceLifecycleSchema.options) {
        const before=(await http("GET",url(target),undefined,200)).place;
        if(before.lifecycle!==from) await http("POST",url(target,"/transitions"),{mutationId:randomUUID(),expectedAggregateRevision:before.aggregateRevision,lifecycle:from,reason:"Restore lifecycle case"},201);
        const ready=(await http("GET",url(target),undefined,200)).place;
        const body={mutationId:randomUUID(),expectedAggregateRevision:ready.aggregateRevision,lifecycle:to,reason:`Lifecycle ${from} to ${to}`};
        const changed=await http("POST",url(target,"/transitions"),body,from===to?409:201,from===to?"no_change":undefined);
        if(from!==to) {
          assert.equal(changed.place.lifecycle,to);
          if(target===direct.sector) assert.equal((await http("GET",url(direct.boulder),undefined,200)).place.lifecycle,to);
        }
      }
    }
    const details=(await owner.query("SELECT detail,detail_sha256 FROM rockdev.place_action_details WHERE detail->>'placeId'=ANY($1::text[])",[Object.values(direct)])).rows;
    assert.ok(details.length>=93);
    for(const item of details) {assert.equal(item.detail_sha256,hash(item.detail));assert.equal(item.detail.afterAggregateRevision,item.detail.beforeAggregateRevision+1);}
    for(const source of ["PLACE","BOULDER","CORRECTION"]) assert.ok(details.some(item=>item.detail.actionSource===source));
    checks.push("direct rename/position/geometry apply synchronously with retained action details; all 90 distinct transitions across Region/Area/Sector work, 18 no-ops fail and Boulders inherit their Sector state");

    const archived=await seed("MERGIN","ARCHIVED");
    const archivedDetail=await http("GET",url(archived.sector),undefined,200);
    assert.equal(archivedDetail.capabilities.geometry.reason,"blocked_ancestor");
    assert.equal(archivedDetail.capabilities.lifecycle.transport,"MERGIN_COMMAND");
    const restore=await http("POST",url(archived.sector,"/transitions"),request({lifecycle:"SCOUTED",expectedAggregateRevision:archivedDetail.place.aggregateRevision}),202); await fail(restore.command.commandId);
    for(const target of [places.region,places.boulder]) {
      let changed=false;
      const racingPool={...pool,async query(sql,args) {
        const result=await pool.query(sql,args);
        if(!changed&&sql.includes("UNION ALL")&&sql.includes("source_kind AS origin")) {
          changed=true; return {...result,rows:result.rows.map(row=>({...row,source_kind:"DIRECT",origin:"DIRECT"}))};
        }
        return result;
      }};
      const service=new RockdevPlaceService(racingPool,access);
      const input=target===places.boulder?request({location:moved,positionSource:"MANUAL"}):request({lifecycle:"ARCHIVED"});
      await assert.rejects(authorized(()=>target===places.boulder?service.positionBoulder(fixture.actor,target,input):service.transition(fixture.actor,target,input)),error=>error.code==="revision_conflict");
      assert.equal(changed,true);
    }
    checks.push("Mergin restoration is available under archived ancestry; locked source checks reject direct writes after source-dispatch drift for both containers and Boulders");

    const rollbackPlace=(await seed()).sector;
    let rolledBackCommand;
    const failingPool={...pool,async connect(){return {async query(sql,args) {
      if(sql.includes("INSERT INTO rockdev.place_mergin_commands")) rolledBackCommand=args[0];
      if(sql.includes("INSERT INTO rockdev.place_action_details")) throw new Error("isolated action detail write failure");
      return api.query(sql,args);
    },release(){}};}};
    const failingCommands=new RockdevPlaceCommandService(failingPool,access,{enabled:true});
    await assert.rejects(authorized(()=>failingCommands.queue(fixture.actor,rollbackPlace,{...request({name:"Atomic admission"}),operation:"RENAME"})),/isolated action detail write failure/u);
    assert.ok(rolledBackCommand);
    for(const [table,column] of [["place_mergin_commands","id"],["place_mergin_command_events","command_id"],["audit_events","target_id"],["outbox","aggregate_id"]]) {
      assert.equal((await owner.query(`SELECT count(*)::int AS count FROM rockdev.${table} WHERE ${column}=$1`,[rolledBackCommand])).rows[0].count,0);
    }
    assert.equal((await http("GET",url(rollbackPlace),undefined,200)).place.name,"API fixture SECTOR");
    checks.push("an action-detail write failure rolls back the command, queued event, audit and outbox together without changing the canonical place");

    const concurrentPlace=(await seed()).sector;
    const first=await connect(),second=await connect(); await first.query("SET ROLE rockdev_api");await second.query("SET ROLE rockdev_api");
    const firstService=new RockdevPlaceCommandService(poolFor(first),access,{enabled:true}),secondService=new RockdevPlaceCommandService(poolFor(second),access,{enabled:true});
    const same={...request({name:"One concurrent mutation"}),operation:"RENAME"};
    const results=await Promise.all([authorized(()=>firstService.queue(fixture.actor,concurrentPlace,same)),authorized(()=>secondService.queue(fixture.actor,concurrentPlace,same))]);
    assert.equal(results[0].command.commandId,results[1].command.commandId);
    assert.deepEqual(results.map(item=>item.replayed).sort(),[false,true]);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.place_action_details WHERE mergin_command_id=$1",[results[0].command.commandId])).rows[0].count,1);
    assert.ok(decisions.some(item=>item.method==="PATCH"&&item.permission==="rockdev.curate"&&item.path.endsWith("/name")));
    checks.push("two actual API connections serialize a repeated mutation into one command and one detail, with a replay response for the other request");
  } finally {await server.close();}
}
