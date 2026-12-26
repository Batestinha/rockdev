#!/usr/bin/env node
import {validateNationalGeospatialDeployment} from "./national-deployment-contract.mjs";

import { constants } from "node:fs";
import { createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { activityEnabled, validateActivityBoundary } from "./activity-policy.mjs";
import { lstat, open, realpath, readFile } from "node:fs/promises";
import { isAbsolute, join, posix, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES } from
  "../../scripts/release-build-contract.mjs";
import { validateWebImageLabels } from "../../scripts/production-drawpile-policy.mjs";
import {validateSharedApproachesImageLabels} from '../../scripts/production-access-policy.mjs';

export const schemaVersion = "topomare.deployment-validation.v1";
export function protectedFileMaximumBytes(name) {
  if (["national_bootstrap", "national_boundary"].includes(name)) return 8 * 1024 ** 2;
  return name === "geospatial_deployment_manifest"
    ? MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES
    : 64 * 1024;
}
const productionDirectory = fileURLToPath(new URL(".", import.meta.url));
const composePath = resolve(productionDirectory, "compose.yaml");
const heavyComposePath = resolve(productionDirectory, "compose.heavy.yaml");
const steadyServices = [
  "database", "api", "web", "map-acquisition", "map-pack-worker",
  "media-gateway", "media-retention-worker",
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
const productionMigrationTargets = new Set([
  "194_geology_frozen_membership_guard.sql",
  "205_projection_supersession_receipts.sql",
  "212_mergin_worker_problem_stage_reads.sql",
  "213_numbered_topo_presentation_refresh.sql",
  "214_collaboration_topo_status_place_binding.sql",
  "215_acquisition_pending_state_lookup.sql",
  "216_service_projection_writer_login.sql",
  "217_scanning_invalid_mask_resolution.sql",
  "218_photo_replacement_line_lock_privilege.sql",
  "219_live_e2e_fixture_archive_receipts.sql",
  "226_offline_replacement_journal_v9.sql",
  "227_verified_map_pack_delivery.sql",
  "228_geographic_grouping_policy.sql",
  "229_lidar_only_discovery.sql",
  "230_arrabida_candidate_removal.sql",
  "231_geology_data_releases.sql",
  "232_temporary_lidar_inputs.sql",
  "233_polygon_scan_exclusions.sql",
  "234_compact_route_label_previews.sql",
  "235_archived_drawing_presentation_revisions.sql",
  "236_purge_outside_arrabida_lidar_history.sql",
  "237_requeue_colliding_drawpile_metadata_revision.sql",
  "238_route_free_map_packs.sql",
  "239_order_manual_scanning.sql",
  "240_shared_sector_approaches.sql",
  "241_offline_sync_v10_compatibility.sql",
  "242_map_pack_v9_authoring_network.sql",
  "243_topo_draft_descriptions.sql",
  "244_catalog_v5_shared_approach_boundary.sql",
  "245_catalog_seal_trigger_row_types.sql",
  "246_catalog_publication_identity_receipts.sql",
  "247_drawpile_committed_work_and_readiness_events.sql",
  "248_convert_historical_sector_approaches.sql",
  "249_retained_boulder_approach_reassignment.sql",
  "250_approach_network_registration_evidence.sql",
  "251_converted_approach_catalog_binding_alias.sql",
  "252_product_place_quarantine.sql","253_google_3d_runtime_accounts.sql","254_dgt_provider_account_provenance.sql",
  "255_scanning_manual_batch_order.sql","256_scanning_wait_for_lidar_registration.sql",
  "257_scanning_input_download_admission.sql","258_scanning_registration_preflight.sql","259_container_name_components.sql","260_scanning_manual_amendments.sql","261_discovery_context_admission.sql","262_discovery_context_assessment_keys.sql",
  "263_scanning_liveness_recovery.sql","264_entry_free_shared_access_v3.sql","265_offline_access_v11.sql",
  "266_catalog_v6_entry_free_access_boundary.sql","267_map_pack_v10_entry_free_workspace.sql",
  "268_manual_scanning_selections.sql","269_scanning_source_snapshot_provenance.sql",
  "26301_discovery_candidate_projection.sql","270_discovery_candidate_projection.sql",
  "271_regrouping_association_retirement_origin.sql",
  "272_cesium_3d_runtime_accounts.sql",
  "273_map_3d_provider_budgets.sql",
  "274_map_pack_v11_imagery_provenance.sql",
  "275_published_imagery_overviews.sql",
  "276_container_boundary_colors.sql",
  "277_actor_map_preferences.sql", "278_map_pack_v12_navigation.sql",
  "312_local_cadastral_context.sql", "313_vector_overlay_display.sql", "314_authority_route_map_pack_v13.sql", "315_vector_overlay_build_statistics.sql", "326_shared_path_network.sql","327_automatic_path_names.sql","328_acquisition_frontier_halo.sql","329_publication_readiness.sql","330_branching_trails.sql","331_osm_object_edits.sql","344_candidate_source_class_index.sql","415_opportunity_consumption.sql","416_current_presented_media.sql","417_contract_v2_topo_publication.sql","418_climbing_trail_bindings.sql","419_owner_bound_unnamed_topo_lines.sql","420_discovery_import_evidence_object_index.sql","421_source_topo_import_photo_index.sql","422_native_topo_v2_presentation.sql","423_regional_scanner_binding.sql","424_leads.sql","425_progressive_exploration.sql","426_lead_confirmation.sql","427_detection_schedule.sql","428_detection_context.sql","429_regional_learning.sql",
]);
const operatorServices = [
  "mergin-init", "mergin-data-init", "mergin-bootstrap-operator",
  "mergin-bootstrap-audit-role", "mergin-compatibility-check", "drawpile-bootstrap",
  "media-data-init", "map-data-init", "map-pack-data-init", "detector-data-init", "drawpile-data-init",
  "dgt-acquisition-data-init",
  "bootstrap-roles", "migrate", "provision-mergin", "mergin-service-writer-provision",
  "map-acquisition-bootstrap", "release-readiness",
];
const writableRootServices = new Set(["database", "mergin-database", "mergin-redis"]);
const privilegedInitializer = "mergin-data-init";
const imageKeys = [
  "ROCKDEV_POSTGRES_IMAGE", "ROCKDEV_API_IMAGE", "ROCKDEV_WEB_IMAGE",
  "ROCKDEV_MAP_ACQUISITION_IMAGE", "ROCKDEV_MAP_PACK_WORKER_IMAGE",
  "ROCKDEV_DGT_ACQUISITION_AGENT_IMAGE",
  "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE",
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
  ["web", {uid:101,gid:101}],
  ["node", { uid: 62004, gid: 62004 }],
  ["operator", { uid: 0, gid: 0 }],
  ["mergin-backend", { uid: 901, gid: 999 }],
  ["mergin-data", { uid: 999, gid: 999 }],
]);
const equalSecretGroups = [
  ["api_database_url", "api_database_url_operator"],
  ["platform_client_secret", "platform_client_secret_operator"],
  ["mergin_server_database_password", "mergin_server_database_password_database",
    "mergin_server_database_password_operator"],
  ["mergin_server_redis_password", "mergin_server_redis_password_redis"],
  ["mergin_operator_credential", "mergin_operator_credential_backend"],
];
const distinctSecretGroups = [
  ["platform_client_secret", "mergin_command_intake_client_secret",
    "rockdb_evidence_token", "rockdb_projection_token", "drawpile_export_producer_token",
    "media_service_token", "media_retention_token", "media_mergin_import_token",
    "media_mergin_promotion_token", "media_drawpile_export_token", "media_drawpile_read_token",
    "rockdb_source_token", "media_capability_hmac", "drawpile_command_token",
    "drawpile_activity_token",
    "recording_provider_token", "recording_capability_hmac", "detector_import_token",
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
    const optionalGeology = ["ROCKDEV_MAP_GEOLOGY_FILE_NAME"].includes(key);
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
  return navigationEnabled(environment)&&!environment.has('ROCKEXPLORER_PROVIDER_ORIGIN') ? [...steadyServices, "navigation"] : steadyServices;
}

const explorerProviderEnabled=environment=>environment.has("ROCKDEV_EXPLORER_PROVIDER_CERT_FILE");
function navigationEnabled(environment) { return environment.has("ROCKDEV_NAVIGATION_IMAGE"); }
function activeImageKeys(environment) { return navigationEnabled(environment) ? [...imageKeys, "ROCKDEV_NAVIGATION_IMAGE"] : imageKeys; }
function activeOperatorServices(environment) { return operatorServices; }

function composeProfileArguments(dgtEnabled, collaborationEnabled = false, legacyFieldWritersEnabled = false) {
  return [
    "--profile", "operator",
    "--profile", "heavy",
    "--profile", "service-writer-provision",
    ...(collaborationEnabled ? ["--profile", "collaboration"] : []),
    ...(legacyFieldWritersEnabled ? ["--profile", "legacy-field-writers"] : []),
    ...(dgtEnabled ? ["--profile", dgtAcquisitionProfile] : []),
  ];
}

// A local repository name is structural evidence, not a signature. The caller
// authenticates its release set and supplies the exact immutable role references
// in the rendered environment. Bind each known Compose service to its input.
// Older signed sets include release-namespaced repositories for the same roles.
const imageRoleByEnvironment = Object.freeze({
  "ROCKDEV_POSTGRES_IMAGE": "database",
  "ROCKDEV_API_IMAGE": "api",
  "ROCKDEV_WEB_IMAGE": "web",
  "ROCKDEV_MAP_ACQUISITION_IMAGE": "map-acquisition",
  "ROCKDEV_MAP_PACK_WORKER_IMAGE": "map-pack-worker",
  "ROCKDEV_DGT_ACQUISITION_AGENT_IMAGE": "dgt-acquisition-agent",
  "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE": "terrain-detector-worker",
  "ROCKDEV_RECORDING_PROVIDER_IMAGE": "recording-provider",
  "ROCKDEV_MEDIA_GATEWAY_IMAGE": "media-gateway",
  "ROCKDEV_MEDIA_RETENTION_IMAGE": "media-retention-worker",
  "ROCKDEV_MERGIN_SERVER_IMAGE": "mergin-server",
  "ROCKDEV_MERGIN_WEB_IMAGE": "mergin-web",
  "ROCKDEV_MERGIN_POSTGRES_IMAGE": "mergin-database",
  "ROCKDEV_MERGIN_REDIS_IMAGE": "mergin-redis",
  "ROCKDEV_MERGIN_INTAKE_IMAGE": "mergin-intake-worker",
  "ROCKDEV_MERGIN_ATTACHMENT_IMAGE": "mergin-attachment-worker",
  "ROCKDEV_MERGIN_OFFLINE_PUBLISHER_IMAGE": "mergin-offline-publisher",
  "ROCKDEV_DRAWPILE_SERVER_IMAGE": "drawpile-server",
  "ROCKDEV_DRAWPILE_WEB_IMAGE": "drawpile-web",
  "ROCKDEV_DRAWPILE_COMMAND_AGENT_IMAGE": "drawpile-command-agent",
  "ROCKDEV_DRAWPILE_WORKER_IMAGE": "drawpile-outbox-worker",
  "ROCKDEV_DRAWPILE_EXPORT_WORKER_IMAGE": "drawpile-export-worker",
  "ROCKDEV_OPERATOR_IMAGE": "operator",
  "ROCKDEV_NAVIGATION_IMAGE": "navigation",
});
const imageEnvironmentByService = Object.freeze({
  "database": "ROCKDEV_POSTGRES_IMAGE",
  "api": "ROCKDEV_API_IMAGE",
  "web": "ROCKDEV_WEB_IMAGE",
  "map-acquisition": "ROCKDEV_MAP_ACQUISITION_IMAGE",
  "map-acquisition-bootstrap": "ROCKDEV_MAP_ACQUISITION_IMAGE",
  "map-data-init": "ROCKDEV_OPERATOR_IMAGE",
  "map-pack-worker": "ROCKDEV_MAP_PACK_WORKER_IMAGE",
  "map-pack-data-init": "ROCKDEV_OPERATOR_IMAGE",
  "dgt-acquisition-agent": "ROCKDEV_DGT_ACQUISITION_AGENT_IMAGE",
  "dgt-acquisition-data-init": "ROCKDEV_OPERATOR_IMAGE",
  "terrain-detector-worker": "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE",
  "detector-data-init": "ROCKDEV_OPERATOR_IMAGE",
  "media-data-init": "ROCKDEV_MEDIA_GATEWAY_IMAGE",
  "media-gateway": "ROCKDEV_MEDIA_GATEWAY_IMAGE",
  "media-retention-worker": "ROCKDEV_MEDIA_RETENTION_IMAGE",
  "mergin-database": "ROCKDEV_MERGIN_POSTGRES_IMAGE",
  "mergin-redis": "ROCKDEV_MERGIN_REDIS_IMAGE",
  "mergin-web": "ROCKDEV_MERGIN_WEB_IMAGE",
  "mergin-intake-worker": "ROCKDEV_MERGIN_INTAKE_IMAGE",
  "mergin-attachment-worker": "ROCKDEV_MERGIN_ATTACHMENT_IMAGE",
  "mergin-offline-publisher": "ROCKDEV_MERGIN_OFFLINE_PUBLISHER_IMAGE",
  "mergin-service-writer-provision": "ROCKDEV_OPERATOR_IMAGE",
  "drawpile-web": "ROCKDEV_DRAWPILE_WEB_IMAGE",
  "drawpile-server": "ROCKDEV_DRAWPILE_SERVER_IMAGE",
  "drawpile-data-init": "ROCKDEV_DRAWPILE_SERVER_IMAGE",
  "drawpile-bootstrap": "ROCKDEV_DRAWPILE_SERVER_IMAGE",
  "drawpile-command-agent": "ROCKDEV_DRAWPILE_COMMAND_AGENT_IMAGE",
  "recording-provider": "ROCKDEV_RECORDING_PROVIDER_IMAGE",
  "drawpile-outbox-worker": "ROCKDEV_DRAWPILE_WORKER_IMAGE",
  "drawpile-export-worker": "ROCKDEV_DRAWPILE_EXPORT_WORKER_IMAGE",
  "drawing-revision-producer": "ROCKDEV_DRAWPILE_EXPORT_WORKER_IMAGE",
  "bootstrap-roles": "ROCKDEV_OPERATOR_IMAGE",
  "migrate": "ROCKDEV_OPERATOR_IMAGE",
  "mergin-bootstrap-audit-role": "ROCKDEV_OPERATOR_IMAGE",
  "provision-mergin": "ROCKDEV_OPERATOR_IMAGE",
  "release-readiness": "ROCKDEV_OPERATOR_IMAGE",
  "navigation": "ROCKDEV_NAVIGATION_IMAGE",
  "mergin-init": "ROCKDEV_MERGIN_SERVER_IMAGE",
  "mergin-data-init": "ROCKDEV_MERGIN_SERVER_IMAGE",
  "mergin-bootstrap-operator": "ROCKDEV_MERGIN_SERVER_IMAGE",
  "mergin-server": "ROCKDEV_MERGIN_SERVER_IMAGE",
  "mergin-compatibility-check": "ROCKDEV_MERGIN_SERVER_IMAGE",
  "mergin-celery-worker": "ROCKDEV_MERGIN_SERVER_IMAGE",
  "mergin-celery-beat": "ROCKDEV_MERGIN_SERVER_IMAGE",
});
const legacyLocalImageNames = Object.freeze({
  "drawpile-server": ["rx-ownership-20261106-native-poll-server"],
  "drawpile-web": ["boulder-numbering-20261024-wasm-drawpile-web"],
  "map-acquisition": ["rockdev-via-ferrata-20261015-map-acquisition"],
  "terrain-detector-worker": ["rocksuite-climb-release-20261114-1208-preparation-rd-terrain"],
  "navigation": ["outdoor-navigation-rockdev-navigation-image"],
});
function localRole(key) {
  const service = key.replace(/\.image$/u, "");
  if (Object.hasOwn(imageRoleByEnvironment, key)) return imageRoleByEnvironment[key];
  if (Object.hasOwn(imageEnvironmentByService, service)) return imageRoleByEnvironment[imageEnvironmentByService[service]];
  return Object.values(imageRoleByEnvironment).includes(service) ? service : undefined;
}
function admittedLocalRepository(repository, key) {
  const m = /^(169\.254\.74\.1):5055\/topomare\/([a-z0-9][a-z0-9-]{0,127})$/u.exec(repository);
  const role = localRole(key);
  if (m === null || role === undefined) return false;
  const [, host, name] = m;
  const canonical = "rockdev-" + role;
  const prefix = name.endsWith("-" + canonical) ? name.slice(0, -(canonical.length + 1)) : "";
  return name === canonical || /^[a-z0-9](?:[a-z0-9-]{0,95}[a-z0-9])?$/u.test(prefix) ||
    (legacyLocalImageNames[role] ?? []).includes(name);
}
export function validateLocalImageBindings(model, environment, allowExample = false) {
  for (const [serviceName, service] of Object.entries(model.services ?? {})) {
    if (!Object.hasOwn(imageEnvironmentByService, serviceName)) continue;
    const key = imageEnvironmentByService[serviceName];
    const expected = environment.get(key);
    // A locally retained signed role must not be replaced in Compose by any
    // other digest/reference, even another valid repository for that role.
    if ([service.image, expected].some(v => typeof v === "string" && v.split("@", 1)[0].includes(":"))) {
      validateImageReference(service.image, `${serviceName}.image`, allowExample);
      validateImageReference(expected, key, allowExample);
      invariant(service.image === expected, `local_image_role_binding_invalid:${serviceName}`);
    }
  }
}

export function validateImageReference(value, key, allowExample = false) {
  invariant(typeof value === "string", `image_missing:${key}`);
  const match = /^([^\s@]+)@sha256:([a-f0-9]{64})$/u.exec(value);
  if (allowExample && /^([^\s@]+)@sha256:[A-Z0-9_]+$/u.test(value)) return value;
  invariant(match !== null && (!match[1].includes(":") || admittedLocalRepository(match[1], key)), `image_not_digest_pinned:${key}`);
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
  const acquisitionVolume = environment.get("ROCKDEV_DGT_ACQUISITION_VOLUME");
  invariant(acquisitionVolume === undefined || /^topomare-rockdev-dgt-acquisition-data-v[1-9][0-9]*$/u.test(acquisitionVolume),
    "dgt_acquisition_volume_invalid");
  invariant(![...environment.keys()].some(key=>key.startsWith("ROCKDEV_DETECTOR_")||key.startsWith("ROCKDEV_NATIONAL_SEED_")||key.startsWith("ROCKDEV_MAP_PACK_V2_")),"retired_discovery_environment");
  invariant(["true","false"].includes(requireEnvironment(environment,"ROCKDEV_DISCOVERY_ENABLED")),"discovery_flag_invalid");
  invariant(!["ROCKDEV_MAP_IMAGERY_FILE_NAME","ROCKDEV_MAP_GEOLOGY_FILE_NAME","ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME"].some(key=>environment.has(key)),"retired_map_environment");
  for(const key of activeImageKeys(environment))validateImageReference(requireEnvironment(environment,key),key,allowExample);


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
    "https://rockdevphotos.topomare.de", "drawpile_media_control_origin_invalid");
  invariant(requireEnvironment(environment, "ROCKDEV_MERGIN_WORKSPACE_NAME") === "topomare",
    "mergin_workspace_invalid");
  for (const key of ["ROCKDEV_DGT_ACQUISITION_ENABLED", "ROCKDEV_SPATIAL_EPOCH_ENABLED", "ROCKDEV_DISCOVERY_ENABLED", "ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED"]) {
    invariant(["true","false"].includes(requireEnvironment(environment,key)),`feature_flag_invalid:${key}`);
  }
  const migrationTarget = requireEnvironment(environment, "ROCKDEV_MIGRATION_TARGET");
  invariant(productionMigrationTargets.has(migrationTarget), "migration_target_invalid");
  const offlineSyncEnabled = environment.get("ROCKDEV_OFFLINE_SYNC_V9_ENABLED") ?? "false";
  invariant(["true", "false"].includes(offlineSyncEnabled), "feature_flag_invalid:ROCKDEV_OFFLINE_SYNC_V9_ENABLED");
  invariant(offlineSyncEnabled !== "true" || ["226_offline_replacement_journal_v9.sql","227_verified_map_pack_delivery.sql",
    "228_geographic_grouping_policy.sql","229_lidar_only_discovery.sql","230_arrabida_candidate_removal.sql",
    "231_geology_data_releases.sql","232_temporary_lidar_inputs.sql",
    "233_polygon_scan_exclusions.sql","234_compact_route_label_previews.sql",
    "235_archived_drawing_presentation_revisions.sql","236_purge_outside_arrabida_lidar_history.sql",
    "237_requeue_colliding_drawpile_metadata_revision.sql","238_route_free_map_packs.sql","239_order_manual_scanning.sql",
    "240_shared_sector_approaches.sql","241_offline_sync_v10_compatibility.sql","242_map_pack_v9_authoring_network.sql",
    "243_topo_draft_descriptions.sql","244_catalog_v5_shared_approach_boundary.sql","245_catalog_seal_trigger_row_types.sql",
    "246_catalog_publication_identity_receipts.sql","247_drawpile_committed_work_and_readiness_events.sql",
    "248_convert_historical_sector_approaches.sql","249_retained_boulder_approach_reassignment.sql",
    "250_approach_network_registration_evidence.sql","251_converted_approach_catalog_binding_alias.sql",
    "252_product_place_quarantine.sql","253_google_3d_runtime_accounts.sql","254_dgt_provider_account_provenance.sql",
    "255_scanning_manual_batch_order.sql","256_scanning_wait_for_lidar_registration.sql",
    "257_scanning_input_download_admission.sql","258_scanning_registration_preflight.sql","259_container_name_components.sql","260_scanning_manual_amendments.sql","261_discovery_context_admission.sql","262_discovery_context_assessment_keys.sql",
    "263_scanning_liveness_recovery.sql","264_entry_free_shared_access_v3.sql","265_offline_access_v11.sql",
    "266_catalog_v6_entry_free_access_boundary.sql","267_map_pack_v10_entry_free_workspace.sql",
    "268_manual_scanning_selections.sql","269_scanning_source_snapshot_provenance.sql",
    "26301_discovery_candidate_projection.sql","270_discovery_candidate_projection.sql",
    "271_regrouping_association_retirement_origin.sql","272_cesium_3d_runtime_accounts.sql","273_map_3d_provider_budgets.sql",
    "274_map_pack_v11_imagery_provenance.sql","275_published_imagery_overviews.sql","276_container_boundary_colors.sql",
    "277_actor_map_preferences.sql","278_map_pack_v12_navigation.sql",
    "312_local_cadastral_context.sql","313_vector_overlay_display.sql","314_authority_route_map_pack_v13.sql","315_vector_overlay_build_statistics.sql","326_shared_path_network.sql","327_automatic_path_names.sql","328_acquisition_frontier_halo.sql","329_publication_readiness.sql","330_branching_trails.sql","331_osm_object_edits.sql","344_candidate_source_class_index.sql","415_opportunity_consumption.sql","416_current_presented_media.sql","417_contract_v2_topo_publication.sql","418_climbing_trail_bindings.sql","419_owner_bound_unnamed_topo_lines.sql","420_discovery_import_evidence_object_index.sql","421_source_topo_import_photo_index.sql","422_native_topo_v2_presentation.sql","423_regional_scanner_binding.sql","424_leads.sql","425_progressive_exploration.sql","426_lead_confirmation.sql","427_detection_schedule.sql","428_detection_context.sql","429_regional_learning.sql"].includes(migrationTarget),
    "migration_target_offline_sync_flag_mismatch");
  if (requireEnvironment(environment,"ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED")==="true") {
    invariant(requireEnvironment(environment,"ROCKDEV_SPATIAL_EPOCH_ENABLED")==="true","migration_target_command_flag_mismatch");
  }
  if (requireEnvironment(environment,"ROCKDEV_DISCOVERY_ENABLED")==="true") {
    invariant(requireEnvironment(environment,"ROCKDEV_SPATIAL_EPOCH_ENABLED")==="true","migration_target_feature_flag_mismatch");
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
    "ROCKDEV_DISCOVERY_IMAGE_DIGEST",
  );
  invariant(detectorImageDigest === requireEnvironment(
    environment,
    "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE",
  ).split("@")[1], "terrain_detector_image_digest_mismatch");
  invariant(requireEnvironment(environment, "ROCKDEV_DRAWPILE_SIGNING_KEY_ID") !==
    requireEnvironment(environment, "ROCKDEV_DRAWPILE_EXPORT_SIGNING_KEY_ID"),
  "drawpile_signing_key_ids_not_distinct");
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
    ["ROCKDEV_DISCOVERY_IMAGE_DIGEST", detectorImageDigest],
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

export function validateNavigationBoundary(model, environment) {
  const enabled = navigationEnabled(environment), service = model.services?.navigation;
  if(environment.has('ROCKEXPLORER_PROVIDER_ORIGIN')){
    invariant(!service&&!model.services.api.depends_on?.navigation&&!model.services.api.environment.ROCKDEV_NAVIGATION_ORIGIN&&
      (!enabled||model.services.api.environment.ROCKDEV_OFFLINE_NAVIGATION_ENABLED==='true'&&model.services.api.environment.ROCKDEV_OUTDOOR_MAP_ENABLED==='true'),'navigation_boundary_invalid');return;
  }
  invariant(Boolean(service) === enabled, "navigation_service_flag_mismatch");
  if (!enabled) return;
  invariant(service.image === environment.get("ROCKDEV_NAVIGATION_IMAGE") &&
    service.user === "62004:62004" && service.read_only === true && service.restart === "no" &&
    service.cpus === 1 && Number(service.mem_limit) === 768 * 1024 ** 2 && Number(service.memswap_limit) === 768 * 1024 ** 2 &&
    service.pids_limit === 64 && service.init === true && service.privileged !== true &&
    (service.cap_drop ?? []).includes("ALL") && (service.cap_add ?? []).length === 0 &&
    (service.security_opt ?? []).includes("no-new-privileges:true") &&
    JSON.stringify(serviceNetworks(service)) === JSON.stringify(["backend"]) &&
    model.networks?.backend?.internal === true && (service.ports ?? []).length === 0 &&
    (service.volumes ?? []).length === 0 && (service.secrets ?? []).length === 0 &&
    JSON.stringify(service.command) === JSON.stringify(["valhalla_service", "/graph/config.json", "2"]) &&
    model.services.api.environment.ROCKDEV_NAVIGATION_ORIGIN === "http://navigation:8002" && model.services.api.depends_on.navigation.condition === "service_healthy" &&
    model.services.api.environment.ROCKDEV_OFFLINE_NAVIGATION_ENABLED === "true" &&
    model.services.api.environment.ROCKDEV_OUTDOOR_MAP_ENABLED === "true",
  "navigation_boundary_invalid");
}

export function validateRenderedCompose(
  model,
  environment,
  { allowExample = false, projectName = "rockdev" } = {},
) {
  validateActivityBoundary(model, environment, "api", "activity-rockdev");
  invariant(["rockdev", "rockdev-restore-rehearsal"].includes(projectName),
    "compose_project_invalid");
  invariant(model?.name === projectName, "compose_project_invalid");
  validateLocalImageBindings(model, environment, allowExample);
  const dgtEnabled = dgtAcquisitionEnabled(environment);
  validateNavigationBoundary(model, environment);
  invariant(!model.services?.["national-data-seed"] && !model.services?.["national-detector-bootstrap"] &&
    !model.services?.["detector-tuning-worker"], "retired_discovery_service_present");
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
      invariant(typeof mount !== "object" || mount.type !== "bind" ||
        (serviceName === "api" && mount.target === "/run/geography/profile.json" &&
          mount.source === environment.get("ROCKDEV_GEOGRAPHY_PROFILE_FILE") &&
          mount.read_only === true && mount.bind?.create_host_path !== true) ||
        (activityEnabled(environment) && serviceName === "api" && mount.target === "/run/topomare-activity") ||
        // The field publisher reads the host interactive-priority state so its echo catch-up yields
        // to people using the apps: one read-only status directory, never created by Compose.
        (serviceName === "mergin-offline-publisher" && mount.target === "/workload-summary" &&
          mount.source === (environment.get("TOPOMARE_WORKLOAD_SUMMARY_DIRECTORY") ?? "/run/topomare/workload-summary") &&
          mount.read_only === true && mount.bind?.create_host_path !== true),
      `compose_source_bind:${serviceName}`);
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
  invariant(outboxNetworks.includes('egress')&&model.networks?.egress?.internal!==true,
    'drawpile_outbox_media_https_egress_missing');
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
  invariant(!serviceNetworks(api).includes("mergin-http"),
    "retired_mergin_browser_handoff_api_network_present");
  invariant(
    Object.keys(api.environment ?? {}).every((key) => !key.startsWith("ROCKDEV_MERGIN_BROWSER_SESSION_")) &&
    (api.secrets ?? []).every((secret) => secret.target !== "mergin-browser-session-credential"),
    "retired_mergin_browser_handoff_present",
  );
  const offlinePublisher = model.services["mergin-offline-publisher"];
  const serviceWriterProvision = model.services["mergin-service-writer-provision"];
  invariant(serviceWriterProvision?.command?.[0] === "scripts/provision-mergin-service-writer.ts" &&
    hasExactValues(serviceNetworks(serviceWriterProvision),["egress","mergin-backend"]) &&
    hasExactValues((serviceWriterProvision.secrets ?? []).map(secret=>secret.source),
      ["mergin_provisioning_manifest","mergin_operator_credential","platform_client_secret_operator"]) &&
    hasExactValues(serviceWriterProvision.profiles,["service-writer-provision"]),
    "mergin_service_writer_provisioning_invalid");
  invariant(offlinePublisher.command?.[1] ===
    "services/api/dist/rockdev/mergin-service-projection-main.js" &&
    offlinePublisher.profiles === undefined,
    "mergin_service_projection_publisher_entrypoint_invalid");
  invariant(
    JSON.stringify(serviceNetworks(offlinePublisher).sort()) ===
      JSON.stringify(["backend", "egress", "mergin-http"]),
    "mergin_service_projection_publisher_networks_invalid",
  );
  invariant(
    offlinePublisher.environment?.ROCKDEV_MERGIN_OFFLINE_ORIGIN ===
      "http://mergin-server:5000" &&
    offlinePublisher.environment?.ROCKDEV_MERGIN_OFFLINE_PLATFORM_ORIGIN ===
      requireEnvironment(environment, "ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN"),
    "mergin_service_projection_publisher_configuration_invalid",
  );
  invariant(
    ["ROCKDEV_OFFLINE_MAP_PMTILES_URL", "ROCKDEV_OFFLINE_MAP_SOURCE_VERSION", "ROCKDEV_OFFLINE_MAP_ATTRIBUTION"]
      .every((key) => api.environment?.[key] === undefined),
    "retired_offline_map_configuration",
  );
  invariant(
    api.environment?.ROCKDEV_MAP_CATALOG_FILE === "/map-data/catalog.json" &&
    api.environment?.ROCKDEV_MAP_CACHE_ROOT === "/map-cache" &&
    api.environment?.ROCKDEV_DISCOVERY_DATA_ROOT === "/var/lib/rockdev-detector" &&
    api.environment?.ROCKDEV_DISCOVERY_IMAGE_DIGEST === requireEnvironment(environment,"ROCKDEV_DISCOVERY_IMAGE_DIGEST") &&
    api.environment?.ROCKDEV_DGT_AGENT_IMAGE_DIGEST === requireEnvironment(environment,"ROCKDEV_DGT_AGENT_IMAGE_DIGEST") &&
    (api.volumes??[]).some(m=>m.source==="detector-data"&&m.target==="/var/lib/rockdev-detector"&&m.read_only===true) &&
    (api.volumes ?? []).some(mount=>mount.source === "map-data" && mount.target === "/map-cache" &&
      mount.volume?.subpath === "national-cache" && mount.read_only !== true) &&
    api.environment?.ROCKDEV_DISCOVERY_TOKEN_FILE ===
      "/run/secrets/detector-import-token" &&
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
    api.environment?.ROCKDEV_DISCOVERY_ENABLED ===
      requireEnvironment(environment, "ROCKDEV_DISCOVERY_ENABLED"),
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
    JSON.stringify(serviceNetworks(mapPackWorker)) === JSON.stringify(["backend", "egress", "explorer-providers"]) &&
    JSON.stringify(mapPackWorker.profiles) === JSON.stringify(["heavy"]) &&
    mapPackWorker.environment?.ROCKDEV_MAP_PACK_DATABASE_URL_FILE ===
      "/run/secrets/database-url" &&
    mapPackWorker.environment?.ROCKDEV_MAP_PACK_ARCHIVE_ROOT === "/map-data" &&
    mapPackWorker.environment?.ROCKDEV_DISCOVERY_DATA_ROOT === "/var/lib/rockdev-detector" &&
    (mapPackWorker.volumes ?? []).some(mount=>mount.source==='detector-data'&&mount.target==='/var/lib/rockdev-detector'&&mount.read_only===true) &&
    (mapPackWorker.volumes ?? []).some((mount) => mount.source === "map-data" &&
      mount.target === "/map-data" && mount.read_only === true) &&
    (mapPackWorker.volumes ?? []).some((mount) => mount.source === "map-pack-data" &&
      mount.target === "/var/lib/rockdev-map-packs" && mount.read_only !== true) &&
    (mapPackWorker.secrets ?? []).some((secret) =>
      secret.source === "map_pack_worker_database_url" && secret.target === "database-url"),
    "map_pack_worker_boundary_invalid",
  );
  for(const name of ['api','map-pack-worker']){
    const shared=model.services[name];invariant(shared.environment.ROCKEXPLORER_PROVIDER_ORIGIN===environment.get('ROCKEXPLORER_PROVIDER_ORIGIN')&&
      shared.environment.ROCKEXPLORER_PROVIDER_TOKEN_FILE==='/run/secrets/geography-provider-token'&&shared.environment.NODE_EXTRA_CA_CERTS==='/run/secrets/geography-provider-ca'&&
      serviceNetworks(shared).includes('explorer-providers')&&shared.secrets.some(s=>s.source==='geography_provider_token'&&s.target==='geography-provider-token')&&
      shared.secrets.some(s=>s.source==='geography_provider_ca'&&s.target==='geography-provider-ca'),'shared_geography_boundary_invalid');
  }
  invariant(model.services.api.environment.ROCKEXPLORER_CLIMBING_ORIGIN===requireEnvironment(environment,'ROCKEXPLORER_CLIMBING_ORIGIN')&&
    /^https:\/\//.test(model.services.api.environment.ROCKEXPLORER_CLIMBING_ORIGIN)&&
    ['token','cache-token'].every(role=>model.services.api.environment['ROCKEXPLORER_CLIMBING_'+role.replaceAll('-','_').toUpperCase()+'_FILE']==='/run/secrets/climbing-'+role&&
      model.services.api.secrets.some(secret=>secret.source==='climbing_'+role.replaceAll('-','_')&&secret.target==='climbing-'+role)),
    'shared_climbing_boundary_invalid');
  invariant(model.networks['explorer-providers']?.external===true&&model.networks['explorer-providers'].name==='topomare-providers-v1','shared_geography_network_invalid');
  const detectorWorker = model.services["terrain-detector-worker"];
  invariant(
    detectorWorker.image ===
      requireEnvironment(environment, "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE") &&
    JSON.stringify(serviceNetworks(detectorWorker)) === JSON.stringify(["backend"]) &&
    detectorWorker.environment?.ROCKDEV_DISCOVERY_API_ORIGIN === "http://api:3300" &&
    !Object.keys(detectorWorker.environment??{}).some(key=>key.startsWith("ROCKDEV_TERRAIN_DETECTOR_")||key.startsWith("ROCKDEV_DETECTOR_")) &&
    detectorWorker.environment?.ROCKDEV_DISCOVERY_PYTHON_EXECUTABLE === "/opt/geospatial/bin/python" &&
    detectorWorker.environment?.ROCKDEV_DISCOVERY_NATIVE_DIRECTORY === "/workspace/scripts" &&
    detectorWorker.environment?.ROCKDEV_DISCOVERY_MODELS_ROOT === "/opt/rockdev-models" &&
    detectorWorker.environment?.ROCKDEV_DISCOVERY_ACQUISITION_ROOT === "/var/lib/rockdev-dgt-acquisition/objects" &&
    detectorWorker.environment?.ROCKDEV_DISCOVERY_DATA_ROOT === "/var/lib/rockdev-detector" &&
    detectorWorker.environment?.ROCKDEV_DISCOVERY_IMAGE_DIGEST === requireEnvironment(environment,"ROCKDEV_DISCOVERY_IMAGE_DIGEST") &&
    detectorWorker.environment?.ROCKDEV_DISCOVERY_TOKEN_FILE === "/run/secrets/detector-import-token" &&
    Number(detectorWorker.mem_limit)===1280*1024**2 && Number(detectorWorker.memswap_limit)===1280*1024**2 &&
    Number(detectorWorker.cpus)===1 && Number(detectorWorker.pids_limit)<=128 &&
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
  invariant(!model.services["detector-tuning-worker"]&&!model.services["detector-source-seed"]&&!model.services["detector-rollout-readiness"],"retired_detector_service_present");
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
    Object.keys(mapAcquisition.environment ?? {}).length === 0 &&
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
    Object.keys(mapAcquisitionBootstrap.environment ?? {}).length === 0 &&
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
  invariant(model.services.web.group_add?.includes("62004"), "portable_map_web_reader_group_missing");
  invariant(model.services["map-pack-data-init"].command?.[0] ===
    "chown 62004:62004 /var/lib/rockdev-map-packs && chmod 0750 /var/lib/rockdev-map-packs",
    "portable_map_directory_permissions_invalid");
  invariant(model.services["mergin-web"].depends_on?.api === undefined,
    "retired_mergin_browser_handoff_proxy_dependency_present");
  const drawpileCommand = model.services["drawpile-server"].command ?? [];
  invariant(drawpileCommand.includes("--ssl-cert") && drawpileCommand.includes("--ssl-key") &&
    drawpileCommand.includes("/run/secrets/server-certificate") &&
    drawpileCommand.includes("/run/secrets/server-key"), "drawpile_server_tls_missing");
  invariant(drawpileCommand.includes("--web-admin-port") && drawpileCommand.includes("27780") &&
    drawpileCommand.includes("--web-admin-access") && drawpileCommand.includes("all") &&
    drawpileCommand.includes("--web-admin-auth-file") &&
    drawpileCommand.includes("/run/secrets/admin-credential"),
  "drawpile_activity_admin_missing");
  const activityAgent = model.services["drawpile-command-agent"];
  invariant(
    activityAgent.environment?.ROCKDEV_DRAWPILE_AGENT_ADMIN_ORIGIN ===
      "http://drawpile-server:27780" &&
    activityAgent.environment?.ROCKDEV_DRAWPILE_AGENT_ACTIVITY_API_ORIGIN === "http://api:3300" &&
    activityAgent.environment?.ROCKDEV_DRAWPILE_AGENT_ADMIN_CREDENTIAL_FILE ===
      "/run/secrets/admin-credential" &&
    activityAgent.environment?.ROCKDEV_DRAWPILE_AGENT_ACTIVITY_TOKEN_FILE ===
      "/run/secrets/activity-token" &&
    model.services.api.environment?.ROCKDEV_DRAWPILE_ACTIVITY_TOKEN_FILE ===
      "/run/secrets/drawpile-activity-token" &&
    serviceNetworks(activityAgent).includes("backend") &&
    serviceNetworks(activityAgent).includes("drawpile-native-control"),
    "drawpile_activity_reconciliation_invalid",
  );
  invariant(serviceNetworks(model.services["provision-mergin"]).includes("mergin-backend"),
    "mergin_provisioning_audit_network_missing");
  for (const name of ["backend", "map-acquisition", "mergin-backend", "mergin-http", "drawpile-auth",
    "drawpile-native-control", "drawpile-command-control", "drawpile-export-publication",
    "drawpile-export-database", "drawpile-recording-control",
    "drawpile-recording-database"]) invariant(model.networks?.[name]?.internal === true,
    `network_not_internal:${name}`);
  invariant(Object.keys(model.networks ?? {}).length === ((activityEnabled(environment) ? 15 : 14)+(explorerProviderEnabled(environment)?1:0)), "network_count_invalid");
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
    ["dgt-acquisition-data", environment.get("ROCKDEV_DGT_ACQUISITION_VOLUME") ?? "topomare-rockdev-dgt-acquisition-data-v1"],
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
  const expectedSecretCount = (dgtEnabled ? 76 : 74)+(explorerProviderEnabled(environment)?2:0)+2;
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
  if(explorerProviderEnabled(environment)){
    invariant(serviceNetworks(model.services.web).includes("explorer-providers")&&model.networks["explorer-providers"]?.external===true&&model.networks["explorer-providers"].name==="topomare-providers-v1","explorer_provider_network_invalid");
    invariant(model.services.web.networks["explorer-providers"].aliases.includes("rockdev-explorer")&&model.services.api.networks.backend.aliases.includes("rockdev-explorer-api"),"explorer_provider_alias_invalid");
    for(const [name,key] of [["explorer_provider_cert","ROCKDEV_EXPLORER_PROVIDER_CERT_FILE"],["explorer_provider_key","ROCKDEV_EXPLORER_PROVIDER_KEY_FILE"]]){
      invariant(model.secrets[name]?.file===requireEnvironment(environment,key),"explorer_provider_secret_invalid");
      for(const [service,definition] of Object.entries(model.services))invariant((definition.secrets??[]).filter(s=>s.source===name).length===(service==="web"?1:0),"explorer_provider_secret_scope_invalid");
    }
    invariant(!(model.services.web.ports??[]).some(p=>String(p.target)==="8443"),"explorer_provider_port_published");
  }
  validateMerginCommandWorkers(model,environment);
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
  { dgtEnabled = false, collaborationEnabled = false, legacyFieldWritersEnabled = false } = {},
) {
  return JSON.parse(command("docker", ["compose", "--project-name", projectName,
    "--env-file", environmentPath,
    "--file", composePath, "--file", heavyComposePath,
    ...(navigationEnabled(parseEnvironment(readFileSync(environmentPath,"utf8"))) ? ["--file",resolve(productionDirectory,"compose.navigation.yaml")] : []),
    ...(activityEnabled(parseEnvironment(readFileSync(environmentPath,"utf8"))) ? ["--file",resolve(productionDirectory,"compose.activity.yaml")] : []),
    ...composeProfileArguments(dgtEnabled, collaborationEnabled, legacyFieldWritersEnabled),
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
  return validateNationalGeospatialDeployment(geospatial,environment);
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
  const memberships = manifest?.projects?.find(p=>p.localProjectId==="rockdev-field-v5")?.memberships;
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
    [4,5].includes(manifest.projects.length) &&
    ["rockdev-field-v2","rockdev-field-v3","rockdev-field-v4","rockdev-field-v5"].every(id=>manifest.projects.filter(p=>p.localProjectId===id&&p.projectName===id&&p.fieldSchemaVersion===id).length===1) &&
    (manifest.projects.length===4||manifest.projects.filter(p=>p.localProjectId==='rockdev-field'&&p.projectName==='rockdev'&&p.fieldSchemaVersion==='rockdev-field-v1').length===1) &&
    manifest.projects.every(project=>((project.localProjectId==="rockdev-field-v5"?project.state==="active":
      project.localProjectId==="rockdev-field-v4"?["active","disabled"].includes(project.state):project.state==="disabled")&&
      (project.state==="active"?project.disableReason===null:typeof project.disableReason==="string"&&project.disableReason.length>0))&&Array.isArray(project.memberships)&&
      new Set(project.memberships.map(m=>m.topomareUserId)).size===project.memberships.length&&
      project.memberships.filter(m=>m.state==="active").length===(project.state==="active"?1:0)&&
      project.memberships.every(m=>{const a=manifest.accounts.find(a=>a.topomareUserId===m.topomareUserId);
        return a&&(a.state==="active"?m.role==="reader":["writer","reader"].includes(m.role))&&
          (a.state==="active"&&project.state==="active"?m.state==="active"&&m.revokeReason===null:
            m.state==="revoked"&&typeof m.revokeReason==="string"&&m.revokeReason.length>0);})) &&
    Array.isArray(memberships) &&
    memberships.length === manifest.accounts.length && activeMembership.length === 1 &&
    activeMembership[0]?.topomareUserId === activeAccount?.topomareUserId &&
    memberships.every((membership) => {
      const account = manifest.accounts.find(
        (candidate) => candidate.topomareUserId === membership?.topomareUserId,
      );
      return account !== undefined &&
        (account.state === "active" ? membership.role === "reader" : ["writer","reader"].includes(membership.role)) &&
        (account.state === "active"
          ? membership.state === "active" && membership.revokeReason === null
          : membership.state === "revoked" && typeof membership.revokeReason === "string" &&
            membership.revokeReason.length > 0);
    }) && manifest.operatorTopomareUserId !== activeAccount?.topomareUserId,
  "mergin_manifest_subject_reconciliation_invalid");
  return activeAccount;
}

export // Two commissioned, non-rotating bearer files are consumed only by the API's
// read-only secret mounts. Accept its existing owner-read-only host mode; no
// category, path, ownership, link or other secret-mode exceptions are added.
const readOnlyNodeTokens = Object.freeze({
  rockdb_projection_token: ["rockdb-projection-token", "ROCKDEV_PROJECTION_TOKEN_FILE"],
  reviewed_delivery_token: ["reviewed-delivery-token", "ROCKDEV_REVIEWED_DELIVERY_TOKEN_FILE"],
});
export function validHostSecretMode(name, relativePath, metadata, model) {
  const mode = metadata.mode & 0o7777;
  if (mode === 0o600) return true;
  if (mode !== 0o400 || !Object.hasOwn(readOnlyNodeTokens,name)) return false;
  const [filename, envKey] = readOnlyNodeTokens[name];
  if (relativePath !== "node/"+filename || metadata.nlink !== 1) return false;
  const api = model.services?.api;
  const bindings=(api?.secrets??[]).filter(mount=>mount.source===name);
  return api?.environment?.[envKey]==="/run/secrets/"+filename && bindings.length===1 &&
    bindings[0].target===filename && String(bindings[0].uid)==="62004" &&
    String(bindings[0].gid)==="62004" && [384,"0600"].includes(bindings[0].mode) &&
    Object.entries(model.services??{}).every(([service,v])=>service==="api"||
      !(v.secrets??[]).some(mount=>mount.source===name));
}

async function validateHostSecretFiles(model, environment) {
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
    if(category==="web"&&!explorerProviderEnabled(environment))continue;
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
        validHostSecretMode(name,relativePath,metadata,model) && metadata.size > 0 &&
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
  if(explorerProviderEnabled(environment))validateTlsPair(secretFiles,"explorer_provider_cert","explorer_provider_key","rockdev-explorer");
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
  const activityToken = new TextDecoder("utf-8", { fatal: true })
    .decode(secretFiles.get("drawpile_activity_token")).replace(/\n$/u, "");
  invariant(/^[A-Za-z0-9._~-]{32,512}$/u.test(activityToken),
    "drawpile_activity_token_invalid");
  const adminCredential = new TextDecoder("utf-8", { fatal: true })
    .decode(secretFiles.get("drawpile_admin_credential")).replace(/\n$/u, "");
  invariant(/^[^:\s]{1,128}:[\x21-\x7e]{16,512}$/u.test(adminCredential),
    "drawpile_admin_credential_invalid");
}

export function canonicalLocalImageReference(reference) {
  return reference.replace(/^docker[.]io\/(?:library\/)?/u, "");
}

function validateLocalImages(environment) {
  for (const key of activeImageKeys(environment)) {
    const reference = requireEnvironment(environment, key);
    const digests = JSON.parse(command("docker", ["image", "inspect", reference,
      "--format", "{{json .RepoDigests}}"]));
    invariant(Array.isArray(digests) && digests.some((digest) =>
      canonicalLocalImageReference(digest) === canonicalLocalImageReference(reference)),
    `image_not_local_by_digest:${key}`);
    if (key === "ROCKDEV_WEB_IMAGE") {
      const labels=JSON.parse(command("docker", ["image", "inspect", reference,
        "--format", "{{json .Config.Labels}}"]));
      validateWebImageLabels(labels);validateSharedApproachesImageLabels(labels);
    }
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
  const releasedMapFileNames = ["portugal.pmtiles"];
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
        "database_readiness", "discovery_current_contract", "host_secret_files"]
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
