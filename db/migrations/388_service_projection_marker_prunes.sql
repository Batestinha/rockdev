-- Every published service projection leaves a marker file in the Mergin field project
-- (7,972 on 2026-11-09). Mergin lists and rewrites the whole file manifest on every read and
-- push, so each publication cost more than the last. Markers of verified mutations are now
-- removed from the current project in batches by later publications; Mergin keeps every
-- removed marker in its file history, so a version can still be verified against its own
-- marker. This records which publication removed which marker.
CREATE TABLE IF NOT EXISTS rockdev.service_projection_marker_prunes (
  mutation_id uuid PRIMARY KEY REFERENCES rockdev.service_projection_ledger_v6(mutation_id),
  project_id text NOT NULL,
  pruned_by_mutation_id uuid NOT NULL REFERENCES rockdev.service_projection_ledger_v6(mutation_id),
  -- NULL: the marker was already gone when a later publication looked for it.
  pruned_in_version bigint CHECK (pruned_in_version IS NULL OR pruned_in_version > 0),
  marker_path text NOT NULL CHECK (marker_path = 'service-projections-v6/' || mutation_id::text || '.json'),
  marker_size integer NOT NULL CHECK (marker_size > 0),
  marker_sha1 text NOT NULL CHECK (marker_sha1 ~ '^[a-f0-9]{40}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (pruned_by_mutation_id <> mutation_id)
);
CREATE INDEX IF NOT EXISTS service_projection_marker_prunes_by_idx
  ON rockdev.service_projection_marker_prunes (pruned_by_mutation_id);
DO $grants$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
    GRANT SELECT,INSERT ON rockdev.service_projection_marker_prunes TO rockdev_mergin_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.service_projection_marker_prunes TO rockdev_api;
  END IF;
END $grants$;
