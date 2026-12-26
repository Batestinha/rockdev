import assert from "node:assert/strict";
import test from "node:test";
import {validateImageReference, validateLocalImageBindings} from "./validate-deployment.mjs";

test("actual installed signed role references and accepted reader candidates retain exact role binding", () => {
  // Digest and repository are the retained non-secret OCI identities from the
  // installed 9dae012b release and independently qualified reader candidate.
  const prior = {
  "ROCKDEV_API_IMAGE": "169.254.74.1:5055/topomare/unattended-20261128-rockdev-api@sha256:eb73885aadacbd73916f8dc953fa5e1b4702b2a77bf7ee4c7571e761e9195087",
  "ROCKDEV_DGT_ACQUISITION_AGENT_IMAGE": "169.254.74.1:5055/topomare/rockdev-lifecycle-20261014-rockdev-dgt-acquisition-agent@sha256:0a0f76ab05498fdc7b7cd08ae4831bd8819c11ef39267f26a5f2dc4fa57cb03b",
  "ROCKDEV_DRAWPILE_COMMAND_AGENT_IMAGE": "169.254.74.1:5055/topomare/roped-20261111-rockdev-drawpile-command-agent@sha256:51eb67d95e359f748fc13a1f12fb7943ba6d823e2a7d748efc4098c74f52538b",
  "ROCKDEV_DRAWPILE_EXPORT_WORKER_IMAGE": "169.254.74.1:5055/topomare/rocksuite-release-b-20261119-rockdev-drawpile-export-worker@sha256:a16ddffc23994bf1543de6f4faf4307562f62d759e56346b39e117e070ca460b",
  "ROCKDEV_DRAWPILE_SERVER_IMAGE": "169.254.74.1:5055/topomare/rx-ownership-20261106-native-poll-server@sha256:5d308b0ce587f39607cf7bed28adfa21a32498e0c57662e24abadca43cb61b79",
  "ROCKDEV_DRAWPILE_WEB_IMAGE": "169.254.74.1:5055/topomare/boulder-numbering-20261024-wasm-drawpile-web@sha256:b875b1cff5c429cbfaf82c9dbc63c814172cd5302f255c084df64a4234195737",
  "ROCKDEV_DRAWPILE_WORKER_IMAGE": "169.254.74.1:5055/topomare/roped-20261111-rockdev-drawpile-outbox-worker@sha256:ef90b68d183fd6816bbc0eeaa6a1b2ac36fe5b717a8baf2e3cded0b5f7e8bf69",
  "ROCKDEV_MAP_ACQUISITION_IMAGE": "169.254.74.1:5055/topomare/rockdev-via-ferrata-20261015-map-acquisition@sha256:4dd3da9fa78bb67f6ffee01d9005e72020674e2f17bfdd447f5bc1e2e986beb9",
  "ROCKDEV_MAP_PACK_WORKER_IMAGE": "169.254.74.1:5055/topomare/roped-20261111-rockdev-map-pack-worker@sha256:d49f95b5ede263d730afe28130b088c83420199a2bbbb15f0f6ddbbbd4a48793",
  "ROCKDEV_MEDIA_GATEWAY_IMAGE": "169.254.74.1:5055/topomare/roped-20261111-rockdev-media-gateway@sha256:91381cc74b1fc1063390db66cebaef776edf0080231c738bcfb1974353aa30a7",
  "ROCKDEV_MEDIA_RETENTION_IMAGE": "169.254.74.1:5055/topomare/roped-20261111-rockdev-media-retention-worker@sha256:b3b46045eedbacababab8bf695af024e9b3c031201d414dc10983781e2f54b94",
  "ROCKDEV_MERGIN_ATTACHMENT_IMAGE": "169.254.74.1:5055/topomare/roped-20261111-rockdev-mergin-attachment-worker@sha256:710919c6f31d749be6e1ff944bde372deaff56d91a292f069d260afed2ed8e02",
  "ROCKDEV_MERGIN_INTAKE_IMAGE": "169.254.74.1:5055/topomare/roped-20261111-rockdev-mergin-intake-worker@sha256:b90170a5718f1c4407b7bd86b92c4d291790eea031f9a7ba57bceb9a0c6fb039",
  "ROCKDEV_MERGIN_OFFLINE_PUBLISHER_IMAGE": "169.254.74.1:5055/topomare/roped-20261111-rockdev-mergin-offline-publisher@sha256:b7ce6245655ec1560d7e1d28fea12cdb343fc5abb1a94342075856e1ef7f8e82",
  "ROCKDEV_MERGIN_POSTGRES_IMAGE": "docker.io/library/postgres@sha256:90da0743e4ed7939b08e2945e0451401b4d7abd792530c7d3cc2da82ed534f08",
  "ROCKDEV_MERGIN_REDIS_IMAGE": "docker.io/library/redis@sha256:3a2bd6da7a0ad2a1786539c1d340ff9bd8ba6c3214f41d585e29a905e0281909",
  "ROCKDEV_MERGIN_SERVER_IMAGE": "ghcr.io/batestinha/rockdev-mergin-server@sha256:7429e7efbf98439feab1663fcb1327921366261e2c84b396d0578f40b1e7fcb5",
  "ROCKDEV_MERGIN_WEB_IMAGE": "ghcr.io/batestinha/rockdev-mergin-web@sha256:c7ede18964c303670793586f3e2c675b870b57b09e51225b46068773927d5542",
  "ROCKDEV_NAVIGATION_IMAGE": "169.254.74.1:5055/topomare/outdoor-navigation-rockdev-navigation-image@sha256:2a7f6b372128150d62302732ae90b4bdf35bf4f1607e3b3328e47b8f65ef95f2",
  "ROCKDEV_OPERATOR_IMAGE": "169.254.74.1:5055/topomare/record-panels-20261120-rockdev-operator@sha256:01e10b32f2f54cdceaf4a604426737411ab056cc08da9eb2451aca182bb48097",
  "ROCKDEV_POSTGRES_IMAGE": "docker.io/postgis/postgis@sha256:08f4b1e1f4a571008c60272ceb9e0d1f9f8f643792d006b74a35b1bec44c2218",
  "ROCKDEV_RECORDING_PROVIDER_IMAGE": "ghcr.io/batestinha/rockdev-recording-provider@sha256:94622b24a60f97d083a2bb666c36c0b3673b10539ea11369926a23c252045913",
  "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE": "169.254.74.1:5055/topomare/rocksuite-climb-release-20261114-1208-preparation-rd-terrain@sha256:aef49a764a0158735c24e30ed6c9cd1d35b1400459a49fe9a3f533debfe3da64",
  "ROCKDEV_WEB_IMAGE": "169.254.74.1:5055/topomare/unattended-20261128-rockdev-web@sha256:ff9ccec18fa5b062ba7fc43f3503a6f009a6f716cb01a50717c39bc2de38d537"
};
  const candidate = {...prior, ...{
  "ROCKDEV_API_IMAGE": "169.254.74.1:5055/topomare/unattended-20261128-rockdev-api@sha256:01020817cdaab762591ef8b0fd7d22d82727281236b9c89574e71cd2dd0685fb",
  "ROCKDEV_WEB_IMAGE": "169.254.74.1:5055/topomare/unattended-20261128-rockdev-web@sha256:309edf86f1d4311b7c03460ecc7a14ab49bcf54c3e8f8fc273f279fb842478b9",
  "ROCKDEV_DRAWPILE_EXPORT_WORKER_IMAGE": "169.254.74.1:5055/topomare/rocksuite-release-b-20261119-rockdev-drawpile-export-worker@sha256:4951b19853038aeb80562e15f7d9d22061113b469269cd65a6562ade5f0ec10b"
}};
  for (const roleImages of [prior, candidate]) {
    const input = new Map(Object.entries(roleImages));
    for (const [key, reference] of input) {
      assert.equal(validateImageReference(reference, key), reference);
    }
    const model = {services: {api: {image:roleImages.ROCKDEV_API_IMAGE},
      web: {image:roleImages.ROCKDEV_WEB_IMAGE},
      "drawpile-export-worker": {image:roleImages.ROCKDEV_DRAWPILE_EXPORT_WORKER_IMAGE}, "drawing-revision-producer": {image:roleImages.ROCKDEV_DRAWPILE_EXPORT_WORKER_IMAGE}, "drawpile-outbox-worker": {image:roleImages.ROCKDEV_DRAWPILE_WORKER_IMAGE}
    }};
    assert.doesNotThrow(() => validateLocalImageBindings(model, input));
    assert.throws(() => validateLocalImageBindings({services:{api:{image:roleImages.ROCKDEV_WEB_IMAGE}}},input),
      /image_not_digest_pinned:api.image/u);
    assert.throws(() => validateLocalImageBindings({services:{api:{image:"ghcr.io/batestinha/rockdev-api@sha256:"+"a".repeat(64)}}},input),
      /local_image_role_binding_invalid:api/u);
    const wrongDigest = roleImages.ROCKDEV_API_IMAGE.replace(/@sha256:[a-f0-9]{64}$/u,"@sha256:"+"a".repeat(64));
    assert.throws(() => validateLocalImageBindings({services:{api:{image:wrongDigest}}},input),
      /local_image_role_binding_invalid:api/u);
  }
  assert.throws(() => validateImageReference(candidate.ROCKDEV_API_IMAGE, "__proto__"), /image_not_digest_pinned/u);
  const image = candidate.ROCKDEV_API_IMAGE;
  for (const reference of [
    image.replace("169.254.74.1:5055","169.254.74.2:5055"),
    image.replace("169.254.74.1:5055","169.254.74.1:5056"),
    image.replace("/topomare/","/other/"), image.replace("/topomare/","/topomare/foreign/"),
    image.replace("-rockdev-api@", "-rockdev-web@"),
    image.replace("-rockdev-api@", "-rockdb-api@"),
    image.replace("@sha256:",":latest@sha256:"), image.split("@",1)[0]+":latest",
  ]) {
    assert.throws(() => validateImageReference(reference, "ROCKDEV_API_IMAGE"), /image_not_digest_pinned/u);
  }
  assert.throws(() => validateImageReference(prior.ROCKDEV_DRAWPILE_SERVER_IMAGE,"ROCKDEV_DRAWPILE_WEB_IMAGE"), /image_not_digest_pinned/u);
  assert.throws(() => validateImageReference(prior.ROCKDEV_DRAWPILE_WEB_IMAGE,"ROCKDEV_DRAWPILE_SERVER_IMAGE"), /image_not_digest_pinned/u);

});


test("actual reviewed 419/420/421 migration targets retain the offline compatibility flag", async () => {
  const {readFile} = await import("node:fs/promises");
  const {parseEnvironment,validateReleaseEnvironment}=await import("./validate-deployment.mjs");
  const env=parseEnvironment(await readFile(new URL("./release.env.example",import.meta.url),"utf8"));
  env.set("ROCKDEV_OFFLINE_SYNC_V9_ENABLED","true");
  for(const target of ["419_owner_bound_unnamed_topo_lines.sql","420_discovery_import_evidence_object_index.sql","421_source_topo_import_photo_index.sql","422_native_topo_v2_presentation.sql","423_regional_scanner_binding.sql","424_leads.sql","425_progressive_exploration.sql","426_lead_confirmation.sql","427_detection_schedule.sql","428_detection_context.sql","429_regional_learning.sql"]){
    env.set("ROCKDEV_MIGRATION_TARGET",target);
    await readFile(new URL("../../db/migrations/"+target,import.meta.url));
    assert.doesNotThrow(()=>validateReleaseEnvironment(env,{allowExample:true}));
  }
  env.set("ROCKDEV_MIGRATION_TARGET","421_unreviewed.sql");
  assert.throws(()=>validateReleaseEnvironment(env,{allowExample:true}),/migration_target_invalid/u);
  env.set("ROCKDEV_MIGRATION_TARGET","194_geology_frozen_membership_guard.sql");
  assert.throws(()=>validateReleaseEnvironment(env,{allowExample:true}),/migration_target_offline_sync_flag_mismatch/u);
});

test("read-only two token modes and mount authority are narrowly scoped",async()=>{
  const {validHostSecretMode}=await import("./validate-deployment.mjs");
  for(const [name,filename,key] of [
    ["rockdb_projection_token","rockdb-projection-token","ROCKDEV_PROJECTION_TOKEN_FILE"],
    ["reviewed_delivery_token","reviewed-delivery-token","ROCKDEV_REVIEWED_DELIVERY_TOKEN_FILE"],
  ]){
    const model={services:{api:{secrets:[{source:name,target:filename,uid:"62004",gid:"62004",mode:384}],
      environment:{[key]:"/run/secrets/"+filename}},worker:{secrets:[]}}};
    const path="node/"+filename;
    const stat={mode:0o400,nlink:1};
    assert.equal(validHostSecretMode(name,path,stat,model),true);
    assert.equal(validHostSecretMode(name,path,{...stat,mode:0o600},model),true);
    for(const mode of [0o440,0o644,0o444,0o200,0o1400])assert.equal(validHostSecretMode(name,path,{...stat,mode},model),false);
    assert.equal(validHostSecretMode(name,path,{...stat,nlink:2},model),false);
    assert.equal(validHostSecretMode(name,"node/foreign",stat,model),false);
    assert.equal(validHostSecretMode("other_secret",path,stat,model),false);
    const shared=structuredClone(model);shared.services.worker.secrets=[{source:name}];
    assert.equal(validHostSecretMode(name,path,stat,shared),false);
    const wrong=structuredClone(model);wrong.services.api.environment[key]="/run/secrets/wrong";
    assert.equal(validHostSecretMode(name,path,stat,wrong),false);
  }
});
