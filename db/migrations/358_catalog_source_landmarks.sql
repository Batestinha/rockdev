-- Roads, buildings and other landmarks a source names. They help people find their way,
-- so they are listed with the place they belong to, but are not climbing places.
CREATE TABLE rockdev.catalog_source_landmarks (
  id uuid PRIMARY KEY,
  source_id uuid NOT NULL,
  source_subject_id text NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 240),
  description text NOT NULL DEFAULT '',
  location geometry(Point,4326),
  parent_record_id uuid,
  sequence bigint NOT NULL,
  withdrawn_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (source_id, source_subject_id)
);
CREATE INDEX catalog_source_landmark_parent ON rockdev.catalog_source_landmarks(parent_record_id) WHERE withdrawn_at IS NULL;

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.catalog_source_landmarks TO rockdev_api;
  END IF;
END $$;
