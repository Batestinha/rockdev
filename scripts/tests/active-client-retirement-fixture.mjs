import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { historicalEvidence, rejected, transaction } from "./current-place-workflows-fixture.mjs";

// Feature cases in the existing disposable PostgreSQL harness, using its seeded
// field-v2 project, v4 candidates, protected photos and transaction helpers.
export async function verifyActiveClientRetirement(client, fixture, checks, connect) {
  const digest = createHash("sha256").update("isolated-active-client-retirement-fixture").digest("hex");
  const evidence = { schemaVersion:1, contract:"topomare.rockdev.active-client-retirement.v1",
    ingressClosed:true, browserQueuesAcknowledged:true, backupManifestSha256:digest,
    drainedWorkEvidenceSha256:digest, acceptedFieldV2EvidenceSha256:digest,
    rejectedFieldV1EvidenceSha256:digest, releaseManifestSha256:digest };
  const parameters = [randomUUID(),fixture.actor,"Isolated cutoff integration",evidence];
  const activate = "SELECT rockdev.activate_active_client_retirement($1,$2,$3,$4) AS id";
  const readiness = async ()=>(await client.query("SELECT rockdev.active_client_retirement_readiness() AS value")).rows[0].value;
  assert.equal((await readiness()).detectorEpoch1Retired,false);
  const counts=(await client.query(`SELECT (SELECT count(*)::integer FROM rockdev.detector_runs) AS runs,
    (SELECT count(*)::integer FROM rockdev.detector_candidates) AS candidates`)).rows[0];
  await transaction(client,"rockdev_operator",async ()=>{
    await rejected(client,activate,parameters,/prerequisites/u);
    for (const invalid of [{...evidence,browserQueuesAcknowledged:false},{...evidence,ingressClosed:false},
      {...evidence,backupManifestSha256:"invalid"},{...evidence,extra:true}]) {
      await rejected(client,activate,[...parameters.slice(0,3),invalid],/requires exact evidence|evidence digest/u);
    }
    await client.query("SELECT rockdev.retire_legacy_detector_epoch($1,$2,$3,$4)",
      [counts.runs,counts.candidates,fixture.actor,"Isolated detector prerequisite"]);
  });
  checks.push("cutoff requires detector retirement, exact evidence, closed ingress and explicit browser queue acknowledgement");

  const pack=randomUUID();
  const insertPack=`INSERT INTO rockdev.map_pack_requests(id,request_id,actor_user_id,imagery_source_id,
    source_version,bounds,maximum_zoom,estimated_tile_count)
    VALUES ($1,$2,$3,'fixture-imagery','fixture-v1',ST_MakeEnvelope(-9.1,37.9,-8.9,38.1,4326),14,1)`;
  const packParameters=[pack,randomUUID(),fixture.actor];
  await client.query(insertPack,packParameters);
  await client.query("INSERT INTO rockdev.map_pack_outbox_work(pack_id) VALUES ($1)",[pack]);
  await client.query("INSERT INTO rockdev.map_pack_status_events(pack_id,state) VALUES ($1,'QUEUED')",[pack]);
  await transaction(client,"rockdev_operator",async ()=>{
    assert.equal((await readiness()).pendingLegacyMapPacks,1);
    await rejected(client,activate,parameters,/prerequisites/u);
  });
  await client.query("INSERT INTO rockdev.map_pack_status_events(pack_id,state,failure_code) VALUES ($1,'FAILED','fixture_drained')",[pack]);
  await transaction(client,"rockdev_operator",async ()=>{
    await client.query("SELECT rockdev.record_field_project_route($1,$2,'rockdev-field-v2',false,$3,'Fixture closed route')",
      [randomUUID(),fixture.project,fixture.actor]);
    assert.equal((await readiness()).fieldV2Accepting,false);
    await rejected(client,activate,parameters,/prerequisites/u);
    await client.query("SELECT rockdev.record_field_project_route($1,$2,'rockdev-field-v2',true,$3,'Fixture accepted route')",
      [randomUUID(),fixture.project,fixture.actor]);
  });
  checks.push("nonterminal legacy map work and a nonaccepting field-v2 route block cutoff until resolved");

  await transaction(client,"rockdev_api",async ()=>{
    await rejected(client,activate,parameters,/permission denied/u);
    await rejected(client,"UPDATE rockdev.active_client_retirement_fence SET retirement_id=NULL",[],/permission denied/u);
  });
  const competing=await connect();
  await competing.query("BEGIN");
  await competing.query("LOCK TABLE rockdev.catalog_submissions IN ROW EXCLUSIVE MODE");
  await transaction(client,"rockdev_operator",()=>rejected(client,activate,parameters,/could not obtain lock/u));
  await competing.query("ROLLBACK");
  await competing.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  await competing.query("SELECT * FROM rockdev.active_client_retirement_fence");
  const before=await historicalEvidence(client);
  await transaction(client,"rockdev_operator",async ()=>{
    assert.equal((await client.query(activate,parameters)).rows[0].id,parameters[0]);
  });
  await assert.rejects(competing.query(insertPack,[randomUUID(),randomUUID(),fixture.actor]),{code:"40001"});
  await competing.query("ROLLBACK");
  await competing.end();
  const after=await historicalEvidence(client);
  for (const name of Object.keys(before).filter((name)=>!["audit_events","outbox"].includes(name))) {
    assert.equal(after[name],before[name],`cutoff preserves ${name}`);
  }
  assert.equal((await client.query("SELECT count(*)::integer AS count FROM rockdev.audit_events WHERE action='rockdev.active_clients.retired'")).rows[0].count,1);
  assert.equal((await client.query("SELECT count(*)::integer AS count FROM rockdev.outbox WHERE topic='rockdev.active_clients.retired'")).rows[0].count,1);
  checks.push("operator-only cutoff refuses in-flight promotion and fences old repeatable-read writers while preserving existing evidence");

  await transaction(client,"rockdev_operator",async ()=>{
    assert.equal((await client.query(activate,parameters)).rows[0].id,parameters[0]);
    await rejected(client,activate,[randomUUID(),...parameters.slice(1)],/different evidence/u);
    await rejected(client,activate,[...parameters.slice(0,3),{...evidence,releaseManifestSha256:"a".repeat(64)}],/different evidence/u);
  });
  await transaction(client,null,async ()=>{
    for (const sql of ["UPDATE rockdev.active_client_retirement_fence SET retirement_id=NULL",
      "DELETE FROM rockdev.active_client_retirement_fence","TRUNCATE rockdev.active_client_retirement_fence"]) {
      await rejected(client,sql,[],/cannot be reset or removed/u);
    }
    for (const sql of ["UPDATE rockdev.active_client_retirements SET reason='changed'",
      "DELETE FROM rockdev.active_client_retirements","TRUNCATE rockdev.active_client_retirements CASCADE"]) {
      await rejected(client,sql,[],/immutable|cannot be reset or removed/u);
    }
    await rejected(client,insertPack,[randomUUID(),randomUUID(),fixture.actor],/retired Rockdev client write/u);
    for (const table of ["areas","development_sites","offline_sync_batches","map_pack_outbox_work",
      "promotion_snapshots","detector_runs","detector_candidate_reviews_v4"]) {
      await rejected(client,`INSERT INTO rockdev.${table} DEFAULT VALUES`,[],/retired Rockdev client write|retired.*epoch|read-only history/u);
    }
    await rejected(client,"TRUNCATE rockdev.map_pack_requests CASCADE",[],/cannot be truncated|immutable/u);
    await rejected(client,"INSERT INTO rockdev.intake_batches(field_schema_version) VALUES ('rockdev-field-v1')",[],/retired Rockdev client write/u);
  });
  checks.push("cutoff is immutable and idempotent; direct legacy Site/offline/map/promotion/detector/field writes are rejected");

  await transaction(client,"rockdev_api",async ()=>{
    const review=`INSERT INTO rockdev.detector_candidate_reviews_v4(id,candidate_id,actor_user_id,label,evidence_photo_id,
      observation_location,observation_accuracy_metres,observed_at,potential,review_policy_version,note)
      VALUES ($1,$2,$3,'POSITIVE',$4,ST_SetSRID(ST_MakePoint(-9,38),4326),5,'2026-09-11T18:00:00Z',$5,$6,NULL)`;
    const reviewParameters=[randomUUID(),fixture.candidates[3],fixture.actor,fixture.photos[3],null,2];
    await rejected(client,review,reviewParameters.map((value,index)=>index===4?2:value),/retired Rockdev client write/u);
    await rejected(client,review,reviewParameters.map((value,index)=>index===5?1:value),/retired Rockdev client write/u);
    await client.query(review,reviewParameters);
  });
  await transaction(client,"rockdev_map_pack_worker",async ()=>{
    await rejected(client,"INSERT INTO rockdev.map_pack_status_events(pack_id,state) VALUES ($1,'BUILDING')",[pack],/retired Rockdev client write/u);
    await client.query("INSERT INTO rockdev.map_pack_status_events(pack_id,state) VALUES ($1,'EXPIRED'),($1,'PURGED')",[pack]);
  });
  const currentPack=randomUUID();
  await client.query(`INSERT INTO rockdev.map_pack_requests_v2(id,request_id,actor_user_id,catalog_version,
    imagery_source_id,imagery_source_version,imagery_sha256,imagery_byte_size,
    geology_source_id,geology_source_version,geology_sha256,geology_byte_size,bounds,request_sha256)
    VALUES ($1,$2,$3,'fixture-v3','fixture-imagery','fixture-v2',$4,1,'fixture-geology','fixture-v2',$4,1,
      ST_MakeEnvelope(-9.1,37.9,-8.9,38.1,4326),$4)`,[currentPack,randomUUID(),fixture.actor,digest]);
  await transaction(client,"rockdev_map_pack_worker",async ()=>{
    const retention=`INSERT INTO rockdev.map_pack_retention_evidence_v2(pack_id,object_kind,phase,object_name_sha256,byte_size,detail)
      VALUES ($1,$2,'SCHEDULED',$3,$4,'{}')`;
    await rejected(client,retention,[currentPack,'STAGING',digest,34359738369],/byte_size_check/u);
    await rejected(client,retention,[currentPack,'PORTABLE_V2',digest,17179869185],/byte_size_check/u);
    await client.query(retention,[currentPack,'STAGING',digest,34359738368]);
  });
  checks.push("current policy-2 reviews and v2 map requests remain writable; legacy retention remains allowed with bounded v2 staging evidence");
}
