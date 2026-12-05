import {retireLocalMapRasters} from "../../scripts/retire-local-map-rasters.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { z } from "zod";
import { pendingHeavyWork } from "./pending-heavy-work.mjs";
import {
  canonicalLocalImageReference,
  parseEnvironment,
  protectedFileMaximumBytes,
  renderCompose,
  validateImageReference,
  validateGeospatialDeploymentManifest,
  validateReleaseEnvironment,
  validateRenderedCompose,
  validateNavigationBoundary,
  validateMerginCommandWorkers,
  validateMerginProvisioningManifest,
} from "./validate-deployment.mjs";

const environmentPath = new URL("./release.env.example", import.meta.url);
const systemdUnitPath = new URL("./systemd/topomare-rockdev.service", import.meta.url);
const environment = parseEnvironment(await readFile(environmentPath, "utf8"));

test("local image validation canonicalizes Docker Hub digest aliases", () => {
  const digest=`sha256:${"a".repeat(64)}`;
  assert.equal(canonicalLocalImageReference(`docker.io/library/postgres@${digest}`),`postgres@${digest}`);
  assert.equal(canonicalLocalImageReference(`docker.io/postgis/postgis@${digest}`),`postgis/postgis@${digest}`);
  assert.equal(canonicalLocalImageReference(`ghcr.io/batestinha/rockdev-api@${digest}`),`ghcr.io/batestinha/rockdev-api@${digest}`);
});



test("production provisioning requires a service reader and accepts retired human accounts", async () => {
  const manifest = JSON.parse(await readFile(new URL("../mergin-production/provisioning-manifest.example.json", import.meta.url), "utf8"));
  const credentials = ["/run/secrets/account-credential", "/run/secrets/owner-account-credential"];
  assert.equal(validateMerginProvisioningManifest(manifest, environment, credentials), manifest.accounts[0]);
  const retiredHuman=structuredClone(manifest);
  const humanId="00000000-0000-4000-8000-000000000003";
  retiredHuman.accounts.push({topomareUserId:humanId,
    credentialFile:"/run/secrets/owner-account-credential",
    credentialSecretRef:`secret://deployment/mergin/accounts/${humanId}`,
    state:"disabled",disableReason:"Rockdev service accounts replaced human Mergin access"});
  for(const project of retiredHuman.projects)project.memberships.push({topomareUserId:humanId,
    role:"writer",state:"revoked",revokeReason:"Human Mergin authoring retired"});
  assert.equal(validateMerginProvisioningManifest(retiredHuman,environment,credentials),retiredHuman.accounts[0]);
  const retainedLegacy=structuredClone(manifest);
  retainedLegacy.projects.push({...structuredClone(manifest.projects[0]),localProjectId:'rockdev-field',projectName:'rockdev',fieldSchemaVersion:'rockdev-field-v1'});
  assert.equal(validateMerginProvisioningManifest(retainedLegacy,environment,credentials),retainedLegacy.accounts[0]);
  retainedLegacy.projects.at(-1).state='active';
  assert.throws(()=>validateMerginProvisioningManifest(retainedLegacy,environment,credentials),/mergin_manifest_subject_reconciliation_invalid/u);
  for (const mutate of [
    m => { m.accounts[0].credentialFile = "/run/secrets/unrelated"; },
    m => { m.projects[0].fieldSchemaVersion = "rockdev-field-v1"; },
    m => { m.projects[0].localProjectId = "rockdev-field"; },
    m => { m.projects[2].memberships[0].role = "writer"; },
    m => { m.projects[2].memberships[0].state = "revoked"; },
    m => { m.operatorTopomareUserId = m.accounts[0].topomareUserId; },
  ]) {
    const changed = structuredClone(manifest); mutate(changed);
    assert.throws(() => validateMerginProvisioningManifest(changed, environment, credentials),
      /mergin_manifest_subject_reconciliation_invalid/u);
  }
});









test("command workers require separate stage identities, secrets and matching enablement",()=>{
  const model={services:{api:{environment:{ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED:environment.get("ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED")}}}};
  for(const [name,id,secret] of [["mergin-intake-worker","topomare-rockdev-command-intake","mergin_command_intake_client_secret"]]) {
    model.services[name]={environment:{ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED:environment.get("ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED"),
      ROCKDEV_MERGIN_COMMAND_PLATFORM_ORIGIN:environment.get("ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN"),
      ROCKDEV_MERGIN_COMMAND_PLATFORM_OIDC_ISSUER:environment.get("ROCKDEV_PLATFORM_OIDC_ISSUER"),ROCKDEV_MERGIN_COMMAND_PLATFORM_CLIENT_ID:id,
      ROCKDEV_MERGIN_COMMAND_PLATFORM_CLIENT_SECRET_FILE:"/run/secrets/command-client-secret"},networks:{egress:{}},
      secrets:[{source:secret,target:"command-client-secret"}]};
  }
  validateMerginCommandWorkers(model,environment);
  for(const mutate of [
    m=>{m.services["mergin-intake-worker"].environment.ROCKDEV_MERGIN_COMMAND_PLATFORM_CLIENT_ID="topomare-rockdev-command-publisher";},
    m=>{m.services["mergin-intake-worker"].environment.ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED="true";},
    m=>{m.services["mergin-intake-worker"].secrets[0].source="platform_client_secret";},
    m=>{delete m.services["mergin-intake-worker"].networks.egress;},
    m=>{m.services.api.secrets=[{source:"mergin_command_intake_client_secret",target:"stolen-secret"}];},
    m=>{m.services.api.environment.ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED="true";},
  ]) {const changed=structuredClone(model);mutate(changed);assert.throws(()=>validateMerginCommandWorkers(changed,environment),/mergin_command_authority_/u);}
  const enabled=new Map(environment);
  enabled.set("ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED","true");
  assert.throws(()=>validateReleaseEnvironment(enabled,{allowExample:true}),/migration_target_command_flag_mismatch/u);
  enabled.set("ROCKDEV_SPATIAL_EPOCH_ENABLED","true");
  assert.doesNotThrow(()=>validateReleaseEnvironment(enabled,{allowExample:true}));
});

test("collaboration publisher has only its database and Platform service credentials",()=>{
  const model=renderCompose(environmentPath.pathname,"rockdev",{collaborationEnabled:true});
  const worker=model.services["mergin-offline-publisher"];
  assert.ok(worker);
  assert.equal(worker.profiles,undefined);
  assert.equal(model.services["mergin-service-projection-publisher"],undefined);
  assert.equal(worker.command[1],"services/api/dist/rockdev/mergin-service-projection-main.js");
  assert.deepEqual(new Set(worker.secrets.map(secret=>secret.source)),
    new Set(["mergin_worker_database_url","platform_client_secret"]));
  assert.deepEqual(new Set(Object.keys(worker.networks)),new Set(["backend","mergin-http","egress"]));
  assert.equal(worker.environment.ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_SECRET_FILE,
    "/run/secrets/platform-client-secret");
  const provisioning=model.services["mergin-service-writer-provision"];
  assert.ok(provisioning);
  assert.deepEqual(new Set(provisioning.secrets.map(secret=>secret.source)),
    new Set(["mergin_provisioning_manifest","mergin_operator_credential","platform_client_secret_operator"]));
  assert.equal(model.secrets.platform_client_secret_operator.file,
    "/etc/topomare/rockdev/secrets/operator/platform-client-secret");
  assert.deepEqual(provisioning.profiles,["service-writer-provision"]);
  assert.deepEqual(model.services["release-readiness"].secrets.map(secret=>secret.source),
    ["api_database_url_operator"]);
  assert.ok(model.services["release-readiness"].depends_on["mergin-offline-publisher"]);
});

test("active client cutoff operator defaults to inspection and requires acknowledged bounded input", async () => {
  const source=stripTypeScriptTypes(await readFile(new URL("../../scripts/retire-active-clients.ts",import.meta.url),"utf8"),{mode:"strip"})
    .replace(/^import [^\n]+;\r?$/gmu,"");
  const execute=new (Object.getPrototypeOf(async function () {}).constructor)("constants","open","isAbsolute","normalize","pg","z","process",source);
  const digest="a".repeat(64), id="09acd329-5e40-4f15-8085-3a790c10765e";
  const manifest={retirementId:id,activatedBy:"b4ca4986-6c7e-499d-8fc9-41f56fef3797",reason:"Reviewed fixture cutoff",
    evidence:{schemaVersion:1,contract:"topomare.rockdev.active-client-retirement.v1",ingressClosed:true,browserQueuesAcknowledged:true,
      backupManifestSha256:digest,drainedWorkEvidenceSha256:digest,acceptedFieldV3EvidenceSha256:digest,
      rejectedRetiredFieldsEvidenceSha256:digest,releaseManifestSha256:digest}};
  async function run(mode,input=manifest) {
    const queries=[],opened=[];
    const files=new Map([["/authority","postgresql://rockdev_owner:fixture-only@database:5432/rockdev\n"],
      ["/manifest",JSON.stringify(input)]]);
    class Client {
      async connect() {}
      async end() {}
      async query(sql,parameters) {
        queries.push({sql,parameters});
        return {rows:sql.includes("active_client_retirement_readiness()")?[{value:{hierarchyEpoch2:true}}]
          :sql.includes("active_client_retirements WHERE")||sql.includes("activate_active_client_retirement(")?[{id}]:[]};
      }
    }
    const open=async (file,flags)=>{
      assert.equal(flags,8);opened.push(file);
      const bytes=Buffer.from(files.get(file));
      return {stat:async ()=>({isFile:()=>true,size:bytes.length,mode:0o600,mtimeMs:1,ctimeMs:1}),close:async ()=>{},
        read:async (target,offset,length,position)=>({bytesRead:bytes.copy(target,offset,position,position+length)})};
    };
    const promise=execute({O_RDONLY:0,O_NOFOLLOW:8},open,p=>p.startsWith("/"),p=>p,{Client},z,
      {argv:["node","operator",...(mode?[mode]:[])],env:{ROCKDEV_DATABASE_URL_FILE:"/authority",ROCKDEV_ACTIVE_CLIENT_RETIREMENT_FILE:"/manifest"},stdout:{write(){}}});
    return {promise,queries,opened};
  }
  const inspect=await run();await inspect.promise;
  assert.deepEqual(inspect.opened,["/authority"]);
  assert.ok(inspect.queries.every(({sql})=>!sql.includes("activate_active_client_retirement(")));
  const activate=await run("activate");await activate.promise;
  assert.deepEqual(activate.queries.find(({sql})=>sql.includes("activate_active_client_retirement(")).parameters,
    [manifest.retirementId,manifest.activatedBy,manifest.reason,manifest.evidence]);
  for(const input of [{...manifest,evidence:{...manifest.evidence,browserQueuesAcknowledged:false}},
    {...manifest,reason:"x".repeat(17000)}]) {
    const denied=await run("activate",input);await assert.rejects(denied.promise);
    assert.deepEqual(denied.opened,["/manifest"]);assert.deepEqual(denied.queries,[]);
  }
});

test("DGT bounded entrypoint uses only its scheduler allowance after refresh", async (t) => {
  // Execute the actual entrypoint control flow, replacing only external effects.
  // Provider/download correctness is covered separately; this checks scheduling.
  const source = await readFile(new URL("../../services/dgt-acquisition-agent/src/main.ts", import.meta.url), "utf8");
  const body = stripTypeScriptTypes(source, { mode: "strip" })
    .replace(/^import [^\n]+;\r?$/gmu, "");
  assert.doesNotMatch(body, /^import /mu);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const quantumSource=stripTypeScriptTypes(await readFile(new URL('../../services/dgt-acquisition-agent/src/quantum.ts',import.meta.url),'utf8'),{mode:'strip'})
    .replace(/^import [^\n]+;\r?$/gmu,'').replace(/^export /gmu,'');
  const {dgtQuantumMilliseconds,runDgtQuantum}=new Function('z',quantumSource+';return {dgtQuantumMilliseconds,runDgtQuantum};')(z);
  const execute = new AsyncFunction("loadConfig", "DgtAcquisitionAgent", "sanitizedFailureCode", "writeFile", "process", "console", "setTimeout", "dgtQuantumMilliseconds", "runDgtQuantum", "performance", "PipelineIoGate", body);

  async function scenario({ enabled = true, runOnce = "true", failAt, signalDuring,
    workJob = "rockdev-acquisition", quantum, queuedSteps=1, refreshMilliseconds=0 } = {}) {
    const events = [];
    const listeners = new Map();
    const config = { enabled };
    const failure = new Error("bounded fixture failure");
    let fresh = runOnce==='true'&&workJob==='rockdev-acquisition';
    let ticks = 0;
    let elapsed = 0;
    class Agent {
      constructor(actual) { assert.equal(actual, config); }
      waitingForResources() { return false; }
      async initialize() { events.push("initialize"); }
      async refreshCatalog() {
        events.push("refresh");
        elapsed += refreshMilliseconds;
        if (failAt === "refresh") throw failure;
        fresh = true;
        if (signalDuring === "refresh") listeners.get("SIGTERM")();
      }
      async tick() {
        assert.ok(++ticks <= (quantum?65:2), "entrypoint must remain bounded");
        if (!enabled) { events.push("disabled"); return false; }
        // Match the preserved agent's initial catalog branch before its queue.
        if (!fresh) { await this.refreshCatalog(); return true; }
        events.push("claim-one");
        if (failAt === "claim") throw failure;
        if (signalDuring === "claim") listeners.get("SIGTERM")();
        return ticks<=queuedSteps;
      }
    }
    const processFixture = {
      env: { ROCKDEV_HEAVY_RUN_ONCE: runOnce, TOPOMARE_WORK_JOB: workJob, TOPOMARE_WORK_QUANTUM_SECONDS:quantum },
      once(signal, callback) { listeners.set(signal, callback); },
    };
    let rejection;
    try {
      await execute(async () => config, Agent, (error) => {
        assert.equal(error, failure);
        return "fixture_failure";
      }, async (path, value, options) => {
        assert.equal(path, "/tmp/rockdev-dgt-acquisition-agent-ready");
        assert.equal(value, "ready\n");
        assert.equal(options.mode, 0o600);
        events.push("ready");
        assert.ok(events.length < 140, "entrypoint must exit within its admitted quantum");
      }, processFixture, { error(value) {
        assert.deepEqual(JSON.parse(value), { event: "dgt_agent_tick_failed", code: "fixture_failure" });
        events.push("sanitized-error");
      }, log(value) {
        const result=JSON.parse(value);
        assert.equal(result.schemaVersion,'topomare.worker-result.v1');
        assert.equal(result.outcome,failAt?'failed':'progressed');
        assert.ok(!value.includes(failure.message),'worker result must not expose internal failures');
      } }, () => {
        throw new Error("one-shot or stopped entrypoint must not sleep");
      },dgtQuantumMilliseconds,runDgtQuantum,{now:()=>elapsed},class { allowed(){return true;} });
    } catch (error) { rejection = error; }
    return { events, rejection, failure, exitCode:processFixture.exitCode };
  }

  await t.test("enabled acquisition uses its frozen catalog and claims exactly once", async () => {
    const result = await scenario();
    assert.equal(result.rejection, undefined);
    assert.deepEqual(result.events, ["initialize", "ready", "claim-one", "ready", "ready"]);
  });
  await t.test("catalog-only light work records one snapshot without claiming acquisition", async () => {
    const result = await scenario({ workJob: "rockdev-source-refresh" });
    assert.equal(result.rejection, undefined);
    assert.deepEqual(result.events, ["initialize", "ready", "refresh", "ready"]);
  });
  await t.test("disabled one-shot makes no provider or queue call", async () => {
    const result = await scenario({ enabled: false });
    assert.equal(result.rejection, undefined);
    assert.deepEqual(result.events, ["initialize", "ready", "disabled", "ready", "ready"]);
  });
  for (const failAt of ["refresh", "claim"]) {
    await t.test(`${failAt} failure remains terminal and sanitized`, async () => {
      const result = await scenario({ failAt,workJob:failAt==='refresh'?'rockdev-source-refresh':'rockdev-acquisition' });
      assert.equal(result.rejection, undefined);
      assert.equal(result.exitCode,1);
      assert.equal(result.events.at(-1), "sanitized-error");
      assert.equal(result.events.filter((event) => event === "claim-one").length, failAt === "claim" ? 1 : 0);
    });
  }
  await t.test("stop during refresh does not start a queued item", async () => {
    const result = await scenario({ signalDuring: "refresh",workJob:'rockdev-source-refresh' });
    assert.equal(result.rejection, undefined);
    assert.deepEqual(result.events, ["initialize", "ready", "refresh", "ready"]);
  });
  await t.test("continuous mode keeps its existing tick and graceful stop", async () => {
    const result = await scenario({ runOnce: "false", signalDuring: "refresh" });
    assert.equal(result.rejection, undefined);
    assert.deepEqual(result.events, ["initialize", "ready", "refresh", "ready"]);
  });
  await t.test("invalid run-once value still rejects before initialization", async () => {
    const result = await scenario({ runOnce: "yes" });
    assert.match(result.rejection.message, /must be exactly true or false/u);
    assert.deepEqual(result.events, []);
  });
  await t.test('a scheduler admission verifies multiple inputs serially and stops when idle',async()=>{
    const result=await scenario({quantum:'780',queuedSteps:24});
    assert.equal(result.rejection,undefined);
    assert.equal(result.events.filter(e=>e==='refresh').length,0);
    assert.equal(result.events.filter(e=>e==='claim-one').length,25);
  });
  await t.test('an admitted batch stops after the current file on SIGTERM',async()=>{
    const result=await scenario({quantum:'780',queuedSteps:24,signalDuring:'claim'});
    assert.equal(result.rejection,undefined);assert.equal(result.events.filter(e=>e==='claim-one').length,1);
  });
  await t.test('catalog-only work never consumes the acquisition queue even with an allowance',async()=>{
    const result=await scenario({quantum:'780',workJob:'rockdev-source-refresh'});
    assert.equal(result.rejection,undefined);assert.equal(result.events.filter(e=>e==='claim-one').length,0);
  });
  await t.test('catalog refresh has a separate admission and never claims acquisition',async()=>{
    const result=await scenario({quantum:'780',refreshMilliseconds:720000,workJob:'rockdev-source-refresh'});
    assert.equal(result.rejection,undefined);assert.equal(result.events.filter(e=>e==='claim-one').length,0);
  });
});



async function withDgtEnabledEnvironment(callback) {
  const directory = await mkdtemp(join(tmpdir(), "rockdev-dgt-enabled-"));
  const path = join(directory, "release.env");
  const contents = (await readFile(environmentPath, "utf8")).replace(
    "ROCKDEV_DGT_ACQUISITION_ENABLED=false",
    "ROCKDEV_DGT_ACQUISITION_ENABLED=true",
  );
  await writeFile(path, contents, { mode: 0o600 });
  try {
    return await callback(path, parseEnvironment(contents));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("systemd lifecycle starts only the portable core profile behind release and storage guards", async () => {
  const unit = await readFile(systemdUnitPath, "utf8");
  const lifecycleCommands = unit.split("\n").filter((line) =>
    line.startsWith("ExecStart=") || line.startsWith("ExecStop="));
  assert.equal(lifecycleCommands.length, 2);
  assert.equal(lifecycleCommands.every((line) => line.includes(" --profile core ")), true);
  assert.equal(lifecycleCommands.some((line) => line.includes("dgt-acquisition")), false);
  assert.match(unit, /ConditionPathExists=\/etc\/topomare\/enabled-release-set\.json/u);
  assert.match(unit, /ConditionPathIsMountPoint=\/srv\/topomare-data/u);
  assert.match(unit, /BindsTo=srv-topomare\\x2ddata\.mount/u);
  assert.match(unit, /Requires=docker\.service topomare-storage-guard\.service/u);
  assert.doesNotMatch(unit, /topomare-storage\.target/u);
  assert.match(unit, /verify-volumes --service rockdev/u);
  assert.match(unit, /\/etc\/topomare\/rockdev\/compose\.security\.yaml/u);
  assert.match(unit, /\[Install\]\nWantedBy=multi-user\.target/u);
});

test("protected geospatial evidence has a bounded non-credential size exception", () => {
  assert.equal(protectedFileMaximumBytes("api_database_url"), 64 * 1024);
  assert.equal(protectedFileMaximumBytes("geospatial_deployment_manifest"), 8 * 1024 * 1024);
  assert.equal(protectedFileMaximumBytes("geospatial-deployment-manifest"), 64 * 1024);
});

async function currentGeospatialFixture() {
  return retireLocalMapRasters(JSON.parse(await readFile(new URL("./test-fixtures/discovery-geospatial.json", import.meta.url), "utf8"))).manifest;
}

test("current release rejects every retired deployment and map catalog contract", async () => {
  const current = await currentGeospatialFixture();
  assert.doesNotThrow(() => validateGeospatialDeploymentManifest(current, environment));
  for (const version of [1, 2, 3]) {
    const retired = structuredClone(current);
    retired.schemaVersion = version;
    retired.contract = `topomare.rockdev.geospatial-deployment.v${version}`;
    assert.throws(() => validateGeospatialDeploymentManifest(retired), /national_geospatial_manifest_invalid/u);
    const crossed = structuredClone(current);
    crossed.catalog.schemaVersion = version;
    crossed.catalog.contract = `topomare.rockdev.map-catalog.v${version}`;
    assert.throws(() => validateGeospatialDeploymentManifest(crossed), /national_geospatial_manifest_invalid/u);
  }
});

test("current deployment binds immutable national artifacts and distinct display terrain", async () => {
  const manifest = await currentGeospatialFixture();
  assert.doesNotThrow(() => validateGeospatialDeploymentManifest(manifest, environment));
  for (const mutate of [
    value => { value.catalog.trailRoutingGraph.shards[0].archiveSha256 = "f".repeat(64); },
    value => { value.artifacts[0].acquisitionUrl = value.catalog.sources[0].archiveUrl; },
    value => { value.nationalDerivations[0].receiptSha256="f".repeat(64); },
  ]) {
    const changed = structuredClone(manifest); mutate(changed);
    assert.throws(() => validateGeospatialDeploymentManifest(changed, environment), /national_geospatial_manifest_invalid/u);
  }

  const commercial = structuredClone(manifest);
  commercial.usageClass = "COMMERCIAL";
  assert.throws(() => validateGeospatialDeploymentManifest(commercial, environment),
    /national_geospatial_manifest_invalid/u);

  const scoringLeak = structuredClone(manifest);
  scoringLeak.catalog.sources.find((source) =>
    source.sourceId === "portugal-copernicus-dsm").terrainPurpose = "ANALYSIS";
  assert.throws(() => validateGeospatialDeploymentManifest(scoringLeak, environment),
    /national_geospatial_manifest_invalid/u);

  const missingGeology = structuredClone(manifest);
  missingGeology.artifacts = missingGeology.artifacts.filter((artifact) =>
    artifact.sourceId !== "portugal-copernicus-dsm");
  assert.throws(() => validateGeospatialDeploymentManifest(missingGeology, environment),
    /national_geospatial_manifest_invalid/u);
});

test("documentation release renders only in explicit example mode", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.doesNotThrow(() => validateRenderedCompose(model, environment, { allowExample: true }));
  assert.throws(() => validateReleaseEnvironment(environment), /image_not_digest_pinned/u);
});

test("the isolated restore rehearsal project renders without weakening production naming", () => {
  const model = renderCompose(environmentPath.pathname, "rockdev-restore-rehearsal");
  assert.doesNotThrow(() => validateRenderedCompose(model, environment, {
    allowExample: true,
    projectName: "rockdev-restore-rehearsal",
  }));
  assert.throws(() => validateRenderedCompose(model, environment, { allowExample: true }),
    /compose_project_invalid/u);
});

test("runtime images require immutable digests without a clean-tree requirement", () => {
  const reference = `ghcr.io/batestinha/rockdev-api@sha256:${"12".repeat(32)}`;
  assert.equal(validateImageReference(reference, "api"), reference);
  assert.throws(() => validateImageReference("ghcr.io/batestinha/rockdev-api:latest", "api"),
    /image_not_digest_pinned/u);
  assert.equal(environment.has("ROCKDEV_SOURCE_COMMIT"), true);
  const candidate = new Map(environment);
  candidate.delete("ROCKDEV_SOURCE_COMMIT");
  assert.doesNotThrow(() => validateReleaseEnvironment(candidate, { allowExample: true }));
});

test("release binds current imagery and terrain and rejects retired detector flags", () => {
  validateReleaseEnvironment(environment,{allowExample:true});
  for(const [key,value] of [["ROCKDEV_MAP_IMAGERY_FILE_NAME","arrabida-ortofotos-2025-v1.pmtiles"],
    ["ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME","arrabida-terrain-render-v1.pmtiles"],
    ["ROCKDEV_DETECTOR_GENERATION_ENABLED","false"],["ROCKDEV_DETECTOR_TUNING_ENABLED","false"]]) {
    const changed=new Map(environment);changed.set(key,value);
    assert.throws(()=>validateReleaseEnvironment(changed,{allowExample:true}),/retired_map_environment|retired_discovery_environment/u);
  }
});

test("Compose rejects a public private service and export network drift", () => {
  const model = renderCompose(environmentPath.pathname);
  const publicDatabase = structuredClone(model);
  publicDatabase.services.database.ports = [{ host_ip: "0.0.0.0", published: 5432, target: 5432 }];
  assert.throws(() => validateRenderedCompose(publicDatabase, environment, { allowExample: true }),
    /private_service_published:database/u);

  const broadExport = structuredClone(model);
  broadExport.services["drawpile-export-worker"].networks.egress = {};
  assert.throws(() => validateRenderedCompose(broadExport, environment, { allowExample: true }),
    /drawpile_export_boundary_invalid/u);
});

test("every loopback-published service has a host-reachable network", () => {
  const model = renderCompose(environmentPath.pathname);
  const isolatedWeb = structuredClone(model);
  isolatedWeb.services.web.networks = { backend: {} };
  assert.throws(() => validateRenderedCompose(isolatedWeb, environment, { allowExample: true }),
    /published_service_has_only_internal_networks:web/u);
});

test("map acquisition is image-backed and reachable only through the web tier", () => {
  const model = renderCompose(environmentPath.pathname);
  const acquisition = model.services["map-acquisition"];
  assert.deepEqual(Object.keys(acquisition.networks), ["map-acquisition"]);
  assert.deepEqual(acquisition.volumes, undefined);
  assert.equal(model.networks["map-acquisition"].internal, true);
  assert.equal(model.services.web.depends_on["map-acquisition"].condition, "service_healthy");
  assert.deepEqual(Object.keys(model.services["map-acquisition-bootstrap"].networks), ["ingress"]);
  assert.equal(model.services["map-acquisition-bootstrap"].ports[0].host_ip, "127.0.0.1");
  assert.equal(model.services["map-acquisition-bootstrap"].ports[0].published, "3330");
  assert.equal(model.services["map-acquisition-bootstrap"].restart, "no");
  assert.deepEqual(model.services["map-data-init"].cap_add, ["DAC_OVERRIDE", "CHOWN"]);
  const inaccessibleMaps = structuredClone(model);
  delete inaccessibleMaps.services["map-data-init"].cap_add;
  assert.throws(() => validateRenderedCompose(inaccessibleMaps, environment, { allowExample: true }),
    /offline_map_initializer_invalid/u);

  const mountedHostData = structuredClone(model);
  mountedHostData.services["map-acquisition"].volumes = [{
    type: "bind",
    source: "/tmp/maps",
    target: "/usr/share/nginx/html",
  }];
  assert.throws(() => validateRenderedCompose(mountedHostData, environment, { allowExample: true }),
    /compose_source_bind:map-acquisition/u);

  // The field publisher may read only the host interactive-priority status directory, read-only.
  const [statusMount] = model.services["mergin-offline-publisher"].volumes;
  assert.deepEqual({ source: statusMount.source, target: statusMount.target, read_only: statusMount.read_only },
    { source: "/run/topomare/workload-summary", target: "/workload-summary", read_only: true });
  for (const drift of [{ read_only: false }, { target: "/data" }, { source: "/run/topomare" },
    { bind: { create_host_path: true } }]) {
    const changed = structuredClone(model);
    Object.assign(changed.services["mergin-offline-publisher"].volumes[0], drift);
    assert.throws(() => validateRenderedCompose(changed, environment, { allowExample: true }),
      /compose_source_bind:mergin-offline-publisher/u);
  }
});

test("disabled DGT acquisition omits its service and independently authenticated secrets", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.equal(model.services.api.environment.ROCKDEV_DGT_AGENT_IMAGE_DIGEST,environment.get("ROCKDEV_DGT_AGENT_IMAGE_DIGEST"));
  assert.equal(model.services["dgt-acquisition-agent"], undefined);
  assert.equal(model.secrets.dgt_agent_platform_client_secret, undefined);
  assert.equal(model.secrets.dgt_agent_machine_delegation, undefined);
  assert.equal(Object.keys(model.secrets).length, 78);
  assert.doesNotThrow(() => validateRenderedCompose(model, environment, { allowExample: true }));
});

test('Drawpile worker retains HTTPS media access without direct native-server access',()=>{
  const model=renderCompose(environmentPath.pathname);
  validateRenderedCompose(model,environment,{allowExample:true});
  const disconnected=structuredClone(model);delete disconnected.services['drawpile-outbox-worker'].networks.egress;
  assert.throws(()=>validateRenderedCompose(disconnected,environment,{allowExample:true}),/drawpile_outbox_media_https_egress_missing/u);
  const direct=structuredClone(model);direct.services['drawpile-outbox-worker'].networks['drawpile-native-control']={};
  assert.throws(()=>validateRenderedCompose(direct,environment,{allowExample:true}),/drawpile_outbox_server_reachability/u);
});

test("current images require the current schema in both operator gates", () => {
  const model=renderCompose(environmentPath.pathname);
  assert.equal(environment.get("ROCKDEV_MIGRATION_TARGET"),"254_dgt_provider_account_provenance.sql");
  assert.equal(model.services.migrate.environment.ROCKDEV_MIGRATION_TARGET,"254_dgt_provider_account_provenance.sql");
  assert.equal(model.services["release-readiness"].environment.ROCKDEV_MIGRATION_TARGET,"254_dgt_provider_account_provenance.sql");
  for(const target of ["205_projection_supersession_receipts.sql","212_mergin_worker_problem_stage_reads.sql",
    "213_numbered_topo_presentation_refresh.sql","214_collaboration_topo_status_place_binding.sql",
    "215_acquisition_pending_state_lookup.sql","216_service_projection_writer_login.sql",
    "217_scanning_invalid_mask_resolution.sql",
    "218_photo_replacement_line_lock_privilege.sql",
    "219_live_e2e_fixture_archive_receipts.sql","226_offline_replacement_journal_v9.sql",
    "227_verified_map_pack_delivery.sql","228_geographic_grouping_policy.sql",
    "229_lidar_only_discovery.sql","230_arrabida_candidate_removal.sql",
    "312_local_cadastral_context.sql","313_vector_overlay_display.sql","314_authority_route_map_pack_v13.sql","315_vector_overlay_build_statistics.sql"]){
    const staged=new Map(environment);staged.set("ROCKDEV_MIGRATION_TARGET",target);
    assert.doesNotThrow(()=>validateReleaseEnvironment(staged,{allowExample:true}));
  }
  for (const target of ["037_dgt_acquisition.sql","043_detector_generation_profiles.sql","046_legacy_detector_retirement.sql","047_field_v2_projection_and_offline_sync_v3.sql","054_current_mergin_attachments.sql","056_current_lneg_training.sql","190_characteristic_numeric_filter_indexes.sql"]) {
    const retired=new Map(environment);retired.set("ROCKDEV_MIGRATION_TARGET",target);
    assert.throws(()=>validateReleaseEnvironment(retired,{allowExample:true}),/migration_target_invalid/u);
  }
  const generation=new Map(environment);generation.set("ROCKDEV_DISCOVERY_ENABLED","true");
  assert.throws(()=>validateReleaseEnvironment(generation,{allowExample:true}),/migration_target_feature_flag_mismatch/u);
  generation.set("ROCKDEV_SPATIAL_EPOCH_ENABLED","true");validateReleaseEnvironment(generation,{allowExample:true});
  const offline=new Map(environment);offline.set("ROCKDEV_OFFLINE_SYNC_V9_ENABLED","true");
  validateReleaseEnvironment(offline,{allowExample:true});
  for (const target of ["227_verified_map_pack_delivery.sql","228_geographic_grouping_policy.sql",
    "229_lidar_only_discovery.sql","230_arrabida_candidate_removal.sql","231_geology_data_releases.sql",
    "232_temporary_lidar_inputs.sql","233_polygon_scan_exclusions.sql","234_compact_route_label_previews.sql",
    "235_archived_drawing_presentation_revisions.sql","236_purge_outside_arrabida_lidar_history.sql",
    "237_requeue_colliding_drawpile_metadata_revision.sql","238_route_free_map_packs.sql","239_order_manual_scanning.sql",
    "312_local_cadastral_context.sql","313_vector_overlay_display.sql","314_authority_route_map_pack_v13.sql","315_vector_overlay_build_statistics.sql"]) {
    offline.set("ROCKDEV_MIGRATION_TARGET",target);
    assert.doesNotThrow(()=>validateReleaseEnvironment(offline,{allowExample:true}));
  }
  offline.set("ROCKDEV_MIGRATION_TARGET","219_live_e2e_fixture_archive_receipts.sql");
  assert.throws(()=>validateReleaseEnvironment(offline,{allowExample:true}),/migration_target_offline_sync_flag_mismatch/u);
  offline.set("ROCKDEV_OFFLINE_SYNC_V9_ENABLED","invalid");
  assert.throws(()=>validateReleaseEnvironment(offline,{allowExample:true}),/feature_flag_invalid:ROCKDEV_OFFLINE_SYNC_V9_ENABLED/u);
  const drifted=structuredClone(model);drifted.services.migrate.environment.ROCKDEV_MIGRATION_TARGET="054_current_mergin_attachments.sql";
  assert.throws(()=>validateRenderedCompose(drifted,environment,{allowExample:true}),/migration_target_configuration_invalid/u);
});

test('current scanning and container-name migrations retain offline compatibility and exact reader image binding',async()=>{
  const current=new Map(environment);current.set('ROCKDEV_OFFLINE_SYNC_V9_ENABLED','true');
  for(const target of ['255_scanning_manual_batch_order.sql','256_scanning_wait_for_lidar_registration.sql',
    '257_scanning_input_download_admission.sql','258_scanning_registration_preflight.sql','259_container_name_components.sql','260_scanning_manual_amendments.sql','261_discovery_context_admission.sql','262_discovery_context_assessment_keys.sql',
    '263_scanning_liveness_recovery.sql','264_entry_free_shared_access_v3.sql','265_offline_access_v11.sql',
    '266_catalog_v6_entry_free_access_boundary.sql','267_map_pack_v10_entry_free_workspace.sql',
    '26301_discovery_candidate_projection.sql','270_discovery_candidate_projection.sql','271_regrouping_association_retirement_origin.sql',
    '272_cesium_3d_runtime_accounts.sql','273_map_3d_provider_budgets.sql','274_map_pack_v11_imagery_provenance.sql',
    '275_published_imagery_overviews.sql','276_container_boundary_colors.sql','344_candidate_source_class_index.sql','415_opportunity_consumption.sql','416_current_presented_media.sql']){
    await readFile(new URL('../../db/migrations/'+target,import.meta.url));
    current.set('ROCKDEV_MIGRATION_TARGET',target);assert.doesNotThrow(()=>validateReleaseEnvironment(current,{allowExample:true}));
  }
  current.set('ROCKDEV_DGT_AGENT_IMAGE_DIGEST','sha256:'+'f'.repeat(64));
  assert.throws(()=>validateReleaseEnvironment(current,{allowExample:true}),/dgt_agent_image_digest_mismatch/u);
});

test("enabled DGT acquisition retains its isolated two-secret boundary", async () => {
  await withDgtEnabledEnvironment(async (path, enabledEnvironment) => {
    const disabledProfileModel = renderCompose(path);
    assert.throws(
      () => validateRenderedCompose(disabledProfileModel, enabledEnvironment, {
        allowExample: true,
      }),
      /dgt_acquisition_agent_boundary_invalid/u,
    );

    const model = renderCompose(path, "rockdev", { dgtEnabled: true });
    const agent = model.services["dgt-acquisition-agent"];
    const initializer = model.services["dgt-acquisition-data-init"];
    assert.deepEqual(agent.profiles, ["dgt-acquisition"]);
    assert.deepEqual(Object.keys(agent.networks).sort(), ["backend", "egress"]);
    assert.equal(Object.keys(agent.environment).some((key) => key.includes("DATABASE")), false);
    assert.deepEqual(agent.secrets.map((secret) => secret.source).sort(), [
      "dgt_agent_machine_delegation",
      "dgt_agent_platform_client_secret",
    ]);
    assert.equal(agent.volumes.length, 3);
    assert.equal(agent.volumes.filter(v=>v.read_only).length,2);
    assert.equal(agent.volumes[0].source, "dgt-acquisition-data");
    assert.equal(agent.volumes[0].read_only, undefined);
    assert.equal(initializer.network_mode, "none");
    assert.deepEqual(initializer.cap_drop, ["ALL"]);
    assert.deepEqual(initializer.cap_add, ["CHOWN", "FOWNER"]);
    assert.equal(enabledEnvironment.get("ROCKDEV_DGT_ACQUISITION_ENABLED"), "true");
    assert.equal(enabledEnvironment.get("ROCKDEV_SPATIAL_EPOCH_ENABLED"), "false");
    assert.equal(enabledEnvironment.get("ROCKDEV_DISCOVERY_ENABLED"), "false");
    assert.equal(Object.keys(model.secrets).length, 80);
    assert.doesNotThrow(() => validateRenderedCompose(model, enabledEnvironment, {
      allowExample: true,
    }));
    const enabledProfileWithDisabledFlag = structuredClone(model);
    enabledProfileWithDisabledFlag.services.api.environment.ROCKDEV_DGT_ACQUISITION_ENABLED =
      "false";
    assert.throws(
      () => validateRenderedCompose(enabledProfileWithDisabledFlag, environment, {
        allowExample: true,
      }),
      /dgt_acquisition_agent_disabled_profile_invalid/u,
    );

    const databaseCredential = structuredClone(model);
    databaseCredential.services["dgt-acquisition-agent"].environment.DATABASE_URL_FILE =
      "/run/secrets/api-database-url";
    assert.throws(
      () => validateRenderedCompose(databaseCredential, enabledEnvironment, { allowExample: true }),
      /dgt_acquisition_agent_boundary_invalid/u,
    );

    const databaseNetwork = structuredClone(model);
    databaseNetwork.services["dgt-acquisition-agent"].networks["database"] = null;
    assert.throws(
      () => validateRenderedCompose(databaseNetwork, enabledEnvironment, { allowExample: true }),
      /dgt_acquisition_agent_boundary_invalid/u,
    );
  });
});

test("deployment validation does not impose an aggregate host-memory prerequisite", () => {
  const model = renderCompose(environmentPath.pathname);
  model.services["drawpile-export-worker"].mem_limit = 64 * 1024 ** 3;
  assert.doesNotThrow(() => validateRenderedCompose(model, environment, { allowExample: true }));
});

test("shared-host worker concurrency starts at one", () => {
  const candidate = new Map(environment);
  candidate.set("ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS", "2");
  assert.throws(() => validateReleaseEnvironment(candidate, { allowExample: true }),
    /worker_concurrency_invalid:ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS/u);
});

test("Drawpile media control uses the protected media gateway origin", () => {
  const candidate = new Map(environment);
  candidate.set("ROCKDEV_DRAWPILE_MEDIA_GATEWAY_ORIGIN", "https://rockdev.topomare.de");
  assert.throws(() => validateReleaseEnvironment(candidate, { allowExample: true }),
    /drawpile_media_control_origin_invalid/u);
});

test("retired Mergin browser handoff has no API credential or configuration", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.equal(model.services.api.environment.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_ID,undefined);
  assert.equal(model.services.api.secrets.some(secret=>
    secret.target==="mergin-browser-session-credential"),false);
  const reenabled=structuredClone(model);
  reenabled.services.api.environment.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_ID="rockdev-field-v5";
  assert.throws(() => validateRenderedCompose(reenabled,environment,{allowExample:true}),
    /retired_mergin_browser_handoff_present/u);
});

test("single-host Compose uses scoped host files instead of Swarm-only external secrets", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.equal(Object.keys(model.secrets).length, 78);
  assert.equal(model.secrets.api_database_url.external, undefined);
  assert.equal(
    model.secrets.api_database_url.file,
    "/etc/topomare/rockdev/secrets/node/rockdev-api-database-url",
  );
  assert.equal(
    model.secrets.api_database_url_operator.file,
    "/etc/topomare/rockdev/secrets/operator/rockdev-api-database-url",
  );
  assert.equal(
    model.secrets.mergin_owner_account_credential.file,
    "/etc/topomare/rockdev/secrets/operator/mergin-owner-account-credential",
  );
  assert.equal(
    model.services["provision-mergin"].secrets.some((secret) =>
      secret.source === "mergin_owner_account_credential" &&
      secret.target === "owner-account-credential"),
    true,
  );

  const escaped = structuredClone(model);
  escaped.secrets.api_database_url.file = "/tmp/rockdev-api-database-url";
  assert.throws(() => validateRenderedCompose(escaped, environment, { allowExample: true }),
    /secret_file_scope_invalid:api_database_url/u);
});

test("Drawpile production requires TLS, an isolated bootstrap, and separate signing identities", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.equal(model.services["drawpile-bootstrap"].network_mode, "none");
  assert.deepEqual(model.services["drawpile-bootstrap"].networks, undefined);
  assert.match(model.services["drawpile-server"].command.join(" "), /--ssl-cert .*--ssl-key/u);

  const plaintext = structuredClone(model);
  plaintext.services["drawpile-server"].command = ["--listen", "0.0.0.0"];
  assert.throws(() => validateRenderedCompose(plaintext, environment, { allowExample: true }),
    /drawpile_server_tls_missing/u);

  const sharedSigningIdentity = new Map(environment);
  sharedSigningIdentity.set(
    "ROCKDEV_DRAWPILE_EXPORT_SIGNING_KEY_ID",
    environment.get("ROCKDEV_DRAWPILE_SIGNING_KEY_ID"),
  );
  assert.throws(() => validateReleaseEnvironment(sharedSigningIdentity, { allowExample: true }),
    /drawpile_signing_key_ids_not_distinct/u);
});

test("portable downloads give the read-only web tier access to verified publications",()=>{
  const model=renderCompose(environmentPath.pathname);
  validateRenderedCompose(model,environment,{allowExample:true});
  const denied=structuredClone(model);denied.services.web.group_add=[];
  assert.throws(()=>validateRenderedCompose(denied,environment,{allowExample:true}),/portable_map_web_reader_group_missing/u);
  const privateDirectory=structuredClone(model);
  privateDirectory.services["map-pack-data-init"].command[0]=
    "chown 62004:62004 /var/lib/rockdev-map-packs && chmod 0700 /var/lib/rockdev-map-packs";
  assert.throws(()=>validateRenderedCompose(privateDirectory,environment,{allowExample:true}),/portable_map_directory_permissions_invalid/u);
});

test("media initialization is isolated and capability-bounded", () => {
  const model = renderCompose(environmentPath.pathname);
  const initializer = model.services["media-data-init"];
  assert.equal(initializer.network_mode, "none");
  assert.deepEqual(initializer.cap_add, ["CHOWN", "FOWNER"]);
  assert.deepEqual(initializer.cap_drop, ["ALL"]);
  assert.equal(initializer.user, "0:0");
});

test("terrain detector initialization preserves its portable root and private children", async () => {
  const model = renderCompose(environmentPath.pathname);
  const worker = model.services["terrain-detector-worker"];
  const initializer = model.services["detector-data-init"];
  assert.equal(worker.healthcheck.start_period, "10m0s");
  assert.equal(initializer.network_mode, "none");
  assert.deepEqual(initializer.cap_add, ["CHOWN", "FOWNER", "DAC_OVERRIDE"]);
  assert.deepEqual(initializer.cap_drop, ["ALL"]);
  assert.equal(initializer.user, "0:0");
  assert.match(initializer.command[0], /chmod 0710.*discovery.*chmod 0750.*artifacts/u);
  const volumeBindings = JSON.parse(await readFile(new URL("../portability/volume-bindings.v1.json", import.meta.url), "utf8"));
  const rootBinding = volumeBindings.bindings.find(binding => binding.volume === "topomare-rockdev-detector-data-v1");
  assert.ok(rootBinding, "detector data needs a portable volume binding");
  const modes = new Map(initializer.command[0].split(" && ").filter(command => command.startsWith("chmod "))
    .flatMap(command => { const [, mode, ...paths] = command.split(" "); return paths.map(path => [path, mode]); }));
  assert.equal(modes.get("/var/lib/rockdev-detector"), rootBinding.mode);
  assert.equal(modes.get("/var/lib/rockdev-detector/discovery"), "0710");
  assert.equal(modes.get("/var/lib/rockdev-detector/discovery/sources"), "0700");
  assert.equal(modes.get("/var/lib/rockdev-detector/discovery/work"), "0700");

  const traversalDenied = structuredClone(model);
  traversalDenied.services["detector-data-init"].cap_add = ["CHOWN", "FOWNER"];
  assert.throws(
    () => validateRenderedCompose(traversalDenied, environment, { allowExample: true }),
    /terrain_detector_initializer_boundary_invalid/u,
  );

  const prematureHealthFailure = structuredClone(model);
  delete prematureHealthFailure.services["terrain-detector-worker"].healthcheck.start_period;
  assert.throws(
    () => validateRenderedCompose(prematureHealthFailure, environment, { allowExample: true }),
    /terrain_detector_worker_boundary_invalid/u,
  );
});

test("one discovery worker shares protected artifacts read-only with the API", () => {
  const model=renderCompose(environmentPath.pathname);validateRenderedCompose(model,environment,{allowExample:true});
  assert.equal(model.services["detector-tuning-worker"],undefined);
  assert.equal(model.services["detector-source-seed"],undefined);
  assert.equal(model.services["detector-rollout-readiness"],undefined);
  const worker=model.services["terrain-detector-worker"];
  assert.equal(Number(worker.mem_limit),1280*1024**2);assert.equal(Number(worker.memswap_limit),1280*1024**2);assert.equal(Number(worker.cpus),1);
  for(const mutate of [m=>{m.services.api.volumes.find(v=>v.source==="detector-data").read_only=false;},
    m=>{m.services["terrain-detector-worker"].mem_limit=2048*1024**2;},
    m=>{m.services["terrain-detector-worker"].environment.ROCKDEV_DISCOVERY_MODELS_ROOT="/downloaded-unpinned";},
    m=>{m.services["detector-tuning-worker"]={image:worker.image};}]) {
    const changed=structuredClone(model);mutate(changed);assert.throws(()=>validateRenderedCompose(changed,environment,{allowExample:true}));
  }
});

test("Drawpile storage initialization is isolated and capability-bounded", () => {
  const model = renderCompose(environmentPath.pathname);
  const initializer = model.services["drawpile-data-init"];
  assert.equal(initializer.network_mode, "none");
  assert.deepEqual(initializer.cap_add, ["CHOWN", "FOWNER"]);
  assert.deepEqual(initializer.cap_drop, ["ALL"]);
  assert.equal(initializer.user, "0:0");
  assert.equal(initializer.volumes.length, 3);
});

test("Mergin provisioning can reach only the dedicated audit database network", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.equal(model.services["provision-mergin"].networks["mergin-backend"] !== undefined, true);
  assert.equal(model.services["mergin-bootstrap-audit-role"].networks["mergin-backend"] !== undefined,
    true);
  const disconnected = structuredClone(model);
  delete disconnected.services["provision-mergin"].networks["mergin-backend"];
  assert.throws(() => validateRenderedCompose(disconnected, environment, { allowExample: true }),
    /mergin_provisioning_audit_network_missing/u);
});

test("pending heavy work preserves app feature gates and uses only read-only native eligibility methods", async () => {
  const probe=await readFile(new URL('./pending-heavy-work.mjs',import.meta.url),'utf8');
  assert.match(probe,/new pg\.Pool/u);
  assert.match(probe,/max: 1, options: "-c default_transaction_read_only=on"/u);
  assert.doesNotMatch(probe,/new pg\.Client/u);
  const workClass = (queued) => ({ queued: queued ? 1 : 0, active: 0, oldestQueuedAt: null });
  const job = (foreground, background) => ({ foreground: workClass(foreground),
    background: workClass(background), lastCompletedAt: null });
  const detectorJob = (foreground, background, scanningPaused = false) => ({
    ...job(foreground, background), activityKey: "discovery-maintenance", scanningPaused,
  });
  let dgtCalls = 0, detectorCalls = 0;
  const options = {
    dgtEnabled: false, discoveryEnabled: false,
    dgtAgentImageDigest: `sha256:${"d".repeat(64)}`,
    dgt: { nextCredentialValidation: async () => { dgtCalls += 1; return {}; },
      nextPreviewRequest: async () => null, networkWorkPending: async () => false,
      nextRetentionWork: async () => null },
    discovery: { pending: async () => { detectorCalls += 1; return true; } },
  };
  const database = { query: async (sql, parameters = []) => {
    assert.match(sql, /^SELECT EXISTS /u);
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|FOR UPDATE|SKIP LOCKED)\b/u);
    assert.doesNotMatch(sql, /drawpile_export_worker_claims/u);
    if (sql.includes('drawing_export_jobs')) assert.match(sql, /PUBLICATION_RECEIPTED/u);
    if (sql.includes("agentImageDigest")) assert.deepEqual(parameters, [options.dgtAgentImageDigest]);
    if (sql.includes('national_map_pack_work')) {
      assert.match(sql, /r\.plan->>'schemaVersion' IN \('5','6','7','8','9','10','11','12','13'\)/u);
      assert.match(sql, /r\.plan->>'schemaVersion' NOT IN \('5','6','7','8','9','10','11','12','13'\)/u);
      assert.match(sql, /w\.state='READY'.*p\.expires_at>clock_timestamp\(\)/u);
      assert.match(sql, /e\.event='DELIVERY_READY'/u);
      assert.doesNotMatch(sql, /schemaVersion'\s*(?:=|<>)'4'/u);
    }
    return { rows: [{ pending: false }] };
  } };
  assert.deepEqual(await pendingHeavyWork(database, options), {
    "rockdev-acquisition": job(false, false), "rockdev-detector": detectorJob(false, false),
    "rockdev-source-refresh": job(false, false),
    "rockdev-export": job(false, false), "rockdev-map-pack": job(false, false) });
  assert.equal(dgtCalls + detectorCalls, 0);
  assert.deepEqual(await pendingHeavyWork(database, { ...options, dgtEnabled: true, discoveryEnabled: true }), {
    "rockdev-acquisition": job(false, true), "rockdev-detector": detectorJob(false, true),
    "rockdev-source-refresh": job(false, false),
    "rockdev-export": job(false, false), "rockdev-map-pack": job(false, false) });
  assert.equal(dgtCalls, 1); assert.equal(detectorCalls, 1);
  let bypassedAcquisition = 0, bypassedDiscovery = 0;
  const readyRegistration = await pendingHeavyWork({ query: async (sql) => ({ rows: [{
    pending: sql.includes("j.kind='REGISTER_SOURCE'") &&
      (!sql.includes("rockdev.discovery_manual_job(j)") || sql.includes("IS TRUE")),
  }] }) }, { ...options, dgtEnabled: true, discoveryEnabled: true,
    nationalAcquisition: { pending: async () => false },
    nationalRawAssets: { pending: async () => { bypassedAcquisition += 1; return true; } },
    discovery: { pending: async () => { bypassedDiscovery += 1; return true; } },
    dgt: { nextCredentialValidation: async () => { bypassedAcquisition += 1; return {}; },
      nextPreviewRequest: async () => null, networkWorkPending: async () => false,
      nextRetentionWork: async () => null } });
  assert.equal(readyRegistration["rockdev-acquisition"].background.queued, 0);
  assert.equal(readyRegistration["rockdev-detector"].foreground.queued, 1);
  assert.equal(readyRegistration["rockdev-detector"].background.queued, 0);
  assert.equal(bypassedAcquisition, 0);
  assert.equal(bypassedDiscovery, 0);
  const pausedMaintenance = await pendingHeavyWork({ query: async (sql) => ({ rows: [{
    pending: sql.includes("FROM rockdev.national_processing_control") && sql.includes("AND paused"),
  }] }) }, { ...options, discoveryEnabled: true });
  assert.equal(pausedMaintenance["rockdev-detector"].background.queued, 1);
  assert.equal(pausedMaintenance["rockdev-detector"].activityKey, "discovery-maintenance");
  assert.equal(pausedMaintenance["rockdev-detector"].scanningPaused, true);
  const planPausedMaintenance = await pendingHeavyWork({ query: async (sql) => ({ rows: [{
    pending: sql.includes("FROM rockdev.scanning_control WHERE paused"),
  }] }) }, { ...options, discoveryEnabled: true });
  assert.equal(planPausedMaintenance["rockdev-detector"].activityKey, "discovery-maintenance");
  assert.equal(planPausedMaintenance["rockdev-detector"].scanningPaused, true);
  const due = await pendingHeavyWork({ query: async () => ({ rows: [{ pending: true }] }) },
    { ...options, dgtEnabled: true });
  assert.equal(due["rockdev-acquisition"].background.queued, 1);
  assert.equal(due["rockdev-source-refresh"].background.queued, 0);
  const refreshDue = await pendingHeavyWork({ query: async (sql) => ({ rows: [{
    pending: sql.includes("normalized_catalog->>'agentImageDigest'"),
  }] }) }, { ...options, dgtEnabled: true,
    dgt: { nextCredentialValidation: async () => null, nextPreviewRequest: async () => null,
      networkWorkPending: async () => false, nextRetentionWork: async () => null } });
  assert.equal(refreshDue["rockdev-acquisition"].background.queued, 0);
  assert.equal(refreshDue["rockdev-source-refresh"].background.queued, 1);
  assert.equal(due["rockdev-detector"].foreground.queued, 0);
  const scanningDue = await pendingHeavyWork({ query: async () => ({ rows: [{ pending: true }] }) },
    { ...options, discoveryEnabled: true });
  assert.equal(scanningDue["rockdev-detector"].activityKey, "terrain-analysis");
  assert.equal(scanningDue["rockdev-detector"].scanningPaused, true);
  assert.equal(due["rockdev-export"].foreground.queued, 1);
});

test("missing geological map coverage remains explicit and does not require a legacy archive", async () => {
  const manifest=await currentGeospatialFixture();const candidate=new Map(environment);
  validateReleaseEnvironment(candidate,{allowExample:true});validateGeospatialDeploymentManifest(manifest,candidate);
  const model=renderCompose(environmentPath.pathname);
  assert.equal(model.services["map-pack-worker"].environment.ROCKDEV_MAP_PACK_ARCHIVE_ROOT,"/map-data");
  assert.equal(model.services["map-pack-worker"].environment.ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE,undefined);
  candidate.set("ROCKDEV_MAP_GEOLOGY_FILE_NAME","unbound-geology.pmtiles");
  assert.throws(()=>validateGeospatialDeploymentManifest(manifest,candidate),/retired_map_environment/u);
});


test("activity overlay remains opt-in, private and confined to its owning service", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rockdev-activity-policy-"));
  const file = join(directory, "release.env");
  try {
    await writeFile(file, (await readFile(environmentPath,"utf8"))+"\nTOPOMARE_ACTIVITY_PROVIDER_DIRECTORY=/run/activity-test\nTOPOMARE_ACTIVITY_NETWORK=activity-test-network\n");
    const settings = parseEnvironment(await readFile(file,"utf8"));
    const model = renderCompose(file);
    validateRenderedCompose(model,settings,{allowExample:true});
    const exposed = structuredClone(model);
    exposed.services.api.ports ??= [];
    exposed.services.api.ports.push({target:4115,published:"4115",host_ip:"127.0.0.1"});
    assert.throws(()=>validateRenderedCompose(exposed,settings,{allowExample:true}),/activity_public_port_forbidden/u);
    const writable = structuredClone(model);
    writable.services.api.volumes.find(v=>v.target==='/run/topomare-activity').read_only=false;
    assert.throws(()=>validateRenderedCompose(writable,settings,{allowExample:true}),/activity_provider_boundary_invalid/u);
    assert.throws(()=>validateRenderedCompose(model,environment,{allowExample:true}),/activity_network_invalid/u);
  } finally { await rm(directory,{recursive:true,force:true}); }
});


test("shared navigation keeps its old private image dormant for explicit rollback", async()=>{
  const directory=await mkdtemp(join(tmpdir(),"rockdev-navigation-compose-"));
  try{
    const file=join(directory,"release.env"), image="ghcr.io/batestinha/rockdev-navigation@sha256:"+"a".repeat(64);
    await writeFile(file,(await readFile(environmentPath,"utf8"))+"\nROCKDEV_NAVIGATION_IMAGE="+image+"\n");
    const env=parseEnvironment(await readFile(file,"utf8")),model=renderCompose(file);
    assert.doesNotThrow(()=>validateRenderedCompose(model,env,{allowExample:true}));
    assert.equal(model.services.navigation,undefined);assert.equal(model.services.api.depends_on?.navigation,undefined);
    for(const mutate of [m=>m.services.navigation={image},m=>m.services.api.depends_on.navigation={condition:'service_healthy'},m=>m.services.api.environment.ROCKDEV_NAVIGATION_ORIGIN='http://navigation:8002']){
      const changed=structuredClone(model);mutate(changed);assert.throws(()=>validateNavigationBoundary(changed,env),/navigation_boundary_invalid/);
    }
    const legacy=new Map(env);legacy.delete('ROCKEXPLORER_PROVIDER_ORIGIN');assert.throws(()=>validateNavigationBoundary(model,legacy),/navigation_service_flag_mismatch/);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('geography profile binds only the configured file read-only without creating missing paths',()=>{
  const model=renderCompose(environmentPath.pathname);
  const mount=model.services.api.volumes.find(m=>m.target==='/run/geography/profile.json');
  assert.equal(model.services.api.environment.ROCKDEV_GEOGRAPHY_PROFILE_FILE,mount.target);
  assert.equal(mount.source,environment.get('ROCKDEV_GEOGRAPHY_PROFILE_FILE'));
  for(const change of [{read_only:false},{source:'/etc/passwd'},{bind:{create_host_path:true}}]){
    const altered=structuredClone(model);Object.assign(altered.services.api.volumes.find(m=>m.target===mount.target),change);
    assert.throws(()=>validateRenderedCompose(altered,environment,{allowExample:true}),/compose_source_bind:api/u);
  }
});

test('climbing owner transport is required and uses distinct editor and replica credentials',()=>{
  const model=renderCompose(environmentPath.pathname);
  validateRenderedCompose(model,environment,{allowExample:true});
  for(const key of ['ROCKEXPLORER_CLIMBING_ORIGIN','ROCKEXPLORER_CLIMBING_TOKEN_FILE','ROCKEXPLORER_CLIMBING_CACHE_TOKEN_FILE']){
    const broken=structuredClone(model);delete broken.services.api.environment[key];
    assert.throws(()=>validateRenderedCompose(broken,environment,{allowExample:true}),/shared_climbing_boundary_invalid/);
  }
});

test('rollback-compatible old reader explicitly admits only its retained 420 and exact additive 421 target',()=>{
  for (const target of ['420_discovery_import_evidence_object_index.sql','421_source_topo_import_photo_index.sql']){
    const candidate=new Map(environment);candidate.set('ROCKDEV_MIGRATION_TARGET',target);
    candidate.set('ROCKDEV_OFFLINE_SYNC_V9_ENABLED','true');
    assert.doesNotThrow(()=>validateReleaseEnvironment(candidate,{allowExample:true}));
  }
  const bad=new Map(environment);bad.set('ROCKDEV_MIGRATION_TARGET','422_unknown.sql');
  assert.throws(()=>validateReleaseEnvironment(bad,{allowExample:true}),/migration_target_invalid/u);
});
