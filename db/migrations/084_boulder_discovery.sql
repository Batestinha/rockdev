-- Current discovery execution is v5. Previous receipts remain immutable audit history.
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
CREATE INDEX rockdev_boulder_search_name ON rockdev.boulders USING gin(rockdev.normalize_search_text(name) public.gin_trgm_ops);
CREATE INDEX rockdev_container_search_name ON rockdev.development_place_containers USING gin(rockdev.normalize_search_text(name) public.gin_trgm_ops);

CREATE TABLE rockdev.geology_snapshots (
  snapshot_id text PRIMARY KEY, source_id text NOT NULL, source_version text NOT NULL,
  source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'), metadata jsonb NOT NULL,
  active boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(source_id,source_version)
);
CREATE UNIQUE INDEX geology_source_active ON rockdev.geology_snapshots(source_id) WHERE active;
CREATE TABLE rockdev.geology_units (
  snapshot_id text NOT NULL REFERENCES rockdev.geology_snapshots(snapshot_id), unit_id text NOT NULL,
  geometry public.geometry(MultiPolygon,4326) NOT NULL, properties jsonb NOT NULL,
  PRIMARY KEY(snapshot_id,unit_id), CHECK(public.ST_IsValid(geometry) AND NOT public.ST_IsEmpty(geometry))
);
CREATE INDEX geology_units_location ON rockdev.geology_units USING gist(geometry);
CREATE TABLE rockdev.discovery_exclusion_features (
  snapshot_id text NOT NULL REFERENCES rockdev.geographic_search_snapshots(snapshot_id), feature_id text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('BUILDING','PAVED_AREA','ROAD_SURFACE','ARTIFICIAL_STRUCTURE')),
  geometry public.geometry(MultiPolygon,4326) NOT NULL, properties jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY(snapshot_id,feature_id), CHECK(public.ST_IsValid(geometry) AND NOT public.ST_IsEmpty(geometry))
);
CREATE INDEX discovery_exclusion_location ON rockdev.discovery_exclusion_features USING gist(geometry);

CREATE TABLE rockdev.discovery_sources (
  manifest_sha256 text PRIMARY KEY CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'), source_id text NOT NULL,
  source_version text NOT NULL, modality text NOT NULL CHECK(modality IN ('LIDAR','VISUAL')),
  territory text NOT NULL CHECK(territory IN ('MAINLAND','MADEIRA','AZORES')), manifest jsonb NOT NULL,
  geography public.geometry(Polygon,4326) NOT NULL, created_by uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(source_id,source_version,modality)
);
CREATE INDEX discovery_source_location ON rockdev.discovery_sources USING gist(geography);
CREATE TABLE rockdev.discovery_jobs (
  id uuid PRIMARY KEY, job_key text NOT NULL UNIQUE CHECK(job_key ~ '^[a-f0-9]{64}$'),
  kind text NOT NULL CHECK(kind IN ('SCAN','TRAIN','EVALUATE')), payload jsonb NOT NULL,
  work_sha256 text NOT NULL CHECK(work_sha256 ~ '^[a-f0-9]{64}$'),
  territory text NOT NULL CHECK(territory IN ('MAINLAND','MADEIRA','AZORES')), priority integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'QUEUED' CHECK(state IN ('QUEUED','RUNNING','COMPLETED','CANCELLED')),
  lease_id uuid, lease_until timestamptz, checkpoint jsonb,
  attempts integer NOT NULL DEFAULT 0, retry_after timestamptz NOT NULL DEFAULT 'epoch', failure_code text,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
  CHECK((lease_id IS NULL)=(lease_until IS NULL)), CHECK((state='COMPLETED')=(completed_at IS NOT NULL))
);
CREATE INDEX discovery_jobs_pending ON rockdev.discovery_jobs(priority DESC,retry_after,queued_at) WHERE state IN ('QUEUED','RUNNING');
CREATE TABLE rockdev.discovery_receipts (
  id uuid PRIMARY KEY, job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id),
  receipt_sha256 text NOT NULL CHECK(receipt_sha256 ~ '^[a-f0-9]{64}$'), receipt jsonb NOT NULL,
  completed boolean NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(job_id,receipt_sha256)
);
CREATE UNIQUE INDEX discovery_completed_receipt ON rockdev.discovery_receipts(job_id) WHERE completed;
CREATE TABLE rockdev.discovery_objects (
  id uuid PRIMARY KEY, boulder_id uuid REFERENCES rockdev.boulders(id),
  initial_kind text NOT NULL CHECK(initial_kind IN ('BOULDER','CLIFF_TO_APRON','LOW_CLIFF')),
  location public.geometry(Point,4326) NOT NULL, footprint public.geometry(Polygon,4326) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(boulder_id)
);
CREATE INDEX discovery_object_location ON rockdev.discovery_objects USING gist(footprint);
CREATE TABLE rockdev.discovery_candidates (
  id uuid PRIMARY KEY, object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
  job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id), stable_key text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('BOULDER','CLIFF_TO_APRON','LOW_CLIFF')),
  modality text NOT NULL CHECK(modality IN ('LIDAR','VISUAL')), engine text NOT NULL,
  source_id text NOT NULL, source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
  location public.geometry(Point,4326) NOT NULL, footprint public.geometry(Polygon,4326) NOT NULL,
  score double precision NOT NULL CHECK(score BETWEEN 0 AND 1), payload jsonb NOT NULL,
  excluded boolean NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(job_id,modality,engine,stable_key), CHECK(public.ST_IsValid(footprint))
);
CREATE INDEX discovery_candidate_location ON rockdev.discovery_candidates USING gist(location);
CREATE INDEX discovery_candidate_object ON rockdev.discovery_candidates(object_id,created_at DESC,id DESC);
CREATE INDEX discovery_candidate_visible ON rockdev.discovery_candidates(id) WHERE NOT excluded;
CREATE TABLE rockdev.discovery_observations (
  id uuid PRIMARY KEY, object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
  revision integer NOT NULL CHECK(revision>0), actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'), observation jsonb NOT NULL,
  presence text NOT NULL CHECK(presence IN ('PRESENT','ABSENT','UNCERTAIN')),
  method text NOT NULL CHECK(method IN ('FIELD','IMAGERY','TERRAIN')),
  observed_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(object_id,revision)
);
CREATE VIEW rockdev.discovery_effective_observations WITH (security_invoker=true) AS
SELECT DISTINCT ON(object_id) * FROM rockdev.discovery_observations ORDER BY object_id,revision DESC;
CREATE TABLE rockdev.discovery_area_exclusions (
  id uuid PRIMARY KEY, geography public.geometry(Polygon,4326) NOT NULL, reason text NOT NULL CHECK(length(reason) BETWEEN 10 AND 4000),
  actor_user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  supersedes_id uuid REFERENCES rockdev.discovery_area_exclusions(id), active boolean NOT NULL DEFAULT true
);
CREATE INDEX discovery_area_exclusion_location ON rockdev.discovery_area_exclusions USING gist(geography);
CREATE TABLE rockdev.discovery_scenes (
  id text PRIMARY KEY, source_sha256 text NOT NULL, modality text NOT NULL CHECK(modality IN ('LIDAR','VISUAL')),
  spatial_group text NOT NULL, partition text NOT NULL CHECK(partition IN ('TRAIN','VALIDATION','TEST')),
  registration jsonb NOT NULL, registration_sha256 text NOT NULL CHECK(registration_sha256 ~ '^[a-f0-9]{64}$'),
  bounds public.geometry(Polygon,4326) NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX discovery_scene_bounds ON rockdev.discovery_scenes USING gist(bounds);
CREATE INDEX discovery_scene_group ON rockdev.discovery_scenes(spatial_group,partition);
CREATE TABLE rockdev.discovery_scene_annotations (
  id uuid PRIMARY KEY, scene_id text NOT NULL REFERENCES rockdev.discovery_scenes(id),
  revision integer NOT NULL CHECK(revision>0), request_sha256 text NOT NULL, annotations jsonb NOT NULL,
  actor_user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(scene_id,revision)
);
CREATE TABLE rockdev.discovery_training_snapshots (
  id uuid PRIMARY KEY, modality text NOT NULL CHECK(modality IN ('LIDAR','VISUAL')),
  snapshot_sha256 text NOT NULL UNIQUE CHECK(snapshot_sha256 ~ '^[a-f0-9]{64}$'), snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_models (
  model_sha256 text PRIMARY KEY CHECK(model_sha256 ~ '^[a-f0-9]{64}$'),
  snapshot_id uuid NOT NULL REFERENCES rockdev.discovery_training_snapshots(id),
  modality text NOT NULL CHECK(modality IN ('LIDAR','VISUAL')), artifact jsonb NOT NULL,
  receipt_id uuid NOT NULL REFERENCES rockdev.discovery_receipts(id), created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_evaluations (
  id uuid PRIMARY KEY, model_sha256 text NOT NULL REFERENCES rockdev.discovery_models(model_sha256),
  snapshot_id uuid NOT NULL REFERENCES rockdev.discovery_training_snapshots(id),
  receipt_id uuid NOT NULL UNIQUE REFERENCES rockdev.discovery_receipts(id),
  metrics jsonb NOT NULL, gate_passed boolean NOT NULL, reason_codes text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_model_activations (
  id uuid PRIMARY KEY, modality text NOT NULL CHECK(modality IN ('LIDAR','VISUAL')),
  model_sha256 text REFERENCES rockdev.discovery_models(model_sha256),
  evaluation_id uuid REFERENCES rockdev.discovery_evaluations(id), actor_user_id uuid,
  reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_learning_control (
  modality text PRIMARY KEY CHECK(modality IN ('LIDAR','VISUAL')), paused boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_by uuid
);
INSERT INTO rockdev.discovery_learning_control(modality) VALUES('LIDAR'),('VISUAL');

CREATE FUNCTION rockdev.discovery_job_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'discovery work cannot be removed'; END IF;
  IF (to_jsonb(NEW)-ARRAY['state','lease_id','lease_until','checkpoint','attempts','retry_after','failure_code','completed_at'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','lease_id','lease_until','checkpoint','attempts','retry_after','failure_code','completed_at'])
    OR (OLD.state IN ('COMPLETED','CANCELLED') AND NEW IS DISTINCT FROM OLD) THEN
    RAISE EXCEPTION 'discovery job identity and completed work are immutable';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_job_guard() FROM PUBLIC;
CREATE TRIGGER discovery_job_guard BEFORE UPDATE OR DELETE ON rockdev.discovery_jobs FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_job_guard();
CREATE TRIGGER discovery_no_truncate BEFORE TRUNCATE ON rockdev.discovery_jobs FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ DECLARE object_name text; BEGIN
  FOREACH object_name IN ARRAY ARRAY['geographic_search_entries','geology_units','discovery_exclusion_features',
    'discovery_sources','discovery_receipts','discovery_objects','discovery_candidates','discovery_observations',
    'discovery_area_exclusions','discovery_scenes','discovery_scene_annotations','discovery_training_snapshots',
    'discovery_models','discovery_evaluations','discovery_model_activations'] LOOP
    EXECUTE format('CREATE TRIGGER discovery_immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    EXECUTE format('CREATE TRIGGER discovery_no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',object_name);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.geographic_search_snapshots,rockdev.geology_snapshots,
      rockdev.discovery_jobs,rockdev.discovery_learning_control TO rockdev_api;
    GRANT SELECT ON rockdev.discovery_effective_observations TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.normalize_search_text(text) TO rockdev_api;
  END IF;
END $$;
