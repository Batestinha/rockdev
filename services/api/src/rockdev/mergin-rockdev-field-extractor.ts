import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import {
  canonicalJson,
  MerginFeatureChangeSchema,
  MerginFeatureChangeV4Schema,
  CharacteristicMutationValueSchema,
  UuidSchema,
  type MerginFeatureChange,
  type MerginFeatureChangeV4,
} from "@topomare/rockdev-contracts";
import {
  MerginGeoPackageExtractionError,
  type MerginGeoPackageExtractionInput,
  type MerginGeoPackageExtractor,
  type NativeMerginChangeset,
} from "./mergin-ce-2025-7-3-http-transport.js";

export const ROCKDEV_FIELD_SCHEMA = "rockdev-field-v4" as const;
export const ROCKDEV_FIELD_SCHEMA_V5 = "rockdev-field-v5" as const;

const EXPECTED_APPLICATION_ID = 1_196_444_487;
const EXPECTED_USER_VERSION = 20_300;
const DEFAULT_MAX_FEATURE_ROWS = 10_000;
const MAX_FEATURE_ROWS = 10_000;

type SqliteRow = Record<string, SQLOutputValue>;
type DomainTableName = "development_places" | "development_problems" | "photo_submissions";
type RequiredTableName = DomainTableName | "gpkg_contents" | "gpkg_geometry_columns" |
  "gpkg_spatial_ref_sys" | "topomare_field_schema";

interface ExpectedColumn {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: number;
}

interface ExtractedSnapshot {
  byTable: Record<DomainTableName, Map<string, ExtractedChange>>;
  changes: ExtractedChange[];
}
type ExtractedChange=MerginFeatureChange|MerginFeatureChangeV4;

const DOMAIN_TABLES: readonly DomainTableName[] = [
  "development_places",
  "development_problems",
  "photo_submissions",
];

const ENTITY_KIND_BY_TABLE = {
  development_places: "DEVELOPMENT_PLACE",
  development_problems: "DEVELOPMENT_PROBLEM",
  photo_submissions: "PHOTO_SUBMISSION",
} as const;

const PERMITTED_METADATA_TABLES = new Set([
  "gpkg_2d_gridded_coverage_ancillary",
  "gpkg_2d_gridded_tile_ancillary",
  "gpkg_contents",
  "gpkg_data_column_constraints",
  "gpkg_data_columns",
  "gpkg_extensions",
  "gpkg_geometry_columns",
  "gpkg_metadata",
  "gpkg_metadata_reference",
  "gpkg_spatial_ref_sys",
  "gpkg_tile_matrix",
  "gpkg_tile_matrix_set",
  "gpkgext_relations",
  "layer_styles",
  "qgis_projects",
  "qgis_styles",
  "sqlite_sequence",
  "sqlite_stat1",
  "sqlite_stat4",
  "topomare_field_schema",
]);

const EXPECTED_COLUMNS: Record<RequiredTableName, ExpectedColumn[]> = {
  gpkg_spatial_ref_sys: [
    { name: "srs_name", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "srs_id", type: "INTEGER", notNull: true, primaryKey: 1 },
    { name: "organization", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "organization_coordsys_id", type: "INTEGER", notNull: true, primaryKey: 0 },
    { name: "definition", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "description", type: "TEXT", notNull: false, primaryKey: 0 },
  ],
  gpkg_contents: [
    { name: "table_name", type: "TEXT", notNull: true, primaryKey: 1 },
    { name: "data_type", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "identifier", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "description", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "last_change", type: "DATETIME", notNull: true, primaryKey: 0 },
    { name: "min_x", type: "DOUBLE", notNull: false, primaryKey: 0 },
    { name: "min_y", type: "DOUBLE", notNull: false, primaryKey: 0 },
    { name: "max_x", type: "DOUBLE", notNull: false, primaryKey: 0 },
    { name: "max_y", type: "DOUBLE", notNull: false, primaryKey: 0 },
    { name: "srs_id", type: "INTEGER", notNull: false, primaryKey: 0 },
  ],
  gpkg_geometry_columns: [
    { name: "table_name", type: "TEXT", notNull: true, primaryKey: 1 },
    { name: "column_name", type: "TEXT", notNull: true, primaryKey: 2 },
    { name: "geometry_type_name", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "srs_id", type: "INTEGER", notNull: true, primaryKey: 0 },
    { name: "z", type: "TINYINT", notNull: true, primaryKey: 0 },
    { name: "m", type: "TINYINT", notNull: true, primaryKey: 0 },
  ],
  topomare_field_schema: [
    { name: "singleton", type: "INTEGER", notNull: false, primaryKey: 1 },
    { name: "schema_version", type: "TEXT", notNull: true, primaryKey: 0 },
  ],
  development_places: [
    { name: "fid", type: "INTEGER", notNull: false, primaryKey: 1 },
    { name: "id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "kind", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "parent_id", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "name", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "lifecycle", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "aggregate_revision", type: "INTEGER", notNull: true, primaryKey: 0 },
    { name: "geometry_revision", type: "INTEGER", notNull: true, primaryKey: 0 },
    { name: "notes", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "observed_at", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "projection_intent_id", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "geom", type: "POINT", notNull: false, primaryKey: 0 },
  ],
  development_problems: [
    { name: "fid", type: "INTEGER", notNull: false, primaryKey: 1 },
    { name: "id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "boulder_id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "problem_name", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "stable_code", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "metadata_revision", type: "INTEGER", notNull: true, primaryKey: 0 },
    { name: "characteristics_json", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "observed_at", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "projection_intent_id", type: "TEXT", notNull: true, primaryKey: 0 },
  ],
  photo_submissions: [
    { name: "fid", type: "INTEGER", notNull: false, primaryKey: 1 },
    { name: "id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "boulder_id", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "relative_path", type: "TEXT", notNull: true, primaryKey: 0 },
    { name: "sha256", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "byte_size", type: "INTEGER", notNull: false, primaryKey: 0 },
    { name: "mime_type", type: "TEXT", notNull: false, primaryKey: 0 },
    { name: "width", type: "INTEGER", notNull: false, primaryKey: 0 },
    { name: "height", type: "INTEGER", notNull: false, primaryKey: 0 },
    { name: "captured_at", type: "TEXT", notNull: true, primaryKey: 0 },
  ],
};

export interface RockdevFieldExtractorOptions {
  maxFeatureRows?: number;
  temporaryDirectory?: string;
}

export function createRockdevFieldGeoPackageExtractor(
  options: RockdevFieldExtractorOptions = {},
): MerginGeoPackageExtractor {
  const maxFeatureRows = boundedInteger(
    options.maxFeatureRows,
    DEFAULT_MAX_FEATURE_ROWS,
    1,
    MAX_FEATURE_ROWS,
    "maxFeatureRows",
  );
  const temporaryDirectory = options.temporaryDirectory ?? tmpdir();
  return async (input) => extract(input, maxFeatureRows, temporaryDirectory);
}

async function extract(
  input: MerginGeoPackageExtractionInput,
  maxFeatureRows: number,
  temporaryDirectory: string,
): Promise<{ fieldSchemaVersion: string; changes: ExtractedChange[] }> {
  if (!["rockdev-field-v3",ROCKDEV_FIELD_SCHEMA,ROCKDEV_FIELD_SCHEMA_V5].includes(input.expectedFieldSchemaVersion)) {
    fail("unsupported_field_schema");
  }
  verifyInputEvidence(input);
  const workspace = await mkdtemp(join(temporaryDirectory, "topomare-mergin-current-extract-"));
  const databasePath = join(workspace, "rockdev.gpkg");
  let database: DatabaseSync | undefined;
  try {
    await writeFile(databasePath, input.sourceGeoPackage.bytes, { flag: "wx", mode: 0o600 });
    database = new DatabaseSync(databasePath, {
      readOnly: true,
      allowExtension: false,
      enableDoubleQuotedStringLiterals: false,
      timeout: 0,
    });
    database.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;");
    validateGeoPackage(database,input.expectedFieldSchemaVersion);
    const snapshot = readSnapshot(database, maxFeatureRows, input.expectedFieldSchemaVersion);
    const changes = input.sourceGeoPackage.changeKind === "ADDED"
      ? snapshot.changes
      : changesFromNativeGeoDiff(database, snapshot, input.nativeChangeset,input.expectedFieldSchemaVersion);
    return { fieldSchemaVersion: input.expectedFieldSchemaVersion, changes };
  } catch (error) {
    if (error instanceof MerginGeoPackageExtractionError) throw error;
    throw new MerginGeoPackageExtractionError("geopackage_unreadable");
  } finally {
    try { database?.close(); }
    finally { await rm(workspace, { recursive: true, force: true }); }
  }
}

function verifyInputEvidence(input: MerginGeoPackageExtractionInput): void {
  const bytes = input.sourceGeoPackage.bytes;
  if (bytes.byteLength !== input.sourceGeoPackage.size ||
      createHash("sha1").update(bytes).digest("hex") !== input.sourceGeoPackage.sha1 ||
      createHash("sha256").update(bytes).digest("hex") !== input.sourceGeoPackage.sha256) {
    fail("geopackage_integrity_failure");
  }
  if (input.sourceGeoPackage.changeKind === "ADDED") {
    if (input.nativeChangeset !== null || input.nativeChangesetSha256 !== null) {
      fail("unexpected_native_changeset");
    }
    return;
  }
  if (input.nativeChangeset === null || input.nativeChangesetSha256 === null) {
    fail("native_changeset_unavailable");
  }
  const digest = createHash("sha256").update(canonicalJson(input.nativeChangeset)).digest("hex");
  if (digest !== input.nativeChangesetSha256) fail("native_changeset_integrity_failure");
}

function validateGeoPackage(database: DatabaseSync, fieldSchemaVersion: string): void {
  const databases = database.prepare("PRAGMA database_list").all() as SqliteRow[];
  if (databases.length !== 1 || databases[0]?.name !== "main" ||
      typeof databases[0].file !== "string") fail("geopackage_attached_database_rejected");
  const expectedUserVersion=fieldSchemaVersion===ROCKDEV_FIELD_SCHEMA_V5?20_400:EXPECTED_USER_VERSION;
  if (scalarNumber(database, "PRAGMA application_id", "application_id") !== EXPECTED_APPLICATION_ID ||
      scalarNumber(database, "PRAGMA user_version", "user_version") !== expectedUserVersion) {
    fail("geopackage_header_mismatch");
  }
  const integrity = database.prepare("PRAGMA integrity_check(1)").get() as SqliteRow | undefined;
  if (integrity?.integrity_check !== "ok") fail("geopackage_integrity_check_failed");
  if ((database.prepare("PRAGMA foreign_key_check").all() as SqliteRow[]).length !== 0) {
    fail("geopackage_foreign_key_violation");
  }
  const tableNames = (database.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name COLLATE BINARY",
  ).all() as SqliteRow[]).map((row) => requiredString(row, "name"));
  const domainTables=fieldSchemaVersion===ROCKDEV_FIELD_SCHEMA_V5?DOMAIN_TABLES:
    DOMAIN_TABLES.filter(table=>table!=="development_problems");
  for (const required of ["topomare_field_schema", ...domainTables]) {
    if (!tableNames.includes(required)) fail("geopackage_schema_drift");
  }
  for (const table of tableNames) if (!isPermittedTable(table,fieldSchemaVersion)) fail("geopackage_schema_drift");
  for (const [table, columns] of Object.entries(EXPECTED_COLUMNS)) {
    if(table==="development_problems"&&fieldSchemaVersion!==ROCKDEV_FIELD_SCHEMA_V5)continue;
    assertExactColumns(database, table, expectedColumnsFor(table as RequiredTableName,fieldSchemaVersion,columns));
  }
  for (const table of domainTables) assertUniqueStableIds(database, table);
  const schema = database.prepare(
    "SELECT singleton, schema_version FROM topomare_field_schema ORDER BY singleton",
  ).all() as SqliteRow[];
  if (schema.length !== 1 || schema[0]?.singleton !== 1 ||
      schema[0]?.schema_version !== fieldSchemaVersion) fail("geopackage_schema_drift");
  const contents = database.prepare(`
    SELECT table_name, data_type, srs_id FROM gpkg_contents
    WHERE table_name IN ('development_places', 'development_problems', 'photo_submissions')
    ORDER BY table_name COLLATE BINARY
  `).all() as SqliteRow[];
  const expected: ReadonlyArray<readonly [string, string, number | null]> = fieldSchemaVersion===ROCKDEV_FIELD_SCHEMA_V5 ? [
    ["development_places", "features", 4326],
    ["development_problems", "attributes", null],
    ["photo_submissions", "attributes", null],
  ] : [["development_places", "features", 4326],["photo_submissions", "attributes", null]];
  if (contents.length !== expected.length || contents.some((row, index) => {
    const value = expected[index];
    return !value || row.table_name !== value[0] || row.data_type !== value[1] ||
      row.srs_id !== value[2];
  })) fail("geopackage_schema_drift");
  const geometry = database.prepare(`
    SELECT table_name, column_name, geometry_type_name, srs_id, z, m
    FROM gpkg_geometry_columns WHERE table_name = 'development_places'
  `).get() as SqliteRow | undefined;
  if (!geometry || geometry.column_name !== "geom" || geometry.geometry_type_name !== "POINT" ||
      geometry.srs_id !== 4326 || geometry.z !== 0 || geometry.m !== 0) {
    fail("geopackage_schema_drift");
  }
  validateHierarchy(database,fieldSchemaVersion);
}

function validateHierarchy(database: DatabaseSync, fieldSchemaVersion: string): void {
  const rows = database.prepare(`
    SELECT child.id, child.kind, child.parent_id, parent.kind AS parent_kind
    FROM development_places AS child
    LEFT JOIN development_places AS parent ON parent.id = child.parent_id
    ORDER BY child.id COLLATE BINARY
  `).all() as SqliteRow[];
  for (const row of rows) {
    const kind = requiredString(row, "kind");
    const parentKind = optionalString(row, "parent_kind");
    const valid = row.parent_id === null ? true : ["REGION","SEARCH_AREA"].includes(kind) ? parentKind === null
      : kind === "AREA" ? parentKind === "REGION" || parentKind === "AREA"
        : kind === "SECTOR" ? parentKind === "AREA" || parentKind === "SECTOR"
          : kind === "BOULDER" && parentKind === "SECTOR";
    if (!valid) fail("invalid_place_hierarchy");
  }
  const cycle = database.prepare(`
    WITH RECURSIVE walk(origin, id, parent_id, depth) AS (
      SELECT id, id, parent_id, 0 FROM development_places
      UNION ALL
      SELECT walk.origin, parent.id, parent.parent_id, walk.depth + 1
      FROM walk JOIN development_places AS parent ON parent.id = walk.parent_id
      WHERE walk.depth <= 32
    )
    SELECT 1 FROM walk WHERE depth > 32 OR (depth > 0 AND origin = id) LIMIT 1
  `).get();
  if (cycle) fail("invalid_place_hierarchy");
}

function readSnapshot(database: DatabaseSync, maxFeatureRows: number, fieldSchemaVersion:string): ExtractedSnapshot {
  const byTable = {
    development_places: new Map<string, ExtractedChange>(),
    development_problems: new Map<string, ExtractedChange>(),
    photo_submissions: new Map<string, ExtractedChange>(),
  } satisfies Record<DomainTableName, Map<string, ExtractedChange>>;
  const changes: ExtractedChange[] = [];
  const tables=fieldSchemaVersion===ROCKDEV_FIELD_SCHEMA_V5?DOMAIN_TABLES:DOMAIN_TABLES.filter(table=>table!=="development_problems");
  for (const table of tables) {
    const remaining = maxFeatureRows - changes.length;
    if (remaining <= 0) fail("geopackage_feature_limit_exceeded");
    const rows = database.prepare(`SELECT * FROM ${table} ORDER BY id COLLATE BINARY LIMIT ?`)
      .all(remaining + 1) as SqliteRow[];
    if (rows.length > remaining) fail("geopackage_feature_limit_exceeded");
    for (const row of rows) {
      const change = rowToChange(table, row,fieldSchemaVersion);
      if (byTable[table].has(change.featureId)) fail("duplicate_feature_identity");
      byTable[table].set(change.featureId, change);
      changes.push(change);
    }
  }
  return { byTable, changes: changes.sort(compareChanges) };
}

function rowToChange(table: DomainTableName, row: SqliteRow,fieldSchemaVersion:string): ExtractedChange {
  const featureId = parseUuid(requiredString(row, "id"));
  let candidate: unknown;
  if (table === "development_places") {
    const parent = optionalString(row, "parent_id");
    const notes = optionalString(row, "notes");
    const intent = optionalString(row, "projection_intent_id");
    const geometry = optionalBytes(row, "geom");
    candidate = {
      operation: "UPSERT",
      entityKind: "DEVELOPMENT_PLACE",
      featureId,
      payload: {
        kind: requiredString(row, "kind"),
        ...(Object.hasOwn(row,"feature_kind") && row.kind === "BOULDER" ? {featureKind: row.feature_kind ? requiredString(row,"feature_kind") : "BOULDER"} : {}),
        parentFeatureId: parent === null ? null : parseUuid(parent),
        name: requiredString(row, "name"),
        lifecycle: requiredString(row, "lifecycle"),
        aggregateRevision: requiredNumber(row, "aggregate_revision"),
        geometryRevision: requiredNumber(row, "geometry_revision"),
        ...(notes === null ? {} : { notes }),
        location: geometry === null ? null : {
          type: "Point",
          coordinates: decodeGeoPackagePoint(geometry),
        },
        ...(fieldSchemaVersion===ROCKDEV_FIELD_SCHEMA_V5?{characteristics:canonicalCharacteristics(row)}:{}),
        observedAt: requiredString(row, "observed_at"),
        ...(intent === null ? {} : { projectionIntentId: parseUuid(intent) }),
      },
    };
  } else if(table==="development_problems") {
    candidate={operation:"UPSERT",entityKind:"DEVELOPMENT_PROBLEM",featureId,payload:{
      boulderFeatureId:parseUuid(requiredString(row,"boulder_id")),
      problemName:optionalString(row,"problem_name"),stableCode:requiredString(row,"stable_code"),
      metadataRevision:requiredNumber(row,"metadata_revision"),characteristics:canonicalCharacteristics(row),
      observedAt:requiredString(row,"observed_at"),projectionIntentId:parseUuid(requiredString(row,"projection_intent_id")),
    }};
  } else {
    const sha256 = optionalString(row, "sha256");
    const byteSize = optionalNumber(row, "byte_size");
    const mimeType = optionalString(row, "mime_type");
    const width = optionalNumber(row, "width");
    const height = optionalNumber(row, "height");
    candidate = {
      operation: "UPSERT",
      entityKind: "PHOTO_SUBMISSION",
      featureId,
      payload: {
        boulderFeatureId: parseUuid(requiredString(row, "boulder_id")),
        relativePath: requiredString(row, "relative_path"),
        ...(sha256 === null ? {} : { sha256 }),
        ...(byteSize === null ? {} : { byteSize }),
        ...(mimeType === null ? {} : { mimeType }),
        ...(width === null ? {} : { width }),
        ...(height === null ? {} : { height }),
        capturedAt: requiredString(row, "captured_at"),
      },
    };
  }
  const parsed = (fieldSchemaVersion===ROCKDEV_FIELD_SCHEMA_V5?MerginFeatureChangeV4Schema:MerginFeatureChangeSchema).safeParse(candidate);
  if (!parsed.success) fail("invalid_feature_payload");
  return parsed.data;
}

function changesFromNativeGeoDiff(
  database: DatabaseSync,
  snapshot: ExtractedSnapshot,
  nativeChangeset: NativeMerginChangeset | null,
  fieldSchemaVersion:string,
): ExtractedChange[] {
  if (!nativeChangeset || nativeChangeset.length === 0) fail("empty_native_changeset");
  const changes: ExtractedChange[] = [];
  const seen = new Set<string>();
  for (const nativeChange of nativeChangeset) {
    if (!isDomainTable(nativeChange.table)) {
      if (!isPermittedMetadataTable(nativeChange.table)) fail("unexpected_changeset_table");
      continue;
    }
    const expectedNames = new Set(expectedColumnsFor(nativeChange.table,fieldSchemaVersion).map(({ name }) => name));
    const columns = new Set<string>();
    for (const column of nativeChange.changes) {
      if (!expectedNames.has(column.name) || columns.has(column.name)) {
        fail("unexplained_native_changeset");
      }
      columns.add(column.name);
    }
    const featureId = resolveNativeFeatureId(database, nativeChange.table, nativeChange);
    const key = `${ENTITY_KIND_BY_TABLE[nativeChange.table]}:${featureId}`;
    if (seen.has(key)) fail("duplicate_native_feature_change");
    seen.add(key);
    if (nativeChange.type === "delete") {
      if (snapshot.byTable[nativeChange.table].has(featureId)) {
        fail("native_delete_snapshot_mismatch");
      }
      changes.push({
        operation: "DELETE",
        entityKind: ENTITY_KIND_BY_TABLE[nativeChange.table],
        featureId,
      });
      continue;
    }
    const upsert = snapshot.byTable[nativeChange.table].get(featureId);
    if (!upsert) fail("native_upsert_snapshot_mismatch");
    changes.push(upsert);
  }
  if (changes.length === 0) fail("unexplained_native_changeset");
  return changes.sort(compareChanges);
}

function resolveNativeFeatureId(
  database: DatabaseSync,
  table: DomainTableName,
  nativeChange: NativeMerginChangeset[number],
): string {
  const idColumn = nativeChange.changes.find(({ name }) => name === "id");
  const oldId = parseOptionalUuid(idColumn?.old);
  const newId = parseOptionalUuid(idColumn?.new);
  if (oldId && newId && oldId !== newId) fail("immutable_feature_identity_changed");
  const directId = nativeChange.type === "delete" ? oldId : (newId ?? oldId);
  if (directId) return directId;
  if (nativeChange.type === "delete") fail("native_delete_identity_missing");
  const fidColumn = nativeChange.changes.find(({ name }) => name === "fid");
  const fid = optionalSafeInteger(fidColumn?.new) ?? optionalSafeInteger(fidColumn?.old);
  if (fid === null) fail("native_feature_identity_missing");
  const row = database.prepare(`SELECT id FROM ${table} WHERE fid = ?`).get(fid) as
    SqliteRow | undefined;
  if (!row) fail("native_upsert_snapshot_mismatch");
  return parseUuid(requiredString(row, "id"));
}

function assertExactColumns(
  database: DatabaseSync,
  table: string,
  expected: ExpectedColumn[],
): void {
  const columns = database.prepare(`
    SELECT name, type, "notnull" AS not_null, pk, hidden
    FROM pragma_table_xinfo(?) ORDER BY cid
  `).all(table) as SqliteRow[];
  if (columns.length !== expected.length) fail("geopackage_schema_drift");
  for (const [index, expectedColumn] of expected.entries()) {
    const actual = columns[index];
    if (!actual || actual.name !== expectedColumn.name ||
        String(actual.type).toUpperCase() !== expectedColumn.type ||
        actual.not_null !== (expectedColumn.notNull ? 1 : 0) ||
        actual.pk !== expectedColumn.primaryKey || actual.hidden !== 0) {
      fail("geopackage_schema_drift");
    }
  }
}

function assertUniqueStableIds(database: DatabaseSync, table: DomainTableName): void {
  if (database.prepare(
    `SELECT id FROM ${table} GROUP BY id HAVING count(*) <> 1 ORDER BY id LIMIT 1`,
  ).get()) fail("duplicate_feature_identity");
  if (database.prepare(
    `SELECT id FROM ${table} WHERE id IS NULL OR typeof(id) <> 'text' LIMIT 1`,
  ).get()) fail("invalid_feature_identity");
}

function decodeGeoPackagePoint(bytes: Uint8Array): [number, number] {
  if (bytes.byteLength < 29 || bytes[0] !== 0x47 || bytes[1] !== 0x50 || bytes[2] !== 0) {
    fail("invalid_geopackage_point");
  }
  const flags = bytes[3] ?? 0;
  if ((flags & 0xe0) !== 0 || (flags & 0x10) !== 0) fail("invalid_geopackage_point");
  const envelopeBytes = [0, 32, 48, 48, 64][(flags >> 1) & 0x07];
  if (envelopeBytes === undefined) fail("invalid_geopackage_point");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getInt32(4, (flags & 0x01) === 1) !== 4326) fail("invalid_geopackage_point");
  const offset = 8 + envelopeBytes;
  if (bytes.byteLength !== offset + 21) fail("invalid_geopackage_point");
  const byteOrder = bytes[offset];
  if (byteOrder !== 0 && byteOrder !== 1) fail("invalid_geopackage_point");
  const littleEndian = byteOrder === 1;
  if (view.getUint32(offset + 1, littleEndian) !== 1) fail("invalid_geopackage_point");
  const longitude = view.getFloat64(offset + 5, littleEndian);
  const latitude = view.getFloat64(offset + 13, littleEndian);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || longitude < -180 ||
      longitude > 180 || latitude < -90 || latitude > 90) fail("invalid_geopackage_point");
  return [longitude, latitude];
}

function isDomainTable(value: string): value is DomainTableName {
  return (DOMAIN_TABLES as readonly string[]).includes(value);
}

function isPermittedTable(value: string,fieldSchemaVersion:string): boolean {
  return value === "topomare_field_schema" || (isDomainTable(value)&&
    (value!=="development_problems"||fieldSchemaVersion===ROCKDEV_FIELD_SCHEMA_V5)) ||
    isPermittedMetadataTable(value);
}

function isPermittedMetadataTable(value: string): boolean {
  return PERMITTED_METADATA_TABLES.has(value) ||
    /^rtree_development_places_geom(?:_(?:node|parent|rowid))?$/u.test(value);
}

function compareChanges(left: ExtractedChange, right: ExtractedChange): number {
  const priority = { DEVELOPMENT_PLACE: 0, DEVELOPMENT_PROBLEM:1, PHOTO_SUBMISSION: 2 } as const;
  const leftPriority = left.entityKind === "DEVELOPMENT_PLACE" ? priority.DEVELOPMENT_PLACE
    : left.entityKind === "DEVELOPMENT_PROBLEM" ? priority.DEVELOPMENT_PROBLEM
      : left.entityKind === "PHOTO_SUBMISSION" ? priority.PHOTO_SUBMISSION : 3;
  const rightPriority = right.entityKind === "DEVELOPMENT_PLACE" ? priority.DEVELOPMENT_PLACE
    : right.entityKind === "DEVELOPMENT_PROBLEM" ? priority.DEVELOPMENT_PROBLEM
      : right.entityKind === "PHOTO_SUBMISSION" ? priority.PHOTO_SUBMISSION : 3;
  return leftPriority - rightPriority || left.featureId.localeCompare(right.featureId);
}

function expectedColumnsFor(table:RequiredTableName,fieldSchemaVersion:string,
  columns:ExpectedColumn[]=EXPECTED_COLUMNS[table]):ExpectedColumn[] {
  if(table!=="development_places")return columns;
  if(fieldSchemaVersion==="rockdev-field-v4")return [
    ...columns.slice(0,4),{name:"feature_kind",type:"TEXT",notNull:false,primaryKey:0},...columns.slice(4),
  ];
  if(fieldSchemaVersion===ROCKDEV_FIELD_SCHEMA_V5)return [
    ...columns.slice(0,4),{name:"feature_kind",type:"TEXT",notNull:false,primaryKey:0},
    ...columns.slice(4,9),{name:"characteristics_json",type:"TEXT",notNull:true,primaryKey:0},...columns.slice(9),
  ];
  return columns;
}

function canonicalCharacteristics(row:SqliteRow) {
  const raw=requiredString(row,"characteristics_json");
  let decoded:unknown;
  try{decoded=JSON.parse(raw);}catch{fail("invalid_characteristics_json");}
  const parsed=zArrayCharacteristics(decoded);
  if(canonicalJson(parsed)!==raw)fail("noncanonical_characteristics_json");
  return parsed;
}

function zArrayCharacteristics(value:unknown) {
  const parsed=CharacteristicMutationValueSchema.array().max(32).safeParse(value);
  if(!parsed.success||new Set(parsed.data.map(item=>item.key)).size!==parsed.data.length)
    fail("invalid_characteristics_json");
  return parsed.data;
}

function scalarNumber(database: DatabaseSync, sql: string, field: string): number {
  return requiredNumber((database.prepare(sql).get() ?? {}) as SqliteRow, field);
}

function requiredString(row: SqliteRow, field: string): string {
  const value = row[field];
  if (typeof value !== "string") fail("invalid_feature_payload");
  return value;
}

function optionalString(row: SqliteRow, field: string): string | null {
  const value = row[field];
  if (value === null) return null;
  if (typeof value !== "string") fail("invalid_feature_payload");
  return value;
}

function requiredNumber(row: SqliteRow, field: string): number {
  const value = row[field];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    fail("invalid_feature_payload");
  }
  return value;
}

function optionalNumber(row: SqliteRow, field: string): number | null {
  const value = row[field];
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    fail("invalid_feature_payload");
  }
  return value;
}

function optionalBytes(row: SqliteRow, field: string): Uint8Array | null {
  const value = row[field];
  if (value === null) return null;
  if (!(value instanceof Uint8Array)) fail("invalid_feature_payload");
  return value;
}

function parseUuid(value: string): string {
  const result = UuidSchema.safeParse(value);
  if (!result.success) fail("invalid_feature_identity");
  return result.data;
}

function parseOptionalUuid(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") fail("invalid_feature_identity");
  return parseUuid(value);
}

function optionalSafeInteger(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    fail("invalid_feature_identity");
  }
  return value;
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  label: string,
): number {
  const selected = value ?? fallback;
  if (!Number.isInteger(selected) || selected < minimum || selected > maximum) {
    throw new Error(`${label} must be an integer between ${minimum} and ${maximum}`);
  }
  return selected;
}

function fail(code: string): never {
  throw new MerginGeoPackageExtractionError(code);
}
