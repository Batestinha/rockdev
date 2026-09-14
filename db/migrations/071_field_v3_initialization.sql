-- Separate native field-v3 initialization. Older project versions and files are untouched.
CREATE TABLE rockdev.field_template_publication_intents (
  project_id text PRIMARY KEY REFERENCES rockdev.mergin_projects(id), upstream_project_id uuid NOT NULL,
  field_schema_version text NOT NULL CHECK(field_schema_version='rockdev-field-v3'),
  manifest jsonb NOT NULL, manifest_sha256 text NOT NULL, requested_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.field_template_publications (
  project_id text PRIMARY KEY REFERENCES rockdev.field_template_publication_intents(project_id),
  native_version integer NOT NULL CHECK(native_version=1), manifest_sha256 text NOT NULL,
  native_manifest_sha256 text NOT NULL, published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$ DECLARE object_name text; BEGIN
  FOREACH object_name IN ARRAY ARRAY['field_template_publication_intents','field_template_publications'] LOOP
    EXECUTE format('CREATE TRIGGER field_template_immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    EXECUTE format('CREATE TRIGGER field_template_no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_operator',object_name); END IF;
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN EXECUTE format('GRANT SELECT ON rockdev.%I TO rockdev_api',object_name); END IF;
  END LOOP;
END $$;
