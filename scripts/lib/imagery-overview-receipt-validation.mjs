const SOURCE_ID = "arrabida-ortofotos-2025";
const PARENT_SOURCE_VERSION = "dgt-ortofotos-2025-webp95-v1";
const OUTPUT_SOURCE_VERSION = "dgt-ortofotos-2025-webp95-z8-19-v2";
const PARENT_FILE_NAME = "arrabida-ortofotos-2025-v1.pmtiles";
const OUTPUT_FILE_NAME = "arrabida-ortofotos-2025-v2.pmtiles";
const RECEIPT_FILE_NAME = "arrabida-ortofotos-2025-v2.receipt.json";
const CATALOG_VERSION = "arrabida-dgt-ortofotos-lidar-trails-2026-09-02-v3";
const PARENT_CATALOG_VERSION =
  "arrabida-dgt-ortofotos-lidar-trails-2026-08-30-v2";
const POPULATED_ZOOMS = Object.freeze([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

function exactKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}

function sha256(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function positiveBoundedInteger(value, maximum) {
  return Number.isSafeInteger(value) && value > 0 && value <= maximum;
}

function bounds(value) {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite) &&
    value[0] >= -180 && value[0] <= 180 && value[2] >= -180 && value[2] <= 180 &&
    value[1] >= -90 && value[1] <= 90 && value[3] >= -90 && value[3] <= 90 &&
    value[0] < value[2] && value[1] < value[3];
}

function executable(value) {
  return exactKeys(value, ["sha256", "version"]) && sha256(value.sha256) &&
    typeof value.version === "string" && value.version.trim() === value.version &&
    value.version.length > 0 && value.version.length <= 240;
}

export function isValidImageryOverviewTransition(manifest) {
  const catalog = manifest?.catalog;
  const sources = catalog?.sources;
  const artifacts = manifest?.artifacts;
  const source = Array.isArray(sources)
    ? sources.find((candidate) => candidate?.sourceId === SOURCE_ID)
    : undefined;
  const artifact = Array.isArray(artifacts)
    ? artifacts.find((candidate) => candidate?.sourceId === SOURCE_ID)
    : undefined;
  const binding = manifest?.imageryDerivationReceipt;
  const receipt = binding?.receipt;
  const parent = receipt?.parent;
  const output = receipt?.output;
  const toolchain = receipt?.toolchain;
  const validation = receipt?.validation;
  const inventory = receipt?.zoomInventory;
  return manifest?.schemaVersion === 2 &&
    manifest.contract === "topomare.rockdev.geospatial-deployment.v2" &&
    catalog?.catalogVersion === CATALOG_VERSION &&
    manifest.previousCatalogVersion === PARENT_CATALOG_VERSION &&
    JSON.stringify(manifest.changedSourceIds) === JSON.stringify([SOURCE_ID]) &&
    source?.kind === "COMPOSITE_IMAGERY" && source.role === "IMAGERY_BASEMAP" &&
    source.sourceVersion === OUTPUT_SOURCE_VERSION &&
    source.minimumZoom === 8 && source.maximumZoom === 19 &&
    source.tileSize === 256 && source.format === "WEBP" &&
    source.online?.kind === "WMS_RASTER" &&
    source.online.minimumZoom === 14 && source.online.maximumZoom === 19 &&
    source.online.baseUrl === "https://cartografia.dgterritorio.gov.pt/wms/ortos2025" &&
    source.online.version === "1.1.1" && source.online.spatialReference === "EPSG:3857" &&
    source.online.layers === "Ortos2025-RGB" && source.online.styles === "" &&
    source.online.format === "image/jpeg" && source.online.tileSize === 256 &&
    artifact?.fileName === OUTPUT_FILE_NAME && artifact.sha256 === source.archiveSha256 &&
    artifact.byteSize === source.archiveByteSize &&
    exactKeys(binding, ["fileName", "sha256", "byteSize", "receipt"]) &&
    binding.fileName === RECEIPT_FILE_NAME && sha256(binding.sha256) &&
    positiveBoundedInteger(binding.byteSize, 1_048_576) && binding.byteSize >= 2 &&
    exactKeys(receipt, [
      "schemaVersion", "contract", "generatedAt", "parent", "output", "toolchain",
      "zoomInventory", "validation",
    ]) &&
    receipt.schemaVersion === 1 &&
    receipt.contract === "topomare.rockdev.imagery-overview-derivation.v1" &&
    typeof receipt.generatedAt === "string" && Number.isFinite(Date.parse(receipt.generatedAt)) &&
    exactKeys(parent, [
      "sourceReleaseId", "catalogVersion", "sourceId", "sourceVersion", "fileName",
      "byteSize", "sha256", "minimumZoom", "maximumZoom", "bounds",
    ]) &&
    typeof parent.sourceReleaseId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
      .test(parent.sourceReleaseId) &&
    parent.catalogVersion === manifest.previousCatalogVersion &&
    parent.sourceId === SOURCE_ID && parent.sourceVersion === PARENT_SOURCE_VERSION &&
    parent.fileName === PARENT_FILE_NAME && positiveBoundedInteger(parent.byteSize, 64 * 2 ** 30) &&
    sha256(parent.sha256) && parent.minimumZoom === 14 && parent.maximumZoom === 19 &&
    bounds(parent.bounds) &&
    exactKeys(output, [
      "sourceId", "sourceVersion", "fileName", "byteSize", "sha256", "minimumZoom",
      "maximumZoom", "bounds",
    ]) &&
    output.sourceId === SOURCE_ID && output.sourceVersion === OUTPUT_SOURCE_VERSION &&
    output.fileName === OUTPUT_FILE_NAME && output.byteSize === artifact.byteSize &&
    output.sha256 === artifact.sha256 && output.minimumZoom === 8 && output.maximumZoom === 19 &&
    bounds(output.bounds) && JSON.stringify(output.bounds) === JSON.stringify(parent.bounds) &&
    exactKeys(toolchain, ["builderImage", "node", "gdaladdo", "pmtiles"]) &&
    typeof toolchain.builderImage === "string" &&
    /^[^\s@]+@sha256:[a-f0-9]{64}$/u.test(toolchain.builderImage) &&
    typeof toolchain.node === "string" && /^v22\./u.test(toolchain.node) &&
    executable(toolchain.gdaladdo) && executable(toolchain.pmtiles) &&
    Array.isArray(inventory) && inventory.length === POPULATED_ZOOMS.length &&
    inventory.every((item, index) => exactKeys(item, ["zoom", "tileCount", "tileBytes"]) &&
      item.zoom === POPULATED_ZOOMS[index] &&
      positiveBoundedInteger(item.tileCount, 2_000_000) &&
      positiveBoundedInteger(item.tileBytes, 64 * 2 ** 30)) &&
    exactKeys(validation, [
      "inputDigestAndHeaderVerified", "boundsUnchanged", "highZoomCoordinatesIdentical",
      "highZoomPayloadsByteIdentical", "populatedZooms", "lowerZoomWebpSamples",
    ]) &&
    validation.inputDigestAndHeaderVerified === true && validation.boundsUnchanged === true &&
    validation.highZoomCoordinatesIdentical === true &&
    validation.highZoomPayloadsByteIdentical === true &&
    JSON.stringify(validation.populatedZooms) === JSON.stringify(POPULATED_ZOOMS) &&
    Number.isSafeInteger(validation.lowerZoomWebpSamples) &&
    validation.lowerZoomWebpSamples >= 6 && validation.lowerZoomWebpSamples <= 64;
}
