import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { seedHistoricalEvidence, historicalEvidence, verifyCurrentWorkflows, verifyCurrentDetectorReview, verifyCurrentDetectorModels } from "./current-place-workflows-fixture.mjs";
import { verifyPlaceCommandApi } from "./current-place-command-api-fixture.mjs";
import { verifyPlaceCommandPublisher } from "./current-place-command-publisher-fixture.mjs";
import { verifyPlaceCommandReconciliation } from "./current-place-command-reconciliation-fixture.mjs";
import { verifyPlaceCommandRecovery } from "./current-place-command-recovery-fixture.mjs";
import { verifyActiveClientRetirement } from "./active-client-retirement-fixture.mjs";
import { verifyCurrentPlaceMedia } from "./current-place-media-fixture.mjs";
import { verifyDetectorTuning } from "./detector-tuning-fixture.mjs";

// This bundled worker executes only in the harness-owned disposable API image.
const pg = createRequire("/app/package.json")("pg");
const migrations = JSON.parse(await readFile("/tmp/workflows/migrations.json","utf8"));
const nonce = process.env.ROCKDEV_TEST_NONCE;
const focusedReview = ["detector-review","detector-models","place-admin","catalog-v2"].includes(process.env.ROCKDEV_TEST_FOCUS);
const clients = [];
const attachmentPassword = createHash("sha256").update(`${nonce}:attachment-test`).digest("hex");
const report = { migrations: [], checks: [], passed: false };
async function database(name,user="rockdev_owner") {
  const client = new pg.Client({ host:process.env.ROCKDEV_TEST_DATABASE_HOST, database:name, user,
    password:user==="rockdev_mergin_attachment_worker"?attachmentPassword:process.env.ROCKDEV_TEST_DATABASE_PASSWORD, connectionTimeoutMillis:5000, statement_timeout:25000, query_timeout:30000 });
  await client.connect(); clients.push(client); return client;
}
async function migrate(client, inputs, databaseName) {
  for (const item of inputs) {
    try {
      await client.query("BEGIN");
      await client.query(item.text);
      await client.query("INSERT INTO rockdev.schema_migrations(version,sha256) VALUES ($1,$2)",[item.name,item.sha256]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      const position=Number(error.position??1);
      const line=item.text.slice(0,position).split("\n").length;
      throw new Error(`${databaseName} migration ${item.name}: ${error.message}; line ${line}; ${error.where??""}; ${error.internalQuery??""}`,{cause:error});
    }
    report.migrations.push({database:databaseName,name:item.name,sha256:item.sha256});
  }
}
try {
  const upgrade = await database("rockdev");
  assert.equal((await upgrade.query("SELECT shobj_description(oid,'pg_database') AS identity FROM pg_database WHERE datname=current_database()")).rows[0].identity,nonce);
  const roles = ["rockdev_api","rockdev_operator","rockdev_media_retention_worker","rockdev_map_pack_worker","rockdev_mergin_worker",
    "rockdev_mergin_attachment_worker","rockdev_drawpile_worker","rockdev_drawpile_export_worker","rockdev_recording_provider"];
  for (const role of roles) await upgrade.query(`CREATE ROLE ${role} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
  await upgrade.query(`ALTER ROLE rockdev_mergin_attachment_worker LOGIN CONNECTION LIMIT 4 PASSWORD '${attachmentPassword}'`);
  await upgrade.query("REVOKE ALL ON DATABASE rockdev FROM PUBLIC");
  await upgrade.query("GRANT CONNECT ON DATABASE rockdev TO rockdev_mergin_attachment_worker");
  if (focusedReview) {
    const index = migrations.findIndex(item=>item.name==="048_current_place_workflows.sql");
    assert.ok(index>0);
    await migrate(upgrade,migrations.slice(0,index),"fixture");
    const fixture = await seedHistoricalEvidence(upgrade);
    await migrate(upgrade,migrations.slice(index),"fixture");
    await verifyActiveClientRetirement(upgrade,fixture,report.checks,()=>database("rockdev"));
    if (process.env.ROCKDEV_TEST_FOCUS === "catalog-v2") {
      await verifyCurrentPlaceMedia(upgrade,fixture,report.checks,(user)=>database("rockdev",user));
    } else if (process.env.ROCKDEV_TEST_FOCUS === "place-admin") {
      await verifyPlaceCommandApi(upgrade,fixture,report.checks,()=>database("rockdev"),{assignmentsOnly:true});
    } else await verifyCurrentDetectorReview(upgrade,fixture,report.checks,()=>database("rockdev"));
    if (process.env.ROCKDEV_TEST_FOCUS === "detector-models") await verifyCurrentDetectorModels(upgrade,fixture,report.checks,()=>database("rockdev"));
  } else {
  await upgrade.query("CREATE DATABASE rockdev_clean");
  await migrate(await database("rockdev_clean"),migrations,"clean");
  const workflowsIndex = migrations.findIndex((item)=>item.name==="048_current_place_workflows.sql");
  assert.ok(workflowsIndex>0);
  await migrate(upgrade,migrations.slice(0,workflowsIndex),"upgrade");
  const fixture = await seedHistoricalEvidence(upgrade);
  await verifyPlaceCommandApi(upgrade,fixture,report.checks,()=>database("rockdev"),{schemaAvailable:false});
  await verifyPlaceCommandPublisher(upgrade,fixture,report.checks,()=>database("rockdev"),{schemaAvailable:false});
  await verifyPlaceCommandRecovery(upgrade,fixture,report.checks,()=>database("rockdev"),{schemaAvailable:false});
  const before = await historicalEvidence(upgrade);
  await migrate(upgrade,migrations.slice(workflowsIndex,workflowsIndex+1),"upgrade");
  assert.deepEqual(await historicalEvidence(upgrade),before);
  report.historicalEvidenceSha256 = createHash("sha256").update(JSON.stringify(before)).digest("hex");
  report.checks.push("historic evidence is byte-for-byte unchanged across 047 to 048");
  await verifyCurrentWorkflows(upgrade,fixture,report.checks,()=>database("rockdev"));
  const beforeRetirement = await historicalEvidence(upgrade);
  await migrate(upgrade,migrations.slice(workflowsIndex+1),"upgrade");
  assert.deepEqual(await historicalEvidence(upgrade),beforeRetirement);
  report.checks.push("client retirement and current media migrations preserve existing policy-1 reviews and current command evidence");
  await verifyDetectorTuning(upgrade,fixture,report.checks,()=>database("rockdev"),{cutoffReady:false});
  await verifyActiveClientRetirement(upgrade,fixture,report.checks,()=>database("rockdev"));
  await verifyCurrentDetectorReview(upgrade,fixture,report.checks,()=>database("rockdev"));
  await verifyCurrentPlaceMedia(upgrade,fixture,report.checks,(user)=>database("rockdev",user));
  await verifyPlaceCommandApi(upgrade,fixture,report.checks,()=>database("rockdev"));
  await verifyPlaceCommandPublisher(upgrade,fixture,report.checks,()=>database("rockdev"));
  await verifyPlaceCommandRecovery(upgrade,fixture,report.checks,()=>database("rockdev"));
  await verifyPlaceCommandReconciliation(upgrade,fixture,report.checks,()=>database("rockdev"));
  // Earlier fixture groups have finished; release their connections before the
  // tuning concurrency check instead of increasing the bounded server capacity.
  for (const client of clients) if (client !== upgrade) await client.end();
  // Complete model/manual-feature work before tuning adds independent Areas to
  // the shared native feature queue; retain the ordinary publisher checks first.
  await verifyCurrentDetectorModels(upgrade,fixture,report.checks,()=>database("rockdev"));
  await verifyDetectorTuning(upgrade,fixture,report.checks,()=>database("rockdev"),{cutoffReady:true});
  }
  report.passed = true;
} catch(error) {
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  await Promise.allSettled(clients.map((client)=>client.end()));
  process.stdout.write(`ROCKDEV_TEST_RESULT=${JSON.stringify(report)}\n`);
}
