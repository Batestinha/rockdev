import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  parseEnvironment,
  protectedFileMaximumBytes,
  renderCompose,
  validateImageReference,
  validateGeospatialDeploymentManifest,
  validateReleaseEnvironment,
  validateRenderedCompose,
} from "./validate-deployment.mjs";

const environmentPath = new URL("./release.env.example", import.meta.url);
const environment = parseEnvironment(await readFile(environmentPath, "utf8"));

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
  assert.doesNotThrow(() => validateGeospatialDeploymentManifest(manifest, environment));

  const wrongParent = structuredClone(manifest);
  wrongParent.imageryDerivationReceipt.receipt.parent.catalogVersion = "unrelated-catalog";
  assert.throws(() => validateGeospatialDeploymentManifest(wrongParent, environment),
    /geospatial_deployment_manifest_invalid/u);

  const incompleteInventory = structuredClone(manifest);
  incompleteInventory.imageryDerivationReceipt.receipt.zoomInventory.pop();
  assert.throws(() => validateGeospatialDeploymentManifest(incompleteInventory, environment),
    /geospatial_deployment_manifest_invalid/u);

  const wrongProvenance = structuredClone(manifest);
  wrongProvenance.catalog.sources.find((source) =>
    source.sourceId === "arrabida-ortofotos-2025").online.layers = "unreviewed";
  assert.throws(() => validateGeospatialDeploymentManifest(wrongProvenance, environment),
    /geospatial_deployment_manifest_invalid/u);

  const wrongRuntime = new Map(environment);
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

test("release imagery settings are manifest-derived coherent v1 or v2 bindings", () => {
  const legacy = new Map(environment);
  legacy.set("ROCKDEV_MAP_IMAGERY_FILE_NAME", "arrabida-ortofotos-2025-v1.pmtiles");
  legacy.set("ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION",
    "dgt-ortofotos-2025-webp95-v1");
  legacy.set("ROCKDEV_MAP_PACK_MINIMUM_ZOOM", "14");
  assert.doesNotThrow(() => validateReleaseEnvironment(legacy, { allowExample: true }));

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
    /drawpile_export_networks_invalid/u);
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
  assert.equal(Object.keys(model.secrets).length, 65);
  assert.equal(model.secrets.api_database_url.external, undefined);
  assert.equal(
    model.secrets.api_database_url.file,
    "/run/rockdev-production-secrets/node/rockdev-api-database-url",
  );
  assert.equal(
    model.secrets.api_database_url_operator.file,
    "/run/rockdev-production-secrets/operator/rockdev-api-database-url",
  );
  assert.equal(
    model.secrets.mergin_owner_account_credential.file,
    "/run/rockdev-production-secrets/operator/mergin-owner-account-credential",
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
  assert.equal(seed.user, "10001:10001");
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
