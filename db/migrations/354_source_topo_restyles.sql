-- Source topos imported before they matched the editor's look. Each row replaces one
-- imported photo through the normal photo replacement, which keeps the old as history.
CREATE TABLE rockdev.source_topo_restyles (
  import_id uuid PRIMARY KEY REFERENCES rockdev.source_topo_imports(id) ON DELETE RESTRICT,
  image_sha256 text NOT NULL CHECK (image_sha256 ~ '^[a-f0-9]{64}$'),
  image_width integer NOT NULL CHECK (image_width >= 1),
  image_height integer NOT NULL CHECK (image_height >= 1),
  image_bytes bytea NOT NULL,
  upload_mutation_id uuid NOT NULL UNIQUE,
  replacement_mutation_id uuid NOT NULL UNIQUE,
  replacement_id uuid UNIQUE REFERENCES rockdev.photo_replacements(id) ON DELETE RESTRICT,
  upload_id uuid,
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','APPLIED','FAILED')),
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  CHECK (encode(public.digest(image_bytes,'sha256'),'hex') = image_sha256)
);
CREATE INDEX source_topo_restyle_pending ON rockdev.source_topo_restyles(created_at) WHERE state='PENDING';

CREATE TABLE rockdev.source_topo_restyle_lines (
  import_id uuid NOT NULL REFERENCES rockdev.source_topo_restyles(import_id) ON DELETE RESTRICT,
  source_line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  operation_id uuid NOT NULL UNIQUE,
  batch_id uuid NOT NULL UNIQUE,
  markup jsonb NOT NULL,
  candidate_line_id uuid REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  contribution_id uuid REFERENCES rockdev.topo_line_contributions(id) ON DELETE RESTRICT,
  PRIMARY KEY (import_id, source_line_id)
);

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.source_topo_restyles,rockdev.source_topo_restyle_lines TO rockdev_api;
    GRANT UPDATE(record_id,updated_at) ON rockdev.catalog_source_bindings TO rockdev_api;
  END IF;
END $$;
