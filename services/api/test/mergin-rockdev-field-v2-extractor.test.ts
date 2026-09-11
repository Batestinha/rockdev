import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalJson } from "@topomare/rockdev-contracts";
import { createRockdevFieldGeoPackageExtractor } from "../src/rockdev/mergin-rockdev-field-extractor.js";
import {
  createRockdevFieldV2GeoPackageExtractor,
  ROCKDEV_FIELD_SCHEMA_V2,
} from "../src/rockdev/mergin-rockdev-field-v2-extractor.js";
import type { MerginGeoPackageExtractionInput } from
  "../src/rockdev/mergin-ce-2025-7-3-http-transport.js";

const schemaSql = await readFile(
  new URL("../../../ops/mergin-project-v2/rockdev-field-v2.sql", import.meta.url),
  "utf8",
);
const REGION_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f15001";
const AREA_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f15002";
const SECTOR_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f15003";
const BOULDER_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f15004";
const PHOTO_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f15005";
const INTENT_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f15006";
const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((path) =>
    rm(path, { recursive: true, force: true })));
});

async function geoPackage(mutate?: (database: DatabaseSync) => void): Promise<Uint8Array> {
  const workspace = await mkdtemp(join(tmpdir(), "topomare-field-v2-extractor-test-"));
  workspaces.push(workspace);
  const path = join(workspace, "rockdev.gpkg");
  const database = new DatabaseSync(path);
  try {
    database.exec(schemaSql);
    const insert = database.prepare(`
      INSERT INTO development_places (
        id, kind, parent_id, name, lifecycle, aggregate_revision,
        geometry_revision, notes, observed_at, projection_intent_id, geom
      ) VALUES (?, ?, ?, ?, 'POTENTIAL_UNVISITED', ?, ?, ?, ?, ?, ?)
    `);
    insert.run(REGION_ID, "REGION", null, "Praia da Califórnia", 4, 3, null,
      "2026-09-07T08:00:00.000Z", INTENT_ID, geoPackagePoint(-9.102, 38.443));
    insert.run(AREA_ID, "AREA", REGION_ID, "West beach", 2, 2, null,
      "2026-09-07T08:01:00.000Z", null, geoPackagePoint(-9.103, 38.444));
    insert.run(SECTOR_ID, "SECTOR", AREA_ID, "Sea wall", 1, 1, null,
      "2026-09-07T08:02:00.000Z", null, geoPackagePoint(-9.104, 38.445));
    insert.run(BOULDER_ID, "BOULDER", SECTOR_ID, "Wave", 1, 1, "Dry landing",
      "2026-09-07T08:03:00.000Z", null, geoPackagePoint(-9.105, 38.446));
    database.prepare(`
      INSERT INTO photo_submissions (
        id, boulder_id, relative_path, sha256, byte_size,
        mime_type, width, height, captured_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(PHOTO_ID, BOULDER_ID, `photos/${PHOTO_ID}.jpg`, "a".repeat(64), 1234,
      "image/jpeg", 1600, 1200, "2026-09-07T08:04:00.000Z");
    mutate?.(database);
  } finally {
    database.close();
  }
  return new Uint8Array(await readFile(path));
}

function input(bytes: Uint8Array): MerginGeoPackageExtractionInput {
  return {
    providerNamespace: "topomare-ce",
    upstreamProjectId: randomUUID(),
    projectPath: "topomare/rockdev-field-v2",
    projectVersion: 7,
    expectedFieldSchemaVersion: ROCKDEV_FIELD_SCHEMA_V2,
    merginAuthor: "field-scout",
    sourceGeoPackage: {
      path: "rockdev.gpkg",
      bytes,
      size: bytes.byteLength,
      sha1: createHash("sha1").update(bytes).digest("hex"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      changeKind: "ADDED",
    },
    nativeChangeset: null,
    nativeChangesetSha256: null,
  };
}

describe("Rockdev field-v2 GeoPackage extractor", () => {
  it("uses the current extractor through the actual worker entry point",async()=>{
    const value=input(await geoPackage());
    expect(await createRockdevFieldGeoPackageExtractor()(value)).toEqual(await createRockdevFieldV2GeoPackageExtractor()(value));
  });

  it.each(["rockdev-field-v1","future-field-schema"])("rejects registered schema %s before accessing native bytes",async(version)=>{
    const value=input(new Uint8Array());value.expectedFieldSchemaVersion=version;
    Object.defineProperty(value,"sourceGeoPackage",{get(){throw new Error("Unsupported schema accessed native bytes");}});
    await expect(createRockdevFieldGeoPackageExtractor()(value)).rejects.toMatchObject({code:"unsupported_field_schema"});
  });

  it.each([
    {label:"retired GeoPackage header",sql:"PRAGMA user_version = 10300",code:"geopackage_header_mismatch"},
    {label:"old Site table",sql:"CREATE TABLE development_sites(id TEXT)",code:"geopackage_schema_drift"},
    {label:"invalid point bytes",sql:"UPDATE development_places SET geom=x'00'",code:"invalid_geopackage_point"},
  ])("rejects $label under the current field schema",async({sql,code})=>{
    const bytes=await geoPackage(database=>database.exec(sql));
    await expect(createRockdevFieldGeoPackageExtractor()(input(bytes))).rejects.toMatchObject({code});
  });

  it("rejects source corruption and bounds the extracted feature count",async()=>{
    const bytes=await geoPackage(),corrupt=input(bytes);corrupt.sourceGeoPackage.sha256="0".repeat(64);
    await expect(createRockdevFieldGeoPackageExtractor()(corrupt)).rejects.toMatchObject({code:"geopackage_integrity_failure"});
    await expect(createRockdevFieldGeoPackageExtractor({maxFeatureRows:3})(input(bytes))).rejects.toMatchObject({code:"geopackage_feature_limit_exceeded"});
  });

  it("rejects a GeoDiff update that targets a retired Site table",async()=>{
    const value=input(await geoPackage());value.sourceGeoPackage.changeKind="UPDATED";
    value.nativeChangeset=[{table:"development_sites",type:"update",changes:[{column:1,name:"id",type:"text",old:SECTOR_ID,new:SECTOR_ID}]}];
    value.nativeChangesetSha256=createHash("sha256").update(canonicalJson(value.nativeChangeset)).digest("hex");
    await expect(createRockdevFieldGeoPackageExtractor()(value)).rejects.toMatchObject({code:"unexpected_changeset_table"});
  });

  it("extracts the unified hierarchy and protected photo metadata deterministically", async () => {
    const result = await createRockdevFieldV2GeoPackageExtractor()(input(await geoPackage()));

    expect(result.fieldSchemaVersion).toBe("rockdev-field-v2");
    expect(result.changes).toHaveLength(5);
    expect(result.changes[0]).toEqual({
      operation: "UPSERT",
      entityKind: "DEVELOPMENT_PLACE",
      featureId: REGION_ID,
      payload: {
        kind: "REGION",
        parentFeatureId: null,
        name: "Praia da Califórnia",
        lifecycle: "POTENTIAL_UNVISITED",
        aggregateRevision: 4,
        geometryRevision: 3,
        location: { type: "Point", coordinates: [-9.102, 38.443] },
        observedAt: "2026-09-07T08:00:00.000Z",
        projectionIntentId: INTENT_ID,
      },
    });
    expect(result.changes).toContainEqual({
      operation: "UPSERT",
      entityKind: "DEVELOPMENT_PLACE",
      featureId: BOULDER_ID,
      payload: {
        kind: "BOULDER",
        parentFeatureId: SECTOR_ID,
        name: "Wave",
        lifecycle: "POTENTIAL_UNVISITED",
        aggregateRevision: 1,
        geometryRevision: 1,
        notes: "Dry landing",
        location: { type: "Point", coordinates: [-9.105, 38.446] },
        observedAt: "2026-09-07T08:03:00.000Z",
      },
    });
    expect(result.changes.at(-1)).toMatchObject({
      operation: "UPSERT",
      entityKind: "PHOTO_SUBMISSION",
      featureId: PHOTO_ID,
      payload: { boulderFeatureId: BOULDER_ID, sha256: "a".repeat(64) },
    });
  });

  it("rejects invalid parent kinds and exact-schema drift", async () => {
    const invalidHierarchy = await geoPackage((database) => {
      database.exec("PRAGMA foreign_keys = OFF");
      database.prepare("UPDATE development_places SET parent_id = ? WHERE id = ?")
        .run(REGION_ID, BOULDER_ID);
    });
    await expect(createRockdevFieldV2GeoPackageExtractor()(input(invalidHierarchy)))
      .rejects.toMatchObject({ code: "invalid_place_hierarchy" });

    const drifted = await geoPackage((database) => {
      database.exec("ALTER TABLE development_places ADD COLUMN future TEXT");
    });
    await expect(createRockdevFieldV2GeoPackageExtractor()(input(drifted)))
      .rejects.toMatchObject({ code: "geopackage_schema_drift" });
  });

  it("keeps unlocated historical Boulders valid", async () => {
    const bytes = await geoPackage((database) => {
      database.prepare("UPDATE development_places SET geom = NULL WHERE id = ?").run(BOULDER_ID);
    });
    const result = await createRockdevFieldV2GeoPackageExtractor()(input(bytes));
    expect(result.changes).toContainEqual(expect.objectContaining({
      entityKind: "DEVELOPMENT_PLACE",
      featureId: BOULDER_ID,
      payload: expect.objectContaining({ location: null }),
    }));
  });
});

function geoPackagePoint(longitude: number, latitude: number): Uint8Array {
  const bytes = new Uint8Array(29);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x47;
  bytes[1] = 0x50;
  bytes[2] = 0;
  bytes[3] = 1;
  view.setInt32(4, 4326, true);
  bytes[8] = 1;
  view.setUint32(9, 1, true);
  view.setFloat64(13, longitude, true);
  view.setFloat64(21, latitude, true);
  return bytes;
}
