#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const defaultRuntimeDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function digest(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function validateSourceIdentity(projectDirectory, qgsBytes, sqlBytes) {
  const identity = JSON.parse(readFileSync(join(projectDirectory, "source-identity.json"), "utf8"));
  invariant(identity.schemaVersion === "rockdev.mergin-project-source.v1",
    "field-v3 source identity contract drifted");
  invariant(identity.project === "rockdev-field-v3", "field-v3 source identity project drifted");
  invariant(identity.files?.["rockdev-field-v3.qgs"] === digest(qgsBytes),
    "field-v3 QGIS source digest drifted");
  invariant(identity.files?.["rockdev-field-v3.sql"] === digest(sqlBytes),
    "field-v3 SQL source digest drifted");
}

function validateQgisProject(qgs) {
  for (const forbidden of ["<Macros", "<python", "file://", "../", "|layerid="]) {
    invariant(!qgs.includes(forbidden), `forbidden field-v3 QGIS boundary text: ${forbidden}`);
  }
  invariant((qgs.match(/<maplayer /gu) ?? []).length === 2,
    "field-v3 QGIS project must expose exactly two layers");
  for (const required of [
    "./rockdev.gpkg|layername=development_places",
    "./rockdev.gpkg|layername=photo_submissions",
    'id="places_parent"',
    'id="photos_boulder"',
    'editWidget type="RelationReference"',
    'editWidget type="ExternalResource"',
    '<Option name="RelativeStorage" value="1" type="int"/>',
    '<field name="projection_intent_id" editable="0"/>',
  ]) invariant(qgs.includes(required), `field-v3 QGIS policy missing: ${required}`);
  invariant(!/applyOnUpdate="1"/u.test(qgs),
    "field-v3 defaults must not silently rewrite retained source fields on update");
}

function validateGeoPackage(sql) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "topomare-field-v3-project-"));
  let database;
  try {
    database = new DatabaseSync(join(temporaryDirectory, "rockdev.gpkg"), { allowExtension: false });
    database.exec(sql);
    invariant(database.prepare("PRAGMA application_id").get().application_id === 1_196_444_487,
      "field-v3 GeoPackage application ID drifted");
    invariant(database.prepare("PRAGMA user_version").get().user_version === 20_300,
      "field-v3 GeoPackage user version drifted");
    invariant(database.prepare("PRAGMA integrity_check(1)").get().integrity_check === "ok",
      "field-v3 GeoPackage integrity check failed");
    const tables = database.prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name COLLATE BINARY",
    ).all().map((row) => row.name);
    invariant(JSON.stringify(tables) === JSON.stringify([
      "development_places", "gpkg_contents", "gpkg_geometry_columns",
      "gpkg_spatial_ref_sys", "photo_submissions", "sqlite_sequence",
      "topomare_field_schema",
    ]), "field-v3 GeoPackage table inventory drifted");
    const marker = database.prepare(
      "SELECT singleton, schema_version FROM topomare_field_schema",
    ).all();
    invariant(marker.length === 1 && marker[0].singleton === 1 &&
      marker[0].schema_version === "rockdev-field-v3", "field-v3 schema marker drifted");
    const placeColumns = database.prepare("PRAGMA table_info(development_places)").all()
      .map((row) => row.name);
    invariant(JSON.stringify(placeColumns) === JSON.stringify([
      "fid", "id", "kind", "parent_id", "name", "lifecycle", "aggregate_revision",
      "geometry_revision", "notes", "observed_at", "projection_intent_id", "geom",
    ]), "field-v3 development-place columns drifted");
    const photoColumns = database.prepare("PRAGMA table_info(photo_submissions)").all()
      .map((row) => row.name);
    invariant(JSON.stringify(photoColumns) === JSON.stringify([
      "fid", "id", "boulder_id", "relative_path", "sha256", "byte_size",
      "mime_type", "width", "height", "captured_at",
    ]), "field-v3 photo columns drifted");
    const geometry = database.prepare(
      "SELECT table_name, column_name, geometry_type_name, srs_id, z, m FROM gpkg_geometry_columns",
    ).get();
    invariant(geometry?.table_name === "development_places" && geometry.column_name === "geom" &&
      geometry.geometry_type_name === "POINT" && geometry.srs_id === 4326 &&
      geometry.z === 0 && geometry.m === 0, "field-v3 geometry registration drifted");
    invariant(database.prepare("SELECT count(*) AS count FROM development_places").get().count === 0 &&
      database.prepare("SELECT count(*) AS count FROM photo_submissions").get().count === 0,
    "field-v3 release template must not contain domain rows");
    invariant(database.prepare("PRAGMA foreign_key_check").all().length === 0,
      "field-v3 GeoPackage foreign keys fail validation");
  } finally {
    database?.close();
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

export function validateProjectArtifact(runtimeDirectory = defaultRuntimeDirectory) {
  const qgsBytes = readFileSync(join(runtimeDirectory, "rockdev-field-v3.qgs"));
  const sqlBytes = readFileSync(join(runtimeDirectory, "rockdev-field-v3.sql"));
  validateSourceIdentity(runtimeDirectory, qgsBytes, sqlBytes);
  validateQgisProject(qgsBytes.toString("utf8"));
  validateGeoPackage(sqlBytes.toString("utf8"));
  return { layers: 2, relations: 2, fields: 20 };
}

function main() {
  const args = process.argv.slice(2);
  invariant(args.length === 0 || (args.length === 2 && args[0] === "--runtime-dir"),
    "usage: validate-project.mjs [--runtime-dir PATH]");
  const result = validateProjectArtifact(args.length === 0 ? defaultRuntimeDirectory : resolve(args[1]));
  process.stdout.write(`Rockdev field-v3 project validated (${result.layers} layers, ${result.relations} relations, ${result.fields} fields).\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
