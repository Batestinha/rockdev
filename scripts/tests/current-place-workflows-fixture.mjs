import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RockdevOperationalDetectorService } from "../../services/api/src/rockdev/operational-detector-service.ts";
import { RockdevDetectorGenerationService } from "../../services/api/src/rockdev/detector-generation-service.ts";
import { prepareDetectorSourceSeed } from "../prepare-detector-source-seed.ts";
import { seedDetectorArtifacts } from "../../ops/detector-seed/seed-artifacts.mjs";
import { exactSourceEvidence, workerReceiptExists, validateDetectorRolloutStage } from "../validate-detector-rollout.ts";
import { RockdevLegacyArchiveService } from "../../services/api/src/rockdev/legacy-archive-service.ts";
import { RockdevLnegShadowService } from "../../services/api/src/rockdev/lneg-shadow-service.ts";
import { buildCurrentLnegPublication } from "../../services/api/src/rockdev/lneg-current-publication.ts";
import { RockdevDetectorReleaseService } from "../../services/api/src/rockdev/detector-release-service.ts";
import { RockdevDetectorAdministrationService } from "../../services/api/src/rockdev/detector-administration-service.ts";
import { CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION, canonicalJson } from "../../packages/contracts/src/index.ts";
import { prepareActiveMerginLedgerFixture, finalizeMerginLedgerFixture } from "../../services/api/test/mergin-provisioning-ledger-fixture.ts";
import { applyPlaceCommand, placeCommandMarkerBytes, validatePlaceCommandPublication } from "../../services/api/src/rockdev/mergin-place-command-transport.ts";
import { geoPackagePoint } from "../../services/api/src/rockdev/mergin-offline-publisher.ts";

const hash = (value) => createHash("sha256").update(typeof value === "string" ? value : canonicalJson(value)).digest("hex");
const point = { type: "Point", coordinates: [-9,38] };
const polygon = { type: "Polygon", coordinates: [[[-9.1,37.9],[-8.9,37.9],[-8.9,38.1],[-9.1,38.1],[-9.1,37.9]]] };
const now = "2026-09-11T18:00:00.000Z";
const fake = hash("current-place-workflow-isolated-fixture");
const poolFor = (client) => ({ query: (...args) => client.query(...args), connect: async () => ({ query: (...args) => client.query(...args), release() {} }) });

export async function seedHistoricalEvidence(client) {
  const fixture = { actor: randomUUID(), otherActor: randomUUID(), project: "rockdev-field-v2", upstream: randomUUID(),
    region: randomUUID(), area: randomUUID(), sector: randomUUID(), boulder: randomUUID(), action: randomUUID(),
    candidates: [], photos: [], reviews: [] };
  const { actor, otherActor, project } = fixture;
  fixture.username = `tm-${actor.replaceAll("-", "")}`;
  await client.query("SET ROLE rockdev_operator");
  const ledger = await prepareActiveMerginLedgerFixture(poolFor(client), {
    providerNamespace: "workflow-test", workspaceName: "topomare", actorUserId: actor,
    accounts: [{ userId: actor, upstreamUserId: 101, credentialSecretRef: "secret://workflow-test/account" }],
    projects: [{ projectId: project, upstreamProjectId: fixture.upstream, projectPath: "topomare/rockdev-field-v2",
      fieldSchemaVersion: "rockdev-field-v2", creatorUpstreamUserId: 101, memberships: [{ userId: actor, upstreamUserId: 101, role: "writer" }] }],
  });
  await client.query("SELECT rockdev.apply_mergin_account_projection($1,'workflow-test',101,'secret://workflow-test/account',$1,$2)", [actor,ledger.accountCreateOperations.get(actor)]);
  await client.query("SELECT rockdev.register_mergin_project($1,'workflow-test',$2,'topomare/rockdev-field-v2','rockdev-field-v2',$3,$4,false)",
    [project,fixture.upstream,actor,ledger.projectCreateOperations.get(project)]);
  await client.query("SELECT rockdev.apply_mergin_project_membership($1,$2,101,'writer',$2,$3)", [project,actor,ledger.membershipGrantOperations.get(`${project}:${actor}`)]);
  await client.query("SELECT rockdev.activate_mergin_project($1,$2)", [project,actor]);
  await finalizeMerginLedgerFixture(poolFor(client), ledger.runId, actor);
  await client.query("SELECT rockdev.record_field_project_route($1,$2,'rockdev-field-v2',true,$3,'Isolated workflow fixture')", [randomUUID(),project,actor]);
  await client.query("RESET ROLE");
  const payload = { schemaVersion: 1, provenanceKind: "MERGIN_NATIVE_EMPTY_V0", providerNamespace: "workflow-test",
    upstreamProjectId: fixture.upstream, projectPath: "topomare/rockdev-field-v2", projectVersion: 0,
    versionManifestSha256: fake, merginAuthor: fixture.username, changes: [] };
  await client.query("BEGIN");
  await client.query(`INSERT INTO rockdev.intake_batches(project_id,project_version,field_schema_version,changeset_sha256,
    version_manifest_sha256,mergin_author,actor_user_id,payload,outcome,provenance_kind,change_count,applied_count,quarantined_count)
    VALUES ($1,0,'rockdev-field-v2',$2,$3,$4,$5,$6,'APPLIED','MERGIN_NATIVE_EMPTY_V0',0,0,0)`,
    [project,hash(payload),fake,fixture.username,actor,payload]);
  await client.query("UPDATE rockdev.intake_batches SET finalized_at=clock_timestamp() WHERE project_id=$1 AND project_version=0",[project]);
  await client.query("COMMIT");
  // Minimal populated retirement history, using the pre-cutover schema already
  // exercised by this harness. No external provider or new fixture framework.
  fixture.archive={sites:[randomUUID(),randomUUID()],boulders:[randomUUID(),randomUUID()],photos:[]};
  const history=fixture.archive;
  for(let index=0;index<2;index++) {
    await client.query(`INSERT INTO rockdev.development_sites(id,name,location,current_state,current_state_version,current_potential,
      source_kind,source_project_id,source_feature_id,current_source_version,created_by)
      VALUES ($1,$2,ST_GeomFromGeoJSON($3),'SCOUTED',1,2,'MERGIN',$4,$5,0,$6)`,
      [history.sites[index],`Retired Site ${index}`,point,project,randomUUID(),actor]);
    await client.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,source_project_id,source_feature_id,current_source_version,created_by)
      VALUES ($1,$2,$3,'MERGIN',$4,$5,0,$6)`,[history.boulders[index],history.sites[index],`Retired Boulder ${index}`,project,randomUUID(),actor]);
  }
  const historicalPayload={schemaVersion:1,privateFixtureSentinel:"archive-private-evidence-must-not-leave"};
  const batch=(await client.query("SELECT id FROM rockdev.intake_batches WHERE project_id=$1 AND project_version=0",[project])).rows[0].id;
  await client.query(`INSERT INTO rockdev.site_state_events(site_id,event_version,to_state,potential,actor_user_id,intake_batch_id,occurred_at)
    VALUES ($1,1,'SCOUTED',2,$2,$3,$4)`,[history.sites[0],actor,batch,now]);
  await client.query(`INSERT INTO rockdev.scouting_visits(site_id,potential,notes,visited_by,visited_at,source_feature_id,source_version,source_project_id,intake_batch_id)
    VALUES ($1,2,'Retained visit',$2,$3,$4,0,$5,$6)`,[history.sites[0],actor,now,randomUUID(),project,batch]);
  await client.query(`INSERT INTO rockdev.accepted_events(intake_batch_id,entity_type,entity_id,event_type,event_version,payload,payload_sha256,actor_user_id,occurred_at)
    VALUES ($1,'site',$2,'site.scouted',1,$3,$4,$5,$6)`,[batch,history.sites[0],historicalPayload,hash(historicalPayload),actor,now]);
  for(let index=0;index<2;index++) {
    const row={id:randomUUID(),submission:randomUUID(),blob:randomUUID(),sha256:hash(`retired-photo-${index}`)};
    row.objectKey=`sha256/${row.sha256.slice(0,2)}/${row.sha256}`; history.photos.push(row);
    await client.query(`INSERT INTO rockdev.media_blobs(id,object_key,sha256,byte_size,mime_type,width,height,verified_at)
      VALUES ($1,$2,$3,100,'image/png',10,10,$4)`,[row.blob,row.objectKey,row.sha256,now]);
    await client.query(`INSERT INTO rockdev.photo_submissions(id,boulder_id,relative_path,submitted_sha256,uploader_user_id,
      source_feature_id,source_version,captured_at,source_kind,source_project_id)
      VALUES ($1,$2,'photos/retired.png',$3,$4,$5,0,$6,'MERGIN',$7)`,[row.submission,history.boulders[0],row.sha256,actor,randomUUID(),now,project]);
    await client.query(`INSERT INTO rockdev.protected_photos(id,submission_id,blob_id,uploader_user_id,canonical_pixel_sha256,pixel_decoder_sha256,
      deleted_at,deleted_by,deletion_reason) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8)`,
      [row.id,row.submission,row.blob,actor,row.sha256,index===1?now:null,index===1?actor:null,index===1?"Retained deletion":null]);
  }
  history.drawing=(await client.query("SELECT rockdev.start_topo($1,$2,$3) AS id",[history.photos[0].id,actor,history.photos[0].sha256])).rows[0].id;
  await client.query("UPDATE rockdev.drawing_documents SET state='FAILED',failure_detail='archive-private-evidence-must-not-leave' WHERE id=$1",[history.drawing]);
  await client.query("UPDATE rockdev.outbox SET delivered_at=clock_timestamp() WHERE aggregate_id=$1",[history.drawing]);
  await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
    VALUES ($1,'rockdev.archive.fixture','site',$2,$3)`,[actor,history.sites[0],historicalPayload]);
  await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload,delivered_at)
    VALUES ('rockdev.archive.fixture',$1,$2,clock_timestamp())`,[history.sites[0],historicalPayload]);
  await client.query("UPDATE rockdev.development_sites SET archived_at=$2,archived_by=$3,archive_reason='Retained archive fixture' WHERE id=$1",[history.sites[0],now,actor]);
  await client.query("UPDATE rockdev.boulders SET archived_at=$2,archived_by=$3,archive_reason='Retained archive fixture' WHERE id=$1",[history.boulders[0],now,actor]);
  await client.query("SET ROLE rockdev_operator");
  await client.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'2025.7.3',$2)",[fake,actor]);
  await client.query("RESET ROLE");
  for (const [key,kind,parent,depth] of [["region","REGION",null,0],["area","AREA",fixture.region,1],["sector","SECTOR",fixture.area,2]]) {
    await client.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,
      footprint_mode,source_kind,source_project_id,source_feature_id,created_by)
      VALUES ($1,$2,$3,$4,$5,'SCOUTED',ST_GeomFromGeoJSON($6),ST_GeomFromGeoJSON($7),'CURATED','MERGIN',$8,$9,$10)`,
      [fixture[key],kind,parent,depth,`Fixture ${kind}`,point,polygon,project,randomUUID(),actor]);
  }
  await client.query(`INSERT INTO rockdev.boulders(id,name,source_feature_id,current_source_version,created_by,
    source_project_id,source_kind,place_epoch,parent_place_id,location,position_source,creation_origin)
    VALUES ($1,'Fixture Boulder',$2,0,$3,$4,'MERGIN',2,$5,ST_GeomFromGeoJSON($6),'MERGIN','MERGIN')`,
    [fixture.boulder,randomUUID(),actor,project,fixture.sector,point]);
  await client.query(`INSERT INTO rockdev.place_actions(id,mutation_id,action_kind,target_place_id,actor_user_id,
    request_sha256,response_snapshot,previous_aggregate_revision,aggregate_revision,occurred_at)
    VALUES ($1,$2,'CONTAINER_CREATED',$3,$4,$5,'{}',NULL,1,$6)`, [fixture.action,randomUUID(),fixture.region,actor,fake,now]);

  const release = randomUUID(), binding = randomUUID(), source = randomUUID(), profile = randomUUID(), job = randomUUID(), run = randomUUID();
  const config = CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION;
  await client.query(`INSERT INTO rockdev.geospatial_source_releases(id,region_id,provider,dataset,manifest_sha256,first_observed_at)
    VALUES ($1,'fixture','Fixture provider','Fixture terrain',$2,$3)`, [release,fake,now]);
  history.detectorRun=randomUUID();
  await client.query(`INSERT INTO rockdev.detector_runs(id,mode,region_id,source_release_id,map_catalog_version,
    validation_sample_size,validation_true_positives,validation_precision,heuristic_threshold,model_threshold,ensemble_threshold,
    manifest_sha256,generated_at,detector_kind,job_contract_version,job_id)
    VALUES ($1,'SHADOW','fixture',$2,'retired-fixture',0,0,0,0.5,0.5,0.5,$3,$4,'HEURISTIC_BOOTSTRAP',3,$5)`,
    [history.detectorRun,release,hash("retired-heuristic-run"),now,randomUUID()]);
  await client.query(`INSERT INTO rockdev.detector_area_bindings(id,area_place_id,area_geometry_revision,source_release_id,binding_sha256,bound_by)
    VALUES ($1,$2,1,$3,$4,$5)`, [binding,fixture.area,release,fake,actor]);
  await client.query(`INSERT INTO rockdev.detector_source_registrations_v2(id,area_binding_id,source_manifest_sha256,registered_by,approved_at,approval_evidence_sha256)
    VALUES ($1,$2,$3,$4,$5,$3)`, [source,binding,fake,actor,now]);
  for (const kind of ["SOURCE_MANIFEST","LIDAR_COG","LAND_AOI","ACCESS_WAYS"]) {
    await client.query(`INSERT INTO rockdev.detector_source_artifacts_v2(source_registration_id,kind,file_name,sha256,byte_size,object_key,metadata)
      VALUES($1,$2,$3,$4,100,$5,'{}')`,[source,kind,`${kind}.fixture`,kind === "SOURCE_MANIFEST" ? fake : hash(kind),`inputs/${kind}.fixture`]);
  }
  await client.query(`INSERT INTO rockdev.detector_generation_profiles(id,mutation_id,area_binding_id,source_registration_id,name,
    algorithm,configuration,configuration_sha256,change_reason,created_by)
    VALUES ($1,$2,$3,$4,'Fixture profile','CLIFF_TOE_APRON_V1',$5,$6,'Historic review preservation fixture',$7)`,
    [profile,randomUUID(),binding,source,config,hash(config),actor]);
  await client.query(`INSERT INTO rockdev.detector_jobs_v4(id,mutation_id,request_sha256,mode,area_binding_id,source_registration_id,
    profile_id,profile_digest,source_artifact_digests,algorithm,job,job_sha256,queued_by)
    VALUES ($1,$2,$3,'SHADOW',$4,$5,$6,$3,'{}','CLIFF_TOE_APRON_V1','{}',$3,$7)`, [job,randomUUID(),fake,binding,source,profile,actor]);
  await client.query(`INSERT INTO rockdev.detector_runs_v4(id,job_id,profile_id,profile_digest,algorithm,candidate_count,candidates_sha256,
    receipt,receipt_sha256,generated_at) VALUES ($1,$2,$3,$4,'CLIFF_TOE_APRON_V1',6,$4,'{}',$4,$5)`, [run,job,profile,fake,now]);
  const blob = randomUUID();
  await client.query(`INSERT INTO rockdev.media_blobs(id,object_key,sha256,byte_size,mime_type,width,height,verified_at)
    VALUES ($1,$2,$3,100,'image/png',10,10,$4)`, [blob,`sha256/${fake.slice(0,2)}/${fake}`,fake,now]);
  for (let index = 0; index < 6; index++) {
    const candidate = randomUUID(), upload = randomUUID(), photo = randomUUID();
    fixture.candidates.push(candidate); fixture.photos.push(photo);
    await client.query(`INSERT INTO rockdev.detector_candidates_v4(id,run_id,candidate_kind,location,footprint,profile_id,
      profile_digest,component_scores,weighted_score,source_cliff_evidence,descent_trace_summary,descent_trace_sha256,
      landing_evidence,reason_codes,candidate_evidence_sha256)
      VALUES ($1,$2,'CLIFF_TOE',ST_GeomFromGeoJSON($3),ST_GeomFromGeoJSON($4),$5,$6,'{}',0.5,$8,$9,$6,$10,'{}',$7)`,
      [candidate,run,point,polygon,profile,fake,hash(`candidate-${index}`),
        {componentId:"fixture-cliff",areaSquareMetres:25,maximumSlopeDegrees:70,maximumAbsoluteCurvaturePerMetre:0.2,seedLocation:point,cellsSha256:fake},
        {lengthMetres:15,verticalDropMetres:10,stepCount:3,traceSha256:fake},
        {firstQualifyingStep:3,meanSlopeDegrees:10,roughnessMetres:0.1,localReliefMetres:1,qualifyingFraction:1,patchCellsSha256:fake}]);
    await client.query(`INSERT INTO rockdev.detector_evidence_upload_intents(id,candidate_v4_id,actor_user_id,mutation_id,request_sha256,
      original_file_name,staged_object_key,expected_sha256,expected_byte_size,expected_mime_type,expected_width,expected_height,captured_at,expires_at)
      VALUES ($1,$2,$3,$4,$5,'fixture.png',$6,$5,100,'image/png',10,10,$7,clock_timestamp()+interval '1 hour')`,
      [upload,candidate,actor,randomUUID(),fake,`staged/rockdev/${upload}`,now]);
    await client.query(`INSERT INTO rockdev.detector_evidence_photos(id,upload_intent_id,candidate_v4_id,blob_id,uploader_user_id,
      captured_at,canonical_pixel_sha256,pixel_decoder_sha256,verified_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$6)`,
      [photo,upload,candidate,blob,actor,now,fake]);
    if (index < 2) {
      const review = randomUUID(); fixture.reviews.push(review);
      // One explicit historical potential and one null admitted by the old SQL
      // CHECK. Neither is inferred, cleared or silently repaired by migration.
      await client.query(`INSERT INTO rockdev.detector_candidate_reviews_v4(id,candidate_id,actor_user_id,label,evidence_photo_id,
        observation_location,observation_accuracy_metres,observed_at,potential,reviewed_at)
        VALUES ($1,$2,$3,'POSITIVE',$4,ST_GeomFromGeoJSON($5),5,$6,$7,$6)`,
        [review,candidate,actor,photo,point,now,index === 0 ? 2 : null]);
      await client.query(`INSERT INTO rockdev.detector_resolved_labels_v4(id,candidate_id,review_id,label,evidence_photo_id,potential,
        observation_location,observation_accuracy_metres,observed_at,sector_id,boulder_id,resolved_at)
        VALUES ($1,$2,$3,'POSITIVE',$4,$5,ST_GeomFromGeoJSON($6),5,$7,$8,$9,$7)`,
        [randomUUID(),candidate,review,photo,index === 0 ? 2 : null,point,now,fixture.sector,fixture.boulder]);
    }
  }
  return fixture;
}

export async function historicalEvidence(client) {
  const result = {};
  for (const table of ["detector_candidate_reviews_v4","detector_resolved_labels_v4","place_actions","media_blobs",
    "detector_evidence_photos","intake_batches","audit_events","outbox"]) {
    result[table] = (await client.query(`SELECT coalesce(jsonb_agg(to_jsonb(row)-'review_policy_version'${table === 'place_actions' ? "-'actor_service'" : ''} ORDER BY id),'[]')::text AS evidence FROM rockdev.${table} row`)).rows[0].evidence;
  }
  return result;
}

export async function rejected(client, sql, params = [], pattern = /./u) {
  await client.query("SAVEPOINT reject_probe");
  try { await assert.rejects(client.query(sql,params), pattern); }
  finally { await client.query("ROLLBACK TO SAVEPOINT reject_probe"); await client.query("RELEASE SAVEPOINT reject_probe"); }
}
export async function transaction(client, role, action) {
  await client.query("BEGIN");
  try {
    if (role) await client.query(`SET LOCAL ROLE ${role}`);
    const value = await action();
    await client.query("COMMIT");
    return value;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}
async function rejectedAction(client, action, pattern) {
  await client.query("SAVEPOINT reject_action");
  try { await assert.rejects(action(),pattern); }
  finally { await client.query("ROLLBACK TO SAVEPOINT reject_action"); await client.query("RELEASE SAVEPOINT reject_action"); }
}
export async function enqueue(client, fixture, placeId, operation, fields, overrides = {}) {
  const boulder = placeId === fixture.boulder;
  const basis = (await client.query("SELECT rockdev.place_mergin_command_basis($1,$2) AS basis", [boulder?null:placeId,boulder?placeId:null])).rows[0].basis;
  const request = { mutationId: randomUUID(), expectedAggregateRevision: basis.aggregateRevision, expectedGeometryRevision: basis.geometryRevision,
    expectedSourceProjectVersion: Number((await client.query("SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1",[fixture.project])).rows[0].last_reconciled_version),
    operation, reason: "Verified field correction", ...fields, ...overrides };
  const commandId = randomUUID();
  const result = await client.query(`INSERT INTO rockdev.place_mergin_commands(id,mutation_id,actor_user_id,container_place_id,boulder_id,place_kind,
    source_project_id,source_feature_id,field_schema_version,expected_aggregate_revision,expected_geometry_revision,expected_source_project_version,
    operation,request,request_sha256,basis,basis_sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'rockdev-field-v2',$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
    [commandId,request.mutationId,fixture.actor,boulder?null:placeId,boulder?placeId:null,basis.kind,fixture.project,basis.sourceFeatureId,
      request.expectedAggregateRevision,request.expectedGeometryRevision,request.expectedSourceProjectVersion,operation,request,hash(request),basis,hash(basis)]);
  return result.rows[0];
}
async function event(client, command, status, extras = {}) {
  const previous = (await client.query("SELECT * FROM rockdev.current_place_mergin_command_status WHERE command_id=$1",[command.id])).rows[0];
  const { service = ["applied"].includes(status)||previous.status==="committed" ? "mergin-intake":"mergin-command-publisher",
    version = null, failure = null, predecessor = previous.id, leaseOwner = status==="publishing"?"fixture-publisher":null,
    leaseMilliseconds = 30000 } = extras;
  return (await client.query(`INSERT INTO rockdev.place_mergin_command_events(id,command_id,revision,previous_event_id,status,actor_service,
    lease_owner,lease_expires_at,source_project_version,failure_code,detail,detail_sha256)
    VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $7::text IS NULL THEN NULL ELSE clock_timestamp()+($8::text||' milliseconds')::interval END,
      $9,$10,'{}',rockdev.canonical_json_sha256('{}')) RETURNING *`,
    [randomUUID(),command.id,Number(previous.revision)+1,predecessor,status,service,leaseOwner,leaseMilliseconds,version,failure])).rows[0];
}

export async function verifyCurrentWorkflows(client, fixture, checks, connect) {
  const { actor } = fixture;
  await transaction(client,"rockdev_api",async () => {
    assert.deepEqual((await client.query("SELECT version FROM rockdev.detector_review_policy_versions ORDER BY version")).rows.map((row)=>row.version),[1,2]);
    const insert = `INSERT INTO rockdev.detector_candidate_reviews_v4(id,candidate_id,actor_user_id,label,evidence_photo_id,
      observation_location,observation_accuracy_metres,observed_at,potential,review_policy_version,note)
      VALUES ($1,$2,$3,$4,$5,ST_GeomFromGeoJSON($6),$7,$8,$9,$10,$11)`;
    const parameters = [randomUUID(),fixture.candidates[2],actor,"POSITIVE",fixture.photos[2],point,5,now,null,2,null];
    await rejected(client,insert,parameters.map((value,index)=>index===8?2:value),/policy_evidence/u);
    await rejected(client,insert,parameters.map((value,index)=>index===9?1:value),/policy_evidence/u);
    await rejected(client,insert,parameters.map((value,index)=>index===6?null:value),/policy_evidence/u);
    await client.query(insert,parameters);
    const resolve = `INSERT INTO rockdev.detector_resolved_labels_v4(id,candidate_id,review_id,label,evidence_photo_id,potential,
      observation_location,observation_accuracy_metres,observed_at,sector_id,boulder_id,review_policy_version)
      VALUES ($1,$2,$3,'POSITIVE',$4,NULL,ST_GeomFromGeoJSON($5),$6,$7,$8,$9,$10)`;
    const resolved = [randomUUID(),fixture.candidates[2],parameters[0],fixture.photos[2],point,5,now,fixture.sector,fixture.boulder,2];
    await rejected(client,resolve,resolved.map((value,index)=>index===5?6:value),/exact human review/u);
    await rejected(client,resolve,resolved.map((value,index)=>index===9?1:value),/exact human review/u);
    await client.query(resolve,resolved);
    await rejected(client,"UPDATE rockdev.detector_candidate_reviews_v4 SET potential=3 WHERE id=$1",[fixture.reviews[0]],/permission denied|immutable/u);
    await rejected(client,"INSERT INTO rockdev.detector_review_policy_versions SELECT * FROM rockdev.detector_review_policy_versions LIMIT 1",[],/permission denied/u);
  });
  checks.push("new review policy forbids potential, requires evidence, binds exact resolution and preserves immutable history");
  await transaction(client,"rockdev_api",async () => {
    for (const invalid of [null,{...point,coordinates:[-9,38,7]},{...point,coordinates:["-9",38]},{...point,coordinates:[181,38]},
      {...point,crs:"EPSG:4326"},{type:"Point",coordinates:[]}]) {
      await rejected(client,"SELECT rockdev.place_command_geometry($1,'Point')",[invalid],/place/u);
    }
    for (const invalid of [{...polygon,coordinates:[...polygon.coordinates,...polygon.coordinates]},
      {type:"Polygon",coordinates:[[[0,0],[1,1],[1,0],[0,1],[0,0]]]},
      {type:"Polygon",coordinates:[[[0,0],[1,0],[1,1],[0,1]]]}]) {
      await rejected(client,"SELECT rockdev.place_command_geometry($1,'Polygon')",[invalid],/place/u);
    }
  });
  checks.push("SQL rejects null, extra dimensions, nonnumeric/out-of-bounds coordinates, extensions, holes, open and self-crossing polygons");

  const before = (await client.query("SELECT rockdev.place_mergin_command_basis($1,NULL) AS basis",[fixture.sector])).rows[0].basis;
  const command = await transaction(client,"rockdev_api",()=>enqueue(client,fixture,fixture.sector,"RENAME",{name:"Corrected Sector"}));
  assert.deepEqual((await client.query("SELECT rockdev.place_mergin_command_basis($1,NULL) AS basis",[fixture.sector])).rows[0].basis,before);
  const queued = (await client.query("SELECT * FROM rockdev.current_place_mergin_command_status WHERE command_id=$1",[command.id])).rows[0];
  assert.equal(queued.status,"queued");
  assert.equal(queued.actor_user_id,actor);
  assert.equal(Number((await client.query("SELECT count(*) FROM rockdev.audit_events WHERE target_id=$1",[command.id])).rows[0].count),1);
  assert.equal(Number((await client.query("SELECT count(*) FROM rockdev.outbox WHERE aggregate_id=$1",[command.id])).rows[0].count),1);
  await transaction(client,"rockdev_api",async()=>{
    await client.query("SAVEPOINT competing_command");
    await assert.rejects(enqueue(client,fixture,fixture.sector,"RENAME",{name:"Competing name"}),/non-terminal/u);
    await client.query("ROLLBACK TO SAVEPOINT competing_command");
  });
  await transaction(client,"rockdev_api",async()=>{
    await rejected(client,"UPDATE rockdev.place_mergin_commands SET request='{}' WHERE id=$1",[command.id],/permission denied|immutable/u);
    await client.query("SAVEPOINT api_advance");
    await assert.rejects(event(client,command,"publishing"),/only the Mergin worker/u);
    await client.query("ROLLBACK TO SAVEPOINT api_advance");
  });
  checks.push("queue admission is immutable, atomically audited and leaves canonical geometry/name/revision unchanged; API cannot publish");
  await transaction(client,"rockdev_mergin_worker",()=>event(client,command,"publishing"));
  await transaction(client,"rockdev_mergin_worker",async()=>{
    await client.query("SAVEPOINT lease_probe");
    await assert.rejects(event(client,command,"publishing"),/unexpired lease/u);
    await client.query("ROLLBACK TO SAVEPOINT lease_probe");
    await client.query("SAVEPOINT predecessor_probe");
    await assert.rejects(event(client,command,"committed",{version:1,predecessor:queued.id}),/stale predecessor/u);
    await client.query("ROLLBACK TO SAVEPOINT predecessor_probe");
  });
  await assert.rejects(transaction(client,"rockdev_mergin_worker",()=>event(client,command,"committed",{version:1})),/receipt must commit atomically/u);
  assert.equal((await client.query("SELECT status FROM rockdev.current_place_mergin_command_status WHERE command_id=$1",[command.id])).rows[0].status,"publishing");
  checks.push("unexpired leases and stale predecessors reject duplicate publishers; committed status requires an atomic native receipt");
  const expected = (await client.query("SELECT rockdev.place_mergin_command_expected_result(c) AS result, rockdev.place_mergin_command_marker(c) AS marker FROM rockdev.place_mergin_commands c WHERE id=$1",[command.id])).rows[0];
  await transaction(client,"rockdev_mergin_worker",async()=>{
    const committed = await event(client,command,"committed",{version:1});
    const sql = `INSERT INTO rockdev.place_mergin_command_receipts(id,command_id,event_id,stage,source_project_version,
      source_geopackage_sha256,marker_sha256,observed_state,observed_state_sha256) VALUES ($1,$2,$3,'PUBLICATION',1,$4,$5,$6,$7)`;
    const values = [randomUUID(),command.id,committed.id,fake,hash(expected.marker),expected.result,hash(expected.result)];
    await rejected(client,sql,values.map((value,index)=>index===5?{...expected.result,name:"Wrong"}:index===6?hash({...expected.result,name:"Wrong"}):value),/exact requested result/u);
    await rejected(client,sql,values.map((value,index)=>index===4?fake:value),/immutable marker/u);
    await client.query(sql,values);
  });
  assert.deepEqual((await client.query("SELECT rockdev.place_mergin_command_basis($1,NULL) AS basis",[fixture.sector])).rows[0].basis,before);
  await assert.rejects(transaction(client,"rockdev_mergin_worker",()=>event(client,command,"applied",{version:1})),/receipt must commit atomically/u);
  checks.push("publication receipt binds the exact requested result and marker; native commit alone cannot mark a canonical application");
  const detailId = randomUUID();
  const detail = { schemaVersion:1,contract:"topomare.rockdev.place-action-detail.v1",detailId,actionId:command.id,
    actionSource:"MERGIN_COMMAND",placeId:fixture.sector,actor:{kind:"PLATFORM_USER",subject:actor},reason:command.request.reason,
    beforeAggregateRevision:1,afterAggregateRevision:null,requestSha256:command.request_sha256,sourceEvidenceSha256:command.basis_sha256,
    occurredAt:command.created_at.toISOString() };
  await transaction(client,"rockdev_api",async()=>{
    const insert = "INSERT INTO rockdev.place_action_details(id,mergin_command_id,detail,detail_sha256) VALUES ($1,$2,$3,$4)";
    for (const invalid of [{...detail,actor:{kind:"SERVICE",name:"mergin-intake"}}, {...detail,placeId:fixture.area},
      {...detail,afterAggregateRevision:2}, {...detail,reason:"Invented reason"}, {...detail,requestSha256:fake}]) {
      await rejected(client,insert,[detailId,command.id,invalid,hash(invalid)],/action detail|retained reason/u);
    }
    await client.query(insert,[detailId,command.id,detail,hash(detail)]);
  });
  checks.push("action detail cannot change command attribution, target, revision, request digest or reason");
  for (const table of ["detector_review_policy_versions","place_mergin_commands","place_mergin_command_events","place_mergin_command_receipts","place_action_details"]) {
    await transaction(client,null,async()=>{
      const key=table==="detector_review_policy_versions"?"version":"id";
      await rejected(client,`UPDATE rockdev.${table} SET ${key}=${key}`,[],/immutable/u);
      await rejected(client,`DELETE FROM rockdev.${table}`,[],/immutable/u);
      await rejected(client,`TRUNCATE rockdev.${table}`,[],/immutable|foreign key/u);
    });
  }
  checks.push("all new ledgers reject update/delete/truncate, including owner-side deletion attempts");
  await transaction(client,"rockdev_api",async()=>{
    await rejectedAction(client,()=>enqueue(client,fixture,fixture.region,"LIFECYCLE",{lifecycle:"SCOUTED"}),/different supported state/u);
    await rejectedAction(client,()=>enqueue(client,fixture,fixture.region,"CONTAINER_GEOMETRY",{labelPoint:point,footprint:polygon}),/different bounded/u);
    await rejectedAction(client,()=>enqueue(client,fixture,fixture.region,"RENAME",{name:"Revised"},{expectedAggregateRevision:2}),/revisions are stale/u);
    await rejectedAction(client,()=>enqueue(client,fixture,fixture.region,"RENAME",{name:"Revised"},{expectedGeometryRevision:2}),/revisions are stale/u);
    await rejectedAction(client,()=>enqueue(client,fixture,fixture.region,"RENAME",{name:"Revised"},{expectedSourceProjectVersion:1}),/membership and source version/u);
    await rejectedAction(client,()=>enqueue(client,{...fixture,actor:fixture.otherActor},fixture.region,"RENAME",{name:"Revised"}),/membership and source version/u);
    await enqueue(client,fixture,fixture.region,"CONTAINER_GEOMETRY",{labelPoint:{type:"Point",coordinates:[-9.01,38]},footprint:polygon});
    await rejectedAction(client,()=>enqueue(client,fixture,fixture.boulder,"BOULDER_POSITION",{location:point,positionSource:"GPS"}),/different bounded point/u);
    await rejectedAction(client,()=>enqueue(client,fixture,fixture.boulder,"BOULDER_POSITION",{location:{type:"Point",coordinates:[-9.01,38]},positionSource:null}),/invalid position source/u);
    for (const invalid of [{accuracyMetres:-1},{accuracyMetres:101},{accuracyMetres:"5"},{accuracyMetres:null},
      {observedAt:"infinity"},{observedAt:null},{observedAt:"2026-09-11"},{observedAt:"2026-09-11T24:00:00Z"}]) {
      await rejectedAction(client,()=>enqueue(client,fixture,fixture.boulder,"BOULDER_POSITION",
        {location:{type:"Point",coordinates:[-9.01,38]},positionSource:"GPS",...invalid}),/invalid position/u);
    }
  });
  const positionCommand=await transaction(client,"rockdev_api",()=>enqueue(client,fixture,fixture.boulder,"BOULDER_POSITION",
    {location:{type:"Point",coordinates:[-9.0123456789123,38.0123456789123]},positionSource:"GPS",accuracyMetres:4.25,observedAt:now}));
  assert.equal(positionCommand.request.accuracyMetres,4.25);
  assert.equal(positionCommand.request.observedAt,now);
  assert.deepEqual((await client.query("SELECT ST_AsGeoJSON(location)::jsonb AS location FROM rockdev.boulders WHERE id=$1",[fixture.boulder])).rows[0].location,point);
  await transaction(client,"rockdev_mergin_worker",()=>event(client,positionCommand,"publishing",{leaseMilliseconds:100}));
  const firstLease=(await client.query("SELECT id FROM rockdev.current_place_mergin_command_status WHERE command_id=$1",[positionCommand.id])).rows[0].id;
  await new Promise((resolve)=>setTimeout(resolve,125));
  await transaction(client,"rockdev_mergin_worker",()=>event(client,positionCommand,"publishing",{leaseOwner:"recovery-publisher"}));
  await transaction(client,"rockdev_mergin_worker",async()=>{
    await rejectedAction(client,()=>event(client,positionCommand,"failed",{failure:"late_failure",predecessor:firstLease}),/stale predecessor/u);
    await event(client,positionCommand,"failed",{failure:"retained_recovery_failure"});
    await rejectedAction(client,()=>event(client,positionCommand,"publishing"),/invalid place command status/u);
  });
  checks.push("all four operations validate fresh revisions and membership; no-ops fail; geometry/position commands leave canonical state unchanged");
  checks.push("expired publication leases append a recovery claim, reject stale completion and retain terminal failures without resetting history");
  // Independent connections demonstrate real target serialization, rather than
  // a mocked SELECT/FOR UPDATE ordering assertion.
  const first = await connect(), second = await connect();
  await first.query("BEGIN"); await first.query("SET LOCAL ROLE rockdev_api");
  const winner = await enqueue(first,fixture,fixture.area,"LIFECYCLE",{lifecycle:"ARCHIVED"});
  await second.query("BEGIN"); await second.query("SET LOCAL ROLE rockdev_api");
  let settled = false;
  const competing = enqueue(second,fixture,fixture.area,"RENAME",{name:"Concurrent Area"}).then(
    ()=>{ settled=true; throw new Error("Concurrent command incorrectly admitted"); },
    (error)=>{ settled=true; assert.match(error.message,/non-terminal/u); });
  await new Promise((resolve)=>setTimeout(resolve,100));
  assert.equal(settled,false);
  await first.query("COMMIT"); await competing; await second.query("ROLLBACK");
  assert.equal((await client.query("SELECT count(*)::int AS count FROM rockdev.place_mergin_commands WHERE container_place_id=$1",[fixture.area])).rows[0].count,1);
  await transaction(client,"rockdev_mergin_worker",()=>event(client,winner,"failed",{failure:"fixture_failure"}));
  await transaction(client,"rockdev_api",()=>enqueue(client,fixture,fixture.area,"RENAME",{name:"Retry after retained failure"}));
  checks.push("two concurrent API connections admit only one command; a new command is allowed after a retained terminal failure");
  const markerText=canonicalJson(expected.marker);
  const nativeMarker={kind:"PLACE_COMMAND",ledgerId:command.id,path:`place-commands/${command.id}.json`,
    size:Buffer.byteLength(markerText),sha1:createHash("sha1").update(markerText).digest("hex"),sha256:hash(expected.marker)};
  const parentFeature=(await client.query("SELECT source_feature_id FROM rockdev.development_place_containers WHERE id=$1",[fixture.area])).rows[0].source_feature_id;
  const change={operation:"UPSERT",entityKind:"DEVELOPMENT_PLACE",featureId:command.source_feature_id,payload:{
    kind:"SECTOR",parentFeatureId:parentFeature,name:expected.result.name,lifecycle:expected.result.lifecycle,
    aggregateRevision:2,geometryRevision:1,location:point,observedAt:now}};
  const nativePayload={schemaVersion:1,provenanceKind:"MERGIN_NATIVE_GPKG_V1",providerNamespace:"workflow-test",
    upstreamProjectId:fixture.upstream,projectPath:"topomare/rockdev-field-v2",projectVersion:1,versionManifestSha256:fake,
    fieldSchemaVersion:"rockdev-field-v2",sourceGeoPackagePath:"rockdev.gpkg",sourceGeoPackageSize:100,
    sourceGeoPackageSha1:"a".repeat(40),sourceGeoPackageSha256:fake,sourceChangeKind:"UPDATED",nativeChangesetSha256:fake,
    merginAuthor:fixture.username,changes:[change],publicationMarkers:[nativeMarker]};
  const insertIntake=async(markers)=>{
    const payload={...nativePayload,publicationMarkers:markers};
    return (await client.query(`INSERT INTO rockdev.intake_batches(id,project_id,project_version,field_schema_version,changeset_sha256,
      version_manifest_sha256,source_geopackage_path,source_geopackage_size,source_geopackage_sha1,source_geopackage_sha256,
      source_change_kind,native_changeset_sha256,mergin_author,actor_user_id,payload,outcome,provenance_kind,change_count,applied_count,quarantined_count)
      VALUES ($1,$2,1,'rockdev-field-v2',$3,$4,'rockdev.gpkg',100,$5,$4,'UPDATED',$4,$6,$7,$8,'APPLIED','MERGIN_NATIVE_GPKG_V1',1,1,0)
      RETURNING id`,[randomUUID(),fixture.project,hash(payload),fake,"a".repeat(40),fixture.username,actor,payload])).rows[0].id;
  };
  const receiptSql=`INSERT INTO rockdev.place_mergin_command_receipts(id,command_id,event_id,stage,source_project_version,
    intake_batch_id,source_geopackage_sha256,marker_sha256,observed_state,observed_state_sha256)
    VALUES ($1,$2,$3,'RECONCILIATION',1,$4,$5,$6,$7,$8)`;
  const receiptValues=(intake,applied)=>[randomUUID(),command.id,applied.id,intake,fake,hash(expected.marker),expected.result,hash(expected.result)];
  await transaction(client,"rockdev_mergin_worker",async()=>{
    for(const invalidMarkers of [[],[{...nativeMarker,sha256:fake}],
      [Object.fromEntries(Object.entries(nativeMarker).filter(([key])=>key!=="sha256"))]]) {
      await client.query("SAVEPOINT missing_native_marker");
      const wrongIntake=await insertIntake(invalidMarkers);
      const wrongApplied=await event(client,command,"applied",{version:1});
      await rejected(client,receiptSql,receiptValues(wrongIntake,wrongApplied),/marker is absent/u);
      await client.query("ROLLBACK TO SAVEPOINT missing_native_marker");
    }
    const intake=await insertIntake([nativeMarker]);
    const applied=await event(client,command,"applied",{version:1});
    await rejected(client,receiptSql,receiptValues(intake,applied),/no exact accepted/u);
    const acceptedSql=`INSERT INTO rockdev.accepted_events(intake_batch_id,entity_type,entity_id,event_type,event_version,
      payload,payload_sha256,actor_user_id,occurred_at) VALUES ($1,'development_place',$2,'mergin.development_place.updated',1,$3,$4,$5,$6)`;
    const acceptedPayload={sourceProjectId:fixture.project,sourceProjectVersion:1,change};
    const wrongPayload={...acceptedPayload,change:{...change,payload:{...change.payload,name:"Wrong accepted name"}}};
    await client.query("SAVEPOINT wrong_accepted_result");
    await client.query(acceptedSql,[intake,fixture.sector,wrongPayload,hash(wrongPayload),actor,now]);
    await client.query("UPDATE rockdev.development_place_containers SET name=$2,aggregate_revision=2 WHERE id=$1",[fixture.sector,expected.result.name]);
    await rejected(client,receiptSql,receiptValues(intake,applied),/no exact accepted/u);
    await client.query("ROLLBACK TO SAVEPOINT wrong_accepted_result");
    await client.query(acceptedSql,[intake,fixture.sector,acceptedPayload,hash(acceptedPayload),actor,now]);
    await rejected(client,receiptSql,receiptValues(intake,applied),/no exact accepted/u);
    await client.query("UPDATE rockdev.development_place_containers SET name=$2,aggregate_revision=2 WHERE id=$1",[fixture.sector,expected.result.name]);
    await client.query(receiptSql,receiptValues(intake,applied));
    await client.query("UPDATE rockdev.intake_batches SET finalized_at=clock_timestamp() WHERE id=$1",[intake]);
  });
  assert.equal((await client.query("SELECT status FROM rockdev.current_place_mergin_command_status WHERE command_id=$1",[command.id])).rows[0].status,"applied");
  checks.push("applied receipts reject missing native markers, missing or different accepted changes, and unchanged canonical state; exact atomic reconciliation succeeds");
  await verifyNativeMaterialization(client,fixture,checks);
}

async function verifyNativeMaterialization(client,fixture,checks) {
  const schema=await readFile("/tmp/workflows/field-v2.sql","utf8");
  const rows=(await client.query(`SELECT id,source_feature_id,kind::text,parent_id,name,lifecycle::text,
    aggregate_revision,geometry_revision,ST_AsGeoJSON(label_point,9,0)::jsonb AS location,NULL::text AS notes
    FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[])
    UNION ALL SELECT b.id,b.source_feature_id,'BOULDER',b.parent_place_id,b.name,p.lifecycle::text,
    b.aggregate_revision,b.geometry_revision,ST_AsGeoJSON(b.location,9,0)::jsonb,b.notes
    FROM rockdev.boulders b JOIN rockdev.development_place_containers p ON p.id=b.parent_place_id WHERE b.id=$2`,
    [[fixture.region,fixture.area,fixture.sector],fixture.boulder])).rows;
  const retained=(await client.query(`SELECT DISTINCT ON(c.operation) c.*,s.status,s.revision AS status_revision,
    s.recorded_at AS status_at,s.failure_code,s.source_project_version,
    rockdev.place_mergin_command_expected_result(c) AS result,rockdev.place_mergin_command_marker(c) AS marker
    FROM rockdev.place_mergin_commands c JOIN rockdev.current_place_mergin_command_status s ON s.command_id=c.id
    WHERE coalesce(c.container_place_id,c.boulder_id)=ANY($1::uuid[]) ORDER BY c.operation,c.created_at,c.id`,
    [[fixture.region,fixture.area,fixture.sector,fixture.boulder]])).rows;
  assert.equal(retained.length,4);
  for(const command of retained) {
    const parent=rows.find(row=>row.id===command.basis.parentId);
    const input=validatePlaceCommandPublication({command:{schemaVersion:1,contract:"topomare.rockdev.place-mergin-command.v1",
      commandId:command.id,placeId:command.basis.placeId,placeKind:command.place_kind,
      source:{projectId:command.source_project_id,featureId:command.source_feature_id,fieldSchemaVersion:"rockdev-field-v2"},
      actor:{kind:"PLATFORM_USER",subject:command.actor_user_id},request:command.request,requestSha256:command.request_sha256,
      status:command.status,statusRevision:Number(command.status_revision),createdAt:command.created_at.toISOString(),statusAt:command.status_at.toISOString(),
      ...(command.failure_code===null?{}:{failureCode:command.failure_code}),
      ...(command.source_project_version===null?{}:{sourceProjectVersion:Number(command.source_project_version)})},
      basis:command.basis,basisSha256:command.basis_sha256,result:command.result,parentFeatureId:parent?.source_feature_id??null});
    assert.equal(placeCommandMarkerBytes(input).toString("utf8"),canonicalJson(command.marker));
    const database=new DatabaseSync(":memory:",{allowExtension:false});
    try {
      database.exec(schema);
      for(const id of [fixture.region,fixture.area,fixture.sector,fixture.boulder]) {
        const current=rows.find(row=>row.id===id),target=id===command.basis.placeId,basis=target?command.basis:null;
        const parentRow=rows.find(row=>row.id===current.parent_id);
        const location=target?(basis.kind==="BOULDER"?basis.location:basis.labelPoint):current.location;
        database.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,aggregate_revision,geometry_revision,notes,observed_at,geom)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(current.source_feature_id,current.kind,parentRow?.source_feature_id??null,
          basis?.name??current.name,basis?.lifecycle??current.lifecycle,basis?.aggregateRevision??Number(current.aggregate_revision),
          basis?.geometryRevision??Number(current.geometry_revision),current.notes,now,location===null?null:geoPackagePoint(...location.coordinates));
      }
      applyPlaceCommand(database,input);
      const actual=database.prepare("SELECT * FROM development_places WHERE id=?").get(command.source_feature_id);
      assert.equal(actual.name,command.result.name);assert.equal(actual.aggregate_revision,command.result.aggregateRevision);
      assert.equal(actual.geometry_revision,command.result.geometryRevision);
      if(command.result.kind!=="BOULDER")assert.equal(actual.lifecycle,command.result.lifecycle);
      const expectedPoint=command.result.kind==="BOULDER"?command.result.location:command.result.labelPoint;
      const pointBytes=actual.geom===null?null:Buffer.from(actual.geom);
      assert.deepEqual(pointBytes===null?null:[pointBytes.readDoubleLE(13),pointBytes.readDoubleLE(21)],expectedPoint?.coordinates??null);
      assert.equal(database.prepare("SELECT count(*) AS n FROM development_places").get().n,4);
    } finally {database.close();}
  }
  checks.push("Linux Node/SQLite materializes all four retained SQL command results, including precise GPS rounding; canonical marker bytes exactly match the PostgreSQL marker function");
}

export async function verifyCurrentDetectorReview(owner, fixture, checks, connect) {
  // Reuse the two untouched v4 candidates and their protected photos from the
  // historical fixture; this exercises the current writer after the real cutoff.
  const features = Array(256).fill(0);
  const channels = {slope:features,roughness:features,localRelief:features,curvature:features};
  for (const candidate of [fixture.candidates[0],fixture.candidates[1],...fixture.candidates.slice(4, 6)]) {
    await owner.query(`INSERT INTO rockdev.detector_candidate_features_v4(candidate_id,slope,roughness,local_relief,curvature,feature_sha256)
      VALUES($1,$2,$2,$2,$2,$3)`, [candidate,features,hash(channels)]);
  }
  const client = await connect(); await client.query("SET ROLE rockdev_api");
  let currentNow = new Date(now), finalized = 0;
  const uploadSha256 = hash("current-detector-review-upload");
  const gateway = {
    async authorizeUpload({uploadId}) { return {uploadUrl:`https://media.example.test/uploads/${uploadId}`,uploadMethod:"PUT",requiredHeaders:{}}; },
    async finalizeUpload() {
      finalized++;
      return {objectKey:`sha256/${uploadSha256.slice(0,2)}/${uploadSha256}`,sha256:uploadSha256,byteSize:100,mimeType:"image/png",
        width:10,height:10,canonicalPixelSha256:fake,pixelDecoderSha256:fake,verifiedAt:currentNow.toISOString()};
    },
  };
  const service = new RockdevOperationalDetectorService(poolFor(client),fixture.actor,gateway,()=>currentNow,false,true);
  const request = (index,label) => ({ schemaVersion:3,candidateId:fixture.candidates[index],label,
    evidenceId:fixture.photos[index],observation:{location:point,accuracyMetres:5,observedAt:now},
    ...(label === "NEGATIVE" ? {note:"Observed bare ground at the candidate"} : {}) });
  try {
    const source=(await owner.query(`SELECT release.id,release.manifest_sha256 FROM rockdev.geospatial_source_releases release
      JOIN rockdev.detector_area_bindings binding ON binding.source_release_id=release.id WHERE binding.area_place_id=$1 LIMIT 1`,[fixture.area])).rows[0];
    const approvalRequest={schemaVersion:2,sourceReleaseId:source.id,manifestSha256:source.manifest_sha256,reason:"Reviewed exact current source"};
    const authority={credentialKind:"MACHINE_DELEGATION",providerDecisionId:randomUUID(),providerDecisionSha256:fake};
    await assert.rejects(service.approveRegisteredSource(fixture.actor,{...approvalRequest,manifestSha256:hash("crossed source")},authority),{code:"source_approval_conflict"});
    const approval=await service.approveRegisteredSource(fixture.actor,approvalRequest,authority);
    assert.equal(approval.replayed,false);
    assert.deepEqual(await service.approveRegisteredSource(fixture.actor,approvalRequest,authority),{...approval,replayed:true});
    const approvalAudit=(await owner.query("SELECT actor_user_id,actor_service,detail FROM rockdev.audit_events WHERE action='rockdev.detector.source_approved' AND target_id=$1",[source.id])).rows;
    assert.equal(approvalAudit.length,1);assert.equal(approvalAudit[0].actor_user_id,fixture.actor);assert.equal(approvalAudit[0].actor_service,null);
    assert.deepEqual(approvalAudit[0].detail,{reason:approvalRequest.reason,manifestSha256:source.manifest_sha256,authorizationCredentialKind:authority.credentialKind,
      providerDecisionId:authority.providerDecisionId,providerDecisionSha256:authority.providerDecisionSha256});
    currentNow=new Date();
    const expired=await service.createEvidenceIntent(fixture.actor,fixture.candidates[5],{mutationId:randomUUID(),fileName:"expired.png",
      sha256:uploadSha256,byteSize:100,mimeType:"image/png",width:10,height:10,capturedAt:currentNow.toISOString()});
    currentNow=new Date(currentNow.getTime()+16*60_000);
    await assert.rejects(service.completeEvidence(fixture.actor,expired.evidenceUploadId,{}),{code:"evidence_expired"});
    assert.equal(finalized,0);
    const retention=(await owner.query(`SELECT staged_object_key,terminal_kind,extract(epoch from (not_before-requested_at))::int AS retain_seconds
      FROM rockdev.detector_evidence_retention_ledger WHERE upload_intent_id=$1`,[expired.evidenceUploadId])).rows;
    assert.deepEqual(retention,[{staged_object_key:expired.stagedObjectKey,terminal_kind:"EXPIRED",retain_seconds:7*24*60*60}]);
    await transaction(owner,null,()=>rejected(owner,"DELETE FROM rockdev.detector_evidence_retention_ledger WHERE upload_intent_id=$1",[expired.evidenceUploadId],/immutable/u));
    currentNow=new Date(now);
    checks.push("independent delegated source approval rejects crossed digests and retains one exact audit; expired current photo uploads retain a seven-day immutable cleanup record without invoking media finalization");
    await assert.rejects(service.reviewCandidate(fixture.actor,{...request(4,"POSITIVE"),potential:2}));
    await assert.rejects(service.reviewCandidate(fixture.actor,{...request(4,"POSITIVE"),schemaVersion:2,potential:2}));
    await assert.rejects(service.reviewCandidate(fixture.actor,request(0,"POSITIVE")), { code:"review_conflict" });
    const unsure = await service.reviewCandidate(fixture.otherActor,{schemaVersion:3,candidateId:fixture.candidates[4],label:"UNSURE"});
    assert.equal(unsure.resolved,false);
    const positive = await service.reviewCandidate(fixture.actor,request(4,"POSITIVE"));
    assert.deepEqual(positive.actor,{kind:"PLATFORM_USER",subject:fixture.actor});
    assert.equal(positive.schemaVersion,3); assert.equal(positive.reviewPolicyVersion,2);
    assert.equal(positive.resolved,true); assert.ok(positive.placeId && positive.boulderId);
    assert.deepEqual(await service.reviewCandidate(fixture.actor,request(4,"POSITIVE")),{...positive,replayed:true});
    assert.deepEqual(await service.reviewCandidate(fixture.otherActor,{schemaVersion:3,candidateId:fixture.candidates[4],label:"UNSURE"}),
      {...unsure,replayed:true});
    await assert.rejects(service.reviewCandidate(fixture.actor,{...request(4,"POSITIVE"),note:"Changed reviewed evidence"}), {code:"review_conflict"});
    currentNow = new Date();
    const uploadRequest = {mutationId:randomUUID(),fileName:"field.png",sha256:uploadSha256,byteSize:100,
      mimeType:"image/png",width:10,height:10,capturedAt:currentNow.toISOString()};
    const upload = await service.createEvidenceIntent(fixture.actor,fixture.candidates[5],uploadRequest);
    assert.deepEqual(await service.createEvidenceIntent(fixture.actor,fixture.candidates[5],uploadRequest),{...upload,replayed:true});
    await assert.rejects(service.completeEvidence(fixture.otherActor,upload.evidenceUploadId,{}),{code:"evidence_not_owned"});
    const evidence = await service.completeEvidence(fixture.actor,upload.evidenceUploadId,{});
    assert.deepEqual(await service.completeEvidence(fixture.actor,upload.evidenceUploadId,{}),{...evidence,replayed:true});
    assert.equal(finalized,1);
    const negativeRequest = {...request(5,"NEGATIVE"),evidenceId:evidence.evidenceId,
      observation:{location:point,accuracyMetres:5,observedAt:currentNow.toISOString()}};
    const negative = await service.reviewCandidate(fixture.actor,negativeRequest);
    assert.equal(negative.resolved,true); assert.equal(negative.boulderId,undefined);
    assert.deepEqual(await service.reviewCandidate(fixture.actor,negativeRequest),{...negative,replayed:true});
    const listed = await service.candidates({west:-9.1,south:37.9,east:-8.9,north:38.1,status:"NEGATIVE",limit:10,offset:0});
    assert.deepEqual(listed.candidates.map(row=>row.candidateId),[fixture.candidates[5]]);
    const stored=(await owner.query(`SELECT r.label,r.review_policy_version,r.potential,l.review_policy_version AS resolved_policy,
      l.potential AS resolved_potential,b.creation_origin,b.site_id,b.parent_place_id
      FROM rockdev.detector_candidate_reviews_v4 r JOIN rockdev.detector_resolved_labels_v4 l ON l.review_id=r.id
      LEFT JOIN rockdev.boulders b ON b.id=l.boulder_id WHERE r.candidate_id=ANY($1::uuid[]) ORDER BY r.label`,[fixture.candidates.slice(4,6)])).rows;
    assert.equal(stored.length,2);
    for (const row of stored) {assert.equal(row.review_policy_version,2);assert.equal(row.resolved_policy,2);assert.equal(row.potential,null);assert.equal(row.resolved_potential,null);}
    const confirmed = stored.find(row=>row.label === "POSITIVE");
    assert.equal(confirmed.creation_origin,"DETECTOR");assert.equal(confirmed.site_id,null);assert.equal(confirmed.parent_place_id,positive.placeId);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_field_confirmations_v4 WHERE candidate_id=$1",[fixture.candidates[4]])).rows[0].count,1);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_field_negative_suppressions_v4 WHERE candidate_id=$1",[fixture.candidates[5]])).rows[0].count,1);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.audit_events WHERE action LIKE 'rockdev.detector.%' AND actor_user_id IS NOT NULL AND actor_service IS NOT NULL")).rows[0].count,0);
    checks.push("current positive/negative/unsure field reviews bind policy 2, actor and protected evidence without numeric potential or Site writes; replay and conflicts preserve immutable decisions");
    const generation = new RockdevDetectorGenerationService(poolFor(client));
    let binding;
    for (let index=0;index<2;index++) {
      const work = await generation.nextManualBoulderWork(); assert.ok(work);
      binding = work;
      const included = work.creationOrigin !== "DETECTOR";
      const spatialBlock = (await owner.query(`SELECT floor(ST_X(ST_Transform(location,3763))/2000)::int::text || ':' ||
        floor(ST_Y(ST_Transform(location,3763))/2000)::int::text AS block FROM rockdev.boulders WHERE id=$1`,[work.boulderId])).rows[0].block;
      const item = {schemaVersion:1,contract:"topomare.rockdev.manual-boulder-feature-evidence.v1",evidenceId:randomUUID(),
        workId:work.workId,boulderId:work.boulderId,geometryRevision:work.geometryRevision,areaBindingId:work.areaBindingId,
        sourceReleaseId:work.sourceReleaseId,extractorImageDigest:`sha256:${fake}`,extractedAt:new Date().toISOString(),
        ...(included?{eligibility:"INCLUDED",channels,featureSha256:hash(channels),spatialBlock}:
          {eligibility:"DETECTOR_ORIGIN_DEDUPLICATED",exclusionEvidence:{creationOrigin:"DETECTOR"}})};
      await generation.importManualBoulderEvidence({...item,evidenceSha256:hash(item)});
    }
    const snapshotRequest = {mutationId:randomUUID(),areaPlaceId:fixture.area,areaGeometryRevision:binding.areaGeometryRevision,
      sourceReleaseId:binding.sourceReleaseId,cutoffAt:new Date().toISOString()};
    const frozen = await generation.freezeTrainingSnapshotV2(fixture.actor,snapshotRequest);
    assert.deepEqual(new Set(frozen.snapshot.candidateLabels.map(row=>row.candidateId)),new Set(fixture.candidates.slice(4,6)));
    assert.ok(frozen.snapshot.candidateLabels.every(row=>row.candidateEpoch === 4));
    const page = await generation.trainingSnapshotV2(frozen.snapshot.snapshotId,0);
    assert.equal(page.labelCount,3);assert.equal(page.items.length,3);
    assert.ok(page.items.every(row=>row.sourceKind === "MANUAL_BOULDER" || row.candidateEpoch === 4));
    assert.equal(await generation.latestTrainingSnapshotV2(),undefined);
    checks.push("current CNN snapshot and training page contain current policy-2 reviews plus manual evidence; historical policy-1 labels are excluded and undersized snapshots are not offered for training");
  } finally { await client.query("RESET ROLE"); await client.end(); }
}

// Uses the existing protected review templates and native candidate format.
// 300 labels and 101 separated targets are the explicit CNN and batch gates.
export async function verifyCurrentDetectorModels(owner, fixture, checks, connect) {
  const api = await connect(); await api.query("SET ROLE rockdev_api");
  const generation = new RockdevDetectorGenerationService(poolFor(api));
  const administration = new RockdevDetectorAdministrationService(poolFor(api));
  const readiness = new RockdevDetectorReleaseService(poolFor(api));
  const seedRoot = await mkdtemp(join(tmpdir(),"detector-seed-current-"));
  const detector = new RockdevOperationalDetectorService(poolFor(api),fixture.actor,undefined,()=>new Date(),false,true);
  const region=randomUUID(),area=randomUUID(),release=randomUUID();
  const bytes={LIDAR_COG:Buffer.from("simulated terrain bytes"),LAND_AOI:Buffer.from("simulated AOI bytes"),ACCESS_WAYS:Buffer.from("simulated access bytes")};
  const file=kind=>({kind,fileName:`${release}-${kind}.fixture`,sha256:hash(bytes[kind].toString()),byteSize:bytes[kind].length});
  bytes.SOURCE_MANIFEST=Buffer.from(JSON.stringify({sourceReleaseId:release,inputs:[{...file("LAND_AOI"),kind:"AOI"}],privateArtifacts:[file("LIDAR_COG")]}));
  const sourceSha=hash(bytes.SOURCE_MANIFEST.toString());
  const areaGeometry={type:"Polygon",coordinates:[[[-7.1,38.9],[-6.9,38.9],[-6.9,39.1],[-7.1,39.1],[-7.1,38.9]]]};
  const at = coordinates=>({type:"Point",coordinates});
  const footprint = ([x,y])=>({type:"Polygon",coordinates:[[[x-.0001,y-.0001],[x+.0001,y-.0001],[x+.0001,y+.0001],[x-.0001,y+.0001],[x-.0001,y-.0001]]]});
  const channels = value=>Object.fromEntries(["slope","roughness","localRelief","curvature"].map(key=>[key,Array(256).fill(value)]));
  const nativeRun = (job,points)=>{
    const candidates=points.map((coordinates,index)=>({candidateId:randomUUID(),location:at(coordinates),footprint:footprint(coordinates),
      candidateKind:"CLIFF_TOE",profileId:job.binding.profileId,profileDigest:job.binding.profileDigest,
      componentScores:Object.fromEntries(["sourceSlope","sourceCurvature","verticalDrop","landingGentleness","landingRoughness","landingRelief","access"].map(key=>[key,.8])),weightedScore:.8,
      sourceCliff:{componentId:`fixture-${index}`,areaSquareMetres:25,maximumSlopeDegrees:70,maximumAbsoluteCurvaturePerMetre:.2,seedLocation:at(coordinates),cellsSha256:fake},
      descent:{lengthMetres:15,verticalDropMetres:10,stepCount:3,traceSha256:fake},
      landing:{firstQualifyingStep:3,meanSlopeDegrees:10,roughnessMetres:.1,localReliefMetres:1,qualifyingFraction:1,patchCellsSha256:fake},
      terrainChannels:channels(.8),nearestWay:null,reasonCodes:[],nms:{rank:index+1,evidenceSha256:fake}}));
    for(const candidate of candidates) candidate.nms.evidenceSha256=hash({rank:candidate.nms.rank,candidateId:candidate.candidateId,
      minimumSeparationMetres:CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION.minimumCandidateSeparationMetres});
    const run={schemaVersion:4,contract:"topomare.rockdev.detector-run.v4",runId:randomUUID(),jobId:job.jobId,mode:job.mode,
      binding:job.binding,candidates,generatedAt:new Date().toISOString(),candidatesSha256:hash(candidates)};
    return {...run,receiptSha256:hash(run)};
  };
  const complete = async run=>{
    await generation.recordJobEvent({eventId:randomUUID(),jobId:run.jobId,state:"RUNNING",occurredAt:new Date().toISOString(),detail:{}});
    return generation.importRun(run);
  };
  try {
    for(const [id,kind,parent,depth] of [[region,"REGION",null,0],[area,"AREA",region,1]]) {
      await owner.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by)
        VALUES($1,$2,$3,$4,'CNN execution fixture','SCOUTED',ST_SetSRID(ST_Point(-7,39),4326),ST_GeomFromGeoJSON($5),'CURATED','DIRECT',$6)`,
      [id,kind,parent,depth,areaGeometry,fixture.actor]);
    }
    await owner.query(`INSERT INTO rockdev.geospatial_source_releases(id,region_id,provider,dataset,manifest_sha256,first_observed_at)
      VALUES($1,'cnn-fixture','Fixture provider','Fixture terrain',$2,clock_timestamp())`,[release,sourceSha]);
    const sourceRegistration={source:{schemaVersion:2,contract:"topomare.rockdev.detector-source.v2",sourceReleaseId:release,
      areaPlaceId:area,areaGeometryRevision:1,sourceManifestSha256:sourceSha,approvedAt:new Date().toISOString(),
      artifacts:["SOURCE_MANIFEST","LIDAR_COG","LAND_AOI","ACCESS_WAYS"].map(file)},
      accessEvidence:{osmSnapshotAt:new Date().toISOString(),coordinateReferenceSystem:"EPSG:3763",includedHighwayClasses:["path"],excludedHighwayClasses:["motorway","motorway_link","construction","proposed","platform"],wayCount:1}};
    const sourceRoot=join(seedRoot,"source"),contextRoot=join(seedRoot,"context"),dataRoot=join(seedRoot,"data");
    for (const directory of [sourceRoot,contextRoot,dataRoot,join(dataRoot,"inputs"),join(dataRoot,"receipts"),join(dataRoot,"runs")]) await mkdir(directory,{mode:0o700});
    for (const artifact of sourceRegistration.source.artifacts) await writeFile(join(sourceRoot,artifact.fileName),bytes[artifact.kind],{mode:0o600});
    const registrationPath=join(sourceRoot,"reviewed-registration.json");await writeFile(registrationPath,JSON.stringify(sourceRegistration),{mode:0o600});
    const prepared=await prepareDetectorSourceSeed({registrationPath,sourceRoot,outputRoot:contextRoot});
    const seeding={manifestPath:join(contextRoot,"seed-manifest.json"),sourceRoot:contextRoot,outputRoot:dataRoot};
    assert.equal((await seedDetectorArtifacts(seeding)).results.every(row=>row.result==="COPIED"),true);
    assert.equal((await seedDetectorArtifacts(seeding)).receiptResult,"RETAINED");
    const localSource=await exactSourceEvidence(dataRoot,prepared.registrationFile);
    assert.equal(localSource.exact,true);assert.equal(localSource.sourceSeedReceipt,true);
    const oldManifest=join(contextRoot,"retired.json");await writeFile(oldManifest,JSON.stringify({schemaVersion:1,contract:"topomare.rockdev.detector-artifact-seed.v1",kind:"SOURCE",artifacts:[]}),{mode:0o600});
    await assert.rejects(seedDetectorArtifacts({...seeding,manifestPath:oldManifest}),/invalid envelope/u);
    await generation.registerSourceV2(fixture.actor,sourceRegistration);
    const sourceEvidence=await readiness.evidence(sourceRegistration);
    assert.equal(sourceEvidence.sourceApproved,true);assert.equal(sourceEvidence.sourceArtifactsExact,true);assert.equal(sourceEvidence.sourceCurrent,true);
    assert.equal(sourceEvidence.scan,null);assert.equal(sourceEvidence.active,null);
    assert.equal((await readiness.evidence({...sourceRegistration,source:{...sourceRegistration.source,areaPlaceId:fixture.area}})).sourceRegistered,false);
    assert.equal((await readiness.evidence({...sourceRegistration,accessEvidence:{...sourceRegistration.accessEvidence,wayCount:2}})).sourceApproved,false);
    const created=await generation.create(fixture.actor,{mutationId:randomUUID(),baseProfileId:null,areaPlaceId:area,areaGeometryRevision:1,sourceReleaseId:release,
      name:"CNN fixture profile",changeReason:"Current model execution check",configuration:CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION});
    await generation.activate(fixture.actor,created.profile.profileId,{mutationId:randomUUID(),expectedActivationRevision:0,acknowledgeNoShadowComparison:true,reason:"Current fixture"});
    await assert.rejects(generation.createJob(fixture.actor,{mutationId:randomUUID(),areaPlaceId:area,mode:"AUTO_CREATE"}),{code:"eligible_model_required"});
    const locations=(await owner.query(`SELECT x,y,floor(ST_X(ST_Transform(ST_SetSRID(ST_Point(x,y),4326),3763))/2000)::int::text||':'||
      floor(ST_Y(ST_Transform(ST_SetSRID(ST_Point(x,y),4326),3763))/2000)::int::text AS block
      FROM generate_series(-7.08::numeric,-6.92::numeric,.02) x CROSS JOIN generate_series(39.05::numeric,39.09::numeric,.02) y`)).rows;
    const partition=block=>Number.parseInt(hash(block).slice(0,8),16)%3===2?"HOLDOUT":"TRAIN";
    const train=locations.find(item=>partition(item.block)==="TRAIN"),holdout=locations.find(item=>partition(item.block)==="HOLDOUT");
    assert.ok(train&&holdout);
    const labelled=Array.from({length:300},(_,index)=>({label:index<150?"POSITIVE":"NEGATIVE",location:
      (index<75 || (index>=150&&index<175))?holdout:train}));
    const publication=await generation.createJob(fixture.actor,{mutationId:randomUUID(),areaPlaceId:area,mode:"SHADOW"});
    assert.equal(publication.job.binding.modelVersion,null);
    const baseline=nativeRun(publication.job,labelled.map(item=>[Number(item.location.x),Number(item.location.y)]));
    await complete(baseline);
    const labels=labelled.map((item,index)=>({candidate_id:baseline.candidates[index].candidateId,review_id:randomUUID(),resolved_id:randomUUID(),label:item.label}));
    // Validated field evidence is simulated here; the actual upload/review writer
    // and exact photo binding already run immediately before this workflow.
    await owner.query(`WITH incoming AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS row(candidate_id uuid,review_id uuid,resolved_id uuid,label text))
      INSERT INTO rockdev.detector_candidate_reviews_v4(id,candidate_id,actor_user_id,label,note,evidence_photo_id,observation_location,observation_accuracy_metres,observed_at,potential,review_policy_version)
      SELECT incoming.review_id,incoming.candidate_id,review.actor_user_id,review.label,review.note,review.evidence_photo_id,candidate.location,5,clock_timestamp(),NULL,2
      FROM incoming JOIN rockdev.detector_candidate_reviews_v4 review ON review.candidate_id=CASE WHEN incoming.label='POSITIVE' THEN $2::uuid ELSE $3::uuid END
        AND review.label<>'UNSURE' JOIN rockdev.detector_candidates_v4 candidate ON candidate.id=incoming.candidate_id`,[JSON.stringify(labels),fixture.candidates[4],fixture.candidates[5]]);
    await owner.query(`WITH incoming AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS row(candidate_id uuid,review_id uuid,resolved_id uuid,label text))
      INSERT INTO rockdev.detector_resolved_labels_v4(id,candidate_id,review_id,label,evidence_photo_id,observation_location,observation_accuracy_metres,observed_at,sector_id,boulder_id,note,potential,review_policy_version)
      SELECT incoming.resolved_id,incoming.candidate_id,incoming.review_id,review.label,review.evidence_photo_id,candidate.location,5,review.observed_at,
        template.sector_id,template.boulder_id,review.note,NULL,2 FROM incoming
      JOIN rockdev.detector_candidate_reviews_v4 review ON review.id=incoming.review_id
      JOIN rockdev.detector_candidates_v4 candidate ON candidate.id=incoming.candidate_id
      JOIN rockdev.detector_resolved_labels_v4 template ON template.candidate_id=CASE WHEN incoming.label='POSITIVE' THEN $2::uuid ELSE $3::uuid END`,
    [JSON.stringify(labels),fixture.candidates[4],fixture.candidates[5]]);
    const freeze=()=>generation.freezeTrainingSnapshotV2(fixture.actor,{mutationId:randomUUID(),areaPlaceId:area,areaGeometryRevision:1,sourceReleaseId:release,cutoffAt:new Date().toISOString()});
    const publish=async(frozen,quality)=>{
      const modelVersion=`cnn-${randomUUID()}`,zero=Array(9).fill(0);
      const model={schemaVersion:1,contract:"topomare.rockdev.terrain-cnn.v1",modelVersion,inputSize:16,channelOrder:["slope","roughness","localRelief","curvature"],
        filters:Array.from({length:8},()=>({bias:0,kernels:{slope:zero,roughness:zero,localRelief:zero,curvature:zero}})),denseWeights:Array(8).fill(0),denseBias:0};
      const receipt={schemaVersion:1,contract:"topomare.rockdev.detector-training-receipt.v1",modelVersion,sourceReleaseIds:[release],snapshotId:frozen.snapshot.snapshotId,
        snapshotSha256:frozen.snapshot.snapshotSha256,split:{algorithm:"sha256-block-mod3-v1",blockSizeMetres:2000,
          ...Object.fromEntries([["TRAIN","trainingBlocks"],["HOLDOUT","holdoutBlocks"]].map(([partition,key])=>[key,[...new Set(
            [...frozen.snapshot.candidateLabels,...frozen.snapshot.manualBoulders.filter(row=>row.eligibility==="INCLUDED")].filter(row=>row.partition===partition).map(row=>row.spatialBlock))].sort()]))},
        code:{treeSha256:fake,trainerSha256:fake},trainerImageDigest:`sha256:${fake}`,
        hyperparameters:{filters:8,kernelSize:3,epochs:200,batchSize:32,learningRate:.001,l2:.0001,loss:"class-balanced-binary-cross-entropy",optimizer:"adam"},
        thresholds:{heuristic:.35,model:.5,ensemble:.55},holdout:quality,seed:Number.parseInt(frozen.snapshot.snapshotSha256.slice(0,8),16),modelSha256:hash(model),trainedAt:new Date().toISOString()};
      const publication={model,receipt,receiptSha256:hash(receipt)};
      assert.equal((await detector.publishModel(publication)).replayed,false);
      assert.equal((await detector.publishModel(publication)).replayed,true);
      return publication;
    };
    const weak=await publish(await freeze(),{truePositive:74,falsePositive:25,trueNegative:0,falseNegative:1,predictedPositives:99,precision:74/99});
    const weakJob=await generation.createJob(fixture.actor,{mutationId:randomUUID(),areaPlaceId:area,mode:"SHADOW"});
    assert.equal(weakJob.job.binding.modelVersion,weak.model.modelVersion);
    const weakRun=nativeRun(weakJob.job,[[-7,39]]);await complete(weakRun);
    await transaction(owner,null,()=>rejected(owner,`INSERT INTO rockdev.detector_model_activations_v4(id,area_binding_id,training_receipt_id,shadow_run_id,actor_service)
      SELECT $1,job.area_binding_id,receipt.id,$2,'rockdev.terrain-detector-worker' FROM rockdev.detector_jobs_v4 job
      JOIN rockdev.detector_training_receipts_v2 receipt ON receipt.model_version=job.model_version WHERE job.id=$3`,
    [randomUUID(),weakRun.runId,weakJob.jobId],/eligible independent v4 shadow/u));
    await assert.rejects(generation.createJob(fixture.actor,{mutationId:randomUUID(),areaPlaceId:area,mode:"AUTO_CREATE"}),{code:"eligible_model_required"});
    const strongSnapshot=await freeze();
    const strong=await publish(strongSnapshot,{truePositive:75,falsePositive:25,trueNegative:0,falseNegative:0,predictedPositives:100,precision:.75});
    const strongJob=await generation.createJob(fixture.actor,{mutationId:randomUUID(),areaPlaceId:area,mode:"SHADOW"});
    assert.equal(strongJob.job.binding.modelVersion,strong.model.modelVersion);
    const strongRun=nativeRun(strongJob.job,[[-7,39]]);await complete(strongRun);await generation.importRun(strongRun);
    const autoJobs=(await owner.query(`SELECT job FROM rockdev.detector_jobs_v4 WHERE mode='AUTO_CREATE' AND job->'binding'->>'areaPlaceId'=$1`,[area])).rows;
    assert.equal(autoJobs.length,1);
    assert.equal(autoJobs[0].job.binding.modelVersion,strong.model.modelVersion);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM rockdev.detector_model_activations_v4 WHERE shadow_run_id=$1`,[strongRun.runId])).rows[0].count,1);
    const sources=await administration.sources({areaPlaceId:area});
    assert.equal(sources.sources.length,1);assert.equal(sources.sources[0].current,true);
    assert.equal(sources.sources[0].sourceReleaseId,release);assert.equal(sources.sources[0].artifacts.length,4);
    assert.deepEqual(sources.sources[0].registeredBy,{kind:"PLATFORM_USER",subject:fixture.actor});
    assert.equal(JSON.stringify(sources).includes("objectKey"),false);
    assert.equal((await administration.sources({areaPlaceId:area,beforeSourceId:sources.sources[0].sourceRegistrationId})).sources.length,0);
    await assert.rejects(administration.sources({areaPlaceId:fixture.area,beforeSourceId:sources.sources[0].sourceRegistrationId}),{code:"job_not_found"});
    const modelViews=await administration.models({areaPlaceId:area});
    const activeView=modelViews.models.find(model=>model.modelVersion===strong.model.modelVersion);
    assert.equal(activeView.state,"ACTIVE");assert.equal(activeView.shadowGatePassed,true);
    assert.deepEqual(activeView.activation.actor,{kind:"SERVICE",name:"rockdev.terrain-detector-worker"});
    const status=await administration.status(area);
    assert.equal(status.hasCandidates,true);assert.equal(status.activeModelVersion,strong.model.modelVersion);
    assert.equal(status.activationGate.ready,true);assert.equal(status.trainingSnapshot.examples,300);
    const snapshotViews=await administration.snapshots({areaPlaceId:area});
    assert.equal(snapshotViews.snapshots.find(snapshot=>snapshot.snapshotId===strongSnapshot.snapshot.snapshotId).modelVersion,strong.model.modelVersion);
    checks.push("current 300-label publication and replay pass; 99-prediction shadow cannot activate; 100 predictions at 75% precision activate once and queue one current automatic job without legacy activation rows");
    const existing=[-6.92,39.02],busted=[-6.94,39.02];
    for(const [position,lifecycle] of [[existing,"SCOUTED"],[busted,"BUSTED"]]) {
      await owner.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by)
        VALUES($1,'SECTOR',$2,2,'Suppression fixture',$3,ST_GeomFromGeoJSON($4),ST_GeomFromGeoJSON($5),'PROVISIONAL','DIRECT',$6)`,
      [randomUUID(),area,lifecycle,at(position),footprint(position),fixture.actor]);
    }
    const positions=Array.from({length:101},(_,index)=>[-7.08+(index%15)*.007,38.92+Math.floor(index/15)*.007]);
    const automatic=nativeRun(autoJobs[0].job,[...positions,[Number(train.x),Number(train.y)],existing,busted,[-6,39],
      [positions[0][0]+.00001,positions[0][1]],[-7,38.99]]);
    automatic.candidates.at(-1).terrainChannels=channels(0);
    automatic.candidatesSha256=hash(automatic.candidates);
    const {receiptSha256:_digest,...body}=automatic;automatic.receiptSha256=hash(body);
    const result=await complete(automatic);
    assert.equal(result.automaticBatch.createdSectorIds.length,100);assert.ok(result.automaticBatch.remainingCount>0);
    const pendingView=(await administration.runs({areaPlaceId:area})).runs.find(run=>run.runId===automatic.runId);
    assert.equal(pendingView.canContinue,true);assert.equal(pendingView.counts.created,100);
    assert.equal(pendingView.counts.remaining,result.automaticBatch.remainingCount);
    assert.deepEqual(pendingView.queuedBy,{kind:"SERVICE",name:"rockdev.terrain-detector-worker"});
    assert.deepEqual((await generation.importRun(automatic)).automaticBatch,{...result.automaticBatch,replayed:true});
    const continuation={mutationId:randomUUID(),reason:"Finish the bounded current run"};
    const second=await connect();await second.query("SET ROLE rockdev_api");
    const otherGeneration=new RockdevDetectorGenerationService(poolFor(second));
    const resumed=await Promise.all([generation.continueAutomaticRun(fixture.actor,automatic.runId,continuation),otherGeneration.continueAutomaticRun(fixture.actor,automatic.runId,continuation)]);
    assert.deepEqual(resumed[0].createdSectorIds,resumed[1].createdSectorIds);assert.equal(resumed[0].createdSectorIds.length,1);
    assert.equal(resumed[0].remainingCount,0);assert.notEqual(resumed[0].replayed,resumed[1].replayed);await second.end();
    const completedView=(await administration.runs({areaPlaceId:area})).runs.find(run=>run.runId===automatic.runId);
    assert.equal(completedView.canContinue,false);assert.equal(completedView.counts.created,101);
    assert.equal(completedView.counts.remaining,0);assert.equal(completedView.counts.suppressed,5);
    const releaseEvidence=await readiness.evidence(sourceRegistration);
    assert.equal(releaseEvidence.active.createdSectorCount,101);assert.equal(releaseEvidence.active.remainingCount,0);
    const workerProof=async run=>{
      const job=(await owner.query("SELECT job_sha256 FROM rockdev.detector_jobs_v4 WHERE id=$1",[run.jobId])).rows[0];
      const generated=Buffer.from("simulated native output");
      await writeFile(join(dataRoot,"runs",`${job.job_sha256}.v4-run.json`),canonicalJson(run));
      await writeFile(join(dataRoot,"runs",`${job.job_sha256}.cliff-toe.json`),generated);
      await writeFile(join(dataRoot,"receipts",`${job.job_sha256}.v4.json`),JSON.stringify({schemaVersion:4,contract:"topomare.rockdev.terrain-detector-receipt.v4",
        jobSha256:job.job_sha256,runId:run.runId,receiptSha256:run.receiptSha256,generatedCandidateSetSha256:hash(generated.toString()),submittedAt:new Date().toISOString()}));
    };
    await workerProof(strongRun);await workerProof(automatic);
    const proof={exactSourceArtifacts:localSource.exact,sourceSeedReceipt:localSource.sourceSeedReceipt,
      scanReceipt:await workerReceiptExists(dataRoot,releaseEvidence.scan),shadowReceipt:await workerReceiptExists(dataRoot,releaseEvidence.active.shadow),
      automaticReceipt:await workerReceiptExists(dataRoot,releaseEvidence.active.automatic)};
    assert.equal(validateDetectorRolloutStage("ACTIVE",releaseEvidence,proof).includes("active_model"),true);
    await writeFile(join(dataRoot,"runs",`${releaseEvidence.active.automatic.jobSha256}.v4-run.json`),"altered");
    assert.equal(await workerReceiptExists(dataRoot,releaseEvidence.active.automatic),false);
    await writeFile(join(dataRoot,"inputs",sourceRegistration.source.artifacts[1].fileName),"altered");
    await assert.rejects(seedDetectorArtifacts(seeding),/conflicts with immutable detector content/u);
    checks.push("current source context/seeder/readiness preserves exact replay, rejects retired manifests/crossed source approval/conflicting bytes, and binds ACTIVE to exact current v4 API and retained worker run bytes");
    const mapCandidates=await detector.candidates({west:-7.1,south:38.9,east:-6.9,north:39.1,limit:1000,offset:0});
    const filtered=mapCandidates.candidates.find(candidate=>candidate.candidateId===automatic.candidates.at(-1).candidateId);
    assert.equal(filtered.modelScore!==null,true);assert.equal(filtered.status,"UNREVIEWED");
    await assert.rejects(generation.continueAutomaticRun(fixture.actor,automatic.runId,{...continuation,reason:"Changed input"}),{code:"run_conflict"});
    const decisions=(await owner.query(`SELECT decision,count(*)::int AS count FROM rockdev.detector_candidate_decisions_v4 decision
      JOIN rockdev.detector_candidates_v4 candidate ON candidate.id=decision.candidate_id WHERE candidate.run_id=$1 GROUP BY decision`,[automatic.runId])).rows;
    assert.equal(decisions.find(row=>row.decision==="CREATED").count,101);
    assert.equal(decisions.reduce((sum,row)=>sum+row.count,0),106);
    for(const decision of ["SUPPRESSED_FIELD_NEGATIVE","SUPPRESSED_BUSTED","SUPPRESSED_EXISTING","OUTSIDE_AREA"]) assert.ok(decisions.some(row=>row.decision===decision));
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM rockdev.development_place_containers WHERE created_by_service='rockdev.terrain-detector-worker'
      AND parent_id=$1 AND lifecycle='POTENTIAL_UNVISITED' AND created_by IS NULL`,[area])).rows[0].count,101);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM rockdev.field_projection_intents intent
      JOIN rockdev.development_place_containers place ON place.id=intent.container_place_id
      WHERE place.parent_id=$1 AND place.created_by_service='rockdev.terrain-detector-worker' AND intent.assigned_actor_user_id=$2`,[area,fixture.actor])).rows[0].count,101);
    await transaction(owner,null,async()=>{
      await rejected(owner,"UPDATE rockdev.detector_candidate_model_scores_v4 SET model_score=.9 WHERE candidate_id=$1",[automatic.candidates[0].candidateId],/immutable/u);
      await rejected(owner,`INSERT INTO rockdev.detector_candidate_decisions_v4(candidate_id,batch_id,decision,detail)
        VALUES($1,$2,'OUTSIDE_AREA','{}')`,[automatic.candidates.at(-1).candidateId,result.automaticBatch.batchId],/sealed/u);
      await rejected(owner,`UPDATE rockdev.development_place_containers SET projection_actor_user_id=$1,aggregate_revision=aggregate_revision+1 WHERE id=$2`,
        [fixture.otherActor,result.automaticBatch.createdSectorIds[0]],/immutable/u);
    });
    checks.push("fixed CNN scoring rejects a heuristic failure; current automatic runs create only 100 unvisited Sectors per batch, suppress negative/busted/existing/nearby/outside targets, and concurrent continuation/replay creates the final Sector once with service attribution");
    await owner.query(`INSERT INTO rockdev.detector_training_staleness_events_v2(id,snapshot_id,reason,target_id,evidence_sha256)
      VALUES($1,$2,'SOURCE_REVISION_CHANGED',$3,$4)`,[randomUUID(),strongSnapshot.snapshot.snapshotId,release,hash(randomUUID())]);
    assert.equal((await detector.publishModel(strong)).replayed,true);
    assert.equal((await administration.models({areaPlaceId:area})).models.find(model=>model.modelVersion===strong.model.modelVersion).state,"STALE");
    assert.equal((await administration.status(area)).activeModelVersion,null);
    assert.equal((await readiness.evidence(sourceRegistration)).active,null);
    checks.push("current administration reads expose bounded source/model/snapshot/run headers and service actors, reject crossed cursors, show exact batch progress and actual map scores, and stop reporting a stale CNN as active");
    assert.equal((await generation.continueAutomaticRun(fixture.actor,automatic.runId,continuation)).replayed,true);
    await assert.rejects(generation.continueAutomaticRun(fixture.actor,automatic.runId,{...continuation,mutationId:randomUUID()}),{code:"eligible_model_required"});
    await assert.rejects(generation.createJob(fixture.actor,{mutationId:randomUUID(),areaPlaceId:area,mode:"AUTO_CREATE"}),{code:"eligible_model_required"});
    checks.push("stale current CNN evidence prevents new automatic batches/jobs while exact retained batch retries remain recoverable");
    // Extend this already-required CNN fixture with just two manual examples.
    const manualIds=[];
    for (const kind of ["TRAIN","HOLDOUT"]) {
      const position=locations.find(item=>partition(item.block)===kind && item.block!==train.block && item.block!==holdout.block);
      assert.ok(position);const location=at([Number(position.x),Number(position.y)]),sector=randomUUID(),boulder=randomUUID();manualIds.push(boulder);
      await owner.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by)
        VALUES($1,'SECTOR',$2,2,'LNEG manual example','SCOUTED',ST_GeomFromGeoJSON($3),ST_GeomFromGeoJSON($4),'CURATED','DIRECT',$5)`,
        [sector,area,location,footprint(location.coordinates),fixture.actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,name,created_by,source_kind,place_epoch,parent_place_id,location,position_source,creation_origin)
        VALUES($1,'LNEG manual positive',$2,'DIRECT',2,$3,ST_GeomFromGeoJSON($4),'MANUAL','DIRECT')`,[boulder,fixture.actor,sector,location]);
      const work=await generation.nextManualBoulderWork();assert.equal(work.boulderId,boulder);
      const item={schemaVersion:1,contract:"topomare.rockdev.manual-boulder-feature-evidence.v1",evidenceId:randomUUID(),
        workId:work.workId,boulderId:boulder,geometryRevision:work.geometryRevision,areaBindingId:work.areaBindingId,sourceReleaseId:release,
        extractorImageDigest:`sha256:${fake}`,extractedAt:new Date().toISOString(),eligibility:"INCLUDED",channels:channels(.8),featureSha256:hash(channels(.8)),spatialBlock:position.block};
      await generation.importManualBoulderEvidence({...item,evidenceSha256:hash(item)});
    }
    const lnegSnapshot=await freeze();
    const lnegModel=await publish(lnegSnapshot,{truePositive:75,falsePositive:25,trueNegative:0,falseNegative:1,predictedPositives:100,precision:.75});
    const trainingReceipt=(await owner.query("SELECT id FROM rockdev.detector_training_receipts_v2 WHERE model_version=$1",[lnegModel.model.modelVersion])).rows[0].id;
    const lneg=new RockdevLnegShadowService(poolFor(api)),contextId=randomUUID();
    const projected=(await owner.query("SELECT ST_AsGeoJSON(ST_Transform(ST_GeomFromGeoJSON($1),3763),9,0)::jsonb AS geometry",[areaGeometry])).rows[0].geometry;
    const feature={ordinal:0,providerFeatureId:"reviewed:lithology",featureKind:"LITHOLOGY",geometry:projected,
      lithology:"carbonate",geologicalSystem:"Jurassic",sourcePropertiesSha256:fake};
    const features=[{...feature,featureSha256:hash(feature)}];
    const batch={batchId:randomUUID(),contextReleaseId:contextId,
      features,featureBatchSha256:hash(features),pageCount:1,responseBytes:JSON.stringify(features).length,acquiredAt:new Date().toISOString(),toolImageDigest:`sha256:${fake}`};
    const context={mutationId:randomUUID(),release:{schemaVersion:1,contract:"topomare.rockdev.lneg-detector-context.v1",contextReleaseId:contextId,
      sourceMetadataUrl:"https://fixture.example/lneg/metadata",lithologyCollectionSha256:fake,faultCollectionSha256:fake,featureBatchSha256:batch.featureBatchSha256,
      coordinateReferenceSystem:"EPSG:3763",scaleDenominator:1000000,usageClass:"NON_COMMERCIAL",registeredAt:new Date().toISOString()},
      lithologyCollectionId:"lithology",faultCollectionId:"faults"};
    context.sourceReviewSha256=hash({contract:"topomare.rockdev.lneg-context-source-review.v1",release:context.release,lithologyCollectionId:context.lithologyCollectionId,faultCollectionId:context.faultCollectionId});
    await lneg.registerContextSource(fixture.actor,context);await lneg.importFeatureBatch(batch);
    const prepare={mutationId:randomUUID(),trainingReceiptId:trainingReceipt,generationProfileId:created.profile.profileId,
      candidateRunId:strongRun.runId,contextReleaseId:contextId,featureBatchId:batch.batchId,regularization:.0001};
    const peer=await connect();await peer.query("SET ROLE rockdev_api");
    let input;
    try {
      const pair=await Promise.all([lneg.prepareExperiment(fixture.actor,prepare),new RockdevLnegShadowService(poolFor(peer)).prepareExperiment(fixture.actor,prepare)]);
      assert.equal(pair[0].inputSha256,pair[1].inputSha256);assert.notEqual(pair[0].replayed,pair[1].replayed);
      input={...pair[0],replayed:false};
    } finally {await peer.end();}
    assert.equal(input.input.examples.length,152);assert.equal(input.input.candidates.length,1);
    const contextHistory=await lneg.listContexts();
    assert.equal(contextHistory.batches.find(row=>row.batchId===batch.batchId).sourceReviewSha256,context.sourceReviewSha256);
    assert.equal((await lneg.listContexts({beforeId:batch.batchId})).batches.length,0);
    assert.equal((await lneg.listInputs()).inputs.find(row=>row.experimentId===input.input.experimentId).published,false);
    assert.deepEqual(new Set(input.input.examples.filter(row=>row.truth).map(row=>row.subjectId)),new Set(manualIds));
    assert.ok(input.input.examples.filter(row=>!row.truth).every(row=>row.sourceKind==="CANDIDATE_LABEL"));
    assert.ok(input.input.examples.every(row=>row.geology.lithology==="carbonate"));
    assert.notEqual(input.input.candidates[0].baselineScore,strongRun.candidates[0].weightedScore);
    assert.equal(JSON.stringify(input).includes('"channels"'),false);
    assert.deepEqual(await lneg.prepareExperiment(fixture.actor,prepare),{...input,replayed:true});
    await assert.rejects(lneg.prepareExperiment(fixture.actor,{...prepare,regularization:.1}),{code:"experiment_conflict"});
    const publicationLneg=buildCurrentLnegPublication(input,fake),altered=structuredClone(publicationLneg);altered.scores[0].experimentalGeologyScore=.123;
    await assert.rejects(lneg.publishExperiment(fixture.actor,altered),{code:"experiment_metric_mismatch"});
    const published=await lneg.publishExperiment(fixture.actor,publicationLneg);assert.equal(published.replayed,false);
    assert.deepEqual(await lneg.publication(input.input.experimentId),publicationLneg);
    await new RockdevLegacyArchiveService(poolFor(api)).evidence({category:"DETECTOR",limit:100});
    assert.equal((await lneg.publishExperiment(fixture.otherActor,publicationLneg)).publishedBy,fixture.actor);
    const visible=new RockdevOperationalDetectorService(poolFor(api),fixture.actor,undefined,()=>new Date(),true,true);
    const beforeMap=await detector.candidates({west:-7.1,south:38.9,east:-6.9,north:39.1,limit:1000,offset:0});
    const afterMap=await visible.candidates({west:-7.1,south:38.9,east:-6.9,north:39.1,limit:1000,offset:0});
    assert.deepEqual(afterMap.candidates.map(row=>[row.candidateId,row.ensembleScore]),beforeMap.candidates.map(row=>[row.candidateId,row.ensembleScore]));
    assert.equal(afterMap.candidates.find(row=>row.candidateId===strongRun.candidates[0].candidateId).experimentalGeology.experimentId,input.input.experimentId);
    const review={schemaVersion:3,candidateId:strongRun.candidates[0].candidateId,label:"UNSURE",visibleExperimentId:input.input.experimentId};
    await assert.rejects(visible.reviewCandidate(fixture.actor,{...review,visibleExperimentId:undefined}),{code:"review_conflict"});
    await visible.reviewCandidate(fixture.actor,review);assert.equal((await visible.reviewCandidate(fixture.actor,review)).replayed,true);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.lneg_exposure_audit_v2 WHERE experiment_id=$1",[input.input.experimentId])).rows[0].count,1);
    await transaction(owner,null,async()=>{
      await rejected(owner,"UPDATE rockdev.lneg_training_inputs_v2 SET input='{}' WHERE id=$1",[input.input.experimentId],/immutable/u);
      await rejected(owner,`INSERT INTO rockdev.lneg_experimental_scores_v2 SELECT experiment_id,$2,baseline_score,experimental_geology_score,score_features_sha256,geology
        FROM rockdev.lneg_experimental_scores_v2 WHERE experiment_id=$1`,[input.input.experimentId,automatic.candidates[0].candidateId],/sealed publication/u);
      await rejected(owner,`INSERT INTO rockdev.lneg_context_derivation_batches(id,mutation_id,request_sha256,context_source_id,feature_batch_id,candidate_count,candidate_context_sha256,derived_by,derived_at)
        VALUES($1,$2,$3,$4,$5,0,$3,$6,clock_timestamp())`,[randomUUID(),randomUUID(),fake,contextId,batch.batchId,fixture.actor],/retired LNEG/u);
    });
    const pending=await lneg.prepareExperiment(fixture.actor,{...prepare,mutationId:randomUUID()});
    const inputPage=await lneg.listInputs({limit:1});assert.equal(inputPage.inputs.length,1);assert.ok(inputPage.nextBeforeId);
    assert.equal((await lneg.listInputs({limit:1,beforeId:inputPage.nextBeforeId})).inputs.length,1);
    assert.equal((await lneg.listInputs()).inputs.find(row=>row.experimentId===input.input.experimentId).published,true);
    assert.equal((await lneg.listExperiments()).experiments.find(row=>row.experiment.experimentId===input.input.experimentId).current,true);
    await owner.query(`INSERT INTO rockdev.detector_training_staleness_events_v2(id,snapshot_id,reason,target_id,evidence_sha256)
      VALUES($1,$2,'SOURCE_REVISION_CHANGED',$3,$4)`,[randomUUID(),lnegSnapshot.snapshot.snapshotId,release,hash(randomUUID())]);
    assert.equal((await lneg.publishExperiment(fixture.actor,publicationLneg)).replayed,true);
    assert.equal((await lneg.runExperiment(fixture.otherActor,input.input.experimentId)).publishedBy,fixture.actor);
    assert.equal((await lneg.prepareExperiment(fixture.actor,prepare)).replayed,true);
    await assert.rejects(lneg.runExperiment(fixture.actor,pending.input.experimentId),{code:"experiment_binding_mismatch"});
    assert.equal((await lneg.listExperiments()).experiments.find(row=>row.experiment.experimentId===input.input.experimentId).current,false);
    assert.equal((await visible.candidates({west:-7.1,south:38.9,east:-6.9,north:39.1,limit:1000,offset:0})).candidates.find(row=>row.candidateId===review.candidateId).experimentalGeology,undefined);
    assert.equal((await visible.reviewCandidate(fixture.actor,review)).replayed,true);
    checks.push("current LNEG prepares only manual positives/policy-2 negatives on one retained CNN baseline; deterministic publication, immutable score bindings, review exposure and stale-safe replay pass without changing production ranks or using retired writers");

  } finally { await api.query("RESET ROLE");await api.end(); await rm(seedRoot,{recursive:true,force:true}); }
}
