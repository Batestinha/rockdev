import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { verifyWebRelease } from "./verify-web-release.mjs";
import {SHARED_APPROACHES_BUILD_KEY,SHARED_APPROACHES_IMAGE_LABEL,
  requireProductionSharedApproaches,validateSharedApproachesImageLabels} from './production-access-policy.mjs';
import { DRAWPILE_MODAL_BUILD_KEY, DRAWPILE_MODAL_IMAGE_LABEL,
  requireProductionDrawpileModal, validateWebImageLabels } from "./production-drawpile-policy.mjs";
import {
  MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES,
  parseReleaseEnvironment,
  releaseBuildImageKeys,
  validateDigestPinnedImage,
  validateBuildEnvironment,
  validateDrawpileUpstreamSource,
  validateProductionRepository,
} from "./release-build-contract.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const modalEnvironment = { [DRAWPILE_MODAL_BUILD_KEY]: "true",[SHARED_APPROACHES_BUILD_KEY]:'true' };
const modalJavascript = 'function dispatch(kind){switch(kind){case"APPROACH_CREATE":return {path:"/approaches",method:"POST"};}};'+ 'render("drawpile-workflow-modal", "drawpile-workflow-canvas");'+
  'const maps3d="/v2/rockdev/maps/3d/";fetch(maps3d+"configuration");'+
  'addEventListener("rockdev-map-3d-budget-changed",refresh);const limits=["budget_unverified","budget_limit"];'+
  'render("cesium-ion","google-maps","CESIUM_3D","GOOGLE_3D","DGT_2D");'+
  'render("/v2/rockdev/overlays", "efc0df03-936b-5a52-9b8b-61c983706de3", "rock-type-layer-status", "/v3/rockdev/access", "Draw approach");'+
  'render("Manual scanning selections", "/v2/rockdev/scanning/selections", "/v2/rockdev/scanning/sources");';

test('production rejects the retired approach editor in build inputs and image metadata',()=>{
  requireProductionSharedApproaches('true');validateSharedApproachesImageLabels({[SHARED_APPROACHES_IMAGE_LABEL]:'true'});
  for(const value of [undefined,null,'','false','TRUE','1',true]){
    assert.throws(()=>requireProductionSharedApproaches(value),/must be explicitly true/u);
    assert.throws(()=>validateSharedApproachesImageLabels({[SHARED_APPROACHES_IMAGE_LABEL]:value}),/shared_approaches_disabled_or_missing/u);
  }
});

test("production requires explicit embedded-editor build inputs and image metadata", () => {
  requireProductionDrawpileModal("true");
  validateWebImageLabels({ [DRAWPILE_MODAL_IMAGE_LABEL]: "true" });
  for (const value of [undefined, null, "", "false", "TRUE", "1", true]) {
    assert.throws(() => requireProductionDrawpileModal(value), /must be explicitly true/u);
    assert.throws(() => validateWebImageLabels({ [DRAWPILE_MODAL_IMAGE_LABEL]: value }),
      /web_image_drawpile_modal_disabled_or_missing/u);
  }
  assert.throws(() => validateWebImageLabels(null), /web_image_drawpile_modal_disabled_or_missing/u);
});

test("both image build paths bind embedded-editor metadata to their explicit build input", async () => {
  for (const filename of ["Dockerfile", "Dockerfile.application-release"]) {
    const dockerfile = await readFile(resolve(repositoryRoot, "ops/images", filename), "utf8");
    assert.doesNotMatch(dockerfile, /ARG VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED=/u);
    assert.match(dockerfile, /ARG VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED\n/u);
    assert.ok(dockerfile.includes(`${DRAWPILE_MODAL_IMAGE_LABEL}=\${VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED}`));
    assert.doesNotMatch(dockerfile,/ARG VITE_ROCKDEV_SHARED_APPROACHES_ENABLED=/u);
    assert.ok(dockerfile.includes(`${SHARED_APPROACHES_IMAGE_LABEL}=\${VITE_ROCKDEV_SHARED_APPROACHES_ENABLED}`));
    assert.ok(dockerfile.includes('node scripts/verify-web-release.mjs apps/rockdev-web/dist'));
  }
});

test("protected hosted web hotfix has the reviewed UI heap without changing the shared-host default", async () => {
  const dockerfile = await readFile(resolve(repositoryRoot, "ops/images/Dockerfile"), "utf8");
  const webStage = dockerfile.split("FROM build-source AS web-build\n")[1]?.split("\nFROM ")[0];
  assert.ok(webStage, "web build stage must exist");
  assert.match(webStage, /ARG ROCKDEV_WEB_BUILD_HEAP_MB=1280\n/u);
  assert.match(webStage, /case "\$ROCKDEV_WEB_BUILD_HEAP_MB" in 1280\|4096\)/u);
  assert.match(webStage, /export NODE_OPTIONS="--max-old-space-size=\$ROCKDEV_WEB_BUILD_HEAP_MB"/u);
  assert.match(webStage, /npm --workspace @topomare\/rockdev-contracts run build/u);
  assert.match(webStage, /npm --workspace @topomare\/rockdev-web-ui run build/u);
  assert.match(webStage, /npm --workspace @topomare\/rockdev-web run build/u);
  assert.match(webStage, /node scripts\/verify-web-release\.mjs apps\/rockdev-web\/dist/u);
  assert.equal(dockerfile.split("ROCKDEV_WEB_BUILD_HEAP_MB").length, 4);
  const workflow = await readFile(resolve(repositoryRoot, ".github/workflows/protected-rockdev-web-hotfix.yml"), "utf8");
  assert.match(workflow, /runs-on: ubuntu-24\.04/u);
  assert.match(workflow, /environment: protected-geospatial-builder/u);
  assert.match(workflow, /--target web/u);
  assert.match(workflow, /--build-arg "ROCKDEV_WEB_BUILD_HEAP_MB=4096"/u);
  for (const gate of ["npm run typecheck", "npm --workspace @topomare/rockdev-web test",
    "npm run test:release-policies", "npm run test:drawpile-browser"]) assert.ok(workflow.includes(gate));
  const uiWorkflow = await readFile(resolve(repositoryRoot, ".github/workflows/ui-qualification.yml"), "utf8");
  assert.match(uiWorkflow, /browser:[\s\S]*?NODE_OPTIONS: --max-old-space-size=4096/u);
});

test("offline web nginx validation covers every static upstream and restores exact runtime config", async () => {
  const [dockerfile, nginx] = await Promise.all([
    readFile(resolve(repositoryRoot, "ops/images/Dockerfile"), "utf8"),
    readFile(resolve(repositoryRoot, "ops/images/nginx.conf"), "utf8"),
  ]);
  const web = dockerfile.split("FROM ${ROCKDEV_NGINX_IMAGE} AS web\n")[1]?.split("\nFROM ")[0];
  assert.ok(web);
  const validation = web.slice(web.indexOf("RUN set -eu;"), web.indexOf("\nUSER 101:101"));
  assert.match(validation, /^RUN set -eu;[\s\S]*?nginx -t;[\s\S]*?mv \/tmp\/default.conf \/etc\/nginx\/conf.d\/default.conf$/u);
  const staticHosts = [...nginx.matchAll(/proxy_pass http:\/\/([a-z][a-z0-9-]*:\d+)/gu)].map(match=>match[1]);
  assert.deepEqual([...new Set(staticHosts)].sort(), ["api:3300", "map-acquisition:8080", "rockdev-explorer-api:3300"]);
  const directory = await mkdtemp(resolve(tmpdir(), "rockdev-nginx-validation-"));
  try {
    const runtime = resolve(directory, "runtime.conf"), saved = resolve(directory, "saved.conf"), observed = resolve(directory, "observed.conf");
    await writeFile(runtime, nginx);
    // Run the real Dockerfile copy/sed/restore block against a task-owned
    // directory. The fixture captures what nginx -t receives; hosted
    // image build independently executes the actual nginx binary.
    const script = validation.slice(4).replaceAll("/etc/nginx/conf.d/default.conf",runtime)
      .replaceAll("/tmp/default.conf",saved).replace("nginx -t;",'cp "'+runtime+'" "'+observed+'";');
    execFileSync("sh",["-c",script],{timeout:5000});
    const tested = await readFile(observed,"utf8");
    let expected=nginx;
    for(const host of staticHosts)expected=expected.replaceAll("http://"+host,"http://127.0.0.1:"+host.split(":")[1]);
    assert.equal(tested,expected);
    assert.match(tested,/proxy_pass http:\/\/\$ingestion_service\$request_uri;/u);
    assert.equal(await readFile(runtime,"utf8"),nginx);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("compiled web releases reject development mode and missing offline shell registration", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "rockdev-web-release-"));
  try {
    await mkdir(resolve(directory, "assets"));
    await writeFile(resolve(directory,"rockdev-build.json"),JSON.stringify({schemaVersion:1,sharedApproaches:true,authoredTrails:true}));
    await mkdir(resolve(directory,'drawpile-auth'));
    for(const name of ['index.html','handoff.js','style.css'])await writeFile(resolve(directory,'drawpile-auth',name),
      await readFile(resolve(repositoryRoot,'vendor/drawpile/release/drawpile-auth',name)));
    await writeFile(resolve(directory, "index.html"), '<script type="module" src="/assets/app.js"></script>');
    await writeFile(resolve(directory, "sw.js"), 'precacheAndRoute(["index.html"]);');
    const entry = resolve(directory, "assets/app.js");
    await writeFile(entry, 'navigator.serviceWorker.register("/sw.js");'+modalJavascript);
    assert.equal((await verifyWebRelease(directory,modalEnvironment)).drawpileModal, true);
    assert.equal((await verifyWebRelease(directory,modalEnvironment)).google3D, 'runtime');
    assert.equal((await verifyWebRelease(directory,modalEnvironment)).map3DContractVersion, 2);
    assert.equal((await verifyWebRelease(directory,modalEnvironment)).sharedApproaches,true);
    assert.equal((await verifyWebRelease(directory,modalEnvironment)).accessContractVersion,3);
    assert.equal((await verifyWebRelease(directory,modalEnvironment)).manualSelections,true);
    await writeFile(entry,'navigator.serviceWorker.register("/sw.js");'+modalJavascript.replace('case"APPROACH_CREATE"','case"DISABLED"'));
    await assert.rejects(verifyWebRelease(directory,modalEnvironment),/approach mutation dispatch/u);
    await writeFile(entry,'navigator.serviceWorker.register("/sw.js");'+modalJavascript.replace('/v3/rockdev/access','/v2/rockdev/access'));
    await assert.rejects(verifyWebRelease(directory,modalEnvironment),/approach mutation dispatch/u);
    for(const marker of ['/v2/rockdev/scanning/selections','/v2/rockdev/scanning/sources']){
      await writeFile(entry,'navigator.serviceWorker.register("/sw.js");'+modalJavascript.replace(marker,''));
      await assert.rejects(verifyWebRelease(directory,modalEnvironment),/persistent manual selections and modular source packages/u);
    }
    for(const marker of ['/v2/rockdev/maps/3d/','budget_unverified','budget_limit',
      'rockdev-map-3d-budget-changed','cesium-ion','google-maps','CESIUM_3D','GOOGLE_3D','DGT_2D']){
      await writeFile(entry,'navigator.serviceWorker.register("/sw.js");'+modalJavascript.replace(marker,''));
      await assert.rejects(verifyWebRelease(directory,modalEnvironment),/budget-gated combined 3D configuration/u);
    }
    await writeFile(entry,'navigator.serviceWorker.register("/sw.js");'+modalJavascript);
    await assert.rejects(verifyWebRelease(directory,{...modalEnvironment,[SHARED_APPROACHES_BUILD_KEY]:'false'}),/must be explicitly true/u);
    const handoff=resolve(directory,'drawpile-auth/handoff.js'),source=await readFile(handoff);
    await rm(handoff);await assert.rejects(verifyWebRelease(directory,modalEnvironment),/missing Drawpile login handoff asset/u);
    await writeFile(handoff,'stale handoff');await assert.rejects(verifyWebRelease(directory,modalEnvironment),/differs from reviewed source/u);
    await writeFile(handoff,source);
    await writeFile(resolve(directory,'sw.js'),'precacheAndRoute([{url:"drawpile-auth/index.html"},{url:"index.html"}]);');
    await assert.rejects(verifyWebRelease(directory,modalEnvironment),/must never be precached/u);
    await writeFile(resolve(directory,'sw.js'),'precacheAndRoute(["index.html"]);');
    await assert.rejects(verifyWebRelease(directory,{}), /must be explicitly true/u);
    await assert.rejects(verifyWebRelease(directory,{[DRAWPILE_MODAL_BUILD_KEY]:"false"}), /must be explicitly true/u);
    await writeFile(entry, 'navigator.serviceWorker.register("/sw.js");'+modalJavascript+
      'window.open("about:blank", "_blank");');
    await assert.rejects(verifyWebRelease(directory,modalEnvironment), /must not open Drawpile in a new browser tab/u);
    await writeFile(entry, 'navigator.serviceWorker.register("/sw.js");');
    await assert.rejects(verifyWebRelease(directory,modalEnvironment), /must retain the embedded Drawpile editor/u);
    await writeFile(entry, 'navigator.serviceWorker.register("/sw.js"); React.jsxDEV();');
    await assert.rejects(verifyWebRelease(directory,modalEnvironment), /compiled in development mode/u);
    await writeFile(entry, 'React.createElement("div");');
    await assert.rejects(verifyWebRelease(directory,modalEnvironment), /native application-shell registration/u);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('compiled release checks follow lazy modules and reject missing, orphaned or escaping modules',async()=>{
  const directory=await mkdtemp(resolve(tmpdir(),'rockdev-split-web-release-'));
  try{
    await mkdir(resolve(directory,'assets'));await mkdir(resolve(directory,'drawpile-auth'));
    for(const name of ['index.html','handoff.js','style.css'])await writeFile(resolve(directory,'drawpile-auth',name),
      await readFile(resolve(repositoryRoot,'vendor/drawpile/release/drawpile-auth',name)));
    await writeFile(resolve(directory,'index.html'),'<script type="module" src="/assets/app.js"></script>');
    await writeFile(resolve(directory,'rockdev-build.json'),JSON.stringify({schemaVersion:1,sharedApproaches:true,authoredTrails:true}));
    await writeFile(resolve(directory,'sw.js'),'precacheAndRoute(["index.html"]);');
    const entry=resolve(directory,'assets/app.js'),workflow=resolve(directory,'assets/workflow.js');
    await writeFile(entry,'navigator.serviceWorker.register("/sw.js");import("./workflow.js");');
    await writeFile(workflow,modalJavascript);
    assert.equal((await verifyWebRelease(directory,modalEnvironment)).moduleCount,2);
    await writeFile(entry,'navigator.serviceWorker.register("/sw.js");import("./workflow.js");WebAssembly.instantiate(bytes,{"./ferrostar_bg.js":bindings});');
    assert.equal((await verifyWebRelease(directory,modalEnvironment)).moduleCount,2);
    await writeFile(entry,'navigator.serviceWorker.register("/sw.js");new URL("workflow.js",import.meta.url);');
    assert.equal((await verifyWebRelease(directory,modalEnvironment)).moduleCount,2);
    await writeFile(entry,'navigator.serviceWorker.register("/sw.js");');
    await assert.rejects(verifyWebRelease(directory,modalEnvironment),/embedded Drawpile editor/u);
    await writeFile(entry,'navigator.serviceWorker.register("/sw.js");import("./workflow.js");');
    await rm(workflow);await assert.rejects(verifyWebRelease(directory,modalEnvironment),/ENOENT/u);
    await writeFile(workflow,modalJavascript+'React.jsxDEV();');
    await assert.rejects(verifyWebRelease(directory,modalEnvironment),/compiled in development mode/u);
    await writeFile(workflow,modalJavascript+'import("../../outside.js");');
    await assert.rejects(verifyWebRelease(directory,modalEnvironment),/escapes the assets directory/u);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("detailed terrestrial AOI manifests retain a bounded publication envelope", () => {
  assert.equal(MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES, 8 * 1024 * 1024);
});

test("build environments use strict single-line keys", () => {
  assert.deepEqual([...parseReleaseEnvironment("A=one\nB=two\n")], [["A", "one"], ["B", "two"]]);
  assert.deepEqual([...parseReleaseEnvironment("A=one\r\nB=two\r\n")], [["A", "one"], ["B", "two"]]);
  assert.throws(() => parseReleaseEnvironment("A=one\nA=two\n"), /duplicate key/u);
});

test("build image arguments are digest pinned", () => {
  const digest = "12".repeat(32);
  assert.equal(validateDigestPinnedImage("NODE", `node@sha256:${digest}`), "node");
  assert.throws(() => validateDigestPinnedImage("NODE", "node:22"), /not digest-pinned/u);
});

test("production accepts runtime Google configuration and validates other build inputs", () => {
  const environment = new Map([
    ...releaseBuildImageKeys.map(key => [key, `registry/image@sha256:${"12".repeat(32)}`]),
    ["ROCKDEV_SOURCE_COMMIT", "a".repeat(40)], ["ROCKDEV_SOURCE_TREE", "b".repeat(40)],
    ["VITE_DRAWPILE_EXTAUTH_GROUP", "rockdev-drawers"],
    ["VITE_ROCKDEV_MERGIN_URL", "https://rockdevmap.topomare.de/projects/topomare/rockdev-field-v3"],
    ["VITE_ROCKDEV_DRAWPILE_CLIENT_URL", "https://rockdevdraw.topomare.de"],
    ["VITE_ROCKDEV_OFFLINE_FIELD_ENABLED", "true"],
    ["VITE_ROCKDEV_SHARED_APPROACHES_ENABLED", "true"],
    ["VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED", "true"],
    ["VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE", "https://rockdb.topomare.de/review/{proposalId}"],
    ["VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE", "https://tiles.example/{z}/{x}/{y}"],
    ["VITE_ROCKDEV_MAP_TILE_ATTRIBUTION", "Map attribution"],
    ["VITE_ROCKDEV_MAP_PMTILES_URL", "https://rockdev.topomare.de/maps/portugal.pmtiles"],
    ["VITE_ROCKDEV_MAP_SOURCE_VERSION", "portugal-protomaps-2026-08-26"],
  ]);
  assert.doesNotThrow(() => validateBuildEnvironment(environment));
  for (const value of [undefined, "false", "yes"]) {
    const disabled = new Map(environment);
    if (value === undefined) disabled.delete(DRAWPILE_MODAL_BUILD_KEY);
    else disabled.set(DRAWPILE_MODAL_BUILD_KEY, value);
    assert.throws(() => validateBuildEnvironment(disabled), /must be explicitly true/u);
  }
  environment.set("VITE_ROCKDEV_SHARED_APPROACHES_ENABLED", "yes");
  assert.throws(() => validateBuildEnvironment(environment), /must be explicitly true/u);
  environment.set("VITE_ROCKDEV_SHARED_APPROACHES_ENABLED", "false");
  assert.throws(() => validateBuildEnvironment(environment), /must be explicitly true/u);
  environment.set("VITE_ROCKDEV_SHARED_APPROACHES_ENABLED", "true");
  environment.set("VITE_ROCKDEV_OFFLINE_FIELD_ENABLED", "disabled");
  assert.throws(() => validateBuildEnvironment(environment), /must be true or false/u);
});

test("the recorded release build-image set includes the geospatial tool boundary", () => {
  assert.deepEqual(releaseBuildImageKeys, [
    "ROCKDEV_NODE_IMAGE",
    "ROCKDEV_NGINX_IMAGE",
    "ROCKDEV_MERGIN_BACKEND_IMAGE",
    "ROCKDEV_MERGIN_FRONTEND_IMAGE",
    "ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE",
    "ROCKDEV_DRAWPILE_WASM_TOOLCHAIN_IMAGE",
    "ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE",
    "ROCKDEV_GEOSPATIAL_IMAGE",
  ]);
});

test("production build input rejects Compose builds and source mounts", () => {
  const input = {
    composeText: "services:\n  api:\n    image: example@sha256:digest\n",
    dockerfileText: "FROM ${NODE_IMAGE}\n",
    drawpileContainerfileText: "FROM ${DRAWPILE_IMAGE}\n",
    drawpileToolchainContainerfileText: "FROM ${TOOLCHAIN_IMAGE}\n",
  };
  assert.doesNotThrow(() => validateProductionRepository(input));
  assert.throws(() => validateProductionRepository({ ...input,
    composeText: `${input.composeText}    build: .\n` }), /contains a build/u);
});

test("release construction binds the complete current geospatial inventory", async () => {
  const [dockerfile, compose, releaseBuilder] = await Promise.all([
    readFile(resolve(repositoryRoot, "ops/images/Dockerfile"), "utf8"),
    readFile(resolve(repositoryRoot, "ops/production/compose.yaml"), "utf8"),
    readFile(resolve(repositoryRoot, "scripts/build-production-release.mjs"), "utf8"),
  ]);
  assert.match(dockerfile, /AS map-acquisition-v4\n/u);
  assert.match(dockerfile, /COPY --from=geospatial[^\n]+ \/ \/usr\/share\/nginx\/html\//u);
  assert.doesNotMatch(dockerfile, /AS map-acquisition(?:-v3)?\n/u);
  assert.doesNotMatch(compose, /ROCKDEV_MAP_IMAGERY_FILE_NAME|arrabida-/u);
  assert.match(releaseBuilder, /geospatial-runtime\.env/u);
  assert.match(releaseBuilder, /new geospatial releases require deployment schema 4/u);
  assert.doesNotMatch(releaseBuilder,
    /ROCKDEV_(?:DGT_ACQUISITION|SPATIAL_EPOCH|DISCOVERY)_ENABLED=/u);
  assert.match(releaseBuilder, /ROCKDEV_MIGRATION_TARGET=278_map_pack_v12_navigation\.sql/u);
  assert.doesNotMatch(releaseBuilder, /ROCKDEV_MAP_PACK_(?:V2|EXPECTED_IMAGERY|MINIMUM_ZOOM)|ROCKDEV_DETECTOR_(?:GENERATION|TUNING)_ENABLED/u);
  assert.match(releaseBuilder,
    /:\(exclude\)vendor\/drawpile\/upstream\/test\/tmp\/\.gitkeep/u);
});

test("topo worker can execute only the public completion wrappers", async () => {
  const migration = await readFile(resolve(repositoryRoot,
    "db/migrations/196_topo_worker_legacy_function_privileges.sql"), "utf8");
  for (const name of [
    "complete_drawpile_document_provision_legacy_evidence",
    "complete_drawpile_route_layer_legacy_evidence",
    "complete_drawpile_topo_contribution_legacy_evidence",
  ]) {
    assert.match(migration, new RegExp(
      `REVOKE ALL ON FUNCTION rockdev\\.${name}\\(`, "u"));
  }
  assert.match(migration, /FROM rockdev_drawpile_worker;/u);
});

test("geospatial Node targets retain and resolve workspace runtime packages", async () => {
  const dockerfile = (await readFile(resolve(repositoryRoot, "ops/images/Dockerfile"), "utf8"))
    .replace(/\r\n?/gu, "\n");
  assert.doesNotMatch(dockerfile, /AS detector-tuning-worker\n/u);
  for (const target of ["map-pack-worker", "terrain-detector-worker", "dgt-acquisition-agent"]) {
    const start = dockerfile.indexOf(` AS ${target}\n`);
    assert.notEqual(start, -1, `missing ${target} image target`);
    const remainder = dockerfile.slice(start);
    const nextStage = remainder.indexOf("\nFROM ");
    const stage = nextStage === -1 ? remainder : remainder.slice(0, nextStage);
    assert.match(stage, /COPY --link --from=production-files \/src\/packages packages/u,
      `${target} omits workspace runtime packages`);
    assert.match(stage,
      /RUN node --input-type=module -e 'await import\("@topomare\/rockdev-contracts"\)'/u,
      `${target} omits the workspace import smoke test`);
    if (target === "dgt-acquisition-agent") {
      assert.match(stage, /ARG ROCKDEV_SOURCE_COMMIT\nARG ROCKDEV_SOURCE_TREE\nLABEL org\.opencontainers\.image\.revision=\$\{ROCKDEV_SOURCE_COMMIT\}/u,
        "DGT image must replace inherited geospatial source provenance");
      assert.match(stage, /de\.topomare\.rockdev\.source-tree=\$\{ROCKDEV_SOURCE_TREE\}/u,
        "DGT image must bind its Rockdev source tree");
    }
  }
});

test("the vendored official Drawpile source and Rockdev overlay match their exact inventories",
  async () => {
    const identity = await validateDrawpileUpstreamSource(repositoryRoot);
    assert.equal(identity.upstreamTag, "2.3.0");
    assert.equal(identity.overlay.patchPath, "integration.patch");
  });
