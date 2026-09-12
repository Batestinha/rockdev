import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { canonicalJson, CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION, RockdevTuningWorkSchema, RockdevTuningTrainingPageSchema } from "../../packages/contracts/src/index.ts";
import { tuningDigest, tuningSpatialPartition, runTuningSearch, tuningFailureReceipt } from "../../packages/detector-tuning/src/index.ts";
import { RockdevDetectorGenerationService } from "../../services/api/src/rockdev/detector-generation-service.ts";
import { RockdevDetectorTuningService } from "../../services/api/src/rockdev/detector-tuning-service.ts";
import { registerDetectorTuningRoutes } from "../../services/api/src/rockdev/detector-tuning-routes.ts";
import { DetectorTuningWorker } from "../../services/detector-tuning-worker/src/worker.ts";
import { rejected, transaction } from "./current-place-workflows-fixture.mjs";

const imageDigest = `sha256:${"d".repeat(64)}`;
const tuningToken = "dedicated-tuning-fixture-token-000001";
const failureEvidence = {code:"fixture_native_failed",errorSha256:"a".repeat(64),exitCode:1,signal:null,
  stdoutSha256:"b".repeat(64),stderrSha256:"c".repeat(64),stderrExcerpt:"Fixture native error"};
const poolFor = client => ({ query: (...args) => client.query(...args),
  connect: async () => ({ query: (...args) => client.query(...args), release() {} }) });

// Reuses the current-place database, actors and transaction helpers. Native
// source bytes and their reader attestation are explicit fixtures at this gate.
export async function verifyDetectorTuning(owner, fixture, checks, connect, { cutoffReady }) {
  const api = await connect(); await api.query("SET ROLE rockdev_api");
  const generation = new RockdevDetectorGenerationService(poolFor(api));
  const tuning = new RockdevDetectorTuningService(poolFor(api), { imageDigest,token:tuningToken });
  try {
    if (!cutoffReady) {
      await assert.rejects(tuning.setPolicy(fixture.actor,fixture.area,{ mutationId:randomUUID(),expectedRevision:0,expectedActivationRevision:0,enabled:true,reason:"Too early" }),/tuning_cutoff_required/u);
      assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_jobs")).rows[0].count,0);
      assert.equal(await tuning.claim({claimId:randomUUID(),imageDigest}),null);
      checks.push("tuning policies remain paused before cutoff and rejected enablement creates no work");
      return;
    }
    {
      const region = randomUUID(), area = `f${randomUUID().slice(1)}`, sector = randomUUID();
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
      const paused = await tuning.status(created.profile.profileId);
      assert.equal(paused.policy.revision, 1); assert.equal(paused.policy.enabled, false);
      assert.equal(paused.policy.manualActivationId, activation.activationId);
      assert.deepEqual(paused.blockedReasons, ["POLICY_PAUSED","SOURCE_COVERAGE_REQUIRED"]);
      assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_jobs")).rows[0].count, 0);
      fixture.tuning = { region,area,sector,profile:created.profile.profileId,source,activation };
      checks.push("manual activation retains Platform attribution and appends its initial pause once, including activation replay");
    }
    const { area,sector,profile,source } = fixture.tuning;
    assert.equal(await tuning.nextSourceWork(),null);
    const update = { mutationId: randomUUID(), expectedRevision: 1, expectedActivationRevision: 1, enabled: true, reason: "Explicit fixture enablement" };
    await assert.rejects(tuning.setPolicy(fixture.actor,profile,{...update,expectedActivationRevision:0}),/tuning_activation_conflict/u);
    const changed = await tuning.setPolicy(fixture.actor,profile,update);
    assert.equal(changed.policy.revision, 2); assert.equal(changed.replayed,false);
    assert.deepEqual(await tuning.setPolicy(fixture.actor,profile,update),{ ...changed,replayed:true });
    await assert.rejects(tuning.setPolicy(fixture.actor,profile,{ ...update,reason:"Crossed replay" }),/tuning_policy_conflict/u);
    assert.deepEqual((await tuning.status(profile)).blockedReasons,["SOURCE_COVERAGE_REQUIRED"]);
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
    const insufficient = await tuning.status(profile);
    assert.equal(insufficient.readiness.positive,1); assert.equal(insufficient.readiness.negative,0); assert.equal(insufficient.readiness.ready,false);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_snapshots")).rows[0].count,0);
    assert.equal(await tuning.claim({claimId:randomUUID(),imageDigest}),null);
    checks.push("real tuning readiness requires exact source coverage and current human evidence; insufficient evidence creates no snapshot or job");

    await seedReadyEvidence(owner,fixture,generation,sourceRow.id);
    assert.equal((await tuning.status(profile)).readiness.ready,true);
    // More than one admission page of opted-in Areas lacks source/evidence.
    // They must not indefinitely hide the ready Area later in the ordering.
    const unreadyAreas=Array.from({length:33},()=>`00000000-${randomUUID().slice(9)}`);
    await owner.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by)
      SELECT incoming.id::uuid,'AREA',parent_id,depth,'Unready admission fixture','SCOUTED',label_point,footprint,footprint_mode,'DIRECT',created_by
      FROM rockdev.development_place_containers basis CROSS JOIN unnest($2::text[]) incoming(id) WHERE basis.id=$1`,[area,unreadyAreas]);
    // Owner fixtures emulate opted-in Areas whose current profile/source basis
    // is no longer available. The browser cannot enable a missing baseline.
    await owner.query(`INSERT INTO rockdev.detector_tuning_policies(id,area_place_id,revision,enabled,mutation_id,request_sha256,reason,actor_user_id)
      SELECT gen_random_uuid(),id::uuid,1,true,gen_random_uuid(),repeat('a',64),'Unavailable admission basis',$2
      FROM unnest($1::text[]) id`,[unreadyAreas,fixture.actor]);
    assert.equal(await tuning.claim({claimId:randomUUID(),imageDigest}),null);
    let claimRequest,claimed;
    const competingClaim=await connect(); await competingClaim.query("SET ROLE rockdev_api");
    try {
      const other=new RockdevDetectorTuningService(poolFor(competingClaim),{imageDigest,token:tuningToken});
      assert.equal(await other.claim({claimId:randomUUID(),imageDigest}),null);
      const attempts=await Promise.all([tuning,other].map(async service=>{
        const request={claimId:randomUUID(),imageDigest}; return {request,work:await service.claim(request)};
      }));
      const winners=attempts.filter(attempt=>attempt.work!==null); assert.equal(winners.length,1);
      claimRequest=winners[0].request; claimed=winners[0].work;
    } finally { await competingClaim.end(); }
    assert.ok(claimed); RockdevTuningWorkSchema.parse(claimed);
    assert.deepEqual(await tuning.claim(claimRequest),claimed);
    assert.equal(await tuning.claim({claimId:randomUUID(),imageDigest}),null);
    const snapshotRow = (await owner.query("SELECT id,snapshot FROM rockdev.detector_tuning_snapshots WHERE snapshot_sha256=$1",[claimed.snapshotSha256])).rows[0];
    const holdoutIds = new Set(snapshotRow.snapshot.evidence.items.filter(item=>item.partition==="HOLDOUT").map(item=>item.id));
    const disclosed = []; let cursor;
    do {
      const page = await tuning.trainingPage(claimed.jobId,{claimId:claimed.claimId,...(cursor?{cursor}:{})});
      RockdevTuningTrainingPageSchema.parse(page);
      for (const item of page.items) {
        assert.deepEqual(Object.keys(item.truth).sort(),["block","id","label","localeId","point"]);
        assert.equal(holdoutIds.has(item.truth.id),false); assert.equal(tuningSpatialPartition(item.truth.block),"TRAIN");
      }
      disclosed.push(...page.items);
      if (!cursor) {
        assert.ok(page.nextCursor);
        const responseBytes=JSON.stringify({claimed,page});
        for (const id of holdoutIds) assert.equal(responseBytes.includes(id),false);
        await assert.rejects(tuning.trainingPage(claimed.jobId,{claimId:randomUUID(),cursor:page.nextCursor}),/tuning_cursor_invalid/u);
        const alteredCursor=(page.nextCursor[0]==="A"?"B":"A")+page.nextCursor.slice(1);
        await assert.rejects(tuning.trainingPage(claimed.jobId,{claimId:claimed.claimId,cursor:alteredCursor}),/tuning_cursor_invalid/u);
        await assert.rejects(tuning.trainingPage(randomUUID(),{claimId:claimed.claimId,cursor:page.nextCursor}),/tuning_cursor_invalid/u);
      }
      cursor=page.nextCursor;
    } while(cursor);
    assert.equal(disclosed.length,claimed.trainingItemCount); assert.equal(tuningDigest(disclosed),claimed.trainingSha256);
    assert.deepEqual(disclosed.map(item=>item.ordinal),disclosed.map((_,index)=>index));
    const insertSnapshot=`INSERT INTO rockdev.detector_tuning_snapshots(id,area_place_id,policy_id,area_binding_id,source_registration_id,
      incumbent_profile_id,activation_id,cutoff_at,basis,basis_sha256,evidence_sha256,snapshot,snapshot_sha256,optimizer_version,image_digest)
      SELECT $1,area_place_id,policy_id,area_binding_id,source_registration_id,incumbent_profile_id,activation_id,$2,$3::jsonb,$4,
        evidence_sha256,$5::jsonb,$6,optimizer_version,image_digest FROM rockdev.detector_tuning_snapshots WHERE id=$7`;
    for(const crossed of [false,true]) {
      const copy=structuredClone(snapshotRow.snapshot); copy.cutoffAt=new Date().toISOString();
      if(crossed) { copy.basis.policyId=randomUUID(); copy.basisSha256=tuningDigest(copy.basis); }
      await assert.rejects(transaction(owner,null,()=>owner.query(insertSnapshot,[randomUUID(),copy.cutoffAt,
        canonicalJson(copy.basis),copy.basisSha256,canonicalJson(copy),tuningDigest(copy),snapshotRow.id])),
      crossed?/current policy, hierarchy/u:/complete eligible partitions/u);
    }
    await transaction(owner,null,async()=>{
      await rejected(owner,`INSERT INTO rockdev.detector_tuning_exclusions(snapshot_id,evidence_id,exclusion)
        VALUES($1,'extra','{}')`,[snapshotRow.id],/sealed/u);
      await rejected(owner,`INSERT INTO rockdev.detector_tuning_job_events(id,job_id,revision,previous_event_id,state,claim_id,lease_until,detail,actor_service)
        VALUES($1,$2,2,$3,'RUNNING',$4,clock_timestamp()+interval '10 minutes','{}','rockdev.detector-tuning')`,
      [randomUUID(),claimed.jobId,claimed.lease.eventId,claimed.claimId],/lease predecessor/u);
    });
    checks.push("bounded admission advances beyond unready Areas; independent connections freeze and claim ready tuning work once");
    checks.push("SQL rejects crossed snapshot policy bindings and incomplete snapshot commits; claimed items remain sealed and leases are bounded");
    checks.push("paginated disclosure contains training truth and clipped windows only, with complete digests and claim-bound opaque cursors");
    const beat={claimId:claimed.claimId,eventId:randomUUID(),expectedEventId:claimed.lease.eventId,
      expectedRevision:claimed.lease.revision,completedTrials:0,phase:"TRAINING"};
    const renewed=await tuning.heartbeat(claimed.jobId,beat);
    assert.deepEqual(await tuning.heartbeat(claimed.jobId,beat),{...renewed,replayed:true});
    await assert.rejects(tuning.heartbeat(claimed.jobId,{...beat,completedTrials:1}),/tuning_event_conflict/u);
    await assert.rejects(tuning.heartbeat(claimed.jobId,{...beat,eventId:randomUUID()}),/tuning_event_conflict/u);
    const quickLease=new RockdevDetectorTuningService(poolFor(api),{imageDigest,token:tuningToken,leaseSeconds:1});
    await quickLease.heartbeat(claimed.jobId,{...beat,eventId:randomUUID(),expectedEventId:renewed.lease.eventId,expectedRevision:renewed.lease.revision});
    await new Promise(resolve=>setTimeout(resolve,1_200));
    await assert.rejects(tuning.trainingPage(claimed.jobId,{claimId:claimed.claimId}),/tuning_claim_conflict/u);
    const lateFailure = tuningFailureReceipt(claimed,new Error("Fixture interrupted input"),failureEvidence);
    const lateRequest = {claimId:claimed.claimId,canonicalReceipt:canonicalJson(lateFailure)};
    const lateAck = await tuning.importReceipt(claimed.jobId,lateRequest);
    assert.deepEqual(lateAck,{jobId:claimed.jobId,receiptSha256:lateFailure.receiptSha256,accepted:false,replayed:false,state:"RUNNING"});
    const recovered=await tuning.claim({claimId:randomUUID(),imageDigest});
    assert.equal(recovered.jobId,claimed.jobId); assert.equal(recovered.snapshotSha256,claimed.snapshotSha256);
    assert.equal(recovered.trainingSha256,claimed.trainingSha256);
    await assert.rejects(tuning.claim(claimRequest),/tuning_claim_conflict/u);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_snapshots")).rows[0].count,1);
    fixture.tuning.work=recovered;
    assert.deepEqual(await tuning.importReceipt(claimed.jobId,lateRequest),{...lateAck,replayed:true});
    await assert.rejects(tuning.importReceipt(claimed.jobId,{...lateRequest,claimId:randomUUID()}),/tuning_claim_conflict/u);
    await transaction(owner,null,()=>rejected(owner,`INSERT INTO rockdev.detector_tuning_search_receipts(job_id,claim_id,outcome,receipt_sha256)
      VALUES($1,$2,'FAILED',$3)`,[claimed.jobId,claimed.claimId,lateFailure.receiptSha256],/current live claim/u));
    checks.push("tuning heartbeats enforce CAS and idempotency; expired leases are reclaimed without replacing evidence and old claim holders lose access");
    checks.push("expired tuning failures remain immutable replayable attempts; replaced claim receipts cannot advance the cycle");

    const competitor = await connect(); await competitor.query("SET ROLE rockdev_api");
    try {
      const second = new RockdevDetectorTuningService(poolFor(competitor),{imageDigest,token:tuningToken});
      const responses = await Promise.allSettled([tuning,second].map(service=>service.setPolicy(fixture.actor,profile,
        { mutationId:randomUUID(),expectedRevision:2,expectedActivationRevision:1,enabled:false,reason:"Concurrent pause" })));
      assert.equal(responses.filter(result=>result.status==="fulfilled").length,1);
      assert.match(responses.find(result=>result.status==="rejected").reason.message,/tuning_policy_conflict/u);
    } finally { await competitor.end(); }
    const resume = await tuning.setPolicy(fixture.actor,profile,{mutationId:randomUUID(),expectedRevision:3,expectedActivationRevision:1,enabled:true,reason:"Explicit resume"});
    assert.equal(resume.policy.revision,4);
    const nextActivation = await generation.activate(fixture.actor,profile,{mutationId:randomUUID(),expectedActivationRevision:1,
      acknowledgeNoShadowComparison:true,reason:"Manual reversion pauses tuning"});
    const manualPause = await tuning.status(profile);
    assert.equal(manualPause.policy.enabled,false); assert.equal(manualPause.policy.revision,5);
    assert.equal(manualPause.policy.manualActivationId,nextActivation.activationId);
    await assert.rejects(tuning.setPolicy(fixture.actor,profile,{mutationId:randomUUID(),expectedRevision:5,expectedActivationRevision:1,
      enabled:false,reason:"Stale pause"}),/tuning_activation_conflict/u);
    await assert.rejects(tuning.trainingPage(fixture.tuning.work.jobId,{claimId:fixture.tuning.work.claimId}),/tuning_cycle_stale/u);
    assert.equal((await tuning.status(profile)).currentCycle.state,"STALE");
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_decisions WHERE job_id=$1 AND outcome='STALE'",[fixture.tuning.work.jobId])).rows[0].count,1);
    const events = await owner.query(`SELECT count(*)::int AS count FROM rockdev.detector_tuning_audit a
      JOIN rockdev.detector_tuning_outbox o ON o.event_id=a.id WHERE a.target_id=$1`,[area]);
    assert.equal(events.rows[0].count,5);
    checks.push("independent API connections enforce tuning policy CAS and replay; manual activation atomically pauses and audits the policy");
    const staleReceipt = await runTuningSearch({...recovered,training:disclosed.map(item=>item.truth),
      evaluate:async()=>({predictions:[],fullWindowCandidateCount:0})});
    const staleAck = await tuning.importReceipt(recovered.jobId,{claimId:recovered.claimId,canonicalReceipt:canonicalJson(staleReceipt)});
    assert.equal(staleAck.accepted,true); assert.equal(staleAck.state,"STALE");
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_trial_receipts WHERE job_id=$1",[recovered.jobId])).rows[0].count,64);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_profile_associations WHERE job_id=$1",[recovered.jobId])).rows[0].count,0);
    checks.push("a completed receipt arriving after manual pause retains all trials without changing the stale decision or queuing shadows");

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
    await assert.rejects(tuning.setPolicy(fixture.actor,serviceProfile,{ mutationId:randomUUID(),expectedRevision:5,expectedActivationRevision:2,
      enabled:true,reason:"Inactive baseline" }),/tuning_baseline_not_active/u);
    assert.ok((await tuning.status(serviceProfile)).blockedReasons.includes("BASELINE_NOT_ACTIVE"));
    await tuning.setPolicy(fixture.actor,profile,{ mutationId:randomUUID(),expectedRevision:5,expectedActivationRevision:2,enabled:true,reason:"Check source supersession" });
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
    assert.deepEqual((await tuning.status(profile)).blockedReasons,["CURRENT_PROFILE_SOURCE_REQUIRED"]);
    checks.push("source supersession follows database binding order even when the new release has an earlier supplied approval date");
    for (const outcome of ["FAILED","NO_CHANGE","CHALLENGER","REUSE","SHADOW_FAILED","STALE","INTEGRITY"]) {
      await verifyReceiptOutcome(owner,fixture,tuning,generation,checks,outcome);
    }
  } finally { await api.end(); }
}

async function verifyReceiptOutcome(owner,fixture,tuning,generation,checks,outcome) {
  // Reuse the current Area footprint, source metadata and human-evidence seeder.
  // Each terminal outcome needs its own Area because real cadence is enforced.
  const basis=fixture.tuning, area=`f${randomUUID().slice(1)}`,sector=randomUUID(),release=randomUUID(),now=new Date().toISOString();
  for(const [id,original,parent] of [[area,basis.area,basis.region],[sector,basis.sector,area]]) await owner.query(`
    INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by)
    SELECT $1,kind,$2,depth,'Receipt workflow fixture','SCOUTED',label_point,footprint,footprint_mode,'DIRECT',created_by
    FROM rockdev.development_place_containers WHERE id=$3`,[id,parent,original]);
  const manifest=tuningDigest(release);
  await owner.query(`INSERT INTO rockdev.geospatial_source_releases(id,region_id,provider,dataset,manifest_sha256,first_observed_at)
    VALUES($1,'tuning-fixture','Fixture provider','Receipt fixture',$2,$3)`,[release,manifest,now]);
  const source={...basis.source,sourceReleaseId:release,areaPlaceId:area,sourceManifestSha256:manifest,approvedAt:now,
    artifacts:basis.source.artifacts.map(artifact=>({...artifact,fileName:`${release}-${artifact.kind}.fixture`,sha256:
      artifact.kind==="SOURCE_MANIFEST"?manifest:tuningDigest(`${release}:${artifact.kind}`)}))};
  await generation.registerSourceV2(fixture.actor,{source,accessEvidence:{osmSnapshotAt:now,coordinateReferenceSystem:"EPSG:3763",
    includedHighwayClasses:["path"],excludedHighwayClasses:["motorway","motorway_link","construction","proposed","platform"],wayCount:1}});
  const profile=(await generation.create(fixture.actor,{mutationId:randomUUID(),baseProfileId:null,areaPlaceId:area,areaGeometryRevision:1,
    sourceReleaseId:release,name:"Receipt incumbent",changeReason:"Receipt workflow fixture",configuration:CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION})).profile.profileId;
  await generation.activate(fixture.actor,profile,{mutationId:randomUUID(),expectedActivationRevision:0,acknowledgeNoShadowComparison:true,reason:"Receipt baseline"});
  await tuning.setPolicy(fixture.actor,profile,{mutationId:randomUUID(),expectedRevision:1,expectedActivationRevision:1,enabled:true,reason:"Receipt fixture"});
  const sourceWork=await tuning.nextSourceWork(); assert.equal(sourceWork.sourceReleaseId,release);
  const coverage=(await owner.query("SELECT coverage_json FROM rockdev.detector_tuning_source_coverage LIMIT 1")).rows[0].coverage_json;
  await tuning.importSourceCoverage(canonicalJson({schemaVersion:1,contract:"topomare.rockdev.detector-tuning-coverage.v1",
    sourceRegistrationId:sourceWork.sourceRegistrationId,sourceArtifactDigests:Object.fromEntries(source.artifacts.map(item=>[item.kind,item.sha256])),
    sourceWorkSha256:sourceWork.sourceWorkSha256,coverage,readerImageDigest:imageDigest}));
  await seedReadyEvidence(owner,{...fixture,tuning:{...basis,area,sector,profile}},generation,sourceWork.sourceRegistrationId);
  if(outcome==="NO_CHANGE") {
    const server=Fastify({logger:false}); let nativeCalls=0,work;
    registerDetectorTuningRoutes({server,service:tuning,token:tuningToken,enabled:true});
    const worker=new DetectorTuningWorker({enabled:true,imageDigest,apiOrigin:"http://api:3300",token:tuningToken,
      sourceRoot:"/unused/source",temporaryRoot:"/unused/work",pollMilliseconds:60_000,nativeTimeoutMilliseconds:900_000,
      pythonExecutable:"/unused/python",terrainScript:"/unused/script"}, {
      // Actual source/native execution has its separate pinned-image fixture.
      verifySources:async()=>undefined,workspace:async operation=>operation("/unused/work/job"),
      evaluate:async()=>{nativeCalls++;return {predictions:[],fullWindowCandidateCount:0};},
    },async(input,init)=>{
      const url=new URL(String(input)),response=await server.inject({method:init.method,url:url.pathname+url.search,
        headers:init.headers,...(init.body?{payload:init.body}:{})});
      if(url.pathname.endsWith("/claims")&&response.statusCode===200) work=response.json();
      return new Response(response.statusCode===204?null:response.body,{status:response.statusCode});
    });
    try {
      let worked=false; for(let page=0;page<3&&!worked;page++) worked=await worker.runOnce();
      assert.equal(worked,true); assert.equal(nativeCalls,64); assert.ok(work);
      assert.equal((await tuning.status(profile)).currentCycle.state,"NO_CHANGE");
      assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_trial_receipts WHERE job_id=$1",[work.jobId])).rows[0].count,64);
      assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_profile_associations WHERE job_id=$1",[work.jobId])).rows[0].count,0);
      assert.ok((await owner.query("SELECT 1 FROM rockdev.detector_tuning_job_events WHERE job_id=$1 AND detail->>'kind'='HEARTBEAT'",[work.jobId])).rowCount);
    } finally { worker.stop(); await server.close(); }
    checks.push("actual tuning worker uses private HTTP claims, training pages, heartbeat CAS and a complete 64-trial NO_CHANGE receipt; native predictions are fixture data");
    return;
  }
  let work;
  for(let page=0;page<3&&!work;page++) work=await tuning.claim({claimId:randomUUID(),imageDigest});
  assert.ok(work); assert.equal(work.incumbent.algorithm,"CLIFF_TOE_APRON_V1");
  const training=[]; let cursor;
  do { const page=await tuning.trainingPage(work.jobId,{claimId:work.claimId,...(cursor?{cursor}:{})});
    training.push(...page.items.map(item=>item.truth)); cursor=page.nextCursor;
  } while(cursor);
  const predictions=training.filter(item=>item.label==="POSITIVE").map(item=>({id:`prediction:${item.id}`,point:item.point}));
  let receipt;
  try { receipt=await runTuningSearch({...work,training,evaluate:async(_configuration,index)=>{
    if(outcome==="FAILED"&&index===3) throw new Error("Fixture native error");
    const selected=index===0||outcome==="NO_CHANGE"?[]:predictions;
    return {predictions:selected,fullWindowCandidateCount:selected.length};
  }}); } catch(error) { receipt=tuningFailureReceipt(work,error,failureEvidence); }
  let existingProfile;
  if(outcome==="REUSE") existingProfile=(await generation.create(fixture.actor,{mutationId:randomUUID(),baseProfileId:profile,areaPlaceId:area,
    areaGeometryRevision:1,sourceReleaseId:release,name:"Existing matching draft",changeReason:"Reuse fixture",
    configuration:receipt.trials[receipt.selectedIndex].configuration})).profile.profileId;
  const request={claimId:work.claimId,canonicalReceipt:canonicalJson(receipt)};
  const bad=structuredClone(receipt); bad.imageDigest=`sha256:${"e".repeat(64)}`;
  const {receiptSha256:_digest,...badBody}=bad; bad.receiptSha256=tuningDigest(badBody);
  await assert.rejects(tuning.importReceipt(work.jobId,{...request,canonicalReceipt:canonicalJson(bad)}),/tuning_receipt_invalid/u);
  const ack=await tuning.importReceipt(work.jobId,request);
  const paired=outcome!=="FAILED";
  assert.equal(ack.accepted,true); assert.equal(ack.state,paired?"VALIDATING":outcome);
  assert.deepEqual(await tuning.importReceipt(work.jobId,request),{...ack,replayed:true});
  assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_tuning_trial_receipts WHERE job_id=$1",[work.jobId])).rows[0].count,receipt.trials.length);
  const pair=(await owner.query(`SELECT pair.id,association.profile_id,association.reused,pair.incumbent_job_id,pair.challenger_job_id
    FROM rockdev.detector_tuning_profile_associations association JOIN rockdev.detector_tuning_paired_validations pair ON pair.job_id=association.job_id
    WHERE association.job_id=$1`,[work.jobId])).rows[0];
  if(paired) {
    assert.ok(pair); assert.equal(pair.reused,outcome==="REUSE");
    if(existingProfile) assert.equal(pair.profile_id,existingProfile);
    else { const child=await generation.read(pair.profile_id); assert.equal(child.baseProfileId,profile);
      assert.deepEqual(child.createdBy,{kind:"SERVICE",name:"rockdev.detector-tuning"}); }
    const jobs=(await owner.query("SELECT job,queued_by_service FROM rockdev.detector_jobs_v4 WHERE id=ANY($1::uuid[])",[[pair.incumbent_job_id,pair.challenger_job_id]])).rows;
    assert.equal(jobs.length,2);
    const bindings=jobs.map(row=>{assert.equal(row.job.mode,"SHADOW");assert.equal(row.queued_by_service,"rockdev.detector-tuning");
      const {profileId,profileDigest,...binding}=row.job.binding; return binding;});
    assert.deepEqual(bindings[0],bindings[1]);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_generation_activations WHERE profile_id=$1",[pair.profile_id])).rows[0].count,0);
  } else assert.equal(pair,undefined);
  await transaction(owner,null,async()=>{
    await rejected(owner,"UPDATE rockdev.detector_tuning_receipt_attempts SET canonical_receipt='{}' WHERE job_id=$1",[work.jobId],/immutable/u);
    await rejected(owner,`INSERT INTO rockdev.detector_tuning_trial_receipts(job_id,trial_index,configuration_sha256,trial)
      VALUES($1,63,$2,$3)`,[work.jobId,receipt.trials[0].configurationSha256,receipt.trials[0]],/accepted receipt entry/u);
    await rejected(owner,`INSERT INTO rockdev.detector_tuning_selected_configurations(job_id,trial_index,configuration_sha256)
      VALUES($1,0,$2)`,[work.jobId,receipt.trials[1].configurationSha256],/accepted trial index/u);
  });
  checks.push(`tuning ${outcome} receipt imports once with exact trials and guarded selection${pair?", matched full-Area service shadows and no activation":", terminal decision and no draft"}`);
  if(pair) await verifyPairedValidation(owner,fixture,tuning,generation,checks,{outcome,area,profile,work,pair});
}

async function verifyPairedValidation(owner,fixture,tuning,generation,checks,{outcome,area,profile,work,pair}) {
  assert.equal(await tuning.processPendingValidation(),false,"queued paired work must remain pending");
  const frozen=(await owner.query("SELECT snapshot FROM rockdev.detector_tuning_snapshots WHERE snapshot_sha256=$1",[work.snapshotSha256])).rows[0].snapshot;
  const truth=frozen.evidence.items.filter(item=>item.partition==="HOLDOUT");
  const positives=truth.filter(item=>item.label==="POSITIVE");
  const baseline=[...new Set(truth.map(item=>item.block))].flatMap(block=>[
    ...truth.filter(item=>item.block===block&&item.label==="POSITIVE").slice(0,5),
    ...truth.filter(item=>item.block===block&&item.label==="NEGATIVE").slice(0,5)]);
  if(outcome==="SHADOW_FAILED") {
    await generation.recordJobEvent({eventId:randomUUID(),jobId:pair.challenger_job_id,state:"FAILED",occurredAt:new Date().toISOString(),detail:{reason:"Fixture native failure"}});
  } else if(outcome==="STALE") {
    await generation.activate(fixture.actor,profile,{mutationId:randomUUID(),expectedActivationRevision:1,acknowledgeNoShadowComparison:true,reason:"Manual activation wins"});
  } else {
    await importShadow(owner,generation,pair.incumbent_job_id,outcome==="REUSE"?positives:baseline);
    assert.equal(await tuning.processPendingValidation(),false,"one completed shadow is insufficient");
    if(outcome==="INTEGRITY") {
      // Deliberate corrupt receipt through the owner role; API import itself
      // refuses this. Final validation must independently detect stored damage.
      const job=(await owner.query("SELECT job FROM rockdev.detector_jobs_v4 WHERE id=$1",[pair.challenger_job_id])).rows[0].job;
      await owner.query(`INSERT INTO rockdev.detector_runs_v4(id,job_id,profile_id,profile_digest,algorithm,candidate_count,candidates_sha256,receipt,receipt_sha256,generated_at)
        VALUES($1,$2,$3,$4,'CLIFF_TOE_APRON_V1',0,$5,'{}',$6,clock_timestamp())`,
      [randomUUID(),job.jobId,job.binding.profileId,job.binding.profileDigest,tuningDigest([]),tuningDigest(randomUUID())]);
      await owner.query("INSERT INTO rockdev.detector_job_status_events_v4(event_id,job_id,state,detail,occurred_at) VALUES($1,$2,'COMPLETED','{}',clock_timestamp())",[randomUUID(),job.jobId]);
    } else await importShadow(owner,generation,pair.challenger_job_id,positives);
  }
  if(outcome==="CHALLENGER") {
    await owner.query("BEGIN");
    try {
      await owner.query("UPDATE rockdev.boulders SET name=name WHERE false");
      assert.equal(await tuning.processPendingValidation(),false,"validation defers while a basis writer is active");
    } finally { await owner.query("ROLLBACK"); }
    await owner.query("BEGIN");
    try {
      await owner.query("SET LOCAL ROLE rockdev_api");
      await owner.query(`INSERT INTO rockdev.detector_tuning_job_events(id,job_id,revision,previous_event_id,state,claim_id,lease_until,detail,actor_service)
        SELECT $2,job_id,revision+1,id,'FAILED',claim_id,clock_timestamp()+interval '1 minute',
          jsonb_build_object('kind','FAILED','decisionId',$3::text),'rockdev.detector-tuning'
        FROM rockdev.current_detector_tuning_job_state WHERE job_id=$1`,[work.jobId,randomUUID(),randomUUID()]);
      await assert.rejects(owner.query("SET CONSTRAINTS ALL IMMEDIATE"),/must commit together/u);
    } finally { await owner.query("ROLLBACK"); }
    checks.push("paired validation defers behind a concurrent basis writer; SQL rejects a terminal event without its atomic decision and audit");
  }
  assert.equal(await tuning.processPendingValidation(),true);
  const record=(await owner.query(`SELECT d.outcome,d.activation_id,d.id AS decision_id,v.validation,v.validation_sha256,v.comparison_id
    FROM rockdev.detector_tuning_decisions d JOIN rockdev.detector_tuning_validation_receipts v ON v.paired_validation_id=d.paired_validation_id WHERE d.job_id=$1`,[work.jobId])).rows[0];
  const expected=outcome==="CHALLENGER"?"ACTIVATED":outcome==="REUSE"?"REJECTED":outcome==="STALE"?"STALE":"FAILED";
  assert.equal(record.outcome,expected); assert.equal(record.validation_sha256,tuningDigest(record.validation));
  const publicStatus=await tuning.status(profile),history=await tuning.history(profile,{});
  assert.equal(publicStatus.currentCycle.state,expected);
  assert.equal(publicStatus.areaPlaceId,area); assert.equal(publicStatus.profileId,profile);
  assert.equal(publicStatus.currentCycle.completedTrials,64);
  assert.deepEqual(history.cycles[0],publicStatus.currentCycle);
  assert.equal(history.cycles[0].decision.decisionId,record.decision_id);
  assert.equal(history.activations[0].activationRevision,outcome==="CHALLENGER"||outcome==="STALE"?2:1);
  const older=await tuning.history(profile,{beforeJobId:work.jobId,beforeActivationRevision:history.activations[0].activationRevision});
  assert.equal(older.cycles.length,0); assert.ok(older.activations.every(row=>row.activationRevision<history.activations[0].activationRevision));
  await assert.rejects(tuning.history(profile,{beforeJobId:randomUUID()}),/tuning_history_cursor_invalid/u);
  for(const item of truth) assert.equal(JSON.stringify({publicStatus,history}).includes(item.id),false);
  if(expected==="ACTIVATED"||expected==="REJECTED") {
    assert.deepEqual(publicStatus.currentCycle.holdout.incumbent,record.validation.metrics.incumbent.overall);
    assert.deepEqual(publicStatus.currentCycle.holdout.challenger,record.validation.metrics.challenger.overall);
    assert.ok(publicStatus.currentCycle.parameterChanges.length>0);
  }
  assert.equal(await tuning.processPendingValidation(),false,"terminal decisions are not evaluated again");
  if(expected==="ACTIVATED"||expected==="REJECTED") {
    const comparison=(await owner.query("SELECT * FROM rockdev.detector_generation_shadow_comparisons WHERE id=$1",[record.comparison_id])).rows[0];
    assert.equal(comparison.tuning_paired_validation_id,pair.id);
    assert.equal(comparison.active_run_id,record.validation.incumbent.runId); assert.equal(comparison.shadow_run_id,record.validation.challenger.runId);
    assert.equal(record.validation.metrics.confidence.samples,10000);
    assert.equal(record.validation.metrics.incumbentCandidateCount,30); assert.equal(record.validation.metrics.challengerCandidateCount,30);
  }
  if(expected==="ACTIVATED") {
    const activation=(await owner.query("SELECT * FROM rockdev.detector_generation_activations WHERE id=$1",[record.activation_id])).rows[0];
    assert.equal(activation.profile_id,pair.profile_id); assert.equal(activation.previous_profile_id,profile);
    assert.equal(Number(activation.activation_revision),2); assert.equal(activation.shadow_comparison_id,record.comparison_id);
    assert.equal(activation.activated_by,null); assert.equal(activation.activated_by_service,"rockdev.detector-tuning");
    assert.equal(activation.acknowledged_no_shadow_comparison,false);
    assert.ok(record.validation.metrics.confidence.lowerBound95>0);
    assert.equal((await tuning.status(profile)).policy.enabled,true);
    assert.equal((await generation.createJob(fixture.actor,{mutationId:randomUUID(),areaPlaceId:area,mode:"SHADOW"})).job.binding.profileId,pair.profile_id);
  } else {
    assert.equal(record.activation_id,null);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM rockdev.detector_generation_activations WHERE profile_id=$1",[pair.profile_id])).rows[0].count,0);
    assert.ok(record.validation.reasons.includes(expected==="REJECTED"?"NO_STRICT_IMPROVEMENT":expected==="STALE"?"STALE_BASIS":outcome==="INTEGRITY"?"SHADOW_INTEGRITY_FAILED":"SHADOW_FAILED"));
  }
  await transaction(owner,"rockdev_api",async()=>{
    await rejected(owner,"UPDATE rockdev.detector_tuning_validation_receipts SET passed=false WHERE paired_validation_id=$1",[pair.id],/immutable|permission denied/u);
    await rejected(owner,"DELETE FROM rockdev.detector_tuning_decisions WHERE job_id=$1",[work.jobId],/immutable|permission denied/u);
  });
  checks.push(`paired tuning ${expected} (${outcome}): exact runs and retained validation, atomic service decision/audit, activation only after every gate; shadow predictions are fixtures`);
}

async function importShadow(owner,generation,jobId,truth) {
  const job=(await owner.query("SELECT job FROM rockdev.detector_jobs_v4 WHERE id=$1",[jobId])).rows[0].job;
  const profile=await generation.read(job.binding.profileId);
  const points=(await owner.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint((p->>0)::double precision,(p->>1)::double precision),3763),4326),8,0)::jsonb AS location
    FROM jsonb_array_elements($1::jsonb) p`,[JSON.stringify(truth.map(item=>item.point))])).rows;
  const terrainChannels=Object.fromEntries(["slope","roughness","localRelief","curvature"].map(key=>[key,Array(256).fill(0.5)]));
  const candidates=points.map(({location},index)=>{
    const candidateId=randomUUID(),[x,y]=location.coordinates,round=value=>Number(value.toFixed(8));
    return {candidateId,location,footprint:{type:"Polygon",coordinates:[[[x,y],[round(x+0.00001),y],[x,round(y+0.00001)],[x,y]]]},
      candidateKind:"CLIFF_TOE",profileId:job.binding.profileId,profileDigest:job.binding.profileDigest,
      componentScores:Object.fromEntries(["sourceSlope","sourceCurvature","verticalDrop","landingGentleness","landingRoughness","landingRelief","access"].map(key=>[key,0.5])),weightedScore:0.5,
      sourceCliff:{componentId:"fixture",areaSquareMetres:100,maximumSlopeDegrees:60,maximumAbsoluteCurvaturePerMetre:1,seedLocation:location,cellsSha256:"1".repeat(64)},
      descent:{lengthMetres:20,verticalDropMetres:10,stepCount:20,traceSha256:"2".repeat(64)},
      landing:{firstQualifyingStep:20,meanSlopeDegrees:5,roughnessMetres:0.2,localReliefMetres:0.3,qualifyingFraction:1,patchCellsSha256:"3".repeat(64)},
      terrainChannels,nearestWay:null,reasonCodes:[],nms:{rank:index+1,evidenceSha256:tuningDigest({rank:index+1,candidateId,minimumSeparationMetres:profile.configuration.minimumCandidateSeparationMetres})}};
  });
  await generation.recordJobEvent({eventId:randomUUID(),jobId,state:"RUNNING",occurredAt:new Date().toISOString(),detail:{}});
  const body={schemaVersion:4,contract:"topomare.rockdev.detector-run.v4",runId:randomUUID(),jobId,mode:"SHADOW",binding:job.binding,
    candidates,generatedAt:new Date().toISOString(),candidatesSha256:tuningDigest(candidates)};
  const imported=await generation.importRun({...body,receiptSha256:tuningDigest(body)});
  assert.equal(imported.comparison,undefined,"paired comparisons wait for both results");
  assert.equal((await owner.query("SELECT rockdev.detector_tuning_run_integrity($1) AS valid",[body.runId])).rows[0].valid,true);
  return body.runId;
}

async function seedReadyEvidence(owner,fixture,generation,sourceRegistrationId) {
  const {area,sector,profile}=fixture.tuning, now=new Date().toISOString();
  const blocks=(await owner.query(`SELECT x,y FROM rockdev.detector_tuning_source_coverage c,
    LATERAL generate_series(floor(ST_XMin(c.coverage::box3d)/2000)::integer, floor(ST_XMax(c.coverage::box3d)/2000)::integer) x,
    LATERAL generate_series(floor(ST_YMin(c.coverage::box3d)/2000)::integer, floor(ST_YMax(c.coverage::box3d)/2000)::integer) y
    WHERE c.source_registration_id=$1 AND ST_Covers(c.coverage,ST_MakeEnvelope(x*2000+400,y*2000+400,x*2000+1600,y*2000+1600,3763))
      AND NOT ST_DWithin(ST_Transform(ST_SetSRID(ST_MakePoint(-9,38),4326),3763),ST_SetSRID(ST_MakePoint(x*2000+1000,y*2000+1000),3763),2000)
    ORDER BY x,y LIMIT 200`,[sourceRegistrationId])).rows;
  const selected=[...blocks.filter(({x,y})=>tuningSpatialPartition(`${x}:${y}`)==="TRAIN").slice(0,3),
    ...blocks.filter(({x,y})=>tuningSpatialPartition(`${x}:${y}`)==="HOLDOUT").slice(0,3)];
  assert.equal(selected.length,6);
  const job=await generation.createJob(fixture.actor,{mutationId:randomUUID(),areaPlaceId:area,profileId:profile,mode:"SHADOW"});
  const run=randomUUID(), runDigest=tuningDigest(run);
  await owner.query(`INSERT INTO rockdev.detector_runs_v4(id,job_id,profile_id,profile_digest,algorithm,candidate_count,candidates_sha256,
    receipt,receipt_sha256,generated_at) VALUES($1,$2,$3,$4,'CLIFF_TOE_APRON_V1',60,$5,'{}',$5,$6)`,
  [run,job.jobId,profile,job.job.binding.profileDigest,runDigest,now]);
  const blob=(await owner.query(`SELECT blob.* FROM rockdev.detector_evidence_photos photo JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id WHERE photo.id=$1`,[fixture.photos[0]])).rows[0];
  for (const block of selected) for(let index=0;index<20;index++) {
    const point=(await owner.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),3763),4326),15,0)::jsonb AS point`,
      [block.x*2000+800+(index%5)*100,block.y*2000+800+Math.floor(index/5)*100])).rows[0].point;
    if(index<10) {
      await owner.query(`INSERT INTO rockdev.boulders(id,name,source_feature_id,current_source_version,created_by,source_kind,place_epoch,parent_place_id,location,position_source,creation_origin)
        VALUES($1,'Current tuning positive',NULL,NULL,$2,'DIRECT',2,$3,ST_GeomFromGeoJSON($4),'MANUAL','DIRECT')`,[randomUUID(),fixture.actor,sector,point]);
      continue;
    }
    // The existing verified fixture blob is reused; each human observation has
    // its own current candidate, photo, policy-2 review and resolved identity.
    const candidate=randomUUID(),upload=randomUUID(),photo=randomUUID(),review=randomUUID();
    await owner.query(`INSERT INTO rockdev.detector_candidates_v4(id,run_id,candidate_kind,location,footprint,profile_id,
      profile_digest,component_scores,weighted_score,source_cliff_evidence,descent_trace_summary,descent_trace_sha256,
      landing_evidence,reason_codes,candidate_evidence_sha256)
      SELECT $1,$2,'CLIFF_TOE',ST_GeomFromGeoJSON($3),footprint,$4,$5,'{}',0.5,'{}','{}',$6,'{}','{}',$6
      FROM rockdev.development_place_containers WHERE id=$7`,[candidate,run,point,profile,job.job.binding.profileDigest,tuningDigest(candidate),area]);
    await owner.query(`INSERT INTO rockdev.detector_evidence_upload_intents(id,candidate_v4_id,actor_user_id,mutation_id,request_sha256,
      original_file_name,staged_object_key,expected_sha256,expected_byte_size,expected_mime_type,expected_width,expected_height,captured_at,expires_at)
      VALUES($1,$2,$3,$4,$5,'fixture.png',$6,$7,$8,'image/png',$9,$10,$11,clock_timestamp()+interval '1 hour')`,
    [upload,candidate,fixture.actor,randomUUID(),tuningDigest(upload),`staged/rockdev/${upload}`,blob.sha256,blob.byte_size,blob.width,blob.height,now]);
    await owner.query(`INSERT INTO rockdev.detector_evidence_photos(id,upload_intent_id,candidate_v4_id,blob_id,uploader_user_id,
      captured_at,canonical_pixel_sha256,pixel_decoder_sha256,verified_at) VALUES($1,$2,$3,$4,$5,$6,$7,$7,$6)`,
    [photo,upload,candidate,blob.id,fixture.actor,now,blob.sha256]);
    await owner.query(`INSERT INTO rockdev.detector_candidate_reviews_v4(id,candidate_id,actor_user_id,label,note,evidence_photo_id,
      observation_location,observation_accuracy_metres,observed_at,review_policy_version)
      VALUES($1,$2,$3,'NEGATIVE','Fixture absence review',$4,ST_GeomFromGeoJSON($5),5,$6,2)`,[review,candidate,fixture.actor,photo,point,now]);
    await owner.query(`INSERT INTO rockdev.detector_resolved_labels_v4(id,candidate_id,review_id,label,note,evidence_photo_id,
      observation_location,observation_accuracy_metres,observed_at,review_policy_version)
      SELECT $1,candidate_id,id,label,note,evidence_photo_id,observation_location,observation_accuracy_metres,observed_at,review_policy_version
      FROM rockdev.detector_candidate_reviews_v4 WHERE id=$2`,[randomUUID(),review]);
  }
}
