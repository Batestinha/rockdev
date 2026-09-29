-- Display geology has its own immutable data releases. Detector evidence and
-- printed-map releases retain their existing provenance and activation.
CREATE TABLE rockdev.geology_data_releases (
 id uuid PRIMARY KEY,
 revision bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 manifest_sha256 text NOT NULL UNIQUE CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
 manifest jsonb NOT NULL,
 retained_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.geology_data_activations (
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 release_id uuid NOT NULL REFERENCES rockdev.geology_data_releases(id) ON DELETE RESTRICT,
 activated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['geology_data_releases','geology_data_activations'] LOOP
   EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',t||'_immutable',t);
   EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',t||'_no_truncate',t);
   EXECUTE format('REVOKE ALL ON rockdev.%I FROM PUBLIC',t);
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
     EXECUTE format('GRANT SELECT ON rockdev.%I TO rockdev_api',t);
   END IF;
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_map_pack_worker') THEN
     EXECUTE format('GRANT SELECT ON rockdev.%I TO rockdev_map_pack_worker',t);
   END IF;
 END LOOP;
END $$;
