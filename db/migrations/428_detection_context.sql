-- Context a detector reads from a dataset without proposing anything: mapped geology units, for now. A lead inside a
-- unit takes its rock type and, where the dataset's mapping states one, its suitability into its assessment. Units
-- belong to the plan that read them, so a new edition's units replace the earlier ones when its plan takes over and
-- nothing is rewritten.
CREATE TABLE rockdev.detection_context (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES rockdev.detection_plans(id),
  region_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('GEOLOGY_UNIT')),
  source_key text NOT NULL CHECK (length(source_key) BETWEEN 1 AND 600),
  name text CHECK (name IS NULL OR length(name) <= 240),
  suitability text CHECK (suitability IS NULL OR suitability IN ('FAVOURABLE','NEUTRAL','UNFAVOURABLE','UNKNOWN')),
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  geometry public.geometry(MultiPolygon,4326) NOT NULL CHECK (public.ST_IsValid(geometry)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (plan_id, source_key)
);
CREATE INDEX detection_context_geometry ON rockdev.detection_context USING gist (geometry);
CREATE TRIGGER detection_context_immutable BEFORE UPDATE OR DELETE ON rockdev.detection_context
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ DECLARE role text; BEGIN
  FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role) THEN
      EXECUTE format('GRANT SELECT ON rockdev.detection_context TO %I',role);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN GRANT INSERT ON rockdev.detection_context TO rockdev_api; END IF;
END $$;
