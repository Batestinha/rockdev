-- An administrator authorizes a bounded, gradually admitted national acquisition plan.
-- Its cells and provider downloads remain separate from optional place groupings.
CREATE TABLE rockdev.national_acquisition_plans (
  id uuid PRIMARY KEY, boundary_id uuid NOT NULL REFERENCES rockdev.dgt_reviewed_mainland_boundaries(id),
  actor_user_id uuid NOT NULL, request_sha256 text NOT NULL UNIQUE,
  configuration jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.national_acquisition_cells (
  id uuid PRIMARY KEY, plan_id uuid NOT NULL REFERENCES rockdev.national_acquisition_plans(id),
  cell_x integer NOT NULL, cell_y integer NOT NULL,
  -- Work is always one 8km square with a 512m terrain halo, in EPSG:3763.
  preview_id uuid REFERENCES rockdev.dgt_acquisition_preview_requests(id),
  acquisition_job_id uuid REFERENCES rockdev.dgt_acquisition_jobs(id),
  attempts integer NOT NULL DEFAULT 0, retry_after timestamptz NOT NULL DEFAULT 'epoch',
  state text NOT NULL DEFAULT 'QUEUED' CHECK(state IN ('QUEUED','PREVIEW','DOWNLOAD','REGISTER','COMPLETED','EMPTY','FAILED')),
  lease_id uuid, lease_until timestamptz, failure_code text,
  source_manifest_sha256 text, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(plan_id,cell_x,cell_y), CHECK((lease_id IS NULL)=(lease_until IS NULL))
);
CREATE TABLE rockdev.national_acquisition_events (
  id uuid PRIMARY KEY, cell_id uuid NOT NULL REFERENCES rockdev.national_acquisition_cells(id),
  event text NOT NULL, evidence jsonb NOT NULL, evidence_sha256 text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.national_source_acquisitions (
  source_manifest_sha256 text PRIMARY KEY, acquisition_job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_receipts(job_id),
  cell_id uuid NOT NULL UNIQUE REFERENCES rockdev.national_acquisition_cells(id),
  receipt_sha256 text NOT NULL, registered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$ DECLARE object_name text; BEGIN
  FOREACH object_name IN ARRAY ARRAY['national_acquisition_plans','national_acquisition_events','national_source_acquisitions'] LOOP
    EXECUTE format('CREATE TRIGGER national_immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    EXECUTE format('CREATE TRIGGER national_no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',object_name); END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN GRANT SELECT,INSERT,UPDATE ON rockdev.national_acquisition_cells TO rockdev_api; END IF;
END $$;
CREATE FUNCTION rockdev.national_acquisition_cell_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'national acquisition cells cannot be removed'; END IF;
  IF (NEW.id,NEW.plan_id,NEW.cell_x,NEW.cell_y) IS DISTINCT FROM (OLD.id,OLD.plan_id,OLD.cell_x,OLD.cell_y)
    OR (OLD.state='COMPLETED' AND NEW IS DISTINCT FROM OLD) THEN RAISE EXCEPTION 'national acquisition identity and completed cells are immutable'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_acquisition_cell_guard() FROM PUBLIC;
CREATE TRIGGER national_cell_guard BEFORE UPDATE OR DELETE ON rockdev.national_acquisition_cells FOR EACH ROW EXECUTE FUNCTION rockdev.national_acquisition_cell_guard();
CREATE TRIGGER national_no_truncate BEFORE TRUNCATE ON rockdev.national_acquisition_cells FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
