import {retireLocalMapRasters,retireHumanTerrainMaps} from "./retire-local-map-rasters.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { geospatialRuntimeBindings } from "./build-production-release.mjs";
import {
  EXPECTED_ARTIFACTS,
  parsePublicationArguments,
  validateReleaseBuildImages,
  validateGeospatialAcquisitionInventory,
  artifactSourceIdentity,
} from "./publish-production-release.mjs";

const HASH = "a".repeat(64);

test("a repaired image keeps its own source instead of relabeling retained artifacts", () => {
  const original = { commit: "a".repeat(40), tree: "b".repeat(40) };
  const repaired = { commit: "c".repeat(40), tree: "d".repeat(40) };
  assert.deepEqual(artifactSourceIdentity({ source: original }, {}), original);
  assert.deepEqual(artifactSourceIdentity({ source: original }, { source: repaired }), repaired);
  assert.throws(() => artifactSourceIdentity({ source: original }, { source: { ...repaired, tree: "wrong" } }));
  assert.throws(() => artifactSourceIdentity({ source: original }, { source: { ...repaired, unchecked: true } }));
});

test("publication accepts the retained pinned runtime toolchain and rejects unrelated repositories", () => {
  const repositories = {
    ROCKDEV_NODE_IMAGE: "node", ROCKDEV_NGINX_IMAGE: "nginxinc/nginx-unprivileged",
    ROCKDEV_MERGIN_BACKEND_IMAGE: "lutraconsulting/merginmaps-backend",
    ROCKDEV_MERGIN_FRONTEND_IMAGE: "lutraconsulting/merginmaps-frontend",
    ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE: "ghcr.io/batestinha/rockdev-drawpile-build-toolchain",
    ROCKDEV_DRAWPILE_WASM_TOOLCHAIN_IMAGE: "ghcr.io/batestinha/rockdev-drawpile-wasm-toolchain",
    ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE: "ghcr.io/batestinha/rockdev-drawpile-runtime",
    ROCKDEV_GEOSPATIAL_IMAGE: "ghcr.io/batestinha/rockdev-terrain-detector-worker",
  };
  const images = Object.fromEntries(Object.entries(repositories).map(([key, value]) => [key, `${value}@sha256:${HASH}`]));
  validateReleaseBuildImages(images);
  assert.throws(() => validateReleaseBuildImages({ ...images, ROCKDEV_NGINX_IMAGE: `unreviewed/nginx@sha256:${HASH}` }), /approved build repositories/u);
  assert.throws(() => validateReleaseBuildImages({ ...images, ROCKDEV_GEOSPATIAL_IMAGE: "ghcr.io/batestinha/rockdev-terrain-detector-worker:latest" }), /digest/u);
});

test("publication can explicitly bind a retained absolute source checkout", () => {
  const base = process.platform === "win32" ? "C:/reviewed" : "/reviewed";
  const args = ["--inventory", `${base}/inventory.json`, "--receipts", `${base}/receipts`, "--source-root", base];
  assert.ok(parsePublicationArguments(args).sourceRoot.endsWith("reviewed"));
  assert.throws(() => parsePublicationArguments([...args.slice(0, 5), "relative"]), /absolute/u);
  assert.throws(() => parsePublicationArguments([...args, "--unchecked", "true"]), /usage/u);
});
const ARTIFACTS = [
  ["portugal-vector","portugal.pmtiles"],
  ["portugal-trails","national-trails.pmtiles"],
  ["portugal-copernicus-dsm","national-dsm.pmtiles"],
  ["portugal-geographic-annotations","national-annotations.pmtiles"],
];

function artifactInventory(entries) {
  return entries.map(([sourceId, fileName], index) => ({
    sourceId,
    fileName,
    sha256: String((index % 9) + 1).repeat(64),
    byteSize: index + 1,
  }));
}

function imagery() {return {sourceId:"ortofotos",delivery:"ONLINE_WMS"};}

function inventory(entries = ARTIFACTS) {
  const artifacts = artifactInventory(entries);
  const sorted = [...artifacts].sort((a, b) => a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0);
  return {
    geospatialAcquisition: {
      schemaVersion: 4,
      manifestSha256: HASH,
      manifestSizeBytes: 1024,
      catalogVersion: "catalog-v4",
      artifacts,
      inventorySha256: createHash("sha256").update(sorted.map(artifact => `${artifact.sha256}  ./${artifact.fileName}\n`).join("")).digest("hex"),
      imagery: imagery(),
      terrainRender: {
        sourceId: "portugal-copernicus-dsm",
        fileName: entries.find(([sourceId]) => sourceId === "portugal-copernicus-dsm")?.[1],
      },
    },
  };
}

test("production publication has one discovery worker and the DGT acquisition worker", () => {
  assert.equal(EXPECTED_ARTIFACTS.length, 21);
  assert.deepEqual(
    EXPECTED_ARTIFACTS.slice(7, 10).map(([role]) => role),
    ["terrain-detector-worker", "dgt-acquisition-agent", "operator"],
  );
  assert.ok(EXPECTED_ARTIFACTS.every(([role]) => role !== "detector-tuning-worker"));
});

test("publisher accepts national artifacts and rejects retired regional archives", () => {
  assert.doesNotThrow(()=>validateGeospatialAcquisitionInventory(inventory()));
  assert.throws(()=>validateGeospatialAcquisitionInventory(inventory([...ARTIFACTS,["arrabida-lidar-dem","old.pmtiles"]])),/regional map archives are retired/u);
});

test("builder binds national terrain and online orthophotos without regional archives",async()=>{
  const historical=JSON.parse(await readFile(new URL("../ops/production/test-fixtures/discovery-geospatial.json",import.meta.url),"utf8"));
  assert.throws(()=>geospatialRuntimeBindings(historical),/shared online mosaic/u);
  const manifest=retireLocalMapRasters(historical).manifest,bindings=geospatialRuntimeBindings(manifest);
  assert.deepEqual(bindings.imagery,{sourceId:"ortofotos",delivery:"ONLINE_WMS"});
  const terrain=manifest.artifacts.find(a=>a.sourceId==="portugal-copernicus-dsm");
  terrain.fileName="national-terrain-future.pmtiles";
  assert.throws(()=>geospatialRuntimeBindings(manifest),/runtime binding differs/u);
  manifest.catalog.sources.find(s=>s.sourceId===terrain.sourceId).archiveUrl=`${manifest.publicMapOrigin}/maps/${terrain.fileName}`;
  assert.equal(geospatialRuntimeBindings(manifest).terrainRender.fileName,terrain.fileName);
});

test("publisher rejects missing and mismatched national runtime bindings",()=>{
  const missing=inventory();delete missing.geospatialAcquisition.imagery;
  assert.throws(()=>validateGeospatialAcquisitionInventory(missing),/inventory keys/u);
  const wrong=inventory();wrong.geospatialAcquisition.terrainRender.fileName="wrong.pmtiles";
  assert.throws(()=>validateGeospatialAcquisitionInventory(wrong),/terrain render runtime binding/u);
});

test("terrain-free publications keep imagery and vectors without a rendered DSM",async()=>{
  const historical=JSON.parse(await readFile(new URL("../ops/production/test-fixtures/discovery-geospatial.json",import.meta.url),"utf8"));
  const manifest=retireHumanTerrainMaps(retireLocalMapRasters(historical).manifest).manifest;
  assert.deepEqual(geospatialRuntimeBindings(manifest),{imagery:imagery(),terrainRender:null});
  const v5=inventory(ARTIFACTS.filter(([id])=>id!=='portugal-copernicus-dsm'));
  v5.geospatialAcquisition.schemaVersion=5;v5.geospatialAcquisition.terrainRender=null;
  assert.doesNotThrow(()=>validateGeospatialAcquisitionInventory(v5));
  v5.geospatialAcquisition.terrainRender={sourceId:'portugal-copernicus-dsm',fileName:'old.pmtiles'};
  assert.throws(()=>validateGeospatialAcquisitionInventory(v5),/retires all human terrain/u);
});

test('mainland display archives require paired, digest-bound, non-analytical runtime assets',async()=>{
  const historical=JSON.parse(await readFile(new URL('../ops/production/test-fixtures/discovery-geospatial.json',import.meta.url),'utf8'));
  const manifest=retireHumanTerrainMaps(retireLocalMapRasters(historical).manifest).manifest;
  for(const [suffix,kind] of [['terrain','RASTER_DEM_PMTILES'],['contours','VECTOR_PMTILES']]){
    const sourceId='dgt-mainland-topographic-'+suffix,fileName=suffix+'-fixture.pmtiles',sha256='a'.repeat(64),byteSize=123;
    manifest.artifacts.push({sourceId,artifactId:sourceId,fileName,sha256,byteSize});
    manifest.catalog.sources.push({sourceId,kind,role:suffix==='terrain'?'LIDAR_DEM':'LIDAR_CONTOURS',terrainPurpose:'VISUALIZATION',
      nativeResolutionMetres:10,minimumZoom:0,maximumZoom:14,sourceLayer:'contours',rights:{analysisAllowed:false},
      derivation:{algorithm:'DGT_MDT10_MAINLAND_DISPLAY_V1'},archiveUrl:manifest.publicMapOrigin+'/maps/'+fileName,archiveSha256:sha256,archiveByteSize:byteSize});
  }
  assert.deepEqual(geospatialRuntimeBindings(manifest),{imagery:imagery(),terrainRender:null});
  const terrain=manifest.catalog.sources.find(source=>source.sourceId==='dgt-mainland-topographic-terrain');
  for(const patch of [{terrainPurpose:'BOTH'},{archiveSha256:'b'.repeat(64)},{rights:{analysisAllowed:true}},{maximumZoom:15}]){
    const changed=structuredClone(manifest);Object.assign(changed.catalog.sources.find(source=>source.sourceId===terrain.sourceId),patch);
    assert.throws(()=>geospatialRuntimeBindings(changed),/mainland display/);
  }
  manifest.catalog.sources=manifest.catalog.sources.filter(source=>source.sourceId!=='dgt-mainland-topographic-contours');
  assert.throws(()=>geospatialRuntimeBindings(manifest),/mainland display/);
});

test("new publications reject retired geospatial inventories", () => {
  for (const schemaVersion of [undefined, 1, 2, 3]) {
    const retired = inventory();
    if (schemaVersion === undefined) delete retired.geospatialAcquisition.schemaVersion;
    else retired.geospatialAcquisition.schemaVersion = schemaVersion;
    assert.throws(() => validateGeospatialAcquisitionInventory(retired), /require inventory schema 4/u);
  }
});

test("national publication binds every artifact and rejects ambiguous source identities", () => {
  const changed = inventory();
  changed.geospatialAcquisition.artifacts[0].sha256 = "f".repeat(64);
  assert.throws(() => validateGeospatialAcquisitionInventory(changed), /inventory digest differs/u);
  assert.throws(() => validateGeospatialAcquisitionInventory(inventory([...ARTIFACTS, ARTIFACTS[0]])), /bounded and unique/u);
  const invalid = inventory();
  invalid.geospatialAcquisition.artifacts[0].sourceId = 17;
  assert.throws(() => validateGeospatialAcquisitionInventory(invalid), /artifact 17 is invalid/u);
});
