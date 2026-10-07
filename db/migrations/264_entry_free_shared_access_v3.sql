-- Entry-free shared access. Historical entry points, legacy route rows,
-- journals and mutation receipts remain immutable evidence.
ALTER TABLE rockdev.shared_approach_runtime_state
  ADD COLUMN read_contract_version smallint NOT NULL DEFAULT 3
    CHECK(read_contract_version IN (2,3)),
  ADD COLUMN write_contract_version smallint NOT NULL DEFAULT 3
    CHECK(write_contract_version IN (2,3));

ALTER TABLE rockdev.shared_approaches
  ADD COLUMN access_schema_version smallint NOT NULL DEFAULT 2
    CHECK(access_schema_version IN (2,3));

-- A path can be offered to several Sectors and a Sector can retain several
-- paths from the same approach. Retired tuples remain present so automatic
-- regrouping cannot silently restore a deliberately removed association.
DROP INDEX rockdev.shared_approach_owner_path_idx;
ALTER TABLE rockdev.shared_approach_owners
  DROP CONSTRAINT shared_approach_owners_pkey,
  ADD PRIMARY KEY(approach_id,sector_id,path_id);
CREATE INDEX shared_approach_owner_path_idx
  ON rockdev.shared_approach_owners(approach_id,path_id)
  WHERE retired_at IS NULL;

-- New component representations and preference keys coexist with retained
-- immutable v2 rows instead of reusing their hashes.
ALTER TABLE rockdev.shared_approach_component_revisions
  ADD COLUMN representation_version smallint NOT NULL DEFAULT 2
    CHECK(representation_version IN (2,3));
ALTER TABLE rockdev.shared_approach_component_revisions
  DROP CONSTRAINT shared_approach_component_revisions_pkey,
  ADD PRIMARY KEY(approach_id,component_kind,component_id,revision,representation_version);
ALTER TABLE rockdev.shared_approach_component_revisions
  ALTER COLUMN representation_version SET DEFAULT 3;

ALTER TABLE rockdev.sector_approach_preference_revisions
  ADD COLUMN key_version smallint NOT NULL DEFAULT 1 CHECK(key_version IN (1,2));
ALTER TABLE rockdev.sector_approach_preference_revisions
  DROP CONSTRAINT sector_approach_preference_revisions_pkey,
  ADD PRIMARY KEY(sector_id,revision,key_version);
ALTER TABLE rockdev.sector_approach_preference_revisions
  ALTER COLUMN key_version SET DEFAULT 2;

ALTER TABLE rockdev.offline_sync_batches_v9
  DROP CONSTRAINT offline_sync_batch_version,
  ADD CONSTRAINT offline_sync_batch_version CHECK(schema_version IN(9,10,11)
    AND payload->>'schemaVersion'=schema_version::text
    AND payload->>'contract'='topomare.rockdev.offline-sync.v'||schema_version::text);

-- Link decisions are append-only. The latest decision for a parking/place
-- tuple is authoritative, so an explicit manual removal survives unchanged
-- regrouping while an explicit re-add can clear it without erasing history.
CREATE TABLE rockdev.access_parking_link_decisions(
  decision_id uuid PRIMARY KEY,
  parking_id uuid NOT NULL REFERENCES rockdev.access_parkings(id) ON DELETE RESTRICT,
  place_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK(decision IN ('SUPPRESS','ALLOW')),
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 2000),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(parking_id,place_id,mutation_id)
);
CREATE INDEX access_parking_link_decisions_latest_idx
  ON rockdev.access_parking_link_decisions(parking_id,place_id,recorded_at DESC,decision_id DESC);

CREATE VIEW rockdev.current_access_parking_link_suppressions AS
SELECT parking_id,place_id,actor_user_id,mutation_id,reason,recorded_at
FROM (
  SELECT decision.*,row_number() OVER(
    PARTITION BY parking_id,place_id ORDER BY recorded_at DESC,decision_id DESC
  ) ordinal
  FROM rockdev.access_parking_link_decisions decision
) latest
WHERE ordinal=1 AND decision='SUPPRESS';

-- One immutable row per transfer decision makes merges, splits, skipped
-- removals and orphaned evidence auditable without interpreting group names.
CREATE TABLE rockdev.shared_access_regroup_events(
  event_id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  action text NOT NULL CHECK(action IN (
    'ASSOCIATION_INHERITED','ASSOCIATION_UNIONED','ASSOCIATION_ORPHANED','ASSOCIATION_SKIPPED_REMOVED',
    'PARKING_INHERITED','PARKING_UNIONED','PARKING_ORPHANED','PARKING_SKIPPED_REMOVED'
  )),
  predecessor_sector_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  successor_sector_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  approach_id uuid REFERENCES rockdev.shared_approaches(id) ON DELETE RESTRICT,
  path_id uuid,
  parking_id uuid REFERENCES rockdev.access_parkings(id) ON DELETE RESTRICT,
  detail jsonb NOT NULL CHECK(jsonb_typeof(detail)='object'),
  detail_sha256 text NOT NULL CHECK(detail_sha256=rockdev.canonical_json_sha256(detail)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((approach_id IS NOT NULL AND path_id IS NOT NULL AND parking_id IS NULL)
    OR (parking_id IS NOT NULL AND approach_id IS NULL AND path_id IS NULL))
);
CREATE INDEX shared_access_regroup_events_mutation_idx
  ON rockdev.shared_access_regroup_events(mutation_id,recorded_at,event_id);

-- Convert current v2 records atomically. Named entries remain in their source
-- tables and old immutable revisions; only active approach paths stop using
-- them. Geometry, identities, notes, characteristics and segment order do not
-- change, so their geometry revisions do not advance.
CREATE TEMP TABLE entry_free_shared_access_conversion ON COMMIT DROP AS
SELECT approach.id,approach.record_revision+1 AS next_revision,approach.created_by,
  jsonb_set(approach.payload,'{paths}',(
    SELECT coalesce(jsonb_agg(path.value-'entryPointId' ORDER BY path.ordinal),'[]'::jsonb)
    FROM jsonb_array_elements(approach.payload->'paths') WITH ORDINALITY path(value,ordinal)
  ),false) AS next_payload
FROM rockdev.shared_approaches approach
WHERE approach.access_schema_version=2;

INSERT INTO rockdev.shared_approach_revisions(
  approach_id,record_revision,actor_user_id,mutation_id,payload,payload_sha256
)
SELECT id,next_revision,created_by,md5('rockdev-access-v3:'||id::text)::uuid,
  next_payload,rockdev.canonical_json_sha256(next_payload)
FROM entry_free_shared_access_conversion;

INSERT INTO rockdev.shared_approach_component_revisions(
  approach_id,component_kind,component_id,revision,representation_version,
  payload,payload_sha256,actor_user_id,mutation_id
)
SELECT converted.id,'GEOMETRY',path.path_id,path.geometry_revision,3,
  path.component,rockdev.canonical_json_sha256(path.component),converted.created_by,
  md5('rockdev-access-v3:'||converted.id::text)::uuid
FROM entry_free_shared_access_conversion converted
CROSS JOIN LATERAL (
  SELECT (value->>'pathId')::uuid path_id,(value->>'geometryRevision')::bigint geometry_revision,
    jsonb_build_object(
      'segmentIds',value->'segmentIds',
      'segments',(
        SELECT coalesce(jsonb_agg(jsonb_build_object(
          'segmentId',segment_id.value,
          'revision',(SELECT segment.value->'revision'
            FROM jsonb_array_elements(converted.next_payload->'segments') segment(value)
            WHERE segment.value->>'segmentId'=segment_id.value#>>'{}')
        ) ORDER BY segment_id.ordinal),'[]'::jsonb)
        FROM jsonb_array_elements(value->'segmentIds') WITH ORDINALITY segment_id(value,ordinal)
      ),
      'coordinates',value->'coordinates',
      'distanceMetres',value->'distanceMetres'
    ) component
  FROM jsonb_array_elements(converted.next_payload->'paths')
) path;

INSERT INTO rockdev.shared_approach_component_revisions(
  approach_id,component_kind,component_id,revision,representation_version,
  payload,payload_sha256,actor_user_id,mutation_id
)
SELECT converted.id,'MEMBERSHIP',converted.id,
  (converted.next_payload->>'membershipRevision')::bigint,3,
  membership.payload,rockdev.canonical_json_sha256(membership.payload),converted.created_by,
  md5('rockdev-access-v3:'||converted.id::text)::uuid
FROM entry_free_shared_access_conversion converted
CROSS JOIN LATERAL (
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'sectorId',owner.value->'sectorId','pathId',owner.value->'pathId',
    'membershipRevision',owner.value->'membershipRevision'
  ) ORDER BY owner.value->>'sectorId',owner.value->>'pathId'),'[]'::jsonb) payload
  FROM jsonb_array_elements(converted.next_payload->'owners') owner(value)
) membership;

UPDATE rockdev.shared_approaches approach
SET payload=converted.next_payload,
  record_revision=converted.next_revision,
  access_schema_version=3
FROM entry_free_shared_access_conversion converted
WHERE approach.id=converted.id;

CREATE TRIGGER access_parking_link_decisions_immutable
  BEFORE UPDATE OR DELETE ON rockdev.access_parking_link_decisions
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER access_parking_link_decisions_no_truncate
  BEFORE TRUNCATE ON rockdev.access_parking_link_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER shared_access_regroup_events_immutable
  BEFORE UPDATE OR DELETE ON rockdev.shared_access_regroup_events
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER shared_access_regroup_events_no_truncate
  BEFORE TRUNCATE ON rockdev.shared_access_regroup_events
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

REVOKE ALL ON rockdev.access_parking_link_decisions,rockdev.shared_access_regroup_events FROM PUBLIC;
REVOKE ALL ON rockdev.current_access_parking_link_suppressions FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.access_parking_link_decisions,rockdev.shared_access_regroup_events TO rockdev_api;
GRANT SELECT ON rockdev.current_access_parking_link_suppressions TO rockdev_api;
