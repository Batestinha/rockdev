import assert from "node:assert/strict";
import { createHash,randomUUID } from "node:crypto";
import { seed } from "./current-place-command-publisher-fixture.mjs";
import { nativeFixture,authority } from "./current-place-command-reconciliation-fixture.mjs";
import { MerginPlaceCommandRecoveryService } from "../../services/api/src/rockdev/mergin-place-command-recovery.ts";
import { placeCommandProofSha256 as hash } from "../../services/api/src/rockdev/mergin-place-command-nonpublication.ts";
import { MerginPlaceCommandPublisherService } from "../../services/api/src/rockdev/mergin-place-command-publisher.ts";
import { MerginReconciliationService } from "../../services/api/src/rockdev/mergin-reconciliation-service.ts";
import { merginProjectPublishLock } from "../../services/api/src/rockdev/mergin-offline-publisher.ts";
import { hasUnresolvedPlaceCommand } from "../../services/api/src/rockdev/mergin-publication-guards.ts";

const poolFor=client=>({query:(...args)=>client.query(...args),connect:async()=>({query:(...args)=>client.query(...args),release(){}})});
const requestFor=f=>({commandId:f.command.id,sourceProjectId:f.project,sourceFeatureId:f.command.source_feature_id,
  expectedSourceProjectVersion:Number(f.command.expected_source_project_version),requestSha256:f.command.request_sha256,basisSha256:f.command.basis_sha256,
  providerNamespace:"workflow-test",expectedProjectId:f.upstream,projectPath:"topomare/rockdev-field-v2"});
const state=async(owner,f)=>(await owner.query(`SELECT
  (SELECT to_jsonb(s) FROM rockdev.current_place_mergin_command_status s WHERE command_id=$1) AS status,
  (SELECT count(*)::int FROM rockdev.place_mergin_command_events WHERE command_id=$1) AS events,
  (SELECT count(*)::int FROM rockdev.place_mergin_command_receipts WHERE command_id=$1) AS publications,
  (SELECT count(*)::int FROM rockdev.place_mergin_command_nonpublication_receipts WHERE command_id=$1) AS nonpublications,
  (SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$2) AS cursor,
  (SELECT count(*)::int FROM rockdev.intake_batches WHERE project_id=$2) AS intakes,
  (SELECT count(*)::int FROM rockdev.accepted_events) AS accepted,
  (SELECT count(*)::int FROM rockdev.audit_events) AS audits,(SELECT count(*)::int FROM rockdev.outbox) AS outbox,
  rockdev.place_mergin_command_basis($3,$4) AS basis`,[f.command.id,f.project,f.command.container_place_id,f.command.boulder_id])).rows[0];

export async function verifyPlaceCommandRecovery(owner,base,checks,connect,{schemaAvailable=true}={}) {
  const worker=await connect();await worker.query("SET ROLE rockdev_mergin_worker");const pool=poolFor(worker);
  if(!schemaAvailable) {
    assert.deepEqual(await new MerginPlaceCommandRecoveryService(pool,{readPlaceCommandNonpublication(){throw new Error("unavailable schema must not read native work");}}).recover(randomUUID()),{status:"IDLE"});
    checks.push("phase-047 worker does not attempt native recovery without the additive nonpublication ledger");return;
  }
  const prepare=async options=>{
    const f=await seed(owner,base),native=await nativeFixture(owner,f,{competingFinish:true,...options}),a=authority(f);
    assert.equal((await new MerginPlaceCommandPublisherService(pool,a,native.publisher,{workerInstanceId:"recovery-fixture"}).runOnce(f.command.id)).status,"RETRY");
    assert.equal((await state(owner,f)).status.status,"publishing");return {f,native};
  };
  const {f,native}=await prepare({competingAuthor:"a-different-native-actor"}),request=requestFor(f);
  const service=new MerginPlaceCommandRecoveryService(pool,native.reader),before=await state(owner,f);
  const target=request.expectedSourceProjectVersion+1,next=native.versions.get(target),previous=native.versions.get(target-1);
  // Reversed supplementary/BMP paths distinguish scalar ordering from UTF-16 and locale ordering.
  for(const path of ["notes/\u{10000}.txt","notes/\ue000.txt"]) {
    const bytes=Buffer.from("unrelated unicode fixture file");next.files.set(path,bytes);
    next.metadata.changes.added.push({path,size:bytes.length,checksum:createHash("sha1").update(bytes).digest("hex")});
  }
  native.state.revoked=true;native.state.head=target+3;
  native.versions.set(target+3,{...next,files:new Map([["rockdev.gpkg",Buffer.from("unrelated future data")]])});
  await owner.query("SELECT pg_advisory_lock(hashtextextended($1::text,0))",[merginProjectPublishLock(f.project)]);
  const reads=native.state.requests.length;
  try {assert.deepEqual(await service.recover(f.command.id),{status:"IDLE"});assert.equal(native.state.requests.length,reads);}
  finally {await owner.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",[merginProjectPublishLock(f.project)]);}
  for(const [version,item] of [[target,next],[target-1,previous]]) {
    native.versions.delete(version);assert.equal((await service.recover(f.command.id)).status,"PENDING");native.versions.set(version,item);
  }
  const marker=`place-commands/${f.command.id}.json`;next.files.set(marker,Buffer.from("ambiguous marker"));
  assert.equal((await service.recover(f.command.id)).status,"PENDING");next.files.delete(marker);
  assert.equal((await new MerginPlaceCommandRecoveryService(pool,{async readPlaceCommandNonpublication(){throw new Error("native reader unavailable");}}).recover(f.command.id)).status,"PENDING");
  const proof=await native.reader.readPlaceCommandNonpublication(request);assert.ok(proof);
  assert.equal((await new MerginPlaceCommandRecoveryService(pool,{async readPlaceCommandNonpublication(){return {...proof,request:{...request,commandId:randomUUID()}};}}).recover(f.command.id)).status,"PENDING");
  assert.deepEqual(await state(owner,f),before);assert.equal(await hasUnresolvedPlaceCommand(worker,f.project),true);
  checks.push("active project publisher lock, missing N/N+1, marker presence, reader outage and crossed proof leave the retained publishing attempt and canonical/intake/audit state unchanged");

  const rawInsert=async(evidence,{omitReceipt=false,wrongHash=false,serviceName="mergin-intake"}={})=>{
    await worker.query("BEGIN");
    try {
      const id=randomUUID(),digest=wrongHash?"0".repeat(64):hash(evidence),detail={failureCode:"native_version_consumed",nonpublicationProofSha256:digest,conflictingProjectVersion:target};
      await worker.query(`INSERT INTO rockdev.place_mergin_command_events(id,command_id,revision,previous_event_id,status,actor_service,failure_code,detail,detail_sha256)
        VALUES($1,$2,$3,$4,'failed',$5,'native_version_consumed',$6,$7)`,[id,f.command.id,Number(before.status.revision)+1,before.status.id,serviceName,detail,hash(detail)]);
      if(!omitReceipt)await worker.query(`INSERT INTO rockdev.place_mergin_command_nonpublication_receipts(id,command_id,event_id,conflicting_project_version,proof,proof_sha256)
        VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),f.command.id,id,target,evidence,digest]);
      await worker.query("COMMIT");
    } catch(error) {await worker.query("ROLLBACK");throw error;}
  };
  await assert.rejects(rawInsert(proof,{omitReceipt:true}),/must commit atomically/u);
  await assert.rejects(rawInsert(proof,{wrongHash:true}));
  await assert.rejects(rawInsert(proof,{serviceName:"mergin-command-publisher"}),/requires the intake service/u);
  for(const mutate of [
    p=>{p.request.commandId=randomUUID();},p=>{p.request.requestSha256="0".repeat(64);},p=>{p.request.basisSha256="0".repeat(64);},
    p=>{p.request.expectedProjectId=randomUUID();},p=>{p.request.providerNamespace="other-provider";},
    p=>{p.manifest.version=`v${target+1}`;p.versionManifestSha256=hash(p.manifest);},p=>{p.versionManifestSha256="0".repeat(64);},
    p=>{p.previous.files.push({path:marker,size:1,checksum:"a".repeat(40)});},
    p=>{p.manifest.files.push({path:marker,size:1,checksum:"a".repeat(40)});p.versionManifestSha256=hash(p.manifest);},
    p=>{p.changes.added.push({path:marker,size:1,checksum:"a".repeat(40)});},
    p=>{p.manifest.files.push(p.manifest.files[0]);p.versionManifestSha256=hash(p.manifest);},
    p=>{p.changes.added=[];},p=>{p.changes.added[0].checksum="0".repeat(40);},p=>{p.changes.updated.push(p.changes.added[0]);},
    p=>{p.previous.files[0].path="../rockdev.gpkg";},p=>{p.secret="unrequested proof field";},p=>{p.nativeProtocol="unpinned-native-server";},
  ]) {const changed=structuredClone(proof);mutate(changed);await assert.rejects(rawInsert(changed));}
  assert.deepEqual(await state(owner,f),before);
  checks.push("runtime SQL rejects missing/forged/crossed nonpublication receipts, another service, wrong version/protocol, markers in any proof, duplicate/alias paths and incomplete or contradictory file deltas atomically; valid Unicode scalar file ordering agrees with PostgreSQL");

  await owner.query(`CREATE FUNCTION rockdev.test_reject_nonpublication() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'isolated nonpublication receipt failure'; END; $$;
    CREATE TRIGGER test_reject_nonpublication BEFORE INSERT ON rockdev.place_mergin_command_nonpublication_receipts
    FOR EACH ROW EXECUTE FUNCTION rockdev.test_reject_nonpublication()`);
  try {await assert.rejects(service.recover(f.command.id),/isolated nonpublication receipt failure/u);assert.deepEqual(await state(owner,f),before);}
  finally {await owner.query("DROP TRIGGER test_reject_nonpublication ON rockdev.place_mergin_command_nonpublication_receipts; DROP FUNCTION rockdev.test_reject_nonpublication()");}
  const second=await connect();await second.query("SET ROLE rockdev_mergin_worker");
  const results=await Promise.all([service.recover(f.command.id),new MerginPlaceCommandRecoveryService(poolFor(second),native.reader).recover(f.command.id)]);
  assert.deepEqual(results.map(result=>result.status).sort(),["FAILED","IDLE"]);
  const after=await state(owner,f);assert.equal(after.status.status,"failed");assert.equal(after.status.actor_service,"mergin-intake");
  assert.equal(after.status.actor_user_id,null);assert.equal(after.status.source_project_version,null);assert.equal(after.status.failure_code,"native_version_consumed");
  assert.equal(after.events,before.events+1);assert.equal(after.nonpublications,1);assert.equal(after.publications,0);
  for(const key of ["cursor","intakes","accepted","basis"])assert.deepEqual(after[key],before[key]);
  assert.equal(after.audits,before.audits+1);assert.equal(after.outbox,before.outbox+1);
  assert.deepEqual(after.status.detail,{failureCode:"native_version_consumed",nonpublicationProofSha256:hash(proof),conflictingProjectVersion:target});
  assert.equal(await hasUnresolvedPlaceCommand(worker,f.project),false);
  const proofRow=(await owner.query("SELECT * FROM rockdev.place_mergin_command_nonpublication_receipts WHERE command_id=$1",[f.command.id])).rows[0];
  assert.deepEqual(proofRow.proof,proof);assert.equal(proofRow.proof_sha256,hash(proof));
  assert.deepEqual(await service.recover(f.command.id),{status:"IDLE"});assert.deepEqual(await state(owner,f),after);
  assert.equal(native.state.pushes,1);
  checks.push("real PostgreSQL receipt failure rolls back the failure/audit/outbox; concurrent independent readers retain exactly one immutable failed event and full proof, preserve canonical/intake state and release the outbound publication guard");

  for(const role of ["rockdev_mergin_worker","rockdev_owner"]) {
    await owner.query(`SET ROLE ${role}`);
    try {
      await assert.rejects(owner.query("UPDATE rockdev.place_mergin_command_nonpublication_receipts SET recorded_at=clock_timestamp() WHERE id=$1",[proofRow.id]));
      await assert.rejects(owner.query("DELETE FROM rockdev.place_mergin_command_nonpublication_receipts WHERE id=$1",[proofRow.id]));
      await assert.rejects(owner.query("TRUNCATE rockdev.place_mergin_command_nonpublication_receipts"));
    } finally {await owner.query("RESET ROLE");}
  }
  assert.equal((await owner.query("SELECT has_table_privilege('rockdev_api','rockdev.place_mergin_command_nonpublication_receipts','SELECT') AS allowed")).rows[0].allowed,false);
  checks.push("the full reader proof is immutable even for the owner and is not readable by the browser API role");

  const advanced=await prepare(),ordinary=new MerginReconciliationService(pool,advanced.native.adapter);
  const intake=await ordinary.reconcileNext(advanced.f.project);assert.equal(intake.status,"APPLIED");assert.equal(intake.appliedCount,0);
  const advancedBefore=await state(owner,advanced.f);assert.equal(Number(advancedBefore.cursor),Number(advanced.f.command.expected_source_project_version)+1);
  assert.equal((await new MerginPlaceCommandRecoveryService(pool,advanced.native.reader).recover(advanced.f.command.id)).status,"FAILED");
  const advancedAfter=await state(owner,advanced.f);
  for(const key of ["cursor","intakes","accepted","basis"])assert.deepEqual(advancedAfter[key],advancedBefore[key]);
  checks.push("an ordinary unrelated native intake can advance first; standalone command recovery still resolves its frozen N+1 without replaying intake or attributing that version to the command");
}
