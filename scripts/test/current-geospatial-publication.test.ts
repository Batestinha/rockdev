import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RockdevGeospatialDeploymentV3Schema } from "@topomare/rockdev-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACQUISITION_RANGE_BYTES, publishGeospatialMapData, reusableArtifactSourceIds }
  from "../publish-geospatial-map-data.js";

const template = RockdevGeospatialDeploymentV3Schema.parse(JSON.parse(await readFile(
  new URL("../tests/current-geospatial-fixture.json", import.meta.url), "utf8")));
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function fixture(largeImagery = false) {
  const manifest = structuredClone(template);
  const files = new Map<string, Buffer>();
  for (const artifact of manifest.artifacts) {
    const bytes = largeImagery && artifact.artifactId === "arrabida-ortofotos-2025"
      ? Buffer.alloc(ACQUISITION_RANGE_BYTES + 137, 0x5a) : Buffer.from(artifact.artifactId);
    files.set(artifact.fileName, bytes);
    artifact.sha256 = createHash("sha256").update(bytes).digest("hex");
    artifact.byteSize = bytes.length;
    const binding = manifest.catalog.sources.find(source => source.sourceId === artifact.sourceId)
      ?? manifest.catalog.trailRoutingGraph;
    if (!binding || !("archiveSha256" in binding)) throw new Error("missing fixture binding");
    binding.archiveSha256 = artifact.sha256;
    binding.archiveByteSize = bytes.length;
    for (const receipt of manifest.derivationReceipts) for (const output of receipt.outputs) {
      if (output.artifactId === artifact.artifactId) output.sha256 = artifact.sha256;
    }
  }
  RockdevGeospatialDeploymentV3Schema.parse(manifest);
  const current = { ...structuredClone(manifest.catalog), catalogVersion: manifest.previousCatalogVersion };
  const root = await mkdtemp(join(tmpdir(), "rockdev-current-geospatial-"));
  roots.push(root);
  await writeFile(join(root, "catalog.json"), JSON.stringify(current));
  for (const artifact of manifest.artifacts) if (!manifest.changedArtifactIds.includes(artifact.artifactId)) {
    await writeFile(join(root, artifact.fileName), files.get(artifact.fileName)!, { mode: 0o644 });
  }
  return { root, current, manifest, files };
}

describe("current geospatial publication", () => {
  it("refuses retired writers before touching the current catalog", async () => {
    const { root, current, manifest } = await fixture();
    for (const schemaVersion of [1, 2]) {
      await expect(publishGeospatialMapData({ ...manifest, schemaVersion } as never, root)).rejects.toThrow();
    }
    expect(JSON.parse(await readFile(join(root, "catalog.json"), "utf8"))).toEqual(current);
  });

  it("reuses unchanged bindings and downloads changed artifacts with bounded ranges and retries", async () => {
    const { root, manifest, files } = await fixture(true);
    const unchanged = manifest.artifacts.filter(artifact => !manifest.changedArtifactIds.includes(artifact.artifactId));
    expect(await reusableArtifactSourceIds(manifest, root)).toEqual(new Set(unchanged.map(artifact => artifact.sourceId)));
    const requests: { fileName: string; range: string }[] = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const fileName = new URL(String(url)).pathname.split("/").at(-1)!;
      const range = new Headers(init?.headers).get("range")!;
      requests.push({ fileName, range });
      if (requests.length === 1) throw new TypeError("terminated");
      const match = /^bytes=(\d+)-(\d+)$/u.exec(range);
      if (!match) throw new Error("missing range");
      const bytes = files.get(fileName)!;
      const start = Number(match[1]), end = Number(match[2]);
      const body = new Uint8Array(bytes.subarray(start, end + 1));
      return new Response(body, { status: 206, headers: {
        "content-length": String(body.length), "content-range": `bytes ${start}-${end}/${bytes.length}`,
      } });
    });
    await publishGeospatialMapData(manifest, root);
    const imagery = manifest.artifacts.find(artifact => artifact.sourceId === "arrabida-ortofotos-2025")!;
    expect(requests.filter(request => request.fileName === imagery.fileName).map(request => request.range)).toEqual([
      `bytes=0-${ACQUISITION_RANGE_BYTES - 1}`, `bytes=0-${ACQUISITION_RANGE_BYTES - 1}`,
      `bytes=${ACQUISITION_RANGE_BYTES}-${imagery.byteSize - 1}`,
    ]);
    expect(new Set(requests.map(request => request.fileName))).toEqual(new Set(manifest.artifacts
      .filter(artifact => manifest.changedArtifactIds.includes(artifact.artifactId)).map(artifact => artifact.fileName)));
    for (const artifact of manifest.artifacts) {
      expect(createHash("sha256").update(await readFile(join(root, artifact.fileName))).digest("hex"))
        .toBe(artifact.sha256);
    }
    expect(JSON.parse(await readFile(join(root, "catalog.json"), "utf8"))).toEqual(manifest.catalog);
  });

  it("rejects unsafe or altered immutable artifacts and preserves the previous catalog", async () => {
    const { root, manifest, current } = await fixture();
    const artifact = manifest.artifacts[0]!;
    await writeFile(join(root, artifact.fileName), Buffer.alloc(artifact.byteSize, 0x78));
    await chmod(join(root, artifact.fileName), 0o666);
    expect(await reusableArtifactSourceIds(manifest, root)).toEqual(new Set());
    await expect(publishGeospatialMapData(manifest, root)).rejects.toThrow(/different immutable content/u);
    expect(JSON.parse(await readFile(join(root, "catalog.json"), "utf8"))).toEqual(current);
  });
});

it("accepts a current catalog without geology and still requires bound terrain", () => {
  const manifest = structuredClone(template), id = "arrabida-lneg-cgp50k-38b";
  manifest.catalog.sources = manifest.catalog.sources.filter(source => source.sourceId !== id);
  manifest.artifacts = manifest.artifacts.filter(artifact => artifact.sourceId !== id);
  manifest.changedCatalogIds = manifest.changedCatalogIds.filter(sourceId => sourceId !== id);
  manifest.changedArtifactIds = manifest.changedArtifactIds.filter(sourceId => sourceId !== id);
  manifest.derivationReceipts = manifest.derivationReceipts.filter(receipt => receipt.kind !== "GEOLOGY_RASTER");
  expect(RockdevGeospatialDeploymentV3Schema.safeParse(manifest).success).toBe(true);
  manifest.artifacts = manifest.artifacts.filter(artifact => artifact.sourceId !== "arrabida-terrain-render");
  expect(RockdevGeospatialDeploymentV3Schema.safeParse(manifest).success).toBe(false);
});
