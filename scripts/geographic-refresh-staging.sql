-- Disposable, isolated classifier database only. Never run against production.
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE SCHEMA rockdev;
-- Match the deployed normalization contract from migration 084.
CREATE FUNCTION rockdev.normalize_search_text(input text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT trim(regexp_replace(regexp_replace(regexp_replace(lower(normalize(input,NFKD)),
    U&'[\0300-\036f]', '', 'g'), '[^[:alnum:]]+', ' ', 'g'), '\s+', ' ', 'g'))
$$;
CREATE TABLE rockdev.geographic_search_snapshots (
  snapshot_id text PRIMARY KEY CHECK(length(snapshot_id) BETWEEN 1 AND 255),
  source_url text NOT NULL, source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
  snapshot_at timestamptz NOT NULL, license text NOT NULL, attribution text NOT NULL,
  coverage jsonb NOT NULL, entry_count integer NOT NULL CHECK(entry_count>=0),
  active boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX geographic_search_one_active ON rockdev.geographic_search_snapshots(active) WHERE active;
CREATE TABLE rockdev.geographic_search_entries (
  snapshot_id text NOT NULL REFERENCES rockdev.geographic_search_snapshots(snapshot_id),
  feature_id text NOT NULL CHECK(length(feature_id) BETWEEN 1 AND 255), name text NOT NULL,
  normalized_name text NOT NULL, aliases text[] NOT NULL DEFAULT '{}', search_text text NOT NULL,
  category text NOT NULL, locality text, territory text NOT NULL CHECK(territory IN ('MAINLAND','MADEIRA','AZORES')),
  location public.geometry(Point,4326) NOT NULL, bounds jsonb, importance real NOT NULL DEFAULT 0,
  properties jsonb NOT NULL DEFAULT '{}', PRIMARY KEY(snapshot_id,feature_id)
);
CREATE INDEX geographic_search_text_gin ON rockdev.geographic_search_entries USING gin(search_text public.gin_trgm_ops);
CREATE INDEX geographic_search_name ON rockdev.geographic_search_entries(snapshot_id,normalized_name);
CREATE INDEX geographic_search_location ON rockdev.geographic_search_entries USING gist(location);
CREATE INDEX geographic_search_localities ON rockdev.geographic_search_entries USING gist(location) WHERE category IN ('city','town','village','hamlet');
CREATE TABLE rockdev.discovery_exclusion_features (
  snapshot_id text NOT NULL REFERENCES rockdev.geographic_search_snapshots(snapshot_id), feature_id text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('BUILDING','PAVED_AREA','ROAD_SURFACE','ARTIFICIAL_STRUCTURE','SETTLEMENT','WATER')),
  geometry public.geometry(MultiPolygon,4326) NOT NULL, properties jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY(snapshot_id,feature_id), CHECK(public.ST_IsValid(geometry) AND NOT public.ST_IsEmpty(geometry))
);
CREATE INDEX discovery_exclusion_location ON rockdev.discovery_exclusion_features USING gist(geometry);

-- Durable operator-only staging. Published geographic evidence stays immutable.
CREATE TABLE rockdev.geographic_import_entries (
  LIKE rockdev.geographic_search_entries INCLUDING DEFAULTS INCLUDING CONSTRAINTS,
  PRIMARY KEY(snapshot_id,feature_id),
  FOREIGN KEY(snapshot_id) REFERENCES rockdev.geographic_search_snapshots(snapshot_id)
);
CREATE INDEX geographic_import_localities ON rockdev.geographic_import_entries USING gist(location)
  WHERE category IN ('city','town','village','hamlet');
CREATE TABLE rockdev.geographic_import_exclusions (
  LIKE rockdev.discovery_exclusion_features INCLUDING DEFAULTS INCLUDING CONSTRAINTS,
  PRIMARY KEY(snapshot_id,feature_id),
  FOREIGN KEY(snapshot_id) REFERENCES rockdev.geographic_search_snapshots(snapshot_id)
);
-- No API or worker grants: only the one-time database owner importer uses these.
REVOKE ALL ON rockdev.geographic_import_entries,rockdev.geographic_import_exclusions FROM PUBLIC;
CREATE TABLE rockdev.discovery_water_snapshots (
  snapshot_id text PRIMARY KEY REFERENCES rockdev.geographic_search_snapshots(snapshot_id),
  source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
  receipt jsonb NOT NULL CHECK((receipt->>'contract'='topomare.rockdev.osm-geographic-extraction.v6'
    AND receipt->'counts'->>'invalidWaterGeometry'='0' AND receipt->'counts' ? 'waterAreas') IS TRUE),
  territories text[] NOT NULL,verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
