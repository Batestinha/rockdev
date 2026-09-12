import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { canonicalJson, CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION } from "../../packages/contracts/src/index.ts";
import { tuningDigest } from "../../packages/detector-tuning/src/index.ts";
import { RockdevDetectorGenerationService } from "../../services/api/src/rockdev/detector-generation-service.ts";
import { RockdevDetectorTuningService } from "../../services/api/src/rockdev/detector-tuning-service.ts";
import { rejected, transaction } from "./current-place-workflows-fixture.mjs";

const imageDigest = `sha256:${"d".repeat(64)}`;
const poolFor = client => ({ query: (...args) => client.query(...args),
  connect: async () => ({ query: (...args) => client.query(...args), release() {} }) });

// Reuses the current-place database, actors and transaction helpers. Native
// source bytes and their reader attestation are explicit fixtures at this gate.
export async function verifyDetectorTuning(owner, fixture, checks, connect, { cutoffReady }) {
  const api = await connect(); await api.query("SET ROLE rockdev_api");
  const generation = new RockdevDetectorGenerationService(poolFor(api));
  const tuning = new RockdevDetectorTuningService(poolFor(api), { imageDigest });
  try {
    if (!cutoffReady) {
      await tuning.setPolicy(fixture.actor,fixture.area,{ mutationId:randomUUID(),expectedRevision:0,enabled:false,reason:"Pre-cutoff pause" });
      await assert.rejects(tuning.setPolicy(fixture.actor,fixture.area,{ mutationId:randomUUID(),expectedRevision:1,enabled:true,reason:"Too early" }),/tuning_cutoff_required/u);
      assert.deepEqual((await tuning.status(fixture.area)).blockedReasons,["POLICY_PAUSED","CUTOFF_REQUIRED"]);
      assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_jobs")).rows[0].count,0);
      checks.push("tuning policies remain paused before cutoff and rejected enablement creates no work");
      return;
    }
    {
      const region = randomUUID(), area = randomUUID(), sector = randomUUID();
      const geometry = { type: "Polygon", coordinates: [[[-9.1,37.9],[-8.9,37.9],[-8.9,38.1],[-9.1,38.1],[-9.1,37.9]]] };
      for (const [id,kind,parent,depth] of [[region,"REGION",null,0],[area,"AREA",region,1],[sector,"SECTOR",area,2]]) {
        await owner.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by)
          VALUES($1,$2,$3,$4,'Tuning fixture','SCOUTED',ST_SetSRID(ST_MakePoint(-9,38),4326),ST_GeomFromGeoJSON($5),'CURATED','DIRECT',$6)`,
        [id,kind,parent,depth,geometry,fixture.actor]);
      }
      const release = randomUUID(), manifestSha256 = tuningDigest(release), now = new Date().toISOString();
      await owner.query(`INSERT INTO rockdev.geospatial_source_releases(id,region_id,provider,dataset,manifest_sha256,first_observed_at)
        VALUES($1,'tuning-fixture','Fixture provider','Fixture terrain',$2,$3)`, [release,manifestSha256,now]);
      const source = { schemaVersion: 2, contract: "topomare.rockdev.detector-source.v2", sourceReleaseId: release,
        areaPlaceId: area, areaGeometryRevision: 1, sourceManifestSha256: manifestSha256, approvedAt: now,
        artifacts: ["SOURCE_MANIFEST","LIDAR_COG","LAND_AOI","ACCESS_WAYS"].map(kind => ({ kind,
          fileName: `${release}-${kind}.fixture`, sha256: kind === "SOURCE_MANIFEST" ? manifestSha256 : tuningDigest(`${release}:${kind}`), byteSize: 100 })) };
      await generation.registerSourceV2(fixture.actor, { source, accessEvidence: { osmSnapshotAt: now, coordinateReferenceSystem: "EPSG:3763",
        includedHighwayClasses: ["path"], excludedHighwayClasses: ["motorway","motorway_link","construction","proposed","platform"], wayCount: 1 } });
      const created = await generation.create(fixture.actor, { mutationId: randomUUID(), baseProfileId: null, areaPlaceId: area,
        areaGeometryRevision: 1, sourceReleaseId: release, name: "Tuning incumbent", changeReason: "Isolated current tuning fixture",
        configuration: CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION });
      assert.deepEqual(created.profile.createdBy, { kind: "PLATFORM_USER", subject: fixture.actor });
      const activationRequest = { mutationId: randomUUID(), expectedActivationRevision: 0, acknowledgeNoShadowComparison: true, reason: "Initial fixture profile" };
      const activation = await generation.activate(fixture.actor, created.profile.profileId, activationRequest);
      assert.deepEqual(activation.activatedBy, { kind: "PLATFORM_USER", subject: fixture.actor });
      assert.equal((await generation.activate(fixture.actor, created.profile.profileId, activationRequest)).replayed, true);
      const paused = await tuning.status(area);
      assert.equal(paused.policy.revision, 1); assert.equal(paused.policy.enabled, false);
      assert.equal(paused.policy.manualActivationId, activation.activationId);
      assert.deepEqual(paused.blockedReasons, ["POLICY_PAUSED","SOURCE_COVERAGE_REQUIRED"]);
      assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_jobs")).rows[0].count, 0);
      fixture.tuning = { region,area,sector,profile:created.profile.profileId,source,activation };
      checks.push("manual activation retains Platform attribution and appends its initial pause once, including activation replay");
    }
    const { area,sector,profile,source } = fixture.tuning;
    assert.equal(await tuning.nextSourceWork(),null);
    const update = { mutationId: randomUUID(), expectedRevision: 1, enabled: true, reason: "Explicit fixture enablement" };
    const changed = await tuning.setPolicy(fixture.actor,area,update);
    assert.equal(changed.policy.revision, 2); assert.equal(changed.replayed,false);
    assert.deepEqual(await tuning.setPolicy(fixture.actor,area,update),{ ...changed,replayed:true });
    await assert.rejects(tuning.setPolicy(fixture.actor,area,{ ...update,reason:"Crossed replay" }),/tuning_policy_conflict/u);
    assert.deepEqual((await tuning.status(area)).blockedReasons,["SOURCE_COVERAGE_REQUIRED"]);
    const sourceRow = (await owner.query(`SELECT r.id,b.id AS binding FROM rockdev.detector_source_registrations_v2 r
      JOIN rockdev.detector_area_bindings b ON b.id=r.area_binding_id WHERE b.area_place_id=$1`,[area])).rows[0];
    const sourceWork = await tuning.nextSourceWork();
    assert.equal(sourceWork.sourceRegistrationId,sourceRow.id);
    const { sourceWorkSha256,...workBody } = sourceWork;
    assert.equal(sourceWorkSha256,tuningDigest(workBody));
    const artifacts = Object.fromEntries(source.artifacts.map(item=>[item.kind,item.sha256]));
    const coverage = (await owner.query(`SELECT ST_AsGeoJSON(ST_Multi(ST_Transform(footprint,3763)),15,0)::jsonb AS geometry
      FROM rockdev.development_place_containers WHERE id=$1`,[area])).rows[0].geometry;
    const coverageReceipt = { schemaVersion:1,contract:"topomare.rockdev.detector-tuning-coverage.v1",sourceRegistrationId:sourceRow.id,
      sourceArtifactDigests:artifacts,sourceWorkSha256,coverage,readerImageDigest:imageDigest };
    const coverageSql = `INSERT INTO rockdev.detector_tuning_source_coverage(source_registration_id,source_artifact_digests,coverage_json,
      coverage,reader_image_digest,receipt,receipt_sha256,actor_service) VALUES($1,$2,$3::jsonb,ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),3763)),$4,$5,$6,'fixture.source-reader')`;
    await transaction(owner,null,async()=>{
      await rejected(owner,coverageSql,[sourceRow.id,{ ...artifacts,LAND_AOI:"e".repeat(64) },coverage,imageDigest,coverageReceipt,tuningDigest(coverageReceipt)],/exact approved artifacts/u);
      const crossed = { ...coverageReceipt,sourceWorkSha256:"e".repeat(64) };
      await rejected(owner,coverageSql,[sourceRow.id,artifacts,coverage,imageDigest,crossed,tuningDigest(crossed)],/exact approved artifacts/u);
    });
    for (const difference of [{ sourceWorkSha256:"e".repeat(64) },{ readerImageDigest:`sha256:${"e".repeat(64)}` },
      { sourceArtifactDigests:{ ...artifacts,LAND_AOI:"e".repeat(64) } }]) {
      await assert.rejects(tuning.importSourceCoverage(canonicalJson({ ...coverageReceipt,...difference })),/tuning_coverage_binding_mismatch/u);
    }
    await assert.rejects(tuning.importSourceCoverage(JSON.stringify(coverageReceipt)),/tuning_coverage_not_canonical/u);
    const imported = await tuning.importSourceCoverage(canonicalJson(coverageReceipt));
    assert.deepEqual(imported,{ sourceRegistrationId:sourceRow.id,receiptSha256:tuningDigest(coverageReceipt),replayed:false });
    assert.deepEqual(await tuning.importSourceCoverage(canonicalJson(coverageReceipt)),{ ...imported,replayed:true });
    assert.equal(await tuning.nextSourceWork(),null);
    await assert.rejects(tuning.importSourceCoverage(canonicalJson({ ...coverageReceipt,sourceWorkSha256:"e".repeat(64) })),/tuning_coverage_conflict/u);
    assert.equal((await owner.query(`SELECT count(*)::int AS count FROM rockdev.detector_tuning_audit a
      JOIN rockdev.detector_tuning_outbox o ON o.event_id=a.id WHERE a.target_id=$1 AND a.actor_service='rockdev.detector-tuning'`,[sourceRow.id])).rows[0].count,1);
    checks.push("source indexing uses the restricted API, verifies canonical artifact/work/image bindings and imports once with atomic audit/outbox");
    const boulder = randomUUID();
    await owner.query(`INSERT INTO rockdev.boulders(id,name,source_feature_id,current_source_version,created_by,source_kind,
      place_epoch,parent_place_id,location,position_source,creation_origin)
      VALUES($1,'Current human tuning positive',NULL,NULL,$2,'DIRECT',2,$3,ST_SetSRID(ST_MakePoint(-9,38),4326),'MANUAL','DIRECT')`,
    [boulder,fixture.actor,sector]);
    const insufficient = await tuning.status(area);
    assert.equal(insufficient.readiness.positive,1); assert.equal(insufficient.readiness.negative,0); assert.equal(insufficient.readiness.ready,false);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_snapshots")).rows[0].count,0);
    checks.push("real tuning readiness requires exact source coverage and current human evidence; insufficient evidence creates no snapshot or job");

    const competitor = await connect(); await competitor.query("SET ROLE rockdev_api");
    try {
      const second = new RockdevDetectorTuningService(poolFor(competitor),{imageDigest});
      const responses = await Promise.allSettled([tuning,second].map(service=>service.setPolicy(fixture.actor,area,
        { mutationId:randomUUID(),expectedRevision:2,enabled:false,reason:"Concurrent pause" })));
      assert.equal(responses.filter(result=>result.status==="fulfilled").length,1);
      assert.match(responses.find(result=>result.status==="rejected").reason.message,/tuning_policy_conflict/u);
    } finally { await competitor.end(); }
    const resume = await tuning.setPolicy(fixture.actor,area,{mutationId:randomUUID(),expectedRevision:3,enabled:true,reason:"Explicit resume"});
    assert.equal(resume.policy.revision,4);
    const nextActivation = await generation.activate(fixture.actor,profile,{mutationId:randomUUID(),expectedActivationRevision:1,
      acknowledgeNoShadowComparison:true,reason:"Manual reversion pauses tuning"});
    const manualPause = await tuning.status(area);
    assert.equal(manualPause.policy.enabled,false); assert.equal(manualPause.policy.revision,5);
    assert.equal(manualPause.policy.manualActivationId,nextActivation.activationId);
    const events = await owner.query(`SELECT count(*)::int AS count FROM rockdev.detector_tuning_audit a
      JOIN rockdev.detector_tuning_outbox o ON o.event_id=a.id WHERE a.target_id=$1`,[area]);
    assert.equal(events.rows[0].count,5);
    checks.push("independent API connections enforce tuning policy CAS and replay; manual activation atomically pauses and audits the policy");

    const serviceProfile = randomUUID();
    await transaction(owner,null,async()=>{
      await rejected(owner,"UPDATE rockdev.detector_tuning_policies SET enabled=true WHERE area_place_id=$1",[area],/immutable/u);
      await rejected(owner,"TRUNCATE rockdev.detector_tuning_policies CASCADE",[],/immutable/u);
      const mutation = randomUUID();
      const insert = `INSERT INTO rockdev.detector_generation_profiles(id,mutation_id,base_profile_id,area_binding_id,source_registration_id,
        name,algorithm,configuration,configuration_sha256,change_reason,created_by,created_by_service)
        SELECT $1,$2,id,area_binding_id,source_registration_id,$3,algorithm,configuration,configuration_sha256,
          'Service attribution fixture',$4,$5 FROM rockdev.detector_generation_profiles WHERE id=$6`;
      await rejected(owner,insert,[randomUUID(),mutation,"Invalid double actor",fixture.actor,"rockdev.detector-tuning",profile],/actor_exclusive/u);
      await rejected(owner,insert,[randomUUID(),mutation,"Invalid absent actor",null,null,profile],/actor_exclusive/u);
      await owner.query(insert,[serviceProfile,mutation,"Service child",null,"rockdev.detector-tuning",profile]);
      await rejected(owner,insert,[randomUUID(),mutation,"Repeated service mutation",null,"rockdev.detector-tuning",profile],/service_mutation/u);
      await rejected(owner,`INSERT INTO rockdev.detector_generation_activations(id,mutation_id,request_sha256,area_binding_id,profile_id,profile_digest,
        activation_revision,acknowledged_no_shadow_comparison,reason,activated_by_service)
        SELECT $1,$2,$3,area_binding_id,id,configuration_sha256,3,true,'Forbidden automatic bypass','rockdev.detector-tuning'
        FROM rockdev.detector_generation_profiles WHERE id=$4`,[randomUUID(),randomUUID(),tuningDigest("bypass"),profile],/automatic tuning activation/u);
    });
    assert.deepEqual((await generation.read(serviceProfile)).createdBy,{kind:"SERVICE",name:"rockdev.detector-tuning"});
    checks.push("tuning history remains immutable; actors are exclusive, service mutations are idempotent and automatic activation cannot bypass paired validation");
    await tuning.setPolicy(fixture.actor,area,{ mutationId:randomUUID(),expectedRevision:5,enabled:true,reason:"Check source supersession" });
    const newerRelease = randomUUID(), newerManifest = tuningDigest(newerRelease);
    await owner.query(`INSERT INTO rockdev.geospatial_source_releases(id,region_id,provider,dataset,manifest_sha256,first_observed_at)
      VALUES($1,'tuning-fixture','Fixture provider','New fixture terrain',$2,clock_timestamp())`,[newerRelease,newerManifest]);
    await generation.registerSourceV2(fixture.actor,{ source:{ ...source,sourceReleaseId:newerRelease,sourceManifestSha256:newerManifest,
      approvedAt:new Date(Date.parse(source.approvedAt)-86_400_000).toISOString(),
      artifacts:source.artifacts.map(artifact=>({ ...artifact,fileName:`${newerRelease}-${artifact.kind}.fixture`,
        sha256:artifact.kind==="SOURCE_MANIFEST"?newerManifest:artifact.sha256 })) },
      accessEvidence:{ osmSnapshotAt:new Date(Date.parse(source.approvedAt)-86_400_000).toISOString(),coordinateReferenceSystem:"EPSG:3763",includedHighwayClasses:["path"],
        excludedHighwayClasses:["motorway","motorway_link","construction","proposed","platform"],wayCount:1 } });
    assert.equal(await tuning.nextSourceWork(),null);
    assert.deepEqual((await tuning.status(area)).blockedReasons,["CURRENT_PROFILE_SOURCE_REQUIRED"]);
    checks.push("source supersession follows database binding order even when the new release has an earlier supplied approval date");
  } finally { await api.end(); }
}
