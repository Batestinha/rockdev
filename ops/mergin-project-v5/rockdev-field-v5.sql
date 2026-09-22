PRAGMA application_id = 1196444487;
PRAGMA user_version = 20400;
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = DELETE;

BEGIN IMMEDIATE;

CREATE TABLE gpkg_spatial_ref_sys (
  srs_name TEXT NOT NULL,
  srs_id INTEGER NOT NULL PRIMARY KEY,
  organization TEXT NOT NULL,
  organization_coordsys_id INTEGER NOT NULL,
  definition TEXT NOT NULL,
  description TEXT
);

INSERT INTO gpkg_spatial_ref_sys (
  srs_name, srs_id, organization, organization_coordsys_id, definition, description
) VALUES
  ('Undefined Cartesian', -1, 'NONE', -1, 'undefined', 'undefined Cartesian coordinate reference system'),
  ('Undefined Geographic', 0, 'NONE', 0, 'undefined', 'undefined geographic coordinate reference system'),
  ('WGS 84 geodetic', 4326, 'EPSG', 4326,
   'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]',
   'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid');

CREATE TABLE gpkg_contents (
  table_name TEXT NOT NULL PRIMARY KEY,
  data_type TEXT NOT NULL,
  identifier TEXT UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  last_change DATETIME NOT NULL,
  min_x DOUBLE, min_y DOUBLE, max_x DOUBLE, max_y DOUBLE,
  srs_id INTEGER,
  FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys (srs_id)
);

CREATE TABLE gpkg_geometry_columns (
  table_name TEXT NOT NULL,
  column_name TEXT NOT NULL,
  geometry_type_name TEXT NOT NULL,
  srs_id INTEGER NOT NULL,
  z TINYINT NOT NULL,
  m TINYINT NOT NULL,
  PRIMARY KEY (table_name, column_name),
  UNIQUE (table_name),
  FOREIGN KEY (table_name) REFERENCES gpkg_contents (table_name),
  FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys (srs_id)
);

CREATE TABLE topomare_field_schema (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  schema_version TEXT NOT NULL CHECK (schema_version = 'rockdev-field-v5')
);
INSERT INTO topomare_field_schema VALUES (1, 'rockdev-field-v5');

CREATE TABLE development_places (
  fid INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('REGION','AREA','SECTOR','BOULDER','SEARCH_AREA')),
  parent_id TEXT,
  feature_kind TEXT CHECK (feature_kind IS NULL OR feature_kind IN ('BOULDER','LOW_CLIFF')),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 240),
  lifecycle TEXT NOT NULL CHECK (lifecycle IN ('POTENTIAL_UNVISITED','BUSTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED')),
  aggregate_revision INTEGER NOT NULL CHECK (aggregate_revision > 0),
  geometry_revision INTEGER NOT NULL CHECK (geometry_revision > 0),
  notes TEXT CHECK (notes IS NULL OR length(trim(notes)) <= 10000),
  characteristics_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(characteristics_json) AND json_type(characteristics_json) = 'array'
    AND length(CAST(characteristics_json AS BLOB)) <= 65536
  ),
  observed_at TEXT NOT NULL,
  projection_intent_id TEXT,
  geom POINT,
  FOREIGN KEY (parent_id) REFERENCES development_places (id) ON DELETE RESTRICT,
  CHECK (kind NOT IN ('REGION','SEARCH_AREA') OR parent_id IS NULL),
  CHECK (kind='BOULDER' OR feature_kind IS NULL),
  CHECK (kind<>'SEARCH_AREA' OR lifecycle IN ('POTENTIAL_UNVISITED','BUSTED')),
  CHECK (kind NOT IN ('REGION','AREA','SECTOR') OR lifecycle IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED')),
  CHECK (kind='BOULDER' OR notes IS NULL),
  CHECK (kind='BOULDER' OR geom IS NOT NULL)
);

CREATE TABLE development_problems (
  fid INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  boulder_id TEXT NOT NULL,
  problem_name TEXT CHECK (problem_name IS NULL OR length(trim(problem_name)) BETWEEN 1 AND 240),
  stable_code TEXT NOT NULL CHECK (stable_code GLOB 'R[0-9][0-9][0-9]*'),
  metadata_revision INTEGER NOT NULL CHECK (metadata_revision > 0),
  characteristics_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(characteristics_json) AND json_type(characteristics_json) = 'array'
    AND length(CAST(characteristics_json AS BLOB)) <= 65536
  ),
  observed_at TEXT NOT NULL,
  projection_intent_id TEXT NOT NULL,
  FOREIGN KEY (boulder_id) REFERENCES development_places (id) ON DELETE RESTRICT
);

CREATE TABLE photo_submissions (
  fid INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  boulder_id TEXT NOT NULL,
  relative_path TEXT NOT NULL UNIQUE CHECK (
    relative_path = trim(relative_path) AND length(relative_path) BETWEEN 1 AND 1000
    AND substr(relative_path,1,1) <> '/' AND instr(relative_path,'\')=0
    AND instr(relative_path,':')=0 AND instr(relative_path,'?')=0 AND instr(relative_path,'#')=0
    AND instr(relative_path,'//')=0 AND instr(relative_path,char(0))=0
    AND instr('/'||relative_path||'/','/./')=0 AND instr('/'||relative_path||'/','/../')=0
    AND relative_path NOT GLOB '*%[0-9A-Fa-f][0-9A-Fa-f]*'
    AND relative_path NOT GLOB ('*['||char(1)||'-'||char(31)||char(127)||'-'||char(159)||']*')
  ),
  sha256 TEXT CHECK (sha256 IS NULL OR (length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*')),
  byte_size INTEGER CHECK (byte_size IS NULL OR byte_size BETWEEN 1 AND 9007199254740991),
  mime_type TEXT CHECK (mime_type IS NULL OR mime_type IN ('image/jpeg','image/png','image/webp')),
  width INTEGER CHECK (width IS NULL OR width BETWEEN 1 AND 2147483647),
  height INTEGER CHECK (height IS NULL OR height BETWEEN 1 AND 2147483647),
  captured_at TEXT NOT NULL,
  FOREIGN KEY (boulder_id) REFERENCES development_places (id) ON DELETE RESTRICT
);

INSERT INTO gpkg_contents (table_name,data_type,identifier,description,last_change,srs_id) VALUES
  ('development_places','features','development_places','Rockdev place projections','2026-09-21T00:00:00.000Z',4326),
  ('development_problems','attributes','development_problems','Immutable problem identities with editable characteristics','2026-09-21T00:00:00.000Z',NULL),
  ('photo_submissions','attributes','photo_submissions','Untrusted protected-photo submission metadata','2026-09-21T00:00:00.000Z',NULL);
INSERT INTO gpkg_geometry_columns VALUES ('development_places','geom','POINT',4326,0,0);

COMMIT;
PRAGMA integrity_check;
