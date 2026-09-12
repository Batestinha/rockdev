import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { z } from "zod";
import { pendingHeavyWork } from "./pending-heavy-work.mjs";
import {
  parseEnvironment,
  protectedFileMaximumBytes,
  renderCompose,
  validateImageReference,
  validateGeospatialDeploymentManifest,
  validateReleaseEnvironment,
  validateRenderedCompose,
  validateMerginCommandWorkers,
  validateDetectorTuning,
  validateTuningSecret,
} from "./validate-deployment.mjs";

const environmentPath = new URL("./release.env.example", import.meta.url);
const systemdUnitPath = new URL("./systemd/topomare-rockdev.service", import.meta.url);
const environment = parseEnvironment(await readFile(environmentPath, "utf8"));

test("tuning release keeps its image, flags, sources and credential isolated", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.equal(environment.get("ROCKDEV_DETECTOR_TUNING_ENABLED"), "false");
  validateRenderedCompose(model, environment, { allowExample: true });
  for (const mutate of [
    m => { m.services["detector-tuning-worker"].image = "worker:latest"; },
    m => { m.services["detector-tuning-worker"].user = "0:0"; },
    m => { m.services["detector-tuning-worker"].volumes[0].read_only = false; },
    m => { delete m.services["detector-tuning-worker"].volumes[0].volume.subpath; },
    m => { m.services["detector-tuning-worker"].volumes.push({ type: "bind", source: "/code", target: "/app" }); },
    m => { m.services["detector-tuning-worker"].environment.PGDATABASE = "rockdev"; },
    m => { m.services["detector-tuning-worker"].secrets.push({ source: "api_database_url", target: "database-url" }); },
    m => { m.services["detector-tuning-worker"].networks.egress = {}; },
    m => { m.services["detector-tuning-worker"].tmpfs = ["/tmp:rw,size=8g"]; },
    m => { m.services.api.environment.ROCKDEV_DETECTOR_TUNING_ENABLED = "true"; },
    m => { m.services.api.environment.ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST = `sha256:${"f".repeat(64)}`; },
    m => { m.services["terrain-detector-worker"].secrets.push({ source: "detector_tuning_token", target: "stolen" }); },
  ]) {
    const changed = structuredClone(model); mutate(changed);
    assert.throws(() => validateDetectorTuning(changed, environment, { allowExample: true }));
  }
  const enabled = new Map(environment);
  enabled.set("ROCKDEV_DETECTOR_TUNING_ENABLED", "true");
  assert.throws(() => validateReleaseEnvironment(enabled, { allowExample: true }), /tuning_prerequisites_invalid/u);
  enabled.set("ROCKDEV_MIGRATION_TARGET", "054_current_mergin_attachments.sql");
  enabled.set("ROCKDEV_SPATIAL_EPOCH_ENABLED", "true");
  enabled.set("ROCKDEV_DETECTOR_GENERATION_ENABLED", "true");
  validateReleaseEnvironment(enabled, { allowExample: true });
  enabled.set("ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST", `sha256:${"f".repeat(64)}`);
  assert.throws(() => validateReleaseEnvironment(enabled, { allowExample: true }), /tuning_image_digest_mismatch/u);
});

test("tuning token rejects missing, malformed and shared authority including newline differences", () => {
  const token = Buffer.from("t".repeat(48)), files = new Map([["detector_tuning_token", token]]);
  validateTuningSecret(files);
  assert.throws(() => validateTuningSecret(new Map()), /tuning_token_invalid/u);
  assert.throws(() => validateTuningSecret(new Map([["detector_tuning_token", Buffer.from("short")]])), /tuning_token_invalid/u);
  for (const name of ["detector_import_token", "rockdb_evidence_token", "rockdb_source_token", "media_service_token", "recording_provider_token"]) {
    assert.throws(() => validateTuningSecret(new Map([...files, [name, Buffer.from(`${token}\n`)]])), /tuning_token_reused/u);
  }
});

test("tuning entrypoint keeps liveness through work, sanitizes failures and removes readiness at shutdown", async () => {
  const source = stripTypeScriptTypes(await readFile(new URL("../../services/detector-tuning-worker/src/main.ts", import.meta.url), "utf8"), { mode: "strip" })
    .replace(/^import [^\n]+;\r?$/gmu, "");
  const execute = new (Object.getPrototypeOf(async function () {}).constructor)(
    "writeFile", "unlink", "loadTuningConfig", "DetectorTuningWorker", "process", "setInterval", "clearInterval", "setTimeout", "clearTimeout", source);
  const signals = new Map(), events = [], logs = []; let calls = 0, heartbeat;
  class Worker {
    async runOnce() {
      if (++calls === 1) throw new Error("private detail must not reach service logs");
      heartbeat(); await Promise.resolve(); signals.get("SIGTERM")(); return true;
    }
    stop() { events.push("stop"); }
  }
  await execute(async (path, bytes, options) => {
    assert.equal(path, "/tmp/rockdev-detector-tuning/ready"); assert.equal(bytes, "ready\n"); assert.equal(options.mode, 0o600);
    events.push("ready");
  }, async () => { events.push("removed"); }, async () => ({ temporaryRoot: "/tmp/rockdev-detector-tuning", pollMilliseconds: 60000 }), Worker,
  { env: {}, once: (signal, callback) => signals.set(signal, callback), stderr: { write: text => logs.push(JSON.parse(text)) } },
  callback => { heartbeat = callback; return 1; }, () => { events.push("timer-cleared"); },
  callback => { queueMicrotask(callback); return 2; }, () => {});
  assert.deepEqual(events, ["ready", "ready", "stop", "timer-cleared", "removed"]);
  assert.deepEqual(logs, [{ event: "detector_tuning_failed", code: "tuning_worker_failure" }]);
});

test("command workers require separate stage identities, secrets and matching enablement",()=>{
  const model={services:{api:{environment:{ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED:environment.get("ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED")}}}};
  for(const [name,id,secret] of [["mergin-intake-worker","topomare-rockdev-command-intake","mergin_command_intake_client_secret"],
    ["mergin-offline-publisher","topomare-rockdev-command-publisher","mergin_command_publisher_client_secret"]]) {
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
  enabled.set("ROCKDEV_MIGRATION_TARGET","048_current_place_workflows.sql");
  assert.throws(()=>validateReleaseEnvironment(enabled,{allowExample:true}),/migration_target_command_flag_mismatch/u);
  enabled.set("ROCKDEV_SPATIAL_EPOCH_ENABLED","true");
  assert.doesNotThrow(()=>validateReleaseEnvironment(enabled,{allowExample:true}));
  enabled.set("ROCKDEV_MIGRATION_TARGET","049_active_client_retirement.sql");
  enabled.set("ROCKDEV_LNEG_EXPERIMENT_ENABLED","true");
  assert.doesNotThrow(()=>validateReleaseEnvironment(enabled,{allowExample:true}));
  enabled.set("ROCKDEV_MIGRATION_TARGET","051_current_place_media.sql");
  assert.doesNotThrow(()=>validateReleaseEnvironment(enabled,{allowExample:true}));
  enabled.set("ROCKDEV_MIGRATION_TARGET","052_place_promotion_media.sql");
  assert.doesNotThrow(()=>validateReleaseEnvironment(enabled,{allowExample:true}));
  enabled.set("ROCKDEV_MIGRATION_TARGET","053_drawpile_export_claims.sql");
  assert.doesNotThrow(()=>validateReleaseEnvironment(enabled,{allowExample:true}));
  enabled.set("ROCKDEV_MIGRATION_TARGET","054_current_mergin_attachments.sql");
  assert.doesNotThrow(()=>validateReleaseEnvironment(enabled,{allowExample:true}));
});

test("active client cutoff operator defaults to inspection and requires acknowledged bounded input", async () => {
  const source=stripTypeScriptTypes(await readFile(new URL("../../scripts/retire-active-clients.ts",import.meta.url),"utf8"),{mode:"strip"})
    .replace(/^import [^\n]+;\r?$/gmu,"");
  const execute=new (Object.getPrototypeOf(async function () {}).constructor)("constants","open","isAbsolute","normalize","pg","z","process",source);
  const digest="a".repeat(64), id="09acd329-5e40-4f15-8085-3a790c10765e";
  const manifest={retirementId:id,activatedBy:"b4ca4986-6c7e-499d-8fc9-41f56fef3797",reason:"Reviewed fixture cutoff",
    evidence:{schemaVersion:1,contract:"topomare.rockdev.active-client-retirement.v1",ingressClosed:true,browserQueuesAcknowledged:true,
      backupManifestSha256:digest,drainedWorkEvidenceSha256:digest,acceptedFieldV2EvidenceSha256:digest,
      rejectedFieldV1EvidenceSha256:digest,releaseManifestSha256:digest}};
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

test("DGT bounded entrypoint reaches one queue cycle after refresh without changing stop or error boundaries", async (t) => {
  // Execute the actual entrypoint control flow, replacing only external effects.
  // Provider/download correctness is covered separately; this checks scheduling.
  const source = await readFile(new URL("../../services/dgt-acquisition-agent/src/main.ts", import.meta.url), "utf8");
  const body = stripTypeScriptTypes(source, { mode: "strip" })
    .replace(/^import [^\n]+;\r?$/gmu, "");
  assert.doesNotMatch(body, /^import /mu);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction("loadConfig", "DgtAcquisitionAgent", "sanitizedFailureCode", "writeFile", "process", "console", "setTimeout", body);

  async function scenario({ enabled = true, runOnce = "true", failAt, signalDuring } = {}) {
    const events = [];
    const listeners = new Map();
    const config = { enabled };
    const failure = new Error("bounded fixture failure");
    let fresh = false;
    let ticks = 0;
    class Agent {
      constructor(actual) { assert.equal(actual, config); }
      async initialize() { events.push("initialize"); }
      async refreshCatalog() {
        events.push("refresh");
        if (failAt === "refresh") throw failure;
        fresh = true;
        if (signalDuring === "refresh") listeners.get("SIGTERM")();
      }
      async tick() {
        assert.ok(++ticks <= 2, "entrypoint must not drain the queue");
        if (!enabled) { events.push("disabled"); return false; }
        // Match the preserved agent's initial catalog branch before its queue.
        if (!fresh) { await this.refreshCatalog(); return true; }
        events.push("claim-one");
        if (failAt === "claim") throw failure;
        return true;
      }
    }
    const processFixture = {
      env: { ROCKDEV_HEAVY_RUN_ONCE: runOnce },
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
        assert.ok(events.length < 12, "entrypoint must exit within its single cycle");
      }, processFixture, { error(value) {
        assert.deepEqual(JSON.parse(value), { event: "dgt_agent_tick_failed", code: "fixture_failure" });
        events.push("sanitized-error");
      } }, () => {
        throw new Error("one-shot or stopped entrypoint must not sleep");
      });
    } catch (error) { rejection = error; }
    return { events, rejection, failure };
  }

  await t.test("enabled one-shot refreshes then claims exactly once", async () => {
    const result = await scenario();
    assert.equal(result.rejection, undefined);
    assert.deepEqual(result.events, ["initialize", "ready", "refresh", "claim-one", "ready"]);
  });
  await t.test("disabled one-shot makes no provider or queue call", async () => {
    const result = await scenario({ enabled: false });
    assert.equal(result.rejection, undefined);
    assert.deepEqual(result.events, ["initialize", "ready", "disabled", "ready"]);
  });
  for (const failAt of ["refresh", "claim"]) {
    await t.test(`${failAt} failure remains terminal and sanitized`, async () => {
      const result = await scenario({ failAt });
      assert.equal(result.rejection, result.failure);
      assert.equal(result.events.at(-1), "sanitized-error");
      assert.equal(result.events.filter((event) => event === "claim-one").length, failAt === "claim" ? 1 : 0);
    });
  }
  await t.test("stop during refresh does not start a queued item", async () => {
    const result = await scenario({ signalDuring: "refresh" });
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

function geospatialDeploymentManifest() {
  const archiveSources = [
    ["portugal-vector", "VECTOR_PMTILES"],
    ["arrabida-lidar-dem", "RASTER_DEM_PMTILES"],
    ["arrabida-lidar-slope", "RASTER_PMTILES"],
    ["arrabida-lidar-contours", "VECTOR_PMTILES"],
  ].map(([sourceId, kind], index) => ({
    sourceId,
    kind,
    archiveUrl: `https://rockdev.topomare.de/maps/${sourceId}.pmtiles`,
    archiveSha256: `${index + 1}`.repeat(64),
    archiveByteSize: index + 1,
  }));
  return {
    schemaVersion: 1,
    contract: "topomare.rockdev.geospatial-deployment.v1",
    publicMapOrigin: "https://rockdev.topomare.de",
    catalog: {
      contract: "topomare.rockdev.map-catalog.v1",
      sources: [
        archiveSources[0],
        { sourceId: "dgt-ortosat2023-rgb", kind: "WMS_RASTER" },
        ...archiveSources.slice(1),
      ],
    },
    artifacts: archiveSources.map((source) => ({
      sourceId: source.sourceId,
      acquisitionUrl: `https://rockdev.topomare.de/acquisition/${source.sourceId}.pmtiles`,
      fileName: `${source.sourceId}.pmtiles`,
      sha256: source.archiveSha256,
      byteSize: source.archiveByteSize,
    })),
  };
}

function upgradeFixtureToV3(manifest) {
  const upgraded = structuredClone(manifest);
  const digest = (character) => character.repeat(64);
  upgraded.schemaVersion = 3;
  upgraded.contract = "topomare.rockdev.geospatial-deployment.v3";
  upgraded.deploymentId = "00000000-0000-4000-8000-000000000003";
  upgraded.environment = "PRODUCTION";
  upgraded.usageClass = "NON_COMMERCIAL";
  upgraded.previousCatalogVersion = upgraded.catalog.catalogVersion;
  upgraded.catalog.schemaVersion = 3;
  upgraded.catalog.contract = "topomare.rockdev.map-catalog.v3";
  upgraded.catalog.catalogVersion = `${upgraded.catalog.catalogVersion}-spatial-v3`;
  for (const source of upgraded.catalog.sources) {
    source.rights = { ...source.rights, useRestrictions: [] };
    if (source.sourceId === "arrabida-base-dem") {
      source.terrainPurpose = "BOTH";
      source.displayExaggeration = 1;
    } else if (source.sourceId === "arrabida-lidar-dem") {
      source.terrainPurpose = "ANALYSIS";
    }
  }
  const common = {
    regionId: "arrabida",
    coverage: upgraded.catalog.areas.land,
    minimumZoom: 14,
    maximumZoom: 17,
    defaultPriority: 60,
    attribution: { text: "Reviewed source", url: "https://example.test/review" },
  };
  const geology = {
    ...common,
    sourceId: "arrabida-lneg-cgp50k-38b",
    sourceVersion: "lneg-cgp50k-38b-v1",
    title: "Geology · LNEG 38-B",
    kind: "GEOLOGY_RASTER_PMTILES",
    role: "GEOLOGY_OVERLAY",
    rights: {
      viewAllowed: true, offlineAllowed: true, analysisAllowed: false,
      redistributionAllowed: true, licenseUrl: "https://example.test/lneg",
      reviewedAt: "2026-09-03T00:00:00.000Z", basisSha256: digest("a"),
      useRestrictions: ["NON_COMMERCIAL"],
    },
    archiveUrl: "https://rockdev.topomare.de/maps/arrabida-lneg-cgp50k-38b-v1.pmtiles",
    archiveSha256: digest("b"), archiveByteSize: 101,
    tileSize: 256, format: "PNG", initialOpacity: 0.55, initiallyVisible: false,
    lneg: {
      sheet: "38-B", scaleDenominator: 50_000, publicationYear: 1994,
      sourceCrs: "EPSG:3763",
      georeference: { method: "JGW_AFFINE", imageSha256: digest("c"),
        worldFileSha256: digest("d"), clippedCoverageSha256: digest("e") },
      officialMetadataUrl: "https://example.test/lneg",
    },
  };
  const detail = upgraded.catalog.sources.find((source) =>
    source.sourceId === "arrabida-lidar-dem");
  const terrainRender = {
    ...common,
    coverage: upgraded.catalog.areas.terrainSupport,
    minimumZoom: 15,
    maximumZoom: 16,
    sourceId: "arrabida-terrain-render",
    sourceVersion: "dgt-lidar-render-2m-gaussian4m-v1",
    title: "Visualization terrain",
    kind: "RASTER_DEM_PMTILES",
    role: "LIDAR_DEM",
    rights: { ...detail.rights },
    archiveUrl: "https://rockdev.topomare.de/maps/arrabida-terrain-render-v1.pmtiles",
    archiveSha256: digest("f"), archiveByteSize: 102,
    encoding: "terrarium", tileSize: 256, verticalDatum: "CASCAIS_HEIGHT",
    resolutionClass: "RENDER", nativeResolutionMetres: 2,
    terrainPurpose: "VISUALIZATION", displayExaggeration: 0.75,
    derivation: { algorithm: "GAUSSIAN_SIGMA2_RADIUS6_TERRARIUM_V1",
      sourceReleaseId: "source-release", sourceSha256: digest("1"), receiptSha256: digest("2") },
  };
  upgraded.catalog.sources.splice(2, 0, geology);
  upgraded.catalog.sources.splice(6, 0, terrainRender);
  upgraded.artifacts = upgraded.artifacts.map((artifact) => ({
    artifactId: artifact.sourceId,
    ...artifact,
  }));
  upgraded.artifacts.splice(2, 0, {
    artifactId: geology.sourceId, sourceId: geology.sourceId,
    acquisitionUrl: "https://rockdev.topomare.de/acquisition/arrabida-lneg-cgp50k-38b-v1.pmtiles",
    fileName: "arrabida-lneg-cgp50k-38b-v1.pmtiles",
    sha256: geology.archiveSha256, byteSize: geology.archiveByteSize,
  });
  upgraded.artifacts.splice(7, 0, {
    artifactId: terrainRender.sourceId, sourceId: terrainRender.sourceId,
    acquisitionUrl: "https://rockdev.topomare.de/acquisition/arrabida-terrain-render-v1.pmtiles",
    fileName: "arrabida-terrain-render-v1.pmtiles",
    sha256: terrainRender.archiveSha256, byteSize: terrainRender.archiveByteSize,
  });
  const targets = [
    ["IMAGERY_OVERVIEW", "arrabida-ortofotos-2025", "3"],
    ["GEOLOGY_RASTER", geology.sourceId, "4"],
    ["TERRAIN_RENDER", terrainRender.sourceId, "5"],
  ];
  upgraded.derivationReceipts = targets.map(([kind, artifactId, character], index) => ({
    receiptId: `00000000-0000-4000-8000-00000000000${index + 4}`,
    kind,
    toolImageDigest: `sha256:${digest(character)}`,
    inputs: [{ artifactId: `protected:${artifactId}`, sha256: digest("6") }],
    outputs: [{ artifactId, sha256: upgraded.artifacts.find((artifact) =>
      artifact.artifactId === artifactId).sha256 }],
    parametersSha256: digest("7"), receiptSha256: digest("8"),
  }));
  upgraded.changedCatalogIds = [
    "arrabida-ortofotos-2025", geology.sourceId, terrainRender.sourceId,
  ];
  upgraded.changedArtifactIds = [...upgraded.changedCatalogIds];
  delete upgraded.changedSourceIds;
  delete upgraded.imageryDerivationReceipt;
  return upgraded;
}

test("online-only satellite sources do not require a fictitious PMTiles artifact", () => {
  const manifest = geospatialDeploymentManifest();
  assert.doesNotThrow(() => validateGeospatialDeploymentManifest(manifest));

  const missingArchive = structuredClone(manifest);
  missingArchive.artifacts.pop();
  assert.throws(() => validateGeospatialDeploymentManifest(missingArchive),
    /geospatial_deployment_manifest_invalid/u);

  const fictitiousWmsArchive = structuredClone(manifest);
  fictitiousWmsArchive.artifacts.push({
    sourceId: "dgt-ortosat2023-rgb",
    acquisitionUrl: "https://artifacts.example.test/dgt-ortosat2023-rgb.pmtiles",
    fileName: "dgt-ortosat2023-rgb.pmtiles",
    sha256: "f".repeat(64),
    byteSize: 1,
  });
  assert.throws(() => validateGeospatialDeploymentManifest(fictitiousWmsArchive),
    /geospatial_deployment_manifest_invalid/u);

  const selfReferentialAcquisition = structuredClone(manifest);
  selfReferentialAcquisition.artifacts[0].acquisitionUrl =
    selfReferentialAcquisition.catalog.sources[0].archiveUrl;
  assert.throws(() => validateGeospatialDeploymentManifest(selfReferentialAcquisition),
    /geospatial_deployment_manifest_invalid/u);
});

test("catalog v2 binds imagery, trails, routing, and dual terrain to eight artifacts", async () => {
  const manifest = JSON.parse(await readFile(new URL(
    "../geospatial/deployment-manifest.arrabida-v2.example.json",
    import.meta.url,
  ), "utf8"));
  assert.doesNotThrow(() => validateGeospatialDeploymentManifest(manifest));
  manifest.catalog.trailRoutingGraph.archiveSha256 = "f".repeat(64);
  assert.throws(() => validateGeospatialDeploymentManifest(manifest),
    /geospatial_deployment_manifest_invalid/u);
});

test("deployment v2 binds the z8 imagery transition and complete recovery inventory", async () => {
  const manifest = JSON.parse(await readFile(new URL(
    "../geospatial/deployment-manifest.arrabida-v3.example.json",
    import.meta.url,
  ), "utf8"));
  const v2Environment = new Map(environment);
  v2Environment.delete("ROCKDEV_MAP_GEOLOGY_FILE_NAME");
  v2Environment.delete("ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME");
  v2Environment.delete("ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE");
  assert.doesNotThrow(() => validateGeospatialDeploymentManifest(manifest, v2Environment));

  const wrongParent = structuredClone(manifest);
  wrongParent.imageryDerivationReceipt.receipt.parent.catalogVersion = "unrelated-catalog";
  assert.throws(() => validateGeospatialDeploymentManifest(wrongParent, v2Environment),
    /geospatial_deployment_manifest_invalid/u);

  const incompleteInventory = structuredClone(manifest);
  incompleteInventory.imageryDerivationReceipt.receipt.zoomInventory.pop();
  assert.throws(() => validateGeospatialDeploymentManifest(incompleteInventory, v2Environment),
    /geospatial_deployment_manifest_invalid/u);

  const wrongProvenance = structuredClone(manifest);
  wrongProvenance.catalog.sources.find((source) =>
    source.sourceId === "arrabida-ortofotos-2025").online.layers = "unreviewed";
  assert.throws(() => validateGeospatialDeploymentManifest(wrongProvenance, v2Environment),
    /geospatial_deployment_manifest_invalid/u);

  const wrongRuntime = new Map(v2Environment);
  wrongRuntime.set("ROCKDEV_MAP_IMAGERY_FILE_NAME", "arrabida-ortofotos-2025-v1.pmtiles");
  wrongRuntime.set("ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION",
    "dgt-ortofotos-2025-webp95-v1");
  wrongRuntime.set("ROCKDEV_MAP_PACK_MINIMUM_ZOOM", "14");
  assert.throws(() => validateGeospatialDeploymentManifest(manifest, wrongRuntime),
    /geospatial_deployment_manifest_invalid/u);

  const receiptless = structuredClone(manifest);
  receiptless.schemaVersion = 1;
  receiptless.contract = "topomare.rockdev.geospatial-deployment.v1";
  delete receiptless.previousCatalogVersion;
  delete receiptless.changedSourceIds;
  delete receiptless.imageryDerivationReceipt;
  assert.throws(() => validateGeospatialDeploymentManifest(receiptless),
    /geospatial_deployment_manifest_invalid/u);
});

test("deployment v3 binds the exact ten-artifact non-commercial spatial epoch", async () => {
  const parent = JSON.parse(await readFile(new URL(
    "../geospatial/deployment-manifest.arrabida-v3.example.json",
    import.meta.url,
  ), "utf8"));
  const manifest = upgradeFixtureToV3(parent);
  assert.doesNotThrow(() => validateGeospatialDeploymentManifest(manifest, environment));

  const commercial = structuredClone(manifest);
  commercial.usageClass = "COMMERCIAL";
  assert.throws(() => validateGeospatialDeploymentManifest(commercial, environment),
    /geospatial_deployment_manifest_invalid/u);

  const scoringLeak = structuredClone(manifest);
  scoringLeak.catalog.sources.find((source) =>
    source.sourceId === "arrabida-terrain-render").terrainPurpose = "ANALYSIS";
  assert.throws(() => validateGeospatialDeploymentManifest(scoringLeak, environment),
    /geospatial_deployment_manifest_invalid/u);

  const missingGeology = structuredClone(manifest);
  missingGeology.artifacts = missingGeology.artifacts.filter((artifact) =>
    artifact.sourceId !== "arrabida-lneg-cgp50k-38b");
  assert.throws(() => validateGeospatialDeploymentManifest(missingGeology, environment),
    /geospatial_deployment_manifest_invalid/u);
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

test("release imagery settings require current imagery and geology bindings", () => {
  assert.doesNotThrow(() => validateReleaseEnvironment(environment, { allowExample: true }));
  const missingGeology = new Map(environment);
  missingGeology.delete("ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE");
  assert.throws(() => validateReleaseEnvironment(missingGeology, { allowExample: true }), /map_v3_release_binding_invalid/u);
  const legacy = new Map(environment);
  legacy.set("ROCKDEV_MAP_IMAGERY_FILE_NAME", "arrabida-ortofotos-2025-v1.pmtiles");
  legacy.set("ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION",
    "dgt-ortofotos-2025-webp95-v1");
  legacy.set("ROCKDEV_MAP_PACK_MINIMUM_ZOOM", "14");
  assert.throws(() => validateReleaseEnvironment(legacy, { allowExample: true }), /map_imagery_release_binding_invalid/u);

  const mixed = new Map(environment);
  mixed.set("ROCKDEV_MAP_IMAGERY_FILE_NAME", "arrabida-ortofotos-2025-v1.pmtiles");
  assert.throws(() => validateReleaseEnvironment(mixed, { allowExample: true }),
    /map_imagery_release_binding_invalid/u);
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

  const mountedHostData = structuredClone(model);
  mountedHostData.services["map-acquisition"].volumes = [{
    type: "bind",
    source: "/tmp/maps",
    target: "/usr/share/nginx/html",
  }];
  assert.throws(() => validateRenderedCompose(mountedHostData, environment, { allowExample: true }),
    /compose_source_bind:map-acquisition/u);
});

test("disabled DGT acquisition omits its service and independently authenticated secrets", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.equal(model.services["dgt-acquisition-agent"], undefined);
  assert.equal(model.secrets.dgt_agent_platform_client_secret, undefined);
  assert.equal(model.secrets.dgt_agent_machine_delegation, undefined);
  assert.equal(Object.keys(model.secrets).length, 68);
  assert.doesNotThrow(() => validateRenderedCompose(model, environment, { allowExample: true }));
});

test("production migration phases are exact and propagated to both operator gates", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.equal(environment.get("ROCKDEV_MIGRATION_TARGET"), "037_dgt_acquisition.sql");
  assert.equal(
    model.services.migrate.environment.ROCKDEV_MIGRATION_TARGET,
    "037_dgt_acquisition.sql",
  );
  assert.equal(
    model.services["release-readiness"].environment.ROCKDEV_MIGRATION_TARGET,
    "037_dgt_acquisition.sql",
  );

  const unknown = new Map(environment);
  unknown.set("ROCKDEV_MIGRATION_TARGET", "043_detector_generation_profiles.sql");
  assert.throws(() => validateReleaseEnvironment(unknown, { allowExample: true }),
    /migration_target_invalid/u);

  const prematureSpatial = new Map(environment);
  prematureSpatial.set("ROCKDEV_SPATIAL_EPOCH_ENABLED", "true");
  assert.throws(() => validateReleaseEnvironment(prematureSpatial, { allowExample: true }),
    /migration_target_feature_flag_mismatch/u);

  const prematureLneg = new Map(environment);
  prematureLneg.set("ROCKDEV_MIGRATION_TARGET", "044_hierarchy_cutover.sql");
  prematureLneg.set("ROCKDEV_LNEG_EXPERIMENT_ENABLED", "true");
  assert.throws(() => validateReleaseEnvironment(prematureLneg, { allowExample: true }),
    /migration_target_feature_flag_mismatch/u);

  const legacyDetectorRetirement = new Map(environment);
  legacyDetectorRetirement.set(
    "ROCKDEV_MIGRATION_TARGET",
    "046_legacy_detector_retirement.sql",
  );
  assert.doesNotThrow(() => validateReleaseEnvironment(
    legacyDetectorRetirement,
    { allowExample: true },
  ));

  const fieldV2 = new Map(environment);
  fieldV2.set(
    "ROCKDEV_MIGRATION_TARGET",
    "047_field_v2_projection_and_offline_sync_v3.sql",
  );
  assert.doesNotThrow(() => validateReleaseEnvironment(fieldV2, { allowExample: true }));

  const fieldV2WithLneg = new Map(fieldV2);
  fieldV2WithLneg.set("ROCKDEV_LNEG_EXPERIMENT_ENABLED", "true");
  assert.doesNotThrow(() => validateReleaseEnvironment(
    fieldV2WithLneg,
    { allowExample: true },
  ));

  const drifted = structuredClone(model);
  drifted.services.migrate.environment.ROCKDEV_MIGRATION_TARGET =
    "045_lneg_detector_context.sql";
  assert.throws(() => validateRenderedCompose(drifted, environment, { allowExample: true }),
    /migration_target_configuration_invalid/u);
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
    assert.equal(agent.volumes.length, 1);
    assert.equal(agent.volumes[0].source, "dgt-acquisition-data");
    assert.equal(agent.volumes[0].read_only, undefined);
    assert.equal(initializer.network_mode, "none");
    assert.deepEqual(initializer.cap_drop, ["ALL"]);
    assert.deepEqual(initializer.cap_add, ["CHOWN", "FOWNER"]);
    assert.equal(enabledEnvironment.get("ROCKDEV_DGT_ACQUISITION_ENABLED"), "true");
    assert.equal(enabledEnvironment.get("ROCKDEV_SPATIAL_EPOCH_ENABLED"), "false");
    assert.equal(enabledEnvironment.get("ROCKDEV_DETECTOR_GENERATION_ENABLED"), "false");
    assert.equal(enabledEnvironment.get("ROCKDEV_LNEG_EXPERIMENT_ENABLED"), "false");
    assert.equal(Object.keys(model.secrets).length, 70);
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

test("Drawpile media control uses the Rockdev origin, distinct from protected reads", () => {
  const candidate = new Map(environment);
  candidate.set("ROCKDEV_DRAWPILE_MEDIA_GATEWAY_ORIGIN", "https://rockdevphotos.topomare.de");
  assert.throws(() => validateReleaseEnvironment(candidate, { allowExample: true }),
    /drawpile_media_control_origin_invalid/u);
});

test("Mergin browser session handoff stays on the bounded API-to-Mergin network", () => {
  const model = renderCompose(environmentPath.pathname);
  const disconnected = structuredClone(model);
  delete disconnected.services.api.networks["mergin-http"];
  assert.throws(() => validateRenderedCompose(disconnected, environment, { allowExample: true }),
    /mergin_browser_session_api_network_missing/u);

  const wrongProject = structuredClone(model);
  wrongProject.services.api.environment.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_PATH =
    "attacker/project";
  assert.throws(() => validateRenderedCompose(wrongProject, environment, { allowExample: true }),
    /mergin_browser_session_configuration_invalid/u);
});

test("single-host Compose uses scoped host files instead of Swarm-only external secrets", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.equal(Object.keys(model.secrets).length, 68);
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

test("media initialization is isolated and capability-bounded", () => {
  const model = renderCompose(environmentPath.pathname);
  const initializer = model.services["media-data-init"];
  assert.equal(initializer.network_mode, "none");
  assert.deepEqual(initializer.cap_add, ["CHOWN", "FOWNER"]);
  assert.deepEqual(initializer.cap_drop, ["ALL"]);
  assert.equal(initializer.user, "0:0");
});

test("terrain detector initialization can traverse its post-chown private root", () => {
  const model = renderCompose(environmentPath.pathname);
  const worker = model.services["terrain-detector-worker"];
  const initializer = model.services["detector-data-init"];
  assert.equal(worker.healthcheck.start_period, "10m0s");
  assert.equal(initializer.network_mode, "none");
  assert.deepEqual(initializer.cap_add, ["CHOWN", "FOWNER", "DAC_OVERRIDE"]);
  assert.deepEqual(initializer.cap_drop, ["ALL"]);
  assert.equal(initializer.user, "0:0");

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

test("detector source seeding is image-only and rollout declarations use read-only evidence", () => {
  const model = renderCompose(environmentPath.pathname);
  const seed = model.services["detector-source-seed"];
  assert.equal(seed.network_mode, "none");
  assert.equal(seed.user, "62004:62004");
  assert.equal(seed.volumes[0].type, "volume");
  assert.equal(seed.volumes[0].source, "detector-data");

  const readiness = model.services["detector-rollout-readiness"];
  assert.deepEqual(Object.keys(readiness.networks), ["backend"]);
  assert.equal(readiness.volumes[0].read_only, true);
  assert.equal(readiness.command.includes("SEEDED"), true);

  const writableEvidence = structuredClone(model);
  writableEvidence.services["detector-rollout-readiness"].volumes[0].read_only = false;
  assert.throws(
    () => validateRenderedCompose(writableEvidence, environment, { allowExample: true }),
    /terrain_detector_rollout_readiness_boundary_invalid/u,
  );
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
  let dgtCalls = 0, detectorCalls = 0;
  const options = {
    dgtEnabled: false, detectorEnabled: false,
    dgt: { nextCredentialValidation: async () => { dgtCalls += 1; return {}; },
      nextPreviewRequest: async () => null, nextRetentionWork: async () => null },
    generation: { nextJob: async () => { detectorCalls += 1; return {}; }, nextManualBoulderWork: async () => null },
    operational: { nextPublishedJob: async () => null },
  };
  const database = { query: async (sql) => {
    assert.match(sql, /^SELECT EXISTS /u);
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|FOR UPDATE|SKIP LOCKED)\b/u);
    assert.doesNotMatch(sql, /drawpile_export_worker_claims/u);
    if (sql.includes('drawing_export_jobs')) assert.match(sql, /PUBLICATION_RECEIPTED/u);
    return { rows: [{ pending: false }] };
  } };
  assert.deepEqual(await pendingHeavyWork(database, options), {
    "rockdev-acquisition": false, "rockdev-detector": false, "rockdev-export": false });
  assert.equal(dgtCalls + detectorCalls, 0);
  assert.deepEqual(await pendingHeavyWork(database, { ...options, dgtEnabled: true, detectorEnabled: true }), {
    "rockdev-acquisition": true, "rockdev-detector": true, "rockdev-export": false });
  assert.equal(dgtCalls, 1); assert.equal(detectorCalls, 1);
  const due = await pendingHeavyWork({ query: async () => ({ rows: [{ pending: true }] }) },
    { ...options, dgtEnabled: true });
  assert.equal(due["rockdev-acquisition"], true); assert.equal(due["rockdev-export"], true);
});
