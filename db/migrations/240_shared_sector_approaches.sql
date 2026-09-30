-- Independent approach components and immutable synchronization evidence.
-- The rollout gate starts closed; issued legacy journals remain readable.
CREATE TABLE rockdev.shared_approach_runtime_state(
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false,
  network_release_id text,
  activated_at timestamptz,
  CHECK((enabled AND activated_at IS NOT NULL) OR NOT enabled)
);
INSERT INTO rockdev.shared_approach_runtime_state(singleton) VALUES(true);
CREATE TABLE rockdev.shared_approaches(
  id uuid PRIMARY KEY,
  parking_id uuid NOT NULL REFERENCES rockdev.access_parkings(id) ON DELETE RESTRICT,
  record_revision bigint NOT NULL DEFAULT 1 CHECK(record_revision BETWEEN 1 AND 9007199254740991),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND payload->>'approachId'=id::text
    AND octet_length(convert_to(payload::text,'UTF8'))<=8388608),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retired_at timestamptz,
  retirement_reason text CHECK(retirement_reason IS NULL OR length(btrim(retirement_reason)) BETWEEN 1 AND 2000),
  CHECK((retired_at IS NULL)=(retirement_reason IS NULL))
);
CREATE INDEX shared_approaches_parking_idx ON rockdev.shared_approaches(parking_id) WHERE retired_at IS NULL;
CREATE TABLE rockdev.shared_approach_owners(
  approach_id uuid NOT NULL REFERENCES rockdev.shared_approaches(id) ON DELETE RESTRICT,
  sector_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  path_id uuid NOT NULL,
  membership_revision bigint NOT NULL CHECK(membership_revision BETWEEN 1 AND 9007199254740991),
  preference_tier bigint CHECK(preference_tier BETWEEN 1 AND 9007199254740991),
  retired_at timestamptz,
  PRIMARY KEY(approach_id,sector_id)
);
CREATE UNIQUE INDEX shared_approach_owner_path_idx ON rockdev.shared_approach_owners(approach_id,path_id) WHERE retired_at IS NULL;
CREATE INDEX shared_approach_sector_rank_idx ON rockdev.shared_approach_owners(sector_id,preference_tier) WHERE retired_at IS NULL;
CREATE TABLE rockdev.sector_approach_preferences(
  sector_id uuid PRIMARY KEY REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  revision bigint NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 9007199254740991)
);
CREATE TABLE rockdev.account_approach_preferences(
  actor_user_id uuid PRIMARY KEY,
  snap_radius_metres double precision NOT NULL DEFAULT 25 CHECK(snap_radius_metres BETWEEN 1 AND 100)
);
CREATE TABLE rockdev.shared_approach_revisions(
  approach_id uuid NOT NULL REFERENCES rockdev.shared_approaches(id) ON DELETE RESTRICT,
  record_revision bigint NOT NULL CHECK(record_revision>0),
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
  payload_sha256 text NOT NULL CHECK(payload_sha256=rockdev.canonical_json_sha256(payload)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(approach_id,record_revision)
);
CREATE TABLE rockdev.shared_approach_component_revisions(
  approach_id uuid NOT NULL REFERENCES rockdev.shared_approaches(id) ON DELETE RESTRICT,
  component_kind text NOT NULL CHECK(component_kind IN('IDENTITY','SEGMENT','GEOMETRY','NOTES','CHARACTERISTICS','MEMBERSHIP')),
  component_id uuid NOT NULL,
  revision bigint NOT NULL CHECK(revision>0),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload) IN('object','array')),
  payload_sha256 text NOT NULL CHECK(payload_sha256=rockdev.canonical_json_sha256(payload)),
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(approach_id,component_kind,component_id,revision)
);
CREATE TABLE rockdev.shared_approach_mutations(
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  resource_kind text NOT NULL CHECK(resource_kind IN('APPROACH','SEGMENT','PATH','OWNERS','PREFERENCES','PARKING','ENTRY_POINT')),
  resource_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK(request_sha256=rockdev.canonical_json_sha256(request_payload)),
  request_payload jsonb NOT NULL CHECK(jsonb_typeof(request_payload)='object'
    AND octet_length(convert_to(request_payload::text,'UTF8'))<=8388608),
  response_payload jsonb NOT NULL CHECK(jsonb_typeof(response_payload)='object'),
  observed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor_user_id,mutation_id)
);
CREATE TABLE rockdev.sector_approach_preference_revisions(
  sector_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  revision bigint NOT NULL CHECK(revision>0),
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  preferences jsonb NOT NULL CHECK(jsonb_typeof(preferences)='array'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(sector_id,revision)
);
CREATE TABLE rockdev.approach_network_releases(
  release_id text PRIMARY KEY CHECK(length(release_id) BETWEEN 1 AND 240),
  manifest_sha256 text NOT NULL UNIQUE CHECK(manifest_sha256=rockdev.canonical_json_sha256(manifest)),
  manifest jsonb NOT NULL CHECK(jsonb_typeof(manifest)='object' AND manifest->>'releaseId'=release_id
    AND manifest->>'contract'='topomare.rockdev.approach-network.v1'
    AND octet_length(convert_to(manifest::text,'UTF8'))<=8388608),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE rockdev.shared_approach_runtime_state ADD FOREIGN KEY(network_release_id)
  REFERENCES rockdev.approach_network_releases(release_id) ON DELETE RESTRICT;
CREATE TABLE rockdev.approach_network_references(
  release_id text NOT NULL REFERENCES rockdev.approach_network_releases(release_id) ON DELETE RESTRICT,
  reference_kind text NOT NULL CHECK(reference_kind IN('APPROACH_REVISION','OFFLINE_JOURNAL','MAP_PACK')),
  reference_id uuid NOT NULL,
  actor_user_id uuid,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(release_id,reference_kind,reference_id)
);
CREATE TABLE rockdev.legacy_approach_migrations(
  route_id uuid PRIMARY KEY REFERENCES rockdev.approach_routes(id) ON DELETE RESTRICT,
  approach_id uuid REFERENCES rockdev.shared_approaches(id) ON DELETE RESTRICT,
  disposition text NOT NULL CHECK(disposition IN('CONVERTED','SECTOR_REASSIGNMENT_REQUIRED','NEEDS_REPAIR','RETIRED_HISTORY')),
  original_payload jsonb NOT NULL CHECK(jsonb_typeof(original_payload)='object'),
  original_sha256 text NOT NULL CHECK(original_sha256=rockdev.canonical_json_sha256(original_payload)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((disposition='CONVERTED')=(approach_id IS NOT NULL))
);
CREATE FUNCTION rockdev.protect_shared_approach_current() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'shared approaches use retained retirement records'; END IF;
  IF OLD.retired_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'shared approach retirement is permanent'; END IF;
  IF NEW.id<>OLD.id OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at
    OR NEW.record_revision<>OLD.record_revision+1 THEN RAISE EXCEPTION 'shared approach identity and journal sequence are protected'; END IF;
  NEW.updated_at:=clock_timestamp();RETURN NEW;
END $$;
CREATE TRIGGER shared_approach_current_revision BEFORE UPDATE OR DELETE ON rockdev.shared_approaches
  FOR EACH ROW EXECUTE FUNCTION rockdev.protect_shared_approach_current();
DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['shared_approach_revisions','shared_approach_component_revisions','shared_approach_mutations',
    'sector_approach_preference_revisions','approach_network_releases','approach_network_references','legacy_approach_migrations'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',table_name||'_immutable',table_name);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',table_name||'_no_truncate',table_name);
    EXECUTE format('REVOKE ALL ON rockdev.%I FROM PUBLIC',table_name);
  END LOOP;
END $$;
REVOKE ALL ON rockdev.shared_approach_runtime_state,rockdev.shared_approaches,rockdev.shared_approach_owners,
  rockdev.sector_approach_preferences,rockdev.account_approach_preferences FROM PUBLIC;
GRANT SELECT ON rockdev.shared_approach_runtime_state,rockdev.approach_network_releases,
  rockdev.legacy_approach_migrations TO rockdev_api;
GRANT SELECT,INSERT,UPDATE ON rockdev.shared_approaches,rockdev.shared_approach_owners,
  rockdev.sector_approach_preferences,rockdev.account_approach_preferences TO rockdev_api;
GRANT SELECT,INSERT ON rockdev.shared_approach_revisions,rockdev.shared_approach_component_revisions,
  rockdev.shared_approach_mutations,rockdev.sector_approach_preference_revisions,
  rockdev.approach_network_references TO rockdev_api;
