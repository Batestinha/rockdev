#!/usr/bin/env node
import {validateNationalGeospatialDeployment} from "./national-deployment-contract.mjs";

import { constants } from "node:fs";
import { createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import { lstat, open, realpath, readFile } from "node:fs/promises";
import { isAbsolute, join, posix, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES } from
  "../../scripts/release-build-contract.mjs";

export const schemaVersion = "topomare.deployment-validation.v1";
export function protectedFileMaximumBytes(name) {
  if (["national_bootstrap", "national_boundary"].includes(name)) return 8 * 1024 ** 2;
  return name === "geospatial_deployment_manifest"
    ? MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES
    : 64 * 1024;
}
const productionDirectory = fileURLToPath(new URL(".", import.meta.url));
const composePath = resolve(productionDirectory, "compose.yaml");
const detectorSeedComposePath = resolve(productionDirectory, "compose.detector-seed.yaml");
const heavyComposePath = resolve(productionDirectory, "compose.heavy.yaml");
const nationalComposePath = resolve(productionDirectory, "compose.national.yaml");
const steadyServices = [
  "database", "api", "web", "map-acquisition", "map-pack-worker",
  "media-gateway", "media-retention-worker", "detector-tuning-worker",
  "mergin-database", "mergin-redis", "mergin-server", "mergin-web", "mergin-celery-worker",
  "mergin-celery-beat", "mergin-intake-worker", "mergin-attachment-worker",
  "mergin-offline-publisher",
  "drawpile-web", "drawpile-server", "drawpile-command-agent", "drawpile-outbox-worker",
  "recording-provider",
];
const dgtAcquisitionService = "dgt-acquisition-agent";
const dgtAcquisitionProfile = "dgt-acquisition";
const dgtAcquisitionSecretNames = new Set([
  "dgt_agent_platform_client_secret",
  "dgt_agent_machine_delegation",
]);
const productionMigrationTargets = new Set(["081_national_field_intake_readiness.sql"]);
const operatorServices = [
  "mergin-init", "mergin-data-init", "mergin-bootstrap-operator",
  "mergin-bootstrap-audit-role", "mergin-compatibility-check", "drawpile-bootstrap",
  "media-data-init", "map-data-init", "map-pack-data-init", "detector-data-init", "drawpile-data-init",
  "dgt-acquisition-data-init",
  "bootstrap-roles", "migrate", "provision-mergin",
  "map-acquisition-bootstrap", "release-readiness",
];
const writableRootServices = new Set(["database", "mergin-database", "mergin-redis"]);
const privilegedInitializer = "mergin-data-init";
const imageKeys = [
  "ROCKDEV_POSTGRES_IMAGE", "ROCKDEV_API_IMAGE", "ROCKDEV_WEB_IMAGE",
  "ROCKDEV_MAP_ACQUISITION_IMAGE", "ROCKDEV_MAP_PACK_WORKER_IMAGE",
  "ROCKDEV_DGT_ACQUISITION_AGENT_IMAGE",
  "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE",
  "ROCKDEV_DETECTOR_TUNING_WORKER_IMAGE",
  "ROCKDEV_RECORDING_PROVIDER_IMAGE",
  "ROCKDEV_MEDIA_GATEWAY_IMAGE", "ROCKDEV_MEDIA_RETENTION_IMAGE",
  "ROCKDEV_MERGIN_SERVER_IMAGE", "ROCKDEV_MERGIN_WEB_IMAGE", "ROCKDEV_MERGIN_POSTGRES_IMAGE",
  "ROCKDEV_MERGIN_REDIS_IMAGE", "ROCKDEV_MERGIN_INTAKE_IMAGE",
  "ROCKDEV_MERGIN_ATTACHMENT_IMAGE", "ROCKDEV_MERGIN_OFFLINE_PUBLISHER_IMAGE",
  "ROCKDEV_DRAWPILE_SERVER_IMAGE",
  "ROCKDEV_DRAWPILE_WEB_IMAGE", "ROCKDEV_DRAWPILE_COMMAND_AGENT_IMAGE",
  "ROCKDEV_DRAWPILE_WORKER_IMAGE", "ROCKDEV_DRAWPILE_EXPORT_WORKER_IMAGE",
  "ROCKDEV_OPERATOR_IMAGE",
];
const secretCategories = new Map([
  ["node", { uid: 62004, gid: 62004 }],
  ["operator", { uid: 0, gid: 0 }],
  ["mergin-backend", { uid: 901, gid: 999 }],
  ["mergin-data", { uid: 999, gid: 999 }],
]);
const equalSecretGroups = [
  ["api_database_url", "api_database_url_operator"],
  ["mergin_server_database_password", "mergin_server_database_password_database",
    "mergin_server_database_password_operator"],
  ["mergin_server_redis_password", "mergin_server_redis_password_redis"],
  ["mergin_operator_credential", "mergin_operator_credential_backend"],
];
const distinctSecretGroups = [
  ["platform_client_secret", "mergin_command_intake_client_secret", "mergin_command_publisher_client_secret",
    "rockdb_evidence_token", "drawpile_export_producer_token",
    "media_service_token", "media_retention_token", "media_mergin_import_token",
    "media_mergin_promotion_token", "media_drawpile_export_token", "media_drawpile_read_token",
    "rockdb_source_token", "media_capability_hmac", "drawpile_command_token",
    "recording_provider_token", "recording_capability_hmac", "detector_import_token", "detector_tuning_token",
    "dgt_agent_platform_client_secret", "dgt_agent_machine_delegation"],
  ["api_database_password", "operator_database_password", "retention_database_password",
    "map_pack_database_password",
    "mergin_database_password", "attachment_database_password", "drawpile_database_password",
    "drawpile_export_database_password", "recording_provider_database_password",
    "mergin_server_database_password"],
  ["api_database_url", "owner_database_url", "retention_database_url",
    "map_pack_worker_database_url", "mergin_worker_database_url", "attachment_database_url",
    "drawpile_worker_database_url",
    "drawpile_export_worker_database_url", "recording_provider_database_url"],
  ["drawpile_signing_key", "drawpile_export_signing_key"],
  ["drawpile_agent_account_password", "drawpile_agent_operator_root",
    "drawpile_bootstrap_admin_password"],
  ["drawpile_agent_tls_key", "drawpile_server_tls_key", "recording_provider_tls_key"],
  ["drawpile_agent_tls_certificate", "drawpile_server_certificate",
    "recording_provider_tls_certificate"],
  ["mergin_flask_secret", "mergin_bearer_salt", "mergin_email_salt",
    "mergin_password_salt", "mergin_server_database_password", "mergin_server_redis_password"],
  ["mergin_account_credential", "mergin_owner_account_credential"],
];

function invariant(condition, code) {
  if (!condition) throw new Error(code);
}

export function parseEnvironment(text) {
  const environment = new Map();
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (line === "" || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    invariant(separator > 0, `environment_line_invalid:${index + 1}`);
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    invariant(/^[A-Z][A-Z0-9_]*$/u.test(key), `environment_key_invalid:${index + 1}`);
    invariant(!environment.has(key), `environment_key_duplicate:${key}`);
    const optionalGeology = ["ROCKDEV_MAP_GEOLOGY_FILE_NAME", "ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE"].includes(key);
    invariant((value.length > 0 || optionalGeology) && value === value.trim(), `environment_value_invalid:${key}`);
    environment.set(key, value);
  }
  return environment;
}

function requireEnvironment(environment, key) {
  const value = environment.get(key);
  invariant(value !== undefined && value.length > 0, `environment_missing:${key}`);
  return value;
}

function dgtAcquisitionEnabled(environment) {
  return requireEnvironment(environment, "ROCKDEV_DGT_ACQUISITION_ENABLED") === "true";
}

function activeSteadyServices(environment) {
  return steadyServices;
}

function detectorSourceConfigured(environment) {
  return requireEnvironment(environment, "ROCKDEV_DETECTOR_ROLLOUT_STAGE") !== "UNCONFIGURED";
}
function activeImageKeys(environment) {
  return [...imageKeys, ...(detectorSourceConfigured(environment) ? ["ROCKDEV_DETECTOR_SOURCE_SEED_IMAGE"] : []),
    ...(environment.has("ROCKDEV_NATIONAL_SEED_IMAGE") ? ["ROCKDEV_NATIONAL_SEED_IMAGE"] : [])];
}
function activeOperatorServices(environment) {
  return [...operatorServices, ...(detectorSourceConfigured(environment) ? ["detector-source-seed", "detector-rollout-readiness"] : []),
    ...(environment.has("ROCKDEV_NATIONAL_SEED_IMAGE") ? ["national-data-seed", "national-detector-bootstrap"] : [])];
}

function composeProfileArguments(dgtEnabled) {
  return [
    "--profile", "operator",
    "--profile", "heavy",
    ...(dgtEnabled ? ["--profile", dgtAcquisitionProfile] : []),
  ];
}

export function validateImageReference(value, key, allowExample = false) {
  invariant(typeof value === "string", `image_missing:${key}`);
  const match = /^([^\s@]+)@sha256:([a-f0-9]{64})$/u.exec(value);
  if (allowExample && /^([^\s@]+)@sha256:[A-Z0-9_]+$/u.test(value)) return value;
  invariant(match !== null && !match[1].includes(":"), `image_not_digest_pinned:${key}`);
  invariant(!match[1].includes(".invalid"), `image_documentation_only:${key}`);
  return value;
}

function validateHttps(value, key, issuer = false) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`origin_invalid:${key}`); }
  invariant(url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash,
    `origin_invalid:${key}`);
  if (issuer) invariant(url.pathname.endsWith("/realms/topomare"), `origin_path_invalid:${key}`);
}

export function validateReleaseEnvironment(environment, { allowExample = false } = {}) {
  invariant(environment.has("ROCKDEV_NATIONAL_SEED_IMAGE") === environment.has("ROCKDEV_NATIONAL_SEED_SHA256"), "national_seed_pair_invalid");
  if(environment.has("ROCKDEV_NATIONAL_SEED_IMAGE"))invariant(/^[a-f0-9]{64}$/.test(environment.get("ROCKDEV_NATIONAL_SEED_SHA256")), "national_seed_digest_invalid");
  for (const key of activeImageKeys(environment)) validateImageReference(requireEnvironment(environment, key), key, allowExample);
  const secretRoot = requireEnvironment(environment, "ROCKDEV_PRODUCTION_SECRET_ROOT");
  invariant(secretRoot === "/etc/topomare/rockdev/secrets", "secret_root_invalid");
  const ports = new Map([
    ["ROCKDEV_WEB_LOOPBACK_PORT", "3330"],
    ["ROCKDEV_MEDIA_LOOPBACK_PORT", "3331"],
    ["ROCKDEV_MERGIN_LOOPBACK_PORT", "3332"],
    ["ROCKDEV_DRAWPILE_WEB_LOOPBACK_PORT", "3333"],
  ]);
  for (const [key, expected] of ports) invariant(requireEnvironment(environment, key) === expected,
    `loopback_port_invalid:${key}`);
  invariant((new Set([...ports.values()])).size === ports.size, "loopback_ports_not_distinct");
  invariant(requireEnvironment(environment, "ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_ID") ===
    "topomare-rockdev-api-service", "platform_service_client_invalid");
  invariant(requireEnvironment(environment, "ROCKDEV_DRAWPILE_ORIGIN") ===
    "https://rockdevdraw.topomare.de", "drawpile_origin_invalid");
  invariant(requireEnvironment(environment, "ROCKDEV_DRAWPILE_EXTAUTH_HANDOFF_URL") ===
    "https://rockdevdraw.topomare.de/drawpile-auth/", "drawpile_handoff_invalid");
  invariant(requireEnvironment(environment, "ROCKDEV_DRAWPILE_EXTAUTH_GROUP") === "rockdev-drawers",
    "drawpile_group_invalid");
  invariant(requireEnvironment(environment, "ROCKDEV_DRAWPILE_MEDIA_GATEWAY_ORIGIN") ===
    "https://rockdev.topomare.de", "drawpile_media_control_origin_invalid");
  invariant(requireEnvironment(environment, "ROCKDEV_MERGIN_WORKSPACE_NAME") === "topomare",
    "mergin_workspace_invalid");
  const imageryFileName = requireEnvironment(environment, "ROCKDEV_MAP_IMAGERY_FILE_NAME");
  const imagerySourceVersion = requireEnvironment(
    environment,
    "ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION",
  );
  const imageryMinimumZoom = requireEnvironment(environment, "ROCKDEV_MAP_PACK_MINIMUM_ZOOM");
  const overviewImagery = imageryFileName === "arrabida-ortofotos-2025-v2.pmtiles" &&
    imagerySourceVersion === "dgt-ortofotos-2025-webp95-z8-19-v2" && imageryMinimumZoom === "8";
  invariant(overviewImagery, "map_imagery_release_binding_invalid");
  invariant(requireEnvironment(environment, "ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_ID") ===
    "arrabida-ortofotos-2025", "map_pack_source_id_invalid");
  const geologyFileName = environment.get("ROCKDEV_MAP_GEOLOGY_FILE_NAME");
  const terrainRenderFileName = environment.get("ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME");
  const mapPackGeologyArchive = environment.get("ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE");
  invariant(
    terrainRenderFileName === "arrabida-terrain-render-v1.pmtiles" &&
    ((!geologyFileName && !mapPackGeologyArchive) ||
      (geologyFileName === "arrabida-lneg-cgp50k-38b-v1.pmtiles" &&
       mapPackGeologyArchive === "/map-data/arrabida-lneg-cgp50k-38b-v1.pmtiles")), "map_v3_release_binding_invalid");
  for (const key of ["ROCKDEV_DGT_ACQUISITION_ENABLED", "ROCKDEV_SPATIAL_EPOCH_ENABLED",
    "ROCKDEV_DETECTOR_GENERATION_ENABLED", "ROCKDEV_DETECTOR_TUNING_ENABLED",
    "ROCKDEV_LNEG_EXPERIMENT_ENABLED", "ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED"]) {
    invariant(["true", "false"].includes(requireEnvironment(environment, key)),
      `feature_flag_invalid:${key}`);
  }
  const migrationTarget = requireEnvironment(environment, "ROCKDEV_MIGRATION_TARGET");
  invariant(productionMigrationTargets.has(migrationTarget), "migration_target_invalid");
  if (requireEnvironment(environment,"ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED")==="true") {
    invariant(requireEnvironment(environment,"ROCKDEV_SPATIAL_EPOCH_ENABLED")==="true","migration_target_command_flag_mismatch");
  }
  if (requireEnvironment(environment,"ROCKDEV_DETECTOR_GENERATION_ENABLED")==="true") {
    invariant(requireEnvironment(environment,"ROCKDEV_SPATIAL_EPOCH_ENABLED")==="true","migration_target_feature_flag_mismatch");
  }
  if (requireEnvironment(environment,"ROCKDEV_DETECTOR_TUNING_ENABLED")==="true") {
    invariant(requireEnvironment(environment,"ROCKDEV_SPATIAL_EPOCH_ENABLED")==="true" &&
      requireEnvironment(environment,"ROCKDEV_DETECTOR_GENERATION_ENABLED")==="true","tuning_prerequisites_invalid");
  }
  invariant(requireEnvironment(environment, "ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_ID") ===
    "topomare-rockdev-dgt-agent", "dgt_agent_platform_client_invalid");
  invariant(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
    .test(requireEnvironment(environment, "ROCKDEV_DGT_AGENT_WORKER_INSTANCE_ID")),
  "dgt_agent_worker_instance_invalid");
  const dgtAgentImageDigest = requireEnvironment(environment, "ROCKDEV_DGT_AGENT_IMAGE_DIGEST");
  invariant(dgtAgentImageDigest === requireEnvironment(
    environment,
    "ROCKDEV_DGT_ACQUISITION_AGENT_IMAGE",
  ).split("@")[1], "dgt_agent_image_digest_mismatch");
  const detectorImageDigest = requireEnvironment(
    environment,
    "ROCKDEV_TERRAIN_DETECTOR_EXTRACTOR_IMAGE_DIGEST",
  );
  invariant(detectorImageDigest === requireEnvironment(
    environment,
    "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE",
  ).split("@")[1], "terrain_detector_image_digest_mismatch");
  const tuningImageDigest = requireEnvironment(environment, "ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST");
  invariant(tuningImageDigest === requireEnvironment(environment, "ROCKDEV_DETECTOR_TUNING_WORKER_IMAGE").split("@")[1],
    "tuning_image_digest_mismatch");
  invariant(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
    .test(requireEnvironment(environment, "ROCKDEV_DETECTOR_SUBJECT_UUID")),
  "detector_subject_invalid");
  invariant(requireEnvironment(environment, "ROCKDEV_DRAWPILE_SIGNING_KEY_ID") !==
    requireEnvironment(environment, "ROCKDEV_DRAWPILE_EXPORT_SIGNING_KEY_ID"),
  "drawpile_signing_key_ids_not_distinct");
  invariant(["UNCONFIGURED", "SEEDED", "FIELD_REVIEW", "ACTIVE"].includes(
    requireEnvironment(environment, "ROCKDEV_DETECTOR_ROLLOUT_STAGE")),
  "detector_rollout_stage_invalid");
  if (detectorSourceConfigured(environment)) {
    invariant(/^registration-[a-f0-9]{64}\.json$/u.test(requireEnvironment(environment,"ROCKDEV_DETECTOR_SOURCE_REGISTRATION")),
      "detector_source_registration_invalid");
  } else {
    invariant(!environment.get("ROCKDEV_DETECTOR_SOURCE_SEED_IMAGE") && !environment.get("ROCKDEV_DETECTOR_SOURCE_REGISTRATION"),
      "unconfigured_detector_source_binding_present");
  }
  for (const key of ["ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN", "ROCKDEV_ROCKDB_ORIGIN",
    "ROCKDEV_DRAWPILE_ORIGIN", "ROCKDEV_DRAWPILE_COMMAND_AGENT_ORIGIN",
    "ROCKDEV_DRAWPILE_MEDIA_GATEWAY_ORIGIN"]) validateHttps(requireEnvironment(environment, key), key);
  validateHttps(requireEnvironment(environment, "ROCKDEV_PLATFORM_OIDC_ISSUER"),
    "ROCKDEV_PLATFORM_OIDC_ISSUER", true);
  for (const key of ["ROCKDEV_PIXEL_DECODER_SHA256", "ROCKDEV_DRAWPILE_EXPORT_NATIVE_SHA256",
    "ROCKDEV_DRAWPILE_EXPORT_PROTOCOL_SHA256"]) {
    invariant(allowExample || /^[a-f0-9]{64}$/u.test(requireEnvironment(environment, key)),
      `digest_invalid:${key}`);
  }
  for (const [key, value] of [
    ["ROCKDEV_DGT_AGENT_IMAGE_DIGEST", dgtAgentImageDigest],
    ["ROCKDEV_TERRAIN_DETECTOR_EXTRACTOR_IMAGE_DIGEST", detectorImageDigest],
    ["ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST", tuningImageDigest],
  ]) {
    invariant(allowExample || /^sha256:[a-f0-9]{64}$/u.test(value), `digest_invalid:${key}`);
  }
  for (const key of ["ROCKDEV_DRAWPILE_AGENT_MAXIMUM_CONCURRENT_COMMANDS",
    "ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_FINALIZATIONS",
    "ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS",
    "ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_READS",
    "ROCKDEV_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_WRITES"]) {
    invariant(requireEnvironment(environment, key) === "1", `worker_concurrency_invalid:${key}`);
  }
}

function serviceNetworks(service) {
  if (Array.isArray(service.networks)) return service.networks;
  return Object.keys(service.networks ?? {});
}

export function validateMerginCommandWorkers(model,environment) {
  const enabled=requireEnvironment(environment,"ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED");
  invariant(["true","false"].includes(enabled),"mergin_commands_flag_invalid");
  invariant(model.services?.api?.environment?.ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED===enabled,
    "mergin_command_authority_api_flag_mismatch");
  for(const [name,id,secret] of [
    ["mergin-intake-worker","topomare-rockdev-command-intake","mergin_command_intake_client_secret"],
    ["mergin-offline-publisher","topomare-rockdev-command-publisher","mergin_command_publisher_client_secret"],
  ]) {
    const service=model.services?.[name],config=service?.environment;
    invariant(config?.ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED===enabled&&config.ROCKDEV_MERGIN_COMMAND_PLATFORM_CLIENT_ID===id&&
      config.ROCKDEV_MERGIN_COMMAND_PLATFORM_ORIGIN===requireEnvironment(environment,"ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN")&&
      config.ROCKDEV_MERGIN_COMMAND_PLATFORM_OIDC_ISSUER===requireEnvironment(environment,"ROCKDEV_PLATFORM_OIDC_ISSUER")&&
      config.ROCKDEV_MERGIN_COMMAND_PLATFORM_CLIENT_SECRET_FILE==="/run/secrets/command-client-secret",
      `mergin_command_authority_configuration_invalid:${name}`);
    invariant(Object.hasOwn(service.networks??{},"egress"),`mergin_command_authority_network_missing:${name}`);
    const mounts=(service.secrets??[]).filter(mount=>mount.target==="command-client-secret");
    invariant(mounts.length===1&&mounts[0].source===secret,`mergin_command_authority_secret_invalid:${name}`);
    for(const [otherName,other] of Object.entries(model.services)) {
      invariant(otherName===name||!(other.secrets??[]).some(mount=>mount.source===secret),`mergin_command_authority_secret_exposed:${otherName}`);
    }
  }
}

export function validateDetectorTuning(model, environment, { allowExample = false } = {}) {
  const worker = model.services?.["detector-tuning-worker"], api = model.services?.api;
  invariant(worker && api, "tuning_service_missing");
  validateImageReference(worker.image, "detector-tuning-worker.image", allowExample);
  invariant(worker.image === requireEnvironment(environment, "ROCKDEV_DETECTOR_TUNING_WORKER_IMAGE") &&
    worker.user === "62004:62004" && worker.read_only === true && worker.privileged !== true &&
    (worker.cap_drop ?? []).includes("ALL") && (worker.cap_add ?? []).length === 0 &&
    (worker.security_opt ?? []).includes("no-new-privileges:true") && worker.build === undefined &&
    worker.command == null && worker.entrypoint == null && worker.env_file == null &&
    worker.environment?.ROCKDEV_DETECTOR_TUNING_ENABLED === requireEnvironment(environment, "ROCKDEV_DETECTOR_TUNING_ENABLED"),
    "tuning_runtime_invalid");
  const expected = {
    ROCKDEV_DETECTOR_TUNING_ENABLED: requireEnvironment(environment, "ROCKDEV_DETECTOR_TUNING_ENABLED"),
    ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST: requireEnvironment(environment, "ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST"),
    ROCKDEV_DETECTOR_TUNING_API_ORIGIN: "http://api:3300",
    ROCKDEV_DETECTOR_TUNING_SOURCE_ROOT: "/var/lib/rockdev-detector",
    ROCKDEV_DETECTOR_TUNING_TEMP_ROOT: "/tmp/rockdev-detector-tuning",
    ROCKDEV_DETECTOR_TUNING_TOKEN_FILE: "/run/secrets/detector_tuning_token",
    ROCKDEV_DETECTOR_TUNING_POLL_MS: "60000",
    ROCKDEV_DETECTOR_TUNING_NATIVE_TIMEOUT_MS: "900000",
  };
  invariant(Object.keys(worker.environment ?? {}).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, value]) => worker.environment[key] === value), "tuning_environment_invalid");
  invariant(Number(worker.mem_limit) > 0 && Number(worker.mem_limit) <= 2 * 1024 ** 3 &&
    Number(worker.cpus) > 0 && Number(worker.cpus) <= 1 && Number(worker.pids_limit) > 0 && Number(worker.pids_limit) <= 128 &&
    JSON.stringify(worker.tmpfs) === JSON.stringify(["/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777"]) &&
    worker.healthcheck?.test?.join(" ").includes("/tmp/rockdev-detector-tuning/ready"), "tuning_limits_invalid");
  const mounts = worker.volumes ?? [], secrets = worker.secrets ?? [];
  invariant(JSON.stringify(serviceNetworks(worker)) === JSON.stringify(["backend"]) && model.networks?.backend?.internal === true &&
    worker.network_mode === undefined && (worker.ports ?? []).length === 0 && (worker.devices ?? []).length === 0 &&
    (worker.configs ?? []).length === 0 && (worker.volumes_from ?? []).length === 0 && mounts.length === 1 &&
    mounts[0].type === "volume" && mounts[0].source === "detector-data" &&
    mounts[0].target === "/var/lib/rockdev-detector/inputs" && mounts[0].read_only === true &&
    mounts[0].volume?.nocopy === true && mounts[0].volume?.subpath === "inputs" &&
    secrets.length === 1 && secrets[0].source === "detector_tuning_token" && secrets[0].target === "detector_tuning_token",
    "tuning_authority_boundary_invalid");
  invariant(api.environment?.ROCKDEV_DETECTOR_TUNING_ENABLED === expected.ROCKDEV_DETECTOR_TUNING_ENABLED &&
    api.environment?.ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST === expected.ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST &&
    api.environment?.ROCKDEV_DETECTOR_TUNING_TOKEN_FILE === expected.ROCKDEV_DETECTOR_TUNING_TOKEN_FILE &&
    (api.secrets ?? []).filter(secret => secret.source === "detector_tuning_token" && secret.target === "detector_tuning_token").length === 1,
    "tuning_api_binding_invalid");
  for (const [name, service] of Object.entries(model.services)) {
    invariant(["api", "detector-tuning-worker"].includes(name) ||
      !(service.secrets ?? []).some(secret => secret.source === "detector_tuning_token"), `tuning_token_exposed:${name}`);
  }
}

export function validateTuningSecret(secretFiles) {
  const token = secretFiles.get("detector_tuning_token")?.toString("utf8").trim();
  invariant(/^[A-Za-z0-9._~-]{32,512}$/u.test(token ?? ""), "tuning_token_invalid");
  for (const name of distinctSecretGroups[0]) {
    if (name !== "detector_tuning_token" && secretFiles.has(name)) {
      invariant(token !== secretFiles.get(name).toString("utf8").trim(), `tuning_token_reused:${name}`);
    }
  }
}

export function validateRenderedCompose(
  model,
  environment,
  { allowExample = false, projectName = "rockdev" } = {},
) {
  invariant(["rockdev", "rockdev-restore-rehearsal"].includes(projectName),
    "compose_project_invalid");
  invariant(model?.name === projectName, "compose_project_invalid");
  const dgtEnabled = dgtAcquisitionEnabled(environment);
  if(environment.has("ROCKDEV_NATIONAL_SEED_IMAGE")) {
    const seed=model.services?.["national-data-seed"], bootstrap=model.services?.["national-detector-bootstrap"];
    invariant(seed?.image===environment.get("ROCKDEV_NATIONAL_SEED_IMAGE") && seed.user==="62004:62004" &&
      seed.network_mode==="none" && serviceNetworks(seed).length===0 && Number(seed.mem_limit)===192*1024**2 &&
      JSON.stringify(seed.command)===JSON.stringify(["/seed","/var/lib/rockdev-detector",environment.get("ROCKDEV_NATIONAL_SEED_SHA256")]) &&
      (seed.cap_add??[]).length===0 && (seed.secrets??[]).length===0 && seed.volumes?.length===3 &&
      [["detector-data","/var/lib/rockdev-detector",false],["map-data","/map-data",true],["dgt-acquisition-data","/var/lib/rockdev-dgt-acquisition",true]].every(([source,target,ro])=>
        seed.volumes.some(v=>v.type==="volume"&&v.source===source&&v.target===target&&(v.read_only===true)===ro)), "national_seed_boundary_invalid");
    invariant(bootstrap?.image===environment.get("ROCKDEV_OPERATOR_IMAGE") &&
      JSON.stringify(serviceNetworks(bootstrap))===JSON.stringify(["backend"]) &&
      Number(bootstrap.mem_limit)===384*1024**2 && (bootstrap.cap_add??[]).length===0 && (bootstrap.volumes??[]).length===0 &&
      JSON.stringify(bootstrap.command)===JSON.stringify(["scripts/bootstrap-national-detector.ts","--manifest","/run/secrets/provisioning-manifest",
        "--bootstrap","/run/secrets/national-bootstrap","--boundary","/run/secrets/national-boundary","--routes","/run/secrets/national-routes",
        "--agent-image-digest",environment.get("ROCKDEV_DGT_AGENT_IMAGE_DIGEST")]) &&
      hasExactValues((bootstrap.secrets??[]).map(s=>s.source),["mergin_provisioning_manifest","mergin_operator_database_credential","national_bootstrap","national_boundary","national_routes"]),
      "national_bootstrap_boundary_invalid");
  }else invariant(!model.services?.["national-data-seed"]&&!model.services?.["national-detector-bootstrap"], "national_unconfigured_service_present");
  for (const serviceName of [...activeSteadyServices(environment), ...activeOperatorServices(environment)]) {
    const service = model.services?.[serviceName];
    invariant(service !== undefined, `compose_service_missing:${serviceName}`);
    invariant(service.build === undefined, `compose_build_forbidden:${serviceName}`);
    validateImageReference(service.image, `${serviceName}.image`, allowExample);
    invariant(service.privileged !== true, `compose_privileged:${serviceName}`);
    if (!writableRootServices.has(serviceName)) {
      invariant(service.read_only === true, `compose_writable_root:${serviceName}`);
    }
    if (serviceName !== privilegedInitializer) {
      invariant((service.cap_drop ?? []).includes("ALL"), `compose_capabilities:${serviceName}`);
    }
    invariant((service.security_opt ?? []).includes("no-new-privileges:true"),
      `compose_security_option:${serviceName}`);
    for (const mount of service.volumes ?? []) {
      const source = typeof mount === "string" ? mount : String(mount.source ?? "");
      invariant(!source.includes("docker.sock"), `compose_docker_socket:${serviceName}`);
      invariant(typeof mount !== "object" || mount.type !== "bind", `compose_source_bind:${serviceName}`);
    }
  }
  const expectedPorts = new Map([
    ["web", "3330"], ["media-gateway", "3331"], ["mergin-web", "3332"],
    ["drawpile-web", "3333"], ["map-acquisition-bootstrap", "3330"],
  ]);
  for (const [serviceName, service] of Object.entries(model.services)) {
    const ports = service.ports ?? [];
    if (expectedPorts.has(serviceName)) {
      invariant(ports.length === 1 && ports[0].host_ip === "127.0.0.1" &&
        String(ports[0].published) === expectedPorts.get(serviceName),
      `published_port_invalid:${serviceName}`);
      invariant(serviceNetworks(service).some((network) => model.networks?.[network]?.internal !== true),
        `published_service_has_only_internal_networks:${serviceName}`);
    } else invariant(ports.length === 0, `private_service_published:${serviceName}`);
  }
  const drawpileExportWorker = model.services["drawpile-export-worker"];
  invariant(JSON.stringify(serviceNetworks(drawpileExportWorker).sort()) ===
    JSON.stringify(["drawpile-command-control", "drawpile-export-database",
      "drawpile-export-publication"]) &&
    JSON.stringify(drawpileExportWorker.profiles) === JSON.stringify(["heavy"]) &&
    drawpileExportWorker.restart === "no" &&
    drawpileExportWorker.environment?.ROCKDEV_HEAVY_RUN_ONCE === "true",
  "drawpile_export_boundary_invalid");
  const outboxNetworks = serviceNetworks(model.services["drawpile-outbox-worker"]);
  invariant(!outboxNetworks.includes("drawpile-browser") &&
    !outboxNetworks.includes("drawpile-native-control"), "drawpile_outbox_server_reachability");
  invariant(JSON.stringify(serviceNetworks(model.services["recording-provider"]).sort()) ===
    JSON.stringify(["drawpile-recording-control", "drawpile-recording-database"]),
  "recording_provider_networks_invalid");
  invariant(
    model.services["recording-provider"].environment?.ROCKDEV_RECORDING_PROVIDER_PUBLIC_ORIGIN ===
      "https://recording-provider:59643" &&
    model.services["drawpile-outbox-worker"].environment?.ROCKDEV_DRAWPILE_RECORDING_PROVIDER_ORIGIN ===
      "https://recording-provider:59643" &&
    model.services["drawpile-outbox-worker"].environment?.ROCKDEV_DRAWPILE_RECORDING_READ_ORIGIN ===
      "https://recording-provider:59643" &&
    model.services["drawpile-command-agent"].environment?.ROCKDEV_DRAWPILE_AGENT_RECORDING_ORIGIN ===
      "https://recording-provider:59643",
    "recording_provider_configuration_invalid",
  );
  invariant(model.services["drawpile-bootstrap"].network_mode === "none" &&
    serviceNetworks(model.services["drawpile-bootstrap"]).length === 0,
  "drawpile_bootstrap_network_invalid");
  const api = model.services.api;
  invariant(serviceNetworks(api).includes("mergin-http"),
    "mergin_browser_session_api_network_missing");
  invariant(
    api.environment?.ROCKDEV_MERGIN_BROWSER_SESSION_INTERNAL_ORIGIN ===
      "http://mergin-server:5000" &&
    api.environment?.ROCKDEV_MERGIN_BROWSER_SESSION_PUBLIC_ORIGIN ===
      "https://rockdevmap.topomare.de" &&
    api.environment?.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_ID === "rockdev-field-v3" &&
    api.environment?.ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_PATH === "topomare/rockdev-field-v3" &&
    String(api.environment?.ROCKDEV_MERGIN_BROWSER_SESSION_HANDOFF_TTL_MS) === "60000",
    "mergin_browser_session_configuration_invalid",
  );
  invariant(
    (api.secrets ?? []).some((secret) =>
      secret.source === "mergin_reader_credential" &&
      secret.target === "mergin-browser-session-credential"),
    "mergin_browser_session_credential_missing",
  );
  const offlinePublisher = model.services["mergin-offline-publisher"];
  invariant(
    JSON.stringify(serviceNetworks(offlinePublisher).sort()) ===
      JSON.stringify(["backend", "egress", "mergin-http"]),
    "mergin_offline_publisher_networks_invalid",
  );
  invariant(
    offlinePublisher.environment?.ROCKDEV_MERGIN_OFFLINE_ORIGIN ===
      "http://mergin-server:5000" &&
    offlinePublisher.environment?.ROCKDEV_MERGIN_OFFLINE_PLATFORM_ORIGIN ===
      requireEnvironment(environment, "ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN"),
    "mergin_offline_publisher_configuration_invalid",
  );
  invariant(
    ["ROCKDEV_OFFLINE_MAP_PMTILES_URL", "ROCKDEV_OFFLINE_MAP_SOURCE_VERSION", "ROCKDEV_OFFLINE_MAP_ATTRIBUTION"]
      .every((key) => api.environment?.[key] === undefined),
    "retired_offline_map_configuration",
  );
  invariant(
    api.environment?.ROCKDEV_MAP_CATALOG_FILE === "/map-data/catalog.json" &&
    api.environment?.ROCKDEV_MAP_CACHE_ROOT === "/map-cache" &&
    (api.volumes ?? []).some(mount=>mount.source === "map-data" && mount.target === "/map-cache" &&
      mount.volume?.subpath === "national-cache" && mount.read_only !== true) &&
    api.environment?.ROCKDEV_DETECTOR_IMPORT_TOKEN_FILE ===
      "/run/secrets/detector-import-token" &&
    api.environment?.ROCKDEV_DETECTOR_SUBJECT_UUID ===
      requireEnvironment(environment, "ROCKDEV_DETECTOR_SUBJECT_UUID") &&
    (api.volumes ?? []).some((mount) => mount.source === "map-data" &&
      mount.target === "/map-data" && mount.read_only === true) &&
    (api.secrets ?? []).some((secret) => secret.source === "detector_import_token" &&
      secret.target === "detector-import-token"),
    "geospatial_api_configuration_invalid",
  );
  invariant(
    api.environment?.ROCKDEV_DGT_ACQUISITION_ENABLED ===
      requireEnvironment(environment, "ROCKDEV_DGT_ACQUISITION_ENABLED") &&
    api.environment?.ROCKDEV_SPATIAL_EPOCH_ENABLED ===
      requireEnvironment(environment, "ROCKDEV_SPATIAL_EPOCH_ENABLED") &&
    api.environment?.ROCKDEV_DETECTOR_GENERATION_ENABLED ===
      requireEnvironment(environment, "ROCKDEV_DETECTOR_GENERATION_ENABLED") &&
    api.environment?.ROCKDEV_LNEG_EXPERIMENT_ENABLED ===
      requireEnvironment(environment, "ROCKDEV_LNEG_EXPERIMENT_ENABLED"),
    "rockdev_feature_flag_configuration_invalid",
  );
  const migrationTarget = requireEnvironment(environment, "ROCKDEV_MIGRATION_TARGET");
  invariant(
    model.services.migrate.environment?.ROCKDEV_MIGRATION_TARGET === migrationTarget &&
    model.services["release-readiness"].environment?.ROCKDEV_MIGRATION_TARGET === migrationTarget,
    "migration_target_configuration_invalid",
  );
  const mapInit = model.services["map-data-init"];
  invariant(
    mapInit.image === requireEnvironment(environment, "ROCKDEV_OPERATOR_IMAGE") &&
    mapInit.mem_limit === String(256 * 1024 * 1024) &&
    JSON.stringify(mapInit.cap_add) === JSON.stringify(["DAC_OVERRIDE", "CHOWN"]) &&
    JSON.stringify(serviceNetworks(mapInit)) === JSON.stringify(["egress"]) &&
    (mapInit.command ?? [])[0] === "scripts/publish-geospatial-map-data.ts" &&
    (mapInit.command ?? []).includes("/run/secrets/geospatial-deployment-manifest") &&
    (mapInit.command ?? []).includes("/maps") &&
    (mapInit.secrets ?? []).some((secret) =>
      secret.source === "geospatial_deployment_manifest" &&
      secret.target === "geospatial-deployment-manifest"),
    "offline_map_initializer_invalid",
  );
  const mapPackWorker = model.services["map-pack-worker"];
  invariant(
    mapPackWorker.image === requireEnvironment(environment, "ROCKDEV_MAP_PACK_WORKER_IMAGE") &&
    JSON.stringify(serviceNetworks(mapPackWorker)) === JSON.stringify(["backend", "egress"]) &&
    JSON.stringify(mapPackWorker.profiles) === JSON.stringify(["heavy"]) &&
    mapPackWorker.environment?.ROCKDEV_MAP_PACK_DATABASE_URL_FILE ===
      "/run/secrets/database-url" &&
    mapPackWorker.environment?.ROCKDEV_MAP_PACK_MASTER_ARCHIVE ===
      `/map-data/${requireEnvironment(environment, "ROCKDEV_MAP_IMAGERY_FILE_NAME")}` &&
    mapPackWorker.environment?.ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_ID ===
      requireEnvironment(environment, "ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_ID") &&
    mapPackWorker.environment?.ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION ===
      requireEnvironment(environment, "ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION") &&
    String(mapPackWorker.environment?.ROCKDEV_MAP_PACK_MINIMUM_ZOOM) ===
      requireEnvironment(environment, "ROCKDEV_MAP_PACK_MINIMUM_ZOOM") &&
    (mapPackWorker.environment?.ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE ?? "") ===
      (environment.get("ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE") ?? "") &&
    (mapPackWorker.volumes ?? []).some((mount) => mount.source === "map-data" &&
      mount.target === "/map-data" && mount.read_only === true) &&
    (mapPackWorker.volumes ?? []).some((mount) => mount.source === "map-pack-data" &&
      mount.target === "/var/lib/rockdev-map-packs" && mount.read_only !== true) &&
    (mapPackWorker.secrets ?? []).some((secret) =>
      secret.source === "map_pack_worker_database_url" && secret.target === "database-url"),
    "map_pack_worker_boundary_invalid",
  );
  const detectorWorker = model.services["terrain-detector-worker"];
  invariant(
    detectorWorker.image ===
      requireEnvironment(environment, "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE") &&
    JSON.stringify(serviceNetworks(detectorWorker)) === JSON.stringify(["backend"]) &&
    detectorWorker.environment?.ROCKDEV_TERRAIN_DETECTOR_API_ORIGIN === "http://api:3300" &&
    ["ROCKDEV_TERRAIN_DETECTOR_BUILD_SCRIPT", "ROCKDEV_TERRAIN_DETECTOR_TSX_EXECUTABLE",
      "ROCKDEV_TERRAIN_DETECTOR_GENERATOR_SCRIPT"].every(key => detectorWorker.environment?.[key] === undefined) &&
    detectorWorker.environment?.ROCKDEV_TERRAIN_DETECTOR_PYTHON_EXECUTABLE ===
      "/opt/geospatial/bin/python" &&
    detectorWorker.environment?.ROCKDEV_TERRAIN_DETECTOR_CLIFF_GENERATOR_SCRIPT ===
      "/workspace/scripts/generate-cliff-toe-candidates.py" &&
    detectorWorker.environment?.ROCKDEV_TERRAIN_DETECTOR_MANUAL_EXTRACTOR_SCRIPT ===
      "/workspace/scripts/extract-manual-boulder-features.py" &&
    detectorWorker.environment?.ROCKDEV_TERRAIN_DETECTOR_EXTRACTOR_IMAGE_DIGEST ===
      requireEnvironment(environment, "ROCKDEV_TERRAIN_DETECTOR_EXTRACTOR_IMAGE_DIGEST") &&
    (allowExample || /^sha256:[a-f0-9]{64}$/u.test(
      detectorWorker.environment?.ROCKDEV_TERRAIN_DETECTOR_EXTRACTOR_IMAGE_DIGEST ?? "",
    )) &&
    detectorWorker.environment?.ROCKDEV_TERRAIN_DETECTOR_IMPORT_TOKEN_FILE ===
      "/run/secrets/detector-import-token" &&
    detectorWorker.environment?.ROCKDEV_HEAVY_RUN_ONCE === "true" &&
    JSON.stringify(detectorWorker.profiles) === JSON.stringify(["heavy"]) &&
    detectorWorker.restart === "no" &&
    detectorWorker.healthcheck?.start_period === "10m0s" &&
    (detectorWorker.volumes ?? []).some((mount) => mount.source === "detector-data" &&
      mount.target === "/var/lib/rockdev-detector" && mount.read_only !== true) &&
    (detectorWorker.secrets ?? []).some((secret) =>
      secret.source === "detector_import_token" && secret.target === "detector-import-token"),
    "terrain_detector_worker_boundary_invalid",
  );
  const detectorInitializer = model.services["detector-data-init"];
  invariant(
    detectorInitializer.network_mode === "none" &&
    detectorInitializer.user === "0:0" &&
    JSON.stringify(detectorInitializer.cap_drop) === JSON.stringify(["ALL"]) &&
    JSON.stringify(detectorInitializer.cap_add) ===
      JSON.stringify(["CHOWN", "FOWNER", "DAC_OVERRIDE"]),
    "terrain_detector_initializer_boundary_invalid",
  );
  if (detectorSourceConfigured(environment)) {
    const detectorSourceSeed = model.services["detector-source-seed"];
    invariant(
      detectorSourceSeed.image ===
        requireEnvironment(environment, "ROCKDEV_DETECTOR_SOURCE_SEED_IMAGE") &&
      detectorSourceSeed.network_mode === "none" &&
      detectorSourceSeed.user === "62004:62004" &&
      detectorSourceSeed.restart === "no" &&
      (detectorSourceSeed.volumes ?? []).some((mount) =>
        mount.source === "detector-data" && mount.target === "/var/lib/rockdev-detector" &&
        mount.read_only !== true),
      "terrain_detector_source_seed_boundary_invalid",
    );
    const detectorReadiness = model.services["detector-rollout-readiness"];
    const detectorReadinessCommand = detectorReadiness.command ?? [];
    const registrationArgument = detectorReadinessCommand.indexOf("--registration");
    invariant(
      detectorReadiness.image === requireEnvironment(environment, "ROCKDEV_OPERATOR_IMAGE") &&
      detectorReadiness.user === "62004:62004" &&
      JSON.stringify(serviceNetworks(detectorReadiness)) === JSON.stringify(["backend"]) &&
      detectorReadinessCommand.includes(
        requireEnvironment(environment, "ROCKDEV_DETECTOR_ROLLOUT_STAGE")) &&
      registrationArgument >= 0 &&
      detectorReadinessCommand[registrationArgument + 1] === requireEnvironment(environment,"ROCKDEV_DETECTOR_SOURCE_REGISTRATION") &&
      !detectorReadinessCommand.includes("--detector-generation-enabled") &&
      (detectorReadiness.volumes ?? []).some((mount) =>
        mount.source === "detector-data" && mount.target === "/var/lib/rockdev-detector" &&
        mount.read_only === true) &&
      (detectorReadiness.secrets ?? []).some((secret) =>
        secret.source === "detector_import_token" && secret.target === "detector-import-token"),
      "terrain_detector_rollout_readiness_boundary_invalid",
    );
  } else {
    invariant(!model.services["detector-source-seed"] && !model.services["detector-rollout-readiness"], "unconfigured_detector_source_service_present");
  }
  const dgtAgent = model.services[dgtAcquisitionService];
  if (dgtEnabled) {
    invariant(
      dgtAgent?.image === requireEnvironment(environment, "ROCKDEV_DGT_ACQUISITION_AGENT_IMAGE") &&
      JSON.stringify(dgtAgent.profiles) === JSON.stringify([dgtAcquisitionProfile]) &&
      JSON.stringify(serviceNetworks(dgtAgent).sort()) === JSON.stringify(["backend", "egress"]) &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_ENABLED === "true" &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_API_ORIGIN === "http://api:3300" &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_PLATFORM_ORIGIN ===
        requireEnvironment(environment, "ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN") &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_PLATFORM_OIDC_ISSUER ===
        requireEnvironment(environment, "ROCKDEV_PLATFORM_OIDC_ISSUER") &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_ID ===
        requireEnvironment(environment, "ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_ID") &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_PLATFORM_CLIENT_SECRET_FILE ===
        "/run/secrets/platform-client-secret" &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_MACHINE_DELEGATION_FILE ===
        "/run/secrets/machine-delegation" &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_STORAGE_ROOT ===
        "/var/lib/rockdev-dgt-acquisition" &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_GDALINFO === "/opt/geospatial/bin/gdalinfo" &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_IMAGE_DIGEST ===
        requireEnvironment(environment, "ROCKDEV_DGT_AGENT_IMAGE_DIGEST") &&
      dgtAgent.environment?.ROCKDEV_DGT_AGENT_WORKER_INSTANCE_ID ===
        requireEnvironment(environment, "ROCKDEV_DGT_AGENT_WORKER_INSTANCE_ID") &&
      dgtAgent.environment?.ROCKDEV_HEAVY_RUN_ONCE === "true" &&
      dgtAgent.restart === "no" &&
      !Object.keys(dgtAgent.environment ?? {}).some((key) => key.includes("DATABASE")) &&
      (dgtAgent.secrets ?? []).length === 2 &&
      (dgtAgent.secrets ?? []).some((secret) =>
        secret.source === "dgt_agent_platform_client_secret" &&
        secret.target === "platform-client-secret") &&
      (dgtAgent.secrets ?? []).some((secret) =>
        secret.source === "dgt_agent_machine_delegation" &&
        secret.target === "machine-delegation") &&
      (dgtAgent.volumes ?? []).length === 3 &&
      dgtAgent.volumes.some(v=>v.source==="detector-data"&&v.target==="/var/lib/rockdev-detector"&&v.read_only===true) &&
      dgtAgent.volumes.some(v=>v.source==="map-data"&&v.target==="/map-data"&&v.read_only===true) &&
      dgtAgent.volumes[0]?.source === "dgt-acquisition-data" &&
      dgtAgent.volumes[0]?.target === "/var/lib/rockdev-dgt-acquisition" &&
      dgtAgent.volumes[0]?.read_only !== true,
      "dgt_acquisition_agent_boundary_invalid",
    );
  } else {
    invariant(dgtAgent === undefined, "dgt_acquisition_agent_disabled_profile_invalid");
  }
  const dgtInitializer = model.services["dgt-acquisition-data-init"];
  invariant(
    dgtInitializer.image === requireEnvironment(environment, "ROCKDEV_OPERATOR_IMAGE") &&
    dgtInitializer.network_mode === "none" && dgtInitializer.user === "0:0" &&
    JSON.stringify(dgtInitializer.cap_drop) === JSON.stringify(["ALL"]) &&
    JSON.stringify(dgtInitializer.cap_add) === JSON.stringify(["CHOWN", "FOWNER"]) &&
    (dgtInitializer.volumes ?? []).length === 1 &&
    dgtInitializer.volumes[0]?.source === "dgt-acquisition-data" &&
    dgtInitializer.volumes[0]?.target === "/var/lib/rockdev-dgt-acquisition" &&
    dgtInitializer.volumes[0]?.read_only !== true,
    "dgt_acquisition_initializer_boundary_invalid",
  );
  const mapAcquisition = model.services["map-acquisition"];
  const mapAcquisitionBootstrap = model.services["map-acquisition-bootstrap"];
  invariant(
    mapAcquisition.image === requireEnvironment(environment, "ROCKDEV_MAP_ACQUISITION_IMAGE") &&
    mapAcquisition.environment?.ROCKDEV_MAP_IMAGERY_FILE_NAME ===
      requireEnvironment(environment, "ROCKDEV_MAP_IMAGERY_FILE_NAME") &&
    (mapAcquisition.environment?.ROCKDEV_MAP_GEOLOGY_FILE_NAME ?? "") ===
      (environment.get("ROCKDEV_MAP_GEOLOGY_FILE_NAME") ?? "") &&
    (mapAcquisition.environment?.ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME ?? "") ===
      (environment.get("ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME") ?? "") &&
    JSON.stringify(serviceNetworks(mapAcquisition)) === JSON.stringify(["map-acquisition"]) &&
    (mapAcquisition.volumes ?? []).length === 0 &&
    model.networks?.["map-acquisition"]?.internal === true &&
    serviceNetworks(model.services.web).includes("map-acquisition") &&
    model.services.web.depends_on?.["map-acquisition"]?.condition === "service_healthy",
    "map_acquisition_service_invalid",
  );
  invariant(
    mapAcquisitionBootstrap.image ===
      requireEnvironment(environment, "ROCKDEV_MAP_ACQUISITION_IMAGE") &&
    mapAcquisitionBootstrap.environment?.ROCKDEV_MAP_IMAGERY_FILE_NAME ===
      requireEnvironment(environment, "ROCKDEV_MAP_IMAGERY_FILE_NAME") &&
    (mapAcquisitionBootstrap.environment?.ROCKDEV_MAP_GEOLOGY_FILE_NAME ?? "") ===
      (environment.get("ROCKDEV_MAP_GEOLOGY_FILE_NAME") ?? "") &&
    (mapAcquisitionBootstrap.environment?.ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME ?? "") ===
      (environment.get("ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME") ?? "") &&
    mapAcquisitionBootstrap.profiles?.includes("operator") &&
    JSON.stringify(serviceNetworks(mapAcquisitionBootstrap)) === JSON.stringify(["ingress"]) &&
    (mapAcquisitionBootstrap.volumes ?? []).length === 0 &&
    mapAcquisitionBootstrap.restart === "no",
    "map_acquisition_bootstrap_invalid",
  );
  invariant((model.services.web.volumes ?? []).some((mount) =>
    mount.source === "map-data" && mount.target === "/usr/share/nginx/html/maps" &&
    mount.read_only === true), "offline_map_web_mount_invalid");
  invariant((model.services.web.volumes ?? []).some((mount) =>
    mount.source === "map-pack-data" && mount.target === "/var/lib/rockdev-map-packs" &&
    mount.read_only === true), "portable_map_web_mount_invalid");
  invariant(model.services["mergin-web"].depends_on?.api?.condition === "service_healthy",
    "mergin_browser_session_proxy_dependency_missing");
  const drawpileCommand = model.services["drawpile-server"].command ?? [];
  invariant(drawpileCommand.includes("--ssl-cert") && drawpileCommand.includes("--ssl-key") &&
    drawpileCommand.includes("/run/secrets/server-certificate") &&
    drawpileCommand.includes("/run/secrets/server-key"), "drawpile_server_tls_missing");
  invariant(serviceNetworks(model.services["provision-mergin"]).includes("mergin-backend"),
    "mergin_provisioning_audit_network_missing");
  for (const name of ["backend", "map-acquisition", "mergin-backend", "mergin-http", "drawpile-auth",
    "drawpile-native-control", "drawpile-command-control", "drawpile-export-publication",
    "drawpile-export-database", "drawpile-recording-control",
    "drawpile-recording-database"]) invariant(model.networks?.[name]?.internal === true,
    `network_not_internal:${name}`);
  invariant(Object.keys(model.networks ?? {}).length === 14, "network_count_invalid");
  for (const volume of ["database-data", "media-data", "mergin-database-data", "mergin-redis-data",
    "mergin-projects", "drawpile-data", "drawpile-agent-data", "drawpile-export-artifacts",
    "map-data", "map-pack-data", "detector-data", "dgt-acquisition-data"]) {
    invariant(model.volumes?.[volume] !== undefined, `durable_volume_missing:${volume}`);
  }
  invariant(Object.keys(model.volumes ?? {}).length === 12, "volume_count_invalid");
  for (const [volume, expectedName] of [
    ["database-data", "topomare-rockdev-postgres-v1"],
    ["media-data", "topomare-rockdev-protected-media-v1"],
    ["map-data", "topomare-rockdev-map-data-v1"],
    ["map-pack-data", "topomare-rockdev-map-pack-data-v1"],
    ["detector-data", "topomare-rockdev-detector-data-v1"],
    ["dgt-acquisition-data", "topomare-rockdev-dgt-acquisition-data-v1"],
    ["mergin-database-data", "topomare-rockdev-mergin-postgres-v1"],
    ["mergin-redis-data", "topomare-rockdev-mergin-redis-v1"],
    ["mergin-projects", "topomare-rockdev-mergin-projects-v1"],
    ["drawpile-data", "topomare-rockdev-drawpile-v1"],
    ["drawpile-agent-data", "topomare-rockdev-drawpile-agent-v1"],
    ["drawpile-export-artifacts", "topomare-rockdev-drawpile-exports-v1"],
  ]) {
    invariant(model.volumes?.[volume]?.external === true &&
      model.volumes?.[volume]?.name === expectedName,
    `external_volume_invalid:${volume}`);
  }
  const secretNames = [];
  const secretFiles = [];
  const secretRoot = requireEnvironment(environment, "ROCKDEV_PRODUCTION_SECRET_ROOT");
  for (const [name, secret] of Object.entries(model.secrets ?? {})) {
    invariant(secret.external !== true, `secret_external_forbidden:${name}`);
    invariant(typeof secret.name === "string" && secret.name.length > 0, `secret_name_invalid:${name}`);
    invariant(typeof secret.file === "string" && posix.isAbsolute(secret.file), `secret_file_invalid:${name}`);
    const secretRelativePath = posix.relative(secretRoot, secret.file);
    const segments = secretRelativePath.split("/");
    invariant(segments.length === 2 && !secretRelativePath.startsWith("..") &&
      secretCategories.has(segments[0]), `secret_file_scope_invalid:${name}`);
    secretNames.push(secret.name);
    secretFiles.push(secret.file);
  }
  const expectedSecretCount = (dgtEnabled ? 70 : 68) + (environment.has("ROCKDEV_NATIONAL_SEED_IMAGE") ? 3 : 0);
  invariant(secretNames.length === expectedSecretCount &&
    new Set(secretNames).size === secretNames.length &&
    new Set(secretFiles).size === secretFiles.length, "secret_files_not_distinct");
  invariant(dgtEnabled === (
    model.secrets?.dgt_agent_platform_client_secret !== undefined &&
    model.secrets?.dgt_agent_machine_delegation !== undefined
  ), "dgt_acquisition_secret_profile_invalid");
  for (const [serviceName, service] of Object.entries(model.services)) {
    for (const secretMount of service.secrets ?? []) {
      const definition = model.secrets?.[secretMount.source];
      invariant(definition !== undefined, `service_secret_missing:${serviceName}`);
      const category = posix.relative(secretRoot, definition.file).split("/", 1)[0];
      const ownership = secretCategories.get(category);
      invariant(ownership !== undefined && String(secretMount.uid ?? "0") === String(ownership.uid) &&
        String(secretMount.gid ?? "0") === String(ownership.gid) &&
        String(secretMount.mode ?? "0444") === "0600", `service_secret_identity_invalid:${serviceName}`);
    }
  }
  validateMerginCommandWorkers(model,environment);
  validateDetectorTuning(model, environment, { allowExample });
  validateReleaseEnvironment(environment, { allowExample });
}

function command(commandName, arguments_, options = {}) {
  const result = spawnSync(commandName, arguments_, { encoding: "utf8", ...options });
  invariant(result.status === 0, `command_failed:${commandName}:${(result.stderr || "").trim()}`);
  return result.stdout;
}

export function renderCompose(
  environmentPath,
  projectName = "rockdev",
  { dgtEnabled = false, detectorSeedEnabled = true, nationalSeedEnabled = false } = {},
) {
  return JSON.parse(command("docker", ["compose", "--project-name", projectName,
    "--env-file", environmentPath,
    "--file", composePath, "--file", heavyComposePath,
    ...(detectorSeedEnabled ? ["--file", detectorSeedComposePath] : []),
    ...(nationalSeedEnabled ? ["--file", nationalComposePath] : []),
    ...composeProfileArguments(dgtEnabled),
    "config", "--format", "json"]));
}

function equalBytes(left, right) {
  return left.byteLength === right.byteLength && left.equals(right);
}

function parseJsonSecret(secretFiles, name) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(secretFiles.get(name)));
  } catch {
    throw new Error(`secret_json_invalid:${name}`);
  }
}

const hostedMapSourceKinds = new Set([
  "VECTOR_PMTILES",
  "VECTOR_TRAILS_PMTILES",
  "RASTER_PMTILES",
  "COMPOSITE_IMAGERY",
  "RASTER_DEM_PMTILES",
  "GEOLOGY_RASTER_PMTILES",
]);

function hasExactValues(values, expected) {
  return Array.isArray(values) && values.length === expected.length &&
    new Set(values).size === values.length && expected.every((value) => values.includes(value));
}

export function validateGeospatialDeploymentManifest(geospatial, environment) {
  if(geospatial?.schemaVersion===4)return validateNationalGeospatialDeployment(geospatial,environment);
  const sources = geospatial?.catalog?.sources;
  const artifacts = geospatial?.artifacts;
  const isV3 = geospatial?.schemaVersion === 3 &&
    geospatial.contract === "topomare.rockdev.geospatial-deployment.v3";
  const hostedSources = Array.isArray(sources)
    ? sources.filter((source) => hostedMapSourceKinds.has(source?.kind))
    : [];
  const archiveBindings = [...hostedSources];
  if (geospatial?.catalog?.contract === "topomare.rockdev.map-catalog.v3" &&
      geospatial.catalog.trailRoutingGraph) {
    archiveBindings.push({
      sourceId: "arrabida-trail-routing",
      ...geospatial.catalog.trailRoutingGraph,
    });
  }
  const artifactsBySource = Array.isArray(artifacts)
    ? new Map(artifacts.map((artifact) => [artifact?.sourceId, artifact]))
    : new Map();
  const imagery = Array.isArray(sources)
    ? sources.find((source) => source?.sourceId === "arrabida-ortofotos-2025")
    : undefined;
  const imageryArtifact = artifactsBySource.get("arrabida-ortofotos-2025");
  const overviewImagery = imagery?.sourceVersion === "dgt-ortofotos-2025-webp95-z8-19-v2" &&
    imagery?.minimumZoom === 8 && imagery?.maximumZoom === 19 &&
    imageryArtifact?.fileName === "arrabida-ortofotos-2025-v2.pmtiles";
  const hasGeology = Array.isArray(sources) && sources.some((source) =>
    source?.sourceId === "arrabida-lneg-cgp50k-38b");
  const environmentValid = !environment || (
    imageryArtifact?.fileName === requireEnvironment(environment, "ROCKDEV_MAP_IMAGERY_FILE_NAME") &&
    imagery?.sourceId === requireEnvironment(
      environment,
      "ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_ID",
    ) &&
    imagery?.sourceVersion === requireEnvironment(
      environment,
      "ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION",
    ) &&
    String(imagery?.minimumZoom) === requireEnvironment(environment, "ROCKDEV_MAP_PACK_MINIMUM_ZOOM") &&
    artifactsBySource.get("arrabida-terrain-render")?.fileName ===
      requireEnvironment(environment, "ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME") &&
    (hasGeology ? (
      artifactsBySource.get("arrabida-lneg-cgp50k-38b")?.fileName ===
        requireEnvironment(environment, "ROCKDEV_MAP_GEOLOGY_FILE_NAME") &&
      `/map-data/${artifactsBySource.get("arrabida-lneg-cgp50k-38b")?.fileName}` ===
        requireEnvironment(environment, "ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE")
    ) : !environment.get("ROCKDEV_MAP_GEOLOGY_FILE_NAME") &&
      !environment.get("ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE"))
  );
  const expectedV3Sources = [
    "portugal-vector", "arrabida-ortofotos-2025", ...(hasGeology ? ["arrabida-lneg-cgp50k-38b"] : []),
    "arrabida-trails", "arrabida-base-dem", "arrabida-lidar-dem",
    "arrabida-terrain-render", "arrabida-lidar-slope", "arrabida-lidar-contours",
  ];
  const expectedV3Files = new Map([
    ["portugal-vector", "portugal.pmtiles"],
    ["arrabida-ortofotos-2025", "arrabida-ortofotos-2025-v2.pmtiles"],
    ["arrabida-lneg-cgp50k-38b", "arrabida-lneg-cgp50k-38b-v1.pmtiles"],
    ["arrabida-trails", "arrabida-trails-v1.pmtiles"],
    ["arrabida-trail-routing", "arrabida-trail-routing-v1.pbf"],
    ["arrabida-base-dem", "arrabida-base-dem-v1.pmtiles"],
    ["arrabida-lidar-dem", "arrabida-lidar-dem-v2.pmtiles"],
    ["arrabida-terrain-render", "arrabida-terrain-render-v1.pmtiles"],
    ["arrabida-lidar-slope", "arrabida-lidar-slope-v2.pmtiles"],
    ["arrabida-lidar-contours", "arrabida-lidar-contours-v2.pmtiles"],
  ]);
  const v3SourcesById = isV3 && Array.isArray(sources)
    ? new Map(sources.map((source) => [source?.sourceId, source]))
    : new Map();
  const geology = v3SourcesById.get("arrabida-lneg-cgp50k-38b");
  const terrainRender = v3SourcesById.get("arrabida-terrain-render");
  const analysisTerrain = v3SourcesById.get("arrabida-lidar-dem");
  const baseTerrain = v3SourcesById.get("arrabida-base-dem");
  const expectedChangedV3 = [
    "arrabida-ortofotos-2025", ...(hasGeology ? ["arrabida-lneg-cgp50k-38b"] : []), "arrabida-terrain-render",
  ];
  const receipts = isV3 && Array.isArray(geospatial.derivationReceipts)
    ? geospatial.derivationReceipts : [];
  const receiptTargets = new Map([
    ["IMAGERY_OVERVIEW", "arrabida-ortofotos-2025"],
    ["GEOLOGY_RASTER", "arrabida-lneg-cgp50k-38b"],
    ["TERRAIN_RENDER", "arrabida-terrain-render"],
  ]);
  if (!hasGeology) receiptTargets.delete("GEOLOGY_RASTER");
  const v3Valid = (
    geospatial.environment === "PRODUCTION" && geospatial.usageClass === "NON_COMMERCIAL" &&
    typeof geospatial.deploymentId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
      .test(geospatial.deploymentId) &&
    typeof geospatial.previousCatalogVersion === "string" &&
    geospatial.previousCatalogVersion.length > 0 &&
    geospatial.previousCatalogVersion !== geospatial.catalog?.catalogVersion &&
    hasExactValues(geospatial.changedCatalogIds, expectedChangedV3) &&
    hasExactValues(geospatial.changedArtifactIds, expectedChangedV3) &&
    hasExactValues(sources?.map((source) => source?.sourceId), expectedV3Sources) &&
    v3SourcesById.size === expectedV3Sources.length &&
    (!hasGeology || (geology?.kind === "GEOLOGY_RASTER_PMTILES" && geology?.role === "GEOLOGY_OVERLAY" &&
    geology?.initialOpacity === 0.55 && geology?.initiallyVisible === false &&
    geology?.rights?.analysisAllowed === false &&
    hasExactValues(geology?.rights?.useRestrictions, ["NON_COMMERCIAL"]) &&
    geology?.lneg?.sheet === "38-B" && geology?.lneg?.scaleDenominator === 50_000 &&
    geology?.lneg?.sourceCrs === "EPSG:3763")) &&
    terrainRender?.kind === "RASTER_DEM_PMTILES" &&
    terrainRender?.resolutionClass === "RENDER" &&
    terrainRender?.terrainPurpose === "VISUALIZATION" &&
    terrainRender?.displayExaggeration === 0.75 &&
    terrainRender?.derivation?.algorithm === "GAUSSIAN_SIGMA2_RADIUS6_TERRARIUM_V1" &&
    analysisTerrain?.resolutionClass === "DETAIL" &&
    analysisTerrain?.terrainPurpose === "ANALYSIS" &&
    baseTerrain?.resolutionClass === "BASE" && baseTerrain?.terrainPurpose === "BOTH" &&
    receipts.length === receiptTargets.size &&
    new Set(receipts.map((receipt) => receipt?.kind)).size === receiptTargets.size &&
    receipts.every((receipt) => {
      const artifactId = receiptTargets.get(receipt?.kind);
      const artifact = artifactsBySource.get(artifactId);
      return artifactId !== undefined && artifact !== undefined &&
        /^sha256:[a-f0-9]{64}$/u.test(receipt?.toolImageDigest ?? "") &&
        /^[a-f0-9]{64}$/u.test(receipt?.parametersSha256 ?? "") &&
        /^[a-f0-9]{64}$/u.test(receipt?.receiptSha256 ?? "") &&
        Array.isArray(receipt?.inputs) && receipt.inputs.length > 0 &&
        Array.isArray(receipt?.outputs) && receipt.outputs.some((output) =>
          output?.artifactId === artifactId && output?.sha256 === artifact.sha256);
    }) &&
    Array.isArray(artifacts) && artifacts.every((artifact) =>
      artifact?.artifactId === artifact?.sourceId &&
      artifact?.fileName === expectedV3Files.get(artifact?.sourceId))
  );
  invariant(
    isV3 && overviewImagery && environmentValid && v3Valid &&
    geospatial.publicMapOrigin === "https://rockdev.topomare.de" &&
    geospatial.catalog?.schemaVersion === 3 &&
    geospatial.catalog.contract === "topomare.rockdev.map-catalog.v3" &&
    Array.isArray(sources) && sources.length === expectedV3Sources.length && hostedSources.length === expectedV3Sources.length &&
    archiveBindings.length === expectedV3Sources.length + 1 &&
    Array.isArray(artifacts) && artifacts.length === archiveBindings.length &&
    artifactsBySource.size === artifacts.length &&
    archiveBindings.every((source) => {
      const artifact = artifactsBySource.get(source.sourceId);
      return artifact !== undefined && artifact.sha256 === source.archiveSha256 &&
        artifact.byteSize === source.archiveByteSize &&
        artifact.artifactId === source.sourceId &&
        source.archiveUrl === `${geospatial.publicMapOrigin}/maps/${artifact.fileName}` &&
        artifact.acquisitionUrl ===
          `${geospatial.publicMapOrigin}/acquisition/${artifact.fileName}`;
    }),
    "geospatial_deployment_manifest_invalid",
  );
}

function validateTlsPair(secretFiles, certificateName, keyName, hostname) {
  try {
    const certificate = new X509Certificate(secretFiles.get(certificateName));
    const privateKey = createPrivateKey(secretFiles.get(keyName));
    const certificatePublicKey = certificate.publicKey.export({ type: "spki", format: "der" });
    const privatePublicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" });
    invariant(certificatePublicKey.equals(privatePublicKey), `tls_key_mismatch:${certificateName}`);
    invariant(certificate.checkHost(hostname) !== undefined, `tls_hostname_mismatch:${certificateName}`);
    const now = Date.now();
    invariant(now >= Date.parse(certificate.validFrom) && now <= Date.parse(certificate.validTo),
      `tls_certificate_time_invalid:${certificateName}`);
  } catch (error) {
    if (error instanceof Error && /^(?:tls_key_mismatch|tls_hostname_mismatch|tls_certificate_time_invalid):/u
      .test(error.message)) throw error;
    throw new Error(`tls_material_invalid:${certificateName}`);
  }
}

export function validateMerginProvisioningManifest(manifest, environment, credentialFiles) {
  const activeAccounts = Array.isArray(manifest?.accounts)
    ? manifest.accounts.filter((account) => account?.state === "active")
    : [];
  const disabledAccounts = Array.isArray(manifest?.accounts)
    ? manifest.accounts.filter((account) => account?.state === "disabled")
    : [];
  const memberships = manifest?.projects?.find(p=>p.localProjectId==="rockdev-field-v3")?.memberships;
  const activeAccount = activeAccounts[0];
  const activeMembership = Array.isArray(memberships)
    ? memberships.filter((membership) => membership?.state === "active")
    : [];
  const expectedCredentialFiles = new Set(credentialFiles);
  invariant(manifest?.schemaVersion === 1 && manifest.providerNamespace ===
    requireEnvironment(environment, "ROCKDEV_MERGIN_PROVIDER_NAMESPACE") &&
    manifest.workspaceName === requireEnvironment(environment, "ROCKDEV_MERGIN_WORKSPACE_NAME") &&
    manifest.merginOrigin === "https://rockdevmap.topomare.de" && manifest.databaseCredentialFile ===
    "/run/secrets/operator-database-credential" && manifest.ceAuditDatabaseCredentialFile ===
    "/run/secrets/ce-audit-database" && manifest.operatorCredentialFile ===
    "/run/secrets/operator-credential" && Array.isArray(manifest.accounts) &&
    manifest.accounts.length >= 1 && manifest.accounts.length <= expectedCredentialFiles.size && activeAccounts.length === 1 &&
    disabledAccounts.length === manifest.accounts.length - 1 &&
    manifest.accounts.every((account) =>
      expectedCredentialFiles.delete(account?.credentialFile) &&
      typeof account?.topomareUserId === "string" &&
      typeof account?.credentialSecretRef === "string" &&
      (account.state === "active" ? account.disableReason === null :
        typeof account.disableReason === "string" && account.disableReason.length > 0)) &&
    Array.isArray(manifest.projects) &&
    manifest.projects.length === 2 &&
    ["rockdev-field-v2","rockdev-field-v3"].every(id=>manifest.projects.filter(p=>p.localProjectId===id&&p.projectName===id&&p.fieldSchemaVersion===id).length===1) &&
    manifest.projects.every(project=>project.state==="active"&&project.disableReason===null&&Array.isArray(project.memberships)&&
      project.memberships.length===manifest.accounts.length&&new Set(project.memberships.map(m=>m.topomareUserId)).size===manifest.accounts.length&&
      project.memberships.every(m=>{const a=manifest.accounts.find(a=>a.topomareUserId===m.topomareUserId);
        return a&&m.role==="writer"&&(a.state==="active"?m.state==="active"&&m.revokeReason===null:m.state==="revoked"&&typeof m.revokeReason==="string"&&m.revokeReason.length>0);})) &&
    Array.isArray(memberships) &&
    memberships.length === manifest.accounts.length && activeMembership.length === 1 &&
    activeMembership[0]?.topomareUserId === activeAccount?.topomareUserId &&
    memberships.every((membership) => {
      const account = manifest.accounts.find(
        (candidate) => candidate.topomareUserId === membership?.topomareUserId,
      );
      return account !== undefined && membership.role === "writer" &&
        (account.state === "active"
          ? membership.state === "active" && membership.revokeReason === null
          : membership.state === "revoked" && typeof membership.revokeReason === "string" &&
            membership.revokeReason.length > 0);
    }) && manifest.operatorTopomareUserId !== activeAccount?.topomareUserId,
  "mergin_manifest_subject_reconciliation_invalid");
  return activeAccount;
}

export async function validateHostSecretFiles(model, environment) {
  const secretRoot = requireEnvironment(environment, "ROCKDEV_PRODUCTION_SECRET_ROOT");
  let rootMetadata;
  try {
    rootMetadata = await lstat(secretRoot);
    invariant(await realpath(secretRoot) === secretRoot, "secret_root_symlink_forbidden");
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("secret_root_")) throw error;
    throw new Error("secret_root_unavailable");
  }
  invariant(rootMetadata.isDirectory() && rootMetadata.uid === 0 && rootMetadata.gid === 0 &&
    (rootMetadata.mode & 0o7777) === 0o700, "secret_root_metadata_invalid");
  for (const category of secretCategories.keys()) {
    const categoryPath = join(secretRoot, category);
    let metadata;
    try {
      metadata = await lstat(categoryPath);
      invariant(await realpath(categoryPath) === categoryPath, `secret_category_symlink:${category}`);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("secret_category_")) throw error;
      throw new Error(`secret_category_unavailable:${category}`);
    }
    invariant(metadata.isDirectory() && metadata.uid === 0 && metadata.gid === 0 &&
      (metadata.mode & 0o7777) === 0o700, `secret_category_metadata_invalid:${category}`);
  }

  const secretFiles = new Map();
  for (const [name, secret] of Object.entries(model.secrets ?? {})) {
    const relativePath = posix.relative(secretRoot, secret.file);
    const category = relativePath.split("/", 1)[0];
    const ownership = secretCategories.get(category);
    invariant(ownership !== undefined, `secret_file_scope_invalid:${name}`);
    let handle;
    try {
      handle = await open(secret.file, constants.O_RDONLY | constants.O_NOFOLLOW);
      const metadata = await handle.stat();
      invariant(metadata.isFile() && metadata.uid === ownership.uid && metadata.gid === ownership.gid &&
        (metadata.mode & 0o7777) === 0o600 && metadata.size > 0 &&
        metadata.size <= protectedFileMaximumBytes(name),
      `secret_file_metadata_invalid:${name}`);
      secretFiles.set(name, await handle.readFile());
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("secret_file_")) throw error;
      throw new Error(`secret_file_unavailable:${name}`);
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }
  validateTuningSecret(secretFiles);
  for (const group of equalSecretGroups) {
    const expected = secretFiles.get(group[0]);
    invariant(group.every((name) => equalBytes(expected, secretFiles.get(name))),
      `secret_copies_not_equal:${group[0]}`);
  }
  for (const group of distinctSecretGroups) {
    const activeGroup = dgtAcquisitionEnabled(environment)
      ? group
      : group.filter((name) => !dgtAcquisitionSecretNames.has(name));
    for (let left = 0; left < activeGroup.length; left += 1) {
      for (let right = left + 1; right < activeGroup.length; right += 1) {
        invariant(!equalBytes(secretFiles.get(activeGroup[left]), secretFiles.get(activeGroup[right])),
          `secret_authorities_not_distinct:${activeGroup[left]}:${activeGroup[right]}`);
      }
    }
  }

  const hmacText = new TextDecoder("utf-8", { fatal: true })
    .decode(secretFiles.get("media_capability_hmac")).replace(/\r?\n$/u, "");
  const hmacBytes = Buffer.from(hmacText, "base64");
  invariant(/^[A-Za-z0-9+/]+={0,2}$/u.test(hmacText) && hmacBytes.byteLength === 32 &&
    hmacBytes.toString("base64") === hmacText, "media_capability_hmac_invalid");
  const recordingHmacText = new TextDecoder("utf-8", { fatal: true })
    .decode(secretFiles.get("recording_capability_hmac")).replace(/\r?\n$/u, "");
  const recordingHmacBytes = Buffer.from(recordingHmacText, "base64url");
  invariant(/^[A-Za-z0-9_-]{43}$/u.test(recordingHmacText) &&
    recordingHmacBytes.byteLength === 32 &&
    recordingHmacBytes.toString("base64url") === recordingHmacText,
  "recording_capability_hmac_invalid");

  const accountCredentials = new Map([
    ["/run/secrets/account-credential",
      parseJsonSecret(secretFiles, "mergin_account_credential")],
    ["/run/secrets/owner-account-credential",
      parseJsonSecret(secretFiles, "mergin_owner_account_credential")],
  ]);
  for (const credential of accountCredentials.values()) {
    invariant(typeof credential?.password === "string" && credential.password.length >= 48 &&
      /[a-z]/u.test(credential.password) && /[A-Z]/u.test(credential.password) &&
      /[0-9]/u.test(credential.password) && /[^A-Za-z0-9]/u.test(credential.password),
    "mergin_account_password_strength_invalid");
  }

  const audit = parseJsonSecret(secretFiles, "mergin_ce_audit_database_credential");
  invariant(audit?.expectedDatabase === "mergin" &&
    audit.expectedUser === "rockdev_mergin_ce_audit" &&
    audit.expectedServerHostname === "mergin-database" &&
    audit.expectedServerAddress === undefined && audit.expectedServerPort === 5432,
  "mergin_audit_credential_identity_invalid");
  const manifest = parseJsonSecret(secretFiles, "mergin_provisioning_manifest");
  const activeAccount = validateMerginProvisioningManifest(manifest, environment, accountCredentials.keys());
  const readerDocument = new TextDecoder("utf-8", { fatal: true })
    .decode(secretFiles.get("mergin_reader_credential")).replace(/\n$/u, "");
  invariant(!/[\0\r\n]/u.test(readerDocument), "mergin_reader_credential_not_single_line");
  const readerCredential = parseJsonSecret(secretFiles, "mergin_reader_credential");
  const activeCredential = accountCredentials.get(activeAccount.credentialFile);
  invariant(
    Object.keys(readerCredential ?? {}).sort().join(",") === "login,password" &&
    readerCredential.login === `tm-${activeAccount.topomareUserId.replaceAll("-", "")}` &&
    readerCredential.password === activeCredential?.password,
    "mergin_reader_credential_subject_mismatch",
  );
  validateGeospatialDeploymentManifest(
    parseJsonSecret(secretFiles, "geospatial_deployment_manifest"),
    environment,
  );
  validateTlsPair(secretFiles, "drawpile_agent_tls_certificate", "drawpile_agent_tls_key",
    "drawpile-command-agent");
  validateTlsPair(secretFiles, "drawpile_server_certificate", "drawpile_server_tls_key",
    "drawpile-srv");
  validateTlsPair(secretFiles, "recording_provider_tls_certificate",
    "recording_provider_tls_key", "recording-provider");
  const expectedBundle = Buffer.from(
    `${secretFiles.get("drawpile_agent_tls_certificate").toString("utf8").trim()}\n` +
      `${secretFiles.get("recording_provider_tls_certificate").toString("utf8").trim()}\n`,
    "utf8",
  );
  invariant(equalBytes(secretFiles.get("drawpile_internal_ca_bundle"), expectedBundle),
    "drawpile_internal_ca_bundle_invalid");
}

function validateLocalImages(environment) {
  for (const key of activeImageKeys(environment)) {
    const reference = requireEnvironment(environment, key);
    const digests = JSON.parse(command("docker", ["image", "inspect", reference,
      "--format", "{{json .RepoDigests}}"]));
    invariant(Array.isArray(digests) && digests.includes(reference), `image_not_local_by_digest:${key}`);
  }
}

function parseComposePs(output) {
  const trimmed = output.trim();
  if (trimmed.startsWith("[")) return JSON.parse(trimmed);
  return trimmed === "" ? [] : trimmed.split("\n").map((line) => JSON.parse(line));
}

async function runLive(environmentPath, environment, model, projectName) {
  const dgtEnabled = dgtAcquisitionEnabled(environment);
  const profileArguments = composeProfileArguments(dgtEnabled);
  const containers = parseComposePs(command("docker", ["compose", "--project-name", projectName,
    "--env-file", environmentPath,
    "--file", composePath, ...profileArguments, "ps", "--format", "json"]));
  for (const service of activeSteadyServices(environment)) {
    const container = containers.find((entry) => entry.Service === service);
    invariant(container?.State === "running", `container_not_running:${service}`);
    invariant(!container.Health || container.Health === "healthy", `container_unhealthy:${service}`);
  }
  if (!dgtEnabled) {
    const disabledAgentContainers = command("docker", ["ps",
      "--filter", `label=com.docker.compose.project=${projectName}`,
      "--filter", `label=com.docker.compose.service=${dgtAcquisitionService}`,
      "--format", "{{.ID}}"]);
    invariant(disabledAgentContainers.trim() === "", "dgt_acquisition_agent_running_while_disabled");
  }
  const imageryFileName = requireEnvironment(environment, "ROCKDEV_MAP_IMAGERY_FILE_NAME");
  const releasedMapFileNames = [
    "portugal.pmtiles",
    imageryFileName,
    ...[environment.get("ROCKDEV_MAP_GEOLOGY_FILE_NAME"),
      environment.get("ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME")].filter(Boolean),
  ];
  if (projectName === "rockdev-restore-rehearsal") {
    const mapUrls = releasedMapFileNames.map((fileName) => `http://web:8080/maps/${fileName}`);
    const script = `const probes=[['http://web:8080/',{}],['http://media-gateway:59090/ready',{}],['http://mergin-web:8080/alive',{method:'POST'}]];for(const [url,init] of probes){const response=await fetch(url,{...init,redirect:'manual',signal:AbortSignal.timeout(5000)});if(response.status>=500)throw new Error('rehearsal_health_failed:'+new URL(url).hostname)}for(const url of ${JSON.stringify(mapUrls)}){const map=await fetch(url,{headers:{range:'bytes=0-126'},redirect:'error',signal:AbortSignal.timeout(5000)});if(map.status!==206||!map.headers.get('content-range')?.startsWith('bytes 0-126/')||(await map.arrayBuffer()).byteLength!==127)throw new Error('offline_map_range_probe_failed:'+new URL(url).pathname)}`;
    const image = requireEnvironment(environment, "ROCKDEV_OPERATOR_IMAGE");
    command("docker", ["run", "--rm", "--network", `${projectName}_ingress`, "--read-only",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
      "--entrypoint", "node", image,
      "--input-type=module", "--eval", script]);
    command("docker", ["run", "--rm", "--network", `${projectName}_drawpile-browser`,
      "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
      "--entrypoint", "node", image, "--input-type=module", "--eval",
      `const response=await fetch('http://drawpile-web:8080/',{redirect:'manual',signal:AbortSignal.timeout(5000)});if(response.status>=500)throw new Error('rehearsal_health_failed:drawpile-web')`]);
  } else {
    for (const probe of [
      ["http://127.0.0.1:3330/", {}],
      ["http://127.0.0.1:3331/ready", {}],
      ["http://127.0.0.1:3332/alive", { method: "POST" }],
      ["http://127.0.0.1:3333/", {}],
    ]) {
      const response = await fetch(probe[0], {
        ...probe[1],
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      invariant(response.status < 500, `loopback_health_failed:${new URL(probe[0]).port}`);
    }
    for (const fileName of releasedMapFileNames) {
      const mapResponse = await fetch(`http://127.0.0.1:3330/maps/${fileName}`, {
        headers: { range: "bytes=0-126" },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      invariant(mapResponse.status === 206 &&
        mapResponse.headers.get("content-range")?.startsWith("bytes 0-126/") === true &&
        (await mapResponse.arrayBuffer()).byteLength === 127,
      `offline_map_range_probe_failed:${fileName}`);
    }
  }
  command("docker", ["compose", "--project-name", projectName, "--env-file", environmentPath,
    "--file", composePath, ...profileArguments,
    "run", "--rm", "--no-deps", "release-readiness"]);
  if (detectorSourceConfigured(environment)) {
    command("docker", ["compose", "--project-name", projectName, "--env-file", environmentPath,
      "--file", composePath, "--file", detectorSeedComposePath, ...profileArguments,
      "run", "--rm", "--no-deps", "detector-rollout-readiness"]);
  }
  validateLocalImages(environment);
}

function parseArguments(arguments_) {
  const mode = arguments_[0];
  invariant(mode === "release" || mode === "live", "usage");
  let environmentPath;
  let allowExample = false;
  let projectName = "rockdev";
  for (let index = 1; index < arguments_.length; index += 1) {
    if (arguments_[index] === "--env") environmentPath = arguments_[++index];
    else if (arguments_[index] === "--allow-example") allowExample = true;
    else if (arguments_[index] === "--project-name") projectName = arguments_[++index];
    else throw new Error("usage");
  }
  invariant(environmentPath !== undefined && isAbsolute(environmentPath), "environment_path_invalid");
  invariant(!allowExample || mode === "release", "example_live_forbidden");
  invariant(["rockdev", "rockdev-restore-rehearsal"].includes(projectName),
    "compose_project_invalid");
  return { mode, environmentPath, allowExample, projectName };
}

export async function validateDeployment({
  mode,
  environmentPath,
  allowExample = false,
  projectName = "rockdev",
}) {
  const environment = parseEnvironment(await readFile(environmentPath, "utf8"));
  const model = renderCompose(environmentPath, projectName, {
    dgtEnabled: dgtAcquisitionEnabled(environment),
    detectorSeedEnabled: detectorSourceConfigured(environment),
    nationalSeedEnabled: environment.has("ROCKDEV_NATIONAL_SEED_IMAGE"),
  });
  validateRenderedCompose(model, environment, { allowExample, projectName });
  if (!allowExample) {
    await validateHostSecretFiles(model, environment);
    validateLocalImages(environment);
  }
  if (mode === "live") await runLive(environmentPath, environment, model, projectName);
  return {
    schemaVersion,
    repository: "rockdev",
    mode,
    status: "passed",
    checks: mode === "live"
      ? ["release_configuration", "local_images", "containers", "loopback_health",
        "database_readiness", ...(detectorSourceConfigured(environment) ? ["detector_rollout_stage"] : ["detector_source_unconfigured"]), "host_secret_files"]
      : ["release_configuration", ...(allowExample ? [] : ["host_secret_files", "local_images"])],
    checkedAt: new Date().toISOString(),
  };
}

async function main() {
  let result;
  try { result = await validateDeployment(parseArguments(process.argv.slice(2))); }
  catch (error) {
    result = {
      schemaVersion,
      repository: "rockdev",
      mode: process.argv[2] ?? "unknown",
      status: "failed",
      checks: [],
      failureCode: error instanceof Error ? error.message.split("\n", 1)[0] : "validation_failed",
      checkedAt: new Date().toISOString(),
    };
    process.exitCode = 1;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
